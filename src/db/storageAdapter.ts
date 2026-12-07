import type { Folder, Notebook, NotebookPage, ReusableElement } from '../types/tintel';

export interface DiskLibraryPayload {
  exists: boolean;
  dataPath?: string;
  folders?: Folder[];
  notebooks?: Notebook[];
  pages?: NotebookPage[];
  elements?: ReusableElement[];
  settings?: Record<string, string | null>;
}

export interface DiskSavePayload {
  folders: Folder[];
  notebooks: Notebook[];
  pages: NotebookPage[];
  elements?: ReusableElement[];
  dirtyNotebookIds?: string[];
  pagePatchMode?: boolean;
  deletedPageIds?: string[];
  allowEmptyLibrary?: boolean;
  settings: Record<string, string | null>;
}

export interface DiskSaveResult {
  ok: boolean;
  skippedEmptyOverwrite?: boolean;
  status?: number;
  error?: string;
}

export interface IdbAssetBackend {
  putAsset(id: string, bytes: Uint8Array, mimeType: string): Promise<boolean>;
  getAsset(id: string): Promise<{ bytes: Uint8Array; mimeType: string } | null>;
  gcAssets(referencedIds: string[]): Promise<void>;
}

export interface StorageAdapter {
  readonly kind: 'electron-ipc' | 'http' | 'capacitor-idb';
  readonly supportsDiskMirror: boolean;
  loadLibrary(): Promise<{ ok: boolean; status: number; payload?: DiskLibraryPayload }>;
  saveLibrary(payload: DiskSavePayload): Promise<DiskSaveResult>;
  putAsset(id: string, bytes: Uint8Array, mimeType: string): Promise<boolean>;
  getAsset(id: string): Promise<{ bytes: Uint8Array; mimeType: string } | null>;
  gcAssets(referencedIds: string[]): Promise<void>;
}

interface TintelDesktopBridge {
  isElectronIpc?: boolean;
  loadLibrary: () => Promise<DiskLibraryPayload>;
  saveLibrary: (payload: DiskSavePayload | string) => Promise<DiskSaveResult>;
  putAsset: (id: string, bytes: Uint8Array, mimeType: string) => Promise<boolean>;
  getAsset: (id: string) => Promise<{ bytes: Uint8Array; mimeType: string } | null>;
  gcAssets: (referencedIds: string[]) => Promise<void>;
}

interface CapacitorFilesystemPlugin {
  writeFile(opts: {
    path: string;
    data: string;
    directory: string;
    recursive?: boolean;
  }): Promise<unknown>;
  readFile(opts: { path: string; directory: string }): Promise<{ data: string | Blob }>;
  readdir(opts: {
    path: string;
    directory: string;
  }): Promise<{ files: Array<string | { name: string; mtime?: number }> }>;
  deleteFile(opts: { path: string; directory: string }): Promise<unknown>;
}

const MIME_TO_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/svg+xml': '.svg',
  'application/pdf': '.pdf',
};

const EXT_TO_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
};

function sanitizeAssetId(id: string): string {
  const clean = String(id || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
  return clean || `id_${Date.now()}`;
}

function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

function base64ToUint8(base64: string): Uint8Array {
  const clean = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64;
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

let registeredIdbBackend: IdbAssetBackend | null = null;

export function registerIdbAssetBackend(backend: IdbAssetBackend): void {
  registeredIdbBackend = backend;
}

function getElectronBridge(): TintelDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as { tintelStorage?: TintelDesktopBridge }).tintelStorage;
  return bridge && bridge.isElectronIpc ? bridge : null;
}

function getCapacitorFilesystem(): CapacitorFilesystemPlugin | null {
  if (typeof window === 'undefined') return null;
  const cap = (
    window as unknown as {
      Capacitor?: {
        isNativePlatform?: () => boolean;
        Plugins?: { Filesystem?: CapacitorFilesystemPlugin };
      };
    }
  ).Capacitor;
  if (!cap || typeof cap.isNativePlatform !== 'function' || !cap.isNativePlatform()) {
    return null;
  }
  return cap.Plugins?.Filesystem || null;
}

function isCapacitorNativeRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return Boolean(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());
}

function isViteDevServerRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  if (isCapacitorNativeRuntime()) return false;
  const proto = window.location?.protocol || '';
  if (proto !== 'http:' && proto !== 'https:') return false;
  const env = (import.meta as unknown as { env?: { DEV?: boolean; MODE?: string } }).env;
  return Boolean(env?.DEV && env?.MODE !== 'test');
}

class ElectronIpcStorageAdapter implements StorageAdapter {
  public readonly kind = 'electron-ipc' as const;
  public readonly supportsDiskMirror = true;
  private readonly bridge: TintelDesktopBridge;

  constructor(bridge: TintelDesktopBridge) {
    this.bridge = bridge;
  }

  async loadLibrary(): Promise<{ ok: boolean; status: number; payload?: DiskLibraryPayload }> {
    try {
      const payload = await this.bridge.loadLibrary();
      return { ok: true, status: 200, payload };
    } catch {
      return { ok: false, status: 500 };
    }
  }

