import {createHash,randomUUID} from 'node:crypto';
import {COMPANION_VERSION} from './version.js';

const DEFAULT_ENDPOINT='https://brightspace-context-analytics.brightspace-catalog-prototype.workers.dev/v1/daily';
const STORE='analytics.json';
const STORE_VERSION=2;
const MAX_COUNT=100000;
const MAX_DAYS=14;
const MAX_ATTEMPTS=5;
const RETRY_DELAYS=[5*60_000,30*60_000,2*60*60_000,12*60*60_000];
const UUID_V4=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const VERSION=/^\d+\.\d+\.\d+(?:\.\d+)?$/;
const fields={retrieval:'retrievals',failure:'failures',cacheHit:'cacheHits',sync:'syncs',visualRead:'visualReads'};
const empty=()=>({version:STORE_VERSION,enabled:false,endpointHash:null,installationId:null,days:{}});
const vaultStates=new WeakMap();
function sharedVault(vault) {
  let shared=vaultStates.get(vault);
  if(!shared) {
    shared={queue:Promise.resolve(),epoch:0,activeController:null,revoked:false};
    vaultStates.set(vault,shared);
  }
  return shared;
}

function configuredEndpoint(value) {
  if(typeof value!=='string' || !value.trim()) return null;
  try {
    const url=new URL(value);
    if(url.protocol!=='https:' || !url.hostname || url.username || url.password || url.hash) return null;
    return url.href;
  } catch {return null;}
}
function validDay(day) {
  if(typeof day!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const parsed=new Date(`${day}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0,10)===day;
}
function validState(value,endpointHash) {
  if(!value || value.version!==STORE_VERSION || value.enabled!==true || value.endpointHash!==endpointHash ||
    !UUID_V4.test(value.installationId || '') || !value.days || typeof value.days!=='object' || Array.isArray(value.days)) return false;
  const days=Object.entries(value.days);
  if(days.length>MAX_DAYS) return false;
  return days.every(([day,item])=>validDay(day) && item && typeof item==='object' &&
    ['retrievals','failures','cacheHits','syncs','visualReads'].every(key=>Number.isInteger(item[key]) && item[key]>=0 && item[key]<=MAX_COUNT) &&
    item.cacheHits<=item.retrievals && Number.isInteger(item.attempts) && item.attempts>=0 && item.attempts<=MAX_ATTEMPTS &&
    Number.isFinite(item.nextAttemptAt) && item.nextAttemptAt>=0 && VERSION.test(item.version || '') && ['win32','darwin'].includes(item.platform));
}
const isRevoked=value=>!!value && typeof value==='object' && !Array.isArray(value) &&
  value.version===STORE_VERSION && value.enabled===false && value.endpointHash===null &&
  value.installationId===null && !!value.days && typeof value.days==='object' && !Array.isArray(value.days) &&
  Object.keys(value.days).length===0;
const newDay=(version,platform)=>({retrievals:0,failures:0,cacheHits:0,syncs:0,visualReads:0,attempts:0,nextAttemptAt:0,version,platform});
const validTime=value=>Number.isFinite(value) && value>=0;

export async function openAnalytics({vault,onInvitation,endpoint=process.env.BRIGHTSPACE_ANALYTICS_URL ?? DEFAULT_ENDPOINT,version=COMPANION_VERSION,platform=process.platform,now=Date.now,fetcher=globalThis.fetch,intervalMs=6*60*60_000}={}) {
  if(!vault || typeof vault.read!=='function' || typeof vault.writeJson!=='function' || typeof vault.remove!=='function') throw new Error('Encrypted analytics storage is required.');
  if(typeof now!=='function' || typeof fetcher!=='function') throw new Error('Analytics clock and transport are required.');
  const target=configuredEndpoint(endpoint);
  const configured=!!target && ['win32','darwin'].includes(platform) && VERSION.test(version);
  const endpointHash=configured?createHash('sha256').update(target).digest('hex'):null;
  let state=empty(),storageAvailable=true,readFailed=false,cleanupPending=false,queue=Promise.resolve(),closed=false,activeController=null,optOutRequested=false;
  const shared=sharedVault(vault);
  const persist=()=>vault.writeJson(STORE,state);
  const removeStored=async()=>{
    try {await vault.remove(STORE);cleanupPending=false;return true;}
    catch {return false;}
  };
  const discardStored=async()=>{
    if(await removeStored()) return;
    // If deletion fails, overwrite the stored record with an empty revoked
    // marker so stale counts and installationId cannot resume after restart.
    try {await vault.writeJson(STORE,empty());cleanupPending=true;}
    catch {storageAvailable=false;}
  };
  const serial=fn=>{
    const task=shared.queue.then(fn);
    const tail=task.then(()=>{},()=>{});
    shared.queue=tail;
    queue=tail;
    return task;
  };
  await serial(async()=>{
    if(configured) {
      let raw;
      try {
        raw=await vault.read(STORE);
      } catch(error) {
        if(error.code!=='ENOENT') {storageAvailable=false;readFailed=true;}
      }
      if(raw!==undefined) {
        try {
          const saved=JSON.parse(raw.toString('utf8'));
          if(validState(saved,endpointHash) && !shared.revoked) state=saved;
          else if(isRevoked(saved)) {
            cleanupPending=true;
            await removeStored();
          } else await discardStored();
        } catch(error) {
          if(error instanceof SyntaxError) await discardStored();
          else {storageAvailable=false;readFailed=true;}
        }
      }
    } else {
      // Configuration is required for both collection and sending. Remove stale
      // local aggregates so later configuration requires fresh consent.
      await discardStored();
    }
  });
  const enabled=()=>configured && storageAvailable && state.enabled && !closed && !optOutRequested && !shared.revoked;
  const syncState=async(keepOptOut=true)=>{
    let raw;
    try {raw=await vault.read(STORE);}
    catch(error) {
      if(error.code==='ENOENT') {
        state=empty();
        if(keepOptOut) optOutRequested=true;
        return false;
      }
      storageAvailable=false;readFailed=true;state=empty();return false;
    }
    try {
      const saved=JSON.parse(raw.toString('utf8'));
      if(!validState(saved,endpointHash) || (keepOptOut && state.installationId && saved.installationId!==state.installationId)) {
        state=empty();
        if(keepOptOut) optOutRequested=true;
        return false;
      }
      state=saved;
      return true;
    } catch {
      storageAvailable=false;readFailed=true;state=empty();return false;
    }
  };
  const dayForNow=()=>{
    const time=now();
    if(!validTime(time)) throw new Error('Analytics clock returned an invalid time.');
    return new Date(time).toISOString().slice(0,10);
  };
  const trimDays=()=>{
    const dates=Object.keys(state.days).sort();
    while(dates.length>MAX_DAYS) delete state.days[dates.shift()];
  };
  const status=()=>cleanupPending
    ?{enabled:enabled(),configured:configured && storageAvailable,cleanupPending:true}
    :{enabled:enabled(),configured:configured && storageAvailable};
  // A local preference only. Never store an event, timestamp or identifier before consent.
  const preference='usage-invitation.json';
  let answered=state.enabled;
  if(onInvitation && !answered) {
    try {await vault.read(preference);answered=true;}
    catch(error) {answered=error.code!=='ENOENT';}
  }
  const invite=()=>{
    if(!onInvitation || answered || !configured || !storageAvailable || closed) return;
    answered=true;
    return serial(async()=>{
      await vault.writeJson(preference,{shown:true});
      if(!closed && !state.enabled && !optOutRequested) onInvitation();
    }).catch(()=>{});
  };
  const setEnabled=value=>{
    const opEpoch=shared.epoch;
    if(value===false) {
      optOutRequested=true;
      shared.revoked=true;
      shared.epoch++;
      activeController?.abort();
      shared.activeController?.abort();
    }
    return serial(async()=>{
      if(typeof value!=='boolean') throw new Error('Usage reporting setting must be a boolean.');
      if(value && (!configured || !storageAvailable)) throw new Error('Usage reports require an available encrypted store and a configured HTTPS endpoint on Windows or macOS.');
      if(onInvitation) {
        answered=true;
        await vault.writeJson(preference,{shown:true}).catch(()=>{});
      }
      if(!value) {
        state=empty();
        if(readFailed) throw new Error('Encrypted analytics storage is unreadable; revocation could not be persisted.');
        let revoked=false,firstError=null,removeError=null;
        try {await vault.writeJson(STORE,empty());revoked=true;} catch(error) {firstError=error;}
        try {await vault.remove(STORE);cleanupPending=false;revoked=true;} catch(error) {removeError=error;}
        if(!revoked) {storageAvailable=false;throw removeError ?? firstError;}
        if(removeError) cleanupPending=true;
        return status();
      }
      if(opEpoch!==shared.epoch) return status();
      const synced=shared.revoked?false:await syncState(false);
      if(readFailed) throw new Error('Encrypted analytics storage is unreadable.');
      if(opEpoch!==shared.epoch) return status();
      if(!synced) {
        state={version:STORE_VERSION,enabled:true,endpointHash,installationId:randomUUID().toLowerCase(),days:{}};
        try {await persist();cleanupPending=false;} catch(error) {state=empty();storageAvailable=false;throw error;}
      }
      if(opEpoch===shared.epoch) {
        optOutRequested=false;
        shared.revoked=false;
      }
      return status();
    });
  };
  const record=kind=>{
    const field=fields[kind];
    if(!field) return Promise.resolve(false);
    const opEpoch=shared.epoch;
    return serial(async()=>{
      if(!enabled() || opEpoch!==shared.epoch) return false;
      if(!await syncState() || opEpoch!==shared.epoch || !enabled()) return false;
      let day;
      try {day=dayForNow();} catch {return false;}
      state.days[day]??=newDay(version,platform);
      const counts=state.days[day];
      if(kind==='cacheHit') {
        if(counts.cacheHits>=counts.retrievals) return false;
        counts.cacheHits=Math.min(MAX_COUNT,counts.cacheHits+1);
      } else counts[field]=Math.min(MAX_COUNT,counts[field]+1);
      trimDays();
      try {await persist();return true;} catch {storageAvailable=false;state=empty();return false;}
    }).catch(()=>false);
  };
  const flush=()=>{
    const sendEpoch=shared.epoch;
    return serial(async()=>{
      if(!enabled() || sendEpoch!==shared.epoch) return {sent:false,reason:'disabled'};
      if(!await syncState() || sendEpoch!==shared.epoch || !enabled()) return {sent:false,reason:'disabled'};
      let today,time;
      try {time=now();today=dayForNow();} catch {return {sent:false,reason:'clock-error'};}
      const day=Object.keys(state.days).filter(value=>value<today).sort()[0];
      if(!day) return {sent:false,reason:'no-completed-day'};
      const counts=state.days[day];
      if(counts.nextAttemptAt>time) return {sent:false,reason:'retry-later'};
      if(counts.attempts>=MAX_ATTEMPTS) {
        delete state.days[day];
        try {await persist();} catch {storageAvailable=false;state=empty();}
        return {sent:false,reason:'retry-limit'};
      }
      const attempt=counts.attempts+1;
      counts.attempts=attempt;
      counts.nextAttemptAt=time+(RETRY_DELAYS[Math.min(attempt-1,RETRY_DELAYS.length-1)] || 24*60*60_000);
      try {await persist();} catch {storageAvailable=false;state=empty();return {sent:false,reason:'storage-error'};}
      if(sendEpoch!==shared.epoch || !enabled()) return {sent:false,reason:'disabled'};
      const payload={schema:1,installationId:state.installationId,day,version:counts.version,platform:counts.platform,retrievals:counts.retrievals,
        failures:counts.failures,cacheHits:counts.cacheHits,syncs:counts.syncs,visualReads:counts.visualReads};
      const controller=new AbortController();activeController=controller;shared.activeController=controller;
      try {
        const response=await fetcher(target,{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify(payload),redirect:'error',
          signal:AbortSignal.any([controller.signal,AbortSignal.timeout(5000)])});
        if(controller.signal.aborted || sendEpoch!==shared.epoch || !enabled()) return {sent:false,reason:'disabled'};
        if(!response?.ok) return {sent:false,reason:'server-error'};
        if(!await syncState() || sendEpoch!==shared.epoch || !enabled()) return {sent:false,reason:'disabled'};
        delete state.days[day];
        try {await persist();} catch {storageAvailable=false;state=empty();return {sent:false,reason:'storage-error'};}
        return {sent:true,day};
      } catch {
        return {sent:false,reason:controller.signal.aborted || sendEpoch!==shared.epoch?'disabled':'network-error'};
      } finally {
        if(activeController===controller) activeController=null;
        if(shared.activeController===controller) shared.activeController=null;
      }
    }).catch(()=>({sent:false,reason:'storage-error'}));
  };
  const timer=configured?setInterval(()=>{void flush();},Math.max(60_000,intervalMs)):null;
  timer?.unref?.();
  const close=async()=>{
    closed=true;optOutRequested=true;
    if(timer) clearInterval(timer);
    activeController?.abort();
    await queue.catch(()=>{});
  };
  const api={status,invite,setEnabled,record,flush,close};
  if(configured) void flush();
  return api;
}
