import { OrderItem, InvoiceRecord, PaymentStatus, DeliveryStatus, NoteItem, OperationalExpense } from '../types';
import {
  batchEditOrdersInDb,
  saveOrdersBatchToDb,
  saveTransactionToDb,
  batchUpdateStatusInDb,
  updateOrderInDb,
  deleteOrdersFromDb,
  deleteTransactionFromDb,
  saveNoteToDb,
  updateNoteInDb,
  deleteNoteFromDb,
  createOperationalExpenseInDb,
  updateOperationalExpenseInDb,
  deleteOperationalExpenseInDb,
  buildPesananPayload,
  buildUpdatePesananPayload,
  buildTransaksiPayload,
  buildNotesPayload,
} from './supabaseDb';
import {
  mirrorJobsToIdb,
  consumeSwCompletedJobIds,
  registerBackgroundSync,
  SwHttpRequestDescriptor,
  SwIdbSyncRecord,
} from './syncIdb';

export const SYNC_QUEUE_STORAGE_KEY = 'htg_order_sync_queue_v1';

export type SyncJobType =
  | 'batch_edit'
  | 'create_batch'
  | 'batch_status'
  | 'update_single'
  | 'delete_orders'
  | 'note_create'
  | 'note_update'
  | 'note_delete'
  | 'expense_create'
  | 'expense_update'
  | 'expense_delete';

export interface BatchEditJobPayload {
  updates: OrderItem[];
  creates: OrderItem[];
  deleteIds: string[];
  notaId?: string;
}

export interface CreateBatchJobPayload {
  items: OrderItem[];
  invoiceRecord?: InvoiceRecord;
}

export interface BatchStatusJobPayload {
  ids: string[];
  updates: {
    paymentStatus?: PaymentStatus;
    deliveryStatus?: DeliveryStatus;
    status?: 'pending' | 'selesai';
  };
}

export interface UpdateSingleJobPayload {
  orderId: string;
  updates: Partial<OrderItem>;
}

export interface DeleteOrdersJobPayload {
  orderIds: string[];
  invoiceIds?: string[];
}

export interface NoteCreateJobPayload {
  note: NoteItem;
}

export interface NoteUpdateJobPayload {
  noteId: string;
  updates: Partial<NoteItem>;
}

export interface NoteDeleteJobPayload {
  noteIds: string[];
}

export interface ExpenseCreateJobPayload {
  tempId: string;
  data: Partial<OperationalExpense>;
}

export interface ExpenseUpdateJobPayload {
  id: string;
  data: Partial<OperationalExpense>;
}

export interface ExpenseDeleteJobPayload {
  id: string;
}

export type SyncQueueJob =
  | {
      id: string;
      type: 'batch_edit';
      label: string;
      createdAt: number;
      retryCount: number;
      lastError?: string;
      payload: BatchEditJobPayload;
    }
  | {
      id: string;
      type: 'create_batch';
      label: string;
      createdAt: number;
      retryCount: number;
      lastError?: string;
      payload: CreateBatchJobPayload;
    }
  | {
      id: string;
      type: 'batch_status';
      label: string;
      createdAt: number;
      retryCount: number;
      lastError?: string;
      payload: BatchStatusJobPayload;
    }
  | {
      id: string;
      type: 'update_single';
      label: string;
      createdAt: number;
      retryCount: number;
      lastError?: string;
      payload: UpdateSingleJobPayload;
    }
  | {
      id: string;
      type: 'delete_orders';
      label: string;
      createdAt: number;
      retryCount: number;
      lastError?: string;
      payload: DeleteOrdersJobPayload;
    }
  | {
      id: string;
      type: 'note_create';
      label: string;
      createdAt: number;
      retryCount: number;
      lastError?: string;
      payload: NoteCreateJobPayload;
    }
  | {
      id: string;
      type: 'note_update';
      label: string;
      createdAt: number;
      retryCount: number;
      lastError?: string;
      payload: NoteUpdateJobPayload;
    }
  | {
      id: string;
      type: 'note_delete';
      label: string;
      createdAt: number;
      retryCount: number;
      lastError?: string;
      payload: NoteDeleteJobPayload;
    }
  | {
      id: string;
      type: 'expense_create';
      label: string;
      createdAt: number;
      retryCount: number;
      lastError?: string;
      payload: ExpenseCreateJobPayload;
    }
  | {
      id: string;
      type: 'expense_update';
      label: string;
      createdAt: number;
      retryCount: number;
      lastError?: string;
      payload: ExpenseUpdateJobPayload;
    }
  | {
      id: string;
      type: 'expense_delete';
      label: string;
      createdAt: number;
      retryCount: number;
      lastError?: string;
      payload: ExpenseDeleteJobPayload;
    };

