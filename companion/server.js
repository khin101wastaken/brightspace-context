import http from 'node:http';
import path from 'node:path';
import {createDemoLms} from './demo-lms.js';
import {randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {openCache,validateMetadata,cacheId,MAX_FILE_BYTES} from './cache.js';
import {openVault} from './vault.js';
import {openExports,EXPORT_TTL_MS} from './exports.js';
import {openCatalog,MAX_CATALOG_BYTES} from './catalog.js';
import {openRequests} from './requests.js';
import {createWorkerChannel} from './worker-channel.js';
import {safeLogger} from './logging.js';
import {createDocumentLinks} from './document-links.js';
import {createManagement} from './manage.js';
import {openAnalytics} from './analytics.js';
import {openSyncScheduler,listScheduleSemesters} from './sync-scheduler.js';
import {buildWorkspaceSnapshot,previewCachedDocument} from './workspace-view.js';
import {activityRequest,assignmentAttachmentUrl} from '../extension/activity-protocol.js';
import {acceptsFile,catalogSyncCapability} from '../extension/retrieval-protocol.js';

const same=(a,b)=>typeof a==='string' && typeof b==='string' && Buffer.byteLength(a)===Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a),Buffer.from(b));
async function body(req,limit) {
  const chunks=[];let length=0;
  for await(const chunk of req) {length+=chunk.length;if(length>limit) throw new Error('Request exceeds the size limit.');chunks.push(chunk);}
  return Buffer.concat(chunks);
}
export async function createCompanion({directory,port=47653,budgetBytes,pairingCode=randomBytes(5).toString('hex'),log=()=>{},vault,managementToken,analyticsOptions={}}={}) {
  if(!directory) throw new Error('Cache directory is required.');
  const emit=safeLogger(log);
  let cache,catalog,requests,demo,syncScheduler=null;
  const demoLms=createDemoLms();
  let client=null,settings={allowTemporaryExports:false},settingsQueue=Promise.resolve(),exports,primaryExports,analytics=null;
  const setExportsEnabled=enabled=>{
    if(typeof enabled!=='boolean') return Promise.reject(new Error('Invalid export setting.'));
    const task=settingsQueue.then(async()=>{
      const prev=settings.allowTemporaryExports;
      const next={allowTemporaryExports:enabled};
      if(enabled) {
        try {
          await primaryExports.setEnabled(true);
          await demo.exports.setEnabled(true);
          await vault.writeJson('settings.json',next);
          settings=next;
          return next;
        } catch(error) {
          const rollback=await Promise.allSettled([primaryExports.setEnabled(prev),demo.exports.setEnabled(prev)]);
          if(rollback.some(result=>result.status==='rejected')) {
            await Promise.allSettled([primaryExports.setEnabled(false),demo.exports.setEnabled(false)]);
            settings={allowTemporaryExports:false};
            throw new Error('Could not enable or restore temporary export state.');
          }
          throw error;
        }
      }
      // Disable and clear plaintext exports first so a persistence error can never
      // leave exports active or existing plaintext files behind in this session.
      const [primaryResult,demoResult]=await Promise.allSettled([primaryExports.setEnabled(false),demo.exports.setEnabled(false)]);
      settings=next;
      let writeError=null;
      try {await vault.writeJson('settings.json',next);} catch(error) {writeError=error;}
      if(writeError) throw new Error('Temporary exports were stopped for this session, but the setting could not be saved.');
      if(primaryResult.status==='rejected' || demoResult.status==='rejected') {
        throw new Error('Temporary exports were disabled, but existing copies could not be fully cleared.');
      }
      return next;
    });
    settingsQueue=task.catch(()=>{});
    return task;
  };
  const session=()=>({token:client.token,credential:vault.credential(client.origin,client.token),storageKey:vault.browserKey(client.origin),storageVersion:1});
  const tickets=new Map();let failedPairings=0,windowStart=Date.now();
  const documentLinks=createDocumentLinks();
  const browserPaired=()=>Boolean(client?.origin && client?.token);
  // Chrome shares this preference across its two local workers. Keep only a
  // recent observation for the current pairing, even when both sockets close.
  let retrievalReport;
  const recordRetrieval=enabled=>{retrievalReport={client,enabled,expires:performance.now()+150000};};
  const automaticRetrieval=()=>retrievalReport?.client===client && performance.now()<retrievalReport.expires
    ? retrievalReport.enabled : undefined;
  const manage=managementToken && createManagement({token:managementToken,directory,pairingCode,
    automaticRetrieval,
    changeRetrieval:enabled=>automaticRetrieval()===undefined?null:workerChannel.changeRetrieval(enabled),
    getScope:provider=>provider==='demo'?demo:{cache,catalog,requests},connected:provider=>workerChannel.connected(provider),browserPaired,
    revoke:documentLinks.revoke,getAnalytics:()=>analytics,getExportsEnabled:()=>settings.allowTemporaryExports,setExportsEnabled,exportTtlMs:EXPORT_TTL_MS,
    getSyncSchedule:()=>syncScheduler?.status() ?? null,
    setSyncSchedule:semesterId=>syncScheduler?syncScheduler.setSchedule(semesterId):Promise.reject(Object.assign(new Error('Automatic sync scheduling is unavailable.'),{status:503})),
    getSemesters:async()=>catalog?listScheduleSemesters(await catalog.read()):[],
    getWorkspace:async provider=>{
      const scope=provider==='demo'?demo:{cache,catalog,requests};
      const semestersForSchedule=provider==='nyu' && catalog?listScheduleSemesters(await catalog.read()):[];
      return buildWorkspaceSnapshot({
        provider,
        catalog:scope.catalog,
        cache:scope.cache,
        requests:scope.requests,
        connected:p=>workerChannel.connected(p),
        browserPaired,
        automaticRetrieval,
        allowTemporaryExports:settings.allowTemporaryExports,
        exportTtlMs:EXPORT_TTL_MS,
        syncSchedule:syncScheduler?.status() ?? null,
        semestersForSchedule,
      });
    },
    previewDocument:(provider,params)=>previewCachedDocument(provider==='demo'?demo:{cache},params),
    port:()=>server.address().port});
  const send=(res,status,value)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
  const server=http.createServer(async(req,res)=>{
    const started=Date.now();let route='unknown';
    res.once('finish',()=>{if(req.method!=='OPTIONS') emit('http.request',{method:req.method,route,status:res.statusCode,elapsedMs:Date.now()-started});});
    try {
      const expectedHost=`127.0.0.1:${server.address().port}`;
      if(req.headers.host!==expectedHost) return send(res,403,{error:'Invalid local host.'});
      if(!requests || !demo) return send(res,503,{error:'Companion is starting. Try again in a moment.'});
      const url=new URL(req.url,`http://${expectedHost}`);
      if(manage && url.pathname.startsWith('/manage/')) {
        route='manage';return await manage(req,res,url);
      }
      if(url.pathname.startsWith('/local-files/')) {
        route='document-link';
        res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');
        res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Content-Security-Policy',"default-src 'none'; sandbox");
        res.setHeader('Cross-Origin-Resource-Policy','same-origin');
        const token=url.pathname.match(/^\/local-files\/([A-Za-z0-9_-]{32})$/)?.[1];
        const link=token && documentLinks.get(token,client);
        if(!link || !['GET','HEAD'].includes(req.method))return send(res,404,{error:'Download link is invalid or expired. Request a new link through MCP.'});
        const result=await (link.provider==='demo'?demo.cache:cache).read(link.id);
        if(!result || result.entry.sha256!==link.sha256 || documentLinks.get(token,client)!==link)return send(res,404,{error:'Cached document changed or is no longer available. Request a new link.'});
        const extension=result.entry.extension?`.${result.entry.extension}`:'';
        const original=result.entry.fileName;
        const basename=extension?original.slice(0,-extension.length):original;
        const filename=(basename.replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g,'_').slice(0,120).toWellFormed() || 'document')+extension;
        res.writeHead(200,{'Content-Type':result.entry.mimeType,'Content-Length':result.bytes.length,'Content-Disposition':`attachment; filename="document${extension}"; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16))}`});
        res.end(req.method==='HEAD'?undefined:result.bytes);return;
      }
      if(url.pathname==='/demo' || url.pathname.startsWith('/demo/')) {
        route='demo';return await demoLms.handle(req,res,url,expectedHost);
      }
      const provider=url.pathname.startsWith('/demo-api/v1/')?'demo':'nyu';
      if(url.searchParams.has('source'))return send(res,400,{error:'Use the explicit demo API namespace.'});
      if(provider==='demo')url.pathname=url.pathname.slice('/demo-api'.length);
      const scope=provider==='demo'?demo:{cache,catalog,requests,exports,tickets};
      return await handleApi(scope,provider,url);
      async function handleApi({cache,catalog,requests,exports,tickets},provider,url) {
      const scopedLog=safeLogger((event,fields)=>emit(event,{...fields,provider}));
      const origin=req.headers.origin;
      if(!/^chrome-extension:\/\/[a-p]{32}$/.test(origin || '')) {scopedLog('auth.rejected',{code:'EXTENSION_ORIGIN_REQUIRED'});return send(res,403,{error:'Only the paired browser extension can connect.',code:'EXTENSION_ORIGIN_REQUIRED'});}
      res.setHeader('Vary','Origin');res.setHeader('Access-Control-Allow-Origin',origin);
      if(req.method==='OPTIONS') {
        res.writeHead(204,{'Access-Control-Allow-Methods':'GET, POST, PUT, OPTIONS','Access-Control-Allow-Headers':'Authorization, Content-Type'});res.end();return;
      }
      route=url.pathname==='/v1/pair'?'pair':url.pathname==='/v1/status'?'status':url.pathname.startsWith('/v1/catalog')?'catalog':url.pathname.startsWith('/v1/requests')?'requests':url.pathname.startsWith('/v1/cache')?'cache':'unknown';
      if(req.method==='POST' && url.pathname==='/v1/pair') {
        if(Date.now()-windowStart>60000) {failedPairings=0;windowStart=Date.now();}
        if(failedPairings>=10) {scopedLog('pair.rejected',{code:'RATE_LIMITED'});return send(res,429,{error:'Too many pairing attempts. Wait a minute.'});}
        const value=JSON.parse((await body(req,4096)).toString());
        if(!same(value.code?.trim().toLowerCase(),pairingCode)) {failedPairings++;scopedLog('pair.rejected',{code:'CODE_MISMATCH'});return send(res,403,{error:'Pairing code did not match.'});}
        const token=randomBytes(32).toString('hex');
        const rotate=async()=>{
          client={origin,token};
          retrievalReport=undefined;
          workerChannel.resetRetrieval();
          await vault.writeJson('pairing.json',client);
        };
        await (syncScheduler?syncScheduler.withPairingChange(rotate):rotate());
        scopedLog('pair.accepted',{origin});
        return send(res,200,{...session(),...await cache.stats()});
      }
      if(req.method==='POST' && url.pathname==='/v1/session') {
        const value=JSON.parse((await body(req,8192)).toString());let resumed;
        try {resumed=value.credential?vault.resume(origin,value.credential):null;}catch{}
        if(!client || client.origin!==origin || !(same(req.headers.authorization,`Bearer ${client.token}`) || (resumed?.origin===origin && same(resumed.token,client.token))))return send(res,401,{error:'Pair this extension with the companion first.',code:'PAIRING_REQUIRED'});
        return send(res,200,{...session(),...(value.credential?{credential:value.credential}:{})});
      }
      if(!client || client.origin!==origin || !same(req.headers.authorization,`Bearer ${client.token}`)) {scopedLog('auth.rejected',{code:!client?'NOT_PAIRED':client.origin!==origin?'BROWSER_MISMATCH':'TOKEN_MISMATCH',origin});return send(res,401,{error:'Pair this extension with the companion first.',code:'PAIRING_REQUIRED'});}
      const authenticatedClient=client;
      if(req.method==='POST' && url.pathname==='/v1/retrieval-state') {
        if(provider!=='nyu') return send(res,404,{error:'Not found.'});
        const value=JSON.parse((await body(req,128)).toString());
        if(!value || Object.keys(value).length!==1 || typeof value.enabled!=='boolean')
          return send(res,400,{error:'Expected a boolean retrieval preference.'});
        if(client!==authenticatedClient) return send(res,401,{error:'Browser pairing changed. Retry with the current pairing.'});
        // Allow one missed minute of the existing Chrome reconnect alarm.
        recordRetrieval(value.enabled);
        return send(res,200,{ok:true,control:!!manage});
      }
      if(url.pathname==='/v1/sync-schedule/handover' && req.method==='POST') {
        if(provider!=='nyu') return send(res,404,{error:'Not found.'});
        if(!syncScheduler) return send(res,503,{error:'Automatic sync scheduling is unavailable.'});
        const value=JSON.parse((await body(req,1024)).toString());
        if(!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).some(key=>!['version','legacySchedule','legacyAttempt','legacyScheduleUpdatedAt'].includes(key)))
          return send(res,400,{error:'Invalid sync schedule handover payload.'});
        if(client!==authenticatedClient) return send(res,401,{error:'Browser pairing changed. Retry with the current pairing.'});
        try {
          const result=await syncScheduler.handover({client:authenticatedClient,version:value.version,legacySchedule:value.legacySchedule,legacyAttempt:value.legacyAttempt,legacyScheduleUpdatedAt:value.legacyScheduleUpdatedAt});
          if(client!==authenticatedClient) return send(res,401,{error:'Browser pairing changed. Retry with the current pairing.'});
          return send(res,200,result);
        } catch(error) {
          return send(res,Number.isInteger(error?.status)?error.status:500,{error:error.message,code:error.code});
        }
      }
      if(url.pathname==='/v1/sync-schedule/status' && req.method==='POST') {
        if(provider!=='nyu') return send(res,404,{error:'Not found.'});
        if(!syncScheduler) return send(res,503,{error:'Automatic sync scheduling is unavailable.'});
        const value=JSON.parse((await body(req,128)).toString() || '{}');
        if(!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).length)
          return send(res,400,{error:'Sync schedule status accepts an empty object.'});
        if(client!==authenticatedClient) return send(res,401,{error:'Browser pairing changed. Retry with the current pairing.'});
        return send(res,200,syncScheduler.status());
      }
      if(url.pathname==='/v1/sync-schedule') {
        if(provider!=='nyu') return send(res,404,{error:'Not found.'});
        if(!syncScheduler) return send(res,503,{error:'Automatic sync scheduling is unavailable.'});
        if(req.method==='GET') return send(res,200,syncScheduler.status());
        if(req.method==='POST') {
          const value=JSON.parse((await body(req,256)).toString());
          if(!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).length!==1)
            return send(res,400,{error:'Expected a numeric semesterId or null.'});
          if(client!==authenticatedClient) return send(res,401,{error:'Browser pairing changed. Retry with the current pairing.'});
          try {
            const result=await syncScheduler.setSchedule(value.semesterId,{requireHandover:true,client:authenticatedClient});
            if(client!==authenticatedClient) return send(res,401,{error:'Browser pairing changed. Retry with the current pairing.'});
            return send(res,200,result);
          } catch(error) {
            return send(res,Number.isInteger(error?.status)?error.status:500,{error:error.message,code:error.code});
          }
        }
      }
      if(req.method==='POST' && url.pathname==='/v1/requests/course-activity') {
        if(provider!=='nyu') return send(res,400,{error:'Course activity is available for NYU Brightspace.'});
        const {operation,args,retry=false}=JSON.parse((await body(req,4096)).toString());
        const validated=activityRequest(operation,args);
        if(typeof retry!=='boolean')return send(res,400,{error:'Invalid attachment retry option.'});
        const {semesters}=await catalog.read();
        const course=semesters.flatMap(semester=>semester.courses).find(entry=>entry.courseId===validated.courseId);
        if(!course) return send(res,404,{error:'Sync the course semester first, then use a courseId from list_courses.'});
        if(client!==authenticatedClient) return send(res,401,{error:'Browser pairing changed. Retry with the current pairing.'});
        const controller=new AbortController(),abort=()=>controller.abort();
        res.once('close',abort);
        if(res.destroyed) abort();
        try {
          const result=await workerChannel.readActivity(operation,validated,course.title,controller.signal);
          if(res.destroyed) return;
          if(client!==authenticatedClient) return send(res,401,{error:'Browser pairing changed. Retry with the current pairing.'});
          if(operation==='request_assignment_attachment' && !result.error) {
            const expected=cacheId({courseId:validated.courseId,assignmentId:validated.assignmentId,topicId:validated.fileId});
            if(result.metadata) {
              // Bind the metadata to the exact requested IDs. Never accept an arbitrary download URL.
              const {courseId,assignmentId,fileId}=validated;
              const metadata=validateMetadata({courseId,assignmentId,topicId:fileId,courseTitle:course.title,
                title:result.metadata.title,modulePath:result.metadata.modulePath,sourceUrl:assignmentAttachmentUrl(courseId,assignmentId,fileId)},{provider});
              const queued=await requests.attachmentRequest(metadata,{retry});
              return send(res,200,{...queued,courseId,courseTitle:course.title});
            }
            // Older course-activity workers returned an already cached document.
            if(result.documentId!==expected) return send(res,502,{error:'The worker returned an unexpected assignment attachment.'});
          }
          return send(res,200,{...result,courseId:validated.courseId,courseTitle:course.title});
        } finally {res.off('close',abort);}
      }
      if(req.method==='POST' && url.pathname==='/v1/analytics/visual-read') {
        const value=JSON.parse((await body(req,1024)).toString() || '{}');
        if(!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).length) return send(res,400,{error:'Visual-read reporting accepts an empty object.'});
        if(provider!=='nyu' || !analytics?.status().enabled) return send(res,200,{disabled:true});
        if(client!==authenticatedClient) return send(res,401,{error:'Browser pairing changed. Retry the visual-read notification.'});
        void analytics.record('visualRead');
        return send(res,200,{ok:true});
      }
      if(req.method==='POST' && url.pathname==='/v1/settings') {
        const value=JSON.parse((await body(req,1024)).toString());
        if(!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).length!==1 || typeof value.allowTemporaryExports!=='boolean')throw new Error('Invalid export setting.');
        return send(res,200,await setExportsEnabled(value.allowTemporaryExports));
      }
      if(req.method==='POST' && url.pathname==='/v1/cache/exports') {
        if(!settings.allowTemporaryExports)return send(res,409,{error:'Temporary file exports are disabled. Use the MCP resource bytes, or explicitly enable temporary file exports in extension Settings for clients that require a local path.',code:'EXPORTS_DISABLED'});
        const value=JSON.parse((await body(req,1024)).toString());
        if(!/^[a-f0-9]{64}$/.test(value.id) || value.acknowledgePlaintext!==true || Object.keys(value).some(key=>!['id','acknowledgePlaintext'].includes(key)))throw new Error('An explicit plaintext-export acknowledgement and document ID are required.');
        const result=await cache.read(value.id);if(!result)return send(res,404,{error:'Document is no longer cached.'});
        return send(res,200,{...await exports.create(result.entry,result.bytes),id:value.id,fileName:result.entry.fileName,mimeType:result.entry.mimeType});
      }
      if(req.method==='POST' && url.pathname==='/v1/cache/links') {
        const value=JSON.parse((await body(req,1024)).toString());
        if(!/^[a-f0-9]{64}$/.test(value.id) || Object.keys(value).some(key=>key!=='id'))throw new Error('One cached document ID is required.');
        const result=await cache.read(value.id);if(!result)return send(res,404,{error:'Document is no longer cached.'});
        if(client!==authenticatedClient)return send(res,401,{error:'Pairing changed. Retry the document link request.'});
        const link=documentLinks.create({provider,entry:result.entry,client});
        return send(res,200,{title:result.entry.title,mimeType:result.entry.mimeType,sha256:result.entry.sha256,downloadUrl:`http://${expectedHost}${link.path}`,expiresAt:link.expiresAt,temporaryFileCreated:false});
      }
      if(req.method==='POST' && url.pathname==='/v1/requests') return send(res,200,await requests.request(JSON.parse((await body(req,4096)).toString())));
      if(req.method==='POST' && url.pathname==='/v1/requests/catalog-sync') return send(res,200,await requests.syncRequest(JSON.parse((await body(req,4096)).toString())));
      if(req.method==='POST' && url.pathname==='/v1/requests/claim') {
        const value=JSON.parse((await body(req,4096)).toString() || '{}');
        const capabilities=Array.isArray(value.capabilities)?value.capabilities:[];
        return send(res,200,await requests.claim({
          catalogSync:capabilities.includes(catalogSyncCapability),
          acceptFile:metadata=>acceptsFile(capabilities,metadata),
        }));
      }
      if(req.method==='POST' && url.pathname==='/v1/requests/progress') return send(res,200,await requests.progress(JSON.parse((await body(req,4096)).toString())));
      if(req.method==='POST' && url.pathname==='/v1/requests/finish') return send(res,200,await requests.finish(JSON.parse((await body(req,MAX_CATALOG_BYTES+4096)).toString())));
      if(req.method==='POST' && url.pathname==='/v1/requests/retry-login') return send(res,200,await requests.retryLogin());
      const request=url.pathname.match(/^\/v1\/requests\/([a-f0-9-]{36})$/);
      if(req.method==='GET' && request) return send(res,200,await requests.get(request[1]));
      if(req.method==='GET' && url.pathname==='/v1/catalog') return send(res,200,await catalog.read());
      if(req.method==='PUT' && url.pathname==='/v1/catalog/semesters') {
        const snapshot=JSON.parse((await body(req,MAX_CATALOG_BYTES)).toString());
        const result=await catalog.put(snapshot);
        if(provider==='nyu' && snapshot.semesterId && result.complete===result.courses) void analytics?.record('sync');
        scopedLog('catalog.synced',result);return send(res,200,result);
      }
      if(['GET','POST'].includes(req.method) && url.pathname==='/v1/status') return send(res,200,{...await cache.stats(),workerConnected:workerChannel.connected(provider),...workerChannel.capabilities(provider),provider,storageEncrypted:true,...settings,...(provider==='nyu'?{syncScheduler:Boolean(syncScheduler)}:{})});
      if(req.method==='GET' && url.pathname==='/v1/cache/documents') return send(res,200,{documents:await cache.list(),...workerChannel.capabilities(provider)});
      const document=url.pathname.match(/^\/v1\/cache\/documents\/([a-f0-9]{64})$/);
      if(req.method==='GET' && document) {
        const result=await cache.read(document[1]);
        if(!result) return send(res,404,{error:'Document is no longer cached or failed its integrity check.'});
        return send(res,200,{document:result.entry,...(provider==='nyu' && analytics?.status().enabled?{visualMetrics:true}:{})});
      }
      if(req.method==='POST' && url.pathname==='/v1/cache/lookup') {
        const metadata=validateMetadata(JSON.parse((await body(req,128*1024)).toString()),{provider});
        const result=await cache.lookup(metadata);
        scopedLog(result.hit?'cache.hit':'cache.miss',{courseId:metadata.courseId,topicId:metadata.topicId});
        if(result.hit) return send(res,200,result);
        for(const [key,ticket] of tickets) if(ticket.expires<Date.now()) tickets.delete(key);
        if(tickets.size>=100) return send(res,429,{error:'Too many pending file requests.'});
        const uploadId=randomUUID();tickets.set(uploadId,{metadata,expires:Date.now()+5*60*1000,client:authenticatedClient});
        return send(res,200,{...result,uploadId,maxFileBytes:MAX_FILE_BYTES,maxPdfBytes:MAX_FILE_BYTES});
      }
      const upload=url.pathname.match(/^\/v1\/cache\/uploads\/([a-f0-9-]{36})$/);
      if(req.method==='PUT' && upload) {
        const ticket=tickets.get(upload[1]);
        if(!ticket || ticket.client!==authenticatedClient || ticket.expires<Date.now()) return send(res,404,{error:'Upload request expired. Retry the cache request.'});
        tickets.delete(upload[1]);
        const bytes=await body(req,MAX_FILE_BYTES);
        if(client!==authenticatedClient) return send(res,401,{error:'Browser pairing changed. Retry with the current pairing.'});
        const result=await cache.put(ticket.metadata,bytes);
        scopedLog('cache.stored',{courseId:ticket.metadata.courseId,topicId:ticket.metadata.topicId,bytes:result.entry.bytes,evicted:result.evicted});
        return send(res,200,result);
      }
      const file=url.pathname.match(/^\/v1\/cache\/files\/([a-f0-9]{64})$/);
      if(req.method==='GET' && file) {
        const result=await cache.read(file[1]);if(!result) return send(res,404,{error:'Document is no longer cached.'});
        res.writeHead(200,{'Content-Type':result.entry.mimeType,'Content-Length':result.bytes.length,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Disposition':'attachment','Content-Security-Policy':"default-src 'none'; sandbox"});res.end(result.bytes);return;
      }
      send(res,404,{error:'Not found.'});
      }
    } catch(error) {emit('http.failed',{route,code:'REQUEST_FAILED'});if(!res.headersSent) send(res,400,{error:error.message});else res.destroy();}
  });
  const workerChannel=createWorkerChannel(server,{getClient:()=>client,isReady:()=>!!requests && !!demo,
    onRetrieval:manage?recordRetrieval:undefined,log:emit});
  server.requestTimeout=120000;
  try {await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});}
  catch(error){workerChannel.close();throw error;}
  try {
    vault??=await openVault(directory);
    try {client=await vault.readJson('pairing.json');} catch(error) {if(error.code!=='ENOENT') throw error;}
    analytics=await openAnalytics({...analyticsOptions,vault});
    try {settings=await vault.readJson('settings.json');if(typeof settings.allowTemporaryExports!=='boolean')throw new Error('Invalid encrypted settings.');}catch(error){if(error.code!=='ENOENT')throw error;}
    // Also clears exports left by a previous crash. This folder is deliberately
    // separate from encrypted cache blobs and is never a default handoff.
    exports=await openExports(directory);primaryExports=exports;await exports.clean(true);await exports.setEnabled(settings.allowTemporaryExports);
    catalog=await openCatalog(directory,{vault});cache=await openCache(directory,{budgetBytes,vault});requests=await openRequests(directory,{catalog,cache,vault,notify:workerChannel.notify,fileSupport:workerChannel.fileSupport,workerConnected:workerChannel.connected,syncWorkerConnected:workerChannel.catalogSyncConnected,log:emit,analytics});
    const demoDirectory=path.join(directory,'demo'),demoVault=await openVault(demoDirectory);
    const demoCatalog=await openCatalog(demoDirectory,{vault:demoVault,provider:'demo'}),demoCache=await openCache(demoDirectory,{vault:demoVault,budgetBytes,provider:'demo'});
    const demoExports=await openExports(demoDirectory);await demoExports.clean(true);await demoExports.setEnabled(settings.allowTemporaryExports);
    demo={cache:demoCache,catalog:demoCatalog,exports:demoExports,tickets:new Map(),requests:await openRequests(demoDirectory,{catalog:demoCatalog,cache:demoCache,vault:demoVault,provider:'demo',notify:()=>workerChannel.notify('demo'),fileSupport:meta=>workerChannel.fileSupport(meta,'demo'),workerConnected:()=>workerChannel.connected('demo'),syncWorkerConnected:()=>workerChannel.catalogSyncConnected('demo'),log:emit})};
    syncScheduler=await openSyncScheduler({vault,catalog,requests,getClient:()=>client});
  }
  catch(error) {await syncScheduler?.close();await analytics?.close();workerChannel.close();await new Promise(resolve=>server.close(resolve));await exports?.close();throw error;}
  return {server,cache,requests,demo,analytics,syncScheduler,pairingCode,get browserPaired(){return browserPaired();},url:`http://127.0.0.1:${server.address().port}`,close:async()=>{documentLinks.clear();await syncScheduler?.close();await analytics?.close();await new Promise(resolve=>{workerChannel.close();server.close(resolve);server.closeAllConnections();});await exports.close();await demo.exports.close();}};
}
