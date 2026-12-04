import React, { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import {
  clampTipCoords,
  resolveTipPlacement,
  viewportBounds,
  type TipPlacement,
} from './TipPopover';
import { KeyGlyphs } from './KeyGlyphs';
import { useModalStore } from '../../store/modal-store';
import {
  SELECTION_NAV_BUSY_ATTR,
  OPT_HINTS_SUPPRESSED_ATTR,
} from '../../lib/line-selection';
import {
  FULLSCREEN_VIEWER_OPEN_ATTR,
  isFullscreenViewerOpen,
} from '../../lib/escape-layer';

/**
 * Option-hold shortcut badge above a control.
 * Uses the same placement + flip + viewport clamp helpers as TipPopover so
 * overflow:hidden parents never clip and off-screen edges flip to the opposite side.
 * Place inside an element with class `prp-opt-hint-host`.
 *
 * `show` optional override (tests). Default: store `optHintsActive` so parents
 * need not re-render on Opt press — only this leaf subscribes.
 */
/**
 * True when Option is held via store **or** DOM latch
 * (`documentElement[data-prp-opt-held]`) — page-world e2e can set the attribute
 * without crossing isolated-world keyboard events.
 */
function readDomOptHeld(): boolean {
  try {
    if (typeof document === 'undefined') return false;
    const root = document.documentElement;
    return (
      root?.hasAttribute?.('data-prp-opt-held') ||
      root?.classList?.contains?.('prp-opt-held') ||
      document.body?.classList?.contains?.('prp-opt-held') ||
      Boolean(document.querySelector?.('.prp-opt-hints-on'))
    );
  } catch {
    return false;
  }
}

function readOptHintsSuppressed(): boolean {
  try {
    if (typeof document === 'undefined') return false;
    return Boolean(
      document.documentElement?.hasAttribute?.(OPT_HINTS_SUPPRESSED_ATTR)
    );
  } catch {
    return false;
  }
}

/** Fullscreen mermaid / image / markdown viewer owns the stage — no badges. */
function readViewerOpen(): boolean {
  try {
    return isFullscreenViewerOpen();
  } catch {
    return false;
  }
}

/** Selection or Diff navigation settle window — hide all ShortcutHints. */
function readSelectionNavBusy(): boolean {
  try {
    if (typeof document === 'undefined') return false;
    // Decision: Diff key-hold must suppress DOM-latched Option hints too.
    // Otherwise each active file header remounts and measures body portals.
    return Boolean(
      document.documentElement?.hasAttribute?.(SELECTION_NAV_BUSY_ATTR) ||
        document.documentElement?.hasAttribute?.('data-prp-diff-nav-active')
    );
  } catch {
    return false;
  }
}

type DomHintState = {
  held: boolean;
  busy: boolean;
  suppressed: boolean;
  viewerOpen: boolean;
};

const DOM_HINT_INITIAL: DomHintState = {
  held: false,
  busy: false,
  suppressed: false,
  viewerOpen: false,
};

/**
 * One shared DOM watcher for every mounted ShortcutHint (there are dozens):
 * a single MutationObserver + 80ms interval instead of one pair per instance.
 * Runs only while at least one hint is mounted.
 */
let domHintState: DomHintState = DOM_HINT_INITIAL;
const domHintListeners = new Set<() => void>();
let stopDomHintWatch: (() => void) | null = null;

/** Re-read the DOM; returns true when the cached snapshot changed. */
function refreshDomHintState(): boolean {
  const next: DomHintState = {
    held: readDomOptHeld(),
    busy: readSelectionNavBusy(),
    suppressed: readOptHintsSuppressed(),
    viewerOpen: readViewerOpen(),
  };
  const prev = domHintState;
  if (
    prev.held === next.held &&
    prev.busy === next.busy &&
    prev.suppressed === next.suppressed &&
    prev.viewerOpen === next.viewerOpen
  ) {
    return false;
  }
  domHintState = next;
  return true;
}

function syncDomHintState() {
  if (!refreshDomHintState()) return;
  for (const l of Array.from(domHintListeners)) l();
}

// Observe DOM latch + navigation busy markers. Page-world e2e sets the Opt
// attribute; selection and Diff navigation stamp their own busy attributes.
// MutationObserver + cheap interval; not per-frame rAF.
function startDomHintWatch(): () => void {
  let mo: MutationObserver | null = null;
  try {
    mo = new MutationObserver(syncDomHintState);
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [
        'data-prp-opt-held',
        'data-prp-diff-nav-active',
        FULLSCREEN_VIEWER_OPEN_ATTR,
        'class',
        SELECTION_NAV_BUSY_ATTR,
        OPT_HINTS_SUPPRESSED_ATTR,
      ],
    });
    if (document.body) {
      mo.observe(document.body, {
        attributes: true,
        attributeFilter: ['class'],
      });
    }
  } catch {
    /* ignore */
  }
  // No window (DOM-less renderers in unit tests): nothing to poll.
  if (typeof window === 'undefined') return () => mo?.disconnect();
  const iv = window.setInterval(syncDomHintState, 80);
  return () => {
    mo?.disconnect();
    window.clearInterval(iv);
  };
}

function subscribeDomHintState(listener: () => void) {
  domHintListeners.add(listener);
  if (!stopDomHintWatch) stopDomHintWatch = startDomHintWatch();
  syncDomHintState();
  return () => {
    domHintListeners.delete(listener);
    if (!domHintListeners.size && stopDomHintWatch) {
      stopDomHintWatch();
      stopDomHintWatch = null;
    }
  };
}

function getDomHintState(): DomHintState {
  // No watcher yet (first render): read the DOM now so mount sees live state.
  if (!stopDomHintWatch) refreshDomHintState();
  return domHintState;
}

