import { useState, useRef, useEffect, useCallback, Dispatch, SetStateAction } from 'react';
import { OrderItem, InvoiceRecord, NoteItem, OperationalExpense } from '../types';
import { TabType } from '../components/BottomNav';
import { 
  fetchOrdersFromDb, 
  fetchTransactionsFromDb, 
  fetchNotesFromDb,
  fetchOperationalExpensesFromDb 
} from '../lib/supabaseDb';
import { subscribeToTableChanges } from '../lib/supabaseClient';
import { invalidateCache } from '../lib/cacheManager';
import {
  SyncQueueSnapshot,
  getSyncSnapshot,
  subscribeSyncStatus,
  subscribeSyncCompletion,
  flushSyncQueue,
  reconcileWithServiceWorker,
  isSyncQueueBusy,
  applyPendingQueueToOrders,
  applyPendingQueueToInvoices,
  applyPendingQueueToNotes,
  applyPendingQueueToExpenses,
} from '../lib/syncQueue';

interface UseDatabaseSyncProps {
  activeTab: TabType;
  setOrders: Dispatch<SetStateAction<OrderItem[]>>;
  setInvoices: Dispatch<SetStateAction<InvoiceRecord[]>>;
  setNotes: Dispatch<SetStateAction<NoteItem[]>>;
  setOperationalExpenses?: Dispatch<SetStateAction<OperationalExpense[]>>;
  showToast: (message: string, type?: 'success' | 'delete' | 'edit' | 'info' | 'error') => void;
}

