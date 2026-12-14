import { APP_CONFIG } from '../config.js';
import { randomBytes, toBase64Url } from '../core/crypto.js';
import { kvDel, kvGet, kvSet } from '../core/db.js';
import { openOAuthPopup } from './oauthPopup.js';

const MS_AUTH_ENDPOINT = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize';
const MS_TOKEN_ENDPOINT = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token';
const GRAPH_ME = 'https://graph.microsoft.com/v1.0/me';
const GRAPH_ME_PHOTO = 'https://graph.microsoft.com/v1.0/me/photo/$value';
const GRAPH_APPROOT_FILE =
  'https://graph.microsoft.com/v1.0/me/drive/special/approot:/glasslinks-data.json:/content';
const SESSION_KV_KEY = 'onedrive_session';
const PROFILE_KV_KEY = 'onedrive_profile_cache';
const MS_SCOPES = 'User.Read Files.ReadWrite.AppFolder offline_access';
const REFRESH_MARGIN_MS = 120 * 1000;

let accessToken = null;
let refreshToken = null;
let tokenExpiresAt = 0;
let cachedEmail = null;
let cachedName = null;
let cachedPicture = null;
let lastClientId = APP_CONFIG.oneDriveClientId || null;
let tokenRefreshPromise = null;

function getRedirectUri() {
  return window.location.origin + window.location.pathname;
}

function blobToDataUrl(blob) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}

async function fetchOneDrivePhotoDataUrl(token) {
  try {
    const res = await fetch(GRAPH_ME_PHOTO, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!res.ok) return null;
    const blob = await res.blob();
    if (!blob || !blob.size) return null;
    return await blobToDataUrl(blob);
  } catch {
    return null;
  }
}

async function persistOneDriveSession() {
  try {
    if (cachedEmail || cachedName || cachedPicture) {
      await kvSet(PROFILE_KV_KEY, {
        email: cachedEmail || null,
        name: cachedName || null,
        picture: cachedPicture || null
      });
    }
    if (!accessToken && !refreshToken) return;
    await kvSet(SESSION_KV_KEY, {
      accessToken,
      refreshToken,
      tokenExpiresAt,
      email: cachedEmail || null,
      name: cachedName || null,
      picture: cachedPicture || null
    });
  } catch {
    // Ignore IndexedDB quota/private mode errors
  }
}

export async function restoreOneDriveSession(clientId = APP_CONFIG.oneDriveClientId) {
  if (clientId) lastClientId = clientId;
  try {
    const profile = await kvGet(PROFILE_KV_KEY, null);
    if (profile) {
      if (profile.email) cachedEmail = profile.email;
      if (profile.name) cachedName = profile.name;
      if (profile.picture) cachedPicture = profile.picture;
    }
    const saved = await kvGet(SESSION_KV_KEY, null);
    if (!saved) return getOneDriveSession();
    if (saved.email) cachedEmail = saved.email;
    if (saved.name) cachedName = saved.name;
    if (saved.picture) cachedPicture = saved.picture;
    if (saved.refreshToken) refreshToken = saved.refreshToken;
    if (saved.accessToken && Number(saved.tokenExpiresAt) > Date.now()) {
      accessToken = saved.accessToken;
      tokenExpiresAt = Number(saved.tokenExpiresAt);
      if (!cachedPicture && navigator.onLine) {
        const pic = await fetchOneDrivePhotoDataUrl(accessToken);
        if (pic) {
          cachedPicture = pic;
          await persistOneDriveSession();
        }
      }
    } else {
      accessToken = null;
      tokenExpiresAt = 0;
    }
  } catch {
    // Ignore restore failure cleanly
  }
  return getOneDriveSession();
}

export function getOneDriveSession() {
  const valid = Boolean(accessToken && Date.now() < tokenExpiresAt);
  return {
    connected: valid,
    hasRefreshToken: Boolean(refreshToken),
    email: valid ? cachedEmail : null,
    knownEmail: cachedEmail || null,
    name: cachedName || null,
    picture: cachedPicture || null,
    expiresAt: tokenExpiresAt || 0
  };
}

export function isOneDriveTokenExpiringSoon(withinMs = 10 * 60 * 1000) {
  return !accessToken || Date.now() >= tokenExpiresAt - withinMs;
}

export async function disconnectOneDrive() {
  accessToken = null;
  refreshToken = null;
  tokenExpiresAt = 0;
  cachedEmail = null;
  cachedName = null;
  cachedPicture = null;
  try {
    await kvDel(SESSION_KV_KEY);
    await kvDel(PROFILE_KV_KEY);
  } catch {
    // Ignore cleanup error
  }
}

async function generatePkcePair() {
  const verifier = toBase64Url(randomBytes(32));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = toBase64Url(new Uint8Array(digest));
  return { verifier, challenge };
}

async function parseTokenError(res) {
  let detail = '';
  try {
    const errJson = await res.json();
    detail = errJson.error_description || errJson.error || '';
  } catch {
    // Ignore JSON parse error
  }
  return detail;
}

async function fetchMicrosoftProfile(token) {
  const [meRes, photoUrl] = await Promise.all([
    fetch(GRAPH_ME, { headers: { Authorization: `Bearer ${token}` } }),
    fetchOneDrivePhotoDataUrl(token)
  ]);
  if (!meRes.ok) throw new Error(`Failed to fetch Microsoft profile (${meRes.status})`);
  const me = await meRes.json();
  return {
    email: me.mail || me.userPrincipalName || null,
    name: me.displayName || null,
    picture: photoUrl || null
  };
}

