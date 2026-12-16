// TypeScript SoT — assembled by build scripts (classic runtime JS emit)
// Narrow onPatchDetail implementation (extracted for line-budget).

  function runOnPatchDetail(patch: any, owner: any, repo: any, number: any) {
      
        const ack = (status: 'applied' | 'stale' | 'failed', error?: string) => ({
          status,
          ...(error ? { error } : null),
        });
        try {
          if (!patch || typeof patch !== 'object') {
            return ack('failed', 'invalid patch');
          }
          if (!current.open || !current.detail) {
            return ack('stale');
          }
          const hasPartialIdentity = Boolean(owner || repo || number);
          if (
            hasPartialIdentity &&
            (!owner ||
              !repo ||
              !number ||
              String(current.owner || '').toLowerCase() !==
                String(owner).toLowerCase() ||
              String(current.repo || '').toLowerCase() !==
                String(repo).toLowerCase() ||
              Number(current.number) !== Number(number))
          ) {
            return ack('stale');
          }

          const S = detailStoreApi();
          const touchesSupersede =
            typeof S?.patchTouchesSupersedeMeta === 'function'
              ? S.patchTouchesSupersedeMeta(patch)
              : [
                  'assignees',
                  'labels',
                  'requestedReviewers',
                  'milestone',
                  'title',
                  'body',
                  'draft',
                  'state',
                  'merged',
                  'baseRef',
                  'subscribed',
                ].some((k) => Object.prototype.hasOwnProperty.call(patch, k));
          // Meta soft-refresh supersede only — do NOT bump openGen/detailFetchGen.
          if (touchesSupersede) {
            metaRefreshGen += 1;
          }
          // Protect only responses that started before this confirmed write.
          const sideKeys: Record<string, string[]> = {
            comments: ['comments', 'commentsMeta', 'timelineEvents'], reviews: ['reviews'],
            threads: ['reviewComments', 'reviewThreads', 'reviewThreadsMeta', 'viewerPendingReview'],
            files: ['files', 'changedFiles'], commits: ['commits', 'commitsCount'],
            artifacts: ['artifacts'],
          };
          current._sideWriteVersions ||= {};
          for (const [side, keys] of Object.entries(sideKeys)) {
            if (keys.some(k => Object.prototype.hasOwnProperty.call(patch, k))) {
              current._sideWriteVersions[side] = (current._sideWriteVersions[side] || 0) + 1;
            }
          }

          invalidateChangedComparison(patch);
          const next = {
            ...current.detail,
            ...patch,
            avatarUrls: {
              ...(current.detail.avatarUrls || {}),
              ...(patch.avatarUrls && typeof patch.avatarUrls === 'object'
                ? patch.avatarUrls
                : {}),
            },
            _metaSeq: 0,
          };
          // Preserve discard / delete tombstones across partial patches
          if (
            Object.prototype.hasOwnProperty.call(patch, '_deletedReviewCommentIds')
          ) {
            const prevDel = current.detail._deletedReviewCommentIds;
            const nextDel = patch._deletedReviewCommentIds;
            const set = new Set<string>();
            for (const src of [prevDel, nextDel]) {
              if (src instanceof Set) {
                for (const id of src) set.add(String(id));
              } else if (Array.isArray(src)) {
                for (const id of src) if (id != null) set.add(String(id));
              }
            }
            next._deletedReviewCommentIds = set.size ? [...set] : undefined;
          }
          if (
            Object.prototype.hasOwnProperty.call(patch, '_deletedIssueCommentIds')
          ) {
            const prevDel = current.detail._deletedIssueCommentIds;
            const nextDel = patch._deletedIssueCommentIds;
            const set = new Set<string>();
            for (const src of [prevDel, nextDel]) {
              if (src instanceof Set) {
                for (const id of src) set.add(String(id));
              } else if (Array.isArray(src)) {
                for (const id of src) if (id != null) set.add(String(id));
              }
            }
            next._deletedIssueCommentIds = set.size ? [...set] : undefined;
          }
          if (Object.prototype.hasOwnProperty.call(patch, 'assignees')) {
            next.assignees = Array.isArray(patch.assignees)
              ? patch.assignees
              : [];
          }
          if (Object.prototype.hasOwnProperty.call(patch, 'labels')) {
            next.labels = Array.isArray(patch.labels) ? patch.labels : [];
          }
          if (Object.prototype.hasOwnProperty.call(patch, 'requestedReviewers')) {
            next.requestedReviewers = Array.isArray(patch.requestedReviewers)
              ? patch.requestedReviewers
              : [];
          }
          if (Object.prototype.hasOwnProperty.call(patch, 'milestone')) {
            next.milestone = patch.milestone == null ? null : patch.milestone;
          }
          if (S) {
            ensureDetailStore(next);
            // Meta from patch keys only — never re-stamp full merged detail meta.
            const metaPartial =
              typeof S.pickMeta === 'function' ? S.pickMeta(patch) : {};
            if (metaPartial && Object.keys(metaPartial).length) {
              S.applyMeta(current.detailStore, metaPartial, {
                trustEmpty: true,
                source: 'patch',
                sketch: false,
              });
            }
            if (
              Object.prototype.hasOwnProperty.call(
                patch,
                '_deletedIssueCommentIds'
              )
            ) {
              const merged = new Set<string>(
                Array.isArray(current.detailStore?.deletedIssueCommentIds)
                  ? current.detailStore.deletedIssueCommentIds.map(String)
                  : []
              );
              const incomingIds = next._deletedIssueCommentIds;
              if (incomingIds instanceof Set) {
                for (const id of incomingIds) merged.add(String(id));
              } else if (Array.isArray(incomingIds)) {
                for (const id of incomingIds) if (id != null) merged.add(String(id));
              }
              current.detailStore.deletedIssueCommentIds = merged.size
                ? [...merged]
                : null;
            }
            if (Object.prototype.hasOwnProperty.call(patch, 'comments')) {
              S.applyComments(current.detailStore, next.comments, {
                settled: true,
                trustEmpty: true,
                pageMeta: next.commentsMeta,
                timelineEvents: next.timelineEvents,
              });
            } else if (
              Object.prototype.hasOwnProperty.call(patch, 'timelineEvents')
            ) {
              // Meta writes (labels/milestone/…) re-fetch system events without
              // re-sending the full comments list.
              const items = Array.isArray(current.detailStore?.comments?.items)
                ? current.detailStore.comments.items
                : Array.isArray(next.comments)
                  ? next.comments
                  : [];
              S.applyComments(current.detailStore, items, {
                settled: Boolean(current.detailStore?.comments?.settled),
                pageMeta:
                  current.detailStore?.comments?.pageMeta ?? next.commentsMeta,
                timelineEvents: Array.isArray(patch.timelineEvents)
                  ? patch.timelineEvents
                  : [],
              });
            }
            if (
              Object.prototype.hasOwnProperty.call(patch, 'reviewComments') ||
              Object.prototype.hasOwnProperty.call(patch, 'reviewThreads') ||
              Object.prototype.hasOwnProperty.call(patch, 'reviewThreadsMeta') ||
              Object.prototype.hasOwnProperty.call(patch, 'reviewCommentsMeta')
            ) {
              S.applyThreadsFromMergedDetail(current.detailStore, next);
            }
            if (
              Object.prototype.hasOwnProperty.call(patch, 'viewerPendingReview')
            ) {
              S.applyPendingReview(
                current.detailStore,
                next.viewerPendingReview ?? null
              );
            }
            if (
              Object.prototype.hasOwnProperty.call(
                patch,
                '_deletedReviewCommentIds'
              ) ||
              Object.prototype.hasOwnProperty.call(
                patch,
                '_deletedReviewBodies'
              ) ||
              (Object.prototype.hasOwnProperty.call(
                patch,
                'viewerPendingReview'
              ) &&
                patch.viewerPendingReview == null)
            ) {
              if (typeof S.applyDiscardTombstones === 'function') {
                S.applyDiscardTombstones(current.detailStore, next);
              }
            }
            if (Object.prototype.hasOwnProperty.call(patch, 'reviews')) {
              S.applyReviews(current.detailStore, next.reviews, {
                settled: true,
              });
            }
            if (Object.prototype.hasOwnProperty.call(patch, 'files')) {
              S.applyFiles(current.detailStore, next.files, {
                settled: true,
                gitattributesText: next.gitattributesText,
              });
            }
            if (Object.prototype.hasOwnProperty.call(patch, 'commits')) {
              S.applyCommits(current.detailStore, next.commits, {
                settled: true,
              });
            }
            if (Object.prototype.hasOwnProperty.call(patch, 'artifacts')) {
              S.applyArtifacts(
                current.detailStore,
                Array.isArray(next.artifacts) ? next.artifacts : [],
                { settled: true }
              );
            }
            if (Object.prototype.hasOwnProperty.call(patch, 'changedFiles')) {
              S.applyMeta(
                current.detailStore,
                { changedFiles: next.changedFiles },
                { trustEmpty: true, source: 'patch', sketch: false }
              );
            }
            if (Object.prototype.hasOwnProperty.call(patch, 'commitsCount')) {
              S.applyMeta(
                current.detailStore,
                { commitsCount: next.commitsCount },
                { trustEmpty: true, source: 'patch', sketch: false }
              );
            }
            // Body emoji reactions (PR description) — write-through from App
            if (Object.prototype.hasOwnProperty.call(patch, 'bodyReactions')) {
              S.applyMeta(
                current.detailStore,
                {
                  bodyReactions: Array.isArray(patch.bodyReactions)
                    ? patch.bodyReactions
                    : [],
                },
                { trustEmpty: true, source: 'patch', sketch: false }
              );
            }
            publishDetailFromStore();
          } else {
            current.detail = next;
          }
          try {
            const key = detailKey(current.owner, current.repo, current.number);
            // After Discard: write stripped detail (with tombstones). Prefer a
            // full invalidate+set so reopen cannot rehydrate pre-discard IDB
            // snapshots that still hold demoted pending comment bodies.
            // Discard / clear-pending: null VPR + reviewComments write-through
            // (no durable _dropPending latch).
            const discardPatch =
              Object.prototype.hasOwnProperty.call(
                patch,
                'viewerPendingReview'
              ) &&
              patch.viewerPendingReview == null &&
              Object.prototype.hasOwnProperty.call(patch, 'reviewComments');
            if (discardPatch) {
              try {
                if (typeof detailCache.invalidate === 'function') {
                  detailCache.invalidate(key);
                } else if (typeof detailCache.delete === 'function') {
                  detailCache.delete(key);
                }
              } catch {
                /* ignore */
              }
            }
            detailCache.set(key, current.detail);
          } catch {
            /* ignore cache */
          }
          if (
            Object.prototype.hasOwnProperty.call(patch, 'draft') ||
            Object.prototype.hasOwnProperty.call(patch, 'merged') ||
            Object.prototype.hasOwnProperty.call(patch, 'state')
          ) {
            try {
              if (typeof applyOpenPullLifecycle === 'function') {
                applyOpenPullLifecycle(
                  current.owner,
                  current.repo,
                  current.number,
                  {
                    draft: patch.draft,
                    merged: patch.merged,
                    state: patch.state,
                  }
                );
              }
            } catch {
              /* ignore */
            }
          }
          const touchesListRow =
            Object.prototype.hasOwnProperty.call(patch, 'labels') ||
            Object.prototype.hasOwnProperty.call(patch, 'title') ||
            Object.prototype.hasOwnProperty.call(patch, 'draft') ||
            Object.prototype.hasOwnProperty.call(patch, 'assignees') ||
            Object.prototype.hasOwnProperty.call(patch, 'milestone') ||
            Object.prototype.hasOwnProperty.call(patch, 'comments') ||
            Object.prototype.hasOwnProperty.call(patch, 'baseRef') ||
            Object.prototype.hasOwnProperty.call(patch, 'headRef');
          if (touchesListRow) {
            try {
              applyOpenDetailToListRow({
                number: current.number,
                detail: current.detail,
                forceLabels: Object.prototype.hasOwnProperty.call(
                  patch,
                  'labels'
                ),
              });
            } catch {
              /* ignore */
            }
          }
          render();
          return ack('applied');
        } catch (err: any) {
          return ack('failed', err?.message || String(err));
        }
      
  }

