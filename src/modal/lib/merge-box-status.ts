/**
 * Pure merge-box status copy + primary CTA presentation from PR detail fields.
 * Mirrors GitHub's merge box role: one headline, one helper, clear CTAs,
 * and full GitHub Repository Rulesets enforcement.
 */
import {
  evaluatePrRulesets,
  summarizeBranchRules,
  summarizeHeadBranchRules,
  type PrRulesetEvaluation,
} from './rulesets';

export type MergeBoxTone =
  | 'ok'
  | 'warn'
  | 'danger'
  | 'muted'
  | 'draft'
  /** GitHub merged purple */
  | 'merged'
  /** Closed without merge — red */
  | 'closed';

/** Button visual variant (maps to prp-btn--*). */
export type MergeCtaVariant = 'ok' | 'warn' | 'danger' | 'default';

export type MergeMethod = 'merge' | 'squash' | 'rebase';

export interface MergeQueueEntryInfo {
  id?: string | null;
  state?: string | null;
  position?: number | null;
  estimatedTimeToMerge?: number | null;
}

export interface MergeBoxStatus {
  kind:
    | 'merged'
    | 'closed'
    | 'draft'
    | 'blocked'
    | 'behind'
    | 'queued'
    | 'conflicts'
    | 'clean'
    | 'unstable'
    | 'unknown';
  tone: MergeBoxTone;
  /** Primary status line (GitHub-like). */
  headline: string;
  /** Supporting explanation under the headline. */
  helper: string;
  /** Optional single-line checks summary (null = omit). */
  checksLine: string | null;
  /** Show primary merge control. */
  showMerge: boolean;
  /**
   * Baseline merge enablement from status alone (before bypass opt-in).
   * For blocked/behind+bypass-offer, this is false until the UI applies opt-in via
   * `resolveMergePrimaryAction`.
   */
  canMerge: boolean;
  /**
   * True when the primary action uses force/bypass wording after opt-in.
   * Baseline from `buildMergeBoxStatus` is false; live CTA uses
   * `resolveMergePrimaryAction({ bypassRulesAccepted })`.
   */
  forceMerge: boolean;
  /**
   * Show GitHub-style "Merge without waiting for requirements… (bypass rules)"
   * checkbox. Only for policy-blocked / behind PRs when the viewer may bypass.
   */
  offerBypassRules: boolean;
  /** Primary merge button visual tone — never unqualified green when blocked/warn. */
  ctaVariant: MergeCtaVariant;
  showUpdateBranch: boolean;
  /** True when updating via rebase is allowed by head rules & rebaseability. */
  canRebaseUpdate?: boolean;
  /** True when required_linear_history suggests rebase over merge commit update. */
  preferRebaseUpdate?: boolean;
  /** True when base branch requires merging through a merge queue. */
  useMergeQueue?: boolean;
  /** True when PR is currently in the merge queue. */
  inMergeQueue?: boolean;
  /** Active merge queue entry when queued. */
  mergeQueueEntry?: MergeQueueEntryInfo | null;
  /** Structured GitHub Rulesets evaluation for this PR. */
  rules?: PrRulesetEvaluation | null;
  /** 'ready' | 'draft' | null when toggle not shown */
  draftToggle: 'ready' | 'draft' | null;
  /** Merge conflicts with base — show Resolve conflicts CTA (not force-merge). */
  showResolveConflicts: boolean;
  /** Paths that conflict (may be empty while still dirty). */
  conflictFiles: string[];
  /** Absolute URL to GitHub's web conflict editor, or null. */
  resolveConflictsUrl: string | null;
}

/** GitHub checkbox copy for admin rule bypass. */
export const BYPASS_RULES_CHECKBOX_LABEL =
  'Merge without waiting for requirements to be met (bypass rules)';

function emptyConflictFields(): Pick<
  MergeBoxStatus,
  'showResolveConflicts' | 'conflictFiles' | 'resolveConflictsUrl'
> {
  return {
    showResolveConflicts: false,
    conflictFiles: [],
    resolveConflictsUrl: null,
  };
}

/**
 * Normalize conflict file paths from a detail snapshot.
 */
