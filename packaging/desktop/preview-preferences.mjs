import { mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { endpoint } from './discovery.mjs';
import { launch } from './isolated.mjs';

// Keep the switch outside the disposable WebView and companion profiles.
const root = fileURLToPath(new URL('../../.cache/desktop-preferences/', import.meta.url));

export async function launchPreview(session, slot) {
  const preferences = join(root, basename(endpoint(slot).publicKey, '.pub'));
  await mkdir(preferences, { recursive: true, mode: 0o700 });
  await launch({ ...session, preferences });
}
