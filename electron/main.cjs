const { app, BrowserWindow, ipcMain, Menu, session, shell } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createStorageService, writeFileAtomic } = require('./storageService.cjs');
const { createGoogleAuthService } = require('./googleAuthService.cjs');

let activeDataRoot = null;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const STRICT_APP_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.googleusercontent.com; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self' data: blob: https://www.googleapis.com https://oauth2.googleapis.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

function resolveDataRoot() {
  const isPortable = Boolean(process.env.PORTABLE_EXECUTABLE_DIR);
  const appBaseDir = app.isPackaged
    ? process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath)
    : process.cwd();

  const localCandidate = path.join(appBaseDir, 'data');
  const userDataCandidate = path.join(app.getPath('userData'), 'data');

  const canWriteDir = (dirPath) => {
    try {
      if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true });
      }
      const testFile = path.join(dirPath, '.write_test');
      fs.writeFileSync(testFile, 'ok');
      fs.unlinkSync(testFile);
      return true;
    } catch {
      return false;
    }
  };

  if (!app.isPackaged || isPortable || fs.existsSync(path.join(localCandidate, 'library.json'))) {
    if (canWriteDir(localCandidate)) {
      return localCandidate;
    }
  }

  canWriteDir(userDataCandidate);
  return userDataCandidate;
}

function resolveAuthDir() {
  const currentUserData = app.getPath('userData');
  try {
    if (!fs.existsSync(currentUserData)) {
      fs.mkdirSync(currentUserData, { recursive: true });
    }
  } catch {}
  return currentUserData;
}

/**
 * Servidor estatico local exclusivo para los assets compilados de `dist/`.
 * Toda la lectura/escritura de biblioteca, cuadernos y binarios ocurre por IPC nativo
 * a traves de `electron/storageService.cjs`.
 */
function startEmbeddedServer(distDir) {
  const resolvedDistDir = path.resolve(distDir);

  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      const hostHeader = String(req.headers.host || '');
      if (hostHeader && !/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(hostHeader)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden Host');
        return;
      }

      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      let pathname;
      try {
        pathname = decodeURIComponent(urlObj.pathname);
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad Request');
        return;
      }

      const safeRel = pathname === '/' ? '/index.html' : pathname;
      let filePath = path.resolve(resolvedDistDir, '.' + safeRel);

      if (filePath !== resolvedDistDir && !filePath.startsWith(resolvedDistDir + path.sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      let targetStat = null;
      try {
        targetStat = await fs.promises.stat(filePath);
      } catch {}

      if (!targetStat || targetStat.isDirectory()) {
        // Devolver 404 real para recursos con extension inexistentes; fallback SPA solo en rutas sin extension
        if (path.extname(safeRel)) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not found');
          return;
        }
        filePath = path.join(resolvedDistDir, 'index.html');
      }

      try {
        const ext = path.extname(filePath).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';
        const content = await fs.promises.readFile(filePath);
        const headers = { 'Content-Type': contentType };
        if (ext === '.html') {
          headers['Content-Security-Policy'] = STRICT_APP_CSP;
        } else if (safeRel.startsWith('/assets/')) {
          headers['Cache-Control'] = 'public, max-age=31536000, immutable';
        }
        res.writeHead(200, headers);
        res.end(content);
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
      }
    });

    server.on('error', (err) => {
      if (err && err.code === 'EADDRINUSE') {
        server.listen(0, '127.0.0.1', () => {
          const addr = server.address();
          resolve({ server, port: addr.port });
        });
      } else {
        reject(err);
      }
    });

    // Puerto local fijo para mantener el mismo origen de IndexedDB/localStorage entre reinicios
    server.listen(45789, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

let mainWindow = null;
let localServer = null;
let activeStorageService = null;
let activeAuthService = null;
let trustedOrigin = null;

function assertTrustedSender(event) {
  const senderUrl =
    (event && event.senderFrame && event.senderFrame.url) ||
    (event && event.sender && typeof event.sender.getURL === 'function' ? event.sender.getURL() : '');
  if (!trustedOrigin || !senderUrl) {
    throw new Error('Remitente IPC no autorizado');
  }
  let parsed;
  try {
    parsed = new URL(senderUrl);
  } catch {
    throw new Error('URL de remitente IPC invalida');
  }
  if (parsed.origin !== trustedOrigin) {
    throw new Error(`Origen IPC bloqueado: ${parsed.origin}`);
  }
}

function registerStorageIpcHandlers(storage) {
  ipcMain.removeHandler('tintel:load-library');
  ipcMain.removeHandler('tintel:save-library');
  ipcMain.removeHandler('tintel:put-asset');
  ipcMain.removeHandler('tintel:get-asset');
  ipcMain.removeHandler('tintel:gc-assets');

  ipcMain.handle('tintel:load-library', (event) => {
    assertTrustedSender(event);
    return storage.loadLibrary();
  });
  ipcMain.handle('tintel:save-library', (event, payload) => {
    assertTrustedSender(event);
    const parsed = typeof payload === 'string' ? JSON.parse(payload) : payload;
    return storage.saveLibrary(parsed);
  });
  ipcMain.handle('tintel:put-asset', (event, { id, bytes, mimeType }) => {
    assertTrustedSender(event);
    return storage.putAsset(id, bytes, mimeType);
  });
  ipcMain.handle('tintel:get-asset', (event, id) => {
    assertTrustedSender(event);
    return storage.getAsset(id);
  });
  ipcMain.handle('tintel:gc-assets', (event, referencedIds) => {
    assertTrustedSender(event);
    return storage.gcAssets(referencedIds);
  });
}

function registerAuthIpcHandlers(authService) {
  ipcMain.removeHandler('tintel:auth-status');
  ipcMain.removeHandler('tintel:auth-set-config');
  ipcMain.removeHandler('tintel:auth-sign-in');
  ipcMain.removeHandler('tintel:auth-sign-out');
  ipcMain.removeHandler('tintel:auth-get-token');

  ipcMain.handle('tintel:auth-status', (event) => {
    assertTrustedSender(event);
    return authService.getStatus();
  });
  ipcMain.handle('tintel:auth-set-config', (event, config) => {
    assertTrustedSender(event);
    return authService.setConfig(config || {});
  });
  ipcMain.handle('tintel:auth-sign-in', (event) => {
    assertTrustedSender(event);
    return authService.signIn();
  });
  ipcMain.handle('tintel:auth-sign-out', (event) => {
    assertTrustedSender(event);
    return authService.signOut();
  });
  ipcMain.handle('tintel:auth-get-token', (event, forceRefresh) => {
    assertTrustedSender(event);
    return authService.getAccessToken(Boolean(forceRefresh));
  });
}

const DEFAULT_WINDOW_THEME = {
  color: '#16171b',
  symbolColor: '#e4e4e7',
  bgColor: '#121316',
};

function getWindowThemeFilePath() {
  if (Boolean(process.env.PORTABLE_EXECUTABLE_DIR) && activeDataRoot) {
    return path.join(activeDataRoot, 'window-theme.json');
  }
  return path.join(app.getPath('userData'), 'window-theme.json');
}

function sanitizeHexColor(val, fallback) {
  return typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val.trim()) ? val.trim() : fallback;
}

