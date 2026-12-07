import Dexie, { type Table } from 'dexie';
import type {
  AssetRecord,
  Folder,
  InkStroke,
  Notebook,
  NotebookPage,
  PageStrokesRecord,
  PageThumbnailRecord,
  ReusableElement,
  SyncStateRecord,
  SyncTombstone,
} from '../types/tintel';
import {
  collectReferencedAssetIds,
  externalizeElementsForDisk,
  externalizePagesForDisk,
} from './assetManager';
import { getStorageAdapter, registerIdbAssetBackend } from './storageAdapter';
import { normalizeAppTheme } from '../utils/themeStyles';

export class TintelDatabase extends Dexie {
  folders!: Table<Folder, string>;
  notebooks!: Table<Notebook, string>;
  pages!: Table<NotebookPage, string>;
  pageStrokes!: Table<PageStrokesRecord, string>;
  pageThumbnails!: Table<PageThumbnailRecord, string>;
  tombstones!: Table<SyncTombstone, string>;
  syncState!: Table<SyncStateRecord, string>;
  elements!: Table<ReusableElement, string>;
  assets!: Table<AssetRecord, string>;

  constructor() {
    super('TintelIndexedDB');
    this.version(1).stores({
      folders: 'id, name, createdAt',
      notebooks: 'id, folderId, title, favorite, updatedAt',
      pages: 'id, notebookId, index, updatedAt',
    });
    this.version(2).stores({
      folders: 'id, name, createdAt',
      notebooks: 'id, folderId, title, favorite, updatedAt',
      pages: 'id, notebookId, index, updatedAt',
      tombstones: 'id, entityType, deletedAt',
      syncState: 'key',
    });
    this.version(3).stores({
      folders: 'id, name, createdAt',
      notebooks: 'id, folderId, title, favorite, updatedAt',
      pages: 'id, notebookId, index, updatedAt',
      tombstones: 'id, entityType, deletedAt',
      syncState: 'key',
      elements: 'id, name, createdAt',
    });
    this.version(4)
      .stores({
        folders: 'id, name, createdAt',
        notebooks: 'id, folderId, title, favorite, updatedAt',
        pages: 'id, notebookId, index, updatedAt',
        pageStrokes: 'pageId, notebookId',
        tombstones: 'id, entityType, deletedAt',
        syncState: 'key',
        elements: 'id, name, createdAt',
        assets: 'id, updatedAt',
      })
      .upgrade(async (tx) => {
        const pagesTable = tx.table<NotebookPage, string>('pages');
        const strokesTable = tx.table<PageStrokesRecord, string>('pageStrokes');
        const existingPages = await pagesTable.toArray();
        const strokeRecords: PageStrokesRecord[] = [];
        const slimPages: NotebookPage[] = [];

        for (const pg of existingPages) {
          const strokes = Array.isArray(pg.strokes) ? pg.strokes : [];
          if (strokes.length > 0) {
            strokeRecords.push({
              pageId: pg.id,
              notebookId: pg.notebookId,
              strokes,
              updatedAt: pg.updatedAt || Date.now(),
            });
          }
          slimPages.push({
            ...pg,
            strokes: [],
            strokeCount: strokes.length,
          });
        }

        if (strokeRecords.length > 0) {
          await strokesTable.bulkPut(strokeRecords);
        }
        if (slimPages.length > 0) {
          await pagesTable.bulkPut(slimPages);
        }
      });
    this.version(5).stores({
      folders: 'id, name, createdAt',
      notebooks: 'id, folderId, title, favorite, updatedAt',
      pages: 'id, notebookId, index, updatedAt',
      pageStrokes: 'pageId, notebookId',
      pageThumbnails: 'pageId, notebookId',
      tombstones: 'id, entityType, deletedAt',
      syncState: 'key',
      elements: 'id, name, createdAt',
      assets: 'id, updatedAt',
    });
  }
}

export const db = new TintelDatabase();

registerIdbAssetBackend({
  async putAsset(id: string, bytes: Uint8Array, mimeType: string): Promise<boolean> {
    try {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      await Dexie.ignoreTransaction(() =>
        db.assets.put({
          id,
          bytes: copy,
          mimeType: mimeType || 'application/octet-stream',
          updatedAt: Date.now(),
        })
      );
      return true;
    } catch {
      return false;
    }
  },
  async getAsset(id: string): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
    try {
      const rec = await Dexie.ignoreTransaction(() => db.assets.get(id));
      if (!rec || !rec.bytes) return null;
      const bytes = rec.bytes instanceof Uint8Array ? rec.bytes : new Uint8Array(rec.bytes);
      return {
        bytes,
        mimeType: rec.mimeType || 'application/octet-stream',
      };
    } catch {
      return null;
    }
  },
  async gcAssets(referencedIds: string[]): Promise<void> {
    try {
      const keepSet = new Set(referencedIds || []);
      const now = Date.now();
      const graceMs = 5 * 60 * 1000;
      await Dexie.ignoreTransaction(async () => {
        const all = await db.assets.toArray();
        const toDelete: string[] = [];
        for (const rec of all) {
          if (keepSet.has(rec.id)) continue;
          if (rec.updatedAt && now - rec.updatedAt <= graceMs) continue;
          toDelete.push(rec.id);
        }
        if (toDelete.length > 0) {
          await db.assets.bulkDelete(toDelete);
        }
      });
    } catch {}
  },
});

