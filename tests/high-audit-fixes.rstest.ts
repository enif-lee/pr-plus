/**
 * Regression tests for all 13 High-severity performance, data consistency,
 * and cache consistency fixes (H1-H13).
 */
import { describe, expect, test } from '@rstest/core';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';

import { createDetailIdb, sanitizeDetailForCache } from '../src/modal/lib/detail-idb';
import { createPersistedDetailCache } from '../src/modal/lib/detail-cache';
import {
  clearExpiredRateDisables,
  emptyRateLimitState,
  extractRateLimitHost,
  shouldAllowGithubRequest,
  withRateLimit429,
  withRateLimitEndpointPayload,
  withRateLimitSnapshot,
} from '../src/modal/lib/rate-limit';
import {
  applyComments,
  createEmptyStore,
  fromAppDetail,
  toAppDetail,
} from '../src/modal/lib/detail-store';
import {
  activeFetchControllers,
  beginTrackedFetch,
  cancelAllTrackedFetches,
  endTrackedFetch,
} from '../src/background/sw-rate-limit';
import {
  buildCommentsListUrl,
  mergeCommentsById,
} from '../src/modal/lib/comments-page';
import {
  fetchPrCommentsPage,
  fetchPrReviews,
  fetchPrTimelineEvents,
  resolvePrMergeability,
} from '../src/fetch/detail-sides-comments';
import { replyToReviewComment } from '../src/fetch/mutations-comments';
import { deleteIssueSubscription } from '../src/fetch/viewer';
import { fetchPrDevelopment } from '../src/fetch/detail-sides-files';
import { fetchPrDetail } from '../src/fetch/pr-detail';
import { fetchPullReviewThreads } from '../src/fetch/review-threads-bulk';
import { fetchViewerPendingReviewComments } from '../src/fetch/pending-review';

const root = resolve(__dirname, '..');

/**
 * Minimal in-memory IndexedDB factory supporting indexes, count(),
 * openKeyCursor(), and optional hook to inject async interleaving before
 * readwrite transactions (to test touch() vs set()/delete()/clear() races).
 */
