/**
 * Fetch feature unit: viewer
 */
import {
  apiGraphql,
  apiJson,
  apiSend,
  buildApiHeaders,
  decodeBase64Utf8,
  githubRestUrl,
  githubUserAssetUploadUrl,
  normalizeApiCtx,
} from './http';
import {
  mapViewerSubscription,
} from './mappers';

export async function fetchViewerViewedPaths(
  owner: any,
  repo: any,
  pullNumber: any,
  fetchImpl: any,
  token: any,
  opts: any = {}
) {
  const apiCtx = normalizeApiCtx(opts?.ctx);
  // No token: do not pretend "zero viewed" — callers must check pullRequestId.
  if (!token) {
    return { pullRequestId: null as any, viewedPaths: [] as any[], unauthorized: true };
  }
  const maxPages = Math.max(1, Math.min(20, Number(opts.maxPages) || 5));
  const viewed: string[] = [];
  let cursor: string | null = null;
  let pullRequestId: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const data = await apiGraphql(
      `query ViewerViewedFiles($owner:String!,$repo:String!,$number:Int!,$cursor:String) {
  repository(owner:$owner, name:$repo) {
    pullRequest(number:$number) {
      id
      files(first:100, after:$cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { path viewerViewedState }
      }
    }
  }
}`,
      {
        owner: String(owner || ''),
        repo: String(repo || ''),
        number: Number(pullNumber) || 0,
        cursor,
      },
      fetchImpl,
      token,
      apiCtx
    );
    const pr = data?.repository?.pullRequest;
    if (!pr) break;
    if (pr.id) pullRequestId = String(pr.id);
    const nodes = pr.files?.nodes || [];
    for (const n of nodes) {
      if (
        String(n?.viewerViewedState || '')
          .toUpperCase() === 'VIEWED' &&
        n?.path
      ) {
        viewed.push(String(n.path));
      }
    }
    if (!pr.files?.pageInfo?.hasNextPage) break;
    cursor = pr.files.pageInfo.endCursor || null;
    if (!cursor) break;
  }
  return { pullRequestId, viewedPaths: viewed };
}

export async function markFileAsViewed(
  pullRequestId: any,
  path: any,
  fetchImpl: any,
  token: any,
  ctx: any = null
) {
  ctx = normalizeApiCtx(ctx);
  const data = await apiGraphql(
    `mutation MarkFileAsViewed($input: MarkFileAsViewedInput!) {
  markFileAsViewed(input: $input) {
    pullRequest { id }
  }
}`,
    {
      input: {
        pullRequestId: String(pullRequestId || ''),
        path: String(path || ''),
      },
    },
    fetchImpl,
    token,
    ctx
  );
  return data;
}

export async function unmarkFileAsViewed(
  pullRequestId: any,
  path: any,
  fetchImpl: any,
  token: any,
  ctx: any = null
) {
  ctx = normalizeApiCtx(ctx);
  const data = await apiGraphql(
    `mutation UnmarkFileAsViewed($input: UnmarkFileAsViewedInput!) {
  unmarkFileAsViewed(input: $input) {
    pullRequest { id }
  }
}`,
    {
      input: {
        pullRequestId: String(pullRequestId || ''),
        path: String(path || ''),
      },
    },
    fetchImpl,
    token,
    ctx
  );
  return data;
}

/**
 * Resolve GraphQL node id for a pull request (PR_…).
 * Prefer REST `node_id` when available; otherwise look up via GraphQL.
 */
export async function resolvePullRequestNodeId(owner: any, repo: any, pullNumber: any, fetchImpl: any, token: any, nodeId: any = null, ctx: any = null) {
  ctx = normalizeApiCtx(ctx);
  if (nodeId) return String(nodeId);
  const n = Number(pullNumber);
  if (!token || !owner || !repo || !Number.isFinite(n) || n <= 0) return null;
  try {
    // Prefer REST node_id (cheap, same id GraphQL expects)
    const pr = await apiJson(
      githubRestUrl(`/repos/${owner}/${repo}/pulls/${n}`, ctx),
      fetchImpl,
      token
    );
    if (pr?.node_id) return String(pr.node_id);
  } catch {
    /* fall through */
  }
  try {
    const data = await apiGraphql(
      `query($owner:String!,$name:String!,$number:Int!){
  repository(owner:$owner, name:$name) {
    pullRequest(number:$number) { id }
  }
}`,
      { owner: String(owner), name: String(repo), number: n },
      fetchImpl,
      token,
      ctx
    );
    const id = data?.repository?.pullRequest?.id;
    return id ? String(id) : null;
  } catch {
    return null;
  }
}

