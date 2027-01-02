import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLibraryModel,
  extensionOf,
  filterLibraryModel,
  getSemesterOptions,
  isCodeExtension,
  pickSemester,
  searchWorkspace,
  projectActivity,
  filterActivity,
  deriveHomeSummary,
  reconcileConnectionState,
  reconcileSelection,
  sanitizeUserMessage,
  userFacingError,
  userFacingNextAction,
  formatBytes,
  formatRelativeTime,
  dayBucket,
  ACTIVITY_FILTERS,
} from '../packaging/desktop/src/live-workspace.mjs';

const NOW = Date.parse('2027-01-01T20:00:00Z');

function sampleSnapshot() {
  return {
    provider: 'nyu',
    version: '0.10.1.10',
    connected: true,
    connectionState: 'connected',
    stats: {
      budgetBytes: 500 * 1024 * 1024,
      usedBytes: 3 * 1024 * 1024,
      files: 3,
      maxFileBytes: 50 * 1024 * 1024,
      supportedFormats: ['pdf', 'pptx', 'docx'],
    },
    discoveredAt: '2027-01-01T18:00:00Z',
    availableSemesters: [
      { semesterId: '1001', title: 'Spring 2027' },
      { semesterId: '1000', title: 'Fall 2026' },
    ],
    semesters: [
      {
        semesterId: '1001',
        title: 'Spring 2027',
        updatedAt: '2027-01-01T19:45:00Z',
        courses: [
          {
            courseId: '201',
            title: 'Computer Networks',
            status: 'complete',
            stale: false,
            error: null,
            lastScannedAt: '2027-01-01T19:45:00Z',
            entries: [
              { key: 'module:10', id: '10', kind: 'module', title: 'Unit 1', parentKey: null, order: 1, contentType: 'module' },
              { key: 'module:11', id: '11', kind: 'module', title: 'Week 1', parentKey: 'module:10', order: 2, contentType: 'module' },
              { key: 'module:12', id: '12', kind: 'module', title: 'Deep Dive', parentKey: 'module:11', order: 3, contentType: 'module' },
              {
                key: 'document:101', id: '101', kind: 'document', title: 'Syllabus', parentKey: 'module:11', order: 4,
                contentType: 'file', downloadable: true, locked: false, fileName: 'syllabus.pdf', extension: 'pdf',
                cachedDocumentId: 'a'.repeat(64), cacheFresh: true, sourcePathUrl: 'https://brightspace.nyu.edu/d2l/le/lessons/201/topics/101',
              },
              {
                key: 'document:102', id: '102', kind: 'document', title: 'Lab Notes', parentKey: 'module:12', order: 5,
                contentType: 'file', downloadable: true, locked: false, fileName: 'tcp-lab.md', extension: 'md',
                cachedDocumentId: null, cacheFresh: null,
              },
              {
                key: 'document:103', id: '103', kind: 'document', title: 'Course Website', parentKey: 'module:10', order: 6,
                contentType: 'link', downloadable: false, locked: false, fileName: null, extension: null,
                cachedDocumentId: null, cacheFresh: null,
              },
              {
                key: 'document:104', id: '104', kind: 'document', title: 'Locked Exam', parentKey: 'module:10', order: 7,
                contentType: 'file', downloadable: true, locked: true, fileName: 'exam.pdf', extension: 'pdf',
                cachedDocumentId: null, cacheFresh: null,
              },
            ],
          },
          {
            courseId: '202',
            title: 'Data Science',
            status: 'failed',
            stale: false,
            error: 'Sign-in expired',
            lastScannedAt: null,
            entries: [
              {
                key: 'document:201', id: '201', kind: 'document', title: 'Syllabus', parentKey: null, order: 1,
                contentType: 'file', downloadable: true, locked: false, fileName: 'syllabus.pdf', extension: 'pdf',
                cachedDocumentId: 'b'.repeat(64), cacheFresh: true,
              },
            ],
          },
        ],
      },
    ],
    cachedDocuments: [
      {
        id: 'a'.repeat(64), courseId: '201', topicId: '101', assignmentId: null, title: 'Syllabus',
        fileName: 'syllabus.pdf', courseTitle: 'Computer Networks', modulePath: ['Unit 1', 'Week 1'],
        extension: 'pdf', mimeType: 'application/pdf', bytes: 1024 * 1024, sha256: '1'.repeat(64),
        fetchedAt: NOW - 15 * 60_000, lastModifiedAt: '2027-01-01T12:00:00Z',
        textReadingSupported: true, visualReadingSupported: true, imageUnit: 'page',
      },
      {
        id: 'b'.repeat(64), courseId: '202', topicId: '201', assignmentId: null, title: 'Syllabus',
        fileName: 'syllabus.pdf', courseTitle: 'Data Science', modulePath: [],
        extension: 'pdf', mimeType: 'application/pdf', bytes: 2 * 1024 * 1024, sha256: '2'.repeat(64),
        fetchedAt: NOW - 2 * 60 * 60_000, lastModifiedAt: '2027-01-01T12:00:00Z',
        textReadingSupported: true, visualReadingSupported: true, imageUnit: 'page',
      },
      {
        id: 'c'.repeat(64), courseId: '300', topicId: '900', assignmentId: '55', title: 'Homework 1',
        fileName: 'hw1.docx', courseTitle: 'Algorithms', modulePath: ['Assignments'],
        extension: 'docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        bytes: 4096, sha256: '3'.repeat(64), fetchedAt: NOW - 25 * 60 * 60_000, lastModifiedAt: null,
        textReadingSupported: true, visualReadingSupported: false, imageUnit: null,
      },
    ],
    requests: [
      { requestId: 'r1', kind: 'document', state: 'queued', courseId: '201', topicId: '102', key: 'document:102', title: 'Lab Notes', fileName: 'tcp-lab.md', createdAt: NOW - 60_000, updatedAt: NOW - 60_000 },
      { requestId: 'r2', kind: 'catalog-sync', scope: 'semester', semesterId: '1001', state: 'fetching', progress: { completed: 1, total: 2 }, createdAt: NOW - 120_000, updatedAt: NOW - 30_000 },
      { requestId: 'r3', kind: 'document', state: 'ready', documentId: 'a'.repeat(64), courseId: '201', topicId: '101', key: 'document:101', title: 'Syllabus', createdAt: NOW - 20 * 60_000, updatedAt: NOW - 15 * 60_000 },
      { requestId: 'r4', kind: 'document', state: 'failed', courseId: '201', topicId: '999', key: 'document:999', title: 'Missing doc', code: 'ACCESS_DENIED', error: 'Denied', createdAt: NOW - 26 * 60 * 60_000, updatedAt: NOW - 25 * 60 * 60_000 },
      { requestId: 'r5', kind: 'document', state: 'needs_login', courseId: '201', topicId: '102', key: 'document:102', title: 'Lab Notes', code: 'NEEDS_LOGIN', error: 'Sign in', createdAt: NOW - 5 * 60_000, updatedAt: NOW - 5 * 60_000 },
    ],
  };
}

