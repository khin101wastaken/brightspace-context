import test from 'node:test';
import assert from 'node:assert/strict';
import {UPDATE_CHECK_INTERVAL_MS,startBackgroundUpdates} from '../companion/background-updates.js';

const LINE_PATTERN=/^Desktop update: (?:none|[0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}(?:\.[0-9]{1,9})?)$/;
const KEYS=['availableVersion','currentVersion','lastAttemptAt','platform'];

async function flush() {
  for(let i=0;i<24;i++) await Promise.resolve();
}

function createDeferred() {
  let resolve;
  let reject;
  const promise=new Promise((res,rej)=>{resolve=res;reject=rej;});
  return {promise,resolve,reject};
}

function createHarness({
  now=1_000_000,
  initial=null,
  readError=null,
  writeError=null,
  platform='win32',
  arch='x64',
  currentVersion='0.10.1.6',
  check,
}={}) {
  let time=now;
  let data=initial===null?null:structuredClone(initial);
  let nextTimerId=1;
  const events=[];
  const writes=[];
  const checks=[];
  const emitted=[];
  const scheduled=[];
  const cleared=[];
  const storage={
    async read() {
      if(readError) throw readError;
      return data===null?null:structuredClone(data);
    },
    async write(next) {
      events.push(`write:${next.lastAttemptAt}`);
      if(writeError) throw writeError;
      data=structuredClone(next);
      writes.push(structuredClone(next));
    },
  };
  const timers={
    setTimeout(fn,ms) {
      const entry={id:nextTimerId++,fn,ms,unreffed:false,cleared:false};
      entry.unref=()=>{entry.unreffed=true;};
      scheduled.push(entry);
      return entry;
    },
    clearTimeout(entry) {
      entry.cleared=true;
      cleared.push(entry.id);
    },
  };
  const runCheck=async args=>{
    events.push('check');
    checks.push(args);
    return check(args);
  };
  const emit=line=>{
    assert.match(line,LINE_PATTERN);
    emitted.push(line);
  };
  const start=overrides=>startBackgroundUpdates({
    clock:()=>time,
    storage,
    check:runCheck,
    timers,
    emit,
    platform,
    arch,
    currentVersion,
    ...overrides,
  });
  return {
    get time() {return time;},
    set time(value) {time=value;},
    get data() {return data;},
    events,
    writes,
    checks,
    emitted,
    scheduled,
    cleared,
    start,
  };
}

test('emits valid cached update, updates on strictly newer 4-part version, and persists minimal JSON',async()=>{
  const h=createHarness({
    initial:{lastAttemptAt:0,availableVersion:'0.10.1.9',platform:'windows-x64',currentVersion:'0.10.1.6',extra:'ignored'},
    check:async()=>({status:'update_available',platform:'windows-x64',latestVersion:'0.10.1.10',updateAvailable:true}),
  });
  h.time=UPDATE_CHECK_INTERVAL_MS;
  const stop=h.start();
  await flush();

  assert.deepEqual(h.emitted,['Desktop update: 0.10.1.9','Desktop update: 0.10.1.10']);
  assert.deepEqual(Object.keys(h.data).sort(),KEYS);
  assert.deepEqual(h.data,{
    lastAttemptAt:UPDATE_CHECK_INTERVAL_MS,
    availableVersion:'0.10.1.10',
    platform:'windows-x64',
    currentVersion:'0.10.1.6',
  });
  stop();
});