/**
 * Map GraphQL SubscriptionState → app shape.
 * @param {string|null|undefined} state SUBSCRIBED | UNSUBSCRIBED | IGNORED
 */
export async function setIssueSubscription(
  owner: any,
  repo: any,
  issueNumber: any,
  { subscribed = true, ignored = false, nodeId = null }: any = {},
  fetchImpl: any,
  token: any,
  ctx: any = null
) {
  ctx = normalizeApiCtx(ctx);
  if (!token) throw new Error('GitHub PAT required for notifications');
  const id = await resolvePullRequestNodeId(
    owner,
    repo,
    issueNumber,
    fetchImpl,
    token,
    nodeId,
    ctx
  );
  if (!id) {
    throw new Error(
      'Could not resolve pull request id for subscription. Refresh and try again.'
    );
  }
  const state = ignored ? 'IGNORED' : subscribed ? 'SUBSCRIBED' : 'UNSUBSCRIBED';
  const data = await apiGraphql(
    `mutation($id:ID!,$state:SubscriptionState!){
  updateSubscription(input:{subscribableId:$id, state:$state}) {
    subscribable {
      ... on PullRequest { id viewerSubscription }
      ... on Issue { id viewerSubscription }
    }
  }
}`,
    { id: String(id), state },
    fetchImpl,
    token,
    ctx
  );
  const vs = data?.updateSubscription?.subscribable?.viewerSubscription;
  return mapViewerSubscription(vs);
}

/** Unsubscribe from PR notifications (GraphQL state UNSUBSCRIBED). */
export async function deleteIssueSubscription(
  owner: any,
  repo: any,
  issueNumber: any,
  fetchImpl: any,
  token: any,
  nodeId: any = null,
  ctx: any = null
) {
  return setIssueSubscription(
    owner,
    repo,
    issueNumber,
    { subscribed: false, ignored: false, nodeId },
    fetchImpl,
    token,
    ctx
  );
}

