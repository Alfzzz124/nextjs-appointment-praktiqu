# Saat database menolak koneksi: coba ulang, jawab 503, jangan 500

Hostinger menolak lebih dari **20 koneksi MySQL baru per detik** untuk akun ini.
Penolakannya tercatat di `~/.logs/mysql_connection_limit.log`: 13 Des 16.22 UTC (6 ditolak),
20 Des 05.31–05.32 UTC (3 + 2), 21 Des 20.03 UTC (28). Semuanya dari `lsphp` (WordPress).

## Yang berubah di API (branch fix/db-koneksi-sibuk)

| Lapisan | Perubahan |
|---|---|
| Prisma (`src/lib/db.ts`, `src/lib/db-retry.ts`) | Setiap query diulang sampai 3 kali (jeda ±120 ms lalu ±300 ms) **hanya** bila gagalnya membuktikan query belum terkirim (`isRetrySafeFailure`): tidak bisa menjangkau server, `max_user_connections`, too many connections, pool timeout. Koneksi yang putus di tengah query tidak diulang. Tidak pernah di dalam transaksi interaktif. |
| Satu pool, bukan dua | `src/lib/prisma.ts` kini meneruskan klien dari `src/lib/db.ts`. Sebelumnya ada dua `PrismaClient`, jadi dua pool koneksi di produksi. |
| Panggilan ke WordPress (`wpRequestJson`) | Diulang dengan aturan yang sama: WordPress tidak terjangkau sama sekali, atau WordPress mati di bootstrap pada koneksi databasenya sendiri ("Error establishing a database connection"). Aman juga untuk POST, karena kedua kondisi itu membuktikan kode plugin belum berjalan. |
| `withAuth` | Kegagalan "sibuk" yang tetap lolos dijawab **503 + `Retry-After: 5`** dengan Problem Details `service_unavailable`, bukan 500. |

Tidak berubah: 141 blok `catch` di route yang menjawab 500 sendiri. Dengan retry di lapisan
paling bawah, momen sibuk umumnya sudah selesai sebelum sampai ke sana.

## WordPress: `wp-content/db-error.php` (drop-in baru)

Berkas: `Wordpress-Plugin/dropins/db-error.php`. WordPress memakainya menggantikan halaman
"Error establishing a database connection" bawaan. Isinya: 503 + `Retry-After: 5` +
`Cache-Control: no-store`, halaman singkat berbahasa Indonesia, dan **tetap memuat kalimat
asli WordPress**. Kalimat itulah yang dipakai API untuk tahu permintaannya aman diulang
(kontrak: `tests/lib/wp-db-error-dropin.test.ts`).

**Deploy (butuh OK):**
1. Pastikan belum ada `wp-content/db-error.php` di server (per 22 Des: belum ada).
2. Unggah ke folder sementara, `php -l`, lalu `cp` ke `wp-content/db-error.php`.
3. Uji tanpa mematikan database: `php -r 'ob_start(); include "wp-content/db-error.php"; echo strlen(ob_get_clean());'`
   menghasilkan halaman (±1 KB). Halaman ini hanya tampil saat database benar-benar menolak.

**Rollback:** hapus `wp-content/db-error.php`; WordPress kembali ke halaman bawaannya.

## Jadwal cron (hPanel → Cron Jobs) — higiene, bukan penyebab utama

Sekarang tiap jam di menit :00 berjalan bersamaan `gcal-event-sync.sh`,
`schedule-conflict-scan.sh` dan `package-sessions-reconcile.sh` (yang terakhir juga :30),
ditambah `wp-cron.php` tiap menit dan `google-conflict-scan.sh` harian 00.00 UTC.
Ketiganya memanggil API Node (yang memakai pool sendiri), jadi sumbangannya ke penolakan
kecil; menggesernya tetap murah:

| Skrip | Sekarang | Usulan |
|---|---|---|
| `gcal-event-sync.sh` | `0 * * * *` | tetap `0 * * * *` (laporan maintenance menunggu menit :00) |
| `schedule-conflict-scan.sh` | `0 * * * *` | `7 * * * *` |
| `package-sessions-reconcile.sh` | `0,30 * * * *` | `15,45 * * * *` |
| `google-conflict-scan.sh` | `0 0 * * *` | `23 0 * * *` |
| `wp-cron.php` | `* * * * *` | tetap |

Penolakan 20 dan 21 Des terjadi tanpa satu pun kunjungan halaman di log WordPress, jadi
sumbernya permintaan non-halaman (REST, admin-ajax, xmlrpc, wp-login). Siapa pengirimnya
hanya terlihat di Access Log hPanel pada jam itu (21 Des 20.02–20.04 UTC).

## Memantau

Laporan maintenance Senin menghitung penolakan minggu itu dari
`~/.logs/mysql_connection_limit.log` (item S3).
