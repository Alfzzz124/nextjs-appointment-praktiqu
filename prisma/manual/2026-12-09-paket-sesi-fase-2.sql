-- Paket sesi fase 2 (spec docs/superpowers/specs/2026-12-08-paket-sesi-design.md §3).
-- Idempotency-Key pembelian paket: replay mengembalikan pembelian yang sama, bukan pembelian kedua.
--
-- Terapkan manual per lingkungan, SEBELUM backend fase 2 live:
--   mysql -u <user> -p <database> < prisma/manual/2026-12-09-paket-sesi-fase-2.sql
--
-- Tidak idempoten di MySQL 8: menjalankannya kedua kali gagal dengan "Duplicate column", dan itu aman.

ALTER TABLE `booking_idempotency_keys`
  ADD COLUMN `packagePurchaseId` varchar(191) NULL;
