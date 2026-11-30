import { isWebAuthnSupported, registerBiometric, verifyBiometric } from './auth/auth.js';
import { APP_CONFIG } from './config.js';
import {
  buildCategoryTree,
  deleteCategoryPath,
  ensureHierarchy,
  getCategoryLeaf,
  isDescendantOrSelf,
  matchesCategoryFilter,
  moveCategory,
  normalizeCategoryPath,
  renameCategoryPath
} from './core/categories.js';
import { downloadExportFile, importByFormat } from './core/dataImport.js';
import { hashPin, verifyPinHash } from './core/crypto.js';
import { createSeedData, DEFAULT_SETTINGS, kvGet, kvSet } from './core/db.js';
import { fetchLinkPreview, getFaviconUrl, getHost, normalizeUrl, pickTint } from './core/preview.js';
import { renderQrSvg } from './core/qr.js';
import { getDictionary, LOCALES, resolveLocale } from './i18n/index.js';
import {
  connectStorageProvider,
  createNewLocalFile,
  DEFAULT_KDRIVE_FILE_PATH,
  disconnectStorageProvider,
  getKDriveSession,
  getStorageStatus,
  isFileSystemAccessSupported,
  KDRIVE_APPS_SCRIPT_CODE,
  loadRemoteData,
  pickExistingLocalFile,
  restoreStorageSessions,
  saveRemoteData,
  trySilentProviderRefresh
} from './storage/provider.js';

const WALLPAPERS = [
  { id: 'wp-aurora', key: 'aurora', cls: 'wp-aurora' },
  { id: 'wp-ocean', key: 'ocean', cls: 'wp-ocean' },
  { id: 'wp-sunset', key: 'sunset', cls: 'wp-sunset' },
  { id: 'wp-forest', key: 'forest', cls: 'wp-forest' },
  { id: 'wp-amethyst', key: 'amethyst', cls: 'wp-amethyst' },
  { id: 'wp-obsidian', key: 'obsidian', cls: 'wp-obsidian' },
  { id: 'wp-spring', key: 'spring', cls: 'wp-spring' },
  { id: 'wp-summer', key: 'summer', cls: 'wp-summer' },
  { id: 'wp-autumn', key: 'autumn', cls: 'wp-autumn' },
  { id: 'wp-winter', key: 'winter', cls: 'wp-winter' },
  { id: 'wp-starry', key: 'starry', cls: 'wp-starry' },
  { id: 'wp-bing', key: 'bing', cls: 'wp-bing' }
];
const BING_CACHE_KEY = 'bing_daily_cache';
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

const state = {
  settings: { ...DEFAULT_SETTINGS },
  data: null,
  activeCategory: 'recent',
  mobileCatPickerOpen: false,
  mobileSearchOpen: false,
  mobileSettingsSubOpen: false,
  settingsOpen: false,
  settingsReturnToSync: false,
  syncOpen: false,
  syncLoading: false,
  syncRemoteData: null,
  syncRemoteReady: false,
  syncRemoteError: '',
  settingsTab: 'general',
  openDropdown: null,
  modalLinkCategory: '',
  collapsedCats: new Set(),
  bingImageUrl: null,
  dragSourceCat: null,
  dragLinkId: null,
  editingLinkId: null,
  transferMode: 'export',
  transferFormat: 'txt',
  locked: false,
  pinEntry: '',
  deferredInstallPrompt: null,
  installTarget: 'windows'
};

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
    try {
      await saveRemoteData(state.settings, state.data);
    } catch (err) {
      showToast(t().syncError(err.message));
    }
  }
  await updateStorageBadge();
}

function resolveTheme(setting = state.settings.theme) {
  if (setting === 'light' || setting === 'dark') return setting;
  return themeMediaQuery.matches ? 'light' : 'dark';
}

function applyTheme() {
  const resolved = resolveTheme();
  document.documentElement.setAttribute('data-theme', resolved);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', resolved === 'light' ? '#e2e8f0' : '#111c3a');
  }
}

function getLocalDateKey() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

async function fetchBingDailyImage(force = false) {
  const today = getLocalDateKey();
  const cached = await kvGet(BING_CACHE_KEY, null);
  if (cached?.url) {
    state.bingImageUrl = cached.url;
  }
  if (!force && cached?.date === today && cached?.url) {
    return cached.url;
  }
  if (!navigator.onLine) {
    return cached?.url || null;
  }

  const mkt = resolveLocale(state.settings.lang) === 'fr' ? 'fr-FR' : 'en-US';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(
      `https://bing.biturl.top/?resolution=1920&format=json&index=0&mkt=${mkt}`,
      { signal: controller.signal }
    );
    if (!res.ok) throw new Error('Bing API unavailable');
    const data = await res.json();
    if (data?.url) {
      state.bingImageUrl = data.url;
      await kvSet(BING_CACHE_KEY, { date: today, url: data.url });
      return data.url;
    }
  } catch {
    const fallbackUrl = `https://bing.biturl.top/?resolution=1920&format=image&index=0&mkt=${mkt}&d=${today}`;
    state.bingImageUrl = cached?.url || fallbackUrl;
    return state.bingImageUrl;
  } finally {
    clearTimeout(timer);
  }
  return cached?.url || null;
}

function applyWallpaper() {
  const el = $('app-backdrop');
  WALLPAPERS.forEach((w) => el.classList.remove(w.cls));

  if (state.settings.customWallpaper) {
    el.style.backgroundImage = `url("${state.settings.customWallpaper}")`;
    return;
  }

  const wp = state.settings.wallpaper || 'wp-aurora';
  if (wp === 'wp-bing') {
    el.classList.add('wp-bing');
    if (state.bingImageUrl) {
      el.style.backgroundImage = `url("${state.bingImageUrl}")`;
    } else {
      el.style.backgroundImage = '';
    }
    fetchBingDailyImage().then((url) => {
      if (url && !state.settings.customWallpaper && state.settings.wallpaper === 'wp-bing') {
        el.style.backgroundImage = `url("${url}")`;
        if (state.settingsOpen && state.settingsTab === 'general') {
          renderSettingsView();
        }
      }
    });
    return;
  }

  el.style.backgroundImage = '';
  el.classList.add(wp);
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

  const mobileStorageSub = $('lbl-mobile-menu-storage-sub');
  if (mobileStorageSub) mobileStorageSub.textContent = status.label;
}

