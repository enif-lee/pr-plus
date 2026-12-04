// @ts-nocheck — Phase 9 extract
import { useEffect, useRef } from 'react';
/**
 * SOURCE OF TRUTH — PR modal shell composition root (Phase 7).
 * Complete TypeScript module: providers, layout, command wiring, page switch.
 * Domain mutations: src/modal/commands/*
 * Capture hotkeys: src/modal/hooks/usePrModalHotkeys.ts
 * Public entry: PrModalApp.tsx re-exports this shell.
 */
import { LAYOUT_CENTERED, LAYOUT_DIFF, isDiffUnavailable } from '../lib/layout-mode';
import {
  conversationDeepLinkApplyKey,
  decideConversationDeepLinkLayout,
  shouldAbandonConversationDeepLinkOnExpandDiff,
} from '../lib/deep-link-layout-intent';
import { resolveRootReviewCommentId } from '../lib/review-threads';
import { rebindSelectionRowIndices } from '../lib/line-selection';
import {
  canRestoreSessionView,
  loadSessionView,
  saveSessionView,
} from '../lib/session-view';
import {
  normalizePage,
  buildPositionFromComment,
  findCommentIndexByPosition,
  parsePosition,
  parseGithubCommentHash,
  resolveConversationAnchorForCommentId,
  optimisticConversationAnchorForKind,
  replaceLocationRoute,
  clearLocationRoute,
} from '../lib/uri-route';
import {
  replaceGithubPrLocation,
  githubCommitsFromFilter,
  githubSelectionFields,
  commitFilterFromGithubRoute,
  findFilePathByDiffKey,
  githubDiffFileKey,
} from '../lib/github-pr-route';
import { useModalStore } from '../store/modal-store';

type NavigationFrameHandle = { cancel: () => void };

/** Keep normal paints rAF-coalesced, with a bound for suspended Chromium rAF. */
function scheduleNavigationFrame(run: () => void): NavigationFrameHandle {
  let active = true;
  let raf = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => {
    if (!active) return;
    active = false;
    if (raf) cancelAnimationFrame(raf);
    if (timer != null) clearTimeout(timer);
  };
  const finish = () => {
    if (!active) return;
    cancel();
    run();
  };
  timer = setTimeout(finish, 32);
  if (typeof requestAnimationFrame === 'function') {
    raf = requestAnimationFrame(finish);
  }
  return { cancel };
}

/** Survives React remount within one open session (route writes remount host). */
let restoredSessionPrKey: string | null = null;

