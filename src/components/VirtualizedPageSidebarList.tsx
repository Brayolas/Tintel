import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Bookmark, Copy, GripVertical, Trash2 } from 'lucide-react';
import type { NotebookPage } from '../types/tintel';
import type { ThemeColors } from '../utils/themeStyles';
import { resolvePageDimensions } from '../utils/pageSizes';
import { PageThumbnail } from './PageThumbnail';

export interface VirtualizedPageSidebarItem {
  pg: NotebookPage;
  idx: number;
}

export interface VirtualizedPageSidebarListProps {
  items: VirtualizedPageSidebarItem[];
  totalPages: number;
  activePageIndex: number;
  draggedPageIdx: number | null;
  dragOverPageIdx: number | null;
  currentTheme: ThemeColors;
  onNavigateToPage: (idx: number) => void;
  onToggleBookmark: (pageId: string) => void;
  onMovePage: (idx: number, direction: 'up' | 'down') => void;
  onDuplicatePage: (pageId: string) => void;
  onDeletePage: (pageId: string) => void;
  onReorderPages: (fromIdx: number, toIdx: number) => void;
  onDragStartPage: (idx: number) => void;
  onDragOverPage: (idx: number) => void;
  onDragLeavePage: (idx: number) => void;
  onDragEndPage: () => void;
}

const GAP_PX = 12;
const CARD_CHROME_HEIGHT_PX = 50; // padding (20) + margin (8) + footer row (22)
const OVERSCAN_COUNT = 3;

