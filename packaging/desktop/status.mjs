const MAX_BODY_BYTES = 262144;
const TOKEN_RE = /^[0-9a-f]{64}$/;
const VERSION_RE = /^\d{1,5}(?:\.\d{1,5}){2,3}$/;
const CONTENT_TYPE_RE = /^\s*application\/json(?:\s*;\s*charset=(?:"utf-8"|utf-8))?\s*$/i;
const CONTENT_LENGTH_RE = /^\d+$/;
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

async function cancelQuietly(target, isResponse = false) {
  try {
    await (isResponse ? target?.body : target)?.cancel?.();
  } catch {
    // Ignore cancel failures so raw errors never leak.
  }
}

function toBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return null;
}

function hasValidContentLength(headers) {
  const raw = headers?.get?.('content-length');
  if (raw === null || raw === undefined) return true;
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!CONTENT_LENGTH_RE.test(trimmed)) return false;
  const length = Number(trimmed);
  return Number.isSafeInteger(length) && length <= MAX_BODY_BYTES;
}

async function readBoundedBody(response) {
  let body;
  try {
    body = response.body;
  } catch {
    return { error: 'unavailable' };
  }
  if (body === null || body === undefined) return { error: 'invalid' };
  if (typeof body.getReader !== 'function') return { error: 'unavailable' };

  let reader;
  const chunks = [];
  let total = 0;
  try {
    reader = body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      const chunk = toBytes(value);
      if (!chunk) {
        await cancelQuietly(reader);
        return { error: 'unavailable' };
      }
      total += chunk.byteLength;
      if (total > MAX_BODY_BYTES) {
        await cancelQuietly(reader);
        return { error: 'invalid' };
      }
      chunks.push(chunk);
    }
  } catch {
    await cancelQuietly(reader ?? response, !reader);
    return { error: 'unavailable' };
  } finally {
    try {
      reader?.releaseLock?.();
    } catch {
      // Ignore lock release failures.
    }
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes };
}

function parseStatus(bytes, requested) {
  let data;
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return { error: 'invalid' };
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    return { error: 'invalid' };
  }
  if (requested !== undefined) {
    return Object.keys(data).length === 1 && data.enabled === requested
      ? { enabled: data.enabled }
      : { error: 'invalid' };
  }
  if (!hasOwn(data, 'version') || !hasOwn(data, 'connectionState') || !hasOwn(data, 'connected')) {
    return { error: 'invalid' };
  }
  const { version, connectionState, connected } = data;
  if (typeof version !== 'string' || !VERSION_RE.test(version)) return { error: 'invalid' };
  const matches =
    (connectionState === 'connected' && connected === true) ||
    ((connectionState === 'disconnected' || connectionState === 'unpaired') && connected === false);
  if (!matches) return { error: 'invalid' };
  const status = { version, connectionState };
  if (connectionState !== 'unpaired' && hasOwn(data, 'automaticRetrieval') && typeof data.automaticRetrieval === 'boolean') {
    status.automaticRetrieval = data.automaticRetrieval;
  }
  return status;
}

export async function readStatus(port, token, fetcher = globalThis.fetch, provider = 'nyu') {
  return managementRequest(port, token, fetcher, provider);
}

export async function changeRetrieval(port, token, enabled, fetcher = globalThis.fetch) {
  if (typeof enabled !== 'boolean') return null;
  const result = await managementRequest(port, token, fetcher, 'nyu', enabled);
  return result.enabled ?? null;
}

async function managementRequest(port, token, fetcher, provider, enabled) {
  if (provider !== 'demo' && provider !== 'nyu') return { error: 'invalid' };
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 47653) {
    return { error: 'invalid' };
  }
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) return { error: 'invalid' };

  const origin = `http://127.0.0.1:${port}`;
  const writing = enabled !== undefined;
  const path = writing ? '/manage/api/retrieval' : `/manage/api/status?library=${provider}`;
  const headers = { Origin: origin, Authorization: `Bearer ${token}` };
  if (writing) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetcher(origin + path, {
      method: writing ? 'POST' : 'GET',
      ...(writing ? { body: JSON.stringify({ enabled }) } : {}),
      redirect: 'error',
      credentials: 'omit',
      headers,
      signal: AbortSignal.timeout(writing ? 4200 : 2500),
    });
    if (!response || typeof response !== 'object') return { error: 'unavailable' };
    if (response.status === 401 || response.status === 403) {
      await cancelQuietly(response, true);
      return { error: 'unauthorized' };
    }
    if (response.status !== 200) {
      await cancelQuietly(response, true);
      return { error: 'unavailable' };
    }
    const contentType = response.headers?.get?.('content-type');
    if (
      typeof contentType !== 'string' ||
      !CONTENT_TYPE_RE.test(contentType) ||
      !hasValidContentLength(response.headers)
    ) {
      await cancelQuietly(response, true);
      return { error: 'invalid' };
    }
  } catch {
    await cancelQuietly(response, true);
    return { error: 'unavailable' };
  }
  try {
    const result = await readBoundedBody(response);
    return result.error ? result : parseStatus(result.bytes, enabled);
  } catch {
    return { error: 'unavailable' };
  }
}
