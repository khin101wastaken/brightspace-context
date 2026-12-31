import test from 'node:test';
import assert from 'node:assert/strict';

const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'];
const PORT = 47652;
const TOKEN = '0123456789abcdef'.repeat(4);
const MAX_BYTES = 262144;
const ENCODER = new TextEncoder();

function patchGlobals(onTimeout, onConsole) {
  const origTimeout = AbortSignal.timeout;
  const origFetch = globalThis.fetch;
  const origConsole = CONSOLE_METHODS.map((k) => [k, console[k]]);
  AbortSignal.timeout = onTimeout;
  globalThis.fetch = () => {
    throw new Error('unexpected global fetch');
  };
  for (const k of CONSOLE_METHODS) console[k] = (...args) => onConsole(k, args);
  return () => {
    AbortSignal.timeout = origTimeout;
    globalThis.fetch = origFetch;
    for (const [k, fn] of origConsole) console[k] = fn;
  };
}

const importCalls = [];
const restoreImport = patchGlobals(
  (...args) => {
    importCalls.push(['timeout', args]);
    return new AbortController().signal;
  },
  (k, args) => importCalls.push([k, args]),
);
let readStatus;
try {
  ({ readStatus } = await import('../packaging/desktop/status.mjs'));
} finally {
  restoreImport();
}

function stubEnv(t) {
  const timeoutArgs = [],
    signals = [],
    consoleCalls = [];
  const restore = patchGlobals(
    (ms) => {
      timeoutArgs.push(ms);
      const { signal } = new AbortController();
      signals.push(signal);
      return signal;
    },
    (k, args) => consoleCalls.push([k, args]),
  );
  t.after(() => {
    restore();
    assert.deepEqual(consoleCalls, [], 'expected no console output');
  });
  return { timeoutArgs, signals };
}