const RECENT_PAGE_STROKES_MAX = 12;
const RECENT_PAGE_STROKES_TTL_MS = 15_000;
const recentPageStrokesCache = new Map<
  string,
  { strokes: InkStroke[]; updatedAt: number; cachedAt: number }
>();

/**
 * Cachea temporalmente los trazos recien escritos en IndexedDB para que `flushDatabaseToDisk`
 * no ejecute un `db.pageStrokes.bulkGet` redundante segundos despues.
 */
export function cacheRecentPageStrokes(
  pageId: string,
  strokes: InkStroke[],
  updatedAt: number
): void {
  if (!pageId) return;
  recentPageStrokesCache.delete(pageId);
  recentPageStrokesCache.set(pageId, {
    strokes,
    updatedAt,
    cachedAt: Date.now(),
  });
  while (recentPageStrokesCache.size > RECENT_PAGE_STROKES_MAX) {
    const oldestKey = recentPageStrokesCache.keys().next().value;
    if (oldestKey === undefined) break;
    recentPageStrokesCache.delete(oldestKey);
  }
}

export function invalidateRecentPageStrokes(pageId?: string | null): void {
  if (pageId) {
    recentPageStrokesCache.delete(pageId);
  }
}

export function clearRecentPageStrokesCache(): void {
  recentPageStrokesCache.clear();
}

export function splitPageForStorage(page: NotebookPage): {
  metaPage: NotebookPage;
  strokesRecord: PageStrokesRecord;
} {
  const strokes = Array.isArray(page.strokes) ? page.strokes : [];
  const metaPage: NotebookPage = {
    ...page,
    strokes: [],
    strokeCount: strokes.length,
  };
  const strokesRecord: PageStrokesRecord = {
    pageId: page.id,
    notebookId: page.notebookId,
    strokes,
    updatedAt: page.updatedAt || Date.now(),
  };
  return { metaPage, strokesRecord };
}

export async function putPageWithStrokes(page: NotebookPage): Promise<void> {
  const { metaPage, strokesRecord } = splitPageForStorage(page);
  await db.transaction('rw', db.pages, db.pageStrokes, async () => {
    await db.pages.put(metaPage);
    if (strokesRecord.strokes.length > 0) {
      await db.pageStrokes.put(strokesRecord);
    } else {
      await db.pageStrokes.delete(page.id);
    }
  });
  cacheRecentPageStrokes(page.id, strokesRecord.strokes, metaPage.updatedAt);
}

export async function deleteNotebookPagesWithStrokes(notebookId: string): Promise<void> {
  clearRecentPageStrokesCache();
  await db.transaction('rw', db.pages, db.pageStrokes, db.pageThumbnails, async () => {
    await db.pages.where('notebookId').equals(notebookId).delete();
    await db.pageStrokes.where('notebookId').equals(notebookId).delete();
    await db.pageThumbnails.where('notebookId').equals(notebookId).delete();
  });
}

export async function getPageStrokes(pageId: string): Promise<InkStroke[]> {
  const rec = await db.pageStrokes.get(pageId);
  if (rec && Array.isArray(rec.strokes)) {
    return rec.strokes;
  }
  const meta = await db.pages.get(pageId);
  return meta && Array.isArray(meta.strokes) ? meta.strokes : [];
}

export async function getPageWithStrokes(pageId: string): Promise<NotebookPage | undefined> {
  const [meta, strokeRec] = await Promise.all([
    db.pages.get(pageId),
    db.pageStrokes.get(pageId),
  ]);
  if (!meta) return undefined;
  const strokes =
    strokeRec && Array.isArray(strokeRec.strokes)
      ? strokeRec.strokes
      : Array.isArray(meta.strokes)
        ? meta.strokes
        : [];
  return {
    ...meta,
    strokes,
    strokeCount: strokes.length,
  };
}

export async function attachStrokesToPages(metaPages: NotebookPage[]): Promise<NotebookPage[]> {
  if (metaPages.length === 0) return [];
  const idsToFetch = metaPages
    .filter((p) => (p.strokeCount ?? 1) > 0 && (!p.strokes || p.strokes.length === 0))
    .map((p) => p.id);

  const strokesById = new Map<string, InkStroke[]>();
  if (idsToFetch.length > 0) {
    const records = await db.pageStrokes.bulkGet(idsToFetch);
    for (const rec of records) {
      if (rec && Array.isArray(rec.strokes)) {
        strokesById.set(rec.pageId, rec.strokes);
      }
    }
  }

  return metaPages.map((pg) => {
    const fetched = strokesById.get(pg.id);
    const strokes = fetched ?? (Array.isArray(pg.strokes) ? pg.strokes : []);
    return {
      ...pg,
      strokes,
      strokeCount: strokes.length,
    };
  });
}

export async function getNotebookPagesWithStrokes(notebookId: string): Promise<NotebookPage[]> {
  const metaPages = await db.pages.where('notebookId').equals(notebookId).sortBy('index');
  return attachStrokesToPages(metaPages);
}

