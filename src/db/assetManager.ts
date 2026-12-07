import type { Notebook, NotebookPage, PageImage, ReusableElement } from '../types/tintel';
import { getStorageAdapter } from './storageAdapter';

const MAX_OBJECT_URL_CACHE = 48;
const MAX_DATA_URL_CACHE = 12;

const objectUrlLruCache = new Map<string, string>();
const inflightObjectUrlLoads = new Map<string, Promise<string | null>>();
const memoryDataUrlCache = new Map<string, string>();
const uploadedAssetIds = new Set<string>();

function putBoundedDataUrlCache(assetId: string, dataUrl: string): void {
  if (memoryDataUrlCache.has(assetId)) {
    memoryDataUrlCache.delete(assetId);
  }
  memoryDataUrlCache.set(assetId, dataUrl);
  while (memoryDataUrlCache.size > MAX_DATA_URL_CACHE) {
    const oldestKey = memoryDataUrlCache.keys().next().value;
    if (!oldestKey) break;
    memoryDataUrlCache.delete(oldestKey);
  }
}

function putBoundedObjectUrlCache(assetId: string, url: string): void {
  if (objectUrlLruCache.has(assetId)) {
    objectUrlLruCache.delete(assetId);
  }
  objectUrlLruCache.set(assetId, url);
  while (objectUrlLruCache.size > MAX_OBJECT_URL_CACHE) {
    const oldestKey = objectUrlLruCache.keys().next().value;
    if (!oldestKey) break;
    const evictedUrl = objectUrlLruCache.get(oldestKey);
    objectUrlLruCache.delete(oldestKey);
    if (
      evictedUrl &&
      evictedUrl.startsWith('blob:') &&
      typeof URL !== 'undefined' &&
      typeof URL.revokeObjectURL === 'function'
    ) {
      setTimeout(() => {
        try {
          URL.revokeObjectURL(evictedUrl);
        } catch {}
      }, 5000);
    }
  }
}

export function resetAssetManagerCachesForTests(): void {
  for (const url of objectUrlLruCache.values()) {
    if (url.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try {
        URL.revokeObjectURL(url);
      } catch {}
    }
  }
  objectUrlLruCache.clear();
  inflightObjectUrlLoads.clear();
  memoryDataUrlCache.clear();
  uploadedAssetIds.clear();
}

export function peekAssetObjectUrl(assetId?: string | null): string | undefined {
  if (!assetId) return undefined;
  const cached = objectUrlLruCache.get(assetId);
  if (!cached) return undefined;
  objectUrlLruCache.delete(assetId);
  objectUrlLruCache.set(assetId, cached);
  return cached;
}

/**
 * Resuelve perezosamente un `assetId` a un `blob:...` ObjectURL acotado por LRU,
 * evitando mantener cadenas Base64 UTF-16 gigantes en RAM o IndexedDB (O1).
 */
export async function loadAssetAsObjectUrl(assetId: string): Promise<string | null> {
  if (!assetId) return null;
  const existing = peekAssetObjectUrl(assetId);
  if (existing) return existing;

  const inflight = inflightObjectUrlLoads.get(assetId);
  if (inflight) return inflight;

  const promise = (async () => {
    const asset = await getStorageAdapter().getAsset(assetId);
    if (!asset) return null;
    uploadedAssetIds.add(assetId);

    let url: string;
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const copy = new Uint8Array(asset.bytes.byteLength);
      copy.set(asset.bytes);
      const blob = new Blob([copy], { type: asset.mimeType || 'application/octet-stream' });
      url = URL.createObjectURL(blob);
    } else {
      url = bytesToDataUrl(asset.bytes, asset.mimeType);
    }
    putBoundedObjectUrlCache(assetId, url);
    return url;
  })();

  inflightObjectUrlLoads.set(assetId, promise);
  try {
    return await promise;
  } finally {
    inflightObjectUrlLoads.delete(assetId);
  }
}

/**
 * Calcula un hash determinista (SHA-256 via WebCrypto con fallback FNV-1a extendido) para deduplicar binarios.
 */
export async function computeBytesHash(bytes: Uint8Array): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    try {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch {}
  }
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < bytes.length; i++) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= bytes[i] + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `fnv_${(h1 >>> 0).toString(16).padStart(8, '0')}_${(h2 >>> 0).toString(16).padStart(8, '0')}_${bytes.length}`;
}

export function dataUrlToBytes(dataUrl: string): { bytes: Uint8Array; mimeType: string } | null {
  if (!dataUrl || !dataUrl.startsWith('data:')) return null;
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return null;
  const header = dataUrl.slice(5, commaIdx);
  const mimeType = header.split(';')[0] || 'application/octet-stream';
  const isBase64 = header.includes(';base64');
  const payload = dataUrl.slice(commaIdx + 1);
  if (!isBase64) {
    const decoded = decodeURIComponent(payload);
    return { bytes: new TextEncoder().encode(decoded), mimeType };
  }
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return { bytes, mimeType };
}

