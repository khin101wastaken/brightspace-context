import test from 'node:test';
import assert from 'node:assert/strict';
import {createAutoSync} from '../extension/auto-sync.js';

const INTERVAL_MS=6*60*60*1000;
const BASE=Date.UTC(2026,0,1,12,0,0);

function deferred() {
  let resolve,reject;
  const promise=new Promise((res,rej)=>{resolve=res;reject=rej;});
  return {promise,resolve,reject};
}

function createHarness({data={},source='nyu',busy=false,now=BASE,sync,get,set,getSource}={}) {
  const store={...data};
  const synced=[];
  const writes=[];
  const reads=[];
  let currentSource=source;
  let isBusy=busy;
  let clock=now;
  const storage={
    async get(keys) {
      reads.push(keys);
      if(get) await get(keys);
      const names=Array.isArray(keys)?keys:[keys];
      return Object.fromEntries(names.map(key=>[key,store[key]]));
    },
    async set(values) {
      writes.push(values);
      if(set) await set(values);
      Object.assign(store,values);
    },
  };
  const autoSync=createAutoSync({
    storage,
    getSource:async()=>{if(getSource) await getSource();return currentSource;},
    busy:()=>isBusy,
    sync:async semesterId=>{
      synced.push(semesterId);
      if(sync) return sync(semesterId);
    },
    now:()=>clock,
  });
  return {
    store,synced,writes,reads,autoSync,
    setSource(value){currentSource=value;},
    setBusy(value){isBusy=value;},
    setNow(value){clock=value;},
  };
}

test('opt out, missing token, and invalid config fail closed',async()=>{
  const cases=[
    {autoCatalogSync:null,companionPairing:{token:'tok'}},
    {companionPairing:{token:'tok'}},
    {autoCatalogSync:{semesterId:'',enabledAt:BASE},companionPairing:{token:'tok'}},
    {autoCatalogSync:{semesterId:'123abc',enabledAt:BASE},companionPairing:{token:'tok'}},
    {autoCatalogSync:{semesterId:123,enabledAt:BASE},companionPairing:{token:'tok'}},
    {autoCatalogSync:{semesterId:'123',enabledAt:0},companionPairing:{token:'tok'}},
    {autoCatalogSync:{semesterId:'123',enabledAt:-1},companionPairing:{token:'tok'}},
    {autoCatalogSync:{semesterId:'123',enabledAt:Number.NaN},companionPairing:{token:'tok'}},
    {autoCatalogSync:{semesterId:'123',enabledAt:Number.POSITIVE_INFINITY},companionPairing:{token:'tok'}},
    {autoCatalogSync:{semesterId:'123',enabledAt:String(BASE)},companionPairing:{token:'tok'}},
    {autoCatalogSync:{semesterId:'123',enabledAt:BASE}},
    {autoCatalogSync:{semesterId:'123',enabledAt:BASE},companionPairing:{}},
    {autoCatalogSync:{semesterId:'123',enabledAt:BASE},companionPairing:{token:''}},
    {autoCatalogSync:{semesterId:'123',enabledAt:BASE},companionPairing:{token:'   '}},
    {autoCatalogSync:{semesterId:'123',enabledAt:BASE},companionPairing:{token:'tok'},autoCatalogAttempt:'bad'},
    {autoCatalogSync:{semesterId:'123',enabledAt:BASE},companionPairing:{token:'tok'},autoCatalogAttempt:Number.NaN},
  ];
  for(const data of cases) {
    const h=createHarness({data,now:BASE+INTERVAL_MS});
    assert.equal(await h.autoSync.tick(),false);
    assert.equal(h.writes.length,0);
    assert.deepEqual(h.synced,[]);
  }
});

