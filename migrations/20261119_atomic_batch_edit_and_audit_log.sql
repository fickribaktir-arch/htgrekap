-- =============================================================================
-- MIGRASI: ATOMIC BATCH EDIT RPC + AUDIT LOG & RECOVERY CASHBACK/HARGA PESANAN
-- =============================================================================
-- Jalankan skrip ini di: Supabase Dashboard -> SQL Editor -> Run
--
-- FITUR:
-- 1. Tabel public.pesanan_audit_log + Trigger otomatis untuk mencatat setiap
--    perubahan cashback, harga_jual, harga_beli, qty, retur, status_pembayaran,
--    maupun penghapusan baris pesanan.
-- 2. Fungsi RPC public.batch_edit_pesanan_atomic(...) untuk mengeksekusi
--    DELETE + UPDATE + INSERT seluruh item dalam 1 transaksi SQL atomik
--    (all-or-nothing) tanpa risiko tersimpan setengah.
-- 3. Fungsi RPC public.restore_pesanan_from_audit(p_audit_id) untuk memulihkan
--    (recovery) nilai lama atau mengembalikan item yang terhapus dalam 1 klik.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. TABEL AUDIT LOG PESANAN (Cashback, Harga, Qty, Retur, & Hapus)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pesanan_audit_log (
  id BIGSERIAL PRIMARY KEY,
  pesanan_id TEXT NOT NULL,
  nota_id TEXT,
  invoice_number TEXT,
  item TEXT NOT NULL DEFAULT '',
  dapur TEXT NOT NULL DEFAULT '',
  toko TEXT NOT NULL DEFAULT '',
  tanggal DATE,
  action TEXT NOT NULL CHECK (action IN ('UPDATE', 'DELETE', 'RESTORE')),
  old_cashback NUMERIC(15, 2),
  new_cashback NUMERIC(15, 2),
  old_harga_jual NUMERIC(15, 2),
  new_harga_jual NUMERIC(15, 2),
  old_harga_beli NUMERIC(15, 2),
  new_harga_beli NUMERIC(15, 2),
  old_qty NUMERIC(12, 2),
  new_qty NUMERIC(12, 2),
  old_retur NUMERIC(12, 2),
  new_retur NUMERIC(12, 2),
  old_status_pembayaran TEXT,
  new_status_pembayaran TEXT,
  old_row JSONB,
  new_row JSONB,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pesanan_audit_changed_at ON public.pesanan_audit_log (changed_at DESC);
CREATE INDEX IF NOT EXISTS idx_pesanan_audit_pesanan_id ON public.pesanan_audit_log (pesanan_id);
CREATE INDEX IF NOT EXISTS idx_pesanan_audit_nota_id ON public.pesanan_audit_log (nota_id);

ALTER TABLE public.pesanan_audit_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read pesanan_audit_log" ON public.pesanan_audit_log;
CREATE POLICY "Public read pesanan_audit_log"
  ON public.pesanan_audit_log
  FOR SELECT
  USING (true);

DROP POLICY IF EXISTS "Service insert pesanan_audit_log" ON public.pesanan_audit_log;
CREATE POLICY "Service insert pesanan_audit_log"
  ON public.pesanan_audit_log
  FOR INSERT
  WITH CHECK (true);

GRANT SELECT, INSERT ON TABLE public.pesanan_audit_log TO anon, authenticated, service_role;
GRANT USAGE, SELECT ON SEQUENCE public.pesanan_audit_log_id_seq TO anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. TRIGGER OTOMATIS PENCATATAN PERUBAHAN CASHBACK / HARGA / QTY / DELETE
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_log_pesanan_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    INSERT INTO public.pesanan_audit_log (
      pesanan_id, nota_id, invoice_number, item, dapur, toko, tanggal,
      action,
      old_cashback, new_cashback,
      old_harga_jual, new_harga_jual,
      old_harga_beli, new_harga_beli,
      old_qty, new_qty,
      old_retur, new_retur,
      old_status_pembayaran, new_status_pembayaran,
      old_row, new_row
    ) VALUES (
      OLD.id::text, OLD.nota_id, OLD.invoice_number, COALESCE(OLD.item, ''), COALESCE(OLD.dapur, ''), COALESCE(OLD.toko, ''), OLD.tanggal,
      'DELETE',
      OLD.cashback, NULL,
      OLD.harga_jual, NULL,
      OLD.harga_beli, NULL,
      OLD.qty, NULL,
      OLD.retur, NULL,
      OLD.status_pembayaran, NULL,
      to_jsonb(OLD), NULL
    );
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- Hanya catat jika field finansial / kuantitas / status bayar benar-benar berubah (hemat storage)
    IF COALESCE(OLD.cashback, 0) IS DISTINCT FROM COALESCE(NEW.cashback, 0)
       OR COALESCE(OLD.harga_jual, 0) IS DISTINCT FROM COALESCE(NEW.harga_jual, 0)
       OR COALESCE(OLD.harga_beli, 0) IS DISTINCT FROM COALESCE(NEW.harga_beli, 0)
       OR COALESCE(OLD.qty, 0) IS DISTINCT FROM COALESCE(NEW.qty, 0)
       OR COALESCE(OLD.retur, 0) IS DISTINCT FROM COALESCE(NEW.retur, 0)
       OR COALESCE(OLD.status_pembayaran, '') IS DISTINCT FROM COALESCE(NEW.status_pembayaran, '')
    THEN
      INSERT INTO public.pesanan_audit_log (
        pesanan_id, nota_id, invoice_number, item, dapur, toko, tanggal,
        action,
        old_cashback, new_cashback,
        old_harga_jual, new_harga_jual,
        old_harga_beli, new_harga_beli,
        old_qty, new_qty,
        old_retur, new_retur,
        old_status_pembayaran, new_status_pembayaran,
        old_row, new_row
      ) VALUES (
        NEW.id::text, COALESCE(NEW.nota_id, OLD.nota_id), COALESCE(NEW.invoice_number, OLD.invoice_number),
        COALESCE(NEW.item, OLD.item, ''), COALESCE(NEW.dapur, OLD.dapur, ''), COALESCE(NEW.toko, OLD.toko, ''), COALESCE(NEW.tanggal, OLD.tanggal),
        'UPDATE',
        OLD.cashback, NEW.cashback,
        OLD.harga_jual, NEW.harga_jual,
        OLD.harga_beli, NEW.harga_beli,
        OLD.qty, NEW.qty,
        OLD.retur, NEW.retur,
        OLD.status_pembayaran, NEW.status_pembayaran,
        to_jsonb(OLD), to_jsonb(NEW)
      );
    END IF;
    RETURN NEW;
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_pesanan_audit_log ON public.pesanan;
CREATE TRIGGER trg_pesanan_audit_log
  AFTER UPDATE OR DELETE ON public.pesanan
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_log_pesanan_audit();

-- -----------------------------------------------------------------------------
-- 3. FUNGSI RPC ATOMIK: batch_edit_pesanan_atomic
--    Menjalankan DELETE + UPDATE + INSERT seluruh item nota dalam 1 transaksi SQL.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.batch_edit_pesanan_atomic(
  p_delete_ids TEXT[] DEFAULT ARRAY[]::TEXT[],
  p_updates JSONB DEFAULT '[]'::JSONB,
  p_creates JSONB DEFAULT '[]'::JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_deleted_count INT := 0;
  v_updated_rows JSONB := '[]'::JSONB;
  v_created_rows JSONB := '[]'::JSONB;
  v_item JSONB;
  v_row public.pesanan%ROWTYPE;
  v_new_id TEXT;
BEGIN
  -- 1. Hapus item yang dibuang dari nota
  IF p_delete_ids IS NOT NULL AND array_length(p_delete_ids, 1) > 0 THEN
    DELETE FROM public.pesanan
    WHERE id::text = ANY(p_delete_ids);
    GET DIAGNOSTICS v_deleted_count = ROW_COUNT;
  END IF;

  -- 2. Update seluruh item eksisting secara atomik
  IF p_updates IS NOT NULL AND jsonb_typeof(p_updates) = 'array' THEN
    FOR v_item IN SELECT value FROM jsonb_array_elements(p_updates)
    LOOP
      IF COALESCE(v_item->>'id', '') = '' THEN
        CONTINUE;
      END IF;

      UPDATE public.pesanan
      SET
        dapur = CASE WHEN v_item ? 'dapur' THEN COALESCE(v_item->>'dapur', dapur) ELSE dapur END,
        item = CASE WHEN v_item ? 'item' THEN COALESCE(v_item->>'item', item) ELSE item END,
        tanggal = CASE WHEN v_item ? 'tanggal' AND NULLIF(v_item->>'tanggal', '') IS NOT NULL THEN (v_item->>'tanggal')::DATE ELSE tanggal END,
        qty = CASE WHEN v_item ? 'qty' AND NULLIF(v_item->>'qty', '') IS NOT NULL THEN (v_item->>'qty')::NUMERIC ELSE qty END,
        qty_beli = CASE WHEN v_item ? 'qty_beli' AND NULLIF(v_item->>'qty_beli', '') IS NOT NULL THEN (v_item->>'qty_beli')::NUMERIC ELSE qty_beli END,
        satuan = CASE WHEN v_item ? 'satuan' THEN COALESCE(v_item->>'satuan', satuan) ELSE satuan END,
        toko = CASE WHEN v_item ? 'toko' THEN COALESCE(v_item->>'toko', toko) ELSE toko END,
        pemasok = CASE WHEN v_item ? 'pemasok' THEN COALESCE(v_item->>'pemasok', pemasok) ELSE pemasok END,
        toko_id = CASE
          WHEN v_item ? 'toko_id' THEN
            CASE WHEN COALESCE(v_item->>'toko_id', '') ~ '^[0-9]+$' THEN (v_item->>'toko_id')::BIGINT ELSE NULL END
          ELSE toko_id
        END,
        pemasok_id = CASE
          WHEN v_item ? 'pemasok_id' THEN
            CASE WHEN COALESCE(v_item->>'pemasok_id', '') ~ '^[0-9]+$' THEN (v_item->>'pemasok_id')::BIGINT ELSE NULL END
          ELSE pemasok_id
        END,
        dapur_id = CASE
          WHEN v_item ? 'dapur_id' THEN
            CASE WHEN COALESCE(v_item->>'dapur_id', '') ~ '^[0-9]+$' THEN (v_item->>'dapur_id')::BIGINT ELSE NULL END
          ELSE dapur_id
        END,
        status_pengiriman = CASE WHEN v_item ? 'status_pengiriman' THEN COALESCE(v_item->>'status_pengiriman', status_pengiriman) ELSE status_pengiriman END,
        status_pembayaran = CASE WHEN v_item ? 'status_pembayaran' THEN COALESCE(v_item->>'status_pembayaran', status_pembayaran) ELSE status_pembayaran END,
        status = CASE WHEN v_item ? 'status' THEN COALESCE(v_item->>'status', status) ELSE status END,
        harga_jual = CASE WHEN v_item ? 'harga_jual' AND NULLIF(v_item->>'harga_jual', '') IS NOT NULL THEN (v_item->>'harga_jual')::NUMERIC ELSE harga_jual END,
        harga_beli = CASE WHEN v_item ? 'harga_beli' AND NULLIF(v_item->>'harga_beli', '') IS NOT NULL THEN (v_item->>'harga_beli')::NUMERIC ELSE harga_beli END,
        cashback = CASE WHEN v_item ? 'cashback' AND NULLIF(v_item->>'cashback', '') IS NOT NULL THEN GREATEST(0, (v_item->>'cashback')::NUMERIC) ELSE cashback END,
        retur = CASE WHEN v_item ? 'retur' AND NULLIF(v_item->>'retur', '') IS NOT NULL THEN GREATEST(0, (v_item->>'retur')::NUMERIC) ELSE retur END,
        nota_id = CASE WHEN v_item ? 'nota_id' THEN COALESCE(v_item->>'nota_id', nota_id) ELSE nota_id END,
        invoice_number = CASE WHEN v_item ? 'invoice_number' THEN COALESCE(v_item->>'invoice_number', invoice_number) ELSE invoice_number END,
        catatan = CASE WHEN v_item ? 'catatan' THEN COALESCE(v_item->>'catatan', catatan) ELSE catatan END,
        updated_at = NOW()
      WHERE id::text = (v_item->>'id')
      RETURNING * INTO v_row;

      IF FOUND THEN
        v_updated_rows := v_updated_rows || jsonb_build_array(to_jsonb(v_row));
      END IF;
    END LOOP;
  END IF;

  -- 3. Insert item baru yang ditambahkan saat edit nota
  IF p_creates IS NOT NULL AND jsonb_typeof(p_creates) = 'array' THEN
    FOR v_item IN SELECT value FROM jsonb_array_elements(p_creates)
    LOOP
      v_new_id := COALESCE(NULLIF(v_item->>'id', ''), gen_random_uuid()::text);

      INSERT INTO public.pesanan (
        id, dapur, item, tanggal, qty, qty_beli, satuan,
        toko, pemasok, toko_id, pemasok_id, dapur_id,
        status_pengiriman, status_pembayaran, status,
        harga_jual, harga_beli, cashback, retur,
        nota_id, invoice_number, catatan,
        created_at, updated_at
      ) VALUES (
        v_new_id,
        COALESCE(v_item->>'dapur', ''),
        COALESCE(v_item->>'item', ''),
        COALESCE(NULLIF(v_item->>'tanggal', '')::DATE, CURRENT_DATE),
        COALESCE(NULLIF(v_item->>'qty', '')::NUMERIC, 1),
        COALESCE(NULLIF(v_item->>'qty_beli', '')::NUMERIC, COALESCE(NULLIF(v_item->>'qty', '')::NUMERIC, 1)),
        COALESCE(NULLIF(v_item->>'satuan', ''), 'Kg'),
        COALESCE(v_item->>'toko', ''),
        COALESCE(v_item->>'pemasok', 'Pemasok 1'),
        CASE WHEN COALESCE(v_item->>'toko_id', '') ~ '^[0-9]+$' THEN (v_item->>'toko_id')::BIGINT ELSE NULL END,
        CASE WHEN COALESCE(v_item->>'pemasok_id', '') ~ '^[0-9]+$' THEN (v_item->>'pemasok_id')::BIGINT ELSE NULL END,
        CASE WHEN COALESCE(v_item->>'dapur_id', '') ~ '^[0-9]+$' THEN (v_item->>'dapur_id')::BIGINT ELSE NULL END,
        COALESCE(NULLIF(v_item->>'status_pengiriman', ''), 'PENDING'),
        COALESCE(NULLIF(v_item->>'status_pembayaran', ''), 'UNPAID'),
        COALESCE(NULLIF(v_item->>'status', ''), 'pending'),
        COALESCE(NULLIF(v_item->>'harga_jual', '')::NUMERIC, 0),
        COALESCE(NULLIF(v_item->>'harga_beli', '')::NUMERIC, 0),
        GREATEST(0, COALESCE(NULLIF(v_item->>'cashback', '')::NUMERIC, 0)),
        GREATEST(0, COALESCE(NULLIF(v_item->>'retur', '')::NUMERIC, 0)),
        NULLIF(v_item->>'nota_id', ''),
        NULLIF(v_item->>'invoice_number', ''),
        COALESCE(v_item->>'catatan', ''),
        NOW(),
        NOW()
      )
      RETURNING * INTO v_row;

      v_created_rows := v_created_rows || jsonb_build_array(to_jsonb(v_row));
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'updated', v_updated_rows,
    'created', v_created_rows,
    'deletedCount', v_deleted_count,
    'atomic', true
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. FUNGSI RPC RECOVERY: restore_pesanan_from_audit
--    Memulihkan nilai cashback/harga/qty sebelumnya atau baris terhapus dari audit log.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.restore_pesanan_from_audit(
  p_audit_id BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_log public.pesanan_audit_log%ROWTYPE;
  v_row public.pesanan%ROWTYPE;
  v_old JSONB;
BEGIN
  SELECT * INTO v_log FROM public.pesanan_audit_log WHERE id = p_audit_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Audit log ID % tidak ditemukan', p_audit_id;
  END IF;

  v_old := v_log.old_row;
  IF v_old IS NULL THEN
    RAISE EXCEPTION 'Snapshot data lama tidak tersedia pada audit log ID %', p_audit_id;
  END IF;

  IF EXISTS (SELECT 1 FROM public.pesanan WHERE id::text = v_log.pesanan_id) THEN
    -- Pulihkan kolom angka & status dari snapshot lama
    UPDATE public.pesanan
    SET
      cashback = COALESCE(v_log.old_cashback, cashback),
      harga_jual = COALESCE(v_log.old_harga_jual, harga_jual),
      harga_beli = COALESCE(v_log.old_harga_beli, harga_beli),
      qty = COALESCE(v_log.old_qty, qty),
      retur = COALESCE(v_log.old_retur, retur),
      status_pembayaran = COALESCE(v_log.old_status_pembayaran, status_pembayaran),
      updated_at = NOW()
    WHERE id::text = v_log.pesanan_id
    RETURNING * INTO v_row;
  ELSE
    -- Baris sudah terhapus -> insert ulang dari snapshot old_row
    INSERT INTO public.pesanan (
      id, dapur, item, tanggal, qty, qty_beli, satuan,
      toko, pemasok, toko_id, pemasok_id, dapur_id,
      status_pengiriman, status_pembayaran, status,
      harga_jual, harga_beli, cashback, retur,
      nota_id, invoice_number, catatan,
      created_at, updated_at
    ) VALUES (
      v_log.pesanan_id,
      COALESCE(v_old->>'dapur', v_log.dapur, ''),
      COALESCE(v_old->>'item', v_log.item, ''),
      COALESCE(NULLIF(v_old->>'tanggal', '')::DATE, v_log.tanggal, CURRENT_DATE),
      COALESCE(NULLIF(v_old->>'qty', '')::NUMERIC, v_log.old_qty, 1),
      COALESCE(NULLIF(v_old->>'qty_beli', '')::NUMERIC, COALESCE(NULLIF(v_old->>'qty', '')::NUMERIC, 1)),
      COALESCE(NULLIF(v_old->>'satuan', ''), 'Kg'),
      COALESCE(v_old->>'toko', v_log.toko, ''),
      COALESCE(v_old->>'pemasok', 'Pemasok 1'),
      CASE WHEN COALESCE(v_old->>'toko_id', '') ~ '^[0-9]+$' THEN (v_old->>'toko_id')::BIGINT ELSE NULL END,
      CASE WHEN COALESCE(v_old->>'pemasok_id', '') ~ '^[0-9]+$' THEN (v_old->>'pemasok_id')::BIGINT ELSE NULL END,
      CASE WHEN COALESCE(v_old->>'dapur_id', '') ~ '^[0-9]+$' THEN (v_old->>'dapur_id')::BIGINT ELSE NULL END,
      COALESCE(NULLIF(v_old->>'status_pengiriman', ''), 'PENDING'),
      COALESCE(NULLIF(v_old->>'status_pembayaran', ''), 'UNPAID'),
      COALESCE(NULLIF(v_old->>'status', ''), 'pending'),
      COALESCE(NULLIF(v_old->>'harga_jual', '')::NUMERIC, v_log.old_harga_jual, 0),
      COALESCE(NULLIF(v_old->>'harga_beli', '')::NUMERIC, v_log.old_harga_beli, 0),
      GREATEST(0, COALESCE(NULLIF(v_old->>'cashback', '')::NUMERIC, v_log.old_cashback, 0)),
      GREATEST(0, COALESCE(NULLIF(v_old->>'retur', '')::NUMERIC, v_log.old_retur, 0)),
      NULLIF(v_old->>'nota_id', ''),
      NULLIF(v_old->>'invoice_number', ''),
      COALESCE(v_old->>'catatan', ''),
      NOW(),
      NOW()
    )
    RETURNING * INTO v_row;
  END IF;

  INSERT INTO public.pesanan_audit_log (
    pesanan_id, nota_id, invoice_number, item, dapur, toko, tanggal,
    action,
    old_cashback, new_cashback,
    old_harga_jual, new_harga_jual,
    old_harga_beli, new_harga_beli,
    old_qty, new_qty,
    old_retur, new_retur,
    old_status_pembayaran, new_status_pembayaran,
    old_row, new_row
  ) VALUES (
    v_row.id::text, v_row.nota_id, v_row.invoice_number, COALESCE(v_row.item, ''), COALESCE(v_row.dapur, ''), COALESCE(v_row.toko, ''), v_row.tanggal,
    'RESTORE',
    v_log.new_cashback, v_row.cashback,
    v_log.new_harga_jual, v_row.harga_jual,
    v_log.new_harga_beli, v_row.harga_beli,
    v_log.new_qty, v_row.qty,
    v_log.new_retur, v_row.retur,
    v_log.new_status_pembayaran, v_row.status_pembayaran,
    v_log.new_row, to_jsonb(v_row)
  );

  RETURN to_jsonb(v_row);
END;
$$;

GRANT EXECUTE ON FUNCTION public.batch_edit_pesanan_atomic(TEXT[], JSONB, JSONB) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.restore_pesanan_from_audit(BIGINT) TO anon, authenticated, service_role;
