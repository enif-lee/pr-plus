/**
 * Testable content-script bootstrap: fetch, tree build, DOM apply, toggle, SPA watch.
 */

function createPrTreeApp(deps: any) {
  const {
    document,
    window,
    PRTree,
    PRTreeDOM,
    PRTreeFetch,
    PRTreeStorage,
    fetchImpl = (globalThis as any).fetch,
  } = deps;

  const {
    parseRepoFromPathname,
    findPrListContainer,
    findOriginalPrRows,
    collectPagePrNumbers,
    applyTreeIndents,
    clearTreeIndents,
    countUnstyledPrRows,
    applyListDecorations,
    clearListDecorations,
    countMissingDecorations,
    refreshReviewBadges,
    rehideNativeDescriptions,
    createToggleButton,
    mountToggleNearHeader,
    PR_TREE_TOGGLE_ID,
    PR_TREE_INDENT_CLASS,
  } = PRTreeDOM;

  const { buildPrTree } = PRTree;
  const { fetchOpenPulls, fetchDanglingPulls, findDanglingPrNumbers, fetchPullsListExtras } = PRTreeFetch;
  // Content context: watchGithubToken is signal-only (never receives the secret).
  const { watchGithubToken, getExtensionPrefs, setExtensionPrefs, watchExtensionPrefs } =
    PRTreeStorage || {};

  let cachedForest: any = null;
  let cachedPrs: any = null;
  let cachedRepoKey: any = null;
  let treeModeEnabled = true;
  let prefsUnsub: any = null;
  let active = false;
  let toggleButton: any = null;
  let syncTimer: any = null;
  let reapplyTimers: any[] = [];
  let bootstrapping = false;
  let bootstrapQueued = false;
  let syncAttempts = 0;
  let lastSyncedPath: any = null;
  let lastPageSignature: any = null;
  let lastLocationHref: any = null;
  let suppressObserverUntil = 0;
  let fillingDangling = false;
  let extrasGeneration = 0;
  let extrasKey = '';
  let extrasTimer: any = null;
  let extrasAbort: AbortController | null = null;
  let dataGeneration = 0;
  let refreshRequested = false;

  function cancelListExtras() {
    extrasGeneration += 1;
    extrasKey = '';
    window.clearTimeout(extrasTimer);
    extrasAbort?.abort();
    extrasAbort = null;
  }

  function repoKey(owner: any, repo: any) {
    return `${String(owner).toLowerCase()}/${String(repo).toLowerCase()}`;
  }

  function clearCache() {
    dataGeneration += 1;
    cancelListExtras();
    cachedForest = null;
    cachedPrs = null;
    cachedRepoKey = null;
    lastSyncedPath = null;
    lastPageSignature = null;
  }

  /**
   * Patch one PR in the list cache (draft/title/state). Rebuilds forest + redecorates.
   */
  function patchCachedPr(number: any, patch: any, opts: any = {}) {
    if (opts.owner && opts.repo && cachedRepoKey !== repoKey(opts.owner, opts.repo)) return false;
    const n = Number(number);
    if (!Number.isFinite(n) || n <= 0 || !patch || typeof patch !== 'object') {
      return false;
    }
    if (!Array.isArray(cachedPrs) || !cachedPrs.length) return false;
    let hit = false;
    cachedPrs = cachedPrs.map((p) => {
      if (!p || Number(p.number) !== n) return p;
      hit = true;
      return { ...p, ...patch, number: n };
    });
    if (!hit) return false;
    // A request started before this acknowledgement must not undo the write.
    dataGeneration += 1;
    try {
      cachedForest = buildPrTree(cachedPrs);
    } catch {
      /* keep prior forest */
    }
    if (currentPullsContext()) {
      try {
        if (treeModeEnabled && cachedForest) applyTreeView();
        else applyDecorations();
      } catch {
        /* ignore */
      }
    }
    return true;
  }

  /**
   * Remove a PR from the list cache (merge/close). Rebuilds forest + redecorates.
   */
  function removeCachedPr(number: any, opts: any = {}) {
    if (opts.owner && opts.repo && cachedRepoKey !== repoKey(opts.owner, opts.repo)) return false;
    const n = Number(number);
    if (!Number.isFinite(n) || n <= 0) return false;
    if (!Array.isArray(cachedPrs) || !cachedPrs.length) return false;
    const next = cachedPrs.filter((p) => !p || Number(p.number) !== n);
    if (next.length === cachedPrs.length) return false;
    dataGeneration += 1;
    cachedPrs = next;
    try {
      cachedForest = cachedPrs.length ? buildPrTree(cachedPrs) : [];
    } catch {
      cachedForest = [];
    }
    if (currentPullsContext()) {
      try {
        if (treeModeEnabled && cachedForest?.length) applyTreeView();
        else applyDecorations();
      } catch {
        /* ignore */
      }
    }
    return true;
  }

  /**
   * Replace open-list snapshot after a forced network fetch (same repo).
   */
  function replaceCachedPrs(prs: any, opts: any = {}) {
    if (!Array.isArray(prs)) return false;
    const o = String(opts?.owner || '').trim();
    const r = String(opts?.repo || '').trim();
    const live = currentPullsContext();
    if (o && r && live && live.key !== repoKey(o, r)) return false;
    dataGeneration += 1;
    cancelListExtras();
    if (o && r) {
      const key = repoKey(o, r);
      if (cachedRepoKey && cachedRepoKey !== key) {
        // Different repo — adopt new key
        cachedRepoKey = key;
      } else if (!cachedRepoKey) {
        cachedRepoKey = key;
      }
    }
    cachedPrs = prs.slice();
    try {
      cachedForest = cachedPrs.length ? buildPrTree(cachedPrs) : [];
    } catch {
      cachedForest = [];
    }
    if (currentPullsContext()) {
      try {
        if (treeModeEnabled && cachedForest?.length) applyTreeView();
        else applyDecorations();
      } catch {
        /* ignore */
      }
      scheduleListExtras();
    }
    return true;
  }

  function pageSignature(numbers: any) {
    return numbers.slice().sort((a: any, b: any) => a - b).join(',');
  }

  const MODAL_ROUTE_QUERY_KEYS = [
    'prp_page',
    'prp_number',
    'prp_position',
    'pr+page',
    'pr page',
    'pr+number',
    'pr number',
    'pr+position',
    'pr position',
  ];

  function stripModalRouteSearch(search: any): string {
    const raw = String(search || '');
    if (!raw || raw === '?') return '';
    try {
      const params = new URLSearchParams(raw.startsWith('?') ? raw.slice(1) : raw);
      for (const k of MODAL_ROUTE_QUERY_KEYS) {
        while (params.has(k)) params.delete(k);
      }
      const qs = params.toString();
      return qs ? `?${qs}` : '';
    } catch {
      return raw;
    }
  }

  function stripModalRouteHref(href: any): string {
    try {
      const u = new URL(String(href || ''), window.location?.origin || 'https://github.com');
      return `${u.origin}${u.pathname}${stripModalRouteSearch(u.search)}`;
    } catch {
      return String(href || '');
    }
  }

  function isModalHostOpen(): boolean {
    try {
      const host = document.getElementById('prp-modal-host');
      if (host && host.childElementCount > 0) return true;
      const embed = document.getElementById('prp-page-embed');
      if (embed && embed.childElementCount > 0) return true;
    } catch {
      /* ignore */
    }
    return false;
  }

  function isInsidePrModalHost(node: any): boolean {
    let cur = node;
    while (cur) {
      if (
        cur.id === 'prp-modal-host' ||
        cur.id === 'prp-page-embed' ||
        cur.id === 'prp-onboarding'
      ) {
        return true;
      }
      cur = cur.parentNode || cur.host || null;
    }
    return false;
  }

  function currentPullsContext() {
    const path = window.location.pathname;
    // Include GitHub filter/query params, but strip prp_* modal route params so
    // modal open / tab switch / comment focus never triggers a full /pulls re-fetch.
    const cleanSearch = stripModalRouteSearch(window.location.search || '');
    const pathWithQuery = `${path}${cleanSearch}`;
    if (!path.includes('/pulls')) return null;
    const repoInfo = parseRepoFromPathname(path);
    if (!repoInfo) return null;
    return {
      path: pathWithQuery,
      repoInfo,
      key: repoKey(repoInfo.owner, repoInfo.repo),
    };
  }

  function scheduleListExtras() {
    const ctx = currentPullsContext();
    if (!ctx || ctx.key !== cachedRepoKey || !cachedPrs?.length || typeof fetchPullsListExtras !== 'function') return;
    const numbers = collectPagePrNumbers(document);
    if (!numbers.length) return;
    const signature = pageSignature(numbers);
    const key = `${ctx.key}:${ctx.path}:${signature}`;
    if (key === extrasKey) return;
    cancelListExtras();
    extrasKey = key;
    const generation = extrasGeneration;
    // Yield after the essential REST tree is committed; optional requests cannot
    // delay bootstrap or cause a second reorder of focused/selected rows.
    extrasTimer = window.setTimeout(async () => {
      const visible = new Set(numbers);
      const source = new Map<number, any>(cachedPrs
        .filter((pr: any) => visible.has(pr.number)).map((pr: any) => [pr.number, pr]));
      const controller = new window.AbortController();
      extrasAbort = controller;
      try {
        const patches = await fetchPullsListExtras(ctx.repoInfo.owner, ctx.repoInfo.repo,
          [...source.values()], { signal: controller.signal });
        const live = currentPullsContext();
        if (generation !== extrasGeneration || controller.signal.aborted ||
          !live || live.key !== ctx.key || live.path !== ctx.path || cachedRepoKey !== ctx.key ||
          pageSignature(collectPagePrNumbers(document)) !== signature) return;
        const byNumber = new Map<number, any>((patches || []).map((pr: any) => [pr.number, pr]));
        cachedPrs = cachedPrs.map((pr: any) => {
          const before = source.get(pr.number);
          const patch = byNumber.get(pr.number);
          if (!before || !patch) return pr;
          const next = { ...pr };
          const checksChanged = ['listChecksState', 'listChecksPassed', 'listChecksTotal']
            .some((key) => pr[key] !== before[key]);
          for (const field of ['viewerDidAuthor', 'additions', 'deletions', 'changedFiles',
            'listChecksState', 'listChecksPassed', 'listChecksTotal', 'magicLinks']) {
            // Keep newer acknowledgements from modal edits/list refreshes.
            if (pr[field] !== before[field] || !Object.prototype.hasOwnProperty.call(patch, field)) continue;
            if (field.startsWith('listChecks') && checksChanged) continue;
            if (field === 'magicLinks' && ['title', 'body', 'baseRef', 'headRef']
              .some((key) => pr[key] !== before[key])) continue;
            next[field] = patch[field];
          }
          return next;
        });
        cachedForest = buildPrTree(cachedPrs);
        suppressObserverUntil = Date.now() + 400;
        refreshReviewBadges(document, cachedPrs);
      } catch {
        // Optional metadata failure leaves the REST tree usable.
      } finally {
        if (extrasAbort === controller) extrasAbort = null;
      }
    }, 0);
  }

  function clearReapplyTimers() {
    for (const id of reapplyTimers) window.clearTimeout(id);
    reapplyTimers = [];
  }

  function scheduleDeferredReapply() {
    clearReapplyTimers();
    // GitHub React/Turbo often re-renders shortly after our DOM edits.
    for (const delay of [50, 200, 600, 1500, 3000]) {
      const id = window.setTimeout(() => {
        if (!currentPullsContext()) return;
        if (cachedPrs?.length) {
          refreshReviewBadges(document, cachedPrs);
        }
        if (needsReapply() || !document.getElementById(PR_TREE_TOGGLE_ID)) {
          ensureToggle();
          if (treeModeEnabled && cachedForest) applyTreeView();
          else applyDecorations();
        }
      }, delay);
      reapplyTimers.push(id);
    }
  }

  function applyDecorations() {
    if (!cachedPrs || cachedPrs.length === 0) return 0;
    suppressObserverUntil = Date.now() + 400;
    const n = applyListDecorations(document, cachedPrs);
    return n;
  }

  function applyTreeView() {
    if (!cachedForest) return false;
    suppressObserverUntil = Date.now() + 400;
    const applied = applyTreeIndents(document, cachedForest);
    applyDecorations();
    if (applied === 0) {
      active = false;
      return false;
    }
    active = true;
    scheduleDeferredReapply();
    return true;
  }

  function restoreOriginalView() {
    clearReapplyTimers();
    suppressObserverUntil = Date.now() + 400;
    clearTreeIndents(document);
    // Keep branch/draft badges in default order mode.
    applyDecorations();
    active = false;
    return true;
  }

  function setTreeModeEnabled(next: boolean, { persist = false } = {}) {
    const enabled = Boolean(next);
    if (treeModeEnabled === enabled && !persist) {
      // Still sync label if toggle exists
      if (toggleButton && typeof toggleButton.setMode === 'function') {
        toggleButton.setMode(enabled ? 'tree' : 'original');
      }
      return;
    }
    treeModeEnabled = enabled;
    if (currentPullsContext()) {
      if (enabled) applyTreeView();
      else restoreOriginalView();
    }
    if (toggleButton && typeof toggleButton.setMode === 'function') {
      try {
        toggleButton.setMode(enabled ? 'tree' : 'original');
      } catch {
        /* ignore */
      }
    }
    if (persist && typeof setExtensionPrefs === 'function') {
      void setExtensionPrefs({ treeView: enabled }).catch(() => {});
    }
  }

  async function hydrateTreeViewPref() {
    if (typeof getExtensionPrefs !== 'function') return;
    try {
      const prefs = await getExtensionPrefs();
      if (prefs && typeof prefs.treeView === 'boolean') {
        treeModeEnabled = prefs.treeView;
      }
    } catch {
      /* keep default */
    }
  }

  function ensurePrefsWatch() {
    if (prefsUnsub || typeof watchExtensionPrefs !== 'function') return;
    prefsUnsub = watchExtensionPrefs((prefs: any) => {
      if (prefs && typeof prefs.treeView === 'boolean') {
        setTreeModeEnabled(prefs.treeView, { persist: false });
      }
      // Language pref: re-localize Tree/Original toggle labels
      if (prefs && prefs.uiLanguage != null) {
        try {
          const pure = (globalThis as any).PRModalI18n;
          const resolve =
            pure?.mapToAppLocale ||
            ((raw: string) => (raw === 'auto' ? null : raw));
          let locale = String(prefs.uiLanguage || 'auto');
          if (locale === 'auto') {
            locale =
              document.documentElement.getAttribute('lang') ||
              document.documentElement.getAttribute('data-prp-app-locale') ||
              'en';
          } else {
            locale = resolve(locale) || locale;
          }
          document.documentElement.setAttribute('data-prp-ui-language', String(prefs.uiLanguage));
          document.documentElement.setAttribute('data-prp-app-locale', locale);
        } catch {
          /* ignore */
        }
        try {
          (toggleButton as any)?.rebindLocale?.();
          if (currentPullsContext() && cachedPrs?.length) applyDecorations();
        } catch {
          /* ignore */
        }
      }
    });
  }

  function ensureToggle() {
    const inDoc = document.getElementById(PR_TREE_TOGGLE_ID);
    if (inDoc && toggleButton === inDoc) return toggleButton;
    if (inDoc) inDoc.remove();

    toggleButton = createToggleButton(document, {
      onShowTree: () => {
        setTreeModeEnabled(true, { persist: true });
      },
      onShowOriginal: () => {
        setTreeModeEnabled(false, { persist: true });
      },
      initialMode: treeModeEnabled ? 'tree' : 'original',
    });
    mountToggleNearHeader(document, toggleButton);
    return toggleButton;
  }

  function needsReapply() {
    if (!cachedPrs || cachedPrs.length === 0) return false;
    if (countMissingDecorations(document, cachedPrs) > 0) return true;
    if (treeModeEnabled && cachedForest && countUnstyledPrRows(document) > 0) {
      return true;
    }
    return false;
  }

  function scheduleSync(delayMs: any = 200) {
    clearTimeout(syncTimer);
    syncTimer = window.setTimeout(() => {
      void handlePageChange();
    }, delayMs);
  }

  function mergePrs(base: any, extras: any) {
    const byNumber = new Map((base || []).map((pr: any) => [pr.number, pr]));
    for (const pr of extras || []) {
      byNumber.set(pr.number, pr);
    }
    return [...byNumber.values()];
  }

  async function fillDanglingForPage(pagePrNumbers: any) {
    if (!cachedPrs || !pagePrNumbers.length || fillingDangling) return false;
    const dangling = findDanglingPrNumbers(pagePrNumbers, cachedPrs);
    if (dangling.length === 0) return false;

    const ctx = currentPullsContext();
    if (!ctx) return false;

    fillingDangling = true;
    const generation = dataGeneration;
    try {
      // Token stays in the service worker; content only receives PR metadata.
      const extras = await fetchDanglingPulls(
        ctx.repoInfo.owner,
        ctx.repoInfo.repo,
        dangling,
        fetchImpl
      );
      const live = currentPullsContext();
      if (generation !== dataGeneration || !live || live.key !== ctx.key || live.path !== ctx.path) return false;
      if (extras.length === 0) return false;
      cachedPrs = mergePrs(cachedPrs, extras);
      cachedForest = buildPrTree(cachedPrs);
      return true;
    } finally {
      fillingDangling = false;
    }
  }

  async function loadPrData(repoInfo: any, pagePrNumbers: any) {
    const generation = dataGeneration;
    const path = currentPullsContext()?.path;
    // API auth is applied in the background service worker only.
    const prs = await fetchOpenPulls(repoInfo.owner, repoInfo.repo, fetchImpl, {
      pagePrNumbers,
      includeAutolinks: false,
    });
    const live = currentPullsContext();
    if (generation !== dataGeneration || !live || live.path !== path ||
      live.key !== repoKey(repoInfo.owner, repoInfo.repo)) return false;
    cancelListExtras();
    cachedPrs = prs;
    cachedForest = buildPrTree(cachedPrs);
    cachedRepoKey = repoKey(repoInfo.owner, repoInfo.repo);
    return true;
  }

  async function handlePageChange() {
    const ctx = currentPullsContext();
    if (!ctx) {
      cancelListExtras();
      refreshRequested = true;
      active = false;
      return;
    }

    const { path, repoInfo, key } = ctx;
    const pagePrNumbers = collectPagePrNumbers(document);
    const signature = pageSignature(pagePrNumbers);
    const repoChanged = cachedRepoKey !== null && cachedRepoKey !== key;
    const pathChanged = lastSyncedPath !== null && lastSyncedPath !== path;
    const pageChanged = lastPageSignature !== null && lastPageSignature !== signature;
    const needsFullLoad = !cachedForest || repoChanged;

    if (repoChanged) clearCache();

    // Full bootstrap when no cache, repo change, or first paint for this path without data.
    if (needsFullLoad || pathChanged || pageChanged || refreshRequested) {
      if (pathChanged || pageChanged) refreshRequested = true;
      const result = await bootstrap();
      if (result.ok) {
        lastSyncedPath = path;
        lastPageSignature = signature;
        syncAttempts = 0;
      } else if (result.reason !== 'in-flight') {
        scheduleSync(Math.min(300 * (syncAttempts + 1), 2500));
        syncAttempts += 1;
      }
      return;
    }

    // List wiped during SPA re-render — wait for rows to come back.
    if (pagePrNumbers.length === 0 || findOriginalPrRows(document).length === 0) {
      active = false;
      scheduleSync(Math.min(250 * (syncAttempts + 1), 2500));
      syncAttempts += 1;
      return;
    }

    // Filter/query/list content changed: fill dangling metadata then re-apply.
    if (pathChanged || pageChanged || findDanglingPrNumbers(pagePrNumbers, cachedPrs || []).length > 0) {
      try {
        await fillDanglingForPage(pagePrNumbers);
      } catch (err) {
        console.warn('[PR Tree] Dangling fill failed:', err);
      }
      lastSyncedPath = path;
      lastPageSignature = signature;
    }

    ensureToggle();
    scheduleListExtras();

    // Description node can be replaced after the pr+ meta row already exists.
    // countMissingDecorations stays 0 in that case, so hide again here.
    const rehidden = rehideNativeDescriptions(document);
    if (rehidden > 0 && cachedPrs?.length) {
      refreshReviewBadges(document, cachedPrs);
    }

    if (!treeModeEnabled) {
      if (countMissingDecorations(document, cachedPrs || []) > 0) {
        applyDecorations();
      }
      return;
    }

    if (needsReapply() || !active) {
      if (applyTreeView()) {
        syncAttempts = 0;
        return;
      }
      // Rows present but apply failed (transient DOM) — retry.
      scheduleSync(Math.min(300 * (syncAttempts + 1), 2500));
      syncAttempts += 1;
      return;
    }

    // Cache hit, styled, active — still remount toggle if SPA wiped it.
    if (!document.getElementById(PR_TREE_TOGGLE_ID)) {
      ensureToggle();
    }
    if (countMissingDecorations(document, cachedPrs || []) > 0) {
      applyDecorations();
    }
  }

  async function bootstrap() {
    if (bootstrapping) {
      bootstrapQueued = true;
      return { ok: false, reason: 'in-flight' };
    }

    bootstrapping = true;

    try {
      const ctx = currentPullsContext();
      if (!ctx) return { ok: false, reason: 'not-pulls-page' };

      await hydrateTreeViewPref();
      ensurePrefsWatch();

      const { repoInfo, key, path } = ctx;

      // Soft-wait for list shell; GitHub often paints shell before rows.
      const container = findPrListContainer(document);
      if (!container) {
        return { ok: false, reason: 'no-list-container' };
      }

      const rows = findOriginalPrRows(document);
      const pagePrNumbers = collectPagePrNumbers(document);
      if (rows.length === 0 && pagePrNumbers.length === 0) {
        return { ok: false, reason: 'no-rows' };
      }

      if (cachedRepoKey !== key || !cachedForest || refreshRequested) {
        refreshRequested = false;
        if (!await loadPrData(repoInfo, pagePrNumbers)) return { ok: false, reason: 'stale-data' };
      } else {
        // Same repo cache: still fill any page-only PRs.
        await fillDanglingForPage(pagePrNumbers);
      }

      const live = currentPullsContext();
      if (!live || live.key !== key || live.path !== path) {
        return { ok: false, reason: 'stale-page' };
      }

      if (!cachedPrs || (cachedForest.length === 0 && cachedPrs.length === 0)) {
        return { ok: false, reason: 'no-prs' };
      }

      ensureToggle();

      if (treeModeEnabled) {
        if (!applyTreeView()) {
          return { ok: false, reason: 'apply-failed' };
        }
      } else {
        applyDecorations();
      }

      lastSyncedPath = path;
      lastPageSignature = pageSignature(pagePrNumbers);
      scheduleListExtras();

      // Notify modal host that stack list is ready (refresh restore can open modal)
      try {
        window.dispatchEvent(
          new CustomEvent('pr-plus-stack-ready', {
            detail: { owner: repoInfo.owner, repo: repoInfo.repo, prCount: cachedPrs.length },
          })
        );
      } catch {
        /* ignore */
      }

      return {
        ok: true,
        prCount: cachedPrs.length,
        rootCount: cachedForest.length,
        repo: repoInfo,
      };
    } catch (err) {
      refreshRequested = true;
      console.warn('[PR Tree] Failed to load PR data:', err);
      return { ok: false, reason: 'fetch-failed', error: err };
    } finally {
      bootstrapping = false;
      if (bootstrapQueued) {
        bootstrapQueued = false;
        scheduleSync(0);
      }
    }
  }

  function patchHistoryNavigation() {
    const historyObj = window.history;
    if (!historyObj || historyObj.__prTreePatched) return () => {};

    const fire = () => {
      window.dispatchEvent(new Event('pr-tree-location'));
    };

    const wrap = (method: any) => {
      const original = historyObj[method];
      if (typeof original !== 'function') return null;
      historyObj[method] = function prTreePatchedHistory(...args: any[]) {
        const ret = original.apply(this, args);
        fire();
        return ret;
      };
      return original;
    };

    const origPush = wrap('pushState');
    const origReplace = wrap('replaceState');
    historyObj.__prTreePatched = true;

    return () => {
      if (origPush) historyObj.pushState = origPush;
      if (origReplace) historyObj.replaceState = origReplace;
      delete historyObj.__prTreePatched;
    };
  }

  function watchPullsPage() {
    const observer = new MutationObserver((records) => {
      // This observer only owns /pulls. Ignore pr+ React commits inside modal/embed.
      if (!currentPullsContext()) return;
      if (Date.now() < suppressObserverUntil) return;
      if (
        Array.isArray(records) &&
        records.length > 0 &&
        records.every((r) => isInsidePrModalHost(r.target))
      ) {
        return;
      }
      scheduleSync(200);
    });

    const root = document.documentElement || document.body;
    if (root) {
      observer.observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['data-density'],
      });
    }

    watchGithubToken(() => {
      clearCache();
      scheduleSync(0);
    });
    ensurePrefsWatch();
    void hydrateTreeViewPref();

    const onNav = () => scheduleSync(50);
    const onRefresh = () => {
      if (!currentPullsContext()) return;
      refreshRequested = true;
      scheduleSync(50);
    };
    const unwatchTabFocus = (globalThis as any).PRModalAutoRefresh?.watchTabFocusReturn?.(
      window, document, (shouldRefresh: boolean) => {
        if (shouldRefresh) onRefresh();
      }
    );
    window.addEventListener('popstate', onNav);
    window.addEventListener('hashchange', onNav);
    window.addEventListener('pr-tree-location', onNav);
    window.addEventListener('turbo:load', onRefresh);
    window.addEventListener('turbo:render', onRefresh);
    window.addEventListener('turbo:frame-load', onRefresh);
    window.addEventListener('turbo:before-render', onNav);
    window.addEventListener('pjax:complete', onRefresh);
    window.addEventListener('pjax:end', onRefresh);
    window.addEventListener('pageshow', onRefresh);

    const unpatchHistory = patchHistoryNavigation();

    // Location polling catches Turbo/soft-nav that skip events.
    const hrefPoll = window.setInterval(() => {
      const href = stripModalRouteHref(window.location.href);
      if (href !== lastLocationHref) {
        lastLocationHref = href;
        scheduleSync(50);
        return;
      }
      if (!currentPullsContext()) return;
      if (isModalHostOpen()) return;
      if (needsReapply() || !document.getElementById(PR_TREE_TOGGLE_ID)) {
        scheduleSync(0);
      }
    }, 1000);

    lastLocationHref = stripModalRouteHref(window.location.href);

    return {
      observer,
      disconnect() {
        cancelListExtras();
        observer.disconnect();
        for (const event of ['popstate', 'hashchange', 'pr-tree-location', 'turbo:before-render']) {
          window.removeEventListener(event, onNav);
        }
        for (const event of ['turbo:load', 'turbo:render', 'turbo:frame-load', 'pjax:complete', 'pjax:end', 'pageshow']) {
          window.removeEventListener(event, onRefresh);
        }
        unwatchTabFocus?.();
        unpatchHistory();
        window.clearInterval(hrefPoll);
        clearTimeout(syncTimer);
        clearReapplyTimers();
      },
    };
  }

  return {
    bootstrap,
    applyTreeView,
    restoreOriginalView,
    ensureToggle,
    handlePageChange,
    scheduleSync,
    watchPullsPage,
    needsReapply,
    clearCache,
    patchCachedPr,
    removeCachedPr,
    replaceCachedPrs,
    getCachedForest: () => cachedForest,
    getCachedPrs: () => cachedPrs,
    getCachedRepoKey: () => cachedRepoKey,
    isActive: () => active,
    isTreeModeEnabled: () => treeModeEnabled,
    getToggleButton: () => toggleButton,
  };
}

const bootstrapApi = { createPrTreeApp };

if (typeof module !== 'undefined' && module.exports) {
  module.exports = bootstrapApi;
}
if (typeof globalThis !== 'undefined') {
  (globalThis as any).PRTreeBootstrap = bootstrapApi;
}
