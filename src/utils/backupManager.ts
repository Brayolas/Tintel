import {
  applySettingsSnapshotToLocalStorage,
  collectLocalSettingsSnapshot,
  db,
  flushDatabaseToDisk,
  getAllPagesWithStrokes,
  getNotebookPagesWithStrokes,
  markNotebookDirty,
  recordSettingsMutation,
  runBeforeDiskFlushCallbacks,
  setSuppressSyncTracking,
  splitPageForStorage,
} from '../db/database';
import {
  externalizeElementsForDisk,
  externalizePagesForDisk,
  hydrateElementsFromAssets,
  hydratePagesFromAssets,
  loadAssetAsDataUrl,
  saveDataUrlToAssets,
} from '../db/assetManager';
import { saveOrShareFile } from './fileSave';
import type {
  Folder,
  Notebook,
  NotebookPage,
  PageStrokesRecord,
  ReusableElement,
} from '../types/tintel';

const PAGE_EXTERNALIZE_BATCH_SIZE = 8;

async function externalizePagesInBatches(pages: NotebookPage[]): Promise<NotebookPage[]> {
  if (pages.length <= PAGE_EXTERNALIZE_BATCH_SIZE) {
    return externalizePagesForDisk(pages);
  }
  const out: NotebookPage[] = [];
  for (let i = 0; i < pages.length; i += PAGE_EXTERNALIZE_BATCH_SIZE) {
    const batch = pages.slice(i, i + PAGE_EXTERNALIZE_BATCH_SIZE);
    const slimBatch = await externalizePagesForDisk(batch);
    out.push(...slimBatch);
  }
  return out;
}

