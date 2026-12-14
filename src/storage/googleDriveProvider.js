import { APP_CONFIG } from '../config.js';
import { kvDel, kvGet, kvSet } from '../core/db.js';
import { openOAuthPopup } from './oauthPopup.js';

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_USERINFO_ENDPOINT = 'https://www.googleapis.com/oauth2/v3/userinfo';
const GIS_SCRIPT_URL = 'https://accounts.google.com/gsi/client';
const DRIVE_FILES_API = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files';
const FILE_NAME = 'glasslinks-data.json';
const SESSION_KV_KEY = 'gdrive_session';
const PROFILE_KV_KEY = 'gdrive_profile_cache';
const SCOPES =
  'https://www.googleapis.com/auth/drive.appdata https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile';
const REFRESH_MARGIN_MS = 120 * 1000;

let accessToken = null;
let tokenExpiresAt = 0;
let cachedEmail = null;
let cachedName = null;
let cachedPicture = null;
let lastClientId = APP_CONFIG.googleClientId || null;
let gisLoadPromise = null;
let tokenRefreshPromise = null;

function getRedirectUri() {
  return window.location.origin + window.location.pathname;
}

async function saveGoogleSession() {
  try {
    if (cachedEmail || cachedName || cachedPicture) {
      await kvSet(PROFILE_KV_KEY, {
        email: cachedEmail || null,
        name: cachedName || null,
        picture: cachedPicture || null
      });
    }
    if (!accessToken) return;
    await kvSet(SESSION_KV_KEY, {
      accessToken,
      tokenExpiresAt,
      email: cachedEmail || null,
      name: cachedName || null,
      picture: cachedPicture || null
    });
  } catch {
    // Ignore IndexedDB quota/private mode errors
  }
}

export async function restoreGoogleSession(clientId = APP_CONFIG.googleClientId) {
  if (clientId) lastClientId = clientId;
  try {
    const profile = await kvGet(PROFILE_KV_KEY, null);
    if (profile) {
      if (profile.email) cachedEmail = profile.email;
      if (profile.name) cachedName = profile.name;
      if (profile.picture) cachedPicture = profile.picture;
    }
    const saved = await kvGet(SESSION_KV_KEY, null);
    if (!saved) return getGoogleSession();
    if (saved.email) cachedEmail = saved.email;
    if (saved.name) cachedName = saved.name;
    if (saved.picture) cachedPicture = saved.picture;
    if (saved.accessToken && Number(saved.tokenExpiresAt) > Date.now()) {
      accessToken = saved.accessToken;
      tokenExpiresAt = Number(saved.tokenExpiresAt);
      if (!cachedPicture && navigator.onLine) {
        try {
          const info = await fetchGoogleUserInfo(accessToken);
          if (info.email) cachedEmail = info.email;
          if (info.name) cachedName = info.name;
          if (info.picture) cachedPicture = info.picture;
          await saveGoogleSession();
        } catch {
          // Ignore profile refresh failure
        }
      }
    } else {
      accessToken = null;
      tokenExpiresAt = 0;
    }
  } catch {
    // Ignore restore failure cleanly
  }
  return getGoogleSession();
}

export function getGoogleSession() {
  const valid = Boolean(accessToken && Date.now() < tokenExpiresAt);
  return {
    connected: valid,
    email: valid ? cachedEmail : null,
    knownEmail: cachedEmail || null,
    name: cachedName || null,
    picture: cachedPicture || null,
    expiresAt: tokenExpiresAt || 0
  };
}

export function isGoogleTokenExpiringSoon(withinMs = 10 * 60 * 1000) {
  return !accessToken || Date.now() >= tokenExpiresAt - withinMs;
}

export async function disconnectGoogle() {
  const prevToken = accessToken;
  accessToken = null;
  tokenExpiresAt = 0;
  cachedEmail = null;
  cachedName = null;
  cachedPicture = null;
  try {
    if (prevToken && window.google?.accounts?.oauth2?.revoke) {
      window.google.accounts.oauth2.revoke(prevToken, () => {});
    }
  } catch {
    // Best-effort revoke
  }
  try {
    await kvDel(SESSION_KV_KEY);
    await kvDel(PROFILE_KV_KEY);
  } catch {
    // Ignore cleanup error
  }
}

