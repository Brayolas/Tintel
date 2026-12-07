import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Notebook, NotebookPage, ReusableElement, SyncTombstone } from '../types/tintel';
import { db, getPageWithStrokes, recordSettingsMutation, setSuppressSyncTracking } from '../db/database';
import { GoogleDriveClient, type DriveClientInterface, type DriveFileMeta } from './driveClient';
import {
  mergeNotebookPages,
  notebookMetadataFingerprint,
  pageContentFingerprint,
  runGoogleDriveSync,
  type RemoteManifest,
  type RemoteNotebookFile,
} from './driveSyncEngine';

function makePage(id: string, index: number, updatedAt: number, strokeId?: string): NotebookPage {
  return {
    id,
    notebookId: 'nb_1',
    index,
    template: 'ruled',
    paperColor: 'white',
    updatedAt,
    strokes: strokeId
      ? [
          {
            id: strokeId,
            tool: 'pen',
            color: '#000000',
            size: 2,
            opacity: 1,
            points: [
              { x: 10, y: 10, pressure: 0.5 },
              { x: 20, y: 20, pressure: 0.5 },
            ],
            bbox: { minX: 10, minY: 10, maxX: 20, maxY: 20 },
            createdAt: updatedAt,
          },
        ]
      : [],
  };
}

class InMemoryDriveMock implements DriveClientInterface {
  public files = new Map<string, { meta: DriveFileMeta; json?: unknown; bytes?: Uint8Array }>();
  public failDownloadForIds = new Set<string>();
  private nextId = 1;

  async listFiles(): Promise<DriveFileMeta[]> {
    return Array.from(this.files.values()).map((f) => f.meta);
  }

  async findFileByName(name: string): Promise<DriveFileMeta | null> {
    for (const entry of this.files.values()) {
      if (entry.meta.name === name) return entry.meta;
    }
    return null;
  }

  async downloadJson<T>(fileId: string): Promise<T> {
    if (this.failDownloadForIds.has(fileId)) {
      throw new Error(`Simulated 503 network error for ${fileId}`);
    }
    const entry = this.files.get(fileId);
    if (!entry) throw new Error(`404 ${fileId}`);
    return JSON.parse(JSON.stringify(entry.json)) as T;
  }

  async downloadBytes(fileId: string): Promise<Uint8Array> {
    const entry = this.files.get(fileId);
    if (!entry || !entry.bytes) throw new Error(`404 bytes ${fileId}`);
    return entry.bytes;
  }

  async uploadJson(name: string, data: unknown, existingFileId?: string): Promise<DriveFileMeta> {
    const id = existingFileId && this.files.has(existingFileId) ? existingFileId : `file_${this.nextId++}`;
    const rawStr = JSON.stringify(data);
    const meta: DriveFileMeta = {
      id,
      name,
      mimeType: 'application/json',
      size: String(rawStr.length),
      modifiedTime: new Date().toISOString(),
    };
    this.files.set(id, { meta, json: JSON.parse(rawStr) });
    return meta;
  }

  async uploadBinary(
    name: string,
    bytes: Uint8Array,
    mimeType: string,
    existingFileId?: string
  ): Promise<DriveFileMeta> {
    const id = existingFileId && this.files.has(existingFileId) ? existingFileId : `file_${this.nextId++}`;
    const meta: DriveFileMeta = {
      id,
      name,
      mimeType,
      size: String(bytes.byteLength),
      modifiedTime: new Date().toISOString(),
    };
    this.files.set(id, { meta, bytes: new Uint8Array(bytes) });
    return meta;
  }

  async deleteFile(fileId: string): Promise<void> {
    this.files.delete(fileId);
  }

  async getAppDataUsage() {
    return {
      totalBytes: 1024,
      manifestBytes: 256,
      notebooksBytes: 768,
      assetsBytes: 0,
      fileCount: this.files.size,
      assetCount: 0,
    };
  }
}

