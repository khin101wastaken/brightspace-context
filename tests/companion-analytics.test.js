import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {openAnalytics} from '../companion/analytics.js';
import {createCompanion} from '../companion/server.js';
import {openVault} from '../companion/vault.js';

function memoryVault({readError}={}) {
  const files=new Map();
  return {
    files,
    async read(name) {
      if(readError) throw readError;
      if(!files.has(name)) throw Object.assign(new Error('Missing file.'),{code:'ENOENT'});
      return Buffer.from(files.get(name));
    },
    async writeJson(name,value) {files.set(name,Buffer.from(JSON.stringify(value)));},
    async remove(name) {files.delete(name);},
    json(name) {return JSON.parse(files.get(name).toString('utf8'));},
  };
}
function deferred() {
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}
async function temporary(t) {
  const testRoot=path.resolve('.cache/tests');
  await mkdir(testRoot,{recursive:true});
  const directory=await mkdtemp(path.join(testRoot,'brightspace-analytics-test-'));
  t.after(async()=>{
    const absolute=path.resolve(directory),root=testRoot+path.sep;
    if(!absolute.startsWith(root) || !path.basename(absolute).startsWith('brightspace-analytics-test-')) throw new Error('Unsafe test cleanup path.');
    await rm(absolute,{recursive:true,force:true});
  });
  return directory;
}

test('both desktop platforms use the production endpoint only after consent and honor environment overrides',async t=>{
  const key='BRIGHTSPACE_ANALYTICS_URL',previous=process.env[key];
  t.after(()=>{
    if(previous===undefined) delete process.env[key];
    else process.env[key]=previous;
  });
  for(const platform of ['win32','darwin']) {
    delete process.env[key];
    const sent=[],vault=memoryVault();
    let time=Date.parse('2026-03-04T12:00:00Z');
    const options={vault,platform,now:()=>time,fetcher:async url=>{sent.push(url);return {ok:true};}};
    const analytics=await openAnalytics(options);
    t.after(()=>analytics.close());
    assert.deepEqual(analytics.status(),{enabled:false,configured:true});
    assert.equal(await analytics.record('sync'),false);
    assert.equal(vault.files.size,0);
    await analytics.setEnabled(true);
    await analytics.record('sync');
    time+=86400000;
    await analytics.flush();
    assert.deepEqual(sent,['https://brightspace-context-analytics.brightspace-catalog-prototype.workers.dev/v1/daily']);
    await analytics.close();

    process.env[key]='https://metrics.example/v1/daily';
    const override=await openAnalytics(options);
    t.after(()=>override.close());
    assert.deepEqual(override.status(),{enabled:false,configured:true});
    await override.setEnabled(true);
    await override.record('sync');
    time+=86400000;
    await override.flush();
    assert.equal(sent[1],process.env[key]);
    await override.close();

    process.env[key]='';
    const disabled=await openAnalytics(options);
    assert.deepEqual(disabled.status(),{enabled:false,configured:false});
    await disabled.close();
  }
});