export type SyncJobInput =
  | { type: 'batch_edit'; label: string; payload: BatchEditJobPayload }
  | { type: 'create_batch'; label: string; payload: CreateBatchJobPayload }
  | { type: 'batch_status'; label: string; payload: BatchStatusJobPayload }
  | { type: 'update_single'; label: string; payload: UpdateSingleJobPayload }
  | { type: 'delete_orders'; label: string; payload: DeleteOrdersJobPayload }
  | { type: 'note_create'; label: string; payload: NoteCreateJobPayload }
  | { type: 'note_update'; label: string; payload: NoteUpdateJobPayload }
  | { type: 'note_delete'; label: string; payload: NoteDeleteJobPayload }
  | { type: 'expense_create'; label: string; payload: ExpenseCreateJobPayload }
  | { type: 'expense_update'; label: string; payload: ExpenseUpdateJobPayload }
  | { type: 'expense_delete'; label: string; payload: ExpenseDeleteJobPayload };

export type SaveCircleStatus = 'idle' | 'saving' | 'saved' | 'offline_queued' | 'error';

export interface SyncQueueSnapshot {
  status: SaveCircleStatus;
  pendingCount: number;
  totalInCycle: number;
  completedInCycle: number;
  progress: number; // 0..100
  isProcessing: boolean;
  isOnline: boolean;
  activeLabel: string | null;
  lastError: string | null;
  lastSavedAt: number | null;
}

export interface SyncJobCompletionEvent {
  job: SyncQueueJob;
  returnedOrders?: OrderItem[];
  returnedExpense?: OperationalExpense;
  returnedNote?: NoteItem;
  invoiceNumber?: string;
}

type StatusListener = (snapshot: SyncQueueSnapshot) => void;
type CompletionListener = (event: SyncJobCompletionEvent) => void;

const statusListeners = new Set<StatusListener>();
const completionListeners = new Set<CompletionListener>();

let isProcessingQueue = false;
let lastSavedAt: number | null = null;
let lastError: string | null = null;
let activeLabel: string | null = null;
let totalInCycle = 0;
let completedInCycle = 0;
let activeJobProgress = 0;
let savedResetTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let progressTickTimer: ReturnType<typeof setInterval> | null = null;
let recentlySaved = false;

function isBrowserOnline(): boolean {
  if (typeof navigator === 'undefined') return true;
  return navigator.onLine !== false;
}

/**
 * Bangun descriptor HTTP request siap-pakai untuk IndexedDB / Service Worker Background Sync
 * agar public/sw.js dapat mengeksekusi antrean offline saat aplikasi ditutup total.
 */