test('accepts newer 4-part version, rejects invalid/non-newer/mismatched responses, and checks protocol',async()=>{
  const h=createHarness({
    initial:null,
    check:async()=>({status:'update_available',platform:'windows-x64',latestVersion:'0.10.1.10',updateAvailable:true}),
  });
  const stop=h.start();
  await flush();

  assert.deepEqual(h.emitted,['Desktop update: none','Desktop update: 0.10.1.10']);
  assert.deepEqual(h.events,['write:1000000','check','write:1000000']);
  assert.deepEqual(Object.keys(h.data).sort(),KEYS);
  assert.deepEqual(h.data,{
    lastAttemptAt:1_000_000,
    availableVersion:'0.10.1.10',
    platform:'windows-x64',
    currentVersion:'0.10.1.6',
  });
  assert.deepEqual(h.checks,[{platform:'win32',arch:'x64',currentVersion:'0.10.1.6'}]);
  assert.equal(h.scheduled.at(-1).unreffed,true);
  assert.equal(h.scheduled.at(-1).ms,UPDATE_CHECK_INTERVAL_MS);
  stop();

  for(const bad of [
    {status:'update_available',platform:'windows-x64',latestVersion:'0.10.2\nInjected',updateAvailable:true},
    {status:'update_available',platform:'windows-x64',latestVersion:'0.10.1234567890',updateAvailable:true},
    {status:'update_available',platform:'windows-x64',latestVersion:'0.10',updateAvailable:true},
    {status:'update_available',platform:'windows-x64',latestVersion:'0.10.1.2.3',updateAvailable:true},
    {status:'update_available',platform:'windows-x64',latestVersion:'v0.10.2',updateAvailable:true},
    {status:'update_available',platform:'windows-x64',latestVersion:'0.10.1.6',updateAvailable:true},
    {status:'update_available',platform:'windows-x64',latestVersion:'0.10.2',updateAvailable:false},
    {status:'update_available',platform:'macos-arm64',latestVersion:'0.10.2',updateAvailable:true},
  ]) {
    const b=createHarness({
      initial:{lastAttemptAt:0,availableVersion:'0.10.2',platform:'windows-x64',currentVersion:'0.10.1.6'},
      check:async()=>bad,
    });
    b.time=UPDATE_CHECK_INTERVAL_MS;
    const stopBad=b.start();
    await flush();
    assert.deepEqual(b.emitted,['Desktop update: 0.10.2']);
    assert.equal(b.data.availableVersion,'0.10.2');
    stopBad();
  }
});

test('enforces 24h throttle across restarts including timestamp 0 and heals future clocks',async()=>{
  const h=createHarness({
    now:0,
    initial:{lastAttemptAt:0,availableVersion:'0.10.2',platform:'windows-x64',currentVersion:'0.10.1.6'},
    check:async()=>({status:'update_available',platform:'windows-x64',latestVersion:'0.10.2',updateAvailable:true}),
  });
  h.time=UPDATE_CHECK_INTERVAL_MS-1;
  const stop1=h.start();
  await flush();

  assert.deepEqual(h.emitted,['Desktop update: 0.10.2']);
  assert.equal(h.checks.length,0);
  assert.equal(h.scheduled.length,1);
  assert.equal(h.scheduled[0].ms,1);
  assert.equal(h.scheduled[0].unreffed,true);
  stop1();

  h.time=UPDATE_CHECK_INTERVAL_MS;
  const stop2=h.start();
  await flush();
  assert.equal(h.checks.length,1);
  assert.equal(h.data.lastAttemptAt,UPDATE_CHECK_INTERVAL_MS);
  assert.deepEqual(h.emitted,['Desktop update: 0.10.2','Desktop update: 0.10.2']);
  stop2();

  const future=createHarness({
    now:1_000_000,
    initial:{lastAttemptAt:1_000_000+10*UPDATE_CHECK_INTERVAL_MS,availableVersion:'0.10.2',platform:'windows-x64',currentVersion:'0.10.1.6'},
    check:async()=>({status:'error'}),
  });
  const stop3=future.start();
  await flush();
  assert.deepEqual(future.events,['write:1000000','check']);
  assert.equal(future.data.lastAttemptAt,1_000_000);
  assert.equal(future.data.availableVersion,'0.10.2');
  assert.equal(future.scheduled.at(-1).ms,UPDATE_CHECK_INTERVAL_MS);
  assert.equal(future.scheduled.at(-1).unreffed,true);
  stop3();
});

test('emits none for stale, mismatched, invalid, or unsupported cached state',async()=>{
  const cases=[
    {initial:{lastAttemptAt:1_000_000,availableVersion:'0.10.1.0',platform:'windows-x64',currentVersion:'0.10.1'},currentVersion:'0.10.1'},
    {initial:{lastAttemptAt:1_000_000,availableVersion:'0.10.1.5',platform:'windows-x64',currentVersion:'0.10.1.6'}},
    {initial:{lastAttemptAt:1_000_000,availableVersion:'0.10.2',platform:'macos-arm64',currentVersion:'0.10.1.6'}},
    {initial:{lastAttemptAt:1_000_000,availableVersion:'0.10.2',platform:'windows-x64',currentVersion:'0.10.1.5'}},
    {initial:{lastAttemptAt:1_000_000,availableVersion:'0.10.2\nbad',platform:'windows-x64',currentVersion:'0.10.1.6'}},
    {initial:{lastAttemptAt:1_000_000,availableVersion:'0.10.2',platform:null,currentVersion:'0.10.1.6'},platform:'linux',arch:'x64'},
  ];
  for(const scenario of cases) {
    const h=createHarness({
      ...scenario,
      check:async()=>({status:'error'}),
    });
    const stop=h.start();
    await flush();
    assert.deepEqual(h.emitted,['Desktop update: none']);
    assert.equal(h.checks.length,0);
    stop();
  }
});