function makeStreamResponse(chunks, { status = 200, headers = {} } = {}) {
  let cancelled = false;
  let reads = 0;
  const stream = new ReadableStream(
    {
      pull(controller) {
        if (reads < chunks.length) controller.enqueue(chunks[reads++]);
        else controller.close();
      },
      cancel() {
        cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return {
    response: new Response(stream, { status, headers }),
    state: () => ({ cancelled, reads }),
  };
}

function jsonResponse(
  body,
  { status = 200, contentType = 'application/json', contentLength } = {},
) {
  const headers = {};
  if (contentType !== null) headers['content-type'] = contentType;
  if (contentLength !== undefined) headers['content-length'] = String(contentLength);
  const bytes = ENCODER.encode(typeof body === 'string' ? body : JSON.stringify(body));
  return makeStreamResponse([bytes], { status, headers });
}

function assertNoSecret(value, ...secrets) {
  const serialized = JSON.stringify(value) ?? '';
  for (const secret of secrets) assert.equal(serialized.includes(secret), false, 'secret leaked');
}

const okPayload = (version = '1.2.3', connectionState = 'connected', connected = true) => ({
  version,
  connectionState,
  connected,
});

test('import performs no I/O, timers, or logging', () => {
  assert.equal(typeof readStatus, 'function');
  assert.deepEqual(importCalls, []);
});

test('sends exact GET request contract once with no retries', async (t) => {
  const env = stubEnv(t);
  for (const [i, port] of [1024, 47652, 47654, 65535].entries()) {
    const calls = [];
    const { response } = jsonResponse(okPayload());
    const result = await readStatus(port, TOKEN, async (...args) => {
      calls.push(args);
      return response;
    });
    assert.deepEqual(result, { version: '1.2.3', connectionState: 'connected' });
    assert.equal(calls.length, 1);
    const [url, init] = calls[0];
    assert.equal(url, `http://127.0.0.1:${port}/manage/api/status?library=nyu`);
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.equal(Object.getPrototypeOf(init.headers), Object.prototype);
    assert.deepEqual(init.headers, {
      Origin: `http://127.0.0.1:${port}`,
      Authorization: `Bearer ${TOKEN}`,
    });
    assert.equal(env.timeoutArgs[i], 2500);
    assert.equal(init.signal, env.signals[i]);
  }
  assert.equal(env.timeoutArgs.length, 4);
});

test('ignores malformed retrieval preferences and unpaired reports', async (t) => {
  stubEnv(t);
  for (const automaticRetrieval of ['false', null, 0, { enabled: true }]) {
    const payload = { ...okPayload(), automaticRetrieval };
    const result = await readStatus(PORT, TOKEN, async () => jsonResponse(payload).response);
    assert.deepEqual(result, { version: '1.2.3', connectionState: 'connected' });
  }
  const unpaired = { ...okPayload('1.2.3', 'unpaired', false), automaticRetrieval: false };
  const result = await readStatus(PORT, TOKEN, async () => jsonResponse(unpaired).response);
  assert.deepEqual(result, { version: '1.2.3', connectionState: 'unpaired' });
});

test('returns version and connectionState for older companions, allows charset, ignores extras', async (t) => {
  stubEnv(t);
  const cases = [
    ['0.0.0', 'unpaired', false, 'application/json'],
    ['12345.67890.1.99999', 'disconnected', false, 'application/json; charset=utf-8'],
    ['1.0.0.0', 'connected', true, 'APPLICATION/JSON;charset=UTF-8'],
  ];
  for (const [version, connectionState, connected, contentType] of cases) {
    const payload = {
      ...okPayload(version, connectionState, connected),
      pairingCode: 'SECRET-PAIR-9999',
      token: TOKEN,
      metadata: { host: 'internal', secret: 'meta-secret' },
    };
    const result = await readStatus(
      PORT,
      TOKEN,
      async () => jsonResponse(payload, { contentType }).response,
    );
    assert.deepEqual(result, { version, connectionState });
    assertNoSecret(result, 'SECRET-PAIR-9999', TOKEN, 'meta-secret');
  }
});

test('accepts exact 262144-byte body and split multi-byte UTF-8 chunks', async (t) => {
  stubEnv(t);
  const base = JSON.stringify(okPayload());
  const exactResp = jsonResponse(base + ' '.repeat(MAX_BYTES - base.length), {
    contentLength: MAX_BYTES,
  });
  assert.deepEqual(await readStatus(PORT, TOKEN, async () => exactResp.response), {
    version: '1.2.3',
    connectionState: 'connected',
  });
  const full = ENCODER.encode(
    JSON.stringify({ ...okPayload('2.3.4.5', 'disconnected', false), metadata: 'é€😀' }),
  );
  const splitAt = full.indexOf(0xf0) + 2;
  const chunks = [full.subarray(0, 12), full.subarray(12, splitAt), full.subarray(splitAt)];
  const splitResp = makeStreamResponse(chunks, {
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
  assert.deepEqual(await readStatus(PORT, TOKEN, async () => splitResp.response), {
    version: '2.3.4.5',
    connectionState: 'disconnected',
  });
});

test('rejects invalid ports and tokens before I/O', async (t) => {
  const env = stubEnv(t);
  let calls = 0;
  const fetcher = async () => {
    calls++;
    return jsonResponse(okPayload()).response;
  };
  const badPorts = [
    47653,
    1023,
    0,
    -1,
    65536,
    1234.5,
    '8080',
    NaN,
    Infinity,
    -Infinity,
    null,
    undefined,
    true,
    1024n,
  ];
  for (const port of badPorts) {
    const res = await readStatus(port, TOKEN, fetcher);
    assert.deepEqual(res, { error: 'invalid' });
    assertNoSecret(res, TOKEN);
  }
  const badTokens = [
    'a'.repeat(63),
    'a'.repeat(65),
    'A'.repeat(64),
    '0123456789abcdeF'.repeat(4),
    'g'.repeat(64),
    ` ${TOKEN}`,
    `${TOKEN} `,
    `${TOKEN}\n`,
    '',
    null,
    undefined,
    123,
    {},
  ];
  for (const token of badTokens) {
    const res = await readStatus(PORT, token, fetcher);
    assert.deepEqual(res, { error: 'invalid' });
    if (typeof token === 'string' && token.trim()) assertNoSecret(res, token.trim());
  }
  assert.equal(calls, 0);
  assert.equal(env.timeoutArgs.length, 0);
});

test('maps 401/403 to unauthorized and other HTTP/fetch errors to unavailable', async (t) => {
  stubEnv(t);
  for (const [status, expected] of [
    [401, 'unauthorized'],
    [403, 'unauthorized'],
    [302, 'unavailable'],
    [400, 'unavailable'],
    [404, 'unavailable'],
    [429, 'unavailable'],
    [500, 'unavailable'],
    [503, 'unavailable'],
  ]) {
    let calls = 0;
    const { response, state } = jsonResponse({ token: TOKEN }, { status });
    const res = await readStatus(PORT, TOKEN, async () => {
      calls++;
      return response;
    });
    assert.deepEqual(res, { error: expected });
    assertNoSecret(res, TOKEN);
    assert.equal(calls, 1);
    assert.deepEqual(state(), { cancelled: true, reads: 0 });
  }
  assert.deepEqual(await readStatus(PORT, TOKEN, async () => new Response(null, { status: 401 })), {
    error: 'unauthorized',
  });
  assert.deepEqual(await readStatus(PORT, TOKEN, async () => new Response(null, { status: 204 })), {
    error: 'unavailable',
  });
  for (const fail of [
    async () => {
      throw new TypeError('fetch failed');
    },
    async () => {
      throw new DOMException('timed out', 'TimeoutError');
    },
    async () => {
      throw new Error(`network ${TOKEN}`);
    },
    () => {
      throw new Error(`sync ${TOKEN}`);
    },
  ]) {
    let calls = 0;
    const res = await readStatus(PORT, TOKEN, () => {
      calls++;
      return fail();
    });
    assert.deepEqual(res, { error: 'unavailable' });
    assertNoSecret(res, TOKEN);
    assert.equal(calls, 1);
  }
});

test('enforces byte limit via content-length and stream count and cancels bodies', async (t) => {
  stubEnv(t);
  const byHeader = jsonResponse('x', { contentLength: MAX_BYTES + 1 });
  assert.deepEqual(await readStatus(PORT, TOKEN, async () => byHeader.response), {
    error: 'invalid',
  });
  assert.deepEqual(byHeader.state(), { cancelled: true, reads: 0 });
  for (const extraHeaders of [{}, { 'content-length': '10' }]) {
    const chunks = [
      new Uint8Array(200000).fill(0x20),
      new Uint8Array(62145).fill(0x20),
      new Uint8Array(10).fill(0x20),
    ];
    const streamed = makeStreamResponse(chunks, {
      headers: { 'content-type': 'application/json', ...extraHeaders },
    });
    assert.deepEqual(await readStatus(PORT, TOKEN, async () => streamed.response), {
      error: 'invalid',
    });
    assert.equal(streamed.state().cancelled, true);
    assert.equal(streamed.state().reads <= 2, true);
  }
});

test('rejects bad content-type, invalid JSON/bytes, and invalid schemas', async (t) => {
  stubEnv(t);
  for (const contentType of [
    null,
    'text/html; charset=utf-8',
    'text/plain',
    'application/jsonx',
    'application/problem+json',
  ]) {
    const { response, state } = jsonResponse(okPayload(), { contentType });
    if (contentType === null) assert.equal(response.headers.has('content-type'), false);
    assert.deepEqual(await readStatus(PORT, TOKEN, async () => response), { error: 'invalid' });
    assert.deepEqual(state(), { cancelled: true, reads: 0 });
  }
  assert.deepEqual(
    await readStatus(
      PORT,
      TOKEN,
      async () =>
        new Response(null, { status: 200, headers: { 'content-type': 'application/json' } }),
    ),
    { error: 'invalid' },
  );
  for (const raw of ['', '{bad']) {
    assert.deepEqual(await readStatus(PORT, TOKEN, async () => jsonResponse(raw).response), {
      error: 'invalid',
    });
  }
  const badUtf8 = makeStreamResponse([new Uint8Array([0xff, 0xfe])], {
    headers: { 'content-type': 'application/json' },
  });
  assert.deepEqual(await readStatus(PORT, TOKEN, async () => badUtf8.response), {
    error: 'invalid',
  });
  const badVersions = [
    '1.2',
    '1.2.3.4.5',
    '123456.0.0',
    'v1.2.3',
    '1.2.a',
    '1.2.3-beta',
    '1..3',
    ' 1.2.3',
    '',
    123,
  ];
  const badPayloads = [
    null,
    [],
    'x',
    1,
    true,
    ...badVersions.map((v) => okPayload(v)),
    okPayload('1.2.3', 'connected', false),
    okPayload('1.2.3', 'disconnected', true),
    okPayload('1.2.3', 'unpaired', true),
    { version: '1.2.3', connectionState: 'connected' },
    okPayload('1.2.3', 'connected', 'true'),
    okPayload('1.2.3', 'disconnected', 0),
    okPayload('1.2.3', 'online', true),
    okPayload('1.2.3', 'CONNECTED', true),
    { version: '1.2.3', connected: true },
  ];
  for (const payload of badPayloads) {
    assert.deepEqual(await readStatus(PORT, TOKEN, async () => jsonResponse(payload).response), {
      error: 'invalid',
    });
  }
});

test('handles mid-body stream error without throwing, logging, or leaking secrets', async (t) => {
  stubEnv(t);
  let sent = false;
  const stream = new ReadableStream(
    {
      pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(ENCODER.encode('{"version":"1.2.3",'));
        } else controller.error(new Error(`stream ${TOKEN}`));
      },
    },
    { highWaterMark: 0 },
  );
  const response = new Response(stream, {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  const res = await readStatus(PORT, TOKEN, async () => response);
  assert.ok(res && typeof res === 'object' && ['unavailable', 'invalid'].includes(res.error));
  assertNoSecret(res, TOKEN);
});
