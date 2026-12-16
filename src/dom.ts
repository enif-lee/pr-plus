/**
 * DOM manipulation for GitHub PR list tree view.
 * Keeps native list rows; applies stack depth via left indent and reordering.
 */

const PR_TREE_TOGGLE_ID = 'pr-tree-toggle';
const PR_TREE_INDENT_CLASS = 'pr-tree-indented';
const PR_TREE_ACTIVE_CLASS = 'pr-tree-active';
const PR_TREE_DECORATED_CLASS = 'pr-tree-decorated';
const PR_TREE_META_CLASS = 'pr-tree-row-meta';
const PR_TREE_META_HOST_CLASS = 'pr-tree-meta-host';
const PR_TREE_STALE_ROW_CLASS = 'pr-tree-stale-row';

/** GitHub React pulls dashboard (Preview list). Stable testids, not CSS-module hashes. */
const PR_REACT_TITLE_LINK = 'a[data-testid="listitem-title-link"]';
const PR_REACT_LIST_ROW = `li:has(${PR_REACT_TITLE_LINK})`;

const PR_ROW_SELECTORS = [
  '.js-navigation-container .js-issue-row',
  '.js-issue-row:has(.octicon-git-pull-request)',
  '.js-issue-row:has(.octicon-git-pull-request-draft)',
  'li[role="listitem"]:has(a[data-hovercard-url*="/pull"])',
  'li[role="listitem"]:has(h3 a[href*="/pull/"])',
  'li[role="listitem"]:has(a[href*="/pull/"])',
  '#js-issues-results [id^="issue_"]',
  '[data-testid="issue-pr-row"]',
  'div[id^="issue_"]',
  // 2026 React pulls dashboard: <li> has no role="listitem"
  PR_REACT_LIST_ROW,
  'li:has(> [data-listview-item-title-container])',
  'li[class*="PullsListItem-module"]:has(a[href*="/pull/"])',
];

/** closest() selector for title-click / row-click intercept. */
const PR_LIST_ROW_CLOSEST = [
  '.js-issue-row',
  '[id^="issue_"]',
  'li[role="listitem"]',
  '.js-navigation-container',
  '[data-testid="issue-pr-row"]',
  PR_REACT_LIST_ROW,
].join(', ');

function parseRepoFromPathname(pathname: any) {
  const match = pathname.match(/^\/([^/]+)\/([^/]+)\/pulls(?:\/|$)/);
  if (!match) return null;
  return { owner: match[1], repo: match[2] };
}

function queryAllPrRows(doc: any) {
  const seen = new Set();
  const rows: any[] = [];
  for (const selector of PR_ROW_SELECTORS) {
    let matches: any;
    try {
      matches = doc.querySelectorAll(selector);
    } catch {
      continue;
    }
    for (const el of matches) {
      if (!seen.has(el)) {
        seen.add(el);
        rows.push(el);
      }
    }
  }
  return rows;
}

/** Keep only the largest same-parent group (avoids mixing stray matches). */
function selectPrimaryRowGroup(rows: any) {
  if (rows.length === 0) return [];
  const byParent = new Map();
  for (const row of rows) {
    const parent = row.parentElement;
    if (!parent) continue;
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent).push(row);
  }
  let best: any[] = [];
  for (const group of byParent.values()) {
    if (group.length > best.length) best = group;
  }
  return best.length > 0 ? best : rows;
}

function findOriginalPrRows(doc: any) {
  return selectPrimaryRowGroup(queryAllPrRows(doc));
}

