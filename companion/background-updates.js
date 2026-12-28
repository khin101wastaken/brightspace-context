import path from 'node:path';
import {mkdir,open,rename,unlink,writeFile} from 'node:fs/promises';
import {checkUpdate} from './update-check.js';
import {COMPANION_VERSION} from './version.js';

export const UPDATE_CHECK_INTERVAL_MS=24*60*60*1000;

const STATE_FILE='update-check.json';
const MAX_STATE_BYTES=4096;
const VERSION_PATTERN=/^([0-9]{1,9})\.([0-9]{1,9})\.([0-9]{1,9})(?:\.([0-9]{1,9}))?$/;
const CLEAR_STATUSES=new Set(['up_to_date','ahead','unsupported']);
const defaultTimers={
  setTimeout:(fn,ms)=>setTimeout(fn,ms),
  clearTimeout:id=>clearTimeout(id),
};
let tmpSeq=0;

function resolvePlatform(platform,arch) {
  if(platform==='win32' && arch==='x64') return 'windows-x64';
  if(platform==='darwin' && arch==='arm64') return 'macos-arm64';
  return null;
}

function parseVersion(value) {
  if(typeof value!=='string') return null;
  const match=VERSION_PATTERN.exec(value);
  if(!match) return null;
  return [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    match[4]===undefined?0:Number(match[4]),
  ];
}

function compareVersions(a,b) {
  for(let i=0;i<4;i++) {
    if(a[i]!==b[i]) return a[i]<b[i]?-1:1;
  }
  return 0;
}

function isNewerVersion(candidate,currentParts) {
  if(!currentParts) return false;
  const parts=parseVersion(candidate);
  return parts!==null && compareVersions(parts,currentParts)>0;
}

function isValidTimestamp(value) {
  return typeof value==='number' && Number.isFinite(value) && value>=0;
}

function normalizeState(raw) {
  if(!raw || typeof raw!=='object' || Array.isArray(raw)) {
    return {lastAttemptAt:null,availableVersion:null,platform:null,currentVersion:null};
  }
  return {
    lastAttemptAt:isValidTimestamp(raw.lastAttemptAt)?raw.lastAttemptAt:null,
    availableVersion:parseVersion(raw.availableVersion)?raw.availableVersion:null,
    platform:raw.platform==='windows-x64' || raw.platform==='macos-arm64'?raw.platform:null,
    currentVersion:parseVersion(raw.currentVersion)?raw.currentVersion:null,
  };
}

function validCachedVersion(state,platformId,currentVersion,currentParts) {
  if(!platformId || !currentParts) return null;
  if(state.platform!==platformId || state.currentVersion!==currentVersion) return null;
  return isNewerVersion(state.availableVersion,currentParts)?state.availableVersion:null;
}

function getDelayMs(lastAttemptAt,now) {
  if(lastAttemptAt===null || lastAttemptAt>now) return 0;
  const elapsed=now-lastAttemptAt;
  return elapsed>=UPDATE_CHECK_INTERVAL_MS?0:UPDATE_CHECK_INTERVAL_MS-elapsed;
}

function createFileStorage(directory) {
  if(typeof directory!=='string' || !directory) {
    return {read:async()=>null,write:async()=>{}};
  }
  const filePath=path.join(directory,STATE_FILE);
  return {
    async read() {
      const handle=await open(filePath,'r');
      try {
        const buffer=Buffer.allocUnsafe(MAX_STATE_BYTES+1);
        let offset=0;
        while(offset<buffer.length) {
          const {bytesRead}=await handle.read(buffer,offset,buffer.length-offset,offset);
          if(bytesRead===0) break;
          offset+=bytesRead;
        }
        if(offset>MAX_STATE_BYTES) return null;
        return JSON.parse(buffer.subarray(0,offset).toString('utf8'));
      } finally {
        await handle.close();
      }
    },
    async write(data) {
      const temp=`${filePath}.${process.pid}.${++tmpSeq}.tmp`;
      try {
        await mkdir(directory,{recursive:true});
        await writeFile(temp,JSON.stringify(data),{encoding:'utf8',mode:0o600});
        await rename(temp,filePath);
      } catch(error) {
        try {await unlink(temp);} catch {}
        throw error;
      }
    },
  };
}