const PR_SUBSCRIPTION_AND_RULES_GQL = `query($id:ID!){
  node(id:$id) {
    ... on PullRequest {
      viewerSubscription
      viewerCanSubscribe
      mergeStateStatus
      mergeable
      reviewDecision
      viewerCanMergeAsAdmin
      viewerCanUpdateBranch
      viewerCanDeleteHeadRef
      isMergeQueueEnabled
      isInMergeQueue
      canBeRebased
      mergeQueueEntry {
        id
        state
        position
        estimatedTimeToMerge
      }
      mergeQueue {
        configuration {
          mergeMethod
          mergingStrategy
        }
      }
      autoMergeRequest {
        mergeMethod
        enabledBy { login }
      }
      baseRef {
        name
        refUpdateRule {
          requiredApprovingReviewCount
          requiresCodeOwnerReviews
          requiresConversationResolution
          requiresLinearHistory
          requiresSignatures
          requiredStatusCheckContexts
          allowsDeletions
          allowsForcePushes
        }
        rules(first: 50) {
          nodes {
            type
            parameters {
              ... on PullRequestParameters {
                allowedMergeMethods
                dismissStaleReviewsOnPush
                requireCodeOwnerReview
                requireExtraApprovalForUnattributedChanges
                requireLastPushApproval
                requiredApprovingReviewCount
                requiredReviewThreadResolution
              }
              ... on RequiredStatusChecksParameters {
                strictRequiredStatusChecksPolicy
                doNotEnforceOnCreate
                requiredStatusChecks {
                  context
                  integrationId
                }
              }
              ... on MergeQueueParameters {
                mergeMethod
                groupingStrategy
                maxEntriesToBuild
                maxEntriesToMerge
                minEntriesToMerge
                minEntriesToMergeWaitMinutes
                checkResponseTimeoutMinutes
              }
              ... on RequiredDeploymentsParameters {
                requiredDeploymentEnvironments
              }
              ... on CodeScanningParameters {
                codeScanningTools {
                  tool
                  alertsThreshold
                  securityAlertsThreshold
                }
              }
              ... on CodeQualityParameters {
                severity
              }
              ... on CodeCoverageParameters {
                minimumCoverage
                maxCoverageDrop
              }
              ... on WorkflowsParameters {
                workflows {
                  path
                  repositoryId
                  ref
                }
              }
              ... on CommitMessagePatternParameters {
                name
                operator
                pattern
                negate
              }
              ... on CommitAuthorEmailPatternParameters {
                name
                operator
                pattern
                negate
              }
              ... on CommitterEmailPatternParameters {
                name
                operator
                pattern
                negate
              }
              ... on BranchNamePatternParameters {
                name
                operator
                pattern
                negate
              }
              ... on FilePathRestrictionParameters {
                restrictedFilePaths
                ignoredFilePaths
              }
              ... on MaxFilePathLengthParameters {
                maxFilePathLength
              }
              ... on FileExtensionRestrictionParameters {
                restrictedFileExtensions
              }
              ... on MaxFileSizeParameters {
                maxFileSize
              }
              ... on CopilotCodeReviewParameters {
                reviewOnPush
                reviewDraftPullRequests
              }
            }
          }
        }
      }
      headRef {
        name
        rules(first: 20) {
          nodes {
            type
            parameters {
              ... on BranchNamePatternParameters {
                name
                operator
                pattern
                negate
              }
            }
          }
        }
      }
    }
    ... on Issue { viewerSubscription viewerCanSubscribe }
  }
}`;

const PR_SUBSCRIPTION_FALLBACK_GQL = `query($id:ID!){
  node(id:$id) {
    ... on PullRequest {
      viewerSubscription
      viewerCanSubscribe
      mergeStateStatus
      mergeable
      reviewDecision
      viewerCanMergeAsAdmin
      viewerCanUpdateBranch
      viewerCanDeleteHeadRef
    }
    ... on Issue { viewerSubscription viewerCanSubscribe }
  }
}`;

function mapSubscriptionNode(node: any, hasRulesQuery: boolean) {
  if (!node || typeof node !== 'object') return null;
  const vs = node?.viewerSubscription;
  const base = vs
    ? mapViewerSubscription(vs)
    : { subscribed: null as any, viewerSubscription: null as any };
  const extras: Record<string, any> = {};
  if (node?.mergeStateStatus) {
    extras.mergeStateStatus = String(node.mergeStateStatus || '') || null;
  }
  if (node?.mergeable) {
    extras.mergeable = String(node.mergeable || '') || null;
  }
  if (node?.reviewDecision !== undefined) {
    extras.reviewDecision = node.reviewDecision ? String(node.reviewDecision) : null;
  }
  if (typeof node?.viewerCanMergeAsAdmin === 'boolean') {
    extras.viewerCanMergeAsAdmin = node.viewerCanMergeAsAdmin;
  }
  if (typeof node?.viewerCanUpdateBranch === 'boolean') {
    extras.viewerCanUpdateBranch = node.viewerCanUpdateBranch;
  }
  if (typeof node?.viewerCanDeleteHeadRef === 'boolean') {
    extras.viewerCanDeleteHeadRef = node.viewerCanDeleteHeadRef;
  }
  if (typeof node?.isMergeQueueEnabled === 'boolean') {
    extras.isMergeQueueEnabled = node.isMergeQueueEnabled;
  }
  if (typeof node?.isInMergeQueue === 'boolean') {
    extras.isInMergeQueue = node.isInMergeQueue;
  }
  if (typeof node?.canBeRebased === 'boolean') {
    extras.canBeRebased = node.canBeRebased;
  }
  if (node?.mergeQueueEntry !== undefined) {
    const e = node.mergeQueueEntry;
    extras.mergeQueueEntry = e
      ? {
          id: e.id || null,
          state: e.state || null,
          position: e.position != null ? Number(e.position) : null,
          estimatedTimeToMerge:
            e.estimatedTimeToMerge != null ? Number(e.estimatedTimeToMerge) : null,
        }
      : null;
  }
  if (node?.mergeQueue?.configuration) {
    const cfg = node.mergeQueue.configuration;
    extras.mergeQueueConfig = {
      mergeMethod: cfg.mergeMethod ? String(cfg.mergeMethod).toLowerCase() : null,
      mergingStrategy: cfg.mergingStrategy ? String(cfg.mergingStrategy) : null,
    };
  }
  if (node?.autoMergeRequest !== undefined) {
    const am = node.autoMergeRequest;
    extras.autoMergeRequest = am
      ? {
          mergeMethod: am.mergeMethod ? String(am.mergeMethod).toLowerCase() : null,
          enabledBy: am.enabledBy?.login || null,
        }
      : null;
  }
  if (hasRulesQuery) {
    if (Array.isArray(node?.baseRef?.rules?.nodes)) {
      extras.baseBranchRules = node.baseRef.rules.nodes;
    }
    if (node?.baseRef?.refUpdateRule !== undefined) {
      extras.baseRefUpdateRule = node.baseRef.refUpdateRule || null;
    }
    if (Array.isArray(node?.headRef?.rules?.nodes)) {
      extras.headBranchRules = node.headRef.rules.nodes;
    }
  }
  if (!vs && Object.keys(extras).length === 0) return null;
  return { ...base, ...extras };
}