export async function getAllPagesWithStrokes(): Promise<NotebookPage[]> {
  const [metaPages, allStrokeRecords] = await Promise.all([
    db.pages.toArray(),
    db.pageStrokes.toArray(),
  ]);
  const strokesMap = new Map<string, InkStroke[]>();
  for (const rec of allStrokeRecords) {
    if (rec && Array.isArray(rec.strokes)) {
      strokesMap.set(rec.pageId, rec.strokes);
    }
  }
  return metaPages.map((pg) => {
    const strokes = strokesMap.get(pg.id) ?? (Array.isArray(pg.strokes) ? pg.strokes : []);
    return {
      ...pg,
      strokes,
      strokeCount: strokes.length,
    };
  });
}

/**
 * Carga metadatos ligeros de todas las paginas del cuaderno e hidrata trazos
 * unicamente para la ventana activa `[safeIdx - radius, safeIdx + radius]`.
 */
export async function loadNotebookWindowedPages(
  notebookId: string,
  targetPageIndex: number,
  radius: number,
  onMarkDehydrated: (pageId: string) => void
): Promise<{ pages: NotebookPage[]; safeIndex: number }> {
  const metaPages = await db.pages.where('notebookId').equals(notebookId).sortBy('index');
  if (metaPages.length === 0) {
    return { pages: [], safeIndex: 0 };
  }

  const safeIndex = Math.max(0, Math.min(metaPages.length - 1, targetPageIndex));
  const minKeep = Math.max(0, safeIndex - radius);
  const maxKeep = Math.min(metaPages.length - 1, safeIndex + radius);

  const windowIds: string[] = [];
  for (let i = minKeep; i <= maxKeep; i++) {
    const pg = metaPages[i];
    if ((pg.strokeCount ?? 1) > 0 && (!pg.strokes || pg.strokes.length === 0)) {
      windowIds.push(pg.id);
    }
  }

  const windowStrokesMap = new Map<string, InkStroke[]>();
  if (windowIds.length > 0) {
    const loaded = await db.pageStrokes.bulkGet(windowIds);
    for (const rec of loaded) {
      if (rec && Array.isArray(rec.strokes)) {
        windowStrokesMap.set(rec.pageId, rec.strokes);
      }
    }
  }

  const pages = metaPages.map((pg, idx) => {
    const inWindow = idx >= minKeep && idx <= maxKeep;
    if (inWindow) {
      const strokes =
        windowStrokesMap.get(pg.id) ?? (Array.isArray(pg.strokes) ? pg.strokes : []);
      return {
        ...pg,
        strokes,
        strokeCount: strokes.length,
      };
    }

    const hasStoredStrokes =
      (pg.strokeCount !== undefined ? pg.strokeCount > 0 : true) ||
      Boolean(pg.strokes && pg.strokes.length > 0);
    if (hasStoredStrokes) {
      onMarkDehydrated(pg.id);
    }
    return {
      ...pg,
      strokes: [],
    };
  });

  return { pages, safeIndex };
}

let isHydratingFromDisk = false;
let isSeedReady = false;
let diskSyncTimer: number | null = null;
let isFlushingToDisk = false;
let hasPendingFlush = false;
let activeFlushPromise: Promise<void> | null = null;
const beforeDiskFlushCallbacks = new Set<() => Promise<void> | void>();
const dirtyNotebookIds = new Set<string>();
const patchNotebookIds = new Set<string>();
const dirtyPageIds = new Set<string>();
const deletedPageIds = new Set<string>();
let fullSyncRequired = true;

export function markNotebookDirty(notebookId?: string | null): void {
  if (notebookId) {
    dirtyNotebookIds.add(notebookId);
  } else {
    fullSyncRequired = true;
  }
}

function markNotebookPatched(notebookId?: string | null): void {
  if (notebookId) {
    patchNotebookIds.add(notebookId);
  } else {
    fullSyncRequired = true;
  }
}

function markPageDirty(pageId?: string | null, notebookId?: string | null): void {
  if (pageId) {
    dirtyPageIds.add(pageId);
    deletedPageIds.delete(pageId);
  }
  if (notebookId) {
    patchNotebookIds.add(notebookId);
  } else {
    fullSyncRequired = true;
  }
}

function markPageDeleted(pageId?: string | null, notebookId?: string | null): void {
  if (pageId) {
    dirtyPageIds.delete(pageId);
    deletedPageIds.add(pageId);
  }
  if (notebookId) {
    patchNotebookIds.add(notebookId);
  } else {
    fullSyncRequired = true;
  }
}

export async function runBeforeDiskFlushCallbacks(): Promise<void> {
  if (beforeDiskFlushCallbacks.size > 0) {
    await Promise.allSettled(
      Array.from(beforeDiskFlushCallbacks).map((cb) => Promise.resolve(cb()))
    );
  }
}

export const LAST_MUTATION_KEY = 'tintel_last_mutation_at';
export const SETTINGS_UPDATED_KEY = 'tintel_settings_updated_at';

let suppressSyncTracking = false;
const localMutationListeners = new Set<() => void>();