test('skips demo and non-NYU active sources without syncing',async()=>{
  for(const source of ['demo','hosted-demo','',null]) {
    const h=createHarness({
      data:{autoCatalogSync:{semesterId:'123',enabledAt:BASE},companionPairing:{token:'tok'}},
      source,
      now:BASE+INTERVAL_MS,
    });
    assert.equal(await h.autoSync.tick(),false);
    assert.equal(h.reads.length,0);
    assert.equal(h.writes.length,0);
    assert.deepEqual(h.synced,[]);
  }
  const switchedDuringRead=createHarness({
    data:{autoCatalogSync:{semesterId:'123',enabledAt:BASE},companionPairing:{token:'tok'}},
    now:BASE+INTERVAL_MS,
    get:async()=>{switchedDuringRead.setSource('demo');},
  });
  assert.equal(await switchedDuringRead.autoSync.tick(),false);
  assert.equal(switchedDuringRead.writes.length,0);
  assert.deepEqual(switchedDuringRead.synced,[]);

  const switchedDuringWrite=createHarness({
    data:{autoCatalogSync:{semesterId:'123',enabledAt:BASE},companionPairing:{token:'tok'}},
    now:BASE+INTERVAL_MS,
    set:async()=>{switchedDuringWrite.setSource('hosted-demo');},
  });
  assert.equal(await switchedDuringWrite.autoSync.tick(),false);
  assert.equal(switchedDuringWrite.writes.length,1);
  assert.deepEqual(switchedDuringWrite.synced,[]);
});

test('waits 6 hours since enabledAt and persists bound attempt before sync',async()=>{
  const order=[];
  const h=createHarness({
    data:{autoCatalogSync:{semesterId:'123',enabledAt:BASE},companionPairing:{token:'tok'}},
    now:BASE,
    set:async values=>{order.push(['set',values]);},
    sync:async semesterId=>{
      order.push(['sync',semesterId]);
      assert.deepEqual(h.store.autoCatalogAttempt,{semesterId:'123',enabledAt:BASE,at:BASE+INTERVAL_MS});
    },
  });
  assert.equal(await h.autoSync.tick(),false);
  h.setNow(BASE+INTERVAL_MS-1);
  assert.equal(await h.autoSync.tick(),false);
  assert.equal(h.writes.length,0);
  assert.deepEqual(h.synced,[]);

  h.setNow(BASE+INTERVAL_MS);
  assert.equal(await h.autoSync.tick(),true);
  assert.deepEqual(order,[
    ['set',{autoCatalogAttempt:{semesterId:'123',enabledAt:BASE,at:BASE+INTERVAL_MS}}],
    ['sync','123'],
  ]);
  assert.deepEqual(h.synced,['123']);
});

test('respects newer same-semester manual refresh and ignores other or stale syncs',async()=>{
  const manualAt=BASE+2*60*60*1000;
  const h=createHarness({
    data:{
      autoCatalogSync:{semesterId:'123',enabledAt:BASE},
      companionPairing:{token:'tok'},
      semesterSync:{semesterId:'123',state:'complete',finishedAt:manualAt},
    },
    now:BASE+INTERVAL_MS,
  });
  assert.equal(await h.autoSync.tick(),false);
  h.setNow(manualAt+INTERVAL_MS-1);
  assert.equal(await h.autoSync.tick(),false);
  h.setNow(manualAt+INTERVAL_MS);
  assert.equal(await h.autoSync.tick(),true);
  assert.deepEqual(h.synced,['123']);

  const otherSemester=createHarness({
    data:{
      autoCatalogSync:{semesterId:'123',enabledAt:BASE},
      companionPairing:{token:'tok'},
      semesterSync:{semesterId:'999',state:'complete',finishedAt:manualAt},
    },
    now:BASE+INTERVAL_MS,
  });
  assert.equal(await otherSemester.autoSync.tick(),true);
  assert.deepEqual(otherSemester.synced,['123']);

  const staleManual=createHarness({
    data:{
      autoCatalogSync:{semesterId:'123',enabledAt:BASE},
      companionPairing:{token:'tok'},
      semesterSync:{semesterId:'123',state:'complete',finishedAt:BASE-1000},
    },
    now:BASE+INTERVAL_MS-1,
  });
  assert.equal(await staleManual.autoSync.tick(),false);
  staleManual.setNow(BASE+INTERVAL_MS);
  assert.equal(await staleManual.autoSync.tick(),true);

  const malformed=createHarness({
    data:{
      autoCatalogSync:{semesterId:'123',enabledAt:BASE},
      companionPairing:{token:'tok'},
      semesterSync:{semesterId:'123',state:'complete',finishedAt:'bad'},
    },
    now:BASE+INTERVAL_MS,
  });
  assert.equal(await malformed.autoSync.tick(),false);
  assert.equal(malformed.writes.length,0);
  assert.deepEqual(malformed.synced,[]);
});

