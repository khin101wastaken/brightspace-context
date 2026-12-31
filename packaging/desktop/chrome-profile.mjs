import { chromium } from 'playwright-core';
import { cp, copyFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { withProfile } from './isolated.mjs';

async function stage(profile, path, port) {
  const origin = 'http://127.0.0.1:' + port;
  await cp(join(profile, 'runtime', 'extension'), path, { recursive: true });
  for (const file of [
    'pair.html',
    'pair.css',
    'pair.js',
    'recovery.mjs',
    'retrieval.mjs',
    'action.js',
  ]) {
    await copyFile(new URL('./chrome/' + file, import.meta.url), join(path, file));
  }
  await writeFile(
    join(path, 'manifest.json'),
    JSON.stringify({
      manifest_version: 3,
      name: 'Brightspace Context · Isolated demo',
      version: '1.0.0',
      permissions: ['storage'],
      host_permissions: ['http://127.0.0.1/*'],
      content_security_policy: {
        extension_pages:
          "default-src 'self'; object-src 'none'; connect-src " +
          origin +
          ' ws://127.0.0.1:' +
          port,
      },
      background: { service_worker: 'action.js' },
      action: { default_title: 'Brightspace Context' },
    }),
  );
}

export async function withChrome(run, { headless = true } = {}) {
  let demo;
  return withProfile(
    async (session) => {
      if (!demo || session.ownership !== 'owned') throw Error('Disposable owner required');
      const path = join(session.profile, 'extension');
      await stage(session.profile, path, demo.port);
      async function open() {
        // The extension-loading command is available only over this private debugging pipe.
        const context = await chromium.launchPersistentContext(join(session.profile, 'chrome'), {
          channel: 'chrome',
          headless,
          ignoreDefaultArgs: ['--disable-extensions'],
          args: ['--enable-unsafe-extension-debugging', '--no-proxy-server', '--disable-sync'],
        });
        try {
          const page = context.pages()[0] ?? (await context.newPage());
          const cdp = await context.browser().newBrowserCDPSession();
          const { id } = await cdp.send('Extensions.loadUnpacked', { path });
          await cdp.detach();
          const url = 'chrome-extension://' + id + '/pair.html';
          // Only the staged extension can request the temporary code. No credentials
          // are sent to the LMS, Tauri, the command line or the terminal.
          await context.exposeBinding('previewPairingCode', ({ page, frame }) =>
            page && frame === page.mainFrame() && frame.url() === url ? demo.code : null,
          );
          await page.goto(url);
          await page.waitForSelector('body[data-state]', { timeout: 10000 });
          if (page.url() !== url) throw Error('Unexpected pairing page');
          async function evaluate(action, timeout) {
            const page = context.pages().find((tab) => tab.url() === url);
            if (!page) throw Error('Pairing tab unavailable');
            let timer;
            try {
              return await Promise.race([
                page.evaluate(
                  ({ url, action }) => {
                    if (location.href !== url) return null;
                    return action === 'check'
                      ? globalThis.checkDemo()
                      : globalThis.previewRetrieval(action);
                  },
                  { url, action },
                ),
                new Promise((_, reject) => {
                  timer = setTimeout(() => reject(Error('Browser unavailable')), timeout);
                }),
              ]);
            } finally {
              clearTimeout(timer);
            }
          }
          async function retrieval(action) {
            if (!['read', 'pause', 'resume'].includes(action))
              throw Error('Invalid retrieval operation');
            const enabled = await evaluate(action, action === 'resume' ? 5500 : 2000);
            if (
              typeof enabled !== 'boolean' ||
              (action !== 'read' && enabled !== (action === 'resume'))
            )
              throw Error('Retrieval unavailable');
            return enabled;
          }
          async function checkDemo() {
            try {
              const evidence = await evaluate('check', 1250);
              return evidence === 'ready'
                ? 'demo-ready'
                : evidence === 'expired'
                  ? 'demo-expired'
                  : 'demo';
            } catch {
              return 'demo';
            }
          }
          return { context, page, checkDemo, retrieval };
        } catch (error) {
          await context.close();
          throw error;
        }
      }
      let chrome = await open();
      async function restart() {
        await chrome.context.close();
        chrome = await open();
        return chrome;
      }
      try {
        return await run({
          ...session,
          ...chrome,
          restart,
          catalog: (action) => demo.request(action),
          codex: (action) => demo.request(action),
        });
      } finally {
        await chrome.context.close();
      }
    },
    'demo-' + randomUUID(),
    (config) => {
      demo = config;
    },
  );
}