  async saveLibrary(payload: DiskSavePayload): Promise<DiskSaveResult> {
    try {
      return await this.bridge.saveLibrary(JSON.stringify(payload));
    } catch (err) {
      return { ok: false, status: 500, error: String(err) };
    }
  }

  async putAsset(id: string, bytes: Uint8Array, mimeType: string): Promise<boolean> {
    try {
      return await this.bridge.putAsset(id, bytes, mimeType);
    } catch {
      return false;
    }
  }

  async getAsset(id: string): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
    try {
      const res = await this.bridge.getAsset(id);
      if (!res || !res.bytes) return null;
      return {
        bytes: res.bytes instanceof Uint8Array ? res.bytes : new Uint8Array(res.bytes),
        mimeType: res.mimeType || 'application/octet-stream',
      };
    } catch {
      return null;
    }
  }

  async gcAssets(referencedIds: string[]): Promise<void> {
    try {
      await this.bridge.gcAssets(referencedIds);
    } catch {}
  }
}

export class CapacitorOrIdbStorageAdapter implements StorageAdapter {
  public readonly kind = 'capacitor-idb' as const;
  public readonly supportsDiskMirror = false;
  private capAssetIndex: Map<string, string> | null = null;

  private async ensureCapAssetIndex(
    capFs: CapacitorFilesystemPlugin
  ): Promise<Map<string, string>> {
    if (this.capAssetIndex) return this.capAssetIndex;
    const nextMap = new Map<string, string>();
    try {
      const dirListing = await capFs.readdir({ path: 'tintel_assets', directory: 'DATA' });
      for (const entry of dirListing.files || []) {
        const name = typeof entry === 'string' ? entry : entry.name;
        if (!name || name.endsWith('.tmp')) continue;
        const baseId = name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : name;
        if (!nextMap.has(baseId)) {
          nextMap.set(baseId, name);
        }
      }
    } catch {
      // En el primer arranque `tintel_assets` aun no existe hasta guardar el primer binario
    }
    this.capAssetIndex = nextMap;
    return this.capAssetIndex;
  }

  async loadLibrary(): Promise<{ ok: boolean; status: number; payload?: DiskLibraryPayload }> {
    return { ok: true, status: 200, payload: { exists: false } };
  }

  async saveLibrary(): Promise<DiskSaveResult> {
    return { ok: true, status: 200 };
  }

  async putAsset(id: string, bytes: Uint8Array, mimeType: string): Promise<boolean> {
    const capFs = getCapacitorFilesystem();
    if (capFs) {
      try {
        const safeId = sanitizeAssetId(id);
        const ext = MIME_TO_EXT[mimeType] || '.bin';
        const fileName = `${safeId}${ext}`;
        await capFs.writeFile({
          path: `tintel_assets/${fileName}`,
          data: uint8ToBase64(bytes),
          directory: 'DATA',
          recursive: true,
        });
        if (this.capAssetIndex) {
          this.capAssetIndex.set(safeId, fileName);
        }
        return true;
      } catch {}
    }

    if (!registeredIdbBackend) return false;
    return registeredIdbBackend.putAsset(id, bytes, mimeType);
  }

  async getAsset(id: string): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
    const capFs = getCapacitorFilesystem();
    if (capFs) {
      try {
        const safeId = sanitizeAssetId(id);
        let idx = await this.ensureCapAssetIndex(capFs);
        let match = idx.get(safeId);
        if (match) {
          let readRes: { data: string | Blob } | null = null;
          try {
            readRes = await capFs.readFile({
              path: `tintel_assets/${match}`,
              directory: 'DATA',
            });
          } catch {
            this.capAssetIndex = null;
            idx = await this.ensureCapAssetIndex(capFs);
            match = idx.get(safeId);
            if (match) {
              readRes = await capFs.readFile({
                path: `tintel_assets/${match}`,
                directory: 'DATA',
              });
            }
          }
          if (readRes && match) {
            const dotIdx = match.lastIndexOf('.');
            const ext = dotIdx >= 0 ? match.slice(dotIdx).toLowerCase() : '';
            const mime = EXT_TO_MIME[ext] || 'application/octet-stream';
            const bytes =
              typeof readRes.data === 'string'
                ? base64ToUint8(readRes.data)
                : new Uint8Array(await readRes.data.arrayBuffer());
            return { bytes, mimeType: mime };
          }
        }
      } catch {}
    }