export function setSuppressSyncTracking(value: boolean): void {
  suppressSyncTracking = value;
}

export function subscribeLocalMutations(cb: () => void): () => void {
  localMutationListeners.add(cb);
  return () => {
    localMutationListeners.delete(cb);
  };
}

function recordTombstoneAsync(
  id: string | undefined | null,
  entityType: SyncTombstone['entityType'],
  notebookId?: string
): void {
  if (!id || isHydratingFromDisk || suppressSyncTracking) return;
  const entry: SyncTombstone = {
    id,
    entityType,
    notebookId,
    deletedAt: Date.now(),
  };
  void Dexie.ignoreTransaction(() => db.tombstones.put(entry)).catch((err) => {
    console.warn('[Tintel] Error registrando tombstone:', err);
  });
}

function clearTombstoneAsync(id: string | undefined | null): void {
  if (!id || isHydratingFromDisk || suppressSyncTracking) return;
  void Dexie.ignoreTransaction(() => db.tombstones.delete(id)).catch((err) => {
    console.warn('[Tintel] Error limpiando tombstone:', err);
  });
}

/**
 * Registra una marca temporal monotona cada vez que se crea, modifica o elimina un registro
 * en IndexedDB, evitando que una eliminacion legitima sea revertida desde ./data/ al reiniciar.
 */
export function recordLocalMutation(ts = Date.now()): void {
  if (isHydratingFromDisk || typeof localStorage === 'undefined') return;
  const prev = Number(localStorage.getItem(LAST_MUTATION_KEY) || '0');
  const next = Math.max(prev + 1, ts);
  localStorage.setItem(LAST_MUTATION_KEY, String(next));
  if (!suppressSyncTracking) {
    localMutationListeners.forEach((cb) => {
      try {
        cb();
      } catch {}
    });
  }
}

export function recordSettingsMutation(ts = Date.now()): void {
  if (isHydratingFromDisk || suppressSyncTracking || typeof localStorage === 'undefined') return;
  const prev = Number(localStorage.getItem(SETTINGS_UPDATED_KEY) || '0');
  const next = Math.max(prev + 1, ts);
  localStorage.setItem(SETTINGS_UPDATED_KEY, String(next));
  recordLocalMutation(next);
  scheduleDiskSync();
}

export function collectLocalSettingsSnapshot(): Record<string, string | null> {
  if (typeof localStorage === 'undefined') return {};
  return {
    appTheme: localStorage.getItem('tintel_app_theme'),
    customThemeConfig: localStorage.getItem('tintel_custom_theme_config'),
    writingToolState: localStorage.getItem('tintel_writing_tool_state_v1'),
    geometryToolState: localStorage.getItem('tintel_geometry_tool_v1'),
    eraserToolState: localStorage.getItem('tintel_eraser_tool_state_v1'),
    selectionToolState: localStorage.getItem('tintel_selection_tool_state_v1'),
    textToolStyle: localStorage.getItem('tintel_text_tool_style_v1'),
    laserToolState: localStorage.getItem('tintel_laser_tool_state_v1'),
    customPaperColor: localStorage.getItem('tintel_custom_paper_color_v1'),
    settingsUpdatedAt: localStorage.getItem(SETTINGS_UPDATED_KEY),
    lastMutationAt: localStorage.getItem(LAST_MUTATION_KEY),
  };
}

export function applySettingsSnapshotToLocalStorage(
  s: Record<string, string | null | undefined> | undefined
): void {
  if (!s || typeof localStorage === 'undefined') return;
  if (s.appTheme) localStorage.setItem('tintel_app_theme', normalizeAppTheme(s.appTheme));
  if (s.customThemeConfig) {
    localStorage.setItem('tintel_custom_theme_config', s.customThemeConfig);
  }
  if (s.writingToolState) {
    localStorage.setItem('tintel_writing_tool_state_v1', s.writingToolState);
  }
  if (s.geometryToolState) {
    localStorage.setItem('tintel_geometry_tool_v1', s.geometryToolState);
  }
  if (s.eraserToolState) {
    localStorage.setItem('tintel_eraser_tool_state_v1', s.eraserToolState);
  }
  if (s.selectionToolState) {
    localStorage.setItem('tintel_selection_tool_state_v1', s.selectionToolState);
  }
  if (s.textToolStyle) {
    localStorage.setItem('tintel_text_tool_style_v1', s.textToolStyle);
  }
  if (s.laserToolState) {
    localStorage.setItem('tintel_laser_tool_state_v1', s.laserToolState);
  }
  if (s.customPaperColor) {
    localStorage.setItem('tintel_custom_paper_color_v1', s.customPaperColor);
  }
  if (s.settingsUpdatedAt) {
    localStorage.setItem(SETTINGS_UPDATED_KEY, String(s.settingsUpdatedAt));
  }
}

/**
 * Permite registrar un volcado previo (por ejemplo, el buffer diferido de paginas en App.tsx)
 * para garantizar que IndexedDB este al dia antes de serializar hacia ./data/ o la nube.
 */
export function registerBeforeDiskFlush(cb: () => Promise<void> | void): () => void {
  beforeDiskFlushCallbacks.add(cb);
  return () => {
    beforeDiskFlushCallbacks.delete(cb);
  };
}