function createMockIndexedDB(opts: {
  onBeforeTx?: (mode: string) => void;
  delayReadwriteMs?: number;
} = {}) {
  const rows = new Map<string, any>();
  let getAllCalls = 0;

  function makeReq<T>(runner: () => T, delayMs = 0): any {
    const req: any = { result: undefined, error: null, onsuccess: null, onerror: null };
    const fire = () => {
      try {
        req.result = runner();
        req.onsuccess?.({ target: req });
      } catch (err) {
        req.error = err;
        req.onerror?.({ target: req });
      }
    };
    if (delayMs > 0) setTimeout(fire, delayMs);
    else queueMicrotask(fire);
    return req;
  }

  function makeCursorReq(
    entries: Array<{ key: any; primaryKey: string }>,
    onDone?: () => void
  ): any {
    const req: any = { result: null, error: null, onsuccess: null, onerror: null };
    let idx = 0;
    let finished = false;
    const finishOnce = () => {
      if (!finished) {
        finished = true;
        onDone?.();
      }
    };
    const step = () => {
      queueMicrotask(() => {
        if (idx >= entries.length) {
          req.result = null;
          req.onsuccess?.({ target: req });
          finishOnce();
          return;
        }
        const item = entries[idx++];
        let continued = false;
        req.result = {
          key: item.key,
          primaryKey: item.primaryKey,
          continue: () => {
            continued = true;
            step();
          },
        };
        req.onsuccess?.({ target: req });
        if (!continued) finishOnce();
      });
    };
    step();
    return req;
  }

  const db: any = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => ({ createIndex: () => {} }),
    deleteObjectStore: () => {},
    transaction(_storeName: string, mode: string) {
      opts.onBeforeTx?.(mode);
      const tx: any = { oncomplete: null, onerror: null, onabort: null };
      let pending = 0;
      const track = (delayMs = 0) => {
        pending += 1;
        return () => {
          pending -= 1;
          if (pending === 0) {
            const finish = () => tx.oncomplete?.();
            if (delayMs > 0) setTimeout(finish, delayMs);
            else queueMicrotask(finish);
          }
        };
      };
      const rwDelay = mode === 'readwrite' ? (opts.delayReadwriteMs || 0) : 0;

      const store: any = {
        get(key: string) {
          const done = track(rwDelay);
          const req = makeReq(() => {
            const r = rows.get(key);
            return r ? structuredClone(r) : undefined;
          }, rwDelay);
          const origSuccess = () => {};
          queueMicrotask(() => {
            void origSuccess;
          });
          const wrapped = new Proxy(req, {
            set(target, prop, value) {
              if (prop === 'onsuccess' && typeof value === 'function') {
                target.onsuccess = (ev: any) => {
                  value(ev);
                  done();
                };
                return true;
              }
              (target as any)[prop] = value;
              return true;
            },
          });
          return wrapped;
        },
        put(row: any) {
          const done = track();
          rows.set(row.key, structuredClone(row));
          queueMicrotask(done);
          return {};
        },
        delete(key: string) {
          const done = track();
          rows.delete(key);
          queueMicrotask(done);
          return {};
        },
        clear() {
          const done = track();
          rows.clear();
          queueMicrotask(done);
          return {};
        },
        count() {
          const done = track();
          const req = makeReq(() => rows.size);
          return new Proxy(req, {
            set(target, prop, value) {
              if (prop === 'onsuccess' && typeof value === 'function') {
                target.onsuccess = (ev: any) => {
                  value(ev);
                  done();
                };
                return true;
              }
              (target as any)[prop] = value;
              return true;
            },
          });
        },
        getAll() {
          getAllCalls += 1;
          const done = track();
          const req = makeReq(() => [...rows.values()].map((r) => structuredClone(r)));
          return new Proxy(req, {
            set(target, prop, value) {
              if (prop === 'onsuccess' && typeof value === 'function') {
                target.onsuccess = (ev: any) => {
                  value(ev);
                  done();
                };
                return true;
              }
              (target as any)[prop] = value;
              return true;
            },
          });
        },
        index(field: string) {
          return {
            openKeyCursor(range?: { upper?: number }) {
              const done = track();
              const sorted = [...rows.values()]
                .filter((r) => {
                  if (range && typeof range.upper === 'number') {
                    return Number(r[field]) <= range.upper;
                  }
                  return true;
                })
                .sort((a, b) => Number(a[field]) - Number(b[field]))
                .map((r) => ({ key: r[field], primaryKey: r.key }));
              return makeCursorReq(sorted, done);
            },
          };
        },
      };

      tx.objectStore = () => store;
      return tx;
    },
  };

  const factory: any = {
    open() {
      const req: any = { result: db, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        req.onupgradeneeded?.({ target: req });
        req.onsuccess?.({ target: req });
      });
      return req;
    },
  };

  return {
    factory,
    rows,
    getGetAllCalls: () => getAllCalls,
  };
}

