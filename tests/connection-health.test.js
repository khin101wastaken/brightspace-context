import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {WebSocket} from 'ws';
import {createCompanion} from '../companion/server.js';
import {readStatus,changeRetrieval} from '../packaging/desktop/status.mjs';
import {once} from 'node:events';

const origin=`chrome-extension://${'a'.repeat(32)}`;
const managementToken='f'.repeat(64);
const pairingCode='123456789a';
const prefix='brightspace-connection-health-test-';
const snapshot=()=>({semesterId:'5',title:'2026 Fall',updatedAt:new Date().toISOString(),courses:[{courseId:'200',title:'Happiness',status:'complete',coverage:'full-toc',lastScannedAt:new Date().toISOString(),entries:[
  {key:'module:10',id:'10',kind:'module',title:'Week 1',parentKey:null},
  {key:'document:20',id:'20',kind:'document',title:'Gratitude reading',parentKey:'module:10',contentType:'file',sourceUrl:'https://brightspace.nyu.edu/content/enforced/200/gratitude.pdf',lastModifiedAt:'2026-09-01T00:00:00Z'},
]}]});

async function temporary(t) {
  const testRoot=path.resolve('.cache/tests');
  await mkdir(testRoot,{recursive:true});
  const directory=await mkdtemp(path.join(testRoot,prefix));
  t.after(async()=>{
    const absolute=path.resolve(directory),root=testRoot+path.sep;
    if(!absolute.startsWith(root) || !path.basename(absolute).startsWith(prefix)) throw new Error('Unsafe test cleanup path.');
    await rm(absolute,{recursive:true,force:true});
  });
  return directory;
}

async function closeSocket(socket) {
  if(socket.readyState===WebSocket.CLOSED) return;
  await new Promise(resolve=>{
    const timer=setTimeout(()=>socket.terminate(),1000);
    timer.unref();
    socket.once('close',()=>{clearTimeout(timer);resolve();});
    if(socket.readyState===WebSocket.OPEN) socket.close();
    else if(socket.readyState!==WebSocket.CLOSING) socket.terminate();
  });
}

function workerUrl(app,provider='nyu') {
  return app.url.replace('http:','ws:')+(provider==='demo'?'/demo-api/v1/worker':'/v1/worker');
}

async function startCompanion(t,directory,sockets) {
  const app=await createCompanion({directory,port:0,pairingCode,managementToken});
  let closed=false;
  const closeApp=async()=>{
    if(closed) return;
    closed=true;
    await app.close();
  };
  t.after(async()=>{
    await Promise.all(sockets.splice(0).map(closeSocket));
    await closeApp();
  });
  return {app,closeApp};
}

async function fetchStatus(app,library,token=managementToken) {
  const query=library?`?library=${library}`:'';
  const headers={Origin:app.url,...(token===null?{}:{Authorization:`Bearer ${token}`})};
  const response=await fetch(`${app.url}/manage/api/status${query}`,{headers});
  return {status:response.status,body:await response.json()};
}

function assertHealth(body,expectedState) {
  assert.equal(body.connectionState,expectedState);
  assert.equal(typeof body.connected,'boolean');
  assert.equal(body.connected,expectedState==='connected');
  assert.equal(typeof body.version,'string');
  assert.ok(body.version.length>0);
  assert.equal(body.pairingCode,pairingCode);
  assert.equal(typeof body.stats?.files,'number');
  assert.ok(Array.isArray(body.pending));
  assert.ok(Array.isArray(body.documents));
  assert.equal(typeof body.analytics?.enabled,'boolean');
}

async function waitForHealth(app,library,expectedState) {
  const deadline=Date.now()+2000;
  let last;
  while(Date.now()<deadline) {
    last=await fetchStatus(app,library);
    assert.equal(last.status,200);
    if(last.body.connectionState===expectedState && last.body.connected===(expectedState==='connected')) {
      assertHealth(last.body,expectedState);
      return last.body;
    }
    await new Promise(resolve=>setTimeout(resolve,15));
  }
  assertHealth(last.body,expectedState);
  return last.body;
}

