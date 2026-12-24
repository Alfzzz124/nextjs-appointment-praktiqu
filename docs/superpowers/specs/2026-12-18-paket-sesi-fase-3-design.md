# Paket sesi — fase 3: alat staf, kedaluwarsa, dan refund

Lanjutan dari `docs/superpowers/specs/2026-12-08-paket-sesi-design.md`, yang tetap berlaku kecuali disebut lain di sini. Fase 1 (paket di dasbor) dan fase 2 (klien membeli dan menjadwalkan) sudah live sejak 2026-12-10.

## Masalah

Klien sudah bisa membeli dan menjadwalkan paket. Staf masih belum punya alat untuk:

1. **Melihat pembelian paket.** Belum ada daftar siapa membeli apa, sisa kuotanya, dan sesi-sesinya.
2. **Mengurus uang yang harus dikembalikan.** Fase 2 sudah mengisi `package_purchases.refundAmount` untuk pembayaran yang masuk setelah pembelian batal, tapi tidak ada layar yang menampilkannya.
3. **Menjadwalkan sesi paket untuk klien** dari Janji Manual.
4. **Menjalankan masa berlaku.** Pembelian tidak pernah menjadi `expired` atau `completed`, dan pengingat tidak terkirim.

## Keputusan

| # | Pertanyaan | Keputusan |
|---|---|---|
| 1 | Kirim ulang tautan | Mengirim ulang email konfirmasi berisi **tautan yang sama**. Tautan tetap tidak bisa dicabut, sesuai keputusan fase 2. Ini **menggantikan** spec awal ("token baru, yang lama tidak berlaku"). Tautan yang bocor hanya bisa dimatikan dengan membatalkan pembeliannya |
| 2 | Siapa boleh membatalkan pembelian berrefund dan menandai refund selesai | Admin klinik dan super admin. Psikolog dan resepsionis hanya bisa melihat dan mengirim ulang tautan |
| 3 | Di mana kedaluwarsa, pengingat, dan `completed` dijalankan | Di cron rekonsiliasi per jam yang sudah ada, bukan job harian baru. Ini **menggantikan** spec awal §4 dan §Rilis butir 5. Tidak ada cron atau skrip baru di hPanel |
| 4 | Janji Manual dari kuota | Langsung BOOKED, tanpa pembayaran dan tanpa persetujuan psikolog. Sesi dicatat dengan `origin = 'staff'`. Aturan slot sama dengan Janji Manual sekarang, termasuk "di luar jadwal", dengan tanggal ≤ masa berlaku |

## 1. Data

SQL manual baru `prisma/manual/2026-12-18-paket-sesi-fase-3.sql`. Semua kolom tambahan masuk ke `package_purchases`:

| Kolom | Tipe | Arti |
|---|---|---|
| `refundStatus` | varchar(10) NOT NULL DEFAULT 'NONE' | `NONE`, `NEEDED`, atau `DONE` |
| `refundNote` | varchar(500) NULL | Catatan admin saat menutup refund |
| `refundedAt` | datetime(3) NULL | Kapan refund ditandai selesai |
| `refundClosedBy` | bigint unsigned NULL | wp user id admin yang menutupnya |
| `reminder14SentAt` | datetime(3) NULL | Pengingat H-14 terkirim |
| `reminder3SentAt` | datetime(3) NULL | Pengingat H-3 terkirim |

Ditambah indeks `(refundStatus)`.

**Backfill dalam SQL yang sama:** `UPDATE package_purchases SET refundStatus = 'NEEDED' WHERE refundAmount > 0 AND refundStatus = 'NONE'`. Syarat `> 0` membuatnya aman diulang: batal staf tanpa refund menulis `refundAmount = 0` dengan status `NONE`, dan `DONE` tidak tersentuh. Berkas SQL-nya sendiri dijalankan sekali: `ALTER` yang diulang gagal di kolom ganda.

**Penanda refund:** `markRefundOwed` (fase 2) kini mengisi `refundAmount` dan `refundStatus = 'NEEDED'` sekaligus. Kondisinya tetap hanya sekali, yaitu saat `refundAmount` masih NULL.

**Urutan rilis:** SQL harus dijalankan sebelum BE fase 3. Prisma membaca semua kolom model, jadi BE baru yang mendahului SQL akan menggagalkan setiap query pembelian.

## 2. API staf (BE)

Semua route memakai `withAuth`. Cakupannya sama dengan layanan (`readScopeFor` dan `canEdit` dari service-catalog/scope):
- super melihat semua;
- admin melihat kliniknya;
- psikolog hanya pembelian miliknya;
- pemilik klinik mengikuti OWNER_ROUTES.

Route-route berikut ditambahkan ke OWNER_ROUTES, seperti route paket fase 1.

