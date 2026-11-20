/**
 * Shared IndexedDB bridge for Service Worker Background Sync (`SyncManager`).
 * Service Workers cannot access localStorage, so syncQueue mirrors pending jobs
 * (along with pre-built HTTP request descriptors) into IndexedDB `htg_sync_db`.
 */

export const SW_SYNC_DB_NAME = 'htg_sync_db';
export const SW_SYNC_DB_VERSION = 1;
export const SW_SYNC_JOBS_STORE = 'jobs';
export const SW_SYNC_COMPLETED_STORE = 'completed_ids';
export const SW_BACKGROUND_SYNC_TAG = 'htg-background-sync';

export interface SwHttpRequestDescriptor {
  url: string;
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: any;
}

export interface SwIdbSyncRecord {
  id: string;
  label: string;
  createdAt: number;
  httpRequests: SwHttpRequestDescriptor[];
}

function openSyncIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(SW_SYNC_DB_NAME, SW_SYNC_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(SW_SYNC_JOBS_STORE)) {
          db.createObjectStore(SW_SYNC_JOBS_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(SW_SYNC_COMPLETED_STORE)) {
          db.createObjectStore(SW_SYNC_COMPLETED_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Mirror current pending queue to IndexedDB so Service Worker can flush it
 * even if the user completely closes the app/browser while offline.
 */
export async function mirrorJobsToIdb(records: SwIdbSyncRecord[]): Promise<void> {
  const db = await openSyncIdb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(SW_SYNC_JOBS_STORE, 'readwrite');
      const store = tx.objectStore(SW_SYNC_JOBS_STORE);
      store.clear();
      for (const rec of records) {
        store.put(rec);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } finally {
    db.close();
  }
}

/**
 * Read & clear job IDs that were already flushed silently by the Service Worker
 * while the app was closed.
 */
export async function consumeSwCompletedJobIds(): Promise<string[]> {
  const db = await openSyncIdb();
  if (!db) return [];
  try {
    return await new Promise<string[]>((resolve) => {
      const tx = db.transaction(SW_SYNC_COMPLETED_STORE, 'readwrite');
      const store = tx.objectStore(SW_SYNC_COMPLETED_STORE);
      const getAllReq = store.getAll();
      getAllReq.onsuccess = () => {
        const rows = Array.isArray(getAllReq.result) ? getAllReq.result : [];
        const ids = rows.map((r: any) => String(r.id)).filter(Boolean);
        if (ids.length > 0) {
          store.clear();
        }
        resolve(ids);
      };
      getAllReq.onerror = () => resolve([]);
    });
  } finally {
    db.close();
  }
}

/**
 * Ask the browser / Android OS to wake up our Service Worker and run
 * `htg-background-sync` as soon as network connectivity returns.
 */
export async function registerBackgroundSync(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return false;
  }
  try {
    const registration = (await navigator.serviceWorker.ready) as ServiceWorkerRegistration & {
      sync?: { register: (tag: string) => Promise<void> };
    };
    if (registration && registration.sync && typeof registration.sync.register === 'function') {
      await registration.sync.register(SW_BACKGROUND_SYNC_TAG);
      return true;
    }
  } catch {
    // SyncManager may be unsupported (e.g. Safari/iOS or denied permission) — fallback gracefully
  }
  return false;
}
