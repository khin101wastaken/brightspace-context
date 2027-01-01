import { URL } from 'node:url';

const ISO_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|([+-])(\d{2}):(\d{2}))$/;
const CONTROL_OR_SPACE_RE = /[\s\x00-\x1f\x7f]/;
const DISALLOWED_ORIGIN_CHARS_RE = /[/?#\\]/;

/**
 * @typedef {string | number | Date} Timestamp
 */

/**
 * @typedef {object} ValidationError
 * @property {string} code - Machine-readable failure code.
 * @property {string} message - Human-readable failure description.
 */

/**
 * @typedef {object} RevocationInfo
 * @property {boolean} checked - Whether revocation status was checked.
 * @property {boolean} revoked - Whether the deployment is marked revoked.
 * @property {string[] | Set<string>} revokedIds - Known revoked deployment identifiers.
 * @property {Timestamp} [checkedAt] - Optional timestamp when revocation was checked.
 */

/**
 * @typedef {object} ApprovalInfo
 * @property {boolean} approved - Whether approval was granted.
 * @property {string} approverType - Actor category; must be `'human'`.
 * @property {string} approverId - Unique identifier of the approver.
 * @property {string} subjectId - Deployment identifier bound to the approval.
 * @property {Timestamp} approvedAt - Timestamp when approval was granted.
 * @property {Timestamp} [expiresAt] - Optional approval expiration timestamp.
 */

/**
 * @typedef {object} DeploymentReadinessInput
 * @property {string} deploymentId - Unique deployment identifier.
 * @property {string} targetUrl - Target HTTPS deployment URL.
 * @property {string[] | Set<string>} pinnedOrigins - Allowed bare HTTPS origins.
 * @property {Timestamp} expiresAt - Deployment expiration timestamp.
 * @property {Timestamp} now - Explicit evaluation timestamp for determinism.
 * @property {RevocationInfo} revocation - Revocation attestation and list.
 * @property {ApprovalInfo} approval - Human approval attestation.
 * @property {string} [requestedBy] - Optional requester identifier to block self-approval.
 */

/**
 * @param {string} code
 * @param {string} message
 * @returns {ValidationError}
 */
function makeError(code, message) {
  return { code, message };
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
function isNonEmptyTrimmedString(value) {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

/**
 * @param {unknown} value
 * @returns {unknown[] | null}
 */
function toCollectionArray(value) {
  if (Array.isArray(value)) return value;
  if (value instanceof Set) return Array.from(value);
  return null;
}

/**
 * @param {unknown} value
 * @returns {URL | null}
 */
function parseStrictUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || CONTROL_OR_SPACE_RE.test(value)) {
    return null;
  }
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/**
 * Parses a timestamp deterministically without falling back to the system clock
 * or local timezone. String values must be valid ISO 8601 timestamps with an
 * explicit `Z` or numeric UTC offset.
 *
 * @param {unknown} value
 * @returns {number | null} Epoch milliseconds, or `null` if invalid.
 */
function parseTimestamp(value) {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) && Number.isFinite(new Date(value).getTime()) ? value : null;
  }
  if (typeof value !== 'string') {
    return null;
  }

  const match = ISO_TIMESTAMP_RE.exec(value);
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);

  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }

  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    return null;
  }

  if (match[7] !== undefined) {
    const tzHour = Number(match[8]);
    const tzMinute = Number(match[9]);
    if (tzHour > 23 || tzMinute > 59) {
      return null;
    }
  }

  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Validates that `targetUrl` is a credential-free HTTPS URL whose normalized
 * origin exactly matches one of the bare HTTPS entries in `pinnedOrigins`.
 *
 * @param {string} targetUrl - Candidate deployment URL.
 * @param {string[] | Set<string>} pinnedOrigins - Non-empty collection of bare HTTPS origins.
 * @returns {{ valid: boolean, origin: string | null, errors: ValidationError[] }}
 */
export function validateHttpsOriginPin(targetUrl, pinnedOrigins) {
  /** @type {ValidationError[]} */
  const errors = [];
  let targetOrigin = null;

  const target = parseStrictUrl(targetUrl);
  if (!target) {
    errors.push(makeError('INVALID_TARGET_URL', 'targetUrl must be a valid URL without whitespace or control characters.'));
  } else {
    if (target.protocol !== 'https:') {
      errors.push(makeError('INSECURE_PROTOCOL', 'targetUrl must use the https: protocol.'));
    }
    if (target.username || target.password) {
      errors.push(makeError('URL_CREDENTIALS_NOT_ALLOWED', 'targetUrl must not contain embedded credentials.'));
    }
    if (errors.length === 0) {
      targetOrigin = target.origin;
    }
  }

  const rawPins = toCollectionArray(pinnedOrigins);
  const normalizedPins = new Set();

  if (!rawPins || rawPins.length === 0) {
    errors.push(makeError('INVALID_PINNED_ORIGINS', 'pinnedOrigins must be a non-empty array or Set of HTTPS origins.'));
  } else {
    for (const entry of rawPins) {
      const parsedPin = parseStrictUrl(entry);
      const separatorIndex = typeof entry === 'string' ? entry.indexOf('://') : -1;
      const authority = separatorIndex === -1 ? '' : entry.slice(separatorIndex + 3);

      if (
        !parsedPin ||
        parsedPin.protocol !== 'https:' ||
        parsedPin.username ||
        parsedPin.password ||
        separatorIndex === -1 ||
        authority.length === 0 ||
        DISALLOWED_ORIGIN_CHARS_RE.test(authority)
      ) {
        errors.push(
          makeError(
            'INVALID_PINNED_ORIGINS',
            'Each pinned origin must be a bare credential-free https:// origin without path, query, or fragment.',
          ),
        );
        break;
      }
      normalizedPins.add(parsedPin.origin);
    }
  }

  if (targetOrigin !== null && normalizedPins.size > 0 && !normalizedPins.has(targetOrigin)) {
    errors.push(makeError('ORIGIN_NOT_PINNED', `Origin ${targetOrigin} is not in pinnedOrigins.`));
  }

  return { valid: errors.length === 0, origin: errors.length === 0 ? targetOrigin : null, errors };
}

