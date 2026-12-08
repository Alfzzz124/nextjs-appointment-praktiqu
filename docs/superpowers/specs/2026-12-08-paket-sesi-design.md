# Paket sesi

**Tanggal:** 2026-12-08
**Status:** disetujui bagian per bagian (user, 2026-12-08). Menunggu tinjauan spec tertulis.
**Membangun di atas:** `2026-10-06-international-clinic-payment-design.md` (pembayaran WooCommerce/Xendit/PayPal),
`2026-10-19-approval-psikolog-design.md` (persetujuan psikolog), `2026-11-05-opsi-durasi-layanan-design.md`,
`2026-12-07-keterangan-program-design.md` (aturan teks keterangan)
**Cabang:** `feat/paket-sesi` (BE) + cabang bernama sama di FE; plugin `praktiqu-endpoint` 1.10.0 untuk fase 2

## Masalah

Backlog dari klien: psikolog ingin menjual **paket**, misalnya "Paket Terapi 4 Sesi" atau
"1× Tes Psikologi + 3× Konseling", dengan satu harga. Saat ini satu booking = satu janji =
satu slot = satu pembayaran. Tidak ada cara menjual beberapa sesi sekaligus, menyimpan sisa
kuota, atau menjadwalkan sesi berikutnya tanpa membayar lagi.

Paket dibuat dulu oleh psikolog atau admin, lalu ditawarkan ke klien dalam tampilan khusus.
Klien tidak merakit paket sendiri dari beberapa layanan.

Catatan dari kode: di WooCommerce tidak ada "produk" yang terhubung ke layanan. Produk dibuat
sekali pakai per order (`add_product_line` di plugin), dan `product_id` di `extra` mapping
hanya sisa integrasi lama. Karena itu paket menjadi entitas tersendiri di tabel aplikasi kita.

## Keputusan

| # | Pertanyaan | Keputusan |
|---|---|---|
| 1 | Siapa yang menyusun paket | Psikolog atau admin, di dasbor. Klien hanya memilih paket yang sudah ada |
| 2 | Isi paket | Satu atau beberapa layanan (baris `wp_kc_service_doctor_mapping`) dengan jumlah sesi masing-masing |
| 3 | Lingkup | Satu paket = satu psikolog di satu klinik |
| 4 | Penyimpanan | Tabel aplikasi baru, dibuat lewat SQL manual (tidak pernah `db push`/`migrate`) |
| 5 | Pembayaran | WooCommerce seperti booking biasa, satu baris order bernama paket |
| 6 | Penjadwalan | Opsi C: saat membeli, klien boleh menjadwalkan sebagian, semua, atau tidak sama sekali. Sisanya lewat tautan di email |
| 7 | Sesi dibatalkan | Sebelum batas waktu → kuota kembali. Sesudahnya, atau tidak datang → kuota terpakai |
| 8 | Masa berlaku | Dihitung sejak lunas; semua sesi harus berlangsung sebelum kedaluwarsa; sisa kuota hangus; pengingat email; boleh kosong (tanpa batas) |
| 9 | Persetujuan psikolog | Per sesi. Pembelian tidak perlu disetujui. Sesi ditolak → kuota kembali, tanpa refund |
| 10 | Tagihan dan laporan | Harga paket dialokasikan ke tiap sesi sebanding harga normalnya. Sesi ditandai "lunas via paket" |
| 11 | Peran staf | Bisa menjadwalkan dari kuota paket (Janji Manual). Pembelian hanya online |
| 12 | Kapan slot jadwal awal ditahan | Janji dibuat PENDING saat checkout, seperti booking biasa; batal otomatis kalau tak dibayar |

**Batas waktu pembatalan** (keputusan 7): **24 jam sebelum jam mulai sesi**, dalam satu konstanta
`PACKAGE_CANCEL_CUTOFF_MINUTES = 1440` di `src/services/packages/policy.ts`. Pembatalan publik
biasa hari ini tidak punya batas waktu sama sekali, jadi aturan ini khusus paket.

## 1. Data

