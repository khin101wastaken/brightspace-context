import test from 'node:test';
import assert from 'node:assert/strict';
import {
  catalog,
  search,
  events,
  activity,
  target,
} from '../packaging/desktop/src/workspace.mjs';

const CATALOG_FIELDS = ['id', 'name', 'course', 'module', 'size', 'when'];
const EVENT_FIELDS = [
  'id',
  'label',
  'day',
  'status',
  'fileId',
  'when',
  'steps',
  'duration',
  'source',
];
const ALLOWED_DAYS = new Set(['Today', 'Yesterday', 'Earlier']);
const ALLOWED_STATUSES = new Set(['In progress', 'Completed', 'Failed']);
const REST_COURSES = new Set(['Design History', 'Psychology', 'Calculus']);
const FIRST_FIVE = [
  { id: 'pdf', name: 'Lecture 4.pdf', course: 'Computer Networks', size: '2.4 MB' },
  { id: 'slides', name: 'Week 6.pptx', course: 'Computer Networks', size: '8.1 MB' },
  { id: 'doc', name: 'Reading list.docx', course: 'Computer Networks', size: '86 KB' },
  { id: 'lab', name: 'Lab 3.ipynb', course: 'Data Science', size: '234 KB' },
  { id: 'csv', name: 'Sample data.csv', course: 'Data Science', size: '1.2 MB' },
];
const BAD_NON_STRINGS = [null, 123, true, {}, []];

const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;
const extOf = (name) => name.slice(name.lastIndexOf('.') + 1).toLowerCase();
const filterCatalog = (query = '', ext = '') => {
  const q = query.trim().toLowerCase();
  const e = ext.toLowerCase();
  return catalog.filter((item) => {
    const matchQuery =
      !q ||
      item.name.toLowerCase().includes(q) ||
      item.course.toLowerCase().includes(q);
    const matchExt = !e || extOf(item.name) === e;
    return matchQuery && matchExt;
  });
};

test('catalog is frozen with expected 24 items and courses', () => {
  assert.equal(Array.isArray(catalog), true);
  assert.equal(Object.isFrozen(catalog), true);
  assert.equal(catalog.length, 24);

  const ids = new Set();
  for (const item of catalog) {
    assert.equal(Object.isFrozen(item), true);
    for (const field of CATALOG_FIELDS) {
      assert.equal(isNonEmptyString(item[field]), true, `catalog item missing ${field}`);
    }
    assert.equal(ids.has(item.id), false, `duplicate catalog id: ${item.id}`);
    ids.add(item.id);

    const dot = item.name.lastIndexOf('.');
    assert.equal(dot > 0 && dot < item.name.length - 1, true, `expected dotted name: ${item.name}`);
  }
  assert.equal(ids.size, 24);

  for (const [index, expected] of FIRST_FIVE.entries()) {
    const item = catalog[index];
    assert.equal(item.id, expected.id);
    assert.equal(item.name, expected.name);
    assert.equal(item.course, expected.course);
    assert.equal(item.size, expected.size);
  }

  const rest = catalog.slice(5);
  assert.equal(rest.length, 19);
  const seenRestCourses = new Set();
  for (const item of rest) {
    assert.equal(REST_COURSES.has(item.course), true, `unexpected course: ${item.course}`);
    seenRestCourses.add(item.course);
  }
  assert.deepEqual(seenRestCourses, REST_COURSES);
});

test('search returns copies for empty queries and filters by trimmed query and exact ext', () => {
  for (const result of [
    search(),
    search(''),
    search('   \t\n  '),
    search('', ''),
    search('   ', ''),
  ]) {
    assert.notEqual(result, catalog);
    assert.deepEqual(result, catalog);
    assert.equal(result.length, 24);
  }
  assert.notEqual(search(''), search(''));

  const byName = search('  lEcTuRe 4.pDf  ');
  assert.deepEqual(byName, filterCatalog('lecture 4.pdf'));
  assert.equal(byName.includes(catalog[0]), true);

  const byCourse = search('  dAtA sCiEnCe  ');
  assert.deepEqual(byCourse, filterCatalog('data science'));
  assert.equal(byCourse.includes(catalog[3]), true);
  assert.equal(byCourse.includes(catalog[4]), true);

  const byRestCourse = search('  cAlCuLuS  ');
  assert.ok(byRestCourse.length > 0);
  assert.deepEqual(byRestCourse, filterCatalog('calculus'));

  for (const [ext, expectedItem] of [
    ['PDF', catalog[0]],
    ['csv', catalog[4]],
    ['IpYnB', catalog[3]],
  ]) {
    const result = search('', ext);
    assert.deepEqual(result, filterCatalog('', ext));
    assert.equal(result.includes(expectedItem), true);
  }

  const knownExts = new Set(catalog.map((item) => extOf(item.name)));
  const partialExt = ['pd', 'ipyn', 'pp', 'do', 'cs'].find((ext) => !knownExts.has(ext));
  assert.ok(partialExt);

  for (const badExt of ['.pdf', '.CSV', partialExt, ...BAD_NON_STRINGS]) {
    assert.deepEqual(search('', badExt), []);
  }

  const networksPdf = search('  cOmPuTeR nEtWoRkS  ', 'PDF');
  assert.deepEqual(networksPdf, filterCatalog('computer networks', 'pdf'));
  assert.equal(networksPdf.includes(catalog[0]), true);
  assert.equal(networksPdf.includes(catalog[1]), false);
  assert.equal(networksPdf.includes(catalog[2]), false);

  const dataCsv = search('  dAtA sCiEnCe  ', 'CSV');
  assert.deepEqual(dataCsv, filterCatalog('data science', 'csv'));
  assert.equal(dataCsv.includes(catalog[4]), true);
  assert.equal(dataCsv.includes(catalog[3]), false);

  assert.deepEqual(search('Lecture 4.pdf', 'csv'), []);
  assert.deepEqual(search('nonexistent-query-xyz', 'pdf'), []);
});