/**
 * Validates that `expiresAt` is strictly later than the explicit `now`
 * evaluation timestamp.
 *
 * @param {Timestamp} expiresAt - Expiration timestamp.
 * @param {Timestamp} now - Explicit evaluation timestamp.
 * @returns {{ valid: boolean, expiresAtMs: number | null, errors: ValidationError[] }}
 */
export function validateExpiry(expiresAt, now) {
  /** @type {ValidationError[]} */
  const errors = [];
  const nowMs = parseTimestamp(now);
  const expiresAtMs = parseTimestamp(expiresAt);

  if (nowMs === null) {
    errors.push(makeError('INVALID_TIMESTAMP', 'now must be a valid ISO 8601 timestamp with timezone, finite epoch ms, or Date.'));
  }
  if (expiresAtMs === null) {
    errors.push(
      makeError('INVALID_TIMESTAMP', 'expiresAt must be a valid ISO 8601 timestamp with timezone, finite epoch ms, or Date.'),
    );
  }
  if (nowMs !== null && expiresAtMs !== null && expiresAtMs <= nowMs) {
    errors.push(makeError('DEPLOYMENT_EXPIRED', 'expiresAt must be strictly later than now.'));
  }

  return { valid: errors.length === 0, expiresAtMs, errors };
}

/**
 * Validates fail-closed revocation status for `deploymentId`.
 *
 * @param {string} deploymentId - Unique deployment identifier.
 * @param {RevocationInfo} revocation - Revocation attestation and revoked ID list.
 * @param {Timestamp} now - Explicit evaluation timestamp.
 * @returns {{ valid: boolean, errors: ValidationError[] }}
 */
