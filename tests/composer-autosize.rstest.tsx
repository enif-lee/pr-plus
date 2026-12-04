/**
 * MarkdownComposer textarea grows with its line count and keeps its height
 * across Write → Preview → Write.
 */
import React from 'react';
import { describe, expect, test } from '@rstest/core';
import { JSDOM } from 'jsdom';

const LINE_PX = 20;
const PAD_PX = 20;

async function setup(value: string) {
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
  Object.defineProperty(dom.window, 'innerHeight', { value: 1000, configurable: true });
  // jsdom has no layout: scrollHeight = lines × line height + padding.
  Object.defineProperty(dom.window.HTMLTextAreaElement.prototype, 'scrollHeight', {
    configurable: true,
    get() {
      return String(this.value || '').split('\n').length * LINE_PX + PAD_PX;
    },
  });
  // offsetHeight follows the inline height we set.
  Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get() {
      return parseFloat(this.style?.height) || 0;
    },
  });
  const { act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { MarkdownComposer } = await import(
    '../src/modal/components/common/MarkdownComposer'
  );
  const root = createRoot(dom.window.document.getElementById('root')!);
  let current = value;
  const render = async (v: string) => {
    current = v;
    await act(async () => {
      root.render(
        <MarkdownComposer value={current} onChange={() => {}} forceOpen />
      );
    });
  };
  await render(value);
  const doc = dom.window.document;
  const tab = (name: string) =>
    [...doc.querySelectorAll('button')].find((b) => b.textContent === name)!;
  return { act, doc, render, tab };
}

describe('MarkdownComposer autosize', () => {
  test('height follows line count and caps at 60% of the viewport', async () => {
    const { doc, render } = await setup('one');
    const ta = () => doc.querySelector('textarea') as HTMLTextAreaElement;
    const h1 = parseFloat(ta().style.height);
    await render(Array.from({ length: 10 }, (_, i) => `line ${i}`).join('\n'));
    const h10 = parseFloat(ta().style.height);
    expect(h10 - h1).toBe(9 * LINE_PX);
    expect(ta().style.overflowY).toBe('hidden');
    await render(Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n'));
    expect(parseFloat(ta().style.height)).toBe(600);
    expect(ta().style.overflowY).toBe('auto');
  });

  test('Write → Preview → Write keeps the textarea height', async () => {
    const value = Array.from({ length: 8 }, (_, i) => `line ${i}`).join('\n');
    const { act, doc, tab } = await setup(value);
    const before = parseFloat(
      (doc.querySelector('textarea') as HTMLTextAreaElement).style.height
    );
    await act(async () => {
      tab('Preview').dispatchEvent(new (doc.defaultView as any).MouseEvent('click', { bubbles: true }));
    });
    const preview = doc.querySelector('.prp-mdc__preview') as HTMLElement;
    expect(preview).toBeTruthy();
    expect(parseFloat(preview.style.minHeight)).toBe(before);
    await act(async () => {
      tab('Write').dispatchEvent(new (doc.defaultView as any).MouseEvent('click', { bubbles: true }));
    });
    const after = parseFloat(
      (doc.querySelector('textarea') as HTMLTextAreaElement).style.height
    );
    expect(after).toBe(before);
  });
});
