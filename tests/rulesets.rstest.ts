/**
 * GitHub Repository Rulesets (+ legacy RefUpdateRule) normalization, evaluation,
 * MergeBox enforcement, branch update/delete gates, and i18n coverage.
 */
import { describe, expect, test } from '@rstest/core';
import {
  annotateChecksWithRequired,
  evaluatePrRulesets,
  matchFilePathPattern,
  matchPatternRule,
  normalizeBranchRules,
  summarizeBranchRules,
  summarizeHeadBranchRules,
} from '../src/modal/lib/rulesets';
import {
  allowedMergeMethods,
  buildMergeBoxStatus,
  canUpdateBranch,
  coerceMergeMethod,
  effectiveMergeableState,
  resolveMergePrimaryAction,
} from '../src/modal/lib/merge-box-status';
import { shouldShowDeleteHeadBranch } from '../src/modal/lib/delete-head-branch';
import { mergeBoxLocalizedCopy } from '../src/modal/lib/merge-box-i18n';
import { formatMessage } from '../src/modal/lib/i18n';

describe('Require branches to be up to date before merging (BEHIND / strict policy)', () => {
  test('mergeableState=behind blocks merge and highlights Update branch (never clean)', () => {
    const ms = buildMergeBoxStatus({
      state: 'open',
      merged: false,
      draft: false,
      mergeable: true,
      mergeableState: 'behind',
      behindBy: 3,
      allowMergeCommit: true,
      allowSquashMerge: true,
      allowRebaseMerge: true,
    });
    expect(ms.kind).toBe('behind');
    expect(ms.tone).toBe('warn');
    expect(ms.canMerge).toBe(false);
    expect(ms.showMerge).toBe(true);
    expect(ms.showUpdateBranch).toBe(true);
    expect(ms.offerBypassRules).toBe(false);
    expect(ms.ctaVariant).toBe('default');
    expect(ms.headline).toMatch(/out-of-date/i);
  });

  test('GraphQL mergeStateStatus=BEHIND overrides REST mergeableState=unknown', () => {
    expect(
      effectiveMergeableState({
        mergeableState: 'unknown',
        mergeStateStatus: 'BEHIND',
      })
    ).toBe('behind');

    const ms = buildMergeBoxStatus({
      state: 'open',
      merged: false,
      draft: false,
      mergeable: null,
      mergeableState: 'unknown',
      mergeStateStatus: 'BEHIND',
      allowMergeCommit: true,
    });
    expect(ms.kind).toBe('behind');
    expect(ms.canMerge).toBe(false);
    expect(ms.showUpdateBranch).toBe(true);
  });

  test('strict_required_status_checks_policy + behindBy > 0 blocks merge even if REST lags clean', () => {
    const ms = buildMergeBoxStatus({
      state: 'open',
      merged: false,
      draft: false,
      mergeable: true,
      mergeableState: 'clean',
      behindBy: 2,
      baseBranchRules: [
        {
          type: 'required_status_checks',
          parameters: {
            strict_required_status_checks_policy: true,
            required_status_checks: [{ context: 'ci/test' }],
          },
        },
      ],
      checks: {
        state: 'success',
        statuses: [{ context: 'ci/test', state: 'success' }],
      },
      allowSquashMerge: true,
    });
    expect(ms.kind).toBe('behind');
    expect(ms.canMerge).toBe(false);
    expect(ms.showUpdateBranch).toBe(true);
    expect(ms.rules?.behindRequired).toBe(true);
    expect(
      ms.rules?.items.find((i) => i.id === 'branch_up_to_date')?.status
    ).toBe('fail');
  });

  test('strict policy passes when branch is up to date (behindBy=0, clean)', () => {
    const ms = buildMergeBoxStatus({
      state: 'open',
      merged: false,
      draft: false,
      mergeable: true,
      mergeableState: 'clean',
      behindBy: 0,
      baseBranchRules: [
        {
          type: 'REQUIRED_STATUS_CHECKS',
          parameters: {
            strictRequiredStatusChecksPolicy: true,
            requiredStatusChecks: [{ context: 'ci/test', integrationId: null }],
          },
        },
      ],
      checks: {
        state: 'success',
        statuses: [{ context: 'ci/test', state: 'success' }],
      },
      allowSquashMerge: true,
    });
    expect(ms.kind).toBe('clean');
    expect(ms.canMerge).toBe(true);
    expect(ms.rules?.behindRequired).toBe(false);
    expect(
      ms.rules?.items.find((i) => i.id === 'branch_up_to_date')?.status
    ).toBe('pass');
  });

  test('bypass actor gets bypass opt-in on behind PR; merge disabled until checked', () => {
    const ms = buildMergeBoxStatus({
      state: 'open',
      merged: false,
      draft: false,
      mergeable: true,
      mergeableState: 'behind',
      behindBy: 1,
      viewerCanMergeAsAdmin: true,
      allowMergeCommit: true,
    });
    expect(ms.kind).toBe('behind');
    expect(ms.canMerge).toBe(false);
    expect(ms.offerBypassRules).toBe(true);

    const off = resolveMergePrimaryAction(ms, { bypassRulesAccepted: false });
    expect(off.showBypassCheckbox).toBe(true);
    expect(off.mergeEnabled).toBe(false);

    const on = resolveMergePrimaryAction(ms, { bypassRulesAccepted: true });
    expect(on.mergeEnabled).toBe(true);
    expect(on.ctaVariant).toBe('danger');
    expect(on.bypassWording).toBe(true);
  });
});

