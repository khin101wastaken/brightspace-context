export const LEGACY_COMPANION_PORT = 47653;
export const LEGACY_MUTEX_PREFIX = 'Local\\BrightspaceContext.';
export const LEGACY_EXIT_ITEM = 'Exit companion';

const CONTROL_CHAR_RE = /\p{Cc}/u;
const hasOwn = Object.prototype.hasOwnProperty;

const MESSAGES = Object.freeze({
  none: '',
  tray:
    'Brightspace Context is already running in the Windows notification area. Right-click its tray icon (check hidden icons) and choose Exit companion, then try again.',
  tray_and_listener:
    'Brightspace Context and its local companion are already running. Right-click the tray icon in the Windows notification area (check hidden icons) and choose Exit companion, then try again.',
  listener:
    'Port 47653 is already in use by another Brightspace Context companion or local app. Close the process using port 47653, then try again.',
  check_failed:
    'Could not verify whether the previous Brightspace Context tray or companion is running. Close any running Brightspace Context tray icon (choose Exit companion), then try again.',
});

function result(state, reason, blocked) {
  return Object.freeze({ state, reason, blocked, message: MESSAGES[reason] });
}

export function legacyMutexName(username) {
  if (
    typeof username !== 'string' ||
    username.length === 0 ||
    username.length > 256 ||
    username.trim().length === 0 ||
    username.includes('\\') ||
    username.includes('/') ||
    CONTROL_CHAR_RE.test(username) ||
    !username.isWellFormed()
  ) {
    throw new TypeError('Invalid account name');
  }
  return LEGACY_MUTEX_PREFIX + username;
}

export function classifyLegacyState(input) {
  let mutex;
  let listener;
  try {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      return result('unavailable', 'check_failed', true);
    }
    if (!hasOwn.call(input, 'mutex') || !hasOwn.call(input, 'listener')) {
      return result('unavailable', 'check_failed', true);
    }
    mutex = input.mutex;
    listener = input.listener;
  } catch {
    return result('unavailable', 'check_failed', true);
  }
  if (mutex === 'clear' && listener === 'clear') {
    return result('clear', 'none', false);
  }
  if (mutex === 'occupied' && listener === 'clear') {
    return result('occupied', 'tray', true);
  }
  if (mutex === 'occupied' && listener === 'occupied') {
    return result('occupied', 'tray_and_listener', true);
  }
  if (mutex === 'clear' && listener === 'occupied') {
    return result('occupied', 'listener', true);
  }
  return result('unavailable', 'check_failed', true);
}

export function legacyCollisionMessage(value) {
  try {
    if (
      typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value) &&
      hasOwn.call(value, 'reason') &&
      hasOwn.call(MESSAGES, value.reason)
    ) {
      return MESSAGES[value.reason];
    }
  } catch {
    // Fall back to the generic failure message without leaking details.
  }
  return MESSAGES.check_failed;
}

export async function inspectLegacy(probeFn) {
  if (typeof probeFn !== 'function') {
    return result('unavailable', 'check_failed', true);
  }
  try {
    return classifyLegacyState(await probeFn());
  } catch {
    return result('unavailable', 'check_failed', true);
  }
}
