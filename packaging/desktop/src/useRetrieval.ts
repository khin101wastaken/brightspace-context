import { invoke } from '@tauri-apps/api/core';
import { useCallback, useEffect, useRef, useState } from 'react';

// Chrome owns the preference. Refresh only while the demo window is visible.
export function useRetrieval(demo: boolean) {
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
      const value = await invoke<boolean>('demo_retrieval', { paused: target });
      if (id !== generation.current) return;
      setPaused(value);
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
  }, []);
  useEffect(() => {
    if (!demo) return;
    const refresh = () => {
      if (!document.hidden) void request();
    };
    refresh();
    const timer = setInterval(refresh, 2000);
    window.addEventListener('focus', refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [demo, request]);
  return {
    paused,
    busy,
    error,
    toggle: () => {
      if (paused !== null) void request(!paused);
    },
  };
}