Tabel aplikasi, model Prisma ditambahkan ke `prisma/schema.prisma`, dan tabelnya dibuat oleh
`prisma/manual/2026-12-08-paket-sesi.sql`. Id memakai `cuid` (string), sama seperti
`payment_orders`. Id KiviCare/WP (dokter, klinik, pasien, mapping, janji) disimpan sebagai
`BIGINT`. Uang rupiah disimpan sebagai `INT`, dolar sebagai `DECIMAL(10,2)`. Semua tabel baru
dibuat dengan `ENGINE=InnoDB` eksplisit, karena penguncian kuota (di bawah) bergantung padanya.

**`service_packages`**: definisi paket.
- `id`, `doctor_id`, `clinic_id`, `name` (2–150), `description` (teks polos, aturan sama dengan
  keterangan program: 200 kata / 2.000 karakter setelah dinormalisasi)
- `price` (rupiah), `price_usd` (nullable; hanya untuk klinik internasional berkurs)
- `validity_days` (nullable = tidak kedaluwarsa; 1–730)
- `is_active`, `is_public`, `created_by` (wp user id), `created_at`, `updated_at`
- Indeks `(doctor_id, clinic_id)`.

**`service_package_items`**: isi paket.
- `id`, `package_id` (FK), `mapping_id` (baris `wp_kc_service_doctor_mapping`), `quantity` (1–20), `sort_order`
- Unik `(package_id, mapping_id)`.

**`package_purchases`**: satu pembelian.
- `id`, `package_id`, `patient_id`, `doctor_id`, `clinic_id`
- `status`: `pending_payment` | `active` | `completed` | `expired` | `cancelled`
- Salinan saat dibeli: `package_name`, `price`, `price_usd`, `currency` (`IDR`|`USD`), `validity_days`
- `purchased_at` (diisi saat lunas), `expires_at` (nullable), `cancelled_at`, `cancel_reason`
- `schedule_token_hash` (sha256 dari token; unik), `refund_amount` (nullable, diisi saat staf membatalkan)
- `created_at`, `updated_at`. Indeks `(patient_id)`, `(doctor_id, status)`, `(status, expires_at)`.

**`package_purchase_items`**: salinan isi paket per pembelian.
- `id`, `purchase_id`, `mapping_id`, `service_id` (id katalog yang dipakai booking), `service_name`,
  `duration_minutes`, `quantity`, `normal_price` (harga normal per sesi saat dibeli),
  `allocated_amount` (nilai per sesi), `allocated_last` (nilai sesi terakhir, menampung selisih pembulatan)

**`package_purchase_sessions`**: janji yang memakai kuota.
- `id`, `purchase_item_id`, `appointment_id` (unik), `status`: `scheduled` | `consumed` | `returned`
- `amount` (nilai alokasi yang melekat pada sesi ini), `origin`: `checkout` | `link` | `staff`
- `resolved_at`, `created_at`.

**`payment_orders`**: kolom baru `package_purchase_id` (nullable, berindeks). `source` mendapat
nilai baru `'package'`.

Satu janji berstatus "lunas via paket" kalau ada baris `package_purchase_sessions` untuk
`appointment_id`-nya. Tidak ada kolom tambahan di tabel KiviCare.

### Sisa kuota dan alokasi

- **Sisa per item** = `quantity` − jumlah sesi `scheduled` − jumlah sesi `consumed`.
- **Alokasi** (saat pembelian dibuat). Harga normal item = `charges` mapping saat itu (atau
  `priceUsd` untuk klinik dolar). Faktor = harga paket ÷ total harga normal (Σ harga normal ×
  jumlah). Nilai per sesi = `floor(harga normal × faktor)`, dalam rupiah atau sen. Seluruh
  selisih pembulatan ditaruh di `allocated_last` pada item terakhir, supaya jumlah semua sesi
  **persis** sama dengan harga paket. Total harga normal = 0 (semua layanan gratis) → alokasi
  dibagi rata per sesi.
- **Jaga kuota bersamaan:** setiap penulisan sesi (checkout, tautan, staf) berjalan dalam
  transaksi yang mengunci baris pembelian (`SELECT … FOR UPDATE`), menghitung sisa, lalu
  menyisipkan baris sesi. Tabel aplikasi kita InnoDB, jadi kuncinya bekerja. Janji KiviCare
  dibuat lewat plugin *sebelum* transaksi. Kalau transaksi menolak karena kuota habis, janji
  itu dibatalkan lagi.