test('analytics is opt-in, reports completed UTC days with the exact bounded schema, and freezes the daily version',async()=>{
  const vault=memoryVault(),sent=[];
  let time=Date.parse('2026-03-04T23:59:00.000Z');
  const transport=async(url,options)=>{
    sent.push({url,options,payload:JSON.parse(options.body)});
    return {ok:true,status:200};
  };
  const options={vault,endpoint:'https://metrics.example/v1/daily',version:'0.10.1.4',platform:'win32',now:()=>time,fetcher:transport,intervalMs:60*60_000};
  let analytics=await openAnalytics(options);
  await analytics.flush();
  assert.deepEqual(analytics.status(),{enabled:false,configured:true});
  assert.equal(sent.length,0);
  await analytics.setEnabled(true);
  const installationId=vault.json('analytics.json').installationId;
  assert.match(installationId,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  await analytics.record('retrieval');
  await analytics.record('retrieval');
  await analytics.record('cacheHit');
  await analytics.record('failure');
  await analytics.record('sync');
  await analytics.record('visualRead');
  assert.equal((await analytics.flush()).reason,'no-completed-day');
  assert.equal(sent.length,0);
  await analytics.close();

  time=Date.parse('2026-03-05T00:01:00.000Z');
  analytics=await openAnalytics({...options,version:'3.0.0'});
  await analytics.flush();
  assert.equal(sent.length,1);
  assert.equal(sent[0].url,'https://metrics.example/v1/daily');
  assert.equal(sent[0].options.method,'POST');
  assert.equal(sent[0].options.redirect,'error');
  assert.equal(sent[0].options.headers['Content-Type'],'application/json');
  assert.deepEqual(Object.keys(sent[0].payload),['schema','installationId','day','version','platform','retrievals','failures','cacheHits','syncs','visualReads']);
  assert.deepEqual(sent[0].payload,{
    schema:1,installationId,day:'2026-03-04',version:'0.10.1.4',platform:'win32',
    retrievals:2,failures:1,cacheHits:1,syncs:1,visualReads:1,
  });
  assert.equal(Object.values(sent[0].payload).some(value=>typeof value==='string' && /course|document|title|url/i.test(value)),false);
  assert.equal(Object.keys(vault.json('analytics.json').days).length,0);
  await analytics.close();
});

test('endpoint changes require fresh consent, unsupported configuration collects nothing, and retries stop after five attempts',async()=>{
  const vault=memoryVault(),sent=[];
  let time=Date.parse('2026-04-01T10:00:00.000Z');
  const fail=async(url,options)=>{sent.push({url,options,payload:JSON.parse(options.body)});return {ok:false,status:503};};
  let analytics=await openAnalytics({vault,endpoint:'https://metrics.example/v1/daily',version:'0.10.1.4',platform:'darwin',now:()=>time,fetcher:fail,intervalMs:60*60_000});
  await analytics.setEnabled(true);
  const firstId=vault.json('analytics.json').installationId;
  await analytics.record('retrieval');
  await analytics.close();

  analytics=await openAnalytics({vault,endpoint:'https://other.example/v1/daily',version:'0.10.1.4',platform:'darwin',now:()=>time,fetcher:fail,intervalMs:60*60_000});
  assert.deepEqual(analytics.status(),{enabled:false,configured:true});
  await analytics.setEnabled(true);
  assert.notEqual(vault.json('analytics.json').installationId,firstId);
  await analytics.record('retrieval');
  time=Date.parse('2026-04-02T00:00:00.000Z');
  await analytics.flush();
  for(let attempt=2;attempt<=5;attempt++) {
    const saved=vault.json('analytics.json');
    const day=saved.days['2026-04-01'];
    time=day.nextAttemptAt;
    await analytics.flush();
  }
  assert.equal(sent.length,5);
  assert.equal(vault.json('analytics.json').days['2026-04-01'].attempts,5);
  time=vault.json('analytics.json').days['2026-04-01'].nextAttemptAt;
  await analytics.flush();
  assert.equal(sent.length,5);
  assert.equal(Object.keys(vault.json('analytics.json').days).length,0);
  await analytics.close();

  const unsupported=await openAnalytics({vault,endpoint:'http://metrics.example/v1/daily',version:'0.10.1.4',platform:'win32',now:()=>time,fetcher:fail,intervalMs:60*60_000});
  assert.deepEqual(unsupported.status(),{enabled:false,configured:false});
  assert.equal(await unsupported.record('retrieval'),false);
  assert.equal((await unsupported.flush()).reason,'disabled');
  await assert.rejects(unsupported.setEnabled(true),/HTTPS endpoint/);
  assert.equal(sent.length,5);
  await unsupported.close();
});

test('opt-out during queued persistence aborts the report and clears the local ID and counts',async()=>{
  const vault=memoryVault(),started=deferred(),release=deferred(),sent=[];
  let blockNextWrite=false,time=Date.parse('2026-05-06T23:00:00.000Z');
  const write=vault.writeJson.bind(vault);
  vault.writeJson=async(name,value)=>{
    if(blockNextWrite) {
      blockNextWrite=false;
      started.resolve();
      await release.promise;
    }
    return write(name,value);
  };
  const analytics=await openAnalytics({vault,endpoint:'https://metrics.example/v1/daily',version:'0.10.1.4',platform:'win32',now:()=>time,
    fetcher:async()=>{sent.push('send');return {ok:true};},intervalMs:60*60_000});
  await analytics.setEnabled(true);
  await analytics.record('retrieval');
  time=Date.parse('2026-05-07T00:01:00.000Z');
  blockNextWrite=true;
  const flushing=analytics.flush();
  await started.promise;
  const revoking=analytics.setEnabled(false);
  release.resolve();
  await flushing;
  await revoking;
  assert.deepEqual(analytics.status(),{enabled:false,configured:true});
  assert.deepEqual(sent,[]);
  assert.equal(vault.files.has('analytics.json'),false);
  await analytics.close();
});

test('authenticated companion analytics route records only enabled NYU image reads and flags supported document responses',async t=>{
  const directory=await temporary(t),sent=[];
  let time=Date.parse('2026-06-01T12:00:00.000Z');
  const app=await createCompanion({directory,port:0,pairingCode:'123456789a',managementToken:'f'.repeat(64),
    analyticsOptions:{endpoint:'https://metrics.example/v1/daily',version:'0.10.1.4',platform:'win32',now:()=>time,intervalMs:60*60_000,
      fetcher:async(url,options)=>{sent.push({url,options,payload:JSON.parse(options.body)});return {ok:true,status:200};}}});
  t.after(()=>app.close());
  const origin='chrome-extension://'+('a'.repeat(32));
  const paired=await fetch(app.url+'/v1/pair',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({code:'123456789a'})});
  assert.equal(paired.status,200);
  const {token}=await paired.json();
  const auth={Origin:origin,Authorization:'Bearer '+token,'Content-Type':'application/json'};
  const denied=await fetch(app.url+'/v1/analytics/visual-read',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:'{}'});
  assert.equal(denied.status,401);

  const management={Authorization:'Bearer '+'f'.repeat(64),Origin:app.url,'Content-Type':'application/json'};
  const configured=await fetch(app.url+'/manage/api/status',{headers:management});
  assert.equal((await configured.json()).analytics.enabled,false);
  const enabled=await fetch(app.url+'/manage/api/analytics',{method:'POST',headers:management,body:JSON.stringify({enabled:true})});
  assert.equal(enabled.status,200);
  assert.deepEqual((await enabled.json()).analytics,{enabled:true,configured:true});

  const meta={courseId:'100',topicId:'1',title:'Synthetic report fixture',courseTitle:'Networks',modulePath:['Week 1'],
    sourceUrl:'https://brightspace.nyu.edu/content/enforced/100/1.pdf',lastModifiedAt:'2026-01-01T00:00:00Z'};
  const saved=await app.cache.put(meta,Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF'));
  const document=await fetch(app.url+'/v1/cache/documents/'+saved.id,{headers:auth});
  assert.equal((await document.json()).visualMetrics,true);
  const imageRead=await fetch(app.url+'/v1/analytics/visual-read',{method:'POST',headers:auth,body:'{}'});
  assert.equal(imageRead.status,200);
  assert.deepEqual(await imageRead.json(),{ok:true});
  const demoRead=await fetch(app.url+'/demo-api/v1/analytics/visual-read',{method:'POST',headers:auth,body:'{}'});
  assert.equal(demoRead.status,200);
  assert.deepEqual(await demoRead.json(),{disabled:true});

  const snapshot={semesterId:'9',title:'Spring',updatedAt:'2026-06-01T12:00:00Z',courses:[{
    courseId:'100',title:'Networks',status:'complete',coverage:'full-toc',lastScannedAt:'2026-06-01T12:00:00Z',
    entries:[{key:'module:1',id:'1',kind:'module',title:'Week 1'}],
  }]};
  const sync=await fetch(app.url+'/v1/catalog/semesters',{method:'PUT',headers:auth,body:JSON.stringify(snapshot)});
  assert.equal(sync.status,200);
  await app.analytics.flush();
  assert.equal(sent.length,0);
  time=Date.parse('2026-06-02T00:01:00.000Z');
  await app.analytics.flush();
  assert.equal(sent.length,1);
  assert.deepEqual(sent[0].payload,{
    schema:1,installationId:sent[0].payload.installationId,day:'2026-06-01',version:'0.10.1.4',platform:'win32',
    retrievals:0,failures:0,cacheHits:0,syncs:1,visualReads:1,
  });
  await app.close();
});


