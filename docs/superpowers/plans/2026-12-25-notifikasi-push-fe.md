# Notifikasi Push — Frontend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Psikolog, admin klinik, dan resepsionis menyalakan notifikasi push dari Settings, dan ketukan pada notifikasi membuka halaman yang tepat di aplikasi PraktiQu.

**Architecture:** `NotifikasiController` (Laravel) meneruskan langganan ke backend dan mengantar ketukan notifikasi. `public/js/notifikasi.js` memegang semua perilaku di browser (kartu Settings, menjaga langganan, keluar, pesan dari service worker). `public/sw.js` menampilkan notifikasi dan menangani ketukannya.

**Tech Stack:** Laravel 13, Blade, Alpine 3.14.9 (tanpa langkah build), PHPUnit, Node untuk `tests/js`.

**Spec:** `docs/superpowers/specs/2026-12-24-notifikasi-push-design.md` di repo backend, §12 dan §13 (berwenang). Kontrak endpoint: §10.

**Rencana pasangan:** `2026-12-25-notifikasi-push-be.md`, sudah selesai di branch yang sama namanya.

**Tempat kerja:** repo `raakanaka/laravel-praktiqu`, worktree `~/projects/praktiqu-fe/notifikasi-push`, branch `feat/notifikasi-push`. Semua jalur di bawah relatif ke sana.

## Global Constraints

- Jangan push ke `main`: langsung tayang. Yang di-push hanya `feat/notifikasi-push`, di langkah terakhir.
- Izin notifikasi hanya diminta dari ketukan tombol. `Notification.requestPermission()` adalah pemanggilan pertama di penangannya, tanpa `await` di depannya.
- Kartu tidak dirender untuk super admin dan tidak tampil selama `publicKey` null.
- Setiap `push` menampilkan notifikasi, juga bila isinya rusak: judul `PraktiQu`, isi `Ada kabar baru`.
- Perangkat tanpa tanda `pq_notif` tidak menambah satu permintaan pun saat halaman dimuat.
- Kegagalan apa pun di fitur ini tidak menghalangi keluar dari akun. Form keluar menunggu paling lama 1.500 ms.
- Kartu memakai gaya kartu Settings yang ada: `background:#fff;border:1px solid #ECEEF3;border-radius:18px;padding:24px;box-shadow:0 1px 2px rgba(30,40,80,.04)`, judul 15px/700 `#1E2236`, teks 13px `#8A90A6`, tombol `btn-white`.
- Jangan menulis nama direktif Blade di komentar JS dalam berkas Blade. Jangan memberi `display … !important` pada elemen ber-`x-show`. `:style` memakai sintaks objek.
- Dua belas tes gagal juga di `main` yang belum disentuh (GeoPerbaruiTest 1, LandingLanguageTest 4, NegaraPengunjungTest 6, dan sesekali satu di LoginThrottleTest); selain itu semua harus lolos.
- Commit diakhiri `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

1. **Satu HP dipakai bergantian:** sesi orang pertama habis tanpa keluar, orang kedua masuk. Kabar orang pertama tidak boleh muncul lagi di layar orang kedua, dan kartunya terbaca mati. (Task 6)
2. **Backend mati saat keluar:** tetap keluar, tidak menggantung, dan refresh token tetap dicoba dicabut. (Task 3)
3. **Muatan push rusak atau kosong:** tetap ada notifikasi, dan ketukannya membuka beranda. (Task 4)
4. **Penyimpanan browser diblokir** (mode privat): kartu tetap bisa dinyalakan dan terbaca nyala selama sesi login itu. (Task 5)
5. **Notifikasi diketuk saat ada tulisan yang belum disimpan:** halaman tidak berpindah sendiri. (Task 6)

## Susunan berkas

| Berkas | Tanggung jawab |
|---|---|
| `app/Http/Controllers/NotifikasiController.php` | kunci publik, simpan, hapus, `buka`, dan `tanda()` untuk layout |
| `app/Providers/AppServiceProvider.php` | pembatas `notifikasi` |
| `app/Http/Controllers/AuthController.php` | melupakan perangkat saat keluar; membuang sisa hash saat masuk |
| `public/sw.js` | `push`, `notificationclick`, `VERSI` |
| `public/badge-96.png` | ikon kecil Android, satu warna |
| `public/js/notifikasi.js` | kartu, menjaga langganan, form keluar, pesan dari service worker |
| `public/js/pwa.js` | mengekspor `tampilkanBilah` dan `adaIsian` (pindahan dari `navigasi-dashboard.js`) |
| `resources/views/partials/notifikasi-perangkat.blade.php` | kartu Settings |
| `resources/views/layouts/base.blade.php` | `<meta name="pq-notif">` dan skrip, hanya di halaman staf dan psikolog |

---

### Task 1: Rute langganan

**Files:** Create `app/Http/Controllers/NotifikasiController.php`, `tests/Feature/NotifikasiTest.php`; Modify `routes/web.php` (di samping `klinik.mode`, di luar grup `klinik.halaman`), `app/Providers/AppServiceProvider.php`.

**Interfaces — Produces:**
```php
public const HASH_KEY = 'notifikasi.hash';                       // sha256 heksadesimal dari endpoint, di sesi
public static function tanda(): ?array                            // ['akun' => 16 heksadesimal, 'terdaftar' => bool]; null bila tidak ada yang masuk
public function kunci(): JsonResponse                             // GET    /dashboard/notifikasi → {publicKey: string|null}
public function simpan(Request $request): JsonResponse            // POST   /dashboard/notifikasi {endpoint, keys, test?} → {ok:true, test:'sent'|'failed'|null}
public function hapus(): JsonResponse                             // DELETE /dashboard/notifikasi → {ok:true} | 503 {ok:false, message}
public static function lupakanPerangkat(PraktiquApi $api): bool   // satu percobaan, sambung 3 dtk, total 5 dtk; tidak pernah melempar
```
Galat `simpan` selalu `{ok:false, message}` berbahasa Indonesia: 401; 503 `push_not_configured` (cache kunci dibuang); 422 `push_service_unsupported` → "Browser ini belum mendukung notifikasi."; selain itu 503 "Notifikasi belum bisa dinyalakan. Coba lagi."

- [ ] **Step 1: Tes yang gagal.**
  - `GET` tanpa sesi → 401 JSON. `GET` admin → `{publicKey:'BKunci'}`; panggilan kedua tidak menyentuh backend. Backend menjawab `null` → `null`, dan panggilan berikutnya bertanya lagi. Backend 403, 404, atau 500 → 200 `{publicKey:null}`. Super admin → `null` tanpa panggilan backend.
  - `POST` admin → backend menerima persis `endpoint`, `keys`, `test`, dan `userAgent` dari header browser (dipotong 255); sesi memuat `hash('sha256', $endpoint)`; jawabannya `{ok:true,test:'sent'}`.
  - `POST` dengan `endpoint` `http://…` atau tanpa `keys.auth` → 422 tanpa panggilan backend. 503 `push_not_configured` → pesan "Notifikasi belum dipasang di server.", sesi tanpa hash, dan `GET` berikutnya bertanya ke backend lagi. 422 `push_service_unsupported` → pesan di atas. Ke-21 dalam semenit → 429 berbahasa Indonesia.
  - `DELETE` dengan hash di sesi → backend menerima `DELETE /api/v1/push/subscriptions/{hash}` dan hash-nya hilang dari sesi. Tanpa hash → `{ok:true}` tanpa panggilan. Backend putus → 503, hash tetap ada, dan hanya satu percobaan.
  - Ketiga rute menerima `X-Klinik-Halaman` milik klinik lain tanpa 409.
