/**
 * GitHub API rate-limit parse / gate helpers (pure, no DOM).
 * Resources: core (REST), graphql, search.
 */

export type RateResource = 'core' | 'graphql' | 'search';

export type RateLimitSnapshot = {
  resource: RateResource;
  limit: number | null;
  remaining: number | null;
  used: number | null;
  /** Unix epoch **seconds** (GitHub header form). */
  reset: number | null;
  /** Wall-clock ms when this snapshot was recorded. */
  updatedAt: number;
};

export type RateLimitDisabledUntil = {
  core: number;
  graphql: number;
  search: number;
};

export type RateLimitHostBucket = {
  disabledUntil: RateLimitDisabledUntil;
  snapshots: {
    core: RateLimitSnapshot | null;
    graphql: RateLimitSnapshot | null;
    search: RateLimitSnapshot | null;
  };
};

export type RateLimitState = RateLimitHostBucket & {
  /** Per-host buckets for non-github.com (Enterprise) hosts. */
  byHost?: Record<string, RateLimitHostBucket>;
};

export const DEFAULT_RATE_LIMIT_HOST = 'github.com';

export const RATE_LIMIT_RESOURCES: readonly RateResource[] = [
  'core',
  'graphql',
  'search',
] as const;

function emptyHostBucket(): RateLimitHostBucket {
  return {
    disabledUntil: { core: 0, graphql: 0, search: 0 },
    snapshots: { core: null, graphql: null, search: null },
  };
}

export function normalizeRateLimitHost(raw: unknown): string {
  const s = String(raw || '')
    .trim()
    .toLowerCase();
  if (!s || s === 'api.github.com' || s === 'github.com' || s === 'uploads.github.com') {
    return DEFAULT_RATE_LIMIT_HOST;
  }
  if (/^(?:api|uploads)\.[^.]+\.ghe\.com$/.test(s)) {
    return s.replace(/^(?:api|uploads)\./, '');
  }
  return s;
}

/**
 * Extract canonical host key from a GitHub REST/GraphQL URL.
 * api.github.com / github.com → 'github.com'; GHE URLs → their hostname.
 */
export function extractRateLimitHost(url: unknown): string {
  const u = String(url || '').trim();
  if (!u || !u.includes('://')) return DEFAULT_RATE_LIMIT_HOST;
  try {
    return normalizeRateLimitHost(new URL(u).hostname);
  } catch {
    return DEFAULT_RATE_LIMIT_HOST;
  }
}

export function emptyRateLimitState(): RateLimitState {
  return emptyHostBucket();
}

function normalizeHostBucket(raw: unknown): RateLimitHostBucket {
  const base = emptyHostBucket();
  if (!raw || typeof raw !== 'object') return base;
  const src = raw as any;
  const du =
    src.disabledUntil && typeof src.disabledUntil === 'object'
      ? src.disabledUntil
      : {};
  const snaps =
    src.snapshots && typeof src.snapshots === 'object' ? src.snapshots : {};
  return {
    disabledUntil: {
      core: toNonNegMs(du.core),
      graphql: toNonNegMs(du.graphql),
      search: toNonNegMs(du.search),
    },
    snapshots: {
      core: normalizeSnapshot(snaps.core, 'core'),
      graphql: normalizeSnapshot(snaps.graphql, 'graphql'),
      search: normalizeSnapshot(snaps.search, 'search'),
    },
  };
}

export function normalizeRateLimitState(raw: unknown): RateLimitState {
  const root = normalizeHostBucket(raw);
  if (!raw || typeof raw !== 'object') return root;
  const src = raw as any;
  if (src.byHost && typeof src.byHost === 'object') {
    const byHost: Record<string, RateLimitHostBucket> = {};
    for (const [k, v] of Object.entries(src.byHost)) {
      const host = normalizeRateLimitHost(k);
      if (host === DEFAULT_RATE_LIMIT_HOST) continue;
      byHost[host] = normalizeHostBucket(v);
    }
    if (Object.keys(byHost).length) {
      return { ...root, byHost };
    }
  }
  return root;
}