test('invitation is local, once across restarts, and suppressed after manual opt-out',async()=>{
  const vault=memoryVault();
  let shown=0;
  const options={vault,platform:'win32',endpoint:'https://metrics.example/v1/daily',
    onInvitation:()=>shown++,fetcher:()=>assert.fail('unexpected upload')};
  const first=await openAnalytics(options);
  await Promise.all([first.invite(),first.invite()]);
  assert.equal(shown,1);
  assert.equal(first.status().enabled,false);
  assert.deepEqual([...vault.files.keys()],['usage-invitation.json']);
  await first.close();
  const next=await openAnalytics(options);
  await next.invite();
  await next.close();
  const manual=await openAnalytics({...options,vault:memoryVault()});
  await manual.setEnabled(true);
  await manual.setEnabled(false);
  await manual.invite();
  await manual.close();
  assert.equal(shown,1);
});

test('H06 revocation survives remove failure across reopen and cleans up on retry',async()=>{
  const vault=memoryVault(),sent=[];
  let time=Date.parse('2026-07-01T12:00:00.000Z'),failRemove=false;
  const rawRemove=vault.remove.bind(vault);
  vault.remove=async name=>{
    if(failRemove) throw Object.assign(new Error('EBUSY'),{code:'EBUSY'});
    return rawRemove(name);
  };
  const options={vault,endpoint:'https://metrics.example/v1/daily',version:'0.10.1.4',platform:'win32',now:()=>time,
    fetcher:async(url,init)=>{sent.push(JSON.parse(init.body));return {ok:true};},intervalMs:60*60_000};
  const first=await openAnalytics(options);
  await first.setEnabled(true);
  const originalId=vault.json('analytics.json').installationId;
  await first.record('retrieval');
  time+=86_400_000;
  failRemove=true;

  const revoked=await first.setEnabled(false);
  assert.deepEqual(revoked,{enabled:false,configured:true,cleanupPending:true});
  assert.deepEqual(first.status(),{enabled:false,configured:true,cleanupPending:true});
  assert.deepEqual(vault.json('analytics.json'),{version:2,enabled:false,endpointHash:null,installationId:null,days:{}});
  assert.equal(await first.record('sync'),false);
  assert.equal((await first.flush()).sent,false);
  await first.close();

  const reopened=await openAnalytics(options);
  assert.deepEqual(reopened.status(),{enabled:false,configured:true,cleanupPending:true});
  assert.equal((await reopened.flush()).sent,false);
  assert.deepEqual(sent,[]);
  failRemove=false;
  assert.deepEqual(await reopened.setEnabled(false),{enabled:false,configured:true});
  assert.equal(vault.files.has('analytics.json'),false);
  assert.deepEqual(reopened.status(),{enabled:false,configured:true});

  await reopened.setEnabled(true);
  assert.notEqual(vault.json('analytics.json').installationId,originalId);
  assert.deepEqual(vault.json('analytics.json').days,{});
  assert.equal((await reopened.flush()).reason,'no-completed-day');
  assert.deepEqual(sent,[]);
  await reopened.close();
});