export function startBackgroundUpdates({
  directory,
  clock=()=>Date.now(),
  storage,
  check=checkUpdate,
  timers=defaultTimers,
  emit=line=>console.log(line),
  platform=process.platform,
  arch=process.arch,
  currentVersion=COMPANION_VERSION,
}={}) {
  const store=storage || createFileStorage(directory);
  const platformId=resolvePlatform(platform,arch);
  const currentParts=parseVersion(currentVersion);
  const safeCurrentVersion=currentParts?currentVersion:null;

  let state=normalizeState(null);
  let lastEmitted;
  let timer=null;
  let inFlight=false;
  let stopped=false;

  const readNow=()=>{
    try {
      const value=clock();
      return isValidTimestamp(value)?value:null;
    } catch {
      return null;
    }
  };

  const emitVersion=version=>{
    if(stopped || version===lastEmitted) return;
    lastEmitted=version;
    try {emit(`Desktop update: ${version || 'none'}`);} catch {}
  };

  const clearTimer=()=>{
    if(timer===null || timer===undefined) return;
    const current=timer;
    timer=null;
    try {timers.clearTimeout(current);} catch {}
  };

  const scheduleAfter=delayMs=>{
    if(stopped || inFlight) return;
    clearTimer();
    const safeDelay=Math.max(0,Math.min(UPDATE_CHECK_INTERVAL_MS,Math.ceil(delayMs)));
    try {
      timer=timers.setTimeout(()=>{
        timer=null;
        void maybeCheck();
      },safeDelay);
      timer?.unref?.();
    } catch {
      timer=null;
    }
  };

  const scheduleNext=()=>{
    if(stopped || inFlight) return;
    const now=readNow();
    if(now===null) return;
    scheduleAfter(getDelayMs(state.lastAttemptAt,now));
  };

  const persistState=async nextState=>{
    try {await store.write({...nextState});return true;} catch {return false;}
  };

  const maybeCheck=async()=>{
    if(stopped || inFlight) return;
    const now=readNow();
    if(now===null) return;
    const delay=getDelayMs(state.lastAttemptAt,now);
    if(delay>0) {scheduleAfter(delay);return;}

    inFlight=true;
    clearTimer();
    try {
      const cached=validCachedVersion(state,platformId,safeCurrentVersion,currentParts);
      state={
        lastAttemptAt:now,
        availableVersion:cached,
        platform:platformId,
        currentVersion:safeCurrentVersion,
      };
      if(!await persistState(state) || stopped) return;

      let result;
      try {
        result=await check({platform,arch,currentVersion});
      } catch {
        return;
      }
      if(stopped || !result || typeof result!=='object') return;

      if(result.status==='update_available') {
        const nextVersion=result.latestVersion;
        if(platformId!==null
          && result.platform===platformId
          && result.updateAvailable===true
          && isNewerVersion(nextVersion,currentParts)) {
          if(state.availableVersion!==nextVersion) {
            state={
              lastAttemptAt:now,
              availableVersion:nextVersion,
              platform:platformId,
              currentVersion:safeCurrentVersion,
            };
            await persistState(state);
          }
          emitVersion(nextVersion);
        }
        return;
      }

      if(CLEAR_STATUSES.has(result.status) && result.platform===platformId) {
        if(state.availableVersion!==null) {
          state={
            lastAttemptAt:now,
            availableVersion:null,
            platform:platformId,
            currentVersion:safeCurrentVersion,
          };
          await persistState(state);
        }
        emitVersion(null);
      }
    } finally {
      inFlight=false;
      if(!stopped) scheduleNext();
    }
  };

  const init=async()=>{
    try {state=normalizeState(await store.read());} catch {state=normalizeState(null);}
    if(stopped) return;
    emitVersion(validCachedVersion(state,platformId,safeCurrentVersion,currentParts));
    await maybeCheck();
  };

  void init();

  return function stop() {
    stopped=true;
    clearTimer();
  };
}