export function validateRevocation(deploymentId, revocation, now) {
  /** @type {ValidationError[]} */
  const errors = [];
  const validId = isNonEmptyTrimmedString(deploymentId);
  const nowMs = parseTimestamp(now);

  if (!validId) {
    errors.push(makeError('INVALID_DEPLOYMENT_ID', 'deploymentId must be a non-empty trimmed string.'));
  }
  if (nowMs === null) {
    errors.push(makeError('INVALID_TIMESTAMP', 'now must be a valid ISO 8601 timestamp with timezone, finite epoch ms, or Date.'));
  }
  if (!isPlainObject(revocation)) {
    errors.push(makeError('INVALID_REVOCATION', 'revocation must be a plain object.'));
    return { valid: false, errors };
  }

  if (revocation.checked !== true) {
    errors.push(makeError('REVOCATION_NOT_CHECKED', 'revocation.checked must be true.'));
  }

  let markedRevoked = false;
  if (revocation.revoked === true) {
    markedRevoked = true;
    errors.push(makeError('DEPLOYMENT_REVOKED', 'Deployment is marked as revoked.'));
  } else if (revocation.revoked !== false) {
    errors.push(makeError('REVOCATION_STATUS_INVALID', 'revocation.revoked must be a boolean false.'));
  }

  const revokedIds = toCollectionArray(revocation.revokedIds);
  if (!revokedIds) {
    errors.push(makeError('INVALID_REVOCATION', 'revocation.revokedIds must be an array or Set of strings.'));
  } else if (!revokedIds.every(isNonEmptyTrimmedString)) {
    errors.push(makeError('INVALID_REVOCATION', 'revocation.revokedIds entries must be non-empty trimmed strings.'));
  } else if (validId && !markedRevoked && revokedIds.includes(deploymentId)) {
    errors.push(makeError('DEPLOYMENT_REVOKED', `Deployment ${deploymentId} appears in revokedIds.`));
  }

  if (revocation.checkedAt !== undefined) {
    const checkedAtMs = parseTimestamp(revocation.checkedAt);
    if (checkedAtMs === null) {
      errors.push(
        makeError(
          'INVALID_TIMESTAMP',
          'revocation.checkedAt must be a valid ISO 8601 timestamp with timezone, finite epoch ms, or Date.',
        ),
      );
    } else if (nowMs !== null && checkedAtMs > nowMs) {
      errors.push(makeError('INVALID_REVOCATION', 'revocation.checkedAt must not be in the future.'));
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Validates that a human approver explicitly approved `deploymentId` at or
 * before `now`, optionally enforcing no self-approval and approval expiry.
 *
 * @param {ApprovalInfo} approval - Human approval attestation.
 * @param {string} deploymentId - Unique deployment identifier.
 * @param {Timestamp} now - Explicit evaluation timestamp.
 * @param {string} [requestedBy] - Optional requester identifier.
 * @returns {{ valid: boolean, errors: ValidationError[] }}
 */
export function validateHumanApproval(approval, deploymentId, now, requestedBy) {
  /** @type {ValidationError[]} */
  const errors = [];
  const validId = isNonEmptyTrimmedString(deploymentId);
  const nowMs = parseTimestamp(now);

  if (!validId) {
    errors.push(makeError('INVALID_DEPLOYMENT_ID', 'deploymentId must be a non-empty trimmed string.'));
  }
  if (nowMs === null) {
    errors.push(makeError('INVALID_TIMESTAMP', 'now must be a valid ISO 8601 timestamp with timezone, finite epoch ms, or Date.'));
  }
  if (requestedBy !== undefined && !isNonEmptyTrimmedString(requestedBy)) {
    errors.push(makeError('INVALID_REQUESTER_ID', 'requestedBy must be a non-empty trimmed string when provided.'));
  }
  if (!isPlainObject(approval)) {
    errors.push(makeError('INVALID_APPROVAL', 'approval must be a plain object.'));
    return { valid: false, errors };
  }

  if (approval.approved !== true) {
    errors.push(makeError('APPROVAL_NOT_GRANTED', 'approval.approved must be true.'));
  }
  if (approval.approverType !== 'human') {
    errors.push(makeError('HUMAN_APPROVAL_REQUIRED', 'approval.approverType must be "human".'));
  }
  if (!isNonEmptyTrimmedString(approval.approverId)) {
    errors.push(makeError('INVALID_APPROVAL', 'approval.approverId must be a non-empty trimmed string.'));
  } else if (isNonEmptyTrimmedString(requestedBy) && approval.approverId === requestedBy) {
    errors.push(makeError('SELF_APPROVAL_NOT_ALLOWED', 'approval.approverId must differ from requestedBy.'));
  }
  if (validId && approval.subjectId !== deploymentId) {
    errors.push(makeError('APPROVAL_SUBJECT_MISMATCH', 'approval.subjectId must match deploymentId.'));
  }

  const approvedAtMs = parseTimestamp(approval.approvedAt);
  if (approvedAtMs === null) {
    errors.push(
      makeError(
        'INVALID_TIMESTAMP',
        'approval.approvedAt must be a valid ISO 8601 timestamp with timezone, finite epoch ms, or Date.',
      ),
    );
  } else if (nowMs !== null && approvedAtMs > nowMs) {
    errors.push(makeError('INVALID_APPROVAL', 'approval.approvedAt must not be in the future.'));
  }

  if (approval.expiresAt !== undefined) {
    const expiryResult = validateExpiry(approval.expiresAt, now);
    for (const err of expiryResult.errors) {
      if (err.code === 'DEPLOYMENT_EXPIRED') {
        errors.push(makeError('APPROVAL_EXPIRED', 'approval.expiresAt must be strictly later than now.'));
      } else if (!(err.code === 'INVALID_TIMESTAMP' && err.message.startsWith('now '))) {
        errors.push(makeError(err.code, err.message.replace(/^expiresAt /, 'approval.expiresAt ')));
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Validates deployment readiness across HTTPS origin pinning, expiry,
 * revocation status, and human approval. Collects all validation errors
 * instead of stopping at the first failure.
 *
 * @param {DeploymentReadinessInput} input - Deployment readiness payload.
 * @returns {{ ready: boolean, origin: string | null, errors: ValidationError[] }}
 */
export function validateDeploymentReadiness(input) {
  if (!isPlainObject(input)) {
    return {
      ready: false,
      origin: null,
      errors: [makeError('INVALID_INPUT', 'Deployment readiness input must be a plain object.')],
    };
  }

  const originResult = validateHttpsOriginPin(input.targetUrl, input.pinnedOrigins);
  const expiryResult = validateExpiry(input.expiresAt, input.now);
  const revocationResult = validateRevocation(input.deploymentId, input.revocation, input.now);
  const approvalResult = validateHumanApproval(
    input.approval,
    input.deploymentId,
    input.now,
    input.requestedBy,
  );

  /** @type {ValidationError[]} */
  const errors = [...originResult.errors, ...expiryResult.errors];
  const seen = new Set(errors.map((err) => `${err.code}:${err.message}`));

  for (const err of [...revocationResult.errors, ...approvalResult.errors]) {
    const key = `${err.code}:${err.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      errors.push(err);
    }
  }

  return {
    ready: errors.length === 0,
    origin: errors.length === 0 ? originResult.origin : null,
    errors,
  };
}
