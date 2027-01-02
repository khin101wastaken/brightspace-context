import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createCompanion } from '../companion/server.js';
import { openVault } from '../companion/vault.js';
import { openCatalog } from '../companion/catalog.js';
import { diagramPdf, diagramDeck } from './visual-fixture.js';

const EXT_ORIGIN = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';

function makeSemester({ semesterId = '1001', title = 'Spring 2027', updatedAt = '2027-01-01T15:00:00Z', courses }) {
  return { semesterId, title, updatedAt, courses };
}

test('workspace API enforces auth, origin, provider isolation, and omits secrets', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'bs-workspace-api-'));
  const vault = await openVault(dir);
  const token = randomBytes(32).toString('hex');
  const app = await createCompanion({
    directory: dir,
    port: 0,
    vault,
    managementToken: token,
    analyticsOptions: { endpoint: '' },
  });
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });

  const authHeaders = {
    Authorization: `Bearer ${token}`,
    Origin: app.url,
    'Content-Type': 'application/json',
  };

  // Auth & origin checks.
  assert.equal((await fetch(app.url + '/manage/api/workspace')).status, 401);
  assert.equal(
    (await fetch(app.url + '/manage/api/workspace/sync', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })).status,
    403,
  );
  assert.equal(
    (await fetch(app.url + '/manage/api/workspace?library=other', { headers: authHeaders })).status,
    400,
  );
  assert.equal(
    (await fetch(app.url + '/manage/api/workspace?library=nyu&extra=1', { headers: authHeaders })).status,
    400,
  );
  assert.equal(
    (await fetch(app.url + '/manage/api/workspace/preview?library=nyu&foo=bar', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ id: '0'.repeat(64), mode: 'text' }),
    })).status,
    400,
  );

  // Empty initial workspace.
  const empty = await (await fetch(app.url + '/manage/api/workspace?library=nyu', { headers: authHeaders })).json();
  assert.equal(empty.provider, 'nyu');
  assert.equal(empty.connectionState, 'unpaired');
  assert.deepEqual(empty.semesters, []);
  assert.deepEqual(empty.cachedDocuments, []);
  assert.deepEqual(empty.requests, []);
  assert.equal('pairingCode' in empty, false);
  assert.equal('managementToken' in empty, false);
  assert.equal(JSON.stringify(empty).includes(token), false);
  assert.equal(JSON.stringify(empty).includes(app.pairingCode), false);

  // Seed NYU catalog + cached PDF + TXT + binary, and separate DEMO catalog + cached PDF.
  const nyuCatalog = await openCatalog(dir, { vault, provider: 'nyu' });
  const pdfBytes = Buffer.from(diagramPdf());
  const pptxBytes = Buffer.from(diagramDeck());
  const txtBytes = Buffer.from('Hello syllabus line 1\nLine 2 for preview test.\n', 'utf8');
  const binBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

  await nyuCatalog.put(
    makeSemester({
      courses: [
        {
          courseId: '201',
          title: 'Computer Networks',
          status: 'complete',
          coverage: 'full-toc',
          lastScannedAt: '2027-01-01T14:55:00Z',
          entries: [
            { key: 'module:10', id: '10', kind: 'module', title: 'Unit 1', parentKey: null, order: 1, contentType: 'module' },
            { key: 'module:11', id: '11', kind: 'module', title: 'Week 1', parentKey: 'module:10', order: 2, contentType: 'module' },
            {
              key: 'document:101',
              id: '101',
              kind: 'document',
              title: 'Syllabus',
              parentKey: 'module:11',
              order: 3,
              contentType: 'file',
              sourceUrl: 'https://brightspace.nyu.edu/content/enforced/201/syllabus.pdf',
              lastModifiedAt: '2027-01-01T12:00:00Z',
            },
            {
              key: 'document:102',
              id: '102',
              kind: 'document',
              title: 'Slides',
              parentKey: 'module:11',
              order: 4,
              contentType: 'file',
              sourceUrl: 'https://brightspace.nyu.edu/content/enforced/201/slides.pptx',
              lastModifiedAt: '2027-01-01T12:00:00Z',
            },
            {
              key: 'document:103',
              id: '103',
              kind: 'document',
              title: 'Notes',
              parentKey: 'module:10',
              order: 5,
              contentType: 'file',
              sourceUrl: 'https://brightspace.nyu.edu/content/enforced/201/notes.txt',
              lastModifiedAt: '2027-01-01T12:00:00Z',
            },
            {
              key: 'document:104',
              id: '104',
              kind: 'document',
              title: 'Diagram',
              parentKey: 'module:10',
              order: 6,
              contentType: 'file',
              sourceUrl: 'https://brightspace.nyu.edu/content/enforced/201/diagram.png',
              lastModifiedAt: '2027-01-01T12:00:00Z',
            },
            {
              key: 'document:105',
              id: '105',
              kind: 'document',
              title: 'External site',
              parentKey: 'module:10',
              order: 7,
              contentType: 'link',
              sourceUrl: 'https://example.edu/reading',
            },
            {
              key: 'document:106',
              id: '106',
              kind: 'document',
              title: 'Uncached handout',
              parentKey: 'module:11',
              order: 8,
              contentType: 'file',
              sourceUrl: 'https://brightspace.nyu.edu/content/enforced/201/handout.pdf',
              lastModifiedAt: '2027-01-01T12:00:00Z',
            },
          ],
        },
        {
          courseId: '202',
          title: 'Data Science',
          status: 'complete',
          coverage: 'full-toc',
          lastScannedAt: '2027-01-01T14:55:00Z',
          entries: [
            {
              key: 'document:201',
              id: '201',
              kind: 'document',
              title: 'Syllabus',
              parentKey: null,
              order: 1,
              contentType: 'file',
              sourceUrl: 'https://brightspace.nyu.edu/content/enforced/202/syllabus.pdf',
              lastModifiedAt: '2027-01-01T12:00:00Z',
            },
          ],
        },
      ],
    }),
  );

  // Restart companion so in-memory catalog picks up our seeded snapshot.
  await app.close();
  const reopenedVault = await openVault(dir);
  const app2 = await createCompanion({
    directory: dir,
    port: 0,
    vault: reopenedVault,
    managementToken: token,
    analyticsOptions: { endpoint: '' },
  });
  t.after(async () => {
    await app2.close();
  });
  const headers2 = {
    Authorization: `Bearer ${token}`,
    Origin: app2.url,
    'Content-Type': 'application/json',
  };

  const cachedPdf = await app2.cache.put(
    {
      courseId: '201',
      topicId: '101',
      courseTitle: 'Computer Networks',
      title: 'Syllabus',
      modulePath: ['Unit 1', 'Week 1'],
      sourceUrl: 'https://brightspace.nyu.edu/content/enforced/201/syllabus.pdf',
      lastModifiedAt: '2027-01-01T12:00:00Z',
    },
    pdfBytes,
  );
  const cachedPptx = await app2.cache.put(
    {
      courseId: '201',
      topicId: '102',
      courseTitle: 'Computer Networks',
      title: 'Slides',
      modulePath: ['Unit 1', 'Week 1'],
      sourceUrl: 'https://brightspace.nyu.edu/content/enforced/201/slides.pptx',
      lastModifiedAt: '2027-01-01T12:00:00Z',
    },
    pptxBytes,
  );
  const cachedTxt = await app2.cache.put(
    {
      courseId: '201',
      topicId: '103',
      courseTitle: 'Computer Networks',
      title: 'Notes',
      modulePath: ['Unit 1'],
      sourceUrl: 'https://brightspace.nyu.edu/content/enforced/201/notes.txt',
      lastModifiedAt: '2027-01-01T12:00:00Z',
    },
    txtBytes,
  );
  const cachedBin = await app2.cache.put(
    {
      courseId: '201',
      topicId: '104',
      courseTitle: 'Computer Networks',
      title: 'Diagram',
      modulePath: ['Unit 1'],
      sourceUrl: 'https://brightspace.nyu.edu/content/enforced/201/diagram.png',
      lastModifiedAt: '2027-01-01T12:00:00Z',
    },
    binBytes,
  );

  // Seed separate demo data to confirm provider isolation.
  await app2.demo.catalog.put(
    makeSemester({
      semesterId: '990001',
      title: 'Demo Term',
      courses: [
        {
          courseId: '9001',
          title: 'Demo Course',
          status: 'complete',
          coverage: 'full-toc',
          lastScannedAt: '2027-01-01T14:55:00Z',
          entries: [
            {
              key: 'document:91',
              id: '91',
              kind: 'document',
              title: 'Demo File',
              parentKey: null,
              order: 1,
              contentType: 'file',
              sourceUrl: 'http://127.0.0.1:47653/demo/content/9001/demo.pdf',
            },
          ],
        },
      ],
    }),
  );

  // Queue sync + document request, claim and fail one.
  const syncRes = await fetch(app2.url + '/manage/api/workspace/sync?library=nyu', {
    method: 'POST',
    headers: headers2,
    body: JSON.stringify({ semesterId: '1001', retry: false }),
  });
  assert.equal(syncRes.status, 200);
  const syncJob = await syncRes.json();
  assert.equal(syncJob.kind, 'catalog-sync');
  assert.equal(syncJob.state, 'queued');

  const docRes = await fetch(app2.url + '/manage/api/workspace/requests?library=nyu', {
    method: 'POST',
    headers: headers2,
    body: JSON.stringify({ action: 'request', courseId: '201', key: 'document:106' }),
  });
  assert.equal(docRes.status, 200);
  const docJob = await docRes.json();
  assert.equal(docJob.state, 'queued');

  // Verify NYU workspace contains NYU data only, no demo data, no leaseId/sourceUrl.
  const nyu = await (await fetch(app2.url + '/manage/api/workspace?library=nyu', { headers: headers2 })).json();
  assert.equal(nyu.provider, 'nyu');
  assert.equal(nyu.semesters.length, 1);
  assert.equal(nyu.semesters[0].courses.length, 2);
  assert.equal(nyu.cachedDocuments.length, 4);
  assert.equal(nyu.requests.length, 2);
  assert.equal(JSON.stringify(nyu).includes('Demo Course'), false);
  assert.equal(JSON.stringify(nyu).includes('leaseId'), false);
  assert.equal(JSON.stringify(nyu).includes('"sourceUrl"'), false);

  const netEntries = nyu.semesters[0].courses[0].entries;
  const byKey = new Map(netEntries.map((e) => [e.key, e]));
  assert.equal(byKey.get('document:101').cachedDocumentId, cachedPdf.entry.id);
  assert.equal(byKey.get('document:101').cacheFresh, true);
  assert.equal(byKey.get('document:101').visualReadingSupported, true);
  assert.equal(byKey.get('document:106').downloadable, true);
  assert.equal(byKey.get('document:106').cachedDocumentId, null);
  assert.equal(byKey.get('document:105').downloadable, false);
  assert.equal(byKey.get('document:105').sourcePathUrl, 'https://brightspace.nyu.edu/d2l/le/lessons/201/topics/105');

  // Demo workspace stays isolated.
  const demo = await (await fetch(app2.url + '/manage/api/workspace?library=demo', { headers: headers2 })).json();
  assert.equal(demo.provider, 'demo');
  assert.equal(demo.semesters[0].title, 'Demo Term');
  assert.equal(demo.cachedDocuments.length, 0);
  assert.equal(demo.requests.length, 0);
  assert.equal(JSON.stringify(demo).includes('Computer Networks'), false);

  // Cancel queued document request via existing endpoint.
  const cancelRes = await fetch(app2.url + `/manage/api/requests/${docJob.requestId}/cancel?library=nyu`, {
    method: 'POST',
    headers: headers2,
  });
  assert.equal(cancelRes.status, 200);

  // Preview cached PDF image + text, PPTX image, TXT text, unsupported binary.
  const pdfImg = await (await fetch(app2.url + '/manage/api/workspace/preview?library=nyu', {
    method: 'POST',
    headers: headers2,
    body: JSON.stringify({ id: cachedPdf.entry.id, mode: 'image', page: 1 }),
  })).json();
  assert.equal(pdfImg.kind, 'image');
  assert.equal(pdfImg.mimeType, 'image/png');
  assert.equal(pdfImg.dataUrl.startsWith('data:image/png;base64,'), true);
  assert.equal(pdfImg.temporaryFileCreated, false);
  assert.ok(pdfImg.width > 0 && pdfImg.height > 0);
  assert.equal(pdfImg.total, 2);

  const pdfText = await (await fetch(app2.url + '/manage/api/workspace/preview?library=nyu', {
    method: 'POST',
    headers: headers2,
    body: JSON.stringify({ id: cachedPdf.entry.id, mode: 'text', offset: 0, limit: 200 }),
  })).json();
  assert.equal(pdfText.kind, 'text');
  assert.equal(pdfText.temporaryFileCreated, false);
  assert.equal(typeof pdfText.text, 'string');

  const pptxImg = await (await fetch(app2.url + '/manage/api/workspace/preview?library=nyu', {
    method: 'POST',
    headers: headers2,
    body: JSON.stringify({ id: cachedPptx.entry.id, mode: 'image', page: 1 }),
  })).json();
  assert.equal(pptxImg.kind, 'image');
  assert.equal(pptxImg.unit, 'slide');
  assert.equal(pptxImg.temporaryFileCreated, false);

  const txtPreview = await (await fetch(app2.url + '/manage/api/workspace/preview?library=nyu', {
    method: 'POST',
    headers: headers2,
    body: JSON.stringify({ id: cachedTxt.entry.id, mode: 'text', offset: 0, limit: 100 }),
  })).json();
  assert.equal(txtPreview.kind, 'text');
  assert.match(txtPreview.text, /Hello syllabus line 1/);
  assert.equal(txtPreview.temporaryFileCreated, false);

  const staleSha = await fetch(app2.url + '/manage/api/workspace/preview?library=nyu', {
    method: 'POST',
    headers: headers2,
    body: JSON.stringify({ id: cachedTxt.entry.id, mode: 'text', sha256: '0'.repeat(64) }),
  });
  assert.equal(staleSha.status, 409);

  const badFormat = await fetch(app2.url + '/manage/api/workspace/preview?library=nyu', {
    method: 'POST',
    headers: headers2,
    body: JSON.stringify({ id: cachedBin.entry.id, mode: 'image', page: 1 }),
  });
  assert.equal(badFormat.status, 400);

  const missingDoc = await fetch(app2.url + '/manage/api/workspace/preview?library=nyu', {
    method: 'POST',
    headers: headers2,
    body: JSON.stringify({ id: 'f'.repeat(64), mode: 'text' }),
  });
  assert.equal(missingDoc.status, 404);

  // Confirm no temporary plaintext exports were created.
  const entriesInDir = await readdir(dir);
  if (entriesInDir.includes('exports')) {
    assert.deepEqual(await readdir(path.join(dir, 'exports')), []);
  }

  // Confirm demo namespace cannot preview NYU document ID.
  const crossProviderPreview = await fetch(app2.url + '/manage/api/workspace/preview?library=demo', {
    method: 'POST',
    headers: headers2,
    body: JSON.stringify({ id: cachedPdf.entry.id, mode: 'image', page: 1 }),
  });
  assert.equal(crossProviderPreview.status, 404);

  // Check retry-login validation.
  assert.equal(
    (await fetch(app2.url + '/manage/api/workspace/requests?library=nyu', {
      method: 'POST',
      headers: headers2,
      body: JSON.stringify({ action: 'retry-login', extra: true }),
    })).status,
    400,
  );
  assert.equal(
    (await fetch(app2.url + '/manage/api/workspace/requests?library=nyu', {
      method: 'POST',
      headers: headers2,
      body: JSON.stringify({ action: 'retry-login' }),
    })).status,
    200,
  );
  // Check pairing endpoint still rejects unauthorized requests.
  assert.equal(
    (await fetch(app2.url + '/v1/catalog', { headers: { Origin: EXT_ORIGIN } })).status,
    401,
  );
});
