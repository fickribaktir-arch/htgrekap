import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { OrderItem, NoteItem, OperationalExpense, InvoiceRecord } from '../types';

const mockBatchEditOrdersInDb = vi.fn();
const mockSaveOrdersBatchToDb = vi.fn();
const mockSaveTransactionToDb = vi.fn();
const mockBatchUpdateStatusInDb = vi.fn();
const mockUpdateOrderInDb = vi.fn();
const mockDeleteOrdersFromDb = vi.fn();
const mockDeleteTransactionFromDb = vi.fn();
const mockSaveNoteToDb = vi.fn();
const mockUpdateNoteInDb = vi.fn();
const mockDeleteNoteFromDb = vi.fn();
const mockCreateExpenseInDb = vi.fn();
const mockUpdateExpenseInDb = vi.fn();
const mockDeleteExpenseInDb = vi.fn();

vi.mock('./supabaseDb', () => ({
  batchEditOrdersInDb: (...args: any[]) => mockBatchEditOrdersInDb(...args),
  saveOrdersBatchToDb: (...args: any[]) => mockSaveOrdersBatchToDb(...args),
  saveTransactionToDb: (...args: any[]) => mockSaveTransactionToDb(...args),
  batchUpdateStatusInDb: (...args: any[]) => mockBatchUpdateStatusInDb(...args),
  updateOrderInDb: (...args: any[]) => mockUpdateOrderInDb(...args),
  deleteOrdersFromDb: (...args: any[]) => mockDeleteOrdersFromDb(...args),
  deleteTransactionFromDb: (...args: any[]) => mockDeleteTransactionFromDb(...args),
  saveNoteToDb: (...args: any[]) => mockSaveNoteToDb(...args),
  updateNoteInDb: (...args: any[]) => mockUpdateNoteInDb(...args),
  deleteNoteFromDb: (...args: any[]) => mockDeleteNoteFromDb(...args),
  createOperationalExpenseInDb: (...args: any[]) => mockCreateExpenseInDb(...args),
  updateOperationalExpenseInDb: (...args: any[]) => mockUpdateExpenseInDb(...args),
  deleteOperationalExpenseInDb: (...args: any[]) => mockDeleteExpenseInDb(...args),
  buildPesananPayload: (x: any) => x,
  buildUpdatePesananPayload: (x: any) => x,
  buildTransaksiPayload: (x: any) => x,
  buildNotesPayload: (x: any) => x,
}));

const mockMirrorJobsToIdb = vi.fn().mockResolvedValue(undefined);
const mockConsumeSwCompletedJobIds = vi.fn().mockResolvedValue([]);
const mockRegisterBackgroundSync = vi.fn().mockResolvedValue(true);

vi.mock('./syncIdb', () => ({
  mirrorJobsToIdb: (...args: any[]) => mockMirrorJobsToIdb(...args),
  consumeSwCompletedJobIds: (...args: any[]) => mockConsumeSwCompletedJobIds(...args),
  registerBackgroundSync: (...args: any[]) => mockRegisterBackgroundSync(...args),
}));

import {
  SYNC_QUEUE_STORAGE_KEY,
  enqueueSyncJob,
  flushSyncQueue,
  reconcileWithServiceWorker,
  getSyncQueue,
  getSyncSnapshot,
  applyPendingQueueToOrders,
  applyPendingQueueToInvoices,
  applyPendingQueueToNotes,
  applyPendingQueueToExpenses,
  __resetSyncQueueForTests,
} from './syncQueue';

function makeOrder(overrides: Partial<OrderItem> = {}): OrderItem {
  return {
    id: 'ord-1',
    notaId: 'nota-1',
    tanggal: '2026-11-17',
    toko: 'Singojuruh',
    tujuanDapur: 'Singojuruh',
    pemasok: 'Indo sayur',
    namaBarang: 'Sawi Putih',
    qty: 80,
    satuan: 'Kg',
    hargaBeli: 12500,
    hargaJual: 16000,
    cashback: 0,
    retur: 0,
    status: 'pending',
    paymentStatus: 'UNPAID',
    deliveryStatus: 'DONE',
    ...overrides,
  };
}

