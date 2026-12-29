import { launch, withProfile } from './isolated.mjs';
import { launchPreview } from './preview-preferences.mjs';

try {
  const slot = process.argv[2] ?? 'windows-preview';
  const run = process.argv[3] === '--temporary' ? launch : (session) => launchPreview(session, slot);
  await withProfile(run, slot);
} catch {
  console.error('Isolated preview failed. Check the debug build and temporary profile permissions.');
  process.exitCode = 1;
}
