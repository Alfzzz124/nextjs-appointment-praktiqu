-- Paket sesi fase 2 (spec docs/superpowers/specs/2026-12-08-paket-sesi-design.md §3).
-- Idempotency-Key pembelian paket: replay mengembalikan pembelian yang sama, bukan pembelian kedua.
--
-- Terapkan manual per lingkungan, SEBELUM backend fase 2 live:
--   mysql -u <user> -p <database> < prisma/manual/2026-12-09-paket-sesi-fase-2.sql
--
-- Tidak idempoten di MySQL 8: klien mysql berhenti di galat "Duplicate column" pertama, sehingga ALTER
-- berikutnya tidak jalan. Periksa tiap kolom dan jalankan hanya ALTER yang kolomnya belum ada.

ALTER TABLE `booking_idempotency_keys`
  ADD COLUMN `packagePurchaseId` varchar(191) NULL;

-- Email konfirmasi paket terkirim: dicatat supaya proses yang terhenti sesudah aktivasi tetap
-- mengirimnya pada polling/webhook/rekonsiliasi berikutnya. NULL = belum terkirim.
-- (MariaDB produksi boleh memakai: ADD COLUMN IF NOT EXISTS.)
ALTER TABLE `package_purchases`
  ADD COLUMN `confirmationSentAt` datetime(3) NULL;
