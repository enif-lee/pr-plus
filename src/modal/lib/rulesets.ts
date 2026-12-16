/**
 * GitHub Repository Rulesets (+ legacy RefUpdateRule) normalization and evaluation.
 *
 * Pure domain module (no chrome.* / DOM / React) — mirrors GitHub's official
 * branch ruleset specification (REST GET /repos/{o}/{r}/rules/branches/{branch}
 * and GraphQL Ref.rules / Ref.refUpdateRule).
 */
import { classifyCheckOutcome, normalizeChecks } from './checks';

export type RulesetMergeMethod = 'merge' | 'squash' | 'rebase';

export interface RequiredStatusCheckRule {
  context: string;
  integrationId: number | null;
}

export interface PatternRule {
  name: string;
  operator: 'starts_with' | 'ends_with' | 'contains' | 'regex';
  pattern: string;
  negate: boolean;
}

export interface WorkflowRule {
  path: string;
  repositoryId: number | null;
  ref: string | null;
}

export interface CodeScanningToolRule {
  tool: string;
  alertsThreshold: string;
  securityAlertsThreshold: string;
}

export interface FilePathRestrictionRule {
  restrictedFilePaths: string[];
  ignoredFilePaths: string[];
}

export interface MergeQueueRuleSummary {
  enabled: boolean;
  mergeMethod: RulesetMergeMethod | null;
  groupingStrategy: string | null;
  maxEntriesToBuild: number | null;
  maxEntriesToMerge: number | null;
  minEntriesToMerge: number | null;
  minEntriesToMergeWaitMinutes: number | null;
  checkResponseTimeoutMinutes: number | null;
}

export interface NormalizedBranchRule {
  type: string;
  rulesetId: number | null;
  rulesetSourceType: string | null;
  rulesetSource: string | null;
  parameters: Record<string, any>;
}

export interface BranchRulesSummary {
  /** Number of raw rules aggregated (0 when no rulesets or refUpdateRule). */
  ruleCount: number;
  /** True if any active rule or refUpdateRule is present. */
  hasRules: boolean;
  // Pull request rules
  pullRequestRequired: boolean;
  requiredApprovingReviewCount: number;
  dismissStaleReviewsOnPush: boolean;
  requireCodeOwnerReview: boolean;
  requireLastPushApproval: boolean;
  requireExtraApprovalForUnattributedChanges: boolean;
  requiredReviewThreadResolution: boolean;
  requiredReviewerCount: number;
  /**
   * Effective intersection of allowed_merge_methods from pull_request rules and
   * required_linear_history. `null` means rulesets place no restriction on merge methods.
   */
  allowedMergeMethods: RulesetMergeMethod[] | null;
  // Linear history & signatures
  requiredLinearHistory: boolean;
  requiredSignatures: boolean;
  // Required status checks + strict up-to-date policy
  strictRequiredStatusChecksPolicy: boolean;
  requiredStatusChecks: RequiredStatusCheckRule[];
  doNotEnforceStatusChecksOnCreate: boolean;
  // Merge queue
  mergeQueue: MergeQueueRuleSummary | null;
  // Deployments & workflows
  requiredDeploymentEnvironments: string[];
  requiredWorkflows: WorkflowRule[];
  // Security, scanning, quality & AI
  codeScanningTools: CodeScanningToolRule[];
  codeQualitySeverity: string | null;
  codeCoverage: { minimumCoverage: number | null; maxCoverageDrop: number | null } | null;
  copilotCodeReview: { reviewOnPush: boolean; reviewDraftPullRequests: boolean } | null;
  licenseComplianceScanning: boolean;
  secretScanning: boolean;
  // Commit & branch metadata patterns
  commitMessagePatterns: PatternRule[];
  commitAuthorEmailPatterns: PatternRule[];
  committerEmailPatterns: PatternRule[];
  branchNamePatterns: PatternRule[];
  // File & path restrictions
  filePathRestrictions: FilePathRestrictionRule[];
  maxFilePathLength: number | null;
  fileExtensionRestrictions: string[];
  maxFileSizeMb: number | null;
  workflowUpdatesBlocked: boolean;
  // Ref access control
  lockBranch: boolean;
  creationRestricted: boolean;
  updateRestricted: boolean;
  deletionRestricted: boolean;
  nonFastForwardBlocked: boolean;
}

export interface HeadBranchRulesSummary {
  ruleCount: number;
  deletionRestricted: boolean;
  updateRestricted: boolean;
  lockBranch: boolean;
  nonFastForwardBlocked: boolean;
  branchNamePatterns: PatternRule[];
}

export type RuleEvaluationStatus = 'pass' | 'fail' | 'pending' | 'info';

export interface RuleEvaluationItem {
  id: string;
  ruleType: string;
  status: RuleEvaluationStatus;
  blocking: boolean;
  /** i18n message key for MergeBox display */
  messageKey: string;
  /** Substitutions for messageKey */
  params?: Record<string, string | number>;
  /** English fallback text for pure tests / non-i18n callers */
  text: string;
}

export interface PrRulesetEvaluation {
  summary: BranchRulesSummary;
  headSummary: HeadBranchRulesSummary;
  items: RuleEvaluationItem[];
  /** True when at least one deterministic blocking rule fails. */
  hasBlockingViolation: boolean;
  /** True when head branch is behind base AND strict up-to-date policy applies. */
  behindRequired: boolean;
  /** True when base branch is read-only (lock_branch). */
  lockBranchBlocked: boolean;
  /** True when base branch requires a merge queue. */
  mergeQueueRequired: boolean;
  /** Required status checks breakdown. */
  missingRequiredChecks: string[];
  failingRequiredChecks: string[];
  pendingRequiredChecks: string[];
  /** Unresolved review threads count (null when threads not loaded). */
  unresolvedThreadCount: number | null;
  /** Unsigned commits count (null when commits lack verification data). */
  unsignedCommitCount: number | null;
}