function applyTranslations() {
  const dict = t();
  const resolved = resolveLocale(state.settings.lang);
  document.documentElement.lang = resolved;

  $('brand-title').textContent = dict.appName;
  $('lbl-install').textContent = dict.installApp;
  $('lbl-categories').textContent = dict.categories;
  $('lbl-lang-badge').textContent =
    state.settings.lang === 'auto' ? `AUTO (${resolved.toUpperCase()})` : resolved.toUpperCase();
  $('search-input').placeholder = dict.searchPlaceholder;
  $('mobile-search-input').placeholder = dict.searchPlaceholder;
  $('btn-clear-search').title = dict.clearSearch;
  $('btn-mobile-search-close').title = dict.clearSearch;
  $('btn-mobile-search').title = dict.searchPlaceholder;
  $('btn-mobile-add-link').title = dict.addLink;
  $('lbl-view-tiles').textContent = dict.viewTiles;
  $('lbl-view-list').textContent = dict.viewList;
  $('lbl-view-compact').textContent = dict.viewCompact;
  $('lbl-add-link').textContent = dict.addLink;
  $('btn-lock').title = dict.lockApp;
  $('btn-sync').title = dict.syncNow;
  $('btn-settings').title = dict.settingsTitle;
  $('lbl-mobile-cat-back').textContent = dict.backShort;
  $('lbl-mobile-cat-title').textContent = dict.categories;
  $('btn-mobile-add-cat').title = dict.addCategory;
  $('inp-mobile-new-cat').placeholder = dict.addCategory;

  // Link modal
  $('lbl-field-name').textContent = dict.fieldName;
  $('lbl-field-url').textContent = dict.fieldUrl;
  $('lbl-field-cat').textContent = dict.fieldCategory;
  $('lbl-field-desc').textContent = dict.fieldDesc;
  $('lbl-field-img').textContent = dict.fieldPreviewImg;
  $('btn-fetch-preview').textContent = dict.fetchPreview;
  $('btn-cancel-link').textContent = dict.cancel;
  $('btn-save-link').textContent = dict.save;

  // Security setup modal
  $('lbl-sec-modal-title').textContent = dict.securityModalTitle;
  $('lbl-sec-modal-desc').textContent = dict.securityModalDesc;
  $('btn-sec-modal-close').textContent = dict.securityModalCloseBtn;
  $('btn-sec-modal-go').textContent = dict.securityModalGoBtn;

  // Install modal
  $('lbl-install-modal-title').textContent = dict.installModalTitle;
  $('lbl-install-modal-desc').textContent = isAndroidDevice() ? dict.installAndDirectDesc : dict.installModalDesc;
  $('lbl-install-win-title').textContent = dict.installWinTitle;
  $('lbl-install-win-sub').textContent = dict.installWinSub;
  $('lbl-install-and-title').textContent = dict.installAndTitle;
  $('lbl-install-and-sub').textContent = dict.installAndSub;
  $('btn-install-win-go').textContent = dict.installWinBtn;
  $('btn-install-win-close').textContent = dict.securityModalCloseBtn;
  $('btn-install-and-go').textContent = dict.installAndBtn;
  $('lbl-install-and-note').textContent = dict.installAndNote;
  $('btn-install-copy-url').textContent = dict.installCopyBtn;
  $('btn-install-modal-close').textContent = dict.securityModalCloseBtn;
  if (!$('install-modal').classList.contains('hidden')) renderInstallModal();

  // Settings integrated navigation & panes
  $('lbl-back-links').textContent = state.settingsReturnToSync ? dict.backToSync : dict.backToLinks;
  $('lbl-mobile-back').textContent = state.settingsReturnToSync ? dict.backToSync : dict.backShort;
  $('lbl-mobile-sub-back').textContent = dict.settingsTitle;
  $('lbl-settings-title').textContent = dict.settingsTitle;
  $('lbl-mobile-settings-title').textContent = dict.settingsTitle;
  $('lbl-side-general').textContent = dict.sideGeneral;
  $('lbl-side-storage').textContent = dict.sideStorage;
  $('lbl-side-transfer').textContent = dict.sideTransfer;
  $('lbl-side-security').textContent = dict.sideSecurity;
  $('lbl-side-about').textContent = dict.sideAbout;
  $('lbl-side-logout').textContent = dict.sideLogout;
  $('lbl-mobile-menu-general').textContent = dict.sideGeneral;
  $('lbl-mobile-menu-storage').textContent = dict.sideStorage;
  $('lbl-mobile-menu-transfer').textContent = dict.sideTransfer;
  $('lbl-mobile-menu-security').textContent = dict.sideSecurity;
  $('lbl-mobile-menu-security-sub').textContent = dict.mobileSecuritySub;
  $('lbl-mobile-menu-about').textContent = dict.sideAbout;
  $('lbl-mobile-menu-about-sub').textContent = `v${APP_CONFIG.appVersion} · ${detectShortOs()}`;
  $('lbl-mobile-menu-install').textContent = dict.installApp;
  $('lbl-mobile-menu-install-sub').textContent = isAndroidDevice() ? dict.mobileInstallAndroidSub : dict.mobileInstallSub;
  $('lbl-mobile-menu-logout').textContent = dict.sideLogout;
  $('lbl-mobile-menu-logout-sub').textContent = dict.mobileLogoutSub;
  $('lbl-settings-viewmode').textContent = dict.viewModeLabel;
  $('lbl-set-vm-tiles').textContent = dict.viewTiles;
  $('lbl-set-vm-list').textContent = dict.viewList;
  $('lbl-set-vm-compact').textContent = dict.viewCompact;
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
  $('lbl-language').textContent = dict.languageLabel;
  $('lbl-wallpaper').textContent = dict.wallpaperLabel;
  $('lbl-auto-preview').textContent = dict.autoPreviewLabel;
  $('lbl-provider').textContent = dict.providerLabel;
  $('lbl-storage-conn-title').textContent = dict.storageConnectionTitle;
  $('lbl-storage-hint').textContent = dict.storageHint;
  $('lbl-local-unsupported').textContent = dict.localFileUnsupportedNote;
  $('btn-pick-local-file').textContent = dict.pickLocalFile;
  $('btn-create-local-file').textContent = dict.createLocalFile;
  $('lbl-kdrive-note').textContent = dict.providerKDriveNote;
  $('btn-kdrive-mode-apps').textContent = dict.kdriveModeAppsLabel;
  $('btn-kdrive-mode-webdav').textContent = dict.kdriveModeWebdavLabel;
  $('lbl-kdrive-proxy').textContent = dict.kdriveProxyLabel;
  $('inp-kdrive-proxy').placeholder = dict.kdriveProxyPlaceholder;
  $('btn-copy-kdrive-script').textContent = dict.kdriveCopyScriptBtn;
  $('lbl-kdrive-email').textContent = dict.kdriveEmailLabel;
  $('inp-kdrive-email').placeholder = dict.kdriveEmailPlaceholder;
  $('lbl-kdrive-path').textContent = dict.kdrivePathLabel;
  $('inp-kdrive-path').placeholder = DEFAULT_KDRIVE_FILE_PATH;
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

function getRecentLinks() {
  return [...state.data.links]
    .filter((l) => l.lastUsedAt)
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
    .slice(0, RECENT_LIMIT);
}

function renderCategories() {
  const dict = t();
  const links = state.data.links;
  const recentCount = getRecentLinks().length;
  state.data.categories = ensureHierarchy(state.data.categories);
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

  const allActive = state.activeCategory === 'all' ? 'active' : '';
  const recentActive = state.activeCategory === 'recent' ? 'active' : '';
  const rootRow = `
    <div class="cat-btn ${recentActive}" data-select-cat="recent">
      <span class="cat-spacer" style="display:inline-flex; align-items:center; justify-content:center;">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#fcd34d" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
      </span>
      <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; flex:1;">${escapeHtml(dict.recentCategory)}</span>
      <span class="cat-count">${recentCount}</span>
    </div>
    <div class="cat-btn ${allActive}" data-select-cat="all" data-drop-root="true" title="${escapeHtml(dict.categoryDropRootHint)}">
      <span class="cat-spacer"></span>
      <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; flex:1;">${escapeHtml(dict.allCategories)}</span>
      <span class="cat-count">${links.length}</span>
    </div>
  `;

  const treeRows = visibleNodes
    .map((node) => {
      const active = state.activeCategory === node.path ? 'active' : '';
      const count = links.filter((l) => isDescendantOrSelf(l.category, node.path)).length;
      const hasChildren = node.children.length > 0;
      const isCollapsed = state.collapsedCats.has(node.path);
      const chevron = hasChildren
        ? `<button class="cat-chevron" data-toggle-cat="${escapeHtml(node.path)}" type="button">${isCollapsed ? '▸' : '▾'}</button>`
        : `<span class="cat-spacer"></span>`;

      const canDelete = state.data.categories.length > 1;
      const actions = `<span class="cat-actions-mini">
             <button class="mini-action-btn" data-add-subcat="${escapeHtml(node.path)}" type="button" title="${escapeHtml(dict.addSubcategory)}">+</button>
             <button class="mini-action-btn" data-rename-cat="${escapeHtml(node.path)}" type="button" title="${escapeHtml(dict.renameCategory)}">✎</button>
             ${canDelete ? `<button class="mini-action-btn" data-del-cat="${escapeHtml(node.path)}" type="button" title="${escapeHtml(dict.deleteLink)}">✕</button>` : ''}
           </span>`;

      return `
        <div class="cat-btn ${active}" style="--depth: ${node.depth};" draggable="true" data-cat-path="${escapeHtml(node.path)}" data-select-cat="${escapeHtml(node.path)}">
          ${chevron}
          <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; flex:1;" title="${escapeHtml(node.path)}">${escapeHtml(node.leaf)}</span>
          ${actions}
          <span class="cat-count">${count}</span>
        </div>
      `;
    })
    .join('');

  $('sidebar-cats').innerHTML = rootRow + treeRows;

  const currentCatName =
    state.activeCategory === 'recent'
      ? dict.recentCategory
      : state.activeCategory === 'all'
      ? dict.allCategories
      : state.activeCategory;
  $('lbl-mobile-current-cat').textContent = currentCatName;

  const mobilePickerItems = [
    { key: 'recent', label: dict.recentCategory, icon: '🕒', count: recentCount, depth: 0 },
    { key: 'all', label: dict.allCategories, icon: '', count: links.length, depth: 0 },
    ...state.data.categories.map((c) => ({
      key: c,
      label: getCategoryLeaf(c),
      icon: '',
      count: links.filter((l) => isDescendantOrSelf(l.category, c)).length,
      depth: c.split(' / ').length - 1
    }))
  ];

  $('mobile-cat-picker-list').innerHTML = mobilePickerItems
    .map((c) => {
      const active = state.activeCategory === c.key ? 'active' : '';
      return `
        <button class="mobile-cat-row ${active}" style="--depth: ${c.depth};" data-mobile-select-cat="${escapeHtml(c.key)}" type="button">
          <span style="display:flex; align-items:center; gap:8px; min-width:0; flex:1;">
            ${c.icon ? `<span>${c.icon}</span>` : ''}
            <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(c.label)}</span>
          </span>
          <span class="cat-count">${c.count}</span>
        </button>
      `;
    })
    .join('');

  $('lbl-total-links').textContent = dict.linksCount(links.length);
}

function renderLinks() {
  const dict = t();
  const isPhone = isPhoneViewport();
  const q = (isPhone ? $('mobile-search-input').value : $('search-input').value).trim().toLowerCase();
  $('btn-clear-search').classList.toggle('hidden', $('search-input').value.trim().length === 0);

  $('mobile-cat-trigger').classList.toggle('hidden', state.mobileSearchOpen);
  $('mobile-search-box').classList.toggle('hidden', !state.mobileSearchOpen);
  $('btn-mobile-search').classList.toggle(
    'active',
    isPhone && state.mobileSearchOpen && !state.settingsOpen && !state.syncOpen
  );

  ['tiles', 'list', 'compact'].forEach((m) => {
    $(`view-${m}`).classList.toggle('active', state.settings.viewMode === m);
  });
  document.querySelectorAll('[data-set-viewmode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.setViewmode === state.settings.viewMode);
  });

  // Global search applies across ALL links regardless of the selected category
  const baseLinks = q
    ? state.data.links
    : state.activeCategory === 'recent'
    ? getRecentLinks()
    : state.data.links.filter((l) => matchesCategoryFilter(l.category, state.activeCategory));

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
    const msg = q ? dict.emptySearch : dict.emptyLinks;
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
            <div class="card-actions">
              <button class="card-action-btn" data-edit-link="${escapeHtml(l.id)}" type="button" title="${escapeHtml(dict.editLink)}">✎</button>
              <button class="card-action-btn delete" data-del-link="${escapeHtml(l.id)}" type="button" title="${escapeHtml(dict.deleteLink)}">✕</button>
            </div>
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
              <button class="card-action-btn" data-edit-link="${escapeHtml(l.id)}" type="button" title="${escapeHtml(dict.editLink)}">✎</button>
              <button class="card-action-btn delete" data-del-link="${escapeHtml(l.id)}" type="button" title="${escapeHtml(dict.deleteLink)}">✕</button>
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
              <div class="card-actions">
                <button class="card-action-btn" data-edit-link="${escapeHtml(l.id)}" type="button" title="${escapeHtml(dict.editLink)}">✎</button>
                <button class="card-action-btn delete" data-del-link="${escapeHtml(l.id)}" type="button" title="${escapeHtml(dict.deleteLink)}">✕</button>
              </div>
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
  renderLinks();
  if (state.settingsOpen) {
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
  if (state.activeCategory === 'recent') {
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

function renderLinkCategoryDropdown() {
  const options = state.data.categories.map((c) => ({ value: c, label: c }));
  if (!state.data.categories.includes(state.modalLinkCategory)) {
    state.modalLinkCategory = state.data.categories[0] || t().generalCategory;
  }
  renderGlassDropdown('dd-link-cat', 'linkCat', options, state.modalLinkCategory);
}

function openLinkModal(linkId = null) {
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
    state.modalLinkCategory = state.data.categories.includes(link.category)
      ? link.category
      : state.data.categories[0];
  } else {
    $('link-modal-title').textContent = dict.modalAddLink;
    $('inp-link-name').value = '';
    $('inp-link-url').value = '';
    $('inp-link-desc').value = '';
    $('inp-link-img').value = '';
    state.modalLinkCategory =
      state.activeCategory !== 'all' &&
      state.activeCategory !== 'recent' &&
      state.data.categories.includes(state.activeCategory)
        ? state.activeCategory
        : state.data.categories[0];
  }

  renderLinkCategoryDropdown();
  $('link-modal').classList.remove('hidden');
  $('inp-link-name').focus();
}

function closeLinkModal() {
  state.editingLinkId = null;
  if (state.openDropdown === 'linkCat') state.openDropdown = null;
  $('link-modal').classList.add('hidden');
}

function openSecuritySetupModal() {
  $('security-setup-modal').classList.remove('hidden');
  $('btn-sec-modal-go').focus();
}

function closeSecuritySetupModal() {
  $('security-setup-modal').classList.add('hidden');
}

function getInstallAppUrl() {
  return `${window.location.origin}${window.location.pathname}`;
}

function renderInstallModal() {
  const dict = t();
  const androidOnly = isAndroidDevice();
  const target = androidOnly ? 'android' : state.installTarget === 'android' ? 'android' : 'windows';
  $('install-target-grid').classList.toggle('hidden', androidOnly);
  $('lbl-install-modal-desc').textContent = androidOnly ? dict.installAndDirectDesc : dict.installModalDesc;
  $('btn-install-target-win').classList.toggle('active', target === 'windows');
  $('btn-install-target-and').classList.toggle('active', target === 'android');
  $('install-pane-windows').classList.toggle('hidden', target !== 'windows');
  $('install-pane-android').classList.toggle('hidden', target !== 'android');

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
}

function openInstallModal() {
  if (isAndroidDevice()) {
    state.installTarget = 'android';
  } else {
    const isStandalone = window.matchMedia?.('(display-mode: standalone)')?.matches;
    state.installTarget = state.deferredInstallPrompt || !isStandalone ? 'windows' : 'android';
  }
  renderInstallModal();
  $('install-modal').classList.remove('hidden');
}

function closeInstallModal() {
  $('install-modal').classList.add('hidden');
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

  // Auto-fetch preview on new links or URL changes if enabled and empty
  if (state.settings.autoFetchPreview && !previewImage && !description) {
    const meta = await fetchLinkPreview(url);
    if (meta) {
      description = meta.description || description;
      previewImage = meta.image || previewImage;
    }
  }

  if (state.editingLinkId) {
    const link = state.data.links.find((l) => l.id === state.editingLinkId);
    if (link) {
      link.name = name;
      link.url = url;
      link.category = category;
      link.description = description;
      link.previewImage = previewImage;
    }
  } else {
    state.data.links.unshift({
      id: 'lnk-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      name,
      url,
      category,
      description,
      previewImage,
      lastUsedAt: Date.now()
    });
  }

  closeLinkModal();
  renderAll();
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
  if (parentPath) state.collapsedCats.delete(parentPath);
  state.activeCategory = fullPath;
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
  if (state.activeCategory === oldPath || isDescendantOrSelf(state.activeCategory, oldPath)) {
    state.activeCategory = res.newPath;
  }
  renderAll();
  await persistData();
}

async function deleteCategory(catPath) {
  const dict = t();
  if (!confirm(dict.deleteCategoryConfirm)) return;
  deleteCategoryPath(state.data, catPath, dict.generalCategory);
  if (state.activeCategory === catPath || isDescendantOrSelf(state.activeCategory, catPath)) {
    state.activeCategory = 'all';
  }
  renderAll();
  await persistData();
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
  kDrive:
    '<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><rect x="3" y="4" width="18" height="16" rx="4" fill="#0098ff" opacity="0.22"/><path d="M8.5 7v10M8.5 13l5.5-5M11.2 10.6 15 17" stroke="#0098ff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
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
  if (providerId === 'kDrive') {
    return { title: 'Infomaniak kDrive', svg: PROVIDER_SVGS.kDrive };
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
      id: 'kDrive',
      title: 'Infomaniak kDrive',
      sub: dict.providerSubKDrive,
      tone: 'ok',
      svg: PROVIDER_SVGS.kDrive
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
  const resolvedTheme = resolveTheme('auto');

  renderGlassDropdown(
    'dd-theme',
    'theme',
    [
      { value: 'auto', label: dict.themeAuto(resolvedTheme), iconSvg: THEME_ICONS.auto },
      { value: 'dark', label: dict.themeDark, iconSvg: THEME_ICONS.dark },
      { value: 'light', label: dict.themeLight, iconSvg: THEME_ICONS.light }
    ],
    state.settings.theme || 'auto'
  );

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

function renderSettingsView() {
  const dict = t();
  renderSettingsDropdowns();
  renderProviderBadges();

  const wpTiles = WALLPAPERS.map((w) => {
    const active = !state.settings.customWallpaper && state.settings.wallpaper === w.id ? 'active' : '';
    const extraStyle =
      w.id === 'wp-bing' && state.bingImageUrl
        ? `style="background-image: url('${escapeHtml(state.bingImageUrl)}');"`
        : '';
    return `<button class="wp-swatch ${w.cls} ${active}" data-set-wp="${w.id}" ${extraStyle} type="button">${escapeHtml(dict.wallpapers[w.key])}</button>`;
  }).join('');

  const customActive = state.settings.customWallpaper ? 'active' : '';
  const customStyle = state.settings.customWallpaper
    ? `style="background-image: url('${escapeHtml(state.settings.customWallpaper)}'); border-style: solid;"`
    : '';
  const customClear = state.settings.customWallpaper
    ? `<button class="wp-swatch-clear" data-clear-custom-wp="true" type="button" title="${escapeHtml(dict.clearCustomWallpaper)}">✕</button>`
    : '';
  const customTile = `
    <div class="wp-swatch wp-swatch-custom ${customActive}" data-pick-custom-wp="true" ${customStyle} role="button" tabindex="0">
      ${customClear}
      <span>${state.settings.customWallpaper ? escapeHtml(dict.wallpapers.custom) : `+ ${escapeHtml(dict.wallpapers.custom)}`}</span>
    </div>
  `;

  $('wallpaper-grid').innerHTML = wpTiles + customTile;

  $('chk-auto-preview').checked = Boolean(state.settings.autoFetchPreview);
  $('inp-expected-email').value = state.settings.expectedEmail || '';

  const prov = state.settings.provider;
  const isOAuth = prov === 'googleDrive' || prov === 'oneDrive';
  const isCloud = isOAuth || prov === 'kDrive';
  const hasGoogleId = Boolean(APP_CONFIG.googleClientId);
  const hasOneDriveId = Boolean(APP_CONFIG.oneDriveClientId);
  const fsSupported = isFileSystemAccessSupported();
  const kdriveSess = getKDriveSession();
  const kdriveMode = state.settings.kdriveMode === 'webdav' ? 'webdav' : 'appsScript';
  const isAppsMode = kdriveMode === 'appsScript';

  $('panel-local-file').classList.toggle('hidden', prov !== 'localFile');
  $('panel-kdrive').classList.toggle('hidden', prov !== 'kDrive');
  $('lbl-local-unsupported').classList.toggle('hidden', prov !== 'localFile' || fsSupported);
  $('btn-pick-local-file').disabled = !fsSupported;
  $('btn-create-local-file').disabled = !fsSupported;

  document.querySelectorAll('[data-kdrive-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.kdriveMode === kdriveMode);
  });
  $('wrap-kdrive-proxy').classList.toggle('hidden', !isAppsMode);
  $('wrap-kdrive-email').classList.toggle('hidden', isAppsMode);
  $('lbl-kdrive-id').textContent = isAppsMode ? dict.kdriveIdLabelApps : dict.kdriveIdLabel;
  $('inp-kdrive-id').placeholder = isAppsMode ? dict.kdriveIdPlaceholderApps : dict.kdriveIdPlaceholder;
  $('lbl-kdrive-pass').textContent = isAppsMode ? dict.kdriveTokenLabel : dict.kdrivePassLabel;
  $('lbl-kdrive-help').textContent = isAppsMode ? dict.kdriveHelpAppsNote : dict.kdriveHelpNote;

  if (document.activeElement !== $('inp-kdrive-proxy')) {
    $('inp-kdrive-proxy').value = state.settings.kdriveProxyUrl || kdriveSess.proxyUrl || '';
  }
  if (document.activeElement !== $('inp-kdrive-id')) {
    $('inp-kdrive-id').value = state.settings.kdriveId || kdriveSess.driveInput || '';
  }
  if (document.activeElement !== $('inp-kdrive-email')) {
    $('inp-kdrive-email').value = state.settings.kdriveEmail || (kdriveSess.mode === 'webdav' ? kdriveSess.email : '') || '';
  }
  if (document.activeElement !== $('inp-kdrive-path')) {
    $('inp-kdrive-path').value = state.settings.kdrivePath || kdriveSess.filePath || DEFAULT_KDRIVE_FILE_PATH;
  }
  $('inp-kdrive-password').placeholder =
    kdriveSess.connected && kdriveSess.mode === kdriveMode
      ? dict.kdrivePassSavedPlaceholder
      : isAppsMode
      ? dict.kdriveTokenPlaceholder
      : dict.kdrivePassPlaceholder;

  $('btn-connect-drive').classList.toggle('hidden', !isCloud || (prov === 'oneDrive' && !hasOneDriveId));
  $('btn-disconnect-drive').classList.toggle(
    'hidden',
    !isCloud || (prov === 'oneDrive' && !hasOneDriveId) || (prov === 'kDrive' && !kdriveSess.connected)
  );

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

  document.querySelectorAll('[data-settings-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.settingsTab === state.settingsTab);
  });
  document.querySelectorAll('[data-set-viewmode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.setViewmode === state.settings.viewMode);
  });
  ['general', 'storage', 'transfer', 'security', 'about', 'logout'].forEach((tab) => {
    $(`settings-pane-${tab}`).classList.toggle('hidden', state.settingsTab !== tab);
  });

  // Mobile 2-step Settings view (Phone <= 820px)
  const isPhone = isPhoneViewport();
  const showMobileMenu = isPhone && !state.mobileSettingsSubOpen;
  const mobileNav = $('mobile-settings-nav');
  mobileNav.classList.toggle('is-home', showMobileMenu);
  $('mobile-settings-home').classList.toggle('hidden', !showMobileMenu);
  $('mobile-settings-sub').classList.toggle('hidden', !(isPhone && state.mobileSettingsSubOpen));
  $('settings-scroll-pane').classList.toggle('hidden', showMobileMenu);

  const resolvedLang = resolveLocale(state.settings.lang).toUpperCase();
  const vmLabel =
    state.settings.viewMode === 'tiles'
      ? dict.viewTiles
      : state.settings.viewMode === 'list'
      ? dict.viewList
      : dict.viewCompact;
  $('lbl-mobile-menu-general-sub').textContent = `${resolvedLang} · ${vmLabel}`;
  $('lbl-mobile-menu-about-sub').textContent = `v${APP_CONFIG.appVersion} · ${detectShortOs()}`;
  const paneTitles = {
    general: dict.sideGeneral,
    storage: dict.sideStorage,
    transfer: dict.sideTransfer,
    security: dict.sideSecurity,
    about: dict.sideAbout,
    logout: dict.sideLogout
  };
  $('lbl-mobile-sub-title').textContent = paneTitles[state.settingsTab] || dict.settingsTitle;

  renderTransferPane();
  if (state.settingsTab === 'about') {
    renderAboutPane();
  }
  if (state.settingsTab === 'logout') {
    renderLogoutPane();
  }
}

async function renderLogoutPane() {
  const dict = t();
  const prov = state.settings.provider;
  const isCloud = prov === 'googleDrive' || prov === 'oneDrive' || prov === 'kDrive';
  const status = await getStorageStatus(state.settings, dict);
  const active = isCloud && (status.ready || (prov === 'googleDrive' && Boolean(state.settings.verifiedEmail)));
  $('lbl-logout-drive-status').textContent = active
    ? dict.logoutDriveConnected(status.label)
    : dict.logoutDriveDisconnected;
  $('btn-logout-drive').disabled = !active;
}

async function disconnectCurrentCloudDrive() {
  await disconnectStorageProvider(state.settings.provider);
  if (state.settings.provider === 'googleDrive' || state.settings.provider === 'kDrive') {
    state.settings.verifiedEmail = null;
    await persistSettings();
  }
  state.syncRemoteData = null;
  state.syncRemoteReady = false;
  await updateStorageBadge();
  if (state.settingsOpen) renderSettingsView();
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
      <div class="about-group">
        <div class="form-label">${escapeHtml(dict.aboutAppTitle)}</div>
        <div class="about-rows">${buildAboutRowsHtml(appRows)}</div>
      </div>
      <div class="about-group">
        <div class="form-label">${escapeHtml(dict.aboutDeviceTitle)}</div>
        <div class="about-rows">${buildAboutRowsHtml(deviceRows)}</div>
      </div>
    `;
  };

  paint();
  const ext = await getExtendedDeviceInfo();
  if (state.settingsOpen && state.settingsTab === 'about') {
    paint(ext);
  }
}

function updateMainViewVisibility() {
  const showCatPicker = !state.settingsOpen && isPhoneViewport() && state.mobileCatPickerOpen;
  $('sidebar-links-mode').classList.toggle('hidden', state.settingsOpen);
  $('sidebar-settings-mode').classList.toggle('hidden', !state.settingsOpen);
  $('main-links-view').classList.toggle('hidden', state.settingsOpen || showCatPicker);
  $('mobile-cat-picker-view').classList.toggle('hidden', !showCatPicker);
  $('main-settings-view').classList.toggle('hidden', !state.settingsOpen);
  $('btn-settings').classList.toggle('active', state.settingsOpen);
}

function openSettingsPage(tab = null, returnToSync = false, focusProvider = null) {
  if (state.syncOpen) closeSyncView();
  if (tab) state.settingsTab = tab;
  state.settingsReturnToSync = Boolean(returnToSync);
  state.settingsOpen = true;
  state.mobileCatPickerOpen = false;
  state.mobileSettingsSubOpen = Boolean(tab);
  state.openDropdown = null;

  const onlySeedLinks =
    state.data.links.length > 0 &&
    state.data.links.every((l) => String(l.id).startsWith('seed-'));
  $('chk-import-replace').checked = onlySeedLinks;

  updateMainViewVisibility();
  applyTranslations();
  renderSettingsView();

  if (tab === 'storage' && focusProvider) {
    const targetBadge = document.querySelector(`[data-set-provider="${focusProvider}"]`);
    targetBadge?.scrollIntoView({ block: 'nearest' });
    targetBadge?.focus({ preventScroll: true });
  }
}

function closeSettingsPage() {
  state.settingsOpen = false;
  state.settingsReturnToSync = false;
  state.mobileSettingsSubOpen = false;
  state.openDropdown = null;
  updateMainViewVisibility();
}

function openMobileCatPicker() {
  state.mobileCatPickerOpen = true;
  state.settingsOpen = false;
  if (state.syncOpen) closeSyncView();
  renderCategories();
  updateMainViewVisibility();
}

function closeMobileCatPicker() {
  state.mobileCatPickerOpen = false;
  updateMainViewVisibility();
}

function openMobileSearch() {
  state.mobileSearchOpen = true;
  state.mobileCatPickerOpen = false;
  if (state.settingsOpen) closeSettingsPage();
  if (state.syncOpen) closeSyncView();
  updateMainViewVisibility();
  renderLinks();
  $('mobile-search-input').focus();
}

function closeMobileSearch() {
  state.mobileSearchOpen = false;
  $('mobile-search-input').value = '';
  renderLinks();
}

function requestLockApp() {
  if (!state.settings.webauthnCredId && !state.settings.pinHash) {
    openSecuritySetupModal();
    return;
  }
  showLockScreen();
}

async function exitSettingsPage() {
  const goSync = state.settingsReturnToSync;
  closeSettingsPage();
  if (goSync) {
    await openSyncView();
  }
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
      previewImage: l.previewImage || ''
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

  try {
    let status = await getStorageStatus(state.settings, dict);
    if (!status.ready && state.settings.provider === 'googleDrive' && (state.settings.verifiedEmail || state.settings.expectedEmail)) {
      const remoteData = await loadRemoteData(state.settings);
      status = await getStorageStatus(state.settings, dict);
      state.syncRemoteReady = Boolean(status.ready);
      state.syncRemoteData = status.ready ? remoteData : null;
    } else {
      state.syncRemoteReady = Boolean(status.ready);
      state.syncRemoteData = status.ready ? await loadRemoteData(state.settings) : null;
    }
  } catch (err) {
    state.syncRemoteError = err.message;
    state.syncRemoteData = null;
  } finally {
    state.syncLoading = false;
    renderSyncView();
    await updateStorageBadge();
  }
}

async function openSyncView() {
  if (state.settingsOpen) closeSettingsPage();
  state.mobileCatPickerOpen = false;
  state.syncOpen = true;
  state.openDropdown = null;
  updateMainViewVisibility();
  $('workspace-main').classList.add('hidden');
  $('sync-view').classList.remove('hidden');
  $('btn-sync').classList.add('active');
  $('btn-mobile-search').classList.remove('active');
  await refreshSyncComparison();
}

function closeSyncView() {
  state.syncOpen = false;
  $('sync-view').classList.add('hidden');
  $('workspace-main').classList.remove('hidden');
  $('btn-sync').classList.remove('active');
  renderLinks();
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
    let connectOptions = {};
    if (state.settings.provider === 'kDrive') {
      const mode = state.settings.kdriveMode === 'webdav' ? 'webdav' : 'appsScript';
      const proxyUrl = $('inp-kdrive-proxy').value.trim();
      const driveInput = $('inp-kdrive-id').value.trim();
      const username = $('inp-kdrive-email').value.trim();
      const appPassword = $('inp-kdrive-password').value;
      const filePath = $('inp-kdrive-path').value.trim() || DEFAULT_KDRIVE_FILE_PATH;
      state.settings.kdriveMode = mode;
      state.settings.kdriveProxyUrl = proxyUrl;
      state.settings.kdriveId = driveInput;
      state.settings.kdriveEmail = username;
      state.settings.kdrivePath = filePath;
      await persistSettings();
      connectOptions = { mode, proxyUrl, driveInput, username, appPassword, filePath };
    }

    const res = await connectStorageProvider(state.settings, connectOptions);
    if (!res.ok) {
      showToast(dict.emailMismatch(res.email, state.settings.expectedEmail));
      return false;
    }
    if (state.settings.provider === 'kDrive') {
      $('inp-kdrive-password').value = '';
    }
    if (res.email) {
      state.settings.verifiedEmail = res.email;
      await persistSettings();
      showToast(
        state.settings.provider === 'kDrive'
          ? dict.kdriveConnectedSuccess(res.label || res.email)
          : dict.authSuccess(res.email)
      );
    } else if (res.label) {
      showToast(dict.kdriveConnectedSuccess(res.label));
    } else if (res.fileName) {
      showToast(dict.localFileLinked(res.fileName));
    }
    await updateStorageBadge();
    if (state.settingsOpen) renderSettingsView();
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
  $('btn-mobile-search').addEventListener('click', openMobileSearch);
  $('mobile-search-input').addEventListener('input', renderLinks);
  $('btn-mobile-search-close').addEventListener('click', closeMobileSearch);

  // View modes (desktop toolbar + Appearance settings)
  const applyViewMode = async (mode) => {
    state.settings.viewMode = mode;
    renderLinks();
    if (state.settingsOpen) renderSettingsView();
    await persistSettings();
  };
  ['tiles', 'list', 'compact'].forEach((mode) => {
    $(`view-${mode}`).addEventListener('click', () => applyViewMode(mode));
  });
  document.querySelectorAll('[data-set-viewmode]').forEach((btn) => {
    btn.addEventListener('click', () => applyViewMode(btn.dataset.setViewmode));
  });

  // Categories sidebar, dropdowns, wallpapers & mobile delegation
  document.addEventListener('click', async (e) => {
    const ddToggle = e.target.closest('[data-dd-toggle]');
    const ddPick = e.target.closest('[data-dd-pick]');
    if (ddToggle) {
      e.stopPropagation();
      const id = ddToggle.dataset.ddToggle;
      state.openDropdown = state.openDropdown === id ? null : id;
      if (state.settingsOpen) renderSettingsDropdowns();
      renderLinkCategoryDropdown();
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
      } else if (id === 'linkCat') {
        state.modalLinkCategory = val;
        renderLinkCategoryDropdown();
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
        openSettingsPage('storage', true);
      } else if (action === 'setup-local') {
        openSettingsPage('storage', true, 'browser');
      } else if (action === 'setup-remote') {
        openSettingsPage('storage', true, state.settings.provider || 'browser');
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
        try {
          await saveRemoteData(state.settings, state.data);
          state.syncRemoteData = structuredClone(state.data);
          renderAll();
          showToast(action === 'push-discard' ? dict.syncDiscarded : dict.syncRemoteUpdated);
          renderSyncView();
        } catch (err) {
          showToast(dict.syncError(err.message));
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
      if (state.settingsOpen) renderSettingsDropdowns();
      renderLinkCategoryDropdown();
    }

    const toggleBtn = e.target.closest('[data-toggle-cat]');
    const addSubBtn = e.target.closest('[data-add-subcat]');
    const catBtn = e.target.closest('[data-select-cat]');
    const mobileCatRow = e.target.closest('[data-mobile-select-cat]');
    const renBtn = e.target.closest('[data-rename-cat]');
    const delCatBtn = e.target.closest('[data-del-cat]');
    const editLinkBtn = e.target.closest('[data-edit-link]');
    const delLinkBtn = e.target.closest('[data-del-link]');
    const openLinkEl = e.target.closest('[data-open-link]');
    const clearCustomWpBtn = e.target.closest('[data-clear-custom-wp]');
    const pickCustomWpBtn = e.target.closest('[data-pick-custom-wp]');
    const wpBtn = e.target.closest('[data-set-wp]');

    if (toggleBtn) {
      e.stopPropagation();
      const path = toggleBtn.dataset.toggleCat;
      if (state.collapsedCats.has(path)) {
        state.collapsedCats.delete(path);
      } else {
        state.collapsedCats.add(path);
      }
      renderCategories();
      return;
    }
    if (addSubBtn) {
      e.stopPropagation();
      const parentPath = addSubBtn.dataset.addSubcat;
      const name = prompt(`${t().addSubcategory} (${parentPath})`);
      if (name) await addCategory(name, parentPath);
      return;
    }
    if (renBtn) {
      e.stopPropagation();
      await renameCategory(renBtn.dataset.renameCat);
      return;
    }
    if (delCatBtn) {
      e.stopPropagation();
      await deleteCategory(delCatBtn.dataset.delCat);
      return;
    }
    if (catBtn) {
      state.activeCategory = catBtn.dataset.selectCat;
      renderCategories();
      renderLinks();
      return;
    }
    if (mobileCatRow) {
      state.activeCategory = mobileCatRow.dataset.mobileSelectCat;
      state.mobileCatPickerOpen = false;
      updateMainViewVisibility();
      renderCategories();
      renderLinks();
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
      state.collapsedCats.delete(targetPath);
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
    if (!state.dragLinkId || state.activeCategory === 'recent') return null;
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

  sidebarCats.addEventListener('dragstart', (e) => {
    const row = e.target.closest('[data-cat-path]');
    if (!row) return;
    state.dragSourceCat = row.dataset.catPath;
    state.dragLinkId = null;
    row.classList.add('dragging');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', state.dragSourceCat);
    }
  });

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
      state.collapsedCats.delete(info.targetPath);
    }
    if (state.activeCategory === src || isDescendantOrSelf(state.activeCategory, src)) {
      state.activeCategory = res.newPath;
    }
    renderAll();
    await persistData();
    showToast(t().categoryMoved(res.newPath));
  });

  sidebarCats.addEventListener('dragend', () => {
    state.dragSourceCat = null;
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
  $('mobile-cat-trigger').addEventListener('click', openMobileCatPicker);
  $('btn-mobile-cat-back').addEventListener('click', closeMobileCatPicker);
  $('btn-mobile-add-cat').addEventListener('click', () => {
    $('mobile-new-cat-form').classList.toggle('hidden');
    if (!$('mobile-new-cat-form').classList.contains('hidden')) {
      $('inp-mobile-new-cat').value = '';
      $('inp-mobile-new-cat').focus();
    }
  });
  const saveMobileNewCat = async () => {
    const val = $('inp-mobile-new-cat').value.trim();
    if (!val) return;
    await addCategory(val);
    $('inp-mobile-new-cat').value = '';
    $('mobile-new-cat-form').classList.add('hidden');
    state.mobileCatPickerOpen = false;
    updateMainViewVisibility();
    renderLinks();
  };
  $('btn-mobile-save-cat').addEventListener('click', saveMobileNewCat);
  $('inp-mobile-new-cat').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      saveMobileNewCat();
    }
  });

  // Add / Edit link modal
  $('btn-add-link').addEventListener('click', () => openLinkModal(null));
  $('btn-mobile-add-link').addEventListener('click', () => openLinkModal(null));
  $('btn-close-link-modal').addEventListener('click', closeLinkModal);
  $('btn-cancel-link').addEventListener('click', closeLinkModal);
  $('btn-fetch-preview').addEventListener('click', handleFetchPreview);
  $('link-form').addEventListener('submit', handleSaveLink);

  // Integrated Settings & Mobile 2-step Settings navigation
  $('storage-status-pill').addEventListener('click', () => openSettingsPage('storage'));
  $('storage-alert-banner').addEventListener('click', () => openSettingsPage('storage'));
  $('btn-settings').addEventListener('click', () => {
    if (state.settingsOpen) closeSettingsPage();
    else openSettingsPage();
  });
  $('btn-settings-back').addEventListener('click', exitSettingsPage);
  $('btn-mobile-settings-back').addEventListener('click', exitSettingsPage);
  $('btn-mobile-sub-back').addEventListener('click', () => {
    state.mobileSettingsSubOpen = false;
    renderSettingsView();
  });
  document.querySelectorAll('[data-mobile-open-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.settingsTab = btn.dataset.mobileOpenTab;
      state.mobileSettingsSubOpen = true;
      state.openDropdown = null;
      renderSettingsView();
    });
  });
  $('btn-logout-lock').addEventListener('click', requestLockApp);
  $('btn-logout-drive').addEventListener('click', disconnectCurrentCloudDrive);
  $('btn-mobile-settings-install').addEventListener('click', openInstallModal);
  $('btn-copy-about').addEventListener('click', async () => {
    if (!cachedAboutSummary) await renderAboutPane();
    try {
      await navigator.clipboard.writeText(cachedAboutSummary);
      showToast(t().aboutCopiedToast);
    } catch {
      showToast(t().aboutVersionLbl + ': v' + APP_CONFIG.appVersion);
    }
  });
  document.querySelectorAll('[data-settings-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.settingsTab = btn.dataset.settingsTab;
      state.openDropdown = null;
      renderSettingsView();
    });
  });
  phoneMediaQuery.addEventListener('change', () => {
    if (!isPhoneViewport()) {
      state.mobileCatPickerOpen = false;
      state.mobileSearchOpen = false;
      state.mobileSettingsSubOpen = false;
    }
    updateMainViewVisibility();
    renderAll();
  });
  $('link-modal').addEventListener('click', (e) => {
    if (e.target === $('link-modal')) closeLinkModal();
  });
  $('chk-auto-preview').addEventListener('change', async (e) => {
    state.settings.autoFetchPreview = e.target.checked;
    await persistSettings();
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
      if (state.settingsOpen) renderSettingsView();
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !state.settings.customWallpaper && state.settings.wallpaper === 'wp-bing') {
      applyWallpaper();
    }
    if (!document.hidden && state.settings.provider === 'googleDrive') {
      trySilentProviderRefresh(state.settings).then((ok) => {
        if (ok) updateStorageBadge();
      });
    }
  });

  // Storage settings
  $('inp-expected-email').addEventListener('change', async (e) => {
    state.settings.expectedEmail = e.target.value.trim();
    await persistSettings();
  });
  document.querySelectorAll('[data-kdrive-mode]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.settings.kdriveMode = btn.dataset.kdriveMode === 'webdav' ? 'webdav' : 'appsScript';
      await persistSettings();
      renderSettingsView();
    });
  });
  $('inp-kdrive-proxy').addEventListener('change', async (e) => {
    state.settings.kdriveProxyUrl = e.target.value.trim();
    await persistSettings();
  });
  $('btn-copy-kdrive-script').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(KDRIVE_APPS_SCRIPT_CODE);
      showToast(t().kdriveScriptCopiedToast);
    } catch {
      showToast('Clipboard unavailable');
    }
  });
  $('inp-kdrive-id').addEventListener('change', async (e) => {
    state.settings.kdriveId = e.target.value.trim();
    await persistSettings();
  });
  $('inp-kdrive-email').addEventListener('change', async (e) => {
    state.settings.kdriveEmail = e.target.value.trim();
    await persistSettings();
  });
  $('inp-kdrive-path').addEventListener('change', async (e) => {
    state.settings.kdrivePath = e.target.value.trim() || DEFAULT_KDRIVE_FILE_PATH;
    await persistSettings();
  });
  $('btn-pick-local-file').addEventListener('click', async () => {
    try {
      const handle = await pickExistingLocalFile();
      showToast(t().localFileLinked(handle.name));
      await updateStorageBadge();
      if (state.settingsOpen) renderSettingsView();
    } catch (err) {
      showToast(err.message);
    }
  });
  $('btn-create-local-file').addEventListener('click', async () => {
    try {
      const handle = await createNewLocalFile();
      showToast(t().localFileLinked(handle.name));
      await persistData(true);
      if (state.settingsOpen) renderSettingsView();
    } catch (err) {
      showToast(err.message);
    }
  });
  $('btn-connect-drive').addEventListener('click', () => connectProviderOnly());
  $('btn-disconnect-drive').addEventListener('click', disconnectCurrentCloudDrive);
  $('btn-sync').addEventListener('click', () => {
    if (state.syncOpen) closeSyncView();
    else openSyncView();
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

      state.activeCategory = 'recent';
      collapseAllParents();
      closeSettingsPage();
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

  // Lock screen
  $('btn-lock').addEventListener('click', requestLockApp);
  $('btn-close-sec-modal').addEventListener('click', closeSecuritySetupModal);
  $('btn-sec-modal-close').addEventListener('click', closeSecuritySetupModal);
  $('security-setup-modal').addEventListener('click', (e) => {
    if (e.target === $('security-setup-modal')) closeSecuritySetupModal();
  });
  $('btn-sec-modal-go').addEventListener('click', () => {
    closeSecuritySetupModal();
    openSettingsPage('security');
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

  // Escape closes modals, Sync view, or Settings view back to Links
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (state.openDropdown) {
      state.openDropdown = null;
      if (state.settingsOpen) renderSettingsDropdowns();
      renderLinkCategoryDropdown();
      return;
    }
    if (!$('install-modal').classList.contains('hidden')) {
      closeInstallModal();
      return;
    }
    if (!$('security-setup-modal').classList.contains('hidden')) {
      closeSecuritySetupModal();
      return;
    }
    if (!$('link-modal').classList.contains('hidden')) {
      closeLinkModal();
      return;
    }
    if (state.locked) return;
    if (state.syncOpen) {
      closeSyncView();
    } else if (state.settingsOpen) {
      if (isPhoneViewport() && state.mobileSettingsSubOpen) {
        state.mobileSettingsSubOpen = false;
        renderSettingsView();
      } else {
        closeSettingsPage();
      }
    } else if (isPhoneViewport() && state.mobileCatPickerOpen) {
      closeMobileCatPicker();
    } else if (isPhoneViewport() && state.mobileSearchOpen) {
      closeMobileSearch();
    }
  });

  // PWA install prompt & Install modal (Windows / Android QR)
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    if (!$('install-modal').classList.contains('hidden')) renderInstallModal();
  });
  $('btn-install').addEventListener('click', openInstallModal);
  $('btn-close-install-modal').addEventListener('click', closeInstallModal);
  $('btn-install-win-close').addEventListener('click', closeInstallModal);
  $('btn-install-modal-close').addEventListener('click', closeInstallModal);
  $('install-modal').addEventListener('click', (e) => {
    if (e.target === $('install-modal')) closeInstallModal();
  });
  document.querySelectorAll('[data-install-target]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.installTarget = btn.dataset.installTarget;
      renderInstallModal();
    });
  });
  const triggerDeferredInstall = async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    renderInstallModal();
    closeInstallModal();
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
}

async function init() {
  const savedSettings = await kvGet('settings', null);
  state.settings = { ...DEFAULT_SETTINGS, ...(savedSettings || {}) };
  await restoreStorageSessions();

  const dict = t();
  const savedData = await kvGet('data', null);
  state.data = savedData || createSeedData(dict.defaultCategories);
  if (!savedData) {
    await kvSet('data', state.data);
  }
  collapseAllParents();

  wireEvents();
  renderAll();

  if (state.settings.provider === 'googleDrive') {
    trySilentProviderRefresh(state.settings).then((ok) => {
      if (ok) updateStorageBadge();
    });
  }

  if (state.settings.webauthnCredId || state.settings.pinHash) {
    showLockScreen();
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

  // Automatic silent Google Drive token renewal before expiration
  setInterval(() => {
    if (!document.hidden && state.settings.provider === 'googleDrive') {
      trySilentProviderRefresh(state.settings).then((ok) => {
        if (ok) updateStorageBadge();
      });
    }
  }, 5 * 60 * 1000);

  // Automatic daily check for Bing Image of the Day when active
  setInterval(() => {
    if (!state.settings.customWallpaper && state.settings.wallpaper === 'wp-bing') {
      applyWallpaper();
    }
  }, 30 * 60 * 1000);
}

init();
