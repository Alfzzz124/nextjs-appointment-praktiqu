# Runbook: notifikasi push

**Isi rilis:** psikolog, admin klinik, dan resepsionis bisa menyalakan notifikasi dari Settings, lalu menerima kabar janji,
pembayaran, dan refund di HP atau komputernya. Kejadian dan penerimanya ada di
`docs/superpowers/specs/2026-12-24-notifikasi-push-design.md` §6.

**Belum ada satu langkah pun yang dijalankan di produksi.** Semuanya menunggu persetujuan pengguna.

| Bagian | Branch | Ke mana |
|---|---|---|
| Basis data | `prisma/manual/2026-12-24-notifikasi-push.sql` | Hostinger, `u580667380_nnmkapn` |
| Backend Next.js | `feat/notifikasi-push` | `endpoint.praktiqu.com`, deploy otomatis saat merge ke `main` |
| Frontend Laravel | `feat/notifikasi-push` | `appointment.praktiqu.com`, deploy otomatis saat merge |
| Kunci VAPID | – | env aplikasi Node.js di hPanel |

Tidak ada perubahan plugin WordPress, tidak ada cron baru, dan tidak ada perubahan env di frontend.

## 0. Urutan dan keamanannya

Urutan: **SQL → backend → frontend → kunci.** Kunci dipasang paling akhir karena kuncilah yang menyalakan fiturnya.

Selama kuncinya kosong:
- backend tidak mengirim apa pun dan tidak membaca tabelnya saat ada booking, pembayaran, atau pembatalan;
- kartu Notifikasi tidak muncul di Settings.

Jadi langkah 1 sampai 3 tidak mengubah apa pun yang dilihat pengguna.

> SSH ke Hostinger timeout kalau Cloudflare WARP atau VPN lain menyala. Matikan dulu.

## 1. SQL

Membuat satu tabel baru, `push_subscriptions`. Tabel lain tidak disentuh, dan `CREATE TABLE IF NOT EXISTS` aman diulang.

Lewat hPanel: Databases → phpMyAdmin → `u580667380_nnmkapn` → tab SQL, lalu tempel isi berkasnya.

Atau lewat SSH, dari checkout repo backend:

```bash
scp -o ConnectTimeout=40 prisma/manual/2026-12-24-notifikasi-push.sql praktiqu-hostinger:
```

```bash
ssh -o ConnectTimeout=40 praktiqu-hostinger php <<'PHP'
<?php
// Kredensialnya dibaca dari env aplikasi di server, jadi tidak pernah tertulis di sini.
$env = file_get_contents(getenv('HOME') . '/domains/endpoint.praktiqu.com/hbuilds/config/.env');
preg_match('/^DATABASE_URL=["\']?([^"\'\r\n]+)/m', $env, $m) or exit("DATABASE_URL tidak ditemukan\n");
$u = parse_url($m[1]);
$db = new PDO(
    sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4', $u['host'], $u['port'] ?? 3306, ltrim($u['path'], '/')),
    rawurldecode($u['user']), rawurldecode($u['pass']), [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]
);
$db->exec(file_get_contents(getenv('HOME') . '/2026-12-24-notifikasi-push.sql'));
foreach ($db->query('SHOW COLUMNS FROM push_subscriptions') as $c) echo $c['Field'], '  ', $c['Type'], "\n";
echo $db->query('SELECT COUNT(*) FROM push_subscriptions')->fetchColumn(), " baris\n";
PHP
```

**Yang diharapkan:** sepuluh kolom, dari `id` sampai `updatedAt`, lalu `0 baris`.

## 2. Backend

1. Merge PR `feat/notifikasi-push` ke `main`.
2. Pastikan build-nya benar-benar jalan. Auto-deploy Hostinger pernah melewatkan merge.

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' https://endpoint.praktiqu.com/api/v1/push/public-key
   ```

   `401` berarti versi barunya sudah tayang. `404` berarti belum: buka hPanel → Penempatan dan tekan Memindahkan.
3. Pastikan server bisa menjangkau layanan push. Ini belum pernah dites dari Hostinger.

   ```bash
   ssh -o ConnectTimeout=40 praktiqu-hostinger 'for h in fcm.googleapis.com jmt17.google.com web.push.apple.com updates.push.services.mozilla.com; do curl -s -o /dev/null --max-time 15 -w "$h %{http_code} tersambung dalam %{time_connect} detik\n" https://$h/; done'
   ```

   Angka berapa pun selain `000` berarti terjangkau; `404`, `405`, dan `406` wajar karena alamatnya memang kosong. Kalau
   muncul `000` dua kali berturut-turut, berhenti di sini: notifikasi ke perangkat itu tidak akan pernah sampai. Tanyakan
   ke Hostinger apakah koneksi keluar ke host itu diblokir. Waktu tersambungnya harus di bawah 3 detik, batas yang dipakai
   aplikasi.

## 3. Frontend

1. Merge PR `feat/notifikasi-push` di `raakanaka/laravel-praktiqu`. Langsung tayang. Kartu Notifikasi belum muncul di
   Settings, karena kuncinya belum dipasang.
2. **Sebelum lanjut ke langkah 4**, buka `https://appointment.praktiqu.com/sw.js` di browser dan cari `const VERSI`.
   Isinya harus `pq-v4`. Kalau masih `pq-v3`, yang disajikan versi lama: tunggu, atau kosongkan cache Cloudflare untuk
   alamat itu. Versi lama tidak bisa menampilkan notifikasi, dan iPhone mencabut izin aplikasi yang menerima notifikasi
   tanpa menampilkannya.

## 4. Kunci

