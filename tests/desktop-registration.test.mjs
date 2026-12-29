import test from 'node:test';
import assert from 'node:assert/strict';
import { registrationState } from '../packaging/desktop/registration.mjs';

const expected = Object.freeze({
  command: 'C:\\Example\\node.exe',
  script: 'C:\\Example\\start.js',
  directory: 'C:\\Example\\vault',
  port: 51234,
});
const entry = Object.freeze({
  command: expected.command,
  args: Object.freeze([expected.script]),
  env: Object.freeze({
    BRIGHTSPACE_CACHE_DIR: expected.directory,
    BRIGHTSPACE_COMPANION_PORT: String(expected.port),
  }),
});
const config = (value) => ({ mcp_servers: { 'brightspace-context': value } });

test('checks only the requested registration and leaves unrelated settings untouched', () => {
  const settings = config(entry);
  settings.mcp_servers.other = { command: 'other' };
  Object.defineProperty(settings, 'unrelated', {
    get() {
      throw Error();
    },
  });
  assert.equal(registrationState(settings, expected), 'configured');
  assert.equal(registrationState(settings, expected), 'configured');
  assert.equal(registrationState(config({ ...entry, enabled: true }), expected), 'configured');
  assert.equal(registrationState({}, expected), 'missing');
  assert.equal(registrationState({ mcp_servers: { other: {} } }, expected), 'missing');
});

test('rejects malformed settings, disabled entries and alternate launch arguments', () => {
  const invalid = [
    null,
    undefined,
    [],
    Object.create(entry),
    { ...entry, enabled: false },
    { ...entry, enabled: 'true' },
    { ...entry, command: 'other.exe' },
    { ...entry, args: [expected.script, '--extra'] },
    { ...entry, args: [undefined] },
    { ...entry, args: Object.assign([expected.script], { extra: true }) },
    { ...entry, env: { ...entry.env, BRIGHTSPACE_CACHE_DIR: 'C:\\Other' } },
    { ...entry, env: { ...entry.env, BRIGHTSPACE_COMPANION_PORT: expected.port } },
    { ...entry, env: { ...entry.env, EXTRA: 'value' } },
    { ...entry, cwd: '.' },
    { ...entry, [Symbol()]: true },
    Object.defineProperty({ ...entry }, 'hidden', { value: 1 }),
    Object.defineProperty({ ...entry }, 'command', {
      get() {
        throw Error();
      },
    }),
  ];
  for (const value of invalid) assert.equal(registrationState(config(value), expected), 'conflict');
  for (const settings of [null, [], { mcp_servers: null }, Object.create(config(entry))])
    assert.equal(registrationState(settings, expected), 'conflict');
});

test('refuses a production port or an invalid expected target before checking settings', () => {
  for (const port of [0, 1023, 47653, 65536, 1.5, '51234'])
    assert.equal(registrationState({}, { ...expected, port }), 'conflict');
  for (const directory of ['', 'relative', 'C:relative', 'C:\\test\n'])
    assert.equal(registrationState({}, { ...expected, directory }), 'conflict');
});
