import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { COMPANION_VERSION } from '../../companion/version.js';
import { withProfile } from './isolated.mjs';
import { openSession } from './owner.mjs';
import { endpoint, probe } from './discovery.mjs';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { once } from 'node:events';

test('isolated management reads expose only health and retire the profile on exit', async () => {
  let directory;
  await withProfile(async ({ profile, status, readRetrieval, changeRetrieval }) => {
    directory = profile;
    const expected = { version: COMPANION_VERSION, connectionState: 'unpaired' };
    assert.deepEqual(await status(), expected);
    assert.equal(await readRetrieval(), null);
    assert.equal(await changeRetrieval(false), null);
    assert.equal(await changeRetrieval(true), null);
    assert.deepEqual(await status(), expected);
  });
  await assert.rejects(access(directory), { code: 'ENOENT' });
});

test(
  'simultaneous launches share one service and only its owner stops it',
  { timeout: 35000 },
  async (t) => {
    const slot = randomUUID();
    const sessions = await Promise.all(
      [1, 2, 3].map(async () => {
        const session = await openSession(slot);
        t.after(() => session.close());
        return session;
      }),
    );
    assert.deepEqual(sessions.map((s) => s.ownership).sort(), ['existing', 'existing', 'owned']);
    const owner = sessions.find((s) => s.ownership === 'owned');
    const [borrower, observer] = sessions.filter((s) => s !== owner);
    assert.equal(await owner.readRetrieval(), null);
    assert.equal(borrower.readRetrieval, undefined);
    assert.equal(borrower.changeRetrieval, undefined);
    assert.equal(observer.readRetrieval, undefined);
    await borrower.close();
    assert.deepEqual(await observer.status(), await owner.status());
    await owner.close();
    assert.equal(await owner.readRetrieval(), null);
    assert.equal(await probe(slot), null);
    await assert.rejects(observer.status(), /unavailable/);
    const replacement = await openSession(slot);
    t.after(() => replacement.close());
    assert.equal(replacement.ownership, 'owned');
    await assert.rejects(observer.status(), /unavailable/);
    await observer.close();
    assert.equal((await replacement.status()).version, COMPANION_VERSION);
  },
);

test('an unknown pipe listener is neither trusted nor stopped', async (t) => {
  const slot = randomUUID();
  const { pipe } = endpoint(slot);
  let requests = 0;
  const foreign = createServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', () => {
      requests++;
      socket.end('0.10.1.8 unpaired invalid\n');
    });
  });
  foreign.listen(pipe);
  await once(foreign, 'listening');
  t.after(() => foreign.close());
  await assert.rejects(openSession(slot), /unavailable/);
  assert.equal(requests, 1);
  assert.equal(foreign.listening, true);
});

test('a failed launch still cleans up the disposable profile', async () => {
  let directory;
  await assert.rejects(
    withProfile(async ({ profile }) => {
      directory = profile;
      throw new Error('synthetic launch failure');
    }),
    /synthetic launch failure/,
  );
  await assert.rejects(access(directory), { code: 'ENOENT' });
});
