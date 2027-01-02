import { createHash } from 'node:crypto';
import { sourceConfig } from '../extension/sources.js';
import { downloadableFile } from '../extension/file-downloads.js';
import { fileFormat, readerProfile } from '../extension/document-formats.js';
import { assignmentUrl } from '../extension/activity-protocol.js';
import { documentImage, imageUnit, MAX_IMAGE_BYTES, validateImagePage } from './document-image.js';
import { extractDocumentText, readPlainText } from './document-text.js';
import { extractPdfText } from './pdf-text.js';
import { textPage, validateTextOptions } from './text-page.js';
import { COMPANION_VERSION } from './version.js';

export const MAX_PREVIEW_LIMIT = 12000;
export const MAX_WORKSPACE_BYTES = 8 * 1024 * 1024;
const WORKSPACE_ENTRY_BUDGET = MAX_WORKSPACE_BYTES - 128 * 1024;
const CONTROL_CHAR_RE = /\p{Cc}/gu;
const HEX64_RE = /^[a-f0-9]{64}$/;

const cleanText = (value, max = 1000) =>
  typeof value === 'string' ? value.replace(CONTROL_CHAR_RE, ' ').trim().slice(0, max) : '';

function safeLessonUrl(rawUrl, provider) {
  if (typeof rawUrl !== 'string' || !rawUrl) return null;
  try {
    const config = sourceConfig(provider);
    const parsed = new URL(rawUrl);
    if (
      parsed.origin !== config.origin ||
      !['https:', 'http:'].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password
    ) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function projectCachedDocument(doc, provider) {
  const profile = readerProfile(doc.extension);
  const config = sourceConfig(provider);
  const derivedUrl =
    doc.assignmentId == null
      ? `${config.base}/d2l/le/lessons/${doc.courseId}/topics/${doc.topicId}`
      : assignmentUrl(doc.courseId, doc.assignmentId);
  return {
    id: doc.id,
    courseId: doc.courseId,
    topicId: doc.topicId,
    assignmentId: doc.assignmentId ?? null,
    title: doc.title,
    fileName: doc.fileName,
    courseTitle: doc.courseTitle,
    modulePath: Array.isArray(doc.modulePath) ? doc.modulePath : [],
    extension: doc.extension ?? null,
    mimeType: doc.mimeType,
    bytes: doc.bytes,
    sha256: doc.sha256,
    fetchedAt: doc.fetchedAt,
    lastModifiedAt: doc.lastModifiedAt ?? null,
    textReadingSupported: profile.builtInReader || doc.textReadingSupported === true,
    visualReadingSupported: Boolean(imageUnit(doc.extension)),
    imageUnit: imageUnit(doc.extension),
    sourcePathUrl: safeLessonUrl(derivedUrl, provider),
  };
}

export async function buildWorkspaceSnapshot({
  provider = 'nyu',
  catalog,
  cache,
  requests,
  connected,
  browserPaired,
  automaticRetrieval,
  allowTemporaryExports,
  exportTtlMs,
  syncSchedule,
  semestersForSchedule,
  now = Date.now(),
}) {
  const [catalogData, stats, cachedList, requestList] = await Promise.all([
    catalog.read(),
    cache.stats(),
    cache.list(),
    requests.list(),
  ]);
  const cachedById = new Map(cachedList.map((doc) => [doc.id, doc]));
  const isConnected = connected(provider);
  const connectionState = isConnected ? 'connected' : browserPaired() ? 'disconnected' : 'unpaired';
  let truncated = false;
  let usedBytesEstimate = 0;
  const reserve = (obj) => {
    const bytes = Buffer.byteLength(JSON.stringify(obj), 'utf8') + 2;
    if (usedBytesEstimate + bytes > WORKSPACE_ENTRY_BUDGET) {
      truncated = true;
      return false;
    }
    usedBytesEstimate += bytes;
    return true;
  };
  const projectedCached = [];
  for (const doc of cachedList) {
    const projected = projectCachedDocument(doc, provider);
    if (!reserve(projected)) break;
    projectedCached.push(projected);
  }
  const projectedRequests = [];
  for (const job of requestList) {
    if (!reserve(job)) break;
    projectedRequests.push(job);
  }
  const semesters = [];
  const sortedSemesters = [...(catalogData.semesters || [])].sort(
    (a, b) => Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0),
  );
  for (const semester of sortedSemesters) {
    const projectedCourses = [];
    for (const course of semester.courses || []) {
      const projectedEntries = [];
      for (const entry of course.entries || []) {
        const file = entry.kind === 'document' ? downloadableFile(entry, { provider }) : null;
        const format = file && fileFormat(file.name);
        const profile = format ? readerProfile(format.extension) : null;
        const expectedId =
          entry.kind === 'document'
            ? createHash('sha256').update(`${course.courseId}:${entry.id}`).digest('hex')
            : null;
        const candidate = expectedId && file ? cachedById.get(expectedId) : null;
        const matchesUrl = Boolean(candidate && candidate.sourceUrl === file.url);
        const fresh = Boolean(
          matchesUrl &&
            candidate.lastModifiedAt === (entry.lastModifiedAt || null) &&
            (candidate.lastModifiedAt || now - candidate.fetchedAt < 5 * 60 * 1000),
        );
        const hasCached = Boolean(matchesUrl && candidate);
        const projectedEntry = {
          key: entry.key,
          id: entry.id,
          kind: entry.kind,
          title: entry.title,
          parentKey: entry.parentKey ?? null,
          order: Number.isFinite(entry.order) ? entry.order : 0,
          contentType: entry.contentType,
          lastModifiedAt: entry.lastModifiedAt ?? null,
          locked: entry.locked === true,
          downloadable: Boolean(format),
          fileName: format?.fileName ?? null,
          extension: format?.extension ?? null,
          mimeType: format?.mimeType ?? null,
          builtInReader: Boolean(profile?.builtInReader),
          imageUnit: profile?.imageUnit ?? null,
          cachedDocumentId: hasCached ? expectedId : null,
          cacheFresh: hasCached ? fresh : null,
          cachedBytes: hasCached ? candidate.bytes : null,
          cachedFetchedAt: hasCached ? candidate.fetchedAt : null,
          textReadingSupported: hasCached
            ? Boolean(profile?.builtInReader || candidate.textReadingSupported === true)
            : null,
          visualReadingSupported: hasCached ? Boolean(imageUnit(candidate.extension)) : null,
          hasDescription: Boolean(entry.description),
          descriptionStatus: entry.descriptionStatus || (entry.description ? 'synced' : 'not_synced'),
          descriptionTruncated: entry.descriptionTruncated === true,
          sourcePathUrl: safeLessonUrl(entry.url, provider),
        };
        if (!reserve(projectedEntry)) break;
        projectedEntries.push(projectedEntry);
      }
      const courseHeader = {
        courseId: course.courseId,
        title: course.title,
        status: course.status,
        stale: course.stale === true,
        error: typeof course.error === 'string' ? cleanText(course.error, 500) : null,
        lastScannedAt: course.lastScannedAt ?? null,
      };
      if (!reserve(courseHeader)) break;
      projectedCourses.push({ ...courseHeader, entries: projectedEntries });
      if (truncated) break;
    }
    const semHeader = {
      semesterId: semester.semesterId,
      title: semester.title,
      updatedAt: semester.updatedAt,
    };
    if (!reserve(semHeader)) break;
    semesters.push({ ...semHeader, courses: projectedCourses });
    if (truncated) break;
  }

  const availableSemesters = (catalogData.availableSemesters || []).map((item) => ({
    semesterId: item.semesterId,
    title: item.title,
  }));

  const retrieval = provider === 'nyu' ? automaticRetrieval?.() : undefined;
  const exportFlag = typeof allowTemporaryExports === 'boolean' ? allowTemporaryExports : undefined;
  const schedule =
    provider === 'nyu' && syncSchedule
      ? { ...syncSchedule, semesters: semestersForSchedule || [] }
      : undefined;

  return {
    provider,
    version: COMPANION_VERSION,
    connected: isConnected,
    connectionState,
    ...(truncated ? { truncated: true } : {}),
    ...(typeof retrieval === 'boolean' ? { automaticRetrieval: retrieval } : {}),
    ...(exportFlag !== undefined ? { allowTemporaryExports: exportFlag } : {}),
    ...(exportFlag !== undefined && Number.isSafeInteger(exportTtlMs) && exportTtlMs > 0
      ? { exportTtlMs }
      : {}),
    ...(schedule ? { syncSchedule: schedule } : {}),
    stats: {
      budgetBytes: stats.budgetBytes,
      usedBytes: stats.usedBytes,
      files: stats.files,
      maxFileBytes: stats.maxFileBytes,
      supportedFormats: stats.supportedFormats || ['pdf', 'pptx', 'docx'],
    },
    discoveredAt: catalogData.discoveredAt ?? null,
    availableSemesters,
    semesters,
    cachedDocuments: projectedCached,
    requests: projectedRequests,
  };
}

function previewError(message, status = 400, code = 'UNSUPPORTED_PREVIEW') {
  return Object.assign(new Error(message), { status, code });
}

export async function previewCachedDocument(
  { cache },
  { id, mode, page = 1, offset = 0, limit = MAX_PREVIEW_LIMIT, sha256 } = {},
) {
  if (typeof id !== 'string' || !HEX64_RE.test(id)) {
    throw previewError('Invalid document ID.', 400, 'INVALID_REQUEST');
  }
  if (mode !== 'image' && mode !== 'text') {
    throw previewError('Choose image or text preview.', 400, 'INVALID_REQUEST');
  }
  if (sha256 !== undefined && (typeof sha256 !== 'string' || !HEX64_RE.test(sha256))) {
    throw previewError('Invalid document checksum.', 400, 'INVALID_REQUEST');
  }
  const result = await cache.read(id);
  if (!result) {
    throw previewError('Document is no longer cached or failed its integrity check.', 404, 'NOT_CACHED');
  }
  const { entry, bytes } = result;
  if (sha256 && sha256 !== entry.sha256) {
    throw previewError('The cached document changed. Refresh and retry preview.', 409, 'DOCUMENT_CHANGED');
  }
  if (mode === 'image') {
    try {
      validateImagePage(page);
    } catch (error) {
      throw previewError(error.message, 400, 'INVALID_PAGE');
    }
    const unit = imageUnit(entry.extension);
    if (!unit) {
      throw previewError('Image preview supports cached PDF and PPTX files only.', 400, 'UNSUPPORTED_FORMAT');
    }
    const { png, width, height, total, incomplete, coverage } = await documentImage(
      bytes,
      entry.extension,
      page,
    );
    if (!Buffer.isBuffer(png) && !(png instanceof Uint8Array)) {
      throw previewError('Rendered image was invalid.', 500, 'RENDER_FAILED');
    }
    if (png.length > MAX_IMAGE_BYTES) {
      throw previewError('Rendered preview exceeds the 2 MB image limit.', 413, 'IMAGE_TOO_LARGE');
    }
    const dataUrl = `data:image/png;base64,${Buffer.from(png).toString('base64')}`;
    return {
      kind: 'image',
      id,
      sha256: entry.sha256,
      extension: entry.extension,
      unit,
      page,
      total,
      width,
      height,
      incomplete: Boolean(incomplete),
      coverage,
      mimeType: 'image/png',
      dataUrl,
      temporaryFileCreated: false,
    };
  }
  try {
    validateTextOptions({ offset, limit });
  } catch (error) {
    throw previewError(error.message, 400, 'INVALID_OPTIONS');
  }
  const safeLimit = Math.min(limit, MAX_PREVIEW_LIMIT);
  const profile = readerProfile(entry.extension);
  const textReadingSupported = profile.builtInReader || entry.textReadingSupported === true;
  if (!textReadingSupported) {
    throw previewError('Text preview is unavailable for this format.', 400, 'UNSUPPORTED_FORMAT');
  }
  let parsed;
  if (profile.textReader === 'pdf') {
    parsed = await extractPdfText(bytes);
  } else if (profile.textReader === 'office') {
    parsed = extractDocumentText(bytes, entry.extension);
  } else {
    const text = readPlainText(bytes);
    if (text === null) {
      throw previewError('Text preview is unavailable for this file.', 400, 'UNSUPPORTED_FORMAT');
    }
    parsed = {
      text,
      coverage: 'UTF-8 source text. Code is not executed and embedded data is not decoded.',
    };
  }
  const { text, ...meta } = parsed;
  let sliced;
  try {
    sliced = textPage(text, { offset, limit: safeLimit });
  } catch (error) {
    throw previewError(error.message, 400, 'INVALID_OFFSET');
  }
  return {
    kind: 'text',
    id,
    sha256: entry.sha256,
    extension: entry.extension ?? null,
    ...sliced,
    coverage: meta.coverage || '',
    partial: meta.partial === true,
    temporaryFileCreated: false,
  };
}
