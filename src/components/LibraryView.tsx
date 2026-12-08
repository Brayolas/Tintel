import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  ChevronUp,
  Download,
  FileUp,
  Folder as FolderIcon,
  FolderPlus,
  Menu,
  MoreVertical,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Settings,
  Sparkles,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  PAPER_TEMPLATE_LABELS,
  type AppTheme,
  type CustomThemeConfig,
  type Folder,
  type Notebook,
  type PageOrientation,
  type PageSizePreset,
  type PageSizeSpec,
  type PaperColor,
  type PaperTemplate,
} from '../types/tintel';
import {
  buildPageSizeSpec,
  clampCustomMm,
  formatPageSizeSummary,
} from '../utils/pageSizes';
import { getThemeConfig } from '../utils/themeStyles';
import { db } from '../db/database';
import {
  exportSingleNotebook,
  exportTintelBackup,
  importSingleNotebook,
  importTintelBackup,
} from '../utils/backupManager';
import { AppDialogModal, type AppDialogConfig } from './AppDialogModal';
import { CloudSyncPanel } from './CloudSyncPanel';
import { ThemedSelect } from './ThemedSelect';

interface LibraryViewProps {
  folders: Folder[];
  notebooks: Notebook[];
  activeFolderId: string | null;
  searchQuery: string;
  appTheme?: AppTheme;
  customConfig?: CustomThemeConfig;
  onOpenThemeModal?: () => void;
  onOpenDialog?: (dialog: AppDialogConfig) => void;
  onSelectFolder: (folderId: string | null) => void;
  onSearchChange: (q: string) => void;
  onOpenNotebook: (notebookId: string, initialPageIndex?: number) => void;
  onCreateNotebook: (params: {
    title: string;
    folderId?: string | null;
    coverColor: string;
    coverPattern: Notebook['coverPattern'];
    defaultTemplate: PaperTemplate;
    defaultPaperColor: PaperColor;
    defaultPageSize?: PageSizeSpec;
  }) => void;
  onUpdateNotebook?: (
    notebookId: string,
    patch: Partial<Pick<Notebook, 'title' | 'folderId' | 'coverColor' | 'coverPattern'>>
  ) => void;
  onToggleFavorite: (notebookId: string) => void;
  onDeleteNotebook: (notebookId: string) => void;
  onRestoreNotebook?: (notebookId: string) => void;
  onPermanentDeleteNotebook?: (notebookId: string) => void;
  onEmptyTrash?: () => void;
  onImportPdf: (file: File) => void;
  onCreateFolder?: (name: string, color: string) => void;
  onRenameFolder?: (folderId: string, newName: string) => void;
  onDeleteFolder?: (folderId: string) => void;
  isImportingPdf?: boolean;
  importProgress?: { current: number; total: number } | null;
  onRefreshLibrary?: () => Promise<void> | void;
}

const COVER_COLORS = [
  { hex: '#0284c7', name: 'Azul Cobalto' },
  { hex: '#4f46e5', name: 'Índigo Real' },
  { hex: '#7c3aed', name: 'Violeta' },
  { hex: '#0f766e', name: 'Esmeralda' },
  { hex: '#be123c', name: 'Carmesí' },
  { hex: '#d97706', name: 'Ámbar Cálido' },
  { hex: '#334155', name: 'Pizarra Grafito' },
];

const FOLDER_COLORS = [
  '#38bdf8',
  '#818cf8',
  '#a855f7',
  '#34d399',
  '#fbbf24',
  '#f87171',
];

