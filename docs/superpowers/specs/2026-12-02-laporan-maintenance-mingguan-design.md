# Laporan maintenance mingguan — desain

Disusun 2026-12-02. Status: desain disetujui di percakapan, belum dibangun.

## 1. Tujuan

Setiap Senin, tim menjalankan pemeriksaan preventif terhadap Praktiqu produksi dan menghasilkan
**satu laporan PDF** yang menyatakan, dengan bukti, apakah aplikasi masih aman dipakai selama
seminggu ke depan.

Latar belakangnya: kerusakan terbesar Praktiqu selama ini terjadi **diam-diam**, tanpa error yang
terlihat, dan baru ketahuan berminggu-minggu kemudian:

- plugin `praktiqu-endpoint` terlepas, dan login 503 selama 7 minggu;
- skema args job rusak, sehingga auto-cancel, reminder, dan auto-complete tidak berjalan dari Juli sampai September;
- Action Scheduler macet karena claim bocor;
- auto-deploy Hostinger melewatkan 3 merge;
- koneksi Google Calendar psikolog revoked, dan slot tidak lagi membaca agendanya.

Laporan ini dirancang untuk menangkap kelas masalah seperti itu dalam waktu paling lama 7 hari.

**Di luar cakupan:** pemantauan real-time atau alerting, uji beban, perbaikan masalah yang
ditemukan (laporan hanya mencatat dan menyarankan tindak lanjut), serta otomatisasi penjadwalan
(laporan dijalankan manusia tiap Senin).

## 2. Pembaca dan bentuk

Laporan dibaca dua kelompok:

- **Atasan/klien (non-teknis)** — membaca halaman 1 saja.
- **Tim dev** — membaca lampiran untuk detail teknis.

Bentuk akhir: **PDF** yang dirender dari HTML. Folder kerja per minggu
(`laporan-maintenance/YYYY-MM-DD/`) **tidak masuk git**; yang dibagikan hanya PDF-nya.

## 3. Format laporan

### Halaman 1 — ringkasan

1. Kepala laporan: judul, minggu ke-N, tanggal Senin, periode (Senin–Minggu sebelumnya), nama
   pemeriksa, dan commit build yang live.
2. **Kotak verdict**: satu dari tiga (lihat §4), plus hitungan "X dari Y uji lolos · N kritis
   gagal · M catatan".
3. **Kesimpulan**: satu paragraf berbahasa awam, ditulis manusia. Wajib diisi; render menolak
   jalan bila kosong.
4. **Tabel area** (7 baris): area, status area (status terburuk dari item-itemnya), dan satu
   kalimat catatan.

### Lampiran — satu kartu per item

Setiap kartu berisi:

- ID dan judul;
- label: kritis/non-kritis, otomatis/manual/semi;
- **kenapa dicek**: satu kalimat awam;
- status;
- **bukti**: 1–3 screenshot dan/atau satu tabel kecil;
- **hasil**: deskripsi 1–3 kalimat;
- **detail teknis**: teks monospace kecil, misalnya endpoint, kode HTTP, durasi, atau ID;
- **tindak lanjut**: wajib bila status bukan Lolos.

Mockup yang disetujui: halaman ringkasan dengan kotak verdict berwarna di atas tabel area, lalu
kartu B1 dengan tiga thumbnail screenshot berdampingan.

## 4. Status dan verdict

Setiap item mendapat tepat satu status:

| Status | Arti |
|---|---|
| ✅ Lolos | uji berjalan dan hasilnya sesuai harapan |
| ⚠️ Catatan | uji berjalan; ada hal yang perlu diperhatikan, tapi bukan kegagalan |
| ❌ Gagal | uji berjalan dan hasilnya salah |
| ⏸ Tidak diperiksa | uji tidak berjalan sampai selesai (error script, prasyarat tidak terpenuhi, item manual belum diisi) |

Verdict laporan:

- 🔴 **Tidak aman** — ada minimal satu item **kritis** berstatus ❌.
- 🟡 **Aman dengan catatan** — tidak ada kritis yang ❌, tetapi ada item non-kritis ❌, atau item
  apa pun ⚠️ atau ⏸.