test('empty workspace produces zero counts and honest defaults', () => {
  const empty = { provider: 'nyu', connectionState: 'unpaired', connected: false, semesters: [], cachedDocuments: [], requests: [] };
  const model = buildLibraryModel(empty);
  assert.equal(model.semester, null);
  assert.equal(model.counts.courseCount, 0);
  assert.equal(model.counts.cachedCount, 0);
  assert.equal(model.courses.length, 0);
  assert.equal(model.orphanCached.length, 0);
  assert.equal(reconcileSelection(model, 'missing'), null);
  const home = deriveHomeSummary(empty, model, [], NOW);
  assert.equal(home.lastSyncedLabel, 'Never synced');
  assert.deepEqual(home.recentDocuments, []);
  assert.deepEqual(searchWorkspace(model, 'syllabus'), []);
});

test('library model distinguishes cached, uncached, unavailable, duplicates, and orphans', () => {
  const snapshot = sampleSnapshot();
  const model = buildLibraryModel(snapshot);
  assert.equal(model.counts.courseCount, 2);
  assert.equal(model.counts.completeCourseCount, 1);
  assert.equal(model.counts.cachedCount, 3);
  assert.equal(model.orphanCached.length, 1);
  assert.equal(model.orphanCached[0].title, 'Homework 1');
  assert.equal(model.orphanCached[0].cacheFresh, null);

  const netSyllabus = model.allItemsById.get('1001:201:document:101');
  const dsSyllabus = model.allItemsById.get('1001:202:document:201');
  assert.ok(netSyllabus && dsSyllabus);
  assert.notEqual(netSyllabus.selectionId, dsSyllabus.selectionId);
  assert.equal(netSyllabus.availability, 'cached');
  assert.equal(netSyllabus.moduleLabel, 'Unit 1 › Week 1');
  assert.equal(model.allItemsById.get('1001:201:document:102').availability, 'uncached');
  assert.equal(model.allItemsById.get('1001:201:document:103').availability, 'unsupported');
  assert.equal(model.allItemsById.get('1001:201:document:104').availability, 'unsupported');

  // Reconcile selection drops stale IDs cleanly.
  assert.equal(reconcileSelection(model, netSyllabus.selectionId), netSyllabus.selectionId);
  assert.equal(reconcileSelection(model, '1001:201:document:999'), null);
});