export const LibraryView: React.FC<LibraryViewProps> = ({
  folders,
  notebooks,
  activeFolderId,
  searchQuery,
  appTheme = 'dark',
  customConfig,
  onOpenThemeModal,
  onOpenDialog,
  onSelectFolder,
  onSearchChange,
  onOpenNotebook,
  onCreateNotebook,
  onUpdateNotebook,
  onToggleFavorite,
  onDeleteNotebook,
  onRestoreNotebook,
  onPermanentDeleteNotebook,
  onEmptyTrash,
  onImportPdf,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  isImportingPdf = false,
  importProgress = null,
  onRefreshLibrary,
}) => {
  const theme = getThemeConfig(appTheme || 'dark', customConfig);
  const [showMobileSidebar, setShowMobileSidebar] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const singleNotebookInputRef = useRef<HTMLInputElement | null>(null);
  const backupFileInputRef = useRef<HTMLInputElement | null>(null);
  const footerMenuRef = useRef<HTMLDivElement | null>(null);
  const [showFooterMenu, setShowFooterMenu] = useState(false);
  const [isExportingBackup, setIsExportingBackup] = useState(false);
  const [isImportingBackup, setIsImportingBackup] = useState(false);
  const [backupToast, setBackupToast] = useState<string | null>(null);
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [isTrashView, setIsTrashView] = useState(false);
  const [localDialog, setLocalDialog] = useState<AppDialogConfig | null>(null);
  const [openCardMenuId, setOpenCardMenuId] = useState<string | null>(null);

  const showDialog = (cfg: AppDialogConfig) => {
    if (onOpenDialog) {
      onOpenDialog(cfg);
    } else {
      setLocalDialog(cfg);
    }
  };

  useEffect(() => {
    if (!openCardMenuId) return;
    const handleOutside = () => setOpenCardMenuId(null);
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenCardMenuId(null);
    };
    window.addEventListener('pointerdown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('pointerdown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [openCardMenuId]);

  useEffect(() => {
    if (!showFooterMenu) return;
    const handleOutside = (e: PointerEvent) => {
      if (footerMenuRef.current && !footerMenuRef.current.contains(e.target as Node)) {
        setShowFooterMenu(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowFooterMenu(false);
    };
    window.addEventListener('pointerdown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('pointerdown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [showFooterMenu]);

  const activeNotebooks = useMemo(() => notebooks.filter((n) => !n.deleted), [notebooks]);
  const trashNotebooks = useMemo(() => notebooks.filter((n) => !!n.deleted), [notebooks]);

  const handleExportBackup = async () => {
    try {
      setIsExportingBackup(true);
      const result = await exportTintelBackup();
      setBackupToast(
        `Copia de seguridad guardada (${result.stats.notebooks} cuadernos, ${result.stats.pages} páginas).`
      );
      setTimeout(() => setBackupToast(null), 4500);
    } catch (err: any) {
      showDialog({
        kind: 'alert',
        title: 'Error al exportar respaldo',
        message: String(err?.message || err || 'No se pudo generar el archivo de respaldo.'),
      });
    } finally {
      setIsExportingBackup(false);
    }
  };

  const handleImportBackup = (file: File) => {
    showDialog({
      kind: 'confirm',
      title: 'Restaurar copia de seguridad',
      message: `¿Deseas restaurar la copia de seguridad "${file.name}"?\nTodos los cuadernos, páginas, elementos y carpetas se integrarán en tu biblioteca.`,
      confirmLabel: 'Restaurar',
      onConfirm: async () => {
        try {
          setIsImportingBackup(true);
          const stats = await importTintelBackup(file);
          if (onRefreshLibrary) {
            await onRefreshLibrary();
          }
          setBackupToast(
            `Respaldo restaurado con éxito (${stats.notebooks} cuadernos y ${stats.pages} páginas cargadas).`
          );
          setTimeout(() => setBackupToast(null), 5000);
        } catch (err: any) {
          showDialog({
            kind: 'alert',
            title: 'Error al restaurar respaldo',
            message: String(err?.message || err || 'El archivo de respaldo no es válido.'),
          });
        } finally {
          setIsImportingBackup(false);
        }
      },
    });
  };

  const handleExportCardNotebook = async (nb: Notebook) => {
    try {
      const result = await exportSingleNotebook(nb.id);
      setBackupToast(
        `Cuaderno "${nb.title}" exportado (${result.stats.pages} páginas).`
      );
      setTimeout(() => setBackupToast(null), 4000);
    } catch (err: any) {
      showDialog({
        kind: 'alert',
        title: 'Error al exportar cuaderno',
        message: String(err?.message || err || 'No se pudo exportar el cuaderno.'),
      });
    }
  };

  const handleImportSingleNotebookFile = async (file: File) => {
    try {
      setIsImportingBackup(true);
      const res = await importSingleNotebook(file, activeFolderId || null);
      if (onRefreshLibrary) {
        await onRefreshLibrary();
      }
      setBackupToast(
        `Cuaderno "${res.notebook.title}" importado (${res.pages} páginas).`
      );
      setTimeout(() => setBackupToast(null), 4500);
    } catch (err: any) {
      showDialog({
        kind: 'alert',
        title: 'Error al importar cuaderno',
        message: String(err?.message || err || 'El archivo .tintelbook no es válido.'),
      });
    } finally {
      setIsImportingBackup(false);
    }
  };

  // Modals
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showFolderModal, setShowFolderModal] = useState(false);
  const [editingNotebook, setEditingNotebook] = useState<Notebook | null>(null);
  const [editNbTitle, setEditNbTitle] = useState('');
  const [editNbFolderId, setEditNbFolderId] = useState<string>('');
  const [editNbCoverColor, setEditNbCoverColor] = useState('#0284c7');

  // New Notebook Form State
  const [newTitle, setNewTitle] = useState('Nuevo Cuaderno de Notas');
  const [newFolderId, setNewFolderId] = useState<string>('');
  const [newCoverColor, setNewCoverColor] = useState('#0284c7');
  const [newCoverPattern, setNewCoverPattern] =
    useState<Notebook['coverPattern']>('geometric');
  const [newTemplate, setNewTemplate] = useState<PaperTemplate>('cornell');
  const [newPaperColor, setNewPaperColor] = useState<PaperColor>('cream');
  const [newPagePreset, setNewPagePreset] = useState<PageSizePreset>('a4');
  const [newPageOrientation, setNewPageOrientation] = useState<PageOrientation>('portrait');
  const [newCustomWidthCm, setNewCustomWidthCm] = useState('21');
  const [newCustomHeightCm, setNewCustomHeightCm] = useState('29.7');

  // New Folder Form State
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderColor, setNewFolderColor] = useState('#38bdf8');
  const [contentSearchHits, setContentSearchHits] = useState<
    Array<{ notebookId: string; notebookTitle: string; pageIndex: number; snippet: string }>
  >([]);

  // Punto 10: Busqueda global indexada sobre titulos de pagina y cuadros de texto en IndexedDB
  useEffect(() => {
    const q = searchQuery.trim().toLowerCase();
    if (q.length < 2 || isTrashView) {
      setContentSearchHits([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const activeNbMap = new Map(activeNotebooks.map((n) => [n.id, n]));
        const hits: Array<{
          notebookId: string;
          notebookTitle: string;
          pageIndex: number;
          snippet: string;
        }> = [];
        const BATCH_SIZE = 64;
        let offset = 0;

        while (!cancelled && hits.length < 24) {
          const batch = await db.pages.offset(offset).limit(BATCH_SIZE).toArray();
          if (batch.length === 0) break;

          for (const pg of batch) {
            const nb = activeNbMap.get(pg.notebookId);
            if (!nb) continue;
            if (pg.title && pg.title.toLowerCase().includes(q)) {
              hits.push({
                notebookId: nb.id,
                notebookTitle: nb.title,
                pageIndex: pg.index ?? 0,
                snippet: pg.title,
              });
            } else if (pg.textBoxes && pg.textBoxes.length > 0) {
              const matchedBox = pg.textBoxes.find((tb) =>
                (tb.text || '').toLowerCase().includes(q)
              );
              if (matchedBox) {
                hits.push({
                  notebookId: nb.id,
                  notebookTitle: nb.title,
                  pageIndex: pg.index ?? 0,
                  snippet: matchedBox.text.trim().slice(0, 90),
                });
              }
            }
            if (hits.length >= 24) break;
          }

          if (batch.length < BATCH_SIZE) break;
          offset += batch.length;
        }
        if (!cancelled) setContentSearchHits(hits);
      } catch {
        if (!cancelled) setContentSearchHits([]);
      }
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchQuery, activeNotebooks, isTrashView]);

  const contentMatchedNotebookIds = useMemo(
    () => new Set(contentSearchHits.map((h) => h.notebookId)),
    [contentSearchHits]
  );

  // Filtered and Sorted Notebooks
  const sortedAndFilteredNotebooks = useMemo(() => {
    const source = isTrashView ? trashNotebooks : activeNotebooks;
    const q = searchQuery.trim().toLowerCase();
    return source
      .filter((nb) => {
        if (!isTrashView && onlyFavorites && !nb.favorite) return false;
        if (!isTrashView && activeFolderId && nb.folderId !== activeFolderId) return false;
        if (q && !nb.title.toLowerCase().includes(q) && !contentMatchedNotebookIds.has(nb.id)) {
          return false;
        }
        return true;
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }, [
    activeNotebooks,
    trashNotebooks,
    isTrashView,
    onlyFavorites,
    activeFolderId,
    searchQuery,
    contentMatchedNotebookIds,
  ]);

  const handleSubmitNewNotebook = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    const customWMm = clampCustomMm((parseFloat(newCustomWidthCm) || 21) * 10, 210);
    const customHMm = clampCustomMm((parseFloat(newCustomHeightCm) || 29.7) * 10, 297);
    const defaultPageSize = buildPageSizeSpec(
      newPagePreset,
      newPageOrientation,
      customWMm,
      customHMm
    );
    onCreateNotebook({
      title: newTitle.trim(),
      folderId: newFolderId ? newFolderId : null,
      coverColor: newCoverColor,
      coverPattern: newCoverPattern,
      defaultTemplate: newTemplate,
      defaultPaperColor: newPaperColor,
      defaultPageSize,
    });
    setShowCreateModal(false);
    setNewTitle('Nuevo Cuaderno de Notas');
  };

  const handleSubmitEditNotebook = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingNotebook || !editNbTitle.trim()) return;
    onUpdateNotebook?.(editingNotebook.id, {
      title: editNbTitle.trim(),
      folderId: editNbFolderId ? editNbFolderId : null,
      coverColor: editNbCoverColor,
    });
    setEditingNotebook(null);
  };

  const [editingFolder, setEditingFolder] = useState<Folder | null>(null);
  const [editFolderName, setEditFolderName] = useState('');

  const handleSubmitEditFolder = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingFolder || !editFolderName.trim() || !onRenameFolder) return;
    onRenameFolder(editingFolder.id, editFolderName.trim());
    setEditingFolder(null);
  };

  const handleSubmitNewFolder = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFolderName.trim() || !onCreateFolder) return;
    onCreateFolder(newFolderName.trim(), newFolderColor);
    setNewFolderName('');
    setShowFolderModal(false);
  };

  const activeFolderName = activeFolderId
    ? folders.find((f) => f.id === activeFolderId)?.name
    : null;

  return (
    <div
      className={`flex h-full w-full overflow-hidden ${theme.libraryBg} ${theme.libraryTextPrimary} select-none transition-colors`}
    >
      {/* Backdrop oscuro para drawer lateral en pantallas compactas (< 1024 px) */}
      {showMobileSidebar && (
        <div
          onClick={() => setShowMobileSidebar(false)}
          className="fixed inset-0 z-30 bg-black/55 backdrop-blur-xs lg:hidden"
        />
      )}

      {/* Left Sidebar: Brand & Folders */}
      <aside
        className={`${
          showMobileSidebar ? 'fixed inset-y-0 left-0 flex' : 'hidden lg:flex'
        } lg:relative z-40 lg:z-10 w-64 md:w-72 border-r ${theme.librarySidebarBorder} ${theme.librarySidebar} flex-col justify-between p-4 md:p-5 shrink-0 transition-colors`}
      >
        <div className="space-y-6">
          {/* App Brand Header */}
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 flex items-center justify-center shrink-0">
              <img src="/app-icon-256.png" alt="Logo de Tintel" className="w-full h-full object-contain drop-shadow-md" />
            </div>
            <div>
              <h1 className={`text-base font-bold tracking-tight ${theme.libraryTextPrimary}`}>
                Tintel
              </h1>
              <p className={`text-[11px] ${theme.libraryTextMuted}`}>Cuadernos y Notas Digitales</p>
            </div>
          </div>

          {/* Primary Navigation */}
          <nav className="space-y-1">
            <p className={`px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider ${theme.libraryTextMuted}`}>
              Vistas
            </p>
            <button
              type="button"
              onClick={() => {
                setIsTrashView(false);
                setOnlyFavorites(false);
                onSelectFolder(null);
                setShowMobileSidebar(false);
              }}
              className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium transition cursor-pointer ${
                !isTrashView && !onlyFavorites && activeFolderId === null
                  ? theme.librarySidebarItemActive
                  : theme.librarySidebarItem
              }`}
            >
              <span className="flex items-center gap-2">
                <BookOpen className="w-4 h-4 text-[var(--gf-accent)]" />
                <span>Todos los cuadernos</span>
              </span>
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--gf-surface-elevated)] text-[var(--gf-text-secondary)]">
                {activeNotebooks.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setIsTrashView(false);
                setOnlyFavorites(true);
                onSelectFolder(null);
                setShowMobileSidebar(false);
              }}
              className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium transition cursor-pointer ${
                !isTrashView && onlyFavorites
                  ? theme.librarySidebarItemActive
                  : theme.librarySidebarItem
              }`}
            >
              <span className="flex items-center gap-2">
                <Star className="w-4 h-4 text-amber-400" />
                <span>Favoritos</span>
              </span>
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--gf-surface-elevated)] text-[var(--gf-text-secondary)]">
                {activeNotebooks.filter((n) => n.favorite).length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setIsTrashView(true);
                setOnlyFavorites(false);
                onSelectFolder(null);
                setShowMobileSidebar(false);
              }}
              className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium transition cursor-pointer ${
                isTrashView
                  ? theme.librarySidebarItemActive
                  : theme.librarySidebarItem
              }`}
            >
              <span className="flex items-center gap-2">
                <Trash2 className="w-4 h-4 text-rose-400" />
                <span>Papelera</span>
              </span>
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--gf-surface-elevated)] text-[var(--gf-text-secondary)]">
                {trashNotebooks.length}
              </span>
            </button>
          </nav>

          {/* Folders List with Add Folder */}
          <div className="space-y-1">
            <div className="flex items-center justify-between px-2 pb-1">
              <span className={`text-[10px] font-semibold uppercase tracking-wider ${theme.libraryTextMuted}`}>
                Carpetas
              </span>
              {onCreateFolder && (
                <button
                  type="button"
                  onClick={() => setShowFolderModal(true)}
                  className="p-1 rounded-lg text-[var(--gf-text-muted)] hover:text-[var(--gf-accent)] hover:bg-[var(--gf-surface-hover)] transition cursor-pointer"
                  title="Crear nueva carpeta"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="space-y-0.5 max-h-56 overflow-y-auto pr-1">
              {folders.length === 0 && (
                <p className={`px-2.5 py-2 text-[11px] italic ${theme.libraryTextMuted}`}>
                  Sin carpetas creadas
                </p>
              )}
              {folders.map((folder) => {
                const isSelected = !isTrashView && !onlyFavorites && activeFolderId === folder.id;
                const count = activeNotebooks.filter((n) => n.folderId === folder.id).length;
                return (
                  <div
                    key={folder.id}
                    role="button"
                    tabIndex={0}
                    className={`group flex items-center justify-between px-2.5 py-1.5 rounded-xl text-xs font-medium transition cursor-pointer ${
                      isSelected
                        ? theme.librarySidebarItemActive
                        : theme.librarySidebarItem
                    }`}
                    onClick={() => {
                      setIsTrashView(false);
                      setOnlyFavorites(false);
                      onSelectFolder(folder.id);
                      setShowMobileSidebar(false);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setIsTrashView(false);
                        setOnlyFavorites(false);
                        onSelectFolder(folder.id);
                      }
                    }}
                  >
                    <span className="flex items-center gap-2 truncate">
                      <FolderIcon
                        className="w-3.5 h-3.5 shrink-0"
                        style={{ color: folder.color }}
                      />
                      <span className="truncate">{folder.name}</span>
                    </span>
                    <div className="flex items-center gap-1">
                      <span className={`text-[10px] ${theme.libraryTextMuted}`}>{count}</span>
                      {onRenameFolder && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingFolder(folder);
                            setEditFolderName(folder.name);
                          }}
                          className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 p-1 rounded hover:bg-[var(--gf-accent-soft)] text-[var(--gf-text-muted)] hover:text-[var(--gf-accent)] transition cursor-pointer"
                          title="Renombrar carpeta"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                      )}
                      {onDeleteFolder && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            showDialog({
                              kind: 'danger',
                              title: 'Eliminar carpeta',
                              message: `¿Eliminar la carpeta "${folder.name}"? Sus cuadernos pasarán a la vista general sin perderse.`,
                              confirmLabel: 'Eliminar carpeta',
                              onConfirm: () => onDeleteFolder(folder.id),
                            });
                          }}
                          className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 p-1 rounded hover:bg-rose-500/20 text-[var(--gf-text-muted)] hover:text-rose-400 transition cursor-pointer"
                          title="Eliminar carpeta"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Punto 16: Menú unificado en esquina inferior izquierda (Tema, Google Drive y Copia de Seguridad) */}
        <div ref={footerMenuRef} className={`relative border-t ${theme.librarySidebarBorder} pt-3`}>
          <input
            ref={backupFileInputRef}
            type="file"
            accept=".tintel,.json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                handleImportBackup(file);
                e.target.value = '';
              }
            }}
          />

          {showFooterMenu && (
            <div
              className={`absolute bottom-[calc(100%+8px)] left-0 w-72 rounded-2xl ${theme.modalBg} border ${theme.modalBorder} shadow-2xl p-3 space-y-3 z-50 bn-popover-up-in`}
            >
              {/* 1. Cambiar de Tema */}
              <div className="space-y-1">
                <span
                  className={`px-1 text-[10px] font-semibold uppercase tracking-wider ${theme.libraryTextMuted}`}
                >
                  Apariencia
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setShowFooterMenu(false);
                    onOpenThemeModal?.();
                  }}
                  className="w-full py-2 px-3 rounded-xl bg-[var(--gf-surface-elevated)] hover:bg-[var(--gf-surface-hover)] border border-[var(--gf-border)] text-[var(--gf-text-secondary)] text-xs font-medium transition flex items-center justify-between cursor-pointer"
                  title="Cambiar tema visual de la aplicación"
                >
                  <span className="flex items-center gap-2">
                    <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                    <span>Cambiar de tema</span>
                  </span>
                  <span className="text-[10px] text-[var(--gf-accent)] font-semibold uppercase">
                    {appTheme}
                  </span>
                </button>
              </div>

              {/* 2. Conectar a Cuenta de Google (Sincronización en la nube) */}
              <div className={`border-t ${theme.librarySidebarBorder} pt-2.5`}>
                <CloudSyncPanel
                  appTheme={appTheme}
                  customConfig={customConfig}
                  onSyncCompleted={onRefreshLibrary}
                />
              </div>

              {/* 3. Copia de Seguridad (.tintel) */}
              <div className={`border-t ${theme.librarySidebarBorder} pt-2.5 space-y-1.5`}>
                <span
                  className={`px-1 text-[10px] font-semibold uppercase tracking-wider ${theme.libraryTextMuted} block`}
                >
                  Copia de Seguridad (.tintel)
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    disabled={isExportingBackup}
                    onClick={handleExportBackup}
                    className="py-1.5 px-2 rounded-xl bg-[var(--gf-accent-soft)] hover:brightness-110 text-[var(--gf-accent)] border border-[var(--gf-accent-border)] text-[11px] font-medium transition flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                    title="Descargar copia de seguridad completa (.tintel)"
                  >
                    <Download className="w-3.5 h-3.5 shrink-0" />
                    <span>{isExportingBackup ? 'Exportando...' : 'Exportar'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={isImportingBackup}
                    onClick={() => backupFileInputRef.current?.click()}
                    className={`py-1.5 px-2 rounded-xl ${
                      theme.isDark
                        ? 'bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border-emerald-500/20'
                        : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-600 border-emerald-200'
                    } border text-[11px] font-medium transition flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50`}
                    title="Restaurar o importar archivo de respaldo (.tintel)"
                  >
                    <Upload className="w-3.5 h-3.5 shrink-0" />
                    <span>{isImportingBackup ? 'Cargando...' : 'Restaurar'}</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={() => setShowFooterMenu((v) => !v)}
            className={`w-full py-2 px-3 rounded-xl ${
              showFooterMenu
                ? 'bg-[var(--gf-accent-soft)] border-[var(--gf-accent-border)] text-[var(--gf-text)]'
                : 'bg-[var(--gf-surface-elevated)] hover:bg-[var(--gf-surface-hover)] border-[var(--gf-border)] text-[var(--gf-text-secondary)]'
            } border text-xs font-medium transition flex items-center justify-between cursor-pointer`}
            title="Tema visual, cuenta de Google y copia de seguridad"
          >
            <span className="flex items-center gap-2 truncate">
              <Settings className="w-3.5 h-3.5 text-[var(--gf-accent)] shrink-0" />
              <span className="truncate">Ajustes y Respaldo</span>
            </span>
            <ChevronUp
              className={`w-3.5 h-3.5 opacity-70 transition-transform duration-150 shrink-0 ${
                showFooterMenu ? 'rotate-180 text-[var(--gf-accent)]' : ''
              }`}
            />
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="relative z-10 flex-1 flex flex-col h-full overflow-y-auto">
        {/* Top Header: Title, Sort & Action Controls */}
        <header
          className={`sticky top-0 z-20 flex flex-wrap items-center justify-between gap-4 px-6 md:px-8 py-4 ${theme.libraryHeader} transition-colors`}
        >
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setShowMobileSidebar(true)}
              className={`lg:hidden p-2 rounded-xl border ${theme.librarySidebarBorder} ${theme.toolbarButtonHover} transition cursor-pointer`}
              title="Mostrar carpetas y vistas"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div>
              <h2 className={`text-lg md:text-xl font-bold ${theme.libraryTextPrimary} tracking-tight`}>
                {isTrashView
                  ? 'Papelera de Cuadernos'
                  : onlyFavorites
                  ? 'Favoritos Destacados'
                  : activeFolderName
                  ? activeFolderName
                  : 'Todos los Cuadernos'}
              </h2>
              <p className={`text-xs ${theme.libraryTextMuted} mt-0.5`}>
                {sortedAndFilteredNotebooks.length}{' '}
                {sortedAndFilteredNotebooks.length === 1 ? 'cuaderno' : 'cuadernos'}{' '}
                {isTrashView ? 'en papelera' : 'encontrados'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            {/* Search Input */}
            <div className="relative">
              <Search className={`w-3.5 h-3.5 ${theme.libraryTextMuted} absolute left-3 top-1/2 -translate-y-1/2`} />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="Buscar cuadernos..."
                className={`w-48 sm:w-56 pl-8 pr-7 py-1.5 rounded-xl ${theme.librarySearchBg} border ${theme.librarySearchBorder} text-xs ${theme.librarySearchText} ${theme.librarySearchPlaceholder} focus:outline-none focus:border-[var(--gf-accent)] transition`}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => onSearchChange('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--gf-text-muted)] hover:text-[var(--gf-text)]"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            <input
              type="file"
              ref={fileInputRef}
              accept="application/pdf,.pdf"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  onImportPdf(file);
                  e.target.value = '';
                }
              }}
            />

            <input
              type="file"
              ref={singleNotebookInputRef}
              accept=".tintelbook,application/json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  void handleImportSingleNotebookFile(file);
                  e.target.value = '';
                }
              }}
            />

            {isTrashView ? (
              <button
                type="button"
                disabled={trashNotebooks.length === 0}
                onClick={() => {
                  showDialog({
                    kind: 'danger',
                    title: 'Vaciar papelera',
                    message:
                      '¿Deseas vaciar la papelera de forma definitiva? Esta acción no se puede deshacer.',
                    confirmLabel: 'Vaciar papelera',
                    onConfirm: () => onEmptyTrash?.(),
                  });
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 font-semibold text-xs transition cursor-pointer disabled:opacity-40"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Vaciar Papelera</span>
              </button>
            ) : (
              <>
                {/* Import Notebook (.tintelbook) */}
                <button
                  type="button"
                  disabled={isImportingBackup}
                  onClick={() => singleNotebookInputRef.current?.click()}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border bg-[var(--gf-surface-elevated)] hover:bg-[var(--gf-surface-hover)] border-[var(--gf-border-strong)] text-[var(--gf-text)] text-xs font-medium transition cursor-pointer disabled:opacity-50"
                  title="Importar cuaderno individual (.tintelbook)"
                >
                  <Upload className="w-3.5 h-3.5 text-sky-400" />
                  <span className="hidden sm:inline">Importar cuaderno</span>
                  <span className="sm:hidden">Cuaderno</span>
                </button>

                {/* Import PDF */}
                <button
                  type="button"
                  disabled={isImportingPdf}
                  onClick={() => fileInputRef.current?.click()}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border bg-[var(--gf-surface-elevated)] hover:bg-[var(--gf-surface-hover)] border-[var(--gf-border-strong)] text-[var(--gf-text)] text-xs font-medium transition cursor-pointer disabled:opacity-50"
                  title="Importar documento PDF"
                >
                  <FileUp className="w-3.5 h-3.5 text-emerald-500" />
                  <span>Importar PDF</span>
                </button>

                {/* New Notebook Button */}
                <button
                  type="button"
                  onClick={() => {
                    setNewFolderId(activeFolderId || '');
                    setShowCreateModal(true);
                  }}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[var(--gf-accent)] hover:bg-[var(--gf-accent-hover)] text-[var(--gf-accent-fg)] font-semibold text-xs shadow-md transition cursor-pointer"
                >
                  <Plus className="w-4 h-4 stroke-[2.5]" />
                  <span>Nuevo</span>
                </button>
              </>
            )}
          </div>
        </header>

        {/* Notebooks Grid */}
        <div className="p-4 sm:p-6 md:p-8 grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-5 sm:gap-6">
          {sortedAndFilteredNotebooks.map((nb) => (
            <div
              key={nb.id}
              role="button"
              tabIndex={0}
              onClick={() => {
                if (!isTrashView) {
                  onOpenNotebook(nb.id);
                }
              }}
              onKeyDown={(e) => {
                if (!isTrashView && (e.key === 'Enter' || e.key === ' ')) {
                  e.preventDefault();
                  onOpenNotebook(nb.id);
                }
              }}
              className={`group relative h-64 rounded-2xl ${theme.libraryCardBg} border ${theme.libraryCardBorder} ${theme.libraryCardHover} transition-all duration-200 flex flex-col overflow-hidden shadow-lg hover:-translate-y-1 ${isTrashView ? 'cursor-default' : 'cursor-pointer'}`}
            >
              {/* Realistic Notebook Cover */}
              <div
                className="relative flex-1 p-5 flex flex-col justify-between overflow-hidden"
                style={{ backgroundColor: nb.coverColor }}
              >
                {/* 3D Spine on Left */}
                <div className="absolute inset-y-0 left-0 w-3.5 bg-black/30 border-r border-white/15 shadow-inner" />

                {/* Pattern Overlay */}
                {nb.coverPattern === 'geometric' && (
                  <div
                    className="absolute inset-0 opacity-15 pointer-events-none"
                    style={{
                      backgroundImage:
                        'radial-gradient(circle at 80% 20%, white 2px, transparent 2px), linear-gradient(135deg, rgba(255,255,255,0.2) 25%, transparent 25%)',
                      backgroundSize: '24px 24px, 48px 48px',
                    }}
                  />
                )}
                {nb.coverPattern === 'ruled-band' && (
                  <div className="absolute inset-x-0 top-8 h-10 bg-white/15 backdrop-blur-sm border-y border-white/20 pointer-events-none" />
                )}
                {nb.coverPattern === 'gradient' && (
                  <div
                    className="absolute inset-0 pointer-events-none"
                    style={{
                      background:
                        'linear-gradient(135deg, rgba(255,255,255,0.18) 0%, rgba(0,0,0,0.25) 100%)',
                    }}
                  />
                )}
                {nb.coverPattern === 'classic' && (
                  <div className="absolute inset-2.5 left-5 rounded-xl border border-white/20 pointer-events-none" />
                )}

                {/* Top Badge & Actions */}
                <div className="relative z-20 flex items-center justify-between gap-2 pl-2">
                  <span className="min-w-0 truncate px-2 py-0.5 rounded-md bg-black/30 backdrop-blur-md text-[10px] font-semibold uppercase tracking-wider text-white/90">
                    {PAPER_TEMPLATE_LABELS[nb.defaultTemplate] || nb.defaultTemplate}
                  </span>

                  <div
                    className="relative shrink-0 flex items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    {isTrashView ? (
                      <>
                        <button
                          type="button"
                          onClick={() => onRestoreNotebook?.(nb.id)}
                          className="p-1.5 rounded-lg bg-emerald-500/40 hover:bg-emerald-500/80 text-white transition cursor-pointer shadow"
                          title="Restaurar cuaderno"
                        >
                          <RotateCcw className="w-3.5 h-3.5 text-emerald-200" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            showDialog({
                              kind: 'danger',
                              title: 'Eliminar definitivamente',
                              message: `¿Eliminar definitivamente el cuaderno "${nb.title}"? Esta acción no se puede deshacer.`,
                              confirmLabel: 'Eliminar',
                              onConfirm: () => onPermanentDeleteNotebook?.(nb.id),
                            });
                          }}
                          className="p-1.5 rounded-lg bg-rose-500/40 hover:bg-rose-500/80 text-white transition cursor-pointer shadow"
                          title="Eliminar definitivamente"
                        >
                          <Trash2 className="w-3.5 h-3.5 text-rose-200" />
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => onToggleFavorite(nb.id)}
                          className={`p-1.5 rounded-lg bg-black/30 hover:bg-black/50 text-white transition cursor-pointer ${
                            nb.favorite
                              ? 'opacity-100'
                              : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100'
                          }`}
                          title={nb.favorite ? 'Quitar de favoritos' : 'Añadir a favoritos'}
                        >
                          <Star
                            className={`w-3.5 h-3.5 ${
                              nb.favorite ? 'fill-amber-400 text-amber-400' : 'text-white/80'
                            }`}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setOpenCardMenuId((cur) => (cur === nb.id ? null : nb.id))
                          }
                          className={`p-1.5 rounded-lg bg-black/30 hover:bg-black/55 text-white/85 hover:text-white transition cursor-pointer ${
                            openCardMenuId === nb.id
                              ? 'opacity-100 bg-black/60'
                              : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100'
                          }`}
                          title="Opciones del cuaderno"
                        >
                          <MoreVertical className="w-3.5 h-3.5" />
                        </button>

                        {openCardMenuId === nb.id && (
                          <div
                            className="absolute right-0 top-9 z-30 w-44 rounded-xl bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] border border-[var(--gf-border-strong)] shadow-2xl p-1.5 text-xs bn-popover-in space-y-0.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setOpenCardMenuId(null);
                                void handleExportCardNotebook(nb);
                              }}
                              className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-[var(--gf-surface-hover)] text-left transition cursor-pointer"
                            >
                              <Download className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                              <span className="truncate">Exportar (.tintelbook)</span>
                            </button>
                            {onUpdateNotebook && (
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenCardMenuId(null);
                                  setEditingNotebook(nb);
                                  setEditNbTitle(nb.title);
                                  setEditNbFolderId(nb.folderId || '');
                                  setEditNbCoverColor(nb.coverColor);
                                }}
                                className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-[var(--gf-surface-hover)] text-left transition cursor-pointer"
                              >
                                <Pencil className="w-3.5 h-3.5 text-[var(--gf-accent)] shrink-0" />
                                <span className="truncate">Editar / Mover</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setOpenCardMenuId(null);
                                showDialog({
                                  kind: 'danger',
                                  title: 'Mover a la papelera',
                                  message: `¿Mover el cuaderno "${nb.title}" a la papelera?`,
                                  confirmLabel: 'Mover a papelera',
                                  onConfirm: () => onDeleteNotebook(nb.id),
                                });
                              }}
                              className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-rose-500/15 text-rose-400 text-left transition cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5 shrink-0" />
                              <span className="truncate">Mover a papelera</span>
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {/* Notebook Paper Label Badge */}
                <div className="relative z-10 ml-2 p-3 rounded-xl bg-black/60 backdrop-blur-md border border-white/15 shadow">
                  <h3 className="text-sm font-semibold text-white truncate">
                    {nb.title}
                  </h3>
                  <p className="text-[11px] text-white/75 mt-0.5">
                    {nb.pageCount} {nb.pageCount === 1 ? 'página' : 'páginas'}
                  </p>
                </div>
              </div>

              {/* Card Footer Metadata */}
              <div className="px-4 py-2 bg-[var(--gf-surface-subtle)] border-t border-[var(--gf-border)] flex items-center justify-between text-[11px] text-[var(--gf-text-muted)]">
                <span>
                  {new Date(nb.updatedAt).toLocaleDateString('es-ES', {
                    day: 'numeric',
                    month: 'short',
                  })}
                </span>
                {isTrashView && (
                  <span className="text-rose-400/80 font-normal">En papelera</span>
                )}
              </div>
            </div>
          ))}
        </div>

        {/* Empty State */}
        {contentSearchHits.length > 0 && (
          <div className="mt-6 space-y-2">
            <h3 className={`text-xs font-semibold uppercase tracking-wider ${theme.libraryTextMuted}`}>
              Coincidencias en texto y paginas ({contentSearchHits.length})
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
              {contentSearchHits.map((hit, i) => (
                <button
                  key={`${hit.notebookId}_${hit.pageIndex}_${i}`}
                  type="button"
                  onClick={() => onOpenNotebook(hit.notebookId, hit.pageIndex)}
                  className={`text-left p-3 rounded-xl border transition cursor-pointer ${theme.libraryCardBg} ${theme.libraryCardBorder} hover:border-[var(--gf-accent-border)]`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                    <span className="truncate">{hit.notebookTitle}</span>
                    <span className="text-[10px] text-[var(--gf-accent)] shrink-0">
                      Pag. {hit.pageIndex + 1}
                    </span>
                  </div>
                  <p className={`text-[11px] mt-1 line-clamp-2 ${theme.libraryTextMuted}`}>
                    {hit.snippet}
                  </p>
                </button>
              ))}
            </div>
          </div>
        )}

        {sortedAndFilteredNotebooks.length === 0 && (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-[var(--gf-text-muted)]">
            {isTrashView ? (
              <>
                <Trash2 className="w-12 h-12 opacity-40 mb-3" />
                <p className="text-sm font-semibold text-[var(--gf-text-secondary)]">La papelera está vacía</p>
                <p className="text-xs text-[var(--gf-text-muted)] mt-1 max-w-sm">
                  Los cuadernos que elimines aparecerán aquí antes de ser borrados definitivamente.
                </p>
              </>
            ) : (
              <>
                <BookOpen className="w-12 h-12 opacity-40 mb-3" />
                <p className="text-sm font-semibold text-[var(--gf-text-secondary)]">No se encontraron cuadernos</p>
                <p className="text-xs text-[var(--gf-text-muted)] mt-1 max-w-sm">
                  Prueba cambiando los filtros de búsqueda o crea un nuevo cuaderno con el botón superior.
                </p>
              </>
            )}
          </div>
        )}
      </main>

      {/* Create Notebook Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-md p-4 gf-view-enter">
          <form
            onSubmit={handleSubmitNewNotebook}
            className={`w-full max-w-md rounded-2xl ${theme.modalBg} border ${theme.modalBorder} shadow-2xl p-6 space-y-4 ${theme.libraryTextPrimary}`}
          >
            <div className={`flex items-center justify-between border-b ${theme.modalBorder} pb-3`}>
              <h3 className={`text-sm font-semibold ${theme.libraryTextPrimary}`}>
                Nuevo Cuaderno de Notas
              </h3>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className={`p-1 rounded-lg ${theme.libraryTextMuted} hover:text-[var(--gf-text)] cursor-pointer`}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1">
              <label className={`text-xs font-medium ${theme.libraryTextSecondary}`}>
                Título del cuaderno
              </label>
              <input
                type="text"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                className={`w-full px-3.5 py-2 rounded-xl ${theme.modalInputBg} border ${theme.modalInputBorder} text-xs ${theme.modalInputText} focus:outline-none focus:border-[var(--gf-accent)]`}
                autoFocus
              />
            </div>

            <div className="space-y-1">
              <label className={`text-xs font-medium ${theme.libraryTextSecondary}`}>
                Carpeta
              </label>
              <ThemedSelect
                value={newFolderId}
                onChange={setNewFolderId}
                className={`${theme.modalInputBg} ${theme.modalInputBorder} ${theme.modalInputText}`}
                options={[
                  { value: '', label: 'Sin carpeta (Vista general)' },
                  ...folders.map((fld) => ({ value: fld.id, label: fld.name })),
                ]}
              />
            </div>

            <div className="space-y-1.5">
              <label className={`text-xs font-medium ${theme.libraryTextSecondary}`}>
                Color de portada
              </label>
              <div className="flex flex-wrap items-center gap-2">
                {COVER_COLORS.map((c) => (
                  <button
                    key={c.hex}
                    type="button"
                    onClick={() => setNewCoverColor(c.hex)}
                    className={`w-7 h-7 rounded-full transition cursor-pointer ${
                      newCoverColor.toLowerCase() === c.hex.toLowerCase()
                        ? 'scale-110 ring-2 ring-[var(--gf-accent)] ring-offset-2 ring-offset-[var(--gf-surface)]'
                        : 'opacity-80 hover:opacity-100'
                    }`}
                    style={{ backgroundColor: c.hex }}
                    title={c.name}
                  />
                ))}
                {(() => {
                  const isCustom = !COVER_COLORS.some(
                    (c) => c.hex.toLowerCase() === newCoverColor.toLowerCase()
                  );
                  return (
                    <label
                      className={`relative w-7 h-7 rounded-full transition cursor-pointer flex items-center justify-center ml-0.5 ${
                        isCustom
                          ? 'scale-110 ring-2 ring-[var(--gf-accent)] ring-offset-2 ring-offset-[var(--gf-surface)] border border-[var(--gf-border-strong)]'
                          : 'border-[1.5px] border-dashed border-[var(--gf-border-strong)] hover:border-[var(--gf-accent)] hover:bg-[var(--gf-surface-hover)]'
                      }`}
                      style={isCustom ? { backgroundColor: newCoverColor } : undefined}
                      title="Color de portada personalizado"
                    >
                      <input
                        type="color"
                        value={newCoverColor}
                        onChange={(e) => setNewCoverColor(e.target.value)}
                        className="sr-only"
                        aria-label="Color de portada personalizado"
                      />
                      <span className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-[var(--gf-text)] text-[var(--gf-capsule-bg)] flex items-center justify-center text-[10px] font-bold leading-none shadow">
                        +
                      </span>
                    </label>
                  );
                })()}
                {!COVER_COLORS.some((c) => c.hex.toLowerCase() === newCoverColor.toLowerCase()) && (
                  <span className="text-[11px] font-mono opacity-75 ml-1">
                    {newCoverColor.toUpperCase()}
                  </span>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className={`text-xs font-medium ${theme.libraryTextSecondary}`}>
                  Plantilla de papel
                </label>
                <ThemedSelect
                  value={newTemplate}
                  onChange={(val) => setNewTemplate(val as PaperTemplate)}
                  className={`${theme.modalInputBg} ${theme.modalInputBorder} ${theme.modalInputText}`}
                  options={[
                    { value: 'cornell', label: 'Cornell Notes' },
                    { value: 'grid', label: 'Cuadrícula (5mm)' },
                    { value: 'ruled', label: 'Rayado Clásico' },
                    { value: 'dotted', label: 'Punteado (Dot Grid)' },
                    { value: 'blank', label: 'Hoja en Blanco' },
                  ]}
                />
              </div>

              <div className="space-y-1">
                <label className={`text-xs font-medium ${theme.libraryTextSecondary}`}>
                  Tono de hoja
                </label>
                <ThemedSelect
                  value={newPaperColor}
                  onChange={(val) => setNewPaperColor(val as PaperColor)}
                  className={`${theme.modalInputBg} ${theme.modalInputBorder} ${theme.modalInputText}`}
                  options={[
                    { value: 'cream', label: 'Crema Clásico' },
                    { value: 'white', label: 'Blanco Puro' },
                    { value: 'dark', label: 'Modo Noche' },
                    { value: 'blueprint', label: 'Blueprint Técnico' },
                  ]}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className={`text-xs font-medium ${theme.libraryTextSecondary}`}>
                  Tamaño de hoja
                </label>
                <span className={`text-[10px] ${theme.libraryTextMuted}`}>
                  {formatPageSizeSummary(
                    buildPageSizeSpec(
                      newPagePreset,
                      newPageOrientation,
                      clampCustomMm((parseFloat(newCustomWidthCm) || 21) * 10, 210),
                      clampCustomMm((parseFloat(newCustomHeightCm) || 29.7) * 10, 297)
                    )
                  )}
                </span>
              </div>

              <div className="grid grid-cols-4 gap-1.5 text-[11px]">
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
                      setNewPagePreset(item.id);
                      if (item.id === 'widescreen') {
                        setNewPageOrientation('landscape');
                      }
                    }}
                    className={`py-1 px-1.5 rounded-lg border transition cursor-pointer ${
                      newPagePreset === item.id
                        ? 'bg-[var(--gf-accent-soft)] border-[var(--gf-accent-border)] text-[var(--gf-accent)] font-semibold'
                        : 'bg-[var(--gf-surface-subtle)] border-[var(--gf-border)] text-[var(--gf-text-muted)] hover:bg-[var(--gf-surface-hover)]'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5 pt-0.5">
                {(['portrait', 'landscape'] as const).map((orient) => (
                  <button
                    key={orient}
                    type="button"
                    onClick={() => {
                      if (newPagePreset === 'custom' && orient !== newPageOrientation) {
                        setNewCustomWidthCm(newCustomHeightCm);
                        setNewCustomHeightCm(newCustomWidthCm);
                      }
                      setNewPageOrientation(orient);
                    }}
                    className={`flex-1 py-1 rounded-lg border text-[11px] transition cursor-pointer ${
                      newPageOrientation === orient
                        ? 'bg-[var(--gf-accent-soft)] border-[var(--gf-accent-border)] text-[var(--gf-accent)] font-semibold'
                        : 'bg-[var(--gf-surface-subtle)] border-[var(--gf-border)] text-[var(--gf-text-muted)] hover:bg-[var(--gf-surface-hover)]'
                    }`}
                  >
                    {orient === 'portrait' ? 'Vertical' : 'Horizontal'}
                  </button>
                ))}
              </div>

              {newPagePreset === 'custom' && (
                <div className="grid grid-cols-2 gap-2 pt-0.5">
                  <label className="flex items-center gap-1.5 text-[11px] bg-[var(--gf-surface-subtle)] border border-[var(--gf-border)] rounded-lg px-2.5 py-1">
                    <span className="opacity-65">Ancho</span>
                    <input
                      type="number"
                      min={8}
                      max={60}
                      step={0.5}
                      value={newCustomWidthCm}
                      onChange={(e) => setNewCustomWidthCm(e.target.value)}
                      className="gf-no-spinner w-full min-w-0 bg-transparent text-right outline-none font-mono"
                    />
                    <span className="opacity-65">cm</span>
                  </label>
                  <label className="flex items-center gap-1.5 text-[11px] bg-[var(--gf-surface-subtle)] border border-[var(--gf-border)] rounded-lg px-2.5 py-1">
                    <span className="opacity-65">Alto</span>
                    <input
                      type="number"
                      min={8}
                      max={60}
                      step={0.5}
                      value={newCustomHeightCm}
                      onChange={(e) => setNewCustomHeightCm(e.target.value)}
                      className="gf-no-spinner w-full min-w-0 bg-transparent text-right outline-none font-mono"
                    />
                    <span className="opacity-65">cm</span>
                  </label>
                </div>
              )}
            </div>

            <div className="space-y-1">
              <label className={`text-xs font-medium ${theme.libraryTextSecondary}`}>
                Estilo de portada
              </label>
              <div className="grid grid-cols-3 gap-2 text-xs">
                {(
                  [
                    { id: 'geometric', label: 'Geométrico' },
                    { id: 'ruled-band', label: 'Franja Clásica' },
                    { id: 'minimal', label: 'Minimalista' },
                  ] as const
                ).map((pat) => (
                  <button
                    key={pat.id}
                    type="button"
                    onClick={() => setNewCoverPattern(pat.id)}
                    className={`py-1.5 rounded-xl border transition cursor-pointer text-xs ${
                      newCoverPattern === pat.id
                        ? 'bg-[var(--gf-accent-soft)] border-[var(--gf-accent-border)] text-[var(--gf-accent)] font-medium'
                        : 'bg-[var(--gf-surface-subtle)] border-[var(--gf-border)] text-[var(--gf-text-muted)] hover:bg-[var(--gf-surface-hover)]'
                    }`}
                  >
                    {pat.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-[var(--gf-border)]">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="px-3.5 py-1.5 rounded-xl text-xs cursor-pointer bg-[var(--gf-surface-elevated)] hover:bg-[var(--gf-surface-hover)] text-[var(--gf-text-secondary)] border border-[var(--gf-border)]"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded-xl bg-[var(--gf-accent)] hover:bg-[var(--gf-accent-hover)] text-[var(--gf-accent-fg)] font-semibold text-xs cursor-pointer"
              >
                Crear y Abrir
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Create Folder Modal */}
      {showFolderModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-md p-4 gf-view-enter">
          <form
            onSubmit={handleSubmitNewFolder}
            className={`w-full max-w-sm rounded-2xl ${theme.modalBg} border ${theme.modalBorder} shadow-2xl p-5 space-y-4 ${theme.libraryTextPrimary} bn-modal-in`}
          >
            <div className={`flex items-center justify-between border-b ${theme.modalBorder} pb-2.5`}>
              <h3 className={`text-sm font-semibold ${theme.libraryTextPrimary}`}>
                Nueva Carpeta de Trabajo
              </h3>
              <button
                type="button"
                onClick={() => setShowFolderModal(false)}
                className="p-1 rounded-lg text-[var(--gf-text-muted)] hover:text-[var(--gf-text)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1">
              <label className={`text-xs font-medium ${theme.libraryTextSecondary}`}>
                Nombre de la carpeta
              </label>
              <input
                type="text"
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder="Ej. Matemáticas, Proyecto X..."
                className={`w-full px-3.5 py-2 rounded-xl ${theme.modalInputBg} border ${theme.modalInputBorder} text-xs ${theme.modalInputText} focus:outline-none focus:border-[var(--gf-accent)]`}
                autoFocus
              />
            </div>

            <div className="space-y-1.5">
              <label className={`text-xs font-medium ${theme.libraryTextSecondary}`}>
                Color de etiqueta
              </label>
              <div className="flex items-center gap-2">
                {FOLDER_COLORS.map((clr) => (
                  <button
                    key={clr}
                    type="button"
                    onClick={() => setNewFolderColor(clr)}
                    className={`w-6 h-6 rounded-full transition cursor-pointer ${
                      newFolderColor === clr
                        ? 'scale-110 ring-2 ring-[var(--gf-accent)] ring-offset-2 ring-offset-[var(--gf-surface)]'
                        : 'opacity-80 hover:opacity-100'
                    }`}
                    style={{ backgroundColor: clr }}
                  />
                ))}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-[var(--gf-border)]">
              <button
                type="button"
                onClick={() => setShowFolderModal(false)}
                className="px-3.5 py-1.5 rounded-xl bg-[var(--gf-surface-elevated)] hover:bg-[var(--gf-surface-hover)] text-xs text-[var(--gf-text-secondary)] border border-[var(--gf-border)] cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded-xl bg-[var(--gf-accent)] hover:bg-[var(--gf-accent-hover)] text-[var(--gf-accent-fg)] font-semibold text-xs cursor-pointer"
              >
                Crear Carpeta
              </button>
            </div>
          </form>
        </div>
      )}

      {/* PDF Importing Progress Modal */}
      {isImportingPdf && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-4">
          <div className="w-full max-w-sm rounded-2xl bg-[var(--gf-surface)] border border-[var(--gf-border-strong)] p-6 flex flex-col items-center gap-4 text-center bn-modal-in shadow-2xl">
            <div className="w-12 h-12 rounded-2xl bg-emerald-500/15 border border-emerald-400/30 flex items-center justify-center">
              <FileUp className="w-6 h-6 text-emerald-400 animate-pulse" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--gf-text)]">Importando documento PDF</h3>
              <p className="text-xs text-[var(--gf-text-muted)] mt-1">
                {importProgress
                  ? `Renderizando página ${importProgress.current} de ${importProgress.total}...`
                  : 'Procesando páginas del archivo...'}
              </p>
            </div>
            <div className="w-full bg-[var(--gf-border)] rounded-full h-2 overflow-hidden">
              <div
                className="bg-[var(--gf-accent)] h-full transition-all duration-300"
                style={{
                  width: importProgress
                    ? `${Math.round((importProgress.current / importProgress.total) * 100)}%`
                    : '30%',
                }}
              />
            </div>
          </div>
        </div>
      )}
      {/* Backup Notification Toast */}
      {backupToast && (
        <div className="fixed bottom-5 right-5 z-50 pointer-events-none flex items-center gap-2.5 px-4 py-2.5 rounded-2xl bg-[var(--gf-surface)] border border-[var(--gf-accent-border)] text-[var(--gf-text)] text-xs font-semibold shadow-2xl bn-toast-in">
          <CheckCircle2 className="w-4 h-4 text-[var(--gf-accent)] shrink-0" />
          <span>{backupToast}</span>
        </div>
      )}

      {/* Edit / Move Notebook Modal */}
      {editingNotebook && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-md p-4">
          <form
            onSubmit={handleSubmitEditNotebook}
            className={`w-full max-w-md rounded-2xl ${theme.modalBg} border ${theme.modalBorder} shadow-2xl p-6 space-y-4 ${theme.libraryTextPrimary} bn-modal-in`}
          >
            <div className={`flex items-center justify-between border-b ${theme.modalBorder} pb-3`}>
              <h3 className={`text-sm font-semibold ${theme.libraryTextPrimary}`}>
                Editar Cuaderno
              </h3>
              <button
                type="button"
                onClick={() => setEditingNotebook(null)}
                className={`p-1 rounded-lg ${theme.libraryTextMuted} cursor-pointer`}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1">
              <label className={`text-xs font-medium ${theme.libraryTextSecondary}`}>
                Título del cuaderno
              </label>
              <input
                type="text"
                value={editNbTitle}
                onChange={(e) => setEditNbTitle(e.target.value)}
                className={`w-full px-3.5 py-2 rounded-xl ${theme.modalInputBg} border ${theme.modalInputBorder} text-xs ${theme.modalInputText} focus:outline-none focus:border-[var(--gf-accent)]`}
                autoFocus
              />
            </div>

            <div className="space-y-1">
              <label className={`text-xs font-medium ${theme.libraryTextSecondary}`}>
                Carpeta
              </label>
              <ThemedSelect
                value={editNbFolderId}
                onChange={setEditNbFolderId}
                className={`${theme.modalInputBg} ${theme.modalInputBorder} ${theme.modalInputText}`}
                options={[
                  { value: '', label: 'Sin carpeta (Vista general)' },
                  ...folders.map((fld) => ({ value: fld.id, label: fld.name })),
                ]}
              />
            </div>

            <div className="space-y-1.5">
              <label className={`text-xs font-medium ${theme.libraryTextSecondary}`}>
                Color de portada
              </label>
              <div className="flex flex-wrap items-center gap-2">
                {COVER_COLORS.map((c) => (
                  <button
                    key={c.hex}
                    type="button"
                    onClick={() => setEditNbCoverColor(c.hex)}
                    className={`w-7 h-7 rounded-full transition cursor-pointer ${
                      editNbCoverColor.toLowerCase() === c.hex.toLowerCase()
                        ? 'scale-110 ring-2 ring-[var(--gf-accent)] ring-offset-2 ring-offset-[var(--gf-surface)]'
                        : 'opacity-80 hover:opacity-100'
                    }`}
                    style={{ backgroundColor: c.hex }}
                    title={c.name}
                  />
                ))}
                {(() => {
                  const isCustom = !COVER_COLORS.some(
                    (c) => c.hex.toLowerCase() === editNbCoverColor.toLowerCase()
                  );
                  return (
                    <label
                      className={`relative w-7 h-7 rounded-full transition cursor-pointer flex items-center justify-center ml-0.5 ${
                        isCustom
                          ? 'scale-110 ring-2 ring-[var(--gf-accent)] ring-offset-2 ring-offset-[var(--gf-surface)] border border-[var(--gf-border-strong)]'
                          : 'border-[1.5px] border-dashed border-[var(--gf-border-strong)] hover:border-[var(--gf-accent)] hover:bg-[var(--gf-surface-hover)]'
                      }`}
                      style={isCustom ? { backgroundColor: editNbCoverColor } : undefined}
                      title="Color de portada personalizado"
                    >
                      <input
                        type="color"
                        value={editNbCoverColor}
                        onChange={(e) => setEditNbCoverColor(e.target.value)}
                        className="sr-only"
                        aria-label="Color de portada personalizado"
                      />
                      <span className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-[var(--gf-text)] text-[var(--gf-capsule-bg)] flex items-center justify-center text-[10px] font-bold leading-none shadow">
                        +
                      </span>
                    </label>
                  );
                })()}
                {!COVER_COLORS.some((c) => c.hex.toLowerCase() === editNbCoverColor.toLowerCase()) && (
                  <span className="text-[11px] font-mono opacity-75 ml-1">
                    {editNbCoverColor.toUpperCase()}
                  </span>
                )}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-[var(--gf-border)]">
              <button
                type="button"
                onClick={() => setEditingNotebook(null)}
                className="px-3.5 py-1.5 rounded-xl text-xs cursor-pointer bg-[var(--gf-surface-elevated)] hover:bg-[var(--gf-surface-hover)] text-[var(--gf-text-secondary)] border border-[var(--gf-border)]"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded-xl bg-[var(--gf-accent)] hover:bg-[var(--gf-accent-hover)] text-[var(--gf-accent-fg)] font-semibold text-xs cursor-pointer"
              >
                Guardar Cambios
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Rename Folder Modal (reemplaza window.prompt bloqueado en Electron) */}
      {editingFolder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-md p-4 gf-view-enter">
          <form
            onSubmit={handleSubmitEditFolder}
            className={`w-full max-w-sm rounded-2xl ${theme.modalBg} border ${theme.modalBorder} shadow-2xl p-6 space-y-4 ${theme.libraryTextPrimary}`}
          >
            <div className={`flex items-center justify-between border-b ${theme.modalBorder} pb-3`}>
              <h3 className={`text-sm font-semibold ${theme.libraryTextPrimary}`}>
                Renombrar Carpeta
              </h3>
              <button
                type="button"
                onClick={() => setEditingFolder(null)}
                className={`p-1 rounded-lg ${theme.libraryTextMuted} cursor-pointer`}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1">
              <label className={`text-xs font-medium ${theme.libraryTextSecondary}`}>
                Nombre de la carpeta
              </label>
              <input
                type="text"
                value={editFolderName}
                onChange={(e) => setEditFolderName(e.target.value)}
                className={`w-full px-3.5 py-2 rounded-xl ${theme.modalInputBg} border ${theme.modalInputBorder} text-xs ${theme.modalInputText} focus:outline-none focus:border-[var(--gf-accent)]`}
                autoFocus
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-[var(--gf-border)]">
              <button
                type="button"
                onClick={() => setEditingFolder(null)}
                className="px-3.5 py-1.5 rounded-xl text-xs cursor-pointer bg-[var(--gf-surface-elevated)] hover:bg-[var(--gf-surface-hover)] text-[var(--gf-text-secondary)] border border-[var(--gf-border)]"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded-xl bg-[var(--gf-accent)] hover:bg-[var(--gf-accent-hover)] text-[var(--gf-accent-fg)] font-semibold text-xs cursor-pointer"
              >
                Guardar
              </button>
            </div>
          </form>
        </div>
      )}
      <AppDialogModal
        dialog={localDialog}
        onClose={() => setLocalDialog(null)}
        appTheme={appTheme}
        customConfig={customConfig}
      />
    </div>
  );
};
