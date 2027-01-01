const MAX_BODY_BYTES = 262144;
const TOKEN_RE = /^[0-9a-f]{64}$/;
const VERSION_RE = /^\d{1,5}(?:\.\d{1,5}){2,3}$/;
const UPDATE_VERSION_RE = /^\d{1,9}(?:\.\d{1,9}){2,3}$/;
const SEMESTER_ID_RE = /^\d{1,64}$/;
const SYNC_OWNERS = new Set(['companion', 'chrome', 'unsupported']);
const MAX_SYNC_SEMESTERS = 200;
const UPDATE_STATUSES = new Set([
  'up_to_date',
  'update_available',
  'ahead',
  'unsupported',
  'timeout',
  'malformed',
  'oversized',
  'error',
]);
const CONTROL_CHAR_RE = /\p{Cc}/gu;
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

function parseJsonObject(bytes) {
  let data;
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
  return data !== null && typeof data === 'object' && !Array.isArray(data) ? data : null;
}

function parseAnalytics(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  if (!hasOwn(value, 'configured') || !hasOwn(value, 'enabled')) return null;
  if (typeof value.configured !== 'boolean' || typeof value.enabled !== 'boolean') return null;
  return { configured: value.configured, enabled: value.enabled };
}

function parseSyncSchedule(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  if (!hasOwn(value, 'owner') || !SYNC_OWNERS.has(value.owner)) return null;
  if (!hasOwn(value, 'handedOver') || typeof value.handedOver !== 'boolean') return null;
  if (!hasOwn(value, 'unsupported') || typeof value.unsupported !== 'boolean') return null;
  const consistent =
    (value.owner === 'companion' && value.handedOver && !value.unsupported) ||
    (value.owner === 'chrome' && !value.handedOver && !value.unsupported) ||
    (value.owner === 'unsupported' && !value.handedOver && value.unsupported);
  if (!consistent) return null;
  const semesterId =
    value.semesterId === null || (typeof value.semesterId === 'string' && SEMESTER_ID_RE.test(value.semesterId))
      ? value.semesterId
      : undefined;
  if (semesterId === undefined) return null;
  const enabledAt =
    value.enabledAt === null || (typeof value.enabledAt === 'number' && Number.isFinite(value.enabledAt) && value.enabledAt > 0)
      ? value.enabledAt
      : null;
  const lastAttemptAt =
    value.lastAttemptAt === null || (typeof value.lastAttemptAt === 'number' && Number.isFinite(value.lastAttemptAt))
      ? value.lastAttemptAt
      : null;
  const semesters = [];
  if (Array.isArray(value.semesters)) {
    const seen = new Set();
    for (const entry of value.semesters) {
      if (semesters.length >= MAX_SYNC_SEMESTERS) break;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      if (typeof entry.semesterId !== 'string' || !SEMESTER_ID_RE.test(entry.semesterId) || seen.has(entry.semesterId)) continue;
      const title = cleanMessage(entry.title).slice(0, 200);
      if (!title) continue;
      seen.add(entry.semesterId);
      semesters.push({ semesterId: entry.semesterId, title });
    }
  }
  return {
    owner: value.owner,
    handedOver: value.handedOver,
    semesterId,
    enabledAt,
    lastAttemptAt,
    unsupported: value.unsupported,
    semesters,
  };
}

function cleanMessage(value) {
  if (typeof value !== 'string') return '';
  return value.replace(CONTROL_CHAR_RE, ' ').trim().slice(0, 300);
}

