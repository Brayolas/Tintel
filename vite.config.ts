import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function readBundledAndroidClientId(): string {
  const fromEnv = (process.env.TINTEL_ANDROID_GOOGLE_CLIENT_ID || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const localPath = path.resolve(process.cwd(), 'tintel-oauth.local.json');
    if (!fs.existsSync(localPath)) return '';
    const parsed = JSON.parse(fs.readFileSync(localPath, 'utf8'));
    const raw = typeof parsed?.androidClientId === 'string' ? parsed.androidClientId.trim() : '';
    if (!raw || raw.includes('TU_ANDROID_CLIENT_ID')) return '';
    return raw;
  } catch {
    return '';
  }
}

/**
 * Plugin de almacenamiento local para modo desarrollo (`npm run dev`).
 * Delega toda la persistencia, cache incremental (`pagePatchMode`), assets SHA-256 y GC
 * directamente en `electron/storageService.cjs` para evitar divergencias con Electron.
 */
function tintelLocalDiskPlugin(): Plugin {
  return {
    name: 'tintel-local-disk-storage',
    async configureServer(server) {
      const pathMod = 'node:' + 'path';
      const moduleMod = 'node:' + 'module';
      const path: any = await import(/* @vite-ignore */ pathMod);
      const nodeModule: any = await import(/* @vite-ignore */ moduleMod);
      const req = nodeModule.createRequire(path.resolve(process.cwd(), 'package.json'));
      const { createStorageService } = req('./electron/storageService.cjs');

      const dataRoot = path.resolve(process.cwd(), 'data');
      const storage = createStorageService(dataRoot);

      const readRawBody = (incoming: any): Promise<Uint8Array> =>
        new Promise((resolve, reject) => {
          const chunks: Uint8Array[] = [];
          incoming.on('data', (chunk: any) => {
            chunks.push(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk);
          });
          incoming.on('end', () => {
            const totalLen = chunks.reduce((acc, c) => acc + c.byteLength, 0);
            const merged = new Uint8Array(totalLen);
            let off = 0;
            for (const c of chunks) {
              merged.set(c, off);
              off += c.byteLength;
            }
            resolve(merged);
          });
          incoming.on('error', reject);
        });

      server.middlewares.use('/api/assets-gc', async (reqObj: any, res: any, next: any) => {
        if (reqObj.method !== 'POST') {
          next();
          return;
        }
        if (String(reqObj.headers['x-tintel-client'] || '') !== '1') {
          res.statusCode = 403;
          res.end('Forbidden');
          return;
        }
        try {
          const raw = await readRawBody(reqObj);
          const parsed = JSON.parse(new TextDecoder('utf-8').decode(raw) || '{}');
          const referencedIds = Array.isArray(parsed.referencedIds) ? parsed.referencedIds : [];
          await storage.gcAssets(referencedIds);
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: true }));
        } catch (err) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: String(err) }));
        }
      });

      server.middlewares.use('/api/assets/', async (reqObj: any, res: any, next: any) => {
        const rawId = decodeURIComponent(
          String(reqObj.url || '')
            .replace(/^\//, '')
            .split('?')[0]
        );

        if (reqObj.method === 'GET') {
          try {
            const asset = await storage.getAsset(rawId);
            if (!asset) {
              res.statusCode = 404;
              res.end('Not found');
              return;
            }
            res.statusCode = 200;
            res.setHeader('Content-Type', asset.mimeType || 'application/octet-stream');
            res.end(Buffer.from(asset.bytes));
          } catch (err) {
            res.statusCode = 500;
            res.end(String(err));
          }
          return;
        }

        if (reqObj.method === 'POST') {
          if (String(reqObj.headers['x-tintel-client'] || '') !== '1') {
            res.statusCode = 403;
            res.end('Forbidden');
            return;
          }
          const mimeType = String(reqObj.headers['content-type'] || 'application/octet-stream')
            .split(';')[0]
            .trim();
          try {
            const bytes = await readRawBody(reqObj);
            const ok = await storage.putAsset(rawId, bytes, mimeType);
            if (!ok) {
              res.statusCode = 403;
              res.end('Forbidden');
              return;
            }
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: true }));
          } catch (err) {
            res.statusCode = 500;
            res.end(String(err));
          }
          return;
        }

        next();
      });

      server.middlewares.use('/api/local-storage', async (reqObj: any, res: any, next: any) => {
        if (reqObj.method === 'GET') {
          try {
            const payload = await storage.loadLibrary();
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify(payload));
          } catch (err) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: String(err) }));
          }
          return;
        }

        if (reqObj.method === 'POST') {
          const contentType = String(reqObj.headers['content-type'] || '');
          const clientHeader = String(reqObj.headers['x-tintel-client'] || '');
          if (!contentType.includes('application/json') || clientHeader !== '1') {
            res.statusCode = 403;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: 'Invalid Request Headers' }));
            return;
          }

          try {
            const merged = await readRawBody(reqObj);
            const payload = JSON.parse(new TextDecoder('utf-8').decode(merged) || '{}');
            const result = await storage.saveLibrary(payload);
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify(result));
          } catch (err) {
            if (!res.headersSent) {
              res.statusCode = 500;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ error: String(err) }));
            }
          }
          return;
        }

        next();
      });
    },
  };
}

