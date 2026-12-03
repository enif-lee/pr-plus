/**
 * Property-based tests (fast-check) for core pure domain invariants and
 * historical bug-fix regressions.
 */
import { describe, expect, test } from '@rstest/core';
import fc from 'fast-check';
import { buildPrTree, flattenPrTree } from '../src/tree';
import { flattenFilesToVirtualRows, mergeLineRanges, resolveExpandRange } from '../src/modal/lib/diff-rows';
import { haveSeparatedEdits } from '../src/fetch/conflict-patch';
import {
  buildNestedFileTree,
  compareFileTreeNames,
  filterFilesByReviewMode,
  filterFilesExcludePureRenames,
} from '../src/modal/lib/file-tree';
import { filterReviewRootsForDiffNav } from '../src/modal/lib/diff-review-filter';
import { countReviewThreadTotals } from '../src/modal/lib/review-threads-group';
import { buildMergeBoxStatus, canUpdateBranch } from '../src/modal/lib/merge-box-status';
import {
  disableUntilMsFrom429,
  emptyRateLimitState,
  hasAnyRateLimitSnapshot,
  rateLimitBarPercent,
  withRateLimitSnapshot,
} from '../src/modal/lib/rate-limit';
import { injectRateLimitCostField } from '../src/modal/lib/graphql-cost-log';
import { normalizeTimelineVisibility } from '../src/modal/lib/conversation-timeline-filter';
import { buildConversationVirtualRows } from '../src/modal/lib/conversation-virtual';
import {
  replaceNewestTimelineWindow,
  singleCursorReviewThreadsMeta,
} from '../src/modal/lib/timeline-pagination';
import {
  applySuggestionToFileContent,
  parseSuggestionFences,
} from '../src/modal/lib/pr-edit-api';

describe('PBT: PR stack tree (src/tree.ts)', () => {
  test('always terminates, preserves bijection, parent ref validity, and descending sibling order', () => {
    const refArb = fc.constantFrom('main', 'feat-a', 'feat-b', 'feat-c', 'release');
    const prArb = fc
      .array(
        fc.record({
          number: fc.integer({ min: 1, max: 500 }),
          headRef: refArb,
          baseRef: refArb,
          title: fc.string({ maxLength: 20 }),
        }),
        { maxLength: 25 }
      )
      .map((arr) => arr.map((p, idx) => ({ ...p, number: p.number * 100 + idx })));

    fc.assert(
      fc.property(prArb, (prs) => {
        const forest = buildPrTree(prs);
        const flat = flattenPrTree(forest);
        expect(flat.length).toBe(prs.length);
        // Every input PR object appears exactly once
        const outSet = new Set(flat.map((x: any) => x.pr));
        expect(outSet.size).toBe(prs.length);
        for (const p of prs) expect(outSet.has(p)).toBe(true);

        // Roots descending by number; children match parent.headRef and descend by number
        for (let i = 1; i < forest.length; i++) {
          expect(forest[i - 1].pr.number).toBeGreaterThanOrEqual(forest[i].pr.number);
        }
        const checkNode = (node: any) => {
          for (let i = 0; i < node.children.length; i++) {
            const child = node.children[i];
            expect(child.pr).not.toBe(node.pr);
            expect(child.pr.baseRef).toBe(node.pr.headRef);
            if (i > 0) {
              expect(node.children[i - 1].pr.number).toBeGreaterThanOrEqual(
                child.pr.number
              );
            }
            checkNode(child);
          }
        };
        for (const r of forest) checkNode(r);
      }),
      { numRuns: 200 }
    );
  });
});

