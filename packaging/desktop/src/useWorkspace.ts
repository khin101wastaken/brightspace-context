import { invoke } from '@tauri-apps/api/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { sanitizeUserMessage } from './live-workspace.mjs';

export type WorkspaceEntry = {
  key: string;
  id: string;
  kind: 'module' | 'document';
  title: string;
  parentKey: string | null;
  order: number;
  contentType: 'module' | 'file' | 'link' | 'assignment';
  lastModifiedAt: string | null;
  locked: boolean;
  downloadable: boolean;
  fileName: string | null;
  extension: string | null;
  mimeType: string | null;
  builtInReader: boolean;
  imageUnit: 'page' | 'slide' | null;
  cachedDocumentId: string | null;
  cacheFresh: boolean | null;
  cachedBytes: number | null;
  cachedFetchedAt: number | null;
  textReadingSupported: boolean | null;
  visualReadingSupported: boolean | null;
  hasDescription: boolean;
  descriptionStatus: string;
  descriptionTruncated: boolean;
  sourcePathUrl: string | null;
};

export type WorkspaceCourse = {
  courseId: string;
  title: string;
  status: 'complete' | 'failed';
  stale: boolean;
  error: string | null;
  lastScannedAt: string | null;
  entries: WorkspaceEntry[];
};

export type WorkspaceSemester = {
  semesterId: string;
  title: string;
  updatedAt: string;
  courses: WorkspaceCourse[];
};

export type CachedDocument = {
  id: string;
  courseId: string;
  topicId: string;
  assignmentId: string | null;
  title: string;
  fileName: string;
  courseTitle: string;
  modulePath: string[];
  extension: string | null;
  mimeType: string;
  bytes: number;
  sha256: string;
  fetchedAt: number;
  lastModifiedAt: string | null;
  textReadingSupported: boolean;
  visualReadingSupported: boolean;
  imageUnit: 'page' | 'slide' | null;
  sourcePathUrl: string | null;
};

export type WorkspaceRequestRecord = {
  requestId: string;
  kind?: string;
  scope?: string;
  semesterId?: string;
  courseId?: string;
  courseTitle?: string;
  topicId?: string;
  key?: string | null;
  fileName?: string | null;
  extension?: string | null;
  title?: string;
  state: 'queued' | 'fetching' | 'ready' | 'needs_login' | 'failed';
  documentId?: string | null;
  createdAt: number;
  updatedAt: number;
  source?: string | null;
  error?: string | null;
  code?: string | null;
  workerConnected?: boolean;
  nextAction?: string;
  progress?: { completed?: number; done?: number; total?: number } | null;
  result?: Record<string, unknown> | null;
};

export type WorkspaceSnapshot = {
  provider: 'nyu';
  version: string;
  connected: boolean;
  connectionState: 'connected' | 'disconnected' | 'unpaired';
  truncated?: boolean;
  automaticRetrieval?: boolean;
  allowTemporaryExports?: boolean;
  exportTtlMs?: number;
  stats: {
    budgetBytes: number;
    usedBytes: number;
    files: number;
    maxFileBytes: number;
    supportedFormats: string[];
  };
  discoveredAt: string | null;
  availableSemesters: { semesterId: string; title: string }[];
  semesters: WorkspaceSemester[];
  cachedDocuments: CachedDocument[];
  requests: WorkspaceRequestRecord[];
};

export type PreviewResult =
  | {
      kind: 'image';
      id: string;
      sha256: string;
      extension: string;
      unit: 'page' | 'slide';
      page: number;
      total: number;
      width: number;
      height: number;
      incomplete: boolean;
      coverage: string;
      mimeType: 'image/png';
      dataUrl: string;
      temporaryFileCreated: false;
    }
  | {
      kind: 'text';
      id: string;
      sha256: string;
      extension: string | null;
      text: string;
      offset: number;
      nextOffset: number | null;
      totalCharacters: number;
      hasMore: boolean;
      coverage: string;
      partial: boolean;
      temporaryFileCreated: false;
    };

