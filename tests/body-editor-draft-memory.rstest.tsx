/**
 * BodyEditor keeps an in-progress edit when the virtual list unmounts its row,
 * and drops it once editing ends.
 */
import React from 'react';
import { describe, expect, test } from '@rstest/core';
import { JSDOM } from 'jsdom';

async function setup() {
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
  const { BodyEditor } = await import('../src/modal/views/composers/BodyEditor');
  const { useModalStore } = await import('../src/modal/store/modal-store');
  const root = createRoot(dom.window.document.getElementById('root')!);
  const show = async (on: boolean, value = 'original body') => {
    await act(async () => {
      root.render(
        on ? (
          <BodyEditor value={value} onSave={() => {}} onCancel={() => {}} draftKey="issue:7" />
        ) : (
          <div />
        )
      );
    });
  };
  const type = async (text: string) => {
    const ta = dom.window.document.querySelector('textarea') as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(
      dom.window.HTMLTextAreaElement.prototype,
      'value'
    )!.set!;
    await act(async () => {
      setter.call(ta, text);
      ta.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
  };
  const text = () =>
    (dom.window.document.querySelector('textarea') as HTMLTextAreaElement)?.value;
  return { show, type, text, useModalStore };
}

describe('BodyEditor draft memory', () => {
  test('restores the draft after an unmount while still editing; drops it after editing ends', async () => {
    const { show, type, text, useModalStore } = await setup();
    useModalStore.getState().setEditingComment({ kind: 'issue', id: 7 });
    await show(true);
    await type('half-typed edit');
    // Row scrolled out of the virtual window: unmount while still editing
    await show(false);
    await show(true);
    expect(text()).toBe('half-typed edit');

    // Cancel / Esc ends editing, then the editor unmounts
    useModalStore.getState().setEditingComment(null);
    await show(false);
    useModalStore.getState().setEditingComment({ kind: 'issue', id: 7 });
    await show(true);
    expect(text()).toBe('original body');
  });

  test('drops the draft when editing ends while the editor is unmounted (Esc off-screen)', async () => {
    const { show, type, text, useModalStore } = await setup();
    useModalStore.getState().setEditingComment({ kind: 'issue', id: 7 });
    await show(true);
    await type('abandoned edit');
    await show(false); // scrolled away, still editing
    useModalStore.getState().setEditingComment(null); // Esc while unmounted
    useModalStore.getState().setEditingComment({ kind: 'issue', id: 7 });
    await show(true);
    expect(text()).toBe('original body');
    useModalStore.getState().setEditingComment(null);
    await show(false);
  });

  test('ignores a stale draft once the saved body changed', async () => {
    const { show, type, text, useModalStore } = await setup();
    useModalStore.getState().setEditingComment({ kind: 'issue', id: 7 });
    await show(true, 'v1');
    await type('draft on v1');
    await show(false);
    await show(true, 'v2 from elsewhere');
    expect(text()).toBe('v2 from elsewhere');
    useModalStore.getState().setEditingComment(null);
    await show(false);
  });
});