async function attachStrokesForDiskFlush(metaPages: NotebookPage[]): Promise<NotebookPage[]> {
  if (metaPages.length === 0) return [];
  const now = Date.now();
  const strokesById = new Map<string, InkStroke[]>();
  const missIds: string[] = [];

  for (const pg of metaPages) {
    if (pg.strokes && pg.strokes.length > 0) {
      strokesById.set(pg.id, pg.strokes);
      continue;
    }
    if (pg.strokeCount === 0) {
      strokesById.set(pg.id, []);
      continue;
    }
    const cached = recentPageStrokesCache.get(pg.id);
    if (
      cached &&
      now - cached.cachedAt <= RECENT_PAGE_STROKES_TTL_MS &&
      cached.updatedAt === pg.updatedAt &&
      (pg.strokeCount === undefined || cached.strokes.length === pg.strokeCount)
    ) {
      strokesById.set(pg.id, cached.strokes);
    } else {
      missIds.push(pg.id);
    }
  }

  if (missIds.length > 0) {
    const records = await db.pageStrokes.bulkGet(missIds);
    for (const rec of records) {
      if (rec && Array.isArray(rec.strokes)) {
        strokesById.set(rec.pageId, rec.strokes);
      }
    }
  }

  return metaPages.map((pg) => {
    const strokes = strokesById.get(pg.id) ?? (Array.isArray(pg.strokes) ? pg.strokes : []);
    return {
      ...pg,
      strokes,
      strokeCount: strokes.length,
    };
  });
}

/**
 * Sincroniza automaticamente la base de datos con la carpeta local ./data/ y ./data/cuadernos/
 * tras un periodo de inactividad de 1500 ms cuando el entorno soporta espejo en disco (Electron / Vite dev).
 */
export function scheduleDiskSync(): void {
  if (isHydratingFromDisk || !isSeedReady || typeof window === 'undefined') return;
  if (!getStorageAdapter().supportsDiskMirror) return;
  if (diskSyncTimer !== null) {
    window.clearTimeout(diskSyncTimer);
  }
  diskSyncTimer = window.setTimeout(() => {
    diskSyncTimer = null;
    void flushDatabaseToDisk();
  }, 1500);
}

export async function flushDatabaseToDisk(): Promise<void> {
  if (isHydratingFromDisk) return;
  if (diskSyncTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(diskSyncTimer);
    diskSyncTimer = null;
  }
  if (isFlushingToDisk && activeFlushPromise) {
    hasPendingFlush = true;
    return activeFlushPromise;
  }

  isFlushingToDisk = true;
  const run = (async () => {
    try {
      do {
        hasPendingFlush = false;

        // Volcar siempre cualquier cambio diferido en memoria hacia IndexedDB
        await runBeforeDiskFlushCallbacks();

        const adapter = getStorageAdapter();
        if (!adapter.supportsDiskMirror) {
          fullSyncRequired = false;
          dirtyNotebookIds.clear();
          patchNotebookIds.clear();
          dirtyPageIds.clear();
          deletedPageIds.clear();
          return;
        }

        const isFullSync = fullSyncRequired;
        const fullDirtySet = new Set(dirtyNotebookIds);
        const patchNbSet = new Set(patchNotebookIds);
        const dirtyPgSet = new Set(dirtyPageIds);
        const deletedPgSet = new Set(deletedPageIds);
        fullSyncRequired = false;
        dirtyNotebookIds.clear();
        patchNotebookIds.clear();
        dirtyPageIds.clear();
        deletedPageIds.clear();

        const [folders, notebooks, elements] = await Promise.all([
          db.folders.toArray(),
          db.notebooks.toArray(),
          db.elements.toArray(),
        ]);

        let pages: NotebookPage[];
        let sentDirtyIds: string[] | undefined;
        let pagePatchMode = false;
        let sentDeletedPageIds: string[] | undefined;

        if (!isFullSync && fullDirtySet.size === 0) {
          const affectedNotebooks = Array.from(patchNbSet);
          sentDirtyIds = affectedNotebooks;
          if (dirtyPgSet.size > 0 || deletedPgSet.size > 0 || affectedNotebooks.length > 0) {
            pagePatchMode = true;
            if (dirtyPgSet.size > 0) {
              const fetched = await db.pages.bulkGet(Array.from(dirtyPgSet));
              const validMeta = fetched.filter((p): p is NotebookPage => Boolean(p));
              pages = await attachStrokesForDiskFlush(validMeta);
            } else {
              pages = [];
            }
            if (deletedPgSet.size > 0) {
              sentDeletedPageIds = Array.from(deletedPgSet);
            }
          } else {
            pages = [];
          }
        } else if (!isFullSync && fullDirtySet.size > 0) {
          patchNbSet.forEach((id) => fullDirtySet.add(id));
          sentDirtyIds = Array.from(fullDirtySet);
          const metaPages = await db.pages.where('notebookId').anyOf(sentDirtyIds).toArray();
          pages = await attachStrokesForDiskFlush(metaPages);
        } else {
          pages = await getAllPagesWithStrokes();
        }

        const [externalizedPages, externalizedElements] = await Promise.all([
          externalizePagesForDisk(pages),
          externalizeElementsForDisk(elements),
        ]);

        const settings = collectLocalSettingsSnapshot();

        const res = await adapter.saveLibrary({
          folders,
          notebooks,
          pages: externalizedPages,
          elements: externalizedElements,
          dirtyNotebookIds: sentDirtyIds,
          pagePatchMode: pagePatchMode || undefined,
          deletedPageIds: sentDeletedPageIds,
          allowEmptyLibrary: notebooks.length === 0,
          settings,
        });

        if (!res.ok) {
          if (adapter.supportsDiskMirror) {
            if (isFullSync) fullSyncRequired = true;
            fullDirtySet.forEach((id) => dirtyNotebookIds.add(id));
            patchNbSet.forEach((id) => patchNotebookIds.add(id));
            dirtyPgSet.forEach((id) => dirtyPageIds.add(id));
            deletedPgSet.forEach((id) => deletedPageIds.add(id));
            console.error(
              `[Tintel] Error al guardar en ./data/ (${res.status ?? 'IPC'}):`,
              res.error || ''
            );
          }
        } else {
          // Liberar cache temporal de trazos ya volcados a disco si no hubo escritura posterior
          for (const flushedPg of pages) {
            const cached = recentPageStrokesCache.get(flushedPg.id);
            if (cached && cached.updatedAt === flushedPg.updatedAt) {
              recentPageStrokesCache.delete(flushedPg.id);
            }
          }
        }
      } while (hasPendingFlush && !isHydratingFromDisk);
    } catch (err) {
      if (getStorageAdapter().supportsDiskMirror) {
        fullSyncRequired = true;
        console.warn('[Tintel] Sincronizacion a disco no disponible:', err);
      }
    } finally {
      isFlushingToDisk = false;
      activeFlushPromise = null;
    }
  })();

  activeFlushPromise = run;
  return run;
}