- [ ] **Step 2: Jalankan, pastikan gagal.** `uji-php.sh … NotifikasiTest` → rute 404.
- [ ] **Step 3: Implementasi.** `lupakanPerangkat` lewat `kirimMentah`, supaya token kedaluwarsa diperbarui.
- [ ] **Step 4: Lolos, commit** `feat(notifikasi): rute langganan perangkat`.

### Task 2: Mengantar ketukan notifikasi

**Files:** Modify `NotifikasiController.php`, `routes/web.php`; Test `tests/Feature/NotifikasiBukaTest.php`.

**Interfaces — Produces:** `GET /dashboard/notifikasi/buka?ke=&id=&klinik=` → pengalihan.

| `ke` | Tujuan |
|---|---|
| `janji` / `paket` / `tagihan` | beranda peran + `#appointments` / `#paketKlien` / `#billing` |
| `persetujuan` | `/dashboard/persetujuan/{id}`, tanpa `id` → `/dashboard/persetujuan` |
| `refund` | `/dashboard/persetujuan?tab=refund` |
| lainnya | beranda, tanpa memindahkan klinik |

- [ ] **Step 1: Tes yang gagal.** Setiap baris tabel untuk admin dan psikolog. Admin dengan `clinics` 4 dan 7 yang sedang di 4, `klinik=7` → `practiceId` jadi 7 dan tujuannya benar; `klinik=9` → beranda, tetap di 4. Resepsionis (tanpa `clinics`) dengan `ke=persetujuan` atau `refund` → `/klinik`; dengan `ke=janji&klinik=4` → `/klinik#appointments`. Psikolog dalam mode pemilik → `ownerClinicId` hilang; dengan `ke` tidak dikenal → tetap. `id=abc`, `ke[]=janji`, `klinik[]=7` → tidak 500. Tanpa sesi → halaman masuk, dan `url.intended` memuat alamat lengkapnya.
- [ ] **Step 2–4: Gagal → implementasi → lolos, commit** `feat(notifikasi): buka halaman yang dituju`.

