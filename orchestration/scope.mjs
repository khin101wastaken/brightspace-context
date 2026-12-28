import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const hash = (data) => createHash('sha256').update(data).digest('hex');
export function validate({ agents }) {
  if (!Array.isArray(agents) || !agents.length || agents.length > 3)
    throw Error('Expected 1-3 workers');
  const owners = new Set(),
    names = new Set(),
    paths = new Map();
  for (const { name, task, read = [], write } of agents) {
    if (
      typeof name !== 'string' ||
      !/^[a-z][a-z0-9_-]{0,31}$/.test(name) ||
      names.has(name) ||
      typeof task !== 'string' ||
      !task.trim() ||
      task.length > 4000 ||
      !Array.isArray(read) ||
      !Array.isArray(write) ||
      !write.length
    )
      throw Error('Invalid worker contract');
    names.add(name);
    const local = new Set();
    for (const file of [...read, ...write]) {
      if (
        typeof file !== 'string' ||
        !/^(companion|extension|mcp|docs|tests|scripts|analytics|packaging|orchestration)\/[\w./-]+\.(js|mjs|cjs|ts|css|html|md|swift|cs|ps1|iss|json)$/.test(
          file,
        ) ||
        file
          .split('/')
          .some(
            (p) =>
              !p ||
              p.startsWith('.') ||
              p.endsWith('.') ||
              /^(con|aux|nul|prn|com\d|lpt\d|node_modules|dist)(\.|$)/i.test(p),
          ) ||
        /secret|credential|package-lock|private.key/i.test(file)
      )
        throw Error('Unsafe path ' + file);
      const key = file.toLowerCase();
      if (
        local.has(key) ||
        [...paths.keys()].some((p) => p.startsWith(key + '/') || key.startsWith(p + '/')) ||
        (paths.has(key) && paths.get(key) !== file)
      )
        throw Error('Conflicting path ' + file);
      local.add(key);
      paths.set(key, file);
      if (write.includes(file)) {
        if (owners.has(key)) throw Error('Duplicate owner ' + file);
        owners.add(key);
      }
    }
  }
  return [...paths.values()];
}

export function read(root, file) {
  let p = root;
  for (const part of file.split('/')) {
    p = path.join(p, part);
    const s = fs.lstatSync(p, { throwIfNoEntry: false });
    if (!s) return null;
    if (
      s.isSymbolicLink() ||
      (!s.isDirectory() && (!s.isFile() || s.nlink !== 1 || s.size > 2000000))
    )
      throw Error('Unsafe entry ' + file);
  }
  const data = fs.readFileSync(p);
  if (data.includes(0) || !data.equals(Buffer.from(data.toString())))
    throw Error('Expected UTF-8 ' + file);
  return data;
}
export function put(root, file, data) {
  const dest = path.join(root, file);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, data, { flag: 'wx' });
}
export function audit(root, { read: context = [], write }, base) {
  const files = [...context, ...write];
  function walk(prefix) {
    for (const d of fs.readdirSync(path.join(root, prefix), { withFileTypes: true })) {
      const f = prefix + d.name;
      if (d.isDirectory() && !d.isSymbolicLink() && files.some((p) => p.startsWith(f + '/')))
        walk(f + '/');
      else if (!d.isFile() || !files.includes(f)) throw Error('Outside scope ' + f);
    }
  }
  walk('');
  const edits = new Map();
  for (const f of files) {
    const data = read(root, f);
    if (!data) throw Error('Missing required output or input ' + f);
    if (data.equals(base.get(f) ?? Buffer.alloc(0))) continue;
    if (!write.includes(f)) throw Error('Changed context ' + f);
    edits.set(f, data);
  }
  if (!edits.size) throw Error('No changes');
  return edits;
}