## 2. Membuat paket (staf)

**API** `/api/v1/service-packages`, cakupan sama dengan `/api/v1/services` (`ServiceScope`):
psikolog hanya paket miliknya, admin klinik hanya kliniknya, super admin semua.

- `GET` (daftar, filter `doctorId`, `clinicId`, `includeInactive`), `GET /{id}`, `POST`, `PUT /{id}`, `DELETE /{id}`.
- **Validasi** (422 dengan pesan Indonesia):
  - 1–10 item; tiap item 1–20 sesi; total sesi ≤ 20.
  - Setiap `mappingId` harus milik psikolog dan klinik paket, aktif, dan bukan opsi durasi
    yang sudah dihapus. Layanan yang **tidak publik boleh** dipakai (layanan khusus paket).
    Opsi durasi yang hidup boleh dipakai.
  - Harga mengikuti aturan mata uang layanan (`priceWrite` di `service-catalog/service.ts`):
    rupiah, atau `priceUsd` untuk klinik internasional berkurs. Keduanya sekaligus ditolak.
  - `validityDays` 1–730 atau `null`. `description` memakai `descriptionSchema`.
- **Hapus:** paket yang belum pernah dibeli dihapus permanen. Yang sudah pernah dibeli tidak
  bisa dihapus (409 `package_has_purchases`); cukup dinonaktifkan.
- **Ubah:** hanya berlaku untuk pembelian berikutnya. Pembelian lama memakai salinannya sendiri.

**FE dasbor:** tab **Paket** di halaman Services.
- **Kartu paket:** nama, isi ("1× Tes Psikologi · 3× Konseling Individu"), harga, "hemat Rp…",
  masa berlaku, status aktif/publik, tombol Ubah dan Hapus/Nonaktifkan.
- **Form:** nama, baris isi (pilih layanan dari layanan psikolog itu di klinik itu + jumlah,
  "+ Tambah layanan"), harga dengan pratinjau "Harga normal Rp1.575.000 · klien hemat Rp75.000",
  masa berlaku (hari, boleh kosong), keterangan dengan penghitung kata, aktif, tampil di
  halaman booking. Admin memilih psikolog dulu; psikolog langsung memakai dirinya sendiri.
  Kalau paket sudah pernah dibeli, form menampilkan "Perubahan hanya berlaku untuk pembelian berikutnya".

## 3. Menampilkan dan membeli (klien)

**API publik** `GET /api/v1/public/professionals/{id}/packages?clinicId=` → paket yang aktif dan
publik. Isinya: isi paket (nama layanan, durasi, jumlah), `price`, tampilan USD dan
`paymentMethods` (dihitung sama seperti layanan), `normalPrice`, `savings`, `validityDays`,
`description`. Paket disembunyikan kalau salah satu layanan di dalamnya nonaktif atau sudah dihapus.

**FE halaman booking:**
- **Grup "Paket"** muncul paling atas di langkah Pilih Layanan, hanya kalau psikolog punya paket.
  Kartunya: badge "Paket · 4 sesi", harga, harga normal dicoret, "Hemat Rp…", "Berlaku 90 hari",
  dan "Selengkapnya" (pop-up yang sama dengan keterangan program, ditambah daftar isi).
- Memilih kartu paket membuka **wizard paket**: Pilih paket → **Atur jadwal** → Data diri →
  Detail keluhan → Ringkasan → Bayar.
- **Atur jadwal:** satu baris per sesi ("Tes Psikologi · sesi 1", "Konseling Individu · sesi 1, 2, 3").
  Bawaannya "Atur nanti"; tiap baris bisa diisi tanggal dan jam lewat pemilih slot yang sudah
  ada (durasi mengikuti layanannya). Jadwal yang sudah dipilih di baris lain tidak ditawarkan
  lagi. Batas tanggal = yang lebih awal antara batas hari booking klinik dan hari ini + masa berlaku.
