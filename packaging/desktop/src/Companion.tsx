import { invoke, isTauri } from '@tauri-apps/api/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, RefreshCw, SquareTerminal } from 'lucide-react';
import { reconcileConnectionState } from './live-workspace.mjs';

export type AppMode = 'fixture' | 'isolated' | 'production';
export type CodexState =
  | 'unknown'
  | 'missing'
  | 'configured'
  | 'conflict'
  | 'restart_required'
  | 'unavailable';

const PAIRING_CODE_RE = /^[a-f0-9]{10}$/;

const codexLabels: Record<CodexState, string> = {
  unknown: 'Unknown',
  missing: 'Not set up',
  configured: 'Configured',
  conflict: 'Conflict',
  restart_required: 'Restart required',
  unavailable: 'Unavailable',
};

const codexDetails: Record<CodexState, string> = {
  unknown: 'Not checked yet',
  missing: 'Not set up · Register to connect Codex',
  configured: 'Configured · Restart Codex if you just updated it',
  restart_required: 'Registered · Quit and reopen Codex to load the connection',
  conflict: 'Existing entry differs · Check Settings → MCP servers in Codex',
  unavailable: 'Status unavailable · Try Check connections',
};

type Health = {
  session: 'unknown' | 'demo' | 'demo-ready' | 'demo-expired';
  ownership: 'owned' | 'existing';
  version: string;
  connectionState: 'connected' | 'unpaired' | 'disconnected';
};
type Result =
  | Health
  | { error: string; connectionState?: 'connected' | 'disconnected' | 'unpaired' };

export async function getAppMode(): Promise<AppMode> {
  if (!isTauri()) return 'fixture';
  try {
    const mode = await invoke<string>('app_mode');
    return mode === 'production' || mode === 'isolated' ? mode : 'fixture';
  } catch {
    return 'fixture';
  }
}

export async function getStatus(): Promise<Result | null> {
  if (!isTauri()) return null;
  try {
    return await invoke<Health | null>('companion_status');
  } catch (reason) {
    const error =
      reason === 'unauthorized'
        ? 'Access denied'
        : reason === 'invalid'
          ? 'Invalid response'
          : 'Unavailable';
    return { error };
  }
}

export type WorkspaceConnectionStatus = {
  connectionState: 'connected' | 'disconnected' | 'unpaired';
  version?: string;
  startedAt: number;
};