function loadSavedWindowTheme() {
  try {
    const filePath = getWindowThemeFilePath();
    if (!fs.existsSync(filePath)) return DEFAULT_WINDOW_THEME;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return {
      color: sanitizeHexColor(raw?.color, DEFAULT_WINDOW_THEME.color),
      symbolColor: sanitizeHexColor(raw?.symbolColor, DEFAULT_WINDOW_THEME.symbolColor),
      bgColor: sanitizeHexColor(raw?.bgColor, DEFAULT_WINDOW_THEME.bgColor),
    };
  } catch {
    return DEFAULT_WINDOW_THEME;
  }
}

let pendingWindowTheme = null;
let saveWindowThemeTimer = null;
let windowThemeWriteChain = Promise.resolve();

async function writeWindowThemeAtomic(theme) {
  try {
    const filePath = getWindowThemeFilePath();
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    await writeFileAtomic(filePath, JSON.stringify(theme));
  } catch {}
}

function flushPendingWindowTheme() {
  if (saveWindowThemeTimer) {
    clearTimeout(saveWindowThemeTimer);
    saveWindowThemeTimer = null;
  }
  if (!pendingWindowTheme) return windowThemeWriteChain;
  const toWrite = pendingWindowTheme;
  pendingWindowTheme = null;
  windowThemeWriteChain = windowThemeWriteChain.then(() => writeWindowThemeAtomic(toWrite));
  return windowThemeWriteChain;
}

function scheduleSaveWindowTheme(theme) {
  pendingWindowTheme = theme;
  if (saveWindowThemeTimer) {
    clearTimeout(saveWindowThemeTimer);
  }
  saveWindowThemeTimer = setTimeout(() => {
    saveWindowThemeTimer = null;
    void flushPendingWindowTheme();
  }, 250);
}

