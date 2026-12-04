/**
 * Composer keyboard: type-to-compose on a focused composer without a caret,
 * ⌘/Ctrl+Shift+P Write ↔ Preview, and dropping drafts after a confirmed leave.
 */
import React from 'react';
import { describe, expect, test } from '@rstest/core';
import { JSDOM } from 'jsdom';
import {
  findTypeToComposeTarget,
  isTypeToComposeKey,
} from '../src/modal/lib/shortcut-policy-keys';

async function setup(props: Record<string, unknown> = {}) {
  const dom = new JSDOM('<!doctype html><body><div id="root"></div></body>', {
    pretendToBeVisual: true,
  });
  const g: any = globalThis;
  g.window = dom.window;
  g.document = dom.window.document;
  g.HTMLElement = dom.window.HTMLElement;
  g.Node = dom.window.Node;
  g.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  g.requestAnimationFrame = (cb: any) => setTimeout(cb, 0);
  g.cancelAnimationFrame = (id: any) => clearTimeout(id);
  g.IS_REACT_ACT_ENVIRONMENT = true;
  const { act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { MarkdownComposer } = await import(
    '../src/modal/components/common/MarkdownComposer'
  );
  const root = createRoot(dom.window.document.getElementById('root')!);
  await act(async () => {
    root.render(<MarkdownComposer onChange={() => {}} {...props} />);
  });
  const doc = dom.window.document;
  const mdc = () => doc.querySelector('[data-prp-composer]') as HTMLElement;
  const key = async (target: Element, init: Record<string, unknown>) => {
    await act(async () => {
      target.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
      );
    });
  };
  const flushRaf = () =>
    act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
  return { act, dom, doc, mdc, key, flushRaf };
}

describe('composer ⌘/Ctrl+Shift+P', () => {
  test('toggles Write → Preview → Write and keeps focus in the composer', async () => {
    const { doc, key, flushRaf } = await setup({ value: 'abc', forceOpen: true });
    const ta = doc.querySelector('textarea')!;
    ta.focus();
    await key(ta, { key: 'P', code: 'KeyP', metaKey: true, shiftKey: true });
    const preview = doc.querySelector('.prp-mdc__preview') as HTMLElement;
    expect(preview).toBeTruthy();
    expect(doc.activeElement).toBe(preview);

    await key(preview, { key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true });
    await flushRaf();
    const back = doc.querySelector('textarea')!;
    expect(back).toBeTruthy();
    expect(doc.activeElement).toBe(back);
    expect(back.selectionStart).toBe(3);
  });

  test('plain P and ⌘P do not toggle', async () => {
    const { doc, key } = await setup({ value: 'abc', forceOpen: true });
    const ta = doc.querySelector('textarea')!;
    await key(ta, { key: 'p', code: 'KeyP', metaKey: true });
    await key(ta, { key: 'P', code: 'KeyP', shiftKey: true });
    expect(doc.querySelector('.prp-mdc__preview')).toBeNull();
  });
});

describe('composer type-start', () => {
  test('collapsed ghost opens Write and focuses the textarea, caret at the end', async () => {
    const { act, doc, dom, mdc } = await setup({ value: '' });
    expect(mdc().getAttribute('data-prp-composer-collapsed')).toBe('1');
    await act(async () => {
      mdc().dispatchEvent(new dom.window.CustomEvent('prp-composer-type-start'));
    });
    const ta = doc.querySelector('textarea')!;
    expect(ta).toBeTruthy();
    expect(doc.activeElement).toBe(ta);
  });

  test('from Preview, returns to Write with the caret after the existing text', async () => {
    const { act, doc, dom, mdc, key } = await setup({ value: 'hello', forceOpen: true });
    await key(doc.querySelector('textarea')!, {
      key: 'P',
      code: 'KeyP',
      metaKey: true,
      shiftKey: true,
    });
    expect(doc.querySelector('textarea')).toBeNull();
    await act(async () => {
      mdc().dispatchEvent(new dom.window.CustomEvent('prp-composer-type-start'));
    });
    const ta = doc.querySelector('textarea')!;
    expect(doc.activeElement).toBe(ta);
    expect(ta.selectionStart).toBe(5);
    expect(ta.selectionEnd).toBe(5);
  });
});

