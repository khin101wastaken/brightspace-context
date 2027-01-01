import { win32 } from 'node:path';

function plain(value) {
  if (!value || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}

function field(object, name) {
  const descriptor = Object.getOwnPropertyDescriptor(object, name);
  return descriptor?.enumerable ? descriptor.value : undefined;
}

function exact(object, keys) {
  return (
    plain(object) &&
    Reflect.ownKeys(object).length === keys.length &&
    keys.every((key) => field(object, key) !== undefined)
  );
}

const RESERVED_NAME =
  /^(?:con|prn|aux|nul|(?:com|lpt)[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$|clock\$)$/i;
const SHORT_NAME = /^(?=[^.]{1,8}(?:\.|$))[^.\s]*~\d+(?:\.[^.\s]{1,3})?$/;

function validSegment(segment) {
  if (
    !segment ||
    segment === '.' ||
    segment === '..' ||
    segment.trim() !== segment ||
    segment.endsWith('.') ||
    /[<>:"|?*\x00-\x1f\x7f]/.test(segment)
  )
    return false;
  const stem = segment.split('.', 1)[0].trimEnd();
  return !RESERVED_NAME.test(stem) && !SHORT_NAME.test(segment);
}

// UNC server hostnames share segment validation with path components (rejecting
// empty, dot, reserved, 8.3-alias, and illegal-character names, plus trailing
// spaces/dots). File fields (command, script) also disallow roots, bare UNC
// shares, and trailing separators.
function validPath(path, allowDirectory) {
  if (
    typeof path !== 'string' ||
    path.trim() !== path ||
    /[\x00-\x1f\x7f]/.test(path) ||
    !win32.isAbsolute(path) ||
    (path.includes('\\') && path.includes('/'))
  )
    return false;
  const match = /^(?:[a-z]:[\\/]|\\\\([^?.\\/]+)\\)/i.exec(path);
  if (!match) return false;
  const server = match[1];
  let rest = path.slice(match[0].length);
  if (server !== undefined && (!validSegment(server) || !rest)) return false;
  const hasTrailingSep = /[\\/]$/.test(rest);
  if (!allowDirectory && (!rest || hasTrailingSep)) return false;
  if (rest.length > 1 && hasTrailingSep) rest = rest.slice(0, -1);
  if (rest === '') return server === undefined && allowDirectory;
  const segments = rest.split(/[\\/]/);
  if (!allowDirectory && server !== undefined && segments.length < 2) return false;
  return segments.every(validSegment);
}

export function registrationState(config, expected) {
  try {
    if (!plain(config) || !plain(expected)) return 'conflict';
    const [command, script, directory, port] = ['command', 'script', 'directory', 'port'].map(
      (name) => field(expected, name),
    );
    if (
      !validPath(command, false) ||
      !validPath(script, false) ||
      !validPath(directory, true) ||
      !Number.isInteger(port) ||
      port < 1024 ||
      port > 65535 ||
      port === 47653
    )
      return 'conflict';
    if (!Object.hasOwn(config, 'mcp_servers')) return 'missing';
    const servers = field(config, 'mcp_servers');
    if (!plain(servers)) return 'conflict';
    if (!Object.hasOwn(servers, 'brightspace-context')) return 'missing';
    const entry = field(servers, 'brightspace-context');
    if (!plain(entry)) return 'conflict';
    const keys = ['command', 'args', 'env'];
    if (Object.hasOwn(entry, 'enabled')) {
      if (field(entry, 'enabled') !== true) return 'conflict';
      keys.push('enabled');
    }
    if (!exact(entry, keys) || field(entry, 'command') !== command) return 'conflict';
    const args = field(entry, 'args');
    if (
      !Array.isArray(args) ||
      Object.getPrototypeOf(args) !== Array.prototype ||
      args.length !== 1 ||
      Reflect.ownKeys(args).length !== 2 ||
      field(args, '0') !== script
    )
      return 'conflict';
    const env = field(entry, 'env');
    if (
      !exact(env, ['BRIGHTSPACE_CACHE_DIR', 'BRIGHTSPACE_COMPANION_PORT']) ||
      field(env, 'BRIGHTSPACE_CACHE_DIR') !== directory ||
      field(env, 'BRIGHTSPACE_COMPANION_PORT') !== String(port)
    )
      return 'conflict';
    return 'configured';
  } catch {
    return 'conflict';
  }
}