- 🟢 **Aman** — semua item ✅.

**Prinsip yang tidak boleh dilanggar: uji yang tidak berjalan tidak pernah dihitung lolos.**
Setiap exception, timeout, atau prasyarat yang gagal menghasilkan ⏸ beserta pesan error-nya di
detail teknis.

## 5. Daftar item (28)

Kolom "Cara": O = otomatis, M = manual, S = semi (manusia menyiapkan, script memeriksa).

### A. Akses dan login

| ID | Uji | Kritis | Cara | Lolos bila | Bukti |
|---|---|---|---|---|---|
| A1 | Login akun admin (WP 115) sampai dasbor FE | ya | O | dasbor tampil < 15 s | screenshot |
| A2 | Login psikolog uji (WP 120) sampai dasbor FE | ya | O | dasbor tampil < 15 s | screenshot |
| A3 | WordPress hidup; plugin `praktiqu-endpoint` aktif dengan versi yang diharapkan | ya | O | HTTP 200; plugin ada di `active_plugins`; versi = konfigurasi | tabel |

### B. Booking (klinik uji)

| ID | Uji | Kritis | Cara | Lolos bila | Bukti |
|---|---|---|---|---|---|
| B1 | Booking publik sebagai klien uji (WP 920) ke psikolog uji, slot Senin depan 06.00 | ya | O | slot 06.00 muncul; harga = harga layanan uji; janji tercatat berstatus PENDING (2) | 3 screenshot |
| B2 | Email booking sampai di inbox klien uji dan psikolog uji | ya | M | email "menunggu konfirmasi psikolog" (klien) dan "Booking baru…" (psikolog) ada; tanggal, jam, dan nama benar | screenshot inbox |
| B3 | Janji uji muncul di dasbor admin dan dasbor psikolog | ya | O | baris janji terlihat di keduanya | 2 screenshot |
| B4 | Pindah jadwal janji uji, lalu batalkan; slot terbuka kembali | tidak | O | status akhir = batal (0); slot asal muncul lagi | screenshot |
| B5 | Psikolog uji menyetujui booking uji yang sudah dibayar | ya | O | `session_approvals.state` AWAITING → APPROVED; janji BOOKED (1) | screenshot |

Approval psikolog hanya berlaku untuk booking yang **sudah dibayar** (`session_approvals` hanya
memuat booking lunas). Karena itu booking uji **dibayar sungguhan** (Rp 10.000) tiap minggu, lalu
di-refund manual.

Urutan alurnya: B1 → P1 → P4 (manusia membayar; script menunggu) → B5 → B3 → B4. Pembatalan selalu
dijalankan di akhir, lihat §7.

### P. Pembayaran

| ID | Uji | Kritis | Cara | Lolos bila | Bukti |
|---|---|---|---|---|---|
| P1 | Halaman pembayaran Xendit terbuka untuk janji uji, dengan nominal benar | ya | O | halaman Xendit termuat; nominal = harga layanan uji | screenshot |
| P2 | Klinik internasional: harga USD tampil benar | tidak | O | nominal USD = `priceUsd` layanan | screenshot |
| P3 | Tidak ada pembayaran nyangkut 7 hari terakhir | ya | O | 0 `payment_orders` lunas > 1 jam yang janjinya masih PENDING (2) **tanpa** baris `session_approvals` (lunas tapi tidak terjadwal dan tidak menunggu approval) | tabel |
| P4 | Pembayaran sungguhan booking uji diterima | ya | S | manusia membayar Rp 10.000; dalam 10 menit `payment_orders.status = paid` dan `session_approvals.state = AWAITING` | screenshot bukti bayar + tabel |
| P5 | Refund booking uji minggu ini sudah diajukan | tidak | M | refund diajukan di dasbor Xendit/WooCommerce; nomor refund dicatat | screenshot |

P2 berstatus ⏸ dengan keterangan "fitur belum live" sampai fitur harga dolar di-merge dan live.

### G. Sinkronisasi Google Calendar

