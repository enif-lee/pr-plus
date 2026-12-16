/** @module modal/lib/command-palette */
/**
 * Linear-style command palette registry + filter for the PR modal.
 * Commands are pure data; runners are injected by the App.
 *
 * Keyboard: most product chords are opt/⌥; Find stays mod/⌘F.
 *   mod+.        → opt+.
 *   mod+f        → mod+f (Find)
 *   mod+shift+X  → opt+shift+X
 */
import { allowedMergeMethods, canUpdateBranch } from './merge-box-status';
import { shouldShowDeleteHeadBranch } from './delete-head-branch';

import { branchRefCopyText } from './copy-to-clipboard';
import { isSideActionAllowedOnLayout } from './layout-side-actions';

import {
  optShortcutForCommandId,
} from './command-palette-opt';
import { formatMessage } from './i18n';

/** Localize palette title/section from catalogs; keep English as fallback. */
function localizePaletteCommand(cmd: any, locale: string) {
  if (!cmd || typeof cmd !== 'object') return cmd;
  const id = String(cmd.id || '');
  const titleKey = id ? `palette_cmd_${id.replace(/-/g, '_')}` : '';
  const sectionRaw = String(cmd.section || '');
  const sectionKey = sectionRaw
    ? `palette_sec_${sectionRaw.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`
    : '';
  let title = cmd.title;
  if (titleKey && !cmd.localizedTitle) {
    const m = formatMessage(titleKey, locale);
    if (m && m !== titleKey) title = m;
  }
  let section = cmd.section;
  if (sectionKey) {
    const m = formatMessage(sectionKey, locale);
    if (m && m !== sectionKey) section = m;
  }
  let rawTitle = cmd.rawTitle;
  if (!rawTitle) {
    if (cmd.title && cmd.title !== title) {
      rawTitle = String(cmd.title);
    } else if (!cmd.title && titleKey && !cmd.localizedTitle) {
      const en = formatMessage(titleKey, 'en');
      if (en && en !== titleKey && en !== title) rawTitle = en;
    }
  }
  return rawTitle ? { ...cmd, title, rawTitle, section } : { ...cmd, title, section };
}

export function localizePaletteCommands(commands: any[], locale: string) {
  const list = Array.isArray(commands) ? commands : [];
  const loc = locale || 'en';
  return list.map((c) => localizePaletteCommand(c, loc));
}


/**
 * @typedef {{
 *   id: string,
 *   title: string,
 *   section?: string,
 *   keywords?: string[],
 *   shortcut?: string,
 *   action: string,
 *   payload?: object,
 * }} PaletteCommand
 */

/**
 * PR detail actions on Option chords (former mod/⌘ → opt/⌥).
 * `shift: true`  → ⌥⇧letter
 * `shift: false` → ⌥letter (or ⌥.)
 *
 * Reserved plain Opt: j/k step-nav, 1–9 stack, [ ] adjacent.
 */
