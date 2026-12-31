import { invoke } from '@tauri-apps/api/core';
import { useCallback, useEffect, useRef, useState } from 'react';

// Chrome owns the preference. A click supersedes any older read.
export function useRetrieval(demo: boolean, observe: boolean) {
  const [paused, setPaused] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const pending = useRef<'read' | 'write' | null>(null);
  const generation = useRef(0);
  const request = useCallback(async (target?: boolean) => {
    const writing = target !== undefined;
    if (pending.current === 'write' || (!writing && pending.current === 'read')) return;
    // The native bridge serializes requests. A click supersedes an in-flight poll.
    const id = ++generation.current;
    pending.current = writing ? 'write' : 'read';
    if (writing) setBusy(true);
    try {
      const value = demo
        ? await invoke<boolean>('demo_retrieval', { paused: target })
        : await invoke<boolean | null>('retrieval_state', { paused: target });
      if (id !== generation.current) return;
      if (writing && value !== target) throw new Error('Unconfirmed retrieval change');
      setPaused(typeof value === 'boolean' ? value : null);
      setError(false);
    } catch {
      if (id !== generation.current) return;
      setPaused(null);
      setError(true);
    } finally {
      if (id === generation.current) {
        pending.current = null;
        setBusy(false);
      }
    }
  }, [demo]);
  useEffect(() => {
    if (!demo && !observe) return;
    const refresh = () => {
      if (!document.hidden) void request();
    };
    refresh();
    const timer = setInterval(refresh, 2000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
      generation.current++;
      pending.current = null;
      if (!demo) {
        setPaused(null);
        setBusy(false);
        setError(false);
      }
    };
  }, [demo, observe, request]);
  return {
    paused,
    busy,
    error,
    toggle: () => {
      if ((demo || observe) && paused !== null) void request(!paused);
    },
  };
}
