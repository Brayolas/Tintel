import type { CloudUserProfile } from '../types/tintel';
import {
  isCapacitorNative,
  subscribeCapacitorOAuthCallback,
} from '../platform/capacitorBridge';

declare const __TINTEL_ANDROID_GOOGLE_CLIENT_ID__: string | undefined;

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_ENDPOINT = 'https://www.googleapis.com/oauth2/v2/userinfo';
const GOOGLE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';

const ANDROID_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/drive.appdata',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
].join(' ');

const ANDROID_AUTH_STORAGE_KEY = 'tintel_android_google_auth_v1';

export interface GoogleAuthStatus {
  supported: boolean;
  signedIn: boolean;
  user: CloudUserProfile | null;
  hasClientId: boolean;
  clientId: string;
  hasClientSecret: boolean;
  hasBundledConfig?: boolean;
  isAndroidNative?: boolean;
  encryptionAvailable: boolean;
}

export interface GoogleAccessTokenResult {
  ok: boolean;
  accessToken?: string;
  user?: CloudUserProfile | null;
  needsReauth?: boolean;
  error?: string;
}

export interface GoogleSignInResult {
  ok: boolean;
  user?: CloudUserProfile | null;
  status?: GoogleAuthStatus;
  error?: string;
}

interface ElectronAuthBridge {
  isElectronAuth?: boolean;
  getStatus: () => Promise<Omit<GoogleAuthStatus, 'supported'>>;
  setConfig: (config: { clientId: string; clientSecret?: string }) => Promise<{
    ok: boolean;
    status: Omit<GoogleAuthStatus, 'supported'>;
  }>;
  signIn: () => Promise<GoogleSignInResult>;
  signOut: () => Promise<{ ok: boolean; status: Omit<GoogleAuthStatus, 'supported'> }>;
  getAccessToken: (forceRefresh?: boolean) => Promise<GoogleAccessTokenResult>;
}

export interface GoogleAuthProvider {
  isSupported(): boolean;
  getStatus(): Promise<GoogleAuthStatus>;
  setConfig(clientId: string, clientSecret?: string): Promise<GoogleAuthStatus>;
  signIn(): Promise<GoogleSignInResult>;
  signOut(): Promise<GoogleAuthStatus>;
  getAccessToken(forceRefresh?: boolean): Promise<GoogleAccessTokenResult>;
}

function getElectronAuthBridge(): ElectronAuthBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as { tintelAuth?: ElectronAuthBridge }).tintelAuth;
  return bridge && bridge.isElectronAuth ? bridge : null;
}

function getBundledAndroidClientId(): string {
  try {
    return typeof __TINTEL_ANDROID_GOOGLE_CLIENT_ID__ === 'string'
      ? __TINTEL_ANDROID_GOOGLE_CLIENT_ID__.trim()
      : '';
  } catch {
    return '';
  }
}

export function buildAndroidRedirectUri(clientId: string): string {
  const clean = String(clientId || '').trim();
  const suffix = '.apps.googleusercontent.com';
  if (clean.endsWith(suffix) && clean.length > suffix.length) {
    const prefix = clean.slice(0, clean.length - suffix.length);
    return `com.googleusercontent.apps.${prefix}:/oauth2redirect`;
  }
  return 'com.tintel.app:/oauth2redirect';
}