export function normalizeConflictFiles(detail: any): string[] {
  const raw =
    detail?.conflictFiles ??
    detail?.conflict_files ??
    detail?.conflictingFiles ??
    null;
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const p =
      typeof item === 'string'
        ? item.trim()
        : String(item?.path || item?.filename || item?.filePath || '').trim();
    if (!p || seen.has(p)) continue;
    seen.add(p);
    out.push(p);
  }
  return out;
}

/**
 * GitHub web UI conflict editor for this PR.
 * https://github.com/{owner}/{repo}/pull/{n}/conflicts
 */
export function buildResolveConflictsUrl(detail: any): string | null {
  const d = detail || {};
  const html = String(d.htmlUrl || d.html_url || '').trim().replace(/\/+$/, '');
  if (html && /\/pull\/\d+/i.test(html)) {
    return `${html}/conflicts`;
  }
  const owner = String(d.owner || '').trim();
  const repo = String(d.repo || '').trim();
  const num = Number(d.number);
  if (!owner || !repo || !Number.isFinite(num) || num <= 0) return null;
  return `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pull/${num}/conflicts`;
}

/**
 * Whether GitHub would offer "Update branch" (head is out of date with base).
 * Prefer explicit behind signals; never show when clearly up-to-date (clean/unstable).
 */
export function canUpdateBranch(detail: any): boolean {
  const d = detail || {};
  if (d.merged) return false;
  if (String(d.state || 'open').toLowerCase() !== 'open') return false;

  // GraphQL viewerCanUpdateBranch is authoritative when present:
  // GitHub evaluates bypass actors, head lock/update rules, and behindness.
  if (d.viewerCanUpdateBranch === false) return false;
  if (d.viewerCanUpdateBranch === true) return true;

  const headRules = summarizeHeadBranchRules(
    d.headBranchRules ?? d.head_branch_rules ?? null
  );
  if (headRules.lockBranch || headRules.updateRestricted) return false;

  const behindRaw = d.behindBy ?? d.behind_by;
  if (behindRaw != null && behindRaw !== '') {
    const behindBy = Number(behindRaw);
    if (Number.isFinite(behindBy)) return behindBy > 0;
  }

  const mss = String(d.mergeStateStatus || d.merge_state_status || '')
    .trim()
    .toUpperCase();
  if (mss === 'BEHIND') return true;
  // Up-to-date GraphQL statuses — no update
  if (
    mss === 'CLEAN' ||
    mss === 'UNSTABLE' ||
    mss === 'HAS_HOOKS' ||
    mss === 'DRAFT'
  ) {
    return false;
  }

  const ms = String(d.mergeableState || d.mergeable_state || '')
    .trim()
    .toLowerCase();
  if (ms === 'behind') return true;
  // REST up-to-date
  if (ms === 'clean' || ms === 'unstable' || ms === 'has_hooks') return false;

  // blocked / dirty / unknown without a behind count — treat as not updateable
  // so we never show a dead control on an already-current branch.
  return false;
}

/**
 * REST mergeable_state with GraphQL mergeStateStatus fallback.
 * GitHub: clean | unstable | blocked | dirty | behind | has_hooks | unknown | draft
 *
 * Prefer concrete REST when present, but when REST reports `unknown` (still
 * computing), fall back to concrete GraphQL `mergeStateStatus` instead of
 * shadowing it with `unknown`.
 */
export function effectiveMergeableState(detail: any): string {
  const d = detail || {};
  const rest = String(d.mergeableState || d.mergeable_state || '')
    .trim()
    .toLowerCase();
  const mss = String(d.mergeStateStatus || d.merge_state_status || '')
    .trim()
    .toUpperCase();
  let gqlMapped = '';
  switch (mss) {
    case 'CLEAN':
      gqlMapped = 'clean';
      break;
    case 'UNSTABLE':
      gqlMapped = 'unstable';
      break;
    case 'BLOCKED':
      gqlMapped = 'blocked';
      break;
    case 'DIRTY':
      gqlMapped = 'dirty';
      break;
    case 'BEHIND':
      gqlMapped = 'behind';
      break;
    case 'HAS_HOOKS':
      gqlMapped = 'has_hooks';
      break;
    case 'DRAFT':
      gqlMapped = 'draft';
      break;
    case 'UNKNOWN':
      gqlMapped = 'unknown';
      break;
    default:
      gqlMapped = '';
  }
  if (rest && rest !== 'unknown') return rest;
  if (gqlMapped && gqlMapped !== 'unknown') return gqlMapped;
  return rest || gqlMapped || '';
}

