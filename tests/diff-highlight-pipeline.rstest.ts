/**
 * Structural + pure analysis of Diff syntax-highlight pipeline.
 * Documents failure modes for intermittent plain (no-token) code paint.
 */
import React, { act } from 'react';
import { describe, expect, test } from '@rstest/core';
import { JSDOM } from 'jsdom';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { languageFromPath } from '../src/modal/lib/diff-rows';
import {
  resolveHljsLanguageId,
  HLJS_LANGUAGE_IDS,
  isHljsLanguageId,
} from '../src/modal/lib/hljs-lazy';
import {
  highlightCode,
  clearHighlightCodeCache,
  escapeHtml,
  highlightCodeCacheSize,
} from '../src/modal/components/common/utils';
import { DiffCodeLine } from '../src/modal/views/diff/VirtualDiffRows';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function read(rel: string) {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}

/** Paths from callabo-server#2703 example surface */
const EXAMPLE_PR_PATHS = [
  'src/callabo/core/settings.py',
  'src/v2/api/messages/error.py',
  'docs/features.md',
  '.env.sample',
];

describe('languageFromPath → hljs registration (example PR #2703 paths)', () => {
  test('maps example paths to expected language ids', () => {
    expect(languageFromPath('src/callabo/core/settings.py')).toBe('python');
    expect(languageFromPath('docs/features.md')).toBe('markdown');
    // .env.sample → ext "sample" → no map → plaintext (never highlighted)
    expect(languageFromPath('.env.sample')).toBe('plaintext');
  });

  test('python/markdown resolve to shipped grammar chunks; sample does not', () => {
    expect(isHljsLanguageId('python')).toBe(true);
    expect(isHljsLanguageId('markdown')).toBe(true);
    expect(resolveHljsLanguageId('python')).toBe('python');
    expect(resolveHljsLanguageId('markdown')).toBe('markdown');
    // plaintext is intentionally null (no chunk)
    expect(resolveHljsLanguageId('plaintext')).toBeNull();
    expect(resolveHljsLanguageId(languageFromPath('.env.sample'))).toBeNull();
  });

  test('shipped hljs-langs chunks exist for mapped languages', () => {
    const dir = path.join(root, 'src/modal/dist/hljs-langs');
    expect(fs.existsSync(path.join(dir, 'python.js'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'markdown.js'))).toBe(true);
    expect(HLJS_LANGUAGE_IDS).toContain('python');
    expect(HLJS_LANGUAGE_IDS).toContain('markdown');
  });

  test('all EXAMPLE_PR_PATHS covered by languageFromPath (no throw)', () => {
    for (const p of EXAMPLE_PR_PATHS) {
      const lang = languageFromPath(p);
      expect(typeof lang).toBe('string');
    }
  });
});

