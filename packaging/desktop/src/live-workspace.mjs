import { searchOutline } from '../../../extension/search-highlight.js';

export const ACTIVITY_FILTERS = Object.freeze([
  'All',
  'Queued',
  'Retrieving',
  'Completed',
  'Failed',
  'Waiting for auth',
  'Paused',
]);

export const LIBRARY_STATUS_FILTERS = Object.freeze([
  { value: 'all', label: 'All items' },
  { value: 'cached', label: 'Cached' },
  { value: 'uncached', label: 'Uncached' },
  { value: 'unsupported', label: 'Unavailable' },
]);

export function extensionOf(item) {
  if (!item) return '';
  if (typeof item.extension === 'string' && item.extension.trim()) {
    return item.extension.trim().toLowerCase();
  }
  const source = typeof item.fileName === 'string' && item.fileName ? item.fileName : item.title || item.name || '';
  const dot = source.lastIndexOf('.');
  return dot > 0 && dot < source.length - 1 ? source.slice(dot + 1).toLowerCase() : '';
}

export function formatBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return 'Unavailable';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function toTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

export function formatRelativeTime(value, now = Date.now()) {
  const ts = toTimestamp(value);
  if (ts === null) return 'Unavailable';
  const diffMs = Math.max(0, now - ts);
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin} min ago`;
  const diffHr = Math.floor(diffMin / 60);
  const nowDay = new Date(now);
  const tsDay = new Date(ts);
  const sameDay =
    nowDay.getFullYear() === tsDay.getFullYear() &&
    nowDay.getMonth() === tsDay.getMonth() &&
    nowDay.getDate() === tsDay.getDate();
  if (sameDay) return `${diffHr} hr ago`;
  const yesterday = new Date(nowDay.getFullYear(), nowDay.getMonth(), nowDay.getDate() - 1);
  if (
    yesterday.getFullYear() === tsDay.getFullYear() &&
    yesterday.getMonth() === tsDay.getMonth() &&
    yesterday.getDate() === tsDay.getDate()
  ) {
    return 'Yesterday';
  }
  return tsDay.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function formatDateTime(value) {
  const ts = toTimestamp(value);
  if (ts === null) return 'Unavailable';
  return new Date(ts).toLocaleString();
}

export function dayBucket(value, now = Date.now()) {
  const ts = toTimestamp(value);
  if (ts === null) return 'Earlier';
  const nowDay = new Date(now);
  const tsDay = new Date(ts);
  const todayStart = new Date(nowDay.getFullYear(), nowDay.getMonth(), nowDay.getDate()).getTime();
  const yesterdayStart = new Date(nowDay.getFullYear(), nowDay.getMonth(), nowDay.getDate() - 1).getTime();
  if (ts >= todayStart) return 'Today';
  if (ts >= yesterdayStart) return 'Yesterday';
  return 'Earlier';
}

export function pickSemester(snapshot, preferredSemesterId = null) {
  const semesters = Array.isArray(snapshot?.semesters) ? snapshot.semesters : [];
  if (!semesters.length) return null;
  if (preferredSemesterId) {
    const match = semesters.find((s) => s.semesterId === preferredSemesterId);
    if (match) return match;
  }
  return semesters[0];
}

function buildModulePath(entry, byKey) {
  const path = [];
  const visited = new Set([entry.key]);
  let parent = entry.parentKey ? byKey.get(entry.parentKey) : null;
  while (parent && !visited.has(parent.key)) {
    visited.add(parent.key);
    path.unshift(parent.title);
    parent = parent.parentKey ? byKey.get(parent.parentKey) : null;
  }
  return path;
}

function buildAncestorKeys(entry, byKey) {
  const keys = [];
  const visited = new Set([entry.key]);
  let parent = entry.parentKey ? byKey.get(entry.parentKey) : null;
  while (parent && !visited.has(parent.key)) {
    visited.add(parent.key);
    keys.unshift(parent.key);
    parent = parent.parentKey ? byKey.get(parent.parentKey) : null;
  }
  return keys;
}

/**
 * @param {any} snapshot
 * @param {string | null} [preferredSemesterId]
 */
export function buildLibraryModel(snapshot, preferredSemesterId = null) {
  const semester = pickSemester(snapshot, preferredSemesterId);
  const cachedDocuments = Array.isArray(snapshot?.cachedDocuments) ? snapshot.cachedDocuments : [];
  const cachedById = new Map(cachedDocuments.map((doc) => [doc.id, doc]));
  const matchedCachedIds = new Set();
  const allItemsById = new Map();
  const cachedIdToSelection = new Map();
  const courseKeyToSelection = new Map();
  const coursesById = new Map();
  const modulesById = new Map();
  const courses = [];
  let documentCount = 0;

  for (const course of semester?.courses || []) {
    const rawEntries = Array.isArray(course.entries) ? course.entries : [];
    const byKey = new Map(rawEntries.map((entry) => [entry.key, entry]));
    const items = [];
    const itemByKey = new Map();

    for (const entry of rawEntries) {
      const modulePath = buildModulePath(entry, byKey);
      const ancestorKeys = buildAncestorKeys(entry, byKey);
      const selectionId = `${semester.semesterId}:${course.courseId}:${entry.key}`;
      const ancestorModuleIds = ancestorKeys.map((k) => `${semester.semesterId}:${course.courseId}:${k}`);
      if (entry.kind === 'module') {
        const mod = {
          selectionId,
          key: entry.key,
          id: entry.id,
          kind: 'module',
          title: entry.title,
          parentKey: entry.parentKey ?? null,
          order: entry.order ?? 0,
          courseId: course.courseId,
          courseTitle: course.title,
          modulePath,
          ancestorModuleIds,
          hasDescription: Boolean(entry.hasDescription),
          descriptionStatus: entry.descriptionStatus || 'not_synced',
          sourcePathUrl: entry.sourcePathUrl || null,
        };
        modulesById.set(selectionId, mod);
        itemByKey.set(entry.key, mod);
        items.push(mod);
      } else {
        documentCount += 1;
        const cached = entry.cachedDocumentId ? cachedById.get(entry.cachedDocumentId) : null;
        if (cached) matchedCachedIds.add(cached.id);
        const availability = cached
          ? 'cached'
          : entry.downloadable && !entry.locked
            ? 'uncached'
            : 'unsupported';
        const doc = {
          selectionId,
          key: entry.key,
          id: entry.id,
          kind: 'document',
          title: entry.title,
          name: cached?.fileName || entry.fileName || entry.title,
          fileName: cached?.fileName || entry.fileName || null,
          parentKey: entry.parentKey ?? null,
          order: entry.order ?? 0,
          courseId: course.courseId,
          courseTitle: course.title,
          modulePath,
          moduleLabel: modulePath.length ? modulePath.join(' › ') : 'Course root',
          ancestorModuleIds,
          contentType: entry.contentType,
          locked: entry.locked === true,
          downloadable: entry.downloadable === true,
          availability,
          cachedDocumentId: cached?.id ?? null,
          cacheFresh: cached ? entry.cacheFresh !== false : null,
          bytes: cached?.bytes ?? null,
          sizeLabel: cached ? formatBytes(cached.bytes) : availability === 'uncached' ? 'Not cached' : 'Unavailable',
          fetchedAt: cached?.fetchedAt ?? null,
          lastModifiedAt: cached?.lastModifiedAt ?? entry.lastModifiedAt ?? null,
          sha256: cached?.sha256 ?? null,
          extension: cached?.extension || entry.extension || extensionOf(entry),
          mimeType: cached?.mimeType || entry.mimeType || null,
          textReadingSupported: cached ? Boolean(cached.textReadingSupported) : false,
          visualReadingSupported: cached ? Boolean(cached.visualReadingSupported) : false,
          imageUnit: cached?.imageUnit ?? entry.imageUnit ?? null,
          sourcePathUrl: entry.sourcePathUrl || cached?.sourcePathUrl || null,
          orphan: false,
          outlineStale: course.stale === true,
          outlineStatus: course.status,
        };
        allItemsById.set(selectionId, doc);
        if (cached) cachedIdToSelection.set(cached.id, selectionId);
        courseKeyToSelection.set(`${course.courseId}:${entry.key}`, selectionId);
        itemByKey.set(entry.key, doc);
        items.push(doc);
      }
    }

    const courseNode = {
      courseId: course.courseId,
      title: course.title,
      status: course.status,
      stale: course.stale === true,
      error: course.error || null,
      lastScannedAt: course.lastScannedAt ?? null,
      rawEntries,
      items,
      itemByKey,
    };
    coursesById.set(course.courseId, courseNode);
    courses.push(courseNode);
  }

  const orphanCached = [];
  for (const doc of cachedDocuments) {
    if (matchedCachedIds.has(doc.id)) continue;
    const selectionId = `cache:${doc.id}`;
    const modulePath = Array.isArray(doc.modulePath) ? doc.modulePath : [];
    const item = {
      selectionId,
      key: doc.assignmentId == null ? `document:${doc.topicId}` : null,
      id: doc.id,
      kind: 'document',
      title: doc.title,
      name: doc.fileName || doc.title,
      fileName: doc.fileName || null,
      parentKey: null,
      order: 0,
      courseId: doc.courseId,
      courseTitle: doc.courseTitle || 'Cached documents',
      modulePath,
      moduleLabel: modulePath.length ? modulePath.join(' › ') : 'Cached outside current semester',
      ancestorModuleIds: [],
      contentType: doc.assignmentId == null ? 'file' : 'assignment',
      locked: false,
      downloadable: true,
      availability: 'cached',
      cachedDocumentId: doc.id,
      cacheFresh: null,
      bytes: doc.bytes,
      sizeLabel: formatBytes(doc.bytes),
      fetchedAt: doc.fetchedAt,
      lastModifiedAt: doc.lastModifiedAt ?? null,
      sha256: doc.sha256,
      extension: doc.extension || extensionOf(doc),
      mimeType: doc.mimeType || null,
      textReadingSupported: Boolean(doc.textReadingSupported),
      visualReadingSupported: Boolean(doc.visualReadingSupported),
      imageUnit: doc.imageUnit ?? null,
      sourcePathUrl: doc.sourcePathUrl || null,
      orphan: true,
      outlineStale: false,
      outlineStatus: 'complete',
    };
    orphanCached.push(item);
    allItemsById.set(selectionId, item);
    cachedIdToSelection.set(doc.id, selectionId);
    if (item.key && !courseKeyToSelection.has(`${doc.courseId}:${item.key}`)) {
      courseKeyToSelection.set(`${doc.courseId}:${item.key}`, selectionId);
    }
  }

  const allExtensions = [
    ...new Set(
      [...allItemsById.values()]
        .map((item) => extensionOf(item))
        .filter(Boolean),
    ),
  ].sort();

  return {
    semester,
    courses,
    orphanCached,
    allItemsById,
    cachedIdToSelection,
    courseKeyToSelection,
    coursesById,
    modulesById,
    extensions: allExtensions,
    counts: {
      courseCount: courses.length,
      completeCourseCount: courses.filter((c) => c.status === 'complete').length,
      documentCount,
      cachedCount: cachedDocuments.length,
      totalCachedBytes: snapshot?.stats?.usedBytes ?? null,
    },
  };
}

/**
 * @param {any} model
 * @param {string | null} selectionId
 * @returns {string | null}
 */
export function reconcileSelection(model, selectionId) {
  if (!selectionId || !model?.allItemsById) return null;
  return model.allItemsById.has(selectionId) ? selectionId : null;
}

function matchesSearchQuery(text, query) {
  if (!query || !query.trim()) return true;
  const result = searchOutline(
    [{ key: 'document:1', kind: 'document', title: String(text || ''), parentKey: null }],
    query,
  );
  return result.matches.has('document:1');
}

export function filterLibraryModel(model, { query = '', ext = '', status = 'all' } = {}) {
  if (!model || typeof query !== 'string' || typeof ext !== 'string') {
    return { courses: [], orphanCached: [], expandedModules: new Set(), totalMatches: 0 };
  }
  const q = query.trim();
  const normalizedExt = ext.trim().toLowerCase();
  if (normalizedExt.includes('.')) {
    return { courses: [], orphanCached: [], expandedModules: new Set(), totalMatches: 0 };
  }
  const hasQuery = q.length > 0;
  const filteringDocs = Boolean(normalizedExt || status !== 'all');
  const expandedModules = new Set();
  const filteredCourses = [];
  let totalMatches = 0;

  for (const course of model.courses) {
    const courseMatchesQuery = hasQuery && matchesSearchQuery(course.title, query);
    const virtualCourseKey = '__course_root__';
    const outlineResult =
      hasQuery && !courseMatchesQuery
        ? searchOutline(
            [
              { key: virtualCourseKey, kind: 'module', title: course.title, parentKey: null },
              ...course.rawEntries.map((entry) =>
                entry.parentKey == null ? { ...entry, parentKey: virtualCourseKey } : entry,
              ),
            ],
            query,
            {
              filenameFor: (entry) => entry.fileName || null,
            },
          )
        : null;
    const allowedKeys = outlineResult
      ? new Set(outlineResult.entries.filter((e) => e.key !== virtualCourseKey).map((e) => e.key))
      : null;

    const visibleDocs = new Set();
    for (const item of course.items) {
      if (item.kind !== 'document') continue;
      if (allowedKeys && !allowedKeys.has(item.key)) continue;
      if (normalizedExt && extensionOf(item) !== normalizedExt) continue;
      if (status !== 'all' && item.availability !== status) continue;
      visibleDocs.add(item.key);
      totalMatches += 1;
      if (hasQuery || filteringDocs) {
        for (const modId of item.ancestorModuleIds) expandedModules.add(modId);
      }
    }

    const visibleModules = new Set();
    for (const item of course.items) {
      if (item.kind !== 'module') continue;
      if (filteringDocs) {
        // Keep only modules that lead to at least one matching document.
        continue;
      }
      if (!allowedKeys || allowedKeys.has(item.key)) {
        visibleModules.add(item.key);
        if (hasQuery && outlineResult?.matches?.has(item.key)) {
          for (const modId of item.ancestorModuleIds) expandedModules.add(modId);
        }
      }
    }

    if (filteringDocs || allowedKeys) {
      for (const docKey of visibleDocs) {
        const doc = course.itemByKey.get(docKey);
        if (!doc) continue;
        let parentKey = doc.parentKey;
        const seen = new Set();
        while (parentKey && !seen.has(parentKey)) {
          seen.add(parentKey);
          const mod = course.itemByKey.get(parentKey);
          if (!mod) break;
          visibleModules.add(parentKey);
          parentKey = mod.parentKey;
        }
      }
    }

    const keepEmptyFailed = !hasQuery && !filteringDocs && course.status === 'failed';
    const keepCourseMatch = courseMatchesQuery && !filteringDocs;
    if (visibleDocs.size > 0 || visibleModules.size > 0 || keepEmptyFailed || keepCourseMatch) {
      const items = course.items.filter((item) =>
        item.kind === 'module' ? visibleModules.has(item.key) : visibleDocs.has(item.key),
      );
      filteredCourses.push({
        course,
        items,
        visibleDocCount: visibleDocs.size,
      });
    }
  }

  const orphanCached = model.orphanCached.filter((item) => {
    if (normalizedExt && extensionOf(item) !== normalizedExt) return false;
    if (status !== 'all' && item.availability !== status) return false;
    if (!hasQuery) return true;
    return matchesSearchQuery(
      `${item.title} ${item.fileName || ''} ${item.courseTitle} ${item.modulePath.join(' ')}`,
      query,
    );
  });
  totalMatches += orphanCached.length;

  return { courses: filteredCourses, orphanCached, expandedModules, totalMatches };
}

export function searchWorkspace(model, query = '', limit = 40) {
  if (!model || typeof query !== 'string') return [];
  const hasQuery = query.trim().length > 0;
  const results = [];

  const filtered = filterLibraryModel(model, { query, ext: '', status: 'all' });
  const courseMap = new Map(filtered.courses.map((entry) => [entry.course.courseId, entry]));

  for (const course of model.courses) {
    if (!hasQuery || matchesSearchQuery(course.title, query)) {
      results.push({
        kind: 'course',
        id: `course:${course.courseId}`,
        courseId: course.courseId,
        title: course.title,
        subtitle: `${course.items.filter((i) => i.kind === 'document').length} items`,
        expandModuleIds: [`course:${course.courseId}`],
        selectionId: null,
        item: null,
      });
    }
  }

  for (const entry of filtered.courses) {
    for (const item of entry.items) {
      if (item.kind === 'module') {
        if (hasQuery && !matchesSearchQuery(`${entry.course.title} ${item.modulePath.join(' ')} ${item.title}`, query)) {
          continue;
        }
        results.push({
          kind: 'module',
          id: item.selectionId,
          courseId: item.courseId,
          title: item.title,
          subtitle: [item.courseTitle, ...item.modulePath].join(' › '),
          expandModuleIds: [`course:${item.courseId}`, ...item.ancestorModuleIds, item.selectionId],
          selectionId: null,
          item: null,
        });
      }
    }
  }

  const docResults = [];
  for (const entry of filtered.courses) {
    for (const item of entry.items) {
      if (item.kind === 'document') {
        docResults.push({
          kind: 'document',
          id: item.selectionId,
          courseId: item.courseId,
          title: item.name,
          subtitle: `${item.courseTitle} › ${item.moduleLabel}`,
          expandModuleIds: [`course:${item.courseId}`, ...item.ancestorModuleIds],
          selectionId: item.selectionId,
          item,
        });
      }
    }
  }
  for (const item of filtered.orphanCached) {
    docResults.push({
      kind: 'document',
      id: item.selectionId,
      courseId: item.courseId,
      title: item.name,
      subtitle: `${item.courseTitle} › ${item.moduleLabel}`,
      expandModuleIds: [],
      selectionId: item.selectionId,
      item,
    });
  }

  docResults.sort((a, b) => {
    const aCached = a.item.availability === 'cached' ? 0 : 1;
    const bCached = b.item.availability === 'cached' ? 0 : 1;
    if (aCached !== bCached) return aCached - bCached;
    return a.title.localeCompare(b.title);
  });

  // Prioritize documents when searching, while keeping matching courses/modules visible.
  const combined = hasQuery
    ? [...docResults, ...results.filter((r) => r.kind === 'course' || courseMap.has(r.courseId))]
    : [...docResults.slice(0, limit), ...results];
  return combined.slice(0, limit);
}

function statusOfJob(job, paused) {
  switch (job.state) {
    case 'queued':
      return paused ? 'Paused' : 'Queued';
    case 'fetching':
      return 'Retrieving';
    case 'ready':
      return 'Completed';
    case 'needs_login':
      return 'Waiting for auth';
    case 'failed':
      return 'Failed';
    default:
      return 'Failed';
  }
}

export function resolveActivityTarget(job, model) {
  if (!job || !model || job.kind === 'catalog-sync') return null;
  // For non-completed jobs, prefer the current catalog entry so a changed sourceUrl
  // does not jump to an obsolete orphan cached copy sharing the same topicId.
  if (job.state !== 'ready' && typeof job.courseId === 'string' && typeof job.key === 'string') {
    const current = model.courseKeyToSelection.get(`${job.courseId}:${job.key}`);
    if (current) return current;
  }
  if (typeof job.documentId === 'string' && model.cachedIdToSelection.has(job.documentId)) {
    return model.cachedIdToSelection.get(job.documentId);
  }
  if (typeof job.courseId === 'string' && typeof job.key === 'string') {
    const direct = model.courseKeyToSelection.get(`${job.courseId}:${job.key}`);
    if (direct) return direct;
  }
  return null;
}

/**
 * @param {any} snapshot
 * @param {any} model
 * @param {{ paused?: boolean, now?: number }} [options]
 */
export function projectActivity(snapshot, model, { paused = false, now = Date.now() } = {}) {
  const requests = Array.isArray(snapshot?.requests) ? snapshot.requests : [];
  return requests.map((job) => {
    const isSync = job.kind === 'catalog-sync';
    const status = statusOfJob(job, paused);
    const timestamp = job.updatedAt || job.createdAt || null;
    const selectionId = resolveActivityTarget(job, model);
    const targetItem = selectionId ? model?.allItemsById.get(selectionId) ?? null : null;
    const title = isSync
      ? job.scope === 'discovery'
        ? 'Semester discovery'
        : `Catalog sync${job.semesterId ? ` · ${snapshot?.semesters?.find((s) => s.semesterId === job.semesterId)?.title || job.semesterId}` : ''}`
      : job.fileName || job.title || 'Course document';
    const label = isSync
      ? status === 'Completed'
        ? `Synced ${title.replace(/^Catalog sync · /, '')}`
        : status === 'Retrieving'
          ? `Syncing ${title.replace(/^Catalog sync · /, '')}`
          : title
      : title;
    const progressCurrent = job.progress?.completed ?? job.progress?.done ?? null;
    const progressTotal = job.progress?.total ?? null;
    const canCancel = !isSync && (job.state === 'queued' || job.state === 'needs_login');
    const canRetry =
      job.state === 'failed' ||
      job.state === 'needs_login';
    return {
      id: job.requestId,
      kind: job.kind || 'document',
      scope: job.scope || null,
      semesterId: job.semesterId ?? null,
      courseId: job.courseId ?? null,
      courseTitle: job.courseTitle || targetItem?.courseTitle || null,
      key: job.key ?? null,
      state: job.state,
      status,
      label,
      day: dayBucket(timestamp, now),
      when: formatRelativeTime(timestamp, now),
      timestamp,
      createdAt: job.createdAt ?? null,
      updatedAt: job.updatedAt ?? null,
      code: job.code || null,
      error: job.error || null,
      nextAction: job.nextAction || null,
      source: job.source || null,
      workerConnected: job.workerConnected === true,
      result: job.result || null,
      progress:
        Number.isFinite(progressCurrent) && Number.isFinite(progressTotal) && progressTotal > 0
          ? { current: progressCurrent, total: progressTotal }
          : null,
      selectionId,
      item: targetItem,
      canCancel,
      canRetry,
      isSync,
    };
  });
}

export function filterActivity(entries, filter = 'All') {
  if (!Array.isArray(entries) || typeof filter !== 'string') return [];
  if (filter === 'All') return entries.slice();
  return entries.filter((entry) => entry.status === filter);
}

/**
 * @param {any} snapshot
 * @param {any} model
 * @param {any[]} [activityEntries]
 * @param {number} [now]
 */
export function deriveHomeSummary(snapshot, model, activityEntries = [], now = Date.now()) {
  const semester = model?.semester ?? null;
  const cachedDocuments = Array.isArray(snapshot?.cachedDocuments) ? snapshot.cachedDocuments : [];
  const recentDocuments = [...cachedDocuments]
    .sort((a, b) => (b.fetchedAt || 0) - (a.fetchedAt || 0))
    .slice(0, 6)
    .map((doc) => {
      const selectionId = model?.cachedIdToSelection.get(doc.id) ?? null;
      return {
        id: doc.id,
        selectionId,
        name: doc.fileName || doc.title,
        courseTitle: doc.courseTitle,
        fetchedAt: doc.fetchedAt,
        when: formatRelativeTime(doc.fetchedAt, now),
        item: selectionId ? model.allItemsById.get(selectionId) ?? null : null,
      };
    });

  return {
    semester,
    courseCount: model?.counts.courseCount ?? 0,
    completeCourseCount: model?.counts.completeCourseCount ?? 0,
    cachedCount: model?.counts.cachedCount ?? 0,
    documentCount: model?.counts.documentCount ?? 0,
    lastSyncedAt: semester?.updatedAt ?? null,
    lastSyncedLabel: semester?.updatedAt ? formatRelativeTime(semester.updatedAt, now) : 'Never synced',
    recentActivity: activityEntries.slice(0, 8),
    recentDocuments,
  };
}
