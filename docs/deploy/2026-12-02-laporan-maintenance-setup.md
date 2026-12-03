# Setup laporan maintenance mingguan (Fase 0)

Sekali saja, sebelum laporan Senin pertama. Spec: `docs/superpowers/specs/2026-12-02-laporan-maintenance-mingguan-design.md` §6–§7.
Setiap langkah yang mengubah produksi butuh izin pemilik proyek **per langkah**.

## 1. Ganti password akun admin (WP 115) — manusia

WP Admin → Users → akun 115 → Set new password → password acak ≥ 20 karakter → simpan di password
manager. Password lama tidak boleh dipakai lagi (sempat tertulis di percakapan).

## 2. Kredensial DB read-only untuk script

Coba dulu: hPanel → Databases → buat user MySQL baru untuk DB `u580667380_nnmkapn` dengan hak
**SELECT saja**. Bila hPanel tidak menyediakan pilihan hak terbatas, pakai kredensial WordPress
lewat skrip di bawah. Setiap batch laporan diawali `SET SESSION TRANSACTION READ ONLY` dan hanya
berisi SELECT. Perlu jujur: pengaman itu menjaga query laporan itu sendiri, **bukan batas izin**;
user WordPress tetap punya hak tulis dan sesi bisa saja kembali ke READ WRITE.

**Pilihan utama:** user MySQL khusus SELECT-only, ditulis dengan tangan ke `~/.praktiqu-maintenance.cnf`
(`chmod 600`), 5 baris:

```ini
[client]
user=NAMA_USER_SELECT_ONLY
password="PASSWORD"
[mysql]
database=u580667380_nnmkapn
```

`buat-cnf.sh` (kredensial WordPress) hanyalah cadangan bila hPanel tidak bisa membuat user terbatas.
Skrip menolak jalan bila `~/.praktiqu-maintenance.cnf` sudah ada (supaya cnf buatan tangan tidak
tertimpa); hapus dulu dengan sengaja bila memang ingin dibuat ulang. Langkah §4 butuh hak tulis: bila
cnf berisi user SELECT-only, jalankan §4 dengan cnf lain yang punya hak tulis, mis.
`CNF=$HOME/.praktiqu-wp.cnf` yang dibuat dengan tangan (format sama), lalu ganti baris `CNF=` di skrip §4 (dan rollback) menjadi `CNF=$HOME/.praktiqu-wp.cnf`.

Skrip membuat cnf dengan `user`/`password` (dan `host` bila bukan localhost) di `[client]`, dan
`database` di `[mysql]` (hanya dibaca klien `mysql`; `mysqldump` mengabaikannya). Skrip menolak
password yang memuat `"` atau `\`, lalu menguji koneksi (`SELECT 1`); bila gagal, file dihapus dan
Anda diminta membuat cnf dengan tangan.

```bash
ssh praktiqu-hostinger 'bash -s' < scripts/maintenance/server/buat-cnf.sh
```

Harus mencetak `-rw------- … .praktiqu-maintenance.cnf` (tanpa pesan galat). Lalu buktikan penguncian read-only bekerja:

```bash
ssh praktiqu-hostinger 'mysql --defaults-extra-file="$HOME/.praktiqu-maintenance.cnf" -e "SET SESSION TRANSACTION READ ONLY; UPDATE wp_options SET option_value = option_value WHERE 1 = 0;"'
```

Harus gagal dengan `ERROR 1792 (25006): Cannot execute statement in a READ ONLY transaction`.
(`WHERE 1 = 0` membuat perintah itu tidak mengubah apa pun, bahkan bila penguncian tidak bekerja.)

## 3. Klinik, layanan, dan jadwal uji — manusia, lewat FE (login akun 115)

1. Buat klinik **Praktiqu — Uji Maintenance**, status aktif. Catat ID-nya → `TEST_CLINIC_ID`.
2. Hubungkan psikolog **Dinni Khaerani - Trial** (WP 120) ke klinik uji.
3. Tambahkan layanan untuk psikolog 120 di klinik uji: **Rp 10.000, 60 menit, online**.
4. Jadwal psikolog 120 di klinik uji: **Senin 06.00–08.00 saja**.
5. Biarkan approval psikolog 120 **ON**.

Periksa hasilnya (read-only):

```bash
ssh praktiqu-hostinger 'mysql --defaults-extra-file="$HOME/.praktiqu-maintenance.cnf" --table -e "
SELECT id, name, status FROM wp_kc_clinics WHERE name LIKE \"%Uji Maintenance%\";
SELECT clinic_id FROM wp_kc_doctor_clinic_mappings WHERE doctor_id = 120;
SELECT id, service_id, clinic_id, charges, duration, status FROM wp_kc_service_doctor_mapping WHERE doctor_id = 120;
SELECT clinic_id, day, start_time, end_time FROM wp_kc_clinic_sessions WHERE doctor_id = 120;"'
```

## 4. Batalkan 42 janji pending lama psikolog 120

Janji ini berasal dari 2024 sampai 2026-08-31. Tanpa dibersihkan, cek D1 akan berstatus catatan
setiap minggu. **Butuh izin.**

```bash
ssh praktiqu-hostinger 'bash -s' <<'SKRIP'
set -euo pipefail
umask 077
CNF="${CNF:-$HOME/.praktiqu-maintenance.cnf}"
DB=$(sed -n 's/^database=//p' "$CNF")
TGL=$(date +%Y%m%d-%H%M%S)
SQL="$HOME/backup-pending-120-$TGL.sql"
IDF="$HOME/backup-pending-120-$TGL.ids"
if [ -e "$SQL" ] || [ -e "$IDF" ]; then echo "backup $TGL sudah ada; berhenti" >&2; exit 1; fi
WHERE="doctor_id = 120 AND status = 2 AND appointment_start_date < CURDATE()"
mysql --defaults-extra-file="$CNF" -N -e "SELECT id FROM wp_kc_appointments WHERE $WHERE ORDER BY id" > "$IDF"
IDS=$(paste -sd, "$IDF")
N_IDS=$(wc -l < "$IDF")
mysqldump --defaults-extra-file="$CNF" --single-transaction --no-tablespaces --no-create-info --skip-triggers --skip-extended-insert "$DB" wp_kc_appointments --where="id IN ($IDS)" > "$SQL"
N_SQL=$(grep -c '^INSERT' "$SQL" || true)
echo "id: $N_IDS; baris INSERT di backup: $N_SQL; backup: $SQL"
if [ "$N_IDS" -ne 42 ] || [ "$N_SQL" -ne "$N_IDS" ]; then
  echo "Angka tidak cocok (harus 42 dan sama dengan jumlah INSERT); TIDAK ada yang diubah." >&2
  mv "$IDF" "$IDF.dibatalkan"; mv "$SQL" "$SQL.dibatalkan"
  exit 1