function normRuleType(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

function normMergeMethod(raw: unknown): RulesetMergeMethod | null {
  const s = String(raw || '')
    .trim()
    .toLowerCase();
  if (s === 'merge' || s === 'squash' || s === 'rebase') return s;
  return null;
}

function normOperator(raw: unknown): PatternRule['operator'] {
  const s = String(raw || '')
    .trim()
    .toLowerCase();
  if (s === 'starts_with' || s === 'ends_with' || s === 'contains' || s === 'regex') {
    return s;
  }
  return 'contains';
}

function readParam(params: Record<string, any> | null | undefined, snake: string, camel: string): any {
  if (!params || typeof params !== 'object') return undefined;
  if (params[snake] !== undefined) return params[snake];
  return params[camel];
}

function extractPatternRule(params: Record<string, any> | null | undefined): PatternRule | null {
  const pattern = String(readParam(params, 'pattern', 'pattern') || '');
  if (!pattern) return null;
  return {
    name: String(readParam(params, 'name', 'name') || '').trim(),
    operator: normOperator(readParam(params, 'operator', 'operator')),
    pattern,
    negate: Boolean(readParam(params, 'negate', 'negate')),
  };
}

/**
 * Normalize REST or GraphQL branch rules into canonical snake_case rule records.
 */
export function normalizeBranchRules(rawRules: unknown): NormalizedBranchRule[] {
  const list = Array.isArray(rawRules)
    ? rawRules
    : Array.isArray((rawRules as any)?.nodes)
      ? (rawRules as any).nodes
      : [];
  const out: NormalizedBranchRule[] = [];
  for (const r of list) {
    if (!r || typeof r !== 'object') continue;
    const type = normRuleType((r as any).type);
    if (!type || type === 'unknown') continue;
    const params =
      (r as any).parameters && typeof (r as any).parameters === 'object'
        ? (r as any).parameters
        : {};
    const rulesetIdRaw = (r as any).ruleset_id ?? (r as any).rulesetId ?? (r as any).repositoryRuleset?.databaseId;
    const rulesetId =
      rulesetIdRaw != null && Number.isFinite(Number(rulesetIdRaw))
        ? Number(rulesetIdRaw)
        : null;
    out.push({
      type,
      rulesetId,
      rulesetSourceType:
        (r as any).ruleset_source_type || (r as any).rulesetSourceType || null,
      rulesetSource: (r as any).ruleset_source || (r as any).rulesetSource || null,
      parameters: params,
    });
  }
  return out;
}

function emptyBranchRulesSummary(): BranchRulesSummary {
  return {
    ruleCount: 0,
    hasRules: false,
    pullRequestRequired: false,
    requiredApprovingReviewCount: 0,
    dismissStaleReviewsOnPush: false,
    requireCodeOwnerReview: false,
    requireLastPushApproval: false,
    requireExtraApprovalForUnattributedChanges: false,
    requiredReviewThreadResolution: false,
    requiredReviewerCount: 0,
    allowedMergeMethods: null,
    requiredLinearHistory: false,
    requiredSignatures: false,
    strictRequiredStatusChecksPolicy: false,
    requiredStatusChecks: [],
    doNotEnforceStatusChecksOnCreate: false,
    mergeQueue: null,
    requiredDeploymentEnvironments: [],
    requiredWorkflows: [],
    codeScanningTools: [],
    codeQualitySeverity: null,
    codeCoverage: null,
    copilotCodeReview: null,
    licenseComplianceScanning: false,
    secretScanning: false,
    commitMessagePatterns: [],
    commitAuthorEmailPatterns: [],
    committerEmailPatterns: [],
    branchNamePatterns: [],
    filePathRestrictions: [],
    maxFilePathLength: null,
    fileExtensionRestrictions: [],
    maxFileSizeMb: null,
    workflowUpdatesBlocked: false,
    lockBranch: false,
    creationRestricted: false,
    updateRestricted: false,
    deletionRestricted: false,
    nonFastForwardBlocked: false,
  };
}

function intersectMergeMethods(
  current: RulesetMergeMethod[] | null,
  next: RulesetMergeMethod[]
): RulesetMergeMethod[] {
  const uniqueNext: RulesetMergeMethod[] = [];
  for (const m of next) {
    if (!uniqueNext.includes(m)) uniqueNext.push(m);
  }
  if (current === null) return uniqueNext;
  return current.filter((m) => uniqueNext.includes(m));
}

const ALL_METHODS: RulesetMergeMethod[] = ['merge', 'squash', 'rebase'];

/**
 * Aggregate all active base-branch rulesets (+ optional legacy refUpdateRule).
 * Follows GitHub's ruleset stacking semantics: the most restrictive combination wins.
 */
export function summarizeBranchRules(
  rawRules: unknown,
  refUpdateRule?: Record<string, any> | null
): BranchRulesSummary {
  const s = emptyBranchRulesSummary();
  const rules = normalizeBranchRules(rawRules);
  s.ruleCount = rules.length;

  const statusCheckKeys = new Set<string>();
  const deployEnvSet = new Set<string>();
  const workflowKeys = new Set<string>();
  const codeScanKeys = new Set<string>();
  const extSet = new Set<string>();

  const addStatusCheck = (context: string, integrationId: number | null) => {
    const ctx = String(context || '').trim();
    if (!ctx) return;
    const key = `${ctx.toLowerCase()}::${integrationId ?? ''}`;
    if (statusCheckKeys.has(key)) return;
    statusCheckKeys.add(key);
    s.requiredStatusChecks.push({ context: ctx, integrationId });
  };

  for (const rule of rules) {
    const p = rule.parameters || {};
    switch (rule.type) {
      case 'pull_request': {
        s.pullRequestRequired = true;
        const count = Number(
          readParam(p, 'required_approving_review_count', 'requiredApprovingReviewCount')
        );
        if (Number.isFinite(count) && count > s.requiredApprovingReviewCount) {
          s.requiredApprovingReviewCount = Math.floor(count);
        }
        if (readParam(p, 'dismiss_stale_reviews_on_push', 'dismissStaleReviewsOnPush')) {
          s.dismissStaleReviewsOnPush = true;
        }
        if (readParam(p, 'require_code_owner_review', 'requireCodeOwnerReview')) {
          s.requireCodeOwnerReview = true;
        }
        if (readParam(p, 'require_last_push_approval', 'requireLastPushApproval')) {
          s.requireLastPushApproval = true;
        }
        if (
          readParam(
            p,
            'require_extra_approval_for_unattributed_changes',
            'requireExtraApprovalForUnattributedChanges'
          )
        ) {
          s.requireExtraApprovalForUnattributedChanges = true;
        }
        if (
          readParam(
            p,
            'required_review_thread_resolution',
            'requiredReviewThreadResolution'
          )
        ) {
          s.requiredReviewThreadResolution = true;
        }
        const reqReviewers = readParam(p, 'required_reviewers', 'requiredReviewers');
        if (Array.isArray(reqReviewers) && reqReviewers.length > 0) {
          s.requiredReviewerCount += reqReviewers.length;
        }
        const allowedRaw = readParam(p, 'allowed_merge_methods', 'allowedMergeMethods');
        if (Array.isArray(allowedRaw) && allowedRaw.length > 0) {
          const parsed = allowedRaw
            .map(normMergeMethod)
            .filter((m): m is RulesetMergeMethod => m !== null);
          if (parsed.length > 0) {
            s.allowedMergeMethods = intersectMergeMethods(s.allowedMergeMethods, parsed);
          }
        }
        break;
      }

      case 'required_review_thread_resolution': {
        s.requiredReviewThreadResolution = true;
        break;
      }

      case 'required_status_checks': {
        if (
          readParam(
            p,
            'strict_required_status_checks_policy',
            'strictRequiredStatusChecksPolicy'
          )
        ) {
          s.strictRequiredStatusChecksPolicy = true;
        }
        if (readParam(p, 'do_not_enforce_on_create', 'doNotEnforceOnCreate')) {
          s.doNotEnforceStatusChecksOnCreate = true;
        }
        const checksRaw = readParam(p, 'required_status_checks', 'requiredStatusChecks');
        if (Array.isArray(checksRaw)) {
          for (const c of checksRaw) {
            if (!c || typeof c !== 'object') continue;
            const ctx = String(c.context || '').trim();
            const intRaw = c.integration_id ?? c.integrationId;
            const integrationId =
              intRaw != null && Number.isFinite(Number(intRaw)) ? Number(intRaw) : null;
            addStatusCheck(ctx, integrationId);
          }
        }
        break;
      }

      case 'required_linear_history': {
        s.requiredLinearHistory = true;
        break;
      }

      case 'required_signatures': {
        s.requiredSignatures = true;
        break;
      }

      case 'merge_queue': {
        const mm = normMergeMethod(readParam(p, 'merge_method', 'mergeMethod'));
        const numOrNull = (snake: string, camel: string) => {
          const v = readParam(p, snake, camel);
          return v != null && Number.isFinite(Number(v)) ? Number(v) : null;
        };
        const gs = readParam(p, 'grouping_strategy', 'groupingStrategy');
        s.mergeQueue = {
          enabled: true,
          mergeMethod: mm ?? s.mergeQueue?.mergeMethod ?? null,
          groupingStrategy: gs ? String(gs) : s.mergeQueue?.groupingStrategy ?? null,
          maxEntriesToBuild:
            numOrNull('max_entries_to_build', 'maxEntriesToBuild') ??
            s.mergeQueue?.maxEntriesToBuild ??
            null,
          maxEntriesToMerge:
            numOrNull('max_entries_to_merge', 'maxEntriesToMerge') ??
            s.mergeQueue?.maxEntriesToMerge ??
            null,
          minEntriesToMerge:
            numOrNull('min_entries_to_merge', 'minEntriesToMerge') ??
            s.mergeQueue?.minEntriesToMerge ??
            null,
          minEntriesToMergeWaitMinutes:
            numOrNull(
              'min_entries_to_merge_wait_minutes',
              'minEntriesToMergeWaitMinutes'
            ) ??
            s.mergeQueue?.minEntriesToMergeWaitMinutes ??
            null,
          checkResponseTimeoutMinutes:
            numOrNull(
              'check_response_timeout_minutes',
              'checkResponseTimeoutMinutes'
            ) ??
            s.mergeQueue?.checkResponseTimeoutMinutes ??
            null,
        };
        break;
      }

      case 'required_deployments': {
        const envs = readParam(
          p,
          'required_deployment_environments',
          'requiredDeploymentEnvironments'
        );
        if (Array.isArray(envs)) {
          for (const e of envs) {
            const name = String(e || '').trim();
            if (name && !deployEnvSet.has(name.toLowerCase())) {
              deployEnvSet.add(name.toLowerCase());
              s.requiredDeploymentEnvironments.push(name);
            }
          }
        }
        break;
      }

      case 'workflows':
      case 'required_workflow_status_checks': {
        const wfs = readParam(p, 'workflows', 'workflows');
        if (Array.isArray(wfs)) {
          for (const w of wfs) {
            if (!w || typeof w !== 'object') continue;
            const wfPath = String(w.path || '').trim();
            if (!wfPath) continue;
            const repoIdRaw = w.repository_id ?? w.repositoryId;
            const repositoryId =
              repoIdRaw != null && Number.isFinite(Number(repoIdRaw))
                ? Number(repoIdRaw)
                : null;
            const ref = w.ref ? String(w.ref).trim() : null;
            const key = `${repositoryId ?? ''}::${wfPath.toLowerCase()}::${ref ?? ''}`;
            if (workflowKeys.has(key)) continue;
            workflowKeys.add(key);
            s.requiredWorkflows.push({ path: wfPath, repositoryId, ref });
          }
        }
        break;
      }

      case 'code_scanning': {
        const tools = readParam(p, 'code_scanning_tools', 'codeScanningTools');
        if (Array.isArray(tools)) {
          for (const t of tools) {
            if (!t || typeof t !== 'object') continue;
            const tool = String(t.tool || '').trim();
            if (!tool) continue;
            const alertsThreshold = String(
              t.alerts_threshold ?? t.alertsThreshold ?? 'errors'
            ).trim();
            const securityAlertsThreshold = String(
              t.security_alerts_threshold ?? t.securityAlertsThreshold ?? 'high_or_higher'
            ).trim();
            const key = `${tool.toLowerCase()}::${alertsThreshold}::${securityAlertsThreshold}`;
            if (codeScanKeys.has(key)) continue;
            codeScanKeys.add(key);
            s.codeScanningTools.push({
              tool,
              alertsThreshold,
              securityAlertsThreshold,
            });
          }
        }
        break;
      }

      case 'code_quality': {
        const sev = String(readParam(p, 'severity', 'severity') || '')
          .trim()
          .toLowerCase();
        if (sev) {
          const rank: Record<string, number> = {
            errors: 1,
            warnings: 2,
            notes: 3,
            all: 4,
          };
          const prevSev = (s.codeQualitySeverity || '').toLowerCase();
          if (!prevSev || (rank[sev] ?? 0) >= (rank[prevSev] ?? 0)) {
            s.codeQualitySeverity = sev;
          }
        }
        break;
      }

      case 'code_coverage': {
        const minRaw = readParam(p, 'minimum_coverage', 'minimumCoverage');
        const dropRaw = readParam(p, 'max_coverage_drop', 'maxCoverageDrop');
        const minCov =
          minRaw != null && Number.isFinite(Number(minRaw)) ? Number(minRaw) : null;
        const maxDrop =
          dropRaw != null && Number.isFinite(Number(dropRaw)) ? Number(dropRaw) : null;
        const prev = s.codeCoverage;
        s.codeCoverage = {
          minimumCoverage:
            minCov != null && prev?.minimumCoverage != null
              ? Math.max(minCov, prev.minimumCoverage)
              : minCov ?? prev?.minimumCoverage ?? null,
          maxCoverageDrop:
            maxDrop != null && prev?.maxCoverageDrop != null
              ? Math.min(maxDrop, prev.maxCoverageDrop)
              : maxDrop ?? prev?.maxCoverageDrop ?? null,
        };
        break;
      }

      case 'copilot_code_review': {
        s.copilotCodeReview = {
          reviewOnPush:
            Boolean(readParam(p, 'review_on_push', 'reviewOnPush')) ||
            Boolean(s.copilotCodeReview?.reviewOnPush),
          reviewDraftPullRequests:
            Boolean(
              readParam(p, 'review_draft_pull_requests', 'reviewDraftPullRequests')
            ) || Boolean(s.copilotCodeReview?.reviewDraftPullRequests),
        };
        break;
      }

      case 'license_compliance_scanning': {
        s.licenseComplianceScanning = true;
        break;
      }

      case 'secret_scanning': {
        s.secretScanning = true;
        break;
      }

      case 'commit_message_pattern': {
        const pr = extractPatternRule(p);
        if (pr) s.commitMessagePatterns.push(pr);
        break;
      }

      case 'commit_author_email_pattern': {
        const pr = extractPatternRule(p);
        if (pr) s.commitAuthorEmailPatterns.push(pr);
        break;
      }

      case 'committer_email_pattern': {
        const pr = extractPatternRule(p);
        if (pr) s.committerEmailPatterns.push(pr);
        break;
      }

      case 'branch_name_pattern': {
        const pr = extractPatternRule(p);
        if (pr) s.branchNamePatterns.push(pr);
        break;
      }

      case 'file_path_restriction': {
        const restricted = readParam(p, 'restricted_file_paths', 'restrictedFilePaths');
        const ignored = readParam(p, 'ignored_file_paths', 'ignoredFilePaths');
        const rList = Array.isArray(restricted)
          ? restricted.map((x) => String(x || '').trim()).filter(Boolean)
          : [];
        const iList = Array.isArray(ignored)
          ? ignored.map((x) => String(x || '').trim()).filter(Boolean)
          : [];
        if (rList.length > 0) {
          s.filePathRestrictions.push({
            restrictedFilePaths: rList,
            ignoredFilePaths: iList,
          });
        }
        break;
      }

      case 'max_file_path_length': {
        const len = Number(readParam(p, 'max_file_path_length', 'maxFilePathLength'));
        if (Number.isFinite(len) && len > 0) {
          s.maxFilePathLength =
            s.maxFilePathLength == null ? Math.floor(len) : Math.min(s.maxFilePathLength, Math.floor(len));
        }
        break;
      }

      case 'file_extension_restriction': {
        const exts = readParam(
          p,
          'restricted_file_extensions',
          'restrictedFileExtensions'
        );
        if (Array.isArray(exts)) {
          for (const e of exts) {
            const raw = String(e || '').trim().toLowerCase();
            if (!raw) continue;
            const norm = raw.startsWith('.') ? raw : `.${raw}`;
            if (!extSet.has(norm)) {
              extSet.add(norm);
              s.fileExtensionRestrictions.push(norm);
            }
          }
        }
        break;
      }

      case 'max_file_size': {
        const mb = Number(readParam(p, 'max_file_size', 'maxFileSize'));
        if (Number.isFinite(mb) && mb > 0) {
          s.maxFileSizeMb =
            s.maxFileSizeMb == null ? mb : Math.min(s.maxFileSizeMb, mb);
        }
        break;
      }

      case 'workflow_updates': {
        s.workflowUpdatesBlocked = true;
        break;
      }

      case 'lock_branch': {
        s.lockBranch = true;
        break;
      }

      case 'creation': {
        s.creationRestricted = true;
        break;
      }

      case 'update': {
        s.updateRestricted = true;
        break;
      }

      case 'deletion': {
        s.deletionRestricted = true;
        break;
      }

      case 'non_fast_forward': {
        s.nonFastForwardBlocked = true;
        break;
      }

      default:
        break;
    }
  }

  // Merge legacy branch protection RefUpdateRule (non-admin readable via GraphQL)
  let hasRefUpdate = false;
  if (refUpdateRule && typeof refUpdateRule === 'object') {
    hasRefUpdate = true;
    const reqCount = Number(
      refUpdateRule.requiredApprovingReviewCount ??
        refUpdateRule.required_approving_review_count
    );
    if (Number.isFinite(reqCount) && reqCount > s.requiredApprovingReviewCount) {
      s.requiredApprovingReviewCount = Math.floor(reqCount);
    }
    if (refUpdateRule.requiresCodeOwnerReviews || refUpdateRule.requires_code_owner_reviews) {
      s.requireCodeOwnerReview = true;
    }
    if (
      refUpdateRule.requiresConversationResolution ||
      refUpdateRule.requires_conversation_resolution
    ) {
      s.requiredReviewThreadResolution = true;
    }
    if (refUpdateRule.requiresLinearHistory || refUpdateRule.requires_linear_history) {
      s.requiredLinearHistory = true;
    }
    if (refUpdateRule.requiresSignatures || refUpdateRule.requires_signatures) {
      s.requiredSignatures = true;
    }
    if (refUpdateRule.allowsDeletions === false) {
      s.deletionRestricted = true;
    }
    if (refUpdateRule.allowsForcePushes === false) {
      s.nonFastForwardBlocked = true;
    }
    const contexts =
      refUpdateRule.requiredStatusCheckContexts ??
      refUpdateRule.required_status_check_contexts;
    if (Array.isArray(contexts)) {
      for (const ctx of contexts) {
        addStatusCheck(String(ctx || ''), null);
      }
    }
  }

  // `required_linear_history` disallows merge commits ('merge').
  if (s.requiredLinearHistory) {
    const baseAllowed = s.allowedMergeMethods ?? ALL_METHODS;
    s.allowedMergeMethods = baseAllowed.filter((m) => m !== 'merge');
  }

  s.hasRules = s.ruleCount > 0 || hasRefUpdate;
  return s;
}

/**
 * Summarize rules targeting the PR head branch (governs delete-branch and update-branch).
 */
export function summarizeHeadBranchRules(rawRules: unknown): HeadBranchRulesSummary {
  const rules = normalizeBranchRules(rawRules);
  const out: HeadBranchRulesSummary = {
    ruleCount: rules.length,
    deletionRestricted: false,
    updateRestricted: false,
    lockBranch: false,
    nonFastForwardBlocked: false,
    branchNamePatterns: [],
  };
  for (const r of rules) {
    switch (r.type) {
      case 'deletion':
        out.deletionRestricted = true;
        break;
      case 'update': {
        const allowsFetchAndMerge = Boolean(
          readParam(
            r.parameters,
            'update_allows_fetch_and_merge',
            'updateAllowsFetchAndMerge'
          )
        );
        if (!allowsFetchAndMerge) {
          out.updateRestricted = true;
        }
        break;
      }
      case 'lock_branch':
        out.lockBranch = true;
        break;
      case 'non_fast_forward':
        out.nonFastForwardBlocked = true;
        break;
      case 'branch_name_pattern': {
        const pr = extractPatternRule(r.parameters);
        if (pr) out.branchNamePatterns.push(pr);
        break;
      }
      default:
        break;
    }
  }
  return out;
}

/**
 * Evaluate a GitHub metadata pattern rule (`starts_with` | `ends_with` | `contains` | `regex`, + `negate`).
 * Returns `true` when the value SATISFIES the rule.
 */
export function matchPatternRule(value: string, rule: PatternRule): boolean {
  const s = String(value || '');
  const p = String(rule.pattern || '');
  if (!p) return true;
  let matched = false;
  switch (rule.operator) {
    case 'starts_with':
      matched = s.startsWith(p);
      break;
    case 'ends_with':
      matched = s.endsWith(p);
      break;
    case 'contains':
      matched = s.includes(p);
      break;
    case 'regex': {
      try {
        matched = new RegExp(p).test(s);
      } catch {
        // Invalid regex pattern (e.g. RE2-only syntax) — do not falsely fail.
        return true;
      }
      break;
    }
  }
  return rule.negate ? !matched : matched;
}

/**
 * Match a repository-relative file path against a GitHub file_path_restriction pattern.
 * Supports leading `/` stripping, fnmatch-style `*` / `**` / `?`, and directory prefixes.
 */
export function matchFilePathPattern(filePath: string, rawPattern: string): boolean {
  const fp = String(filePath || '')
    .trim()
    .replace(/^\/+/, '');
  const pat = String(rawPattern || '')
    .trim()
    .replace(/^\/+/, '');
  if (!fp || !pat) return false;
  // Exact match or directory prefix (e.g. "infra/" or "infra")
  if (fp === pat) return true;
  if (pat.endsWith('/') && fp.startsWith(pat)) return true;
  if (!/[*?[\]]/.test(pat) && fp.startsWith(`${pat}/`)) return true;
  // Glob conversion — use null-byte placeholders so `*` doesn't clobber `**`
  try {
    const escaped = pat
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*\//g, '\u0000')
      .replace(/\*\*/g, '\u0001')
      .replace(/\*/g, '[^/]*')
      .replace(/\?/g, '[^/]')
      .replace(/\u0000/g, '(?:.*/)?')
      .replace(/\u0001/g, '.*');
    return new RegExp(`^${escaped}$`).test(fp);
  } catch {
    return false;
  }
}

function readDetailBaseRules(detail: any): BranchRulesSummary {
  const d = detail || {};
  return summarizeBranchRules(
    d.baseBranchRules ?? d.base_branch_rules ?? d.branchRules ?? null,
    d.baseRefUpdateRule ?? d.base_ref_update_rule ?? null
  );
}

function readDetailHeadRules(detail: any): HeadBranchRulesSummary {
  const d = detail || {};
  return summarizeHeadBranchRules(d.headBranchRules ?? d.head_branch_rules ?? null);
}

/**
 * Check if a status context or check run matches a required status check rule.
 * When `req.integrationId` is pinned to a GitHub App, only check runs with a
 * matching `appId` satisfy the rule (commit statuses lack integrationId).
 */
function matchesRequiredCheck(
  req: RequiredStatusCheckRule,
  nameOrContext: string,
  appId?: number | null
): boolean {
  const want = req.context.trim().toLowerCase();
  const actual = String(nameOrContext || '').trim().toLowerCase();
  if (!want || !actual) return false;
  if (actual !== want) return false;
  if (req.integrationId != null) {
    if (appId == null) return false;
    return Number(appId) === req.integrationId;
  }
  return true;
}

/**
 * Annotate a PR's checks payload with `required: true` from active branch rulesets
 * and synthesize `Expected — Waiting for status to be reported` rows for missing
 * required status checks (matching GitHub's MergeBox).
 * Skips synthesis while the checks slice is still unsettled (`_sideSettled.checks === false`).
 */
export function annotateChecksWithRequired(checks: any, detail: any): any {
  const summary = readDetailBaseRules(detail);
  const reqList = summary.requiredStatusChecks;
  if (!reqList.length) return checks;
  if (detail?._sideSettled?.checks === false) return checks;

  const norm = normalizeChecks(checks);
  const matchedReqIdx = new Set<number>();

  // Scan checkRuns first so app-pinned integrationId rules resolve accurately
  const checkRuns = (norm.checkRuns || []).map((r: any) => {
    let required = Boolean(r?.required);
    const name = String(r?.name || '');
    const appIdRaw = r?.appId ?? r?.app_id ?? r?.app?.id;
    const appId =
      appIdRaw != null && Number.isFinite(Number(appIdRaw)) ? Number(appIdRaw) : null;
    reqList.forEach((req, idx) => {
      if (matchesRequiredCheck(req, name, appId)) {
        required = true;
        matchedReqIdx.add(idx);
      }
    });
    return required === Boolean(r?.required) ? r : { ...r, required };
  });

  const statuses = (norm.statuses || []).map((s: any) => {
    let required = Boolean(s?.required);
    const ctx = String(s?.context || '');
    reqList.forEach((req, idx) => {
      if (matchesRequiredCheck(req, ctx, null)) {
        required = true;
        matchedReqIdx.add(idx);
      }
    });
    return required === Boolean(s?.required) ? s : { ...s, required };
  });

  // Add synthetic pending rows for required checks that have not reported yet
  const syntheticStatuses: any[] = [];
  reqList.forEach((req, idx) => {
    if (matchedReqIdx.has(idx)) return;
    syntheticStatuses.push({
      context: req.context,
      state: 'pending',
      description: 'Expected — Waiting for status to be reported',
      targetUrl: '',
      createdAt: '',
      updatedAt: '',
      required: true,
      syntheticExpected: true,
    });
  });

  const allStatuses = [...statuses, ...syntheticStatuses];
  const totalCount = allStatuses.length + checkRuns.length;
  let state = norm.state || 'unknown';
  if (syntheticStatuses.length > 0 && (state === 'unknown' || state === 'success')) {
    state = 'pending';
  }
  return {
    ...norm,
    state,
    totalCount,
    statuses: allStatuses,
    checkRuns,
  };
}

function summarizeReviewStates(detail: any): {
  approved: number;
  changesRequested: number;
} {
  const reviews = Array.isArray(detail?.reviews) ? detail.reviews : [];
  const latestByUser = new Map<string, string>();
  for (const r of reviews) {
    if (!r || typeof r !== 'object') continue;
    const state = String(r.state || '').trim().toUpperCase();
    if (state !== 'APPROVED' && state !== 'CHANGES_REQUESTED' && state !== 'DISMISSED') {
      continue;
    }
    const login = String(r.author || r.user?.login || '').trim().toLowerCase();
    if (!login) continue;
    latestByUser.set(login, state);
  }
  let approved = 0;
  let changesRequested = 0;
  for (const st of latestByUser.values()) {
    if (st === 'APPROVED') approved += 1;
    else if (st === 'CHANGES_REQUESTED') changesRequested += 1;
  }
  return { approved, changesRequested };
}

/**
 * Evaluate all active GitHub Repository Rulesets against the current PR detail snapshot.
 */
export function evaluatePrRulesets(detail: any): PrRulesetEvaluation {
  const d = detail || {};
  const summary = readDetailBaseRules(d);
  const headSummary = readDetailHeadRules(d);
  const items: RuleEvaluationItem[] = [];

  const mss = String(d.mergeStateStatus || d.merge_state_status || '')
    .trim()
    .toUpperCase();
  const restState = String(d.mergeableState || d.mergeable_state || '')
    .trim()
    .toLowerCase();
  // GraphQL blocking/conflict/behind states must not be shadowed by stale REST "clean"
  const effState =
    mss === 'DIRTY' || mss === 'BLOCKED' || mss === 'BEHIND'
      ? mss.toLowerCase()
      : restState && restState !== 'unknown'
        ? restState
        : mss
          ? mss.toLowerCase()
          : restState;

  const behindRaw = d.behindBy ?? d.behind_by;
  const behindBy =
    behindRaw != null && behindRaw !== '' && Number.isFinite(Number(behindRaw))
      ? Number(behindRaw)
      : null;

  const mergeQueueRequired =
    Boolean(d.isMergeQueueEnabled) || Boolean(summary.mergeQueue?.enabled);

  // 1. Lock branch (read-only target branch)
  const lockBranchBlocked = summary.lockBranch;
  if (lockBranchBlocked) {
    items.push({
      id: 'lock_branch',
      ruleType: 'lock_branch',
      status: 'fail',
      blocking: true,
      messageKey: 'rule_lock_branch',
      text: 'The base branch is locked (read-only).',
    });
  }

  // 2. Require branches to be up to date before merging (strict_required_status_checks_policy / BEHIND)
  // With a Merge Queue enabled, GitHub allows enqueuing behind PRs (mergeStateStatus=CLEAN)
  // because the queue rebases/tests against the latest base tip.
  const isStateBehind = effState === 'behind' || mss === 'BEHIND';
  const isBehindByStrict =
    summary.strictRequiredStatusChecksPolicy &&
    behindBy != null &&
    behindBy > 0 &&
    !(mergeQueueRequired && effState === 'clean');
  const behindRequired = isStateBehind || isBehindByStrict;

  if (behindRequired) {
    items.push({
      id: 'branch_up_to_date',
      ruleType: 'required_status_checks',
      status: 'fail',
      blocking: true,
      messageKey:
        behindBy === 1
          ? 'rule_branch_behind_one'
          : behindBy != null && behindBy > 1
            ? 'rule_branch_behind_n'
            : 'rule_branch_behind',
      params: behindBy != null && behindBy > 0 ? { count: behindBy } : undefined,
      text:
        behindBy != null && behindBy > 0
          ? `Branch is ${behindBy} commit${behindBy === 1 ? '' : 's'} behind base and must be up to date before merging.`
          : 'Branch is out-of-date with base and must be up to date before merging.',
    });
  } else if (summary.strictRequiredStatusChecksPolicy) {
    items.push({
      id: 'branch_up_to_date',
      ruleType: 'required_status_checks',
      status: 'pass',
      blocking: false,
      messageKey: 'rule_branch_up_to_date',
      text: 'Branch is up to date with the base branch.',
    });
  }

  // 3. Required status checks (wait for checks slice to settle before blocking on missing checks)
  const missingRequiredChecks: string[] = [];
  const failingRequiredChecks: string[] = [];
  const pendingRequiredChecks: string[] = [];
  const checksUnsettledSlice = d._sideSettled?.checks === false;
  if (summary.requiredStatusChecks.length > 0) {
    if (checksUnsettledSlice) {
      items.push({
        id: 'required_status_checks',
        ruleType: 'required_status_checks',
        status: effState === 'clean' ? 'pass' : 'info',
        blocking: false,
        messageKey:
          summary.requiredStatusChecks.length === 1
            ? 'rule_checks_pending_one'
            : 'rule_checks_pending',
        params: {
          count: summary.requiredStatusChecks.length,
          names: summary.requiredStatusChecks
            .slice(0, 3)
            .map((r) => r.context)
            .join(', '),
        },
        text: `Checking ${summary.requiredStatusChecks.length} required status check${summary.requiredStatusChecks.length === 1 ? '' : 's'}…`,
      });
    } else {
      const normChecks = normalizeChecks(d.checks);
      for (const req of summary.requiredStatusChecks) {
        let foundOutcome: string | null = null;
        // Check runs first (supports integrationId matching)
        for (const r of normChecks.checkRuns || []) {
          const appIdRaw = r?.appId ?? r?.app_id ?? r?.app?.id;
          const appId =
            appIdRaw != null && Number.isFinite(Number(appIdRaw))
              ? Number(appIdRaw)
              : null;
          if (matchesRequiredCheck(req, String(r?.name || ''), appId)) {
            foundOutcome = classifyCheckOutcome(r);
            break;
          }
        }
        // Fall back to commit statuses only when no integrationId pin is required
        if (!foundOutcome && req.integrationId == null) {
          for (const s of normChecks.statuses || []) {
            if (matchesRequiredCheck(req, String(s?.context || ''), null)) {
              foundOutcome = classifyCheckOutcome({ kind: 'status', state: s?.state });
              break;
            }
          }
        }
        if (!foundOutcome) {
          missingRequiredChecks.push(req.context);
        } else if (foundOutcome === 'failure') {
          failingRequiredChecks.push(req.context);
        } else if (foundOutcome === 'pending' || foundOutcome === 'in_progress') {
          pendingRequiredChecks.push(req.context);
        }
      }

      const totalReq = summary.requiredStatusChecks.length;
      if (failingRequiredChecks.length > 0) {
        items.push({
          id: 'required_status_checks',
          ruleType: 'required_status_checks',
          status: 'fail',
          blocking: true,
          messageKey:
            failingRequiredChecks.length === 1
              ? 'rule_checks_failing_one'
              : 'rule_checks_failing',
          params: {
            count: failingRequiredChecks.length,
            names: failingRequiredChecks.slice(0, 3).join(', '),
          },
          text: `${failingRequiredChecks.length} required status check${failingRequiredChecks.length === 1 ? '' : 's'} failing (${failingRequiredChecks.slice(0, 3).join(', ')}).`,
        });
      } else if (pendingRequiredChecks.length > 0 || missingRequiredChecks.length > 0) {
        const waitCount = pendingRequiredChecks.length + missingRequiredChecks.length;
        const sample = [...pendingRequiredChecks, ...missingRequiredChecks]
          .slice(0, 3)
          .join(', ');
        items.push({
          id: 'required_status_checks',
          ruleType: 'required_status_checks',
          status: 'pending',
          blocking: true,
          messageKey:
            waitCount === 1 ? 'rule_checks_pending_one' : 'rule_checks_pending',
          params: { count: waitCount, names: sample },
          text: `Waiting for ${waitCount} required status check${waitCount === 1 ? '' : 's'} (${sample}).`,
        });
      } else {
        items.push({
          id: 'required_status_checks',
          ruleType: 'required_status_checks',
          status: 'pass',
          blocking: false,
          messageKey:
            totalReq === 1 ? 'rule_checks_passed_one' : 'rule_checks_passed',
          params: { count: totalReq },
          text: `All ${totalReq} required status check${totalReq === 1 ? '' : 's'} passed.`,
        });
      }
    }
  }

  // 4. Pull request reviews (reviewDecision + required_approving_review_count + code owners + last push)
  const reviewDecision = String(d.reviewDecision || d.review_decision || '')
    .trim()
    .toUpperCase();
  const reviewsUnsettledSlice = d._sideSettled?.reviews === false;
  const hasReviewPolicy =
    summary.requiredApprovingReviewCount > 0 ||
    summary.requireCodeOwnerReview ||
    summary.requireLastPushApproval ||
    summary.requiredReviewerCount > 0 ||
    reviewDecision === 'REVIEW_REQUIRED' ||
    reviewDecision === 'CHANGES_REQUESTED' ||
    reviewDecision === 'APPROVED';

  if (hasReviewPolicy) {
    if (reviewDecision === 'CHANGES_REQUESTED') {
      items.push({
        id: 'pull_request_reviews',
        ruleType: 'pull_request',
        status: 'fail',
        blocking: true,
        messageKey: 'rule_reviews_changes_requested',
        text: 'Changes requested by a reviewer.',
      });
    } else if (reviewDecision === 'APPROVED') {
      items.push({
        id: 'pull_request_reviews',
        ruleType: 'pull_request',
        status: 'pass',
        blocking: false,
        messageKey: 'rule_reviews_approved',
        text: 'Required review approvals met.',
      });
    } else if (
      reviewDecision === 'REVIEW_REQUIRED' ||
      summary.requiredApprovingReviewCount > 0 ||
      summary.requireCodeOwnerReview ||
      summary.requireLastPushApproval ||
      summary.requiredReviewerCount > 0
    ) {
      const reviewCounts = summarizeReviewStates(d);
      const needed = summary.requiredApprovingReviewCount;
      if (!reviewDecision && reviewsUnsettledSlice) {
        items.push({
          id: 'pull_request_reviews',
          ruleType: 'pull_request',
          status: effState === 'clean' ? 'pass' : 'info',
          blocking: false,
          messageKey:
            needed === 1
              ? 'rule_reviews_required_one'
              : needed > 1
                ? 'rule_reviews_required_n'
                : 'rule_reviews_required',
          params: needed > 0 ? { count: needed, approved: 0 } : undefined,
          text:
            needed > 0
              ? `At least ${needed} approving review${needed === 1 ? '' : 's'} required.`
              : 'Review required before merging.',
        });
      } else if (!reviewDecision && reviewCounts.changesRequested > 0) {
        items.push({
          id: 'pull_request_reviews',
          ruleType: 'pull_request',
          status: 'fail',
          blocking: true,
          messageKey: 'rule_reviews_changes_requested',
          text: 'Changes requested by a reviewer.',
        });
      } else {
        const clearlyUnmet =
          reviewDecision === 'REVIEW_REQUIRED' ||
          (needed > 0 && reviewCounts.approved < needed);
        if (clearlyUnmet) {
          const msgKey =
            needed === 1
              ? 'rule_reviews_required_one'
              : needed > 1
                ? 'rule_reviews_required_n'
                : summary.requireCodeOwnerReview
                  ? 'rule_reviews_code_owner'
                  : 'rule_reviews_required';
          items.push({
            id: 'pull_request_reviews',
            ruleType: 'pull_request',
            status: 'fail',
            blocking: true,
            messageKey: msgKey,
            params:
              needed > 0
                ? { count: needed, approved: reviewCounts.approved }
                : undefined,
            text:
              needed > 0
                ? `At least ${needed} approving review${needed === 1 ? '' : 's'} required (${reviewCounts.approved}/${needed}).`
                : summary.requireCodeOwnerReview
                  ? 'Review required from a code owner.'
                  : 'Review required before merging.',
          });
        } else if (summary.requireCodeOwnerReview) {
          items.push({
            id: 'pull_request_reviews',
            ruleType: 'pull_request',
            status: effState === 'clean' ? 'pass' : 'info',
            blocking: false,
            messageKey: 'rule_reviews_code_owner',
            text: 'Review required from a code owner.',
          });
        } else if (summary.requireLastPushApproval) {
          items.push({
            id: 'pull_request_reviews',
            ruleType: 'pull_request',
            status: effState === 'clean' ? 'pass' : 'info',
            blocking: false,
            messageKey: 'rule_reviews_last_push',
            text: 'Approval of the most recent push is required.',
          });
        } else if (summary.requiredReviewerCount > 0) {
          items.push({
            id: 'pull_request_reviews',
            ruleType: 'pull_request',
            status: effState === 'clean' ? 'pass' : 'info',
            blocking: false,
            messageKey: 'rule_reviews_required',
            text: 'Review required before merging.',
          });
        }
      }
    }
  }

  // 5. Required review thread resolution
  let unresolvedThreadCount: number | null = null;
  if (summary.requiredReviewThreadResolution) {
    const rawThreads = Array.isArray(d.reviewThreads) ? d.reviewThreads : null;
    const isRestFallbackThreads =
      Boolean(rawThreads?.length) &&
      rawThreads!.every((t: any) =>
        String(t?.threadNodeId || '').startsWith('rest-thread-')
      );
    const threadsIncomplete =
      Boolean(d._sketch) ||
      Boolean(d._fastCore) ||
      isRestFallbackThreads;
    const hasMoreThreads = Boolean(d.reviewThreadsMeta?.hasMore);

    if (rawThreads && !threadsIncomplete) {
      unresolvedThreadCount = rawThreads.filter((t: any) => t && !t.resolved).length;
      if (unresolvedThreadCount > 0) {
        items.push({
          id: 'required_review_thread_resolution',
          ruleType: 'required_review_thread_resolution',
          status: 'fail',
          blocking: true,
          messageKey:
            unresolvedThreadCount === 1
              ? 'rule_threads_unresolved_one'
              : 'rule_threads_unresolved',
          params: { count: unresolvedThreadCount },
          text: `${unresolvedThreadCount} unresolved conversation${unresolvedThreadCount === 1 ? '' : 's'} must be resolved.`,
        });
      } else if (hasMoreThreads) {
        // Unloaded thread pages may still have unresolved conversations
        items.push({
          id: 'required_review_thread_resolution',
          ruleType: 'required_review_thread_resolution',
          status: effState === 'clean' ? 'pass' : 'info',
          blocking: false,
          messageKey: 'rule_threads_required',
          text: 'All conversations must be resolved before merging.',
        });
      } else {
        items.push({
          id: 'required_review_thread_resolution',
          ruleType: 'required_review_thread_resolution',
          status: 'pass',
          blocking: false,
          messageKey: 'rule_threads_resolved',
          text: 'All conversations are resolved.',
        });
      }
    } else {
      items.push({
        id: 'required_review_thread_resolution',
        ruleType: 'required_review_thread_resolution',
        status: effState === 'clean' ? 'pass' : 'info',
        blocking: false,
        messageKey: 'rule_threads_required',
        text: 'All conversations must be resolved before merging.',
      });
    }
  }

  // 6. Required linear history
  if (summary.requiredLinearHistory) {
    items.push({
      id: 'required_linear_history',
      ruleType: 'required_linear_history',
      status: 'info',
      blocking: false,
      messageKey: 'rule_linear_history',
      text: 'Linear history required (merge commits disabled; use squash or rebase).',
    });
  }

  // 7. Merge queue
  if (mergeQueueRequired) {
    const entry = d.mergeQueueEntry || null;
    if (d.isInMergeQueue || entry) {
      const pos = entry?.position != null ? Number(entry.position) : null;
      items.push({
        id: 'merge_queue',
        ruleType: 'merge_queue',
        status: 'pending',
        blocking: false,
        messageKey: pos != null ? 'rule_merge_queue_in_pos' : 'rule_merge_queue_in',
        params: pos != null ? { position: pos } : undefined,
        text:
          pos != null
            ? `Queued for merge (position #${pos}).`
            : 'Queued in the merge queue.',
      });
    } else {
      items.push({
        id: 'merge_queue',
        ruleType: 'merge_queue',
        status: 'info',
        blocking: false,
        messageKey: 'rule_merge_queue_required',
        text: 'Merges must go through the merge queue.',
      });
    }
  }

  // 8. Required signed commits
  let unsignedCommitCount: number | null = null;
  if (summary.requiredSignatures) {
    const commits = Array.isArray(d.commits) ? d.commits : [];
    const withVerify = commits.filter((c: any) => typeof c?.verified === 'boolean');
    if (withVerify.length > 0) {
      unsignedCommitCount = withVerify.filter((c: any) => c.verified === false).length;
      if (unsignedCommitCount > 0) {
        items.push({
          id: 'required_signatures',
          ruleType: 'required_signatures',
          status: 'fail',
          blocking: true,
          messageKey:
            unsignedCommitCount === 1
              ? 'rule_signatures_missing_one'
              : 'rule_signatures_missing',
          params: { count: unsignedCommitCount },
          text: `${unsignedCommitCount} commit${unsignedCommitCount === 1 ? '' : 's'} missing verified signatures.`,
        });
      } else {
        items.push({
          id: 'required_signatures',
          ruleType: 'required_signatures',
          status: 'pass',
          blocking: false,
          messageKey: 'rule_signatures_verified',
          text: 'All commits have verified signatures.',
        });
      }
    } else {
      items.push({
        id: 'required_signatures',
        ruleType: 'required_signatures',
        status: effState === 'clean' ? 'pass' : 'info',
        blocking: false,
        messageKey: 'rule_signatures_required',
        text: 'Commits must have verified signatures.',
      });
    }
  }

  // 9. Required deployments
  if (summary.requiredDeploymentEnvironments.length > 0) {
    items.push({
      id: 'required_deployments',
      ruleType: 'required_deployments',
      status: effState === 'clean' ? 'pass' : 'info',
      blocking: false,
      messageKey: 'rule_deployments_required',
      params: { envs: summary.requiredDeploymentEnvironments.join(', ') },
      text: `Required deployments: ${summary.requiredDeploymentEnvironments.join(', ')}.`,
    });
  }

  // 10. Required workflows
  if (summary.requiredWorkflows.length > 0) {
    const names = summary.requiredWorkflows
      .map((w) => w.path.split('/').pop() || w.path)
      .join(', ');
    items.push({
      id: 'required_workflows',
      ruleType: 'workflows',
      status: effState === 'clean' ? 'pass' : 'info',
      blocking: false,
      messageKey: 'rule_workflows_required',
      params: { workflows: names },
      text: `Required workflows: ${names}.`,
    });
  }

  // 11. Code scanning / quality / coverage / secret scanning / license compliance
  if (summary.codeScanningTools.length > 0) {
    const tools = summary.codeScanningTools.map((t) => t.tool).join(', ');
    items.push({
      id: 'code_scanning',
      ruleType: 'code_scanning',
      status: effState === 'clean' ? 'pass' : 'info',
      blocking: false,
      messageKey: 'rule_code_scanning',
      params: { tools },
      text: `Code scanning required (${tools}).`,
    });
  }
  if (summary.codeQualitySeverity) {
    items.push({
      id: 'code_quality',
      ruleType: 'code_quality',
      status: effState === 'clean' ? 'pass' : 'info',
      blocking: false,
      messageKey: 'rule_code_quality',
      params: { severity: summary.codeQualitySeverity },
      text: `Code quality threshold: ${summary.codeQualitySeverity}.`,
    });
  }
  if (summary.codeCoverage) {
    const parts: string[] = [];
    if (summary.codeCoverage.minimumCoverage != null) {
      parts.push(`min ${summary.codeCoverage.minimumCoverage}%`);
    }
    if (summary.codeCoverage.maxCoverageDrop != null) {
      parts.push(`max drop ${summary.codeCoverage.maxCoverageDrop}%`);
    }
    if (parts.length > 0) {
      items.push({
        id: 'code_coverage',
        ruleType: 'code_coverage',
        status: effState === 'clean' ? 'pass' : 'info',
        blocking: false,
        messageKey: 'rule_code_coverage',
        params: { detail: parts.join(', ') },
        text: `Code coverage policy (${parts.join(', ')}).`,
      });
    }
  }
  if (summary.secretScanning) {
    items.push({
      id: 'secret_scanning',
      ruleType: 'secret_scanning',
      status: effState === 'clean' ? 'pass' : 'info',
      blocking: false,
      messageKey: 'rule_secret_scanning',
      text: 'Secret scanning alerts must be resolved.',
    });
  }
  if (summary.licenseComplianceScanning) {
    items.push({
      id: 'license_compliance_scanning',
      ruleType: 'license_compliance_scanning',
      status: effState === 'clean' ? 'pass' : 'info',
      blocking: false,
      messageKey: 'rule_license_compliance',
      text: 'License compliance scanning required.',
    });
  }

  // 12. Commit metadata pattern rules (evaluated against loaded commits)
  const commits = Array.isArray(d.commits) ? d.commits : [];
  if (summary.commitMessagePatterns.length > 0 && commits.length > 0) {
    let failing = 0;
    for (const c of commits) {
      const msg = String(c?.message || '');
      if (summary.commitMessagePatterns.some((pr) => !matchPatternRule(msg, pr))) {
        failing += 1;
      }
    }
    items.push({
      id: 'commit_message_pattern',
      ruleType: 'commit_message_pattern',
      status: failing > 0 ? 'fail' : 'pass',
      // Squash merge uses PR title rather than individual commit messages, so
      // keep informational unless GitHub itself reports BLOCKED.
      blocking: false,
      messageKey:
        failing === 1
          ? 'rule_commit_msg_fail_one'
          : failing > 1
            ? 'rule_commit_msg_fail'
            : 'rule_commit_msg_pass',
      params: failing > 0 ? { count: failing } : undefined,
      text:
        failing > 0
          ? `${failing} commit message${failing === 1 ? '' : 's'} do not match branch pattern rule.`
          : 'Commit messages match branch pattern rules.',
    });
  }

  if (summary.commitAuthorEmailPatterns.length > 0 && commits.length > 0) {
    const withEmail = commits.filter((c: any) => c?.authorEmail);
    if (withEmail.length > 0) {
      const failing = withEmail.filter((c: any) =>
        summary.commitAuthorEmailPatterns.some(
          (pr) => !matchPatternRule(String(c.authorEmail), pr)
        )
      ).length;
      items.push({
        id: 'commit_author_email_pattern',
        ruleType: 'commit_author_email_pattern',
        status: failing > 0 ? 'fail' : 'pass',
        blocking: failing > 0,
        messageKey:
          failing === 1
            ? 'rule_author_email_fail_one'
            : failing > 1
              ? 'rule_author_email_fail'
              : 'rule_author_email_pass',
        params: failing > 0 ? { count: failing } : undefined,
        text:
          failing > 0
            ? `${failing} commit author email${failing === 1 ? '' : 's'} violate branch pattern rule.`
            : 'Commit author emails match branch pattern rules.',
      });
    }
  }

  if (summary.committerEmailPatterns.length > 0 && commits.length > 0) {
    const withEmail = commits.filter((c: any) => c?.committerEmail);
    if (withEmail.length > 0) {
      const failing = withEmail.filter((c: any) =>
        summary.committerEmailPatterns.some(
          (pr) => !matchPatternRule(String(c.committerEmail), pr)
        )
      ).length;
      items.push({
        id: 'committer_email_pattern',
        ruleType: 'committer_email_pattern',
        status: failing > 0 ? 'fail' : 'pass',
        blocking: failing > 0,
        messageKey:
          failing === 1
            ? 'rule_committer_email_fail_one'
            : failing > 1
              ? 'rule_committer_email_fail'
              : 'rule_committer_email_pass',
        params: failing > 0 ? { count: failing } : undefined,
        text:
          failing > 0
            ? `${failing} committer email${failing === 1 ? '' : 's'} violate branch pattern rule.`
            : 'Committer emails match branch pattern rules.',
      });
    }
  }

  // 13. File & path restriction rules (evaluated against loaded files)
  // - file_path_restriction / workflow_updates apply to both current and previous_filename
  // - max_file_path_length / file_extension_restriction skip deleted (`removed`) files
  const files = Array.isArray(d.files) ? d.files : [];
  const activeFilePaths: string[] = [];
  const touchedFilePaths: string[] = [];
  const touchedSeen = new Set<string>();
  for (const f of files) {
    if (!f || typeof f !== 'object') continue;
    const status = String(f.status || '').trim().toLowerCase();
    const cur = String(f.filename || f.path || '').trim();
    const prev = String(f.previous_filename || f.previousFilename || '').trim();
    if (cur && status !== 'removed') activeFilePaths.push(cur);
    for (const p of [cur, prev]) {
      if (p && !touchedSeen.has(p)) {
        touchedSeen.add(p);
        touchedFilePaths.push(p);
      }
    }
  }

  if (summary.filePathRestrictions.length > 0 && touchedFilePaths.length > 0) {
    const violating = touchedFilePaths.filter((fp) =>
      summary.filePathRestrictions.some((rule) => {
        const restricted = rule.restrictedFilePaths.some((p) =>
          matchFilePathPattern(fp, p)
        );
        if (!restricted) return false;
        const ignored = rule.ignoredFilePaths.some((p) =>
          matchFilePathPattern(fp, p)
        );
        return !ignored;
      })
    );
    if (violating.length > 0) {
      items.push({
        id: 'file_path_restriction',
        ruleType: 'file_path_restriction',
        status: 'fail',
        blocking: true,
        messageKey:
          violating.length === 1
            ? 'rule_file_path_fail_one'
            : 'rule_file_path_fail',
        params: { count: violating.length },
        text: `${violating.length} file${violating.length === 1 ? '' : 's'} touch restricted paths.`,
      });
    }
  }

  if (summary.maxFilePathLength != null && activeFilePaths.length > 0) {
    const maxLen = summary.maxFilePathLength;
    const violating = activeFilePaths.filter((fp) => fp.length > maxLen);
    if (violating.length > 0) {
      items.push({
        id: 'max_file_path_length',
        ruleType: 'max_file_path_length',
        status: 'fail',
        blocking: true,
        messageKey:
          violating.length === 1
            ? 'rule_file_path_len_fail_one'
            : 'rule_file_path_len_fail',
        params: { count: violating.length, max: maxLen },
        text: `${violating.length} file path${violating.length === 1 ? '' : 's'} exceed max length (${maxLen}).`,
      });
    }
  }

  if (summary.fileExtensionRestrictions.length > 0 && activeFilePaths.length > 0) {
    const violating = activeFilePaths.filter((fp) => {
      const low = fp.toLowerCase();
      return summary.fileExtensionRestrictions.some((ext) => low.endsWith(ext));
    });
    if (violating.length > 0) {
      items.push({
        id: 'file_extension_restriction',
        ruleType: 'file_extension_restriction',
        status: 'fail',
        blocking: true,
        messageKey:
          violating.length === 1
            ? 'rule_file_ext_fail_one'
            : 'rule_file_ext_fail',
        params: { count: violating.length },
        text: `${violating.length} file${violating.length === 1 ? '' : 's'} use restricted extensions.`,
      });
    }
  }

  if (summary.workflowUpdatesBlocked && touchedFilePaths.length > 0) {
    const violating = touchedFilePaths.filter((fp) =>
      fp.replace(/^\/+/, '').startsWith('.github/workflows/')
    );
    if (violating.length > 0) {
      items.push({
        id: 'workflow_updates',
        ruleType: 'workflow_updates',
        status: 'fail',
        blocking: true,
        messageKey:
          violating.length === 1
            ? 'rule_workflow_updates_fail_one'
            : 'rule_workflow_updates_fail',
        params: { count: violating.length },
        text: `${violating.length} workflow file${violating.length === 1 ? '' : 's'} cannot be modified by this ruleset.`,
      });
    }
  }

  if (summary.maxFileSizeMb != null) {
    items.push({
      id: 'max_file_size',
      ruleType: 'max_file_size',
      status: 'info',
      blocking: false,
      messageKey: 'rule_max_file_size',
      params: { mb: summary.maxFileSizeMb },
      text: `Maximum file size limit: ${summary.maxFileSizeMb} MB.`,
    });
  }

  const hasBlockingViolation = items.some(
    (it) => it.blocking && (it.status === 'fail' || it.status === 'pending')
  );

  return {
    summary,
    headSummary,
    items,
    hasBlockingViolation,
    behindRequired,
    lockBranchBlocked,
    mergeQueueRequired,
    missingRequiredChecks,
    failingRequiredChecks,
    pendingRequiredChecks,
    unresolvedThreadCount,
    unsignedCommitCount,
  };
}