### Task 3: Keluar dan masuk

**Files:** Modify `AuthController.php` (`login`, `logout`); Test `tests/Feature/LogoutCabutTokenTest.php`, `tests/Feature/NotifikasiTest.php`.

**Interfaces — Consumes:** `NotifikasiController::lupakanPerangkat()`, `HASH_KEY` (Task 1).

- [ ] **Step 1: Tes yang gagal.**
  - Keluar dengan hash di sesi: `DELETE …/subscriptions/{hash}` terkirim **sebelum** `auth/logout`. Tanpa hash: tidak ada `DELETE`.
  - `DELETE` dijawab 401 lalu refresh berhasil (`refresh-2`): `auth/logout` membawa `refresh-2` dan token akses yang baru.
  - `DELETE` dijawab 401 dan refresh gagal: `auth/logout` tetap terkirim dengan `refresh-1`.
  - Backend putus saat `DELETE`: tetap dialihkan ke halaman masuk, sesi kosong.
  - Masuk dengan sisa `notifikasi.hash` di sesi → hash-nya hilang. (Sesi yang tokennya mati menyisakan hash; tanpa ini login berikutnya mengira perangkatnya sudah terdaftar.)
- [ ] **Step 2–4: Gagal → implementasi → lolos, commit** `feat(notifikasi): keluar dari akun menghapus perangkatnya`.

### Task 4: Service worker

**Files:** Modify `public/sw.js`; Create `public/badge-96.png`, `tests/js/sw-push.test.mjs`; Modify `tests/Feature/PwaTest.php`.

**Interfaces — Produces:** pesan ke jendela `{ jenis: 'pq-buka', url: string }`, `url` selalu jalur di situs sendiri. Jendela yang dihitung "dashboard": `/admin`, `/klinik`, `/psikolog`, dan semua di bawah `/dashboard/`, `/persetujuan/`, `/staff/`, `/professional/`.

- [ ] **Step 1: Tes yang gagal** (menjalankan `sw.js` asli di `vm`; `showNotification` palsu melempar `TypeError` bila `renotify` tanpa `tag`, seperti browser):
  - isi lengkap → judul, `body`, `tag`, `renotify: true`, `icon: '/icon-192.png'`, `badge: '/badge-96.png'`, `data.url`; `waitUntil` menerima janji yang selesai sesudah notifikasinya tampil;
  - tanpa data, JSON rusak, `null`, `[]`, `{"title":5}` → `PraktiQu` / `Ada kabar baru`;
  - ketuk dengan jendela `/klinik` terbuka → difokuskan dan diberi pesan, `openWindow` tidak dipanggil, notifikasinya ditutup;
  - hanya jendela `/4` (booking klien) atau `/pasien/cek-hasil` → `openWindow(url)`;
  - beberapa jendela → yang sedang tampil yang dipakai; `focus()` ditolak → `openWindow(url)`;
  - `https://evil.example/x`, `//evil.example/x`, `javascript:alert(1)`, tanpa `url` → `/dashboard/notifikasi/buka`;
  - `VERSI` bukan lagi `pq-v3`.
  - PHPUnit: `badge-96.png` berukuran 96×96 dan punya kanal alfa.
- [ ] **Step 2–4: Gagal → implementasi → lolos, commit** `feat(notifikasi): service worker menampilkan dan membuka kabar`.

### Task 5: Kartu di Settings

**Files:** Create `public/js/notifikasi.js`, `resources/views/partials/notifikasi-perangkat.blade.php`, `tests/js/notifikasi.test.mjs`; Modify `layouts/base.blade.php` (sesudah `pwa.js`, sebelum `alpine.js`), `dashboard.blade.php` (sesudah kartu pasang), `tests/Feature/NotifikasiTest.php`.

**Interfaces — Consumes:** rute Task 1; `Pwa.jenisPerangkat`, `Pwa.terpasang`. **Produces:** komponen Alpine `notifikasiPerangkat()` dengan `tampil`, `keadaan` (`memuat|mati|nyala|uji-gagal|diblokir|ios|tak-didukung`), `pesan`, `labelTombol`, `sibuk`, `galat`, `muat()`, `nyalakan()`, `matikan()`; fungsi modul yang dipakai Task 6: `langgananKini()`, `berlangganan(kunci)`, `daftarkan(sub, uji)`, `lepaskan()`.

