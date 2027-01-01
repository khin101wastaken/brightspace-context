import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALLOWED_FIELDS,
  ALLOWED_STATUSES,
  DEFAULT_MAX_BYTES,
  createCheckpoint,
  redactText,
  serializeCheckpoint,
} from '../orchestration/bootstrap-2.mjs';

const BASE_TIMESTAMP = '2026-06-15T12:30:00Z';

function makeBase(overrides = {}) {
  return {
    id: 'cp-001',
    milestone: 'phase-1-init',
    status: 'completed',
    timestamp: BASE_TIMESTAMP,
    ...overrides,
  };
}

test('createCheckpoint builds a frozen redacted checkpoint in canonical field order', () => {
  const checkpoint = createCheckpoint({
    tags: ['owner:alice@example.com', 'token=abc123'],
    summary: 'Deployed with api_key: "super-secret" and Authorization: Bearer eyJhbGci.abc.def',
    timestamp: BASE_TIMESTAMP,
    status: 'completed',
    milestone: 'phase-1-init',
    id: 'cp-001',
  });

  assert.equal(Object.isFrozen(checkpoint), true);
  assert.equal(Object.isFrozen(checkpoint.tags), true);
  assert.deepEqual(Object.keys(checkpoint), [...ALLOWED_FIELDS]);
  assert.deepEqual(checkpoint, {
    id: 'cp-001',
    milestone: 'phase-1-init',
    status: 'completed',
    timestamp: BASE_TIMESTAMP,
    summary: 'Deployed with api_key=[REDACTED] and Authorization: Bearer [REDACTED]',
    tags: ['owner:[REDACTED_EMAIL]', 'token=[REDACTED]'],
  });
  assert.equal(ALLOWED_STATUSES.includes(checkpoint.status), true);
  assert.equal(DEFAULT_MAX_BYTES, 2048);
});

test('createCheckpoint and serializeCheckpoint redact secrets in id and milestone', () => {
  const input = makeBase({
    id: 'cp-001 alice@example.com Bearer eyJhbGci.abc.def secret=topsecret',
    milestone: 'launch api_key: "super-secret" bob@example.com Bearer tok123',
  });

  const expected = {
    id: 'cp-001 [REDACTED_EMAIL] Bearer [REDACTED] secret=[REDACTED]',
    milestone: 'launch api_key=[REDACTED] [REDACTED_EMAIL] Bearer [REDACTED]',
    status: 'completed',
    timestamp: BASE_TIMESTAMP,
  };

  assert.deepEqual(createCheckpoint(input), expected);
  assert.deepEqual(JSON.parse(serializeCheckpoint(input)), expected);
});

test('createCheckpoint accepts null-prototype objects and serializeCheckpoint enforces UTF-8 size cap', () => {
  const input = Object.create(null);
  input.id = 'cp-002';
  input.milestone = 'm2';
  input.status = 'in_progress';
  input.timestamp = '2024-02-29T08:00:00.250+05:30';
  input.summary = 'a';

  const serializedAscii = serializeCheckpoint(input);
  const exactBytes = Buffer.byteLength(serializedAscii, 'utf8');
  assert.equal(serializeCheckpoint(input, { maxBytes: exactBytes }), serializedAscii);

  const multibyte = { ...input, summary: 'é' };
  assert.throws(
    () => serializeCheckpoint(multibyte, { maxBytes: exactBytes }),
    RangeError,
  );
  assert.equal(
    Buffer.byteLength(serializeCheckpoint(multibyte, { maxBytes: exactBytes + 1 }), 'utf8'),
    exactBytes + 1,
  );
});

test('redactText redacts token prefixes, secrets, and emails idempotently', () => {
  const once = redactText(
    'password="my pass" api_key: ghp_1234567890ab, key=sk-abcdefgh1234; aws=AKIAIOSFODNN7EXAMPLE; alice@example.com',
  );
  assert.equal(
    once,
    'password=[REDACTED] api_key=[REDACTED], key=[REDACTED]; aws=[REDACTED]; [REDACTED_EMAIL]',
  );
  assert.equal(redactText(once), once);
  assert.throws(() => redactText(42), TypeError);
});

test('createCheckpoint rejects non-plain objects, symbol keys, and disallowed fields', () => {
  assert.throws(() => createCheckpoint(null), TypeError);
  assert.throws(() => createCheckpoint([]), TypeError);
  assert.throws(() => createCheckpoint('invalid'), TypeError);

  const withSymbol = makeBase({ [Symbol('extra')]: 'secret' });
  assert.throws(() => createCheckpoint(withSymbol), TypeError);

  assert.throws(() => createCheckpoint(makeBase({ secret: 'nope' })), TypeError);

  const withProto = JSON.parse(
    '{"id":"cp-1","milestone":"m1","status":"pending","timestamp":"2026-06-15T12:30:00Z","__proto__":{"polluted":true}}',
  );
  assert.throws(() => createCheckpoint(withProto), TypeError);
});

test('createCheckpoint rejects missing or invalid field values and invalid options', () => {
  const { milestone: _ignored, ...missingMilestone } = makeBase();
  assert.throws(() => createCheckpoint(missingMilestone), TypeError);
  assert.throws(() => createCheckpoint(makeBase({ id: '   ' })), TypeError);
  assert.throws(() => createCheckpoint(makeBase({ status: 'unknown' })), TypeError);
  assert.throws(() => createCheckpoint(makeBase({ timestamp: '2026-02-30T00:00:00Z' })), TypeError);
  assert.throws(() => createCheckpoint(makeBase({ timestamp: 'not-a-date' })), TypeError);
  assert.throws(() => createCheckpoint(makeBase({ summary: 'bad\nline' })), TypeError);
  assert.throws(() => createCheckpoint(makeBase({ summary: undefined })), TypeError);
  assert.throws(() => createCheckpoint(makeBase({ tags: 'not-array' })), TypeError);

  const sparseTags = [];
  sparseTags[1] = 'valid';
  assert.throws(() => createCheckpoint(makeBase({ tags: sparseTags })), TypeError);

  assert.throws(() => createCheckpoint(makeBase(), null), TypeError);
  assert.throws(() => createCheckpoint(makeBase(), { extra: true }), TypeError);
  assert.throws(() => createCheckpoint(makeBase(), { maxBytes: 0 }), RangeError);
  assert.throws(() => createCheckpoint(makeBase(), { maxBytes: 1.5 }), RangeError);
});