async function pair(app) {
  const response=await fetch(`${app.url}/v1/pair`,{
    method:'POST',
    headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({code:pairingCode}),
  });
  assert.equal(response.status,200);
  const {token}=await response.json();
  assert.equal(typeof token,'string');
  return token;
}

test('desktop reads only a recent preference from the current paired Chrome profile',async t=>{
  const directory=await temporary(t);
  const {app,closeApp}=await startCompanion(t,directory,[]);
  const token=await pair(app);
  const report=(value,authorization=token,source=origin,prefix='')=>fetch(app.url+prefix+'/v1/retrieval-state',{
    method:'POST',headers:{Origin:source,Authorization:'Bearer '+authorization,'Content-Type':'application/json'},
    body:JSON.stringify(value),
  });
  const desktop=provider=>readStatus(app.server.address().port,managementToken,fetch,provider);
  assert.equal((await desktop()).automaticRetrieval,undefined);
  assert.equal((await report({enabled:false})).status,200);
  const paused=await desktop();
  assert.equal(paused.automaticRetrieval,false);
  assert.equal(paused.connectionState,'disconnected');
  assert.equal((await desktop('demo')).automaticRetrieval,false);
  assert.equal((await fetchStatus(app,'nyu',token)).status,401);
  assert.equal((await report({enabled:true},managementToken)).status,401);
  assert.equal((await report({enabled:true},token,'https://example.com')).status,403);
  assert.equal((await report({enabled:true},token,'chrome-extension://'+'b'.repeat(32))).status,401);
  assert.equal((await report({enabled:true},token,origin,'/demo-api')).status,404);
  for(const value of [null,{}, {enabled:'false'}, {enabled:true,provider:'demo'}, {enabled:true,extra:'x'.repeat(128)}])
    assert.equal((await report(value)).status,400);
  assert.deepEqual(await desktop(),paused);
  assert.equal((await report({enabled:true})).status,200);
  assert.equal((await desktop()).automaticRetrieval,true);
  const clock=t.mock.method(performance,'now',()=>Number.MAX_SAFE_INTEGER);
  assert.equal((await desktop()).automaticRetrieval,undefined);
  clock.mock.restore();
  const replacement=await pair(app);
  assert.equal((await desktop()).automaticRetrieval,undefined);
  assert.equal((await report({enabled:false})).status,401);
  assert.equal((await report({enabled:false},replacement)).status,200);
  await closeApp();
  const restarted=await startCompanion(t,directory,[]);
  assert.equal((await fetchStatus(restarted.app,'nyu')).body.automaticRetrieval,undefined);
});

async function waitOpen(socket) {
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>finish(reject,new Error('Socket open timed out.')),2000);
    timer.unref();
    const finish=(fn,value)=>{
      clearTimeout(timer);
      socket.off('open',onOpen);
      socket.off('error',onError);
      fn(value);
    };
    const onOpen=()=>finish(resolve);
    const onError=error=>finish(reject,error);
    socket.once('open',onOpen);
    socket.once('error',onError);
  });
}

