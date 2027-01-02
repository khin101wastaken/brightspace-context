import {genericFiles,workerCapabilities} from './retrieval-protocol.js';
import {sourceEndpoint} from './sources.js';
import {downloadableFile} from './file-downloads.js';
import {documentFormat,isUnexpectedHtml,validateDocument,MAX_FILE_BYTES} from './document-formats.js';
import {assignmentAttachmentFormat} from './activity-protocol.js';
export const COMPANION_URL='http://127.0.0.1:47653';
const documentRequests=new Map();

async function request(path,{token,method='GET',body,headers={},timeoutMs=30000,provider='nyu',signal,redirect}={},fetcher=fetch) {
  const timeout=AbortSignal.timeout(timeoutMs);
  const response=await fetcher(COMPANION_URL+sourceEndpoint(path,provider),{method,headers:{...headers,...(token?{Authorization:`Bearer ${token}`}:{})},body,signal:signal?AbortSignal.any([signal,timeout]):timeout,...(redirect!==undefined?{redirect}:{})});
  const result=await response.json();
  if(!response.ok) throw Object.assign(new Error(result.error || `Companion request failed (HTTP ${response.status}).`),{status:response.status,code:result.code});
  return result;
}
export async function pairCompanion(code,fetcher=fetch) {
  if(typeof code!=='string' || !/^[a-f0-9]{10}$/i.test(code.trim())) throw new Error('Enter the 10-character pairing code printed by the companion.');
  return request('/v1/pair',{method:'POST',body:JSON.stringify({code:code.trim()}),headers:{'Content-Type':'application/json'}},fetcher);
}
export const resumeCompanion=(pairing,fetcher=fetch)=>request('/v1/session',{token:pairing?.token,method:'POST',body:JSON.stringify(pairing?.credential?{credential:pairing.credential}:{}),headers:{'Content-Type':'application/json'},timeoutMs:5000},fetcher);
export const setCompanionSettings=(value,token,fetcher=fetch)=>request('/v1/settings',{token,method:'POST',body:JSON.stringify(value),headers:{'Content-Type':'application/json'}},fetcher);
// A privileged extension GET may omit Origin. POST keeps the companion's
// existing origin + token checks without treating a healthy process as offline.
export const companionStatus=(token,fetcher=fetch,{timeoutMs=5000,provider='nyu',signal}={})=>request('/v1/status',{token,signal,method:'POST',body:'{}',headers:{'Content-Type':'application/json'},timeoutMs,provider},fetcher);
export const syncCatalog=(snapshot,token,fetcher=fetch,{provider=snapshot.provider??'nyu'}={})=>request('/v1/catalog/semesters',{token,method:'PUT',provider,body:JSON.stringify(snapshot),headers:{'Content-Type':'application/json'}},fetcher);
export const claimRequest=(token,fetcher=fetch,{catalogSync=false,courseActivity=false,provider='nyu'}={})=>request('/v1/requests/claim',{token,provider,method:'POST',body:JSON.stringify({capabilities:workerCapabilities({catalogSync,courseActivity})}),headers:{'Content-Type':'application/json'}},fetcher);
export const finishRequest=(value,token,fetcher=fetch,{provider='nyu'}={})=>request('/v1/requests/finish',{token,provider,method:'POST',body:JSON.stringify(value),headers:{'Content-Type':'application/json'}},fetcher);
export const progressRequest=(value,token,fetcher=fetch,{provider='nyu'}={})=>request('/v1/requests/progress',{token,provider,method:'POST',body:JSON.stringify(value),headers:{'Content-Type':'application/json'}},fetcher);
export const retryLoginRequests=(token,fetcher=fetch,{provider='nyu'}={})=>request('/v1/requests/retry-login',{token,provider,method:'POST'},fetcher);
export const handoverSyncSchedule=(payload,token,fetcher=fetch)=>request('/v1/sync-schedule/handover',{token,method:'POST',body:JSON.stringify(payload),headers:{'Content-Type':'application/json'},timeoutMs:5000,redirect:'error'},fetcher);
// A privileged extension GET may omit Origin. POST keeps the companion's
// existing origin + token checks without treating a healthy companion as offline or rejecting rollback checks.
export const getCompanionSyncSchedule=(token,fetcher=fetch)=>request('/v1/sync-schedule/status',{token,method:'POST',body:'{}',headers:{'Content-Type':'application/json'},timeoutMs:5000,redirect:'error'},fetcher);
export const setCompanionSyncSchedule=(semesterId,token,fetcher=fetch)=>request('/v1/sync-schedule',{token,method:'POST',body:JSON.stringify({semesterId}),headers:{'Content-Type':'application/json'},timeoutMs:5000,redirect:'error'},fetcher);