test('backs off after failed attempt across restarts and ignores stale prior attempt',async()=>{
  const attemptAt=BASE+INTERVAL_MS;
  const h=createHarness({
    data:{
      autoCatalogSync:{semesterId:'123',enabledAt:BASE},
      companionPairing:{token:'tok'},
      autoCatalogAttempt:BASE-60_000,
    },
    now:attemptAt,
    sync:async()=>{throw new Error('sensitive backend detail');},
  });
  assert.equal(await h.autoSync.tick(),false);
  assert.deepEqual(h.store.autoCatalogAttempt,{semesterId:'123',enabledAt:BASE,at:attemptAt});
  assert.deepEqual(h.synced,['123']);

  const restarted=createHarness({data:h.store,now:attemptAt+60_000});
  assert.equal(await restarted.autoSync.tick(),false);
  restarted.setNow(attemptAt+INTERVAL_MS-1);
  assert.equal(await restarted.autoSync.tick(),false);
  assert.deepEqual(restarted.synced,[]);

  restarted.setNow(attemptAt+INTERVAL_MS);
  assert.equal(await restarted.autoSync.tick(),true);
  assert.deepEqual(restarted.store.autoCatalogAttempt,{semesterId:'123',enabledAt:BASE,at:attemptAt+INTERVAL_MS});
  assert.deepEqual(restarted.synced,['123']);

  const writeFailed=createHarness({
    data:{autoCatalogSync:{semesterId:'123',enabledAt:BASE},companionPairing:{token:'tok'}},
    now:attemptAt,
    set:async()=>{throw new Error('storage error');},
  });
  assert.equal(await writeFailed.autoSync.tick(),false);
  assert.deepEqual(writeFailed.synced,[]);

  const readFailed=createHarness({
    data:{autoCatalogSync:{semesterId:'123',enabledAt:BASE},companionPairing:{token:'tok'}},
    now:attemptAt,
    get:async()=>{throw new Error('read error');},
  });
  assert.equal(await readFailed.autoSync.tick(),false);
  assert.deepEqual(readFailed.synced,[]);

  const sourceFailed=createHarness({
    data:{autoCatalogSync:{semesterId:'123',enabledAt:BASE},companionPairing:{token:'tok'}},
    now:attemptAt,
    getSource:async()=>{throw new Error('source error');},
  });
  assert.equal(await sourceFailed.autoSync.tick(),false);
  assert.deepEqual(sourceFailed.synced,[]);
});

