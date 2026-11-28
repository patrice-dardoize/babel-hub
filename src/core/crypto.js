function toBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function fromBase64(str) {
  const binary = atob(str);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function toBase64Url(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  return toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  return fromBase64(padded);
}

export function randomBytes(length = 16) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

export async function hashPin(pin, existingSalt = null) {
  const saltBytes = existingSalt ? fromBase64(existingSalt) : randomBytes(16);
  const enc = new TextEncoder().encode(pin);
  const combined = new Uint8Array(saltBytes.length + enc.length);
  combined.set(saltBytes, 0);
  combined.set(enc, saltBytes.length);
  const digest = await crypto.subtle.digest('SHA-256', combined);
  return {
    salt: toBase64(saltBytes),
    hash: toBase64(new Uint8Array(digest))
  };
}

export async function verifyPinHash(pin, salt, expectedHash) {
  if (!salt || !expectedHash) return false;
  const { hash } = await hashPin(pin, salt);
  return hash === expectedHash;
}