describe('allowed_merge_methods + required_linear_history rulesets', () => {
  test('intersects multiple pull_request.allowed_merge_methods with repo settings', () => {
    const detail = {
      allowMergeCommit: true,
      allowSquashMerge: true,
      allowRebaseMerge: true,
      baseBranchRules: [
        {
          type: 'pull_request',
          parameters: { allowed_merge_methods: ['squash', 'rebase'] },
        },
        {
          type: 'PULL_REQUEST',
          parameters: { allowedMergeMethods: ['MERGE', 'SQUASH'] },
        },
      ],
    };
    expect(allowedMergeMethods(detail)).toEqual(['squash']);
    expect(coerceMergeMethod(detail, 'merge')).toBe('squash');
  });

  test('required_linear_history disallows merge commits and prefers rebase update', () => {
    const detail = {
      state: 'open',
      merged: false,
      draft: false,
      mergeable: true,
      mergeableState: 'behind',
      behindBy: 1,
      canBeRebased: true,
      allowMergeCommit: true,
      allowSquashMerge: true,
      allowRebaseMerge: true,
      baseBranchRules: [{ type: 'required_linear_history', parameters: {} }],
    };
    expect(allowedMergeMethods(detail)).toEqual(['squash', 'rebase']);
    const ms = buildMergeBoxStatus(detail);
    expect(ms.preferRebaseUpdate).toBe(true);
    expect(ms.canRebaseUpdate).toBe(true);
  });

  test('head non_fast_forward disables rebase update even with required_linear_history', () => {
    const ms = buildMergeBoxStatus({
      state: 'open',
      merged: false,
      mergeable: true,
      mergeableState: 'behind',
      behindBy: 2,
      baseBranchRules: [{ type: 'REQUIRED_LINEAR_HISTORY', parameters: {} }],
      headBranchRules: [{ type: 'NON_FAST_FORWARD', parameters: {} }],
      allowSquashMerge: true,
    });
    expect(ms.canRebaseUpdate).toBe(false);
    expect(ms.preferRebaseUpdate).toBe(false);
  });

  test('required_linear_history + merge-only repo disables merging with clear copy', () => {
    const ms = buildMergeBoxStatus({
      state: 'open',
      merged: false,
      mergeable: true,
      mergeableState: 'clean',
      allowMergeCommit: true,
      allowSquashMerge: false,
      allowRebaseMerge: false,
      baseRefUpdateRule: { requiresLinearHistory: true },
    });
    expect(ms.showMerge).toBe(false);
    expect(ms.canMerge).toBe(false);
    expect(ms.helper).toMatch(/rulesets disallow/i);
  });
});

