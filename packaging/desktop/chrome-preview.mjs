import { withChrome } from './chrome-profile.mjs';
import { launchPreview } from './preview-preferences.mjs';

try {
  await withChrome((session) => launchPreview(session, 'chrome-demo'), { headless: false });
} catch {
  console.error('Could not run the isolated Chrome demo. Check Chrome and the debug build.');
  process.exitCode = 1;
}
