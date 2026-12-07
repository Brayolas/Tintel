import type { NotebookPage } from '../types/tintel';
import { db, getPageStrokes } from '../db/database';
import { encodeCanvasToBytes, loadAssetAsObjectUrl } from '../db/assetManager';
import { isPageDehydrated } from '../db/pageMemoryManager';
import { renderPaperTemplate, renderTextBoxesToCanvas } from '../engine/paperEngine';
import { isPaperColorDark, renderOrderedPageStrokes } from '../tools/writing/writingEngine';

import { resolvePageDimensions } from './pageSizes';

export const THUMB_PAGE_WIDTH = 820;
export const THUMB_PAGE_HEIGHT = 1120;
const THUMB_SCALE = 0.28;
const MAX_MEMORY_THUMB_CACHE = 200;
const MAX_CONCURRENT_JOBS = 2;

interface ThumbCacheEntry {
  sig: string;
  url: string;
  isObjectUrl: boolean;
}

const memoryThumbCache = new Map<string, ThumbCacheEntry>();

const imageElementCache = new Map<string, HTMLImageElement>();
const imagePendingListeners = new Map<string, Set<() => void>>();

function setMemoryThumbCache(
  pageId: string,
  sig: string,
  url: string,
  isObjectUrl: boolean
): void {
  const prev = memoryThumbCache.get(pageId);
  if (prev) {
    if (prev.url !== url && prev.isObjectUrl) {
      try {
        URL.revokeObjectURL(prev.url);
      } catch {}
    }
    memoryThumbCache.delete(pageId);
  }
  memoryThumbCache.set(pageId, { sig, url, isObjectUrl });
  while (memoryThumbCache.size > MAX_MEMORY_THUMB_CACHE) {
    const oldestKey = memoryThumbCache.keys().next().value;
    if (!oldestKey) break;
    const evicted = memoryThumbCache.get(oldestKey);
    memoryThumbCache.delete(oldestKey);
    if (evicted?.isObjectUrl) {
      try {
        URL.revokeObjectURL(evicted.url);
      } catch {}
    }
  }
}

export function getCachedThumbnailUrl(
  pageId: string,
  expectedSig: string,
  acceptAnyIfDehydrated = false
): string | null {
  const cached = memoryThumbCache.get(pageId);
  if (!cached) return null;
  if (cached.sig === expectedSig || (acceptAnyIfDehydrated && isPageDehydrated(pageId))) {
    memoryThumbCache.delete(pageId);
    memoryThumbCache.set(pageId, cached);
    return cached.url;
  }
  return null;
}

export function invalidatePageThumbnail(pageId: string): void {
  const prev = memoryThumbCache.get(pageId);
  if (prev) {
    memoryThumbCache.delete(pageId);
    if (prev.isObjectUrl) {
      try {
        URL.revokeObjectURL(prev.url);
      } catch {}
    }
  }
}

export async function loadPersistedThumbnail(
  pageId: string,
  expectedSig: string,
  acceptAnyIfDehydrated = false
): Promise<string | null> {
  const memUrl = getCachedThumbnailUrl(pageId, expectedSig, acceptAnyIfDehydrated);
  if (memUrl) return memUrl;

  try {
    const rec = await db.pageThumbnails.get(pageId);
    if (!rec || !rec.bytes || rec.bytes.byteLength === 0) return null;
    if (rec.sig !== expectedSig && !(acceptAnyIfDehydrated && isPageDehydrated(pageId))) {
      return null;
    }
    const copy = new Uint8Array(rec.bytes.byteLength);
    copy.set(rec.bytes);
    const blob = new Blob([copy], { type: 'image/webp' });
    const objUrl = URL.createObjectURL(blob);
    setMemoryThumbCache(pageId, rec.sig, objUrl, true);
    return objUrl;
  } catch {
    return null;
  }
}

function getOrLoadImageAsync(src: string): Promise<HTMLImageElement | null> {
  const cached = imageElementCache.get(src);
  if (cached && cached.complete && cached.naturalWidth > 0) {
    imageElementCache.delete(src);
    imageElementCache.set(src, cached);
    return Promise.resolve(cached);
  }
  return new Promise((resolve) => {
    if (cached) {
      let listeners = imagePendingListeners.get(src);
      if (!listeners) {
        listeners = new Set();
        imagePendingListeners.set(src, listeners);
      }
      listeners.add(() => resolve(imageElementCache.get(src) || null));
      return;
    }

    if (imageElementCache.size > 60) {
      for (const candidateKey of imageElementCache.keys()) {
        if (!imagePendingListeners.has(candidateKey)) {
          imageElementCache.delete(candidateKey);
          break;
        }
      }
    }

    const listeners = new Set<() => void>([() => resolve(imageElementCache.get(src) || null)]);
    imagePendingListeners.set(src, listeners);

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const pending = imagePendingListeners.get(src);
      imagePendingListeners.delete(src);
      pending?.forEach((cb) => cb());
    };
    img.onerror = () => {
      imageElementCache.delete(src);
      const pending = imagePendingListeners.get(src);
      imagePendingListeners.delete(src);
      pending?.forEach((cb) => cb());
    };
    img.src = src;
    imageElementCache.set(src, img);
  });
}

interface ThumbnailJob {
  page: NotebookPage;
  sig: string;
  cancelled: boolean;
  onReady: (url: string) => void;
}

const jobQueue: ThumbnailJob[] = [];
let activeJobsCount = 0;
let idleScheduled = false;

