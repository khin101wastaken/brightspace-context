/**
 * Standalone, zero-IO milestone checkpoint builder with strict field whitelisting,
 * secret/PII redaction, and UTF-8 serialized size enforcement.
 * @module orchestration/bootstrap-2
 */

/**
 * Strictly allowed top-level checkpoint fields in canonical serialization order.
 * @type {readonly string[]}
 */
export const ALLOWED_FIELDS = Object.freeze([
  'id',
  'milestone',
  'status',
  'timestamp',
  'summary',
  'tags',
]);

/**
 * Allowed lifecycle status values for a milestone checkpoint.
 * @type {readonly string[]}
 */
export const ALLOWED_STATUSES = Object.freeze([
  'pending',
  'in_progress',
  'completed',
  'blocked',
]);

/**
 * Default maximum serialized checkpoint size in UTF-8 bytes.
 * @type {number}
 */
export const DEFAULT_MAX_BYTES = 2048;

const ALLOWED_FIELD_SET = new Set(ALLOWED_FIELDS);
const ALLOWED_STATUS_SET = new Set(ALLOWED_STATUSES);
const REQUIRED_FIELDS = Object.freeze(['id', 'milestone', 'status', 'timestamp']);
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const ISO_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|([+-])(\d{2}):(\d{2}))$/;

/** @type {ReadonlyArray<[RegExp, string]>} */
const REDACTION_PATTERNS = Object.freeze([
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]'],
  [
    /\b(password|passwd|secret|token|api[_-]?key)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
    '$1=[REDACTED]',
  ],
  [/\b(?:sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{10,}|AKIA[0-9A-Z]{16})\b/g, '[REDACTED]'],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED_EMAIL]'],
]);

function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertNonEmptyString(value, fieldName) {
  if (typeof value !== 'string') {
    throw new TypeError(`${fieldName} must be a string`);
  }
  if (CONTROL_CHAR_RE.test(value)) {
    throw new TypeError(`${fieldName} must not contain control characters`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new TypeError(`${fieldName} must be a non-empty string`);
  }
  return trimmed;
}

function isValidIsoTimestamp(value) {
  const match = ISO_TIMESTAMP_RE.exec(value);
  if (match === null) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  if (hour > 23 || minute > 59 || second > 59) {
    return false;
  }
  const calendarDate = new Date(0);
  calendarDate.setUTCFullYear(year, month - 1, day);
  if (
    calendarDate.getUTCFullYear() !== year ||
    calendarDate.getUTCMonth() !== month - 1 ||
    calendarDate.getUTCDate() !== day
  ) {
    return false;
  }
  if (match[7] !== 'Z') {
    const offsetHour = Number(match[9]);
    const offsetMinute = Number(match[10]);
    if (offsetHour > 23 || offsetMinute > 59) {
      return false;
    }
  }
  return true;
}

function resolveMaxBytes(options) {
  if (options === undefined) {
    return DEFAULT_MAX_BYTES;
  }
  if (!isPlainObject(options)) {
    throw new TypeError('options must be a plain object');
  }
  if (Object.getOwnPropertySymbols(options).length > 0) {
    throw new TypeError('Symbol options are not allowed');
  }
  for (const key of Object.keys(options)) {
    if (key !== 'maxBytes') {
      throw new TypeError(`Disallowed option: ${key}`);
    }
  }
  if (!Object.prototype.hasOwnProperty.call(options, 'maxBytes')) {
    return DEFAULT_MAX_BYTES;
  }
  const { maxBytes } = options;
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new RangeError('maxBytes must be a positive safe integer');
  }
  return maxBytes;
}

/**
 * Redacts bearer tokens, key-value secrets, known token prefixes, and email
 * addresses from a string value.
 *
 * @param {string} value - Input text to redact.
 * @returns {string} Redacted text.
 * @throws {TypeError} If `value` is not a string.
 */