test('H06 distinguishes write-only failure, total storage failure, unreadable store, endpoint change, and in-flight close',async()=>{
  const writeFailVault=memoryVault(),sent=[];
  let time=Date.parse('2026-07-02T12:00:00.000Z');
  const options={endpoint:'https://metrics.example/v1/daily',version:'0.10.1.4',platform:'win32',now:()=>time,
    fetcher:async()=>{sent.push('upload');return {ok:true};},intervalMs:60*60_000};
  const a=await openAnalytics({...options,vault:writeFailVault});
  await a.setEnabled(true);
  await a.record('retrieval');
  writeFailVault.writeJson=async()=>{throw Object.assign(new Error('ENOSPC'),{code:'ENOSPC'});};
  assert.deepEqual(await a.setEnabled(false),{enabled:false,configured:true});
  assert.equal(writeFailVault.files.has('analytics.json'),false);
  await a.close();

  const totalFailVault=memoryVault();
  const b=await openAnalytics({...options,vault:totalFailVault});
  await b.setEnabled(true);
  await b.record('retrieval');
  totalFailVault.writeJson=async()=>{throw Object.assign(new Error('EROFS'),{code:'EROFS'});};
  totalFailVault.remove=async()=>{throw Object.assign(new Error('EROFS'),{code:'EROFS'});};
  await assert.rejects(()=>b.setEnabled(false),/EROFS/);
  assert.deepEqual(b.status(),{enabled:false,configured:false});
  assert.equal((await b.flush()).reason,'disabled');
  await b.close();

  let unreadableWrites=0,unreadableRemoves=0;
  const unreadable=memoryVault({readError:Object.assign(new Error('VAULT_INTEGRITY_FAILED'),{code:'VAULT_INTEGRITY_FAILED'})});
  unreadable.writeJson=async()=>{unreadableWrites++;};
  unreadable.remove=async()=>{unreadableRemoves++;};
  const c=await openAnalytics({...options,vault:unreadable});
  assert.deepEqual(c.status(),{enabled:false,configured:false});
  await assert.rejects(()=>c.setEnabled(false),/VAULT_INTEGRITY_FAILED|unreadable/i);
  assert.deepEqual([unreadableWrites,unreadableRemoves],[0,0]);
  await c.close();

  const endpointVault=memoryVault();
  let blockRemove=false;
  const epRemove=endpointVault.remove.bind(endpointVault);
  endpointVault.remove=async name=>{if(blockRemove) throw new Error('locked');return epRemove(name);};
  const d1=await openAnalytics({...options,vault:endpointVault});
  await d1.setEnabled(true);
  await d1.record('sync');
  await d1.close();
  blockRemove=true;
  const d2=await openAnalytics({...options,vault:endpointVault,endpoint:'https://other.example/v1/daily'});
  assert.deepEqual(d2.status(),{enabled:false,configured:true,cleanupPending:true});
  assert.deepEqual(endpointVault.json('analytics.json'),{version:2,enabled:false,endpointHash:null,installationId:null,days:{}});
  await d2.close();
  blockRemove=false;
  const d3=await openAnalytics({...options,vault:endpointVault});
  assert.deepEqual(d3.status(),{enabled:false,configured:true});
  assert.equal(endpointVault.files.has('analytics.json'),false);
  await d3.close();

  const flightVault=memoryVault(),started=deferred(),release=deferred();
  let abortedDuringFlight=false;
  const e=await openAnalytics({...options,vault:flightVault,fetcher:async(_url,init)=>{
    started.resolve(init.signal);
    await new Promise(resolve=>{
      init.signal.addEventListener('abort',()=>{abortedDuringFlight=true;resolve();},{once:true});
      release.promise.then(resolve);
    });
    if(!init.signal.aborted) sent.push('late');
    return {ok:true};
  }});
  await e.setEnabled(true);
  await e.record('sync');
  time+=86_400_000;
  const flushing=e.flush();
  const signal=await started.promise;
  const optingOut=e.setEnabled(false);
  const closing=e.close();
  assert.equal(signal.aborted,true);
  release.resolve();
  assert.equal((await flushing).reason,'disabled');
  await optingOut;
  await closing;
  assert.equal(abortedDuringFlight,true);
  assert.equal(flightVault.files.has('analytics.json'),false);
  assert.deepEqual(sent,[]);
});

