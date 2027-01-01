import {sourceStorage,sourceConfig,sourceKey} from './sources.js';
import {createPrivateStorage} from './private-storage.js';
import {downloadPlan,preflightFile,downloadState} from './file-downloads.js';
import {pairCompanion,companionStatus,cacheDocument,syncCatalog,retryLoginRequests,setCompanionSettings,handoverSyncSchedule,getCompanionSyncSchedule,setCompanionSyncSchedule,createRetrievalReporter,createChromeRetrievalControl,createRetrievalController} from './companion-client.js';
import {scanSemester} from './semester.js';
import {listBrightspaceSemesters,listSemesterCourses,readCourseOutline} from './brightspace-client.js';
import {createRetrievalWorker} from './retrieval-worker.js';
import {createAutoSync} from './auto-sync.js';

const rootStorage=createPrivateStorage({local:chrome.storage.local,session:chrome.storage.session,changed:chrome.storage.onChanged});
// Injected download fallbacks need no access to persistent extension data.
void chrome.storage.local.setAccessLevel?.({accessLevel:'TRUSTED_CONTEXTS'});
const privateStorage=sourceStorage(rootStorage);
let retrievalWorker=null;const workers={};
async function retrievalSettings() {
  const settings=await privateStorage.get(['companionPairing','automaticRetrieval']);
  return {token:settings.companionPairing?.token,enabled:settings.automaticRetrieval!==false};
}
const control=createChromeRetrievalControl((enabled,token,isCurrent)=>retrievalController.setRetrieval(enabled,token,isCurrent));
const reportRetrieval=createRetrievalReporter(retrievalSettings,fetch,control.connect);
const retrievalController=createRetrievalController({
  storage:privateStorage,
  getSettings:retrievalSettings,
  workers,
  setStatus:(provider,value)=>sourceStorage(rootStorage,provider).set({retrievalStatus:value}),
  reportRetrieval,
});
const isSemesterId=value=>typeof value==='string' && /^\d{1,64}$/.test(value);
const isValidGeneration=value=>value===undefined || (Number.isSafeInteger(value) && value>=0);
const isValidLegacyUpdatedAt=value=>typeof value==='number' && Number.isFinite(value) && value>0;
let pairingGeneration=0,ownershipGeneration=0,mirrorGeneration=0,handoverTask=null,companionHandoverObserved=false,scheduleTransition=Promise.resolve(),scheduleSetQueue=Promise.resolve();
function runScheduleTransition(fn) {
  const task=scheduleTransition.then(fn);
  scheduleTransition=task.catch(()=>{});
  return task;
}
function runScheduleSet(fn) {
  const task=scheduleSetQueue.then(fn);
  scheduleSetQueue=task.catch(()=>{});
  return task;
}
function isHandoverMarker(marker) {
  return marker?.version===1 && (marker.owner==='companion' || marker.owner==='pending');
}
function parseCompanionSyncSchedule(value) {
  if(!value || typeof value!=='object' || Array.isArray(value)) return null;
  const {owner,handedOver,unsupported,semesterId,enabledAt,lastAttemptAt}=value;
  if(!['companion','chrome','unsupported'].includes(owner)) return null;
  if(typeof handedOver!=='boolean' || typeof unsupported!=='boolean') return null;
  const consistent=(owner==='companion' && handedOver && !unsupported) ||
    (owner==='chrome' && !handedOver && !unsupported) ||
    (owner==='unsupported' && !handedOver && unsupported);
  if(!consistent) return null;
  if(semesterId!==null && !isSemesterId(semesterId)) return null;
  if(enabledAt!==null && enabledAt!==undefined && (typeof enabledAt!=='number' || !Number.isFinite(enabledAt) || enabledAt<=0)) return null;
  if(owner==='companion' && semesterId!==null && (typeof enabledAt!=='number' || !Number.isFinite(enabledAt) || enabledAt<=0)) return null;
  if(semesterId===null && enabledAt!==null && enabledAt!==undefined) return null;
  const validAttempt=lastAttemptAt===null || lastAttemptAt===undefined
    ? null
    : typeof lastAttemptAt==='number' && Number.isFinite(lastAttemptAt)?lastAttemptAt:undefined;
  if(validAttempt===undefined) return null;
  return {owner,handedOver,unsupported,semesterId,enabledAt:enabledAt??null,lastAttemptAt:validAttempt};
}
async function persistCompanionSchedule(parsed,startGen,expectedToken,expectedOwnershipGen,expectedMirrorGen,{clearLegacyUpdatedAt=false}={}) {
  return runScheduleTransition(async()=>{
    if(
      pairingGeneration!==startGen ||
      (expectedOwnershipGen!==undefined && ownershipGeneration!==expectedOwnershipGen) ||
      (expectedMirrorGen!==undefined && mirrorGeneration!==expectedMirrorGen) ||
      (await privateStorage.get('companionPairing')).companionPairing?.token!==expectedToken
    ) {
      return {stale:true,persisted:false};
    }
    if(!clearLegacyUpdatedAt && isValidLegacyUpdatedAt((await privateStorage.get('legacyScheduleUpdatedAt')).legacyScheduleUpdatedAt)) {
      return {stale:true,persisted:false};
    }
    const currentMarker=(await privateStorage.get('syncSchedulerHandover')).syncSchedulerHandover;
    const hasCurrentCompanion=currentMarker?.version===1 && currentMarker?.owner==='companion';
    companionHandoverObserved=true;
    if(!hasCurrentCompanion) {
      try {
        await privateStorage.set({syncSchedulerHandover:{version:1,owner:'companion'}});
        ownershipGeneration+=1;
      } catch {
        // Leave any prior durable pending/companion marker intact; if no durable marker
        // was written at all, fail closed without mirroring an enabled schedule.
        await privateStorage.remove(['autoCatalogSync','autoCatalogAttempt']).catch(()=>{});
        return {stale:false,persisted:false};
      }
    }
    mirrorGeneration+=1;
    await mirrorAuthoritativeSchedule(parsed);
    if(clearLegacyUpdatedAt) await privateStorage.remove('legacyScheduleUpdatedAt').catch(()=>{});
    return {stale:false,persisted:true};
  });
}
async function mirrorAuthoritativeSchedule(result) {
  if(result?.owner!=='companion' || result.handedOver!==true || result.unsupported!==false) return;
  if(result.semesterId===null) {
    await privateStorage.remove(['autoCatalogSync','autoCatalogAttempt']).catch(()=>{});
    return;
  }
  if(isSemesterId(result.semesterId) && typeof result.enabledAt==='number' && Number.isFinite(result.enabledAt) && result.enabledAt>0) {
    const mirrored={semesterId:result.semesterId,enabledAt:result.enabledAt};
    if(typeof result.lastAttemptAt==='number' && Number.isFinite(result.lastAttemptAt)) {
      await privateStorage.set({
        autoCatalogSync:mirrored,
        autoCatalogAttempt:{semesterId:result.semesterId,enabledAt:result.enabledAt,at:result.lastAttemptAt},
      }).catch(()=>{});
    } else {
      await privateStorage.set({autoCatalogSync:mirrored}).catch(()=>{});
      await privateStorage.remove('autoCatalogAttempt').catch(()=>{});
    }
  }
}
async function hasStoredHandoverMarker() {
  if(companionHandoverObserved) return true;
  const localRaw=await chrome.storage.local.get('syncSchedulerHandover');
  if(localRaw?.syncSchedulerHandover!==undefined) return true;
  const sessionRaw=await chrome.storage.session?.get?.('private:syncSchedulerHandover');
  return sessionRaw?.['private:syncSchedulerHandover']!==undefined;
}
async function hasStoredLegacySchedule() {
  const localRaw=await chrome.storage.local.get('autoCatalogSync');
  if(localRaw?.autoCatalogSync!=null) return true;
  const sessionRaw=await chrome.storage.session?.get?.('private:autoCatalogSync');
  return sessionRaw?.['private:autoCatalogSync']!=null;
}
async function handleLegacyCompanionFallback(hadPriorHandover,startGen,expectedToken,{isHandoverAttempt=false,expectedOwnershipGen=ownershipGeneration}={}) {
  return runScheduleTransition(async()=>{
    if(pairingGeneration!==startGen || (expectedToken!==undefined && (await privateStorage.get('companionPairing')).companionPairing?.token!==expectedToken)) {
      return {handedOver:false,allowChromeSchedule:false};
    }
    if(!isHandoverAttempt && (handoverTask || ownershipGeneration!==expectedOwnershipGen)) {
      return {handedOver:false,allowChromeSchedule:false};
    }
    const currentMarker=(await privateStorage.get('syncSchedulerHandover')).syncSchedulerHandover;
    const hasCurrentCompanion=currentMarker?.version===1 && currentMarker?.owner==='companion';
    const hasCurrentPending=currentMarker?.version===1 && currentMarker?.owner==='pending';
    // Never delete or clear handover's write-ahead pending marker from a concurrent GET/SET 404.
    if(!isHandoverAttempt && hasCurrentPending) {
      return {handedOver:false,allowChromeSchedule:false};
    }
    const effectiveHadPrior=isHandoverAttempt
      ? (hadPriorHandover || companionHandoverObserved || hasCurrentCompanion)
      : (companionHandoverObserved || hasCurrentCompanion);
    if(effectiveHadPrior) {
      // Rollback from companion-owned or interrupted handover: clear local mirror so a
      // schedule disabled on desktop cannot silently resurrect in Chrome.
      try {
        const hadLegacySchedule=await hasStoredLegacySchedule();
        await privateStorage.remove(hadLegacySchedule?['syncSchedulerHandover','autoCatalogSync','autoCatalogAttempt','legacyScheduleUpdatedAt']:['syncSchedulerHandover','autoCatalogSync','autoCatalogAttempt']);
        companionHandoverObserved=false;
        ownershipGeneration+=1;
        return {handedOver:false,allowChromeSchedule:false,rolledBack:true};
      } catch {
        return {handedOver:false,allowChromeSchedule:false,rolledBack:false,cleanupFailed:true};
      }
    }
    if(!isHandoverAttempt) {
      return {handedOver:false,allowChromeSchedule:true};
    }
    try {
      await privateStorage.remove('syncSchedulerHandover');
      ownershipGeneration+=1;
      return {handedOver:false,allowChromeSchedule:true};
    } catch {
      return {handedOver:false,allowChromeSchedule:false,cleanupFailed:true};
    }
  });
}
function handoverSyncScheduleIfSupported() {
  if(handoverTask) return handoverTask;
  handoverTask=(async()=>{
    const startGen=pairingGeneration;
    let hadPriorHandover=companionHandoverObserved;
    let token;
    try {
      const initial=await privateStorage.get(['companionPairing','syncSchedulerHandover']);
      token=initial.companionPairing?.token;
      if(typeof token!=='string' || !token.trim()) return {handedOver:false,allowChromeSchedule:false};
      const initialMarker=initial.syncSchedulerHandover;
      hadPriorHandover=companionHandoverObserved || isHandoverMarker(initialMarker);
      // Probe companion capability before writing any pending marker so an offline or
      // legacy 0.10.1.8 companion never leaves a pending marker or clears a user schedule.
      // Once syncScheduler===true is confirmed, a write-ahead pending marker is intentional:
      // if an ambiguous handover failure is followed by a downgrade to legacy 0.10.1.8,
      // clearing the mirror fails closed rather than resurrecting a possibly-disabled schedule.
      const status=await companionStatus(token,fetch);
      if(pairingGeneration!==startGen || (await privateStorage.get('companionPairing')).companionPairing?.token!==token) {
        return {handedOver:false,allowChromeSchedule:false};
      }
      if(status?.syncScheduler!==true) {
        return await handleLegacyCompanionFallback(hadPriorHandover,startGen,token,{isHandoverAttempt:true});
      }
      // Atomically read the legacy schedule snapshot and persist the write-ahead pending
      // marker so no legacy edit can interleave between snapshot and handover intent.
      const prepared=await runScheduleTransition(async()=>{
        if(pairingGeneration!==startGen) return null;
        const data=await privateStorage.get(['companionPairing','autoCatalogSync','autoCatalogAttempt','syncSchedulerHandover','legacyScheduleUpdatedAt']);
        const savedMarker=data.syncSchedulerHandover;
        const hasCompanionMarker=savedMarker?.version===1 && savedMarker?.owner==='companion';
        const hasPendingMarker=savedMarker?.version===1 && savedMarker?.owner==='pending';
        const currentToken=data.companionPairing?.token;
        if(typeof currentToken!=='string' || !currentToken.trim() || currentToken!==token) return null;
        const rawSchedule=data.autoCatalogSync;
        const legacySchedule=rawSchedule && typeof rawSchedule==='object' && !Array.isArray(rawSchedule) && isSemesterId(rawSchedule.semesterId) && typeof rawSchedule.enabledAt==='number' && Number.isFinite(rawSchedule.enabledAt) && rawSchedule.enabledAt>0 && isValidGeneration(rawSchedule.generation)
          ? {semesterId:rawSchedule.semesterId,enabledAt:rawSchedule.enabledAt}
          : null;
        const legacyScheduleUpdatedAt=isValidLegacyUpdatedAt(data.legacyScheduleUpdatedAt)
          ? data.legacyScheduleUpdatedAt
          : undefined;
        const rawAttempt=data.autoCatalogAttempt;
        let legacyAttempt=null;
        if(legacySchedule) {
          if(typeof rawAttempt==='number' && Number.isFinite(rawAttempt) && rawSchedule.generation===undefined) {
            legacyAttempt={semesterId:legacySchedule.semesterId,enabledAt:legacySchedule.enabledAt,at:rawAttempt};
          } else if(
            rawAttempt && typeof rawAttempt==='object' && !Array.isArray(rawAttempt) &&
            rawAttempt.semesterId===legacySchedule.semesterId &&
            rawAttempt.enabledAt===legacySchedule.enabledAt &&
            isValidGeneration(rawAttempt.generation) &&
            (rawAttempt.generation??null)===(rawSchedule.generation??null) &&
            typeof rawAttempt.at==='number' && Number.isFinite(rawAttempt.at)
          ) {
            legacyAttempt={semesterId:rawAttempt.semesterId,enabledAt:rawAttempt.enabledAt,at:rawAttempt.at};
          }
        }
        if(!hasCompanionMarker && !hasPendingMarker) {
          await privateStorage.set({syncSchedulerHandover:{version:1,owner:'pending'}});
          ownershipGeneration+=1;
        }
        return {
          token:currentToken,
          ownershipGen:ownershipGeneration,
          mirrorGen:mirrorGeneration,
          hadPriorHandover:companionHandoverObserved || hasCompanionMarker || hasPendingMarker,
          legacySchedule,
          legacyAttempt,
          legacyScheduleUpdatedAt,
        };
      });
      if(!prepared) return {handedOver:false,allowChromeSchedule:false};
      token=prepared.token;
      hadPriorHandover=prepared.hadPriorHandover;
      const payload={
        version:1,
        legacySchedule:prepared.legacySchedule,
        legacyAttempt:prepared.legacyAttempt,
        ...(prepared.legacyScheduleUpdatedAt!==undefined?{legacyScheduleUpdatedAt:prepared.legacyScheduleUpdatedAt}:{}),
      };
      const parsed=parseCompanionSyncSchedule(await handoverSyncSchedule(payload,token));
      if(!parsed) return {handedOver:false,allowChromeSchedule:false};
      if(parsed.owner==='companion') {
        const outcome=await persistCompanionSchedule(parsed,startGen,token,prepared.ownershipGen,prepared.mirrorGen,{clearLegacyUpdatedAt:true});
        if(outcome.stale) return {handedOver:false,allowChromeSchedule:false};
        return {handedOver:true,allowChromeSchedule:false,semesterId:parsed.semesterId,enabledAt:parsed.enabledAt,unsupported:false,persisted:outcome.persisted};
      }
      if(parsed.owner==='unsupported') return {handedOver:false,allowChromeSchedule:false,unsupported:true};
      return {handedOver:false,allowChromeSchedule:false};
    } catch(error) {
      if(error?.status===404 || error?.status===405) {
        if(pairingGeneration===startGen) return await handleLegacyCompanionFallback(hadPriorHandover,startGen,token,{isHandoverAttempt:true});
        return {handedOver:false,allowChromeSchedule:false};
      }
      if(error?.status===409 && error?.code==='UNSUPPORTED_VERSION') return {handedOver:false,allowChromeSchedule:false,unsupported:true};
      return {handedOver:false,allowChromeSchedule:false};
    } finally {
      handoverTask=null;
    }
  })();
  return handoverTask;
}
function refreshRetrieval() {
  return retrievalController.refresh();
}
// The socket delivers requests immediately; an alarm reconnects a suspended
// worker or a companion that was restarted while Chrome remained open.
if(chrome.alarms?.onAlarm && chrome.runtime.onStartup) {
  for(const provider of ['nyu','demo']) {
    const storage=sourceStorage(rootStorage,provider);
    workers[provider]=createRetrievalWorker({provider,courseActivity:provider==='nyu',getSettings:retrievalSettings,report:value=>storage.set({retrievalStatus:value}),syncCatalogRequest:async(sync,{onProgress,assertActive})=>{
      if(!sync.semesterId) {await onProgress({phase:'discovering'});return availableSemesters(async(url,options)=>{await assertActive();return fetch(url,options);},{provider});}
      return syncSemester(sync,{remote:true,onProgress,assertActive,provider});
    }});
  }
  retrievalWorker=workers.nyu;
  const autoSync=createAutoSync({
    storage:privateStorage,
    busy:()=>Boolean(semesterTask),
    sync:semesterId=>syncSemester({semesterId,provider:'nyu'}),
  });
  const reconnect=()=>{
    void reportRetrieval();
    return Promise.all(Object.values(workers).map(worker=>worker.connect()));
  };
  chrome.alarms.onAlarm.addListener(alarm=>{
    if(alarm.name!=='retrieval-reconnect') return;
    reconnect().catch(()=>{});
    handoverSyncScheduleIfSupported().then(outcome=>outcome.allowChromeSchedule?autoSync.tick():false).catch(()=>{});
  });
  const start=async()=>{await chrome.alarms.create('retrieval-reconnect',{periodInMinutes:1});await reconnect();void handoverSyncScheduleIfSupported();};
  chrome.runtime.onStartup.addListener(()=>{start().catch(()=>{});});
  chrome.runtime.onInstalled.addListener(()=>{start().catch(()=>{});});
  start().catch(()=>{});
}