test('keeps valid cache on transient errors and clears on up_to_date, ahead, and unsupported',async()=>{
  for(const outcome of [
    ()=>({status:'timeout'}),
    ()=>({status:'error'}),
    ()=>({status:'oversized'}),
    ()=>({status:'malformed'}),
    ()=>{throw new Error('boom');},
  ]) {
    const h=createHarness({
      initial:{lastAttemptAt:0,availableVersion:'0.10.2',platform:'windows-x64',currentVersion:'0.10.1.6'},
      check:async()=>outcome(),
    });
    h.time=UPDATE_CHECK_INTERVAL_MS;
    const stop=h.start();
    await flush();
    assert.deepEqual(h.emitted,['Desktop update: 0.10.2']);
    assert.equal(h.data.availableVersion,'0.10.2');
    assert.equal(h.data.lastAttemptAt,UPDATE_CHECK_INTERVAL_MS);
    stop();
  }

  for(const status of ['up_to_date','ahead','unsupported']) {
    const h=createHarness({
      initial:{lastAttemptAt:0,availableVersion:'0.10.2',platform:'windows-x64',currentVersion:'0.10.1.6'},
      check:async()=>({status,platform:'windows-x64'}),
    });
    h.time=UPDATE_CHECK_INTERVAL_MS;
    const stop=h.start();
    await flush();
    assert.deepEqual(h.emitted,['Desktop update: 0.10.2','Desktop update: none']);
    assert.equal(h.data.availableVersion,null);
    stop();
  }
});

test('fails silently on storage read/write failures and skips check if lastAttemptAt cannot be saved',async()=>{
  const readFail=createHarness({
    readError:new Error('read failed'),
    check:async()=>({status:'update_available',platform:'windows-x64',latestVersion:'0.10.2',updateAvailable:true}),
  });
  const stop1=readFail.start();
  await flush();
  assert.deepEqual(readFail.emitted,['Desktop update: none','Desktop update: 0.10.2']);
  assert.equal(readFail.checks.length,1);
  stop1();

  const writeFail=createHarness({
    writeError:new Error('disk full'),
    check:async()=>({status:'update_available',platform:'windows-x64',latestVersion:'0.10.2',updateAvailable:true}),
  });
  const stop2=writeFail.start();
  await flush();
  assert.deepEqual(writeFail.emitted,['Desktop update: none']);
  assert.equal(writeFail.checks.length,0);
  assert.equal(writeFail.scheduled.at(-1).ms,UPDATE_CHECK_INTERVAL_MS);
  assert.equal(writeFail.scheduled.at(-1).unreffed,true);
  stop2();
});

test('prevents overlapping checks and cleans up timers and in-flight work on stop',async()=>{
  const deferred=createDeferred();
  const h=createHarness({
    now:100_000_000,
    initial:{lastAttemptAt:100_000_000-UPDATE_CHECK_INTERVAL_MS+500,availableVersion:null,platform:'windows-x64',currentVersion:'0.10.1.6'},
    check:()=>deferred.promise,
  });
  const stop=h.start();
  await flush();
  assert.equal(h.checks.length,0);
  const firstTimer=h.scheduled[0];
  assert.equal(firstTimer.ms,500);
  assert.equal(firstTimer.unreffed,true);

  h.time+=500;
  firstTimer.fn();
  await flush();
  assert.equal(h.checks.length,1);

  firstTimer.fn();
  await flush();
  assert.equal(h.checks.length,1);
  assert.equal(h.scheduled.length,1);

  deferred.resolve({status:'error'});
  await flush();
  assert.equal(h.scheduled.length,2);
  const secondTimer=h.scheduled[1];
  assert.equal(secondTimer.ms,UPDATE_CHECK_INTERVAL_MS);
  assert.equal(secondTimer.unreffed,true);

  stop();
  stop();
  assert.equal(secondTimer.cleared,true);
  assert.equal(h.cleared.filter(id=>id===secondTimer.id).length,1);
  h.time+=UPDATE_CHECK_INTERVAL_MS;
  secondTimer.fn();
  await flush();
  assert.equal(h.checks.length,1);

  const inFlight=createDeferred();
  const s=createHarness({check:()=>inFlight.promise});
  const stopInFlight=s.start();
  await flush();
  assert.equal(s.checks.length,1);
  stopInFlight();
  inFlight.resolve({status:'update_available',platform:'windows-x64',latestVersion:'0.10.2',updateAvailable:true});
  await flush();
  assert.deepEqual(s.emitted,['Desktop update: none']);
  assert.equal(s.writes.length,1);
  assert.equal(s.scheduled.length,0);
});
