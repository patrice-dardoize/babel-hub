import { isWebAuthnSupported, registerBiometric, verifyBiometric } from './auth/auth.js';
import { APP_CONFIG } from './config.js';
import {
  buildCategoryTree,
  deleteCategoryPath,
  ensureHierarchy,
  getCategoryLeaf,
  getCategoryParent,
  isDescendantOrSelf,
  matchesCategoryFilter,
  moveCategory,
  normalizeCategoryPath,
  renameCategoryPath
} from './core/categories.js';
import { downloadExportFile, importByFormat } from './core/dataImport.js';
import {
  fetchBabelAssetsWallpapers,
  getCachedBabelAssetsWallpapers,
  getPreferredBackdropDim,
  normalizeWallpaperId,
  resolveBabelAssetAspectRatio,
  resolveBabelAssetImageUrl,
  resolveBabelAssetItemName
} from './core/babelAssets.js';
import { hashPin, verifyPinHash } from './core/crypto.js';
import { createSeedData, DEFAULT_SETTINGS, kvGet, kvSet } from './core/db.js';
import { fetchLinkPreview, getFaviconUrl, getHost, normalizeUrl, pickTint } from './core/preview.js';
import { renderQrSvg } from './core/qr.js';
import { getDictionary, LOCALES, resolveLocale } from './i18n/index.js';
import {
  connectStorageProvider,
  createNewLocalFile,
  disconnectStorageProvider,
  getCloudAccountProfile,
  getStorageStatus,
  isFileSystemAccessSupported,
  loadRemoteData,
  pickExistingLocalFile,
  restoreStorageSessions,
  saveRemoteData,
  trySilentProviderRefresh
} from './storage/provider.js';

const ACCENT_PRESETS = {
  blue: { hex: '#2563eb', soft: 'rgba(37, 99, 235, 0.30)', softLight: 'rgba(37, 99, 235, 0.14)', border: 'rgba(96, 165, 250, 0.85)', borderLight: '#2563eb', fgLight: '#1e40af', fgDark: '#eff6ff', ring: 'rgba(59, 130, 246, 0.36)' },
  violet: { hex: '#7c3aed', soft: 'rgba(124, 58, 237, 0.28)', softLight: 'rgba(124, 58, 237, 0.14)', border: 'rgba(167, 139, 250, 0.85)', borderLight: '#7c3aed', fgLight: '#5b21b6', fgDark: '#f5f3ff', ring: 'rgba(139, 92, 246, 0.35)' },
  teal: { hex: '#0d9488', soft: 'rgba(13, 148, 136, 0.28)', softLight: 'rgba(13, 148, 136, 0.14)', border: 'rgba(45, 212, 191, 0.85)', borderLight: '#0f766e', fgLight: '#115e59', fgDark: '#f0fdfa', ring: 'rgba(20, 184, 166, 0.36)' },
  green: { hex: '#16a34a', soft: 'rgba(22, 163, 74, 0.28)', softLight: 'rgba(22, 163, 74, 0.14)', border: 'rgba(74, 222, 128, 0.85)', borderLight: '#15803d', fgLight: '#166534', fgDark: '#f0fdf4', ring: 'rgba(34, 197, 94, 0.36)' },
  amber: { hex: '#b45309', soft: 'rgba(180, 83, 9, 0.28)', softLight: 'rgba(180, 83, 9, 0.14)', border: 'rgba(251, 191, 36, 0.85)', borderLight: '#b45309', fgLight: '#92400e', fgDark: '#fffbeb', ring: 'rgba(245, 158, 11, 0.36)' },
  pink: { hex: '#be185d', soft: 'rgba(190, 24, 93, 0.28)', softLight: 'rgba(190, 24, 93, 0.14)', border: 'rgba(244, 114, 182, 0.85)', borderLight: '#be185d', fgLight: '#9d174d', fgDark: '#fdf2f8', ring: 'rgba(236, 72, 153, 0.36)' }
};
const BING_CACHE_KEY = 'bing_daily_cache';
const BING_POLL_INTERVAL_MS = 15 * 60 * 1000;
const BING_APPEARANCE_STALE_MS = 60 * 1000;
const themeMediaQuery = window.matchMedia('(prefers-color-scheme: light)');

const RECENT_LIMIT = 10;
const phoneMediaQuery = window.matchMedia('(max-width: 820px)');
const isPhoneViewport = () => phoneMediaQuery.matches;
const isAndroidDevice = () => /Android/i.test(navigator.userAgent || '');
const isWindowsDevice = () => /Windows/i.test(navigator.userAgent || '');

function getBiometricLabels(dict) {
  if (isAndroidDevice()) {
    return {
      title: dict.biometricTitleAndroid,
      register: dict.biometricRegisterAndroid,
      unlock: dict.unlockBiometricAndroid
    };
  }
  if (isWindowsDevice()) {
    return {
      title: dict.biometricTitleWindows,
      register: dict.biometricRegisterWindows,
      unlock: dict.unlockBiometricWindows
    };
  }
  return {
    title: dict.biometricTitleGeneric,
    register: dict.biometricRegisterGeneric,
    unlock: dict.unlockBiometricGeneric
  };
}

const THEME_ICONS = {
  auto: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:0 0 auto;"><circle cx="12" cy="12" r="9"/><path d="M12 3v18"/><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" opacity="0.35"/></svg>`,
  dark: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:0 0 auto;"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`,
  light: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:0 0 auto;"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>`
};

const UI_STYLE_ICONS = {
  modern: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l9 9-9 9-9-9 9-9z"/></svg>`,
  classic: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="8" y1="14" x2="16" y2="14"/></svg>`
};

const VIEWMODE_ICONS = {
  tiles: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>`,
  list: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>`,
  compact: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="5" height="4" rx="1"/><rect x="10" y="4" width="5" height="4" rx="1"/><rect x="17" y="4" width="4" height="4" rx="1"/><rect x="3" y="10" width="5" height="4" rx="1"/><rect x="10" y="10" width="5" height="4" rx="1"/><rect x="17" y="10" width="4" height="4" rx="1"/><rect x="3" y="16" width="5" height="4" rx="1"/><rect x="10" y="16" width="5" height="4" rx="1"/><rect x="17" y="16" width="4" height="4" rx="1"/></svg>`
};

const NAV_ICONS = {
  recent: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:0 0 auto;"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>`,
  pinned: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:0 0 auto;"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>`,
  all: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:0 0 auto;"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>`,
  categories: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:0 0 auto;"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>`,
  general: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:0 0 auto;"><circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/></svg>`,
  storage: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:0 0 auto;"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/></svg>`,
  transfer: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:0 0 auto;"><path d="m17 3 4 4-4 4"/><path d="M3 7h18"/><path d="m7 21-4-4 4-4"/><path d="M21 17H3"/></svg>`,
  security: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:0 0 auto;"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`,
  install: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:0 0 auto;"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
  about: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:0 0 auto;"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>`,
  logout: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:0 0 auto;"><path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/></svg>`
};

const LINKS_SECTIONS = ['recent', 'pinned', 'all', 'categories'];
const SETTINGS_SECTIONS = ['general', 'storage', 'transfer', 'security', 'install', 'about', 'logout'];

const state = {
  settings: { ...DEFAULT_SETTINGS },
  data: null,
  activeSection: 'recent', // 'recent' | 'pinned' | 'all' | 'categories' | 'general' | 'storage' | 'transfer' | 'security' | 'install' | 'about' | 'logout'
  selectedCategory: '',
  mobileNavOpen: false,
  mobileCatPickerOpen: false,
  mobileSearchOpen: false,
  settingsReturnToSync: false,
  syncOpen: false,
  syncLoading: false,
  syncBusyCount: 0,
  syncRemoteData: null,
  syncRemoteReady: false,
  syncRemoteError: '',
  openDropdown: null,
  modalLinkCategory: '',
  delCatPath: null,
  delCatMode: 'move',
  delCatTarget: '',
  modalCatParent: '',
  collapsedCats: new Set(),
  bingImageUrl: null,
  bingImageCheckedAt: 0,
  bingImageMkt: '',
  bingImagePromise: null,
  babelAssetsWallpapers: [],
  babelAssetsLoaded: false,
  babelAssetsLang: '',
  babelAssetsCheckedAt: 0,
  babelAssetsPromise: null,
  babelAssetsPromiseLang: '',
  dragSourceCat: null,
  dragLinkId: null,
  editingLinkId: null,
  transferMode: 'export',
  transferFormat: 'txt',
  locked: false,
  pinEntry: '',
  deferredInstallPrompt: null,
  installTarget: 'windows',
  pendingQuickAdd: null
};
const navStack = [];
let navCursor = -1;
let historySeq = 0;
let ignoringPopCount = 0;

const isLinksSection = (sec = state.activeSection) => LINKS_SECTIONS.includes(sec);
const isSettingsSection = (sec = state.activeSection) => SETTINGS_SECTIONS.includes(sec);

const $ = (id) => document.getElementById(id);

function t() {
  return getDictionary(state.settings.lang);
}

let toastTimer = null;
function showToast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('visible'), 2600);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function persistSettings() {
  await kvSet('settings', state.settings);
}

async function persistData(syncRemote = true) {
  state.data.updatedAt = Date.now();
  await kvSet('data', state.data);
  if (syncRemote && state.settings.provider !== 'browser') {
    state.syncBusyCount += 1;
    renderSyncAvatar();
    try {
      await saveRemoteData(state.settings, state.data);
    } catch (err) {
      showToast(t().syncError(err.message));
    } finally {
      state.syncBusyCount = Math.max(0, state.syncBusyCount - 1);
      renderSyncAvatar();
    }
  }
  await updateStorageBadge();
}

function resolveTheme(setting = state.settings.theme) {
  if (setting === 'light' || setting === 'dark') return setting;
  return themeMediaQuery.matches ? 'light' : 'dark';
}

function applyAccent() {
  const acc = ACCENT_PRESETS[state.settings.accent] || ACCENT_PRESETS.violet;
  const root = document.documentElement.style;
  root.setProperty('--accent-hex', acc.hex);
  root.setProperty('--accent-soft', acc.soft);
  root.setProperty('--accent-soft-light', acc.softLight);
  root.setProperty('--accent-border', acc.border);
  root.setProperty('--accent-border-light', acc.borderLight);
  root.setProperty('--accent-text-light', acc.fgLight);
  root.setProperty('--accent-text-dark', acc.fgDark);
  root.setProperty('--accent-ring', acc.ring);
}

function applyUiZoom() {
  const zoom = Math.max(85, Math.min(120, Number(state.settings.uiZoom) || 100));
  const body = $('app-body');
  if (body) body.style.zoom = `${zoom}%`;
  const stage = document.querySelector('.workspace-stage');
  if (stage) stage.style.zoom = '';
}

function applyUiStyle() {
  const style = state.settings.uiStyle === 'classic' ? 'classic' : 'modern';
  document.documentElement.setAttribute('data-ui-style', style);
}

function applyTheme() {
  const resolved = resolveTheme();
  const isLight = resolved === 'light';
  document.documentElement.setAttribute('data-theme', resolved);
  document.documentElement.style.colorScheme = isLight ? 'only light' : 'dark';
  try {
    localStorage.setItem('babelhub_resolved_theme', resolved);
  } catch {
    // Ignore storage restriction
  }
  applyUiStyle();
  applyAccent();
  applyUiZoom();
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', isLight ? '#f1f5f9' : '#111c3a');
  }
}

function getLocalDateKey() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getBingMarket() {
  return resolveLocale(state.settings.lang) === 'fr' ? 'fr-FR' : 'en-US';
}

async function fetchBingDailyImage(force = false) {
  const today = getLocalDateKey();
  const mkt = getBingMarket();
  const cached = await kvGet(BING_CACHE_KEY, null);
  if (cached?.url && !state.bingImageUrl) {
    state.bingImageUrl = cached.url;
    state.bingImageCheckedAt = Number(cached.checkedAt) || 0;
    state.bingImageMkt = cached.mkt || '';
  }

  const checkedAt = Number(cached?.checkedAt) || state.bingImageCheckedAt || 0;
  const isFresh =
    Boolean(cached?.url) &&
    cached.date === today &&
    (!cached.mkt || cached.mkt === mkt) &&
    checkedAt > 0 &&
    Date.now() - checkedAt < BING_POLL_INTERVAL_MS;

  if (!force && isFresh) {
    return cached.url;
  }
  if (!navigator.onLine) {
    return state.bingImageUrl || cached?.url || null;
  }
  if (state.bingImagePromise && !force) {
    return state.bingImagePromise;
  }
  if (state.bingImagePromise) {
    await state.bingImagePromise.catch(() => null);
  }

  const run = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(
        `https://bing.biturl.top/?resolution=1920&format=json&index=0&mkt=${mkt}`,
        { cache: 'no-cache', signal: controller.signal }
      );
      if (!res.ok) throw new Error('Bing API unavailable');
      const data = await res.json();
      if (data?.url) {
        const now = Date.now();
        state.bingImageUrl = data.url;
        state.bingImageCheckedAt = now;
        state.bingImageMkt = mkt;
        await kvSet(BING_CACHE_KEY, { date: today, mkt, url: data.url, checkedAt: now });
        return data.url;
      }
    } catch {
      if (state.bingImageUrl || cached?.url) {
        return state.bingImageUrl || cached.url;
      }
      const fallbackUrl = `https://bing.biturl.top/?resolution=1920&format=image&index=0&mkt=${mkt}&d=${today}`;
      state.bingImageUrl = fallbackUrl;
      return fallbackUrl;
    } finally {
      clearTimeout(timer);
      if (state.bingImagePromise === run) {
        state.bingImagePromise = null;
      }
    }
    return state.bingImageUrl || cached?.url || null;
  })();

  state.bingImagePromise = run;
  return run;
}

function updateBingCardThumb(url) {
  if (!url) return;
  const thumb = document.querySelector('#wallpaper-grid [data-set-wp="wp-bing"] .wp-card-thumb');
  if (!thumb) return;
  thumb.style.backgroundImage = `url("${url}")`;
}

async function refreshBingDailyImage(force = false) {
  const prevUrl = state.bingImageUrl;
  const url = await fetchBingDailyImage(force);
  if (!url) return null;
  updateBingCardThumb(url);
  const isBingActive =
    !state.settings.customWallpaper && normalizeWallpaperId(state.settings.wallpaper) === 'wp-bing';
  if (isBingActive && url !== prevUrl) {
    const dest = state.settings.uiStyle === 'classic' ? $('app-topbar') : $('app-backdrop');
    if (dest) {
      dest.style.backgroundImage = `url("${url}")`;
      dest.style.backgroundSize = 'cover';
      dest.style.backgroundPosition = 'center';
      dest.style.backgroundRepeat = 'no-repeat';
    }
  }
  return url;
}

function getBabelAssetWallpaperUrl(wpId, preferredDim = getPreferredBackdropDim()) {
  if (!wpId?.startsWith('asset:')) return '';
  const itemId = wpId.slice('asset:'.length);
  const item = state.babelAssetsWallpapers.find((it) => it.id === itemId);
  if (!item) return '';
  return resolveBabelAssetImageUrl(item, preferredDim);
}

function getBabelAssetLabel(item, dict) {
  if (!item) return '';
  return resolveBabelAssetItemName(item, resolveLocale(state.settings.lang), dict?.wallpapers);
}

async function refreshBabelAssetsWallpapers(force = false) {
  const targetLang = resolveLocale(state.settings.lang);
  if (state.babelAssetsPromise) {
    if (!force && state.babelAssetsPromiseLang === targetLang) {
      return state.babelAssetsPromise;
    }
    await state.babelAssetsPromise.catch(() => null);
  }
  state.babelAssetsPromiseLang = targetLang;
  const run = (async () => {
    try {
      const { language, items } = await fetchBabelAssetsWallpapers(targetLang);
      state.babelAssetsWallpapers = items;
      state.babelAssetsLang = language || targetLang;
      state.babelAssetsCheckedAt = Date.now();
      state.babelAssetsLoaded = true;
      const wp = normalizeWallpaperId(state.settings.wallpaper);
      if (!state.settings.customWallpaper && wp.startsWith('asset:')) {
        applyWallpaper();
      }
      if (state.activeSection === 'general') {
        const grid = $('wallpaper-grid');
        const prevScrollTop = grid ? grid.scrollTop : 0;
        renderSettingsView();
        const updatedGrid = $('wallpaper-grid');
        if (updatedGrid && prevScrollTop > 0) updatedGrid.scrollTop = prevScrollTop;
      }
      return items;
    } catch {
      return state.babelAssetsWallpapers;
    } finally {
      if (state.babelAssetsPromise === run) {
        state.babelAssetsPromise = null;
        state.babelAssetsPromiseLang = '';
      }
    }
  })();
  state.babelAssetsPromise = run;
  return run;
}

function applyWallpaper() {
  const backdrop = $('app-backdrop');
  const topbar = $('app-topbar');
  const isClassic = state.settings.uiStyle === 'classic';

  [backdrop, topbar].forEach((el) => {
    if (!el) return;
    el.classList.remove('wp-bing');
    el.style.backgroundImage = '';
    el.style.backgroundSize = '';
    el.style.backgroundPosition = '';
    el.style.backgroundRepeat = '';
  });

  const target = isClassic ? topbar : backdrop;
  const wp = normalizeWallpaperId(state.settings.wallpaper);
  if (wp !== state.settings.wallpaper) {
    state.settings.wallpaper = wp;
  }
  document.documentElement.setAttribute('data-backdrop-tone', 'dark');

  if (topbar) {
    if (isClassic) {
      topbar.dataset.topbarTone = 'dark';
    } else {
      delete topbar.dataset.topbarTone;
    }
  }

  if (!target) return;

  const applyCoverImage = (el, url) => {
    if (!el || !url) return;
    el.style.backgroundImage = `url("${url}")`;
    el.style.backgroundSize = 'cover';
    el.style.backgroundPosition = 'center';
    el.style.backgroundRepeat = 'no-repeat';
  };

  if (state.settings.customWallpaper) {
    applyCoverImage(target, state.settings.customWallpaper);
    return;
  }

  if (wp === 'wp-bing') {
    target.classList.add('wp-bing');
    if (state.bingImageUrl) {
      applyCoverImage(target, state.bingImageUrl);
    }
    refreshBingDailyImage(false);
    return;
  }

  let assetUrl = getBabelAssetWallpaperUrl(wp);
  if (!assetUrl && state.babelAssetsLoaded && state.babelAssetsWallpapers.length > 0) {
    const fallbackItem = state.babelAssetsWallpapers[0];
    state.settings.wallpaper = `asset:${fallbackItem.id}`;
    assetUrl = resolveBabelAssetImageUrl(fallbackItem, getPreferredBackdropDim());
  }
  if (assetUrl) {
    applyCoverImage(target, assetUrl);
  } else if (!state.babelAssetsLoaded) {
    refreshBabelAssetsWallpapers();
  if (!state.settings.customWallpaper && state.settings.wallpaper === 'wp-bing') {
    refreshBingDailyImage(true);
  }
  }
}

function clampSidebarWidth(w) {
  const maxAllowed = Math.min(540, Math.max(280, Math.floor(window.innerWidth * 0.48)));
  return Math.max(190, Math.min(maxAllowed, Math.round(Number(w) || 270)));
}

function applySidebarWidth(width = state.settings.sidebarWidth) {
  const clamped = clampSidebarWidth(width);
  document.documentElement.style.setProperty('--sidebar-width', `${clamped}px`);
  return clamped;
}

