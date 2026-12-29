import assert from 'node:assert/strict';

const OWNERSHIPS = ['owned', 'existing'];
const BACKGROUNDS = [false, true];
const ACTIONS = ['close', 'quit'];
let groupSeq = 0;

function assertState(label, state, expected) {
  assert.equal(state?.window, expected.window, `${label}: window`);
  assert.equal(state?.service, expected.service, `${label}: service`);
  assert.equal(state?.sameOwner, expected.sameOwner, `${label}: sameOwner`);
  assert.equal(state?.observerAlive, expected.observerAlive, `${label}: observerAlive`);
}

export async function exerciseLifecycle(adapter) {
  const passed = [];
  for (const ownership of OWNERSHIPS) {
    for (const background of BACKGROUNDS) {
      for (const action of ACTIONS) {
        const existing = ownership === 'existing';
        const id = `${ownership}/background=${background}/${action}`;
        const group = `lifecycle-${++groupSeq}-${ownership}-${background}-${action}`;
        const scenario = { id, ownership, background, action, group, separateOwner: existing };
        const handle = await adapter.open({ ...scenario });
        let hasPrimaryError = false;
        try {
          await handle.configure(background);
          assertState(`${id} [before]`, await handle.observe(), {
            window: 'visible',
            service: true,
            sameOwner: true,
            observerAlive: existing,
          });
          await handle.act(action);
          const hidden = action === 'close' && background;
          const keepService = hidden || existing;
          assertState(`${id} [after]`, await handle.observe(), {
            window: hidden ? 'hidden' : 'exited',
            service: keepService,
            sameOwner: keepService,
            observerAlive: existing,
          });
          passed.push(scenario);
        } catch (err) {
          hasPrimaryError = true;
          throw err;
        } finally {
          if (hasPrimaryError) {
            try {
              await handle.dispose();
            } catch {}
          } else {
            await handle.dispose();
          }
        }
      }
    }
  }
  return passed;
}
