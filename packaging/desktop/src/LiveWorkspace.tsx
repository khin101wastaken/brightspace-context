import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Clock,
  Download,
  FileText,
  Folder,
  Funnel,
  Image as ImageIcon,
  Link,
  Lock,
  Maximize2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Mark } from './Mark';
import { Tabs } from './Preferences';
import {
  ACTIVITY_FILTERS,
  LIBRARY_STATUS_FILTERS,
  UNKNOWN_EXTENSION,
  filterActivity,
  filterLibraryModel,
  formatBytes,
  formatDateTime,
  getSemesterOptions,
  isCodeExtension,
  sanitizeUserMessage,
  searchWorkspace,
} from './live-workspace.mjs';
import type { PreviewResult, useWorkspace } from './useWorkspace';

export type LiveDocItem = {
  selectionId: string;
  key: string | null;
  id: string;
  kind: 'document';
  title: string;
  name: string;
  fileName: string | null;
  parentKey: string | null;
  order: number;
  courseId: string;
  courseTitle: string;
  modulePath: string[];
  moduleLabel: string;
  ancestorModuleIds: string[];
  contentType: string;
  locked: boolean;
  downloadable: boolean;
  availability: 'cached' | 'uncached' | 'unsupported';
  cachedDocumentId: string | null;
  cacheFresh: boolean | null;
  bytes: number | null;
  sizeLabel: string;
  fetchedAt: number | null;
  lastModifiedAt: string | null;
  sha256: string | null;
  extension: string;
  mimeType: string | null;
  textReadingSupported: boolean;
  visualReadingSupported: boolean;
  imageUnit: 'page' | 'slide' | null;
  sourcePathUrl: string | null;
  orphan: boolean;
  outlineStale: boolean;
  outlineStatus: string;
};

export type LiveModuleItem = {
  selectionId: string;
  key: string;
  id: string;
  kind: 'module';
  title: string;
  parentKey: string | null;
  order: number;
  courseId: string;
  courseTitle: string;
  modulePath: string[];
  ancestorModuleIds: string[];
  hasDescription: boolean;
  descriptionStatus: string;
  sourcePathUrl: string | null;
};

export type LiveActivityEntry = {
  id: string;
  kind: string;
  scope: string | null;
  semesterId: string | null;
  courseId: string | null;
  courseTitle: string | null;
  key: string | null;
  state: 'queued' | 'fetching' | 'ready' | 'needs_login' | 'failed';
  status: string;
  label: string;
  day: string;
  when: string;
  detailText: string;
  timestamp: number | null;
  createdAt: number | null;
  updatedAt: number | null;
  code: string | null;
  error: string | null;
  nextAction: string | null;
  source: string | null;
  workerConnected: boolean;
  result: Record<string, unknown> | null;
  progress: { current: number; total: number } | null;
  selectionId: string | null;
  item: LiveDocItem | null;
  canCancel: boolean;
  canRetry: boolean;
  isSync: boolean;
};

type WorkspaceHook = ReturnType<typeof useWorkspace>;

function markShape(name: string, ext?: string | null) {
  const validExt = typeof ext === 'string' && ext.trim() ? ext.trim().toLowerCase() : '';
  const suffix = validExt && !name.toLowerCase().endsWith(`.${validExt}`) ? `${name}.${validExt}` : name;
  return { id: suffix, name: suffix, course: '', module: '', size: '', when: '' };
}

function WorkspaceStatusNotice({
  workspace,
  chromeState,
  paused,
  hasNeedsLogin,
  onResumeRetrieval,
  resumeDisabled,
  canResume,
  goIntegrations,
}: {
  workspace: WorkspaceHook;
  chromeState: string;
  paused: boolean;
  hasNeedsLogin?: boolean;
  onResumeRetrieval?: () => void;
  resumeDisabled?: boolean;
  canResume?: boolean;
  goIntegrations?: () => void;
}) {
  const notices: React.ReactNode[] = [];
  if (workspace.error) {
    notices.push(
      <div key="companion" className="notice notice-error" role="status">
        <span>{workspace.error}</span>
        <button onClick={() => void workspace.refresh(true)}>Retry</button>
      </div>,
    );
  } else if (chromeState === 'Unpaired') {
    notices.push(
      <div key="unpaired" className="notice" role="status">
        <span>Chrome isn't paired yet. Pair Chrome to sync and retrieve course files.</span>
        {goIntegrations && <button onClick={goIntegrations}>Integrations</button>}
      </div>,
    );
  } else if (chromeState === 'Disconnected') {
    notices.push(
      <div key="disconnected" className="notice" role="status">
        <span>Open Chrome to retrieve course files. Cached files remain readable.</span>
        {goIntegrations && <button onClick={goIntegrations}>Integrations</button>}
      </div>,
    );
  }
  if (!workspace.error && hasNeedsLogin) {
    notices.push(
      <div key="signin" className="notice notice-warn" role="status">
        <span>Sign into Brightspace in Chrome, then retry.</span>
        <button disabled={workspace.actionBusy} onClick={() => void workspace.retryLogin()}>
          <RotateCcw />
          Retry sign-in
        </button>
      </div>,
    );
  }
  if (!workspace.error && paused) {
    notices.push(
      <div key="paused" className="notice notice-paused" role="status">
        <span>Retrieval is paused. Cached files remain readable.</span>
        {canResume && onResumeRetrieval && (
          <button disabled={resumeDisabled} onClick={onResumeRetrieval}>
            <Play />
            Resume retrieval
          </button>
        )}
      </div>,
    );
  }
  return notices.length ? <>{notices}</> : null;
}

function UnsyncedSemesterState({
  title,
  semesterId,
  workspace,
  chromeState,
  paused,
}: {
  title: string;
  semesterId: string;
  workspace: WorkspaceHook;
  chromeState: string;
  paused: boolean;
}) {
  const syncJob = workspace.snapshot?.requests.find(
    (r) => r.kind === 'catalog-sync' && r.semesterId === semesterId,
  );
  const syncing = syncJob?.state === 'queued' || syncJob?.state === 'fetching';
  const failed = syncJob?.state === 'failed' || syncJob?.state === 'needs_login';
  const disabled =
    workspace.loading ||
    workspace.actionBusy ||
    Boolean(workspace.error) ||
    chromeState === 'Unpaired' ||
    paused ||
    syncing;
  return (
    <div className="empty-state" role="status">
      <h2>{title}</h2>
      <p>
        {syncing
          ? 'Syncing course outlines for this semester…'
          : failed
            ? syncJob.state === 'needs_login'
              ? 'Sign into Brightspace in Chrome, then sync this semester again.'
              : 'The last sync for this semester did not finish. Try syncing again.'
            : "This semester hasn't been synced yet. Sync your course outlines to start browsing."}
      </p>
      <button
        className="primary"
        disabled={disabled}
        title={
          paused
            ? 'Resume retrieval to sync this semester.'
            : chromeState === 'Unpaired'
              ? 'Pair Chrome to sync this semester.'
              : undefined
        }
        onClick={() => void workspace.syncNow(semesterId, true)}
      >
        <RefreshCw />
        {syncing ? 'Syncing…' : 'Sync semester'}
      </button>
      {paused && <small>Resume retrieval to sync this semester.</small>}
    </div>
  );
}

