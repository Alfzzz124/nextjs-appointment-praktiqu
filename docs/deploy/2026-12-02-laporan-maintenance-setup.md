# Setup laporan maintenance mingguan (Fase 0)

Sekali saja, sebelum laporan Senin pertama. Spec: `docs/superpowers/specs/2026-12-02-laporan-maintenance-mingguan-design.md` §6–§7.
Setiap langkah yang mengubah produksi butuh izin pemilik proyek **per langkah**.

## 1. Ganti password akun admin (WP 115) — manusia

WP Admin → Users → akun 115 → Set new password → password acak ≥ 20 karakter → simpan di password
manager. Password lama tidak boleh dipakai lagi (sempat tertulis di percakapan).

## 2. Kredensial DB read-only untuk script

Coba dulu: hPanel → Databases → buat user MySQL baru untuk DB `u580667380_nnmkapn` dengan hak
**SELECT saja**. Bila hPanel tidak menyediakan pilihan hak terbatas, pakai kredensial WordPress
lewat skrip di bawah. Script laporan tetap aman karena setiap batch diawali
`SET SESSION TRANSACTION READ ONLY` dan hanya berisi SELECT.

```bash
ssh praktiqu-hostinger 'bash -s' < scripts/maintenance/server/buat-cnf.sh
```

Harus mencetak `-rw------- … .praktiqu-maintenance.cnf`. Lalu buktikan penguncian read-only bekerja:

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
CNF="$HOME/.praktiqu-maintenance.cnf"
DB=$(sed -n 's/^database=//p' "$CNF")
TGL=$(date +%Y%m%d)
WHERE="doctor_id = 120 AND status = 2 AND appointment_start_date < CURDATE()"
mysqldump --defaults-extra-file="$CNF" --no-create-info --skip-triggers --skip-extended-insert "$DB" wp_kc_appointments --where="$WHERE" > "$HOME/backup-pending-120-$TGL.sql"
mysql --defaults-extra-file="$CNF" -N -e "SELECT id FROM wp_kc_appointments WHERE $WHERE" > "$HOME/backup-pending-120-$TGL.ids"
echo "akan dibatalkan: $(wc -l < "$HOME/backup-pending-120-$TGL.ids") janji; backup baris lengkap: backup-pending-120-$TGL.sql"
mysql --defaults-extra-file="$CNF" -e "UPDATE wp_kc_appointments SET status = 0 WHERE $WHERE; SELECT ROW_COUNT() AS dibatalkan;"
SKRIP
```

Harus `akan dibatalkan: 42 janji` dan `dibatalkan = 42`. Bila angkanya bukan 42, **berhenti** dan
laporkan sebelum lanjut.

Rollback (mengembalikan status 2 hanya ke id yang tadi dibatalkan):

```bash
ssh praktiqu-hostinger 'bash -s' <<'SKRIP'
set -euo pipefail
CNF="$HOME/.praktiqu-maintenance.cnf"
F=$(ls -t "$HOME"/backup-pending-120-*.ids | head -1)
IDS=$(paste -sd, "$F")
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
L=$HOME/.cache/praktiqu-chromium-libs && mkdir -p $L && cd $L && apt-get download libnspr4 libnss3 libasound2 && for f in *.deb; do dpkg -x $f .; done && cd -
echo "export LD_LIBRARY_PATH=$L/usr/lib/x86_64-linux-gnu" >> ~/.bashrc
```
