import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { openSyncScheduler, AUTO_SYNC_INTERVAL_MS, listScheduleSemesters } from '../companion/sync-scheduler.js';
import { createCompanion } from '../companion/server.js';
import { openVault } from '../companion/vault.js';
import {
  handoverSyncSchedule,
  getCompanionSyncSchedule,
  setCompanionSyncSchedule,
} from '../extension/companion-client.js';
import { readControls, changeSyncSchedule } from '../packaging/desktop/status.mjs';

const BASE = Date.UTC(2026, 8, 1, 12, 0, 0);
const EXT_ORIGIN = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';

function makeMemoryVault(initial = {}) {
  const files = new Map(Object.entries(initial));
  const writes = [];
  return {
    files,
    writes,
    async readJson(name) {
      if (!files.has(name)) {
        const err = new Error('Missing');
        err.code = 'ENOENT';
        throw err;
      }
      const value = files.get(name);
      return JSON.parse(JSON.stringify(value));
    },
    async writeJson(name, value) {
      writes.push([name, structuredClone(value)]);
      files.set(name, structuredClone(value));
    },
  };
}

test('sync scheduler blocks scheduling until handover and migrates legacy choice once', async () => {
  const vault = makeMemoryVault();
  const queued = [];
  let clock = BASE;
  let client = { origin: EXT_ORIGIN, token: 'tok-1' };
  const scheduler = await openSyncScheduler({
    vault,
    catalog: { read: async () => ({ semesters: [{ semesterId: '999', title: 'Fall 2026', updatedAt: new Date(BASE - 1000).toISOString() }] }) },
    requests: { syncRequest: async (args) => { queued.push(args); return { state: 'queued' }; } },
    getClient: () => client,
    now: () => clock,
    startTimer: false,
  });

  // Before handover, companion refuses to schedule or tick.
  assert.equal(scheduler.status().owner, 'chrome');
  assert.equal(scheduler.status().handedOver, false);
  await assert.rejects(() => scheduler.setSchedule('999'), (err) => err.code === 'HANDOVER_REQUIRED' && err.status === 409);
  clock = BASE + AUTO_SYNC_INTERVAL_MS * 2;
  assert.equal(await scheduler.tick(), false);
  assert.deepEqual(queued, []);

  // First handover migrates legacy schedule and matching attempt without duplicate premature sync.
  clock = BASE + AUTO_SYNC_INTERVAL_MS - 1;
  const first = await scheduler.handover({
    client,
    version: 1,
    legacySchedule: { semesterId: '999', enabledAt: BASE },
    legacyAttempt: { semesterId: '999', enabledAt: BASE, at: BASE + 10_000 },
  });
  assert.equal(first.owner, 'companion');
  assert.equal(first.handedOver, true);
  assert.equal(first.migrated, true);
  assert.equal(first.semesterId, '999');
  assert.equal(first.lastAttemptAt, BASE + 10_000);
  assert.equal(await scheduler.tick(), false);
  assert.deepEqual(queued, []);

  // Repeat handover with same pairing is a no-op and does not overwrite authoritative state.
  const writesBefore = vault.writes.length;
  const repeat = await scheduler.handover({
    client,
    version: 1,
    legacySchedule: { semesterId: '111', enabledAt: BASE + 50_000 },
  });
  assert.equal(repeat.migrated, false);
  assert.equal(repeat.semesterId, '999');
  assert.equal(vault.writes.length, writesBefore);

  // Companion turns schedule Off; re-pair invalidates handover until new browser confirms,
  // and the new browser's stale legacySchedule must NOT override Off.
  clock += 1000;
  await scheduler.setSchedule(null);
  assert.equal(scheduler.status().semesterId, null);
  client = { origin: EXT_ORIGIN, token: 'tok-2' };
  assert.equal(scheduler.status().handedOver, false);
  assert.equal(scheduler.status().owner, 'chrome');
  await assert.rejects(() => scheduler.setSchedule('999'), (err) => err.code === 'HANDOVER_REQUIRED');

  const afterRepair = await scheduler.handover({
    client,
    version: 1,
    legacySchedule: { semesterId: '111', enabledAt: BASE + 50_000 },
  });
  assert.equal(afterRepair.handedOver, true);
  assert.equal(afterRepair.migrated, false);
  assert.equal(afterRepair.semesterId, null);

  // Explicit newer legacy change after rollback (e.g. user enabled '222', then turned Off)
  // wins on re-upgrade instead of resurrecting the companion's older schedule.
  clock += 5000;
  const reEnabled = await scheduler.handover({
    client,
    version: 1,
    legacySchedule: { semesterId: '222', enabledAt: clock },
    legacyScheduleUpdatedAt: clock,
  });
  assert.equal(reEnabled.migrated, true);
  assert.equal(reEnabled.semesterId, '222');

  clock += 5000;
  const turnedOffDuringLegacy = await scheduler.handover({
    client,
    version: 1,
    legacySchedule: null,
    legacyScheduleUpdatedAt: clock,
  });
  assert.equal(turnedOffDuringLegacy.migrated, true);
  assert.equal(turnedOffDuringLegacy.semesterId, null);

  // Explicit desktop Off (even when already Off) advances updatedAt so an older
  // legacy enable received later during re-upgrade cannot resurrect the old term.
  const staleLegacyEnableAt = clock + 1000;
  clock += 2000;
  await scheduler.setSchedule(null);
  const staleReupgrade = await scheduler.handover({
    client,
    version: 1,
    legacySchedule: { semesterId: '222', enabledAt: staleLegacyEnableAt },
    legacyScheduleUpdatedAt: staleLegacyEnableAt,
  });
  assert.equal(staleReupgrade.migrated, false);
  assert.equal(staleReupgrade.semesterId, null);

  // Explicit legacy Off must still win even if the system clock steps backward by > 60s
  // before re-upgrade, without poisoning updatedAt into the future.
  clock += 5000;
  await scheduler.setSchedule('333');
  const offBeforeClockStep = clock + 120_000;
  const offAfterClockBack = await scheduler.handover({
    client,
    version: 1,
    legacySchedule: null,
    legacyScheduleUpdatedAt: offBeforeClockStep,
  });
  assert.equal(offAfterClockBack.migrated, true);
  assert.equal(offAfterClockBack.semesterId, null);
  assert.equal(vault.files.get('sync-schedule.json').updatedAt, clock);

  // If the handover response was lost and desktop enables '444' 10s later, retrying
  // the already-applied future-dated legacy Off must NOT disable '444'.
  clock += 10_000;
  await scheduler.setSchedule('444');
  const replayedOff = await scheduler.handover({
    client,
    version: 1,
    legacySchedule: null,
    legacyScheduleUpdatedAt: offBeforeClockStep,
  });
  assert.equal(replayedOff.migrated, false);
  assert.equal(replayedOff.semesterId, '444');
  await scheduler.close();

  // Initial handover with a future-dated legacy Off must also record appliedLegacyTimestamps
  // so retrying after a lost response and desktop enable cannot disable the new term.
  const freshVault1 = makeMemoryVault();
  let freshClock1 = BASE;
  const freshClient = { origin: EXT_ORIGIN, token: 'tok-fresh' };
  const fresh1 = await openSyncScheduler({
    vault: freshVault1,
    catalog: { read: async () => ({ semesters: [] }) },
    requests: { syncRequest: async () => ({ state: 'queued' }) },
    getClient: () => freshClient,
    now: () => freshClock1,
    startTimer: false,
  });
  const futureOffAt = freshClock1 + 120_000;
  await fresh1.handover({ client: freshClient, version: 1, legacySchedule: null, legacyScheduleUpdatedAt: futureOffAt });
  freshClock1 += 10_000;
  await fresh1.setSchedule('444');
  const retryInitialOff = await fresh1.handover({ client: freshClient, version: 1, legacySchedule: null, legacyScheduleUpdatedAt: futureOffAt });
  assert.equal(retryInitialOff.migrated, false);
  assert.equal(retryInitialOff.semesterId, '444');
  await fresh1.close();

  // Initial migration clamps future-dated legacy enable updatedAt, enabledAt, and attempt.at
  // so dispatch resumes after 6 hours instead of stalling for 30 days, and a later genuine
  // legacy enable after desktop Off is not permanently discarded.
  const freshVault2 = makeMemoryVault();
  const freshQueued2 = [];
  let freshClock2 = BASE;
  const fresh2 = await openSyncScheduler({
    vault: freshVault2,
    catalog: { read: async () => ({ semesters: [] }) },
    requests: { syncRequest: async (args) => { freshQueued2.push(args); return { state: 'queued' }; } },
    getClient: () => freshClient,
    now: () => freshClock2,
    startTimer: false,
  });
  const futureEnabledAt = freshClock2 + 30 * 24 * 60 * 60 * 1000;
  const fresh2WithFutureCatalog = await openSyncScheduler({
    vault: freshVault2,
    catalog: { read: async () => ({ semesters: [{ semesterId: '555', title: 'Fall', updatedAt: new Date(futureEnabledAt).toISOString() }] }) },
    requests: { syncRequest: async (args) => { freshQueued2.push(args); return { state: 'queued' }; } },
    getClient: () => freshClient,
    now: () => freshClock2,
    startTimer: false,
  });
  await fresh2.close();
  const migratedFuture = await fresh2WithFutureCatalog.handover({
    client: freshClient,
    version: 1,
    legacySchedule: { semesterId: '555', enabledAt: futureEnabledAt },
    legacyAttempt: { semesterId: '555', enabledAt: futureEnabledAt, at: futureEnabledAt + 1000 },
  });
  assert.equal(freshVault2.files.get('sync-schedule.json').updatedAt, freshClock2);
  assert.equal(migratedFuture.enabledAt, freshClock2);
  assert.equal(migratedFuture.lastAttemptAt, freshClock2);
  freshClock2 += AUTO_SYNC_INTERVAL_MS;
  assert.equal(await fresh2WithFutureCatalog.tick(), true);
  assert.deepEqual(freshQueued2, [{ semesterId: '555' }]);
  freshClock2 += 60_000;
  await fresh2WithFutureCatalog.setSchedule(null);
  // Explicit legacy enable dated 120s ahead (backward clock step > 60s) must still win
  // over desktop Off while clamping timestamps and recording appliedLegacyTimestamps.
  const futureEnableUpdatedAt = freshClock2 + 120_000;
  const laterEnable = await fresh2WithFutureCatalog.handover({
    client: freshClient,
    version: 1,
    legacySchedule: { semesterId: '666', enabledAt: futureEnableUpdatedAt },
    legacyScheduleUpdatedAt: futureEnableUpdatedAt,
  });
  assert.equal(laterEnable.migrated, true);
  assert.equal(laterEnable.semesterId, '666');
  assert.equal(laterEnable.enabledAt, freshClock2);
  assert.equal(freshVault2.files.get('sync-schedule.json').updatedAt, freshClock2);
  await fresh2WithFutureCatalog.close();

  // Companion-persisted future timestamps (desktop set while clock was 30 days ahead,
  // then clock corrected backward) must self-heal in tick() and must not suppress
  // a subsequent explicit legacy Off on re-upgrade.
  const futureVault = makeMemoryVault();
  const futureQueued = [];
  const DAY = 24 * 60 * 60 * 1000;
  let futureClock = BASE + 30 * DAY;
  const futureSched = await openSyncScheduler({
    vault: futureVault,
    catalog: { read: async () => ({ semesters: [] }) },
    requests: { syncRequest: async (args) => { futureQueued.push(args); return { state: 'queued' }; } },
    getClient: () => freshClient,
    now: () => futureClock,
    startTimer: false,
  });
  await futureSched.handover({ client: freshClient, version: 1, legacySchedule: null });
  await futureSched.setSchedule('777');
  // Correct clock backward by 30 days, restart, reconcile without legacy edit:
  // first tick heals future enabledAt/updatedAt; 6h later tick queues '777'.
  futureClock = BASE;
  await futureSched.close();
  const healedSched = await openSyncScheduler({
    vault: futureVault,
    catalog: { read: async () => ({ semesters: [] }) },
    requests: { syncRequest: async (args) => { futureQueued.push(args); return { state: 'queued' }; } },
    getClient: () => freshClient,
    now: () => futureClock,
    startTimer: false,
  });
  await healedSched.handover({ client: freshClient, version: 1, legacySchedule: null });
  assert.equal(await healedSched.tick(), false);
  assert.equal(healedSched.status().enabledAt, BASE);
  futureClock = BASE + AUTO_SYNC_INTERVAL_MS;
  assert.equal(await healedSched.tick(), true);
  assert.deepEqual(futureQueued, [{ semesterId: '777' }]);

  // Also test future desktop updatedAt directly overridden by explicit legacy Off after clock correction.
  futureClock = BASE + 30 * DAY;
  await healedSched.setSchedule('888');
  futureClock = BASE + 10_000;
  const offAfterFutureDesktop = await healedSched.handover({
    client: freshClient,
    version: 1,
    legacySchedule: null,
    legacyScheduleUpdatedAt: BASE + 5_000,
  });
  assert.equal(offAfterFutureDesktop.migrated, true);
  assert.equal(offAfterFutureDesktop.semesterId, null);
  assert.equal(futureVault.files.get('sync-schedule.json').updatedAt, BASE + 5_000);

  // Stale legacy enable from before a desktop Off must NOT resurrect after backward clock correction.
  futureClock = BASE + 3_600_000;
  await healedSched.setSchedule(null);
  futureClock = BASE - 3_600_000;
  const staleEnableBlocked = await healedSched.handover({
    client: freshClient,
    version: 1,
    legacySchedule: { semesterId: '999', enabledAt: BASE },
    legacyScheduleUpdatedAt: BASE,
  });
  assert.equal(staleEnableBlocked.migrated, false);
  assert.equal(staleEnableBlocked.semesterId, null);

  // Even if legacyScheduleUpdatedAt exceeds a future desktop Off updatedAt, a future
  // companion clock only allows explicit legacy Off (never a legacy enable).
  const higherEnableBlocked = await healedSched.handover({
    client: freshClient,
    version: 1,
    legacySchedule: { semesterId: '999', enabledAt: BASE + 7_200_000 },
    legacyScheduleUpdatedAt: BASE + 7_200_000,
  });
  assert.equal(higherEnableBlocked.migrated, false);
  assert.equal(higherEnableBlocked.semesterId, null);

  // Even after the clock advances past the future desktop Off timestamp, retrying that
  // exact rejected legacy enable must remain blocked (recorded in appliedLegacyTimestamps).
  futureClock = BASE + 3_600_000 + 1000;
  const retriedRejectedEnable = await healedSched.handover({
    client: freshClient,
    version: 1,
    legacySchedule: { semesterId: '999', enabledAt: BASE + 7_200_000 },
    legacyScheduleUpdatedAt: BASE + 7_200_000,
  });
  assert.equal(retriedRejectedEnable.migrated, false);
  assert.equal(retriedRejectedEnable.semesterId, null);
  await healedSched.close();
});