    if (!registeredIdbBackend) return null;
    return registeredIdbBackend.getAsset(id);
  }

  async gcAssets(referencedIds: string[]): Promise<void> {
    const capFs = getCapacitorFilesystem();
    if (capFs) {
      try {
        const keepSet = new Set((referencedIds || []).map((id) => sanitizeAssetId(id)));
        const dirListing = await capFs.readdir({ path: 'tintel_assets', directory: 'DATA' });
        const now = Date.now();
        const graceMs = 5 * 60 * 1000;
        for (const entry of dirListing.files || []) {
          const name = typeof entry === 'string' ? entry : entry.name;
          const mtime = typeof entry === 'object' && entry.mtime ? entry.mtime : 0;
          const baseId = name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : name;
          if (keepSet.has(baseId)) continue;
          if (mtime > 0 && now - mtime <= graceMs) continue;
          await capFs.deleteFile({ path: `tintel_assets/${name}`, directory: 'DATA' }).catch(() => {});
          this.capAssetIndex?.delete(baseId);
        }
      } catch {}
    }

    if (registeredIdbBackend) {
      await registeredIdbBackend.gcAssets(referencedIds);
    }
  }
}

class ViteHttpStorageAdapter implements StorageAdapter {
  public readonly kind = 'http' as const;
  private diskMirrorAvailable = true;
  private readonly fallback = new CapacitorOrIdbStorageAdapter();

  get supportsDiskMirror(): boolean {
    return this.diskMirrorAvailable;
  }

  async loadLibrary(): Promise<{ ok: boolean; status: number; payload?: DiskLibraryPayload }> {
    if (!this.diskMirrorAvailable) {
      return this.fallback.loadLibrary();
    }
    try {
      const res = await fetch('/api/local-storage', {
        headers: { 'X-Tintel-Client': '1' },
      });
      if (res.status === 404) {
        this.diskMirrorAvailable = false;
        return this.fallback.loadLibrary();
      }
      if (!res.ok) {
        return { ok: false, status: res.status };
      }
      const payload = (await res.json()) as DiskLibraryPayload;
      return { ok: true, status: res.status, payload };
    } catch {
      this.diskMirrorAvailable = false;
      return this.fallback.loadLibrary();
    }
  }

  async saveLibrary(payload: DiskSavePayload): Promise<DiskSaveResult> {
    if (!this.diskMirrorAvailable) {
      return { ok: true, status: 200 };
    }
    try {
      const res = await fetch('/api/local-storage', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Tintel-Client': '1',
        },
        body: JSON.stringify(payload),
      });
      if (res.status === 404) {
        this.diskMirrorAvailable = false;
        return { ok: true, status: 200 };
      }
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        return { ok: false, status: res.status, error: errText };
      }
      const json = (await res.json().catch(() => ({}))) as Partial<DiskSaveResult>;
      return { ...json, ok: true, status: res.status };
    } catch (err) {
      return { ok: false, status: 0, error: String(err) };
    }
  }

  async putAsset(id: string, bytes: Uint8Array, mimeType: string): Promise<boolean> {
    if (!this.diskMirrorAvailable) {
      return this.fallback.putAsset(id, bytes, mimeType);
    }
    try {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const res = await fetch(`/api/assets/${encodeURIComponent(id)}`, {
        method: 'POST',
        headers: {
          'Content-Type': mimeType || 'application/octet-stream',
          'X-Tintel-Client': '1',
        },
        body: new Blob([copy], { type: mimeType || 'application/octet-stream' }),
      });
      if (res.status === 404) {
        this.diskMirrorAvailable = false;
        return this.fallback.putAsset(id, bytes, mimeType);
      }
      return res.ok;
    } catch {
      return false;
    }
  }

  async getAsset(id: string): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
    if (!this.diskMirrorAvailable) {
      return this.fallback.getAsset(id);
    }
    try {
      const res = await fetch(`/api/assets/${encodeURIComponent(id)}`, {
        headers: { 'X-Tintel-Client': '1' },
      });
      if (res.status === 404) {
        return this.fallback.getAsset(id);
      }
      if (!res.ok) return null;
      const buf = await res.arrayBuffer();
      return {
        bytes: new Uint8Array(buf),
        mimeType: res.headers.get('Content-Type') || 'application/octet-stream',
      };
    } catch {
      return this.fallback.getAsset(id);
    }
  }

  async gcAssets(referencedIds: string[]): Promise<void> {
    if (!this.diskMirrorAvailable) {
      await this.fallback.gcAssets(referencedIds);
      return;
    }
    try {
      await fetch('/api/assets-gc', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Tintel-Client': '1',
        },
        body: JSON.stringify({ referencedIds }),
      });
    } catch {}
  }
}

let cachedAdapter: StorageAdapter | null = null;
let overrideAdapterForTests: StorageAdapter | null = null;

export function setStorageAdapterForTests(adapter: StorageAdapter | null): void {
  overrideAdapterForTests = adapter;
  cachedAdapter = null;
}

export function getStorageAdapter(): StorageAdapter {
  if (overrideAdapterForTests) return overrideAdapterForTests;
  if (cachedAdapter) return cachedAdapter;
  const bridge = getElectronBridge();
  if (bridge) {
    cachedAdapter = new ElectronIpcStorageAdapter(bridge);
  } else if (isViteDevServerRuntime()) {
    cachedAdapter = new ViteHttpStorageAdapter();
  } else {
    cachedAdapter = new CapacitorOrIdbStorageAdapter();
  }
  return cachedAdapter;
}
