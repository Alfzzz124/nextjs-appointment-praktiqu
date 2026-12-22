# Plugin 1.12.1 (runner Action Scheduler) dan snippet 15 tanpa log debug

Dua perubahan produksi dari temuan laporan maintenance 21 Des 2026. Keduanya kecil,
terpisah, dan masing-masing butuh OK pemilik sebelum dijalankan.

## 1. Plugin praktiqu-endpoint 1.12.1 — matikan runner async Action Scheduler

**Kenapa.** Item J2 gagal: pada 15 Des 15.12.34 WIB runner "Async Request" Action
Scheduler mengambil `praktiqu_booking_unpaid_cancel` (aksi 701224) lalu mati tanpa satu
baris log pun; 300 detik kemudian aksinya ditandai gagal. Tidak berdampak (booking 3439
sudah lunas), tetapi jalur ini rapuh: proses web di shared hosting bisa diputus kapan saja.
Dalam 7 hari yang sama WP-Cron menjalankan 6.697 aksi, runner async hanya 58. Klaim yang
menggantung (catatan J3, 59 baris) juga berasal dari kematian yang sama, semuanya pada
`mailpoet/cron/daemon-run`.

**Apa.** Kelas baru `Queue_Runner` memasang filter resmi Action Scheduler
`action_scheduler_allow_async_request_runner` → false. Semua aksi lalu dijalankan WP-Cron,
yang dipicu cron CLI hPanel (`php wp-cron.php`) tiap menit.

**Prasyarat.** Cron CLI `wp-cron.php` di hPanel harus tetap ada. Bukti hidup: log Action
Scheduler menunjukkan "started via WP Cron" hampir tiap menit, termasuk pukul 02.00 WIB.

**Langkah** (prosedur deploy plugin yang biasa):
1. md5 berkas plugin di server dibandingkan dengan `origin/main` sebelum branch ini.
2. Backup: `tar czf ~/plugin-backups/praktiqu-endpoint-1.12.0-<ts>.tgz` dari folder plugin.
3. Unggah berkas yang berubah ke folder sementara, `php -l` di server.
4. Salin kelas baru dulu (`includes/class-praktiqu-endpoint-queue-runner.php`), lalu
   `includes/class-praktiqu-endpoint-plugin.php`, lalu `praktiqu-endpoint.php`, `readme.txt`.
5. Verifikasi: `PRAKTIQU_ENDPOINT_VERSION` = 1.12.1, plugin tetap ada di `active_plugins`,
   situs WP menjawab 200.

**Cara memastikan berhasil** (sejam sesudah deploy):
```sql
SELECT SUBSTRING_INDEX(message,' via ',-1) via, COUNT(*)
FROM wp_actionscheduler_logs
WHERE log_date_gmt >= <waktu deploy UTC> AND message LIKE 'action started via%'
GROUP BY 1;
```
Hanya `WP Cron` yang muncul; `Async Request` = 0. Antrean tetap jalan (aksi pending yang
jatuh tempo berubah complete dalam satu-dua menit).

**Rollback.** Kembalikan tar backup 1.12.0. Tidak ada data yang berubah.

## 2. Snippet 15 "Redirect To Dashboard" — buang 27 baris `error_log`

**Kenapa.** Item S2 mencatat 101 "error" WordPress dalam seminggu; isinya log debug dari
snippet ini (`TEMPLATE_REDIRECT FIRED`, `REQUEST_URI`, `IS_LOGGED_IN`, `USER ID`, `ROLES`),
ditulis pada setiap kunjungan halaman. Error sungguhan jadi tenggelam.

**Apa.** Hanya baris yang isinya satu panggilan `error_log(...)`; logika redirect tidak
berubah. Isi lama dan baru ada di folder `2026-12-22-runner-as-dan-snippet-15/`
(`snippet-15-sebelum.php`, md5 `d484b5003e786c61070b11c954091035`;
`snippet-15-sesudah.php`, md5 `5e6e5cf22e1b5fa081ca39fba0ae2964`, lolos `php -l`).

**Langkah — pilih salah satu:**
- **Lewat wp-admin** (paling sederhana): Snippets → "Redirect To Dashboard" → Edit,
  ganti seluruh isi dengan `snippet-15-sesudah.php`, Save Changes.
- **Lewat SQL** (oleh Claude, dengan OK): pastikan `MD5(code)` masih
  `d484b5003e786c61070b11c954091035` (tidak ada yang mengubah sejak dibaca), simpan backup
  baris itu, lalu `UPDATE wp_snippets SET code=<isi sesudah>, modified=NOW() WHERE id=15`.

**Cara memastikan berhasil.** Buka beberapa halaman WordPress sambil logout, lalu
`grep -c TEMPLATE_REDIRECT ~/.logs/error_log_api-appointment_praktiqu_com` tidak bertambah.
Uji juga redirect: login sebagai admin lalu buka `/login` → tetap diarahkan ke dasbor
KiviCare sesuai peran.

**Rollback.** Kembalikan isi `snippet-15-sebelum.php`.

**Tidak disentuh.** Logger login di `themes/kivicare-child/functions.php`
(`LOGIN SUCCESS/FAILED/LOGOUT`) sengaja dipertahankan: itu catatan keamanan, bukan debug.