function buildSwHttpRequestsForJob(job: SyncQueueJob): SwHttpRequestDescriptor[] {
  switch (job.type) {
    case 'batch_edit': {
      const updates = (job.payload.updates || []).map((u) => ({
        id: u.id,
        ...buildUpdatePesananPayload(u),
      }));
      const creates = (job.payload.creates || []).map((c) => buildPesananPayload(c));
      return [
        {
          url: '/api/pesanan?action=batch_edit',
          method: 'POST',
          body: {
            action: 'batch_edit',
            updates,
            creates,
            deleteIds: job.payload.deleteIds || [],
            notaId: job.payload.notaId,
          },
        },
      ];
    }
    case 'create_batch': {
      const reqs: SwHttpRequestDescriptor[] = [
        {
          url: '/api/pesanan',
          method: 'POST',
          body: { items: (job.payload.items || []).map(buildPesananPayload) },
        },
      ];
      if (job.payload.invoiceRecord) {
        reqs.push({
          url: '/api/transaksi',
          method: 'POST',
          body: buildTransaksiPayload(job.payload.invoiceRecord),
        });
      }
      return reqs;
    }
    case 'batch_status': {
      return [
        {
          url: '/api/pesanan?action=batch_status',
          method: 'POST',
          body: {
            action: 'batch_status',
            ids: job.payload.ids,
            ...job.payload.updates,
          },
        },
      ];
    }
    case 'update_single': {
      return [
        {
          url: `/api/pesanan?id=${encodeURIComponent(job.payload.orderId)}`,
          method: 'PUT',
          body: { id: job.payload.orderId, ...buildUpdatePesananPayload(job.payload.updates) },
        },
      ];
    }
    case 'delete_orders': {
      const reqs: SwHttpRequestDescriptor[] = [];
      if (job.payload.orderIds.length > 0) {
        reqs.push({
          url: '/api/pesanan',
          method: 'DELETE',
          body: { ids: job.payload.orderIds },
        });
      }
      for (const invId of job.payload.invoiceIds || []) {
        reqs.push({
          url: `/api/transaksi?id=${encodeURIComponent(invId)}`,
          method: 'DELETE',
        });
      }
      return reqs;
    }
    case 'note_create': {
      return [
        {
          url: '/api/notes',
          method: 'POST',
          body: buildNotesPayload(job.payload.note),
        },
      ];
    }
    case 'note_update': {
      return [
        {
          url: `/api/notes?id=${encodeURIComponent(job.payload.noteId)}`,
          method: 'PUT',
          body: buildNotesPayload(job.payload.updates),
        },
      ];
    }
    case 'note_delete': {
      return (job.payload.noteIds || []).map((id) => ({
        url: `/api/notes?id=${encodeURIComponent(id)}`,
        method: 'DELETE' as const,
      }));
    }
    case 'expense_create': {
      return [
        {
          url: '/api/pengeluaran',
          method: 'POST',
          body: { id: job.payload.tempId, ...job.payload.data },
        },
      ];
    }
    case 'expense_update': {
      return [
        {
          url: '/api/pengeluaran',
          method: 'PUT',
          body: { id: job.payload.id, ...job.payload.data },
        },
      ];
    }
    case 'expense_delete': {
      return [
        {
          url: `/api/pengeluaran?id=${encodeURIComponent(job.payload.id)}`,
          method: 'DELETE',
        },
      ];
    }
    default:
      return [];
  }
}

function mirrorQueueToBackgroundSync(queue: SyncQueueJob[]) {
  const idbRecords: SwIdbSyncRecord[] = queue.map((job) => ({
    id: job.id,
    label: job.label,
    createdAt: job.createdAt,
    httpRequests: buildSwHttpRequestsForJob(job),
  }));
  void mirrorJobsToIdb(idbRecords).then(() => {
    if (queue.length > 0) {
      void registerBackgroundSync();
    }
  });
}

