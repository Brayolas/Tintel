import type {
  CloudSyncStatus,
  DriveAppDataUsage,
  Folder,
  Notebook,
  NotebookPage,
  PageStrokesRecord,
  ReusableElement,
  SyncTombstone,
} from '../types/tintel';
import {
  applySettingsSnapshotToLocalStorage,
  collectLocalSettingsSnapshot,
  db,
  flushDatabaseToDisk,
  getAllPagesWithStrokes,
  runBeforeDiskFlushCallbacks,
  setSuppressSyncTracking,
  SETTINGS_UPDATED_KEY,
  splitPageForStorage,
  subscribeLocalMutations,
} from '../db/database';
import {
  collectReferencedAssetIds,
  externalizeElementsForDisk,
  externalizePagesForDisk,
} from '../db/assetManager';
import { getStorageAdapter } from '../db/storageAdapter';
import { getGoogleAuthProvider, type GoogleAuthStatus } from './googleAuth';
import { GoogleDriveClient, type DriveClientInterface } from './driveClient';

const MANIFEST_FILE_NAME = 'manifest.json';
const SYNC_KEY_LAST_SYNCED = 'google_drive_last_synced_at';
const SYNC_KEY_MANIFEST_ID = 'google_drive_manifest_file_id';
const SYNC_KEY_ACKED_STATE = 'google_drive_acked_state_v1';
const ASSET_TRANSFER_CONCURRENCY = 4;

export interface RemoteNotebookManifestEntry {
  fileId: string;
  updatedAt: number;
  revision?: number;
  uploadedAt?: number;
  sizeBytes?: number;
}

export interface RemoteSettingsPayload {
  updatedAt: number;
  appTheme?: string | null;
  customThemeConfig?: string | null;
  writingToolState?: string | null;
  geometryToolState?: string | null;
  eraserToolState?: string | null;
  selectionToolState?: string | null;
  textToolStyle?: string | null;
  laserToolState?: string | null;
  customPaperColor?: string | null;
}

export interface RemoteManifest {
  version: 1;
  updatedAt: number;
  folders: Folder[];
  notebooks: Notebook[];
  elements?: ReusableElement[];
  settings?: RemoteSettingsPayload;
  tombstones: SyncTombstone[];
  notebookFiles: Record<string, RemoteNotebookManifestEntry>;
  assetFiles: Record<string, { fileId: string; mimeType: string; sizeBytes: number }>;
}

export interface RemoteNotebookFile {
  format: 'tintel_cloud_notebook_v1';
  updatedAt: number;
  notebook: Notebook;
  pages: NotebookPage[];
}

export interface AckedSyncState {
  notebookRevisions: Record<string, number>;
  pageBaseFingerprints: Record<string, string>;
}

export interface PageMergeResult {
  mergedPages: NotebookPage[];
  conflictsCreated: number;
  localChanged: boolean;
  remoteChanged: boolean;
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;
  const maxWorkers = Math.max(1, Math.min(limit, items.length));
  let cursor = 0;

  const runners = Array.from({ length: maxWorkers }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      await worker(items[idx]);
    }
  });

  await Promise.all(runners);
}