describe('driveSyncEngine.mergeNotebookPages', () => {
  it('combina paginas exclusivas de local y remoto manteniendo orden secuencial', () => {
    const local = [makePage('p1', 0, 1000, 's1')];
    const remote = [makePage('p2', 1, 1500, 's2')];

    const res = mergeNotebookPages(local, remote, 500, new Map(), new Map());
    expect(res.conflictsCreated).toBe(0);
    expect(res.localChanged).toBe(true);
    expect(res.remoteChanged).toBe(true);
    expect(res.mergedPages.map((p) => p.id)).toEqual(['p1', 'p2']);
    expect(res.mergedPages.map((p) => p.index)).toEqual([0, 1]);
  });

  it('toma la version remota sin conflicto si solo remoto cambio despues de lastSyncedAt', () => {
    const local = [makePage('p1', 0, 1000, 's1')];
    const remote = [makePage('p1', 0, 2000, 's2')];

    const res = mergeNotebookPages(local, remote, 1500, new Map(), new Map());
    expect(res.conflictsCreated).toBe(0);
    expect(res.localChanged).toBe(true);
    expect(res.remoteChanged).toBe(false);
    expect(res.mergedPages).toHaveLength(1);
    expect(res.mergedPages[0].strokes[0].id).toBe('s2');
  });

  it('crea una copia de conflicto cuando ambos dispositivos editaron la misma pagina offline', () => {
    const local = [makePage('p1', 0, 2500, 's_local')];
    const remote = [makePage('p1', 0, 2200, 's_remote')];

    const res = mergeNotebookPages(local, remote, 1500, new Map(), new Map());
    expect(res.conflictsCreated).toBe(1);
    expect(res.localChanged).toBe(true);
    expect(res.remoteChanged).toBe(true);
    expect(res.mergedPages).toHaveLength(2);
    expect(res.mergedPages[0].id).toBe('p1');
    expect(res.mergedPages[0].strokes[0].id).toBe('s_local');
    expect(res.mergedPages[1].conflictOfPageId).toBe('p1');
    expect(res.mergedPages[1].title).toContain('(Conflicto)');
    expect(res.mergedPages[1].strokes[0].id).toBe('s_remote');
    expect(res.mergedPages.map((p) => p.index)).toEqual([0, 1]);
  });

  it('preserva edicion offline con inversion de reloj usando basePageFingerprints (I3)', () => {
    const basePage = makePage('p1', 0, 100, 's_base');
    const baseFpMap = new Map<string, string>([['p1', pageContentFingerprint(basePage)]]);

    // Dispositivo A edito offline en T=500; Dispositivo B sincronizo en T=3000 y luego edito en T=9000
    const remoteOfflineA = makePage('p1', 0, 500, 's_offline_A');
    const localB = makePage('p1', 0, 9000, 's_later_B');

    const res = mergeNotebookPages(localB ? [localB] : [], [remoteOfflineA], 3000, new Map(), new Map(), baseFpMap);
    expect(res.conflictsCreated).toBe(1);
    expect(res.mergedPages).toHaveLength(2);
    expect(res.mergedPages[0].strokes[0].id).toBe('s_later_B');
    expect(res.mergedPages[1].strokes[0].id).toBe('s_offline_A');
    expect(res.mergedPages[1].conflictOfPageId).toBe('p1');
  });

  it('respeta tombstones remotos y locales mas recientes que la edicion de pagina', () => {
    const local = [makePage('p1', 0, 1000, 's1')];
    const remote = [makePage('p2', 1, 1200, 's2')];
    const localTombstones = new Map<string, SyncTombstone>([
      ['p2', { id: 'p2', entityType: 'page', notebookId: 'nb_1', deletedAt: 2000 }],
    ]);
    const remoteTombstones = new Map<string, SyncTombstone>([
      ['p1', { id: 'p1', entityType: 'page', notebookId: 'nb_1', deletedAt: 2000 }],
    ]);

    const res = mergeNotebookPages(local, remote, 1500, localTombstones, remoteTombstones);
    expect(res.mergedPages).toHaveLength(0);
    expect(res.localChanged).toBe(true);
    expect(res.remoteChanged).toBe(true);
  });

  it('no crea conflicto si el contenido es identico aunque cambie updatedAt', () => {
    const local = [makePage('p1', 0, 2500, 's_same')];
    const remote = [makePage('p1', 0, 2200, 's_same')];

    const res = mergeNotebookPages(local, remote, 1500, new Map(), new Map());
    expect(res.conflictsCreated).toBe(0);
    expect(res.mergedPages).toHaveLength(1);
  });
});

