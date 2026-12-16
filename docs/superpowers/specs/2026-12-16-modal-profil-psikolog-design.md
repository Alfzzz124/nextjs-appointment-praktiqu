# Modal profil psikolog ala KiviCare — desain

Tanggal: 2026-12-16 · Status: desain disetujui pengguna, menunggu review spec
Lanjutan dari `2026-12-15-profil-psikolog-design.md` (form profil 4 kolom, LIVE 2026-12-16).

## Latar

Form profil psikolog yang baru live berupa halaman terpisah (`/dashboard/profil`,
`/dashboard/professionals/{id}/profil`) dengan 4 kolom. Pengguna minta dua hal:

1. Form-nya "disamain kayak KiviCare": tata letak dan **semua kolom** form Edit Doctor
   KiviCare.
2. Banyak form di FE berupa halaman terpisah, dan pengguna ingin form dibuka sebagai
   **modal di dashboard**. Mulainya dari form profil ini; form lain menyusul di spec
   sendiri.

## Keputusan pengguna

1. Semua kolom form Edit Doctor KiviCare.
2. Psikolog mengubah **data diri** saja. Email (dipakai login), klinik, dan status
   hanya bisa diubah super admin; bagi psikolog ketiganya tampil terkunci.
3. Spesialisasi baru (ketik lalu Enter) hanya bisa dibuat super admin. Psikolog hanya
   memilih dari daftar.
4. Tampilan mengikuti tata letak KiviCare tetapi memakai gaya terang dashboard kita
   (bukan tema gelap KiviCare).

## Referensi: form Edit Doctor KiviCare 4.5.6 (dilihat langsung 2026-12-16)