| ID | Uji | Kritis | Cara | Lolos bila | Bukti |
|---|---|---|---|---|---|
| G1 | Status koneksi **semua psikolog asli** di `google_calendar_connections` | tidak | O | semua `active`, tanpa `lastErrorAt` dalam 7 hari | tabel (nama, status, error terakhir) |
| G2 | Booking uji B1 muncul sebagai event di Google Calendar psikolog uji | tidak | M | event ada di jam yang benar | screenshot Google Calendar |
| G3 | Acara manual di Google psikolog uji (Senin depan 07.00–08.00) menutup slot 07.00 | ya | S | slot 07.00 **tidak** ditawarkan, sementara slot 06.00 ditawarkan | screenshot pemilih slot |

Bila acara G3 belum dibuat, status G3 adalah ⏸ (prasyarat manual tidak terpenuhi), bukan ❌.

### J. Proses otomatis

| ID | Uji | Kritis | Cara | Lolos bila | Bukti |
|---|---|---|---|---|---|
| J1 | Reminder sesi terkirim 7 hari terakhir | ya | O | dari aksi `praktiqu_session_send_reminder` terjadwal 7 hari terakhir (selain `canceled`, dan selain yang jadwalnya < 1 jam lalu), ≥ 90% `complete`; ❌ bila ada yang terjadwal tapi 0 `complete` | tabel |
| J2 | Job auto-cancel, auto-complete, unpaid-cancel, dan pengingat approval tidak macet | ya | O | untuk hook `praktiqu_session_auto_complete`, `praktiqu_payment_auto_cancel`, `praktiqu_booking_unpaid_cancel`, `praktiqu_approval_reminder`: 0 `pending` yang jadwalnya > 1 jam lalu, dan 0 `failed` dalam 7 hari. Jumlah `complete` per hook ditampilkan sebagai informasi; ⚠️ catatan bila keempat hook tidak punya satu pun 'complete' dalam 7 hari | tabel |
| J3 | Action Scheduler sehat secara umum | tidak | O | untuk semua hook `praktiqu_%`: 0 `pending` past-due > 1 jam, 0 `failed` dalam 7 hari; 0 baris `wp_actionscheduler_claims` berumur > 1 jam | tabel |
| J4 | Cron pemindaian bentrok hidup | tidak | O | baris terakhir `~/schedule-conflict-scan.log` (per jam) berumur < 2 jam dan berakhir `HTTP 200`; baris terakhir `~/google-conflict-scan.log` (harian) berumur < 26 jam dan `HTTP 200` | tabel |

### D. Kesehatan data

| ID | Uji | Kritis | Cara | Lolos bila | Bukti |
|---|---|---|---|---|---|
| D1 | Janji PENDING yang waktunya sudah lewat, dalam 90 hari terakhir | tidak | O | 0 baris (di luar klinik uji; janji yang lebih tua dari 90 hari tidak dinilai) | tabel |
| D2 | Janji bentrok: psikolog sama, jam tumpang tindih, keduanya tidak batal | ya | O | 0 pasangan | tabel |
| D3 | Janji mendatang yang layanannya nonaktif atau tidak ada lagi (jadi tanpa harga) | tidak | O | 0 janji aktif (1, 2, 4) mulai hari ini yang `wp_kc_appointment_service_mapping`-nya tidak punya baris `wp_kc_service_doctor_mapping` aktif (status 1) untuk service, psikolog, dan klinik yang sama | tabel |
| D4 | Booking asli menunggu persetujuan psikolog terlalu lama | tidak | O | 0 `session_approvals` AWAITING dengan `requestedAt` > 24 jam lalu (di luar klinik uji) | tabel (ID janji, ID psikolog, umur) |

### S. Server dan rilis