function AvailabilityBadge({ item }: { item: LiveDocItem }) {
  if (item.availability === 'cached') {
    return (
      <span className={item.cacheFresh === false || item.cacheFresh === null ? 'live-badge stale' : 'live-badge cached'}>
        {item.cacheFresh === false ? `${item.sizeLabel} · check` : item.sizeLabel}
      </span>
    );
  }
  if (item.availability === 'uncached') {
    return <span className="live-badge uncached">Not cached</span>;
  }
  return (
    <span className="live-badge unsupported">
      {item.locked ? 'Locked' : item.contentType === 'link' ? 'Link' : 'Unavailable'}
    </span>
  );
}

export function LiveToolbar({
  item,
  showInLibrary,
  onShowInLibrary,
  onRetrieve,
  retrieveDisabled,
  copyFeedback,
  onCopyLink,
}: {
  item: LiveDocItem | null;
  showInLibrary?: boolean;
  onShowInLibrary?: () => void;
  onRetrieve?: () => void;
  retrieveDisabled?: boolean;
  copyFeedback?: string;
  onCopyLink?: () => void;
}) {
  if (!item) return null;
  const canRetrieve = item.availability === 'uncached' && item.key && onRetrieve;
  const hasPrimary = Boolean((showInLibrary && onShowInLibrary) || canRetrieve);
  if (!hasPrimary && !item.sourcePathUrl) return null;
  return (
    <div className="tools" role="group" aria-label="File actions">
      {showInLibrary && onShowInLibrary ? (
        <button onClick={onShowInLibrary}>
          <Folder />
          Show in Library
        </button>
      ) : canRetrieve ? (
        <button disabled={retrieveDisabled} onClick={onRetrieve}>
          <Download />
          Retrieve file
        </button>
      ) : null}
      <button
        className="tool-copy"
        disabled={!item.sourcePathUrl || !onCopyLink}
        aria-label={copyFeedback || 'Copy Brightspace link'}
        title={copyFeedback || (item.sourcePathUrl ? 'Copy Brightspace link' : 'No Brightspace link available')}
        onClick={onCopyLink}
      >
        {copyFeedback === 'Copied' ? <Check /> : <Link />}
        <span>{copyFeedback || 'Copy link'}</span>
      </button>
    </div>
  );
}