describe('PBT: Diff row flattening & gap expansion (diff-rows-core.ts)', () => {
  test('line-number bijection holds even on lines starting with ---, +++, \\, and trailing newline', () => {
    const codeLineArb = fc.oneof(
      fc.constant('-- sql comment'),
      fc.constant('---'),
      fc.constant('++counter'),
      fc.constant('+++header'),
      fc.constant('\\escaped'),
      fc.constant(''),
      fc.string({ maxLength: 30 }).filter((s) => !s.includes('\n') && !s.includes('\r'))
    );
    const opArb = fc.record({
      kind: fc.constantFrom('ctx', 'del', 'add'),
      text: codeLineArb,
    });

    fc.assert(
      fc.property(
        fc.array(opArb, { minLength: 1, maxLength: 30 }),
        fc.boolean(),
        fc.boolean(),
        (ops, addNoNewline, trailingNl) => {
          const oldLines: string[] = [];
          const newLines: string[] = [];
          const patchLines: string[] = [];
          for (const op of ops) {
            if (op.kind === 'ctx') {
              oldLines.push(op.text);
              newLines.push(op.text);
              patchLines.push(` ${op.text}`);
            } else if (op.kind === 'del') {
              oldLines.push(op.text);
              patchLines.push(`-${op.text}`);
              if (addNoNewline) patchLines.push('\\ No newline at end of file');
            } else {
              newLines.push(op.text);
              patchLines.push(`+${op.text}`);
            }
          }
          const header = `@@ -1,${oldLines.length} +1,${newLines.length} @@`;
          const patch = [header, ...patchLines].join('\n') + (trailingNl ? '\n' : '');
          const rows = flattenFilesToVirtualRows(
            [{ filename: 'f.sql', status: 'modified', additions: 1, deletions: 1, patch }],
            'unified',
            { expandAll: true }
          );

          // rowIndex === arrayIndex invariant
          rows.forEach((r: any, idx: number) => expect(r.rowIndex).toBe(idx));

          const codeRows = rows.filter(
            (r: any) =>
              r.kind === 'diff-line' &&
              (r.lineType === 'context' || r.lineType === 'add' || r.lineType === 'del')
          );
          let seenOld = 0;
          let seenNew = 0;
          for (const r of codeRows) {
            if (r.lineType === 'context' || r.lineType === 'del') {
              seenOld += 1;
              expect(r.oldLine).toBe(seenOld);
              expect(r.code).toBe(oldLines[seenOld - 1]);
            }
            if (r.lineType === 'context' || r.lineType === 'add') {
              seenNew += 1;
              expect(r.newLine).toBe(seenNew);
              expect(r.code).toBe(newLines[seenNew - 1]);
            }
          }
          expect(seenOld).toBe(oldLines.length);
          expect(seenNew).toBe(newLines.length);
        }
      ),
      { numRuns: 150 }
    );
  });

  test('leading and middle gap expansions (fromStart, fromEnd, middle) preserve strictly monotonic newLine order', () => {
    const totalLines = 80;
    const fileLines = Array.from({ length: totalLines }, (_, i) => `L${i + 1}`);
    const patch = [
      '@@ -31,3 +31,3 @@',
      ' L31',
      '-L32',
      '+L32_mod',
      ' L33',
      '@@ -70,3 +70,3 @@',
      ' L70',
      '-L71',
      '+L71_mod',
      ' L72',
    ].join('\n');

    const stepArb = fc.array(fc.constantFrom('fromStart', 'fromEnd', 'all'), {
      minLength: 1,
      maxLength: 5,
    });

    fc.assert(
      fc.property(stepArb, (steps) => {
        let ranges: Array<{ start: number; end: number }> = [];
        for (const kind of steps) {
          const rows = flattenFilesToVirtualRows(
            [{ filename: 'm.ts', status: 'modified', additions: 2, deletions: 2, patch }],
            'unified',
            {
              expandAll: true,
              expandedRanges: new Map([['m.ts', ranges]]),
              fileLineTexts: new Map([['m.ts', fileLines]]),
            }
          );

          let lastNew = 0;
          for (const r of rows) {
            if (r.kind === 'diff-line' && r.lineType === 'hunk' && r.expandAbove) {
              expect(r.expandAbove.gapStartNew).toBeGreaterThan(lastNew);
              expect(r.expandAbove.hiddenCount).toBe(
                r.expandAbove.gapEndNew - r.expandAbove.gapStartNew + 1
              );
              lastNew = r.expandAbove.gapEndNew;
            } else if (r.kind === 'diff-line' && r.newLine != null) {
              expect(r.newLine).toBeGreaterThan(lastNew);
              lastNew = r.newLine;
            }
          }

          const gap = rows.find((r: any) => r.expandAbove)?.expandAbove;
          if (!gap) break;
          const nextRange = resolveExpandRange(kind, gap);
          if (nextRange) {
            ranges = mergeLineRanges(ranges, nextRange.start, nextRange.end);
          }
        }
      }),
      { numRuns: 100 }
    );
  });
});