describe('H1: PAT/account changes clear caches and content.ts removes null watchGithubToken', () => {
  test('sw-broadcast & sw-handle-a clear durable IDB, list indicators, and tab memory caches', () => {
    const broadcast = readFileSync(resolve(root, 'src/background/sw-broadcast.ts'), 'utf8');
    const handleA = readFileSync(resolve(root, 'src/background/sw-handle-a.ts'), 'utf8');
    const content = readFileSync(resolve(root, 'src/content.ts'), 'utf8');

    expect(broadcast).toMatch(/export async function clearAuthBoundCaches\(/);
    expect(broadcast).toMatch(/getExtensionDetailIdb\(\)\.clear\(\)/);
    expect(broadcast).toMatch(/listIndicatorsCache\.clear\(\)/);
    expect(broadcast).toMatch(/clearDetailCacheOnGithubTabs\(/);
    expect(broadcast).toMatch(/viewerIdentityCache\.clear\(\)/);

    expect(handleA).toMatch(/case MSG\.TOKEN_SET:[\s\S]{0,160}clearAuthBoundCaches\(/);
    expect(handleA).toMatch(/case MSG\.TOKEN_CLEAR:[\s\S]{0,160}clearAuthBoundCaches\(/);
    expect(handleA).toMatch(/case MSG\.HOST_ACCOUNT_ADD:[\s\S]{0,500}clearAuthBoundCaches\(/);
    expect(handleA).toMatch(/case MSG\.HOST_ACCOUNT_REMOVE:[\s\S]{0,240}clearAuthBoundCaches\(/);

    expect(content).not.toMatch(/watchGithubToken\?\.\(\(token: any\) =>/);
    expect(content).toMatch(/PRModalHost\?\.clearDetailCache\?\.\(\)/);
  });
});

describe('H2 & H11: IDB touch() race safety, key-cursor prune(), and single sanitize', () => {
  test('delayed touch() from get() never overwrites newer set() or resurrects delete()/clear()', async () => {
    let clock = 1_000;
    const mock = createMockIndexedDB({ delayReadwriteMs: 15 });
    const idb = createDetailIdb({
      indexedDB: mock.factory,
      now: () => clock,
      maxEntries: 5,
      maxAgeMs: 60_000,
    });

    await idb.set('o/r#1', { title: 'v1' }, { preSanitized: true });
    clock = 2_000;
    const got = await idb.get('o/r#1');
    expect((got?.value as any)?.title).toBe('v1');

    // Immediately overwrite before delayed touch() runs
    clock = 3_000;
    await idb.set('o/r#1', { title: 'v2' }, { preSanitized: true });
    await new Promise((r) => setTimeout(r, 40));
    expect(mock.rows.get('o/r#1')?.value?.title).toBe('v2');

    // Delete right after get() — delayed touch() must not resurrect it
    clock = 4_000;
    await idb.get('o/r#1');
    await idb.delete('o/r#1');
    await new Promise((r) => setTimeout(r, 40));
    expect(mock.rows.has('o/r#1')).toBe(false);

    // Clear right after get() — delayed touch() must not resurrect it
    clock = 5_000;
    await idb.set('o/r#2', { title: 'alive' }, { preSanitized: true });
    await idb.get('o/r#2');
    await idb.clear();
    await new Promise((r) => setTimeout(r, 40));
    expect(mock.rows.size).toBe(0);

    // External/cross-context overwrite directly in IDB (epoch unchanged):
    // in-tx live.updatedAt !== expectedUpdatedAt guard must keep newer row.
    clock = 6_000;
    await idb.set('o/r#3', { title: 'ext-v1' }, { preSanitized: true });
    clock = 6_500;
    const gotExt = await idb.get('o/r#3');
    expect((gotExt?.value as any)?.title).toBe('ext-v1');
    mock.rows.set('o/r#3', {
      key: 'o/r#3',
      value: { title: 'ext-v2-external' },
      updatedAt: 6_600,
      accessedAt: 6_600,
    });
    await new Promise((r) => setTimeout(r, 40));
    expect(mock.rows.get('o/r#3')?.value?.title).toBe('ext-v2-external');
    expect(mock.rows.get('o/r#3')?.updatedAt).toBe(6_600);
  });

  test('prune() uses key cursors (zero store.getAll() deserialization) to evict expired and LRU rows', async () => {
    let clock = 10_000;
    const mock = createMockIndexedDB();
    const prevKeyRange = (globalThis as any).IDBKeyRange;
    (globalThis as any).IDBKeyRange = {
      upperBound: (upper: number) => ({ upper }),
    };
    try {
      const idb = createDetailIdb({
        indexedDB: mock.factory,
        now: () => clock,
        maxEntries: 2,
        maxAgeMs: 5_000,
      });

      await idb.set('o/r#1', { title: 'old' }, { preSanitized: true });
      clock = 11_000;
      await idb.set('o/r#2', { title: 'mid' }, { preSanitized: true });
      clock = 12_000;
      await idb.set('o/r#3', { title: 'new' }, { preSanitized: true });

      expect(mock.getGetAllCalls()).toBe(0);
      expect(mock.rows.has('o/r#1')).toBe(false);
      expect(mock.rows.has('o/r#2')).toBe(true);
      expect(mock.rows.has('o/r#3')).toBe(true);

      // Advance past maxAgeMs for #2 and #3; setting #4 expires both without getAll()
      clock = 20_000;
      await idb.set('o/r#4', { title: 'fresh' }, { preSanitized: true });
      expect(mock.getGetAllCalls()).toBe(0);
      expect([...mock.rows.keys()]).toEqual(['o/r#4']);
    } finally {
      (globalThis as any).IDBKeyRange = prevKeyRange;
    }
  });

  test('createPersistedDetailCache passes preSanitized: true to avoid double sanitization', async () => {
    let capturedOpts: any = null;
    const cache = createPersistedDetailCache({
      idb: {
        get: async () => null,
        set: async (_k: string, _v: unknown, opts?: any) => {
          capturedOpts = opts;
        },
        delete: async () => {},
        clear: async () => {},
      },
    });
    cache.set('o/r#1', { owner: 'o', repo: 'r', number: 1, title: 'x' });
    await new Promise((r) => setTimeout(r, 10));
    expect(capturedOpts).toEqual({ preSanitized: true });
  });
});

describe('H3: host-scoped rate-limit isolation (github.com vs GHE)', () => {
  test('extractRateLimitHost separates github.com and enterprise hosts', () => {
    expect(extractRateLimitHost('https://api.github.com/repos/o/r/pulls/1')).toBe('github.com');
    expect(extractRateLimitHost('https://github.com/o/r')).toBe('github.com');
    expect(extractRateLimitHost('https://ghe.corp.com/api/v3/repos/o/r/pulls/1')).toBe('ghe.corp.com');
    expect(extractRateLimitHost('https://ghe.corp.com/api/graphql')).toBe('ghe.corp.com');
  });

  test('429 on github.com does not block GHE and GHE snapshot does not overwrite github.com', () => {
    const now = 1_700_000_000_000;
    let state = emptyRateLimitState();
    state = withRateLimit429(
      state,
      'graphql',
      { 'x-ratelimit-reset': '1700000100', 'x-ratelimit-remaining': '0' },
      now,
      'github.com'
    );
    state = withRateLimitSnapshot(
      state,
      {
        resource: 'graphql',
        limit: 5000,
        remaining: 4800,
        used: 200,
        reset: 1700000200,
        updatedAt: now,
      },
      'ghe.corp.com'
    );

    expect(
      shouldAllowGithubRequest({
        pluginEnabled: true,
        state,
        resource: 'graphql',
        host: 'github.com',
        nowMs: now + 1000,
      }).allow
    ).toBe(false);
    expect(
      shouldAllowGithubRequest({
        pluginEnabled: true,
        state,
        resource: 'graphql',
        host: 'ghe.corp.com',
        nowMs: now + 1000,
      }).allow
    ).toBe(true);
    // github.com top-level snapshot stays intact (not clobbered by GHE)
    expect(state.snapshots.graphql?.remaining).toBe(0);
    expect(state.byHost?.['ghe.corp.com']?.snapshots.graphql?.remaining).toBe(4800);

    // clearAll clears both root and GHE buckets
    state = withRateLimit429(
      state,
      'core',
      { 'retry-after': '120' },
      now,
      'ghe.corp.com'
    );
    const cleared = clearExpiredRateDisables(state, now, { clearAll: true });
    expect(cleared.disabledUntil.graphql).toBe(0);
    expect(cleared.byHost?.['ghe.corp.com']?.disabledUntil.core).toBe(0);
  });
});

describe('H4 & H8: last issue comment delete + issue comment tombstones + GraphQL metadata preservation', () => {
  test('applyComments with trustEmpty: true deletes the last issue comment and tombstones block resurrection', () => {
    const store = createEmptyStore();
    applyComments(store, [{ id: 101, body: 'last comment' }], { settled: true });
    expect(store.comments.items.length).toBe(1);

    // Deleting last comment via patch passes trustEmpty: true
    store.deletedIssueCommentIds = ['101'];
    applyComments(store, [], { settled: true, trustEmpty: true });
    expect(store.comments.items).toEqual([]);

    // Lagging refresh carrying deleted id 101 cannot resurrect it
    applyComments(store, [{ id: 101, body: 'last comment' }, { id: 102, body: 'new' }], {
      settled: true,
    });
    expect(store.comments.items.map((c: any) => c.id)).toEqual([102]);

    // Round-trip flat <-> store preserves _deletedIssueCommentIds
    const flat = toAppDetail(store);
    expect(flat._deletedIssueCommentIds).toEqual(['101']);
    const restored = fromAppDetail({
      ...flat,
      comments: [{ id: 101, body: 'ghost' }, { id: 102, body: 'new' }],
    });
    expect(restored.comments.items.map((c: any) => c.id)).toEqual([102]);
  });

  test('detail-on-patch passes trustEmpty: true for comments patch', () => {
    const src = readFileSync(resolve(root, 'src/host/modules/detail-on-patch.ts'), 'utf8');
    expect(src).toMatch(
      /hasOwnProperty\.call\(patch,\s*'comments'\)[\s\S]{0,160}trustEmpty:\s*true/
    );
  });

  test('mergeCommentsById preserves GraphQL threadNodeId/resolved/pending over REST overwrite', () => {
    const existing = [
      {
        id: 55,
        body: 'old',
        createdAt: '2026-01-01T00:00:00Z',
        threadNodeId: 'PRRT_abc',
        resolved: true,
        pending: true,
        pendingReviewId: 99,
        reactions: [{ content: '+1', count: 2, viewerHasReacted: true }],
      },
    ];
    const incomingRest = [
      {
        id: 55,
        body: 'edited',
        createdAt: '2026-01-01T00:00:00Z',
        threadNodeId: null,
        resolved: false,
        pending: false,
      },
    ];
    const merged = mergeCommentsById(existing, incomingRest);
    expect(merged.length).toBe(1);
    expect(merged[0].body).toBe('edited');
    expect(merged[0].threadNodeId).toBe('PRRT_abc');
    expect(merged[0].resolved).toBe(true);
    expect(merged[0].pending).toBe(true);
    expect(merged[0].pendingReviewId).toBe(99);
    expect(merged[0].reactions).toEqual(existing[0].reactions);

    // Explicit empty reactions on issue comment (removing last reaction) must NOT resurrect old reactions
    const issuePrev = [
      {
        id: 77,
        body: 'hi',
        createdAt: '2026-01-01T00:00:00Z',
        reactions: [{ content: '+1', count: 1, viewerHasReacted: true }],
      },
    ];
    const issueNext = [
      {
        id: 77,
        body: 'hi',
        createdAt: '2026-01-01T00:00:00Z',
        reactions: [],
      },
    ];
    const issueMerged = mergeCommentsById(issuePrev, issueNext);
    expect(issueMerged[0].reactions).toEqual([]);
  });

  test('sanitizeDetailForCache strips _deletedIssueCommentIds and _issueIdentityOk and filters deleted issue comments', () => {
    const cleaned = sanitizeDetailForCache({
      number: 1,
      title: 'T',
      _issueIdentityOk: true,
      _deletedIssueCommentIds: ['10'],
      comments: [
        { id: 10, body: 'gone' },
        { id: 11, body: 'keep' },
      ],
      files: [],
    });
    expect((cleaned as any)._deletedIssueCommentIds).toBeUndefined();
    expect((cleaned as any)._issueIdentityOk).toBeUndefined();
    expect(cleaned.comments.map((c: any) => c.id)).toEqual([11]);
  });
});

describe('H5: scoped fetch cancellation + endTrackedFetch superseding controller safety', () => {
  test('endTrackedFetch does not delete a superseding controller for the same requestId', () => {
    activeFetchControllers.clear();
    const first = beginTrackedFetch('req-dup', { tabId: 1, scope: 'modal' });
    const second = beginTrackedFetch('req-dup', { tabId: 1, scope: 'modal' });
    expect(first.controller.signal.aborted).toBe(true);
    expect(second.controller.signal.aborted).toBe(false);

    // First finally runs after second already replaced the map slot
    endTrackedFetch('req-dup', first.controller);
    expect(activeFetchControllers.get('req-dup')?.controller).toBe(second.controller);

    endTrackedFetch('req-dup', second.controller);
    expect(activeFetchControllers.has('req-dup')).toBe(false);
  });

  test('cancelAllTrackedFetches scoped by tabId and scope never aborts other tabs or list fetches', () => {
    activeFetchControllers.clear();
    const tab1Modal = beginTrackedFetch('t1-modal', { tabId: 1, scope: 'modal' });
    const tab1List = beginTrackedFetch('t1-list', { tabId: 1, scope: 'list' });
    const tab2Modal = beginTrackedFetch('t2-modal', { tabId: 2, scope: 'modal' });
    const noTabModal = beginTrackedFetch('notab-modal', { tabId: null, scope: 'modal' });

    // A non-tab caller (tabId: null) must NOT act as wildcard and cancel open tabs.
    const nNull = cancelAllTrackedFetches({ tabId: null, scope: 'modal' });
    expect(nNull).toBe(1);
    expect(noTabModal.controller.signal.aborted).toBe(true);
    expect(tab1Modal.controller.signal.aborted).toBe(false);
    expect(tab2Modal.controller.signal.aborted).toBe(false);

    const n = cancelAllTrackedFetches({ tabId: 1, scope: 'modal' });
    expect(n).toBe(1);
    expect(tab1Modal.controller.signal.aborted).toBe(true);
    expect(tab1List.controller.signal.aborted).toBe(false);
    expect(tab2Modal.controller.signal.aborted).toBe(false);

    activeFetchControllers.clear();
  });
});

describe('H6: Enterprise (GHE) ctx propagation across fetch modules', () => {
  const gheCtx = {
    kind: 'enterprise',
    webHost: 'ghe.corp.com',
    webOrigin: 'https://ghe.corp.com',
    restBase: 'https://ghe.corp.com/api/v3',
    graphqlUrl: 'https://ghe.corp.com/api/graphql',
  };

  test('buildCommentsListUrl and fetchPrCommentsPage route to GHE restBase and graphqlUrl', async () => {
    expect(
      buildCommentsListUrl('issue', 'org', 'repo', 7, { apiBase: gheCtx.restBase })
    ).toMatch(/^https:\/\/ghe\.corp\.com\/api\/v3\/repos\/org\/repo\/issues\/7\/comments\?/);

    const urls: string[] = [];
    const customFetch = async (url: string) => {
      urls.push(String(url));
      if (String(url).includes('/graphql')) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({ data: { nodes: [] } }),
        };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => [
          { id: 1, node_id: 'IC_1', body: 'hi', user: { login: 'u' }, created_at: '2026-01-01T00:00:00Z' },
        ],
      };
    };

    await fetchPrCommentsPage('org', 'repo', 7, 'issue', { page: 1 }, customFetch, 'tok', gheCtx);
    expect(urls.length).toBeGreaterThanOrEqual(2);
    expect(urls.every((u) => u.startsWith('https://ghe.corp.com/'))).toBe(true);
  });

  test('replyToReviewComment accepts 9th ctx arg and sends all requests to GHE', async () => {
    const urls: string[] = [];
    const customFetch = async (url: string) => {
      urls.push(String(url));
      if (String(url).includes('/graphql')) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({
            data: {
              addPullRequestReviewThreadReply: {
                comment: {
                  id: 'PRRC_9',
                  databaseId: 9,
                  body: 'reply',
                  path: 'a.ts',
                  diffHunk: '',
                  createdAt: '2026-01-01T00:00:00Z',
                  author: { login: 'u', avatarUrl: '' },
                  replyTo: { databaseId: 5 },
                  pullRequestReview: { databaseId: 10 },
                },
              },
            },
          }),
        };
      }
      if (String(url).endsWith('/user')) {
        return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ login: 'u' }) };
      }
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => [] };
    };

    await replyToReviewComment(
      'org',
      'repo',
      7,
      5,
      'reply',
      customFetch,
      'tok',
      { mode: 'comment', threadNodeId: 'PRRT_1' },
      gheCtx
    );
    expect(urls.length).toBeGreaterThanOrEqual(2);
    expect(urls.every((u) => u.startsWith('https://ghe.corp.com/'))).toBe(true);
  });

  test('deleteIssueSubscription and fetchPrDevelopment propagate GHE ctx', async () => {
    const urls: string[] = [];
    const customFetch = async (url: string) => {
      urls.push(String(url));
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          data: {
            updateSubscription: { subscribable: { viewerSubscription: 'UNSUBSCRIBED' } },
            repository: { pullRequest: { closingIssuesReferences: { nodes: [] }, projectItems: { nodes: [] } } },
          },
        }),
      };
    };

    await deleteIssueSubscription('org', 'repo', 7, customFetch, 'tok', 'PR_1', gheCtx);
    const prevEditApi = (globalThis as any).PRModalPrEditApi;
    (globalThis as any).PRModalPrEditApi = {
      parseLinkedIssueNumbers: () => [42],
    };
    try {
      const dev = await fetchPrDevelopment('org', 'repo', 7, customFetch, 'tok', {
        body: 'Fixes #42',
        ctx: gheCtx,
      });
      expect(urls.length).toBeGreaterThanOrEqual(2);
      expect(urls.every((u) => u.startsWith('https://ghe.corp.com/'))).toBe(true);
      expect(dev.developmentIssues[0]?.url).toBe('https://ghe.corp.com/org/repo/issues/42');
    } finally {
      (globalThis as any).PRModalPrEditApi = prevEditApi;
    }
  });

  test('fetchPullReviewThreads and fetchViewerPendingReviewComments propagate GHE ctx', async () => {
    const urls: string[] = [];
    const customFetch = async (url: string) => {
      urls.push(String(url));
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          data: {
            viewer: { login: 'alice' },
            repository: {
              pullRequest: {
                reviews: { nodes: [] },
                reviewThreads: {
                  totalCount: 0,
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [],
                },
              },
            },
          },
        }),
      };
    };

    const threads = await fetchPullReviewThreads('org', 'repo', 7, customFetch, 'tok', gheCtx);
    const pending = await fetchViewerPendingReviewComments('org', 'repo', 7, customFetch, 'tok', gheCtx);
    expect(Array.isArray(threads)).toBe(true);
    expect(Array.isArray(pending)).toBe(true);
    expect(urls.length).toBeGreaterThanOrEqual(2);
    expect(urls.every((u) => u.startsWith('https://ghe.corp.com/'))).toBe(true);
  });

  test('withRateLimitEndpointPayload isolates GHE host snapshots from github.com', () => {
    let s = emptyRateLimitState();
    s = withRateLimitEndpointPayload(
      s,
      { resources: { core: { limit: 5000, remaining: 42, reset: 2000 } } },
      1000,
      'ghe.corp.com'
    );
    expect(s.snapshots.core).toBeNull();
    expect(s.byHost?.['ghe.corp.com']?.snapshots?.core?.remaining).toBe(42);
  });
});

