/**
 * Diff layout workspace: file tree + resizer + DiffToolbar + VirtualDiff.
 * Feature-local composition under views/pr-modal (not mid-function parts).
 */
import React, { useEffect, useMemo, useState } from 'react';
import { FolderFileTree } from '../diff/FolderFileTree';
import { VirtualDiff } from '../diff/VirtualDiff';
import { SelectionCommentBar } from '../diff/SelectionCommentBar';
import { DiffToolbar } from '../chrome/DiffToolbar';
import { DiffFloatingController } from '../diff/DiffFloatingController';
import {
  clampFileNavWidth,
  fileNavGridTemplate,
} from '../../lib/file-nav-layout';
import { diffFilesCollapseSummary } from '../../lib/collapse';
import {
  useScrollMetricsGroup,
  useSelectionIslandGroup,
  useFileNavGroup,
  useSearchGroup,
} from '../../store/data-groups';
import { useModalStore } from '../../store/modal-store';
import { OPT_HINTS_SUPPRESSED_ATTR } from '../../lib/line-selection';
import { useDomainDetail } from '../../app/domain-detail-context';
import '../diff/DiffLayout.css';

export type DiffWorkspaceProps = {
  fileNav: { collapsed: boolean; width: number };
  displayFiles: any[];
  reviewScopedFiles: any[];
  fileTree: any;
  expandedDirs: any;
  onToggleDir: any;
  onExpandAllDirs?: (() => void) | null;
  onCollapseAllDirs?: (() => void) | null;
  onSelectFile: any;
  collapsedFiles: any;
  onToggleFileCollapse: any;
  onExpandAllFiles?: (() => void) | null;
  onCollapseAllFiles?: (() => void) | null;
  fileQuery: string;
  setFileQuery: (q: string) => void;
  ensureAllFiles: () => void | Promise<void>;
  fileListLoading: boolean;
  fileExtFilter: Set<string>;
  setFileExtFilter: any;
  fileUnreadOnly: boolean;
  setFileUnreadOnly: any;
  fileCommentedOnly?: boolean;
  setFileCommentedOnly?: any;
  threadCounts: any;
  viewedPaths: any;
  onToggleViewed: any;
  onToggleFileNavCollapse: () => void;
  navFile: (dir: number) => void;
  onFileNavResizeStart: (e: React.PointerEvent) => void;
  // toolbar + diff
  detail: any;
  virtualRows: any[];
  diffFilesOverride: any;
  diffReviewFilter: any;
  diffMode: string;
  setDiffMode: (m: string) => void;
  hideWhitespace?: boolean;
  onHideWhitespace?: ((v: boolean) => void) | null;
  wordHighlight?: boolean;
  onWordHighlight?: ((v: boolean) => void) | null;
  wordStrike?: boolean;
  onWordStrike?: ((v: boolean) => void) | null;
  dimUnfocusedFiles?: boolean;
  onDimUnfocusedFiles?: ((v: boolean) => void) | null;
  /** App locale (plugin pref override or GitHub detect). */
  locale?: string | null;
  setScrollTop?: (n: number) => void;
  listRef: React.RefObject<HTMLElement | null>;
  hasAnyReviewThreads: (c: any) => boolean;
  totalPendingCount: number;
  /** Viewer PENDING review (id or pending rows) — selection/thread CTA gate */
  hasViewerPendingReview?: boolean;
  reviewThreadTotals: { unresolved: number; resolved: number };
  setDiffReviewFilter: any;
  onToggleReviewStatus?: (status: string) => void;
  onPatchReviewFilter?: (partial: any) => void;
  detailCommits: any[];
  diffCommitFilter: any;
  applyDiffCommitFilter: any;
  ensureAllCommits: () => void | Promise<void>;
  diffCommitLoading: boolean;
  commitListLoading: boolean;
  diffCommitError: any;
  diffCommitLabel: string;
  onFetchCompareFiles: any;
  mappedComments: any[];
  navComment: (dir: number) => void;
  pendingCount: number;
  onDiscardPending: any;
  onLeaveReviewAction: any;
  actionBusy: any;
  actionMsg: any;
  themeMode: string;
  onUploadFile: any;
  mentionCandidates: any[];
  openPulls: any[];
  searchOpen: boolean;
  layoutIsDiff: boolean;
  searchQuery: string;
  searchHits: any;
  searchHitIndex: number;
  searchInputRef: any;
  searchBusy: boolean;
  showLoadComments: boolean;
  onSearchLoadComments: any;
  loadStage: any;
  onSearchQueryCommit: any;
  onSearchClose: any;
  onSearchNext: any;
  onSearchPrev: any;
  scrollDiffPage: (dir: number) => void;
  applyGotoQuery: (q: string) => void;
  /** Optional overrides; default: leaf-subscribe useScrollMetricsGroup */
  scrollTop?: number;
  viewportHeight?: number;
  setViewportHeight?: (h: number) => void;
  hit: any;
  searchMatchRows: any;
  activeSearchHit: any;
  activeSearchOccurrence: any;
  onSelectionStart: any;
  onSelectionExtend: any;
  onSelectionEnd: any;
  onSelectionHoverReveal?: ((on: boolean) => void) | null;
  onFileHeaderComment: any;
  onExpandDiffGap: any;
  diffExpandBusyKey: any;
  threadsByCommentId: any;
  onReplyToThread: any;
  onResolveThread: any;
  onToggleReaction?: any;
  onLoadReactors?: any;
  onDeleteReviewComment: any;
  onHideComment?: any;
  onUnhideComment?: any;
  onStartEditReviewComment: any;
  onSaveEditComment: any;
  setEditingComment: any;
  editingComment: any;
  editorSaveRef: any;
  onApplySuggestion: any;
  applyActionRef: any;
  isDiffCommentCollapsed: any;
  onToggleThreadCollapse: any;
  /** Lazy by-ids comments loading (PRRT / comment id) */
  isThreadCommentsLoading?: ((id: any) => boolean) | null;
  commentHeightOpts: any;
  /** Live measure metrics from VirtualDiff → App nav offsets */
  onVirtualMetricsChange?: ((m: any) => void) | null;
  showSelectionComposer: boolean;
  selectionIslandLeaving: boolean;
  /** Optional; default leaf-subscribe selection island group */
  selectionDraft?: any;
  setSelectionDraft?: any;
  onSubmitSelectionCommentImmediate: any;
  onSubmitSelectionCommentPending: any;
  dismissSelectionIsland: any;
  selectionIslandPhase: any;
  setSelectionIslandPhase: any;
  setActionMsg: (msg: string) => void;
};

