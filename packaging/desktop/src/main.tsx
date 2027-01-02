import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  getAppMode,
  getStatus,
  useCompanion,
  CompanionPanel,
  type AppMode,
  type LiveStatus,
} from './Companion';
import { DemoCatalog, useDemoCatalog } from './DemoCatalog';
import { useRetrieval } from './useRetrieval';
import {
  Search,
  House,
  Folder,
  Activity,
  Puzzle,
  Settings,
  CircleHelp,
  SquareTerminal,
  ChevronDown,
  ArrowUpRight,
  RefreshCw,
  Lock,
  X,
  ExternalLink,
  Link,
  Ellipsis,
  Layers,
} from 'lucide-react';
import { files, initial, reduce } from './home.mjs';
import './style.css';
import './workspace.css';
import { Mark } from './Mark';
import { Library, Timeline, EventDetails, Preview, type Entry, type FileItem } from './Browsing';
import { SettingsPage, Integrations, usePreferences } from './Preferences';
import { catalog, events, target, search as findFiles } from './workspace.mjs';
type Page = 'Home' | 'Activity' | 'Library' | 'Integrations' | 'Settings';
const library: readonly FileItem[] = catalog;
const history: readonly Entry[] = events;

type Item = FileItem;
const messages: Record<string, string> = {
  offline: 'Chrome is offline',
  unpaired: 'Pair Chrome to sync',
  paused: 'Sync paused',
  signin: 'Sign in to Brightspace in Chrome',
  failed: 'Semester sync failed',
  empty: 'No recent activity',
  loading: 'Loading activity…',
};
function Sidebar({
  live,
  appMode,
  mode,
  commands,
  page,
  go,
  configured,
}: {
  page: Page;
  live: LiveStatus | null;
  appMode: AppMode;
  go: (p: Page) => void;
  configured: boolean;
  mode: string;
  commands: () => void;
}) {
  const chrome =
    live?.chrome ??
    (mode === 'offline' ? 'Offline' : mode === 'unpaired' ? 'Unpaired' : 'Connected');
  return (
    <nav aria-label="Main">
      <div className="brand">
        <Layers />
        <span>Brightspace Context</span>
      </div>
      <button aria-label="Commands" onClick={commands}>
        <Search />
        <span>Commands</span>
        <kbd>Ctrl K</kbd>
      </button>
      <button
        aria-label="Home"
        aria-current={page === 'Home' ? 'page' : undefined}
        onClick={() => go('Home')}
      >
        <House />
        <span>Home</span>
      </button>
      <button
        aria-label="Library"
        aria-current={page === 'Library' ? 'page' : undefined}
        onClick={() => go('Library')}
      >
        <Folder />
        <span>Library</span>
      </button>
      <button
        aria-label="Activity"
        aria-current={page === 'Activity' ? 'page' : undefined}
        onClick={() => go('Activity')}
      >
        <Activity />
        <span>Activity</span>
      </button>
      <button
        aria-label="Integrations"
        aria-current={page === 'Integrations' ? 'page' : undefined}
        onClick={() => go('Integrations')}
      >
        <Puzzle />
        <span>Integrations</span>
      </button>
      <footer>
        <span>{live && appMode !== 'production' ? 'Isolated profile' : 'Connections'}</span>
        <div title={'Chrome · ' + chrome}>
          <i /> <span>Chrome</span>
          <small className={chrome === 'Connected' ? 'online' : ''}>{chrome}</small>
        </div>
        <div title={'Codex · ' + (live?.registration ?? 'Configured')}>
          <SquareTerminal />
          <span>Codex</span>
          <small>{live ? live.registration : configured ? 'Configured' : 'Restart'}</small>
        </div>
      </footer>
      <button
        aria-label="Settings"
        aria-current={page === 'Settings' ? 'page' : undefined}
        onClick={() => go('Settings')}
      >
        <Settings />
        <span>Settings</span>
      </button>
      <button aria-label="Help" onClick={commands}>
        <CircleHelp />
        <span>Help</span>
      </button>
    </nav>
  );
}

function Row({ item, active, choose }: { item: Item; active: boolean; choose: () => void }) {
  return (
    <button id={item.id} className="item row" aria-pressed={active} onClick={choose}>
      <Mark item={item} />
      {item.name}
      <span>{item.when}</span>
    </button>
  );
}