- **Ringkasan** menyebut sesi terjadwal dan "N sesi bisa dijadwalkan nanti lewat tautan yang
  kami kirim ke email Anda".

**`POST /api/v1/public/package-purchases`** (`Idempotency-Key` seperti booking publik). Badan:
`packageId`, `clinicId`, data klien (sama dengan booking publik), keluhan, `locale`, dan
`sessions: [{ packageItemId, date, startTime }]`.
1. Validasi paket (aktif, publik, klinik cocok), jumlah jadwal per item ≤ kuota, jadwal tidak
   saling bentrok, dan setiap slot lolos pemeriksaan yang **sama** dengan booking publik
   (`isTooSoon`, bentrok janji, Google Calendar sibuk, jeda, batas hari booking) serta ≤ hari ini + masa berlaku.
2. `resolvePatient` (sama dengan booking publik).
3. Buat `package_purchases` (`pending_payment`) + salinan item + alokasi.
4. Buat janji awal lewat plugin, satu per satu, berstatus PENDING. Catat setiap janji ke
   `package_purchase_sessions` (`scheduled`, `origin = checkout`). Kalau satu janji gagal karena
   slot diambil orang lain, janji yang sudah dibuat dibatalkan, pembelian menjadi `cancelled`,
   dan jawabannya 409 `slot_taken` yang menyebut sesi mana (`packageItemId`, `date`, `startTime`).
5. Jadwalkan job batal-tak-dibayar untuk pembelian (TTL sama dengan booking publik, 60 menit).
6. Jawab dengan id pembelian dan token pembayaran bertanda tangan (pola `signAppointmentToken`).

**`POST /api/v1/public/package-purchases/{id}/payment`** (bertoken): satu order WooCommerce,
satu baris bernama paket, `source = 'package'`, meta `praktiqu_package_purchase_id`. Pemilihan
metode dan konversi dolar sama dengan `initiatePublicPayment`. Status pembayaran:
`GET /api/v1/public/package-purchases/{id}/payment-status` (pola `checkPublicPaymentStatus`).
Halaman kembali dari checkout di FE (`booking-kembali`) mengenali pembelian paket dan, setelah
lunas, menampilkan ringkasan paket dengan tombol ke halaman `/paket/<token>`.

**Lunas** (`markPaid` → `applyPaidSideEffectsPackage`), idempoten dan bisa diulang seperti jalur publik:
- Pembelian `active`, `purchased_at = now`, `expires_at = purchased_at + validity_days` (tengah
  malam akhir hari, zona klinik), atau null kalau tanpa batas.
- Setiap janji awal yang masih PENDING diproses dengan jalur yang sama dengan booking lunas:
  ditahan untuk persetujuan (`shouldHoldForApproval`) atau `setAppointmentStatus(BOOKED)` dengan
  data pembayaran order paket, lalu `syncSessionReminders`.
- Kirim **email konfirmasi paket** dengan tautan penjadwalan (bagian 4).
- Uang masuk untuk pembelian yang sudah `cancelled` → refund ditandai (pola `recordPaidAfterCancel`).

**Tidak dibayar:** job membatalkan pembelian (`cancelled`, `cancel_reason = unpaid`) dan semua
janji PENDING-nya, persis seperti `unpaid-booking.ts`. Pembayaran yang sedang berjalan atau
sudah lunas tidak disentuh.

**Plugin 1.10.0:** `is_praktiqu_order` juga menerima meta `praktiqu_package_purchase_id`;
`create_order` menyimpan meta itu dari `input.packagePurchaseId`; payload webhook membawa
`packagePurchaseId`. Tanpa ini webhook pembayaran paket tidak pernah dikirim.

## 4. Tautan penjadwalan, kuota, dan kedaluwarsa

**Tautan:** token acak 32 byte (base64url) dibuat saat pembelian. Yang disimpan hanya sha256-nya.
URL: `<PRAKTIQU_SITE_URL>/paket/<token>`. Tidak perlu login, seperti tautan persetujuan lewat email.

**API bertoken** (`/api/v1/public/package-purchases/by-token/{token}`):
- `GET`: paket, status, `expiresAt`, sisa kuota per item, dan daftar sesi (tanggal, jam,
  layanan, status janji, status persetujuan).
