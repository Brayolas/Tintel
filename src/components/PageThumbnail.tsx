import React, { useEffect, useMemo, useState } from 'react';
import type { NotebookPage } from '../types/tintel';
import { isPageDehydrated } from '../db/pageMemoryManager';
import { resolvePageDimensions } from '../utils/pageSizes';
import {
  enqueueThumbnailRender,
  getCachedThumbnailUrl,
  loadPersistedThumbnail,
} from '../utils/thumbnailQueue';

export interface PageThumbnailProps {
  page: NotebookPage;
}

function fnv1aUpdate(hash: number, str: string): number {
  let h = hash;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h;
}

export function buildVisualThumbSignature(page: NotebookPage): string {
  const dehydrated = isPageDehydrated(page.id);
  const strokes = page.strokes || [];
  const imgs = page.images || [];
  const tbs = page.textBoxes || [];

  let strokePart: string;
  if (dehydrated) {
    strokePart = `dehydrated:${page.strokeCount ?? 0}`;
  } else {
    let h = 0x811c9dc5;
    for (let i = 0; i < strokes.length; i++) {
      const s = strokes[i];
      const b = s.bbox;
      h = fnv1aUpdate(
        h,
        `${s.id}|${s.tool}|${s.color}|${Math.round((s.size || 0) * 10)}|${Math.round((s.opacity ?? 1) * 100)}|${s.lineStyle || 'solid'}|${s.highlighterTip || ''}|${s.layerPlacement || ''}|${s.isStudyTape ? 1 : 0}|${s.isConstructionGuide ? 1 : 0}|${s.shapeKind || ''}|${s.points.length}|${b ? `${Math.round(b.minX)},${Math.round(b.minY)},${Math.round(b.maxX)},${Math.round(b.maxY)}` : ''};`
      );
    }
    strokePart = `${strokes.length}:${(h >>> 0).toString(16)}`;
  }

  let imgHash = 0x811c9dc5;
  for (const i of imgs) {
    imgHash = fnv1aUpdate(
      imgHash,
      `${i.id}:${i.assetId || i.dataUrl.length}:${Math.round(i.x)},${Math.round(i.y)},${Math.round(i.width)},${Math.round(i.height)},${Math.round(i.rotation || 0)};`
    );
  }
  const imgPart = `${imgs.length}:${(imgHash >>> 0).toString(16)}`;

  let tbHash = 0x811c9dc5;
  for (const t of tbs) {
    tbHash = fnv1aUpdate(
      tbHash,
      `${t.id}:${t.text || ''}:${t.fontSize}:${t.fontFamily}:${t.color}:${t.bold ? 1 : 0}${t.italic ? 1 : 0}${t.underline ? 1 : 0}:${t.alignment || 'l'}:${Math.round(t.x)},${Math.round(t.y)},${Math.round(t.width || 0)},${Math.round(t.height || 0)},${Math.round(t.rotation || 0)};`
    );
  }
  const tbPart = `${tbs.length}:${(tbHash >>> 0).toString(16)}`;

  const bgPart =
    page.pdfBackgroundAssetId ||
    (page.pdfBackground ? `inline_${page.pdfBackground.length}` : '0');

  const { width: pageW, height: pageH } = resolvePageDimensions(page);
  return `${page.id}|${page.template}|${page.paperColor}|${pageW}x${pageH}|${bgPart}|${strokePart}|${imgPart}|${tbPart}`;
}

export const PageThumbnail: React.FC<PageThumbnailProps> = React.memo(({ page }) => {
  const thumbSig = useMemo(() => buildVisualThumbSignature(page), [page]);
  const [thumbUrl, setThumbUrl] = useState<string | null>(() =>
    getCachedThumbnailUrl(page.id, thumbSig, true)
  );

  useEffect(() => {
    const memHit = getCachedThumbnailUrl(page.id, thumbSig, true);
    if (memHit) {
      setThumbUrl(memHit);
      return;
    }

    let cancelled = false;
    let cancelJob: (() => void) | null = null;
    let timer: number | null = null;

    const loadOrEnqueue = async () => {
      const persistedUrl = await loadPersistedThumbnail(page.id, thumbSig, true);
      if (cancelled) return;
      if (persistedUrl) {
        setThumbUrl(persistedUrl);
        return;
      }

      const delayMs = isPageDehydrated(page.id) ? 0 : 120;
      const startEnqueue = () => {
        if (cancelled) return;
        cancelJob = enqueueThumbnailRender(page, thumbSig, (readyUrl) => {
          if (!cancelled) {
            setThumbUrl(readyUrl);
          }
        });
      };

      if (delayMs === 0) {
        startEnqueue();
      } else {
        timer = window.setTimeout(startEnqueue, delayMs);
      }
    };

    void loadOrEnqueue();

    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      if (cancelJob) cancelJob();
    };
  }, [page, thumbSig]);

  return (
    <div className="w-full h-full relative">
      {thumbUrl ? (
        <img
          src={thumbUrl}
          alt=""
          draggable={false}
          className="block w-full h-full object-contain pointer-events-none select-none"
        />
      ) : (
        <div className="w-full h-full" />
      )}
    </div>
  );
});