function fastStringHash(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

export function pageContentFingerprint(page: NotebookPage): string {
  const strokes = page.strokes || [];
  const images = page.images || [];
  const textBoxes = page.textBoxes || [];

  const strokesSig = strokes
    .map((s) => {
      const first = s.points[0];
      const last = s.points[s.points.length - 1];
      const shapePtsSig = s.shapePoints
        ? s.shapePoints.map((p) => `${Math.round(p.x)},${Math.round(p.y)}`).join(',')
        : '';
      return [
        s.id,
        s.tool,
        s.penVariant || '',
        s.lineStyle || 'solid',
        s.highlighterTip || '',
        s.shapeKind || '',
        s.isStudyTape ? '1' : '0',
        s.isConstructionGuide ? '1' : '0',
        s.color,
        Math.round(s.size * 100),
        Math.round(s.opacity * 100),
        s.layerPlacement || 'f',
        s.points.length,
        first ? `${Math.round(first.x)},${Math.round(first.y)}` : '',
        last ? `${Math.round(last.x)},${Math.round(last.y)}` : '',
        shapePtsSig,
        `${Math.round(s.bbox.minX)},${Math.round(s.bbox.minY)},${Math.round(s.bbox.maxX)},${Math.round(s.bbox.maxY)}`,
      ].join(':');
    })
    .join(';');

  const imagesSig = images
    .map((i) =>
      [
        i.id,
        i.assetId || (i.dataUrl ? `len_${i.dataUrl.length}` : ''),
        Math.round(i.x),
        Math.round(i.y),
        Math.round(i.width),
        Math.round(i.height),
        Math.round(i.rotation || 0),
      ].join(':')
    )
    .join(';');

  const textSig = textBoxes
    .map((t) =>
      [
        t.id,
        fastStringHash(t.text || ''),
        t.fontFamily || '',
        t.fontSize,
        t.color,
        t.bold ? '1' : '0',
        t.italic ? '1' : '0',
        t.underline ? '1' : '0',
        t.alignment || 'l',
        Math.round(t.x),
        Math.round(t.y),
        Math.round(t.width),
        Math.round(t.height || 0),
        Math.round(t.rotation || 0),
      ].join(':')
    )
    .join(';');

  const bgMarker =
    page.pdfBackgroundAssetId ||
    (page.pdfBackground ? `bglen_${page.pdfBackground.length}` : '');

  return [
    page.title || '',
    page.template,
    page.paperColor,
    page.pageWidth || 820,
    page.pageHeight || 1120,
    page.pageSizePreset || 'a4',
    page.pageOrientation || 'portrait',
    page.pageWidthMm || 210,
    page.pageHeightMm || 297,
    bgMarker,
    page.bookmarked ? '1' : '0',
    fastStringHash(strokesSig),
    fastStringHash(imagesSig),
    fastStringHash(textSig),
  ].join('|');
}

export function notebookMetadataFingerprint(nb: Notebook): string {
  const outlineSig =
    nb.pdfOutline && nb.pdfOutline.length > 0
      ? fastStringHash(
          nb.pdfOutline.map((o) => `${o.level}:${o.pageNumber}:${o.title}`).join(';')
        )
      : '';
  return [
    nb.title,
    nb.folderId || '',
    nb.coverColor,
    nb.coverPattern,
    nb.defaultTemplate,
    nb.defaultPaperColor,
    nb.defaultPageSize
      ? `${nb.defaultPageSize.preset}:${nb.defaultPageSize.orientation}:${nb.defaultPageSize.widthPx}x${nb.defaultPageSize.heightPx}`
      : 'a4:portrait:820x1120',
    nb.favorite ? '1' : '0',
    nb.deleted ? '1' : '0',
    nb.deletedAt || 0,
    nb.sourcePdfAssetId || '',
    outlineSig,
  ].join('|');
}

function folderFingerprint(f: Folder): string {
  return `${f.id}|${f.name}|${f.color}|${f.updatedAt || f.createdAt || 0}`;
}

function elementFingerprint(el: ReusableElement): string {
  return [
    el.id,
    el.name,
    el.groupName || '',
    el.notebookId || '',
    el.sortOrder ?? '',
    Math.round(el.width),
    Math.round(el.height),
    el.updatedAt || el.createdAt || 0,
    el.strokes?.length || 0,
    el.images?.map((i) => i.assetId || i.id).join(',') || '',
    el.textBoxes?.length || 0,
  ].join('|');
}

function computeUsageFromManifest(
  manifest: RemoteManifest,
  manifestSizeBytes: number
): DriveAppDataUsage {
  let notebooksBytes = 0;
  let notebookCount = 0;
  for (const entry of Object.values(manifest.notebookFiles || {})) {
    notebookCount++;
    notebooksBytes += Number(entry.sizeBytes || 0);
  }

  let assetsBytes = 0;
  let assetCount = 0;
  for (const asset of Object.values(manifest.assetFiles || {})) {
    assetCount++;
    assetsBytes += Number(asset.sizeBytes || 0);
  }

  const totalBytes = manifestSizeBytes + notebooksBytes + assetsBytes;
  return {
    totalBytes,
    manifestBytes: manifestSizeBytes,
    notebooksBytes,
    assetsBytes,
    fileCount: 1 + notebookCount + assetCount,
    assetCount,
  };
}

/**
 * Fusiona paginas locales y remotas de un cuaderno usando fingerprints base reconocidos
 * (`basePageFingerprints`) con respaldo en `lastSyncedAt` y tombstones.
 */
export function mergeNotebookPages(
  localPages: NotebookPage[],
  remotePages: NotebookPage[],
  lastSyncedAt: number,
  localTombstones: Map<string, SyncTombstone>,
  remoteTombstones: Map<string, SyncTombstone>,
  basePageFingerprints?: ReadonlyMap<string, string>
): PageMergeResult {
  const localMap = new Map<string, NotebookPage>();
  const remoteMap = new Map<string, NotebookPage>();
  for (const p of localPages) localMap.set(p.id, p);
  for (const p of remotePages) remoteMap.set(p.id, p);

  const allIds = new Set<string>([...localMap.keys(), ...remoteMap.keys()]);
  const resultList: NotebookPage[] = [];
  let conflictsCreated = 0;
  let localChanged = false;
  let remoteChanged = false;

  for (const id of allIds) {
    const local = localMap.get(id);
    const remote = remoteMap.get(id);
    const localDel = localTombstones.get(id);
    const remoteDel = remoteTombstones.get(id);

    if (local && !remote) {
      const knownInCommonBase = basePageFingerprints?.has(id) ?? false;
      if (
        (remoteDel && remoteDel.deletedAt >= (local.updatedAt || 0)) ||
        (knownInCommonBase && local && pageContentFingerprint(local) === basePageFingerprints?.get(id))
      ) {
        localChanged = true;
        continue;
      }
      resultList.push(local);
      remoteChanged = true;
      continue;
    }

    if (!local && remote) {
      const knownInCommonBase = basePageFingerprints?.has(id) ?? false;
      if (
        (localDel && localDel.deletedAt >= (remote.updatedAt || 0)) ||
        (knownInCommonBase && remote && pageContentFingerprint(remote) === basePageFingerprints?.get(id))
      ) {
        remoteChanged = true;
        continue;
      }
      resultList.push(remote);
      localChanged = true;
      continue;
    }

    if (local && remote) {
      const localTs = local.updatedAt || 0;
      const remoteTs = remote.updatedAt || 0;
      const localFp = pageContentFingerprint(local);
      const remoteFp = pageContentFingerprint(remote);

      if (localFp === remoteFp) {
        if (local.index !== remote.index) {
          if (remoteTs > localTs) {
            resultList.push(remote);
            localChanged = true;
          } else {
            resultList.push(local);
            remoteChanged = true;
          }
        } else {
          resultList.push(localTs >= remoteTs ? local : remote);
        }
        continue;
      }

      const baseFp = basePageFingerprints?.get(id);
      let isSimultaneousConflict = false;
      let preferRemote = false;

      if (baseFp !== undefined) {
        const localModified = localFp !== baseFp;
        const remoteModified = remoteFp !== baseFp;
        if (localModified && remoteModified) {
          isSimultaneousConflict = true;
        } else if (remoteModified) {
          preferRemote = true;
        } else {
          preferRemote = false;
        }
      } else if (basePageFingerprints !== undefined && lastSyncedAt === 0) {
        isSimultaneousConflict = true;
      } else {
        const localModifiedAfterSync = lastSyncedAt > 0 && localTs > lastSyncedAt;
        const remoteModifiedAfterSync = lastSyncedAt > 0 && remoteTs > lastSyncedAt;
        if (localModifiedAfterSync && remoteModifiedAfterSync) {
          isSimultaneousConflict = true;
        } else {
          preferRemote = remoteTs > localTs;
        }
      }

      if (isSimultaneousConflict) {
        const winner = localTs >= remoteTs ? local : remote;
        const loser = localTs >= remoteTs ? remote : local;
        const conflictCopy: NotebookPage = {
          ...loser,
          id: `${loser.id}_conflict_${Date.now()}_${conflictsCreated + 1}`,
          title: `${loser.title || `Pagina ${(loser.index ?? 0) + 1}`} (Conflicto)`,
          conflictOfPageId: loser.id,
          index: (winner.index ?? 0) + 0.5,
          updatedAt: Date.now(),
        };
        resultList.push(winner);
        resultList.push(conflictCopy);
        conflictsCreated++;
        localChanged = true;
        remoteChanged = true;
      } else if (preferRemote) {
        resultList.push(remote);
        localChanged = true;
      } else {
        resultList.push(local);
        remoteChanged = true;
      }
    }
  }

  resultList.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const mergedPages = resultList.map((p, idx) =>
    p.index === idx ? p : { ...p, index: idx }
  );

  return { mergedPages, conflictsCreated, localChanged, remoteChanged };
}

function mergeTombstones(
  local: SyncTombstone[],
  remote: SyncTombstone[]
): SyncTombstone[] {
  const map = new Map<string, SyncTombstone>();
  for (const t of [...local, ...remote]) {
    const prev = map.get(t.id);
    if (!prev || t.deletedAt > prev.deletedAt) {
      map.set(t.id, t);
    }
  }
  return Array.from(map.values());
}

async function readSyncStateValue(key: string): Promise<string | null> {
  try {
    const rec = await db.syncState.get(key);
    return rec ? rec.value : null;
  } catch {
    return null;
  }
}

async function writeSyncStateValue(key: string, value: string): Promise<void> {
  await db.syncState.put({ key, value, updatedAt: Date.now() });
}

async function clearAllSyncStateKeys(): Promise<void> {
  try {
    await db.syncState.bulkDelete([
      SYNC_KEY_LAST_SYNCED,
      SYNC_KEY_MANIFEST_ID,
      SYNC_KEY_ACKED_STATE,
    ]);
  } catch {}
}

async function readAckedSyncState(): Promise<AckedSyncState> {
  const raw = await readSyncStateValue(SYNC_KEY_ACKED_STATE);
  if (!raw) {
    return { notebookRevisions: {}, pageBaseFingerprints: {} };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<AckedSyncState>;
    return {
      notebookRevisions:
        parsed.notebookRevisions && typeof parsed.notebookRevisions === 'object'
          ? parsed.notebookRevisions
          : {},
      pageBaseFingerprints:
        parsed.pageBaseFingerprints && typeof parsed.pageBaseFingerprints === 'object'
          ? parsed.pageBaseFingerprints
          : {},
    };
  } catch {
    return { notebookRevisions: {}, pageBaseFingerprints: {} };
  }
}

export async function runGoogleDriveSync(
  drive: DriveClientInterface,
  options?: { refreshExactUsage?: boolean }
): Promise<{
  syncedAt: number;
  conflictsCreated: number;
  skippedNotebooks: number;
  usage: DriveAppDataUsage;
}> {
  await runBeforeDiskFlushCallbacks();

  const lastSyncedAt = Number((await readSyncStateValue(SYNC_KEY_LAST_SYNCED)) || '0');
  let manifestFileId = await readSyncStateValue(SYNC_KEY_MANIFEST_ID);
  const ackedState = await readAckedSyncState();
  const basePageFpMap = new Map<string, string>(
    Object.entries(ackedState.pageBaseFingerprints)
  );
  const nextAckedRevisions: Record<string, number> = { ...ackedState.notebookRevisions };
  const nextAckedPageFps: Record<string, string> = { ...ackedState.pageBaseFingerprints };

  // 1. Pull del manifiesto remoto
  let remoteManifest: RemoteManifest | null = null;
  if (manifestFileId) {
    try {
      remoteManifest = await drive.downloadJson<RemoteManifest>(manifestFileId);
    } catch {
      manifestFileId = null;
    }
  }
  if (!remoteManifest) {
    const found = await drive.findFileByName(MANIFEST_FILE_NAME);
    if (found) {
      manifestFileId = found.id;
      remoteManifest = await drive.downloadJson<RemoteManifest>(found.id);
    }
  }

  const baseManifest: RemoteManifest = remoteManifest || {
    version: 1,
    updatedAt: 0,
    folders: [],
    notebooks: [],
    elements: [],
    tombstones: [],
    notebookFiles: {},
    assetFiles: {},
  };

  // 2. Leer estado local completo de IndexedDB (incluyendo pageStrokes y elements)
  const [localFolders, localNotebooks, localPagesAll, localElementsRaw, localTombstones] =
    await Promise.all([
      db.folders.toArray(),
      db.notebooks.toArray(),
      getAllPagesWithStrokes(),
      db.elements.toArray(),
      db.tombstones.toArray(),
    ]);

  const mergedTombstones = mergeTombstones(localTombstones, baseManifest.tombstones || []);
  const localTombstoneMap = new Map(localTombstones.map((t) => [t.id, t]));
  const remoteTombstoneMap = new Map((baseManifest.tombstones || []).map((t) => [t.id, t]));
  const combinedTombstoneMap = new Map(mergedTombstones.map((t) => [t.id, t]));

  // 3. Fusionar carpetas
  const folderMap = new Map<string, Folder>();
  for (const f of baseManifest.folders || []) {
    const del = combinedTombstoneMap.get(f.id);
    if (del && del.entityType === 'folder' && del.deletedAt >= (f.updatedAt || f.createdAt || 0)) {
      continue;
    }
    folderMap.set(f.id, f);
  }
  for (const f of localFolders) {
    const del = combinedTombstoneMap.get(f.id);
    if (del && del.entityType === 'folder' && del.deletedAt >= (f.updatedAt || f.createdAt || 0)) {
      continue;
    }
    const existing = folderMap.get(f.id);
    if (
      !existing ||
      (f.updatedAt || f.createdAt || 0) >= (existing.updatedAt || existing.createdAt || 0)
    ) {
      folderMap.set(f.id, f);
    }
  }
  const finalFolders = Array.from(folderMap.values());

  const localFoldersSig = localFolders
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(folderFingerprint)
    .join('||');
  const finalFoldersSig = finalFolders
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(folderFingerprint)
    .join('||');
  const foldersChangedLocally = localFoldersSig !== finalFoldersSig;

  // 3b. Fusionar elementos reutilizables (stickers / formulas)
  const localElementsExt = await externalizeElementsForDisk(localElementsRaw);
  const elementMap = new Map<string, ReusableElement>();
  for (const el of baseManifest.elements || []) {
    const ts = el.updatedAt || el.createdAt || 0;
    const del = combinedTombstoneMap.get(el.id);
    if (del && del.entityType === 'element' && del.deletedAt >= ts) {
      continue;
    }
    elementMap.set(el.id, el);
  }
  for (const el of localElementsExt) {
    const ts = el.updatedAt || el.createdAt || 0;
    const del = combinedTombstoneMap.get(el.id);
    if (del && del.entityType === 'element' && del.deletedAt >= ts) {
      continue;
    }
    const existing = elementMap.get(el.id);
    const existingTs = existing ? existing.updatedAt || existing.createdAt || 0 : -1;
    if (!existing || ts >= existingTs) {
      elementMap.set(el.id, el);
    }
  }
  const finalElements = await externalizeElementsForDisk(Array.from(elementMap.values()));

  const localElementsSig = localElementsExt
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(elementFingerprint)
    .join('||');
  const finalElementsSig = finalElements
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(elementFingerprint)
    .join('||');
  const elementsChangedLocally = localElementsSig !== finalElementsSig;

  // 4. Fusionar cuadernos y paginas
  const localNbMap = new Map(localNotebooks.map((n) => [n.id, n]));
  const remoteNbMap = new Map((baseManifest.notebooks || []).map((n) => [n.id, n]));
  const localPagesByNb = new Map<string, NotebookPage[]>();
  for (const p of localPagesAll) {
    const list = localPagesByNb.get(p.notebookId) || [];
    list.push(p);
    localPagesByNb.set(p.notebookId, list);
  }

  const allNbIds = new Set<string>([...localNbMap.keys(), ...remoteNbMap.keys()]);
  const nextNotebookFiles: Record<string, RemoteNotebookManifestEntry> = {
    ...(baseManifest.notebookFiles || {}),
  };
  const nextAssetFiles: Record<string, { fileId: string; mimeType: string; sizeBytes: number }> = {
    ...(baseManifest.assetFiles || {}),
  };

  const adapter = getStorageAdapter();

  const downloadMissingAssets = async (assetIds: string[]) => {
    const uniqueMissing: string[] = [];
    const seen = new Set<string>();
    for (const assetId of assetIds) {
      if (!assetId || seen.has(assetId) || !nextAssetFiles[assetId]) continue;
      seen.add(assetId);
      const localExisting = await adapter.getAsset(assetId);
      if (!localExisting) {
        uniqueMissing.push(assetId);
      }
    }
    await runWithConcurrency(uniqueMissing, ASSET_TRANSFER_CONCURRENCY, async (assetId) => {
      try {
        const entry = nextAssetFiles[assetId];
        if (!entry) return;
        const bytes = await drive.downloadBytes(entry.fileId);
        await adapter.putAsset(assetId, bytes, entry.mimeType || 'application/octet-stream');
      } catch (err) {
        console.warn(`[Tintel Sync] Error descargando asset ${assetId}:`, err);
      }
    });
  };

  const uploadMissingRemoteAssets = async (assetIds: string[]) => {
    const toUpload = Array.from(new Set(assetIds)).filter(
      (assetId) => Boolean(assetId) && !nextAssetFiles[assetId]
    );
    await runWithConcurrency(toUpload, ASSET_TRANSFER_CONCURRENCY, async (assetId) => {
      if (nextAssetFiles[assetId]) return;
      const localAsset = await adapter.getAsset(assetId);
      if (!localAsset) return;
      const uploaded = await drive.uploadBinary(
        `asset_${assetId}`,
        localAsset.bytes,
        localAsset.mimeType
      );
      nextAssetFiles[assetId] = {
        fileId: uploaded.id,
        mimeType: localAsset.mimeType,
        sizeBytes: localAsset.bytes.byteLength,
      };
    });
  };

  // Sincronizar binarios de elementos reutilizables
  const elementAssetIds = collectReferencedAssetIds([], [], finalElements);
  await downloadMissingAssets(elementAssetIds);
  await uploadMissingRemoteAssets(elementAssetIds);

  const finalNotebooks: Notebook[] = [];
  const finalPagesToWriteLocal: NotebookPage[] = [];
  const touchedPageNotebookIds = new Set<string>();
  const deletedNotebookIds: string[] = [];
  let totalConflictsCreated = 0;
  let skippedNotebooks = 0;
  let anyLocalNotebookOrPageChange = false;

  for (const nbId of allNbIds) {
    const localNb = localNbMap.get(nbId);
    const remoteNb = remoteNbMap.get(nbId);
    const del = combinedTombstoneMap.get(nbId);
    const latestNbTs = Math.max(localNb?.updatedAt || 0, remoteNb?.updatedAt || 0);

    if (del && del.entityType === 'notebook' && del.deletedAt >= latestNbTs) {
      deletedNotebookIds.push(nbId);
      delete nextAckedRevisions[nbId];
      for (const lp of localPagesByNb.get(nbId) || []) {
        delete nextAckedPageFps[lp.id];
      }
      if (nextNotebookFiles[nbId]) {
        try {
          await drive.deleteFile(nextNotebookFiles[nbId].fileId);
        } catch {}
        delete nextNotebookFiles[nbId];
      }
      if (localNb) anyLocalNotebookOrPageChange = true;
      continue;
    }

    const remoteEntry = nextNotebookFiles[nbId];
    const ackedRev = ackedState.notebookRevisions[nbId];
    const remoteRev = remoteEntry?.revision;
    const shouldPullRemote =
      Boolean(remoteEntry) &&
      (!localNb ||
        (remoteRev !== undefined
          ? remoteRev !== ackedRev
          : (remoteEntry.updatedAt || 0) > lastSyncedAt));

    let remotePages: NotebookPage[] = [];
    let resolvedRemoteNb = remoteNb;
    if (shouldPullRemote && remoteEntry) {
      try {
        const remotePayload = await drive.downloadJson<RemoteNotebookFile>(remoteEntry.fileId);
        if (!remotePayload || !Array.isArray(remotePayload.pages)) {
          throw new Error(`Payload remoto invalido en cuaderno ${nbId}`);
        }
        remotePages = remotePayload.pages;
        if (remotePayload.notebook) {
          resolvedRemoteNb = remotePayload.notebook;
        }
      } catch (err) {
        console.warn(
          `[Tintel Sync] Descarga fallida para cuaderno ${nbId}; se omite en este ciclo:`,
          err
        );
        skippedNotebooks++;
        if (localNb) {
          finalNotebooks.push(localNb);
        } else if (remoteNb) {
          finalNotebooks.push(remoteNb);
        }
        continue;
      }
    }

    const rawLocalPages = localPagesByNb.get(nbId) || [];
    const externalizedLocalPages = await externalizePagesForDisk(rawLocalPages);

    const mergedNb: Notebook =
      localNb && resolvedRemoteNb
        ? (localNb.updatedAt || 0) >= (resolvedRemoteNb.updatedAt || 0)
          ? localNb
          : resolvedRemoteNb
        : (localNb || resolvedRemoteNb)!;

    const nbMetaChangedLocally =
      !localNb || notebookMetadataFingerprint(localNb) !== notebookMetadataFingerprint(mergedNb);
    if (nbMetaChangedLocally) {
      anyLocalNotebookOrPageChange = true;
    }

    let mergedPages: NotebookPage[];
    let notebookPagesChangedLocally = false;
    let needPushNotebook = false;

    const localPagesModifiedSinceAck = externalizedLocalPages.some((p) => {
      const ackFp = basePageFpMap.get(p.id);
      return ackFp === undefined || pageContentFingerprint(p) !== ackFp;
    });
    const localPageDeletedSinceAck = Array.from(localTombstoneMap.values()).some(
      (t) => t.entityType === 'page' && t.notebookId === nbId && basePageFpMap.has(t.id)
    );

    if (shouldPullRemote) {
      const mergeRes = mergeNotebookPages(
        externalizedLocalPages,
        remotePages,
        lastSyncedAt,
        localTombstoneMap,
        remoteTombstoneMap,
        basePageFpMap
      );
      mergedPages = mergeRes.mergedPages;
      totalConflictsCreated += mergeRes.conflictsCreated;
      notebookPagesChangedLocally = mergeRes.localChanged || !localNb;
      if (notebookPagesChangedLocally) {
        anyLocalNotebookOrPageChange = true;
      }
      needPushNotebook =
        mergeRes.remoteChanged ||
        !remoteEntry ||
        (mergedNb.updatedAt || 0) > (remoteEntry.updatedAt || 0);
    } else {
      mergedPages = externalizedLocalPages;
      needPushNotebook =
        !remoteEntry ||
        localPagesModifiedSinceAck ||
        localPageDeletedSinceAck ||
        (mergedNb.updatedAt || 0) > (remoteEntry.updatedAt || 0);
    }

    const neededAssetIds = collectReferencedAssetIds([mergedNb], mergedPages);
    await downloadMissingAssets(neededAssetIds);

    const externalized = await externalizePagesForDisk(mergedPages);
    const referencedAfterExt = collectReferencedAssetIds([mergedNb], externalized);
    await uploadMissingRemoteAssets(referencedAfterExt);

    const nowTs = Date.now();
    const updatedNb: Notebook = {
      ...mergedNb,
      pageCount: externalized.length,
      lastSyncedAt: nowTs,
    };

    let effectiveRevision = remoteEntry?.revision ?? 1;
    if (needPushNotebook) {
      effectiveRevision = (remoteEntry?.revision ?? 0) + 1;
      const nbPayload: RemoteNotebookFile = {
        format: 'tintel_cloud_notebook_v1',
        updatedAt: updatedNb.updatedAt || nowTs,
        notebook: updatedNb,
        pages: externalized,
      };
      const serializedBytes = new TextEncoder().encode(JSON.stringify(nbPayload)).byteLength;
      const uploadedNb = await drive.uploadJson(
        `nb_${nbId}.json`,
        nbPayload,
        remoteEntry?.fileId
      );
      nextNotebookFiles[nbId] = {
        fileId: uploadedNb.id,
        updatedAt: nbPayload.updatedAt,
        revision: effectiveRevision,
        uploadedAt: nowTs,
        sizeBytes: Number(uploadedNb.size) || serializedBytes,
      };
    }

    nextAckedRevisions[nbId] = effectiveRevision;
    for (const oldPage of rawLocalPages) {
      delete nextAckedPageFps[oldPage.id];
    }
    for (const syncedPage of externalized) {
      nextAckedPageFps[syncedPage.id] = pageContentFingerprint(syncedPage);
    }

    finalNotebooks.push(updatedNb);
    if (notebookPagesChangedLocally) {
      touchedPageNotebookIds.add(nbId);
      finalPagesToWriteLocal.push(...externalized);
    }
  }

  // 4b. Fusionar settings (tema, configuracion personalizada, paletas y ranuras de herramientas)
  const localSettingsSnap = collectLocalSettingsSnapshot();
  const localSettingsTs = Number(localSettingsSnap.settingsUpdatedAt || '0');
  const remoteSettings = baseManifest.settings;
  const remoteSettingsTs = Number(remoteSettings?.updatedAt || '0');
  let finalSettingsPayload: RemoteSettingsPayload | undefined;
  let settingsChangedLocally = false;

  if (remoteSettings && remoteSettingsTs > localSettingsTs) {
    finalSettingsPayload = remoteSettings;
    settingsChangedLocally = true;
  } else {
    const hasAnyLocalSetting = Boolean(
      localSettingsSnap.appTheme ||
        localSettingsSnap.customThemeConfig ||
        localSettingsSnap.writingToolState ||
        localSettingsSnap.geometryToolState ||
        localSettingsSnap.eraserToolState ||
        localSettingsSnap.selectionToolState ||
        localSettingsSnap.textToolStyle ||
        localSettingsSnap.laserToolState ||
        localSettingsSnap.customPaperColor
    );
    if (hasAnyLocalSetting) {
      finalSettingsPayload = {
        updatedAt: localSettingsTs || Date.now(),
        appTheme: localSettingsSnap.appTheme,
        customThemeConfig: localSettingsSnap.customThemeConfig,
        writingToolState: localSettingsSnap.writingToolState,
        geometryToolState: localSettingsSnap.geometryToolState,
        eraserToolState: localSettingsSnap.eraserToolState,
        selectionToolState: localSettingsSnap.selectionToolState,
        textToolStyle: localSettingsSnap.textToolStyle,
        laserToolState: localSettingsSnap.laserToolState,
        customPaperColor: localSettingsSnap.customPaperColor,
      };
    } else if (remoteSettings) {
      finalSettingsPayload = remoteSettings;
    }
  }

  // 5. Commit atomico logico del manifest.json en Google Drive
  const syncedAt = Date.now();
  const nextManifest: RemoteManifest = {
    version: 1,
    updatedAt: syncedAt,
    folders: finalFolders,
    notebooks: finalNotebooks,
    elements: finalElements,
    settings: finalSettingsPayload,
    tombstones: mergedTombstones,
    notebookFiles: nextNotebookFiles,
    assetFiles: nextAssetFiles,
  };

  const manifestBytesLength = new TextEncoder().encode(JSON.stringify(nextManifest)).byteLength;
  const uploadedManifest = await drive.uploadJson(
    MANIFEST_FILE_NAME,
    nextManifest,
    manifestFileId || undefined
  );
  manifestFileId = uploadedManifest.id;

  // 6. Aplicar cambios remotos a IndexedDB (incluyendo pageStrokes y elements) sin re-marcar pendientes
  const tombstonesChanged = mergedTombstones.length !== localTombstones.length;
  if (
    anyLocalNotebookOrPageChange ||
    deletedNotebookIds.length > 0 ||
    foldersChangedLocally ||
    elementsChangedLocally ||
    tombstonesChanged ||
    settingsChangedLocally
  ) {
    setSuppressSyncTracking(true);
    try {
      const metaPagesToWrite: NotebookPage[] = [];
      const strokeRecordsToWrite: PageStrokesRecord[] = [];
      for (const pg of finalPagesToWriteLocal) {
        const { metaPage, strokesRecord } = splitPageForStorage(pg);
        metaPagesToWrite.push(metaPage);
        if (strokesRecord.strokes.length > 0) {
          strokeRecordsToWrite.push(strokesRecord);
        }
      }

      await db.transaction(
        'rw',
        [
          db.folders,
          db.notebooks,
          db.pages,
          db.pageStrokes,
          db.pageThumbnails,
          db.elements,
          db.tombstones,
        ],
        async () => {
          if (foldersChangedLocally) {
            await db.folders.clear();
            if (finalFolders.length > 0) {
              await db.folders.bulkPut(finalFolders);
            }
          }

          if (elementsChangedLocally) {
            await db.elements.clear();
            if (finalElements.length > 0) {
              await db.elements.bulkPut(finalElements);
            }
          }

          for (const delNbId of deletedNotebookIds) {
            await db.notebooks.delete(delNbId);
            await db.pages.where('notebookId').equals(delNbId).delete();
            await db.pageStrokes.where('notebookId').equals(delNbId).delete();
            await db.pageThumbnails.where('notebookId').equals(delNbId).delete();
          }

          if (finalNotebooks.length > 0) {
            await db.notebooks.bulkPut(finalNotebooks);
          }

          if (touchedPageNotebookIds.size > 0 || metaPagesToWrite.length > 0) {
            const touchedNbIds = new Set<string>([
              ...touchedPageNotebookIds,
              ...metaPagesToWrite.map((p) => p.notebookId),
            ]);
            for (const tid of touchedNbIds) {
              await db.pages.where('notebookId').equals(tid).delete();
              await db.pageStrokes.where('notebookId').equals(tid).delete();
              await db.pageThumbnails.where('notebookId').equals(tid).delete();
            }
            if (metaPagesToWrite.length > 0) {
              await db.pages.bulkPut(metaPagesToWrite);
            }
            if (strokeRecordsToWrite.length > 0) {
              await db.pageStrokes.bulkPut(strokeRecordsToWrite);
            }
          }

          await db.tombstones.clear();
          if (mergedTombstones.length > 0) {
            await db.tombstones.bulkPut(mergedTombstones);
          }
        }
      );

      if (settingsChangedLocally && remoteSettings) {
        applySettingsSnapshotToLocalStorage({
          appTheme: remoteSettings.appTheme,
          customThemeConfig: remoteSettings.customThemeConfig,
          writingToolState: remoteSettings.writingToolState,
          geometryToolState: remoteSettings.geometryToolState,
          eraserToolState: remoteSettings.eraserToolState,
          selectionToolState: remoteSettings.selectionToolState,
          textToolStyle: remoteSettings.textToolStyle,
          laserToolState: remoteSettings.laserToolState,
          customPaperColor: remoteSettings.customPaperColor,
          settingsUpdatedAt: String(remoteSettings.updatedAt),
        });
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(SETTINGS_UPDATED_KEY, String(remoteSettings.updatedAt));
        }
      }
    } finally {
      setSuppressSyncTracking(false);
    }

    if (typeof window !== 'undefined') {
      if (elementsChangedLocally) {
        window.dispatchEvent(new CustomEvent('tintel:elements-updated'));
      }
      if (settingsChangedLocally) {
        window.dispatchEvent(new CustomEvent('tintel:settings-synced'));
      }
    }

    await flushDatabaseToDisk();
  }

  if (skippedNotebooks === 0) {
    await writeSyncStateValue(SYNC_KEY_LAST_SYNCED, String(syncedAt));
  }
  await writeSyncStateValue(SYNC_KEY_MANIFEST_ID, manifestFileId);
  await writeSyncStateValue(
    SYNC_KEY_ACKED_STATE,
    JSON.stringify({
      notebookRevisions: nextAckedRevisions,
      pageBaseFingerprints: nextAckedPageFps,
    } satisfies AckedSyncState)
  );

  // Evitar paginar listFiles en cada auto-sync calculando el uso en O(1) desde el manifiesto
  const usage = options?.refreshExactUsage
    ? await drive.getAppDataUsage()
    : computeUsageFromManifest(
        nextManifest,
        Number(uploadedManifest.size) || manifestBytesLength
      );

  return { syncedAt, conflictsCreated: totalConflictsCreated, skippedNotebooks, usage };
}