export function useDatabaseSync({
  activeTab,
  setOrders,
  setInvoices,
  setNotes,
  setOperationalExpenses,
  showToast,
}: UseDatabaseSyncProps) {
  const [isLoadingDb, setIsLoadingDb] = useState(false);
  const [dbError, setDbError] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [lastSyncedTime, setLastSyncedTime] = useState<string | undefined>();
  const [syncStatus, setSyncStatus] = useState<SyncQueueSnapshot>(() => getSyncSnapshot());

  const isFetchingDataRef = useRef(false);
  const pendingRealtimeRefreshRef = useRef(false);
  const realtimeDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadDatabaseData = useCallback(async (showToastNotice = false) => {
    if (isFetchingDataRef.current) return;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsOnline(false);
      setIsLoadingDb(false);
      if (showToastNotice) {
        showToast('Anda sedang offline. Menampilkan data lokal terakhir.', 'info');
      }
      return;
    }

    isFetchingDataRef.current = true;
    setIsLoadingDb(true);
    setDbError(null);
    try {
      const [ordersRes, txRes, notesRes, expensesRes] = await Promise.all([
        fetchOrdersFromDb({ forceRefresh: showToastNotice }),
        fetchTransactionsFromDb(500, 1, showToastNotice, true),
        fetchNotesFromDb(showToastNotice),
        fetchOperationalExpensesFromDb(showToastNotice),
      ]);

      let loadedOrdersCount = 0;
      let loadedInvoicesCount = 0;
      let loadedNotesCount = 0;
      let loadedExpensesCount = 0;

      if (ordersRes.success && Array.isArray(ordersRes.orders)) {
        // Anti-Race-Condition Shield: lindungi editan/cashback yang masih antre di syncQueue
        const protectedOrders = applyPendingQueueToOrders(ordersRes.orders);
        setOrders(protectedOrders);
        loadedOrdersCount = protectedOrders.length;
      }

      if (txRes.success && Array.isArray(txRes.transactions)) {
        const protectedInvoices = applyPendingQueueToInvoices(txRes.transactions);
        setInvoices(protectedInvoices);
        loadedInvoicesCount = protectedInvoices.length;
      }

      if (notesRes.success && Array.isArray(notesRes.notes)) {
        const protectedNotes = applyPendingQueueToNotes(notesRes.notes);
        setNotes(protectedNotes);
        loadedNotesCount = protectedNotes.length;
      }

      if (expensesRes.success && Array.isArray(expensesRes.expenses) && setOperationalExpenses) {
        const protectedExpenses = applyPendingQueueToExpenses(expensesRes.expenses);
        setOperationalExpenses(protectedExpenses);
        loadedExpensesCount = protectedExpenses.length;
      }

      const nowStr = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
      setLastSyncedTime(`Pukul ${nowStr}`);

      if (ordersRes.error && txRes.error && notesRes.error) {
        const errText = ordersRes.error || txRes.error || notesRes.error || 'Gagal koneksi ke database Supabase';
        setDbError(errText);
        showToast('Sedang offline / koneksi terputus. Menampilkan data lokal terakhir.', 'info');
      } else if (showToastNotice) {
        showToast(
          `Berhasil memuat ${loadedOrdersCount} pesanan, ${loadedExpensesCount} pengeluaran, ${loadedNotesCount} catatan & ${loadedInvoicesCount} transaksi dari Supabase!`,
          'success'
        );
      }
    } catch (err: any) {
      console.warn('Gagal memuat data dari Supabase (menggunakan mode data lokal HP):', err);
      setDbError(err?.message || 'Gagal koneksi ke Supabase');
      if (showToastNotice) {
        showToast('Mode offline: Menampilkan data lokal terakhir dari perangkat.', 'info');
      }
    } finally {
      setIsLoadingDb(false);
      isFetchingDataRef.current = false;
    }
  }, [setOrders, setInvoices, setNotes, setOperationalExpenses, showToast]);

  // Subscribe to persistent background sync queue status & completions
  useEffect(() => {
    const unsubStatus = subscribeSyncStatus((snap) => {
      setSyncStatus(snap);
      // Jika tadi ada Realtime event yang tertahan selama proses simpan, jalankan 1x sync bersih setelah antrean kosong
      if (!snap.isProcessing && snap.pendingCount === 0 && pendingRealtimeRefreshRef.current) {
        pendingRealtimeRefreshRef.current = false;
        void loadDatabaseData(false);
      }
    });

    const unsubCompletion = subscribeSyncCompletion((event) => {
      // Sinkronkan nomor invoice resmi / data terbaru dari server ke state lokal tanpa menghapus item lain
      if (event.returnedOrders && event.returnedOrders.length > 0) {
        const idMap = new Map(event.returnedOrders.map((it) => [String(it.id), it]));
        setOrders((prev) =>
          prev.map((o) => {
            const matched = idMap.get(String(o.id));
            return matched ? { ...o, ...matched } : o;
          })
        );
      }
      if (event.invoiceNumber && event.job.type === 'create_batch' && event.job.payload.invoiceRecord) {
        const txId = event.job.payload.invoiceRecord.id;
        setInvoices((prev) =>
          prev.map((inv) =>
            inv.id === txId
              ? { ...inv, invoiceNumber: event.invoiceNumber!, items: event.returnedOrders || inv.items }
              : inv
          )
        );
      }
      if (event.returnedExpense && setOperationalExpenses) {
        const targetTempId =
          event.job.type === 'expense_create'
            ? event.job.payload.tempId
            : event.job.type === 'expense_update'
            ? event.job.payload.id
            : event.returnedExpense.id;
        setOperationalExpenses((prev) =>
          prev.map((e) => (String(e.id) === String(targetTempId) ? event.returnedExpense! : e))
        );
      }
      if (event.returnedNote && event.job.type === 'note_create') {
        const tempNoteId = event.job.payload.note.id;
        setNotes((prev) =>
          prev.map((n) => (String(n.id) === String(tempNoteId) ? event.returnedNote! : n))
        );
      }
    });

    const handleSwMessage = (event: MessageEvent) => {
      if (event.data && event.data.type === 'HTG_SW_SYNC_DONE') {
        const ids = Array.isArray(event.data.completedIds) ? event.data.completedIds : [];
        void reconcileWithServiceWorker(ids).then(() => loadDatabaseData(false));
      }
    };

    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleSwMessage);
    }

    return () => {
      unsubStatus();
      unsubCompletion();
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleSwMessage);
      }
    };
  }, [loadDatabaseData, setOrders, setInvoices, setNotes, setOperationalExpenses]);

  // Initial load: flush any leftover offline queue first, then fetch latest DB state
  useEffect(() => {
    let active = true;
    const bootSync = async () => {
      if (typeof navigator === 'undefined' || navigator.onLine) {
        await flushSyncQueue();
      }
      if (active) {
        await loadDatabaseData(false);
      }
    };
    void bootSync();
    return () => {
      active = false;
    };
  }, [loadDatabaseData]);

  // Automatic multi-device & online listeners + Debounced Supabase Realtime
  useEffect(() => {
    const scheduleDebouncedRealtimeRefresh = () => {
      if (realtimeDebounceTimerRef.current) {
        clearTimeout(realtimeDebounceTimerRef.current);
      }
      realtimeDebounceTimerRef.current = setTimeout(() => {
        realtimeDebounceTimerRef.current = null;
        // JANGAN timpa state saat antrean simpan masih aktif! Tunda hingga selesai.
        if (isSyncQueueBusy()) {
          pendingRealtimeRefreshRef.current = true;
          return;
        }
        void loadDatabaseData(false);
      }, 750);
    };

    const handleOnline = async () => {
      setIsOnline(true);
      const hadPending = isSyncQueueBusy();
      if (hadPending) {
        showToast('Internet terhubung! Menyimpan antrean data lokal ke server...', 'info');
        const flushed = await flushSyncQueue();
        if (flushed) {
          showToast('Semua data lokal berhasil tersimpan ke server!', 'success');
        }
      } else {
        showToast('Internet terhubung! Memperbarui data dari database...', 'info');
      }
      await loadDatabaseData(false);
    };

    const handleOffline = () => {
      setIsOnline(false);
      setSyncStatus(getSyncSnapshot());
      showToast('Koneksi terputus. Perubahan akan disimpan lokal & otomatis sync saat online.', 'info');
    };

    const handleVisibility = async () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        if (isSyncQueueBusy()) {
          await flushSyncQueue();
        }
        await loadDatabaseData(false);
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibility);

    let unsubscribePesanan: (() => void) | undefined;
    let unsubscribeNotes: (() => void) | undefined;
    let unsubscribePengeluaran: (() => void) | undefined;

    const setupRealtime = async () => {
      try {
        if (activeTab === 'dashboard' || activeTab === 'pengiriman') {
          unsubscribePesanan = await subscribeToTableChanges('pesanan', () => {
            invalidateCache('pesanan');
            invalidateCache('summary');
            scheduleDebouncedRealtimeRefresh();
          });
          unsubscribeNotes = await subscribeToTableChanges('notes', () => {
            invalidateCache('notes');
            scheduleDebouncedRealtimeRefresh();
          });
          unsubscribePengeluaran = await subscribeToTableChanges('pengeluaran_operasional', () => {
            scheduleDebouncedRealtimeRefresh();
          });
        } else if (activeTab === 'pengeluaran') {
          unsubscribePengeluaran = await subscribeToTableChanges('pengeluaran_operasional', () => {
            scheduleDebouncedRealtimeRefresh();
          });
        }
      } catch (err) {
        console.warn('Realtime subscription tidak aktif, menggunakan mode fetch-on-demand:', err);
      }
    };

    setupRealtime();

    return () => {
      if (realtimeDebounceTimerRef.current) {
        clearTimeout(realtimeDebounceTimerRef.current);
        realtimeDebounceTimerRef.current = null;
      }
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibility);
      if (unsubscribePesanan) unsubscribePesanan();
      if (unsubscribeNotes) unsubscribeNotes();
      if (unsubscribePengeluaran) unsubscribePengeluaran();
    };
  }, [activeTab, loadDatabaseData, showToast]);

  const triggerManualSync = useCallback(async () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      showToast('Masih offline. Data aman di lokal dan akan otomatis tersimpan saat internet aktif.', 'info');
      return;
    }
    const hadPending = isSyncQueueBusy();
    const ok = await flushSyncQueue();
    if (hadPending && ok) {
      showToast('Semua antrean tersimpan ke server!', 'success');
    } else if (hadPending && !ok) {
      showToast('Sebagian antrean belum terkirim. Akan dicoba otomatis lagi.', 'info');
    }
    await loadDatabaseData(false);
  }, [loadDatabaseData, showToast]);

  return {
    isLoadingDb,
    setIsLoadingDb,
    dbError,
    setDbError,
    isOnline,
    lastSyncedTime,
    syncStatus,
    triggerManualSync,
    loadDatabaseData,
  };
}