export function getSyncQueue(): SyncQueueJob[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(SYNC_QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveSyncQueue(queue: SyncQueueJob[]) {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    if (queue.length === 0) {
      window.localStorage.removeItem(SYNC_QUEUE_STORAGE_KEY);
    } else {
      window.localStorage.setItem(SYNC_QUEUE_STORAGE_KEY, JSON.stringify(queue));
    }
  } catch (err) {
    console.warn('[syncQueue] Gagal menulis ke localStorage:', err);
  }
  mirrorQueueToBackgroundSync(queue);
}

/**
 * Hapus job yang sudah diam-diam diselesaikan oleh Service Worker Background Sync
 * saat aplikasi ditutup, agar tidak dieksekusi dua kali saat aplikasi dibuka kembali.
 */
export async function reconcileWithServiceWorker(explicitCompletedIds?: string[]): Promise<number> {
  const idbCompleted = await consumeSwCompletedJobIds();
  const combined = new Set<string>([...(explicitCompletedIds || []), ...idbCompleted]);
  if (combined.size === 0) return 0;

  const queue = getSyncQueue();
  const remaining = queue.filter((j) => !combined.has(j.id));
  const removedCount = queue.length - remaining.length;

  if (removedCount > 0) {
    saveSyncQueue(remaining);
    lastSavedAt = Date.now();
    lastError = null;
    if (remaining.length === 0) {
      recentlySaved = true;
      if (savedResetTimer) clearTimeout(savedResetTimer);
      savedResetTimer = setTimeout(() => {
        recentlySaved = false;
        savedResetTimer = null;
        emitStatus();
      }, 3500);
    }
    emitStatus();
  }
  return removedCount;
}

export function isSyncQueueBusy(): boolean {
  return isProcessingQueue || getSyncQueue().length > 0;
}

export function getSyncSnapshot(): SyncQueueSnapshot {
  const queue = getSyncQueue();
  const online = isBrowserOnline();
  const pendingCount = queue.length;

  let status: SaveCircleStatus = 'idle';
  let progress = 0;

  if (isProcessingQueue) {
    status = 'saving';
    const denom = Math.max(1, totalInCycle, pendingCount + completedInCycle);
    const rawPct = ((completedInCycle + activeJobProgress) / denom) * 100;
    progress = Math.max(12, Math.min(95, Math.round(rawPct)));
  } else if (pendingCount > 0) {
    status = online && lastError ? 'error' : 'offline_queued';
    progress = totalInCycle > 0 ? Math.min(90, Math.round((completedInCycle / Math.max(1, totalInCycle)) * 100)) : 0;
  } else if (recentlySaved) {
    status = 'saved';
    progress = 100;
  } else {
    status = 'idle';
    progress = 0;
  }

  return {
    status,
    pendingCount,
    totalInCycle,
    completedInCycle,
    progress,
    isProcessing: isProcessingQueue,
    isOnline: online,
    activeLabel,
    lastError,
    lastSavedAt,
  };
}

function emitStatus() {
  const snap = getSyncSnapshot();
  statusListeners.forEach((fn) => {
    try {
      fn(snap);
    } catch {
      // ignore listener error
    }
  });
}

function emitCompletion(event: SyncJobCompletionEvent) {
  completionListeners.forEach((fn) => {
    try {
      fn(event);
    } catch {
      // ignore listener error
    }
  });
}

export function subscribeSyncStatus(listener: StatusListener): () => void {
  statusListeners.add(listener);
  listener(getSyncSnapshot());
  return () => {
    statusListeners.delete(listener);
  };
}

export function subscribeSyncCompletion(listener: CompletionListener): () => void {
  completionListeners.add(listener);
  return () => {
    completionListeners.delete(listener);
  };
}

function startProgressTicker() {
  stopProgressTicker();
  activeJobProgress = 0.18;
  progressTickTimer = setInterval(() => {
    if (!isProcessingQueue) {
      stopProgressTicker();
      return;
    }
    activeJobProgress = activeJobProgress + (0.9 - activeJobProgress) * 0.22;
    emitStatus();
  }, 140);
}

function stopProgressTicker() {
  if (progressTickTimer) {
    clearInterval(progressTickTimer);
    progressTickTimer = null;
  }
}

function scheduleRetry(delayMs: number) {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (isBrowserOnline() && getSyncQueue().length > 0) {
      void flushSyncQueue();
    }
  }, delayMs);
}

/**
 * Menambahkan job simpan ke persistent localStorage + IndexedDB queue dan langsung memicu flush background.
 * Mengembalikan ID job secara sinkron (non-blocking), sehingga UI & modal bisa langsung ditutup.
 */