test('library filtering and Ctrl+K search agree on nested paths, extensions, and availability', () => {
  const model = buildLibraryModel(sampleSnapshot());

  // Duplicate title returns both courses.
  const both = filterLibraryModel(model, { query: 'syllabus' });
  assert.equal(both.totalMatches, 2);

  // Module path + filename search expands ancestors.
  const deep = filterLibraryModel(model, { query: 'Deep Dive tcp' });
  assert.equal(deep.totalMatches, 1);
  assert.equal(deep.expandedModules.has('1001:201:module:10'), true);
  assert.equal(deep.expandedModules.has('1001:201:module:11'), true);
  assert.equal(deep.expandedModules.has('1001:201:module:12'), true);

  // Extension and availability filters.
  assert.equal(filterLibraryModel(model, { ext: '.pdf' }).totalMatches, 0);
  assert.equal(filterLibraryModel(model, { ext: 'pdf', status: 'cached' }).totalMatches, 2);
  assert.equal(filterLibraryModel(model, { status: 'uncached' }).totalMatches, 1);
  assert.equal(filterLibraryModel(model, { status: 'unsupported' }).totalMatches, 2);
  assert.equal(filterLibraryModel(model, { query: 'Algorithms' }).totalMatches, 1);

  // Ctrl+K matches courses, modules, docs, and orphans, and includes course expansion ID.
  const results = searchWorkspace(model, 'Unit 1');
  assert.ok(results.some((r) => r.kind === 'module' && r.title === 'Unit 1'));
  assert.ok(searchWorkspace(model, 'Computer Networks').some((r) => r.kind === 'course'));
  assert.ok(searchWorkspace(model, 'hw1').some((r) => r.kind === 'document' && r.title === 'hw1.docx'));
  const dsRootDoc = searchWorkspace(model, 'Data Science Syllabus').find((r) => r.kind === 'document');
  assert.ok(dsRootDoc?.expandModuleIds.includes('course:202'));

  // Trailing-space exact match applies to courses and orphans too.
  assert.equal(filterLibraryModel(model, { query: 'Algorithms ' }).totalMatches, 1);
  assert.equal(filterLibraryModel(model, { query: 'Algo ' }).totalMatches, 0);
  const courseBoundary = buildLibraryModel({
    provider: 'nyu',
    connectionState: 'connected',
    connected: true,
    semesters: [{
      semesterId: '3000',
      title: 'Boundary',
      updatedAt: '2027-01-01T19:00:00Z',
      courses: [
        { courseId: '1', title: 'Course 1', status: 'complete', entries: [] },
        { courseId: '10', title: 'Course 10', status: 'complete', entries: [] },
      ],
    }],
    cachedDocuments: [],
    requests: [],
  });
  assert.deepEqual(
    searchWorkspace(courseBoundary, 'Course 1 ').filter((r) => r.kind === 'course').map((r) => r.courseId),
    ['1'],
  );
});

