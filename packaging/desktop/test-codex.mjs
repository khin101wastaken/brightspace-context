import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, readdir, access, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parse } from 'smol-toml';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { withChrome } from './chrome-profile.mjs';
import { registrationState } from './registration.mjs';

const name = 'brightspace-context';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('isolated registration refuses conflicting entries without rewriting settings', async () => {
  await withChrome(async ({ profile, codex }) => {
    const home = join(profile, 'codex');
    const config = join(home, 'config.toml');
    await mkdir(home);
    const original = '[mcp_servers.brightspace-context]\ncommand = "other.exe"\n';
    await writeFile(config, original);
    assert.equal(await codex('codex'), 'conflict');
    assert.equal(await codex('register'), 'conflict');
    assert.equal(await readFile(config, 'utf8'), original);
  });
});

async function registeredClient(profile, port) {
  const home = join(profile, 'codex');
  const config = parse(await readFile(join(home, 'config.toml'), 'utf8'));
  const expected = {
    command: process.execPath,
    script: join(profile, 'runtime', 'mcp', 'start.js'),
    directory: join(profile, 'companion'),
    port,
  };
  assert.equal(registrationState(config, expected), 'configured');
  const { stdout } = await promisify(execFile)('codex.exe', ['mcp', 'list', '--json'], {
    cwd: profile,
    env: {
      Path: process.env.Path,
      SystemRoot: process.env.SystemRoot,
      CODEX_HOME: home,
      USERPROFILE: profile,
      HOME: profile,
      APPDATA: join(profile, 'appdata'),
      LOCALAPPDATA: join(profile, 'local'),
      TEMP: profile,
      TMP: profile,
    },
    timeout: 15000,
    windowsHide: true,
  });
  const servers = JSON.parse(stdout);
  assert.equal(servers.length, 1);
  assert.equal(servers[0].name, name);
  assert.equal(servers[0].enabled, true);
  const { command, args, env } = config.mcp_servers[name];
  const client = new Client({ name: 'isolated-desktop-check', version: '1.0.0' });
  await client.connect(
    new StdioClientTransport({
      command,
      args,
      cwd: profile,
      stderr: 'ignore',
      env: { ...env, CODEX_HOME: home, NODE_OPTIONS: '--no-use-env-proxy' },
    }),
  );
  return client;
}

async function call(client, name, args = {}, provider = 'demo') {
  const response = await client.callTool({ name, arguments: { provider, ...args } });
  assert.ok(!response.isError, 'MCP call failed: ' + name);
  const value = JSON.parse(response.content[0].text);
  assert.ok(!value.diagnostic?.stopPolling, 'MCP requested recovery');
  return value;
}

test(
  'isolated registration survives a fresh companion and retrieves one encrypted PDF',
  { timeout: 90000 },
  async () => {
    let directory;
    await withChrome(
      async ({ profile, page, catalog, codex, status, restartCompanion, checkDemo }) => {
        directory = profile;
        const requests = [];
        page.on('request', (request) => {
          const url = new URL(request.url());
          if (url.protocol.startsWith('http')) requests.push({ url, method: request.method() });
        });
        await page.click('form button');
        await page.waitForSelector('body[data-state="ready"]', { timeout: 8000 });
        await catalog('sync');
        let result;
        for (let i = 0; i < 50; i++) {
          result = await catalog('catalog');
          if (!['queued', 'fetching'].includes(result.state)) break;
          await delay(100);
        }
        assert.equal(result.state, 'ready');
        assert.equal(result.saved.entryCount, 9);
        assert.equal(await codex('codex'), 'missing');
        assert.equal(await codex('register'), 'configured');
        const config = join(profile, 'codex', 'config.toml');
        const original = await readFile(config);
        assert.equal(await codex('register'), 'configured');
        assert.deepEqual(await readFile(config), original);
        const port = Number(requests.find(({ url }) => url.pathname === '/v1/pair').url.port);
        await restartCompanion();
        assert.equal(await codex('codex'), 'configured');
        assert.deepEqual(await catalog('catalog'), result);
        assert.deepEqual(await readFile(config), original);
        assert.equal(await checkDemo(), 'demo-ready');
        assert.equal((await status()).connectionState, 'connected');
        const client = await registeredClient(profile, port);
        try {
          assert.equal(client.getServerVersion().name, name);
          assert.equal((await call(client, 'list_courses')).total, 2);
          assert.equal((await call(client, 'list_courses', {}, 'nyu')).total, 0);
          assert.equal((await call(client, 'list_cached_documents')).total, 0);
          const { entries } = await call(client, 'search_catalog', { courseId: '990101' });
          const entry = entries.find((item) => item.key === 'document:992001');
          assert.ok(entry.cacheSupported && !entry.cachedDocumentId);
          const args = { courseId: '990101', key: entry.key, waitSeconds: 15 };
          const first = await call(client, 'request_document', args);
          assert.equal(first.state, 'ready');
          assert.equal(first.source, 'brightspace');
          const { id, sha256, bytes, uri } = first.document;
          const originalPdf = await readFile(
            new URL('../../companion/demo-assets/field-guide.pdf', import.meta.url),
          );
          assert.equal(sha256, digest(originalPdf));
          assert.equal(bytes, originalPdf.length);
          assert.equal(uri, 'brightspace-cache://demo/documents/' + id);
          const text = await call(client, 'read_document_text', { id, sha256, limit: 2000 });
          assert.match(text.text, /\[Page 1\]/);
          assert.ok(text.text.length > 40 && !text.temporaryFileCreated);
          const repeat = await call(client, 'request_document', args);
          assert.equal(repeat.source, 'cache');
          for (const key of ['id', 'sha256', 'bytes', 'fetchedAt', 'uri'])
            assert.equal(repeat.document[key], first.document[key], key);
          assert.equal((await call(client, 'list_cached_documents')).total, 1);
          assert.equal((await call(client, 'list_cached_documents', {}, 'nyu')).total, 0);
          const vault = join(profile, 'companion', 'demo');
          const stored = await readFile(join(vault, id + '.pdf.vault'));
          assert.equal(stored.subarray(0, 5).toString(), 'BSCV1');
          assert.ok(!stored.includes('%PDF-'));
          assert.deepEqual(await readdir(join(vault, 'temporary-exports')), []);
          assert.equal(
            requests.filter(
              ({ url, method }) => url.pathname.startsWith('/demo/content/') && method === 'GET',
            ).length,
            1,
          );
          assert.ok(
            requests.every(({ url }) => url.hostname === '127.0.0.1' && Number(url.port) === port),
          );
          assert.equal(requests.filter(({ url }) => url.pathname === '/v1/pair').length, 1);
          console.log('Verified demo PDF:', bytes, 'bytes, SHA-256', sha256);
        } finally {
          await client.close();
        }
      },
    );
    await assert.rejects(access(directory), { code: 'ENOENT' });
  },
);
