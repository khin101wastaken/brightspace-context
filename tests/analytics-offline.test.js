import test from 'node:test';
import assert from 'node:assert/strict';
import { openAnalytics } from '../companion/analytics.js';

const ENDPOINT = 'https://metrics.example/v1/daily';
const DAY_MS = 86_400_000;
const RETRY_MS = 300_000;

for (const platform of ['win32', 'darwin']) {
  test(`analytics offline retry and opt-out (${platform})`, async () => {
    const store = new Map();
    const vault = {
      async read(key) {
        if (!store.has(key)) throw Object.assign(new Error(`ENOENT: ${key}`), { code: 'ENOENT' });
        return Buffer.from(store.get(key));
      },
      async writeJson(key, value) {
        store.set(key, Buffer.from(JSON.stringify(value)));
      },
      async remove(key) {
        store.delete(key);
      },
    };

    let nowMs = Date.parse('2026-01-15T12:00:00.000Z');
    const calls = [];
    let nextFetch = async () => { throw new Error('offline'); };
    const fetcher = async (url, init) => {
      calls.push({ url, init });
      return nextFetch(url, init);
    };

    const analytics = await openAnalytics({
      vault,
      platform,
      endpoint: ENDPOINT,
      version: '1.2.3',
      now: () => nowMs,
      fetcher,
    });
    try {
      assert.equal(calls.length, 0);
      assert.equal((await analytics.flush()).sent, false);
      assert.equal(calls.length, 0);

      await analytics.setEnabled(true);
      await analytics.record('retrieval');
      nowMs += DAY_MS;

      const failed = await analytics.flush();
      assert.equal(failed.sent, false);
      assert.equal(failed.reason, 'network-error');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, ENDPOINT);
      const firstBody = calls[0].init.body;

      const deferred = await analytics.flush();
      assert.equal(deferred.sent, false);
      assert.equal(deferred.reason, 'retry-later');
      assert.equal(calls.length, 1);

      nowMs += RETRY_MS;
      nextFetch = async () => ({ ok: true });
      const sent = await analytics.flush();
      assert.equal(sent.sent, true);
      assert.equal(calls.length, 2);
      assert.equal(calls[1].url, ENDPOINT);
      assert.equal(calls[1].init.body, firstBody);
      assert.equal(JSON.parse(calls[1].init.body).retrievals, 1);

      assert.equal((await analytics.flush()).sent, false);
      assert.equal(calls.length, 2);

      await analytics.record('retrieval');
      nowMs += DAY_MS;
      nextFetch = async () => { throw new Error('offline'); };
      const failedAgain = await analytics.flush();
      assert.equal(failedAgain.sent, false);
      assert.equal(failedAgain.reason, 'network-error');
      assert.equal(calls.length, 3);

      await analytics.setEnabled(false);
      nowMs += RETRY_MS;
      assert.equal((await analytics.flush()).sent, false);
      assert.equal(calls.length, 3);
    } finally {
      await analytics.close();
    }
  });
}
