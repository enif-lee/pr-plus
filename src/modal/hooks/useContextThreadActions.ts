// @ts-nocheck — Phase 9 extract
import { useCallback } from 'react';
/**
 * SOURCE OF TRUTH — PR modal shell composition root (Phase 7).
 * Complete TypeScript module: providers, layout, command wiring, page switch.
 * Domain mutations: src/modal/commands/*
 * Capture hotkeys: src/modal/hooks/usePrModalHotkeys.ts
 * Public entry: PrModalApp.tsx re-exports this shell.
 */
import { LAYOUT_DIFF } from '../lib/layout-mode';
import { focusContextThreadReply, focusContextThreadReplyAfterPaint, isContextThreadReplyFocused } from '../lib/context-thread-dom';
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
/** context thread */
export function useContextThreadActions(b: any) {
  const onReplyToThread = b.onReplyToThread;
  const onResolveThread = b.onResolveThread;
  const onToggleThreadCollapse = (...args: any[]) => b.onToggleThreadCollapse?.(...args);
  const isDiffThreadCollapsed = (...args: any[]) => b.isDiffThreadCollapsed?.(...args);
  const asideToggleRef = b.asideToggleRef;
  const contextThreadActionsRef = b.contextThreadActionsRef || { current: null };
  const jumpToReviewComment = b.jumpToReviewComment;
  const layoutMode = b.layoutMode;
  const mappedComments = b.mappedComments;
  const onToggleFileNavCollapse = (...args: any[]) =>
    b.onToggleFileNavCollapse?.(...args);
  const setCommentIndex = b.setCommentIndex;
  const threadsByCommentId = b.threadsByCommentId;

  const onRegisterContextThreadActions = useCallback(
    (
      api: {
        fold: () => boolean;
        foldCollapse?: () => boolean;
        foldExpand?: () => boolean;
        gotoDiff: () => boolean;
        comment: () => boolean;
        resolve: () => boolean;
      } | null
    ) => {
      contextThreadActionsRef.current =
        api && typeof api.fold === 'function' ? api : null;
    },
    []
  );

  /**
   * ⌥B — Diff: files navigator; Conversation: metadata rail.
   */
  function toggleSidePanel() {
    if (layoutMode === LAYOUT_DIFF) {
      onToggleFileNavCollapse();
      return;
    }
    try {
      asideToggleRef.current?.();
    } catch {
      /* ignore */
    }
  }

  /** Active Diff review-thread unit (⌥J/K nav index) — always read live store. */
  function getActiveDiffContextThread(): any | null {
    const st = useModalStore.getState();
    if (st.layoutMode !== LAYOUT_DIFF) return null;
    const list = mappedComments;
    if (!list.length) return null;
    let idx = Number(st.commentIndex);
    if (!(idx >= 0 && idx < list.length) && st.activeDiffCommentId != null) {
      idx = list.findIndex(
        (c: any) => String(c?.id) === String(st.activeDiffCommentId)
      );
    }
    if (!(idx >= 0 && idx < list.length)) return null;
    return list[idx] || null;
  }

  /**
   * Ensure Diff has a context thread before fold/comment/resolve.
   * Seeds index 0 when user has not yet pressed ⌥J/K.
   */
  function ensureDiffContextThread(): any | null {
    let c = getActiveDiffContextThread();
    if (c) return c;
    const st = useModalStore.getState();
    if (st.layoutMode !== LAYOUT_DIFF || !mappedComments.length) return null;
    const first = mappedComments[0];
    if (!first || first.id == null) return null;
    setCommentIndex(0);
    useModalStore.getState().setActiveDiffCommentId(first.id);
    return first;
  }

  function runDiffContextThreadAction(
    kind:
      | 'fold'
      | 'foldCollapse'
      | 'foldExpand'
      | 'gotoDiff'
      | 'comment'
      | 'resolve'
  ): boolean {
    const c = ensureDiffContextThread();
    if (!c || c.id == null) return false;
    const id = c.id;
    const anchor = `review-comment:${id}`;
    const thread = threadsByCommentId?.get?.(String(id)) || null;
    const resolved = Boolean(thread?.resolved ?? c.resolved);
    const pending = Boolean(
      c.pending || thread?.pending || thread?.root?.pending
    );
    const threadNodeId =
      thread?.threadNodeId ||
      c.threadNodeId ||
      thread?.root?.threadNodeId ||
      null;

    if (kind === 'fold') {
      onToggleThreadCollapse(id, resolved);
      return true;
    }
    if (kind === 'foldCollapse' || kind === 'foldExpand') {
      const wantCollapsed = kind === 'foldCollapse';
      const currently = isDiffThreadCollapsed(id, resolved);
      if (currently !== wantCollapsed) {
        onToggleThreadCollapse(id, resolved);
      }
      return true;
    }
    if (kind === 'gotoDiff') {
      // Already on Diff — re-reveal the active thread (scroll + expand file).
      jumpToReviewComment({
        id,
        path: c.path || thread?.root?.path || thread?.path,
        line: c.line ?? c.originalLine ?? thread?.root?.line ?? null,
        side: c.side || thread?.root?.side || 'RIGHT',
      });
      return true;
    }
    if (kind === 'comment') {
      if (isContextThreadReplyFocused(anchor)) {
        const drafts = useModalStore.getState().replyDrafts || {};
        const body = String(
          drafts[String(id)] ||
            (id != null ? drafts[String(Number(id))] : '') ||
            ''
        ).trim();
        if (!body) return false;
        void onReplyToThread(
          {
            id,
            path: c.path || thread?.root?.path,
            line: c.line ?? thread?.root?.line ?? null,
            side: c.side || thread?.root?.side || 'RIGHT',
            threadNodeId,
            root: thread?.root || c,
          },
          { mode: 'comment' }
        );
        return true;
      }
      // Expand if collapsed before focus (composer unmounts when collapsed).
      if (isDiffThreadCollapsed(id, resolved)) {
        onToggleThreadCollapse(id, resolved);
      }
      // Jump only when the thread is not already the active Diff context —
      // jumpToReviewComment can virtualize/remount and race ghost→textarea open.
      const stLive = useModalStore.getState();
      const alreadyActive =
        stLive.activeDiffCommentId != null &&
        String(stLive.activeDiffCommentId) === String(id);
      let mounted = false;
      try {
        mounted = Boolean(
          typeof document !== 'undefined' &&
            document.querySelector(
              `.prp-body-panel--active .prp-inline-thread--context-active, .prp-body-panel--active [data-search-anchor="review-comment:${String(id)}"]`
            )
        );
      } catch {
        mounted = false;
      }
      if (!alreadyActive || !mounted) {
        jumpToReviewComment({
          id,
          path: c.path || thread?.root?.path || thread?.path,
          line: c.line ?? c.originalLine ?? thread?.root?.line ?? null,
          side: c.side || thread?.root?.side || 'RIGHT',
        });
      }
      focusContextThreadReplyAfterPaint(anchor);
      // Immediate best-effort focus (AfterPaint retries if ghost still mounting)
      try {
        focusContextThreadReply(anchor);
      } catch {
        /* ignore */
      }
      return true;
    }
    if (kind === 'resolve') {
      if (!threadNodeId || pending) return false;
      void onResolveThread(threadNodeId, !resolved);
      return true;
    }
    return false;
  }

  function runContextThreadAction(
    kind:
      | 'fold'
      | 'foldCollapse'
      | 'foldExpand'
      | 'gotoDiff'
      | 'comment'
      | 'resolve'
  ): boolean {
    // Prefer live store layout — keep-alive Conversation stays mounted on Diff.
    const liveLayout = useModalStore.getState().layoutMode;
    if (liveLayout === LAYOUT_DIFF) {
      return runDiffContextThreadAction(kind);
    }
    try {
      if (kind === 'foldCollapse') {
        const api = contextThreadActionsRef.current;
        if (typeof api?.foldCollapse === 'function') {
          return Boolean(api.foldCollapse());
        }
        // Fallback: toggle only if currently expanded (legacy API)
        return Boolean(api?.fold?.());
      }
      if (kind === 'foldExpand') {
        const api = contextThreadActionsRef.current;
        if (typeof api?.foldExpand === 'function') {
          return Boolean(api.foldExpand());
        }
        return Boolean(api?.fold?.());
      }
      return Boolean(contextThreadActionsRef.current?.[kind]?.());
    } catch {
      return false;
    }
  }


  return {
    ensureDiffContextThread, getActiveDiffContextThread, onRegisterContextThreadActions, runContextThreadAction, runDiffContextThreadAction, toggleSidePanel
  };
}
