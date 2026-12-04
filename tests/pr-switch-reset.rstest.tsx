/**
 * Switching PR inside one page session: the previous PR's drafts, filters,
 * edit modes and sidebar lists must not carry over (store + component state),
 * and late async work must not land in the next PR.
 */
import React from 'react';
import { describe, expect, test } from '@rstest/core';
import { JSDOM } from 'jsdom';

async function dom() {
  const d = new JSDOM('<!doctype html><body><div id="root"></div></body>', {
    pretendToBeVisual: true,
  });
  const g: any = globalThis;
  g.window = d.window;
  g.document = d.window.document;
  g.HTMLElement = d.window.HTMLElement;
  g.Node = d.window.Node;
  g.getComputedStyle = d.window.getComputedStyle.bind(d.window);
  g.requestAnimationFrame = (cb: any) => setTimeout(cb, 0);
  g.cancelAnimationFrame = (id: any) => clearTimeout(id);
  g.IS_REACT_ACT_ENVIRONMENT = true;
  const { act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(d.window.document.getElementById('root')!);
  const tick = (ms = 5) =>
    act(async () => {
      await new Promise((r) => setTimeout(r, ms));
    });
  return { d, act, root, tick, doc: d.window.document };
}

describe('resetPrScopedUi', () => {
  test('drops the last PR’s drafts, filters, search and diff view state', async () => {
    const { useModalStore } = await import('../src/modal/store/modal-store');
    const st = useModalStore.getState();
    st.setLayoutMode('diff' as any);
    st.setCommentText('draft');
    st.setReplyDraft('PRRT_1', 'reply');
    st.setEditingBody(true);
    st.setEditingComment({ kind: 'issue', id: 7 });
    st.setFileQuery('api');
    st.setSearchOpen(true);
    st.setSearchQuery('auth');
    st.setSearchHits([{ rowIndex: 3 }]);
    st.setCollapsedFiles(new Set(['a.ts']));
    st.setViewedPaths(new Set(['a.ts']));
    st.setActiveFilePath('a.ts');
    st.setScrollTop(900);
    st.setTimelinePage(3);
    st.setActiveDiffCommentId(42);

    useModalStore.getState().resetPrScopedUi();

    const s = useModalStore.getState();
    expect(s.commentText).toBe('');
    expect(s.replyDrafts).toEqual({});
    expect(s.editingBody).toBe(false);
    expect(s.editingComment).toBeNull();
    expect(s.fileQuery).toBe('');
    expect(s.searchOpen).toBe(false);
    expect(s.searchQuery).toBe('');
    expect(s.searchHits).toEqual([]);
    expect(s.searchHitIndex).toBe(-1);
    expect([...s.collapsedFiles]).toEqual([]);
    expect([...s.viewedPaths]).toEqual([]);
    expect(s.activeFilePath).toBeNull();
    expect(s.scrollTop).toBe(0);
    expect(s.timelinePage).toBe(1);
    expect(s.activeDiffCommentId).toBeNull();
    // Layout follows the user across PRs; the route / session decides it.
    expect(s.layoutMode).toBe('diff');
  });
});

describe('AsideSection lazy load', () => {
  test('loads once per load key while open and needed; a failure is not retried', async () => {
    const { act, root, tick } = await dom();
    const { AsideSection } = await import('../src/modal/components/common/AsideSection');
    let calls = 0;
    const render = (loadKey: string, needsLoad = true) =>
      act(async () => {
        root.render(
          <AsideSection
            title="LazyProbe"
            collapsible
            defaultOpen
            needsLoad={needsLoad}
            loadKey={loadKey}
            onLoad={() => {
              calls += 1;
            }}
          >
            body
          </AsideSection>
        );
      });
    await render('pr1:sha1');
    await tick();
    expect(calls).toBe(1);
    // Load failed: still needed, nothing else changed → no retry storm.
    for (let i = 0; i < 3; i++) {
      await render('pr1:sha1');
      await tick();
    }
    expect(calls).toBe(1);
    // New head / PR: the shell dropped in-flight loads → load again.
    await render('pr1:sha2');
    await tick();
    expect(calls).toBe(2);
    // Loaded → not needed; nothing fires.
    await render('pr1:sha2', false);
    await tick();
    expect(calls).toBe(2);
  });

  test('a closed section does not load', async () => {
    const { act, root, tick } = await dom();
    const { AsideSection } = await import('../src/modal/components/common/AsideSection');
    let calls = 0;
    await act(async () => {
      root.render(
        <AsideSection
          title="LazyClosedProbe"
          collapsible
          defaultOpen={false}
          needsLoad
          onLoad={() => {
            calls += 1;
          }}
        >
          body
        </AsideSection>
      );
    });
    await tick();
    expect(calls).toBe(0);
  });
});

describe('MarkdownComposer upload', () => {
  async function pasteFile(d: any, act: any, ta: Element) {
    const file = new d.window.File(['x'], 'shot.png', { type: 'image/png' });
    const ev = new d.window.Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'clipboardData', {
      value: { items: [{ kind: 'file', getAsFile: () => file }] },
    });
    await act(async () => {
      ta.dispatchEvent(ev);
    });
  }

  test('text typed while the upload runs is kept', async () => {
    const { d, act, root, tick, doc } = await dom();
    const { MarkdownComposer } = await import('../src/modal/components/common/MarkdownComposer');
    let finish: (url: string) => void = () => {};
    const changes: string[] = [];
    const draw = (value: string) =>
      act(async () => {
        root.render(
          <MarkdownComposer
            value={value}
            forceOpen
            onChange={(v: string) => changes.push(v)}
            onUploadFile={() => new Promise<string>((r) => (finish = r))}
          />
        );
      });
    await draw('abc');
    await pasteFile(d, act, doc.querySelector('textarea')!);
    await draw('abc typed');
    await act(async () => finish('https://example.test/shot.png'));
    await tick();
    const last = changes[changes.length - 1];
    expect(last.startsWith('abc typed')).toBe(true);
    expect(last).toContain('https://example.test/shot.png');
  });

  test('an upload that finishes after the composer unmounted writes nothing', async () => {
    const { d, act, root, tick, doc } = await dom();
    const { MarkdownComposer } = await import('../src/modal/components/common/MarkdownComposer');
    let finish: (url: string) => void = () => {};
    const changes: string[] = [];
    await act(async () => {
      root.render(
        <MarkdownComposer
          value="from PR A"
          forceOpen
          onChange={(v: string) => changes.push(v)}
          onUploadFile={() => new Promise<string>((r) => (finish = r))}
        />
      );
    });
    await pasteFile(d, act, doc.querySelector('textarea')!);
    await act(async () => {
      root.render(<div />);
    });
    await act(async () => finish('https://example.test/shot.png'));
    await tick();
    expect(changes).toEqual([]);
  });
});

