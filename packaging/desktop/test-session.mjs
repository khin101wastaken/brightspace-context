import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { launch } from './isolated.mjs';
import { withChrome } from './chrome-profile.mjs';
import assert from 'node:assert/strict';

async function verify(action) {
  await promisify(execFile)(
    'pwsh.exe',
    [
      '-NoProfile',
      '-File',
      fileURLToPath(new URL('./test-session.ps1', import.meta.url)),
      '-Launcher',
      String(process.pid),
      '-Action',
      action,
    ],
    { windowsHide: true, timeout: 25000 },
  );
  console.log('Windows preview:', action);
}
await withChrome(async (session) => {
  const { page } = session;
  const controller = new AbortController();
  const desktop = launch({ ...session, signal: controller.signal });
  try {
    await verify('initial');
    await page.click('form button');
    await page.waitForSelector('body[data-state="ready"]', { timeout: 8000 });
    await verify('ready');
    await verify('sync');
    async function checkRetrieval(enabled) {
      const state = enabled ? 'enabled' : 'paused';
      await page.waitForSelector(`body[data-retrieval="${state}"]`, { timeout: 8000 });
      assert.equal(
        await page.evaluate(
          async () => (await chrome.storage.local.get('automaticRetrieval')).automaticRetrieval,
        ),
        enabled,
      );
      const connection = enabled ? 'connected' : 'disconnected';
      for (let i = 0; i < 30; i++) {
        if ((await session.status()).connectionState === connection) return;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw Error('Worker did not reach ' + connection);
    }
    await verify('pause');
    await checkRetrieval(false);
    assert.equal(await session.checkDemo(), 'demo-ready');
    await checkRetrieval(false);
    await page.click('#retrieval');
    await checkRetrieval(true);
    await verify('resumed');
    await page.click('#retrieval');
    await checkRetrieval(false);
    await verify('resume');
    await checkRetrieval(true);
    const { state, saved } = await session.catalog('catalog');
    if (state !== 'ready' || saved.complete !== 2 || saved.entryCount !== 9)
      throw Error('Expected two verified demo courses and nine outline entries');
    await verify('register');
    if ((await session.codex('codex')) !== 'configured') throw Error('Registration missing');
    await session.restartCompanion();
    if ((await session.codex('codex')) !== 'configured') throw Error('Registration lost');
    const restored = await session.catalog('catalog');
    if (restored.state !== 'ready' || restored.saved?.updatedAt !== saved.updatedAt)
      throw Error('Catalog lost');
    await verify('ready');
    await verify('saved');
    const [demo] = await Promise.all([page.waitForEvent('popup'), page.click('#demo')]);
    for (const [action, expected] of [
      ['sign-out', 'expired'],
      ['sign-in', 'ready'],
    ]) {
      await Promise.all([
        demo.waitForResponse((r) => r.url().endsWith('/demo/control') && r.ok()),
        demo.click('[data-action="' + action + '"]'),
      ]);
      await verify(expected);
      if (expected === 'expired') await verify('saved');
    }
  } finally {
    try {
      await verify('close');
    } catch (error) {
      controller.abort();
      await desktop.catch(() => {});
      throw error;
    }
    await desktop;
  }
});
