import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FullscreenViewer } from '@common/FullscreenViewer';
import { MarkdownView } from '@common/MarkdownView';
import { Button } from '@common/Button';
import {
  IconCopy,
  IconLinkExternal,
  IconPackage,
  IconPencil,
  IconPlus,
  IconTrash,
} from '@common/icons';
import { useT } from '@lib/locale-context';
import { copyTextToClipboard } from '@lib/copy-to-clipboard';
import { resolveMermaidColorMode } from '@lib/ondine-client';
import {
  artifactCommitStatus,
  buildGithubArtifactsUrl,
  extractArtifactLinkUrl,
  isArtifactHtml,
  isArtifactLink,
  mergeArtifactDetail,
  removeArtifactByNumber,
  shortCommitSha,
  sortPrArtifacts,
  type PrArtifact,
  type PrArtifactType,
  type PrArtifactVersion,
} from '@lib/pr-artifacts';
import './ArtifactsViewer.css';

function typeLabelKey(type: PrArtifactType): string {
  if (type === 'embedded_html') return 'artifacts_type_embedded_html';
  if (type === 'plan') return 'artifacts_type_plan';
  if (type === 'link') return 'artifacts_type_link';
  return 'artifacts_type_generic';
}

function resolveSandboxFrameUrl(): string | null {
  try {
    const url = (globalThis as any).chrome?.runtime?.getURL?.(
      'src/shell/artifact-sandbox.html'
    );
    if (typeof url === 'string' && url.startsWith('chrome-extension://')) {
      return url;
    }
  } catch {
    /* non-extension test environment */
  }
  return null;
}

