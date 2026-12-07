const fs = require('node:fs');
const path = require('node:path');

const MIME_TO_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/svg+xml': '.svg',
  'application/pdf': '.pdf',
};

const EXT_TO_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
};

function sanitizeFileName(name) {
  return (name || 'Cuaderno').replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').slice(0, 60);
}

function sanitizeIdentifier(id) {
  const clean = String(id || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
  return clean || `id_${Date.now()}`;
}

async function writeFileAtomic(targetPath, content) {
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  await fs.promises.writeFile(tmpPath, content);
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await fs.promises.rename(tmpPath, targetPath);
      return;
    } catch (err) {
      lastErr = err;
      if (err && (err.code === 'EPERM' || err.code === 'EBUSY') && attempt < 2) {
        await new Promise((r) => setTimeout(r, 35 * (attempt + 1)));
        continue;
      }
      break;
    }
  }
  try {
    await fs.promises.unlink(tmpPath);
  } catch {}
  throw lastErr;
}

function createStorageService(dataRoot) {
  const notebooksDir = path.resolve(dataRoot, 'cuadernos');
  const assetsDir = path.resolve(dataRoot, 'assets');
  const trashDir = path.resolve(dataRoot, '.trash');
  const libraryFile = path.resolve(dataRoot, 'library.json');
  const savedNotebookSignatures = new Map();
  const notebookPagesCache = new Map();
  let assetFilenameIndex = null;
  let writeQueue = Promise.resolve();

  const ensureAssetIndex = async () => {
    if (assetFilenameIndex) return assetFilenameIndex;
    const files = await fs.promises.readdir(assetsDir);
    const nextMap = new Map();
    for (const file of files) {
      if (file.endsWith('.tmp')) continue;
      const baseId = file.includes('.') ? file.slice(0, file.lastIndexOf('.')) : file;
      if (!nextMap.has(baseId)) {
        nextMap.set(baseId, file);
      }
    }
    assetFilenameIndex = nextMap;
    return assetFilenameIndex;
  };

  const ensureDirs = () => {
    for (const dir of [dataRoot, notebooksDir, assetsDir, trashDir]) {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
    }
  };

  ensureDirs();

  // Limpiar archivos temporales (.tmp) huérfanos de sesiones anteriores
  try {
    for (const dir of [dataRoot, notebooksDir, assetsDir]) {
      for (const f of fs.readdirSync(dir)) {
        if (f.endsWith('.tmp')) {
          try {
            fs.unlinkSync(path.join(dir, f));
          } catch {}
        }
      }
    }
  } catch {}

  const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
  const purgeExpiredTrash = async () => {
    try {
      const entries = await fs.promises.readdir(trashDir);
      const cutoff = Date.now() - TRASH_RETENTION_MS;
      for (const entry of entries) {
        const fullPath = path.join(trashDir, entry);
        try {
          const st = await fs.promises.stat(fullPath);
          if (st.mtimeMs < cutoff) {
            await fs.promises.unlink(fullPath);
          }
        } catch {}
      }
    } catch {}
  };
  void purgeExpiredTrash();

  const loadLibrary = async () => {
    ensureDirs();
    if (!fs.existsSync(libraryFile)) {
      return { exists: false, dataPath: dataRoot };
    }

    const rawLib = JSON.parse(await fs.promises.readFile(libraryFile, 'utf-8'));
    const folders = Array.isArray(rawLib.folders) ? rawLib.folders : [];
    const notebooks = Array.isArray(rawLib.notebooks) ? rawLib.notebooks : [];
    const elements = Array.isArray(rawLib.elements) ? rawLib.elements : [];
    const settings = rawLib.settings || {};

    let pages = [];
    if (Array.isArray(rawLib.pages)) {
      pages = rawLib.pages;
      // Poblar notebookPagesCache tambien al migrar desde library.json v1 con paginas embebidas
      for (const pg of pages) {
        if (!pg || !pg.notebookId || !pg.id) continue;
        let pageMap = notebookPagesCache.get(pg.notebookId);
        if (!pageMap) {
          pageMap = new Map();
          notebookPagesCache.set(pg.notebookId, pageMap);
        }
        pageMap.set(pg.id, pg);
      }
    } else {
      for (const nb of notebooks) {
        const safeId = sanitizeIdentifier(nb.id);
        const safeDiskFile =
          typeof nb.diskFile === 'string' && nb.diskFile.trim()
            ? path.basename(nb.diskFile)
            : `${sanitizeFileName(nb.title)}_${safeId}.json`;
        const nbFile = path.resolve(notebooksDir, safeDiskFile);
        if (!nbFile.startsWith(notebooksDir + path.sep)) continue;
        if (fs.existsSync(nbFile)) {
          try {
            const nbData = JSON.parse(await fs.promises.readFile(nbFile, 'utf-8'));
            if (Array.isArray(nbData.pages)) {
              pages.push(...nbData.pages);
              notebookPagesCache.set(
                nb.id,
                new Map(nbData.pages.filter((p) => p && p.id).map((p) => [p.id, p]))
              );
            }
          } catch (parseErr) {
            console.error('[Tintel] Archivo de cuaderno corrupto:', nbFile, parseErr);
          }
        }
      }
    }

    return {
      exists: true,
      dataPath: dataRoot,
      folders,
      notebooks,
      pages,
      elements,
      settings,
    };
  };

  const saveLibrary = (payload) => {
    const task = writeQueue.then(async () => {
      ensureDirs();
      const folders = Array.isArray(payload.folders) ? payload.folders : [];
      const notebooks = Array.isArray(payload.notebooks) ? payload.notebooks : [];
      const pages = Array.isArray(payload.pages) ? payload.pages : [];
      let elements = Array.isArray(payload.elements) ? payload.elements : null;
      if (elements === null && fs.existsSync(libraryFile)) {
        try {
          const prevLib = JSON.parse(await fs.promises.readFile(libraryFile, 'utf-8'));
          elements = Array.isArray(prevLib.elements) ? prevLib.elements : [];
        } catch {
          elements = [];
        }
      }
      if (!elements) elements = [];
      const dirtyNotebookIds = Array.isArray(payload.dirtyNotebookIds)
        ? new Set(payload.dirtyNotebookIds)
        : null;
      const pagePatchMode = Boolean(payload.pagePatchMode);
      const deletedPageIds = Array.isArray(payload.deletedPageIds)
        ? payload.deletedPageIds
        : [];
      const settings = payload.settings || {};

      const activeFilesLower = new Set();
      const activeNotebookIds = new Set();
      const enrichedNotebooks = [];

      const existingBefore = await fs.promises.readdir(notebooksDir);
      const existingLowerMap = new Map();
      for (const f of existingBefore) {
        existingLowerMap.set(f.toLowerCase(), f);
      }

      const existingJsonCount = existingBefore.filter((f) => f.endsWith('.json')).length;
      if (notebooks.length === 0 && existingJsonCount > 0 && !payload.allowEmptyLibrary) {
        return { ok: true, skippedEmptyOverwrite: true, dataPath: dataRoot };
      }

      const pagesByNotebook = new Map();
      for (const p of pages) {
        if (!p || !p.notebookId) continue;
        let list = pagesByNotebook.get(p.notebookId);
        if (!list) {
          list = [];
          pagesByNotebook.set(p.notebookId, list);
        }
        list.push(p);
      }

      for (const nb of notebooks) {
        const safeId = sanitizeIdentifier(nb.id);
        const fileName = `${sanitizeFileName(nb.title)}_${safeId}.json`;
        const fileNameLower = fileName.toLowerCase();
        activeFilesLower.add(fileNameLower);
        activeNotebookIds.add(nb.id);

        const targetPath = path.resolve(notebooksDir, fileName);
        if (!targetPath.startsWith(notebooksDir + path.sep)) {
          continue;
        }

        const existingExactCase = existingLowerMap.get(fileNameLower);
        if (existingExactCase && existingExactCase !== fileName) {
          try {
            await fs.promises.rename(path.join(notebooksDir, existingExactCase), targetPath);
          } catch {}
        }

        if (dirtyNotebookIds && !dirtyNotebookIds.has(nb.id) && fs.existsSync(targetPath)) {
          enrichedNotebooks.push({ ...nb, diskFile: fileName });
          continue;
        }

        let nbPages;
        if (pagePatchMode) {
          let pageMap = notebookPagesCache.get(nb.id);
          if (!pageMap) {
            pageMap = new Map();
            let seedFile = fs.existsSync(targetPath) ? targetPath : null;
            if (!seedFile) {
              const suffix = `_${safeId}.json`.toLowerCase();
              const prevFile = existingBefore.find((f) => f.toLowerCase().endsWith(suffix));
              if (prevFile) {
                const candidate = path.resolve(notebooksDir, prevFile);
                if (candidate.startsWith(notebooksDir + path.sep) && fs.existsSync(candidate)) {
                  seedFile = candidate;
                }
              }
            }
            if (seedFile) {
              try {
                const prevData = JSON.parse(await fs.promises.readFile(seedFile, 'utf-8'));
                if (Array.isArray(prevData.pages)) {
                  for (const pg of prevData.pages) {
                    if (pg && pg.id) pageMap.set(pg.id, pg);
                  }
                }
              } catch {}
            }
            notebookPagesCache.set(nb.id, pageMap);
          }

          for (const delId of deletedPageIds) {
            pageMap.delete(delId);
          }
          for (const patchedPage of pagesByNotebook.get(nb.id) || []) {
            if (patchedPage && patchedPage.id) {
              pageMap.set(patchedPage.id, patchedPage);
            }
          }
          nbPages = Array.from(pageMap.values()).sort(
            (a, b) => (a.index ?? 0) - (b.index ?? 0)
          );
        } else {
          nbPages = (pagesByNotebook.get(nb.id) || []).sort(
            (a, b) => (a.index ?? 0) - (b.index ?? 0)
          );
          notebookPagesCache.set(
            nb.id,
            new Map(nbPages.filter((p) => p && p.id).map((p) => [p.id, p]))
          );
        }

        let maxPageUpdated = 0;
        let totalStrokes = 0;
        let totalImages = 0;
        let totalTextBoxes = 0;
        let totalBookmarks = 0;
        for (const pg of nbPages) {
          if ((pg.updatedAt || 0) > maxPageUpdated) {
            maxPageUpdated = pg.updatedAt || 0;
          }
          totalStrokes += Array.isArray(pg.strokes) ? pg.strokes.length : 0;
          totalImages += Array.isArray(pg.images) ? pg.images.length : 0;
          totalTextBoxes += Array.isArray(pg.textBoxes) ? pg.textBoxes.length : 0;
          if (pg.bookmarked) totalBookmarks += 1;
        }

        const signature = `${fileName}_${nb.updatedAt || 0}_${nbPages.length}_${maxPageUpdated}_${totalStrokes}_${totalImages}_${totalTextBoxes}_${totalBookmarks}`;

        if (savedNotebookSignatures.get(nb.id) !== signature || !fs.existsSync(targetPath)) {
          const notebookPayload = {
            format: 'tintel_notebook',
            updatedAt: new Date().toISOString(),
            notebook: nb,
            pages: nbPages,
          };

          await writeFileAtomic(targetPath, JSON.stringify(notebookPayload));
          savedNotebookSignatures.set(nb.id, signature);
        }

        enrichedNotebooks.push({ ...nb, diskFile: fileName });
      }

      for (const cachedId of Array.from(savedNotebookSignatures.keys())) {
        if (!activeNotebookIds.has(cachedId)) {
          savedNotebookSignatures.delete(cachedId);
          notebookPagesCache.delete(cachedId);
        }
      }

      await writeFileAtomic(
        libraryFile,
        JSON.stringify({
          format: 'tintel_library_v2',
          updatedAt: new Date().toISOString(),
          folders,
          notebooks: enrichedNotebooks,
          elements,
          settings,
        })
      );

      const existingFiles = await fs.promises.readdir(notebooksDir);
      for (const file of existingFiles) {
        if (file.endsWith('.json') && !activeFilesLower.has(file.toLowerCase())) {
          try {
            await fs.promises.rename(
              path.join(notebooksDir, file),
              path.join(trashDir, `${Date.now()}_${file}`)
            );
          } catch {}
        }
      }

      return { ok: true, dataPath: dataRoot };
    });
    writeQueue = task.catch(() => {});
    return task;
  };

  const putAsset = async (id, bytes, mimeType) => {
    ensureDirs();
    const safeId = sanitizeIdentifier(id);
    const ext = MIME_TO_EXT[mimeType] || '.bin';
    const fileName = `${safeId}${ext}`;
    const targetPath = path.resolve(assetsDir, fileName);
    if (!targetPath.startsWith(assetsDir + path.sep)) return false;

    // Deduplicación por hash: si ya existe en disco, no reescribir
    if (fs.existsSync(targetPath)) {
      if (assetFilenameIndex) assetFilenameIndex.set(safeId, fileName);
      return true;
    }

    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    await writeFileAtomic(targetPath, buf);
    if (assetFilenameIndex) assetFilenameIndex.set(safeId, fileName);
    return true;
  };

  const getAsset = async (id) => {
    ensureDirs();
    const safeId = sanitizeIdentifier(id);
    let idx = await ensureAssetIndex();
    let match = idx.get(safeId);
    if (!match) return null;

    let fullPath = path.resolve(assetsDir, match);
    if (!fullPath.startsWith(assetsDir + path.sep)) return null;

    let buf;
    try {
      buf = await fs.promises.readFile(fullPath);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        assetFilenameIndex = null;
        idx = await ensureAssetIndex();
        match = idx.get(safeId);
        if (!match) return null;
        fullPath = path.resolve(assetsDir, match);
        if (!fullPath.startsWith(assetsDir + path.sep)) return null;
        buf = await fs.promises.readFile(fullPath);
      } else {
        throw err;
      }
    }

    const ext = path.extname(match).toLowerCase();
    return {
      bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
      mimeType: EXT_TO_MIME[ext] || 'application/octet-stream',
    };
  };

  const gcAssets = async (referencedIds) => {
    ensureDirs();
    const keepSet = new Set((referencedIds || []).map((id) => sanitizeIdentifier(id)));
    const files = await fs.promises.readdir(assetsDir);
    const now = Date.now();
    const GRACE_MS = 5 * 60 * 1000;

    for (const file of files) {
      if (file.endsWith('.tmp')) continue;
      const baseId = file.includes('.') ? file.slice(0, file.lastIndexOf('.')) : file;
      if (keepSet.has(baseId)) continue;
      const fullPath = path.join(assetsDir, file);
      try {
        const st = await fs.promises.stat(fullPath);
        if (now - st.mtimeMs > GRACE_MS) {
          await fs.promises.rename(fullPath, path.join(trashDir, `${now}_${file}`));
          if (assetFilenameIndex) assetFilenameIndex.delete(baseId);
        }
      } catch {}
    }
  };

  const awaitPendingWrites = () => writeQueue;

  return {
    loadLibrary,
    saveLibrary,
    putAsset,
    getAsset,
    gcAssets,
    awaitPendingWrites,
  };
}

module.exports = {
  createStorageService,
  sanitizeFileName,
  sanitizeIdentifier,
  writeFileAtomic,
};
