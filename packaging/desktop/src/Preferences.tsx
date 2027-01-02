import { useState, useEffect, useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { AppMode } from './Companion';
import {
  Power,
  Copy,
  Monitor,
  Play,
  SquareDashed,
  RefreshCw,
  ArrowUpRight,
  ChevronRight,
  ChevronUp,
  SquareTerminal,
  Plug,
  Clock,
  Lock,
  Pause,
  Bug,
  type LucideIcon,
} from 'lucide-react';

export function Tabs({
  labels,
  value,
  change,
}: {
  labels: string[];
  value: string;
  change: (s: string) => void;
}) {
  return (
    <div className="tabs">
      {labels.map((label) => (
        <button key={label} aria-pressed={label === value} onClick={() => change(label)}>
          {label}
        </button>
      ))}
    </div>
  );
}

const background = 'Keep running when the window closes';

type AnalyticsState = { configured: boolean; enabled: boolean };
type SyncSemester = { semesterId: string; title: string };
type SyncScheduleState = {
  owner: 'companion' | 'chrome' | 'unsupported';
  handedOver: boolean;
  semesterId: string | null;
  enabledAt: number | null;
  lastAttemptAt: number | null;
  unsupported: boolean;
  semesters: SyncSemester[];
};
type ControlsState = {
  analytics: AnalyticsState | null;
  allowTemporaryExports: boolean | null;
  syncSchedule: SyncScheduleState | null;
};
type UpdateResult = {
  status: string;
  currentVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  message: string;
};

export function usePreferences(appMode: AppMode, controlsOwner: boolean) {
  const isolated = appMode !== 'fixture';
  const production = appMode === 'production';
  const [theme, setTheme] = useState('Dark');
  const [flags, setFlags] = useState<Record<string, boolean>>({
    'Launch at sign-in': !isolated,
    [background]: !isolated,
  });
  const [busy, setBusy] = useState(false);
  const [backgroundReady, setBackgroundReady] = useState(!isolated);
  const [startupReady, setStartupReady] = useState(appMode === 'fixture');
  const [error, setError] = useState('');
  const [controls, setControls] = useState<ControlsState | null>(null);
  const [controlsBusy, setControlsBusy] = useState(false);
  const [controlsMessage, setControlsMessage] = useState('');
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateResult | null>(null);
  const [updateError, setUpdateError] = useState('');
  const controlsReadGen = useRef(0);
  const controlsWriteActive = useRef(false);

  useEffect(() => {
    if (!isolated) return;
    invoke<boolean>('background_state').then(
      (enabled) => {
        setFlags((current) => ({ ...current, [background]: enabled }));
        setBackgroundReady(true);
      },
      () => setError('Background preference unavailable.'),
    );
  }, [isolated]);

  useEffect(() => {
    if (!production) return;
    invoke<boolean>('startup_state').then(
      (enabled) => {
        setFlags((current) => ({ ...current, 'Launch at sign-in': enabled }));
        setStartupReady(true);
      },
      () => setError('Startup preference unavailable.'),
    );
  }, [production]);

  const refreshControls = useCallback(async () => {
    if (!controlsOwner || controlsWriteActive.current) return;
    const id = ++controlsReadGen.current;
    try {
      const next = await invoke<ControlsState>('controls_state');
      if (id !== controlsReadGen.current || controlsWriteActive.current) return;
      setControls(next);
      setControlsMessage('');
    } catch {
      if (id !== controlsReadGen.current || controlsWriteActive.current) return;
      setControls(null);
      setControlsMessage('Companion controls are unavailable. Cached files remain readable.');
    }
  }, [controlsOwner]);

  useEffect(() => {
    if (!controlsOwner) return;
    void refreshControls();
  }, [controlsOwner, refreshControls]);

  async function updateBackground() {
    if (busy) return;
    setBusy(true);
    const enabled = !flags[background];
    try {
      await invoke('set_background', { enabled });
      setFlags((current) => ({ ...current, [background]: enabled }));
      setError('');
    } catch {
      setError('Could not change background mode.');
    } finally {
      setBusy(false);
    }
  }

  async function updateStartup() {
    if (!production || busy || !startupReady) return;
    setBusy(true);
    const enabled = !flags['Launch at sign-in'];
    try {
      await invoke('set_startup', { enabled });
      setFlags((current) => ({ ...current, 'Launch at sign-in': enabled }));
      setError('');
    } catch {
      setError('Could not change Launch at sign-in.');
    } finally {
      setBusy(false);
    }
  }

  async function updateAnalytics() {
    if (!controlsOwner || controlsWriteActive.current || !controls?.analytics?.configured) return;
    const enabled = !controls.analytics.enabled;
    controlsWriteActive.current = true;
    controlsReadGen.current++;
    setControlsBusy(true);
    try {
      const next = await invoke<ControlsState>('set_analytics', { enabled });
      setControls((current) => ({
        analytics: next.analytics ?? current?.analytics ?? null,
        allowTemporaryExports: current?.allowTemporaryExports ?? null,
        syncSchedule: current?.syncSchedule ?? null,
      }));
      setControlsMessage(
        enabled
          ? 'Usage reports enabled. Counts are sent after each UTC day ends.'
          : 'Usage reports turned off. Unsent counts and the installation ID were deleted.',
      );
    } catch {
      setControlsMessage('Could not update usage reporting.');
    } finally {
      controlsWriteActive.current = false;
      setControlsBusy(false);
    }
  }

  async function updateExports() {
    if (
      !controlsOwner ||
      controlsWriteActive.current ||
      controls?.allowTemporaryExports === null ||
      !controls
    )
      return;
    const enabled = !controls.allowTemporaryExports;
    controlsWriteActive.current = true;
    controlsReadGen.current++;
    setControlsBusy(true);
    try {
      const next = await invoke<ControlsState>('set_exports', { enabled });
      setControls((current) => ({
        analytics: current?.analytics ?? null,
        allowTemporaryExports: next.allowTemporaryExports ?? current?.allowTemporaryExports ?? null,
        syncSchedule: current?.syncSchedule ?? null,
      }));
      setControlsMessage(
        enabled
          ? 'Temporary plaintext exports enabled (15-minute expiry).'
          : 'Temporary plaintext exports disabled and cleared.',
      );
    } catch {
      setControlsMessage('Could not update temporary export setting.');
    } finally {
      controlsWriteActive.current = false;
      setControlsBusy(false);
    }
  }

  async function updateSyncSchedule(semesterId: string | null) {
    if (
      !controlsOwner ||
      controlsWriteActive.current ||
      !controls?.syncSchedule?.handedOver ||
      controls.syncSchedule.unsupported
    )
      return;
    controlsWriteActive.current = true;
    controlsReadGen.current++;
    setControlsBusy(true);
    try {
      const next = await invoke<ControlsState>('set_sync_schedule', { semesterId });
      const ack = next.syncSchedule;
      if (!ack || ack.owner !== 'companion' || !ack.handedOver || ack.unsupported || ack.semesterId !== semesterId) {
        throw new Error('Unconfirmed sync schedule update');
      }
      setControls((current) => ({
        analytics: current?.analytics ?? null,
        allowTemporaryExports: current?.allowTemporaryExports ?? null,
        syncSchedule: ack,
      }));
      setControlsMessage(
        semesterId
          ? 'Automatic catalog sync updated.'
          : 'Automatic catalog sync turned off.',
      );
    } catch {
      setControlsMessage('Could not update automatic catalog sync.');
    } finally {
      controlsWriteActive.current = false;
      setControlsBusy(false);
    }
  }

  async function runUpdateCheck() {
    if (!controlsOwner || updateBusy) return;
    setUpdateBusy(true);
    setUpdateError('');
    try {
      const result = await invoke<UpdateResult>('check_update');
      setUpdateResult(result);
    } catch {
      setUpdateResult(null);
      setUpdateError('Could not check for updates.');
    } finally {
      setUpdateBusy(false);
    }
  }

  async function openSetupGuide() {
    try {
      await invoke('open_setup_guide');
    } catch {
      setUpdateError('Could not open the setup guide.');
    }
  }

  async function quit() {
    try {
      await invoke('quit_preview');
    } catch {
      setError(production ? 'Could not quit the app.' : 'Could not quit the preview.');
    }
  }
  useEffect(() => {
    const system = matchMedia('(prefers-color-scheme: light)');
    function apply() {
      const root = document.documentElement;
      root.classList.toggle('light', theme === 'Light' || (theme === 'System' && system.matches));
      root.classList.toggle('still', !!flags['Reduce motion']);
      root.classList.toggle('solid', !!flags['Reduce transparency']);
    }
    apply();
    system.addEventListener('change', apply);
    return () => system.removeEventListener('change', apply);
  }, [theme, flags]);
  return {
    appMode,
    controlsOwner,
    theme,
    setTheme,
    flags,
    setFlags,
    isolated,
    production,
    busy,
    backgroundReady,
    startupReady,
    error,
    controls,
    controlsBusy,
    controlsMessage,
    refreshControls,
    updateAnalytics,
    updateExports,
    updateSyncSchedule,
    updateBusy,
    updateResult,
    updateError,
    runUpdateCheck,
    openSetupGuide,
    updateBackground,
    updateStartup,
    quit,
  };
}

type PauseProps = {
  paused: boolean;
  toggle: () => void;
  pauseDisabled: boolean;
  retrievalStatus?: string;
  pauseMessage?: string;
  liveVersion?: string;
};
export function SettingsPage({
  prefs,
  paused,
  toggle,
  pauseDisabled,
  retrievalStatus,
  pauseMessage,
  liveVersion,
}: { prefs: ReturnType<typeof usePreferences> } & PauseProps) {
  const [tab, change] = useState('General');
  const [checked, check] = useState(false);
  const [syncChoice, setSyncChoice] = useState('');
  const {
    theme,
    setTheme,
    flags,
    setFlags,
    isolated,
    production,
    controlsOwner,
    busy,
    error,
    controls,
    controlsBusy,
    controlsMessage,
    updateAnalytics,
    updateExports,
    updateSyncSchedule,
    updateBusy,
    updateResult,
    updateError,
    runUpdateCheck,
    openSetupGuide,
    updateBackground,
    updateStartup,
    quit,
  } = prefs;
  useEffect(() => {
    if ((tab === 'Privacy' || tab === 'Sync & retrieval') && controlsOwner) void prefs.refreshControls();
  }, [tab, controlsOwner, prefs.refreshControls]);
  function option(Icon: LucideIcon, label: string) {
    const pause = label === 'Pause retrieval';
    const nativeBackground = isolated && label === background;
    const nativeStartup = isolated && label === 'Launch at sign-in';
    return (
      <button
        className="setting"
        role="switch"
        aria-checked={pause ? paused : !!flags[label]}
        disabled={
          pause
            ? pauseDisabled
            : nativeBackground
              ? busy || !prefs.backgroundReady
              : nativeStartup
                ? !production || busy || !prefs.startupReady
                : false
        }
        onClick={() => {
          if (nativeBackground) return updateBackground();
          if (nativeStartup) return updateStartup();
          if (pause) return toggle();
          setFlags({ ...flags, [label]: !flags[label] });
        }}
      >
        <Icon />
        {label}
        <span className="switch" />
      </button>
    );
  }
  const analyticsState = controls?.analytics ?? null;
  const exportsState = controls?.allowTemporaryExports ?? null;
  const syncState = controls?.syncSchedule ?? null;
  const syncSemesters = syncState?.semesters ?? [];
  const syncActive = Boolean(
    syncState?.handedOver && !syncState.unsupported && syncState.semesterId !== null,
  );
  const activeTermTitle =
    syncState?.semesterId !== null && syncState?.semesterId !== undefined
      ? (syncSemesters.find((s) => s.semesterId === syncState.semesterId)?.title ??
        'Previously selected semester')
      : null;
  const displayedSyncTerm =
    syncState?.semesterId ??
    (syncSemesters.some((s) => s.semesterId === syncChoice)
      ? syncChoice
      : (syncSemesters[0]?.semesterId ?? ''));
  const syncOptions =
    syncState?.semesterId && !syncSemesters.some((s) => s.semesterId === syncState.semesterId)
      ? [{ semesterId: syncState.semesterId, title: 'Previously selected semester' }, ...syncSemesters]
      : syncSemesters;
  return (
    <article className="preferences">
      <h1>Settings</h1>
      <Tabs
        labels={['General', 'Sync & retrieval', 'Privacy', 'Advanced']}
        value={tab}
        change={change}
      />
      {tab === 'General' && (
        <>
          <h2>Startup</h2>
          {option(Power, 'Launch at sign-in')}
          {isolated && !production && (
            <p>Launch at sign-in is available in the installed app.</p>
          )}
          {option(Copy, background)}
          {isolated && (
            <div className="setting setting-meta">
              <small role="status">
                {error ||
                  (!prefs.backgroundReady && 'Checking background mode…') ||
                  (flags[background] ? 'Background on · Use the tray to reopen' : 'Background off')}
              </small>
              <button className="outline" disabled={busy} onClick={quit}>
                {production ? 'Quit' : 'Quit preview'}
              </button>
            </div>
          )}
          <h2>Appearance</h2>
          <label className="setting">
            <Monitor />
            Theme
            <select value={theme} onChange={(e) => setTheme(e.target.value)}>
              {['System', 'Dark', 'Light'].map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          {option(Play, 'Reduce motion')}
          {option(SquareDashed, 'Reduce transparency')}
          <h2>Updates</h2>
          <div className="setting">
            <RefreshCw />
            <div>
              Brightspace Context
              <small role="status">
                {controlsOwner
                  ? updateBusy
                    ? 'Checking for updates…'
                    : updateError ||
                      updateResult?.message ||
                      (liveVersion ? 'Version ' + liveVersion : 'Version unavailable')
                  : isolated
                    ? liveVersion
                      ? 'Version ' + liveVersion + ' · Managed by owning window'
                      : 'Update checks require the owning app'
                    : checked
                      ? 'Sample build is up to date'
                      : 'Version 0.10.1.8 · Local build'}
              </small>
            </div>
            {controlsOwner && updateResult?.updateAvailable && (
              <button className="outline" onClick={openSetupGuide}>
                Open setup guide <ArrowUpRight />
              </button>
            )}
            <button
              className="outline"
              disabled={isolated ? !controlsOwner || updateBusy : false}
              onClick={() => (controlsOwner ? void runUpdateCheck() : check(true))}
            >
              {updateBusy ? 'Checking…' : 'Check for updates'}
            </button>
          </div>
        </>
      )}
      {tab === 'Sync & retrieval' && (
        <>
          {controlsOwner ? (
            <>
              <h2>Automatic catalog sync</h2>
              <label className="setting">
                <Clock />
                Semester
                <select
                  aria-label="Automatic sync semester"
                  value={displayedSyncTerm}
                  disabled={
                    controlsBusy ||
                    !syncState?.handedOver ||
                    syncState.unsupported ||
                    (!syncActive && !syncOptions.length)
                  }
                  onChange={(e) => {
                    const next = e.target.value;
                    setSyncChoice(next);
                    if (syncActive) void updateSyncSchedule(next || null);
                  }}
                >
                  {syncActive && <option value="">Off</option>}
                  {!syncOptions.length && <option value="">No semesters discovered</option>}
                  {syncOptions.map((term) => (
                    <option key={term.semesterId} value={term.semesterId}>
                      {term.title}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="setting"
                role="switch"
                aria-checked={syncActive}
                disabled={
                  controlsBusy ||
                  !syncState?.handedOver ||
                  syncState.unsupported ||
                  (!syncActive && !displayedSyncTerm)
                }
                onClick={() => void updateSyncSchedule(syncActive ? null : displayedSyncTerm)}
              >
                <Clock />
                Sync automatically
                <span className="switch" />
              </button>
              <p role="status">
                {syncState === null
                  ? 'Automatic sync settings unavailable.'
                  : syncState.unsupported
                    ? 'Automatic sync schedule uses a newer format. Existing settings were preserved.'
                    : !syncState.handedOver
                      ? 'Open or update Chrome to hand over automatic sync scheduling. Only one scheduler runs per profile.'
                      : syncActive
                        ? 'Syncs ' +
                          activeTermTitle +
                          ' every 6 hours via paired Chrome. Queues work if Chrome is offline. No files are downloaded.'
                        : syncOptions.length
                          ? 'Off. Choose a semester and turn on Sync automatically to refresh every 6 hours. No files are downloaded.'
                          : 'Off. Refresh semesters in Chrome or run a catalog sync first.'}
              </p>
              {controlsMessage && <p role="status">{controlsMessage}</p>}
            </>
          ) : isolated ? (
            <>
              <h2>Automatic catalog sync</h2>
              <p>Automatic sync settings are managed by the owning desktop window.</p>
            </>
          ) : (
            <>
              <h2>Fall 2026</h2>
              {option(Clock, 'Sync automatically')}
            </>
          )}
          {retrievalStatus ? (
            <div className="setting" role="status">
              <Pause />
              {retrievalStatus}
            </div>
          ) : (
            option(Pause, 'Pause retrieval')
          )}
          {pauseMessage && <p role="status">{pauseMessage}</p>}
          <p>Pausing retrieval keeps cached files available.</p>
        </>
      )}
      {tab === 'Privacy' && (
        <>
          <h2>Usage reporting</h2>
          {controlsOwner ? (
            <>
              <button
                className="setting"
                role="switch"
                aria-checked={analyticsState?.enabled === true}
                disabled={controlsBusy || !analyticsState?.configured}
                onClick={() => void updateAnalytics()}
              >
                <Lock />
                Share daily usage totals
                <span className="switch" />
              </button>
              <p role="status">
                {analyticsState === null
                  ? 'Usage reporting status unavailable.'
                  : analyticsState.configured
                    ? analyticsState.enabled
                      ? 'On. Counts are sent after each UTC day ends.'
                      : 'Off. No usage reports are collected or sent.'
                    : 'Reporting is unavailable in this setup. No usage reports are collected or sent.'}
              </p>
              <h2>Temporary plaintext exports</h2>
              <button
                className="setting"
                role="switch"
                aria-checked={exportsState === true}
                disabled={controlsBusy || exportsState === null}
                onClick={() => void updateExports()}
              >
                <Lock />
                Allow temporary plaintext exports
                <span className="switch" />
              </button>
              <p>
                {exportsState === null
                  ? 'Export setting unavailable.'
                  : 'Compatibility only. Creates unencrypted local copies that expire after 15 minutes and are removed on normal shutdown. The persistent cache stays encrypted.'}
              </p>
              {controlsMessage && <p role="status">{controlsMessage}</p>}
            </>
          ) : isolated ? (
            <>
              <p>Privacy and export settings are managed by the owning desktop window.</p>
              <p>Plaintext exports remain off by default.</p>
            </>
          ) : (
            <>
              {option(Lock, 'Share daily usage totals')}
              <p>This preview sends no data. Plaintext exports are disabled.</p>
            </>
          )}
        </>
      )}
      {tab === 'Advanced' && (
        <>
          <h2>Diagnostics</h2>
          {option(Bug, 'Verbose diagnostics')}
          <p>Preview settings reset when you reload. No system preferences or logs are changed.</p>
        </>
      )}
    </article>
  );
}

export function Integrations({
  mode,
  time,
  recover,
  open,
  configured,
  configure,
}: {
  mode: string;
  time: string;
  recover: () => void;
  open: () => void;
  configured: boolean;
  configure: () => void;
}) {
  const [expanded, expand] = useState('Google Chrome');
  const [checked, check] = useState(false);
  const [pairing, pair] = useState(false);
  const disconnected = ['offline', 'unpaired'].includes(mode);
  const status = disconnected ? (mode === 'offline' ? 'Offline' : 'Unpaired') : 'Connected';
  function row(name: string, description: string, status: string, content: React.ReactNode) {
    const active = expanded === name;
    return (
      <div className="connection">
        <button
          className="setting"
          aria-expanded={active}
          onClick={() => expand(active ? '' : name)}
        >
          {name === 'Google Chrome' ? <i /> : name === 'Codex' ? <SquareTerminal /> : <Plug />}
          <div>
            {name}
            <small>{description}</small>
          </div>
          <span className={status === 'Connected' ? 'online' : ''}>{status}</span>
          {active ? <ChevronUp /> : <ChevronRight />}
        </button>
        {active && <section>{content}</section>}
      </div>
    );
  }
  return (
    <article className="preferences integrations">
      <header>
        <div>
          <h1>Integrations</h1>
          <p>Manage your browser and AI clients.</p>
        </div>
        <button className="outline" onClick={() => check(true)}>
          <RefreshCw />
          Check connections
        </button>
      </header>
      {checked && (
        <p role="status">
          Sample check · Chrome {status.toLowerCase()} ·{' '}
          {mode === 'signin' ? 'Sign-in required · ' : ''}Codex{' '}
          {configured ? 'configured' : 'restart required'}
        </p>
      )}
      <h2>Browser</h2>
      {row(
        'Google Chrome',
        'Brightspace Catalog · 0.10.1.4',
        status,
        <>
          <dl>
            <dt>Brightspace session</dt>
            <dd>
              {disconnected ? 'Unknown' : mode === 'signin' ? 'Sign-in required' : 'Signed in'}
            </dd>
            <dt>Last semester sync</dt>
            <dd>{['empty', 'loading'].includes(mode) ? 'Unavailable' : time}</dd>
          </dl>
          <div className="actions">
            <button className="outline" onClick={open}>
              Open Brightspace <ArrowUpRight />
            </button>
            {disconnected || mode === 'signin' ? (
              <button onClick={recover}>Simulate recovery</button>
            ) : (
              <button onClick={() => pair(!pairing)}>Pair another browser</button>
            )}
          </div>
          {pairing && (
            <p>
              In Chrome, open Brightspace Catalog and choose Pair. This preview does not request a
              pairing code.
            </p>
          )}
        </>,
      )}
      <h2>AI clients</h2>
      {row(
        'Codex',
        'Local MCP server',
        configured ? 'Configured' : 'Restart required',
        <>
          <p>
            {configured
              ? 'Registration is configured. A running client may need a restart.'
              : 'Restart Codex to load the sample registration.'}
          </p>
          <button className="outline" onClick={configure}>
            {configured ? 'Simulate registration' : 'Simulate restart'}
          </button>
        </>,
      )}
      {row(
        'Manual MCP setup',
        'Connect another compatible client',
        '',
        <p>
          Choose a local stdio server in your client, select the installed Brightspace Context MCP
          launcher and restart the client. This preview does not register a server.
        </p>,
      )}
    </article>
  );
}
