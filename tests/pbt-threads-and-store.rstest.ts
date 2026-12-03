/**
 * Property-based & fc.commands state-machine tests for review threads,
 * detail-store, set-authority, and detail-idb.
 */
import { describe, expect, test } from "@rstest/core";
import fc from "fast-check";
import { groupReviewThreads } from "../src/modal/lib/review-threads-group";
import {
  hydrateReviewCommentsInPlace,
  mergeThreadCommentsBulkIntoDetail,
} from "../src/modal/lib/review-threads-map";
import { newestThreadsPageMatchesCache } from "../src/modal/lib/review-threads-transport";
import {
  dropReviewThreadsFromDetail,
  mergeReviewThreadsPageIntoDetail,
} from "../src/fetch/review-threads-bulk";
// Production page/host path: PRTreeFetch.mergeReviewThreadsPageIntoDetail → *Local copies
import {
  dropReviewThreadsFromDetailLocal,
  mergeReviewThreadsPageIntoDetailLocal,
} from "../src/content-bridge/bridge-threads-local";
import {
  mergeCommentsHostFirst,
  noteDiscardedPendingBodies,
} from "../src/modal/lib/stale-local-review";
import {
  applyComments,
  applyPeopleMetaAuthorityToCore,
  applyThreadsFromMergedDetail,
  buildPeopleMetaAuthority,
  fromAppDetail,
  mergeProgressiveSidesIntoFlat,
  toAppDetail,
} from "../src/modal/lib/detail-store";