function parseStatus(bytes, requested) {
  const data = parseJsonObject(bytes);
  if (!data) {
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

export async function readControls(port, token, fetcher = globalThis.fetch, provider = 'nyu') {
  const raw = await rawManagementRequest(port, token, fetcher, {
    method: 'GET',
    path: `/manage/api/status?library=${provider}`,
    timeoutMs: 2500,
    validProvider: provider === 'demo' || provider === 'nyu',
  });
  if (raw.error) return raw;
  const data = parseJsonObject(raw.bytes);
  if (!data) return { error: 'invalid' };
  const analytics = hasOwn(data, 'analytics') ? parseAnalytics(data.analytics) : null;
  const allowTemporaryExports =
    hasOwn(data, 'allowTemporaryExports') && typeof data.allowTemporaryExports === 'boolean'
      ? data.allowTemporaryExports
      : null;
  const syncSchedule = hasOwn(data, 'syncSchedule') ? parseSyncSchedule(data.syncSchedule) : null;
  return { analytics, allowTemporaryExports, syncSchedule };
}

export async function changeSyncSchedule(port, token, semesterId, fetcher = globalThis.fetch) {
  if (semesterId !== null && (typeof semesterId !== 'string' || !SEMESTER_ID_RE.test(semesterId))) return null;
  const raw = await rawManagementRequest(port, token, fetcher, {
    method: 'POST',
    path: '/manage/api/sync-schedule',
    body: { semesterId },
    timeoutMs: 4200,
  });
  if (raw.error) return null;
  const data = parseJsonObject(raw.bytes);
  const syncSchedule = data && hasOwn(data, 'syncSchedule') ? parseSyncSchedule(data.syncSchedule) : null;
  return syncSchedule &&
    syncSchedule.owner === 'companion' &&
    syncSchedule.handedOver === true &&
    syncSchedule.unsupported === false &&
    syncSchedule.semesterId === semesterId
    ? syncSchedule
    : null;
}

export async function changeAnalytics(port, token, enabled, fetcher = globalThis.fetch) {
  if (typeof enabled !== 'boolean') return null;
  const raw = await rawManagementRequest(port, token, fetcher, {
    method: 'POST',
    path: '/manage/api/analytics',
    body: { enabled },
    timeoutMs: 4200,
  });
  if (raw.error) return null;
  const data = parseJsonObject(raw.bytes);
  const analytics = data && hasOwn(data, 'analytics') ? parseAnalytics(data.analytics) : null;
  return analytics && analytics.enabled === enabled ? analytics : null;
}

export async function changeExports(port, token, enabled, fetcher = globalThis.fetch) {
  if (typeof enabled !== 'boolean') return null;
  const raw = await rawManagementRequest(port, token, fetcher, {
    method: 'POST',
    path: '/manage/api/exports',
    body: { allowTemporaryExports: enabled },
    timeoutMs: 4200,
  });
  if (raw.error) return null;
  const data = parseJsonObject(raw.bytes);
  if (!data || !hasOwn(data, 'allowTemporaryExports') || data.allowTemporaryExports !== enabled) {
    return null;
  }
  return enabled;
}

export async function requestUpdateCheck(port, token, fetcher = globalThis.fetch) {
  const raw = await rawManagementRequest(port, token, fetcher, {
    method: 'POST',
    path: '/manage/api/check-update',
    timeoutMs: 9000,
  });
  if (raw.error) return null;
  const data = parseJsonObject(raw.bytes);
  if (!data || !UPDATE_STATUSES.has(data.status) || typeof data.updateAvailable !== 'boolean') {
    return null;
  }
  const currentVersion =
    data.currentVersion === null || (typeof data.currentVersion === 'string' && UPDATE_VERSION_RE.test(data.currentVersion))
      ? data.currentVersion
      : null;
  const latestVersion =
    data.latestVersion === null || (typeof data.latestVersion === 'string' && UPDATE_VERSION_RE.test(data.latestVersion))
      ? data.latestVersion
      : null;
  if (data.updateAvailable && (data.status !== 'update_available' || latestVersion === null)) {
    return null;
  }
  if (!data.updateAvailable && data.status === 'update_available') {
    return null;
  }
  return {
    status: data.status,
    currentVersion,
    latestVersion,
    updateAvailable: data.updateAvailable,
    message: cleanMessage(data.message),
  };
}

async function managementRequest(port, token, fetcher, provider, enabled) {
  const writing = enabled !== undefined;
  const raw = await rawManagementRequest(port, token, fetcher, {
    method: writing ? 'POST' : 'GET',
    path: writing ? '/manage/api/retrieval' : `/manage/api/status?library=${provider}`,
    body: writing ? { enabled } : undefined,
    timeoutMs: writing ? 4200 : 2500,
    validProvider: provider === 'demo' || provider === 'nyu',
  });
  return raw.error ? raw : parseStatus(raw.bytes, enabled);
}

async function rawManagementRequest(
  port,
  token,
  fetcher,
  { method, path, body, timeoutMs, validProvider = true },
) {
  if (!validProvider) return { error: 'invalid' };
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 47653) {
    return { error: 'invalid' };
  }
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) return { error: 'invalid' };

  const origin = `http://127.0.0.1:${port}`;
  const hasBody = body !== undefined;
  const headers = { Origin: origin, Authorization: `Bearer ${token}` };
  if (hasBody) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetcher(origin + path, {
      method,
      ...(hasBody ? { body: JSON.stringify(body) } : {}),
      redirect: 'error',
      credentials: 'omit',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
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
    return await readBoundedBody(response);
  } catch {
    return { error: 'unavailable' };
  }
}