describe('H7: fetchPrReviews & fetchPrTimelineEvents propagate errors (never wipe cache with [])', () => {
  test('fetchPrReviews rejects on HTTP 500 instead of returning []', async () => {
    const failingFetch = async () => ({
      ok: false,
      status: 500,
      statusText: 'Internal Server Error',
      headers: { get: () => null },
      text: async () => 'boom',
      json: async () => ({ message: 'boom' }),
    });
    await expect(fetchPrReviews('o', 'r', 1, failingFetch, 'tok')).rejects.toThrow();
    await expect(fetchPrTimelineEvents('o', 'r', 1, failingFetch, 'tok')).rejects.toThrow();
  });

  test('side-fetch-kick attaches outer catch to commentsP and reuses restCommentsP on GraphQL failure', () => {
    const src = readFileSync(resolve(root, 'src/host/modules/side-fetch-kick.ts'), 'utf8');
    expect(src).toMatch(/let restCommentsP: Promise<any> \| null = null;/);
    expect(src).toMatch(/const prefetchedRest = restCommentsP \? await restCommentsP : null;/);
    expect(src).toMatch(/\}\)\(\)\.catch\(\(err: any\): any => \{\s*failSide\('comments', err\);/);
  });
});

describe('H9 & H13: milestone recovery gate, merged/closed mergeability skip, and auto-refresh', () => {
  test('fetchPrDetail sets _issueIdentityOk=true when Stage-1 /issues succeeds and false when it fails', async () => {
    const makeFetch = (issueFails: boolean) => async (url: string) => {
      if (String(url).includes('/pulls/19')) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({
            number: 19,
            title: 'PR',
            body: '',
            state: 'open',
            base: { ref: 'main', sha: 'b' },
            head: { ref: 'feat', sha: 'h' },
            milestone: null,
          }),
        };
      }
      if (String(url).includes('/issues/19')) {
        if (issueFails) {
          return {
            ok: false,
            status: 502,
            statusText: 'Bad Gateway',
            headers: { get: () => null },
            text: async () => 'bad gateway',
          };
        }
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({ number: 19, milestone: null }),
        };
      }
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) };
    };

    const okDetail = await fetchPrDetail('o', 'r', 19, makeFetch(false), 'tok', {
      skipReviewThreads: true,
      fastIdentityOnly: true,
    });
    expect(okDetail._issueIdentityOk).toBe(true);

    const failDetail = await fetchPrDetail('o', 'r', 19, makeFetch(true), 'tok', {
      skipReviewThreads: true,
      fastIdentityOnly: true,
    });
    expect(failDetail._issueIdentityOk).toBe(false);
  });

  test('resolvePrMergeability immediately skips extra REST calls + sleep on merged/closed PRs', async () => {
    let calls = 0;
    const spyFetch = async () => {
      calls += 1;
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) };
    };
    const t0 = Date.now();
    await resolvePrMergeability(
      { merged: true, state: 'closed', mergeable: null, mergeable_state: 'unknown' },
      'https://api.github.com/repos/o/r',
      19,
      spyFetch,
      'tok',
      {},
      { owner: 'o', repo: 'r' }
    );
    await resolvePrMergeability(
      { merged: false, state: 'closed', mergeable: null, mergeable_state: 'unknown' },
      'https://api.github.com/repos/o/r',
      20,
      spyFetch,
      'tok',
      {},
      { owner: 'o', repo: 'r' }
    );
    expect(calls).toBe(0);
    expect(Date.now() - t0).toBeLessThan(200);
  });

  test('auto-refresh skips checks poll on merged/closed PRs and removes 2.5s post-open duplicate probe', () => {
    const src = readFileSync(resolve(root, 'src/host/modules/auto-refresh-watch.ts'), 'utf8');
    expect(src).toMatch(/const closedOrMerged =/);
    expect(src).toMatch(/if \(!closedOrMerged\) \{\s*void refreshOpenChecksOnly/);
    expect(src).not.toMatch(/setTimeout\(\(\) => \{\s*void tickAutoRefresh\(\);\s*\},\s*2500\)/);
  });
});