describe('required_status_checks annotation & evaluation', () => {
  test('marks matching checks as required and synthesizes missing expected checks', () => {
    const detail = {
      baseBranchRules: [
        {
          type: 'required_status_checks',
          parameters: {
            strict_required_status_checks_policy: false,
            required_status_checks: [
              { context: 'build', integration_id: 100 },
              { context: 'lint', integration_id: null },
              { context: 'e2e', integration_id: null },
            ],
          },
        },
      ],
      checks: {
        state: 'success',
        statuses: [{ context: 'lint', state: 'success' }],
        checkRuns: [
          {
            id: 1,
            name: 'build',
            status: 'completed',
            conclusion: 'success',
            appId: 100,
          },
          {
            id: 2,
            name: 'optional-bot',
            status: 'completed',
            conclusion: 'failure',
            appId: 200,
          },
        ],
      },
    };
    const annotated = annotateChecksWithRequired(detail.checks, detail);
    expect(
      annotated.checkRuns.find((r: any) => r.name === 'build')?.required
    ).toBe(true);
    expect(
      Boolean(
        annotated.checkRuns.find((r: any) => r.name === 'optional-bot')?.required
      )
    ).toBe(false);
    expect(
      annotated.statuses.find((s: any) => s.context === 'lint')?.required
    ).toBe(true);
    const missing = annotated.statuses.find((s: any) => s.context === 'e2e');
    expect(missing).toBeTruthy();
    expect(missing.required).toBe(true);
    expect(missing.state).toBe('pending');
    // optional-bot failed, so aggregate check state stays failure (not downgraded)
    expect(annotated.state).toBe('failure');

    // When all reported checks pass but a required check is missing, state becomes pending
    const annotatedPending = annotateChecksWithRequired(
      { state: 'success', statuses: [{ context: 'lint', state: 'success' }], checkRuns: [] },
      detail
    );
    expect(annotatedPending.state).toBe('pending');

    const ev = evaluatePrRulesets(detail);
    expect(ev.missingRequiredChecks).toEqual(['e2e']);
    expect(ev.hasBlockingViolation).toBe(true);
  });

  test('optional failing check does not block when all required checks pass', () => {
    const ms = buildMergeBoxStatus({
      state: 'open',
      merged: false,
      mergeable: true,
      mergeableState: 'unstable',
      baseBranchRules: [
        {
          type: 'required_status_checks',
          parameters: {
            strict_required_status_checks_policy: false,
            required_status_checks: [{ context: 'test' }],
          },
        },
      ],
      checks: {
        state: 'failure',
        checkRuns: [
          { id: 1, name: 'test', status: 'completed', conclusion: 'success' },
          { id: 2, name: 'claude-review', status: 'completed', conclusion: 'failure' },
        ],
      },
      allowSquashMerge: true,
    });
    expect(ms.kind).toBe('unstable');
    expect(ms.canMerge).toBe(true);
  });
});