export function buildDiffPaletteCommands(): any[] {
  return [
    {
      id: 'diff-prev-file',
      title: 'Previous file',
      section: 'Diff',
      keywords: ['file', 'prev', 'previous', 'nav', 'tree'],
      shortcut: optShortcutForCommandId('diff-prev-file') || 'opt+shift+[',
      action: 'navFilePrev',
    },
    {
      id: 'diff-next-file',
      title: 'Next file',
      section: 'Diff',
      keywords: ['file', 'next', 'nav', 'tree'],
      shortcut: optShortcutForCommandId('diff-next-file') || 'opt+shift+]',
      action: 'navFileNext',
    },
    {
      id: 'diff-page-up',
      title: 'Scroll Diff page up',
      section: 'Diff',
      keywords: ['scroll', 'page', 'up'],
      shortcut: optShortcutForCommandId('diff-page-up') || 'opt+shift+arrowup',
      action: 'scrollDiffPagePrev',
    },
    {
      id: 'diff-page-down',
      title: 'Scroll Diff page down',
      section: 'Diff',
      keywords: ['scroll', 'page', 'down'],
      shortcut: optShortcutForCommandId('diff-page-down') || 'opt+shift+arrowdown',
      action: 'scrollDiffPageNext',
    },
    {
      id: 'diff-opt-arrow-up',
      title: 'Jump selection up + scroll',
      section: 'Diff',
      keywords: ['selection', 'scroll', 'jump', 'opt', 'arrow', 'up'],
      shortcut: optShortcutForCommandId('diff-opt-arrow-up') || 'opt+arrowup',
      action: 'optArrowScrollSelectPrev',
    },
    {
      id: 'diff-opt-arrow-down',
      title: 'Jump selection down + scroll',
      section: 'Diff',
      keywords: ['selection', 'scroll', 'jump', 'opt', 'arrow', 'down'],
      shortcut: optShortcutForCommandId('diff-opt-arrow-down') || 'opt+arrowdown',
      action: 'optArrowScrollSelectNext',
    },
    {
      id: 'diff-toggle-viewed',
      title: 'Toggle file viewed / unread',
      section: 'Diff',
      keywords: ['viewed', 'read', 'unread', 'mark'],
      shortcut: optShortcutForCommandId('diff-toggle-viewed') || 'opt+shift+r',
      action: 'toggleViewedActiveFile',
    },
    {
      id: 'diff-fold-file',
      title: 'Fold / expand focused file',
      section: 'Diff',
      keywords: ['fold', 'collapse', 'expand', 'file', 'hide'],
      shortcut: optShortcutForCommandId('diff-fold-file') || 'opt+f',
      action: 'toggleActiveFileCollapse',
    },
    {
      id: 'diff-step-prev',
      title: 'Previous review thread / find hit',
      section: 'Diff',
      keywords: ['thread', 'comment', 'prev', 'step', 'find'],
      shortcut: optShortcutForCommandId('diff-step-prev') || 'opt+k',
      action: 'stepNavPrev',
    },
    {
      id: 'diff-step-next',
      title: 'Next review thread / find hit',
      section: 'Diff',
      keywords: ['thread', 'comment', 'next', 'step', 'find'],
      shortcut: optShortcutForCommandId('diff-step-next') || 'opt+j',
      action: 'stepNavNext',
    },
    {
      id: 'diff-filter-unresolved',
      title: 'Filter: unresolved threads',
      section: 'Diff',
      keywords: ['filter', 'unresolved', 'review'],
      shortcut: optShortcutForCommandId('diff-filter-unresolved') || 'opt+u',
      action: 'toggleReviewFilterUnresolved',
    },
    {
      id: 'diff-filter-resolved',
      title: 'Filter: resolved threads',
      section: 'Diff',
      keywords: ['filter', 'resolved', 'review'],
      shortcut: optShortcutForCommandId('diff-filter-resolved') || 'opt+r',
      action: 'toggleReviewFilterResolved',
    },
    {
      id: 'diff-filter-pending',
      title: 'Filter: pending comments',
      section: 'Diff',
      keywords: ['filter', 'pending', 'review'],
      shortcut: optShortcutForCommandId('diff-filter-pending') || 'opt+p',
      action: 'toggleReviewFilterPending',
    },
    {
      id: 'filter-unread-files',
      title: 'Toggle unread files filter',
      section: 'Diff',
      keywords: ['filter', 'unread', 'viewed', 'file'],
      shortcut: optShortcutForCommandId('filter-unread-files') || 'opt+n',
      action: 'toggleFileUnreadOnly',
    },
    {
      id: 'filter-commented-files',
      title: 'Toggle commented files filter',
      section: 'Diff',
      keywords: ['filter', 'commented', 'file'],
      shortcut: optShortcutForCommandId('filter-commented-files') || 'opt+m',
      action: 'toggleFileCommentedOnly',
    },
    {
      id: 'diff-goto',
      title: 'Goto file / line…',
      section: 'Diff',
      keywords: ['goto', 'jump', 'file', 'line'],
      shortcut: optShortcutForCommandId('diff-goto') || 'opt+g',
      action: 'openDiffGoto',
    },
    {
      id: 'diff-hide-whitespace',
      title: 'Toggle hide whitespace',
      section: 'Diff',
      keywords: ['whitespace', 'hide', 'diff'],
      shortcut: optShortcutForCommandId('diff-hide-whitespace') || 'opt+shift+h',
      action: 'toggleHideWhitespace',
    },
    {
      id: 'diff-toggle-mode',
      title: 'Toggle unified / split Diff',
      section: 'Diff',
      keywords: ['unified', 'split', 'mode', 'layout'],
      shortcut: optShortcutForCommandId('diff-toggle-mode') || 'opt+shift+\\',
      action: 'toggleDiffMode',
    },
    {
      id: 'diff-hide-outdated',
      title: 'Toggle hide outdated comments',
      section: 'Diff',
      keywords: ['outdated', 'hide', 'filter', 'comments'],
      action: 'toggleHideOutdated',
    },
    {
      id: 'diff-expand-hunk',
      title: 'Expand omitted hunk at caret',
      section: 'Diff',
      keywords: ['hunk', 'expand', 'context', 'omitted', 'gap'],
      action: 'expandHunkAtCaret',
    },
    {
      id: 'diff-sel-up',
      title: 'Move line selection up',
      section: 'Diff',
      keywords: ['selection', 'cursor', 'line', 'up', 'arrow'],
      shortcut: optShortcutForCommandId('diff-sel-up') || 'arrowup',
      action: 'moveSelectionUp',
    },
    {
      id: 'diff-sel-down',
      title: 'Move line selection down',
      section: 'Diff',
      keywords: ['selection', 'cursor', 'line', 'down', 'arrow'],
      shortcut: optShortcutForCommandId('diff-sel-down') || 'arrowdown',
      action: 'moveSelectionDown',
    },
    {
      id: 'diff-sel-extend-up',
      title: 'Extend line selection up',
      section: 'Diff',
      keywords: ['selection', 'multi', 'extend', 'range', 'up'],
      shortcut: optShortcutForCommandId('diff-sel-extend-up') || 'shift+arrowup',
      action: 'extendSelectionUp',
    },
    {
      id: 'diff-sel-extend-down',
      title: 'Extend line selection down',
      section: 'Diff',
      keywords: ['selection', 'multi', 'extend', 'range', 'down'],
      shortcut:
        optShortcutForCommandId('diff-sel-extend-down') || 'shift+arrowdown',
      action: 'extendSelectionDown',
    },
    {
      id: 'diff-sel-comment',
      title: 'Comment on selection',
      section: 'Diff',
      keywords: ['selection', 'comment', 'review'],
      shortcut: optShortcutForCommandId('diff-sel-comment') || 'opt+c',
      action: 'openSelectionComment',
    },
    {
      id: 'diff-sel-copy-code',
      title: 'Copy selection code',
      section: 'Diff',
      keywords: ['selection', 'copy', 'code'],
      shortcut: optShortcutForCommandId('diff-sel-copy-code') || 'mod+c',
      action: 'copySelectionCode',
    },
    {
      id: 'diff-sel-copy-url',
      title: 'Copy selection URL',
      section: 'Diff',
      keywords: ['selection', 'copy', 'url', 'permalink'],
      shortcut: optShortcutForCommandId('diff-sel-copy-url') || 'mod+opt+c',
      action: 'copySelectionUrl',
    },
  ];
}