export function useWorkspace(enabled: boolean) {
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [snapshotStartedAt, setSnapshotStartedAt] = useState<number>(0);
  const [loading, setLoading] = useState(enabled);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [selectedSemesterId, setSelectedSemesterId] = useState<string | null>(null);
  const readGenRef = useRef(0);
  const activeReadRef = useRef(false);
  const actionBusyRef = useRef(false);

  const refresh = useCallback(async (force = false) => {
    if (!enabled) return;
    if (activeReadRef.current && !force) return;
    const gen = ++readGenRef.current;
    const startedAt = performance.now();
    activeReadRef.current = true;
    setRefreshing(true);
    try {
      const next = await invoke<WorkspaceSnapshot>('workspace_snapshot');
      if (gen !== readGenRef.current) return;
      setSnapshot(next);
      setSnapshotStartedAt(startedAt);
      setError(null);
      setSelectedSemesterId((current) => {
        if (current && next.semesters.some((s) => s.semesterId === current)) return current;
        if (current && next.availableSemesters?.some((s) => s.semesterId === current)) return current;
        return next.semesters[0]?.semesterId ?? next.availableSemesters?.[0]?.semesterId ?? null;
      });
    } catch (reason) {
      if (gen !== readGenRef.current) return;
      setError(
        reason === 'unauthorized'
          ? 'Companion access was denied. Restart Brightspace Context.'
          : reason === 'invalid'
            ? 'Received unexpected data from the companion.'
            : 'Local companion is unavailable.',
      );
    } finally {
      if (gen === readGenRef.current) {
        activeReadRef.current = false;
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled) {
      readGenRef.current += 1;
      activeReadRef.current = false;
      setLoading(false);
      return;
    }
    void refresh(true);
    return () => {
      readGenRef.current += 1;
      activeReadRef.current = false;
    };
  }, [enabled, refresh]);

  const hasActiveJobs = Boolean(
    snapshot?.requests?.some((r) => r.state === 'queued' || r.state === 'fetching'),
  );

  useEffect(() => {
    if (!enabled) return;
    const pollMs = hasActiveJobs ? 2500 : 10_000;
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, pollMs);
    const onWake = () => {
      if (!document.hidden) void refresh();
    };
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onWake);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, [enabled, hasActiveJobs, refresh]);

  const runAction = useCallback(
    async (fn: () => Promise<unknown>, fallback: string) => {
      if (!enabled || actionBusyRef.current) return false;
      actionBusyRef.current = true;
      setActionBusy(true);
      setActionError(null);
      try {
        await fn();
        await refresh(true);
        return true;
      } catch (reason) {
        const raw = typeof reason === 'string' && reason.trim() ? reason : fallback;
        setActionError(sanitizeUserMessage(raw, fallback) ?? fallback);
        return false;
      } finally {
        actionBusyRef.current = false;
        setActionBusy(false);
      }
    },
    [enabled, refresh],
  );

  const syncNow = useCallback(
    (semesterId: string | null = selectedSemesterId, retry = true) =>
      runAction(
        () => invoke('workspace_sync', { semesterId, retry }),
        'Could not start catalog sync.',
      ),
    [runAction, selectedSemesterId],
  );

  const requestDocument = useCallback(
    (courseId: string, key: string, retry = false) =>
      runAction(
        () =>
          invoke('workspace_request_action', {
            action: retry ? 'retry' : 'request',
            courseId,
            key,
          }),
        'Could not queue document retrieval.',
      ),
    [runAction],
  );

  const retryLogin = useCallback(
    () =>
      runAction(
        () =>
          invoke('workspace_request_action', {
            action: 'retry-login',
            courseId: null,
            key: null,
          }),
        'Could not retry pending requests.',
      ),
    [runAction],
  );

  const cancelRequest = useCallback(
    (requestId: string) =>
      runAction(
        () => invoke('workspace_cancel_request', { requestId }),
        'Could not cancel request.',
      ),
    [runAction],
  );

  const previewDocument = useCallback(
    async (params: {
      id: string;
      mode: 'image' | 'text';
      page?: number;
      offset?: number;
      limit?: number;
      sha256?: string;
    }) => {
      return invoke<PreviewResult>('workspace_preview', {
        id: params.id,
        mode: params.mode,
        page: params.mode === 'image' ? (params.page ?? 1) : null,
        offset: params.mode === 'text' ? (params.offset ?? 0) : null,
        limit: params.mode === 'text' ? (params.limit ?? 12000) : null,
        sha256: params.sha256 ?? null,
      });
    },
    [],
  );

  return {
    snapshot,
    snapshotStartedAt,
    loading,
    refreshing,
    error,
    actionError,
    clearActionError: () => setActionError(null),
    actionBusy,
    selectedSemesterId,
    setSelectedSemesterId,
    refresh,
    syncNow,
    requestDocument,
    retryLogin,
    cancelRequest,
    previewDocument,
  };
}