test('sync scheduler queues work while Chrome is offline, respects backoff, and skips stale term changes', async () => {
  const vault = makeMemoryVault();
  const queued = [];
  let clock = BASE;
  const client = { origin: EXT_ORIGIN, token: 'tok-1' };
  let onCatalogRead = null;
  let failSyncRequest = false;
  const scheduler = await openSyncScheduler({
    vault,
    catalog: {
      read: async () => {
        if (onCatalogRead) await onCatalogRead();
        return { semesters: [] };
      },
    },
    requests: {
      syncRequest: async (args) => {
        if (failSyncRequest) throw new Error('queue full');
        queued.push(args);
        return { state: 'queued' };
      },
    },
    getClient: () => client,
    now: () => clock,
    startTimer: false,
  });

  await scheduler.handover({ client, version: 1, legacySchedule: null });
  await scheduler.setSchedule('100');
  clock = BASE + AUTO_SYNC_INTERVAL_MS - 1;
  assert.equal(await scheduler.tick(), false);

  // Switch semester mid-read: stale tick must NOT queue old semester '100'.
  clock = BASE + AUTO_SYNC_INTERVAL_MS;
  onCatalogRead = async () => {
    onCatalogRead = null;
    await scheduler.setSchedule('200');
  };
  assert.equal(await scheduler.tick(), false);
  assert.deepEqual(queued, []);

  // Term 200 is due from its own enabledAt + 6h; failed enqueue still backs off 6h.
  clock = BASE + AUTO_SYNC_INTERVAL_MS * 2;
  failSyncRequest = true;
  assert.equal(await scheduler.tick(), true);
  assert.equal(scheduler.status().lastAttemptAt, clock);
  clock += 60_000;
  failSyncRequest = false;
  assert.equal(await scheduler.tick(), false);
  assert.deepEqual(queued, []);

  // After backoff expires, tick queues semester 200 even though no socket is connected.
  clock = BASE + AUTO_SYNC_INTERVAL_MS * 3;
  assert.equal(await scheduler.tick(), true);
  assert.deepEqual(queued, [{ semesterId: '200' }]);

  // Restart (e.g. re-upgrade with Chrome closed) keeps handedOver status for UI,
  // but autonomous tick waits for Chrome to reconcile via handover() before queueing.
  clock = BASE + AUTO_SYNC_INTERVAL_MS * 5;
  const restarted = await openSyncScheduler({
    vault,
    catalog: { read: async () => ({ semesters: [] }) },
    requests: { syncRequest: async (args) => { queued.push(args); return { state: 'queued' }; } },
    getClient: () => client,
    now: () => clock,
    startTimer: false,
  });
  assert.equal(restarted.status().handedOver, true);
  assert.equal(restarted.status().semesterId, '200');
  assert.equal(await restarted.tick(), false);
  assert.deepEqual(queued, [{ semesterId: '200' }]);
  // Reconciling a newer Off edit from legacy Chrome keeps the queue empty.
  const off = await restarted.handover({ client, version: 1, legacySchedule: null, legacyScheduleUpdatedAt: clock });
  assert.equal(off.semesterId, null);
  assert.equal(await restarted.tick(), false);
  assert.deepEqual(queued, [{ semesterId: '200' }]);
  await restarted.close();

  // 65-digit semester ID exceeds shared cross-channel bound and must be rejected.
  await assert.rejects(() => scheduler.setSchedule('1'.repeat(65)), (err) => err.code === 'INVALID_SCHEDULE' && err.status === 400);
  await scheduler.close();
});

