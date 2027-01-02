import {readFile} from 'node:fs/promises';
import {timingSafeEqual} from 'node:crypto';
import {codexSetup,codexStatus} from './codex-setup.js';
import {COMPANION_VERSION} from './version.js';
import {checkUpdate} from './update-check.js';

const assets=new Map([
  ['/manage/',['index.html','text/html']],
  ['/manage/manage.js',['manage.js','text/javascript']],
  ['/manage/appearance.js',['appearance.js','text/javascript']],
  ['/manage/manage.css',['manage.css','text/css']],
  ['/manage/icon.png',['../../extension/icons/icon-48.png','image/png']],
]);

export function createManagement({token,directory,pairingCode,getScope,connected,browserPaired,automaticRetrieval,changeRetrieval,revoke,getAnalytics,getExportsEnabled,setExportsEnabled,exportTtlMs,getSyncSchedule,setSyncSchedule,getSemesters,getWorkspace,previewDocument,port}) {
  if(typeof token!=='string' || !/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid management token.');
  const expected=Buffer.from('Bearer '+token);
  let register,checkCodex;
  const readJsonBody=async(req,limit)=>{
    if(req.headers['content-type']!=='application/json') return {errorStatus:400,error:'Invalid request content type.'};
    const chunks=[];let length=0;
    for await(const chunk of req) {
      length+=chunk.length;
      if(length>limit) return {errorStatus:413,error:'Request is too large.'};
      chunks.push(chunk);
    }
    try {return {value:JSON.parse(Buffer.concat(chunks).toString('utf8'))};}
    catch {return {errorStatus:400,error:'Invalid JSON request.'};}
  };
  const readLibraryParam=url=>{
    for(const key of url.searchParams.keys()) if(key!=='library') return null;
    const provider=url.searchParams.get('library') || 'nyu';
    return ['nyu','demo'].includes(provider)?provider:null;
  };
  return async function manage(req,res,url) {
    const send=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(value));};
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    const asset=assets.get(url.pathname);
    if(req.method==='GET' && asset) {
      const type=asset[1];
      res.writeHead(200,{'Content-Type':type.startsWith('text/')?type+'; charset=utf-8':type});
      return res.end(await readFile(new URL('./manage-assets/'+asset[0],import.meta.url)));
    }
    const supplied=Buffer.from(req.headers.authorization || '');
    if(supplied.length!==expected.length || !timingSafeEqual(supplied,expected)) return send(401,{error:'Open the dashboard from the Brightspace Context menu.'});
    if(req.method==='POST' && req.headers.origin!==url.origin) return send(403,{error:'Open the local companion controls to make changes.'});
    if(req.method==='POST' && url.pathname==='/manage/api/check-update') {
      return send(200,await checkUpdate());
    }
    if(req.method==='POST' && url.pathname==='/manage/api/retrieval') {
      if(url.search || req.headers['content-type']!=='application/json') return send(400,{error:'Invalid retrieval request.'});
      const chunks=[];let length=0;
      for await(const chunk of req) {
        length+=chunk.length;
        if(length>128) return send(413,{error:'Setting request is too large.'});
        chunks.push(chunk);
      }
      let value;
      try {value=JSON.parse(Buffer.concat(chunks).toString('utf8'));} catch {}
      if(!value || Object.keys(value).length!==1 || typeof value.enabled!=='boolean')
        return send(400,{error:'Expected a boolean retrieval preference.'});
      const enabled=await changeRetrieval?.(value.enabled);
      if(enabled!==value.enabled) return send(409,{error:'Chrome did not confirm the change.'});
      return send(200,{enabled});
    }
    if(req.method==='POST' && url.pathname==='/manage/api/exports') {
      if(url.search || req.headers['content-type']!=='application/json') return send(400,{error:'Invalid export setting request.'});
      const chunks=[];let length=0;
      for await(const chunk of req) {
        length+=chunk.length;
        if(length>128) return send(413,{error:'Setting request is too large.'});
        chunks.push(chunk);
      }
      let value;
      try {value=JSON.parse(Buffer.concat(chunks).toString('utf8'));} catch {}
      if(!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).length!==1 || typeof value.allowTemporaryExports!=='boolean')
        return send(400,{error:'Expected a boolean export preference.'});
      if(!setExportsEnabled) return send(503,{error:'Temporary export settings are unavailable.'});
      try {
        const updated=await setExportsEnabled(value.allowTemporaryExports);
        return send(200,{allowTemporaryExports:updated.allowTemporaryExports,...(Number.isSafeInteger(exportTtlMs) && exportTtlMs>0?{exportTtlMs}:{})});
      } catch {
        return send(500,{error:'Could not update temporary export setting.'});
      }
    }
    if(req.method==='POST' && url.pathname==='/manage/api/sync-schedule') {
      if(url.search || req.headers['content-type']!=='application/json') return send(400,{error:'Invalid sync schedule request.'});
      const chunks=[];let length=0;
      for await(const chunk of req) {
        length+=chunk.length;
        if(length>128) return send(413,{error:'Setting request is too large.'});
        chunks.push(chunk);
      }
      let value;
      try {value=JSON.parse(Buffer.concat(chunks).toString('utf8'));} catch {}
      if(!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).length!==1 || (value.semesterId!==null && (typeof value.semesterId!=='string' || !/^\d{1,64}$/.test(value.semesterId))))
        return send(400,{error:'Expected a numeric semesterId or null.'});
      if(!setSyncSchedule) return send(503,{error:'Automatic sync scheduling is unavailable.'});
      try {
        const schedule=await setSyncSchedule(value.semesterId);
        const semesters=getSemesters?await getSemesters():[];
        return send(200,{syncSchedule:{...schedule,semesters}});
      } catch(error) {
        const status=Number.isInteger(error?.status)?error.status:500;
        const code=Number.isInteger(error?.status) && typeof error?.code==='string'?error.code:undefined;
        return send(status,{error:error?.message || 'Could not update automatic sync schedule.',...(code?{code}:{})});
      }
    }
    if(req.method==='POST' && url.pathname==='/manage/api/workspace/sync') {
      const provider=readLibraryParam(url);
      if(!provider) return send(400,{error:'Unknown library.'});
      const parsed=await readJsonBody(req,256);
      if(parsed.errorStatus) return send(parsed.errorStatus,{error:parsed.error});
      const value=parsed.value;
      if(!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).some(key=>!['semesterId','retry'].includes(key)))
        return send(400,{error:'Invalid sync request.'});
      if(value.semesterId!==undefined && value.semesterId!==null && (typeof value.semesterId!=='string' || !/^\d{1,64}$/.test(value.semesterId)))
        return send(400,{error:'Expected a numeric semesterId or null.'});
      if(value.retry!==undefined && typeof value.retry!=='boolean')
        return send(400,{error:'Expected a boolean retry flag.'});
      const {requests}=getScope(provider);
      if(typeof requests?.syncRequest!=='function') return send(503,{error:'Catalog sync is unavailable.'});
      try {
        const args={...(value.semesterId!=null?{semesterId:value.semesterId}:{}),...(value.retry!==undefined?{retry:value.retry}:{})};
        return send(200,await requests.syncRequest(args));
      } catch(error) {
        return send(409,{error:error?.message || 'Could not queue catalog sync.'});
      }
    }
    if(req.method==='POST' && url.pathname==='/manage/api/workspace/requests') {
      const provider=readLibraryParam(url);
      if(!provider) return send(400,{error:'Unknown library.'});
      const parsed=await readJsonBody(req,256);
      if(parsed.errorStatus) return send(parsed.errorStatus,{error:parsed.error});
      const value=parsed.value;
      if(!value || typeof value!=='object' || Array.isArray(value) || !['request','retry','retry-login'].includes(value.action))
        return send(400,{error:'Invalid request action.'});
      const {requests}=getScope(provider);
      if(value.action==='retry-login') {
        if(Object.keys(value).length!==1 || typeof requests?.retryLogin!=='function')
          return send(value.action==='retry-login' && Object.keys(value).length!==1?400:503,{error:'Could not retry sign-in requests.'});
        try {return send(200,await requests.retryLogin());}
        catch(error) {return send(409,{error:error?.message || 'Could not retry sign-in requests.'});}
      }
      if(Object.keys(value).some(key=>!['action','courseId','key'].includes(key)) || typeof value.courseId!=='string' || !/^\d{1,64}$/.test(value.courseId) || typeof value.key!=='string' || !/^document:\d{1,64}$/.test(value.key))
        return send(400,{error:'Valid courseId and document key are required.'});
      if(typeof requests?.request!=='function') return send(503,{error:'Document requests are unavailable.'});
      try {return send(200,await requests.request({courseId:value.courseId,key:value.key,retry:value.action==='retry'}));}
      catch(error) {return send(409,{error:error?.message || 'Could not queue document request.'});}
    }
    if(req.method==='POST' && url.pathname==='/manage/api/workspace/preview') {
      const provider=readLibraryParam(url);
      if(!provider) return send(400,{error:'Unknown library.'});
      const parsed=await readJsonBody(req,512);
      if(parsed.errorStatus) return send(parsed.errorStatus,{error:parsed.error});
      const value=parsed.value;
      if(!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).some(key=>!['id','mode','page','offset','limit','sha256'].includes(key)))
        return send(400,{error:'Invalid preview request.'});
      if(!previewDocument) return send(503,{error:'Document preview is unavailable.'});
      try {
        return send(200,await previewDocument(provider,value));
      } catch(error) {
        const status=Number.isInteger(error?.status)?error.status:400;
        const code=Number.isInteger(error?.status) && typeof error?.code==='string'?error.code:undefined;
        return send(status,{error:error?.message || 'Could not preview document.',...(code?{code}:{})});
      }
    }
    const provider=url.searchParams.get('library') || 'nyu';
    if(!['nyu','demo'].includes(provider)) return send(400,{error:'Unknown library.'});
    const {cache,requests}=getScope(provider);
    if(req.method==='GET' && url.pathname==='/manage/api/workspace') {
      if(!readLibraryParam(url)) return send(400,{error:'Unknown library.'});
      if(!getWorkspace) return send(503,{error:'Workspace data is unavailable.'});
      try {
        const snapshot=await getWorkspace(provider);
        const body=JSON.stringify(snapshot);
        if(Buffer.byteLength(body,'utf8')>8*1024*1024) return send(413,{error:'Workspace response exceeds size limit.'});
        res.writeHead(200,{'Content-Type':'application/json'});
        return res.end(body);
      }
      catch(error) {return send(500,{error:error?.message || 'Could not load workspace data.'});}
    }
    if(req.method==='GET' && url.pathname==='/manage/api/status') {
      const [stats,documents,pending,semesters]=await Promise.all([cache.stats(),cache.list(),requests.pendingDocuments(),provider==='nyu' && getSemesters?getSemesters():Promise.resolve([])]);
      const isConnected=connected(provider);
      const connectionState=isConnected?'connected':browserPaired()?'disconnected':'unpaired';
      const allowTemporaryExports=typeof getExportsEnabled==='function'?getExportsEnabled()===true:undefined;
      const syncSchedule=provider==='nyu' && getSyncSchedule?{...getSyncSchedule(),semesters}:undefined;
      return send(200,{version:COMPANION_VERSION,pairingCode,connected:isConnected,connectionState,analytics:getAnalytics?.()?.status?.() || {enabled:false,configured:false},allowTemporaryExports,...(allowTemporaryExports!==undefined && Number.isSafeInteger(exportTtlMs) && exportTtlMs>0?{exportTtlMs}:{}),...(syncSchedule?{syncSchedule}:{}),stats,pending,
        automaticRetrieval:automaticRetrieval?.(),
        documents:documents.map(({id,title,courseTitle,extension,bytes,fetchedAt})=>({id,title,courseTitle,extension,bytes,fetchedAt}))});
    }
    if(req.method==='POST' && url.pathname==='/manage/api/analytics') {
      const chunks=[];let length=0;
      for await(const chunk of req) {length+=chunk.length;if(length>1024)return send(413,{error:'Setting request is too large.'});chunks.push(chunk);}
      const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if(!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).length!==1 || typeof value.enabled!=='boolean') return send(400,{error:'Choose whether to share daily usage counts.'});
      const analytics=getAnalytics?.();
      if(!analytics) return send(503,{error:'Usage reports are unavailable.'});
      await analytics.setEnabled(value.enabled);
      return send(200,{analytics:analytics.status()});
    }
    if(req.method==='GET' && url.pathname==='/manage/api/codex') {
      checkCodex??=codexStatus({directory,port:port()});
      return send(200,await checkCodex());
    }
    if(req.method==='POST' && url.pathname==='/manage/api/codex') {
      register??=codexSetup({directory,port:port()});
      return send(200,await register());
    }
    const document=url.pathname.match(/^\/manage\/api\/cache(?:\/([a-f0-9]{64}))?$/);
    if(req.method==='POST' && document) {
      const removed=await cache.remove(document[1]);
      revoke(provider,removed);
      return send(200,{removed:removed.length});
    }
    const request=url.pathname.match(/^\/manage\/api\/requests\/([a-f0-9-]{36})\/cancel$/);
    if(req.method==='POST' && request) return await requests.cancelDocument(request[1])?
      send(200,{cancelled:true}):send(409,{error:'This request has started or already finished.'});
    return send(404,{error:'Not found.'});
  };
}