test('only an authenticated management request and matching Chrome reply change retrieval',async t=>{
  const sockets=[];
  const {app}=await startCompanion(t,await temporary(t),sockets);
  const port=app.server.address().port;
  const token=await pair(app);
  const post=(path,auth,source,value)=>fetch(app.url+path,{
    method:'POST',headers:{Origin:source,Authorization:'Bearer '+auth,'Content-Type':'application/json'},
    body:JSON.stringify(value),
  });
  const command='/manage/api/retrieval';
  const set=enabled=>changeRetrieval(port,managementToken,enabled);
  const status=()=>readStatus(port,managementToken);
  assert.equal((await post(command,token,app.url,{enabled:false})).status,401);
  assert.equal((await post(command,managementToken,origin,{enabled:false})).status,403);
  assert.equal((await post(command+'?library=demo',managementToken,app.url,{enabled:false})).status,400);
  assert.equal((await post(command,managementToken,app.url,{enabled:'false'})).status,400);
  assert.equal((await post('/v1/retrieval-state',token,origin,{enabled:true})).status,200);
  assert.equal(await set(false),null);
  const socket=new WebSocket(app.url.replace('http:','ws:')+'/v1/retrieval-control',{origin});
  sockets.push(socket);
  await waitOpen(socket);
  const next=async()=>JSON.parse((await once(socket,'message'))[0].toString());
  socket.send(JSON.stringify({type:'authenticate',token}));
  assert.equal((await next()).type,'ready');
  assert.equal((await status()).connectionState,'disconnected');
  assert.equal((await status()).automaticRetrieval,true);
  assert.equal((await fetchStatus(app,'demo')).body.connectionState,'disconnected');
  assert.equal((await fetchStatus(app,'nyu')).body.connected,false);
  const pending=set(false);
  const request=await next();
  assert.equal(request.type,'retrieval-change');
  assert.equal(request.enabled,false);
  assert.equal((await status()).automaticRetrieval,true);
  assert.equal(await set(true),null);
  socket.send(JSON.stringify({type:'retrieval-result',id:request.id,enabled:false}));
  assert.equal(await pending,false);
  assert.equal((await status()).automaticRetrieval,false);
  const resume=set(true);
  const second=await next();
  socket.send(JSON.stringify({type:'retrieval-result',id:second.id,enabled:null}));
  assert.equal(await resume,null);
  assert.equal((await status()).automaticRetrieval,false);
  const interrupted=set(true);
  await next();
  await pair(app);
  assert.equal(await interrupted,null);
  assert.equal((await status()).automaticRetrieval,undefined);
});

async function connectWorker(app,token,sockets,provider='nyu') {
  const socket=new WebSocket(workerUrl(app,provider),{origin});
  socket.on('error',()=>{});
  sockets.push(socket);
  await new Promise((resolve,reject)=>{
    let settled=false;
    const finish=(fn,value)=>{
      if(settled) return;
      settled=true;
      clearTimeout(timer);
      socket.off('open',onOpen);
      socket.off('error',onError);
      socket.off('close',onClose);
      socket.off('message',onMessage);
      fn(value);
    };
    const onOpen=()=>socket.send(JSON.stringify({type:'authenticate',token}));
    const onError=error=>finish(reject,error);
    const onClose=code=>finish(reject,new Error(`Worker closed early (${code}).`));
    const onMessage=raw=>{
      try {
        const message=JSON.parse(raw.toString());
        if(message.type!=='ready') finish(reject,new Error(`Unexpected worker message: ${message.type}`));
        else finish(resolve);
      } catch(error) {finish(reject,error);}
    };
    const timer=setTimeout(()=>finish(reject,new Error('Worker handshake timed out.')),2000);
    timer.unref();
    socket.once('open',onOpen);
    socket.once('error',onError);
    socket.once('close',onClose);
    socket.once('message',onMessage);
  });
  return socket;
}

test('management status rejects missing, wrong, and browser pairing credentials',async t=>{
  const directory=await temporary(t),sockets=[];
  const {app}=await startCompanion(t,directory,sockets);
  const pairingToken=await pair(app);
  for(const [library,token] of [[undefined,null],[undefined,'0'.repeat(64)],[undefined,pairingToken],['demo',null]]) {
    const result=await fetchStatus(app,library,token);
    assert.equal(result.status,401);
    assert.equal('connectionState' in result.body,false);
    assert.equal('connected' in result.body,false);
    assert.equal('pairingCode' in result.body,false);
  }
});

