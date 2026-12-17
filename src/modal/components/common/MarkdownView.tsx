import React, {
  useMemo,
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useCallback,
} from 'react';
// memo for render isolation
import { parseSuggestionFences, splitSuggestionSegments } from '@lib/pr-edit-api';
import {
  splitMarkdownSegments,
  expandEmojiShortcodes,
} from '@lib/markdown-composer';
import { markSearchInHtml } from '@lib/search-index';
import { getHljsLoadedEpoch, onHljsLanguagesChanged } from '@lib/hljs-lazy';
import { MermaidBlock } from './MermaidBlock';
import { SuggestionBlock } from './SuggestionBlock';
import { ImageViewer } from './ImageViewer';
import { renderMdHtml } from './utils';
import {
  rewriteMarkdownMediaHtml,
  stampMarkdownAlignAttrs,
} from '../../lib/markdown-preview';
import './MarkdownView.css';

type CachedVideo = {
  node: HTMLVideoElement;
  src: string;
  owner: HTMLElement | null;
  lastUsed: number;
};

type VideoCacheScope = {
  host: HTMLElement;
  root: HTMLElement;
  entries: CachedVideo[];
};

const videoCacheScopes = new WeakMap<HTMLElement, VideoCacheScope>();
const MAX_CACHED_VIDEOS = 12;

function clearVideoCacheScope(scope: VideoCacheScope) {
  for (const entry of scope.entries) {
    try {
      entry.node.pause();
      entry.node.removeAttribute('src');
      entry.node.load();
      entry.node.remove();
    } catch {
      /* ignore detached media cleanup */
    }
  }
  scope.entries.length = 0;
  scope.root.remove();
  videoCacheScopes.delete(scope.host);
}

function videoCacheScopeFor(segment: HTMLElement): VideoCacheScope | null {
  const host = segment.closest<HTMLElement>('#prp-modal-host, #prp-page-embed');
  if (!host) return null;
  const current = videoCacheScopes.get(host);
  if (current?.root.isConnected) return current;
  if (current) clearVideoCacheScope(current);

  const root = document.createElement('div');
  root.className = 'prp-video-element-cache';
  root.setAttribute('data-prp-video-cache', '1');
  root.setAttribute('aria-hidden', 'true');
  root.inert = true;
  root.style.cssText =
    'position:fixed;left:-10000px;top:0;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none;';
  document.documentElement.appendChild(root);
  const scope = { host, root, entries: [] as any[] };
  videoCacheScopes.set(host, scope);
  return scope;
}

function mountCachedVideos(segment: HTMLElement) {
  const scope = videoCacheScopeFor(segment);
  if (!scope) return undefined;
  const mounted: CachedVideo[] = [];
  for (const candidate of segment.querySelectorAll<HTMLVideoElement>(
    'video.prp-md-video[src]'
  )) {
    const src = String(candidate.getAttribute('src') || '').trim();
    if (!src) continue;
    let entry = scope.entries.find(
      (item) =>
        item.src === src &&
        item.owner == null &&
        item.node.parentElement === scope.root
    );
    if (entry) {
      candidate.replaceWith(entry.node);
    } else {
      entry = { node: candidate, src, owner: null, lastUsed: 0 };
      scope.entries.push(entry);
    }
    entry.owner = segment;
    entry.lastUsed = Date.now();
    mounted.push(entry);
  }

  return () => {
    for (const entry of mounted) {
      if (entry.owner !== segment) continue;
      if (scope.root.isConnected) scope.root.appendChild(entry.node);
      entry.owner = null;
      entry.lastUsed = Date.now();
    }
    const idle = scope.entries
      .filter((entry) => entry.owner == null)
      .sort((a, b) => a.lastUsed - b.lastUsed);
    while (scope.entries.length > MAX_CACHED_VIDEOS && idle.length) {
      const entry = idle.shift()!;
      try {
        entry.node.pause();
        entry.node.removeAttribute('src');
        entry.node.load();
        entry.node.remove();
      } catch {
        /* ignore detached media cleanup */
      }
      scope.entries.splice(scope.entries.indexOf(entry), 1);
    }
    window.setTimeout(() => {
      const shell = scope.host.querySelector('.prp-overlay, .prp-embed-main');
      if (!scope.host.isConnected || !shell) clearVideoCacheScope(scope);
    }, 0);
  };
}

