import { useCallback, useEffect, useRef } from 'react';
import {
  cacheRecentPageStrokes,
  db,
  registerBeforeDiskFlush,
  splitPageForStorage,
} from '../db/database';
import { isPageDehydrated } from '../db/pageMemoryManager';
import type { InkStroke, NotebookPage, PageStrokesRecord } from '../types/tintel';

export interface PendingPageSaveEntry {
  page: NotebookPage;
  notebookId: string;
  strokesModified: boolean;
}

/**
 * Administra la cola diferida de guardado de paginas hacia IndexedDB con debounce
 * de 220 ms y volcado atomico antes de cerrar o sincronizar con disco/nube.
 */
export function usePagePersistence() {
  const dbSaveTimerRef = useRef<number | null>(null);
  const activePageSaveFlushRef = useRef<Promise<void> | null>(null);
  const pendingPageSavesRef = useRef<Map<string, PendingPageSaveEntry>>(new Map());

  const flushPendingPageSaves = useCallback(async () => {
    if (dbSaveTimerRef.current !== null) {
      window.clearTimeout(dbSaveTimerRef.current);
      dbSaveTimerRef.current = null;
    }

    if (activePageSaveFlushRef.current) {
      await activePageSaveFlushRef.current;
      if (pendingPageSavesRef.current.size === 0) return;
    }

    if (pendingPageSavesRef.current.size === 0) return;

    const run = (async () => {
      while (pendingPageSavesRef.current.size > 0) {
        if (dbSaveTimerRef.current !== null) {
          window.clearTimeout(dbSaveTimerRef.current);
          dbSaveTimerRef.current = null;
        }

        const entries = Array.from(pendingPageSavesRef.current.entries());
        pendingPageSavesRef.current.clear();

        const now = Date.now();
        const metaPagesToPut: NotebookPage[] = [];
        const strokeRecordsToPut: PageStrokesRecord[] = [];
        const strokeIdsToDelete: string[] = [];
        const cachedFullEntries: { pageId: string; strokes: InkStroke[]; updatedAt: number }[] = [];
        const affectedNotebookIds = Array.from(new Set(entries.map(([, val]) => val.notebookId)));

        for (const [, val] of entries) {
          if (val.strokesModified || !isPageDehydrated(val.page.id)) {
            const { metaPage, strokesRecord } = splitPageForStorage(val.page);
            metaPagesToPut.push(metaPage);
            if (strokesRecord.strokes.length > 0) {
              strokeRecordsToPut.push(strokesRecord);
            } else {
              strokeIdsToDelete.push(val.page.id);
            }
            cachedFullEntries.push({
              pageId: val.page.id,
              strokes: strokesRecord.strokes,
              updatedAt: metaPage.updatedAt,
            });
          } else {
            metaPagesToPut.push({
              ...val.page,
              strokes: [],
            });
          }
        }

        try {
          await db.transaction('rw', [db.pages, db.pageStrokes, db.notebooks], async () => {
            await db.pages.bulkPut(metaPagesToPut);
            if (strokeRecordsToPut.length > 0) {
              await db.pageStrokes.bulkPut(strokeRecordsToPut);
            }
            if (strokeIdsToDelete.length > 0) {
              await db.pageStrokes.bulkDelete(strokeIdsToDelete);
            }
            for (const nbId of affectedNotebookIds) {
              await db.notebooks.update(nbId, { updatedAt: now });
            }
          });
          for (const item of cachedFullEntries) {
            cacheRecentPageStrokes(item.pageId, item.strokes, item.updatedAt);
          }
        } catch (err) {
          for (const [pageId, val] of entries) {
            if (!pendingPageSavesRef.current.has(pageId)) {
              pendingPageSavesRef.current.set(pageId, val);
            }
          }
          console.error('[Tintel] Error al volcar páginas pendientes en IndexedDB:', err);
          break;
        }
      }
    })();

    activePageSaveFlushRef.current = run;
    try {
      await run;
    } finally {
      if (activePageSaveFlushRef.current === run) {
        activePageSaveFlushRef.current = null;
      }
    }
  }, []);

  useEffect(() => {
    return registerBeforeDiskFlush(flushPendingPageSaves);
  }, [flushPendingPageSaves]);

  const schedulePendingPageSave = useCallback(
    (
      updatedPage: NotebookPage,
      notebookId: string,
      strokesModified: boolean,
      deferPersist = false
    ) => {
      const pageId = updatedPage.id;
      const prevPending = pendingPageSavesRef.current.get(pageId);
      pendingPageSavesRef.current.set(pageId, {
        page: updatedPage,
        notebookId,
        strokesModified: Boolean(strokesModified || prevPending?.strokesModified),
      });

      if (dbSaveTimerRef.current !== null) {
        window.clearTimeout(dbSaveTimerRef.current);
        dbSaveTimerRef.current = null;
      }

      if (!deferPersist) {
        dbSaveTimerRef.current = window.setTimeout(() => {
          void flushPendingPageSaves();
        }, 220);
      }
    },
    [flushPendingPageSaves]
  );

  const cancelPendingPageSave = useCallback((pageId: string) => {
    pendingPageSavesRef.current.delete(pageId);
  }, []);

  const hasPendingPageSaves = useCallback(() => pendingPageSavesRef.current.size > 0, []);

  return {
    pendingPageSavesRef,
    flushPendingPageSaves,
    schedulePendingPageSave,
    cancelPendingPageSave,
    hasPendingPageSaves,
  };
}