function scheduleQueuePump(): void {
  if (idleScheduled || jobQueue.length === 0 || activeJobsCount >= MAX_CONCURRENT_JOBS) {
    return;
  }
  idleScheduled = true;
  const runner = () => {
    idleScheduled = false;
    pumpThumbnailQueue();
  };
  if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
    (
      window as unknown as {
        requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => void;
      }
    ).requestIdleCallback(runner, { timeout: 140 });
  } else {
    setTimeout(runner, 24);
  }
}

function pumpThumbnailQueue(): void {
  while (activeJobsCount < MAX_CONCURRENT_JOBS && jobQueue.length > 0) {
    const job = jobQueue.shift();
    if (!job || job.cancelled) continue;

    activeJobsCount++;
    void executeThumbnailJob(job).finally(() => {
      activeJobsCount = Math.max(0, activeJobsCount - 1);
      scheduleQueuePump();
    });
  }
}

async function executeThumbnailJob(job: ThumbnailJob): Promise<void> {
  const { page, sig } = job;
  if (job.cancelled) return;

  const { width: pageW, height: pageH } = resolvePageDimensions(page);
  const thumbScale = Math.min(THUMB_SCALE, 320 / Math.max(pageW, pageH));
  const thumbW = Math.max(1, Math.round(pageW * thumbScale));
  const thumbH = Math.max(1, Math.round(pageH * thumbScale));
  const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
  const targetW = Math.max(1, Math.round(thumbW * dpr));
  const targetH = Math.max(1, Math.round(thumbH * dpr));

  const bgUrl =
    page.pdfBackground ||
    (page.pdfBackgroundAssetId
      ? (await loadAssetAsObjectUrl(page.pdfBackgroundAssetId)) || undefined
      : undefined);
  if (job.cancelled) return;

  const resolvedImgUrls = new Map<string, string>();
  if (page.images && page.images.length > 0) {
    for (const item of page.images) {
      const src =
        item.dataUrl || (item.assetId ? await loadAssetAsObjectUrl(item.assetId) : null);
      if (src) resolvedImgUrls.set(item.id, src);
      if (job.cancelled) return;
    }
  }

  let strokesToDraw = page.strokes || [];
  if (
    strokesToDraw.length === 0 &&
    (isPageDehydrated(page.id) || (page.strokeCount ?? 0) > 0)
  ) {
    try {
      const loaded = await getPageStrokes(page.id);
      if (job.cancelled) return;
      if (loaded.length > 0) {
        strokesToDraw = loaded;
      }
    } catch {}
  }

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const scale = thumbScale * dpr;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, pageW, pageH);

    const hasPdfBg = Boolean(page.pdfBackground || page.pdfBackgroundAssetId);
    if (bgUrl) {
      const bgImg = await getOrLoadImageAsync(bgUrl);
      if (job.cancelled) return;
      if (bgImg && bgImg.naturalWidth > 0) {
        ctx.drawImage(bgImg, 0, 0, pageW, pageH);
      } else {
        renderPaperTemplate(
          ctx,
          pageW,
          pageH,
          page.template,
          page.paperColor
        );
      }
    } else {
      renderPaperTemplate(
        ctx,
        pageW,
        pageH,
        page.template,
        page.paperColor
      );
    }

    if (page.images && page.images.length > 0) {
      for (const item of page.images) {
        const src = resolvedImgUrls.get(item.id);
        if (!src) continue;
        const imgEl = await getOrLoadImageAsync(src);
        if (job.cancelled) return;
        if (imgEl && imgEl.naturalWidth > 0) {
          ctx.save();
          if (item.rotation) {
            const cx = item.x + item.width / 2;
            const cy = item.y + item.height / 2;
            ctx.translate(cx, cy);
            ctx.rotate((item.rotation * Math.PI) / 180);
            ctx.drawImage(imgEl, -item.width / 2, -item.height / 2, item.width, item.height);
          } else {
            ctx.drawImage(imgEl, item.x, item.y, item.width, item.height);
          }
          ctx.restore();
        }
      }
    }

    const paperIsDark = isPaperColorDark(page.paperColor, hasPdfBg);
    if (strokesToDraw.length > 0) {
      renderOrderedPageStrokes(ctx, strokesToDraw, null, {
        paperIsDark,
        paperColor: page.paperColor,
        studyTapeFilter: 'exclude',
      });
    }

    renderTextBoxesToCanvas(ctx, page.textBoxes);

    if (strokesToDraw.some((s) => s.isStudyTape)) {
      renderOrderedPageStrokes(ctx, strokesToDraw, null, {
        paperIsDark,
        paperColor: page.paperColor,
        studyTapeFilter: 'only',
      });
    }

    const encoded = await encodeCanvasToBytes(canvas, 'image/webp', 0.78);
    if (job.cancelled) return;

    const bytesCopy = new Uint8Array(encoded.bytes.byteLength);
    bytesCopy.set(encoded.bytes);
    const blob = new Blob([bytesCopy], { type: encoded.mimeType || 'image/webp' });
    const objUrl = URL.createObjectURL(blob);
    setMemoryThumbCache(page.id, sig, objUrl, true);

    try {
      await db.pageThumbnails.put({
        pageId: page.id,
        notebookId: page.notebookId,
        sig,
        bytes: bytesCopy,
        updatedAt: Date.now(),
      });
    } catch {}

    if (!job.cancelled) {
      job.onReady(objUrl);
    }
  } finally {
    // Liberar de inmediato canvas temporal y buffer de trazos local
    canvas.width = 0;
    canvas.height = 0;
  }
}

export function enqueueThumbnailRender(
  page: NotebookPage,
  sig: string,
  onReady: (url: string) => void
): () => void {
  const job: ThumbnailJob = {
    page,
    sig,
    cancelled: false,
    onReady,
  };
  jobQueue.push(job);
  scheduleQueuePump();
  return () => {
    job.cancelled = true;
  };
}
