const TINTS = [
  'linear-gradient(135deg, rgba(30, 58, 138, 0.78), rgba(13, 148, 136, 0.72))',
  'linear-gradient(135deg, rgba(88, 28, 135, 0.78), rgba(219, 39, 119, 0.68))',
  'linear-gradient(135deg, rgba(15, 23, 42, 0.85), rgba(59, 130, 246, 0.72))',
  'linear-gradient(135deg, rgba(6, 78, 59, 0.82), rgba(20, 184, 166, 0.68))',
  'linear-gradient(135deg, rgba(124, 45, 18, 0.78), rgba(147, 51, 234, 0.72))'
];

export function normalizeUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export function getHost(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export function getFaviconUrl(url) {
  try {
    const parsed = new URL(url);
    return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(parsed.hostname)}&sz=64`;
  } catch {
    return '';
  }
}

export function pickTint(seed) {
  let sum = 0;
  for (let i = 0; i < seed.length; i++) {
    sum = (sum + seed.charCodeAt(i)) % TINTS.length;
  }
  return TINTS[sum];
}

/**
 * Fetches OpenGraph preview metadata (title, description, image) via Microlink API.
 * Gracefully returns null if offline, timed out, or blocked.
 */
export async function fetchLinkPreview(url) {
  const normalized = normalizeUrl(url);
  if (!normalized || !navigator.onLine) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);

  try {
    const endpoint = `https://api.microlink.io/?url=${encodeURIComponent(normalized)}`;
    const res = await fetch(endpoint, { signal: controller.signal });
    if (!res.ok) return null;
    const payload = await res.json();
    const data = payload?.data;
    if (!data) return null;

    return {
      title: data.title || '',
      description: data.description || '',
      image: data.image?.url || data.logo?.url || ''
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