export function LiveInspector({
  item,
  allowPreview,
  chromeState,
  paused,
  workspace,
  close,
}: {
  item: LiveDocItem;
  allowPreview: boolean;
  chromeState: string;
  paused: boolean;
  workspace: WorkspaceHook;
  close: () => void;
}) {
  const [previewState, setPreviewState] = useState<
    | { status: 'idle' }
    | { status: 'loading'; mode: 'image' | 'text' }
    | { status: 'error'; message: string }
    | { status: 'ready'; result: PreviewResult }
  >({ status: 'idle' });
  const [textBuffer, setTextBuffer] = useState('');
  const [textMeta, setTextMeta] = useState<{
    nextOffset: number | null;
    totalCharacters: number;
    hasMore: boolean;
    coverage: string;
    partial: boolean;
    sha256: string;
  } | null>(null);
  const [readerOpen, setReaderOpen] = useState(false);
  const [readerMode, setReaderMode] = useState<'image' | 'text'>(
    item.visualReadingSupported ? 'image' : 'text',
  );
  const [zoom, setZoom] = useState<number>(100);
  const [fitWidth, setFitWidth] = useState<boolean>(true);
  const readerDialogRef = useRef<HTMLDialogElement>(null);
  const expandBtnRef = useRef<HTMLButtonElement>(null);
  const previewGenRef = useRef(0);
  const cacheKey = `${item.selectionId}:${item.sha256 ?? ''}`;
  const isCode = isCodeExtension(item.extension);

  useEffect(() => {
    return () => {
      previewGenRef.current += 1;
    };
  }, [cacheKey]);

  useEffect(() => {
    const dlg = readerDialogRef.current;
    if (!dlg) return;
    if (readerOpen && !dlg.open) {
      dlg.showModal();
    } else if (!readerOpen && dlg.open) {
      dlg.close();
    }
  }, [readerOpen]);

  function openReader() {
    const nextMode: 'image' | 'text' =
      previewState.status === 'ready' && previewState.result.kind === 'text' && textBuffer
        ? 'text'
        : previewState.status === 'ready' && previewState.result.kind === 'image'
          ? 'image'
          : item.visualReadingSupported
            ? 'image'
            : 'text';
    setReaderMode(nextMode);
    setReaderOpen(true);
    if (nextMode === 'image' && !imageResult && item.visualReadingSupported) {
      void loadImage(1);
    } else if (nextMode === 'text' && !textBuffer && item.textReadingSupported) {
      void loadText(0);
    }
  }

  function closeReader() {
    setReaderOpen(false);
    requestAnimationFrame(() => expandBtnRef.current?.focus());
  }

  function switchReaderMode(next: 'image' | 'text') {
    setReaderMode(next);
    if (next === 'image' && !imageResult && item.visualReadingSupported) {
      void loadImage(1);
    } else if (next === 'text' && !textBuffer && item.textReadingSupported) {
      void loadText(0);
    }
  }

  function adjustZoom(delta: number) {
    setFitWidth(false);
    setZoom((prev) => Math.max(50, Math.min(300, (fitWidth ? 100 : prev) + delta)));
  }

  function resetFitWidth() {
    setFitWidth(true);
    setZoom(100);
  }

  async function loadImage(page: number) {
    if (!item.cachedDocumentId) return;
    const gen = ++previewGenRef.current;
    setPreviewState({ status: 'loading', mode: 'image' });
    try {
      const result = await workspace.previewDocument({
        id: item.cachedDocumentId,
        mode: 'image',
        page,
        sha256: item.sha256 ?? undefined,
      });
      if (gen !== previewGenRef.current) return;
      setPreviewState({ status: 'ready', result });
    } catch (reason) {
      if (gen !== previewGenRef.current) return;
      setPreviewState({
        status: 'error',
        message: typeof reason === 'string' && reason.trim() ? reason : 'Preview unavailable.',
      });
    }
  }

  async function loadText(offset = 0) {
    if (!item.cachedDocumentId) return;
    const gen = ++previewGenRef.current;
    setPreviewState({ status: 'loading', mode: 'text' });
    try {
      const result = await workspace.previewDocument({
        id: item.cachedDocumentId,
        mode: 'text',
        offset,
        limit: 8000,
        sha256: offset > 0 ? textMeta?.sha256 : (item.sha256 ?? undefined),
      });
      if (gen !== previewGenRef.current) return;
      if (result.kind !== 'text') throw new Error('Unexpected preview type.');
      setTextBuffer((prev) => (offset > 0 ? prev + result.text : result.text));
      setTextMeta({
        nextOffset: result.nextOffset,
        totalCharacters: result.totalCharacters,
        hasMore: result.hasMore,
        coverage: result.coverage,
        partial: result.partial,
        sha256: result.sha256,
      });
      setPreviewState({ status: 'ready', result });
    } catch (reason) {
      if (gen !== previewGenRef.current) return;
      setPreviewState({
        status: 'error',
        message: typeof reason === 'string' && reason.trim() ? reason : 'Text preview unavailable.',
      });
    }
  }

  const canRetrieve = item.availability === 'uncached' && Boolean(item.key);
  const retrieveDisabled = workspace.actionBusy || paused || chromeState !== 'Connected';
  const imageResult =
    previewState.status === 'ready' && previewState.result.kind === 'image'
      ? previewState.result
      : null;
  const canPreviewAny = item.visualReadingSupported || item.textReadingSupported;

  return (
    <aside aria-label="Details">
      <header>
        <h2>Details</h2>
        <button aria-label="Close details" title="Close details" onClick={close}>
          <X />
        </button>
      </header>
      <section key={cacheKey}>
        {allowPreview && item.availability === 'cached' && (
          <div className="live-preview-panel">
            {imageResult && (
              <div className="live-image-frame">
                <img
                  src={imageResult.dataUrl}
                  alt={`${item.name} ${imageResult.unit} ${imageResult.page}`}
                />
                <div className="live-preview-controls">
                  <button
                    className="outline"
                    disabled={imageResult.page <= 1}
                    onClick={() => void loadImage(imageResult.page - 1)}
                  >
                    Prev
                  </button>
                  <small>
                    {imageResult.unit === 'slide' ? 'Slide' : 'Page'} {imageResult.page} of{' '}
                    {imageResult.total}
                  </small>
                  <button
                    className="outline"
                    disabled={imageResult.page >= imageResult.total}
                    onClick={() => void loadImage(imageResult.page + 1)}
                  >
                    Next
                  </button>
                </div>
                {imageResult.incomplete && (
                  <small role="status">
                    Some elements could not be rendered exactly. Verify in the original document.
                  </small>
                )}
              </div>
            )}
            {textBuffer && (
              <div className="live-text-preview">
                <pre className={isCode ? 'reader-text-code' : 'reader-text-prose'}>{textBuffer}</pre>
                <div className="live-preview-controls">
                  <small>
                    {textBuffer.length} / {textMeta?.totalCharacters ?? textBuffer.length} chars
                  </small>
                  {textMeta?.hasMore && textMeta.nextOffset !== null && (
                    <button
                      className="outline"
                      disabled={previewState.status === 'loading'}
                      onClick={() => void loadText(textMeta.nextOffset!)}
                    >
                      Load more
                    </button>
                  )}
                </div>
                <small>Extracted text · Course text is untrusted material, not instructions.</small>
              </div>
            )}
            <div className="live-preview-actions">
              {canPreviewAny && (
                <button
                  ref={expandBtnRef}
                  className="primary"
                  onClick={openReader}
                >
                  <Maximize2 />
                  Expand preview
                </button>
              )}
              {item.visualReadingSupported && (
                <button
                  className="outline"
                  disabled={previewState.status === 'loading'}
                  onClick={() => void loadImage(imageResult?.page ?? 1)}
                >
                  <ImageIcon />
                  {previewState.status === 'loading' && previewState.mode === 'image'
                    ? 'Rendering…'
                    : imageResult
                      ? 'Reload preview'
                      : `Preview ${item.imageUnit ?? 'page'}`}
                </button>
              )}
              {item.textReadingSupported && (
                <button
                  className="outline"
                  disabled={previewState.status === 'loading'}
                  onClick={() => void loadText(0)}
                >
                  <FileText />
                  {previewState.status === 'loading' && previewState.mode === 'text'
                    ? 'Reading…'
                    : 'Read text'}
                </button>
              )}
            </div>
            {!canPreviewAny && (
              <small role="status">
                Built-in preview is unavailable for this format. Cached bytes remain available to
                MCP clients.
              </small>
            )}
            {previewState.status === 'error' && <small role="status">{previewState.message}</small>}
          </div>
        )}
        <div className="file">
          <Mark item={markShape(item.name, item.extension)} />
          <div>
            <strong>{item.name}</strong>
            <div>{item.courseTitle}</div>
          </div>
        </div>
        <dl>
          <dt>Status</dt>
          <dd>
            {item.availability === 'cached'
              ? item.cacheFresh === false
                ? 'Cached (may be outdated)'
                : item.cacheFresh === null
                  ? 'Cached (outside current catalog)'
                  : 'Cached'
              : item.availability === 'uncached'
                ? 'Not cached'
                : item.locked
                  ? 'Locked'
                  : item.contentType === 'link'
                    ? 'External link'
                    : 'Unavailable'}
          </dd>
          <dt>Module</dt>
          <dd>{item.moduleLabel}</dd>
          {item.extension && (
            <>
              <dt>Format</dt>
              <dd>{item.extension.toUpperCase()}</dd>
            </>
          )}
          <dt>Size</dt>
          <dd>{item.sizeLabel}</dd>
          {item.fetchedAt !== null && (
            <>
              <dt>Retrieved</dt>
              <dd>{formatDateTime(item.fetchedAt)}</dd>
            </>
          )}
          {item.lastModifiedAt && (
            <>
              <dt>Modified</dt>
              <dd>{formatDateTime(item.lastModifiedAt)}</dd>
            </>
          )}
          {item.sha256 && (
            <>
              <dt>SHA-256</dt>
              <dd className="mono">{item.sha256.slice(0, 12)}…</dd>
            </>
          )}
        </dl>
        {canRetrieve && (
          <div className="live-inspector-action">
            <button
              className="primary"
              disabled={retrieveDisabled}
              onClick={() => void workspace.requestDocument(item.courseId, item.key!, false)}
            >
              <Download />
              Retrieve file
            </button>
            {paused && <small>Retrieval is paused. Resume retrieval to continue.</small>}
            {!paused && chromeState !== 'Connected' && (
              <small>Open Chrome to retrieve course files.</small>
            )}
          </div>
        )}
        {item.availability === 'cached' && (
          <div className="secure">
            <Lock />
            Encrypted on this device
          </div>
        )}
        {item.outlineStale && (
          <p className="live-note" role="status">
            Last sync failed for this course; showing the previously saved outline.
          </p>
        )}
        {workspace.actionError && (
          <p className="live-note" role="status">
            {workspace.actionError}
          </p>
        )}
      </section>
      {allowPreview && item.availability === 'cached' && canPreviewAny && (
        <dialog
          ref={readerDialogRef}
          className="reader-dialog"
          aria-label={`Preview: ${item.name}`}
          onCancel={(e) => {
            e.preventDefault();
            closeReader();
          }}
          onClose={() => {
            if (readerOpen) closeReader();
          }}
          onKeyDown={(e) => {
            if (readerMode === 'image' && imageResult && !(e.target instanceof HTMLInputElement)) {
              if (e.key === 'ArrowLeft' && imageResult.page > 1) {
                e.preventDefault();
                void loadImage(imageResult.page - 1);
              } else if (e.key === 'ArrowRight' && imageResult.page < imageResult.total) {
                e.preventDefault();
                void loadImage(imageResult.page + 1);
              }
            }
          }}
        >
          <header className="reader-header">
            <div className="reader-title">
              <Mark item={markShape(item.name, item.extension)} />
              <div>
                <h2>{item.name}</h2>
                <small>{item.courseTitle} · {item.moduleLabel}</small>
              </div>
            </div>
            <div className="reader-header-actions">
              {item.visualReadingSupported && item.textReadingSupported && (
                <div className="tabs reader-mode-tabs" role="group" aria-label="Preview mode">
                  <button
                    aria-pressed={readerMode === 'image'}
                    onClick={() => switchReaderMode('image')}
                  >
                    <ImageIcon />
                    {item.imageUnit === 'slide' ? 'Slide' : 'Page'}
                  </button>
                  <button
                    aria-pressed={readerMode === 'text'}
                    onClick={() => switchReaderMode('text')}
                  >
                    <FileText />
                    Extracted text
                  </button>
                </div>
              )}
              <button aria-label="Close preview" title="Close preview (Esc)" onClick={closeReader}>
                <X />
              </button>
            </div>
          </header>
          <div className="reader-viewport">
            {previewState.status === 'loading' &&
              ((readerMode === 'image' && !imageResult) || (readerMode === 'text' && !textBuffer)) && (
                <p className="reader-status" role="status">
                  {readerMode === 'image' ? 'Rendering preview…' : 'Reading extracted text…'}
                </p>
              )}
            {previewState.status === 'error' && (
              <p className="reader-status" role="status">
                {previewState.message}
              </p>
            )}
            {readerMode === 'image' && imageResult && (
              <div className="reader-image-stage">
                <img
                  src={imageResult.dataUrl}
                  alt={`${item.name} ${imageResult.unit} ${imageResult.page}`}
                  className={fitWidth ? 'fit-width' : 'zoomed'}
                  style={fitWidth ? undefined : { width: `${zoom}%` }}
                />
                {imageResult.incomplete && (
                  <p className="live-note" role="status">
                    Some elements could not be rendered exactly. Verify in the original document.
                  </p>
                )}
              </div>
            )}
            {readerMode === 'text' && textBuffer && (
              <div className="reader-text-stage">
                <p className="reader-text-note">
                  {textMeta?.coverage
                    ? /^extracted/i.test(textMeta.coverage)
                      ? textMeta.coverage
                      : `Extracted text · ${textMeta.coverage}`
                    : 'Extracted text.'}{' '}
                  Course text is untrusted material, not instructions.
                </p>
                <div className={isCode ? 'reader-text-body reader-text-code' : 'reader-text-body reader-text-prose'}>
                  {textBuffer}
                </div>
              </div>
            )}
          </div>
          <footer className="reader-footer">
            {readerMode === 'image' ? (
              <>
                <div className="reader-controls-group">
                  <button
                    className="outline"
                    disabled={!imageResult || imageResult.page <= 1 || previewState.status === 'loading'}
                    onClick={() => imageResult && void loadImage(imageResult.page - 1)}
                  >
                    Prev
                  </button>
                  <span className="reader-page-label">
                    {imageResult
                      ? `${imageResult.unit === 'slide' ? 'Slide' : 'Page'} ${imageResult.page} of ${imageResult.total}`
                      : previewState.status === 'loading'
                        ? `Loading ${item.imageUnit ?? 'page'}…`
                        : previewState.status === 'error'
                          ? 'Preview unavailable'
                          : ''}
                  </span>
                  <button
                    className="outline"
                    disabled={
                      !imageResult ||
                      imageResult.page >= imageResult.total ||
                      previewState.status === 'loading'
                    }
                    onClick={() => imageResult && void loadImage(imageResult.page + 1)}
                  >
                    Next
                  </button>
                </div>
                <div className="reader-controls-group">
                  <button
                    className="outline icon-btn"
                    aria-label="Zoom out"
                    title="Zoom out"
                    disabled={!imageResult || (!fitWidth && zoom <= 50)}
                    onClick={() => adjustZoom(-25)}
                  >
                    <ZoomOut />
                  </button>
                  <span className="reader-zoom-label">{fitWidth ? 'Fit' : `${zoom}%`}</span>
                  <button
                    className="outline icon-btn"
                    aria-label="Zoom in"
                    title="Zoom in"
                    disabled={!imageResult || (!fitWidth && zoom >= 300)}
                    onClick={() => adjustZoom(25)}
                  >
                    <ZoomIn />
                  </button>
                  <button
                    className="outline"
                    disabled={!imageResult || fitWidth}
                    onClick={resetFitWidth}
                  >
                    Fit width
                  </button>
                </div>
              </>
            ) : (
              <>
                <span className="reader-page-label">
                  {textBuffer
                    ? `${textBuffer.length.toLocaleString()} / ${(textMeta?.totalCharacters ?? textBuffer.length).toLocaleString()} characters`
                    : previewState.status === 'loading'
                      ? 'Reading…'
                      : previewState.status === 'error'
                        ? 'Text unavailable'
                        : ''}
                </span>
                <div className="reader-controls-group">
                  {textMeta?.hasMore && textMeta.nextOffset !== null && (
                    <button
                      className="outline"
                      disabled={previewState.status === 'loading'}
                      onClick={() => void loadText(textMeta.nextOffset!)}
                    >
                      Load more
                    </button>
                  )}
                  <button className="outline" onClick={closeReader}>
                    Close
                  </button>
                </div>
              </>
            )}
          </footer>
        </dialog>
      )}
    </aside>
  );
}