async function applyTokenJson(tokenJson, hint = '') {
  accessToken = tokenJson.access_token;
  if (tokenJson.refresh_token) {
    refreshToken = tokenJson.refresh_token;
  }
  const expiresIn = Math.max(120, Number(tokenJson.expires_in || 3600));
  tokenExpiresAt = Date.now() + expiresIn * 1000 - REFRESH_MARGIN_MS;

  try {
    const profile = await fetchMicrosoftProfile(accessToken);
    if (profile.email) cachedEmail = profile.email;
    if (profile.name) cachedName = profile.name;
    if (profile.picture) cachedPicture = profile.picture;
  } catch (err) {
    if (!cachedEmail && hint) cachedEmail = hint;
    else if (!cachedEmail) throw err;
  }

  await persistOneDriveSession();
  return cachedEmail;
}

async function refreshWithRefreshToken(clientId, hint = '') {
  if (!refreshToken) throw new Error('NO_REFRESH_TOKEN');
  const body = new URLSearchParams({
    client_id: clientId,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    scope: MS_SCOPES
  });

  const res = await fetch(MS_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });

  if (!res.ok) {
    const detail = await parseTokenError(res);
    if (res.status === 400 || res.status === 401) {
      refreshToken = null;
      accessToken = null;
      tokenExpiresAt = 0;
      await kvDel(SESSION_KV_KEY).catch(() => {});
    }
    throw new Error(`OneDrive refresh failed (${res.status})${detail ? `: ${detail}` : ''}`);
  }

  const json = await res.json();
  return await applyTokenJson(json, hint);
}

async function requestTokenInteractive(clientId, { forceSelectAccount = false, hint = '' } = {}) {
  const { verifier, challenge } = await generatePkcePair();
  const state = 'onedrive_' + Math.random().toString(36).slice(2);
  const redirectUri = getRedirectUri();

  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    response_mode: 'fragment',
    scope: MS_SCOPES,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state
  });
  if (forceSelectAccount) {
    params.set('prompt', 'select_account');
  } else if (hint) {
    params.set('login_hint', hint);
  } else {
    params.set('prompt', 'select_account');
  }

  // Use RFC 3986 %20 encoding (account.live.com/Consent/Update can reject '+' in scope)
  const authUrl = `${MS_AUTH_ENDPOINT}?${params.toString().replace(/\+/g, '%20')}`;
  const codeResult = await openOAuthPopup(authUrl, state);
  const code = codeResult.code;
  if (!code) throw new Error('Authorization code missing');

  const tokenBody = new URLSearchParams({
    client_id: clientId,
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
    scope: MS_SCOPES
  });

  const tokenRes = await fetch(MS_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: tokenBody.toString()
  });

  if (!tokenRes.ok) {
    const detail = await parseTokenError(tokenRes);
    throw new Error(`OneDrive token exchange failed (${tokenRes.status})${detail ? `: ${detail}` : ''}`);
  }

  const tokenJson = await tokenRes.json();
  return await applyTokenJson(tokenJson, hint);
}

/**
 * Ensures a valid Microsoft Graph access token for OneDrive AppFolder,
 * using persisted IndexedDB state, silent refresh_token exchange, and PKCE popup fallback when interactive.
 */
export async function ensureOneDriveToken(
  clientId = APP_CONFIG.oneDriveClientId,
  { interactive = false, forceSelectAccount = false, hintEmail = '' } = {}
) {
  if (clientId) lastClientId = clientId;
  const effectiveClientId = String(clientId || lastClientId || APP_CONFIG.oneDriveClientId || '').trim();

  if (!forceSelectAccount && accessToken && Date.now() < tokenExpiresAt) {
    return { token: accessToken, email: cachedEmail, refreshed: false };
  }

  if (!effectiveClientId) throw new Error('Microsoft Azure App Client ID required');

  if (tokenRefreshPromise) {
    return await tokenRefreshPromise;
  }

  const hint = (hintEmail || cachedEmail || '').trim();

  tokenRefreshPromise = (async () => {
    if (!forceSelectAccount && refreshToken && navigator.onLine) {
      try {
        const email = await refreshWithRefreshToken(effectiveClientId, hint);
        return { token: accessToken, email, refreshed: true };
      } catch {
        // Silent refresh_token failed; fall through to interactive popup if allowed
      }
    }

    if (!interactive) {
      return { token: null, email: cachedEmail, refreshed: false };
    }

    const email = await requestTokenInteractive(effectiveClientId, { forceSelectAccount, hint });
    return { token: accessToken, email, refreshed: true };
  })();

  try {
    return await tokenRefreshPromise;
  } finally {
    tokenRefreshPromise = null;
  }
}

export async function connectOneDrive(clientId = APP_CONFIG.oneDriveClientId, options = {}) {
  const { interactive = true, forceSelectAccount = !cachedEmail && !options.hintEmail, hintEmail = '' } = options;
  const res = await ensureOneDriveToken(clientId, {
    interactive,
    forceSelectAccount,
    hintEmail
  });
  if (!res.token) throw new Error('OneDrive not connected');
  return res.email;
}

async function graphFetch(url, options = {}) {
  const ensureRes = await ensureOneDriveToken(lastClientId, { interactive: true });
  if (!ensureRes.token) throw new Error('OneDrive not connected');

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
    const retried = await ensureOneDriveToken(lastClientId, { interactive: true });
    if (retried.token) {
      res = await exec(retried.token);
    }
  }
  return res;
}

export async function readFromOneDrive() {
  const res = await graphFetch(GRAPH_APPROOT_FILE);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`OneDrive read failed (${res.status})`);
  return await res.json();
}

export async function writeToOneDrive(payload) {
  const res = await graphFetch(GRAPH_APPROOT_FILE, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload, null, 2)
  });
  if (!res.ok) throw new Error(`OneDrive write failed (${res.status})`);
}
