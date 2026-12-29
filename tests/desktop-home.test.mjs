import test from 'node:test';
import assert from 'node:assert/strict';
import { files, initial, reduce } from '../packaging/desktop/src/home.mjs';

const DEGRADED = ['offline', 'unpaired', 'paused', 'signin', 'failed'];
const NO_FILE_MODES = ['empty', 'loading'];
const FILE_MODES = ['ready', ...DEGRADED];
const ALL_MODES = ['ready', ...NO_FILE_MODES, ...DEGRADED];
const FILE_FIELDS = ['id', 'name', 'course', 'module', 'size', 'when'];

function assertState(state, expected) {
  assert.equal(Object.isFrozen(state), true);
  assert.equal(state.mode, expected.mode);
  assert.equal(state.selected, expected.selected);
  assert.equal(state.synced, expected.synced);
}

function step(state, action) {
  const before = { mode: state.mode, selected: state.selected, synced: state.synced };
  const next = reduce(state, action);
  assert.equal(Object.isFrozen(next), true);
  assert.equal(state.mode, before.mode);
  assert.equal(state.selected, before.selected);
  assert.equal(state.synced, before.synced);
  return next;
}

test('files export contains the four frozen items in order', () => {
  assert.equal(Array.isArray(files), true);
  assert.equal(Object.isFrozen(files), true);
  assert.equal(files.length, 4);
  assert.throws(() => {
    files.push({});
  }, TypeError);

  const expected = [
    { id: 'lab', name: 'Lab 3.ipynb', when: '24 min ago' },
    {
      id: 'pdf',
      name: 'Lecture 4.pdf',
      course: 'Computer Networks',
      module: 'Week 4',
      size: '2.4 MB',
      when: '1 hr ago',
    },
    { id: 'slides', name: 'Week 6.pptx', when: 'Yesterday' },
    { id: 'doc', name: 'Reading list.docx', when: 'Yesterday' },
  ];

  for (let i = 0; i < expected.length; i += 1) {
    const item = files[i];
    assert.equal(Object.isFrozen(item), true);
    for (const field of FILE_FIELDS) {
      assert.equal(typeof item[field], 'string');
    }
    for (const [key, value] of Object.entries(expected[i])) {
      assert.equal(item[key], value);
    }
  }

  assert.throws(() => {
    files[0].name = 'Changed';
  }, TypeError);
});

test('initial() returns frozen state with expected defaults and fallbacks', () => {
  const def = initial();
  assertState(def, { mode: 'ready', selected: 'pdf', synced: false });
  assert.throws(() => {
    def.selected = 'lab';
  }, TypeError);

  assertState(initial('ready'), { mode: 'ready', selected: 'pdf', synced: false });

  for (const mode of NO_FILE_MODES) {
    assertState(initial(mode), { mode, selected: null, synced: false });
  }

  for (const mode of DEGRADED) {
    assertState(initial(mode), { mode, selected: 'pdf', synced: false });
  }

  for (const bad of ['unknown', '', null, undefined, 42, true, {}, []]) {
    assertState(initial(bad), { mode: 'ready', selected: 'pdf', synced: false });
  }
});

test('reduce select handles valid ids in file modes and invalid ids across all modes', () => {
  for (const mode of FILE_MODES) {
    const base = initial(mode);
    for (const item of files) {
      const next = step(base, { type: 'select', id: item.id });
      assertState(next, { mode, selected: item.id, synced: false });
    }
  }

  for (const mode of ALL_MODES) {
    const base = initial(mode);
    for (const badId of ['missing', '', null, undefined, 123, {}]) {
      assert.deepEqual(step(base, { type: 'select', id: badId }), base);
    }
  }
});

test('reduce move handles stepping, clamping, null selection, bad deltas, and empty/loading', () => {
  const start = initial('ready');
  assertState(step(start, { type: 'move', delta: 1 }), {
    mode: 'ready',
    selected: 'slides',
    synced: false,
  });
  assertState(step(start, { type: 'move', delta: -1 }), {
    mode: 'ready',
    selected: 'lab',
    synced: false,
  });

  const atFirst = step(start, { type: 'select', id: 'lab' });
  assertState(step(atFirst, { type: 'move', delta: -1 }), {
    mode: 'ready',
    selected: 'lab',
    synced: false,
  });

  const atLast = step(start, { type: 'select', id: 'doc' });
  assertState(step(atLast, { type: 'move', delta: 1 }), {
    mode: 'ready',
    selected: 'doc',
    synced: false,
  });

  const cleared = step(start, { type: 'dismiss' });
  assertState(step(cleared, { type: 'move', delta: 1 }), {
    mode: 'ready',
    selected: 'lab',
    synced: false,
  });
  assertState(step(cleared, { type: 'move', delta: -1 }), {
    mode: 'ready',
    selected: 'doc',
    synced: false,
  });

  for (const delta of [0, 2, -2, 1.5, '1', null, undefined, Number.NaN]) {
    assert.deepEqual(step(start, { type: 'move', delta }), start);
  }

  for (const mode of NO_FILE_MODES) {
    const base = initial(mode);
    for (const delta of [1, -1]) {
      assert.deepEqual(step(base, { type: 'move', delta }), base);
    }
  }
});

test('reduce dismiss clears selected without changing mode or synced', () => {
  const ready = initial('ready');
  const cleared = step(ready, { type: 'dismiss' });
  assertState(cleared, { mode: 'ready', selected: null, synced: false });
  assert.deepEqual(step(cleared, { type: 'dismiss' }), cleared);

  const offline = initial('offline');
  assertState(step(offline, { type: 'dismiss' }), {
    mode: 'offline',
    selected: null,
    synced: false,
  });
});

test('reduce sync sets synced true only in ready mode', () => {
  const ready = step(initial('ready'), { type: 'select', id: 'lab' });
  const synced = step(ready, { type: 'sync' });
  assertState(synced, { mode: 'ready', selected: 'lab', synced: true });
  assertState(step(synced, { type: 'sync' }), {
    mode: 'ready',
    selected: 'lab',
    synced: true,
  });

  for (const mode of ALL_MODES.filter((m) => m !== 'ready')) {
    const base = initial(mode);
    assert.deepEqual(step(base, { type: 'sync' }), base);
  }
});

test('reduce recover moves degraded modes to ready keeping selected and synced', () => {
  for (const mode of DEGRADED) {
    const base = initial(mode);
    assertState(step(base, { type: 'recover' }), {
      mode: 'ready',
      selected: 'pdf',
      synced: false,
    });

    const custom = Object.freeze({ mode, selected: 'doc', synced: true });
    assertState(step(custom, { type: 'recover' }), {
      mode: 'ready',
      selected: 'doc',
      synced: true,
    });

    const cleared = step(base, { type: 'dismiss' });
    assertState(step(cleared, { type: 'recover' }), {
      mode: 'ready',
      selected: null,
      synced: false,
    });
  }

  for (const mode of ['ready', ...NO_FILE_MODES]) {
    const base = initial(mode);
    assert.deepEqual(step(base, { type: 'recover' }), base);
  }
  const syncedReady = step(initial('ready'), { type: 'sync' });
  assert.deepEqual(step(syncedReady, { type: 'recover' }), syncedReady);
});

test('reduce ignores null, malformed, and unknown actions', () => {
  const base = initial('ready');
  const badActions = [
    null,
    undefined,
    false,
    0,
    42,
    'select',
    [],
    {},
    { type: '' },
    { type: 'unknown' },
    { type: 123 },
    { type: null },
  ];

  for (const action of badActions) {
    assert.deepEqual(step(base, action), base);
  }
});
