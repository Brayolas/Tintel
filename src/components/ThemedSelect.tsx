import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export interface ThemedSelectOption {
  value: string;
  label: string;
}

export interface ThemedSelectProps {
  value: string;
  options: ThemedSelectOption[];
  onChange: (nextValue: string) => void;
  className?: string;
  placeholder?: string;
}

export const ThemedSelect: React.FC<ThemedSelectProps> = ({
  value,
  options,
  onChange,
  className = '',
  placeholder = 'Seleccionar...',
}) => {
  const [open, setOpen] = useState(false);
  const [menuRect, setMenuRect] = useState<{
    left: number;
    top: number;
    width: number;
    maxHeight: number;
  } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const selectedOption = options.find((o) => o.value === value);

  const updatePosition = () => {
    const btn = triggerRef.current;
    if (!btn || typeof window === 'undefined') return;
    const rect = btn.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const estimatedH = Math.min(224, options.length * 36 + 14);
    const openUpwards = spaceBelow < estimatedH && spaceAbove > spaceBelow;
    const maxHeight = Math.max(120, Math.min(224, openUpwards ? spaceAbove : spaceBelow));
    const top = openUpwards
      ? Math.max(8, rect.top - Math.min(estimatedH, maxHeight) - 6)
      : rect.bottom + 6;
    setMenuRect({
      left: Math.max(8, Math.min(rect.left, window.innerWidth - rect.width - 8)),
      top,
      width: rect.width,
      maxHeight,
    });
  };

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    const handleResize = () => updatePosition();
    window.addEventListener('pointerdown', handleOutside);
    window.addEventListener('keydown', handleKey);
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('pointerdown', handleOutside);
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('resize', handleResize);
    };
  }, [open]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className={`w-full px-3 py-2 rounded-xl border text-xs flex items-center justify-between gap-2 text-left transition cursor-pointer focus:outline-none ${
          open ? 'border-[var(--gf-accent)]' : 'hover:border-[var(--gf-accent-border)]'
        } ${className}`}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="truncate">{selectedOption?.label ?? placeholder}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 opacity-70 shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open &&
        menuRect &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            className="fixed z-[90] rounded-2xl bg-[var(--gf-capsule-bg)] text-[var(--gf-text)] border border-[var(--gf-border-strong)] shadow-2xl p-1.5 overflow-y-auto bn-popover-in space-y-0.5"
            style={{
              left: menuRect.left,
              top: menuRect.top,
              width: menuRect.width,
              maxHeight: menuRect.maxHeight,
            }}
          >
            {options.map((opt) => {
              const isSelected = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs text-left transition cursor-pointer ${
                    isSelected
                      ? 'bg-[var(--gf-accent-soft)] text-[var(--gf-accent)] font-semibold'
                      : 'text-[var(--gf-text-secondary)] hover:bg-[var(--gf-surface-hover)] hover:text-[var(--gf-text)]'
                  }`}
                >
                  <span className="truncate">{opt.label}</span>
                  {isSelected && <Check className="w-3.5 h-3.5 shrink-0" />}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
};