test('connectionState reports unpaired, disconnected, and connected with legacy connected boolean',async t=>{
  const directory=await temporary(t),sockets=[];
  const {app,closeApp}=await startCompanion(t,directory,sockets);
  assert.equal(app.browserPaired,false);
  for(const library of [undefined,'nyu','demo']) {
    const result=await fetchStatus(app,library);
    assert.equal(result.status,200);
    assertHealth(result.body,'unpaired');
  }

  const token=await pair(app);
  assert.equal(app.browserPaired,true);
  for(const library of [undefined,'nyu','demo']) {
    const result=await fetchStatus(app,library);
    assert.equal(result.status,200);
    assertHealth(result.body,'disconnected');
  }

  const idle=new WebSocket(workerUrl(app,'nyu'),{origin});
  idle.on('error',()=>{});
  sockets.push(idle);
  await waitOpen(idle);
  assertHealth((await fetchStatus(app,'nyu')).body,'disconnected');
  await closeSocket(idle);
  assert.equal(idle.readyState,WebSocket.CLOSED);

  const rejected=new WebSocket(workerUrl(app,'nyu'),{origin});
  rejected.on('error',()=>{});
  sockets.push(rejected);
  const rejectedClose=new Promise(resolve=>rejected.once('close',resolve));
  await waitOpen(rejected);
  rejected.send(JSON.stringify({type:'authenticate',token:'0'.repeat(64)}));
  assert.equal(await rejectedClose,1008);
  assert.equal(rejected.readyState,WebSocket.CLOSED);
  assertHealth((await fetchStatus(app,'nyu')).body,'disconnected');

  const nyuSocket=await connectWorker(app,token,sockets,'nyu');
  await waitForHealth(app,undefined,'connected');
  await waitForHealth(app,'nyu','connected');
  assertHealth((await fetchStatus(app,'demo')).body,'disconnected');

  await pair(app);
  await waitForHealth(app,'nyu','disconnected');
  await closeSocket(nyuSocket);
  assert.equal(nyuSocket.readyState,WebSocket.CLOSED);

  await closeApp();
  const restarted=await startCompanion(t,directory,sockets);
  assert.equal(restarted.app.browserPaired,true);
  for(const library of [undefined,'nyu','demo']) {
    const result=await fetchStatus(restarted.app,library);
    assert.equal(result.status,200);
    assertHealth(result.body,'disconnected');
  }
});

test('connectionState isolates nyu and demo workers and reflects socket cleanup',async t=>{
  const directory=await temporary(t),sockets=[];
  const {app,closeApp}=await startCompanion(t,directory,sockets);
  const token=await pair(app);

  const demoSocket=await connectWorker(app,token,sockets,'demo');
  await waitForHealth(app,'demo','connected');
  assertHealth((await fetchStatus(app,undefined)).body,'disconnected');
  assertHealth((await fetchStatus(app,'nyu')).body,'disconnected');

  const nyuSocket=await connectWorker(app,token,sockets,'nyu');
  await waitForHealth(app,'nyu','connected');
  await waitForHealth(app,'demo','connected');

  await closeSocket(demoSocket);
  assert.equal(demoSocket.readyState,WebSocket.CLOSED);
  await waitForHealth(app,'demo','disconnected');
  assertHealth((await fetchStatus(app,'nyu')).body,'connected');

  const closedEvent=new Promise(resolve=>{
    const timer=setTimeout(()=>resolve(false),2000);
    timer.unref();
    nyuSocket.once('close',()=>{clearTimeout(timer);resolve(true);});
  });
  await closeApp();
  assert.equal(await closedEvent,true);
  assert.equal(nyuSocket.readyState,WebSocket.CLOSED);
});

test('connectionState does not infer Brightspace login status from pending needs_login requests',async t=>{
  const directory=await temporary(t),sockets=[];
  const {app}=await startCompanion(t,directory,sockets);
  const token=await pair(app);
  const sync=await fetch(`${app.url}/v1/catalog/semesters`,{
    method:'PUT',
    headers:{Origin:origin,Authorization:`Bearer ${token}`,'Content-Type':'application/json'},
    body:JSON.stringify(snapshot()),
  });
  assert.equal(sync.status,200);
  const pending=await app.requests.request({courseId:'200',key:'document:20'});
  const {job}=await app.requests.claim();
  assert.equal(job.requestId,pending.requestId);
  await app.requests.finish({requestId:job.requestId,leaseId:job.leaseId,code:'NEEDS_LOGIN'});

  const offline=await fetchStatus(app,'nyu');
  assert.equal(offline.status,200);
  assertHealth(offline.body,'disconnected');
  assert.equal(offline.body.pending.length,1);
  assert.equal(offline.body.pending[0].state,'needs_login');

  const socket=await connectWorker(app,token,sockets,'nyu');
  const online=await waitForHealth(app,'nyu','connected');
  assert.equal(online.pending.length,1);
  assert.equal(online.pending[0].state,'needs_login');

  await closeSocket(socket);
  const afterClose=await waitForHealth(app,'nyu','disconnected');
  assert.equal(afterClose.pending.length,1);
  assert.equal(afterClose.pending[0].state,'needs_login');
});