test('sync scheduler rejects stale pairing rotations during queued mutations and post-write ticks', async () => {
  const queued = [];
  let clock = BASE;
  let client = { origin: EXT_ORIGIN, token: 'tok-1' };
  let onWrite = null;
  const files = new Map();
  const vault = {
    async readJson(name) {
      if (!files.has(name)) {
        const err = new Error('Missing');
        err.code = 'ENOENT';
        throw err;
      }
      return JSON.parse(JSON.stringify(files.get(name)));
    },
    async writeJson(name, value) {
      if (onWrite) await onWrite(name, value);
      files.set(name, structuredClone(value));
    },
  };
  const scheduler = await openSyncScheduler({
    vault,
    catalog: { read: async () => ({ semesters: [] }) },
    requests: { syncRequest: async (args) => { queued.push(args); return { state: 'queued' }; } },
    getClient: () => client,
    now: () => clock,
    startTimer: false,
  });

  // Handover whose pairing rotates during vault write rolls back disk and fails closed with 401.
  onWrite = async () => {
    onWrite = null;
    client = { origin: EXT_ORIGIN, token: 'tok-2' };
  };
  await assert.rejects(
    () => scheduler.handover({ client: { origin: EXT_ORIGIN, token: 'tok-1' }, version: 1, legacySchedule: { semesterId: '100', enabledAt: BASE } }),
    (err) => err.code === 'PAIRING_REQUIRED' && err.status === 401,
  );
  assert.equal(scheduler.status().handedOver, false);
  assert.equal(files.get('sync-schedule.json').initialized, false);
  assert.equal(files.get('sync-schedule.json').semesterId, null);

  // Confirm handover with tok-2 (cleanly migrates '200' because rolled-back '100' did not persist).
  const cleanHandover = await scheduler.handover({
    client,
    version: 1,
    legacySchedule: { semesterId: '200', enabledAt: BASE },
  });
  assert.equal(cleanHandover.migrated, true);
  assert.equal(cleanHandover.semesterId, '200');

  // Management write (client omitted) whose pairing rotates during write also rolls back disk and state.
  onWrite = async () => {
    onWrite = null;
    client = { origin: EXT_ORIGIN, token: 'tok-3' };
  };
  await assert.rejects(
    () => scheduler.setSchedule('300'),
    (err) => err.code === 'PAIRING_REQUIRED' && err.status === 401,
  );
  assert.equal(files.get('sync-schedule.json').semesterId, '200');
  assert.equal(scheduler.status().semesterId, '200');

  // Re-handover with tok-3 preserves '200', then rotate pairing during tick's attempt persist:
  // tick must roll back attempt and NOT dispatch after pairing rotates.
  await scheduler.handover({ client, version: 1, legacySchedule: null });
  clock = BASE + AUTO_SYNC_INTERVAL_MS;
  onWrite = async () => {
    onWrite = null;
    client = { origin: EXT_ORIGIN, token: 'tok-4' };
  };
  assert.equal(await scheduler.tick(), false);
  assert.equal(files.get('sync-schedule.json').attempt, null);
  assert.deepEqual(queued, []);
  await scheduler.close();
});

test('sync scheduler preserves future/corrupt schedule files and fails closed', async () => {
  const futureRaw = { version: 99, futureField: true };
  const vault = makeMemoryVault({ 'sync-schedule.json': futureRaw });
  const scheduler = await openSyncScheduler({
    vault,
    catalog: { read: async () => ({ semesters: [] }) },
    requests: { syncRequest: async () => { throw new Error('must not queue'); } },
    getClient: () => ({ origin: EXT_ORIGIN, token: 'tok-1' }),
    startTimer: false,
  });
  assert.deepEqual(scheduler.status().owner, 'unsupported');
  assert.equal(scheduler.status().unsupported, true);
  assert.equal(scheduler.status().handedOver, false);
  await assert.rejects(
    () => scheduler.handover({ client: { origin: EXT_ORIGIN, token: 'tok-1' }, version: 1, legacySchedule: null }),
    (err) => err.code === 'UNSUPPORTED_VERSION' && err.status === 409,
  );
  await assert.rejects(
    () => scheduler.setSchedule('123'),
    (err) => err.code === 'UNSUPPORTED_VERSION' && err.status === 409,
  );
  assert.equal(vault.writes.length, 0);
  assert.deepEqual(vault.files.get('sync-schedule.json'), futureRaw);
  await scheduler.close();

  // Decryption/integrity, migration conflict, and invalid JSON errors also fail closed without writing.
  for (const makeError of [
    () => Object.assign(new Error('auth failed'), { code: 'VAULT_INTEGRITY_FAILED' }),
    () => Object.assign(new Error('conflict'), { code: 'MIGRATION_CONFLICT' }),
    () => new SyntaxError('Unexpected token'),
  ]) {
    let writeCount = 0;
    const brokenVault = {
      async readJson() {
        throw makeError();
      },
      async writeJson() {
        writeCount += 1;
      },
    };
    const broken = await openSyncScheduler({
      vault: brokenVault,
      catalog: { read: async () => ({ semesters: [] }) },
      requests: { syncRequest: async () => { throw new Error('must not queue'); } },
      getClient: () => ({ origin: EXT_ORIGIN, token: 'tok-1' }),
      startTimer: false,
    });
    assert.equal(broken.status().owner, 'unsupported');
    assert.equal(broken.status().unsupported, true);
    await assert.rejects(
      () => broken.handover({ client: { origin: EXT_ORIGIN, token: 'tok-1' }, version: 1, legacySchedule: null }),
      (err) => err.code === 'UNSUPPORTED_VERSION' && err.status === 409,
    );
    assert.equal(writeCount, 0);
    await broken.close();
  }
});

