import { kvDel, kvGet, kvSet } from '../core/db.js';

const SESSION_KV_KEY = 'kdrive_session';
export const DEFAULT_KDRIVE_FILE_PATH = 'BabelHub/babel-hub-data.json';

let cachedSession = null;

/**
 * Normalizes a kDrive ID, Infomaniak web URL, or full WebDAV host URL
 * into a clean HTTPS WebDAV origin/base URL.
 */
export function normalizeKDriveBaseUrl(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    throw new Error('Identifiant kDrive ou URL WebDAV requis');
  }

  if (/^\d+$/.test(trimmed)) {
    return `https://${trimmed}.connect.kdrive.infomaniak.com`;
  }

  const ksuiteMatch = trimmed.match(/\/(?:k?drive)\/(\d+)(?:\/|$|\?)/i);
  if (ksuiteMatch && !/connect\.(?:k?drive)\.infomaniak\.com/i.test(trimmed)) {
    return `https://${ksuiteMatch[1]}.connect.kdrive.infomaniak.com`;
  }

  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed;
  try {
    parsed = new URL(withProto);
  } catch {
    throw new Error('URL WebDAV Infomaniak invalide');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('URL WebDAV doit utiliser HTTPS');
  }
  if (/^\d+$/.test(parsed.hostname)) {
    return `https://${parsed.hostname}.connect.kdrive.infomaniak.com`;
  }
  if (/^(?:ksuite|manager|kdrive)\.infomaniak\.com$/i.test(parsed.hostname)) {
    throw new Error('URL web Infomaniak sans ID kDrive : saisissez votre ID numérique (ex. 123456) ou l’URL https://ID.connect.kdrive.infomaniak.com');
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

/**
 * Normalizes a relative remote file path inside kDrive (without leading slash).
 */
export function normalizeKDriveFilePath(rawPath) {
  const cleaned = String(rawPath || DEFAULT_KDRIVE_FILE_PATH)
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
  return cleaned || DEFAULT_KDRIVE_FILE_PATH;
}

function encodeWebDavUrl(baseUrl, relativePath) {
  const segments = normalizeKDriveFilePath(relativePath)
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg));
  return `${baseUrl}/${segments.join('/')}`;
}

function encodeBasicAuth(username, password) {
  const raw = `${username}:${password}`;
  const bytes = new TextEncoder().encode(raw);
  let bin = '';
  for (const b of bytes) {
    bin += String.fromCharCode(b);
  }
  return `Basic ${btoa(bin)}`;
}

async function saveKDriveSession(session) {
  cachedSession = session;
  try {
    await kvSet(SESSION_KV_KEY, session);
  } catch {
    // Ignore IndexedDB quota/private mode errors
  }
}

export async function restoreKDriveSession() {
  try {
    const saved = await kvGet(SESSION_KV_KEY, null);
    if (saved && saved.baseUrl && saved.authHeader && saved.username) {
      cachedSession = {
        baseUrl: saved.baseUrl,
        driveInput: saved.driveInput || saved.baseUrl,
        username: saved.username,
        authHeader: saved.authHeader,
        filePath: normalizeKDriveFilePath(saved.filePath),
        verifiedAt: saved.verifiedAt || Date.now()
      };
    } else {
      cachedSession = null;
    }
  } catch {
    cachedSession = null;
  }
  return getKDriveSession();
}

export function getKDriveSession() {
  const connected = Boolean(cachedSession?.baseUrl && cachedSession?.authHeader && cachedSession?.username);
  return {
    connected,
    email: connected ? cachedSession.username : null,
    driveInput: cachedSession?.driveInput || '',
    baseUrl: cachedSession?.baseUrl || '',
    filePath: cachedSession?.filePath || DEFAULT_KDRIVE_FILE_PATH
  };
}

export async function disconnectKDrive() {
  cachedSession = null;
  try {
    await kvDel(SESSION_KV_KEY);
  } catch {
    // Ignore cleanup errors
  }
}

async function kDriveRequest(url, options = {}, session = cachedSession) {
  if (!session?.authHeader) {
    throw new Error('Infomaniak kDrive non connecté');
  }
  try {
    return await fetch(url, {
      ...options,
      cache: 'no-store',
      headers: {
        ...(options.headers || {}),
        Authorization: session.authHeader
      }
    });
  } catch (err) {
    let host = url;
    try {
      host = new URL(url).host;
    } catch {
      // keep fallback label
    }
    throw new Error(`Impossible de joindre ${host} (${err?.message || 'Failed to fetch'})`);
  }
}

