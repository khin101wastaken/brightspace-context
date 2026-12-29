import test from 'node:test';
import assert from 'node:assert/strict';
import { projectCatalog } from '../packaging/desktop/catalog-view.mjs';

const ISO = '2026-01-15T12:00:00.000Z';
const entry = (o = {}) => ({
  provider: 'demo',
  kind: 'module',
  id: '1',
  key: 'module:1',
  parentKey: null,
  title: 'Module 1',
  contentType: 'module',
  ...o,
});
const doc = (id, parentKey = 'module:1', o = {}) =>
  entry({
    kind: 'document',
    id: String(id),
    key: `document:${id}`,
    parentKey,
    title: `Doc ${id}`,
    contentType: 'file',
    ...o,
  });
const course = (o = {}) => ({
  provider: 'demo',
  courseId: '101',
  title: 'Course 101',
  status: 'complete',
  coverage: 'full-toc',
  lastScannedAt: ISO,
  entries: [entry()],
  ...o,
});
const failed = (o = {}) => ({
  provider: 'demo',
  courseId: '102',
  title: 'Course 102',
  status: 'failed',
  error: 'SECRET_FAILED_ERROR',
  ...o,
});
const sem = (o = {}) => ({
  provider: 'demo',
  semesterId: '202601',
  title: 'Spring 2026',
  updatedAt: ISO,
  courses: [course()],
  ...o,
});
const cat = (semesters = [sem()], version = 1) => ({ version, semesters });
const omit = (obj, key) => {
  const copy = { ...obj };
  delete copy[key];
  return copy;
};

const walk = (v, fn) => {
  if (!v || typeof v !== 'object') return;
  fn(v);
  for (const c of Object.values(v)) walk(c, fn);
};
const findCourses = (root) => {
  let found = null;
  walk(root, (n) => {
    if (!found && Array.isArray(n) && n.some((x) => x && typeof x === 'object' && 'courseId' in x))
      found = n;
  });
  return found;
};
const noLoneSurrogates = (s) =>
  !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);
const countValues = (obj) => {
  const vals = [];
  walk(obj, (n) => {
    if (Array.isArray(n)) return;
    for (const [k, v] of Object.entries(n))
      if (/count|total|entries/i.test(k) && typeof v === 'number') vals.push(v);
  });
  return vals;
};

let genericMsg = null;
const assertThrowsGeneric = (label, input, secrets = []) => {
  assert.throws(
    () => projectCatalog(input),
    (err) => {
      assert.ok(
        err instanceof Error && typeof err.message === 'string' && err.message.length > 0,
        label,
      );
      if (genericMsg === null) genericMsg = err.message;
      else assert.equal(err.message, genericMsg, `${label}: expected fixed generic Error`);
      for (const s of secrets)
        assert.equal(err.message.includes(s), false, `${label}: leaked ${s}`);
      return true;
    },
  );
};

test('empty semesters returns null', () => {
  assert.equal(projectCatalog(cat([])), null);
});

