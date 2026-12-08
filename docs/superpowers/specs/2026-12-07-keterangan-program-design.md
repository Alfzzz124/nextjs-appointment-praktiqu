# Keterangan program pada layanan

**Tanggal:** 2026-12-07
**Status:** disetujui bagian per bagian (user, 2026-12-07). Menunggu tinjauan spec tertulis.
**Membangun di atas:** `2026-11-05-opsi-durasi-layanan-design.md`,
`2026-11-18-harga-layanan-dolar-design.md` (pola penyimpanan di `extra`)
**Cabang:** `feat/keterangan-program` di BE (rilis duluan) + cabang bernama sama di FE

## Masalah

Backlog dari klien: klien yang membooking ingin tahu isi sebuah program sebelum memilihnya,
misalnya apa yang terjadi di sesi, untuk siapa, dan apa yang perlu disiapkan. Saat ini kartu
layanan di halaman booking hanya menampilkan nama, harga, dan durasi.

FE **sudah menyiapkan separuh jalurnya**. `BookingApi::mapService` membaca `description` dari
`GET /public/professionals/{id}/services`, dan `booking.blade.php` merender `x.desc` di bawah
nama layanan. Hanya saja backend tidak pernah mengirim field itu, sehingga baris tersebut selalu
kosong. Belum ada tempat menyimpan teksnya dan belum ada form untuk mengisinya.

## Keputusan

| # | Pertanyaan | Keputusan |
|---|---|---|
| 1 | Teks milik siapa | **Per layanan per psikolog**: satu teks per baris `wp_kc_service_doctor_mapping`, sama seperti harga dan durasi |
| 2 | Tampilan di booking | **Cuplikan 2 baris + "Selengkapnya"** yang membuka pop-up berisi teks penuh |
| 3 | Bahasa | **Satu kolom**. Teks tampil apa adanya; hanya label UI yang ikut bahasa halaman |
| 4 | Format | **Teks polos**. Baris baru dipertahankan; tidak ada HTML, Markdown, atau tautan |
| 5 | Penyimpanan | **Kunci baru di `extra` mapping**, tanpa tabel dan tanpa SQL |
| 6 | Siapa yang boleh mengisi | Siapa pun yang sudah boleh mengubah layanan itu, lewat form dan endpoint yang sama |

Alternatif penyimpanan yang ditolak: tabel `service_descriptions` (perlu SQL manual di
produksi karena `migrate` dilarang di DB tunggal, dan teks bisa yatim kalau mapping dihapus
dari WP admin); custom field KiviCare (dirancang untuk pasien dan janji, bukan layanan).

## 1. Data

Kunci `praktiqu_description` di `wp_kc_service_doctor_mapping.extra` (LONGTEXT, JSON),
berisi string.

- Hanya disimpan di mapping **induk**. Baris opsi durasi (60′/90′/120′ dari layanan yang sama,
  ditandai `duration-option-marker.ts`) **tidak** menyimpan salinan. Saat dibaca, mereka
  mewarisi teks induknya. Alasannya: FE menampilkan setiap opsi sebagai kartu terpisah
  ("Konseling Individu (90 menit)"), dan semua kartu itu programnya sama.
- Helper baru `src/repositories/wp/description-marker.ts` mengikuti bentuk
  `usd-price-marker.ts`:
  - `DESCRIPTION_KEY = 'praktiqu_description'`, `DESCRIPTION_MAX_WORDS = 200`,
    `DESCRIPTION_MAX_CHARS = 2000`.
  - `readDescription(extra): string | null` tidak pernah melempar. `extra` yang bukan JSON
    objek, kuncinya tidak ada, nilainya bukan string, atau string kosong, semuanya dibaca
    sebagai `null`.
  - `withDescription(extra, text | null): string` memakai pola **baca-gabung-tulis**. Kunci
    lain (`product_id` warisan, penanda opsi durasi, `praktiqu_price_usd`) dipertahankan utuh.
    `null` menghapus kuncinya. `extra` yang berisi sesuatu tapi bukan objek JSON (komentar di
    `service.ts` menyebut ada baris produksi berisi catatan admin) **tidak dibuang**: isinya
    disimpan utuh sebagai string di kunci `praktiqu_legacy_extra`, lalu keterangannya
    ditambahkan.
  - `normalizeDescription(raw): string` memotong spasi di awal dan akhir, menyeragamkan
    `\r\n` jadi `\n`, dan meringkas 3 baris baru atau lebih menjadi 2 (maksimal satu baris
    kosong di antara paragraf).
  - `countWords(text): number` menghitung potongan tak kosong hasil split pada whitespace.

