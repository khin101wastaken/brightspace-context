import {sourceEndpoint,sourceConfig} from './sources.js';
import {cacheDocumentMetadata,claimRequest,finishRequest,progressRequest,companionStatus,COMPANION_URL} from './companion-client.js';
import {workerCapabilities,genericFiles} from './retrieval-protocol.js';
import {activityResultLimit} from './activity-protocol.js';
import {readCourseActivity} from './course-activity.js';

export function failureCode(error) {
  if(['NEEDS_LOGIN','ACCESS_DENIED','NETWORK_ERROR','INVALID_PDF','INVALID_FILE','RATE_LIMITED','SYNC_FAILED','PAUSED'].includes(error?.code)) return error.code;
  if(/exceed|50 MB|budget/i.test(error?.message)) return 'TOO_LARGE';
  if(/not a PDF|not PDF|signature/i.test(error?.message)) return 'INVALID_PDF';
  return 'FAILED';
}

export function createRetrievalWorker({provider='nyu',getSettings,report=async()=>{},syncCatalogRequest,courseActivity=false,fetcher=fetch,Socket=WebSocket,url=COMPANION_URL.replace('http:','ws:')+'/v1/worker',heartbeatMs=20000,connectionTimeoutMs=8000,leaseHeartbeatMs=30000}={}) {
  sourceConfig(provider);
  const loginMessage=provider==='demo'?'Restore demo access on the local demo LMS page, then retry requests.':'Sign into Brightspace in Chrome, then choose Retry requests.';
  let socket=null,heartbeat=null,deadline=null,reconnect=null,stopped=false,connecting=false,draining=null,again=false,retryMs=5000,generation=0;
  const capabilities=workerCapabilities({catalogSync:!!syncCatalogRequest,courseActivity});
  let activity=null,transfer=null,documentHeartbeat=false;
  function interrupt() {
    generation++;
    transfer?.abort();
    activity?.controller.abort();
    activity=null;
  }
  const update=value=>Promise.resolve(report(value)).catch(()=>{});
  function retry(message) {
    if(stopped) return;
    void update({state:'disconnected',message});
    if(!reconnect) {reconnect=setTimeout(()=>{reconnect=null;void connect();},retryMs);retryMs=Math.min(retryMs*2,60000);}
  }
  function release(current,message) {
    if(current!==socket) return;
    interrupt();
    socket=null;clearInterval(heartbeat);clearTimeout(deadline);heartbeat=deadline=null;
    // Keep the error handler attached while closing a pending handshake; stale
    // socket events must never disconnect a newer connection.
    try {if(current.readyState<2) current.close();} catch {}
    retry(message);
  }
  async function runActivity(message,current,token) {
    activity?.controller.abort();
    const controller=new AbortController(),job={id:message.requestId,controller};
    activity=job;
    const assertActive=async()=>{
      const settings=await getSettings();
      if(!settings.enabled || settings.token!==token || current!==socket) controller.abort();
      controller.signal.throwIfAborted();
    };
    let result;
    try {
      await assertActive();
      result=await readCourseActivity(message.operation,message.args,{courseTitle:message.courseTitle,fetcher,token,signal:controller.signal,prepareOnly:message.prepareOnly===true});
    } catch(error) {
      const code=['UNSUPPORTED_FILE','UPDATE_COMPANION'].includes(error.code)?error.code:failureCode(error);
      result={code,error:code==='FAILED'?'Could not read this Brightspace activity. Open it in Brightspace and try again.':error.message};
    }
    try {
      await assertActive();
      const wrap=value=>JSON.stringify({type:'course-activity-result',requestId:job.id,result:value});
      const payload=wrap(result);
      current.send(new TextEncoder().encode(payload).length<=activityResultLimit?payload:wrap({code:'RESULT_TOO_LARGE',error:'This activity is too large to return. Use a smaller page or open it in Brightspace.'}));
    } catch {} finally {if(activity===job) activity=null;}
  }
  async function drain() {
    if(draining) {again=true;return draining;}
    draining=(async()=>{
      do {
        again=false;
        while(!stopped) {
          const attempt=generation;
          const settings=await getSettings();
          if(stopped || generation!==attempt || !settings.enabled || !settings.token) break;
          let claimed;
          try {
            claimed=await claimRequest(settings.token,fetcher,{catalogSync:!!syncCatalogRequest,courseActivity,provider});
          } catch(error) {
            if(stopped || generation!==attempt) break;
            throw error;
          }
          if(!claimed.job) {
            if(stopped || generation!==attempt) break;
            if(claimed.retryClaim) continue;
            if(claimed.blocked==='needs_login') await update({state:'needs_login',message:loginMessage});
            break;
          }
          const {requestId,leaseId,metadata,sync}=claimed.job;
          const isSync=claimed.job.kind==='catalog-sync';
          const controller=new AbortController();
          transfer=controller;
          let leaseTimer,leaseError,finishing=false,progress=isSync?{phase:'discovering'}:undefined,renewing=Promise.resolve();
          const current=()=>!stopped && generation===attempt;
          const show=value=>current()?update({...value,requestId}):undefined;
          const assertActive=async()=>{
            const latest=await getSettings();
            if(!current() || !latest.enabled || latest.token!==settings.token) {
              throw Object.assign(new Error('Model requests paused or connection changed.'),{code:'PAUSED'});
            }
            if(leaseError) throw leaseError;
          };
          const renew=()=>{
            renewing=renewing.then(async()=>{
              await assertActive();
              await progressRequest({requestId,leaseId,progress},settings.token,fetcher,{provider});
            });
            return renewing;
          };
          const finish=async value=>{
            clearInterval(leaseTimer);
            await renewing.catch(()=>{});
            finishing=true;
            return finishRequest({requestId,leaseId,...value},settings.token,fetcher,{provider});
          };
          try {
            await assertActive();
            await show({state:'fetching',message:isSync?'Refreshing Brightspace catalog…':'Fetching: '+metadata.title});
            if(isSync || documentHeartbeat) {
              leaseTimer=setInterval(()=>{void renew().catch(error=>{leaseError=error;controller.abort();});},leaseHeartbeatMs);
            }
            if(isSync) {
              const onProgress=async value=>{
                progress=value;
                await renew();
                await show({state:'fetching',message:'Catalog sync: '+progress.phase+(progress.total!=null?' · '+progress.completed+'/'+progress.total+' courses':'')});
              };
              const result=await syncCatalogRequest(sync,{onProgress,assertActive});
              await assertActive();
              const finished=await finish({result,code:result.code});
              await show({state:finished.state,message:finished.state==='ready'?'Brightspace catalog refreshed. No files downloaded.':finished.error});
              if(result.code==='NEEDS_LOGIN' || result.code==='PAUSED') break;
              continue;
            }
            if(metadata.assignmentId!=null) {
              // The assignment may have closed, or its attachment changed while queued.
              const {courseId,assignmentId,topicId:fileId,courseTitle}=metadata;
              const live=await readCourseActivity('request_assignment_attachment',{courseId,assignmentId,fileId},
                {courseTitle,fetcher,prepareOnly:true,signal:controller.signal});
              if(live.metadata.title!==metadata.title || live.metadata.sourceUrl!==metadata.sourceUrl) {
                throw Object.assign(new Error('The assignment attachment changed. Request it again.'),{code:'ACCESS_DENIED'});
              }
              await assertActive();
            }
            const result=await cacheDocumentMetadata(metadata,settings.token,fetcher,undefined,{signal:controller.signal,assertActive});
            // The upload is committed. A late pause must not undo it or overwrite paused UI.
            await finish({});
            await show({state:'ready',message:'Ready: '+metadata.title,documentId:result.id});
          } catch(error) {
            if(finishing) {
              if(current()) throw error;
              break;
            }
            const code=!current()?'PAUSED':failureCode(leaseError || error);
            try {await finish({code});} catch(failure) {if(current())throw failure;}
            if(code==='PAUSED') break;
            await show({state:code==='NEEDS_LOGIN'?'needs_login':'failed',message:code==='NEEDS_LOGIN'?loginMessage:'Retrieval failed: '+error.message});
            if(code==='NEEDS_LOGIN') break;
          } finally {
            clearInterval(leaseTimer);
            if(transfer===controller) transfer=null;
          }
        }
      } while(again && !stopped);
    })();
    try {await draining;} catch(error) {if(!stopped) await update({state:'disconnected',message:`Retrieval connection interrupted: ${error.message}`});}
    finally {draining=null;}
  }
  async function connect() {
    if(connecting || socket) return;
    connecting=true;stopped=false;const attempt=++generation;
    clearTimeout(reconnect);reconnect=null;
    try {
      const settings=await getSettings();
      if(stopped || attempt!==generation || !settings.enabled || !settings.token) return;
      // An absent/stopped companion is an expected state. Avoid opening noisy
      // sockets until its authenticated HTTP endpoint is actually reachable.
      const status=await companionStatus(settings.token,fetcher,{timeoutMs:5000,provider});
      if(stopped || attempt!==generation) return;
      documentHeartbeat=status.capabilities?.includes(genericFiles)===true;
      const current=new Socket(sourceEndpoint(url,provider));socket=current;
      let lastSeen=Date.now(),authenticated=false;
      deadline=setTimeout(()=>release(current,'The companion connection timed out. Retrying automatically; requests stay saved.'),connectionTimeoutMs);
      current.onopen=()=>{
        if(current!==socket) return;
        current.send(JSON.stringify({type:'authenticate',token:settings.token,capabilities}));
      };
      current.onmessage=event=>{
        if(current!==socket) return;
        try {
          const message=JSON.parse(event.data);
          if(message.type==='pong') lastSeen=Date.now();
          if(authenticated && courseActivity && message.type==='course-activity') void runActivity(message,current,settings.token);
          if(message.type==='course-activity-cancel' && activity?.id===message.requestId) activity.controller.abort();
          if(['ready','work-available'].includes(message.type)) {
            if(message.type==='ready' && !authenticated) {
              authenticated=true;lastSeen=Date.now();retryMs=5000;clearTimeout(deadline);deadline=null;
              heartbeat=setInterval(()=>{
                if(current!==socket) return;
                if(Date.now()-lastSeen>heartbeatMs*2.5) {release(current,'The companion connection went idle. Reconnecting; requests stay saved.');return;}
                if(current.readyState===1) {current.send(JSON.stringify({type:'ping'}));void drain();}
              },heartbeatMs);
              void update({state:'connected',message:'Automatic retrieval connected. Ready for ChatGPT requests.'});
            }
            void drain();
          }
        } catch {}
      };
      current.onerror=()=>release(current,'The browser could not connect to the companion. Retrying automatically; requests stay saved.');
      current.onclose=()=>release(current,'Waiting for the companion connection. Requests stay saved.');
    } catch(error) {if(attempt===generation) retry(`Companion unavailable: ${error.message}. Start Brightspace Context; requests stay saved.`);}
    finally {if(attempt===generation) connecting=false;}
  }
  function stop() {stopped=true;interrupt();connecting=false;clearTimeout(reconnect);clearTimeout(deadline);clearInterval(heartbeat);reconnect=heartbeat=deadline=null;const old=socket;socket=null;try {old?.close();} catch {}}
  return {connect,drain,stop};
}
