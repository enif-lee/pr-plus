import React, { useMemo } from 'react';
import { useT } from '@lib/locale-context';
import {
  artifactCommitStatus,
  shortCommitSha,
  sortPrArtifacts,
  type PrArtifact,
} from '@lib/pr-artifacts';
import { IconPackage } from '@common/icons';

function typeLabelKey(type: PrArtifact['type']): string {
  if (type === 'embedded_html') return 'artifacts_type_embedded_html';
  if (type === 'plan') return 'artifacts_type_plan';
  if (type === 'link') return 'artifacts_type_link';
  return 'artifacts_type_generic';
}

export function AsideArtifactsList({
  artifacts = [],
  headSha = null,
  onOpenArtifact,
}: {
  artifacts?: PrArtifact[];
  headSha?: string | null;
  onOpenArtifact?: (artifactNumber: number) => void;
}) {
  const t = useT();
  const sorted = useMemo(
    () => sortPrArtifacts(artifacts, headSha),
    [artifacts, headSha]
  );

  if (!sorted.length) {
    return <div className="prp-muted">{t('artifacts_empty')}</div>;
  }

  return (
    <ul className="prp-list prp-aside-artifacts" data-prp-aside-artifacts="1">
      {sorted.map((art) => {
        const status = artifactCommitStatus(art, headSha);
        const statusLabel =
          status === 'current'
            ? t('artifacts_status_current')
            : status === 'outdated'
              ? t('artifacts_status_outdated', {
                  sha: shortCommitSha(art.commitOid),
                })
              : t('artifacts_status_unpinned');
        return (
          <li
            key={art.number > 0 ? `n:${art.number}` : String(art.id)}
            className="prp-aside-artifacts__item"
          >
            <button
              type="button"
              className="prp-aside-artifacts__btn"
              onClick={() => onOpenArtifact?.(art.number)}
              title={`${art.name} · ${statusLabel}`}
              data-prp-artifact-item={String(art.number)}
            >
              <span
                className={`prp-aside-artifacts__dot prp-aside-artifacts__dot--${status}`}
                aria-hidden="true"
              />
              <IconPackage size={14} className="prp-aside-artifacts__icon" />
              <span className="prp-aside-artifacts__name">{art.name}</span>
              <span className="prp-aside-artifacts__type">
                {t(typeLabelKey(art.type))}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export default AsideArtifactsList;
