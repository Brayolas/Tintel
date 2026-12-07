import type { DriveAppDataUsage } from '../types/tintel';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3/files';

export interface DriveFileMeta {
  id: string;
  name: string;
  mimeType?: string;
  size?: string;
  modifiedTime?: string;
}

export interface DriveClientInterface {
  listFiles(query?: string): Promise<DriveFileMeta[]>;
  findFileByName(name: string): Promise<DriveFileMeta | null>;
  downloadJson<T>(fileId: string): Promise<T>;
  downloadBytes(fileId: string): Promise<Uint8Array>;
  uploadJson(name: string, data: unknown, existingFileId?: string): Promise<DriveFileMeta>;
  uploadBinary(
    name: string,
    bytes: Uint8Array,
    mimeType: string,
    existingFileId?: string
  ): Promise<DriveFileMeta>;
  deleteFile(fileId: string): Promise<void>;
  getAppDataUsage(): Promise<DriveAppDataUsage>;
}

export interface GoogleDriveClientOptions {
  baseBackoffMs?: number;
  maxRetries?: number;
}

function concatUint8Arrays(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

function buildMultipartBody(
  metadata: Record<string, unknown>,
  contentBytes: Uint8Array,
  contentType: string
): { boundary: string; body: Uint8Array } {
  const boundary = `tintel_boundary_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const enc = new TextEncoder();
  const preamble =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${contentType}\r\n\r\n`;
  const epilogue = `\r\n--${boundary}--`;

  return {
    boundary,
    body: concatUint8Arrays([enc.encode(preamble), contentBytes, enc.encode(epilogue)]),
  };
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class GoogleDriveClient implements DriveClientInterface {
  private readonly getToken: (forceRefresh?: boolean) => Promise<string>;
  private readonly baseBackoffMs: number;
  private readonly maxRetries: number;

  constructor(
    getToken: (forceRefresh?: boolean) => Promise<string>,
    options?: GoogleDriveClientOptions
  ) {
    this.getToken = getToken;
    this.baseBackoffMs = options?.baseBackoffMs ?? 450;
    this.maxRetries = options?.maxRetries ?? 3;
  }

  private async authedFetch(url: string, init: RequestInit = {}): Promise<Response> {
    let forceTokenRefresh = false;
    let hasRetried401 = false;
    let backoffAttempt = 0;

    while (true) {
      const token = await this.getToken(forceTokenRefresh);
      forceTokenRefresh = false;

      const headers = new Headers(init.headers);
      headers.set('Authorization', `Bearer ${token}`);
      const res = await fetch(url, { ...init, headers });

      if (res.ok) {
        return res;
      }

      if (res.status === 401 && !hasRetried401) {
        hasRetried401 = true;
        forceTokenRefresh = true;
        continue;
      }

      const isTransientStatus =
        res.status === 429 || res.status === 503 || res.status === 502 || res.status === 504;
      if (isTransientStatus && backoffAttempt < this.maxRetries) {
        const retryAfterHeader = res.headers?.get?.('Retry-After');
        const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
        const delayMs =
          Number.isFinite(retryAfterSec) && retryAfterSec > 0
            ? Math.min(15_000, Math.round(retryAfterSec * 1000))
            : Math.min(
                12_000,
                Math.round(this.baseBackoffMs * Math.pow(2, backoffAttempt) * (0.9 + Math.random() * 0.2))
              );
        backoffAttempt++;
        await sleepMs(delayMs);
        continue;
      }

      const errText = await res.text().catch(() => '');
      throw new Error(`Google Drive API error (${res.status}): ${errText.slice(0, 240)}`);
    }
  }

  async listFiles(query?: string): Promise<DriveFileMeta[]> {
    const all: DriveFileMeta[] = [];
    let pageToken: string | undefined;

    do {
      const url = new URL(DRIVE_API_BASE);
      url.searchParams.set('spaces', 'appDataFolder');
      url.searchParams.set('fields', 'nextPageToken,files(id,name,mimeType,size,modifiedTime)');
      url.searchParams.set('pageSize', '200');
      if (query) {
        url.searchParams.set('q', query);
      }
      if (pageToken) {
        url.searchParams.set('pageToken', pageToken);
      }

      const res = await this.authedFetch(url.toString());
      const json = (await res.json()) as {
        files?: DriveFileMeta[];
        nextPageToken?: string;
      };
      if (Array.isArray(json.files)) {
        all.push(...json.files);
      }
      pageToken = json.nextPageToken;
    } while (pageToken);

    return all;
  }

  async findFileByName(name: string): Promise<DriveFileMeta | null> {
    const escaped = name.replace(/'/g, "\\'");
    const files = await this.listFiles(`name = '${escaped}' and trashed = false`);
    return files[0] || null;
  }

  async downloadJson<T>(fileId: string): Promise<T> {
    const res = await this.authedFetch(
      `${DRIVE_API_BASE}/${encodeURIComponent(fileId)}?alt=media`
    );
    return (await res.json()) as T;
  }

  async downloadBytes(fileId: string): Promise<Uint8Array> {
    const res = await this.authedFetch(
      `${DRIVE_API_BASE}/${encodeURIComponent(fileId)}?alt=media`
    );
    const buf = await res.arrayBuffer();
    return new Uint8Array(buf);
  }

  async uploadJson(
    name: string,
    data: unknown,
    existingFileId?: string
  ): Promise<DriveFileMeta> {
    const bytes = new TextEncoder().encode(JSON.stringify(data));
    return this.uploadBinary(name, bytes, 'application/json', existingFileId);
  }

  async uploadBinary(
    name: string,
    bytes: Uint8Array,
    mimeType: string,
    existingFileId?: string
  ): Promise<DriveFileMeta> {
    const metadata: Record<string, unknown> = existingFileId
      ? { name, mimeType }
      : { name, mimeType, parents: ['appDataFolder'] };

    const { boundary, body } = buildMultipartBody(
      metadata,
      bytes,
      mimeType || 'application/octet-stream'
    );

    const endpoint = existingFileId
      ? `${DRIVE_UPLOAD_BASE}/${encodeURIComponent(existingFileId)}?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime`
      : `${DRIVE_UPLOAD_BASE}?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime`;

    const copy = new Uint8Array(body.byteLength);
    copy.set(body);

    const res = await this.authedFetch(endpoint, {
      method: existingFileId ? 'PATCH' : 'POST',
      headers: {
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: new Blob([copy], { type: `multipart/related; boundary=${boundary}` }),
    });

    return (await res.json()) as DriveFileMeta;
  }

  async deleteFile(fileId: string): Promise<void> {
    await this.authedFetch(`${DRIVE_API_BASE}/${encodeURIComponent(fileId)}`, {
      method: 'DELETE',
    });
  }

  async getAppDataUsage(): Promise<DriveAppDataUsage> {
    const files = await this.listFiles('trashed = false');
    let totalBytes = 0;
    let manifestBytes = 0;
    let notebooksBytes = 0;
    let assetsBytes = 0;
    let assetCount = 0;

    for (const f of files) {
      const sz = Number(f.size || 0);
      totalBytes += sz;
      if (f.name === 'manifest.json') {
        manifestBytes += sz;
      } else if (f.name.startsWith('asset_')) {
        assetsBytes += sz;
        assetCount++;
      } else if (f.name.startsWith('nb_')) {
        notebooksBytes += sz;
      }
    }

    return {
      totalBytes,
      manifestBytes,
      notebooksBytes,
      assetsBytes,
      fileCount: files.length,
      assetCount,
    };
  }
}