test('H06 second open instance cannot resurrect revoked state and vault.read SyntaxError is preserved',async()=>{
  const shared=memoryVault();
  const time=Date.parse('2026-07-03T12:00:00.000Z');
  const opts={vault:shared,endpoint:'https://metrics.example/v1/daily',version:'0.10.1.4',platform:'win32',now:()=>time,
    fetcher:async()=>({ok:true}),intervalMs:60*60_000};
  const a=await openAnalytics(opts);
  await a.setEnabled(true);
  const b=await openAnalytics(opts);
  assert.equal(b.status().enabled,true);
  await a.setEnabled(false);
  assert.equal(await b.record('retrieval'),false);
  assert.equal(b.status().enabled,false);
  assert.equal(shared.files.has('analytics.json'),false);
  await a.close();
  await b.close();

  let writes=0,removes=0;
  const corruptKeyVault=memoryVault({readError:new SyntaxError('Corrupt key metadata JSON')});
  corruptKeyVault.writeJson=async()=>{writes++;};
  corruptKeyVault.remove=async()=>{removes++;};
  const c=await openAnalytics({...opts,vault:corruptKeyVault});
  assert.deepEqual(c.status(),{enabled:false,configured:false});
  assert.deepEqual([writes,removes],[0,0]);
  await assert.rejects(()=>c.setEnabled(false),/unreadable/i);
  assert.deepEqual([writes,removes],[0,0]);
  await c.close();
});

