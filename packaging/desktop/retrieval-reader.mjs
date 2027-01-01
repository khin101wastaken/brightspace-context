export function createRetrievalReader(child, timeoutMs) {
  let nextId = 0;
  let pending = null;
  let reading = false;
  return (enabled) => {
    const writing = enabled !== undefined;
    if (writing && typeof enabled !== 'boolean') return Promise.resolve(null);
    if (
      !child?.connected ||
      typeof child.send !== 'function' ||
      typeof child.on !== 'function' ||
      typeof child.off !== 'function'
    )
      return Promise.resolve(null);
    if (pending) return !writing && reading ? pending : Promise.resolve(null);
    reading = !writing;
    nextId = nextId >= Number.MAX_SAFE_INTEGER ? 1 : nextId + 1;
    const id = nextId;
    let settled = false;
    const promise = new Promise((resolve) => {
      let timer;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.off('message', onMessage);
        child.off('disconnect', onFail);
        child.off('error', onFail);
        child.off('exit', onFail);
        child.off('close', onFail);
        pending = null;
        resolve(value);
      };
      const onFail = () => finish(null);
      const onMessage = (message) => {
        if (
          !message || typeof message !== 'object' || Array.isArray(message) ||
          (Object.hasOwn(message, 'channel') && message.channel !== 'retrieval') ||
          message.id !== id || (typeof message.enabled !== 'boolean' && message.enabled !== null)
        ) return;
        finish(writing && message.enabled !== enabled ? null : message.enabled);
      };
      child.on('message', onMessage);
      child.on('disconnect', onFail);
      child.on('error', onFail);
      child.on('exit', onFail);
      child.on('close', onFail);
      timer = setTimeout(onFail, timeoutMs ?? (writing ? 4800 : 3200));
      try {
        const message = writing
          ? { action: 'retrieval-change', id, enabled }
          : { action: 'retrieval-state', id };
        child.send(message, (error) => { if (error) finish(null); });
      } catch {
        finish(null);
      }
    });
    if (!settled) pending = promise;
    return promise;
  };
}