function buildFallbackAvatarSvg(nameOrEmail = '', { from = '#0284c7', to = '#10b981', idSuffix = 'bh' } = {}) {
  const gradId = `bh-av-bg-${idSuffix}`;
  const initial = String(nameOrEmail || '').trim().charAt(0).toUpperCase();
  if (initial && /[A-Z0-9]/.test(initial)) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="38" height="38" style="display:block;width:100%;height:100%;">
      <defs><linearGradient id="${gradId}" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="${from}"/><stop offset="100%" stop-color="${to}"/></linearGradient></defs>
      <rect width="64" height="64" fill="url(#${gradId})"/>
      <text x="32" y="42" text-anchor="middle" fill="#ffffff" font-family="system-ui,sans-serif" font-size="28" font-weight="700">${escapeHtml(initial)}</text>
    </svg>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="38" height="38" style="display:block;width:100%;height:100%;">
    <defs><linearGradient id="${gradId}" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="${from}"/><stop offset="100%" stop-color="${to}"/></linearGradient></defs>
    <rect width="64" height="64" fill="url(#${gradId})"/>
    <circle cx="32" cy="24" r="11" fill="#f8fafc" fill-opacity="0.92"/>
    <path d="M13 56c2-11 10-17 19-17s17 6 19 17" fill="#f8fafc" fill-opacity="0.92"/>
  </svg>`;
}

const SYNC_OVERLAY_ICONS = {
  syncing: `<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>`,
  ok: `<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
  warn: `<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1.2"/><rect x="14" y="5" width="4" height="14" rx="1.2"/></svg>`,
  danger: `<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><line x1="12" y1="6" x2="12" y2="13"/><circle cx="12" cy="17.5" r="1.1" fill="currentColor" stroke="none"/></svg>`
};

function renderSyncAvatar(statusSnapshot = null) {
  const btn = $('btn-sync-avatar');
  const media = $('sync-avatar-media');
  const badge = $('sync-avatar-badge');
  if (!btn || !media || !badge) return;

  const dict = t();
  const prov = state.settings.provider || 'browser';
  const isSyncing = state.syncBusyCount > 0 || state.syncLoading;
  const ready = statusSnapshot ? Boolean(statusSnapshot.ready) : null;
  const browser = detectBrowserInfo(dict);
  const os = detectOsInfo(dict);
  const cloudProfile = getCloudAccountProfile(prov);

  let badgeState = 'danger';
  let statusTitle = dict.syncNow;

  if (prov === 'googleDrive' || prov === 'oneDrive') {
    const isConnected = ready !== null ? ready : Boolean(cloudProfile?.connected);
    badgeState = isConnected ? 'ok' : 'warn';
    const accLabel = cloudProfile?.name || cloudProfile?.knownEmail || getProviderMeta(prov, dict).title;
    statusTitle = isConnected
      ? `${accLabel} (${dict.statusSynced}) — ${dict.syncNow}`
      : `${accLabel} (${dict.statusPending}) — ${dict.syncNow}`;

    media.classList.toggle('is-dimmed', !isConnected);
    if (cloudProfile?.picture) {
      const existingImg = media.querySelector('img');
      if (!existingImg || existingImg.dataset.src !== cloudProfile.picture) {
        media.innerHTML = `<img src="${escapeHtml(cloudProfile.picture)}" data-src="${escapeHtml(cloudProfile.picture)}" referrerpolicy="no-referrer" alt="${escapeHtml(accLabel)}" />`;
        const imgEl = media.querySelector('img');
        if (imgEl) {
          imgEl.onerror = () => {
            media.innerHTML = buildFallbackAvatarSvg(cloudProfile.name || cloudProfile.knownEmail, {
              from: prov === 'oneDrive' ? '#0ea5e9' : '#0284c7',
              to: prov === 'oneDrive' ? '#2563eb' : '#10b981',
              idSuffix: prov
            });
          };
        }
      }
    } else if (isConnected || cloudProfile?.knownEmail || cloudProfile?.name) {
      media.innerHTML = buildFallbackAvatarSvg(cloudProfile?.name || cloudProfile?.knownEmail, {
        from: prov === 'oneDrive' ? '#0ea5e9' : '#0284c7',
        to: prov === 'oneDrive' ? '#2563eb' : '#10b981',
        idSuffix: prov
      });
    } else {
      media.innerHTML = PROVIDER_SVGS[prov] || PROVIDER_SVGS.cloudFallback;
    }
  } else if (prov === 'localFile') {
    media.classList.remove('is-dimmed');
    media.innerHTML = os.svg;
    const isLinked = ready !== null ? ready : Boolean(statusSnapshot?.ready);
    badgeState = isLinked ? 'ok' : 'danger';
    statusTitle = `${dict.providerTitleLocalFile(os.name)} — ${dict.syncNow}`;
  } else {
    media.classList.remove('is-dimmed');
    media.innerHTML = browser.svg;
    badgeState = 'danger';
    statusTitle = `${dict.providerTitleBrowser(browser.name)} — ${dict.syncNow}`;
  }

  btn.classList.toggle('active', Boolean(state.syncOpen));
  btn.classList.toggle('is-syncing', isSyncing);
  btn.classList.toggle('is-ok', !isSyncing && badgeState === 'ok');
  btn.classList.toggle('is-warn', !isSyncing && badgeState === 'warn');
  btn.classList.toggle('is-danger', !isSyncing && badgeState === 'danger');
  btn.title = isSyncing ? dict.syncLoading : statusTitle;

  const effectiveBadge = isSyncing ? 'syncing' : badgeState;
  badge.className = `sync-avatar-badge is-${effectiveBadge}`;
  badge.innerHTML = SYNC_OVERLAY_ICONS[effectiveBadge];
}

async function updateStorageBadge() {
  const dict = t();
  const status = await getStorageStatus(state.settings, dict);
  const pill = $('storage-status-pill');
  const banner = $('storage-alert-banner');
  pill.classList.toggle('danger', status.tone === 'danger');
  pill.classList.toggle('warn', status.tone === 'warn');
  $('storage-status-text').textContent = status.label;

  if (status.banner) {
    $('storage-alert-text').textContent = status.banner;
    banner.classList.toggle('warn', status.tone === 'warn');
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }
  renderSyncAvatar(status);
}

function applyTranslations() {
  const dict = t();
  const resolved = resolveLocale(state.settings.lang);
  document.documentElement.lang = resolved;

  $('brand-title').textContent = dict.appName;
  $('lbl-categories').textContent = dict.categories;
  $('lbl-drop-root').textContent = dict.categoryDropRootHint;
  $('lbl-lang-badge').textContent =
    state.settings.lang === 'auto' ? `AUTO (${resolved.toUpperCase()})` : resolved.toUpperCase();
  $('search-input').placeholder = dict.searchPlaceholder;
  $('mobile-search-input').placeholder = dict.searchPlaceholder;
  $('btn-clear-search').title = dict.clearSearch;
  $('btn-mobile-search-close').title = dict.clearSearch;
  const searchCleanLabel = dict.searchPlaceholder.replace(/\.+$/, '');
  $('btn-mobile-banner-search').title = searchCleanLabel;
  $('btn-mobile-banner-search').setAttribute('aria-label', searchCleanLabel);
  $('fab-mobile-add-link').title = dict.addLink;
  $('fab-mobile-add-link').setAttribute('aria-label', dict.addLink);
  $('lbl-view-tiles').textContent = dict.viewTiles;
  $('lbl-view-list').textContent = dict.viewList;
  $('lbl-view-compact').textContent = dict.viewCompact;
  $('lbl-add-link').textContent = dict.addLink;
  $('fab-mobile-add-cat').title = dict.addCategory;
  $('fab-mobile-add-cat').setAttribute('aria-label', dict.addCategory);
  $('lbl-cat-name').textContent = dict.fieldName;
  $('inp-cat-name').placeholder = dict.catNamePlaceholder;
  $('lbl-cat-parent').textContent = dict.catParentLabel;
  $('btn-cancel-cat').textContent = dict.cancel;
  $('btn-save-cat-modal').textContent = dict.save;

  // Link modal
  $('lbl-field-name').textContent = dict.fieldName;
  $('lbl-field-url').textContent = dict.fieldUrl;
  $('lbl-field-cat').textContent = dict.fieldCategory;
  $('lbl-field-desc').textContent = dict.fieldDesc;
  $('lbl-field-img').textContent = dict.fieldPreviewImg;
  $('lbl-field-pinned').textContent = dict.pinLinkField;
  $('btn-fetch-preview').textContent = dict.fetchPreview;
  $('btn-cancel-link').textContent = dict.cancel;
  $('btn-save-link').textContent = dict.save;

  // Security setup modal
  $('lbl-sec-modal-title').textContent = dict.securityModalTitle;
  $('lbl-sec-modal-desc').textContent = dict.securityModalDesc;
  $('btn-sec-modal-close').textContent = dict.securityModalCloseBtn;
  $('btn-sec-modal-go').textContent = dict.securityModalGoBtn;

  // Settings integrated screens & install pane
  $('lbl-back-sync').textContent = dict.backToSync;
  $('lbl-pane-install-title').textContent = dict.installModalTitle;
  $('lbl-install-desc').textContent = isAndroidDevice() ? dict.installAndDirectDesc : dict.installModalDesc;
  $('lbl-install-win-title').textContent = dict.installWinTitle;
  $('lbl-install-win-sub').textContent = dict.installWinSub;
  $('lbl-install-and-title').textContent = dict.installAndTitle;
  $('lbl-install-and-sub').textContent = dict.installAndSub;
  $('btn-install-win-go').textContent = dict.installWinBtn;
  $('btn-install-and-go').textContent = dict.installAndBtn;
  $('lbl-install-and-note').textContent = dict.installAndNote;
  $('btn-install-copy-url').textContent = dict.installCopyBtn;
  $('lbl-bookmarklet-title').textContent = dict.bookmarkletTitle;
  $('lbl-bookmarklet-desc').textContent = dict.bookmarkletDesc;
  $('lbl-bookmarklet-link').textContent = dict.bookmarkletLinkLabel;
  $('lnk-bookmarklet').setAttribute('title', dict.bookmarkletLinkLabel);
  $('lbl-android-share-title').textContent = dict.androidShareTitle;
  $('lbl-android-share-desc').textContent = dict.androidShareDesc;

  $('lbl-uistyle').textContent = dict.uiStyleLabel;
  $('lbl-settings-viewmode').textContent = dict.viewModeLabel;
  $('lbl-pane-general-title').textContent = dict.sideGeneral;
  $('lbl-pane-storage-title').textContent = dict.sideStorage;
  $('lbl-pane-transfer-title').textContent = dict.sideTransfer;
  $('lbl-pane-security-title').textContent = dict.sideSecurity;
  $('lbl-pane-about-title').textContent = dict.sideAbout;
  $('btn-copy-about').textContent = dict.aboutCopyBtn;
  $('lbl-pane-logout-title').textContent = dict.sideLogout;
  $('lbl-logout-lock-title').textContent = dict.logoutLockTitle;
  $('lbl-logout-lock-desc').textContent = dict.logoutLockDesc;
  $('btn-logout-lock').textContent = dict.logoutLockBtn;
  $('lbl-logout-drive-title').textContent = dict.logoutDriveTitle;
  $('btn-logout-drive').textContent = dict.logoutDriveBtn;
  $('lbl-theme').textContent = dict.themeLabel;
  $('lbl-accent').textContent = dict.accentLabel;
  $('lbl-zoom').textContent = dict.zoomLabel;
  $('btn-zoom-reset').textContent = dict.zoomReset;
  $('lbl-language').textContent = dict.languageLabel;
  $('lbl-wallpaper').textContent = dict.wallpaperLabel;
  $('lbl-provider').textContent = dict.providerLabel;
  $('lbl-storage-conn-title').textContent = dict.storageConnectionTitle;
  $('lbl-storage-hint').textContent = dict.storageHint;
  $('lbl-local-unsupported').textContent = dict.localFileUnsupportedNote;
  $('btn-pick-local-file').textContent = dict.pickLocalFile;
  $('btn-create-local-file').textContent = dict.createLocalFile;
  $('btn-connect-drive').textContent = dict.connectDrive;
  $('btn-disconnect-drive').textContent = dict.disconnectDrive;
  $('btn-transfer-import').textContent = dict.transferModeImport;
  $('btn-transfer-export').textContent = dict.transferModeExport;
  $('lbl-import-format').textContent = dict.importFormatLabel;
  $('lbl-import-expected').textContent = dict.importExpectedTitle;
  $('lbl-import-replace').textContent = dict.importReplaceLabel;
  $('lbl-expected-email').textContent = dict.expectedEmailLabel;
  $('lbl-expected-hint').textContent = dict.expectedEmailHint;
  const bio = getBiometricLabels(dict);
  $('lbl-bio-title').textContent = bio.title;
  $('lbl-bio-desc').textContent = isWebAuthnSupported() ? dict.biometricDesc : dict.biometricUnsupported;
  $('btn-register-bio').textContent = state.settings.webauthnCredId ? dict.biometricRegistered : bio.register;
  $('btn-disable-bio').textContent = dict.biometricDisable;
  $('lbl-pin-title').textContent = dict.pinTitle;
  $('inp-new-pin').placeholder = dict.pinPlaceholder;
  $('btn-set-pin').textContent = dict.pinSet;
  $('btn-clear-pin').textContent = dict.pinClear;

  // Lock screen
  $('lbl-lock-title').textContent = dict.lockTitle;
  $('lbl-lock-subtitle').textContent = dict.lockSubtitle;
  $('lbl-lock-expected').textContent = state.settings.expectedEmail
    ? `${dict.expectedEmailLabel}: ${state.settings.expectedEmail}`
    : '';
  $('lbl-unlock-bio').textContent = bio.unlock;
}

function collapseAllParents() {
  state.collapsedCats.clear();
  const tree = buildCategoryTree(state.data?.categories || []);
  function markParents(nodes) {
    for (const node of nodes) {
      if (node.children.length > 0) {
        state.collapsedCats.add(node.path);
        markParents(node.children);
      }
    }
  }
  markParents(tree);
}

function expandCategoryBranch(targetPath) {
  if (!targetPath) return;
  const tree = buildCategoryTree(state.data?.categories || []);
  function walk(nodes) {
    for (const node of nodes) {
      if (node.children.length > 0) {
        if (node.path === targetPath || isDescendantOrSelf(targetPath, node.path)) {
          state.collapsedCats.delete(node.path);
        } else if (!isDescendantOrSelf(node.path, targetPath)) {
          state.collapsedCats.add(node.path);
        }
        walk(node.children);
      }
    }
  }
  walk(tree);
}

function getRecentLinks() {
  return [...state.data.links]
    .filter((l) => l.lastUsedAt)
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
    .slice(0, RECENT_LIMIT);
}