const DEV_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.googleusercontent.com; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self' data: blob: https://www.googleapis.com https://oauth2.googleapis.com ws://127.0.0.1:* http://127.0.0.1:* ws://localhost:* http://localhost:*; object-src 'none'; base-uri 'self';";

const PROD_CSP =
  "default-src 'self' capacitor:; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: capacitor: https://*.googleusercontent.com; font-src 'self' data: capacitor:; worker-src 'self' blob:; connect-src 'self' data: blob: capacitor: https://www.googleapis.com https://oauth2.googleapis.com http://127.0.0.1:*; object-src 'none'; base-uri 'self';";

/**
 * Inyecta CSP de desarrollo (`unsafe-inline` + `ws://` para Vite HMR) en `vite dev`
 * y CSP estricta (sin `unsafe-inline` en scripts ni `ws://`, habilitando `capacitor:`) en build.
 */
function tintelCspPlugin(): Plugin {
  return {
    name: 'tintel-csp-policy',
    transformIndexHtml(html, ctx) {
      const targetCsp = ctx.server ? DEV_CSP : PROD_CSP;
      return html.replace(
        /(<meta\s+http-equiv="Content-Security-Policy"\s+content=")[^"]*(")/i,
        `$1${targetCsp}$2`
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), tintelCspPlugin(), tintelLocalDiskPlugin()],
  define: {
    __TINTEL_ANDROID_GOOGLE_CLIENT_ID__: JSON.stringify(readBundledAndroidClientId()),
  },
  resolve: {
    preserveSymlinks: true,
  },
  server: {
    port: 5173,
    host: '127.0.0.1',
    watch: {
      ignored: [
        '**/release/**',
        '**/backups/**',
        '**/data/**',
        '**/evidence/**',
        '**/REPORTES/**',
        '**/android/**',
        '**/src_backup_*/**',
      ],
    },
  },
  build: {
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (
            id.includes('node_modules/react/') ||
            id.includes('node_modules/react-dom/') ||
            id.includes('node_modules/scheduler/')
          ) {
            return 'vendor-react';
          }
          if (id.includes('node_modules/dexie')) {
            return 'vendor-db';
          }
          if (id.includes('node_modules/pdfjs-dist')) {
            return 'vendor-pdfjs';
          }
          if (id.includes('node_modules/pdf-lib') || id.includes('node_modules/@pdf-lib')) {
            return 'vendor-pdflib';
          }
          return undefined;
        },
      },
    },
  },
});
