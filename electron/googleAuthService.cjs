const { safeStorage, shell } = require('electron');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_ENDPOINT = 'https://www.googleapis.com/oauth2/v2/userinfo';
const GOOGLE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';

const OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/drive.appdata',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
].join(' ');
const OAUTH_FETCH_TIMEOUT_MS = 15_000;

function withTimeoutSignal() {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS)
    : undefined;
}

function base64UrlEncode(buf) {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function createPkcePair() {
  const verifier = base64UrlEncode(crypto.randomBytes(64));
  const challenge = base64UrlEncode(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildResultHtml(ok, message) {
  const title = escapeHtml(ok ? 'Cuenta conectada — Tintel' : 'Error de autenticacion — Tintel');
  const safeMessage = escapeHtml(message);
  const accent = ok ? '#0284c7' : '#dc2626';
  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';" />
  <title>${title}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #09090b; color: #f4f4f5;
      display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
    .card { max-width: 420px; padding: 28px; border-radius: 16px; background: #18181b;
      border: 1px solid rgba(255,255,255,0.1); text-align: center; box-shadow: 0 20px 50px rgba(0,0,0,0.5); }
    h1 { font-size: 18px; margin: 0 0 10px; color: ${accent}; }
    p { font-size: 14px; line-height: 1.5; color: #a1a1aa; margin: 0; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${title}</h1>
    <p>${safeMessage}</p>
  </div>
</body>
</html>`;
}

function createGoogleAuthService(authDir) {
  const storePath = path.resolve(authDir, 'google_auth.bin');
  let activeSignInPromise = null;
  let activeRefreshPromise = null;

  const ensureDir = () => {
    if (!fs.existsSync(authDir)) {
      fs.mkdirSync(authDir, { recursive: true });
    }
  };

  const readStore = () => {
    try {
      if (!fs.existsSync(storePath)) return {};
      const raw = fs.readFileSync(storePath);
      if (!raw || raw.length === 0) return {};
      const prefix = raw.subarray(0, 4).toString('utf8');
      if (prefix === 'ENC:') {
        if (!safeStorage.isEncryptionAvailable()) {
          return {};
        }
        const decrypted = safeStorage.decryptString(raw.subarray(4));
        return JSON.parse(decrypted);
      }
      if (prefix === 'PLN:') {
        return JSON.parse(raw.subarray(4).toString('utf8'));
      }
      return {};
    } catch (err) {
      console.error('[Tintel Auth] Error leyendo credenciales cifradas:', err);
      return {};
    }
  };

  const writeStore = (data) => {
    ensureDir();
    const json = JSON.stringify(data);
    let payload;
    if (safeStorage.isEncryptionAvailable()) {
      const encrypted = safeStorage.encryptString(json);
      payload = Buffer.concat([Buffer.from('ENC:', 'utf8'), encrypted]);
    } else {
      payload = Buffer.concat([Buffer.from('PLN:', 'utf8'), Buffer.from(json, 'utf8')]);
    }
    const tmpPath = `${storePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, payload);
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        fs.renameSync(tmpPath, storePath);
        return;
      } catch (err) {
        lastErr = err;
        if (err && (err.code === 'EPERM' || err.code === 'EBUSY') && attempt < 2) {
          try {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 35 * (attempt + 1));
          } catch {}
          continue;
        }
        break;
      }
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {}
    throw lastErr;
  };

  const readBundledOAuthConfig = () => {
    try {
      const configPath = path.resolve(__dirname, '..', 'tintel-oauth.local.json');
      if (!fs.existsSync(configPath)) {
        return { clientId: '', clientSecret: '' };
      }
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      const rawId = typeof parsed?.clientId === 'string' ? parsed.clientId.trim() : '';
      const rawSecret = typeof parsed?.clientSecret === 'string' ? parsed.clientSecret.trim() : '';
      if (!rawId || rawId.includes('TU_CLIENT_ID')) {
        return { clientId: '', clientSecret: '' };
      }
      return {
        clientId: rawId,
        clientSecret: rawSecret.includes('TU_CLIENT_SECRET') ? '' : rawSecret,
      };
    } catch {
      return { clientId: '', clientSecret: '' };
    }
  };

  const getEffectiveClientConfig = () => {
    const store = readStore();
    const bundled = readBundledOAuthConfig();
    const envId = (process.env.TINTEL_GOOGLE_CLIENT_ID || '').trim();
    const envSecret = (process.env.TINTEL_GOOGLE_CLIENT_SECRET || '').trim();
    const clientId = (store.clientId || envId || bundled.clientId || '').trim();
    const clientSecret = (store.clientSecret || envSecret || bundled.clientSecret || '').trim();
    return {
      clientId,
      clientSecret,
      store,
      hasBundledConfig: Boolean(bundled.clientId || envId),
    };
  };

  const getStatus = () => {
    const { clientId, clientSecret, store, hasBundledConfig } = getEffectiveClientConfig();
    const signedIn = Boolean(store.refreshToken || (store.accessToken && store.expiresAt > Date.now()));
    return {
      signedIn,
      user: signedIn ? store.user || null : null,
      hasClientId: Boolean(clientId),
      clientId,
      hasClientSecret: Boolean(clientSecret),
      hasBundledConfig,
      encryptionAvailable: safeStorage.isEncryptionAvailable(),
    };
  };

  const setConfig = ({ clientId, clientSecret }) => {
    const store = readStore();
    const next = {
      ...store,
      clientId: typeof clientId === 'string' ? clientId.trim() : store.clientId || '',
      clientSecret:
        typeof clientSecret === 'string' ? clientSecret.trim() : store.clientSecret || '',
    };
    writeStore(next);
    return { ok: true, status: getStatus() };
  };

  const fetchUserProfile = async (accessToken) => {
    const res = await fetch(GOOGLE_USERINFO_ENDPOINT, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: withTimeoutSignal(),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return {
      email: String(data.email || ''),
      name: data.name ? String(data.name) : undefined,
      picture: data.picture ? String(data.picture) : undefined,
    };
  };

  const exchangeCodeForTokens = async ({ code, codeVerifier, redirectUri, clientId, clientSecret }) => {
    const body = new URLSearchParams({
      code,
      client_id: clientId,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: codeVerifier,
    });
    if (clientSecret) {
      body.set('client_secret', clientSecret);
    }

    const res = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: withTimeoutSignal(),
    });

    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.access_token) {
      throw new Error(json.error_description || json.error || `Error OAuth (${res.status})`);
    }
    return json;
  };

  const refreshAccessToken = async () => {
    const { clientId, clientSecret, store } = getEffectiveClientConfig();
    if (!store.refreshToken || !clientId) {
      return { ok: false, needsReauth: true, error: 'Sesion no disponible; vuelve a conectar.' };
    }

    const body = new URLSearchParams({
      client_id: clientId,
      refresh_token: store.refreshToken,
      grant_type: 'refresh_token',
    });
    if (clientSecret) {
      body.set('client_secret', clientSecret);
    }

    const res = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: withTimeoutSignal(),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.access_token) {
      const isRevoked = json.error === 'invalid_grant';
      if (isRevoked) {
        writeStore({
          clientId: store.clientId || '',
          clientSecret: store.clientSecret || '',
        });
      }
      return {
        ok: false,
        needsReauth: isRevoked,
        error: json.error_description || json.error || `Error renovando token (${res.status})`,
      };
    }

    const expiresAt = Date.now() + Math.max(60, Number(json.expires_in || 3600)) * 1000;
    const updated = {
      ...store,
      accessToken: json.access_token,
      refreshToken: json.refresh_token || store.refreshToken,
      expiresAt,
    };
    writeStore(updated);
    return { ok: true, accessToken: updated.accessToken, user: updated.user || null };
  };

  const getAccessToken = async (forceRefresh = false) => {
    const store = readStore();
    if (
      !forceRefresh &&
      store.accessToken &&
      store.expiresAt &&
      store.expiresAt - Date.now() > 60_000
    ) {
      return { ok: true, accessToken: store.accessToken, user: store.user || null };
    }
    if (!activeRefreshPromise) {
      activeRefreshPromise = refreshAccessToken().finally(() => {
        activeRefreshPromise = null;
      });
    }
    return activeRefreshPromise;
  };

  const signIn = async () => {
    if (activeSignInPromise) return activeSignInPromise;

    const { clientId, clientSecret, store } = getEffectiveClientConfig();
    if (!clientId) {
      return {
        ok: false,
        error: 'Configura tu Google OAuth Client ID (tipo Desktop) antes de iniciar sesion.',
      };
    }

    activeSignInPromise = (async () => {
      const { verifier, challenge } = createPkcePair();
      const state = crypto.randomBytes(24).toString('hex');

      const { code, redirectUri } = await new Promise((resolve, reject) => {
        let settled = false;
        let timeoutId = null;

        const server = http.createServer((req, res) => {
          try {
            const url = new URL(req.url || '/', 'http://127.0.0.1');
            if (url.pathname !== '/oauth2callback') {
              res.writeHead(404);
              res.end('Not found');
              return;
            }

            const errParam = url.searchParams.get('error');
            const returnedState = url.searchParams.get('state');
            const authCode = url.searchParams.get('code');

            if (errParam) {
              res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
              res.end(buildResultHtml(false, `Google devolvio el error: ${errParam}. Puedes cerrar esta pestana.`));
              finish(new Error(`Autenticacion cancelada o rechazada: ${errParam}`));
              return;
            }

            if (!authCode || returnedState !== state) {
              res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
              res.end(buildResultHtml(false, 'Parametro de seguridad (state) invalido. Intenta nuevamente desde Tintel.'));
              finish(new Error('Estado OAuth invalido'));
              return;
            }

            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(buildResultHtml(true, 'Tu cuenta de Google se conecto correctamente. Ya puedes cerrar esta pestana y volver a Tintel.'));
            finish(null, authCode);
          } catch (err) {
            finish(err);
          }
        });

        const finish = (err, authCode) => {
          if (settled) return;
          settled = true;
          if (timeoutId) clearTimeout(timeoutId);
          try {
            server.close();
          } catch {}
          if (err) reject(err);
          else resolve({ code: authCode, redirectUri: currentRedirectUri });
        };

        let currentRedirectUri = '';

        server.on('error', (err) => finish(err));
        server.listen(0, '127.0.0.1', () => {
          const addr = server.address();
          currentRedirectUri = `http://127.0.0.1:${addr.port}/oauth2callback`;

          const authUrl = new URL(GOOGLE_AUTH_ENDPOINT);
          authUrl.searchParams.set('client_id', clientId);
          authUrl.searchParams.set('redirect_uri', currentRedirectUri);
          authUrl.searchParams.set('response_type', 'code');
          authUrl.searchParams.set('scope', OAUTH_SCOPES);
          authUrl.searchParams.set('code_challenge', challenge);
          authUrl.searchParams.set('code_challenge_method', 'S256');
          authUrl.searchParams.set('state', state);
          authUrl.searchParams.set('access_type', 'offline');
          authUrl.searchParams.set('prompt', 'consent');

          timeoutId = setTimeout(() => {
            finish(new Error('Tiempo de espera agotado al autenticar con Google (3 minutos).'));
          }, 180_000);

          shell.openExternal(authUrl.toString()).catch((err) => finish(err));
        });
      });

      const tokens = await exchangeCodeForTokens({
        code,
        codeVerifier: verifier,
        redirectUri,
        clientId,
        clientSecret,
      });

      const user = await fetchUserProfile(tokens.access_token);
      const expiresAt = Date.now() + Math.max(60, Number(tokens.expires_in || 3600)) * 1000;
      const latestStore = readStore();

      writeStore({
        ...latestStore,
        clientId,
        clientSecret,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token || latestStore.refreshToken || '',
        expiresAt,
        user,
      });

      return { ok: true, user, status: getStatus() };
    })();

    try {
      return await activeSignInPromise;
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      activeSignInPromise = null;
    }
  };

  const signOut = async () => {
    const store = readStore();
    if (store.refreshToken || store.accessToken) {
      const tokenToRevoke = store.refreshToken || store.accessToken;
      try {
        const revokeBody = new URLSearchParams({ token: tokenToRevoke });
        await fetch(GOOGLE_REVOKE_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: revokeBody.toString(),
          signal: withTimeoutSignal(),
        });
      } catch {}
    }

    writeStore({
      clientId: store.clientId || '',
      clientSecret: store.clientSecret || '',
    });

    return { ok: true, status: getStatus() };
  };

  return {
    getStatus,
    setConfig,
    signIn,
    signOut,
    getAccessToken,
  };
}

module.exports = {
  createGoogleAuthService,
};
