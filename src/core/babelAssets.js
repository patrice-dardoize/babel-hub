import { APP_CONFIG } from '../config.js';
import { kvGet, kvSet } from './db.js';

const BABEL_ASSETS_CACHE_KEY = 'babel_assets_wallpapers_cache';
const BABEL_ASSETS_TIMEOUT_MS = 6000;
const LEGACY_WP_TO_ASSET = {
  'wp-spring': 'asset:spring',
  'wp-summer': 'asset:summer',
  'wp-autumn': 'asset:autumn',
  'wp-winter': 'asset:winter',
  'wp-starry': 'asset:starry',
  'wp-aurora': 'asset:aurora',
  'wp-aquatic': 'asset:aurora',
  'wp-beach': 'asset:aurora',
  'wp-ocean': 'asset:aurora',
  'wp-sunset': 'asset:aurora',
  'wp-forest': 'asset:aurora',
  'wp-amethyst': 'asset:aurora',
  'wp-obsidian': 'asset:aurora'
};

function normalizeAssetLang(lang) {
  return String(lang || 'en').trim().toLowerCase().split(/[-_]/)[0] || 'en';
}

function getBabelAssetsBaseUrl() {
  return (APP_CONFIG.babelAssetsUrl || 'https://patrice-dardoize.github.io/babel-assets').replace(/\/+$/, '');
}

async function fetchJsonWithTimeout(url, timeoutMs = BABEL_ASSETS_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      cache: 'no-cache',
      signal: controller.signal
    });
    if (!res.ok) throw new Error(`BabelAssets HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Normalize legacy local wallpaper identifiers to BabelAssets IDs (defaulting to asset:aurora).
 */
export function normalizeWallpaperId(wp) {
  if (!wp) return 'asset:aurora';
  if (wp === 'wp-bing' || wp.startsWith('asset:')) return wp;
  return LEGACY_WP_TO_ASSET[wp] || 'asset:aurora';
}

/**
 * Resolve localized display name for a BabelAssets item following v1.1.0 `names` + `name`.
 */
export function resolveBabelAssetItemName(item, preferredLang = 'en', fallbackLabels = null) {
  if (!item) return '';
  const lang = normalizeAssetLang(preferredLang);
  return (
    item.names?.[lang] ||
    fallbackLabels?.[item.id] ||
    item.name ||
    item.names?.en ||
    item.id ||
    ''
  );
}

/**
 * Resolve preferred BabelAssets image dimension URL for a wallpaper item.
 */
export function resolveBabelAssetImageUrl(item, preferredDim = 'fullhd') {
  const dims = item?.dimensions;
  if (!dims) return '';
  if (preferredDim === 'thumbnail') {
    return dims.thumbnail?.url || dims.fullhd?.url || dims['4k']?.url || '';
  }
  if (preferredDim === '4k') {
    return dims['4k']?.url || dims.fullhd?.url || dims.thumbnail?.url || '';
  }
  return dims.fullhd?.url || dims['4k']?.url || dims.thumbnail?.url || '';
}

/**
 * Resolve native aspect ratio (`width / height`) from BabelAssets thumbnail (or fullhd / 4k) metadata.
 */
export function resolveBabelAssetAspectRatio(item) {
  const dims = item?.dimensions;
  if (!dims) return '';
  const variant = [dims.thumbnail, dims.fullhd, dims['4k']].find(
    (v) => Number(v?.width) > 0 && Number(v?.height) > 0
  );
  return variant ? `${Number(variant.width)} / ${Number(variant.height)}` : '';
}

/**
 * Choose optimal wallpaper resolution based on current viewport size and pixel density.
 */
export function getPreferredBackdropDim() {
  const pxWidth = (window.innerWidth || 1280) * (window.devicePixelRatio || 1);
  return pxWidth > 2000 ? '4k' : 'fullhd';
}

/**
 * Read cached BabelAssets wallpaper items from IndexedDB.
 */
export async function getCachedBabelAssetsWallpapers() {
  const cached = await kvGet(BABEL_ASSETS_CACHE_KEY, null);
  return Array.isArray(cached?.items) ? cached.items : [];
}

async function resolveWallpapersEndpoint(baseUrl, preferredLang) {
  const reqLang = normalizeAssetLang(preferredLang);
  const stamp = Date.now();
  try {
    const langDoc = await fetchJsonWithTimeout(`${baseUrl}/api/languages.json?t=${stamp}`);
    const entries = Array.isArray(langDoc?.languages) ? langDoc.languages : [];
    const matched =
      entries.find((l) => normalizeAssetLang(l?.code) === reqLang) ||
      entries.find((l) => l?.default || normalizeAssetLang(l?.code) === normalizeAssetLang(langDoc?.defaultLanguage)) ||
      entries[0];
    const resolvedLang = normalizeAssetLang(matched?.code || langDoc?.defaultLanguage || reqLang);
    const categoriesEndpoint =
      matched?.categoriesEndpoint || `${baseUrl}/api/${resolvedLang}/categories.json`;

    try {
      const catDoc = await fetchJsonWithTimeout(`${categoriesEndpoint}?t=${stamp}`);
      const categories = Array.isArray(catDoc?.categories) ? catDoc.categories : [];
      const wallpapersCat = categories.find((c) => c?.id === 'wallpapers');
      const itemsEndpoint =
        wallpapersCat?.endpoint || `${baseUrl}/api/${resolvedLang}/categories/wallpapers.json`;
      return { lang: resolvedLang, endpoint: itemsEndpoint };
    } catch {
      return { lang: resolvedLang, endpoint: `${baseUrl}/api/${resolvedLang}/categories/wallpapers.json` };
    }
  } catch {
    return { lang: reqLang, endpoint: `${baseUrl}/api/categories/wallpapers.json` };
  }
}

/**
 * Fetch the dynamic wallpapers catalog using BabelAssets API v1.1.0 discovery flow and persist cache.
 */
export async function fetchBabelAssetsWallpapers(preferredLang = 'en') {
  const baseUrl = getBabelAssetsBaseUrl();
  const { lang, endpoint } = await resolveWallpapersEndpoint(baseUrl, preferredLang);
  const doc = await fetchJsonWithTimeout(`${endpoint}?t=${Date.now()}`);
  const items = Array.isArray(doc?.items)
    ? doc.items.filter((it) => it && it.id && it.dimensions)
    : [];
  const resolvedLang = normalizeAssetLang(doc?.language || lang);
  await kvSet(BABEL_ASSETS_CACHE_KEY, {
    version: doc?.version || '1.1',
    language: resolvedLang,
    updatedAt: doc?.updatedAt || new Date().toISOString(),
    items
  });
  return { language: resolvedLang, items };
}
