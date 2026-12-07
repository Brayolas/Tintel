import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowUpToLine,
  CheckCircle2,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Eraser,
  Lasso,
  Minimize2,
  PenTool,
  Plus,
  Trash2,
  Type,
} from 'lucide-react';
import {
  db,
  deleteNotebookPagesWithStrokes,
  ensureSeedData,
  flushDatabaseToDisk,
  getNotebookPagesWithStrokes,
  getPageWithStrokes,
  loadNotebookWindowedPages,
  putPageWithStrokes,
  recordSettingsMutation,
  splitPageForStorage,
} from './db/database';
import { saveDataUrlToAssets } from './db/assetManager';
import {
  clearDehydratedPages,
  dehydratePageInMemory,
  isPageDehydrated,
  markPageDehydrated,
  markPageHydrated,
} from './db/pageMemoryManager';
import { cloudSyncManager } from './sync/driveSyncEngine';
import { clearWritingRenderCaches } from './tools/writing/writingEngine';
import { invalidatePageThumbnail } from './utils/thumbnailQueue';
import type {
  AppTheme,
  CanvasViewMode,
  CustomThemeConfig,
  Folder,
  InkStroke,
  Notebook,
  NotebookPage,
  PageImage,
  PageSizeSpec,
  PageTextBox,
  PaperColor,
  PaperTemplate,
  ReusableElement,
} from './types/tintel';
import type { ActiveToolId, CommitPageUpdateOptions } from './tools/types';
import { WritingToolMenu } from './tools/writing/WritingToolMenu';
import { WritingToolLayer } from './tools/writing/WritingToolLayer';
import { loadWritingToolState, saveWritingToolState } from './tools/writing/writingTypes';
import { GeometryToolMenu } from './tools/geometry/GeometryToolMenu';
import { GeometryToolLayer } from './tools/geometry/GeometryToolLayer';
import { loadGeometryToolState, saveGeometryToolState } from './tools/geometry/geometryToolState';
import { EraserToolMenu } from './tools/eraser/EraserToolMenu';
import { EraserToolLayer } from './tools/eraser/EraserToolLayer';
import { SelectionToolMenu } from './tools/selection/SelectionToolMenu';
import { SelectionToolLayer } from './tools/selection/SelectionToolLayer';
import { findSingleItemAtPoint } from './tools/selection/selectionEngine';
import { getSelectionClipboard } from './tools/selection/selectionTypes';
import { TextToolMenu } from './tools/text/TextToolMenu';
import { TextToolLayer } from './tools/text/TextToolLayer';
import { loadTextToolStyle } from './tools/text/textTypes';
import { LaserToolMenu } from './tools/laser/LaserToolMenu';
import { LaserToolLayer } from './tools/laser/LaserToolLayer';
import { ImageInteractionLayer } from './tools/image/ImageInteractionLayer';
import { CameraCaptureModal } from './tools/image/CameraCaptureModal';
import { ImageCropModal } from './tools/image/ImageCropModal';
import { LibraryView } from './components/LibraryView';
import { EditorToolbar } from './components/EditorToolbar';
import { InkCanvas, PAGE_WIDTH, PAGE_HEIGHT } from './components/InkCanvas';
import {
  buildPageSizeSpec,
  pageToSizeSpec,
  resolvePageDimensions,
} from './utils/pageSizes';
import { VirtualizedPageSidebarList } from './components/VirtualizedPageSidebarList';
import { ThemeModal } from './components/ThemeModal';
import { AppDialogModal, type AppDialogConfig } from './components/AppDialogModal';
import {
  DEFAULT_CUSTOM_THEME,
  getThemeConfig,
  normalizeAppTheme,
} from './utils/themeStyles';
import { getVisiblePageCenter } from './utils/viewportCoords';
import { useDesktopTitleBar } from './hooks/useDesktopTitleBar';
import { usePagePersistence } from './hooks/usePagePersistence';
import { useNotebookHistory } from './hooks/useNotebookHistory';
import {
  capturePhotoWithNativeCamera,
  initCapacitorAppLifecycle,
  isCapacitorNative,
} from './platform/capacitorBridge';