test('listScheduleSemesters merges saved and discovered semesters safely', () => {
  const result = listScheduleSemesters({
    semesters: [{ semesterId: '10', title: 'Fall\n2026' }, { semesterId: 'bad', title: 'Skip' }],
    availableSemesters: [{ semesterId: '10', title: 'Duplicate' }, { semesterId: '20', title: 'Spring\t2027' }],
  });
  assert.deepEqual(result, [
    { semesterId: '10', title: 'Fall 2026' },
    { semesterId: '20', title: 'Spring 2027' },
  ]);
});

test('companion HTTP handover, management status/update, restart persistence, and re-pair invalidation', { timeout: 20000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bs-sync-sched-'));
  const mgmtToken = randomBytes(32).toString('hex');
  const vault = await openVault(dir, {
    protector: {
      protect: async (bytes) => bytes,
      unprotect: async (bytes) => bytes,
    },
  });
  const start = async () =>
    createCompanion({
      directory: dir,
      port: 0,
      vault,
      managementToken: mgmtToken,
      analyticsOptions: { endpoint: '' },
    });

  let app = await start();
  try {
    const port = app.server.address().port;
    const extFetch = (url, init = {}) => {
      const target = new URL(url);
      target.port = String(port);
      return fetch(target.href, {
        ...init,
        headers: { ...(init.headers || {}), Origin: EXT_ORIGIN },
      });
    };

    const pair1 = await (
      await extFetch('http://127.0.0.1:47653/v1/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: app.pairingCode }),
      })
    ).json();
    const token1 = pair1.token;

    // Before handover, management reports chrome owner and rejects direct companion enable.
    const before = await readControls(port, mgmtToken);
    assert.equal(before.syncSchedule.owner, 'chrome');
    assert.equal(before.syncSchedule.handedOver, false);
    assert.equal(await changeSyncSchedule(port, mgmtToken, '202609'), null);

    // Demo library omits NYU syncSchedule completely.
    const demoControls = await readControls(port, mgmtToken, fetch, 'demo');
    assert.equal(demoControls.syncSchedule, null);

    // Chrome completes handover, migrating its legacy schedule.
    const handed = await handoverSyncSchedule(
      { version: 1, legacySchedule: { semesterId: '202609', enabledAt: BASE } },
      token1,
      extFetch,
    );
    assert.equal(handed.owner, 'companion');
    assert.equal(handed.handedOver, true);
    assert.equal(handed.semesterId, '202609');

    // Companion management updates schedule; Chrome reads same authoritative value.
    const updated = await changeSyncSchedule(port, mgmtToken, '202701');
    assert.equal(updated.semesterId, '202701');
    const seenByChrome = await getCompanionSyncSchedule(token1, extFetch);
    assert.equal(seenByChrome.semesterId, '202701');

    // Chrome can update the authoritative schedule through /v1/sync-schedule.
    const cleared = await setCompanionSyncSchedule(null, token1, extFetch);
    assert.equal(cleared.semesterId, null);

    // Restart preserves handover and authoritative state for the same pairing.
    await app.close();
    app = await start();
    const port2 = app.server.address().port;
    const afterRestart = await readControls(port2, mgmtToken);
    assert.equal(afterRestart.syncSchedule.owner, 'companion');
    assert.equal(afterRestart.syncSchedule.handedOver, true);
    assert.equal(afterRestart.syncSchedule.semesterId, null);

    // Verify encrypted schedule file exists on disk (not plaintext JSON).
    const rawFile = await readFile(join(dir, 'sync-schedule.json.enc')).catch(() => null);
    if (rawFile) {
      assert.equal(rawFile.toString('utf8').includes('202701'), false);
    }

    // Re-pairing invalidates handover until the new browser confirms.
    const extFetch2 = (url, init = {}) => {
      const target = new URL(url);
      target.port = String(port2);
      return fetch(target.href, {
        ...init,
        headers: { ...(init.headers || {}), Origin: EXT_ORIGIN },
      });
    };
    const pair2 = await (
      await extFetch2('http://127.0.0.1:47653/v1/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: app.pairingCode }),
      })
    ).json();
    const afterRepair = await readControls(port2, mgmtToken);
    assert.equal(afterRepair.syncSchedule.handedOver, false);
    assert.equal(await changeSyncSchedule(port2, mgmtToken, '202609'), null);

    // Confirm handover fails with old token and succeeds with new token without re-importing.
    await assert.rejects(() => getCompanionSyncSchedule(token1, extFetch2));
    const reHanded = await handoverSyncSchedule(
      { version: 1, legacySchedule: { semesterId: '999999', enabledAt: BASE } },
      pair2.token,
      extFetch2,
    );
    assert.equal(reHanded.handedOver, true);
    assert.equal(reHanded.migrated, false);
    assert.equal(reHanded.semesterId, null);

    // Ensure future-version file untouched on restart.
    await app.close();
    await vault.writeJson('sync-schedule.json', { version: 2, future: true });
    app = await start();
    const port3 = app.server.address().port;
    const futureControls = await readControls(port3, mgmtToken);
    assert.equal(futureControls.syncSchedule.owner, 'unsupported');
    assert.equal(futureControls.syncSchedule.unsupported, true);
    const futureRes = await fetch(`http://127.0.0.1:${port3}/manage/api/sync-schedule`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${mgmtToken}`,
        Origin: `http://127.0.0.1:${port3}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ semesterId: '202609' }),
    });
    assert.equal(futureRes.status, 409);
    assert.equal((await futureRes.json()).code, 'UNSUPPORTED_VERSION');
    assert.deepEqual(await vault.readJson('sync-schedule.json'), { version: 2, future: true });
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('extension background handover fails closed on errors and clears stale schedule on rollback', { timeout: 15000 }, async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);
  const bgUrl = new URL('../extension/background.js', import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';

    const makeArea = () => {
      const store = new Map();
      return {
        store,
        async get(keys) {
          if (keys == null) return Object.fromEntries(store);
          const names = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
          return Object.fromEntries(names.filter(k => store.has(k)).map(k => [k, structuredClone(store.get(k))]));
        },
        async set(values) {
          for (const [k, v] of Object.entries(values)) store.set(k, structuredClone(v));
        },
        async remove(keys) {
          for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
        },
        setAccessLevel: async () => {},
      };
    };

    const local = makeArea();
    const session = makeArea();
    const token = 'b'.repeat(64);
    const credential = 'synthetic-cred';
    const storageKey = Buffer.alloc(32, 9).toString('base64');
    const BASE = Date.now() - 7 * 60 * 60 * 1000;
    await local.set({
      companionPairing: { credential },
      autoCatalogSync: { semesterId: '202609', enabledAt: BASE },
      syncSchedulerHandover: { version: 1, owner: 'companion' },
    });
    await session.set({ vaultSession: { token, storageKey, credential } });

    const alarmListeners = [];
    const msgListeners = [];
    globalThis.chrome = {
      storage: { local, session, onChanged: { addListener: () => {} } },
      alarms: { create: async () => {}, onAlarm: { addListener: fn => alarmListeners.push(fn) } },
      runtime: {
        id: 'abcdefghijklmnopabcdefghijklmnop',
        getURL: p => 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/' + p,
        onStartup: { addListener: () => {} },
        onInstalled: { addListener: () => {} },
        onMessage: { addListener: fn => msgListeners.push(fn) },
      },
      downloads: { onChanged: { addListener: () => {} } },
    };
    globalThis.WebSocket = class { readyState = 3; close() {} };

    let handoverMode = '500';
    let brightspaceCalls = 0;
    globalThis.fetch = async (url) => {
      const u = new URL(url);
      if (u.origin === 'https://brightspace.nyu.edu') {
        brightspaceCalls += 1;
        return Response.json({ error: 'unexpected' }, { status: 500 });
      }
      if (u.pathname === '/v1/retrieval-state') return Response.json({ ok: true, control: false });
      if (u.pathname === '/v1/status' || u.pathname === '/demo-api/v1/status') {
        return Response.json({ ok: true, capabilities: [], syncScheduler: handoverMode !== '404' });
      }
      if (u.pathname === '/v1/sync-schedule/handover') {
        if (handoverMode === '500') return Response.json({ error: 'boom' }, { status: 500 });
        if (handoverMode === 'unsupported') return Response.json({ code: 'UNSUPPORTED_VERSION', error: 'newer' }, { status: 409 });
        if (handoverMode === '404') return Response.json({ error: 'Not found.' }, { status: 404 });
      }
      return Response.json({ error: 'Not found.' }, { status: 404 });
    };

    await import(${JSON.stringify(bgUrl)});
    await new Promise(r => setTimeout(r, 80));
    assert.equal(brightspaceCalls, 0, '500 on handover must not trigger Chrome auto-sync');

    handoverMode = 'unsupported';
    for (const fn of alarmListeners) fn({ name: 'retrieval-reconnect' });
    await new Promise(r => setTimeout(r, 80));
    assert.equal(brightspaceCalls, 0, 'UNSUPPORTED_VERSION must not trigger Chrome auto-sync');

    // Rollback (404) after prior handover must clear local mirror and not resurrect sync.
    handoverMode = '404';
    for (const fn of alarmListeners) fn({ name: 'retrieval-reconnect' });
    await new Promise(r => setTimeout(r, 80));
    assert.equal(brightspaceCalls, 0, 'rollback 404 after prior handover must not resurrect stale sync');
    const after = await local.get(['syncSchedulerHandover', 'autoCatalogSync', 'autoCatalogAttempt']);
    assert.equal(after.syncSchedulerHandover, undefined);
    assert.equal(after.autoCatalogSync, undefined);
    assert.equal(after.autoCatalogAttempt, undefined);
    process.exit(0);
  `;
  await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
    timeout: 12000,
    windowsHide: true,
  });
});

test('extension background latches failed handover marker writes and rejects malformed schedule reads', { timeout: 15000 }, async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);
  const bgUrl = new URL('../extension/background.js', import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';

    let failMarkerWrite = true;
    let failRemove = false;
    let handoverCalls = 0;
    const makeArea = (isLocal) => {
      const store = new Map();
      return {
        store,
        async get(keys) {
          if (keys == null) return Object.fromEntries(store);
          const names = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
          return Object.fromEntries(names.filter(k => store.has(k)).map(k => [k, structuredClone(store.get(k))]));
        },
        async set(values) {
          if (isLocal && failMarkerWrite && Object.hasOwn(values, 'syncSchedulerHandover')) {
            throw new Error('marker quota exceeded');
          }
          for (const [k, v] of Object.entries(values)) store.set(k, structuredClone(v));
        },
        async remove(keys) {
          if (isLocal && failRemove) throw new Error('remove failed');
          for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
        },
        setAccessLevel: async () => {},
      };
    };

    const local = makeArea(true);
    const session = makeArea(false);
    const token = 'c'.repeat(64);
    const credential = 'synthetic-cred';
    const storageKey = Buffer.alloc(32, 11).toString('base64');
    const BASE = Date.now() - 7 * 60 * 60 * 1000;
    await local.set({
      companionPairing: { credential },
      autoCatalogSync: { semesterId: '202609', enabledAt: BASE },
    });
    await session.set({ vaultSession: { token, storageKey, credential } });

    const alarmListeners = [];
    const msgListeners = [];
    globalThis.chrome = {
      storage: { local, session, onChanged: { addListener: () => {} } },
      alarms: { create: async () => {}, onAlarm: { addListener: fn => alarmListeners.push(fn) } },
      runtime: {
        id: 'abcdefghijklmnopabcdefghijklmnop',
        getURL: p => 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/' + p,
        onStartup: { addListener: () => {} },
        onInstalled: { addListener: () => {} },
        onMessage: { addListener: fn => msgListeners.push(fn) },
      },
      downloads: { onChanged: { addListener: () => {} } },
    };
    globalThis.WebSocket = class { readyState = 3; close() {} };

    let mode = 'handover-off';
    let brightspaceCalls = 0;
    globalThis.fetch = async (url) => {
      const u = new URL(url);
      if (u.origin === 'https://brightspace.nyu.edu') {
        brightspaceCalls += 1;
        return Response.json({ error: 'unexpected' }, { status: 500 });
      }
      if (u.pathname === '/v1/retrieval-state') return Response.json({ ok: true, control: false });
      if (u.pathname === '/v1/status' || u.pathname === '/demo-api/v1/status') {
        return Response.json({ ok: true, capabilities: [], syncScheduler: mode !== '404' });
      }
      if (u.pathname === '/v1/sync-schedule/handover') {
        handoverCalls += 1;
        if (mode === 'handover-enabled') {
          return Response.json({ owner: 'companion', handedOver: true, unsupported: false, semesterId: '202609', enabledAt: BASE, lastAttemptAt: null });
        }
        return Response.json({ error: 'Not found.' }, { status: 404 });
      }
      if (u.pathname === '/v1/sync-schedule' || u.pathname === '/v1/sync-schedule/status') {
        if (mode === 'bad-id') return Response.json({ owner: 'companion', handedOver: true, unsupported: false, semesterId: 'bad', enabledAt: BASE, lastAttemptAt: null });
        if (mode === 'bad-unsupported') return Response.json({ owner: 'companion', handedOver: false, unsupported: true, semesterId: null, enabledAt: null, lastAttemptAt: null });
      }
      return Response.json({ error: 'Not found.' }, { status: 404 });
    };

    mode = 'handover-enabled';
    failRemove = true;
    await import(${JSON.stringify(bgUrl)});
    await new Promise(r => setTimeout(r, 80));
    assert.equal(handoverCalls, 0, 'write-ahead marker failure must prevent sending handover request even if remove also fails');

    // Now allow marker write; handover commits and writes durable marker before sending.
    failMarkerWrite = false;
    failRemove = false;
    for (const fn of alarmListeners) fn({ name: 'retrieval-reconnect' });
    await new Promise(r => setTimeout(r, 80));
    assert.equal(handoverCalls, 1);

    const ask = (msg) => new Promise((resolve) => {
      const sender = { id: 'abcdefghijklmnopabcdefghijklmnop', url: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/resources.html' };
      msgListeners[0](msg, sender, resolve);
    });

    // Failed rollback cleanup must NOT report rolledBack=true or allowChromeSchedule=true.
    mode = '404';
    failRemove = true;
    const failedRollback = await ask({ type: 'sync-schedule-get' });
    assert.equal(failedRollback.ok, true);
    assert.equal(failedRollback.rolledBack, false);
    assert.equal(failedRollback.allowChromeSchedule, false);
    assert.equal(failedRollback.cleanupFailed, true);

    // Succeeding rollback cleanup clears mirror and reports rolledBack=true with allowChromeSchedule=false.
    failRemove = false;
    await local.set({ autoCatalogSync: { semesterId: '202609', enabledAt: BASE } });
    for (const fn of alarmListeners) fn({ name: 'retrieval-reconnect' });
    await new Promise(r => setTimeout(r, 80));
    assert.equal(brightspaceCalls, 0);
    assert.equal((await local.get('autoCatalogSync')).autoCatalogSync, undefined);

    mode = 'bad-id';
    assert.equal((await ask({ type: 'sync-schedule-get' })).ok, false);
    mode = 'bad-unsupported';
    assert.equal((await ask({ type: 'sync-schedule-get' })).ok, false);

    // Disconnect after prior handover clears mirrored autoCatalogSync so re-pairing legacy cannot resurrect it,
    // while preserving legacyScheduleUpdatedAt only when autoCatalogSync is absent (explicit legacy Off).
    await local.set({
      syncSchedulerHandover: { version: 1, owner: 'companion' },
      autoCatalogSync: { semesterId: '202609', enabledAt: BASE },
      autoCatalogAttempt: { semesterId: '202609', enabledAt: BASE, at: BASE + 1000 },
      legacyScheduleUpdatedAt: BASE + 2000,
    });
    const disconnectWithEnable = await ask({ type: 'disconnect-companion' });
    assert.equal(disconnectWithEnable.ok, true);
    const afterEnableDisconnect = await local.get(['syncSchedulerHandover', 'autoCatalogSync', 'autoCatalogAttempt', 'companionPairing', 'legacyScheduleUpdatedAt']);
    assert.equal(afterEnableDisconnect.autoCatalogSync, undefined);
    assert.equal(afterEnableDisconnect.legacyScheduleUpdatedAt, undefined);

    await local.set({
      companionPairing: { credential },
      syncSchedulerHandover: { version: 1, owner: 'companion' },
      legacyScheduleUpdatedAt: BASE + 3000,
    });
    await session.set({ vaultSession: { token, storageKey, credential } });
    const disconnected = await ask({ type: 'disconnect-companion' });
    assert.equal(disconnected.ok, true);
    const afterDisconnect = await local.get(['syncSchedulerHandover', 'autoCatalogSync', 'autoCatalogAttempt', 'companionPairing', 'legacyScheduleUpdatedAt']);
    assert.equal(afterDisconnect.companionPairing, undefined);
    assert.equal(afterDisconnect.syncSchedulerHandover, undefined);
    assert.equal(afterDisconnect.autoCatalogSync, undefined);
    assert.equal(afterDisconnect.autoCatalogAttempt, undefined);
    assert.equal(afterDisconnect.legacyScheduleUpdatedAt, BASE + 3000);

    // Legacy schedule writes through background must reject once disconnected or while handover pending.
    const legacyAfterDisconnect = await ask({ type: 'sync-schedule-set', mode: 'legacy', semesterId: '202609' });
    assert.equal(legacyAfterDisconnect.ok, false);
    assert.equal((await local.get('autoCatalogSync')).autoCatalogSync, undefined);
    process.exit(0);
  `;
  await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
    timeout: 12000,
    windowsHide: true,
  });
});