export async function cleanOrphanRemoteAssets(
  drive: DriveClientInterface
): Promise<{ deletedCount: number; freedBytes: number; usage: DriveAppDataUsage }> {
  const [notebooks, pages, elements, files, manifestFound] = await Promise.all([
    db.notebooks.toArray(),
    getAllPagesWithStrokes(),
    db.elements.toArray(),
    drive.listFiles('trashed = false'),
    drive.findFileByName(MANIFEST_FILE_NAME),
  ]);
  const [externalizedPages, externalizedElements] = await Promise.all([
    externalizePagesForDisk(pages),
    externalizeElementsForDisk(elements),
  ]);
  const keepSet = new Set(
    collectReferencedAssetIds(notebooks, externalizedPages, externalizedElements)
  );

  let remoteManifest: RemoteManifest | null = null;
  if (manifestFound) {
    try {
      remoteManifest = await drive.downloadJson<RemoteManifest>(manifestFound.id);
      for (const id of collectReferencedAssetIds(
        remoteManifest.notebooks || [],
        [],
        remoteManifest.elements || []
      )) {
        keepSet.add(id);
      }
      for (const entry of Object.values(remoteManifest.notebookFiles || {})) {
        try {
          const nbFile = await drive.downloadJson<RemoteNotebookFile>(entry.fileId);
          for (const id of collectReferencedAssetIds([nbFile.notebook], nbFile.pages || [])) {
            keepSet.add(id);
          }
        } catch {
          const usage = await drive.getAppDataUsage();
          return { deletedCount: 0, freedBytes: 0, usage };
        }
      }
    } catch {
      const usage = await drive.getAppDataUsage();
      return { deletedCount: 0, freedBytes: 0, usage };
    }
  }

  let deletedCount = 0;
  let freedBytes = 0;

  for (const f of files) {
    if (!f.name.startsWith('asset_')) continue;
    const assetId = f.name.slice('asset_'.length);
    if (keepSet.has(assetId)) continue;
    try {
      await drive.deleteFile(f.id);
      deletedCount++;
      freedBytes += Number(f.size || 0);
      if (remoteManifest?.assetFiles?.[assetId]) {
        delete remoteManifest.assetFiles[assetId];
      }
    } catch {}
  }

  if (remoteManifest && manifestFound && deletedCount > 0) {
    try {
      await drive.uploadJson(MANIFEST_FILE_NAME, remoteManifest, manifestFound.id);
    } catch {}
  }

  const usage = await drive.getAppDataUsage();
  return { deletedCount, freedBytes, usage };
}

