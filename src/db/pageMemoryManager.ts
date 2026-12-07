import type { NotebookPage } from '../types/tintel';

/**
 * Registro en memoria (no persistido) de las paginas cuyos trazos vectoriales
 * fueron liberados de React/V8 por encontrarse fuera de la ventana activa.
 * Los trazos completos siempre permanecen intactos en db.pageStrokes y ./data/.
 */
const dehydratedPageIds = new Set<string>();

export function markPageDehydrated(pageId: string): void {
  dehydratedPageIds.add(pageId);
}

export function markPageHydrated(pageId: string): void {
  dehydratedPageIds.delete(pageId);
}

export function isPageDehydrated(pageId: string): boolean {
  return dehydratedPageIds.has(pageId);
}

export function clearDehydratedPages(): void {
  dehydratedPageIds.clear();
}

export function dehydratePageInMemory(page: NotebookPage): NotebookPage {
  const count =
    page.strokes && page.strokes.length > 0
      ? page.strokes.length
      : (page.strokeCount ?? 0);
  if (count <= 0) {
    dehydratedPageIds.delete(page.id);
    if (!page.strokes || page.strokes.length === 0) {
      return page;
    }
    return {
      ...page,
      strokes: [],
      strokeCount: 0,
    };
  }
  dehydratedPageIds.add(page.id);
  if (!page.strokes || page.strokes.length === 0) {
    return page.strokeCount === count ? page : { ...page, strokeCount: count };
  }
  return {
    ...page,
    strokes: [],
    strokeCount: count,
  };
}