describe('H10 & H12: /pulls modal route query isolation & onboarding poll stop', () => {
  test('content-bootstrap ignores prp_* query param transitions (no redundant fetchOpenPulls)', async () => {
    let openPullsCalls = 0;
    const loc = {
      origin: 'https://github.com',
      pathname: '/o/r/pulls',
      search: '?q=is%3Aopen',
      href: 'https://github.com/o/r/pulls?q=is%3Aopen',
    };
    const sandbox: any = {
      globalThis: {},
      URL,
      URLSearchParams,
      CustomEvent: class CustomEvent {
        constructor(public type: string, public detail?: any) {}
      },
      Event: class Event {
        constructor(public type: string) {}
      },
      console: { log: () => {}, warn: () => {}, error: () => {} },
    };
    sandbox.globalThis = sandbox;
    const code = readFileSync(resolve(root, 'src/content-bootstrap.js'), 'utf8');
    vm.runInNewContext(code, sandbox, { filename: 'content-bootstrap.js' });

    const app = sandbox.PRTreeBootstrap.createPrTreeApp({
      document: {
        getElementById: () => null,
        documentElement: { getAttribute: () => null, setAttribute: () => {} },
      },
      window: {
        location: loc,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        dispatchEvent: () => {},
        AbortController,
      },
      PRTree: { buildPrTree: (prs: any[]) => prs },
      PRTreeDOM: {
        parseRepoFromPathname: () => ({ owner: 'o', repo: 'r' }),
        findPrListContainer: () => ({}),
        findOriginalPrRows: () => [{}],
        collectPagePrNumbers: () => [13],
        applyTreeIndents: () => 1,
        clearTreeIndents: () => {},
        countUnstyledPrRows: () => 0,
        applyListDecorations: () => 1,
        clearListDecorations: () => {},
        countMissingDecorations: () => 0,
        refreshReviewBadges: () => {},
        rehideNativeDescriptions: () => 0,
        createToggleButton: () => ({ setMode: () => {} }),
        mountToggleNearHeader: () => {},
        PR_TREE_TOGGLE_ID: 'pr-tree-toggle',
        PR_TREE_INDENT_CLASS: 'pr-tree-indent',
      },
      PRTreeFetch: {
        fetchOpenPulls: async () => {
          openPullsCalls += 1;
          return [{ number: 13, title: 'PR 13', baseRef: 'main', headRef: 'feat' }];
        },
        fetchDanglingPulls: async () => [],
        findDanglingPrNumbers: () => [],
        fetchPullsListExtras: async () => [],
      },
      PRTreeStorage: {
        getExtensionPrefs: async () => ({ treeView: true }),
        watchGithubToken: () => {},
        watchExtensionPrefs: () => () => {},
      },
    });

    await app.handlePageChange();
    expect(openPullsCalls).toBe(1);

    // Simulate modal open & tab switch updating prp_* query params only
    loc.search = '?q=is%3Aopen&prp_page=diff&prp_number=13&prp_position=c%3A99';
    loc.href = `https://github.com${loc.pathname}${loc.search}`;
    await app.handlePageChange();
    expect(openPullsCalls).toBe(1);

    // Changing GitHub filter query DOES trigger a real re-fetch
    loc.search = '?q=is%3Aclosed';
    loc.href = `https://github.com${loc.pathname}${loc.search}`;
    await app.handlePageChange();
    expect(openPullsCalls).toBe(2);
  });

  test('content.ts stops 2s onboarding poll once onboardingCompleted is true', () => {
    const src = readFileSync(resolve(root, 'src/content.ts'), 'utf8');
    expect(src).toMatch(/let onboardingDoneCached: boolean \| null = null;/);
    expect(src).toMatch(/function stopOnboardingPoll\(\)/);
    expect(src).toMatch(/onboardingDoneCached = true;\s*stopOnboardingPoll\(\);/);
  });
});