test('prevents overlap, reentry, and rechecks busy after awaits',async()=>{
  const initiallyBusy=createHarness({
    data:{autoCatalogSync:{semesterId:'123',enabledAt:BASE},companionPairing:{token:'tok'}},
    busy:true,
    now:BASE+INTERVAL_MS,
  });
  assert.equal(await initiallyBusy.autoSync.tick(),false);
  assert.equal(initiallyBusy.reads.length,0);
  assert.equal(initiallyBusy.writes.length,0);
  assert.deepEqual(initiallyBusy.synced,[]);

  const pending=deferred();
  const concurrent=createHarness({
    data:{autoCatalogSync:{semesterId:'123',enabledAt:BASE},companionPairing:{token:'tok'}},
    now:BASE+INTERVAL_MS,
    sync:()=>pending.promise,
  });
  const first=concurrent.autoSync.tick();
  const second=await concurrent.autoSync.tick();
  assert.equal(second,false);
  pending.resolve();
  assert.equal(await first,true);
  assert.equal(concurrent.writes.length,1);
  assert.deepEqual(concurrent.synced,['123']);

  const busyAfterSource=createHarness({
    data:{autoCatalogSync:{semesterId:'123',enabledAt:BASE},companionPairing:{token:'tok'}},
    now:BASE+INTERVAL_MS,
    getSource:async()=>{busyAfterSource.setBusy(true);},
  });
  assert.equal(await busyAfterSource.autoSync.tick(),false);
  assert.equal(busyAfterSource.reads.length,0);
  assert.equal(busyAfterSource.writes.length,0);
  assert.deepEqual(busyAfterSource.synced,[]);

  const busyAfterRead=createHarness({
    data:{autoCatalogSync:{semesterId:'123',enabledAt:BASE},companionPairing:{token:'tok'}},
    now:BASE+INTERVAL_MS,
    get:async()=>{busyAfterRead.setBusy(true);},
  });
  assert.equal(await busyAfterRead.autoSync.tick(),false);
  assert.equal(busyAfterRead.writes.length,0);
  assert.deepEqual(busyAfterRead.synced,[]);

  const busyAfterWrite=createHarness({
    data:{autoCatalogSync:{semesterId:'123',enabledAt:BASE},companionPairing:{token:'tok'}},
    now:BASE+INTERVAL_MS,
    set:async()=>{busyAfterWrite.setBusy(true);},
  });
  assert.equal(await busyAfterWrite.autoSync.tick(),false);
  assert.equal(busyAfterWrite.writes.length,1);
  assert.deepEqual(busyAfterWrite.synced,[]);
});

test('H10: switching semester mid-persist prevents stale sync and never suppresses new term',async()=>{
  const h=createHarness({
    data:{autoCatalogSync:{semesterId:'1',enabledAt:BASE},companionPairing:{token:'tok'}},
    now:BASE+INTERVAL_MS,
    set:async()=>{
      h.store.autoCatalogSync={semesterId:'2',enabledAt:BASE+1000};
    },
  });
  assert.equal(await h.autoSync.tick(),false);
  assert.deepEqual(h.synced,[]);

  // Term 2 is due from its own enabledAt + 6h even though term 1 wrote an attempt earlier.
  h.setNow(BASE+1000+INTERVAL_MS);
  assert.equal(await h.autoSync.tick(),true);
  assert.deepEqual(h.synced,['2']);

  // Switching term 2 with an older enabledAt than term 1's attempt must not be suppressed.
  const h2=createHarness({
    data:{
      autoCatalogSync:{semesterId:'2',enabledAt:BASE},
      companionPairing:{token:'tok'},
      autoCatalogAttempt:{semesterId:'1',enabledAt:BASE,at:BASE+INTERVAL_MS+5000},
    },
    now:BASE+INTERVAL_MS,
  });
  assert.equal(await h2.autoSync.tick(),true);
  assert.deepEqual(h2.synced,['2']);
});

