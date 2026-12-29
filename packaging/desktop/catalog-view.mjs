const MAX_COURSES = 200;
const MAX_ENTRIES = 50000;
const MAX_DISPLAYED_ENTRIES = 100;
const MAX_TITLE_CP = 80;
const ID_RE = /^[0-9]{1,24}$/;
const KEY_RE = /^(module|document):([0-9]{1,24})$/;
const CTRL_RE = /[\u0000-\u001F\u007F-\u009F]/;
const ISO_UTC_RE =
  /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.[0-9]{1,9})?Z$/;
const DOC_TYPES = new Set(['file', 'assignment', 'link']);
const FORBIDDEN_FAILED = ['coverage', 'lastScannedAt', 'entries'];

function fail() {
  throw new Error('Invalid catalog state');
}

function own(obj, key) {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function requireProviderAndTitle(obj) {
  if (own(obj, 'provider') !== 'demo') fail();
  const title = own(obj, 'title');
  if (typeof title !== 'string' || CTRL_RE.test(title) || title.trim().length === 0) fail();
  return title;
}

function requireId(obj, prop) {
  const id = own(obj, prop);
  if (typeof id !== 'string' || !ID_RE.test(id)) fail();
  return id;
}

function requireIsoUtc(obj, prop) {
  const value = own(obj, prop);
  const match = typeof value === 'string' ? ISO_UTC_RE.exec(value) : null;
  if (!match) fail();
  const [y, mo, d, h, mi, s] = match.slice(1).map(Number);
  if (mo < 1 || mo > 12 || h > 23 || mi > 59 || s > 59) fail();
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const maxDay =
    mo === 2 ? (leap ? 29 : 28) : mo === 4 || mo === 6 || mo === 9 || mo === 11 ? 30 : 31;
  if (d < 1 || d > maxDay) fail();
  return value;
}

function capTitle(value) {
  if (value.length <= MAX_TITLE_CP) return value;
  let count = 0;
  let index = 0;
  while (index < value.length && count < MAX_TITLE_CP) {
    index += value.codePointAt(index) > 0xffff ? 2 : 1;
    count += 1;
  }
  return index < value.length ? value.slice(0, index) : value;
}

function validateEntry(entry, seenKeys, moduleKeys, emit) {
  if (!isPlainObject(entry)) fail();
  const title = requireProviderAndTitle(entry);
  const key = own(entry, 'key');
  const match = typeof key === 'string' ? KEY_RE.exec(key) : null;
  if (!match) fail();
  const [, kind, id] = match;
  if (own(entry, 'kind') !== kind || own(entry, 'id') !== id) fail();
  if (seenKeys.has(key)) fail();
  const contentType = own(entry, 'contentType');
  if (kind === 'module' ? contentType !== 'module' : !DOC_TYPES.has(contentType)) fail();
  const parentKey = own(entry, 'parentKey');
  if (parentKey !== null && (typeof parentKey !== 'string' || !moduleKeys.has(parentKey))) fail();
  seenKeys.add(key);
  if (kind === 'module') moduleKeys.add(key);
  return emit ? Object.freeze({ key, title: capTitle(title), parentKey, contentType }) : null;
}

function validateCourse(course, seenCourseIds, budget) {
  if (!isPlainObject(course)) fail();
  const courseId = requireId(course, 'courseId');
  if (seenCourseIds.has(courseId)) fail();
  seenCourseIds.add(courseId);
  const title = requireProviderAndTitle(course);
  const status = own(course, 'status');
  if (status === 'failed') {
    if (typeof own(course, 'error') !== 'string') fail();
    // A failed refresh can retain a previously verified outline in the vault.
    if (own(course, 'stale') !== true) {
      if (FORBIDDEN_FAILED.some((key) => Object.hasOwn(course, key))) fail();
      return budget.emit
        ? Object.freeze({
            courseId,
            title: capTitle(title),
            status,
            entryCount: 0,
            entries: Object.freeze([]),
          })
        : null;
    }
  }
  if (!['complete', 'failed'].includes(status) || own(course, 'coverage') !== 'full-toc') fail();
  requireIsoUtc(course, 'lastScannedAt');
  const rawEntries = own(course, 'entries');
  if (!Array.isArray(rawEntries) || rawEntries.length > MAX_ENTRIES - budget.total) fail();
  budget.total += rawEntries.length;
  const seenKeys = new Set();
  const moduleKeys = new Set();
  const entries = [];
  for (let i = 0; i < rawEntries.length; i += 1) {
    if (!Object.hasOwn(rawEntries, i)) fail();
    const emit = budget.emit && budget.remaining > 0;
    const projected = validateEntry(rawEntries[i], seenKeys, moduleKeys, emit);
    if (emit) {
      entries.push(projected);
      budget.remaining -= 1;
    }
  }
  return budget.emit
    ? Object.freeze({
        courseId,
        title: capTitle(title),
        status,
        entryCount: rawEntries.length,
        entries: Object.freeze(entries),
      })
    : null;
}

function validateSemester(semester, seenSemesterIds, emit) {
  if (!isPlainObject(semester)) fail();
  const semesterId = requireId(semester, 'semesterId');
  if (seenSemesterIds.has(semesterId)) fail();
  seenSemesterIds.add(semesterId);
  const title = requireProviderAndTitle(semester);
  const updatedAt = requireIsoUtc(semester, 'updatedAt');
  const rawCourses = own(semester, 'courses');
  if (!Array.isArray(rawCourses) || !rawCourses.length || rawCourses.length > MAX_COURSES) fail();
  const seenCourseIds = new Set();
  const budget = { emit, remaining: emit ? MAX_DISPLAYED_ENTRIES : 0, total: 0 };
  const courses = [];
  let complete = 0;
  for (let i = 0; i < rawCourses.length; i += 1) {
    if (!Object.hasOwn(rawCourses, i)) fail();
    const projected = validateCourse(rawCourses[i], seenCourseIds, budget);
    if (emit) {
      if (projected.status === 'complete') complete++;
      courses.push(projected);
    }
  }
  return emit
    ? Object.freeze({
        semesterId,
        title: capTitle(title),
        updatedAt,
        complete,
        entryCount: budget.total,
        courses: Object.freeze(courses),
      })
    : null;
}

export function projectCatalog(state) {
  if (!isPlainObject(state) || own(state, 'version') !== 1) fail();
  const semesters = own(state, 'semesters');
  if (!Array.isArray(semesters)) fail();
  if (semesters.length === 0) return null;
  const seenSemesterIds = new Set();
  let last = null;
  for (let i = 0; i < semesters.length; i += 1) {
    if (!Object.hasOwn(semesters, i)) fail();
    last = validateSemester(semesters[i], seenSemesterIds, i === semesters.length - 1);
  }
  return last;
}
