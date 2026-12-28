import test from 'node:test';
import assert from 'node:assert/strict';
import {openRequests} from '../companion/requests.js';
import {cacheId} from '../companion/cache.js';
import {assignmentAttachmentUrl} from '../extension/activity-protocol.js';

const snapshot={semesterId:'5',courses:[{courseId:'200',title:'Course',status:'complete',entries:[
  {key:'document:20',id:'20',kind:'document',title:'First',contentType:'file',sourceUrl:'https://brightspace.nyu.edu/content/enforced/200/first.pdf'},
  {key:'document:21',id:'21',kind:'document',title:'Second',contentType:'file',sourceUrl:'https://brightspace.nyu.edu/content/enforced/200/second.pdf'},
]}]};
const first={courseId:'200',key:'document:20'},second={courseId:'200',key:'document:21'};

function fixture() {
  let stored,fail=false,time=1000,notifications=0;
  const writes=[],events=[],files=new Set();
  const vault={
    read:async()=>{if(!stored) throw Object.assign(new Error('Missing'),{code:'ENOENT'});return Buffer.from(stored);},
    write:async(name,raw)=>{assert.equal(name,'requests.json');if(fail) {fail=false;throw new Error('Injected write failure');}stored=raw;writes.push(JSON.parse(raw));},
  };
  const cache={lookup:async metadata=>({id:cacheId(metadata),hit:files.has(cacheId(metadata))})};
  const options={vault,cache,catalog:{read:async()=>({semesters:[snapshot]})},now:()=>time,
    notify:()=>notifications++,log:(event,fields)=>events.push({event,fields})};
  return {open:extra=>openRequests('unused',{...options,...extra}),writes,events,files,
    fail:()=>{fail=true;},advance:ms=>{time+=ms;},notifications:()=>notifications,stored:()=>JSON.parse(stored)};
}

test('failed enqueue rolls back memory and emits nothing before the durable write',async()=>{
  const f=fixture();let requests=await f.open();const a=await requests.request(first);
  const notifications=f.notifications(),events=f.events.length;
  f.fail();await assert.rejects(requests.request(second),/Injected write failure/);
  assert.equal(f.notifications(),notifications);assert.equal(f.events.length,events);
  assert.equal((await requests.get(a.requestId)).state,'queued');
  assert.deepEqual((await requests.pendingDocuments()).map(j=>j.requestId),[a.requestId]);
  requests=await f.open();assert.deepEqual((await requests.pendingDocuments()).map(j=>j.requestId),[a.requestId]);
  assert.equal((await requests.claim()).job.requestId,a.requestId);
  assert.equal(f.stored().jobs.length,1);
});

test('failed claim is immediately claimable and committed cache survives failed completion and restart',async()=>{
  const f=fixture();let requests=await f.open();const a=await requests.request(first);
  f.fail();await assert.rejects(requests.claim(),/Injected write failure/);
  assert.equal((await requests.get(a.requestId)).state,'queued');
  const {job}=await requests.claim();assert.equal(job.requestId,a.requestId);
  f.files.add(cacheId(job.metadata)); // The upload committed before the queue write.
  f.fail();await assert.rejects(requests.finish(job),/Injected write failure/);
  assert.equal((await requests.get(a.requestId)).state,'fetching');
  requests=await f.open();
  assert.deepEqual(await requests.claim(),{job:null,retryClaim:true});
  assert.equal((await requests.get(a.requestId)).state,'ready');
  assert.equal((await requests.request(first)).source,'cache');
  assert.deepEqual(await requests.claim(),{job:null});
  assert.equal(f.files.size,1);
});

test('retrying completion or reporting failure after a committed upload cannot duplicate it',async()=>{
  const f=fixture(),requests=await f.open();await requests.request(first);
  const {job}=await requests.claim();f.files.add(cacheId(job.metadata));
  f.fail();await assert.rejects(requests.finish(job),/Injected write failure/);
  const ready=await requests.finish({...job,code:'FAILED'});
  assert.equal(ready.state,'ready');assert.equal(ready.source,'cache');
  await assert.rejects(requests.finish(job),/lease expired/);
});

test('notification failures cannot undo a committed queue mutation',async()=>{
  const f=fixture(),requests=await f.open({notify:()=>{throw new Error('Notification failed');}});
  const a=await requests.request(first);
  assert.equal((await requests.get(a.requestId)).state,'queued');
  assert.equal((await (await f.open()).get(a.requestId)).state,'queued');
  assert.equal(await requests.cancelDocument(a.requestId),true);
  assert.equal(f.stored().jobs[0].code,'CANCELLED');
});

