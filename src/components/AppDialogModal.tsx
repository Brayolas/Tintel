import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Info, X } from 'lucide-react';
import type { AppTheme, CustomThemeConfig } from '../types/tintel';
import { getThemeConfig } from '../utils/themeStyles';

export interface AppDialogConfig {
  kind: 'alert' | 'confirm' | 'danger';
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm?: () => void | Promise<void>;
  onCancel?: () => void;
}

export interface AppDialogModalProps {
  dialog: AppDialogConfig | null;
  onClose: () => void;
  appTheme?: AppTheme;
  customConfig?: CustomThemeConfig;
}

export const AppDialogModal: React.FC<AppDialogModalProps> = ({
  dialog,
  onClose,
  appTheme = 'dark',
  customConfig,
}) => {
  const theme = getThemeConfig(appTheme, customConfig);

  useEffect(() => {
    if (!dialog) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        dialog.onCancel?.();
        onClose();
      } else if (e.key === 'Enter' && dialog.kind === 'alert') {
        e.preventDefault();
        e.stopPropagation();
        dialog.onConfirm?.();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [dialog, onClose]);

  if (!dialog) return null;

  const isDanger = dialog.kind === 'danger';
  const isConfirm = dialog.kind === 'confirm' || isDanger;

  const handleCancel = () => {
    dialog.onCancel?.();
    onClose();
  };

  const handleConfirm = async () => {
    const fn = dialog.onConfirm;
    onClose();
    if (fn) {
      await fn();
    }
  };

  const content = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="bn-dialog-title"
      onPointerDown={handleCancel}
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 select-none"
    >
      <div
        onPointerDown={(e) => e.stopPropagation()}
        className={`w-full max-w-md rounded-2xl ${theme.modalBg} border ${theme.modalBorder} shadow-2xl p-5 space-y-4 ${theme.libraryTextPrimary} bn-modal-in`}
      >
        <div className={`flex items-start justify-between gap-3 border-b ${theme.modalBorder} pb-3`}>
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`p-2 rounded-xl shrink-0 ${
              isDanger
                  ? 'bg-rose-500/15 text-rose-400 border border-rose-500/30'
                  : 'bg-[var(--gf-accent-soft)] text-[var(--gf-accent)] border border-[var(--gf-accent-border)]'
              }`}
            >
              {isDanger ? (
                <AlertTriangle className="w-4 h-4" />
              ) : (
                <Info className="w-4 h-4" />
              )}
            </div>
            <h3
              id="bn-dialog-title"
              className={`text-sm font-semibold truncate ${theme.libraryTextPrimary}`}
            >
              {dialog.title}
            </h3>
          </div>
          <button
            type="button"
            onClick={handleCancel}
            className={`p-1 rounded-lg ${theme.libraryTextMuted} opacity-75 hover:opacity-100 cursor-pointer shrink-0`}
            title="Cerrar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className={`text-xs leading-relaxed whitespace-pre-line ${theme.libraryTextSecondary}`}>
          {dialog.message}
        </p>

        <div
          className="flex justify-end gap-2 pt-2 border-t border-[var(--gf-border)]"
        >
          {isConfirm && (
            <button
              type="button"
              onClick={handleCancel}
              className="px-3.5 py-1.5 rounded-xl text-xs font-medium cursor-pointer transition bg-[var(--gf-surface-elevated)] hover:bg-[var(--gf-surface-hover)] text-[var(--gf-text-secondary)] border border-[var(--gf-border)]"
            >
              {dialog.cancelLabel || 'Cancelar'}
            </button>
          )}
          <button
            type="button"
            autoFocus
            onClick={() => void handleConfirm()}
            className={`px-4 py-1.5 rounded-xl text-xs font-semibold cursor-pointer transition ${
              isDanger
                ? 'bg-rose-500 hover:bg-rose-400 text-white'
                : 'bg-[var(--gf-accent)] hover:bg-[var(--gf-accent-hover)] text-[var(--gf-accent-fg)]'
            }`}
          >
            {dialog.confirmLabel || (isConfirm ? 'Confirmar' : 'Aceptar')}
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
};