describe('highlightCode cold path without registered grammar', () => {
  test('without hljs engine returns escaped plain (no token spans)', () => {
    const prev = (globalThis as any).hljs;
    try {
      delete (globalThis as any).hljs;
      clearHighlightCodeCache();
      const html = highlightCode('def foo():\n  pass', 'a.py');
      expect(html).toBe(escapeHtml('def foo():\n  pass'));
      expect(html).not.toMatch(/class="hljs-/);
    } finally {
      (globalThis as any).hljs = prev;
    }
  });

  test('with engine but unregistered language: plain escape without poisoning cache', () => {
    const prev = (globalThis as any).hljs;
    clearHighlightCodeCache();
    let registered = false;
    (globalThis as any).hljs = {
      getLanguage: (id: string) => (registered && id === 'python' ? {} : undefined),
      registerLanguage: () => {},
      highlight: (text: string, opts: { language: string }) => {
        expect(opts.language).toBe('python');
        return { value: `<span class="hljs-keyword">${escapeHtml(text)}</span>` };
      },
    };
    try {
      const html = highlightCode('x = 1', 'mod.py');
      expect(html).toBe(escapeHtml('x = 1'));
      // Unregistered plain fallback must NOT enter highlightCache
      expect(highlightCodeCacheSize()).toBe(0);
      // Once grammar registers, highlight succeeds even without clearHighlightCodeCache()
      registered = true;
      const highlighted = highlightCode('x = 1', 'mod.py');
      expect(highlighted).toContain('hljs-keyword');
      expect(highlightCodeCacheSize()).toBe(1);
    } finally {
      (globalThis as any).hljs = prev;
      clearHighlightCodeCache();
    }
  });

  test('after clear + registered language, highlight produces token markup', () => {
    const prev = (globalThis as any).hljs;
    clearHighlightCodeCache();
    (globalThis as any).hljs = {
      getLanguage: (id: string) => (id === 'python' ? {} : undefined),
      registerLanguage: () => {},
      highlight: (text: string, opts: { language: string }) => {
        expect(opts.language).toBe('python');
        return { value: `<span class="hljs-keyword">${escapeHtml(text)}</span>` };
      },
    };
    try {
      const html = highlightCode('import os', 'pkg/x.py');
      expect(html).toMatch(/hljs-keyword/);
      expect(html).toContain('import os');
    } finally {
      (globalThis as any).hljs = prev;
      clearHighlightCodeCache();
    }
  });
});

describe('VirtualDiff re-paint wiring (source)', () => {
  test('VirtualDiff bumps epoch on language load without wiping cached languages', () => {
    const src = read('src/modal/views/diff/VirtualDiff.tsx');
    expect(src).toMatch(/onHljsLanguagesChanged/);
    expect(src).not.toMatch(/clearHighlightCodeCache\s*\(\s*\)/);
    expect(src).toMatch(/setHljsEpoch/);
    expect(src).toMatch(/prefetchHljsLanguages/);
    expect(src).toMatch(/ensureHljsLanguageForPath/);
    expect(src).toMatch(/hljsEpoch=\{hljsEpoch\}/);
  });

  test('DiffCodeLine passes hljsEpoch through to memoized DiffCodeLineBody', () => {
    const src = read('src/modal/views/diff/VirtualDiffRows.tsx');
    const bodyProps = src.match(
      /type DiffCodeLineBodyProps = \{[\s\S]*?\n\};/
    )?.[0];
    expect(bodyProps).toBeTruthy();
    expect(bodyProps).toMatch(/hljsEpoch:\s*number/);
    const bodyCall = src.match(/<DiffCodeLineBody[\s\S]*?\/>/)?.[0] || '';
    expect(bodyCall).toMatch(/hljsEpoch=\{hljsEpoch\}/);
  });

  test('DiffCodeLine re-highlights memoized DiffCodeLineBody when hljsEpoch increments', async () => {
    const dom = new JSDOM('<!doctype html><div id="host"></div>', {
      pretendToBeVisual: true,
    });
    const globals: Record<string, unknown> = {
      window: dom.window,
      document: dom.window.document,
      HTMLElement: dom.window.HTMLElement,
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    const prevGlobals = new Map(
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
    const prevHljs = (globalThis as any).hljs;
    clearHighlightCodeCache();
    let registered = false;
    (globalThis as any).hljs = {
      getLanguage: (id: string) => (registered && id === 'python' ? {} : undefined),
      registerLanguage: () => {},
      highlight: (text: string) => ({
        value: `<span class="hljs-keyword">${escapeHtml(text)}</span>`,
      }),
    };
    try {
      const { createRoot } = await import('react-dom/client');
      const host = dom.window.document.getElementById('host')!;
      const root = createRoot(host);
      const row = {
        kind: 'diff-line',
        lineType: 'add',
        rowIndex: 0,
        filePath: 'src/app.py',
        oldLine: null,
        newLine: 1,
        code: 'import os',
      };
      const baseProps = {
        row,
        searchRowClass: '',
        isSearchMatch: false,
        isActiveHit: false,
        activeHitForMarks: null,
        occ: 0,
        searchQuery: '',
        selectionOverride: null,
        selecting: false,
        onSelectionStart: undefined,
        onSelectionExtend: undefined,
        onExpandGap: undefined,
        expandBusyKey: null,
        useSyntax: true,
      };
      await act(async () => {
        root.render(
          React.createElement(DiffCodeLine, { ...baseProps, hljsEpoch: 0 })
        );
      });
      const codeElBefore = host.querySelector('code.prp-code');
      expect(codeElBefore?.innerHTML).toBe('import os');

      registered = true;
      await act(async () => {
        root.render(
          React.createElement(DiffCodeLine, { ...baseProps, hljsEpoch: 1 })
        );
      });
      const codeElAfter = host.querySelector('code.prp-code');
      expect(codeElAfter?.innerHTML).toContain('hljs-keyword');
      expect(codeElAfter?.textContent).toBe('import os');

      await act(async () => {
        root.unmount();
      });
    } finally {
      (globalThis as any).hljs = prevHljs;
      clearHighlightCodeCache();
      dom.window.close();
      for (const [k, d] of prevGlobals) {
        if (d) Object.defineProperty(globalThis, k, d);
        else Reflect.deleteProperty(globalThis, k);
      }
    }
  });

  test('highlightCode documents lazy load + plain until grammar ready', () => {
    const src = read('src/modal/components/common/utils.tsx');
    expect(src).toMatch(/ensureHljsLanguage\(langKey\)/);
    expect(src).toMatch(/Grammar still loading or unknown/);
    expect(src).toMatch(/clearHighlightCodeCache/);
  });

  test('hljs-lazy uses chrome.runtime.getURL for ESM chunks under dist/hljs-langs', () => {
    const src = read('src/modal/lib/hljs-lazy.ts');
    expect(src).toMatch(/src\/modal\/dist\/hljs-langs\/\$\{id\}\.js/);
    expect(src).toMatch(/chromeApi\?\.runtime\?\.getURL/);
    expect(src).toMatch(/importLanguageModule/);
  });
});
