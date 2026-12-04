/**
 * Property-based async interleaving tests for cross-PR isolation in
 * domain-mutations.ts & review-actions.ts.
 *
 * Verifies that arbitrary interleavings of PR switches, confirm dialogs, and
 * out-of-order network resolutions NEVER write PR #A's mutations into PR #B.
 */
import { describe, expect, test } from '@rstest/core';
import fc from 'fast-check';
import { installPrModalMutations } from '../src/modal/commands/domain-mutations';
import { installReviewActions } from '../src/modal/commands/review-actions';

type Deferred<T = any> = {
  promise: Promise<T>;
  resolve: (v?: T) => void;
  reject: (e?: any) => void;
};

function deferred<T = any>(): Deferred<T> {
  let resolve!: (v?: T) => void;
  let reject!: (e?: any) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('PBT: Cross-PR async mutation isolation (domain-mutations + review-actions)', () => {
  test('arbitrary PR switches + out-of-order network/confirm resolutions never cross-contaminate PR stores', async () => {
    type Action =
      | { type: 'switch'; pr: number }
      | { type: 'start'; op: 'body' | 'title' | 'close' | 'subscribe' | 'labels' | 'comment'; pr?: number }
      | { type: 'resolveNext'; ok: boolean }
      | { type: 'confirmNext'; ok: boolean };

    const actionArb: fc.Arbitrary<Action> = fc.oneof(
      fc.record({ type: fc.constant('switch' as const), pr: fc.constantFrom(1, 2, 3) }),
      fc.record({
        type: fc.constant('start' as const),
        op: fc.constantFrom('body', 'title', 'close', 'subscribe', 'labels', 'comment'),
      }),
      fc.record({ type: fc.constant('resolveNext' as const), ok: fc.boolean() }),
      fc.record({ type: fc.constant('confirmNext' as const), ok: fc.boolean() })
    );

    const prevFetch = (globalThis as any).PRTreeFetch;
    try {
      await fc.assert(
        fc.asyncProperty(fc.array(actionArb, { minLength: 4, maxLength: 20 }), async (actions) => {
          const stores: Record<number, any> = {
            1: { owner: 'org', repo: 'repo', number: 1, title: 'T1', body: 'B1', state: 'open', subscribed: false, labels: [], comments: [], reviewComments: [] },
            2: { owner: 'org', repo: 'repo', number: 2, title: 'T2', body: 'B2', state: 'open', subscribed: false, labels: [], comments: [], reviewComments: [] },
            3: { owner: 'org', repo: 'repo', number: 3, title: 'T3', body: 'B3', state: 'open', subscribed: false, labels: [], comments: [], reviewComments: [] },
          };
          let activePr = 1;
          const pendingNet: Array<{ pr: number; op: string; d: Deferred; payload: any }> = [];
          const pendingConfirms: Array<{ d: Deferred<boolean> }> = [];
          const inFlightPromises: Promise<any>[] = [];
          // actionBusy is one session-wide flag (modal-store); never reset on PR switch.
          let actionBusy = false;

          const bindPr = (n: number) => {
            activePr = n;
            mutD.detail = stores[n];
            mutD.detailRef.current = stores[n];
            mutD.prIdentity = `org/repo#${n}`;
            // Mirror props-build.ts:1391: bound to CURRENT active PR n!
            mutD.onPatchDetail = (patch: Record<string, unknown>) => {
              stores[n] = { ...stores[n], ...patch };
              mutD.detail = stores[n];
              mutD.detailRef.current = stores[n];
              return { status: 'applied' };
            };
          };

          const mutD: Record<string, any> = {
            detail: stores[1],
            detailRef: { current: stores[1] },
            prIdentity: 'org/repo#1',
            onPatchDetail: null,
            setActionBusy: (v: boolean) => {
              actionBusy = Boolean(v);
            },
            setActionMsg: () => {},
            setEditingBody: () => {},
            setEditingComment: () => {},
            setCommentText: () => {},
            setPendingReview: () => {},
            requestClose: () => {},
            requestConfirm: () => {
              const c = deferred<boolean>();
              pendingConfirms.push({ d: c });
              return c.promise;
            },
            onRefresh: async () => {},
          };
          bindPr(1);

          (globalThis as any).PRTreeFetch = {
            updatePullRequest: (_o: string, _r: string, num: number, patch: any) => {
              const def = deferred();
              pendingNet.push({ pr: num, op: 'updatePullRequest', d: def, payload: patch });
              return def.promise;
            },
            closePullRequest: (_o: string, _r: string, num: number) => {
              const def = deferred();
              pendingNet.push({ pr: num, op: 'closePullRequest', d: def, payload: null });
              return def.promise;
            },
            setIssueSubscription: (_o: string, _r: string, num: number, opts: any) => {
              const def = deferred();
              pendingNet.push({ pr: num, op: 'setIssueSubscription', d: def, payload: opts });
              return def.promise;
            },
            setIssueLabels: (_o: string, _r: string, num: number, labels: any) => {
              const def = deferred();
              pendingNet.push({ pr: num, op: 'setIssueLabels', d: def, payload: labels });
              return def.promise;
            },
            postIssueComment: (_o: string, _r: string, num: number, body: string) => {
              const def = deferred();
              pendingNet.push({ pr: num, op: 'postIssueComment', d: def, payload: body });
              return def.promise;
            },
          };

          const muts = installPrModalMutations(mutD);
          mutD.commitCommentListPatch = muts.commitCommentListPatch;
          const rev = installReviewActions(mutD);

          let seq = 0;
          for (const act of actions) {
            if (act.type === 'switch') {
              bindPr(act.pr);
            } else if (act.type === 'start') {
              seq += 1;
              const originPr = activePr;
              if (act.op === 'body') {
                inFlightPromises.push(muts.onSaveBody(`BODY_FROM_PR${originPr}_${seq}`));
              } else if (act.op === 'title') {
                inFlightPromises.push(muts.onEditTitle(`TITLE_FROM_PR${originPr}_${seq}`));
              } else if (act.op === 'close') {
                inFlightPromises.push(muts.onClosePr());
              } else if (act.op === 'subscribe') {
                inFlightPromises.push(muts.onSubscribe(true));
              } else if (act.op === 'labels') {
                inFlightPromises.push(muts.applySetLabels([`LBL_PR${originPr}_${seq}`]));
              } else if (act.op === 'comment') {
                inFlightPromises.push(
                  rev.onLeaveReviewAction('issue-comment', { body: `CMT_FROM_PR${originPr}_${seq}` })
                );
              }
            } else if (act.type === 'confirmNext' && pendingConfirms.length) {
              const item = pendingConfirms.shift()!;
              item.d.resolve(act.ok);
              await Promise.resolve();
              await Promise.resolve();
            } else if (act.type === 'resolveNext' && pendingNet.length) {
              const item = pendingNet.shift()!;
              if (act.ok) {
                if (item.op === 'setIssueLabels') {
                  item.d.resolve((item.payload || []).map((name: string) => ({ name, color: '' })));
                } else if (item.op === 'postIssueComment') {
                  item.d.resolve({ id: 1000 + seq, body: item.payload, user: { login: 'me' } });
                } else if (item.op === 'setIssueSubscription') {
                  item.d.resolve({ subscribed: Boolean(item.payload?.subscribed) });
                } else {
                  item.d.resolve({});
                }
              } else {
                item.d.reject(new Error('network fail'));
              }
              await Promise.resolve();
              await Promise.resolve();
            }
          }

          // Drain remaining confirms & network calls in reverse order (worst-case stale order)
          while (pendingConfirms.length) {
            pendingConfirms.pop()!.d.resolve(true);
            await Promise.resolve();
          }
          while (pendingNet.length) {
            const item = pendingNet.pop()!;
            item.d.resolve(
              item.op === 'setIssueLabels'
                ? (item.payload || []).map((name: string) => ({ name, color: '' }))
                : item.op === 'postIssueComment'
                  ? { id: 9000, body: item.payload, user: { login: 'me' } }
                  : {}
            );
            await Promise.resolve();
          }
          await Promise.allSettled(inFlightPromises);

          // INVARIANT: once every in-flight action settles, the busy lock is released
          // (even when the user switched PRs mid-flight).
          expect(actionBusy).toBe(false);

          // INVARIANT: No PR #k ever contains body, title, label, or comment authored for PR #j (j !== k)
          for (const k of [1, 2, 3]) {
            const s = stores[k];
            for (const other of [1, 2, 3]) {
              if (other === k) continue;
              expect(String(s.body || '')).not.toContain(`BODY_FROM_PR${other}_`);
              expect(String(s.title || '')).not.toContain(`TITLE_FROM_PR${other}_`);
              for (const lbl of s.labels || []) {
                expect(String(lbl?.name || lbl)).not.toContain(`LBL_PR${other}_`);
              }
              for (const c of s.comments || []) {
                expect(String(c?.body || '')).not.toContain(`CMT_FROM_PR${other}_`);
              }
            }
          }
        }),
        { numRuns: 100 }
      );
    } finally {
      (globalThis as any).PRTreeFetch = prevFetch;
    }
  });
});
