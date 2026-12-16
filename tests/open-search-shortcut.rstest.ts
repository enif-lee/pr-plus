/**
 * ⌘F / Ctrl+F → openSearch even while an input is focused (incl. our finder
 * after navigate). Must claim the chord so browser find does not open.
 * Pressing ⌘F / Ctrl+F again while focused in the search input closes the finder.
 */
import React, { act } from 'react';
import { describe, expect, test } from '@rstest/core';
import { JSDOM } from 'jsdom';
import {
  isEditableKeyboardTarget,
  normalizeShortcutKey,
  resolveModalShortcutAction,
  shortcutKeyFromEvent,
} from '../src/modal/lib/shortcut-policy';
import { SearchBar } from '../src/modal/views/chrome/SearchBar';
import { usePrModalHotkeys } from '../src/modal/hooks/usePrModalHotkeys';
import { useModalStore } from '../src/modal/store/modal-store';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('openSearch (mod+f) claims over editable targets', () => {
  test('⌘F → openSearch when not typing', () => {
    expect(
      resolveModalShortcutAction({
        mod: true,
        alt: false,
        shift: false,
        key: 'f',
        code: 'KeyF',
        editableTarget: false,
        layoutMode: 'diff',
      })
    ).toBe('openSearch');
  });

  test('⌘F → openSearch while editable (search input / composer)', () => {
    expect(
      resolveModalShortcutAction({
        mod: true,
        alt: false,
        shift: false,
        key: 'f',
        code: 'KeyF',
        editableTarget: true,
        searchOpen: true,
        layoutMode: 'diff',
      })
    ).toBe('openSearch');
  });

  test('Ctrl+F same as mod on Windows path', () => {
    expect(
      resolveModalShortcutAction({
        mod: true,
        ctrl: true,
        alt: false,
        shift: false,
        key: 'f',
        code: 'KeyF',
        editableTarget: true,
        layoutMode: 'centered',
      })
    ).toBe('openSearch');
    expect(
      resolveModalShortcutAction({
        mod: true,
        meta: false,
        ctrl: true,
        alt: false,
        shift: false,
        key: 'f',
        code: 'KeyF',
        editableTarget: true,
        layoutMode: 'centered',
      })
    ).toBe('openSearch');
  });

  test('⌘F with explicit meta: true, ctrl: false → openSearch', () => {
    expect(
      resolveModalShortcutAction({
        mod: true,
        meta: true,
        ctrl: false,
        alt: false,
        shift: false,
        key: 'f',
        code: 'KeyF',
        editableTarget: false,
        layoutMode: 'diff',
      })
    ).toBe('openSearch');
  });

  test('⌃⌘F (macOS fullscreen toggle) is not claimed as openSearch', () => {
    expect(
      resolveModalShortcutAction({
        mod: true,
        meta: true,
        ctrl: true,
        alt: false,
        shift: false,
        key: 'f',
        code: 'KeyF',
        editableTarget: false,
        layoutMode: 'diff',
      })
    ).toBeNull();
    expect(
      resolveModalShortcutAction({
        mod: true,
        meta: true,
        ctrl: true,
        alt: false,
        shift: false,
        key: 'f',
        code: 'KeyF',
        editableTarget: true,
        searchOpen: true,
        composerFocused: true,
        layoutMode: 'centered',
      })
    ).toBeNull();
  });

  test('⌥F is not openSearch (file fold / thread fold peer)', () => {
    expect(
      resolveModalShortcutAction({
        mod: false,
        alt: true,
        shift: false,
        key: 'f',
        code: 'KeyF',
        editableTarget: false,
        layoutMode: 'diff',
        hasLineSelection: true,
      })
    ).not.toBe('openSearch');
  });
});

describe('openSearch focus+select & double-press toggle wiring (source)', () => {
  test('App openSearch toggles closed when focused in input, otherwise focuses input and selects', () => {
    const src = fs.readFileSync(
      path.join(root, 'src/modal/hooks/usePrModalHotkeys.ts'),
      'utf8'
    );
    expect(src).toMatch(/case 'openSearch'/);
    expect(src).toMatch(/searchInputRef\.current/);
    expect(src).toMatch(/if \(searchOpenNow && searchInputFocused\)/);
    expect(src).toMatch(/if \(action === 'openSearch' && e\.repeat\) return;/);
    expect(src).toMatch(/el\.select|typeof el\.select/);
    expect(src).toMatch(/setSelectionRange/);
    expect(src).toMatch(/meta:\s*metaKey/);
  });

  test('SearchBar closes on Cmd+F in input (blocks browser find) and leaves Cmd+Ctrl+F unclaimed', () => {
    const src = fs.readFileSync(
      path.join(root, 'src/modal/views/chrome/SearchBar.tsx'),
      'utf8'
    );
    expect(src).toMatch(/isFindChord|KeyF/);
    expect(src).toMatch(/!\(e\.metaKey\s*&&\s*e\.ctrlKey\)/);
    expect(src).toMatch(/preventDefault/);
    expect(src).toMatch(/onClose\?\.\(\)/);
  });

  test('policy evaluates mod+f before editableTarget early-return', () => {
    const src = fs.readFileSync(
      path.join(root, 'src/modal/lib/shortcut-policy-actions.ts'),
      'utf8'
    );
    const openIdx = src.indexOf("key === 'f') return 'openSearch'");
    // The mod+f openSearch must appear before the editable early-return that
    // follows it (not the earlier ones in context-thread blocks).
    const lastEdit = src.lastIndexOf('if (opts.editableTarget) return null');
    expect(openIdx).toBeGreaterThan(0);
    expect(lastEdit).toBeGreaterThan(openIdx);
  });
});