describe('runGoogleDriveSync blindaje P0 (I2 e I3)', () => {
  const baseNb: Notebook = {
    id: 'nb_1',
    folderId: null,
    title: 'Calculo',
    coverColor: '#0284c7',
    coverPattern: 'minimal',
    defaultTemplate: 'ruled',
    defaultPaperColor: 'white',
    favorite: false,
    createdAt: 100,
    updatedAt: 100,
    pageCount: 1,
  };

  beforeEach(async () => {
    setSuppressSyncTracking(true);
    await db.folders.clear();
    await db.notebooks.clear();
    await db.pages.clear();
    await db.pageStrokes.clear();
    await db.elements.clear();
    await db.assets.clear();
    await db.tombstones.clear();
    await db.syncState.clear();
    localStorage.clear();
    setSuppressSyncTracking(false);
  });

  it('I2: no sobrescribe el cuaderno remoto si downloadJson falla por error de red', async () => {
    const drive = new InMemoryDriveMock();
    const remotePage1 = makePage('p1', 0, 100, 's1');
    const remotePage2 = makePage('p2', 1, 5000, 's_remote_important');

    const nbFileMeta = await drive.uploadJson('nb_nb_1.json', {
      format: 'tintel_cloud_notebook_v1',
      updatedAt: 5000,
      notebook: { ...baseNb, updatedAt: 5000, pageCount: 2 },
      pages: [remotePage1, remotePage2],
    } satisfies RemoteNotebookFile);

    await drive.uploadJson('manifest.json', {
      version: 1,
      updatedAt: 5000,
      folders: [],
      notebooks: [{ ...baseNb, updatedAt: 5000, pageCount: 2 }],
      tombstones: [],
      notebookFiles: { nb_1: { fileId: nbFileMeta.id, updatedAt: 5000, revision: 2 } },
      assetFiles: {},
    } satisfies RemoteManifest);

    // Local tiene solo p1 desactualizada
    setSuppressSyncTracking(true);
    await db.notebooks.put(baseNb);
    await db.pages.put(remotePage1);
    setSuppressSyncTracking(false);

    // Simular fallo 503 al intentar descargar nb_nb_1.json
    drive.failDownloadForIds.add(nbFileMeta.id);

    const firstAttempt = await runGoogleDriveSync(drive);
    expect(firstAttempt.skippedNotebooks).toBe(1);

    // Verificar que el archivo remoto en Drive sigue intacto con sus 2 paginas
    drive.failDownloadForIds.clear();
    const preservedRemote = await drive.downloadJson<RemoteNotebookFile>(nbFileMeta.id);
    expect(preservedRemote.pages).toHaveLength(2);

    // Al recuperarse la red, el siguiente ciclo descarga p2 correctamente
    const secondAttempt = await runGoogleDriveSync(drive);
    expect(secondAttempt.skippedNotebooks).toBe(0);
    const localPagesAfter = await db.pages.where('notebookId').equals('nb_1').toArray();
    expect(localPagesAfter).toHaveLength(2);
  });

  it('I3: descarga edicion offline previa cuando revision remota avanza aunque remote.updatedAt < lastSyncedAt', async () => {
    const drive = new InMemoryDriveMock();
    const initialPage = makePage('p1', 0, 100, 's_v1');

    setSuppressSyncTracking(true);
    await db.notebooks.put(baseNb);
    await db.pages.put(initialPage);
    setSuppressSyncTracking(false);

    // 1. Dispositivo B sincroniza inicialmente (revision = 1)
    await runGoogleDriveSync(drive);

    // Avanzar lastSyncedAt de B simulando que sincronizo en T=50000
    await db.syncState.put({
      key: 'google_drive_last_synced_at',
      value: '50000',
      updatedAt: 50000,
    });

    // 2. Dispositivo A habia editado offline en T=200 (mucho menor que 50000) y sube revision = 2
    const manifestMeta = await drive.findFileByName('manifest.json');
    const currentManifest = await drive.downloadJson<RemoteManifest>(manifestMeta!.id);
    const nbEntry = currentManifest.notebookFiles['nb_1'];

    const offlinePageA = makePage('p1', 0, 200, 's_offline_from_A');
    await drive.uploadJson(
      'nb_nb_1.json',
      {
        format: 'tintel_cloud_notebook_v1',
        updatedAt: 200,
        notebook: { ...baseNb, updatedAt: 200, pageCount: 1 },
        pages: [offlinePageA],
      } satisfies RemoteNotebookFile,
      nbEntry.fileId
    );
    await drive.uploadJson(
      'manifest.json',
      {
        ...currentManifest,
        updatedAt: 60000,
        notebooks: [{ ...baseNb, updatedAt: 200, pageCount: 1 }],
        notebookFiles: {
          nb_1: { fileId: nbEntry.fileId, updatedAt: 200, revision: 2, uploadedAt: 60000 },
        },
      } satisfies RemoteManifest,
      manifestMeta!.id
    );

    // 3. Dispositivo B vuelve a sincronizar: detecta revision 2 !== 1 y recibe s_offline_from_A en db.pageStrokes manteniendo db.pages ligero
    await runGoogleDriveSync(drive);
    const metaOnly = await db.pages.get('p1');
    expect(metaOnly?.strokes).toEqual([]);
    expect(metaOnly?.strokeCount).toBe(1);
    const syncedPage = await getPageWithStrokes('p1');
    expect(syncedPage?.strokes[0].id).toBe('s_offline_from_A');
  });

  it('Fase A: sincroniza db.elements y settings, evita listFiles en auto-sync y limita concurrencia de assets a 4', async () => {
    const drive = new InMemoryDriveMock();
    const listFilesSpy = vi.spyOn(drive, 'listFiles');
    let inFlightUploads = 0;
    let maxObservedConcurrency = 0;

    const origUploadBin = drive.uploadBinary.bind(drive);
    drive.uploadBinary = async (name, bytes, mimeType, existingId) => {
      if (name.startsWith('asset_')) {
        inFlightUploads++;
        if (inFlightUploads > maxObservedConcurrency) {
          maxObservedConcurrency = inFlightUploads;
        }
        await new Promise((r) => setTimeout(r, 8));
        inFlightUploads--;
      }
      return origUploadBin(name, bytes, mimeType, existingId);
    };

    // Cargar 9 assets distintos referenciados por paginas y un elemento reutilizable
    setSuppressSyncTracking(true);
    for (let i = 0; i < 9; i++) {
      await db.assets.put({
        id: `asset_test_${i}`,
        bytes: new Uint8Array([i + 1, i + 2, i + 3]),
        mimeType: 'image/webp',
        updatedAt: 1000,
      });
    }

    const elem: ReusableElement = {
      id: 'el_1',
      name: 'Formula Euler',
      width: 120,
      height: 60,
      strokes: [],
      images: [
        {
          id: 'img_el_0',
          dataUrl: '',
          assetId: 'asset_test_0',
          x: 0,
          y: 0,
          width: 80,
          height: 40,
          createdAt: 1000,
        },
      ],
      textBoxes: [],
      createdAt: 1000,
      updatedAt: 1200,
    };
    await db.elements.put(elem);

    const pageWithAssets: NotebookPage = {
      ...makePage('p_assets', 0, 1500, 's_1'),
      images: Array.from({ length: 8 }, (_, idx) => ({
        id: `img_${idx + 1}`,
        dataUrl: '',
        assetId: `asset_test_${idx + 1}`,
        x: idx * 10,
        y: 10,
        width: 50,
        height: 50,
        createdAt: 1500,
      })),
    };
    await db.notebooks.put(baseNb);
    await db.pages.put(pageWithAssets);
    setSuppressSyncTracking(false);

    localStorage.setItem('tintel_app_theme', 'sepia');
    recordSettingsMutation(5000);

    // Sincronizar inicialmente (manifest no existe -> findFileByName llama listFiles 1 vez)
    await runGoogleDriveSync(drive);
    expect(maxObservedConcurrency).toBeLessThanOrEqual(4);
    expect(maxObservedConcurrency).toBeGreaterThanOrEqual(2);

    listFilesSpy.mockClear();

    // En el siguiente ciclo de auto-sync (manifestFileId ya conocido), listFiles NO debe invocarse nunca
    await runGoogleDriveSync(drive);
    expect(listFilesSpy).not.toHaveBeenCalled();

    const manifestMeta = await drive.findFileByName('manifest.json');
    const savedManifest = await drive.downloadJson<RemoteManifest>(manifestMeta!.id);
    expect(savedManifest.elements).toHaveLength(1);
    expect(savedManifest.elements?.[0].name).toBe('Formula Euler');
    expect(savedManifest.settings?.appTheme).toBe('sepia');
    expect(Object.keys(savedManifest.assetFiles)).toHaveLength(9);
  });
});