export const VirtualizedPageSidebarList: React.FC<VirtualizedPageSidebarListProps> = ({
  items,
  totalPages,
  activePageIndex,
  draggedPageIdx,
  dragOverPageIdx,
  currentTheme,
  onNavigateToPage,
  onToggleBookmark,
  onMovePage,
  onDuplicatePage,
  onDeletePage,
  onReorderPages,
  onDragStartPage,
  onDragOverPage,
  onDragLeavePage,
  onDragEndPage,
}) => {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(640);
  const [innerWidth, setInnerWidth] = useState(212);
  const [isCoarsePointer, setIsCoarsePointer] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(pointer: coarse)').matches
      : false
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(pointer: coarse)');
    const onChange = () => setIsCoarsePointer(mq.matches);
    onChange();
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const updateMetrics = () => {
      setViewportHeight(Math.max(200, el.clientHeight));
      // p-3 (24px) + card p-2.5 (20px) -> ancho util de la miniatura
      const usableW = Math.max(120, el.clientWidth - 44);
      setInnerWidth(usableW);
    };

    updateMetrics();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateMetrics);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', updateMetrics, { passive: true });
    return () => window.removeEventListener('resize', updateMetrics);
  }, []);

  const firstDims = resolvePageDimensions(items[0]?.pg);
  const thumbHeight = Math.max(
    90,
    Math.min(290, Math.round(innerWidth * (firstDims.height / firstDims.width)))
  );
  const itemHeight = thumbHeight + CARD_CHROME_HEIGHT_PX;
  const itemStride = itemHeight + GAP_PX;

  const { startIndex, endIndex, totalHeight } = useMemo(() => {
    const count = items.length;
    if (count === 0) {
      return { startIndex: 0, endIndex: -1, totalHeight: 0 };
    }
    const rawStart = Math.floor(scrollTop / Math.max(1, itemStride));
    const visibleCount = Math.ceil(viewportHeight / Math.max(1, itemStride)) + 1;
    const start = Math.max(0, rawStart - OVERSCAN_COUNT);
    const end = Math.min(count - 1, rawStart + visibleCount + OVERSCAN_COUNT);
    const height = count * itemStride - GAP_PX;
    return { startIndex: start, endIndex: end, totalHeight: Math.max(0, height) };
  }, [items.length, scrollTop, viewportHeight, itemStride]);

  const visibleSlice =
    endIndex >= startIndex ? items.slice(startIndex, endIndex + 1) : [];

  return (
    <div
      ref={scrollContainerRef}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      className="flex-1 min-h-0 overflow-y-auto p-3 pt-2.5"
    >
      {items.length === 0 ? (
        <div className="text-center text-xs opacity-50 py-8">
          No hay páginas en esta vista
        </div>
      ) : (
        <div className="relative w-full" style={{ height: totalHeight }}>
          {visibleSlice.map(({ pg, idx }, localPos) => {
            const virtualPos = startIndex + localPos;
            const isSelected = idx === activePageIndex;
            const isDragging = draggedPageIdx === idx;
            const isDragOver = dragOverPageIdx === idx && draggedPageIdx !== idx;

            return (
              <div
                key={pg.id}
                draggable={!isCoarsePointer}
                onDragStart={(e) => {
                  onDragStartPage(idx);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', String(idx));
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  onDragOverPage(idx);
                }}
                onDragLeave={() => onDragLeavePage(idx)}
                onDrop={(e) => {
                  e.preventDefault();
                  const fromIdx =
                    draggedPageIdx !== null
                      ? draggedPageIdx
                      : Number(e.dataTransfer.getData('text/plain'));
                  onDragEndPage();
                  if (!Number.isNaN(fromIdx)) {
                    onReorderPages(fromIdx, idx);
                  }
                }}
                onDragEnd={onDragEndPage}
                onClick={() => onNavigateToPage(idx)}
                role="button"
                tabIndex={0}
                aria-current={isSelected ? 'page' : undefined}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onNavigateToPage(idx);
                  }
                }}
                className={`group absolute left-0 right-0 p-2.5 rounded-xl border transition cursor-pointer ${
                  isDragging ? 'opacity-45 scale-95' : ''
                } ${
                  isDragOver
                    ? 'ring-2 ring-[var(--gf-accent)] border-[var(--gf-accent)] bg-[var(--gf-accent-soft)]'
                    : isSelected
                    ? 'bg-[var(--gf-accent-soft)] border-[var(--gf-accent-border)] shadow-sm'
                    : `${currentTheme.libraryCardBg} ${currentTheme.libraryCardBorder} hover:border-[var(--gf-accent-border)]`
                }`}
                style={{
                  top: virtualPos * itemStride,
                  height: itemHeight,
                }}
                title="Haz clic para abrir o arrastra para reordenar la página"
              >
                <div
                  className="w-full rounded-lg border border-black/20 mb-2 relative overflow-hidden flex items-center justify-center shadow-inner"
                  style={{
                    height: thumbHeight,
                    backgroundColor:
                      pg.paperColor === 'cream'
                        ? '#fbf8f1'
                        : pg.paperColor === 'white'
                        ? '#ffffff'
                        : pg.paperColor === 'dark'
                        ? '#18181b'
                        : pg.paperColor === 'blueprint'
                        ? '#0c2340'
                        : pg.paperColor?.startsWith('#')
                        ? pg.paperColor
                        : '#ffffff',
                  }}
                >
                  <PageThumbnail page={pg} />

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleBookmark(pg.id);
                    }}
                    className="absolute top-1.5 right-1.5 p-1 rounded bg-black/20 hover:bg-black/40 backdrop-blur-xs transition cursor-pointer"
                    title={pg.bookmarked ? 'Quitar marcador' : 'Marcar página'}
                  >
                    <Bookmark
                      className={`w-3.5 h-3.5 ${
                        pg.bookmarked
                          ? 'text-rose-500 fill-rose-500'
                          : 'text-[var(--gf-text-muted)] hover:text-[var(--gf-text)]'
                      }`}
                    />
                  </button>
                </div>

                <div className="flex items-center justify-between text-xs">
                  <div className="flex items-center gap-1">
                    <GripVertical className="w-3.5 h-3.5 opacity-40 group-hover:opacity-80 cursor-grab active:cursor-grabbing" />
                    <span className="font-medium truncate opacity-90">{idx + 1}</span>
                  </div>

                  <div
                    className="flex items-center gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 transition"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => onMovePage(idx, 'up')}
                      className="p-1 rounded hover:bg-[var(--gf-surface-hover)] opacity-70 hover:opacity-100 disabled:opacity-20 cursor-pointer"
                      title="Mover arriba"
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>

                    <button
                      type="button"
                      disabled={idx === totalPages - 1}
                      onClick={() => onMovePage(idx, 'down')}
                      className="p-1 rounded hover:bg-[var(--gf-surface-hover)] opacity-70 hover:opacity-100 disabled:opacity-20 cursor-pointer"
                      title="Mover abajo"
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>

                    <button
                      type="button"
                      onClick={() => onDuplicatePage(pg.id)}
                      className="p-1 rounded hover:bg-[var(--gf-surface-hover)] text-emerald-400 cursor-pointer"
                      title="Duplicar página"
                    >
                      <Copy className="w-3 h-3" />
                    </button>

                    {totalPages > 1 && (
                      <button
                        type="button"
                        onClick={() => onDeletePage(pg.id)}
                        className="p-1 rounded hover:bg-rose-500/20 text-rose-400 cursor-pointer"
                        title="Eliminar página"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
