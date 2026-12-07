import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  CloudOff,
  LogOut,
  RefreshCw,
  Settings2,
  Trash2,
} from 'lucide-react';
import type { AppTheme, CustomThemeConfig } from '../types/tintel';
import { getThemeConfig } from '../utils/themeStyles';
import { cloudSyncManager } from '../sync/driveSyncEngine';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatSyncTime(ts: number | null): string {
  if (!ts) return 'Nunca';
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return 'Reciente';
  }
}

export interface CloudSyncPanelProps {
  appTheme?: AppTheme;
  customConfig?: CustomThemeConfig;
  onSyncCompleted?: () => void;
}

export const CloudSyncPanel: React.FC<CloudSyncPanelProps> = ({
  appTheme = 'dark',
  customConfig,
  onSyncCompleted,
}) => {
  const theme = getThemeConfig(appTheme, customConfig);
  const [syncStatus, setSyncStatus] = useState(() => cloudSyncManager.getStatus());
  const [authStatus, setAuthStatus] = useState(() => cloudSyncManager.getAuthStatus());
  const [showConfig, setShowConfig] = useState(false);
  const [clientIdInput, setClientIdInput] = useState(authStatus.clientId || '');
  const [clientSecretInput, setClientSecretInput] = useState('');
  const [isConnecting, setIsConnecting] = useState(false);
  const [isCleaning, setIsCleaning] = useState(false);
  const [cleanNotice, setCleanNotice] = useState<string | null>(null);

  useEffect(() => {
    let prevSyncedAt = cloudSyncManager.getStatus().lastSyncedAt;
    const unsub = cloudSyncManager.subscribe(() => {
      const next = cloudSyncManager.getStatus();
      const nextAuth = cloudSyncManager.getAuthStatus();
      setSyncStatus(next);
      setAuthStatus(nextAuth);
      if (next.lastSyncedAt && next.lastSyncedAt !== prevSyncedAt) {
        prevSyncedAt = next.lastSyncedAt;
        onSyncCompleted?.();
      }
    });
    return unsub;
  }, [onSyncCompleted]);

  useEffect(() => {
    if (authStatus.clientId && !clientIdInput) {
      setClientIdInput(authStatus.clientId);
    }
  }, [authStatus.clientId, clientIdInput]);

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    await cloudSyncManager.setClientConfig(
      clientIdInput.trim(),
      clientSecretInput.trim() || undefined
    );
    setShowConfig(false);
  };

  const handleSignIn = async () => {
    if (!authStatus.hasClientId) {
      setShowConfig(true);
      return;
    }
    setIsConnecting(true);
    try {
      await cloudSyncManager.signIn();
    } finally {
      setIsConnecting(false);
    }
  };

  const handleCleanOrphans = async () => {
    setIsCleaning(true);
    setCleanNotice(null);
    try {
      const res = await cloudSyncManager.cleanOrphanAssets();
      if (res) {
        setCleanNotice(
          res.deletedCount > 0
            ? `${res.deletedCount} archivos eliminados (${formatBytes(res.freedBytes)})`
            : 'Sin binarios huerfanos'
        );
      }
    } finally {
      setIsCleaning(false);
    }
  };

  const statusLabel = (() => {
    switch (syncStatus.state) {
      case 'syncing':
        return 'Sincronizando...';
      case 'pending':
        return 'Cambios pendientes';
      case 'offline':
        return 'Sin conexion';
      case 'error':
        return 'Error de sincronizacion';
      case 'idle':
        return `Sincronizado (${formatSyncTime(syncStatus.lastSyncedAt)})`;
      default:
        return 'Sin conectar';
    }
  })();

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between px-1">
        <span className={`text-[10px] font-semibold uppercase tracking-wider ${theme.libraryTextMuted}`}>
          Google Drive (appData)
        </span>
        {authStatus.supported && !authStatus.hasBundledConfig && (
          <button
            type="button"
            onClick={() => setShowConfig((v) => !v)}
            className={`p-1 rounded-md opacity-70 hover:opacity-100 ${theme.librarySidebarItem} transition cursor-pointer`}
            title="Configurar Google OAuth Client ID"
          >
            <Settings2 className="w-3 h-3" />
          </button>
        )}
      </div>

      {showConfig && !authStatus.hasBundledConfig && (
        <form
          onSubmit={handleSaveConfig}
          className="p-2.5 rounded-xl border border-[var(--gf-border)] bg-[var(--gf-surface-subtle)] space-y-2 text-[11px]"
        >
          <p className={`${theme.libraryTextMuted} leading-snug`}>
            Ingresa el <strong>Client ID</strong> (tipo {authStatus.isAndroidNative ? 'Android' : 'Desktop'}) de Google Cloud Console con Google Drive API habilitada.
          </p>
          <input
            type="text"
            value={clientIdInput}
            onChange={(e) => setClientIdInput(e.target.value)}
            placeholder="xxxx.apps.googleusercontent.com"
            className="w-full px-2 py-1.5 rounded-lg border border-[var(--gf-border-strong)] bg-[var(--gf-input-bg)] text-[var(--gf-text)] text-[11px] outline-none focus:border-[var(--gf-accent)]"
          />
          {!authStatus.isAndroidNative && (
            <input
              type="password"
              value={clientSecretInput}
              onChange={(e) => setClientSecretInput(e.target.value)}
              placeholder={
                authStatus.hasClientSecret
                  ? 'Client Secret guardado (dejar vacio para conservar)'
                  : 'Client Secret (opcional si tu cliente lo exige)'
              }
              className="w-full px-2 py-1.5 rounded-lg border border-[var(--gf-border-strong)] bg-[var(--gf-input-bg)] text-[var(--gf-text)] text-[11px] outline-none focus:border-[var(--gf-accent)]"
            />
          )}
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setShowConfig(false)}
              className="px-2 py-1 rounded-lg opacity-70 hover:opacity-100 cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="px-2.5 py-1 rounded-lg bg-[var(--gf-accent)] hover:bg-[var(--gf-accent-hover)] text-[var(--gf-accent-fg)] font-medium cursor-pointer"
            >
              Guardar
            </button>
          </div>
        </form>
      )}

      {!authStatus.signedIn ? (
        <div className="space-y-1.5">
          <button
            type="button"
            disabled={!authStatus.supported || isConnecting}
            onClick={handleSignIn}
            className="w-full py-1.5 px-2.5 rounded-xl border border-[var(--gf-accent-border)] bg-[var(--gf-accent-soft)] hover:brightness-110 text-[var(--gf-accent)] text-[11px] font-medium transition flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            title={
              authStatus.supported
                ? 'Conectar cuenta de Google para sincronizar cuadernos en appDataFolder'
                : 'Disponible en la aplicacion de escritorio Electron'
            }
          >
            <Cloud className="w-3.5 h-3.5 shrink-0" />
            <span>
              {!authStatus.supported
                ? 'Solo disponible en Electron'
                : isConnecting
                  ? 'Abriendo Google...'
                  : 'Conectar con Google'}
            </span>
          </button>
          {syncStatus.lastError && (
            <p className="px-1 text-[10px] text-rose-400 leading-snug break-words">
              {syncStatus.lastError}
            </p>
          )}
        </div>
      ) : (
        <div className="p-2.5 rounded-xl border border-[var(--gf-border)] bg-[var(--gf-surface-subtle)] space-y-2">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <div className="min-w-0">
              <p className={`text-[11px] font-semibold truncate ${theme.libraryTextPrimary}`}>
                {syncStatus.user?.name || syncStatus.user?.email || 'Cuenta de Google'}
              </p>
              {syncStatus.user?.email && (
                <p className={`text-[10px] truncate ${theme.libraryTextMuted}`}>
                  {syncStatus.user.email}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => void cloudSyncManager.signOut()}
              className="p-1 rounded-lg opacity-65 hover:opacity-100 hover:text-rose-400 transition cursor-pointer shrink-0"
              title="Desconectar cuenta (conserva tus cuadernos locales)"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex items-center justify-between gap-1 text-[10px]">
            <span className="flex items-center gap-1 min-w-0 truncate">
              {syncStatus.state === 'syncing' ? (
                <RefreshCw className="w-3 h-3 text-[var(--gf-accent)] animate-spin shrink-0" />
              ) : syncStatus.state === 'error' ? (
                <AlertCircle className="w-3 h-3 text-rose-400 shrink-0" />
              ) : syncStatus.state === 'offline' ? (
                <CloudOff className="w-3 h-3 text-amber-400 shrink-0" />
              ) : (
                <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
              )}
              <span className={`truncate ${theme.libraryTextMuted}`}>{statusLabel}</span>
            </span>
          </div>

          {syncStatus.lastError && (
            <p className="text-[10px] text-rose-400 leading-snug break-words">
              {syncStatus.lastError}
            </p>
          )}

          {syncStatus.conflictsCreated > 0 && (
            <p className="text-[10px] text-amber-400 leading-snug">
              Se crearon {syncStatus.conflictsCreated} copia(s) de conflicto para preservar tus notas.
            </p>
          )}

          {syncStatus.usage && (
            <div className={`flex items-center justify-between text-[10px] ${theme.libraryTextMuted}`}>
              <span>Espacio: {formatBytes(syncStatus.usage.totalBytes)}</span>
              <span>{syncStatus.usage.assetCount} binarios</span>
            </div>
          )}

          {cleanNotice && (
            <p className="text-[10px] text-emerald-400 leading-snug">{cleanNotice}</p>
          )}

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              disabled={syncStatus.state === 'syncing'}
              onClick={() => void cloudSyncManager.syncNow()}
              className="py-1 px-2 rounded-lg border border-[var(--gf-accent-border)] bg-[var(--gf-accent-soft)] hover:brightness-110 text-[var(--gf-accent)] text-[10px] font-medium flex items-center justify-center gap-1 transition cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3 h-3 ${syncStatus.state === 'syncing' ? 'animate-spin' : ''}`}
              />
              <span>Sincronizar</span>
            </button>
            <button
              type="button"
              disabled={isCleaning || syncStatus.state === 'syncing'}
              onClick={handleCleanOrphans}
              className="py-1 px-2 rounded-lg border border-[var(--gf-border)] bg-[var(--gf-surface-elevated)] hover:bg-[var(--gf-surface-hover)] text-[var(--gf-text-secondary)] text-[10px] font-medium flex items-center justify-center gap-1 transition cursor-pointer disabled:opacity-50"
              title="Eliminar binarios huerfanos en appDataFolder"
            >
              <Trash2 className="w-3 h-3" />
              <span>{isCleaning ? 'Limpiando...' : 'Limpiar'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export const CloudSyncToolbarBadge: React.FC<{ hoverClassName?: string }> = ({
  hoverClassName = 'hover:bg-[var(--gf-surface-hover)]',
}) => {
  const [status, setStatus] = useState(() => cloudSyncManager.getStatus());

  useEffect(() => {
    return cloudSyncManager.subscribe(() => {
      setStatus(cloudSyncManager.getStatus());
    });
  }, []);

  if (status.state === 'disconnected') return null;

  const title =
    status.state === 'syncing'
      ? 'Sincronizando con Google Drive...'
      : status.state === 'pending'
        ? 'Cambios pendientes (clic para sincronizar)'
        : status.state === 'offline'
          ? 'Sin conexion (se sincronizara al reconectar)'
          : status.state === 'error'
            ? `Error de sincronizacion: ${status.lastError || ''}`
            : `Sincronizado con Google Drive (${formatSyncTime(status.lastSyncedAt)})`;

  return (
    <button
      type="button"
      onClick={() => void cloudSyncManager.syncNow()}
      disabled={status.state === 'syncing'}
      className={`p-1.5 rounded-lg opacity-85 hover:opacity-100 ${hoverClassName} transition cursor-pointer disabled:opacity-50`}
      title={title}
    >
      {status.state === 'syncing' ? (
        <RefreshCw className="w-4 h-4 text-[var(--gf-accent)] animate-spin" />
      ) : status.state === 'error' ? (
        <AlertCircle className="w-4 h-4 text-rose-400" />
      ) : status.state === 'offline' ? (
        <CloudOff className="w-4 h-4 text-amber-400" />
      ) : status.state === 'pending' ? (
        <Cloud className="w-4 h-4 text-amber-400" />
      ) : (
        <Cloud className="w-4 h-4 text-emerald-400" />
      )}
    </button>
  );
};
