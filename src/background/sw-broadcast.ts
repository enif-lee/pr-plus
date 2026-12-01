/** SW unit: sw-broadcast.ts */
/* global PRTreeStorage, PRTreeFetch, PRModalCollapse, PRGithubEndpoints */

import {
  MSG,
  registeredEnterpriseHosts,
  githubTabUrlPatterns,
  syncEnterpriseContentScripts,
} from './sw-enterprise';
import {
  applyPrefsToRlMem,
  applyRateLimitStateToRlMem,
} from './sw-rate-limit';
import { getConnectedSites } from './sw-connected-sites';
import { getExtensionDetailIdb } from './sw-detail-cache';
import { listIndicatorsCache } from './sw-list-indicators-cache';
import { viewerIdentityCache } from './sw-viewer-identity';

function mergeHosts(hosts: any, extraHosts?: string[]) {
  const out = new Set<string>();
  for (const h of Array.isArray(hosts) ? hosts : []) {
    if (h) out.add(String(h));
  }
  for (const h of Array.isArray(extraHosts) ? extraHosts : []) {
    if (h) out.add(String(h));
  }
  return [...out];
}

export function broadcastToGithubTabs(
  message: any,
  includeConnected = false,
  extraHosts?: string[]
) {
  // Notify extension pages / open content scripts without sending secrets.
  // sendMessage may not return a Promise on all runtimes — never assume .catch.
  try {
    chrome.runtime.sendMessage(message, () => {
      void chrome.runtime.lastError; // no receivers is fine
    });
  } catch {
    /* ignore */
  }
  try {
    Promise.all([
      registeredEnterpriseHosts(),
      includeConnected ? getConnectedSites().catch((): null => null) : null,
    ]).then(([hosts, sites]): void => {
      const url = [
        ...githubTabUrlPatterns(mergeHosts(hosts, extraHosts)),
        ...(sites?.origins || []),
      ];
      chrome.tabs.query({ url }, (tabs: any): void => {
        void chrome.runtime.lastError;
        for (const tab of tabs || []) {
          if (tab.id == null) continue;
          try {
            chrome.tabs.sendMessage(tab.id, message, () => {
              void chrome.runtime.lastError;
            });
          } catch {
            /* tab may not have content script */
          }
        }
      });
    }).catch(() => {});
  } catch {
    /* ignore */
  }
}

export function broadcastTokenChanged() {
  broadcastToGithubTabs({ type: MSG.TOKEN_CHANGED });
}

export function broadcastPrefsChanged(prefs: any) {
  broadcastToGithubTabs({ type: MSG.PREFS_CHANGED, prefs }, true);
}

/**
 * Ask open GitHub + Connected-site tabs to drop in-tab memory SWR.
 * Durable rows live in the service-worker IndexedDB, not page origin.
 * @returns {Promise<{ tabs: number, cleared: number, failed: number }>}
 */
export function clearDetailCacheOnGithubTabs(extraHosts?: string[]) {
  return new Promise((resolve) => {
    try {
      Promise.all([
        registeredEnterpriseHosts(),
        getConnectedSites().catch(() => ({ origins: [] as string[] })),
      ]).then(([hosts, sites]): void => {
        const url = [
          ...githubTabUrlPatterns(mergeHosts(hosts, extraHosts)),
          ...((sites && sites.origins) || []),
        ];
        chrome.tabs.query({ url }, (tabs: any) => {
          void chrome.runtime.lastError;
          const list = Array.isArray(tabs) ? tabs : [];
          if (!list.length) {
            resolve({ tabs: 0, cleared: 0, failed: 0 });
            return;
          }
          let pending = 0;
          let cleared = 0;
          let failed = 0;
          const done = () => {
            if (pending > 0) return;
            resolve({ tabs: list.length, cleared, failed });
          };
          for (const tab of list) {
            if (tab?.id == null) continue;
            pending += 1;
            try {
              chrome.tabs.sendMessage(
                tab.id,
                { type: MSG.CLEAR_DETAIL_CACHE, memoryOnly: true },
                (res: any) => {
                  const err = chrome.runtime.lastError;
                  if (err || !res?.ok) failed += 1;
                  else cleared += 1;
                  pending -= 1;
                  done();
                }
              );
            } catch {
              failed += 1;
              pending -= 1;
            }
          }
          if (pending === 0) done();
        });
      });
    } catch {
      resolve({ tabs: 0, cleared: 0, failed: 0 });
    }
  });
}

/**
 * Wipe durable PR detail IDB, list indicator cache, viewer identity cache,
 * and open-tab memory SWR whenever credentials or host accounts change so
 * private data cannot leak across accounts or persist after sign-out.
 */
export async function clearAuthBoundCaches(extraHosts?: string[]) {
  try {
    await getExtensionDetailIdb().clear();
  } catch {
    /* ignore */
  }
  try {
    await listIndicatorsCache.clear();
  } catch {
    /* ignore */
  }
  try {
    await viewerIdentityCache.clear();
  } catch {
    /* ignore */
  }
  try {
    PRTreeFetch?.clearRepoNumericIdCache?.();
  } catch {
    /* ignore */
  }
  try {
    await clearDetailCacheOnGithubTabs(extraHosts);
  } catch {
    /* ignore */
  }
}

function hostsFromAccountsRaw(raw: any): string[] {
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(raw?.accounts)
      ? raw.accounts
      : [];
  const out: string[] = [];
  for (const a of list) {
    if (a?.host) out.push(String(a.host));
  }
  return out;
}

chrome.storage.onChanged.addListener((changes: any, areaName: any) => {
  if (areaName !== 'local') return;
  if (changes[PRTreeStorage.TOKEN_KEY]) {
    void clearAuthBoundCaches();
    broadcastTokenChanged();
  }
  if (changes[PRTreeStorage.HOST_ACCOUNTS_KEY]) {
    // Include previously-registered Enterprise hosts so open tabs on a just-
    // removed host still receive cache-clear and token/account-changed events.
    const prevHosts = hostsFromAccountsRaw(
      changes[PRTreeStorage.HOST_ACCOUNTS_KEY]?.oldValue
    );
    void clearAuthBoundCaches(prevHosts);
    broadcastToGithubTabs({ type: MSG.HOST_ACCOUNTS_CHANGED }, false, prevHosts);
    if (prevHosts.length) {
      broadcastToGithubTabs({ type: MSG.TOKEN_CHANGED }, false, prevHosts);
    } else {
      broadcastTokenChanged();
    }
    void registeredEnterpriseHosts().then((hosts) =>
      syncEnterpriseContentScripts(hosts)
    );
  }
  if (changes[PRTreeStorage.PREFS_KEY]) {
    const prefs = PRTreeStorage.normalizePrefs(
      changes[PRTreeStorage.PREFS_KEY].newValue
    );
    applyPrefsToRlMem(prefs);
    broadcastPrefsChanged(prefs);
  }
  if (
    PRTreeStorage.RATE_LIMIT_KEY &&
    changes[PRTreeStorage.RATE_LIMIT_KEY]
  ) {
    try {
      const raw = changes[PRTreeStorage.RATE_LIMIT_KEY].newValue;
      applyRateLimitStateToRlMem(raw);
    } catch {
      /* ignore */
    }
  }
});

/**
 * In-flight GitHub fetches keyed by content-script requestId.
 * Abort when the modal/sheet closes so network work stops immediately.
 * @type {Map<string, AbortController>}
 */