// Suscribir tablas de Dexie y configuraciones para mutaciones locales y espejo en disco
db.folders.hook('creating', (primKey, obj) => {
  clearTombstoneAsync(obj?.id || (typeof primKey === 'string' ? primKey : null));
  recordLocalMutation();
  scheduleDiskSync();
});
db.folders.hook('updating', () => {
  recordLocalMutation();
  scheduleDiskSync();
});
db.folders.hook('deleting', (primKey, obj) => {
  recordTombstoneAsync(obj?.id || (typeof primKey === 'string' ? primKey : null), 'folder');
  recordLocalMutation();
  scheduleDiskSync();
});

db.notebooks.hook('creating', (primKey, obj) => {
  clearTombstoneAsync(obj?.id || (typeof primKey === 'string' ? primKey : null));
  markNotebookPatched(obj?.id);
  recordLocalMutation();
  scheduleDiskSync();
});
db.notebooks.hook('updating', (_mods, primKey) => {
  markNotebookPatched(typeof primKey === 'string' ? primKey : null);
  recordLocalMutation();
  scheduleDiskSync();
});
db.notebooks.hook('deleting', (primKey, obj) => {
  const id = obj?.id || (typeof primKey === 'string' ? primKey : null);
  recordTombstoneAsync(id, 'notebook');
  markNotebookDirty(id);
  recordLocalMutation();
  scheduleDiskSync();
});

db.pages.hook('creating', (primKey, obj) => {
  const pageId = obj?.id || (typeof primKey === 'string' ? primKey : null);
  invalidateRecentPageStrokes(pageId);
  clearTombstoneAsync(pageId);
  markPageDirty(pageId, obj?.notebookId);
  recordLocalMutation();
  scheduleDiskSync();
});
db.pages.hook('updating', (mods, primKey, obj) => {
  const pageId = typeof primKey === 'string' ? primKey : obj?.id;
  invalidateRecentPageStrokes(pageId);
  const newNbId = (mods as Partial<NotebookPage>)?.notebookId;
  const oldNbId = obj?.notebookId;
  if (newNbId && oldNbId && newNbId !== oldNbId) {
    markNotebookDirty(oldNbId);
    markNotebookDirty(newNbId);
  } else {
    markPageDirty(pageId, newNbId || oldNbId);
  }
  recordLocalMutation();
  scheduleDiskSync();
});
db.pages.hook('deleting', (primKey, obj) => {
  const pageId = typeof primKey === 'string' ? primKey : obj?.id;
  invalidateRecentPageStrokes(pageId);
  recordTombstoneAsync(pageId, 'page', obj?.notebookId);
  markPageDeleted(pageId, obj?.notebookId);
  recordLocalMutation();
  scheduleDiskSync();
});

// Nota de rendimiento: db.pageStrokes no registra hooks creating/updating porque todas las rutas
// de escritura actualizan db.pages en la misma transaccion; omitirlos evita el getMany + getObjectDiff
// interno de Dexie en cada put/bulkPut de trazos.

