const AUTO_SYNC_INTERVAL_MS=6*60*60*1000;
const isPlainObject=value=>Boolean(value) && typeof value==='object' && !Array.isArray(value);
const isFiniteNumber=value=>typeof value==='number' && Number.isFinite(value);

export function createAutoSync({storage,getSource,busy,sync,now=Date.now}={}) {
  let running=false;
  async function tick() {
    if(running) return false;
    running=true;
    try {
      if(busy()) return false;
      if(await getSource()!=='nyu' || busy()) return false;
      const data=await storage.get(['autoCatalogSync','companionPairing','semesterSync','autoCatalogAttempt']);
      if(!isPlainObject(data) || busy()) return false;
      const {autoCatalogSync,companionPairing,semesterSync,autoCatalogAttempt}=data;
      if(!isPlainObject(autoCatalogSync)) return false;
      const {semesterId,enabledAt}=autoCatalogSync;
      if(typeof semesterId!=='string' || !/^\d+$/.test(semesterId)) return false;
      if(!isFiniteNumber(enabledAt) || enabledAt<=0) return false;
      if(!isPlainObject(companionPairing) || typeof companionPairing.token!=='string' || !companionPairing.token.trim()) return false;
      if(autoCatalogAttempt!=null && !isFiniteNumber(autoCatalogAttempt)) return false;
      let lastTime=enabledAt;
      if(semesterSync?.semesterId===semesterId) {
        if(semesterSync.finishedAt!=null && !isFiniteNumber(semesterSync.finishedAt)) return false;
        if(semesterSync.finishedAt>lastTime) lastTime=semesterSync.finishedAt;
      }
      if(autoCatalogAttempt>lastTime) lastTime=autoCatalogAttempt;
      const currentTime=now();
      if(!isFiniteNumber(currentTime) || currentTime-lastTime<AUTO_SYNC_INTERVAL_MS) return false;
      if(await getSource()!=='nyu' || busy()) return false;
      await storage.set({autoCatalogAttempt:currentTime});
      if(busy() || await getSource()!=='nyu' || busy()) return false;
      await sync(semesterId);
      return true;
    } catch {
      return false;
    } finally {
      running=false;
    }
  }
  return {tick};
}
