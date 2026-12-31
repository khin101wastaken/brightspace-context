import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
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

export function usePreferences(isolated: boolean) {
  const [theme, setTheme] = useState('Dark');
  const [flags, setFlags] = useState<Record<string, boolean>>({
    'Launch at sign-in': true,
    [background]: !isolated,
  });
  const [busy, setBusy] = useState(false);
  const [backgroundReady, setBackgroundReady] = useState(!isolated);
  const [error, setError] = useState('');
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
  async function quit() {
    try {
      await invoke('quit_preview');
    } catch {
      setError('Could not quit the preview.');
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
    theme,
    setTheme,
    flags,
    setFlags,
    isolated,
    busy,
    backgroundReady,
    error,
    updateBackground,
    quit,
  };
}

type PauseProps = {
  paused: boolean;
  toggle: () => void;
  pauseDisabled: boolean;
  retrievalStatus?: string;
  pauseMessage?: string;
};
export function SettingsPage({
  prefs,
  paused,
  toggle,
  pauseDisabled,
  retrievalStatus,
  pauseMessage,
}: { prefs: ReturnType<typeof usePreferences> } & PauseProps) {
  const [tab, change] = useState('General');
  const [checked, check] = useState(false);
  const { theme, setTheme, flags, setFlags, isolated, busy, error, updateBackground, quit } = prefs;
  function option(Icon: LucideIcon, label: string) {
    const pause = label === 'Pause retrieval';
    const native = isolated && label === background;
    return (
      <button
        className="setting"
        role="switch"
        aria-checked={pause ? paused : !!flags[label]}
        disabled={pause ? pauseDisabled : native && (busy || !prefs.backgroundReady)}
        onClick={() => {
          if (native) return updateBackground();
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
          {option(Copy, background)}
          {isolated && (
            <div className="setting">
              <small role="status">
                {error ||
                  (!prefs.backgroundReady && 'Checking background mode…') ||
                  (flags[background] ? 'Background on · Use the tray to reopen' : 'Background off')}
              </small>
              <button className="outline" disabled={busy} onClick={quit}>
                Quit preview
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
                {checked ? 'Sample build is up to date' : 'Version 0.10.1.8 · Local build'}
              </small>
            </div>
            <button className="outline" onClick={() => check(true)}>
              Check for updates
            </button>
          </div>
        </>
      )}
      {tab === 'Sync & retrieval' && (
        <>
          <h2>Fall 2026</h2>
          {option(Clock, 'Sync automatically')}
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
          {option(Lock, 'Share daily usage totals')}
          <p>This preview sends no data. Plaintext exports are disabled.</p>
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
