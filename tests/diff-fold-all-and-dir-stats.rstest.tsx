import React, { act } from 'react';
import { describe, expect, test } from '@rstest/core';
import { JSDOM } from 'jsdom';
import {
  buildNestedFileTree,
  collectDirPaths,
  flattenVisibleTree,
} from '../src/modal/lib/file-tree';
import {
  COLLAPSED_SET_EXPLICIT_EMPTY,
  collapseAllPathsInSet,
  diffFilesCollapseSummary,
  expandAllPathsInSet,
  isPathCollapsed,
} from '../src/modal/lib/collapse';
import { FolderFileTree } from '../src/modal/views/diff/FolderFileTree';
import { DiffToolbar } from '../src/modal/views/chrome/DiffToolbar';
import { LocaleProvider } from '../src/modal/lib/locale-context';

async function withHost(fn: (dom: JSDOM, host: HTMLElement) => Promise<void>) {
  const dom = new JSDOM('<!doctype html><div id="host"></div>', {
    pretendToBeVisual: true,
  });
  const globals: Record<string, unknown> = {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const prev = new Map(
    Object.keys(globals).map((k) => [
      k,
      Object.getOwnPropertyDescriptor(globalThis, k),
    ])
  );
  for (const [k, v] of Object.entries(globals)) {
    Object.defineProperty(globalThis, k, {
      configurable: true,
      writable: true,
      value: v,
    });
  }
  try {
    await fn(dom, dom.window.document.getElementById('host')!);
  } finally {
    dom.window.close();
    for (const [k, d] of prev) {
      if (d) Object.defineProperty(globalThis, k, d);
      else Reflect.deleteProperty(globalThis, k);
    }
  }
}

describe('file-tree directory aggregated diff stats', () => {
  test('sums descendant additions and deletions on nested and compacted dirs', () => {
    const files = [
      { filename: 'src/a/one.ts', additions: 10, deletions: 3 },
      { filename: 'src/a/sub/two.ts', additions: 5, deletions: 2 },
      { filename: 'src/b/three.ts', additions: 7, deletions: 1 },
      { filename: 'io/acme/dev/four.ts', additions: 4, deletions: 9 },
      { filename: 'README.md', additions: 2, deletions: 0 },
    ];
    const tree = buildNestedFileTree(files);
    const expanded = collectDirPaths(tree);
    const flat = flattenVisibleTree(tree, expanded);

    const byPath = new Map(
      flat.filter((n) => n.type === 'dir').map((n) => [n.path, n])
    );
    expect(byPath.get('io/acme/dev')).toMatchObject({
      name: 'io/acme/dev',
      additions: 4,
      deletions: 9,
    });
    expect(byPath.get('src')).toMatchObject({
      additions: 22,
      deletions: 6,
    });
    expect(byPath.get('src/a')).toMatchObject({
      additions: 15,
      deletions: 5,
    });
    expect(byPath.get('src/a/sub')).toMatchObject({
      additions: 5,
      deletions: 2,
    });
    expect(byPath.get('src/b')).toMatchObject({
      additions: 7,
      deletions: 1,
    });
  });
});

describe('collapse-all / expand-all pure helpers', () => {
  const files = [
    { filename: 'a.ts', defaultCollapsed: false },
    { filename: 'b.lock', defaultCollapsed: true },
    { filename: 'c.ts', defaultCollapsed: false },
  ];
  const viewed = new Set(['c.ts']);

  test('expandAllPathsInSet expands viewed and defaultCollapsed files via explicit sentinel', () => {
    const next = expandAllPathsInSet(new Set(), files, files, viewed);
    expect(next.has(COLLAPSED_SET_EXPLICIT_EMPTY)).toBe(true);
    for (const f of files) {
      expect(
        isPathCollapsed(f.filename, next, f.defaultCollapsed, false, viewed)
      ).toBe(false);
    }
    expect(diffFilesCollapseSummary(files, next, viewed)).toEqual({
      total: 3,
      collapsedCount: 0,
      expandedCount: 3,
      allCollapsed: false,
      allExpanded: true,
    });
  });

  test('collapseAllPathsInSet collapses every target file and clears sentinel', () => {
    const expanded = expandAllPathsInSet(new Set(), files, files, viewed);
    const next = collapseAllPathsInSet(expanded, files, files, viewed);
    expect(next.has(COLLAPSED_SET_EXPLICIT_EMPTY)).toBe(false);
    for (const f of files) {
      expect(
        isPathCollapsed(f.filename, next, f.defaultCollapsed, false, viewed)
      ).toBe(true);
    }
    expect(diffFilesCollapseSummary(files, next, viewed)).toEqual({
      total: 3,
      collapsedCount: 3,
      expandedCount: 0,
      allCollapsed: true,
      allExpanded: false,
    });
  });

  test('scoped targetFiles only affects displayed subset', () => {
    const subset = [files[0]];
    const next = collapseAllPathsInSet(new Set(), subset, files, viewed);
    expect(isPathCollapsed('a.ts', next, false, false, viewed)).toBe(true);
    expect(isPathCollapsed('b.lock', next, true, false, viewed)).toBe(true);
    expect(isPathCollapsed('c.ts', next, false, false, viewed)).toBe(true);
  });
});

describe('FolderFileTree dir stats and fold-all controls', () => {
  test('renders aggregated dir stats, updates on query filter, and wires fold-all buttons', async () =>
    withHost(async (_dom, host) => {
      const { createRoot } = await import('react-dom/client');
      const root = createRoot(host);
      const files = [
        { filename: 'src/a.ts', additions: 10, deletions: 4 },
        { filename: 'src/b.ts', additions: 3, deletions: 2 },
      ];
      let expandCalls = 0;
      let collapseCalls = 0;

      const renderTree = async (
        expandedDirs: Set<string>,
        fileQuery = ''
      ) => {
        await act(async () => {
          root.render(
            <LocaleProvider locale="en">
              <FolderFileTree
                files={files}
                expandedDirs={expandedDirs}
                onToggleDir={() => {}}
                onExpandAllDirs={() => {
                  expandCalls += 1;
                }}
                onCollapseAllDirs={() => {
                  collapseCalls += 1;
                }}
                onSelect={() => {}}
                collapsedFiles={new Set()}
                fileQuery={fileQuery}
                onFileQuery={() => {}}
                threadCounts={new Map()}
                viewedPaths={new Set()}
                onToggleViewed={() => {}}
              />
            </LocaleProvider>
          );
        });
      };

      await renderTree(new Set(['src']));
      const dirStat = host.querySelector('.prp-filetree__stat--dir');
      expect(dirStat?.getAttribute('data-dir-additions')).toBe('13');
      expect(dirStat?.getAttribute('data-dir-deletions')).toBe('6');
      expect(dirStat?.textContent).toContain('+13');
      expect(dirStat?.textContent).toContain('−6');

      const expandBtn = host.querySelector(
        '[data-prp-tree-expand-all="1"]'
      ) as HTMLButtonElement | null;
      const collapseBtn = host.querySelector(
        '[data-prp-tree-collapse-all="1"]'
      ) as HTMLButtonElement | null;
      expect(expandBtn?.disabled).toBe(true);
      expect(collapseBtn?.disabled).toBe(false);

      await act(async () => {
        collapseBtn?.click();
      });
      expect(collapseCalls).toBe(1);

      await renderTree(new Set());
      const expandBtn2 = host.querySelector(
        '[data-prp-tree-expand-all="1"]'
      ) as HTMLButtonElement | null;
      const collapseBtn2 = host.querySelector(
        '[data-prp-tree-collapse-all="1"]'
      ) as HTMLButtonElement | null;
      expect(expandBtn2?.disabled).toBe(false);
      expect(collapseBtn2?.disabled).toBe(true);

      await act(async () => {
        expandBtn2?.click();
      });
      expect(expandCalls).toBe(1);

      // Filtered query recalculates dir sum for matching files only
      await renderTree(new Set(['src']), 'a.ts');
      const filteredStat = host.querySelector('.prp-filetree__stat--dir');
      expect(filteredStat?.getAttribute('data-dir-additions')).toBe('10');
      expect(filteredStat?.getAttribute('data-dir-deletions')).toBe('4');

      await act(async () => {
        root.unmount();
      });
    }));
});

describe('DiffToolbar fold-all controls', () => {
  test('wires expand-all / collapse-all buttons and reflects disabled states', async () =>
    withHost(async (_dom, host) => {
      const { createRoot } = await import('react-dom/client');
      const root = createRoot(host);
      let expandCalls = 0;
      let collapseCalls = 0;

      const renderBar = async (opts: {
        allFilesExpanded: boolean;
        allFilesCollapsed: boolean;
      }) => {
        await act(async () => {
          root.render(
            <LocaleProvider locale="en">
              <DiffToolbar
                detail={{ owner: 'o', repo: 'r', number: 1 }}
                fileNavCollapsed={false}
                onToggleFileNav={() => {}}
                hasDiffFiles
                allFilesExpanded={opts.allFilesExpanded}
                allFilesCollapsed={opts.allFilesCollapsed}
                onExpandAllFiles={() => {
                  expandCalls += 1;
                }}
                onCollapseAllFiles={() => {
                  collapseCalls += 1;
                }}
              />
            </LocaleProvider>
          );
        });
      };

      await renderBar({ allFilesExpanded: true, allFilesCollapsed: false });
      const expandBtn = host.querySelector(
        '[data-prp-diff-expand-all="1"]'
      ) as HTMLButtonElement | null;
      const collapseBtn = host.querySelector(
        '[data-prp-diff-collapse-all="1"]'
      ) as HTMLButtonElement | null;
      expect(expandBtn?.disabled).toBe(true);
      expect(collapseBtn?.disabled).toBe(false);

      await act(async () => {
        collapseBtn?.click();
      });
      expect(collapseCalls).toBe(1);

      await renderBar({ allFilesExpanded: false, allFilesCollapsed: true });
      expect(
        (
          host.querySelector(
            '[data-prp-diff-expand-all="1"]'
          ) as HTMLButtonElement | null
        )?.disabled
      ).toBe(false);
      expect(
        (
          host.querySelector(
            '[data-prp-diff-collapse-all="1"]'
          ) as HTMLButtonElement | null
        )?.disabled
      ).toBe(true);

      await act(async () => {
        (
          host.querySelector(
            '[data-prp-diff-expand-all="1"]'
          ) as HTMLButtonElement | null
        )?.click();
      });
      expect(expandCalls).toBe(1);

      await act(async () => {
        root.unmount();
      });
    }));
});
