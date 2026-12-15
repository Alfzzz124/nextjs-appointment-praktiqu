# Form profil psikolog — desain

Tanggal: 2026-12-15 · Status: disetujui pengguna (desain), menunggu review spec

## Latar

FE Laravel tidak punya form profil psikolog. Bio, spesialisasi, nomor HP, dan foto
hanya bisa diubah lewat WP Admin (KiviCare), padahal psikolog sendiri tidak punya
akses ke sana. Akun psikolog baru (mis. Gisella, wp 1070) jadi tidak bisa melengkapi
profilnya sendiri.

BE sudah separuh jalan: `PATCH /api/v1/professionals/{id}` menerima self-edit
psikolog untuk `biography`, `specialties`, `contactNumber`
(`SELF_EDITABLE` di `professional.service.ts`). Yang belum ada: unggah foto,
URL foto di respons, penulisan spesialisasi yang benar, dan UI.

## Keputusan pengguna

1. Yang boleh mengubah: **psikolog itu sendiri + super admin**. Admin klinik dan
   resepsionis tidak.
2. Kolom: **bio, spesialisasi, nomor HP, foto**. Tidak ada pendidikan, pengalaman,
   atau jenis kelamin.
3. Foto **tampil di dashboard dan halaman booking FE** (menggantikan inisial).
4. Bio **teks biasa per paragraf**. Format HTML lama (tebal/miring/daftar) hilang
   begitu bio disimpan ulang dari form ini; disimpan sebagai teks dengan baris baru.
5. Spesialisasi **dipilih dari daftar KiviCare** (`wp_kc_static_data`,
   `type = 'specialization'`, `status = 1`), tidak diketik bebas.

## Di luar cakupan

Nama, email, SIP/SIK, jenis profesional, jadwal, layanan. Moderasi/persetujuan
perubahan profil. Alat crop foto. Menghapus berkas foto lama dari media library.

## 1. Halaman dan akses (FE, `raakanaka/laravel-praktiqu`)

| Siapa | Masuk dari | Alamat |
|---|---|---|
| Psikolog | Settings → kartu baru "Profil Saya" | `GET/POST /dashboard/profil` |
| Super admin | Tabel Professionals → tombol "Profil" per baris | `GET/POST /dashboard/professionals/{id}/profil` |
| Lainnya | — | dialihkan ke dashboard-nya sendiri (middleware `staff:<peran>`) |

- Halaman berdiri sendiri (controller + view sendiri, `ProfilPsikologController`),
  seperti `KlinikController::edit`, bukan modal di `dashboard.blade.php`.
- `/dashboard/profil` selalu memakai `professionalId` dari sesi psikolog; tidak
  menerima id dari URL, jadi psikolog tidak bisa menyasar psikolog lain dari FE.
- Route psikolog di grup `staff:psikolog` (di luar `staff:any`, seperti pengaturan
  kalender), route super admin di grup `staff:super`.
- BE tetap penjaga terakhir (lihat §3); FE hanya menyembunyikan.

## 2. Form (satu tombol Simpan)

- **Foto**: pratinjau bulat (foto sekarang, atau inisial bila belum ada). Input
  berkas "Ganti foto" (JPG/PNG/WebP, maks 2 MB, dicek juga di FE sebelum kirim)
  dan kotak centang "Hapus foto". Ditampilkan `object-fit: cover`, tanpa crop.
- **Bio**: `<textarea>`, maks 2000 karakter (batas BE). Baris kosong = paragraf baru.
  - Muat: HTML dari BE → teks lewat `BookingApi::teksBio()` yang sudah ada (dipakai
    halaman booking, sudah diuji).
  - Simpan: teks apa adanya, baris baru dipertahankan. Plugin menulisnya dengan
    `sanitize_textarea_field` (membuang tag, menjaga baris baru); halaman booking
    menampilkannya dengan `white-space: pre-line`, jadi paragraf tetap terlihat.
    Tidak ada konversi teks → HTML.