describe('findTypeToComposeTarget / isTypeToComposeKey', () => {
  function page(html: string) {
    const dom = new JSDOM(`<!doctype html><body>${html}</body>`);
    return dom.window.document;
  }

  test('printable keys only, no modifiers; IME Process counts', () => {
    expect(isTypeToComposeKey({ key: 'a' })).toBe(true);
    expect(isTypeToComposeKey({ key: 'A' })).toBe(true);
    expect(isTypeToComposeKey({ key: '1' })).toBe(true);
    expect(isTypeToComposeKey({ key: 'Process' })).toBe(true);
    expect(isTypeToComposeKey({ key: ' ' })).toBe(false);
    expect(isTypeToComposeKey({ key: 'Enter' })).toBe(false);
    expect(isTypeToComposeKey({ key: 'ArrowDown' })).toBe(false);
    expect(isTypeToComposeKey({ key: 'a', metaKey: true })).toBe(false);
    expect(isTypeToComposeKey({ key: 'a', ctrlKey: true })).toBe(false);
    expect(isTypeToComposeKey({ key: 'å', altKey: true })).toBe(false);
  });

  test('Conversation box focus on the comment form', () => {
    const doc = page(
      '<div class="prp-composer-focus-host prp-composer-focus-host--focused">' +
        // Review mode: pending thread reply boxes come before the main field
        '<div class="prp-composer__pending-threads"><div data-prp-composer="1" id="reply"></div></div>' +
        '<div class="prp-composer__field-hint"><div data-prp-composer="1" id="c"></div></div>' +
        '<button id="close-pr"></button>' +
        '</div><button id="elsewhere"></button>'
    );
    expect(findTypeToComposeTarget({ activeElement: doc.body, doc })?.id).toBe('c');
    expect(
      findTypeToComposeTarget({ activeElement: doc.getElementById('close-pr'), doc })?.id
    ).toBe('c');
    // Real focus outside the ringed form (reaction picker, menu) keeps its keys.
    expect(
      findTypeToComposeTarget({ activeElement: doc.getElementById('elsewhere'), doc })
    ).toBeNull();
    // Diff keep-alive still has the Conversation DOM: never claim it there.
    expect(
      findTypeToComposeTarget({ activeElement: doc.body, doc, layoutMode: 'diff' })
    ).toBeNull();
  });

  test('focus inside a composer (ghost / Preview) wins; editable fields never', () => {
    const doc = page(
      '<div data-prp-composer="1" id="c"><button id="ghost"></button><div id="pv" tabindex="-1"></div></div><input id="search">'
    );
    const at = (id: string) =>
      findTypeToComposeTarget({ activeElement: doc.getElementById(id), doc, layoutMode: 'diff' });
    expect(at('ghost')?.id).toBe('c');
    expect(at('pv')?.id).toBe('c');
    expect(at('search')).toBeNull();
    expect(findTypeToComposeTarget({ activeElement: doc.body, doc })).toBeNull();
  });
});

describe('discardUnsavedInput', () => {
  test('drops every draft, keeps pending review comments', async () => {
    const { useModalStore } = await import('../src/modal/store/modal-store');
    const st = useModalStore.getState();
    st.setCommentText('draft');
    st.setSelectionDraft('line note');
    st.setShowSelectionComposer(true);
    st.setReplyDraft('PRRT_1', 'reply');
    st.setPendingReview({ comments: [{ id: 1 }] as any, body: 'summary' });
    st.setEditingBody(true);
    st.setEditingComment({ kind: 'issue', id: 7 });

    useModalStore.getState().discardUnsavedInput();

    const s = useModalStore.getState();
    expect(s.commentText).toBe('');
    expect(s.selectionDraft).toBe('');
    expect(s.showSelectionComposer).toBe(false);
    expect(s.replyDrafts).toEqual({});
    expect(s.pendingReview.body).toBe('');
    expect(s.pendingReview.comments).toEqual([{ id: 1 }]);
    expect(s.editingBody).toBe(false);
    expect(s.editingComment).toBeNull();
  });
});
