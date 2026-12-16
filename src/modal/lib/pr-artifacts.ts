/**
 * Pure domain helpers for GitHub Pull Request Artifacts (PR Artifacts tab).
 * Supports Markdown (`generic`, `plan`), `embedded_html`, and `link` artifacts,
 * commit association status, version history, sorting, and immutable updates.
 */

export type PrArtifactType = 'generic' | 'plan' | 'link' | 'embedded_html';

export type PrArtifactCommitStatus = 'current' | 'outdated' | 'unpinned';

export interface PrArtifactVersion {
  version: number;
  name: string;
  body: string;
  commitOid: string | null;
  actorLogin: string | null;
  actorAvatarUrl: string | null;
  createdAt: string;
}

export interface PrArtifact {
  id: number | string;
  number: number;
  type: PrArtifactType;
  name: string;
  body: string;
  bodyHtml: string | null;
  description: string;
  commitOid: string | null;
  creatorLogin: string | null;
  creatorAvatarUrl: string | null;
  updatedByLogin: string | null;
  createdAt: string;
  updatedAt: string;
  versions?: PrArtifactVersion[];
  hasNextPage?: boolean;
}

export function normalizeArtifactType(raw: unknown): PrArtifactType {
  const s = String(raw || '')
    .trim()
    .toLowerCase();
  if (s === 'embedded_html' || s === 'html') return 'embedded_html';
  if (s === 'plan') return 'plan';
  if (s === 'link') return 'link';
  return 'generic';
}

export function normalizeCommitOid(raw: unknown): string | null {
  const s = String(raw || '').trim();
  return s ? s : null;
}

export function shortCommitSha(sha: unknown): string {
  const s = String(sha || '').trim();
  return s ? s.slice(0, 7) : '';
}

export function mapPrArtifactVersion(raw: any): PrArtifactVersion | null {
  if (!raw || typeof raw !== 'object') return null;
  const version = Number(raw.version);
  if (!Number.isFinite(version) || version <= 0) return null;
  const actor = raw.actor && typeof raw.actor === 'object' ? raw.actor : null;
  return {
    version,
    name: String(raw.name || '').trim(),
    body: typeof raw.body === 'string' ? raw.body : '',
    commitOid: normalizeCommitOid(raw.commit_oid ?? raw.commitOid),
    actorLogin: actor?.login
      ? String(actor.login)
      : typeof raw.actorLogin === 'string' && raw.actorLogin
        ? raw.actorLogin
        : null,
    actorAvatarUrl: actor?.avatar_url
      ? String(actor.avatar_url)
      : typeof raw.actorAvatarUrl === 'string' && raw.actorAvatarUrl
        ? raw.actorAvatarUrl
        : null,
    createdAt: String(raw.created_at ?? raw.createdAt ?? ''),
  };
}

export function mapPrArtifact(raw: any): PrArtifact | null {
  if (!raw || typeof raw !== 'object') return null;
  const number = Number(raw.number ?? raw.artifact_number);
  const id = raw.id ?? (Number.isFinite(number) ? number : null);
  const name = String(raw.name || raw.title || '').trim();
  if (id == null || (!Number.isFinite(number) && !name)) return null;
  const creator =
    raw.creator && typeof raw.creator === 'object' ? raw.creator : null;
  const updatedBy =
    raw.updated_by_actor && typeof raw.updated_by_actor === 'object'
      ? raw.updated_by_actor
      : raw.updatedBy && typeof raw.updatedBy === 'object'
        ? raw.updatedBy
        : null;
  const versions = Array.isArray(raw.versions)
    ? (raw.versions
        .map(mapPrArtifactVersion)
        .filter(Boolean) as PrArtifactVersion[])
    : undefined;

  return {
    id,
    number: Number.isFinite(number) && number > 0 ? number : 0,
    type: normalizeArtifactType(raw.type ?? raw.content_type),
    name: name || (Number.isFinite(number) ? `artifact-${number}` : 'artifact'),
    body: typeof raw.body === 'string' ? raw.body : '',
    bodyHtml:
      typeof raw.body_html === 'string'
        ? raw.body_html
        : typeof raw.bodyHtml === 'string'
          ? raw.bodyHtml
          : null,
    description: typeof raw.description === 'string' ? raw.description : '',
    commitOid: normalizeCommitOid(raw.commit_oid ?? raw.commitOid),
    creatorLogin: creator?.login
      ? String(creator.login)
      : typeof raw.creatorLogin === 'string' && raw.creatorLogin
        ? raw.creatorLogin
        : null,
    creatorAvatarUrl: creator?.avatar_url
      ? String(creator.avatar_url)
      : typeof raw.creatorAvatarUrl === 'string' && raw.creatorAvatarUrl
        ? raw.creatorAvatarUrl
        : null,
    updatedByLogin: updatedBy?.login
      ? String(updatedBy.login)
      : typeof raw.updatedByLogin === 'string' && raw.updatedByLogin
        ? raw.updatedByLogin
        : null,
    createdAt: String(raw.created_at ?? raw.createdAt ?? ''),
    updatedAt: String(
      raw.updated_at ?? raw.updatedAt ?? raw.created_at ?? raw.createdAt ?? ''
    ),
    ...(versions ? { versions } : {}),
    ...(typeof raw.has_next_page === 'boolean'
      ? { hasNextPage: raw.has_next_page }
      : typeof raw.hasNextPage === 'boolean'
        ? { hasNextPage: raw.hasNextPage }
        : {}),
  };
}