/**
 * Normalize REST boolean or GraphQL mergeable enum to true | false | null.
 * GraphQL: MERGEABLE | CONFLICTING | UNKNOWN
 */
export function normalizeMergeableFlag(detail: any): boolean | null {
  const d = detail || {};
  const raw = d.mergeable;
  if (raw === true || raw === false) return raw;
  if (raw == null || raw === '') return null;
  const s = String(raw).trim().toUpperCase();
  if (s === 'MERGEABLE' || s === 'TRUE' || s === '1') return true;
  if (s === 'CONFLICTING' || s === 'FALSE' || s === '0') return false;
  if (s === 'UNKNOWN') return null;
  return null;
}

/**
 * True when GitHub reports merge conflicts (dirty / mergeable=false not policy-blocked).
 */
export function isMergeConflictState(detail: any): boolean {
  const d = detail || {};
  const mergeableState = effectiveMergeableState(d);
  if (mergeableState === 'dirty') return true;
  if (d.mergeable === false && mergeableState !== 'blocked') return true;
  // GraphQL-style string enums sometimes stored on detail
  const gq = String(d.mergeable || '').toUpperCase();
  if (gq === 'CONFLICTING') return true;
  const mss = String(d.mergeStateStatus || d.merge_state_status || '')
    .trim()
    .toUpperCase();
  if (mss === 'DIRTY') return true;
  return false;
}

export const MERGE_METHODS: Array<{ id: MergeMethod; label: string; description: string }> = [
  {
    id: 'merge',
    label: 'Create a merge commit',
    description:
      'All commits from this branch will be added to the base branch via a merge commit.',
  },
  {
    id: 'squash',
    label: 'Squash and merge',
    description:
      'The commits from this branch will be combined into one commit in the base branch.',
  },
  {
    id: 'rebase',
    label: 'Rebase and merge',
    description:
      'The commits from this branch will be rebased and added to the base branch.',
  },
];

/**
 * Commit count for merge-method copy (GitHub: "The N commits from this branch…").
 * Prefers loaded commits array; falls back to totalCount-style fields.
 */
export function detailCommitCount(detail: any): number | null {
  const d = detail || {};
  if (Array.isArray(d.commits) && d.commits.length > 0) return d.commits.length;
  for (const k of [
    'commitsTotal',
    'commitCount',
    'commits_total',
    'totalCommits',
  ]) {
    const n = Number(d[k]);
    if (Number.isFinite(n) && n > 0) return Math.floor(n);
  }
  return null;
}

/**
 * GitHub-style helper text for a merge method.
 * Squash / rebase include the commit count when known.
 */
export function mergeMethodDescription(
  method: MergeMethod,
  commitCount?: number | null
): string {
  const n = Number(commitCount);
  const hasN = Number.isFinite(n) && n > 0;
  const commitsPhrase = hasN
    ? `${n} commit${n === 1 ? '' : 's'}`
    : 'commits';
  if (method === 'squash') {
    return hasN
      ? `The ${commitsPhrase} from this branch will be combined into one commit in the base branch.`
      : 'The commits from this branch will be combined into one commit in the base branch.';
  }
  if (method === 'rebase') {
    return hasN
      ? `The ${commitsPhrase} from this branch will be rebased and added to the base branch.`
      : 'The commits from this branch will be rebased and added to the base branch.';
  }
  return 'All commits from this branch will be added to the base branch via a merge commit.';
}

export type RepoMergeMethodFlags = {
  allowMergeCommit: boolean | null;
  allowSquashMerge: boolean | null;
  allowRebaseMerge: boolean | null;
};

function boolFlagOrNull(v: unknown): boolean | null {
  if (v === true || v === false) return v;
  return null;
}

/**
 * Read repository merge-method toggles from a PR detail snapshot.
 * Accepts camelCase (our detail) or snake_case (raw REST).
 * `null` means unknown / not yet loaded.
 */
export function readRepoMergeMethodFlags(detail: any): RepoMergeMethodFlags {
  const d = detail || {};
  return {
    allowMergeCommit: boolFlagOrNull(
      d.allowMergeCommit ?? d.allow_merge_commit
    ),
    allowSquashMerge: boolFlagOrNull(
      d.allowSquashMerge ?? d.allow_squash_merge
    ),
    allowRebaseMerge: boolFlagOrNull(
      d.allowRebaseMerge ?? d.allow_rebase_merge
    ),
  };
}