Kartu "Profile Information": foto bulat besar di kiri (tombol hapus merah), lalu grid:
First Name*, Last Name*, Email*, Select Clinic* (multi, chip), Contact Number* (pilihan
bendera/kode negara + nomor), DOB, Specialization* (multi, chip, "Type and press enter
to add new specialization"), Experience (In Years), Status*, Gender* (Male/Female/Other),
Description (textarea), Signature (kanvas + Undo/Clear), Timezone (select).
Bagian "Address Information": Address, City, Country, Postal Code, Google Map URL.
Bagian "Qualifications": tabel SR. NO / Degree / College/University / Year / Action,
tombol "+ Add". Tombol bawah: Cancel, Save Doctor.

Format simpan KiviCare (dibaca dari data produksi):

| Kolom | Disimpan di | Format |
|---|---|---|
| Nama | `first_name`, `last_name`, `display_name` | teks |
| Nomor HP | `basic_data.mobile_number` | `"+62 8545345236"` (kode, spasi, nomor tanpa 0 depan) |
| Tanggal lahir | `basic_data.dob` | `YYYY-MM-DD` atau `""` |
| Gender | `basic_data.gender` | `male` / `female` / `other` |
| Pengalaman | `basic_data.no_of_experience` | angka sebagai teks, mis. `"10"` |
| Alamat | `basic_data.address/city/country/postal_code` | teks |
| Google Map URL | `basic_data.google_map_url` | teks (URL) |
| Kualifikasi | `basic_data.qualifications` | `[{degree, university, year, file}]` |
| Deskripsi | meta `doctor_description` | teks |
| Tanda tangan | meta `doctor_signature` | `data:image/png;base64,…` (8–18 KB pada data nyata) |
| Zona waktu | meta `timezone` | IANA, mis. `Asia/Jakarta` |

Temuan: nomor HP Gisella yang disimpan form lama (`081514736123`, tanpa kode negara)
ditampilkan KiviCare sebagai nomor AS `+0 (815) 147-3612`. Format baru memperbaikinya.

## Di luar cakupan

Form lain menjadi modal (spec terpisah). SIP/SIK dan jenis profesional (tetap lewat
API). Tanda tangan hasil unggah gambar (hanya digambar di kanvas). Menghapus berkas foto
lama dari media library. Menghapus EXIF foto.

## 1. Modal

- Satu modal lebar (`modal-overlay` / `modal-card` + `x-trap`, pola yang sama dengan
  modal "Klinik" dan "Tambah Profesional"), tinggi maks 90vh, isi bisa di-scroll,
  footer **Batal / Simpan** menempel di bawah.
- **Profile Information**: foto bulat 160px di kiri (tombol "Ganti foto", "Hapus foto";
  pratinjau langsung sebelum disimpan). Kanan, grid 2 kolom (1 kolom di layar < 720px):
  Nama depan*, Nama belakang, Email*, Klinik, Nomor HP*, Tanggal lahir, Spesialisasi*,
  Pengalaman (tahun), Status*, Gender*, Zona waktu. Di bawah grid: Deskripsi (textarea
  lebar penuh), Tanda tangan.
- **Address Information**: Alamat (lebar penuh), Kota, Negara, Kode pos, Google Map URL.
- **Qualifications**: tabel No / Gelar / Universitas / Tahun / Aksi, tombol "+ Tambah",
  hapus per baris. Maks 10 baris.
- Galat per kolom tampil di bawah kolomnya; galat umum di atas footer. Tombol Simpan
  menunjukkan "Menyimpan…" dan terkunci selama proses.
- Nama: ada catatan di bawah kolom nama — "Mengubah nama juga mengubah link booking
  pribadi Anda." (nama = slug link pribadi `/{slug}`).

### Kontrol khusus

- **Nomor HP**: select kode negara (default +62; daftar: +62, +60, +65, +61, +1, +44,
  +81, +82, +86, +91, +966, +971, +31, +49, +33) + input nomor. Disimpan sebagai
  `"+{kode} {nomor}"`, nomor tanpa 0 di depan. Data lama dibaca begini: `"+62 811…"` →
  (+62, `811…`); `"0811…"` → (+62, `811…`); `"62811…"` → (+62, `811…`); selain itu
  (+62, isi apa adanya tanpa karakter non-angka).
- **Spesialisasi**: multi-select dengan chip dan kotak cari. Super admin bisa mengetik
  nama baru lalu Enter → dibuat lewat endpoint baru, langsung masuk daftar dan terpilih.
- **Tanda tangan**: kanvas 360×120, gambar dengan mouse/sentuh, tombol Undo dan Clear.
  Dikirim hanya bila berubah, sebagai PNG data URL; Clear lalu simpan = hapus.
- **Zona waktu**: select dari `Intl.supportedValuesOf('timeZone')`, plus opsi kosong.
- **Klinik**: chip nama klinik. Super admin mendapat tombol "Atur klinik" yang membuka
  modal Klinik yang sudah ada (`bukaKlinik`). Psikolog: chip saja.
- **Status**: super admin memilih Aktif/Nonaktif; disimpan lewat endpoint status yang
  sudah ada. Psikolog: teks terkunci.
- **Email**: super admin bisa mengubah; psikolog melihatnya terkunci.

## 2. Akses

| Kolom | Psikolog (profil sendiri) | Super admin |
|---|---|---|
| Nama, foto, HP, tanggal lahir, gender, spesialisasi (pilih), pengalaman, deskripsi, tanda tangan, zona waktu, alamat, Google Map URL, kualifikasi | ubah | ubah |
| Email, klinik, status | terkunci (tampil) | ubah |
| Membuat spesialisasi baru | tidak | ya |

Admin klinik dan resepsionis tidak mendapat modal ini (sama seperti sekarang).
BE menegakkan hal yang sama (§4).

## 3. Jalan masuk dan URL lama

- Psikolog: Settings → kartu "Profil Saya" → tombol membuka modal (bukan pindah halaman).
- Super admin: tombol "Profil" di tabel Professionals → membuka modal untuk baris itu.
- `/dashboard/profil` → redirect ke dashboard psikolog dengan `?profil=1`; dashboard
  membuka modal saat dimuat.
- `/dashboard/professionals/{id}/profil` → redirect ke dashboard super admin dengan
  `?profil={id}`; dashboard membuka tab Professionals dan modal untuk id itu.
- View `dashboard/profil-psikolog.blade.php` dihapus.

## 4. Data dan endpoint

### FE (Laravel) — `ProfilPsikologController` berganti menjadi JSON

| Route | Middleware | Fungsi |
|---|---|---|
| `GET /dashboard/profil/data` | `staff:psikolog` | profil diri (id dari sesi) |
| `POST /dashboard/profil/data` | `staff:psikolog` | simpan profil diri (multipart) |
| `GET /dashboard/professionals/{id}/profil/data` | `staff:super` | profil psikolog `{id}` |
| `POST /dashboard/professionals/{id}/profil/data` | `staff:super` | simpan profil `{id}` (multipart) |
| `POST /dashboard/spesialisasi` | `staff:super` | buat spesialisasi baru `{label}` |

GET membalas `{ profil: {...}, pilihanSpesialisasi: [{id,label}] | null, bolehAdmin: bool }`.
POST membalas `{ ok: true, profil }` atau `422 { errors: { kolom: pesan } }`.
Urutan simpan tetap: foto (unggah/hapus) dulu, lalu PATCH data, lalu (super) status bila
berubah. Bila foto berhasil tetapi data gagal: galat umum "Foto sudah tersimpan, tetapi
data lain belum."

Markup modal tinggal di partial baru `resources/views/dashboard/partials/modal-profil.blade.php`,
di-`@include` dari `dashboard.blade.php`. Komponen Alpine-nya (`modalProfil()`) ada di
`public/js/modal-profil.js`, bukan di partial. Dengan begitu node bisa mengujinya, dan Blade
tidak menafsirkan `@` di dalam JS sebagai direktif. Monolit 6.500 baris tidak ditambah logika baru.

### BE (Next.js)

- `GET /api/v1/professionals/{id}` menambah: `clinics: [{id, name}]` (untuk chip klinik; psikolog
  tidak bisa memanggil endpoint klinik yang khusus super admin), `firstName`, `lastName`, `gender`,
  `dateOfBirth`, `address`, `city`, `country`, `postalCode`, `googleMapUrl`,
  `qualificationItems: [{degree, university, year (teks), file}]`, dan `signature` — **`signature`
  hanya untuk SUPER_ADMIN atau psikolog itu sendiri** (admin klinik yang boleh melihat
  profil tidak menerimanya; tanda tangan dipakai di dokumen medis).
- `PATCH /api/v1/professionals/{id}` menerima kolom baru dengan validasi:

| Kolom | Aturan |
|---|---|
| `firstName` | wajib bila dikirim, 1–60 |
| `lastName` | 0–120 |
| `gender` | `male` / `female` / `other` |
| `dateOfBirth` | `YYYY-MM-DD` valid, ≥ 1900-01-01, < hari ini; `''` menghapus |
| `yearsOfExperience` | bilangan bulat 0–70; `null` menghapus |
| `address` ≤ 255, `city` ≤ 100, `country` ≤ 100, `postalCode` ≤ 20 | teks; `''` menghapus |
| `googleMapUrl` | URL `https://` ≤ 500; `''` menghapus |
| `timezone` | nama IANA yang dikenal `Intl.supportedValuesOf('timeZone')`; `''` menghapus |
| `signature` | `data:image/png;base64,…`, isi base64 sah, ≤ 200 KB; `''` menghapus |
| `qualifications` | maks 10 `{degree (0–120), university (0–160), year (teks ≤ 20; `''` boleh; bila `^\d{4}$` harus 1950–tahun ini+1 WIB), file (teks ≤ 500, diteruskan apa adanya, default `''`)}`; tiap baris wajib punya degree ATAU university. Modal tidak boleh menghilangkan data: baris tanpa gelar, tahun seperti `2010-2014` dan `file` ikut pulang-pergi |
| `contactNumber` | `^\+[1-9][0-9]{0,3} [1-9][0-9]{5,14}$` atau `''` |

- `SELF_EDITABLE` (profil sendiri): `biography, specialties, specialtyIds, contactNumber,
  firstName, lastName, gender, dateOfBirth, yearsOfExperience, address, city, country,
  postalCode, googleMapUrl, timezone, signature, qualifications`. Tidak termasuk `email`,
  `clinicId`, status, `registrationNumber`, `professionalType`.
- **Ganti nama tidak boleh merebut link klinik**: bila slug nama baru sama dengan slug
  klinik aktif (FE mencari klinik lebih dulu untuk `/{slug}`), PATCH membalas 422
  `firstName`: "Nama ini sama dengan link klinik …". Semua klinik ikut diperiksa, termasuk
  yang nonaktif, sama seperti aturan nama klinik yang sudah ada. Pemeriksaan hanya jalan
  bila slug nama memang berubah. Slug psikolog lain yang sama tidak
  ditolak (aturan lama: id terendah menang).
- `POST /api/v1/professionals/specialties` (SUPER_ADMIN): `{label}` 2–60 karakter;
  bila sudah ada (tanpa beda huruf besar/kecil, aktif) → kembalikan yang ada `200`;
  bila belum → sisip `wp_kc_static_data` (`type='specialization'`, `value`=slug label,
  `status=1`) → `201 {id,label}`. Tulis langsung lewat Prisma, seperti
  `createClinicServiceType` (preseden yang sudah ada untuk static data).

### Plugin `praktiqu-endpoint` 1.12.0

- `google_map_url` ditambahkan ke `BASIC_DATA_KEYS` (disimpan di `basic_data`, seperti
  KiviCare).
- Parameter `signature` → meta `doctor_signature`; `''` menghapus meta. Hanya
  `data:image/png;base64,` yang diterima, selain itu 400 `praktiqu_invalid_signature`.
- `timezone: ''` menghapus meta (hari ini `!empty` mengabaikannya).
- Kualifikasi `{degree, university, year, file}` sudah dipertahankan sejak 1.11.0
  (`sanitize_list_item` cabang array generik); `file` dibiarkan `""`.

## 5. Tes

- **Plugin**: `google_map_url` tertulis dan terbaca; `signature` sah/tidak sah/kosong;
  `timezone: ''` menghapus; kualifikasi objek bolak-balik.
- **BE**: validasi setiap kolom baru (batas atas/bawah); matriks SELF_EDITABLE (psikolog
  ditolak untuk `email`, `clinicId`, status); `signature` tidak ada di GET untuk admin
  klinik; benturan slug nama dengan klinik 422; endpoint spesialisasi baru (super saja,
  dedupe, 201/200).
- **FE**: endpoint JSON per peran (psikolog, super, admin dialihkan); payload PATCH dari
  multipart; urutan foto → data → status; redirect URL lama; dashboard memuat partial
  dan membuka modal dari `?profil=`; parser nomor HP lama; tombol masuk ada di Settings
  dan tabel Professionals.

## 6. Rilis

Plugin 1.12.0 → BE → FE (BE ter-deploy otomatis saat merge; deploy FE lewat GitHub
Actions pernah tidak jalan — cek dan jalankan ulang bila perlu). Tanpa plugin 1.12.0,
`google_map_url`, tanda tangan, dan pengosongan zona waktu tidak tersimpan padahal
pengguna melihat "berhasil".

## Risiko

- Modal besar dalam monolit Alpine: dimitigasi dengan partial dan komponen tersendiri.
- Mengubah nama mengubah link booking pribadi; link lama yang sudah dibagikan mati.
  Modal memperingatkannya. (Redirect nama lama → baru di luar cakupan.)
- Tanda tangan sensitif: tidak dikirim ke admin klinik; tetap terlihat oleh super admin.