1. Buat sepasang kunci **di terminal sendiri**, di folder repo backend. Kunci privatnya jangan ditempel di obrolan, di PR,
   atau di berkas mana pun dalam repo.

   ```bash
   npx web-push generate-vapid-keys
   ```

2. Di hPanel, buka aplikasi Node.js `endpoint.praktiqu.com` → variabel environment, lalu tambahkan:

   | Nama | Isi |
   |---|---|
   | `VAPID_PUBLIC_KEY` | Public Key dari langkah 1 |
   | `VAPID_PRIVATE_KEY` | Private Key dari langkah 1 |

   `VAPID_SUBJECT` tidak wajib. Isinya alamat `https:` atau `mailto:` yang bisa dihubungi pengelola layanan push; kalau
   kosong dipakai `APP_PUBLIC_URL`.
3. Tekan Memindahkan (deploy ulang). Mengubah env saja tidak dibaca oleh aplikasi yang sedang berjalan, dan mengedit `.env`
   lewat SSH hilang pada deploy berikutnya.
4. Simpan kedua kunci di pengelola kata sandi. Kalau hilang, semua perangkat harus mendaftar ulang.

## 5. Coba di HP sungguhan

Belum bisa dites sebelum rilis, jadi langkah ini wajib. Perlu satu Android dan satu iPhone (iOS 16.4 ke atas).

1. Pasang aplikasinya ke layar utama. Di iPhone wajib; di Android disarankan.
2. Masuk sebagai psikolog, buka Settings, tekan **Nyalakan notifikasi**, lalu izinkan. Satu notifikasi percobaan langsung
   dikirim, dan kartunya mengatakan bila pengirimannya gagal.
3. Dari akun admin klinik di perangkat lain, buat Janji Manual untuk psikolog itu. Psikolog menerima "Booking baru".
4. Batalkan janji itu dari akun admin. Psikolog menerima "Janji dibatalkan" dan notifikasi lamanya tergantikan.
5. Ketuk notifikasinya, sekali saat aplikasinya terbuka dan sekali saat tertutup. Yang terbuka harus daftar Appointments.
6. Keluar dari akun selagi satu notifikasi masih tampil. Notifikasi itu ikut hilang. Buat satu janji lagi: perangkat itu
   tidak boleh menerima apa pun.

## Memeriksa pengiriman

Satu baris per kejadian yang punya penerima (phpMyAdmin → tab SQL):

```sql
SELECT occurredAt, resource, resourceId,
       JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.kind')) AS kejadian,
       JSON_EXTRACT(metadata, '$.sent')   AS terkirim,
       JSON_EXTRACT(metadata, '$.gone')   AS kedaluwarsa,
       JSON_EXTRACT(metadata, '$.failed') AS gagal
FROM log_entries WHERE action = 'push.sent' ORDER BY occurredAt DESC LIMIT 20;
```

`occurredAt` dalam UTC. "Terkirim" berarti layanan push menerimanya, bukan bahwa HP-nya sudah berbunyi. "Kedaluwarsa"
berarti perangkatnya sudah tidak ada, dan barisnya sudah dihapus.

Kegagalan dan env yang salah pasang:

```sql
SELECT occurredAt, level, message, resource, resourceId, metadata, LEFT(errorStack, 300) AS galat
FROM log_entries WHERE message LIKE 'push:%' AND level IN ('WARN', 'ERROR') ORDER BY occurredAt DESC LIMIT 20;
```

| Yang terlihat | Artinya |
|---|---|
| Kartu tidak muncul di Settings | Kunci belum terpasang atau tidak sah (cari `push: env tidak sah`), atau yang masuk super admin: kartunya memang tidak ada untuknya. |
| `status: 403` | Kunci di server bukan kunci yang dipakai saat perangkat itu mendaftar. |
| `status: null` | Server tidak bisa menjangkau layanan push, atau jawabannya lebih dari 10 detik. |
| `push: kabar … gagal` | Satu kejadian tidak dikabarkan ke siapa pun, biasanya karena basis datanya sedang tidak bisa dibaca. Sebabnya di kolom `galat`. Booking dan pembayarannya sendiri tidak terpengaruh. |
| Tidak ada baris di kedua kueri | Tidak ada penerima yang menyalakannya, atau penerimanya adalah pelakunya sendiri. |

## Mematikan

Kosongkan `VAPID_PRIVATE_KEY` di hPanel, lalu deploy ulang. Pengiriman langsung berhenti; booking dan pembayaran tidak
terpengaruh. Kartunya hilang dari Settings paling lama satu jam kemudian. Perangkat yang sudah terdaftar tetap tersimpan dan
aktif lagi begitu kunci yang **sama** dipasang kembali.

**Jangan mengganti kunci tanpa alasan.** Langganan lama terikat pada kunci lama. Perangkatnya baru menerima kabar lagi
setelah pemiliknya masuk ke dashboard di sana. Kalau terpaksa diganti, kosongkan juga kunci yang diingat frontend selama
satu jam. Tanpa itu, yang masuk dalam satu jam pertama mendaftar lagi dengan kunci lama:

```bash
ssh praktiqu-laravel 'cd ~/domains/appointment.praktiqu.com/app && php artisan cache:forget notifikasi:kunci-publik'
```

Perintah ini belum pernah dicoba di server itu. Kalau gagal, ingatannya habis sendiri setelah satu jam, dan yang
terlanjur mendaftar dengan kunci lama ikut benar saat ia masuk berikutnya.

Membatalkan seluruhnya: revert PR frontend, lalu PR backend, lalu `DROP TABLE push_subscriptions`. Tabel itu tidak ditunjuk
tabel lain.