export function useCompanion(
  initial: Result | null,
  paused: boolean | null,
  appMode: AppMode = 'isolated',
  workspaceStatus?: WorkspaceConnectionStatus | null,
  onRefreshWorkspace?: () => Promise<unknown>,
) {
  const production = appMode === 'production';
  const [result, set] = useState(initial);
  const resultStartedAtRef = useRef(0);
  const [loading, busy] = useState(false);
  const [checked, mark] = useState(false);
  const [registration, setRegistration] = useState('Unknown');
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [pairingUnavailable, setPairingUnavailable] = useState(false);
  const [codexState, setCodexState] = useState<CodexState>('unknown');
  const [codexBusy, setCodexBusy] = useState(false);
  const pairingGenRef = useRef(0);
  const codexGenRef = useRef(0);
  const codexWriteActiveRef = useRef(false);
  const needsRestartRef = useRef(false);

  const fetchPairingCode = useCallback(async () => {
    if (!production) return;
    const gen = ++pairingGenRef.current;
    try {
      const code = await invoke<string>('pairing_code');
      if (gen !== pairingGenRef.current) return;
      if (typeof code === 'string' && PAIRING_CODE_RE.test(code)) {
        setPairingCode(code);
        setPairingUnavailable(false);
      } else {
        setPairingCode(null);
        setPairingUnavailable(true);
      }
    } catch {
      if (gen !== pairingGenRef.current) return;
      setPairingCode(null);
      setPairingUnavailable(true);
    }
  }, [production]);

  const checkCodexStatus = useCallback(async () => {
    if (!production || codexWriteActiveRef.current) return;
    const gen = ++codexGenRef.current;
    try {
      const state = await invoke<string>('codex_registration', { register: false });
      if (gen !== codexGenRef.current || codexWriteActiveRef.current) return;
      if (state === 'missing') {
        needsRestartRef.current = false;
        setCodexState('missing');
      } else if (state === 'conflict') {
        needsRestartRef.current = false;
        setCodexState('conflict');
      } else if (state === 'configured') {
        setCodexState(needsRestartRef.current ? 'restart_required' : 'configured');
      } else {
        setCodexState('unavailable');
      }
    } catch {
      if (gen !== codexGenRef.current || codexWriteActiveRef.current) return;
      setCodexState('unavailable');
    }
  }, [production]);

  const initialAvailable = Boolean(initial && 'version' in initial);
  useEffect(() => {
    if (!production || !initialAvailable) return;
    void fetchPairingCode();
    void checkCodexStatus();
  }, [production, initialAvailable, fetchPairingCode, checkCodexStatus]);

  useEffect(() => {
    // Recheck the session when a paused worker reconnects.
    if (
      paused !== false ||
      !result ||
      !('session' in result) ||
      result.connectionState !== 'disconnected'
    )
      return;
    void refresh();
  }, [paused]);
  async function checkRegistration(register: boolean) {
    try {
      const state = await invoke<string>('demo_registration', { register });
      setRegistration(
        state === 'configured' ? 'Registered' : state === 'missing' ? 'Not set up' : 'Conflict',
      );
    } catch {
      setRegistration('Unavailable');
    }
  }
  async function register() {
    if (production) {
      if (loading || codexWriteActiveRef.current) return;
      codexWriteActiveRef.current = true;
      codexGenRef.current++;
      setCodexBusy(true);
      try {
        const state = await invoke<string>('codex_registration', { register: true });
        if (state === 'added') {
          needsRestartRef.current = true;
          setCodexState('restart_required');
        } else if (state === 'configured') {
          setCodexState(needsRestartRef.current ? 'restart_required' : 'configured');
        } else if (state === 'conflict') {
          needsRestartRef.current = false;
          setCodexState('conflict');
        } else {
          setCodexState('unavailable');
        }
      } catch {
        setCodexState('unavailable');
      } finally {
        codexWriteActiveRef.current = false;
        setCodexBusy(false);
      }
      return;
    }
    if (loading) return;
    busy(true);
    await checkRegistration(true);
    busy(false);
  }
  async function refresh() {
    if (loading) return;
    busy(true);
    const startedAt = performance.now();
    const [next] = await Promise.all([
      getStatus(),
      production && onRefreshWorkspace ? onRefreshWorkspace().catch(() => null) : Promise.resolve(null),
    ]);
    resultStartedAtRef.current = startedAt;
    set(next ?? { error: 'Unavailable' });
    if (next && 'session' in next && next.session !== 'unknown') {
      await checkRegistration(false);
    } else if (production && next && 'version' in next) {
      await Promise.all([fetchPairingCode(), checkCodexStatus()]);
    } else if (production) {
      pairingGenRef.current++;
      codexGenRef.current++;
      setPairingCode(null);
      setPairingUnavailable(false);
      setCodexState('unavailable');
    } else {
      setRegistration('Unknown');
    }
    busy(false);
    mark(true);
  }
  if (!result) return null;
  const effectiveResult: Result = production
    ? reconcileConnectionState(result, resultStartedAtRef.current, workspaceStatus)
    : result;
  const chrome = paused
    ? 'Paused'
    : 'connectionState' in effectiveResult && effectiveResult.connectionState
      ? { connected: 'Connected', disconnected: 'Disconnected', unpaired: 'Unpaired' }[
          effectiveResult.connectionState
        ]
      : 'Unknown';
  return {
    chrome,
    refresh,
    loading,
    checked,
    result: effectiveResult,
    registration: production ? codexLabels[codexState] : registration,
    register,
    pairingCode: production ? pairingCode : null,
    pairingUnavailable: production && pairingUnavailable,
    codexState: production ? codexState : ('unknown' as CodexState),
    codexBusy: production && codexBusy,
  };
}

export type LiveStatus = NonNullable<ReturnType<typeof useCompanion>>;

