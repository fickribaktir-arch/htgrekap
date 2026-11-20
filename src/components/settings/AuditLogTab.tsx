import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  History,
  RotateCcw,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  Search,
  Database,
  Trash2,
  Pencil,
} from 'lucide-react';
import {
  PesananAuditLogItem,
  fetchPesananAuditLogsFromDb,
  restorePesananFromAuditInDb,
} from '../../lib/supabaseDb';
import { formatRupiah } from '../../lib/formatters';

interface AuditLogTabProps {
  onRefreshData?: () => void | Promise<void>;
}

export const AuditLogTab: React.FC<AuditLogTabProps> = ({ onRefreshData }) => {
  const [logs, setLogs] = useState<PesananAuditLogItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [tableMissing, setTableMissing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [filterMode, setFilterMode] = useState<'all' | 'cashback' | 'delete'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [confirmRestoreId, setConfirmRestoreId] = useState<number | null>(null);
  const [restoringId, setRestoringId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadLogs = useCallback(async () => {
    setIsLoading(true);
    setErrorMsg(null);
    const res = await fetchPesananAuditLogsFromDb({ limit: 80 });
    if (!res.success) {
      setErrorMsg(res.error || 'Gagal memuat riwayat audit log.');
      setLogs([]);
    } else {
      setTableMissing(Boolean(res.tableMissing));
      setLogs(res.logs || []);
      if (res.tableMissing && res.message) {
        setErrorMsg(res.message);
      }
    }
    setIsLoading(false);
  }, []);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const handleRestore = async (log: PesananAuditLogItem) => {
    setRestoringId(log.id);
    setFeedback(null);
    const res = await restorePesananFromAuditInDb(log.id);
    setRestoringId(null);
    setConfirmRestoreId(null);

    if (!res.success) {
      setFeedback({
        type: 'error',
        text: res.error || 'Gagal memulihkan data dari audit log.',
      });
      return;
    }

    setFeedback({
      type: 'success',
      text: `Berhasil memulihkan "${log.item || 'Pesanan'}" (${log.dapur || '-'}) ke kondisi sebelumnya.`,
    });
    await loadLogs();
    if (onRefreshData) {
      await onRefreshData();
    }
  };

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return logs.filter((log) => {
      if (filterMode === 'cashback') {
        const oldCb = Number(log.old_cashback ?? 0);
        const newCb = Number(log.new_cashback ?? 0);
        if (oldCb === newCb && !(log.action === 'DELETE' && oldCb > 0)) return false;
      } else if (filterMode === 'delete') {
        if (log.action !== 'DELETE') return false;
      }
      if (!q) return true;
      return (
        (log.item || '').toLowerCase().includes(q) ||
        (log.dapur || '').toLowerCase().includes(q) ||
        (log.toko || '').toLowerCase().includes(q) ||
        (log.invoice_number || '').toLowerCase().includes(q)
      );
    });
  }, [logs, filterMode, searchQuery]);

  const formatTimestamp = (iso: string) => {
    try {
      return new Date(iso).toLocaleString('id-ID', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return iso;
    }
  };

  return (
    <div className="space-y-3 font-sans">
      {/* Header Banner */}
      <div className="rounded-2xl border border-indigo-200/80 dark:border-indigo-900/60 bg-indigo-50/70 dark:bg-indigo-950/30 p-3.5 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <History className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <h3 className="text-xs sm:text-sm font-black text-slate-900 dark:text-slate-100">
              Riwayat Audit &amp; Recovery Cashback
            </h3>
          </div>
          <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
            Mencatat otomatis setiap perubahan cashback, harga jual/beli, qty, retur, dan item terhapus langsung di database Postgres sehingga bisa dipulihkan dalam 1 klik.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadLogs()}
          disabled={isLoading}
          className="px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:text-indigo-600 dark:hover:text-indigo-400 text-[11px] font-bold flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          <span>Muat Ulang</span>
        </button>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`rounded-xl border p-3 text-xs font-bold flex items-center gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
              : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Setup Notice if SQL migration not run yet */}
      {tableMissing && (
        <div className="rounded-2xl border border-amber-300 dark:border-amber-800 bg-amber-50/90 dark:bg-amber-950/40 p-3.5 space-y-2">
          <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300">
            <Database className="w-4 h-4 shrink-0" />
            <span className="text-xs font-black">Perlu Aktivasi 1x di Supabase SQL Editor</span>
          </div>
          <p className="text-[11px] text-amber-900/90 dark:text-amber-200/90 leading-relaxed">
            Tabel <code className="font-mono font-bold">pesanan_audit_log</code> dan RPC transaksi atomik belum terpasang di Supabase Anda. Jalankan skrip{' '}
            <code className="font-mono font-bold">migrations/20261119_atomic_batch_edit_and_audit_log.sql</code> di{' '}
            <strong>Supabase Dashboard → SQL Editor → Run</strong> untuk mengaktifkan pencatatan otomatis dan recovery 1-klik.
          </p>
        </div>
      )}

      {/* Filter & Search Bar */}
      {!tableMissing && (
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari nama barang, dapur, toko, atau no invoice..."
              className="w-full pl-8 pr-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
            />
          </div>
          <div className="inline-flex items-center gap-1 rounded-xl bg-slate-100 dark:bg-slate-800 p-1 border border-slate-200/80 dark:border-slate-700">
            {([
              ['all', 'Semua'],
              ['cashback', 'Cashback'],
              ['delete', 'Terhapus'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilterMode(key)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors cursor-pointer ${
                  filterMode === key
                    ? 'bg-indigo-600 text-white shadow-2xs'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Logs List */}
      {isLoading ? (
        <div className="py-10 text-center text-xs font-semibold text-slate-400 dark:text-slate-500">
          Memuat riwayat audit log...
        </div>
      ) : errorMsg && !tableMissing ? (
        <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 p-3 text-xs text-rose-700 dark:text-rose-300 font-semibold">
          {errorMsg}
        </div>
      ) : !tableMissing && filteredLogs.length === 0 ? (
        <div className="py-10 text-center text-xs font-semibold text-slate-400 dark:text-slate-500">
          Belum ada catatan perubahan untuk filter ini.
        </div>
      ) : !tableMissing ? (
        <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
          {filteredLogs.map((log) => {
            const cbChanged = Number(log.old_cashback ?? 0) !== Number(log.new_cashback ?? 0);
            const jualChanged = Number(log.old_harga_jual ?? 0) !== Number(log.new_harga_jual ?? 0);
            const beliChanged = Number(log.old_harga_beli ?? 0) !== Number(log.new_harga_beli ?? 0);
            const qtyChanged = Number(log.old_qty ?? 0) !== Number(log.new_qty ?? 0);
            const isConfirming = confirmRestoreId === log.id;
            const isRestoring = restoringId === log.id;

            return (
              <div
                key={log.id}
                className="rounded-2xl border border-slate-200/90 dark:border-slate-700/80 bg-white dark:bg-slate-800/80 p-3 space-y-2 shadow-2xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-black uppercase ${
                          log.action === 'DELETE'
                            ? 'bg-rose-100 dark:bg-rose-950/70 text-rose-700 dark:text-rose-300'
                            : log.action === 'RESTORE'
                            ? 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300'
                            : 'bg-indigo-100 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300'
                        }`}
                      >
                        {log.action === 'DELETE' ? (
                          <Trash2 className="w-2.5 h-2.5" />
                        ) : log.action === 'RESTORE' ? (
                          <RotateCcw className="w-2.5 h-2.5" />
                        ) : (
                          <Pencil className="w-2.5 h-2.5" />
                        )}
                        {log.action}
                      </span>
                      <span className="text-xs font-extrabold text-slate-900 dark:text-slate-100 truncate">
                        {log.item || 'Pesanan'}
                      </span>
                      {log.invoice_number && (
                        <span className="text-[10px] font-mono font-bold text-slate-500 dark:text-slate-400">
                          {log.invoice_number}
                        </span>
                      )}
                    </div>
                    <p className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {log.dapur || '-'} · {log.toko || '-'} · {formatTimestamp(log.changed_at)}
                    </p>
                  </div>

                  {log.action !== 'RESTORE' && (
                    <div className="shrink-0 flex items-center gap-1">
                      {isConfirming ? (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleRestore(log)}
                            disabled={isRestoring}
                            className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10.5px] font-black cursor-pointer disabled:opacity-50"
                          >
                            {isRestoring ? 'Memulihkan...' : 'Ya, Pulihkan'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmRestoreId(null)}
                            disabled={isRestoring}
                            className="px-2 py-1 rounded-lg bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-[10.5px] font-bold cursor-pointer"
                          >
                            Batal
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmRestoreId(log.id)}
                          className="px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/50 dark:hover:bg-amber-900/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800 text-[10.5px] font-bold flex items-center gap-1 cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Pulihkan</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Diff Details */}
                <div className="flex flex-wrap gap-1.5 text-[10.5px] font-semibold">
                  {cbChanged && (
                    <span className="px-2 py-0.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200/80 dark:border-amber-800/70 text-amber-900 dark:text-amber-200">
                      Cashback: {formatRupiah(Number(log.old_cashback ?? 0))} → {log.action === 'DELETE' ? 'Hapus' : formatRupiah(Number(log.new_cashback ?? 0))}
                    </span>
                  )}
                  {jualChanged && (
                    <span className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-700/80 text-slate-700 dark:text-slate-200">
                      Jual: {formatRupiah(Number(log.old_harga_jual ?? 0))} → {log.action === 'DELETE' ? 'Hapus' : formatRupiah(Number(log.new_harga_jual ?? 0))}
                    </span>
                  )}
                  {beliChanged && (
                    <span className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-700/80 text-slate-700 dark:text-slate-200">
                      Beli: {formatRupiah(Number(log.old_harga_beli ?? 0))} → {log.action === 'DELETE' ? 'Hapus' : formatRupiah(Number(log.new_harga_beli ?? 0))}
                    </span>
                  )}
                  {qtyChanged && (
                    <span className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-700/80 text-slate-700 dark:text-slate-200">
                      Qty: {log.old_qty ?? 0} → {log.action === 'DELETE' ? 'Hapus' : (log.new_qty ?? 0)}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
};
