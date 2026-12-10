# Cron rekonsiliasi paket sesi (per jam)

Spec: `docs/superpowers/specs/2026-12-08-paket-sesi-design.md` §4. Rencana: `docs/superpowers/plans/2026-12-08-paket-sesi-fase-2-be.md`, bagian "Rilis fase 2".

Cron ini menjaga kuota paket tetap cocok dengan janji temu yang berubah di luar API kita (KiviCare, WP admin, check-out tagihan). Tiap jam ia:

- menyelesaikan sesi paket yang dibatalkan atau di-check-out di luar API: kuota dikembalikan atau dihitung terpakai, sesuai aturan 24 jam;
- mengonfirmasi ulang sesi PENDING dari pembelian aktif yang tersangkut;
- mengirim ulang email konfirmasi paket (berisi tautan penjadwalan) yang sempat gagal terkirim;
- membatalkan janji yang masih hidup milik pembelian yang sudah batal, lalu mengembalikan kuotanya;
- melepas pembelian `pending_payment` yang sudah lewat 60 menit tanpa pembayaran.

Kalau cron ini tidak jalan, klien yang email konfirmasinya gagal terkirim tidak akan pernah menerima tautan penjadwalannya.

## Urutan rilis

1. SQL fase 2 di prod. Sudah dijalankan 2026-12-10.
2. Plugin 1.10.0. Sudah live 2026-12-10.
3. Merge PR BE `feat/paket-sesi-fase-2`. Pastikan build Hostinger benar-benar jalan: `hbuilds/logs/<build>/…_deploy.log` harus menyebut commit merge-nya.
4. **Cron, yaitu dokumen ini.** Pasang SETELAH BE live. Sebelum itu route-nya belum ada dan setiap run menjawab 404.
5. Merge PR FE.

## 1. Pasang skrip di server

Bentuknya sama dengan `~/schedule-conflict-scan.sh`; hanya URL, berkas log, dan komentarnya yang berbeda. Jalankan lewat SSH (`ssh praktiqu-hostinger`):

```bash
cat > ~/package-sessions-reconcile.sh <<'SKRIP'
#!/bin/bash
# Rekonsiliasi kuota paket sesi per jam (endpoint.praktiqu.com).
# Dipasang lewat hPanel -> Cron Job -> Kustom, tiap jam menit ke-30.
# Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §4
#
# CRON_SECRET dibaca saat jalan dari .env yang ditulis hPanel untuk app Node.js,
# jadi rahasianya tidak tersalin ke skrip ini dan ikut berganti bila env diubah.
# Rahasia dioper lewat stdin (curl -K -), bukan argumen: di shared hosting daftar
# argumen proses terbaca pengguna lain lewat ps.
set -u
URL="https://endpoint.praktiqu.com/api/v1/internal/package-sessions/reconcile"
ENV_FILE="$HOME/domains/endpoint.praktiqu.com/hbuilds/config/.env"
LOG="$HOME/package-sessions-reconcile.log"

SECRET=$(grep -m1 '^CRON_SECRET=' "$ENV_FILE" | cut -d= -f2- | tr -d '\r' | sed -E "s/^[\"']//; s/[\"']\$//")
if [ -z "$SECRET" ]; then
  printf '[%s] CRON_SECRET tidak ditemukan di %s\n' "$(date -Is)" "$ENV_FILE" >> "$LOG"
  exit 1
fi

OUT=$(printf 'header = "x-cron-secret: %s"\n' "$SECRET" \
      | curl -sS -K - --max-time 300 -X POST -w '\nHTTP %{http_code}\n' "$URL" 2>&1)
printf '[%s] %s\n' "$(date -Is)" "$(printf '%s' "$OUT" | tr '\n' ' ')" >> "$LOG"
SKRIP
chmod 700 ~/package-sessions-reconcile.sh
```

Uji sekali dengan tangan, setelah BE live:

```bash
~/package-sessions-reconcile.sh && tail -1 ~/package-sessions-reconcile.log
```

Hasil yang diharapkan: `HTTP 200` dengan `{"data":{…}}`. Sebelum ada pembelian paket, semua angkanya 0.

## 2. Daftarkan di hPanel

hPanel → **Advanced** → **Cron Jobs** → **Kustom**. Lewat SSH tidak ada `crontab`. Tambahkan:

```
30 * * * * /home/u580667380/package-sessions-reconcile.sh
```

Jadwalnya menit ke-30, bukan ke-00: pemindaian bentrok jadwal sudah jalan di `0 * * * *`. MySQL hosting membatasi 5 koneksi per pengguna, jadi dua pekerjaan berat jangan dijalankan bersamaan.

## Yang dibutuhkan environment

- `CRON_SECRET`: sudah terpasang dan dipakai cron Google dan cron bentrok jadwal. Kalau kosong, endpoint menolak semua permintaan dengan 503, dan itu disengaja.
- Kolom `booking_idempotency_keys.packagePurchaseId` dan `package_purchases.confirmationSentAt`, dari SQL fase 2.

## Memeriksa bahwa ia benar-benar berjalan

```bash
tail -5 ~/package-sessions-reconcile.log
```

Tiap baris memuat ringkasan hasil dan status HTTP. Artinya:

- Angka 0 di semua kolom berarti tidak ada yang perlu dibereskan, bukan kegagalan.
- `failed` di atas 0 berarti ada item yang gagal; ia dicoba lagi jam berikutnya. Rinciannya ada di log aplikasi.
- `orphaned` di atas 0 berarti ada sesi paket yang janji KiviCare-nya hilang. Periksa dengan tangan.
- `lockedOut: true` berarti run sebelumnya masih berjalan, jadi run ini dilewati. Itu normal kalau sesekali.
- Status selain 200, atau tidak ada baris baru dalam satu jam, berarti cron atau endpoint-nya mati.

## Mematikan

Hapus baris cron-nya di hPanel. Skripnya boleh dibiarkan.