function getServerDomHintState(): DomHintState {
  return DOM_HINT_INITIAL;
}

export function ShortcutHint({
  show: showProp,
  label,
  className = '',
  preferredPlacement = 'top',
}: {
  show?: boolean;
  label?: string | null;
  className?: string;
  preferredPlacement?: TipPlacement;
}) {
  const storeShow = useModalStore((s) => s.optHintsActive);
  const {
    held: domHeld,
    busy: navBusy,
    suppressed,
    viewerOpen,
  } = useSyncExternalStore(
    subscribeDomHintState,
    getDomHintState,
    getServerDomHintState
  );
  const show =
    showProp !== undefined
      ? Boolean(showProp) && !navBusy
      : Boolean(storeShow || (domHeld && !suppressed)) && !navBusy && !viewerOpen;
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const tipRef = useRef<HTMLSpanElement | null>(null);
  const [placement, setPlacement] = useState<TipPlacement>(preferredPlacement);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(
    null
  );
  const text = String(label || '').trim();

  useLayoutEffect(() => {
    if (!show || !text) {
      setCoords(null);
      return undefined;
    }
    const anchor = anchorRef.current;
    const host = (anchor?.closest('.prp-opt-hint-host') ||
      anchor?.parentElement) as HTMLElement | null;
    if (!host) {
      setCoords(null);
      return undefined;
    }

    /**
     * Measure against a box with real size. Zero-size hosts (absolute
     * width/height:0 tip slots) climb to a sized ancestor.
     */
    const measureHost = (): HTMLElement | null => {
      let el: HTMLElement | null = host;
      for (let i = 0; i < 4 && el; i++) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return el;
        el = el.parentElement;
      }
      return host;
    };

    /**
     * Hosts in keep-alive inactive panels still layout — never portal over them.
     * Do **not** reject opacity:0: selection floatbar uses prp-island-in
     * (opacity 0→1, fill both). Opt-hold opens dock + hints together; if we
     * wait for opacity>0, coords stay null and hints never paint (hover→then
     * Opt works because the dock animation already finished).
     */
    const hostIsLive = (box: HTMLElement) => {
      const panel = box.closest?.('.prp-body-panel') as HTMLElement | null;
      if (panel && !panel.classList.contains('prp-body-panel--active')) {
        return false;
      }
      if (typeof box.checkVisibility === 'function') {
        try {
          // checkOpacity:false — enter animations start at opacity 0
          if (
            !box.checkVisibility({
              checkOpacity: false,
              checkVisibilityCSS: true,
            } as any)
          ) {
            return false;
          }
        } catch {
          /* older engines */
        }
      }
      const cs = getComputedStyle(box);
      if (cs.visibility === 'hidden' || cs.display === 'none') {
        return false;
      }
      const r = box.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };

    const update = () => {
      const box = measureHost();
      if (!box || !hostIsLive(box)) {
        setCoords(null);
        return;
      }
      const tip = tipRef.current;
      const tipBox = tip
        ? {
            offsetHeight: tip.offsetHeight,
            offsetWidth: tip.offsetWidth,
            getBoundingClientRect: () => tip.getBoundingClientRect(),
          }
        : { offsetHeight: 20, offsetWidth: 48 };

      const next = resolveTipPlacement(box, tipBox, preferredPlacement);
      setPlacement((prev) => (prev === next ? prev : next));

      const hostRect = box.getBoundingClientRect();
      const tipW = Math.max(
        Number(tipBox.offsetWidth) || 0,
        tipBox.getBoundingClientRect?.()?.width || 0,
        40
      );
      const tipH = Math.max(
        Number(tipBox.offsetHeight) || 0,
        tipBox.getBoundingClientRect?.()?.height || 0,
        18
      );
      const gap = 8;
      const cx = hostRect.left + hostRect.width / 2;
      const cy = hostRect.top + hostRect.height / 2;
      let top = 0;
      let left = 0;
      if (next === 'top') {
        top = hostRect.top - gap;
        left = cx;
      } else if (next === 'bottom') {
        top = hostRect.bottom + gap;
        left = cx;
      } else if (next === 'left') {
        top = cy;
        left = hostRect.left - gap;
      } else {
        top = cy;
        left = hostRect.right + gap;
      }
      const c = clampTipCoords(next, { top, left }, tipW, tipH, viewportBounds());
      // Same coords → keep state identity (rAF loop re-measures ~24 frames).
      setCoords((prev) =>
        prev && prev.top === c.top && prev.left === c.left ? prev : c
      );
    };

    update();
    // Portal tip size + floatbar enter animation (~180ms) — keep remeasuring
    // so Opt-hold + dock mount land badges on the first frame that has geometry.
    let raf = 0;
    let frames = 0;
    const maxFrames = 24; // ~400ms @ 60fps covers island-in
    const tick = () => {
      frames += 1;
      update();
      if (frames < maxFrames) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(update);
      ro.observe(host);
    }
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [show, text, preferredPlacement]);

  return (
    <>
      <span
        ref={anchorRef}
        className="prp-opt-btn-hint-anchor"
        aria-hidden="true"
      />
      {show && text && coords && typeof document !== 'undefined'
        ? createPortal(
            <kbd
              ref={tipRef}
              className={`prp-portal prp-opt-btn-hint prp-opt-btn-hint--fixed prp-opt-btn-hint--${placement} ${className}`.trim()}
              style={{ top: coords.top, left: coords.left }}
              data-placement={placement}
              aria-hidden="true"
            >
              <KeyGlyphs text={text} />
            </kbd>,
            document.body
          )
        : null}
    </>
  );
}
