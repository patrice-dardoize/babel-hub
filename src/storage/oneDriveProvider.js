import { randomBytes, toBase64Url } from '../core/crypto.js';
import { openOAuthPopup } from './oauthPopup.js';

const MS_AUTH_ENDPOINT = 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize';
const MS_TOKEN_ENDPOINT = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
const GRAPH_ME = 'https://graph.microsoft.com/v1.0/me';
const GRAPH_APPROOT_FILE = 'https://graph.microsoft.com/v1.0/me/drive/special/approot:/glasslinks-data.json:/content';

let accessToken = null;
let tokenExpiresAt = 0;
let cachedEmail = null;

function getRedirectUri() {
  return window.location.origin + window.location.pathname;
}

export function getOneDriveSession() {
  const valid = Boolean(accessToken && Date.now() < tokenExpiresAt);
  return { connected: valid, email: valid ? cachedEmail : null };
}

export function disconnectOneDrive() {
  accessToken = null;
  tokenExpiresAt = 0;
  cachedEmail = null;
}

async function generatePkcePair() {
  const verifier = toBase64Url(randomBytes(32));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = toBase64Url(new Uint8Array(digest));
  return { verifier, challenge };
}

export async function connectOneDrive(clientId) {
  if (!clientId) {
    throw new Error('Microsoft Azure App Client ID required');
  }

  const { verifier, challenge } = await generatePkcePair();
  const state = 'onedrive_' + Math.random().toString(36).slice(2);
  const redirectUri = getRedirectUri();

  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    response_mode: 'query',
    scope: 'Files.ReadWrite.AppFolder User.Read',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
    state
  });

  const codeResult = await openOAuthPopup(`${MS_AUTH_ENDPOINT}?${params.toString()}`, state);
  const code = codeResult.code;
  if (!code) throw new Error('Authorization code missing');

  const tokenBody = new URLSearchParams({
    client_id: clientId,
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier
  });

  const tokenRes = await fetch(MS_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: tokenBody.toString()
  });

  if (!tokenRes.ok) {
    throw new Error(`OneDrive token exchange failed (${tokenRes.status})`);
  }
  const tokenJson = await tokenRes.json();
  accessToken = tokenJson.access_token;
  tokenExpiresAt = Date.now() + (Number(tokenJson.expires_in || 3600) - 60) * 1000;

  const meRes = await fetch(GRAPH_ME, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  if (!meRes.ok) throw new Error('Failed to fetch Microsoft profile');
  const me = await meRes.json();
  cachedEmail = me.mail || me.userPrincipalName || null;
  return cachedEmail;
}

export async function readFromOneDrive() {
  if (!getOneDriveSession().connected) throw new Error('OneDrive not connected');
  const res = await fetch(GRAPH_APPROOT_FILE, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`OneDrive read failed (${res.status})`);
  return await res.json();
}

export async function writeToOneDrive(payload) {
  if (!getOneDriveSession().connected) throw new Error('OneDrive not connected');
  const res = await fetch(GRAPH_APPROOT_FILE, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload, null, 2)
  });
  if (!res.ok) throw new Error(`OneDrive write failed (${res.status})`);
}