export function mapPrArtifactsList(raw: unknown): PrArtifact[] {
  const arr = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as any).artifacts)
      ? (raw as any).artifacts
      : [];
  const out: PrArtifact[] = [];
  const seen = new Set<string>();
  for (const item of arr) {
    const mapped = mapPrArtifact(item);
    if (!mapped) continue;
    const key =
      mapped.number > 0 ? `n:${mapped.number}` : `id:${String(mapped.id)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(mapped);
  }
  return out;
}

export function artifactCommitStatus(
  artifact: Pick<PrArtifact, 'commitOid'> | null | undefined,
  headSha: unknown
): PrArtifactCommitStatus {
  const commit = normalizeCommitOid(artifact?.commitOid);
  if (!commit) return 'unpinned';
  const head = normalizeCommitOid(headSha);
  if (!head) return 'unpinned';
  return commit.toLowerCase() === head.toLowerCase() ? 'current' : 'outdated';
}

export function isArtifactHtml(
  artifact: Pick<PrArtifact, 'type'> | null | undefined
): boolean {
  return artifact?.type === 'embedded_html';
}

export function isArtifactLink(
  artifact: Pick<PrArtifact, 'type'> | null | undefined
): boolean {
  return artifact?.type === 'link';
}

export function isArtifactMarkdown(
  artifact: Pick<PrArtifact, 'type'> | null | undefined
): boolean {
  return artifact?.type === 'generic' || artifact?.type === 'plan';
}

/**
 * Extract a safe HTTP(S) URL from a `link` artifact body.
 * Blocks `javascript:`, `data:`, `vbscript:`, etc.
 */
export function extractArtifactLinkUrl(
  artifact: Pick<PrArtifact, 'type' | 'body'> | null | undefined
): string | null {
  if (!artifact || artifact.type !== 'link') return null;
  const raw = String(artifact.body || '').trim();
  if (!raw) return null;
  // Support bare URL or markdown `[label](url)`
  const md = raw.match(/\[[^\]]*\]\((https?:\/\/[^\s)]+)\)/i);
  const candidate = md ? md[1] : raw.split(/\s+/)[0];
  try {
    const u = new URL(candidate);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
  } catch {
    /* invalid URL */
  }
  return null;
}

export function buildGithubArtifactsUrl(
  owner: unknown,
  repo: unknown,
  number: unknown,
  htmlUrl?: unknown,
  webOrigin?: unknown
): string | null {
  const o = String(owner || '').trim();
  const r = String(repo || '').trim();
  const n = Number(number);
  let origin = 'https://github.com';
  for (const candidate of [htmlUrl, webOrigin]) {
    if (typeof candidate === 'string' && candidate.trim()) {
      try {
        const u = new URL(candidate.trim());
        if (u.protocol === 'https:' || u.protocol === 'http:') {
          origin = u.origin;
          break;
        }
      } catch {
        /* keep trying fallback */
      }
    }
  }
  if (!o || !r || !Number.isFinite(n) || n <= 0) return null;
  return `${origin}/${encodeURIComponent(o)}/${encodeURIComponent(r)}/pull/${n}/artifacts`;
}

/**
 * Order artifacts for the sidebar:
 * 1. Current-commit artifacts first (when headSha is known)
 * 2. Newest `updatedAt` first
 * 3. Stable tie-breaker by `number` ascending
 */
export function sortPrArtifacts(
  list: PrArtifact[] | null | undefined,
  headSha?: unknown
): PrArtifact[] {
  const arr = Array.isArray(list) ? list.slice() : [];
  if (arr.length <= 1) return arr;
  const rank = (a: PrArtifact) => {
    const st = artifactCommitStatus(a, headSha);
    if (st === 'current') return 0;
    if (st === 'unpinned') return 1;
    return 2;
  };
  return arr.sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    const ta = Date.parse(a.updatedAt || a.createdAt || '') || 0;
    const tb = Date.parse(b.updatedAt || b.createdAt || '') || 0;
    if (ta !== tb) return tb - ta;
    return (a.number || 0) - (b.number || 0);
  });
}

export function mergeArtifactDetail(
  list: PrArtifact[] | null | undefined,
  incoming: PrArtifact | null | undefined,
  opts?: { replaceVersions?: boolean }
): PrArtifact[] {
  const arr = Array.isArray(list) ? list.slice() : [];
  if (!incoming) return arr;
  const idx = arr.findIndex(
    (a) =>
      (incoming.number > 0 && a.number === incoming.number) ||
      (incoming.id != null && a.id === incoming.id) ||
      (incoming.name && a.name === incoming.name)
  );
  if (idx < 0) return [...arr, incoming];
  const prev = arr[idx];
  arr[idx] = {
    ...prev,
    ...incoming,
    versions: opts?.replaceVersions
      ? incoming.versions
      : (incoming.versions ?? prev.versions),
    hasNextPage: opts?.replaceVersions
      ? incoming.hasNextPage
      : (incoming.hasNextPage ?? prev.hasNextPage),
  };
  return arr;
}

export function removeArtifactByNumber(
  list: PrArtifact[] | null | undefined,
  artifactNumber: number
): PrArtifact[] {
  const arr = Array.isArray(list) ? list : [];
  const n = Number(artifactNumber);
  if (!Number.isFinite(n) || n <= 0) return arr.slice();
  return arr.filter((a) => a.number !== n);
}

/**
 * Plain searchable text for `⌘F` indexing.
 * Skips raw HTML tags on `embedded_html` so markup noise does not flood search hits.
 */
export function artifactSearchText(
  artifact: PrArtifact | null | undefined
): string {
  if (!artifact) return '';
  const parts = [artifact.name, artifact.description];
  if (artifact.type !== 'embedded_html' && artifact.body) {
    parts.push(artifact.body);
  }
  return parts.filter(Boolean).join('\n').trim();
}