function registerWindowIpcHandlers() {
  ipcMain.removeHandler('tintel:set-titlebar-overlay');
  ipcMain.handle('tintel:set-titlebar-overlay', (event, payload) => {
    assertTrustedSender(event);
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
    const color = sanitizeHexColor(payload?.color, DEFAULT_WINDOW_THEME.color);
    const symbolColor = sanitizeHexColor(payload?.symbolColor, DEFAULT_WINDOW_THEME.symbolColor);
    const bgColor = sanitizeHexColor(payload?.bgColor, DEFAULT_WINDOW_THEME.bgColor);
    scheduleSaveWindowTheme({ color, symbolColor, bgColor });
    try {
      if (typeof mainWindow.setBackgroundColor === 'function') {
        mainWindow.setBackgroundColor(bgColor);
      }
      if (typeof mainWindow.setTitleBarOverlay === 'function') {
        mainWindow.setTitleBarOverlay({ color, symbolColor, height: 30 });
      }
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  ipcMain.removeHandler('tintel:set-fullscreen');
  ipcMain.handle('tintel:set-fullscreen', (event, enabled) => {
    assertTrustedSender(event);
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, isFullScreen: false };
    try {
      const target = Boolean(enabled);
      if (mainWindow.isFullScreen() !== target) {
        mainWindow.setFullScreen(target);
      }
      return { ok: true, isFullScreen: mainWindow.isFullScreen() };
    } catch {
      return { ok: false, isFullScreen: false };
    }
  });

  ipcMain.removeHandler('tintel:get-fullscreen');
  ipcMain.handle('tintel:get-fullscreen', (event) => {
    assertTrustedSender(event);
    return {
      isFullScreen: Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFullScreen()),
    };
  });
}

async function createMainWindow() {
  const dataRoot = resolveDataRoot();
  activeDataRoot = dataRoot;
  activeStorageService = createStorageService(dataRoot);
  activeAuthService = createGoogleAuthService(resolveAuthDir());
  registerStorageIpcHandlers(activeStorageService);
  registerAuthIpcHandlers(activeAuthService);
  registerWindowIpcHandlers();
  const savedWindowTheme = loadSavedWindowTheme();
  const distDir = path.join(__dirname, '..', 'dist');
  const iconPath = path.join(
    __dirname,
    '..',
    app.isPackaged ? 'dist' : 'public',
    'favicon.ico'
  );

  Menu.setApplicationMenu(null);

  mainWindow = new BrowserWindow({
    title: 'Tintel',
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: savedWindowTheme.bgColor,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: savedWindowTheme.color,
      symbolColor: savedWindowTheme.symbolColor,
      height: 30,
    },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.on('page-title-updated', (e) => {
    e.preventDefault();
    if (mainWindow) {
      mainWindow.setTitle('Tintel');
    }
  });

  mainWindow.on('enter-full-screen', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('tintel:fullscreen-changed', true);
    }
  });

  mainWindow.on('leave-full-screen', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('tintel:fullscreen-changed', false);
    }
  });

  if (!app.isPackaged) {
    mainWindow.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const isF12 = input.key === 'F12';
      const isCtrlShiftI =
        (input.control || input.meta) && input.shift && input.key.toLowerCase() === 'i';
      if (isF12 || isCtrlShiftI) {
        mainWindow.webContents.toggleDevTools();
        event.preventDefault();
      }
    });
  }

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  let targetUrl;
  if (devUrl) {
    trustedOrigin = new URL(devUrl).origin;
    targetUrl = devUrl;
  } else {
    const started = await startEmbeddedServer(distDir);
    localServer = started.server;
    trustedOrigin = `http://127.0.0.1:${started.port}`;
    targetUrl = `${trustedOrigin}/`;
  }

  const isTrustedRequestOrigin = (rawUrl) => {
    if (!trustedOrigin || !rawUrl) return false;
    try {
      return new URL(rawUrl).origin === trustedOrigin;
    } catch {
      return false;
    }
  };

  session.defaultSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    if (permission === 'media') {
      return isTrustedRequestOrigin(requestingOrigin);
    }
    return false;
  });

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (permission === 'media') {
      const originUrl = (details && details.requestingUrl) || (webContents && webContents.getURL()) || '';
      callback(isTrustedRequestOrigin(originUrl));
      return;
    }
    callback(false);
  });

  mainWindow.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });

  mainWindow.webContents.on('will-navigate', (event, navigationUrl) => {
    try {
      const targetOrigin = new URL(navigationUrl).origin;
      if (targetOrigin === trustedOrigin) return;
    } catch {}
    event.preventDefault();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  await mainWindow.loadURL(targetUrl);

  let isQuitting = false;
  mainWindow.on('close', async (e) => {
    if (isQuitting) return;
    e.preventDefault();
    isQuitting = true;
    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        await Promise.race([
          mainWindow.webContents
            .executeJavaScript(`
              (typeof window !== 'undefined' && typeof window.__flushTintel === 'function')
                ? window.__flushTintel()
                : Promise.resolve()
            `)
            .catch(() => {}),
          new Promise((r) => setTimeout(r, 4000)),
        ]);
      }
      await Promise.race([
        Promise.all([
          activeStorageService ? activeStorageService.awaitPendingWrites() : Promise.resolve(),
          flushPendingWindowTheme(),
        ]),
        new Promise((r) => setTimeout(r, 4000)),
      ]);
    } catch (err) {
      console.error('Error esperando persistencia al cerrar la ventana:', err);
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.destroy();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }
  });

  app.whenReady().then(createMainWindow).catch((err) => {
    console.error('[Tintel] Error fatal iniciando ventana principal:', err);
    app.quit();
  });
}

app.on('window-all-closed', () => {
  if (localServer) {
    try {
      localServer.close();
    } catch {}
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