fi
mysql --defaults-extra-file="$CNF" -e "UPDATE wp_kc_appointments SET status = 0 WHERE status = 2 AND id IN ($IDS); SELECT ROW_COUNT() AS dibatalkan;"
SKRIP
```

Skrip berhenti sendiri **sebelum** UPDATE bila jumlah id bukan 42 atau backup tidak memuat 42 baris
`INSERT` (angkanya dicetak), dan menolak jalan bila berkas backup bertanda waktu yang sama sudah ada.
Keluaran yang diharapkan: `id: 42; baris INSERT di backup: 42` lalu `dibatalkan = 42`. Bila skrip
berhenti, laporkan angkanya sebelum lanjut. Backup berisi data janji, jadi dibuat dengan `umask 077`. Bila skrip berhenti, kedua berkas diganti
nama menjadi `*.dibatalkan` supaya tidak pernah terpilih oleh rollback. Hapus berkas `.sql`/`.ids`
backup setelah 30 hari (berisi data janji).

Rollback (mengembalikan status 2 hanya ke id pada berkas `.ids` yang Anda tunjuk). Isi `IDS_FILE`
dengan berkas bertanda waktu dari keluaran §4 (`backup-pending-120-<tanggal-jam>.ids`):

```bash
ssh praktiqu-hostinger 'bash -s' <<'SKRIP'
set -euo pipefail
CNF="${CNF:-$HOME/.praktiqu-maintenance.cnf}"
IDS_FILE=$HOME/backup-pending-120-GANTI-DENGAN-TIMESTAMP.ids
[ -f "$IDS_FILE" ] || { echo "$IDS_FILE tidak ada; berhenti" >&2; exit 1; }
echo "Rollback memakai: $IDS_FILE"
IDS=$(paste -sd, "$IDS_FILE")
mysql --defaults-extra-file="$CNF" -e "UPDATE wp_kc_appointments SET status = 2 WHERE status = 0 AND id IN ($IDS); SELECT ROW_COUNT() AS dikembalikan;"
SKRIP
```

## 5. `.env.maintenance` lokal

```bash
cp .env.maintenance.example .env.maintenance
```

Isi `TEST_CLINIC_ID` (dari langkah 3) dan `DISK_LIMIT_GB` (hPanel → Dashboard → Disk usage, angka
batasnya). Biarkan nilai lain sesuai bawaan.

## 6. Chromium untuk render PDF (sekali per mesin)

```bash
npx playwright install chromium
```

Bila render gagal dengan `libnspr4.so: cannot open shared object file` (WSL tanpa root):

```bash
L=$HOME/.cache/praktiqu-chromium-libs && mkdir -p "$L" && ( cd "$L" && apt-get download libnspr4 libnss3 libasound2 && for f in *.deb; do dpkg -x "$f" .; done )
echo "export LD_LIBRARY_PATH=$L/usr/lib/x86_64-linux-gnu" >> ~/.bashrc
```