- **Spesialisasi**: daftar centang dari endpoint pilihan (§3). Yang tercentang =
  id yang dipegang psikolog. Bila data lama hanya punya label tanpa id yang cocok,
  dicocokkan dengan label (tanpa beda huruf besar/kecil); yang tidak cocok
  ditampilkan sebagai catatan "tidak ada di daftar, akan dilepas saat disimpan".
- **Nomor HP**: teks; hanya angka, `+`, spasi, `-`; 8–20 karakter setelah
  dirapikan. Kosong boleh (menghapus nomor).
- Setelah simpan: kembali ke halaman yang sama dengan pesan sukses; galat per kolom
  ditampilkan di bawah kolomnya. FE tidak meng-cache data psikolog,
  jadi tidak ada cache yang perlu dibuang.
- Urutan kirim saat Simpan: foto dulu (unggah atau hapus), lalu PATCH data. Bila
  foto gagal, data tidak dikirim dan galatnya ditampilkan di kolom foto.

## 3. BE (`Alfzzz124/nextjs-appointment-praktiqu`)

### Akses
- Endpoint baru (foto, daftar spesialisasi): **SUPER_ADMIN** untuk siapa pun,
  **PROFESSIONAL** hanya bila `scope.isSelf`; selain itu 403.
- `PATCH /professionals/{id}` memakai aturan `canEdit` yang sudah ada (hari ini juga
  mengizinkan CLINIC_ADMIN untuk psikolog di kliniknya). Tidak diubah di sini: FE
  tidak memberi admin klinik form profil, dan mempersempit PATCH bisa memutus
  pemanggil lain. Keputusan "admin klinik tidak boleh" ditegakkan di FE.

### `GET /api/v1/professionals/{id}`
Tambah ke `ProfessionalDetail`:
- `photoUrl: string | null` — URL attachment `doctor_profile_image`
  (lookup `wp_posts.guid` / `_wp_attached_file` via repo baru, satu query).
- `specialtyItems: { id: number | null; label: string }[]` — dibaca dari objek
  `basic_data.specialties` (`id` bila ada).
`specialties: string[]` tetap ada (label) agar pemanggil lama tidak berubah.

### `PATCH /api/v1/professionals/{id}`
- Terima `specialtyIds: number[]` (maks 20, unik, semua harus spesialisasi aktif →
  422 `specialtyIds` bila tidak). Diteruskan ke plugin sebagai `specialty_ids`.
  `specialties` (string) tetap diterima untuk kompatibilitas tetapi form tidak
  memakainya.
- `contactNumber`: validasi format §2 (string kosong = hapus). Dulu tanpa validasi.
- `biography`: tetap maks 2000; teks biasa, diteruskan apa adanya (plugin membuang tag).
- `SELF_EDITABLE` jadi `biography`, `specialtyIds`, `specialties`, `contactNumber`.

### `POST /api/v1/professionals/{id}/photo` (baru)
- `multipart/form-data`, satu berkas `file`.
- Validasi dengan `services/uploads/validate-upload.ts` (sniff magic-byte), dibatasi
  ke `image/jpeg`, `image/png`, `image/webp`, maks **2 MB** → 422 bila tidak.
- `uploadMedia({ context: 'profile-photo' })` → attachment id → `updateDoctor`
  `profileImageId` → balas `{ photoUrl }`.

### `DELETE /api/v1/professionals/{id}/photo` (baru)
`updateDoctor(id, { profileImageId: 0 })` → balas `204`.

### `GET /api/v1/professionals/specialties` (baru)
Spesialisasi aktif `[{ id, label }]` urut label, dari `listSpecializations()`.
Untuk SUPER_ADMIN dan PROFESSIONAL.

### Endpoint publik
`GET /public/professionals`, `/public/professionals/{id}`, `/public/professionals/by-slug/{slug}`
menambah `photoUrl: string | null`. Daftar: satu query lookup untuk semua id di
halaman itu, bukan per baris.