- `POST /sessions` `{ purchaseItemId, date, startTime }`: hanya untuk pembelian `active`.
  Slot diperiksa seperti booking publik, dan tanggal ≤ `expires_at`. Janji dibuat lewat plugin
  lalu diproses seperti janji lunas (persetujuan atau BOOKED dengan data pembayaran paket),
  dan sesi dicatat dalam transaksi berkunci (bagian 1). Kuota habis → 409 `quota_exhausted`.
- `POST /sessions/{appointmentId}/cancel`: hanya kalau sekarang < jam mulai − batas waktu.
  Janji dibatalkan lewat plugin dan sesi menjadi `returned`. Setelah batas waktu → 409
  `past_cancel_cutoff`, dan halaman meminta klien menghubungi klinik.
- Token tidak dikenal, atau pembelian `cancelled`, menghasilkan 404. Pembelian `expired` atau
  `completed` tetap bisa dibaca, tapi tidak bisa menjadwalkan.
- Rate limit sama dengan endpoint publik lain.

**FE halaman `/paket/<token>`:** nama paket, "Berlaku sampai …", sisa kuota per layanan,
daftar sesi, tombol **Jadwalkan sesi** (pilih layanan → pemilih slot → konfirmasi), dan
**Batalkan** pada sesi yang masih sebelum batas waktu.

**Status sesi kuota:**
- `consumed`: janji di-check-out; atau dibatalkan setelah batas waktu; atau tidak di-check-in
  lalu dibatalkan otomatis oleh KiviCare setelah jam sesi lewat.
- `returned`: dibatalkan sebelum batas waktu, atau ditolak psikolog.
- **Diperbarui di jalur kita:** batal publik/tautan, batal staf, tolak persetujuan, check-out.
  Satu fungsi `settlePackageSession(appointmentId, event, at)` dipanggil dari jalur-jalur itu.
- **Rekonsiliasi per jam** (cron) menangkap perubahan dari luar API kita, misalnya dari WP admin:
  sesi `scheduled` yang janjinya sudah CANCELLED → `returned` kalau terdeteksi sebelum batas
  waktu, selain itu `consumed`; yang sudah CHECK_OUT → `consumed`.
- **Fitur refund-saat-batal mengecualikan sesi paket.** Uangnya melekat pada pembelian,
  bukan pada janji. Ini juga berlaku untuk **penolakan persetujuan**: hari ini menolak janji
  lunas menandai refund NEEDED. Untuk sesi paket, penolakan hanya membatalkan janji dan
  mengembalikan kuota.

**Kedaluwarsa (job harian):**
- Pembelian `active` dengan `expires_at` < sekarang → `expired`. Sisa kuota hangus. Sesi yang
  masih `scheduled` tidak mungkin melewati `expires_at` karena tanggalnya dibatasi.
- Email pengingat 14 dan 3 hari sebelum `expires_at`, kalau sisa kuota > 0. Tiap pengingat
  dikirim sekali dan dicatat agar tidak terkirim dua kali.
- Pembelian yang semua kuotanya `consumed` → `completed`.

## 5. Staf, tagihan, dan laporan

**Menu "Paket Klien"** (dasbor; cakupan sama dengan layanan):
- Daftar pembelian dengan filter psikolog dan status. Kolom: pembeli, paket, sisa kuota per
  layanan, masa berlaku, status. Rincian menampilkan semua sesinya.
- **Kirim ulang tautan:** token baru dibuat (yang lama tidak berlaku), lalu email dikirim ke klien.
- **Batalkan pembelian:** semua sesi `scheduled` yang akan datang dibatalkan lewat plugin dan
  menjadi `returned`. `refund_amount` = Σ nilai sesi yang tidak `consumed`. Refund ditandai
  NEEDED dan diproses manual oleh admin, seperti refund lain hari ini.

**Janji Manual:** setelah memilih klien yang punya pembelian `active` dengan sisa kuota, muncul
**"Pakai kuota paket"**. Staf memilih pembelian dan layanannya; janji dibuat langsung BOOKED
tanpa pembayaran, dan dicatat sebagai sesi (`origin = staff`).

