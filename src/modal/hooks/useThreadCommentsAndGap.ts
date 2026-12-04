// @ts-nocheck — Phase 9 extract
import { useCallback, useRef, useState } from 'react';
/**
 * SOURCE OF TRUTH — PR modal shell composition root (Phase 7).
 * Complete TypeScript module: providers, layout, command wiring, page switch.
 * Domain mutations: src/modal/commands/*
 * Capture hotkeys: src/modal/hooks/usePrModalHotkeys.ts
 * Public entry: PrModalApp.tsx re-exports this shell.
 */
import { threadCommentsAreLoaded, isGraphqlReviewThreadNodeId } from '../lib/review-threads';
import { mergeLineRanges, resolveExpandRange, makeExpandBusyKey } from '../lib/diff-rows';
import { shouldFollowThreadRelocateOnExpand } from '../lib/comment-nav';
import { applyResolveStamps } from '../lib/pr-edit-api';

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
/** threads+gap */
export function useThreadCommentsAndGap(b: any) {
  const detailProp = b.detailProp;
  const onLoadReviewThreadComments = b.onLoadReviewThreadComments;
  const setDiffFileLines = b.setDiffFileLines;
  const setDiffExpandedRanges = b.setDiffExpandedRanges;
  const setDiffExpandBusyKey = b.setDiffExpandBusyKey;
  const applyDomainDetailToHost = b.applyDomainDetailToHost;
  const detail = b.detail;
  const detailRef = b.detailRef;
  const diffFileLines = b.diffFileLines;
  const diffThreadCollapse = b.diffThreadCollapse;
  const setDiffThreadCollapse = b.setDiffThreadCollapse;
  const setActionMsg = b.setActionMsg;
  const threadsByCommentId = b.threadsByCommentId;
  const virtualRows = b.virtualRows;

  async function onExpandDiffGap(
    row: any,
    direction: 'all' | 'up' | 'down' | 'fromStart' | 'fromEnd' = 'all'
  ) {
    if (!detail || !row?.filePath) return;
    // fromStart/fromEnd = front/back of the remaining gap; up/down kept as aliases
    const range = resolveExpandRange(direction, row);
    if (!range) return;
    const path = String(row.filePath);
    // Busy key uses **gap identity** (gapStart/End), not the expanded sub-range,
    // so partial fromStart/fromEnd still disable matching edge controls.
    const busyKey =
      typeof makeExpandBusyKey === 'function'
        ? makeExpandBusyKey(path, row, direction)
        : `${path}:${row.gapStartNew}-${row.gapEndNew}:${direction}`;
    setDiffExpandBusyKey(busyKey);
    try {
      let lines = diffFileLines.get(path);
      if (!lines) {
        const api = globalThis.PRTreeFetch;
        if (!api?.getRepoFileText) {
          throw new Error('File read API unavailable');
        }
        const ref = detail.headSha || detail.headRef;
        const res = await api.getRepoFileText(detail.owner, detail.repo, {
          path,
          ref,
        });
        // Another PR (or a new head) by now: these lines are not its file.
        const live = detailRef?.current;
        if (
          !live ||
          live.owner !== detail.owner ||
          live.repo !== detail.repo ||
          Number(live.number) !== Number(detail.number) ||
          Boolean(live.headSha && detail.headSha && live.headSha !== detail.headSha)
        ) {
          return;
        }
        lines = String(res?.text ?? '').split('\n');
        // split keeps a trailing empty entry when file ends with \n — matches editors
        setDiffFileLines((prev) => {
          const next = new Map(prev);
          next.set(path, lines as string[]);
          return next;
        });
      }
      setDiffExpandedRanges((prev) => {
        const next = new Map(prev);
        next.set(path, mergeLineRanges(prev.get(path) || [], range.start, range.end));
        return next;
      });
    } catch (e: any) {
      setActionMsg(e?.message || 'Failed to expand diff context');
    } finally {
      setDiffExpandBusyKey((k) => (k === busyKey ? null : k));
    }
  }

  /**
   * Collapse map key: prefer stable PRRT threadNodeId so shell:… → numeric id
   * hydrate does not lose expand state or re-default to resolved-collapsed.
   */
  function collapseKeyForThread(
    commentId: any,
    threadNodeId: any = null
  ): string {
    const tid = threadNodeId != null ? String(threadNodeId) : '';
    if (tid && isGraphqlReviewThreadNodeId(tid)) return tid;
    const fromComment = resolveThreadNodeIdFromCommentId(commentId);
    if (fromComment) return fromComment;
    return String(commentId ?? '');
  }

  function isDiffThreadCollapsed(
    commentId: any,
    resolved: boolean,
    threadNodeId: any = null
  ) {
    const key = collapseKeyForThread(commentId, threadNodeId);
    if (key && diffThreadCollapse.has(key)) {
      return Boolean(diffThreadCollapse.get(key));
    }
    // Legacy keys (shell:… / numeric) during transition
    const legacy = String(commentId ?? '');
    if (legacy && diffThreadCollapse.has(legacy)) {
      return Boolean(diffThreadCollapse.get(legacy));
    }
    return Boolean(resolved);
  }

  /** In-flight lazy comment loads (PRRT id → promise). */
  const lazyThreadCommentsInflight = useRef(new Map());
  /** PRRT ids currently loading full comments (header spinner). */
  const [lazyLoadingThreadIds, setLazyLoadingThreadIds] = useState(
    () => new Set<string>()
  );

  /**
   * Ensure full comments for a GraphQL shell thread (expand path).
   * No-op when comments already loaded or REST synthetic ids.
   */
  const ensureThreadCommentsLoaded = useCallback(
    async (threadNodeId: any) => {
      const tid = String(threadNodeId || '').trim();
      if (!tid || !isGraphqlReviewThreadNodeId(tid)) return null;
      const snap = detailRef.current || detailProp;
      const th = (Array.isArray(snap?.reviewThreads) ? snap.reviewThreads : []).find(
        (t: any) => t && String(t.threadNodeId) === tid
      );
      if (
        typeof threadCommentsAreLoaded === 'function' &&
        threadCommentsAreLoaded(th || { threadNodeId: tid }, snap?.reviewComments)
      ) {
        return snap;
      }
      const inflight = lazyThreadCommentsInflight.current;
      if (inflight.has(tid)) return inflight.get(tid);

      setLazyLoadingThreadIds((prev) => {
        if (prev.has(tid)) return prev;
        const next = new Set(prev);
        next.add(tid);
        return next;
      });

      const run = (async () => {
        try {
          if (typeof onLoadReviewThreadComments === 'function') {
            const next = await onLoadReviewThreadComments(tid);
            if (next && typeof next === 'object') {
              applyDomainDetailToHost((prev: any) => {
                if (!prev || Number(prev.number) !== Number(next.number)) {
                  return next;
                }
                const folded = {
                  ...prev,
                  reviewThreads: next.reviewThreads ?? prev.reviewThreads,
                  reviewComments: next.reviewComments ?? prev.reviewComments,
                  reviewThreadsMeta:
                    next.reviewThreadsMeta ?? prev.reviewThreadsMeta,
                  reviewCommentsMeta:
                    next.reviewCommentsMeta ?? prev.reviewCommentsMeta,
                };
                // Re-apply resolve/unresolve write-through stamps — lazy by-ids
                // must not resurrect pre-mutation isResolved after local stamp.
                return typeof applyResolveStamps === 'function'
                  ? applyResolveStamps(folded, prev._resolveStamps)
                  : folded;
              });
            }
            return next;
          }
          // Fallback: bridge fetch + local merge when host prop missing
          const api = globalThis.PRTreeFetch;
          if (!api?.fetchReviewThreadsByIds || !api?.mergeReviewThreadsPageIntoDetail) {
            return null;
          }
          const bulk = await api.fetchReviewThreadsByIds([tid]);
          const base = detailRef.current || detailProp;
          if (!base) return null;
          const merged = api.mergeReviewThreadsPageIntoDetail(base, bulk, 'ids');
          const stamped =
            typeof applyResolveStamps === 'function'
              ? applyResolveStamps(merged, base._resolveStamps)
              : merged;
          applyDomainDetailToHost(stamped);
          return stamped;
        } catch {
          return null;
        } finally {
          inflight.delete(tid);
          setLazyLoadingThreadIds((prev) => {
            if (!prev.has(tid)) return prev;
            const next = new Set(prev);
            next.delete(tid);
            return next;
          });
        }
      })();
      inflight.set(tid, run);
      return run;
    },
    [detailProp, onLoadReviewThreadComments]
  );

  function resolveThreadNodeIdFromCommentId(commentId: any): string | null {
    const key = String(commentId ?? '');
    if (!key) return null;
    if (isGraphqlReviewThreadNodeId(key)) return key;
    const th = threadsByCommentId.get(key);
    if (th?.threadNodeId && isGraphqlReviewThreadNodeId(th.threadNodeId)) {
      return String(th.threadNodeId);
    }
    const c = (detail?.reviewComments || []).find(
      (x: any) => x && String(x.id) === key
    );
    if (c?.threadNodeId && isGraphqlReviewThreadNodeId(c.threadNodeId)) {
      return String(c.threadNodeId);
    }
    // shell:PRRT_… id
    if (key.startsWith('shell:') && isGraphqlReviewThreadNodeId(key.slice(6))) {
      return key.slice(6);
    }
    return null;
  }

  function onToggleThreadCollapse(
    commentId: any,
    resolved?: boolean,
    threadNodeId: any = null
  ) {
    const tid =
      (threadNodeId && isGraphqlReviewThreadNodeId(threadNodeId)
        ? String(threadNodeId)
        : null) || resolveThreadNodeIdFromCommentId(commentId);
    const key = collapseKeyForThread(commentId, tid);
    if (!key) return;
    const currently = isDiffThreadCollapsed(commentId, Boolean(resolved), tid);
    const nextCollapsed = !currently;
    setDiffThreadCollapse((prev) => {
      const next = new Map(prev);
      next.set(key, nextCollapsed);
      const legacy = String(commentId ?? '');
      if (legacy && legacy !== key) next.set(legacy, nextCollapsed);
      return next;
    });
    if (!nextCollapsed && tid) {
      const comments = Array.isArray(detail?.reviewComments)
        ? detail.reviewComments
        : [];
      const row = Array.isArray(virtualRows)
        ? virtualRows.find(
            (r: any) =>
              r?.kind === 'inline-comment' &&
              (String(r.commentId) === String(commentId) ||
                (tid && String(r.threadNodeId) === tid))
          )
        : null;
      const comment =
        comments.find((x: any) => x && String(x.id) === String(commentId)) ||
        comments.find((x: any) => x && String(x.threadNodeId) === tid) ||
        null;
      const th = (Array.isArray(detail?.reviewThreads)
        ? detail.reviewThreads
        : []
      ).find((t: any) => t && String(t.threadNodeId) === tid);
      const alreadyLoaded = Boolean(th?.commentsLoaded === true);
      const follow =
        shouldFollowThreadRelocateOnExpand(comment) ||
        (!comment && row && row.newLine == null && row.oldLine == null);
      if (follow && !alreadyLoaded) {
        const jumpRef = b.pendingCommentJumpRef;
        if (jumpRef && typeof jumpRef === 'object') {
          jumpRef.current = {
            commentId: commentId ?? comment?.id ?? tid,
            path: comment?.path || row?.filePath || undefined,
            threadNodeId: tid,
            waitUntilLoaded: true,
            fromRowIndex:
              row?.rowIndex != null ? Number(row.rowIndex) : null,
          };
        }
      }
      void ensureThreadCommentsLoaded(tid);
    }
  }

  return {
    collapseKeyForThread, ensureThreadCommentsLoaded, isDiffThreadCollapsed, onExpandDiffGap, onToggleThreadCollapse, resolveThreadNodeIdFromCommentId, lazyLoadingThreadIds
  };
}
