/**
 * GitHub Pull Request Artifacts REST API client (list, detail+versions, put, patch, delete).
 * Gracefully degrades to `[]` when the repo/host does not support PR Artifacts (404/403/410/501).
 */
import { apiJson, apiSend, githubRestUrl, normalizeApiCtx } from './http';
import {
  mapPrArtifact,
  mapPrArtifactsList,
  mapPrArtifactVersion,
  normalizeArtifactType,
} from '../modal/lib/pr-artifacts';

function isAbortErr(err: any): boolean {
  return (
    err?.name === 'AbortError' ||
    /aborted|AbortError/i.test(String(err?.message || ''))
  );
}

function isUnsupportedStatus(err: any): boolean {
  const s = Number(err?.status);
  return s === 404 || s === 403 || s === 410 || s === 501;
}

/**
 * List pull request artifacts (all commits by default so outdated ones stay visible with a badge).
 * Returns `[]` on unsupported hosts / missing preview / missing auth so PR open never errors.
 */
export async function fetchPrArtifacts(
  owner: any,
  repo: any,
  number: any,
  fetchImpl: any,
  token: any = null,
  ctx: any = null
) {
  ctx = normalizeApiCtx(ctx);
  const o = String(owner || '').trim();
  const r = String(repo || '').trim();
  const n = Number(number);
  if (!o || !r || !Number.isFinite(n) || n <= 0) return [];
  // Endpoint requires authentication even on public repos.
  if (!token) return [];
  const url = githubRestUrl(
    `/repos/${encodeURIComponent(o)}/${encodeURIComponent(r)}/pulls/${n}/artifacts?commit_oid=all&per_page=100`,
    ctx
  );
  try {
    const data = await apiJson(url, fetchImpl, token, {
      cache: 'no-store' as RequestCache,
    });
    return mapPrArtifactsList(data);
  } catch (err) {
    if (isAbortErr(err)) throw err;
    if (isUnsupportedStatus(err)) return [];
    throw err;
  }
}

/**
 * Fetch a single pull request artifact together with its retained version history.
 */
export async function fetchPrArtifactDetail(
  owner: any,
  repo: any,
  number: any,
  artifactIdOrNumber: any,
  fetchImpl: any,
  token: any = null,
  ctx: any = null
) {
  ctx = normalizeApiCtx(ctx);
  const o = String(owner || '').trim();
  const r = String(repo || '').trim();
  const n = Number(number);
  const id = String(artifactIdOrNumber ?? '').trim();
  if (!o || !r || !Number.isFinite(n) || n <= 0 || !id) {
    throw new Error('owner, repo, number, and artifact identifier are required');
  }
  const url = githubRestUrl(
    `/repos/${encodeURIComponent(o)}/${encodeURIComponent(r)}/pulls/${n}/artifacts/${encodeURIComponent(id)}`,
    ctx
  );
  const data = await apiJson(url, fetchImpl, token, {
    cache: 'no-store' as RequestCache,
  });
  const rawArt = data?.artifact && typeof data.artifact === 'object' ? data.artifact : data;
  const versions = Array.isArray(data?.versions)
    ? data.versions.map(mapPrArtifactVersion).filter(Boolean)
    : [];
  const mapped = mapPrArtifact({
    ...rawArt,
    versions,
    has_next_page: Boolean(data?.has_next_page),
  });
  return {
    artifact: mapped,
    versions,
    hasNextPage: Boolean(data?.has_next_page),
  };
}

/**
 * Create or update a pull request artifact by name (`PUT`).
 */