async function ensureParentFolders(baseUrl, filePath, session) {
  const parts = normalizeKDriveFilePath(filePath).split('/').filter(Boolean);
  if (parts.length <= 1) return;

  let current = '';
  for (let i = 0; i < parts.length - 1; i++) {
    current = current ? `${current}/${parts[i]}` : parts[i];
    const dirUrl = encodeWebDavUrl(baseUrl, current);
    const probe = await kDriveRequest(
      dirUrl,
      { method: 'PROPFIND', headers: { Depth: '0' } },
      session
    );
    if (probe.ok || probe.status === 207) continue;
    if (probe.status !== 404) {
      throw new Error(`kDrive PROPFIND failed (${probe.status})`);
    }
    const res = await kDriveRequest(dirUrl, { method: 'MKCOL' }, session);
    if (!res.ok && res.status !== 405 && res.status !== 301) {
      throw new Error(`kDrive MKCOL failed (${res.status})`);
    }
  }
}

/**
 * Verifies WebDAV credentials against Infomaniak kDrive and saves the active session.
 */
export async function connectKDrive({ driveInput, username, appPassword, filePath } = {}) {
  const cleanUser = String(username || cachedSession?.username || '').trim();
  const cleanInput = String(driveInput || cachedSession?.driveInput || cachedSession?.baseUrl || '').trim();
  const baseUrl = normalizeKDriveBaseUrl(cleanInput);
  const cleanFilePath = normalizeKDriveFilePath(filePath || cachedSession?.filePath);

  if (!cleanUser) {
    throw new Error('Adresse e-mail Infomaniak requise');
  }

  let authHeader = '';
  const cleanPass = String(appPassword || '');
  if (cleanPass) {
    authHeader = encodeBasicAuth(cleanUser, cleanPass);
  } else if (cachedSession?.authHeader && cachedSession.baseUrl === baseUrl && cachedSession.username === cleanUser) {
    authHeader = cachedSession.authHeader;
  } else {
    throw new Error('Mot de passe d’application Infomaniak requis');
  }

  const candidate = {
    baseUrl,
    driveInput: cleanInput,
    username: cleanUser,
    authHeader,
    filePath: cleanFilePath,
    verifiedAt: Date.now()
  };

  let res;
  let usedFileGetFallback = false;
  try {
    res = await kDriveRequest(
      `${baseUrl}/`,
      {
        method: 'PROPFIND',
        headers: {
          Depth: '0',
          'Content-Type': 'application/xml; charset=utf-8'
        }
      },
      candidate
    );
  } catch (propErr) {
    // Fallback to a plain GET on the target file path in case PROPFIND/Depth is blocked by a proxy/CORS gateway
    usedFileGetFallback = true;
    try {
      res = await kDriveRequest(encodeWebDavUrl(baseUrl, cleanFilePath), { method: 'GET' }, candidate);
    } catch {
      throw propErr;
    }
  }

  if (res.status === 405 || res.status === 501) {
    usedFileGetFallback = true;
    res = await kDriveRequest(encodeWebDavUrl(baseUrl, cleanFilePath), { method: 'GET' }, candidate);
  }

  if (res.status === 401 || res.status === 403) {
    throw new Error(`Identifiants kDrive refusés (${res.status})`);
  }
  if (!res.ok && res.status !== 207 && !(usedFileGetFallback && res.status === 404)) {
    throw new Error(`Connexion kDrive échouée (${res.status})`);
  }

  await saveKDriveSession(candidate);
  return cleanUser;
}

export async function readFromKDrive() {
  if (!cachedSession?.baseUrl || !cachedSession?.authHeader) {
    throw new Error('Infomaniak kDrive non connecté');
  }
  const fileUrl = encodeWebDavUrl(cachedSession.baseUrl, cachedSession.filePath);
  const res = await kDriveRequest(fileUrl, { method: 'GET' });
  if (res.status === 404) return null;
  if (res.status === 401 || res.status === 403) {
    throw new Error(`Infomaniak kDrive non autorisé (${res.status})`);
  }
  if (!res.ok) {
    throw new Error(`Lecture kDrive échouée (${res.status})`);
  }
  return await res.json();
}

export async function writeToKDrive(payload) {
  if (!cachedSession?.baseUrl || !cachedSession?.authHeader) {
    throw new Error('Infomaniak kDrive non connecté');
  }
  const fileUrl = encodeWebDavUrl(cachedSession.baseUrl, cachedSession.filePath);
  const body = JSON.stringify(payload, null, 2);
  const putOpts = {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
    body
  };

  let res = await kDriveRequest(fileUrl, putOpts);
  if (res.status === 404 || res.status === 409) {
    await ensureParentFolders(cachedSession.baseUrl, cachedSession.filePath, cachedSession);
    res = await kDriveRequest(fileUrl, putOpts);
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error(`Infomaniak kDrive non autorisé (${res.status})`);
  }
  if (!res.ok) {
    throw new Error(`Écriture kDrive échouée (${res.status})`);
  }
}