async function availableSemesters(fetcher=fetch,{provider='nyu'}={}) {
  const privateStorage=sourceStorage(rootStorage,provider);
  const semesters=await listBrightspaceSemesters(fetcher,{provider});
  await privateStorage.set({availableSemesters:semesters});return {semesters};
}
let semesterTask=null,semesterTaskId=null,semesterTaskRemote=false;
async function syncSemester(message,{remote=false,onProgress=async()=>{},assertActive=async()=>{},provider=message.provider??'nyu'}={}) {
  const privateStorage=sourceStorage(rootStorage,provider);
  if(typeof message.semesterId!=='string' || !/^\d+$/.test(message.semesterId)) throw new Error('Choose a semester in Resources first.');
  if(semesterTask) {if(semesterTaskId!==provider+':'+message.semesterId || semesterTaskRemote!==remote) throw new Error('Another semester is syncing. Wait for it to finish.');return semesterTask;}
  semesterTaskId=provider+':'+message.semesterId;semesterTaskRemote=remote;
  const task=(async()=>{
    const fetcher=async(url,options)=>{await assertActive();return fetch(url,options);};
    let progress={state:'running',semesterId:message.semesterId,phase:'loading',startedAt:Date.now()};
    const writeSync=async value=>{progress={...progress,...value};await privateStorage.set({semesterSync:progress});};
    await writeSync({message:'Loading the selected semester from Brightspace…'});
    try {
      await onProgress({phase:'discovering'});
      const {semesters}=await availableSemesters(fetcher,{provider});
      const selected=semesters.find(s=>s.semesterId===message.semesterId);
      if(!selected) throw new Error('This semester is no longer available. Refresh the semester list.');
      await onProgress({phase:'listing_courses'});
      const courses=await listSemesterCourses(selected.semesterId,fetcher,{provider});
      if(!courses.length) throw new Error('Brightspace returned no courses for this semester. No saved outlines were removed.');
      const semester={...selected,courses};
      const snapshot=await scanSemester(semester,{provider,
        readOutline:courseId=>readCourseOutline(courseId,fetcher,{provider}),
        saveCourse:catalog=>privateStorage.set({[`course:${catalog.courseId}`]:catalog}),
        onProgress:async update=>{
          const synced=update.courses.filter(course=>course.state==='complete').length;
          await writeSync({...update,phase:'scanning',message:update.title?`${semester.title}: syncing ${update.title}`:`${semester.title}: ${synced}/${update.total} course outlines synced`});
          await onProgress({phase:'scanning',completed:update.completed,total:update.total});
        },
      });
      const summary={...snapshot,courses:snapshot.courses.map(({entries,...course})=>({...course,entryCount:entries?.length??null}))};
      await privateStorage.set({[`semester:${semester.semesterId}`]:summary});
      const hosted=provider==='hosted-demo';
      await writeSync({phase:'saving',message:hosted?`${semester.title}: saving sample outlines…`:`${semester.title}: saving catalog to companion…`});
      await onProgress({phase:'saving',completed:snapshot.courses.length,total:snapshot.courses.length});
      if(remote || hosted) {
        const failed=snapshot.courses.filter(course=>course.status==='failed');
        const code=failed.some(course=>course.code==='NEEDS_LOGIN')?'NEEDS_LOGIN':failed.some(course=>course.code==='RATE_LIMITED')?'RATE_LIMITED':failed.length?'SYNC_FAILED':null;
        const message=`${snapshot.title}: ${snapshot.courses.length-failed.length}/${snapshot.courses.length} course outlines ${hosted?'synced':'scanned'}. No files downloaded.`;
        await writeSync({state:code?'failed':'complete',phase:'finished',message,finishedAt:Date.now()});
        return {snapshot,message,...(code?{code}:{})};
      }
      const pairing=(await privateStorage.get('companionPairing')).companionPairing;
      const complete=snapshot.courses.filter(c=>c.status==='complete').length;
      let transfer;
      try {
        if(!pairing?.token) throw new Error('Pair the local companion first.');
        transfer=await syncCatalog(snapshot,pairing.token);
      } catch(error) {
        const message=`Saved ${complete}/${snapshot.courses.length} course outlines locally. Companion sync failed: ${error.message} Start or pair the companion, then use Send saved catalog.`;
        await writeSync({state:'saved',phase:'finished',message,finishedAt:Date.now()});
        return {message};
      }
      const completionMessage=`${snapshot.title}: ${complete}/${snapshot.courses.length} courses synced to companion${complete<snapshot.courses.length?' · Some courses failed; expand their status below.':''}. No files downloaded.`;
      await writeSync({state:complete===snapshot.courses.length?'complete':'partial',phase:'finished',message:completionMessage,finishedAt:Date.now()});
      return {message:completionMessage,...transfer};
    } catch(error) {await writeSync({state:'failed',phase:'stopped',message:error.message,finishedAt:Date.now()});throw error;}
  })();
  semesterTask=task;
  try {return await task;} finally {semesterTask=null;semesterTaskId=null;}
}
async function sendSavedCatalog(provider='nyu') {
  if(provider==='hosted-demo') throw new Error('Hosted sample outlines stay in the browser.');
  const privateStorage=sourceStorage(rootStorage,provider);
  if(semesterTask) throw new Error('Wait for the semester scan to finish.');
  const values=await privateStorage.get(null),token=values.companionPairing?.token;
  if(!token) throw new Error('Pair the local companion first.');
  let count=0;
  for(const [key,semester] of Object.entries(values)) if(key.startsWith('semester:')) {
    const courses=semester.courses.map(course=>course.status==='complete'?{...course,...values[`course:${course.courseId}`]}:course);
    await syncCatalog({...semester,courses},token);count++;
  }
  if(!count) throw new Error('Scan a semester first.');
  return {message:`Sent ${count} saved semester catalog${count===1?'':'s'} to the companion.`};
}