export function documentMetadata(catalog,key) {
  const entry=catalog?.entries.find(e=>e.key===key),file=downloadableFile(entry,{provider:catalog?.provider??'nyu'});
  if(!file || !documentFormat(file.url,{provider:catalog?.provider??'nyu'})) throw new Error('This item is not an accessible Brightspace-hosted file.');
  const byKey=new Map(catalog.entries.map(e=>[e.key,e])),modulePath=[],seen=new Set([key]);
  for(let parent=byKey.get(entry.parentKey);parent;parent=byKey.get(parent.parentKey)) {
    if(seen.has(parent.key)) throw new Error('Invalid module hierarchy. Rescan the course.');
    seen.add(parent.key);modulePath.unshift(parent.title);
  }
  return {...(catalog.provider?{provider:catalog.provider}:{}),courseId:catalog.courseId,topicId:entry.id,title:entry.title,courseTitle:catalog.title,modulePath,sourceUrl:file.url,lastModifiedAt:entry.lastModifiedAt || null};
}

export async function cacheDocument(catalog,key,token,fetcher=fetch,onPhase=()=>{}) {
  return cacheDocumentMetadata(documentMetadata(catalog,key),token,fetcher,onPhase);
}
export function cacheDocumentMetadata(metadata,token,fetcher=fetch,onPhase=()=>{},{signal,assertActive}={}) {
  if(signal) return fetchDocumentMetadata(metadata,token,fetcher,onPhase,signal,assertActive);
  const key=JSON.stringify([token,metadata?.courseId,metadata?.topicId,metadata?.sourceUrl,metadata?.lastModifiedAt]);
  if(documentRequests.has(key)) return documentRequests.get(key);
  const task=fetchDocumentMetadata(metadata,token,fetcher,onPhase).finally(()=>documentRequests.delete(key));
  documentRequests.set(key,task);return task;
}
async function fetchDocumentMetadata(metadata,token,fetcher,onPhase,signal,assertActive) {
  if(!token) throw new Error('Start the companion and pair it in the Local cache panel first.');
  const provider=metadata?.provider??'nyu';
  const format=metadata?.assignmentId!=null?assignmentAttachmentFormat(metadata,provider):documentFormat(metadata?.sourceUrl,{provider});
  if(!format) throw new Error('Only accessible Brightspace-hosted files may be retrieved.');
  if(!format.builtInReader) {
    const status=await companionStatus(token,fetcher,{provider,signal});
    if(!status.capabilities?.includes(genericFiles)) {
      throw Object.assign(new Error('Update the desktop companion to retrieve this file type.'),{code:'UPDATE_COMPANION'});
    }
  }
  await assertActive?.();
  onPhase('Checking local cache…');
  const lookup=await request('/v1/cache/lookup',{token,provider,signal,method:'POST',body:JSON.stringify(metadata),headers:{'Content-Type':'application/json'}},fetcher);
  if(lookup.hit) return {...lookup,source:'cache'};
  onPhase(`Fetching ${format.extension?.toUpperCase() || 'file'} from Brightspace…`);
  let response;
  const timeout=AbortSignal.timeout(90000);
  try {response=await fetcher(metadata.sourceUrl,{credentials:'include',redirect:'manual',signal:signal?AbortSignal.any([signal,timeout]):timeout});}
  catch {throw Object.assign(new Error('Chrome could not fetch this document. Check your connection and Brightspace sign-in.'),{code:'NETWORK_ERROR'});}
  if(response.status===401 || response.redirected || response.type==='opaqueredirect' || (response.status>=300 && response.status<400)) throw Object.assign(new Error('Sign into Brightspace in Chrome, then retry caching this document.'),{code:'NEEDS_LOGIN'});
  if(response.status===403) throw Object.assign(new Error('Brightspace denied access to this document.'),{code:'ACCESS_DENIED'});
  if(!response.ok) throw new Error(`Brightspace document request failed (HTTP ${response.status}).`);
  const mime=(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if(isUnexpectedHtml(mime,format)) {await response.body?.cancel();throw Object.assign(new Error('Brightspace returned a web page instead of the requested file. Check your sign-in.'),{code:'NEEDS_LOGIN'});}
  // Office downloads may be labelled ZIP/octet-stream by the LMS. Validate
  // package contents below, independently of the response's Content-Type.
  if(format.builtInReader && !['',format.mimeType,'application/octet-stream',...(format.extension==='pdf'?[]:['application/zip','application/x-zip-compressed'])].includes(mime)) {await response.body?.cancel();throw Object.assign(new Error('Brightspace returned an unexpected document type.'),{code:format.extension==='pdf'?'INVALID_PDF':'INVALID_FILE'});}
  const limit=Math.min(lookup.maxFileBytes??lookup.maxPdfBytes,MAX_FILE_BYTES);
  if(!Number.isSafeInteger(limit) || limit<=0) throw new Error('Invalid companion upload limit.');
  if(Number(response.headers.get('content-length'))>limit) {await response.body?.cancel();throw new Error('Document exceeds the 50 MB per-file limit.');}
  const reader=response.body?.getReader();if(!reader) throw new Error('The document response has no body.');
  const chunks=[];let length=0;
  try {
    while(true) {const {done,value}=await reader.read();if(done) break;length+=value.length;if(length>limit) {await reader.cancel();throw new Error('Document exceeds the 50 MB per-file limit.');}chunks.push(value);}
  } finally {reader.releaseLock();}
  const blob=new Blob(chunks,{type:format.mimeType});
  validateDocument(new Uint8Array(await blob.arrayBuffer()),format);
  await assertActive?.();
  onPhase('Saving to local cache…');
  signal?.throwIfAborted();
  const saved=await request(`/v1/cache/uploads/${lookup.uploadId}`,{token,provider,signal,method:'PUT',body:blob,headers:{'Content-Type':format.mimeType}},fetcher);
  return {...saved,source:'brightspace'};
}
export function createRetrievalReporter(getSettings,fetcher=fetch,onControl) {
  let running=null,dirty=false;
  async function sendLatest() {
    try {
      const settings=await getSettings();
      if(typeof settings?.token!=='string' || !settings.token.trim() || typeof settings.enabled!=='boolean') return;
      const result=await request('/v1/retrieval-state',{
        token:settings.token,method:'POST',body:JSON.stringify({enabled:settings.enabled}),
        headers:{'Content-Type':'application/json'},timeoutMs:5000,redirect:'error',
      },fetcher);
      if(result?.control===true) onControl?.(settings.token);
    } catch {
      // Older or offline companions must never delay a local pause or resume.
    }
  }
  // Serialize reads and sends. A change during a request needs one fresh read.
  return ()=>{
    dirty=true;
    running??=(async()=>{
      while(dirty) {
        dirty=false;
        await sendLatest();
      }
      running=null;
    })();
    return running;
  };
}

// This socket carries only preference changes. It never claims retrieval work.
export function createChromeRetrievalControl(apply,Socket=WebSocket) {
  let socket,token;
  function close() {
    const old=socket;
    socket=token=undefined;
    old?.close();
  }
  function connect(pairingToken) {
    if(socket && token===pairingToken) return;
    close();
    const current=new Socket(COMPANION_URL.replace('http:','ws:')+'/v1/retrieval-control');
    socket=current;
    token=pairingToken;
    let ready=false;
    current.onopen=()=>{
      if(current===socket) current.send(JSON.stringify({type:'authenticate',token:pairingToken}));
    };
    current.onclose=current.onerror=()=>{if(current===socket) close();};
    current.onmessage=async event=>{
      if(current!==socket || current.readyState!==1) return;
      let message;
      try {message=JSON.parse(event.data);} catch {return;}
      if(message?.type==='ready') ready=true;
      if(!ready) return;
      if(message?.type==='ping') current.send(JSON.stringify({type:'pong'}));
      if(message?.type!=='retrieval-change' || typeof message.enabled!=='boolean' ||
        typeof message.id!=='string' || !/^[a-f0-9-]{36}$/.test(message.id)) return;
      let enabled=null;
      try {
        const actual=await apply(message.enabled,pairingToken,()=>current===socket && current.readyState===1);
        if(actual===message.enabled) enabled=actual;
      } catch {
        // A missing or unverified write cannot confirm the desktop request.
      }
      if(current===socket && current.readyState===1)
        current.send(JSON.stringify({type:'retrieval-result',id:message.id,enabled}));
    };
  }
  return {connect,close};
}

export function createRetrievalController({storage,getSettings,workers={},setStatus=async()=>{},reportRetrieval=()=>{}}={}) {
  let settingChange=Promise.resolve();
  let refreshGen=0;

  function stopWorkers() {
    refreshGen+=1;
    for(const worker of Object.values(workers)) worker.stop();
  }

  function refresh() {
    const workerList=Object.values(workers);
    if(!workerList.length) return Promise.resolve();
    const gen=++refreshGen;
    for(const worker of workerList) worker.stop();
    void reportRetrieval();
    return (async()=>{
      const settings=await getSettings();
      if(gen!==refreshGen) return;
      if(settings.enabled && settings.token) {
        await Promise.all(workerList.map(worker=>worker.connect()));
      } else {
        const message=settings.enabled?'Pair the companion to enable retrieval.':'Automatic retrieval paused.';
        await Promise.all(['nyu','demo'].map(provider=>gen===refreshGen?setStatus(provider,{state:'paused',message}):undefined));
      }
    })().catch(()=>{});
  }

  function setRetrieval(enabled,token,isCurrent=()=>true) {
    const change=settingChange.then(async()=>{
      if(typeof enabled!=='boolean') throw new Error('Invalid retrieval setting.');
      if(token && ((await getSettings()).token!==token || !isCurrent())) throw new Error('Pairing changed.');
      let writeSucceeded=false;
      try {
        await storage.set({automaticRetrieval:enabled});
        writeSucceeded=true;
        const stored=await storage.get('automaticRetrieval');
        if(stored.automaticRetrieval!==enabled) {
          writeSucceeded=false;
          throw new Error('Could not verify retrieval setting.');
        }
        if(token && ((await getSettings()).token!==token || !isCurrent()))
          throw new Error('Pairing changed.');
      } catch(error) {
        // Reconcile runtime workers whenever the write succeeded and a later check rejected.
        if(writeSucceeded) void refresh();
        throw error;
      }
      // Pause stops workers synchronously; resume starts reconnect without
      // delaying confirmation of verified Chrome storage.
      void refresh();
      return enabled;
    });
    settingChange=change.catch(()=>{});
    return change;
  }

  function runPairingChange(fn) {
    const task=settingChange.then(async()=>{
      stopWorkers();
      return fn();
    });
    settingChange=task.catch(()=>{});
    return task;
  }

  return {setRetrieval,refresh,stopWorkers,runPairingChange};
}