function loadGisScript() {
  if (window.google?.accounts?.oauth2?.initTokenClient) {
    return Promise.resolve(true);
  }
  if (!navigator.onLine) {
    return Promise.resolve(false);
  }
  if (gisLoadPromise) return gisLoadPromise;

  gisLoadPromise = new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = GIS_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    const timer = setTimeout(() => {
      gisLoadPromise = null;
      resolve(false);
    }, 5000);
    script.onload = () => {
      clearTimeout(timer);
      resolve(Boolean(window.google?.accounts?.oauth2?.initTokenClient));
    };
    script.onerror = () => {
      clearTimeout(timer);
      gisLoadPromise = null;
      resolve(false);
    };
    document.head.appendChild(script);
  });

  return gisLoadPromise;
}

function requestTokenViaGis(clientId, { prompt = 'none', hint = '' } = {}) {
  return new Promise((resolve, reject) => {
    if (!window.google?.accounts?.oauth2?.initTokenClient) {
      reject(new Error('GIS_UNAVAILABLE'));
      return;
    }

    let settled = false;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      fn(val);
    };

    const timeoutId = setTimeout(() => finish(reject, new Error('GIS_TIMEOUT')), 20000);

    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPES,
      hint: hint || undefined,
      callback: (resp) => {
        if (resp?.error) {
          finish(reject, new Error(resp.error_description || resp.error));
          return;
        }
        if (!resp?.access_token) {
          finish(reject, new Error('No access token returned'));
          return;
        }
        finish(resolve, resp);
      },
      error_callback: (err) => {
        finish(reject, new Error(err?.message || err?.type || 'GIS popup failed'));
      }
    });

    const override = { prompt };
    if (hint) override.login_hint = hint;
    client.requestAccessToken(override);
  });
}

async function requestTokenViaOAuthPopup(clientId, { prompt = 'select_account', hint = '' } = {}) {
  const state = 'gdrive_' + Math.random().toString(36).slice(2);
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getRedirectUri(),
    response_type: 'token',
    scope: SCOPES,
    include_granted_scopes: 'true',
    state
  });
  if (prompt) params.set('prompt', prompt);
  if (hint) params.set('login_hint', hint);

  const authUrl = `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`;
  return await openOAuthPopup(authUrl, state);
}

async function fetchGoogleUserInfo(token) {
  const userRes = await fetch(GOOGLE_USERINFO_ENDPOINT, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!userRes.ok) throw new Error('Failed to fetch Google user profile');
  return await userRes.json();
}

async function applyTokenResult(result, hint = '') {
  accessToken = result.access_token;
  const expiresIn = Math.max(120, Number(result.expires_in || 3600));
  tokenExpiresAt = Date.now() + expiresIn * 1000 - REFRESH_MARGIN_MS;

  try {
    const info = await fetchGoogleUserInfo(accessToken);
    if (info.email) cachedEmail = info.email;
    if (info.name) cachedName = info.name;
    if (info.picture) cachedPicture = info.picture;
  } catch (err) {
    if (!cachedEmail && hint) cachedEmail = hint;
    else if (!cachedEmail) throw err;
  }

  await saveGoogleSession();
  return cachedEmail;
}

/**
 * Ensures a valid Google access token, using persisted IndexedDB state,
 * silent GIS refresh (`prompt: 'none'` + `login_hint`), and interactive fallback only when allowed.
 */
