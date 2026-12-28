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