/**
 * REST fallback: GET /repos/{owner}/{repo}/rules/branches/{branch}
 * Returns active repo + org ruleset rules targeting `branch` (requires only Metadata read).
 */
export async function fetchBranchRulesRest(
  owner: any,
  repo: any,
  branch: any,
  fetchImpl: any,
  token: any = null,
  ctx: any = null
): Promise<any[] | null> {
  ctx = normalizeApiCtx(ctx);
  const o = String(owner || '').trim();
  const r = String(repo || '').trim();
  const b = String(branch || '')
    .trim()
    .replace(/^refs\/heads\//, '');
  if (!o || !r || !b) return null;
  const branchPath = b
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  try {
    const data = await apiJson(
      githubRestUrl(
        `/repos/${encodeURIComponent(o)}/${encodeURIComponent(r)}/rules/branches/${branchPath}?per_page=100`,
        ctx
      ),
      fetchImpl,
      token
    );
    return Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

/**
 * Read viewer subscription, merge state, ruleset bypass/update/delete permissions,
 * merge queue state, and active branch rulesets for a PR (single GraphQL query, cost=1).
 * Falls back gracefully on older GHES schemas.
 */
export async function fetchPullRequestSubscription(owner: any, repo: any, pullNumber: any, fetchImpl: any, token: any, nodeId: any = null, ctx: any = null) {
  ctx = normalizeApiCtx(ctx);
  if (!token) return null;
  try {
    const id = await resolvePullRequestNodeId(
      owner,
      repo,
      pullNumber,
      fetchImpl,
      token,
      nodeId,
      ctx
    );
    if (!id) return null;
    try {
      const data = await apiGraphql(
        PR_SUBSCRIPTION_AND_RULES_GQL,
        { id: String(id) },
        fetchImpl,
        token,
        ctx
      );
      return mapSubscriptionNode(data?.node || null, true);
    } catch (richErr: any) {
      if (
        richErr?.name === 'AbortError' ||
        /aborted|AbortError/i.test(String(richErr?.message || ''))
      ) {
        throw richErr;
      }
      // Graceful fallback for older GHES schemas missing newer RuleParameters types
      const data = await apiGraphql(
        PR_SUBSCRIPTION_FALLBACK_GQL,
        { id: String(id) },
        fetchImpl,
        token,
        ctx
      );
      return mapSubscriptionNode(data?.node || null, false);
    }
  } catch {
    return null;
  }
}

export async function uploadRepoFile(
  owner: any,
  repo: any,
  { path, contentBase64, message, branch }: any,
  fetchImpl: any,
  token: any
, ctx: any = null) {
  ctx = normalizeApiCtx(ctx);
  if (!path || !contentBase64) throw new Error('path and contentBase64 required');
  const encPath = String(path)
    .split('/')
    .map(encodeURIComponent)
    .join('/');
  // Try GET existing sha (overwrite path)
  let sha;
  try {
    const meta = await apiJson(
      githubRestUrl(
        `/repos/${owner}/${repo}/contents/${encPath}${
          branch ? `?ref=${encodeURIComponent(branch)}` : ''
        }`
      , ctx),
      fetchImpl,
      token
    );
    sha = meta?.sha;
  } catch {
    sha = undefined;
  }
  const body: any = {
    message: message || `Upload ${path}`,
    content: String(contentBase64).replace(/\s+/g, ''),
  };
  if (branch) body.branch = branch;
  if (sha) body.sha = sha;
  const result = await apiSend(
    githubRestUrl(`/repos/${owner}/${repo}/contents/${encPath}`, ctx),
    fetchImpl,
    token,
    { method: 'PUT', body }
  );
  const content = result?.content || result;
  return {
    downloadUrl: content?.download_url || content?.html_url || '',
    htmlUrl: content?.html_url || content?.download_url || '',
    path: content?.path || path,
    sha: content?.sha || '',
  };
}

const USER_ASSET_MIME_TO_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
};

const USER_ASSET_EXT_TO_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
};

const repoNumericIdCache = new Map<string, number>();

export function clearRepoNumericIdCache() {
  repoNumericIdCache.clear();
}

function setRepoNumericIdCache(cacheKey: string, repoId: number) {
  if (!cacheKey || !Number.isFinite(repoId) || repoId <= 0) return;
  if (repoNumericIdCache.has(cacheKey)) {
    repoNumericIdCache.delete(cacheKey);
  } else if (repoNumericIdCache.size >= 256) {
    const oldest = repoNumericIdCache.keys().next().value;
    if (oldest != null) repoNumericIdCache.delete(oldest);
  }
  repoNumericIdCache.set(cacheKey, repoId);
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const clean = String(b64 || '').replace(/\s+/g, '');
  if (typeof atob === 'function') {
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const Buf = (globalThis as any).Buffer;
  if (typeof Buf?.from === 'function') {
    const buf = Buf.from(clean, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  throw new Error('Base64 decoder unavailable');
}

function normalizeUserAssetMeta(rawName: any, rawType: any): { name: string; contentType: string } | null {
  const baseName = String(rawName || '').trim().replace(/^.*[/\\]/, '');
  const extMatch = baseName.toLowerCase().match(/(\.[a-z0-9]+)$/);
  const ext = extMatch ? extMatch[1] : '';
  const typeLower = String(rawType || '').trim().toLowerCase().split(';')[0].trim();

  const contentType = USER_ASSET_MIME_TO_EXT[typeLower]
    ? typeLower
    : ext && USER_ASSET_EXT_TO_MIME[ext]
      ? USER_ASSET_EXT_TO_MIME[ext]
      : '';
  if (!contentType) return null;

  // Ensure filename carries a non-empty stem and matching extension so
  // uploads.github.com does not reject clipboard or stemless dotfile names.
  const expectedExt = USER_ASSET_MIME_TO_EXT[contentType];
  const stem = (ext ? baseName.slice(0, -ext.length) : baseName).trim() || 'attachment';
  const safeExt = ext && USER_ASSET_EXT_TO_MIME[ext] === contentType ? ext : expectedExt;
  return { name: `${stem}${safeExt}`, contentType };
}

/**
 * Upload an image or video directly to GitHub's user-attachments endpoint
 * (`POST https://uploads.github.com/user-attachments/assets`), matching
 * GitHub CLI (`gh` v2.99+) behavior: single token-authenticated request,
 * no page cookies or HTML CSRF scraping required.
 *
 * Supported on github.com and GitHub Enterprise Cloud (*.ghe.com) when the
 * token has write/push access to the target repository.
 * @returns {Promise<{ url: string }>}
 */
export async function uploadCommentAttachment(
  owner: any,
  repo: any,
  { name, contentType, contentBase64, repositoryId, signal }: any,
  fetchImpl: any,
  token: any,
  ctx: any = null
) {
  ctx = normalizeApiCtx(ctx);
  if (!token) {
    const err: any = new Error('GitHub PAT required to upload comment attachments');
    err.status = 401;
    throw err;
  }
  const uploadBase = githubUserAssetUploadUrl(ctx);
  if (!uploadBase) {
    const err: any = new Error('Direct user-attachments upload is not supported on GitHub Enterprise Server');
    err.status = 404;
    err.unsupported = true;
    throw err;
  }
  if (!contentBase64) {
    const err: any = new Error('contentBase64 required');
    err.status = 400;
    throw err;
  }
  const meta = normalizeUserAssetMeta(name, contentType);
  if (!meta) {
    const err: any = new Error(`Unsupported attachment media type: ${contentType || name || 'unknown'}`);
    err.status = 422;
    err.unsupported = true;
    throw err;
  }

  let repoId = Number(repositoryId);
  const o = String(owner || '').trim();
  const r = String(repo || '').trim();
  const hostKey = String(ctx.webHost || 'github.com').trim().toLowerCase();
  const cacheKey = `${hostKey}:${o.toLowerCase()}/${r.toLowerCase()}`;
  if (!Number.isFinite(repoId) || repoId <= 0) {
    const cached = repoNumericIdCache.get(cacheKey);
    if (cached && cached > 0) {
      repoId = cached;
    } else {
      if (!o || !r) {
        const err: any = new Error('owner and repo required to resolve repository_id');
        err.status = 400;
        throw err;
      }
      const repoInfo = await apiJson(
        githubRestUrl(`/repos/${encodeURIComponent(o)}/${encodeURIComponent(r)}`, ctx),
        fetchImpl,
        token
      );
      repoId = Number(repoInfo?.id);
      if (Number.isFinite(repoId) && repoId > 0) {
        setRepoNumericIdCache(cacheKey, repoId);
      }
    }
  } else if (o && r) {
    setRepoNumericIdCache(cacheKey, repoId);
  }
  if (!Number.isFinite(repoId) || repoId <= 0) {
    const err: any = new Error('Could not resolve numeric repository_id for attachment upload');
    err.status = 404;
    throw err;
  }

  const bytes = decodeBase64ToBytes(contentBase64);
  const query = new URLSearchParams({
    name: meta.name,
    content_type: meta.contentType,
    repository_id: String(Math.trunc(repoId)),
  });
  const url = `${uploadBase}?${query.toString()}`;
  const headers: Record<string, string> = {
    ...buildApiHeaders(token),
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/octet-stream',
  };
  const init: any = {
    method: 'POST',
    headers,
    body: bytes,
  };
  if (signal) init.signal = signal;
  const res = await fetchImpl(url, init);
  if (!res.ok) {
    if (res.status === 404) {
      repoNumericIdCache.delete(cacheKey);
    }
    let msg = `GitHub attachment upload failed (${res.status})`;
    try {
      const body = await res.json();
      if (body?.message) msg = `${msg}: ${body.message}`;
    } catch {
      /* ignore non-JSON body */
    }
    const err: any = new Error(msg);
    err.status = res.status;
    throw err;
  }
  const data = await res.json().catch((): any => null);
  const assetUrl = String(data?.url || '').trim();
  const expectedHost = hostKey.replace(/^(?:api|uploads)\./, '') || 'github.com';
  let validAsset = false;
  try {
    const parsed = new URL(assetUrl);
    validAsset =
      parsed.protocol === 'https:' &&
      parsed.hostname.toLowerCase() === expectedHost &&
      /^\/user-attachments\/assets\/[A-Za-z0-9-]+$/.test(parsed.pathname);
  } catch {
    validAsset = false;
  }
  if (!validAsset) {
    const err: any = new Error('GitHub returned an invalid user-attachment URL');
    err.status = 502;
    throw err;
  }
  return { url: assetUrl };
}

/**
 * Fetch a file's text content at a ref (branch or SHA).
 * @returns {{ path: string, ref: string, text: string, sha: string, size: number }}
 */
export async function getRepoFileText(owner: any, repo: any, { path, ref }: any, fetchImpl: any, token: any, ctx: any = null) {
  ctx = normalizeApiCtx(ctx);
  if (!path) throw new Error('path required');
  const rev = ref || 'HEAD';
  const encPath = String(path)
    .split('/')
    .map(encodeURIComponent)
    .join('/');
  const meta = await apiJson(
    githubRestUrl(`/repos/${owner}/${repo}/contents/${encPath}?ref=${encodeURIComponent(rev)}`, ctx),
    fetchImpl,
    token
  );
  if (meta?.type && meta.type !== 'file') {
    throw new Error(`Not a file: ${path}`);
  }
  // Large files may omit content and only provide download_url
  let raw = '';
  if (meta?.content && meta?.encoding === 'base64') {
    raw = decodeBase64Utf8(String(meta.content).replace(/\n/g, ''));
  } else if (meta?.download_url) {
    const res = await fetchImpl(meta.download_url, {
      headers: buildApiHeaders(token),
    });
    if (!res.ok) {
      const err = new Error(`GitHub download ${res.status}: ${res.statusText}`);
      err.status = res.status;
      throw err;
    }
    raw = await res.text();
  } else if (meta?.content) {
    raw = decodeBase64Utf8(String(meta.content).replace(/\n/g, ''));
  }
  return {
    path: meta?.path || path,
    ref: rev,
    text: raw,
    sha: meta?.sha || '',
    size: Number(meta?.size) || raw.length,
  };
}

export async function applyReviewSuggestion(
  owner: any,
  repo: any,
  { path, headRef, startLine, endLine, suggestion, message }: any,
  fetchImpl: any,
  token: any
, ctx: any = null) {
  ctx = normalizeApiCtx(ctx);
  const ref = headRef || 'HEAD';
  const file = await getRepoFileText(
    owner,
    repo,
    { path, ref },
    fetchImpl,
    token,
    ctx
  );
  const raw = file.text || '';
  let applyFn = null;
  try {
    let mod =
      typeof globalThis !== 'undefined' ? (globalThis as any).PRModalPrEditApi : null;
    if (!mod && typeof require === 'function') {
      try {
        mod = require('./modal/pure/pr-edit-api.js');
      } catch {
        mod = null;
      }
    }
    applyFn = mod?.applySuggestionToFileContent;
  } catch {
    applyFn = null;
  }
  if (!applyFn) throw new Error('applySuggestionToFileContent unavailable');
  const next = applyFn(raw, {
    startLine,
    endLine,
    suggestion,
  });
  // base64 encode
  let contentB64;
  if (typeof Buffer !== 'undefined') {
    contentB64 = Buffer.from(next, 'utf8').toString('base64');
  } else {
    contentB64 = btoa(unescape(encodeURIComponent(next)));
  }
  return apiSend(
    githubRestUrl(`/repos/${owner}/${repo}/contents/${path
      .split('/')
      .map(encodeURIComponent)
      .join('/')}`, ctx),
    fetchImpl,
    token,
    {
      method: 'PUT',
      body: {
        message: message || `Apply suggestion to ${path}`,
        content: contentB64,
        branch: ref,
        sha: file.sha,
      },
    }
  );
}

/**
 * Current authenticated user (for "delete own" gating).
 */
export async function fetchViewerLogin(fetchImpl: any, token: any, ctx: any = null) {
  ctx = normalizeApiCtx(ctx);
  if (!token) return null;
  try {
    const me = await apiJson(githubRestUrl('/user', ctx), fetchImpl, token);
    return me?.login || null;
  } catch {
    return null;
  }
}

/** Stable account identity for plugin-level own-author comparisons. */
export async function fetchViewerIdentity(fetchImpl: any, token: any, ctx: any = null) {
  if (!token) return null;
  try {
    const me = await apiJson(githubRestUrl('/user', normalizeApiCtx(ctx)), fetchImpl, token);
    return me?.id && me?.login ? { id: me.id, login: me.login } : null;
  } catch { return null; }
}

/**
 * Map GitHub file list (+ optional gitattributes) to modal file rows with collapse hints.
 * @param {Array} files raw API file objects
 * @param {string} [gitattributesText]
 */