function Toolbar({ preview, show }: { show?: boolean; preview: () => void }) {
  return (
    <div className="tools" role="group" aria-label="File actions">
      <button onClick={preview}>
        {show ? (
          <>
            <Folder />
            Show in Library
          </>
        ) : (
          <>
            <ExternalLink />
            Open in Brightspace
          </>
        )}
      </button>
      <button disabled aria-label="Copy link">
        <Link />
      </button>
      <button disabled aria-label="More actions">
        <Ellipsis />
      </button>
    </div>
  );
}

function Inspector({ item, close, preview }: { preview: boolean; item: Item; close: () => void }) {
  return (
    <aside aria-label="Details">
      <header>
        <h2>Details</h2>
        <button aria-label="Close details" onClick={close}>
          <X />
        </button>
      </header>
      <section key={item.id}>
        {preview && <Preview item={item} />}
        <div className="file">
          <Mark item={item} />
          <div>
            <strong>{item.name}</strong>
            <div>{item.course}</div>
          </div>
        </div>
        <dl>
          <dt>Module</dt>
          <dd>{item.module}</dd>
          {!preview && (
            <>
              <dt>Retrieved</dt>
              <dd>{item.when}</dd>
            </>
          )}
          <dt>Size</dt>
          <dd>{item.size}</dd>
        </dl>
        <div className="secure">
          <Lock />
          Encrypted on this device
        </div>
      </section>
    </aside>
  );
}

