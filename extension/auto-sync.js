const AUTO_SYNC_INTERVAL_MS=6*60*60*1000;
const STORAGE_KEYS=['activeSource','autoCatalogSync','companionPairing','semesterSync','autoCatalogAttempt','syncSchedulerHandover'];
const isPlainObject=value=>Boolean(value) && typeof value==='object' && !Array.isArray(value);
const isFiniteNumber=value=>typeof value==='number' && Number.isFinite(value);
const isSemesterId=value=>typeof value==='string' && /^\d{1,64}$/.test(value);
const isValidGeneration=value=>value===undefined || (Number.isSafeInteger(value) && value>=0);

function parseSelection(data) {
  if(!isPlainObject(data)) return null;
  if(data.activeSource!=null && data.activeSource!=='nyu') return null;
  const {autoCatalogSync,companionPairing,semesterSync,autoCatalogAttempt,syncSchedulerHandover}=data;
  if(syncSchedulerHandover!=null) {
    if(!isPlainObject(syncSchedulerHandover) || syncSchedulerHandover.version!==1) return null;
    if(syncSchedulerHandover.owner==='companion') return null;
    if(syncSchedulerHandover.owner!=='chrome') return null;
  }
  if(!isPlainObject(autoCatalogSync)) return null;
  const {semesterId,enabledAt,generation}=autoCatalogSync;
  if(!isSemesterId(semesterId)) return null;
  if(!isFiniteNumber(enabledAt) || enabledAt<=0) return null;
  if(!isValidGeneration(generation)) return null;
  if(!isPlainObject(companionPairing) || typeof companionPairing.token!=='string' || !companionPairing.token.trim()) return null;
  let lastTime=enabledAt;
  if(semesterSync?.semesterId===semesterId) {
    if(semesterSync.finishedAt!=null && !isFiniteNumber(semesterSync.finishedAt)) return null;
    if(semesterSync.finishedAt>lastTime) lastTime=semesterSync.finishedAt;
  }
  if(autoCatalogAttempt!=null) {
    if(isFiniteNumber(autoCatalogAttempt)) {
      // Legacy numeric attempt format applies only to schedules without a generation.
      if(generation===undefined && autoCatalogAttempt>lastTime) lastTime=autoCatalogAttempt;
    } else if(
      isPlainObject(autoCatalogAttempt) &&
      isSemesterId(autoCatalogAttempt.semesterId) &&
      isFiniteNumber(autoCatalogAttempt.enabledAt) &&
      autoCatalogAttempt.enabledAt>0 &&
      isFiniteNumber(autoCatalogAttempt.at) &&
      isValidGeneration(autoCatalogAttempt.generation)
    ) {
      const sameGeneration=(autoCatalogAttempt.generation??null)===(generation??null);
      if(
        autoCatalogAttempt.semesterId===semesterId &&
        autoCatalogAttempt.enabledAt===enabledAt &&
        sameGeneration &&
        autoCatalogAttempt.at>lastTime
      ) lastTime=autoCatalogAttempt.at;
    } else {
      return null;
    }
  }
  return {semesterId,enabledAt,generation:generation??null,token:companionPairing.token,lastTime};
}

function sameSelection(a,b) {
  return Boolean(a && b && a.semesterId===b.semesterId && a.enabledAt===b.enabledAt && a.generation===b.generation && a.token===b.token);
}

export function createAutoSync({storage,getSource,busy,sync,now=Date.now}={}) {
  let running=false;
  async function tick() {
    if(running) return false;
    running=true;
    try {
      if(busy()) return false;
      if(getSource && (await getSource()!=='nyu' || busy())) return false;
      const selection=parseSelection(await storage.get(STORAGE_KEYS));
      if(!selection || busy()) return false;
      const currentTime=now();
      if(!isFiniteNumber(currentTime) || currentTime-selection.lastTime<AUTO_SYNC_INTERVAL_MS) return false;
      if(getSource && (await getSource()!=='nyu' || busy())) return false;
      const before=parseSelection(await storage.get(STORAGE_KEYS));
      if(!sameSelection(selection,before) || busy() || currentTime-before.lastTime<AUTO_SYNC_INTERVAL_MS) return false;
      const attempt={
        semesterId:selection.semesterId,
        enabledAt:selection.enabledAt,
        ...(selection.generation!==null?{generation:selection.generation}:{}),
        at:currentTime,
      };
      await storage.set({autoCatalogAttempt:attempt});
      if(busy() || (getSource && (await getSource()!=='nyu' || busy()))) return false;
      const afterData=await storage.get(STORAGE_KEYS);
      const after=parseSelection(afterData);
      if(!sameSelection(selection,after) || busy()) return false;
      if(afterData.semesterSync?.semesterId===selection.semesterId && afterData.semesterSync.finishedAt>before.lastTime) return false;
      await sync(selection.semesterId);
      return true;
    } catch {
      return false;
    } finally {
      running=false;
    }
  }
  return {tick};
}
