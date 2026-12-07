import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { markPageHydrated } from '../db/pageMemoryManager';
import type { InkStroke, NotebookPage, PageImage, PageTextBox } from '../types/tintel';

export interface PageSnapshot {
  strokes: InkStroke[];
  images: PageImage[];
  textBoxes: PageTextBox[];
}

export interface PageHistoryStack {
  past: PageSnapshot[];
  future: PageSnapshot[];
}

interface UseNotebookHistoryOptions {
  pagesRef: MutableRefObject<NotebookPage[]>;
  activePageIndexRef: MutableRefObject<number>;
  activeNotebookIdRef: MutableRefObject<string | null>;
  setPages: (pages: NotebookPage[]) => void;
  schedulePendingPageSave: (
    updatedPage: NotebookPage,
    notebookId: string,
    strokesModified: boolean,
    deferPersist?: boolean
  ) => void;
}

/**
 * Gestiona la pila acotada de Undo/Redo por pagina (hasta 30 pasos y 2 paginas en RAM)
 * junto con los atajos de teclado Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z.
 */
export function useNotebookHistory({
  pagesRef,
  activePageIndexRef,
  activeNotebookIdRef,
  setPages,
  schedulePendingPageSave,
}: UseNotebookHistoryOptions) {
  const [historyByPage, setHistoryByPage] = useState<Record<string, PageHistoryStack>>({});
  const historyByPageRef = useRef<Record<string, PageHistoryStack>>({});
  historyByPageRef.current = historyByPage;

  const pushPageSnapshot = useCallback((pageId: string, prevSnapshot: PageSnapshot) => {
    const entry = historyByPageRef.current[pageId] || { past: [], future: [] };
    const nextHistory: Record<string, PageHistoryStack> = {
      ...historyByPageRef.current,
      [pageId]: {
        past: [...entry.past.slice(-29), prevSnapshot],
        future: [],
      },
    };
    const histKeys = Object.keys(nextHistory);
    if (histKeys.length > 2) {
      for (const oldKey of histKeys) {
        if (oldKey !== pageId && Object.keys(nextHistory).length > 2) {
          delete nextHistory[oldKey];
        }
      }
    }
    historyByPageRef.current = nextHistory;
    setHistoryByPage(nextHistory);
  }, []);

  const clearHistory = useCallback(() => {
    historyByPageRef.current = {};
    setHistoryByPage({});
  }, []);

  const clearPageHistory = useCallback((pageId: string) => {
    if (!historyByPageRef.current[pageId]) return;
    const nextHist = { ...historyByPageRef.current };
    delete nextHist[pageId];
    historyByPageRef.current = nextHist;
    setHistoryByPage(nextHist);
  }, []);

  const handleUndo = useCallback(() => {
    const curPages = pagesRef.current;
    const targetPage = curPages[activePageIndexRef.current];
    if (!targetPage) return;
    const pageId = targetPage.id;
    const stack = historyByPageRef.current[pageId];
    if (!stack || stack.past.length === 0) return;

    const previous = stack.past[stack.past.length - 1];
    const newPast = stack.past.slice(0, -1);

    const currentSnapshot: PageSnapshot = {
      strokes: targetPage.strokes || [],
      images: targetPage.images || [],
      textBoxes: targetPage.textBoxes || [],
    };

    const nextHistory: Record<string, PageHistoryStack> = {
      ...historyByPageRef.current,
      [pageId]: {
        past: newPast,
        future: [currentSnapshot, ...stack.future],
      },
    };
    historyByPageRef.current = nextHistory;
    setHistoryByPage(nextHistory);

    const now = Date.now();
    markPageHydrated(pageId);
    const updatedPage: NotebookPage = {
      ...targetPage,
      strokes: previous.strokes,
      strokeCount: previous.strokes.length,
      images: previous.images,
      textBoxes: previous.textBoxes,
      updatedAt: now,
    };
    const nextPages = pagesRef.current.map((p) => (p.id === pageId ? updatedPage : p));
    pagesRef.current = nextPages;
    setPages(nextPages);
    const nbId = activeNotebookIdRef.current || targetPage.notebookId;
    schedulePendingPageSave(updatedPage, nbId, true, false);
  }, [activeNotebookIdRef, activePageIndexRef, pagesRef, schedulePendingPageSave, setPages]);

  const handleRedo = useCallback(() => {
    const curPages = pagesRef.current;
    const targetPage = curPages[activePageIndexRef.current];
    if (!targetPage) return;
    const pageId = targetPage.id;
    const stack = historyByPageRef.current[pageId];
    if (!stack || stack.future.length === 0) return;

    const next = stack.future[0];
    const newFuture = stack.future.slice(1);

    const currentSnapshot: PageSnapshot = {
      strokes: targetPage.strokes || [],
      images: targetPage.images || [],
      textBoxes: targetPage.textBoxes || [],
    };

    const nextHistory: Record<string, PageHistoryStack> = {
      ...historyByPageRef.current,
      [pageId]: {
        past: [...stack.past, currentSnapshot],
        future: newFuture,
      },
    };
    historyByPageRef.current = nextHistory;
    setHistoryByPage(nextHistory);

    const now = Date.now();
    markPageHydrated(pageId);
    const updatedPage: NotebookPage = {
      ...targetPage,
      strokes: next.strokes,
      strokeCount: next.strokes.length,
      images: next.images,
      textBoxes: next.textBoxes,
      updatedAt: now,
    };
    const nextPages = pagesRef.current.map((p) => (p.id === pageId ? updatedPage : p));
    pagesRef.current = nextPages;
    setPages(nextPages);
    const nbId = activeNotebookIdRef.current || targetPage.notebookId;
    schedulePendingPageSave(updatedPage, nbId, true, false);
  }, [activeNotebookIdRef, activePageIndexRef, pagesRef, schedulePendingPageSave, setPages]);

  const handleUndoRef = useRef(handleUndo);
  handleUndoRef.current = handleUndo;

  const handleRedoRef = useRef(handleRedo);
  handleRedoRef.current = handleRedo;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!activeNotebookIdRef.current) return;
      const target = e.target as HTMLElement;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          handleRedoRef.current();
        } else {
          handleUndoRef.current();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedoRef.current();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeNotebookIdRef]);

  return {
    historyByPage,
    pushPageSnapshot,
    clearHistory,
    clearPageHistory,
    handleUndo,
    handleRedo,
  };
}