/**
 * Merge methods enabled by repository settings (Settings → General → Pull Requests)
 * intersected with active branch rulesets (`pull_request.allowed_merge_methods` and
 * `required_linear_history` / `refUpdateRule.requiresLinearHistory`).
 *
 * When neither repo settings nor rulesets specify constraints, return all three so
 * the UI does not hide controls before settings load.
 */
export function allowedMergeMethods(detail: any): MergeMethod[] {
  const d = detail || {};
  const f = readRepoMergeMethodFlags(d);
  const repoKnown =
    f.allowMergeCommit != null ||
    f.allowSquashMerge != null ||
    f.allowRebaseMerge != null;
  let methods: MergeMethod[];
  if (!repoKnown) {
    methods = ['merge', 'squash', 'rebase'];
  } else {
    methods = [];
    if (f.allowMergeCommit === true) methods.push('merge');
    if (f.allowSquashMerge === true) methods.push('squash');
    if (f.allowRebaseMerge === true) methods.push('rebase');
  }
  const rulesSummary = summarizeBranchRules(
    d.baseBranchRules ?? d.base_branch_rules ?? d.branchRules ?? null,
    d.baseRefUpdateRule ?? d.base_ref_update_rule ?? null
  );
  if (rulesSummary.allowedMergeMethods !== null) {
    const allowedByRules = new Set<MergeMethod>(rulesSummary.allowedMergeMethods);
    methods = methods.filter((m) => allowedByRules.has(m));
  }
  return methods;
}

/** MERGE_METHODS rows allowed by the repository (order preserved). */
export function mergeMethodsForUi(
  detail: any
): Array<{ id: MergeMethod; label: string; description: string }> {
  const allowed = new Set(allowedMergeMethods(detail));
  const count = detailCommitCount(detail);
  return MERGE_METHODS.filter((m) => allowed.has(m.id)).map((m) => ({
    id: m.id,
    label: m.label,
    description: mergeMethodDescription(m.id, count),
  }));
}

export function normalizeMergeMethod(raw: unknown): MergeMethod {
  const v = String(raw || '')
    .trim()
    .toLowerCase();
  if (v === 'squash') return 'squash';
  if (v === 'rebase') return 'rebase';
  return 'merge';
}

/**
 * Prefer `preferred` when still allowed; otherwise first repo-allowed method.
 * Falls back to `'merge'` only when settings are unknown / empty.
 */
export function defaultMergeMethod(
  detail: any,
  preferred?: MergeMethod | null
): MergeMethod {
  const allowed = allowedMergeMethods(detail);
  if (preferred && allowed.includes(preferred)) return preferred;
  if (allowed.length > 0) return allowed[0];
  return 'merge';
}

/**
 * Coerce a requested method onto an allowed one, or null when none enabled.
 */
export function coerceMergeMethod(
  detail: any,
  requested?: unknown
): MergeMethod | null {
  const allowed = allowedMergeMethods(detail);
  if (allowed.length === 0) return null;
  const m = normalizeMergeMethod(requested);
  return allowed.includes(m) ? m : allowed[0];
}

/**
 * Label for the primary merge control.
 * @param opts.force when true, prefix with Force (admin / bypass path)
 * @param opts.bypass when true, GitHub-style "Bypass rules and …" wording
 */
export function mergeMethodButtonLabel(
  method: MergeMethod,
  opts: { force?: boolean; bypass?: boolean } = {}
): string {
  if (opts.bypass) {
    if (method === 'squash') return 'Bypass rules and squash and merge';
    if (method === 'rebase') return 'Bypass rules and rebase and merge';
    return 'Bypass rules and merge';
  }
  const force = Boolean(opts.force);
  if (method === 'squash') {
    return force ? 'Force squash and merge' : 'Squash and merge';
  }
  if (method === 'rebase') {
    return force ? 'Force rebase and merge' : 'Rebase and merge';
  }
  return force ? 'Force merge pull request' : 'Merge pull request';
}

/**
 * Live merge primary CTA from baseline status + UI bypass checkbox state.
 * Pure: UI holds `bypassRulesAccepted` (default false).
 */