/**
 * Resolve Development main-link open mode for modal/sheet.
 * In-modal only when target is a PullRequest (or URL looks like /pull/N).
 *
 * @returns {{ mode: 'inModal'|'navigate'|'none', number: number|null, href: string }}
 */
export function resolveDevelopmentMainOpen(item: any, ctx: any = {}) {
  const num = Number(item?.number);
  const href = String(item?.url || item?.href || '').trim();
  const kind = String(item?.kind || '').toLowerCase();
  const owner = String(ctx?.owner || '').trim();
  const repo = String(ctx?.repo || '').trim();
  const fallbackHref =
    href ||
    (Number.isFinite(num) && num > 0 && owner && repo
      ? `https://github.com/${owner}/${repo}/issues/${num}`
      : '');

  if (!Number.isFinite(num) || num <= 0) {
    return { mode: 'none' as const, number: null as any, href: fallbackHref };
  }

  const urlIsPull = /\/pull\/\d+/i.test(href);
  const urlIsIssue = /\/issues\/\d+/i.test(href);
  const knownPulls = Array.isArray(ctx?.knownPullNumbers)
    ? ctx.knownPullNumbers.map(Number).filter((n: number) => Number.isFinite(n) && n > 0)
    : [];
  const knownAsPull = knownPulls.includes(num);
  const isPull =
    kind === 'pull' ||
    kind === 'pullrequest' ||
    urlIsPull ||
    knownAsPull ||
    (Boolean(ctx?.preferInModal) && !urlIsIssue && kind !== 'issue');

  if (isPull) {
    return {
      mode: 'inModal' as const,
      number: num,
      href:
        href ||
        (owner && repo
          ? `https://github.com/${owner}/${repo}/pull/${num}`
          : fallbackHref),
    };
  }
  return {
    mode: 'navigate' as const,
    number: num,
    href: fallbackHref,
  };
}

/**
 * Stack path digit slot (1–9) → PR number, or null.
 */
