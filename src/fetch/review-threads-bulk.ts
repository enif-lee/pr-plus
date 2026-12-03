/** Review threads: by-ids bulk + detail merge */
import {
  fetchPrCommentsPage,
} from './detail-sides-comments';
import {
  apiGraphql,
  normalizeApiCtx,
} from './http';
import {
  mapGraphqlReviewCommentNode,
} from './mappers';
import {
  mergePendingReviewComments,
} from './pending-review';
import {
  mapReviewThreadNodes,
  selectEagerCommentThreadIdsLocal,
  mergeCommentsBulkIntoThreadsPage,
  chooseReviewThreadsTransportLocal,
  buildRestReviewThreadsPageFromCommentsLocal,
  REVIEW_THREAD_SHELL_FIELDS,
  REVIEW_THREAD_COMMENTS_FIELDS,
  REVIEW_THREADS_BY_IDS_NODE_SELECTION,
  REVIEW_THREADS_FIRST_QUERY,
  REVIEW_THREADS_LAST_QUERY,
  REVIEW_THREADS_API_MAX,
  REVIEW_THREADS_PAGE_SIZE,
} from './review-threads-map';
import {
  restReviewThreadsFallbackPage,
  fetchReviewThreadsPage,
  isGraphqlReviewThreadNodeIdLocal,
  collectUnresolvedThreadNodeIds,
} from './review-threads-page';

/**
 * Dual of modal/lib/stale-local-review.isUnverifiedLocalOnlyReviewComment —
 * empty body + missing/generic author (not pending). Kept local so fetch
 * does not import modal.
 */
function isUnverifiedLocalOnlyReviewCommentLocal(c: any): boolean {
  if (!c || c.id == null) return false;
  if (c.pending) return false;
  if (c._commentsPending || c.commentsLoaded === false) return false;
  if (String(c.id).startsWith('shell:')) return false;
  const body = String(c.body ?? c.bodyText ?? c.bodyHTML ?? '').trim();
  if (body) return false;
  const author = String(
    c.author || c.user?.login || c.user?.name || ''
  ).trim();
  if (author && author.toLowerCase() !== 'user') return false;
  return true;
}