**Tagihan:** janji dengan baris sesi paket dianggap **lunas via paket**. Tagihan encounter untuk
janji itu dicatat lunas senilai `amount`. Endpoint pembayaran tagihan menolaknya dengan 409
`paid_by_package`, dan dasbor menampilkan label "Lunas via paket (Rp…)".

**Laporan:** pendapatan sesi paket = `amount` sesinya, bukan harga layanan normal.

## 6. Kasus tepi

- **Layanan dalam paket dinonaktifkan setelah dibeli:** pembelian tetap berlaku, karena memakai
  salinan `service_id` dan durasi. Penjadwalan baru untuk item itu ditolak (422
  `service_unavailable`) sampai layanannya aktif lagi. Staf bisa membatalkan pembelian dengan refund.
- **Harga layanan berubah setelah dibeli:** tidak berpengaruh; alokasi sudah disalin.
- **Klien membeli paket yang sama dua kali:** dua pembelian terpisah, dua tautan.
- **Persetujuan ditolak untuk jadwal awal:** sesi `returned`; pembelian tetap `active`.
- **Dua tab menjadwalkan sesi terakhir bersamaan:** transaksi berkunci membiarkan satu lolos;
  janji yang lain dibatalkan lagi, dan klien mendapat 409 `quota_exhausted`.
- **Klinik internasional:** harga paket dalam USD, alokasi dalam sen, order PayPal/kartu
  memakai satu baris USD bernama paket.

## 7. Fase dan pengujian

**Fase 1: paket di dasbor.** SQL manual (5 tabel + kolom `payment_orders`), model Prisma, API
CRUD, dan tab Paket. Paket belum tampil ke klien.

**Fase 2: klien membeli dan menjadwalkan.** Plugin 1.10.0, API publik paket, wizard, pembayaran,
batal-tak-dibayar, jalur lunas (termasuk persetujuan), email konfirmasi, halaman tautan dan
API-nya, aturan kuota beserta rekonsiliasi per jam, pengecualian refund-saat-batal, tagihan
lunas via paket, dan batas tanggal masa berlaku.

**Fase 3: alat staf dan kedaluwarsa.** Menu Paket Klien (kirim ulang tautan, batalkan dengan
refund), Pakai kuota paket di Janji Manual, job kedaluwarsa, email pengingat, dan status `completed`.

**Pengujian:**
- **BE, unit:** alokasi (pembulatan, IDR/USD, semua gratis), sisa kuota, batas waktu, batas
  tanggal masa berlaku, validasi paket.
- **BE, service bermock:** beli dengan 0/sebagian/semua jadwal, gagal di tengah (slot diambil),
  lunas, tidak dibayar, lunas setelah batal, persetujuan menahan dan menolak, batal sebelum/sesudah
  batas waktu, rekonsiliasi.
- **BE, integrasi (MySQL uji di Docker):** penguncian kuota dengan dua penjadwalan bersamaan,
  dan SQL manual bisa diterapkan.
- **Plugin:** tes PHP untuk `is_praktiqu_order` dan meta paket di order maupun webhook.
- **FE:** PHPUnit dan tes JS untuk form paket, grup Paket, wizard, dan halaman tautan, ditambah
  smoke test di browser.

## Rilis (per fase)

1. Terapkan SQL manual di produksi (fase 1), lalu periksa tabelnya.
2. Fase 2: deploy plugin 1.10.0 lebih dulu, lalu periksa versinya di WP.
3. Merge BE, lalu pastikan build Hostinger benar-benar jalan.
4. Merge FE.
5. Fase 2 dan 3: daftarkan cron rekonsiliasi per jam dan job kedaluwarsa harian (hPanel, pola
   `schedule-conflict-detection`).

Tidak perlu feature flag: selama belum ada paket aktif dan publik, halaman booking tidak berubah.

## Di luar cakupan

- Paket untuk sesi grup.
- Pembelian tunai atau manual oleh staf.
- Memperpanjang masa berlaku, atau memindahkan paket ke klien lain.
- Diskon dan kupon.
- Paket lintas psikolog atau lintas klinik.