function base64UrlFromBytes(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function createWebPkcePair(): Promise<{ verifier: string; challenge: string }> {
  const randomBytes = new Uint8Array(64);
  crypto.getRandomValues(randomBytes);
  const verifier = base64UrlFromBytes(randomBytes);
  const data = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest('SHA-256', data);
  const challenge = base64UrlFromBytes(new Uint8Array(digest));
  return { verifier, challenge };
}

interface AndroidStoredAuth {
  clientId?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  user?: CloudUserProfile | null;
}

class ElectronGoogleAuthProvider implements GoogleAuthProvider {
  private readonly bridge: ElectronAuthBridge;

  constructor(bridge: ElectronAuthBridge) {
    this.bridge = bridge;
  }

  isSupported(): boolean {
    return true;
  }

  async getStatus(): Promise<GoogleAuthStatus> {
    const raw = await this.bridge.getStatus();
    return { ...raw, supported: true };
  }

  async setConfig(clientId: string, clientSecret?: string): Promise<GoogleAuthStatus> {
    const res = await this.bridge.setConfig({ clientId, clientSecret });
    return { ...res.status, supported: true };
  }

  async signIn(): Promise<GoogleSignInResult> {
    const res = await this.bridge.signIn();
    return {
      ...res,
      status: res.status ? { ...res.status, supported: true } : undefined,
    };
  }

  async signOut(): Promise<GoogleAuthStatus> {
    const res = await this.bridge.signOut();
    return { ...res.status, supported: true };
  }

  async getAccessToken(forceRefresh = false): Promise<GoogleAccessTokenResult> {
    return this.bridge.getAccessToken(forceRefresh);
  }
}

export class AndroidGoogleAuthProvider implements GoogleAuthProvider {
  private activeRefreshPromise: Promise<GoogleAccessTokenResult> | null = null;
  private activeSignInPromise: Promise<GoogleSignInResult> | null = null;

  isSupported(): boolean {
    return true;
  }

  private async readStore(): Promise<AndroidStoredAuth> {
    try {
      if (isCapacitorNative()) {
        const { Preferences } = await import('@capacitor/preferences');
        const { value } = await Preferences.get({ key: ANDROID_AUTH_STORAGE_KEY });
        if (value) return JSON.parse(value) as AndroidStoredAuth;
      }
    } catch {}
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(ANDROID_AUTH_STORAGE_KEY);
        if (raw) return JSON.parse(raw) as AndroidStoredAuth;
      }
    } catch {}
    return {};
  }

  private async writeStore(data: AndroidStoredAuth): Promise<void> {
    const json = JSON.stringify(data);
    try {
      if (isCapacitorNative()) {
        const { Preferences } = await import('@capacitor/preferences');
        await Preferences.set({ key: ANDROID_AUTH_STORAGE_KEY, value: json });
      }
    } catch {}
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(ANDROID_AUTH_STORAGE_KEY, json);
      }
    } catch {}
  }

  private getEffectiveClientId(store: AndroidStoredAuth): {
    clientId: string;
    hasBundledConfig: boolean;
  } {
    const bundled = getBundledAndroidClientId();
    const clientId = (store.clientId || bundled || '').trim();
    return { clientId, hasBundledConfig: Boolean(bundled) };
  }

  async getStatus(): Promise<GoogleAuthStatus> {
    const store = await this.readStore();
    const { clientId, hasBundledConfig } = this.getEffectiveClientId(store);
    const signedIn = Boolean(
      store.refreshToken || (store.accessToken && (store.expiresAt || 0) > Date.now())
    );
    return {
      supported: true,
      signedIn,
      user: signedIn ? store.user || null : null,
      hasClientId: Boolean(clientId),
      clientId,
      hasClientSecret: false,
      hasBundledConfig,
      isAndroidNative: true,
      encryptionAvailable: true,
    };
  }

  async setConfig(clientId: string): Promise<GoogleAuthStatus> {
    const store = await this.readStore();
    await this.writeStore({ ...store, clientId: clientId.trim() });
    return this.getStatus();
  }

  private async fetchUserProfile(accessToken: string): Promise<CloudUserProfile | null> {
    try {
      const res = await fetch(GOOGLE_USERINFO_ENDPOINT, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) return null;
      const data = await res.json();
      return {
        email: String(data.email || ''),
        name: data.name ? String(data.name) : undefined,
        picture: data.picture ? String(data.picture) : undefined,
      };
    } catch {
      return null;
    }
  }

  async signIn(): Promise<GoogleSignInResult> {
    if (this.activeSignInPromise) return this.activeSignInPromise;

    const run = (async (): Promise<GoogleSignInResult> => {
      const store = await this.readStore();
      const { clientId } = this.getEffectiveClientId(store);
      if (!clientId) {
        return {
          ok: false,
          error: 'Configura primero el Client ID de Android de Google Cloud Console.',
          status: await this.getStatus(),
        };
      }

      const redirectUri = buildAndroidRedirectUri(clientId);
      const { verifier, challenge } = await createWebPkcePair();
      const stateBytes = new Uint8Array(16);
      crypto.getRandomValues(stateBytes);
      const expectedState = base64UrlFromBytes(stateBytes);

      const authUrl = new URL(GOOGLE_AUTH_ENDPOINT);
      authUrl.searchParams.set('client_id', clientId);
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('scope', ANDROID_OAUTH_SCOPES);
      authUrl.searchParams.set('code_challenge', challenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
      authUrl.searchParams.set('state', expectedState);
      authUrl.searchParams.set('access_type', 'offline');
      authUrl.searchParams.set('prompt', 'consent');

      const { Browser } = await import('@capacitor/browser');

      const callbackUrl = await new Promise<string>((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          unsub();
          reject(new Error('Tiempo de espera agotado al iniciar sesion con Google.'));
        }, 180_000);

        const unsub = subscribeCapacitorOAuthCallback((url) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          unsub();
          resolve(url);
        });

        Browser.open({ url: authUrl.toString() }).catch((err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          unsub();
          reject(err);
        });
      });

      try {
        await Browser.close();
      } catch {}

      const parsed = new URL(callbackUrl);
      const errParam = parsed.searchParams.get('error');
      if (errParam) {
        return {
          ok: false,
          error: `Autorizacion cancelada o rechazada (${errParam}).`,
          status: await this.getStatus(),
        };
      }

      const code = parsed.searchParams.get('code');
      const state = parsed.searchParams.get('state');
      if (!code || state !== expectedState) {
        return {
          ok: false,
          error: 'Respuesta OAuth invalida al retornar del navegador.',
          status: await this.getStatus(),
        };
      }

      const body = new URLSearchParams({
        code,
        client_id: clientId,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
        code_verifier: verifier,
      });

      const tokenRes = await fetch(GOOGLE_TOKEN_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      const json = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok || !json.access_token) {
        return {
          ok: false,
          error: json.error_description || json.error || `Error OAuth (${tokenRes.status})`,
          status: await this.getStatus(),
        };
      }

      const user = await this.fetchUserProfile(json.access_token);
      const expiresIn = Math.max(60, Number(json.expires_in) || 3600);
      await this.writeStore({
        clientId: store.clientId || '',
        accessToken: json.access_token,
        refreshToken: json.refresh_token || store.refreshToken || '',
        expiresAt: Date.now() + (expiresIn - 60) * 1000,
        user,
      });

      return {
        ok: true,
        user,
        status: await this.getStatus(),
      };
    })().finally(() => {
      this.activeSignInPromise = null;
    });

    this.activeSignInPromise = run;
    return run;
  }

  async signOut(): Promise<GoogleAuthStatus> {
    const store = await this.readStore();
    const tokenToRevoke = store.refreshToken || store.accessToken;
    if (tokenToRevoke) {
      try {
        await fetch(GOOGLE_REVOKE_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: tokenToRevoke }).toString(),
        });
      } catch {}
    }
    await this.writeStore({
      clientId: store.clientId || '',
      accessToken: '',
      refreshToken: '',
      expiresAt: 0,
      user: null,
    });
    return this.getStatus();
  }

  async getAccessToken(forceRefresh = false): Promise<GoogleAccessTokenResult> {
    const store = await this.readStore();
    if (!forceRefresh && store.accessToken && (store.expiresAt || 0) > Date.now() + 30_000) {
      return { ok: true, accessToken: store.accessToken, user: store.user || null };
    }

    if (this.activeRefreshPromise) return this.activeRefreshPromise;

    const { clientId } = this.getEffectiveClientId(store);
    if (!store.refreshToken || !clientId) {
      return { ok: false, needsReauth: true, error: 'Sesion no disponible; vuelve a conectar.' };
    }

    const refreshRun = (async (): Promise<GoogleAccessTokenResult> => {
      const body = new URLSearchParams({
        client_id: clientId,
        refresh_token: store.refreshToken || '',
        grant_type: 'refresh_token',
      });
      const res = await fetch(GOOGLE_TOKEN_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.access_token) {
        if (json.error === 'invalid_grant') {
          await this.writeStore({
            clientId: store.clientId || '',
            accessToken: '',
            refreshToken: '',
            expiresAt: 0,
            user: null,
          });
        }
        return {
          ok: false,
          needsReauth: json.error === 'invalid_grant',
          error: json.error_description || json.error || `Error OAuth (${res.status})`,
        };
      }
      const expiresIn = Math.max(60, Number(json.expires_in) || 3600);
      await this.writeStore({
        ...store,
        accessToken: json.access_token,
        refreshToken: json.refresh_token || store.refreshToken,
        expiresAt: Date.now() + (expiresIn - 60) * 1000,
      });
      return { ok: true, accessToken: json.access_token, user: store.user || null };
    })().finally(() => {
      this.activeRefreshPromise = null;
    });

    this.activeRefreshPromise = refreshRun;
    return refreshRun;
  }
}