export function bytesToDataUrl(bytes: Uint8Array, mimeType: string): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...sub);
  }
  return `data:${mimeType};base64,${btoa(binary)}`;
}

/**
 * Codifica un canvas directamente a binario (WebP/PNG) evitando cadenas Base64 intermedias en RAM,
 * con respaldo seguro si `canvas.toBlob` no esta disponible.
 */
export async function encodeCanvasToBytes(
  canvas: HTMLCanvasElement,
  mimeType = 'image/webp',
  quality = 0.88
): Promise<{ bytes: Uint8Array; mimeType: string }> {
  if (typeof canvas.toBlob === 'function') {
    const blob = await new Promise<Blob | null>((resolve) => {
      try {
        canvas.toBlob((b) => resolve(b), mimeType, quality);
      } catch {
        resolve(null);
      }
    });
    if (blob && blob.size > 0) {
      const buf = await blob.arrayBuffer();
      return {
        bytes: new Uint8Array(buf),
        mimeType: blob.type || mimeType,
      };
    }
  }

  const fallbackUrl = canvas.toDataURL(mimeType, quality);
  const parsed = dataUrlToBytes(fallbackUrl);
  if (!parsed) {
    throw new Error('No se pudo codificar el lienzo a binario.');
  }
  return parsed;
}

/**
 * Persiste un binario deduplicado por SHA-256 en el adaptador activo.
 * Devuelve `null` si el almacenamiento falla para que el llamador conserve `dataUrl` sin perdida.
 */
export async function saveBinaryToAssets(
  bytes: Uint8Array,
  mimeType: string,
  options?: { cacheObjectUrl?: boolean }
): Promise<string | null> {
  const assetId = await computeBytesHash(bytes);
  if (!uploadedAssetIds.has(assetId)) {
    const ok = await getStorageAdapter().putAsset(assetId, bytes, mimeType);
    if (!ok) {
      return null;
    }
    uploadedAssetIds.add(assetId);
  }

  if (
    options?.cacheObjectUrl &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function' &&
    !objectUrlLruCache.has(assetId)
  ) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], { type: mimeType || 'application/octet-stream' });
    putBoundedObjectUrlCache(assetId, URL.createObjectURL(blob));
  }

  return assetId;
}

export async function saveDataUrlToAssets(dataUrl: string): Promise<string | null> {
  const parsed = dataUrlToBytes(dataUrl);
  if (!parsed) return null;
  const assetId = await saveBinaryToAssets(parsed.bytes, parsed.mimeType, {
    cacheObjectUrl: true,
  });
  if (!assetId) return null;
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    putBoundedDataUrlCache(assetId, dataUrl);
  }
  return assetId;
}

export async function loadAssetAsDataUrl(assetId: string): Promise<string | null> {
  const cached = memoryDataUrlCache.get(assetId);
  if (cached) {
    memoryDataUrlCache.delete(assetId);
    memoryDataUrlCache.set(assetId, cached);
    return cached;
  }

  const asset = await getStorageAdapter().getAsset(assetId);
  if (!asset) return null;
  uploadedAssetIds.add(assetId);
  const dataUrl = bytesToDataUrl(asset.bytes, asset.mimeType);
  putBoundedDataUrlCache(assetId, dataUrl);
  return dataUrl;
}

async function externalizeImageArray(
  images: PageImage[]
): Promise<{ nextImages: PageImage[]; changed: boolean }> {
  let changed = false;
  const nextImages: PageImage[] = [];

  for (const img of images) {
    let nextImg = img;
    if (img.dataUrl && img.dataUrl.startsWith('data:')) {
      const assetId = await saveDataUrlToAssets(img.dataUrl);
      if (assetId) {
        changed = true;
        nextImg = {
          ...nextImg,
          dataUrl: '',
          assetId,
        };
      }
    } else if (img.dataUrl && img.dataUrl.startsWith('blob:') && img.assetId) {
      changed = true;
      nextImg = {
        ...nextImg,
        dataUrl: '',
      };
    }

    if (img.originalDataUrl && img.originalDataUrl.startsWith('data:')) {
      const origAssetId = await saveDataUrlToAssets(img.originalDataUrl);
      if (origAssetId) {
        changed = true;
        nextImg = {
          ...nextImg,
          originalDataUrl: undefined,
          originalAssetId: origAssetId,
        };
      }
    } else if (
      img.originalDataUrl &&
      img.originalDataUrl.startsWith('blob:') &&
      img.originalAssetId
    ) {
      changed = true;
      nextImg = {
        ...nextImg,
        originalDataUrl: undefined,
      };
    }

    nextImages.push(nextImg);
  }

  return { nextImages, changed };
}