describe('reviews, conversations, signatures, merge queue, lock & head branch rules', () => {
  test('unresolved review threads block when required_review_thread_resolution is active', () => {
    const ms = buildMergeBoxStatus({
      state: 'open',
      merged: false,
      mergeable: true,
      mergeableState: 'clean',
      baseBranchRules: [
        {
          type: 'pull_request',
          parameters: {
            required_approving_review_count: 1,
            required_review_thread_resolution: true,
          },
        },
      ],
      reviewDecision: 'APPROVED',
      reviewThreads: [
        { threadNodeId: 'PRRT_1', resolved: true },
        { threadNodeId: 'PRRT_2', resolved: false },
      ],
      allowSquashMerge: true,
    });
    expect(ms.kind).toBe('blocked');
    expect(ms.canMerge).toBe(false);
    expect(ms.rules?.unresolvedThreadCount).toBe(1);
  });

  test('unsigned commits block when required_signatures is active', () => {
    const ms = buildMergeBoxStatus({
      state: 'open',
      merged: false,
      mergeable: true,
      mergeableState: 'clean',
      baseBranchRules: [{ type: 'required_signatures', parameters: {} }],
      commits: [
        { sha: 'aaa', message: 'feat: a', verified: true },
        { sha: 'bbb', message: 'feat: b', verified: false },
      ],
      allowSquashMerge: true,
    });
    expect(ms.kind).toBe('blocked');
    expect(ms.canMerge).toBe(false);
    expect(ms.rules?.unsignedCommitCount).toBe(1);
  });

  test('merge_queue rule enables merge queue CTA and queued status', () => {
    const ready = buildMergeBoxStatus({
      state: 'open',
      merged: false,
      mergeable: true,
      mergeableState: 'clean',
      isMergeQueueEnabled: true,
      baseBranchRules: [
        {
          type: 'merge_queue',
          parameters: { merge_method: 'squash', grouping_strategy: 'ALLGREEN' },
        },
      ],
      allowSquashMerge: true,
    });
    expect(ready.kind).toBe('clean');
    expect(ready.useMergeQueue).toBe(true);
    expect(ready.canMerge).toBe(true);

    const queued = buildMergeBoxStatus({
      state: 'open',
      merged: false,
      mergeable: true,
      mergeableState: 'clean',
      isMergeQueueEnabled: true,
      isInMergeQueue: true,
      mergeQueueEntry: { id: 'MQE_1', state: 'AWAITING_CHECKS', position: 2 },
    });
    expect(queued.kind).toBe('queued');
    expect(queued.inMergeQueue).toBe(true);
    expect(queued.showMerge).toBe(false);
    expect(queued.headline).toContain('#2');
  });

  test('lock_branch blocks merging and head deletion/lock rules gate actions', () => {
    const locked = buildMergeBoxStatus({
      state: 'open',
      merged: false,
      mergeable: true,
      mergeableState: 'clean',
      baseBranchRules: [{ type: 'lock_branch', parameters: {} }],
      allowMergeCommit: true,
    });
    expect(locked.kind).toBe('blocked');
    expect(locked.canMerge).toBe(false);
    expect(locked.rules?.lockBranchBlocked).toBe(true);

    expect(
      canUpdateBranch({
        state: 'open',
        behindBy: 3,
        headBranchRules: [{ type: 'lock_branch', parameters: {} }],
      })
    ).toBe(false);

    expect(
      canUpdateBranch({
        state: 'open',
        behindBy: 3,
        viewerCanUpdateBranch: false,
      })
    ).toBe(false);

    expect(
      canUpdateBranch({
        state: 'open',
        mergeableState: 'clean',
        viewerCanUpdateBranch: true,
      })
    ).toBe(true);

    expect(
      shouldShowDeleteHeadBranch({
        merged: true,
        owner: 'o',
        repo: 'r',
        headRef: 'release/1.0',
        baseRef: 'main',
        headBranchRules: [{ type: 'deletion', parameters: {} }],
      })
    ).toBe(false);

    expect(
      shouldShowDeleteHeadBranch({
        merged: true,
        owner: 'o',
        repo: 'r',
        headRef: 'feat/x',
        baseRef: 'main',
        viewerCanDeleteHeadRef: false,
      })
    ).toBe(false);
  });
});

