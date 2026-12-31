import {acceptsFile,queuedAttachments,workerCapabilities} from '../extension/retrieval-protocol.js';
import {WebSocketServer,WebSocket} from 'ws';
import {randomUUID,timingSafeEqual} from 'node:crypto';
import {safeLogger} from './logging.js';
import {activityCapability,activityResultLimit,activityTimeoutMs} from '../extension/activity-protocol.js';
import {createRetrievalControl} from './retrieval-control.js';

export function createWorkerChannel(server,{getClient,isReady,onRetrieval,log=()=>{}}) {
  const emit=safeLogger(log);
  const control=createRetrievalControl();
  let controller;
  const wss=new WebSocketServer({noServer:true,maxPayload:activityResultLimit,perMessageDeflate:false}),sessions=new Map();
  const matches=(a,b)=>typeof a==='string' && typeof b==='string' && a.length===b.length && timingSafeEqual(Buffer.from(a),Buffer.from(b));
  const valid=entry=>entry.authenticated && entry.origin===getClient()?.origin && matches(entry.token,getClient()?.token);
  const activityUnavailable={code:'WORKER_UNAVAILABLE',error:'Start the companion, update or reload the Chrome extension, and enable automatic retrieval before trying again.'};
  const available=(ws,entry,provider)=>entry.provider===provider && valid(entry) && ws.readyState===WebSocket.OPEN && Date.now()-entry.lastSeen<45000;
  const online=provider=>[...sessions].filter(([ws,entry])=>available(ws,entry,provider)).map(([,entry])=>entry);
  const activityWorker=(ws,entry)=>entry.courseActivity && available(ws,entry,'nyu');
  server.on('upgrade',(req,socket,head)=>{
    const isControl=req.url==='/v1/retrieval-control' && !!onRetrieval;
    if((!isControl && !['/v1/worker','/demo-api/v1/worker'].includes(req.url)) || req.headers.host!==`127.0.0.1:${server.address()?.port}` || req.headers.origin!==getClient()?.origin || !getClient() || !isReady() || wss.clients.size>=8) {socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');return;}
    wss.handleUpgrade(req,socket,head,ws=>{
      const entry={provider:isControl?'control':req.url==='/demo-api/v1/worker'?'demo':'nyu',origin:req.headers.origin,authenticated:false,lastSeen:Date.now()};sessions.set(ws,entry);
      const authTimer=setTimeout(()=>{if(!entry.authenticated) ws.close(1008,'Authentication required');},5000);authTimer.unref();
      ws.on('error',()=>{});
      ws.on('close',closeCode=>{
        clearTimeout(authTimer);sessions.delete(ws);
        if(isControl) {
          control.detach(ws);
          if(controller===ws) controller=undefined;
          return;
        }
        entry.activity?.complete(activityUnavailable);
        if(entry.authenticated) emit('worker.disconnected',{provider:entry.provider,closeCode});
      });
      ws.on('message',raw=>{
        try {
          if((isControl || !entry.authenticated) && raw.length>4096) {ws.close(1009,'Message too large');return;}
          const message=JSON.parse(raw.toString());
          if(!entry.authenticated) {
            if(message.type!=='authenticate' || !matches(message.token,getClient()?.token)) {ws.close(1008,'Unauthorized');return;}
            if(isControl) {
              if(!matches(entry.origin,getClient()?.origin)) {ws.close(1008,'Unauthorized');return;}
              Object.assign(entry,{authenticated:true,token:message.token,lastSeen:Date.now()});
              clearTimeout(authTimer);
              controller?.terminate();
              controller=ws;
              control.attach(ws);
              ws.send(JSON.stringify({type:'ready'}));return;
            }
            const capabilities=Array.isArray(message.capabilities)?message.capabilities:[];
            const features=workerCapabilities({catalogSync:true,courseActivity:entry.provider==='nyu'}).filter(name=>capabilities.includes(name));
            Object.assign(entry,{authenticated:true,features,token:message.token,lastSeen:Date.now(),catalogSync:capabilities.includes('catalog-sync'),courseActivity:capabilities.includes(activityCapability)});clearTimeout(authTimer);
            emit('worker.connected',{provider:entry.provider,origin:entry.origin});
            ws.send(JSON.stringify({type:'ready'}));return;
          }
          if(!valid(entry)) {ws.close(1008,'Reconnect the extension');return;}
          if(isControl) {
            if(message.type==='pong') entry.lastSeen=Date.now();
            if(control.confirm(ws,message)) onRetrieval(message.enabled);
            return;
          }
          if(message.type==='ping') {entry.lastSeen=Date.now();ws.send(JSON.stringify({type:'pong'}));}
          if(message.type==='course-activity-result' && entry.activity && message.requestId===entry.activity.id) {
            const result=message.result;
            if(!result || typeof result!=='object' || Array.isArray(result)) {ws.close(1008,'Invalid activity result');return;}
            entry.activity.complete(result);
          }
        } catch {ws.close(1008,'Invalid worker message');}
      });
    });
  });
  const heartbeat=setInterval(()=>{
    for(const [ws,entry] of sessions) {
      if(Date.now()-entry.lastSeen>45000 || (entry.authenticated && !valid(entry))) ws.terminate();
      else if(ws===controller && ws.readyState===WebSocket.OPEN) ws.send(JSON.stringify({type:'ping'}));
    }
  },20000);heartbeat.unref();
  return {
    changeRetrieval:enabled=>valid(sessions.get(controller)??{})?control.request(enabled):null,
    resetRetrieval:()=>{
      if(!controller) return;
      control.detach(controller);
      controller.terminate();
      controller=undefined;
    },
    readActivity(operation,args,courseTitle,signal) {
      const eligible=[...sessions].filter(([ws,entry])=>activityWorker(ws,entry));
      if(!eligible.length) return online('nyu').length
        ? {code:'UPDATE_EXTENSION',error:'Update the paired Chrome extension to read live course activity.'}
        : activityUnavailable;
      const worker=eligible.find(([,entry])=>!entry.activity);
      if(!worker) return {code:'BUSY',error:'The browser is reading another course activity. Try again in a moment.'};
      const [ws,entry]=worker,id=randomUUID();
      return new Promise(resolve=>{
        const complete=result=>{clearTimeout(timer);signal.removeEventListener('abort',cancel);entry.activity=null;resolve(result);};
        const cancel=()=>{
          if(ws.readyState===WebSocket.OPEN) ws.send(JSON.stringify({type:'course-activity-cancel',requestId:id}));
          complete({code:'TIMED_OUT',error:'Course activity retrieval timed out. Retry when Brightspace is available.'});
        };
        const timer=setTimeout(cancel,activityTimeoutMs);timer.unref();
        entry.activity={id,complete};
        signal.addEventListener('abort',cancel,{once:true});
        if(signal.aborted) {cancel();return;}
        const prepareOnly=operation==='request_assignment_attachment' && entry.features.includes(queuedAttachments);
        ws.send(JSON.stringify({type:'course-activity',requestId:id,operation,args,courseTitle,prepareOnly}),error=>{
          if(error && entry.activity?.id===id) complete(activityUnavailable);
        });
      });
    },
    connected:(provider='nyu')=>online(provider).length>0,
    catalogSyncConnected:(provider='nyu')=>online(provider).some(entry=>entry.catalogSync),
    fileSupport(metadata,provider='nyu') {
      const workers=online(provider);
      if(!workers.length) return 'offline';
      return workers.some(entry=>acceptsFile(entry.features,metadata))?'supported':'unsupported';
    },
    capabilities(provider='nyu') {
      const workers=online(provider);
      return {
        capabilities:workerCapabilities({catalogSync:true,courseActivity:provider==='nyu'}),
        workerCapabilities:workers.length?[...new Set(workers.flatMap(entry=>entry.features))]:null,
      };
    },
    notify:(provider='nyu')=>{for(const [ws,entry] of sessions) if(entry.provider===provider && valid(entry) && ws.readyState===WebSocket.OPEN) ws.send(JSON.stringify({type:'work-available'}));},
    close:()=>{clearInterval(heartbeat);for(const ws of wss.clients) ws.terminate();wss.close();},
  };
}
