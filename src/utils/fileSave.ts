interface CapacitorFilesystemLike {
  writeFile(opts: {
    path: string;
    data: string;
    directory: string;
    recursive?: boolean;
  }): Promise<unknown>;
  getUri?(opts: { path: string; directory: string }): Promise<{ uri: string }>;
}

interface CapacitorShareLike {
  share(opts: {
    title?: string;
    text?: string;
    url?: string;
    dialogTitle?: string;
  }): Promise<unknown>;
}

interface CapacitorRuntimeLike {
  isNativePlatform?: () => boolean;
  Plugins?: {
    Filesystem?: CapacitorFilesystemLike;
    Share?: CapacitorShareLike;
  };
}

function sanitizeExportFilename(filename: string): string {
  const cleaned = String(filename || 'archivo')
    .replace(/[/\\?%*:|"<>]/g, '_')
    .trim();
  return cleaned || 'archivo';
}

function blobToBase64(blob: Blob): Promise<string> {
  if (typeof FileReader !== 'undefined') {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const commaIdx = result.indexOf(',');
        resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
      };
      reader.onerror = () => reject(reader.error || new Error('Error leyendo Blob a Base64'));
      reader.readAsDataURL(blob);
    });
  }
  return blob.arrayBuffer().then((buf) => {
    const bytes = new Uint8Array(buf);
    const chunkSize = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunkSize, bytes.length)));
    }
    return btoa(binary);
  });
}

function getCapacitorRuntime(): CapacitorRuntimeLike | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as unknown as { Capacitor?: CapacitorRuntimeLike }).Capacitor;
  if (!cap || typeof cap.isNativePlatform !== 'function' || !cap.isNativePlatform()) {
    return null;
  }
  return cap;
}

export interface SaveOrShareResult {
  method: 'capacitor-share' | 'capacitor-documents' | 'browser-download' | 'noop';
  filename: string;
}

/**
 * Punto unico multiplataforma para exportar archivos (PDF, PNG, .tintel, .tintelbook):
 * - En Android/iOS (Capacitor): guarda en CACHE y abre la hoja nativa de Compartir,
 *   o guarda en DOCUMENTS/Tintel si Share no esta disponible.
 * - En Electron / Web: descarga directa mediante Blob + ObjectURL.
 */
export async function saveOrShareFile(
  blob: Blob,
  filename: string,
  mimeType?: string
): Promise<SaveOrShareResult> {
  const safeName = sanitizeExportFilename(filename);
  const typedBlob =
    mimeType && blob.type !== mimeType ? new Blob([blob], { type: mimeType }) : blob;

  const cap = getCapacitorRuntime();
  if (cap?.Plugins?.Filesystem) {
    const fs = cap.Plugins.Filesystem;
    const share = cap.Plugins.Share;
    const base64 = await blobToBase64(typedBlob);

    if (share && typeof fs.getUri === 'function') {
      const cachePath = `exports/${safeName}`;
      await fs.writeFile({
        path: cachePath,
        data: base64,
        directory: 'CACHE',
        recursive: true,
      });
      const { uri } = await fs.getUri({ path: cachePath, directory: 'CACHE' });
      await share.share({
        title: safeName,
        url: uri,
        dialogTitle: `Compartir ${safeName}`,
      });
      return { method: 'capacitor-share', filename: safeName };
    }

    await fs.writeFile({
      path: `Tintel/${safeName}`,
      data: base64,
      directory: 'DOCUMENTS',
      recursive: true,
    });
    return { method: 'capacitor-documents', filename: safeName };
  }

  if (typeof document === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
    return { method: 'noop', filename: safeName };
  }

  const url = URL.createObjectURL(typedBlob);
  const link = document.createElement('a');
  link.href = url;
  link.download = safeName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  if (typeof window !== 'undefined') {
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  return { method: 'browser-download', filename: safeName };
}