export function resolveMergePrimaryAction(
  status: MergeBoxStatus | null | undefined,
  opts: { bypassRulesAccepted?: boolean } = {}
): {
  showBypassCheckbox: boolean;
  bypassCheckboxLabel: string;
  mergeEnabled: boolean;
  forceWording: boolean;
  bypassWording: boolean;
  ctaVariant: MergeCtaVariant;
  buttonLabel: (method: MergeMethod) => string;
} {
  const s = status || ({} as MergeBoxStatus);
  const showBypass = Boolean(s.offerBypassRules && s.showMerge);
  const accepted = Boolean(opts.bypassRulesAccepted);

  if (!showBypass) {
    const force = Boolean(s.forceMerge);
    return {
      showBypassCheckbox: false,
      bypassCheckboxLabel: BYPASS_RULES_CHECKBOX_LABEL,
      mergeEnabled: Boolean(s.canMerge && s.showMerge),
      forceWording: force,
      bypassWording: false,
      ctaVariant: s.ctaVariant || 'default',
      buttonLabel: (method) =>
        mergeMethodButtonLabel(method, { force }),
    };
  }

  // Blocked + can bypass: merge disabled until explicit opt-in
  return {
    showBypassCheckbox: true,
    bypassCheckboxLabel: BYPASS_RULES_CHECKBOX_LABEL,
    mergeEnabled: accepted,
    forceWording: accepted,
    bypassWording: accepted,
    ctaVariant: accepted ? 'danger' : 'default',
    buttonLabel: (method) =>
      mergeMethodButtonLabel(method, {
        bypass: accepted,
        force: accepted,
      }),
  };
}

/**
 * Whether detail snapshot says the viewer may force-merge / bypass rules.
 * Defaults false when permission is unknown (no false-green force CTA).
 */
export function viewerMayForceMerge(detail: any): boolean {
  const d = detail || {};
  if (d.viewerCanMergeAsAdmin === true) return true;
  if (d.canForceMerge === true) return true;
  if (d.viewerAdmin === true) return true;
  if (d.viewerPermission === 'admin') return true;
  if (String(d.viewerPermission || '').toLowerCase() === 'admin') return true;
  return false;
}

/**
 * Count real status/check-run rows. Prefer array lengths; fall back to totalCount.
 * GitHub combined status reports state:"pending" with total_count:0 when empty —
 * that must not count as "checks still running".
 */
export function checksItemCount(detail: any): number {
  const c = detail?.checks || {};
  const fromArrays =
    (Array.isArray(c.statuses) ? c.statuses.length : 0) +
    (Array.isArray(c.checkRuns)
      ? c.checkRuns.length
      : Array.isArray(c.check_runs)
        ? c.check_runs.length
        : 0);
  if (fromArrays > 0) return fromArrays;
  const t = Number(c.totalCount);
  return Number.isFinite(t) && t > 0 ? t : 0;
}

/**
 * Effective checks state for merge-box UX. Empty payload → unknown (not pending).
 */
export function effectiveChecksState(detail: any): string {
  if (checksItemCount(detail) === 0) return 'unknown';
  return String(detail?.checks?.state || 'unknown')
    .trim()
    .toLowerCase() || 'unknown';
}

function checksLineFrom(d: any): string | null {
  const count = checksItemCount(d);
  const checksState = effectiveChecksState(d);
  if (!count || !checksState || checksState === 'unknown') return null;
  return `Checks: ${checksState} (${count})`;
}

/**
 * When the repository or active branch rulesets have disabled every merge method,
 * hide the merge CTA. (Unknown settings without ruleset restrictions → keep status.)
 */
