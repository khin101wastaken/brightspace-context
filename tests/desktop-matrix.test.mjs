import test from 'node:test';
import assert from 'node:assert/strict';
import { exerciseLifecycle } from '../packaging/desktop/lifecycle-matrix.mjs';

function makeAdapter({ onBefore, onAfter, onAct, onDispose } = {}) {
  const events = [],
    opens = [];
  let active = 0,
    maxActive = 0;
  const open = async (spec) => {
    opens.push(spec);
    maxActive = Math.max(maxActive, ++active);
    events.push(`${spec.id}:open`);
    let phase = 'before';
    const existing = spec.ownership === 'existing';
    const hidden = spec.action === 'close' && spec.background;
    const baseState = (p) =>
      p === 'before'
        ? { window: 'visible', service: true, sameOwner: true, observerAlive: existing }
        : {
            window: hidden ? 'hidden' : 'exited',
            service: hidden || existing,
            sameOwner: hidden || existing,
            observerAlive: existing,
          };
    return {
      async configure(bg) {
        events.push(`${spec.id}:configure:${bg}`);
      },
      async observe() {
        events.push(`${spec.id}:observe:${phase}`);
        const override = phase === 'before' ? onBefore : onAfter;
        return override ? override(spec, baseState(phase)) : baseState(phase);
      },
      async act(action) {
        events.push(`${spec.id}:act:${action}`);
        if (onAct) await onAct(spec);
        phase = 'after';
      },
      async dispose() {
        events.push(`${spec.id}:dispose`);
        active -= 1;
        if (onDispose) await onDispose(spec);
      },
    };
  };
  return { open, events, opens, getMaxActive: () => maxActive };
}

test('passes all 8 scenarios sequentially with unique groups and separate owners', async () => {
  const adapter = makeAdapter();
  const passed = await exerciseLifecycle(adapter);
  assert.equal(passed.length, 8);
  assert.equal(adapter.getMaxActive(), 1);
  assert.equal(new Set(adapter.opens.map((o) => o.group)).size, 8);
  assert.deepEqual(
    passed.map((s) => [s.ownership, s.background, s.action]),
    [
      ['owned', false, 'close'],
      ['owned', false, 'quit'],
      ['owned', true, 'close'],
      ['owned', true, 'quit'],
      ['existing', false, 'close'],
      ['existing', false, 'quit'],
      ['existing', true, 'close'],
      ['existing', true, 'quit'],
    ],
  );
  for (const s of adapter.opens) assert.equal(s.separateOwner, s.ownership === 'existing');
  const expected = passed.flatMap((s) => [
    `${s.id}:open`,
    `${s.id}:configure:${s.background}`,
    `${s.id}:observe:before`,
    `${s.id}:act:${s.action}`,
    `${s.id}:observe:after`,
    `${s.id}:dispose`,
  ]);
  assert.deepEqual(adapter.events, expected);
});

test('labels assertion failures on wrong states and still disposes', async () => {
  const cases = [
    ['owned/background=false/close', 'observerAlive', 'onBefore', true],
    ['owned/background=true/close', 'window', 'onAfter', 'exited'],
    ['existing/background=false/quit', 'service', 'onAfter', 1],
  ];
  for (const [id, field, hook, bad] of cases) {
    const adapter = makeAdapter({
      [hook]: (s, st) => (s.id === id ? { ...st, [field]: bad } : st),
    });
    await assert.rejects(() => exerciseLifecycle(adapter), new RegExp(`${id}.*${field}`));
    assert.ok(adapter.events.includes(`${id}:dispose`));
  }
});

test('keeps primary error when dispose fails and propagates standalone dispose error', async () => {
  const primaryErr = new Error('act boom');
  const disposeErr = new Error('dispose boom');
  const both = makeAdapter({
    onAct: () => {
      throw primaryErr;
    },
    onDispose: () => {
      throw disposeErr;
    },
  });
  await assert.rejects(
    () => exerciseLifecycle(both),
    (err) => err === primaryErr,
  );
  assert.ok(both.events.includes('owned/background=false/close:dispose'));
  const onlyDispose = makeAdapter({
    onDispose: () => {
      throw disposeErr;
    },
  });
  await assert.rejects(
    () => exerciseLifecycle(onlyDispose),
    (err) => err === disposeErr,
  );
});