test('events are frozen with required fields and expected 7 entries', () => {
  assert.equal(Array.isArray(events), true);
  assert.equal(Object.isFrozen(events), true);
  assert.equal(events.length, 7);

  const ids = new Set();
  for (const ev of events) {
    assert.equal(Object.isFrozen(ev), true);
    for (const field of EVENT_FIELDS) {
      assert.equal(Object.hasOwn(ev, field), true, `event missing ${field}`);
    }
    assert.equal(isNonEmptyString(ev.id), true);
    assert.equal(ids.has(ev.id), false, `duplicate event id: ${ev.id}`);
    ids.add(ev.id);

    assert.equal(isNonEmptyString(ev.label), true);
    assert.equal(isNonEmptyString(ev.when), true);
    assert.equal(ALLOWED_DAYS.has(ev.day), true, `unexpected day: ${ev.day}`);
    assert.equal(ALLOWED_STATUSES.has(ev.status), true, `unexpected status: ${ev.status}`);
    assert.equal(ev.fileId === null || isNonEmptyString(ev.fileId), true);
    assert.equal(Array.isArray(ev.steps), true);
    assert.equal(Object.isFrozen(ev.steps), true);
    assert.equal(ev.steps.every(isNonEmptyString), true);
    assert.equal(ev.duration === null || typeof ev.duration === 'string', true);
    assert.equal(ev.source === null || typeof ev.source === 'string', true);
  }
  assert.equal(ids.size, 7);

  assert.equal(events[0].day, 'Today');
  assert.equal(events[0].status, 'In progress');
  assert.equal(events[0].label.includes('Week 7.pptx'), true);
  assert.equal(events[0].label.includes('62%'), true);
  assert.equal(events[0].fileId, null);

  assert.equal(events[1].day, 'Today');
  assert.equal(events[1].status, 'Completed');
  assert.equal(events[1].label.includes('Fall 2026'), true);
  assert.equal(events[1].fileId, null);

  assert.equal(events[2].day, 'Today');
  assert.equal(events[2].status, 'Completed');
  assert.equal(events[2].fileId, 'lab');

  assert.equal(events[3].id, 'pdf');
  assert.equal(events[3].day, 'Today');
  assert.equal(events[3].status, 'Completed');
  assert.equal(events[3].label, 'Read Lecture 4.pdf');
  assert.equal(events[3].fileId, 'pdf');
  assert.deepEqual(events[3].steps, [
    'Found in cache',
    'Decrypted in memory',
    'Sent to Codex',
  ]);
  assert.equal(events[3].duration, '842 ms');
  assert.equal(events[3].source, 'Local cache');

  assert.equal(events[4].day, 'Yesterday');
  assert.equal(events[4].status, 'Completed');
  assert.equal(events[4].fileId, 'slides');

  assert.equal(events[5].day, 'Yesterday');
  assert.equal(events[5].status, 'Completed');
  assert.equal(events[5].fileId, 'doc');

  assert.equal(events[6].day, 'Earlier');
  assert.equal(events[6].status, 'Failed');
  assert.equal(events[6].fileId, null);
});

test('activity returns copies for All/default, filters by status, and rejects bad inputs', () => {
  const allDefault = activity();
  const allExplicit = activity('All');
  assert.notEqual(allDefault, events);
  assert.notEqual(allExplicit, events);
  assert.notEqual(allDefault, allExplicit);
  assert.deepEqual(allDefault, events);
  assert.deepEqual(allExplicit, events);

  for (const status of ALLOWED_STATUSES) {
    const expected = events.filter((ev) => ev.status === status);
    assert.ok(expected.length > 0);
    assert.deepEqual(activity(status), expected);
  }

  for (const bad of [
    '',
    '   ',
    'Unknown',
    'all',
    'completed',
    'in progress',
    'failed',
    ...BAD_NON_STRINGS,
  ]) {
    assert.deepEqual(activity(bad), []);
  }
});

test('target resolves event fileId to exact catalog item or null with no fake links', () => {
  const filesById = new Map(catalog.map((file) => [file.id, file]));

  for (const ev of events) {
    if (ev.fileId === null) {
      assert.equal(target(ev.id), null);
    } else {
      assert.equal(filesById.has(ev.fileId), true, `fake link on event ${ev.id}`);
      assert.equal(target(ev.id), filesById.get(ev.fileId));
    }
  }

  for (const bad of [
    undefined,
    '',
    '   ',
    'missing-event',
    'csv',
    ...BAD_NON_STRINGS,
  ]) {
    assert.equal(target(bad), null);
  }
});