function Home({
  status,
  appMode,
}: {
  status: Awaited<ReturnType<typeof getStatus>>;
  appMode: AppMode;
}) {
  const demo = !!status && 'session' in status && status.session !== 'unknown';
  const [page, navigate] = useState<Page>(status ? 'Integrations' : 'Home');
  const titleSuffix =
    appMode === 'production' ? '' : demo ? ' (local demo)' : ' (fixtures)';
  useEffect(() => {
    document.title = 'Brightspace Context — ' + page + titleSuffix;
  }, [page, titleSuffix]);
  const observe =
    !demo && !!status && 'ownership' in status && status.ownership === 'owned' &&
    (page === 'Settings' || page === 'Activity');
  const retrieval = useRetrieval(demo, observe);
  const live = useCompanion(status, demo ? retrieval.paused : null, appMode);
  const sync = useDemoCatalog(demo, live?.loading ?? false);
  const [state, set] = useState(() =>
    initial(new URLSearchParams(location.search).get('mode') || 'ready'),
  );
  const { mode, synced } = state;
  const [fileId, pick] = useState<string | null>('pdf');
  const [eventId, inspect] = useState<string | null>('pdf');
  const [generation, reset] = useState(0);
  const [configured, configure] = useState(true);
  const controlsOwner =
    appMode === 'production' ||
    (appMode === 'isolated' &&
      !demo &&
      !!status &&
      'ownership' in status &&
      status.ownership === 'owned');
  const prefs = usePreferences(appMode, controlsOwner);
  const liveVersion = live && 'version' in live.result ? live.result.version : undefined;
  const [samplePaused, pause] = useState(mode === 'paused');
  const paused = live ? retrieval.paused === true : samplePaused;
  const retrievalStatus = live && !demo && retrieval.paused === null ? 'Retrieval unknown' : undefined;
  const pauseDisabled = !!live && (retrieval.paused === null || retrieval.busy);
  function recover() {
    if (mode === 'paused') pause(false);
    set(reduce(state, { type: 'recover' }));
  }
  function toggle() {
    if (live) retrieval.toggle();
    else if (mode === 'paused') recover();
    else pause(!paused);
  }
  const cached = !demo && mode !== 'loading' && mode !== 'empty';
  const home = page === 'Home',
    browsing = page === 'Library',
    timeline = page === 'Activity';
  const selected = !cached
    ? null
    : home
      ? state.selected
      : browsing
        ? fileId
        : timeline
          ? eventId
          : null;
  const entry = timeline ? history.find((e) => e.id === selected) : undefined;
  const item: FileItem | null | undefined = entry
    ? target(entry.id)
    : library.find((f) => f.id === selected);
  const [browser, showBrowser] = useState(false);
  function go(next: Page) {
    navigate(next);
  }
  function reveal(id: string) {
    pick(id);
    reset((n) => n + 1);
    go('Library');
    requestAnimationFrame(() => document.getElementById(id)?.focus());
  }
  useEffect(() => {
    if (!selected) return;
    const row = document.getElementById(selected);
    if (!row) return;
    const observer = new ResizeObserver(() => row.scrollIntoView({ block: 'nearest' }));
    observer.observe(row.closest('article')!);
    return () => observer.disconnect();
  }, [page, selected, generation]);
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, search] = useState('');
  const [source, showSource] = useState(false);
  function commands(isSource = false, site = false) {
    showBrowser(site);
    showSource(isSource);
    search('');
    dialog.current?.showModal();
    requestAnimationFrame(() => dialog.current?.querySelector('input')?.focus());
  }
  function select(id: string) {
    dialog.current?.close();
    if (home && files.some((f) => f.id === id)) set(reduce(state, { type: 'select', id }));
    else return reveal(id);
    document.getElementById(id)?.focus();
  }
  function dismiss() {
    if (home) set(reduce(state, { type: 'dismiss' }));
    else if (browsing) pick(null);
    else if (timeline) inspect(null);
    if (selected) document.getElementById(selected)?.focus();
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (dialog.current?.open) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        commands();
      } else if (e.key === 'Escape') dismiss();
      else if (
        cached &&
        ['ArrowDown', 'ArrowUp'].includes(e.key) &&
        !(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)
      ) {
        const rows = Array.from(document.querySelectorAll<HTMLButtonElement>('article .item'));
        if (!rows.length) return;
        e.preventDefault();
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        let index = rows.findIndex((r) => r.id === selected);
        if (index < 0) index = delta === 1 ? -1 : rows.length;
        const next = rows[Math.max(0, Math.min(rows.length - 1, index + delta))];
        next.click();
        next.focus();
      }
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [state, page, selected]);
  const results: readonly FileItem[] = cached ? findFiles(query) : [];
  const time = synced ? 'Just now' : '12 min ago';
  return (
    <>
      <Sidebar
        live={live}
        appMode={appMode}
        page={page}
        go={go}
        configured={configured}
        mode={mode}
        commands={() => commands()}
      />
      <main key={page}>
        {page === 'Settings' ? (
          <SettingsPage
            prefs={prefs}
            paused={paused}
            toggle={toggle}
            pauseDisabled={pauseDisabled}
            retrievalStatus={retrievalStatus}
            pauseMessage={demo && retrieval.error ? 'Check pairing in Chrome.' : undefined}
            liveVersion={liveVersion}
          />
        ) : page === 'Integrations' ? (
          live ? (
            <CompanionPanel live={live} paused={demo && paused} appMode={appMode} />
          ) : (
            <Integrations
              mode={mode}
              time={time}
              recover={recover}
              open={() => commands(true, true)}
              configured={configured}
              configure={() => configure(!configured)}
            />
          )
        ) : demo && live ? (
          <DemoCatalog live={live} sync={sync} page={page} retrieval={retrieval} />
        ) : (
          <>
            <article>
              {timeline ? (
                cached ? (
                  <Timeline
                    selected={selected}
                    choose={inspect}
                    paused={paused}
                    toggle={toggle}
                    pauseDisabled={pauseDisabled}
                    retrievalStatus={retrievalStatus}
                    time={time}
                  />
                ) : (
                  <p>{messages[mode]}</p>
                )
              ) : (
                <>
                  <header>
                    <div>
                      <h1>
                        Fall 2026 <ChevronDown />
                      </h1>
                      <div role="status">
                        {cached
                          ? browsing
                            ? '5 courses · ' +
                              library.length +
                              ' cached files' +
                              (synced ? ' · Synced just now' : '')
                            : '5 courses  ·  Synced ' + time.toLowerCase()
                          : messages[mode]}
                      </div>
                    </div>
                    <button
                      className="primary"
                      disabled={mode !== 'ready'}
                      onClick={() => set(reduce(state, { type: 'sync' }))}
                    >
                      <RefreshCw />
                      Sync now
                    </button>
                  </header>
                  {cached && mode !== 'ready' && (
                    <div className="notice">
                      {messages[mode]}
                      <button onClick={recover}>Simulate recovery</button>
                    </div>
                  )}
                  {browsing ? (
                    cached && <Library key={generation} selected={selected} choose={pick} />
                  ) : (
                    <>
                      <header>
                        <h2>Recent activity</h2>
                        <button onClick={() => go('Activity')}>
                          View all <ArrowUpRight />
                        </button>
                      </header>
                      {cached && (
                        <>
                          <div className="row headings">
                            Item<span>When</span>
                          </div>
                          <div className="row">
                            <RefreshCw className="sync" />
                            Semester synced<span>{time}</span>
                          </div>
                          {files.map((f) => (
                            <Row
                              key={f.id}
                              item={f}
                              active={selected === f.id}
                              choose={() => select(f.id)}
                            />
                          ))}
                        </>
                      )}
                    </>
                  )}
                </>
              )}
            </article>
            {item && (
              <Toolbar
                show={timeline}
                preview={() => (timeline ? reveal(item.id) : commands(true))}
              />
            )}
          </>
        )}
      </main>
      {entry ? (
        <EventDetails entry={entry} close={dismiss} paused={paused} />
      ) : (
        item && <Inspector preview={browsing} item={item} close={dismiss} />
      )}
      <dialog ref={dialog} aria-label={source ? 'Source preview' : 'Commands'}>
        <header>
          <h2>{browser ? 'Brightspace' : source ? item?.name : 'Commands'}</h2>
          <button aria-label="Close" onClick={() => dialog.current?.close()}>
            <X />
          </button>
        </header>
        {browser ? (
          <p>Sample browser session. No live Brightspace page is opened.</p>
        ) : source ? (
          <p>
            Fall 2026 › {item?.course} › {item?.module}
            <br />
            This sample file has no live Brightspace link.
          </p>
        ) : (
          <>
            <input
              aria-label="Search files"
              placeholder={demo ? 'Search course outlines' : 'Search sample files or courses'}
              value={query}
              onChange={(e) => search(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && demo)
                  dialog.current?.querySelector<HTMLButtonElement>('.result')?.click();
                if (e.key === 'Enter' && results.length) select(results[0].id);
                if (e.key === 'ArrowDown')
                  dialog.current?.querySelector<HTMLButtonElement>('.result')?.focus();
              }}
            />
            {results.map((f) => (
              <button
                className="result"
                key={f.id}
                onClick={() => select(f.id)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown')
                    (e.currentTarget.nextElementSibling as HTMLElement)?.focus();
                  if (e.key === 'ArrowUp')
                    (e.currentTarget.previousElementSibling as HTMLElement)?.focus();
                }}
              >
                <Mark item={f} />
                {f.name}
              </button>
            ))}
            {demo ? (
              sync.data.saved?.courses.flatMap((course) =>
                [course, ...course.entries]
                  .filter((entry) => entry.title.toLowerCase().includes(query.toLowerCase()))
                  .map((entry) => (
                    <button
                      className="result"
                      key={course.courseId + ('key' in entry ? entry.key : '')}
                      onKeyDown={(e) => {
                        if (e.key === 'ArrowDown')
                          (e.currentTarget.nextElementSibling as HTMLElement)?.focus();
                        if (e.key === 'ArrowUp')
                          (e.currentTarget.previousElementSibling as HTMLElement)?.focus();
                      }}
                      onClick={() => {
                        dialog.current?.close();
                        go('Library');
                        requestAnimationFrame(() => {
                          const row = document.getElementById(
                            'key' in entry ? course.courseId + entry.key : course.courseId,
                          );
                          if (row?.parentElement instanceof HTMLDetailsElement)
                            row.parentElement.open = true;
                          row?.focus();
                        });
                      }}
                    >
                      {entry.title}
                    </button>
                  )),
              )
            ) : (
              <>
                {!results.length && <p>No matching files</p>}
                <p>Sample data only. Use ↑ ↓ to navigate and Esc to dismiss.</p>
              </>
            )}
          </>
        )}
      </dialog>
    </>
  );
}
const root = createRoot(document.getElementById('root')!);
root.render(<p role="status">Opening…</p>);
Promise.all([getStatus(), getAppMode()]).then(([status, appMode]) =>
  root.render(<Home status={status} appMode={appMode} />),
);
