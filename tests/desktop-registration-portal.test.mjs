import test from 'node:test';
import assert from 'node:assert/strict';
import { registrationState } from '../packaging/desktop/registration.mjs';

const base = Object.freeze({
  command: 'C:\\Example\\node.exe',
  script: 'C:\\Example\\start.js',
  directory: 'C:\\Example\\vault',
  port: 51234,
});

const makeConfig = (target, extra = {}) => ({
  mcp_servers: {
    'brightspace-context': {
      command: target.command,
      args: [target.script],
      env: { BRIGHTSPACE_CACHE_DIR: target.directory, BRIGHTSPACE_COMPANION_PORT: String(target.port) },
      ...extra,
    },
    other: { command: 'other' },
  },
});

test('rejects parent traversal, ambiguous components and unsafe legacy Windows spelling', () => {
  const rejected = [
    'C:\\Example\\..\\Other\\node.exe', 'C:\\Example\\vault\\..', 'C:/Example/../node.exe',
    '\\\\fileserver\\share\\..\\other\\node.exe', 'C:\\Example\\.\\node.exe', 'C:\\Example\\.',
    '\\\\fileserver\\share\\.\\node.exe', 'C:\\\\Example\\node.exe', 'C:\\Example\\\\node.exe',
    'C:\\Example\\vault\\\\', 'C:\\\\', '\\\\fileserver\\\\share', '\\\\fileserver\\share\\\\node.exe',
    'C:\\Example/node.exe', '\\\\fileserver\\share/node.exe', 'C:\\Example \\node.exe',
    'C:\\Example\\ node.exe', 'C:\\Example.\\node.exe', 'C:\\Example\\node.exe.',
    'C:\\Example\\...\\node.exe', 'C:\\Example\\node.exe:stream', 'C:\\Example\\node*.exe',
    'C:\\Example\\node?.exe', 'C:\\Example\\"node".exe', 'C:\\Example\\a|b',
    'C:\\Example\\node\x7f.exe', '\\\\.\\C:\\Example\\node.exe', '\\\\?\\C:\\Example\\node.exe',
    '\\\\?\\UNC\\fileserver\\share\\node.exe', '\\\\fileserver \\share\\node.exe', '\\\\fileserver\\',
    'C:\\Example\\CON', 'C:\\Example\\NUL.txt', 'C:\\Example\\COM1.exe', 'C:\\Example\\lpt9.js',
    'C:\\Example\\AUX\\start.js', 'C:\\Example\\CON .js', 'C:\\Example\\COM\u00b9.txt',
    'C:\\Example\\CONIN$', 'C:\\Example\\CLOCK$', 'C:\\PROGRA~1\\Example\\node.exe',
    'C:\\Example\\START~1.JS', 'C:\\Example\\vault~2', 'C:\\Example\\PROGR~10',
    'C:\\Example\\MYFILE~1.TXT', '\\\\srv~1\\share\\node.exe', 'C:\\Example\\~1',
  ];
  for (const field of ['command', 'script', 'directory']) {
    for (const value of rejected) {
      const target = { ...base, [field]: value };
      assert.equal(registrationState({}, target), 'conflict', `${field}: ${value}`);
      assert.equal(registrationState(makeConfig(target), target), 'conflict', `${field}: ${value}`);
    }
  }
});

test('accepts valid drive paths, network shares and non-alias tilde names', () => {
  const validTargets = [
    { command: 'c:\\Program Files (x86)\\Example\\node.exe', script: 'C:\\Example\\console.exe', directory: 'C:\\Users\\alice\\.cache\\brightspace\\', port: 51234 },
    { command: 'C:/Example/node.exe', script: 'C:/Example/null.js', directory: 'C:/', port: 51235 },
    { command: '\\\\fileserver\\share\\node.exe', script: '\\\\fileserver\\share$\\start.js', directory: '\\\\files-01\\brightspace', port: 51236 },
    { command: 'C:\\Example\\Term projects~2026\\node.exe', script: 'C:\\Example\\ArchiveFolder~1\\app~1.js.bak', directory: 'C:\\Example\\Term projects~2026', port: 51237 },
    { command: 'C:\\Example\\my dir~1\\node.exe', script: 'C:\\Example\\folders~1\\app~1.json', directory: '\\\\fileserver~1\\share\\ArchiveFolder~1', port: 51238 },
  ];
  for (const target of validTargets) {
    const settings = makeConfig(target);
    Object.defineProperty(settings, 'unrelated', { get() { throw Error('unrelated accessed'); } });
    assert.equal(registrationState(settings, target), 'configured');
    assert.equal(registrationState({}, target), 'missing');
    assert.equal(registrationState(makeConfig(target, { enabled: false }), target), 'conflict');
    assert.equal(registrationState(settings, { ...target, port: 47653 }), 'conflict');
  }
});

test('H09 rejects roots, bare UNC shares and trailing separators for command and script while allowing directories', () => {
  const fileInvalid = [
    'C:\\',
    'C:/',
    'C:\\Example\\',
    'C:/Example/',
    '\\\\fileserver\\share',
    '\\\\fileserver\\share\\',
    '\\\\fileserver\\share\\dir\\',
  ];
  for (const field of ['command', 'script']) {
    for (const value of fileInvalid) {
      const target = { ...base, [field]: value };
      assert.equal(registrationState({}, target), 'conflict', `${field}: ${value}`);
      assert.equal(registrationState(makeConfig(target), target), 'conflict', `${field}: ${value}`);
    }
  }
  const dirValid = [
    'C:\\',
    'C:/',
    'C:\\Example\\',
    'C:/Example/',
    '\\\\fileserver\\share',
    '\\\\fileserver\\share\\',
    'C:\\Program Files\\My Vault\\',
  ];
  for (const directory of dirValid) {
    const target = { ...base, directory, command: 'C:\\Program Files\\My App\\node.exe', script: 'C:\\Program Files\\My App\\start.js' };
    assert.equal(registrationState(makeConfig(target), target), 'configured', directory);
  }
});
