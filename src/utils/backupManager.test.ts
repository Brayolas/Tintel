import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, getNotebookPagesWithStrokes, putPageWithStrokes } from '../db/database';
import { buildPageSizeSpec } from './pageSizes';
import {
  buildSingleNotebookBlob,
  buildSingleNotebookPayload,
  buildTintelBackupBlob,
  importSingleNotebook,
  importTintelBackup,
} from './backupManager';
import type { Notebook, NotebookPage, ReusableElement } from '../types/tintel';

describe('backupManager (.tintelbook single-notebook export/import)', () => {
  beforeEach(async () => {
    await db.transaction(
      'rw',
      [db.folders, db.notebooks, db.pages, db.pageStrokes, db.elements, db.assets, db.tombstones],
      async () => {
        await db.folders.clear();
        await db.notebooks.clear();
        await db.pages.clear();
        await db.pageStrokes.clear();
        await db.elements.clear();
        await db.assets.clear();
        await db.tombstones.clear();
      }
    );
  });

  it('exporta e importa un cuaderno individual regenerando IDs sin sobrescribir el original', async () => {
    const a5Landscape = buildPageSizeSpec('a5', 'landscape');
    const now = Date.now();
    const nb: Notebook = {
      id: 'nb_orig_1',
      folderId: 'fld_orig',
      title: 'Fisica II',
      coverColor: '#0284c7',
      coverPattern: 'geometric',
      defaultTemplate: 'grid',
      defaultPaperColor: 'cream',
      defaultPageSize: a5Landscape,
      favorite: true,
      createdAt: now,
      updatedAt: now,
      pageCount: 1,
    };
    const pg: NotebookPage = {
      id: 'pg_orig_1',
      notebookId: nb.id,
      index: 0,
      title: 'Pagina 1',
      template: 'grid',
      paperColor: 'cream',
      pageWidth: a5Landscape.widthPx,
      pageHeight: a5Landscape.heightPx,
      pageSizePreset: a5Landscape.preset,
      pageOrientation: a5Landscape.orientation,
      strokes: [
        {
          id: 'st_1',
          tool: 'pen',
          color: '#000000',
          size: 2,
          opacity: 1,
          points: [
            { x: 10, y: 10, pressure: 0.5 },
            { x: 100, y: 80, pressure: 0.5 },
          ],
          bbox: { minX: 10, minY: 10, maxX: 100, maxY: 80 },
          createdAt: now,
        },
      ],
      strokeCount: 1,
      images: [],
      updatedAt: now,
    };
    const el: ReusableElement = {
      id: 'el_orig_1',
      name: 'Vector unitario',
      notebookId: nb.id,
      width: 50,
      height: 50,
      strokes: [],
      images: [],
      textBoxes: [],
      createdAt: now,
    };

    await db.notebooks.add(nb);
    await putPageWithStrokes(pg);
    await db.elements.add(el);

    const payload = await buildSingleNotebookPayload(nb.id);
    expect(payload.format).toBe('tintel_notebook');
    expect(payload.metadata.totalPages).toBe(1);
    expect(payload.metadata.totalElements).toBe(1);

    const file = {
      name: 'Fisica II.tintelbook',
      text: async () => JSON.stringify(payload),
    } as File;

    const imported = await importSingleNotebook(file, 'fld_dest');
    expect(imported.notebook.id).not.toBe(nb.id);
    expect(imported.notebook.folderId).toBe('fld_dest');
    expect(imported.notebook.defaultPageSize?.preset).toBe('a5');
    expect(imported.notebook.defaultPageSize?.orientation).toBe('landscape');
    expect(imported.pages).toBe(1);
    expect(imported.elements).toBe(1);

    const allNbs = await db.notebooks.toArray();
    expect(allNbs).toHaveLength(2);

    const importedPages = await getNotebookPagesWithStrokes(imported.notebook.id);
    expect(importedPages).toHaveLength(1);
    expect(importedPages[0].id).not.toBe(pg.id);
    expect(importedPages[0].strokes).toHaveLength(1);
    expect(importedPages[0].pageWidth).toBe(a5Landscape.widthPx);
  });

  it('rechaza un respaldo completo .tintel al intentar importarlo como cuaderno individual', async () => {
    const file = {
      name: 'Tintel_Respaldo.tintel',
      text: async () => JSON.stringify({ format: 'tintel_backup', version: 2, data: {} }),
    } as File;

    await expect(importSingleNotebook(file, null)).rejects.toThrow(/respaldo completo/i);
  });

  it('construye blobs fragmentados (.tintel y .tintelbook) validos y restaurables sin string monolitico', async () => {
    const now = Date.now();
    await db.folders.add({ id: 'fld_chunk', name: 'Matematicas', color: '#38bdf8', createdAt: now });
    await db.notebooks.add({
      id: 'nb_chunk',
      folderId: 'fld_chunk',
      title: 'Calculo',
      coverColor: '#0284c7',
      coverPattern: 'classic',
      defaultTemplate: 'grid',
      defaultPaperColor: 'cream',
      favorite: false,
      createdAt: now,
      updatedAt: now,
      pageCount: 2,
    });
    for (let i = 0; i < 2; i++) {
      await putPageWithStrokes({
        id: `pg_chunk_${i}`,
        notebookId: 'nb_chunk',
        index: i,
        title: `Pagina ${i + 1}`,
        template: 'grid',
        paperColor: 'cream',
        strokes: [],
        strokeCount: 0,
        images: [],
        updatedAt: now,
      });
    }

    const fullRes = await buildTintelBackupBlob();
    expect(fullRes.stats.notebooks).toBe(1);
    expect(fullRes.stats.pages).toBe(2);
    const fullText = await fullRes.blob.text();
    const fullParsed = JSON.parse(fullText);
    expect(fullParsed.format).toBe('tintel_backup');
    expect(fullParsed.version).toBe(2);
    expect(fullParsed.data.pages).toHaveLength(2);

    const singleRes = await buildSingleNotebookBlob('nb_chunk');
    expect(singleRes.stats.pages).toBe(2);
    const singleParsed = JSON.parse(await singleRes.blob.text());
    expect(singleParsed.format).toBe('tintel_notebook');
    expect(singleParsed.data.pages).toHaveLength(2);

    // Restaurar desde el blob completo despues de limpiar la DB
    await db.transaction('rw', [db.folders, db.notebooks, db.pages, db.pageStrokes], async () => {
      await db.folders.clear();
      await db.notebooks.clear();
      await db.pages.clear();
      await db.pageStrokes.clear();
    });
    const imported = await importTintelBackup({
      name: 'Respaldo.tintel',
      text: async () => fullText,
    } as File);
    expect(imported.notebooks).toBe(1);
    expect(imported.pages).toBe(2);
  });
});
