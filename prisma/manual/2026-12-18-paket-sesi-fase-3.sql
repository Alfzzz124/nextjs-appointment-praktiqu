-- Paket sesi fase 3 (spec docs/superpowers/specs/2026-12-18-paket-sesi-fase-3-design.md §1).
-- Refund pembelian (status, catatan, waktu, penutup) dan penanda pengingat masa berlaku.
--
-- Terapkan manual per lingkungan, SEBELUM backend fase 3 live. Prisma membaca semua kolom model,
-- jadi BE fase 3 tanpa kolom ini menggagalkan SETIAP query pembelian paket:
--   mysql -u <user> -p <database> < prisma/manual/2026-12-18-paket-sesi-fase-3.sql
--
-- Berkas ini dijalankan SEKALI. Satu ALTER untuk semua kolom: kalau dijalankan ulang, ia gagal utuh di
-- "Duplicate column" tanpa setengah jalan, dan `mysql` berhenti di situ, jadi UPDATE di bawah tidak
-- ikut jalan. UPDATE-nya sendiri aman diulang terpisah kapan saja, juga setelah BE fase 3 live.
-- MariaDB produksi boleh memakai ADD COLUMN IF NOT EXISTS dan ADD INDEX IF NOT EXISTS; MySQL 8 uji
-- tidak mengenalnya.

ALTER TABLE `package_purchases`
  ADD COLUMN `refundStatus` varchar(10) NOT NULL DEFAULT 'NONE',
  ADD COLUMN `refundNote` varchar(500) NULL,
  ADD COLUMN `refundedAt` datetime(3) NULL,
  ADD COLUMN `refundClosedBy` bigint unsigned NULL,
  ADD COLUMN `reminder14SentAt` datetime(3) NULL,
  ADD COLUMN `reminder3SentAt` datetime(3) NULL,
  ADD INDEX `package_purchases_refundStatus_idx` (`refundStatus`);

-- Backfill: refund yang ditandai fase 2 (uang masuk setelah pembelian batal) menjadi NEEDED.
-- Syaratnya > 0, bukan IS NOT NULL: batal staf tanpa refund di fase 3 menulis refundAmount = 0 dengan
-- status NONE, dan itu tidak boleh menjadi NEEDED. DONE tidak tersentuh.
UPDATE package_purchases SET refundStatus = 'NEEDED' WHERE refundAmount > 0 AND refundStatus = 'NONE';
