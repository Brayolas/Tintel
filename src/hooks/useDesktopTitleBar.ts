import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AppTheme, CustomThemeConfig } from '../types/tintel';
import { applyThemeCssVariables, getTitleBarOverlayColors } from '../utils/themeStyles';

interface DesktopWindowBridge {
  isDesktopTitleBarHidden?: boolean;
  setTitleBarOverlay?: (opts: {
    color: string;
    symbolColor: string;
    bgColor: string;
  }) => Promise<unknown>;
  setFullscreen?: (enabled: boolean) => Promise<{ ok?: boolean; isFullScreen?: boolean }>;
  getFullscreen?: () => Promise<{ isFullScreen?: boolean }>;
  onFullscreenChanged?: (cb: (isFullScreen: boolean) => void) => () => void;
}

interface UseDesktopTitleBarOptions {
  appTheme: AppTheme;
  customThemeConfig: CustomThemeConfig;
  isFullscreen: boolean;
  isInNotebookView: boolean;
  onNativeFullscreenChange?: (isNativeFs: boolean) => void;
}

/**
 * Sincroniza variables CSS del tema activo, la altura de la barra desktop,
 * el estado nativo de pantalla completa y el color/contraste del titleBarOverlay de Windows.
 */
export function useDesktopTitleBar({
  appTheme,
  customThemeConfig,
  isFullscreen,
  isInNotebookView,
  onNativeFullscreenChange,
}: UseDesktopTitleBarOptions) {
  const winBridge =
    typeof window !== 'undefined'
      ? (window as unknown as { tintelWindow?: DesktopWindowBridge }).tintelWindow
      : undefined;

  const hasHiddenDesktopTitleBar = Boolean(winBridge?.isDesktopTitleBarHidden);
  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false);
  const onNativeFsRef = useRef(onNativeFullscreenChange);
  onNativeFsRef.current = onNativeFullscreenChange;

  const titleBarColors = getTitleBarOverlayColors(
    appTheme || 'dark',
    customThemeConfig,
    isInNotebookView
  );

  // Escuchar cambios nativos de pantalla completa desde Electron (ej. boton del SO o F11)
  useEffect(() => {
    if (!winBridge?.onFullscreenChanged) return;
    let active = true;
    winBridge.getFullscreen?.().then((res) => {
      if (!active || !res) return;
      const fs = Boolean(res.isFullScreen);
      setIsNativeFullscreen(fs);
    }).catch(() => {});

    const unsub = winBridge.onFullscreenChanged((fs) => {
      setIsNativeFullscreen(fs);
      onNativeFsRef.current?.(fs);
    });
    return () => {
      active = false;
      unsub();
    };
  }, [winBridge]);

  // Sincronizar cambios de isFullscreen en React hacia Electron (pantalla completa real de Windows)
  useEffect(() => {
    if (!winBridge?.setFullscreen) return;
    winBridge.setFullscreen(isFullscreen).then((res) => {
      if (res && typeof res.isFullScreen === 'boolean') {
        setIsNativeFullscreen(res.isFullScreen);
      }
    }).catch(() => {});
  }, [isFullscreen, winBridge]);

  useLayoutEffect(() => {
    applyThemeCssVariables(appTheme || 'dark', customThemeConfig, isInNotebookView);
    if (typeof document !== 'undefined') {
      document.documentElement.style.setProperty(
        '--tintel-titlebar-h',
        hasHiddenDesktopTitleBar && !isNativeFullscreen ? '31px' : '0px'
      );
    }
    if (!hasHiddenDesktopTitleBar) return;
    winBridge?.setTitleBarOverlay?.(titleBarColors).catch(() => {});
  }, [
    appTheme,
    customThemeConfig,
    hasHiddenDesktopTitleBar,
    isNativeFullscreen,
    isInNotebookView,
    winBridge,
    titleBarColors.bgColor,
    titleBarColors.color,
    titleBarColors.symbolColor,
  ]);

  return { hasHiddenDesktopTitleBar, isNativeFullscreen, titleBarColors };
}
