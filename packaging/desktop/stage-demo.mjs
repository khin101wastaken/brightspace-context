import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const modules = [
  'private-storage',
  'companion-client',
  'activity-protocol',
  'retrieval-protocol',
  'file-downloads',
  'document-formats',
  'sources',
  'retrieval-worker',
  'course-activity',
  'brightspace-client',
  'semester',
  'course-api',
  'rich-text',
  'search-highlight',
];

async function stage(runtime, port) {
  await mkdir(runtime);
  await writeFile(join(runtime, 'package.json'), '{"type":"module"}');
  for (const folder of ['companion', 'mcp']) {
    await cp(new URL('../../' + folder, import.meta.url), join(runtime, folder), {
      recursive: true,
      errorOnExist: true,
      force: false,
    });
  }
  const extension = join(runtime, 'extension');
  await mkdir(extension);
  for (const name of modules) {
    const source = await readFile(
      new URL('../../extension/' + name + '.js', import.meta.url),
      'utf8',
    );
    await writeFile(
      join(extension, name + '.js'),
      source.replaceAll('127.0.0.1:47653', '127.0.0.1:' + port),
    );
  }
}

// The browser, companion and registered MCP server must agree on the exact
// origin. Reserve a free loopback port while preparing the private runtime.
export async function prepareDemo(profile, requestedPort) {
  const runtime = join(profile, 'runtime');
  const reservation = createServer((socket) => socket.destroy());
  let port = requestedPort;
  try {
    if (!port) {
      reservation.listen(0, '127.0.0.1');
      await once(reservation, 'listening');
      port = reservation.address().port;
      if (port === 47653) throw Error('Reserved port');
      await stage(runtime, port);
    }
    const { createCompanion } = await import(
      pathToFileURL(join(runtime, 'companion', 'server.js')).href
    );
    return { createCompanion, port };
  } finally {
    if (reservation.listening) {
      reservation.close();
      await once(reservation, 'close');
    }
  }
}
