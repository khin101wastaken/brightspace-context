const ACTIONS = new Set(['controls-read', 'analytics-change', 'exports-change', 'check-update']);

export function createControlsReader(child, timeoutMs) {
  let nextId = 0;
  let pending = false;

  function request(action, enabled) {
    if (!ACTIONS.has(action)) return Promise.resolve(null);
    const writing = action === 'analytics-change' || action === 'exports-change';
    if (writing && typeof enabled !== 'boolean') return Promise.resolve(null);
    if (
      pending ||
      !child?.connected ||
      typeof child.send !== 'function' ||
      typeof child.on !== 'function' ||
      typeof child.off !== 'function'
    ) {
      return Promise.resolve(null);
    }
    pending = true;
    nextId = nextId >= Number.MAX_SAFE_INTEGER ? 1 : nextId + 1;
    const id = nextId;
    const limit = timeoutMs ?? (action === 'check-update' ? 9500 : writing ? 4800 : 3200);
    return new Promise((resolve) => {
      let settled = false;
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
        pending = false;
        resolve(value);
      };
      const onFail = () => finish(null);
      const onMessage = (message) => {
        if (
          !message ||
          typeof message !== 'object' ||
          Array.isArray(message) ||
          message.channel !== 'controls' ||
          message.id !== id
        ) {
          return;
        }
        finish(message.value === undefined ? null : message.value);
      };
      child.on('message', onMessage);
      child.on('disconnect', onFail);
      child.on('error', onFail);
      child.on('exit', onFail);
      child.on('close', onFail);
      timer = setTimeout(onFail, limit);
      try {
        const payload = writing ? { action, id, enabled } : { action, id };
        child.send(payload, (error) => {
          if (error) finish(null);
        });
      } catch {
        finish(null);
      }
    });
  }

  return Object.freeze({
    read: () => request('controls-read'),
    setAnalytics: (enabled) => request('analytics-change', enabled),
    setExports: (enabled) => request('exports-change', enabled),
    checkUpdate: () => request('check-update'),
  });
}