export async function fetchReviewThreadsByIds(threadNodeIds: any, fetchImpl: any, token: any, ctx: any = null) {
  ctx = normalizeApiCtx(ctx);
  const empty = {
    threads: [] as any[],
    comments: [] as any[],
    pageCount: 0,
    direction: 'refresh',
    totalCount: null as any,
    hasPreviousPage: false,
    hasNextPage: false,
    requestedThreadIds: [] as any[],
    missingThreadIds: [] as any[],
  };
  if (!token) return empty;
  const ids = [
    ...new Set(
      (Array.isArray(threadNodeIds) ? threadNodeIds : [])
        .map((id) => String(id || '').trim())
        .filter(Boolean)
    ),
  ];
  if (!ids.length) return empty;

  // Name includes CostFlat marker so e2e/cost logs prove the new SW is loaded
  // (not a stale worker still shipping shell+full comments field conflict).
  const query = `
query ReviewThreadsByIdsFullCostFlat($ids:[ID!]!){
  nodes(ids:$ids){
    ... on PullRequestReviewThread {
      ${REVIEW_THREADS_BY_IDS_NODE_SELECTION}
    }
  }
}`;
  const byIdsQueryMeta = {
    qName: 'ReviewThreadsByIdsFullCostFlat',
    hasFirst1: /comments\s*\(\s*first\s*:\s*1\s*\)/.test(query),
    hasFirst100: /comments\s*\(\s*first\s*:\s*100\s*\)/.test(query),
    hasReactorsFirst: /reactors\s*\(\s*first\s*:/.test(query),
  };
  try {
    (globalThis as any).__prpLastByIdsQueryMeta = byIdsQueryMeta;
  } catch {
    /* ignore */
  }

  const allThreads = [];
  const allComments = [];
  const foundIds = new Set();
  /** Only ids with a successful nodes[] slot that is null (remote-deleted). */
  const confirmedMissing = new Set();
  let pages = 0;

  const confirmedMissingFromNodes = (chunkIds: string[], rawNodes: any) => {
    try {
      const pure =
        typeof globalThis !== 'undefined'
          ? (globalThis as any).PRModalReviewThreads
          : null;
      if (typeof pure?.confirmedMissingThreadIdsFromNodes === 'function') {
        return pure.confirmedMissingThreadIdsFromNodes(chunkIds, rawNodes);
      }
    } catch {
      /* fall through */
    }
    if (!Array.isArray(rawNodes) || !chunkIds.length) return [];
    const missing = [];
    const n = Math.min(chunkIds.length, rawNodes.length);
    for (let j = 0; j < n; j++) {
      if (rawNodes[j] == null) missing.push(String(chunkIds[j]));
    }
    return missing;
  };

  for (let i = 0; i < ids.length; i += REVIEW_THREADS_API_MAX) {
    const chunk = ids.slice(i, i + REVIEW_THREADS_API_MAX);
    try {
      const data = await apiGraphql(query, { ids: chunk }, fetchImpl, token, ctx);
      // nodes[] is parallel to requested ids; deleted/not-found → null.
      // Length mismatch or non-array → treat as unknown (do NOT mass-drop).
      const rawNodes = Array.isArray(data?.nodes) ? data.nodes : null;
      if (!rawNodes) {
        console.warn(
          '[pr-plus] fetchReviewThreadsByIds chunk: missing nodes[] — not marking missing'
        );
        continue;
      }
      for (const mid of confirmedMissingFromNodes(chunk, rawNodes)) {
        confirmedMissing.add(String(mid));
      }
      const nodes = rawNodes.filter(Boolean);
      const mapped = mapReviewThreadNodes(nodes);
      for (const t of mapped.threads) {
        t.loadWindow = t.loadWindow || 'refresh';
        if (t.threadNodeId) foundIds.add(String(t.threadNodeId));
      }
      for (const n of nodes) {
        if (n?.id) foundIds.add(String(n.id));
      }
      allThreads.push(...mapped.threads);
      allComments.push(...mapped.comments);
      pages += 1;
    } catch (err) {
      // Transient GraphQL errors / rate-limit: leave ids unknown — never
      // put them in missingThreadIds (would wipe REST-painted threads on merge).
      console.warn(
        '[pr-plus] fetchReviewThreadsByIds chunk failed',
        err?.message || err
      );
    }
  }
  return {
    threads: allThreads,
    comments: allComments,
    pageCount: pages,
    direction: 'refresh',
    totalCount: null,
    hasPreviousPage: false,
    hasNextPage: false,
    requestedThreadIds: ids,
    // Confirmed remote-null only — failed/unknown chunks stay out.
    missingThreadIds: [...confirmedMissing],
  };
}

/**
 * Drop review threads (and their comments) that no longer exist remotely.
 * Records comment id tombstones so App mergeDetailPreserveOptimistic cannot
 * resurrect them across a racey host→local merge.
 *
 * @param {object|null} detail
 * @param {Iterable<string>|string[]|null|undefined} threadNodeIds
 * @returns {object|null}
 */
export function dropReviewThreadsFromDetail(detail: any, threadNodeIds: any) {
  if (!detail) return detail;
  const drop = new Set(
    [...(threadNodeIds || [])]
      .map((id) => String(id || '').trim())
      .filter(Boolean)
  );
  if (!drop.size) return detail;

  const prevRc = Array.isArray(detail.reviewComments) ? detail.reviewComments : [];
  const prevTh = Array.isArray(detail.reviewThreads) ? detail.reviewThreads : [];
  const droppedCommentIds: any[] = [];
  const reviewComments = prevRc.filter((c: any) => {
    if (!c) return false;
    const tid = c.threadNodeId ? String(c.threadNodeId) : '';
    if (tid && drop.has(tid)) {
      if (c.id != null) droppedCommentIds.push(String(c.id));
      return false;
    }
    return true;
  });
  const reviewThreads = prevTh.filter(
    (t: any) => !t?.threadNodeId || !drop.has(String(t.threadNodeId))
  );

  const deleted = new Set(
    [
      ...(detail._deletedReviewCommentIds instanceof Set
        ? detail._deletedReviewCommentIds
        : Array.isArray(detail._deletedReviewCommentIds)
          ? detail._deletedReviewCommentIds
          : []),
      ...droppedCommentIds,
    ].map(String)
  );

  const prevMeta = detail.reviewThreadsMeta || emptyReviewThreadsMeta();
  const filterIdList = (list: any) =>
    (Array.isArray(list) ? list : [])
      .map(String)
      .filter((id) => id && !drop.has(id));
  const prevThLen = Array.isArray(detail.reviewThreads) ? detail.reviewThreads.length : 0;
  const actuallyRemoved = Math.max(0, prevThLen - reviewThreads.length);
  const loadedThreadCount = reviewThreads.length;
  const totalCount = Math.max(
    0,
    Number(prevMeta.totalCount) || loadedThreadCount
  );
  // Prefer shrinking total by the number of threads actually removed (idempotent)
  const nextTotal =
    Number.isFinite(Number(prevMeta.totalCount)) &&
    Number(prevMeta.totalCount) >= actuallyRemoved
      ? Math.max(loadedThreadCount, Number(prevMeta.totalCount) - actuallyRemoved)
      : totalCount;
  const hiddenCount = Math.max(0, nextTotal - loadedThreadCount);

  const prevDroppedThreads =
    detail._droppedThreadNodeIds instanceof Set
      ? detail._droppedThreadNodeIds
      : Array.isArray(detail._droppedThreadNodeIds)
        ? detail._droppedThreadNodeIds
        : [];
  const droppedThreads = new Set([...prevDroppedThreads, ...drop].map(String));

  return {
    ...detail,
    reviewComments,
    reviewThreads,
    reviewCommentsMeta: {
      ...(detail.reviewCommentsMeta || {}),
      loadedCount: reviewComments.length,
    },
    reviewThreadsMeta: {
      ...prevMeta,
      totalCount: nextTotal,
      hiddenCount,
      loadedThreadCount,
      loadedCommentCount: reviewComments.length,
      newestThreadIds: filterIdList(prevMeta.newestThreadIds),
      oldestThreadIds: filterIdList(prevMeta.oldestThreadIds),
      hasMore: hiddenCount > 0,
      hasOlder: hiddenCount > 0 && Boolean(prevMeta.hasOlder),
      hasNewerFromOldest:
        hiddenCount > 0 && Boolean(prevMeta.hasNewerFromOldest),
    },
    _deletedReviewCommentIds: deleted.size ? deleted : detail._deletedReviewCommentIds,
    // Never re-request these PRRT ids in collectUnresolvedThreadNodeIds
    _droppedThreadNodeIds: droppedThreads,
  };
}

/**
 * Initial single-direction load: newest (or oldest) window only, page size 100.
 * Dual-window oldest seed is retired — load more/all expands one cursor.
 */
export async function fetchPullReviewThreadsBundle(
  owner: any,
  repo: any,
  pullNumber: any,
  fetchImpl: any,
  token: any,
  opts: any = {}
) {
  const ctx = normalizeApiCtx(opts?.ctx);
  if (!token) {
    return {
      threads: [] as any[],
      comments: [] as any[],
      hasMore: false,
      endCursor: null as any,
      startCursor: null as any,
      pageCount: 0,
      totalCount: 0,
      reviewThreadsMeta: emptyReviewThreadsMeta(),
    };
  }
  const lastPageSize = Math.min(
    REVIEW_THREADS_API_MAX,
    Number(opts.pageSize) || REVIEW_THREADS_PAGE_SIZE
  );
  const direction =
    String(opts.direction || 'newest').toLowerCase() === 'oldest'
      ? 'oldest'
      : 'newest';
  // Single window — GraphQL shell + eager comments (PRRT always)
  const page = await fetchReviewThreadsPage(
    owner,
    repo,
    pullNumber,
    {
      direction,
      cursor: null,
      pageSize: lastPageSize,
      preferRest: false,
      forceGraphql: true,
      reviewCommentsCount: opts.reviewCommentsCount,
    },
    fetchImpl,
    token,
    ctx
  );
  const totalCount = Number(page.totalCount) || page.threads.length;
  const threads = [...(page.threads || [])];
  const comments = [...(page.comments || [])];
  const newestIds = threads.map((t) => t.threadNodeId).filter(Boolean);
  const loaded = threads.length;
  const hiddenCount = Math.max(0, totalCount - loaded);
  const hasOlder =
    direction === 'newest'
      ? Boolean(page.hasPreviousPage)
      : Boolean(page.hasNextPage);
  const meta = {
    totalCount,
    hiddenCount,
    loadedThreadCount: loaded,
    loadedCommentCount: comments.length,
    pagesLoaded: 1,
    newestStartCursor: page.startCursor || null,
    newestEndCursor: page.endCursor || null,
    hasOlder,
    // Dual-window retired
    oldestStartCursor: null as any,
    oldestEndCursor: null as any,
    hasNewerFromOldest: false,
    newestThreadIds: newestIds,
    oldestThreadIds: [] as any[],
    hasMore: hiddenCount > 0 || hasOlder,
    endCursor: page.startCursor || null,
    direction,
    source: page.source || 'graphql',
  };

  return {
    threads,
    comments,
    hasMore: meta.hasMore,
    endCursor: meta.endCursor,
    startCursor: page.startCursor || null,
    pageCount: meta.pagesLoaded,
    totalCount,
    reviewThreadsMeta: meta,
  };
}

export function emptyReviewThreadsMeta() {
  return {
    totalCount: 0,
    hiddenCount: 0,
    loadedThreadCount: 0,
    loadedCommentCount: 0,
    pagesLoaded: 0,
    newestStartCursor: null as any,
    newestEndCursor: null as any,
    hasOlder: false,
    oldestStartCursor: null as any,
    oldestEndCursor: null as any,
    hasNewerFromOldest: false,
    newestThreadIds: [] as any[],
    oldestThreadIds: [] as any[],
    hasMore: false,
    endCursor: null as any,
    direction: 'newest',
  };
}

/**
 * Merge a dual-window page (or bulk refresh) into detail.reviewThreadsMeta + comments.
 * @param {'older'|'newer'|'newest'|'oldest'|'refresh'} direction
 *   - refresh: update thread/comment bodies only; keep dual-window cursors/id sets
 */
export function mergeReviewThreadsPageIntoDetail(detail: any, page: any, direction: any = 'older') {
  if (!detail) return detail;
  const dir = String(direction || page?.direction || 'older');
  const completeSnapshot = dir === 'newest' && page?.source === 'graphql' && !page?.error &&
    Array.isArray(page?.threads) && page.totalCount === page.threads.length && !page.hasMore;
  const prevMeta = !completeSnapshot && detail.reviewThreadsMeta || emptyReviewThreadsMeta();
  const previousComments = Array.isArray(detail.reviewComments) ? detail.reviewComments : [];
  const prevRc = completeSnapshot
    ? previousComments.filter((c: any) => c?.pending && detail.viewerPendingReview?.id)
    : previousComments;
  const prevTh = !completeSnapshot && Array.isArray(detail.reviewThreads) ? detail.reviewThreads : [];

  // Confirmed remote-null only (page.missingThreadIds). Never derive
  // requested − returned: by-id chunk fail leaves ids unknown and must not
  // mass-drop REST-painted threads via dropReviewThreadsFromDetail.
  const missingIds = (() => {
    try {
      const pure =
        typeof globalThis !== 'undefined'
          ? (globalThis as any).PRModalReviewThreads
          : null;
      if (typeof pure?.resolveMissingThreadIdsForDrop === 'function') {
        return pure.resolveMissingThreadIdsForDrop(page);
      }
    } catch {
      /* fall through */
    }
    if (!Array.isArray(page?.missingThreadIds)) return [];
    return [
      ...new Set(
        page.missingThreadIds.map((id: any) => String(id || '').trim()).filter(Boolean)
      ),
    ];
  })();

  // refresh/ids: hydrate comments in place (stable sibling order). Other dirs
  // still use filter+append via baseRc then mergePending.
  let baseRc = prevRc;
  let reviewComments;
  if ((dir === 'refresh' || dir === 'ids') && (page?.threads || []).length) {
    const refreshed = new Set(
      (page.threads || [])
        .map((t: any) => (t?.threadNodeId ? String(t.threadNodeId) : ''))
        .filter(Boolean)
    );
    try {
      const pure =
        typeof globalThis !== 'undefined'
          ? (globalThis as any).PRModalReviewThreads
          : null;
      if (typeof pure?.hydrateReviewCommentsInPlace === 'function') {
        reviewComments = pure.hydrateReviewCommentsInPlace(
          prevRc,
          page?.comments || [],
          refreshed
        );
      }
    } catch {
      /* fall through */
    }
    if (!reviewComments) {
      // Fallback: drop refreshed threads (keeping live pending replies) then append
      baseRc = prevRc.filter(
        (c: any) =>
          Boolean(c?.pending) ||
          !c?.threadNodeId ||
          !refreshed.has(String(c.threadNodeId))
      );
      reviewComments = mergePendingReviewComments(baseRc, page?.comments || []);
    }
  } else {
    // GraphQL shell±bulk window is authority for listed PRRT threads:
    // drop prior REST synthetic comments (rest-thread-*) and any prev rows for
    // page thread ids so deferred shells stay body-less until expand, and eager
    // bulk replaces REST paint without duplicates.
    const deferredShellIds = new Set();
    const pageThreadIds = new Set();
    if (
      page?.source === 'graphql' &&
      Array.isArray(page?.threads)
    ) {
      for (const t of page.threads) {
        if (!t?.threadNodeId) continue;
        const id = String(t.threadNodeId);
        pageThreadIds.add(id);
        if (t.commentsLoaded === false) deferredShellIds.add(id);
      }
      if (pageThreadIds.size) {
        baseRc = baseRc.filter((c: any) => {
          if (!c) return false;
          // Preserve viewer's live pending replies when a shell preview arrives
          if (c.pending) return true;
          const tid = c.threadNodeId != null ? String(c.threadNodeId) : '';
          if (tid.startsWith('rest-thread-')) return false;
          if (pageThreadIds.has(tid)) return false;
          if (deferredShellIds.has(tid)) return false;
          // IDB/local ghosts with no usable thread id (or empty user/No content)
          // must not survive GraphQL page merge — GitHub page is SoT.
          if (isUnverifiedLocalOnlyReviewCommentLocal(c)) return false;
          return true;
        });
      } else {
        // GraphQL page with threads but empty id set is rare; still strip ghosts
        baseRc = baseRc.filter(
          (c: any) => c && !isUnverifiedLocalOnlyReviewCommentLocal(c)
        );
      }
    }
    reviewComments = mergePendingReviewComments(baseRc, page?.comments || []);
    // Final strip: never re-emit empty author=user / No content rows
    reviewComments = (Array.isArray(reviewComments) ? reviewComments : []).filter(
      (c) => c && !isUnverifiedLocalOnlyReviewCommentLocal(c)
    );
  }
  // When GraphQL thread meta updates resolved, stamp onto all comments in those threads
  const resolvedByThread = new Map();
  for (const t of page?.threads || []) {
    if (t?.threadNodeId) {
      resolvedByThread.set(String(t.threadNodeId), Boolean(t.resolved));
    }
  }
  const stampedCommentsRaw =
    resolvedByThread.size === 0
      ? reviewComments
      : reviewComments.map((c: any) => {
          if (!c?.threadNodeId) return c;
          const key = String(c.threadNodeId);
          if (!resolvedByThread.has(key)) return c;
          return { ...c, resolved: resolvedByThread.get(key) };
        });
  // Drop shell placeholders once real comments exist for that thread
  const realCommentThreadIds = new Set();
  for (const c of stampedCommentsRaw) {
    if (c && !c._commentsPending && c.threadNodeId) {
      realCommentThreadIds.add(String(c.threadNodeId));
    }
  }
  let stampedComments = stampedCommentsRaw.filter((c: any) => {
    if (!c) return false;
    if (isUnverifiedLocalOnlyReviewCommentLocal(c)) return false;
    if (!c?._commentsPending) return true;
    return !realCommentThreadIds.has(String(c.threadNodeId || ''));
  });
  // After GraphQL shell merge, deferred threads may have zero comment rows.
  // Inject placeholders so resolved threads remain visible until expand.
  try {
    const pure =
      typeof globalThis !== 'undefined'
        ? (globalThis as any).PRModalReviewThreads
        : null;
    const shellThreads = Array.isArray(page?.threads) ? page.threads : [];
    if (
      page?.source === 'graphql' &&
      dir !== 'ids' &&
      dir !== 'refresh' &&
      typeof pure?.ensureShellPlaceholderComments === 'function'
    ) {
      stampedComments = pure.ensureShellPlaceholderComments(
        shellThreads,
        stampedComments
      );
    } else if (
      page?.source === 'graphql' &&
      dir !== 'ids' &&
      dir !== 'refresh'
    ) {
      const covered = new Set(
        stampedComments
          .map((c: any) => (c?.threadNodeId ? String(c.threadNodeId) : ''))
          .filter(Boolean)
      );
      for (const t of shellThreads) {
        const tid = t?.threadNodeId ? String(t.threadNodeId) : '';
        if (!tid || !/^PRRT_/i.test(tid) || covered.has(tid)) continue;
        if (t.commentsLoaded === true) continue;
        stampedComments.push({
          id: `shell:${tid}`,
          author: '',
          body: '',
          path: t.path || '',
          line: t.line ?? null,
          side: t.side || 'RIGHT',
          threadNodeId: tid,
          resolved: Boolean(t.resolved),
          outdated: Boolean(t.outdated),
          pending: false,
          _commentsPending: true,
          commentsLoaded: false,
        });
        covered.add(tid);
      }
    }
  } catch {
    /* keep stampedComments */
  }

  const thById = new Map(
    prevTh.map((t: any) => [String(t.threadNodeId), t]).filter(([k]: any[]) => k && k !== 'undefined')
  );
  for (const t of page?.threads || []) {
    if (t?.threadNodeId) {
      const prevT: any = thById.get(String(t.threadNodeId)) || {};
      const mergedT: any = {
        ...prevT,
        ...t,
      };
      // GraphQL shell defer: explicit commentsLoaded:false never promotes to true
      if (
        page?.source === 'graphql' &&
        t.commentsLoaded === false &&
        dir !== 'ids' &&
        dir !== 'refresh'
      ) {
        mergedT.commentsLoaded = false;
        mergedT.commentIds = Array.isArray(t.commentIds) ? t.commentIds : [];
      } else if (t.commentsLoaded === false) {
        mergedT.commentsLoaded = prevT.commentsLoaded === true ? true : false;
      } else if (prevT.commentsLoaded === true || t.commentsLoaded === true) {
        mergedT.commentsLoaded = true;
      } else if (prevT.commentsLoaded === false) {
        mergedT.commentsLoaded = false;
      }
      thById.set(String(t.threadNodeId), mergedT);
    }
  }
  const reviewThreads = [...thById.values()];

  let newestIds = new Set((prevMeta.newestThreadIds || []).map(String));
  const pageIds = (page?.threads || [])
    .map((t: any) => t.threadNodeId)
    .filter(Boolean)
    .map(String);

  let newestStartCursor = prevMeta.newestStartCursor;
  let newestEndCursor = prevMeta.newestEndCursor;
  let hasOlder = prevMeta.hasOlder;

  if (dir === 'refresh' || dir === 'ids') {
    // Bulk / targeted revalidate — preserve single-cursor pagination state
  } else if (
    dir === 'newest' ||
    dir === 'older' ||
    dir === 'oldest' ||
    dir === 'newer'
  ) {
    // Single-direction: all page expansions grow the same id set and move
    // the outer cursor. Dual-window oldest seed is no longer used.
    for (const id of pageIds) newestIds.add(id);
    if (dir === 'newest' || dir === 'older') {
      if (page?.startCursor) newestStartCursor = page.startCursor;
      if (page?.endCursor && dir === 'newest') {
        newestEndCursor = page.endCursor;
      }
      hasOlder = Boolean(page?.hasPreviousPage);
    } else {
      // oldest | newer — walking forward from oldest edge uses endCursor + hasNextPage
      if (page?.startCursor && !newestStartCursor) {
        newestStartCursor = page.startCursor;
      }
      if (page?.endCursor) newestEndCursor = page.endCursor;
      hasOlder = Boolean(page?.hasNextPage);
    }
  }

  const isRest = page?.source === 'rest';
  // REST pages: totalCount is thread-shaped (not PR.review_comments). Prefer
  // page.hasMore — never invent hasMore from a comment-count vs thread-count gap.
  const totalCount = isRest
    ? Boolean(page?.hasMore)
      ? Math.max(
          reviewThreads.length,
          typeof page?.totalCount === 'number'
            ? page.totalCount
            : 0,
          Number(prevMeta.totalCount) || 0
        )
      : reviewThreads.length
    : typeof page?.totalCount === 'number'
      ? page.totalCount
      : Number(prevMeta.totalCount) || reviewThreads.length;
  const loadedThreadCount = reviewThreads.length;
  const hiddenCount = isRest
    ? Boolean(page?.hasMore)
      ? Math.max(1, totalCount - loadedThreadCount)
      : 0
    : Math.max(0, totalCount - loadedThreadCount);

  const restHasMore = isRest && Boolean(page?.hasMore);
  const meta = {
    ...prevMeta,
    totalCount,
    hiddenCount,
    loadedThreadCount,
    loadedCommentCount: stampedComments.length,
    pagesLoaded:
      dir === 'refresh' || dir === 'ids'
        ? Number(prevMeta.pagesLoaded) || 0
        : (Number(prevMeta.pagesLoaded) || 0) + (page?.pageCount || 1),
    newestStartCursor,
    newestEndCursor,
    hasOlder: isRest
      ? restHasMore
      : hiddenCount > 0 && hasOlder,
    // Dual-window retired
    oldestStartCursor: null,
    oldestEndCursor: null,
    hasNewerFromOldest: false,
    newestThreadIds: [...newestIds],
    oldestThreadIds: [],
    hasMore: isRest ? restHasMore : hiddenCount > 0,
    endCursor:
      dir === 'oldest' || dir === 'newer' ? newestEndCursor : newestStartCursor,
    // REST multi-page bookkeeping for load-all
    ...(isRest
      ? {
          source: 'rest',
          restPage:
            page?.restPage != null
              ? Number(page.restPage)
              : Number(prevMeta.restPage) || 1,
          restPerPage:
            page?.restPerPage != null
              ? Number(page.restPerPage)
              : Number(prevMeta.restPerPage) || null,
        }
      : page?.source
        ? { source: page.source }
        : {}),
  };

  let next = {
    ...detail,
    reviewComments: stampedComments,
    reviewThreads,
    reviewCommentsMeta: {
      ...(detail.reviewCommentsMeta || {}),
      loadedCount: stampedComments.length,
      hasMore: meta.hasMore,
    },
    reviewThreadsMeta: meta,
  };

  // Remote-deleted threads: GraphQL nodes(ids:) returns null — strip local zombies
  // so revalidate does not keep re-requesting dead PRRT ids forever.
  if ((dir === 'refresh' || dir === 'ids') && missingIds.length) {
    next = dropReviewThreadsFromDetail(next, missingIds);
  }
  return next;
}

/**
 * Fetch PR review threads (ids + isResolved) for resolve UI / legacy callers.
 * Returns [] on failure so REST detail still loads.
 */

export async function fetchPullReviewThreads(
  owner: any,
  repo: any,
  pullNumber: any,
  fetchImpl: any,
  token: any,
  ctx: any = null
) {
  try {
    const bundle = await fetchPullReviewThreadsBundle(
      owner,
      repo,
      pullNumber,
      fetchImpl,
      token,
      { ctx }
    );
    return bundle.threads || [];
  } catch {
    return [];
  }
}

/**
 * Full PR detail payload for the modal: header, body, files+patches,
 * issue comments, reviews, review comments, commits, checks.
 *
 * Partial by default: only the **first GraphQL page** of review threads
 * (see opts.threadsMaxPages / opts.skipReviewThreads). More pages load via
 * fetchReviewThreadsPage + mergeReviewThreadsPageIntoDetail.
 *
 * @param {{ skipReviewThreads?: boolean, threadsMaxPages?: number, threadsCursor?: string|null }} [opts]
 */
