import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applySettingsSnapshotToLocalStorage,
  clearRecentPageStrokesCache,
  collectLocalSettingsSnapshot,
  db,
  ensureSeedData,
  flushDatabaseToDisk,
  getPageWithStrokes,
  loadNotebookWindowedPages,
  putPageWithStrokes,
} from './database';
import { importTintelBackup } from '../utils/backupManager';
import { setStorageAdapterForTests, type DiskSavePayload, type StorageAdapter } from './storageAdapter';

async function waitForAsyncHook(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 25));
}

describe('TintelDatabase tombstones en transacciones Dexie (I1)', () => {
  beforeEach(async () => {
    setStorageAdapterForTests(null);
    clearRecentPageStrokesCache();
    localStorage.clear();
    await db.folders.clear();
    await db.notebooks.clear();
    await db.pages.clear();
    await db.pageStrokes.clear();
    await db.pageThumbnails.clear();
    await db.elements.clear();
    await db.assets.clear();
    await db.tombstones.clear();
    await db.syncState.clear();
    await waitForAsyncHook();
    await db.tombstones.clear();
  });

  it('registra tombstones al eliminar dentro de db.transaction explicita sin incluir db.tombstones', async () => {
    await db.notebooks.put({
      id: 'nb_tx',
      folderId: null,
      title: 'Cuaderno TX',
      coverColor: '#0284c7',
      coverPattern: 'minimal',
      defaultTemplate: 'ruled',
      defaultPaperColor: 'white',
      favorite: false,
      createdAt: 1000,
      updatedAt: 1000,
      pageCount: 1,
    });
    await db.pages.put({
      id: 'pg_tx',
      notebookId: 'nb_tx',
      index: 0,
      template: 'ruled',
      paperColor: 'white',
      strokes: [],
      updatedAt: 1000,
    });
    await waitForAsyncHook();

    // Replica exactamente la transaccion de App.tsx que excluye db.tombstones
    await db.transaction('rw', db.pages, db.notebooks, async () => {
      await db.pages.where('notebookId').equals('nb_tx').delete();
      await db.notebooks.delete('nb_tx');
    });
    await waitForAsyncHook();

    const nbTomb = await db.tombstones.get('nb_tx');
    const pgTomb = await db.tombstones.get('pg_tx');
    expect(nbTomb).toBeDefined();
    expect(nbTomb?.entityType).toBe('notebook');
    expect(pgTomb).toBeDefined();
    expect(pgTomb?.entityType).toBe('page');
    expect(pgTomb?.notebookId).toBe('nb_tx');
  });

  it('registra y limpia tombstones en operaciones individuales add/delete (tempTransaction)', async () => {
    await db.folders.add({
      id: 'fld_1',
      name: 'Fisica',
      color: '#38bdf8',
      createdAt: 1000,
    });
    await waitForAsyncHook();

    await db.folders.delete('fld_1');
    await waitForAsyncHook();
    expect(await db.tombstones.get('fld_1')).toBeDefined();

    // Recrear el mismo ID limpia el tombstone previo sin lanzar NotFoundError
    await db.folders.add({
      id: 'fld_1',
      name: 'Fisica II',
      color: '#38bdf8',
      createdAt: 2000,
    });
    await waitForAsyncHook();
    expect(await db.tombstones.get('fld_1')).toBeUndefined();
  });

  it('separa pageStrokes de metadatos pages y carga solo la ventana activa en loadNotebookWindowedPages', async () => {
    for (let i = 0; i < 6; i++) {
      await putPageWithStrokes({
        id: `pg_w_${i}`,
        notebookId: 'nb_win',
        index: i,
        template: 'grid',
        paperColor: 'white',
        strokes:
          i === 5
            ? []
            : [
                {
                  id: `st_${i}`,
                  tool: 'pen',
                  color: '#000000',
                  size: 2,
                  opacity: 1,
                  points: [
                    { x: 10, y: 10, pressure: 0.5 },
                    { x: 40, y: 40, pressure: 0.5 },
                  ],
                  bbox: { minX: 10, minY: 10, maxX: 40, maxY: 40 },
                  createdAt: 1000 + i,
                },
              ],
        updatedAt: 1000 + i,
      });
    }

    // Verificar que db.pages NO almacena los trazos pesados
    const rawMeta0 = await db.pages.get('pg_w_0');
    expect(rawMeta0?.strokes).toEqual([]);
    expect(rawMeta0?.strokeCount).toBe(1);

    const dehydratedIds = new Set<string>();
    const { pages: windowed, safeIndex } = await loadNotebookWindowedPages(
      'nb_win',
      0,
      1,
      (id) => dehydratedIds.add(id)
    );

    expect(safeIndex).toBe(0);
    expect(windowed).toHaveLength(6);
    // Ventana [0..1] hidratada
    expect(windowed[0].strokes).toHaveLength(1);
    expect(windowed[1].strokes).toHaveLength(1);
    // Fuera de ventana con trazos -> deshidratadas en RAM
    expect(windowed[2].strokes).toHaveLength(0);
    expect(dehydratedIds.has('pg_w_2')).toBe(true);
    expect(dehydratedIds.has('pg_w_4')).toBe(true);
    // Pagina 5 no tiene trazos (strokeCount = 0) -> no se marca como deshidratada innecesariamente
    expect(dehydratedIds.has('pg_w_5')).toBe(false);

    // getPageWithStrokes reconstruye trazos completos bajo demanda
    const fullPg3 = await getPageWithStrokes('pg_w_3');
    expect(fullPg3?.strokes[0].id).toBe('st_3');

    // Al eliminar el cuaderno o almacenar miniaturas en db.pageThumbnails, Dexie v5 responde sin error
    await db.pageThumbnails.put({
      pageId: 'pg_w_0',
      notebookId: 'nb_win',
      sig: 'sig_0',
      bytes: new Uint8Array([1, 2, 3]),
      updatedAt: 1000,
    });
    expect((await db.pageThumbnails.get('pg_w_0'))?.sig).toBe('sig_0');
  });

  it('ensureSeedData inicializa biblioteca vacia sin servidor local y flushDatabaseToDisk no invoca fetch', async () => {
    const fetchSpy = vi.fn();
    const origFetch = globalThis.fetch;
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    try {
      await ensureSeedData();
      const nbCount = await db.notebooks.count();
      expect(nbCount).toBe(0);
      expect(localStorage.getItem('tintel_seed_initialized_v2')).toBe('true');

      await flushDatabaseToDisk();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('importTintelBackup restaura respaldos .tintel y normaliza el tema activo', async () => {
    const backupPayload = {
      format: 'tintel_backup',
      version: 2,
      exportedAt: new Date().toISOString(),
      appName: 'Tintel',
      metadata: { totalNotebooks: 1, totalPages: 1, totalFolders: 1, totalElements: 1 },
      data: {
        folders: [{ id: 'fld_bkp', name: 'Respaldo', color: '#38bdf8', createdAt: 100 }],
        notebooks: [
          {
            id: 'nb_bkp',
            folderId: 'fld_bkp',
            title: 'Cuaderno Restaurado',
            coverColor: '#0284c7',
            coverPattern: 'minimal',
            defaultTemplate: 'blank',
            defaultPaperColor: 'white',
            favorite: false,
            createdAt: 100,
            updatedAt: 200,
            pageCount: 1,
          },
        ],
        pages: [
          {
            id: 'pg_bkp_1',
            notebookId: 'nb_bkp',
            index: 0,
            template: 'blank',
            paperColor: 'white',
            strokes: [
              {
                id: 'st_bkp_1',
                tool: 'pen',
                color: '#111111',
                size: 3,
                opacity: 1,
                points: [
                  { x: 5, y: 5, pressure: 0.5 },
                  { x: 15, y: 15, pressure: 0.5 },
                ],
                bbox: { minX: 5, minY: 5, maxX: 15, maxY: 15 },
                createdAt: 200,
              },
            ],
            updatedAt: 200,
          },
        ],
        elements: [
          {
            id: 'el_bkp_1',
            name: 'Sticker Integral',
            width: 90,
            height: 45,
            strokes: [],
            images: [],
            textBoxes: [],
            createdAt: 150,
            updatedAt: 180,
          },
        ],
        settings: {
          appTheme: 'cobalt-blue',
        },
      },
    };

    const fakeFile = new File([JSON.stringify(backupPayload)], 'test.tintel', {
      type: 'application/json',
    });

    const stats = await importTintelBackup(fakeFile);
    expect(stats).toEqual({ notebooks: 1, pages: 1, folders: 1, elements: 1 });

    const el = await db.elements.get('el_bkp_1');
    expect(el?.name).toBe('Sticker Integral');

    const meta = await db.pages.get('pg_bkp_1');
    expect(meta?.strokes).toEqual([]);
    const fullPg = await getPageWithStrokes('pg_bkp_1');
    expect(fullPg?.strokes[0].id).toBe('st_bkp_1');
    expect(localStorage.getItem('tintel_app_theme')).toBe('cobalt-blue');
  });

  it('collectLocalSettingsSnapshot y applySettingsSnapshotToLocalStorage preservan geometryToolState y customPaperColor', () => {
    const geoJson = JSON.stringify({ mode: 'circle-center', guideMode: true });
    localStorage.setItem('tintel_geometry_tool_v1', geoJson);
    localStorage.setItem('tintel_custom_paper_color_v1', '#eef6ff');

    const snap = collectLocalSettingsSnapshot();
    expect(snap.geometryToolState).toBe(geoJson);
    expect(snap.customPaperColor).toBe('#eef6ff');

    localStorage.clear();
    applySettingsSnapshotToLocalStorage(snap);
    expect(localStorage.getItem('tintel_geometry_tool_v1')).toBe(geoJson);
    expect(localStorage.getItem('tintel_custom_paper_color_v1')).toBe('#eef6ff');
  });

  it('importTintelBackup restaura sourcePdfs, sanitiza el.notebookId, purga tombstones y pageThumbnails obsoletos y registra settingsUpdatedAt', async () => {
    await db.pageThumbnails.put({
      pageId: 'pg_bkp_old',
      notebookId: 'nb_pdf_bkp',
      sig: 'old_sig',
      bytes: new Uint8Array([9, 8, 7]),
      updatedAt: 500,
    });
    await db.tombstones.put({
      id: 'pg_bkp_pdf_1',
      entityType: 'page',
      notebookId: 'nb_pdf_bkp',
      deletedAt: 500,
    });

    const samplePdfDataUrl = `data:application/pdf;base64,${btoa('%PDF-1.4 sample')}`;
    const backupPayload = {
      format: 'tintel_backup',
      version: 2,
      exportedAt: new Date().toISOString(),
      appName: 'Tintel',
      metadata: { totalNotebooks: 1, totalPages: 1, totalFolders: 0, totalElements: 1 },
      data: {
        folders: [],
        notebooks: [
          {
            id: 'nb_pdf_bkp',
            folderId: null,
            title: 'Libro PDF',
            coverColor: '#0284c7',
            coverPattern: 'minimal',
            defaultTemplate: 'blank',
            defaultPaperColor: 'white',
            favorite: false,
            sourcePdfAssetId: 'legacy_pdf_ref',
            createdAt: 100,
            updatedAt: 200,
            pageCount: 1,
          },
        ],
        pages: [
          {
            id: 'pg_bkp_pdf_1',
            notebookId: 'nb_pdf_bkp',
            index: 0,
            template: 'blank',
            paperColor: 'white',
            strokes: [],
            updatedAt: 200,
          },
        ],
        elements: [
          {
            id: 'el_pdf_1',
            notebookId: 'nb pdf/dirty',
            name: 'Elemento PDF',
            width: 80,
            height: 40,
            strokes: [],
            images: [],
            textBoxes: [],
            createdAt: 150,
            updatedAt: 180,
          },
        ],
        sourcePdfs: {
          legacy_pdf_ref: samplePdfDataUrl,
        },
        settings: {
          geometryToolState: JSON.stringify({ mode: 'triangle' }),
          customPaperColor: '#fefce8',
        },
      },
    };

    const fakeFile = new File([JSON.stringify(backupPayload)], 'backup.tintel', {
      type: 'application/json',
    });

    const stats = await importTintelBackup(fakeFile);
    await waitForAsyncHook();

    expect(stats).toEqual({ notebooks: 1, pages: 1, folders: 0, elements: 1 });
    const restoredNb = await db.notebooks.get('nb_pdf_bkp');
    expect(restoredNb?.sourcePdfAssetId).toBeTruthy();
    expect(restoredNb?.sourcePdfAssetId).not.toBe('legacy_pdf_ref');
    const restoredPdfAsset = await db.assets.get(restoredNb!.sourcePdfAssetId!);
    expect(restoredPdfAsset?.mimeType).toBe('application/pdf');

    const restoredEl = await db.elements.get('el_pdf_1');
    expect(restoredEl?.notebookId).toBe('nb_pdf_dirty');

    expect(await db.pageThumbnails.get('pg_bkp_old')).toBeUndefined();
    expect(await db.tombstones.get('pg_bkp_pdf_1')).toBeUndefined();
    expect(localStorage.getItem('tintel_custom_paper_color_v1')).toBe('#fefce8');
    expect(Number(localStorage.getItem('tintel_settings_updated_at') || '0')).toBeGreaterThan(0);
  });

  it('flushDatabaseToDisk evita bulkGet redundante en db.pageStrokes para paginas recien guardadas y cae a IDB tras actualizacion externa', async () => {
    const savedPayloads: DiskSavePayload[] = [];
    const mockAdapter: StorageAdapter = {
      kind: 'electron-ipc',
      supportsDiskMirror: true,
      loadLibrary: async () => ({ ok: true, status: 404 }),
      saveLibrary: async (payload) => {
        savedPayloads.push(payload);
        return { ok: true };
      },
      putAsset: async () => true,
      getAsset: async () => null,
      gcAssets: async () => {},
    };
    setStorageAdapterForTests(mockAdapter);

    // Drenar cualquier fullSyncRequired inicial
    await flushDatabaseToDisk();
    savedPayloads.length = 0;

    await db.notebooks.put({
      id: 'nb_cache',
      folderId: null,
      title: 'Cuaderno Cache',
      coverColor: '#0284c7',
      coverPattern: 'minimal',
      defaultTemplate: 'grid',
      defaultPaperColor: 'white',
      favorite: false,
      createdAt: 1000,
      updatedAt: 1000,
      pageCount: 1,
    });
    await flushDatabaseToDisk();
    savedPayloads.length = 0;

    const bulkGetSpy = vi.spyOn(db.pageStrokes, 'bulkGet');
    try {
      await putPageWithStrokes({
        id: 'pg_cache_1',
        notebookId: 'nb_cache',
        index: 0,
        template: 'grid',
        paperColor: 'white',
        strokes: [
          {
            id: 'st_cache_1',
            tool: 'pen',
            color: '#111111',
            size: 2,
            opacity: 1,
            points: [
              { x: 10, y: 10, pressure: 0.5 },
              { x: 30, y: 30, pressure: 0.5 },
            ],
            bbox: { minX: 10, minY: 10, maxX: 30, maxY: 30 },
            createdAt: 2000,
          },
        ],
        updatedAt: 2000,
      });

      await flushDatabaseToDisk();
      expect(bulkGetSpy).not.toHaveBeenCalled();
      expect(savedPayloads).toHaveLength(1);
      expect(savedPayloads[0].pagePatchMode).toBe(true);
      expect(savedPayloads[0].pages).toHaveLength(1);
      expect(savedPayloads[0].pages[0].strokes).toHaveLength(1);
      expect(savedPayloads[0].pages[0].strokes[0].id).toBe('st_cache_1');

      // Actualizacion externa solo de metadatos en db.pages invalida el cache y lee trazos desde db.pageStrokes
      savedPayloads.length = 0;
      await db.pages.update('pg_cache_1', { template: 'ruled', updatedAt: 3000 });
      await flushDatabaseToDisk();
      expect(bulkGetSpy).toHaveBeenCalledTimes(1);
      expect(savedPayloads).toHaveLength(1);
      expect(savedPayloads[0].pages[0].template).toBe('ruled');
      expect(savedPayloads[0].pages[0].strokes).toHaveLength(1);
      expect(savedPayloads[0].pages[0].strokes[0].id).toBe('st_cache_1');

      // Eliminar y recrear una pagina con el mismo ID invalida cualquier entrada previa en cache (creating/deleting hooks)
      savedPayloads.length = 0;
      await db.pages.delete('pg_cache_1');
      await db.pageStrokes.delete('pg_cache_1');
      await db.pages.put({
        id: 'pg_cache_1',
        notebookId: 'nb_cache',
        index: 0,
        template: 'blank',
        paperColor: 'white',
        strokes: [],
        strokeCount: 1,
        updatedAt: 4000,
      });
      await db.pageStrokes.put({
        pageId: 'pg_cache_1',
        notebookId: 'nb_cache',
        strokes: [
          {
            id: 'st_recreated_1',
            tool: 'pen',
            color: '#ff0000',
            size: 3,
            opacity: 1,
            points: [
              { x: 5, y: 5, pressure: 0.5 },
              { x: 15, y: 15, pressure: 0.5 },
            ],
            bbox: { minX: 5, minY: 5, maxX: 15, maxY: 15 },
            createdAt: 4000,
          },
        ],
        updatedAt: 4000,
      });
      await flushDatabaseToDisk();
      expect(bulkGetSpy).toHaveBeenCalledTimes(2);
      expect(savedPayloads).toHaveLength(1);
      expect(savedPayloads[0].pages[0].strokes[0].id).toBe('st_recreated_1');
    } finally {
      bulkGetSpy.mockRestore();
      setStorageAdapterForTests(null);
    }
  });
});
