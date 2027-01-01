import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  LEGACY_COMPANION_PORT,
  LEGACY_EXIT_ITEM,
  LEGACY_MUTEX_PREFIX,
  classifyLegacyState,
  inspectLegacy,
  legacyCollisionMessage,
  legacyMutexName,
} from '../packaging/desktop/legacy-policy.mjs';
import {
  inspectLegacyFixture,
  legacyFixture,
  powerShellExecutable,
} from '../packaging/desktop/legacy-discovery.mjs';

test('legacyMutexName matches CompanionTray.cs prefix and rejects unsafe names', () => {
  assert.equal(LEGACY_COMPANION_PORT, 47653);
  assert.equal(LEGACY_MUTEX_PREFIX, 'Local\\BrightspaceContext.');
  assert.equal(LEGACY_EXIT_ITEM, 'Exit companion');
  assert.equal(legacyMutexName('student'), 'Local\\BrightspaceContext.student');
  assert.equal(legacyMutexName('Jane Doe'), 'Local\\BrightspaceContext.Jane Doe');
  assert.equal(legacyMutexName('a.b-c_1'), 'Local\\BrightspaceContext.a.b-c_1');
  assert.equal(legacyMutexName('a\u{1F600}b'), 'Local\\BrightspaceContext.a\u{1F600}b');
  assert.equal(legacyMutexName('x'.repeat(256)), 'Local\\BrightspaceContext.' + 'x'.repeat(256));

  for (const bad of [
    '',
    '   ',
    'DOMAIN\\student',
    'student/other',
    'student\0extra',
    'student\n',
    'student\u0085',
    'student\uD800',
    'student\uDC00',
    'x'.repeat(257),
    null,
    undefined,
    42,
  ]) {
    assert.throws(() => legacyMutexName(bad), TypeError);
  }
});

test('classifyLegacyState handles clear, tray, listener, both, and fails closed', () => {
  const clear = classifyLegacyState({ mutex: 'clear', listener: 'clear' });
  assert.equal(Object.isFrozen(clear), true);
  assert.deepEqual(clear, { state: 'clear', reason: 'none', blocked: false, message: '' });

  const tray = classifyLegacyState({ mutex: 'occupied', listener: 'clear' });
  assert.equal(Object.isFrozen(tray), true);
  assert.equal(tray.state, 'occupied');
  assert.equal(tray.reason, 'tray');
  assert.equal(tray.blocked, true);
  assert.match(tray.message, /Exit companion/);
  assert.match(tray.message, /notification area/);

  const both = classifyLegacyState({ mutex: 'occupied', listener: 'occupied' });
  assert.equal(both.state, 'occupied');
  assert.equal(both.reason, 'tray_and_listener');
  assert.equal(both.blocked, true);
  assert.match(both.message, /Exit companion/);

  const listener = classifyLegacyState({ mutex: 'clear', listener: 'occupied' });
  assert.equal(listener.state, 'occupied');
  assert.equal(listener.reason, 'listener');
  assert.equal(listener.blocked, true);
  assert.match(listener.message, /47653/);

  const throwingGetter = {
    get mutex() {
      throw new Error('secret-account');
    },
    listener: 'clear',
  };
  for (const bad of [
    undefined,
    null,
    'clear',
    [],
    {},
    { mutex: 'clear' },
    { listener: 'clear' },
    { mutex: 'unknown', listener: 'clear' },
    { mutex: 'clear', listener: 'unknown' },
    { mutex: 'CLEAR', listener: 'clear' },
    { mutex: 'occupied', listener: 'maybe' },
    { mutex: new String('clear'), listener: 'clear' },
    Object.create({ mutex: 'clear', listener: 'clear' }),
    throwingGetter,
  ]) {
    const res = classifyLegacyState(bad);
    assert.equal(Object.isFrozen(res), true);
    assert.equal(res.state, 'unavailable');
    assert.equal(res.reason, 'check_failed');
    assert.equal(res.blocked, true);
    assert.match(res.message, /Exit companion/);
    assert.equal(res.message.includes('secret-account'), false);
  }
});

test('inspectLegacy and legacyCollisionMessage sanitize failures and unknown reasons', async () => {
  const fromThrow = await inspectLegacy(async () => {
    throw new Error('secret-username-and-path');
  });
  assert.equal(fromThrow.state, 'unavailable');
  assert.equal(fromThrow.reason, 'check_failed');
  assert.equal(fromThrow.blocked, true);
  assert.equal(fromThrow.message.includes('secret-username-and-path'), false);

  const nonFn = await inspectLegacy('not-a-function');
  assert.equal(nonFn.state, 'unavailable');
  assert.equal(nonFn.blocked, true);

  assert.equal(legacyCollisionMessage({ reason: 'none' }), '');
  assert.match(legacyCollisionMessage({ reason: 'tray' }), /Exit companion/);
  assert.match(legacyCollisionMessage({ reason: 'listener' }), /47653/);
  assert.match(legacyCollisionMessage({ reason: '__proto__' }), /Could not verify/);
  assert.match(
    legacyCollisionMessage({
      get reason() {
        throw new Error('boom');
      },
    }),
    /Could not verify/,
  );
});

test('powerShellExecutable prefers inbox Windows PowerShell and falls back to pwsh.exe', () => {
  const seen = [];
  const chosen = powerShellExecutable({ SystemRoot: 'C:\\Windows' }, (p) => {
    seen.push(p);
    return true;
  });
  assert.equal(chosen, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.deepEqual(seen, ['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe']);

  assert.equal(powerShellExecutable({ SystemRoot: 'C:\\Windows' }, () => false), 'pwsh.exe');
  assert.equal(powerShellExecutable({}, () => true), 'pwsh.exe');
});

test('legacyFixture rejects malformed slots and production port before spawning', () => {
  const valid = randomUUID();
  for (const badSlot of [
    '',
    '------------------------------------',
    valid.toUpperCase(),
    'not-a-uuid',
    null,
  ]) {
    assert.throws(() => legacyFixture(badSlot, 49152), /Invalid isolated fixture/);
    assert.throws(() => inspectLegacyFixture(badSlot, 49152), /Invalid isolated fixture/);
  }
  for (const badPort of [0, 80, 1023, 47653, 65536, '49152', NaN]) {
    assert.throws(() => legacyFixture(valid, badPort), /Invalid isolated fixture/);
  }
});

test(
  'listener probe never writes bytes to an occupied loopback socket',
  { skip: process.platform !== 'win32' },
  async (t) => {
    let received = 0;
    const server = createServer((socket) => {
      socket.on('data', (chunk) => {
        received += chunk.length;
      });
      socket.on('error', () => {});
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const port = server.address().port;
    const inspect = inspectLegacyFixture(randomUUID(), port);
    const result = await inspect();
    assert.equal(result.state, 'occupied');
    assert.equal(result.reason, 'listener');
    assert.equal(result.blocked, true);
    assert.equal(received, 0);
  },
);
