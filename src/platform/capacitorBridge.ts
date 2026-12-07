import { flushDatabaseToDisk } from '../db/database';

type OAuthUrlListener = (url: string) => void;
const oauthListeners = new Set<OAuthUrlListener>();

export function subscribeCapacitorOAuthCallback(listener: OAuthUrlListener): () => void {
  oauthListeners.add(listener);
  return () => {
    oauthListeners.delete(listener);
  };
}

export function dispatchCapacitorOAuthCallback(url: string): void {
  for (const listener of oauthListeners) {
    try {
      listener(url);
    } catch {}
  }
}

export function isCapacitorNative(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return Boolean(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());
}

export function isAndroidCapacitor(): boolean {
  if (!isCapacitorNative()) return false;
  const cap = (
    window as unknown as { Capacitor?: { getPlatform?: () => string } }
  ).Capacitor;
  if (cap && typeof cap.getPlatform === 'function') {
    return cap.getPlatform() === 'android';
  }
  return typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
}

function base64ToBytes(raw: string): Uint8Array {
  const clean = raw.includes(',') ? raw.slice(raw.indexOf(',') + 1) : raw;
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function resolveIncomingFileMeta(rawUrl: string): { ext: '.pdf' | '.tintel' | '.tintelbook'; mime: string } | null {
  const lower = rawUrl.toLowerCase().split('?')[0].split('#')[0];
  if (lower.endsWith('.tintelbook')) {
    return { ext: '.tintelbook', mime: 'application/json' };
  }
  if (lower.endsWith('.tintel')) {
    return { ext: '.tintel', mime: 'application/json' };
  }
  if (lower.endsWith('.pdf')) {
    return { ext: '.pdf', mime: 'application/pdf' };
  }
  return null;
}

async function readIncomingUriAsFile(rawUrl: string): Promise<File | null> {
  if (!rawUrl || (!rawUrl.startsWith('content://') && !rawUrl.startsWith('file://'))) {
    return null;
  }

  let filename = 'documento';
  try {
    const cleanPath = decodeURIComponent(rawUrl.split('?')[0].split('#')[0]);
    const tail = cleanPath.split('/').pop();
    if (tail) filename = tail;
  } catch {}

  let meta = resolveIncomingFileMeta(filename) || resolveIncomingFileMeta(rawUrl);

  const { Filesystem } = await import('@capacitor/filesystem');
  const readRes = await Filesystem.readFile({ path: rawUrl });

  let blob: Blob;
  if (readRes.data instanceof Blob) {
    blob = readRes.data;
  } else {
    const bytes = base64ToBytes(String(readRes.data || ''));
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    if (!meta && bytes.length >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
      meta = { ext: '.pdf', mime: 'application/pdf' };
      if (!filename.toLowerCase().endsWith('.pdf')) {
        filename = `${filename}.pdf`;
      }
    }
    blob = new Blob([copy], { type: meta?.mime || 'application/octet-stream' });
  }

  if (!meta) {
    // Inspeccionar si es un JSON de respaldo Tintel cuando Android abre content:// sin extension en el URI
    try {
      const headText = await blob.slice(0, 512).text();
      if (headText.includes('"tintel_notebook"')) {
        meta = { ext: '.tintelbook', mime: 'application/json' };
        if (!filename.toLowerCase().endsWith('.tintelbook')) filename = `${filename}.tintelbook`;
      } else if (headText.includes('"tintel_backup"')) {
        meta = { ext: '.tintel', mime: 'application/json' };
        if (!filename.toLowerCase().endsWith('.tintel')) filename = `${filename}.tintel`;
      }
    } catch {}
  }

  if (!meta) return null;
  return new File([blob], filename, { type: meta.mime });
}

export interface CapacitorLifecycleHandlers {
  onBackButton: () => boolean;
  onIncomingFile: (file: File) => void | Promise<void>;
}

/**
 * Conecta ciclo de vida nativo de Android (Capacitor):
 * - Guardado inmediato al pasar a segundo plano (`appStateChange`).
 * - Boton fisico Atras del sistema (`backButton`).
 * - Apertura de archivos `.pdf`, `.tintel`, `.tintelbook` y retornos OAuth (`appUrlOpen` + `getLaunchUrl`).
 */
export async function initCapacitorAppLifecycle(
  handlers: CapacitorLifecycleHandlers
): Promise<() => void> {
  if (!isCapacitorNative()) {
    return () => {};
  }

  const { App } = await import('@capacitor/app');
  const cleanups: Array<() => Promise<void> | void> = [];

  const handleUrl = async (url: string) => {
    if (!url) return;
    if (url.includes('oauth2redirect') || url.includes('code=') || url.includes('error=')) {
      dispatchCapacitorOAuthCallback(url);
      return;
    }
    try {
      const file = await readIncomingUriAsFile(url);
      if (file) {
        await handlers.onIncomingFile(file);
      }
    } catch (err) {
      console.warn('[Tintel Android] No se pudo abrir archivo entrante:', err);
    }
  };

  const stateHandle = await App.addListener('appStateChange', ({ isActive }) => {
    if (!isActive) {
      void flushDatabaseToDisk();
    }
  });
  cleanups.push(() => stateHandle.remove());

  const backHandle = await App.addListener('backButton', () => {
    const handled = handlers.onBackButton();
    if (!handled) {
      void App.exitApp();
    }
  });
  cleanups.push(() => backHandle.remove());

  const urlHandle = await App.addListener('appUrlOpen', (data) => {
    void handleUrl(data.url);
  });
  cleanups.push(() => urlHandle.remove());

  try {
    const launch = await App.getLaunchUrl();
    if (launch?.url) {
      void handleUrl(launch.url);
    }
  } catch {}

  return () => {
    for (const fn of cleanups) {
      void Promise.resolve(fn()).catch(() => {});
    }
  };
}

/**
 * Captura una fotografia nativa mediante `@capacitor/camera` en Android/iOS
 * devolviendo un `File` listo para recortar en `ImageCropModal`.
 */
export async function capturePhotoWithNativeCamera(): Promise<File | null> {
  if (!isCapacitorNative()) return null;
  const { Camera, CameraResultType, CameraSource } = await import('@capacitor/camera');
  try {
    const photo = await Camera.getPhoto({
      source: CameraSource.Camera,
      resultType: CameraResultType.Base64,
      quality: 92,
      correctOrientation: true,
    });
    if (!photo.base64String) return null;
    const bytes = base64ToBytes(photo.base64String);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const fmt = (photo.format || 'jpeg').toLowerCase();
    const mime = fmt === 'png' ? 'image/png' : fmt === 'webp' ? 'image/webp' : 'image/jpeg';
    const ext = fmt === 'png' ? 'png' : fmt === 'webp' ? 'webp' : 'jpg';
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    return new File([copy], `camara_${stamp}.${ext}`, { type: mime });
  } catch {
    return null;
  }
}
