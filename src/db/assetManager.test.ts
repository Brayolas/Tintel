import { beforeEach, describe, expect, it } from 'vitest';
import type { Notebook, NotebookPage, ReusableElement } from '../types/tintel';
import { db } from './database';
import {
  bytesToDataUrl,
  collectReferencedAssetIds,
  computeBytesHash,
  dataUrlToBytes,
  externalizeElementsForDisk,
  externalizePagesForDisk,
  resetAssetManagerCachesForTests,
  saveBinaryToAssets,
} from './assetManager';
import {
  setStorageAdapterForTests,
  type StorageAdapter,
} from './storageAdapter';

describe('assetManager', () => {
  beforeEach(async () => {
    setStorageAdapterForTests(null);
    resetAssetManagerCachesForTests();
    await db.assets.clear();
  });
  it('convierte ida y vuelta dataUrl <-> Uint8Array sin corrupción de bytes', () => {
    const sample = new Uint8Array([0, 1, 2, 127, 128, 254, 255, 42, 99]);
    const url = bytesToDataUrl(sample, 'image/png');
    expect(url.startsWith('data:image/png;base64,')).toBe(true);

    const parsed = dataUrlToBytes(url);
    expect(parsed).not.toBeNull();
    expect(parsed!.mimeType).toBe('image/png');
    expect(Array.from(parsed!.bytes)).toEqual(Array.from(sample));
  });

  it('computeBytesHash es determinista y distingue contenidos distintos', async () => {
    const a = new Uint8Array([10, 20, 30, 40]);
    const b = new Uint8Array([10, 20, 30, 40]);
    const c = new Uint8Array([10, 20, 30, 41]);

    const ha = await computeBytesHash(a);
    const hb = await computeBytesHash(b);
    const hc = await computeBytesHash(c);

    expect(ha).toBe(hb);
    expect(ha).not.toBe(hc);
    expect(ha.length).toBeGreaterThanOrEqual(16);
  });

  it('collectReferencedAssetIds reúne PDFs originales, fondos y recursos de imágenes', () => {
    const notebooks: Notebook[] = [
      {
        id: 'nb_1',
        folderId: null,
        title: 'Demo',
        coverColor: '#000',
        coverPattern: 'minimal',
        defaultTemplate: 'blank',
        defaultPaperColor: 'white',
        sourcePdfAssetId: 'hash_pdf_orig',
        favorite: false,
        createdAt: 0,
        updatedAt: 0,
        pageCount: 1,
      },
    ];
    const pages: NotebookPage[] = [
      {
        id: 'pg_1',
        notebookId: 'nb_1',
        index: 0,
        template: 'blank',
        paperColor: 'white',
        pdfBackgroundAssetId: 'hash_bg_1',
        strokes: [],
        images: [
          {
            id: 'img_1',
            dataUrl: '',
            assetId: 'hash_img_1',
            originalAssetId: 'hash_img_orig',
            x: 0,
            y: 0,
            width: 100,
            height: 100,
            createdAt: 0,
          },
        ],
        updatedAt: 0,
      },
    ];

    const elements: ReusableElement[] = [
      {
        id: 'el_1',
        name: 'Diagrama',
        width: 100,
        height: 80,
        strokes: [],
        images: [
          {
            id: 'img_el_1',
            dataUrl: '',
            assetId: 'hash_el_img',
            originalAssetId: 'hash_el_orig',
            x: 0,
            y: 0,
            width: 50,
            height: 50,
            createdAt: 0,
          },
        ],
        textBoxes: [],
        createdAt: 0,
      },
    ];

    const refs = collectReferencedAssetIds(notebooks, pages, elements);
    expect(refs).toEqual(
      expect.arrayContaining([
        'hash_pdf_orig',
        'hash_bg_1',
        'hash_img_1',
        'hash_img_orig',
        'hash_el_img',
        'hash_el_orig',
      ])
    );
    expect(refs.length).toBe(6);
  });

  it('persiste y recolecta basura en db.assets fuera de Electron/Vite dev', async () => {
    const payload = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]);
    const assetId = await saveBinaryToAssets(payload, 'image/webp');
    expect(assetId).toBeTruthy();

    const stored = await db.assets.get(assetId!);
    expect(stored).toBeDefined();
    expect(stored?.mimeType).toBe('image/webp');
    expect(Array.from(stored!.bytes)).toEqual(Array.from(payload));

    // Simular un asset huerfano antiguo (> 5 min)
    await db.assets.put({
      id: 'orphan_old_asset',
      bytes: new Uint8Array([9, 9, 9]),
      mimeType: 'image/png',
      updatedAt: Date.now() - 10 * 60 * 1000,
    });

    const { getStorageAdapter } = await import('./storageAdapter');
    await getStorageAdapter().gcAssets([assetId!]);

    expect(await db.assets.get(assetId!)).toBeDefined();
    expect(await db.assets.get('orphan_old_asset')).toBeUndefined();
  });

  it('NO vacia dataUrl ni pdfBackground si putAsset falla (fallo seguro)', async () => {
    const failingAdapter: StorageAdapter = {
      kind: 'capacitor-idb',
      supportsDiskMirror: false,
      loadLibrary: async () => ({ ok: true, status: 200, payload: { exists: false } }),
      saveLibrary: async () => ({ ok: true, status: 200 }),
      putAsset: async () => false,
      getAsset: async () => null,
      gcAssets: async () => {},
    };
    setStorageAdapterForTests(failingAdapter);

    const inlineImgUrl = bytesToDataUrl(new Uint8Array([1, 2, 3, 4]), 'image/webp');
    const inlineBgUrl = bytesToDataUrl(new Uint8Array([5, 6, 7, 8]), 'image/webp');

    const failedAssetId = await saveBinaryToAssets(new Uint8Array([1, 2, 3, 4]), 'image/webp');
    expect(failedAssetId).toBeNull();

    const [extPage] = await externalizePagesForDisk([
      {
        id: 'pg_safe',
        notebookId: 'nb_1',
        index: 0,
        template: 'blank',
        paperColor: 'white',
        pdfBackground: inlineBgUrl,
        strokes: [],
        images: [
          {
            id: 'img_safe',
            dataUrl: inlineImgUrl,
            x: 0,
            y: 0,
            width: 100,
            height: 100,
            createdAt: 1,
          },
        ],
        updatedAt: 1,
      },
    ]);

    expect(extPage.pdfBackground).toBe(inlineBgUrl);
    expect(extPage.pdfBackgroundAssetId).toBeUndefined();
    expect(extPage.images?.[0].dataUrl).toBe(inlineImgUrl);
    expect(extPage.images?.[0].assetId).toBeUndefined();

    const [extEl] = await externalizeElementsForDisk([
      {
        id: 'el_safe',
        name: 'Seguro',
        width: 50,
        height: 50,
        strokes: [],
        images: [
          {
            id: 'img_el_safe',
            dataUrl: inlineImgUrl,
            x: 0,
            y: 0,
            width: 50,
            height: 50,
            createdAt: 1,
          },
        ],
        textBoxes: [],
        createdAt: 1,
      },
    ]);
    expect(extEl.images[0].dataUrl).toBe(inlineImgUrl);
  });
});
