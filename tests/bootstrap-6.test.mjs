import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  validateDeploymentReadiness,
  validateExpiry,
  validateHttpsOriginPin,
  validateHumanApproval,
  validateRevocation,
} from '../orchestration/bootstrap-6.mjs';

const NOW = '2026-06-01T12:00:00Z';

function makeValidInput(overrides = {}) {
  return {
    deploymentId: 'deploy-2026-06-01',
    targetUrl: 'https://deploy.example.com:443/v1/releases?channel=prod',
    pinnedOrigins: ['https://deploy.example.com'],
    expiresAt: '2026-06-01T13:00:00Z',
    now: NOW,
    requestedBy: 'alice',
    revocation: {
      checked: true,
      revoked: false,
      revokedIds: ['deploy-old-1'],
      checkedAt: '2026-06-01T11:55:00Z',
    },
    approval: {
      approved: true,
      approverType: 'human',
      approverId: 'bob',
      subjectId: 'deploy-2026-06-01',
      approvedAt: '2026-06-01T11:58:00Z',
      expiresAt: '2026-06-01T12:30:00Z',
    },
    ...overrides,
  };
}

function codes(result) {
  return result.errors.map((err) => err.code);
}

describe('validateHttpsOriginPin', () => {
  it('accepts matching HTTPS origin with default port and Set pins', () => {
    const result = validateHttpsOriginPin(
      'https://deploy.example.com:443/v1/deploy',
      new Set(['https://deploy.example.com']),
    );
    assert.deepEqual(result, {
      valid: true,
      origin: 'https://deploy.example.com',
      errors: [],
    });
  });

  it('rejects insecure protocol, embedded credentials, and unpinned origins', () => {
    assert.ok(codes(validateHttpsOriginPin('http://deploy.example.com', ['https://deploy.example.com'])).includes('INSECURE_PROTOCOL'));
    assert.ok(codes(validateHttpsOriginPin('https://user:pass@deploy.example.com', ['https://deploy.example.com'])).includes('URL_CREDENTIALS_NOT_ALLOWED'));
    assert.ok(codes(validateHttpsOriginPin('https://deploy.example.com:8443', ['https://deploy.example.com'])).includes('ORIGIN_NOT_PINNED'));
    assert.ok(codes(validateHttpsOriginPin('https://deploy.example.com.evil.test', ['https://deploy.example.com'])).includes('ORIGIN_NOT_PINNED'));
  });

  it('rejects empty or non-bare pinned origins', () => {
    assert.ok(codes(validateHttpsOriginPin('https://deploy.example.com', [])).includes('INVALID_PINNED_ORIGINS'));
    assert.ok(codes(validateHttpsOriginPin('https://deploy.example.com', ['https://deploy.example.com/path'])).includes('INVALID_PINNED_ORIGINS'));
    assert.ok(codes(validateHttpsOriginPin('https://deploy.example.com', ['https://deploy.example.com/'])).includes('INVALID_PINNED_ORIGINS'));
    assert.ok(codes(validateHttpsOriginPin('https://deploy.example.com', ['http://deploy.example.com'])).includes('INVALID_PINNED_ORIGINS'));
  });
});

describe('validateExpiry', () => {
  it('accepts future timestamps as ISO string, epoch ms, or Date', () => {
    const nowMs = Date.parse(NOW);
    assert.equal(validateExpiry('2026-06-01T12:00:01Z', NOW).valid, true);
    assert.equal(validateExpiry(nowMs + 1000, nowMs).valid, true);
    assert.equal(validateExpiry(new Date(nowMs + 1000), new Date(nowMs)).valid, true);
  });

  it('rejects expired, boundary-equal, timezone-less, and rollover dates', () => {
    assert.ok(codes(validateExpiry(NOW, NOW)).includes('DEPLOYMENT_EXPIRED'));
    assert.ok(codes(validateExpiry('2026-06-01T11:59:59Z', NOW)).includes('DEPLOYMENT_EXPIRED'));
    assert.ok(codes(validateExpiry('2026-06-01T13:00:00', NOW)).includes('INVALID_TIMESTAMP'));
    assert.ok(codes(validateExpiry('2026-02-30T00:00:00Z', NOW)).includes('INVALID_TIMESTAMP'));
  });
});