export function CompanionPanel({
  live,
  paused,
  appMode = 'isolated',
}: {
  live: LiveStatus;
  paused: boolean;
  appMode?: AppMode;
}) {
  const { result, chrome, refresh, loading, checked } = live;
  const [showPairing, setShowPairing] = useState(false);
  const [copyStatus, setCopyStatus] = useState('');
  const [guideError, setGuideError] = useState('');
  const available = 'version' in result;
  const demo = available && result.session !== 'unknown';
  const production = appMode === 'production';
  const pairingVisible = production && available && (chrome === 'Unpaired' || showPairing);

  useEffect(() => {
    setCopyStatus('');
  }, [live.pairingCode, pairingVisible]);

  async function copyPairingCode() {
    if (!live.pairingCode) return;
    try {
      await navigator.clipboard.writeText(live.pairingCode);
      setCopyStatus('Pairing code copied.');
    } catch {
      setCopyStatus('Select the pairing code to copy it manually.');
    }
  }

  async function openSetupGuide() {
    setGuideError('');
    try {
      await invoke('open_setup_guide');
    } catch {
      setGuideError('Could not open the setup guide.');
    }
  }

  return (
    <article className="preferences integrations">
      <header>
        <div>
          <h1>Integrations</h1>
          <p>
            {demo
              ? 'Isolated demo profile'
              : production
                ? 'Local companion'
                : 'Isolated profile · Read-only status'}
          </p>
        </div>
        <button className="outline" disabled={loading} onClick={refresh}>
          <RefreshCw />
          {loading ? 'Checking…' : 'Check connections'}
        </button>
      </header>
      <h2>Local companion</h2>
      <div className="connection">
        <div className="setting" role="status">
          <SquareTerminal />
          <div>
            Brightspace Context
            <small>{available ? 'Version ' + result.version : 'Status check failed'}</small>
            {available && (
              <small>
                {production
                  ? 'Managed by this app'
                  : result.ownership === 'owned'
                    ? 'Started by this preview'
                    : 'Using existing companion'}
              </small>
            )}
          </div>
          <span className={available ? 'online' : ''}>{available ? 'Running' : result.error}</span>
        </div>
      </div>
      <h2>Browser</h2>
      <div className="connection">
        <div className="setting">
          <i />
          <div>
            Google Chrome
            <small>
              {paused
                ? 'Local demo · Retrieval paused'
                : demo
                  ? result.session === 'demo-ready'
                    ? 'Local demo · Signed in'
                    : result.session === 'demo-expired'
                      ? 'Local demo · Sign-in required'
                      : 'Local demo · Session unknown'
                  : chrome === 'Unpaired'
                    ? 'Pair this browser to connect NYU Brightspace'
                    : chrome === 'Disconnected'
                      ? 'Open Chrome to retrieve course files'
                      : "NYU · Brightspace access hasn't been verified yet."}
            </small>
          </div>
          {production && available && chrome !== 'Unpaired' && (
            <button
              className="outline"
              type="button"
              onClick={() => setShowPairing((current) => !current)}
            >
              {showPairing ? 'Hide pairing code' : 'Pair another browser'}
            </button>
          )}
          <span className={!paused && chrome === 'Connected' ? 'online' : ''}>
            {paused ? 'Paused' : chrome}
          </span>
        </div>
        {pairingVisible && (
          <section>
            <p>
              Open the Brightspace Context extension in Chrome, enter this pairing code, and choose
              Connect.
            </p>
            <div className="pairing-row">
              {live.pairingCode ? (
                <>
                  <code className="pairing-code" aria-label="Pairing code">
                    {live.pairingCode}
                  </code>
                  <button className="outline" type="button" onClick={() => void copyPairingCode()}>
                    <Copy />
                    Copy code
                  </button>
                </>
              ) : (
                <small role="status">
                  {live.pairingUnavailable
                    ? 'Pairing code unavailable. Click Check connections to retry.'
                    : 'Loading pairing code…'}
                </small>
              )}
            </div>
            {copyStatus && <small role="status">{copyStatus}</small>}
          </section>
        )}
      </div>
      {production && available && (
        <>
          <h2>Codex</h2>
          <div className="connection">
            <div className="setting">
              <SquareTerminal />
              <div>
                Brightspace Context
                <small>Local MCP server</small>
                <small role="status">{codexDetails[live.codexState]}</small>
              </div>
              <button
                className="outline"
                type="button"
                disabled={
                  loading ||
                  live.codexBusy ||
                  live.codexState === 'configured' ||
                  live.codexState === 'restart_required' ||
                  live.codexState === 'conflict'
                }
                onClick={live.register}
              >
                {live.codexBusy
                  ? 'Registering…'
                  : live.codexState === 'configured' || live.codexState === 'restart_required'
                    ? 'Configured'
                    : 'Register Codex'}
              </button>
            </div>
            <section>
              <details>
                <summary>Manual MCP setup</summary>
                <p>
                  For other MCP clients or conflicting entries, configure a local stdio server using
                  the paths in the Setup guide.
                </p>
                <button className="outline" type="button" onClick={() => void openSetupGuide()}>
                  Open setup guide
                </button>
                {guideError && <small role="status">{guideError}</small>}
              </details>
            </section>
          </div>
        </>
      )}
      {demo && (
        <>
          <h2>Codex</h2>
          <div className="connection">
            <div className="setting">
              <SquareTerminal />
              <div>
                Brightspace Context
                <small>Temporary Codex profile</small>
                <small role="status">
                  {live.registration === 'Registered'
                    ? 'Registered · Start a fresh client'
                    : live.registration}
                </small>
              </div>
              <button
                className="outline"
                disabled={
                  loading || live.registration === 'Registered' || live.registration === 'Conflict'
                }
                onClick={live.register}
              >
                Register demo
              </button>
            </div>
          </div>
        </>
      )}
      {demo && (
        <p>
          {paused
            ? 'Resume retrieval in Settings or Chrome.'
            : chrome === 'Unpaired'
              ? 'Pair in the isolated Chrome tab, then check connections.'
              : result.session === 'demo-expired'
                ? 'Restore demo access in Chrome and retry in the pairing tab.'
                : chrome === 'Disconnected'
                  ? 'Reopen the pairing tab in the isolated Chrome profile.'
                  : 'Use Check connections to refresh the demo session.'}
        </p>
      )}
      <p role="status">
        {checked && !loading ? 'Check complete. ' : ''}
        {demo
          ? 'Session checks use fictional courses in the local demo.'
          : 'Only this profile’s companion and browser connection are checked.'}{' '}
        {demo
          ? 'Use Home to sync the demo semester.'
          : production
            ? 'Home, Library, Activity, Integrations and Settings use the local companion.'
            : 'Course data and settings are samples.'}
      </p>
    </article>
  );
}