describe("PBT: Review threads grouping, merge & drop invariants", () => {
  test("groupReviewThreads partitions arbitrary reply graphs (multi-hop + cycles) without dropping comments", () => {
    const graphArb = fc
      .integer({ min: 1, max: 15 })
      .chain((n) =>
        fc.array(fc.option(fc.integer({ min: 1, max: n }), { nil: null }), {
          minLength: n,
          maxLength: n,
        }),
      )
      .map((parents) =>
        parents.map((p, idx) => ({
          id: idx + 1,
          inReplyToId: p,
          path: "a.ts",
          line: 1,
          body: `c${idx + 1}`,
          createdAt: `2026-01-01T00:00:${String(idx).padStart(2, "0")}Z`,
        })),
      );

    fc.assert(
      fc.property(graphArb, (comments) => {
        const threads = groupReviewThreads(comments);
        const totalOut = threads.reduce(
          (acc: number, t: any) => acc + t.count,
          0,
        );
        expect(totalOut).toBe(comments.length);
        const outIds = new Set<number>();
        for (const t of threads) {
          outIds.add(t.root.id);
          for (const r of t.replies) outIds.add(r.id);
        }
        expect(outIds.size).toBe(comments.length);
      }),
      { numRuns: 200 },
    );
  });

  test.each([
    ["fetch", dropReviewThreadsFromDetail],
    ["content-bridge Local", dropReviewThreadsFromDetailLocal],
  ] as const)(
    "dropReviewThreadsFromDetail (%s) is strictly idempotent on threads, totalCount, and hiddenCount",
    (_name, dropFn) => {
      fc.assert(
        fc.property(
          fc.integer({ min: 1, max: 12 }),
          fc.integer({ min: 0, max: 20 }),
          fc.array(fc.integer({ min: 1, max: 15 }), {
            minLength: 1,
            maxLength: 6,
          }),
          (loaded, extraHidden, dropNums) => {
            const threads = Array.from({ length: loaded }, (_, i) => ({
              threadNodeId: `PRRT_${i + 1}`,
              commentIds: [i + 1],
            }));
            const comments = threads.map((t, i) => ({
              id: i + 1,
              threadNodeId: t.threadNodeId,
              body: "x",
              author: "a",
            }));
            const detail: any = {
              reviewThreads: threads,
              reviewComments: comments,
              reviewThreadsMeta: {
                totalCount: loaded + extraHidden,
                hiddenCount: extraHidden,
                loadedThreadCount: loaded,
              },
            };
            const dropIds = dropNums.map((n) => `PRRT_${n}`);
            const d1 = dropFn(detail, dropIds);
            const d2 = dropFn(d1, dropIds);
            expect(d2.reviewThreads).toEqual(d1.reviewThreads);
            expect(d2.reviewThreadsMeta.totalCount).toBe(
              d1.reviewThreadsMeta.totalCount,
            );
            expect(d2.reviewThreadsMeta.hiddenCount).toBe(
              d1.reviewThreadsMeta.hiddenCount,
            );
            expect(d2.reviewThreadsMeta.loadedThreadCount).toBe(
              d1.reviewThreadsMeta.loadedThreadCount,
            );
          },
        ),
        { numRuns: 150 },
      );
    },
  );

  test("newestThreadsPageMatchesCache compares commentCount (not truncated shell commentIds.length)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10 }),
        fc.integer({ min: 1, max: 10 }),
        (pageCount, cacheCount) => {
          const page = {
            threads: [
              {
                threadNodeId: "PRRT_1",
                commentIds: [1], // GraphQL shell first:1 preview
                commentCount: pageCount,
                resolved: false,
              },
            ],
            totalCount: 1,
          };
          const cached = {
            reviewThreads: [
              {
                threadNodeId: "PRRT_1",
                commentIds: Array.from({ length: cacheCount }, (_, i) => i + 1),
                commentCount: cacheCount,
                resolved: false,
              },
            ],
            reviewThreadsMeta: { totalCount: 1 },
          };
          const res = newestThreadsPageMatchesCache(page, cached);
          if (pageCount === cacheCount) {
            expect(res.match).toBe(true);
          } else {
            expect(res.match).toBe(false);
            expect(res.reason).toBe("comment-count");
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  test("mergeReviewThreadsPageIntoDetail preserves pending replies, keeps shell commentsLoaded:false, and sets oldest endCursor", () => {
    const baseDetail: any = {
      reviewThreads: [],
      reviewComments: [
        {
          id: 500,
          pending: true,
          pendingReviewId: 99,
          threadNodeId: "PRRT_1",
          body: "my pending reply",
          author: "me",
        },
      ],
      reviewThreadsMeta: { totalCount: 2, loadedThreadCount: 0 },
    };
    const shellPage: any = {
      source: "graphql",
      threads: [
        {
          threadNodeId: "PRRT_1",
          commentsLoaded: false,
          commentIds: [100],
          commentCount: 5,
          resolved: false,
        },
      ],
      comments: [
        { id: 100, threadNodeId: "PRRT_1", body: "root", author: "alice" },
      ],
      totalCount: 2,
      startCursor: "START_C",
      endCursor: "END_C",
      hasNextPage: true,
      hasPreviousPage: false,
    };

    const mergedRefresh = mergeReviewThreadsPageIntoDetail(
      baseDetail,
      shellPage,
      "refresh",
    );
    expect(mergedRefresh.reviewThreads[0].commentsLoaded).toBe(false);
    expect(
      mergedRefresh.reviewComments.some((c: any) => c.id === 500 && c.pending),
    ).toBe(true);

    const mergedOldest = mergeReviewThreadsPageIntoDetail(
      baseDetail,
      shellPage,
      "oldest",
    );
    expect(mergedOldest.reviewThreadsMeta.endCursor).toBe("END_C");
  });

  test.each([
    ["newest", false],
    ["older", false],
    ["refresh", false],
    ["ids", false],
    // Production: manifest loads pure review-threads.js → hydrateReviewCommentsInPlace path
    ["refresh", true],
    ["ids", true],
  ] as const)(
    "content-bridge mergeReviewThreadsPageIntoDetailLocal (%s, pure global: %s) keeps live pending replies",
    (dir, withPure) => {
      const g = globalThis as any;
      const prevPure = g.PRModalReviewThreads;
      g.PRModalReviewThreads = withPure
        ? { hydrateReviewCommentsInPlace }
        : undefined;
      try {
        fc.assert(
          fc.property(
            fc.boolean(),
            fc.integer({ min: 1, max: 4 }),
            (shellDeferred, nPending) => {
              const pending = Array.from({ length: nPending }, (_, i) => ({
                id: 500 + i,
                pending: true,
                threadNodeId: "PRRT_1",
                body: `pending ${i}`,
                author: "me",
              }));
              const detail: any = {
                reviewThreads: [{ threadNodeId: "PRRT_1", commentIds: [100] }],
                reviewComments: [
                  {
                    id: 100,
                    threadNodeId: "PRRT_1",
                    body: "root",
                    author: "alice",
                  },
                  ...pending,
                ],
                reviewThreadsMeta: { totalCount: 1, loadedThreadCount: 1 },
              };
              const page: any = {
                source: "graphql",
                threads: [
                  {
                    threadNodeId: "PRRT_1",
                    commentsLoaded: shellDeferred ? false : true,
                    commentIds: [100],
                    commentCount: 1 + nPending,
                  },
                ],
                comments: [
                  {
                    id: 100,
                    threadNodeId: "PRRT_1",
                    body: "root",
                    author: "alice",
                  },
                ],
                totalCount: 1,
              };
              const merged = mergeReviewThreadsPageIntoDetailLocal(
                detail,
                page,
                dir,
              );
              for (const p of pending) {
                expect(
                  merged.reviewComments.some(
                    (c: any) => c.id === p.id && c.pending,
                  ),
                ).toBe(true);
              }
            },
          ),
          { numRuns: 50 },
        );
      } finally {
        g.PRModalReviewThreads = prevPure;
      }
    },
  );

  test("mergeThreadCommentsBulkIntoDetail: bulk empty does not wipe preview", () => {
    const detail = {
      reviewThreads: [
        { threadNodeId: "PRRT_1", commentsLoaded: false, commentIds: [1] },
      ],
      reviewComments: [
        { id: 1, threadNodeId: "PRRT_1", body: "preview", author: "alice" },
      ],
    };
    const merged = mergeThreadCommentsBulkIntoDetail(detail, {
      threads: [{ threadNodeId: "PRRT_1", commentsLoaded: false }],
      comments: [],
    });
    expect(merged.reviewThreads[0].commentsLoaded).toBe(false);
    expect(merged.reviewComments).toHaveLength(1);
  });
});

describe("PBT: Detail store, set-authority & people-meta invariants", () => {
  test("mergeCommentsHostFirst never drops non-ghost host comments and fills whitespace-only host bodies from cache", () => {
    const commentArb = fc
      .array(
        fc.record({
          id: fc.integer({ min: 1, max: 20 }),
          body: fc.constantFrom("real", "   ", "", "hello"),
          author: fc.constantFrom("alice", "bob"),
        }),
        { maxLength: 10 },
      )
      .map((arr) => {
        const seen = new Set<number>();
        return arr.filter((c) =>
          seen.has(c.id) ? false : (seen.add(c.id), true),
        );
      });

    fc.assert(
      fc.property(commentArb, commentArb, (host, cache) => {
        const prog = mergeCommentsHostFirst(host, cache, {
          hostAuthoritative: false,
        });
        const progIds = new Set(prog.map((c) => String(c.id)));
        for (const h of host) {
          expect(progIds.has(String(h.id))).toBe(true);
        }

        const auth = mergeCommentsHostFirst(host, cache, {
          hostAuthoritative: true,
        });
        const hostIds = new Set(host.map((h) => String(h.id)));
        for (const c of auth) {
          expect(hostIds.has(String(c.id))).toBe(true);
        }
        // Whitespace fill check
        const cacheMap = new Map(cache.map((c) => [String(c.id), c]));
        for (const h of host) {
          const c = cacheMap.get(String(h.id));
          if (!h.body.trim() && c && c.body.trim()) {
            const merged = auth.find((x) => String(x.id) === String(h.id));
            expect(String(merged?.body || "").trim()).toBe(c.body.trim());
          }
        }
      }),
      { numRuns: 150 },
    );
  });

  test("discarded pending body tombstone never deletes published comments from other authors", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("nit", "LGTM", "fix typo", "please rename"),
        fc.constantFrom("bob", "carol", "dave"),
        (body, otherAuthor) => {
          const pr: any = {
            owner: "org",
            repo: "repo",
            number: 42,
            viewerLogin: "me",
            viewerPendingReview: null,
            reviewComments: [
              { id: 999, author: otherAuthor, body, pending: false },
            ],
          };
          noteDiscardedPendingBodies(pr, [body]);
          const store = fromAppDetail(pr);
          const flat = toAppDetail(store);
          expect(flat.reviewComments.some((c: any) => c.id === 999)).toBe(true);

          applyThreadsFromMergedDetail(store, {
            ...pr,
            reviewComments: [
              { id: 999, author: otherAuthor, body, pending: false },
            ],
          });
          expect(
            store.threads.reviewComments.some((c: any) => c.id === 999),
          ).toBe(true);
          expect(store.deletedReviewCommentIds || []).not.toContain("999");
        },
      ),
      { numRuns: 60 },
    );
  });

  test("people-meta authority never matches across repos when owner or repo is empty", () => {
    const auth = buildPeopleMetaAuthority(
      { assignees: ["alice"] },
      { owner: "", repo: "", number: 1 },
    );
    const core = {
      owner: "other-org",
      repo: "other-repo",
      number: 1,
      assignees: [],
    };
    const res = applyPeopleMetaAuthorityToCore(core, auth, {
      owner: "other-org",
      repo: "other-repo",
      number: 1,
    });
    expect(res.fullyMatched).toBe(false);
    expect(res.flat?.assignees).toEqual([]);
  });

  test("fc.commands state machine: detail-store preserves id-less timelineEvents, VPR consistency, and snapshot meta alignment", () => {
    type Model = { idlessCount: number };
    type Real = { store: any };

    class ApplyIdlessEventCmd implements fc.Command<Model, Real> {
      constructor(readonly label: string) {}
      check() {
        return true;
      }
      run(m: Model, r: Real) {
        applyComments(r.store, r.store.comments.items, {
          timelineEvents: [
            { id: 1, event: "closed" },
            { event: "labeled", label: this.label },
          ],
        });
        m.idlessCount = 1;
        // Id-less events come from the newest list only — re-applies never duplicate.
        const idless = (r.store.comments.timelineEvents || []).filter(
          (e: any) => e && e.id == null,
        );
        expect(idless).toEqual([{ event: "labeled", label: this.label }]);
        expect(idless.length).toBe(m.idlessCount);
      }
      toString() {
        return `ApplyIdlessEvent(${this.label})`;
      }
    }

    class ClearVprThreadsCmd implements fc.Command<Model, Real> {
      check() {
        return true;
      }
      run(_m: Model, r: Real) {
        applyThreadsFromMergedDetail(r.store, {
          owner: "o",
          repo: "r",
          number: 1,
          viewerPendingReview: null,
          reviewComments: [
            {
              id: 10,
              pending: false,
              pendingReviewId: "PRR_1",
              body: "demoted",
            },
            { id: 20, pending: false, author: "bob", body: "published" },
          ],
        });
        expect(r.store.pendingReview).toBeNull();
        expect(r.store.threads.reviewComments.map((c: any) => c.id)).toEqual([
          20,
        ]);
      }
      toString() {
        return "ClearVprThreads";
      }
    }

    class MergeProgressiveCmd implements fc.Command<Model, Real> {
      check() {
        return true;
      }
      run(_m: Model, r: Real) {
        const cur = toAppDetail(r.store);
        const merged = mergeProgressiveSidesIntoFlat(
          {
            ...cur,
            reviewThreads: [{ threadNodeId: "PRRT_1" }],
            reviewComments: [
              { id: 1, body: "a", author: "a" },
              { id: 2, body: "b", author: "b" },
            ],
            reviewThreadsMeta: { totalCount: 1 },
            _sideSettled: { comments: false },
          },
          {
            ...cur,
            reviewThreads: [
              { threadNodeId: "PRRT_1" },
              { threadNodeId: "PRRT_2" },
            ],
            reviewComments: [{ id: 1, body: "a", author: "a" }],
            reviewThreadsMeta: { totalCount: 2 },
            _sideSettled: { comments: false },
          },
        );
        // Since next won reviewThreads (2 > 1), next's reviewThreadsMeta must stay
        expect(merged.reviewThreadsMeta.totalCount).toBe(2);
      }
      toString() {
        return "MergeProgressive";
      }
    }

    const cmds = fc.commands(
      [
        fc
          .string({ minLength: 1, maxLength: 6 })
          .map((s) => new ApplyIdlessEventCmd(s)),
        fc.constant(new ClearVprThreadsCmd()),
        fc.constant(new MergeProgressiveCmd()),
      ],
      { maxCommands: 12 },
    );

    fc.assert(
      fc.property(cmds, (seq) => {
        const store = fromAppDetail({
          owner: "o",
          repo: "r",
          number: 1,
          viewerPendingReview: { id: "PRR_1" },
          reviewComments: [
            { id: 10, pending: true, pendingReviewId: "PRR_1", body: "p" },
          ],
        });
        fc.modelRun(
          () => ({ model: { idlessCount: 0 }, real: { store } }),
          seq,
        );
      }),
      { numRuns: 50 },
    );
  });
});