const SYNC_NAV_ICON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>`;

function getMobileBannerMeta(dict) {
  if (state.syncOpen) {
    return { label: dict.syncViewTitle, icon: SYNC_NAV_ICON };
  }
  const map = {
    recent: { label: dict.navRecentLabel, icon: NAV_ICONS.recent },
    pinned: { label: dict.pinnedCategory, icon: NAV_ICONS.pinned },
    all: { label: dict.allCategories, icon: NAV_ICONS.all },
    categories: { label: dict.categories, icon: NAV_ICONS.categories },
    general: { label: dict.sideGeneral, icon: NAV_ICONS.general },
    storage: { label: dict.sideStorage, icon: NAV_ICONS.storage },
    transfer: { label: dict.sideTransfer, icon: NAV_ICONS.transfer },
    security: { label: dict.sideSecurity, icon: NAV_ICONS.security },
    install: { label: dict.installApp, icon: NAV_ICONS.install },
    about: { label: dict.sideAbout, icon: NAV_ICONS.about },
    logout: { label: dict.sideLogout, icon: NAV_ICONS.logout }
  };
  return map[state.activeSection] || map.recent;
}

function renderMobileScreenBanner(dict = t()) {
  const mobileBanner = $('mobile-screen-banner');
  if (!mobileBanner) return;
  const isPhone = isPhoneViewport();
  const isLinksScreen =
    isPhone &&
    !state.mobileNavOpen &&
    !state.syncOpen &&
    (['recent', 'pinned', 'all'].includes(state.activeSection) ||
      (state.activeSection === 'categories' && !state.mobileCatPickerOpen));
  const isCatsLinks = isLinksScreen && state.activeSection === 'categories';
  const searchActive = isLinksScreen && state.mobileSearchOpen;

  mobileBanner.classList.toggle('hidden', !isPhone || state.mobileNavOpen);
  mobileBanner.classList.toggle('is-clickable', isCatsLinks && !searchActive);
  mobileBanner.classList.toggle('is-search-open', searchActive);
  if (isCatsLinks && !searchActive) {
    mobileBanner.setAttribute('role', 'button');
    mobileBanner.setAttribute('tabindex', '0');
    mobileBanner.setAttribute('aria-label', `${dict.categories}: ${state.selectedCategory || dict.categories}`);
  } else {
    mobileBanner.removeAttribute('role');
    mobileBanner.removeAttribute('tabindex');
    mobileBanner.removeAttribute('aria-label');
  }

  const meta = getMobileBannerMeta(dict);
  const bIcon = $('mobile-screen-banner-icon');
  const bTitle = $('mobile-screen-banner-title');
  const bRight = $('mobile-banner-right');
  const bCat = $('mobile-screen-banner-cat');
  const bSearchBtn = $('btn-mobile-banner-search');
  const bSearchWrap = $('mobile-banner-search-wrap');

  if (bIcon) {
    bIcon.innerHTML = meta.icon;
    bIcon.classList.toggle('hidden', searchActive);
  }
  if (bTitle) {
    bTitle.textContent = meta.label;
    bTitle.classList.toggle('hidden', searchActive);
  }
  if (bRight) {
    bRight.classList.toggle('hidden', searchActive);
  }
  if (bCat) {
    const curCat = state.selectedCategory || '';
    bCat.classList.toggle('hidden', !isCatsLinks || !curCat || searchActive);
    bCat.textContent = curCat;
    bCat.title = curCat;
  }
  if (bSearchBtn) {
    bSearchBtn.classList.toggle('hidden', !isLinksScreen || searchActive);
  }
  if (bSearchWrap) {
    bSearchWrap.classList.toggle('hidden', !searchActive);
  }
}

function renderLeftNavMenu() {
  const dict = t();
  const isPhone = isPhoneViewport();
  const isCollapsed = !isPhone && Boolean(state.settings.navCollapsed);
  const isMenuOpen = isPhone ? Boolean(state.mobileNavOpen) : !isCollapsed;
  const nav = $('left-nav-menu');
  const backdrop = $('mobile-nav-backdrop');
  if (!nav || !backdrop) return;

  nav.classList.toggle('collapsed', isCollapsed);
  nav.classList.toggle('mobile-open', isPhone && state.mobileNavOpen);
  backdrop.classList.add('hidden');
  $('app-body')?.classList.toggle('mobile-menu-open', isPhone && state.mobileNavOpen);

  const menuBtn = $('btn-nav-menu');
  const menuBadge = $('nav-menu-badge');
  if (menuBtn) {
    menuBtn.setAttribute('aria-expanded', isMenuOpen ? 'true' : 'false');
    menuBtn.title = isPhone
      ? (isMenuOpen ? dict.navCloseMenu : dict.navOpenMenu)
      : (isMenuOpen ? dict.navCollapse : dict.navExpand);
  }
  if (menuBadge) {
    menuBadge.textContent = isMenuOpen ? (isPhone ? '✕' : '‹') : '☰';
    menuBadge.classList.toggle('is-open', isMenuOpen);
  }

  renderMobileScreenBanner(dict);

  const recentCount = getRecentLinks().length;
  const pinnedCount = (state.data?.links || []).filter((l) => l.pinned).length;
  const totalCount = state.data?.links?.length || 0;
  const catCount = state.data?.categories?.length || 0;

  const renderBtn = (item, extraClass = '') => {
    const active = !state.syncOpen && state.activeSection === item.id;
    return `
      <button type="button" class="nav-item-btn ${active ? 'active' : ''} ${extraClass}" data-nav-section="${item.id}" title="${escapeHtml(item.label)}">
        <span class="nav-item-icon">${item.icon}</span>
        ${isCollapsed ? '' : `<span class="nav-item-label">${escapeHtml(item.label)}</span>`}
        ${!isCollapsed && typeof item.badge === 'number' ? `<span class="nav-item-badge">${item.badge}</span>` : ''}
      </button>
    `;
  };

  const navItems = [
    { id: 'recent', label: dict.navRecentLabel, icon: NAV_ICONS.recent, badge: recentCount },
    { id: 'pinned', label: dict.pinnedCategory, icon: NAV_ICONS.pinned, badge: pinnedCount },
    { id: 'all', label: dict.allCategories, icon: NAV_ICONS.all, badge: totalCount },
    { id: 'categories', label: dict.categories, icon: NAV_ICONS.categories, badge: catCount }
  ];

  const settingsItems = [
    { id: 'general', label: dict.sideGeneral, icon: NAV_ICONS.general },
    { id: 'storage', label: dict.sideStorage, icon: NAV_ICONS.storage },
    { id: 'transfer', label: dict.sideTransfer, icon: NAV_ICONS.transfer },
    { id: 'security', label: dict.sideSecurity, icon: NAV_ICONS.security },
    { id: 'install', label: dict.installApp, icon: NAV_ICONS.install },
    { id: 'about', label: dict.sideAbout, icon: NAV_ICONS.about }
  ];

  const renderSection = (groupKey, title, items, collapsedFlag) => `
    <div class="nav-section-group" data-nav-group="${groupKey}">
      <button type="button" class="nav-section-toggle" data-toggle-nav-group="${groupKey}" aria-expanded="${!collapsedFlag}" title="${escapeHtml(dict.navToggleSection)}">
        <span>${escapeHtml(title)}</span>
        <span class="nav-section-chev" aria-hidden="true">${collapsedFlag ? '▸' : '▾'}</span>
      </button>
      ${collapsedFlag ? '' : `<div class="nav-section-items">${items.map((it) => renderBtn(it)).join('')}</div>`}
    </div>
  `;

  const sectionsWrap = $('nav-sections-wrap');
  if (sectionsWrap) {
    if (isCollapsed) {
      sectionsWrap.innerHTML = `
        <div class="nav-section-items">
          ${navItems.map((it) => renderBtn(it)).join('')}
        </div>
        <div class="nav-sections-spacer" aria-hidden="true"></div>
        <div class="nav-collapsed-sep" aria-hidden="true"></div>
        <div class="nav-section-items">
          ${settingsItems.map((it) => renderBtn(it)).join('')}
        </div>
      `;
    } else {
      sectionsWrap.innerHTML = `
        ${renderSection('nav', dict.navTitle, navItems, Boolean(state.settings.navGroupCollapsed))}
        <div class="nav-sections-spacer" aria-hidden="true"></div>
        ${renderSection('settings', dict.settingsTitle, settingsItems, Boolean(state.settings.settingsGroupCollapsed))}
      `;
    }
  }

  $('nav-bottom-items').innerHTML = renderBtn(
    { id: 'logout', label: dict.sideLogout, icon: NAV_ICONS.logout },
    'settings-nav-btn-logout'
  );
}

function renderCategories() {
  const dict = t();
  const links = state.data.links;
  state.data.categories = ensureHierarchy(state.data.categories);
  if (!state.selectedCategory || !state.data.categories.includes(state.selectedCategory)) {
    state.selectedCategory = state.data.categories[0] || '';
  }
  const tree = buildCategoryTree(state.data.categories);

  const visibleNodes = [];
  function flattenVisible(nodes) {
    for (const node of nodes) {
      visibleNodes.push(node);
      if (node.children.length > 0 && !state.collapsedCats.has(node.path)) {
        flattenVisible(node.children);
      }
    }
  }
  flattenVisible(tree);

  const treeRows = visibleNodes
    .map((node) => {
      const active = state.selectedCategory === node.path ? 'active' : '';
      const count = links.filter((l) => isDescendantOrSelf(l.category, node.path)).length;
      const hasChildren = node.children.length > 0;
      const isCollapsed = state.collapsedCats.has(node.path);
      const chevron = hasChildren
        ? `<button class="cat-chevron" data-toggle-cat="${escapeHtml(node.path)}" type="button">${isCollapsed ? '▸' : '▾'}</button>`
        : `<span class="cat-spacer"></span>`;

      const canDelete = getRemainingCategoriesForDelete(node.path).length > 0;
      const actions = `<span class="cat-actions-mini">
             <button class="mini-action-btn" data-add-subcat="${escapeHtml(node.path)}" type="button" title="${escapeHtml(dict.addSubcategory)}">+</button>
             <button class="mini-action-btn" data-rename-cat="${escapeHtml(node.path)}" type="button" title="${escapeHtml(dict.renameCategory)}">✎</button>
             ${canDelete ? `<button class="mini-action-btn" data-del-cat="${escapeHtml(node.path)}" type="button" title="${escapeHtml(dict.deleteCategory)}">✕</button>` : '<span class="mini-action-spacer" aria-hidden="true"></span>'}
           </span>`;

      return `
        <div class="cat-btn ${active}" style="--depth: ${node.depth};" draggable="true" data-cat-path="${escapeHtml(node.path)}" data-select-cat="${escapeHtml(node.path)}">
          ${chevron}
          <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; min-width:0; flex:1;" title="${escapeHtml(node.path)}">${escapeHtml(node.leaf)}</span>
          ${actions}
          <span class="cat-count">${count}</span>
        </div>
      `;
    })
    .join('');

  $('sidebar-cats').innerHTML = treeRows;

  $('mobile-cat-picker-list').innerHTML = visibleNodes
    .map((node) => {
      const active = state.selectedCategory === node.path ? 'active' : '';
      const count = links.filter((l) => isDescendantOrSelf(l.category, node.path)).length;
      const hasChildren = node.children.length > 0;
      const isCollapsed = state.collapsedCats.has(node.path);
      const depthCls = node.depth === 0 ? 'is-root' : (node.depth === 1 ? 'is-child' : 'is-deep');
      const chevron = hasChildren
        ? `<button class="cat-chevron mobile-cat-chevron" data-toggle-cat="${escapeHtml(node.path)}" type="button">${isCollapsed ? '▸' : '▾'}</button>`
        : `<span class="mobile-cat-chevron-spacer" aria-hidden="true"></span>`;
      const canDel = getRemainingCategoriesForDelete(node.path).length > 0;
      return `
        <div class="mobile-cat-row ${depthCls} ${active}" style="--depth: ${node.depth};" data-mobile-select-cat="${escapeHtml(node.path)}">
          <span style="display:flex; align-items:center; gap:6px; min-width:0; flex:1;">
            ${chevron}
            <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(node.leaf)}</span>
          </span>
          <span style="display:flex; align-items:center; gap:6px; flex-shrink:0;">
            <button class="mini-action-btn" data-add-subcat="${escapeHtml(node.path)}" type="button" title="${escapeHtml(dict.addSubcategory)}">+</button>
            ${canDel ? `<button class="mini-action-btn" data-del-cat="${escapeHtml(node.path)}" type="button" title="${escapeHtml(dict.deleteCategory)}">✕</button>` : '<span class="mini-action-spacer" aria-hidden="true"></span>'}
            <span class="cat-count">${count}</span>
          </span>
        </div>
      `;
    })
    .join('');

  $('lbl-total-links').textContent = dict.linksCount(links.length);
}

function renderCardActionsHtml(link, dict) {
  const isPinned = Boolean(link.pinned);
  const pinSvg = `<svg width="12" height="12" viewBox="0 0 24 24" fill="${isPinned ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>`;
  const idAttr = escapeHtml(link.id);
  return `
    <button class="card-action-btn ${isPinned ? 'pinned' : ''}" data-pin-link="${idAttr}" type="button" title="${escapeHtml(isPinned ? dict.unpinLink : dict.pinLink)}">${pinSvg}</button>
    <button class="card-action-btn" data-edit-link="${idAttr}" type="button" title="${escapeHtml(dict.editLink)}">✎</button>
    <button class="card-action-btn delete" data-del-link="${idAttr}" type="button" title="${escapeHtml(dict.deleteLink)}">✕</button>
  `;
}

function renderLinks() {
  const dict = t();
  const isPhone = isPhoneViewport();
  const q = (isPhone ? $('mobile-search-input').value : $('search-input').value).trim().toLowerCase();
  $('btn-clear-search').classList.toggle('hidden', $('search-input').value.trim().length === 0);

  const isCatsView = state.activeSection === 'categories';
  const recentLinks = getRecentLinks();
  const pinnedLinks = state.data.links.filter((l) => l.pinned);

  renderMobileScreenBanner(dict);

  ['tiles', 'list', 'compact'].forEach((m) => {
    $(`view-${m}`).classList.toggle('active', state.settings.viewMode === m);
  });
  document.querySelectorAll('[data-set-viewmode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.setViewmode === state.settings.viewMode);
  });

  // Global search applies across ALL links regardless of the selected section
  const baseLinks = q
    ? state.data.links
    : state.activeSection === 'recent'
    ? recentLinks
    : state.activeSection === 'pinned'
    ? pinnedLinks
    : state.activeSection === 'all'
    ? state.data.links
    : state.data.links.filter((l) => matchesCategoryFilter(l.category, state.selectedCategory));

  const filtered = baseLinks.filter((l) => {
    if (!q) return true;
    return (
      l.name.toLowerCase().includes(q) ||
      l.url.toLowerCase().includes(q) ||
      (l.description || '').toLowerCase().includes(q) ||
      (l.category || '').toLowerCase().includes(q)
    );
  });

  const container = $('links-container');
  container.className =
    state.settings.viewMode === 'tiles'
      ? 'links-grid-tiles'
      : state.settings.viewMode === 'list'
      ? 'links-list'
      : 'links-grid-compact';

  if (filtered.length === 0) {
    const msg = q ? dict.emptySearch : state.activeSection === 'pinned' ? dict.emptyPinned : dict.emptyLinks;
    const badge = !q
      ? `<button type="button" class="glass-btn glass-btn-primary empty-state-badge" data-empty-add-link="true">
           <span>+</span>
           <span>${escapeHtml(dict.newLinkBadge)}</span>
         </button>`
      : '';
    container.innerHTML = `<div class="empty-state glass-panel"><span>${escapeHtml(msg)}</span>${badge}</div>`;
    return;
  }

  container.innerHTML = filtered
    .map((l) => {
      const host = getHost(l.url);
      const letter = escapeHtml((l.name || host || '?').charAt(0).toUpperCase());
      const fav = getFaviconUrl(l.url);
      const tint = pickTint(host + l.name);
      const previewBg = l.previewImage
        ? `background-image: url('${escapeHtml(l.previewImage)}'), ${tint};`
        : `background: ${tint};`;
      const actionsHtml = renderCardActionsHtml(l, dict);

      if (state.settings.viewMode === 'compact') {
        return `
          <div class="glass-card compact-card" draggable="true" data-open-link="${escapeHtml(l.id)}">
            <div style="display:flex; align-items:center; gap:8px; min-width:0;">
              <div class="compact-thumb">
                ${fav ? `<img class="favicon-img" draggable="false" src="${escapeHtml(fav)}" alt="" onerror="this.outerHTML='${letter}'" />` : letter}
              </div>
              <div style="min-width:0;">
                <div class="link-title" style="font-size:13px;">${escapeHtml(l.name)}</div>
                <div class="link-desc">${escapeHtml(l.category)}</div>
              </div>
            </div>
            <div class="card-actions">${actionsHtml}</div>
          </div>
        `;
      }

      if (state.settings.viewMode === 'list') {
        return `
          <div class="glass-card list-card" draggable="true" data-open-link="${escapeHtml(l.id)}">
            <div style="display:flex; align-items:center; gap:12px; min-width:0; flex:1;">
              <div class="list-thumb" style="${previewBg}">
                ${l.previewImage ? '' : letter}
              </div>
              <div style="min-width:0; flex:1;">
                <div style="display:flex; align-items:center; gap:8px; min-width:0;">
                  <span class="link-title" style="flex:0 1 auto; min-width:0;">${escapeHtml(l.name)}</span>
                  <span style="font-size:12px; color:var(--text-dim); flex:1 999 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(host)}</span>
                </div>
                <div class="link-desc">${escapeHtml(l.description || l.url)}</div>
              </div>
            </div>
            <div style="display:flex; align-items:center; gap:8px; flex-shrink:0;">
              <span class="cat-badge">${escapeHtml(l.category)}</span>
              ${actionsHtml}
            </div>
          </div>
        `;
      }

      return `
        <article class="glass-card tile-card" draggable="true" data-open-link="${escapeHtml(l.id)}">
          <div class="tile-preview" style="${previewBg}">
            <div class="tile-preview-scrim"></div>
            <div class="tile-top-bar">
              <div class="host-badge">
                ${fav ? `<img class="favicon-img" draggable="false" src="${escapeHtml(fav)}" alt="" onerror="this.style.display='none'" />` : `<span class="letter-avatar">${letter}</span>`}
                <span>${escapeHtml(host)}</span>
              </div>
              <div class="card-actions">${actionsHtml}</div>
            </div>
            ${
              l.previewImage
                ? ''
                : `<div class="tile-wireframe">
                     <div class="wf-bar" style="width:52%;"></div>
                     <div class="wf-bar" style="width:78%; opacity:0.65;"></div>
                     <div class="wf-bar" style="width:40%; opacity:0.5;"></div>
                   </div>`
            }
          </div>
          <div class="tile-body">
            <div class="tile-meta">
              <div class="link-title">${escapeHtml(l.name)}</div>
              <div class="link-desc">${escapeHtml(l.description || host)}</div>
            </div>
            <span class="cat-badge">${escapeHtml(l.category)}</span>
          </div>
        </article>
      `;
    })
    .join('');
}

function renderAll() {
  applyTheme();
  applySidebarWidth();
  applyWallpaper();
  applyTranslations();
  renderCategories();
  renderLeftNavMenu();
  renderLinks();
  updateMainViewVisibility();
  if (isSettingsSection()) {
    renderSettingsView();
  }
  updateStorageBadge();
}

async function openLink(id) {
  const link = state.data.links.find((l) => l.id === id);
  if (!link) return;
  link.lastUsedAt = Date.now();
  window.open(link.url, '_blank', 'noopener,noreferrer');
  renderCategories();
  renderLeftNavMenu();
  if (state.activeSection === 'recent') {
    renderLinks();
  }
  await persistData();
}

function renderGlassDropdown(containerId, ddId, options, currentVal) {
  const host = $(containerId);
  if (!host) return;
  const current = options.find((o) => o.value === currentVal) || options[0] || { label: '' };
  const isOpen = state.openDropdown === ddId;
  host.innerHTML = `
    <button type="button" class="glass-dd-btn" data-dd-toggle="${escapeHtml(ddId)}">
      <span style="display:inline-flex; align-items:center; gap:8px; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${current.iconSvg || ''}<span>${escapeHtml(current.label)}</span></span>
      <span style="opacity:0.75; font-size:12px;">▾</span>
    </button>
    ${
      isOpen
        ? `<div class="glass-dd-menu">
            ${options
              .map(
                (o) => `
              <button type="button" class="glass-dd-item ${o.value === currentVal ? 'active' : ''}" data-dd-pick="${escapeHtml(ddId)}" data-dd-val="${escapeHtml(o.value)}">
                <span style="display:inline-flex; align-items:center; gap:8px; min-width:0;">${o.iconSvg || ''}<span>${escapeHtml(o.label)}</span></span>
                <span>${o.value === currentVal ? '✓' : ''}</span>
              </button>
            `
              )
              .join('')}
          </div>`
        : ''
    }
  `;
}

function renderCatParentDropdown() {
  const dict = t();
  const options = [
    { value: '', label: dict.catParentRoot },
    ...ensureHierarchy(state.data?.categories || []).map((c) => ({ value: c, label: c }))
  ];
  if (state.modalCatParent && !options.some((o) => o.value === state.modalCatParent)) {
    state.modalCatParent = '';
  }
  renderGlassDropdown('dd-cat-parent', 'catParent', options, state.modalCatParent || '');
}

function openCatModal(parentPath = '', opts = {}) {
  const dict = t();
  state.modalCatParent = parentPath || '';
  state.openDropdown = null;
  $('lbl-cat-modal-title').textContent = state.modalCatParent ? dict.addSubcategory : dict.addCategory;
  $('inp-cat-name').value = '';
  renderCatParentDropdown();
  $('cat-modal').classList.remove('hidden');
  if (!opts.fromHistory) {
    commitHistoryState('modal:cat');
    $('inp-cat-name').focus();
  }
}

function closeCatModal(opts = {}) {
  if (state.openDropdown === 'catParent') state.openDropdown = null;
  $('cat-modal').classList.add('hidden');
  if (!opts.fromPopstate) popBrowserToken('modal:cat');
}

async function handleSaveCatModal(e) {
  e.preventDefault();
  const name = $('inp-cat-name').value.trim();
  if (!name) return;
  const parentPath = state.modalCatParent || '';
  closeCatModal();
  await addCategory(name, parentPath);
}

function renderLinkCategoryDropdown() {
  const options = state.data.categories.map((c) => ({ value: c, label: c }));
  if (!state.data.categories.includes(state.modalLinkCategory)) {
    state.modalLinkCategory = state.data.categories[0] || t().generalCategory;
  }
  renderGlassDropdown('dd-link-cat', 'linkCat', options, state.modalLinkCategory);
}

function openLinkModal(linkId = null, opts = {}) {
  const dict = t();
  state.editingLinkId = linkId;
  state.openDropdown = null;

  if (linkId) {
    const link = state.data.links.find((l) => l.id === linkId);
    if (!link) return;
    $('link-modal-title').textContent = dict.modalEditLink;
    $('inp-link-name').value = link.name;
    $('inp-link-url').value = link.url;
    $('inp-link-desc').value = link.description || '';
    $('inp-link-img').value = link.previewImage || '';
    $('chk-link-pinned').checked = Boolean(link.pinned);
    state.modalLinkCategory = state.data.categories.includes(link.category)
      ? link.category
      : state.data.categories[0];
  } else {
    const prefillUrl = opts.prefillUrl ? normalizeUrl(opts.prefillUrl) : '';
    const prefillTitle = (opts.prefillTitle || '').trim();
    $('link-modal-title').textContent = dict.modalAddLink;
    $('inp-link-name').value = prefillTitle || (prefillUrl ? getHost(prefillUrl) : '');
    $('inp-link-url').value = prefillUrl;
    $('inp-link-desc').value = '';
    $('inp-link-img').value = '';
    $('chk-link-pinned').checked = state.activeSection === 'pinned';
    state.modalLinkCategory =
      state.activeSection === 'categories' &&
      state.selectedCategory &&
      state.data.categories.includes(state.selectedCategory)
        ? state.selectedCategory
        : state.data.categories[0];

    if (prefillUrl) {
      fetchLinkPreview(prefillUrl).then((meta) => {
        if (!meta || $('link-modal').classList.contains('hidden')) return;
        if (normalizeUrl($('inp-link-url').value) !== prefillUrl) return;
        if (meta.title && !$('inp-link-name').value.trim()) {
          $('inp-link-name').value = meta.title;
        }
        if (meta.description && !$('inp-link-desc').value.trim()) {
          $('inp-link-desc').value = meta.description;
        }
        if (meta.image && !$('inp-link-img').value.trim()) {
          $('inp-link-img').value = meta.image;
        }
      });
    }
  }

  renderLinkCategoryDropdown();
  $('link-modal').classList.remove('hidden');
  if (!opts.fromHistory) {
    commitHistoryState('modal:link');
    $('inp-link-name').focus();
  }
}

function closeLinkModal(opts = {}) {
  state.editingLinkId = null;
  if (state.openDropdown === 'linkCat') state.openDropdown = null;
  $('link-modal').classList.add('hidden');
  if (!opts.fromPopstate) popBrowserToken('modal:link');
}

function openSecuritySetupModal(opts = {}) {
  $('security-setup-modal').classList.remove('hidden');
  if (!opts.fromHistory) {
    commitHistoryState('modal:sec');
    $('btn-sec-modal-go').focus();
  }
}

function closeSecuritySetupModal(opts = {}) {
  $('security-setup-modal').classList.add('hidden');
  if (!opts.fromPopstate) popBrowserToken('modal:sec');
}

function getInstallAppUrl() {
  return `${window.location.origin}${window.location.pathname}`;
}