async function hydrateImageArray(
  images: PageImage[]
): Promise<{ nextImages: PageImage[]; changed: boolean }> {
  let changed = false;
  const nextImages: PageImage[] = [];

  for (const img of images) {
    let nextImg = img;
    if (!img.dataUrl && img.assetId) {
      const resolved = await loadAssetAsDataUrl(img.assetId);
      if (resolved) {
        changed = true;
        nextImg = { ...nextImg, dataUrl: resolved };
      }
    }
    if (!img.originalDataUrl && img.originalAssetId) {
      const resolvedOrig = await loadAssetAsDataUrl(img.originalAssetId);
      if (resolvedOrig) {
        changed = true;
        nextImg = { ...nextImg, originalDataUrl: resolvedOrig };
      }
    }
    nextImages.push(nextImg);
  }

  return { nextImages, changed };
}

/**
 * Extrae fondos PDF e imagenes en base64 hacia el adaptador de assets (deduplicados por SHA-256)
 * antes de persistir en IndexedDB o `data/cuadernos/*.json`, eliminando Base64 en reposo.
 */
export async function externalizePagesForDisk(pages: NotebookPage[]): Promise<NotebookPage[]> {
  const out: NotebookPage[] = [];
  for (const page of pages) {
    let nextPage = page;

    if (page.pdfBackground && page.pdfBackground.startsWith('data:')) {
      const assetId = await saveDataUrlToAssets(page.pdfBackground);
      if (assetId) {
        nextPage = {
          ...nextPage,
          pdfBackground: undefined,
          pdfBackgroundAssetId: assetId,
        };
      }
    } else if (
      page.pdfBackground &&
      page.pdfBackground.startsWith('blob:') &&
      page.pdfBackgroundAssetId
    ) {
      nextPage = {
        ...nextPage,
        pdfBackground: undefined,
      };
    }

    if (page.images && page.images.length > 0) {
      const { nextImages, changed } = await externalizeImageArray(page.images);
      if (changed) {
        nextPage = { ...nextPage, images: nextImages };
      }
    }

    out.push(nextPage);
  }
  return out;
}

export async function externalizeElementsForDisk(
  elements: ReusableElement[]
): Promise<ReusableElement[]> {
  const out: ReusableElement[] = [];
  for (const el of elements) {
    if (el.images && el.images.length > 0) {
      const { nextImages, changed } = await externalizeImageArray(el.images);
      if (changed) {
        out.push({ ...el, images: nextImages });
        continue;
      }
    }
    out.push(el);
  }
  return out;
}

/**
 * Hidrata referencias `assetId` / `pdfBackgroundAssetId` a `data:` URLs autocontenidas
 * (usado unicamente al exportar respaldos `.tintel` completos).
 */
export async function hydratePagesFromAssets(pages: NotebookPage[]): Promise<NotebookPage[]> {
  const out: NotebookPage[] = [];
  for (const page of pages) {
    let nextPage = page;

    if (!page.pdfBackground && page.pdfBackgroundAssetId) {
      const resolved = await loadAssetAsDataUrl(page.pdfBackgroundAssetId);
      if (resolved) {
        nextPage = { ...nextPage, pdfBackground: resolved };
      }
    }

    if (page.images && page.images.length > 0) {
      const { nextImages, changed } = await hydrateImageArray(page.images);
      if (changed) {
        nextPage = { ...nextPage, images: nextImages };
      }
    }

    out.push(nextPage);
  }
  return out;
}

export async function hydrateElementsFromAssets(
  elements: ReusableElement[]
): Promise<ReusableElement[]> {
  const out: ReusableElement[] = [];
  for (const el of elements) {
    if (el.images && el.images.length > 0) {
      const { nextImages, changed } = await hydrateImageArray(el.images);
      if (changed) {
        out.push({ ...el, images: nextImages });
        continue;
      }
    }
    out.push(el);
  }
  return out;
}

export function collectReferencedAssetIds(
  notebooks: Notebook[],
  pages: NotebookPage[],
  elements: ReusableElement[] = []
): string[] {
  const ids = new Set<string>();
  for (const nb of notebooks) {
    if (nb.sourcePdfAssetId) ids.add(nb.sourcePdfAssetId);
  }
  for (const pg of pages) {
    if (pg.pdfBackgroundAssetId) ids.add(pg.pdfBackgroundAssetId);
    if (pg.images) {
      for (const img of pg.images) {
        if (img.assetId) ids.add(img.assetId);
        if (img.originalAssetId) ids.add(img.originalAssetId);
      }
    }
  }
  for (const el of elements) {
    if (el.images) {
      for (const img of el.images) {
        if (img.assetId) ids.add(img.assetId);
        if (img.originalAssetId) ids.add(img.originalAssetId);
      }
    }
  }
  return Array.from(ids);
}
