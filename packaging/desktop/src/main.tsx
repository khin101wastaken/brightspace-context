import { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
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
import { useWorkspace } from './useWorkspace';
import {
  buildLibraryModel,
  deriveHomeSummary,
  projectActivity,
  reconcileSelection,
} from './live-workspace.mjs';
import {
  LiveActivity,
  LiveCommandResults,
  LiveEventDetails,
  LiveHome,
  LiveInspector,
  LiveLibrary,
  LiveToolbar,
  type LiveActivityEntry,
  type LiveDocItem,
} from './LiveWorkspace';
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
  openHelp,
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
  openHelp: () => void;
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
      <button aria-label="Commands" title="Commands (Ctrl+K)" onClick={commands}>
        <Search />
        <span>Commands</span>
        <kbd>Ctrl K</kbd>
      </button>
      <button
        aria-label="Home"
        title="Home"
        aria-current={page === 'Home' ? 'page' : undefined}
        onClick={() => go('Home')}
      >
        <House />
        <span>Home</span>
      </button>
      <button
        aria-label="Library"
        title="Library"
        aria-current={page === 'Library' ? 'page' : undefined}
        onClick={() => go('Library')}
      >
        <Folder />
        <span>Library</span>
      </button>
      <button
        aria-label="Activity"
        title="Activity"
        aria-current={page === 'Activity' ? 'page' : undefined}
        onClick={() => go('Activity')}
      >
        <Activity />
        <span>Activity</span>
      </button>
      <button
        aria-label="Integrations"
        title="Integrations"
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
        title="Settings"
        aria-current={page === 'Settings' ? 'page' : undefined}
        onClick={() => go('Settings')}
      >
        <Settings />
        <span>Settings</span>
      </button>
      <button aria-label="Help" title="Help — Setup guide" onClick={openHelp}>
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
  const isProduction = appMode === 'production';
  const demo = !!status && 'session' in status && status.session !== 'unknown';
  const initialPage: Page = isProduction
    ? status && 'connectionState' in status && status.connectionState !== 'unpaired'
      ? 'Home'
      : 'Integrations'
    : status
      ? 'Integrations'
      : 'Home';
  const [page, navigate] = useState<Page>(initialPage);
  const titleSuffix =
    isProduction ? '' : demo ? ' (local demo)' : ' (fixtures)';
  useEffect(() => {
    document.title = 'Brightspace Context — ' + page + titleSuffix;
  }, [page, titleSuffix]);
  const workspace = useWorkspace(isProduction);
  const workspaceConnStatus = useMemo(
    () =>
      isProduction && workspace.snapshot
        ? {
            connectionState: workspace.snapshot.connectionState,
            version: workspace.snapshot.version,
            startedAt: workspace.snapshotStartedAt,
          }
        : null,
    [isProduction, workspace.snapshot, workspace.snapshotStartedAt],
  );
  const observe =
    !demo && !!status && 'ownership' in status && status.ownership === 'owned' &&
    (page === 'Settings' || page === 'Activity' || page === 'Home' || page === 'Library');
  const retrieval = useRetrieval(demo, observe);
  const live = useCompanion(
    status,
    demo ? retrieval.paused : null,
    appMode,
    workspaceConnStatus,
    isProduction ? () => workspace.refresh(true) : undefined,
  );
  const sync = useDemoCatalog(demo, live?.loading ?? false);
  const [liveDocId, setLiveDocId] = useState<string | null>(null);
  const [liveEventId, setLiveEventId] = useState<string | null>(null);
  const [liveHomeEventId, setLiveHomeEventId] = useState<string | null>(null);
  const [revealNotice, setRevealNotice] = useState<string | null>(null);
  const [forcedExpand, setForcedExpand] = useState<string[]>([]);
  const [copyFeedback, setCopyFeedback] = useState('');
  const liveModel = useMemo(
    () =>
      isProduction
        ? buildLibraryModel(workspace.snapshot, workspace.selectedSemesterId)
        : null,
    [isProduction, workspace.snapshot, workspace.selectedSemesterId],
  );
  const liveActivityEntries: LiveActivityEntry[] = useMemo(
    () =>
      isProduction && liveModel
        ? projectActivity(workspace.snapshot, liveModel, {
            paused:
              retrieval.paused === true ||
              (retrieval.paused === null && workspace.snapshot?.automaticRetrieval === false),
            chromeConnected: live?.chrome === 'Connected',
          })
        : [],
    [isProduction, liveModel, workspace.snapshot, retrieval.paused, live?.chrome],
  );
  const liveHomeSummary = useMemo(
    () =>
      isProduction && liveModel
        ? deriveHomeSummary(workspace.snapshot, liveModel, liveActivityEntries)
        : null,
    [isProduction, liveModel, workspace.snapshot, liveActivityEntries],
  );
  useEffect(() => {
    if (!isProduction || !liveModel) return;
    setLiveDocId((current) => reconcileSelection(liveModel, current));
  }, [isProduction, liveModel]);
  useEffect(() => {
    if (!isProduction) return;
    setLiveEventId((current) =>
      current && liveActivityEntries.some((entry) => entry.id === current) ? current : null,
    );
    setLiveHomeEventId((current) =>
      current && liveActivityEntries.some((entry) => entry.id === current) ? current : null,
    );
  }, [isProduction, liveActivityEntries]);
  useEffect(() => {
    setCopyFeedback('');
  }, [liveDocId, liveEventId, page]);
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
  const paused = live
    ? retrieval.paused === true ||
      (isProduction && retrieval.paused === null && workspace.snapshot?.automaticRetrieval === false)
    : samplePaused;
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
  const home = page === 'Home',
    browsing = page === 'Library',
    timeline = page === 'Activity';
  const liveSelectedEvent =
    isProduction && timeline ? liveActivityEntries.find((e) => e.id === liveEventId) ?? null : null;
  const liveSelectedDoc: LiveDocItem | null = isProduction && liveModel
    ? timeline
      ? (liveSelectedEvent?.item ?? null)
      : (liveDocId ? (liveModel.allItemsById.get(liveDocId) ?? null) : null)
    : null;
  const cached = !isProduction && !demo && mode !== 'loading' && mode !== 'empty';
  const selected = isProduction
    ? timeline
      ? liveEventId
      : liveDocId
    : !cached
      ? null
      : home
        ? state.selected
        : browsing
          ? fileId
          : timeline
            ? eventId
            : null;
  const entry = !isProduction && timeline ? history.find((e) => e.id === selected) : undefined;
  const item: FileItem | null | undefined = !isProduction
    ? entry
      ? target(entry.id)
      : library.find((f) => f.id === selected)
    : undefined;
  const [browser, showBrowser] = useState(false);
  const [helpNotice, setHelpNotice] = useState(false);
  function go(next: Page) {
    if (next !== 'Activity') {
      setLiveEventId(null);
    }
    if (next !== 'Home') {
      setLiveHomeEventId(null);
    }
    if (next !== 'Home' && next !== 'Library') {
      setLiveDocId(null);
    }
    if (next !== 'Library') {
      setRevealNotice(null);
    }
    navigate(next);
  }
  function reveal(id: string) {
    pick(id);
    reset((n) => n + 1);
    go('Library');
    requestAnimationFrame(() => document.getElementById(id)?.focus());
  }
  function revealLive(
    selectionId: string | null,
    expandIds: string[] = [],
    focusId?: string,
    isOrphan = false,
  ) {
    setLiveEventId(null);
    setLiveHomeEventId(null);
    setRevealNotice(
      !selectionId && !focusId
        ? "This file isn't in the current semester catalog or local cache."
        : null,
    );
    const nextExpand = isOrphan
      ? ['__orphan__', ...expandIds]
      : expandIds.length
        ? expandIds
        : ['__clear__'];
    setForcedExpand(nextExpand);
    setLiveDocId(selectionId);
    navigate('Library');
    const targetId = focusId || selectionId;
    if (targetId) {
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const el = document.getElementById(targetId);
          if (el) {
            el.scrollIntoView({ block: 'nearest' });
            el.focus();
            if (isOrphan) {
              setRevealNotice('Showing cached copy outside the current semester catalog.');
            }
          } else if (isOrphan) {
            const orphanGroup = document.getElementById('orphan-cached-group');
            if (orphanGroup) {
              orphanGroup.scrollIntoView({ block: 'nearest' });
              orphanGroup.focus();
              setRevealNotice(
                "Cached documents are outside the current semester catalog, and this file wasn't found.",
              );
            } else {
              setRevealNotice("This cached file isn't available in the current Library view.");
            }
          } else if (selectionId) {
            setRevealNotice("This file isn't in the current semester catalog.");
          }
        }),
      );
    }
  }
  async function copyLiveLink(url: string | null) {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopyFeedback('Copied');
    } catch {
      setCopyFeedback('Copy failed');
    }
  }
  useEffect(() => {
    if (!selected) return;
    const domId = isProduction && timeline ? `activity-${selected}` : selected;
    const row = document.getElementById(domId);
    if (!row) return;
    const observer = new ResizeObserver(() => row.scrollIntoView({ block: 'nearest' }));
    observer.observe(row.closest('article')!);
    return () => observer.disconnect();
  }, [page, selected, generation, isProduction, timeline]);
  const dialog = useRef<HTMLDialogElement>(null);
  const lastFocusRef = useRef<HTMLElement | null>(null);
  const skipRestoreFocusRef = useRef(false);
  const [query, search] = useState('');
  const [source, showSource] = useState(false);
  function commands(isSource = false, site = false) {
    lastFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    skipRestoreFocusRef.current = false;
    setHelpNotice(false);
    showBrowser(site);
    showSource(isSource);
    search('');
    dialog.current?.showModal();
    requestAnimationFrame(() => dialog.current?.querySelector('input')?.focus());
  }
  async function openHelp() {
    if (appMode !== 'fixture') {
      try {
        await invoke('open_setup_guide');
        return;
      } catch {
        // Fall through to show setup guide link text without opening Commands.
      }
    }
    lastFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    skipRestoreFocusRef.current = false;
    showBrowser(false);
    showSource(false);
    setHelpNotice(true);
    dialog.current?.showModal();
  }
  function closeDialog(restoreFocus = true) {
    skipRestoreFocusRef.current = !restoreFocus;
    dialog.current?.close();
  }
  function select(id: string) {
    closeDialog(false);
    if (home && files.some((f) => f.id === id)) set(reduce(state, { type: 'select', id }));
    else return reveal(id);
    document.getElementById(id)?.focus();
  }
  function dismiss() {
    if (isProduction) {
      if (timeline) setLiveEventId(null);
      else {
        setLiveDocId(null);
        setLiveHomeEventId(null);
      }
      if (selected) {
        const focusTarget = timeline
          ? `activity-${selected}`
          : home && liveHomeEventId
            ? `home-ev-${liveHomeEventId}`
            : selected;
        document.getElementById(focusTarget)?.focus();
      }
      return;
    }
    if (home) set(reduce(state, { type: 'dismiss' }));
    else if (browsing) pick(null);
    else if (timeline) inspect(null);
    if (selected) document.getElementById(selected)?.focus();
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (document.querySelector('dialog[open]')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        commands();
      } else if (e.key === 'Escape') dismiss();
      else if (
        (cached || isProduction) &&
        ['ArrowDown', 'ArrowUp'].includes(e.key) &&
        !(
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLSelectElement ||
          e.target instanceof HTMLTextAreaElement
        )
      ) {
        const isLiveLibrary = isProduction && browsing;
        const selector = isLiveLibrary
          ? 'article button.folder:not([disabled]), article button.item:not([disabled])'
          : 'article .item:not([disabled])';
        const rows = Array.from(document.querySelectorAll<HTMLButtonElement>(selector)).filter(
          (el) => el.offsetParent !== null,
        );
        if (!rows.length) return;
        e.preventDefault();
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        if (isLiveLibrary) {
          // Use actual keyboard focus in Library and move focus without opening Details.
          let index = rows.indexOf(document.activeElement as HTMLButtonElement);
          if (index < 0) index = delta === 1 ? -1 : rows.length;
          const next = rows[Math.max(0, Math.min(rows.length - 1, index + delta))];
          next.scrollIntoView({ block: 'nearest' });
          next.focus();
          return;
        }
        const domId =
          isProduction && timeline && selected
            ? `activity-${selected}`
            : isProduction && home && liveHomeEventId
              ? `home-ev-${liveHomeEventId}`
              : selected;
        let index = rows.findIndex((r) => r.id === domId);
        if (index < 0) index = delta === 1 ? -1 : rows.length;
        const next = rows[Math.max(0, Math.min(rows.length - 1, index + delta))];
        next.scrollIntoView({ block: 'nearest' });
        next.click();
        next.focus();
      }
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [state, page, selected, isProduction, timeline, browsing, home, liveHomeEventId, cached]);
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
        openHelp={() => void openHelp()}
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
        ) : isProduction && liveModel && liveHomeSummary ? (
          <>
            <article>
              {timeline ? (
                <LiveActivity
                  workspace={workspace}
                  entries={liveActivityEntries}
                  selected={liveEventId}
                  choose={setLiveEventId}
                  paused={paused}
                  toggle={toggle}
                  pauseDisabled={pauseDisabled}
                  retrievalStatus={retrievalStatus}
                  chromeState={live?.chrome ?? 'Unknown'}
                  goIntegrations={() => go('Integrations')}
                />
              ) : browsing ? (
                <LiveLibrary
                  workspace={workspace}
                  model={liveModel}
                  chromeState={live?.chrome ?? 'Unknown'}
                  paused={paused}
                  canResume={!retrievalStatus}
                  resumeDisabled={pauseDisabled}
                  onResumeRetrieval={toggle}
                  goIntegrations={() => go('Integrations')}
                  selected={liveDocId}
                  choose={(id) => {
                    setRevealNotice(null);
                    setLiveDocId(id);
                  }}
                  revealNotice={revealNotice}
                  onDismissRevealNotice={() => setRevealNotice(null)}
                  forcedExpand={forcedExpand}
                  onClearForcedExpand={() => setForcedExpand([])}
                />
              ) : (
                <LiveHome
                  workspace={workspace}
                  home={liveHomeSummary}
                  chromeState={live?.chrome ?? 'Unknown'}
                  paused={paused}
                  canResume={!retrievalStatus}
                  resumeDisabled={pauseDisabled}
                  onResumeRetrieval={toggle}
                  selected={liveDocId}
                  selectedEventId={liveHomeEventId}
                  choose={(id) => {
                    setLiveHomeEventId(null);
                    setLiveDocId(id);
                  }}
                  chooseEvent={(evId, docSelectionId) => {
                    setLiveHomeEventId(evId);
                    setLiveDocId(docSelectionId);
                  }}
                  viewAll={() => go('Activity')}
                  goIntegrations={() => go('Integrations')}
                />
              )}
            </article>
            {liveSelectedDoc && (
              <LiveToolbar
                item={liveSelectedDoc}
                showInLibrary={timeline || home}
                onShowInLibrary={() =>
                  revealLive(
                    liveSelectedDoc.selectionId,
                    liveSelectedDoc.orphan
                      ? []
                      : [`course:${liveSelectedDoc.courseId}`, ...liveSelectedDoc.ancestorModuleIds],
                    liveSelectedDoc.selectionId,
                    liveSelectedDoc.orphan,
                  )
                }
                onRetrieve={
                  liveSelectedDoc.key
                    ? () =>
                        void workspace.requestDocument(
                          liveSelectedDoc.courseId,
                          liveSelectedDoc.key!,
                          false,
                        )
                    : undefined
                }
                retrieveDisabled={
                  workspace.actionBusy || paused || (live?.chrome ?? 'Unknown') !== 'Connected'
                }
                copyFeedback={copyFeedback}
                onCopyLink={() => void copyLiveLink(liveSelectedDoc.sourcePathUrl)}
              />
            )}
          </>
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
      {isProduction && timeline && liveSelectedEvent ? (
        <LiveEventDetails entry={liveSelectedEvent} workspace={workspace} close={dismiss} />
      ) : isProduction && (home || browsing) && liveSelectedDoc ? (
        <LiveInspector
          key={`${liveSelectedDoc.selectionId}:${liveSelectedDoc.sha256 ?? ''}`}
          item={liveSelectedDoc}
          allowPreview={browsing}
          chromeState={live?.chrome ?? 'Unknown'}
          paused={paused}
          workspace={workspace}
          close={dismiss}
        />
      ) : !isProduction && timeline && entry ? (
        <EventDetails entry={entry} close={dismiss} paused={paused} />
      ) : (
        !isProduction && (home || browsing) && item && (
          <Inspector preview={browsing} item={item} close={dismiss} />
        )
      )}
      <dialog
        ref={dialog}
        className={browser || source || helpNotice ? 'info-dialog' : 'commands-dialog'}
        aria-label={
          helpNotice
            ? 'Setup guide'
            : browser
              ? 'Brightspace'
              : source
                ? 'Source preview'
                : 'Commands'
        }
        onClose={() => {
          if (!skipRestoreFocusRef.current) {
            const target = lastFocusRef.current;
            if (target && document.contains(target)) {
              requestAnimationFrame(() => target.focus());
            }
          }
          skipRestoreFocusRef.current = false;
        }}
      >
        <header>
          <h2>
            {helpNotice
              ? 'Setup guide'
              : browser
                ? 'Brightspace'
                : source
                  ? (isProduction ? liveSelectedDoc?.name : item?.name)
                  : 'Commands'}
          </h2>
          <button aria-label="Close" title="Close (Esc)" onClick={() => closeDialog(true)}>
            <X />
          </button>
        </header>
        {helpNotice ? (
          <div className="info-dialog-body">
            <p>
              Open the Brightspace Context setup guide in your browser:
            </p>
            <p className="mono">https://brightspace-context.khin101.chatgpt.site/setup/</p>
          </div>
        ) : browser ? (
          <p className="info-dialog-body">Sample browser session. No live Brightspace page is opened.</p>
        ) : source ? (
          <p className="info-dialog-body">
            {isProduction && liveSelectedDoc ? (
              <>
                {liveSelectedDoc.courseTitle} › {liveSelectedDoc.moduleLabel}
                <br />
                {liveSelectedDoc.sourcePathUrl || 'No Brightspace link available.'}
              </>
            ) : (
              <>
                Fall 2026 › {item?.course} › {item?.module}
                <br />
                This sample file has no live Brightspace link.
              </>
            )}
          </p>
        ) : (
          <>
            <div className="command-input-wrap">
              <input
                aria-label="Search files"
                placeholder={
                  isProduction
                    ? 'Search courses, modules, or files'
                    : demo
                      ? 'Search course outlines'
                      : 'Search sample files or courses'
                }
                value={query}
                onChange={(e) => search(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (isProduction || demo))
                    dialog.current?.querySelector<HTMLButtonElement>('.result')?.click();
                  if (e.key === 'Enter' && !isProduction && results.length) select(results[0].id);
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    dialog.current?.querySelector<HTMLButtonElement>('.result')?.focus();
                  }
                }}
              />
            </div>
            {isProduction && liveModel ? (
              <LiveCommandResults
                model={liveModel}
                query={query}
                onPick={(picked) => {
                  closeDialog(false);
                  revealLive(
                    picked.selectionId,
                    picked.expandModuleIds,
                    picked.selectionId || picked.id,
                    Boolean(picked.selectionId?.startsWith('cache:')),
                  );
                }}
              />
            ) : (
              <div className="command-results">
                {results.map((f) => (
                  <button
                    className="result"
                    key={f.id}
                    onClick={() => select(f.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowDown')
                        (e.currentTarget.nextElementSibling as HTMLElement)?.focus();
                      if (e.key === 'ArrowUp') {
                        const prev = e.currentTarget.previousElementSibling as HTMLElement | null;
                        if (prev) prev.focus();
                        else dialog.current?.querySelector('input')?.focus();
                      }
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
                            if (e.key === 'ArrowUp') {
                              const prev = e.currentTarget.previousElementSibling as HTMLElement | null;
                              if (prev) prev.focus();
                              else dialog.current?.querySelector('input')?.focus();
                            }
                          }}
                          onClick={() => {
                            closeDialog(false);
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
                  !results.length && <p className="command-empty">No matching files</p>
                )}
              </div>
            )}
            <footer className="command-footer">
              {isProduction
                ? 'Use ↑ ↓ to navigate, Enter to open, and Esc to dismiss.'
                : 'Sample data only. Use ↑ ↓ to navigate, Enter to open, and Esc to dismiss.'}
            </footer>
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