describe('Fase A: fingerprints completos y reintentos OAuth/backoff en GoogleDriveClient', () => {
  it('distingue cambios en shapeKind, lineStyle, height de texto y pdfOutline', () => {
    const pBase = makePage('p1', 0, 1000, 'st_1');
    pBase.strokes[0].tool = 'shape';
    pBase.strokes[0].shapeKind = 'rectangle';
    pBase.strokes[0].lineStyle = 'solid';
    pBase.textBoxes = [
      {
        id: 'tb_1',
        x: 10,
        y: 10,
        width: 150,
        height: 60,
        text: 'Hola',
        fontSize: 20,
        fontFamily: 'Inter',
        color: '#000000',
        createdAt: 1000,
      },
    ];

    const pDiamond: NotebookPage = {
      ...pBase,
      strokes: [{ ...pBase.strokes[0], shapeKind: 'diamond' }],
    };
    const pDashed: NotebookPage = {
      ...pBase,
      strokes: [{ ...pBase.strokes[0], lineStyle: 'dashed' }],
    };
    const pTallerText: NotebookPage = {
      ...pBase,
      textBoxes: [{ ...pBase.textBoxes[0], height: 140 }],
    };

    expect(pageContentFingerprint(pBase)).not.toBe(pageContentFingerprint(pDiamond));
    expect(pageContentFingerprint(pBase)).not.toBe(pageContentFingerprint(pDashed));
    expect(pageContentFingerprint(pBase)).not.toBe(pageContentFingerprint(pTallerText));

    const nbA: Notebook = {
      id: 'nb_1',
      folderId: null,
      title: 'Libro',
      coverColor: '#000',
      coverPattern: 'minimal',
      defaultTemplate: 'blank',
      defaultPaperColor: 'white',
      favorite: false,
      createdAt: 1,
      updatedAt: 1,
      pageCount: 1,
      pdfOutline: [{ title: 'Cap 1', pageNumber: 1, level: 0 }],
    };
    const nbB: Notebook = {
      ...nbA,
      pdfOutline: [{ title: 'Cap 1 Editado', pageNumber: 2, level: 0 }],
    };
    expect(notebookMetadataFingerprint(nbA)).not.toBe(notebookMetadataFingerprint(nbB));
  });

  it('GoogleDriveClient refresca token ante 401 y aplica backoff ante 429/503', async () => {
    const tokenCalls: boolean[] = [];
    const client = new GoogleDriveClient(
      async (forceRefresh = false) => {
        tokenCalls.push(forceRefresh);
        return forceRefresh ? 'fresh_token' : 'stale_token';
      },
      { baseBackoffMs: 5, maxRetries: 2 }
    );

    const origFetch = globalThis.fetch;
    let callIdx = 0;
    const seenAuthHeaders: string[] = [];

    globalThis.fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      callIdx++;
      const h = new Headers(init?.headers);
      seenAuthHeaders.push(h.get('Authorization') || '');
      if (callIdx === 1) {
        return new Response('Unauthorized', { status: 401 });
      }
      if (callIdx === 2) {
        return new Response('Service Unavailable', { status: 503 });
      }
      if (callIdx === 3) {
        return new Response('Too Many Requests', { status: 429 });
      }
      return new Response(JSON.stringify({ ok: true, value: 42 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      const data = await client.downloadJson<{ ok: boolean; value: number }>('file_xyz');
      expect(data).toEqual({ ok: true, value: 42 });
      expect(tokenCalls[0]).toBe(false);
      expect(tokenCalls[1]).toBe(true);
      expect(seenAuthHeaders[0]).toBe('Bearer stale_token');
      expect(seenAuthHeaders[1]).toBe('Bearer fresh_token');
      expect(callIdx).toBe(4);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('pageContentFingerprint detecta cambios en isConstructionGuide y highlighterTip, y sync purga miniaturas y paginas si remoto queda vacio', async () => {
    const pBase: NotebookPage = {
      id: 'p_fp',
      notebookId: 'nb_1',
      index: 0,
      template: 'blank',
      paperColor: 'white',
      updatedAt: 1000,
      strokes: [
        {
          id: 'st_fp',
          tool: 'highlighter',
          highlighterTip: 'round',
          isConstructionGuide: false,
          color: '#fde047',
          size: 16,
          opacity: 0.34,
          points: [
            { x: 10, y: 10, pressure: 0.5 },
            { x: 50, y: 10, pressure: 0.5 },
          ],
          bbox: { minX: 10, minY: 10, maxX: 50, maxY: 20 },
          createdAt: 1000,
        },
      ],
    };
    const pGuide: NotebookPage = {
      ...pBase,
      strokes: [{ ...pBase.strokes[0], isConstructionGuide: true }],
    };
    const pChisel: NotebookPage = {
      ...pBase,
      strokes: [{ ...pBase.strokes[0], highlighterTip: 'chisel' }],
    };
    expect(pageContentFingerprint(pBase)).not.toBe(pageContentFingerprint(pGuide));
    expect(pageContentFingerprint(pBase)).not.toBe(pageContentFingerprint(pChisel));

    const nbBase: Notebook = {
      id: 'nb_1',
      folderId: null,
      title: 'Calculo',
      coverColor: '#0284c7',
      coverPattern: 'minimal',
      defaultTemplate: 'ruled',
      defaultPaperColor: 'white',
      favorite: false,
      createdAt: 100,
      updatedAt: 100,
      pageCount: 1,
    };

    const drive = new InMemoryDriveMock();
    setSuppressSyncTracking(true);
    await db.folders.clear();
    await db.notebooks.clear();
    await db.pages.clear();
    await db.pageStrokes.clear();
    await db.pageThumbnails.clear();
    await db.elements.clear();
    await db.assets.clear();
    await db.tombstones.clear();
    await db.syncState.clear();
    localStorage.clear();
    await db.notebooks.put(nbBase);
    await db.pages.put(pBase);
    await db.pageThumbnails.put({
      pageId: 'p_fp',
      notebookId: 'nb_1',
      sig: 'sig_old',
      bytes: new Uint8Array([1, 2]),
      updatedAt: 1000,
    });
    setSuppressSyncTracking(false);

    await runGoogleDriveSync(drive);
    const manifestMeta = await drive.findFileByName('manifest.json');
    const manifest = await drive.downloadJson<RemoteManifest>(manifestMeta!.id);
    const nbEntry = manifest.notebookFiles['nb_1'];

    // Simular dispositivo remoto dejando nb_1 con 0 paginas en revision 2 y tombstone de p_fp
    await drive.uploadJson(
      'nb_nb_1.json',
      {
        format: 'tintel_cloud_notebook_v1',
        updatedAt: 9000,
        notebook: { ...nbBase, updatedAt: 9000, pageCount: 0 },
        pages: [],
      } satisfies RemoteNotebookFile,
      nbEntry.fileId
    );
    await drive.uploadJson(
      'manifest.json',
      {
        ...manifest,
        updatedAt: 9000,
        notebooks: [{ ...nbBase, updatedAt: 9000, pageCount: 0 }],
        tombstones: [
          {
            id: 'p_fp',
            entityType: 'page',
            notebookId: 'nb_1',
            deletedAt: 9000,
          },
        ],
        notebookFiles: {
          nb_1: { fileId: nbEntry.fileId, updatedAt: 9000, revision: 2, uploadedAt: 9000 },
        },
      } satisfies RemoteManifest,
      manifestMeta!.id
    );

    await runGoogleDriveSync(drive);
    expect(await db.pages.where('notebookId').equals('nb_1').count()).toBe(0);
    expect(await db.pageThumbnails.where('notebookId').equals('nb_1').count()).toBe(0);
  });
});