Batas karakter melengkapi batas kata: 200 "kata" tanpa spasi bisa sangat panjang. Sekitar
2.000 karakter cukup longgar untuk 200 kata Bahasa Indonesia (rata-rata ±7 karakter per kata
termasuk spasi).

## 2. API (BE)

**Tulis: `POST /api/v1/services` dan `PUT /api/v1/services/{id}`**

- Skema di `src/services/service-catalog/validation.ts` menerima
  `description?: string | null`.
- Nilai dinormalisasi dulu, baru divalidasi. Lebih dari 200 kata menghasilkan 422 dengan
  pesan `Keterangan program maksimal 200 kata`. Lebih dari 2.000 karakter menghasilkan 422
  dengan pesan `Keterangan program maksimal 2000 karakter`. Teks **tidak dipotong diam-diam**.
- `""` atau `null` berarti hapus keterangan. Field yang tidak dikirim berarti keterangan tidak
  diubah. Ini penting supaya PUT yang hanya mengubah harga tidak menghapus keterangan.
- Ditulis ke `extra` mapping induk lewat `withDescription`, di jalur tulis yang sama dengan
  harga dolar (`src/services/service-catalog/service.ts`). Kalau target PUT adalah baris opsi
  durasi, tolak dengan 422: keterangan diubah lewat layanan induknya.
- Otorisasi tidak berubah. Siapa pun yang lolos pemeriksaan ubah-layanan yang ada (psikolog
  untuk layanannya sendiri, admin klinik, super admin) boleh menulis keterangan.

**Baca, dasbor: `GET /api/v1/services` dan `GET /api/v1/services/{id}`**

- Tambah `description: string | null` pada setiap baris, supaya form ubah terisi. Nilainya
  dibaca dari baris itu sendiri, jadi baris opsi durasi selalu `null`. Opsi durasi tidak punya
  form ubah sendiri (PUT ke baris opsi sudah ditolak `edit_via_parent`), dan induknya bisa
  berada di halaman lain dari daftar yang berhalaman.

**Baca, publik: `GET /api/v1/public/professionals/{id}/services`**

- Tambah `description: string | null` di `PublicService`
  (`src/services/public/public-catalog.service.ts`), diambil dari mapping baris itu atau dari
  mapping induk untuk opsi durasi. Inilah field yang sudah dibaca FE.
- `listServicesForDoctor` (`src/repositories/wp/services.repo.ts`) sudah memilih `extra`,
  jadi keterangan dibaca tanpa query tambahan. Fungsi itu juga tidak pernah mengembalikan opsi
  durasi tanpa induknya, sehingga teks induk selalu ada di daftar yang sama dan cukup dicari
  lewat id mapping induk.

`docs/api/openapi.yaml` diperbarui untuk ketiga endpoint.

## 3. FE

**Form layanan di dasbor** (`ServiceController` + view form tambah/ubah layanan)

- Textarea "Keterangan program (opsional)", 6 baris, dengan placeholder singkat yang
  mencontohkan isi.
- Penghitung langsung di bawahnya: `124 / 200 kata`, berwarna peringatan di atas 200. Tombol
  simpan mati selama melewati batas.
- `ServiceController::validasi` menolak lebih dari 200 kata atau 2.000 karakter dengan pesan
  yang sama dengan BE. `payload()` meneruskan `description`. Kalau field tidak ada di request,
  ia tidak ikut dikirim.
- Baris opsi durasi tidak pernah sampai ke form karena `DashboardController` sudah
  menyaringnya dari daftar, jadi tidak perlu perlakuan khusus. Keterangan selalu diisi di
  layanan induk.

**Kartu layanan di halaman booking** (`booking.blade.php`)

- `x.desc` yang sudah ada menjadi cuplikan: `-webkit-line-clamp: 2`, dengan
  `white-space: pre-line` supaya baris baru terlihat.
- Tombol "Selengkapnya" muncul hanya kalau `x.desc` tidak kosong, dan letaknya **di luar**
  kartu `role="radio"`: tepat setelah kartu, di dalam pembungkus `.svc-pilihan`, pola yang
  sama dengan grup opsi durasi. Alasannya, anak dari sebuah radio dibaca sebagai
  presentasional oleh pembaca layar, jadi tombol di dalam kartu tidak akan terdengar.
  Karena bukan anak kartu, klik tombol tidak ikut memilih layanan dan `@click` biasa sudah
  cukup (tanpa `.stop`). Diputuskan pengguna pada 2026-12-07 setelah review tugas.