describe('SearchBar input Cmd+F / Ctrl+F runtime behavior', () => {
  async function fireInputKeyDown(
    evOverrides: Partial<{
      key: string;
      code: string;
      metaKey: boolean;
      ctrlKey: boolean;
      altKey: boolean;
      shiftKey: boolean;
      repeat: boolean;
    }>
  ) {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      pretendToBeVisual: true,
    });
    const prevWindow = (globalThis as any).window;
    const prevDocument = (globalThis as any).document;
    const prevNode = (globalThis as any).Node;
    const prevHTMLElement = (globalThis as any).HTMLElement;
    const prevAct = (globalThis as any).IS_REACT_ACT_ENVIRONMENT;

    (globalThis as any).window = dom.window;
    (globalThis as any).document = dom.window.document;
    (globalThis as any).Node = dom.window.Node;
    (globalThis as any).HTMLElement = dom.window.HTMLElement;
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

    const { createRoot } = await import('react-dom/client');
    let closed = 0;
    const container = dom.window.document.getElementById('root')!;
    const rootEl = createRoot(container);
    try {
      act(() => {
        rootEl.render(
          React.createElement(SearchBar, {
            open: true,
            query: 'needle',
            hits: [],
            hitIndex: 0,
            onChange: () => {},
            onClose: () => {
              closed += 1;
            },
            onNext: () => {},
            onPrev: () => {},
          })
        );
      });
      const input = container.querySelector('input') as HTMLInputElement;
      const ev = new dom.window.KeyboardEvent('keydown', {
        key: 'f',
        code: 'KeyF',
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        repeat: false,
        bubbles: true,
        cancelable: true,
        ...evOverrides,
      });
      act(() => {
        input.dispatchEvent(ev);
      });
      return { closed, prevented: ev.defaultPrevented };
    } finally {
      act(() => {
        rootEl.unmount();
      });
      dom.window.close();
      (globalThis as any).window = prevWindow;
      (globalThis as any).document = prevDocument;
      (globalThis as any).Node = prevNode;
      (globalThis as any).HTMLElement = prevHTMLElement;
      (globalThis as any).IS_REACT_ACT_ENVIRONMENT = prevAct;
    }
  }

  test('Cmd+F on focused SearchBar input closes finder and blocks browser find', async () => {
    const r = await fireInputKeyDown({ metaKey: true, ctrlKey: false });
    expect(r.prevented).toBe(true);
    expect(r.closed).toBe(1);
  });

  test('Ctrl+F on focused SearchBar input closes finder and blocks browser find', async () => {
    const r = await fireInputKeyDown({ metaKey: false, ctrlKey: true });
    expect(r.prevented).toBe(true);
    expect(r.closed).toBe(1);
  });

  test('held Cmd+F (repeat: true) blocks browser find without closing', async () => {
    const r = await fireInputKeyDown({ metaKey: true, ctrlKey: false, repeat: true });
    expect(r.prevented).toBe(true);
    expect(r.closed).toBe(0);
  });

  test('Cmd+Ctrl+F on focused SearchBar input is unclaimed (macOS fullscreen)', async () => {
    const r = await fireInputKeyDown({ metaKey: true, ctrlKey: true });
    expect(r.prevented).toBe(false);
    expect(r.closed).toBe(0);
  });

  test('closing a mounted SearchBar (open: true → false) cancels pending debounce commit', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      pretendToBeVisual: true,
    });
    const prevWindow = (globalThis as any).window;
    const prevDocument = (globalThis as any).document;
    const prevNode = (globalThis as any).Node;
    const prevHTMLElement = (globalThis as any).HTMLElement;
    const prevAct = (globalThis as any).IS_REACT_ACT_ENVIRONMENT;

    (globalThis as any).window = dom.window;
    (globalThis as any).document = dom.window.document;
    (globalThis as any).Node = dom.window.Node;
    (globalThis as any).HTMLElement = dom.window.HTMLElement;
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

    const { createRoot } = await import('react-dom/client');
    const commits: string[] = [];
    const container = dom.window.document.getElementById('root')!;
    const rootEl = createRoot(container);
    const renderBar = (open: boolean) =>
      React.createElement(SearchBar, {
        open,
        query: '',
        hits: [],
        hitIndex: 0,
        debounceMs: 25,
        onChange: (v: string) => commits.push(v),
        onClose: () => {},
        onNext: () => {},
        onPrev: () => {},
      });
    try {
      act(() => {
        rootEl.render(renderBar(true));
      });
      const input = container.querySelector('input') as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(
        dom.window.HTMLInputElement.prototype,
        'value'
      )?.set;
      act(() => {
        setter?.call(input, 'draft');
        input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
      // Close before debounce fires (as happens via window capture Cmd+F / Esc)
      act(() => {
        rootEl.render(renderBar(false));
      });
      await new Promise((r) => setTimeout(r, 60));
      expect(commits).toEqual([]);
    } finally {
      act(() => {
        rootEl.unmount();
      });
      dom.window.close();
      (globalThis as any).window = prevWindow;
      (globalThis as any).document = prevDocument;
      (globalThis as any).Node = prevNode;
      (globalThis as any).HTMLElement = prevHTMLElement;
      (globalThis as any).IS_REACT_ACT_ENVIRONMENT = prevAct;
    }
  });
});

