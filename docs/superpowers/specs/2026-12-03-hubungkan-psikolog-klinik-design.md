# Hubungkan psikolog ke klinik lain — desain

Tanggal: 2026-12-03. Disetujui pengguna di sesi brainstorming hari yang sama.

## Masalah

Penghubung psikolog↔klinik adalah tabel KiviCare `wp_kc_doctor_clinic_mappings`
(`doctor_id`, `clinic_id`, `created_at`; tanpa unique constraint). Menambah mapping hanya
bisa lewat WP Admin atau SQL:

- membuat jadwal di Professional Sessions tidak membuat mapping;
- form "Tambah layanan" lalu menolak ("Belum ada psikolog aktif di klinik ini … Hubungkan
  psikolognya lebih dulu lewat halaman Professionals"), padahal halaman Professionals di FE
  tidak punya tombol untuk itu;
- `PATCH /professionals/{id}` dengan `clinicId` memang memetakan (lewat plugin
  `map_to_clinic`, aditif), tetapi tidak dipakai FE, tidak bisa melepas, dan — celah —
  CLINIC_ADMIN yang berbagi psikolog bisa memetakannya ke klinik MANA PUN.

## Keputusan

| Pertanyaan | Keputusan |
|---|---|
| Jalur tulis | BE langsung ke tabel (raw SQL). KiviCare sendiri cukup DELETE + INSERT tanpa hook (DoctorController.php:1627-1633); tidak perlu plugin/rilis plugin. |
| Melepas klinik yang masih punya data | Lepas mapping saja. Jadwal, layanan, janji tetap. UI memperingatkan dengan angka. |
| Melepas klinik terakhir | Boleh, dengan peringatan di UI. |
| Siapa | SUPER_ADMIN saja. |
| Letak UI | Tombol "Klinik" per baris di tabel Professionals → modal. |
| Tanda pemilik manual (`clinic_owners`) | Ikut dihapus untuk pasangan itu saat melepas, supaya tidak hidup lagi diam-diam saat dihubungkan ulang. |

## BE

- `GET /api/v1/professionals/{id}/clinics` → `{ data: [{ id, name, upcomingAppointments,
  scheduleDays, services }] }`. `upcomingAppointments` = status 1/2/4 dari hari ini;
  `scheduleDays` = hari dengan baris jadwal; `services` = layanan aktif distinct.
- `POST /api/v1/professionals/{id}/clinics` `{ clinicId }` → 201 `{ added: true, data }`
  atau 200 `{ added: false, data }` bila sudah terhubung (INSERT … WHERE NOT EXISTS, tanpa
  kembaran). 404 `clinic_not_found`, 422 body salah.
- `DELETE /api/v1/professionals/{id}/clinics/{clinicId}` → 200 `{ data }` sisa klinik.
  Menghapus semua kembaran pasangan + `clinic_owners` pasangan itu dalam satu transaksi.
  404 `clinic_not_mapped`.
- Semua: 403 untuk selain SUPER_ADMIN (sebelum lookup), 404 `professional_not_found`,
  400 id bukan angka. Audit `professional.clinic_added` / `professional.clinic_removed`.
- `PATCH /professionals/{id}`: body berisi `clinicId` dari selain SUPER_ADMIN → 403.

### Risiko yang diterima

Booking publik mengambil klinik dari mapping LAYANAN (`public-booking.service.ts`), bukan
dari mapping klinik. Setelah dilepas, layanan aktif psikolog di klinik lama masih bisa
dipesan lewat tautan pribadi psikolog. Tidak diubah (keputusan "lepas mapping saja");
dialog FE menyebutnya dan menyarankan menonaktifkan layanannya di halaman Services.

## FE (repo Laravel)

- Rute proxy GET/POST/DELETE, super admin saja.
- Tabel Professionals: tombol "Klinik" per baris (super admin) → modal daftar klinik dengan
  "Lepas" per klinik + dropdown klinik + "Hubungkan".
- Konfirmasi lepas menampilkan sisa janji/jadwal/layanan dan peringatan klinik terakhir.
- Pesan form layanan: super admin → "lewat tombol Klinik di halaman Professionals"; admin
  klinik → "minta Super Admin menghubungkan psikolog ke klinik ini".

## Tes

Integrasi vitest terhadap DB uji (`tests/integration/professional/professional-clinics.test.ts`):
angka per klinik, idempotensi, kembaran, klinik tak ada, body salah, lepas tanpa menyentuh
jadwal/layanan/janji, tanda pemilik, klinik terakhir, 403 per peran, celah PATCH.
