import { invoke } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';
import { Folder, FileText, RefreshCw } from 'lucide-react';
import type { LiveStatus } from './Companion';
import type { useRetrieval } from './useRetrieval';

type Course = {
  courseId: string;
  title: string;
  status: string;
  entryCount: number;
  entries: { key: string; title: string; parentKey: string | null; contentType: string }[];
};
type Catalog = {
  state: 'idle' | 'queued' | 'fetching' | 'ready' | 'failed' | 'needs_login';
  saved: {
    title: string;
    updatedAt: string;
    complete: number;
    entryCount: number;
    courses: Course[];
  } | null;
};

export function useDemoCatalog(enabled: boolean, checking: boolean) {
  const [data, set] = useState<Catalog>({ state: 'idle', saved: null });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const deadline = useRef(0);
  async function read(sync = false) {
    if (sync || error) deadline.current = Date.now() + 60000;
    setBusy(true);
    try {
      set(await invoke<Catalog>('demo_catalog', { sync }));
      setError(false);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  const running = data.state === 'queued' || data.state === 'fetching';
  useEffect(() => {
    if (!enabled || !running || error || busy || checking) return;
    if (Date.now() >= deadline.current) {
      setError(true);
      return;
    }
    const timer = setTimeout(() => read(), 750);
    return () => clearTimeout(timer);
  }, [enabled, running, error, busy, checking, data]);
  return { data, busy, error, running, read };
}

function Outline({ course }: { course: Course }) {
  const depths = new Map<string, number>();
  return (
    <details open>
      <summary className="row" id={course.courseId}>
        <Folder />
        {course.title}
        <span>{course.status === 'failed' ? 'Scan failed' : course.entryCount + ' items'}</span>
      </summary>
      {course.entries.map((entry) => {
        const depth = entry.parentKey ? (depths.get(entry.parentKey) ?? 0) + 1 : 0;
        depths.set(entry.key, depth);
        return (
          <div
            className="row"
            tabIndex={-1}
            id={course.courseId + entry.key}
            key={entry.key}
            style={{ paddingLeft: Math.min(depth, 5) + 1 + 'rem' }}
          >
            {entry.contentType === 'module' ? <Folder /> : <FileText />}
            {entry.title}
            <span>{entry.contentType}</span>
          </div>
        );
      })}
    </details>
  );
}

export function DemoCatalog({
  live,
  sync,
  page,
  retrieval,
}: {
  live: LiveStatus;
  sync: ReturnType<typeof useDemoCatalog>;
  page: string;
  retrieval: ReturnType<typeof useRetrieval>;
}) {
  const {
    data: { saved, state },
    busy,
    error,
    running,
    read,
  } = sync;
  const ready = 'session' in live.result && live.result.session === 'demo-ready';
  const time = saved && new Date(saved.updatedAt).toLocaleString();
  const status = error
    ? 'Check sync status'
    : {
        idle: 'No semester synced',
        queued: 'Waiting for Chrome',
        fetching: 'Syncing course outlines…',
        ready: 'Synced ' + time,
        failed: 'Sync failed',
        needs_login: 'Sign-in required',
      }[state];
  const shown = saved?.courses.reduce((sum, course) => sum + course.entries.length, 0);
  return (
    <article className="demo-catalog">
      <header>
        <div>
          <h1>{saved?.title ?? 'Local demo'}</h1>
          <div role="status">
            {saved && (
              <>
                {saved.complete} of {saved.courses.length} courses · {saved.entryCount} items ·{' '}
              </>
            )}
            {status}
          </div>
        </div>
        <button
          className="primary"
          disabled={
            busy ||
            live.loading ||
            (running && !error) ||
            (!error && (!ready || retrieval.paused !== false || retrieval.busy))
          }
          onClick={() => {
            void read(!error);
          }}
        >
          <RefreshCw />
          {error ? 'Check status' : running ? 'Syncing…' : 'Sync now'}
        </button>
      </header>
      {retrieval.paused && <p>Retrieval paused. Resume in Chrome or Settings to sync.</p>}
      {!ready && !retrieval.paused && <p>Check the demo session in Integrations to sync.</p>}
      {saved && state !== 'ready' && <p>Saved catalog · {time}</p>}
      <header>
        <h2>{page === 'Library' ? 'Course outlines' : 'Recent activity'}</h2>
        {page === 'Activity' && (
          <button
            className="outline"
            disabled={retrieval.busy || retrieval.paused === null}
            onClick={retrieval.toggle}
          >
            {retrieval.paused ? 'Resume' : 'Pause'} retrieval
          </button>
        )}
      </header>
      {page === 'Library' ? (
        <>
          <p>Catalog only · No files downloaded</p>
          {saved && shown !== saved.entryCount && <p>Showing the first {shown} items</p>}
          {saved?.courses.map((course) => (
            <Outline key={course.courseId} course={course} />
          ))}
        </>
      ) : saved ? (
        <>
          <div className="row">
            <RefreshCw />
            {saved.complete === saved.courses.length ? 'Semester synced' : 'Partial catalog saved'}
            <span>{time}</span>
          </div>
          {saved.courses.map((course) => (
            <div className="row" key={course.courseId}>
              <Folder />
              {course.title}
              <span>
                {course.status === 'failed' ? 'Scan failed' : course.entryCount + ' items'}
              </span>
            </div>
          ))}
        </>
      ) : (
        <p>No saved outlines</p>
      )}
    </article>
  );
}