test('activity projects all states, respects paused, and avoids fake Show in Library links', () => {
  const snapshot = sampleSnapshot();
  const model = buildLibraryModel(snapshot);
  const running = projectActivity(snapshot, model, { paused: false, now: NOW });
  assert.equal(running.length, 5);
  assert.equal(running[0].status, 'Queued');
  assert.equal(running[1].status, 'Retrieving');
  assert.deepEqual(running[1].progress, { current: 1, total: 2 });
  assert.equal(running[1].selectionId, null);
  assert.equal(running[2].status, 'Completed');
  assert.equal(running[2].selectionId, '1001:201:document:101');
  assert.equal(running[3].status, 'Failed');
  assert.equal(running[3].selectionId, null); // evicted/missing -> no fake link
  assert.equal(running[4].status, 'Waiting for auth');

  const pausedList = projectActivity(snapshot, model, { paused: true, now: NOW });
  assert.equal(pausedList[0].status, 'Paused');
  assert.equal(filterActivity(pausedList, 'Paused').length, 1);
  assert.equal(filterActivity(pausedList, 'Queued').length, 0);
  for (const label of ACTIVITY_FILTERS) {
    assert.ok(Array.isArray(filterActivity(pausedList, label)));
  }

  // Non-ready job prefers current catalog entry over an orphan cached copy sharing topicId.
  const staleCacheSnapshot = {
    ...snapshot,
    requests: [
      {
        requestId: 'r-stale',
        kind: 'document',
        state: 'queued',
        documentId: 'c'.repeat(64), // points to orphan cache
        courseId: '201',
        topicId: '102',
        key: 'document:102',
        title: 'Lab Notes',
        createdAt: NOW - 30_000,
        updatedAt: NOW - 30_000,
      },
    ],
  };
  const staleResolved = projectActivity(staleCacheSnapshot, model, { paused: false, now: NOW });
  assert.equal(staleResolved[0].selectionId, '1001:201:document:102');

  const home = deriveHomeSummary(snapshot, model, running, NOW);
  assert.equal(home.courseCount, model.counts.courseCount);
  assert.equal(home.cachedCount, model.counts.cachedCount);
  assert.equal(home.recentDocuments[0].name, 'syllabus.pdf');
  assert.equal(formatBytes(1536), '2 KB');
  assert.equal(formatRelativeTime(NOW - 10_000, NOW), 'Just now');
  assert.equal(dayBucket(NOW - 25 * 60 * 60_000, NOW), 'Yesterday');
});

test('handles a representative larger catalog quickly without losing nested items', () => {
  const courses = [];
  for (let c = 0; c < 12; c++) {
    const entries = [
      { key: 'module:1', id: '1', kind: 'module', title: `Module ${c}`, parentKey: null, order: 1, contentType: 'module' },
    ];
    for (let d = 2; d <= 100; d++) {
      entries.push({
        key: `document:${d}`,
        id: String(d),
        kind: 'document',
        title: `Lecture ${d}`,
        parentKey: 'module:1',
        order: d,
        contentType: 'file',
        downloadable: true,
        locked: false,
        fileName: `lecture-${d}.pdf`,
        extension: 'pdf',
        cachedDocumentId: null,
      });
    }
    courses.push({ courseId: String(500 + c), title: `Course ${c}`, status: 'complete', entries });
  }
  const snapshot = {
    provider: 'nyu',
    connectionState: 'connected',
    connected: true,
    semesters: [{ semesterId: '2000', title: 'Large Term', updatedAt: '2027-01-01T19:00:00Z', courses }],
    cachedDocuments: [],
    requests: [],
  };
  const started = Date.now();
  const model = buildLibraryModel(snapshot);
  const filtered = filterLibraryModel(model, { query: 'Lecture 42' });
  const searched = searchWorkspace(model, 'Course 7 Lecture 10');
  assert.equal(model.counts.documentCount, 12 * 99);
  assert.equal(filtered.totalMatches, 12);
  const exactHits = searched.filter((r) => r.kind === 'document');
  assert.equal(exactHits[0].title, 'lecture-10.pdf');
  assert.equal(exactHits[0].courseId, '507');
  assert.ok(exactHits.some((r) => r.title === 'lecture-100.pdf' && r.courseId === '507'));
  const finalized = searchWorkspace(model, 'Course 7 Lecture 10 ').filter((r) => r.kind === 'document');
  assert.equal(finalized.some((r) => r.title === 'lecture-100.pdf'), false);
  assert.ok(finalized.some((r) => r.title === 'lecture-10.pdf' && r.courseId === '507'));
  assert.ok(Date.now() - started < 1000);
});

