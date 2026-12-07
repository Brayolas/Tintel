import { afterEach, describe, expect, it, vi } from 'vitest';
import { saveOrShareFile } from './fileSave';

describe('fileSave multiplataforma (browser y Capacitor)', () => {
  const originalWindow = (globalThis as unknown as { window?: unknown }).window;

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalWindow !== undefined) {
      (globalThis as unknown as { window?: unknown }).window = originalWindow;
    } else {
      delete (globalThis as unknown as { window?: unknown }).window;
    }
  });

  it('sanitiza caracteres invalidos en el nombre y devuelve noop sin DOM en entorno Node', async () => {
    const res = await saveOrShareFile(
      new Blob(['hola'], { type: 'text/plain' }),
      'Apuntes: "Tema/1"?.pdf',
      'application/pdf'
    );
    expect(res.method).toBe('noop');
    expect(res.filename).toBe('Apuntes_ _Tema_1__.pdf');
  });

  it('usa Capacitor Filesystem + Share cuando esta en plataforma nativa con Share disponible', async () => {
    const writeFile = vi.fn().mockResolvedValue(undefined);
    const getUri = vi.fn().mockResolvedValue({ uri: 'file:///cache/exports/Nota.pdf' });
    const share = vi.fn().mockResolvedValue(undefined);

    (globalThis as unknown as { window: unknown }).window = {
      Capacitor: {
        isNativePlatform: () => true,
        Plugins: {
          Filesystem: { writeFile, getUri },
          Share: { share },
        },
      },
    };

    const res = await saveOrShareFile(
      new Blob(['pdf-bytes'], { type: 'application/pdf' }),
      'Nota.pdf',
      'application/pdf'
    );

    expect(res.method).toBe('capacitor-share');
    expect(writeFile).toHaveBeenCalledWith(
      expect.objectContaining({
        path: 'exports/Nota.pdf',
        directory: 'CACHE',
        recursive: true,
      })
    );
    expect(getUri).toHaveBeenCalledWith({ path: 'exports/Nota.pdf', directory: 'CACHE' });
    expect(share).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Nota.pdf',
        url: 'file:///cache/exports/Nota.pdf',
      })
    );
  });

  it('guarda en DOCUMENTS/Tintel cuando Share no esta disponible en Capacitor', async () => {
    const writeFile = vi.fn().mockResolvedValue(undefined);

    (globalThis as unknown as { window: unknown }).window = {
      Capacitor: {
        isNativePlatform: () => true,
        Plugins: {
          Filesystem: { writeFile },
        },
      },
    };

    const res = await saveOrShareFile(
      new Blob(['{"ok":true}'], { type: 'application/json' }),
      'Respaldo.tintel',
      'application/json'
    );

    expect(res.method).toBe('capacitor-documents');
    expect(writeFile).toHaveBeenCalledWith(
      expect.objectContaining({
        path: 'Tintel/Respaldo.tintel',
        directory: 'DOCUMENTS',
        recursive: true,
      })
    );
  });
});