export function redactText(value) {
  if (typeof value !== 'string') {
    throw new TypeError('value must be a string');
  }
  let redacted = value;
  for (const [pattern, replacement] of REDACTION_PATTERNS) {
    redacted = redacted.replace(pattern, replacement);
  }
  return redacted;
}

/**
 * Validates, redacts, freezes, and size-checks a milestone checkpoint object
 * against the strict field whitelist.
 *
 * @param {object} input - Plain object containing checkpoint fields.
 * @param {{ maxBytes?: number }} [options] - Optional configuration.
 * @returns {Readonly<{
 *   id: string,
 *   milestone: string,
 *   status: 'pending' | 'in_progress' | 'completed' | 'blocked',
 *   timestamp: string,
 *   summary?: string,
 *   tags?: readonly string[],
 * }>} Frozen redacted milestone checkpoint.
 * @throws {TypeError} On invalid types, missing required fields, or disallowed keys.
 * @throws {RangeError} When `maxBytes` is invalid or the serialized checkpoint exceeds `maxBytes`.
 */
export function createCheckpoint(input, options) {
  const maxBytes = resolveMaxBytes(options);

  if (!isPlainObject(input)) {
    throw new TypeError('input must be a plain object');
  }
  if (Object.getOwnPropertySymbols(input).length > 0) {
    throw new TypeError('Symbol fields are not allowed');
  }

  for (const key of Object.keys(input)) {
    if (!ALLOWED_FIELD_SET.has(key)) {
      throw new TypeError(`Disallowed checkpoint field: ${key}`);
    }
  }
  for (const key of REQUIRED_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) {
      throw new TypeError(`Missing required checkpoint field: ${key}`);
    }
  }

  const status = assertNonEmptyString(input.status, 'status');
  if (!ALLOWED_STATUS_SET.has(status)) {
    throw new TypeError(`Invalid status: ${status}`);
  }

  const timestamp = assertNonEmptyString(input.timestamp, 'timestamp');
  if (!isValidIsoTimestamp(timestamp)) {
    throw new TypeError('timestamp must be a valid ISO-8601 date-time string');
  }

  const checkpoint = {
    id: redactText(assertNonEmptyString(input.id, 'id')),
    milestone: redactText(assertNonEmptyString(input.milestone, 'milestone')),
    status,
    timestamp,
  };

  if (Object.prototype.hasOwnProperty.call(input, 'summary')) {
    if (typeof input.summary !== 'string') {
      throw new TypeError('summary must be a string');
    }
    if (CONTROL_CHAR_RE.test(input.summary)) {
      throw new TypeError('summary must not contain control characters');
    }
    checkpoint.summary = redactText(input.summary.trim());
  }

  if (Object.prototype.hasOwnProperty.call(input, 'tags')) {
    if (!Array.isArray(input.tags)) {
      throw new TypeError('tags must be an array of strings');
    }
    const tags = [];
    for (let i = 0; i < input.tags.length; i += 1) {
      tags.push(redactText(assertNonEmptyString(input.tags[i], `tags[${i}]`)));
    }
    checkpoint.tags = Object.freeze(tags);
  }

  const byteLength = Buffer.byteLength(JSON.stringify(checkpoint), 'utf8');
  if (byteLength > maxBytes) {
    throw new RangeError(`Checkpoint exceeds maxBytes (${byteLength} > ${maxBytes})`);
  }

  return Object.freeze(checkpoint);
}

/**
 * Creates a validated, redacted milestone checkpoint and returns its canonical
 * JSON representation.
 *
 * @param {object} input - Plain object containing checkpoint fields.
 * @param {{ maxBytes?: number }} [options] - Optional configuration.
 * @returns {string} Serialized JSON string within `maxBytes`.
 * @throws {TypeError} On invalid types, missing required fields, or disallowed keys.
 * @throws {RangeError} When `maxBytes` is invalid or the serialized checkpoint exceeds `maxBytes`.
 */
export function serializeCheckpoint(input, options) {
  return JSON.stringify(createCheckpoint(input, options));
}
