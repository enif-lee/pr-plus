import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  filterSelectOptions,
  labelColorCss,
  layoutSselectPopover,
  layoutSselectBesideRail,
  pickFilteredOptionByIndex,
  queryMatchesOption,
  resolveOptDigitPickIndex,
} from '@lib/searchable-select';
import { Avatar } from './Avatar';
import { IconCheck } from './icons';
import { ShortcutHint } from './ShortcutHint';
import { useT } from '@lib/locale-context';
import { githubCommandPaletteOwnsKey } from '@lib/shortcut-policy-keys';
import './SearchableSelect.css';

/**
 * Anchored popover searchable select.
 * - Single: click option → onPick (no Cancel/Apply footer by default)
 * - Multi: toggle options, free-text Enter adds to selection, Apply → onConfirm(ids)
 * - allowCreate: when free-text does not match any option, show Create… row
 *
 * Renders via document.body portal so z-index beats Conversation ShortcutHint
 * portals (tip layer lives on body at --prp-z-tip; panel uses --prp-z-portal).
 */
export function SearchableSelect({
  open,
  title,
  options = [],
  query,
  onQuery,
  onPick,
  onClose,
  placeholder = 'Type to filter…',
  emptyLabel = 'No matches',
  allowFreeText = true,
  /** Single-select: submit the typed ID literally, not the first partial match. */
  literalInput = false,
  /**
   * When true and the typed name does not match any option, show a Create… row.
   * Click / Enter (with no filtered hits) calls onCreate(name) when provided,
   * otherwise falls back to onPick({ id, label, create: true }).
   */
  allowCreate = false,
  onCreate = null,
  createLabel = null,
  createBusy = false,
  anchorRef,
  anchorKey = null,
  /**
   * Used when the anchor is not on screen (collapsed sidebar): the panel opens
   * beside this element (e.g. the matching sidebar rail section).
   */
  fallbackAnchor = null,
  /**
   * Preferred open direction.
   * - bottom (default): open below the anchor; flip above only when space is insufficient
   * - top: open above; flip below only when space is insufficient
   */
  placement = 'bottom',
  multi = false,
  /** Initial selected ids when multi opens */
  initialSelectedIds = null,
  onConfirm = null,
  confirmLabel = 'Apply',
  /**
   * Footer (Cancel / Apply). Default: multi only.
   * Assignee/reviewer single-select uses click · ⌥1–3 · Enter · Esc — no buttons.
   */
  showFooter = null,
  /**
   * Optional multi-toggle resolver (e.g. commit range fill).
   * When set, called as (prevSelectedIds, clickedId) → nextSelectedIds
   * instead of plain add/remove.
   */
  resolveMultiToggle = null,
  /**
   * Panel width bounds (px). Defaults keep other pickers compact;
   * commit picker passes a wider min/max so messages fit.
   */
  minWidth = 220,
  maxWidth = 320,
}: any) {
  const t = useT();
  const footerVisible =
    showFooter == null ? Boolean(multi) : Boolean(showFooter);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const fallbackAnchorRef = useRef(fallbackAnchor);
  fallbackAnchorRef.current = fallbackAnchor;
  const inputRef = useRef<HTMLInputElement | null>(null);
  const returnFocusRef = useRef<{ target: HTMLElement; composer: HTMLElement | null } | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const placed = Boolean(pos);
  const [selected, setSelected] = useState<string[]>([]);

  // Keep the portal host in the layout/focus dependencies: moving the portal
  // remounts the input even if the picker is already open and placed.
  const portalRoot = !open || typeof document === 'undefined'
    ? null
    : document.querySelector('.prp-overlay') || document.body;

  // Reset multi selection when opening
  useEffect(() => {
    if (!open) return;
    if (!multi) {
      setSelected([]);
      return;
    }
    const init = Array.isArray(initialSelectedIds)
      ? initialSelectedIds.map((x) => String(x))
      : [];
    setSelected(init);
  }, [open, multi, initialSelectedIds]);

  useLayoutEffect(() => {
    if (!open) {
      returnFocusRef.current = null;
      return;
    }
    const active = document.activeElement as HTMLElement | null;
    if (active && !panelRef.current?.contains(active)) {
      returnFocusRef.current = {
        target: active,
        composer: active.matches('[data-prp-composer-input]')
          ? active.closest('[data-prp-composer]')
          : null,
      };
    }
  }, [open, anchorKey]);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return undefined;
    }
    if (!portalRoot) return undefined;
    function measure() {
      const r = (anchorRef?.current as HTMLElement | null)?.getBoundingClientRect();
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      const panelHeight = panelRef.current?.offsetHeight || 0;
      const width = Math.min(minWidth, Math.max(0, viewport.width - 16));
      // Keyboard/palette actions can open a picker without a visible trigger:
      // beside the fallback (sidebar rail) when shown, else centered.
      const fb =
        r && (r.width || r.height)
          ? null
          : (fallbackAnchorRef.current?.() as HTMLElement | null) || null;
      const fr = fb?.getBoundingClientRect();
      const next = r && (r.width || r.height)
        ? layoutSselectPopover({ anchor: r, viewport, panelHeight, minWidth, maxWidth, placement })
        : fr && (fr.width || fr.height)
          ? layoutSselectBesideRail({ rail: fr, viewport, panelHeight, width })
          : {
              top: Math.max(8, (viewport.height - panelHeight) / 2),
              left: (viewport.width - width) / 2,
              width,
            };
      setPos((prev) => {
        if (
          prev &&
          prev.top === next.top &&
          prev.left === next.left &&
          prev.width === next.width
        ) {
          return prev;
        }
        return next;
      });
    }

    measure();
    const panel = panelRef.current;
    const ro =
      typeof ResizeObserver !== 'undefined' && panel
        ? new ResizeObserver(() => measure())
        : null;
    if (ro && panel) ro.observe(panel);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open, portalRoot, anchorRef, anchorKey, placement, minWidth, maxWidth]);

  useLayoutEffect(() => {
    // The initial render is visibility:hidden until measured; autofocus on
    // mount cannot focus it. Focus once it can receive keyboard input.
    if (open && placed) {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [open, placed, portalRoot, anchorKey]);

  const filteredLive = useMemo(() => {
    if (!open) return [];
    return typeof filterSelectOptions === 'function'
      ? filterSelectOptions(options, query)
      : (options || []).slice(0, 50);
  }, [open, options, query]);

  // Keep latest filtered + callbacks for window capture handlers (no stale closure).
  const filteredRef = useRef(filteredLive);
  filteredRef.current = filteredLive;
  const multiRef = useRef(multi);
  multiRef.current = multi;
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;
  const onConfirmRef = useRef(onConfirm);
  onConfirmRef.current = onConfirm;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const free = String(query || '').trim();
  const literalOption = literalInput && !multi && allowFreeText && free
    ? { id: free, label: free }
    : null;
  const literalOptionRef = useRef(literalOption);
  literalOptionRef.current = literalOption;

  // Latch body attr so CSS can hide Conversation Opt tips even if :has is flaky.
  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;
    try {
      document.body.setAttribute('data-prp-sselect-open', '1');
      document.documentElement.setAttribute('data-prp-sselect-open', '1');
    } catch {
      /* ignore */
    }
    return () => {
      try {
        document.body.removeAttribute('data-prp-sselect-open');
        document.documentElement.removeAttribute('data-prp-sselect-open');
      } catch {
        /* ignore */
      }
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return undefined;
    const claim = (e: KeyboardEvent) => {
      try {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
      } catch {
        /* ignore */
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.getModifierState('AltGraph') || githubCommandPaletteOwnsKey(e)) return;
      if (e.key === 'Escape') {
        // Claim before App shell close (window capture).
        claim(e);
        const invoker = returnFocusRef.current;
        onClose?.();
        if (invoker?.target.isConnected) {
          invoker.target.focus({ preventScroll: true });
        } else if (invoker?.composer?.isConnected) {
          // An empty composer collapses after blur and removes its textarea.
          invoker.composer.dispatchEvent(new CustomEvent('prp-composer-focus-input', {
            bubbles: true,
            cancelable: true,
          }));
        }
        return;
      }
      // ⌘/Ctrl+Enter confirms: multi → Apply selection; single → pick first/create.
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.altKey) {
        claim(e);
        if (multiRef.current) {
          const ids = selectedRef.current.slice();
          if (typeof onConfirmRef.current === 'function') {
            onConfirmRef.current(ids);
          } else if (ids.length === 1) {
            onPickRef.current?.({ id: ids[0], label: ids[0] });
          }
        } else if (literalOptionRef.current) {
          onPickRef.current?.(literalOptionRef.current);
        } else {
          try {
            const btn = panelRef.current?.querySelector?.(
              '[data-prp-sselect-confirm="1"]'
            ) as HTMLButtonElement | null;
            if (btn) btn.click();
            else {
              const hit = filteredRef.current?.[0];
              if (hit) onPickRef.current?.(hit);
            }
          } catch {
            const hit = filteredRef.current?.[0];
            if (hit) onPickRef.current?.(hit);
          }
        }
        return;
      }
      // Single-select: ⌥1 / ⌥2 / ⌥3 → first three filtered hits.
      if (!multiRef.current) {
        const idx = resolveOptDigitPickIndex(e);
        if (idx != null) {
          const hit = pickFilteredOptionByIndex(filteredRef.current, idx);
          if (hit) {
            claim(e);
            onPickRef.current?.(hit);
          }
        }
      }
    };
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (panelRef.current?.contains(t)) return;
      if (anchorRef?.current?.contains?.(t)) return;
      onClose?.();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousedown', onDown, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousedown', onDown, true);
    };
  }, [open, onClose, anchorRef]);

  const selectedSet = useMemo(
    () => new Set(selected.map((s) => s.toLowerCase())),
    [selected]
  );

  if (!open) return null;

  const filtered = filteredLive;
  const showLiteral = literalOption && !filtered.some((o: any) => o.id === free);
  const exactMatch =
    typeof queryMatchesOption === 'function'
      ? queryMatchesOption(options, free)
      : false;
  const showCreate =
    Boolean(allowCreate) && Boolean(free) && !exactMatch && !createBusy;
  const createText =
    typeof createLabel === 'function'
      ? createLabel(free)
      : createLabel
        ? String(createLabel).replace(/\{name\}/g, free)
        : `Create “${free}”`;

  function runCreate() {
    if (!showCreate || !free || createBusy) return;
    const name = free;
    if (typeof onCreate === 'function') {
      const result = onCreate(name);
      Promise.resolve(result)
        .then((created: any) => {
          const id =
            typeof created === 'string'
              ? created
              : created?.name || created?.id || name;
          if (multi) {
            toggleId(String(id || name));
            onQuery?.('');
          }
        })
        .catch(() => {
          /* parent surfaces error via action toast */
        });
      return;
    }
    if (multi) {
      toggleId(name);
      onQuery?.('');
      return;
    }
    onPick?.({ id: name, label: name, create: true, meta: { create: true } });
  }

  function toggleId(id: string) {
    const raw = String(id || '').trim();
    if (!raw) return;
    setSelected((prev) => {
      if (typeof resolveMultiToggle === 'function') {
        try {
          const next = resolveMultiToggle(prev, raw);
          return Array.isArray(next)
            ? next.map((x) => String(x || '').trim()).filter(Boolean)
            : prev;
        } catch {
          /* fall through to default toggle */
        }
      }
      const key = raw.toLowerCase();
      const has = prev.some((x) => x.toLowerCase() === key);
      if (has) return prev.filter((x) => x.toLowerCase() !== key);
      return [...prev, raw];
    });
  }

  function pickEnter() {
    if (multi) {
      if (filtered[0]) {
        toggleId(String(filtered[0].id || filtered[0].label || ''));
        onQuery?.('');
        return;
      }
      if (showCreate) {
        runCreate();
        return;
      }
      if (allowFreeText && free) {
        toggleId(free);
        onQuery?.('');
      }
      return;
    }
    if (literalOption) {
      onPick?.(literalOption);
      return;
    }
    if (filtered[0]) {
      onPick?.(filtered[0]);
      return;
    }
    if (showCreate) {
      runCreate();
      return;
    }
    if (allowFreeText && free) {
      onPick?.({ id: free, label: free });
    }
  }

  function confirmMulti() {
    const ids = selected.slice();
    if (typeof onConfirm === 'function') onConfirm(ids);
    else if (ids.length === 1) onPick?.({ id: ids[0], label: ids[0] });
  }

  // Portal layer above Conversation ShortcutHint (--prp-z-dialog 100100).
  const panelZ = 'var(--prp-z-portal, 120000)';
  const style: React.CSSProperties = placed
    ? {
        position: 'fixed',
        top: pos!.top,
        left: pos!.left,
        width: pos!.width,
        minWidth: pos!.width,
        maxWidth: pos!.width,
        zIndex: panelZ,
        visibility: 'visible',
      }
    : {
        position: 'fixed',
        top: 0,
        left: 0,
        zIndex: panelZ,
        visibility: 'hidden',
        pointerEvents: 'none',
      };

  const panel = (
    <div
      ref={panelRef}
      className={`prp-sselect-panel prp-sselect-panel--popover${multi ? ' prp-sselect-panel--multi' : ''}`}
      role="dialog"
      aria-label={title || 'Select'}
      aria-multiselectable={multi || undefined}
      data-prp-nested-layer="1"
      data-prp-sselect="1"
      data-prp-sselect-placed={placed ? '1' : '0'}
      style={style}
    >
      {title ? <div className="prp-sselect-title">{title}</div> : null}
      {/* Search first so commit/file pickers open with filter ready */}
      <input
        ref={inputRef}
        className="prp-sselect-input"
        placeholder={placeholder}
        value={query || ''}
        onChange={(e) => onQuery?.(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.nativeEvent.getModifierState('AltGraph') || githubCommandPaletteOwnsKey(e.nativeEvent)) return;
          if (multi && e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.altKey) {
            e.preventDefault();
            e.stopPropagation();
            confirmMulti();
            return;
          }
          if (!multi) {
            const idx = resolveOptDigitPickIndex(e.nativeEvent || e);
            if (idx != null) {
              const hit = pickFilteredOptionByIndex(filtered, idx);
              if (hit) {
                e.preventDefault();
                e.stopPropagation();
                onPick?.(hit);
                return;
              }
            }
          }
          if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) {
            e.preventDefault();
            if (multi && !filtered[0] && !free && selected.length) {
              confirmMulti();
              return;
            }
            pickEnter();
          }
        }}
      />
      <ul className="prp-sselect-list">
        {showLiteral ? (
          <li>
            <button
              type="button"
              className="prp-sselect-item"
              onClick={() => onPick?.(literalOption)}
            >
              <span className="prp-sselect-item__text">
                <span className="prp-sselect-item__label">{t('header_use_typed_base')}</span>
                <span className="prp-sselect-item__secondary">{free}</span>
              </span>
            </button>
          </li>
        ) : null}
        {filtered.length === 0 && !showCreate && !showLiteral ? (
          <li className="prp-sselect-empty prp-muted">
            {allowFreeText && free
              ? multi
                ? `Press Enter to add “${free}”`
                : `Press Enter to use “${free}”`
              : emptyLabel}
          </li>
        ) : (
          filtered.map((o: any, rowIndex: number) => {
            const meta = o.meta || {};
            const kind = String(meta.kind || '');
            const id = String(o.id || o.label || '');
            const isOn = selectedSet.has(id.toLowerCase());
            const secondary = String(
              o.secondary || meta.secondary || ''
            ).trim();
            const colorCss =
              typeof labelColorCss === 'function'
                ? labelColorCss(meta.color, meta.name || id)
                : meta.color
                  ? `#${String(meta.color).replace(/^#/, '')}`
                  : '';
            const showLabelSwatch =
              kind === 'label' ||
              (kind !== 'user' &&
                kind !== 'milestone' &&
                Boolean(colorCss || meta.color));
            const showAvatar =
              kind === 'user' ||
              (!showLabelSwatch &&
                kind !== 'milestone' &&
                (Boolean(meta.login) || Boolean(meta.avatarUrl)));
            const showOptDigit = !multi && rowIndex < 3;
            return (
              <li key={id}>
                <button
                  type="button"
                  className={`prp-sselect-item${isOn ? ' prp-sselect-item--selected' : ''}${
                    secondary ? ' prp-sselect-item--has-secondary' : ''
                  }${showOptDigit ? ' prp-opt-hint-host' : ''}`}
                  aria-selected={multi ? isOn : undefined}
                  data-prp-sselect-opt-index={
                    showOptDigit ? String(rowIndex + 1) : undefined
                  }
                  onClick={() => {
                    if (multi) toggleId(id);
                    else onPick?.(o);
                  }}
                >
                  {showOptDigit ? (
                    <ShortcutHint
                      label={`⌥${rowIndex + 1}`}
                      preferredPlacement="left"
                      className="prp-opt-btn-hint--sselect"
                    />
                  ) : null}
                  {multi ? (
                    <span
                      className={`prp-sselect-check${isOn ? ' prp-sselect-check--on' : ''}`}
                      aria-hidden="true"
                    >
                      {isOn ? <IconCheck size={12} /> : null}
                    </span>
                  ) : null}
                  {showLabelSwatch ? (
                    <span
                      className="prp-sselect-item__swatch"
                      style={{
                        backgroundColor: colorCss || 'var(--prp-bg-muted)',
                      }}
                      aria-hidden="true"
                      title={colorCss || 'label'}
                    />
                  ) : showAvatar ? (
                    <Avatar
                      login={meta.login || o.id || o.label}
                      avatarUrl={meta.avatarUrl || meta.avatar_url || ''}
                      size="sm"
                      className="prp-sselect-item__avatar"
                    />
                  ) : null}
                  <span className="prp-sselect-item__text">
                    <span className="prp-sselect-item__label">{o.label}</span>
                    {secondary ? (
                      <span className="prp-sselect-item__secondary">
                        {secondary}
                      </span>
                    ) : null}
                  </span>
                  {meta.status ? (
                    <span className="prp-sselect-item__meta">{String(meta.status)}</span>
                  ) : meta.state && kind === 'milestone' ? (
                    <span className="prp-sselect-item__meta">{String(meta.state)}</span>
                  ) : null}
                </button>
              </li>
            );
          })
        )}
        {showCreate ? (
          <li key="__create__">
            <button
              type="button"
              className="prp-sselect-item prp-sselect-item--create"
              disabled={createBusy}
              onClick={() => runCreate()}
            >
              <span className="prp-sselect-item__label">{createText}</span>
              <span className="prp-sselect-item__meta">new</span>
            </button>
          </li>
        ) : null}
      </ul>
      {/* Multi (labels / commit range): Cancel + Apply with Opt chords.
          Single people/milestone: no footer — click · ⌥1–3 · Enter · Esc. */}
      {footerVisible ? (
        <div className="prp-sselect-footer" data-prp-sselect-footer="1">
          <span className="prp-opt-hint-host prp-sselect-footer__btn-host">
            <ShortcutHint
              label="Esc"
              preferredPlacement="top"
              className="prp-opt-btn-hint--sselect"
            />
            <button
              type="button"
              className="prp-btn prp-btn--size-sm"
              data-prp-sselect-cancel="1"
              onClick={onClose}
            >
              Cancel
            </button>
          </span>
          <span className="prp-opt-hint-host prp-sselect-footer__btn-host">
            <ShortcutHint
              label="⌘↵"
              preferredPlacement="top"
              className="prp-opt-btn-hint--sselect"
            />
            <button
              type="button"
              className="prp-btn prp-btn--primary prp-btn--size-sm"
              data-prp-sselect-confirm="1"
              onClick={() => {
                if (multi) confirmMulti();
                else pickEnter();
              }}
            >
              {confirmLabel}
              {multi && selected.length ? ` (${selected.length})` : ''}
            </button>
          </span>
        </div>
      ) : null}
    </div>
  );

  // Prefer .prp-overlay so --prp-bg / theme tokens inherit (body alone has none →
  // transparent panel). Fall back to body with a token-bearing shell.
  // Outer Opt tips stay on body at tip-z; data-prp-sselect-open hides them.
  if (!portalRoot) return null;
  const onBody = portalRoot === document.body;

  if (!pos && !anchorRef) {
    return createPortal(
      <div
        className={`prp-portal prp-sselect-layer${onBody ? ' prp-sselect-portal' : ''}`}
        role="presentation"
        data-prp-sselect-root="1"
      >
        <div className="prp-sselect-backdrop" onClick={onClose} />
        {panel}
      </div>,
      portalRoot
    );
  }

  return createPortal(
    <div
      className={onBody ? 'prp-portal prp-sselect-portal' : 'prp-portal'}
      data-prp-sselect-root="1"
    >
      <div
        className="prp-sselect-backdrop prp-sselect-backdrop--soft"
        onClick={onClose}
      />
      {panel}
    </div>,
    portalRoot
  );
}

export default SearchableSelect;