test('UI-01: selecting a discovered unsynced semester never falls back to another semester', () => {
  const snapshot = sampleSnapshot();
  snapshot.availableSemesters = [
    { semesterId: '1001', title: 'Spring 2027' },
    { semesterId: '1002', title: 'Summer 2027' },
  ];
  const options = getSemesterOptions(snapshot);
  assert.deepEqual(options, [
    { semesterId: '1001', title: 'Spring 2027', saved: true },
    { semesterId: '1002', title: 'Summer 2027', saved: false },
  ]);

  // Discovered but unsynced semester must NOT fall back to Spring 2027 (1001).
  assert.equal(pickSemester(snapshot, '1002'), null);
  const unsyncedModel = buildLibraryModel(snapshot, '1002');
  assert.equal(unsyncedModel.semester, null);
  assert.equal(unsyncedModel.isUnsyncedSelection, true);
  assert.deepEqual(unsyncedModel.selectedSemester, {
    semesterId: '1002',
    title: 'Summer 2027',
    saved: false,
    updatedAt: null,
  });
  assert.equal(unsyncedModel.courses.length, 0);
  assert.equal(unsyncedModel.orphanCached.length, 0);
  assert.equal(unsyncedModel.counts.courseCount, 0);
  assert.equal(unsyncedModel.counts.documentCount, 0);
  assert.equal(unsyncedModel.counts.cachedCount, 0);
  assert.equal(reconcileSelection(unsyncedModel, '1001:201:document:101'), null);

  const unsyncedHome = deriveHomeSummary(snapshot, unsyncedModel, [], NOW);
  assert.equal(unsyncedHome.isUnsyncedSelection, true);
  assert.equal(unsyncedHome.courseCount, 0);
  assert.equal(unsyncedHome.cachedCount, 0);
  assert.deepEqual(unsyncedHome.recentDocuments, []);

  // Switching back restores the exact synced semester catalog.
  const restored = buildLibraryModel(snapshot, '1001');
  assert.equal(restored.isUnsyncedSelection, false);
  assert.equal(restored.semester?.semesterId, '1001');
  assert.equal(restored.counts.courseCount, 2);
  assert.equal(restored.counts.cachedCount, 3);

  // Unknown stale ID falls back to the first saved semester.
  assert.equal(pickSemester(snapshot, '9999')?.semesterId, '1001');

  // With no saved semesters and discovered terms present, default selection (null)
  // resolves to the first discovered term as an explicit unsynced state (M2).
  const discoveredOnly = {
    ...snapshot,
    semesters: [],
    availableSemesters: [{ semesterId: '2001', title: 'Fall 2027' }],
  };
  const defaultUnsynced = buildLibraryModel(discoveredOnly, null);
  assert.equal(defaultUnsynced.isUnsyncedSelection, true);
  assert.equal(defaultUnsynced.semester, null);
  assert.deepEqual(defaultUnsynced.selectedSemester, {
    semesterId: '2001',
    title: 'Fall 2027',
    saved: false,
    updatedAt: null,
  });
  assert.equal(defaultUnsynced.orphanCached.length, 0);
  assert.equal(defaultUnsynced.counts.cachedCount, 0);
});