- [ ] **Step 1: Tes yang gagal.**
  - JS: tiap baris tabel keadaan di spec, dengan teksnya; `publicKey` null → `tampil` salah; `requestPermission` sudah dipanggil sebelum `nyalakan()` mengembalikan kendali; `subscribe` menerima bita kunci dan `userVisibleOnly: true`; langganan dengan kunci lain dibatalkan dulu; izin ditolak → `diblokir`, dan **Coba lagi** jalan setelah izinnya dibuka; POST gagal → pesan server tampil, langganan yang baru dibuat dibatalkan, tanda tidak ditulis; percobaan gagal terkirim → `uji-gagal`, lalu **Coba lagi** → `nyala`; dua ketukan cepat → satu POST; `localStorage` melempar → tetap `nyala`; langganan ada walau `Notification.permission` menjawab `default` → `nyala`; `matikan()` membatalkan langganan, mengirim `DELETE`, dan menghapus tanda, juga bila servernya gagal; dua-duanya gagal → pesan galat dan tetap `nyala`.
  - PHPUnit: kalimat kartu untuk psikolog, admin, dan resepsionis; tidak ada kartu untuk super admin; `<meta name="pq-notif">` ada di halaman staf yang masuk, tidak ada di halaman masuk, landing, dan Cek Hasil, dan tidak memuat email atau id mentah; `data-terdaftar` mengikuti sesi; `notifikasi.js` dimuat sebelum `alpine.js` di halaman staf dan tidak dimuat di halaman klien.
- [ ] **Step 2–4: Gagal → implementasi → lolos, commit** `feat(notifikasi): kartu di Settings`.

### Task 6: Menjaga langganan, keluar, dan pesan ketukan

**Files:** Modify `public/js/notifikasi.js`, `public/js/pwa.js`, `public/js/navigasi-dashboard.js`, `tests/js/{notifikasi,pwa,navigasi-dashboard}.test.mjs`.

**Interfaces — Produces:** `Pwa.tampilkanBilah(teks, aksi)`, `Pwa.adaIsian(dok)`.

- [ ] **Step 1: Tes yang gagal.**
  - Tanpa tanda → `load` tidak memanggil `fetch` maupun `getSubscription`. Tanda milik akun lain → langganan dibatalkan, tanda dihapus, tidak ada `POST`. Akun sama, sesi belum terdaftar → satu `POST` dengan `test: false`; sudah terdaftar dan langganannya ada → tidak ada permintaan. Kunci berganti → langganan lama dibatalkan, yang baru dikirim. Langganan hilang dan izinnya masih ada → berlangganan lagi; izinnya hilang → tanda dihapus, tidak ada permintaan. `POST` gagal → tanda tetap ada.
  - Form `/logout` dengan tanda → ditahan, langganan dibatalkan, tanda dihapus, lalu form dikirim sekali; `unsubscribe` yang tidak pernah selesai → form terkirim sesudah 1.500 ms; tanpa tanda, atau form lain → tidak ditahan.
  - Pesan `pq-buka` → `location.assign(url)`; ada isian atau kelas `pq-berlapis` → tidak berpindah, bilah "Ada kabar baru" dengan tombol **Buka** yang berpindah; pesan lain diabaikan.
- [ ] **Step 2–4: Gagal → implementasi → lolos, commit** `feat(notifikasi): jaga langganan, keluar, dan ketukan`.

### Task 7: Jalan pulang, catatan, dan pemeriksaan akhir

**Files:** Modify `resources/views/persetujuan-tautan.blade.php`, `CATATAN-PWA.md`; Test `tests/Feature/PersetujuanTautanTest.php`. Di repo backend: `docs/deploy/notifikasi-push-runbook.md`.

- [ ] **Step 1: Tes yang gagal:** halaman tautan persetujuan punya tautan ke dashboard di setiap keadaan (`ada`, `tidak-berlaku`, `terlalu-sering`, gangguan).
- [ ] **Step 2: Implementasi, lolos.** `CATATAN-PWA.md`: bagian "Notifikasi", dua baris di tabel berkas, butir "Notifikasi push" keluar dari "Yang belum ada".
- [ ] **Step 3:** seluruh PHPUnit dan `tests/js`; bandingkan dengan daftar kegagalan bawaan.
- [ ] **Step 4: Commit** `docs(notifikasi): catatan dan jalan pulang dari halaman persetujuan`.
- [ ] **Step 5: Browser sungguhan** (Chromium, server Laravel lokal, backend tiruan): kartu dinyalakan, satu push dikirim lewat DevTools `ServiceWorker.deliverPushMessage`, notifikasinya terbaca dari `getNotifications()`, ketukannya memindahkan halaman, lalu keluar. Langganannya tiruan, karena Chromium uji tidak punya akses ke layanan push Google.