const sanitizeId = (raw: unknown, prefix: string): string => {
  const clean = String(raw || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
  return clean || `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
};

export interface TintelBackupPayload {
  format: 'tintel_backup';
  version: 2;
  exportedAt: string;
  appName: 'Tintel';
  metadata: {
    totalNotebooks: number;
    totalPages: number;
    totalFolders: number;
    totalElements?: number;
  };
  data: {
    folders: Folder[];
    notebooks: Notebook[];
    pages: NotebookPage[];
    elements?: ReusableElement[];
    settings?: Record<string, any>;
    sourcePdfs?: Record<string, string>;
  };
}

/**
 * Construye el Blob JSON del respaldo completo `.tintel` por fragmentos (`BlobPart[]`)
 * hidratando pagina por pagina para evitar picos de memoria RAM en WebView Android.
 */
export async function buildTintelBackupBlob(): Promise<{
  blob: Blob;
  stats: { notebooks: number; pages: number; folders: number; elements: number };
}> {
  await runBeforeDiskFlushCallbacks();

  const [folders, notebooks, pages, elements] = await Promise.all([
    db.folders.toArray(),
    db.notebooks.toArray(),
    getAllPagesWithStrokes(),
    db.elements.toArray(),
  ]);

  const settings = collectLocalSettingsSnapshot();
  const metadata = {
    totalNotebooks: notebooks.length,
    totalPages: pages.length,
    totalFolders: folders.length,
    totalElements: elements.length,
  };

  const parts: BlobPart[] = [
    `{"format":"tintel_backup","version":2,"exportedAt":${JSON.stringify(new Date().toISOString())},"appName":"Tintel","metadata":${JSON.stringify(metadata)},"data":{"folders":${JSON.stringify(folders)},"notebooks":${JSON.stringify(notebooks)},"pages":[`,
  ];

  for (let i = 0; i < pages.length; i++) {
    const [hydrated] = await hydratePagesFromAssets([pages[i]]);
    parts.push((i > 0 ? ',' : '') + JSON.stringify(hydrated));
  }

  parts.push('],"elements":[');
  for (let i = 0; i < elements.length; i++) {
    const [hydratedEl] = await hydrateElementsFromAssets([elements[i]]);
    parts.push((i > 0 ? ',' : '') + JSON.stringify(hydratedEl));
  }

  parts.push(`],"settings":${JSON.stringify(settings)}`);

  const uniqueSourcePdfIds = new Set<string>();
  for (const nb of notebooks) {
    if (nb.sourcePdfAssetId) {
      uniqueSourcePdfIds.add(nb.sourcePdfAssetId);
    }
  }
  let wroteSourcePdfSection = false;
  for (const assetId of uniqueSourcePdfIds) {
    const dataUrl = await loadAssetAsDataUrl(assetId);
    if (dataUrl) {
      if (!wroteSourcePdfSection) {
        parts.push(',"sourcePdfs":{');
        wroteSourcePdfSection = true;
      } else {
        parts.push(',');
      }
      parts.push(`${JSON.stringify(assetId)}:${JSON.stringify(dataUrl)}`);
    }
  }
  if (wroteSourcePdfSection) {
    parts.push('}');
  }
  parts.push('}}');

  return {
    blob: new Blob(parts, { type: 'application/json' }),
    stats: {
      notebooks: notebooks.length,
      pages: pages.length,
      folders: folders.length,
      elements: elements.length,
    },
  };
}

/**
 * Exporta toda la base de datos de Tintel (cuadernos, paginas, trazos, imagenes, elementos reutilizables, texto y carpetas)
 * en un unico archivo serializado .tintel descargable o compartible.
 */
export async function exportTintelBackup(): Promise<{
  filename: string;
  stats: { notebooks: number; pages: number; folders: number; elements: number };
}> {
  const { blob, stats } = await buildTintelBackupBlob();
  const dateStr = new Date().toISOString().slice(0, 10);
  const timeStr = new Date().toTimeString().slice(0, 5).replace(':', '');
  const filename = `Tintel_Respaldo_${dateStr}_${timeStr}.tintel`;

  await saveOrShareFile(blob, filename, 'application/json');

  return { filename, stats };
}

/**
 * Lee y restaura un archivo .tintel en la base de datos Dexie IndexedDB
 * (incluyendo pageStrokes, elements y assets).
 */
export async function importTintelBackup(
  file: File
): Promise<{ notebooks: number; pages: number; folders: number; elements: number }> {
  const text = await file.text();
  const json = JSON.parse(text);

  const isSupportedBackup =
    json &&
    (json.format === 'tintel_backup' ||
      (Array.isArray(json.data?.notebooks) && Array.isArray(json.data?.pages)) ||
      (Array.isArray(json.notebooks) && Array.isArray(json.pages)));

  if (!isSupportedBackup) {
    throw new Error('El archivo no tiene el formato de respaldo de Tintel (.tintel).');
  }

  const rawFolders: Folder[] = Array.isArray(json.data?.folders || json.folders)
    ? json.data?.folders || json.folders
    : [];
  const rawNotebooks: Notebook[] = Array.isArray(json.data?.notebooks || json.notebooks)
    ? json.data?.notebooks || json.notebooks
    : [];
  const rawPages: NotebookPage[] = Array.isArray(json.data?.pages || json.pages)
    ? json.data?.pages || json.pages
    : [];
  const rawElements: ReusableElement[] = Array.isArray(json.data?.elements || json.elements)
    ? json.data?.elements || json.elements
    : [];
  const settings = json.data?.settings || json.settings;
  const rawSourcePdfs = (json.data?.sourcePdfs || json.sourcePdfs) as
    | Record<string, unknown>
    | undefined;

  const sourcePdfIdMap = new Map<string, string>();
  if (rawSourcePdfs && typeof rawSourcePdfs === 'object') {
    for (const [oldAssetId, val] of Object.entries(rawSourcePdfs)) {
      if (typeof val === 'string' && val.startsWith('data:')) {
        const savedId = await saveDataUrlToAssets(val);
        if (savedId) {
          sourcePdfIdMap.set(oldAssetId, savedId);
        }
      }
    }
  }

  const folders: Folder[] = rawFolders
    .filter((f) => f && typeof f === 'object')
    .map((f) => ({
      ...f,
      id: sanitizeId(f.id, 'fld'),
      name: String(f.name || 'Carpeta').slice(0, 120),
    }));

  const notebooks: Notebook[] = rawNotebooks
    .filter((nb) => nb && typeof nb === 'object')
    .map((nb) => ({
      ...nb,
      id: sanitizeId(nb.id, 'nb'),
      folderId: nb.folderId ? sanitizeId(nb.folderId, 'fld') : null,
      title: String(nb.title || 'Cuaderno').slice(0, 140),
      sourcePdfAssetId: nb.sourcePdfAssetId
        ? sourcePdfIdMap.get(nb.sourcePdfAssetId) || nb.sourcePdfAssetId
        : undefined,
    }));

  const pages: NotebookPage[] = rawPages
    .filter((pg) => pg && typeof pg === 'object')
    .map((pg, idx) => ({
      ...pg,
      id: sanitizeId(pg.id, `pg_${idx}`),
      notebookId: sanitizeId(pg.notebookId, 'nb'),
      strokes: Array.isArray(pg.strokes) ? pg.strokes : [],
    }));

  const elements: ReusableElement[] = rawElements
    .filter((el) => el && typeof el === 'object')
    .map((el, idx) => ({
      ...el,
      id: sanitizeId(el.id, `el_${idx}`),
      notebookId: el.notebookId ? sanitizeId(el.notebookId, 'nb') : undefined,
      name: String(el.name || `Elemento ${idx + 1}`).slice(0, 120),
      strokes: Array.isArray(el.strokes) ? el.strokes : [],
      images: Array.isArray(el.images) ? el.images : [],
      textBoxes: Array.isArray(el.textBoxes) ? el.textBoxes : [],
      createdAt: Number(el.createdAt) || Date.now(),
    }));

  const slimPages = await externalizePagesInBatches(pages);
  const slimElements = await externalizeElementsForDisk(elements);

  const metaPages: NotebookPage[] = [];
  const strokeRecords: PageStrokesRecord[] = [];
  for (const pg of slimPages) {
    const { metaPage, strokesRecord } = splitPageForStorage(pg);
    metaPages.push(metaPage);
    if (strokesRecord.strokes.length > 0) {
      strokeRecords.push(strokesRecord);
    }
  }

  const importedNbIds = notebooks.map((nb) => nb.id);

  setSuppressSyncTracking(true);
  try {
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
        if (folders.length > 0) {
          await db.folders.bulkPut(folders);
        }
        if (notebooks.length > 0) {
          await db.notebooks.bulkPut(notebooks);
          await db.pages.where('notebookId').anyOf(importedNbIds).delete();
          await db.pageStrokes.where('notebookId').anyOf(importedNbIds).delete();
          await db.pageThumbnails.where('notebookId').anyOf(importedNbIds).delete();
        }
        if (metaPages.length > 0) {
          await db.pages.bulkPut(metaPages);
        }
        if (strokeRecords.length > 0) {
          await db.pageStrokes.bulkPut(strokeRecords);
        }
        if (slimElements.length > 0) {
          await db.elements.bulkPut(slimElements);
        }
        const restoredIds = [
          ...folders.map((f) => f.id),
          ...notebooks.map((nb) => nb.id),
          ...metaPages.map((pg) => pg.id),
          ...slimElements.map((el) => el.id),
        ];
        if (restoredIds.length > 0) {
          await db.tombstones.bulkDelete(restoredIds);
        }
      }
    );
  } finally {
    setSuppressSyncTracking(false);
  }

  markNotebookDirty(null);
  applySettingsSnapshotToLocalStorage(settings);
  if (settings && typeof settings === 'object') {
    recordSettingsMutation();
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('tintel:elements-updated'));
    window.dispatchEvent(new CustomEvent('tintel:settings-synced'));
  }

  await flushDatabaseToDisk();

  return {
    notebooks: notebooks.length,
    pages: pages.length,
    folders: folders.length,
    elements: slimElements.length,
  };
}

export interface TintelNotebookPayload {
  format: 'tintel_notebook';
  version: 1;
  exportedAt: string;
  appName: 'Tintel';
  metadata: {
    title: string;
    totalPages: number;
    totalElements: number;
  };
  data: {
    notebook: Notebook;
    pages: NotebookPage[];
    elements?: ReusableElement[];
    sourcePdf?: {
      assetId: string;
      dataUrl: string;
    };
  };
}

export async function buildSingleNotebookPayload(
  notebookId: string
): Promise<TintelNotebookPayload> {
  await runBeforeDiskFlushCallbacks();

  const notebook = await db.notebooks.get(notebookId);
  if (!notebook) {
    throw new Error('No se encontró el cuaderno especificado para exportar.');
  }

  const [pages, rawElements] = await Promise.all([
    getNotebookPagesWithStrokes(notebookId),
    db.elements.filter((el) => el.notebookId === notebookId).toArray(),
  ]);

  const [portablePages, portableElements] = await Promise.all([
    hydratePagesFromAssets(pages),
    hydrateElementsFromAssets(rawElements),
  ]);

  let sourcePdf: { assetId: string; dataUrl: string } | undefined;
  if (notebook.sourcePdfAssetId) {
    const dataUrl = await loadAssetAsDataUrl(notebook.sourcePdfAssetId);
    if (dataUrl) {
      sourcePdf = {
        assetId: notebook.sourcePdfAssetId,
        dataUrl,
      };
    }
  }

  return {
    format: 'tintel_notebook',
    version: 1,
    exportedAt: new Date().toISOString(),
    appName: 'Tintel',
    metadata: {
      title: notebook.title,
      totalPages: portablePages.length,
      totalElements: portableElements.length,
    },
    data: {
      notebook,
      pages: portablePages,
      ...(portableElements.length > 0 ? { elements: portableElements } : {}),
      ...(sourcePdf ? { sourcePdf } : {}),
    },
  };
}

/**
 * Construye el Blob JSON de un cuaderno individual `.tintelbook` por fragmentos (`BlobPart[]`)
 * hidratando pagina por pagina para reducir picos de RAM en Android WebView.
 */
export async function buildSingleNotebookBlob(notebookId: string): Promise<{
  blob: Blob;
  title: string;
  stats: { pages: number; elements: number };
}> {
  await runBeforeDiskFlushCallbacks();

  const notebook = await db.notebooks.get(notebookId);
  if (!notebook) {
    throw new Error('No se encontró el cuaderno especificado para exportar.');
  }

  const [pages, rawElements] = await Promise.all([
    getNotebookPagesWithStrokes(notebookId),
    db.elements.filter((el) => el.notebookId === notebookId).toArray(),
  ]);

  const metadata = {
    title: notebook.title,
    totalPages: pages.length,
    totalElements: rawElements.length,
  };

  const parts: BlobPart[] = [
    `{"format":"tintel_notebook","version":1,"exportedAt":${JSON.stringify(new Date().toISOString())},"appName":"Tintel","metadata":${JSON.stringify(metadata)},"data":{"notebook":${JSON.stringify(notebook)},"pages":[`,
  ];

  for (let i = 0; i < pages.length; i++) {
    const [hydratedPg] = await hydratePagesFromAssets([pages[i]]);
    parts.push((i > 0 ? ',' : '') + JSON.stringify(hydratedPg));
  }

  parts.push(']');

  if (rawElements.length > 0) {
    parts.push(',"elements":[');
    for (let i = 0; i < rawElements.length; i++) {
      const [hydratedEl] = await hydrateElementsFromAssets([rawElements[i]]);
      parts.push((i > 0 ? ',' : '') + JSON.stringify(hydratedEl));
    }
    parts.push(']');
  }

  if (notebook.sourcePdfAssetId) {
    const dataUrl = await loadAssetAsDataUrl(notebook.sourcePdfAssetId);
    if (dataUrl) {
      parts.push(
        `,"sourcePdf":${JSON.stringify({ assetId: notebook.sourcePdfAssetId, dataUrl })}`
      );
    }
  }

  parts.push('}}');

  return {
    blob: new Blob(parts, { type: 'application/json' }),
    title: notebook.title,
    stats: {
      pages: pages.length,
      elements: rawElements.length,
    },
  };
}

/**
 * Exporta un unico cuaderno autocontenido (paginas, trazos, imagenes, elementos vinculados y PDF fuente)
 * como archivo descargable o compartible `.tintelbook`.
 */
export async function exportSingleNotebook(notebookId: string): Promise<{
  filename: string;
  stats: { pages: number; elements: number };
}> {
  const { blob, title, stats } = await buildSingleNotebookBlob(notebookId);
  const safeTitle =
    String(title || 'Cuaderno')
      .replace(/[/\\?%*:|"<>]/g, '_')
      .trim() || 'Cuaderno';
  const filename = `${safeTitle}.tintelbook`;

  await saveOrShareFile(blob, filename, 'application/json');

  return { filename, stats };
}

/**
 * Importa un archivo de cuaderno individual `.tintelbook` regenerando todos los IDs internos
 * para no sobrescribir ni colisionar con cuadernos existentes.
 */
export async function importSingleNotebook(
  file: File,
  targetFolderId?: string | null
): Promise<{ notebook: Notebook; pages: number; elements: number }> {
  const text = await file.text();
  const json = JSON.parse(text);

  if (json && json.format === 'tintel_backup') {
    throw new Error(
      'Este archivo es un respaldo completo (.tintel). Usa la opción "Importar" del menú de copia de seguridad en la barra lateral.'
    );
  }

  const isSupportedNotebook =
    json &&
    json.format === 'tintel_notebook' &&
    json.data?.notebook &&
    typeof json.data.notebook === 'object' &&
    Array.isArray(json.data?.pages);

  if (!isSupportedNotebook) {
    throw new Error('El archivo no tiene el formato de cuaderno de Tintel (.tintelbook).');
  }

  const now = Date.now();
  const rand = () => Math.random().toString(36).slice(2, 7);
  const newNbId = `nb_imp_${now}_${rand()}`;

  let nextSourcePdfAssetId: string | undefined;
  const rawSourcePdf = json.data?.sourcePdf as
    | { assetId?: unknown; dataUrl?: unknown }
    | undefined;
  if (rawSourcePdf && typeof rawSourcePdf.dataUrl === 'string' && rawSourcePdf.dataUrl.startsWith('data:')) {
    const savedId = await saveDataUrlToAssets(rawSourcePdf.dataUrl);
    if (savedId) {
      nextSourcePdfAssetId = savedId;
    }
  }

  const rawNb = json.data.notebook as Notebook;
  const rawPages = json.data.pages as NotebookPage[];
  const rawElements: ReusableElement[] = Array.isArray(json.data.elements)
    ? json.data.elements
    : [];

  const clonedPages: NotebookPage[] = rawPages
    .filter((pg) => pg && typeof pg === 'object')
    .map((pg, idx) => ({
      ...pg,
      id: `pg_imp_${now}_${idx}_${rand()}`,
      notebookId: newNbId,
      index: typeof pg.index === 'number' ? pg.index : idx,
      strokes: Array.isArray(pg.strokes) ? pg.strokes : [],
      images: Array.isArray(pg.images) ? pg.images : [],
      textBoxes: Array.isArray(pg.textBoxes) ? pg.textBoxes : [],
      deletedAt: undefined,
      syncVersion: undefined,
      lastSyncedAt: undefined,
      conflictOfPageId: undefined,
      updatedAt: now,
    }));

  const clonedElements: ReusableElement[] = rawElements
    .filter((el) => el && typeof el === 'object')
    .map((el, idx) => ({
      ...el,
      id: `el_imp_${now}_${idx}_${rand()}`,
      notebookId: newNbId,
      name: String(el.name || `Elemento ${idx + 1}`).slice(0, 120),
      strokes: Array.isArray(el.strokes) ? el.strokes : [],
      images: Array.isArray(el.images) ? el.images : [],
      textBoxes: Array.isArray(el.textBoxes) ? el.textBoxes : [],
      createdAt: Number(el.createdAt) || now,
      updatedAt: now,
    }));

  const slimPages = await externalizePagesInBatches(clonedPages);
  const slimElements = await externalizeElementsForDisk(clonedElements);

  const metaPages: NotebookPage[] = [];
  const strokeRecords: PageStrokesRecord[] = [];
  for (const pg of slimPages) {
    const { metaPage, strokesRecord } = splitPageForStorage(pg);
    metaPages.push(metaPage);
    if (strokesRecord.strokes.length > 0) {
      strokeRecords.push(strokesRecord);
    }
  }

  const newNb: Notebook = {
    ...rawNb,
    id: newNbId,
    folderId: targetFolderId ?? null,
    title: String(rawNb.title || 'Cuaderno importado').slice(0, 140),
    sourcePdfAssetId: nextSourcePdfAssetId ?? (rawSourcePdf ? undefined : rawNb.sourcePdfAssetId),
    pageCount: metaPages.length,
    deleted: false,
    deletedAt: undefined,
    syncVersion: undefined,
    lastSyncedAt: undefined,
    createdAt: Number(rawNb.createdAt) || now,
    updatedAt: now,
  };

  setSuppressSyncTracking(true);
  try {
    await db.transaction(
      'rw',
      [db.notebooks, db.pages, db.pageStrokes, db.elements],
      async () => {
        await db.notebooks.add(newNb);
        if (metaPages.length > 0) {
          await db.pages.bulkAdd(metaPages);
        }
        if (strokeRecords.length > 0) {
          await db.pageStrokes.bulkPut(strokeRecords);
        }
        if (slimElements.length > 0) {
          await db.elements.bulkAdd(slimElements);
        }
      }
    );
  } finally {
    setSuppressSyncTracking(false);
  }

  markNotebookDirty(newNb.id);
  if (typeof window !== 'undefined' && slimElements.length > 0) {
    window.dispatchEvent(new CustomEvent('tintel:elements-updated'));
  }

  await flushDatabaseToDisk();

  return {
    notebook: newNb,
    pages: metaPages.length,
    elements: slimElements.length,
  };
}