test('H06 retry exhaustion, cross-instance abort, and concurrent aggregate updates stay consistent',async()=>{
  // 1. Retry exhaustion must not resurrect consent revoked by another instance.
  const retryVault=memoryVault(),sent=[];
  let time=Date.parse('2026-07-04T12:00:00.000Z');
  const base={endpoint:'https://metrics.example/v1/daily',version:'0.10.1.4',platform:'win32',now:()=>time,intervalMs:60*60_000};
  const rA=await openAnalytics({...base,vault:retryVault,fetcher:async()=>({ok:false,status:503})});
  await rA.setEnabled(true);
  await rA.record('retrieval');
  const rB=await openAnalytics({...base,vault:retryVault,fetcher:async()=>({ok:false,status:503})});
  time+=86_400_000;
  for(let i=0;i<5;i++) {
    await rB.flush();
    const day=retryVault.json('analytics.json').days['2026-07-04'];
    time=day.nextAttemptAt;
  }
  await rA.setEnabled(false);
  assert.equal(retryVault.files.has('analytics.json'),false);
  assert.equal((await rB.flush()).reason,'disabled');
  assert.equal(retryVault.files.has('analytics.json'),false);
  await rA.close();
  await rB.close();

  // 2. Cross-instance opt-out while B is awaiting attempt persist prevents POST.
  const abortVault=memoryVault(),writeStarted=deferred(),releaseWrite=deferred();
  let holdWrite=false;
  const rawWrite=abortVault.writeJson.bind(abortVault);
  abortVault.writeJson=async(name,value)=>{
    if(holdWrite) {holdWrite=false;writeStarted.resolve();await releaseWrite.promise;}
    return rawWrite(name,value);
  };
  const fetchSpy=async()=>{sent.push('unexpected-post');return {ok:true};};
  const aA=await openAnalytics({...base,vault:abortVault,fetcher:fetchSpy});
  await aA.setEnabled(true);
  await aA.record('sync');
  const aB=await openAnalytics({...base,vault:abortVault,fetcher:fetchSpy});
  time+=86_400_000;
  holdWrite=true;
  const flushingB=aB.flush();
  await writeStarted.promise;
  const revokingA=aA.setEnabled(false);
  releaseWrite.resolve();
  assert.equal((await flushingB).reason,'disabled');
  await revokingA;
  assert.deepEqual(sent,[]);
  assert.equal(abortVault.files.has('analytics.json'),false);
  await aA.close();
  await aB.close();

  // 3. Separate instances recording different events preserve both counts.
  const countVault=memoryVault();
  const cA=await openAnalytics({...base,vault:countVault,fetcher:fetchSpy});
  await cA.setEnabled(true);
  const cB=await openAnalytics({...base,vault:countVault,fetcher:fetchSpy});
  assert.equal(await cA.record('retrieval'),true);
  assert.equal(await cB.record('sync'),true);
  const todayKey=new Date(time).toISOString().slice(0,10);
  const savedDay=countVault.json('analytics.json').days[todayKey];
  assert.equal(savedDay.retrievals,1);
  assert.equal(savedDay.syncs,1);
  await cA.close();
  await cB.close();
});