describe('metadata pattern rules, file restrictions, and remaining rule types', () => {
  test('matchPatternRule handles all operators + negate + invalid regex', () => {
    expect(
      matchPatternRule('feat: add rulesets', {
        name: 'conv',
        operator: 'starts_with',
        pattern: 'feat:',
        negate: false,
      })
    ).toBe(true);
    expect(
      matchPatternRule('wip commit', {
        name: 'no-wip',
        operator: 'contains',
        pattern: 'wip',
        negate: true,
      })
    ).toBe(false);
    expect(
      matchPatternRule('dev@company.com', {
        name: 'corp',
        operator: 'ends_with',
        pattern: '@company.com',
        negate: false,
      })
    ).toBe(true);
    expect(
      matchPatternRule('CAL-123 fix', {
        name: 'ticket',
        operator: 'regex',
        pattern: '^CAL-\\d+\\s',
        negate: false,
      })
    ).toBe(true);
    // Invalid regex must not throw or falsely block
    expect(
      matchPatternRule('anything', {
        name: 'bad',
        operator: 'regex',
        pattern: '[unclosed',
        negate: false,
      })
    ).toBe(true);
  });

  test('matchFilePathPattern and file restriction rules evaluate against PR files', () => {
    expect(matchFilePathPattern('infra/prod/main.tf', 'infra/**')).toBe(true);
    expect(matchFilePathPattern('src/app.ts', 'infra/**')).toBe(false);

    const ev = evaluatePrRulesets({
      baseBranchRules: [
        {
          type: 'file_path_restriction',
          parameters: {
            restricted_file_paths: ['secrets/**'],
            ignored_file_paths: ['secrets/example.env'],
          },
        },
        {
          type: 'max_file_path_length',
          parameters: { max_file_path_length: 20 },
        },
        {
          type: 'file_extension_restriction',
          parameters: { restricted_file_extensions: ['.exe', 'pem'] },
        },
        { type: 'workflow_updates', parameters: {} },
        { type: 'max_file_size', parameters: { max_file_size: 5 } },
      ],
      files: [
        { filename: 'secrets/example.env' }, // ignored
        { filename: 'secrets/prod.key' }, // restricted path
        { filename: 'a/very/long/path/exceeding/limit.ts' }, // max path len
        { filename: 'bin/tool.pem' }, // restricted ext
        { filename: '.github/workflows/ci.yml' }, // workflow_updates
      ],
    });
    expect(ev.items.find((i) => i.id === 'file_path_restriction')?.status).toBe('fail');
    expect(ev.items.find((i) => i.id === 'max_file_path_length')?.status).toBe('fail');
    expect(ev.items.find((i) => i.id === 'file_extension_restriction')?.status).toBe('fail');
    expect(ev.items.find((i) => i.id === 'workflow_updates')?.status).toBe('fail');
    expect(ev.items.find((i) => i.id === 'max_file_size')?.status).toBe('info');
    expect(ev.hasBlockingViolation).toBe(true);
  });

  test('normalizes deployments, workflows, code scanning/quality/coverage, secret/license/copilot rules', () => {
    const raw = normalizeBranchRules([
      {
        type: 'REQUIRED_DEPLOYMENTS',
        parameters: { requiredDeploymentEnvironments: ['staging', 'prod'] },
      },
      {
        type: 'WORKFLOWS',
        parameters: { workflows: [{ path: '.github/workflows/sec.yml', repositoryId: 1 }] },
      },
      {
        type: 'CODE_SCANNING',
        parameters: {
          codeScanningTools: [
            { tool: 'CodeQL', alertsThreshold: 'errors', securityAlertsThreshold: 'high_or_higher' },
          ],
        },
      },
      { type: 'CODE_QUALITY', parameters: { severity: 'errors' } },
      { type: 'CODE_COVERAGE', parameters: { minimumCoverage: 80, maxCoverageDrop: 2 } },
      { type: 'SECRET_SCANNING', parameters: {} },
      { type: 'LICENSE_COMPLIANCE_SCANNING', parameters: {} },
      {
        type: 'COPILOT_CODE_REVIEW',
        parameters: { reviewOnPush: true, reviewDraftPullRequests: false },
      },
    ]);
    const summary = summarizeBranchRules(raw);
    expect(summary.requiredDeploymentEnvironments).toEqual(['staging', 'prod']);
    expect(summary.requiredWorkflows).toHaveLength(1);
    expect(summary.codeScanningTools[0].tool).toBe('CodeQL');
    expect(summary.codeQualitySeverity).toBe('errors');
    expect(summary.codeCoverage).toEqual({ minimumCoverage: 80, maxCoverageDrop: 2 });
    expect(summary.secretScanning).toBe(true);
    expect(summary.licenseComplianceScanning).toBe(true);
    expect(summary.copilotCodeReview).toEqual({
      reviewOnPush: true,
      reviewDraftPullRequests: false,
    });

    const head = summarizeHeadBranchRules([
      { type: 'DELETION', parameters: {} },
      { type: 'UPDATE', parameters: {} },
      { type: 'NON_FAST_FORWARD', parameters: {} },
    ]);
    expect(head.deletionRestricted).toBe(true);
    expect(head.updateRestricted).toBe(true);
    expect(head.nonFastForwardBlocked).toBe(true);
  });
});

