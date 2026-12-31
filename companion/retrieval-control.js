import { randomUUID } from 'node:crypto';

export function createRetrievalControl({ timeoutMs = 3500 } = {}) {
  let activeSocket = null;
  let pending = null;

  function settle(value) {
    if (!pending) return;
    const current = pending;
    pending = null;
    clearTimeout(current.timer);
    current.resolve(value);
  }

  function attach(socket) {
    const next = socket ?? null;
    if (next !== activeSocket) settle(null);
    activeSocket = next;
  }

  function detach(socket) {
    if (!socket || socket !== activeSocket) return;
    activeSocket = null;
    settle(null);
  }

  function request(enabled) {
    const socket = activeSocket;
    if (typeof enabled !== 'boolean' || pending || !socket || socket.readyState !== 1) return Promise.resolve(null);
    return new Promise((resolve) => {
      const id = randomUUID();
      const entry = { socket, id, enabled, resolve, timer: null };
      pending = entry;
      entry.timer = setTimeout(() => { if (pending === entry) settle(null); }, timeoutMs);
      try {
        socket.send(JSON.stringify({ type: 'retrieval-change', id, enabled }), (err) => {
          if (err && pending === entry) settle(null);
        });
      } catch {
        if (pending === entry) settle(null);
      }
    });
  }

  function confirm(socket, msg) {
    if (!pending || !socket || socket !== activeSocket || socket !== pending.socket) return false;
    if (!msg || typeof msg !== 'object' || msg.type !== 'retrieval-result' || msg.id !== pending.id) return false;
    if (msg.enabled === pending.enabled) { settle(pending.enabled); return true; }
    if (msg.enabled === null || typeof msg.enabled === 'boolean') settle(null);
    return false;
  }

  return { attach, detach, request, confirm };
}
