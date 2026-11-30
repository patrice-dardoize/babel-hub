import { kvDel, kvGet, kvSet } from '../core/db.js';

const SESSION_KV_KEY = 'kdrive_session';
export const DEFAULT_KDRIVE_FILE_PATH = 'BabelHub/babel-hub-data.json';

export const KDRIVE_APPS_SCRIPT_CODE = `// Babel Hub — Relais CORS Infomaniak kDrive pour Google Apps Script
// Déploiement : Déployer > Nouveau déploiement > Application Web
// Exécuter en tant que : Moi | Qui a accès : Tout le monde

function doGet() {
  return jsonOut({ ok: true, service: 'babel-hub-kdrive-proxy' });
}

function doPost(e) {
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var token = String(req.token || '').trim();
    var method = String(req.method || 'GET').toUpperCase();
    var path = String(req.path || '');

    if (!token) return jsonOut({ ok: false, status: 400, text: 'Token Infomaniak manquant' });
    if (!/^\\/(?:1|2|3|profile)(?:\\/|$|\\?)/.test(path) || path.indexOf('..') !== -1) {
      return jsonOut({ ok: false, status: 400, text: 'Chemin API non autorisé' });
    }
    if (['GET', 'POST', 'PUT', 'DELETE'].indexOf(method) === -1) {
      return jsonOut({ ok: false, status: 400, text: 'Méthode HTTP non autorisée' });
    }

    var opts = {
      method: method.toLowerCase(),
      headers: { Authorization: 'Bearer ' + token },
      muteHttpExceptions: true
    };

    if (req.rawBody !== undefined && req.rawBody !== null) {
      var blob = Utilities.newBlob(String(req.rawBody), req.contentType || 'application/octet-stream', 'payload.json');
      opts.contentType = req.contentType || 'application/octet-stream';
      opts.payload = blob.getBytes();
    } else if (req.body !== undefined && req.body !== null) {
      opts.contentType = 'application/json; charset=utf-8';
      opts.payload = JSON.stringify(req.body);
    }

    var res = UrlFetchApp.fetch('https://api.infomaniak.com' + path, opts);
    var status = res.getResponseCode();
    return jsonOut({
      ok: status >= 200 && status < 300,
      status: status,
      text: res.getContentText('UTF-8')
    });
  } catch (err) {
    return jsonOut({ ok: false, status: 500, text: String(err && err.message ? err.message : err) });
  }
}

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}`;

let cachedSession = null;

/**
 * Extracts a numeric kDrive ID from a bare ID, kSuite/Manager web URL, or WebDAV host.
 */
export function extractKDriveId(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    throw new Error('Identifiant kDrive requis');
  }
  if (/^\d+$/.test(trimmed)) return trimmed;

  const pathMatch = trimmed.match(/\/(?:k?drive)\/(\d+)(?:\/|$|\?)/i);
  if (pathMatch) return pathMatch[1];

  const hostMatch = trimmed.match(/^https?:\/\/(\d+)\.connect\.(?:k?drive)\.infomaniak\.com/i);
  if (hostMatch) return hostMatch[1];

  throw new Error('ID kDrive introuvable : saisissez uniquement le numéro (ex. 1621754) ou l’URL kDrive');
}

/**
 * Validates and normalizes a Google Apps Script Web App `/exec` URL.
 */