test('idle reads and empty claims do not write; expiration and cancellation do',async()=>{
  const f=fixture(),requests=await f.open();
  for(let i=0;i<5;i++) assert.deepEqual(await requests.claim(),{job:null});
  assert.equal(f.writes.length,0);
  const a=await requests.request(first),{job}=await requests.claim(),count=f.writes.length;
  for(let i=0;i<5;i++) {assert.equal((await requests.get(a.requestId)).state,'fetching');assert.deepEqual(await requests.claim(),{job:null});}
  assert.equal(f.writes.length,count);
  f.advance(180001);assert.equal((await requests.get(a.requestId)).state,'queued');
  assert.equal(f.writes.length,count+1);assert.equal(f.stored().jobs[0].state,'queued');
  await assert.rejects(requests.finish(job),/lease expired/);
  f.fail();await assert.rejects(requests.cancelDocument(a.requestId),/Injected write failure/);
  assert.equal((await requests.get(a.requestId)).state,'queued');
  assert.equal(await requests.cancelDocument(a.requestId),true);
  assert.equal((await requests.get(a.requestId)).code,'CANCELLED');
  assert.deepEqual(await requests.claim(),{job:null});
});

test('unsupported files are never claimed and do not block supported work',async()=>{
  const f=fixture();let support='supported';
  const requests=await f.open({fileSupport:()=>support});
  const a=await requests.request(first),b=await requests.request(second);
  support='unsupported';assert.equal((await requests.get(a.requestId)).code,'UPDATE_EXTENSION');
  assert.deepEqual(await requests.claim({acceptFile:()=>false}),{job:null});
  assert.equal((await requests.claim({acceptFile:meta=>meta.topicId==='21'})).job.requestId,b.requestId);
  const attachment={courseId:'200',assignmentId:'30',topicId:'40',title:'notes.txt',courseTitle:'Course',modulePath:[],sourceUrl:assignmentAttachmentUrl('200','30','40')};
  const rejected=await requests.attachmentRequest(attachment);
  assert.equal(rejected.requestId,null);assert.equal(rejected.code,'UPDATE_EXTENSION');
  support='supported';const attached=await requests.attachmentRequest(attachment);
  assert.equal((await requests.get(b.requestId)).state,'fetching');
  await requests.finish({requestId:b.requestId,leaseId:f.stored().jobs.find(j=>j.requestId===b.requestId).leaseId,code:'FAILED'});
  const claimed=await requests.claim({acceptFile:meta=>meta.assignmentId==='30'});
  assert.equal(claimed.job.requestId,attached.requestId);assert.equal(claimed.job.kind,'assignment-attachment');
  await requests.finish({...claimed.job,code:'FAILED'});
  assert.match((await requests.get(attached.requestId)).nextAction,/request_assignment_attachment/);
  assert.notEqual((await requests.attachmentRequest({...attachment,title:'other.txt'})).requestId,attached.requestId);
});

test('document leases can renew and reject stale tokens',async()=>{
  const f=fixture(),requests=await f.open();await requests.request(first);
  const {job}=await requests.claim();f.advance(150000);
  await requests.progress(job);f.advance(60000);
  assert.equal((await requests.get(job.requestId)).state,'fetching');
  await assert.rejects(requests.progress({...job,leaseId:'a'.repeat(36)}),/lease expired/);
});

test('usage counts follow committed retrievals, failures and cache hits only',async()=>{
  const f=fixture(), counts=[];
  const requests=await f.open({analytics:{status:()=>({enabled:true}),record:kind=>counts.push(kind)}});
  await requests.request(first);
  const {job}=await requests.claim();
  f.files.add(cacheId(job.metadata));
  f.fail();
  await assert.rejects(requests.finish(job),/Injected write failure/);
  assert.deepEqual(counts,[]);
  await requests.finish(job);
  assert.equal((await requests.request(first)).source,'cache');
  await requests.request(second);
  const next=await requests.claim();
  await requests.finish({...next.job,code:'FAILED'});
  assert.deepEqual(counts,['retrieval','retrieval','cacheHit','failure']);
});

test('only committed successful file retrievals invite an undecided user',async()=>{
  const f=fixture();
  let invited=0;
  const requests=await f.open({analytics:{status:()=>({enabled:false}),invite:()=>invited++}});
  await requests.request(first);
  const {job}=await requests.claim();
  await requests.finish({...job,code:'FAILED'});
  await requests.request(second);
  const next=(await requests.claim()).job;
  f.files.add(cacheId(next.metadata));
  f.fail();
  await assert.rejects(requests.finish(next),/Injected write failure/);
  assert.equal(invited,0);
  await requests.finish(next);
  assert.equal(invited,1);
});
