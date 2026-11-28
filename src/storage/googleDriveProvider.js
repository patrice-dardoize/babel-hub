import { openOAuthPopup } from './oauthPopup.js';

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_USERINFO_ENDPOINT = 'https://www.googleapis.com/oauth2/v3/userinfo';
const DRIVE_FILES_API = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files';
const FILE_NAME = 'glasslinks-data.json';

let accessToken = null;
let tokenExpiresAt = 0;
let cachedEmail = null;

function getRedirectUri() {
  return window.location.origin + window.location.pathname;
}

export function getGoogleSession() {
  const valid = Boolean(accessToken && Date.now() < tokenExpiresAt);
  return { connected: valid, email: valid ? cachedEmail : null };
}

export function disconnectGoogle() {
  accessToken = null;
  tokenExpiresAt = 0;
  cachedEmail = null;
}

export async function connectGoogle(clientId) {
  if (!clientId) {
    throw new Error('Google OAuth Client ID required');
  }

  const state = 'gdrive_' + Math.random().toString(36).slice(2);
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getRedirectUri(),
    response_type: 'token',
    scope: 'https://www.googleapis.com/auth/drive.appdata https://www.googleapis.com/auth/userinfo.email',
    include_granted_scopes: 'true',
    prompt: 'select_account',
    state
  });

  const authUrl = `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`;
  const result = await openOAuthPopup(authUrl, state);
  accessToken = result.access_token;
  const expiresIn = Number(result.expires_in || 3600);
  tokenExpiresAt = Date.now() + (expiresIn - 60) * 1000;

  const userRes = await fetch(GOOGLE_USERINFO_ENDPOINT, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  if (!userRes.ok) throw new Error('Failed to fetch Google user profile');
  const userInfo = await userRes.json();
  cachedEmail = userInfo.email || null;
  return cachedEmail;
}

async function findAppDataFileId() {
  const query = encodeURIComponent(`name='${FILE_NAME}' and trashed=false`);
  const res = await fetch(
    `${DRIVE_FILES_API}?spaces=appDataFolder&q=${query}&fields=files(id,name,modifiedTime)`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!res.ok) throw new Error(`Google Drive list failed (${res.status})`);
  const data = await res.json();
  return data.files?.[0]?.id || null;
}

export async function readFromGoogleDrive() {
  if (!getGoogleSession().connected) throw new Error('Google Drive not connected');
  const fileId = await findAppDataFileId();
  if (!fileId) return null;
  const res = await fetch(`${DRIVE_FILES_API}/${fileId}?alt=media`, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  if (!res.ok) throw new Error(`Google Drive read failed (${res.status})`);
  return await res.json();
}

export async function writeToGoogleDrive(payload) {
  if (!getGoogleSession().connected) throw new Error('Google Drive not connected');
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

  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': `multipart/related; boundary=${boundary}`
    },
    body
  });
  if (!res.ok) throw new Error(`Google Drive write failed (${res.status})`);
}