// Reserve the intrinsic size before paint when virtualization remounts an
// image. Keep author dimensions, and let max-width / height:auto scale it.
const imageSizes = new Map<string, { width: number; height: number }>();

function reserveImageSizes(segment: HTMLElement) {
  const remember = (img: HTMLImageElement) => {
    const { naturalWidth: width, naturalHeight: height } = img;
    if (!width || !height) return;
    imageSizes.set(img.src, { width, height });
    if (imageSizes.size > 512) imageSizes.delete(imageSizes.keys().next().value!);
  };
  const onLoad = (event: Event) => {
    if (event.target instanceof HTMLImageElement) remember(event.target);
  };
  segment.addEventListener('load', onLoad, true);
  for (const img of segment.querySelectorAll<HTMLImageElement>('img[src]')) {
    if (img.complete) {
      remember(img);
      continue;
    }
    const size = imageSizes.get(img.src);
    if (!size || img.hasAttribute('height')) continue;
    if (!img.hasAttribute('width')) img.width = size.width;
    img.style.aspectRatio = `auto ${size.width} / ${size.height}`;
  }
  return () => segment.removeEventListener('load', onLoad, true);
}

// React 19 writes a fresh dangerouslySetInnerHTML object back to the DOM on
// every render. Keep identical HTML mounted so video playback/fullscreen state
// survives virtual-row height updates; changed HTML still renders normally.
const MdHtmlSegment = memo(function MdHtmlSegment({ html }: { html: string }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const segment = ref.current;
    if (!segment) return undefined;
    const releaseImages = reserveImageSizes(segment);
    const releaseVideos = mountCachedVideos(segment);
    return () => {
      releaseImages();
      releaseVideos?.();
    };
  }, [html]);
  return (
    <div
      ref={ref}
      dangerouslySetInnerHTML={{
        __html: html,
      }}
    />
  );
});

