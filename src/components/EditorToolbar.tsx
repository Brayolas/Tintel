import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Camera,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Download,
  FileImage,
  FileSpreadsheet,
  FolderInput,
  Grid,
  GripVertical,
  ImagePlus,
  Layers,
  Maximize2,
  Minimize2,
  Palette,
  PenTool,
  Pencil,
  Redo2,
  Rows3,
  SlidersHorizontal,
  Square,
  Sticker,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import {
  PAPER_TEMPLATE_LABELS,
  type AppTheme,
  type CanvasViewMode,
  type CustomThemeConfig,
  type PageOrientation,
  type PageSizePreset,
  type PageSizeSpec,
  type PaperColor,
  type PaperTemplate,
  type ReusableElement,
} from '../types/tintel';
import {
  buildPageSizeSpec,
  clampCustomMm,
  formatPageSizeSummary,
} from '../utils/pageSizes';
import { db } from '../db/database';
import { getThemeConfig } from '../utils/themeStyles';
import { ZoomMenu } from '../tools/zoom/ZoomMenu';
import { CloudSyncToolbarBadge } from './CloudSyncPanel';

export interface EditorToolbarLayoutState {
  headerBottom: number;
  centerX: string;
  isDesktopLg: boolean;
}

export const EditorToolbarLayoutContext = React.createContext<EditorToolbarLayoutState>({
  headerBottom: 82,
  centerX: '50%',
  isDesktopLg: true,
});

function persistCustomPaperColor(hex: string): void {
  try {
    localStorage.setItem('tintel_custom_paper_color_v1', hex);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('tintel:custom-paper-color-updated'));
    }
  } catch {}
}

export interface EditorToolbarProps {
  notebookId?: string;
  notebookTitle: string;
  pageIndex: number;
  totalPages: number;
  zoom: number;
  onZoomChange: (nextZoom: number) => void;
  onResetZoom: () => void;
  onBackToLibrary: () => void;
  showPageSidebar: boolean;
  onTogglePageSidebar: () => void;
  paperTemplate: PaperTemplate;
  paperColor: PaperColor;
  pageSize?: PageSizeSpec;
  onChangeTemplate: (template: PaperTemplate) => void;
  onChangePaperColor: (color: PaperColor) => void;
  onChangePageSize?: (spec: PageSizeSpec, scope: 'page' | 'notebook') => void;
  appTheme?: AppTheme;
  customConfig?: CustomThemeConfig;
  onOpenThemeModal?: () => void;
  isFullscreen?: boolean;
  onToggleFullscreen?: () => void;
  onSelectPageIndex?: (idx: number) => void;
  onNextPageOrCreate?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  onInsertImageFile?: (file: File) => void;
  onOpenCameraCapture?: () => void;
  stylusOnlyMode?: boolean;
  onToggleStylusOnly?: () => void;
  onExportPdf?: (mode?: 'vector' | 'raster') => void;
  onExportPng?: () => void;
  onExportNotebook?: () => void;
  isExporting?: boolean;
  viewMode?: CanvasViewMode;
  onChangeViewMode?: (mode: CanvasViewMode) => void;
  onInsertElement?: (el: ReusableElement) => void;
  /** Contenedor central para montar los menús independientes de cada herramienta */
  toolMenus?: React.ReactNode;
}

