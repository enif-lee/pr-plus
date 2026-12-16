import { describe, expect, test } from '@rstest/core';
import { JSDOM } from 'jsdom';
import {
  buildPaletteCommands,
  filterPaletteCommands,
  scoreInitialism,
} from '../src/modal/lib/command-palette';
import { runPaletteCommand } from '../src/modal/app/pr-modal-run-palette';
import { collectPaletteControls } from '../src/modal/lib/command-palette-ui';
import {
  buildPullsPaletteHelpEntries,
  buildPullsPaletteItems,
  resolveActivateIndex,
} from '../src/pulls-palette-actions';

const detail = { owner: 'o', repo: 'r', baseRef: 'main', headRef: 'feature/topic' };

function fixture(html: string) {
  const dom = new JSDOM(`<main>${html}</main>`);
  const root = dom.window.document.querySelector('main')!;
  for (const el of root.querySelectorAll('button, [data-prp-composer-root]')) {
    Object.defineProperty(el, 'getBoundingClientRect', { value: () => ({ width: 10, height: 10 }) });
    Object.defineProperty(el, 'getClientRects', { value: () => [{ width: 10, height: 10 }] });
  }
  return { root, close: () => dom.window.close() };
}

describe('command palette UI parity', () => {
  test('finds both copy actions in either layout, without an inert current-base row', () => {
    for (const layoutMode of ['diff', 'conversation']) {
      const commands = buildPaletteCommands(detail, { layoutMode });
      expect(filterPaletteCommands(commands, 'copy branch').map((c) => c.payload.branch)).toEqual(['base', 'head']);
      expect(commands.some((c) => c.id === 'base-current')).toBe(false);
      expect(filterPaletteCommands(commands, 'open branch').map((c) => c.payload.branch)).toEqual(['base', 'head']);
    }
    expect(filterPaletteCommands(buildPaletteCommands({ ...detail, headRef: ' ' }), 'copy branch').map((c) => c.payload.branch)).toEqual(['base']);
  });

  test('localizes branch actions and hides unavailable Conversation commands from Diff', () => {
    for (const locale of ['ko', 'ja', 'zh_CN']) {
      const commands = buildPaletteCommands({ ...detail, requestedReviewers: ['alice'] }, { layoutMode: 'diff', locale });
      expect(commands.find((c) => c.id === 'copy-base-branch').title).not.toBe('Copy base branch name');
      for (const id of ['set-labels', 'add-reviewer', 'rm-rev-alice', 'edit-body', 'load-more-threads']) {
        expect(commands.some((c) => c.id === id)).toBe(false);
      }
    }
  });

  test('a minimized active reply never inherits destructive controls from the root or inactive panel', () => {
    const { root, close } = fixture(`
      <div class="prp-body-panel"><button data-prp-palette-control="hidden">Not active</button></div>
      <div class="prp-body-panel--active">
        <div class="prp-card--kb-focus"><button data-prp-delete-comment>Delete previous comment</button></div>
        <div class="prp-inline-thread--context-active">
          <div data-prp-thread-unit="root">
            <button data-prp-delete-comment>Delete root</button>
          </div>
          <div data-prp-thread-unit="reply" data-prp-thread-unit-active="1">
            <button data-prp-unhide-comment>Unhide reply</button>
            <button data-prp-copy-comment disabled>Copy reply</button>
          </div>
        </div>
        <div data-prp-composer-root data-prp-composer-kind="selection">
          <button data-prp-composer-start-review data-prp-composer-submit>Add pending</button>
        </div>
      </div>`);
    try {
      const controls = collectPaletteControls(root, true);
      expect([...controls.keys()]).toEqual(['comment-unhide', 'add-pending-review']);
      expect(controls.get('comment-unhide')?.textContent).toBe('Unhide reply');
      root.querySelector('[data-prp-thread-unit="reply"]')?.remove();
      expect(collectPaletteControls(root, true).has('comment-delete')).toBe(false);
    } finally {
      close();
    }
  });

  test('two drafts require a focused composer while Conversation Find remains discoverable', () => {
    const { root, close } = fixture(`
      <button data-prp-palette-control="search-load-comments">Search outside Conversation panel</button>
      <div class="prp-body-panel">
        <button data-prp-palette-control="search-load-comments">Inactive Diff search</button>
      </div>
      <div class="prp-body-panel prp-body-panel--active">
        <div class="prp-inline-thread--context-active"><div data-prp-composer-root>
          <button data-prp-composer-submit>Post reply</button>
        </div></div>
        <div data-prp-composer-root data-prp-composer-kind="selection">
          <button data-prp-composer-submit>Post selection</button>
        </div>
      </div>`);
    try {
      const controls = collectPaletteControls(root, false);
      expect(controls.get('search-load-comments')?.textContent).toBe('Search outside Conversation panel');
      expect(controls.has('comment-now')).toBe(false);
      const reply = root.querySelector('.prp-inline-thread--context-active [data-prp-composer-root]');
      expect(collectPaletteControls(root, false, reply).get('comment-now')?.textContent).toBe('Post reply');
      reply?.remove();
      expect(collectPaletteControls(root, false, reply).has('comment-now')).toBe(false);
    } finally {
      close();
    }
  });

  test('focusing a review group does not expose actions on its child comments', () => {
    const { root, close } = fixture(`<div class="prp-body-panel--active">
      <div class="prp-card--kb-focus" data-search-anchor="review-group:1">
        <button data-prp-delete-comment>Delete child comment</button>
      </div>
    </div>`);
    try {
      expect(collectPaletteControls(root, false).has('comment-delete')).toBe(false);
    } finally {
      close();
    }
  });

  test('list and Help only offer the localized tree toggle when the host supplies it', () => {
    const treeToggleTitle = '트리 전환';
    const isTree = (item: { action?: string }) => item.action === 'togglePullsTree';
    expect(buildPullsPaletteItems([], { query: 'tree' }).some(isTree)).toBe(false);
    expect(buildPullsPaletteItems([], { query: 'tree', treeToggleTitle }).find(isTree)?.title).toBe(treeToggleTitle);
    expect(buildPullsPaletteHelpEntries().some(isTree)).toBe(false);
    expect(buildPullsPaletteHelpEntries({ treeToggleTitle }).find(isTree)?.title).toBe(treeToggleTitle);
  });
});