- Pop-up (`role="dialog"`, `aria-modal="true"`, judul = nama layanan) berisi:
  - teks penuh lewat `x-text` dengan `white-space: pre-line`. **Tidak pernah `x-html`**, karena
    teks ini ditulis pengguna dan dibaca publik;
  - tombol utama "Pilih layanan ini", yang memanggil `selectService(x.key)` lalu menutup
    pop-up;
  - tombol "Tutup".
- Tutup juga lewat Esc atau klik di luar. Fokus dipindah ke pop-up saat dibuka dan
  dikembalikan ke kartu asal saat ditutup.
- Label "Selengkapnya", "Pilih layanan ini", dan "Tutup" ditulis langsung dalam Bahasa
  Indonesia, karena halaman booking di FE `main` belum memakai sistem terjemahan (cabang
  `feat/bahasa-*` belum di-merge). Siapa pun yang merge belakangan memindahkan ketiga label
  itu ke `lang/{id,en}`.

Kartu tanpa keterangan tetap persis seperti sekarang.

## 4. Kasus tepi

- **Psikolog membuka layanan yang sama di dua klinik:** dua mapping, dua teks. Form hanya
  mengubah mapping yang sedang diedit; tidak ada salin otomatis (YAGNI).
- **`extra` berisi teks bebas atau JSON yang bukan objek** (misalnya catatan admin, array,
  atau angka): `readDescription` mengembalikan `null`. `withDescription` menyimpan isi lama
  utuh di `praktiqu_legacy_extra`, jadi tidak ada yang hilang. Menghapus keterangan dari baris
  yang memang tidak punya keterangan tidak menulis apa pun, sehingga kolomnya tetap utuh.
- **Keterangan berisi teks mirip HTML** (`<script>`): disimpan apa adanya dan ditampilkan
  sebagai teks oleh `x-text` dan oleh escaping Blade di dasbor. Tidak ada sanitasi di BE
  karena tidak ada jalur yang merender HTML.
- **Widget KiviCare lama dan WP admin:** tidak membaca kunci ini, jadi tidak terpengaruh.
  KiviCare yang menyimpan ulang mapping dari WP admin bisa menimpa `extra`; risiko yang sama
  sudah diterima untuk harga dolar dan opsi durasi.

## 5. Pengujian

**BE (vitest)**

- `description-marker.test.ts`: baca dari `extra` kosong, rusak, bukan objek, atau bukan
  string; gabung yang mempertahankan `product_id`, penanda opsi, dan `praktiqu_price_usd`;
  hapus dengan `null`; normalisasi (`\r\n`, baris kosong beruntun, trim); hitung kata (spasi
  ganda, tab, baris baru); tepat 200 kata lolos dan 201 ditolak; 2.001 karakter ditolak.
- Route `POST/PUT /services`: 422 untuk kedua batas; `""` menghapus; field yang tidak dikirim
  tidak mengubah teks; PUT ke baris opsi durasi ditolak; kunci `extra` lain tetap utuh setelah
  PUT.
- Katalog publik: `description` muncul; opsi durasi mewarisi teks induk; baris tanpa
  keterangan mengembalikan `null`.

**FE (PHPUnit + tes JS)**

- `ServiceController`: validasi 200 kata dan 2.000 karakter, `description` diteruskan ke
  payload, dan field yang tidak dikirim tidak diteruskan.
- `BookingApi::mapService`: `desc` terisi dari `description`.
- Render booking: kartu dengan keterangan punya tautan "Selengkapnya"; kartu tanpa keterangan
  tidak.

**Smoke test di browser lokal** (lihat memori `fe-local-browser-smoke-test`): isi keterangan
di form, lihat cuplikan dan pop-up di halaman booking, pastikan "Selengkapnya" tidak memilih
layanan, Esc menutup pop-up, dan "Pilih layanan ini" memilih layanan lalu menutup pop-up.

## Rilis

1. Sebelum merge BE, jalankan kueri baca-saja di produksi: hitung baris
   `wp_kc_service_doctor_mapping` yang `extra`-nya tidak kosong tapi bukan objek JSON. Ini
   untuk dicatat saja, bukan penghalang: isinya tidak hilang (lihat Kasus tepi).
2. Merge BE dulu. Field baru di respons diabaikan oleh FE lama, dan `description` di request
   bersifat opsional.
3. Merge FE. Periksa build Hostinger benar-benar jalan setelah merge (lihat memori
   `hostinger-auto-deploy-skipped-merges`).
4. Tidak ada SQL, plugin, atau env baru.

## Di luar cakupan

- Dua bahasa per keterangan.
- Format kaya (tebal, daftar, tautan) dan gambar.
- Keterangan per layanan global (satu teks untuk semua psikolog).
- Menampilkan keterangan di email konfirmasi, tagihan, atau portal pasien.
