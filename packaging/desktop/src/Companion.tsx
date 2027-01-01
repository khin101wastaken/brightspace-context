import { invoke, isTauri } from '@tauri-apps/api/core';
import { useEffect, useState } from 'react';
import { RefreshCw, SquareTerminal } from 'lucide-react';

export type AppMode = 'fixture' | 'isolated' | 'production';

type Health = {
  session: 'unknown' | 'demo' | 'demo-ready' | 'demo-expired';
  ownership: 'owned' | 'existing';
  version: string;
  connectionState: 'connected' | 'unpaired' | 'disconnected';
};
type Result = Health | { error: string };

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

export function useCompanion(initial: Result | null, paused: boolean | null) {
  const [result, set] = useState(initial);
  const [loading, busy] = useState(false);
  const [checked, mark] = useState(false);
  const [registration, setRegistration] = useState('Unknown');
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
    if (loading) return;
    busy(true);
    await checkRegistration(true);
    busy(false);
  }
  async function refresh() {
    if (loading) return;
    busy(true);
    const next = await getStatus();
    set(next ?? { error: 'Unavailable' });
    if (next && 'session' in next && next.session !== 'unknown') await checkRegistration(false);
    else setRegistration('Unknown');
    busy(false);
    mark(true);
  }
  if (!result) return null;
  const chrome = paused
    ? 'Paused'
    : 'error' in result
      ? 'Unknown'
      : { connected: 'Connected', disconnected: 'Disconnected', unpaired: 'Unpaired' }[
          result.connectionState
        ];
  return { chrome, refresh, loading, checked, result, registration, register };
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
  const available = 'version' in result;
  const demo = available && result.session !== 'unknown';
  const production = appMode === 'production';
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
                  : 'NYU · Brightspace session unknown'}
            </small>
          </div>
          <span className={!paused && chrome === 'Connected' ? 'online' : ''}>
            {paused ? 'Paused' : chrome}
          </span>
        </div>
      </div>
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
        {demo ? 'Use Home to sync the demo semester.' : production ? 'Integrations and Settings use the local companion. Home, Library and Activity show sample data.' : 'Course data and settings are samples.'}
      </p>
    </article>
  );
}