db.elements.hook('creating', (primKey, obj) => {
  clearTombstoneAsync(obj?.id || (typeof primKey === 'string' ? primKey : null));
  recordLocalMutation();
  scheduleDiskSync();
});
db.elements.hook('updating', () => {
  recordLocalMutation();
  scheduleDiskSync();
});
db.elements.hook('deleting', (primKey, obj) => {
  recordTombstoneAsync(obj?.id || (typeof primKey === 'string' ? primKey : null), 'element');
  recordLocalMutation();
  scheduleDiskSync();
});

if (typeof window !== 'undefined') {
  (window as unknown as { __flushTintel: () => Promise<void> }).__flushTintel = () =>
    flushDatabaseToDisk();

  for (const evtName of [
    'tintel:writing-tool-updated',
    'tintel:geometry-tool-updated',
    'tintel:eraser-tool-updated',
    'tintel:selection-tool-updated',
    'tintel:text-tool-updated',
    'tintel:laser-tool-updated',
    'tintel:custom-paper-color-updated',
  ]) {
    window.addEventListener(evtName, () => {
      recordSettingsMutation();
    });
  }

  const flushPendingOnLifecycle = () => {
    if (diskSyncTimer !== null || beforeDiskFlushCallbacks.size > 0) {
      void flushDatabaseToDisk();
    }
  };

  window.addEventListener('beforeunload', flushPendingOnLifecycle);
  window.addEventListener('pagehide', flushPendingOnLifecycle);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushPendingOnLifecycle();
      }
    });
  }
}

async function migrateInlineBase64InIdbIfNeeded(): Promise<void> {
  const [idbMetaPages, idbElements] = await Promise.all([
    db.pages.toArray(),
    db.elements.toArray(),
  ]);

  const pagesWithInline = idbMetaPages.filter(
    (p) =>
      Boolean(p.pdfBackground && p.pdfBackground.startsWith('data:')) ||
      Boolean(p.images?.some((i) => i.dataUrl && i.dataUrl.startsWith('data:')))
  );
  const elementsWithInline = idbElements.filter((el) =>
    Boolean(el.images?.some((i) => i.dataUrl && i.dataUrl.startsWith('data:')))
  );

  if (pagesWithInline.length === 0 && elementsWithInline.length === 0) return;

  const slimPages = pagesWithInline.length > 0 ? await externalizePagesForDisk(pagesWithInline) : [];
  const slimElements =
    elementsWithInline.length > 0 ? await externalizeElementsForDisk(elementsWithInline) : [];

  isHydratingFromDisk = true;
  try {
    await db.transaction('rw', db.pages, db.elements, async () => {
      if (slimPages.length > 0) {
        await db.pages.bulkPut(slimPages);
      }
      if (slimElements.length > 0) {
        await db.elements.bulkPut(slimElements);
      }
    });
  } finally {
    isHydratingFromDisk = false;
  }
}

