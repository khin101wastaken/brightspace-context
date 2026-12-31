import test from 'node:test';
import assert from 'node:assert/strict';
import { withChrome } from './chrome-profile.mjs';

test(
  'Chrome demo pairs, expires, explicitly retries and reopens its sealed session',
  { timeout: 65000 },
  async () => {
    await withChrome(async ({ page, status, restart, checkDemo, catalog, retrieval }) => {
      const requests = [];
      page.on('request', (r) => {
        const u = new URL(r.url());
        if (u.protocol === 'http:' || u.protocol === 'https:')
          requests.push([u.hostname, u.port, u.pathname]);
      });
      const state = async (value) =>
        page.waitForSelector('body[data-state="' + value + '"]', { timeout: 7000 });
      await state('unpaired');
      await assert.rejects(retrieval('pause'));
      assert.equal((await status()).connectionState, 'unpaired');
      // Change one digit in memory without logging either code.
      await page.evaluate(() => {
        const input = document.querySelector('#code');
        const saved = input.value;
        input.value = (saved.startsWith('0') ? '1' : '0') + saved.slice(1);
        input.addEventListener('restore', () => (input.value = saved), { once: true });
      });
      await page.click('form button');
      await state('invalid');
      assert.equal((await status()).connectionState, 'unpaired');
      await page.dispatchEvent('#code', 'restore');
      await page.click('form button');
      await state('ready');
      assert.equal((await status()).connectionState, 'connected');
      assert.equal(await checkDemo(), 'demo-ready');
      assert.equal(await retrieval('read'), true);
      assert.deepEqual(await catalog('catalog'), { state: 'idle', saved: null });
      await catalog('sync');
      let result;
      for (let i = 0; i < 50; i++) {
        result = await catalog('catalog');
        if (!['queued', 'fetching'].includes(result.state)) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.equal(result.state, 'ready');
      assert.equal(result.saved.semesterId, '990001');
      assert.equal(result.saved.complete, 2);
      assert.equal(result.saved.entryCount, 9);
      assert.equal(result.saved.courses[0].entries[2].parentKey, 'module:991002');
      assert.equal(
        await page.evaluate(async () => {
          const records = await chrome.storage.local.get([
            'demo:course:990101',
            'demo:course:990102',
            'course:990101',
          ]);
          return (
            Object.keys(records).length === 2 &&
            Object.values(records).every((record) => record.encryptedStorage === 1)
          );
        }),
        true,
      );
      assert.equal(
        await page.evaluate(async () => {
          const { companionPairing } = await chrome.storage.local.get('companionPairing');
          return (
            Object.keys(companionPairing).join() === 'credential' && !!companionPairing.credential
          );
        }),
        true,
      );
      const [demo] = await Promise.all([page.waitForEvent('popup'), page.click('#demo')]);
      async function control(action) {
        const [response] = await Promise.all([
          demo.waitForResponse((r) => r.url().endsWith('/demo/control')),
          demo.click('[data-action="' + action + '"]'),
        ]);
        assert.equal(response.status(), 200);
      }
      const retries = () =>
        requests.filter(([, , p]) => p === '/demo-api/v1/requests/retry-login').length;
      await control('sign-out');
      assert.equal(await checkDemo(), 'demo-expired');
      assert.deepEqual(await catalog('catalog'), result);
      assert.equal((await status()).connectionState, 'connected');
      await page.click('#retry');
      await page.waitForSelector('body[data-state="expired"][aria-busy="false"]');
      assert.equal(retries(), 0);
      await control('sign-in');
      assert.equal(await checkDemo(), 'demo-ready');
      assert.equal(retries(), 0);
      await Promise.all([
        page.waitForResponse((r) => r.url().endsWith('/retry-login') && r.ok(), { timeout: 5000 }),
        page.click('#retry'),
      ]);
      assert.equal(retries(), 1);
      assert.equal(
        requests.some(([, , path]) => path.startsWith('/demo/content/')),
        false,
      );
      assert.equal(requests.filter(([, , path]) => path.endsWith('/content/toc')).length, 2);
      assert.equal(requests.filter(([, , p]) => p === '/v1/pair').length, 2);
      assert.ok(
        requests.every(
          ([host, port, path]) =>
            host === '127.0.0.1' &&
            port !== '47653' &&
            (path === '/v1/pair' || path.startsWith('/demo/') || path.startsWith('/demo-api/')),
        ),
      );
      await page.close();
      await assert.rejects(retrieval('resume'));
      assert.equal(await checkDemo(), 'demo');
      for (let i = 0; i < 30 && (await status()).connectionState === 'connected'; i++)
        await new Promise((r) => setTimeout(r, 100));
      assert.equal((await status()).connectionState, 'disconnected');
      const reopened = await restart();
      assert.equal(await reopened.page.getAttribute('body', 'data-state'), 'ready');
      assert.equal(await reopened.checkDemo(), 'demo-ready');
      assert.deepEqual(await catalog('catalog'), result);
      assert.equal((await status()).connectionState, 'connected');
      await reopened.page.click('#retrieval');
      await reopened.page.waitForSelector('body[data-retrieval="paused"]');
      assert.equal(await reopened.retrieval('read'), false);
      assert.equal(await reopened.checkDemo(), 'demo-ready');
      const paused = await restart();
      assert.equal(await paused.retrieval('read'), false);
      assert.equal((await status()).connectionState, 'disconnected');
      assert.deepEqual(await catalog('catalog'), result);
      assert.equal(await paused.retrieval('resume'), true);
      assert.equal((await status()).connectionState, 'connected');
      // A non-extension page cannot receive even the temporary pairing code.
      const other = await paused.context.newPage();
      assert.equal(
        await other.evaluate(async () => (await globalThis.previewPairingCode()) === null),
        true,
      );
    });
  },
);