/** session URI */
export function usePrModalSessionRoute(b: any) {
  const open = b.open;
  const initialRoute = b.initialRoute;
  const onRouteChange = b.onRouteChange;
  const onLoadMoreReviewThreads = b.onLoadMoreReviewThreads;
  const expandDiff = (...args: any[]) => b.expandDiff?.(...args);
  const mappedComments = Array.isArray(b.mappedComments)
    ? b.mappedComments
    : [];
  const jumpToReviewComment = (...args: any[]) => b.jumpToReviewComment?.(...args);
  const setRouteWriteReady = b.setRouteWriteReady;
  const setSelectionIslandPhase = b.setSelectionIslandPhase;
  const applyDiffCommitFilter = b.applyDiffCommitFilter;
  const detail = b.detail;
  const detailRef = b.detailRef;
  const diffCommitFilter = b.diffCommitFilter;
  const diffFilesOverride = b.diffFilesOverride;
  const diffMode = b.diffMode;
  const ghCommitRouteAppliedRef = b.ghCommitRouteAppliedRef;
  const ghSelectionAppliedRef = b.ghSelectionAppliedRef;
  const hideWhitespace = b.hideWhitespace;
  const isEmbed = b.isEmbed;
  const layoutMode = b.layoutMode;
  const listRef = b.listRef;
  const pendingSelectionMoveRef = b.pendingSelectionMoveRef;
  const positionAppliedRef = b.positionAppliedRef;
  const positionConvDeepLinkKeyRef = b.positionConvDeepLinkKeyRef;
  const positionExhaustedRef = b.positionExhaustedRef;
  const positionInFlightRef = b.positionInFlightRef;
  const positionLayoutDismissedRef = b.positionLayoutDismissedRef;
  const positionLoadMoreKickRef = b.positionLoadMoreKickRef;
  const positionVerifyTimerRef = b.positionVerifyTimerRef;
  const routeRestoreKeyRef = b.routeRestoreKeyRef;
  const routeWriteReady = b.routeWriteReady;
  const selectingRef = b.selectingRef;
  const selectionInteractedRef = b.selectionInteractedRef;
  const selectionIslandPhase = b.selectionIslandPhase;
  const setActiveFilePath = b.setActiveFilePath;
  const setCollapsedFiles = b.setCollapsedFiles;
  const setCommentIndex = b.setCommentIndex;
  const setCommentText = b.setCommentText;
  const setLayoutMode = b.setLayoutMode;
  const setLineSelection = b.setLineSelection;
  const setScrollTop = b.setScrollTop;
  const setSelectionDraft = b.setSelectionDraft;
  const setShowSelectionComposer = b.setShowSelectionComposer;
  const setViewedPaths = b.setViewedPaths;
  const virtualRows = b.virtualRows;
  const virtualRowsRef = b.virtualRowsRef;

  useEffect(() => {
    if (!open || !detail?.owner || !detail?.repo || !detail?.number) return;
    const prKey = `${detail.owner}/${detail.repo}#${detail.number}`;
    const key = initialRoute?.openSessionId != null
      ? `${prKey}@${initialRoute.openSessionId}`
      : prKey;
    if (
      routeRestoreKeyRef.current === key ||
      restoredSessionPrKey === key
    ) {
      return;
    }
    // Same PR re-opened (new open session, or a new root after a modal ↔
    // embed swap: the module key outlives the root) keeps its live drafts.
    const prevPrKey = String(
      routeRestoreKeyRef.current || restoredSessionPrKey || ''
    ).split('@')[0];
    routeRestoreKeyRef.current = key;
    restoredSessionPrKey = key;
    if (selectionInteractedRef) selectionInteractedRef.current = false;
    positionAppliedRef.current = null;
    positionInFlightRef.current = null;
    positionExhaustedRef.current = null;
    positionConvDeepLinkKeyRef.current = null;
    positionLayoutDismissedRef.current = null;
    positionLoadMoreKickRef.current = 0;
    if (positionVerifyTimerRef.current) {
      clearTimeout(positionVerifyTimerRef.current);
      positionVerifyTimerRef.current = null;
    }
    setRouteWriteReady(false);
    // Zustand survives host unmount and PR switches. The previous PR's drafts
    // and view state were flushed to its own session entry by the save
    // effect's cleanup, which runs before this effect.
    if (prevPrKey !== prKey) useModalStore.getState().resetPrScopedUi();
    setCommentIndex(-1);
    setLineSelection(null);
    setSelectionDraft('');
    setShowSelectionComposer(false);
    setSelectionIslandPhase('actions');

    let stored: any = null;
    try {
      if (typeof sessionStorage !== 'undefined') {
        stored = loadSessionView(
          sessionStorage,
          detail.owner,
          detail.repo,
          detail.number
        );
      }
    } catch {
      stored = null;
    }

    // Host/stack nav page wins so Diff↔Conversation is preserved when switching
    // stacked PRs (do not clobber with the target PR's stored session layout).
    const routePage = normalizePage(initialRoute?.page);
    if (routePage) {
      const wantDiff = routePage === 'diff';
      const emptyDiff =
        typeof isDiffUnavailable === 'function' &&
        isDiffUnavailable(detail);
      setLayoutMode(
        wantDiff && !emptyDiff ? LAYOUT_DIFF : LAYOUT_CENTERED
      );
    }

    // Effective page for session gate (URI page, else stored page)
    const effectivePage =
      routePage ||
      (stored?.page === 'diff' || stored?.layoutMode === 'diff'
        ? 'diff'
        : stored?.page === 'conversation' || stored?.layoutMode === 'centered'
          ? 'conversation'
          : null);

    const allowSessionUi =
      typeof canRestoreSessionView === 'function'
        ? canRestoreSessionView(stored, {
            owner: detail.owner,
            repo: detail.repo,
            number: detail.number,
            page: effectivePage,
          })
        : Boolean(stored);

    // Commit filter restore runs via applyDiffCommitFilter effect below
    // (needs detail.commits for compare range). Do not half-set state here.

    if (stored && allowSessionUi) {
      if (
        !routePage &&
        (stored.layoutMode === 'diff' || stored.layoutMode === 'centered')
      ) {
        const emptyDiff =
          typeof isDiffUnavailable === 'function' &&
          isDiffUnavailable(detail);
        setLayoutMode(
          stored.layoutMode === 'diff' && !emptyDiff
            ? LAYOUT_DIFF
            : LAYOUT_CENTERED
        );
      }
      // Diff display settings are global; per-PR sessions must not override them.
      if (Array.isArray(stored.collapsedFiles)) {
        setCollapsedFiles(new Set(stored.collapsedFiles));
      }
      if (Array.isArray(stored.viewedPaths)) {
        setViewedPaths(new Set(stored.viewedPaths));
      }
      if (stored.activeFilePath) setActiveFilePath(stored.activeFilePath);
      // File / line selection + comment forms (only same PR + page)
      if (stored.lineSelection && typeof stored.lineSelection === 'object') {
        setLineSelection(stored.lineSelection);
      }
      if (typeof stored.selectionDraft === 'string' && stored.selectionDraft) {
        setSelectionDraft(stored.selectionDraft);
      }
      if (stored.showSelectionComposer) {
        setShowSelectionComposer(true);
        setSelectionIslandPhase(
          stored.selectionIslandPhase === 'comment' ? 'comment' : 'actions'
        );
      }
      if (
        Number.isFinite(Number(stored.scrollTop)) &&
        Number(stored.scrollTop) > 0
      ) {
        setScrollTop(Math.floor(Number(stored.scrollTop)));
      }
    }

    // The comment draft belongs to the PR, not to the page it was typed on:
    // restore it even when the page gate above refused the rest (otherwise
    // the next save overwrites it with the empty reset value).
    if (
      typeof stored?.commentText === 'string' &&
      stored.commentText &&
      canRestoreSessionView(stored, {
        owner: detail.owner,
        repo: detail.repo,
        number: detail.number,
        page: null,
      })
    ) {
      setCommentText(stored.commentText);
    }

    // Allow URI writes after restore paints
    requestAnimationFrame(() => {
      setRouteWriteReady(true);
    });
  }, [
    open,
    detail?.owner,
    detail?.repo,
    detail?.number,
    initialRoute?.page,
    initialRoute?.openSessionId,
    setLayoutMode,
    setCollapsedFiles,
    setViewedPaths,
    setActiveFilePath,
    setCommentIndex,
    setLineSelection,
    setSelectionDraft,
    setShowSelectionComposer,
    setCommentText,
    setScrollTop,
  ]);

  // Inbound /changes/{sha}|{a}..{b} → full applyDiffCommitFilter (compare files + label)
  useEffect(() => {
    if (!open || !detail?.number) return;
    const filter = commitFilterFromGithubRoute(initialRoute || null);
    const key = `${detail.number}:${filter.mode}:${filter.sha || ''}:${filter.endSha || ''}`;
    if (ghCommitRouteAppliedRef.current === key) return;
    // Single/range need commits list to resolve compare base...head
    if (
      filter.mode !== 'all' &&
      (!Array.isArray(detail.commits) || detail.commits.length === 0)
    ) {
      return;
    }
    ghCommitRouteAppliedRef.current = key;
    void applyDiffCommitFilter(filter);
  }, [
    open,
    detail?.number,
    detail?.commits,
    initialRoute?.commitSha,
    initialRoute?.commitEndSha,
    applyDiffCommitFilter,
  ]);

  // Restore #diff-{key}R… line selection once files are available.
  // When inbound URL has no #diff-, leave session-restored selection alone
  // (do not wipe file/line selection from matching PR+page session snap).
  useEffect(() => {
    if (!open || !detail?.number) return;
    const fileKey = initialRoute?.fileKey || null;
    const filePathHint = initialRoute?.filePath || null;
    const startLine = initialRoute?.startLine ?? null;
    const applyKey = `${detail.number}:${fileKey || filePathHint || ''}:${startLine ?? ''}:${initialRoute?.endLine ?? ''}`;
    // Pointer / Shift+↑ own the caret. Host echoes of our own #diff- writer
    // must not strip row indices or shrink a live multi-line / file caret.
    // Session restore may pre-fill lineSelection — that is NOT user-owned;
    // inbound #diff- still applies until the user clicks or moves.
    try {
      if (selectingRef?.current || pendingSelectionMoveRef?.current) {
        if (ghSelectionAppliedRef) ghSelectionAppliedRef.current = applyKey;
        return;
      }
      if (useModalStore.getState().selecting) {
        if (ghSelectionAppliedRef) ghSelectionAppliedRef.current = applyKey;
        return;
      }
      if (selectionInteractedRef?.current) {
        if (ghSelectionAppliedRef) ghSelectionAppliedRef.current = applyKey;
        return;
      }
    } catch {
      /* ignore */
    }
    if (ghSelectionAppliedRef.current === applyKey) return;

    if (!fileKey && !filePathHint) {
      ghSelectionAppliedRef.current = applyKey;
      return;
    }

    const files =
      (Array.isArray(diffFilesOverride) && diffFilesOverride) ||
      (Array.isArray(detail.files) && detail.files) ||
      [];
    if (!files.length && !filePathHint) return;

    const path =
      (filePathHint && String(filePathHint)) ||
      findFilePathByDiffKey(files, fileKey) ||
      null;
    if (!path) return;

    ghSelectionAppliedRef.current = applyKey;
    setActiveFilePath(path);
    if (layoutMode !== LAYOUT_DIFF) {
      expandDiff();
      if (useModalStore.getState().layoutMode !== LAYOUT_DIFF) return;
    }

    if (startLine != null && Number(startLine) >= 1) {
      const end =
        initialRoute?.endLine != null &&
        Number(initialRoute.endLine) >= Number(startLine)
          ? Math.floor(Number(initialRoute.endLine))
          : Math.floor(Number(startLine));
      const side =
        String(initialRoute?.side || 'RIGHT').toUpperCase() === 'LEFT'
          ? 'LEFT'
          : 'RIGHT';
      let nextSel: any = {
        filePath: path,
        anchorLine: Math.floor(Number(startLine)),
        headLine: end,
        anchorSide: side,
        headSide: side,
      };
      try {
        const rows = virtualRowsRef?.current || virtualRows;
        if (typeof rebindSelectionRowIndices === 'function') {
          nextSel = rebindSelectionRowIndices(nextSel, rows) || nextSel;
        }
      } catch {
        /* keep line-only */
      }
      setLineSelection(nextSel);
    } else {
      // File-level #diff-{key} without lines — clear line range selection
      setLineSelection(null);
    }
  }, [
    open,
    detail?.number,
    detail?.files,
    diffFilesOverride,
    initialRoute?.fileKey,
    initialRoute?.filePath,
    initialRoute?.startLine,
    initialRoute?.endLine,
    initialRoute?.side,
    layoutMode,
    setActiveFilePath,
    setLayoutMode,
    setLineSelection,
  ]);

  // Focus comment/thread from URI/session position (Conversation or Diff).
  // Progressive load: do not mark applied until scroll/focus succeeds.
  // Comment may appear after timeline/thread pages settle or off-window.
  useEffect(() => {
    if (!open || !detail?.number) return;
    // Prefer host initialRoute; also re-read location.hash so soft-nav / race
    // where routePosition lagged still restores #issuecomment- / #discussion_r-.
    let pos = initialRoute?.position || null;
    let routePage = normalizePage(initialRoute?.page);
    let hashKind: string | null = null;
    try {
      if (typeof location !== 'undefined') {
        const gh = parseGithubCommentHash(location.hash || '');
        if (gh) {
          if (!pos) pos = gh.position;
          if (!routePage) routePage = normalizePage(gh.page);
          hashKind = gh.kind || null;
        }
      }
    } catch {
      /* ignore */
    }
    if (!pos) return;
    const applyKey = `${detail.number}:${pos}`;
    if (positionAppliedRef.current === applyKey) return;
    const parsed = parsePosition(pos);
    if (!parsed) return;

    const corpusSig = [
      Array.isArray(detail.comments) ? detail.comments.length : 0,
      Array.isArray(detail.reviewComments)
        ? detail.reviewComments.length
        : Array.isArray(detail.review_comments)
          ? detail.review_comments.length
          : 0,
      Array.isArray(detail.reviewThreads)
        ? detail.reviewThreads.length
        : Array.isArray(detail.review_threads)
          ? detail.review_threads.length
          : 0,
      mappedComments.length,
      detail?.timelineMeta?.loadedCount ?? '',
      detail?.commentsMeta?.loadedCount ?? '',
      detail?.reviewThreadsMeta?.loadedCount ??
        detail?.reviewThreadsMeta?.loadedThreadCount ??
        '',
    ].join('|');
    const exhausted = positionExhaustedRef.current;
    if (
      exhausted &&
      exhausted.key === applyKey &&
      exhausted.corpus === corpusSig
    ) {
      // Same incomplete corpus as last soft-budget — wait for more data.
      return;
    }

    const clearVerifyTimer = () => {
      if (positionVerifyTimerRef.current) {
        clearTimeout(positionVerifyTimerRef.current);
        positionVerifyTimerRef.current = null;
      }
    };

    const markApplied = () => {
      positionAppliedRef.current = applyKey;
      positionInFlightRef.current = null;
      positionExhaustedRef.current = null;
      if (positionConvDeepLinkKeyRef.current === applyKey) {
        positionConvDeepLinkKeyRef.current = null;
      }
      clearVerifyTimer();
    };

    const markSoftExhausted = () => {
      positionInFlightRef.current = null;
      positionExhaustedRef.current = { key: applyKey, corpus: corpusSig };
      if (positionConvDeepLinkKeyRef.current === applyKey) {
        positionConvDeepLinkKeyRef.current = null;
      }
      clearVerifyTimer();
    };

    const kickLoadMoreIfNeeded = () => {
      if (typeof onLoadMoreReviewThreads !== 'function') return;
      const now = Date.now();
      // Throttle kicks — load-more is expensive.
      if (now - positionLoadMoreKickRef.current < 900) return;
      const tl = detail?.timelineMeta || {};
      const cm = detail?.commentsMeta || {};
      const tm = detail?.reviewThreadsMeta || {};
      const need =
        Boolean(tl.hasMore) ||
        tl.complete === false ||
        Boolean(cm.hasMore) ||
        Boolean(tm.hasMore) ||
        Boolean(tm.hasOlder);
      if (!need) return;
      positionLoadMoreKickRef.current = now;
      void onLoadMoreReviewThreads('all').catch(() => {
        /* host surfaces stage errors */
      });
    };

    /**
     * Keep re-requesting conversation nav until focused.
     * Virtual list may miss the first paint when the row is off-window / not
     * yet in the progressive feed — also kick timeline/thread pagination.
     *
     * Always (re)starts the verify loop: React effect cleanup clears the prior
     * timer on dependency change, so an in-flight early-return would stall.
     *
     * Layout: leave Diff only on the first attempt for this applyKey. If the
     * user opens Diff while we are mid-verify (or after soft-exhaust), do not
     * yank layout back — that was blocking Conversation → Diff toggles when
     * prp_position deep-links stayed pending on large progressive timelines.
     */
    const startConversationDeepLink = (anchor: string) => {
      // Pure ownership contract — consumable intent, not durable layout veto.
      // Live layout from store (render-closure layoutMode lags under toggle).
      const decision = decideConversationDeepLinkLayout({
        applyKey,
        liveLayout: useModalStore.getState().layoutMode,
        appliedKey: positionAppliedRef.current,
        dismissedKey: positionLayoutDismissedRef.current,
        inFlightKey: positionInFlightRef.current,
        convDeepLinkKey: positionConvDeepLinkKeyRef.current,
        exhaustedKey: positionExhaustedRef.current?.key ?? null,
        layoutDiff: LAYOUT_DIFF,
      });
      if (decision === 'noop') return;
      if (decision === 'abandon') {
        positionLayoutDismissedRef.current = applyKey;
        markApplied();
        return;
      }
      clearVerifyTimer();
      positionInFlightRef.current = applyKey;
      positionConvDeepLinkKeyRef.current = applyKey;
      positionExhaustedRef.current = null;
      if (decision === 'force_leave_diff') {
        setLayoutMode(LAYOUT_CENTERED);
      }
      try {
        useModalStore.getState().requestConversationNav(anchor);
      } catch {
        /* ignore */
      }
      let ticks = 0;
      const MAX_TICKS = 100; // ~20s @ 200ms
      const tick = () => {
        // User opened Diff mid-loop — stop fighting layout / conversation focus.
        if (positionLayoutDismissedRef.current === applyKey) {
          markApplied();
          return;
        }
        if (useModalStore.getState().layoutMode === LAYOUT_DIFF) {
          positionLayoutDismissedRef.current = applyKey;
          markApplied();
          return;
        }
        ticks += 1;
        try {
          const st = useModalStore.getState();
          if (st.focusedConversationAnchor === anchor) {
            // Confirm the node is in the active conversation scroller viewport
            // when possible; stamp alone can race height settle.
            try {
              const scroller = document.querySelector(
                '.prp-body-panel--active .prp-conversation-virtual'
              ) as HTMLElement | null;
              const node = scroller
                ? (scroller.querySelector(
                    `[data-search-anchor="${CSS.escape(anchor)}"]`
                  ) as HTMLElement | null)
                : null;
              if (node && scroller) {
                const s = scroller.getBoundingClientRect();
                const r = node.getBoundingClientRect();
                const visible =
                  Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top);
                const ok =
                  visible > Math.min(48, Math.max(20, r.height * 0.15));
                if (ok) {
                  markApplied();
                  return;
                }
                // Focused but not in view — re-request nav to re-scroll.
                st.requestConversationNav(anchor);
              } else {
                markApplied();
                return;
              }
            } catch {
              markApplied();
              return;
            }
          } else if (st.pendingConversationNavAnchor !== anchor) {
            // Pending cleared without focus (lost) or never set — re-request
            st.requestConversationNav(anchor);
          }
          // Still waiting: ensure older pages load when target is off first window.
          if (ticks === 1 || ticks % 5 === 0) {
            kickLoadMoreIfNeeded();
          }
        } catch {
          /* ignore */
        }
        if (ticks >= MAX_TICKS) {
          // Soft exhaust — re-enter when corpus grows (more pages arrive).
          markSoftExhausted();
          return;
        }
        positionVerifyTimerRef.current = setTimeout(tick, 200);
      };
      positionVerifyTimerRef.current = setTimeout(tick, 80);
    };

    // Conversation deep-link: scroll/focus timeline or thread card
    if (routePage === 'conversation') {
      if (positionLayoutDismissedRef.current === applyKey) {
        positionAppliedRef.current = applyKey;
        return;
      }
      let anchor = resolveConversationAnchorForCommentId(detail, parsed.id);
      if (!anchor && parsed.id) {
        anchor = optimisticConversationAnchorForKind(parsed.id, hashKind);
      }
      if (!anchor) return;
      // Start immediately even before first feed paint so pending is live when
      // VirtualConversationList mounts (and layout switches off Diff).
      startConversationDeepLink(anchor);
      return () => clearVerifyTimer();
    }

    // Diff (default when page omitted or page=diff): mapped review comment roots.
    // Copy-link uses the exact comment id (root or reply). mappedComments is
    // roots-only — resolve reply → root so c:{replyId} still scrolls the thread.
    if (!mappedComments.length) {
      // Kick thread drain so Diff corpus can appear; conversation fallback later.
      kickLoadMoreIfNeeded();
      return;
    }
    let rootId: string | number | null = parsed.id;
    if (typeof resolveRootReviewCommentId === 'function') {
      const resolved = resolveRootReviewCommentId(
        detail?.reviewComments || detail?.review_comments || [],
        parsed.id
      );
      if (resolved != null && String(resolved) !== '') {
        rootId = resolved;
      }
    }
    const diffPos = `c:${rootId}`;
    const idx = findCommentIndexByPosition(mappedComments, diffPos);
    if (idx < 0) {
      // Not in Diff map yet — load more threads; fall back to conversation when
      // the comment exists there (issue comment or timeline review card).
      kickLoadMoreIfNeeded();
      const anchor = resolveConversationAnchorForCommentId(detail, parsed.id);
      if (anchor) {
        // Prefer conversation when hash page was unspecified OR when Diff cannot
        // host the target (issue comments; filtered/outdated threads).
        if (routePage == null || anchor.startsWith('issue-comment:')) {
          startConversationDeepLink(anchor);
          return () => clearVerifyTimer();
        }
      }
      // Thread not in mapped list yet (shell/by-ids still loading) — retry later
      return;
    }

    // Use the full Diff jump path (expand file, clear filters, pending re-scroll)
    // rather than a single raw scrollTop which fails for collapsed / off-window rows.
    // Always restart verify loop (effect cleanup clears prior timers).
    clearVerifyTimer();
    positionInFlightRef.current = applyKey;
    positionExhaustedRef.current = null;
    try {
      const row = mappedComments[idx];
      jumpToReviewComment({
        id: row?.id ?? rootId,
        path: row?.path || row?.filePath || null,
        line: row?.line ?? row?.originalLine ?? null,
        side: row?.side || null,
      });
    } catch {
      /* ignore */
    }

    let ticks = 0;
    const MAX_TICKS = 60; // ~12s
    const tick = () => {
      ticks += 1;
      try {
        // Re-resolve index in case mappedComments rebuilt
        let liveIdx = idx;
        const live = findCommentIndexByPosition(mappedComments, diffPos);
        if (live >= 0) liveIdx = live;
        const liveRow = mappedComments[liveIdx] || mappedComments[idx];
        if (liveRow) {
          jumpToReviewComment({
            id: liveRow?.id ?? rootId,
            path: liveRow?.path || liveRow?.filePath || null,
            line: liveRow?.line ?? liveRow?.originalLine ?? null,
            side: liveRow?.side || null,
          });
        }
        // Success when the inline thread is mounted in the Diff scroller and
        // intersects the viewport.
        const list = listRef.current as HTMLElement | null;
        const idStr = String(liveRow?.id ?? rootId ?? '');
        const thr =
          list?.querySelector?.(
            `.prp-inline-thread[data-search-anchor="review-comment:${CSS.escape(idStr)}"]`
          ) ||
          list?.querySelector?.(
            `[data-prp-comment-id="${CSS.escape(idStr)}"]`
          );
        if (thr && list) {
          const s = list.getBoundingClientRect();
          const r = (thr as HTMLElement).getBoundingClientRect();
          const visible =
            Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top);
          if (visible > Math.min(40, Math.max(16, r.height * 0.12))) {
            markApplied();
            return;
          }
        }
        if (ticks % 5 === 0) kickLoadMoreIfNeeded();
      } catch {
        /* ignore */
      }
      if (ticks >= MAX_TICKS) {
        markSoftExhausted();
        return;
      }
      positionVerifyTimerRef.current = setTimeout(tick, 200);
    };
    positionVerifyTimerRef.current = setTimeout(tick, 120);
    return () => clearVerifyTimer();
  }, [
    open,
    detail,
    detail?.number,
    detail?.comments,
    detail?.reviewThreads,
    detail?.review_threads,
    detail?.reviewComments,
    detail?.review_comments,
    detail?.timelineMeta,
    detail?.commentsMeta,
    detail?.reviewThreadsMeta,
    initialRoute?.position,
    initialRoute?.page,
    mappedComments,
    // Intentionally omit layoutMode: Conversation deep-link re-entry used to
    // re-force LAYOUT_CENTERED whenever the user opened Diff. Live layout is
    // read from the store inside startConversationDeepLink / expandDiff.
    virtualRows.length,
    setLayoutMode,
    jumpToReviewComment,
    onLoadMoreReviewThreads,
  ]);

  // Persist page UI for refresh: PR identity + page + file/line selection + forms.
  // High-freq fields (drafts, selection) read via getState + store subscribe (debounced).
  useEffect(() => {
    if (!open || !detail?.owner || !detail?.repo || !detail?.number) return;
    if (!routeWriteReady) return;
    if (typeof sessionStorage === 'undefined') return undefined;

    let timer = 0;
    const flush = () => {
      try {
        const st = useModalStore.getState();
        const page = layoutMode === LAYOUT_DIFF ? 'diff' : 'conversation';
        saveSessionView(
          sessionStorage,
          detail.owner,
          detail.repo,
          detail.number,
          {
            owner: detail.owner,
            repo: detail.repo,
            number: detail.number,
            page,
            layoutMode,
            diffMode,
            hideWhitespace,
            collapsedFiles: st.collapsedFiles,
            viewedPaths: st.viewedPaths,
            activeFilePath: st.activeFilePath,
            lineSelection: st.lineSelection,
            selectionDraft: st.selectionDraft,
            showSelectionComposer: st.showSelectionComposer,
            selectionIslandPhase,
            commentText: st.commentText,
            scrollTop: st.scrollTop,
          }
        );
      } catch {
        /* ignore */
      }
    };
    flush();
    const unsub = useModalStore.subscribe(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(flush, 200);
    });
    return () => {
      window.clearTimeout(timer);
      unsub();
      flush();
    };
  }, [
    open,
    detail?.owner,
    detail?.repo,
    detail?.number,
    layoutMode,
    diffMode,
    hideWhitespace,
    selectionIslandPhase,
    routeWriteReady,
  ]);

  // Sync URI + host session open snap.
  // Embed: GitHub /pull/N/changes[/{sha}|/{a}..{b}]#diff-…R…
  // List modal: legacy prp_* query params.
  // On close (open true → false), strip prp_* only for modal presentation.
  const uriWasOpenRef = useRef(false);
  useEffect(() => {
    if (!open || !detail?.number) {
      if (uriWasOpenRef.current) {
        uriWasOpenRef.current = false;
        if (!isEmbed) {
          try {
            if (typeof history !== 'undefined' && typeof location !== 'undefined') {
              clearLocationRoute(history, location);
            }
          } catch {
            /* ignore */
          }
        }
      }
      return;
    }
    if (!routeWriteReady) return;
    try {
      if (selectingRef?.current || pendingSelectionMoveRef?.current) return;
    } catch {
      /* ignore */
    }

    uriWasOpenRef.current = true;
    const page =
      layoutMode === LAYOUT_DIFF ? 'diff' : ('conversation' as const);
    let position: string | null = null;
    const liveCommentIndex = Number(useModalStore.getState().commentIndex);
    if (liveCommentIndex >= 0 && mappedComments[liveCommentIndex]) {
      position = buildPositionFromComment(mappedComments[liveCommentIndex]);
    } else {
      // Keep deep-link / keyboard-focus position in the URL. Writing null here
      // used to race with open(prp_position=…) and strip the share query before
      // the conversation scroller could promote pending → focused.
      try {
        const st = useModalStore.getState();
        const anchor = String(
          st.focusedConversationAnchor ||
            st.pendingConversationNavAnchor ||
            ''
        ).trim();
        const m = anchor.match(/^(?:issue|review)-comment:(.+)$/i);
        if (m?.[1]) {
          position = `c:${m[1]}`;
        } else if (
          initialRoute?.position != null &&
          String(initialRoute.position).trim()
        ) {
          position = String(initialRoute.position).trim();
        }
      } catch {
        /* ignore */
      }
    }

    const commits = githubCommitsFromFilter(diffCommitFilter);
    const sel =
      page === 'diff'
        ? githubSelectionFields(useModalStore.getState().lineSelection)
        : {
            filePath: null,
            startLine: null,
            endLine: null,
            side: null as 'LEFT' | 'RIGHT' | null,
          };
    const fileKey =
      page === 'diff' && sel.filePath ? githubDiffFileKey(sel.filePath) : null;

    const routePayload = {
      page,
      position,
      number: detail.number,
      commitSha: page === 'diff' ? commits.commitSha : null,
      commitEndSha: page === 'diff' ? commits.commitEndSha : null,
      filePath: sel.filePath,
      fileKey,
      startLine: sel.startLine,
      endLine: sel.endLine,
      side: sel.side,
    };
    // Outbound route updates are echoed back by the host as initialRoute.
    // Stamp the exact inbound dedupe key before writing so an older single-line
    // echo cannot overwrite a newer multi-line selection during key-repeat.
    ghSelectionAppliedRef.current = `${detail.number}:${
      fileKey || sel.filePath || ''
    }:${sel.startLine ?? ''}:${sel.endLine ?? ''}`;

    // Let the host update its route snapshot and URL together. Writing first
    // here can leave the embed watcher treating our own URL as external navigation.
    if (typeof onRouteChange === 'function') {
      onRouteChange(routePayload);
      return;
    }

    // Fixture / non-extension: write location directly (no chrome.*)
    try {
      if (typeof history !== 'undefined' && typeof location !== 'undefined') {
        if (isEmbed && detail.owner && detail.repo) {
          replaceGithubPrLocation(history, location, {
            owner: detail.owner,
            repo: detail.repo,
            number: detail.number,
            page,
            commitSha: routePayload.commitSha,
            commitEndSha: routePayload.commitEndSha,
            filePath: routePayload.filePath,
            fileKey: routePayload.fileKey,
            startLine: routePayload.startLine,
            endLine: routePayload.endLine,
            side: routePayload.side,
            // Re-emit #issuecomment- / #discussion_r so deep-link survives rewrites
            position: routePayload.position,
          });
        } else {
          replaceLocationRoute(history, location, {
            page,
            number: detail.number,
            position,
          });
        }
      }
    } catch {
      /* ignore */
    }
  }, [
    open,
    detail?.number,
    detail?.owner,
    detail?.repo,
    layoutMode,
    mappedComments,
    onRouteChange,
    routeWriteReady,
    isEmbed,
    diffCommitFilter,
    initialRoute?.position,
  ]);

  // Debounced URI/hash update when selection moves (no App re-render per caret)
  useEffect(() => {
    if (!open || !routeWriteReady || !detail?.number) return undefined;
    let timer = 0;
    const unsub = useModalStore.subscribe((state, prev) => {
      if (state.layoutMode !== LAYOUT_DIFF) {
        if (prev.layoutMode === LAYOUT_DIFF) window.clearTimeout(timer);
        return;
      }
      if (state.lineSelection === prev.lineSelection) return;
      window.clearTimeout(timer);
      const flushRoute = () => {
        if (useModalStore.getState().layoutMode !== LAYOUT_DIFF) return;
        // Long frames can create >280ms gaps inside a held burst. Do not turn
        // those gaps into history/style work; wait for the shared idle stamp.
        if (
          document.documentElement.hasAttribute('data-prp-diff-nav-active')
        ) {
          timer = window.setTimeout(flushRoute, 80);
          return;
        }
        try {
          const sel = githubSelectionFields(
            useModalStore.getState().lineSelection
          );
          const commits = githubCommitsFromFilter(diffCommitFilter);
          const fileKey = sel.filePath
            ? githubDiffFileKey(sel.filePath)
            : null;
          ghSelectionAppliedRef.current = `${detail.number}:${
            fileKey || sel.filePath || ''
          }:${sel.startLine ?? ''}:${sel.endLine ?? ''}`;
          if (typeof onRouteChange === 'function') {
            onRouteChange({
              page: 'diff',
              position: null,
              number: detail.number,
              commitSha: commits.commitSha,
              commitEndSha: commits.commitEndSha,
              filePath: sel.filePath,
              fileKey,
              startLine: sel.startLine,
              endLine: sel.endLine,
              side: sel.side,
            });
          }
        } catch {
          /* ignore */
        }
      };
      timer = window.setTimeout(flushRoute, 280);
    });
    return () => {
      unsub();
      window.clearTimeout(timer);
    };
  }, [open, routeWriteReady, detail?.number, onRouteChange, diffCommitFilter]);

  // Reset route restore markers when modal closes
  useEffect(() => {
    if (open) return undefined;
    routeRestoreKeyRef.current = null;
    restoredSessionPrKey = null;
    positionAppliedRef.current = null;
    positionInFlightRef.current = null;
    positionExhaustedRef.current = null;
    positionConvDeepLinkKeyRef.current = null;
    positionLayoutDismissedRef.current = null;
    positionLoadMoreKickRef.current = 0;
    if (positionVerifyTimerRef.current) {
      clearTimeout(positionVerifyTimerRef.current);
      positionVerifyTimerRef.current = null;
    }
    setRouteWriteReady(false);
    return undefined;
  }, [open]);

  /**
   * Stop conversation deep-link verify / re-entry from reclaiming Conversation
   * after the user opens Diff (toggle, search jump, file deep-link).
   * Diff-position deep-links call expandDiff via jumpToReviewComment while
   * positionConvDeepLinkKeyRef is null — those are left alone.
   */
  function abandonConversationPositionDeepLink() {
    try {
      const page = normalizePage(initialRoute?.page);
      const pos = initialRoute?.position ?? null;
      const num = detailRef.current?.number ?? detail?.number;
      const routeKey = conversationDeepLinkApplyKey(num, pos);
      if (
        !shouldAbandonConversationDeepLinkOnExpandDiff({
          convDeepLinkKey: positionConvDeepLinkKeyRef.current,
          routePage: page,
          position: pos,
        })
      ) {
        return;
      }
      const key = positionConvDeepLinkKeyRef.current || routeKey;
      if (!key) return;
      positionLayoutDismissedRef.current = key;
      positionAppliedRef.current = key;
      positionInFlightRef.current = null;
      positionConvDeepLinkKeyRef.current = null;
      if (positionVerifyTimerRef.current) {
        clearTimeout(positionVerifyTimerRef.current);
        positionVerifyTimerRef.current = null;
      }
    } catch {
      /* ignore */
    }
  }

  /** Instant layout swap — keep-alive panels, no fade/scale on Diff ↔ Conversation. */

  return {
    abandonConversationPositionDeepLink, uriWasOpenRef
  };
}