describe('command palette initialism search & atm/rtm commands', () => {
  test('scoreInitialism ranks exact > prefix > contiguous > subsequence', () => {
    expect(scoreInitialism('Assign to me', 'atm')).toBe(4);
    expect(scoreInitialism('Assigned to me', 'atm')).toBe(4);
    expect(scoreInitialism('Toggle Diff / Conversation', 'tdc')).toBe(4);
    expect(scoreInitialism('Assign to me', 'at')).toBe(3);
    expect(scoreInitialism('Submit review: Request changes', 'rc')).toBe(2);
    expect(scoreInitialism('Ready (non-draft) pull requests', 'rpr')).toBe(1);
    expect(scoreInitialism('Assign to me', 'a')).toBe(0);
    expect(scoreInitialism('Assign to me', 'zz')).toBe(0);
    expect(scoreInitialism('Assign', 'as')).toBe(0);
  });

  test('PR modal palette exposes Assign to me (atm) & Request review from me (rtm) with guards', () => {
    const teammatePr = {
      ...detail,
      author: 'alice',
      viewerLogin: 'ed',
      assignees: [],
      requestedReviewers: [],
    };
    const cmds = buildPaletteCommands(teammatePr, { layoutMode: 'conversation', locale: 'en' });
    const atmHits = filterPaletteCommands(cmds, 'atm');
    expect(atmHits[0]?.id).toBe('assign-to-me');
    const rtmHits = filterPaletteCommands(cmds, 'rtm');
    expect(rtmHits[0]?.id).toBe('request-review-me');

    // Initialism matching works across existing commands (tdc, mpr, ubfb)
    expect(filterPaletteCommands(cmds, 'tdc')[0]?.id).toBe('toggle-diff');
    expect(filterPaletteCommands(cmds, 'mpr').some((c) => c.id === 'merge-pr')).toBe(true);

    // Localized Korean UI still matches English initialisms (atm, rtm, tdc)
    const koCmds = buildPaletteCommands(teammatePr, { layoutMode: 'conversation', locale: 'ko' });
    expect(filterPaletteCommands(koCmds, 'atm')[0]?.id).toBe('assign-to-me');
    expect(filterPaletteCommands(koCmds, 'atm')[0]?.title).toBe('나에게 할당');
    expect(filterPaletteCommands(koCmds, 'rtm')[0]?.id).toBe('request-review-me');
    expect(filterPaletteCommands(koCmds, 'rtm')[0]?.title).toBe('나에게 리뷰 요청');
    expect(filterPaletteCommands(koCmds, 'tdc')[0]?.id).toBe('toggle-diff');
    // Catalog-only branch commands also retain English rawTitle in ko locale
    expect(filterPaletteCommands(koCmds, 'cbbn')[0]?.id).toBe('copy-base-branch');

    // Closed/merged PR hides Request review from me (GitHub rejects 422), keeps Assign to me
    const closedPrCmds = buildPaletteCommands(
      { ...teammatePr, state: 'closed' },
      { layoutMode: 'conversation' }
    );
    expect(closedPrCmds.some((c) => c.id === 'request-review-me')).toBe(false);
    expect(closedPrCmds.some((c) => c.id === 'assign-to-me')).toBe(true);

    // Own PR (string or { login } object): Assign to me allowed, Request review from me hidden
    const ownPrCmds = buildPaletteCommands(
      { ...teammatePr, author: { login: 'ed' }, viewerLogin: 'ed' },
      { layoutMode: 'conversation' }
    );
    expect(ownPrCmds.some((c) => c.id === 'assign-to-me')).toBe(true);
    expect(ownPrCmds.some((c) => c.id === 'request-review-me')).toBe(false);

    // Already assigned / already requested hides duplicate self-actions
    const alreadyCmds = buildPaletteCommands(
      { ...teammatePr, assignees: ['ed'], requestedReviewers: ['ed'] },
      { layoutMode: 'conversation' }
    );
    expect(alreadyCmds.some((c) => c.id === 'assign-to-me')).toBe(false);
    expect(alreadyCmds.some((c) => c.id === 'request-review-me')).toBe(false);

    // Diff layout hides Conversation-only people meta actions
    const diffCmds = buildPaletteCommands(teammatePr, { layoutMode: 'diff' });
    expect(diffCmds.some((c) => c.id === 'assign-to-me')).toBe(false);
    expect(diffCmds.some((c) => c.id === 'request-review-me')).toBe(false);

    // Runner invokes applyAddAssignees([me]) and applyAddReviewer(me) directly
    const assigned: string[][] = [];
    const reviewed: string[] = [];
    runPaletteCommand(
      {
        detail: teammatePr,
        layoutMode: 'conversation',
        LAYOUT_DIFF: 'diff',
        applyAddAssignees: (logins: string[]) => assigned.push(logins),
        applyAddReviewer: (login: string) => reviewed.push(login),
      },
      atmHits[0]
    );
    runPaletteCommand(
      {
        detail: teammatePr,
        layoutMode: 'conversation',
        LAYOUT_DIFF: 'diff',
        applyAddAssignees: (logins: string[]) => assigned.push(logins),
        applyAddReviewer: (login: string) => reviewed.push(login),
      },
      rtmHits[0]
    );
    expect(assigned).toEqual([['ed']]);
    expect(reviewed).toEqual(['ed']);
  });

  test('pulls list palette matches atm, rtm, and word-initial acronyms', () => {
    const atmItems = buildPullsPaletteItems([], { query: 'atm' });
    expect(atmItems[0]?.id).toBe('filter-am');
    expect(atmItems[0]?.title).toBe('Assigned to me');
    expect(resolveActivateIndex(atmItems, 0, 'atm')).toBe(0);

    const rtmItems = buildPullsPaletteItems([], { query: 'rtm' });
    expect(rtmItems[0]?.id).toBe('filter-hr');
    expect(rtmItems[0]?.title).toBe('Have to review');
    expect(resolveActivateIndex(rtmItems, 0, 'rtm')).toBe(0);

    // General initialism matching across pulls list actions
    const cbmItems = buildPullsPaletteItems([], { query: 'cbm' });
    expect(cbmItems.some((it: any) => it.id === 'filter-cm')).toBe(true);
    expect(resolveActivateIndex(cbmItems, -1, 'cbm')).toBe(
      cbmItems.findIndex((it: any) => it.id === 'filter-cm')
    );

    expect(buildPullsPaletteItems([], { query: 'htr' }).some((it: any) => it.id === 'filter-hr')).toBe(true);
    expect(buildPullsPaletteItems([], { query: 'npr' }).some((it: any) => it.id === 'new-pull-request')).toBe(true);
    expect(buildPullsPaletteItems([], { query: 'dpr' }).map((it: any) => it.id)).toEqual(['filter-df']);
    expect(buildPullsPaletteItems([], { query: 'rpr' }).some((it: any) => it.id === 'filter-rd')).toBe(true);

    // No false-positive action hijacks on ordinary PR search terms
    expect(buildPullsPaletteItems([], { query: 'atmosphere' })).toEqual([]);
    expect(buildPullsPaletteItems([], { query: 'rtmp' })).toEqual([]);
    expect(buildPullsPaletteItems([], { query: 'rm' })).toEqual([]);
    expect(buildPullsPaletteItems([], { query: 'tm' })).toEqual([]);
  });
});
