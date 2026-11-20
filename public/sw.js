// Service Worker for HTG Accounting (Offline Shell + OS-Level Background Sync)
const CACHE_NAME = 'htg-accounting-v2';
const SW_SYNC_DB_NAME = 'htg_sync_db';
const SW_SYNC_DB_VERSION = 1;
const SW_SYNC_JOBS_STORE = 'jobs';
const SW_SYNC_COMPLETED_STORE = 'completed_ids';
const SW_BACKGROUND_SYNC_TAG = 'htg-background-sync';

const ASSETS_TO_CACHE = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icons/htg-192.png',
  '/icons/htg-512.png',
  '/icons/htg-maskable-512.png',
  '/icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(ASSETS_TO_CACHE);
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    })
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  // Only cache GET requests
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);

  // Never cache live API / Supabase / Google requests in Service Worker
  if (
    url.pathname.startsWith('/api/') ||
    url.origin.includes('supabase.co') ||
    url.origin.includes('googleapis.com') ||
    url.origin.includes('google.com') ||
    url.origin.includes('script.google.com')
  ) {
    return;
  }

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.status === 200 && response.type === 'basic') {
          const responseToCache = response.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseToCache);
          });
        }
        return response;
      })
      .catch(async () => {
        const cachedResponse = await caches.match(event.request);
        if (cachedResponse) {
          return cachedResponse;
        }
        if (event.request.mode === 'navigate') {
          return caches.match('/index.html');
        }
        return new Response('Offline', { status: 503, statusText: 'Offline' });
      })
  );
});

// -----------------------------------------------------------------------------
// Background Sync (OS-level sync when connectivity returns, even if app closed)
// -----------------------------------------------------------------------------
function openSwSyncDb() {
  return new Promise((resolve, reject) => {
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
    req.onerror = () => reject(req.error);
  });
}

function getAllJobsFromDb(db) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SW_SYNC_JOBS_STORE, 'readonly');
    const store = tx.objectStore(SW_SYNC_JOBS_STORE);
    const req = store.getAll();
    req.onsuccess = () => {
      const list = Array.isArray(req.result) ? req.result : [];
      list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

function markJobCompletedInDb(db, jobId) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction([SW_SYNC_JOBS_STORE, SW_SYNC_COMPLETED_STORE], 'readwrite');
    tx.objectStore(SW_SYNC_JOBS_STORE).delete(jobId);
    tx.objectStore(SW_SYNC_COMPLETED_STORE).put({ id: jobId, completedAt: Date.now() });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function flushPendingSyncJobsFromSw() {
  let db;
  try {
    db = await openSwSyncDb();
  } catch {
    return;
  }

  const completedIds = [];
  try {
    const jobs = await getAllJobsFromDb(db);
    if (!jobs || jobs.length === 0) return;

    for (const job of jobs) {
      const requests = Array.isArray(job.httpRequests) ? job.httpRequests : [];
      let jobSucceeded = true;

      for (const reqSpec of requests) {
        const res = await fetch(reqSpec.url, {
          method: reqSpec.method || 'POST',
          headers: reqSpec.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
          body: reqSpec.body !== undefined ? JSON.stringify(reqSpec.body) : undefined,
        });

        let json = null;
        try {
          json = await res.json();
        } catch {
          json = null;
        }

        if (!res.ok || (json && json.success === false)) {
          jobSucceeded = false;
          break;
        }
      }

      if (jobSucceeded) {
        await markJobCompletedInDb(db, job.id);
        completedIds.push(job.id);
      } else {
        // Throw so browser Background Sync retries automatically with backoff
        throw new Error(`Background sync gagal pada job ${job.id}`);
      }
    }
  } finally {
    if (db) db.close();
    if (completedIds.length > 0) {
      const windowClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windowClients) {
        client.postMessage({
          type: 'HTG_SW_SYNC_DONE',
          completedIds,
        });
      }
    }
  }
}

self.addEventListener('sync', (event) => {
  if (event.tag === SW_BACKGROUND_SYNC_TAG) {
    event.waitUntil(flushPendingSyncJobsFromSw());
  }
});