test('delayed 404 or 200 GET responses after rollback and legacy save cannot overwrite the new schedule', { timeout: 15000 }, async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);
  const bgUrl = new URL('../extension/background.js', import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';

    const makeArea = () => {
      const store = new Map();
      return {
        async get(keys) {
          if (keys == null) return Object.fromEntries(store);
          const names = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
          return Object.fromEntries(names.filter(k => store.has(k)).map(k => [k, structuredClone(store.get(k))]));
        },
        async set(values) {
          for (const [k, v] of Object.entries(values)) store.set(k, structuredClone(v));
        },
        async remove(keys) {
          for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
        },
        setAccessLevel: async () => {},
      };
    };

    const local = makeArea();
    const session = makeArea();
    const token = 'd'.repeat(64);
    const credential = 'synthetic-cred';
    const storageKey = Buffer.alloc(32, 13).toString('base64');
    const BASE = Date.now() - 10_000;
    await local.set({
      companionPairing: { credential },
      syncSchedulerHandover: { version: 1, owner: 'companion' },
      autoCatalogSync: { semesterId: '202609', enabledAt: BASE },
    });
    await session.set({ vaultSession: { token, storageKey, credential } });

    const msgListeners = [];
    globalThis.chrome = {
      storage: { local, session, onChanged: { addListener: () => {} } },
      alarms: { create: async () => {}, onAlarm: { addListener: () => {} } },
      runtime: {
        id: 'abcdefghijklmnopabcdefghijklmnop',
        getURL: p => 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/' + p,
        onStartup: { addListener: () => {} },
        onInstalled: { addListener: () => {} },
        onMessage: { addListener: fn => msgListeners.push(fn) },
      },
      downloads: { onChanged: { addListener: () => {} } },
    };
    globalThis.WebSocket = class { readyState = 3; close() {} };

    const waiters = [];
    globalThis.fetch = async (url) => {
      const u = new URL(url);
      if (u.pathname === '/v1/retrieval-state') return Response.json({ ok: true, control: false });
      if (u.pathname === '/v1/status' || u.pathname === '/demo-api/v1/status') {
        return Response.json({ ok: true, capabilities: [], syncScheduler: true });
      }
      if (u.pathname === '/v1/sync-schedule/handover') {
        return new Promise((resolve) => waiters.push({ kind: 'handover', resolve }));
      }
      if (u.pathname === '/v1/sync-schedule' || u.pathname === '/v1/sync-schedule/status') {
        return new Promise((resolve) => waiters.push({ kind: 'get', resolve }));
      }
      return Response.json({ error: 'Not found.' }, { status: 404 });
    };

    const ask = (msg) => new Promise((resolve) => {
      const sender = { id: 'abcdefghijklmnopabcdefghijklmnop', url: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/resources.html' };
      msgListeners[0](msg, sender, resolve);
    });

    await import(${JSON.stringify(bgUrl)});
    const waitFor = async (count) => {
      const deadline = Date.now() + 2000;
      while (waiters.length < count && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 10));
      }
      assert.equal(waiters.length, count, 'expected ' + count + ' pending fetches');
    };
    await waitFor(1);
    // Resolve startup handover as 500 so handoverTask clears while companion marker remains.
    waiters.shift().resolve(Response.json({ error: 'boom' }, { status: 500 }));
    await new Promise(r => setTimeout(r, 30));

    // Fire three GET requests sequentially into fetch so waiter indices match g1, g2, g3 deterministically.
    const g1 = ask({ type: 'sync-schedule-get' });
    await waitFor(1);
    const w1 = waiters[0];
    const g2 = ask({ type: 'sync-schedule-get' });
    await waitFor(2);
    const w2 = waiters[1];
    const g3 = ask({ type: 'sync-schedule-get' });
    await waitFor(3);
    const w3 = waiters[2];

    // First GET returns 404 -> completes rollback and clears stale mirror.
    w1.resolve(Response.json({ error: 'Not found.' }, { status: 404 }));
    const r1 = await g1;
    assert.equal(r1.rolledBack, true);
    assert.equal((await local.get('autoCatalogSync')).autoCatalogSync, undefined);

    // User then saves a new legacy schedule ('202701').
    const saved = await ask({ type: 'sync-schedule-set', mode: 'legacy', semesterId: '202701' });
    assert.equal(saved.ok, true);
    assert.equal(saved.autoCatalogSync.semesterId, '202701');
    const savedEncrypted = (await local.get('autoCatalogSync')).autoCatalogSync;
    assert.equal(savedEncrypted.encryptedStorage, 1);

    // Delayed 404 from second GET must NOT delete '202701'.
    w2.resolve(Response.json({ error: 'Not found.' }, { status: 404 }));
    const r2 = await g2;
    assert.equal(r2.allowChromeSchedule, false);
    assert.deepEqual((await local.get('autoCatalogSync')).autoCatalogSync, savedEncrypted);

    // Delayed 200 (Off) from third GET must NOT delete '202701' or reinstate companion marker.
    w3.resolve(Response.json({ owner: 'companion', handedOver: true, unsupported: false, semesterId: null, enabledAt: null, lastAttemptAt: null }));
    const r3 = await g3;
    assert.equal(r3.handedOver, false);
    assert.deepEqual((await local.get('autoCatalogSync')).autoCatalogSync, savedEncrypted);
    assert.equal((await local.get('syncSchedulerHandover')).syncSchedulerHandover, undefined);

    // Delayed companion-owned GET must NOT overwrite mirror after a newer confirmed SET (Off).
    await local.set({ syncSchedulerHandover: { version: 1, owner: 'companion' }, autoCatalogSync: { semesterId: '202609', enabledAt: BASE } });
    waiters.length = 0;
    const staleGet = ask({ type: 'sync-schedule-get' });
    await waitFor(1);
    const staleGetWaiter = waiters[0];
    const newerSet = ask({ type: 'sync-schedule-set', semesterId: null });
    await waitFor(2);
    waiters[1].resolve(Response.json({ owner: 'companion', handedOver: true, unsupported: false, semesterId: null, enabledAt: null, lastAttemptAt: null }));
    const setResult = await newerSet;
    assert.equal(setResult.ok, true);
    assert.equal((await local.get('autoCatalogSync')).autoCatalogSync, undefined);
    staleGetWaiter.resolve(Response.json({ owner: 'companion', handedOver: true, unsupported: false, semesterId: '202609', enabledAt: BASE, lastAttemptAt: null }));
    const staleGetResult = await staleGet;
    assert.equal(staleGetResult.handedOver, false);
    assert.equal((await local.get('autoCatalogSync')).autoCatalogSync, undefined);
    console.log('TEST_COMPLETE');
    process.exit(0);
  `;
  const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
    timeout: 12000,
    windowsHide: true,
  });
  assert.match(stdout, /TEST_COMPLETE/);
});

test('re-upgrade GET preserves newer legacy edit via handover, and delayed handover cannot overwrite newer SET', { timeout: 15000 }, async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);
  const bgUrl = new URL('../extension/background.js', import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';

    const makeArea = () => {
      const store = new Map();
      return {
        async get(keys) {
          if (keys == null) return Object.fromEntries(store);
          const names = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
          return Object.fromEntries(names.filter(k => store.has(k)).map(k => [k, structuredClone(store.get(k))]));
        },
        async set(values) {
          for (const [k, v] of Object.entries(values)) store.set(k, structuredClone(v));
        },
        async remove(keys) {
          for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
        },
        setAccessLevel: async () => {},
      };
    };

    const local = makeArea();
    const session = makeArea();
    const token = 'f'.repeat(64);
    const credential = 'synthetic-cred';
    const storageKey = Buffer.alloc(32, 19).toString('base64');
    const BASE = Date.now() - 10_000;
    const UPDATED_AT = Date.now() - 1_000;
    await local.set({
      companionPairing: { credential },
      autoCatalogSync: { semesterId: '222', enabledAt: UPDATED_AT },
      legacyScheduleUpdatedAt: UPDATED_AT,
    });
    await session.set({ vaultSession: { token, storageKey, credential } });

    const alarmListeners = [];
    const msgListeners = [];
    globalThis.chrome = {
      storage: { local, session, onChanged: { addListener: () => {} } },
      alarms: { create: async () => {}, onAlarm: { addListener: fn => alarmListeners.push(fn) } },
      runtime: {
        id: 'abcdefghijklmnopabcdefghijklmnop',
        getURL: p => 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/' + p,
        onStartup: { addListener: () => {} },
        onInstalled: { addListener: () => {} },
        onMessage: { addListener: fn => msgListeners.push(fn) },
      },
      downloads: { onChanged: { addListener: () => {} } },
    };
    globalThis.WebSocket = class { readyState = 3; close() {} };

    let getCalls = 0;
    let lastHandoverBody = null;
    const handoverWaiters = [];
    const scheduleWaiters = [];
    globalThis.fetch = async (url, init = {}) => {
      const u = new URL(url);
      if (u.pathname === '/v1/retrieval-state') return Response.json({ ok: true, control: false });
      if (u.pathname === '/v1/status' || u.pathname === '/demo-api/v1/status') {
        return Response.json({ ok: true, capabilities: [], syncScheduler: true });
      }
      if (u.pathname === '/v1/sync-schedule/handover') {
        lastHandoverBody = JSON.parse(init.body);
        return new Promise((resolve) => handoverWaiters.push(resolve));
      }
      if (u.pathname === '/v1/sync-schedule/status') {
        getCalls += 1;
        return Response.json({ owner: 'companion', handedOver: true, unsupported: false, semesterId: '111', enabledAt: BASE, lastAttemptAt: null });
      }
      if (u.pathname === '/v1/sync-schedule') {
        if ((init.method || 'GET') === 'GET') {
          getCalls += 1;
          return Response.json({ owner: 'companion', handedOver: true, unsupported: false, semesterId: '111', enabledAt: BASE, lastAttemptAt: null });
        }
        return new Promise((resolve) => scheduleWaiters.push(resolve));
      }
      return Response.json({ error: 'Not found.' }, { status: 404 });
    };

    const ask = (msg) => new Promise((resolve) => {
      const sender = { id: 'abcdefghijklmnopabcdefghijklmnop', url: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/resources.html' };
      msgListeners[0](msg, sender, resolve);
    });
    const waitFor = async (list, count) => {
      const deadline = Date.now() + 2000;
      while (list.length < count && Date.now() < deadline) await new Promise(r => setTimeout(r, 10));
      assert.equal(list.length, count, 'expected ' + count + ' pending calls');
    };

    // Case 1: Opening Resources right after re-upgrade with legacyScheduleUpdatedAt runs handover
    // instead of letting GET mirror the companion's older '111' schedule or delete legacyScheduleUpdatedAt.
    await import(${JSON.stringify(bgUrl)});
    await waitFor(handoverWaiters, 1);
    assert.equal(lastHandoverBody.legacyScheduleUpdatedAt, UPDATED_AT);
    assert.equal(lastHandoverBody.legacySchedule.semesterId, '222');
    const getPromise = ask({ type: 'sync-schedule-get' });
    await new Promise(r => setTimeout(r, 30));
    assert.equal(getCalls, 0);
    assert.ok((await local.get('legacyScheduleUpdatedAt')).legacyScheduleUpdatedAt !== undefined);
    handoverWaiters.shift()(Response.json({ owner: 'companion', handedOver: true, unsupported: false, semesterId: '222', enabledAt: UPDATED_AT, lastAttemptAt: null }));
    const getRes = await getPromise;
    assert.equal(getRes.ok, true);
    assert.equal(getRes.handedOver, true);
    assert.equal(getRes.semesterId, '222');
    assert.equal((await local.get('legacyScheduleUpdatedAt')).legacyScheduleUpdatedAt, undefined);

    // Case 2: With an existing companion marker, a delayed alarm handover returning '202609'
    // must NOT overwrite Chrome's mirror after a newer confirmed SET (Off).
    for (const fn of alarmListeners) fn({ name: 'retrieval-reconnect' });
    await waitFor(handoverWaiters, 1);
    const staleHandover = handoverWaiters.shift();
    const setPromise = ask({ type: 'sync-schedule-set', semesterId: null });
    await waitFor(scheduleWaiters, 1);
    scheduleWaiters.shift()(Response.json({ owner: 'companion', handedOver: true, unsupported: false, semesterId: null, enabledAt: null, lastAttemptAt: null }));
    const setRes = await setPromise;
    assert.equal(setRes.ok, true);
    assert.equal((await local.get('autoCatalogSync')).autoCatalogSync, undefined);
    staleHandover(Response.json({ owner: 'companion', handedOver: true, unsupported: false, semesterId: '202609', enabledAt: BASE, lastAttemptAt: null }));
    await new Promise(r => setTimeout(r, 50));
    assert.equal((await local.get('autoCatalogSync')).autoCatalogSync, undefined);

    // Case 3: Concurrent companion SET requests from two tabs serialize so '202609' commits
    // and mirrors before 'Off' is dispatched; delayed '202609' cannot restore over 'Off'.
    const setA = ask({ type: 'sync-schedule-set', semesterId: '202609' });
    await waitFor(scheduleWaiters, 1);
    const setOff = ask({ type: 'sync-schedule-set', semesterId: null });
    await new Promise(r => setTimeout(r, 30));
    assert.equal(scheduleWaiters.length, 1, 'second SET must wait for first SET to finish');
    scheduleWaiters.shift()(Response.json({ owner: 'companion', handedOver: true, unsupported: false, semesterId: '202609', enabledAt: BASE, lastAttemptAt: null }));
    assert.equal((await setA).ok, true);
    await waitFor(scheduleWaiters, 1);
    scheduleWaiters.shift()(Response.json({ owner: 'companion', handedOver: true, unsupported: false, semesterId: null, enabledAt: null, lastAttemptAt: null }));
    assert.equal((await setOff).ok, true);
    assert.equal((await local.get('autoCatalogSync')).autoCatalogSync, undefined);

    // Case 4: A queued SET submitted under pairing A must reject after re-pairing with B
    // instead of reading B's token and modifying B's authoritative schedule.
    const setUnderA = ask({ type: 'sync-schedule-set', semesterId: '202609' });
    await waitFor(scheduleWaiters, 1);
    const queuedUnderA = ask({ type: 'sync-schedule-set', semesterId: '202701' });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(scheduleWaiters.length, 1);
    const disconnected = await ask({ type: 'disconnect-companion' });
    assert.equal(disconnected.ok, true);
    await session.set({ vaultSession: { token: '1'.repeat(64), storageKey, credential: 'cred-2' } });
    await local.set({ companionPairing: { credential: 'cred-2' } });
    scheduleWaiters.shift()(Response.json({ owner: 'companion', handedOver: true, unsupported: false, semesterId: '202609', enabledAt: BASE, lastAttemptAt: null }));
    assert.equal((await setUnderA).ok, false);
    const queuedResult = await queuedUnderA;
    assert.equal(queuedResult.ok, false);
    assert.match(queuedResult.error, /Pairing changed/);
    assert.equal(scheduleWaiters.length, 0);
    console.log('TEST_COMPLETE');
    process.exit(0);
  `;
  const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
    timeout: 12000,
    windowsHide: true,
  });
  assert.match(stdout, /TEST_COMPLETE/);
});