function ArtifactHtmlPreview({
  html,
  title,
  note,
}: {
  html: string;
  title: string;
  note: string;
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const readyRef = useRef(false);
  const tokenRef = useRef(0);
  const sandboxUrl = useMemo(() => resolveSandboxFrameUrl(), []);
  const colorMode = resolveMermaidColorMode();

  const postHtml = useCallback(() => {
    const frame = iframeRef.current;
    if (!frame?.contentWindow) return;
    tokenRef.current += 1;
    try {
      frame.contentWindow.postMessage(
        {
          type: 'prp-artifact-html',
          token: tokenRef.current,
          html,
          colorMode,
        },
        '*'
      );
    } catch {
      /* ignore detached frame */
    }
  }, [html, colorMode]);

  const postHtmlRef = useRef(postHtml);
  postHtmlRef.current = postHtml;

  useEffect(() => {
    if (!sandboxUrl) return undefined;
    readyRef.current = false;
    const onMsg = (ev: MessageEvent) => {
      if (ev.source !== iframeRef.current?.contentWindow) return;
      if (ev.data?.type === 'prp-artifact-sandbox-ready') {
        readyRef.current = true;
        postHtmlRef.current();
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [sandboxUrl]);

  useEffect(() => {
    if (sandboxUrl && readyRef.current) {
      postHtml();
    }
  }, [sandboxUrl, postHtml]);

  return (
    <div className="prp-artifacts__body prp-artifacts__body--html">
      <div className="prp-artifacts__sandbox-bar" data-prp-artifact-sandbox-bar="1">
        <span>{note}</span>
      </div>
      {sandboxUrl ? (
        <iframe
          ref={iframeRef}
          className="prp-artifacts__iframe"
          src={sandboxUrl}
          title={title}
          referrerPolicy="no-referrer"
          data-prp-artifact-iframe="sandbox"
          onLoad={() => {
            readyRef.current = true;
            postHtml();
          }}
        />
      ) : (
        <iframe
          className="prp-artifacts__iframe"
          sandbox=""
          srcDoc={html}
          title={title}
          referrerPolicy="no-referrer"
          data-prp-artifact-iframe="srcdoc-static"
        />
      )}
    </div>
  );
}

export interface ArtifactsViewerProps {
  open: boolean;
  detail: any;
  artifacts: PrArtifact[];
  activeArtifactNumber: number | null;
  initialCreateMode?: boolean;
  onSelectArtifact: (artifactNumber: number | null) => void;
  onClose: () => void;
  onFetchArtifactDetail?: (
    artifactId: number | string
  ) => Promise<{ artifact: PrArtifact | null; versions: PrArtifactVersion[]; hasNextPage: boolean }>;
  onPutArtifact?: (payload: {
    name: string;
    body: string;
    type: PrArtifactType;
    commitOid?: string;
  }) => Promise<PrArtifact | null>;
  onPatchArtifact?: (
    artifactNumber: number,
    payload: { body: string; commitOid?: string; name?: string }
  ) => Promise<PrArtifact | null>;
  onDeleteArtifact?: (artifactNumber: number) => Promise<any>;
  onPatchDetail?: (patch: Record<string, any>) => any;
  onActionMsg?: (msg: string) => void;
}

export function ArtifactsViewer({
  open,
  detail,
  artifacts,
  activeArtifactNumber,
  initialCreateMode = false,
  onSelectArtifact,
  onClose,
  onFetchArtifactDetail,
  onPutArtifact,
  onPatchArtifact,
  onDeleteArtifact,
  onPatchDetail,
  onActionMsg,
}: ArtifactsViewerProps) {
  const t = useT();
  const headSha = detail?.headSha || null;
  const sorted = useMemo(
    () => sortPrArtifacts(artifacts, headSha),
    [artifacts, headSha]
  );

  const [viewMode, setViewMode] = useState<'preview' | 'source'>('preview');
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [versionsByNumber, setVersionsByNumber] = useState<
    Record<number, PrArtifactVersion[]>
  >({});
  const [loadingVersionsFor, setLoadingVersionsFor] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);

  const [mode, setMode] = useState<'view' | 'create' | 'edit'>(
    initialCreateMode ? 'create' : 'view'
  );
  const [draftName, setDraftName] = useState('');
  const [draftType, setDraftType] = useState<'generic' | 'embedded_html'>('generic');
  const [draftBody, setDraftBody] = useState('');
  const [tieCommit, setTieCommit] = useState(true);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const headShaRef = useRef(headSha);
  headShaRef.current = headSha;
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    const justOpened = !wasOpenRef.current;
    wasOpenRef.current = true;
    if (!justOpened && !initialCreateMode) return;
    setMode(initialCreateMode ? 'create' : 'view');
    setFormError('');
    setConfirmDelete(false);
    if (initialCreateMode) {
      setDraftName('');
      setDraftType('generic');
      setDraftBody('');
      setTieCommit(Boolean(headShaRef.current));
    }
  }, [open, initialCreateMode]);

  const activeArtifact = useMemo(() => {
    if (!sorted.length) return null;
    if (activeArtifactNumber != null) {
      const hit = sorted.find((a) => a.number === activeArtifactNumber);
      if (hit) return hit;
    }
    return sorted[0];
  }, [sorted, activeArtifactNumber]);

  const activeNum = activeArtifact?.number ?? null;

  useEffect(() => {
    setViewMode('preview');
    setSelectedVersion(null);
    setConfirmDelete(false);
    setFormError('');
    if (mode === 'edit') setMode('view');
  }, [activeNum]);

  const latestArtifactsRef = useRef(artifacts);
  latestArtifactsRef.current = artifacts;
  const fetchDetailRef = useRef(onFetchArtifactDetail);
  fetchDetailRef.current = onFetchArtifactDetail;
  const patchDetailRef = useRef(onPatchDetail);
  patchDetailRef.current = onPatchDetail;
  const versionsRef = useRef(versionsByNumber);
  versionsRef.current = versionsByNumber;

  // Lazy-fetch retained version history when an artifact is selected
  useEffect(() => {
    if (!open || mode !== 'view' || !activeNum || activeNum <= 0) {
      return undefined;
    }
    const num = activeNum;
    const currentArt = latestArtifactsRef.current.find((a) => a.number === num);
    if (
      Array.isArray(currentArt?.versions) &&
      currentArt.versions.length > 0
    ) {
      setVersionsByNumber((prev) =>
        prev[num] ? prev : { ...prev, [num]: currentArt.versions! }
      );
      return undefined;
    }
    if (versionsRef.current[num] || typeof fetchDetailRef.current !== 'function') {
      return undefined;
    }
    let cancelled = false;
    setLoadingVersionsFor(num);
    void fetchDetailRef
      .current(num)
      .then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res?.versions) ? res.versions : [];
        setVersionsByNumber((prev) => ({ ...prev, [num]: list }));
        if (res?.artifact && typeof patchDetailRef.current === 'function') {
          patchDetailRef.current({
            artifacts: mergeArtifactDetail(
              latestArtifactsRef.current,
              res.artifact
            ),
          });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setVersionsByNumber((prev) => ({ ...prev, [num]: [] }));
        }
      })
      .finally(() => {
        setLoadingVersionsFor((cur) => (cur === num ? null : cur));
      });
    return () => {
      cancelled = true;
      setLoadingVersionsFor((cur) => (cur === num ? null : cur));
    };
  }, [open, mode, activeNum]);

  const resolvedWebOrigin = useMemo(() => {
    if (typeof detail?.webOrigin === 'string' && detail.webOrigin.trim()) {
      return detail.webOrigin.trim();
    }
    if (typeof detail?.htmlUrl === 'string' && detail.htmlUrl.trim()) {
      try {
        const u = new URL(detail.htmlUrl.trim());
        if (u.protocol === 'https:' || u.protocol === 'http:') return u.origin;
      } catch {
        /* ignore invalid htmlUrl */
      }
    }
    return undefined;
  }, [detail?.webOrigin, detail?.htmlUrl]);

  if (!open) return null;

  const versions =
    (activeNum != null ? versionsByNumber[activeNum] : null) ||
    activeArtifact?.versions ||
    [];
  const activeVersionObj =
    selectedVersion != null
      ? versions.find((v) => v.version === selectedVersion) || null
      : null;

  const displayedBody = activeVersionObj
    ? activeVersionObj.body
    : activeArtifact?.body || '';
  const displayedCommitOid = activeVersionObj
    ? activeVersionObj.commitOid
    : activeArtifact?.commitOid || null;
  const commitStatus = artifactCommitStatus(
    { commitOid: displayedCommitOid },
    headSha
  );
  const statusLabel =
    commitStatus === 'current'
      ? t('artifacts_status_current')
      : commitStatus === 'outdated'
        ? t('artifacts_status_outdated', {
            sha: shortCommitSha(displayedCommitOid),
          })
        : t('artifacts_status_unpinned');

  const githubArtifactsUrl = buildGithubArtifactsUrl(
    detail?.owner,
    detail?.repo,
    detail?.number,
    detail?.htmlUrl,
    resolvedWebOrigin
  );
  const canCreate = typeof onPutArtifact === 'function';
  const canEdit =
    Boolean(activeArtifact && activeArtifact.number > 0) &&
    typeof onPatchArtifact === 'function' &&
    activeArtifact?.type !== 'link';
  const canDelete =
    Boolean(activeArtifact && activeArtifact.number > 0) &&
    typeof onDeleteArtifact === 'function';

  const startCreate = () => {
    setMode('create');
    setDraftName('');
    setDraftType('generic');
    setDraftBody('');
    setTieCommit(Boolean(headSha));
    setFormError('');
    setConfirmDelete(false);
  };

  const startEdit = () => {
    if (!activeArtifact) return;
    setSelectedVersion(null);
    setMode('edit');
    setDraftName(activeArtifact.name);
    setDraftType(
      activeArtifact.type === 'embedded_html' ? 'embedded_html' : 'generic'
    );
    setDraftBody(activeArtifact.body || '');
    setTieCommit(Boolean(headSha));
    setFormError('');
    setConfirmDelete(false);
  };

  const handleSave = async () => {
    setFormError('');
    if (mode === 'create' && !draftName.trim()) {
      setFormError(t('artifacts_name_required'));
      return;
    }
    if (!draftBody.trim()) {
      setFormError(t('artifacts_body_required'));
      return;
    }
    setSaving(true);
    try {
      let saved: PrArtifact | null = null;
      const commitOid = tieCommit && headSha ? String(headSha) : undefined;
      if (mode === 'create' && onPutArtifact) {
        saved = await onPutArtifact({
          name: draftName.trim(),
          body: draftBody,
          type: draftType,
          commitOid,
        });
      } else if (mode === 'edit' && activeArtifact && onPatchArtifact) {
        saved = await onPatchArtifact(activeArtifact.number, {
          body: draftBody,
          commitOid,
        });
      }
      if (!saved) {
        setFormError(t('artifacts_load_error'));
        return;
      }
      const nextList = mergeArtifactDetail(latestArtifactsRef.current, saved, {
        replaceVersions: true,
      });
      if (typeof onPatchDetail === 'function') {
        const ack = onPatchDetail({ artifacts: nextList });
        if (ack?.status === 'stale') return;
        if (ack && ack.status !== 'applied') {
          setFormError(String(ack.error || t('artifacts_load_error')));
          return;
        }
      }
      // Drop cached version list so the newly created version reloads
      if (saved.number > 0) {
        setVersionsByNumber((prev) => {
          const copy = { ...prev };
          delete copy[saved!.number];
          return copy;
        });
        onSelectArtifact(saved.number);
      }
      setSelectedVersion(null);
      onActionMsg?.(t('artifacts_saved'));
      setMode('view');
      setViewMode('preview');
    } catch (err: any) {
      setFormError(String(err?.message || t('artifacts_load_error')));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!activeArtifact || !onDeleteArtifact) return;
    setSaving(true);
    setFormError('');
    try {
      const targetNum = activeArtifact.number;
      await onDeleteArtifact(targetNum);
      const nextList = removeArtifactByNumber(
        latestArtifactsRef.current,
        targetNum
      );
      if (typeof onPatchDetail === 'function') {
        const ack = onPatchDetail({ artifacts: nextList });
        if (ack?.status === 'stale') return;
        if (ack && ack.status !== 'applied') {
          setFormError(String(ack.error || t('artifacts_load_error')));
          return;
        }
      }
      setVersionsByNumber((prev) => {
        if (!(targetNum in prev)) return prev;
        const copy = { ...prev };
        delete copy[targetNum];
        return copy;
      });
      setConfirmDelete(false);
      const nextSorted = sortPrArtifacts(nextList, headShaRef.current);
      onSelectArtifact(nextSorted[0]?.number ?? null);
      onActionMsg?.(t('artifacts_deleted'));
    } catch (err: any) {
      setFormError(String(err?.message || t('artifacts_load_error')));
    } finally {
      setSaving(false);
    }
  };

  const handleCopySource = async () => {
    const ok = await copyTextToClipboard(displayedBody);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    }
  };

  const countLabel =
    sorted.length === 1
      ? t('artifacts_count_one')
      : t('artifacts_count_n', { count: String(sorted.length) });

  const headerActions = (
    <>
      {githubArtifactsUrl ? (
        <a
          className="prp-btn prp-btn--sm"
          href={githubArtifactsUrl}
          target="_blank"
          rel="noopener noreferrer"
          style={{ textDecoration: 'none' }}
        >
          <IconLinkExternal size={13} aria-hidden="true" />
          <span>{t('artifacts_open_github')}</span>
        </a>
      ) : null}
    </>
  );

  return (
    <FullscreenViewer
      layer="artifacts"
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <IconPackage size={15} aria-hidden="true" />
          <span>{t('meta_artifacts')}</span>
          <span className="prp-artifacts__chip">{countLabel}</span>
        </span>
      }
      ariaLabel={t('meta_artifacts')}
      actions={headerActions}
      onClose={onClose}
      closeLabel={t('header_close')}
      stageClassName="prp-artifacts-stage"
    >
      <div className="prp-artifacts" data-prp-artifacts-root="1">
        <aside className="prp-artifacts__sidebar" aria-label={t('meta_artifacts')}>
          <div className="prp-artifacts__sidebar-head">
            <span className="prp-artifacts__sidebar-title">{countLabel}</span>
            {canCreate ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={startCreate}
                disabled={saving}
                data-prp-artifact-new="1"
              >
                <IconPlus size={12} aria-hidden="true" />
                <span>{t('artifacts_new')}</span>
              </Button>
            ) : null}
          </div>
          <ul className="prp-artifacts__list">
            {sorted.map((art) => {
              const st = artifactCommitStatus(art, headSha);
              const isSelected =
                mode !== 'create' && activeArtifact?.number === art.number;
              return (
                <li key={art.number > 0 ? `n:${art.number}` : String(art.id)}>
                  <button
                    type="button"
                    className={`prp-artifacts__list-btn${
                      isSelected ? ' prp-artifacts__list-btn--active' : ''
                    }`}
                    onClick={() => {
                      setMode('view');
                      onSelectArtifact(art.number);
                    }}
                    data-prp-artifact-nav={String(art.number)}
                  >
                    <span className="prp-artifacts__list-row">
                      <span
                        className={`prp-aside-artifacts__dot prp-aside-artifacts__dot--${st}`}
                        aria-hidden="true"
                      />
                      <span className="prp-artifacts__list-name">{art.name}</span>
                      <span className="prp-aside-artifacts__type">
                        {t(typeLabelKey(art.type))}
                      </span>
                    </span>
                    <span className="prp-artifacts__list-meta">
                      {art.updatedByLogin || art.creatorLogin ? (
                        <span>
                          {t('artifacts_updated_by', {
                            user: String(art.updatedByLogin || art.creatorLogin),
                          })}
                        </span>
                      ) : null}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </aside>

        <section className="prp-artifacts__main">
          {mode === 'create' || mode === 'edit' ? (
            <div className="prp-artifacts__body">
              <div className="prp-artifacts__form" data-prp-artifact-form={mode}>
                <div className="prp-artifacts__form-row">
                  <input
                    type="text"
                    className="prp-artifacts__input"
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    placeholder={t('artifacts_name_placeholder')}
                    disabled={mode === 'edit' || saving}
                    data-prp-artifact-name-input="1"
                  />
                  {mode === 'create' ? (
                    <select
                      className="prp-artifacts__version-select"
                      value={draftType}
                      onChange={(e) =>
                        setDraftType(
                          e.target.value === 'embedded_html'
                            ? 'embedded_html'
                            : 'generic'
                        )
                      }
                      aria-label={t('artifacts_type_label')}
                      disabled={saving}
                      data-prp-artifact-type-select="1"
                    >
                      <option value="generic">{t('artifacts_type_generic')}</option>
                      <option value="embedded_html">
                        {t('artifacts_type_embedded_html')}
                      </option>
                    </select>
                  ) : null}
                </div>
                <textarea
                  className="prp-artifacts__textarea"
                  value={draftBody}
                  onChange={(e) => setDraftBody(e.target.value)}
                  placeholder={t('artifacts_body_placeholder')}
                  disabled={saving}
                  data-prp-artifact-body-input="1"
                />
                {headSha ? (
                  <label className="prp-artifacts__checkbox">
                    <input
                      type="checkbox"
                      checked={tieCommit}
                      onChange={(e) => setTieCommit(e.target.checked)}
                      disabled={saving}
                    />
                    <span>
                      {t('artifacts_tie_commit', { sha: shortCommitSha(headSha) })}
                    </span>
                  </label>
                ) : null}
                {formError ? (
                  <div className="prp-artifacts__error" role="alert">
                    {formError}
                  </div>
                ) : null}
                <div className="prp-artifacts__form-row">
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => {
                      void handleSave();
                    }}
                    disabled={saving}
                    data-prp-artifact-save="1"
                  >
                    {saving ? t('cta_working') : t('cta_save')}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setMode('view');
                      setFormError('');
                    }}
                    disabled={saving}
                  >
                    {t('cta_cancel')}
                  </Button>
                </div>
              </div>
            </div>
          ) : !activeArtifact ? (
            <div className="prp-artifacts__empty">
              <IconPackage size={28} aria-hidden="true" />
              <div>{t('artifacts_empty')}</div>
              {canCreate ? (
                <Button size="sm" variant="primary" onClick={startCreate}>
                  <IconPlus size={13} aria-hidden="true" />
                  <span>{t('artifacts_new')}</span>
                </Button>
              ) : null}
            </div>
          ) : (
            <>
              <div className="prp-artifacts__toolbar">
                <div className="prp-artifacts__toolbar-left">
                  <h3 className="prp-artifacts__title" title={activeArtifact.name}>
                    {activeArtifact.name}
                  </h3>
                  <span className="prp-artifacts__chip">
                    {t(typeLabelKey(activeArtifact.type))}
                  </span>
                  <span
                    className={`prp-artifacts__chip prp-artifacts__chip--${commitStatus}`}
                    data-prp-artifact-commit-status={commitStatus}
                  >
                    {statusLabel}
                  </span>
                  {loadingVersionsFor === activeArtifact.number ? (
                    <span className="prp-muted" style={{ fontSize: 11 }}>
                      {t('artifacts_versions_loading')}
                    </span>
                  ) : versions.length > 1 ? (
                    <select
                      className="prp-artifacts__version-select"
                      value={
                        selectedVersion != null
                          ? String(selectedVersion)
                          : String(versions[0].version)
                      }
                      onChange={(e) => {
                        const n = Number(e.target.value);
                        setSelectedVersion(
                          n === versions[0].version ? null : n
                        );
                      }}
                      data-prp-artifact-version-select="1"
                    >
                      {versions.map((v) => (
                        <option key={v.version} value={String(v.version)}>
                          {t('artifacts_version_label', {
                            version: String(v.version),
                          })}
                          {v.commitOid ? ` · ${shortCommitSha(v.commitOid)}` : ''}
                        </option>
                      ))}
                    </select>
                  ) : null}
                </div>

                <div className="prp-artifacts__toolbar-right">
                  {!isArtifactLink(activeArtifact) ? (
                    <div className="prp-artifacts__seg" role="tablist">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={viewMode === 'preview'}
                        className={`prp-artifacts__seg-btn${
                          viewMode === 'preview'
                            ? ' prp-artifacts__seg-btn--active'
                            : ''
                        }`}
                        onClick={() => setViewMode('preview')}
                        data-prp-artifact-tab="preview"
                      >
                        {t('artifacts_tab_preview')}
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={viewMode === 'source'}
                        className={`prp-artifacts__seg-btn${
                          viewMode === 'source'
                            ? ' prp-artifacts__seg-btn--active'
                            : ''
                        }`}
                        onClick={() => setViewMode('source')}
                        data-prp-artifact-tab="source"
                      >
                        {t('artifacts_tab_source')}
                      </button>
                    </div>
                  ) : null}

                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      void handleCopySource();
                    }}
                    title={t('artifacts_copy_source')}
                  >
                    <IconCopy size={12} aria-hidden="true" />
                    <span>{copied ? t('artifacts_copied') : t('artifacts_copy_source')}</span>
                  </Button>

                  {canEdit ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={startEdit}
                      disabled={saving}
                      data-prp-artifact-edit="1"
                    >
                      <IconPencil size={12} aria-hidden="true" />
                      <span>{t('artifacts_edit')}</span>
                    </Button>
                  ) : null}

                  {canDelete && !confirmDelete ? (
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() => setConfirmDelete(true)}
                      disabled={saving}
                      data-prp-artifact-delete="1"
                    >
                      <IconTrash size={12} aria-hidden="true" />
                      <span>{t('artifacts_delete')}</span>
                    </Button>
                  ) : null}

                  {canDelete && confirmDelete ? (
                    <span className="prp-artifacts__confirm-bar">
                      <span>
                        {t('artifacts_delete_confirm', {
                          name: activeArtifact.name,
                        })}
                      </span>
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() => {
                          void handleDelete();
                        }}
                        disabled={saving}
                        data-prp-artifact-delete-confirm="1"
                      >
                        {t('artifacts_delete')}
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => setConfirmDelete(false)}
                        disabled={saving}
                      >
                        {t('cta_cancel')}
                      </Button>
                    </span>
                  ) : null}
                </div>
              </div>

              {formError ? (
                <div
                  className="prp-artifacts__error"
                  role="alert"
                  style={{ margin: '10px 16px 0' }}
                >
                  {formError}
                </div>
              ) : null}

              {isArtifactLink(activeArtifact) ? (
                <div className="prp-artifacts__body">
                  {(() => {
                    const href = extractArtifactLinkUrl({
                      type: 'link',
                      body: displayedBody,
                    });
                    return (
                      <div className="prp-artifacts__link-card" data-prp-artifact-link-card="1">
                        {activeArtifact.description ? (
                          <div>{activeArtifact.description}</div>
                        ) : null}
                        {href ? (
                          <>
                            <div className="prp-artifacts__link-url">{href}</div>
                            <div>
                              <a
                                className="prp-btn prp-btn--sm prp-btn--primary"
                                href={href}
                                target="_blank"
                                rel="noopener noreferrer"
                                style={{ textDecoration: 'none' }}
                              >
                                <IconLinkExternal size={13} aria-hidden="true" />
                                <span>{t('artifacts_open_link')}</span>
                              </a>
                            </div>
                          </>
                        ) : (
                          <div className="prp-artifacts__error">
                            {t('artifacts_invalid_link')}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              ) : viewMode === 'source' ? (
                <div className="prp-artifacts__body">
                  <pre className="prp-artifacts__source" data-prp-artifact-source="1">
                    <code>{displayedBody}</code>
                  </pre>
                </div>
              ) : isArtifactHtml(activeArtifact) ? (
                <ArtifactHtmlPreview
                  html={displayedBody}
                  title={activeArtifact.name}
                  note={t('artifacts_sandbox_note')}
                />
              ) : (
                <div className="prp-artifacts__body" data-prp-artifact-md="1">
                  <MarkdownView
                    source={displayedBody}
                    linkCtx={{
                      owner: detail?.owner,
                      repo: detail?.repo,
                      ref: detail?.headRef || detail?.headSha,
                      webOrigin: resolvedWebOrigin,
                    }}
                  />
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </FullscreenViewer>
  );
}

export default ArtifactsViewer;