export function enqueueSyncJob(jobInput: SyncJobInput): string {
  const id = `sync-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const job: SyncQueueJob = {
    ...jobInput,
    id,
    createdAt: Date.now(),
    retryCount: 0,
  } as SyncQueueJob;

  const queue = getSyncQueue();
  queue.push(job);
  saveSyncQueue(queue);

  if (savedResetTimer) {
    clearTimeout(savedResetTimer);
    savedResetTimer = null;
  }
  recentlySaved = false;
  lastError = null;
  if (!isProcessingQueue) {
    totalInCycle = queue.length;
    completedInCycle = 0;
  } else {
    totalInCycle = Math.max(totalInCycle + 1, completedInCycle + queue.length);
  }

  emitStatus();

  if (isBrowserOnline()) {
    void flushSyncQueue();
  }

  return id;
}

async function executeJob(job: SyncQueueJob): Promise<{
  success: boolean;
  error?: string;
  returnedOrders?: OrderItem[];
  returnedExpense?: OperationalExpense;
  returnedNote?: NoteItem;
  invoiceNumber?: string;
}> {
  if (job.type === 'batch_edit') {
    const res = await batchEditOrdersInDb(job.payload);
    if (!res.success) {
      return { success: false, error: res.error || 'Gagal menyimpan edit pesanan' };
    }
    const combined = [...(res.updated || []), ...(res.created || [])];
    return {
      success: true,
      returnedOrders: combined,
      invoiceNumber: res.invoiceNumber,
    };
  }

  if (job.type === 'create_batch') {
    const res = await saveOrdersBatchToDb(job.payload.items);
    if (!res.success) {
      return { success: false, error: res.error || 'Gagal menyimpan pesanan baru' };
    }
    const finalItems =
      res.data && Array.isArray(res.data) && res.data.length > 0
        ? res.data
        : job.payload.items;

    const officialInvNum = finalItems[0]?.invoiceNumber || finalItems[0]?.invoice_number || '';
    if (job.payload.invoiceRecord) {
      const txToSave: InvoiceRecord = {
        ...job.payload.invoiceRecord,
        invoiceNumber: officialInvNum || job.payload.invoiceRecord.invoiceNumber,
        items: finalItems,
      };
      await saveTransactionToDb(txToSave).catch(() => {});
    }

    return {
      success: true,
      returnedOrders: finalItems,
      invoiceNumber: officialInvNum || undefined,
    };
  }

  if (job.type === 'batch_status') {
    const res = await batchUpdateStatusInDb(job.payload.ids, job.payload.updates);
    if (!res.success) {
      return { success: false, error: res.error || 'Gagal memperbarui status grup' };
    }
    return { success: true };
  }

  if (job.type === 'update_single') {
    const res = await updateOrderInDb(job.payload.orderId, job.payload.updates);
    if (!res.success) {
      return { success: false, error: res.error || 'Gagal memperbarui pesanan' };
    }
    return { success: true };
  }

  if (job.type === 'delete_orders') {
    if (job.payload.orderIds.length > 0) {
      const res = await deleteOrdersFromDb(job.payload.orderIds);
      if (!res.success) {
        return { success: false, error: res.error || 'Gagal menghapus pesanan dari server' };
      }
    }
    for (const invId of job.payload.invoiceIds || []) {
      const txRes = await deleteTransactionFromDb(invId);
      if (!txRes.success) {
        return { success: false, error: txRes.error || 'Gagal menghapus transaksi terkait' };
      }
    }
    return { success: true };
  }

  if (job.type === 'note_create') {
    const res = await saveNoteToDb(job.payload.note);
    if (!res.success) {
      return { success: false, error: res.error || 'Gagal menyimpan catatan follow up' };
    }
    return { success: true, returnedNote: res.data };
  }

  if (job.type === 'note_update') {
    const res = await updateNoteInDb(job.payload.noteId, job.payload.updates);
    if (!res.success) {
      return { success: false, error: res.error || 'Gagal memperbarui catatan follow up' };
    }
    return { success: true };
  }

  if (job.type === 'note_delete') {
    for (const noteId of job.payload.noteIds || []) {
      const res = await deleteNoteFromDb(noteId);
      if (!res.success) {
        return { success: false, error: res.error || 'Gagal menghapus catatan follow up' };
      }
    }
    return { success: true };
  }

  if (job.type === 'expense_create') {
    const res = await createOperationalExpenseInDb({ id: job.payload.tempId, ...job.payload.data });
    if (!res.success) {
      return { success: false, error: res.error || 'Gagal menyimpan pengeluaran operasional' };
    }
    return { success: true, returnedExpense: res.expense };
  }

  if (job.type === 'expense_update') {
    const res = await updateOperationalExpenseInDb(job.payload.id, job.payload.data);
    if (!res.success) {
      return { success: false, error: res.error || 'Gagal memperbarui pengeluaran operasional' };
    }
    return { success: true, returnedExpense: res.expense };
  }

  if (job.type === 'expense_delete') {
    const res = await deleteOperationalExpenseInDb(job.payload.id);
    if (!res.success) {
      return { success: false, error: res.error || 'Gagal menghapus pengeluaran operasional' };
    }
    return { success: true };
  }

  return { success: true };
}

/**
 * Memproses seluruh antrean simpan secara FIFO di latar belakang.
 * Aman dipanggil berkali-kali (singleton lock).
 */
export async function flushSyncQueue(): Promise<boolean> {
  if (isProcessingQueue) return false;

  // Bersihkan dulu job yang mungkin sudah diselesaikan oleh Service Worker di background
  await reconcileWithServiceWorker();

  const initialQueue = getSyncQueue();
  if (initialQueue.length === 0) {
    emitStatus();
    return true;
  }

  if (!isBrowserOnline()) {
    lastError = null;
    void registerBackgroundSync();
    emitStatus();
    return false;
  }

  isProcessingQueue = true;
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  if (totalInCycle < initialQueue.length) {
    totalInCycle = initialQueue.length;
    completedInCycle = 0;
  }

  let allSucceeded = true;

  try {
    while (true) {
      const queue = getSyncQueue();
      if (queue.length === 0) break;

      if (!isBrowserOnline()) {
        allSucceeded = false;
        void registerBackgroundSync();
        break;
      }

      const currentJob = queue[0];
      activeLabel = currentJob.label;
      startProgressTicker();
      emitStatus();

      const result = await executeJob(currentJob);
      stopProgressTicker();

      if (result.success) {
        const latestQueue = getSyncQueue().filter((j) => j.id !== currentJob.id);
        saveSyncQueue(latestQueue);
        completedInCycle += 1;
        activeJobProgress = 0;
        lastError = null;
        lastSavedAt = Date.now();
        emitCompletion({
          job: currentJob,
          returnedOrders: result.returnedOrders,
          returnedExpense: result.returnedExpense,
          returnedNote: result.returnedNote,
          invoiceNumber: result.invoiceNumber,
        });
        emitStatus();
      } else {
        allSucceeded = false;
        const latestQueue = getSyncQueue();
        if (latestQueue.length > 0 && latestQueue[0].id === currentJob.id) {
          latestQueue[0] = {
            ...latestQueue[0],
            retryCount: (latestQueue[0].retryCount || 0) + 1,
            lastError: result.error,
          };
          saveSyncQueue(latestQueue);
        }
        lastError = result.error || 'Koneksi terputus saat menyimpan ke server';
        const attempt = (currentJob.retryCount || 0) + 1;
        const backoffMs = Math.min(30000, attempt === 1 ? 2500 : attempt === 2 ? 6000 : 12000);
        if (isBrowserOnline()) {
          scheduleRetry(backoffMs);
        }
        break;
      }
    }
  } finally {
    stopProgressTicker();
    isProcessingQueue = false;
    activeLabel = null;
    activeJobProgress = 0;

    const remaining = getSyncQueue();
    if (remaining.length === 0 && allSucceeded && completedInCycle > 0) {
      recentlySaved = true;
      totalInCycle = 0;
      completedInCycle = 0;
      if (savedResetTimer) clearTimeout(savedResetTimer);
      savedResetTimer = setTimeout(() => {
        recentlySaved = false;
        savedResetTimer = null;
        emitStatus();
      }, 3500);
    }
    emitStatus();
  }

  return allSucceeded;
}

/**
 * Anti-Race-Condition Shield untuk Pesanan:
 * Menggabungkan data terbaru dari server dengan perubahan lokal yang MASIH menunggu di syncQueue.
 */
export function applyPendingQueueToOrders(
  serverOrders: OrderItem[],
  queue: SyncQueueJob[] = getSyncQueue()
): OrderItem[] {
  if (!queue || queue.length === 0) return serverOrders;

  let merged = [...serverOrders];

  for (const job of queue) {
    if (job.type === 'batch_edit') {
      const delSet = new Set((job.payload.deleteIds || []).map(String));
      if (delSet.size > 0) {
        merged = merged.filter((o) => !delSet.has(String(o.id)));
      }
      const updateMap = new Map(
        (job.payload.updates || []).map((u) => [String(u.id), u])
      );
      if (updateMap.size > 0) {
        merged = merged.map((o) => {
          const pending = updateMap.get(String(o.id));
          return pending ? { ...o, ...pending } : o;
        });
      }
      const creates = job.payload.creates || [];
      if (creates.length > 0) {
        const existingIds = new Set(merged.map((o) => String(o.id)));
        const missingCreates = creates.filter((c) => !existingIds.has(String(c.id)));
        if (missingCreates.length > 0) {
          merged = [...missingCreates, ...merged];
        }
      }
    } else if (job.type === 'create_batch') {
      const items = job.payload.items || [];
      const existingIds = new Set(merged.map((o) => String(o.id)));
      const missingItems = items.filter((c) => !existingIds.has(String(c.id)));
      if (missingItems.length > 0) {
        merged = [...missingItems, ...merged];
      }
    } else if (job.type === 'batch_status') {
      const targetSet = new Set((job.payload.ids || []).map(String));
      const { paymentStatus, deliveryStatus, status } = job.payload.updates;
      merged = merged.map((o) => {
        if (!targetSet.has(String(o.id))) return o;
        return {
          ...o,
          ...(paymentStatus ? { paymentStatus, status_pembayaran: paymentStatus } : {}),
          ...(deliveryStatus ? { deliveryStatus, status_pengiriman: deliveryStatus } : {}),
          ...(status ? { status } : {}),
        };
      });
    } else if (job.type === 'update_single') {
      const targetId = String(job.payload.orderId);
      const upd = job.payload.updates;
      merged = merged.map((o) => (String(o.id) === targetId ? { ...o, ...upd } : o));
    } else if (job.type === 'delete_orders') {
      const delSet = new Set((job.payload.orderIds || []).map(String));
      if (delSet.size > 0) {
        merged = merged.filter((o) => !delSet.has(String(o.id)));
      }
    }
  }

  return merged;
}

/**
 * Anti-Race-Condition Shield untuk Invoices (hapus transaksi pending tidak muncul lagi sebelum server selesai)
 */
export function applyPendingQueueToInvoices(
  serverInvoices: InvoiceRecord[],
  queue: SyncQueueJob[] = getSyncQueue()
): InvoiceRecord[] {
  if (!queue || queue.length === 0) return serverInvoices;
  let merged = [...serverInvoices];
  for (const job of queue) {
    if (job.type === 'delete_orders' && job.payload.invoiceIds && job.payload.invoiceIds.length > 0) {
      const delInvSet = new Set(job.payload.invoiceIds.map(String));
      merged = merged.filter((inv) => !delInvSet.has(String(inv.id)));
    }
  }
  return merged;
}

/**
 * Anti-Race-Condition Shield untuk Catatan Follow Up
 */
export function applyPendingQueueToNotes(
  serverNotes: NoteItem[],
  queue: SyncQueueJob[] = getSyncQueue()
): NoteItem[] {
  if (!queue || queue.length === 0) return serverNotes;
  let merged = [...serverNotes];
  for (const job of queue) {
    if (job.type === 'note_create') {
      const exists = merged.some((n) => String(n.id) === String(job.payload.note.id));
      if (!exists) merged = [job.payload.note, ...merged];
    } else if (job.type === 'note_update') {
      merged = merged.map((n) =>
        String(n.id) === String(job.payload.noteId) ? { ...n, ...job.payload.updates } : n
      );
    } else if (job.type === 'note_delete') {
      const delSet = new Set((job.payload.noteIds || []).map(String));
      merged = merged.filter((n) => !delSet.has(String(n.id)));
    }
  }
  return merged;
}

/**
 * Anti-Race-Condition Shield untuk Pengeluaran Operasional
 */
export function applyPendingQueueToExpenses(
  serverExpenses: OperationalExpense[],
  queue: SyncQueueJob[] = getSyncQueue()
): OperationalExpense[] {
  if (!queue || queue.length === 0) return serverExpenses;
  let merged = [...serverExpenses];
  for (const job of queue) {
    if (job.type === 'expense_create') {
      const exists = merged.some((e) => String(e.id) === String(job.payload.tempId));
      if (!exists) {
        const d = job.payload.data;
        merged = [
          {
            id: job.payload.tempId,
            tanggal: d.tanggal || new Date().toISOString().slice(0, 10),
            kategori: d.kategori || 'Lainnya',
            nominal: Number(d.nominal) || 0,
            metodePembayaran: d.metodePembayaran || d.metode_pembayaran || 'Tunai',
            metode_pembayaran: d.metodePembayaran || d.metode_pembayaran || 'Tunai',
            keterangan: d.keterangan || '',
            createdAt: d.createdAt || new Date().toISOString(),
            created_at: d.created_at || new Date().toISOString(),
            updatedAt: d.updatedAt || new Date().toISOString(),
            updated_at: d.updated_at || new Date().toISOString(),
          },
          ...merged,
        ];
      }
    } else if (job.type === 'expense_update') {
      merged = merged.map((e) =>
        String(e.id) === String(job.payload.id) ? { ...e, ...job.payload.data } : e
      );
    } else if (job.type === 'expense_delete') {
      merged = merged.filter((e) => String(e.id) !== String(job.payload.id));
    }
  }
  return merged;
}

/**
 * Reset helper for unit tests
 */
export function __resetSyncQueueForTests() {
  stopProgressTicker();
  if (savedResetTimer) {
    clearTimeout(savedResetTimer);
    savedResetTimer = null;
  }
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  isProcessingQueue = false;
  recentlySaved = false;
  lastSavedAt = null;
  lastError = null;
  activeLabel = null;
  totalInCycle = 0;
  completedInCycle = 0;
  activeJobProgress = 0;
  saveSyncQueue([]);
  emitStatus();
}