| ID | Uji | Kritis | Cara | Lolos bila | Bukti |
|---|---|---|---|---|---|
| S1 | Build live API = commit terakhir `origin/main` | tidak | O | baris `Checking out commit <hash>` di `hbuilds/logs/<build aktif>/*_deploy.log` = `git ls-remote origin main` (7 karakter pertama) | tabel |
| S2 | Error di log aplikasi 7 hari terakhir | tidak | O | baris `"level":"ERROR"` di `hbuilds/current/nodejs/console.log` (kecuali `lsnode: no request in`) ditambah baris `error_log` WP bertanggal 7 hari terakhir ≤ ambang (bawaan 20) dan ≤ 1,5× minggu lalu (dibaca dari `hasil.json` minggu lalu bila ada). Catatan: console.log mulai kosong lagi setiap deploy | tabel |
| S3 | Disk, ukuran DB, koneksi MySQL | tidak | O | `du -s ~` < 80% `DISK_LIMIT_GB` (⚠️ ≥ 80%, ❌ ≥ 90%); ukuran DB dan `Threads_connected` / `max_user_connections` ditampilkan | tabel |
| S4 | Backup DB terbaru ada | ya | M | umur backup terbaru < 7 hari | screenshot hPanel |

Ambang (90%, 24 jam, 50%, 80%, dst.) disimpan di file konfigurasi supaya bisa disetel tanpa
mengubah kode.

## 6. Data uji di produksi

### Akun yang dipakai (sudah ada, dicek 2026-12-02)

| Peran | WP user ID | Role WP | Dipakai untuk |
|---|---|---|---|
| Admin | 115 | `administrator` (super admin) | **hanya membaca**: A1, B3 |
| Psikolog uji | 120 ("Dinni Khaerani - Trial") | `kiviCare_doctor` | A2, B5, G2, G3 |
| Klien uji | 920 | `customer` (WooCommerce) | B1, B2, P1, P4 |

Klien 920 sengaja dibiarkan ber-role `customer`. Dengan begitu kasus "email sudah terdaftar"
(plugin 1.8.2 `adopt_existing`) ikut teruji tiap minggu.

Google Calendar psikolog 120 sudah tersambung (status `active`) ke akun Google milik pemilik
proyek. Akun Google itulah yang dipakai untuk G2 dan G3.

### Keadaan psikolog 120 saat ini (belum bisa dibooking)

- Satu-satunya klinik yang terhubung adalah klinik 32 "_Oktober Sehat Mental_", dan klinik itu **nonaktif** (status 0).
- Layanannya (ID mapping 210 dan 211) menempel ke klinik 30, yang **sudah tidak ada**. Mapping 212 ada di klinik 32.
- Jadwalnya hanya Rabu 18.00, 19.00, dan 20.00, masing-masing 15 menit, di klinik 32.
- Approval ON.
- Ada **42 janji lama berstatus pending (2)**, dari 2024-01-15 sampai 2026-08-31.

### Setup satu kali (Fase 0, butuh persetujuan eksplisit sebelum dijalankan di prod)

1. Buat klinik **"Praktiqu — Uji Maintenance"** (aktif). Admin kliniknya boleh kosong, atau akun
   115.
2. Hubungkan psikolog 120 ke klinik uji.
3. Buat layanan uji: **Rp 10.000, 60 menit**, online, di klinik uji.
4. Jadwal psikolog 120 di klinik uji: **Senin 06.00–08.00 saja**, sehingga menghasilkan dua slot,
   06.00 dan 07.00. Jam ini dipilih supaya hampir tidak mungkin dipesan klien asli. Fitur
   "sembunyikan dari direktori" **tidak** dibangun; psikolog "Trial" ini memang sudah tampil di
   publik selama ini.
5. Ubah 42 janji pending lama psikolog 120 menjadi batal (0). Simpan backup barisnya ke file
   sebelum mengubah.
6. Catat ID klinik uji, layanan uji, dan psikolog uji ke `.env.maintenance`.

Semua langkah di atas dijalankan sebagai satu script SQL dengan backup dan rollback, mengikuti pola
`international-sister-clinics`, dan hanya setelah pemilik proyek menyetujuinya.

## 7. Keamanan dan privasi

- **Password akun 115 wajib diganti ke password kuat sebelum run pertama.** Password lama
  (lemah, dan sempat tertulis di percakapan) tidak boleh dipakai lagi.