describe('PBT: Conflict candidate pruning soundness (conflict-patch.ts)', () => {
  test('haveSeparatedEdits === true implies non-overlapping, non-adjacent edits on common ancestor', () => {
    const buildSingleHunkPatch = (base: string[], idx: number, replacement: string) => {
      const ctxStart = Math.max(0, idx - 2);
      const ctxEnd = Math.min(base.length - 1, idx + 2);
      const oldCount = ctxEnd - ctxStart + 1;
      const body: string[] = [];
      for (let i = ctxStart; i <= ctxEnd; i++) {
        if (i === idx) {
          body.push(`-${base[i]}`);
          body.push(`+${replacement}`);
        } else {
          body.push(` ${base[i]}`);
        }
      }
      return {
        status: 'modified',
        additions: 1,
        deletions: 1,
        patch: `@@ -${ctxStart + 1},${oldCount} +${ctxStart + 1},${oldCount} @@\n${body.join('\n')}`,
      };
    };

    fc.assert(
      fc.property(
        fc.integer({ min: 8, max: 30 }),
        fc.integer({ min: 0, max: 29 }),
        fc.integer({ min: 0, max: 29 }),
        (len, rawA, rawB) => {
          const iA = rawA % len;
          const iB = rawB % len;
          const base = Array.from({ length: len }, (_, i) => `unique_line_${i}_anchor`);
          const basePatch = buildSingleHunkPatch(base, iA, `base_edit_${iA}`);
          const headPatch = buildSingleHunkPatch(base, iB, `head_edit_${iB}`);
          const separated = haveSeparatedEdits(basePatch, headPatch);
          if (separated) {
            // Must never report separated when editing the same or adjacent lines
            expect(Math.abs(iA - iB)).toBeGreaterThanOrEqual(2);
          }
        }
      ),
      { numRuns: 150 }
    );
  });
});

