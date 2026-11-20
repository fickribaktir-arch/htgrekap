import React, { useState, useRef, useEffect } from 'react';
import { Check, Cloud, CloudOff, RefreshCw, UploadCloud } from 'lucide-react';
import { SyncQueueSnapshot } from '../lib/syncQueue';

interface SaveStatusCircleProps {
  syncStatus?: SyncQueueSnapshot;
  isOnline?: boolean;
  onTriggerSync?: () => void;
}

const DEFAULT_SNAPSHOT: SyncQueueSnapshot = {
  status: 'idle',
  pendingCount: 0,
  totalInCycle: 0,
  completedInCycle: 0,
  progress: 0,
  isProcessing: false,
  isOnline: true,
  activeLabel: null,
  lastError: null,
  lastSavedAt: null,
};

export const SaveStatusCircle: React.FC<SaveStatusCircleProps> = ({
  syncStatus = DEFAULT_SNAPSHOT,
  isOnline = true,
  onTriggerSync,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (e: MouseEvent | TouchEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
    };
  }, [isOpen]);

  const effectiveOnline = isOnline && syncStatus.isOnline;
  const { status, pendingCount, progress, activeLabel, lastError, lastSavedAt } = syncStatus;

  const isSaving = status === 'saving';
  const isSaved = status === 'saved';
  const isOfflineQueued = status === 'offline_queued' || (!effectiveOnline && pendingCount > 0);
  const isError = status === 'error' && effectiveOnline && pendingCount > 0;
  const isOfflineIdle = !effectiveOnline && pendingCount === 0;

  // SVG Ring geometry
  const size = 36;
  const strokeWidth = 2.75;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const displayPct = isSaving ? Math.max(15, progress) : isSaved ? 100 : isOfflineQueued || isError ? 100 : 0;
  const dashOffset = circumference - (displayPct / 100) * circumference;

  const ringStrokeClass = isSaving
    ? 'stroke-indigo-600 dark:stroke-indigo-400'
    : isSaved
    ? 'stroke-emerald-500 dark:stroke-emerald-400'
    : isError
    ? 'stroke-rose-500 dark:stroke-rose-400'
    : isOfflineQueued
    ? 'stroke-amber-500 dark:stroke-amber-400'
    : 'stroke-transparent';

  const buttonSurfaceClass = isSaving
    ? 'bg-indigo-50/90 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-300 border-indigo-200/80 dark:border-indigo-800/70'
    : isSaved
    ? 'bg-emerald-50/90 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 border-emerald-200/80 dark:border-emerald-800/70'
    : isError
    ? 'bg-rose-50/90 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 border-rose-200/80 dark:border-rose-800/70'
    : isOfflineQueued || isOfflineIdle
    ? 'bg-amber-50/90 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 border-amber-200/80 dark:border-amber-800/70'
    : 'bg-slate-100/90 dark:bg-slate-800/90 text-emerald-600 dark:text-emerald-400 border-slate-200/80 dark:border-slate-700 hover:bg-emerald-50/70 dark:hover:bg-slate-700/80';

  const tooltipText = isSaving
    ? `Menyimpan ke server (${progress}%)${activeLabel ? ` — ${activeLabel}` : ''}`
    : isSaved
    ? 'Semua perubahan berhasil tersimpan di server'
    : isError
    ? `${pendingCount} antrean menunggu sync ulang (klik untuk detail)`
    : isOfflineQueued
    ? `Offline: ${pendingCount} perubahan aman di lokal, otomatis sync saat online`
    : isOfflineIdle
    ? 'Mode Offline (data lokal aktif)'
    : 'Tersinkron ke server';

  const formatTimeShort = (ts: number | null) => {
    if (!ts) return null;
    try {
      return new Date(ts).toLocaleTimeString('id-ID', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    } catch {
      return null;
    }
  };

  return (
    <div ref={containerRef} className="relative shrink-0" data-testid="save-status-circle">
      <button
        type="button"
        onClick={() => setIsOpen((v) => !v)}
        title={tooltipText}
        aria-label={tooltipText}
        className={`relative w-9 h-9 rounded-full border flex items-center justify-center transition-all duration-200 active:scale-95 cursor-pointer ${buttonSurfaceClass}`}
      >
        {/* Circular Progress Ring SVG */}
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className={`absolute inset-0 -rotate-90 pointer-events-none ${isSaving ? 'animate-pulse' : ''}`}
          aria-hidden="true"
        >
          {/* Track ring when saving */}
          {isSaving && (
            <circle
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              strokeWidth={strokeWidth}
              className="stroke-indigo-200/80 dark:stroke-indigo-900/70"
            />
          )}
          {/* Active progress arc */}
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            className={`${ringStrokeClass} transition-all duration-200 ease-out`}
          />
        </svg>

        {/* Center Icon */}
        <span className="relative z-10 flex items-center justify-center">
          {isSaving ? (
            <UploadCloud className="w-4 h-4 animate-[bounce_1.4s_infinite]" />
          ) : isSaved ? (
            <Check className="w-4 h-4 stroke-[2.75]" />
          ) : isError ? (
            <RefreshCw className="w-3.5 h-3.5" />
          ) : isOfflineQueued || isOfflineIdle ? (
            <CloudOff className="w-4 h-4" />
          ) : (
            <Cloud className="w-4 h-4" />
          )}
        </span>

        {/* Pending Queue Count Badge */}
        {pendingCount > 0 && (
          <span
            data-testid="save-status-pending-badge"
            className={`absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full text-[9px] font-black text-white flex items-center justify-center shadow-xs ${
              isSaving
                ? 'bg-indigo-600'
                : isError
                ? 'bg-rose-600'
                : 'bg-amber-600'
            }`}
          >
            {pendingCount > 9 ? '9+' : pendingCount}
          </span>
        )}
      </button>

      {/* Lightweight Status Popover */}
      {isOpen && (
        <div className="absolute right-0 top-full mt-2 w-64 sm:w-72 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-xl p-3 z-50 text-left space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs font-extrabold text-slate-900 dark:text-slate-100 leading-snug">
                {isSaving
                  ? `Menyimpan ke Server (${progress}%)`
                  : isSaved
                  ? 'Tersimpan di Server'
                  : isError
                  ? `Menunggu Sync (${pendingCount} antrean)`
                  : isOfflineQueued
                  ? `Offline — ${pendingCount} Antrean Lokal`
                  : isOfflineIdle
                  ? 'Mode Offline'
                  : 'Semua Data Tersinkron'}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                {isSaving
                  ? activeLabel || 'Server sedang memproses penyimpanan. Anda bebas lanjut bekerja atau menutup modal.'
                  : isOfflineQueued
                  ? 'Perubahan aman di penyimpanan lokal HP dan akan otomatis tersimpan begitu internet aktif.'
                  : isError
                  ? lastError || 'Koneksi server sempat terputus. Sistem akan mencoba ulang otomatis.'
                  : isOfflineIdle
                  ? 'Menampilkan data lokal terakhir. Perubahan baru akan disimpan lokal.'
                  : lastSavedAt
                  ? `Terakhir tersimpan pukul ${formatTimeShort(lastSavedAt)}.`
                  : 'Database terhubung & sinkronisasi otomatis aktif.'}
              </p>
            </div>
          </div>

          {isSaving && (
            <svg
              className="w-full h-1.5 rounded-full overflow-hidden block"
              viewBox="0 0 100 6"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <rect
                x="0"
                y="0"
                width="100"
                height="6"
                rx="3"
                className="fill-slate-100 dark:fill-slate-800"
              />
              <rect
                x="0"
                y="0"
                width={Math.max(12, Math.min(100, progress))}
                height="6"
                rx="3"
                className="fill-indigo-600 dark:fill-indigo-400 transition-all duration-200"
              />
            </svg>
          )}

          {(pendingCount > 0 || !isSaving) && onTriggerSync && (
            <button
              type="button"
              onClick={() => {
                onTriggerSync();
                setIsOpen(false);
              }}
              disabled={!effectiveOnline || isSaving}
              className="w-full py-1.5 px-3 rounded-xl text-[11px] font-bold flex items-center justify-center gap-1.5 bg-slate-100 hover:bg-indigo-50 dark:bg-slate-800 dark:hover:bg-indigo-950/60 text-slate-700 hover:text-indigo-700 dark:text-slate-200 dark:hover:text-indigo-300 border border-slate-200 dark:border-slate-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSaving ? 'animate-spin' : ''}`} />
              <span>
                {isSaving
                  ? 'Sedang Memproses...'
                  : pendingCount > 0
                  ? 'Sync Antrean Sekarang'
                  : 'Refresh & Sinkronkan'}
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};