function MarkdownViewImpl({
  source,
  className = '',
  onApplySuggestion,
  canApplySuggestion,
  actionBusy,
  onRegisterApply,
  linkCtx,
  /** When set, inject search marks into rendered markdown HTML */
  searchQuery = '',
  /** Plain-text start offset for current match (decoded textContent space) */
  searchCurrentStart = null,
  /** 0-based occurrence among matches in this block for current mark */
  searchOccurrenceIndex = null,
}: any) {
  const raw = source == null || source === '' ? '_No content_' : String(source);
  /** Re-render fenced blocks when a lazy grammar finishes loading */
  const [hljsEpoch, setHljsEpoch] = useState(() => getHljsLoadedEpoch());
  const [imageViewer, setImageViewer] = useState<{
    src: string;
    alt: string;
  } | null>(null);

  useEffect(() => {
    const off = onHljsLanguagesChanged(() => {
      setHljsEpoch((n) => Math.max(n + 1, getHljsLoadedEpoch()));
    });
    const cur = getHljsLoadedEpoch();
    setHljsEpoch((n) => (cur > n ? cur : n));
    return off;
  }, []);

  const openImageFromEvent = useCallback((e: React.MouseEvent | React.KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (!t || t.tagName !== 'IMG') return;
    const img = t as HTMLImageElement;
    // Skip avatars / chrome that might nest under .prp-md accidentally
    if (img.closest?.('.prp-avatar, .prp-icon-btn, a.prp-user-link')) return;
    const src = String(img.currentSrc || img.src || '').trim();
    if (!src) return;
    e.preventDefault();
    e.stopPropagation();
    setImageViewer({
      src,
      alt: String(img.alt || img.getAttribute('title') || 'Image'),
    });
  }, []);

  const suggestions =
    typeof parseSuggestionFences === 'function' ? parseSuggestionFences(raw) : [];
  const segments = useMemo(() => {
    // Split mermaid first, then peel suggestion fences from md segments for rich render
    const base =
      typeof splitMarkdownSegments === 'function'
        ? splitMarkdownSegments(raw)
        : [{ type: 'md', content: raw }];
    const out = [];
    for (const seg of base) {
      if (seg.type !== 'md') {
        out.push(seg);
        continue;
      }
      const parts =
        typeof splitSuggestionSegments === 'function'
          ? splitSuggestionSegments(seg.content || '')
          : [{ type: 'md', content: seg.content || '' }];
      out.push(...parts);
    }
    return out.length ? out : [{ type: 'md', content: raw }];
  }, [raw]);

  // Parse + sanitize + link/media rewrite once per source/ctx — not on every
  // parent re-render (callers rebuild `linkCtx` objects each render).
  const ctxOwner = linkCtx?.owner;
  const ctxRepo = linkCtx?.repo;
  const ctxRef = linkCtx?.ref;
  const ctxFilePath = linkCtx?.filePath;
  const ctxWebOrigin = linkCtx?.webOrigin;
  // Callers pass a fresh `[]` when a repo has none; normalize so the memo holds.
  const ctxMagicLinks = linkCtx?.magicLinks?.length ? linkCtx.magicLinks : undefined;
  const segmentHtml = useMemo(() => {
    const ctx = {
      owner: ctxOwner,
      repo: ctxRepo,
      ref: ctxRef,
      filePath: ctxFilePath,
      webOrigin: ctxWebOrigin,
      magicLinks: ctxMagicLinks,
    };
    return segments.map((seg) => {
      if (seg.type === 'mermaid' || seg.type === 'suggestion') return '';
      // Expand :shortcode: for preview + feed (GitHub-style)
      const mdSource =
        typeof expandEmojiShortcodes === 'function'
          ? expandEmojiShortcodes(seg.content || '')
          : seg.content || '';
      let html = renderMdHtml(mdSource, ctx);
      if (typeof rewriteMarkdownMediaHtml === 'function') {
        html = rewriteMarkdownMediaHtml(html, ctx);
      }
      if (typeof stampMarkdownAlignAttrs === 'function') {
        html = stampMarkdownAlignAttrs(html);
      }
      return html;
    });
    // hljsEpoch invalidates after lazy language load so fences re-highlight
  }, [
    segments,
    hljsEpoch,
    ctxOwner,
    ctxRepo,
    ctxRef,
    ctxFilePath,
    ctxWebOrigin,
    ctxMagicLinks,
  ]);

  const q = String(searchQuery || '').trim();
  // The active occurrence index counts across the whole body; each html
  // segment is marked on its own, so shift it by the matches marked before.
  let occBefore = 0;

  return (
    <div
      className={`prp-md ${className}`.trim()}
      onClick={openImageFromEvent}
      onDoubleClick={openImageFromEvent}
    >
      {segments.map((seg, i) => {
        if (q && (seg.type === 'mermaid' || seg.type === 'suggestion')) {
          // Unmarked here, but the find index counts its source matches.
          const lower = String(seg.content || '').toLowerCase();
          const ql = q.toLowerCase();
          for (let at = lower.indexOf(ql); at >= 0; at = lower.indexOf(ql, at + ql.length)) {
            occBefore += 1;
          }
        }
        if (seg.type === 'mermaid') {
          return <MermaidBlock key={`m-${i}`} code={seg.content} />;
        }
        if (seg.type === 'suggestion') {
          return (
            <SuggestionBlock
              key={`s-${i}`}
              content={seg.content}
              canApply={Boolean(canApplySuggestion)}
              actionBusy={actionBusy}
              onApply={() => onApplySuggestion?.(seg.content, suggestions)}
              onRegisterApply={onRegisterApply}
            />
          );
        }
        let html = segmentHtml[i] || '';
        if (q && typeof markSearchInHtml === 'function') {
          const hasOcc =
            searchOccurrenceIndex != null &&
            Number.isFinite(Number(searchOccurrenceIndex));
          const stats = { count: 0 };
          html = markSearchInHtml(html, q, {
            stats,
            // currentStart is a source offset: only meaningful without an
            // occurrence index (it never lines up with rendered text).
            currentStart: hasOcc ? null : searchCurrentStart,
            occurrenceIndex: hasOcc
              ? Number(searchOccurrenceIndex) - occBefore
              : null,
          });
          occBefore += stats.count;
        }
        return (
          <MdHtmlSegment
            key={`h-${i}`}
            html={html}
          />
        );
      })}
      {imageViewer ? (
        <ImageViewer
          src={imageViewer.src}
          alt={imageViewer.alt}
          title={imageViewer.alt || 'Image'}
          onClose={() => setImageViewer(null)}
        />
      ) : null}
    </div>
  );
}

export const MarkdownView = memo(MarkdownViewImpl);
export default MarkdownView;