test('H10: disabling, rotating pairing, or finishing manual sync during awaits prevents stale dispatch',async()=>{
  const disabledDuringWrite=createHarness({
    data:{autoCatalogSync:{semesterId:'1',enabledAt:BASE},companionPairing:{token:'tok'}},
    now:BASE+INTERVAL_MS,
    set:async()=>{disabledDuringWrite.store.autoCatalogSync=null;},
  });
  assert.equal(await disabledDuringWrite.autoSync.tick(),false);
  assert.deepEqual(disabledDuringWrite.synced,[]);

  const tokenRotatedDuringWrite=createHarness({
    data:{autoCatalogSync:{semesterId:'1',enabledAt:BASE},companionPairing:{token:'tok-1'}},
    now:BASE+INTERVAL_MS,
    set:async()=>{tokenRotatedDuringWrite.store.companionPairing={token:'tok-2'};},
  });
  assert.equal(await tokenRotatedDuringWrite.autoSync.tick(),false);
  assert.deepEqual(tokenRotatedDuringWrite.synced,[]);

  const disconnectedDuringSource=createHarness({
    data:{autoCatalogSync:{semesterId:'1',enabledAt:BASE},companionPairing:{token:'tok'}},
    now:BASE+INTERVAL_MS,
    getSource:async()=>{disconnectedDuringSource.store.companionPairing=null;},
  });
  assert.equal(await disconnectedDuringSource.autoSync.tick(),false);
  assert.deepEqual(disconnectedDuringSource.synced,[]);

  const manualFinishedDuringWrite=createHarness({
    data:{autoCatalogSync:{semesterId:'1',enabledAt:BASE},companionPairing:{token:'tok'}},
    now:BASE+INTERVAL_MS,
    set:async()=>{manualFinishedDuringWrite.store.semesterSync={semesterId:'1',state:'complete',finishedAt:BASE+INTERVAL_MS};},
  });
  assert.equal(await manualFinishedDuringWrite.autoSync.tick(),false);
  assert.deepEqual(manualFinishedDuringWrite.synced,[]);

  const handedOver=createHarness({
    data:{
      autoCatalogSync:{semesterId:'1',enabledAt:BASE},
      companionPairing:{token:'tok'},
      syncSchedulerHandover:{version:1,owner:'companion'},
    },
    now:BASE+INTERVAL_MS,
  });
  assert.equal(await handedOver.autoSync.tick(),false);
  assert.equal(handedOver.writes.length,0);
  assert.deepEqual(handedOver.synced,[]);

  // Legacy numeric attempt suppresses only schedules without a generation.
  const legacyNoGen=createHarness({
    data:{
      autoCatalogSync:{semesterId:'1',enabledAt:BASE},
      companionPairing:{token:'tok'},
      autoCatalogAttempt:BASE+INTERVAL_MS,
    },
    now:BASE+INTERVAL_MS+1000,
  });
  assert.equal(await legacyNoGen.autoSync.tick(),false);
  assert.deepEqual(legacyNoGen.synced,[]);

  const legacyWithGen=createHarness({
    data:{
      autoCatalogSync:{semesterId:'1',enabledAt:BASE,generation:1},
      companionPairing:{token:'tok'},
      autoCatalogAttempt:BASE+INTERVAL_MS,
    },
    now:BASE+INTERVAL_MS,
  });
  assert.equal(await legacyWithGen.autoSync.tick(),true);
  assert.deepEqual(legacyWithGen.synced,['1']);

  // Switching activeSource from NYU to demo in the final snapshot (single storage.get)
  // prevents dispatch without introducing a trailing async getSource() window.
  let getCount=0;
  const switchedStore={activeSource:'nyu',autoCatalogSync:{semesterId:'1',enabledAt:BASE},companionPairing:{token:'tok'}};
  const switchedSynced=[];
  const switchedDuringFinalRead=createAutoSync({
    storage:{
      get:async(keys)=>{
        if(++getCount===3) switchedStore.activeSource='demo';
        return Object.fromEntries(keys.map(k=>[k,switchedStore[k]]));
      },
      set:async(values)=>Object.assign(switchedStore,values),
    },
    busy:()=>false,
    sync:async(id)=>{switchedSynced.push(id);},
    now:()=>BASE+INTERVAL_MS,
  });
  assert.equal(await switchedDuringFinalRead.tick(),false);
  assert.deepEqual(switchedSynced,[]);
});