export function App() {
  const [isReady, setIsReady] = useState(false);
  const [splashMinElapsed, setSplashMinElapsed] = useState(() =>
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  );
  const [folders, setFolders] = useState<Folder[]>([]);
  const [notebooks, setNotebooks] = useState<Notebook[]>([]);
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  // Estado de Tema Visual
  const [appTheme, setAppTheme] = useState<AppTheme>(() => {
    const raw = localStorage.getItem('tintel_app_theme');
    const normalized = normalizeAppTheme(raw);
    if (raw && raw !== normalized) {
      localStorage.setItem('tintel_app_theme', normalized);
    }
    return normalized;
  });
  const [customThemeConfig, setCustomThemeConfig] = useState<CustomThemeConfig>(() => {
    try {
      const saved = localStorage.getItem('tintel_custom_theme_config');
      if (saved) return { ...DEFAULT_CUSTOM_THEME, ...JSON.parse(saved) };
    } catch {}
    return DEFAULT_CUSTOM_THEME;
  });
  const [showThemeModal, setShowThemeModal] = useState(false);
  const [showCameraCaptureModal, setShowCameraCaptureModal] = useState(false);
  const [pendingCameraImage, setPendingCameraImage] = useState<PageImage | null>(null);
  const [activeDialog, setActiveDialog] = useState<AppDialogConfig | null>(null);

  const handleSelectTheme = (theme: AppTheme) => {
    setAppTheme(theme);
    localStorage.setItem('tintel_app_theme', theme);
    recordSettingsMutation();
  };

  const handleUpdateCustomConfig = (cfg: CustomThemeConfig) => {
    setCustomThemeConfig(cfg);
    localStorage.setItem('tintel_custom_theme_config', JSON.stringify(cfg));
    recordSettingsMutation();
  };

  // Estados de Importación y Exportación PDF / PNG
  const [isImportingPdf, setIsImportingPdf] = useState(false);
  const [importProgress, setImportProgress] = useState<{ current: number; total: number } | null>(
    null
  );
  const [isExporting, setIsExporting] = useState(false);
  const [exportToast, setExportToast] = useState<string | null>(null);

  // Navegación de Cuaderno y Páginas
  const [activeNotebookId, setActiveNotebookId] = useState<string | null>(null);
  const [pages, setPages] = useState<NotebookPage[]>([]);
  const [activePageIndex, setActivePageIndex] = useState(0);
  const [showPageSidebar, setShowPageSidebar] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );
  const [sidebarTab, setSidebarTab] = useState<'pages' | 'bookmarks' | 'outline'>('pages');

  const [stylusOnlyMode, setStylusOnlyMode] = useState<boolean>(
    () => localStorage.getItem('tintel_stylus_only_v1') === 'true'
  );
  const handleToggleStylusOnly = useCallback(() => {
    setStylusOnlyMode((prev) => {
      const next = !prev;
      localStorage.setItem('tintel_stylus_only_v1', String(next));
      return next;
    });
  }, []);

  // Punto 11: Modo de vista (Pagina unica / Scroll continuo / Doble pagina)
  const [viewMode, setViewMode] = useState<CanvasViewMode>(() => {
    const saved = localStorage.getItem('tintel_view_mode_v1');
    return saved === 'continuous' || saved === 'double' ? saved : 'single';
  });
  const handleChangeViewMode = useCallback((nextMode: CanvasViewMode) => {
    setViewMode(nextMode);
    localStorage.setItem('tintel_view_mode_v1', nextMode);
  }, []);

  // Herramienta Modular Activa (null = ninguna seleccionada; cada herramienta gestiona su propio menú)
  const [activeToolId, setActiveToolId] = useState<ActiveToolId>(null);

  // Estado del Visor (Zoom y tokens de centrado/scroll; pan vive aislado dentro de InkCanvas)
  const [zoom, setZoom] = useState<number>(0.85);
  const [panResetToken, setPanResetToken] = useState<number>(0);
  const [scrollTargetToken, setScrollTargetToken] = useState<number>(0);
  const resetPan = useCallback(() => setPanResetToken((t) => t + 1), []);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const lastPointerTypeRef = useRef<string>('mouse');

  useEffect(() => {
    const trackPointerType = (e: PointerEvent) => {
      lastPointerTypeRef.current = e.pointerType || 'mouse';
    };
    window.addEventListener('pointerdown', trackPointerType, { passive: true, capture: true });
    return () =>
      window.removeEventListener('pointerdown', trackPointerType, { capture: true });
  }, []);

  // Estado de Drag & Drop para reordenar páginas en la barra lateral
  const [draggedPageIdx, setDraggedPageIdx] = useState<number | null>(null);
  const [dragOverPageIdx, setDragOverPageIdx] = useState<number | null>(null);

  // Estado del Menú Contextual Rápido con Clic Derecho en el Lienzo
  const [canvasContextMenu, setCanvasContextMenu] = useState<{
    clientX: number;
    clientY: number;
    pageX: number;
    pageY: number;
    hitStrokeIds: string[];
    hitImageIds: string[];
    hitTextIds: string[];
  } | null>(null);

  const pagesRef = useRef(pages);
  pagesRef.current = pages;

  const activePageIndexRef = useRef(activePageIndex);
  activePageIndexRef.current = activePageIndex;

  const activeNotebookIdRef = useRef(activeNotebookId);
  activeNotebookIdRef.current = activeNotebookId;

  const isAddingPageRef = useRef(false);
  const {
    pendingPageSavesRef,
    flushPendingPageSaves,
    schedulePendingPageSave,
    cancelPendingPageSave,
  } = usePagePersistence();

  const {
    historyByPage,
    pushPageSnapshot,
    clearHistory,
    clearPageHistory,
    handleUndo,
    handleRedo,
  } = useNotebookHistory({
    pagesRef,
    activePageIndexRef,
    activeNotebookIdRef,
    setPages,
    schedulePendingPageSave,
  });

  // Navegación limpia entre páginas (centrando la hoja únicamente cuando cambia de página en modo hoja individual/doble)
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;

  const handleNavigateToPage = useCallback((targetIdx: number, fromScroll = false) => {
    const curPages = pagesRef.current;
    if (curPages.length === 0) return;
    const clampedIdx = Math.max(0, Math.min(curPages.length - 1, targetIdx));
    if (activePageIndexRef.current !== clampedIdx && viewModeRef.current !== 'continuous') {
      resetPan();
    }
    activePageIndexRef.current = clampedIdx;
    setActivePageIndex(clampedIdx);
    if (!fromScroll) {
      setScrollTargetToken((t) => t + 1);
      if (typeof window !== 'undefined' && window.innerWidth < 1024) {
        setShowPageSidebar(false);
      }
    }
  }, [resetPan]);

  const activeNotebookRef = useRef<Notebook | null>(null);

  const openCapturedCameraDataUrl = useCallback((dataUrl: string, natW: number, natH: number) => {
    const curPg = pagesRef.current[activePageIndexRef.current];
    const dims = resolvePageDimensions(curPg, activeNotebookRef.current);
    const maxDim = Math.min(dims.width * 0.65, 420);
    const ratio = natW > 0 && natH > 0 ? natW / natH : 1;
    const fitW = ratio >= 1 ? Math.round(maxDim) : Math.round(maxDim * ratio);
    const fitH = ratio >= 1 ? Math.round(maxDim / ratio) : Math.round(maxDim);
    setPendingCameraImage({
      id: `cam_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      dataUrl,
      x: 0,
      y: 0,
      width: Math.max(40, fitW),
      height: Math.max(40, fitH),
      createdAt: Date.now(),
    });
  }, []);

  const handleOpenCameraForCurrentPage = useCallback(async () => {
    if (isCapacitorNative()) {
      const photoFile = await capturePhotoWithNativeCamera();
      if (!photoFile) return;
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = typeof reader.result === 'string' ? reader.result : '';
        if (!dataUrl) return;
        const img = new Image();
        img.onload = () => {
          openCapturedCameraDataUrl(dataUrl, img.naturalWidth || 800, img.naturalHeight || 600);
        };
        img.onerror = () => {
          openCapturedCameraDataUrl(dataUrl, 800, 600);
        };
        img.src = dataUrl;
      };
      reader.readAsDataURL(photoFile);
      return;
    }
    setShowCameraCaptureModal(true);
  }, [openCapturedCameraDataUrl]);

  // Atajo F11 y Escape para Modo Pantalla Completa
  useEffect(() => {
    const handleFullscreenKey = (e: KeyboardEvent) => {
      if (e.key === 'F11') {
        e.preventDefault();
        setIsFullscreen((prev) => !prev);
      } else if (e.key === 'Escape' && isFullscreen) {
        setIsFullscreen(false);
      }
    };
    window.addEventListener('keydown', handleFullscreenKey);
    return () => window.removeEventListener('keydown', handleFullscreenKey);
  }, [isFullscreen]);

  const refreshLibrary = useCallback(async () => {
    const [allFolders, allNotebooks] = await Promise.all([
      db.folders.orderBy('createdAt').toArray(),
      db.notebooks.orderBy('updatedAt').reverse().toArray(),
    ]);
    setFolders(allFolders);
    setNotebooks(allNotebooks);
  }, []);

  useEffect(() => {
    const syncLocalThemeFromStorage = () => {
      const rawTheme = localStorage.getItem('tintel_app_theme');
      if (rawTheme) {
        const normalized = normalizeAppTheme(rawTheme);
        if (rawTheme !== normalized) {
          localStorage.setItem('tintel_app_theme', normalized);
        }
        setAppTheme(normalized);
      }
      const restoredCustom = localStorage.getItem('tintel_custom_theme_config');
      if (restoredCustom) {
        try {
          setCustomThemeConfig({ ...DEFAULT_CUSTOM_THEME, ...JSON.parse(restoredCustom) });
        } catch {}
      }
    };

    ensureSeedData().then(async () => {
      syncLocalThemeFromStorage();
      await refreshLibrary();
      setIsReady(true);
      void cloudSyncManager.init();
    });

    window.addEventListener('tintel:settings-synced', syncLocalThemeFromStorage);
    return () => window.removeEventListener('tintel:settings-synced', syncLocalThemeFromStorage);
  }, [refreshLibrary]);

  // Integracion de ciclo de vida Android (Capacitor): boton fisico Atras y apertura directa de .pdf/.tintel/.tintelbook
  const androidLifecycleHandlersRef = useRef<{
    onBackButton: () => boolean;
    onIncomingFile: (file: File) => Promise<void>;
  }>({
    onBackButton: () => false,
    onIncomingFile: async () => {},
  });
  androidLifecycleHandlersRef.current.onBackButton = () => {
    if (activeDialog) {
      setActiveDialog(null);
      return true;
    }
    if (pendingCameraImage) {
      setPendingCameraImage(null);
      return true;
    }
    if (showCameraCaptureModal) {
      setShowCameraCaptureModal(false);
      return true;
    }
    if (showThemeModal) {
      setShowThemeModal(false);
      return true;
    }
    if (isFullscreen) {
      setIsFullscreen(false);
      return true;
    }
    if (activeNotebookId) {
      void (async () => {
        await flushPendingPageSaves();
        await flushDatabaseToDisk();
        await refreshLibrary();
        clearDehydratedPages();
        clearWritingRenderCaches();
        pagesRef.current = [];
        setPages([]);
        clearHistory();
        setActiveNotebookId(null);
        cloudSyncManager.notifyEnteredLibrary();
      })();
      return true;
    }
    return false;
  };
  androidLifecycleHandlersRef.current.onIncomingFile = async (file: File) => {
    const lower = file.name.toLowerCase();
    try {
      if (lower.endsWith('.tintelbook')) {
        const { importSingleNotebook } = await import('./utils/backupManager');
        const res = await importSingleNotebook(file, activeFolderId);
        await refreshLibrary();
        setExportToast(`Cuaderno "${res.notebook.title}" importado`);
        window.setTimeout(() => setExportToast(null), 2600);
        return;
      }
      if (lower.endsWith('.tintel')) {
        const { importTintelBackup } = await import('./utils/backupManager');
        const res = await importTintelBackup(file);
        await refreshLibrary();
        setExportToast(`Respaldo restaurado (${res.notebooks} cuadernos)`);
        window.setTimeout(() => setExportToast(null), 2600);
        return;
      }
      if (lower.endsWith('.pdf')) {
        await handleImportPdf(file);
      }
    } catch (err) {
      setActiveDialog({
        kind: 'alert',
        title: 'No se pudo abrir el archivo',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  useEffect(() => {
    let cleanup: (() => void) | null = null;
    void initCapacitorAppLifecycle({
      onBackButton: () => androidLifecycleHandlersRef.current.onBackButton(),
      onIncomingFile: (f) => androidLifecycleHandlersRef.current.onIncomingFile(f),
    }).then((fn) => {
      cleanup = fn;
    });
    return () => {
      cleanup?.();
    };
  }, []);

  // Refrescar biblioteca y paginas del cuaderno abierto cuando finaliza una sincronizacion en la nube
  useEffect(() => {
    let prevSyncedAt = cloudSyncManager.getStatus().lastSyncedAt;
    return cloudSyncManager.subscribe(() => {
      const next = cloudSyncManager.getStatus();
      if (next.lastSyncedAt && next.lastSyncedAt !== prevSyncedAt) {
        prevSyncedAt = next.lastSyncedAt;
        void refreshLibrary();
        if (activeNotebookId && pendingPageSavesRef.current.size === 0) {
          const radius = viewModeRef.current === 'continuous' ? 2 : 1;
          clearDehydratedPages();
          loadNotebookWindowedPages(
            activeNotebookId,
            activePageIndexRef.current,
            radius,
            markPageDehydrated
          )
            .then(({ pages: windowed, safeIndex }) => {
              if (windowed.length === 0 || pendingPageSavesRef.current.size > 0) return;
              pagesRef.current = windowed;
              setPages(windowed);
              setActivePageIndex(safeIndex);
            })
            .catch(() => {});
        }
      }
    });
  }, [activeNotebookId, refreshLibrary]);

  // Abrir un cuaderno desde la biblioteca (deserializando trazos solo de la ventana visible)
  const handleOpenNotebook = useCallback(
    async (notebookId: string, initialPageIndex = 0) => {
      await flushPendingPageSaves();
      clearDehydratedPages();
      clearWritingRenderCaches();
      const radius = viewModeRef.current === 'continuous' ? 2 : 1;
      const { pages: windowedPages, safeIndex } = await loadNotebookWindowedPages(
        notebookId,
        initialPageIndex,
        radius,
        markPageDehydrated
      );
      pagesRef.current = windowedPages;
      setPages(windowedPages);
      clearHistory();
      activePageIndexRef.current = windowedPages.length > 0 ? safeIndex : 0;
      setActivePageIndex(windowedPages.length > 0 ? safeIndex : 0);
      setSidebarTab('pages');
      setActiveNotebookId(notebookId);
      setActiveToolId(null);
      const activePgDims = resolvePageDimensions(
        windowedPages[windowedPages.length > 0 ? safeIndex : 0]
      );
      const isCompact = typeof window !== 'undefined' && window.innerWidth < 1024;
      const initialZoom = isCompact
        ? Math.max(0.45, Math.min(1.1, Number(((window.innerWidth - 28) / activePgDims.width).toFixed(2))))
        : 0.85;
      if (isCompact) {
        setShowPageSidebar(false);
      }
      setZoom(initialZoom);
      resetPan();
      setScrollTargetToken((t) => t + 1);
    },
    [clearHistory, flushPendingPageSaves, resetPan]
  );

  // Hidratar paginas que entran en la ventana activa desde db.pageStrokes y liberar paginas lejanas
  useEffect(() => {
    if (!activeNotebookId) return;
    let cancelled = false;

    const syncWindowMemory = async () => {
      const curPages = pagesRef.current;
      if (curPages.length === 0) return;

      const radius = viewMode === 'continuous' ? 2 : 1;
      const minKeep = Math.max(0, activePageIndex - radius);
      const maxKeep = Math.min(curPages.length - 1, activePageIndex + radius);

      const idsToHydrate: string[] = [];
      let needsDehydrate = false;

      for (let i = 0; i < curPages.length; i++) {
        const pg = curPages[i];
        const inWindow = i >= minKeep && i <= maxKeep;
        if (inWindow && isPageDehydrated(pg.id)) {
          idsToHydrate.push(pg.id);
        } else if (
          !inWindow &&
          !isPageDehydrated(pg.id) &&
          !pendingPageSavesRef.current.has(pg.id) &&
          pg.strokes &&
          pg.strokes.length > 0
        ) {
          needsDehydrate = true;
        }
      }

      if (idsToHydrate.length === 0 && !needsDehydrate) return;

      const hydratedStrokesById = new Map<string, InkStroke[]>();
      if (idsToHydrate.length > 0) {
        const loaded = await db.pageStrokes.bulkGet(idsToHydrate);
        if (cancelled) return;
        for (let idx = 0; idx < idsToHydrate.length; idx++) {
          const id = idsToHydrate[idx];
          const item = loaded[idx];
          hydratedStrokesById.set(id, item && Array.isArray(item.strokes) ? item.strokes : []);
        }
      }

      if (cancelled) return;
      const latestPages = pagesRef.current;
      let changed = false;
      const nextPages = latestPages.map((pg, idx) => {
        const inWindow = idx >= minKeep && idx <= maxKeep;
        if (inWindow) {
          if (hydratedStrokesById.has(pg.id) && isPageDehydrated(pg.id)) {
            const loadedStrokes = hydratedStrokesById.get(pg.id) || [];
            markPageHydrated(pg.id);
            changed = true;
            return {
              ...pg,
              strokes: loadedStrokes,
              strokeCount: loadedStrokes.length,
            };
          }
          return pg;
        }
        if (
          !isPageDehydrated(pg.id) &&
          !pendingPageSavesRef.current.has(pg.id) &&
          pg.strokes &&
          pg.strokes.length > 0
        ) {
          changed = true;
          return dehydratePageInMemory(pg);
        }
        return pg;
      });

      if (changed) {
        pagesRef.current = nextPages;
        setPages(nextPages);
      }
    };

    void syncWindowMemory();
    return () => {
      cancelled = true;
    };
  }, [activeNotebookId, activePageIndex, viewMode]);

  const activeNotebook = notebooks.find((n) => n.id === activeNotebookId) || null;
  activeNotebookRef.current = activeNotebook;
  const currentPage = pages[activePageIndex] || null;

  // API genérica blindada con targetPageId explícito para impedir corrupción cruzada entre páginas
  const handleCommitPageUpdate = useCallback(
    async (
      patch: Partial<NotebookPage>,
      _actionLabel?: string,
      skipHistory = false,
      explicitTargetPageId?: string,
      options?: CommitPageUpdateOptions
    ) => {
      const nbId = activeNotebookIdRef.current;
      const curPages = pagesRef.current;
      const targetPage = explicitTargetPageId
        ? curPages.find((p) => p.id === explicitTargetPageId)
        : curPages[activePageIndexRef.current];
      if (!targetPage || !nbId) return;

      const pageId = targetPage.id;
      const strokesModified = Object.prototype.hasOwnProperty.call(patch, 'strokes');

      if (!skipHistory) {
        pushPageSnapshot(pageId, {
          strokes: targetPage.strokes || [],
          images: targetPage.images || [],
          textBoxes: targetPage.textBoxes || [],
        });
      }

      if (strokesModified) {
        markPageHydrated(pageId);
      }

      const updatedPage: NotebookPage = {
        ...targetPage,
        ...patch,
        strokeCount: strokesModified
          ? (patch.strokes || []).length
          : (targetPage.strokeCount ?? (targetPage.strokes || []).length),
        updatedAt: Date.now(),
      };

      pagesRef.current = curPages.map((p) => (p.id === pageId ? updatedPage : p));
      setPages(pagesRef.current);

      schedulePendingPageSave(
        updatedPage,
        nbId,
        strokesModified,
        Boolean(options?.deferPersist)
      );
    },
    [pushPageSnapshot, schedulePendingPageSave]
  );

  // Punto 13: Atajos rapidos de una tecla (P/H/E/S/T/L, grosores 1/2/3, RePag/AvPag)
  useEffect(() => {
    const onShortcutKey = (e: KeyboardEvent) => {
      if (!activeNotebookIdRef.current) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          Boolean(target.closest('[role="dialog"]')))
      ) {
        return;
      }

      if (e.key === 'PageUp') {
        e.preventDefault();
        handleNavigateToPage(activePageIndexRef.current - 1);
        return;
      }
      if (e.key === 'PageDown') {
        e.preventDefault();
        handleNavigateToPage(activePageIndexRef.current + 1);
        return;
      }

      const lower = e.key.toLowerCase();
      if (lower === 'p') {
        e.preventDefault();
        const st = loadWritingToolState();
        saveWritingToolState({ ...st, activeSubTool: 'pen' });
        setActiveToolId('writing');
      } else if (lower === 'h') {
        e.preventDefault();
        const st = loadWritingToolState();
        saveWritingToolState({ ...st, activeSubTool: 'highlighter' });
        setActiveToolId('writing');
      } else if (lower === 'g') {
        e.preventDefault();
        setActiveToolId('geometry');
      } else if (lower === 'e') {
        e.preventDefault();
        setActiveToolId('eraser');
      } else if (lower === 's') {
        e.preventDefault();
        setActiveToolId('selection');
      } else if (lower === 't') {
        e.preventDefault();
        setActiveToolId('text');
      } else if (lower === 'l') {
        e.preventDefault();
        setActiveToolId('laser');
      } else if (lower === '1' || lower === '2' || lower === '3') {
        const slotIdx = Number(lower) - 1;
        if (activeToolId === 'geometry') {
          const gst = loadGeometryToolState();
          saveGeometryToolState({ ...gst, activeSlotIndex: slotIdx });
        } else {
          const st = loadWritingToolState();
          const sub = st.activeSubTool;
          saveWritingToolState({
            ...st,
            subTools: {
              ...st.subTools,
              [sub]: { ...st.subTools[sub], activeSlotIndex: slotIdx },
            },
          });
        }
      }
    };

    window.addEventListener('keydown', onShortcutKey);
    return () => window.removeEventListener('keydown', onShortcutKey);
  }, [handleNavigateToPage, activeToolId]);

  // Activar automáticamente la herramienta de Selección cuando se pega contenido interno con Ctrl+V desde otra herramienta
  useEffect(() => {
    const onGlobalInternalPaste = () => {
      setActiveToolId('selection');
    };
    window.addEventListener('tintel:context-paste-at', onGlobalInternalPaste);
    return () => window.removeEventListener('tintel:context-paste-at', onGlobalInternalPaste);
  }, []);

  // Escuchar accion "Limpiar pagina" desde el menu del Borrador con dialogo no bloqueante
  useEffect(() => {
    const onClearActivePage = () => {
      const target = pagesRef.current[activePageIndexRef.current];
      if (!target) return;
      const hasContent =
        (target.strokes && target.strokes.length > 0) ||
        (target.images && target.images.length > 0) ||
        (target.textBoxes && target.textBoxes.length > 0);
      if (!hasContent) {
        setExportToast('La página ya está vacía');
        setTimeout(() => setExportToast(null), 1800);
        return;
      }
      const targetId = target.id;
      setActiveDialog({
        kind: 'danger',
        title: 'Limpiar página',
        message:
          'Se eliminarán todos los trazos, imágenes y cuadros de texto de la página actual. Puedes revertir esta acción con Deshacer.',
        confirmLabel: 'Limpiar',
        cancelLabel: 'Cancelar',
        onConfirm: () => {
          void handleCommitPageUpdate(
            { strokes: [], images: [], textBoxes: [] },
            'Limpiar página',
            false,
            targetId
          );
        },
      });
    };
    window.addEventListener('tintel:clear-active-page', onClearActivePage);
    return () => window.removeEventListener('tintel:clear-active-page', onClearActivePage);
  }, [handleCommitPageUpdate]);

  // Actualizar Plantilla o Color de Papel en la Página Actual
  const handleUpdatePageStyle = async (
    patch: Partial<Pick<NotebookPage, 'template' | 'paperColor' | 'bookmarked'>>
  ) => {
    await flushPendingPageSaves();
    const curPages = pagesRef.current;
    const targetPage = curPages[activePageIndexRef.current];
    if (!targetPage) return;

    const now = Date.now();
    const updated: NotebookPage = {
      ...targetPage,
      ...patch,
      updatedAt: now,
    };
    const nextPages = curPages.map((p) => (p.id === targetPage.id ? updated : p));
    pagesRef.current = nextPages;
    setPages(nextPages);

    await db.pages.update(targetPage.id, { ...patch, updatedAt: now });
    if (activeNotebookIdRef.current) {
      await db.notebooks.update(activeNotebookIdRef.current, { updatedAt: now });
    }
  };

  // Cambiar Tamaño de Hoja de la Página Actual o de Todo el Cuaderno
  const handleChangePageSize = async (
    spec: PageSizeSpec,
    scope: 'page' | 'notebook' = 'page'
  ) => {
    await flushPendingPageSaves();
    const curPages = pagesRef.current;
    const targetPage = curPages[activePageIndexRef.current];
    if (!targetPage) return;

    const sizePatch = {
      pageWidth: spec.widthPx,
      pageHeight: spec.heightPx,
      pageWidthMm: spec.widthMm,
      pageHeightMm: spec.heightMm,
      pageSizePreset: spec.preset,
      pageOrientation: spec.orientation,
    };
    const now = Date.now();

    if (scope === 'page') {
      await handleCommitPageUpdate(sizePatch, 'Cambiar tamaño de hoja', false, targetPage.id);
      setExportToast('Tamaño de página actualizado');
      setTimeout(() => setExportToast(null), 2000);
      return;
    }

    const updatedPages = curPages.map((p) => ({
      ...p,
      ...sizePatch,
      updatedAt: now,
    }));
    pagesRef.current = updatedPages;
    setPages(updatedPages);

    if (activeNotebook) {
      const updatedNb: Notebook = {
        ...activeNotebook,
        defaultPageSize: spec,
        updatedAt: now,
      };
      setNotebooks((prev) => prev.map((n) => (n.id === activeNotebook.id ? updatedNb : n)));
      await db.transaction('rw', db.notebooks, db.pages, async () => {
        await db.notebooks.update(activeNotebook.id, {
          defaultPageSize: spec,
          updatedAt: now,
        });
        for (const p of updatedPages) {
          await db.pages.update(p.id, {
            ...sizePatch,
            updatedAt: now,
          });
        }
      });
    }
    setExportToast('Tamaño aplicado a todo el cuaderno');
    setTimeout(() => setExportToast(null), 2200);
  };

  // Agregar Nueva Página al Cuaderno Activo
  const handleAddPage = async () => {
    if (!activeNotebook || isAddingPageRef.current) return;
    isAddingPageRef.current = true;
    try {
      await flushPendingPageSaves();
      const curPages = pagesRef.current;
      const curPage = curPages[activePageIndexRef.current];
      const sizeSpec = pageToSizeSpec(curPage, activeNotebook);
      const newIndex = curPages.length;
      const now = Date.now();
      const newPage: NotebookPage = {
        id: `pg_${now}_${Math.random().toString(36).slice(2, 6)}`,
        notebookId: activeNotebook.id,
        index: newIndex,
        title: `Página ${newIndex + 1}`,
        template: curPage?.template || activeNotebook.defaultTemplate,
        paperColor: curPage?.paperColor || activeNotebook.defaultPaperColor,
        pageWidth: sizeSpec.widthPx,
        pageHeight: sizeSpec.heightPx,
        pageWidthMm: sizeSpec.widthMm,
        pageHeightMm: sizeSpec.heightMm,
        pageSizePreset: sizeSpec.preset,
        pageOrientation: sizeSpec.orientation,
        strokes: [],
        strokeCount: 0,
        images: [],
        bookmarked: false,
        updatedAt: now,
      };

      const nextPages = [...curPages, newPage];
      pagesRef.current = nextPages;
      setPages(nextPages);
      activePageIndexRef.current = newIndex;
      setActivePageIndex(newIndex);
      setScrollTargetToken((t) => t + 1);
      resetPan();

      await putPageWithStrokes(newPage);
      await db.notebooks.update(activeNotebook.id, {
        pageCount: nextPages.length,
        updatedAt: now,
      });
      await refreshLibrary();
      void flushDatabaseToDisk();
    } finally {
      isAddingPageRef.current = false;
    }
  };

  // Avanzar a la pagina siguiente o crear automaticamente una nueva si esta en la ultima pagina
  const handleNextPageOrCreate = () => {
    const curLen = pagesRef.current.length;
    if (curLen === 0) return;
    if (activePageIndexRef.current < curLen - 1) {
      handleNavigateToPage(activePageIndexRef.current + 1);
      return;
    }
    void handleAddPage();
  };

  // Duplicar Página
  const handleDuplicatePage = async (pageId: string) => {
    if (!activeNotebook) return;
    await flushPendingPageSaves();
    const curPages = pagesRef.current;
    const targetIndex = curPages.findIndex((p) => p.id === pageId);
    if (targetIndex === -1) return;
    const target = curPages[targetIndex];
    const fullSource = isPageDehydrated(pageId)
      ? (await getPageWithStrokes(pageId)) || target
      : target;
    const now = Date.now();
    const clonedStrokes = (fullSource.strokes || []).map((s, idx) => ({
      ...s,
      id: `st_${now}_${idx}_${Math.random().toString(36).slice(2, 8)}`,
    }));

    const newPage: NotebookPage = {
      ...fullSource,
      id: `pg_dup_${now}_${Math.random().toString(36).slice(2, 8)}`,
      index: targetIndex + 1,
      title: `${fullSource.title || `Página ${targetIndex + 1}`} (Copia)`,
      strokes: clonedStrokes,
      strokeCount: clonedStrokes.length,
      images: (fullSource.images || []).map((img, idx) => ({
        ...img,
        id: `img_dup_${now}_${idx}_${Math.random().toString(36).slice(2, 8)}`,
      })),
      textBoxes: (fullSource.textBoxes || []).map((tb, idx) => ({
        ...tb,
        id: `txt_dup_${now}_${idx}_${Math.random().toString(36).slice(2, 8)}`,
      })),
      updatedAt: now,
    };

    const shiftedPages = curPages.slice(targetIndex + 1).map((p) => ({
      ...p,
      index: p.index + 1,
      updatedAt: now,
    }));

    const updatedPages = [
      ...curPages.slice(0, targetIndex + 1),
      newPage,
      ...shiftedPages,
    ];

    pagesRef.current = updatedPages;
    setPages(updatedPages);
    activePageIndexRef.current = targetIndex + 1;
    setActivePageIndex(targetIndex + 1);
    setScrollTargetToken((t) => t + 1);
    resetPan();

    const { metaPage, strokesRecord } = splitPageForStorage(newPage);
    await db.transaction('rw', [db.notebooks, db.pages, db.pageStrokes], async () => {
      await db.pages.put(metaPage);
      if (strokesRecord.strokes.length > 0) {
        await db.pageStrokes.put(strokesRecord);
      }
      for (const sp of shiftedPages) {
        await db.pages.update(sp.id, { index: sp.index, updatedAt: now });
      }
      await db.notebooks.update(activeNotebook.id, {
        pageCount: updatedPages.length,
        updatedAt: now,
      });
    });
    await refreshLibrary();
    void flushDatabaseToDisk();
  };

  // Mover Página Arriba o Abajo en la Lista
  const handleMovePage = async (idx: number, direction: 'up' | 'down') => {
    const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= pagesRef.current.length) return;
    await handleReorderPages(idx, targetIdx);
  };

  // Reordenar Páginas mediante Arrastre (Drag & Drop) o Botones
  const handleReorderPages = async (fromIdx: number, toIdx: number) => {
    await flushPendingPageSaves();
    const curPages = pagesRef.current;
    if (
      fromIdx === toIdx ||
      fromIdx < 0 ||
      toIdx < 0 ||
      fromIdx >= curPages.length ||
      toIdx >= curPages.length
    ) {
      return;
    }

    const activePageId = curPages[activePageIndexRef.current]?.id;
    const updated = [...curPages];
    const [moved] = updated.splice(fromIdx, 1);
    updated.splice(toIdx, 0, moved);

    const now = Date.now();
    const changedPages: NotebookPage[] = [];
    const reindexed = updated.map((p, i) => {
      if (p.index === i) return p;
      const nextP = { ...p, index: i, updatedAt: now };
      changedPages.push(nextP);
      return nextP;
    });

    pagesRef.current = reindexed;
    setPages(reindexed);
    if (activePageId) {
      const nextActiveIdx = reindexed.findIndex((p) => p.id === activePageId);
      if (nextActiveIdx !== -1) {
        setActivePageIndex(nextActiveIdx);
      }
    }

    if (changedPages.length > 0) {
      await db.transaction('rw', db.pages, async () => {
        for (const cp of changedPages) {
          await db.pages.update(cp.id, { index: cp.index, updatedAt: now });
        }
      });
    }
    if (activeNotebook) {
      await db.notebooks.update(activeNotebook.id, { updatedAt: now });
    }
    void flushDatabaseToDisk();
  };

  // Abrir Menú Contextual Rápido con Clic Derecho sobre el Lienzo
  const handleSheetContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    const isCoarse =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches;
    if (lastPointerTypeRef.current === 'touch' || isCoarse) {
      e.preventDefault();
      return;
    }
    // Suprimir menu contextual si fue disparado por boton lateral del stylus en modo escritura
    if (lastPointerTypeRef.current === 'pen' && activeToolId === 'writing') {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    // Permitir menú contextual nativo (copiar/pegar/ortografía) al editar texto dentro de un textarea o input
    const targetEl = e.target as HTMLElement | null;
    if (
      targetEl &&
      (targetEl.tagName === 'TEXTAREA' ||
        targetEl.tagName === 'INPUT' ||
        targetEl.isContentEditable)
    ) {
      return;
    }

    e.preventDefault();
    e.stopPropagation();
    if (!currentPage) return;

    const sheetEl =
      document.querySelector('[data-active-page-sheet="true"]') ||
      document.querySelector('[data-page-sheet="true"]');
    const dims = resolvePageDimensions(currentPage);
    let pageX = dims.width / 2;
    let pageY = dims.height / 2;
    if (sheetEl) {
      const sRect = sheetEl.getBoundingClientRect();
      if (sRect.width > 0 && sRect.height > 0) {
        pageX = Math.max(
          0,
          Math.min(dims.width, ((e.clientX - sRect.left) / sRect.width) * dims.width)
        );
        pageY = Math.max(
          0,
          Math.min(dims.height, ((e.clientY - sRect.top) / sRect.height) * dims.height)
        );
      }
    }

    const hit = findSingleItemAtPoint(
      currentPage.strokes || [],
      currentPage.images || [],
      currentPage.textBoxes || [],
      { x: pageX, y: pageY }
    );

    setCanvasContextMenu({
      clientX: e.clientX,
      clientY: e.clientY,
      pageX: Math.round(pageX),
      pageY: Math.round(pageY),
      hitStrokeIds: hit.strokeIds,
      hitImageIds: hit.imageIds,
      hitTextIds: hit.textIds,
    });
  };

  // Leer e insertar una imagen del portapapeles del sistema operativo en la posición del clic derecho
  const pasteExternalClipboardImageAt = async (pageX: number, pageY: number) => {
    try {
      if (navigator.clipboard && navigator.clipboard.read) {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const imgType = item.types.find((t) => t.startsWith('image/'));
          if (imgType) {
            const blob = await item.getType(imgType);
            window.dispatchEvent(
              new CustomEvent('tintel:paste-external-image', {
                detail: { blob, x: pageX, y: pageY },
              })
            );
            return;
          }
        }
      }
      setExportToast('No hay imagen en el portapapeles (usa Ctrl+V)');
      setTimeout(() => setExportToast(null), 2400);
    } catch {
      setExportToast('Usa Ctrl+V para pegar imágenes del portapapeles del sistema');
      setTimeout(() => setExportToast(null), 2400);
    }
  };

  // Acción del Menú Contextual: Pegar en las coordenadas exactas del clic derecho
  const handleContextPasteHere = async () => {
    if (!canvasContextMenu) return;
    const { pageX, pageY } = canvasContextMenu;
    setCanvasContextMenu(null);

    if (getSelectionClipboard()) {
      setActiveToolId('selection');
      window.setTimeout(() => {
        window.dispatchEvent(
          new CustomEvent('tintel:context-paste-at', {
            detail: { x: pageX, y: pageY },
          })
        );
      }, 25);
      return;
    }

    await pasteExternalClipboardImageAt(pageX, pageY);
  };

  // Acción directa del Menú Contextual: Pegar imagen externa del portapapeles sin ser bloqueada por selecciones internas
  const handleContextPasteExternalImageHere = async () => {
    if (!canvasContextMenu) return;
    const { pageX, pageY } = canvasContextMenu;
    setCanvasContextMenu(null);
    await pasteExternalClipboardImageAt(pageX, pageY);
  };

  // Acción del Menú Contextual: Insertar Cuadro de Texto en las coordenadas del clic derecho
  const handleContextInsertTextHere = () => {
    if (!canvasContextMenu || !currentPage) return;
    const { pageX, pageY } = canvasContextMenu;
    setCanvasContextMenu(null);

    const dims = resolvePageDimensions(currentPage);
    const style = loadTextToolStyle();
    const newBox: PageTextBox = {
      id: `txt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      x: Math.max(16, Math.min(dims.width - 220, pageX - 60)),
      y: Math.max(16, Math.min(dims.height - 90, pageY - 24)),
      width: 220,
      height: 76,
      text: 'Nuevo texto',
      fontSize: style.fontSize || 24,
      fontFamily: style.fontFamily || 'Inter, system-ui, sans-serif',
      color: style.color || '#1e293b',
      bold: style.bold,
      italic: style.italic,
      underline: style.underline,
      alignment: style.alignment,
      createdAt: Date.now(),
    };

    handleCommitPageUpdate(
      {
        textBoxes: [...(currentPage.textBoxes || []), newBox],
      },
      'Insertar cuadro de texto',
      false,
      currentPage.id
    );
    setActiveToolId('text');
  };

  // Acción del Menú Contextual sobre el elemento bajo el cursor (Seleccionar, Copiar, Duplicar, Traer al frente, Enviar al fondo, Eliminar)
  const handleContextItemAction = (
    action:
      | 'select'
      | 'copy'
      | 'duplicate'
      | 'delete'
      | 'bring-to-front'
      | 'send-to-back'
  ) => {
    if (!canvasContextMenu) return;
    const { hitStrokeIds, hitImageIds, hitTextIds } = canvasContextMenu;
    setCanvasContextMenu(null);
    setActiveToolId('selection');

    window.setTimeout(() => {
      window.dispatchEvent(
        new CustomEvent('tintel:context-selection-action', {
          detail: {
            action,
            strokeIds: hitStrokeIds,
            imageIds: hitImageIds,
            textIds: hitTextIds,
          },
        })
      );
    }, 25);
  };

  // Alternar Marcador de Página
  const handleToggleBookmark = async (pageId: string) => {
    await flushPendingPageSaves();
    const curPages = pagesRef.current;
    const target = curPages.find((p) => p.id === pageId);
    if (!target) return;
    const now = Date.now();
    const updated = curPages.map((p) =>
      p.id === pageId ? { ...p, bookmarked: !p.bookmarked, updatedAt: now } : p
    );
    pagesRef.current = updated;
    setPages(updated);
    await db.pages.update(pageId, { bookmarked: !target.bookmarked, updatedAt: now });
    if (activeNotebook) {
      await db.notebooks.update(activeNotebook.id, { updatedAt: now });
    }
  };

  // Eliminar Página del Cuaderno Activo
  const handleDeletePage = async (pageId: string) => {
    if (!activeNotebook || pagesRef.current.length <= 1) return;
    // Cancelar cualquier guardado diferido de la página que se elimina para evitar su resurrección en IndexedDB
    cancelPendingPageSave(pageId);
    await flushPendingPageSaves();

    const curPages = pagesRef.current;
    const deletedIdx = curPages.findIndex((p) => p.id === pageId);
    const now = Date.now();
    const changedPages: NotebookPage[] = [];
    const remaining = curPages
      .filter((p) => p.id !== pageId)
      .map((p, idx) => {
        if (p.index === idx) return p;
        const nextP = { ...p, index: idx };
        changedPages.push(nextP);
        return nextP;
      });

    // Purgar historial Undo/Redo de la página eliminada para liberar memoria
    clearPageHistory(pageId);

    pagesRef.current = remaining;
    setPages(remaining);
    setActivePageIndex((prev) => {
      if (deletedIdx !== -1 && deletedIdx < prev) {
        return Math.max(0, prev - 1);
      }
      return Math.min(prev, remaining.length - 1);
    });
    resetPan();

    await db.transaction('rw', [db.pages, db.pageStrokes, db.pageThumbnails, db.notebooks], async () => {
      await db.pages.delete(pageId);
      await db.pageStrokes.delete(pageId);
      await db.pageThumbnails.delete(pageId);
      if (changedPages.length > 0) {
        for (const cp of changedPages) {
          await db.pages.update(cp.id, { index: cp.index });
        }
      }
      await db.notebooks.update(activeNotebook.id, {
        pageCount: remaining.length,
        updatedAt: now,
      });
    });
    invalidatePageThumbnail(pageId);
    await refreshLibrary();
    void flushDatabaseToDisk();
  };

  // Importar Documento PDF como Cuaderno Nuevo (streaming WebP 0.88 directo a assets sin Base64 en RAM)
  const handleImportPdf = async (file: File) => {
    try {
      setIsImportingPdf(true);
      setImportProgress(null);
      const { importPdfDocumentStreaming } = await import('./engine/pdfImport');
      const imported = await importPdfDocumentStreaming(
        file,
        PAGE_WIDTH,
        PAGE_HEIGHT,
        (current, total) => setImportProgress({ current, total })
      );

      if (!imported.pages || imported.pages.length === 0) {
        throw new Error('El documento PDF no contiene páginas renderizables.');
      }

      const now = Date.now();
      const cleanTitle = file.name.replace(/\.pdf$/i, '');
      const nbId = `nb_pdf_${now}`;

      const newNb: Notebook = {
        id: nbId,
        folderId: activeFolderId || folders[0]?.id || null,
        title: cleanTitle,
        coverColor: '#0f766e',
        coverPattern: 'classic',
        defaultTemplate: 'blank',
        defaultPaperColor: 'white',
        sourcePdfName: file.name,
        sourcePdfAssetId: imported.sourcePdfAssetId,
        pdfOutline: imported.outline.length > 0 ? imported.outline : undefined,
        favorite: false,
        createdAt: now,
        updatedAt: now,
        pageCount: imported.pages.length,
      };

      const newPages: NotebookPage[] = imported.pages.map((pg, idx) => ({
        id: `pg_${now}_${idx + 1}`,
        notebookId: nbId,
        index: idx,
        title: `Pág. ${pg.pageNumber}`,
        template: 'blank',
        paperColor: 'white',
        pdfBackground: pg.dataUrl,
        pdfBackgroundAssetId: pg.assetId,
        pdfPageNumber: pg.pageNumber,
        strokes: [],
        strokeCount: 0,
        images: [],
        bookmarked: false,
        updatedAt: now,
      }));

      await db.transaction('rw', db.notebooks, db.pages, async () => {
        await db.notebooks.add(newNb);
        await db.pages.bulkAdd(newPages);
      });

      await refreshLibrary();
      await handleOpenNotebook(nbId);
    } catch (err) {
      console.error('Error al importar PDF:', err);
      setActiveDialog({
        kind: 'alert',
        title: 'Error al importar PDF',
        message: 'Hubo un error al procesar el archivo PDF. Asegúrate de que sea un documento válido.',
      });
    } finally {
      setIsImportingPdf(false);
      setImportProgress(null);
    }
  };

  // Exportar Cuaderno Completo a PDF (vectorial por defecto o imagen aplanada como respaldo)
  const handleExportPdf = async (mode: 'vector' | 'raster' = 'vector') => {
    if (!activeNotebook || pages.length === 0) return;
    try {
      setIsExporting(true);
      await flushPendingPageSaves();
      const fullPages = await getNotebookPagesWithStrokes(activeNotebook.id);
      const exportPages = fullPages.length > 0 ? fullPages : pages;
      const label = mode === 'vector' ? 'PDF vectorial' : 'PDF imagen';
      setExportToast(`Generando ${label} (0/${exportPages.length})...`);
      const dims = resolvePageDimensions(exportPages[0]);
      const { exportNotebookToPdf } = await import('./engine/pdfExport');
      await exportNotebookToPdf(
        activeNotebook.title,
        exportPages,
        dims.width,
        dims.height,
        (current, total) => setExportToast(`Generando ${label} (${current}/${total})...`),
        mode,
        activeNotebook.sourcePdfAssetId
      );
      setExportToast(`Cuaderno exportado a ${label} con éxito`);
      setTimeout(() => setExportToast(null), 2500);
    } catch (err) {
      console.error('Error al exportar PDF:', err);
      setExportToast(null);
      setActiveDialog({
        kind: 'alert',
        title: 'Error al exportar PDF',
        message: 'No se pudo exportar el cuaderno a PDF.',
      });
    } finally {
      setIsExporting(false);
    }
  };

  // Exportar Página Actual como PNG (sin cargar motores PDF pesados)
  const handleExportPng = async () => {
    if (!activeNotebook || !currentPage) return;
    try {
      setIsExporting(true);
      await flushPendingPageSaves();
      setExportToast('Generando imagen de alta resolución...');
      const pageToRender = isPageDehydrated(currentPage.id)
        ? (await getPageWithStrokes(currentPage.id)) || currentPage
        : currentPage;
      const dims = resolvePageDimensions(pageToRender);
      const { exportPageToPng } = await import('./engine/pngExport');
      await exportPageToPng(
        pageToRender,
        dims.width,
        dims.height,
        `${activeNotebook.title}_Pagina_${activePageIndex + 1}`
      );
      setExportToast('Página exportada a PNG con éxito');
      setTimeout(() => setExportToast(null), 2500);
    } catch (err) {
      console.error('Error al exportar PNG:', err);
      setExportToast(null);
      setActiveDialog({
        kind: 'alert',
        title: 'Error al exportar imagen',
        message: 'No se pudo exportar la página a PNG.',
      });
    } finally {
      setIsExporting(false);
    }
  };

  // Exportar Cuaderno Individual Autocontenido (.tintelbook)
  const handleExportSingleNotebook = async () => {
    if (!activeNotebook) return;
    try {
      setIsExporting(true);
      await flushPendingPageSaves();
      setExportToast('Empaquetando cuaderno (.tintelbook)...');
      const { exportSingleNotebook } = await import('./utils/backupManager');
      const result = await exportSingleNotebook(activeNotebook.id);
      setExportToast(`Cuaderno exportado (${result.stats.pages} págs.)`);
      setTimeout(() => setExportToast(null), 2500);
    } catch (err) {
      console.error('Error al exportar cuaderno:', err);
      setExportToast(null);
      setActiveDialog({
        kind: 'alert',
        title: 'Error al exportar cuaderno',
        message: 'No se pudo exportar la copia individual del cuaderno.',
      });
    } finally {
      setIsExporting(false);
    }
  };

  // Punto 12: Insertar un Elemento reutilizable en el centro visible actual y dejarlo seleccionado (como Pegar)
  const handleInsertReusableElement = useCallback(
    (el: ReusableElement) => {
      const curPage = pagesRef.current[activePageIndexRef.current];
      if (!curPage) return;
      const now = Date.now();
      const destCenter = getVisiblePageCenter(el.width, el.height);
      const offsetX = Math.round(destCenter.x - el.width / 2);
      const offsetY = Math.round(destCenter.y - el.height / 2);

      const newStrokeIds: string[] = [];
      const newImageIds: string[] = [];
      const newTextIds: string[] = [];

      const clonedStrokes = el.strokes.map((s, idx) => {
        const id = `el_st_${now}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
        newStrokeIds.push(id);
        return {
          ...s,
          id,
          points: s.points.map((p) => ({ ...p, x: p.x + offsetX, y: p.y + offsetY })),
          shapePoints: s.shapePoints?.map((p) => ({ x: p.x + offsetX, y: p.y + offsetY })),
          bbox: {
            minX: s.bbox.minX + offsetX,
            minY: s.bbox.minY + offsetY,
            maxX: s.bbox.maxX + offsetX,
            maxY: s.bbox.maxY + offsetY,
          },
          createdAt: now,
        };
      });
      const clonedImages = el.images.map((img, idx) => {
        const id = `el_img_${now}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
        newImageIds.push(id);
        return {
          ...img,
          id,
          x: img.x + offsetX,
          y: img.y + offsetY,
          createdAt: now,
        };
      });
      const clonedText = el.textBoxes.map((tb, idx) => {
        const id = `el_txt_${now}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
        newTextIds.push(id);
        return {
          ...tb,
          id,
          x: tb.x + offsetX,
          y: tb.y + offsetY,
          createdAt: now,
        };
      });

      void handleCommitPageUpdate(
        {
          strokes: [...(curPage.strokes || []), ...clonedStrokes],
          images: [...(curPage.images || []), ...clonedImages],
          textBoxes: [...(curPage.textBoxes || []), ...clonedText],
        },
        'Insertar elemento reutilizable',
        false,
        curPage.id
      );

      // Activar la herramienta de Seleccion y dejar el elemento recien insertado seleccionado para mover/escalar/rotar
      setActiveToolId('selection');
      window.requestAnimationFrame(() => {
        window.dispatchEvent(
          new CustomEvent('tintel:context-selection-action', {
            detail: {
              action: 'select',
              strokeIds: newStrokeIds,
              imageIds: newImageIds,
              textIds: newTextIds,
            },
          })
        );
      });
    },
    [handleCommitPageUpdate]
  );

  // Crear Nuevo Cuaderno desde la Biblioteca
  const handleCreateNotebook = async (params: {
    title: string;
    folderId?: string | null;
    coverColor: string;
    coverPattern: Notebook['coverPattern'];
    defaultTemplate: PaperTemplate;
    defaultPaperColor: PaperColor;
    defaultPageSize?: PageSizeSpec;
  }) => {
    const now = Date.now();
    const nbId = `nb_${now}`;
    const resolvedFolderId =
      params.folderId !== undefined ? params.folderId : activeFolderId || null;
    const sizeSpec = params.defaultPageSize || buildPageSizeSpec('a4', 'portrait');
    const newNb: Notebook = {
      id: nbId,
      folderId: resolvedFolderId,
      title: params.title,
      coverColor: params.coverColor,
      coverPattern: params.coverPattern,
      defaultTemplate: params.defaultTemplate,
      defaultPaperColor: params.defaultPaperColor,
      defaultPageSize: sizeSpec,
      favorite: false,
      createdAt: now,
      updatedAt: now,
      pageCount: 1,
    };

    const firstPage: NotebookPage = {
      id: `pg_${now}_1`,
      notebookId: nbId,
      index: 0,
      title: 'Página 1',
      template: params.defaultTemplate,
      paperColor: params.defaultPaperColor,
      pageWidth: sizeSpec.widthPx,
      pageHeight: sizeSpec.heightPx,
      pageWidthMm: sizeSpec.widthMm,
      pageHeightMm: sizeSpec.heightMm,
      pageSizePreset: sizeSpec.preset,
      pageOrientation: sizeSpec.orientation,
      strokes: [],
      strokeCount: 0,
      images: [],
      bookmarked: false,
      updatedAt: now,
    };

    await db.notebooks.add(newNb);
    await putPageWithStrokes(firstPage);
    await refreshLibrary();
    await handleOpenNotebook(nbId);
  };

  const handleUpdateNotebook = async (
    notebookId: string,
    patch: Partial<Pick<Notebook, 'title' | 'folderId' | 'coverColor' | 'coverPattern'>>
  ) => {
    await db.notebooks.update(notebookId, {
      ...patch,
      updatedAt: Date.now(),
    });
    await refreshLibrary();
  };

  const handleRenameFolder = async (folderId: string, newName: string) => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    await db.folders.update(folderId, { name: trimmed, updatedAt: Date.now() });
    await refreshLibrary();
  };

  const handleToggleFavorite = async (notebookId: string) => {
    const target = notebooks.find((n) => n.id === notebookId);
    if (!target) return;
    await db.notebooks.update(notebookId, {
      favorite: !target.favorite,
      updatedAt: Date.now(),
    });
    await refreshLibrary();
  };

  const handleDeleteNotebook = async (notebookId: string) => {
    const now = Date.now();
    await db.notebooks.update(notebookId, {
      deleted: true,
      deletedAt: now,
      updatedAt: now,
    });
    await refreshLibrary();
  };

  const handleRestoreNotebook = async (notebookId: string) => {
    await db.notebooks.update(notebookId, {
      deleted: false,
      deletedAt: undefined,
      updatedAt: Date.now(),
    });
    await refreshLibrary();
  };

  const handlePermanentDeleteNotebook = async (notebookId: string) => {
    await db.transaction('rw', [db.notebooks, db.pages, db.pageStrokes, db.pageThumbnails], async () => {
      await deleteNotebookPagesWithStrokes(notebookId);
      await db.notebooks.delete(notebookId);
    });
    await refreshLibrary();
  };

  const handleEmptyTrash = async () => {
    const trashItems = notebooks.filter((n) => n.deleted);
    if (trashItems.length === 0) return;
    await db.transaction('rw', [db.notebooks, db.pages, db.pageStrokes, db.pageThumbnails], async () => {
      for (const nb of trashItems) {
        await deleteNotebookPagesWithStrokes(nb.id);
        await db.notebooks.delete(nb.id);
      }
    });
    await refreshLibrary();
  };

  const handleCreateFolder = async (name: string, color: string) => {
    const newFolder: Folder = {
      id: `fld_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name,
      color,
      createdAt: Date.now(),
    };
    await db.folders.add(newFolder);
    await refreshLibrary();
  };

  const handleDeleteFolder = async (folderId: string) => {
    const now = Date.now();
    await db.transaction('rw', db.folders, db.notebooks, async () => {
      await db.folders.delete(folderId);
      const affected = await db.notebooks.where('folderId').equals(folderId).toArray();
      for (const nb of affected) {
        await db.notebooks.update(nb.id, { folderId: null, updatedAt: now });
      }
    });
    if (activeFolderId === folderId) {
      setActiveFolderId(null);
    }
    await refreshLibrary();
  };

  const isInNotebookView = Boolean(activeNotebookId && activeNotebook && currentPage);
  const { hasHiddenDesktopTitleBar, isNativeFullscreen, titleBarColors } = useDesktopTitleBar({
    appTheme,
    customThemeConfig,
    isFullscreen,
    isInNotebookView,
    onNativeFullscreenChange: setIsFullscreen,
  });

  useEffect(() => {
    if (splashMinElapsed) return;
    const timer = window.setTimeout(() => setSplashMinElapsed(true), 260);
    return () => window.clearTimeout(timer);
  }, [splashMinElapsed]);

  if (!isReady || !splashMinElapsed) {
    return (
      <div className="h-screen w-screen bg-[var(--gf-bg)] text-[var(--gf-text)] flex flex-col overflow-hidden select-none">
        {hasHiddenDesktopTitleBar && !isNativeFullscreen && (
          <>
            <div
              className="shrink-0 w-full tintel-drag-region select-none relative z-30"
              style={{
                height: 'max(30px, env(titlebar-area-height, 30px))',
                backgroundColor: titleBarColors.color,
              }}
            />
            <div className="h-px w-full shrink-0 bg-[var(--gf-border)] relative z-30" />
          </>
        )}
        <div className="flex-1 flex flex-col items-center justify-center gap-4">
          <div className="gf-splash-logo flex flex-col items-center gap-3">
            <img
              src="/app-icon-256.png"
              alt="Tintel"
              className="w-16 h-16 drop-shadow-xl"
            />
            <div className="text-center">
              <div className="text-base font-bold tracking-tight text-[var(--gf-text)]">
                Tintel
              </div>
              <div className="text-[11px] text-[var(--gf-text-muted)] mt-0.5">
                Cuadernos y Notas Digitales
              </div>
            </div>
          </div>
          <div className="w-36 h-1 rounded-full bg-[var(--gf-border)] overflow-hidden">
            <div className="w-1/2 h-full rounded-full bg-[var(--gf-accent)] gf-splash-bar" />
          </div>
        </div>
      </div>
    );
  }

  const currentTheme = getThemeConfig(appTheme || 'dark', customThemeConfig);
  const currentHistory = currentPage ? historyByPage[currentPage.id] : undefined;
  const canUndo = Boolean(currentHistory && currentHistory.past.length > 0);
  const canRedo = Boolean(currentHistory && currentHistory.future.length > 0);

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[var(--gf-bg)] text-[var(--gf-text)]">
      {hasHiddenDesktopTitleBar && !isNativeFullscreen && (
        <>
          <div
            className="shrink-0 w-full tintel-drag-region select-none relative z-30 transition-colors"
            style={{
              height: 'max(30px, env(titlebar-area-height, 30px))',
              backgroundColor: titleBarColors.color,
            }}
          />
          <div className="h-px w-full shrink-0 bg-[var(--gf-border)] relative z-30" />
        </>
      )}

      {/* Notificación Flotante en Esquina Inferior Derecha */}
      {exportToast && (
        <div className="fixed bottom-5 right-5 z-50 pointer-events-none flex items-center gap-2.5 px-4 py-2.5 rounded-2xl bg-[var(--gf-surface)] border border-[var(--gf-accent-border)] text-[var(--gf-text)] text-xs font-semibold shadow-2xl bn-toast-in">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{exportToast}</span>
        </div>
      )}

      <div
        key={isInNotebookView ? `nb_${activeNotebookId}` : 'library'}
        className="flex-1 min-h-0 relative overflow-hidden gf-view-enter"
      >
      {!activeNotebookId || !activeNotebook || !currentPage ? (
        <LibraryView
          folders={folders}
          notebooks={notebooks}
          activeFolderId={activeFolderId}
          searchQuery={searchQuery}
          appTheme={appTheme}
          customConfig={customThemeConfig}
          onOpenThemeModal={() => setShowThemeModal(true)}
          onOpenDialog={setActiveDialog}
          onSelectFolder={setActiveFolderId}
          onSearchChange={setSearchQuery}
          onOpenNotebook={handleOpenNotebook}
          onCreateNotebook={handleCreateNotebook}
          onUpdateNotebook={handleUpdateNotebook}
          onToggleFavorite={handleToggleFavorite}
          onDeleteNotebook={handleDeleteNotebook}
          onRestoreNotebook={handleRestoreNotebook}
          onPermanentDeleteNotebook={handlePermanentDeleteNotebook}
          onEmptyTrash={handleEmptyTrash}
          onCreateFolder={handleCreateFolder}
          onRenameFolder={handleRenameFolder}
          onDeleteFolder={handleDeleteFolder}
          onImportPdf={handleImportPdf}
          isImportingPdf={isImportingPdf}
          importProgress={importProgress}
          onRefreshLibrary={refreshLibrary}
        />
      ) : (
        <div
          className={`flex flex-col h-full w-full overflow-hidden ${currentTheme.workspaceBg} transition-colors`}
        >
          {/* Botón Flotante para Salir de Modo Lectura / Pantalla Completa */}
          {isFullscreen && (
            <div
              className="fixed right-4 z-50 flex items-center gap-2 gf-view-enter"
              style={{ top: 'calc(var(--tintel-titlebar-h, 0px) + 12px)' }}
            >
              <button
                type="button"
                onClick={() => setIsFullscreen(false)}
                className="flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[var(--gf-surface)] hover:bg-[var(--gf-surface-hover)] text-[var(--gf-text)] border border-[var(--gf-border-strong)] shadow-2xl text-xs font-semibold transition cursor-pointer"
                title="Salir de pantalla completa (F11 o Esc)"
              >
                <Minimize2 className="w-4 h-4 text-[var(--gf-accent)]" />
                <span>Salir de Modo Lectura (Esc)</span>
              </button>
            </div>
          )}

          {/* Barra Superior con Ranura Modular para Menús Independientes de Herramientas */}
          {!isFullscreen && (
            <EditorToolbar
              notebookId={activeNotebook.id}
              notebookTitle={activeNotebook.title}
              pageIndex={activePageIndex}
              totalPages={pages.length}
              zoom={zoom}
              onZoomChange={setZoom}
              onResetZoom={() => {
                setZoom(1.0);
                resetPan();
              }}
              onBackToLibrary={async () => {
                await flushPendingPageSaves();
                await flushDatabaseToDisk();
                await refreshLibrary();
                clearDehydratedPages();
                clearWritingRenderCaches();
                pagesRef.current = [];
                setPages([]);
                clearHistory();
                setActiveNotebookId(null);
                cloudSyncManager.notifyEnteredLibrary();
              }}
              showPageSidebar={showPageSidebar}
              onTogglePageSidebar={() => setShowPageSidebar((v) => !v)}
              paperTemplate={currentPage.template}
              paperColor={currentPage.paperColor}
              pageSize={pageToSizeSpec(currentPage, activeNotebook)}
              onChangeTemplate={(tpl) => handleUpdatePageStyle({ template: tpl })}
              onChangePaperColor={(clr) => handleUpdatePageStyle({ paperColor: clr })}
              onChangePageSize={handleChangePageSize}
              appTheme={appTheme}
              customConfig={customThemeConfig}
              onOpenThemeModal={() => setShowThemeModal(true)}
              isFullscreen={isFullscreen}
              onToggleFullscreen={() => setIsFullscreen((v) => !v)}
              onSelectPageIndex={handleNavigateToPage}
              onNextPageOrCreate={handleNextPageOrCreate}
              canUndo={canUndo}
              canRedo={canRedo}
              onUndo={handleUndo}
              onRedo={handleRedo}
              onInsertImageFile={(file) => {
                window.dispatchEvent(
                  new CustomEvent('tintel:paste-external-image', { detail: { blob: file } })
                );
              }}
              onOpenCameraCapture={() => void handleOpenCameraForCurrentPage()}
              stylusOnlyMode={stylusOnlyMode}
              onToggleStylusOnly={handleToggleStylusOnly}
              onExportPdf={handleExportPdf}
              onExportPng={handleExportPng}
              onExportNotebook={handleExportSingleNotebook}
              isExporting={isExporting}
              viewMode={viewMode}
              onChangeViewMode={handleChangeViewMode}
              onInsertElement={handleInsertReusableElement}
              toolMenus={
                <>
                  <WritingToolMenu
                    isActive={activeToolId === 'writing'}
                    onToggle={() =>
                      setActiveToolId((prev) => (prev === 'writing' ? null : 'writing'))
                    }
                  />
                  <GeometryToolMenu
                    isActive={activeToolId === 'geometry'}
                    onToggle={() =>
                      setActiveToolId((prev) => (prev === 'geometry' ? null : 'geometry'))
                    }
                  />
                  <EraserToolMenu
                    isActive={activeToolId === 'eraser'}
                    onToggle={() =>
                      setActiveToolId((prev) => (prev === 'eraser' ? null : 'eraser'))
                    }
                  />
                  <SelectionToolMenu
                    isActive={activeToolId === 'selection'}
                    onToggle={() =>
                      setActiveToolId((prev) => (prev === 'selection' ? null : 'selection'))
                    }
                  />
                  <TextToolMenu
                    isActive={activeToolId === 'text'}
                    onToggle={() =>
                      setActiveToolId((prev) => (prev === 'text' ? null : 'text'))
                    }
                  />
                  <LaserToolMenu
                    isActive={activeToolId === 'laser'}
                    onToggle={() =>
                      setActiveToolId((prev) => (prev === 'laser' ? null : 'laser'))
                    }
                  />
                </>
              }
            />
          )}

          {/* Área de Trabajo Principal: Barra Lateral de Páginas + Visor de Hoja */}
          <div className="flex flex-1 min-h-0 overflow-hidden relative">
            {!isFullscreen && showPageSidebar && (
              <>
                <div
                  onClick={() => setShowPageSidebar(false)}
                  className="fixed inset-0 z-30 bg-black/50 lg:hidden"
                />
                <aside
                  className={`fixed inset-y-0 left-0 z-40 lg:static lg:z-auto w-64 border-r ${currentTheme.notebookSidebarBorder} ${currentTheme.notebookSidebarBg} ${currentTheme.notebookSidebarText} flex flex-col overflow-hidden select-none backdrop-blur-xl transition-colors bn-sidebar-in`}
                >
                {/* Punto 20: Cabecera fija dentro del panel de gestión de páginas */}
                <div
                  className={`shrink-0 p-3 pb-2.5 border-b ${currentTheme.notebookSidebarBorder} space-y-2.5`}
                >
                  <div className="flex items-center justify-between px-1">
                    <span className="text-[11px] font-semibold uppercase tracking-wider opacity-60">
                      Páginas ({pages.length})
                    </span>
                    <button
                      type="button"
                      onClick={handleAddPage}
                      className="p-1 rounded-lg bg-[var(--gf-accent-soft)] hover:bg-[var(--gf-accent-border)] text-[var(--gf-accent)] transition cursor-pointer"
                      title="Nueva página en blanco"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Punto 10: Pestanas de Barra Lateral (Paginas / Marcadores / Indice PDF) */}
                  <div className="grid grid-cols-2 gap-1 text-[11px] font-medium">
                    <button
                      type="button"
                      onClick={() => setSidebarTab('pages')}
                      className={`py-1 rounded-lg transition cursor-pointer ${
                        sidebarTab === 'pages'
                          ? 'bg-[var(--gf-accent-soft)] text-[var(--gf-accent)] font-semibold border border-[var(--gf-accent-border)]'
                          : 'text-[var(--gf-text-muted)] hover:text-[var(--gf-text)] hover:bg-[var(--gf-surface-hover)]'
                      }`}
                    >
                      Paginas
                    </button>
                    <button
                      type="button"
                      onClick={() => setSidebarTab('bookmarks')}
                      className={`py-1 rounded-lg transition cursor-pointer ${
                        sidebarTab === 'bookmarks'
                          ? 'bg-rose-500/20 text-rose-400 font-semibold border border-rose-500/35'
                          : 'text-[var(--gf-text-muted)] hover:text-[var(--gf-text)] hover:bg-[var(--gf-surface-hover)]'
                      }`}
                    >
                      Marcadores ({pages.filter((p) => p.bookmarked).length})
                    </button>
                    {activeNotebook.pdfOutline && activeNotebook.pdfOutline.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setSidebarTab('outline')}
                        className={`col-span-2 py-1 rounded-lg transition cursor-pointer ${
                          sidebarTab === 'outline'
                            ? 'bg-emerald-500/20 text-emerald-400 font-semibold border border-emerald-500/35'
                            : 'text-[var(--gf-text-muted)] hover:text-[var(--gf-text)] hover:bg-[var(--gf-surface-hover)]'
                        }`}
                      >
                        Indice PDF ({activeNotebook.pdfOutline.length})
                      </button>
                    )}
                  </div>
                </div>

                {/* Lista desplazable virtualizada para soportar cuadernos de cientos de paginas sin inflar el DOM */}
                {sidebarTab === 'outline' && activeNotebook.pdfOutline ? (
                  <div className="flex-1 min-h-0 overflow-y-auto p-3 pt-2.5 space-y-1">
                    {activeNotebook.pdfOutline.map((item, oi) => (
                      <button
                        key={`${item.pageNumber}_${oi}`}
                        type="button"
                        onClick={() =>
                          handleNavigateToPage(
                            Math.max(0, Math.min(pages.length - 1, item.pageNumber - 1))
                          )
                        }
                        style={{ paddingLeft: `${8 + item.level * 12}px` }}
                        className="w-full text-left pr-2 py-1.5 rounded-lg text-xs hover:bg-[var(--gf-surface-hover)] transition flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <span className="truncate opacity-90">{item.title}</span>
                        <span className="text-[10px] opacity-55 tabular-nums shrink-0">
                          {item.pageNumber}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <VirtualizedPageSidebarList
                    items={pages
                      .map((pg, idx) => ({ pg, idx }))
                      .filter(({ pg }) => sidebarTab !== 'bookmarks' || Boolean(pg.bookmarked))}
                    totalPages={pages.length}
                    activePageIndex={activePageIndex}
                    draggedPageIdx={draggedPageIdx}
                    dragOverPageIdx={dragOverPageIdx}
                    currentTheme={currentTheme}
                    onNavigateToPage={handleNavigateToPage}
                    onToggleBookmark={(id) => void handleToggleBookmark(id)}
                    onMovePage={(idx, dir) => void handleMovePage(idx, dir)}
                    onDuplicatePage={(id) => void handleDuplicatePage(id)}
                    onDeletePage={(id) => void handleDeletePage(id)}
                    onReorderPages={(fromIdx, toIdx) => void handleReorderPages(fromIdx, toIdx)}
                    onDragStartPage={(idx) => setDraggedPageIdx(idx)}
                    onDragOverPage={(idx) => {
                      if (dragOverPageIdx !== idx) setDragOverPageIdx(idx);
                    }}
                    onDragLeavePage={(idx) => {
                      if (dragOverPageIdx === idx) setDragOverPageIdx(null);
                    }}
                    onDragEndPage={() => {
                      setDraggedPageIdx(null);
                      setDragOverPageIdx(null);
                    }}
                  />
                )}
                </aside>
              </>
            )}

            {/* Visor de Hoja con Capas Modulares Independientes */}
            <InkCanvas
              pages={pages}
              activePageIndex={activePageIndex}
              onSelectPageIndex={handleNavigateToPage}
              zoom={zoom}
              viewMode={viewMode}
              panResetToken={panResetToken}
              scrollTargetToken={scrollTargetToken}
              onZoomChange={setZoom}
              onUndo={handleUndo}
              onRedo={handleRedo}
              stylusOnlyMode={stylusOnlyMode}
              activeToolId={activeToolId}
              appTheme={appTheme}
              customConfig={customThemeConfig}
              onSheetContextMenu={handleSheetContextMenu}
              toolLayers={
                <>
                  <ImageInteractionLayer
                    page={currentPage}
                    activeToolId={activeToolId}
                    zoom={zoom}
                    onDeactivateTool={() => setActiveToolId(null)}
                    onCommitPageUpdate={handleCommitPageUpdate}
                    onShowToast={(msg) => {
                      setExportToast(msg);
                      setTimeout(() => setExportToast(null), 2200);
                    }}
                  />
                  <WritingToolLayer
                    page={currentPage}
                    isActive={activeToolId === 'writing'}
                    isReadMode={activeToolId === null}
                    zoom={zoom}
                    stylusOnlyMode={stylusOnlyMode}
                    onCommitPageUpdate={handleCommitPageUpdate}
                  />
                  <GeometryToolLayer
                    page={currentPage}
                    isActive={activeToolId === 'geometry'}
                    zoom={zoom}
                    stylusOnlyMode={stylusOnlyMode}
                    onCommitPageUpdate={handleCommitPageUpdate}
                  />
                  <EraserToolLayer
                    page={currentPage}
                    isActive={activeToolId === 'eraser'}
                    zoom={zoom}
                    stylusOnlyMode={stylusOnlyMode}
                    onCommitPageUpdate={handleCommitPageUpdate}
                  />
                  <SelectionToolLayer
                    page={currentPage}
                    isActive={activeToolId === 'selection'}
                    zoom={zoom}
                    onCommitPageUpdate={handleCommitPageUpdate}
                  />
                  <TextToolLayer
                    page={currentPage}
                    activeToolId={activeToolId}
                    zoom={zoom}
                    onCommitPageUpdate={handleCommitPageUpdate}
                  />
                  <LaserToolLayer
                    page={currentPage}
                    isActive={activeToolId === 'laser'}
                    zoom={zoom}
                  />
                </>
              }
            />

            {/* Menú Contextual Rápido con Clic Derecho en el Lienzo */}
            {canvasContextMenu && (
              <div
                onPointerDown={() => setCanvasContextMenu(null)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setCanvasContextMenu(null);
                }}
                className="fixed inset-0 z-50"
              >
                <div
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => e.stopPropagation()}
                  className="fixed w-56 rounded-2xl bg-[var(--gf-surface)] text-[var(--gf-text)] border border-[var(--gf-border-strong)] shadow-2xl p-1.5 text-xs select-none bn-popover-in"
                  style={{
                    left: Math.min(window.innerWidth - 236, Math.max(12, canvasContextMenu.clientX)),
                    top: Math.min(window.innerHeight - 310, Math.max(12, canvasContextMenu.clientY)),
                  }}
                >
                  <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--gf-text-muted)]">
                    <span>Acciones en Hoja</span>
                  </div>

                  <button
                    type="button"
                    onClick={handleContextPasteHere}
                    className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-xl hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <ClipboardPaste className="w-3.5 h-3.5 text-[var(--gf-accent)]" />
                      <span>{getSelectionClipboard() ? 'Pegar selección aquí' : 'Pegar aquí'}</span>
                    </span>
                    <span className="text-[10px] text-[var(--gf-text-muted)] bn-kbd-hint">Ctrl+V</span>
                  </button>

                  {getSelectionClipboard() && (
                    <button
                      type="button"
                      onClick={handleContextPasteExternalImageHere}
                      className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-xl hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                    >
                      <span className="flex items-center gap-2">
                        <ClipboardPaste className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Pegar imagen externa</span>
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleContextInsertTextHere}
                    className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-xl hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <Type className="w-3.5 h-3.5 text-violet-400" />
                      <span>Insertar texto aquí</span>
                    </span>
                  </button>

                  {(canvasContextMenu.hitStrokeIds.length > 0 ||
                    canvasContextMenu.hitImageIds.length > 0 ||
                    canvasContextMenu.hitTextIds.length > 0) && (
                    <>
                      <div className="my-1 border-t border-[var(--gf-border)]" />
                      <div className="px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--gf-accent)]">
                        Elemento bajo cursor
                      </div>
                      <button
                        type="button"
                        onClick={() => handleContextItemAction('select')}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-xl hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                      >
                        <Lasso className="w-3.5 h-3.5 text-[var(--gf-accent)]" />
                        <span>Seleccionar elemento</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleContextItemAction('copy')}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-xl hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5 text-[var(--gf-accent)]" />
                        <span>Copiar elemento</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleContextItemAction('duplicate')}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-xl hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                      >
                        <CopyPlus className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Duplicar elemento</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleContextItemAction('bring-to-front')}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-xl hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                      >
                        <ArrowUpToLine className="w-3.5 h-3.5 text-violet-400" />
                        <span>Traer al frente</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleContextItemAction('send-to-back')}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-xl hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                      >
                        <ArrowDownToLine className="w-3.5 h-3.5 text-amber-400" />
                        <span>Enviar al fondo</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleContextItemAction('delete')}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-xl hover:bg-rose-500/20 text-rose-400 transition cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Eliminar elemento</span>
                      </button>
                    </>
                  )}

                  <div className="my-1 border-t border-[var(--gf-border)]" />
                  <div className="px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--gf-text-muted)]">
                    Herramientas Rápidas
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setActiveToolId('selection');
                      setCanvasContextMenu(null);
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-xl hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                  >
                    <Lasso className="w-3.5 h-3.5 text-amber-400" />
                    <span>Herramienta Selección</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setActiveToolId('writing');
                      setCanvasContextMenu(null);
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-xl hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                  >
                    <PenTool className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Herramienta Escritura</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setActiveToolId('eraser');
                      setCanvasContextMenu(null);
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-xl hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                  >
                    <Eraser className="w-3.5 h-3.5 text-rose-400" />
                    <span>Herramienta Borrador</span>
                  </button>

                  {((currentPage.strokes && currentPage.strokes.length > 0) ||
                    (currentPage.images && currentPage.images.length > 0) ||
                    (currentPage.textBoxes && currentPage.textBoxes.length > 0)) && (
                    <>
                      <div className="my-1 border-t border-[var(--gf-border)]" />
                      <button
                        type="button"
                        onClick={() => {
                          setCanvasContextMenu(null);
                          handleCommitPageUpdate(
                            { strokes: [], images: [], textBoxes: [] },
                            'Limpiar página',
                            false,
                            currentPage.id
                          );
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-xl hover:bg-rose-500/20 text-rose-400 transition cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Limpiar página (Ctrl+Z deshace)</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      </div>

      {/* Modal de Captura desde Cámara y Recorte Previo a Inserción */}
      <CameraCaptureModal
        isOpen={showCameraCaptureModal}
        onClose={() => setShowCameraCaptureModal(false)}
        onCaptured={(dataUrl, natW, natH) => {
          setShowCameraCaptureModal(false);
          openCapturedCameraDataUrl(dataUrl, natW, natH);
        }}
      />

      <ImageCropModal
        image={pendingCameraImage}
        onClose={() => setPendingCameraImage(null)}
        onApplyCrop={async (croppedDataUrl, newWidth, newHeight, croppedAssetId) => {
          const pending = pendingCameraImage;
          setPendingCameraImage(null);
          const curPg = pagesRef.current[activePageIndexRef.current];
          if (!curPg || !pending) return;

          const dims = resolvePageDimensions(curPg, activeNotebook);
          const origAssetId = pending.dataUrl
            ? (await saveDataUrlToAssets(pending.dataUrl)) || undefined
            : undefined;
          const finalAssetId =
            croppedAssetId || (await saveDataUrlToAssets(croppedDataUrl)) || undefined;
          const center = getVisiblePageCenter(newWidth, newHeight, dims.width, dims.height);

          const newImg: PageImage = {
            id: `img_cam_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            dataUrl: finalAssetId ? '' : croppedDataUrl,
            assetId: finalAssetId,
            originalDataUrl: origAssetId ? '' : pending.dataUrl,
            originalAssetId: origAssetId,
            x: Math.round(center.x - newWidth / 2),
            y: Math.round(center.y - newHeight / 2),
            width: Math.max(24, Math.round(newWidth)),
            height: Math.max(24, Math.round(newHeight)),
            createdAt: Date.now(),
          };

          handleCommitPageUpdate(
            { images: [...(curPg.images || []), newImg] },
            'Insertar foto de cámara',
            false,
            curPg.id
          );
        }}
      />

      {/* Modal de Temas Visuales y Personalización */}
      <ThemeModal
        isOpen={showThemeModal}
        onClose={() => setShowThemeModal(false)}
        appTheme={appTheme}
        onSelectTheme={handleSelectTheme}
        customConfig={customThemeConfig}
        onUpdateCustomConfig={handleUpdateCustomConfig}
      />

      {/* Modal Unificado de Confirmaciones y Avisos */}
      <AppDialogModal
        dialog={activeDialog}
        onClose={() => setActiveDialog(null)}
        appTheme={appTheme}
        customConfig={customThemeConfig}
      />
    </div>
  );
}

export default App;