export function stackDigitSlotNumber(digit: any, stackItems: any): number | null {
  const d = Number(digit);
  if (!Number.isFinite(d) || d < 1 || d > 9) return null;
  const list = Array.isArray(stackItems) ? stackItems : [];
  const item = list[d - 1];
  const n = Number(item?.number);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Previous/next PR: prefer stack path when stacked (≥2), else open pulls list order.
 * @param {'prev'|'next'} direction
 */
export function resolveAdjacentPrNumber(opts: {
  direction?: string;
  currentNumber?: number;
  stackItems?: any[];
  openPulls?: any[];
} = {}): number | null {
  const dir = String(opts.direction || '').toLowerCase() === 'prev' ? -1 : 1;
  const current = Number(opts.currentNumber);
  if (!Number.isFinite(current) || current <= 0) return null;

  const stack = (Array.isArray(opts.stackItems) ? opts.stackItems : [])
    .map((x) => Number(x?.number))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (stack.length >= 2) {
    const idx = stack.indexOf(current);
    if (idx < 0) return null;
    const next = stack[idx + dir];
    return next != null && Number.isFinite(next) ? next : null;
  }

  const pulls = (Array.isArray(opts.openPulls) ? opts.openPulls : [])
    .map((x) => Number(x?.number ?? x))
    .filter((n) => Number.isFinite(n) && n > 0);
  const seen = new Set<number>();
  const list: number[] = [];
  for (const n of pulls) {
    if (seen.has(n)) continue;
    seen.add(n);
    list.push(n);
  }
  if (list.length < 2) return null;
  const idx = list.indexOf(current);
  if (idx < 0) return null;
  const next = list[idx + dir];
  return next != null && Number.isFinite(next) ? next : null;
}

/**
 * Build default command list from PR detail snapshot.
 * @param {object} detail
 * @param {{
 *   stackItems?: any[],
 *   openPulls?: any[],
 *   layoutMode?: string,
 *   canSubmitReviewVerdict?: boolean,
 * }} [opts]
 * @returns {PaletteCommand[]}
 */
export function buildPaletteCommands(detail: any, opts: any = {}) {
  const d = detail || {};
  const stackItems = Array.isArray(opts.stackItems) ? opts.stackItems : [];
  const openPulls = Array.isArray(opts.openPulls) ? opts.openPulls : [];
  const stacked = stackItems.length >= 2;
  const layoutMode = String(opts.layoutMode || opts.page || '').toLowerCase();
  const isDiffLayout = layoutMode === 'diff';
  // Prefer explicit opt; else compare author/viewer (GitHub blocks self-review verdicts)
  const allowReviewVerdict =
    opts.canSubmitReviewVerdict != null
      ? Boolean(opts.canSubmitReviewVerdict)
      : (() => {
          const a = String(
            typeof d.author === 'string' ? d.author : d.author?.login || ''
          )
            .trim()
            .replace(/^@/, '')
            .toLowerCase();
          const v = String(d.viewerLogin || '')
            .trim()
            .replace(/^@/, '')
            .toLowerCase();
          return !(a && v && a === v);
        })();
  const updateBranchPossible = canUpdateBranch(d);
  const mergeMethodsAllowed = new Set(allowedMergeMethods(d));
  const viewerLogin = String(d.viewerLogin || '')
    .trim()
    .replace(/^@/, '');
  const viewerLow = viewerLogin.toLowerCase();
  const hasLogin = (list: any) =>
    Boolean(viewerLow) &&
    (Array.isArray(list) ? list : []).some(
      (item: any) =>
        String(typeof item === 'string' ? item : item?.login || '')
          .trim()
          .replace(/^@/, '')
          .toLowerCase() === viewerLow
    );
  const prClosedOrMerged =
    Boolean(d.merged) || String(d.state || '').toLowerCase() === 'closed';
  const canAssignToMe = Boolean(viewerLogin) && !hasLogin(d.assignees);
  const canRequestReviewFromMe =
    Boolean(viewerLogin) &&
    allowReviewVerdict &&
    !prClosedOrMerged &&
    !hasLogin(d.requestedReviewers);
  const cmds: any[] = [
    {
      id: 'toggle-help',
      title: 'Open / close help',
      section: 'Navigate',
      keywords: ['help', 'aliases', 'actions', 'docs', 'hh', '?'],
      aliases: ['help', 'hh', '?'],
      action: 'toggleHelp',
    },
    {
      id: 'toggle-diff',
      title: 'Toggle Diff / Conversation',
      section: 'Navigate',
      keywords: ['diff', 'files', 'conversation'],
      shortcut: optShortcutForCommandId('toggle-diff') || 'opt+.',
      action: 'toggleDiff',
    },
    {
      id: 'toggle-side-panel',
      title: isDiffLayout
        ? 'Toggle files panel'
        : 'Toggle metadata panel',
      section: 'Navigate',
      keywords: [
        'panel',
        'sidebar',
        'collapse',
        'files',
        'metadata',
        'aside',
        'rail',
        'hide',
      ],
      shortcut: optShortcutForCommandId('toggle-side-panel') || 'opt+b',
      action: 'toggleSidePanel',
    },
    // Conversation focus seed / clear (⌥⇧C) — Conversation primary; Diff also clears
    {
      id: 'focus-conversation-comment',
      title: isDiffLayout
        ? 'Focus / clear conversation comment focus'
        : 'Focus conversation comment',
      section: 'Conversation',
      keywords: ['focus', 'comment', 'seed', 'ring', 'conversation', 'clear'],
      shortcut:
        optShortcutForCommandId('focus-conversation-comment') || 'opt+shift+c',
      action: 'focusConversationComment',
      aliases: ['fc', 'focus'],
    },
    {
      id: 'clear-conversation-comment-focus',
      title: 'Clear conversation / thread focus',
      section: 'Conversation',
      keywords: ['clear', 'focus', 'comment', 'thread', 'ring'],
      shortcut:
        optShortcutForCommandId('clear-conversation-comment-focus') ||
        'opt+shift+c',
      action: 'clearConversationCommentFocus',
      aliases: ['cf', 'clear focus'],
    },
    // Context-thread actions (active review unit on Conversation or Diff)
    {
      id: 'context-thread-fold',
      title: 'Fold / expand focused thread',
      section: 'Review',
      keywords: ['fold', 'collapse', 'expand', 'thread', 'context'],
      shortcut: 'opt+f',
      action: 'contextThreadFold',
    },
    {
      id: 'context-thread-diff',
      title: isDiffLayout
        ? 'Reveal focused thread in Diff'
        : 'Go to Diff for focused thread',
      section: 'Review',
      keywords: ['diff', 'jump', 'file', 'thread', 'context'],
      shortcut: 'opt+d',
      action: 'contextThreadGotoDiff',
    },
    {
      id: 'context-thread-comment',
      title: 'Comment on focused thread (focus reply)',
      section: 'Review',
      keywords: ['comment', 'reply', 'submit', 'thread', 'context', 'opt+i'],
      shortcut: 'opt+i',
      action: 'contextThreadComment',
    },
    {
      id: 'context-thread-resolve',
      title: 'Resolve / unresolve focused thread',
      section: 'Review',
      keywords: ['resolve', 'unresolve', 'thread', 'context'],
      shortcut: 'opt+ctrl+r',
      action: 'contextThreadResolve',
    },
    ...(!isDiffLayout
      ? [
          {
            id: 'conv-comment-prev',
            title: 'Previous conversation comment',
            section: 'Conversation',
            keywords: ['comment', 'prev', 'previous', 'thread', 'timeline'],
            shortcut: optShortcutForCommandId('conv-comment-prev') || 'opt+k',
            action: 'stepNavPrev',
          },
          {
            id: 'conv-comment-next',
            title: 'Next conversation comment',
            section: 'Conversation',
            keywords: ['comment', 'next', 'thread', 'timeline'],
            shortcut: optShortcutForCommandId('conv-comment-next') || 'opt+j',
            action: 'stepNavNext',
          },
          {
            id: 'conv-scroll-up',
            title: 'Scroll conversation up',
            section: 'Conversation',
            keywords: ['scroll', 'up', 'timeline'],
            shortcut: optShortcutForCommandId('conv-scroll-up') || 'opt+arrowup',
            action: 'scrollConversationOptPrev',
          },
          {
            id: 'conv-scroll-down',
            title: 'Scroll conversation down',
            section: 'Conversation',
            keywords: ['scroll', 'down', 'timeline'],
            shortcut:
              optShortcutForCommandId('conv-scroll-down') || 'opt+arrowdown',
            action: 'scrollConversationOptNext',
          },
          {
            id: 'conv-page-up',
            title: 'Scroll conversation page up',
            section: 'Conversation',
            keywords: ['scroll', 'page', 'up'],
            shortcut: optShortcutForCommandId('conv-page-up') || 'opt+shift+arrowup',
            action: 'scrollConversationPagePrev',
          },
          {
            id: 'conv-page-down',
            title: 'Scroll conversation page down',
            section: 'Conversation',
            keywords: ['scroll', 'page', 'down'],
            shortcut:
              optShortcutForCommandId('conv-page-down') || 'opt+shift+arrowdown',
            action: 'scrollConversationPageNext',
          },
        ]
      : []),
    {
      id: 'find-in-pr',
      title: 'Find in PR…',
      section: 'Navigate',
      keywords: ['search', 'find', 'filter', 'query'],
      shortcut: optShortcutForCommandId('find-in-pr') || 'mod+f',
      action: 'openSearch',
    },
    ...(Array.isArray(detail?.artifacts) && detail.artifacts.length > 0
      ? [
          {
            id: 'open-artifacts',
            title: 'View PR artifacts',
            section: 'Navigate',
            keywords: ['artifact', 'artifacts', 'report', 'preview', 'html', 'markdown'],
            action: 'openArtifacts',
          },
        ]
      : []),
    {
      id: 'new-artifact',
      title: 'Create PR artifact',
      section: 'PR',
      keywords: ['artifact', 'artifacts', 'create', 'new', 'report', 'attach'],
      action: 'newArtifact',
    },
    ...(Array.isArray(detail?.artifacts)
      ? detail.artifacts
          .filter((a: any) => a && a.name)
          .slice(0, 20)
          .map((a: any) => ({
            id: `artifact-item-${a.number ?? a.id}`,
            title: String(a.name),
            localizedTitle: true,
            section: 'Artifacts',
            keywords: [
              'artifact',
              String(a.type || 'generic'),
              String(a.name || ''),
              String(a.description || ''),
            ],
            action: 'openArtifactItem',
            payload: { number: Number(a.number) || null },
          }))
      : []),
    ...(!opts.isEmbed ? [{
      id: 'toggle-fullscreen',
      title: 'Toggle fullscreen',
      section: 'Navigate',
      keywords: ['fullscreen', 'maximize', 'expand', 'shell'],
      shortcut: optShortcutForCommandId('toggle-fullscreen') || 'opt+shift+f',
      action: 'toggleFullscreen',
    }] : []),
    {
      id: 'edit-title',
      title: 'Edit PR title…',
      section: 'PR',
      keywords: ['title', 'rename', 'edit'],
      shortcut: optShortcutForCommandId('edit-title') || 'opt+shift+t',
      action: 'editTitle',
    },
    {
      id: 'edit-body',
      title: 'Edit PR description',
      section: 'PR',
      keywords: ['body', 'description', 'edit'],
      // ⌥E is comment reaction; description edit is palette or focused ⌥W
      shortcut: optShortcutForCommandId('edit-body') || undefined,
      action: 'editBody',
    },
    {
      id: 'set-base',
      title: 'Change base branch…',
      section: 'PR',
      keywords: ['base', 'branch', 'target'],
      shortcut: optShortcutForCommandId('set-base') || 'opt+shift+b',
      action: 'promptBase',
    },
    {
      id: 'convert-draft',
      title: 'Convert to draft',
      section: 'PR',
      keywords: ['draft', 'wip'],
      shortcut: optShortcutForCommandId('convert-draft') || 'opt+shift+d',
      action: 'convertDraft',
    },
    {
      id: 'ready-review',
      title: 'Mark ready for review',
      section: 'PR',
      keywords: ['ready', 'draft', 'review'],
      shortcut: optShortcutForCommandId('ready-review') || 'opt+shift+d',
      action: 'readyForReview',
    },
    ...(mergeMethodsAllowed.has('merge')
      ? [
          {
            id: 'merge-pr',
            title: 'Merge pull request…',
            section: 'Merge',
            keywords: ['merge', 'ship', 'land'],
            shortcut: optShortcutForCommandId('merge-pr') || 'opt+shift+m',
            action: 'mergePr',
            payload: { method: 'merge' },
          },
        ]
      : []),
    ...(mergeMethodsAllowed.has('squash')
      ? [
          {
            id: 'squash-merge',
            title: 'Squash and merge…',
            section: 'Merge',
            keywords: ['squash', 'merge'],
            action: 'mergePr',
            payload: { method: 'squash' },
          },
        ]
      : []),
    ...(mergeMethodsAllowed.has('rebase')
      ? [
          {
            id: 'rebase-merge',
            title: 'Rebase and merge…',
            section: 'Merge',
            keywords: ['rebase', 'merge'],
            action: 'mergePr',
            payload: { method: 'rebase' },
          },
        ]
      : []),
    ...(updateBranchPossible
      ? [
          {
            id: 'update-branch',
            title: 'Update branch from base',
            section: 'Merge',
            keywords: ['update', 'branch', 'rebase', 'sync'],
            shortcut: optShortcutForCommandId('update-branch') || 'opt+shift+u',
            action: 'updateBranch',
          },
        ]
      : []),
    {
      id: 'subscribe',
      title: 'Subscribe to notifications',
      section: 'PR',
      keywords: ['subscribe', 'watch', 'notifications'],
      action: 'subscribe',
    },
    {
      id: 'unsubscribe',
      title: 'Unsubscribe from notifications',
      section: 'PR',
      keywords: ['unsubscribe', 'mute', 'notifications'],
      action: 'unsubscribe',
    },
    {
      id: 'set-milestone',
      title: 'Set milestone…',
      section: 'PR',
      keywords: ['milestone', 'release'],
      shortcut: optShortcutForCommandId('set-milestone') || 'opt+shift+p',
      action: 'promptMilestone',
    },
    {
      id: 'clear-milestone',
      title: 'Clear milestone',
      section: 'PR',
      keywords: ['milestone', 'clear'],
      action: 'clearMilestone',
    },
    {
      id: 'rerequest-review',
      title: 'Re-request review from all…',
      section: 'People',
      keywords: ['rerequest', 'review', 'again'],
      action: 'rerequestReview',
    },
    {
      id: 'add-reviewer',
      title: 'Add reviewer…',
      section: 'People',
      keywords: ['reviewer', 'review'],
      shortcut: optShortcutForCommandId('add-reviewer') || 'opt+shift+r',
      action: 'promptAddReviewer',
    },
    ...(canRequestReviewFromMe
      ? [
          {
            id: 'request-review-me',
            title: 'Request review from me',
            section: 'People',
            keywords: [
              'review',
              'reviewer',
              'request',
              'me',
              'self',
              'request to me',
              'requested to me',
            ],
            aliases: ['rtm'],
            action: 'requestReviewFromMe',
          },
        ]
      : []),
    {
      id: 'remove-reviewer',
      title: 'Remove reviewer…',
      section: 'People',
      keywords: ['reviewer', 'remove'],
      action: 'promptRemoveReviewer',
    },
    {
      id: 'set-assignee',
      title: 'Add assignee…',
      section: 'People',
      keywords: ['assignee', 'assign'],
      shortcut: optShortcutForCommandId('set-assignee') || 'opt+shift+a',
      action: 'promptAddAssignee',
    },
    ...(canAssignToMe
      ? [
          {
            id: 'assign-to-me',
            title: 'Assign to me',
            section: 'People',
            keywords: ['assignee', 'assign', 'me', 'self', 'assign to me'],
            aliases: ['atm'],
            action: 'assignToMe',
          },
        ]
      : []),
    {
      id: 'remove-assignee',
      title: 'Remove assignee…',
      section: 'People',
      keywords: ['assignee', 'unassign'],
      action: 'promptRemoveAssignee',
    },
    {
      id: 'set-labels',
      title: 'Set labels…',
      section: 'PR',
      keywords: ['label', 'labels', 'tag'],
      shortcut: optShortcutForCommandId('set-labels') || 'opt+shift+l',
      action: 'promptLabels',
    },
    {
      id: 'review-comment',
      title: 'Submit review: Comment',
      section: 'Review',
      keywords: ['review', 'comment'],
      shortcut: optShortcutForCommandId('review-comment') || 'opt+enter',
      action: 'leaveReview',
      payload: { kind: 'comment' },
    },
    {
      id: 'discard-pending-review',
      title: 'Discard pending review',
      section: 'Review',
      keywords: ['discard', 'pending', 'review'],
      shortcut: optShortcutForCommandId('discard-pending-review') || 'opt+shift+backspace',
      action: 'discardPendingReview',
    },
    {
      id: 'load-more-threads',
      title: 'Load more review threads',
      section: 'Conversation',
      keywords: ['load', 'more', 'threads', 'comments'],
      action: 'loadMoreThreads',
      payload: { mode: 'more' },
    },
    ...(allowReviewVerdict
      ? [
          {
            id: 'review-approve',
            title: 'Submit review: Approve',
            section: 'Review',
            keywords: ['review', 'approve', 'lgtm'],
            shortcut: optShortcutForCommandId('review-approve') || 'opt+shift+enter',
            action: 'leaveReview',
            payload: { kind: 'approve' },
          },
          {
            id: 'review-changes',
            title: 'Submit review: Request changes',
            section: 'Review',
            keywords: ['review', 'request', 'changes'],
            shortcut: optShortcutForCommandId('review-changes') || 'opt+shift+x',
            action: 'leaveReview',
            payload: { kind: 'request_changes' },
          },
        ]
      : []),
    {
      id: 'close-pr',
      title: 'Close pull request',
      section: 'PR',
      keywords: ['close'],
      action: 'closePr',
    },
    {
      id: 'reopen-pr',
      title: 'Reopen pull request',
      section: 'PR',
      keywords: ['reopen', 'open'],
      action: 'reopenPr',
    },
    {
      id: 'open-github',
      title: 'Open on GitHub',
      section: 'Navigate',
      keywords: ['github', 'browser'],
      action: 'openGithub',
    },
    {
      id: 'copy-pr-link',
      title: 'Copy link to PR on GitHub',
      section: 'Navigate',
      keywords: ['copy', 'link', 'url', 'share', 'github', 'clipboard', 'permalink'],
      action: 'copyPrGithubLink',
    },
    {
      id: 'refresh-pr',
      title: 'Refresh PR detail',
      section: 'Navigate',
      keywords: ['refresh', 'reload', 'sync', 'update', 'fetch'],
      shortcut: optShortcutForCommandId('refresh-pr') || 'opt+shift+g',
      action: 'refreshDetail',
    },
    {
      id: 'focus-comment',
      title: 'Focus comment box',
      section: 'Navigate',
      keywords: ['comment', 'write'],
      action: 'focusComment',
    },
    {
      id: 'apply-suggestion',
      title: 'Apply focused suggestion',
      section: 'Review',
      keywords: ['suggestion', 'apply', 'patch'],
      shortcut: optShortcutForCommandId('apply-suggestion') || 'opt+shift+s',
      action: 'applySuggestion',
    },
  ];

  const isBotLogin = (login: string) => {
    const key = String(login || '').toLowerCase();
    if (d.actorIsBot && typeof d.actorIsBot === 'object') {
      if (d.actorIsBot[key]) return true;
    }
    return /\[bot\]$/i.test(String(login || ''));
  };
  for (const login of d.requestedReviewers || []) {
    if (isBotLogin(login)) continue;
    cmds.push({
      id: `rm-rev-${login}`,
      title: `Remove reviewer ${login}`,
      section: 'People',
      keywords: ['remove', 'reviewer', login],
      action: 'removeReviewer',
      payload: { login },
    });
  }
  for (const login of d.assignees || []) {
    if (isBotLogin(login)) continue;
    cmds.push({
      id: `rm-asg-${login}`,
      title: `Unassign ${login}`,
      section: 'People',
      keywords: ['remove', 'assignee', login],
      action: 'removeAssignee',
      payload: { login },
    });
  }
  for (const l of d.labels || []) {
    const name = l.name || l;
    cmds.push({
      id: `label-${name}`,
      title: `Label: ${name}`,
      section: 'Labels',
      keywords: ['label', name],
      action: 'toggleLabel',
      payload: { name },
    });
  }

  for (const branch of ['base', 'head'] as const) {
    const ref = branchRefCopyText(d[`${branch}Ref`]);
    if (!ref) continue;
    const keywords = [branch, 'branch', 'ref', ref, ...(branch === 'head' ? ['source', 'current'] : ['target'])];
    cmds.push({
      id: `copy-${branch}-branch`, section: 'PR', keywords: ['copy', 'clipboard', ...keywords],
      action: 'copyBranchName', payload: { branch },
    });
    if ((d[`${branch}Owner`] || d.owner) && (d[`${branch}Repo`] || d.repo)) {
      cmds.push({
        id: `open-${branch}-branch`, section: 'Navigate', keywords: ['open', 'github', ...keywords],
        action: 'openBranchPage', payload: { branch },
      });
    }
  }
  if (!isDiffLayout && shouldShowDeleteHeadBranch(d)) {
    cmds.push({
      id: 'delete-head-branch', title: formatMessage('merge_delete_branch_title', opts.locale || 'en'),
      rawTitle: formatMessage('merge_delete_branch_title', 'en'),
      localizedTitle: true, section: 'PR', keywords: ['delete', 'branch', 'head', d.headRef],
      action: 'deleteHeadBranch',
    });
  }

  const slotCount = Math.min(stackItems.length, 9);
  for (let i = 0; i < slotCount; i++) {
    const it = stackItems[i] || {};
    const num = Number(it.number);
    if (!Number.isFinite(num) || num <= 0) continue;
    const title = String(it.title || '').trim();
    cmds.push({
      id: `stack-slot-${i + 1}`,
      title: title ? `Stack #${num}: ${title}` : `Open stack PR #${num}`,
      section: 'Stack',
      keywords: ['stack', 'opt', String(i + 1), `#${num}`, 'path'],
      shortcut: `opt+${i + 1}`,
      description: it.current ? 'Current in stack' : 'Jump to stacked PR',
      action: 'openStackPr',
      payload: { number: num, digit: i + 1 },
    });
  }

  cmds.push({
    id: 'nav-adjacent-prev',
    title: stacked ? 'Previous stack PR' : 'Previous pull request',
    section: 'Navigate',
    keywords: ['prev', 'previous', 'stack', 'list', 'back', '['],
    shortcut: optShortcutForCommandId('nav-adjacent-prev') || 'opt+[',
    description: stacked
      ? 'Move up the stack path'
      : 'Open previous PR in the pulls list',
    action: 'navAdjacentPrev',
  });
  cmds.push({
    id: 'nav-adjacent-next',
    title: stacked ? 'Next stack PR' : 'Next pull request',
    section: 'Navigate',
    keywords: ['next', 'stack', 'list', 'forward', ']'],
    shortcut: optShortcutForCommandId('nav-adjacent-next') || 'opt+]',
    description: stacked
      ? 'Move down the stack path'
      : 'Open next PR in the pulls list',
    action: 'navAdjacentNext',
  });

  // Diff layout: file nav, page scroll, selection, filters, viewed toggle
  if (isDiffLayout) {
    for (const c of buildDiffPaletteCommands()) cmds.push(c);
  }

  // Localize titles/sections for the active app locale (opts.locale)
  const locale = String(opts.locale || opts.appLocale || 'en');
  return localizePaletteCommands([...cmds, ...(opts.uiCommands || [])].filter((cmd) =>
    isSideActionAllowedOnLayout(cmd.action, layoutMode) &&
    (opts.isCommandAvailable?.(cmd) ?? true)
  ), locale);
}

/**
 * Score a compact query against word initials of a multi-word phrase.
 * Returns:
 *   4 = exact initialism (`atm` ↔ "Assign to me")
 *   3 = prefix of initials (`at` ↔ "Assign to me", `td` ↔ "Toggle Diff / Conversation")
 *   2 = contiguous slice of initials (`rc` ↔ "Submit review: Request changes")
 *   1 = ordered subsequence of initials starting at word 0 (`rpr` ↔ "Ready (non-draft) pull requests")
 *   0 = no match
 */
export function scoreInitialism(text: unknown, query: unknown): number {
  const q = String(query || '')
    .trim()
    .toLowerCase();
  if (q.length < 2 || !/^[a-z0-9]+$/.test(q)) return 0;
  const words = String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (words.length < 2) return 0;
  const initials = words.map((w) => w[0]).join('');
  if (initials === q) return 4;
  if (initials.startsWith(q)) return 3;
  if (initials.includes(q)) return 2;
  if (initials[0] === q[0]) {
    let qi = 1;
    for (let i = 1; i < initials.length && qi < q.length; i++) {
      if (initials[i] === q[qi]) qi++;
    }
    if (qi === q.length) return 1;
  }
  return 0;
}

/**
 * Filter commands by free-text query (title, aliases, keywords, and word-initial acronyms).
 */
export function filterPaletteCommands(commands: any, query: any) {
  const list = Array.isArray(commands) ? commands : [];
  const q = String(query || '')
    .trim()
    .toLowerCase();
  if (!q) return list.slice(0, 50);
  const queryWords = q.split(/\s+/).filter(Boolean);
  const scored: Array<{ cmd: any; score: number }> = [];
  for (const c of list) {
    if (!c) continue;
    const aliases = Array.isArray(c.aliases)
      ? c.aliases.map((a: any) => String(a || '').trim().toLowerCase()).filter(Boolean)
      : [];
    const keywords = Array.isArray(c.keywords) ? c.keywords : [];
    const titleLow = String(c.title || '').toLowerCase();
    const rawTitleLow = String(c.rawTitle || '').toLowerCase();
    const hay = [c.title, c.rawTitle, c.section, ...aliases, ...keywords, c.id]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    let score = 0;
    if (aliases.includes(q)) {
      score = 100;
    } else if (titleLow === q || rawTitleLow === q) {
      score = 95;
    } else if (titleLow.startsWith(q) || rawTitleLow.startsWith(q)) {
      score = 85;
    } else if (titleLow.includes(q) || rawTitleLow.includes(q)) {
      score = 70;
    }

    const initCandidates = [c.title, c.rawTitle, ...keywords].filter(Boolean);
    let bestInit = 0;
    for (const cand of initCandidates) {
      const s = scoreInitialism(cand, q);
      if (s > bestInit) bestInit = s;
    }
    if (bestInit === 4) score = Math.max(score, 90);
    else if (bestInit === 3) score = Math.max(score, 75);
    else if (bestInit === 2) score = Math.max(score, 55);
    else if (bestInit === 1) score = Math.max(score, 40);

    if (score < 50) {
      if (hay.includes(q) || queryWords.every((w) => hay.includes(w))) {
        score = 50;
      }
    }
    if (score > 0) scored.push({ cmd: c, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 50).map((s) => s.cmd);
}

/**
 * Normalize shortcuts for display.
 */
export function formatShortcut(shortcut: any, isMac = false) {
  if (!shortcut) return '';
  return String(shortcut)
    .replace(/mod\+/gi, isMac ? '⌘' : 'Ctrl+')
    .replace(/shift\+/gi, isMac ? '⇧' : 'Shift+')
    .replace(/opt\+|alt\+/gi, isMac ? '⌥' : 'Alt+')
    .replace(/ctrl\+/gi, isMac ? '⌃' : 'Ctrl+')
    .replace(/enter/gi, '↵')
    .replace(/arrowup/gi, '↑')
    .replace(/arrowdown/gi, '↓')
    .replace(/arrowleft/gi, '←')
    .replace(/arrowright/gi, '→');
}

/* -------------------------------------------------------------------------- */
/* PR search (`#…` / `#$…`) — pure helpers shared by modal + pulls palettes   */
/* -------------------------------------------------------------------------- */

/**
 * Detect PR-search mode from a palette query.
 * Accepted forms: `#123`, `#name`, `#$123`, `#$title words`.
 * The `$` after `#` is optional documentation sugar (not required).
 *
 * @returns {{ isPrSearch: boolean, term: string, raw: string }}
 */
