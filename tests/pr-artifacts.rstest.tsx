/**
 * Pull Request Artifacts: pure model, REST fetch client, detail store,
 * command palette, search index, sandbox manifest/packaging, and UI viewer.
 */
import React, { act } from 'react';
import { describe, expect, test } from '@rstest/core';
import { JSDOM } from 'jsdom';
import fs from 'node:fs';
import path from 'node:path';
import {
  artifactCommitStatus,
  artifactSearchText,
  buildGithubArtifactsUrl,
  extractArtifactLinkUrl,
  mapPrArtifact,
  mapPrArtifactsList,
  mergeArtifactDetail,
  removeArtifactByNumber,
  sortPrArtifacts,
  type PrArtifact,
} from '../src/modal/lib/pr-artifacts';
import {
  deletePrArtifact,
  fetchPrArtifactDetail,
  fetchPrArtifacts,
  patchPrArtifact,
  putPrArtifact,
} from '../src/fetch/pr-artifacts';
import {
  applyArtifacts,
  createEmptyStore,
  fromAppDetail,
  sideSettledFlags,
  toAppDetail,
} from '../src/modal/lib/detail-store';
import { buildPaletteCommands } from '../src/modal/lib/command-palette-build';
import { buildConversationSearchIndex } from '../src/modal/lib/search-index';
import { formatMessage } from '../src/modal/lib/i18n';
import { LocaleProvider } from '../src/modal/lib/locale-context';
import { ArtifactsViewer } from '../src/modal/views/chrome/ArtifactsViewer';
import { AsideArtifactsList } from '../src/modal/views/conversation/AsideArtifactsList';
import { AsideCompactRail } from '../src/modal/views/conversation/AsideCompactRail';
import { shouldCopyPackagedPath } from '../scripts/package-extension.mjs';

const root = path.join(__dirname, '..');