- **Akun 115 hanya untuk membaca.** Semua tindakan tulis (booking, approve, pindah jadwal, batal)
  dilakukan lewat akun 920 atau 120. Ini ditegakkan di kode: helper sesi admin hanya
  mengekspos navigasi dan screenshot, bukan aksi.
- **Kredensial** hanya ada di `.env.maintenance` lokal, yang di-gitignore. File ini tidak pernah
  dicetak ke log atau ke laporan.
- **Pengaman target:** sebelum setiap tindakan tulis, script memastikan
  `clinicId === TEST_CLINIC_ID` dan `doctorId === TEST_DOCTOR_ID`. Bila tidak cocok, item itu
  berhenti dengan ⏸, dan alur tulis berikutnya dilewati.
- **Pembersihan dijamin:** janji yang dibuat B1 selalu dibatalkan di blok `finally`, apa pun
  hasil langkah sebelumnya. Bila pembatalan gagal, B4 bernilai ❌ dan ID janjinya tercetak di
  tindak lanjut.
- **Pembayaran** dilakukan manusia (P4); script tidak pernah memegang alat bayar. Setiap
  pembayaran uji di-refund lewat P5, dan nomor janjinya tercatat di laporan supaya refund bisa
  dicocokkan.
- **Data klien asli:** akun 115 bisa melihat janji semua klinik, padahal PDF dikirim ke
  atasan/klien. Karena itu:
  - screenshot dasbor diambil dengan filter klinik uji;
  - setiap screenshot halaman yang bisa memuat data klien asli memakai opsi `mask` Playwright
    pada selector daftar/tabel;
  - tabel G1 hanya berisi nama psikolog, status, dan waktu error, tanpa email Google;
  - tabel D1, D2, dan D3 menampilkan ID janji dan ID psikolog, **tanpa nama klien**.
- **User MySQL read-only:** cek SQL memakai user MySQL khusus dengan hak `SELECT` saja, dibuat
  di hPanel, bukan user WordPress. Langkah setup §6 tetap memakai user WP, satu kali, dengan izin. (Keputusan 2026-12-03: dipakai kredensial WordPress, lihat §14.)

## 8. Alur tiap Senin (±20 menit)

1. Matikan Cloudflare WARP, karena WARP memblokir SSH ke Hostinger.
2. Di Google Calendar psikolog uji, buat acara **Senin depan 07.00–08.00** untuk G3.
3. Jalankan `npm run maintenance:jalankan` (5–10 menit). Hasilnya tersimpan di
   `laporan-maintenance/YYYY-MM-DD/hasil.json` dan `bukti/*.png`. Di tengah run (P4), script
   menampilkan link pembayaran dan **menunggu sampai 10 menit**. Bayar Rp 10.000 lewat QRIS atau
   e-wallet, simpan screenshot bukti bayarnya, dan script akan lanjut sendiri setelah status
   lunas terdeteksi.
4. Kerjakan item manual, yaitu B2, G2, P5 (ajukan refund Rp 10.000), dan S4:
   - simpan screenshot ke `laporan-maintenance/YYYY-MM-DD/manual/<ID>.png`;
   - isi status dan deskripsinya di `manual.yaml` (file ini dibuat otomatis oleh langkah 3 dan
     sudah berisi kerangkanya);
   - tulis paragraf **kesimpulan** di file yang sama.
5. Jalankan `npm run maintenance:render` untuk menghasilkan `laporan.pdf`.
6. Kirim PDF. Hapus acara G3 di Google bila perlu.

## 9. Arsitektur

Lokasi: repo BE, `scripts/maintenance/`, memakai `@playwright/test` yang sudah ada di
`package.json` dan `tsx` untuk menjalankan TypeScript.

