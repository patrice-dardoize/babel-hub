const DB_NAME = 'glasslinks_db';
const DB_VERSION = 1;
const STORE_KV = 'kv';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_KV)) {
        db.createObjectStore(STORE_KV);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function kvGet(key, fallback = null) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_KV, 'readonly');
    const req = tx.objectStore(STORE_KV).get(key);
    req.onsuccess = () => resolve(req.result !== undefined ? req.result : fallback);
    req.onerror = () => reject(req.error);
  });
}

export async function kvSet(key, value) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_KV, 'readwrite');
    const req = tx.objectStore(STORE_KV).put(value, key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function kvDel(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_KV, 'readwrite');
    const req = tx.objectStore(STORE_KV).delete(key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export const DEFAULT_SETTINGS = {
  lang: 'auto',
  uiStyle: 'modern',
  theme: 'auto',
  accent: 'violet',
  uiZoom: 100,
  wallpaper: 'asset:aurora',
  customWallpaper: null,
  viewMode: 'tiles',
  sidebarWidth: 270,
  navCollapsed: false,
  navGroupCollapsed: false,
  settingsGroupCollapsed: false,
  autoFetchPreview: true,
  provider: 'browser',
  expectedEmail: '',
  pinHash: null,
  pinSalt: null,
  webauthnCredId: null,
  verifiedEmail: null
};

const FALLBACK_CATEGORIES = [
  'Banque/Assurance',
  'Santé',
  'Administratif',
  'Loisir',
  'Maison et Services',
  'Achats en ligne',
  'Général'
];

export function createSeedData(defaultCategories = FALLBACK_CATEGORIES) {
  const cats = Array.isArray(defaultCategories) && defaultCategories.length
    ? [...defaultCategories]
    : [...FALLBACK_CATEGORIES];
  return {
    version: 1,
    updatedAt: Date.now(),
    categories: cats,
    links: []
  };
}