function jsonRes(body: any, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

describe('pr-artifacts pure model', () => {
  test('maps, deduplicates, and normalizes artifact types and commit status', () => {
    const list = mapPrArtifactsList([
      {
        id: 1,
        number: 1,
        type: 'generic',
        name: 'review-summary',
        body: '## Summary\nLooks good.',
        commit_oid: 'ABCDEF1234567890',
        creator: { login: 'octocat', avatar_url: 'https://example.com/a.png' },
        updated_by_actor: { login: 'monalisa' },
        created_at: '2026-12-15T01:00:00Z',
        updated_at: '2026-12-15T02:00:00Z',
      },
      {
        id: 1,
        number: 1,
        type: 'generic',
        name: 'duplicate-ignored',
        body: 'dup',
      },
      {
        id: 2,
        number: 2,
        type: 'embedded_html',
        name: 'perf-report',
        body: '<div id="app"><h1>98ms</h1><script>window.x=1</script></div>',
        description: 'Lighthouse timings',
        commit_oid: '0000000000000000',
        updated_at: '2026-12-15T03:00:00Z',
      },
      {
        id: 3,
        number: 3,
        type: 'link',
        name: 'figma-spec',
        body: '[Figma](https://figma.com/file/abc)',
        commit_oid: null,
        updated_at: '2026-12-15T01:30:00Z',
      },
    ]);

    expect(list).toHaveLength(3);
    expect(artifactCommitStatus(list[0], 'abcdef1234567890')).toBe('current');
    expect(artifactCommitStatus(list[1], 'abcdef1234567890')).toBe('outdated');
    expect(artifactCommitStatus(list[2], 'abcdef1234567890')).toBe('unpinned');

    // Sort: current → unpinned → outdated
    const sorted = sortPrArtifacts(list, 'abcdef1234567890');
    expect(sorted.map((a) => a.number)).toEqual([1, 3, 2]);

    // Link URL extraction & XSS protocol blocking
    expect(extractArtifactLinkUrl(list[2])).toBe('https://figma.com/file/abc');
    expect(
      extractArtifactLinkUrl({ type: 'link', body: 'javascript:alert(1)' })
    ).toBeNull();
    expect(
      extractArtifactLinkUrl({ type: 'link', body: 'data:text/html,<h1>x</h1>' })
    ).toBeNull();

    // Search text skips raw HTML body on embedded_html
    expect(artifactSearchText(list[0])).toContain('Looks good.');
    expect(artifactSearchText(list[1])).toContain('perf-report');
    expect(artifactSearchText(list[1])).toContain('Lighthouse timings');
    expect(artifactSearchText(list[1])).not.toContain('<script>');
  });

  test('mergeArtifactDetail, removeArtifactByNumber, and buildGithubArtifactsUrl', () => {
    const a1 = mapPrArtifact({ id: 1, number: 1, name: 'a', body: 'v1' })!;
    const a2 = mapPrArtifact({ id: 2, number: 2, name: 'b', body: 'v1' })!;
    const updated = mapPrArtifact({
      id: 1,
      number: 1,
      name: 'a',
      body: 'v2',
      versions: [{ version: 2, name: 'a', body: 'v2', created_at: '2026-12-16T00:00:00Z' }],
    })!;
    const merged = mergeArtifactDetail([a1, a2], updated);
    expect(merged).toHaveLength(2);
    expect(merged[0].body).toBe('v2');
    expect(merged[0].versions).toHaveLength(1);

    const afterReplace = mergeArtifactDetail(
      merged,
      { ...merged[0], body: 'v3', versions: undefined },
      { replaceVersions: true }
    );
    expect(afterReplace[0].versions).toBeUndefined();

    const afterDel = removeArtifactByNumber(merged, 1);
    expect(afterDel.map((a) => a.number)).toEqual([2]);

    expect(buildGithubArtifactsUrl('enif-lee', 'pr-plus', 19)).toBe(
      'https://github.com/enif-lee/pr-plus/pull/19/artifacts'
    );
    expect(
      buildGithubArtifactsUrl(
        'org',
        'repo',
        7,
        'https://ghe.example.com/org/repo/pull/7'
      )
    ).toBe('https://ghe.example.com/org/repo/pull/7/artifacts');
    expect(
      buildGithubArtifactsUrl('org', 'repo', 7, undefined, 'https://ghe.corp.internal')
    ).toBe('https://ghe.corp.internal/org/repo/pull/7/artifacts');
  });
});

describe('pr-artifacts REST fetch client', () => {
  test('fetchPrArtifacts lists artifacts and degrades gracefully on 404/403 or missing token', async () => {
    const calls: string[] = [];
    const okFetch = async (url: string) => {
      calls.push(url);
      return jsonRes([
        { id: 10, number: 1, type: 'generic', name: 'summary', body: 'hi' },
      ]);
    };
    const items = await fetchPrArtifacts('o', 'r', 19, okFetch, 'tok');
    expect(items).toHaveLength(1);
    expect(items[0].name).toBe('summary');
    expect(calls[0]).toContain('/repos/o/r/pulls/19/artifacts?commit_oid=all&per_page=100');

    // No token → skips network, returns []
    expect(await fetchPrArtifacts('o', 'r', 19, okFetch, null)).toEqual([]);

    // 404 (unsupported host/preview) → graceful []
    const notFoundFetch = async () => jsonRes({ message: 'Not Found' }, 404);
    expect(await fetchPrArtifacts('o', 'r', 19, notFoundFetch, 'tok')).toEqual([]);

    // Transient 500 error propagates (does not wipe cached artifacts with [])
    const serverErrFetch = async () => jsonRes({ message: 'Internal Server Error' }, 500);
    await expect(
      fetchPrArtifacts('o', 'r', 19, serverErrFetch, 'tok')
    ).rejects.toThrow();

    // AbortError propagates
    const abortFetch = async () => {
      const e: any = new Error('aborted');
      e.name = 'AbortError';
      throw e;
    };
    await expect(fetchPrArtifacts('o', 'r', 19, abortFetch, 'tok')).rejects.toThrow(
      /aborted/i
    );
  });

  test('fetchPrArtifactDetail, putPrArtifact, patchPrArtifact, deletePrArtifact', async () => {
    const detailFetch = async (url: string) => {
      expect(url).toContain('/repos/o/r/pulls/19/artifacts/7');
      return jsonRes({
        artifact: { id: 42, number: 7, type: 'generic', name: 'tour', body: 'v2' },
        versions: [
          { version: 2, name: 'tour', body: 'v2', commit_oid: 'bbb', created_at: '2026-12-16T02:00:00Z' },
          { version: 1, name: 'tour', body: 'v1', commit_oid: 'aaa', created_at: '2026-12-16T01:00:00Z' },
        ],
        has_next_page: false,
      });
    };
    const d = await fetchPrArtifactDetail('o', 'r', 19, 7, detailFetch, 'tok');
    expect(d.artifact?.number).toBe(7);
    expect(d.versions).toHaveLength(2);
    expect(d.hasNextPage).toBe(false);

    let lastReq: any = null;
    const writeFetch = async (url: string, init: any) => {
      lastReq = { url, method: init.method, body: init.body ? JSON.parse(init.body) : null };
      if (init.method === 'DELETE') return jsonRes(null, 204);
      return jsonRes({
        id: 50,
        number: 8,
        type: lastReq.body?.type || 'generic',
        name: 'demo-report',
        body: lastReq.body?.body || 'x',
        commit_oid: lastReq.body?.commit_oid || null,
      });
    };

    await expect(
      putPrArtifact('o', 'r', 19, { name: '..', body: 'x', type: 'generic' }, writeFetch, 'tok')
    ).rejects.toThrow(/\.\./);

    const created = await putPrArtifact(
      'o',
      'r',
      19,
      { name: 'demo-report', body: '<h1>Hi</h1>', type: 'embedded_html', commitOid: 'abc1234' },
      writeFetch,
      'tok'
    );
    expect(lastReq.method).toBe('PUT');
    expect(lastReq.url).toContain('/pulls/19/artifacts/demo-report');
    expect(lastReq.body).toEqual({
      body: '<h1>Hi</h1>',
      type: 'embedded_html',
      commit_oid: 'abc1234',
    });
    expect(created?.type).toBe('embedded_html');

    const patched = await patchPrArtifact(
      'o',
      'r',
      19,
      8,
      { body: 'updated', commitOid: 'def5678' },
      writeFetch,
      'tok'
    );
    expect(lastReq.method).toBe('PATCH');
    expect(lastReq.url).toContain('/pulls/19/artifacts/8');
    expect(patched?.body).toBe('updated');

    const del = await deletePrArtifact('o', 'r', 19, 8, writeFetch, 'tok');
    expect(lastReq.method).toBe('DELETE');
    expect(del.deleted).toBe(true);
  });
});

describe('detail-store, command palette, search index, i18n, and packaging', () => {
  test('detail-store persists and settles artifacts slice', () => {
    const s = createEmptyStore();
    expect(sideSettledFlags(s).artifacts).toBe(false);
    const art = mapPrArtifact({ id: 1, number: 1, name: 'a', body: 'hello' })!;
    applyArtifacts(s, [art], { settled: true });
    expect(sideSettledFlags(s).artifacts).toBe(true);
    const flat = toAppDetail(s);
    expect(flat?.artifacts).toHaveLength(1);
    expect(flat?._sideSettled?.artifacts).toBe(true);

    const rehydrated = fromAppDetail(flat);
    expect(toAppDetail(rehydrated)?.artifacts).toHaveLength(1);
  });

  test('command palette exposes open-artifacts & items when present, new-artifact always', () => {
    const emptyCmds = buildPaletteCommands(
      { owner: 'o', repo: 'r', number: 1, state: 'open', artifacts: [] },
      { layoutMode: 'centered', locale: 'en' }
    );
    expect(emptyCmds.some((c: any) => c.id === 'open-artifacts')).toBe(false);
    expect(emptyCmds.some((c: any) => c.id === 'new-artifact')).toBe(true);

    const withArts = buildPaletteCommands(
      {
        owner: 'o',
        repo: 'r',
        number: 1,
        state: 'open',
        artifacts: [
          mapPrArtifact({ id: 1, number: 3, name: 'ui-diff', type: 'embedded_html', body: '<div>x</div>' }),
        ],
      },
      { layoutMode: 'centered', locale: 'en' }
    );
    expect(withArts.some((c: any) => c.id === 'open-artifacts')).toBe(true);
    expect(withArts.some((c: any) => c.id === 'artifact-item-3' && c.title === 'ui-diff')).toBe(true);
  });

  test('buildConversationSearchIndex indexes markdown artifacts and skips HTML markup', () => {
    const docs = buildConversationSearchIndex({
      body: 'PR description',
      artifacts: [
        mapPrArtifact({ id: 1, number: 1, type: 'generic', name: 'perf', body: 'Latency dropped 40ms' }),
        mapPrArtifact({ id: 2, number: 2, type: 'embedded_html', name: 'chart', description: 'Bundle chart', body: '<script>SECRET_TAG</script>' }),
      ],
    });
    const a1 = docs.find((d: any) => d.anchorId === 'artifact:1');
    const a2 = docs.find((d: any) => d.anchorId === 'artifact:2');
    expect(a1?.text).toContain('Latency dropped 40ms');
    expect(a2?.text).toContain('Bundle chart');
    expect(a2?.text).not.toContain('SECRET_TAG');
  });

  test('i18n catalogs include artifact keys across en, ko, ja, zh_CN', () => {
    const keys = [
      'meta_artifacts',
      'artifacts_open_viewer',
      'artifacts_status_current',
      'artifacts_sandbox_note',
      'palette_sec_artifacts',
      'palette_cmd_open_artifacts',
      'palette_cmd_new_artifact',
    ];
    for (const locale of ['en', 'ko', 'ja', 'zh_CN']) {
      for (const k of keys) {
        const msg = formatMessage(k, locale);
        expect(msg).not.toBe(k);
        expect(msg.length).toBeGreaterThan(0);
      }
    }
  });

  test('manifest declares MV3 sandbox page and package-extension ships it', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(root, 'manifest.json'), 'utf8')
    );
    expect(manifest.sandbox?.pages).toContain('src/shell/artifact-sandbox.html');
    expect(manifest.content_security_policy?.sandbox).toMatch(/sandbox allow-scripts/);
    expect(fs.existsSync(path.join(root, 'src/shell/artifact-sandbox.html'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'src/shell/artifact-sandbox.js'))).toBe(true);
    expect(shouldCopyPackagedPath('src/shell/artifact-sandbox.html')).toBe(true);
    expect(shouldCopyPackagedPath('src/shell/artifact-sandbox.js')).toBe(true);
  });
});