- `GET /api/v1/package-purchases`
  - **Filter:** `doctorId`, `status` (`pending_payment`, `active`, `expired`, `completed`, `cancelled`), `refund=needed`, `patientId`, dan `q` (nama atau email klien).
  - **Halaman:** `page` dan `perPage` ≤ 50.
  - **Tiap baris:** id, pembeli (nama, email, HP), nama paket, psikolog, klinik, status, `purchasedAt`, `expiresAt`, harga dan mata uang, sisa kuota per item (`{serviceName, quantity, used, remaining}`), `refundStatus`, dan `refundAmount`.
- `GET /api/v1/package-purchases/:id` berisi semua data baris, ditambah:
  - daftar sesi: tanggal, jam, layanan, status janji, status kuota, asal, dan nilai alokasi;
  - info refund: catatan, waktu, dan penutupnya.
- `POST /api/v1/package-purchases/:id/resend-link`
  - Hanya untuk pembelian `active`. Selain itu 409 `purchase_not_active`.
  - Mengirim ulang email konfirmasi (fungsi email fase 2) ke email klien.
  - Rate limit: 3 kali per pembelian per jam (429).
  - Dicatat di audit log.
- `POST /api/v1/package-purchases/:id/cancel` `{ reason }` (admin dan super saja; peran lain 403):
  - **`pending_payment`:** pembelian dibatalkan lewat jalur batal-tak-dibayar fase 2. Janji PENDING dilepas dan tidak ada refund.
  - **`active`:**
    1. Sesi `scheduled` yang jam mulainya masih di depan dibatalkan lewat `cancelPackageAppointment` dan menjadi `returned`.
    2. Pembelian menjadi `cancelled` dengan `cancelReason = 'staff'`.
    3. `refundAmount` = harga − Σ `amount` sesi `consumed`. Untuk USD, dihitung dalam sen lalu dikonversi seperti alokasi.
    4. `refundStatus` menjadi `NEEDED` bila jumlahnya > 0.
    5. Sesi `scheduled` yang jam mulainya sudah lewat (sedang berlangsung atau belum di-check-out) dibiarkan, lalu diselesaikan rekonsiliasi seperti biasa.
  - **`expired`, `completed`, atau `cancelled`:** 409 `purchase_not_cancellable`.
  - Semuanya dalam urutan aman: kunci baris pembelian, ubah status, lalu batalkan janji satu per satu. Satu janji yang gagal dibatalkan dicatat, dan kegagalan itu tidak membatalkan pembatalan pembelian, karena rekonsiliasi menyapu sesi dari pembelian `cancelled` (fase 2).
  - Dicatat di audit log.
- `POST /api/v1/package-purchases/:id/refund-done` `{ note }` (admin dan super saja):
  - Hanya kalau `refundStatus = 'NEEDED'`. Selain itu 409 `refund_not_needed`.
  - Mengisi `DONE`, `refundNote`, `refundedAt`, dan `refundClosedBy`.
  - Dicatat di audit log.
- `GET /api/v1/patients/:patientId/package-quota`
  - Pembelian `active` milik klien itu, dalam cakupan staf, yang punya sisa kuota > 0, beserta item dan sisanya.
  - Dipakai Janji Manual.
- `POST /api/v1/package-purchases/:id/sessions` `{ purchaseItemId, date, startTime, outsideSchedule? }`:
  - Hanya untuk `active`. Item harus milik pembelian itu dan layanannya masih tersedia (422 `service_unavailable`). Tanggal ≤ `lastSchedulableDate` (422 `beyond_validity`).
  - **Slot:** tanpa `outsideSchedule`, diperiksa seperti Janji Manual. Dengan `outsideSchedule`, berlaku aturan Janji Manual di luar jadwal: harus di masa depan dan tidak bentrok dengan janji psikolog.
  - **Pembuatan:**
    1. Janji dibuat lewat plugin.
    2. Kuota dicatat dengan `recordSession` (kunci `FOR UPDATE`, `origin = 'staff'`).
    3. Janji di-set BOOKED dengan data pembayaran paket.
  - Kalau `recordSession` menolak atau gagal, janjinya dibatalkan lagi dan respons 409 `quota_exhausted` atau 5xx.
  - Memakai Idempotency-Key, seperti Janji Manual.

## 3. Rekonsiliasi per jam: tiga tugas baru

Semuanya berjalan di dalam kunci lease yang sudah ada, dengan batch terbatas, dan kegagalan per item hanya dicatat.

1. **Kedaluwarsa.** Pembelian `active` dengan `expiresAt` < sekarang menjadi `expired`.
   - Sisa kuota hangus. Tidak ada refund, sesuai keputusan 8 spec awal.
   - Sesi yang masih `scheduled` tetap diselesaikan oleh langkah rekonsiliasi yang ada. Tanggalnya dibatasi ≤ masa berlaku, jadi semuanya sudah lewat.
