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

function validPath(path) {
  return (
    typeof path === 'string' &&
    path.trim() === path &&
    !/[\x00-\x1f]/.test(path) &&
    win32.isAbsolute(path) &&
    /^(?:[a-z]:[\\/]|\\\\[^?.\\]+\\[^\\]+)/i.test(path)
  );
}

export function registrationState(config, expected) {
  try {
    if (!plain(config) || !plain(expected)) return 'conflict';
    const [command, script, directory, port] = ['command', 'script', 'directory', 'port'].map(
      (name) => field(expected, name),
    );
    if (
      ![command, script, directory].every(validPath) ||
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