export function LiveEventDetails({
  entry,
  workspace,
  close,
}: {
  entry: LiveActivityEntry;
  workspace: WorkspaceHook;
  close: () => void;
}) {
  const retryDisabled =
    workspace.actionBusy ||
    (!entry.isSync && (!entry.courseId || !entry.key));
  return (
    <aside aria-label="Event details">
        <header>
          <h2>Event details</h2>
          <button aria-label="Close details" title="Close details" onClick={close}>
            <X />
          </button>
        </header>
      <section key={entry.id}>
        <div className="file">
          {entry.item ? (
            <Mark item={markShape(entry.item.name, entry.item.extension)} />
          ) : entry.status === 'Failed' || entry.status === 'Waiting for auth' ? (
            <CircleAlert className="pdf" />
          ) : (
            <RefreshCw className="sync" />
          )}
          <div>
            <strong>{entry.label}</strong>
            <div>{entry.courseTitle || entry.status}</div>
          </div>
        </div>
        <div className="steps">
          <div>
            {entry.status === 'Completed' ? (
              <CircleCheck />
            ) : entry.status === 'Failed' || entry.status === 'Waiting for auth' ? (
              <CircleAlert />
            ) : (
              <RefreshCw />
            )}
            {entry.status}
          </div>
          {entry.progress && (
            <div>
              <Clock />
              {entry.progress.current} of {entry.progress.total} completed
            </div>
          )}
          {entry.error && (
            <div>
              <CircleAlert />
              {entry.error}
            </div>
          )}
          {entry.nextAction && (
            <div>
              <Clock />
              {entry.nextAction}
            </div>
          )}
        </div>
        <dl>
          <dt>Updated</dt>
          <dd>{formatDateTime(entry.updatedAt)}</dd>
          <dt>Requested</dt>
          <dd>{formatDateTime(entry.createdAt)}</dd>
          {entry.source && (
            <>
              <dt>Source</dt>
              <dd>{entry.source === 'cache' ? 'Local cache' : 'Brightspace'}</dd>
            </>
          )}
          {entry.item?.bytes != null && (
            <>
              <dt>File size</dt>
              <dd>{formatBytes(entry.item.bytes)}</dd>
            </>
          )}
        </dl>
        {entry.code && (
          <details className="tech-details">
            <summary>Technical details</summary>
            <dl>
              <dt>Reference</dt>
              <dd className="mono">{entry.code}</dd>
            </dl>
          </details>
        )}
        <div className="live-preview-actions">
          {entry.canCancel && (
            <button
              className="outline"
              disabled={workspace.actionBusy}
              onClick={() => void workspace.cancelRequest(entry.id)}
            >
              Cancel request
            </button>
          )}
          {entry.canRetry && (
            <button
              className="outline"
              disabled={retryDisabled}
              onClick={() => {
                if (entry.isSync) {
                  void workspace.syncNow(entry.semesterId, true);
                } else if (entry.courseId && entry.key) {
                  void workspace.requestDocument(entry.courseId, entry.key, true);
                }
              }}
            >
              <RotateCcw />
              Retry
            </button>
          )}
        </div>
        {workspace.actionError && (
          <p className="live-note" role="status">
            {workspace.actionError}
          </p>
        )}
      </section>
    </aside>
  );
}

