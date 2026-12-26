import {genericFiles,workerCapabilities} from './retrieval-protocol.js';
import {sourceEndpoint} from './sources.js';
import {downloadableFile} from './file-downloads.js';
import {documentFormat,isUnexpectedHtml,validateDocument,MAX_FILE_BYTES} from './document-formats.js';
import {assignmentAttachmentFormat} from './activity-protocol.js';
export const COMPANION_URL='http://127.0.0.1:47653';
const documentRequests=new Map();

async function request(path,{token,method='GET',body,headers={},timeoutMs=30000,provider='nyu',signal}={},fetcher=fetch) {
  const timeout=AbortSignal.timeout(timeoutMs);
  const response=await fetcher(COMPANION_URL+sourceEndpoint(path,provider),{method,headers:{...headers,...(token?{Authorization:`Bearer ${token}`}:{})},body,signal:signal?AbortSignal.any([signal,timeout]):timeout});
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
  try {response=await fetcher(metadata.sourceUrl,{credentials:'include',redirect:metadata.assignmentId!=null?'manual':'error',signal:signal?AbortSignal.any([signal,timeout]):timeout});}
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