describe('validateRevocation', () => {
  it('accepts checked, non-revoked deployment with Set revokedIds', () => {
    const result = validateRevocation(
      'deploy-2026-06-01',
      { checked: true, revoked: false, revokedIds: new Set(['deploy-old']) },
      NOW,
    );
    assert.equal(result.valid, true);
  });

  it('rejects unchecked, revoked, listed, missing, and future-checked revocation states', () => {
    assert.ok(codes(validateRevocation('d-1', { checked: false, revoked: false, revokedIds: [] }, NOW)).includes('REVOCATION_NOT_CHECKED'));
    assert.ok(codes(validateRevocation('d-1', { checked: true, revoked: true, revokedIds: [] }, NOW)).includes('DEPLOYMENT_REVOKED'));
    assert.ok(codes(validateRevocation('d-1', { checked: true, revoked: false, revokedIds: ['d-1'] }, NOW)).includes('DEPLOYMENT_REVOKED'));
    assert.ok(codes(validateRevocation('d-1', { checked: true, revokedIds: [] }, NOW)).includes('REVOCATION_STATUS_INVALID'));
    assert.ok(codes(validateRevocation('d-1', { checked: true, revoked: false }, NOW)).includes('INVALID_REVOCATION'));
    assert.ok(
      codes(
        validateRevocation('d-1', { checked: true, revoked: false, revokedIds: [], checkedAt: '2026-06-01T12:01:00Z' }, NOW),
      ).includes('INVALID_REVOCATION'),
    );
  });
});

describe('validateHumanApproval', () => {
  it('accepts valid human approval for matching deployment', () => {
    const input = makeValidInput();
    assert.equal(validateHumanApproval(input.approval, input.deploymentId, NOW, input.requestedBy).valid, true);
  });

  it('rejects unapproved, non-human, mismatched, self, future, and expired approvals', () => {
    const base = makeValidInput().approval;
    assert.ok(codes(validateHumanApproval({ ...base, approved: false }, 'deploy-2026-06-01', NOW)).includes('APPROVAL_NOT_GRANTED'));
    assert.ok(codes(validateHumanApproval({ ...base, approverType: 'bot' }, 'deploy-2026-06-01', NOW)).includes('HUMAN_APPROVAL_REQUIRED'));
    assert.ok(codes(validateHumanApproval({ ...base, subjectId: 'other' }, 'deploy-2026-06-01', NOW)).includes('APPROVAL_SUBJECT_MISMATCH'));
    assert.ok(codes(validateHumanApproval(base, 'deploy-2026-06-01', NOW, 'bob')).includes('SELF_APPROVAL_NOT_ALLOWED'));
    assert.ok(codes(validateHumanApproval({ ...base, approvedAt: '2026-06-01T12:05:00Z' }, 'deploy-2026-06-01', NOW)).includes('INVALID_APPROVAL'));
    assert.ok(codes(validateHumanApproval({ ...base, expiresAt: NOW }, 'deploy-2026-06-01', NOW)).includes('APPROVAL_EXPIRED'));
  });
});

describe('validateDeploymentReadiness', () => {
  it('returns ready true for a fully compliant deployment', () => {
    const result = validateDeploymentReadiness(makeValidInput());
    assert.deepEqual(result, {
      ready: true,
      origin: 'https://deploy.example.com',
      errors: [],
    });
  });

  it('rejects non-object input and aggregates failures across all checks', () => {
    assert.deepEqual(codes(validateDeploymentReadiness(null)), ['INVALID_INPUT']);

    const result = validateDeploymentReadiness(
      makeValidInput({
        targetUrl: 'http://unpinned.example.com',
        expiresAt: '2026-06-01T11:00:00Z',
        revocation: { checked: false, revoked: false, revokedIds: ['deploy-2026-06-01'] },
        approval: {
          approved: true,
          approverType: 'automation',
          approverId: 'alice',
          subjectId: 'deploy-2026-06-01',
          approvedAt: '2026-06-01T11:58:00Z',
        },
      }),
    );

    assert.equal(result.ready, false);
    assert.equal(result.origin, null);
    const errorCodes = codes(result);
    assert.ok(errorCodes.includes('INSECURE_PROTOCOL'));
    assert.ok(errorCodes.includes('DEPLOYMENT_EXPIRED'));
    assert.ok(errorCodes.includes('REVOCATION_NOT_CHECKED'));
    assert.ok(errorCodes.includes('DEPLOYMENT_REVOKED'));
    assert.ok(errorCodes.includes('HUMAN_APPROVAL_REQUIRED'));
    assert.ok(errorCodes.includes('SELF_APPROVAL_NOT_ALLOWED'));
  });
});
