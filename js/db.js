// Stockage local : IndexedDB.
// Les fichiers sont stockés en ArrayBuffer (format le plus fiable sur WebKit / Safari iOS).

const DB_NAME = 'ma-boite-a-souvenirs';
const DB_VERSION = 1;

export const STORES = {
  photos: 'photos',         // métadonnées des photos
  originals: 'originals',   // fichier original de chaque photo {id, data, type}
  thumbs: 'thumbs',         // miniature JPEG {id, data, type}
  categories: 'categories',
  collections: 'collections',
  assets: 'assets',         // images de couverture / bandeau importées à part
  settings: 'settings',     // {key, value}
};

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error("IndexedDB n'est pas disponible sur ce navigateur."));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORES.photos)) {
        const s = db.createObjectStore(STORES.photos, { keyPath: 'id' });
        s.createIndex('categoryId', 'categoryId');
        s.createIndex('createdAt', 'createdAt');
      }
      for (const name of [STORES.originals, STORES.thumbs, STORES.categories, STORES.collections, STORES.assets]) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORES.settings)) db.createObjectStore(STORES.settings, { keyPath: 'key' });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); location.reload(); };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("La base de données est bloquée par un autre onglet. Ferme les autres onglets de l'application."));
  });
  return dbPromise;
}

function reqP(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction annulée'));
  });
}

export async function getAll(store) {
  const db = await openDB();
  return reqP(db.transaction(store).objectStore(store).getAll());
}

export async function get(store, key) {
  const db = await openDB();
  return reqP(db.transaction(store).objectStore(store).get(key));
}

export async function put(store, value) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).put(value);
  return txDone(tx);
}

export async function del(store, key) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(key);
  return txDone(tx);
}

export async function count(store) {
  const db = await openDB();
  return reqP(db.transaction(store).objectStore(store).count());
}

/** Écrit plusieurs enregistrements dans plusieurs magasins en une seule transaction (tout ou rien). */
export async function putMany(entries /* [{store, value}] */) {
  const db = await openDB();
  const names = [...new Set(entries.map(e => e.store))];
  const tx = db.transaction(names, 'readwrite');
  for (const e of entries) tx.objectStore(e.store).put(e.value);
  return txDone(tx);
}

/** Supprime plusieurs clés dans plusieurs magasins en une seule transaction. */
export async function deleteMany(entries /* [{store, key}] */) {
  if (!entries.length) return;
  const db = await openDB();
  const names = [...new Set(entries.map(e => e.store))];
  const tx = db.transaction(names, 'readwrite');
  for (const e of entries) tx.objectStore(e.store).delete(e.key);
  return txDone(tx);
}

export async function clearAll() {
  const db = await openDB();
  const names = Object.values(STORES);
  const tx = db.transaction(names, 'readwrite');
  for (const n of names) tx.objectStore(n).clear();
  return txDone(tx);
}

export async function getSetting(key, fallback = null) {
  const row = await get(STORES.settings, key);
  return row ? row.value : fallback;
}

export async function setSetting(key, value) {
  return put(STORES.settings, { key, value });
}

/** Vrai si l'erreur signifie « plus de place ». */
export function isQuotaError(err) {
  if (!err) return false;
  const name = err.name || '';
  const msg = String(err.message || '');
  return name === 'QuotaExceededError' || /quota|space|espace/i.test(msg);
}

export function uid(prefix = '') {
  const rnd = (crypto.randomUUID ? crypto.randomUUID() : (Date.now().toString(36) + Math.random().toString(36).slice(2)));
  return prefix + rnd.replace(/-/g, '').slice(0, 20);
}
