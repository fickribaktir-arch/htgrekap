import { createClient, SupabaseClient, RealtimeChannel } from '@supabase/supabase-js';

let clientInstance: SupabaseClient | null = null;
let initPromise: Promise<SupabaseClient | null> | null = null;

/**
 * Inisialisasi Supabase client browser untuk Realtime Subscriptions
 */
export async function getClientSupabase(): Promise<SupabaseClient | null> {
  if (clientInstance) return clientInstance;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      // Primary: Gunakan environment variable browser Vite (VITE_SUPABASE_URL & VITE_SUPABASE_ANON_KEY)
      let url = '';
      let anonKey = '';
      try {
        if (typeof import.meta !== 'undefined' && import.meta && import.meta.env) {
          url = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() || '';
          anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() || '';
        }
      } catch {
        // Abaikan jika bukan runtime browser/vite
      }

      // Fallback: Jika belum ada di bundle client, ambil dari endpoint konfigurasi backend
      if (!url || !anonKey) {
        const res = await fetch('/api/status?type=config');
        if (res.ok) {
          const data = await res.json();
          url = url || data.url || '';
          anonKey = anonKey || data.anonKey || '';
        }
      }

      if (url && anonKey) {
        url = url.trim().replace(/\/+$/, '').replace(/\/rest\/v1$/i, '').replace(/\/+$/, '');
        clientInstance = createClient(url, anonKey, {
          auth: { persistSession: false },
          realtime: {
            params: {
              eventsPerSecond: 10,
            },
          },
        });
        return clientInstance;
      }
      return null;
    } catch {
      return null;
    }
  })();

  return initPromise;
}

/**
 * Langganan perubahan tabel aktif.
 * Nonaktif secara default (0 Realtime WebSocket & 0 message quota) agar aman di Supabase Free Plan.
 * Sinkronisasi tetap berjalan otomatis saat buka app, kembali ke tab, reconnect, dan setelah simpan.
 * Aktifkan hanya jika env VITE_ENABLE_SUPABASE_REALTIME=true diset secara eksplisit.
 */
export async function subscribeToTableChanges(
  tableName: 'pesanan' | 'transaksi' | 'notes' | 'pengeluaran_operasional',
  onChange: (payload: any) => void
): Promise<() => void> {
  try {
    let realtimeEnabled = false;
    try {
      if (typeof import.meta !== 'undefined' && import.meta && import.meta.env) {
        realtimeEnabled = String(import.meta.env.VITE_ENABLE_SUPABASE_REALTIME || '').toLowerCase() === 'true';
      }
    } catch {
      realtimeEnabled = false;
    }

    if (!realtimeEnabled) {
      return () => {};
    }

    const supabase = await getClientSupabase();
    if (!supabase) return () => {};

    const channelName = `realtime_${tableName}_${Date.now()}`;
    const channel: RealtimeChannel = supabase
      .channel(channelName)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: tableName },
        (payload) => {
          onChange(payload);
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  } catch {
    return () => {};
  }
}
