import test from 'node:test';
import assert from 'node:assert/strict';
import {openRequests} from '../companion/requests.js';
import {cacheId} from '../companion/cache.js';
import {createRetrievalWorker} from '../extension/retrieval-worker.js';
import {COMPANION_URL} from '../extension/companion-client.js';

const bytes=Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF');
const args={courseId:'200',key:'document:20'};
const catalog={read:async()=>({semesters:[{courses:[{courseId:'200',title:'Course',status:'complete',entries:[
  {key:'document:20',id:'20',kind:'document',title:'Reading',contentType:'file',sourceUrl:'https://brightspace.nyu.edu/content/enforced/200/reading.pdf',lastModifiedAt:'2026-09-01T00:00:00Z'},
]}]}]})};
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
function memoryVault() {
  const files=new Map();
  return {async read(name){if(!files.has(name))throw Object.assign(new Error('Missing'),{code:'ENOENT'});return Buffer.from(files.get(name));},
    async write(name,value){files.set(name,Buffer.from(value));}};
}
async function fixture() {
  const vault=memoryVault(),stored=new Set();
  const cache={async lookup(metadata){const id=cacheId(metadata);return {id,hit:stored.has(id)};}};
  const open=()=>openRequests('.', {vault,catalog,cache});
  let requests=await open(),mode='normal',gate=deferred(),started=deferred();
  const reports=[],events=[];
  const fetcher=async(url,options={})=>{
    const path=new URL(url).pathname;
    if(url.startsWith(COMPANION_URL)) {
      const body=typeof options.body==='string'?JSON.parse(options.body):{};
      if(path==='/v1/status') return Response.json({capabilities:['generic-files']});
      if(path==='/v1/requests/claim') {
        const result=await requests.claim();
        if(mode==='claim' && result.job) {started.resolve();await gate.promise;}
        return Response.json(result);
      }
      if(path==='/v1/requests/finish') {events.push(['finish',body.code]);return Response.json(await requests.finish(body));}
      if(path==='/v1/requests/progress') return Response.json(await requests.progress(body));
      if(path==='/v1/cache/lookup') return Response.json({...await cache.lookup(body),uploadId:'synthetic',maxFileBytes:1024*1024});
      if(path==='/v1/cache/uploads/synthetic') {
        events.push(['upload']);
        if(mode==='upload' || mode==='committed') {
          if(mode==='committed') stored.add(cacheId(metadata));
          started.resolve();
          await new Promise((resolve,reject)=>{
            if(options.signal.aborted) return reject(options.signal.reason);
            options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true});
            gate.promise.then(resolve);
          });
        }
        stored.add(cacheId(metadata));
        return Response.json({id:cacheId(metadata)});
      }
      assert.fail(`Unexpected companion path ${path}`);
    }
    events.push(['download']);
    if(mode==='download') {
      const stream=new ReadableStream({start(controller){
        controller.enqueue(bytes.subarray(0,10));
        options.signal.addEventListener('abort',()=>controller.error(options.signal.reason),{once:true});
        started.resolve();gate.promise.then(()=>{if(!options.signal.aborted){controller.enqueue(bytes.subarray(10));controller.close();}});
      }});
      return new Response(stream,{headers:{'content-type':'application/pdf'}});
    }
    return new Response(bytes,{headers:{'content-type':'application/pdf'}});
  };
  const request=await requests.request(args),claimed=await requests.claim();
  // Obtain the canonical metadata without leaving a lease active for the worker.
  const metadata=claimed.job.metadata;
  await requests.finish({...claimed.job,code:'PAUSED'});
  const worker=()=>createRetrievalWorker({getSettings:async()=>({enabled:true,token:'a'.repeat(64)}),fetcher,report:async value=>reports.push(value)});
  return {request,metadata,worker,reports,events,stored,get requests(){return requests;},async restart(){requests=await open();},
    setMode(value){mode=value;gate=deferred();started=deferred();},started:()=>started.promise,release:()=>gate.resolve()};
}

test('stopping mid-download releases the lease and a restarted worker downloads once', {timeout:10000},async()=>{
  const f=await fixture();f.setMode('download');
  const worker=f.worker(),draining=worker.drain();await f.started();
  worker.stop();await draining;f.release();
  assert.equal((await f.requests.get(f.request.requestId)).state,'queued');
  assert.equal(f.events.filter(([kind])=>kind==='upload').length,0);
  assert.equal(f.reports.some(report=>report.state==='ready'),false);
  await f.restart();f.setMode('normal');
  const resumed=f.worker();await resumed.drain();resumed.stop();
  const status=await f.requests.get(f.request.requestId);
  assert.equal(status.state,'ready',JSON.stringify({status,events:f.events,reports:f.reports}));
  assert.equal(f.events.filter(([kind])=>kind==='download').length,2);
  assert.equal(f.events.filter(([kind])=>kind==='upload').length,1);
});

test('pausing during upload reconciles whether the cache committed', {timeout:10000},async t=>{
  for(const mode of ['upload','committed']) await t.test(mode,async()=>{
    const f=await fixture();f.setMode(mode);
    const worker=f.worker(),draining=worker.drain();await f.started();worker.stop();await draining;f.release();
    assert.equal((await f.requests.get(f.request.requestId)).state,mode==='committed'?'ready':'queued');
    assert.equal(f.reports.some(report=>report.state==='ready'),false,'late completion must not replace paused UI');
    await f.restart();f.setMode('normal');const resumed=f.worker();await resumed.drain();resumed.stop();
    assert.equal((await f.requests.get(f.request.requestId)).state,'ready');
    assert.equal(f.events.filter(([kind])=>kind==='download').length,mode==='committed'?1:2);
    assert.equal(f.events.filter(([kind])=>kind==='upload').length,mode==='committed'?1:2);
  });
});

test('a claim arriving after stop is released without starting a download', {timeout:10000},async()=>{
  const f=await fixture();f.setMode('claim');
  const worker=f.worker(),draining=worker.drain();await f.started();worker.stop();f.release();await draining;
  assert.equal((await f.requests.get(f.request.requestId)).state,'queued');
  assert.equal(f.events.some(([kind])=>kind==='download'),false);
});

test('restart invalidates stale leases and cancellation remains durable', {timeout:10000},async()=>{
  const f=await fixture(),old=(await f.requests.claim()).job;
  assert.equal(await f.requests.cancelDocument(old.requestId),false,'an active transfer must release its lease first');
  await f.restart();const next=(await f.requests.claim()).job;
  assert.notEqual(next.leaseId,old.leaseId);
  await assert.rejects(f.requests.finish({...old,code:'PAUSED'}),/lease expired/);
  await assert.rejects(f.requests.progress(old),/lease expired/);
  await f.requests.finish({...next,code:'PAUSED'});
  assert.equal(await f.requests.cancelDocument(next.requestId),true);
  await f.restart();assert.equal((await f.requests.get(next.requestId)).code,'CANCELLED');
  const worker=f.worker();await worker.drain();worker.stop();
  assert.equal(f.events.some(([kind])=>kind==='download'),false);
  assert.equal((await f.requests.request(args)).code,'CANCELLED');
  assert.notEqual((await f.requests.request({...args,retry:true})).requestId,next.requestId);
});
