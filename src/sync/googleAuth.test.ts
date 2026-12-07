import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AndroidGoogleAuthProvider,
  buildAndroidRedirectUri,
  getGoogleAuthProvider,
  resetCachedAuthProviderForTests,
} from './googleAuth';

describe('googleAuth Android Capacitor provider (OAuth PKCE)', () => {
  const originalWindow = (globalThis as unknown as { window?: unknown }).window;
  const originalLocalStorage = (globalThis as unknown as { localStorage?: unknown }).localStorage;

  beforeEach(() => {
    resetCachedAuthProviderForTests();
    const store = new Map<string, string>();
    (globalThis as unknown as { localStorage: Storage }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, String(v));
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => {
        store.clear();
      },
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() {
        return store.size;
      },
    } as Storage;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetCachedAuthProviderForTests();
    if (originalWindow !== undefined) {
      (globalThis as unknown as { window?: unknown }).window = originalWindow;
    } else {
      delete (globalThis as unknown as { window?: unknown }).window;
    }
    if (originalLocalStorage !== undefined) {
      (globalThis as unknown as { localStorage?: unknown }).localStorage = originalLocalStorage;
    } else {
      delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
    }
  });

  it('construye redirectUri inverso de Google Cloud Android a partir del Client ID', () => {
    expect(buildAndroidRedirectUri('123456-abcxyz.apps.googleusercontent.com')).toBe(
      'com.googleusercontent.apps.123456-abcxyz:/oauth2redirect'
    );
    expect(buildAndroidRedirectUri('')).toBe('com.tintel.app:/oauth2redirect');
  });

  it('selecciona AndroidGoogleAuthProvider en entorno Capacitor nativo', () => {
    (globalThis as unknown as { window: unknown }).window = {
      Capacitor: { isNativePlatform: () => true },
    };
    const provider = getGoogleAuthProvider();
    expect(provider.isSupported()).toBe(true);
    expect(provider).toBeInstanceOf(AndroidGoogleAuthProvider);
  });

  it('guarda Client ID Android sin requerir Client Secret y exige configuracion antes de signIn', async () => {
    const provider = new AndroidGoogleAuthProvider();
    const initial = await provider.getStatus();
    expect(initial.isAndroidNative).toBe(true);
    expect(initial.hasClientSecret).toBe(false);

    if (!initial.hasClientId) {
      const blocked = await provider.signIn();
      expect(blocked.ok).toBe(false);
      expect(blocked.error).toMatch(/Client ID/i);
    }

    const updated = await provider.setConfig('98765-test.apps.googleusercontent.com');
    expect(updated.hasClientId).toBe(true);
    expect(updated.clientId).toBe('98765-test.apps.googleusercontent.com');
    expect(updated.hasClientSecret).toBe(false);
  });
});