const cacheRequests=new Map();
async function companionMessage(message) {
  const provider=message.provider??'nyu',privateStorage=sourceStorage(rootStorage,provider);
  sourceConfig(provider);
  if(message.type==='source-settings') {await rootStorage.set({activeSource:provider});return {provider};}
  if(provider==='hosted-demo') throw new Error('Choose NYU Brightspace or Local demo for companion features.');
  if(message.type==='disconnect-companion') {
    return retrievalController.runPairingChange(()=>runScheduleTransition(async()=>{
      pairingGeneration+=1;
      ownershipGeneration+=1;
      control.close();
      const nyuStorage=sourceStorage(rootStorage,'nyu');
      const hadHandover=await hasStoredHandoverMarker();
      const hadLegacySchedule=hadHandover && await hasStoredLegacySchedule();
      await nyuStorage.remove(hadHandover?['syncSchedulerHandover','autoCatalogSync','autoCatalogAttempt',...(hadLegacySchedule?['legacyScheduleUpdatedAt']:[])]:'syncSchedulerHandover');
      await privateStorage.remove('companionPairing');
      companionHandoverObserved=false;
      await Promise.all(['nyu','demo'].map(provider=>sourceStorage(rootStorage,provider).set({retrievalStatus:{state:'unpaired',message:'Pair this browser to enable retrieval.'}})));
      return {connected:false};
    }));
  }
  if(message.type==='pair-companion') {
    const result=await pairCompanion(message.code);
    return retrievalController.runPairingChange(()=>runScheduleTransition(async()=>{
      pairingGeneration+=1;
      ownershipGeneration+=1;
      control.close();
      const nyuStorage=sourceStorage(rootStorage,'nyu');
      const hadHandover=await hasStoredHandoverMarker();
      const hadLegacySchedule=hadHandover && await hasStoredLegacySchedule();
      await nyuStorage.remove(hadHandover?['syncSchedulerHandover','autoCatalogSync','autoCatalogAttempt',...(hadLegacySchedule?['legacyScheduleUpdatedAt']:[])]:'syncSchedulerHandover');
      companionHandoverObserved=false;
      await privateStorage.pair(result);
      void refreshRetrieval();
      void handoverSyncScheduleIfSupported();
      const {token,credential,storageKey,...stats}=result;return stats;
    }));
  }
  const pairing=(await privateStorage.get('companionPairing')).companionPairing;
  if(message.type==='retrieval-settings') {
    return {enabled:await retrievalController.setRetrieval(message.enabled)};
  }
  if(message.type==='sync-schedule-get') {
    if(!pairing?.token) return {handedOver:false,allowChromeSchedule:false};
    const startGen=pairingGeneration;
    const startOwnershipGen=ownershipGeneration;
    const startMirrorGen=mirrorGeneration;
    const saved=await privateStorage.get(['syncSchedulerHandover','legacyScheduleUpdatedAt']);
    if(isValidLegacyUpdatedAt(saved.legacyScheduleUpdatedAt)) {
      const handed=await handoverSyncScheduleIfSupported();
      if(handed.handedOver && handed.persisted!==false) {
        return {handedOver:true,allowChromeSchedule:false,semesterId:handed.semesterId,enabledAt:handed.enabledAt,unsupported:false};
      }
      if(handed.unsupported || handed.rolledBack || handed.cleanupFailed || handed.allowChromeSchedule===true) {
        return handed;
      }
      return {handedOver:false,allowChromeSchedule:false};
    }
    const savedMarker=saved.syncSchedulerHandover;
    const hasCompanionMarker=savedMarker?.version===1 && savedMarker?.owner==='companion';
    const hadPriorHandover=companionHandoverObserved || hasCompanionMarker;
    try {
      const parsed=parseCompanionSyncSchedule(await getCompanionSyncSchedule(pairing.token));
      if(!parsed) throw new Error('Companion returned an invalid automatic sync schedule.');
      if(parsed.owner==='companion') {
        const outcome=await persistCompanionSchedule(parsed,startGen,pairing.token,startOwnershipGen,startMirrorGen);
        if(outcome.stale) return {handedOver:false,allowChromeSchedule:false};
        if(!outcome.persisted) throw new Error('Could not record automatic sync handover.');
        return {handedOver:true,allowChromeSchedule:false,semesterId:parsed.semesterId,enabledAt:parsed.enabledAt,unsupported:false};
      }
      if(pairingGeneration!==startGen || (await privateStorage.get('companionPairing')).companionPairing?.token!==pairing.token) {
        return {handedOver:false,allowChromeSchedule:false};
      }
      if(parsed.owner==='unsupported') return {handedOver:false,allowChromeSchedule:false,unsupported:true};
      return {handedOver:false,allowChromeSchedule:false};
    } catch(error) {
      if(error?.status===404 || error?.status===405) {
        if(pairingGeneration===startGen) return await handleLegacyCompanionFallback(hadPriorHandover,startGen,pairing.token,{expectedOwnershipGen:startOwnershipGen});
        return {handedOver:false,allowChromeSchedule:false};
      }
      throw error;
    }
  }
  if(message.type==='sync-schedule-set' && message.mode==='legacy') {
    if(message.semesterId!==null && !isSemesterId(message.semesterId)) throw new Error('Invalid semester selection.');
    const startGen=pairingGeneration;
    const expectedToken=pairing?.token;
    return runScheduleTransition(async()=>{
      const current=await privateStorage.get(['companionPairing','syncSchedulerHandover']);
      if(pairingGeneration!==startGen || !current.companionPairing?.token || current.companionPairing.token!==expectedToken) {
        throw new Error('Pairing changed. Refresh this page and try again.');
      }
      if(companionHandoverObserved || isHandoverMarker(current.syncSchedulerHandover) || handoverTask) {
        throw new Error('Automatic sync ownership changed. Refresh this page and try again.');
      }
      const changedAt=Date.now();
      const autoCatalogSync=message.semesterId?{semesterId:message.semesterId,enabledAt:changedAt}:null;
      if(autoCatalogSync) await privateStorage.set({autoCatalogSync,legacyScheduleUpdatedAt:changedAt});
      else {
        await privateStorage.remove(['autoCatalogSync','autoCatalogAttempt']);
        await privateStorage.set({legacyScheduleUpdatedAt:changedAt});
      }
      ownershipGeneration+=1;
      mirrorGeneration+=1;
      return {handedOver:false,allowChromeSchedule:true,autoCatalogSync};
    });
  }
  if(message.type==='sync-schedule-set') {
    if(!pairing?.token) throw new Error('Start and pair the updated companion first.');
    if(message.semesterId!==null && !isSemesterId(message.semesterId)) throw new Error('Invalid semester selection.');
    const expectedToken=pairing.token;
    const initiatingGen=pairingGeneration;
    // Serialize companion-owned SET calls so concurrent tabs cannot deliver an older
    // response after a newer confirmed change and restore a stale Chrome mirror.
    return runScheduleSet(async()=>{
      const currentPairing=(await privateStorage.get('companionPairing')).companionPairing;
      if(pairingGeneration!==initiatingGen || !currentPairing?.token || currentPairing.token!==expectedToken) {
        throw new Error('Pairing changed.');
      }
      const startOwnershipGen=ownershipGeneration;
      const savedMarker=(await privateStorage.get('syncSchedulerHandover')).syncSchedulerHandover;
      const hasCompanionMarker=savedMarker?.version===1 && savedMarker?.owner==='companion';
      const hadPriorHandover=companionHandoverObserved || hasCompanionMarker;
      try {
        const parsed=parseCompanionSyncSchedule(await setCompanionSyncSchedule(message.semesterId,expectedToken));
        if(!parsed || parsed.owner!=='companion' || parsed.semesterId!==message.semesterId) {
          throw new Error('Companion did not confirm the automatic sync change.');
        }
        const outcome=await persistCompanionSchedule(parsed,initiatingGen,expectedToken,startOwnershipGen,undefined,{clearLegacyUpdatedAt:true});
        if(outcome.stale) throw new Error('Pairing changed.');
        if(!outcome.persisted) throw new Error('Could not record automatic sync handover.');
        return {handedOver:true,allowChromeSchedule:false,semesterId:parsed.semesterId,enabledAt:parsed.enabledAt,unsupported:false};
      } catch(error) {
        if(error?.status===404 || error?.status===405) {
          if(pairingGeneration===initiatingGen) return await handleLegacyCompanionFallback(hadPriorHandover,initiatingGen,expectedToken,{expectedOwnershipGen:startOwnershipGen});
          return {handedOver:false,allowChromeSchedule:false};
        }
        throw error;
      }
    });
  }
  if(message.type==='retry-requests') {
    if(!pairing?.token) throw new Error('Pair the companion first.');
    const result=await retryLoginRequests(pairing.token,fetch,{provider});await refreshRetrieval();return result;
  }
  if(message.type==='export-settings') {
    if(!pairing?.token)throw new Error('Start and pair the updated companion first.');
    if(typeof message.enabled!=='boolean')throw new Error('Invalid export setting.');
    return setCompanionSettings({allowTemporaryExports:message.enabled},pairing.token);
  }
  if(message.type==='companion-status') {
    await privateStorage.ensureSession();
    if(!pairing?.token) return {connected:false,error:'Start the companion, then enter its pairing code.'};
    const result=await companionStatus(pairing.token,fetch,{provider});
    if(retrievalWorker && !result.workerConnected) Promise.all(Object.values(workers).map(worker=>worker.connect())).catch(()=>{});
    return {connected:true,...result};
  }
  const {courseId,key}=message;
  if(!/^\d+$/.test(String(courseId)) || typeof key!=='string') throw new Error('Invalid document selection.');
  const requestKey=`${provider==='demo'?'demo:':''}cache:${courseId}:${key}`;
  if(cacheRequests.has(requestKey)) return cacheRequests.get(requestKey);
  const task=(async()=>{
    const catalog=(await privateStorage.get(`course:${courseId}`))[`course:${courseId}`];
    const update=record=>chrome.storage.session.set({[requestKey]:record});
    await update({state:'pending',message:'Checking local cache…'});
    let phaseWrites=Promise.resolve();
    try {
      const result=await cacheDocument(catalog,key,pairing?.token,fetch,(message)=>{phaseWrites=phaseWrites.then(()=>update({state:'pending',message}));});
      await phaseWrites;
      await update({state:'complete',source:result.source,bytes:result.entry.bytes,message:result.source==='cache'?'Cache hit. No download needed.':'Fetched and cached',id:result.id});
      return result;
    } catch(error) {await phaseWrites.catch(()=>{});await update({state:'failed',message:error.message});throw error;}
  })();
  cacheRequests.set(requestKey,task);
  try {return await task;} finally {cacheRequests.delete(requestKey);}
}