function applyRepoMergeMethodGate(
  status: MergeBoxStatus,
  detail: any
): MergeBoxStatus {
  if (!status.showMerge) return status;
  const f = readRepoMergeMethodFlags(detail);
  const repoKnown =
    f.allowMergeCommit != null ||
    f.allowSquashMerge != null ||
    f.allowRebaseMerge != null;
  const rulesSummary = summarizeBranchRules(
    detail?.baseBranchRules ?? detail?.base_branch_rules ?? detail?.branchRules ?? null,
    detail?.baseRefUpdateRule ?? detail?.base_ref_update_rule ?? null
  );
  const rulesKnown = rulesSummary.allowedMergeMethods !== null;
  if (!repoKnown && !rulesKnown) return status;
  if (allowedMergeMethods(detail).length > 0) return status;
  // Merge queue handles merging with its configured strategy even if direct methods
  // are empty, but direct-merge bypass cannot run without an allowed direct method.
  if (status.useMergeQueue) {
    return status.offerBypassRules
      ? { ...status, offerBypassRules: false }
      : status;
  }
  return {
    ...status,
    showMerge: false,
    canMerge: false,
    forceMerge: false,
    offerBypassRules: false,
    ctaVariant: 'default',
    tone: status.kind === 'clean' ? 'muted' : status.tone,
    headline:
      status.kind === 'clean' || status.kind === 'unstable'
        ? 'Merging is disabled for this repository'
        : status.headline,
    helper: rulesKnown
      ? 'Active repository rulesets disallow all enabled merge methods for this branch.'
      : 'All pull request merge methods are disabled in repository settings.',
  };
}



/**
 * Build merge-box presentation + primary CTA from a PR detail snapshot.
 */