export function normalizeAppsScriptUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    throw new Error('URL Google Apps Script (/exec) requise');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('URL Google Apps Script invalide');
  }
  if (
    parsed.protocol !== 'https:' ||
    (parsed.hostname !== 'script.google.com' && parsed.hostname !== 'script.googleusercontent.com')
  ) {
    throw new Error('L’URL du relais doit commencer par https://script.google.com/macros/s/.../exec');
  }
  return parsed.toString();
}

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
    if (!saved) {
      cachedSession = null;
      return getKDriveSession();
    }
    const mode = saved.mode || (saved.authHeader ? 'webdav' : 'appsScript');
    if (mode === 'appsScript' && saved.proxyUrl && saved.driveId && saved.apiToken) {
      cachedSession = {
        mode: 'appsScript',
        proxyUrl: saved.proxyUrl,
        driveId: saved.driveId,
        driveInput: saved.driveInput || saved.driveId,
        apiToken: saved.apiToken,
        username: saved.username || `kDrive #${saved.driveId}`,
        filePath: normalizeKDriveFilePath(saved.filePath),
        verifiedAt: saved.verifiedAt || Date.now()
      };
    } else if (mode === 'webdav' && saved.baseUrl && saved.authHeader && saved.username) {
      cachedSession = {
        mode: 'webdav',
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
  const connected = Boolean(
    cachedSession &&
      ((cachedSession.mode === 'appsScript' &&
        cachedSession.proxyUrl &&
        cachedSession.driveId &&
        cachedSession.apiToken) ||
        (cachedSession.mode === 'webdav' &&
          cachedSession.baseUrl &&
          cachedSession.authHeader &&
          cachedSession.username))
  );
  return {
    connected,
    mode: cachedSession?.mode || 'appsScript',
    proxyUrl: cachedSession?.proxyUrl || '',
    driveId: cachedSession?.driveId || '',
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

// --- Google Apps Script REST relay ---

async function appsScriptApiCall(session, { method = 'GET', path, body, rawBody, contentType } = {}) {
  if (!session?.proxyUrl || !session?.apiToken) {
    throw new Error('Infomaniak kDrive non connecté');
  }
  let res;
  try {
    res = await fetch(session.proxyUrl, {
      method: 'POST',
      redirect: 'follow',
      cache: 'no-store',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({
        token: session.apiToken,
        method,
        path,
        body,
        rawBody,
        contentType
      })
    });
  } catch (err) {
    throw new Error(`Impossible de joindre Google Apps Script (${err?.message || 'Failed to fetch'})`);
  }

  if (!res.ok) {
    throw new Error(`Relais Google Apps Script en erreur HTTP ${res.status}`);
  }

  let wrapper;
  try {
    wrapper = await res.json();
  } catch {
    throw new Error('Réponse invalide du relais Apps Script (vérifiez l’accès "Tout le monde" et le déploiement)');
  }

  let parsed = null;
  if (typeof wrapper.text === 'string' && wrapper.text.trim()) {
    try {
      parsed = JSON.parse(wrapper.text);
    } catch {
      parsed = null;
    }
  }

  if (!wrapper.ok) {
    const apiErr = parsed?.error?.description || parsed?.error?.code || wrapper.text || `HTTP ${wrapper.status}`;
    if (wrapper.status === 401 || wrapper.status === 403) {
      throw new Error(`Accès Infomaniak refusé (${wrapper.status}) : ${apiErr}`);
    }
    throw new Error(`API Infomaniak (${wrapper.status}) : ${apiErr}`);
  }

  return { status: wrapper.status, text: wrapper.text || '', json: parsed };
}

async function listKDriveDir(session, dirId) {
  const items = [];
  let cursor = '';
  for (let page = 0; page < 10; page++) {
    const q = cursor ? `?limit=200&cursor=${encodeURIComponent(cursor)}` : '?limit=200';
    const res = await appsScriptApiCall(session, {
      method: 'GET',
      path: `/3/drive/${encodeURIComponent(session.driveId)}/files/${encodeURIComponent(String(dirId))}/files${q}`
    });
    const list = Array.isArray(res.json?.data) ? res.json.data : [];
    items.push(...list);
    if (!res.json?.has_more || !res.json?.cursor) break;
    cursor = String(res.json.cursor);
  }
  return items;
}

async function resolveKDriveFileId(session, filePath, createMissingDirs = false) {
  const parts = normalizeKDriveFilePath(filePath).split('/').filter(Boolean);
  const fileName = parts.pop();
  let dirId = 1; // Root folder in kDrive API v3

  for (const folderName of parts) {
    const children = await listKDriveDir(session, dirId);
    let folder = children.find((c) => c.type === 'dir' && c.name === folderName);
    if (!folder) {
      if (!createMissingDirs) return { dirId: null, fileId: null, fileName };
      const created = await appsScriptApiCall(session, {
        method: 'POST',
        path: `/3/drive/${encodeURIComponent(session.driveId)}/files/${encodeURIComponent(String(dirId))}/directory`,
        body: { name: folderName }
      });
      folder = created.json?.data;
      if (!folder?.id) throw new Error(`Impossible de créer le dossier "${folderName}" sur kDrive`);
    }
    dirId = folder.id;
  }

  const folderItems = await listKDriveDir(session, dirId);
  const file = folderItems.find((c) => c.type !== 'dir' && c.name === fileName);
  return { dirId, fileId: file?.id || null, fileName };
}

// --- WebDAV helpers (legacy/pro plans) ---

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
 * Verifies Infomaniak kDrive credentials (Apps Script REST or WebDAV) and persists session.
 */
export async function connectKDrive({
  mode = 'appsScript',
  proxyUrl,
  driveInput,
  username,
  appPassword,
  filePath
} = {}) {
  const activeMode = mode === 'webdav' ? 'webdav' : 'appsScript';
  const cleanFilePath = normalizeKDriveFilePath(filePath || cachedSession?.filePath);

  if (activeMode === 'appsScript') {
    const cleanProxy = normalizeAppsScriptUrl(
      proxyUrl || (cachedSession?.mode === 'appsScript' ? cachedSession.proxyUrl : '')
    );
    const cleanInput = String(driveInput || cachedSession?.driveInput || cachedSession?.driveId || '').trim();
    const driveId = extractKDriveId(cleanInput);
    const cleanToken = String(
      appPassword || (cachedSession?.mode === 'appsScript' ? cachedSession.apiToken : '') || ''
    ).trim();

    if (!cleanToken) {
      throw new Error('Token API Infomaniak requis');
    }

    const candidate = {
      mode: 'appsScript',
      proxyUrl: cleanProxy,
      driveId,
      driveInput: cleanInput,
      apiToken: cleanToken,
      username: '',
      filePath: cleanFilePath,
      verifiedAt: Date.now()
    };

    // Validate drive access (requires only `drive` scope)
    await appsScriptApiCall(candidate, {
      method: 'GET',
      path: `/3/drive/${encodeURIComponent(driveId)}/files/1`
    });

    // Best-effort profile lookup if token also grants user email scope
    let profileEmail = '';
    try {
      const prof = await appsScriptApiCall(candidate, { method: 'GET', path: '/2/profile' });
      profileEmail = prof.json?.data?.email || '';
    } catch {
      profileEmail = '';
    }

    candidate.username = profileEmail || `kDrive #${driveId}`;
    await saveKDriveSession(candidate);
    return { email: profileEmail || null, label: candidate.username };
  }

  // WebDAV mode (paid pro plans)
  const cleanUser = String(username || cachedSession?.username || '').trim();
  const cleanInput = String(driveInput || cachedSession?.driveInput || cachedSession?.baseUrl || '').trim();
  const baseUrl = normalizeKDriveBaseUrl(cleanInput);

  if (!cleanUser) {
    throw new Error('Adresse e-mail Infomaniak requise');
  }

  let authHeader = '';
  const cleanPass = String(appPassword || '');
  if (cleanPass) {
    authHeader = encodeBasicAuth(cleanUser, cleanPass);
  } else if (cachedSession?.mode === 'webdav' && cachedSession.authHeader && cachedSession.baseUrl === baseUrl && cachedSession.username === cleanUser) {
    authHeader = cachedSession.authHeader;
  } else {
    throw new Error('Mot de passe d’application Infomaniak requis');
  }

  const candidate = {
    mode: 'webdav',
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
  return { email: cleanUser, label: cleanUser };
}

export async function readFromKDrive() {
  if (!getKDriveSession().connected) {
    throw new Error('Infomaniak kDrive non connecté');
  }

  if (cachedSession.mode === 'appsScript') {
    const { fileId } = await resolveKDriveFileId(cachedSession, cachedSession.filePath, false);
    if (!fileId) return null;
    const res = await appsScriptApiCall(cachedSession, {
      method: 'GET',
      path: `/2/drive/${encodeURIComponent(cachedSession.driveId)}/files/${encodeURIComponent(String(fileId))}/download`
    });
    if (res.json) return res.json;
    return res.text ? JSON.parse(res.text) : null;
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
  if (!getKDriveSession().connected) {
    throw new Error('Infomaniak kDrive non connecté');
  }

  if (cachedSession.mode === 'appsScript') {
    const { dirId, fileName } = await resolveKDriveFileId(cachedSession, cachedSession.filePath, true);
    const jsonStr = JSON.stringify(payload, null, 2);
    const totalSize = new TextEncoder().encode(jsonStr).length;
    await appsScriptApiCall(cachedSession, {
      method: 'POST',
      path: `/3/drive/${encodeURIComponent(cachedSession.driveId)}/upload?directory_id=${encodeURIComponent(String(dirId))}&file_name=${encodeURIComponent(fileName)}&total_size=${totalSize}&conflict=version`,
      rawBody: jsonStr,
      contentType: 'application/octet-stream'
    });
    return;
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