class CloudSyncManager {
  private status: CloudSyncStatus = {
    state: 'disconnected',
    user: null,
    lastSyncedAt: null,
    lastError: null,
    pendingChanges: false,
    conflictsCreated: 0,
    usage: null,
  };
  private authStatus: GoogleAuthStatus = {
    supported: false,
    signedIn: false,
    user: null,
    hasClientId: false,
    clientId: '',
    hasClientSecret: false,
    encryptionAvailable: false,
  };
  private listeners = new Set<() => void>();
  private syncPromise: Promise<void> | null = null;
  private intervalId: number | null = null;
  private unsubMutations: (() => void) | null = null;
  private mutationEpoch = 0;
  private lastMutationAt = 0;
  private lastAutoSyncAt = 0;
  private activePointerIds = new Set<number>();
  private cleanupPointerListeners: (() => void) | null = null;
  private started = false;

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    this.listeners.forEach((fn) => {
      try {
        fn();
      } catch {}
    });
  }

  getStatus(): CloudSyncStatus {
    return this.status;
  }

  getAuthStatus(): GoogleAuthStatus {
    return this.authStatus;
  }

  private createDriveClient(): GoogleDriveClient {
    return new GoogleDriveClient(async (forceRefresh = false) => {
      const tokenRes = await getGoogleAuthProvider().getAccessToken(forceRefresh);
      if (!tokenRes.ok || !tokenRes.accessToken) {
        throw new Error(tokenRes.error || 'No se pudo obtener token de Google.');
      }
      return tokenRes.accessToken;
    });
  }

  async init(): Promise<void> {
    if (this.started) return;
    this.started = true;

    const lastSyncedRaw = await readSyncStateValue(SYNC_KEY_LAST_SYNCED);
    const lastSyncedAt = lastSyncedRaw ? Number(lastSyncedRaw) || null : null;

    await this.refreshAuthStatus(lastSyncedAt);

    this.unsubMutations = subscribeLocalMutations(() => {
      this.mutationEpoch++;
      this.lastMutationAt = Date.now();
      if (this.authStatus.signedIn) {
        const nextState =
          this.status.state === 'syncing'
            ? 'syncing'
            : typeof navigator !== 'undefined' && !navigator.onLine
              ? 'offline'
              : 'pending';
        if (!this.status.pendingChanges || this.status.state !== nextState) {
          this.status = {
            ...this.status,
            pendingChanges: true,
            state: nextState,
          };
          this.emit();
        }
      }
    });

    if (typeof window !== 'undefined') {
      const handlePointerDown = (e: PointerEvent) => {
        this.activePointerIds.add(e.pointerId);
      };
      const handlePointerUpOrCancel = (e: PointerEvent) => {
        this.activePointerIds.delete(e.pointerId);
      };
      const handleClearActivePointers = () => {
        this.activePointerIds.clear();
      };
      const handleVisibilityChange = () => {
        if (typeof document !== 'undefined' && document.hidden) {
          this.activePointerIds.clear();
        }
      };
      const handleOnline = () => {
        if (this.authStatus.signedIn) {
          void this.syncNow();
        }
      };
      const handleOffline = () => {
        if (this.authStatus.signedIn) {
          this.status = { ...this.status, state: 'offline' };
          this.emit();
        }
      };
      window.addEventListener('pointerdown', handlePointerDown, { passive: true, capture: true });
      window.addEventListener('pointerup', handlePointerUpOrCancel, {
        passive: true,
        capture: true,
      });
      window.addEventListener('pointercancel', handlePointerUpOrCancel, {
        passive: true,
        capture: true,
      });
      window.addEventListener('blur', handleClearActivePointers);
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', handleVisibilityChange);
      }
      window.addEventListener('online', handleOnline);
      window.addEventListener('offline', handleOffline);
      this.cleanupPointerListeners = () => {
        window.removeEventListener('pointerdown', handlePointerDown, { capture: true });
        window.removeEventListener('pointerup', handlePointerUpOrCancel, { capture: true });
        window.removeEventListener('pointercancel', handlePointerUpOrCancel, { capture: true });
        window.removeEventListener('blur', handleClearActivePointers);
        if (typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', handleVisibilityChange);
        }
        window.removeEventListener('online', handleOnline);
        window.removeEventListener('offline', handleOffline);
      };

      this.intervalId = window.setInterval(() => {
        const now = Date.now();
        const isIdleAfterWriting =
          this.activePointerIds.size === 0 && now - this.lastMutationAt >= 12_000;
        const autoSyncCooldownReady = now - this.lastAutoSyncAt >= 60_000;
        if (
          this.authStatus.signedIn &&
          this.status.pendingChanges &&
          navigator.onLine &&
          !this.syncPromise &&
          isIdleAfterWriting &&
          autoSyncCooldownReady
        ) {
          this.lastAutoSyncAt = now;
          void this.syncNow();
        }
      }, 15_000);
    }

    if (this.authStatus.signedIn && (typeof navigator === 'undefined' || navigator.onLine)) {
      void this.syncNow();
    }
  }

  async refreshAuthStatus(knownLastSyncedAt?: number | null): Promise<void> {
    this.authStatus = await getGoogleAuthProvider().getStatus();
    const lastSyncedAt =
      knownLastSyncedAt !== undefined ? knownLastSyncedAt : this.status.lastSyncedAt;

    if (!this.authStatus.signedIn) {
      this.status = {
        state: 'disconnected',
        user: null,
        lastSyncedAt,
        lastError: null,
        pendingChanges: false,
        conflictsCreated: 0,
        usage: null,
      };
    } else {
      const offline = typeof navigator !== 'undefined' && !navigator.onLine;
      this.status = {
        ...this.status,
        state: offline ? 'offline' : this.status.pendingChanges ? 'pending' : 'idle',
        user: this.authStatus.user,
        lastSyncedAt,
      };
    }
    this.emit();
  }

  async setClientConfig(clientId: string, clientSecret?: string): Promise<void> {
    this.authStatus = await getGoogleAuthProvider().setConfig(clientId, clientSecret);
    this.emit();
  }

  async signIn(): Promise<{ ok: boolean; error?: string }> {
    const res = await getGoogleAuthProvider().signIn();
    await this.refreshAuthStatus();
    if (!res.ok) {
      this.status = {
        ...this.status,
        lastError: res.error || 'Error iniciando sesion con Google.',
        state: this.authStatus.signedIn ? 'error' : 'disconnected',
      };
      this.emit();
      return { ok: false, error: res.error };
    }
    void this.syncNow({ refreshExactUsage: true });
    return { ok: true };
  }

  async signOut(): Promise<void> {
    await getGoogleAuthProvider().signOut();
    await clearAllSyncStateKeys();
    await this.refreshAuthStatus(null);
  }

  async syncNow(options?: { refreshExactUsage?: boolean }): Promise<void> {
    if (!this.authStatus.signedIn) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      this.status = { ...this.status, state: 'offline' };
      this.emit();
      return;
    }
    if (this.syncPromise) return this.syncPromise;

    const epochAtStart = this.mutationEpoch;
    this.status = { ...this.status, state: 'syncing', lastError: null };
    this.emit();

    this.syncPromise = (async () => {
      try {
        const drive = this.createDriveClient();
        const result = await runGoogleDriveSync(drive, options);
        const mutatedDuringSync =
          this.mutationEpoch !== epochAtStart || result.skippedNotebooks > 0;
        this.status = {
          state: mutatedDuringSync ? 'pending' : 'idle',
          user: this.authStatus.user,
          lastSyncedAt: result.syncedAt,
          lastError:
            result.skippedNotebooks > 0
              ? `${result.skippedNotebooks} cuaderno(s) pendientes por red inestable.`
              : null,
          pendingChanges: mutatedDuringSync,
          conflictsCreated: result.conflictsCreated,
          usage: result.usage,
        };
      } catch (err) {
        this.status = {
          ...this.status,
          state: 'error',
          lastError: err instanceof Error ? err.message : String(err),
        };
      } finally {
        this.syncPromise = null;
        this.emit();
      }
    })();

    return this.syncPromise;
  }

  async cleanOrphanAssets(): Promise<{ deletedCount: number; freedBytes: number } | null> {
    if (!this.authStatus.signedIn) return null;
    const drive = this.createDriveClient();
    const res = await cleanOrphanRemoteAssets(drive);
    this.status = { ...this.status, usage: res.usage };
    this.emit();
    return { deletedCount: res.deletedCount, freedBytes: res.freedBytes };
  }

  notifyEnteredLibrary(): void {
    if (this.authStatus.signedIn && !this.syncPromise) {
      void this.syncNow();
    }
  }

  dispose(): void {
    if (this.intervalId !== null && typeof window !== 'undefined') {
      window.clearInterval(this.intervalId);
      this.intervalId = null;
    }
    if (this.cleanupPointerListeners) {
      this.cleanupPointerListeners();
      this.cleanupPointerListeners = null;
    }
    this.activePointerIds.clear();
    if (this.unsubMutations) {
      this.unsubMutations();
      this.unsubMutations = null;
    }
  }
}

export const cloudSyncManager = new CloudSyncManager();