describe('PBT: File tree, pure renames, review filter & merge box', () => {
  test('compareFileTreeNames is a strict weak ordering (antisymmetric & transitive)', () => {
    const nameArb = fc.oneof(
      fc.constantFrom('file1.ts', 'file2.ts', 'file10.ts', 'File2.ts', 'a_1.ts', 'a_10.ts', 'a_2.ts'),
      fc.string({ minLength: 1, maxLength: 12 })
    );
    fc.assert(
      fc.property(nameArb, nameArb, nameArb, (a, b, c) => {
        const ab = Math.sign(compareFileTreeNames(a, b));
        const ba = Math.sign(compareFileTreeNames(b, a));
        expect(ab + ba).toBe(0);
        if (ab <= 0 && Math.sign(compareFileTreeNames(b, c)) <= 0) {
          expect(Math.sign(compareFileTreeNames(a, c))).toBeLessThanOrEqual(0);
        }
      }),
      { numRuns: 200 }
    );
  });

  test('filterFilesExcludePureRenames never drops files with threads on filename or previous_filename, nor modified binary renames', () => {
    const fileArb = fc.record({
      filename: fc.constantFrom('a.ts', 'b.ts', 'new.ts', 'img.png'),
      previous_filename: fc.constantFrom('old.ts', 'prev.ts', ''),
      status: fc.constantFrom('modified', 'added', 'renamed', 'moved'),
      additions: fc.integer({ min: 0, max: 3 }),
      deletions: fc.integer({ min: 0, max: 3 }),
      binary: fc.boolean(),
    });
    fc.assert(
      fc.property(
        fc.array(fileArb, { maxLength: 15 }),
        fc.dictionary(fc.constantFrom('a.ts', 'b.ts', 'new.ts', 'old.ts', 'prev.ts', 'img.png'), fc.integer({ min: 0, max: 5 })),
        fc.boolean(),
        (files, countsObj, useMap) => {
          const counts = useMap ? new Map(Object.entries(countsObj)) : countsObj;
          const kept = filterFilesExcludePureRenames(files, counts);
          for (const f of files) {
            const hasThread =
              (countsObj[f.filename] || 0) > 0 ||
              (f.previous_filename && (countsObj[f.previous_filename] || 0) > 0);
            if (hasThread || f.binary) {
              expect(kept).toContain(f);
            }
          }
        }
      ),
      { numRuns: 150 }
    );
  });

  test('filterFilesByReviewMode unresolved preserves files with submitted unresolved threads even when resolved threads carry pending replies', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5 }),
        fc.integer({ min: 0, max: 5 }),
        fc.integer({ min: 0, max: 5 }),
        (submittedUnresolved, pendingOnUnresolved, pendingOnResolved) => {
          const resolvedCount = pendingOnResolved;
          const unresolved = submittedUnresolved + pendingOnUnresolved;
          const total = unresolved + resolvedCount;
          const pending = pendingOnUnresolved + pendingOnResolved;
          const out = filterFilesByReviewMode(
            [{ filename: 'a.ts' }],
            new Map([['a.ts', total]]),
            new Map([['a.ts', unresolved]]),
            'unresolved',
            new Map([['a.ts', pending]])
          );
          expect(out.length).toBe(1);
        }
      ),
      { numRuns: 100 }
    );
  });

  test('filterReviewRootsForDiffNav with allowedPaths matches countReviewThreadTotals on valid paths', () => {
    const pathArb = fc.constantFrom('a.ts', 'b.ts', 'c.ts', '');
    const commentArb = fc
      .array(
        fc.record({
          path: pathArb,
          resolved: fc.boolean(),
          pending: fc.boolean(),
          author: fc.constantFrom('alice', 'bob'),
        }),
        { maxLength: 20 }
      )
      .map((arr) => arr.map((c, idx) => ({ ...c, id: idx + 1 })));

    fc.assert(
      fc.property(commentArb, (comments) => {
        const allowed = new Set(['a.ts', 'b.ts']);
        const allFilter = {
          statuses: ['unresolved', 'resolved', 'pending'] as any,
          authors: [],
        };
        const navAll = filterReviewRootsForDiffNav(comments, allFilter, allowed);
        const totals = countReviewThreadTotals(comments, { allowedPaths: allowed });
        expect(navAll.length).toBe(totals.total);
        for (const r of navAll) {
          expect(allowed.has(r.path)).toBe(true);
        }
      }),
      { numRuns: 150 }
    );
  });

  test('buildMergeBoxStatus is case-insensitive on state and canUpdateBranch falls back on null behindBy', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('open', 'OPEN', 'Open', 'closed', 'CLOSED', 'merged', 'MERGED'),
        fc.boolean(),
        (state, mergeable) => {
          const a = buildMergeBoxStatus({ state, mergeable, mergeableState: 'clean' });
          const b = buildMergeBoxStatus({ state: state.toLowerCase(), mergeable, mergeableState: 'clean' });
          expect(a.kind).toBe(b.kind);
        }
      ),
      { numRuns: 50 }
    );

    expect(
      canUpdateBranch({ state: 'OPEN', behindBy: null, behind_by: null, mergeStateStatus: 'BEHIND' })
    ).toBe(true);
    expect(
      canUpdateBranch({ state: 'open', behindBy: '', behind_by: '', mergeableState: 'behind' })
    ).toBe(true);
  });

  test('buildNestedFileTree contains every input file exactly once', () => {
    const fileArb = fc.uniqueArray(
      fc.tuple(
        fc.constantFrom('src', 'lib', 'tests'),
        fc.constantFrom('a', 'b', 'dir1', 'dir2'),
        fc.integer({ min: 1, max: 30 }).map((n) => `f${n}.ts`)
      ).map(([d1, d2, f]) => `${d1}/${d2}/${f}`),
      { maxLength: 40 }
    );
    fc.assert(
      fc.property(fileArb, (paths) => {
        const tree = buildNestedFileTree(paths.map((filename) => ({ filename })));
        const found: string[] = [];
        const walk = (nodes: any[]) => {
          for (const n of nodes) {
            if (n.type === 'file') found.push(n.path);
            else if (n.children) walk(n.children);
          }
        };
        walk(tree);
        expect(found.length).toBe(paths.length);
        expect(new Set(found)).toEqual(new Set(paths));
      }),
      { numRuns: 100 }
    );
  });
});