function readHostBucket(state: RateLimitState, host?: string | null): RateLimitHostBucket {
  const h = normalizeRateLimitHost(host);
  if (h === DEFAULT_RATE_LIMIT_HOST) return state;
  return state.byHost?.[h] || emptyHostBucket();
}

function writeHostBucket(
  state: RateLimitState,
  host: string | null | undefined,
  bucket: RateLimitHostBucket
): RateLimitState {
  const h = normalizeRateLimitHost(host);
  if (h === DEFAULT_RATE_LIMIT_HOST) {
    return {
      ...(state.byHost ? { byHost: state.byHost } : {}),
      disabledUntil: bucket.disabledUntil,
      snapshots: bucket.snapshots,
    };
  }
  return {
    ...state,
    byHost: {
      ...(state.byHost || {}),
      [h]: bucket,
    },
  };
}

function toNonNegMs(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
}

function toNullableInt(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.floor(n);
}

function normalizeSnapshot(
  raw: unknown,
  fallbackResource: RateResource
): RateLimitSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as any;
  const resource = normalizeResource(s.resource) || fallbackResource;
  return {
    resource,
    limit: toNullableInt(s.limit),
    remaining: toNullableInt(s.remaining),
    used: toNullableInt(s.used),
    reset: toNullableInt(s.reset),
    updatedAt: toNonNegMs(s.updatedAt) || Date.now(),
  };
}

export function normalizeResource(raw: unknown): RateResource | null {
  const v = String(raw || '')
    .trim()
    .toLowerCase();
  if (v === 'core' || v === 'rest') return 'core';
  if (v === 'graphql' || v === 'graph_ql') return 'graphql';
  if (v === 'search') return 'search';
  return null;
}

/**
 * Classify a GitHub API URL into rate-limit resource.
 * - /search/* → search
 * - /graphql → graphql
 * - otherwise → core
 */
export function classifyGithubUrl(url: unknown): RateResource {
  const u = String(url || '');
  try {
    const path = u.includes('://')
      ? new URL(u).pathname
      : u.split('?')[0] || '';
    const p = path.toLowerCase();
    if (p.includes('/graphql') || p.endsWith('graphql')) return 'graphql';
    if (p.includes('/search/') || p.endsWith('/search') || p.includes('/search?')) {
      return 'search';
    }
  } catch {
    if (/graphql/i.test(u)) return 'graphql';
    if (/\/search(\/|\?|$)/i.test(u)) return 'search';
  }
  return 'core';
}

type HeaderSource =
  | { get?: (k: string) => string | null; forEach?: (cb: (v: string, k: string) => void) => void }
  | Record<string, string | null | undefined>
  | null
  | undefined;

/**
 * Normalize any Headers-like source into a lower-cased key map.
 * Prefer forEach (covers Headers) — some SW/polyfill shapes are flaky with .get alone.
 */
export function headersToLowerMap(headers: HeaderSource): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  if (typeof (headers as any).forEach === 'function') {
    try {
      (headers as any).forEach((value: string, key: string) => {
        if (key != null && value != null && value !== '') {
          out[String(key).toLowerCase()] = String(value);
        }
      });
      return out;
    } catch {
      /* fall through */
    }
  }
  if (typeof (headers as any).entries === 'function') {
    try {
      for (const [key, value] of (headers as any).entries()) {
        if (key != null && value != null && value !== '') {
          out[String(key).toLowerCase()] = String(value);
        }
      }
      return out;
    } catch {
      /* fall through */
    }
  }
  if (typeof (headers as any).get === 'function') {
    // Probe known rate-limit names when only .get works
    for (const name of [
      'x-ratelimit-limit',
      'x-ratelimit-remaining',
      'x-ratelimit-used',
      'x-ratelimit-reset',
      'x-ratelimit-resource',
      'retry-after',
    ]) {
      try {
        const v =
          (headers as any).get(name) ??
          (headers as any).get(name.toUpperCase());
        if (v != null && v !== '') out[name] = String(v);
      } catch {
        /* ignore */
      }
    }
    return out;
  }
  const o = headers as Record<string, string | null | undefined>;
  for (const k of Object.keys(o)) {
    const v = o[k];
    if (v != null && v !== '') out[k.toLowerCase()] = String(v);
  }
  return out;
}