async function reconcile(id) {
  const storageKey=`download:${id}`, record=(await chrome.storage.session.get(storageKey))[storageKey];
  if(!record) return;
  const [item]=await chrome.downloads.search({id});
  if(!item) return;
  await chrome.storage.session.set({[storageKey]:{...record,...downloadState(item,record),nativeState:item.state,
    error:item.error || null,mime:item.mime || '',bytesReceived:item.bytesReceived ?? null,
    totalBytes:item.totalBytes ?? null,finalOrigin:(()=>{try{return new URL(item.finalUrl || item.url).origin;}catch{return null;}})()}});
}

async function downloadFile(message) {
  const provider=message.provider??'nyu',privateStorage=sourceStorage(rootStorage,provider);
  sourceConfig(provider);
  const {courseId,key}=message;
  if(!/^\d+$/.test(String(courseId)) || typeof key!=='string') throw new Error('Invalid download selection.');
  const catalog=(await privateStorage.get(`course:${courseId}`))[`course:${courseId}`];
  const plan=downloadPlan(catalog,key);
  const saveAs=message.saveAs===true;
  // Explicit alternative: let the user choose a location without nested-folder
  // creation. Never automatically retry a cancellation.
  if(saveAs) plan.filename=plan.filename.split('/').at(-1);
  const attemptKey=sourceKey(`attempt:${courseId}:${key}`,provider);
  const attempt={provider,courseId,key,startedAt:Date.now(),state:'starting',phase:'session-check',filename:plan.filename,sourceUrl:plan.url,saveMode:saveAs?'choose-location':'course-folders'};
  await chrome.storage.session.set({[attemptKey]:attempt});
  try {
  const metadata=await preflightFile(plan);
  attempt.phase='download-start';
  Object.assign(attempt,metadata);
  await chrome.storage.session.set({[attemptKey]:attempt});
  const id=await chrome.downloads.download({url:plan.url,filename:plan.filename,conflictAction:'uniquify',saveAs});
  const records=await chrome.storage.session.get(null);
  const old=Object.keys(records).filter(k=>k.startsWith('download:')).sort((a,b)=>(records[b].startedAt || 0)-(records[a].startedAt || 0));
  await chrome.storage.session.remove(old.slice(199).filter(k=>records[k].state!=='in_progress'));
  await chrome.storage.session.set({[`download:${id}`]:{...attempt,id,state:'in_progress',phase:'file-transfer',message:'Downloading…'}});
  await chrome.storage.session.remove(attemptKey);
  await reconcile(id);
  return {id};
  } catch(error) {
    const canceled=attempt.phase==='download-start' && /USER_CANCELED|cancel(?:ed|led) by the user/i.test(error.message);
    const message=canceled?'Chrome canceled the download before starting (USER_CANCELED). If no dialog appeared, try Save as… to choose a location.':`${attempt.phase==='download-start'?'Chrome could not start the download':'Download preflight failed'}: ${error.message}`;
    await chrome.storage.session.set({[attemptKey]:{...attempt,state:canceled?'canceled':'failed',message,error:canceled?'USER_CANCELED':error.message}});
    throw new Error(message);
  }
}

chrome.runtime.onMessage.addListener((message,sender,respond)=>{
  const page=sender.url?.split(/[?#]/)[0];
  if(sender.id!==chrome.runtime.id || !['popup.html','resources.html'].some(name=>page===chrome.runtime.getURL(name)) || !['source-settings','export-settings','download-file','pair-companion','disconnect-companion','companion-status','cache-file','sync-semester','list-semesters','send-catalog','retrieval-settings','retry-requests','sync-schedule-get','sync-schedule-set'].includes(message?.type)) return;
  (message.type==='list-semesters'?availableSemesters(fetch,{provider:message.provider??'nyu'}):message.type==='sync-semester'?syncSemester(message):message.type==='send-catalog'?sendSavedCatalog(message.provider??'nyu'):message.type==='download-file'?downloadFile(message):companionMessage(message)).then(result=>respond({ok:true,...result})).catch(error=>respond({ok:false,error:error.message,code:error.code || (error.status===401?'PAIRING_REQUIRED':null)}));
  return true;
});
chrome.downloads.onChanged.addListener(delta=>{reconcile(delta.id).catch(()=>{});});