2. **Pengingat.** Untuk pembelian `active` yang `expiresAt`-nya ≤ sekarang + 14 hari, sisa kuotanya > 0, dan `reminder14SentAt` masih NULL, kirim email pengingat lalu isi kolom itu. Hal yang sama berlaku untuk 3 hari dengan `reminder3SentAt`.
   - Kalau keduanya jatuh tempo bersamaan (misalnya masa berlaku pendek), hanya H-3 yang dikirim, dan keduanya ditandai.
   - Email: "Paket Anda berlaku sampai <tanggal>; sisa N sesi", ditambah tautan penjadwalan. Templatnya sama gaya dengan email konfirmasi fase 2.
   - Kolom diisi **setelah** kirim berhasil. Kalau gagal, dicoba lagi jam berikutnya.
3. **Selesai.** Pembelian `active` yang setiap itemnya punya sesi `consumed` sebanyak `quantity` menjadi `completed`.

Hasil rekonsiliasi bertambah tiga angka: `expired`, `remindersSent`, dan `completed`.

## 4. FE

**Menu "Paket Klien"** di dasbor (Laravel), terlihat oleh peran yang bisa melihat tab Paket fase 1:
- **Tabel:**
  - kolom pembeli, paket, psikolog, sisa kuota ("3 dari 4"), "Berlaku sampai", status, dan lencana "Refund perlu diproses";
  - filter psikolog (untuk admin dan super), status, refund, dan pencarian;
  - halaman 50 baris.
- **Rincian** (laci atau modal):
  - item dan sisa kuotanya;
  - daftar sesi;
  - info refund;
  - tombol:
    - **Kirim ulang tautan**, dengan konfirmasi;
    - **Batalkan pembelian** (admin dan super), dengan dialog yang menampilkan jumlah refund yang akan ditandai dan isian alasan;
    - **Tandai refund selesai** (admin dan super), dengan isian catatan.

**Janji Manual:**
- Setelah klien dipilih, FE memanggil `package-quota`. Kalau ada hasil, muncul pilihan **"Pakai kuota paket"**.
- Staf memilih pembelian dan layanannya. Layanan dan psikolog dikunci sesuai item, dan durasinya mengikuti item.
- Pemilih slot yang sudah ada dipakai, termasuk "Jam lain / di luar jadwal", dengan tanggal dibatasi masa berlaku.
- Ringkasan menampilkan "Lunas via paket" dan tidak ada langkah tagihan atau bayar.
- Kalau `package-quota` gagal, Janji Manual berjalan seperti biasa tanpa pilihan itu.

## 5. Tunggakan dari fase 2

1. **Inisiasi pembayaran ganda.**
   - `initiatePackagePayment` mengunci baris pembelian (`SELECT … FOR UPDATE`) sebelum memeriksa order yang ada.
   - Dua permintaan bersamaan tidak lagi membuat dua order WooCommerce. Yang kalah mendapat 409 `payment_already_initiated`.
   - Order WooCommerce tetap dibuat di luar transaksi. Di dalam transaksi hanya ada klaim baris `payment_orders` berstatus pending, dengan pola yang sama seperti klaim kunci idempotensi.
2. **Selisih pembulatan alokasi.** `sessionAmount` memberi `allocatedLast` hanya pada sesi ke-`quantity` yang **tidak `returned`** dari item terakhir, bukan pada setiap sesi yang datang setelah sesi `returned`. Jumlah alokasi sesi `consumed` dan `scheduled` dari satu pembelian tidak pernah melebihi harga. Ini dikunci dengan tes properti.
3. **Umur token pembayaran `pt`.**
   - `signPackagePaymentToken` menyertakan waktu terbit. Token yang lebih tua dari 7 hari ditolak oleh `payment-status` dengan 410 `payment_token_expired`.
   - Halaman kembali FE untuk kasus itu menampilkan "Tautan ini sudah kedaluwarsa; cek email Anda untuk tautan paket".
   - Token lama tanpa waktu terbit (terbit sebelum fase 3) diterima sampai batas tanggal tetap `LEGACY_PAY_TOKEN_UNTIL = 2027-01-15T00:00:00Z` (konstanta di `policy.ts`), lalu ditolak dengan 410 yang sama.
4. **Batal lewat tautan pada pembelian `expired` atau `completed`** ditolak dengan 409 `purchase_not_active`. Dalam praktiknya tidak pernah ada sesi masa depan di sana, jadi ini hanya merapikan aturan.

## 5b. Nomor register untuk sesi paket

Ditemukan saat merencanakan fase 3.