export const EditorToolbar: React.FC<EditorToolbarProps> = ({
  notebookId,
  notebookTitle,
  pageIndex,
  totalPages,
  zoom,
  onZoomChange,
  onResetZoom,
  onBackToLibrary,
  showPageSidebar,
  onTogglePageSidebar,
  paperTemplate,
  paperColor,
  pageSize,
  onChangeTemplate,
  onChangePaperColor,
  onChangePageSize,
  appTheme = 'dark',
  customConfig,
  onOpenThemeModal,
  isFullscreen = false,
  onToggleFullscreen,
  onSelectPageIndex,
  onNextPageOrCreate,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  onInsertImageFile,
  onOpenCameraCapture,
  stylusOnlyMode = false,
  onToggleStylusOnly,
  onExportPdf,
  onExportPng,
  onExportNotebook,
  isExporting = false,
  viewMode = 'single',
  onChangeViewMode,
  onInsertElement,
  toolMenus,
}) => {
  const theme = getThemeConfig(appTheme, customConfig);
  const [showExportPopover, setShowExportPopover] = useState(false);
  const [showImageMenuPopover, setShowImageMenuPopover] = useState(false);
  const [showPaperPopover, setShowPaperPopover] = useState(false);
  const [showViewPopover, setShowViewPopover] = useState(false);
  const [showElementsPopover, setShowElementsPopover] = useState(false);
  const [savedElements, setSavedElements] = useState<ReusableElement[]>([]);
  const [notebookTitlesMap, setNotebookTitlesMap] = useState<Record<string, string>>({});
  const [expandedElementGroups, setExpandedElementGroups] = useState<Record<string, boolean>>({});
  const [movingElementId, setMovingElementId] = useState<string | null>(null);
  const [newGroupNameInput, setNewGroupNameInput] = useState('');
  const [editingElementId, setEditingElementId] = useState<string | null>(null);
  const [editingElementName, setEditingElementName] = useState('');
  const [isEditingElements, setIsEditingElements] = useState(false);
  const [draggedElementId, setDraggedElementId] = useState<string | null>(null);
  const [dragOverElementId, setDragOverElementId] = useState<string | null>(null);
  const elementDragRef = useRef<{
    elementId: string;
    groupKey: string;
    items: ReusableElement[];
  } | null>(null);
  const dragOverElementIdRef = useRef<string | null>(null);
  const elementDragCleanupRef = useRef<(() => void) | null>(null);
  const [showCustomPaperPicker, setShowCustomPaperPicker] = useState(false);
  const [customPaperColor, setCustomPaperColor] = useState<string>(() => {
    try {
      const saved = localStorage.getItem('tintel_custom_paper_color_v1');
      if (saved && /^#[0-9a-fA-F]{6}$/.test(saved)) return saved;
    } catch {}
    return '#f0fdf4';
  });
  const [draftSizePreset, setDraftSizePreset] = useState<PageSizePreset>(
    () => pageSize?.preset || 'a4'
  );
  const [draftOrientation, setDraftOrientation] = useState<PageOrientation>(
    () => pageSize?.orientation || 'portrait'
  );
  const [draftCustomWidthCm, setDraftCustomWidthCm] = useState<string>(() =>
    String(Math.round(((pageSize?.widthMm || 210) / 10) * 10) / 10)
  );
  const [draftCustomHeightCm, setDraftCustomHeightCm] = useState<string>(() =>
    String(Math.round(((pageSize?.heightMm || 297) / 10) * 10) / 10)
  );

  useEffect(() => {
    if (!showPaperPopover || !pageSize) return;
    setDraftSizePreset(pageSize.preset);
    setDraftOrientation(pageSize.orientation);
    setDraftCustomWidthCm(String(Math.round((pageSize.widthMm / 10) * 10) / 10));
    setDraftCustomHeightCm(String(Math.round((pageSize.heightMm / 10) * 10) / 10));
  }, [showPaperPopover, pageSize]);
  const [customPaperInput, setCustomPaperInput] = useState<string>(() => {
    try {
      const saved = localStorage.getItem('tintel_custom_paper_color_v1');
      if (saved && /^#[0-9a-fA-F]{6}$/.test(saved)) return saved;
    } catch {}
    return '#f0fdf4';
  });
  const paperMenuRef = useRef<HTMLDivElement>(null);
  const imageMenuRef = useRef<HTMLDivElement>(null);
  const exportMenuRef = useRef<HTMLDivElement>(null);
  const viewMenuRef = useRef<HTMLDivElement>(null);
  const elementsMenuRef = useRef<HTMLDivElement>(null);
  const insertImageInputRef = useRef<HTMLInputElement>(null);
  const headerRef = useRef<HTMLElement | null>(null);
  const customPaperDebounceRef = useRef<number | null>(null);
  const pendingCustomPaperHexRef = useRef<string | null>(null);
  const [toolbarLayout, setToolbarLayout] = useState<EditorToolbarLayoutState>(() => {
    const isDesktopLg = typeof window !== 'undefined' ? window.innerWidth >= 1024 : true;
    return {
      headerBottom: 82,
      centerX: isDesktopLg && showPageSidebar ? 'calc(50% + 128px)' : '50%',
      isDesktopLg,
    };
  });

  const cancelPendingCustomPaperDebounce = useCallback(() => {
    if (customPaperDebounceRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(customPaperDebounceRef.current);
      customPaperDebounceRef.current = null;
    }
    pendingCustomPaperHexRef.current = null;
  }, []);

  const flushPendingCustomPaperColor = useCallback(() => {
    if (customPaperDebounceRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(customPaperDebounceRef.current);
      customPaperDebounceRef.current = null;
    }
    const pendingHex = pendingCustomPaperHexRef.current;
    if (!pendingHex) return;
    pendingCustomPaperHexRef.current = null;
    persistCustomPaperColor(pendingHex);
    onChangePaperColor(pendingHex);
  }, [onChangePaperColor]);

  useEffect(() => {
    const onSettingsSynced = () => {
      try {
        const saved = localStorage.getItem('tintel_custom_paper_color_v1');
        if (saved && /^#[0-9a-fA-F]{6}$/.test(saved)) {
          setCustomPaperColor(saved);
          setCustomPaperInput(saved);
        }
      } catch {}
    };
    window.addEventListener('tintel:settings-synced', onSettingsSynced);
    return () => {
      window.removeEventListener('tintel:settings-synced', onSettingsSynced);
      flushPendingCustomPaperColor();
    };
  }, [flushPendingCustomPaperColor]);

  useEffect(() => {
    if (!showPaperPopover || !showCustomPaperPicker) {
      flushPendingCustomPaperColor();
    }
  }, [showPaperPopover, showCustomPaperPicker, flushPendingCustomPaperColor]);

  useLayoutEffect(() => {
    const measure = () => {
      const rect = headerRef.current?.getBoundingClientRect();
      const headerBottom = rect && rect.bottom > 0 ? Math.round(rect.bottom) : 82;
      const isDesktopLg = typeof window !== 'undefined' ? window.innerWidth >= 1024 : true;
      const centerX = isDesktopLg && showPageSidebar ? 'calc(50% + 128px)' : '50%';
      setToolbarLayout((prev) =>
        prev.headerBottom === headerBottom &&
        prev.centerX === centerX &&
        prev.isDesktopLg === isDesktopLg
          ? prev
          : { headerBottom, centerX, isDesktopLg }
      );
    };
    measure();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && headerRef.current) {
      observer = new ResizeObserver(measure);
      observer.observe(headerRef.current);
    }
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [showPageSidebar]);

  const resolveElementGroup = (
    el: ReusableElement,
    nbMap: Record<string, string>
  ): { key: string; label: string } => {
    if (el.notebookId && nbMap[el.notebookId]) {
      return { key: el.notebookId, label: nbMap[el.notebookId] };
    }
    const g = (el.groupName || '').trim();
    if (g && g !== 'General') {
      return { key: `custom:${g}`, label: g };
    }
    return { key: '__general__', label: 'General' };
  };

  useEffect(() => {
    setExpandedElementGroups(notebookId ? { [notebookId]: true } : {});
  }, [notebookId]);

  useEffect(() => {
    const handleElementsUpdated = (ev?: Event) => {
      const detail = (
        ev as CustomEvent<{ editId?: string; editName?: string } | undefined> | undefined
      )?.detail;
      Promise.all([
        db.elements.orderBy('createdAt').reverse().toArray(),
        db.notebooks.toArray(),
      ])
        .then(([list, nbs]) => {
          const nbMap: Record<string, string> = {};
          for (const nb of nbs) {
            if (!nb.deleted) {
              nbMap[nb.id] = nb.title;
            }
          }
          setNotebookTitlesMap(nbMap);
          setSavedElements(list);
          if (detail?.editId) {
            const targetEl = list.find((item) => item.id === detail.editId);
            if (targetEl) {
              const grp = resolveElementGroup(targetEl, nbMap);
              setExpandedElementGroups((prev) => ({ ...prev, [grp.key]: true }));
            }
            setShowElementsPopover(true);
            setIsEditingElements(true);
            setShowViewPopover(false);
            setShowPaperPopover(false);
            setShowExportPopover(false);
            setEditingElementId(detail.editId);
            setEditingElementName(detail.editName || '');
          }
        })
        .catch(() => {});
    };
    handleElementsUpdated();
    window.addEventListener('tintel:elements-updated', handleElementsUpdated);
    return () => window.removeEventListener('tintel:elements-updated', handleElementsUpdated);
  }, []);

  useEffect(() => {
    if (!showElementsPopover) {
      elementDragCleanupRef.current?.();
      elementDragCleanupRef.current = null;
      elementDragRef.current = null;
      dragOverElementIdRef.current = null;
      setIsEditingElements(false);
      setEditingElementId(null);
      setMovingElementId(null);
      setDraggedElementId(null);
      setDragOverElementId(null);
    }
  }, [showElementsPopover]);

  useEffect(() => {
    return () => {
      elementDragCleanupRef.current?.();
      elementDragCleanupRef.current = null;
    };
  }, []);

  // Cerrar todos los popovers de la barra superior cuando una capsula flotante abre su propio menu
  useEffect(() => {
    const closeAllToolbarPopovers = () => {
      setShowPaperPopover(false);
      setShowImageMenuPopover(false);
      setShowExportPopover(false);
      setShowViewPopover(false);
      setShowElementsPopover(false);
    };
    window.addEventListener('tintel:close-toolbar-popovers', closeAllToolbarPopovers);
    return () => window.removeEventListener('tintel:close-toolbar-popovers', closeAllToolbarPopovers);
  }, []);

  // Cerrar cada menú desplegable de forma independiente al hacer clic fuera de su propio contenedor
  useEffect(() => {
    const handleClickOutside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (paperMenuRef.current && !paperMenuRef.current.contains(target)) {
        setShowPaperPopover(false);
      }
      if (imageMenuRef.current && !imageMenuRef.current.contains(target)) {
        setShowImageMenuPopover(false);
      }
      if (exportMenuRef.current && !exportMenuRef.current.contains(target)) {
        setShowExportPopover(false);
      }
      if (viewMenuRef.current && !viewMenuRef.current.contains(target)) {
        setShowViewPopover(false);
      }
      if (elementsMenuRef.current && !elementsMenuRef.current.contains(target)) {
        setShowElementsPopover(false);
      }
    };
    window.addEventListener('pointerdown', handleClickOutside);
    return () => window.removeEventListener('pointerdown', handleClickOutside);
  }, []);

  return (
    <div
      className="relative z-50 select-none"
      onMouseDown={(e) => {
        const t = e.target as HTMLElement | null;
        if (
          t &&
          t.tagName !== 'INPUT' &&
          t.tagName !== 'TEXTAREA' &&
          t.tagName !== 'SELECT'
        ) {
          e.preventDefault();
        }
      }}
      style={
        {
          '--tintel-toolbar-center-x': showPageSidebar ? 'calc(50% + 128px)' : '50%',
        } as React.CSSProperties
      }
    >
      <header
        ref={headerRef}
        className={`relative min-h-[52px] lg:h-[52px] ${theme.toolbarBg} border-b ${theme.toolbarBorder} px-2 sm:px-3 py-1 lg:py-0 flex flex-wrap lg:flex-nowrap items-center justify-between gap-y-1 ${theme.toolbarText} shadow-md transition-colors`}
      >
        {/* Sección Izquierda: Biblioteca, Miniaturas, Título, Navegación, Undo/Redo, Imagen y Solo Stylus */}
        <div className="flex items-center gap-1 sm:gap-1.5 min-w-0">
          <button
            type="button"
            onClick={onBackToLibrary}
            className={`p-1.5 rounded-lg opacity-80 hover:opacity-100 ${theme.toolbarButtonHover} transition cursor-pointer shrink-0`}
            title="Volver a la biblioteca"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>

          <button
            type="button"
            onClick={onTogglePageSidebar}
            className={`p-1.5 rounded-lg transition cursor-pointer shrink-0 ${
              showPageSidebar
                ? `${theme.toolbarActivePill} ${theme.toolbarActivePillText}`
                : `opacity-80 hover:opacity-100 ${theme.toolbarButtonHover}`
            }`}
            title="Miniaturas de páginas"
          >
            <Grid className="w-4 h-4" />
          </button>

          <span className="hidden xl:inline font-semibold text-sm tracking-tight truncate max-w-[140px]">
            {notebookTitle}
          </span>

          <div className="flex items-center gap-0.5 ml-0.5 sm:ml-1 shrink-0">
            {onSelectPageIndex && (
              <button
                type="button"
                disabled={pageIndex <= 0}
                onClick={() => onSelectPageIndex(pageIndex - 1)}
                className={`p-1 rounded-md opacity-70 hover:opacity-100 ${theme.toolbarButtonHover} disabled:opacity-20 cursor-pointer disabled:cursor-not-allowed transition`}
                title="Página anterior (RePág)"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
            )}
            <span className="text-xs opacity-75 font-medium px-1 select-none tabular-nums">
              {pageIndex + 1} / {totalPages}
            </span>
            {(onNextPageOrCreate || onSelectPageIndex) && (
              <button
                type="button"
                disabled={!onNextPageOrCreate && pageIndex >= totalPages - 1}
                onClick={() => {
                  if (onNextPageOrCreate) {
                    onNextPageOrCreate();
                  } else if (onSelectPageIndex) {
                    onSelectPageIndex(pageIndex + 1);
                  }
                }}
                className={`p-1 rounded-md opacity-70 hover:opacity-100 ${theme.toolbarButtonHover} disabled:opacity-20 cursor-pointer disabled:cursor-not-allowed transition`}
                title={
                  onNextPageOrCreate && pageIndex >= totalPages - 1
                    ? 'Crear nueva página'
                    : 'Página siguiente (AvPág)'
                }
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {(onUndo || onRedo) && (
            <div className="flex items-center gap-0.5 pl-1 ml-0.5 border-l border-[var(--gf-border)] shrink-0">
              {onUndo && (
                <button
                  type="button"
                  disabled={!canUndo}
                  onClick={onUndo}
                  className={`p-1.5 rounded-lg opacity-80 hover:opacity-100 ${theme.toolbarButtonHover} disabled:opacity-25 cursor-pointer disabled:cursor-not-allowed transition`}
                  title="Deshacer (Ctrl+Z)"
                  aria-label="Deshacer"
                >
                  <Undo2 className="w-4 h-4" />
                </button>
              )}
              {onRedo && (
                <button
                  type="button"
                  disabled={!canRedo}
                  onClick={onRedo}
                  className={`p-1.5 rounded-lg opacity-80 hover:opacity-100 ${theme.toolbarButtonHover} disabled:opacity-25 cursor-pointer disabled:cursor-not-allowed transition`}
                  title="Rehacer (Ctrl+Y)"
                  aria-label="Rehacer"
                >
                  <Redo2 className="w-4 h-4" />
                </button>
              )}
            </div>
          )}

          {(onInsertImageFile || onOpenCameraCapture) && (
            <div ref={imageMenuRef} className="relative shrink-0">
              {onInsertImageFile && (
                <input
                  ref={insertImageInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      onInsertImageFile(file);
                      e.target.value = '';
                    }
                  }}
                />
              )}
              <button
                type="button"
                onClick={() => {
                  if (onOpenCameraCapture) {
                    const nextOpen = !showImageMenuPopover;
                    if (nextOpen) {
                      window.dispatchEvent(new CustomEvent('tintel:close-tool-popovers'));
                    }
                    setShowImageMenuPopover(nextOpen);
                    setShowPaperPopover(false);
                    setShowExportPopover(false);
                    setShowViewPopover(false);
                    setShowElementsPopover(false);
                  } else {
                    insertImageInputRef.current?.click();
                  }
                }}
                className={`p-1.5 rounded-lg opacity-80 hover:opacity-100 ${theme.toolbarButtonHover} transition cursor-pointer shrink-0 flex items-center gap-0.5`}
                title="Insertar imagen"
                aria-label="Insertar imagen"
              >
                <ImagePlus className="w-4 h-4 text-emerald-400" />
                {onOpenCameraCapture && <ChevronDown className="w-3 h-3 opacity-65" />}
              </button>

              {showImageMenuPopover && onOpenCameraCapture && (
                <div
                  className={`absolute left-0 top-[calc(100%+8px)] w-48 p-1.5 rounded-2xl ${theme.modalBg} border ${theme.modalBorder} shadow-2xl z-50 space-y-1 text-xs bn-popover-in`}
                >
                  {onInsertImageFile && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowImageMenuPopover(false);
                        insertImageInputRef.current?.click();
                      }}
                      className="w-full flex items-center gap-2 px-3 py-2 rounded-xl hover:bg-[var(--gf-surface-hover)] transition cursor-pointer font-medium text-left"
                    >
                      <FileImage className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <span>Desde archivo...</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setShowImageMenuPopover(false);
                      onOpenCameraCapture();
                    }}
                    className="w-full flex items-center gap-2 px-3 py-2 rounded-xl hover:bg-[var(--gf-surface-hover)] transition cursor-pointer font-medium text-left"
                  >
                    <Camera className="w-3.5 h-3.5 text-[var(--gf-accent)] shrink-0" />
                    <span>Tomar foto (Cámara)</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {onToggleStylusOnly && (
            <button
              type="button"
              onClick={onToggleStylusOnly}
              className={`p-1.5 rounded-lg transition cursor-pointer shrink-0 ${
                stylusOnlyMode
                  ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/50 shadow-sm'
                  : `opacity-75 hover:opacity-100 ${theme.toolbarButtonHover}`
              }`}
              title={
                stylusOnlyMode
                  ? 'Modo Solo Stylus activo (1 dedo desplaza la hoja)'
                  : 'Activar modo Solo Stylus'
              }
              aria-label="Modo Solo Stylus"
              aria-pressed={stylusOnlyMode}
            >
              <PenTool className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Sección Central: Contenedor Modular Centrado Exactamente con Respecto a la Hoja */}
        {toolMenus && (
          <div
            className="order-3 lg:order-none w-full lg:w-auto lg:absolute lg:-translate-x-1/2 flex items-center justify-center gap-1 sm:gap-1.5 px-2 pt-1 lg:pt-0 border-t border-[var(--gf-border)] lg:border-t-0 overflow-x-auto lg:overflow-visible transition-[left] duration-200"
            style={{
              left: showPageSidebar ? 'calc(50% + 128px)' : '50%',
            }}
          >
            <EditorToolbarLayoutContext.Provider value={toolbarLayout}>
              {toolMenus}
            </EditorToolbarLayoutContext.Provider>
          </div>
        )}

        {/* Sección Derecha: Elementos, Vista, Zoom, Plantilla de Papel, Exportar, Temas y Pantalla Completa */}
        <div className="flex items-center gap-1.5">
          {/* Punto 12: Colección de Elementos Reutilizables */}
          {onInsertElement && (
            <div ref={elementsMenuRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  const nextOpen = !showElementsPopover;
                  if (nextOpen) {
                    window.dispatchEvent(new CustomEvent('tintel:close-tool-popovers'));
                    setExpandedElementGroups(notebookId ? { [notebookId]: true } : {});
                    setMovingElementId(null);
                  }
                  setShowElementsPopover(nextOpen);
                  setShowImageMenuPopover(false);
                  setShowViewPopover(false);
                  setShowPaperPopover(false);
                  setShowExportPopover(false);
                }}
                className={`p-1.5 rounded-lg opacity-80 hover:opacity-100 ${theme.toolbarButtonHover} transition cursor-pointer`}
                title="Elementos reutilizables (stickers / fórmulas)"
              >
                <Sticker className="w-4 h-4 text-[var(--gf-accent)]" />
              </button>

              {showElementsPopover && (
                <div
                  className={`absolute right-0 top-[calc(100%+8px)] ${
                    isEditingElements ? 'w-80' : 'w-72'
                  } max-w-[calc(100vw-24px)] p-3 rounded-2xl ${theme.modalBg} border ${theme.modalBorder} shadow-2xl z-50 space-y-2 text-xs bn-popover-in`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider opacity-60">
                      Elementos ({savedElements.length})
                    </span>
                    {savedElements.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setIsEditingElements((prev) => {
                            const next = !prev;
                            if (!next) {
                              setEditingElementId(null);
                              setMovingElementId(null);
                              setDraggedElementId(null);
                              setDragOverElementId(null);
                            }
                            return next;
                          });
                        }}
                        className={`flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-semibold transition cursor-pointer ${
                          isEditingElements
                            ? 'bg-[var(--gf-accent)] text-[var(--gf-accent-fg)]'
                            : 'bg-[var(--gf-surface-elevated)] hover:bg-[var(--gf-surface-hover)] text-[var(--gf-text-secondary)] hover:text-[var(--gf-text)] border border-[var(--gf-border)]'
                        }`}
                        title={
                          isEditingElements
                            ? 'Finalizar organizacion'
                            : 'Organizar, reordenar o editar elementos'
                        }
                      >
                        {isEditingElements ? (
                          <>
                            <Check className="w-3 h-3" />
                            <span>Listo</span>
                          </>
                        ) : (
                          <>
                            <SlidersHorizontal className="w-3 h-3" />
                            <span>Organizar</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                  {savedElements.length === 0 ? (
                    <p className="text-[11px] opacity-60 leading-snug py-2">
                      Usa la herramienta Seleccion (Lazo) y pulsa <strong>Elemento</strong> para guardar formulas o diagramas reutilizables.
                    </p>
                  ) : (
                    (() => {
                      const buckets = new Map<
                        string,
                        { key: string; label: string; isCurrent: boolean; items: ReusableElement[] }
                      >();
                      for (const el of savedElements) {
                        const grp = resolveElementGroup(el, notebookTitlesMap);
                        let bucket = buckets.get(grp.key);
                        if (!bucket) {
                          bucket = {
                            key: grp.key,
                            label: grp.label,
                            isCurrent: Boolean(notebookId && grp.key === notebookId),
                            items: [],
                          };
                          buckets.set(grp.key, bucket);
                        }
                        bucket.items.push(el);
                      }

                      for (const bucket of buckets.values()) {
                        bucket.items.sort((a, b) => {
                          const oa =
                            typeof a.sortOrder === 'number'
                              ? a.sortOrder
                              : Number.MAX_SAFE_INTEGER;
                          const ob =
                            typeof b.sortOrder === 'number'
                              ? b.sortOrder
                              : Number.MAX_SAFE_INTEGER;
                          if (oa !== ob) return oa - ob;
                          return (b.createdAt || 0) - (a.createdAt || 0);
                        });
                      }

                      const reorderElementsInGroup = async (
                        items: ReusableElement[],
                        fromIndex: number,
                        toIndex: number
                      ) => {
                        if (
                          fromIndex === toIndex ||
                          fromIndex < 0 ||
                          toIndex < 0 ||
                          fromIndex >= items.length ||
                          toIndex >= items.length
                        ) {
                          return;
                        }
                        const reordered = [...items];
                        const [moved] = reordered.splice(fromIndex, 1);
                        reordered.splice(toIndex, 0, moved);
                        const now = Date.now();
                        await db.transaction('rw', db.elements, async () => {
                          for (let i = 0; i < reordered.length; i++) {
                            await db.elements.update(reordered[i].id, {
                              sortOrder: i,
                              updatedAt: now,
                            });
                          }
                        });
                        window.dispatchEvent(new CustomEvent('tintel:elements-updated'));
                      };

                      const startElementPointerDrag = (
                        e: React.PointerEvent,
                        el: ReusableElement,
                        groupKey: string,
                        items: ReusableElement[]
                      ) => {
                        if (e.button !== 0 && e.pointerType === 'mouse') return;
                        e.preventDefault();
                        e.stopPropagation();
                        elementDragCleanupRef.current?.();

                        elementDragRef.current = { elementId: el.id, groupKey, items };
                        dragOverElementIdRef.current = el.id;
                        setDraggedElementId(el.id);
                        setDragOverElementId(el.id);

                        const handleMove = (ev: PointerEvent) => {
                          const drag = elementDragRef.current;
                          if (!drag || !elementsMenuRef.current) return;
                          const rows = Array.from(
                            elementsMenuRef.current.querySelectorAll<HTMLElement>('[data-element-row-id]')
                          ).filter(
                            (node) => node.getAttribute('data-element-group-key') === drag.groupKey
                          );
                          if (rows.length === 0) return;

                          let bestId: string | null = null;
                          let bestDist = Infinity;
                          for (const row of rows) {
                            const rect = row.getBoundingClientRect();
                            if (ev.clientY >= rect.top && ev.clientY <= rect.bottom) {
                              bestId = row.getAttribute('data-element-row-id');
                              break;
                            }
                            const midY = (rect.top + rect.bottom) / 2;
                            const dist = Math.abs(ev.clientY - midY);
                            if (dist < bestDist) {
                              bestDist = dist;
                              bestId = row.getAttribute('data-element-row-id');
                            }
                          }
                          if (bestId && bestId !== dragOverElementIdRef.current) {
                            dragOverElementIdRef.current = bestId;
                            setDragOverElementId(bestId);
                          }
                        };

                        const finishDrag = () => {
                          window.removeEventListener('pointermove', handleMove);
                          window.removeEventListener('pointerup', finishDrag);
                          window.removeEventListener('pointercancel', finishDrag);
                          elementDragCleanupRef.current = null;

                          const drag = elementDragRef.current;
                          const targetId = dragOverElementIdRef.current;
                          elementDragRef.current = null;
                          dragOverElementIdRef.current = null;
                          setDraggedElementId(null);
                          setDragOverElementId(null);

                          if (drag && targetId && targetId !== drag.elementId) {
                            const fromIdx = drag.items.findIndex((item) => item.id === drag.elementId);
                            const toIdx = drag.items.findIndex((item) => item.id === targetId);
                            if (fromIdx >= 0 && toIdx >= 0 && fromIdx !== toIdx) {
                              void reorderElementsInGroup(drag.items, fromIdx, toIdx);
                            }
                          }
                        };

                        elementDragCleanupRef.current = () => {
                          window.removeEventListener('pointermove', handleMove);
                          window.removeEventListener('pointerup', finishDrag);
                          window.removeEventListener('pointercancel', finishDrag);
                        };

                        window.addEventListener('pointermove', handleMove);
                        window.addEventListener('pointerup', finishDrag);
                        window.addEventListener('pointercancel', finishDrag);
                      };

                      const sortedGroups = Array.from(buckets.values()).sort((a, b) => {
                        if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
                        if (a.key === '__general__') return 1;
                        if (b.key === '__general__') return -1;
                        return a.label.localeCompare(b.label);
                      });

                      const availableDestinations: {
                        key: string;
                        label: string;
                        notebookId?: string;
                      }[] = [];
                      if (notebookId && notebookTitlesMap[notebookId]) {
                        availableDestinations.push({
                          key: notebookId,
                          label: notebookTitlesMap[notebookId],
                          notebookId,
                        });
                      }
                      for (const grp of sortedGroups) {
                        if (!availableDestinations.some((d) => d.key === grp.key)) {
                          availableDestinations.push({
                            key: grp.key,
                            label: grp.label,
                            notebookId: grp.key.startsWith('custom:') || grp.key === '__general__'
                              ? undefined
                              : grp.key,
                          });
                        }
                      }
                      if (!availableDestinations.some((d) => d.key === '__general__')) {
                        availableDestinations.push({ key: '__general__', label: 'General' });
                      }

                      return (
                        <div className="max-h-72 overflow-y-auto space-y-1.5 pr-0.5">
                          {sortedGroups.map((grp) => {
                            const isExpanded = Boolean(expandedElementGroups[grp.key]);
                            return (
                              <div
                                key={grp.key}
                                className="rounded-xl border border-[var(--gf-border)] overflow-hidden bg-[var(--gf-surface-subtle)]"
                              >
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedElementGroups((prev) => ({
                                      ...prev,
                                      [grp.key]: !prev[grp.key],
                                    }))
                                  }
                                  className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 hover:bg-[var(--gf-surface-hover)] transition cursor-pointer text-left"
                                >
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    {isExpanded ? (
                                      <ChevronDown className="w-3.5 h-3.5 opacity-70 shrink-0" />
                                    ) : (
                                      <ChevronRight className="w-3.5 h-3.5 opacity-70 shrink-0" />
                                    )}
                                    <span className="font-semibold truncate">
                                      {grp.label}
                                    </span>
                                  </div>
                                  <span className="text-[10px] opacity-60 tabular-nums shrink-0">
                                    ({grp.items.length})
                                  </span>
                                </button>

                                {isExpanded && (
                                  <div className="px-1.5 pb-1.5 space-y-1">
                                    {grp.items.map((el, elIndex) => {
                                      const isRenaming = editingElementId === el.id;
                                      const isMoving = movingElementId === el.id;
                                      const isDragging = draggedElementId === el.id;
                                      const isDragTarget =
                                        dragOverElementId === el.id &&
                                        draggedElementId !== null &&
                                        draggedElementId !== el.id;
                                      const commitElementRename = async () => {
                                        const trimmed = editingElementName.trim();
                                        if (trimmed && trimmed !== el.name) {
                                          await db.elements.update(el.id, {
                                            name: trimmed,
                                            updatedAt: Date.now(),
                                          });
                                          window.dispatchEvent(
                                            new CustomEvent('tintel:elements-updated')
                                          );
                                        }
                                        setEditingElementId(null);
                                      };
                                      const moveToGroup = async (
                                        targetGroupName: string,
                                        targetNbId?: string
                                      ) => {
                                        await db.elements.update(el.id, {
                                          notebookId: targetNbId,
                                          groupName: targetGroupName,
                                          updatedAt: Date.now(),
                                        });
                                        setMovingElementId(null);
                                        setNewGroupNameInput('');
                                        window.dispatchEvent(
                                          new CustomEvent('tintel:elements-updated')
                                        );
                                      };

                                      return (
                                        <div
                                          key={el.id}
                                          data-element-row-id={el.id}
                                          data-element-group-key={grp.key}
                                          className={`space-y-1 rounded-lg transition ${
                                            isDragging ? 'opacity-45' : ''
                                          } ${
                                            isDragTarget
                                              ? 'ring-1 ring-[var(--gf-accent)] bg-[var(--gf-accent-soft)]'
                                              : ''
                                          }`}
                                        >
                                          <div className="flex items-center justify-between gap-1 px-2 py-1 rounded-lg hover:bg-[var(--gf-surface-hover)] transition">
                                            {isRenaming ? (
                                              <div className="flex items-center gap-1 flex-1 min-w-0">
                                                <input
                                                  type="text"
                                                  value={editingElementName}
                                                  onChange={(e) =>
                                                    setEditingElementName(e.target.value)
                                                  }
                                                  onFocus={(e) => e.currentTarget.select()}
                                                  onKeyDown={(e) => {
                                                    e.stopPropagation();
                                                    if (e.key === 'Enter') {
                                                      e.preventDefault();
                                                      void commitElementRename();
                                                    } else if (e.key === 'Escape') {
                                                      e.preventDefault();
                                                      setEditingElementId(null);
                                                    }
                                                  }}
                                                  autoFocus
                                                  className="flex-1 min-w-0 px-2 py-0.5 rounded-md bg-[var(--gf-input-bg)] border border-[var(--gf-accent-border)] text-[var(--gf-text)] text-xs outline-none"
                                                />
                                                <button
                                                  type="button"
                                                  onClick={() => void commitElementRename()}
                                                  className="p-1 rounded-md text-emerald-400 hover:bg-emerald-500/20 cursor-pointer shrink-0"
                                                  title="Guardar nombre"
                                                >
                                                  <Check className="w-3.5 h-3.5" />
                                                </button>
                                                <button
                                                  type="button"
                                                  onClick={() => setEditingElementId(null)}
                                                  className="p-1 rounded-md opacity-65 hover:opacity-100 cursor-pointer shrink-0"
                                                  title="Cancelar"
                                                >
                                                  <X className="w-3.5 h-3.5" />
                                                </button>
                                              </div>
                                            ) : (
                                              <>
                                                {isEditingElements && (
                                                  <button
                                                    type="button"
                                                    onPointerDown={(e) =>
                                                      startElementPointerDrag(
                                                        e,
                                                        el,
                                                        grp.key,
                                                        grp.items
                                                      )
                                                    }
                                                    className="p-1 -ml-0.5 rounded opacity-50 hover:opacity-100 hover:bg-[var(--gf-surface-hover)] cursor-grab active:cursor-grabbing touch-none shrink-0"
                                                    title="Arrastrar para reordenar"
                                                  >
                                                    <GripVertical className="w-3.5 h-3.5" />
                                                  </button>
                                                )}
                                                <button
                                                  type="button"
                                                  onClick={() => {
                                                    onInsertElement(el);
                                                    setShowElementsPopover(false);
                                                  }}
                                                  className="flex-1 min-w-0 text-left truncate font-medium cursor-pointer"
                                                  title="Insertar en la posicion visible actual"
                                                >
                                                  {el.name}
                                                </button>
                                                {isEditingElements && (
                                                  <div className="flex items-center gap-0.5 shrink-0">
                                                    <button
                                                      type="button"
                                                      disabled={elIndex === 0}
                                                      onClick={(e) => {
                                                        e.stopPropagation();
                                                        void reorderElementsInGroup(
                                                          grp.items,
                                                          elIndex,
                                                          elIndex - 1
                                                        );
                                                      }}
                                                      className="p-1 rounded-md opacity-60 hover:opacity-100 hover:text-[var(--gf-accent)] disabled:opacity-20 disabled:cursor-default cursor-pointer"
                                                      title="Subir elemento"
                                                    >
                                                      <ArrowUp className="w-3.5 h-3.5" />
                                                    </button>
                                                    <button
                                                      type="button"
                                                      disabled={elIndex === grp.items.length - 1}
                                                      onClick={(e) => {
                                                        e.stopPropagation();
                                                        void reorderElementsInGroup(
                                                          grp.items,
                                                          elIndex,
                                                          elIndex + 1
                                                        );
                                                      }}
                                                      className="p-1 rounded-md opacity-60 hover:opacity-100 hover:text-[var(--gf-accent)] disabled:opacity-20 disabled:cursor-default cursor-pointer"
                                                      title="Bajar elemento"
                                                    >
                                                      <ArrowDown className="w-3.5 h-3.5" />
                                                    </button>
                                                    <button
                                                      type="button"
                                                      onClick={(e) => {
                                                        e.stopPropagation();
                                                        setMovingElementId((cur) =>
                                                          cur === el.id ? null : el.id
                                                        );
                                                        setNewGroupNameInput('');
                                                      }}
                                                      className={`p-1 rounded-md cursor-pointer ${
                                                        isMoving
                                                          ? 'text-[var(--gf-accent)] opacity-100'
                                                          : 'opacity-60 hover:opacity-100 hover:text-[var(--gf-accent)]'
                                                      }`}
                                                      title="Mover a otro grupo"
                                                    >
                                                      <FolderInput className="w-3.5 h-3.5" />
                                                    </button>
                                                    <button
                                                      type="button"
                                                      onClick={(e) => {
                                                        e.stopPropagation();
                                                        setEditingElementId(el.id);
                                                        setEditingElementName(el.name);
                                                        setMovingElementId(null);
                                                      }}
                                                      className="p-1 rounded-md opacity-60 hover:opacity-100 hover:text-[var(--gf-accent)] cursor-pointer"
                                                      title="Modificar nombre del elemento"
                                                    >
                                                      <Pencil className="w-3.5 h-3.5" />
                                                    </button>
                                                    <button
                                                      type="button"
                                                      onClick={async (e) => {
                                                        e.stopPropagation();
                                                        await db.elements.delete(el.id);
                                                        window.dispatchEvent(
                                                          new CustomEvent('tintel:elements-updated')
                                                        );
                                                      }}
                                                      className="p-1 rounded-md opacity-60 hover:opacity-100 hover:text-rose-400 cursor-pointer"
                                                      title="Eliminar elemento"
                                                    >
                                                      <Trash2 className="w-3.5 h-3.5" />
                                                    </button>
                                                  </div>
                                                )}
                                              </>
                                            )}
                                          </div>

                                          {isMoving && (
                                            <div className="mx-1 p-2 rounded-lg bg-[var(--gf-surface)] border border-[var(--gf-border)] space-y-1.5">
                                              <div className="text-[10px] uppercase tracking-wider opacity-60 font-semibold">
                                                Mover a grupo
                                              </div>
                                              <div className="flex flex-wrap gap-1">
                                                {availableDestinations.map((dest) => (
                                                  <button
                                                    key={dest.key}
                                                    type="button"
                                                    onClick={() =>
                                                      void moveToGroup(dest.label, dest.notebookId)
                                                    }
                                                    className={`px-2 py-0.5 rounded-md text-[10px] transition cursor-pointer ${
                                                      dest.key === grp.key
                                                        ? 'bg-[var(--gf-accent-soft)] text-[var(--gf-accent)] border border-[var(--gf-accent-border)]'
                                                        : 'bg-[var(--gf-surface-elevated)] hover:bg-[var(--gf-surface-hover)] text-[var(--gf-text-secondary)]'
                                                    }`}
                                                  >
                                                    {dest.label}
                                                  </button>
                                                ))}
                                              </div>
                                              <div className="flex items-center gap-1 pt-0.5">
                                                <input
                                                  type="text"
                                                  placeholder="Nuevo grupo..."
                                                  value={newGroupNameInput}
                                                  onChange={(e) =>
                                                    setNewGroupNameInput(e.target.value)
                                                  }
                                                  onKeyDown={(e) => {
                                                    e.stopPropagation();
                                                    if (
                                                      e.key === 'Enter' &&
                                                      newGroupNameInput.trim()
                                                    ) {
                                                      e.preventDefault();
                                                      void moveToGroup(
                                                        newGroupNameInput.trim(),
                                                        undefined
                                                      );
                                                    }
                                                  }}
                                                  className="flex-1 min-w-0 px-2 py-0.5 rounded bg-[var(--gf-input-bg)] border border-[var(--gf-border-strong)] text-[var(--gf-text)] text-[11px] outline-none focus:border-[var(--gf-accent)]"
                                                />
                                                <button
                                                  type="button"
                                                  onClick={() => {
                                                    if (newGroupNameInput.trim()) {
                                                      void moveToGroup(
                                                        newGroupNameInput.trim(),
                                                        undefined
                                                      );
                                                    }
                                                  }}
                                                  className="px-2 py-0.5 rounded bg-[var(--gf-accent)] hover:bg-[var(--gf-accent-hover)] text-[var(--gf-accent-fg)] text-[10px] font-semibold cursor-pointer"
                                                >
                                                  Crear
                                                </button>
                                              </div>
                                            </div>
                                          )}
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      );
                    })()
                  )}
                </div>
              )}
            </div>
          )}

          {/* Punto 11: Modo de Vista (Página única / Scroll continuo / Doble página) */}
          {onChangeViewMode && (
            <div ref={viewMenuRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  const nextOpen = !showViewPopover;
                  if (nextOpen) {
                    window.dispatchEvent(new CustomEvent('tintel:close-tool-popovers'));
                  }
                  setShowViewPopover(nextOpen);
                  setShowImageMenuPopover(false);
                  setShowElementsPopover(false);
                  setShowPaperPopover(false);
                  setShowExportPopover(false);
                }}
                className={`p-1.5 rounded-lg opacity-80 hover:opacity-100 ${theme.toolbarButtonHover} transition cursor-pointer`}
                title="Modo de vista (Página única / Scroll continuo / Doble página)"
              >
                {viewMode === 'double' ? (
                  <Columns2 className="w-4 h-4 text-[var(--gf-accent)]" />
                ) : viewMode === 'continuous' ? (
                  <Rows3 className="w-4 h-4 text-[var(--gf-accent)]" />
                ) : (
                  <Layers className="w-4 h-4" />
                )}
              </button>

              {showViewPopover && (
                <div
                  className={`absolute right-0 top-[calc(100%+8px)] w-48 p-2 rounded-2xl ${theme.modalBg} border ${theme.modalBorder} shadow-2xl z-50 space-y-1 text-xs bn-popover-in`}
                >
                  {(
                    [
                      { id: 'single', label: 'Página individual', icon: Square },
                      { id: 'continuous', label: 'Scroll continuo', icon: Rows3 },
                      { id: 'double', label: 'Doble página', icon: Columns2 },
                    ] as const
                  ).map((opt) => {
                    const IconComp = opt.icon;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          onChangeViewMode(opt.id);
                          setShowViewPopover(false);
                        }}
                        className={`w-full flex items-center gap-2 px-3 py-2 rounded-xl transition cursor-pointer font-medium ${
                          viewMode === opt.id
                            ? 'bg-[var(--gf-accent-soft)] text-[var(--gf-accent)] border border-[var(--gf-accent-border)]'
                            : 'hover:bg-[var(--gf-surface-hover)] opacity-85'
                        }`}
                      >
                        <IconComp className="w-3.5 h-3.5 shrink-0" />
                        <span>{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Menú Desplegable de Zoom */}
          <ZoomMenu
            zoom={zoom}
            onZoomChange={onZoomChange}
            onResetZoom={onResetZoom}
          />

          {/* Selector de Plantilla y Color de Hoja */}
          <div ref={paperMenuRef} className="relative">
            <button
              type="button"
              onClick={() => {
                const nextOpen = !showPaperPopover;
                if (nextOpen) {
                  window.dispatchEvent(new CustomEvent('tintel:close-tool-popovers'));
                }
                setShowPaperPopover(nextOpen);
                setShowImageMenuPopover(false);
                setShowElementsPopover(false);
                setShowViewPopover(false);
                setShowExportPopover(false);
              }}
              className={`p-1.5 rounded-lg opacity-80 hover:opacity-100 ${theme.toolbarButtonHover} transition cursor-pointer`}
              title="Plantilla de papel y color de hoja"
            >
              <FileSpreadsheet className="w-4 h-4" />
            </button>

            {showPaperPopover && (
              <div
                className={`absolute right-0 top-[calc(100%+8px)] w-64 max-h-[82vh] overflow-y-auto p-3 rounded-2xl ${theme.modalBg} border ${theme.modalBorder} shadow-2xl z-50 space-y-3 text-xs bn-popover-in`}
              >
                <div>
                  <span className="text-[11px] font-semibold uppercase tracking-wider opacity-60 block mb-2">
                    Plantilla
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(['blank', 'grid', 'ruled', 'dotted', 'cornell'] as PaperTemplate[]).map(
                      (tmpl) => (
                        <button
                          key={tmpl}
                          type="button"
                          onClick={() => {
                            onChangeTemplate(tmpl);
                          }}
                          className={`py-1.5 px-2 rounded-lg border text-center transition cursor-pointer text-xs ${
                            paperTemplate === tmpl
                              ? `${theme.toolbarActivePill} ${theme.toolbarActivePillText} border-transparent shadow-sm`
                              : `${theme.libraryCardBorder} hover:bg-[var(--gf-surface-hover)] opacity-75 hover:opacity-100`
                          }`}
                        >
                          {PAPER_TEMPLATE_LABELS[tmpl] || tmpl}
                        </button>
                      )
                    )}
                  </div>
                </div>

                <div>
                  <span className="text-[11px] font-semibold uppercase tracking-wider opacity-60 block mb-2">
                    Color de Hoja
                  </span>
                  <div className="flex items-center gap-2">
                    {[
                      { key: 'white', color: '#ffffff', title: 'Blanco' },
                      { key: 'cream', color: '#fbf8f1', title: 'Crema' },
                      { key: 'dark', color: '#18181b', title: 'Oscuro' },
                      { key: 'blueprint', color: '#0f2744', title: 'Blueprint' },
                    ].map((col) => (
                      <button
                        key={col.key}
                        type="button"
                        onClick={() => {
                          cancelPendingCustomPaperDebounce();
                          setShowCustomPaperPicker(false);
                          onChangePaperColor(col.key as PaperColor);
                        }}
                        className={`w-6 h-6 rounded-full border transition cursor-pointer ${
                          paperColor === col.key
                            ? 'ring-2 ring-[var(--gf-accent)] scale-110 border-[var(--gf-border-strong)]'
                            : 'border-[var(--gf-border-strong)] opacity-85 hover:opacity-100'
                        }`}
                        style={{ backgroundColor: col.color }}
                        title={col.title}
                      />
                    ))}

                    {(() => {
                      const isCustomActive =
                        typeof paperColor === 'string' && paperColor.startsWith('#');
                      return (
                        <button
                          type="button"
                          onClick={() => {
                            setShowCustomPaperPicker((v) => !v);
                            if (isCustomActive) {
                              setCustomPaperInput(paperColor);
                            } else {
                              setCustomPaperInput(customPaperColor);
                            }
                          }}
                          className={`relative w-6 h-6 rounded-full flex items-center justify-center transition cursor-pointer ${
                            isCustomActive
                              ? 'ring-2 ring-[var(--gf-accent)] scale-110 border border-[var(--gf-border-strong)]'
                              : 'border border-dashed border-[var(--gf-border-strong)] opacity-85 hover:opacity-100'
                          }`}
                          style={isCustomActive ? { backgroundColor: paperColor } : undefined}
                          title="Color personalizado de hoja"
                        >
                          <span className="text-[10px] font-bold leading-none bg-[var(--gf-surface-elevated)] text-[var(--gf-text)] border border-[var(--gf-border)] rounded-full w-3.5 h-3.5 flex items-center justify-center shadow">
                            +
                          </span>
                        </button>
                      );
                    })()}
                  </div>

                  {showCustomPaperPicker && (
                    <div className="mt-2.5 pt-2.5 border-t border-[var(--gf-border)] space-y-2">
                      <div className="grid grid-cols-4 gap-1.5">
                        {[
                          '#f5f0e6',
                          '#eef6ff',
                          '#f0fdf4',
                          '#fdf2f8',
                          '#fefce8',
                          '#1e293b',
                          '#1c1917',
                          '#0f172a',
                        ].map((hex) => (
                          <button
                            key={hex}
                            type="button"
                            onClick={() => {
                              cancelPendingCustomPaperDebounce();
                              setCustomPaperColor(hex);
                              setCustomPaperInput(hex);
                              persistCustomPaperColor(hex);
                              onChangePaperColor(hex);
                            }}
                            className={`h-6 rounded-md border transition cursor-pointer ${
                              paperColor.toLowerCase() === hex
                                ? 'ring-2 ring-[var(--gf-accent)] border-[var(--gf-border-strong)]'
                                : 'border-[var(--gf-border)] hover:scale-105'
                            }`}
                            style={{ backgroundColor: hex }}
                            title={hex}
                          />
                        ))}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="color"
                          value={
                            /^#[0-9a-fA-F]{6}$/.test(customPaperInput)
                              ? customPaperInput
                              : customPaperColor
                          }
                          onChange={(e) => {
                            const hex = e.target.value.toLowerCase();
                            setCustomPaperColor(hex);
                            setCustomPaperInput(hex);
                            pendingCustomPaperHexRef.current = hex;
                            if (customPaperDebounceRef.current !== null) {
                              window.clearTimeout(customPaperDebounceRef.current);
                            }
                            customPaperDebounceRef.current = window.setTimeout(() => {
                              customPaperDebounceRef.current = null;
                              flushPendingCustomPaperColor();
                            }, 180);
                          }}
                          onBlur={flushPendingCustomPaperColor}
                          className="w-7 h-7 rounded border-0 bg-transparent cursor-pointer shrink-0"
                        />
                        <input
                          type="text"
                          value={customPaperInput}
                          onChange={(e) => setCustomPaperInput(e.target.value)}
                          placeholder="#RRGGBB"
                          className="flex-1 min-w-0 px-2 py-1 rounded-md bg-[var(--gf-input-bg)] border border-[var(--gf-border-strong)] text-[var(--gf-text)] font-mono text-[11px] outline-none focus:border-[var(--gf-accent)]"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const raw = customPaperInput.trim();
                            const hex = raw.startsWith('#') ? raw : `#${raw}`;
                            const match3 = /^#([0-9a-fA-F]{3})$/.exec(hex);
                            const norm = match3
                              ? `#${match3[1]
                                  .split('')
                                  .map((c) => c + c)
                                  .join('')}`.toLowerCase()
                              : /^#[0-9a-fA-F]{6}$/.test(hex)
                              ? hex.toLowerCase()
                              : null;
                            if (!norm) return;
                            cancelPendingCustomPaperDebounce();
                            setCustomPaperColor(norm);
                            setCustomPaperInput(norm);
                            persistCustomPaperColor(norm);
                            onChangePaperColor(norm);
                          }}
                          className="px-2 py-1 rounded-md bg-[var(--gf-accent)] hover:bg-[var(--gf-accent-hover)] text-[var(--gf-accent-fg)] text-[11px] font-semibold cursor-pointer shrink-0"
                        >
                          Aplicar
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {onChangePageSize && (
                  <div className="pt-2.5 border-t border-[var(--gf-border)] space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wider opacity-60">
                        Tamaño de hoja
                      </span>
                      {pageSize && (
                        <span className="text-[10px] opacity-70">
                          {formatPageSizeSummary(pageSize)}
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-4 gap-1 text-[11px]">
                      {(
                        [
                          { id: 'a4', label: 'A4' },
                          { id: 'a5', label: 'A5' },
                          { id: 'a3', label: 'A3' },
                          { id: 'letter', label: 'Carta' },
                          { id: 'legal', label: 'Oficio' },
                          { id: 'widescreen', label: '16:9' },
                          { id: 'custom', label: 'Pers.' },
                        ] as const
                      ).map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            const nextOrient =
                              item.id === 'widescreen' ? 'landscape' : draftOrientation;
                            setDraftSizePreset(item.id);
                            if (item.id === 'widescreen') {
                              setDraftOrientation('landscape');
                            }
                            if (item.id !== 'custom') {
                              onChangePageSize(
                                buildPageSizeSpec(item.id, nextOrient),
                                'page'
                              );
                            }
                          }}
                          className={`py-1 px-1 rounded-lg border text-center transition cursor-pointer ${
                            draftSizePreset === item.id
                              ? 'bg-[var(--gf-accent-soft)] border-[var(--gf-accent-border)] text-[var(--gf-accent)] font-semibold'
                              : `${theme.libraryCardBorder} hover:bg-[var(--gf-surface-hover)] opacity-80`
                          }`}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center gap-1">
                      {(['portrait', 'landscape'] as const).map((orient) => (
                        <button
                          key={orient}
                          type="button"
                          onClick={() => {
                            let wCm = draftCustomWidthCm;
                            let hCm = draftCustomHeightCm;
                            if (draftSizePreset === 'custom' && orient !== draftOrientation) {
                              wCm = draftCustomHeightCm;
                              hCm = draftCustomWidthCm;
                              setDraftCustomWidthCm(wCm);
                              setDraftCustomHeightCm(hCm);
                            }
                            setDraftOrientation(orient);
                            const spec = buildPageSizeSpec(
                              draftSizePreset,
                              orient,
                              clampCustomMm((parseFloat(wCm) || 21) * 10, 210),
                              clampCustomMm((parseFloat(hCm) || 29.7) * 10, 297)
                            );
                            onChangePageSize(spec, 'page');
                          }}
                          className={`flex-1 py-1 rounded-lg border text-[11px] transition cursor-pointer ${
                            draftOrientation === orient
                              ? 'bg-[var(--gf-accent-soft)] border-[var(--gf-accent-border)] text-[var(--gf-accent)] font-semibold'
                              : `${theme.libraryCardBorder} hover:bg-[var(--gf-surface-hover)] opacity-80`
                          }`}
                        >
                          {orient === 'portrait' ? 'Vertical' : 'Horizontal'}
                        </button>
                      ))}
                    </div>

                    {draftSizePreset === 'custom' && (
                      <div className="grid grid-cols-2 gap-1.5">
                        <label className="flex items-center gap-1 px-2 py-1 rounded-lg bg-[var(--gf-input-bg)] border border-[var(--gf-border-strong)] text-[11px]">
                          <span className="opacity-65">An</span>
                          <input
                            type="number"
                            min={8}
                            max={60}
                            step={0.5}
                            value={draftCustomWidthCm}
                            onChange={(e) => setDraftCustomWidthCm(e.target.value)}
                            className="gf-no-spinner w-full min-w-0 bg-transparent text-right outline-none font-mono"
                          />
                          <span className="opacity-65">cm</span>
                        </label>
                        <label className="flex items-center gap-1 px-2 py-1 rounded-lg bg-[var(--gf-input-bg)] border border-[var(--gf-border-strong)] text-[11px]">
                          <span className="opacity-65">Al</span>
                          <input
                            type="number"
                            min={8}
                            max={60}
                            step={0.5}
                            value={draftCustomHeightCm}
                            onChange={(e) => setDraftCustomHeightCm(e.target.value)}
                            className="gf-no-spinner w-full min-w-0 bg-transparent text-right outline-none font-mono"
                          />
                          <span className="opacity-65">cm</span>
                        </label>
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          const spec = buildPageSizeSpec(
                            draftSizePreset,
                            draftOrientation,
                            clampCustomMm((parseFloat(draftCustomWidthCm) || 21) * 10, 210),
                            clampCustomMm((parseFloat(draftCustomHeightCm) || 29.7) * 10, 297)
                          );
                          onChangePageSize(spec, 'page');
                        }}
                        className="py-1 px-2 rounded-lg border border-[var(--gf-border-strong)] bg-[var(--gf-surface-elevated)] hover:bg-[var(--gf-surface-hover)] text-[11px] font-medium cursor-pointer"
                      >
                        Esta página
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const spec = buildPageSizeSpec(
                            draftSizePreset,
                            draftOrientation,
                            clampCustomMm((parseFloat(draftCustomWidthCm) || 21) * 10, 210),
                            clampCustomMm((parseFloat(draftCustomHeightCm) || 29.7) * 10, 297)
                          );
                          onChangePageSize(spec, 'notebook');
                        }}
                        className="py-1 px-2 rounded-lg bg-[var(--gf-accent)] hover:bg-[var(--gf-accent-hover)] text-[var(--gf-accent-fg)] text-[11px] font-semibold cursor-pointer"
                      >
                        Todo el cuaderno
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Menú de Exportación */}
          {(onExportPdf || onExportPng || onExportNotebook) && (
            <div ref={exportMenuRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  const nextOpen = !showExportPopover;
                  if (nextOpen) {
                    window.dispatchEvent(new CustomEvent('tintel:close-tool-popovers'));
                  }
                  setShowExportPopover(nextOpen);
                  setShowImageMenuPopover(false);
                  setShowElementsPopover(false);
                  setShowViewPopover(false);
                  setShowPaperPopover(false);
                }}
                disabled={isExporting}
                className={`p-1.5 rounded-lg opacity-80 hover:opacity-100 ${theme.toolbarButtonHover} transition cursor-pointer disabled:opacity-30`}
                title="Exportar documento"
              >
                <Download className="w-4 h-4" />
              </button>

              {showExportPopover && (
                <div
                  className={`absolute right-0 top-[calc(100%+8px)] w-52 p-2 rounded-2xl ${theme.modalBg} border ${theme.modalBorder} shadow-2xl z-50 space-y-1 text-xs bn-popover-in`}
                >
                  {onExportPdf && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setShowExportPopover(false);
                          onExportPdf('vector');
                        }}
                        className="w-full text-left px-3 py-2 rounded-xl hover:bg-[var(--gf-surface-hover)] transition cursor-pointer font-medium"
                      >
                        Exportar a PDF (Vectorial)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowExportPopover(false);
                          onExportPdf('raster');
                        }}
                        className="w-full text-left px-3 py-2 rounded-xl hover:bg-[var(--gf-surface-hover)] transition cursor-pointer font-medium opacity-80"
                      >
                        Exportar a PDF (Imagen)
                      </button>
                    </>
                  )}
                  {onExportPng && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowExportPopover(false);
                        onExportPng();
                      }}
                      className="w-full text-left px-3 py-2 rounded-xl hover:bg-[var(--gf-surface-hover)] transition cursor-pointer font-medium"
                    >
                      Exportar Página (PNG)
                    </button>
                  )}
                  {onExportNotebook && (
                    <>
                      <div className="my-1 border-t border-[var(--gf-border)]" />
                      <button
                        type="button"
                        onClick={() => {
                          setShowExportPopover(false);
                          onExportNotebook();
                        }}
                        className="w-full text-left px-3 py-2 rounded-xl hover:bg-[var(--gf-surface-hover)] transition cursor-pointer font-medium text-[var(--gf-accent)]"
                      >
                        Exportar cuaderno (.tintelbook)
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Estado de Sincronización en la Nube */}
          <CloudSyncToolbarBadge hoverClassName={theme.toolbarButtonHover} />

          {/* Temas Visuales */}
          {onOpenThemeModal && (
            <button
              type="button"
              onClick={onOpenThemeModal}
              className={`p-1.5 rounded-lg opacity-80 hover:opacity-100 ${theme.toolbarButtonHover} transition cursor-pointer`}
              title="Temas visuales"
            >
              <Palette className="w-4 h-4 text-amber-400" />
            </button>
          )}

          {/* Modo Lectura / Pantalla Completa */}
          {onToggleFullscreen && (
            <button
              type="button"
              onClick={onToggleFullscreen}
              className={`p-1.5 rounded-lg opacity-80 hover:opacity-100 ${theme.toolbarButtonHover} transition cursor-pointer`}
              title={
                isFullscreen
                  ? 'Salir de pantalla completa (F11 / Esc)'
                  : 'Pantalla completa (F11)'
              }
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
          )}
        </div>
      </header>
    </div>
  );
};
