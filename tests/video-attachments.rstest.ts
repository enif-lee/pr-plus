import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { marked } from 'marked';
import { describe, expect, test } from '@rstest/core';
import {
  buildAttachmentMarkdown,
  guessContentType,
  isGithubImageAttachment,
  isGithubUserAssetApiSupported,
  isGithubUserAssetUrl,
  isGithubVideoAttachment,
  uploadGithubCommentAttachment,
  usesGithubCommentAttachment,
} from '../src/modal/lib/composer-attach';
import {
  embedGithubVideoAttachments,
  isGithubVideoAttachmentUrl,
} from '../src/modal/lib/ui-polish';
import { MarkdownView } from '../src/modal/components/common/MarkdownView';
import { clearRepoNumericIdCache, uploadCommentAttachment } from '../src/fetch/viewer';
import { githubUserAssetUploadUrl } from '../src/fetch/http';
import { extractRateLimitHost } from '../src/modal/lib/rate-limit';
import { installSideActions } from '../src/modal/commands/side-actions';

const asset =
  'https://github.com/user-attachments/assets/e86edbec-4305-42e1-9a9e-10dbf6b505c4';

describe('GitHub comment video attachments', () => {
  test('MP4/MOV/WebM uploads use GitHub native bare-URL markdown', () => {
    expect(isGithubVideoAttachment('clip.mov', 'video/quicktime')).toBe(true);
    expect(isGithubVideoAttachment('clip.mp4', 'video/mp4')).toBe(true);
    expect(isGithubVideoAttachment('clip.webm', 'video/webm')).toBe(true);
    expect(buildAttachmentMarkdown('clip.mov', asset)).toBe(`\n${asset}\n`);
    expect(buildAttachmentMarkdown('clip.webm', asset)).toBe(`\n${asset}\n`);
    expect(
      buildAttachmentMarkdown('recording', asset, { isVideo: true })
    ).toBe(`\n${asset}\n`);
    expect(guessContentType('clip.mov')).toBe('video/quicktime');
    expect(guessContentType('clip.mp4')).toBe('video/mp4');
    expect(guessContentType('clip.webm')).toBe('video/webm');
    expect(isGithubUserAssetApiSupported('clip.webm', 'video/webm')).toBe(true);
    expect(isGithubUserAssetApiSupported('shot.bmp', 'image/bmp')).toBe(false);
    expect(isGithubUserAssetApiSupported('notes.pdf', 'application/pdf')).toBe(false);
    expect(isGithubUserAssetUrl(asset)).toBe(true);
    expect(
      isGithubUserAssetUrl(
        'https://acme.ghe.com/user-attachments/assets/e86edbec-4305-42e1-9a9e-10dbf6b505c4'
      )
    ).toBe(true);
  });

  test('images use native comment attachments, not git Contents', () => {
    expect(isGithubImageAttachment('shot.png', 'image/png')).toBe(true);
    expect(isGithubImageAttachment('image.png', '')).toBe(true);
    expect(isGithubImageAttachment('', 'image/png')).toBe(true);
    expect(isGithubImageAttachment('notes.pdf', 'application/pdf')).toBe(false);
    expect(usesGithubCommentAttachment('shot.png', 'image/png')).toBe(true);
    expect(usesGithubCommentAttachment('clip.mp4', 'video/mp4')).toBe(true);
    expect(usesGithubCommentAttachment('notes.pdf', 'application/pdf')).toBe(
      false
    );
    expect(buildAttachmentMarkdown('shot.png', asset)).toBe(
      `![shot.png](${asset})`
    );
  });

  test('standalone GitHub asset autolink renders as a video player', () => {
    const html = `<p><a href="${asset}">${asset}</a></p>`;
    const rendered = embedGithubVideoAttachments(html);
    expect(isGithubVideoAttachmentUrl(asset)).toBe(true);
    expect(rendered).toContain('<video class="prp-md-video"');
    expect(rendered).toContain(`src="${asset}"`);
    expect(rendered).toContain('controls muted playsinline preload="metadata"');
  });

  test('linked prose and non-GitHub attachments remain links', () => {
    expect(
      embedGithubVideoAttachments(
        `<p>Video: <a href="${asset}">${asset}</a></p>`
      )
    ).not.toContain('<video');
    expect(
      embedGithubVideoAttachments(
        '<p><a href="https://example.com/a.mp4">https://example.com/a.mp4</a></p>'
      )
    ).not.toContain('<video');
  });

  test('keeps the same video element across rerenders and virtual unmounts', async () => {
    const dom = new JSDOM(
      '<div id="prp-modal-host"><div class="prp-overlay"><div id="root"></div></div></div>'
    );
    const originalGlobals = {
      window: (globalThis as any).window,
      document: globalThis.document,
      Element: (globalThis as any).Element,
      HTMLElement: (globalThis as any).HTMLElement,
      MutationObserver: (globalThis as any).MutationObserver,
      marked: (globalThis as any).marked,
      DOMPurify: (globalThis as any).DOMPurify,
      actEnvironment: (globalThis as any).IS_REACT_ACT_ENVIRONMENT,
    };
    const host = dom.window.document.querySelector('#root')!;
    let root: ReturnType<typeof createRoot> | null = null;
    try {
      (globalThis as any).window = dom.window;
      (globalThis as any).document = dom.window.document;
      (globalThis as any).Element = dom.window.Element;
      (globalThis as any).HTMLElement = dom.window.HTMLElement;
      (globalThis as any).MutationObserver = dom.window.MutationObserver;
      (globalThis as any).marked = marked;
      (globalThis as any).DOMPurify = { sanitize: (html: string) => html };
      (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
      root = createRoot(host);

      await act(async () => {
        root!.render(
          React.createElement(MarkdownView, {
            source: `test\n\n${asset}`,
            actionBusy: false,
          })
        );
      });
      const first = host.querySelector('video.prp-md-video');
      expect(first).not.toBeNull();

      await act(async () => {
        root!.render(
          React.createElement(MarkdownView, {
            source: `test\n\n${asset}`,
            actionBusy: true,
          })
        );
      });
      expect(host.querySelector('video.prp-md-video')).toBe(first);

      await act(async () => root!.unmount());
      root = null;
      expect(first!.isConnected).toBe(true);
      expect(first!.parentElement?.matches('.prp-video-element-cache')).toBe(
        true
      );

      root = createRoot(host);
      await act(async () => {
        root!.render(
          React.createElement(MarkdownView, {
            source: `test\n\n${asset}`,
          })
        );
      });
      expect(host.querySelector('video.prp-md-video')).toBe(first);
    } finally {
      if (root) await act(async () => root!.unmount());
      dom.window.document.querySelector('#prp-modal-host')?.replaceChildren();
      await new Promise((resolve) => dom.window.setTimeout(resolve, 0));
      Object.assign(globalThis as any, {
        window: originalGlobals.window,
        document: originalGlobals.document,
        Element: originalGlobals.Element,
        HTMLElement: originalGlobals.HTMLElement,
        MutationObserver: originalGlobals.MutationObserver,
        marked: originalGlobals.marked,
        DOMPurify: originalGlobals.DOMPurify,
        IS_REACT_ACT_ENVIRONMENT: originalGlobals.actEnvironment,
      });
      dom.window.close();
    }
  });

  test('uploads through GitHub policy, storage, and completion endpoints', async () => {
    const dom = new JSDOM();
    const originalDocument = globalThis.document;
    const originalDomParser = globalThis.DOMParser;
    const originalFetch = globalThis.fetch;
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const responses = [
      new Response(`
        <file-attachment data-upload-policy-url="/upload/policies/assets" data-upload-repository-id="42">
          <input class="js-data-upload-policy-url-csrf" value="policy-token">
        </file-attachment>`),
      Response.json({
        upload_url: 'https://uploads.github.test/storage',
        form: { key: 'asset-key' },
        header: {},
        asset_upload_url: '/upload/assets/1',
        asset_upload_authenticity_token: 'completion-token',
      }),
      new Response(null, {
        status: 204,
        headers: { 'X-Digest-Sha256': 'digest' },
      }),
      Response.json({ href: asset }),
    ];
    try {
      (globalThis as any).document = dom.window.document;
      (globalThis as any).DOMParser = dom.window.DOMParser;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init });
        return responses.shift()!;
      }) as typeof fetch;

      const href = await uploadGithubCommentAttachment(
        new File(['video'], 'clip.mp4', { type: 'video/mp4' }),
        { owner: 'enif-lee', repo: 'pr-plus', number: 1 }
      );

      expect(href).toBe(asset);
      expect(calls.map(({ url }) => url)).toEqual([
        '/enif-lee/pr-plus/pull/1',
        '/upload/policies/assets',
        'https://uploads.github.test/storage',
        '/upload/assets/1',
      ]);
      expect(calls.map(({ init }) => init?.method || 'GET')).toEqual([
        'GET',
        'POST',
        'POST',
        'PUT',
      ]);
      expect((calls[1].init?.body as FormData).get('content_type')).toBe(
        'video/mp4'
      );

      calls.length = 0;
      responses.push(
        new Response(`
        <file-attachment data-upload-policy-url="/upload/policies/assets" data-upload-repository-id="42">
          <input class="js-data-upload-policy-url-csrf" value="policy-token">
        </file-attachment>`),
        Response.json({
          upload_url: 'https://uploads.github.test/storage',
          form: { key: 'asset-key' },
          header: {},
          asset_upload_url: '/upload/assets/2',
          asset_upload_authenticity_token: 'completion-token',
        }),
        new Response(null, { status: 204 }),
        Response.json({ href: asset })
      );
      const imageHref = await uploadGithubCommentAttachment(
        new File(['png'], 'shot.png', { type: 'image/png' }),
        { owner: 'enif-lee', repo: 'pr-plus', number: 1 }
      );
      expect(imageHref).toBe(asset);
      expect((calls[1].init?.body as FormData).get('content_type')).toBe(
        'image/png'
      );
    } finally {
      (globalThis as any).document = originalDocument;
      (globalThis as any).DOMParser = originalDomParser;
      globalThis.fetch = originalFetch;
      dom.window.close();
    }
  });
});

