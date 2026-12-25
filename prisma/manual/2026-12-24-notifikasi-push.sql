-- Notifikasi push untuk aplikasi HP (spec 2026-12-24-notifikasi-push-design.md §9).
-- Terapkan manual, per environment, SEBELUM Next.js yang membaca tabel ini tayang:
--   mysql -u <user> -p <database> < prisma/manual/2026-12-24-notifikasi-push.sql
--
-- Ditulis tangan karena basis data ini juga memuat tabel wp_* milik KiviCare, dan
-- `prisma db push` akan mencoba menyamakannya dengan skema yang tidak menjelaskannya.
--
-- Satu baris = satu perangkat (browser atau aplikasi terpasang) milik satu akun staf.
--   wpUserId, role : wp_users.ID dan peran di token yang mendaftarkannya
--   endpoint       : alamat rahasia di layanan push Google, Apple, Mozilla, atau Microsoft.
--                    Siapa pun yang mengetahuinya bisa menyasar perangkat itu.
--   endpointHash   : sha256 heksadesimal dari endpoint; endpoint-nya terlalu panjang untuk diindeks
--   p256dh, auth   : kunci perangkat untuk mengenkripsi isi notifikasi
--
-- Tidak ada foreign key ke wp_users, sama dengan tabel aplikasi yang lain.
-- Membatalkan: DROP TABLE `push_subscriptions`; tidak ada tabel lain yang menunjuk ke sini.

CREATE TABLE IF NOT EXISTS `push_subscriptions` (
  `id`           bigint unsigned NOT NULL AUTO_INCREMENT,
  `wpUserId`     bigint unsigned NOT NULL,
  `role`         varchar(20)     NOT NULL,
  `endpointHash` char(64)        NOT NULL,
  `endpoint`     text            NOT NULL,
  `p256dh`       varchar(120)    NOT NULL,
  `auth`         varchar(40)     NOT NULL,
  `userAgent`    varchar(255)        NULL,
  `createdAt`    datetime(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt`    datetime(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `push_subscriptions_endpointHash_key` (`endpointHash`),
  KEY `push_subscriptions_wpUserId_idx` (`wpUserId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