describe('MarkdownView find marks across segments', () => {
  test('the active occurrence is counted over the whole body, not per segment', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { MarkdownView } = await import('../src/modal/components/common/MarkdownView');
    const source = 'foo one foo two\n\n```mermaid\ngraph TD; A-->B\n```\n\nfoo three';
    const current = (occ: number) => {
      const html = renderToStaticMarkup(
        <MarkdownView source={source} searchQuery="foo" searchOccurrenceIndex={occ} searchCurrentStart={0} />
      );
      const marks = html.match(/<mark class="prp-search-mark[^"]*"/g) || [];
      return marks.map((m) => (m.includes('--current') ? 1 : 0));
    };
    expect(current(0)).toEqual([1, 0, 0]);
    expect(current(1)).toEqual([0, 1, 0]);
    expect(current(2)).toEqual([0, 0, 1]);
  });

  test('matches inside a suggestion block still count; a match split by markup counts once', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { MarkdownView } = await import('../src/modal/components/common/MarkdownView');
    const source = 'foo a\n\n```suggestion\nfoo b\n```\n\nfoo c';
    const marks = (occ: number) => {
      const html = renderToStaticMarkup(
        <MarkdownView source={source} searchQuery="foo" searchOccurrenceIndex={occ} />
      );
      return (html.match(/<mark class="prp-search-mark[^"]*"/g) || []).map((m) =>
        m.includes('--current') ? 1 : 0
      );
    };
    // Index 1 is the (unmarked) suggestion match: no visible current.
    expect(marks(0)).toEqual([1, 0]);
    expect(marks(1)).toEqual([0, 0]);
    expect(marks(2)).toEqual([0, 1]);

    const { markSearchInHtml } = await import('../src/modal/lib/search-index');
    const stats = { count: 0 };
    const out = markSearchInHtml('<p>f<b>oo</b> foo</p>', 'foo', { stats });
    expect(stats.count).toBe(2);
    expect(out.split('<mark').length - 1).toBe(3);
  });
});