describe('usePrModalHotkeys Cmd+F focus-aware toggle runtime behavior', () => {
  async function withDomHotkeys(
    run: (ctx: {
      dom: JSDOM;
      inputEl: HTMLInputElement;
      outsideEl: HTMLButtonElement;
      dispatchKey: (init: KeyboardEventInit, target?: EventTarget) => KeyboardEvent;
      getSearchOpen: () => boolean;
      setOpenState: (v: boolean) => void;
      selectCalls: () => number;
    }) => Promise<void> | void
  ) {
    const dom = new JSDOM(
      '<!doctype html><html><body><div id="root"></div><button id="outside" type="button">out</button><input id="find" value="hello" /></body></html>',
      { pretendToBeVisual: true }
    );
    const prevWindow = (globalThis as any).window;
    const prevDocument = (globalThis as any).document;
    const prevNode = (globalThis as any).Node;
    const prevHTMLElement = (globalThis as any).HTMLElement;
    const prevMutationObserver = (globalThis as any).MutationObserver;
    const prevRAF = (globalThis as any).requestAnimationFrame;
    const prevCAF = (globalThis as any).cancelAnimationFrame;
    const prevAct = (globalThis as any).IS_REACT_ACT_ENVIRONMENT;

    (globalThis as any).window = dom.window;
    (globalThis as any).document = dom.window.document;
    (globalThis as any).Node = dom.window.Node;
    (globalThis as any).HTMLElement = dom.window.HTMLElement;
    (globalThis as any).MutationObserver = dom.window.MutationObserver;
    (globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    };
    (globalThis as any).cancelAnimationFrame = () => {};
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

    const inputEl = dom.window.document.getElementById('find') as HTMLInputElement;
    const outsideEl = dom.window.document.getElementById('outside') as HTMLButtonElement;
    let selects = 0;
    inputEl.select = () => {
      selects += 1;
    };

    const uiRef: { current: Record<string, any> } = {
      current: {
        searchOpen: false,
        paletteOpen: false,
        layoutMode: 'diff',
        editingBody: false,
        editingComment: false,
      },
    };
    const actionsRef = { current: {} };
    const searchInputRef = { current: inputEl };

    const setOpenState = (v: boolean) => {
      uiRef.current.searchOpen = v;
      useModalStore.setState({ searchOpen: v });
    };
    useModalStore.setState({ searchOpen: false, layoutMode: 'diff' });

    function Harness() {
      usePrModalHotkeys({
        open: true,
        isEmbed: false,
        uiRef,
        actionsRef,
        paletteOpen: false,
        searchOpen: uiRef.current.searchOpen,
        layoutMode: 'diff',
        LAYOUT_DIFF: 'diff',
        conversationCommentFocusRef: { current: null },
        optHeldRef: { current: false },
        optHintsSuppressedRef: { current: false },
        clearSelectionActionsTimer: () => {},
        selectionMoveRafRef: { current: null },
        pendingSelectionMoveRef: { current: null },
        syncSelectionActionReveal: () => {},
        isMac: true,
        setSearchOpen: setOpenState,
        searchInputRef,
        shortcutKeyFromEvent,
        normalizeShortcutKey,
        resolveModalShortcutAction,
        isEditableKeyboardTarget,
        isCodeBodySelection: () => false,
        isThreadSelection: () => false,
        isMultiReplyThreadFocused: () => false,
        isComposerKeyboardTarget: () => false,
        PRP_CONTEXT_THREAD_TAB_LEAVE: 'prp-tab-leave',
      });
      return null;
    }

    const { createRoot } = await import('react-dom/client');
    const mountRoot = createRoot(dom.window.document.getElementById('root')!);
    try {
      act(() => {
        mountRoot.render(React.createElement(Harness));
      });
      const dispatchKey = (init: KeyboardEventInit, target: EventTarget = dom.window.document.activeElement || dom.window.document.body) => {
        const ev = new dom.window.KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          ...init,
        });
        target.dispatchEvent(ev);
        return ev;
      };
      await run({
        dom,
        inputEl,
        outsideEl,
        dispatchKey,
        getSearchOpen: () => useModalStore.getState().searchOpen,
        setOpenState,
        selectCalls: () => selects,
      });
    } finally {
      act(() => {
        mountRoot.unmount();
      });
      dom.window.close();
      useModalStore.setState({ searchOpen: false });
      (globalThis as any).window = prevWindow;
      (globalThis as any).document = prevDocument;
      (globalThis as any).Node = prevNode;
      (globalThis as any).HTMLElement = prevHTMLElement;
      (globalThis as any).MutationObserver = prevMutationObserver;
      (globalThis as any).requestAnimationFrame = prevRAF;
      (globalThis as any).cancelAnimationFrame = prevCAF;
      (globalThis as any).IS_REACT_ACT_ENVIRONMENT = prevAct;
    }
  }

  test('first Cmd+F opens & focuses; second Cmd+F while focused closes', async () => {
    await withDomHotkeys(async ({ dom, inputEl, outsideEl, dispatchKey, getSearchOpen, selectCalls }) => {
      outsideEl.focus();
      expect(getSearchOpen()).toBe(false);

      const ev1 = dispatchKey({ key: 'f', code: 'KeyF', metaKey: true }, outsideEl);
      expect(ev1.defaultPrevented).toBe(true);
      expect(getSearchOpen()).toBe(true);
      await Promise.resolve();
      expect(dom.window.document.activeElement).toBe(inputEl);
      expect(selectCalls()).toBe(1);

      // Second Cmd+F while input is focused → closes finder
      const ev2 = dispatchKey({ key: 'f', code: 'KeyF', metaKey: true }, inputEl);
      expect(ev2.defaultPrevented).toBe(true);
      expect(getSearchOpen()).toBe(false);
      expect(dom.window.document.activeElement).not.toBe(inputEl);
    });
  });

  test('Cmd+F when open with focus outside re-focuses & selects; next Cmd+F closes', async () => {
    await withDomHotkeys(async ({ dom, inputEl, outsideEl, dispatchKey, getSearchOpen, setOpenState, selectCalls }) => {
      setOpenState(true);
      outsideEl.focus();
      expect(dom.window.document.activeElement).toBe(outsideEl);

      // Focus outside → re-focus & select instead of closing
      const ev1 = dispatchKey({ key: 'f', code: 'KeyF', metaKey: true }, outsideEl);
      expect(ev1.defaultPrevented).toBe(true);
      expect(getSearchOpen()).toBe(true);
      await Promise.resolve();
      expect(dom.window.document.activeElement).toBe(inputEl);
      expect(selectCalls()).toBe(1);

      // Now focused in input → next Cmd+F closes
      const ev2 = dispatchKey({ key: 'f', code: 'KeyF', metaKey: true }, inputEl);
      expect(ev2.defaultPrevented).toBe(true);
      expect(getSearchOpen()).toBe(false);
    });
  });

  test('held Cmd+F (repeat: true) does not toggle closed while still blocking browser find', async () => {
    await withDomHotkeys(async ({ inputEl, dispatchKey, getSearchOpen, setOpenState }) => {
      setOpenState(true);
      inputEl.focus();

      const ev = dispatchKey({ key: 'f', code: 'KeyF', metaKey: true, repeat: true }, inputEl);
      expect(ev.defaultPrevented).toBe(true);
      expect(getSearchOpen()).toBe(true);
    });
  });

  test('Cmd+Ctrl+F is not intercepted regardless of open/focus state', async () => {
    await withDomHotkeys(async ({ inputEl, outsideEl, dispatchKey, getSearchOpen, setOpenState }) => {
      outsideEl.focus();
      const ev1 = dispatchKey({ key: 'f', code: 'KeyF', metaKey: true, ctrlKey: true }, outsideEl);
      expect(ev1.defaultPrevented).toBe(false);
      expect(getSearchOpen()).toBe(false);

      setOpenState(true);
      inputEl.focus();
      const ev2 = dispatchKey({ key: 'f', code: 'KeyF', metaKey: true, ctrlKey: true }, inputEl);
      expect(ev2.defaultPrevented).toBe(false);
      expect(getSearchOpen()).toBe(true);
    });
  });
});