describe('ruleset i18n coverage (en / ko / ja / zh_CN)', () => {
  const locales = ['en', 'ko', 'ja', 'zh_CN'] as const;
  const keys = [
    'merge_status_behind_headline',
    'merge_status_behind_helper',
    'merge_status_behind_helper_admin',
    'merge_status_queued_headline',
    'merge_status_queued_headline_pos',
    'merge_status_queued_helper',
    'merge_status_clean_queue_helper',
    'merge_status_disabled_rules_helper',
    'cta_merge_when_ready',
    'cta_remove_from_queue',
    'cta_update_branch_rebase',
    'rule_branch_behind',
    'rule_branch_behind_n',
    'rule_branch_up_to_date',
    'rule_checks_failing',
    'rule_reviews_required_n',
    'rule_threads_unresolved',
    'rule_linear_history',
    'rule_signatures_missing',
    'rule_lock_branch',
  ];

  test('every new key resolves non-empty in all 4 locales and differs en vs ko', () => {
    for (const k of keys) {
      for (const loc of locales) {
        const msg = formatMessage(k, loc, { count: 2, position: 1, names: 'ci', approved: 0 });
        expect(msg.length).toBeGreaterThan(0);
        expect(msg).not.toBe(k);
      }
      expect(formatMessage(k, 'ko')).not.toBe(formatMessage(k, 'en'));
    }
  });

  test('mergeBoxLocalizedCopy localizes behind, locked, and queued statuses', () => {
    const behind = buildMergeBoxStatus({
      state: 'open',
      mergeable: true,
      mergeableState: 'behind',
      behindBy: 1,
      allowMergeCommit: true,
    });
    expect(mergeBoxLocalizedCopy(behind, 'en').headline).toMatch(/out-of-date/i);
    expect(mergeBoxLocalizedCopy(behind, 'ko').headline).not.toBe(
      mergeBoxLocalizedCopy(behind, 'en').headline
    );

    const locked = buildMergeBoxStatus({
      state: 'open',
      mergeable: true,
      mergeableState: 'clean',
      baseBranchRules: [{ type: 'lock_branch', parameters: {} }],
      allowMergeCommit: true,
    });
    expect(mergeBoxLocalizedCopy(locked, 'en').helper).toMatch(/locked/i);
    expect(mergeBoxLocalizedCopy(locked, 'ko').helper).toContain('잠겨');

    const queued = buildMergeBoxStatus({
      state: 'open',
      isInMergeQueue: true,
      mergeQueueEntry: { position: 3 },
    });
    expect(mergeBoxLocalizedCopy(queued, 'en').headline).toContain('#3');
    expect(mergeBoxLocalizedCopy(queued, 'ko').headline).toContain('#3');
  });
});