describe('PBT: Rate limit, GraphQL cost injection, timeline & suggestions', () => {
  test('rateLimitBarPercent handles null remaining via used fallback; hasAnyRateLimitSnapshot checks byHost', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10000 }),
        fc.integer({ min: 0, max: 10000 }),
        (limit, used) => {
          const pct = rateLimitBarPercent({
            resource: 'core',
            limit,
            remaining: null,
            used,
            reset: null,
            updatedAt: 1,
          });
          const expected = Math.max(0, Math.min(100, Math.round(((limit - used) / limit) * 100)));
          expect(pct).toBe(expected);
        }
      ),
      { numRuns: 100 }
    );

    const gheOnly = withRateLimitSnapshot(
      emptyRateLimitState(),
      { resource: 'core', limit: 5000, remaining: 4999, used: 1, reset: 0, updatedAt: 1 },
      'ghe.corp.example'
    );
    expect(hasAnyRateLimitSnapshot(gheOnly)).toBe(true);

    // Secondary 429 with remaining > 0 must use retry-after, not 60-min reset window
    const nowMs = 1_700_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);
    expect(
      disableUntilMsFrom429(
        {
          'x-ratelimit-remaining': '4500',
          'x-ratelimit-reset': String(nowSec + 3000),
          'retry-after': '60',
        },
        nowMs
      )
    ).toBe(nowMs + 60_000);
    // Past reset must still honor retry-after
    expect(
      disableUntilMsFrom429(
        {
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': String(nowSec - 10),
          'retry-after': '45',
        },
        nowMs
      )
    ).toBe(nowMs + 45_000);
  });

  test('injectRateLimitCostField never touches mutations and injects into query op even with leading or trailing fragments', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('Q1', 'PullsList', 'PrCore'),
        fc.boolean(),
        fc.boolean(),
        (opName, leadingFrag, trailingFrag) => {
          const lead = leadingFrag ? 'fragment Lead on PullRequest { id }\n' : '';
          const trail = trailingFrag ? '\nfragment Trail on User { login }' : '';
          const query = `${lead}query ${opName} { viewer { login } }${trail}`;
          const out = injectRateLimitCostField(query);
          const opIdx = out.indexOf(`query ${opName}`);
          const rlIdx = out.indexOf('rateLimit {');
          expect(rlIdx).toBeGreaterThan(opIdx);
          if (trailingFrag) {
            expect(rlIdx).toBeLessThan(out.indexOf('fragment Trail'));
          }
          // Idempotent on second call
          expect(injectRateLimitCostField(out)).toBe(out);
        }
      ),
      { numRuns: 60 }
    );

    fc.assert(
      fc.property(fc.constantFrom('Resolve', 'AddReaction', 'Submit'), (name) => {
        const mut = `mutation ${name} { resolveReviewThread(input: {}) { thread { id } } }`;
        expect(injectRateLimitCostField(mut)).toBe(mut);
      }),
      { numRuns: 20 }
    );
  });

  test('normalizeTimelineVisibility migrates legacy 7-key maps even when comments boolean is present', () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        (labels, title, milestone, referenced, assignees, reviewers, comments) => {
          const out = normalizeTimelineVisibility({
            labels,
            title,
            milestone,
            referenced,
            assignees,
            reviewers,
            comments,
          });
          expect(out.events).toBe(labels || title || milestone || referenced);
          expect(out.participants).toBe(assignees || reviewers);
          expect(out.comments).toBe(comments);
          expect(out['review-threads']).toBe(true);
        }
      ),
      { numRuns: 128 }
    );
  });

  test('buildConversationVirtualRows produces strictly unique keys when distinct item kinds share numeric IDs', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.integer({ min: 1, max: 5 }),
            kind: fc.constantFrom('issue-comment', 'review', 'review-thread', 'event'),
          }),
          { minLength: 1, maxLength: 15 }
        ),
        (raw) => {
          const seen = new Set<string>();
          const items = raw
            .map((it) => ({ ...it, key: `${it.kind}-${it.id}` }))
            .filter((it) => {
              if (seen.has(it.key)) return false;
              seen.add(it.key);
              return true;
            });
          const rows = buildConversationVirtualRows({ topItems: items, items });
          const keys = rows.map((r) => r.key);
          expect(new Set(keys).size).toBe(keys.length);
        }
      ),
      { numRuns: 100 }
    );
  });

  test('replaceNewestTimelineWindow preserves boundary timestamp ties', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10 }),
        fc.integer({ min: 1, max: 10 }),
        (olderCount, newerCount) => {
          const sameTs = '2026-01-01T00:00:00Z';
          const prev = Array.from({ length: olderCount + newerCount }, (_, i) => ({
            id: i + 1,
            at: sameTs,
            isMinimized: i === 0 ? true : false,
          }));
          const next = prev.slice(olderCount).map((x) => ({ id: x.id, at: x.at }));
          const out = replaceNewestTimelineWindow(prev, next, { complete: false });
          expect(out.length).toBe(prev.length);
        }
      ),
      { numRuns: 60 }
    );

    const meta = singleCursorReviewThreadsMeta({
      direction: 'oldest',
      threads: [{ threadNodeId: 'PRRT_1' }],
      totalCount: 1,
      hasNextPage: true,
      startCursor: 'S',
      endCursor: 'E',
    });
    expect(meta.hasMore).toBe(true);
    expect(meta.endCursor).toBe('E');
  });

  test('applySuggestionToFileContent never throws on null/undefined suggestion and parseSuggestionFences only peels line-start fences', () => {
    expect(() =>
      applySuggestionToFileContent('a\nb\n', { startLine: 1, endLine: 1, suggestion: null })
    ).not.toThrow();
    expect(() =>
      applySuggestionToFileContent('a\nb\n', { startLine: 1, endLine: 1, suggestion: undefined })
    ).not.toThrow();

    fc.assert(
      fc.property(fc.string({ maxLength: 40 }).filter((s) => !s.includes('```') && !s.includes('\n')), (prefix) => {
        if (!prefix.trim()) return;
        const md = `${prefix} \`\`\`suggestion\nnot a fence\n\`\`\``;
        const parsed = parseSuggestionFences(md);
        expect(parsed.some((p: any) => p.type === 'suggestion')).toBe(false);
      }),
      { numRuns: 60 }
    );
  });
});