test('multiple semesters picks last (not newest) and validates all', () => {
  const newer = sem({
    semesterId: '202609',
    title: 'Fall 2026',
    updatedAt: '2026-09-01T00:00:00.000Z',
  });
  const older = sem({
    semesterId: '202601',
    title: 'Spring 2026',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
  const json = JSON.stringify(projectCatalog(cat([newer, older])));
  assert.ok(json.includes('202601') && json.includes('Spring 2026'));
  assert.equal(json.includes('202609') || json.includes('Fall 2026'), false);
  assertThrowsGeneric(
    'invalid earlier semester',
    cat([sem({ provider: 'SECRET_BAD', semesterId: '1' }), older]),
    ['SECRET_BAD'],
  );
});

test('partial semester counts only complete courses, failed empty/0', () => {
  const entries = [
    entry({ id: '1', key: 'module:1', contentType: 'module' }),
    doc(2, 'module:1', { contentType: 'file' }),
    doc(3, 'module:1', { contentType: 'assignment' }),
    doc(4, 'module:1', { contentType: 'link' }),
  ];
  const out = projectCatalog(cat([sem({ courses: [course({ entries }), failed()] })]));
  const courses = findCourses(out);
  assert.equal(courses.length, 2);
  const good = courses.find((c) => c.courseId === '101');
  const bad = courses.find((c) => c.courseId === '102');
  assert.equal(out.complete, 1);
  assert.ok(countValues(good).includes(4) && countValues(out).includes(4));
  assert.deepEqual(bad.entries, []);
  const badCounts = countValues(bad);
  assert.ok(badCounts.length > 0 && badCounts.every((v) => v === 0));
});

test('exact output keys only, stripping URLs, errors, and credentials', () => {
  const clean = projectCatalog(
    cat([sem({ courses: [course({ entries: [entry(), doc(2)] }), failed()] })]),
  );
  const junk = {
    url: 'https://evil.example/SECRET_URL',
    href: 'https://evil.example/SECRET_HREF',
    downloadUrl: 'https://evil.example/SECRET_DL',
    token: 'SECRET_TOKEN',
    password: 'SECRET_PASS',
    secret: 'SECRET_SECRET',
    credentials: { apiKey: 'SECRET_KEY' },
    cookie: 'SECRET_COOKIE',
    authorization: 'Bearer SECRET_AUTH',
    extra: 'SECRET_EXTRA',
  };
  const polluted = projectCatalog({
    ...cat([
      sem({
        ...junk,
        courses: [
          course({
            ...junk,
            error: 'SECRET_ERR',
            entries: [entry(junk), doc(2, 'module:1', junk)],
          }),
          failed({ ...junk, error: 'SECRET_FAILED_ERR' }),
        ],
      }),
    ]),
    ...junk,
    error: 'SECRET_ROOT_ERR',
  });
  assert.deepEqual(polluted, clean);
  const json = JSON.stringify(polluted);
  for (const s of ['SECRET_', 'https://', 'Bearer ']) assert.equal(json.includes(s), false);
  const forbidden = new Set([
    'url',
    'href',
    'downloadUrl',
    'error',
    'stack',
    'token',
    'password',
    'secret',
    'credentials',
    'cookie',
    'authorization',
    'extra',
  ]);
  walk(polluted, (n) => {
    if (!Array.isArray(n)) for (const k of Object.keys(n)) assert.equal(forbidden.has(k), false, k);
  });
});

test('rejects invalid input shapes, rules, and nesting with fixed generic Error', () => {
  const id24 = '1'.repeat(24);
  assert.ok(
    projectCatalog(
      cat([
        sem({
          semesterId: id24,
          courses: [
            course({ courseId: id24, entries: [entry({ id: id24, key: `module:${id24}` })] }),
          ],
        }),
      ]),
    ),
  );
  const badCases = [
    ['null', null],
    ['undef', undefined],
    ['str', 'SECRET_STR'],
    ['arr', []],
    ['empty', {}],
    ['bad sems', { version: 1, semesters: 'SECRET_SEM' }],
    ['null sem', cat([null])],
    ['bad courses', cat([sem({ courses: 'SECRET_C' })])],
    ['null course', cat([sem({ courses: [null] })])],
    ['bad entries', cat([sem({ courses: [course({ entries: 'SECRET_E' })] })])],
    ['null entry', cat([sem({ courses: [course({ entries: [null] })] })])],
    ['v0', cat([], 0)],
    ['v2', cat([], 2)],
    ['vStr', cat([], '1')],
    ['no v', { semesters: [] }],
    ['sem prov', cat([sem({ provider: 'SECRET_P' })])],
    ['sem no prov', cat([omit(sem(), 'provider')])],
    ['c prov', cat([sem({ courses: [course({ provider: 'SECRET_P' })] })])],
    ['fc prov', cat([sem({ courses: [failed({ provider: 'SECRET_P' })] })])],
    ['e prov', cat([sem({ courses: [course({ entries: [entry({ provider: 'SECRET_P' })] })] })])],
    ['e no prov', cat([sem({ courses: [course({ entries: [omit(entry(), 'provider')] })] })])],
    ['semId str', cat([sem({ semesterId: 'SECRET_ID' })])],
    ['semId empty', cat([sem({ semesterId: '' })])],
    ['semId 25', cat([sem({ semesterId: '1'.repeat(25) })])],
    ['semId num', cat([sem({ semesterId: 202601 })])],
    ['cId alpha', cat([sem({ courses: [course({ courseId: '10a' })] })])],
    ['cId neg', cat([sem({ courses: [course({ courseId: '-1' })] })])],
    ['cId 25', cat([sem({ courses: [course({ courseId: '2'.repeat(25) })] })])],
    [
      'eId alpha',
      cat([
        sem({
          courses: [course({ entries: [entry({ id: 'SECRET_E', key: 'module:SECRET_E' })] })],
        }),
      ]),
    ],
    [
      'eId 25',
      cat([
        sem({
          courses: [
            course({ entries: [entry({ id: '3'.repeat(25), key: `module:${'3'.repeat(25)}` })] }),
          ],
        }),
      ]),
    ],
    ['dup sem', cat([sem(), sem()])],
    ['dup course', cat([sem({ courses: [course(), course()] })])],
    ['dup key', cat([sem({ courses: [course({ entries: [entry(), entry()] })] })])],
    [
      'bad key kind',
      cat([sem({ courses: [course({ entries: [entry({ key: 'document:1' })] })] })]),
    ],
    ['bad key id', cat([sem({ courses: [course({ entries: [entry({ key: 'module:999' })] })] })])],
    ['bad key str', cat([sem({ courses: [course({ entries: [entry({ key: 'SECRET_K' })] })] })])],
    [
      'bad ct',
      cat([sem({ courses: [course({ entries: [entry({ contentType: 'SECRET_CT' })] })] })]),
    ],
    ['empty ct', cat([sem({ courses: [course({ entries: [entry({ contentType: '' })] })] })])],
    ['bad upd', cat([sem({ updatedAt: 'SECRET_D' })])],
    ['upd day', cat([sem({ updatedAt: '2026-02-30T00:00:00.000Z' })])],
    ['upd short', cat([sem({ updatedAt: '2026-01-15' })])],
    ['bad scan', cat([sem({ courses: [course({ lastScannedAt: 'SECRET_S' })] })])],
    ['scan space', cat([sem({ courses: [course({ lastScannedAt: '2026-01-15 12:00:00' })] })])],
    ['sem blank', cat([sem({ title: '   ' })])],
    ['sem ctrl', cat([sem({ title: 'SECRET\x00T' })])],
    ['c blank', cat([sem({ courses: [course({ title: '\t\n' })] })])],
    ['c ctrl', cat([sem({ courses: [course({ title: 'SECRET\x1fT' })] })])],
    ['e blank', cat([sem({ courses: [course({ entries: [entry({ title: '' })] })] })])],
    ['e ctrl', cat([sem({ courses: [course({ entries: [entry({ title: 'SECRET\x7fT' })] })] })])],
    ['failed entries', cat([sem({ courses: [failed({ entries: [] })] })])],
    ['failed cov', cat([sem({ courses: [failed({ coverage: 'full-toc' })] })])],
    ['failed scan', cat([sem({ courses: [failed({ lastScannedAt: ISO })] })])],
    ['failed no err', cat([sem({ courses: [omit(failed(), 'error')] })])],
    ['bad status', cat([sem({ courses: [course({ status: 'partial' })] })])],
    ['bad cov', cat([sem({ courses: [course({ coverage: 'partial' })] })])],
    ['nest missing', cat([sem({ courses: [course({ entries: [doc(2, 'module:999')] })] })])],
    [
      'nest forward',
      cat([
        sem({
          courses: [course({ entries: [doc(2, 'module:3'), entry({ id: '3', key: 'module:3' })] })],
        }),
      ]),
    ],
    [
      'nest self',
      cat([sem({ courses: [course({ entries: [entry({ parentKey: 'module:1' })] })] })]),
    ],
    [
      'nest doc',
      cat([sem({ courses: [course({ entries: [doc(1, null), doc(2, 'document:1')] })] })]),
    ],
    [
      'nest cross',
      cat([
        sem({
          courses: [
            course({ courseId: '101', entries: [entry()] }),
            course({ courseId: '102', entries: [doc(2, 'module:1')] }),
          ],
        }),
      ]),
    ],
  ];
  const secrets = [
    'SECRET',
    '1'.repeat(25),
    '2'.repeat(25),
    '3'.repeat(25),
    'module:999',
    '2026-02-30',
  ];
  for (const [label, input] of badCases) assertThrowsGeneric(label, input, secrets);
});

test('enforces 200/201 course and 50000/50001 entry limits', () => {
  const build = (nCourses, extra = 0) =>
    cat([
      sem({
        courses: Array.from({ length: nCourses }, (_, i) =>
          course({
            courseId: String(i + 1),
            entries: [
              entry(),
              ...Array.from({ length: 249 + (i === nCourses - 1 ? extra : 0) }, (__, j) =>
                doc(j + 2),
              ),
            ],
          }),
        ),
      }),
    ]);
  assert.equal(findCourses(projectCatalog(build(200))).length, 200);
  const c201 = cat([
    sem({ courses: Array.from({ length: 201 }, (_, i) => course({ courseId: String(i + 1) })) }),
  ]);
  assertThrowsGeneric('201 courses', c201);
  assertThrowsGeneric('50001 entries', build(200, 1));
});

test('100-entry cap keeps all course headers and full counts', () => {
  const big = [entry(), ...Array.from({ length: 119 }, (_, i) => doc(i + 2))];
  const out = projectCatalog(
    cat([
      sem({
        courses: [
          course({ courseId: '101', entries: big }),
          course({ courseId: '102', entries: [entry(), doc(2)] }),
        ],
      }),
    ]),
  );
  const courses = findCourses(out);
  assert.deepEqual(
    courses.map((c) => c.courseId),
    ['101', '102'],
  );
  assert.equal(courses[0].entries.length, 100);
  assert.equal(courses[1].entries.length, 0);
  assert.ok(countValues(courses[0]).includes(120) && countValues(out).includes(122));
});

test('truncates titles at 80 Unicode code points without splitting emoji', () => {
  const exact = '🚀'.repeat(80);
  const over = 'a' + '🚀'.repeat(85);
  const entries = findCourses(
    projectCatalog(
      cat([
        sem({
          courses: [
            course({ entries: [entry({ title: exact }), doc(2, 'module:1', { title: over })] }),
          ],
        }),
      ]),
    ),
  )[0].entries;
  assert.equal(entries[0].title, exact);
  const t = entries[1].title;
  const len = [...t].length;
  assert.ok(noLoneSurrogates(t) && len === 80 && t.includes('🚀'.repeat(78)));
});

test('failed refresh retains the last verified outline without counting it as complete', () => {
  const stale = { ...course(), ...failed(), stale: true };
  const out = projectCatalog(cat([sem({ courses: [stale] })]));
  assert.equal(out.complete, 0);
  assert.equal(out.courses[0].entries[0].title, 'Module 1');
  assert.equal(out.courses[0].status, 'failed');
  assert.equal(JSON.stringify(out).includes('SECRET'), false);
});

test('returns deep-frozen output isolated from input mutation', () => {
  const input = cat([sem({ courses: [course({ entries: [entry(), doc(2)] }), failed()] })]);
  const out = projectCatalog(input);
  const before = JSON.stringify(out);
  walk(out, (n) => assert.equal(Object.isFrozen(n), true));
  const k = Object.keys(out)[0];
  assert.throws(() => {
    out[k] = 'mutated';
  }, TypeError);
  input.semesters[0].courses[0].entries[0].title = 'Changed';
  assert.equal(JSON.stringify(out), before);
});