export function buildMergeBoxStatus(detail: any): MergeBoxStatus {
  const d = detail || {};
  const checksState = effectiveChecksState(d);
  const checksLine = checksLineFrom(d);
  const mergeableState = effectiveMergeableState(d);
  const forceAllowed = viewerMayForceMerge(d);
  const showUpdateBranch = canUpdateBranch(d);

  // REST sometimes omits `merged` on partial/sketch payloads while still
  // carrying merged_at / closed+merged lifecycle — treat all as terminal merged.
  const isMerged =
    Boolean(d.merged) ||
    Boolean(d.mergedAt || d.merged_at) ||
    String(d.state || '')
      .trim()
      .toLowerCase() === 'merged';
  if (isMerged) {
    return {
      kind: 'merged',
      tone: 'merged',
      headline: 'Pull request successfully merged and closed',
      helper: 'This pull request has been merged.',
      checksLine: null,
      showMerge: false,
      canMerge: false,
      forceMerge: false,
      offerBypassRules: false,
      ctaVariant: 'default',
      showUpdateBranch: false,
      draftToggle: null,
      ...emptyConflictFields(),
    };
  }

  const isOpen = String(d.state || 'open').trim().toLowerCase() === 'open';
  if (!isOpen) {
    return {
      kind: 'closed',
      tone: 'closed',
      headline: 'Pull request is closed',
      helper: 'Reopen the pull request to merge or update the branch.',
      checksLine,
      showMerge: false,
      canMerge: false,
      forceMerge: false,
      offerBypassRules: false,
      ctaVariant: 'default',
      showUpdateBranch: false,
      draftToggle: null,
      ...emptyConflictFields(),
    };
  }

  const rulesEval = evaluatePrRulesets(d);
  const canRebaseUpdate =
    !rulesEval.headSummary.nonFastForwardBlocked &&
    d.canBeRebased !== false &&
    d.rebaseable !== false;
  const preferRebaseUpdate =
    rulesEval.summary.requiredLinearHistory && canRebaseUpdate;
  const useMergeQueue = rulesEval.mergeQueueRequired;
  const queueEntry: MergeQueueEntryInfo | null =
    d.mergeQueueEntry && typeof d.mergeQueueEntry === 'object'
      ? {
          id: d.mergeQueueEntry.id ?? null,
          state: d.mergeQueueEntry.state ?? null,
          position:
            d.mergeQueueEntry.position != null &&
            Number.isFinite(Number(d.mergeQueueEntry.position))
              ? Number(d.mergeQueueEntry.position)
              : null,
          estimatedTimeToMerge:
            d.mergeQueueEntry.estimatedTimeToMerge != null &&
            Number.isFinite(Number(d.mergeQueueEntry.estimatedTimeToMerge))
              ? Number(d.mergeQueueEntry.estimatedTimeToMerge)
              : null,
        }
      : null;

  const baseRuleFields = {
    canRebaseUpdate,
    preferRebaseUpdate,
    useMergeQueue,
    inMergeQueue: false,
    mergeQueueEntry: queueEntry,
    rules: rulesEval,
  };

  if (d.draft) {
    return {
      kind: 'draft',
      tone: 'draft',
      headline: 'This pull request is still a work in progress',
      helper:
        'Draft pull requests cannot be merged. Mark it ready for review when you are done.',
      checksLine,
      showMerge: false,
      canMerge: false,
      forceMerge: false,
      offerBypassRules: false,
      ctaVariant: 'default',
      showUpdateBranch,
      draftToggle: 'ready',
      ...baseRuleFields,
      ...emptyConflictFields(),
    };
  }

  // Conflicts (dirty / mergeable=false without policy "blocked") cannot be
  // force-merged via the API — only resolve conflicts. Force CTA is only for
  // policy-blocked / behind PRs when the viewer may bypass rules.
  const isDirty = isMergeConflictState(d);
  const mergeableFlag = normalizeMergeableFlag(d);
  const mssUpper = String(d.mergeStateStatus || d.merge_state_status || '')
    .trim()
    .toUpperCase();
  const isPolicyBlocked = mergeableState === 'blocked' || mssUpper === 'BLOCKED';
  const conflictFiles = normalizeConflictFiles(d);
  const resolveConflictsUrl = buildResolveConflictsUrl(d);

  if (isDirty) {
    const n = conflictFiles.length;
    const helper =
      n > 0
        ? `Use the web editor or the command line to resolve conflicts before continuing. ${n} file${n === 1 ? '' : 's'} with possible conflicts listed below.`
        : 'Use the web editor or the command line to resolve conflicts before continuing.';
    return {
      kind: 'conflicts',
      tone: 'danger',
      headline: 'This branch has conflicts that must be resolved',
      helper,
      checksLine,
      showMerge: false,
      canMerge: false,
      forceMerge: false,
      offerBypassRules: false,
      ctaVariant: 'danger',
      showUpdateBranch,
      draftToggle: 'draft',
      showResolveConflicts: true,
      conflictFiles,
      resolveConflictsUrl,
      ...baseRuleFields,
    };
  }

  // Currently queued in GitHub Merge Queue
  if (d.isInMergeQueue === true || queueEntry != null) {
    const pos = queueEntry?.position;
    return {
      kind: 'queued',
      tone: 'ok',
      headline:
        pos != null
          ? `Queued to merge (position #${pos})`
          : 'Queued in the merge queue',
      helper:
        'This pull request is in the merge queue and will merge automatically once checks pass.',
      checksLine,
      showMerge: false,
      canMerge: false,
      forceMerge: false,
      offerBypassRules: false,
      ctaVariant: 'default',
      showUpdateBranch: false,
      draftToggle: null,
      ...baseRuleFields,
      inMergeQueue: true,
      ...emptyConflictFields(),
    };
  }

  // Locked (read-only) base branch rule
  if (rulesEval.lockBranchBlocked) {
    const canBypass = forceAllowed;
    return applyRepoMergeMethodGate(
      {
        kind: 'blocked',
        tone: 'danger',
        headline: 'Merging is blocked',
        helper: canBypass
          ? 'The base branch is locked (read-only). Bypass rules below to merge anyway.'
          : 'The base branch is locked (read-only) by a repository ruleset.',
        checksLine,
        showMerge: true,
        canMerge: false,
        forceMerge: false,
        offerBypassRules: canBypass,
        ctaVariant: 'default',
        showUpdateBranch,
        draftToggle: 'draft',
        ...baseRuleFields,
        ...emptyConflictFields(),
      },
      d
    );
  }

  // Separate non-behind deterministic blocking ruleset violations from behind-only
  const nonBehindBlocking = rulesEval.items.some(
    (it) =>
      it.blocking &&
      it.id !== 'branch_up_to_date' &&
      (it.status === 'fail' || it.status === 'pending')
  );

  // "Require branches to be up to date before merging" (mergeableState === 'behind'
  // or strict_required_status_checks_policy with behindBy > 0) blocks merging until
  // updated — never treat as clean / ready!
  if (
    rulesEval.behindRequired &&
    !isPolicyBlocked &&
    mergeableFlag !== false &&
    !nonBehindBlocking
  ) {
    const canBypass = forceAllowed;
    return applyRepoMergeMethodGate(
      {
        kind: 'behind',
        tone: 'warn',
        headline: 'This branch is out-of-date with the base branch',
        helper: canBypass
          ? 'Merge the latest changes from the base branch into this branch before merging, or bypass rules below.'
          : 'Merge the latest changes from the base branch into this branch before merging.',
        checksLine,
        showMerge: true,
        canMerge: false,
        forceMerge: false,
        offerBypassRules: canBypass,
        ctaVariant: 'default',
        showUpdateBranch,
        draftToggle: 'draft',
        ...baseRuleFields,
        ...emptyConflictFields(),
      },
      d
    );
  }

  // GitHub: mergeable=true + unstable ≠ blocked. Hard block when GitHub reports
  // blocked, mergeable=false (without dirty), or deterministic blocking rulesets fail.
  if (isPolicyBlocked || mergeableFlag === false || rulesEval.hasBlockingViolation) {
    const canBypass = forceAllowed;
    return applyRepoMergeMethodGate(
      {
        kind: 'blocked',
        tone: 'danger',
        headline: 'Merging is blocked',
        helper: canBypass
          ? 'Repository rules prevent merging until requirements are met. Admins can bypass rules below.'
          : 'Fix failing checks, obtain required reviews, or update the branch, then try again.',
        checksLine,
        showMerge: true,
        // Merge stays disabled until the UI checkbox is checked
        canMerge: false,
        forceMerge: false,
        offerBypassRules: canBypass,
        ctaVariant: 'default',
        showUpdateBranch,
        draftToggle: 'draft',
        ...baseRuleFields,
        ...emptyConflictFields(),
      },
      d
    );
  }

  // Still computing mergeability — do not show green success CTA
  if (
    mergeableFlag == null &&
    mergeableState !== 'clean' &&
    mergeableState !== 'unstable' &&
    mergeableState !== 'has_hooks'
  ) {
    return applyRepoMergeMethodGate(
      {
        kind: 'unknown',
        tone: 'muted',
        headline: 'Checking if this branch can be merged…',
        helper: 'Mergeability is still being calculated. Try again in a moment.',
        checksLine,
        showMerge: true,
        canMerge: false,
        forceMerge: false,
        offerBypassRules: false,
        ctaVariant: 'default',
        showUpdateBranch,
        draftToggle: 'draft',
        ...baseRuleFields,
        ...emptyConflictFields(),
      },
      d
    );
  }

  // Unstable: REST "unstable" / GraphQL UNSTABLE — PR is mergeable; optional
  // checks may fail. GitHub still shows green "no conflicts" + enabled Merge.
  // Callabo #2571: mergeable=true, mergeable_state=unstable, failed claude-review.
  const hasRealChecks = checksItemCount(d) > 0;
  const checksUnsettled =
    hasRealChecks &&
    (checksState === 'failure' ||
      checksState === 'pending' ||
      checksState === 'error');
  // Past the blocked branch above: mergeableFlag is not false (true | null-handled).
  // Do not re-compare mergeableFlag to false — TS narrows it away.
  const unstable =
    mergeableState === 'unstable' ||
    (checksUnsettled && mergeableState !== 'blocked');
  if (unstable && mergeableState !== 'blocked') {
    return applyRepoMergeMethodGate(
      {
        kind: 'unstable',
        tone: 'ok',
        headline: 'This branch has no conflicts with the base branch',
        // Same primary helper as clean — check failures live in MergeBoxChecks
        helper: useMergeQueue
          ? 'This pull request can be added to the merge queue.'
          : 'Merging can be performed automatically.',
        checksLine,
        showMerge: true,
        canMerge: true,
        forceMerge: false,
        offerBypassRules: false,
        ctaVariant: 'ok',
        showUpdateBranch,
        draftToggle: 'draft',
        ...baseRuleFields,
        ...emptyConflictFields(),
      },
      d
    );
  }

  // Clean / ready
  return applyRepoMergeMethodGate(
    {
      kind: 'clean',
      tone: 'ok',
      headline: 'This branch has no conflicts with the base branch',
      helper: useMergeQueue
        ? 'This pull request can be added to the merge queue.'
        : 'Merging can be performed automatically.',
      checksLine,
      showMerge: true,
      canMerge: true,
      forceMerge: false,
      offerBypassRules: false,
      ctaVariant: 'ok',
      showUpdateBranch,
      draftToggle: 'draft',
      ...baseRuleFields,
      ...emptyConflictFields(),
    },
    d
  );
}
