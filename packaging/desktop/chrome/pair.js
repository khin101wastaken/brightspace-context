import {
  pairCompanion,
  retryLoginRequests,
  companionStatus,
  COMPANION_URL,
} from './companion-client.js';
import { createPrivateStorage } from './private-storage.js';
import { createRetrievalWorker } from './retrieval-worker.js';
import {
  listBrightspaceSemesters,
  listSemesterCourses,
  readCourseOutline,
} from './brightspace-client.js';
import { scanSemester } from './semester.js';
import { sourceStorage } from './sources.js';
import { createRecovery } from './recovery.mjs';
import { createRetrievalControl } from './retrieval.mjs';

const storage = createPrivateStorage(chrome.storage);
const provider = 'demo';
const outlines = sourceStorage(storage, provider);

async function syncCatalogRequest({ semesterId }, { onProgress, assertActive }) {
  const fetcher = async (url, options) => {
    await assertActive();
    return fetch(url, options);
  };
  await onProgress({ phase: 'discovering' });
  const semesters = await listBrightspaceSemesters(fetcher, { provider });
  if (!semesterId) return { semesters };
  const semester = semesters.find((item) => item.semesterId === semesterId);
  if (!semester) throw Error('Semester unavailable');
  await onProgress({ phase: 'listing_courses' });
  const courses = await listSemesterCourses(semesterId, fetcher, { provider });
  const snapshot = await scanSemester(
    { ...semester, courses },
    {
      provider,
      readOutline: (id) => readCourseOutline(id, fetcher, { provider }),
      saveCourse: (course) => outlines.set({ [`course:${course.courseId}`]: course }),
      onProgress: ({ completed, total }) => onProgress({ phase: 'scanning', completed, total }),
    },
  );
  await onProgress({ phase: 'saving', completed: courses.length, total: courses.length });
  const failed = snapshot.courses.filter((course) => course.status === 'failed');
  const code = ['NEEDS_LOGIN', 'RATE_LIMITED'].find((code) =>
    failed.some((course) => course.code === code),
  );
  return { snapshot, code: code ?? (failed.length ? 'SYNC_FAILED' : undefined) };
}
const $ = (selector) => document.querySelector(selector);
$('#demo').href = COMPANION_URL + '/demo/';
let token,
  worker,
  connected = false;
function disconnect() {
  worker?.stop();
  worker = undefined;
  connected = false;
}
async function readEnabled() {
  const { companionPairing, automaticRetrieval } = await storage.get([
    'companionPairing',
    'automaticRetrieval',
  ]);
  if (!token || companionPairing?.token !== token) throw Error();
  return automaticRetrieval === undefined ? true : automaticRetrieval;
}

async function connectWorker() {
  if (connected) return;
  disconnect();
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      disconnect();
      reject(Error());
    }, 5000);
    const current = createRetrievalWorker({
      provider,
      syncCatalogRequest,
      getSettings: async () => ({ enabled: await readEnabled(), token }),
      report({ state }) {
        if (worker !== current) return;
        if (state === 'connected' || state === 'disconnected') {
          connected = state === 'connected';
          clearTimeout(timer);
          if (connected) resolve();
          else reject(Error());
        }
      },
    });
    worker = current;
    void current.connect();
  });
}

const retrieval = createRetrievalControl({
  read: readEnabled,
  write: (automaticRetrieval) => storage.set({ automaticRetrieval }),
  async apply(enabled) {
    if (enabled) await connectWorker();
    else disconnect();
  },
});

function renderRetrieval(enabled) {
  $('#retrieval').textContent = enabled ? 'Pause retrieval' : 'Resume retrieval';
  $('#retry').disabled = !enabled;
  document.body.dataset.retrieval = enabled ? 'enabled' : 'paused';
}

async function changeRetrieval(action) {
  const button = $('#retrieval');
  if (!token || document.body.getAttribute('aria-busy') === 'true') throw Error();
  if (action === 'read') return retrieval(action);
  if (button.disabled) throw Error();
  button.disabled = true;
  try {
    const enabled = await retrieval(action);
    renderRetrieval(enabled);
    return enabled;
  } catch (error) {
    $('#status').textContent = 'Retrieval unavailable. Check the session and try again.';
    throw error;
  } finally {
    button.disabled = false;
  }
}
globalThis.previewRetrieval = changeRetrieval;
$('#retrieval').onclick = async () => {
  try {
    await changeRetrieval(document.body.dataset.retrieval === 'paused' ? 'resume' : 'pause');
  } catch {
    /* The pairing tab already displays the error. */
  }
};
const control = createRecovery({
  async pair(code) {
    // The companion logs CODE_MISMATCH but sends a bare 403 for a wrong code.
    const result = await pairCompanion(code).catch((error) => {
      if (error.status === 403 && !error.code) throw { code: 'CODE_MISMATCH' };
      throw error;
    });
    disconnect();
    await storage.pair(result);
    token = result.token;
  },
  async resume() {
    const { companionPairing } = await storage.get('companionPairing');
    if (companionPairing?.locked) throw Error();
    if (!companionPairing?.token) {
      disconnect();
      return false;
    }
    if (token !== companionPairing.token) disconnect();
    token = companionPairing.token;
    return true;
  },
  async connect() {
    const enabled = await retrieval('read');
    renderRetrieval(enabled);
    if (enabled) await connectWorker();
    else {
      disconnect();
      await companionStatus(token, fetch, { provider });
    }
  },
  probe: () => listBrightspaceSemesters(fetch, { provider }),
  retry: async () => {
    if (await retrieval('read')) await retryLoginRequests(token, fetch, { provider });
  },
  disconnect,
});
const messages = {
  unpaired: 'Pair with the temporary code supplied by this preview.',
  invalid: 'Code not accepted. Check the temporary pairing code.',
  offline: 'Companion or demo unavailable. Check the preview and try again.',
  expired: 'Connected · Sign-in required. Restore demo access in Chrome.',
  ready: 'Connected · Signed in to the local demo.',
};
async function update(action) {
  document.body.setAttribute('aria-busy', 'true');
  const result = await action;
  if (result === 'busy') return result;
  document.body.setAttribute('aria-busy', 'false');
  if (!messages[result]) return result;
  if ((result === 'unpaired' || result === 'invalid') && !$('#code').value) {
    $('#code').value = (await globalThis.previewPairingCode()) ?? '';
  }
  $('#status').textContent = messages[result];
  document.body.dataset.state = result;
  $('form').hidden = !['unpaired', 'invalid'].includes(result);
  $('#controls').hidden = !$('form').hidden;
  $('#retrieval').disabled = !token || !document.body.dataset.retrieval;
  if ($('form').hidden) $('#code').value = '';
  return result;
}
$('form').onsubmit = (e) => {
  e.preventDefault();
  void update(control.pair($('#code').value));
};
$('#check').onclick = () => update(control.check());
$('#retry').onclick = () => update(control.retry());
addEventListener(
  'pagehide',
  () => {
    token = undefined;
    control.close();
  },
  { once: true },
);
globalThis.checkDemo = () => update(control.check());
await update(control.resume());