export async function ensureSeedData(): Promise<void> {
  const adapter = getStorageAdapter();

  // 1. Intentar hidratar desde ./data/ unicamente cuando existe espejo en disco (Electron o Vite dev)
  if (adapter.supportsDiskMirror) {
    try {
      const res = await adapter.loadLibrary();
      if (!res.ok) {
        if (res.status !== 404) {
          // Si el servidor respondio con error real (ej. 500 por library.json corrupto),
          // NO sembrar datos demo ni volcar IndexedDB para proteger los archivos en disco.
          console.error(
            `[Tintel] Error (${res.status}) al leer ./data/; se omite inicializacion demo.`
          );
          isSeedReady = true;
          return;
        }
      } else if (res.payload && res.payload.exists) {
        const diskPayload = res.payload;
        const [, idbNotebooks, idbPages, idbElements] = await Promise.all([
          db.folders.toArray(),
          db.notebooks.toArray(),
          db.pages.toArray(),
          db.elements.toArray(),
        ]);

        const diskFolders = Array.isArray(diskPayload.folders) ? diskPayload.folders : [];
        const diskNotebooks = Array.isArray(diskPayload.notebooks) ? diskPayload.notebooks : [];
        const diskPages = Array.isArray(diskPayload.pages) ? diskPayload.pages : [];
        const diskElements = Array.isArray(diskPayload.elements) ? diskPayload.elements : [];

        let maxIdbUpdated = 0;
        for (const nb of idbNotebooks) {
          if ((nb.updatedAt || 0) > maxIdbUpdated) maxIdbUpdated = nb.updatedAt || 0;
        }
        for (const p of idbPages) {
          if ((p.updatedAt || 0) > maxIdbUpdated) maxIdbUpdated = p.updatedAt || 0;
        }
        for (const el of idbElements) {
          const ts = el.updatedAt || el.createdAt || 0;
          if (ts > maxIdbUpdated) maxIdbUpdated = ts;
        }

        let maxDiskUpdated = 0;
        for (const nb of diskNotebooks) {
          if ((nb.updatedAt || 0) > maxDiskUpdated) maxDiskUpdated = nb.updatedAt || 0;
        }
        for (const p of diskPages) {
          if ((p.updatedAt || 0) > maxDiskUpdated) maxDiskUpdated = p.updatedAt || 0;
        }
        for (const el of diskElements) {
          const ts = el.updatedAt || el.createdAt || 0;
          if (ts > maxDiskUpdated) maxDiskUpdated = ts;
        }

        const idbLastMutation =
          typeof localStorage !== 'undefined'
            ? Number(localStorage.getItem(LAST_MUTATION_KEY) || '0')
            : 0;
        const diskLastMutation = Number(diskPayload.settings?.lastMutationAt || '0');
        const effectiveIdbUpdated = Math.max(maxIdbUpdated, idbLastMutation);
        const effectiveDiskUpdated = Math.max(maxDiskUpdated, diskLastMutation);

        const idbHasContent = idbNotebooks.length > 0;
        const diskHasContent = diskNotebooks.length > 0;
        const wasPreviouslyInitialized =
          typeof localStorage !== 'undefined' &&
          localStorage.getItem('tintel_seed_initialized_v2') === 'true';

        const idbIsNewer =
          (idbHasContent || wasPreviouslyInitialized) &&
          effectiveIdbUpdated > effectiveDiskUpdated;
        const idbMatchesOrBeatsDisk =
          idbHasContent &&
          (!diskHasContent ||
            (effectiveIdbUpdated >= effectiveDiskUpdated && idbPages.length >= diskPages.length));

        if (idbIsNewer || idbMatchesOrBeatsDisk) {
          await migrateInlineBase64InIdbIfNeeded();
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem('tintel_seed_initialized_v2', 'true');
          }
          isSeedReady = true;
          fullSyncRequired = true;
          await flushDatabaseToDisk();
          return;
        }

        const hadLegacyDiskBase64 =
          diskPages.some(
            (p) =>
              Boolean(p.pdfBackground && p.pdfBackground.startsWith('data:')) ||
              Boolean(p.images?.some((i) => i.dataUrl && i.dataUrl.startsWith('data:')))
          ) ||
          diskElements.some((el) =>
            Boolean(el.images?.some((i) => i.dataUrl && i.dataUrl.startsWith('data:')))
          );

        const [slimDiskPages, slimDiskElements] = await Promise.all([
          externalizePagesForDisk(diskPages),
          externalizeElementsForDisk(diskElements),
        ]);

        const metaPages: NotebookPage[] = [];
        const strokeRecords: PageStrokesRecord[] = [];
        for (const pg of slimDiskPages) {
          const { metaPage, strokesRecord } = splitPageForStorage(pg);
          metaPages.push(metaPage);
          if (strokesRecord.strokes.length > 0) {
            strokeRecords.push(strokesRecord);
          }
        }

        isHydratingFromDisk = true;
        clearRecentPageStrokesCache();
        try {
          await db.transaction(
            'rw',
            [db.folders, db.notebooks, db.pages, db.pageStrokes, db.elements],
            async () => {
              await db.folders.clear();
              await db.notebooks.clear();
              await db.pages.clear();
              await db.pageStrokes.clear();
              if (diskElements.length > 0) {
                await db.elements.clear();
              }
              if (diskFolders.length > 0) {
                await db.folders.bulkPut(diskFolders);
              }
              if (diskNotebooks.length > 0) {
                await db.notebooks.bulkPut(diskNotebooks);
              }
              if (metaPages.length > 0) {
                await db.pages.bulkPut(metaPages);
              }
              if (strokeRecords.length > 0) {
                await db.pageStrokes.bulkPut(strokeRecords);
              }
              if (slimDiskElements.length > 0) {
                await db.elements.bulkPut(slimDiskElements);
              }
            }
          );

          const finalElements =
            slimDiskElements.length > 0 ? slimDiskElements : await db.elements.toArray();
          const referencedIds = collectReferencedAssetIds(
            diskNotebooks,
            slimDiskPages,
            finalElements
          );
          void adapter.gcAssets(referencedIds);

          applySettingsSnapshotToLocalStorage(diskPayload.settings);

          if (typeof localStorage !== 'undefined') {
            if (effectiveDiskUpdated > 0) {
              localStorage.setItem(LAST_MUTATION_KEY, String(effectiveDiskUpdated));
            }
            localStorage.setItem('tintel_seed_initialized_v2', 'true');
          }
          fullSyncRequired = hadLegacyDiskBase64;
        } finally {
          isHydratingFromDisk = false;
          isSeedReady = true;
        }

        if (hadLegacyDiskBase64) {
          void flushDatabaseToDisk();
        }
        return;
      }
    } catch {}
  }

  // 2. Entorno sin servidor local (Web/Android) o instalacion sin ./data/ previo:
  // respetar contenido existente en IndexedDB y externalizar cualquier Base64 legado hacia db.assets
  const hasSeeded =
    typeof localStorage !== 'undefined' &&
    localStorage.getItem('tintel_seed_initialized_v2') === 'true';
  const count = await db.notebooks.count();
  if (hasSeeded || count > 0) {
    await migrateInlineBase64InIdbIfNeeded();
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('tintel_seed_initialized_v2', 'true');
    }
    isSeedReady = true;
    if (getStorageAdapter().supportsDiskMirror) {
      fullSyncRequired = true;
      await flushDatabaseToDisk();
    }
    return;
  }

  // 3. Primera ejecucion limpia: iniciar con biblioteca vacia sin cuadernos de demostracion
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem('tintel_seed_initialized_v2', 'true');
  }
  isSeedReady = true;
}