describe('syncQueue offline-first, Background Sync & full-entity shields', () => {
  const originalOnLineDescriptor = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine');

  const setNavigatorOnline = (online: boolean) => {
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      get: () => online,
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockConsumeSwCompletedJobIds.mockResolvedValue([]);
    window.localStorage.clear();
    setNavigatorOnline(true);
    __resetSyncQueueForTests();
  });

  afterEach(() => {
    __resetSyncQueueForTests();
    if (originalOnLineDescriptor) {
      Object.defineProperty(Navigator.prototype, 'onLine', originalOnLineDescriptor);
    }
  });

  it('protects pending cashback edits from stale Realtime/DB fetches via applyPendingQueueToOrders', () => {
    setNavigatorOnline(false);

    const editedItem1 = makeOrder({ id: 'ord-1', namaBarang: 'Sawi Putih', cashback: 2000 });
    const editedItem2 = makeOrder({ id: 'ord-2', namaBarang: 'Jahe', cashback: 1500 });
    const addedItem = makeOrder({ id: 'ord-new', namaBarang: 'Kemiri', cashback: 2000 });

    enqueueSyncJob({
      type: 'batch_edit',
      label: 'Edit 3 item',
      payload: {
        updates: [editedItem1, editedItem2],
        creates: [addedItem],
        deleteIds: ['ord-deleted'],
        notaId: 'nota-1',
      },
    });

    const staleServerOrders: OrderItem[] = [
      makeOrder({ id: 'ord-1', namaBarang: 'Sawi Putih', cashback: 0 }),
      makeOrder({ id: 'ord-2', namaBarang: 'Jahe', cashback: 0 }),
      makeOrder({ id: 'ord-deleted', namaBarang: 'Serai', cashback: 0 }),
    ];

    const merged = applyPendingQueueToOrders(staleServerOrders);

    expect(merged.find((o) => o.id === 'ord-1')?.cashback).toBe(2000);
    expect(merged.find((o) => o.id === 'ord-2')?.cashback).toBe(1500);
    expect(merged.find((o) => o.id === 'ord-new')?.cashback).toBe(2000);
    expect(merged.find((o) => o.id === 'ord-deleted')).toBeUndefined();
  });

  it('queues locally in localStorage + mirrors to IndexedDB when offline and flushes when back online', async () => {
    setNavigatorOnline(false);

    const edited = makeOrder({ id: 'ord-10', cashback: 6000 });
    enqueueSyncJob({
      type: 'batch_edit',
      label: 'Edit 1 item (Singojuruh)',
      payload: {
        updates: [edited],
        creates: [],
        deleteIds: [],
        notaId: 'nota-1',
      },
    });

    expect(mockBatchEditOrdersInDb).not.toHaveBeenCalled();
    expect(mockMirrorJobsToIdb).toHaveBeenCalled();
    expect(getSyncQueue()).toHaveLength(1);
    expect(window.localStorage.getItem(SYNC_QUEUE_STORAGE_KEY)).toContain('ord-10');
    expect(getSyncSnapshot().status).toBe('offline_queued');
    expect(getSyncSnapshot().pendingCount).toBe(1);

    mockBatchEditOrdersInDb.mockResolvedValueOnce({
      success: true,
      updated: [edited],
      created: [],
      invoiceNumber: 'INV/09/XI/2026',
    });

    setNavigatorOnline(true);
    const ok = await flushSyncQueue();

    expect(ok).toBe(true);
    expect(mockBatchEditOrdersInDb).toHaveBeenCalledTimes(1);
    expect(getSyncQueue()).toHaveLength(0);
    expect(window.localStorage.getItem(SYNC_QUEUE_STORAGE_KEY)).toBeNull();
    expect(getSyncSnapshot().status).toBe('saved');
    expect(getSyncSnapshot().progress).toBe(100);
  });

  it('retains job in queue with incremented retryCount and error status when server save fails', async () => {
    setNavigatorOnline(false);
    enqueueSyncJob({
      type: 'batch_edit',
      label: 'Edit 2 item',
      payload: {
        updates: [makeOrder({ id: 'ord-99', cashback: 4000 })],
        creates: [],
        deleteIds: [],
      },
    });

    mockBatchEditOrdersInDb.mockResolvedValueOnce({
      success: false,
      error: 'Koneksi timeout',
    });

    setNavigatorOnline(true);
    const ok = await flushSyncQueue();

    expect(ok).toBe(false);
    const remaining = getSyncQueue();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].retryCount).toBe(1);
    expect(remaining[0].lastError).toBe('Koneksi timeout');
    expect(getSyncSnapshot().status).toBe('error');
    expect(getSyncSnapshot().pendingCount).toBe(1);
  });

  it('protects pending deletes, follow-up notes, and operational expenses across server refreshes', () => {
    setNavigatorOnline(false);

    enqueueSyncJob({
      type: 'delete_orders',
      label: 'Hapus nota',
      payload: { orderIds: ['ord-del'], invoiceIds: ['inv-del'] },
    });

    const newNote: NoteItem = {
      id: 'note-local-1',
      tujuanDapur: 'Singojuruh',
      namaBarang: 'Cabai',
      catatan: 'Susulan',
      status: 'FOLLOW UP',
      isDone: false,
      createdAt: '2026-11-19T00:00:00Z',
    };
    enqueueSyncJob({
      type: 'note_create',
      label: 'Simpan Follow Up',
      payload: { note: newNote },
    });
    enqueueSyncJob({
      type: 'note_delete',
      label: 'Hapus Follow Up',
      payload: { noteIds: ['note-old'] },
    });

    enqueueSyncJob({
      type: 'expense_create',
      label: 'Simpan pengeluaran',
      payload: {
        tempId: 'exp-local-1',
        data: { tanggal: '2026-11-19', kategori: 'Bensin', nominal: 50000, keterangan: 'Solar' },
      },
    });
    enqueueSyncJob({
      type: 'expense_delete',
      label: 'Hapus pengeluaran',
      payload: { id: 'exp-old' },
    });

    const orders = applyPendingQueueToOrders([makeOrder({ id: 'ord-1' }), makeOrder({ id: 'ord-del' })]);
    expect(orders.map((o) => o.id)).toEqual(['ord-1']);

    const invoices = applyPendingQueueToInvoices([
      { id: 'inv-keep' } as InvoiceRecord,
      { id: 'inv-del' } as InvoiceRecord,
    ]);
    expect(invoices.map((i) => i.id)).toEqual(['inv-keep']);

    const notes = applyPendingQueueToNotes([
      { id: 'note-old', catatan: 'lama', isDone: false, createdAt: '' } as NoteItem,
    ]);
    expect(notes.map((n) => n.id)).toEqual(['note-local-1']);

    const expenses = applyPendingQueueToExpenses([
      { id: 'exp-old', tanggal: '2026-11-18', kategori: 'Parkir', nominal: 5000, metodePembayaran: 'Tunai', keterangan: '' } as OperationalExpense,
    ]);
    expect(expenses.map((e) => e.id)).toEqual(['exp-local-1']);
  });

  it('reconciles jobs already completed silently by Service Worker Background Sync without duplicate execution', async () => {
    setNavigatorOnline(false);

    const jobId = enqueueSyncJob({
      type: 'delete_orders',
      label: 'Hapus pesanan offline',
      payload: { orderIds: ['ord-sw-1'], invoiceIds: [] },
    });

    expect(getSyncQueue()).toHaveLength(1);

    // Simulate Service Worker finished this job while app was closed
    mockConsumeSwCompletedJobIds.mockResolvedValueOnce([jobId]);

    const removed = await reconcileWithServiceWorker();
    expect(removed).toBe(1);
    expect(getSyncQueue()).toHaveLength(0);
    expect(mockDeleteOrdersFromDb).not.toHaveBeenCalled();
  });
});