test('UI-04: file-type detection ignores numbered human titles and uses authoritative metadata', () => {
  assert.equal(extensionOf({ extension: null, fileName: null, title: '1.1' }), '');
  assert.equal(extensionOf({ extension: null, fileName: null, title: '1.2 VECTORS' }), '');
  assert.equal(extensionOf({ extension: null, fileName: null, title: '2.3 PROJECTION EXAMPLE' }), '');
  assert.equal(extensionOf({ extension: '2 vectors', fileName: null, title: 'bad' }), '');
  assert.equal(extensionOf({ extension: '1', fileName: null, title: 'bad' }), '');
  assert.equal(extensionOf({ extension: null, fileName: 'archive.7z', title: '1.2 Notes' }), '7z');
  assert.equal(extensionOf({ extension: 'DOCX', fileName: null, title: '1.3 Guide' }), 'docx');
  assert.equal(extensionOf({ extension: null, fileName: 'lecture.pdf', title: '1.1 Overview' }), 'pdf');

  const snapshot = sampleSnapshot();
  snapshot.semesters[0].courses[0].entries.push(
    { key: 'document:901', id: '901', kind: 'document', title: '1.1', parentKey: null, order: 10, contentType: 'link', downloadable: false, locked: false, fileName: null, extension: null, cachedDocumentId: null },
    { key: 'document:902', id: '902', kind: 'document', title: '1.2 VECTORS', parentKey: null, order: 11, contentType: 'link', downloadable: false, locked: false, fileName: null, extension: null, cachedDocumentId: null },
    { key: 'document:903', id: '903', kind: 'document', title: '2.3 PROJECTION EXAMPLE', parentKey: null, order: 12, contentType: 'file', downloadable: false, locked: true, fileName: null, extension: null, cachedDocumentId: null },
  );
  const model = buildLibraryModel(snapshot);
  assert.deepEqual(model.extensions, ['docx', 'md', 'pdf']);
  assert.equal(filterLibraryModel(model, { ext: '__unknown__' }).totalMatches, 4);
});

test('UI-05: activity messages translate MCP tool instructions to user-facing copy', () => {
  const snapshot = sampleSnapshot();
  snapshot.requests.push({
    requestId: 'r-mcp',
    kind: 'document',
    state: 'failed',
    courseId: '201',
    topicId: '102',
    key: 'document:102',
    title: 'Lab Notes',
    code: 'ACCESS_DENIED',
    error: 'Brightspace denied access to this document.',
    nextAction: 'Retry request_document with retry: true after resolving the error.',
    createdAt: NOW - 10_000,
    updatedAt: NOW - 10_000,
  });
  snapshot.requests.push({
    requestId: 'r-sync-mcp',
    kind: 'catalog-sync',
    scope: 'semester',
    semesterId: '1001',
    state: 'ready',
    nextAction: 'Use list_courses or search_catalog to inspect the refreshed catalog.',
    createdAt: NOW - 20_000,
    updatedAt: NOW - 20_000,
  });
  const model = buildLibraryModel(snapshot);
  const entries = projectActivity(snapshot, model, { paused: false, chromeConnected: false, now: NOW });
  for (const entry of entries) {
    assert.doesNotMatch(entry.nextAction || '', /request_document|request_assignment_attachment|request_catalog_sync|get_catalog_sync|list_courses|search_catalog|retry:\s*true|provider:demo/i);
    assert.doesNotMatch(entry.error || '', /request_document|request_assignment_attachment|request_catalog_sync|get_catalog_sync|list_courses|search_catalog|retry:\s*true|provider:demo/i);
  }
  assert.equal(userFacingError('NEEDS_LOGIN', 'raw', { isSync: false }), 'Sign into Brightspace in Chrome, then retry.');
  assert.equal(userFacingError('PAUSED', 'Model requests are paused in the extension.', { isSync: false }), 'Retrieval is paused. Resume retrieval to continue.');
  assert.match(sanitizeUserMessage('Call request_document with retry: true'), /^Check the details and retry\./);
  assert.match(sanitizeUserMessage('Retry with {"retry":true}'), /^Check the details and retry\./);
  assert.match(sanitizeUserMessage('Use {"provider":"demo"}'), /^Check the details and retry\./);
  assert.equal(sanitizeUserMessage('Brightspace returned HTTP 503.'), 'Brightspace returned HTTP 503.');
  assert.equal(
    userFacingNextAction({ kind: 'document', state: 'queued' }, { paused: true, chromeConnected: true }),
    'Retrieval is paused. Resume retrieval to continue.',
  );
  assert.equal(
    userFacingNextAction({ kind: 'document', state: 'queued' }, { paused: false, chromeConnected: false }),
    'Open Chrome to retrieve course files. This request is saved.',
  );
});