export function DiffWorkspace(p: DiffWorkspaceProps) {
  const domainDetail = useDomainDetail();
  // Leaf data groups — typing / scroll metrics re-render this shell only, not PrModalApp.
  const scrollMetrics = useScrollMetricsGroup();
  const selectionIsland = useSelectionIslandGroup();
  const fileNavGroup = useFileNavGroup();
  const searchGroup = useSearchGroup();
  const setScrollTopStore = useModalStore((s) => s.setScrollTop);
  const setViewportHeightStore = useModalStore((s) => s.setViewportHeight);
  const setSelectionDraftStore = useModalStore((s) => s.setSelectionDraft);

  const {
    fileNav,
    displayFiles,
    reviewScopedFiles,
    fileTree,
    expandedDirs,
    onToggleDir,
    onExpandAllDirs = null,
    onCollapseAllDirs = null,
    onSelectFile,
    collapsedFiles,
    onToggleFileCollapse,
    onExpandAllFiles = null,
    onCollapseAllFiles = null,
    fileQuery: fileQueryProp,
    setFileQuery,
    ensureAllFiles,
    fileListLoading,
    fileExtFilter,
    setFileExtFilter,
    fileUnreadOnly,
    setFileUnreadOnly,
    fileCommentedOnly = false,
    setFileCommentedOnly = null,
    threadCounts,
    viewedPaths,
    onToggleViewed,
    onToggleFileNavCollapse,
    navFile,
    onFileNavResizeStart,
    detail: detailProp,
    virtualRows,
    diffFilesOverride,
    diffReviewFilter,
    diffMode,
    setDiffMode,
    hideWhitespace = false,
    onHideWhitespace = null,
    wordHighlight = true,
    onWordHighlight = null,
    wordStrike = true,
    onWordStrike = null,
    dimUnfocusedFiles = true,
    onDimUnfocusedFiles = null,
    locale = null,
    setScrollTop: setScrollTopProp,
    listRef,
    hasAnyReviewThreads,
    totalPendingCount,
    hasViewerPendingReview = false,
    reviewThreadTotals,
    setDiffReviewFilter,
    onToggleReviewStatus,
    onPatchReviewFilter,
    detailCommits,
    diffCommitFilter,
    applyDiffCommitFilter,
    ensureAllCommits,
    diffCommitLoading,
    commitListLoading,
    diffCommitError,
    diffCommitLabel,
    onFetchCompareFiles,
    mappedComments,
    navComment,
    pendingCount,
    onDiscardPending,
    onLeaveReviewAction,
    actionBusy,
    actionMsg,
    themeMode,
    onUploadFile,
    mentionCandidates,
    openPulls,
    searchOpen,
    layoutIsDiff,
    searchQuery: searchQueryProp,
    searchHits: searchHitsProp,
    searchHitIndex: searchHitIndexProp,
    searchInputRef,
    searchBusy,
    showLoadComments,
    onSearchLoadComments,
    loadStage,
    onSearchQueryCommit,
    onSearchClose,
    onSearchNext,
    onSearchPrev,
    scrollDiffPage,
    applyGotoQuery,
    scrollTop: scrollTopProp,
    viewportHeight: viewportHeightProp,
    setViewportHeight: setViewportHeightProp,
    hit,
    searchMatchRows,
    activeSearchHit,
    activeSearchOccurrence,
    onSelectionStart,
    onSelectionHoverReveal = null,
    onSelectionExtend,
    onSelectionEnd,
    onFileHeaderComment,
    onExpandDiffGap,
    diffExpandBusyKey,
    threadsByCommentId,
    onReplyToThread,
    onResolveThread,
    onToggleReaction = null,
    onLoadReactors = null,
    onDeleteReviewComment,
    onHideComment = null,
    onUnhideComment = null,
    onStartEditReviewComment,
    onSaveEditComment,
    setEditingComment,
    editingComment,
    editorSaveRef,
    onApplySuggestion,
    applyActionRef,
    isDiffCommentCollapsed,
    onToggleThreadCollapse,
    isThreadCommentsLoading = null,
    commentHeightOpts,
    onVirtualMetricsChange = null,
    showSelectionComposer: showSelectionComposerProp,
    selectionIslandLeaving: selectionIslandLeavingProp,
    selectionDraft: selectionDraftProp,
    setSelectionDraft: setSelectionDraftProp,
    onSubmitSelectionCommentImmediate,
    onSubmitSelectionCommentPending,
    dismissSelectionIsland,
    selectionIslandPhase,
    setSelectionIslandPhase,
    setActionMsg,
  } = p;
  const detail = detailProp ?? domainDetail;

  const scrollTop =
    scrollTopProp != null && Number.isFinite(Number(scrollTopProp))
      ? Number(scrollTopProp)
      : scrollMetrics.scrollTop;
  const viewportHeight =
    viewportHeightProp != null && Number.isFinite(Number(viewportHeightProp))
      ? Number(viewportHeightProp)
      : scrollMetrics.viewportHeight;
  const setScrollTop = setScrollTopProp || setScrollTopStore;
  const setViewportHeight = setViewportHeightProp || setViewportHeightStore;
  const selectionDraft =
    selectionDraftProp !== undefined
      ? selectionDraftProp
      : selectionIsland.selectionDraft;
  const setSelectionDraft = setSelectionDraftProp || setSelectionDraftStore;
  const fileQuery = fileQueryProp || fileNavGroup.fileQuery;
  const searchQuery = searchQueryProp || searchGroup.searchQuery;
  const searchHits = searchHitsProp ?? searchGroup.searchHits;
  const searchHitIndex =
    searchHitIndexProp >= 0 ? searchHitIndexProp : searchGroup.searchHitIndex;
  const [domOptHeld, setDomOptHeld] = useState(false);
  const [domOptSuppressed, setDomOptSuppressed] = useState(false);
  useEffect(() => {
    const read = () => {
      try {
        if (typeof document === 'undefined') {
          setDomOptHeld(false);
          setDomOptSuppressed(false);
          return;
        }
        const root = document.documentElement;
        setDomOptHeld(root.hasAttribute('data-prp-opt-held'));
        setDomOptSuppressed(root.hasAttribute(OPT_HINTS_SUPPRESSED_ATTR));
      } catch {
        setDomOptHeld(false);
        setDomOptSuppressed(false);
      }
    };
    read();
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') {
      return undefined;
    }
    const obs = new MutationObserver(read);
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [
        'data-prp-opt-held',
        'class',
        OPT_HINTS_SUPPRESSED_ATTR,
      ],
    });
    return () => obs.disconnect();
  }, []);
  const showSelectionComposer =
    showSelectionComposerProp ||
    selectionIsland.showSelectionComposer ||
    (domOptHeld &&
      !domOptSuppressed &&
      Boolean(selectionIsland.lineSelection) &&
      !selectionIsland.selecting);
  const selectionIslandLeaving =
    selectionIslandLeavingProp || selectionIsland.selectionIslandLeaving;

  const collapseSummary = useMemo(
    () => diffFilesCollapseSummary(displayFiles, collapsedFiles, viewedPaths),
    [displayFiles, collapsedFiles, viewedPaths]
  );

  const magicLinks =
    detail.magicLinks?.length
      ? detail.magicLinks
      : (openPulls || []).find(
          (x) => Number(x.number) === Number(detail.number)
        )?.magicLinks || [];

  return (
    <div
      className={`prp-diff-layout flex min-h-0 flex-1${
        fileNav.collapsed ? ' prp-diff-layout--nav-collapsed' : ''
      }`}
      style={
        {
          gridTemplateColumns: fileNavGridTemplate(fileNav),
          ['--prp-file-nav-width' as any]: fileNav.collapsed
            ? '0px'
            : `${clampFileNavWidth(fileNav.width)}px`,
          ['--prp-file-nav-resizer' as any]: fileNav.collapsed ? '0px' : '4px',
        } as React.CSSProperties
      }
      data-file-nav-collapsed={fileNav.collapsed ? '1' : '0'}
      data-file-nav-width={clampFileNavWidth(fileNav.width)}
    >
      <FolderFileTree
        files={displayFiles}
        extSourceFiles={reviewScopedFiles}
        tree={fileTree}
        expandedDirs={expandedDirs}
        onToggleDir={onToggleDir}
        onExpandAllDirs={onExpandAllDirs}
        onCollapseAllDirs={onCollapseAllDirs}
        onSelect={onSelectFile}
        collapsedFiles={collapsedFiles}
        onToggleFileCollapse={onToggleFileCollapse}
        fileQuery={fileQuery}
        onFileQuery={setFileQuery}
        onSearchFocus={() => {
          void ensureAllFiles();
        }}
        filesLoading={fileListLoading}
        selectedExts={fileExtFilter}
        onSelectedExts={setFileExtFilter}
        unreadOnly={fileUnreadOnly}
        onUnreadOnly={setFileUnreadOnly}
        commentedOnly={fileCommentedOnly}
        onCommentedOnly={setFileCommentedOnly}
        threadCounts={threadCounts}
        viewedPaths={viewedPaths}
        onToggleViewed={onToggleViewed}
        navCollapsed={fileNav.collapsed}
        onToggleNavCollapse={onToggleFileNavCollapse}
        fileTotal={displayFiles.length}
        onPrevFile={() => navFile(-1)}
        onNextFile={() => navFile(1)}
      />
      <div
        className="prp-file-nav-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize files navigator"
        aria-valuenow={clampFileNavWidth(fileNav.width)}
        aria-valuemin={160}
        aria-valuemax={520}
        data-collapsed={fileNav.collapsed ? '1' : '0'}
        onPointerDown={onFileNavResizeStart}
        title="Drag to resize files navigator"
      />
      <div
        className={`prp-diff-pane flex min-w-0 flex-1 flex-col${
          wordHighlight ? '' : ' prp-diff--no-word-highlight'
        }${wordStrike ? '' : ' prp-diff--no-word-strike'}${
          dimUnfocusedFiles ? ' prp-diff--dim-unfocused' : ''
        }`}
        data-prp-word-highlight={wordHighlight ? '1' : '0'}
        data-prp-word-strike={wordStrike ? '1' : '0'}
        data-prp-dim-unfocused={dimUnfocusedFiles ? '1' : '0'}
      >
        <DiffToolbar
          detail={detail}
          fileNavCollapsed={fileNav.collapsed}
          onToggleFileNav={onToggleFileNavCollapse}
          hasDiffFiles={collapseSummary.total > 0}
          allFilesCollapsed={collapseSummary.allCollapsed}
          allFilesExpanded={collapseSummary.allExpanded}
          onExpandAllFiles={onExpandAllFiles}
          onCollapseAllFiles={onCollapseAllFiles}
          diffMode={diffMode}
          hideWhitespace={hideWhitespace}
          onHideWhitespace={onHideWhitespace}
          wordHighlight={wordHighlight}
          onWordHighlight={onWordHighlight}
          wordStrike={wordStrike}
          onWordStrike={onWordStrike}
          dimUnfocusedFiles={dimUnfocusedFiles}
          onDimUnfocusedFiles={onDimUnfocusedFiles}
          locale={locale}
          reviewFilter={diffReviewFilter}
          onReviewFilter={setDiffReviewFilter}
          onToggleReviewStatus={(status: string) => {
            if (typeof onToggleReviewStatus === 'function') {
              onToggleReviewStatus(status);
            }
          }}
          onPatchReviewFilter={(partial: any) => {
            if (typeof onPatchReviewFilter === 'function') {
              onPatchReviewFilter(partial);
            }
          }}
          reviewComments={detail?.reviewComments || []}
          showReviewFilter={
            hasAnyReviewThreads(threadCounts) || totalPendingCount > 0
          }
          unresolvedCount={reviewThreadTotals.unresolved}
          resolvedCount={reviewThreadTotals.resolved}
          onDiffMode={(mode: string) => {
            setDiffMode(mode);
            setScrollTop(0);
            if (listRef.current) listRef.current.scrollTop = 0;
          }}
          commits={detailCommits}
          commitFilter={diffCommitFilter}
          onCommitFilter={applyDiffCommitFilter}
          onOpenCommitPicker={() => {
            void ensureAllCommits();
          }}
          commitLoading={diffCommitLoading || commitListLoading}
          commitError={diffCommitError}
          commitLabel={diffCommitLabel}
          commitDisabled={!onFetchCompareFiles}
          comments={mappedComments}
          onPrevComment={() => navComment(-1)}
          onNextComment={() => navComment(1)}
          pendingBatch={null}
          pendingServerCount={pendingCount}
          totalPendingCount={totalPendingCount}
          onDiscardPending={onDiscardPending}
          onLeaveReviewAction={onLeaveReviewAction}
          actionBusy={actionBusy}
          actionMsg={actionMsg}
          colorMode={themeMode}
          onUploadFile={onUploadFile}
          mentionCandidates={mentionCandidates}
          linkCtx={{
            owner: detail.owner,
            repo: detail.repo,
            number: detail.number,
            htmlUrl: detail.htmlUrl || detail.html_url || null,
            magicLinks,
          }}
          searchOpen={searchOpen && layoutIsDiff}
          searchQuery={searchQuery}
          searchHits={searchHits}
          searchHitIndex={searchHitIndex}
          searchInputRef={searchInputRef}
          searchBusy={searchBusy}
          showSearchLoadComments={showLoadComments}
          onSearchLoadComments={onSearchLoadComments}
          searchLoadCommentsBusy={Boolean(
            loadStage?.busy && loadStage?.phase === 'threads'
          )}
          onSearchChange={onSearchQueryCommit}
          onSearchClose={onSearchClose}
          onSearchNext={onSearchNext}
          onSearchPrev={onSearchPrev}
        />
        <DiffFloatingController
          onPrevFile={() => navFile(-1)}
          onNextFile={() => navFile(1)}
          onPrevPage={() => scrollDiffPage(-1)}
          onNextPage={() => scrollDiffPage(1)}
          onGoto={(q: string) => applyGotoQuery(q)}
          files={displayFiles || reviewScopedFiles || null}
          isMac={
            typeof navigator !== 'undefined' &&
            /Mac|iPhone|iPad/.test(navigator.platform || '')
          }
        />
        <VirtualDiff
          prKey={`${detail.owner || ''}/${detail.repo || ''}#${detail.number || ''}`}
          virtualRows={virtualRows}
          scrollTop={scrollTop}
          viewportHeight={viewportHeight}
          onViewportHeight={(h: number) => {
            if (h > 0 && Math.abs(h - viewportHeight) >= 4) {
              setViewportHeight(h);
            }
          }}
          listRef={listRef}
          highlightRowIndex={hit?.rowIndex}
          searchQuery={(searchQuery || '').trim()}
          searchMatchRows={searchMatchRows}
          activeSearchHit={hit}
          activeSearchOccurrence={activeSearchOccurrence}
          searchHits={searchHits}
          searchHitIndex={searchHitIndex}
          onScroll={undefined}
          onSelectionStart={onSelectionStart}
          onSelectionExtend={onSelectionExtend}
          onSelectionEnd={onSelectionEnd}
          onSelectionHoverReveal={onSelectionHoverReveal}
          onFileComment={onFileHeaderComment}
          onToggleCollapse={onToggleFileCollapse}
          onExpandGap={onExpandDiffGap}
          expandBusyKey={diffExpandBusyKey}
          viewedPaths={viewedPaths}
          onToggleViewed={onToggleViewed}
          dimUnfocused={dimUnfocusedFiles}
          threadsByCommentId={threadsByCommentId}
          onReply={onReplyToThread}
          pendingCount={totalPendingCount}
          hasViewerPendingReview={hasViewerPendingReview}
          onResolve={onResolveThread}
          onToggleReaction={onToggleReaction}
          onLoadReactors={onLoadReactors}
          onDeleteReviewComment={onDeleteReviewComment}
          onHideComment={onHideComment}
          onUnhideComment={onUnhideComment}
          onEditReviewComment={onStartEditReviewComment}
          onSaveEditReviewComment={(id: any, body: any) =>
            onSaveEditComment('review', id, body)
          }
          onCancelEditReviewComment={() => setEditingComment(null)}
          editingCommentId={
            editingComment?.kind === 'review' ? editingComment.id : null
          }
          onRegisterEditorSave={(fn: any) => {
            editorSaveRef.current = fn;
          }}
          onApplySuggestion={onApplySuggestion}
          onRegisterApply={(fn: any) => {
            applyActionRef.current = fn;
          }}
          actionBusy={actionBusy}
          viewerLogin={detail.viewerLogin}
          prOpen={detail.state === 'open'}
          linkCtx={{
            owner: detail.owner,
            repo: detail.repo,
            number: detail.number,
            htmlUrl: detail.htmlUrl || detail.html_url || null,
            magicLinks,
          }}
          onUploadFile={onUploadFile}
          mentionCandidates={mentionCandidates}
          isThreadCollapsed={isDiffCommentCollapsed}
          onToggleThreadCollapse={onToggleThreadCollapse}
          isThreadCommentsLoading={isThreadCommentsLoading}
          commentHeightOpts={commentHeightOpts}
          onVirtualMetricsChange={onVirtualMetricsChange}
          selectionIsland={
            showSelectionComposer || selectionIslandLeaving ? (
              <SelectionCommentBar
                draft={selectionDraft}
                onDraft={setSelectionDraft}
                onSubmitImmediate={onSubmitSelectionCommentImmediate}
                onSubmitPending={onSubmitSelectionCommentPending}
                onCancel={() => dismissSelectionIsland()}
                actionBusy={actionBusy}
                leaving={selectionIslandLeaving}
                pendingCount={totalPendingCount}
                hasViewerPendingReview={hasViewerPendingReview}
                onUploadFile={onUploadFile}
                mentionCandidates={mentionCandidates}
                virtualRows={virtualRows}
                detail={detail}
                phase={selectionIslandPhase}
                onPhaseChange={setSelectionIslandPhase}
                onCopyFeedback={(msg: string) =>
                  setActionMsg(String(msg || ''))
                }
                linkCtx={{
                  owner: detail.owner,
                  repo: detail.repo,
                  number: detail.number,
                  htmlUrl: detail.htmlUrl || detail.html_url || null,
                  magicLinks: detail.magicLinks || [],
                }}
              />
            ) : null
          }
        />
      </div>
    </div>
  );
}
