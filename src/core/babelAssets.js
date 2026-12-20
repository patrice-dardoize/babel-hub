import { APP_CONFIG } from '../config.js';
import { kvGet, kvSet } from './db.js';

const BABEL_ASSETS_CACHE_KEY = 'babel_assets_wallpapers_cache';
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

/**
 * Normalize legacy local wallpaper identifiers to BabelAssets IDs (defaulting to asset:aurora).
 */
export function normalizeWallpaperId(wp) {
  if (!wp) return 'asset:aurora';
  if (wp === 'wp-bing' || wp.startsWith('asset:')) return wp;
  return LEGACY_WP_TO_ASSET[wp] || 'asset:aurora';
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

/**
 * Fetch the dynamic wallpapers catalog from the BabelAssets JSON API and persist cache.
 */
export async function fetchBabelAssetsWallpapers() {
  const baseUrl = (APP_CONFIG.babelAssetsUrl || 'https://patrice-dardoize.github.io/babel-assets').replace(/\/+$/, '');
  const endpoint = `${baseUrl}/api/categories/wallpapers.json`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(`${endpoint}?t=${Date.now()}`, {
      cache: 'no-cache',
      signal: controller.signal
    });
    if (!res.ok) throw new Error(`BabelAssets HTTP ${res.status}`);
    const doc = await res.json();
    const items = Array.isArray(doc?.items)
      ? doc.items.filter((it) => it && it.id && it.dimensions)
      : [];
    await kvSet(BABEL_ASSETS_CACHE_KEY, {
      updatedAt: doc?.updatedAt || new Date().toISOString(),
      items
    });
    return items;
  } finally {
    clearTimeout(timer);
  }
}
