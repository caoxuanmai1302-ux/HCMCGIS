const DB_NAME = 'hcmc_ecowatch_geotiff_db';
const DB_VERSION = 2;
const STORE_NAME = 'rasters';
const BOUNDARY_STORE = 'boundaries';
const BOUNDARY_KEY = 'active_boundary';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(BOUNDARY_STORE)) {
        db.createObjectStore(BOUNDARY_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveRasterLayersToDb(layers) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    for (const layer of layers) {
      store.put(layer);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadAllRasterLayersFromDb() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.getAll();
    req.onsuccess = () => {
      resolve(req.result ?? []);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteRasterLayerFromDb(id) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearAllRasterLayersFromDb() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveBoundaryToDb(boundary) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BOUNDARY_STORE, 'readwrite');
    tx.objectStore(BOUNDARY_STORE).put(boundary, BOUNDARY_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadBoundaryFromDb() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BOUNDARY_STORE, 'readonly');
    const req = tx.objectStore(BOUNDARY_STORE).get(BOUNDARY_KEY);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror = () => reject(req.error);
  });
}

export async function clearBoundaryFromDb() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BOUNDARY_STORE, 'readwrite');
    tx.objectStore(BOUNDARY_STORE).delete(BOUNDARY_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