describe('composer image upload wiring', () => {
  test('side-actions routes images through native comment attachments', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const src = fs.readFileSync(
      path.resolve(__dirname, '../src/modal/commands/side-actions.ts'),
      'utf8'
    );
    expect(src).toMatch(/usesGithubCommentAttachment/);
    expect(src).toMatch(/uploadCommentAttachment/);
    expect(src).toMatch(/uploadGithubCommentAttachment/);
    expect(src).not.toMatch(/isGithubVideoAttachment\(name/);
  });

  test('uploadCommentAttachment posts raw bytes with token to uploads.github.com and normalizes clipboard filenames', async () => {
    const calls: Array<{ url: string; init?: any }> = [];
    const customFetch = async (url: string, init?: any) => {
      calls.push({ url: String(url), init });
      return {
        ok: true,
        status: 201,
        headers: { get: () => null },
        json: async () => ({ url: asset }),
      };
    };

    const res = await uploadCommentAttachment(
      'enif-lee',
      'pr-plus',
      {
        name: 'clipboard-shot',
        contentType: 'image/png',
        contentBase64: Buffer.from('png-bytes').toString('base64'),
        repositoryId: 98765,
      },
      customFetch,
      'ghp_testtoken'
    );

    expect(res).toEqual({ url: asset });
    expect(calls).toHaveLength(1);
    const parsed = new URL(calls[0].url);
    expect(`${parsed.origin}${parsed.pathname}`).toBe(
      'https://uploads.github.com/user-attachments/assets'
    );
    expect(parsed.searchParams.get('name')).toBe('clipboard-shot.png');
    expect(parsed.searchParams.get('content_type')).toBe('image/png');
    expect(parsed.searchParams.get('repository_id')).toBe('98765');
    expect(calls[0].init?.method).toBe('POST');
    expect(calls[0].init?.headers?.Authorization).toMatch(/ghp_testtoken/);
    expect(calls[0].init?.headers?.['Content-Type']).toBe('application/octet-stream');
    expect(calls[0].init?.body).toBeInstanceOf(Uint8Array);
    expect(Buffer.from(calls[0].init.body).toString()).toBe('png-bytes');
  });

  test('uploadCommentAttachment resolves and caches numeric repository_id when omitted', async () => {
    const urls: string[] = [];
    const customFetch = async (url: string) => {
      urls.push(String(url));
      if (String(url).includes('/repos/')) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({ id: 55501 }),
        };
      }
      return {
        ok: true,
        status: 201,
        headers: { get: () => null },
        json: async () => ({ url: asset }),
      };
    };

    const b64 = Buffer.from('img').toString('base64');
    await uploadCommentAttachment(
      'cache-org',
      'cache-repo',
      { name: 'a.png', contentType: 'image/png', contentBase64: b64 },
      customFetch,
      'tok'
    );
    await uploadCommentAttachment(
      'cache-org',
      'cache-repo',
      { name: 'b.png', contentType: 'image/png', contentBase64: b64 },
      customFetch,
      'tok'
    );

    // First call resolves /repos/cache-org/cache-repo once; second reuses cached id 55501.
    expect(urls.filter((u) => u.includes('/repos/cache-org/cache-repo'))).toHaveLength(1);
    const uploads = urls.filter((u) => u.includes('/user-attachments/assets'));
    expect(uploads).toHaveLength(2);
    expect(new URL(uploads[1]).searchParams.get('repository_id')).toBe('55501');
  });

  test('uploadCommentAttachment supports GHE Cloud (*.ghe.com), rejects GHES, and normalizes upload rate-limit host', async () => {
    const gheCloudCtx = {
      kind: 'ghe-cloud',
      webHost: 'acme.ghe.com',
      webOrigin: 'https://acme.ghe.com',
      restBase: 'https://api.acme.ghe.com',
      graphqlUrl: 'https://api.acme.ghe.com/graphql',
    };
    const ghesCtx = {
      kind: 'ghes',
      webHost: 'git.corp.local',
      webOrigin: 'https://git.corp.local',
      restBase: 'https://git.corp.local/api/v3',
      graphqlUrl: 'https://git.corp.local/api/graphql',
    };

    expect(githubUserAssetUploadUrl(gheCloudCtx)).toBe(
      'https://uploads.acme.ghe.com/user-attachments/assets'
    );
    expect(githubUserAssetUploadUrl('uploads.acme.ghe.com')).toBe(
      'https://uploads.acme.ghe.com/user-attachments/assets'
    );
    expect(githubUserAssetUploadUrl('ghe.com')).toBeNull();
    expect(githubUserAssetUploadUrl('git.corp.local')).toBeNull();
    expect(githubUserAssetUploadUrl(ghesCtx)).toBeNull();
    expect(
      extractRateLimitHost('https://uploads.acme.ghe.com/user-attachments/assets')
    ).toBe('acme.ghe.com');
    expect(
      isGithubUserAssetUrl(
        'https://git.corp.local/user-attachments/assets/11111111-2222-3333-4444-555555555555',
        'https://git.corp.local'
      )
    ).toBe(true);
    expect(
      isGithubUserAssetUrl('https://-.ghe.com/user-attachments/assets/abc')
    ).toBe(false);

    const gheAsset =
      'https://acme.ghe.com/user-attachments/assets/11111111-2222-3333-4444-555555555555';
    const seenUrls: string[] = [];
    const customFetch = async (url: string) => {
      seenUrls.push(String(url));
      return {
        ok: true,
        status: 201,
        headers: { get: () => null },
        json: async () => ({ url: gheAsset }),
      };
    };

    const res = await uploadCommentAttachment(
      'acme',
      'app',
      {
        name: 'demo.webm',
        contentType: 'video/webm',
        contentBase64: Buffer.from('webm').toString('base64'),
        repositoryId: 77,
      },
      customFetch,
      'tok',
      gheCloudCtx
    );
    expect(res.url).toBe(gheAsset);
    expect(seenUrls[0]).toMatch(/^https:\/\/uploads\.acme\.ghe\.com\/user-attachments\/assets\?/);
    expect(isGithubVideoAttachmentUrl(gheAsset)).toBe(true);
    expect(
      embedGithubVideoAttachments(`<p><a href="${gheAsset}">${gheAsset}</a></p>`)
    ).toContain('<video class="prp-md-video"');

    await expect(
      uploadCommentAttachment(
        'corp',
        'app',
        {
          name: 'shot.png',
          contentType: 'image/png',
          contentBase64: Buffer.from('png').toString('base64'),
          repositoryId: 77,
        },
        customFetch,
        'tok',
        ghesCtx
      )
    ).rejects.toThrow(/Enterprise Server/i);
  });

  test('side-actions prefers direct API upload, falls back on 404 on GitHub origin, and surfaces errors on 429 or Linear origin', async () => {
    const prevFetchApi = (globalThis as any).PRTreeFetch;
    const dom = new JSDOM('<!doctype html><html><body></body></html>', {
      url: 'https://github.com/enif-lee/pr-plus/pull/19',
    });
    const originalWindow = (globalThis as any).window;
    const originalDocument = globalThis.document;
    const originalDomParser = globalThis.DOMParser;
    const originalFetch = globalThis.fetch;

    try {
      (globalThis as any).window = dom.window;
      // 1) Direct API succeeds (works even without same-origin GitHub page DOM, e.g. Linear overlay)
      const directCalls: any[] = [];
      (globalThis as any).PRTreeFetch = {
        uploadCommentAttachment: async (owner: string, repo: string, payload: any) => {
          directCalls.push({ owner, repo, payload });
          return { url: asset };
        },
      };
      const actions = installSideActions({
        detail: {
          owner: 'enif-lee',
          repo: 'pr-plus',
          number: 19,
          repoId: 4242,
          htmlUrl: 'https://github.com/enif-lee/pr-plus/pull/19',
        },
      });
      const file = new File(['hello'], 'shot.png', { type: 'image/png' });
      const directUrl = await actions.onUploadFile({ file, name: 'shot.png', type: 'image/png' });
      expect(directUrl).toBe(asset);
      expect(directCalls).toHaveLength(1);
      expect(directCalls[0].payload.repositoryId).toBe(4242);

      // 2) Direct API fails with 404 (e.g. read-only repo) on github.com → falls back to session 4-step upload
      (globalThis as any).document = dom.window.document;
      (globalThis as any).DOMParser = dom.window.DOMParser;
      const fallbackAsset =
        'https://github.com/user-attachments/assets/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
      const sessionResponses = [
        new Response(`
          <file-attachment data-upload-policy-url="/upload/policies/assets" data-upload-repository-id="4242">
            <input class="js-data-upload-policy-url-csrf" value="csrf-tok">
          </file-attachment>`),
        Response.json({
          upload_url: 'https://uploads.github.test/storage',
          form: { key: 'k' },
          header: {},
          asset_upload_url: '/upload/assets/9',
          asset_upload_authenticity_token: 'done-tok',
        }),
        new Response(null, { status: 204 }),
        Response.json({ href: fallbackAsset }),
      ];
      let sessionFetchCount = 0;
      globalThis.fetch = (async () => {
        sessionFetchCount += 1;
        return sessionResponses.shift()!;
      }) as typeof fetch;
      (globalThis as any).PRTreeFetch = {
        uploadCommentAttachment: async () => {
          const err: any = new Error('Not Found');
          err.status = 404;
          throw err;
        },
      };
      const fallbackUrl = await actions.onUploadFile({ file, name: 'shot.png', type: 'image/png' });
      expect(fallbackUrl).toBe(fallbackAsset);
      expect(sessionFetchCount).toBe(4);

      // 3) 429 rate-limit error must NOT fall back to session upload
      sessionFetchCount = 0;
      (globalThis as any).PRTreeFetch = {
        uploadCommentAttachment: async () => {
          const err: any = new Error('Rate limit exceeded');
          err.status = 429;
          throw err;
        },
      };
      await expect(
        actions.onUploadFile({ file, name: 'shot.png', type: 'image/png' })
      ).rejects.toThrow(/Rate limit/i);
      expect(sessionFetchCount).toBe(0);

      // 4) Non-GitHub origin (e.g. Linear overlay) must NOT attempt relative session fetch
      const linearDom = new JSDOM('<!doctype html><html><body></body></html>', {
        url: 'https://linear.app/mornica/issue/PRP-2',
      });
      (globalThis as any).window = linearDom.window;
      (globalThis as any).PRTreeFetch = {
        uploadCommentAttachment: async () => {
          const err: any = new Error('GitHub attachment upload failed (404): Not Found');
          err.status = 404;
          throw err;
        },
      };
      await expect(
        actions.onUploadFile({ file, name: 'shot.png', type: 'image/png' })
      ).rejects.toThrow(/404/);
      expect(sessionFetchCount).toBe(0);
      linearDom.window.close();
    } finally {
      (globalThis as any).PRTreeFetch = prevFetchApi;
      (globalThis as any).window = originalWindow;
      (globalThis as any).document = originalDocument;
      (globalThis as any).DOMParser = originalDomParser;
      globalThis.fetch = originalFetch;
      dom.window.close();
    }
  });

  test('uploadCommentAttachment normalizes stemless dotfile names and evicts repoId cache on 404 / clearRepoNumericIdCache', async () => {
    clearRepoNumericIdCache();
    let repoLookups = 0;
    let uploadCalls = 0;
    let lastUploadUrl = '';
    const customFetch = async (url: string) => {
      const u = String(url);
      if (u.includes('/repos/evict-org/evict-repo')) {
        repoLookups += 1;
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({ id: 88800 + repoLookups }),
        };
      }
      uploadCalls += 1;
      lastUploadUrl = u;
      if (uploadCalls === 1) {
        return {
          ok: false,
          status: 404,
          headers: { get: () => null },
          json: async () => ({ message: 'Not Found' }),
        };
      }
      return {
        ok: true,
        status: 201,
        headers: { get: () => null },
        json: async () => ({ url: asset }),
      };
    };

    const b64 = Buffer.from('img').toString('base64');
    // 1st upload fails 404 → evicts cached repoId 88801
    await expect(
      uploadCommentAttachment(
        'evict-org',
        'evict-repo',
        { name: '.png', contentType: 'image/png', contentBase64: b64 },
        customFetch,
        'tok'
      )
    ).rejects.toThrow(/404/);
    expect(new URL(lastUploadUrl).searchParams.get('name')).toBe('attachment.png');

    // 2nd upload re-fetches /repos/... (not stale 88801) and succeeds
    const ok = await uploadCommentAttachment(
      'evict-org',
      'evict-repo',
      { name: '.png', contentType: 'image/png', contentBase64: b64 },
      customFetch,
      'tok'
    );
    expect(ok.url).toBe(asset);
    expect(repoLookups).toBe(2);
    expect(new URL(lastUploadUrl).searchParams.get('repository_id')).toBe('88802');

    // clearRepoNumericIdCache forces fresh lookup
    clearRepoNumericIdCache();
    await uploadCommentAttachment(
      'evict-org',
      'evict-repo',
      { name: 'ok.png', contentType: 'image/png', contentBase64: b64 },
      customFetch,
      'tok'
    );
    expect(repoLookups).toBe(3);
  });
});
