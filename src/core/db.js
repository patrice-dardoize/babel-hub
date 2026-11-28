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
  wallpaper: 'wp-aurora',
  customWallpaper: null,
  viewMode: 'tiles',
  sidebarWidth: 270,
  autoFetchPreview: true,
  provider: 'browser',
  expectedEmail: '',
  googleClientId: '',
  oneDriveClientId: '',
  pinHash: null,
  pinSalt: null,
  webauthnCredId: null,
  verifiedEmail: null
};

export function createSeedData(generalCat = 'Général') {
  const now = Date.now();
  return {
    version: 1,
    updatedAt: now,
    categories: ['Travail', 'Tech & IA', 'Perso', generalCat],
    links: [
      {
        id: 'seed-1',
        name: 'GitHub',
        url: 'https://github.com',
        category: 'Tech & IA',
        description: 'Hébergement de dépôts Git, CI/CD et projets open source',
        previewImage: '',
        lastUsedAt: now - 60000
      },
      {
        id: 'seed-2',
        name: 'Infomaniak Manager',
        url: 'https://manager.infomaniak.com',
        category: 'Travail',
        description: 'Console kDrive, domaines et services cloud suisses',
        previewImage: '',
        lastUsedAt: now - 120000
      },
      {
        id: 'seed-3',
        name: 'Google Drive',
        url: 'https://drive.google.com',
        category: 'Travail',
        description: 'Stockage cloud et documents partagés',
        previewImage: '',
        lastUsedAt: now - 180000
      },
      {
        id: 'seed-4',
        name: 'OneDrive',
        url: 'https://onedrive.live.com',
        category: 'Perso',
        description: 'Coffre personnel et fichiers Microsoft 365',
        previewImage: '',
        lastUsedAt: now - 240000
      }
    ]
  };
}