class UnsupportedGoogleAuthProvider implements GoogleAuthProvider {
  isSupported(): boolean {
    return false;
  }

  async getStatus(): Promise<GoogleAuthStatus> {
    return {
      supported: false,
      signedIn: false,
      user: null,
      hasClientId: false,
      clientId: '',
      hasClientSecret: false,
      hasBundledConfig: false,
      encryptionAvailable: false,
    };
  }

  async setConfig(): Promise<GoogleAuthStatus> {
    return this.getStatus();
  }

  async signIn(): Promise<GoogleSignInResult> {
    return {
      ok: false,
      error: 'El inicio de sesion con Google requiere la aplicacion de escritorio Electron o Android.',
    };
  }

  async signOut(): Promise<GoogleAuthStatus> {
    return this.getStatus();
  }

  async getAccessToken(): Promise<GoogleAccessTokenResult> {
    return { ok: false, error: 'Autenticacion no soportada en navegador web estatico.' };
  }
}

let cachedAuthProvider: GoogleAuthProvider | null = null;

export function resetCachedAuthProviderForTests(): void {
  cachedAuthProvider = null;
}

export function getGoogleAuthProvider(): GoogleAuthProvider {
  if (!cachedAuthProvider) {
    const bridge = getElectronAuthBridge();
    if (bridge) {
      cachedAuthProvider = new ElectronGoogleAuthProvider(bridge);
    } else if (isCapacitorNative()) {
      cachedAuthProvider = new AndroidGoogleAuthProvider();
    } else {
      cachedAuthProvider = new UnsupportedGoogleAuthProvider();
    }
  }
  return cachedAuthProvider;
}