**Masalahnya:**
- FE menerbitkan nomor register (tabel lokal `patient_registers`) dari token janji temu (`signAppointmentToken`) yang dikembalikan BE saat janji dibuat.
- Nomor itu dipakai psikolog untuk mengunggah hasil (`PatientResultUploadController` menyaring register per psikolog), dan dipakai klien untuk melihat sesi di portal PIN.
- Jalur paket fase 2 (checkout dan tautan) tidak pernah mengembalikan token itu, jadi **tidak ada sesi paket yang bisa diunggah hasilnya**.

**Perbaikannya:**
- **BE mengembalikan `appointmentToken` per sesi yang baru dibuat** di tiga tempat:
  1. respons checkout (`POST /public/package-purchases`), untuk tiap sesi awal;
  2. respons penjadwalan lewat tautan (`POST …/by-token/{token}/sessions`);
  3. respons Janji Manual dari kuota (`POST /package-purchases/:id/sessions`).
- **FE menerbitkan register untuk tiap token** dengan pola `BookingController::issueRegister` dan `ManualAppointmentController::terbitkanRegister`:
  - `price` diisi null;
  - register yang sudah ada untuk token yang sama dipakai ulang;
  - kegagalan membuat register hanya dicatat dan tidak menggagalkan respons.
- **Nomor register tidak ditampilkan di layar paket.** Klien melihat sesinya di portal PIN lewat email yang sama.
- **Sesi paket yang sudah ada sebelum fase 3 tidak di-backfill.** Kalau perlu, staf membuatnya lewat jalur lama.
- **`POST /package-purchases/:id/sessions` juga menerima `notes`** (opsional, ≤ 1000 karakter, sama dengan Janji Manual), yang diteruskan ke catatan janji.

## 6. Kasus tepi

- **Admin membatalkan pembelian saat klien sedang menjadwalkan lewat tautan.** Kunci baris pembelian membuat salah satunya menang:
  - kalau pembatalan menang, penjadwalan mendapat 409 `purchase_not_active` dan janji barunya dibatalkan lagi;
  - kalau penjadwalan menang, sesinya ikut dibatalkan oleh pembatalan.
- **Refund pada pembelian USD:** `refundAmount` disimpan dalam USD, sesuai mata uang pembelian, dan ditampilkan dengan "$".
- **Pembelian `cancelled` karena dibayar terlambat (fase 2):** muncul di filter refund sebagai `NEEDED` dari backfill.
- **Klien punya dua paket aktif dari psikolog yang sama:** Janji Manual menampilkan keduanya. Staf memilih salah satu; yang kedaluwarsa paling dulu tampil di atas.
- **Pengingat untuk pembelian tanpa masa berlaku** (`expiresAt` NULL): tidak pernah dikirim, dan pembelian itu tidak pernah menjadi `expired`.

## 7. Pengujian

- **BE, unit:**
  - hitung refund, IDR dan USD;
  - jatuh tempo pengingat, termasuk H-14 dan H-3 bersamaan;
  - aturan `completed`;
  - alokasi tanpa selisih (tes properti);
  - umur token `pt`.
- **BE, service bermock:**
  - batal pembelian (`pending_payment`, `active` dengan sesi lewat dan sesi akan datang, gagal batal satu janji);
  - refund-done;
  - resend-link, termasuk rate limit;
  - Janji Manual dari kuota: sukses, kuota habis, layanan nonaktif, di luar jadwal;
  - tiga tugas rekonsiliasi.
- **BE, integrasi (MySQL uji):**
  - SQL fase 3 dan backfill;
  - query daftar dan filter beserta cakupannya;
  - dua inisiasi pembayaran bersamaan menghasilkan satu order;
  - admin membatalkan berbarengan dengan penjadwalan.
- **BE, route:** cakupan dan peran (psikolog tidak bisa membatalkan, admin klinik lain mendapat 404), dan OWNER_ROUTES.
- **FE:**
  - PHPUnit untuk controller Paket Klien dan Janji Manual kuota;
  - tes JS untuk logika menu dan pilihan kuota;
  - smoke test di browser dengan backend tiruan.

## Rilis

1. Jalankan SQL fase 3 di prod, lalu periksa keenam kolom dan hasil backfill.
2. Merge BE, lalu pastikan build Hostinger benar-benar jalan.
3. Merge FE.

Tidak ada rilis plugin dan tidak ada cron baru: cron rekonsiliasi per jam yang sudah terpasang ikut menjalankan tugas barunya.

## Di luar cakupan

- Tautan yang bisa dicabut atau diganti (keputusan 1).
- Refund otomatis lewat Xendit atau PayPal. Refund tetap diproses manual oleh admin.
- Memperpanjang masa berlaku, memindahkan paket ke klien lain, dan penjualan offline (spec awal).
- Paket untuk sesi grup.