test('H06 failed revocation latches shared vault and startup cleanup serializes with setEnabled',async()=>{
  // 1. Total storage failure during A.setEnabled(false) must keep B suppressed.
  const sharedFail=memoryVault(),sent=[];
  let time=Date.parse('2026-07-07T12:00:00.000Z'),blockAll=false;
  const rawWrite=sharedFail.writeJson.bind(sharedFail),rawRemove=sharedFail.remove.bind(sharedFail);
  sharedFail.writeJson=async(k,v)=>{if(blockAll) throw new Error('EROFS');return rawWrite(k,v);};
  sharedFail.remove=async k=>{if(blockAll) throw new Error('EROFS');return rawRemove(k);};
  const opts={vault:sharedFail,endpoint:'https://metrics.example/v1/daily',version:'0.10.1.4',platform:'win32',now:()=>time,
    fetcher:async()=>{sent.push('upload');return {ok:true};},intervalMs:60*60_000};
  const a=await openAnalytics(opts);
  await a.setEnabled(true);
  const oldId=sharedFail.json('analytics.json').installationId;
  await a.record('retrieval');
  const b=await openAnalytics(opts);
  time+=86_400_000;
  blockAll=true;
  await assert.rejects(()=>a.setEnabled(false),/EROFS/);
  assert.equal(b.status().enabled,false);
  assert.equal(await b.record('sync'),false);
  assert.equal((await b.flush()).reason,'disabled');
  assert.deepEqual(sent,[]);
  // Explicit re-enable after storage recovers mints a fresh ID and empty days.
  blockAll=false;
  await b.setEnabled(true);
  assert.notEqual(sharedFail.json('analytics.json').installationId,oldId);
  assert.deepEqual(sharedFail.json('analytics.json').days,{});
  assert.equal((await b.flush()).reason,'no-completed-day');
  await a.close();
  await b.close();

  // 2. Startup discardStored cannot race another instance's setEnabled(true).
  const initVault=memoryVault();
  const readStarted=deferred(),releaseRead=deferred();
  let holdRead=false;
  const rawRead=initVault.read.bind(initVault);
  initVault.read=async k=>{
    if(holdRead && k==='analytics.json') {holdRead=false;readStarted.resolve();await releaseRead.promise;}
    return rawRead(k);
  };
  const oldEp=await openAnalytics({...opts,vault:initVault,endpoint:'https://old.example/v1/daily'});
  const writer=await openAnalytics({...opts,vault:initVault});
  await oldEp.setEnabled(true);
  await oldEp.close();
  holdRead=true;
  const opening=openAnalytics({...opts,vault:initVault});
  await readStarted.promise;
  const enabling=writer.setEnabled(true);
  releaseRead.resolve();
  const reopened=await opening;
  await enabling;
  assert.equal(initVault.files.has('analytics.json'),true);
  assert.equal(initVault.json('analytics.json').enabled,true);
  await reopened.close();
  await writer.close();

  // 3. Overlapping enable awaiting syncState cannot clear a newer failed revocation.
  const raceVault=memoryVault();
  const raceReadStarted=deferred(),releaseRaceRead=deferred();
  let holdRaceRead=false,failRaceOps=false;
  const rr=raceVault.read.bind(raceVault),rw=raceVault.writeJson.bind(raceVault),rm=raceVault.remove.bind(raceVault);
  raceVault.read=async k=>{
    if(holdRaceRead && k==='analytics.json') {holdRaceRead=false;raceReadStarted.resolve();await releaseRaceRead.promise;}
    return rr(k);
  };
  raceVault.writeJson=async(k,v)=>{if(failRaceOps) throw new Error('EROFS');return rw(k,v);};
  raceVault.remove=async k=>{if(failRaceOps) throw new Error('EROFS');return rm(k);};
  const rA=await openAnalytics({...opts,vault:raceVault});
  const rB=await openAnalytics({...opts,vault:raceVault});
  await rA.setEnabled(true);
  holdRaceRead=true;
  const overlappingEnable=rB.setEnabled(true);
  await raceReadStarted.promise;
  failRaceOps=true;
  const failedRevoke=rA.setEnabled(false);
  releaseRaceRead.resolve();
  await overlappingEnable;
  await assert.rejects(()=>failedRevoke,/EROFS/);
  assert.equal(rB.status().enabled,false);
  assert.equal(await rB.record('sync'),false);
  await rA.close();
  await rB.close();
});