## 4. Plugin `praktiqu-endpoint` 1.11.0

- `PUT /doctors/{id}`, `specialty_ids` (array int): diresolusi ke baris
  `wp_kc_static_data` `type='specialization' AND status=1`; ditulis ke
  `basic_data.specialties` sebagai `[{ "id": "<id>", "label": "<label>" }]` —
  format KiviCare (lihat memori `wp-basic-data-list-fields-are-objects`). Id tak
  dikenal → 400 `praktiqu_invalid_specialty`, tanpa menulis apa pun. Array kosong
  menghapus semua spesialisasi. Jalur lama `specialties` (string) tidak diubah.
- `profile_image`: nilai `0` → `delete_user_meta(doctor_profile_image)`. Hari ini
  `!empty()` membuat 0 diabaikan, jadi foto tidak bisa dihapus.
- `POST /media`, `context=profile-photo`: subfolder `/kivicare-uploads` (publik; bukan
  `/kivicare-reports` yang `Deny from all`), hanya menerima `image/jpeg`,
  `image/png`, `image/webp` (cek `wp_check_filetype_and_ext`), selain itu 400.

## 5. Halaman booking FE

`booking.blade.php` punya empat avatar psikolog (`x-text="psy.init"`: hero link
pribadi, ringkasan, dua daftar). Bila `psy.foto` ada → `<img>` bulat/rounded dengan
ukuran dan radius yang sama, `object-fit: cover`, `alt` = nama; bila tidak → inisial
seperti sekarang. `BookingApi` memetakan `photoUrl` → `foto`. Gambar gagal dimuat
→ kembali ke inisial (`@error`).

## 6. Tes

- **Plugin** (PHP polos, seperti `tests/test-doctors-registration.php`): resolusi
  `specialty_ids` (valid, tak dikenal, nonaktif, kosong); `profile_image=0`
  menghapus meta; konteks `profile-photo` menolak non-gambar.
- **BE** (vitest): matriks akses foto/PATCH profil (psikolog sendiri ✓, psikolog lain
  403, admin klinik 403, super ✓); validasi foto (tipe, 2 MB, magic-byte palsu);
  `specialtyIds` tak dikenal 422; `contactNumber` salah 422; `photoUrl` di GET dan
  endpoint publik (integration, DB uji, `idBlock` baru di registry).
- **FE** (PHPUnit): akses halaman per peran (psikolog, super, admin → 404, tamu →
  login); psikolog tidak bisa memakai id orang lain; payload PATCH; urutan foto lalu
  data; bio HTML lama dimuat sebagai teks dan dikirim balik sebagai teks; avatar
  booking memakai foto bila ada.

## 7. Rilis

Plugin 1.11.0 → BE → FE. Tanpa plugin 1.11.0:
`specialty_ids` diabaikan WordPress sementara pengguna tetap melihat "Profil disimpan";
penghapusan foto (`profile_image: 0`) diabaikan; dan unggah foto ditolak dengan 400
karena enum konteks belum memuat `profile-photo`. Jadi plugin 1.11.0 harus aktif
SEBELUM PR BE di-merge, sebab BE auto-deploy saat merge. Di produksi,
`WORDPRESS_UPLOADS_URL` harus menunjuk ke URL uploads publik ber-https. Tanpa BE, halaman FE menampilkan galat dari
endpoint yang belum ada. Tidak ada perubahan skema DB.

## Risiko

- Bio lama berformat kaya kehilangan format saat disimpan ulang (diterima pengguna).
  Tampilan KiviCare/widget praktiqu.com yang merender bio sebagai HTML bisa
  merapatkan paragraf teks biasa; halaman booking FE tidak terdampak.
- Spesialisasi lama yang tidak ada di daftar aktif hilang saat disimpan; form
  menyebutkannya sebelum disimpan.
- Foto lama tidak dihapus dari media library (sengaja; KiviCare bisa saja masih
  mereferensikannya).
