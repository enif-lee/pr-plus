// @ts-nocheck — Phase 9 extract
/**
 * SOURCE OF TRUTH — PR modal shell composition root (Phase 7).
 * Complete TypeScript module: providers, layout, command wiring, page switch.
 * Domain mutations: src/modal/commands/*
 * Capture hotkeys: src/modal/hooks/usePrModalHotkeys.ts
 * Public entry: PrModalApp.tsx re-exports this shell.
 */
import { beginDiffNavPerfSample, endDiffNavPerfSample, isDiffNavPerfEnabled } from '../lib/diff-nav-perf';
import { materializeCollapsedPaths, expandPathInCollapsedSet, isPathCollapsed } from '../lib/collapse';
import {
  scrollTopForIndex,
  scrollTopToRevealIndex,
  applyProgrammaticDiffScroll,
  DIFF_HOP_FROM_TOP,
} from '../lib/virtual-range';
import {
  isThreadSelection,
  moveLineSelection,
  coalesceSelectionMoveDelta,
  isSelectionAtFileEdge,
  SELECTION_ACTIONS_REVEAL_MS,
  SELECTION_NAV_BUSY_ATTR,
  resolveSelectionIslandRevealPhase,
  shouldShowSelectionActionGroup,
} from '../lib/line-selection';
import { resolveAdjacentFileNav } from '../lib/shortcut-policy';
import { listReviewThreadFocusUnits, seedReviewThreadFocusUnit } from '../lib/thread-reply-nav';
import { useModalStore } from '../store/modal-store';
import '../views/chrome/ShellLayout.css';
import '../views/chrome/LoadingSkeleton.css';
import { ROW_HEIGHT } from '@common/utils';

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
/** selection keyboard */
export function useSelectionKeyboard(b: any) {
  const onSelectFile = (...args: any[]) => b.onSelectFile?.(...args);
  const setSelectionIslandPhase = b.setSelectionIslandPhase;
  const clearDiffThreadFocusIfNeeded = (...args: any[]) => b.clearDiffThreadFocusIfNeeded?.(...args);
  const annotatedFiles = b.annotatedFiles;
  const autoExpandOnFileNav = b.autoExpandOnFileNav;
  const displayFiles = b.displayFiles;
  const getDiffScrollMetrics = b.getDiffScrollMetrics;
  const isEmbed = b.isEmbed;
  const lastExitedMultiReplyRef = b.lastExitedMultiReplyRef;
  const listRef = b.listRef;
  const mappedComments = b.mappedComments;
  const noteDiffNavActivity = b.noteDiffNavActivity;
  const optArrowRafRef = b.optArrowRafRef;
  const optHeldRef = b.optHeldRef;
  const optHintsSuppressedRef = b.optHintsSuppressedRef;
  const pendingCommentJumpRef = b.pendingCommentJumpRef;
  const pendingCrossFileSeedRef = b.pendingCrossFileSeedRef;
  const pendingGotoRef = b.pendingGotoRef;
  const pendingOptArrowDirRef = b.pendingOptArrowDirRef;
  const pendingSelectionMoveRef = b.pendingSelectionMoveRef;
  const readActiveFilePath = b.readActiveFilePath;
  const repliesForRootCommentId = b.repliesForRootCommentId;
  const scrollDiffThreadUnitIntoView = b.scrollDiffThreadUnitIntoView;
  const scrollFocusedThreadUnitIntoView = b.scrollFocusedThreadUnitIntoView;
  const selectingRef = b.selectingRef;
  const selectionActionsTimerRef = b.selectionActionsTimerRef;
  const selectionHoverRevealRef = b.selectionHoverRevealRef;
  const selectionIslandPhaseRef = b.selectionIslandPhaseRef;
  const selectionMoveRafRef = b.selectionMoveRafRef;
  const selectionNavBusyRef = b.selectionNavBusyRef;
  const setActiveFilePathForNav = b.setActiveFilePathForNav;
  const setCollapsedFiles = b.setCollapsedFiles;
  const setCommentIndex = b.setCommentIndex;
  const setLineSelection = b.setLineSelection;
  const setScrollTop = b.setScrollTop;
  const setSelecting = b.setSelecting;
  const setSelectionIslandLeaving = b.setSelectionIslandLeaving;
  const setShowSelectionComposer = b.setShowSelectionComposer;
  const singleFileMode = b.singleFileMode;
  const tryReenterExitedMultiReply = b.tryReenterExitedMultiReply;
  const viewedPaths = b.viewedPaths;
  const viewportHeightRef = b.viewportHeightRef;
  const virtualRows = b.virtualRows;
  const virtualRowsRef = b.virtualRowsRef;

  function clearSelectionActionsTimer() {
    if (selectionActionsTimerRef.current != null) {
      clearTimeout(selectionActionsTimerRef.current);
      selectionActionsTimerRef.current = null;
    }
  }

  /** Stamp documentElement so ShortcutHint / CSS can hide badges during jump. */
  function setSelectionNavBusy(busy: boolean) {
    const next = Boolean(busy);
    selectionNavBusyRef.current = next;
    try {
      const root =
        typeof document !== 'undefined' ? document.documentElement : null;
      if (!root) return;
      if (next) root.setAttribute(SELECTION_NAV_BUSY_ATTR, '1');
      else root.removeAttribute(SELECTION_NAV_BUSY_ATTR);
    } catch {
      /* ignore */
    }
  }

  /** Cancel queued Diff selection work; file jumps may also drop the cursor. */
  function clearLineSelectionForNav(preserveCursor = false) {
    clearSelectionActionsTimer();
    setSelectionNavBusy(false);
    if (selectionMoveRafRef.current) {
      selectionMoveRafRef.current.cancel();
      selectionMoveRafRef.current = null;
    }
    pendingSelectionMoveRef.current = null;
    if (optArrowRafRef.current) {
      optArrowRafRef.current.cancel();
      optArrowRafRef.current = null;
    }
    pendingOptArrowDirRef.current = 0;
    pendingCrossFileSeedRef.current = null;
    pendingGotoRef.current = null;
    pendingCommentJumpRef.current = null;
    lastExitedMultiReplyRef.current = null;
    selectingRef.current = false;
    setSelecting(false);
    if (!preserveCursor && useModalStore.getState().lineSelection) {
      setLineSelection(null);
    }
    setShowSelectionComposer(false);
    setSelectionIslandLeaving(false);
    if (selectionIslandPhaseRef.current !== 'actions') {
      setSelectionIslandPhase('actions');
    }
  }

  /**
   * Mount/unmount the selection action group from pure policy:
   * selection alone never shows — need Opt-hold, hover, or comment phase.
   */
  function syncSelectionActionReveal() {
    const st = useModalStore.getState();
    const sel = st.lineSelection;
    const phase = selectionIslandPhaseRef.current;
    const thread =
      !sel ||
      (typeof isThreadSelection === 'function'
        ? isThreadSelection(sel)
        : sel.kind === 'thread' ||
          sel.subjectType === 'thread' ||
          sel.kind === 'inline-comment');
    const hasLineOrFile = Boolean(sel && !thread);
    let domOpt = false;
    try {
      const root = typeof document !== 'undefined' ? document.documentElement : null;
      domOpt = Boolean(
        root?.hasAttribute?.('data-prp-opt-held') ||
          root?.classList?.contains?.('prp-opt-held')
      );
    } catch {
      domOpt = false;
    }
    const optHeld = Boolean(
      optHeldRef.current || st.optHintsActive || domOpt
    );
    const show =
      typeof shouldShowSelectionActionGroup === 'function'
        ? shouldShowSelectionActionGroup({
            hasLineOrFileSelection: hasLineOrFile,
            selecting: Boolean(st.selecting || selectingRef.current),
            optHeld,
            hoverReveal: Boolean(selectionHoverRevealRef.current),
            // Explicit Opt latch (DOM attr) wins over a stuck jump-busy flag.
            selectionNavBusy: Boolean(selectionNavBusyRef.current) && !domOpt,
            optHintsSuppressed: Boolean(optHintsSuppressedRef.current),
            phase,
          })
        : phase === 'comment' ||
          (!selectionNavBusyRef.current &&
            (optHeld || selectionHoverRevealRef.current));

    if (show) {
      setSelectionIslandLeaving(false);
      // Ensure actions phase when revealing via Opt/hover (comment stays)
      if (phase !== 'comment') {
        const nextPhase =
          typeof resolveSelectionIslandRevealPhase === 'function'
            ? resolveSelectionIslandRevealPhase(sel)
            : 'actions';
        if (nextPhase === 'hidden') {
          if (st.showSelectionComposer) setShowSelectionComposer(false);
          return;
        }
        if (selectionIslandPhaseRef.current !== 'actions') {
          selectionIslandPhaseRef.current = 'actions';
          setSelectionIslandPhase('actions');
        }
      }
      if (!st.showSelectionComposer) setShowSelectionComposer(true);
      return;
    }
    // Hide action dock; never tear down an open comment island here
    if (phase === 'comment') return;
    if (st.showSelectionComposer) setShowSelectionComposer(false);
  }

  /**
   * After select/move: hide actions dock + ShortcutHints immediately, then after
   * SELECTION_ACTIONS_REVEAL_MS settle re-sync (Opt-hold / hover may show dock).
   * Comment phase stays open. Jump-hold resets the timer on every move.
   */
  function scheduleSelectionActionsReveal() {
    clearSelectionActionsTimer();
    const phase = selectionIslandPhaseRef.current;
    if (phase === 'comment' && useModalStore.getState().lineSelection) {
      // Keep comment island; do not auto-flip to actions
      setSelectionNavBusy(false);
      if (!useModalStore.getState().showSelectionComposer) {
        setShowSelectionComposer(true);
      }
      return;
    }
    // Jump in flight: suppress floatbar + all ShortcutHints until settle
    setSelectionNavBusy(true);
    if (useModalStore.getState().showSelectionComposer) {
      setShowSelectionComposer(false);
    }
    const delay =
      typeof SELECTION_ACTIONS_REVEAL_MS === 'number' &&
      SELECTION_ACTIONS_REVEAL_MS > 0
        ? SELECTION_ACTIONS_REVEAL_MS
        : 450;
    selectionActionsTimerRef.current = setTimeout(() => {
      selectionActionsTimerRef.current = null;
      setSelectionNavBusy(false);
      // Arm store + floatbar in one turn so ShortcutHints mount with the dock
      // (same Opt-hold gesture after selection settle).
      try {
        const optDown =
          Boolean(optHeldRef.current) ||
          (typeof document !== 'undefined' &&
            Boolean(
              document.documentElement?.hasAttribute?.('data-prp-opt-held')
            ));
        if (optDown && !optHintsSuppressedRef.current) {
          useModalStore.getState().setOptHintsActive(true);
        }
      } catch {
        /* ignore */
      }
      try {
        syncSelectionActionReveal();
      } catch {
        /* ignore */
      }
    }, delay);
  }

  function setSelectionHoverReveal(next: boolean) {
    const v = Boolean(next);
    if (selectionHoverRevealRef.current === v) return;
    selectionHoverRevealRef.current = v;
    syncSelectionActionReveal();
  }

  /**
   * Keep selection head visible with **minimal** scroll — do not re-center.
   * Forcing scrollTopForIndex (quarter align) on every arrow key jumps the Diff
   * upward after file-nav pin and suddenly reveals the previous file.
   */
  function scrollSelectionHeadDomOnly(sel: any) {
    const headIdx = Number(sel?.headRowIndex);
    if (!Number.isFinite(headIdx) || headIdx < 0) return;
    try {
      const el = listRef.current as HTMLElement | null;
      const cur =
        el && typeof el.scrollTop === 'number'
          ? el.scrollTop
          : Number(useModalStore.getState().scrollTop) || 0;
      const vp =
        el && el.clientHeight > 0
          ? el.clientHeight
          : viewportHeightRef.current;
      const { avgH: h, rowOffsetList: offs } = getDiffScrollMetrics();
      // Sticky file header overlays the top of the Diff list (~ROW_HEIGHT).
      // Without padTop, ArrowUp pins the caret under that fixed bar.
      // padBottom stays minimal: action floatbar flips **above** the selection
      // when the scroller bottom is tight (SelectionCommentBar +
      // resolveSelectionDockVerticalPlacement) — no need to reserve ~3 lines.
      const stickyTop =
        typeof ROW_HEIGHT === 'number' && ROW_HEIGHT > 0 ? ROW_HEIGHT : h;
      const top =
        typeof scrollTopToRevealIndex === 'function'
          ? scrollTopToRevealIndex(
              headIdx,
              cur,
              h,
              vp,
              virtualRows.length,
              offs,
              { padTop: stickyTop + 2, padBottom: 8 }
            )
          : cur;
      applyProgrammaticDiffScroll(el, top, {
        storeTop: useModalStore.getState().scrollTop,
        setStoreTop: setScrollTop,
        minDomDelta: 0.5,
        // Key navigation owns the DOM; sync one store snapshot on idle.
        minStoreDelta: Number.POSITIVE_INFINITY,
      });
    } catch {
      /* ignore */
    }
  }

  /**
   * Pin the selection head near 15% of the Diff viewport (file / region hops).
   * Not used for ArrowUp/Down (those stay on scrollSelectionHeadDomOnly).
   */
  function scrollSelectionHeadToThird(sel: any) {
    const headIdx = Number(sel?.headRowIndex);
    if (!Number.isFinite(headIdx) || headIdx < 0) return;
    try {
      const el = listRef.current as HTMLElement | null;
      const vp =
        el && el.clientHeight > 0
          ? el.clientHeight
          : viewportHeightRef.current;
      const { avgH: h, rowOffsetList: offs } = getDiffScrollMetrics();
      const top =
        typeof scrollTopForIndex === 'function'
          ? scrollTopForIndex(headIdx, h, vp, virtualRows.length, offs, {
              align: 'frac',
              frac: DIFF_HOP_FROM_TOP,
            })
          : 0;
      applyProgrammaticDiffScroll(el, top, {
        storeTop: useModalStore.getState().scrollTop,
        setStoreTop: setScrollTop,
        minDomDelta: 0.5,
        minStoreDelta: Number.POSITIVE_INFINITY,
      });
    } catch {
      /* ignore */
    }
  }

  /** Expand a path if collapsed so selectable lines exist after cross-file hop. */
  function ensureFileExpandedForSelection(path: string) {
    const p = String(path || '').trim();
    if (!p) return;
    // Respect pref: do not force-open on selection hop unless auto-expand is on
    // (explicit jump/goto still uses expandFileForJump).
    if (!autoExpandOnFileNav) return;
    setCollapsedFiles((prev: any) => {
      const file = annotatedFiles.find(
        (f: any) => (f.filename || f.path) === p
      );
      if (
        !isPathCollapsed(
          p,
          prev,
          Boolean(file?.defaultCollapsed),
          false,
          viewedPaths
        )
      ) {
        return prev;
      }
      if (typeof expandPathInCollapsedSet === 'function') {
        return expandPathInCollapsedSet(
          prev,
          p,
          annotatedFiles,
          viewedPaths
        );
      }
      const n = materializeCollapsedPaths(prev, annotatedFiles, viewedPaths);
      n.delete(p);
      return n;
    });
  }

  /**
   * Sync tree active path when caret crosses files (do NOT call onSelectFile —
   * that clears selection and re-pins scroll to file start).
   */
  function syncActiveFileFromSelection(sel: any) {
    const path = String(sel?.filePath || '').trim();
    if (!path) return;
    const cur = readActiveFilePath();
    if (path === cur) return;
    setActiveFilePathForNav(path);
    ensureFileExpandedForSelection(path);
  }

  function flushSelectionKeyboardMove(delta: number, shift: boolean) {
    if (typeof moveLineSelection !== 'function') return;
    // Multi-reply continuum reverse: re-enter exited thread before line walk
    if (!shift && tryReenterExitedMultiReply(delta)) {
      scheduleSelectionActionsReveal();
      return;
    }
    // Continued in the same direction as exit → abandon reverse re-entry.
    // (Do not clear on opposite-direction failure here — tryReenter already
    // clears; and handoff may call flush after setting the latch.)
    const latch = lastExitedMultiReplyRef.current;
    if (latch) {
      const d = delta < 0 ? -1 : 1;
      if (d === latch.exitDelta) {
        lastExitedMultiReplyRef.current = null;
      }
    }
    const st = useModalStore.getState();
    const activePath = readActiveFilePath();
    const prevSel = st.lineSelection;
    // Prefer selection.filePath for seed context so lagging tree activeFile
    // cannot reseed to the previous file top under key-hold (jump-up).
    const pathHint = String(prevSel?.filePath || activePath || '').trim();
    const rowsLive = virtualRowsRef.current?.length
      ? virtualRowsRef.current
      : virtualRows;
    const nextSel =
      moveLineSelection(prevSel, rowsLive, delta, {
        shift,
        activeFilePath: pathHint,
      }) || prevSel;

    const nextPath = String(nextSel?.filePath || '').trim();
    const crossedFile =
      Boolean(nextPath) && nextPath !== String(prevSel?.filePath || '').trim();

    // No-op: skip React / scroll work under key-hold against an edge
    const unchanged =
      nextSel === prevSel ||
      (prevSel &&
        nextSel &&
        Number(nextSel.headRowIndex) === Number(prevSel.headRowIndex) &&
        Number(nextSel.anchorRowIndex) === Number(prevSel.anchorRowIndex) &&
        String(nextSel.filePath || '') === String(prevSel.filePath || '') &&
        String(nextSel.kind || '') === String(prevSel.kind || '') &&
        String(nextSel.commentId ?? '') === String(prevSel.commentId ?? '') &&
        Number(nextSel.headLine) === Number(prevSel.headLine));

    // Single-file mode hop at EOF/BOF (not multi-line extend).
    // Never clear selection when there is no adjacent file to hop to.
    if (
      unchanged &&
      !shift &&
      singleFileMode &&
      typeof resolveAdjacentFileNav === 'function'
    ) {
      const atEdge =
        typeof isSelectionAtFileEdge === 'function'
          ? isSelectionAtFileEdge(prevSel || nextSel, virtualRows, delta)
          : true;
      if (atEdge) {
        const d = delta < 0 ? -1 : 1;
        const adj = resolveAdjacentFileNav(
          displayFiles,
          pathHint || activePath,
          d
        );
        if (adj.path && adj.path !== (pathHint || activePath)) {
          pendingCrossFileSeedRef.current = {
            path: adj.path,
            edge: d > 0 ? 'first' : 'last',
          };
          setActiveFilePathForNav(adj.path);
          ensureFileExpandedForSelection(adj.path);
          // Clear only as we hop — keep caret painted when hop is a no-op.
          setLineSelection(null);
          scheduleSelectionActionsReveal();
          return;
        }
      }
    }

    if (unchanged) {
      // Still keep actions hidden while holding against edge
      scheduleSelectionActionsReveal();
      return;
    }

    // Resolve thread entry before the first store paint so reverse entry never
    // flashes the root comment before its directional reply.
    const isThreadNext =
      nextSel &&
      (nextSel.kind === 'thread' ||
        nextSel.subjectType === 'thread' ||
        nextSel.kind === 'inline-comment') &&
      nextSel.commentId != null;

    let seededThreadEntry: {
      rootId: string;
      unitId: string;
      commentIndex: number;
    } | null = null;
    if (isThreadNext && !shift) {
      const rootId = String(nextSel.commentId);
      try {
        const replies = repliesForRootCommentId(rootId);
        const units = listReviewThreadFocusUnits(rootId, replies);
        const seed =
          units.length >= 2 &&
          typeof seedReviewThreadFocusUnit === 'function'
            ? seedReviewThreadFocusUnit(units, delta)
            : null;
        if (seed?.id) {
          seededThreadEntry = {
            rootId,
            unitId: String(seed.id),
            commentIndex: Array.isArray(mappedComments)
              ? mappedComments.findIndex((c: any) => String(c?.id) === rootId)
              : -1,
          };
        }
      } catch {
        /* fall through to root-only thread entry */
      }
    }

    if (seededThreadEntry) {
      const { rootId, unitId, commentIndex: nextCommentIndex } =
        seededThreadEntry;
      // Keep thread entry atomic. setCommentIndex clears unit focus, so four
      // separate updates would visibly paint root before the directional reply.
      useModalStore.setState({
        lineSelection: nextSel,
        activeDiffCommentId: rootId,
        focusedThreadUnitId: unitId,
        ...(nextCommentIndex >= 0 ? { commentIndex: nextCommentIndex } : {}),
      });
      try {
        document.documentElement.setAttribute(
          'data-prp-focused-thread-unit',
          unitId
        );
      } catch {
        /* ignore */
      }
    } else {
      setLineSelection(nextSel);
    }
    // Sync the navigation path before the next repeat; leaf subscribers update
    // the tree/header chrome without re-rendering the composition root.
    if (nextPath && nextPath !== activePath) {
      setActiveFilePathForNav(nextPath);
      if (crossedFile) {
        ensureFileExpandedForSelection(nextPath);
      }
    }
    if (useModalStore.getState().selectionIslandLeaving) {
      setSelectionIslandLeaving(false);
    }

    if (isThreadNext) {
      const rootId = String(nextSel.commentId);
      if (!seededThreadEntry && Array.isArray(mappedComments)) {
        const tIdx = mappedComments.findIndex(
          (c: any) => String(c?.id) === rootId
        );
        if (tIdx >= 0 && tIdx !== useModalStore.getState().commentIndex) {
          setCommentIndex(tIdx);
        }
      }
      if (!shift) {
        try {
          const live = useModalStore.getState();
          if (seededThreadEntry) {
            scrollDiffThreadUnitIntoView(live.lineSelection || nextSel);
          } else {
            live.setActiveDiffCommentId(rootId);
            // Single-comment threads still expose the root unit DOM. Reveal it
            // directly so a visible comment is a no-op; index scroll is only
            // the not-yet-mounted fallback inside this helper.
            scrollFocusedThreadUnitIntoView(rootId, {
              attempts: 6,
              sel: live.lineSelection || nextSel,
            });
          }
        } catch {
          scrollSelectionHeadDomOnly(nextSel);
        }
      } else {
        useModalStore.getState().setActiveDiffCommentId(rootId);
        scrollSelectionHeadDomOnly(nextSel);
      }
    } else {
      clearDiffThreadFocusIfNeeded();
      try {
        scrollSelectionHeadDomOnly(nextSel);
      } catch {
        /* ignore */
      }
    }
    scheduleSelectionActionsReveal();
  }

  /**
   * Keyboard line move — rAF-coalesced under key-repeat so held arrows do not
   * thrash React with one update per OS keydown.
   * Opposite-direction keys discard residual stack (see coalesceSelectionMoveDelta)
   * so ↑ after a burst of ↓ is not net-positive.
   */
  function applySelectionKeyboardMove(delta: number, shift: boolean) {
    noteDiffNavActivity?.();
    if (b.selectionInteractedRef) b.selectionInteractedRef.current = true;
    // Shift-extend is a discrete caret change — flush immediately so
    // e2e / slow key-repeat cannot lose the range inside rAF coalesce.
    if (shift) {
      if (pendingSelectionMoveRef) {
        pendingSelectionMoveRef.current = { delta, shift: true };
      }
      try {
        flushSelectionKeyboardMove(delta, true);
      } finally {
        if (pendingSelectionMoveRef) pendingSelectionMoveRef.current = null;
      }
      return;
    }
    const pending = pendingSelectionMoveRef.current;
    const next =
      typeof coalesceSelectionMoveDelta === 'function'
        ? coalesceSelectionMoveDelta(pending, delta, Boolean(shift))
        : pending && pending.shift === Boolean(shift)
          ? // Fallback without pure helper: still cancel opposite residual
            pending.delta !== 0 &&
            delta !== 0 &&
            Math.sign(pending.delta) !== Math.sign(delta)
            ? { delta, shift: Boolean(shift) }
            : { delta: pending.delta + delta, shift: Boolean(shift) }
          : { delta, shift: Boolean(shift) };
    pendingSelectionMoveRef.current = next;
    if (selectionMoveRafRef.current) return;
    selectionMoveRafRef.current = scheduleNavigationFrame(() => {
      selectionMoveRafRef.current = null;
      const p = pendingSelectionMoveRef.current;
      pendingSelectionMoveRef.current = null;
      if (!p || !p.delta) return;
      // Opt-in: window.__PRP_DIFF_NAV_PERF__.enable() or localStorage prp:diff-nav-perf=1
      const perfStart = isDiffNavPerfEnabled()
        ? beginDiffNavPerfSample()
        : null;
      try {
        flushSelectionKeyboardMove(p.delta, p.shift);
      } finally {
        if (perfStart) {
          endDiffNavPerfSample(perfStart, {
            presentation: isEmbed ? 'embed' : 'modal',
            operation: 'selection',
            delta: p.delta,
          });
        }
      }
    });
  }


  return {
    applySelectionKeyboardMove, clearLineSelectionForNav, clearSelectionActionsTimer, ensureFileExpandedForSelection, flushSelectionKeyboardMove, scheduleSelectionActionsReveal, scrollSelectionHeadDomOnly, scrollSelectionHeadToThird, setSelectionHoverReveal, setSelectionNavBusy, syncActiveFileFromSelection, syncSelectionActionReveal
  };
}