export async function putPrArtifact(
  owner: any,
  repo: any,
  number: any,
  payload: { name?: unknown; body?: unknown; type?: unknown; commitOid?: unknown } = {},
  fetchImpl: any,
  token: any = null,
  ctx: any = null
) {
  ctx = normalizeApiCtx(ctx);
  const o = String(owner || '').trim();
  const r = String(repo || '').trim();
  const n = Number(number);
  const name = String(payload?.name || '').trim();
  const body = typeof payload?.body === 'string' ? payload.body : '';
  if (!o || !r || !Number.isFinite(n) || n <= 0 || !name) {
    throw new Error('owner, repo, number, and artifact name are required');
  }
  if (name === '.' || name === '..') {
    throw new Error('Artifact name cannot be "." or ".."');
  }
  if (!body.trim()) {
    throw new Error('Artifact body is required');
  }
  const type = normalizeArtifactType(payload?.type);
  const reqBody: Record<string, any> = {
    body,
    type: type === 'embedded_html' ? 'embedded_html' : 'generic',
  };
  const commitOid = String(payload?.commitOid || '').trim();
  if (commitOid) reqBody.commit_oid = commitOid;

  const url = githubRestUrl(
    `/repos/${encodeURIComponent(o)}/${encodeURIComponent(r)}/pulls/${n}/artifacts/${encodeURIComponent(name)}`,
    ctx
  );
  const res = await apiSend(url, fetchImpl, token, {
    method: 'PUT',
    body: reqBody,
  });
  const rawArt = res?.artifact && typeof res.artifact === 'object' ? res.artifact : res;
  return mapPrArtifact(rawArt);
}

/**
 * Update an existing pull request artifact by artifact number (`PATCH`).
 */
export async function patchPrArtifact(
  owner: any,
  repo: any,
  number: any,
  artifactNumber: any,
  payload: { body?: unknown; commitOid?: unknown; name?: unknown } = {},
  fetchImpl: any,
  token: any = null,
  ctx: any = null
) {
  ctx = normalizeApiCtx(ctx);
  const o = String(owner || '').trim();
  const r = String(repo || '').trim();
  const n = Number(number);
  const artNum = Number(artifactNumber);
  if (!o || !r || !Number.isFinite(n) || n <= 0 || !Number.isFinite(artNum) || artNum <= 0) {
    throw new Error('owner, repo, number, and artifactNumber are required');
  }
  const reqBody: Record<string, any> = {};
  if (typeof payload?.body === 'string') reqBody.body = payload.body;
  const name = String(payload?.name || '').trim();
  if (name) reqBody.name = name;
  const commitOid = String(payload?.commitOid || '').trim();
  if (commitOid) reqBody.commit_oid = commitOid;
  if (!Object.keys(reqBody).length) {
    throw new Error('At least one field (body, name, commitOid) is required');
  }

  const url = githubRestUrl(
    `/repos/${encodeURIComponent(o)}/${encodeURIComponent(r)}/pulls/${n}/artifacts/${artNum}`,
    ctx
  );
  const res = await apiSend(url, fetchImpl, token, {
    method: 'PATCH',
    body: reqBody,
  });
  const rawArt = res?.artifact && typeof res.artifact === 'object' ? res.artifact : res;
  return mapPrArtifact(rawArt);
}

/**
 * Delete a pull request artifact by artifact number (`DELETE`).
 */
export async function deletePrArtifact(
  owner: any,
  repo: any,
  number: any,
  artifactNumber: any,
  fetchImpl: any,
  token: any = null,
  ctx: any = null
) {
  ctx = normalizeApiCtx(ctx);
  const o = String(owner || '').trim();
  const r = String(repo || '').trim();
  const n = Number(number);
  const artNum = Number(artifactNumber);
  if (!o || !r || !Number.isFinite(n) || n <= 0 || !Number.isFinite(artNum) || artNum <= 0) {
    throw new Error('owner, repo, number, and artifactNumber are required');
  }
  const url = githubRestUrl(
    `/repos/${encodeURIComponent(o)}/${encodeURIComponent(r)}/pulls/${n}/artifacts/${artNum}`,
    ctx
  );
  await apiSend(url, fetchImpl, token, { method: 'DELETE' });
  return { deleted: true, number: artNum };
}