describe('Artifacts UI components runtime behavior', () => {
  async function withDom(run: (dom: JSDOM, createRoot: any) => Promise<void>) {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      pretendToBeVisual: true,
    });
    const prev = {
      window: (globalThis as any).window,
      document: (globalThis as any).document,
      Node: (globalThis as any).Node,
      HTMLElement: (globalThis as any).HTMLElement,
      IS_REACT_ACT_ENVIRONMENT: (globalThis as any).IS_REACT_ACT_ENVIRONMENT,
    };
    (globalThis as any).window = dom.window;
    (globalThis as any).document = dom.window.document;
    (globalThis as any).Node = dom.window.Node;
    (globalThis as any).HTMLElement = dom.window.HTMLElement;
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const { createRoot } = await import('react-dom/client');
    try {
      await run(dom, createRoot);
    } finally {
      dom.window.close();
      Object.assign(globalThis, prev);
    }
  }

  test('ArtifactsViewer renders Markdown, sandboxed HTML, link validation, versions, and edit/delete', async () => {
    const sample: PrArtifact[] = [
      mapPrArtifact({
        id: 1,
        number: 1,
        type: 'generic',
        name: 'code-tour',
        body: '## Tour\nCheck this line.',
        commit_oid: 'abc1234',
        creator: { login: 'alice' },
      })!,
      mapPrArtifact({
        id: 2,
        number: 2,
        type: 'embedded_html',
        name: 'ui-compare',
        body: '<div>Interactive report</div>',
        commit_oid: 'old9999',
      })!,
      mapPrArtifact({
        id: 3,
        number: 3,
        type: 'link',
        name: 'bad-link',
        body: 'javascript:alert(1)',
      })!,
    ];

    await withDom(async (dom, createRoot) => {
      const container = dom.window.document.getElementById('root')!;
      const rootEl = createRoot(container);
      let selected: number | null = 1;
      const patched: any[] = [];
      let deletedNum: number | null = null;

      const renderViewer = () => {
        act(() => {
          rootEl.render(
            React.createElement(
              LocaleProvider,
              { locale: 'en' },
              React.createElement(ArtifactsViewer, {
                open: true,
                detail: { owner: 'o', repo: 'r', number: 19, headSha: 'abc1234' },
                artifacts: sample,
                activeArtifactNumber: selected,
                onSelectArtifact: (n) => {
                  selected = n;
                },
                onClose: () => {},
                onFetchArtifactDetail: async (id) => ({
                  artifact: sample[0],
                  versions: [
                    { version: 2, name: 'code-tour', body: '## Tour\nCheck this line.', commitOid: 'abc1234', actorLogin: 'alice', actorAvatarUrl: null, createdAt: '2026-12-16T02:00:00Z' },
                    { version: 1, name: 'code-tour', body: '## Old v1 body', commitOid: '0000000', actorLogin: 'alice', actorAvatarUrl: null, createdAt: '2026-12-16T01:00:00Z' },
                  ],
                  hasNextPage: false,
                }),
                onDeleteArtifact: async (n) => {
                  deletedNum = n;
                  return { deleted: true, number: n };
                },
                onPatchDetail: (p) => patched.push(p),
              })
            )
          );
        });
      };

      renderViewer();
      await act(async () => {
        await Promise.resolve();
      });

      const doc = dom.window.document;
      expect(doc.querySelector('[data-prp-artifacts-viewer="1"]')).not.toBeNull();
      expect(doc.querySelector('[data-prp-artifact-commit-status="current"]')).not.toBeNull();
      expect(doc.querySelector('[data-prp-artifact-md="1"]')?.textContent).toContain('Check this line.');

      // Switch to Source tab
      act(() => {
        (doc.querySelector('[data-prp-artifact-tab="source"]') as HTMLButtonElement).click();
      });
      expect(doc.querySelector('[data-prp-artifact-source="1"]')?.textContent).toContain('## Tour');

      // Switch to HTML artifact preview
      selected = 2;
      renderViewer();
      act(() => {
        (doc.querySelector('[data-prp-artifact-tab="preview"]') as HTMLButtonElement).click();
      });
      const iframe = doc.querySelector('[data-prp-artifact-iframe]') as HTMLIFrameElement;
      expect(iframe).not.toBeNull();
      expect(iframe.getAttribute('sandbox')).toBe('');
      expect(doc.querySelector('[data-prp-artifact-commit-status="outdated"]')).not.toBeNull();

      // Switch to bad link artifact → blocked
      selected = 3;
      renderViewer();
      expect(doc.querySelector('[data-prp-artifact-link-card="1"] a')).toBeNull();

      // Delete confirmation flow
      act(() => {
        (doc.querySelector('[data-prp-artifact-delete="1"]') as HTMLButtonElement).click();
      });
      await act(async () => {
        (doc.querySelector('[data-prp-artifact-delete-confirm="1"]') as HTMLButtonElement).click();
        await Promise.resolve();
      });
      expect(deletedNum).toBe(3);
      expect(patched.some((p) => Array.isArray(p.artifacts) && p.artifacts.length === 2)).toBe(true);

      act(() => {
        rootEl.unmount();
      });
    });
  });

  test('AsideArtifactsList and AsideCompactRail hide when empty and open viewer on click', async () => {
    const art = mapPrArtifact({ id: 1, number: 4, type: 'plan', name: 'impl-plan', body: 'steps', commit_oid: 'abc' })!;
    await withDom(async (dom, createRoot) => {
      const container = dom.window.document.getElementById('root')!;
      const rootEl = createRoot(container);
      let openedNum: number | null | undefined;

      // Empty compact rail omits artifacts section
      act(() => {
        rootEl.render(
          React.createElement(
            LocaleProvider,
            { locale: 'en' },
            React.createElement(AsideCompactRail, { detail: { artifacts: [] } })
          )
        );
      });
      expect(container.querySelector('[data-prp-compact-artifacts="1"]')).toBeNull();

      // Populated compact rail + aside list open viewer on click
      act(() => {
        rootEl.render(
          React.createElement(
            LocaleProvider,
            { locale: 'en' },
            React.createElement(
              React.Fragment,
              null,
              React.createElement(AsideCompactRail, {
                detail: { artifacts: [art] },
                onOpenArtifacts: (n) => {
                  openedNum = n;
                },
              }),
              React.createElement(AsideArtifactsList, {
                artifacts: [art],
                headSha: 'abc',
                onOpenArtifact: (n) => {
                  openedNum = n;
                },
              })
            )
          )
        );
      });
      expect(container.querySelector('[data-prp-compact-artifacts="1"]')).not.toBeNull();
      act(() => {
        (container.querySelector('[data-prp-artifact-item="4"]') as HTMLButtonElement).click();
      });
      expect(openedNum).toBe(4);

      act(() => {
        rootEl.unmount();
      });
    });
  });
});