function buildBookmarkletHref() {
  const base = getInstallAppUrl().replace(/'/g, '%27');
  return `javascript:void(window.open('${base}?add=1&url='+encodeURIComponent(location.href)+'&title='+encodeURIComponent(document.title),'babelhub_add','width=540,height=720,resizable=yes,scrollbars=yes'))`;
}

function extractQuickAddFromLocation() {
  try {
    const current = new URL(window.location.href);
    const params = current.searchParams;
    const hasAddFlag = params.get('add') === '1';
    const rawUrl = params.get('url') || '';
    const rawText = params.get('text') || '';
    let candidate = rawUrl.trim();
    let matchedRaw = '';
    if (!candidate && rawText) {
      const match = rawText.match(/https?:\/\/[^\s]+/i);
      if (match) {
        matchedRaw = match[0];
        candidate = matchedRaw.replace(/[).,;!?]+$/, '');
      }
    }
    if (!hasAddFlag && !candidate) return null;

    let validUrl = '';
    if (candidate) {
      try {
        const parsed = new URL(normalizeUrl(candidate));
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          validUrl = parsed.toString();
        }
      } catch {
        validUrl = '';
      }
    }
    let prefillTitle = (params.get('title') || '').trim();
    if (!prefillTitle && rawText && matchedRaw) {
      prefillTitle = rawText
        .replace(matchedRaw, '')
        .replace(/^[\s\-–:|]+|[\s\-–:|]+$/g, '')
        .trim();
    }
    ['add', 'url', 'title', 'text', 'popup'].forEach((k) => params.delete(k));
    const cleanSearch = params.toString();
    const cleanUrl = `${current.pathname}${cleanSearch ? `?${cleanSearch}` : ''}${current.hash}`;
    history.replaceState(null, '', cleanUrl);
    if (!validUrl && !prefillTitle) return null;
    return { prefillUrl: validUrl, prefillTitle };
  } catch {
    return null;
  }
}

function openPendingQuickAdd() {
  if (!state.pendingQuickAdd || state.locked) return;
  const pending = state.pendingQuickAdd;
  state.pendingQuickAdd = null;
  openLinkModal(null, pending);
}

function renderInstallPane() {
  const dict = t();
  const androidOnly = isAndroidDevice();
  const target = androidOnly ? 'android' : state.installTarget === 'android' ? 'android' : 'windows';
  $('install-target-grid').classList.toggle('hidden', androidOnly);
  $('lbl-install-desc').textContent = androidOnly ? dict.installAndDirectDesc : dict.installModalDesc;
  $('btn-install-target-win').classList.toggle('active', target === 'windows');
  $('btn-install-target-and').classList.toggle('active', target === 'android');
  $('install-pane-windows').classList.toggle('hidden', target !== 'windows');
  $('install-pane-android').classList.toggle('hidden', target !== 'android');
  $('install-pane-bookmarklet').classList.toggle('hidden', target !== 'windows');
  $('install-pane-android-share').classList.toggle('hidden', target !== 'android');

  const hasPrompt = Boolean(state.deferredInstallPrompt);
  $('lbl-install-win-note').textContent = hasPrompt ? dict.installWinReadyNote : dict.installWinManualNote;
  $('btn-install-win-go').disabled = !hasPrompt;
  $('btn-install-win-go').classList.toggle('hidden', !hasPrompt);
  $('btn-install-and-go').disabled = !hasPrompt;
  $('btn-install-and-go').classList.toggle('hidden', !(target === 'android' && hasPrompt));

  if (target === 'android') {
    const url = getInstallAppUrl();
    const box = $('install-qr-box');
    if (box.dataset.qrUrl !== url) {
      box.innerHTML = renderQrSvg(url, 196);
      box.dataset.qrUrl = url;
    }
  }
  $('lnk-bookmarklet').setAttribute('href', buildBookmarkletHref());
}

async function handleFetchPreview() {
  const dict = t();
  const url = normalizeUrl($('inp-link-url').value);
  if (!url) return;
  $('inp-link-url').value = url;

  const btn = $('btn-fetch-preview');
  btn.disabled = true;
  btn.textContent = dict.fetchingPreview;

  const meta = await fetchLinkPreview(url);
  btn.disabled = false;
  btn.textContent = dict.fetchPreview;

  if (!meta) {
    showToast(dict.previewFailed);
    return;
  }
  if (meta.title && !$('inp-link-name').value.trim()) {
    $('inp-link-name').value = meta.title;
  }
  if (meta.description) {
    $('inp-link-desc').value = meta.description;
  }
  if (meta.image) {
    $('inp-link-img').value = meta.image;
  }
  showToast(dict.previewFetched);
}

async function handleSaveLink(event) {
  event.preventDefault();
  const name = $('inp-link-name').value.trim();
  const url = normalizeUrl($('inp-link-url').value);
  const category = state.modalLinkCategory || state.data.categories[0] || t().generalCategory;
  let description = $('inp-link-desc').value.trim();
  let previewImage = $('inp-link-img').value.trim();

  if (!name || !url) return;

  // Auto-fetch preview on new links or URL changes when empty (always enabled)
  if (!previewImage && !description) {
    const meta = await fetchLinkPreview(url);
    if (meta) {
      description = meta.description || description;
      previewImage = meta.image || previewImage;
    }
  }

  const pinned = Boolean($('chk-link-pinned').checked);

  if (state.editingLinkId) {
    const link = state.data.links.find((l) => l.id === state.editingLinkId);
    if (link) {
      link.name = name;
      link.url = url;
      link.category = category;
      link.description = description;
      link.previewImage = previewImage;
      link.pinned = pinned;
    }
  } else {
    state.data.links.unshift({
      id: 'lnk-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      name,
      url,
      category,
      description,
      previewImage,
      pinned,
      lastUsedAt: Date.now()
    });
  }

  closeLinkModal();
  renderAll();
  await persistData();
}

async function togglePinLink(id) {
  const link = state.data.links.find((l) => l.id === id);
  if (!link) return;
  const dict = t();
  link.pinned = !link.pinned;
  renderAll();
  showToast(link.pinned ? dict.linkPinnedToast(link.name) : dict.linkUnpinnedToast(link.name));
  await persistData();
}

async function deleteLink(id) {
  const link = state.data.links.find((l) => l.id === id);
  if (!link) return;
  if (!confirm(t().deleteLinkConfirm(link.name))) return;
  state.data.links = state.data.links.filter((l) => l.id !== id);
  renderAll();
  await persistData();
}

async function addCategory(name, parentPath = '') {
  const leaf = String(name || '').replace(/\s+\/\s+/g, ' - ').trim();
  if (!leaf) return;
  const fullPath = parentPath ? normalizeCategoryPath(`${parentPath} / ${leaf}`) : leaf;
  state.data.categories = ensureHierarchy([...state.data.categories, fullPath]);
  if (parentPath) expandCategoryBranch(parentPath);
  state.selectedCategory = fullPath;
  state.activeSection = 'categories';
  renderAll();
  await persistData();
}

async function renameCategory(oldPath) {
  const dict = t();
  const currentLeaf = getCategoryLeaf(oldPath);
  const next = prompt(dict.renameCategory, currentLeaf);
  if (!next) return;
  const res = renameCategoryPath(state.data, oldPath, next);
  if (!res.renamed) {
    if (res.reason === 'duplicate') showToast(dict.categoryDuplicate);
    return;
  }
  if (state.selectedCategory === oldPath || isDescendantOrSelf(state.selectedCategory, oldPath)) {
    state.selectedCategory = res.newPath;
  }
  renderAll();
  await persistData();
}

function getRemainingCategoriesForDelete(catPath) {
  return ensureHierarchy(state.data?.categories || []).filter(
    (c) => !isDescendantOrSelf(c, catPath)
  );
}

function renderDeleteCatTargetDropdown(remaining) {
  const options = remaining.map((c) => ({ value: c, label: c }));
  if (!remaining.includes(state.delCatTarget)) {
    const dict = t();
    state.delCatTarget = remaining.includes(dict.generalCategory)
      ? dict.generalCategory
      : remaining[0] || '';
  }
  renderGlassDropdown('dd-del-cat-target', 'delCatTarget', options, state.delCatTarget);
}

function renderDeleteCatModal() {
  if (!state.delCatPath) return;
  const dict = t();
  const remaining = getRemainingCategoriesForDelete(state.delCatPath);
  const affectedCount = state.data.links.filter((l) =>
    isDescendantOrSelf(l.category, state.delCatPath)
  ).length;

  $('lbl-del-cat-title').textContent = dict.deleteCategoryTitle;
  $('lbl-del-cat-summary').textContent =
    affectedCount > 0
      ? dict.deleteCategorySummaryLinks(state.delCatPath, affectedCount)
      : dict.deleteCategorySummaryEmpty(state.delCatPath);
  $('btn-del-cat-cancel').textContent = dict.cancel;
  $('btn-del-cat-confirm').textContent = dict.deleteCategoryConfirm;

  const optBox = $('del-cat-options-box');
  optBox.classList.toggle('hidden', affectedCount === 0);

  if (affectedCount > 0) {
    const isMove = state.delCatMode !== 'delete';
    $('lbl-del-opt-move').textContent = dict.deleteCategoryMoveOption;
    $('lbl-del-cat-target').textContent = dict.deleteCategoryTargetLabel;
    $('lbl-del-opt-delete').textContent = dict.deleteCategoryDeleteOption;
    $('lbl-del-opt-delete-warn').textContent = dict.deleteCategoryDeleteWarn(affectedCount);

    $('del-opt-move-card').classList.toggle('active', isMove);
    $('del-opt-delete-card').classList.toggle('active', !isMove);
    $('del-cat-target-wrap').classList.toggle('disabled', !isMove);
    renderDeleteCatTargetDropdown(remaining);
  }
}

function openDeleteCatModal(catPath, opts = {}) {
  const remaining = getRemainingCategoriesForDelete(catPath);
  if (remaining.length === 0) return;
  const dict = t();
  const parent = getCategoryParent(catPath);
  state.delCatPath = catPath;
  state.delCatMode = 'move';
  state.delCatTarget =
    parent && remaining.includes(parent)
      ? parent
      : remaining.includes(dict.generalCategory)
      ? dict.generalCategory
      : remaining[0];
  state.openDropdown = null;
  renderDeleteCatModal();
  $('delete-cat-modal').classList.remove('hidden');
  if (!opts.fromHistory) {
    commitHistoryState('modal:delCat');
  }
}

function closeDeleteCatModal(opts = {}) {
  state.delCatPath = null;
  if (state.openDropdown === 'delCatTarget') state.openDropdown = null;
  $('delete-cat-modal').classList.add('hidden');
  if (!opts.fromPopstate) popBrowserToken('modal:delCat');
}

async function confirmDeleteCategory() {
  const catPath = state.delCatPath;
  if (!catPath) return;
  const dict = t();
  const remaining = getRemainingCategoriesForDelete(catPath);
  if (remaining.length === 0) return;

  const affectedCount = state.data.links.filter((l) =>
    isDescendantOrSelf(l.category, catPath)
  ).length;
  const mode = affectedCount > 0 && state.delCatMode === 'delete' ? 'delete' : 'move';
  const target = remaining.includes(state.delCatTarget) ? state.delCatTarget : remaining[0];

  deleteCategoryPath(state.data, catPath, dict.generalCategory, {
    mode,
    destination: target
  });

  if (state.selectedCategory === catPath || isDescendantOrSelf(state.selectedCategory, catPath)) {
    state.selectedCategory = mode === 'move' ? target : state.data.categories[0] || '';
  }

  closeDeleteCatModal();
  renderAll();
  await persistData();

  if (affectedCount === 0) showToast(dict.deleteCategoryEmptyToast(catPath));
  else if (mode === 'delete') showToast(dict.deleteCategoryDeletedToast(catPath, affectedCount));
  else showToast(dict.deleteCategoryMovedToast(catPath, affectedCount, target));
}