export async function ensureGoogleToken(
  clientId = APP_CONFIG.googleClientId,
  { interactive = false, forceSelectAccount = false, hintEmail = '' } = {}
) {
  if (clientId) lastClientId = clientId;
  const effectiveClientId = clientId || lastClientId || APP_CONFIG.googleClientId || '';

  if (accessToken && Date.now() < tokenExpiresAt) {
    return { token: accessToken, email: cachedEmail, refreshed: false };
  }

  if (!effectiveClientId) throw new Error('Google OAuth Client ID required');

  if (tokenRefreshPromise) {
    return await tokenRefreshPromise;
  }

  const hint = (hintEmail || cachedEmail || '').trim();

  tokenRefreshPromise = (async () => {
    const gisReady = await loadGisScript();

    // 1. Silent refresh attempt (no chooser UI) when we already have an identity hint
    if (!forceSelectAccount && hint && navigator.onLine) {
      if (gisReady) {
        try {
          const silentRes = await requestTokenViaGis(effectiveClientId, { prompt: 'none', hint });
          const email = await applyTokenResult(silentRes, hint);
          return { token: accessToken, email, refreshed: true };
        } catch {
          // Silent GIS failed; fall through only if interactive gesture is available
        }
      }
    }

    if (!interactive) {
      return { token: null, email: cachedEmail, refreshed: false };
    }

    // 2. Interactive flow (inside user action), skipping account picker when a known email exists
    const promptMode = forceSelectAccount ? 'select_account' : hint ? '' : 'select_account';
    let tokenRes;
    if (gisReady) {
      try {
        tokenRes = await requestTokenViaGis(effectiveClientId, { prompt: promptMode, hint });
      } catch {
        tokenRes = await requestTokenViaOAuthPopup(effectiveClientId, {
          prompt: forceSelectAccount ? 'select_account' : promptMode,
          hint
        });
      }
    } else {
      tokenRes = await requestTokenViaOAuthPopup(effectiveClientId, {
        prompt: forceSelectAccount ? 'select_account' : promptMode,
        hint
      });
    }

    const email = await applyTokenResult(tokenRes, hint);
    return { token: accessToken, email, refreshed: true };
  })();

  try {
    return await tokenRefreshPromise;
  } finally {
    tokenRefreshPromise = null;
  }
}

export async function connectGoogle(clientId, options = {}) {
  const { interactive = true, forceSelectAccount = !cachedEmail && !options.hintEmail, hintEmail = '' } = options;
  const res = await ensureGoogleToken(clientId, {
    interactive,
    forceSelectAccount,
    hintEmail
  });
  if (!res.token) throw new Error('Google Drive not connected');
  return res.email;
}

async function driveFetch(url, options = {}) {
  const ensureRes = await ensureGoogleToken(lastClientId, { interactive: true });
  if (!ensureRes.token) throw new Error('Google Drive not connected');

  const exec = (token) =>
    fetch(url, {
      ...options,
      headers: {
        ...(options.headers || {}),
        Authorization: `Bearer ${token}`
      }
    });

  let res = await exec(ensureRes.token);
  if (res.status === 401 && lastClientId) {
    accessToken = null;
    tokenExpiresAt = 0;
    const retried = await ensureGoogleToken(lastClientId, { interactive: true });
    if (retried.token) {
      res = await exec(retried.token);
    }
  }
  return res;
}

async function findAppDataFileId() {
  const query = encodeURIComponent(`name='${FILE_NAME}' and trashed=false`);
  const res = await driveFetch(
    `${DRIVE_FILES_API}?spaces=appDataFolder&q=${query}&fields=files(id,name,modifiedTime)`
  );
  if (!res.ok) throw new Error(`Google Drive list failed (${res.status})`);
  const data = await res.json();
  return data.files?.[0]?.id || null;
}

export async function readFromGoogleDrive() {
  const fileId = await findAppDataFileId();
  if (!fileId) return null;
  const res = await driveFetch(`${DRIVE_FILES_API}/${fileId}?alt=media`);
  if (!res.ok) throw new Error(`Google Drive read failed (${res.status})`);
  return await res.json();
}

export async function writeToGoogleDrive(payload) {
  const existingId = await findAppDataFileId();
  const metadata = existingId
    ? { name: FILE_NAME }
    : { name: FILE_NAME, parents: ['appDataFolder'] };

  const boundary = 'glasslinks_boundary_' + Date.now();
  const body =
    `--${boundary}\r\n` +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    `${JSON.stringify(payload, null, 2)}\r\n` +
    `--${boundary}--`;

  const url = existingId
    ? `${DRIVE_UPLOAD_API}/${existingId}?uploadType=multipart`
    : `${DRIVE_UPLOAD_API}?uploadType=multipart`;
  const method = existingId ? 'PATCH' : 'POST';

  const res = await driveFetch(url, {
    method,
    headers: {
      'Content-Type': `multipart/related; boundary=${boundary}`
    },
    body
  });
  if (!res.ok) throw new Error(`Google Drive write failed (${res.status})`);
}