```
scripts/maintenance/
  jalankan.ts          # entry: memuat config, menjalankan semua item, menulis hasil.json + manual.yaml
  render.ts            # entry: menggabungkan hasil.json + manual.yaml → laporan.html → laporan.pdf
  config.ts            # baca .env.maintenance + ambang; validasi semua kunci wajib di awal
  kontrak.ts           # tipe ItemUji, HasilItem, Status, Bukti
  verdict.ts           # fungsi murni: daftar HasilItem → status area + verdict laporan
  runner.ts            # menjalankan item berurutan; membungkus exception/timeout → ⏸
  sumber/
    ssh-sql.ts         # menjalankan file .sql lewat `ssh praktiqu-hostinger` + mysql read-only → baris
    ssh-file.ts        # membaca log/metadata build lewat SSH
    browser.ts         # sesi Playwright per akun; helper screenshot dengan mask
  item/
    akses.ts booking.ts pembayaran.ts google.ts otomatis.ts data.ts server.ts
  sql/
    j1-reminder.sql d2-bentrok.sql ...   # satu file per cek, SELECT saja
  template/
    laporan.html       # template halaman 1 + kartu lampiran
```

### Kontrak item

```ts
type Status = 'lolos' | 'catatan' | 'gagal' | 'tidak_diperiksa';
type Bukti =
  | { jenis: 'screenshot'; berkas: string; keterangan: string }
  | { jenis: 'tabel'; kolom: string[]; baris: string[][] };

interface HasilItem {
  id: string;
  status: Status;
  deskripsi: string;      // bahasa awam, 1–3 kalimat
  bukti: Bukti[];
  teknis?: string;        // endpoint, kode HTTP, durasi, ID, pesan error
  tindakLanjut?: string;  // wajib bila status ≠ 'lolos'
}

interface ItemUji {
  id: string;             // 'B1'
  area: 'A' | 'B' | 'P' | 'G' | 'J' | 'D' | 'S';
  judul: string;
  kritis: boolean;
  cara: 'otomatis' | 'manual' | 'semi';
  alasan: string;         // "kenapa dicek", satu kalimat awam
  jalankan?: (ctx: Konteks) => Promise<HasilItem>;  // tidak ada untuk item manual
}
```

- Item manual tidak punya `jalankan`. Runner menuliskan kerangkanya ke `manual.yaml` dengan status
  `tidak_diperiksa`, sehingga item manual yang lupa diisi tetap tampil ⏸ di laporan.
- Alur booking (B1 → B5 → P1 → B3 → B4) adalah satu rangkaian yang berbagi state lewat `Konteks`
  (ID janji yang dibuat). Bila B1 gagal, item lanjutan dalam rangkaian itu bernilai ⏸ dengan
  alasan "B1 gagal", kecuali pembatalan, yang tetap dicoba bila janjinya sempat tercipta.
- Setiap item punya timeout (bawaan 60 s; alur Playwright 120 s).

### Data flow

```
.env.maintenance ─► config ─► runner ─► item/* ─► sumber/(ssh-sql | ssh-file | browser)
                                  │
                                  ▼
                hasil.json + bukti/*.png + manual.yaml (kerangka)
                                  │   ◄── manusia mengisi manual.yaml + manual/*.png
                                  ▼
                render ─► verdict ─► template ─► laporan.html ─► Playwright page.pdf() ─► laporan.pdf
```

`render` menolak membuat PDF bila paragraf kesimpulan kosong, atau bila sebuah item manual berstatus
selain `tidak_diperiksa` tapi screenshot-nya tidak ada.

### Catatan lingkungan

- Chromium Playwright di WSL tanpa root kekurangan beberapa library. Gunakan cara di catatan
  "render PNG/PDF tanpa root" (`apt-get download` + `LD_LIBRARY_PATH`). Tidak ada font emoji, jadi
  ikon status di template memakai SVG inline, bukan emoji.
- SSH ke Hostinger memakan ±25 s per koneksi. Karena itu semua file `.sql` dijalankan dalam **satu**
  sesi SSH, dengan penanda pemisah antar-hasil, bukan satu koneksi per cek.
- URL FE, API, dan WP dibaca dari config, tidak di-hardcode.

## 10. Penanganan error

| Kejadian | Akibat |
|---|---|
| `.env.maintenance` tidak lengkap | `jalankan` berhenti sebelum menyentuh apa pun, dan mencetak kunci yang hilang |
| SSH gagal (misalnya WARP masih menyala) | semua item SQL/log ⏸ dengan pesan "SSH ke Hostinger gagal — matikan WARP"; item browser tetap jalan |
| Satu item melempar exception atau timeout | item itu ⏸, pesan error masuk ke `teknis`, item lain tetap jalan |
| Pengaman target gagal | item itu ⏸, alur tulis berikutnya dilewati |
| Pembatalan janji uji gagal | B4 ❌, ID janji tercetak di tindak lanjut |