function getPrNumberFromRow(row: any) {
  if (!row) return Number.NaN;

  const idMatch = row.id?.match(/(?:issue_|pull_|PR_)(\d+)/i);
  if (idMatch) return Number.parseInt(idMatch[1], 10);

  const dataNum =
    row.getAttribute?.('data-pull-request-number') ||
    row.getAttribute?.('data-issue-number') ||
    row.dataset?.pullRequestNumber ||
    row.dataset?.issueNumber;
  if (dataNum && /^\d+$/.test(dataNum)) {
    return Number.parseInt(dataNum, 10);
  }

  const links = row.querySelectorAll?.(
    'a[href*="/pull/"], a.js-navigation-open, a[id$="_link"], h3 a'
  );
  if (links) {
    for (const link of links) {
      const href = link.getAttribute('href') || link.href || '';
      const m = href.match(/\/pull\/(\d+)(?:\/|$|\?|#)/);
      if (m) return Number.parseInt(m[1], 10);
    }
  }

  const textId = row.querySelector?.('[id*="issue_"], [id*="pull_"]')?.id;
  const nestedId = textId?.match(/(\d+)/)?.[1];
  if (nestedId) return Number.parseInt(nestedId, 10);

  return Number.NaN;
}

function collectPagePrNumbers(doc: any) {
  const numbers: any[] = [];
  const seen = new Set();
  for (const row of findOriginalPrRows(doc)) {
    const num = getPrNumberFromRow(row);
    if (!Number.isFinite(num) || seen.has(num)) continue;
    seen.add(num);
    numbers.push(num);
  }
  return numbers;
}

function findPrListMount(doc: any) {
  const rows = findOriginalPrRows(doc);
  if (rows.length === 0) return null;
  const firstRow = rows[0];
  const parent = firstRow.parentElement;
  if (!parent) return null;
  return { parent, insertBefore: firstRow, rowCount: rows.length };
}

function findPrListContainer(doc: any) {
  const mount = findPrListMount(doc);
  if (mount) return mount.parent;

  return (
    doc.querySelector('#js-issues-results') ||
    doc.querySelector('[aria-label="Pull Requests"]') ||
    doc.querySelector('[aria-label="Issues"]') ||
    doc.querySelector('.js-navigation-container') ||
    doc.querySelector('ul[class*="ListView-module__ul"]') ||
    doc.querySelector('[id$="-list-view-container"]') ||
    doc.querySelector('react-app[app-name="pull-requests"]') ||
    doc.querySelector('main')
  );
}

function closestPrListRow(el: any) {
  if (!el?.closest) return null;
  try {
    return el.closest(PR_LIST_ROW_CLOSEST);
  } catch {
    return el.closest('.js-issue-row, [id^="issue_"], li[role="listitem"]');
  }
}

function buildDepthAndOrderMaps(forest: any) {
  const treeApi = (globalThis as any).PRTree;
  const flat = treeApi.flattenPrTree(forest);
  const depthByNumber = new Map();
  const order: any[] = [];
  for (const { pr, depth } of flat) {
    depthByNumber.set(pr.number, depth);
    order.push(pr.number);
  }
  return { depthByNumber, order };
}

function applyTreeIndents(doc: any, forest: any) {
  const rows = findOriginalPrRows(doc);
  if (rows.length === 0) return 0;

  const parent = rows[0].parentElement;
  if (!parent) return 0;

  const { depthByNumber, order } = buildDepthAndOrderMaps(forest);
  const rowByNumber = new Map();

  for (const [index, row] of rows.entries()) {
    if (row.dataset.prTreeOriginalIndex === undefined) {
      row.dataset.prTreeOriginalIndex = String(index);
    }
    const num = getPrNumberFromRow(row);
    if (Number.isFinite(num)) rowByNumber.set(num, row);
  }

  // Prefer reordering only rows we can identify; keep unknowns at end.
  const orderedRows: any[] = [];
  const used = new Set();
  for (const num of order) {
    const row = rowByNumber.get(num);
    if (row) {
      orderedRows.push(row);
      used.add(row);
    }
  }
  for (const row of rows) {
    if (!used.has(row)) orderedRows.push(row);
  }

  // Moving an already ordered row detaches its focused checkbox. GitHub updates
  // row classes on selection, so decoration repair must not move those rows.
  const rowSet = new Set(orderedRows);
  let cursor = parent.firstElementChild;
  for (const row of orderedRows) {
    while (cursor && !rowSet.has(cursor)) cursor = cursor.nextElementSibling;
    if (row === cursor) cursor = cursor.nextElementSibling;
    else parent.insertBefore(row, cursor);
  }

  let applied = 0;
  for (const row of orderedRows) {
    const num = getPrNumberFromRow(row);
    const depth = Number.isFinite(num) ? (depthByNumber.get(num) ?? 0) : 0;
    row.classList.add(PR_TREE_INDENT_CLASS, PR_TREE_ACTIVE_CLASS);
    row.dataset.prTreeDepth = String(depth);
    row.style.setProperty('--pr-tree-depth', String(depth));
    applied += 1;
  }

  return applied;
}

function clearTreeIndents(doc: any) {
  const rows = [...doc.querySelectorAll(`.${PR_TREE_INDENT_CLASS}, [data-pr-tree-depth]`)];
  const parent = rows[0]?.parentElement;

  if (parent && rows.length > 0) {
    const sorted = [...(rows as any)].sort(
      (a, b) =>
        Number(a.dataset.prTreeOriginalIndex ?? 0) -
        Number(b.dataset.prTreeOriginalIndex ?? 0)
    );
    for (const row of sorted) {
      parent.appendChild(row);
    }
  }

  for (const row of rows) {
    row.classList.remove(PR_TREE_INDENT_CLASS, PR_TREE_ACTIVE_CLASS);
    row.style.removeProperty('--pr-tree-depth');
    delete row.dataset.prTreeDepth;
  }

  return rows.length;
}

function countUnstyledPrRows(doc: any) {
  const rows = findOriginalPrRows(doc);
  if (rows.length === 0) return 0;
  return rows.filter((row: any) => !row.classList.contains(PR_TREE_INDENT_CLASS)).length;
}

const PR_TREE_REVIEW_STATE = 'prTreeReviewState';
const PR_TREE_NATIVE_META_CLASS = 'pr-tree-native-meta';

/**
 * Title column host (second flex column: title + labels + meta line).
 */
function findSecondColumnHost(row: any) {
  if (!row) return null;

  const title =
    row.querySelector(PR_REACT_TITLE_LINK) ||
    row.querySelector('a.js-navigation-open') ||
    row.querySelector('a[id$="_link"]') ||
    row.querySelector('h3 a[href*="/pull/"]') ||
    row.querySelector('a[href*="/pull/"]');

  if (title?.parentElement) {
    const col =
      title.closest('[data-listview-item-title-container]') ||
      title.closest('[class*="Title-module__container"]') ||
      title.closest('.flex-auto') ||
      title.parentElement;
    return col;
  }

  const direct = [...(row.children || [])];
  if (direct.length >= 2) return direct[1];
  const nested = row.firstElementChild ? [...row.firstElementChild.children] : [];
  if (nested.length >= 2) return nested[1];

  return row;
}

function isCompactPrListRow(row: any) {
  if (!row) return false;
  try {
    if (row.closest?.('ul[data-density="compact"], [data-density="compact"]')) {
      return true;
    }
  } catch {
    /* ignore */
  }
  const cls = String(row.className || '');
  return /\blistItemCompact__|\bcompact__/.test(cls);
}

/**
 * Native second meta line: "#123 opened … by … · Review required"
 * (kept hidden so deferred review decisions can still load).
 *
 * 2026-10 refreshed pulls list dropped `Description-module__*` for a hashed
 * `description__*` container (Default) or `leftMetadata__*` /
 * `authorAssociationDescription__*` (Compact). The title cell no longer wraps that line.
 */
function findReactDescription(row: any) {
  const legacy =
    row.querySelector('[class*="PullsListItem-module__description"]') ||
    row.querySelector('[class*="Description-module__container"]') ||
    row
      .querySelector('[data-testid="timestamp-container"]')
      ?.closest('[class*="Description-module"]');
  if (legacy) return legacy;

  const isSafeNativeDesc = (el: any) =>
    el &&
    el !== row &&
    !el.classList?.contains(PR_TREE_META_CLASS) &&
    !el.closest?.('[data-listview-item-title-container]') &&
    !el.querySelector?.(PR_REACT_TITLE_LINK);

  const hashed = [
    ...row.querySelectorAll(
      '[class*="description__"], [class*="Description__"], [class*="leftMetadata__"]'
    ),
  ].find(
    (el: any) =>
      isSafeNativeDesc(el) &&
      (el.querySelector(
        '[data-testid="timestamp-container"], [data-testid="author-filter-link"], relative-time'
      ) ||
        /#\d+/.test(el.textContent || ''))
  );
  if (hashed) return hashed;

  const anchor =
    row.querySelector('[data-testid="timestamp-container"]') ||
    row.querySelector('[data-testid="author-filter-link"]');
  let el = anchor?.parentElement;
  while (el && el !== row) {
    if (
      isSafeNativeDesc(el) &&
      /#\d+/.test(el.textContent || '') &&
      el.querySelector(
        '[data-testid="author-filter-link"], .opened-by, relative-time'
      )
    ) {
      return el;
    }
    el = el.parentElement;
  }
  return null;
}

function findNativeSecondRow(row: any) {
  if (!row) return null;

  const marked = row.querySelector(`.${PR_TREE_NATIVE_META_CLASS}`);
  if (marked) return marked;

  const openedBy = row.querySelector('.opened-by');
  if (openedBy) {
    return (
      openedBy.closest('div.d-flex.mt-1') ||
      openedBy.closest('div.d-flex') ||
      openedBy.parentElement
    );
  }

  const reactDesc = findReactDescription(row);
  if (reactDesc) return reactDesc;

  const col = findSecondColumnHost(row);
  if (!col) return null;
  for (const el of col.querySelectorAll('.text-small.color-fg-muted, .mt-1.text-small, div.d-flex.mt-1')) {
    if (el.classList.contains(PR_TREE_META_CLASS)) continue;
    if (el.querySelector('.opened-by') || /#\d+/.test(el.textContent || '')) return el;
  }
  return null;
}

function detectReviewState(text: any) {
  if (!text) return null;
  if (/changes\s+requested|review\s+requesting\s+changes/i.test(text)) {
    return 'changes_requested';
  }
  if (/review\s+required/i.test(text)) return 'review_required';
  if (/\bapproved\b|\breview\s+approvals?\b/i.test(text)) return 'approved';
  return null;
}

function detectReviewStateFromRow(row: any, nativeSecond: any) {
  const fromNative = detectReviewState(nativeSecond?.textContent || '');
  if (fromNative) return fromNative;
  // Compact mode renders review state in a right-hand cell with aria-label="Filter by review: Approved"
  const reviewEls = row?.querySelectorAll?.(
    '[aria-label*="review" i], [class*="metadataReview"], a[href*="#partial-pull-merging"]'
  );
  if (reviewEls) {
    for (const el of reviewEls) {
      if (
        el.closest?.(`.${PR_TREE_META_CLASS}`) ||
        el.closest?.('[data-listview-item-title-container]')
      ) {
        continue;
      }
      const fromAria = detectReviewState(el.getAttribute?.('aria-label') || '');
      if (fromAria) return fromAria;
      const fromText = detectReviewState(el.textContent || '');
      if (fromText) return fromText;
    }
  }
  return '';
}

/** Single muted gray chip: base ← head */
function buildBranchBadge(doc: any, pr: any) {
  const badge = doc.createElement('span');
  badge.className = 'pr-tree-badge pr-tree-badge-branch';
  const label = `${pr.baseRef} ← ${pr.headRef}`;
  badge.textContent = label;
  badge.title = `${pr.baseRef} ← ${pr.headRef}`;
  badge.setAttribute('aria-label', `base ${pr.baseRef}, head ${pr.headRef}`);
  return badge;
}

function buildDraftBadge(doc: any) {
  const badge = doc.createElement('span');
  badge.className = 'pr-tree-badge pr-tree-badge-draft';
  badge.textContent = 'Draft';
  return badge;
}

function buildReviewBadge(doc: any, label: any, kind: any) {
  const badge = doc.createElement('span');
  badge.className = `pr-tree-badge pr-tree-badge-${kind}`;
  badge.textContent = label;
  return badge;
}

function buildPrNumberEl(doc: any, pr: any) {
  const el = doc.createElement('span');
  el.className = 'pr-tree-pr-number';
  el.textContent = `#${pr.number}`;
  return el;
}

function appendReviewBadge(doc: any, parent: any, reviewState: any) {
  if (reviewState === 'review_required') {
    parent.appendChild(buildReviewBadge(doc, 'Review required', 'review-required'));
  } else if (reviewState === 'changes_requested') {
    parent.appendChild(buildReviewBadge(doc, 'Changes requested', 'changes-requested'));
  } else if (reviewState === 'approved') {
    parent.appendChild(buildReviewBadge(doc, 'Approved', 'approved'));
  }
}

function extractNativeMetaBits(nativeSecond: any, pr: any) {
  const relativeTime = nativeSecond?.querySelector?.('relative-time');
  const authorLink =
    nativeSecond?.querySelector?.('.opened-by a[data-hovercard-type="user"]') ||
    nativeSecond?.querySelector?.('.opened-by a.Link--muted') ||
    nativeSecond?.querySelector?.('.opened-by a[href*="author"]') ||
    nativeSecond?.querySelector?.('.opened-by a') ||
    nativeSecond?.querySelector?.('[data-testid="author-filter-link"]');

  return {
    relativeTime: relativeTime ? relativeTime.cloneNode(true) : null,
    authorLink: authorLink ? authorLink.cloneNode(true) : null,
    authorLogin:
      authorLink?.textContent?.trim() ||
      (typeof pr?.author === 'string' && pr.author ? pr.author : null),
  };
}

function listMessage(doc: any, key: string, substitutions?: any) {
  const locale = doc.documentElement?.getAttribute('data-prp-app-locale') ||
    doc.documentElement?.getAttribute('lang') || 'en';
  return (globalThis as any).PRModalI18n?.formatMessage?.(key, locale, substitutions) || key;
}

/** "opened <relative-time> by author" from native row (or API author fallback). */
function buildOpenedMeta(doc: any, pr: any, bits: any) {
  const wrap = doc.createElement('span');
  wrap.className = 'pr-tree-opened';

  const hasTime = Boolean(bits.relativeTime);
  const hasAuthor = Boolean(bits.authorLink || bits.authorLogin);
  if (!hasTime && !hasAuthor) return null;

  if (hasTime) {
    wrap.appendChild(doc.createTextNode('opened '));
    const time = bits.relativeTime;
    time.classList.add('pr-tree-relative-time');
    wrap.appendChild(time);
  }

  if (hasAuthor) {
    wrap.appendChild(doc.createTextNode(hasTime ? ' by ' : 'by '));
    if (bits.authorLink) {
      const a = bits.authorLink;
      a.classList.add('pr-tree-author');
      // Keep GitHub hovercard attrs; strip noisy tooltips noise.
      wrap.appendChild(a);
    } else {
      const span = doc.createElement('span');
      span.className = 'pr-tree-author';
      span.textContent = bits.authorLogin;
      wrap.appendChild(span);
    }
  }

  if (pr.viewerDidAuthor === true) {
    const author = wrap.querySelector('.pr-tree-author');
    if (author) {
      author.classList.add('pr-tree-author-self');
      const marker = listMessage(doc, 'list_author_me');
      const self = doc.createElement('span');
      self.className = 'pr-tree-author-me';
      self.textContent = marker;
      author.appendChild(self);
      const label = author.getAttribute('aria-label');
      if (label) author.setAttribute('aria-label', `${label}${marker}`);
    }
  }
  return wrap;
}

function hideNativeSecond(nativeSecond: any) {
  if (!nativeSecond || nativeSecond.classList.contains(PR_TREE_META_CLASS)) return;
  nativeSecond.classList.add(PR_TREE_NATIVE_META_CLASS);
  nativeSecond.setAttribute('hidden', '');
  nativeSecond.setAttribute('aria-hidden', 'true');
}

/** Re-hide a description GitHub replaced after the first paint. No-op when already hidden. */
function rehideNativeDescriptions(doc: any) {
  let hidden = 0;
  for (const row of findOriginalPrRows(doc)) {
    if (row.querySelector(`.${PR_TREE_NATIVE_META_CLASS}`)) continue;
    const nativeSecond = findNativeSecondRow(row);
    if (!nativeSecond) continue;
    hideNativeSecond(nativeSecond);
    hidden += 1;
  }
  return hidden;
}

function resolveReviewState(row: any, nativeSecond: any, meta: any) {
  const live = detectReviewStateFromRow(row, nativeSecond);
  if (live) return live;
  return meta?.dataset?.[PR_TREE_REVIEW_STATE] || '';
}

function buildMagicLinkEl(doc: any, link: any) {
  const a = doc.createElement('a');
  a.className = 'pr-tree-badge pr-tree-badge-magic';
  a.href = link.url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.textContent = link.key;
  a.title = `Open ${link.key}`;
  a.setAttribute('aria-label', `Magic link ${link.key}`);
  // Don't trigger GitHub row navigation.
  a.addEventListener('click', (e: any) => e.stopPropagation());
  return a;
}

function appendMagicLinks(doc: any, parent: any, pr: any) {
  const links = Array.isArray(pr?.magicLinks) ? pr.magicLinks : [];
  for (const link of links) {
    if (!link?.url || !link?.key) continue;
    parent.appendChild(buildMagicLinkEl(doc, link));
  }
}

/** Compact totals share the lower metadata row's badge rules. */
function buildRowChangeStats(doc: any, pr: any) {
  if (!Number.isFinite(pr.additions) || !Number.isFinite(pr.deletions)) return null;
  const stats = doc.createElement('span');
  stats.className = 'pr-tree-badge pr-tree-change-stats';
  for (const [kind, sign, value] of [['additions', '+', pr.additions], ['deletions', '−', pr.deletions]]) {
    const count = doc.createElement('span');
    count.className = `pr-tree-${kind}`;
    count.textContent = `${sign}${value >= 1000 ? `${Number((value / 1000).toFixed(1))}k` : value}`;
    count.title = `${sign}${value}`;
    stats.appendChild(count);
  }
  return stats;
}

function fillMetaContent(doc: any, meta: any, pr: any, reviewState: any, nativeSecond: any) {
  const bits = extractNativeMetaBits(nativeSecond, pr);
  const next = doc.createElement('div');
  next.appendChild(buildPrNumberEl(doc, pr));
  const opened = buildOpenedMeta(doc, pr, bits);
  if (opened) next.appendChild(opened);
  if (pr.draft) next.appendChild(buildDraftBadge(doc));
  appendReviewBadge(doc, next, reviewState);
  appendMagicLinks(doc, next, pr);
  if (pr.baseRef && pr.headRef) next.appendChild(buildBranchBadge(doc, pr));

  const state = String(pr.listChecksState || '').toUpperCase();
  const kind = state === 'SUCCESS' ? 'success' :
    ['FAILURE', 'ERROR'].includes(state) ? 'failure' :
    ['PENDING', 'EXPECTED'].includes(state) ? 'pending' : null;
  if (kind) {
    const status = doc.createElement('span');
    status.className = `pr-tree-badge pr-tree-checks pr-tree-checks-${kind}`;
    const hasCounts = Number.isInteger(pr.listChecksPassed) && Number.isInteger(pr.listChecksTotal);
    const label = hasCounts
      ? listMessage(doc, 'list_checks_summary', { passed: pr.listChecksPassed, total: pr.listChecksTotal,
          status: listMessage(doc, `list_checks_${kind}`) })
      : listMessage(doc, `list_checks_${kind}`);
    status.title = label;
    status.setAttribute('role', 'img');
    status.setAttribute('aria-label', label);
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '12');
    svg.setAttribute('height', '12');
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    // GitHub Primer Octicons (16px): check, x, dot-fill.
    const paths = {
      success: 'M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0Z',
      failure: 'M3.72 3.72a.75.75 0 0 1 1.06 0L8 6.94l3.22-3.22a.749.749 0 0 1 1.275.326.749.749 0 0 1-.215.734L9.06 8l3.22 3.22a.749.749 0 0 1-.326 1.275.749.749 0 0 1-.734-.215L8 9.06l-3.22 3.22a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042L6.94 8 3.72 4.78a.75.75 0 0 1 0-1.06Z',
      pending: 'M8 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z',
    };
    const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', paths[kind]);
    svg.appendChild(path);
    status.appendChild(svg);
    if (hasCounts) {
      const counts = doc.createElement('span');
      counts.textContent = `${pr.listChecksPassed}/${pr.listChecksTotal}`;
      status.appendChild(counts);
    }
    next.appendChild(status);
  }
  const stats = buildRowChangeStats(doc, pr);
  if (stats) next.appendChild(stats);
  // Relative-time custom elements change their text after connecting. Compare
  // the source snapshot, not the live children, to avoid observer rebuild loops.
  const signature = next.innerHTML;
  if (meta.__prTreeContent === signature) return false;
  meta.__prTreeContent = signature;
  // Keep unchanged author/relative-time nodes connected when only badges change.
  // Reconnecting GitHub's relative-time custom element resets its displayed text.
  const oldChildren = [...meta.children];
  const kept = new Set();
  let cursor = meta.firstChild;
  for (const child of [...next.children]) {
    const source = child.outerHTML;
    const existing = oldChildren.find((el: any) => !kept.has(el) && el.__prTreeSource === source);
    const node = existing || child;
    node.__prTreeSource = source;
    kept.add(node);
    if (node === cursor) cursor = cursor.nextSibling;
    else meta.insertBefore(node, cursor);
  }
  for (const child of oldChildren) if (!kept.has(child)) child.remove();
  return true;
}

/**
 * Hide native second-line meta and rebuild as sibling:
 * #number · opened <time> by author · Draft? · Review? · base ← head
 *
 * Native row stays in DOM (hidden) so batch-deferred review decisions still load.
 */
function applyRowMeta(doc: any, row: any, pr: any) {
  if (!row || !pr) return false;
  row.__prTreePr = pr;

  const host = findSecondColumnHost(row);
  if (!host) return false;
  host.classList.add(PR_TREE_META_HOST_CLASS);

  let nativeSecond = findNativeSecondRow(row);
  hideNativeSecond(nativeSecond);

  let meta = host.querySelector(`:scope > .${PR_TREE_META_CLASS}`);
  if (!meta) {
    meta = doc.createElement('div');
    meta.className = `d-flex mt-1 text-small color-fg-muted ${PR_TREE_META_CLASS} pr-tree-second-row`;
    if (nativeSecond && nativeSecond.parentElement === host) {
      nativeSecond.insertAdjacentElement('afterend', meta);
    } else {
      host.appendChild(meta);
    }
  }

  const reviewState = resolveReviewState(row, nativeSecond, meta);
  if (reviewState) meta.dataset[PR_TREE_REVIEW_STATE] = reviewState;

  fillMetaContent(doc, meta, pr, reviewState, nativeSecond);
  row.classList.add(PR_TREE_DECORATED_CLASS);
  if (row.dataset) row.dataset.prTreeDecorated = '1';
  return true;
}

/**
 * After deferred review HTML arrives in the hidden native row, refresh badges.
 * Also refreshes author/time clones if native content changed.
 */
function refreshReviewBadges(doc: any, prs: any) {
  if (!Array.isArray(prs) || prs.length === 0) return 0;
  const byNumber = new Map(prs.map((pr) => [pr.number, pr]));
  let updated = 0;

  for (const row of findOriginalPrRows(doc)) {
    const num = getPrNumberFromRow(row);
    const pr = byNumber.get(num);
    if (!pr) continue;

    const meta = row.querySelector(`.${PR_TREE_META_CLASS}`);
    if (!meta) continue;

    // React replaces the description node when deferred review/checks land.
    let nativeSecond = row.querySelector(`.${PR_TREE_NATIVE_META_CLASS}`);
    if (!nativeSecond) {
      nativeSecond = findNativeSecondRow(row);
      hideNativeSecond(nativeSecond);
    }

    const next = detectReviewStateFromRow(row, nativeSecond);
    const prev = meta.dataset[PR_TREE_REVIEW_STATE] || '';
    if (next && next !== prev) meta.dataset[PR_TREE_REVIEW_STATE] = next;
    if (fillMetaContent(doc, meta, pr, next || prev, nativeSecond)) updated += 1;
  }
  return updated;
}

/** Rebuild second-line meta for list rows from PR API data. */
function applyListDecorations(doc: any, prs: any) {
  if (!Array.isArray(prs) || prs.length === 0) return 0;
  const byNumber = new Map(prs.map((pr) => [pr.number, pr]));
  let applied = 0;
  for (const row of findOriginalPrRows(doc)) {
    const num = getPrNumberFromRow(row);
    if (!Number.isFinite(num)) continue;
    const pr = byNumber.get(num);
    if (!pr) continue;
    if (applyRowMeta(doc, row, pr)) applied += 1;
  }
  return applied;
}

function clearListDecorations(doc: any) {
  for (const stats of doc.querySelectorAll('.pr-tree-change-stats')) stats.remove();
  for (const meta of doc.querySelectorAll(`.${PR_TREE_META_CLASS}`)) {
    meta.remove();
  }
  for (const el of doc.querySelectorAll(`.${PR_TREE_NATIVE_META_CLASS}`)) {
    el.classList.remove(PR_TREE_NATIVE_META_CLASS);
    el.removeAttribute('hidden');
    el.removeAttribute('aria-hidden');
  }
  for (const el of doc.querySelectorAll(`.${PR_TREE_META_HOST_CLASS}`)) {
    el.classList.remove(PR_TREE_META_HOST_CLASS);
  }
  for (const el of doc.querySelectorAll(
    `.${PR_TREE_DECORATED_CLASS}, [data-pr-tree-decorated]`
  )) {
    el.classList.remove(PR_TREE_DECORATED_CLASS);
    if (el.dataset) delete el.dataset.prTreeDecorated;
  }
}

/**
 * Native GH list row control that shows the conversation comment count
 * (speech-bubble icon + number). Best-effort — markup varies by GH version.
 */
function findListRowCommentControl(row: any) {
  if (!row?.querySelector) return null;
  try {
    const withIcon = row.querySelector(
      'a:has(.octicon-comment), a:has([class*="octicon-comment"]), span:has(.octicon-comment)'
    );
    if (withIcon) return withIcon;
  } catch {
    /* :has() may throw on old engines */
  }
  const candidates = row.querySelectorAll?.(
    'a.Link--muted, a[class*="Link"], a[aria-label*="comment" i], a[aria-label*="Comment"]'
  );
  if (candidates) {
    for (const a of candidates) {
      const label = String(a.getAttribute?.('aria-label') || '');
      if (/comment/i.test(label)) return a;
      if (a.querySelector?.('.octicon-comment, [class*="octicon-comment"]')) {
        return a;
      }
    }
  }
  // React list: bare `<div><svg.octicon-comment/> 119</div>`
  return row.querySelector?.('.octicon-comment')?.parentElement || null;
}

function findListRowByNumber(doc: any, prNumber: any) {
  const n = Number(prNumber);
  if (!Number.isFinite(n) || n <= 0) return null;
  for (const row of findOriginalPrRows(doc)) {
    if (getPrNumberFromRow(row) === n) return row;
  }
  return null;
}

function findListRowTitleAnchor(row: any) {
  if (!row?.querySelector) return null;
  return (
    row.querySelector(PR_REACT_TITLE_LINK) ||
    row.querySelector('a.js-navigation-open') ||
    row.querySelector('a[id$="_link"]') ||
    row.querySelector('h3 a[href*="/pull/"]') ||
    row.querySelector('a.Link--primary[href*="/pull/"]') ||
    row.querySelector('a[href*="/pull/"]')
  );
}

/** Contrast text for a GH label hex color (no leading #). */
function labelFgForBg(hex: any) {
  const h = String(hex || 'ededed').replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return '#000000';
  const r = Number.parseInt(h.slice(0, 2), 16);
  const g = Number.parseInt(h.slice(2, 4), 16);
  const b = Number.parseInt(h.slice(4, 6), 16);
  // Relative luminance (sRGB approx)
  const y = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return y > 0.55 ? '#000000' : '#ffffff';
}

function normalizeListLabel(raw: any) {
  if (raw == null) return null;
  if (typeof raw === 'string') {
    const name = raw.trim();
    return name ? { name, color: 'ededed', description: '' } : null;
  }
  const name = String(raw.name || raw.label || '').trim();
  if (!name) return null;
  return {
    name,
    color: String(raw.color || 'ededed').replace(/^#/, ''),
    description: String(raw.description || ''),
  };
}

function findListRowLabelsHost(row: any) {
  if (!row?.querySelector) return null;
  const owned = row.querySelector('.pr-tree-list-labels');
  if (owned) return owned;
  const classic = row.querySelector('.labels, .labels-list, [data-testid="list-row-labels"]');
  if (classic) return classic;
  const firstLabel = row.querySelector(
    'a.IssueLabel, span.IssueLabel, a.hx_IssueLabel, [class*="IssueLabel"]'
  );
  // React list wraps each chip in its own "Filter by label" button
  const chip = firstLabel?.closest?.('button') || firstLabel;
  return chip?.parentElement || null;
}

/** Label names currently painted on a list row, in display order. */
function readListRowLabelNames(row: any) {
  const host = findListRowLabelsHost(row);
  if (!host) return [];
  const names: string[] = [];
  for (const el of host.querySelectorAll(
    'a.IssueLabel, span.IssueLabel, a.hx_IssueLabel, [class*="IssueLabel"]'
  )) {
    if (el.parentElement?.closest?.('[class*="IssueLabel"]')) continue;
    const name = String(el.getAttribute?.('data-name') || el.textContent || '').trim();
    if (name) names.push(name);
  }
  return names;
}

/**
 * Hide a row whose PR no longer matches the list filter (merged, closed, …).
 * The native row stays in the DOM so GitHub's own re-render can replace it.
 */
function hideStaleListRow(row: any) {
  if (!row?.classList) return false;
  if (row.classList.contains(PR_TREE_STALE_ROW_CLASS)) return false;
  row.classList.add(PR_TREE_STALE_ROW_CLASS);
  row.setAttribute('hidden', '');
  row.setAttribute('aria-hidden', 'true');
  return true;
}

/**
 * Rebuild native list-row label chips from detail.labels.
 * Replaces an existing labels host or inserts after the title link.
 */
function applyListRowLabels(doc: any, row: any, labels: any) {
  if (!row || !doc) return false;
  // Compact list rows intentionally omit label chips; inserting them breaks the layout.
  if (isCompactPrListRow(row)) return false;
  const list = (Array.isArray(labels) ? labels : [])
    .map(normalizeListLabel)
    .filter(Boolean);

  let host = findListRowLabelsHost(row);
  if (!host) {
    if (!list.length) return true; // nothing to clear
    host = doc.createElement('span');
    host.className = 'labels lh-default d-block d-md-inline pr-tree-list-labels';
    const title = findListRowTitleAnchor(row);
    if (title?.parentElement) {
      title.insertAdjacentElement('afterend', host);
    } else {
      const col = findSecondColumnHost(row);
      (col || row).appendChild(host);
    }
  } else if (!host.classList.contains('pr-tree-list-labels')) {
    host.classList.add('pr-tree-list-labels');
  }

  host.replaceChildren();
  for (const lab of list) {
    const a = doc.createElement('a');
    a.className = 'IssueLabel hx_IssueLabel pr-tree-list-label';
    a.textContent = lab.name;
    a.title = lab.description || lab.name;
    a.setAttribute('data-name', lab.name);
    a.setAttribute('data-pr-tree-label', '1');
    const bg = `#${lab.color}`;
    a.style.backgroundColor = bg;
    a.style.color = labelFgForBg(lab.color);
    // Non-navigating chip — row open is handled by title / intercept
    a.href = '#';
    a.addEventListener('click', (e: any) => {
      try {
        e.preventDefault();
        e.stopPropagation();
      } catch {
        /* ignore */
      }
    });
    host.appendChild(a);
  }
  return true;
}

/**
 * Patch native list-row comment count for one PR from known detail.
 * @returns {boolean} true when a control was updated
 */
function updateListRowCommentCount(doc: any, prNumber: any, count: any) {
  const n = Number(prNumber);
  const c = Number(count);
  if (!Number.isFinite(n) || n <= 0 || !Number.isFinite(c) || c < 0) {
    return false;
  }
  const row = findListRowByNumber(doc, n);
  if (!row) return false;
  const el = findListRowCommentControl(row);
  if (!el) return false;

  const label = c === 1 ? '1 comment' : `${c} comments`;
  try {
    const aria = el.getAttribute?.('aria-label');
    if (aria && /comment/i.test(aria)) {
      el.setAttribute('aria-label', label);
    }
  } catch {
    /* ignore */
  }

  // Prefer a dedicated numeric span (icon sibling)
  try {
    const spans = el.querySelectorAll?.('span');
    if (spans) {
      for (const span of spans) {
        if (span.querySelector?.('svg, .octicon, [class*="octicon"]')) continue;
        const t = String(span.textContent || '').trim();
        if (/^\d+$/.test(t)) {
          span.textContent = String(c);
          return true;
        }
      }
    }
  } catch {
    /* ignore */
  }

  // Text node next to the icon
  try {
    for (const node of el.childNodes || []) {
      if (node.nodeType !== 3) continue; // TEXT_NODE
      const t = String(node.textContent || '');
      const m = t.match(/\d+/);
      if (m) {
        node.textContent = t.replace(/\d+/, String(c));
        return true;
      }
    }
  } catch {
    /* ignore */
  }

  return false;
}

function patchListRowTitle(row: any, title: any) {
  if (typeof title !== 'string' || !title.trim()) return false;
  const anchor = findListRowTitleAnchor(row);
  if (!anchor) return false;
  const next = title.trim();
  if (String(anchor.textContent || '').trim() === next) return false;
  anchor.textContent = next;
  return true;
}

/**
 * Patch one native row from a pulls-list snapshot PR: title, labels and
 * comment count. Labels are rebuilt only when the name set differs, so
 * untouched rows keep GitHub's own filter chips. Draft / branch meta comes
 * from the open-pulls decorations, not from here.
 */
/**
 * Repaint label chips only when the set differs. GitHub paints chips sorted by
 * name (API order differs); rebuilding identical chips made them flash.
 */
function syncListRowLabels(doc: any, row: any, labels: any) {
  if (isCompactPrListRow(row)) return false;
  const byName = (a: string, b: string) =>
    a.localeCompare(b, undefined, { sensitivity: 'base' });
  const next = (Array.isArray(labels) ? labels : [])
    .map(normalizeListLabel)
    .filter(Boolean)
    .sort((a: any, b: any) => byName(a.name, b.name));
  const painted = readListRowLabelNames(row).sort(byName);
  if (next.map((l: any) => l.name).join('\n') === painted.join('\n')) return false;
  return applyListRowLabels(doc, row, next);
}

function applyListRowSnapshot(doc: any, row: any, pr: any) {
  if (!doc || !row || !pr || typeof pr !== 'object') return false;
  let changed = patchListRowTitle(row, pr.title);
  if (Array.isArray(pr.labels) && syncListRowLabels(doc, row, pr.labels)) {
    changed = true;
  }
  const count = Number(pr.listCommentCount);
  if (
    pr.listCommentCount != null &&
    Number.isFinite(count) &&
    count >= 0 &&
    updateListRowCommentCount(doc, Number(pr.number), count)
  ) {
    changed = true;
  }
  if (row.__prTreePr) applyRowMeta(doc, row, { ...row.__prTreePr, ...pr });
  return changed;
}

/**
 * Re-render one list row from the open PR detail (labels, title, draft meta,
 * comment count). Prefer this over full list soft-reload — uses in-memory
 * truth from the shell the user just left.
 *
 * @param {Document} doc
 * @param {number} prNumber
 * @param {object} detail  flat PR detail / list-pr shape
 * @returns {boolean}
 */
function applyListRowFromDetail(doc: any, prNumber: any, detail: any) {
  if (!doc || !detail || typeof detail !== 'object') return false;
  const n = Number(prNumber || detail.number);
  if (!Number.isFinite(n) || n <= 0) return false;
  const row = findListRowByNumber(doc, n);
  if (!row) return false;

  let changed = patchListRowTitle(row, detail.title);

  // Labels (native chips — not covered by applyRowMeta decorations).
  // Only when the key is present (explicit write-through). Missing key = leave
  // server HTML alone so a partial detail snapshot cannot wipe chips.
  if (Object.prototype.hasOwnProperty.call(detail, 'labels')) {
    if (syncListRowLabels(doc, row, detail.labels || [])) changed = true;
  }

  // Comment count when caller provides a complete total
  const commentCount = Number(
    detail.listCommentCount ?? detail._listCommentCount ?? detail.commentCount
  );
  if (Number.isFinite(commentCount) && commentCount >= 0) {
    if (updateListRowCommentCount(doc, n, commentCount)) changed = true;
  }

  // pr+ second-line meta: draft / branch / magic links. Patch only what the
  // detail carries onto the row's list data — replacing it dropped checks,
  // change stats and opened-at until the list refresh restored them (flicker
  // right after the shell closes).
  const patch: any = { number: n };
  if (detail.title != null) patch.title = detail.title;
  if (Object.prototype.hasOwnProperty.call(detail, 'draft')) {
    patch.draft = Boolean(detail.draft);
  }
  const baseRef = detail.baseRef || detail.base?.ref;
  if (baseRef) patch.baseRef = baseRef;
  const headRef = detail.headRef || detail.head?.ref;
  if (headRef) patch.headRef = headRef;
  const author =
    typeof detail.author === 'string'
      ? detail.author
      : detail.author?.login || detail.user?.login;
  if (author) patch.author = author;
  if (Array.isArray(detail.labels)) patch.labels = detail.labels;
  if (detail.magicLinks !== undefined) patch.magicLinks = detail.magicLinks;
  if (applyRowMeta(doc, row, { ...(row.__prTreePr || {}), ...patch })) changed = true;

  return changed;
}

function countMissingDecorations(doc: any, prs: any) {
  if (!Array.isArray(prs) || prs.length === 0) return 0;
  const byNumber = new Map(prs.map((pr) => [pr.number, pr]));
  let missing = 0;
  for (const row of findOriginalPrRows(doc)) {
    const num = getPrNumberFromRow(row);
    if (!byNumber.has(num)) continue;
    const meta = row.querySelector(`.${PR_TREE_META_CLASS}`);
    if (
      !row.classList?.contains(PR_TREE_DECORATED_CLASS) ||
      !meta ||
      !meta.querySelector('.pr-tree-pr-number')
    ) {
      missing += 1;
    }
  }
  return missing;
}

function createToggleButton(doc: any, { onShowTree, onShowOriginal, initialMode = 'tree' }: any) {
  let existing = doc.getElementById(PR_TREE_TOGGLE_ID);
  if (existing) existing.remove();

  const btn = doc.createElement('button');
  btn.id = PR_TREE_TOGGLE_ID;
  btn.type = 'button';
  btn.className = 'pr-tree-toggle btn btn-sm';

  let mode = initialMode;

  function listMsg(key: string, fallback: string) {
    try {
      const pure = (globalThis as any).PRModalI18n;
      // Prefer resolved app locale stamp over raw pref (auto)
      let locale =
        doc.documentElement?.getAttribute?.('data-prp-app-locale') ||
        doc.documentElement?.getAttribute?.('data-prp-ui-language') ||
        'en';
      if (locale === 'auto') {
        locale =
          doc.documentElement?.getAttribute?.('lang') ||
          (doc.documentElement as any)?.lang ||
          'en';
      }
      if (typeof pure?.formatMessage === 'function') {
        const m = pure.formatMessage(key, locale);
        if (m && m !== key) return m;
      }
    } catch {
      /* ignore */
    }
    return fallback;
  }

  function updateLabel() {
    // list_original ≈ default GitHub order; list_tree_view ≈ stack tree
    btn.textContent =
      mode === 'tree'
        ? listMsg('list_original', 'Show default order')
        : listMsg('list_tree_view', 'Show stack tree');
    btn.setAttribute(
      'aria-label',
      mode === 'tree'
        ? listMsg(
            'list_original',
            'Restore GitHub default pull request sort order'
          )
        : listMsg(
            'list_tree_view',
            'Reorder and indent pull requests by branch stack depth'
          )
    );
  }

  btn.addEventListener('click', (event: any) => {
    event.preventDefault();
    event.stopPropagation();
    if (mode === 'tree') {
      onShowOriginal();
      mode = 'original';
    } else {
      onShowTree();
      mode = 'tree';
    }
    updateLabel();
  });

  // External sync (prefs / onboarding) without firing click handlers
  (btn as any).setMode = (nextMode: any) => {
    mode = nextMode === 'original' ? 'original' : 'tree';
    updateLabel();
  };
  // Language pref change — re-read catalogs without changing mode
  (btn as any).rebindLocale = () => {
    updateLabel();
  };

  updateLabel();
  return btn;
}

function mountToggleNearHeader(doc: any, button: any) {
  const anchors = [
    doc.querySelector('.gh-header-actions'),
    doc.querySelector('[data-testid="pr-list-header"]'),
    doc.querySelector('[data-testid="header-title"]')?.parentElement,
    doc.querySelector('button[aria-label="Preview options"]')?.parentElement,
    doc.querySelector('.subnav-search'),
    doc.querySelector('main .subnav-search'),
    doc.querySelector('.table-list-header-toggle'),
    doc.querySelector('main h1')?.parentElement,
    doc.querySelector('[aria-label="Pull Requests"]')?.querySelector?.('header'),
  ];
  for (const anchor of anchors) {
    if (anchor) {
      anchor.appendChild(button);
      return anchor;
    }
  }
  doc.body.appendChild(button);
  return doc.body;
}

const domApi = {
  PR_TREE_TOGGLE_ID,
  PR_TREE_INDENT_CLASS,
  PR_TREE_ACTIVE_CLASS,
  PR_TREE_DECORATED_CLASS,
  PR_TREE_META_CLASS,
  PR_TREE_META_HOST_CLASS,
  PR_ROW_SELECTORS,
  PR_REACT_TITLE_LINK,
  PR_REACT_LIST_ROW,
  PR_LIST_ROW_CLOSEST,
  parseRepoFromPathname,
  closestPrListRow,
  findPrListContainer,
  findPrListMount,
  findOriginalPrRows,
  selectPrimaryRowGroup,
  getPrNumberFromRow,
  collectPagePrNumbers,
  applyTreeIndents,
  clearTreeIndents,
  countUnstyledPrRows,
  findSecondColumnHost,
  isCompactPrListRow,
  applyRowMeta,
  applyListDecorations,
  clearListDecorations,
  findListRowByNumber,
  findListRowTitleAnchor,
  findListRowCommentControl,
  findListRowLabelsHost,
  readListRowLabelNames,
  hideStaleListRow,
  applyListRowLabels,
  updateListRowCommentCount,
  applyListRowSnapshot,
  applyListRowFromDetail,
  countMissingDecorations,
  refreshReviewBadges,
  rehideNativeDescriptions,
  createToggleButton,
  mountToggleNearHeader,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = domApi;
}
if (typeof globalThis !== 'undefined') {
  (globalThis as any).PRTreeDOM = domApi;
}