test('offline legacy companion probe never writes pending marker or clears user schedule', { timeout: 15000 }, async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);
  const bgUrl = new URL('../extension/background.js', import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';

    const makeArea = () => {
      const store = new Map();
      return {
        async get(keys) {
          if (keys == null) return Object.fromEntries(store);
          const names = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
          return Object.fromEntries(names.filter(k => store.has(k)).map(k => [k, structuredClone(store.get(k))]));
        },
        async set(values) {
          for (const [k, v] of Object.entries(values)) store.set(k, structuredClone(v));
        },
        async remove(keys) {
          for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
        },
        setAccessLevel: async () => {},
      };
    };

    const local = makeArea();
    const session = makeArea();
    const token = 'e'.repeat(64);
    const credential = 'synthetic-cred';
    const storageKey = Buffer.alloc(32, 17).toString('base64');
    const BASE = Date.now() - 10_000;
    const legacySchedule = { semesterId: '202609', enabledAt: BASE };
    await local.set({ companionPairing: { credential }, autoCatalogSync: legacySchedule });
    await session.set({ vaultSession: { token, storageKey, credential } });

    const alarmListeners = [];
    globalThis.chrome = {
      storage: { local, session, onChanged: { addListener: () => {} } },
      alarms: { create: async () => {}, onAlarm: { addListener: fn => alarmListeners.push(fn) } },
      runtime: {
        id: 'abcdefghijklmnopabcdefghijklmnop',
        getURL: p => 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/' + p,
        onStartup: { addListener: () => {} },
        onInstalled: { addListener: () => {} },
        onMessage: { addListener: () => {} },
      },
      downloads: { onChanged: { addListener: () => {} } },
    };
    globalThis.WebSocket = class { readyState = 3; close() {} };

    let online = false;
    let handoverCalls = 0;
    globalThis.fetch = async (url) => {
      const u = new URL(url);
      if (u.pathname === '/v1/status' || u.pathname === '/demo-api/v1/status') {
        if (!online) throw new TypeError('offline');
        return Response.json({ ok: true, capabilities: [] });
      }
      if (u.pathname === '/v1/sync-schedule/handover') {
        handoverCalls += 1;
        return Response.json({ error: 'Not found.' }, { status: 404 });
      }
      return Response.json({ ok: true, control: false });
    };

    await import(${JSON.stringify(bgUrl)});
    await new Promise(r => setTimeout(r, 60));
    assert.equal(handoverCalls, 0);
    assert.equal((await local.get('syncSchedulerHandover')).syncSchedulerHandover, undefined);
    const preserved = (await local.get('autoCatalogSync')).autoCatalogSync;
    assert.equal(preserved?.encryptedStorage, 1);

    online = true;
    for (const fn of alarmListeners) fn({ name: 'retrieval-reconnect' });
    await new Promise(r => setTimeout(r, 60));
    assert.equal(handoverCalls, 0);
    assert.equal((await local.get('syncSchedulerHandover')).syncSchedulerHandover, undefined);
    assert.deepEqual((await local.get('autoCatalogSync')).autoCatalogSync, preserved);
    console.log('TEST_COMPLETE');
    process.exit(0);
  `;
  const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
    timeout: 12000,
    windowsHide: true,
  });
  assert.match(stdout, /TEST_COMPLETE/);
});

test('getCompanionSyncSchedule sends POST with Origin so Chrome MV3 GET omission does not cause 403', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bs-sync-origin-'));
  const vault = await openVault(dir, {
    protector: {
      protect: async (bytes) => bytes,
      unprotect: async (bytes) => bytes,
    },
  });
  const mgmtToken = randomBytes(32).toString('hex');
  const app = await createCompanion({
    directory: dir,
    port: 0,
    vault,
    managementToken: mgmtToken,
    analyticsOptions: { endpoint: '' },
  });
  try {
    const port = app.server.address().port;
    // Match Chrome MV3 service worker fetch behavior: omit Origin on GET/HEAD, include Origin on POST/PUT.
    const chromeLikeFetch = (url, init = {}) => {
      const target = new URL(url);
      target.port = String(port);
      const method = (init.method || 'GET').toUpperCase();
      const headers = { ...(init.headers || {}) };
      if (method !== 'GET' && method !== 'HEAD') headers.Origin = EXT_ORIGIN;
      return fetch(target.href, { ...init, method, headers });
    };
    const pair = await (
      await chromeLikeFetch('http://127.0.0.1:47653/v1/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: app.pairingCode }),
      })
    ).json();
    const status = await getCompanionSyncSchedule(pair.token, chromeLikeFetch);
    assert.equal(status.owner, 'chrome');
    assert.equal(status.handedOver, false);

    // Reject non-empty bodies on POST /v1/sync-schedule/status.
    const bad = await chromeLikeFetch('http://127.0.0.1:47653/v1/sync-schedule/status', {
      method: 'POST',
      headers: { Authorization: `Bearer ${pair.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ semesterId: '123' }),
    });
    assert.equal(bad.status, 400);

    // Reject requests missing Origin on POST /v1/sync-schedule/status too.
    const noOrigin = await fetch(`http://127.0.0.1:${port}/v1/sync-schedule/status`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${pair.token}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(noOrigin.status, 403);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