function getFormatIconSvg(fmt, size = 16) {
  if (fmt === 'csv') {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#34d399" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><rect x="8" y="12" width="8" height="6" rx="1"/><line x1="8" y1="15" x2="16" y2="15"/><line x1="12" y1="12" x2="12" y2="18"/></svg>`;
  }
  if (fmt === 'json') {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#fbbf24" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M10 12c-1 0-1.2.6-1.2 1.3 0 .8-.3 1.4-.8 1.7.5.3.8.9.8 1.7 0 .7.2 1.3 1.2 1.3"/><path d="M14 12c1 0 1.2.6 1.2 1.3 0 .8.3 1.4.8 1.7-.5.3-.8.9-.8 1.7 0 .7-.2 1.3-1.2 1.3"/></svg>`;
  }
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>`;
}

function renderTransferPane() {
  const dict = t();
  const fmt = state.transferFormat;
  const info = dict.importFormats[fmt];
  const isImport = state.transferMode === 'import';

  $('btn-transfer-import').classList.toggle('active', isImport);
  $('btn-transfer-export').classList.toggle('active', !isImport);

  document.querySelectorAll('[data-transfer-fmt]').forEach((btn) => {
    const f = btn.dataset.transferFmt;
    btn.classList.toggle('active', f === fmt);
    btn.innerHTML = `${getFormatIconSvg(f, 16)}<span>${f.toUpperCase()}</span>`;
  });

  $('transfer-fmt-icon').innerHTML = getFormatIconSvg(fmt, 20);
  $('lbl-import-fmt-title').textContent = info.title;
  $('lbl-import-fmt-desc').textContent = info.desc;
  $('pre-import-example').textContent = info.example;

  $('wrap-import-replace').classList.toggle('hidden', !isImport);
  $('btn-transfer-export-action').classList.toggle('hidden', isImport);
  $('lbl-transfer-import-wrap').classList.toggle('hidden', !isImport);

  if (isImport) {
    $('lbl-import-choose').textContent = dict.importChooseFile(fmt);
    const acceptMap = {
      json: '.json,application/json',
      csv: '.csv,text/csv',
      txt: '.txt,text/plain'
    };
    $('inp-import-file').accept = acceptMap[fmt] || '.json,.csv,.txt';
  } else {
    $('btn-transfer-export-action').textContent = dict.exportAction(fmt);
  }
}

function detectBrowserInfo(dict) {
  const ua = navigator.userAgent || '';
  if (/Edg\//i.test(ua)) {
    return {
      name: 'Edge',
      svg: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M20.5 13.5c0 4.4-3.8 8-8.5 8-4.7 0-8.5-3.6-8.5-8 0-4.9 4.2-9 9.5-9 3.6 0 6.8 2 8.2 5-.9-1.2-2.7-2-4.7-2-3 0-5.4 2-5.4 4.5 0 2.1 1.7 3.8 4 4.3-1.4-.5-2.3-1.6-2.3-2.9 0-1.6 1.4-2.9 3.2-2.9 2.4 0 4.5 1.3 4.5 3z" fill="#38bdf8"/></svg>'
    };
  }
  if (/OPR\/|Opera/i.test(ua)) {
    return {
      name: 'Opera',
      svg: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><ellipse cx="12" cy="12" rx="8" ry="9.5" stroke="#fb7185" stroke-width="3.2"/></svg>'
    };
  }
  if (/Firefox\//i.test(ua)) {
    return {
      name: 'Firefox',
      svg: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="8.5" fill="#6366f1"/><path d="M18 7.5c1 2.2.8 5.2-.8 7.4-2 2.8-5.8 3.6-8.8 2.1-2.5-1.2-4-4-3.6-6.8.5 1.8 1.9 3.1 3.7 3.4 2.3.4 4.4-1.2 4.8-3.4.3-1.7-.4-3.3-1.6-4.3 2.4-.2 4.9.4 6.3 1.6z" fill="#fb923c"/></svg>'
    };
  }
  if (/Chrome\/|CriOS\//i.test(ua)) {
    return {
      name: 'Chrome',
      svg: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M12 3a9 9 0 0 1 7.8 4.5H12a4.5 4.5 0 0 0-3.9 2.25L4.2 7.5A9 9 0 0 1 12 3z" fill="#ef4444"/><path d="M4.2 7.5 8.1 9.75A4.5 4.5 0 0 0 12 16.5l-3.9 3.9A9 9 0 0 1 4.2 7.5z" fill="#22c55e"/><path d="M19.8 7.5A9 9 0 0 1 8.1 20.4L12 16.5a4.5 4.5 0 0 0 0-9h7.8z" fill="#facc15"/><circle cx="12" cy="12" r="3.4" fill="#38bdf8" stroke="#fff" stroke-width="1.2"/></svg>'
    };
  }
  if (/Safari\//i.test(ua)) {
    return {
      name: 'Safari',
      svg: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" fill="#0ea5e9"/><polygon points="15.5,8.5 13,13 8.5,15.5 11,11" fill="#fff"/></svg>'
    };
  }
  return {
    name: dict.providerBrowserGeneric,
    svg: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>'
  };
}

function detectOsInfo(dict) {
  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) {
    return {
      name: 'Android',
      svg: '<svg width="20" height="20" viewBox="0 0 24 24" fill="#34d399"><path d="M7.5 9.5A4.5 4.5 0 0 1 12 5a4.5 4.5 0 0 1 4.5 4.5V10h-9v-.5zm1.3-5L7.6 3.2a.5.5 0 1 1 .7-.7l1.3 1.4A4.7 4.7 0 0 1 12 3.5c.9 0 1.7.2 2.4.4l1.3-1.4a.5.5 0 1 1 .7.7l-1.2 1.3A4.8 4.8 0 0 1 17.5 9v1.5H6.5V9c0-1.9.9-3.5 2.3-4.5zM10 7.7a.7.7 0 1 0 0 1.4.7.7 0 0 0 0-1.4zm4 0a.7.7 0 1 0 0 1.4.7.7 0 0 0 0-1.4zM6.5 11.5h11V17a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 17v-5.5z"/></svg>'
    };
  }
  if (/Win/i.test(ua)) {
    return {
      name: 'Windows',
      svg: '<svg width="20" height="20" viewBox="0 0 24 24" fill="#38bdf8"><path d="M3 5.5 10.8 4.4v7H3v-5.9zm8.8-1.2L21 3v8.4h-9.2V4.3zM3 12.6h7.8v7L3 18.5v-5.9zm8.8 0H21V21l-9.2-1.3v-7.1z"/></svg>'
    };
  }
  if (/Mac|iPhone|iPad|iPod/i.test(ua)) {
    return {
      name: 'Apple',
      svg: '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M16.4 12.7c0-2 1.6-3 1.7-3.1-1-1.4-2.4-1.6-2.9-1.6-1.2-.1-2.4.7-3 .7-.7 0-1.6-.7-2.7-.7-1.4 0-2.7.8-3.4 2-1.5 2.5-.4 6.2 1 8.2.7 1 1.5 2.1 2.6 2 1 0 1.4-.7 2.7-.7 1.2 0 1.6.7 2.7.7 1.1 0 1.8-1 2.5-2 .8-1.2 1.1-2.3 1.1-2.4 0 0-2.3-.9-2.3-3.1zM14.4 6.5c.6-.7 1-1.7.9-2.7-.9 0-1.9.6-2.5 1.3-.5.6-1 1.6-.9 2.6 1 .1 2-.5 2.5-1.2z"/></svg>'
    };
  }
  return {
    name: dict.providerDeviceGeneric,
    svg: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>'
  };
}

const PROVIDER_SVGS = {
  googleDrive:
    '<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M8.5 4h7l5 8.5h-7L8.5 4z" fill="#facc15"/><path d="M3.5 12.5 8.5 4l3.5 6-5 8.5-3.5-6z" fill="#22c55e"/><path d="M7 18.5h13.5l-3.5-6H10.5L7 18.5z" fill="#3b82f6"/></svg>',
  oneDrive:
    '<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M9.5 18H18a3.5 3.5 0 0 0 .5-6.96A5 5 0 0 0 9 9.5a4.5 4.5 0 0 0 .5 8.5z" fill="#38bdf8"/><path d="M7 18h8.5a3 3 0 0 0 0-6h-.4A4.5 4.5 0 0 0 6.5 13 2.5 2.5 0 0 0 7 18z" fill="#0284c7" opacity="0.85"/></svg>',
  cloudFallback:
    '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#f87171" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22.61 16.95A5 5 0 0 0 18 10h-1.26a8 8 0 0 0-7.05-6M5 5a8 8 0 0 0 4 15h9a5 5 0 0 0 1.7-.3"/><line x1="1" y1="1" x2="23" y2="23"/></svg>'
};

function getProviderMeta(providerId, dict) {
  if (providerId === 'localFile') {
    const os = detectOsInfo(dict);
    return { title: dict.providerTitleLocalFile(os.name), svg: os.svg };
  }
  if (providerId === 'googleDrive') {
    return { title: 'Google Drive', svg: PROVIDER_SVGS.googleDrive };
  }
  if (providerId === 'oneDrive') {
    return { title: 'Microsoft OneDrive', svg: PROVIDER_SVGS.oneDrive };
  }
  return { title: 'Cloud Drive', svg: PROVIDER_SVGS.cloudFallback };
}

function renderProviderBadges() {
  const dict = t();
  const host = $('provider-badges-grid');
  if (!host) return;

  const browser = detectBrowserInfo(dict);
  const os = detectOsInfo(dict);
  const current = state.settings.provider || 'browser';

  const cards = [
    {
      id: 'browser',
      title: dict.providerTitleBrowser(browser.name),
      sub: dict.providerSubBrowser,
      tone: 'danger',
      svg: browser.svg
    },
    {
      id: 'localFile',
      title: dict.providerTitleLocalFile(os.name),
      sub: dict.providerSubLocal,
      tone: 'danger',
      svg: os.svg
    },
    {
      id: 'googleDrive',
      title: 'Google Drive',
      sub: dict.providerSubDrive,
      tone: 'ok',
      svg: PROVIDER_SVGS.googleDrive
    },
    {
      id: 'oneDrive',
      title: 'Microsoft OneDrive',
      sub: dict.providerSubOneDrive,
      tone: 'ok',
      svg: PROVIDER_SVGS.oneDrive
    }
  ];

  host.innerHTML = cards
    .map((c) => {
      const isActive = current === c.id;
      return `
        <button type="button" class="provider-badge-card ${c.tone} ${isActive ? 'active' : ''}" data-set-provider="${c.id}">
          <div class="provider-badge-icon">${c.svg}</div>
          <div class="provider-badge-meta">
            <div class="provider-badge-title">${escapeHtml(c.title)}</div>
            <div class="provider-badge-sub">${escapeHtml(c.sub)}</div>
          </div>
          ${isActive ? `<span class="provider-badge-check ${c.tone}">✓</span>` : ''}
        </button>
      `;
    })
    .join('');
}

function renderSettingsDropdowns() {
  const dict = t();
  const detected = resolveLocale('auto');

  renderGlassDropdown(
    'dd-lang',
    'lang',
    [
      { value: 'auto', label: dict.languageAuto(detected) },
      ...Object.values(LOCALES).map((loc) => ({ value: loc.code, label: loc.label }))
    ],
    state.settings.lang || 'auto'
  );
}

function renderAppearanceTileBtn({ active, dataAttr, dataVal, iconSvg, label, title }) {
  return `
    <button type="button" class="appearance-tile-btn ${active ? 'active' : ''}" data-${dataAttr}="${escapeHtml(dataVal)}"${title ? ` title="${escapeHtml(title)}"` : ''}>
      ${iconSvg}
      <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:100%;">${escapeHtml(label)}</span>
    </button>
  `;
}

function renderSettingsView() {
  const dict = t();
  renderSettingsDropdowns();
  renderProviderBadges();

  const curUiStyle = state.settings.uiStyle === 'classic' ? 'classic' : 'modern';
  $('gen-uistyle-rows').innerHTML = [
    { id: 'modern', label: dict.uiStyleModern, icon: UI_STYLE_ICONS.modern },
    { id: 'classic', label: dict.uiStyleClassic, icon: UI_STYLE_ICONS.classic }
  ]
    .map((s) =>
      renderAppearanceTileBtn({
        active: curUiStyle === s.id,
        dataAttr: 'set-uistyle',
        dataVal: s.id,
        iconSvg: s.icon,
        label: s.label
      })
    )
    .join('');

  const curTheme = state.settings.theme || 'auto';
  const resolvedTheme = resolveTheme('auto');
  $('gen-theme-rows').innerHTML = [
    { id: 'auto', label: dict.themeAutoShort, icon: THEME_ICONS.auto, title: dict.themeAuto(resolvedTheme) },
    { id: 'light', label: dict.themeLight, icon: THEME_ICONS.light },
    { id: 'dark', label: dict.themeDark, icon: THEME_ICONS.dark }
  ]
    .map((th) =>
      renderAppearanceTileBtn({
        active: curTheme === th.id,
        dataAttr: 'set-theme',
        dataVal: th.id,
        iconSvg: th.icon,
        label: th.label,
        title: th.title
      })
    )
    .join('');

  $('gen-viewmode-rows').innerHTML = [
    { id: 'tiles', label: dict.viewTiles, icon: VIEWMODE_ICONS.tiles },
    { id: 'list', label: dict.viewList, icon: VIEWMODE_ICONS.list },
    { id: 'compact', label: dict.viewCompact, icon: VIEWMODE_ICONS.compact }
  ]
    .map((m) =>
      renderAppearanceTileBtn({
        active: state.settings.viewMode === m.id,
        dataAttr: 'set-viewmode',
        dataVal: m.id,
        iconSvg: m.icon,
        label: m.label
      })
    )
    .join('');

  const curAccent = state.settings.accent || 'violet';
  $('gen-accent-bar').innerHTML = Object.entries(ACCENT_PRESETS)
    .map(([key, cfg]) => `
      <button type="button" class="accent-swatch-btn ${curAccent === key ? 'active' : ''}" data-set-accent="${key}" style="background:${cfg.hex};" title="${key}"></button>
    `)
    .join('');

  $('lbl-zoom-val').textContent = `${Math.max(85, Math.min(120, Number(state.settings.uiZoom) || 100))} %`;

  const activeWp = normalizeWallpaperId(state.settings.wallpaper);

  const assetTiles = state.babelAssetsWallpapers.map((item) => {
    const wpId = `asset:${item.id}`;
    const active = !state.settings.customWallpaper && activeWp === wpId ? 'active' : '';
    const thumbUrl = resolveBabelAssetImageUrl(item, 'thumbnail');
    const aspectRatio = resolveBabelAssetAspectRatio(item);
    const thumbStyleParts = [];
    if (thumbUrl) thumbStyleParts.push(`background-image: url('${escapeHtml(thumbUrl)}')`);
    if (aspectRatio) thumbStyleParts.push(`aspect-ratio: ${escapeHtml(aspectRatio)}`);
    const thumbStyle = thumbStyleParts.length ? `style="${thumbStyleParts.join('; ')};"` : '';
    return `
      <button class="wp-card ${active}" data-set-wp="${escapeHtml(wpId)}" type="button">
        <div class="wp-card-thumb" ${thumbStyle}></div>
        <div class="wp-card-cap">${escapeHtml(getBabelAssetLabel(item, dict))}</div>
      </button>
    `;
  }).join('');

  const bingActive = !state.settings.customWallpaper && activeWp === 'wp-bing' ? 'active' : '';
  const bingStyle = state.bingImageUrl
    ? `style="background-image: url('${escapeHtml(state.bingImageUrl)}');"`
    : '';
  const bingTile = `
    <button class="wp-card ${bingActive}" data-set-wp="wp-bing" type="button">
      <div class="wp-card-thumb wp-bing" ${bingStyle}></div>
      <div class="wp-card-cap">${escapeHtml(dict.wallpapers.bing)}</div>
    </button>
  `;

  const customActive = state.settings.customWallpaper ? 'active' : '';
  const customStyle = state.settings.customWallpaper
    ? `style="background-image: url('${escapeHtml(state.settings.customWallpaper)}');"`
    : '';
  const customClear = state.settings.customWallpaper
    ? `<button class="wp-swatch-clear" data-clear-custom-wp="true" type="button" title="${escapeHtml(dict.clearCustomWallpaper)}">✕</button>`
    : '';
  const customTile = `
    <button class="wp-card wp-card-custom ${customActive}" data-pick-custom-wp="true" type="button">
      <div class="wp-card-thumb" ${customStyle}>
        ${state.settings.customWallpaper ? '' : '<span class="wp-card-custom-plus">+</span>'}
        ${customClear}
      </div>
      <div class="wp-card-cap">${escapeHtml(dict.wallpapers.custom)}</div>
    </button>
  `;

  $('wallpaper-grid').innerHTML = assetTiles + bingTile + customTile;

  $('inp-expected-email').value = state.settings.expectedEmail || '';

  const prov = state.settings.provider;
  const isOAuth = prov === 'googleDrive' || prov === 'oneDrive';
  const hasGoogleId = Boolean(APP_CONFIG.googleClientId);
  const hasOneDriveId = Boolean(APP_CONFIG.oneDriveClientId);
  const fsSupported = isFileSystemAccessSupported();

  $('panel-local-file').classList.toggle('hidden', prov !== 'localFile');
  $('lbl-local-unsupported').classList.toggle('hidden', prov !== 'localFile' || fsSupported);
  $('btn-pick-local-file').disabled = !fsSupported;
  $('btn-create-local-file').disabled = !fsSupported;

  $('btn-connect-drive').classList.toggle('hidden', !isOAuth || (prov === 'oneDrive' && !hasOneDriveId));
  $('btn-disconnect-drive').classList.toggle('hidden', !isOAuth || (prov === 'oneDrive' && !hasOneDriveId));

  const noteEl = $('lbl-drive-ready-note');
  if (prov === 'googleDrive') {
    noteEl.textContent = hasGoogleId ? dict.oauthReadyNote : '';
    noteEl.classList.toggle('hidden', !hasGoogleId);
  } else if (prov === 'oneDrive') {
    noteEl.textContent = hasOneDriveId ? dict.oauthReadyNote : dict.oneDriveNotConfiguredNote;
    noteEl.classList.remove('hidden');
  } else {
    noteEl.classList.add('hidden');
  }

  $('btn-disable-bio').classList.toggle('hidden', !state.settings.webauthnCredId);
  $('btn-register-bio').disabled = !isWebAuthnSupported();
  $('btn-clear-pin').classList.toggle('hidden', !state.settings.pinHash);

  document.querySelectorAll('[data-set-viewmode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.setViewmode === state.settings.viewMode);
  });
  SETTINGS_SECTIONS.forEach((tab) => {
    $(`settings-pane-${tab}`).classList.toggle('hidden', state.activeSection !== tab);
  });

  renderTransferPane();
  if (state.activeSection === 'install') {
    renderInstallPane();
  }
  if (state.activeSection === 'about') {
    renderAboutPane();
  }
  if (state.activeSection === 'logout') {
    renderLogoutPane();
  }
}

async function renderLogoutPane() {
  const dict = t();
  const prov = state.settings.provider;
  const isCloud = prov === 'googleDrive' || prov === 'oneDrive';
  const status = await getStorageStatus(state.settings, dict);
  const active = isCloud && (status.ready || Boolean(state.settings.verifiedEmail));
  $('lbl-logout-drive-status').textContent = active
    ? dict.logoutDriveConnected(status.label)
    : dict.logoutDriveDisconnected;
  $('btn-logout-drive').disabled = !active;
}

async function disconnectCurrentCloudDrive() {
  await disconnectStorageProvider(state.settings.provider);
  if (state.settings.provider === 'googleDrive' || state.settings.provider === 'oneDrive') {
    state.settings.verifiedEmail = null;
    await persistSettings();
  }
  state.syncRemoteData = null;
  state.syncRemoteReady = false;
  await updateStorageBadge();
  if (isSettingsSection()) renderSettingsView();
  showToast(t().statusPending);
}

function detectShortOs() {
  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) return 'Android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS / iPadOS';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'macOS';
  if (/Linux/i.test(ua)) return 'Linux';
  return navigator.platform || 'Web';
}

function detectBrowserSummary() {
  const ua = navigator.userAgent || '';
  const edg = ua.match(/Edg(?:A|iOS)?\/([\d.]+)/);
  if (edg) return `Edge ${edg[1].split('.')[0]}`;
  const chr = ua.match(/(?:Chrome|CriOS)\/([\d.]+)/);
  if (chr && !/OPR|SamsungBrowser/i.test(ua)) return `Chrome ${chr[1].split('.')[0]}`;
  const samsung = ua.match(/SamsungBrowser\/([\d.]+)/);
  if (samsung) return `Samsung Internet ${samsung[1].split('.')[0]}`;
  const fx = ua.match(/Firefox\/([\d.]+)/);
  if (fx) return `Firefox ${fx[1].split('.')[0]}`;
  const saf = ua.match(/Version\/([\d.]+).*Safari/);
  if (saf) return `Safari ${saf[1]}`;
  return 'Web Browser';
}

async function getExtendedDeviceInfo() {
  const ua = navigator.userAgent || '';
  let os = detectShortOs();
  let model = '';
  const androidVer = ua.match(/Android\s+([\d.]+)/i);
  if (androidVer) os = `Android ${androidVer[1]}`;
  else if (/Windows NT 10\.0/i.test(ua)) os = 'Windows 10/11';

  const androidModel = ua.match(/Android[^;)]*;\s*([^;)]+?)(?:\s+Build\/|;|\))/i);
  if (androidModel && !/^K$/i.test(androidModel[1].trim()) && !/Mobile|wv/i.test(androidModel[1].trim())) {
    model = androidModel[1].trim();
  }

  try {
    if (navigator.userAgentData?.getHighEntropyValues) {
      const he = await navigator.userAgentData.getHighEntropyValues(['platform', 'platformVersion', 'model']);
      if (he.platform) {
        if (he.platform === 'Windows' && he.platformVersion) {
          const major = parseInt(he.platformVersion.split('.')[0], 10);
          os = major >= 13 ? 'Windows 11' : major >= 1 ? 'Windows 10' : 'Windows';
        } else if (he.platform === 'Android' && he.platformVersion) {
          os = `Android ${he.platformVersion.split('.')[0]}`;
        } else {
          os = he.platformVersion ? `${he.platform} ${he.platformVersion}` : he.platform;
        }
      }
      if (he.model) model = he.model;
    }
  } catch {
    // High-entropy UA hints unavailable
  }

  let storageText = '';
  try {
    if (navigator.storage?.estimate) {
      const est = await navigator.storage.estimate();
      if (typeof est.usage === 'number' && typeof est.quota === 'number' && est.quota > 0) {
        const usedMb = (est.usage / (1024 * 1024)).toFixed(1);
        const quotaGb = (est.quota / (1024 * 1024 * 1024)).toFixed(1);
        storageText = `${usedMb} Mo / ${quotaGb} Go`;
      }
    }
  } catch {
    // Storage estimate unavailable
  }

  return { os, model, storageText };
}

let cachedAboutSummary = '';

function buildAboutRowsHtml(rows) {
  return rows
    .map(
      ([label, value]) => `
        <div class="about-row">
          <span class="about-row-label">${escapeHtml(label)}</span>
          <span class="about-row-val">${escapeHtml(value)}</span>
        </div>
      `
    )
    .join('');
}

async function renderAboutPane() {
  const container = $('about-info-content');
  if (!container) return;

  const paint = (ext = {}) => {
    const dict = t();
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    const osLabel = ext.os || detectShortOs();
    const browserStr = detectBrowserSummary();
    const modelBrowser = ext.model ? `${ext.model} · ${browserStr}` : browserStr;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '—';
    const dpr = window.devicePixelRatio ? ` @${Number(window.devicePixelRatio.toFixed(2))}x` : '';
    const viewportStr = `${window.innerWidth} × ${window.innerHeight} px / ${screen.width} × ${screen.height} px${dpr}`;
    const cores = navigator.hardwareConcurrency ? `${navigator.hardwareConcurrency} CPU` : '';
    const ram = navigator.deviceMemory ? `${navigator.deviceMemory} Go RAM` : '';
    const hwStr = [cores, ram].filter(Boolean).join(' · ') || '—';
    const bioStr = isWebAuthnSupported() ? dict.aboutAvailable : dict.aboutUnavailable;
    const fsStr = isFileSystemAccessSupported() ? dict.aboutAvailable : dict.aboutUnavailable;

    const appRows = [
      [dict.aboutNameLbl, dict.appName],
      [dict.aboutVersionLbl, `v${APP_CONFIG.appVersion} (${APP_CONFIG.buildTag})`],
      [dict.aboutModeLbl, isStandalone ? dict.aboutModePwa : dict.aboutModeWeb]
    ];
    const deviceRows = [
      [dict.aboutOsLbl, osLabel],
      [dict.aboutFormLbl, isPhoneViewport() ? dict.aboutFormPhone : dict.aboutFormLarge],
      [dict.aboutBrowserLbl, modelBrowser],
      [dict.aboutViewportLbl, viewportStr],
      [dict.aboutLangTzLbl, `${navigator.language || '—'} · ${tz}`],
      [dict.aboutNetworkLbl, navigator.onLine ? dict.aboutOnline : dict.aboutOffline],
      [dict.aboutHwLbl, hwStr],
      [dict.aboutCapsLbl, `${bioStr} · ${fsStr}`]
    ];
    if (ext.storageText) {
      deviceRows.push([dict.aboutStorageLbl, ext.storageText]);
    }

    cachedAboutSummary = [...appRows, ...deviceRows].map(([k, v]) => `${k}: ${v}`).join('\n');

    container.innerHTML = `
      <div class="glass-panel settings-card">
        <div class="settings-section-title">${escapeHtml(dict.aboutAppTitle)}</div>
        <div class="about-rows">${buildAboutRowsHtml(appRows)}</div>
      </div>
      <div class="glass-panel settings-card">
        <div class="settings-section-title">${escapeHtml(dict.aboutDeviceTitle)}</div>
        <div class="about-rows">${buildAboutRowsHtml(deviceRows)}</div>
      </div>
    `;
  };

  paint();
  const ext = await getExtendedDeviceInfo();
  if (state.activeSection === 'about') {
    paint(ext);
  }
}

function updateMainViewVisibility() {
  const isPhone = isPhoneViewport();
  const isLinks = isLinksSection();
  const isCats = state.activeSection === 'categories';
  const showWinCats = !isPhone && isCats && !state.syncOpen;
  const showCatPicker = isCats && isPhone && state.mobileCatPickerOpen;

  $('workspace-main').classList.toggle('hidden', state.syncOpen);
  $('sync-view').classList.toggle('hidden', !state.syncOpen);
  $('workspace-main').classList.toggle('no-cat-sidebar', !showWinCats);
  $('main-links-view').classList.toggle('hidden', !isLinks || showCatPicker);
  $('fab-mobile-add-link')?.classList.toggle('hidden', !isPhone || state.syncOpen || !isLinks || showCatPicker || state.mobileNavOpen);
  $('mobile-cat-picker-view').classList.toggle('hidden', !showCatPicker);
  $('fab-mobile-add-cat')?.classList.toggle('hidden', !isPhone || state.syncOpen || !showCatPicker || state.mobileNavOpen);
  $('main-settings-view').classList.toggle('hidden', isLinks);
  $('sync-back-bar').classList.toggle('hidden', !state.settingsReturnToSync);
  renderMobileScreenBanner();
}

function initInstallTarget() {
  if (isAndroidDevice()) {
    state.installTarget = 'android';
  } else {
    const isStandalone = window.matchMedia?.('(display-mode: standalone)')?.matches;
    state.installTarget = state.deferredInstallPrompt || !isStandalone ? 'windows' : 'android';
  }
}

function getActiveModalSnapshot() {
  if (!$('delete-cat-modal').classList.contains('hidden') && state.delCatPath) {
    return { kind: 'delCat', catPath: state.delCatPath };
  }
  if (!$('cat-modal').classList.contains('hidden')) {
    return { kind: 'cat', parentPath: state.modalCatParent || '' };
  }
  if (!$('security-setup-modal').classList.contains('hidden')) {
    return { kind: 'sec' };
  }
  if (!$('link-modal').classList.contains('hidden')) {
    return { kind: 'link', editingLinkId: state.editingLinkId || null };
  }
  return null;
}

function getViewSnapshot() {
  return {
    section: state.activeSection,
    selectedCategory: state.selectedCategory,
    syncOpen: Boolean(state.syncOpen),
    mobileCatPickerOpen: Boolean(state.mobileCatPickerOpen),
    settingsReturnToSync: Boolean(state.settingsReturnToSync),
    mobileNavOpen: Boolean(state.mobileNavOpen),
    mobileSearchOpen: Boolean(state.mobileSearchOpen),
    modal: getActiveModalSnapshot()
  };
}

function snapshotsMatch(a, b) {
  if (!a || !b) return false;
  const ma = a.modal || null;
  const mb = b.modal || null;
  const modalsMatch =
    ma === mb ||
    (Boolean(ma && mb) &&
      ma.kind === mb.kind &&
      (ma.editingLinkId || null) === (mb.editingLinkId || null) &&
      (ma.catPath || null) === (mb.catPath || null) &&
      (ma.parentPath || null) === (mb.parentPath || null));
  return (
    modalsMatch &&
    a.section === b.section &&
    a.selectedCategory === b.selectedCategory &&
    Boolean(a.syncOpen) === Boolean(b.syncOpen) &&
    Boolean(a.mobileCatPickerOpen) === Boolean(b.mobileCatPickerOpen) &&
    Boolean(a.settingsReturnToSync) === Boolean(b.settingsReturnToSync) &&
    Boolean(a.mobileNavOpen) === Boolean(b.mobileNavOpen) &&
    Boolean(a.mobileSearchOpen) === Boolean(b.mobileSearchOpen)
  );
}

function initHistoryBase() {
  const snap = getViewSnapshot();
  navStack.length = 0;
  navStack.push({ id: 0, kind: 'base', snap });
  navCursor = 0;
  historySeq = 0;
  try {
    history.replaceState({ glasslinksToken: 0, kind: 'base', snap }, '');
  } catch {
    // Ignore restricted history contexts
  }
}

function commitHistoryState(kind = 'nav', snap = getViewSnapshot()) {
  const cur = navStack[navCursor];
  if (cur && cur.kind === 'mobileNav' && kind === 'nav') {
    if (navCursor > 0 && snapshotsMatch(snap, navStack[navCursor - 1].snap)) {
      return popBrowserToken('mobileNav');
    }
    cur.kind = 'nav';
    cur.snap = snap;
    try {
      history.replaceState({ glasslinksToken: cur.id, kind: 'nav', snap }, '');
    } catch {
      // Ignore restricted history contexts
    }
    return true;
  }
  if (cur && snapshotsMatch(cur.snap, snap)) return false;
  navStack.length = navCursor + 1;
  const id = ++historySeq;
  navStack.push({ id, kind, snap });
  if (navStack.length > 40) navStack.shift();
  navCursor = navStack.length - 1;
  try {
    history.pushState({ glasslinksToken: id, kind, snap }, '');
  } catch {
    // Ignore restricted history contexts
  }
  return true;
}

function popBrowserToken(expectedKind) {
  const cur = navStack[navCursor];
  if (!cur || navCursor <= 0 || (expectedKind && cur.kind !== expectedKind)) return false;
  navCursor -= 1;
  try {
    if (history.state?.glasslinksToken === cur.id) {
      ignoringPopCount += 1;
      history.back();
    }
  } catch {
    // Ignore restricted history contexts
  }
  return true;
}

async function restoreViewSnapshot(snap) {
  if (!snap) return;
  state.openDropdown = null;
  state.editingLinkId = null;
  $('link-modal').classList.add('hidden');
  $('cat-modal').classList.add('hidden');
  $('security-setup-modal').classList.add('hidden');
  state.delCatPath = null;
  $('delete-cat-modal').classList.add('hidden');

  state.activeSection = snap.section || 'recent';
  if (snap.selectedCategory && state.data.categories.includes(snap.selectedCategory)) {
    state.selectedCategory = snap.selectedCategory;
  }
  state.settingsReturnToSync = Boolean(snap.settingsReturnToSync);
  state.mobileCatPickerOpen = Boolean(snap.mobileCatPickerOpen) && isPhoneViewport();
  state.mobileNavOpen = Boolean(snap.mobileNavOpen) && isPhoneViewport();
  state.mobileSearchOpen = Boolean(snap.mobileSearchOpen) && isPhoneViewport();
  if (!state.mobileSearchOpen) {
    $('mobile-search-input').value = '';
  }

  state.syncOpen = Boolean(snap.syncOpen);
  if (state.syncOpen) {
    renderLeftNavMenu();
    updateMainViewVisibility();
    $('btn-sync-avatar')?.classList.add('active');
    await refreshSyncComparison();
  } else {
    $('sync-view').classList.add('hidden');
    $('btn-sync-avatar')?.classList.remove('active');
    renderAll();
  }

  if (snap.modal) {
    if (
      snap.modal.kind === 'link' &&
      (!snap.modal.editingLinkId || state.data.links.some((l) => l.id === snap.modal.editingLinkId))
    ) {
      openLinkModal(snap.modal.editingLinkId || null, { fromHistory: true });
    } else if (snap.modal.kind === 'cat') {
      openCatModal(snap.modal.parentPath || '', { fromHistory: true });
    } else if (snap.modal.kind === 'sec') {
      openSecuritySetupModal({ fromHistory: true });
    } else if (
      snap.modal.kind === 'delCat' &&
      snap.modal.catPath &&
      state.data.categories.includes(snap.modal.catPath) &&
      getRemainingCategoriesForDelete(snap.modal.catPath).length > 0
    ) {
      openDeleteCatModal(snap.modal.catPath, { fromHistory: true });
    }
  }
}

function handleBackAction(opts = {}) {
  const fromPopstate = Boolean(opts.fromPopstate);
  if (state.openDropdown) {
    state.openDropdown = null;
    if (isSettingsSection()) renderSettingsDropdowns();
    renderLinkCategoryDropdown();
    if (!$('cat-modal').classList.contains('hidden')) renderCatParentDropdown();
    if (state.delCatPath) renderDeleteCatModal();
    if (!fromPopstate) return true;
  }
  if (!$('delete-cat-modal').classList.contains('hidden')) {
    closeDeleteCatModal({ fromPopstate });
    return true;
  }
  if (!$('cat-modal').classList.contains('hidden')) {
    closeCatModal({ fromPopstate });
    return true;
  }
  if (!$('security-setup-modal').classList.contains('hidden')) {
    closeSecuritySetupModal({ fromPopstate });
    return true;
  }
  if (!$('link-modal').classList.contains('hidden')) {
    closeLinkModal({ fromPopstate });
    return true;
  }
  if (state.locked) {
    return false;
  }
  if (!$('new-cat-form').classList.contains('hidden')) {
    $('new-cat-form').classList.add('hidden');
    return true;
  }
  if (isPhoneViewport() && state.mobileNavOpen) {
    closeMobileNav({ fromPopstate });
    return true;
  }
  if (isPhoneViewport() && state.mobileSearchOpen) {
    closeMobileSearch({ fromPopstate });
    return true;
  }
  if (navCursor > 0) {
    const prev = navStack[navCursor - 1];
    if (!fromPopstate) popBrowserToken();
    else navCursor -= 1;
    if (prev) restoreViewSnapshot(prev.snap);
    return true;
  }
  if (state.syncOpen) {
    closeSyncView(true, { fromPopstate });
    return true;
  }
  if (isPhoneViewport() && state.mobileCatPickerOpen) {
    closeMobileCatPicker({ fromPopstate });
    return true;
  }
  if (state.activeSection !== 'recent') {
    navigateSection('recent', { fromHistory: true });
    return true;
  }
  return false;
}

function navigateSection(section, opts = {}) {
  state.activeSection = section;
  state.syncOpen = false;
  state.settingsReturnToSync = Boolean(opts.returnToSync);
  state.openDropdown = null;
  state.mobileNavOpen = false;
  state.mobileSearchOpen = false;
  $('mobile-search-input').value = '';
  $('sync-view').classList.add('hidden');
  $('btn-sync-avatar')?.classList.remove('active');

  if (section === 'categories') {
    if (!state.selectedCategory || !state.data.categories.includes(state.selectedCategory)) {
      state.selectedCategory = state.data.categories[0] || '';
    }
    state.mobileCatPickerOpen = isPhoneViewport() && !opts.skipMobilePicker;
  } else {
    state.mobileCatPickerOpen = false;
  }

  if (isSettingsSection(section)) {
    const onlySeedLinks =
      state.data.links.length > 0 &&
      state.data.links.every((l) => String(l.id).startsWith('seed-'));
    $('chk-import-replace').checked = onlySeedLinks;
    if (section === 'install') initInstallTarget();
    if (section === 'general') {
      const isBingStale =
        !state.bingImageUrl ||
        state.bingImageMkt !== getBingMarket() ||
        Date.now() - state.bingImageCheckedAt >= BING_APPEARANCE_STALE_MS;
      refreshBingDailyImage(isBingStale);
      const targetLang = resolveLocale(state.settings.lang);
      const isAssetsStale =
        !state.babelAssetsLoaded ||
        state.babelAssetsLang !== targetLang ||
        Date.now() - state.babelAssetsCheckedAt >= 5 * 60 * 1000;
      if (isAssetsStale) {
        refreshBabelAssetsWallpapers();
      }
    }
  }

  renderAll();

  if (!opts.fromHistory) {
    commitHistoryState('nav');
  }

  if (section === 'storage' && opts.focusProvider) {
    const targetBadge = document.querySelector(`[data-set-provider="${opts.focusProvider}"]`);
    targetBadge?.scrollIntoView({ block: 'nearest' });
    targetBadge?.focus({ preventScroll: true });
  }
}

async function toggleNavMenu() {
  if (isPhoneViewport()) {
    const next = !state.mobileNavOpen;
    if (next) {
      state.mobileNavOpen = true;
      renderLeftNavMenu();
      commitHistoryState('mobileNav');
    } else {
      closeMobileNav();
    }
  } else {
    state.settings.navCollapsed = !state.settings.navCollapsed;
    renderLeftNavMenu();
    await persistSettings();
  }
}

function closeMobileNav(opts = {}) {
  state.mobileNavOpen = false;
  renderLeftNavMenu();
  if (!opts.fromPopstate) popBrowserToken('mobileNav');
}

function openMobileCatPicker() {
  state.activeSection = 'categories';
  state.mobileCatPickerOpen = true;
  state.mobileSearchOpen = false;
  state.syncOpen = false;
  $('mobile-search-input').value = '';
  $('sync-view').classList.add('hidden');
  $('btn-sync-avatar')?.classList.remove('active');
  renderAll();
  commitHistoryState('nav');
}

function closeMobileCatPicker(opts = {}) {
  state.mobileCatPickerOpen = false;
  updateMainViewVisibility();
  if (!opts.fromPopstate) popBrowserToken('nav');
}

function openMobileSearch() {
  state.mobileSearchOpen = true;
  state.mobileNavOpen = false;
  renderMobileScreenBanner();
  renderLinks();
  commitHistoryState('mobileSearch');
  setTimeout(() => $('mobile-search-input')?.focus(), 0);
}

function closeMobileSearch(opts = {}) {
  state.mobileSearchOpen = false;
  $('mobile-search-input').value = '';
  renderMobileScreenBanner();
  renderLinks();
  if (!opts.fromPopstate) popBrowserToken('mobileSearch');
}

function requestLockApp() {
  if (!state.settings.webauthnCredId && !state.settings.pinHash) {
    openSecuritySetupModal();
    return;
  }
  showLockScreen();
}

function formatSyncTimestamp(ts, dict) {
  if (!ts) return dict.syncNeverSaved;
  const locale = resolveLocale(state.settings.lang) === 'fr' ? 'fr-FR' : 'en-US';
  return new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(ts));
}

function normalizeSnapshotForCompare(snap) {
  if (!snap) return null;
  return JSON.stringify({
    categories: snap.categories || [],
    links: (snap.links || []).map((l) => ({
      name: l.name || '',
      url: l.url || '',
      category: l.category || '',
      description: l.description || '',
      previewImage: l.previewImage || '',
      pinned: Boolean(l.pinned)
    }))
  });
}

function renderSyncIdentityHeader({ svg, title, subtitle, action, hint, unconfigured = false }) {
  if (unconfigured) {
    return `
      <button type="button" class="sync-side-header-btn unconfigured" data-sync-action="${action}" title="${escapeHtml(hint)}" aria-label="${escapeHtml(`${title} — ${hint}`)}">
        <div class="sync-side-icon unconfigured">${svg}</div>
        <div style="display:flex; flex-direction:column; gap:4px;">
          <div style="font-size:13.5px; font-weight:700;">${escapeHtml(title)}</div>
          <div style="font-size:12.5px; color:var(--text-muted); max-width:260px;">${escapeHtml(subtitle)}</div>
        </div>
      </button>
    `;
  }
  return `
    <button type="button" class="sync-side-header sync-side-header-btn" data-sync-action="${action}" title="${escapeHtml(hint)}" aria-label="${escapeHtml(`${title} — ${hint}`)}">
      <div class="sync-side-icon">${svg}</div>
      <div style="min-width:0;">
        <div style="font-size:13.5px; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(title)}</div>
        <div style="font-size:12px; color:var(--text-muted);">${escapeHtml(subtitle)}</div>
      </div>
      <span class="sync-side-chevron" aria-hidden="true">›</span>
    </button>
  `;
}

function renderSyncView() {
  const card = $('sync-view-card');
  if (!card || !state.syncOpen) return;

  const dict = t();
  const browser = detectBrowserInfo(dict);
  const prov = state.settings.provider || 'browser';
  const remoteMeta = getProviderMeta(prov, dict);
  const local = state.data || { categories: [], links: [], updatedAt: null };
  const remote = state.syncRemoteData;

  const hasRemoteTarget = prov !== 'browser' && state.syncRemoteReady;
  const hasRemoteData = Boolean(remote && Array.isArray(remote.links));

  const localCats = local.categories?.length || 0;
  const localLinks = local.links?.length || 0;
  const remoteCats = hasRemoteData ? remote.categories?.length || 0 : 0;
  const remoteLinks = hasRemoteData ? remote.links?.length || 0 : 0;

  const equal =
    hasRemoteTarget &&
    hasRemoteData &&
    normalizeSnapshotForCompare(local) === normalizeSnapshotForCompare(remote);

  const localIsNewest =
    !hasRemoteData || (Number(local.updatedAt) || 0) >= (Number(remote.updatedAt) || 0);

  let subtitleText = dict.syncLoading;
  let subtitleTone = '';
  if (!state.syncLoading) {
    if (state.syncRemoteError) {
      subtitleText = dict.syncError(state.syncRemoteError);
      subtitleTone = 'danger';
    } else if (prov === 'browser' || !state.syncRemoteReady) {
      subtitleText = dict.syncSubtitleNoRemote;
      subtitleTone = 'danger';
    } else if (equal) {
      subtitleText = dict.syncSubtitleEqual;
      subtitleTone = 'ok';
    } else {
      subtitleText = localIsNewest
        ? dict.syncSubtitleRemoteOutdated(remoteMeta.title)
        : dict.syncSubtitleLocalOutdated(remoteMeta.title);
      subtitleTone = 'warn';
    }
  }

  const catDiff = hasRemoteTarget && !equal && localCats !== remoteCats;
  const linkDiff = hasRemoteTarget && !equal && localLinks !== remoteLinks;
  const dateDiff =
    hasRemoteTarget && !equal && (!hasRemoteData || (local.updatedAt || 0) !== (remote.updatedAt || 0));

  let localCardBtn = '';
  let remoteCardBtn = '';
  if (!state.syncLoading && !state.syncRemoteError && hasRemoteTarget && !equal) {
    if (localIsNewest) {
      if (hasRemoteData) {
        localCardBtn = `<button type="button" class="glass-btn glass-btn-danger" data-sync-action="pull-discard" style="width:100%;">${escapeHtml(dict.syncDiscardBtn)}</button>`;
      }
      remoteCardBtn = `<button type="button" class="glass-btn glass-btn-primary" data-sync-action="push-update" style="width:100%;">${escapeHtml(dict.syncUpdateBtn)}</button>`;
    } else {
      localCardBtn = `<button type="button" class="glass-btn glass-btn-primary" data-sync-action="pull-update" style="width:100%;">${escapeHtml(dict.syncUpdateBtn)}</button>`;
      remoteCardBtn = `<button type="button" class="glass-btn glass-btn-danger" data-sync-action="push-discard" style="width:100%;">${escapeHtml(dict.syncDiscardBtn)}</button>`;
    }
  }

  const localCardHtml = `
    <div class="glass-card sync-side-card">
      <div style="display:flex; flex-direction:column; gap:12px;">
        ${renderSyncIdentityHeader({
          svg: browser.svg,
          title: dict.syncBrowserSideTitle(browser.name),
          subtitle: dict.syncLocalSideSub,
          action: 'setup-local',
          hint: dict.syncConfigureHint
        })}
        <div class="sync-stats-list">
          <div class="sync-stat-row ${catDiff ? 'diff' : ''}"><span style="color:var(--text-muted);">${escapeHtml(dict.syncCatsLabel)}</span><span>${localCats}</span></div>
          <div class="sync-stat-row ${linkDiff ? 'diff' : ''}"><span style="color:var(--text-muted);">${escapeHtml(dict.syncLinksLabel)}</span><span>${localLinks}</span></div>
          <div class="sync-stat-row ${dateDiff ? 'diff' : ''}"><span style="color:var(--text-muted);">${escapeHtml(dict.syncDateLabel)}</span><span>${escapeHtml(formatSyncTimestamp(local.updatedAt, dict))}</span></div>
        </div>
      </div>
      ${localCardBtn}
    </div>
  `;

  let remoteCardHtml = '';
  if (prov === 'browser') {
    remoteCardHtml = `
      <div class="glass-card sync-side-card unconfigured" style="align-items:center; justify-content:center; text-align:center;">
        ${renderSyncIdentityHeader({
          svg: remoteMeta.svg,
          title: dict.syncNoCloudTitle,
          subtitle: dict.syncSubtitleNoRemote,
          action: 'setup',
          hint: dict.syncConfigureHint,
          unconfigured: true
        })}
        <button type="button" class="glass-btn glass-btn-primary" data-sync-action="setup">${escapeHtml(dict.syncSetupBtn)}</button>
      </div>
    `;
  } else if (!state.syncLoading && !state.syncRemoteReady) {
    remoteCardHtml = `
      <div class="glass-card sync-side-card unconfigured" style="align-items:center; justify-content:center; text-align:center;">
        ${renderSyncIdentityHeader({
          svg: remoteMeta.svg,
          title: remoteMeta.title,
          subtitle: dict.statusPending,
          action: 'setup-remote',
          hint: dict.syncConfigureHint,
          unconfigured: true
        })}
        <div style="display:flex; flex-wrap:wrap; justify-content:center; gap:8px;">
          <button type="button" class="glass-btn glass-btn-primary" data-sync-action="connect">${escapeHtml(dict.syncConnectPickBtn)}</button>
          <button type="button" class="glass-btn" data-sync-action="setup-remote">${escapeHtml(dict.syncSetupBtn)}</button>
        </div>
      </div>
    `;
  } else {
    remoteCardHtml = `
      <div class="glass-card sync-side-card">
        <div style="display:flex; flex-direction:column; gap:12px;">
          ${renderSyncIdentityHeader({
            svg: remoteMeta.svg,
            title: remoteMeta.title,
            subtitle: dict.syncRemoteSideSub,
            action: 'setup-remote',
            hint: dict.syncConfigureHint
          })}
          <div class="sync-stats-list">
            <div class="sync-stat-row ${catDiff ? 'diff' : ''}"><span style="color:var(--text-muted);">${escapeHtml(dict.syncCatsLabel)}</span><span>${state.syncLoading ? '…' : remoteCats}</span></div>
            <div class="sync-stat-row ${linkDiff ? 'diff' : ''}"><span style="color:var(--text-muted);">${escapeHtml(dict.syncLinksLabel)}</span><span>${state.syncLoading ? '…' : remoteLinks}</span></div>
            <div class="sync-stat-row ${dateDiff ? 'diff' : ''}"><span style="color:var(--text-muted);">${escapeHtml(dict.syncDateLabel)}</span><span>${state.syncLoading ? '…' : escapeHtml(formatSyncTimestamp(remote?.updatedAt, dict))}</span></div>
          </div>
        </div>
        ${remoteCardBtn}
      </div>
    `;
  }

  const showFooterClose = !state.syncLoading && (equal || !hasRemoteTarget || Boolean(state.syncRemoteError));

  card.innerHTML = `
    <div>
      <h2 style="margin:0; font-size:17px; font-weight:700;">${escapeHtml(dict.syncViewTitle)}</h2>
      <p class="sync-subtitle ${subtitleTone}">${escapeHtml(subtitleText)}</p>
    </div>
    <div class="sync-cards-grid">
      ${localCardHtml}
      ${remoteCardHtml}
    </div>
    ${
      showFooterClose
        ? `<div class="sync-footer-bar">
             <button type="button" class="glass-btn" data-sync-action="close" style="min-width:130px;">${escapeHtml(dict.syncCloseBtn)}</button>
           </div>`
        : ''
    }
  `;
}

async function refreshSyncComparison() {
  const dict = t();
  state.syncLoading = true;
  state.syncRemoteError = '';
  renderSyncView();
  renderSyncAvatar();
  const startedAt = Date.now();

  try {
    let status = await getStorageStatus(state.settings, dict);
    const isCloud = state.settings.provider === 'googleDrive' || state.settings.provider === 'oneDrive';
    if (!status.ready && isCloud) {
      await trySilentProviderRefresh(state.settings);
      status = await getStorageStatus(state.settings, dict);
    }
    state.syncRemoteReady = Boolean(status.ready);
    state.syncRemoteData = status.ready ? await loadRemoteData(state.settings) : null;
  } catch (err) {
    state.syncRemoteError = err.message;
    state.syncRemoteData = null;
  } finally {
    const elapsed = Date.now() - startedAt;
    if (elapsed < 420) {
      await new Promise((r) => setTimeout(r, 420 - elapsed));
    }
    state.syncLoading = false;
    renderSyncView();
    await updateStorageBadge();
  }
}

async function openSyncView(opts = {}) {
  state.mobileCatPickerOpen = false;
  state.mobileNavOpen = false;
  state.settingsReturnToSync = false;
  state.syncOpen = true;
  state.openDropdown = null;
  renderLeftNavMenu();
  updateMainViewVisibility();
  $('btn-sync-avatar')?.classList.add('active');
  if (!opts.fromHistory) {
    commitHistoryState('nav');
  }
  await refreshSyncComparison();
}

function closeSyncView(shouldRender = true, opts = {}) {
  if (!opts.fromPopstate && navCursor > 0 && navStack[navCursor - 1]?.snap && !navStack[navCursor - 1].snap.syncOpen) {
    const prev = navStack[navCursor - 1];
    popBrowserToken('nav');
    if (shouldRender) restoreViewSnapshot(prev.snap);
    return;
  }
  state.syncOpen = false;
  $('btn-sync-avatar')?.classList.remove('active');
  if (shouldRender) {
    renderLeftNavMenu();
    updateMainViewVisibility();
    renderLinks();
  }
}

function showLockScreen() {
  state.locked = true;
  state.pinEntry = '';
  const hasBio = Boolean(state.settings.webauthnCredId && isWebAuthnSupported());
  const hasPin = Boolean(state.settings.pinHash);

  $('btn-unlock-bio').classList.toggle('hidden', !hasBio);
  $('lock-pin-area').classList.toggle('hidden', !hasPin);
  updatePinDisplay();
  $('lock-screen').classList.remove('hidden');
}

function hideLockScreen() {
  state.locked = false;
  state.pinEntry = '';
  $('lock-screen').classList.add('hidden');
  openPendingQuickAdd();
}

function updatePinDisplay() {
  const len = Math.max(4, state.pinEntry.length);
  $('lock-pin-display').textContent = Array.from({ length: len }, (_, i) =>
    i < state.pinEntry.length ? '●' : '○'
  ).join(' ');
}

async function tryUnlockPin() {
  if (!state.pinEntry) return;
  const ok = await verifyPinHash(state.pinEntry, state.settings.pinSalt, state.settings.pinHash);
  if (ok) {
    hideLockScreen();
  } else {
    state.pinEntry = '';
    updatePinDisplay();
    showToast(t().wrongPin);
  }
}

async function tryUnlockBiometric() {
  try {
    const ok = await verifyBiometric(state.settings.webauthnCredId);
    if (ok) hideLockScreen();
  } catch (err) {
    showToast(err.message);
  }
}

async function connectProviderOnly() {
  const dict = t();
  try {
    const res = await connectStorageProvider(state.settings);
    if (!res.ok) {
      showToast(dict.emailMismatch(res.email, state.settings.expectedEmail));
      return false;
    }
    if (res.email) {
      state.settings.verifiedEmail = res.email;
      await persistSettings();
      showToast(dict.authSuccess(res.email));
    } else if (res.fileName) {
      showToast(dict.localFileLinked(res.fileName));
    }
    await updateStorageBadge();
    if (isSettingsSection()) renderSettingsView();
    return true;
  } catch (err) {
    showToast(dict.syncError(err.message));
    return false;
  }
}

function wireEvents() {
  // Search (desktop/tablet + mobile phone topbar toggle)
  $('search-input').addEventListener('input', renderLinks);
  $('btn-clear-search').addEventListener('click', () => {
    $('search-input').value = '';
    $('search-input').focus();
    renderLinks();
  });
  $('btn-mobile-banner-search').addEventListener('click', (e) => {
    e.stopPropagation();
    openMobileSearch();
  });
  $('mobile-banner-search-wrap').addEventListener('click', (e) => e.stopPropagation());
  $('mobile-search-input').addEventListener('input', renderLinks);
  $('mobile-search-input').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      closeMobileSearch();
    }
  });
  $('btn-mobile-search-close').addEventListener('click', (e) => {
    e.stopPropagation();
    closeMobileSearch();
  });

  // View modes (desktop toolbar + Appearance settings)
  const applyViewMode = async (mode) => {
    state.settings.viewMode = mode;
    renderLinks();
    if (isSettingsSection()) renderSettingsView();
    await persistSettings();
  };
  ['tiles', 'list', 'compact'].forEach((mode) => {
    $(`view-${mode}`).addEventListener('click', () => applyViewMode(mode));
  });

  // Interface Zoom controls
  const adjustZoom = async (delta) => {
    const next = Math.max(85, Math.min(120, (Number(state.settings.uiZoom) || 100) + delta));
    state.settings.uiZoom = next;
    applyUiZoom();
    renderSettingsView();
    await persistSettings();
  };
  $('btn-zoom-dec').addEventListener('click', () => adjustZoom(-5));
  $('btn-zoom-inc').addEventListener('click', () => adjustZoom(5));
  $('btn-zoom-reset').addEventListener('click', async () => {
    state.settings.uiZoom = 100;
    applyUiZoom();
    renderSettingsView();
    await persistSettings();
  });

  // Left vertical navigation menu
  $('btn-nav-menu').addEventListener('click', toggleNavMenu);
  $('mobile-nav-backdrop').addEventListener('click', closeMobileNav);
  $('left-nav-menu').addEventListener('click', async (e) => {
    const groupBtn = e.target.closest('[data-toggle-nav-group]');
    if (groupBtn) {
      const grp = groupBtn.dataset.toggleNavGroup;
      if (grp === 'nav') {
        state.settings.navGroupCollapsed = !state.settings.navGroupCollapsed;
      } else if (grp === 'settings') {
        state.settings.settingsGroupCollapsed = !state.settings.settingsGroupCollapsed;
      }
      renderLeftNavMenu();
      await persistSettings();
      return;
    }
    const itemBtn = e.target.closest('[data-nav-section]');
    if (!itemBtn) return;
    navigateSection(itemBtn.dataset.navSection);
  });

  // Categories sidebar, dropdowns, wallpapers & mobile delegation
  document.addEventListener('click', async (e) => {
    const ddToggle = e.target.closest('[data-dd-toggle]');
    const ddPick = e.target.closest('[data-dd-pick]');
    if (ddToggle) {
      e.stopPropagation();
      const id = ddToggle.dataset.ddToggle;
      state.openDropdown = state.openDropdown === id ? null : id;
      if (isSettingsSection()) renderSettingsDropdowns();
      renderLinkCategoryDropdown();
      if (!$('cat-modal').classList.contains('hidden')) renderCatParentDropdown();
      if (state.delCatPath) renderDeleteCatModal();
      return;
    }
    if (ddPick) {
      e.stopPropagation();
      const id = ddPick.dataset.ddPick;
      const val = ddPick.dataset.ddVal;
      state.openDropdown = null;
      if (id === 'theme') {
        state.settings.theme = val;
        await persistSettings();
        applyTheme();
        renderSettingsView();
      } else if (id === 'lang') {
        state.settings.lang = val;
        await persistSettings();
        renderAll();
        if (state.babelAssetsLang !== resolveLocale(state.settings.lang)) {
          refreshBabelAssetsWallpapers(true);
        }
        if (
          (!state.settings.customWallpaper && normalizeWallpaperId(state.settings.wallpaper) === 'wp-bing') ||
          state.activeSection === 'general'
        ) {
          refreshBingDailyImage(true);
        }
      } else if (id === 'linkCat') {
        state.modalLinkCategory = val;
        renderLinkCategoryDropdown();
      } else if (id === 'catParent') {
        state.modalCatParent = val;
        renderCatParentDropdown();
      } else if (id === 'delCatTarget') {
        state.delCatTarget = val;
        renderDeleteCatModal();
      }
      return;
    }

    const providerBadge = e.target.closest('[data-set-provider]');
    if (providerBadge) {
      e.stopPropagation();
      state.settings.provider = providerBadge.dataset.setProvider;
      await persistSettings();
      renderSettingsView();
      await updateStorageBadge();
      return;
    }

    const syncActionBtn = e.target.closest('[data-sync-action]');
    if (syncActionBtn) {
      e.stopPropagation();
      const action = syncActionBtn.dataset.syncAction;
      const dict = t();
      if (action === 'close') {
        closeSyncView();
      } else if (action === 'setup') {
        navigateSection('storage', { returnToSync: true });
      } else if (action === 'setup-local') {
        navigateSection('storage', { returnToSync: true, focusProvider: 'browser' });
      } else if (action === 'setup-remote') {
        navigateSection('storage', { returnToSync: true, focusProvider: state.settings.provider || 'browser' });
      } else if (action === 'connect') {
        const ok = await connectProviderOnly();
        if (ok) await refreshSyncComparison();
      } else if (action === 'pull-update' || action === 'pull-discard') {
        if (state.syncRemoteData && Array.isArray(state.syncRemoteData.links)) {
          state.data = structuredClone(state.syncRemoteData);
          collapseAllParents();
          await kvSet('data', state.data);
          renderAll();
          showToast(action === 'pull-discard' ? dict.syncDiscarded : dict.syncLocalUpdated);
          renderSyncView();
        }
      } else if (action === 'push-update' || action === 'push-discard') {
        state.syncBusyCount += 1;
        renderSyncAvatar();
        try {
          await saveRemoteData(state.settings, state.data);
          state.syncRemoteData = structuredClone(state.data);
          renderAll();
          showToast(action === 'push-discard' ? dict.syncDiscarded : dict.syncRemoteUpdated);
          renderSyncView();
        } catch (err) {
          showToast(dict.syncError(err.message));
        } finally {
          state.syncBusyCount = Math.max(0, state.syncBusyCount - 1);
          renderSyncAvatar();
        }
      }
      return;
    }

    const emptyAddBtn = e.target.closest('[data-empty-add-link]');
    if (emptyAddBtn) {
      e.stopPropagation();
      openLinkModal(null);
      return;
    }

    if (state.openDropdown && !e.target.closest('.glass-dd')) {
      state.openDropdown = null;
      if (isSettingsSection()) renderSettingsDropdowns();
      renderLinkCategoryDropdown();
      if (!$('cat-modal').classList.contains('hidden')) renderCatParentDropdown();
      if (state.delCatPath) renderDeleteCatModal();
    }

    const toggleBtn = e.target.closest('[data-toggle-cat]');
    const addSubBtn = e.target.closest('[data-add-subcat]');
    const catBtn = e.target.closest('[data-select-cat]');
    const mobileCatRow = e.target.closest('[data-mobile-select-cat]');
    const renBtn = e.target.closest('[data-rename-cat]');
    const delCatBtn = e.target.closest('[data-del-cat]');
    const pinLinkBtn = e.target.closest('[data-pin-link]');
    const editLinkBtn = e.target.closest('[data-edit-link]');
    const delLinkBtn = e.target.closest('[data-del-link]');
    const openLinkEl = e.target.closest('[data-open-link]');
    const clearCustomWpBtn = e.target.closest('[data-clear-custom-wp]');
    const pickCustomWpBtn = e.target.closest('[data-pick-custom-wp]');
    const wpBtn = e.target.closest('[data-set-wp]');
    const uiStyleBtn = e.target.closest('[data-set-uistyle]');
    const themeBtn = e.target.closest('[data-set-theme]');
    const accentBtn = e.target.closest('[data-set-accent]');
    const viewModeBtn = e.target.closest('[data-set-viewmode]');

    if (uiStyleBtn) {
      state.settings.uiStyle = uiStyleBtn.dataset.setUistyle;
      applyUiStyle();
      applyWallpaper();
      renderSettingsView();
      await persistSettings();
      return;
    }
    if (themeBtn) {
      state.settings.theme = themeBtn.dataset.setTheme;
      applyTheme();
      renderSettingsView();
      await persistSettings();
      return;
    }
    if (accentBtn) {
      state.settings.accent = accentBtn.dataset.setAccent;
      applyAccent();
      renderSettingsView();
      await persistSettings();
      return;
    }
    if (viewModeBtn) {
      await applyViewMode(viewModeBtn.dataset.setViewmode);
      return;
    }

    if (toggleBtn) {
      e.stopPropagation();
      const path = toggleBtn.dataset.toggleCat;
      if (state.collapsedCats.has(path)) {
        expandCategoryBranch(path);
      } else {
        state.collapsedCats.add(path);
      }
      renderCategories();
      return;
    }
    if (addSubBtn) {
      e.stopPropagation();
      openCatModal(addSubBtn.dataset.addSubcat);
      return;
    }
    if (renBtn) {
      e.stopPropagation();
      await renameCategory(renBtn.dataset.renameCat);
      return;
    }
    if (delCatBtn) {
      e.stopPropagation();
      openDeleteCatModal(delCatBtn.dataset.delCat);
      return;
    }
    if (catBtn) {
      state.selectedCategory = catBtn.dataset.selectCat;
      state.activeSection = 'categories';
      renderCategories();
      renderLinks();
      commitHistoryState('nav');
      return;
    }
    if (mobileCatRow) {
      state.selectedCategory = mobileCatRow.dataset.mobileSelectCat;
      state.activeSection = 'categories';
      state.mobileCatPickerOpen = false;
      updateMainViewVisibility();
      renderCategories();
      renderLinks();
      commitHistoryState('nav');
      return;
    }
    if (pinLinkBtn) {
      e.stopPropagation();
      await togglePinLink(pinLinkBtn.dataset.pinLink);
      return;
    }
    if (editLinkBtn) {
      e.stopPropagation();
      openLinkModal(editLinkBtn.dataset.editLink);
      return;
    }
    if (delLinkBtn) {
      e.stopPropagation();
      await deleteLink(delLinkBtn.dataset.delLink);
      return;
    }
    if (openLinkEl) {
      await openLink(openLinkEl.dataset.openLink);
      return;
    }
    if (clearCustomWpBtn) {
      e.stopPropagation();
      state.settings.customWallpaper = null;
      await persistSettings();
      applyWallpaper();
      renderSettingsView();
      return;
    }
    if (pickCustomWpBtn) {
      $('inp-custom-wp').click();
      return;
    }
    if (wpBtn) {
      state.settings.wallpaper = wpBtn.dataset.setWp;
      state.settings.customWallpaper = null;
      applyWallpaper();
      renderSettingsView();
      await persistSettings();
      if (state.settings.wallpaper === 'wp-bing') {
        const isBingStale =
          !state.bingImageUrl ||
          state.bingImageMkt !== getBingMarket() ||
          Date.now() - state.bingImageCheckedAt >= BING_APPEARANCE_STALE_MS;
        if (isBingStale) refreshBingDailyImage(true);
      }
    }
  });

  // Sidebar width resizer (persisted across launches)
  const resizer = $('sidebar-resizer');
  const workspaceEl = document.querySelector('.workspace');
  let resizing = false;

  resizer.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    resizing = true;
    resizer.classList.add('resizing');
    resizer.setPointerCapture(e.pointerId);
    document.body.style.userSelect = 'none';
  });

  resizer.addEventListener('pointermove', (e) => {
    if (!resizing || !workspaceEl) return;
    const rect = workspaceEl.getBoundingClientRect();
    const nextWidth = applySidebarWidth(e.clientX - rect.left);
    state.settings.sidebarWidth = nextWidth;
  });

  const finishResize = async (e) => {
    if (!resizing) return;
    resizing = false;
    resizer.classList.remove('resizing');
    document.body.style.userSelect = '';
    if (e?.pointerId !== undefined && resizer.hasPointerCapture(e.pointerId)) {
      resizer.releasePointerCapture(e.pointerId);
    }
    state.settings.sidebarWidth = applySidebarWidth(state.settings.sidebarWidth);
    await persistSettings();
  };

  resizer.addEventListener('pointerup', finishResize);
  resizer.addEventListener('pointercancel', finishResize);
  resizer.addEventListener('dblclick', async () => {
    state.settings.sidebarWidth = applySidebarWidth(DEFAULT_SETTINGS.sidebarWidth);
    await persistSettings();
  });
  resizer.addEventListener('keydown', async (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const delta = e.key === 'ArrowRight' ? 16 : -16;
    state.settings.sidebarWidth = applySidebarWidth((state.settings.sidebarWidth || 270) + delta);
    await persistSettings();
  });
  window.addEventListener('resize', () => applySidebarWidth());

  // Category & Link Drag & Drop
  const sidebarCats = $('sidebar-cats');
  const linksContainer = $('links-container');
  let hoverExpandTimer = null;
  let hoverExpandPath = null;

  function clearDropIndicators() {
    sidebarCats.querySelectorAll('.drop-before, .drop-after, .drop-inside').forEach((el) => {
      el.classList.remove('drop-before', 'drop-after', 'drop-inside');
    });
    linksContainer
      .querySelectorAll('.drop-link-before, .drop-link-after, .drop-link-before-x, .drop-link-after-x')
      .forEach((el) => {
        el.classList.remove('drop-link-before', 'drop-link-after', 'drop-link-before-x', 'drop-link-after-x');
      });
  }

  function resetHoverExpand() {
    if (hoverExpandTimer) {
      clearTimeout(hoverExpandTimer);
      hoverExpandTimer = null;
    }
    hoverExpandPath = null;
  }

  function scheduleHoverExpand(targetPath) {
    if (!targetPath || !state.collapsedCats.has(targetPath)) {
      resetHoverExpand();
      return;
    }
    if (hoverExpandPath === targetPath) return;
    resetHoverExpand();
    hoverExpandPath = targetPath;
    hoverExpandTimer = setTimeout(() => {
      expandCategoryBranch(targetPath);
      renderCategories();
      resetHoverExpand();
    }, 550);
  }

  function getDropTargetInfo(e) {
    const rootEl = e.target.closest('[data-drop-root]');
    if (rootEl) return { el: rootEl, targetPath: '', position: 'root' };
    const row = e.target.closest('[data-cat-path]');
    if (!row) return null;
    const targetPath = row.dataset.catPath;
    if (!state.dragSourceCat || isDescendantOrSelf(targetPath, state.dragSourceCat)) {
      return null;
    }
    const rect = row.getBoundingClientRect();
    const relY = (e.clientY - rect.top) / Math.max(rect.height, 1);
    const position = relY < 0.25 ? 'before' : relY > 0.75 ? 'after' : 'inside';
    return { el: row, targetPath, position };
  }

  async function assignLinkCategory(linkId, targetPath) {
    const link = state.data.links.find((l) => l.id === linkId);
    if (!link || !targetPath) return;
    if (link.category === targetPath) return;
    link.category = targetPath;
    renderAll();
    await persistData();
    showToast(t().linkMovedToCategory(link.name, getCategoryLeaf(targetPath)));
  }

  function getLinkReorderInfo(e) {
    if (!state.dragLinkId || state.activeSection === 'recent') return null;
    const card = e.target.closest('[data-open-link]');
    if (!card) return null;
    const targetId = card.dataset.openLink;
    if (!targetId || targetId === state.dragLinkId) return null;

    const rect = card.getBoundingClientRect();
    const isVertical = state.settings.viewMode === 'list';
    const ratio = isVertical
      ? (e.clientY - rect.top) / Math.max(rect.height, 1)
      : (e.clientX - rect.left) / Math.max(rect.width, 1);
    const position = ratio < 0.5 ? 'before' : 'after';
    return { el: card, targetId, position, isVertical };
  }

  async function reorderLink(sourceId, targetId, position) {
    const srcIdx = state.data.links.findIndex((l) => l.id === sourceId);
    if (srcIdx === -1) return;
    const [moved] = state.data.links.splice(srcIdx, 1);
    const tgtIdx = state.data.links.findIndex((l) => l.id === targetId);
    if (tgtIdx === -1) {
      state.data.links.splice(srcIdx, 0, moved);
      return;
    }
    const insertIdx = position === 'after' ? tgtIdx + 1 : tgtIdx;
    state.data.links.splice(insertIdx, 0, moved);
    renderLinks();
    await persistData();
  }

  linksContainer.addEventListener('dragstart', (e) => {
    if (e.target.closest('button')) {
      e.preventDefault();
      return;
    }
    const card = e.target.closest('[data-open-link]');
    if (!card) return;
    state.dragLinkId = card.dataset.openLink;
    state.dragSourceCat = null;
    card.classList.add('dragging');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', `link:${state.dragLinkId}`);
    }
  });

  linksContainer.addEventListener('dragover', (e) => {
    const info = getLinkReorderInfo(e);
    clearDropIndicators();
    if (!info) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    const cls = info.isVertical
      ? info.position === 'before'
        ? 'drop-link-before'
        : 'drop-link-after'
      : info.position === 'before'
      ? 'drop-link-before-x'
      : 'drop-link-after-x';
    info.el.classList.add(cls);
  });

  linksContainer.addEventListener('dragleave', (e) => {
    if (!linksContainer.contains(e.relatedTarget)) {
      clearDropIndicators();
    }
  });

  linksContainer.addEventListener('drop', async (e) => {
    const info = getLinkReorderInfo(e);
    if (!info) return;
    e.preventDefault();
    const sourceId = state.dragLinkId;
    clearDropIndicators();
    state.dragLinkId = null;
    await reorderLink(sourceId, info.targetId, info.position);
  });

  linksContainer.addEventListener('dragend', () => {
    state.dragLinkId = null;
    resetHoverExpand();
    clearDropIndicators();
    linksContainer.querySelectorAll('.dragging').forEach((el) => el.classList.remove('dragging'));
  });

  const catDropRootEl = $('cat-drop-root');
  sidebarCats.addEventListener('dragstart', (e) => {
    const row = e.target.closest('[data-cat-path]');
    if (!row) return;
    state.dragSourceCat = row.dataset.catPath;
    state.dragLinkId = null;
    row.classList.add('dragging');
    catDropRootEl?.classList.remove('hidden');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', state.dragSourceCat);
    }
  });

  if (catDropRootEl) {
    catDropRootEl.addEventListener('dragover', (e) => {
      if (!state.dragSourceCat) return;
      e.preventDefault();
      catDropRootEl.classList.add('drop-inside');
    });
    catDropRootEl.addEventListener('dragleave', () => {
      catDropRootEl.classList.remove('drop-inside');
    });
    catDropRootEl.addEventListener('drop', async (e) => {
      e.preventDefault();
      catDropRootEl.classList.remove('drop-inside');
      catDropRootEl.classList.add('hidden');
      const src = state.dragSourceCat;
      state.dragSourceCat = null;
      if (!src) return;
      const res = moveCategory(state.data, src, '', 'root');
      if (!res.moved) {
        if (res.reason === 'duplicate') showToast(t().categoryDuplicate);
        return;
      }
      if (state.selectedCategory === src || isDescendantOrSelf(state.selectedCategory, src)) {
        state.selectedCategory = res.newPath;
      }
      renderAll();
      await persistData();
      showToast(t().categoryMoved(res.newPath));
    });
  }

  sidebarCats.addEventListener('dragover', (e) => {
    if (state.dragLinkId) {
      const row = e.target.closest('[data-cat-path]');
      clearDropIndicators();
      if (!row) {
        resetHoverExpand();
        return;
      }
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      row.classList.add('drop-inside');
      scheduleHoverExpand(row.dataset.catPath);
      return;
    }

    if (!state.dragSourceCat) return;
    const info = getDropTargetInfo(e);
    clearDropIndicators();
    if (!info) {
      resetHoverExpand();
      return;
    }
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    if (info.position === 'before') info.el.classList.add('drop-before');
    else if (info.position === 'after') info.el.classList.add('drop-after');
    else {
      info.el.classList.add('drop-inside');
      scheduleHoverExpand(info.targetPath);
    }
  });

  sidebarCats.addEventListener('dragleave', (e) => {
    if (!sidebarCats.contains(e.relatedTarget)) {
      clearDropIndicators();
      resetHoverExpand();
    }
  });

  sidebarCats.addEventListener('drop', async (e) => {
    e.preventDefault();
    resetHoverExpand();

    if (state.dragLinkId) {
      const row = e.target.closest('[data-cat-path]');
      const linkId = state.dragLinkId;
      clearDropIndicators();
      state.dragLinkId = null;
      if (row) {
        await assignLinkCategory(linkId, row.dataset.catPath);
      }
      return;
    }

    const info = getDropTargetInfo(e);
    const src = state.dragSourceCat;
    clearDropIndicators();
    state.dragSourceCat = null;
    if (!src || !info) return;

    const res = moveCategory(state.data, src, info.targetPath, info.position);
    if (!res.moved) {
      if (res.reason === 'duplicate') showToast(t().categoryDuplicate);
      return;
    }
    if (info.position === 'inside' && info.targetPath) {
      expandCategoryBranch(info.targetPath);
    }
    if (state.selectedCategory === src || isDescendantOrSelf(state.selectedCategory, src)) {
      state.selectedCategory = res.newPath;
    }
    catDropRootEl?.classList.add('hidden');
    renderAll();
    await persistData();
    showToast(t().categoryMoved(res.newPath));
  });

  sidebarCats.addEventListener('dragend', () => {
    state.dragSourceCat = null;
    catDropRootEl?.classList.add('hidden');
    catDropRootEl?.classList.remove('drop-inside');
    resetHoverExpand();
    clearDropIndicators();
    sidebarCats.querySelectorAll('.dragging').forEach((el) => el.classList.remove('dragging'));
  });

  // Category creation & Mobile Category Picker
  $('btn-toggle-cat-input').addEventListener('click', () => {
    $('new-cat-form').classList.toggle('hidden');
    if (!$('new-cat-form').classList.contains('hidden')) {
      $('inp-new-cat').value = '';
      $('inp-new-cat').focus();
    }
  });
  $('btn-save-cat').addEventListener('click', async () => {
    await addCategory($('inp-new-cat').value);
    $('new-cat-form').classList.add('hidden');
  });
  $('inp-new-cat').addEventListener('keydown', async (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      await addCategory($('inp-new-cat').value);
      $('new-cat-form').classList.add('hidden');
    }
  });
  $('mobile-screen-banner').addEventListener('click', (e) => {
    if (e.target.closest('#mobile-banner-search-wrap, #btn-mobile-banner-search')) return;
    if ($('mobile-screen-banner').classList.contains('is-clickable')) {
      openMobileCatPicker();
    }
  });
  $('mobile-screen-banner').addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && $('mobile-screen-banner').classList.contains('is-clickable')) {
      e.preventDefault();
      openMobileCatPicker();
    }
  });
  $('fab-mobile-add-cat').addEventListener('click', () => openCatModal(''));
  $('btn-close-cat-modal').addEventListener('click', closeCatModal);
  $('btn-cancel-cat').addEventListener('click', closeCatModal);
  $('cat-modal').addEventListener('click', (e) => {
    if (e.target === $('cat-modal')) closeCatModal();
  });
  $('cat-form').addEventListener('submit', handleSaveCatModal);

  // Delete Category confirmation modal
  $('btn-close-del-cat-modal').addEventListener('click', closeDeleteCatModal);
  $('btn-del-cat-cancel').addEventListener('click', closeDeleteCatModal);
  $('delete-cat-modal').addEventListener('click', (e) => {
    if (e.target === $('delete-cat-modal')) closeDeleteCatModal();
  });
  $('del-opt-move-card').addEventListener('click', (e) => {
    if (e.target.closest('#del-cat-target-wrap')) return;
    state.delCatMode = 'move';
    renderDeleteCatModal();
  });
  $('del-opt-delete-card').addEventListener('click', () => {
    state.delCatMode = 'delete';
    if (state.openDropdown === 'delCatTarget') state.openDropdown = null;
    renderDeleteCatModal();
  });
  $('btn-del-cat-confirm').addEventListener('click', confirmDeleteCategory);

  // Add / Edit link modal
  $('btn-add-link').addEventListener('click', () => openLinkModal(null));
  $('fab-mobile-add-link').addEventListener('click', () => openLinkModal(null));
  $('btn-close-link-modal').addEventListener('click', closeLinkModal);
  $('btn-cancel-link').addEventListener('click', closeLinkModal);
  $('btn-fetch-preview').addEventListener('click', handleFetchPreview);
  $('link-form').addEventListener('submit', handleSaveLink);

  // Storage & Settings Actions
  $('storage-status-pill').addEventListener('click', () => navigateSection('storage'));
  $('storage-alert-banner').addEventListener('click', () => navigateSection('storage'));
  $('btn-settings-sync-back').addEventListener('click', async () => {
    const prev = navCursor > 0 ? navStack[navCursor - 1] : null;
    if (prev && prev.snap?.syncOpen) {
      handleBackAction();
    } else {
      state.settingsReturnToSync = false;
      await openSyncView();
    }
  });
  $('btn-logout-lock').addEventListener('click', requestLockApp);
  $('btn-logout-drive').addEventListener('click', disconnectCurrentCloudDrive);
  $('btn-copy-about').addEventListener('click', async () => {
    if (!cachedAboutSummary) await renderAboutPane();
    try {
      await navigator.clipboard.writeText(cachedAboutSummary);
      showToast(t().aboutCopiedToast);
    } catch {
      showToast(t().aboutVersionLbl + ': v' + APP_CONFIG.appVersion);
    }
  });
  phoneMediaQuery.addEventListener('change', () => {
    if (!isPhoneViewport()) {
      state.mobileCatPickerOpen = false;
      state.mobileSearchOpen = false;
      state.mobileNavOpen = false;
    }
    renderAll();
  });
  $('link-modal').addEventListener('click', (e) => {
    if (e.target === $('link-modal')) closeLinkModal();
  });
  $('inp-custom-wp').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      state.settings.customWallpaper = reader.result;
      await persistSettings();
      applyWallpaper();
      renderSettingsView();
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  });
  themeMediaQuery.addEventListener('change', () => {
    if (state.settings.theme === 'auto') {
      applyTheme();
      if (isSettingsSection()) renderSettingsView();
    }
  });
  const shouldAutoRefreshBing = () =>
    (!state.settings.customWallpaper && normalizeWallpaperId(state.settings.wallpaper) === 'wp-bing') ||
    state.activeSection === 'general';

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && shouldAutoRefreshBing()) {
      const isBingStale =
        !state.bingImageUrl ||
        state.bingImageMkt !== getBingMarket() ||
        Date.now() - state.bingImageCheckedAt >= BING_APPEARANCE_STALE_MS;
      refreshBingDailyImage(isBingStale);
    }
    if (!document.hidden && (state.settings.provider === 'googleDrive' || state.settings.provider === 'oneDrive')) {
      trySilentProviderRefresh(state.settings).then((ok) => {
        if (ok) updateStorageBadge();
      });
    }
  });
  window.addEventListener('online', () => {
    if (shouldAutoRefreshBing()) {
      refreshBingDailyImage(true);
    }
  });

  // Storage settings
  $('inp-expected-email').addEventListener('change', async (e) => {
    state.settings.expectedEmail = e.target.value.trim();
    await persistSettings();
  });
  $('btn-pick-local-file').addEventListener('click', async () => {
    try {
      const handle = await pickExistingLocalFile();
      showToast(t().localFileLinked(handle.name));
      await updateStorageBadge();
      if (isSettingsSection()) renderSettingsView();
    } catch (err) {
      showToast(err.message);
    }
  });
  $('btn-create-local-file').addEventListener('click', async () => {
    try {
      const handle = await createNewLocalFile();
      showToast(t().localFileLinked(handle.name));
      await persistData(true);
      if (isSettingsSection()) renderSettingsView();
    } catch (err) {
      showToast(err.message);
    }
  });
  $('btn-connect-drive').addEventListener('click', () => connectProviderOnly());
  $('btn-disconnect-drive').addEventListener('click', disconnectCurrentCloudDrive);
  $('btn-sync-avatar').addEventListener('click', async () => {
    if (!state.syncOpen) await openSyncView();
    else await refreshSyncComparison();
  });

  // Dedicated Import / Export pane (JSON, CSV, TXT)
  document.querySelectorAll('[data-transfer-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.transferMode = btn.dataset.transferMode;
      renderTransferPane();
    });
  });
  document.querySelectorAll('[data-transfer-fmt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.transferFormat = btn.dataset.transferFmt;
      renderTransferPane();
    });
  });
  $('btn-transfer-export-action').addEventListener('click', () => {
    downloadExportFile(state.transferFormat, state.data);
    showToast(t().exportSuccess(state.transferFormat, state.data.links.length));
  });

  $('inp-import-file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const imported = importByFormat(state.transferFormat, text, t().generalCategory);

      if (!Array.isArray(imported.links) || imported.links.length === 0) {
        throw new Error('No links found in file');
      }

      if ($('chk-import-replace').checked) {
        state.data = imported;
      } else {
        const existingUrls = new Set(state.data.links.map((l) => l.url));
        const newLinks = imported.links.filter((l) => !existingUrls.has(l.url));
        const catSet = new Set([...state.data.categories, ...(imported.categories || [])]);
        state.data.categories = Array.from(catSet);
        state.data.links = [...newLinks, ...state.data.links];
      }

      state.activeSection = 'recent';
      collapseAllParents();
      renderAll();
      await persistData(true);
      showToast(t().importedCount(imported.links.length));
    } catch (err) {
      showToast(err.message);
    } finally {
      e.target.value = '';
    }
  });

  // Biometrics & PIN
  $('btn-register-bio').addEventListener('click', async () => {
    try {
      const label = state.settings.expectedEmail || 'babel-hub-user';
      const credId = await registerBiometric(label);
      state.settings.webauthnCredId = credId;
      await persistSettings();
      renderSettingsView();
      showToast(t().biometricRegistered);
    } catch (err) {
      showToast(err.message);
    }
  });
  $('btn-disable-bio').addEventListener('click', async () => {
    state.settings.webauthnCredId = null;
    await persistSettings();
    renderSettingsView();
  });
  $('btn-set-pin').addEventListener('click', async () => {
    const pin = $('inp-new-pin').value.trim();
    if (!/^\d{4,8}$/.test(pin)) {
      showToast(t().pinPlaceholder);
      return;
    }
    const { salt, hash } = await hashPin(pin);
    state.settings.pinSalt = salt;
    state.settings.pinHash = hash;
    $('inp-new-pin').value = '';
    await persistSettings();
    renderSettingsView();
    showToast(t().pinActive);
  });
  $('btn-clear-pin').addEventListener('click', async () => {
    state.settings.pinSalt = null;
    state.settings.pinHash = null;
    await persistSettings();
    renderSettingsView();
  });

  // Lock screen modal & keypad
  $('btn-close-sec-modal').addEventListener('click', closeSecuritySetupModal);
  $('btn-sec-modal-close').addEventListener('click', closeSecuritySetupModal);
  $('security-setup-modal').addEventListener('click', (e) => {
    if (e.target === $('security-setup-modal')) closeSecuritySetupModal();
  });
  $('btn-sec-modal-go').addEventListener('click', () => {
    closeSecuritySetupModal();
    navigateSection('security');
  });
  $('btn-unlock-bio').addEventListener('click', tryUnlockBiometric);
  document.querySelectorAll('[data-digit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.pinEntry.length >= 8) return;
      state.pinEntry += btn.dataset.digit;
      updatePinDisplay();
    });
  });
  $('btn-pin-back').addEventListener('click', () => {
    state.pinEntry = state.pinEntry.slice(0, -1);
    updatePinDisplay();
  });
  $('btn-pin-submit').addEventListener('click', tryUnlockPin);

  // Escape key and hardware/browser Back & Forward (popstate) navigation
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      handleBackAction();
    }
  });
  window.addEventListener('popstate', async (e) => {
    if (ignoringPopCount > 0) {
      ignoringPopCount -= 1;
      return;
    }
    if (state.locked) return;
    const st = e.state;
    if (st && st.snap) {
      const idx = navStack.findIndex((x) => x.id === st.glasslinksToken);
      if (idx >= 0) {
        navCursor = idx;
      } else {
        navStack.push({ id: st.glasslinksToken ?? ++historySeq, kind: st.kind || 'nav', snap: st.snap });
        if (navStack.length > 40) navStack.shift();
        navCursor = navStack.length - 1;
      }
      await restoreViewSnapshot(st.snap);
      return;
    }
    if (navCursor > 0) {
      navCursor -= 1;
      await restoreViewSnapshot(navStack[navCursor].snap);
    }
  });

  // PWA install prompt & Integrated Install screen (Windows / Android QR)
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    if (state.activeSection === 'install') renderInstallPane();
  });
  document.querySelectorAll('[data-install-target]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.installTarget = btn.dataset.installTarget;
      renderInstallPane();
    });
  });
  const triggerDeferredInstall = async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    renderInstallPane();
  };
  $('btn-install-win-go').addEventListener('click', triggerDeferredInstall);
  $('btn-install-and-go').addEventListener('click', triggerDeferredInstall);
  $('btn-install-copy-url').addEventListener('click', async () => {
    const url = getInstallAppUrl();
    try {
      await navigator.clipboard.writeText(url);
      showToast(t().installCopiedToast);
    } catch {
      showToast(url);
    }
  });
  $('lnk-bookmarklet').addEventListener('click', (e) => {
    e.preventDefault();
    showToast(t().bookmarkletClickHint);
  });
  $('lnk-bookmarklet').addEventListener('dragstart', () => {
    $('lnk-bookmarklet').setAttribute('href', buildBookmarkletHref());
    $('lnk-bookmarklet').setAttribute('title', t().bookmarkletLinkLabel);
  });
}

async function init() {
  const savedSettings = await kvGet('settings', null);
  state.settings = { ...DEFAULT_SETTINGS, ...(savedSettings || {}) };
  state.settings.wallpaper = normalizeWallpaperId(state.settings.wallpaper);
  if (!['browser', 'localFile', 'googleDrive', 'oneDrive'].includes(state.settings.provider)) {
    state.settings.provider = 'browser';
    await persistSettings();
  }
  await restoreStorageSessions();
  state.babelAssetsWallpapers = await getCachedBabelAssetsWallpapers();
  const cachedBing = await kvGet(BING_CACHE_KEY, null);
  if (cachedBing?.url) {
    state.bingImageUrl = cachedBing.url;
    state.bingImageCheckedAt = Number(cachedBing.checkedAt) || 0;
    state.bingImageMkt = cachedBing.mkt || '';
  }

  const dict = t();
  const savedData = await kvGet('data', null);
  state.data = savedData || createSeedData(dict.defaultCategories);
  if (!savedData) {
    await kvSet('data', state.data);
  }
  collapseAllParents();

  const quickAdd = extractQuickAddFromLocation();
  if (quickAdd) {
    state.pendingQuickAdd = quickAdd;
  }

  wireEvents();
  renderAll();
  initHistoryBase();
  refreshBabelAssetsWallpapers();
  if (!state.settings.customWallpaper && state.settings.wallpaper === 'wp-bing') {
    refreshBingDailyImage(true);
  }

  if (state.settings.provider === 'googleDrive' || state.settings.provider === 'oneDrive') {
    trySilentProviderRefresh(state.settings).then((ok) => {
      if (ok) updateStorageBadge();
    });
  }

  if (state.settings.webauthnCredId || state.settings.pinHash) {
    showLockScreen();
  } else {
    openPendingQuickAdd();
  }

  if ('serviceWorker' in navigator && (window.isSecureContext || location.hostname === 'localhost')) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let swReloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !swReloaded) {
        swReloaded = true;
        location.reload();
      }
    });
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // Automatic silent Cloud Drive (Google Drive / OneDrive) token renewal before expiration
  setInterval(() => {
    if (!document.hidden && (state.settings.provider === 'googleDrive' || state.settings.provider === 'oneDrive')) {
      trySilentProviderRefresh(state.settings).then((ok) => {
        if (ok) updateStorageBadge();
      });
    }
  }, 5 * 60 * 1000);

  // Automatic check for Bing Image of the Day when active or viewing Appearance
  setInterval(() => {
    if (
      !document.hidden &&
      ((!state.settings.customWallpaper && normalizeWallpaperId(state.settings.wallpaper) === 'wp-bing') ||
        state.activeSection === 'general')
    ) {
      refreshBingDailyImage(true);
    }
  }, BING_POLL_INTERVAL_MS);
}

init();