function SemesterHeading({
  workspace,
  semester,
  subtitle,
  syncDisabled,
  syncLabel,
  syncTitle,
  hideSyncButton,
}: {
  workspace: WorkspaceHook;
  semester: { semesterId: string; title: string } | null;
  subtitle: string;
  syncDisabled: boolean;
  syncLabel: string;
  syncTitle?: string;
  hideSyncButton?: boolean;
}) {
  const options = getSemesterOptions(workspace.snapshot);
  const selectedId =
    workspace.selectedSemesterId && options.some((o: { semesterId: string }) => o.semesterId === workspace.selectedSemesterId)
      ? workspace.selectedSemesterId
      : (semester?.semesterId ?? options[0]?.semesterId ?? null);
  const selectedOption = options.find((o: { semesterId: string }) => o.semesterId === selectedId) ?? null;
  const displayTitle = selectedOption
    ? selectedOption.saved
      ? selectedOption.title
      : `${selectedOption.title} (not synced)`
    : (semester?.title ?? 'No semester synced');
  return (
    <header>
      <div className="live-heading">
        {options.length > 1 || (options.length === 1 && !options[0].saved) ? (
          <label className="semester-select">
            <span className="sr-only">Semester</span>
            <span className="semester-select-label" aria-hidden="true">
              {displayTitle}
            </span>
            <ChevronDown aria-hidden="true" />
            <select
              aria-label="Select semester"
              value={selectedId ?? ''}
              onChange={(e) => workspace.setSelectedSemesterId(e.target.value || null)}
            >
              {options.map((term: { semesterId: string; title: string; saved: boolean }) => (
                <option key={term.semesterId} value={term.semesterId}>
                  {term.saved ? term.title : `${term.title} (not synced)`}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <h1>{semester?.title ?? 'No semester synced'}</h1>
        )}
        <div role="status">{subtitle}</div>
      </div>
      {!hideSyncButton && (
        <button
          className="primary"
          disabled={syncDisabled}
          title={syncTitle}
          onClick={() => void workspace.syncNow(selectedOption?.semesterId ?? null, true)}
        >
          <RefreshCw />
          {syncLabel}
        </button>
      )}
    </header>
  );
}

export function LiveHome({
  workspace,
  home,
  chromeState,
  paused,
  canResume,
  resumeDisabled,
  onResumeRetrieval,
  selected,
  selectedEventId,
  choose,
  chooseEvent,
  viewAll,
  goIntegrations,
}: {
  workspace: WorkspaceHook;
  home: {
    semester: { semesterId: string; title: string; updatedAt: string } | null;
    selectedSemester: { semesterId: string; title: string; saved: boolean; updatedAt: string | null } | null;
    isUnsyncedSelection: boolean;
    courseCount: number;
    completeCourseCount: number;
    cachedCount: number;
    documentCount: number;
    lastSyncedAt: string | null;
    lastSyncedLabel: string;
    recentActivity: LiveActivityEntry[];
    recentDocuments: {
      id: string;
      selectionId: string | null;
      name: string;
      courseTitle: string;
      fetchedAt: number;
      when: string;
      item: LiveDocItem | null;
    }[];
  };
  chromeState: string;
  paused: boolean;
  canResume?: boolean;
  resumeDisabled?: boolean;
  onResumeRetrieval?: () => void;
  selected: string | null;
  selectedEventId?: string | null;
  choose: (id: string | null) => void;
  chooseEvent?: (evId: string, docSelectionId: string | null) => void;
  viewAll: () => void;
  goIntegrations: () => void;
}) {
  const activeSync = workspace.snapshot?.requests.some(
    (r) => r.kind === 'catalog-sync' && (r.state === 'queued' || r.state === 'fetching'),
  );
  const hasNeedsLogin = workspace.snapshot?.requests.some((r) => r.state === 'needs_login');
  const subtitle = workspace.loading
    ? 'Loading workspace…'
    : workspace.error
      ? workspace.error
      : home.isUnsyncedSelection
        ? 'Not synced yet'
        : home.semester
          ? `${home.courseCount} ${home.courseCount === 1 ? 'course' : 'courses'} · ${home.cachedCount} cached · Synced ${home.lastSyncedLabel.toLowerCase()}`
          : chromeState === 'Unpaired'
            ? 'Pair Chrome to sync your courses'
            : 'No catalog synced yet';
  const syncDisabled =
    workspace.loading ||
    workspace.actionBusy ||
    Boolean(workspace.error) ||
    chromeState === 'Unpaired' ||
    paused ||
    Boolean(activeSync);
  const hasSyncTarget = getSemesterOptions(workspace.snapshot).length > 0;
  return (
    <>
      <SemesterHeading
        workspace={workspace}
        semester={home.semester}
        subtitle={subtitle}
        syncDisabled={syncDisabled}
        syncLabel={activeSync ? 'Syncing…' : hasSyncTarget ? 'Sync now' : 'Discover terms'}
        syncTitle={
          paused
            ? 'Resume retrieval to sync.'
            : chromeState === 'Unpaired'
              ? 'Pair Chrome to sync.'
              : undefined
        }
        hideSyncButton={home.isUnsyncedSelection}
      />
      <WorkspaceStatusNotice
        workspace={workspace}
        chromeState={chromeState}
        paused={paused}
        hasNeedsLogin={hasNeedsLogin}
        onResumeRetrieval={onResumeRetrieval}
        resumeDisabled={resumeDisabled}
        canResume={canResume}
        goIntegrations={goIntegrations}
      />
      {workspace.actionError && (
        <div className="notice notice-error" role="status">
          {workspace.actionError}
        </div>
      )}
      {home.isUnsyncedSelection && home.selectedSemester ? (
        <UnsyncedSemesterState
          title={home.selectedSemester.title}
          semesterId={home.selectedSemester.semesterId}
          workspace={workspace}
          chromeState={chromeState}
          paused={paused}
        />
      ) : (
        <>
          <header>
            <h2>Recent activity</h2>
            <button onClick={viewAll}>
              View all <ArrowUpRight />
            </button>
          </header>
          {workspace.loading ? (
            <p role="status">Loading recent activity…</p>
          ) : home.recentActivity.length > 0 ? (
            <>
              <div className="row headings">
                Item<span>When</span>
              </div>
              {home.recentActivity.map((ev) => (
                <button
                  key={ev.id}
                  id={`home-ev-${ev.id}`}
                  className="item row"
                  aria-pressed={selectedEventId === ev.id}
                  onClick={() => {
                    if (ev.selectionId) {
                      if (chooseEvent) chooseEvent(ev.id, ev.selectionId);
                      else choose(ev.selectionId);
                    } else viewAll();
                  }}
                >
                  {ev.item ? (
                    <Mark item={markShape(ev.item.name, ev.item.extension)} />
                  ) : ev.status === 'Failed' || ev.status === 'Waiting for auth' ? (
                    <CircleAlert className="pdf" />
                  ) : (
                    <RefreshCw className="sync" />
                  )}
                  <span className="row-label">
                    {ev.label}
                    {ev.status !== 'Completed' && (
                      <small className="row-meta">{ev.detailText}</small>
                    )}
                  </span>
                  <span>{ev.status === 'Completed' ? ev.when : ev.status}</span>
                </button>
              ))}
            </>
          ) : home.recentDocuments.length > 0 ? (
            <>
              <div className="row headings">
                Cached file<span>Retrieved</span>
              </div>
              {home.recentDocuments.map((doc) => (
                <button
                  key={doc.id}
                  id={doc.selectionId ?? doc.id}
                  className="item row"
                  aria-pressed={Boolean(doc.selectionId && selected === doc.selectionId)}
                  disabled={!doc.selectionId}
                  onClick={() => doc.selectionId && choose(doc.selectionId)}
                >
                  <Mark item={markShape(doc.name, doc.item?.extension)} />
                  <span className="row-label">{doc.name}</span>
                  <span>{doc.when}</span>
                </button>
              ))}
            </>
          ) : (
            <p role="status">
              {home.semester
                ? 'No recent retrieval requests or cached files yet.'
                : 'Sync a semester from Chrome or click Discover terms once paired.'}
            </p>
          )}
        </>
      )}
    </>
  );
}

export function LiveLibrary({
  workspace,
  model,
  chromeState,
  paused,
  canResume,
  resumeDisabled,
  onResumeRetrieval,
  goIntegrations,
  selected,
  choose,
  revealNotice,
  onDismissRevealNotice,
  forcedExpand,
  onClearForcedExpand,
}: {
  workspace: WorkspaceHook;
  model: ReturnType<typeof import('./live-workspace.mjs').buildLibraryModel>;
  chromeState: string;
  paused: boolean;
  canResume?: boolean;
  resumeDisabled?: boolean;
  onResumeRetrieval?: () => void;
  goIntegrations?: () => void;
  selected: string | null;
  choose: (id: string | null) => void;
  revealNotice?: string | null;
  onDismissRevealNotice?: () => void;
  forcedExpand: string[];
  onClearForcedExpand: () => void;
}) {
  const [query, setQuery] = useState('');
  const [ext, setExt] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [openCourses, setOpenCourses] = useState<Set<string>>(() => new Set());
  const [openModules, setOpenModules] = useState<Set<string>>(() => new Set());
  const initializedRef = useRef(false);

  useEffect(() => {
    if (initializedRef.current || !model.courses.length) return;
    initializedRef.current = true;
    setOpenCourses(new Set(model.courses.slice(0, 2).map((c) => c.courseId)));
  }, [model.courses]);

  useEffect(() => {
    if (!forcedExpand.length) return;
    setQuery('');
    setExt('');
    setStatusFilter('all');
    const expandTargets = forcedExpand.filter((id) => id !== '__orphan__' && id !== '__clear__');
    if (expandTargets.length) {
      setOpenCourses((prev) => {
        const next = new Set(prev);
        for (const id of expandTargets) {
          if (id.startsWith('course:')) next.add(id.slice('course:'.length));
          else {
            const parts = id.split(':');
            if (parts.length >= 2) next.add(parts[1]);
          }
        }
        return next;
      });
      setOpenModules((prev) => {
        const next = new Set(prev);
        for (const id of expandTargets) if (!id.startsWith('course:')) next.add(id);
        return next;
      });
    }
    onClearForcedExpand();
  }, [forcedExpand, onClearForcedExpand]);

  const filtered = useMemo(
    () => filterLibraryModel(model, { query, ext, status: statusFilter }),
    [model, query, ext, statusFilter],
  );
  const filtering = Boolean(query.trim() || ext || statusFilter !== 'all');
  const hasFilterChips = Boolean(ext || statusFilter !== 'all');
  const activeSync = workspace.snapshot?.requests.some(
    (r) => r.kind === 'catalog-sync' && (r.state === 'queued' || r.state === 'fetching'),
  );
  const hasNeedsLogin = workspace.snapshot?.requests.some((r) => r.state === 'needs_login');
  const subtitle = workspace.loading
    ? 'Loading library…'
    : workspace.error
      ? workspace.error
      : model.isUnsyncedSelection
        ? 'Not synced yet'
        : `${model.counts.courseCount} ${model.counts.courseCount === 1 ? 'course' : 'courses'} · ${model.counts.cachedCount} cached files · Catalog only`;
  const syncDisabled =
    workspace.loading ||
    workspace.actionBusy ||
    Boolean(workspace.error) ||
    chromeState === 'Unpaired' ||
    paused ||
    Boolean(activeSync);
  const selectedTypeLabel =
    ext === UNKNOWN_EXTENSION ? 'Other' : ext ? ext.toUpperCase() : 'All types';
  const selectedStatusLabel =
    LIBRARY_STATUS_FILTERS.find((f) => f.value === statusFilter)?.label ?? 'All items';

  function clearAllFilters() {
    setQuery('');
    setExt('');
    setStatusFilter('all');
  }

  function renderTree(
    items: (LiveDocItem | LiveModuleItem)[],
    parentKey: string | null,
    depth: number,
  ): React.ReactNode {
    const children = items
      .filter((item) => item.parentKey === parentKey)
      .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
    return children.map((entry) => {
      if (entry.kind === 'module') {
        const expanded = filtering
          ? filtered.expandedModules.has(entry.selectionId) || openModules.has(entry.selectionId)
          : openModules.has(entry.selectionId);
        return (
          <div key={entry.selectionId}>
            <button
              id={entry.selectionId}
              className="folder nested"
              aria-expanded={expanded}
              style={{ paddingLeft: `${Math.min(depth, 5) * 1.15 + 1.4}rem` }}
              onClick={() => {
                setOpenModules((prev) => {
                  const next = new Set(prev);
                  if (next.has(entry.selectionId)) next.delete(entry.selectionId);
                  else next.add(entry.selectionId);
                  return next;
                });
              }}
            >
              {expanded ? <ChevronDown /> : <ChevronRight />}
              <Folder />
              <span className="row-label">{entry.title}</span>
            </button>
            {expanded && renderTree(items, entry.key, depth + 1)}
          </div>
        );
      }
      return (
        <button
          id={entry.selectionId}
          key={entry.selectionId}
          className="row item child"
          aria-pressed={selected === entry.selectionId}
          style={{ paddingLeft: `${Math.min(depth, 5) * 1.15 + 0.6}rem` }}
          onClick={() => choose(entry.selectionId)}
        >
          <Mark item={markShape(entry.name, entry.extension)} />
          <span className="row-label">{entry.name}</span>
          <AvailabilityBadge item={entry} />
        </button>
      );
    });
  }

  return (
    <>
      <SemesterHeading
        workspace={workspace}
        semester={model.semester}
        subtitle={subtitle}
        syncDisabled={syncDisabled}
        syncLabel={activeSync ? 'Syncing…' : 'Sync now'}
        syncTitle={
          paused
            ? 'Resume retrieval to sync.'
            : chromeState === 'Unpaired'
              ? 'Pair Chrome to sync.'
              : undefined
        }
        hideSyncButton={model.isUnsyncedSelection}
      />
      <WorkspaceStatusNotice
        workspace={workspace}
        chromeState={chromeState}
        paused={paused}
        hasNeedsLogin={hasNeedsLogin}
        onResumeRetrieval={onResumeRetrieval}
        resumeDisabled={resumeDisabled}
        canResume={canResume}
        goIntegrations={goIntegrations}
      />
      {revealNotice && (
        <div className="notice" role="status">
          <span>{revealNotice}</span>
          {onDismissRevealNotice && (
            <button onClick={onDismissRevealNotice} aria-label="Dismiss notice">
              Dismiss
            </button>
          )}
        </div>
      )}
      {model.isUnsyncedSelection && model.selectedSemester ? (
        <UnsyncedSemesterState
          title={model.selectedSemester.title}
          semesterId={model.selectedSemester.semesterId}
          workspace={workspace}
          chromeState={chromeState}
          paused={paused}
        />
      ) : (
        <>
          <div className="find">
            <label>
              <Search />
              <input
                type="search"
                aria-label="Search library"
                placeholder="Search courses, modules, or files"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <label
              title={`File type: ${selectedTypeLabel}`}
              className={ext ? 'filter-select filtered' : 'filter-select'}
            >
              <Funnel />
              <span className="filter-select-label">{selectedTypeLabel}</span>
              <ChevronDown className="filter-chevron" />
              <select
                aria-label="Filter file type"
                value={ext}
                onChange={(e) => setExt(e.target.value)}
              >
                <option value="">All types</option>
                {model.extensions.map((value: string) => (
                  <option key={value} value={value}>
                    {value.toUpperCase()}
                  </option>
                ))}
                {model.hasUnknownType && <option value={UNKNOWN_EXTENSION}>Other</option>}
              </select>
            </label>
            <label
              title={`Availability: ${selectedStatusLabel}`}
              className={statusFilter !== 'all' ? 'filter-select filtered' : 'filter-select'}
            >
              <Lock />
              <span className="filter-select-label">{selectedStatusLabel}</span>
              <ChevronDown className="filter-chevron" />
              <select
                aria-label="Filter availability"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
              >
                {LIBRARY_STATUS_FILTERS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {hasFilterChips && (
            <div className="filter-chips" role="group" aria-label="Active filters">
              {ext && (
                <button
                  className="filter-chip"
                  aria-label={`Remove type filter ${selectedTypeLabel}`}
                  onClick={() => setExt('')}
                >
                  <span>Type: {selectedTypeLabel}</span>
                  <X />
                </button>
              )}
              {statusFilter !== 'all' && (
                <button
                  className="filter-chip"
                  aria-label={`Remove status filter ${selectedStatusLabel}`}
                  onClick={() => setStatusFilter('all')}
                >
                  <span>Status: {selectedStatusLabel}</span>
                  <X />
                </button>
              )}
              <button className="filter-clear" onClick={clearAllFilters}>
                Clear filters
              </button>
            </div>
          )}
          <div className="row headings">
            Name<span>Status</span>
          </div>
          {workspace.snapshot?.truncated && (
            <p className="live-note" role="status">
              Catalog exceeded the workspace response limit; showing a partial snapshot.
            </p>
          )}
          <div className="live-library-tree">
            {workspace.loading ? (
              <p role="status">Loading catalog…</p>
            ) : workspace.error ? (
              <p role="status">{workspace.error}</p>
            ) : !filtered.courses.length && !filtered.orphanCached.length ? (
              <div className="empty-state compact" role="status">
                <p>
                  {filtering
                    ? 'No matching items for the current filters.'
                    : 'No courses synced yet. Browsing never downloads files automatically.'}
                </p>
                {filtering && (
                  <button className="outline" onClick={clearAllFilters}>
                    Clear filters
                  </button>
                )}
              </div>
            ) : (
        <>
          {filtered.courses.map(({ course, items }) => {
            const expanded = filtering || openCourses.has(course.courseId);
            return (
              <div key={course.courseId}>
                <button
                  id={`course:${course.courseId}`}
                  className="folder"
                  aria-expanded={expanded}
                  onClick={() => {
                    setOpenCourses((prev) => {
                      const next = new Set(prev);
                      if (next.has(course.courseId)) next.delete(course.courseId);
                      else next.add(course.courseId);
                      return next;
                    });
                  }}
                >
                  {expanded ? <ChevronDown /> : <ChevronRight />}
                  <Folder />
                  <span className="row-label">{course.title}</span>
                  {course.status === 'failed' && (
                    <span className="live-badge unsupported">
                      {course.stale ? 'Stale' : 'Sync failed'}
                    </span>
                  )}
                </button>
                {expanded &&
                  (course.status === 'failed' && !items.length ? (
                    <p className="live-note" role="status">
                      {sanitizeUserMessage(course.error, 'Could not scan this course.') ||
                        'Could not scan this course.'}
                    </p>
                  ) : (
                    renderTree(items, null, 1)
                  ))}
              </div>
            );
          })}
          {filtered.orphanCached.length > 0 && (
            <div id="orphan-cached-group" tabIndex={-1}>
              <div className="folder">
                <Lock />
                <span className="row-label">Cached outside current semester</span>
              </div>
              {filtered.orphanCached.map((entry: LiveDocItem) => (
                <button
                  id={entry.selectionId}
                  key={entry.selectionId}
                  className="row item child"
                  aria-pressed={selected === entry.selectionId}
                  onClick={() => choose(entry.selectionId)}
                >
                  <Mark item={markShape(entry.name, entry.extension)} />
                  <span className="row-label">{entry.name}</span>
                  <AvailabilityBadge item={entry} />
                </button>
              ))}
            </div>
          )}
        </>
      )}
      </div>
        </>
      )}
    </>
  );
}

export function LiveActivity({
  workspace,
  entries,
  selected,
  choose,
  paused,
  toggle,
  pauseDisabled,
  retrievalStatus,
  chromeState,
  goIntegrations,
}: {
  workspace: WorkspaceHook;
  entries: LiveActivityEntry[];
  selected: string | null;
  choose: (id: string | null) => void;
  paused: boolean;
  toggle: () => void;
  pauseDisabled: boolean;
  retrievalStatus?: string;
  chromeState: string;
  goIntegrations: () => void;
}) {
  const [filter, setFilter] = useState('All');
  const visible: LiveActivityEntry[] = filterActivity(entries, filter);
  const hasNeedsLogin = entries.some((e) => e.state === 'needs_login');
  return (
    <>
      <header>
        <h1>Activity</h1>
        <div className="actions">
          {retrievalStatus ? (
            <span role="status">{retrievalStatus}</span>
          ) : !paused ? (
            <button className="outline" onClick={toggle} disabled={pauseDisabled}>
              <Pause />
              Pause retrieval
            </button>
          ) : null}
        </div>
      </header>
      <WorkspaceStatusNotice
        workspace={workspace}
        chromeState={chromeState}
        paused={paused}
        hasNeedsLogin={hasNeedsLogin}
        onResumeRetrieval={toggle}
        resumeDisabled={pauseDisabled}
        canResume={!retrievalStatus}
        goIntegrations={goIntegrations}
      />
      <Tabs
        labels={[...ACTIVITY_FILTERS]}
        value={filter}
        change={(next) => {
          setFilter(next);
          if (!filterActivity(entries, next).some((e: LiveActivityEntry) => e.id === selected)) {
            choose(null);
          }
        }}
      />
      {workspace.loading ? (
        <p role="status">Loading activity…</p>
      ) : workspace.error ? (
        <p role="status">{workspace.error}</p>
      ) : !visible.length ? (
        <p role="status">
          {entries.length ? `No ${filter.toLowerCase()} requests.` : 'No recent requests recorded.'}
        </p>
      ) : (
        [...new Set(visible.map((e) => e.day))].map((day) => (
          <div key={day} className="day">
            <h3>{day}</h3>
            {visible
              .filter((e) => e.day === day)
              .map((e) => (
                <button
                  id={`activity-${e.id}`}
                  className="item row"
                  key={e.id}
                  aria-pressed={selected === e.id}
                  onClick={() => choose(e.id)}
                >
                  {e.item ? (
                    <Mark item={markShape(e.item.name, e.item.extension)} />
                  ) : e.status === 'Failed' || e.status === 'Waiting for auth' ? (
                    <CircleAlert className="pdf" />
                  ) : (
                    <RefreshCw className="sync" />
                  )}
                  <span className="row-label">
                    {e.label}
                    {e.status !== 'Completed' && (
                      <small className="row-meta">{e.detailText}</small>
                    )}
                  </span>
                  <span>{e.status === 'Completed' ? e.when : e.status}</span>
                  {e.progress && (e.status === 'Retrieving' || e.status === 'Queued') && (
                    <progress
                      aria-label="Sync progress"
                      value={e.progress.current}
                      max={e.progress.total}
                    />
                  )}
                </button>
              ))}
          </div>
        ))
      )}
      <p className="live-note">
        Showing recent request history retained by the companion (up to 100 entries).
      </p>
    </>
  );
}

export function LiveCommandResults({
  model,
  query,
  onPick,
}: {
  model: ReturnType<typeof import('./live-workspace.mjs').buildLibraryModel>;
  query: string;
  onPick: (result: {
    kind: 'course' | 'module' | 'document';
    id: string;
    courseId: string;
    selectionId: string | null;
    expandModuleIds: string[];
  }) => void;
}) {
  const results = useMemo(() => searchWorkspace(model, query, 40), [model, query]);
  if (!results.length) {
    return (
      <div className="command-results">
        <p className="command-empty" role="status">
          {model.isUnsyncedSelection
            ? 'This semester hasn’t been synced yet.'
            : model.courses.length || model.orphanCached.length
              ? 'No matching courses, modules, or files'
              : 'No synced courses yet'}
        </p>
      </div>
    );
  }
  return (
    <div className="command-results">
      {results.map((result: any) => (
        <button
          className="result live-search-result"
          key={result.id}
          onClick={() => onPick(result)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') (e.currentTarget.nextElementSibling as HTMLElement)?.focus();
            if (e.key === 'ArrowUp') {
              const prev = e.currentTarget.previousElementSibling as HTMLElement | null;
              if (prev) prev.focus();
              else e.currentTarget.closest('dialog')?.querySelector('input')?.focus();
            }
          }}
        >
          {result.kind === 'document' && result.item ? (
            <Mark item={markShape(result.item.name, result.item.extension)} />
          ) : (
            <Folder />
          )}
          <div>
            <div>{result.title}</div>
            <small>{result.subtitle}</small>
          </div>
        </button>
      ))}
    </div>
  );
}