describe('reviewer audit regression fixes', () => {
  test('unsettled checks slice does not falsely block CLEAN PR or synthesize pending rows', () => {
    const detail = {
      state: 'open',
      merged: false,
      mergeable: true,
      mergeableState: 'clean',
      _sideSettled: { checks: false, reviews: false },
      baseBranchRules: [
        {
          type: 'required_status_checks',
          parameters: {
            strict_required_status_checks_policy: false,
            required_status_checks: [{ context: 'ci/test' }],
          },
        },
        {
          type: 'pull_request',
          parameters: { required_approving_review_count: 1 },
        },
      ],
      checks: { state: 'unknown', totalCount: 0, statuses: [], checkRuns: [] },
      reviews: [],
      allowSquashMerge: true,
    };
    const ms = buildMergeBoxStatus(detail);
    expect(ms.kind).toBe('clean');
    expect(ms.canMerge).toBe(true);
    const ann = annotateChecksWithRequired(detail.checks, detail);
    expect(ann.statuses).toEqual([]);
  });

  test('Merge Queue + strict policy + behindBy > 0 stays enqueueable when GitHub says CLEAN', () => {
    const ms = buildMergeBoxStatus({
      state: 'open',
      merged: false,
      mergeable: true,
      mergeableState: 'clean',
      mergeStateStatus: 'CLEAN',
      behindBy: 4,
      isMergeQueueEnabled: true,
      baseBranchRules: [
        {
          type: 'required_status_checks',
          parameters: {
            strict_required_status_checks_policy: true,
            required_status_checks: [],
          },
        },
        { type: 'merge_queue', parameters: { merge_method: 'squash' } },
      ],
      allowSquashMerge: true,
    });
    expect(ms.kind).toBe('clean');
    expect(ms.useMergeQueue).toBe(true);
    expect(ms.canMerge).toBe(true);
  });

  test('REST fallback threads do not falsely block and paginated hasMore does not falsely pass', () => {
    const restFallback = buildMergeBoxStatus({
      state: 'open',
      merged: false,
      mergeable: true,
      mergeableState: 'clean',
      baseBranchRules: [{ type: 'required_review_thread_resolution', parameters: {} }],
      reviewThreads: [{ threadNodeId: 'rest-thread-10', resolved: false }],
      allowSquashMerge: true,
    });
    expect(restFallback.kind).toBe('clean');
    expect(restFallback.canMerge).toBe(true);

    const paginated = evaluatePrRulesets({
      mergeableState: 'blocked',
      baseBranchRules: [{ type: 'required_review_thread_resolution', parameters: {} }],
      reviewThreads: [{ threadNodeId: 'PRRT_1', resolved: true }],
      reviewThreadsMeta: { hasMore: true },
    });
    expect(
      paginated.items.find((i) => i.id === 'required_review_thread_resolution')?.status
    ).toBe('info');
  });

  test('integrationId-pinned required check ignores status with same name and catches failing check run', () => {
    const ev = evaluatePrRulesets({
      baseBranchRules: [
        {
          type: 'required_status_checks',
          parameters: {
            strict_required_status_checks_policy: false,
            required_status_checks: [{ context: 'build', integration_id: 42 }],
          },
        },
      ],
      checks: {
        state: 'failure',
        statuses: [{ context: 'build', state: 'success' }],
        checkRuns: [
          { id: 1, name: 'build', status: 'completed', conclusion: 'failure', appId: 42 },
        ],
      },
    });
    expect(ev.failingRequiredChecks).toEqual(['build']);
    expect(ev.hasBlockingViolation).toBe(true);
  });

  test('GraphQL mergeStateStatus=BLOCKED overrides stale REST mergeableState=clean', () => {
    const ms = buildMergeBoxStatus({
      state: 'open',
      merged: false,
      mergeable: true,
      mergeableState: 'clean',
      mergeStateStatus: 'BLOCKED',
      allowMergeCommit: true,
    });
    expect(ms.kind).toBe('blocked');
    expect(ms.canMerge).toBe(false);
  });

  test('bypass-aware viewerCanDeleteHeadRef/viewerCanUpdateBranch + update_allows_fetch_and_merge', () => {
    expect(
      shouldShowDeleteHeadBranch({
        merged: true,
        owner: 'o',
        repo: 'r',
        headRef: 'release/1.0',
        baseRef: 'main',
        viewerCanDeleteHeadRef: true,
        headBranchRules: [{ type: 'deletion', parameters: {} }],
      })
    ).toBe(true);

    expect(
      canUpdateBranch({
        state: 'open',
        behindBy: 2,
        viewerCanUpdateBranch: true,
        headBranchRules: [{ type: 'lock_branch', parameters: {} }],
      })
    ).toBe(true);

    expect(
      canUpdateBranch({
        state: 'open',
        behindBy: 2,
        headBranchRules: [
          { type: 'update', parameters: { update_allows_fetch_and_merge: true } },
        ],
      })
    ).toBe(true);
  });

  test('file restriction skips removed files for ext/len and checks previous_filename for workflow_updates', () => {
    const ev = evaluatePrRulesets({
      baseBranchRules: [
        { type: 'file_extension_restriction', parameters: { restricted_file_extensions: ['.exe'] } },
        { type: 'max_file_path_length', parameters: { max_file_path_length: 15 } },
        { type: 'workflow_updates', parameters: {} },
      ],
      files: [
        { filename: 'very/long/deleted/old-binary.exe', status: 'removed' },
        { filename: 'docs/old-ci.yml', previous_filename: '.github/workflows/ci.yml', status: 'renamed' },
      ],
    });
    expect(ev.items.find((i) => i.id === 'file_extension_restriction')).toBeUndefined();
    expect(ev.items.find((i) => i.id === 'max_file_path_length')).toBeUndefined();
    const wf = ev.items.find((i) => i.id === 'workflow_updates');
    expect(wf?.status).toBe('fail');
    expect(wf?.messageKey).toBe('rule_workflow_updates_fail_one');
    expect(formatMessage(wf!.messageKey, 'en')).toBe(
      '1 workflow file cannot be modified by this ruleset.'
    );
  });

  test('singular English grammar for count=1 rules', () => {
    expect(formatMessage('rule_branch_behind_one', 'en')).toContain('1 commit behind');
    expect(formatMessage('rule_checks_failing_one', 'en', { names: 'ci' })).toBe(
      '1 required status check failing (ci).'
    );
  });
});