test('UI-06: code extension classifier separates monospace code from proportional prose', () => {
  assert.equal(isCodeExtension('py'), true);
  assert.equal(isCodeExtension('json'), true);
  assert.equal(isCodeExtension('csv'), true);
  assert.equal(isCodeExtension('docx'), false);
  assert.equal(isCodeExtension('pdf'), false);
  assert.equal(isCodeExtension('pptx'), false);
  assert.equal(isCodeExtension('md'), false);
  assert.equal(isCodeExtension('txt'), false);
});

test('HF-02: connection reconciliation prefers newer workspace status and rejects stale startup results', () => {
  const initial = { session: 'unknown', ownership: 'owned', version: '0.10.1.12', connectionState: 'disconnected' };
  const newerConnected = { connectionState: 'connected', version: '0.10.1.12', startedAt: 200 };
  assert.equal(reconcileConnectionState(initial, 100, newerConnected).connectionState, 'connected');

  // Genuine disconnect later also updates cleanly.
  const newerDisconnected = { connectionState: 'disconnected', version: '0.10.1.12', startedAt: 300 };
  assert.equal(
    reconcileConnectionState({ ...initial, connectionState: 'connected' }, 250, newerDisconnected).connectionState,
    'disconnected',
  );

  // Older workspace snapshot never overwrites a newer manual status check.
  const stale = { connectionState: 'disconnected', version: '0.10.1.12', startedAt: 50 };
  assert.equal(
    reconcileConnectionState({ ...initial, connectionState: 'connected' }, 150, stale).connectionState,
    'connected',
  );

  // Transient status error stays intact while a strictly newer snapshot restores Chrome state.
  const err = { error: 'Unavailable' };
  assert.deepEqual(reconcileConnectionState(err, 100, newerConnected), {
    error: 'Unavailable',
    connectionState: 'connected',
  });
  // Older or equal-time snapshot does not override a status error.
  assert.deepEqual(reconcileConnectionState(err, 250, newerConnected), err);
});

test('HF-04: repeated activity attempts keep unique IDs and concise distinguishing details', () => {
  const snapshot = sampleSnapshot();
  const docId = 'a'.repeat(64);
  snapshot.requests = [
    { requestId: 'req-1', kind: 'document', state: 'failed', documentId: docId, courseId: '201', topicId: '101', key: 'document:101', title: 'Syllabus', code: 'NETWORK_ERROR', error: 'Network failed.', createdAt: NOW - 120_000, updatedAt: NOW - 120_000 },
    { requestId: 'req-2', kind: 'document', state: 'failed', documentId: docId, courseId: '201', topicId: '101', key: 'document:101', title: 'Syllabus', code: 'ACCESS_DENIED', error: 'Denied.', createdAt: NOW - 60_000, updatedAt: NOW - 60_000 },
  ];
  const model = buildLibraryModel(snapshot);
  const entries = projectActivity(snapshot, model, { paused: false, now: NOW });
  assert.equal(entries.length, 2);
  assert.notEqual(entries[0].id, entries[1].id);
  assert.equal(entries[0].selectionId, entries[1].selectionId);
  assert.match(entries[0].detailText, /Network error · 2 min ago/);
  assert.match(entries[1].detailText, /Access denied · 1 min ago/);
});