function headerGet(headers: HeaderSource, name: string): string | null {
  if (!headers) return null;
  const lower = name.toLowerCase();
  // Prefer map path (forEach/entries) for reliability
  const map = headersToLowerMap(headers);
  if (Object.keys(map).length) {
    const v = map[lower];
    return v != null && v !== '' ? v : null;
  }
  if (typeof (headers as any).get === 'function') {
    try {
      // Use nullish coalescing — remaining "0" must not fall through
      const v =
        (headers as any).get(name) ??
        (headers as any).get(lower) ??
        (headers as any).get(name.toUpperCase());
      return v != null && v !== '' ? String(v) : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Parse GitHub rate-limit headers into a snapshot.
 * Prefers x-ratelimit-resource when present; else `fallbackResource`.
 */
export function parseRateLimitHeaders(
  headers: HeaderSource,
  opts: { fallbackResource?: RateResource; nowMs?: number } = {}
): RateLimitSnapshot | null {
  if (!headers) return null;
  const limit = toNullableInt(headerGet(headers, 'x-ratelimit-limit'));
  const remaining = toNullableInt(headerGet(headers, 'x-ratelimit-remaining'));
  const used = toNullableInt(headerGet(headers, 'x-ratelimit-used'));
  const reset = toNullableInt(headerGet(headers, 'x-ratelimit-reset'));
  // No useful rate-limit headers
  if (limit == null && remaining == null && reset == null && used == null) {
    return null;
  }
  const fromHeader = normalizeResource(
    headerGet(headers, 'x-ratelimit-resource')
  );
  const resource =
    fromHeader || opts.fallbackResource || ('core' as RateResource);
  const nowMs = Number.isFinite(opts.nowMs as number)
    ? Number(opts.nowMs)
    : Date.now();
  let usedVal = used;
  if (usedVal == null && limit != null && remaining != null) {
    usedVal = Math.max(0, limit - remaining);
  }
  return {
    resource,
    limit,
    remaining,
    used: usedVal,
    reset,
    updatedAt: nowMs,
  };
}

/**
 * Disable-until wall time (ms) from 429 response headers.
 * Prefers x-ratelimit-reset (unix s); falls back to retry-after (seconds).
 */
export function disableUntilMsFrom429(
  headers: HeaderSource,
  nowMs = Date.now()
): number {
  const remaining = toNullableInt(headerGet(headers, 'x-ratelimit-remaining'));
  const resetSec = toNullableInt(headerGet(headers, 'x-ratelimit-reset'));
  const retry = headerGet(headers, 'retry-after');
  let retryUntilMs: number | null = null;
  if (retry) {
    const asNum = Number(retry);
    if (Number.isFinite(asNum) && asNum >= 0) {
      retryUntilMs = nowMs + Math.floor(asNum) * 1000;
    } else {
      const asDate = Date.parse(retry);
      if (Number.isFinite(asDate)) retryUntilMs = Math.max(nowMs, asDate);
    }
  }
  // Secondary rate limit (remaining > 0) or past reset: prefer retry-after when present.
  if (retryUntilMs != null && (remaining == null || remaining > 0)) {
    return retryUntilMs;
  }
  if (resetSec != null && resetSec > 0) {
    const resetMs = resetSec * 1000;
    if (resetMs > nowMs) return resetMs;
    if (retryUntilMs != null) return retryUntilMs;
    return nowMs;
  }
  if (retryUntilMs != null) {
    return retryUntilMs;
  }
  // Fallback: 60s cool-down if no headers
  return nowMs + 60_000;
}

/**
 * Whether a request for `resource` should proceed.
 * - pluginEnabled false → deny all
 * - disabledUntil[resource] > now → deny
 * - remaining === 0 and reset in future → deny (soft preemptive)
 */
export function shouldAllowGithubRequest(opts: {
  pluginEnabled?: boolean;
  state?: RateLimitState | null;
  resource: RateResource;
  host?: string | null;
  nowMs?: number;
}): { allow: boolean; reason: string; disabledUntilMs: number } {
  const now = Number.isFinite(opts.nowMs as number)
    ? Number(opts.nowMs)
    : Date.now();
  if (opts.pluginEnabled === false) {
    return { allow: false, reason: 'plugin-disabled', disabledUntilMs: 0 };
  }
  const state = normalizeRateLimitState(opts.state);
  const bucket = readHostBucket(state, opts.host);
  const resource = opts.resource || 'core';
  const until = Number(bucket.disabledUntil[resource]) || 0;
  if (until > now) {
    return {
      allow: false,
      reason: 'rate-disabled',
      disabledUntilMs: until,
    };
  }
  const snap = bucket.snapshots[resource];
  if (
    snap &&
    snap.remaining === 0 &&
    snap.reset != null &&
    snap.reset * 1000 > now
  ) {
    return {
      allow: false,
      reason: 'remaining-zero',
      disabledUntilMs: snap.reset * 1000,
    };
  }
  return { allow: true, reason: 'ok', disabledUntilMs: 0 };
}

/** Merge a header snapshot into state (does not set disabledUntil). */
export function withRateLimitSnapshot(
  prev: RateLimitState | null | undefined,
  snapshot: RateLimitSnapshot | null,
  host?: string | null
): RateLimitState {
  const state = normalizeRateLimitState(prev);
  if (!snapshot) return state;
  const resource = snapshot.resource;
  const bucket = readHostBucket(state, host);
  return writeHostBucket(state, host, {
    ...bucket,
    snapshots: {
      ...bucket.snapshots,
      [resource]: snapshot,
    },
  });
}

/**
 * Parse one resource block from GET /rate_limit (or GraphQL rateLimit).
 * reset is unix seconds.
 */
export function snapshotFromResourceBlock(
  resource: RateResource,
  block: unknown,
  nowMs = Date.now()
): RateLimitSnapshot | null {
  if (!block || typeof block !== 'object') return null;
  const b = block as any;
  const limit = toNullableInt(b.limit);
  const remaining = toNullableInt(b.remaining);
  const used = toNullableInt(b.used);
  const reset = toNullableInt(b.reset);
  if (limit == null && remaining == null && reset == null && used == null) {
    return null;
  }
  let usedVal = used;
  if (usedVal == null && limit != null && remaining != null) {
    usedVal = Math.max(0, limit - remaining);
  }
  return {
    resource,
    limit,
    remaining,
    used: usedVal,
    reset,
    updatedAt: nowMs,
  };
}

/**
 * Apply GitHub GET /rate_limit JSON body into state (all resources).
 * https://docs.github.com/en/rest/rate-limit/rate-limit
 */
export function withRateLimitEndpointPayload(
  prev: RateLimitState | null | undefined,
  json: unknown,
  nowMs = Date.now(),
  host?: string
): RateLimitState {
  let state = normalizeRateLimitState(prev);
  if (!json || typeof json !== 'object') return state;
  const root = json as any;
  const resources =
    root.resources && typeof root.resources === 'object'
      ? root.resources
      : root;
  for (const r of RATE_LIMIT_RESOURCES) {
    const block = resources?.[r] ?? (r === 'core' ? root.rate : null);
    const snap = snapshotFromResourceBlock(r, block, nowMs);
    if (snap) state = withRateLimitSnapshot(state, snap, host);
  }
  return state;
}

/** True when at least one resource has a usable snapshot. */
export function hasAnyRateLimitSnapshot(
  state: RateLimitState | null | undefined
): boolean {
  const s = normalizeRateLimitState(state);
  const bucketHasSnap = (bucket: RateLimitHostBucket | null | undefined) =>
    Boolean(
      bucket &&
        RATE_LIMIT_RESOURCES.some((r) => {
          const snap = bucket.snapshots?.[r];
          return (
            snap != null &&
            (snap.limit != null || snap.remaining != null || snap.reset != null)
          );
        })
    );
  if (bucketHasSnap(s)) return true;
  if (s.byHost && typeof s.byHost === 'object') {
    for (const bucket of Object.values(s.byHost)) {
      if (bucketHasSnap(bucket)) return true;
    }
  }
  return false;
}

/** Apply 429: snapshot + disable resource until reset. */
export function withRateLimit429(
  prev: RateLimitState | null | undefined,
  resource: RateResource,
  headers: HeaderSource,
  nowMs = Date.now(),
  host?: string | null
): RateLimitState {
  const snap =
    parseRateLimitHeaders(headers, {
      fallbackResource: resource,
      nowMs,
    }) || null;
  let state = withRateLimitSnapshot(prev, snap, host);
  const until = disableUntilMsFrom429(headers, nowMs);
  const bucket = readHostBucket(state, host);
  state = writeHostBucket(state, host, {
    ...bucket,
    disabledUntil: {
      ...bucket.disabledUntil,
      [resource]: Math.max(bucket.disabledUntil[resource] || 0, until),
    },
  });
  return state;
}

function clearBucketExpired(
  bucket: RateLimitHostBucket,
  nowMs: number,
  opts: { forceResource?: RateResource | null; clearAll?: boolean }
): RateLimitHostBucket {
  if (opts.clearAll) {
    return {
      ...bucket,
      disabledUntil: { core: 0, graphql: 0, search: 0 },
    };
  }
  if (opts.forceResource) {
    return {
      ...bucket,
      disabledUntil: {
        ...bucket.disabledUntil,
        [opts.forceResource]: 0,
      },
    };
  }
  const next = { ...bucket.disabledUntil };
  for (const r of RATE_LIMIT_RESOURCES) {
    if (next[r] > 0 && next[r] <= nowMs) next[r] = 0;
  }
  return { ...bucket, disabledUntil: next };
}

/**
 * Clear expired disabledUntil clocks. Optional: force-clear one resource.
 */
export function clearExpiredRateDisables(
  prev: RateLimitState | null | undefined,
  nowMs = Date.now(),
  opts: { forceResource?: RateResource | null; clearAll?: boolean } = {}
): RateLimitState {
  const state = normalizeRateLimitState(prev);
  const rootCleared = clearBucketExpired(state, nowMs, opts);
  if (!state.byHost) {
    return rootCleared;
  }
  const nextByHost: Record<string, RateLimitHostBucket> = {};
  for (const [h, bucket] of Object.entries(state.byHost)) {
    nextByHost[h] = clearBucketExpired(bucket, nowMs, opts);
  }
  return { ...rootCleared, byHost: nextByHost };
}

/** 0–100 for bar UI from remaining/limit. */
export function rateLimitBarPercent(
  snapshot: RateLimitSnapshot | null | undefined
): number {
  if (!snapshot) return 0;
  const limit = Number(snapshot.limit);
  if (!Number.isFinite(limit) || limit <= 0) return 0;
  const remaining =
    snapshot.remaining != null ? Number(snapshot.remaining) : NaN;
  if (!Number.isFinite(remaining)) {
    const used = snapshot.used != null ? Number(snapshot.used) : NaN;
    if (Number.isFinite(used)) {
      return Math.max(0, Math.min(100, Math.round(((limit - used) / limit) * 100)));
    }
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round((remaining / limit) * 100)));
}

/**
 * GraphQL body may include rateLimit { limit remaining used resetAt }.
 * resetAt is ISO; convert to unix seconds.
 */
export function snapshotFromGraphqlRateLimit(
  rateLimit: unknown,
  nowMs = Date.now()
): RateLimitSnapshot | null {
  if (!rateLimit || typeof rateLimit !== 'object') return null;
  const r = rateLimit as any;
  const limit = toNullableInt(r.limit);
  const remaining = toNullableInt(r.remaining);
  const used = toNullableInt(r.used);
  let reset: number | null = null;
  if (r.resetAt) {
    const t = Date.parse(String(r.resetAt));
    if (Number.isFinite(t)) reset = Math.floor(t / 1000);
  } else if (r.reset != null) {
    reset = toNullableInt(r.reset);
  }
  if (limit == null && remaining == null && reset == null) return null;
  let usedVal = used;
  if (usedVal == null && limit != null && remaining != null) {
    usedVal = Math.max(0, limit - remaining);
  }
  return {
    resource: 'graphql',
    limit,
    remaining,
    used: usedVal,
    reset,
    updatedAt: nowMs,
  };
}