## 11. Pengujian

- `verdict.ts` diuji unit untuk semua kombinasi aturan §4, termasuk "kritis ⏸ → Aman dengan
  catatan" dan "satu kritis ❌ → Tidak aman".
- `render.ts` diuji dengan `hasil.json` + `manual.yaml` fixture: PDF terbentuk, dan render menolak
  bila kesimpulan kosong.
- Setiap parser hasil SQL diuji dengan keluaran mysql `--batch` fixture.
- Alur Playwright tidak diuji di CI. Validasinya adalah run nyata pertama di prod setelah setup
  §6, yang diawasi manusia baris demi baris.
- `jalankan --kering` menjalankan semua item baca, tetapi melewati semua aksi tulis (B1, B4, B5, P1, P4)
  dan memberi status ⏸ dengan keterangan "mode kering". Mode ini dipakai untuk mencoba script
  tanpa membuat janji.

## 12. Fase

| Fase | Isi | Hasil |
|---|---|---|
| 0 | Setup data uji §6 (dengan izin); ganti password 115; buat user MySQL read-only; template laporan HTML yang diisi manual | laporan Senin pertama sudah bisa dibuat manual |
| 1 | `.gitignore` untuk `.env.maintenance` dan `laporan-maintenance/`; `kontrak`, `verdict`, `runner`, `ssh-sql`, `ssh-file`; item J1–J4, D1–D4, S1–S3, P3, G1, A3; semua item browser sementara diperlakukan manual; `render.ts` + PDF | sebagian besar item otomatis |
| 2 | `browser.ts` + item A1, A2, B1, B3–B5, P1, P2, P4, G3 | seluruh item otomatis terpenuhi |
| 3 | (digabung ke Fase 1) | — |

## 13. Masih terbuka

- Log error FE Laravel (untuk S2) belum jelas bisa dibaca dari mana. Sampai jelas, S2 hanya
  mencakup API dan WP, dan keterbatasan ini dicatat di detail teknis S2.
- Versi plugin yang diharapkan untuk A3 disimpan di config, dan perlu diperbarui setiap rilis plugin.
- Biaya mingguan: Rp 10.000 per run, ditambah potongan Xendit yang mungkin tidak ikut kembali saat
  refund.

## 14. Revisi

- 2026-12-02 (saat menyusun rencana): approval ternyata hanya untuk booking lunas, jadi pemilik
  proyek memilih **bayar sungguhan**; ditambah P4 dan P5. D4 ditambah. Kriteria J1–J4, P3, D3,
  S1–S3 dipertajam ke tabel dan berkas nyata. Total item menjadi **28**.
- 2026-12-03 (keputusan pemilik proyek), tiga hal:
  1. J2 menjadi **catatan** bila keempat hook tidak punya satu pun `complete` dalam 7 hari
     (gejala persis bug Juli–September; bisa wajar bila memang sepi).
  2. Cek SQL memakai kredensial WordPress lewat `buat-cnf.sh`, bukan user MySQL SELECT-only
     seperti di §7. Pengamannya: `SET SESSION TRANSACTION READ ONLY` dan kueri yang hanya SELECT.
     Ini menyimpang dari §7 atas keputusan pemilik proyek.
  3. G1 tetap menghitung semua koneksi, termasuk psikolog uji 120, walau bisa berstatus catatan
     tiap minggu bila aplikasi Google masih mode Testing.
- 2026-12-04 (setelah run produksi pertama): D1 dibatasi ke janji 90 hari terakhir atas keputusan pemilik proyek. Run pertama menemukan 274 janji pending yang sudah lewat, 264 di antaranya lebih tua dari 90 hari (2023–2025); tanpa batas ini D1 berstatus catatan setiap minggu dan masalah baru tenggelam.
