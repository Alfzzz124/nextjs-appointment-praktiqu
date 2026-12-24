# Paket Sesi — Fase 3 FE (Paket Klien dan Janji Manual dari kuota) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Staf melihat pembelian paket klien di menu **Paket Klien** (tabel, filter, rincian, kirim ulang tautan, batal dengan refund, tandai refund selesai), menjadwalkan sesi paket dari **Janji Manual** lewat "Pakai kuota paket", dan klien yang membuka tautan bayar lama melihat pesan kedaluwarsa di halaman kembali.

**Architecture:**
- **Penerus tipis:** kelas baru `App\Services\PaketKlienApi` (klien HTTP ke API staf paket, lewat `PraktiquApi` dengan bearer staf dan header klinik aktif, sama seperti panggilan dasbor lain) dan `PaketKlienController` (rute `/dashboard/paket-klien*`).
- **Logika layar Paket Klien:** komponen Alpine terpisah `paketKlien(opsi)` di `public/js/paket-klien.js`, dengan markup di partial `resources/views/dashboard/partials/paket-klien.blade.php`. Polanya sama dengan modal profil (`public/js/modal-profil.js`): bisa diuji dengan node, dan monolit `dashboard.blade.php` tidak bertambah logika. dashApp hanya mendapat entri menu dan satu bendera payload.
- **Janji Manual:** cabang "Pakai kuota paket" ditambahkan ke dashApp yang sudah ada. Pemilih slot, "Jam lain (di luar jadwal)", nonce percobaan, dan pesan keadaan jam dipakai ulang; yang berganti hanya sumber jam, batas tanggal, durasi, dan tujuan kiriman. Bantuan murni (`kuotaTerpilih`, label) ada di `PaketKlien` dari berkas yang sama.
- **Nomor register sesi paket (spec §5b):** satu helper `App\Services\RegisterSesi` menerbitkan register dari `appointmentToken` di checkout paket, tautan paket, dan Janji Manual dari kuota. Janji Manual biasa ikut memakainya, jadi hanya ada satu implementasi.

**Tech Stack:** Laravel 12, Alpine 3.14.9, PHPUnit, tes node (`tests/js`). Repo FE `/home/ahmad/projects/praktiqu-fe`, worktree `/home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3`, cabang `feat/paket-sesi-fase-3` dari FE `origin/main` 50bcb23.

**Spec:** `docs/superpowers/specs/2026-12-18-paket-sesi-fase-3-design.md` (repo backend):
- §4: menu Paket Klien dan Janji Manual "Pakai kuota paket";
- §5.3: halaman kembali untuk token `pt` yang kedaluwarsa;
- §5b: nomor register untuk sesi paket, dan catatan pada Janji Manual dari kuota.

**Kontrak API:** bagian "## Kontrak API staf" dan "### Perubahan pada rute yang sudah ada" di `docs/superpowers/plans/2026-12-18-paket-sesi-fase-3-be.md` (versi 68ffdd1). Path, nama field, enum, dan kode galat di sana adalah kontrak. Ringkasan yang dipakai rencana ini:

| Rute backend | Dipakai oleh |
|---|---|
| `GET /api/v1/package-purchases` (`doctorId`, `status`, `refund=needed`, `q` 2–100, `page`, `perPage` ≤ 50) → `{ data: StaffPurchaseRow[], pagination }` | Task 1, 3, 4 |
| `GET /api/v1/package-purchases/{id}` → `{ data: StaffPurchaseDetail }` (dengan `refund`, `refundPreview`, `lastDate`, `sessions`) | Task 1, 3, 4 |
| `POST …/{id}/resend-link` → `{ data: { sentTo } }`; 409 `purchase_not_active`, 422 `client_has_no_email`, 429 `resend_rate_limited` (+`retryAfter`), 502 `confirmation_email_failed` | Task 1, 3 |
| `POST …/{id}/cancel` `{ reason }` (3–500) → `{ data: StaffPurchaseDetail, meta: { failedAppointmentIds } }`; 403 `forbidden`, 409 `purchase_not_cancellable` / `payment_in_progress` | Task 1, 3 |
| `POST …/{id}/refund-done` `{ note? }` (≤ 500) → `{ data: StaffPurchaseDetail }`; 409 `refund_not_needed` | Task 1, 3 |
| `GET /api/v1/clients/{id}/package-quota` → `{ data: QuotaPurchase[] }` | Task 2, 5 |
| `GET /api/v1/package-purchases/{id}/slots?purchaseItemId=&from=&to=` → `{ data: { purchaseItemId, lastDate, days: DaySlots[] } }` | Task 2, 5 |
| `POST /api/v1/package-purchases/{id}/sessions` `{ purchaseItemId, date, startTime, outsideSchedule, notes? (≤ 1000) }` + `Idempotency-Key` → 201 (replay 200) `{ data: { appointmentId, appointmentToken, purchase } }` | Task 2, 5, 7 |
| `payment-status` dan `POST …/payment` publik: 410 `payment_token_expired` | Task 6 |
| Checkout publik `POST /api/v1/public/package-purchases` → `data.sessions[i].appointmentToken` | Task 7 |
| Tautan publik `POST …/by-token/{token}/sessions` (201) → `data = PurchaseView & { appointmentId, appointmentToken }` | Task 7 |

## Penyesuaian dari spec

1. **Logika Paket Klien di berkas JS sendiri**, bukan di dashApp: `public/js/paket-klien.js` + partial, seperti modal profil. Tab Paket fase 1 ada di dashApp, tapi dashApp sudah 6.600 baris; menu Paket Klien mengikuti **peran dan penempatan** tab itu (terlihat untuk super, admin, psikolog), bukan letak kodenya.
2. **"Admin klinik"** di FE = role `admin` yang profilnya membawa `canManageClinicPayment` (role mentah CLINIC_ADMIN), atau psikolog dalam mode pemilik (backend menjadikannya CLINIC_ADMIN lewat OWNER_ROUTES). Resepsionis juga ber-role `admin` di FE ini, jadi tanpa pembeda itu ia akan melihat tombol batal yang selalu dijawab 403. Satu sumber: `PaketKlienController::bolehKelola()`, dipakai controller dan payload halaman.
3. **Pilihan psikolog di filter:** super dari `doctors` dashApp (100 baris pertama yang sudah dimuat halaman), admin dari `/dashboard/psikolog-klinik` (roster kliniknya). Psikolog tidak mendapat filter (backend selalu memakai dirinya).
4. **Jam paket di Janji Manual** datang dari endpoint slot staf (`GET …/{id}/slots`), satu tanggal per permintaan, dibentuk sama dengan `/dashboard/appointments/slots` (`{ times, live, unavailable?, lastDate }`). Dengan begitu `loadManualSlots`, `cariJamTerdekat`, dan pesan keadaan jam dipakai apa adanya. Slot publik per `serviceId` tidak bisa dipakai: layanan khusus paket boleh tidak publik.
5. **"Jam lain (di luar jadwal)" dari kuota tidak membuat Sesi Dadakan.** Backend fase 3 sendiri memeriksa masa depan dan bentrok janji psikolog untuk `outsideSchedule`, dan sesi paket tidak memakai jalur `/public/appointments` yang menjadi alasan Sesi Dadakan. Centang "Sudah dikonfirmasi dengan psikolog" tetap wajib untuk selain psikolog, sama dengan Janji Manual biasa.
6. **Nomor register dan catatan sesi paket (spec §5b).** Ketiga jalur paket (checkout, tautan, Janji Manual dari kuota) menerbitkan satu `PatientRegister` per `appointmentToken`, lewat satu helper `RegisterSesi` yang juga dipakai Janji Manual biasa. `BookingController::issueRegister` tidak ikut dipindah: ia menulis harga 0 untuk layanan gratis, membaca konteks tenant, tidak memakai ulang register lama, dan nomornya ditampilkan ke pasien. Nomor register tidak ditampilkan di layar paket. Isian Catatan tetap tampil dalam mode kuota dan dikirim sebagai `notes`.
7. **429 kirim ulang tautan tidak diulang otomatis.** `PraktiquApi` mengulang 429 hingga tiga kali (≤ 5 detik tiap jeda); untuk `resend_rate_limited` itu hanya menahan staf ±10 detik sebelum pesan yang sama. Awalan `api/v1/package-purchases/` masuk `KUNCIAN_429`.
8. **Halaman kembali 410:** `PaketApi::status()` mengembalikan penanda `['tokenExpired' => true]` untuk 410, dan view menampilkan kalimat spec §5.3. Tombol Bayar di wizard (`/booking/paket/bayar`) memetakan kode yang sama ke kalimat yang sama.
9. **Data register diambil dari jawaban backend, bukan dari peramban,** kecuali email dan nama di checkout (isian pembeli yang sama dengan yang dikirim ke backend). Psikolog, klinik, dan layanan di jalur kuota dibaca dari `purchase` (`buyer`, `professional`, `clinic`, `items`); di tautan dari jawaban 201; di checkout dari jawaban pembelian.

## Keputusan terbuka

**Dua field BE yang belum ada di kontrak 68ffdd1**, dibutuhkan register jalur publik (Task 7). Usulan paling kecil, keduanya aditif:

1. `professionalId: number` di `PurchaseView` (otomatis ikut di respons checkout dan respons 201 tautan; `GET` tautan boleh ikut membawanya). Tanpa ini register checkout dan tautan tidak punya `professional_id`, sehingga tidak muncul di daftar unggah hasil psikolog (`PatientResultUploadController` menyaring per psikolog). FE tetap menulis register checkout tanpa psikolog (dengan peringatan di log), karena email dan namanya ada.
2. `client: { name: string; email: string }` di respons 201 `POST …/by-token/{token}/sessions` saja (bukan di `GET` tautan). Halaman tautan tidak meminta identitas klien, jadi tanpa ini FE tidak bisa menulis register sesi yang dijadwalkan lewat tautan; FE hanya mencatat peringatan dan sesinya tetap terjadwal. FE tidak meneruskan `client` dan `appointmentToken` ke peramban.

Jalur Janji Manual dari kuota sudah lengkap: `purchase.buyer`, `purchase.professional.id`, `purchase.clinic.id` ada di kontrak.

## Global Constraints

- **Teks** untuk pengguna dalam bahasa Indonesia, langsung di kode.
- **Istilah:** jangan pernah memakai kata "doctor" di URL atau label baru; pakai "psikolog"/"profesional". (Nama parameter backend `doctorId` tetap, karena itu kontrak.)
- **Panggilan staf** selalu lewat `PraktiquApi::get/post/call` dengan bearer sesi (bukan `NO_TOKEN`), sehingga header `X-Praktiqu-Clinic-Id` klinik aktif (admin multi-klinik, mode pemilik) ikut otomatis.
- **Galat backend yang ditolak** dijawab FE dengan `Controller::UPSTREAM_REJECTED` (424) + `{ message, code? }`; 401 dijawab 401 "Sesi Anda berakhir. Silakan masuk lagi."
- **Id:** id pembelian dan item `^[a-z0-9]{10,40}$` (cuid), id klien bilangan bulat ≥ 1.
- **Blade:**
  - Jangan menulis nama direktif Blade (tanda at diikuti kata) di komentar mana pun, termasuk komentar JS `//` di dalam berkas `.blade.php`. Ini pernah mematahkan 153 tes.
  - Jangan memasangkan `:style` string dengan `style=""` statis; pakai `:style` objek. (`StyleBindingTest` memindai semua view.)
  - `x-show` menghapus `display` inline statis saat menampilkan: taruh `x-show` di pembungkus, jangan di elemen ber-`style="display:flex"`/`grid`.
  - Teks pengguna/backend hanya lewat `x-text` atau `{{ }}`; jangan pernah `x-html` atau `{!! !!}`.
  - Skrip dashApp tidak boleh memuat `{{` (harness `tests/js/_skrip-dashboard.mjs` menolaknya).
- **Jangan pernah symlink `vendor/`** di worktree: ia direktori KOSONG yang di-bind-mount saat tes.
- **Commit** diakhiri baris `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Push** hanya bila user meminta, dan hanya `git push origin feat/paket-sesi-fase-3:refs/heads/feat/paket-sesi-fase-3`, dengan kunci SSH repo FE (memori `laravel-fe-repo-access`). Jangan `git push` polos.
- **Rilis:** FE di-merge **setelah** BE fase 3 live (lihat bagian Rilis rencana BE).
- Proxy `rtk` merusak `grep -h` dan `diff`: pakai `/bin/grep`, `/usr/bin/diff -u`, atau `rtk proxy <perintah>`.

## Cara menjalankan tes

Worktree sudah ada (`git worktree add` sudah dijalankan, `.env` sudah disalin, `vendor/` direktori kosong).

**PHPUnit** (vendor dipasang lewat bind-mount, **bukan** symlink):

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3
docker run --rm -v "$PWD/..":/pf -v "$PWD/../main/vendor":/pf/paket-sesi-fase-3/vendor \
  -w /pf/paket-sesi-fase-3 php:8.4-cli php vendor/bin/phpunit --no-coverage [--filter ...]
```

**Tes JS** (harness node mengambil `window.dashApp` dari Blade lewat `tests/js/_skrip-dashboard.mjs`; komponen di `public/js/*.js` dimuat apa adanya):

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3
for f in tests/js/*.test.mjs; do node "$f" >/dev/null || echo "GAGAL $f"; done
```

Satu berkas dengan keluaran lengkap: `node tests/js/<nama>.test.mjs`.

**Baseline FE:** 11 kegagalan PHPUnit yang sudah ada sebelumnya, karena file geo `.mmdb` tidak ada (`NegaraPengunjungTest`, `GeoPerbaruiTest`, `LandingLanguageTest`). Kegagalan lain apa pun adalah buatan perubahan ini. Task 1 Step 1 memastikan angkanya sekali.

## File Map

**Create**
- Kode aplikasi:
  - `app/Services/PaketKlienApi.php` — klien HTTP API staf paket
  - `app/Http/Controllers/PaketKlienController.php` — rute `/dashboard/paket-klien*`
  - `public/js/paket-klien.js` — `PaketKlien` (bantuan murni) + komponen Alpine `paketKlien(opsi)`
  - `app/Services/RegisterSesi.php` — nomor register per token janji temu (paket dan Janji Manual)
- View: `resources/views/dashboard/partials/paket-klien.blade.php`
- Tes:
  - `tests/Feature/PaketKlienTest.php` (daftar, rincian, kirim ulang, batal, refund)
  - `tests/Feature/JanjiManualKuotaTest.php` (kuota, slot, sesi)
  - `tests/Feature/PaketKlienMenuTest.php` (menu, payload, partial di halaman)
  - `tests/js/paket-klien.test.mjs`
  - `tests/js/janji-kuota.test.mjs`
  - `tests/Feature/RegisterSesiPaketTest.php` (register di tiga jalur paket)

**Modify**
- `routes/web.php`
- `app/Services/PraktiquApi.php` (`KUNCIAN_429`)
- `app/Http/Controllers/DashboardController.php` (bendera payload `bolehKelolaPaketKlien`)
- `resources/views/dashboard.blade.php` (skrip, menu JS + Blade, bagian tampilan, Janji Manual)
- `app/Services/PaketApi.php` (`status()` mengenali 410)
- `app/Http/Controllers/PaketBookingController.php` (`bayar()` memetakan 410; `beli()` menerbitkan register)
- `app/Http/Controllers/PaketTautanController.php` (`jadwalkan()` menerbitkan register)
- `app/Http/Controllers/ManualAppointmentController.php` (`terbitkanRegister()` memakai helper)
- `resources/views/paket-kembali.blade.php`
- Tes: `tests/Feature/PraktiquApiLoggingTest.php`, `tests/Feature/PaketKembaliTest.php`, `tests/Feature/PaketBookingTest.php`

---

### Task 1: Klien API staf dan endpoint Paket Klien (daftar, rincian, kirim ulang, batal, refund)

**Files:**
- Create: `app/Services/PaketKlienApi.php`, `app/Http/Controllers/PaketKlienController.php`
- Modify: `routes/web.php`, `app/Services/PraktiquApi.php:69`
- Test: `tests/Feature/PaketKlienTest.php`, `tests/Feature/PraktiquApiLoggingTest.php`

**Interfaces:**
- Consumes (backend, kontrak "Kontrak API staf" endpoint 1–5).
- Produces dari `PaketKlienApi` (Task 2 menambah `kuota`, `slotTanggal`, `jadwalkan`, `kunci`):
  - `public const ID = '/^[a-z0-9]{10,40}$/'`
  - `daftar(array $filter): array` → `['data' => list<StaffPurchaseRow>, 'pagination' => ['currentPage' => int, 'totalPages' => int, 'totalItems' => int, 'itemsPerPage' => int]]`
  - `rincian(string $id): array` → `StaffPurchaseDetail`
  - `kirimUlang(string $id): array` → `['sentTo' => string]`
  - `batalkan(string $id, string $reason): array` → `['data' => StaffPurchaseDetail, 'meta' => ['failedAppointmentIds' => int[]]]`
  - `refundSelesai(string $id, ?string $note): array` → `StaffPurchaseDetail`
- Produces dari `PaketKlienController`:
  - `public static function bolehKelola(): bool` (dipakai Task 4 untuk payload)
  - `public static function uang(mixed $jumlah, string $mataUang): string` → `"Rp1.125.000"` / `"$23.68"`
  - `private function gagal(ApiException $e, string $bawaan): JsonResponse` (dipakai Task 2)
  - `private function staf(): ?array`, `private function bukanStaf(): JsonResponse`
- Produces (rute FE, semua di grup `staff:any` + `klinik.halaman`):
  - `GET /dashboard/paket-klien?doctorId=&status=&refund=needed&q=&page=` → `{ data: Row[], pagination }`
  - `GET /dashboard/paket-klien/{id}` → `{ paket: Detail }`
  - `POST /dashboard/paket-klien/{id}/kirim-ulang` → `{ message, sentTo }`
  - `POST /dashboard/paket-klien/{id}/batal` `{ reason }` → `{ message, paket: Detail, gagalDibatalkan: int[] }`
  - `POST /dashboard/paket-klien/{id}/refund-selesai` `{ note? }` → `{ message, paket: Detail }`
  - Galat: 403 `{ message }` (peran), 422 validasi Laravel, 424 `{ message, code? }`, 401.

- [ ] **Step 1: Pastikan baseline**

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3 && git status --short && git log --oneline -1
docker run --rm -v "$PWD/..":/pf -v "$PWD/../main/vendor":/pf/paket-sesi-fase-3/vendor \
  -w /pf/paket-sesi-fase-3 php:8.4-cli php vendor/bin/phpunit --no-coverage 2>&1 | tail -5
for f in tests/js/*.test.mjs; do node "$f" >/dev/null || echo "GAGAL $f"; done
```

Expected:
- `git status` bersih, HEAD `50bcb23`;
- PHPUnit `Tests: …, Failures: 11` (atau `Errors`+`Failures` berjumlah 11), semuanya di `NegaraPengunjungTest`, `GeoPerbaruiTest`, `LandingLanguageTest`;
- loop JS tidak mencetak `GAGAL`.

Kalau angkanya bukan 11, catat angka dan nama tesnya di sini sebagai baseline baru sebelum melanjutkan.

- [ ] **Step 2: Tulis tes yang gagal**

`tests/Feature/PaketKlienTest.php`:

```php
<?php
// tests/Feature/PaketKlienTest.php

namespace Tests\Feature;

use App\Http\Controllers\AuthController;
use App\Services\PraktiquApi;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

// Menu Paket Klien (spec BE 2026-12-18-paket-sesi-fase-3-design.md §4). Penerus tipis ke
// /api/v1/package-purchases*: cakupan dijaga backend; di sini peran kasar, bentuk dasar,
// dan kalimat Indonesia untuk setiap kode galat kontrak.
class PaketKlienTest extends TestCase
{
    private const PEMBELIAN = 'clpembelian000000000000001';

    private function staf(string $role = 'super', array $extra = []): array
    {
        return [
            PraktiquApi::TOKEN_KEY => 'tok',
            PraktiquApi::PROFILE_KEY => array_merge([
                'v' => AuthController::PROFILE_VERSION,
                'role' => $role, 'name' => 'Rina Staf', 'userId' => 9,
            ], $extra),
        ];
    }

    private function adminAsli(): array
    {
        return $this->staf('admin', ['practiceId' => '4', 'canManageClinicPayment' => true]);
    }

    private function resepsionis(): array
    {
        return $this->staf('admin', ['practiceId' => '4']);
    }

    private function pemilik(): array
    {
        return $this->staf('psikolog', [
            'professionalId' => 34,
            'ownedClinics' => [['id' => 4, 'name' => 'Klinik A', 'source' => 'manual']],
            'ownerClinicId' => 4, 'ownedClinicsAt' => time(),
        ]);
    }

    private function baris(array $over = []): array
    {
        return array_merge([
            'id' => self::PEMBELIAN,
            'buyer' => ['patientId' => 77, 'name' => 'Ada Lovelace', 'email' => 'ada@contoh.test', 'mobile' => '+62812'],
            'packageId' => 'clpaket0000000000000000001', 'packageName' => 'Paket Terapi 4 Sesi',
            'professional' => ['id' => 34, 'name' => 'Dianda Azani'], 'clinic' => ['id' => 4, 'name' => 'Klinik Sehat'],
            'status' => 'active', 'createdAt' => '2026-12-10T03:00:00.000Z', 'purchasedAt' => '2026-12-10T03:05:00.000Z',
            'expiresAt' => '2027-03-10T16:59:59.999Z', 'cancelledAt' => null, 'cancelReason' => null,
            'currency' => 'IDR', 'price' => 1500000, 'priceUsd' => null,
            'items' => [['id' => 'clpitem0000000000000000001', 'serviceName' => 'Konseling Individu', 'durationMinutes' => 60,
                'quantity' => 4, 'used' => 1, 'remaining' => 3, 'available' => true]],
            'totalSessions' => 4, 'remainingSessions' => 3, 'refundStatus' => 'NONE', 'refundAmount' => null,
        ], $over);
    }

    private function rincian(array $over = []): array
    {
        return array_merge($this->baris(), [
            'sessions' => [],
            'refund' => ['status' => 'NONE', 'amount' => null, 'note' => null, 'refundedAt' => null, 'closedBy' => null],
            'refundPreview' => '1125000',
            'lastDate' => '2027-03-10',
        ], $over);
    }

    private function badan(Request $r): array
    {
        return json_decode($r->body(), true) ?: [];
    }

    private function query(Request $r): array
    {
        parse_str((string) parse_url($r->url(), PHP_URL_QUERY), $q);

        return $q;
    }

    public function test_daftar_meneruskan_filter_dengan_50_per_halaman_dan_bearer(): void
    {
        Http::fake(['*/api/v1/package-purchases*' => Http::response([
            'data' => [$this->baris()],
            'pagination' => ['currentPage' => 2, 'totalPages' => 3, 'totalItems' => 104, 'itemsPerPage' => 50],
        ])]);

        $this->withSession($this->staf())
            ->getJson('/dashboard/paket-klien?doctorId=34&status=active&refund=needed&q=ada&page=2')
            ->assertOk()
            ->assertJsonPath('data.0.id', self::PEMBELIAN)
            ->assertJsonPath('pagination.totalItems', 104)
            ->assertJsonPath('pagination.currentPage', 2);

        Http::assertSent(fn (Request $r) => $this->query($r) === [
            'doctorId' => '34', 'status' => 'active', 'refund' => 'needed', 'q' => 'ada', 'page' => '2', 'perPage' => '50',
        ] && $r->hasHeader('Authorization', 'Bearer tok'));
    }

    public function test_psikolog_tidak_bisa_memfilter_psikolog_lain(): void
    {
        Http::fake(['*/api/v1/package-purchases*' => Http::response(['data' => [], 'pagination' => []])]);

        $this->withSession($this->staf('psikolog', ['professionalId' => 34]))
            ->getJson('/dashboard/paket-klien?doctorId=99')->assertOk();

        Http::assertSent(fn (Request $r) => ! array_key_exists('doctorId', $this->query($r)));
    }

    public function test_pencarian_satu_huruf_diabaikan(): void
    {
        Http::fake(['*/api/v1/package-purchases*' => Http::response(['data' => [], 'pagination' => []])]);

        $this->withSession($this->staf())->getJson('/dashboard/paket-klien?q=a')->assertOk();

        Http::assertSent(fn (Request $r) => ! array_key_exists('q', $this->query($r)) && $this->query($r)['page'] === '1');
    }

    public function test_filter_status_asing_ditolak_tanpa_panggilan(): void
    {
        Http::fake();

        $this->withSession($this->staf())->getJson('/dashboard/paket-klien?status=lunas')->assertStatus(422);

        Http::assertNothingSent();
    }

    public function test_admin_mengirim_header_klinik_aktif(): void
    {
        Http::fake(['*/api/v1/package-purchases*' => Http::response(['data' => [], 'pagination' => []])]);

        $this->withSession($this->resepsionis())->getJson('/dashboard/paket-klien')->assertOk();

        Http::assertSent(fn (Request $r) => $r->hasHeader('X-Praktiqu-Clinic-Id', '4'));
    }

    public function test_rincian_dibungkus_paket(): void
    {
        Http::fake(['*/api/v1/package-purchases/'.self::PEMBELIAN => Http::response(['data' => $this->rincian()])]);

        $this->withSession($this->staf())->getJson('/dashboard/paket-klien/'.self::PEMBELIAN)
            ->assertOk()
            ->assertJsonPath('paket.id', self::PEMBELIAN)
            ->assertJsonPath('paket.refundPreview', '1125000');
    }

    public function test_rincian_di_luar_cakupan_menjadi_kalimat(): void
    {
        Http::fake(['*/api/v1/package-purchases/*' => Http::response(['status' => 404, 'code' => 'purchase_not_found', 'detail' => 'x'], 404)]);

        $this->withSession($this->staf())->getJson('/dashboard/paket-klien/'.self::PEMBELIAN)
            ->assertStatus(424)
            ->assertJsonPath('code', 'purchase_not_found')
            ->assertJsonPath('message', 'Pembelian ini tidak ditemukan, atau bukan milik klinik Anda.');
    }

    public function test_sesi_habis_dijawab_401(): void
    {
        Http::fake([
            '*/api/v1/auth/refresh' => Http::response(['error' => 'x'], 401),
            '*/api/v1/package-purchases*' => Http::response(['error' => 'Unauthorized'], 401),
        ]);

        $this->withSession($this->staf())->getJson('/dashboard/paket-klien')->assertStatus(401);
    }

    public function test_kirim_ulang_menyebut_alamat(): void
    {
        Http::fake(['*/resend-link' => Http::response(['data' => ['sentTo' => 'ada@contoh.test']])]);

        $this->withSession($this->resepsionis())->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/kirim-ulang')
            ->assertOk()
            ->assertJsonPath('message', 'Tautan paket dikirim ulang ke ada@contoh.test.');

        Http::assertSent(fn (Request $r) => $r->method() === 'POST'
            && str_ends_with($r->url(), '/api/v1/package-purchases/'.self::PEMBELIAN.'/resend-link'));
    }

    public function test_kirim_ulang_dibatasi_menyebut_menit_dan_tidak_diulang(): void
    {
        Http::fake(['*/resend-link' => Http::response(
            ['status' => 429, 'code' => 'resend_rate_limited', 'retryAfter' => 1800], 429, ['Retry-After' => '1800']
        )]);

        $this->withSession($this->staf())->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/kirim-ulang')
            ->assertStatus(424)
            ->assertJsonPath('code', 'resend_rate_limited')
            ->assertJsonPath('message', 'Tautan sudah dikirim ulang 3 kali dalam satu jam terakhir. Coba lagi sekitar 30 menit lagi.');

        Http::assertSentCount(1);
    }

    public function test_kirim_ulang_pembelian_tidak_aktif(): void
    {
        Http::fake(['*/resend-link' => Http::response(['status' => 409, 'code' => 'purchase_not_active'], 409)]);

        $this->withSession($this->staf())->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/kirim-ulang')
            ->assertStatus(424)
            ->assertJsonPath('message', 'Pembelian ini sudah tidak aktif. Muat ulang untuk melihat statusnya.');
    }

    public function test_batal_meneruskan_alasan_dan_menyebut_refund(): void
    {
        Http::fake(['*/cancel' => Http::response([
            'data' => $this->rincian([
                'status' => 'cancelled', 'cancelReason' => 'staff', 'refundStatus' => 'NEEDED', 'refundAmount' => '1125000',
                'refund' => ['status' => 'NEEDED', 'amount' => '1125000', 'note' => null, 'refundedAt' => null, 'closedBy' => null],
                'refundPreview' => null,
            ]),
            'meta' => ['failedAppointmentIds' => [950]],
        ])]);

        $this->withSession($this->adminAsli())
            ->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/batal', ['reason' => '  Klien pindah kota  '])
            ->assertOk()
            ->assertJsonPath('paket.status', 'cancelled')
            ->assertJsonPath('gagalDibatalkan', [950])
            ->assertJsonPath('message', 'Pembelian dibatalkan. Refund Rp1.125.000 ditandai perlu diproses. 1 janji belum berhasil dibatalkan; sistem mencobanya lagi setiap jam.');

        Http::assertSent(fn (Request $r) => $this->badan($r) === ['reason' => 'Klien pindah kota']);
    }

    public function test_batal_usd_memakai_dolar(): void
    {
        Http::fake(['*/cancel' => Http::response([
            'data' => $this->rincian([
                'status' => 'cancelled', 'currency' => 'USD', 'priceUsd' => '120.00',
                'refund' => ['status' => 'NEEDED', 'amount' => '23.68', 'note' => null, 'refundedAt' => null, 'closedBy' => null],
            ]),
            'meta' => ['failedAppointmentIds' => []],
        ])]);

        $this->withSession($this->staf())
            ->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/batal', ['reason' => 'Permintaan klien'])
            ->assertOk()
            ->assertJsonPath('message', 'Pembelian dibatalkan. Refund $23.68 ditandai perlu diproses.');
    }

    public function test_alasan_terlalu_pendek_ditolak_tanpa_panggilan(): void
    {
        Http::fake();

        $this->withSession($this->staf())
            ->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/batal', ['reason' => 'ok'])
            ->assertStatus(422)
            ->assertJsonValidationErrors('reason');

        Http::assertNothingSent();
    }

    public function test_resepsionis_tidak_bisa_membatalkan_tanpa_panggilan(): void
    {
        Http::fake();

        $this->withSession($this->resepsionis())
            ->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/batal', ['reason' => 'Klien pindah kota'])
            ->assertForbidden();

        Http::assertNothingSent();
    }

    public function test_psikolog_tidak_bisa_menandai_refund(): void
    {
        Http::fake();

        $this->withSession($this->staf('psikolog', ['professionalId' => 34]))
            ->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/refund-selesai', ['note' => 'transfer'])
            ->assertForbidden();

        Http::assertNothingSent();
    }

    public function test_psikolog_mode_pemilik_boleh_membatalkan(): void
    {
        Http::fake(['*/cancel' => Http::response(['data' => $this->rincian(['status' => 'cancelled']), 'meta' => ['failedAppointmentIds' => []]])]);

        $this->withSession($this->pemilik())
            ->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/batal', ['reason' => 'Klien pindah kota'])
            ->assertOk();

        Http::assertSent(fn (Request $r) => $r->hasHeader('X-Praktiqu-Clinic-Id', '4'));
    }

    public function test_batal_saat_pembayaran_berjalan(): void
    {
        Http::fake(['*/cancel' => Http::response(['status' => 409, 'code' => 'payment_in_progress'], 409)]);

        $this->withSession($this->staf())
            ->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/batal', ['reason' => 'Klien pindah kota'])
            ->assertStatus(424)
            ->assertJsonPath('message', 'Klien sedang membayar paket ini. Tunggu sampai pembayarannya selesai atau kedaluwarsa, lalu coba lagi.');
    }

    public function test_batal_yang_sudah_tidak_bisa(): void
    {
        Http::fake(['*/cancel' => Http::response(['status' => 409, 'code' => 'purchase_not_cancellable'], 409)]);

        $this->withSession($this->staf())
            ->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/batal', ['reason' => 'Klien pindah kota'])
            ->assertStatus(424)
            ->assertJsonPath('code', 'purchase_not_cancellable');
    }

    public function test_refund_selesai_meneruskan_catatan_dan_kosong_jadi_null(): void
    {
        Http::fake(['*/refund-done' => Http::response(['data' => $this->rincian([
            'refund' => ['status' => 'DONE', 'amount' => '1125000', 'note' => 'BCA 12/12', 'refundedAt' => '2026-12-18T03:00:00.000Z',
                'closedBy' => ['id' => 9, 'name' => 'Rina']],
        ])])]);

        $this->withSession($this->adminAsli())
            ->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/refund-selesai', ['note' => ' BCA 12/12 '])
            ->assertOk()
            ->assertJsonPath('paket.refund.status', 'DONE')
            ->assertJsonPath('message', 'Refund ditandai selesai.');
        $this->withSession($this->adminAsli())
            ->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/refund-selesai', ['note' => '   '])
            ->assertOk();

        Http::assertSent(fn (Request $r) => $this->badan($r) === ['note' => 'BCA 12/12']);
        Http::assertSent(fn (Request $r) => $this->badan($r) === ['note' => null]);
    }

    public function test_refund_yang_tidak_perlu(): void
    {
        Http::fake(['*/refund-done' => Http::response(['status' => 409, 'code' => 'refund_not_needed'], 409)]);

        $this->withSession($this->staf())
            ->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/refund-selesai', [])
            ->assertStatus(424)
            ->assertJsonPath('message', 'Refund pembelian ini sudah ditandai selesai, atau memang tidak ada refund.');
    }

    public function test_catatan_refund_terlalu_panjang_ditolak(): void
    {
        Http::fake();

        $this->withSession($this->staf())
            ->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/refund-selesai', ['note' => str_repeat('a', 501)])
            ->assertStatus(422);

        Http::assertNothingSent();
    }
}
```

Tambahkan ke `tests/Feature/PraktiquApiLoggingTest.php`, tepat sesudah `test_429_dari_tautan_paket_tidak_diulang`:

```php
    public function test_429_dari_api_staf_paket_tidak_diulang(): void
    {
        Http::fake(['*/api/v1/package-purchases/*' => Http::response(['status' => 429, 'code' => 'resend_rate_limited', 'retryAfter' => 600], 429, ['Retry-After' => '600'])]);

        try {
            app(PraktiquApi::class)->call('POST', 'api/v1/package-purchases/clpembelian000000000000001/resend-link', [], [], 'tok');
            $this->fail('expected ApiException');
        } catch (ApiException $e) {
            $this->assertSame(429, $e->status);
        }

        Http::assertSentCount(1);
    }
```

- [ ] **Step 3: Jalankan tes, pastikan gagal**

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3
docker run --rm -v "$PWD/..":/pf -v "$PWD/../main/vendor":/pf/paket-sesi-fase-3/vendor \
  -w /pf/paket-sesi-fase-3 php:8.4-cli php vendor/bin/phpunit --no-coverage --filter 'PaketKlienTest|test_429_dari_api_staf_paket_tidak_diulang'
```

Expected: FAIL — rute `/dashboard/paket-klien` 404 (`Expected response status code [200] but received 404`), dan tes 429 mengirim 3 permintaan (`expected 1, got 3`).

- [ ] **Step 4: `KUNCIAN_429` mengenal API staf paket**

Di `app/Services/PraktiquApi.php`, ganti:

```php
    // Awalan path yang 429-nya KUNCIAN, bukan sendatan sesaat — tidak diulang.
    private const KUNCIAN_429 = ['api/v1/auth/', 'api/v1/public/approvals/', 'api/v1/public/package-purchases/by-token/'];
```

dengan:

```php
    // Awalan path yang 429-nya KUNCIAN, bukan sendatan sesaat — tidak diulang.
    // api/v1/package-purchases/: kirim ulang tautan paket dibatasi 3 kali per jam per
    // pembelian (resend_rate_limited); mengulangnya hanya menahan staf ±10 detik.
    private const KUNCIAN_429 = ['api/v1/auth/', 'api/v1/public/approvals/', 'api/v1/public/package-purchases/by-token/', 'api/v1/package-purchases/'];
```

- [ ] **Step 5: Tulis `app/Services/PaketKlienApi.php`**

```php
<?php

namespace App\Services;

// Paket Klien untuk staf (spec backend docs/superpowers/specs/2026-12-18-paket-sesi-fase-3-design.md §2;
// kontrak: "Kontrak API staf" di docs/superpowers/plans/2026-12-18-paket-sesi-fase-3-be.md).
//
// Semua panggilan memakai bearer sesi staf lewat PraktiquApi::get/post, sehingga header klinik
// aktif (admin multi-klinik, mode pemilik) ikut seperti panggilan dasbor lain. Cakupan dijaga
// backend: pembelian di luar cakupan dijawab 404 purchase_not_found.
class PaketKlienApi
{
    /** Id pembelian dan item: cuid. */
    public const ID = '/^[a-z0-9]{10,40}$/';

    public function __construct(private readonly PraktiquApi $api) {}

    /**
     * Satu halaman daftar. `$filter` sudah bersih (lihat PaketKlienController::index); nilai
     * null/kosong dibuang PraktiquApi::call.
     *
     * @return array{data: list<array>, pagination: array{currentPage: int, totalPages: int, totalItems: int, itemsPerPage: int}}
     */
    public function daftar(array $filter): array
    {
        $raw = $this->api->get('api/v1/package-purchases', $filter);
        // {data, pagination} tidak dibuka PraktiquApi::unwrap (dua kunci); {data} saja dibuka jadi list.
        $rows = is_array($raw) ? (array_is_list($raw) ? $raw : (array) ($raw['data'] ?? [])) : [];
        $hal = is_array($raw) && is_array($raw['pagination'] ?? null) ? $raw['pagination'] : [];

        return [
            'data' => array_values(array_filter($rows, fn ($r) => is_array($r) && is_string($r['id'] ?? null))),
            'pagination' => [
                'currentPage' => max(1, (int) ($hal['currentPage'] ?? 1)),
                'totalPages' => max(1, (int) ($hal['totalPages'] ?? 1)),
                'totalItems' => max(0, (int) ($hal['totalItems'] ?? count($rows))),
                'itemsPerPage' => (int) ($hal['itemsPerPage'] ?? 50),
            ],
        ];
    }

    public function rincian(string $id): array
    {
        return (array) $this->api->get('api/v1/package-purchases/'.rawurlencode($id));
    }

    /** Kirim ulang email konfirmasi dengan tautan yang SAMA (keputusan 1 spec fase 3). */
    public function kirimUlang(string $id): array
    {
        return (array) $this->api->post('api/v1/package-purchases/'.rawurlencode($id).'/resend-link');
    }

    /** @return array{data: array, meta: array} */
    public function batalkan(string $id, string $reason): array
    {
        $raw = (array) $this->api->post('api/v1/package-purchases/'.rawurlencode($id).'/cancel', ['reason' => $reason]);

        return [
            // {data, meta} tetap utuh; tanpa meta PraktiquApi::unwrap sudah membuka data-nya.
            'data' => is_array($raw['data'] ?? null) ? $raw['data'] : $raw,
            'meta' => is_array($raw['meta'] ?? null) ? $raw['meta'] : [],
        ];
    }

    public function refundSelesai(string $id, ?string $note): array
    {
        return (array) $this->api->post('api/v1/package-purchases/'.rawurlencode($id).'/refund-done', ['note' => $note]);
    }
}
```

- [ ] **Step 6: Tulis `app/Http/Controllers/PaketKlienController.php`**

```php
<?php

namespace App\Http\Controllers;

use App\Services\ApiException;
use App\Services\PaketKlienApi;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * Menu Paket Klien dan Janji Manual dari kuota paket (spec BE
 * docs/superpowers/specs/2026-12-18-paket-sesi-fase-3-design.md §4).
 *
 * Penerus tipis ke /api/v1/package-purchases* dan /api/v1/clients/{id}/package-quota.
 * Siapa melihat pembelian mana dijaga backend (psikolog miliknya, admin dan resepsionis
 * kliniknya, super semua; di luar cakupan = 404). Di sini peran kasar dan bentuk dasar,
 * dengan batas yang SAMA dengan backend, supaya salah ketik ditolak tanpa satu panggilan.
 */
class PaketKlienController extends Controller
{
    private const STATUS = ['pending_payment', 'active', 'expired', 'completed', 'cancelled'];

    public function __construct(private readonly PaketKlienApi $api) {}

    /**
     * Batal pembelian dan tandai refund selesai: super admin, admin klinik ASLI
     * (canManageClinicPayment — resepsionis juga 'admin' di FE ini, dan backend menolaknya),
     * dan psikolog dalam mode pemilik (backend menjadikannya CLINIC_ADMIN lewat OWNER_ROUTES).
     * Dipakai juga DashboardController untuk menyembunyikan tombolnya.
     */
    public static function bolehKelola(): bool
    {
        $p = AuthController::profilOperasional() ?? [];

        return match ($p['role'] ?? null) {
            'super' => true,
            'admin' => ! empty($p['canManageClinicPayment']) || ! empty($p['pemilik']),
            default => false,
        };
    }

    /** Uang dalam mata uang pembelian; backend mengirim string ("1125000", "23.68"). */
    public static function uang(mixed $jumlah, string $mataUang): string
    {
        $n = is_numeric($jumlah) ? (float) $jumlah : 0.0;

        return $mataUang === 'USD' ? '$'.number_format($n, 2, '.', ',') : 'Rp'.number_format($n, 0, ',', '.');
    }

    /** Semua peran staf dasbor: super, admin (termasuk resepsionis), psikolog. */
    private function staf(): ?array
    {
        $p = AuthController::profilOperasional();

        return in_array($p['role'] ?? null, ['super', 'admin', 'psikolog'], true) ? $p : null;
    }

    private function bukanStaf(): JsonResponse
    {
        return response()->json(['message' => 'Peran Anda tidak bisa membuka Paket Klien.'], 403);
    }

    private function bukanPengelola(): JsonResponse
    {
        return response()->json(['message' => 'Hanya admin klinik dan super admin yang boleh membatalkan pembelian atau menandai refund.'], 403);
    }

    /** GET /dashboard/paket-klien?doctorId=&status=&refund=needed&q=&page= */
    public function index(Request $request): JsonResponse
    {
        if (! $p = $this->staf()) {
            return $this->bukanStaf();
        }
        $data = $request->validate([
            'doctorId' => ['nullable', 'integer', 'min:1'],
            'status' => ['nullable', 'in:'.implode(',', self::STATUS)],
            'refund' => ['nullable', 'in:needed'],
            'q' => ['nullable', 'string', 'max:100'],
            'page' => ['nullable', 'integer', 'min:1', 'max:10000'],
        ]);
        $q = trim((string) ($data['q'] ?? ''));

        try {
            return response()->json($this->api->daftar([
                // Backend selalu memakai psikolog itu sendiri; tidak dikirim supaya tidak menyesatkan log.
                'doctorId' => $p['role'] === 'psikolog' ? null : ($data['doctorId'] ?? null),
                'status' => $data['status'] ?? null,
                'refund' => $data['refund'] ?? null,
                // Backend: 2–100 karakter, satu huruf dijawab 422. Di layar satu huruf berarti "belum".
                'q' => mb_strlen($q) >= 2 ? $q : null,
                'page' => (int) ($data['page'] ?? 1),
                'perPage' => 50,
            ]));
        } catch (ApiException $e) {
            return $this->gagal($e, 'Daftar paket klien gagal dimuat.');
        }
    }

    /** GET /dashboard/paket-klien/{id} */
    public function show(string $id): JsonResponse
    {
        if (! $this->staf()) {
            return $this->bukanStaf();
        }

        try {
            return response()->json(['paket' => $this->api->rincian($id)]);
        } catch (ApiException $e) {
            return $this->gagal($e, 'Rincian pembelian gagal dimuat.');
        }
    }

    /** POST /dashboard/paket-klien/{id}/kirim-ulang — semua peran staf dalam cakupan. */
    public function kirimUlang(string $id): JsonResponse
    {
        if (! $this->staf()) {
            return $this->bukanStaf();
        }

        try {
            $res = $this->api->kirimUlang($id);
        } catch (ApiException $e) {
            return $this->gagal($e, 'Tautan gagal dikirim ulang.');
        }
        $ke = is_string($res['sentTo'] ?? null) ? $res['sentTo'] : '';

        return response()->json([
            'message' => $ke !== '' ? "Tautan paket dikirim ulang ke {$ke}." : 'Tautan paket dikirim ulang.',
            'sentTo' => $ke,
        ]);
    }

    /** POST /dashboard/paket-klien/{id}/batal — admin klinik dan super admin. */
    public function batal(Request $request, string $id): JsonResponse
    {
        if (! $this->staf()) {
            return $this->bukanStaf();
        }
        if (! self::bolehKelola()) {
            return $this->bukanPengelola();
        }
        $data = $request->validate([
            'reason' => ['required', 'string', 'max:500', function (string $atribut, mixed $nilai, \Closure $gagal) {
                if (mb_strlen(trim((string) $nilai)) < 3) {
                    $gagal('Alasan pembatalan minimal 3 karakter.');
                }
            }],
        ], [
            'reason.required' => 'Isi alasan pembatalan.',
            'reason.max' => 'Alasan pembatalan maksimal 500 karakter.',
        ]);

        try {
            $res = $this->api->batalkan($id, trim((string) $data['reason']));
        } catch (ApiException $e) {
            return $this->gagal($e, 'Pembelian gagal dibatalkan.');
        }

        $paket = $res['data'];
        $gagalBatal = array_values(array_filter((array) ($res['meta']['failedAppointmentIds'] ?? []), 'is_int'));
        $pesan = 'Pembelian dibatalkan.';
        if (($paket['refund']['status'] ?? null) === 'NEEDED') {
            $pesan .= ' Refund '.self::uang($paket['refund']['amount'] ?? null, (string) ($paket['currency'] ?? 'IDR')).' ditandai perlu diproses.';
        }
        if ($gagalBatal) {
            $pesan .= ' '.count($gagalBatal).' janji belum berhasil dibatalkan; sistem mencobanya lagi setiap jam.';
        }

        return response()->json(['message' => $pesan, 'paket' => $paket, 'gagalDibatalkan' => $gagalBatal]);
    }

    /** POST /dashboard/paket-klien/{id}/refund-selesai — admin klinik dan super admin. */
    public function refundSelesai(Request $request, string $id): JsonResponse
    {
        if (! $this->staf()) {
            return $this->bukanStaf();
        }
        if (! self::bolehKelola()) {
            return $this->bukanPengelola();
        }
        $data = $request->validate(
            ['note' => ['nullable', 'string', 'max:500']],
            ['note.max' => 'Catatan refund maksimal 500 karakter.'],
        );
        $note = trim((string) ($data['note'] ?? ''));

        try {
            $paket = $this->api->refundSelesai($id, $note !== '' ? $note : null);
        } catch (ApiException $e) {
            return $this->gagal($e, 'Refund gagal ditandai selesai.');
        }

        return response()->json(['message' => 'Refund ditandai selesai.', 'paket' => $paket]);
    }

    /** Satu kalimat per kode galat kontrak; 401 tetap 401 supaya layar mengarahkan ke login. */
    private function gagal(ApiException $e, string $bawaan): JsonResponse
    {
        if ($e->status === 401) {
            return response()->json(['message' => 'Sesi Anda berakhir. Silakan masuk lagi.'], 401);
        }
        $b = is_array($e->body) ? $e->body : [];
        $code = is_string($b['code'] ?? null) ? $b['code'] : null;
        $menit = is_numeric($b['retryAfter'] ?? null) ? max(1, (int) ceil(((int) $b['retryAfter']) / 60)) : null;

        $pesan = match ($code) {
            'purchase_not_found' => 'Pembelian ini tidak ditemukan, atau bukan milik klinik Anda.',
            'item_not_found' => 'Layanan ini bukan bagian dari paket tersebut.',
            'purchase_not_active' => 'Pembelian ini sudah tidak aktif. Muat ulang untuk melihat statusnya.',
            'client_has_no_email' => 'Klien ini belum punya email, jadi tautan tidak bisa dikirim.',
            'resend_rate_limited' => 'Tautan sudah dikirim ulang 3 kali dalam satu jam terakhir. Coba lagi '.($menit ? "sekitar {$menit} menit lagi." : 'nanti.'),
            'confirmation_email_failed' => 'Email gagal terkirim. Coba lagi sebentar lagi.',
            'forbidden' => 'Hanya admin klinik dan super admin yang boleh melakukan ini.',
            'purchase_not_cancellable' => 'Pembelian ini sudah selesai, kedaluwarsa, atau dibatalkan, jadi tidak bisa dibatalkan lagi.',
            'payment_in_progress' => 'Klien sedang membayar paket ini. Tunggu sampai pembayarannya selesai atau kedaluwarsa, lalu coba lagi.',
            'refund_not_needed' => 'Refund pembelian ini sudah ditandai selesai, atau memang tidak ada refund.',
            'quota_exhausted' => 'Kuota layanan ini di paket tersebut sudah habis.',
            'slot_taken' => 'Jam ini sudah terisi, bentrok dengan janji lain, atau ada agenda di Google Calendar psikolog. Pilih jam lain.',
            'booking_in_progress' => 'Penjadwalan sebelumnya untuk sesi ini masih diproses. Tunggu sebentar, lalu cek daftar Appointments sebelum mencoba lagi.',
            'upstream_write_rejected' => 'Sistem klinik menolak janji ini. Pilih jam lain, atau hubungi tim PraktiQu.',
            'service_unavailable' => $e->status === 422
                ? 'Layanan paket ini sudah nonaktif atau tidak lagi dibuka psikolognya.'
                : 'Sistem sedang sibuk. Coba lagi sebentar lagi.',
            'beyond_validity' => 'Tanggal ini melewati masa berlaku paket. Pilih tanggal yang lebih awal.',
            'slot_in_past' => 'Jam sudah lewat. Pilih jam lain.',
            'crosses_midnight' => 'Sesi melewati tengah malam. Pilih jam lebih awal.',
            'idempotency_key_reused' => 'Isian berubah sejak percobaan sebelumnya. Tutup lalu buka lagi modal ini untuk memulai penjadwalan baru.',
            'purchase_view_failed', 'session_key_not_recorded' => 'Sesi sudah tersimpan, tetapi jawabannya belum lengkap. Tekan tombolnya sekali lagi; sesi yang sama tidak akan dibuat dua kali.',
            'upstream_write_failed', 'upstream_misconfigured' => 'Sistem klinik sedang gangguan. Coba lagi sebentar lagi.',
            'validation_failed', 'invalid_query' => (is_string($b['detail'] ?? null) ? $b['detail'] : 'Isian ditolak sistem.').ResourceController::rincianValidasi($e->body),
            default => match (true) {
                $e->status === 403 => 'Peran Anda tidak berwenang untuk tindakan ini.',
                $e->status === 404 => 'Pembelian ini tidak ditemukan, atau bukan milik klinik Anda.',
                $e->status === 0 || $e->status >= 500 => 'Sistem sedang sibuk. Coba lagi sebentar lagi.',
                default => $bawaan,
            },
        };
        logger()->warning("[paket-klien] backend menolak → {$e->status}", ['code' => $code]);

        return response()->json(array_filter(['message' => $pesan, 'code' => $code], fn ($v) => $v !== null), self::UPSTREAM_REJECTED);
    }
}
```

- [ ] **Step 7: Daftarkan rute**

Di `routes/web.php`, tambahkan impor sesudah `use App\Http\Controllers\PaketBookingController;`:

```php
use App\Http\Controllers\PaketKlienController;
```

Di grup `Route::middleware(['staff:any', 'klinik.halaman'])`, tepat sesudah baris `Route::delete('/dashboard/paket/{id}', …);`:

```php
    // Paket Klien (spec backend 2026-12-18 §4): pembelian paket klien, rinciannya, dan aksi
    // staf. Batal dan refund hanya admin klinik dan super (PaketKlienController::bolehKelola).
    Route::get('/dashboard/paket-klien', [PaketKlienController::class, 'index']);
    Route::get('/dashboard/paket-klien/{id}', [PaketKlienController::class, 'show'])->where('id', '[a-z0-9]{10,40}');
    Route::post('/dashboard/paket-klien/{id}/kirim-ulang', [PaketKlienController::class, 'kirimUlang'])
        ->where('id', '[a-z0-9]{10,40}')->middleware('throttle:10,1');
    Route::post('/dashboard/paket-klien/{id}/batal', [PaketKlienController::class, 'batal'])->where('id', '[a-z0-9]{10,40}');
    Route::post('/dashboard/paket-klien/{id}/refund-selesai', [PaketKlienController::class, 'refundSelesai'])->where('id', '[a-z0-9]{10,40}');
```

- [ ] **Step 8: Jalankan tes, pastikan lulus**

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3
docker run --rm -v "$PWD/..":/pf -v "$PWD/../main/vendor":/pf/paket-sesi-fase-3/vendor \
  -w /pf/paket-sesi-fase-3 php:8.4-cli php vendor/bin/phpunit --no-coverage --filter 'PaketKlienTest|PraktiquApiLoggingTest'
```

Expected: PASS semua (`OK (… tests, … assertions)`).

Kalau `test_sesi_habis_dijawab_401` gagal karena `staff:any` sudah menjawab sesi mati lebih dulu (mis. 302/401 dari middleware), ganti asersinya dengan status yang dijawab middleware itu (`assertStatus(401)` tetap benar untuk permintaan JSON ke rute dasbor lain; lihat `SesiHabisTest`). Jangan mengubah controller untuk itu.

- [ ] **Step 9: Commit**

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3
git add app/Services/PaketKlienApi.php app/Http/Controllers/PaketKlienController.php app/Services/PraktiquApi.php routes/web.php tests/Feature/PaketKlienTest.php tests/Feature/PraktiquApiLoggingTest.php
git commit -m "feat(paket-klien): API staf paket dan endpoint daftar, rincian, kirim ulang, batal, refund

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Endpoint Janji Manual dari kuota (kuota klien, jam per tanggal, jadwalkan)

**Files:**
- Modify: `app/Services/PaketKlienApi.php`, `app/Http/Controllers/PaketKlienController.php`, `routes/web.php`
- Test: `tests/Feature/JanjiManualKuotaTest.php`

**Interfaces:**
- Consumes (backend): kontrak endpoint 6 (`GET /api/v1/clients/{id}/package-quota`), 7 (`GET /api/v1/package-purchases/{id}/slots`), 8 (`POST /api/v1/package-purchases/{id}/sessions`). Dari Task 1: `PaketKlienApi::ID`, `PaketKlienController::staf()`, `bukanStaf()`, `gagal()`.
- Produces dari `PaketKlienApi`:
  - `kuota(int $clientId): array` → `list<QuotaFe>` dengan `QuotaFe = ['purchaseId' => string, 'packageName' => string, 'professional' => ['id' => int, 'name' => string], 'clinicId' => int, 'expiresAt' => ?string, 'lastDate' => string, 'items' => list<['purchaseItemId' => string, 'serviceId' => int, 'serviceName' => string, 'durationMinutes' => int, 'quantity' => int, 'remaining' => int]>]` (hanya item bersisa > 0; pembelian tanpa item bersisa dibuang)
  - `slotTanggal(string $id, string $itemId, string $date): array` → `['times' => string[] 'HH:MM' urut, 'live' => bool, 'lastDate' => ?string, 'unavailable'?: true, 'error'?: string]` (melempar ulang hanya `ApiException` 401)
  - `jadwalkan(string $id, array $body, ?string $kunci): array` → `['appointmentId' => int, 'purchase' => StaffPurchaseDetail]`
  - `static kunci(?string $percobaan, string $id, array $body): ?string` → `'fe-paket-staf-'.sha256` atau null
- Produces (rute FE):
  - `GET /dashboard/paket-klien/kuota?clientId=` → `{ kuota: QuotaFe[] }`; galat 424/401/422
  - `GET /dashboard/paket-klien/{id}/slot?purchaseItemId=&date=` → bentuk `/dashboard/appointments/slots`: `{ times, live, lastDate, unavailable? , error? }`
  - `POST /dashboard/paket-klien/{id}/sesi` `{ purchaseItemId, date, startTime 'HH:MM', outsideSchedule?, konfirmasiPsikolog?, notes? (≤ 1000), percobaan? }` → 201 `{ ok: true, message, appointmentId, paket }`; galat 422 `{ message }` (konfirmasi/kelipatan 5), 424 `{ message, code }`

- [ ] **Step 1: Tulis tes yang gagal**

`tests/Feature/JanjiManualKuotaTest.php`:

```php
<?php
// tests/Feature/JanjiManualKuotaTest.php

namespace Tests\Feature;

use App\Http\Controllers\AuthController;
use App\Services\PraktiquApi;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

// Janji Manual dari kuota paket (spec BE 2026-12-18-paket-sesi-fase-3-design.md §4):
// kuota klien setelah klien dipilih, jam per tanggal dari endpoint slot staf, dan
// penjadwalan yang langsung BOOKED tanpa tagihan.
class JanjiManualKuotaTest extends TestCase
{
    private const PEMBELIAN = 'clpembelian000000000000002';

    private const ITEM = 'clpitem0000000000000000002';

    private function staf(string $role = 'admin', array $extra = []): array
    {
        return [
            PraktiquApi::TOKEN_KEY => 'tok',
            PraktiquApi::PROFILE_KEY => array_merge([
                'v' => AuthController::PROFILE_VERSION, 'role' => $role, 'name' => 'Rina Staf', 'userId' => 9, 'practiceId' => '4',
            ], $extra),
        ];
    }

    private function kuotaBackend(): array
    {
        return [
            [
                'purchaseId' => self::PEMBELIAN, 'packageName' => 'Paket Terapi 4 Sesi',
                'professional' => ['id' => 34, 'name' => 'Dianda Azani'], 'clinicId' => 4,
                'expiresAt' => '2027-03-10T16:59:59.999Z', 'lastDate' => '2027-03-10',
                'items' => [
                    ['purchaseItemId' => self::ITEM, 'mappingId' => 502, 'serviceId' => 3002, 'serviceName' => 'Konseling Individu',
                        'durationMinutes' => 60, 'quantity' => 4, 'remaining' => 3],
                    ['purchaseItemId' => 'clpitemhabis000000000000001', 'mappingId' => 501, 'serviceId' => 3001, 'serviceName' => 'Tes Psikologi',
                        'durationMinutes' => 120, 'quantity' => 1, 'remaining' => 0],
                ],
            ],
            ['purchaseId' => 'BUKAN-CUID', 'items' => []],
        ];
    }

    private function rincian(): array
    {
        return [
            'id' => self::PEMBELIAN, 'status' => 'active', 'packageName' => 'Paket Terapi 4 Sesi', 'currency' => 'IDR',
            'items' => [['id' => self::ITEM, 'serviceName' => 'Konseling Individu', 'durationMinutes' => 60, 'quantity' => 4,
                'used' => 2, 'remaining' => 2, 'available' => true]],
            'sessions' => [], 'refund' => ['status' => 'NONE'],
        ];
    }

    private function badan(Request $r): array
    {
        return json_decode($r->body(), true) ?: [];
    }

    private function isi(array $over = []): array
    {
        return array_merge([
            'purchaseItemId' => self::ITEM, 'date' => '2026-12-22', 'startTime' => '10:00',
            'outsideSchedule' => false, 'percobaan' => 'nonce-percobaan-0001',
        ], $over);
    }

    public function test_kuota_dinormalisasi_dan_item_habis_dibuang(): void
    {
        Http::fake(['*/api/v1/clients/77/package-quota' => Http::response(['data' => $this->kuotaBackend()])]);

        $this->withSession($this->staf())->getJson('/dashboard/paket-klien/kuota?clientId=77')
            ->assertOk()
            ->assertJsonCount(1, 'kuota')
            ->assertJsonPath('kuota.0.purchaseId', self::PEMBELIAN)
            ->assertJsonPath('kuota.0.lastDate', '2027-03-10')
            ->assertJsonPath('kuota.0.professional.id', 34)
            ->assertJsonCount(1, 'kuota.0.items')
            ->assertJsonPath('kuota.0.items.0.serviceId', 3002)
            ->assertJsonPath('kuota.0.items.0.durationMinutes', 60);

        Http::assertSent(fn (Request $r) => $r->hasHeader('Authorization', 'Bearer tok') && $r->hasHeader('X-Praktiqu-Clinic-Id', '4'));
    }

    public function test_kuota_gagal_dijawab_non_2xx_supaya_layar_jalan_tanpa_pilihan(): void
    {
        Http::fake(['*/package-quota' => Http::response(['status' => 403, 'code' => 'forbidden'], 403)]);

        $this->withSession($this->staf())->getJson('/dashboard/paket-klien/kuota?clientId=77')->assertStatus(424);
    }

    public function test_kuota_tanpa_klien_ditolak_tanpa_panggilan(): void
    {
        Http::fake();

        $this->withSession($this->staf())->getJson('/dashboard/paket-klien/kuota?clientId=abc')->assertStatus(422);

        Http::assertNothingSent();
    }

    public function test_jam_satu_tanggal_dalam_bentuk_janji_manual(): void
    {
        Http::fake(['*/api/v1/package-purchases/'.self::PEMBELIAN.'/slots*' => Http::response(['data' => [
            'purchaseItemId' => self::ITEM, 'lastDate' => '2027-03-10',
            'days' => [['date' => '2026-12-22', 'slots' => [
                ['date' => '2026-12-22', 'startTime' => '13:00:00', 'endTime' => '14:00:00'],
                ['date' => '2026-12-22', 'startTime' => '10:00:00', 'endTime' => '11:00:00'],
            ]]],
        ]])]);

        $this->withSession($this->staf())
            ->getJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/slot?purchaseItemId='.self::ITEM.'&date=2026-12-22')
            ->assertOk()
            ->assertExactJson(['times' => ['10:00', '13:00'], 'live' => true, 'lastDate' => '2027-03-10']);

        Http::assertSent(function (Request $r) {
            parse_str((string) parse_url($r->url(), PHP_URL_QUERY), $q);

            return $q === ['purchaseItemId' => self::ITEM, 'from' => '2026-12-22', 'to' => '2026-12-22'];
        });
    }

    public function test_pembelian_tidak_aktif_ditandai_tidak_dilayani(): void
    {
        Http::fake(['*/slots*' => Http::response(['data' => ['purchaseItemId' => self::ITEM, 'lastDate' => null, 'days' => []]])]);

        $this->withSession($this->staf())
            ->getJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/slot?purchaseItemId='.self::ITEM.'&date=2026-12-22')
            ->assertOk()->assertJsonPath('unavailable', true)->assertJsonPath('times', []);
    }

    public function test_item_bukan_milik_pembelian_ditandai_tidak_dilayani(): void
    {
        Http::fake(['*/slots*' => Http::response(['status' => 404, 'code' => 'item_not_found'], 404)]);

        $this->withSession($this->staf())
            ->getJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/slot?purchaseItemId='.self::ITEM.'&date=2026-12-22')
            ->assertOk()->assertJsonPath('unavailable', true);
    }

    public function test_jam_gagal_dimuat_dibedakan_dari_jadwal_penuh(): void
    {
        Http::fake(['*/slots*' => Http::response(['status' => 500, 'code' => 'boom'], 500)]);

        $this->withSession($this->staf())
            ->getJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/slot?purchaseItemId='.self::ITEM.'&date=2026-12-22')
            ->assertOk()->assertJsonPath('live', false)->assertJsonPath('error', 'Jam paket gagal dimuat. Coba lagi sebentar.');
    }

    public function test_jadwalkan_mengirim_badan_kontrak_dan_idempotency_key_yang_stabil(): void
    {
        Http::fake(['*/api/v1/package-purchases/'.self::PEMBELIAN.'/sessions' => Http::response(['data' => [
            'appointmentId' => 9512, 'purchase' => $this->rincian(),
        ]], 201)]);

        $this->withSession($this->staf())->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/sesi', $this->isi())
            ->assertCreated()
            ->assertJsonPath('appointmentId', 9512)
            ->assertJsonPath('message', 'Sesi paket dijadwalkan: Selasa, 22 Desember 2026, 10:00 WIB. Lunas via paket, tanpa tagihan. Sisa 2 dari 4 sesi Konseling Individu.');
        $this->withSession($this->staf())->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/sesi', $this->isi())->assertCreated();

        $kunci = [];
        Http::assertSent(function (Request $r) use (&$kunci) {
            $kunci[] = $r->header('Idempotency-Key')[0] ?? null;

            return $this->badan($r) === ['purchaseItemId' => self::ITEM, 'date' => '2026-12-22', 'startTime' => '10:00', 'outsideSchedule' => false];
        });
        $this->assertCount(2, $kunci);
        $this->assertSame($kunci[0], $kunci[1]);
        $this->assertStringStartsWith('fe-paket-staf-', (string) $kunci[0]);
    }

    public function test_catatan_diteruskan_ke_backend(): void
    {
        Http::fake(['*/sessions' => Http::response(['data' => ['appointmentId' => 9512, 'purchase' => $this->rincian()]], 201)]);

        $this->withSession($this->staf())
            ->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/sesi', $this->isi(['notes' => 'Klien minta sesi daring']))
            ->assertCreated();
        $this->withSession($this->staf())
            ->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/sesi', $this->isi(['notes' => str_repeat('a', 1001)]))
            ->assertStatus(422);

        Http::assertSentCount(1);
        Http::assertSent(fn (Request $r) => ($this->badan($r)['notes'] ?? null) === 'Klien minta sesi daring');
    }

    public function test_tanpa_percobaan_tanpa_idempotency_key(): void
    {
        Http::fake(['*/sessions' => Http::response(['data' => ['appointmentId' => 9512, 'purchase' => $this->rincian()]], 201)]);

        $this->withSession($this->staf())->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/sesi', $this->isi(['percobaan' => null]))
            ->assertCreated();

        Http::assertSent(fn (Request $r) => ! $r->hasHeader('Idempotency-Key'));
    }

    public function test_di_luar_jadwal_admin_wajib_konfirmasi_tanpa_panggilan(): void
    {
        Http::fake();

        $this->withSession($this->staf())
            ->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/sesi', $this->isi(['outsideSchedule' => true, 'startTime' => '19:00']))
            ->assertStatus(422)
            ->assertJsonPath('message', 'Centang konfirmasi bahwa jam ini sudah disepakati dengan psikolog.');

        Http::assertNothingSent();
    }

    public function test_di_luar_jadwal_harus_kelipatan_lima_menit(): void
    {
        Http::fake();

        $this->withSession($this->staf())
            ->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/sesi', $this->isi(['outsideSchedule' => true, 'konfirmasiPsikolog' => true, 'startTime' => '19:03']))
            ->assertStatus(422)
            ->assertJsonPath('message', 'Jam mulai harus kelipatan 5 menit.');

        Http::assertNothingSent();
    }

    public function test_di_luar_jadwal_psikolog_tanpa_konfirmasi_diteruskan(): void
    {
        Http::fake(['*/sessions' => Http::response(['data' => ['appointmentId' => 9513, 'purchase' => $this->rincian()]], 201)]);

        $this->withSession($this->staf('psikolog', ['professionalId' => 34, 'practiceId' => null]))
            ->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/sesi', $this->isi(['outsideSchedule' => true, 'startTime' => '19:00']))
            ->assertCreated();

        Http::assertSent(fn (Request $r) => ($this->badan($r)['outsideSchedule'] ?? null) === true && ($this->badan($r)['startTime'] ?? null) === '19:00');
    }

    public function test_kode_galat_backend_menjadi_kalimat(): void
    {
        $kasus = [
            [409, 'quota_exhausted', 'Kuota layanan ini di paket tersebut sudah habis.'],
            [409, 'purchase_not_active', 'Pembelian ini sudah tidak aktif. Muat ulang untuk melihat statusnya.'],
            [409, 'slot_taken', 'Jam ini sudah terisi, bentrok dengan janji lain, atau ada agenda di Google Calendar psikolog. Pilih jam lain.'],
            [422, 'beyond_validity', 'Tanggal ini melewati masa berlaku paket. Pilih tanggal yang lebih awal.'],
            [422, 'service_unavailable', 'Layanan paket ini sudah nonaktif atau tidak lagi dibuka psikolognya.'],
            [503, 'session_key_not_recorded', 'Sesi sudah tersimpan, tetapi jawabannya belum lengkap. Tekan tombolnya sekali lagi; sesi yang sama tidak akan dibuat dua kali.'],
        ];
        $jawab = null;
        Http::fake(function () use (&$jawab) {
            return $jawab;
        });
        foreach ($kasus as [$status, $code, $pesan]) {
            $jawab = Http::response(['status' => $status, 'code' => $code], $status);

            $this->withSession($this->staf())->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/sesi', $this->isi())
                ->assertStatus(424)
                ->assertJsonPath('code', $code)
                ->assertJsonPath('message', $pesan);
        }
    }

    public function test_badan_tidak_sah_ditolak_tanpa_panggilan(): void
    {
        Http::fake();

        $this->withSession($this->staf())
            ->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/sesi', $this->isi(['startTime' => '25:00']))
            ->assertStatus(422);
        $this->withSession($this->staf())
            ->postJson('/dashboard/paket-klien/'.self::PEMBELIAN.'/sesi', $this->isi(['purchaseItemId' => 'X']))
            ->assertStatus(422);

        Http::assertNothingSent();
    }
}
```

Loop galat memakai satu `Http::fake` berpenutup yang membaca `$jawab` lewat referensi: memanggil `Http::fake` berulang dengan pola yang sama tidak menjamin aturan terbaru yang menang.

- [ ] **Step 2: Jalankan tes, pastikan gagal**

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3
docker run --rm -v "$PWD/..":/pf -v "$PWD/../main/vendor":/pf/paket-sesi-fase-3/vendor \
  -w /pf/paket-sesi-fase-3 php:8.4-cli php vendor/bin/phpunit --no-coverage --filter JanjiManualKuotaTest
```

Expected: FAIL — rute `kuota`, `slot`, `sesi` belum ada (404). Catatan: `/dashboard/paket-klien/kuota` saat ini tidak cocok dengan rute `{id}` (5 karakter < 10), jadi 404, bukan salah dibaca sebagai rincian.

- [ ] **Step 3: Tambahkan method ke `app/Services/PaketKlienApi.php`**

Sisipkan sebelum kurung kurawal penutup kelas:

```php
    /**
     * Pembelian aktif bersisa milik klien ini, dalam cakupan staf, untuk pilihan "Pakai kuota
     * paket" di Janji Manual. Hanya yang bisa langsung dipakai: id sah, lastDate ada, dan
     * minimal satu item bersisa. Urutan backend (kedaluwarsa paling dulu di atas) dipertahankan.
     */
    public function kuota(int $clientId): array
    {
        $raw = $this->api->get('api/v1/clients/'.$clientId.'/package-quota');

        $out = [];
        foreach (is_array($raw) && array_is_list($raw) ? $raw : [] as $p) {
            if (! is_array($p) || ! is_string($p['purchaseId'] ?? null) || ! preg_match(self::ID, $p['purchaseId'])
                || ! is_string($p['lastDate'] ?? null)) {
                continue;
            }
            $items = [];
            foreach ((array) ($p['items'] ?? []) as $i) {
                if (! is_array($i) || ! is_string($i['purchaseItemId'] ?? null) || ! preg_match(self::ID, $i['purchaseItemId'])
                    || (int) ($i['remaining'] ?? 0) <= 0) {
                    continue;
                }
                $items[] = [
                    'purchaseItemId' => $i['purchaseItemId'],
                    'serviceId' => (int) ($i['serviceId'] ?? 0),
                    'serviceName' => (string) ($i['serviceName'] ?? ''),
                    'durationMinutes' => (int) ($i['durationMinutes'] ?? 0),
                    'quantity' => (int) ($i['quantity'] ?? 0),
                    'remaining' => (int) $i['remaining'],
                ];
            }
            if (! $items) {
                continue;
            }
            $psikolog = is_array($p['professional'] ?? null) ? $p['professional'] : [];
            $out[] = [
                'purchaseId' => $p['purchaseId'],
                'packageName' => (string) ($p['packageName'] ?? ''),
                'professional' => ['id' => (int) ($psikolog['id'] ?? 0), 'name' => (string) ($psikolog['name'] ?? '')],
                'clinicId' => (int) ($p['clinicId'] ?? 0),
                'expiresAt' => is_string($p['expiresAt'] ?? null) ? $p['expiresAt'] : null,
                'lastDate' => $p['lastDate'],
                'items' => $items,
            ];
        }

        return $out;
    }

    /**
     * Jam satu tanggal untuk satu item, dalam bentuk yang sama dengan /dashboard/appointments/slots
     * (`times`, `live`, `unavailable`), supaya pemilih jam Janji Manual dipakai apa adanya.
     * lastDate null = pembelian tidak aktif atau layanannya tidak tersedia (kontrak endpoint 7).
     *
     * @throws ApiException hanya untuk 401 (sesi habis)
     */
    public function slotTanggal(string $id, string $itemId, string $date): array
    {
        try {
            $raw = $this->api->get('api/v1/package-purchases/'.rawurlencode($id).'/slots', [
                'purchaseItemId' => $itemId, 'from' => $date, 'to' => $date,
            ]);
        } catch (ApiException $e) {
            if ($e->status === 401) {
                throw $e;
            }
            if (in_array($e->status, [400, 404], true)) {
                return ['times' => [], 'live' => true, 'lastDate' => null, 'unavailable' => true];
            }
            logger()->warning('[paket-klien] jam paket gagal dimuat: '.$e->getMessage());

            return ['times' => [], 'live' => false, 'lastDate' => null, 'error' => 'Jam paket gagal dimuat. Coba lagi sebentar.'];
        }

        $lastDate = is_array($raw) && is_string($raw['lastDate'] ?? null) ? $raw['lastDate'] : null;
        if ($lastDate === null) {
            return ['times' => [], 'live' => true, 'lastDate' => null, 'unavailable' => true];
        }
        $jam = [];
        foreach ((array) ($raw['days'] ?? []) as $d) {
            if (! is_array($d) || ($d['date'] ?? null) !== $date) {
                continue;
            }
            foreach ((array) ($d['slots'] ?? []) as $s) {
                if (is_array($s) && is_string($s['startTime'] ?? null) && preg_match('/^\d{2}:\d{2}/', $s['startTime'])) {
                    $jam[] = substr($s['startTime'], 0, 5);
                }
            }
        }
        $jam = array_values(array_unique($jam));
        sort($jam);

        return ['times' => $jam, 'live' => true, 'lastDate' => $lastDate];
    }

    /** Janji Manual dari kuota: langsung BOOKED, tanpa pembayaran (kontrak endpoint 8). */
    public function jadwalkan(string $id, array $body, ?string $kunci): array
    {
        $headers = $kunci !== null ? ['Idempotency-Key' => $kunci] : [];

        return (array) $this->api->post('api/v1/package-purchases/'.rawurlencode($id).'/sessions', $body, [], $headers);
    }

    /**
     * Idempotency-Key satu penjadwalan: nonce percobaan modal + pembelian + isi kiriman. Kiriman
     * identik (tombol ditekan lagi setelah gagal ambigu) di-replay backend; isian yang berubah
     * menjadi penjadwalan baru, bukan 422 idempotency_key_reused. Panjang 78 ≤ 128.
     */
    public static function kunci(?string $percobaan, string $id, array $body): ?string
    {
        $percobaan = trim((string) $percobaan);
        if ($percobaan === '') {
            return null;
        }

        return 'fe-paket-staf-'.hash('sha256', $percobaan.'|'.$id.'|'.json_encode($body));
    }
```

- [ ] **Step 4: Tambahkan method ke `app/Http/Controllers/PaketKlienController.php`**

Tambahkan impor di atas kelas:

```php
use Illuminate\Support\Carbon;
```

Sisipkan sesudah method `refundSelesai` (sebelum `gagal`):

```php
    /** GET /dashboard/paket-klien/kuota?clientId= — pilihan "Pakai kuota paket" di Janji Manual. */
    public function kuota(Request $request): JsonResponse
    {
        if (! $this->staf()) {
            return $this->bukanStaf();
        }
        $data = $request->validate(['clientId' => ['required', 'integer', 'min:1']]);

        try {
            return response()->json(['kuota' => $this->api->kuota((int) $data['clientId'])]);
        } catch (ApiException $e) {
            // Layar membaca jawaban non-2xx sebagai "gagal" dan menjalankan Janji Manual biasa.
            return $this->gagal($e, 'Kuota paket klien gagal dimuat.');
        }
    }

    /** GET /dashboard/paket-klien/{id}/slot?purchaseItemId=&date= — jam satu tanggal. */
    public function slot(Request $request, string $id): JsonResponse
    {
        if (! $this->staf()) {
            return $this->bukanStaf();
        }
        $data = $request->validate([
            'purchaseItemId' => ['required', 'regex:'.PaketKlienApi::ID],
            'date' => ['required', 'date_format:Y-m-d'],
        ]);

        try {
            return response()->json($this->api->slotTanggal($id, $data['purchaseItemId'], $data['date']));
        } catch (ApiException $e) {
            return $this->gagal($e, 'Jam paket gagal dimuat.');
        }
    }

    /**
     * POST /dashboard/paket-klien/{id}/sesi — Janji Manual dari kuota: langsung terjadwal,
     * tanpa tagihan dan tanpa persetujuan psikolog (keputusan 4 spec fase 3).
     *
     * Di luar jadwal mengikuti aturan Janji Manual: selain psikolog wajib mencentang
     * konfirmasi, dan jam kelipatan 5 menit seperti isian jamnya. Sesi Dadakan TIDAK dibuat:
     * backend sendiri memeriksa masa depan dan bentrok janji untuk outsideSchedule.
     */
    public function sesi(Request $request, string $id): JsonResponse
    {
        if (! $p = $this->staf()) {
            return $this->bukanStaf();
        }
        $data = $request->validate([
            'purchaseItemId' => ['required', 'regex:'.PaketKlienApi::ID],
            'date' => ['required', 'date_format:Y-m-d'],
            'startTime' => ['required', 'regex:/^([01]\d|2[0-3]):[0-5]\d$/'],
            'outsideSchedule' => ['nullable', 'boolean'],
            'konfirmasiPsikolog' => ['nullable', 'boolean'],
            // Catatan janji, sama dengan Janji Manual biasa (kontrak: ≤ 1000, tidak dipangkas backend).
            'notes' => ['nullable', 'string', 'max:1000'],
            'percobaan' => ['nullable', 'string', 'regex:/^[A-Za-z0-9-]{16,64}$/'],
        ], [
            'notes.max' => 'Catatan paling panjang 1000 karakter.',
            'purchaseItemId.required' => 'Pilih layanan dari paket.',
            'purchaseItemId.regex' => 'Pilih layanan dari paket.',
            'startTime.required' => 'Pilih jam sesi.',
            'startTime.regex' => 'Jam mulai harus berformat JJ:MM.',
        ]);
        $luar = ! empty($data['outsideSchedule']);
        if ($luar && $p['role'] !== 'psikolog' && empty($data['konfirmasiPsikolog'])) {
            return response()->json(['message' => 'Centang konfirmasi bahwa jam ini sudah disepakati dengan psikolog.'], 422);
        }
        if ($luar && ((int) substr($data['startTime'], 3, 2)) % 5 !== 0) {
            return response()->json(['message' => 'Jam mulai harus kelipatan 5 menit.'], 422);
        }

        $body = [
            'purchaseItemId' => $data['purchaseItemId'],
            'date' => $data['date'],
            'startTime' => $data['startTime'],
            'outsideSchedule' => $luar,
        ];
        if (($data['notes'] ?? null) !== null && $data['notes'] !== '') {
            $body['notes'] = $data['notes'];
        }
        try {
            $res = $this->api->jadwalkan($id, $body, PaketKlienApi::kunci($data['percobaan'] ?? null, $id, $body));
        } catch (ApiException $e) {
            return $this->gagal($e, 'Sesi paket gagal dijadwalkan.');
        }

        $paket = is_array($res['purchase'] ?? null) ? $res['purchase'] : [];
        $item = collect($paket['items'] ?? [])->first(fn ($i) => is_array($i) && ($i['id'] ?? null) === $data['purchaseItemId']);
        $tanggal = Carbon::createFromFormat('Y-m-d', $data['date'])->locale('id')->translatedFormat('l, j F Y');
        $pesan = "Sesi paket dijadwalkan: {$tanggal}, {$data['startTime']} WIB. Lunas via paket, tanpa tagihan.";
        if (is_array($item)) {
            $pesan .= ' Sisa '.(int) ($item['remaining'] ?? 0).' dari '.(int) ($item['quantity'] ?? 0).' sesi '.($item['serviceName'] ?? '').'.';
        }

        return response()->json([
            'ok' => true,
            'message' => $pesan,
            'appointmentId' => $res['appointmentId'] ?? null,
            'paket' => $paket ?: null,
        ], 201);
    }
```

- [ ] **Step 5: Daftarkan rute**

Di `routes/web.php`, ganti baris rute Paket Klien yang ditambahkan Task 1 Step 7 dengan blok lengkap ini (`kuota` sebelum `{id}`):

```php
    // Paket Klien (spec backend 2026-12-18 §4): pembelian paket klien, rinciannya, dan aksi
    // staf. Batal dan refund hanya admin klinik dan super (PaketKlienController::bolehKelola).
    // `kuota` didaftarkan lebih dulu: id pembelian 10–40 huruf kecil/angka, "kuota" hanya 5.
    Route::get('/dashboard/paket-klien', [PaketKlienController::class, 'index']);
    Route::get('/dashboard/paket-klien/kuota', [PaketKlienController::class, 'kuota']);
    Route::get('/dashboard/paket-klien/{id}', [PaketKlienController::class, 'show'])->where('id', '[a-z0-9]{10,40}');
    Route::post('/dashboard/paket-klien/{id}/kirim-ulang', [PaketKlienController::class, 'kirimUlang'])
        ->where('id', '[a-z0-9]{10,40}')->middleware('throttle:10,1');
    Route::post('/dashboard/paket-klien/{id}/batal', [PaketKlienController::class, 'batal'])->where('id', '[a-z0-9]{10,40}');
    Route::post('/dashboard/paket-klien/{id}/refund-selesai', [PaketKlienController::class, 'refundSelesai'])->where('id', '[a-z0-9]{10,40}');
    // Janji Manual "Pakai kuota paket": jam per tanggal dari slot staf, lalu jadwalkan.
    Route::get('/dashboard/paket-klien/{id}/slot', [PaketKlienController::class, 'slot'])->where('id', '[a-z0-9]{10,40}');
    // Bukan throttle:booking-submit (5 per 15 menit per IP, kalimatnya untuk pasien): staf
    // satu klinik berbagi IP dan bisa menjadwalkan beberapa sesi berturut-turut.
    Route::post('/dashboard/paket-klien/{id}/sesi', [PaketKlienController::class, 'sesi'])
        ->where('id', '[a-z0-9]{10,40}')->middleware('throttle:30,1');
```

- [ ] **Step 6: Jalankan tes, pastikan lulus**

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3
docker run --rm -v "$PWD/..":/pf -v "$PWD/../main/vendor":/pf/paket-sesi-fase-3/vendor \
  -w /pf/paket-sesi-fase-3 php:8.4-cli php vendor/bin/phpunit --no-coverage --filter 'JanjiManualKuotaTest|PaketKlienTest'
```

Expected: PASS semua. `test_jam_gagal_dimuat_dibedakan_dari_jadwal_penuh` memakan ±1 detik (GET 500 diulang dua kali dengan jeda 250 ms dan 500 ms); itu perilaku `PraktiquApi` yang benar.

- [ ] **Step 7: Commit**

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3
git add app/Services/PaketKlienApi.php app/Http/Controllers/PaketKlienController.php routes/web.php tests/Feature/JanjiManualKuotaTest.php
git commit -m "feat(janji-manual): endpoint kuota paket, jam per tanggal, dan penjadwalan dari kuota

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Logika layar Paket Klien (`public/js/paket-klien.js`)

**Files:**
- Create: `public/js/paket-klien.js`
- Test: `tests/js/paket-klien.test.mjs`

**Interfaces:**
- Consumes (rute FE Task 1): `GET /dashboard/paket-klien?…` → `{ data, pagination }`; `GET /dashboard/paket-klien/{id}` → `{ paket }`; `POST …/kirim-ulang` (badan `{}`), `POST …/batal` `{ reason }`, `POST …/refund-selesai` `{ note }` → `{ message, paket? }`; galat `{ message }`. Plus `GET /dashboard/psikolog-klinik` → `{ psikolog: [{ id, name }] }` (sudah ada, admin saja). Dari dashApp lewat cakupan Alpine: `doctors` (super).
- Produces `window.PaketKlien` (bantuan murni, dipakai Task 4 markup dan Task 5 dashApp):
  - `uang(jumlah: string|number|null, mataUang: 'IDR'|'USD'): string` → `"Rp1.125.000"`, `"$23.68"`, `"—"`
  - `harga(row): string` (USD pakai `priceUsd`)
  - `tanggal(isoAtauYmd: string|null): string` → `"10 Mar 2027"` (tanggal WIB untuk ISO), `"—"`
  - `berlaku(row): string` → tanggal `expiresAt` atau `"Tanpa batas"`
  - `sisaKuota(row): string` → `"3 dari 4"`
  - `labelStatus(s)`, `warnaStatus(s)`, `labelJanji(s)`, `labelKuota(s)`, `labelAsal(s)`, `labelBatal(s)`: string
  - `queryDaftar(filter: {doctorId, status, refund: bool, q}, halaman: number): string`
  - `bolehKirimUlang(d)`, `bolehBatal(d, kelola)`, `bolehRefund(d, kelola)`: boolean
  - `kalimatRefundBatal(d): string`
  - `kuotaTerpilih(kuota: QuotaFe[], purchaseId: string, itemId: string): { purchase, item } | null`
  - `labelPembelianKuota(p): string`, `labelItemKuota(i): string`
- Produces `window.paketKlien(opsi: { peran: 'super'|'admin'|'psikolog', bolehKelola: boolean })` → objek Alpine dengan keadaan berawalan `pk`:
  - data: `pkPeran, pkKelola, pkBaris, pkHal, pkFilter {doctorId, status, refund, q}, pkMemuat, pkDibuka, pkGalat, pkPsikolog, pkRinciId, pkRinci, pkRinciMemuat, pkRinciGalat, pkAksi ('' | 'kirim' | 'batal' | 'refund'), pkAlasan, pkCatatan, pkSibuk, pkPesan, pkPesanGalat`
  - getter: `pkBolehFilterPsikolog, pkBolehKirimUlang, pkBolehBatal, pkBolehRefund, pkKalimatBatal, pkAlasanSah, pkCatatanSah, pkAdaSebelumnya, pkAdaBerikutnya`
  - method: `pkMuatPertama(), pkMuat(halaman), pkCari(), pkSebelumnya(), pkBerikutnya(), pkMuatPsikolog(), pkBuka(row), pkTutup(), pkMulaiAksi(a), pkTutupAksi(), pkKirimUlang(), pkBatalkan(), pkTandaiRefund()`
  - semua fungsi label `PaketKlien` juga tersedia sebagai properti komponen (`uang`, `tanggal`, `labelStatus`, …) untuk markup.

- [ ] **Step 1: Tulis tes yang gagal**

`tests/js/paket-klien.test.mjs`:

```js
// tests/js/paket-klien.test.mjs
// Komponen Alpine paketKlien() dan bantuan PaketKlien dari public/js/paket-klien.js,
// dijalankan apa adanya dengan fetch palsu yang meniru PaketKlienController.
//
// Yang dibuktikan:
//  - uang IDR/USD, tanggal WIB, "3 dari 4", "Tanpa batas";
//  - query daftar: refund=needed, q minimal 2 huruf, halaman;
//  - tombol per peran: resepsionis/psikolog hanya kirim ulang, batal untuk active/pending, refund untuk NEEDED;
//  - kalimat refund di dialog batal dari refundPreview;
//  - daftar dimuat sekali, jawaban basi dibuang, galat tampil;
//  - batal mengirim alasan yang dipangkas dan mengganti rincian dengan jawaban server;
//  - pilihan kuota Janji Manual.
// Jalankan: node tests/js/paket-klien.test.mjs
// Spec: docs/superpowers/specs/2026-12-18-paket-sesi-fase-3-design.md (repo backend) §4

import { readFileSync } from 'node:fs';
import { runInThisContext } from 'node:vm';

globalThis.window = globalThis;
globalThis.document = { querySelector: (s) => (s === 'meta[name="csrf-token"]' ? { content: 'csrf-uji' } : null) };

let permintaan = [];
let jawab = () => ({ status: 200, body: {} });
let tahan = null;
globalThis.fetch = (url, init = {}) => {
  const p = { url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null, headers: init.headers || {} };
  permintaan.push(p);
  const balas = () => {
    const { status, body } = jawab(p.url, p);
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  if (tahan) return new Promise((lepas) => tahan.push(() => lepas(balas())));
  return Promise.resolve(balas());
};
const tenang = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

runInThisContext(readFileSync(new URL('../../public/js/paket-klien.js', import.meta.url), 'utf8'));
const P = window.PaketKlien;

let gagal = 0;
const cek = (nama, ok, info = '') => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${nama}${ok ? '' : '  ' + info}`);
  if (!ok) gagal++;
};

const baris = (over = {}) => ({
  id: 'clpembelian000000000000001', buyer: { patientId: 77, name: 'Ada Lovelace', email: 'ada@contoh.test', mobile: null },
  packageName: 'Paket Terapi 4 Sesi', professional: { id: 34, name: 'Dianda Azani' }, clinic: { id: 4, name: 'Klinik Sehat' },
  status: 'active', expiresAt: '2027-03-10T16:59:59.999Z', currency: 'IDR', price: 1500000, priceUsd: null,
  totalSessions: 4, remainingSessions: 3, refundStatus: 'NONE', refundAmount: null, items: [], ...over,
});
const rincian = (over = {}) => ({
  ...baris(), sessions: [], refund: { status: 'NONE', amount: null, note: null, refundedAt: null, closedBy: null },
  refundPreview: '1125000', lastDate: '2027-03-10', ...over,
});

// ── bantuan murni ──
cek('uang IDR', P.uang('1125000', 'IDR') === 'Rp1.125.000', P.uang('1125000', 'IDR'));
cek('uang USD dua desimal', P.uang('23.6', 'USD') === '$23.60', P.uang('23.6', 'USD'));
cek('uang kosong', P.uang(null, 'IDR') === '—');
cek('harga baris USD memakai priceUsd', P.harga(baris({ currency: 'USD', priceUsd: '120.00', price: 1900000 })) === '$120.00');
cek('harga baris IDR', P.harga(baris()) === 'Rp1.500.000');
cek('tanggal ISO dibaca WIB', P.tanggal('2027-03-10T16:59:59.999Z') === '10 Mar 2027', P.tanggal('2027-03-10T16:59:59.999Z'));
cek('tanggal ISO lewat tengah malam WIB', P.tanggal('2027-03-10T17:30:00.000Z') === '11 Mar 2027', P.tanggal('2027-03-10T17:30:00.000Z'));
cek('tanggal polos', P.tanggal('2026-12-22') === '22 Des 2026');
cek('berlaku tanpa batas', P.berlaku(baris({ expiresAt: null })) === 'Tanpa batas');
cek('sisa kuota', P.sisaKuota(baris()) === '3 dari 4');
cek('label status', P.labelStatus('pending_payment') === 'Menunggu pembayaran' && P.labelStatus('expired') === 'Kedaluwarsa');
cek('label asal staf', P.labelAsal('staff') === 'Staf' && P.labelKuota('returned') === 'Kuota kembali');

cek('query: refund + q + halaman', P.queryDaftar({ doctorId: '34', status: 'active', refund: true, q: ' ada ' }, 2)
  === 'doctorId=34&status=active&refund=needed&q=ada&page=2', P.queryDaftar({ doctorId: '34', status: 'active', refund: true, q: ' ada ' }, 2));
cek('query: satu huruf dan halaman 1 tidak dikirim', P.queryDaftar({ doctorId: '', status: '', refund: false, q: 'a' }, 1) === '');

cek('kirim ulang hanya active', P.bolehKirimUlang(rincian()) && !P.bolehKirimUlang(rincian({ status: 'cancelled' })));
cek('batal: pengelola, active/pending', P.bolehBatal(rincian(), true) && P.bolehBatal(rincian({ status: 'pending_payment' }), true)
  && !P.bolehBatal(rincian({ status: 'expired' }), true));
cek('batal: bukan pengelola tidak boleh', !P.bolehBatal(rincian(), false));
cek('refund: hanya NEEDED dan pengelola', P.bolehRefund(rincian({ refund: { status: 'NEEDED' } }), true)
  && !P.bolehRefund(rincian({ refund: { status: 'NEEDED' } }), false) && !P.bolehRefund(rincian({ refund: { status: 'DONE' } }), true));

cek('kalimat refund batal active', P.kalimatRefundBatal(rincian()).startsWith('Refund yang akan ditandai: Rp1.125.000.'), P.kalimatRefundBatal(rincian()));
cek('kalimat refund nol', P.kalimatRefundBatal(rincian({ refundPreview: '0' })) === 'Tidak ada refund: seluruh nilai paket sudah terpakai.');
cek('kalimat refund pending', P.kalimatRefundBatal(rincian({ status: 'pending_payment', refundPreview: null })).startsWith('Pembelian ini belum dibayar'));

const kuota = [
  { purchaseId: 'clpb1', packageName: 'Paket A', professional: { id: 34, name: 'Dianda' }, clinicId: 4, expiresAt: '2027-01-31T16:59:59.999Z', lastDate: '2027-01-31',
    items: [{ purchaseItemId: 'clpi1', serviceId: 3002, serviceName: 'Konseling', durationMinutes: 60, quantity: 4, remaining: 3 }] },
  { purchaseId: 'clpb2', packageName: 'Paket B', professional: { id: 34, name: 'Dianda' }, clinicId: 4, expiresAt: null, lastDate: '2027-02-18',
    items: [{ purchaseItemId: 'clpi2', serviceId: 3001, serviceName: 'Tes', durationMinutes: 120, quantity: 1, remaining: 1 }] },
];
const t = P.kuotaTerpilih(kuota, 'clpb2', 'clpi2');
cek('kuota terpilih', t && t.purchase.packageName === 'Paket B' && t.item.durationMinutes === 120);
cek('item dari pembelian lain tidak terpilih', P.kuotaTerpilih(kuota, 'clpb1', 'clpi2') === null);
cek('label pembelian kuota', P.labelPembelianKuota(kuota[0]) === 'Paket A · Dianda · berlaku s.d. 31 Jan 2027', P.labelPembelianKuota(kuota[0]));
cek('label pembelian tanpa batas', P.labelPembelianKuota(kuota[1]).endsWith('tanpa batas'));
cek('label item kuota', P.labelItemKuota(kuota[0].items[0]) === 'Konseling · 60 menit · sisa 3 dari 4');

// ── komponen ──
const komponen = (opsi) => window.paketKlien(opsi);

{
  permintaan = [];
  jawab = (url) => (url.startsWith('/dashboard/paket-klien')
    ? { status: 200, body: { data: [baris()], pagination: { currentPage: 1, totalPages: 2, totalItems: 51, itemsPerPage: 50 } } }
    : { status: 200, body: { psikolog: [{ id: 34, name: 'Dianda' }] } });
  const c = komponen({ peran: 'admin', bolehKelola: false });
  c.pkMuatPertama();
  c.pkMuatPertama();
  await tenang();
  cek('daftar dimuat sekali walau dipanggil dua kali', permintaan.filter((p) => p.url.startsWith('/dashboard/paket-klien')).length === 1);
  cek('baris dan halaman terisi', c.pkBaris.length === 1 && c.pkHal.totalPages === 2 && c.pkAdaBerikutnya && !c.pkAdaSebelumnya);
  cek('admin memuat roster psikolog kliniknya', c.pkPsikolog.length === 1 && c.pkPsikolog[0].id === '34'
    && permintaan.some((p) => p.url === '/dashboard/psikolog-klinik'));

  permintaan = [];
  c.pkBerikutnya();
  await tenang();
  cek('halaman berikutnya', permintaan[0].url === '/dashboard/paket-klien?page=2', permintaan[0] && permintaan[0].url);
}

{
  permintaan = [];
  const c = komponen({ peran: 'super', bolehKelola: true });
  c.doctors = [{ id: 34, name: 'Dianda' }, { id: null, name: 'tanpa id' }, { id: 35, name: 'Budi' }];
  c.pkMuatPsikolog();
  cek('super memakai daftar psikolog halaman', JSON.stringify(c.pkPsikolog) === JSON.stringify([{ id: '34', name: 'Dianda' }, { id: '35', name: 'Budi' }]));
  cek('super tidak memanggil roster', !permintaan.some((p) => p.url === '/dashboard/psikolog-klinik'));
  const ps = komponen({ peran: 'psikolog', bolehKelola: false });
  cek('psikolog tanpa filter psikolog', ps.pkBolehFilterPsikolog === false && c.pkBolehFilterPsikolog === true);
}

{
  // Jawaban basi: filter diganti sebelum jawaban pertama datang.
  permintaan = []; tahan = [];
  jawab = (url) => ({ status: 200, body: { data: [baris({ id: url.includes('status=expired') ? 'clbaru000000000001' : 'cllama000000000001' })], pagination: { currentPage: 1, totalPages: 1, totalItems: 1, itemsPerPage: 50 } } });
  const c = komponen({ peran: 'psikolog', bolehKelola: false });
  c.pkMuat(1);
  c.pkFilter.status = 'expired';
  c.pkMuat(1);
  const [lama, baru] = tahan; tahan = null;
  baru(); await tenang(); lama(); await tenang();
  cek('jawaban basi tidak menimpa', c.pkBaris[0].id === 'clbaru000000000001', c.pkBaris[0] && c.pkBaris[0].id);
}

{
  permintaan = [];
  jawab = () => ({ status: 424, body: { message: 'Sistem sedang sibuk. Coba lagi sebentar lagi.' } });
  const c = komponen({ peran: 'admin', bolehKelola: false });
  await c.pkMuat(1);
  cek('galat daftar tampil', c.pkGalat === 'Sistem sedang sibuk. Coba lagi sebentar lagi.' && !c.pkMemuat);

  permintaan = [];
  c.pkFilter.q = 'a';
  c.pkCari();
  cek('cari satu huruf tidak memanggil', permintaan.length === 0);
  c.pkFilter.q = 'ad';
  c.pkCari();
  cek('cari dua huruf memanggil halaman 1', permintaan[0] && permintaan[0].url === '/dashboard/paket-klien?q=ad');
}

{
  // Rincian + aksi batal (pengelola).
  permintaan = [];
  jawab = (url, p) => {
    if (p.method === 'GET' && url === '/dashboard/paket-klien/clpembelian000000000000001') return { status: 200, body: { paket: rincian() } };
    if (url.endsWith('/batal')) return { status: 200, body: { message: 'Pembelian dibatalkan. Refund Rp1.125.000 ditandai perlu diproses.',
      paket: rincian({ status: 'cancelled', refundPreview: null, refund: { status: 'NEEDED', amount: '1125000' } }) } };
    if (url.endsWith('/refund-selesai')) return { status: 200, body: { message: 'Refund ditandai selesai.', paket: rincian({ status: 'cancelled', refund: { status: 'DONE', amount: '1125000', note: 'BCA' } }) } };
    return { status: 200, body: { data: [], pagination: { currentPage: 1, totalPages: 1, totalItems: 0, itemsPerPage: 50 } } };
  };
  const c = komponen({ peran: 'admin', bolehKelola: true });
  await c.pkBuka(baris());
  cek('rincian dimuat', c.pkRinci && c.pkRinci.refundPreview === '1125000' && !c.pkRinciMemuat);
  cek('tombol pengelola untuk active', c.pkBolehKirimUlang && c.pkBolehBatal && !c.pkBolehRefund);
  cek('kalimat batal dari refundPreview', c.pkKalimatBatal.startsWith('Refund yang akan ditandai: Rp1.125.000.'));

  c.pkMulaiAksi('batal');
  c.pkAlasan = ' x ';
  cek('alasan < 3 karakter belum sah', !c.pkAlasanSah);
  permintaan = [];
  await c.pkBatalkan();
  cek('alasan tidak sah tidak dikirim', permintaan.length === 0);

  c.pkAlasan = '  Klien pindah kota  ';
  await c.pkBatalkan();
  await tenang();
  const kirim = permintaan.find((p) => p.url.endsWith('/batal'));
  cek('batal mengirim alasan dipangkas + CSRF', kirim && kirim.method === 'POST' && kirim.body.reason === 'Klien pindah kota'
    && kirim.headers['X-CSRF-TOKEN'] === 'csrf-uji');
  cek('rincian diganti jawaban server', c.pkRinci.status === 'cancelled' && c.pkAksi === '' && c.pkPesan.startsWith('Pembelian dibatalkan.'));
  cek('daftar dimuat ulang setelah batal', permintaan.some((p) => p.url.startsWith('/dashboard/paket-klien') && p.method === 'GET'));
  cek('refund sekarang bisa ditandai', c.pkBolehRefund && !c.pkBolehBatal && !c.pkBolehKirimUlang);

  c.pkMulaiAksi('refund');
  c.pkCatatan = '  BCA 18/12 ';
  permintaan = [];
  await c.pkTandaiRefund();
  const r = permintaan.find((p) => p.url.endsWith('/refund-selesai'));
  cek('refund mengirim catatan dipangkas', r && r.body.note === 'BCA 18/12');
  cek('refund selesai menutup tombolnya', c.pkRinci.refund.status === 'DONE' && !c.pkBolehRefund && c.pkPesan === 'Refund ditandai selesai.');

  c.pkMulaiAksi('refund');
  c.pkCatatan = '';
  permintaan = [];
  c.pkRinci = rincian({ refund: { status: 'NEEDED' } });
  await c.pkTandaiRefund();
  cek('catatan kosong dikirim null', permintaan.find((p) => p.url.endsWith('/refund-selesai')).body.note === null);
}

{
  // Resepsionis: hanya kirim ulang; galat server tampil di rincian.
  jawab = (url, p) => (p.method === 'POST'
    ? { status: 424, body: { message: 'Tautan sudah dikirim ulang 3 kali dalam satu jam terakhir. Coba lagi sekitar 30 menit lagi.' } }
    : { status: 200, body: { paket: rincian() } });
  const c = komponen({ peran: 'admin', bolehKelola: false });
  await c.pkBuka(baris());
  cek('resepsionis: kirim ulang saja', c.pkBolehKirimUlang && !c.pkBolehBatal && !c.pkBolehRefund);
  c.pkMulaiAksi('kirim');
  await c.pkKirimUlang();
  cek('galat kirim ulang tampil, aksi tetap terbuka', c.pkPesanGalat.startsWith('Tautan sudah dikirim ulang 3 kali') && c.pkAksi === 'kirim' && !c.pkSibuk);
  c.pkTutup();
  cek('tutup mengosongkan rincian', c.pkRinci === null && c.pkRinciId === '');
}

if (gagal) { console.log(`\n${gagal} gagal`); process.exit(1); }
console.log('\nsemua lolos');
```

- [ ] **Step 2: Jalankan tes, pastikan gagal**

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3 && node tests/js/paket-klien.test.mjs
```

Expected: FAIL — `ENOENT: no such file or directory, open '…/public/js/paket-klien.js'`.

- [ ] **Step 3: Tulis `public/js/paket-klien.js`**

```js
// Paket Klien di dashboard — komponen Alpine `paketKlien(opsi)` dan bantuan kecil
// `PaketKlien` yang juga dipakai "Pakai kuota paket" di Janji Manual (dashApp).
//
// Markup: resources/views/dashboard/partials/paket-klien.blade.php. Server:
// PaketKlienController (/dashboard/paket-klien*). Spec backend:
// docs/superpowers/specs/2026-12-18-paket-sesi-fase-3-design.md §4. Dipisah dari
// dashboard.blade.php supaya bisa diuji dengan node (tests/js/paket-klien.test.mjs) dan
// supaya monolit itu tidak bertambah logika.
//
// Dari dashApp hanya `doctors` (pilihan psikolog untuk super) yang dibaca, lewat cakupan
// Alpine. Semua keadaan komponen berawalan pk supaya tidak menutupi nama dashApp.
(function (root) {
  "use strict";

  const BULAN = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
  const LABEL_STATUS = { pending_payment: "Menunggu pembayaran", active: "Aktif", completed: "Selesai", expired: "Kedaluwarsa", cancelled: "Dibatalkan" };
  const WARNA_STATUS = { pending_payment: "#9A6B00", active: "#1B6B3A", completed: "#425FAD", expired: "#8A90A6", cancelled: "#B3261E" };
  const LABEL_JANJI = { CANCELLED: "Dibatalkan", BOOKED: "Terjadwal", PENDING: "Menunggu", CHECK_IN: "Sedang berlangsung", CHECK_OUT: "Selesai" };
  const LABEL_KUOTA = { scheduled: "Terjadwal", consumed: "Terpakai", returned: "Kuota kembali" };
  const LABEL_ASAL = { checkout: "Saat membeli", link: "Tautan klien", staff: "Staf" };
  const LABEL_BATAL = { unpaid: "Tidak dibayar", payment_failed: "Pembayaran gagal", checkout_failed: "Checkout gagal", staff: "Dibatalkan staf" };

  const ribuan = (n) => String(Math.round(Math.abs(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ".");

  // Uang dalam mata uang pembelian. Backend mengirim string: IDR bulat, USD dua desimal.
  function uang(jumlah, mataUang) {
    if (jumlah === null || jumlah === undefined || jumlah === "") return "—";
    const n = Number(jumlah);
    if (!Number.isFinite(n)) return "—";
    return mataUang === "USD" ? "$" + n.toFixed(2) : "Rp" + ribuan(n);
  }
  function harga(row) {
    if (!row) return "—";
    return row.currency === "USD" && row.priceUsd ? uang(row.priceUsd, "USD") : uang(row.price, "IDR");
  }
  // "2026-12-22" dibaca apa adanya; ISO lengkap dibaca sebagai tanggal WIB (UTC+7),
  // karena expiresAt disimpan sebagai akhir hari WIB (16:59:59Z).
  function tanggal(nilai) {
    if (!nilai) return "—";
    const polos = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(nilai));
    let y, m, d;
    if (polos) { y = +polos[1]; m = +polos[2]; d = +polos[3]; }
    else {
      const t = Date.parse(nilai);
      if (!Number.isFinite(t)) return "—";
      const w = new Date(t + 7 * 3600 * 1000);
      y = w.getUTCFullYear(); m = w.getUTCMonth() + 1; d = w.getUTCDate();
    }
    return `${d} ${BULAN[m - 1]} ${y}`;
  }
  const berlaku = (row) => (row && row.expiresAt ? tanggal(row.expiresAt) : "Tanpa batas");
  const sisaKuota = (row) => (row ? `${Number(row.remainingSessions) || 0} dari ${Number(row.totalSessions) || 0}` : "—");
  const labelStatus = (s) => LABEL_STATUS[s] || s || "—";
  const warnaStatus = (s) => WARNA_STATUS[s] || "#64748B";
  const labelJanji = (s) => LABEL_JANJI[s] || "—";
  const labelKuota = (s) => LABEL_KUOTA[s] || s || "—";
  const labelAsal = (s) => LABEL_ASAL[s] || s || "—";
  const labelBatal = (s) => LABEL_BATAL[s] || "";

  // Query daftar untuk PaketKlienController::index. Satu huruf = belum mencari.
  function queryDaftar(filter, halaman) {
    const f = filter || {};
    const q = new URLSearchParams();
    if (f.doctorId) q.set("doctorId", String(f.doctorId));
    if (f.status) q.set("status", String(f.status));
    if (f.refund) q.set("refund", "needed");
    const cari = String(f.q || "").trim();
    if (cari.length >= 2) q.set("q", cari);
    if (halaman > 1) q.set("page", String(halaman));
    return q.toString();
  }

  // Aturan tombol; backend tetap penentunya (403/409).
  const bolehKirimUlang = (d) => !!d && d.status === "active";
  const bolehBatal = (d, kelola) => !!kelola && !!d && (d.status === "active" || d.status === "pending_payment");
  const bolehRefund = (d, kelola) => !!kelola && !!d && !!d.refund && d.refund.status === "NEEDED";

  function kalimatRefundBatal(d) {
    if (!d) return "";
    if (d.status === "pending_payment") return "Pembelian ini belum dibayar, jadi tidak ada refund. Jadwal yang ditahan untuknya dilepas.";
    const n = Number(d.refundPreview);
    if (d.refundPreview === null || d.refundPreview === undefined || !Number.isFinite(n) || n <= 0) {
      return "Tidak ada refund: seluruh nilai paket sudah terpakai.";
    }
    return `Refund yang akan ditandai: ${uang(d.refundPreview, d.currency)}. Sesi terjadwal yang belum dimulai ikut dibatalkan.`;
  }

  // Janji Manual: pembelian dan item terpilih; null kalau salah satunya tidak ada.
  function kuotaTerpilih(kuota, purchaseId, itemId) {
    const p = (kuota || []).find((x) => x && x.purchaseId === purchaseId);
    const i = p && (p.items || []).find((x) => x && x.purchaseItemId === itemId);
    return p && i ? { purchase: p, item: i } : null;
  }
  const labelPembelianKuota = (p) => `${p.packageName} · ${(p.professional && p.professional.name) || "—"} · berlaku s.d. ${p.expiresAt ? tanggal(p.expiresAt) : "tanpa batas"}`;
  const labelItemKuota = (i) => `${i.serviceName} · ${i.durationMinutes} menit · sisa ${i.remaining} dari ${i.quantity}`;

  function csrf() {
    const m = root.document && root.document.querySelector && root.document.querySelector('meta[name="csrf-token"]');
    return m ? m.content : "";
  }
  async function kirim(url, metode, badan) {
    const pos = badan !== undefined;
    const res = await root.fetch(url, {
      method: metode || "GET",
      headers: pos ? { Accept: "application/json", "Content-Type": "application/json", "X-CSRF-TOKEN": csrf() } : { Accept: "application/json" },
      body: pos ? JSON.stringify(badan) : undefined,
    });
    const json = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, json };
  }

  function paketKlien(opsi) {
    const o = opsi || {};
    return {
      pkPeran: o.peran || "admin",
      pkKelola: !!o.bolehKelola,
      pkBaris: [],
      pkHal: { currentPage: 1, totalPages: 1, totalItems: 0, itemsPerPage: 50 },
      pkFilter: { doctorId: "", status: "", refund: false, q: "" },
      pkMemuat: false, pkDibuka: false, pkGalat: "", pkSeq: 0,
      pkPsikolog: [],
      pkRinciId: "", pkRinci: null, pkRinciMemuat: false, pkRinciGalat: "",
      pkAksi: "", pkAlasan: "", pkCatatan: "", pkSibuk: false, pkPesan: "", pkPesanGalat: "",

      uang, harga, tanggal, berlaku, sisaKuota, labelStatus, warnaStatus, labelJanji, labelKuota, labelAsal, labelBatal,

      get pkBolehFilterPsikolog() { return this.pkPeran !== "psikolog"; },
      get pkBolehKirimUlang() { return bolehKirimUlang(this.pkRinci); },
      get pkBolehBatal() { return bolehBatal(this.pkRinci, this.pkKelola); },
      get pkBolehRefund() { return bolehRefund(this.pkRinci, this.pkKelola); },
      get pkKalimatBatal() { return kalimatRefundBatal(this.pkRinci); },
      get pkAlasanSah() { const n = String(this.pkAlasan || "").trim().length; return n >= 3 && n <= 500; },
      get pkCatatanSah() { return String(this.pkCatatan || "").trim().length <= 500; },
      get pkAdaSebelumnya() { return this.pkHal.currentPage > 1; },
      get pkAdaBerikutnya() { return this.pkHal.currentPage < this.pkHal.totalPages; },

      // Dipanggil setiap kali menu dibuka; hanya yang pertama memuat. pkDibuka (bukan
      // pkMemuat) yang menjaga, supaya daftar yang gagal tidak dimuat ulang terus-menerus.
      pkMuatPertama() {
        if (this.pkDibuka) return;
        this.pkDibuka = true;
        this.pkMuat(1);
        this.pkMuatPsikolog();
      },
      async pkMuat(halaman) {
        const seq = ++this.pkSeq;
        this.pkMemuat = true; this.pkGalat = "";
        try {
          const qs = queryDaftar(this.pkFilter, halaman || 1);
          const r = await kirim("/dashboard/paket-klien" + (qs ? "?" + qs : ""));
          if (seq !== this.pkSeq) return;
          if (!r.ok || !r.json) throw new Error((r.json && r.json.message) || "Daftar paket klien gagal dimuat.");
          this.pkBaris = Array.isArray(r.json.data) ? r.json.data : [];
          if (r.json.pagination) this.pkHal = r.json.pagination;
        } catch (e) {
          if (seq === this.pkSeq) this.pkGalat = (e && e.message) || "Daftar paket klien gagal dimuat.";
        } finally {
          if (seq === this.pkSeq) this.pkMemuat = false;
        }
      },
      pkCari() {
        if (String(this.pkFilter.q || "").trim().length === 1) return;
        this.pkMuat(1);
      },
      pkSebelumnya() { if (this.pkAdaSebelumnya) this.pkMuat(this.pkHal.currentPage - 1); },
      pkBerikutnya() { if (this.pkAdaBerikutnya) this.pkMuat(this.pkHal.currentPage + 1); },
      async pkMuatPsikolog() {
        if (this.pkPeran === "psikolog") return;
        if (this.pkPeran === "super") {
          this.pkPsikolog = (Array.isArray(this.doctors) ? this.doctors : [])
            .filter((d) => d && d.id).map((d) => ({ id: String(d.id), name: d.name }));
          return;
        }
        try {
          const r = await kirim("/dashboard/psikolog-klinik");
          this.pkPsikolog = r.ok && r.json && Array.isArray(r.json.psikolog)
            ? r.json.psikolog.map((d) => ({ id: String(d.id), name: d.name })) : [];
        } catch { this.pkPsikolog = []; }
      },

      async pkBuka(row) {
        const id = row && row.id;
        if (!id) return;
        this.pkRinciId = id; this.pkRinci = null; this.pkRinciGalat = ""; this.pkRinciMemuat = true;
        this.pkTutupAksi(); this.pkPesan = ""; this.pkPesanGalat = "";
        try {
          const r = await kirim("/dashboard/paket-klien/" + encodeURIComponent(id));
          if (this.pkRinciId !== id) return;
          if (!r.ok || !r.json || !r.json.paket) throw new Error((r.json && r.json.message) || "Rincian pembelian gagal dimuat.");
          this.pkRinci = r.json.paket;
        } catch (e) {
          if (this.pkRinciId === id) this.pkRinciGalat = (e && e.message) || "Rincian pembelian gagal dimuat.";
        } finally {
          if (this.pkRinciId === id) this.pkRinciMemuat = false;
        }
      },
      pkTutup() {
        if (this.pkSibuk) return;
        this.pkRinciId = ""; this.pkRinci = null; this.pkRinciGalat = ""; this.pkRinciMemuat = false;
        this.pkTutupAksi(); this.pkPesan = ""; this.pkPesanGalat = "";
      },
      pkMulaiAksi(a) { this.pkAksi = a; this.pkAlasan = ""; this.pkCatatan = ""; this.pkPesan = ""; this.pkPesanGalat = ""; },
      pkTutupAksi() { this.pkAksi = ""; this.pkAlasan = ""; this.pkCatatan = ""; },
      async pkJalankan(akhiran, badan, cadangan) {
        if (this.pkSibuk || !this.pkRinci) return null;
        this.pkSibuk = true; this.pkPesan = ""; this.pkPesanGalat = "";
        try {
          const r = await kirim(`/dashboard/paket-klien/${encodeURIComponent(this.pkRinci.id)}/${akhiran}`, "POST", badan);
          if (!r.ok) throw new Error((r.json && r.json.message) || cadangan);
          return r.json || {};
        } catch (e) {
          this.pkPesanGalat = (e && e.message) || cadangan;
          return null;
        } finally {
          this.pkSibuk = false;
        }
      },
      async pkKirimUlang() {
        const j = await this.pkJalankan("kirim-ulang", {}, "Tautan gagal dikirim ulang.");
        if (!j) return;
        this.pkTutupAksi();
        this.pkPesan = j.message || "Tautan paket dikirim ulang.";
      },
      async pkBatalkan() {
        if (!this.pkAlasanSah) return;
        const j = await this.pkJalankan("batal", { reason: String(this.pkAlasan).trim() }, "Pembelian gagal dibatalkan.");
        if (!j) return;
        this.pkTutupAksi();
        if (j.paket) this.pkRinci = j.paket;
        this.pkPesan = j.message || "Pembelian dibatalkan.";
        this.pkMuat(this.pkHal.currentPage);
      },
      async pkTandaiRefund() {
        if (!this.pkCatatanSah) return;
        const catatan = String(this.pkCatatan || "").trim();
        const j = await this.pkJalankan("refund-selesai", { note: catatan || null }, "Refund gagal ditandai selesai.");
        if (!j) return;
        this.pkTutupAksi();
        if (j.paket) this.pkRinci = j.paket;
        this.pkPesan = j.message || "Refund ditandai selesai.";
        this.pkMuat(this.pkHal.currentPage);
      },
    };
  }

  root.PaketKlien = {
    uang, harga, tanggal, berlaku, sisaKuota, labelStatus, warnaStatus, labelJanji, labelKuota, labelAsal, labelBatal,
    queryDaftar, bolehKirimUlang, bolehBatal, bolehRefund, kalimatRefundBatal,
    kuotaTerpilih, labelPembelianKuota, labelItemKuota,
  };
  root.paketKlien = paketKlien;
})(typeof window !== "undefined" ? window : globalThis);
```

- [ ] **Step 4: Jalankan tes, pastikan lulus**

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3 && node tests/js/paket-klien.test.mjs
```

Expected: setiap baris `OK`, diakhiri `semua lolos`.

- [ ] **Step 5: Commit**

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3
git add public/js/paket-klien.js tests/js/paket-klien.test.mjs
git commit -m "feat(paket-klien): komponen Alpine daftar, rincian, dan aksi Paket Klien

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Menu Paket Klien di dasbor (menu, payload, partial tabel + rincian + aksi)

**Files:**
- Create: `resources/views/dashboard/partials/paket-klien.blade.php`
- Modify: `app/Http/Controllers/DashboardController.php` (payload, ±baris 2031), `resources/views/dashboard.blade.php` (skrip di `@push('head')` ±baris 16, `NAV`/`SECTIONS`/`REAL`/`ROLE_ALLOWED` ±baris 127–158, state dashApp ±baris 394, `$NAV_META`/`$SECTION_META`/`$ALLOWED_NAV` ±baris 3207–3223, bagian tampilan sebelum `═══ RECEPTIONISTS ═══` ±baris 5786)
- Test: `tests/Feature/PaketKlienMenuTest.php`, `tests/js/paket-klien-menu.test.mjs`

**Interfaces:**
- Consumes: `PaketKlienController::bolehKelola()` (Task 1); `window.paketKlien`, `window.PaketKlien` (Task 3); dari dashApp: `view`, `peranUi`, `doctors`.
- Produces:
  - payload halaman `bolehKelolaPaketKlien: bool`; state dashApp `bolehKelolaPaketKlien`
  - id menu `paketKlien` (label "Paket Klien", ikon `clipboard`) di bagian Clinic sesudah `services`, untuk super, admin (termasuk resepsionis dan mode pemilik), dan psikolog
  - `<script src="/js/paket-klien.js?v=…">` dimuat sebelum skrip dashApp (Task 5 memakai `PaketKlien` dari dashApp)

- [ ] **Step 1: Tulis tes yang gagal**

`tests/Feature/PaketKlienMenuTest.php`:

```php
<?php
// tests/Feature/PaketKlienMenuTest.php

namespace Tests\Feature;

use App\Http\Controllers\AuthController;
use App\Services\PraktiquApi;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

// Menu Paket Klien di sidebar dasbor dan bendera yang menyembunyikan tombol batal/refund
// dari resepsionis dan psikolog (spec BE 2026-12-18 §4, keputusan 2).
class PaketKlienMenuTest extends TestCase
{
    private function sesi(string $role, array $extra = []): array
    {
        return [
            PraktiquApi::TOKEN_KEY => 'tok',
            PraktiquApi::PROFILE_KEY => array_merge(
                ['v' => AuthController::PROFILE_VERSION, 'role' => $role, 'name' => 'Staf', 'userId' => 9, 'practiceId' => 42],
                $extra,
            ),
        ];
    }

    private function buka(string $url, array $sesi)
    {
        Http::fake(fn () => Http::response(['data' => []]));

        return $this->withSession($sesi)->get($url)->assertOk();
    }

    public function test_super_melihat_menu_dan_boleh_mengelola(): void
    {
        $this->buka('/admin', $this->sesi('super', ['practiceId' => null]))
            ->assertSee('aria-label="Paket Klien"', false)
            ->assertSee('"bolehKelolaPaketKlien":true', false)
            ->assertSee('/js/paket-klien.js?v=', false)
            ->assertSee('x-data="paketKlien(', false);
    }

    public function test_admin_klinik_asli_boleh_mengelola(): void
    {
        $this->buka('/klinik', $this->sesi('admin', ['canManageClinicPayment' => true]))
            ->assertSee('aria-label="Paket Klien"', false)
            ->assertSee('"bolehKelolaPaketKlien":true', false);
    }

    public function test_resepsionis_melihat_menu_tapi_tidak_mengelola(): void
    {
        $this->buka('/klinik', $this->sesi('admin'))
            ->assertSee('aria-label="Paket Klien"', false)
            ->assertSee('"bolehKelolaPaketKlien":false', false);
    }

    public function test_psikolog_melihat_menu_tapi_tidak_mengelola(): void
    {
        $this->buka('/psikolog', $this->sesi('psikolog', ['professionalId' => 120, 'practiceId' => null]))
            ->assertSee('aria-label="Paket Klien"', false)
            ->assertSee('"bolehKelolaPaketKlien":false', false);
    }

    public function test_partial_hanya_memakai_x_text_untuk_teks_backend(): void
    {
        $isi = file_get_contents(resource_path('views/dashboard/partials/paket-klien.blade.php'));

        $this->assertStringNotContainsString('x-html', $isi);
        $this->assertStringNotContainsString('{!!', $isi);
        // Tanpa nama direktif Blade di dalam komentar (pernah mematahkan 153 tes).
        preg_match_all('/\{\{--(.*?)--\}\}/s', $isi, $komentar);
        foreach ($komentar[1] as $k) {
            $this->assertDoesNotMatchRegularExpression('/@[a-z]/i', $k);
        }
    }
}
```

`tests/js/paket-klien-menu.test.mjs`:

```js
// tests/js/paket-klien-menu.test.mjs
// Menu Paket Klien pada dashApp() yang SEBENARNYA: terlihat untuk super, admin, psikolog,
// dan mode pemilik; bendera pengelola dibaca dari payload halaman.
// Jalankan: node tests/js/paket-klien-menu.test.mjs

import { readFileSync } from 'node:fs';
import { runInThisContext } from 'node:vm';
import { bladeDashboard as blade, skripDashApp } from './_skrip-dashboard.mjs';

globalThis.window = globalThis;
let payloadHalaman = {};
globalThis.document = {
  getElementById: (id) => (id === 'dash-payload' ? { textContent: JSON.stringify(payloadHalaman) } : null),
  querySelector: () => ({ content: 'csrf' }),
  createElement: () => ({ click() {}, remove() {} }),
  body: { appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {} };
globalThis.fetch = () => Promise.resolve({ ok: true, status: 200, json: async () => ({}) });

runInThisContext(readFileSync(new URL('../../public/js/jadwal-mingguan.js', import.meta.url), 'utf8'));
runInThisContext(readFileSync(new URL('../../public/js/paket-klien.js', import.meta.url), 'utf8'));
runInThisContext(skripDashApp);

let gagal = 0;
const cek = (nama, ok, info = '') => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${nama}${ok ? '' : '  ' + info}`);
  if (!ok) gagal++;
};
const buat = (payload) => {
  payloadHalaman = { profile: {}, patients: [], totals: {}, sessions: [], clinics: [], doctors: [], ...payload };
  const a = window.dashApp();
  a.showToast = () => {};
  return a;
};

for (const role of ['super', 'admin', 'psikolog']) {
  const a = buat({ role });
  cek(`${role}: menu Paket Klien ada`, a.allowed.includes('paketKlien'));
  const klinik = a.sections.find((s) => s.title === 'Clinic');
  cek(`${role}: di bagian Clinic sesudah Services`, !!klinik && klinik.items.indexOf('paketKlien') === klinik.items.indexOf('services') + 1, JSON.stringify(klinik));
}
const pemilik = buat({ role: 'psikolog', modePemilik: true });
cek('mode pemilik: menu ada', pemilik.allowed.includes('paketKlien'));

cek('bendera pengelola dari payload', buat({ role: 'admin', bolehKelolaPaketKlien: true }).bolehKelolaPaketKlien === true);
cek('tanpa bendera = bukan pengelola', buat({ role: 'admin' }).bolehKelolaPaketKlien === false);

const a = buat({ role: 'admin' });
a.go('paketKlien');
cek('go() membuka tampilan Paket Klien', a.view === 'paketKlien');

cek('skrip paket-klien dimuat sebelum dashApp', blade.indexOf('/js/paket-klien.js') > 0 && blade.indexOf('/js/paket-klien.js') < blade.indexOf('window.dashApp = function'));
cek('bagian tampilan memakai partial', /view === 'paketKlien'/.test(blade) && blade.includes("dashboard.partials.paket-klien"));

if (gagal) { console.log(`\n${gagal} gagal`); process.exit(1); }
console.log('\nsemua lolos');
```

- [ ] **Step 2: Jalankan tes, pastikan gagal**

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3
node tests/js/paket-klien-menu.test.mjs
docker run --rm -v "$PWD/..":/pf -v "$PWD/../main/vendor":/pf/paket-sesi-fase-3/vendor \
  -w /pf/paket-sesi-fase-3 php:8.4-cli php vendor/bin/phpunit --no-coverage --filter PaketKlienMenuTest
```

Expected: FAIL — `FAIL super: menu Paket Klien ada`; PHPUnit gagal di `aria-label="Paket Klien"` dan `file_get_contents(…paket-klien.blade.php): Failed to open stream`.

- [ ] **Step 3: Bendera payload di `DashboardController`**

Di `app/Http/Controllers/DashboardController.php`, di dalam `'payload' => array_merge([ … ])`, tepat sesudah baris `'modePemilik' => $modePemilik !== null,`:

```php
                // Paket Klien: tombol batal pembelian dan tandai refund selesai hanya untuk
                // admin klinik asli, psikolog dalam mode pemilik, dan super admin. Resepsionis
                // dan psikolog tetap melihat menunya dan boleh mengirim ulang tautan.
                'bolehKelolaPaketKlien' => PaketKlienController::bolehKelola(),
```

(`PaketKlienController` berada di namespace yang sama; tidak perlu `use`.)

- [ ] **Step 4: Muat skrip dan daftarkan menu di `resources/views/dashboard.blade.php`**

4a. Di blok `@push('head')`, tepat sesudah baris `<script src="/js/modal-profil.js?v=…"></script>`:

```blade
{{-- Paket Klien: komponen menu (partial dashboard.partials.paket-klien) dan bantuan kuota
     paket untuk Janji Manual. Dimuat sebelum dashApp karena Janji Manual memakainya.
     Diuji lewat tests/js/paket-klien.test.mjs dan tests/js/janji-kuota.test.mjs. --}}
<script src="/js/paket-klien.js?v={{ substr(md5_file(public_path('js/paket-klien.js')), 0, 8) }}"></script>
```

4b. Di konstanta JS, ganti:

```js
    sessions: "Professional Sessions", billing: "Billing Records", reports: "Reports", settings: "Settings", features: "Request Features",
```

dengan:

```js
    sessions: "Professional Sessions", billing: "Billing Records", reports: "Reports", settings: "Settings", features: "Request Features",
    paketKlien: "Paket Klien",
```

Ganti:

```js
    { title: "Clinic", items: ["clinics", "services", "sessions"] },
```

dengan:

```js
    { title: "Clinic", items: ["clinics", "services", "paketKlien", "sessions"] },
```

Ganti:

```js
  const REAL = ["dashboard", "appointments", "patients", "results", "doctors", "billing", "services", "sessions", "reports", "settings", "encounters", "receptionists", "clinics", "features", "logs", "redirects"];
```

dengan:

```js
  const REAL = ["dashboard", "appointments", "patients", "results", "doctors", "billing", "services", "paketKlien", "sessions", "reports", "settings", "encounters", "receptionists", "clinics", "features", "logs", "redirects"];
```

Ganti:

```js
    admin: ["dashboard", "appointments", "encounters", "patients", "results", "services", "sessions", "billing", "reports", "settings"],
    psikolog: ["dashboard", "appointments", "encounters", "patients", "results", "services", "sessions", "settings"],
  };
```

dengan (hanya blok `ROLE_ALLOWED`, yang diakhiri `};` sesudah baris psikolog):

```js
    admin: ["dashboard", "appointments", "encounters", "patients", "results", "services", "paketKlien", "sessions", "billing", "reports", "settings"],
    psikolog: ["dashboard", "appointments", "encounters", "patients", "results", "services", "paketKlien", "sessions", "settings"],
  };
```

4c. State dashApp: ganti

```js
    modePemilik: !!payload.modePemilik, pesanMode: payload.pesanMode || "",
```

dengan:

```js
    modePemilik: !!payload.modePemilik, pesanMode: payload.pesanMode || "",
    // Paket Klien: tombol batal/refund (PaketKlienController::bolehKelola). Dibaca partial
    // paket-klien dan diteruskan ke komponen paketKlien().
    bolehKelolaPaketKlien: !!payload.bolehKelolaPaketKlien,
```

4d. Menu Blade (sidebar dirender server). Di blok `@php` navigasi, ganti:

```php
          'logs' => ['Log Sistem', 'doc'], 'redirects' => ['Redirect', 'external'],
        ];
```

dengan:

```php
          'logs' => ['Log Sistem', 'doc'], 'redirects' => ['Redirect', 'external'],
          'paketKlien' => ['Paket Klien', 'clipboard'],
        ];
```

Ganti:

```php
          ['Clinic', ['clinics', 'services', 'sessions']], ['Financial', ['billing', 'reports']],
```

dengan:

```php
          ['Clinic', ['clinics', 'services', 'paketKlien', 'sessions']], ['Financial', ['billing', 'reports']],
```

Ganti:

```php
          'admin' => ['dashboard', 'appointments', 'encounters', 'patients', 'results', 'services', 'sessions', 'billing', 'reports', 'settings'],
          'psikolog' => ['dashboard', 'appointments', 'encounters', 'patients', 'results', 'services', 'sessions', 'settings'],
        ][$roleUi ?? $role] ?? [];
```

dengan:

```php
          'admin' => ['dashboard', 'appointments', 'encounters', 'patients', 'results', 'services', 'paketKlien', 'sessions', 'billing', 'reports', 'settings'],
          'psikolog' => ['dashboard', 'appointments', 'encounters', 'patients', 'results', 'services', 'paketKlien', 'sessions', 'settings'],
        ][$roleUi ?? $role] ?? [];
```

(`super` memakai `array_keys($NAV_META)`, jadi ikut otomatis.)

4e. Bagian tampilan: tepat SEBELUM baris `      {{-- ═══ RECEPTIONISTS ═══ --}}`:

```blade
      {{-- ═══ PAKET KLIEN (paket sesi fase 3) ═══ --}}
      <div x-show="!dataError && view === 'paketKlien'" class="anim-up">
        @include('dashboard.partials.paket-klien')
      </div>

```

- [ ] **Step 5: Tulis partial `resources/views/dashboard/partials/paket-klien.blade.php`**

```blade
{{-- Paket Klien (paket sesi fase 3, spec backend 2026-12-18 §4). Komponen Alpine:
     paketKlien() di public/js/paket-klien.js; data dari PaketKlienController.
     Yang dipakai dari dashApp: view, peranUi, bolehKelolaPaketKlien, doctors.
     Daftar dimuat saat menu pertama kali dibuka (pkMuatPertama), bukan saat halaman dibuka.
     Semua teks dari backend lewat x-text. x-show tidak pernah dipasang pada elemen yang
     punya display inline: lapisan modal dan baris flex dibungkus elemen polos. --}}
<div x-data="paketKlien({ peran: peranUi, bolehKelola: bolehKelolaPaketKlien })"
     x-init="if (view === 'paketKlien') pkMuatPertama(); $watch('view', (v) => { if (v === 'paketKlien') pkMuatPertama(); })">
  <div class="breadcrumb">Home <span>›</span> Paket Klien <span>›</span> <b>Semua Pembelian</b></div>
  <div style="margin-bottom:20px">
    <div class="page-title">Paket Klien</div>
    <div style="font-size:13px;color:#8A90A6;margin-top:4px">Pembelian paket sesi oleh klien: sisa kuota, masa berlaku, sesi, dan refund.</div>
  </div>

  {{-- Filter. Psikolog tidak memilih psikolog: backend selalu memakai dirinya. --}}
  <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:16px">
    <template x-if="pkBolehFilterPsikolog">
      <select class="inp inp-blue" style="max-width:220px" x-model="pkFilter.doctorId" @change="pkMuat(1)" aria-label="Filter psikolog">
        <option value="">Semua psikolog</option>
        <template x-for="d in pkPsikolog" :key="d.id"><option :value="d.id" x-text="d.name"></option></template>
      </select>
    </template>
    <select class="inp inp-blue" style="max-width:210px" x-model="pkFilter.status" @change="pkMuat(1)" aria-label="Filter status">
      <option value="">Semua status</option>
      <option value="active">Aktif</option>
      <option value="pending_payment">Menunggu pembayaran</option>
      <option value="completed">Selesai</option>
      <option value="expired">Kedaluwarsa</option>
      <option value="cancelled">Dibatalkan</option>
    </select>
    <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:#334155;font-weight:600;cursor:pointer">
      <input type="checkbox" x-model="pkFilter.refund" @change="pkMuat(1)"> Refund perlu diproses
    </label>
    <div style="flex:1"></div>
    <div class="search-box"><x-icon name="search" :size="16" :sw="2" stroke="#9499AE"/><input x-model="pkFilter.q" @input.debounce.400ms="pkCari()" placeholder="Cari nama atau email klien" aria-label="Cari klien"></div>
  </div>

  <div x-show="pkGalat">
    <div class="filter-warn" style="display:flex;align-items:center;gap:10px">
      <div style="flex:1" x-text="pkGalat"></div>
      <button type="button" class="btn-white" style="padding:6px 12px;font-size:12.5px" @click="pkMuat(pkHal.currentPage)">Coba lagi</button>
    </div>
  </div>

  <div class="card">
    <div class="tbl-wrap">
      <table class="tbl" style="min-width:960px">
        <thead><tr><th>Pembeli</th><th>Paket</th><th>Psikolog</th><th>Sisa kuota</th><th>Berlaku sampai</th><th>Status</th><th></th></tr></thead>
        <tbody>
          <tr x-show="pkMemuat && pkBaris.length === 0"><td colspan="7" class="empty">Memuat pembelian paket…</td></tr>
          <tr x-show="!pkMemuat && !pkGalat && pkBaris.length === 0"><td colspan="7" class="empty">Belum ada pembelian paket yang cocok.</td></tr>
          <template x-for="r in pkBaris" :key="r.id">
            <tr>
              <td><div style="font-weight:700;color:#1E2236" x-text="r.buyer.name"></div><div style="font-size:12px;color:#8A90A6" x-text="r.buyer.email"></div></td>
              <td><div x-text="r.packageName"></div><div style="font-size:12px;color:#8A90A6" x-text="harga(r)"></div></td>
              <td x-text="r.professional.name"></td>
              <td x-text="sisaKuota(r)"></td>
              <td x-text="berlaku(r)"></td>
              <td>
                <span style="font-size:12.5px;font-weight:700" :style="{ color: warnaStatus(r.status) }" x-text="labelStatus(r.status)"></span>
                <template x-if="r.refundStatus === 'NEEDED'">
                  <div><span style="display:inline-block;margin-top:4px;background:#FCE9E7;color:#B3261E;font-size:11.5px;font-weight:700;padding:2px 8px;border-radius:99px">Refund perlu diproses</span></div>
                </template>
              </td>
              <td><button type="button" class="btn-white" style="padding:5px 12px;font-size:12.5px" @click="pkBuka(r)" :aria-label="'Rincian pembelian ' + r.buyer.name">Rincian</button></td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>
  </div>

  <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-top:12px;font-size:12.5px;color:#64748B">
    <span x-text="'Halaman ' + pkHal.currentPage + ' dari ' + pkHal.totalPages + ' · ' + pkHal.totalItems + ' pembelian'"></span>
    <span style="display:flex;gap:8px">
      <button type="button" class="btn-white" style="padding:6px 12px;font-size:12.5px" :disabled="!pkAdaSebelumnya || pkMemuat" @click="pkSebelumnya()">‹ Sebelumnya</button>
      <button type="button" class="btn-white" style="padding:6px 12px;font-size:12.5px" :disabled="!pkAdaBerikutnya || pkMemuat" @click="pkBerikutnya()">Berikutnya ›</button>
    </span>
  </div>

  {{-- Rincian dan aksi. Pembungkus polos menerima x-show; lapisan ber-display:flex di dalamnya. --}}
  <div x-show="pkRinciId" x-cloak>
    <div style="position:fixed;inset:0;z-index:60;background:rgba(19,25,48,.55);display:flex;align-items:center;justify-content:center;padding:24px">
      <div @click.outside="pkTutup()" @keydown.escape.window="pkTutup()" x-trap="!!pkRinciId" role="dialog" aria-modal="true" aria-labelledby="pk-judul"
           style="width:100%;max-width:720px;max-height:92vh;overflow-y:auto;background:#fff;border-radius:20px;padding:26px;box-shadow:0 30px 70px -30px rgba(19,25,48,.8)">
        <div style="display:flex;align-items:flex-start;gap:12px">
          <div style="flex:1">
            <div id="pk-judul" style="font-size:18px;font-weight:800;color:#1E2236" x-text="pkRinci ? pkRinci.packageName : 'Rincian pembelian'"></div>
            <template x-if="pkRinci">
              <div style="font-size:12.5px;color:#64748B;margin-top:4px;line-height:1.6">
                <div><span x-text="pkRinci.buyer.name"></span> · <span x-text="pkRinci.buyer.email"></span><span x-show="pkRinci.buyer.mobile"> · <span x-text="pkRinci.buyer.mobile"></span></span></div>
                <div>Psikolog <span x-text="pkRinci.professional.name"></span> · <span x-text="pkRinci.clinic.name"></span></div>
                <div>Harga <span x-text="harga(pkRinci)"></span> · berlaku sampai <span x-text="berlaku(pkRinci)"></span></div>
                <div><b :style="{ color: warnaStatus(pkRinci.status) }" x-text="labelStatus(pkRinci.status)"></b><span x-show="labelBatal(pkRinci.cancelReason)"> · <span x-text="labelBatal(pkRinci.cancelReason)"></span></span></div>
              </div>
            </template>
          </div>
          <button type="button" @click="pkTutup()" aria-label="Tutup" style="border:none;background:none;font-size:20px;color:#64748B;cursor:pointer;line-height:1">×</button>
        </div>

        <div x-show="pkRinciMemuat" style="font-size:13px;color:#9499AE;padding:24px 0;text-align:center">Memuat rincian…</div>
        <div x-show="pkRinciGalat" style="margin-top:14px;background:#FCE9E7;color:#B3261E;font-size:12.5px;font-weight:600;padding:10px 13px;border-radius:11px" x-text="pkRinciGalat"></div>

        <template x-if="pkRinci">
          <div style="margin-top:16px">
            <div style="font-size:12px;font-weight:800;color:#334155;margin-bottom:6px">Isi paket</div>
            <template x-for="i in pkRinci.items" :key="i.id">
              <div style="display:flex;justify-content:space-between;gap:10px;font-size:13px;color:#334155;padding:6px 0;border-bottom:1px solid #F0F2F8">
                <span><span x-text="i.serviceName"></span> · <span x-text="i.durationMinutes + ' menit'"></span><span x-show="!i.available" style="color:#B3261E"> · layanan nonaktif</span></span>
                <b x-text="'sisa ' + i.remaining + ' dari ' + i.quantity"></b>
              </div>
            </template>

            <div style="font-size:12px;font-weight:800;color:#334155;margin:16px 0 6px">Sesi</div>
            <div x-show="pkRinci.sessions.length === 0" style="font-size:12.5px;color:#94A3B8">Belum ada sesi yang dijadwalkan.</div>
            <div x-show="pkRinci.sessions.length > 0" class="tbl-wrap">
              <table class="tbl" style="min-width:620px">
                <thead><tr><th>Tanggal</th><th>Layanan</th><th>Janji</th><th>Kuota</th><th>Asal</th><th style="text-align:right">Nilai</th></tr></thead>
                <tbody>
                  <template x-for="s in pkRinci.sessions" :key="s.appointmentId">
                    <tr>
                      <td><div x-text="tanggal(s.date)"></div><div style="font-size:12px;color:#8A90A6" x-text="s.startTime ? s.startTime + ' WIB' : ''"></div></td>
                      <td x-text="s.serviceName"></td>
                      <td x-text="labelJanji(s.appointmentStatus)"></td>
                      <td x-text="labelKuota(s.quotaStatus)"></td>
                      <td x-text="labelAsal(s.origin)"></td>
                      <td style="text-align:right" x-text="uang(s.amount, pkRinci.currency)"></td>
                    </tr>
                  </template>
                </tbody>
              </table>
            </div>

            <template x-if="pkRinci.refund && pkRinci.refund.status !== 'NONE'">
              <div style="margin-top:16px;border-radius:12px;padding:12px 14px;font-size:12.5px;line-height:1.6"
                   :style="pkRinci.refund.status === 'NEEDED' ? { background: '#FCE9E7', color: '#B3261E' } : { background: '#EEF7F1', color: '#1B6B3A' }">
                <div style="font-weight:800" x-text="pkRinci.refund.status === 'NEEDED' ? 'Refund perlu diproses' : 'Refund selesai'"></div>
                <div>Jumlah: <span x-text="uang(pkRinci.refund.amount, pkRinci.currency)"></span></div>
                <div x-show="pkRinci.refund.refundedAt">Ditandai <span x-text="tanggal(pkRinci.refund.refundedAt)"></span><span x-show="pkRinci.refund.closedBy"> oleh <span x-text="pkRinci.refund.closedBy ? pkRinci.refund.closedBy.name : ''"></span></span></div>
                <div x-show="pkRinci.refund.note">Catatan: <span x-text="pkRinci.refund.note"></span></div>
              </div>
            </template>

            <div x-show="pkPesan" style="margin-top:14px;background:#E7F6EC;color:#1B6B3A;font-size:12.5px;font-weight:600;padding:10px 13px;border-radius:11px" x-text="pkPesan"></div>
            <div x-show="pkPesanGalat" style="margin-top:14px;background:#FCE9E7;color:#B3261E;font-size:12.5px;font-weight:600;padding:10px 13px;border-radius:11px" x-text="pkPesanGalat"></div>

            {{-- Tombol aksi. Batal dan refund hanya untuk admin klinik dan super admin. --}}
            <div x-show="pkAksi === ''">
              <div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:flex-end;margin-top:18px">
                <button type="button" class="btn-white" x-show="pkBolehKirimUlang" @click="pkMulaiAksi('kirim')">Kirim ulang tautan</button>
                <button type="button" class="btn-white" x-show="pkBolehRefund" @click="pkMulaiAksi('refund')">Tandai refund selesai</button>
                <button type="button" class="btn-red" x-show="pkBolehBatal" @click="pkMulaiAksi('batal')">Batalkan pembelian</button>
              </div>
            </div>

            <div x-show="pkAksi === 'kirim'" style="margin-top:18px;border:1px solid #C7D2FE;border-radius:12px;padding:12px 14px;font-size:13px;color:#334155;line-height:1.6">
              <div>Kirim ulang email konfirmasi paket ke <b x-text="pkRinci.buyer.email"></b>? Tautannya sama dengan yang sudah dikirim, dan tetap berlaku.</div>
              <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:10px">
                <button type="button" class="btn-white" @click="pkTutupAksi()" :disabled="pkSibuk">Kembali</button>
                <button type="button" class="btn-primary" @click="pkKirimUlang()" :disabled="pkSibuk" x-text="pkSibuk ? 'Mengirim…' : 'Ya, kirim ulang'"></button>
              </div>
            </div>

            <div x-show="pkAksi === 'batal'" style="margin-top:18px;border:1px solid #F3C7C2;border-radius:12px;padding:12px 14px;font-size:13px;color:#334155;line-height:1.6">
              <div style="font-weight:800;color:#B3261E">Batalkan pembelian ini?</div>
              <div x-text="pkKalimatBatal"></div>
              <label class="lbl" for="pk-alasan" style="margin-top:10px">Alasan pembatalan <span style="color:#E0594E">*</span></label>
              <textarea id="pk-alasan" class="inp inp-blue" rows="3" maxlength="500" x-model="pkAlasan" placeholder="Mis. klien pindah kota dan meminta pengembalian dana"></textarea>
              <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:10px">
                <button type="button" class="btn-white" @click="pkTutupAksi()" :disabled="pkSibuk">Kembali</button>
                <button type="button" class="btn-red" @click="pkBatalkan()" :disabled="pkSibuk || !pkAlasanSah" x-text="pkSibuk ? 'Membatalkan…' : 'Ya, batalkan pembelian'"></button>
              </div>
            </div>

            <div x-show="pkAksi === 'refund'" style="margin-top:18px;border:1px solid #CDE8D6;border-radius:12px;padding:12px 14px;font-size:13px;color:#334155;line-height:1.6">
              <div style="font-weight:800">Tandai refund selesai</div>
              <div>Pastikan <b x-text="uang(pkRinci.refund ? pkRinci.refund.amount : null, pkRinci.currency)"></b> sudah dikembalikan ke klien. Tanda ini tidak bisa dibatalkan dari layar.</div>
              <label class="lbl" for="pk-catatan" style="margin-top:10px">Catatan (opsional)</label>
              <textarea id="pk-catatan" class="inp inp-blue" rows="2" maxlength="500" x-model="pkCatatan" placeholder="Mis. transfer BCA 18 Des, ref 12345"></textarea>
              <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:10px">
                <button type="button" class="btn-white" @click="pkTutupAksi()" :disabled="pkSibuk">Kembali</button>
                <button type="button" class="btn-primary" @click="pkTandaiRefund()" :disabled="pkSibuk || !pkCatatanSah" x-text="pkSibuk ? 'Menyimpan…' : 'Tandai selesai'"></button>
              </div>
            </div>
          </div>
        </template>
      </div>
    </div>
  </div>
</div>
```

- [ ] **Step 6: Jalankan tes, pastikan lulus**

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3
node tests/js/paket-klien-menu.test.mjs && node tests/js/paket-klien.test.mjs
for f in tests/js/*.test.mjs; do node "$f" >/dev/null || echo "GAGAL $f"; done
docker run --rm -v "$PWD/..":/pf -v "$PWD/../main/vendor":/pf/paket-sesi-fase-3/vendor \
  -w /pf/paket-sesi-fase-3 php:8.4-cli php vendor/bin/phpunit --no-coverage --filter 'PaketKlienMenuTest|StyleBindingTest|PersetujuanMenuTest|ModePemilikDashboardTest|DashboardKartuTest'
```

Expected:
- kedua berkas JS `semua lolos`; loop JS tanpa `GAGAL`;
- PHPUnit PASS. `StyleBindingTest` memindai partial baru: setiap `:style` di sana objek atau ternary objek, jadi tidak ada temuan.

- [ ] **Step 7: Commit**

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3
git add app/Http/Controllers/DashboardController.php resources/views/dashboard.blade.php resources/views/dashboard/partials/paket-klien.blade.php tests/Feature/PaketKlienMenuTest.php tests/js/paket-klien-menu.test.mjs
git commit -m "feat(paket-klien): menu Paket Klien di dasbor dengan tabel, filter, rincian, dan aksi

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Janji Manual "Pakai kuota paket"

**Files:**
- Modify: `resources/views/dashboard.blade.php` (state Janji Manual ±baris 551, `openManualModal` ±baris 931, `searchManualClients` ±baris 992, `manualDurasi` ±baris 1014, `ambilJamManual` ±baris 1049, `loadManualSlots` ±baris 1057, `cariJamTerdekat` ±baris 1081, `manualPesanJam` ±baris 1157, `submitManualAppointment` ±baris 1165; markup modal ±baris 6495–6605)
- Test: `tests/js/janji-kuota.test.mjs`

**Interfaces:**
- Consumes: rute FE Task 2 (`GET /dashboard/paket-klien/kuota?clientId=` → `{ kuota: QuotaFe[] }`; `GET /dashboard/paket-klien/{purchaseId}/slot?purchaseItemId=&date=` → `{ times, live, lastDate, unavailable? }`; `POST /dashboard/paket-klien/{purchaseId}/sesi` → 201 `{ message }` / 4xx `{ message }`). Dari Task 3: `PaketKlien.kuotaTerpilih`, `PaketKlien.labelPembelianKuota`, `PaketKlien.labelItemKuota`. Dari dashApp yang sudah ada: `resetManualJam`, `loadManualSlots`, `loadManualServices`, `salahJamLain`, `pilihSlotManual`, `mulaiJamLain`, `pilihJamLain`, `muatHalaman`, `halKini`, `nonceBaru`, `todayIso`, `geserTanggal`, `idDate`, `csrf`.
- Produces (state + method dashApp):
  - state: `manualKuota: QuotaFe[]`, `manualKuotaStatus: 'idle'|'memuat'|'ada'|'kosong'|'gagal'`, `manualKuotaSeq: number`, `manualPakaiKuota: boolean`, `manualKuotaBeli: string`, `manualKuotaItem: string`
  - getter: `kuotaPembelian`, `kuotaTerpilih` (`{ purchase, item } | null`), `manualMaxDate` (`'' | 'YYYY-MM-DD'`), `ringkasanKuota`
  - method: `resetKuotaManual()`, `pilihKlienManual()`, `aturKuotaManual(pakai: boolean)`, `pilihPembelianKuota()`, `terapkanItemKuota()`, `lepasKuotaManual()`, `labelPembelianKuota(p)`, `labelItemKuota(i)`, `submitKuotaManual()`
  - keadaan jam baru `manualSlotsStatus = 'lewat-masa'`

- [ ] **Step 1: Tulis tes yang gagal**

`tests/js/janji-kuota.test.mjs`:

```js
// tests/js/janji-kuota.test.mjs
// "Pakai kuota paket" di modal Janji Manual, pada dashApp() yang SEBENARNYA dengan
// fetch palsu yang meniru PaketKlienController.
//
// Yang dibuktikan (spec backend 2026-12-18 §4):
//  - kuota dimuat setelah klien dipilih; gagal/kosong = Janji Manual biasa tanpa pilihan;
//  - jawaban kuota basi (klien sudah diganti) dibuang;
//  - memakai kuota mengunci psikolog, klinik, layanan, durasi; jam dari slot staf paket;
//  - tanggal dibatasi masa berlaku, termasuk pencarian tanggal terdekat;
//  - kiriman ke /dashboard/paket-klien/{id}/sesi, bukan /dashboard/appointments/manual;
//  - jam di luar jadwal ikut dengan outsideSchedule + konfirmasi, dan catatan dikirim sebagai notes;
//  - mematikan kuota mengembalikan form biasa.
// Jalankan: node tests/js/janji-kuota.test.mjs

import { readFileSync } from 'node:fs';
import { runInThisContext } from 'node:vm';
import { bladeDashboard as blade, skripDashApp } from './_skrip-dashboard.mjs';

globalThis.window = globalThis;
const payloadHalaman = { role: 'admin', profile: { practiceId: 4 }, patients: [], totals: {}, sessions: [], clinics: [], doctors: [] };
globalThis.document = {
  getElementById: (id) => (id === 'dash-payload' ? { textContent: JSON.stringify(payloadHalaman) } : null),
  querySelector: () => ({ content: 'csrf' }),
  createElement: () => ({ click() {}, remove() {} }),
  body: { appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {} };

const isoLokal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const hariKe = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return isoLokal(d); };

const KUOTA = [
  { purchaseId: 'clpb1', packageName: 'Paket A', professional: { id: 34, name: 'Dianda' }, clinicId: 4, expiresAt: null, lastDate: hariKe(20),
    items: [{ purchaseItemId: 'clpi1', serviceId: 3002, serviceName: 'Konseling', durationMinutes: 60, quantity: 4, remaining: 3 }] },
  { purchaseId: 'clpb2', packageName: 'Paket B', professional: { id: 34, name: 'Dianda' }, clinicId: 4, expiresAt: null, lastDate: hariKe(40),
    items: [{ purchaseItemId: 'clpi2', serviceId: 3001, serviceName: 'Tes Psikologi', durationMinutes: 120, quantity: 1, remaining: 1 }] },
];
const SLOT_BAKU = () => ({ times: ['10:00', '13:00'], live: true, lastDate: hariKe(40) });
const SESI_OK = { status: 201, json: { ok: true, message: 'Sesi paket dijadwalkan. Lunas via paket, tanpa tagihan.' } };

let permintaan = [];
let kuotaJawab = { status: 200, json: { kuota: KUOTA } };
let tahanKuota = null;
let slotJawab = SLOT_BAKU;
let sesiJawab = SESI_OK;
globalThis.fetch = (url, init = {}) => new Promise((lepas) => {
  const u = String(url);
  const jawab = (status, json) => lepas({ ok: status >= 200 && status < 300, status, json: async () => json });
  permintaan.push({ url: u, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
  if (u.startsWith('/dashboard/paket-klien/kuota')) {
    const balas = () => jawab(kuotaJawab.status, typeof kuotaJawab.json === 'function' ? kuotaJawab.json(u) : kuotaJawab.json);
    if (tahanKuota) { tahanKuota.push(balas); return; }
    return balas();
  }
  if (/^\/dashboard\/paket-klien\/[a-z0-9]+\/slot\?/.test(u)) return jawab(200, slotJawab(u));
  if (/^\/dashboard\/paket-klien\/[a-z0-9]+\/sesi$/.test(u)) return jawab(sesiJawab.status, sesiJawab.json);
  if (u.startsWith('/dashboard/appointments/manual-services')) return jawab(200, { ok: true, services: [] });
  return jawab(200, { times: [], live: true, data: [] });
});
const tenang = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };

runInThisContext(readFileSync(new URL('../../public/js/jadwal-mingguan.js', import.meta.url), 'utf8'));
runInThisContext(readFileSync(new URL('../../public/js/paket-klien.js', import.meta.url), 'utf8'));
runInThisContext(skripDashApp);

let gagal = 0;
const cek = (nama, ok, info = '') => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${nama}${ok ? '' : '  ' + info}`);
  if (!ok) gagal++;
};

const app = window.dashApp();
app.showToast = () => {};
const awal = () => {
  permintaan = []; kuotaJawab = { status: 200, json: { kuota: KUOTA } }; tahanKuota = null; slotJawab = SLOT_BAKU; sesiJawab = SESI_OK;
  app.manualForm = { clientId: '', clientName: '', clientEmail: '', clientMobile: '', serviceId: '', professionalId: '', clinicId: '4', date: hariKe(1), startTime: '', notes: '' };
  app.resetManualJam(); app.resetKuotaManual();
  app.manualError = ''; app.manualDone = ''; app.manualPercobaan = 'nonce-percobaan-0001';
};
const permintaanSlot = () => permintaan.filter((p) => p.url.includes('/slot?'));

// 1. Kuota dimuat setelah klien dipilih, belum dipakai.
awal();
app.manualForm.clientId = '77';
await app.pilihKlienManual();
cek('kuota diminta untuk klien terpilih', permintaan.some((p) => p.url === '/dashboard/paket-klien/kuota?clientId=77'));
cek('kuota ada', app.manualKuotaStatus === 'ada' && app.manualKuota.length === 2, app.manualKuotaStatus);
cek('belum dipakai sebelum dicentang', app.manualPakaiKuota === false);

// 2. Pakai kuota: kunci psikolog/klinik/layanan/durasi; jam dari slot staf paket.
permintaan = [];
app.aturKuotaManual(true);
await tenang();
cek('pembelian dan item pertama terpilih', app.manualKuotaBeli === 'clpb1' && app.manualKuotaItem === 'clpi1');
cek('psikolog, klinik, layanan dikunci', app.manualForm.professionalId === '34' && app.manualForm.clinicId === '4' && app.manualForm.serviceId === '3002',
  JSON.stringify(app.manualForm));
cek('durasi mengikuti item', app.manualDurasi === 60, String(app.manualDurasi));
cek('batas tanggal = lastDate', app.manualMaxDate === hariKe(20), app.manualMaxDate);
cek('jam dari slot staf paket', permintaanSlot()[0] && permintaanSlot()[0].url === `/dashboard/paket-klien/clpb1/slot?purchaseItemId=clpi1&date=${hariKe(1)}`,
  permintaanSlot()[0] && permintaanSlot()[0].url);
cek('slot publik tidak dipanggil', !permintaan.some((p) => p.url.startsWith('/dashboard/appointments/slots')));
cek('jam tampil', app.manualSlotsStatus === 'ada' && JSON.stringify(app.manualSlots) === '["10:00","13:00"]');

// 3. Tanggal sesudah masa berlaku: tanpa permintaan, pesan jelas.
permintaan = [];
app.manualForm.date = hariKe(25);
app.loadManualSlots();
await tenang();
cek('lewat masa berlaku', app.manualSlotsStatus === 'lewat-masa' && permintaanSlot().length === 0, app.manualSlotsStatus);
cek('pesan lewat masa', app.manualPesanJam.startsWith('Tanggal ini melewati masa berlaku paket.'), app.manualPesanJam);
cek('jam lain tidak ditawarkan', app.manualBolehJamLain === false);

// 4. Pencarian tanggal terdekat berhenti di lastDate.
permintaan = [];
slotJawab = () => ({ times: [], live: true, lastDate: hariKe(20) });
app.manualForm.date = hariKe(18);
app.loadManualSlots();
await tenang();
const tanggalDiminta = permintaanSlot().map((p) => new URL(p.url, 'http://x').searchParams.get('date'));
cek('tanggal terdekat tidak melewati lastDate', tanggalDiminta.length === 3 && tanggalDiminta.every((d) => d <= hariKe(20)), JSON.stringify(tanggalDiminta));
cek('tidak ada tanggal lain dalam masa berlaku', app.manualJamTerdekat === '', String(app.manualJamTerdekat));
slotJawab = SLOT_BAKU;

// 5. Ganti pembelian: item pertamanya, durasi dan batasnya ikut.
app.manualForm.date = hariKe(1);
app.manualKuotaBeli = 'clpb2';
app.pilihPembelianKuota();
await tenang();
cek('item pembelian kedua', app.manualKuotaItem === 'clpi2' && app.manualForm.serviceId === '3001' && app.manualDurasi === 120);
cek('batas pembelian kedua', app.manualMaxDate === hariKe(40));

// 6. Kirim: ke endpoint sesi paket, bukan Janji Manual biasa.
app.pilihSlotManual('10:00');
cek('ringkasan menyebut paket, layanan, jam', app.ringkasanKuota.startsWith('Paket B · Tes Psikologi (120 menit) · ') && app.ringkasanKuota.endsWith(', 10:00 WIB'), app.ringkasanKuota);
permintaan = [];
await app.submitManualAppointment();
await tenang();
const kirim = permintaan.find((p) => p.url === '/dashboard/paket-klien/clpb2/sesi');
cek('badan sesi paket', kirim && JSON.stringify(kirim.body) === JSON.stringify({
  percobaan: 'nonce-percobaan-0001', purchaseItemId: 'clpi2', date: hariKe(1), startTime: '10:00', outsideSchedule: false,
}), kirim && JSON.stringify(kirim.body));
cek('tidak lewat Janji Manual biasa', !permintaan.some((p) => p.url === '/dashboard/appointments/manual'));
cek('ringkasan selesai dari server, nonce baru', app.manualDone === SESI_OK.json.message && app.manualPercobaan !== 'nonce-percobaan-0001');

// 7. Galat server tampil apa adanya.
app.manualDone = ''; app.manualError = '';
sesiJawab = { status: 424, json: { message: 'Kuota layanan ini di paket tersebut sudah habis.' } };
app.pilihSlotManual('13:00');
await app.submitManualAppointment();
cek('galat server tampil', app.manualError === 'Kuota layanan ini di paket tersebut sudah habis.' && !app.manualBusy, app.manualError);
sesiJawab = SESI_OK;

// 8. Jam di luar jadwal dari kuota.
app.manualError = '';
app.mulaiJamLain();
app.pilihJamLain('19:00');
app.manualKonfirmasi = true;
app.manualForm.notes = 'Klien minta sesi daring';
permintaan = [];
await app.submitManualAppointment();
const luar = permintaan.find((p) => p.url.endsWith('/sesi'));
cek('di luar jadwal: outsideSchedule + konfirmasi', luar && luar.body.outsideSchedule === true && luar.body.konfirmasiPsikolog === true && luar.body.startTime === '19:00',
  luar && JSON.stringify(luar.body));
cek('catatan ikut dikirim dalam mode kuota', luar && luar.body.notes === 'Klien minta sesi daring');
app.manualForm.notes = '';

// 9. Matikan kuota: form biasa kembali.
app.aturKuotaManual(false);
cek('kuota dilepas', !app.manualPakaiKuota && app.manualForm.serviceId === '' && app.manualForm.professionalId === '' && app.manualMaxDate === '');

// 10. Klien diganti saat kuota dipakai: dilepas dan dimuat ulang.
awal();
app.manualForm.clientId = '77';
await app.pilihKlienManual();
app.aturKuotaManual(true);
await tenang();
app.manualForm.clientId = '';
await app.pilihKlienManual();
cek('klien kosong: kuota dilepas dan disembunyikan', !app.manualPakaiKuota && app.manualKuotaStatus === 'idle' && app.manualForm.serviceId === '');

// 11–12. Gagal dan kosong.
awal();
kuotaJawab = { status: 424, json: { message: 'Sistem sedang sibuk.' } };
app.manualForm.clientId = '77';
await app.pilihKlienManual();
cek('kuota gagal: Janji Manual biasa', app.manualKuotaStatus === 'gagal' && app.manualKuota.length === 0 && !app.manualPakaiKuota);
kuotaJawab = { status: 200, json: { kuota: [] } };
await app.pilihKlienManual();
cek('kuota kosong', app.manualKuotaStatus === 'kosong');

// 13. Jawaban kuota basi dibuang.
awal();
kuotaJawab = { status: 200, json: (u) => ({ kuota: u.endsWith('=77') ? KUOTA : [] }) };
tahanKuota = [];
app.manualForm.clientId = '77';
app.pilihKlienManual();
app.manualForm.clientId = '78';
app.pilihKlienManual();
const [k77, k78] = tahanKuota;
tahanKuota = null;
k78(); await tenang(); k77(); await tenang();
cek('jawaban klien lama tidak menimpa', app.manualKuotaStatus === 'kosong' && app.manualKuota.length === 0, app.manualKuotaStatus);

// 14. Paket tidak aktif lagi.
awal();
app.manualForm.clientId = '77';
await app.pilihKlienManual();
slotJawab = () => ({ times: [], live: true, lastDate: null, unavailable: true });
app.aturKuotaManual(true);
await tenang();
cek('tidak dilayani dalam mode kuota', app.manualSlotsStatus === 'tidak-dilayani' && app.manualPesanJam.startsWith('Paket ini tidak aktif lagi'), app.manualPesanJam);

// 15. Markup.
cek('pilih klien memuat kuota', /x-model="manualForm.clientId" @change="pilihKlienManual\(\)"/.test(blade));
cek('pilihan muncul hanya bila ada kuota', blade.includes(`x-show="manualKuotaStatus === 'ada'"`) && blade.includes('Pakai kuota paket'));
cek('tanggal dibatasi masa berlaku', blade.includes(':max="manualMaxDate || null"'));
cek('ringkasan Lunas via paket', blade.includes('Lunas via paket') && blade.includes('x-text="ringkasanKuota"'));
cek('catatan tetap tampil dalam mode kuota', blade.includes('<label class="lbl">Catatan (opsional)</label>') && !/x-show="!manualPakaiKuota"[^>]*><label class="lbl">Catatan/.test(blade));
cek('tombol Pesan tetap dikunci tanpa centang', /:disabled="manualBusy \|\| \(manualPerluKonfirmasi && !manualKonfirmasi\)"/.test(blade));

if (gagal) { console.log(`\n${gagal} gagal`); process.exit(1); }
console.log('\nsemua lolos');
```

- [ ] **Step 2: Jalankan tes, pastikan gagal**

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3 && node tests/js/janji-kuota.test.mjs
```

Expected: FAIL — `TypeError: app.resetKuotaManual is not a function`.

- [ ] **Step 3: State Janji Manual**

Di `resources/views/dashboard.blade.php`, ganti:

```js
    manualLuarJadwal: false, manualJamLain: "", manualKonfirmasi: false,
```

dengan:

```js
    manualLuarJadwal: false, manualJamLain: "", manualKonfirmasi: false,
    // Pakai kuota paket (paket sesi fase 3): pembelian aktif bersisa milik klien terpilih,
    // dari /dashboard/paket-klien/kuota. Keadaan: idle | memuat | ada | kosong | gagal.
    // Gagal = Janji Manual berjalan seperti biasa tanpa pilihan paket.
    manualKuota: [], manualKuotaStatus: "idle", manualKuotaSeq: 0,
    manualPakaiKuota: false, manualKuotaBeli: "", manualKuotaItem: "",
```

- [ ] **Step 4: Sambungan ke alur yang sudah ada**

4a. `openManualModal`: ganti

```js
      this.manualPercobaan = nonceBaru();
      this.resetManualJam();
      this.manualModal = true;
```

dengan:

```js
      this.manualPercobaan = nonceBaru();
      this.resetManualJam();
      this.resetKuotaManual();
      this.manualModal = true;
```

4b. `searchManualClients`: ganti

```js
        if (this.manualForm.clientId && !this.manualClients.some(c => String(c.id) === String(this.manualForm.clientId))) this.manualForm.clientId = "";
```

dengan:

```js
        if (this.manualForm.clientId && !this.manualClients.some(c => String(c.id) === String(this.manualForm.clientId))) { this.manualForm.clientId = ""; this.pilihKlienManual(); }
```

4c. `manualDurasi`: ganti

```js
    get manualDurasi() {
      const s = this.manualServices.find(x => String(x.id) === String(this.manualForm.serviceId));
```

dengan:

```js
    get manualDurasi() {
      // Kuota paket: durasi mengikuti item paket, bukan daftar layanan publik.
      if (this.manualPakaiKuota) { const k = this.kuotaTerpilih; return k ? Number(k.item.durationMinutes) || 0 : 0; }
      const s = this.manualServices.find(x => String(x.id) === String(this.manualForm.serviceId));
```

4d. `ambilJamManual`: ganti seluruh method

```js
    async ambilJamManual(date) {
      const q = new URLSearchParams({ professionalId: this.manualForm.professionalId, serviceId: this.manualForm.serviceId, date });
      if (this.manualForm.clinicId) q.set("clinicId", this.manualForm.clinicId);
      const res = await fetch(`/dashboard/appointments/slots?${q}`, { headers: { "Accept": "application/json" } });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json) throw new Error((json && json.message) || "Gagal memuat slot.");
      return json;
    },
```

dengan:

```js
    async ambilJamManual(date) {
      // Kuota paket: jam dari slot staf paket (PaketKlienController::slot), dengan bentuk
      // jawaban yang sama, karena layanan khusus paket boleh tidak publik.
      const k = this.manualPakaiKuota ? this.kuotaTerpilih : null;
      let url;
      if (k) {
        url = `/dashboard/paket-klien/${encodeURIComponent(k.purchase.purchaseId)}/slot?` + new URLSearchParams({ purchaseItemId: k.item.purchaseItemId, date });
      } else {
        const q = new URLSearchParams({ professionalId: this.manualForm.professionalId, serviceId: this.manualForm.serviceId, date });
        if (this.manualForm.clinicId) q.set("clinicId", this.manualForm.clinicId);
        url = `/dashboard/appointments/slots?${q}`;
      }
      const res = await fetch(url, { headers: { "Accept": "application/json" } });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json) throw new Error((json && json.message) || "Gagal memuat slot.");
      return json;
    },
```

4e. `loadManualSlots`: ganti

```js
      if (this.manualForm.date < todayIso()) { this.manualSlotsStatus = "lampau"; return; }
```

dengan:

```js
      if (this.manualForm.date < todayIso()) { this.manualSlotsStatus = "lampau"; return; }
      // Kuota paket: tanggal dibatasi masa berlaku (lastDate dari backend).
      if (this.manualMaxDate && this.manualForm.date > this.manualMaxDate) { this.manualSlotsStatus = "lewat-masa"; return; }
```

4f. `cariJamTerdekat`: ganti

```js
      const tanggal = Array.from({ length: 14 }, (_, i) => geserTanggal(this.manualForm.date, i + 1));
```

dengan:

```js
      const batas = this.manualMaxDate;
      const tanggal = Array.from({ length: 14 }, (_, i) => geserTanggal(this.manualForm.date, i + 1)).filter((d) => !batas || d <= batas);
```

4g. `manualPesanJam`: ganti

```js
    get manualPesanJam() {
      return {
```

dengan:

```js
    get manualPesanJam() {
      if (this.manualSlotsStatus === "lewat-masa") return `Tanggal ini melewati masa berlaku paket. Pilih tanggal paling lambat ${idDate(this.manualMaxDate)}.`;
      if (this.manualPakaiKuota && this.manualSlotsStatus === "tidak-dilayani") return "Paket ini tidak aktif lagi, atau layanannya sudah nonaktif. Pilih paket lain, atau matikan Pakai kuota paket.";
      return {
```

4h. `submitManualAppointment`: ganti

```js
    async submitManualAppointment() {
      if (this.manualBusy) return;
      this.manualError = "";
```

dengan:

```js
    async submitManualAppointment() {
      if (this.manualBusy) return;
      this.manualError = "";
      if (this.manualPakaiKuota) return this.submitKuotaManual();
```

- [ ] **Step 5: Method kuota**

Sisipkan tepat SEBELUM baris `    async submitManualAppointment() {`:

```js
    // ── Janji Manual: pakai kuota paket (paket sesi fase 3) ──
    // Spec backend docs/superpowers/specs/2026-12-18-paket-sesi-fase-3-design.md §4. Setelah
    // klien dipilih, pembelian aktif bersisanya dimuat; kalau ada, staf boleh memakai kuota.
    // Psikolog, klinik, layanan, dan durasi lalu dikunci sesuai item. Pemilih jam yang sama
    // dipakai, dengan jam dari slot staf paket dan tanggal dibatasi masa berlaku. Sesi
    // langsung terjadwal tanpa tagihan; di luar jadwal tidak membuat Sesi Dadakan karena
    // backend sendiri memeriksa bentroknya.
    resetKuotaManual() {
      this.manualKuotaSeq++;
      this.manualKuota = []; this.manualKuotaStatus = "idle";
      this.manualPakaiKuota = false; this.manualKuotaBeli = ""; this.manualKuotaItem = "";
    },
    async pilihKlienManual() {
      if (this.manualPakaiKuota) this.lepasKuotaManual();
      this.resetKuotaManual();
      const id = String(this.manualForm.clientId || "");
      if (!id) return;
      const seq = this.manualKuotaSeq;
      this.manualKuotaStatus = "memuat";
      try {
        const res = await fetch(`/dashboard/paket-klien/kuota?clientId=${encodeURIComponent(id)}`, { headers: { "Accept": "application/json" } });
        const json = await res.json().catch(() => null);
        if (seq !== this.manualKuotaSeq) return;
        const daftar = res.ok && json && Array.isArray(json.kuota) ? json.kuota : null;
        if (!daftar) { this.manualKuotaStatus = "gagal"; return; }
        this.manualKuota = daftar;
        this.manualKuotaStatus = daftar.length ? "ada" : "kosong";
      } catch (e) { if (seq === this.manualKuotaSeq) this.manualKuotaStatus = "gagal"; }
    },
    get kuotaPembelian() { return this.manualKuota.find((p) => p.purchaseId === this.manualKuotaBeli) || null; },
    // window.PaketKlien dari public/js/paket-klien.js. Dijaga: tes dashApp lain tidak
    // memuat berkas itu, dan getter di bawah dibaca oleh alur Janji Manual biasa.
    get kuotaTerpilih() { return window.PaketKlien ? PaketKlien.kuotaTerpilih(this.manualKuota, this.manualKuotaBeli, this.manualKuotaItem) : null; },
    get manualMaxDate() {
      if (!this.manualPakaiKuota) return "";
      const k = this.kuotaTerpilih;
      return k ? k.purchase.lastDate : "";
    },
    get ringkasanKuota() {
      if (!this.manualPakaiKuota) return "";
      const k = this.kuotaTerpilih;
      if (!k) return "";
      const jam = this.manualLuarJadwal ? this.manualJamLain : this.manualForm.startTime;
      return `${k.purchase.packageName} · ${k.item.serviceName} (${k.item.durationMinutes} menit) · ${idDate(this.manualForm.date)}` + (jam ? `, ${jam} WIB` : ", jam belum dipilih");
    },
    labelPembelianKuota(p) { return window.PaketKlien ? PaketKlien.labelPembelianKuota(p) : p.packageName; },
    labelItemKuota(i) { return window.PaketKlien ? PaketKlien.labelItemKuota(i) : i.serviceName; },
    aturKuotaManual(pakai) {
      if (!pakai) { this.lepasKuotaManual(); return; }
      const p = this.manualKuota[0];
      if (!p || !p.items || !p.items[0]) return;
      this.manualPakaiKuota = true;
      this.manualKuotaBeli = p.purchaseId;
      this.manualKuotaItem = p.items[0].purchaseItemId;
      this.terapkanItemKuota();
    },
    pilihPembelianKuota() {
      const p = this.kuotaPembelian;
      this.manualKuotaItem = p && p.items && p.items[0] ? p.items[0].purchaseItemId : "";
      this.terapkanItemKuota();
    },
    terapkanItemKuota() {
      const k = this.kuotaTerpilih;
      if (!k) { this.resetManualJam(); return; }
      this.manualForm.professionalId = String(k.purchase.professional.id);
      this.manualForm.clinicId = String(k.purchase.clinicId);
      this.manualForm.serviceId = String(k.item.serviceId);
      this.manualLayanan = "";
      if (!this.manualForm.date || this.manualForm.date > k.purchase.lastDate) this.manualForm.date = todayIso();
      this.loadManualSlots();
    },
    // Kembali ke Janji Manual biasa: psikolog, klinik, dan layanan seperti saat modal dibuka.
    lepasKuotaManual() {
      this.manualPakaiKuota = false; this.manualKuotaBeli = ""; this.manualKuotaItem = "";
      const psikolog = this.peranUi === "psikolog" || this.peranUi === "doctor";
      this.manualForm.professionalId = psikolog ? (String(this.profile.professionalId || this.profile.id || "") || this.manualCurrentProId) : "";
      this.manualForm.clinicId = (this.peranUi === "admin" || this.peranUi === "psikolog") ? (this.profile.practiceId || "") : "";
      this.loadManualServices();
    },
    async submitKuotaManual() {
      const k = this.kuotaTerpilih;
      if (!k) { this.manualError = "Pilih paket dan layanannya."; return; }
      if (!this.manualForm.date) { this.manualError = "Pilih tanggal sesi."; return; }
      if (this.manualForm.date > k.purchase.lastDate) { this.manualError = `Tanggal ini melewati masa berlaku paket. Pilih tanggal paling lambat ${idDate(k.purchase.lastDate)}.`; return; }
      if (this.manualLuarJadwal) {
        const salah = this.salahJamLain();
        if (salah) { this.manualError = salah; return; }
      } else if (!this.manualForm.startTime) { this.manualError = this.manualPesanJam; return; }
      this.manualBusy = true;
      try {
        if (!this.manualPercobaan) this.manualPercobaan = nonceBaru();
        const body = {
          percobaan: this.manualPercobaan,
          purchaseItemId: k.item.purchaseItemId,
          date: this.manualForm.date,
          startTime: this.manualLuarJadwal ? this.manualJamLain : this.manualForm.startTime,
          outsideSchedule: !!this.manualLuarJadwal,
        };
        if (this.manualLuarJadwal) body.konfirmasiPsikolog = !!this.manualKonfirmasi;
        // Catatan ikut ke janji temunya, sama dengan Janji Manual biasa (spec §5b).
        if (this.manualForm.notes) body.notes = this.manualForm.notes;
        const res = await fetch(`/dashboard/paket-klien/${encodeURIComponent(k.purchase.purchaseId)}/sesi`, { method: "POST", headers: { "Content-Type": "application/json", "Accept": "application/json", "X-CSRF-TOKEN": csrf }, body: JSON.stringify(body) });
        const json = await res.json().catch(() => null);
        if (!res.ok) throw new Error((json && json.message) || "Sesi paket gagal dijadwalkan.");
        this.manualDone = (json && json.message) || "Sesi paket dijadwalkan. Lunas via paket, tanpa tagihan.";
        this.manualPercobaan = nonceBaru();
        this.muatHalaman("sessions", "appts", this.halKini("appts"));
      } catch (e) { this.manualError = e.message; } finally { this.manualBusy = false; }
    },
```

- [ ] **Step 6: Markup modal Janji Manual**

Semua di dalam blok `{{-- ═══ MODAL APPOINTMENT MANUAL ═══ --}}`.

6a. Deskripsi atas. Ganti baris yang diawali

```blade
      <div style="font-size:12.5px;color:#8A90A6;margin-top:4px;line-height:1.5">Bantu klien yang tidak bisa memesan sendiri:
```

dengan menambahkan `x-show="!manualPakaiKuota" ` sesudah `<div ` (isi teksnya tidak berubah), lalu sisipkan tepat sesudah baris itu:

```blade
      <div x-show="manualPakaiKuota" style="font-size:12.5px;color:#8A90A6;margin-top:4px;line-height:1.5">Sesi dari kuota paket langsung terjadwal, tanpa tagihan dan tanpa persetujuan psikolog. Satu kuota paket klien terpakai.</div>
```

6b. Pilihan klien memuat kuota. Ganti

```blade
          <select class="inp inp-blue" x-model="manualForm.clientId" style="margin-bottom:8px">
```

dengan:

```blade
          <select class="inp inp-blue" x-model="manualForm.clientId" @change="pilihKlienManual()" style="margin-bottom:8px">
```

6c. Pilihan kuota. Di blok "1 · Klien", ganti

```blade
          <div x-show="!manualForm.clientId" style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
            <input class="inp inp-blue" x-model="manualForm.clientName" placeholder="Nama lengkap *">
            <input class="inp inp-blue" x-model="manualForm.clientEmail" placeholder="Email *">
            <input class="inp inp-blue" x-model="manualForm.clientMobile" placeholder="No HP *">
          </div>
```

dengan (pembungkus x-show baru untuk grid, lalu pilihan kuota):

```blade
          <div x-show="!manualForm.clientId">
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
              <input class="inp inp-blue" x-model="manualForm.clientName" placeholder="Nama lengkap *">
              <input class="inp inp-blue" x-model="manualForm.clientEmail" placeholder="Email *">
              <input class="inp inp-blue" x-model="manualForm.clientMobile" placeholder="No HP *">
            </div>
          </div>
          {{-- Pakai kuota paket (paket sesi fase 3). Muncul hanya bila klien terpilih punya
               pembelian aktif bersisa; gagal memuat = tidak muncul, Janji Manual biasa jalan. --}}
          <div x-show="manualKuotaStatus === 'memuat'" style="font-size:12px;color:#94A3B8;margin-top:8px">Memeriksa paket klien…</div>
          <div x-show="manualKuotaStatus === 'ada'" style="margin-top:10px;background:#fff;border:1px solid #C7D2FE;border-radius:10px;padding:10px 12px">
            <label style="display:flex;align-items:center;gap:8px;font-size:12.5px;color:#334155;font-weight:700;cursor:pointer">
              <input type="checkbox" :checked="manualPakaiKuota" @change="aturKuotaManual($event.target.checked)"> Pakai kuota paket
            </label>
            <div x-show="manualPakaiKuota" style="margin-top:8px">
              <select class="inp inp-blue" x-model="manualKuotaBeli" @change="pilihPembelianKuota()" aria-label="Pembelian paket" style="margin-bottom:8px">
                <template x-for="p in manualKuota" :key="p.purchaseId"><option :value="p.purchaseId" :selected="p.purchaseId === manualKuotaBeli" x-text="labelPembelianKuota(p)"></option></template>
              </select>
              <select class="inp inp-blue" x-model="manualKuotaItem" @change="terapkanItemKuota()" aria-label="Layanan dari paket">
                <template x-for="i in (kuotaPembelian ? kuotaPembelian.items : [])" :key="i.purchaseItemId"><option :value="i.purchaseItemId" :selected="i.purchaseItemId === manualKuotaItem" x-text="labelItemKuota(i)"></option></template>
              </select>
            </div>
          </div>
```

(Grid klien baru dulu langsung ber-`x-show` sekaligus `display:grid`, sehingga tampil kembali sebagai blok setelah disembunyikan. Pembungkus ini memperbaikinya sesuai aturan Global Constraints.)

6d. Bagian "2 · Layanan & Psikolog": ganti

```blade
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
            {{-- Psikolog hanya memesan untuk dirinya sendiri: manual-meta hanya
```

dengan:

```blade
          <div x-show="!manualPakaiKuota">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
            {{-- Psikolog hanya memesan untuk dirinya sendiri: manual-meta hanya
```

lalu ganti

```blade
          <div x-show="manualServicesError" style="font-size:12px;color:#B3261E;margin-top:8px" x-text="manualServicesError"></div>
```

dengan:

```blade
          <div x-show="manualServicesError" style="font-size:12px;color:#B3261E;margin-top:8px" x-text="manualServicesError"></div>
          </div>
          {{-- Kuota paket: psikolog dan layanan dikunci sesuai item paket. --}}
          <div x-show="manualPakaiKuota" style="font-size:13px;color:#334155;line-height:1.6">
            <div><b x-text="kuotaTerpilih ? kuotaTerpilih.item.serviceName : ''"></b> · <span x-text="kuotaTerpilih ? kuotaTerpilih.item.durationMinutes + ' menit' : ''"></span></div>
            <div>bersama <span x-text="kuotaTerpilih ? kuotaTerpilih.purchase.professional.name : ''"></span></div>
            <div style="font-size:12px;color:#64748B">Psikolog dan layanan dikunci sesuai paket.</div>
          </div>
```

6e. Tanggal dibatasi masa berlaku. Ganti

```blade
            <input class="inp inp-blue" type="date" x-model="manualForm.date" :min="manualMinDate" @change="loadManualSlots()">
```

dengan:

```blade
            <input class="inp inp-blue" type="date" x-model="manualForm.date" :min="manualMinDate" :max="manualMaxDate || null" @change="loadManualSlots()">
```

6f. Pesan keadaan jam. Ganti

```blade
          <div x-show="manualSlotsStatus === 'lampau' || manualSlotsStatus === 'tidak-dilayani'"
```

dengan:

```blade
          <div x-show="manualSlotsStatus === 'lampau' || manualSlotsStatus === 'tidak-dilayani' || manualSlotsStatus === 'lewat-masa'"
```

(sisa atribut di baris itu tidak berubah).

6g. Catatan di luar jadwal. Ganti

```blade
            <div style="font-size:12px;color:#9A6B00;margin-top:6px">Jam ini di luar jadwal praktik. Sesi Dadakan akan dibuat otomatis.</div>
```

dengan:

```blade
            <div style="font-size:12px;color:#9A6B00;margin-top:6px" x-text="manualPakaiKuota ? 'Jam ini di luar jadwal praktik. Sistem tetap memeriksa bentrok dengan janji psikolog.' : 'Jam ini di luar jadwal praktik. Sesi Dadakan akan dibuat otomatis.'"></div>
```

6h. Isian Catatan **tidak diubah**: ia tetap tampil dalam mode kuota, dan `submitKuotaManual` mengirim isinya sebagai `notes` (spec §5b).

6i. Ringkasan "Lunas via paket". Ganti

```blade
        <div x-show="manualError" style="background:#FCE9E7;color:#B3261E;font-size:12.5px;font-weight:600;padding:10px 13px;border-radius:11px" x-text="manualError"></div>
```

dengan:

```blade
        <div x-show="manualPakaiKuota && !manualDone" style="background:#EEF7F1;border:1px solid #CDE8D6;border-radius:12px;padding:12px 14px;font-size:12.5px;color:#1B6B3A;line-height:1.6">
          <div style="font-weight:800">Ringkasan · Lunas via paket</div>
          <div x-text="ringkasanKuota"></div>
          <div>Tanpa tagihan dan tanpa langkah bayar.</div>
        </div>
        <div x-show="manualError" style="background:#FCE9E7;color:#B3261E;font-size:12.5px;font-weight:600;padding:10px 13px;border-radius:11px" x-text="manualError"></div>
```

6j. Label tombol. Ganti

```blade
x-text="manualBusy ? 'Memesan…' : 'Pesan Sesi'"
```

dengan:

```blade
x-text="manualBusy ? 'Memesan…' : (manualPakaiKuota ? 'Jadwalkan dari Paket' : 'Pesan Sesi')"
```

(atribut `:disabled` di tombol itu TIDAK diubah; tes `janji-manual-jam` memeriksanya.)

- [ ] **Step 7: Jalankan tes, pastikan lulus**

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3
node tests/js/janji-kuota.test.mjs
for f in tests/js/*.test.mjs; do node "$f" >/dev/null || echo "GAGAL $f"; done
docker run --rm -v "$PWD/..":/pf -v "$PWD/../main/vendor":/pf/paket-sesi-fase-3/vendor \
  -w /pf/paket-sesi-fase-3 php:8.4-cli php vendor/bin/phpunit --no-coverage --filter 'StyleBindingTest|ManualAppointmentTest|PaketKlienMenuTest'
```

Expected:
- `janji-kuota` `semua lolos`; loop JS tanpa `GAGAL` (terutama `janji-manual-jam`, `opsi-durasi`, `cari-klien`, yang memakai alur Janji Manual biasa);
- PHPUnit PASS.

- [ ] **Step 8: Commit**

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3
git add resources/views/dashboard.blade.php tests/js/janji-kuota.test.mjs
git commit -m "feat(janji-manual): pakai kuota paket — jam dari slot paket, batas masa berlaku, lunas via paket

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Halaman kembali dan tombol Bayar untuk token `pt` kedaluwarsa (tunggakan §5.3)

**Files:**
- Modify: `app/Services/PaketApi.php` (`status()`, ±baris 176), `app/Http/Controllers/PaketBookingController.php` (`bayar()`, ±baris 160), `resources/views/paket-kembali.blade.php` (blok `@php` atas)
- Test: `tests/Feature/PaketKembaliTest.php`, `tests/Feature/PaketBookingTest.php`

**Interfaces:**
- Consumes (backend): 410 `payment_token_expired` dari `GET …/payment-status` dan `POST …/payment` (kontrak "Perubahan pada rute yang sudah ada").
- Produces:
  - `PaketApi::status(string $purchaseId, string $token): ?array` kini juga mengembalikan `['tokenExpired' => true]` untuk 410 (selain bentuk lama dan `null`)
  - `/booking/paket/bayar` → 424 `{ message: 'Tautan ini sudah kedaluwarsa; cek email Anda untuk tautan paket.', code: 'payment_token_expired' }`
  - `/book/paket/{hasil}?pt=` dengan token kedaluwarsa → judul "Tautan sudah kedaluwarsa", isi "Tautan ini sudah kedaluwarsa; cek email Anda untuk tautan paket.", tanpa muat ulang otomatis

- [ ] **Step 1: Tulis tes yang gagal**

Tambahkan ke `tests/Feature/PaketKembaliTest.php` (sesudah `test_paket_selesai_punya_kata_sendiri`):

```php
    public function test_token_bayar_kedaluwarsa_menyuruh_cek_email_tanpa_memuat_ulang(): void
    {
        $this->fakeStatus(['status' => 410, 'code' => 'payment_token_expired', 'detail' => 'Tautan ini sudah kedaluwarsa; cek email Anda untuk tautan paket'], 410);

        $this->get('/book/paket/success?pt='.$this->token())
            ->assertOk()
            ->assertSee('Tautan sudah kedaluwarsa')
            ->assertSee('Tautan ini sudah kedaluwarsa; cek email Anda untuk tautan paket.')
            ->assertDontSee('http-equiv="refresh"', false)
            ->assertDontSee('Status belum diketahui')
            ->assertDontSee('Atur jadwal sesi');
    }
```

Tambahkan ke `tests/Feature/PaketBookingTest.php` (sesudah `test_pembayaran_yang_sudah_dibuka_dijawab_pending`):

```php
    public function test_bayar_dengan_token_kedaluwarsa_menyuruh_cek_email(): void
    {
        Http::fake(['*/api/v1/public/package-purchases/'.self::PEMBELIAN.'/payment' => Http::response(
            ['status' => 410, 'code' => 'payment_token_expired'], 410
        )]);

        $this->postJson('/booking/paket/bayar', ['purchaseId' => self::PEMBELIAN, 'token' => 'tok-bayar'])
            ->assertStatus(424)
            ->assertJsonPath('code', 'payment_token_expired')
            ->assertJsonPath('message', 'Tautan ini sudah kedaluwarsa; cek email Anda untuk tautan paket.');
    }
```

- [ ] **Step 2: Jalankan tes, pastikan gagal**

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3
docker run --rm -v "$PWD/..":/pf -v "$PWD/../main/vendor":/pf/paket-sesi-fase-3/vendor \
  -w /pf/paket-sesi-fase-3 php:8.4-cli php vendor/bin/phpunit --no-coverage --filter 'kedaluwarsa'
```

Expected: FAIL — halaman kembali menampilkan "Status belum diketahui"; tombol Bayar menjawab "Status pembayaran belum pasti …".

- [ ] **Step 3: `PaketApi::status()` mengenali 410**

Di `app/Services/PaketApi.php`, method `status()`, ganti:

```php
        } catch (ApiException $e) {
            if (! in_array($e->status, [400, 404], true)) {
                logger()->warning('[paket] status pembayaran gagal: '.$e->getMessage());
            }

            return null;
        }
```

dengan:

```php
        } catch (ApiException $e) {
            // Token pt lebih tua dari 7 hari, atau token lama tanpa waktu terbit setelah
            // 2027-01-15 (spec backend fase 3 §5.3): halaman kembali menyuruh cek email.
            if ($e->status === 410) {
                return ['tokenExpired' => true];
            }
            if (! in_array($e->status, [400, 404], true)) {
                logger()->warning('[paket] status pembayaran gagal: '.$e->getMessage());
            }

            return null;
        }
```

Perbarui docblock method itu menjadi:

```php
    /**
     * Status pembayaran + ringkasan pembelian. null = belum ada pembayaran atau token tidak
     * dikenal; ['tokenExpired' => true] = token pembayaran sudah kedaluwarsa (410).
     */
```

- [ ] **Step 4: Tombol Bayar memetakan 410**

Di `app/Http/Controllers/PaketBookingController.php`, method `bayar()`, ganti:

```php
                $code === 'purchase_not_pending' => 'Paket ini tidak lagi menunggu pembayaran. Periksa email Anda.',
```

dengan:

```php
                $code === 'purchase_not_pending' => 'Paket ini tidak lagi menunggu pembayaran. Periksa email Anda.',
                $code === 'payment_token_expired' => 'Tautan ini sudah kedaluwarsa; cek email Anda untuk tautan paket.',
```

- [ ] **Step 5: View halaman kembali**

Di `resources/views/paket-kembali.blade.php`, blok `@php` atas, ganti:

```php
    $batal = $ps === 'cancelled';
    [$judul, $isi] = match (true) {
```

dengan:

```php
    $batal = $ps === 'cancelled';
    $kedaluwarsa = ! empty($status['tokenExpired']);
    [$judul, $isi] = match (true) {
        $kedaluwarsa => ['Tautan sudah kedaluwarsa', 'Tautan ini sudah kedaluwarsa; cek email Anda untuk tautan paket.'],
```

(`$s` bernilai null untuk kasus ini, jadi `$menunggu` false dan halaman tidak memuat ulang sendiri; `$paket` null, jadi ringkasan tidak dirender.)

- [ ] **Step 6: Jalankan tes, pastikan lulus**

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3
docker run --rm -v "$PWD/..":/pf -v "$PWD/../main/vendor":/pf/paket-sesi-fase-3/vendor \
  -w /pf/paket-sesi-fase-3 php:8.4-cli php vendor/bin/phpunit --no-coverage --filter 'PaketKembaliTest|PaketBookingTest'
```

Expected: PASS semua (termasuk tes lama kedua berkas).

- [ ] **Step 7: Commit**

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3
git add app/Services/PaketApi.php app/Http/Controllers/PaketBookingController.php resources/views/paket-kembali.blade.php tests/Feature/PaketKembaliTest.php tests/Feature/PaketBookingTest.php
git commit -m "feat(paket): token pembayaran kedaluwarsa — halaman kembali dan tombol Bayar menyuruh cek email

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Nomor register untuk sesi paket di tiga jalur (spec §5b)

**Files:**
- Create: `app/Services/RegisterSesi.php`
- Modify: `app/Http/Controllers/ManualAppointmentController.php` (`terbitkanRegister`, ±baris 687), `app/Http/Controllers/PaketBookingController.php` (`beli`), `app/Http/Controllers/PaketTautanController.php` (`jadwalkan`), `app/Http/Controllers/PaketKlienController.php` (`sesi`)
- Test: `tests/Feature/RegisterSesiPaketTest.php`

**Interfaces:**
- Consumes (backend, rencana BE 68ffdd1 "Kontrak API staf" dan "Perubahan pada rute yang sudah ada"):
  - checkout `POST /api/v1/public/package-purchases` → `data.sessions[i].appointmentToken` (di samping `appointmentId`, `serviceName`, `date`, `startTime`); `data.clinicId`;
  - tautan `POST …/by-token/{token}/sessions` (201) → `data = PurchaseView & { appointmentId, appointmentToken }`;
  - staf `POST /api/v1/package-purchases/{id}/sessions` (201, replay 200) → `{ data: { appointmentId, appointmentToken, purchase: StaffPurchaseDetail } }` (`purchase.buyer.{name,email}`, `purchase.professional.id`, `purchase.clinic.id`, `purchase.items[].serviceName`).
  - **Field BE yang belum ada di kontrak** (lihat Keputusan terbuka): `professionalId: number` di `PurchaseView` (checkout dan tautan), dan `client: { name: string; email: string }` di respons 201 tautan. Kode di bawah sudah membacanya; selama belum ada, checkout menulis register tanpa `professional_id`, dan tautan tidak menulis register (email klien tidak diketahui), keduanya dengan baris log.
- Produces:
  - `App\Services\RegisterSesi::terbitkan(?string $token, array $isi, string $asal): ?string` dengan `$isi = ['email', 'name', 'professionalId', 'clinicId', 'serviceName', 'date', 'startTime', 'tenantSlug'?]` → nomor register atau null. Tanpa token atau tanpa email → null tanpa menulis. Token yang sudah punya register → nomor yang sama (replay). Harga selalu null. Galat apa pun → `logger()->error("[{$asal}] nomor register gagal dibuat: …")` dan null.
  - Respons ketiga jalur tidak berubah bentuk; nomor register tidak dikirim ke layar paket. Respons tautan FE tidak lagi meneruskan `appointmentToken` dan `client` ke peramban.

`BookingController::issueRegister` sengaja **tidak** dipindah ke helper: ia menulis harga 0 untuk layanan gratis, membaca konteks tenant dari sesi, tidak memakai ulang register lama, dan nomornya ditampilkan ke pasien. `ManualAppointmentController::terbitkanRegister` sama persis dengan pola helper, jadi ia memakai helper (satu implementasi untuk empat pemanggil).

- [ ] **Step 1: Tulis tes yang gagal**

`tests/Feature/RegisterSesiPaketTest.php`:

```php
<?php
// tests/Feature/RegisterSesiPaketTest.php

namespace Tests\Feature;

use App\Http\Controllers\AuthController;
use App\Models\PatientRegister;
use App\Services\PraktiquApi;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Tests\TestCase;

// Nomor register untuk sesi paket (spec BE 2026-12-18 fase 3 §5b): checkout, tautan, dan
// Janji Manual dari kuota menerbitkan satu register per token janji temu, supaya psikolog
// bisa mengunggah hasil dan klien melihat sesinya di portal PIN. Replay memakai register yang
// sama, gagal menulis register tidak menggagalkan jawabannya, dan nomornya tidak ditampilkan.
class RegisterSesiPaketTest extends TestCase
{
    use RefreshDatabase;

    private const PEMBELIAN = 'clpembelian000000000000001';

    private const PEMBELIAN_STAF = 'clpembelian000000000000002';

    private const ITEM = 'clpitem0000000000000000001';

    private const TAUTAN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE';

    private function sesiCheckout(): array
    {
        return [
            ['appointmentId' => 950, 'purchaseItemId' => self::ITEM, 'serviceName' => 'Konseling Individu', 'date' => '2026-12-22',
                'startTime' => '10:00', 'status' => 'scheduled', 'appointmentToken' => 'tok-janji-950'],
            ['appointmentId' => 951, 'purchaseItemId' => self::ITEM, 'serviceName' => 'Konseling Individu', 'date' => '2026-12-29',
                'startTime' => '13:00', 'status' => 'scheduled', 'appointmentToken' => 'tok-janji-951'],
        ];
    }

    private function fakeCheckout(): void
    {
        Http::fake(['*/api/v1/public/package-purchases' => Http::response(['data' => [
            'id' => self::PEMBELIAN, 'status' => 'pending_payment', 'packageName' => 'Paket Terapi 4 Sesi', 'professionalName' => 'Dianda Azani',
            'professionalId' => 34, 'clinicId' => 4, 'items' => [], 'sessions' => $this->sesiCheckout(),
            'paymentToken' => 'tok-bayar', 'paymentMethods' => ['xendit'], 'usd' => null,
        ]], 201)]);
    }

    private function beli(): array
    {
        return [
            'packageId' => 'clpaket0000000000000000001', 'clinicId' => '4',
            'clientName' => 'Ada Lovelace', 'clientEmail' => 'Ada@Contoh.test', 'clientMobile' => '+6281234567',
            'sessions' => [
                ['packageItemId' => 'clitem00000000000000000001', 'date' => '2026-12-22', 'startTime' => '10:00'],
                ['packageItemId' => 'clitem00000000000000000001', 'date' => '2026-12-29', 'startTime' => '13:00'],
            ],
            'percobaan' => 'nonce-percobaan-0001',
        ];
    }

    private function tautanTerjadwal(array $over = []): array
    {
        return array_merge([
            'id' => self::PEMBELIAN, 'status' => 'active', 'packageName' => 'Paket Terapi 4 Sesi', 'professionalName' => 'Dianda Azani',
            'professionalId' => 34, 'clinicId' => 4, 'items' => [],
            'sessions' => [['appointmentId' => 952, 'purchaseItemId' => self::ITEM, 'serviceName' => 'Konseling Individu',
                'date' => '2027-01-05', 'startTime' => '10:00', 'status' => 'scheduled']],
            'appointmentId' => 952, 'appointmentToken' => 'tok-janji-952',
            'client' => ['name' => 'Ada Lovelace', 'email' => 'ada@contoh.test'],
        ], $over);
    }

    private function staf(): array
    {
        return [
            PraktiquApi::TOKEN_KEY => 'tok',
            PraktiquApi::PROFILE_KEY => ['v' => AuthController::PROFILE_VERSION, 'role' => 'admin', 'name' => 'Rina', 'userId' => 9, 'practiceId' => '4'],
        ];
    }

    private function fakeSesiStaf(): void
    {
        Http::fake(['*/api/v1/package-purchases/'.self::PEMBELIAN_STAF.'/sessions' => Http::response(['data' => [
            'appointmentId' => 9512, 'appointmentToken' => 'tok-janji-9512',
            'purchase' => [
                'id' => self::PEMBELIAN_STAF, 'status' => 'active', 'packageName' => 'Paket Tes 2 Sesi', 'currency' => 'IDR',
                'buyer' => ['patientId' => 77, 'name' => 'Ada Lovelace', 'email' => 'ada@contoh.test', 'mobile' => null],
                'professional' => ['id' => 34, 'name' => 'Dianda Azani'], 'clinic' => ['id' => 4, 'name' => 'Klinik Sehat'],
                'items' => [['id' => self::ITEM, 'serviceName' => 'Tes Psikologi', 'durationMinutes' => 60, 'quantity' => 2, 'used' => 1, 'remaining' => 1, 'available' => true]],
                'sessions' => [], 'refund' => ['status' => 'NONE'],
            ],
        ]], 201)]);
    }

    private function jadwalStaf(): array
    {
        return ['purchaseItemId' => self::ITEM, 'date' => '2026-12-22', 'startTime' => '10:00', 'percobaan' => 'nonce-percobaan-0001'];
    }

    public function test_checkout_menerbitkan_register_per_sesi_awal(): void
    {
        $this->fakeCheckout();

        $this->postJson('/booking/paket/beli', $this->beli())
            ->assertOk()
            ->assertJsonPath('purchaseId', self::PEMBELIAN)
            ->assertJsonMissingPath('register');

        $this->assertSame(2, PatientRegister::count());
        $reg = PatientRegister::forToken('tok-janji-951');
        $this->assertNotNull($reg);
        $this->assertSame(PatientRegister::hashEmail('ada@contoh.test'), $reg->email_hash);
        $this->assertSame('Ada Lovelace', $reg->name);
        $this->assertSame('34', $reg->professional_id);
        $this->assertSame('4', $reg->clinic_id);
        $this->assertSame('Konseling Individu', $reg->service_name);
        $this->assertSame('2026-12-29', $reg->appointment_date->format('Y-m-d'));
        $this->assertSame('13:00', $reg->start_time);
        $this->assertNull($reg->price);
    }

    public function test_replay_checkout_memakai_register_yang_sama(): void
    {
        $this->fakeCheckout();

        $this->postJson('/booking/paket/beli', $this->beli())->assertOk();
        $nomor = PatientRegister::forToken('tok-janji-950')->number;
        $this->postJson('/booking/paket/beli', $this->beli())->assertOk();

        $this->assertSame(2, PatientRegister::count());
        $this->assertSame($nomor, PatientRegister::forToken('tok-janji-950')->number);
    }

    public function test_checkout_tanpa_professional_id_tetap_menulis_register(): void
    {
        Http::fake(['*/api/v1/public/package-purchases' => Http::response(['data' => [
            'id' => self::PEMBELIAN, 'clinicId' => 4, 'sessions' => [$this->sesiCheckout()[0]], 'paymentToken' => 'tok-bayar',
        ]], 201)]);

        $this->postJson('/booking/paket/beli', $this->beli())->assertOk();

        $this->assertNull(PatientRegister::sole()->professional_id);
    }

    public function test_gagal_menulis_register_tidak_menggagalkan_checkout(): void
    {
        $this->fakeCheckout();
        Log::spy();
        PatientRegister::creating(function () {
            throw new \RuntimeException('db mati');
        });

        $this->postJson('/booking/paket/beli', $this->beli())
            ->assertOk()
            ->assertJsonPath('paymentToken', 'tok-bayar');

        $this->assertSame(0, PatientRegister::count());
        Log::shouldHaveReceived('error')->withArgs(fn (string $pesan) => str_contains($pesan, '[paket] nomor register gagal dibuat: db mati'));
    }

    public function test_tautan_menerbitkan_register_dan_tidak_meneruskan_token_ke_peramban(): void
    {
        Http::fake(['*/by-token/'.self::TAUTAN.'/sessions' => Http::response(['data' => $this->tautanTerjadwal()], 201)]);

        $this->postJson('/paket/'.self::TAUTAN.'/jadwal', ['purchaseItemId' => self::ITEM, 'date' => '2027-01-05', 'startTime' => '10:00'])
            ->assertOk()
            ->assertJsonPath('paket.id', self::PEMBELIAN)
            ->assertJsonMissingPath('paket.appointmentToken')
            ->assertJsonMissingPath('paket.client')
            ->assertJsonMissingPath('register');

        $reg = PatientRegister::sole();
        $this->assertSame($reg->id, PatientRegister::forToken('tok-janji-952')->id);
        $this->assertSame(PatientRegister::hashEmail('ada@contoh.test'), $reg->email_hash);
        $this->assertSame('34', $reg->professional_id);
        $this->assertSame('Konseling Individu', $reg->service_name);
        $this->assertSame('10:00', $reg->start_time);
    }

    public function test_tautan_tanpa_email_klien_tidak_menulis_register_tapi_tetap_terjadwal(): void
    {
        $tanpa = $this->tautanTerjadwal();
        unset($tanpa['client']);
        Http::fake(['*/by-token/'.self::TAUTAN.'/sessions' => Http::response(['data' => $tanpa], 201)]);

        $this->postJson('/paket/'.self::TAUTAN.'/jadwal', ['purchaseItemId' => self::ITEM, 'date' => '2027-01-05', 'startTime' => '10:00'])
            ->assertOk()
            ->assertJsonPath('message', 'Sesi dijadwalkan. Konfirmasinya kami kirim ke email Anda.');

        $this->assertSame(0, PatientRegister::count());
    }

    public function test_janji_manual_kuota_menerbitkan_register_dari_pembeli(): void
    {
        $this->fakeSesiStaf();

        $this->withSession($this->staf())->postJson('/dashboard/paket-klien/'.self::PEMBELIAN_STAF.'/sesi', $this->jadwalStaf())
            ->assertCreated()
            ->assertJsonMissingPath('register');

        $reg = PatientRegister::sole();
        $this->assertSame($reg->id, PatientRegister::forToken('tok-janji-9512')->id);
        $this->assertSame(PatientRegister::hashEmail('ada@contoh.test'), $reg->email_hash);
        $this->assertSame('34', $reg->professional_id);
        $this->assertSame('4', $reg->clinic_id);
        $this->assertSame('Tes Psikologi', $reg->service_name);
        $this->assertNull($reg->price);
    }

    public function test_replay_janji_manual_kuota_tidak_menggandakan_register(): void
    {
        $this->fakeSesiStaf();

        $this->withSession($this->staf())->postJson('/dashboard/paket-klien/'.self::PEMBELIAN_STAF.'/sesi', $this->jadwalStaf())->assertCreated();
        $this->withSession($this->staf())->postJson('/dashboard/paket-klien/'.self::PEMBELIAN_STAF.'/sesi', $this->jadwalStaf())->assertCreated();

        $this->assertSame(1, PatientRegister::count());
    }

    public function test_gagal_menulis_register_tidak_menggagalkan_janji_manual_kuota(): void
    {
        $this->fakeSesiStaf();
        PatientRegister::creating(function () {
            throw new \RuntimeException('db mati');
        });

        $this->withSession($this->staf())->postJson('/dashboard/paket-klien/'.self::PEMBELIAN_STAF.'/sesi', $this->jadwalStaf())
            ->assertCreated()
            ->assertJsonPath('appointmentId', 9512);

        $this->assertSame(0, PatientRegister::count());
    }
}
```

- [ ] **Step 2: Jalankan tes, pastikan gagal**

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3
docker run --rm -v "$PWD/..":/pf -v "$PWD/../main/vendor":/pf/paket-sesi-fase-3/vendor \
  -w /pf/paket-sesi-fase-3 php:8.4-cli php vendor/bin/phpunit --no-coverage --filter RegisterSesiPaketTest
```

Expected: FAIL — `Failed asserting that 0 is identical to 2` (checkout), `No query results` dari `PatientRegister::sole()` (tautan, kuota), dan `paket.appointmentToken` masih ada di respons tautan. `test_tautan_tanpa_email_klien_…` dan `test_gagal_menulis_register_tidak_menggagalkan_janji_manual_kuota` sudah lulus (belum ada yang menulis register); `test_gagal_menulis_register_tidak_menggagalkan_checkout` gagal karena belum ada baris log `[paket] nomor register gagal dibuat`.

- [ ] **Step 3: Tulis `app/Services/RegisterSesi.php`**

```php
<?php

namespace App\Services;

use App\Models\PatientRegister;

// Nomor register (patient_registers) untuk janji temu yang dibuat di luar langkah booking
// biasa: Janji Manual (biasa dan dari kuota paket), checkout paket, dan tautan paket (spec
// backend 2026-12-18 fase 3 §5b). Pola yang sama dengan ManualAppointmentController dulu:
// satu baris per token janji temu, kiriman ulang memakai baris yang sama, harga tidak
// diketahui (null), dan kegagalan hanya dicatat — tidak pernah menggagalkan jawabannya.
//
// BookingController::issueRegister sengaja tidak memakai kelas ini: ia menulis harga 0 untuk
// layanan gratis, membaca konteks tenant dari sesi, dan nomornya ditampilkan ke pasien.
final class RegisterSesi
{
    /**
     * @param  array{email?: ?string, name?: ?string, professionalId?: int|string|null, clinicId?: int|string|null,
     *               serviceName?: ?string, date?: ?string, startTime?: ?string, tenantSlug?: ?string}  $isi
     * @param  string  $asal  awalan log, mis. "paket", "paket-tautan", "paket-klien", "manual"
     * @return string|null nomor register, atau null bila tidak dibuat
     */
    public static function terbitkan(?string $token, array $isi, string $asal): ?string
    {
        // Tanpa token tidak ada yang bisa ditanyakan ke backend belakangan.
        if (! is_string($token) || $token === '') {
            return null;
        }
        $email = trim((string) ($isi['email'] ?? ''));
        if ($email === '') {
            // Register tanpa email tidak pernah ditemukan portal PIN klien.
            logger()->warning("[{$asal}] nomor register tidak dibuat: email klien tidak diketahui");

            return null;
        }

        try {
            // Kiriman berkunci yang di-replay backend membawa token yang sama: pakai
            // register yang sudah ada, jangan terbitkan nomor kedua.
            if ($ada = PatientRegister::forToken($token)) {
                return $ada->number;
            }
            $pro = $isi['professionalId'] ?? null;
            $klinik = $isi['clinicId'] ?? null;
            if ($pro === null || $pro === '') {
                // Tanpa psikolog, register tidak muncul di daftar unggah hasil psikolog.
                logger()->warning("[{$asal}] nomor register tanpa psikolog: backend tidak mengirim professionalId");
            }

            return PatientRegister::create([
                'number' => PatientRegister::generateNumber(),
                'email_hash' => PatientRegister::hashEmail($email),
                'email' => $email,
                'name' => (string) ($isi['name'] ?? ''),
                'token' => $token,
                'tenant_slug' => $isi['tenantSlug'] ?? null,
                'professional_id' => $pro !== null && $pro !== '' ? (string) $pro : null,
                'clinic_id' => $klinik !== null && $klinik !== '' ? (string) $klinik : null,
                'service_name' => $isi['serviceName'] ?? null,
                // null = harga tidak diketahui (lihat migrasi add_price): jalur ini tidak
                // memverifikasi harga per sesi, jadi tidak boleh mengaku gratis.
                'price' => null,
                'appointment_date' => $isi['date'] ?? null,
                'start_time' => isset($isi['startTime']) ? substr((string) $isi['startTime'], 0, 5) : null,
            ])->number;
        } catch (\Throwable $e) {
            logger()->error("[{$asal}] nomor register gagal dibuat: ".$e->getMessage());

            return null;
        }
    }
}
```

- [ ] **Step 4: Janji Manual biasa memakai helper**

Di `app/Http/Controllers/ManualAppointmentController.php`, ganti seluruh isi method `terbitkanRegister` (docblock di atasnya tetap) dengan:

```php
    private function terbitkanRegister(array $res, array $client, array $data, array $profile): ?string
    {
        return \App\Services\RegisterSesi::terbitkan($res['token'] ?? null, [
            'email' => $client['clientEmail'] ?? null,
            'name' => $client['clientName'] ?? null,
            'professionalId' => $data['professionalId'],
            'clinicId' => ($data['clinicId'] ?? null) ?: ($profile['practiceId'] ?? null),
            'serviceName' => $data['serviceName'] ?? null,
            'date' => $data['date'],
            'startTime' => $data['startTime'],
        ], 'manual');
    }
```

Pesan log galatnya tetap `[manual] nomor register gagal dibuat: …`, dan perilakunya sama (pakai ulang lewat `forToken`, harga null). Satu-satunya beda: klien tanpa email tidak lagi mendapat register berhash email kosong. Jalankan `/bin/grep -n "PatientRegister" app/Http/Controllers/ManualAppointmentController.php`; kalau `use App\Models\PatientRegister;` tidak dipakai lagi, hapus impornya.

- [ ] **Step 5: Checkout paket**

Di `app/Http/Controllers/PaketBookingController.php`, tambahkan impor:

```php
use App\Services\RegisterSesi;
```

Di method `beli`, tepat sesudah blok `try { $res = $this->paket->beli(…); } catch (ApiException $e) { return $this->gagalBeli($e); }` dan sebelum `if (empty($res['id']) || empty($res['paymentToken'])) {`:

```php
        // Nomor register per sesi awal (spec backend fase 3 §5b), supaya psikolog bisa mengunggah
        // hasilnya dan klien melihat sesinya di portal PIN. Tidak ditampilkan di layar paket.
        // Sesi "atur nanti" tidak ada di sini; mereka mendapat register saat dijadwalkan lewat tautan.
        foreach ((array) ($res['sessions'] ?? []) as $s) {
            if (! is_array($s)) {
                continue;
            }
            RegisterSesi::terbitkan(is_string($s['appointmentToken'] ?? null) ? $s['appointmentToken'] : null, [
                'email' => $body['clientEmail'],
                'name' => $body['clientName'],
                'professionalId' => $res['professionalId'] ?? null,
                'clinicId' => $res['clinicId'] ?? $body['clinicId'],
                'serviceName' => $s['serviceName'] ?? null,
                'date' => $s['date'] ?? null,
                'startTime' => $s['startTime'] ?? null,
                'tenantSlug' => session('pq_last_tenant'),
            ], 'paket');
        }
```

- [ ] **Step 6: Tautan paket**

Di `app/Http/Controllers/PaketTautanController.php`, tambahkan impor:

```php
use App\Services\RegisterSesi;
```

Di method `jadwalkan`, ganti:

```php
        return response()->json(['paket' => $paket, 'message' => 'Sesi dijadwalkan. Konfirmasinya kami kirim ke email Anda.']);
```

dengan:

```php
        // Nomor register untuk sesi yang baru dijadwalkan (spec backend fase 3 §5b). Email dan
        // nama klien datang dari backend (`client`), karena halaman tautan tidak memintanya.
        $klien = is_array($paket['client'] ?? null) ? $paket['client'] : [];
        $sesi = collect($paket['sessions'] ?? [])
            ->first(fn ($s) => is_array($s) && isset($paket['appointmentId']) && ($s['appointmentId'] ?? null) === $paket['appointmentId']);
        RegisterSesi::terbitkan(is_string($paket['appointmentToken'] ?? null) ? $paket['appointmentToken'] : null, [
            'email' => $klien['email'] ?? null,
            'name' => $klien['name'] ?? null,
            'professionalId' => $paket['professionalId'] ?? null,
            'clinicId' => $paket['clinicId'] ?? null,
            'serviceName' => is_array($sesi) ? ($sesi['serviceName'] ?? null) : null,
            'date' => $data['date'],
            'startTime' => $data['startTime'],
        ], 'paket-tautan');
        // Token janji temu dan data klien hanya untuk register; layar tautan tidak memakainya.
        unset($paket['appointmentToken'], $paket['client']);

        return response()->json(['paket' => $paket, 'message' => 'Sesi dijadwalkan. Konfirmasinya kami kirim ke email Anda.']);
```

- [ ] **Step 7: Janji Manual dari kuota**

Di `app/Http/Controllers/PaketKlienController.php`, tambahkan impor:

```php
use App\Services\RegisterSesi;
```

Di method `sesi`, tepat sebelum `return response()->json([` yang terakhir (sesudah `$pesan` dirakit):

```php
        // Nomor register (spec backend fase 3 §5b): sama dengan Janji Manual biasa, tapi klien,
        // psikolog, dan klinik dibaca dari pembelian yang dijawab backend, bukan dari peramban.
        $buyer = is_array($paket['buyer'] ?? null) ? $paket['buyer'] : [];
        RegisterSesi::terbitkan(is_string($res['appointmentToken'] ?? null) ? $res['appointmentToken'] : null, [
            'email' => $buyer['email'] ?? null,
            'name' => $buyer['name'] ?? null,
            'professionalId' => $paket['professional']['id'] ?? null,
            'clinicId' => $paket['clinic']['id'] ?? null,
            'serviceName' => is_array($item) ? ($item['serviceName'] ?? null) : null,
            'date' => $data['date'],
            'startTime' => $data['startTime'],
        ], 'paket-klien');
```

- [ ] **Step 8: Jalankan tes, pastikan lulus**

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3
docker run --rm -v "$PWD/..":/pf -v "$PWD/../main/vendor":/pf/paket-sesi-fase-3/vendor \
  -w /pf/paket-sesi-fase-3 php:8.4-cli php vendor/bin/phpunit --no-coverage \
  --filter 'RegisterSesiPaketTest|ManualAppointmentTest|PatientRegisterFlowTest|PaketBookingTest|PaketTautanTest|PaketTautanKeamananTest|JanjiManualKuotaTest'
```

Expected: PASS semua. `ManualAppointmentTest` (`test_janji_manual_menerbitkan_register_…`, `test_replay_tidak_menggandakan_nomor_register`) membuktikan refaktor Janji Manual biasa tidak mengubah perilaku. Tes lama `PaketBookingTest`, `PaketTautanTest`, dan `JanjiManualKuotaTest` memakai respons tanpa `appointmentToken`, jadi helper berhenti sebelum menyentuh DB.

- [ ] **Step 9: Commit**

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3
git add app/Services/RegisterSesi.php app/Http/Controllers/ManualAppointmentController.php app/Http/Controllers/PaketBookingController.php app/Http/Controllers/PaketTautanController.php app/Http/Controllers/PaketKlienController.php tests/Feature/RegisterSesiPaketTest.php
git commit -m "feat(paket): nomor register untuk sesi paket dari checkout, tautan, dan Janji Manual kuota

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Gerbang FE dan smoke test di browser

**Files:** tidak ada berkas repo baru. Skrip smoke ditulis ke `$SP` dan tidak di-commit.

**Interfaces:**
- Consumes: semua rute dan layar Task 1–7.
- Produces: tangkapan layar alur Paket Klien (daftar → rincian → kirim ulang → batal → refund selesai) dan Janji Manual dari kuota, di `$SP/out/`.

- [ ] **Step 1: Gerbang otomatis**

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3
docker run --rm -v "$PWD/..":/pf -v "$PWD/../main/vendor":/pf/paket-sesi-fase-3/vendor \
  -w /pf/paket-sesi-fase-3 php:8.4-cli php vendor/bin/phpunit --no-coverage 2>&1 | tail -15
for f in tests/js/*.test.mjs; do node "$f" >/dev/null || echo "GAGAL $f"; done
/bin/grep -rn "x-html\|{!!" resources/views/dashboard/partials/paket-klien.blade.php || echo "bersih"
/bin/grep -inE '>[^<]*doctor|(placeholder|aria-label|title)="[^"]*doctor' resources/views/dashboard/partials/paket-klien.blade.php || echo "tanpa doctor"
/bin/grep -n "paket-klien" routes/web.php | /bin/grep -i doctor || echo "rute tanpa doctor"
```

Expected:
- PHPUnit: hanya kegagalan baseline Task 1 Step 1 (11 geo `.mmdb`);
- tes JS: tidak ada `GAGAL`;
- `bersih`, `tanpa doctor`, dan `rute tanpa doctor` tercetak.

(`doctorId` dan `doctors` boleh muncul di kode sebagai nama parameter kontrak backend dan state dashApp; yang dilarang adalah kata itu di label, teks, atau URL FE.)

- [ ] **Step 2: Siapkan salinan aplikasi dan backend tiruan**

Ikuti memori `fe-local-browser-smoke-test`: salinan aplikasi, `docker create` + `docker cp`, jaringan Docker sendiri, `SESSION_SECURE_COOKIE=false`, dan jangan `--network host`.

```bash
SP=/tmp/claude-1000/paket-klien-smoke && mkdir -p "$SP/out"
rsync -a --exclude .git --exclude .superpowers --exclude storage/framework/testing /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-3/ "$SP/app/"
rm -rf "$SP/app/vendor" && cp -a /home/ahmad/projects/praktiqu-fe/main/vendor "$SP/app/vendor"
cat >> "$SP/app/.env" <<'ENV'
DB_CONNECTION=sqlite
SESSION_DRIVER=file
CACHE_STORE=file
SESSION_SECURE_COOKIE=false
PRAKTIQU_API_BASE=http://pq-stub:8766
ENV
touch "$SP/app/database/database.sqlite"
```

Tulis `$SP/stub.py`:

```python
# Backend tiruan untuk smoke test Paket Klien + Janji Manual dari kuota. Berstatus:
# batal dan refund-selesai mengubah rincian pembelian PUR.
import json
from datetime import date, timedelta
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

PUR = 'clpembelian000000000000001'
PUR_LAMA = 'clpembelian000000000000009'
PUR2 = 'clpembelian000000000000002'
ITEM = 'clpitem0000000000000000001'
ITEM2 = 'clpitem0000000000000000002'


def hari(n):
    return (date.today() + timedelta(days=n)).isoformat()


state = {'status': 'active', 'refund': {'status': 'NONE', 'amount': None, 'note': None, 'refundedAt': None, 'closedBy': None}}


def baris(pid, status, refund_status, refund_amount, nama, email):
    return {'id': pid, 'buyer': {'patientId': 77, 'name': nama, 'email': email, 'mobile': '+62812'},
            'packageId': 'clpaket0000000000000000001', 'packageName': 'Paket Terapi 4 Sesi',
            'professional': {'id': 34, 'name': 'Dianda Azani'}, 'clinic': {'id': 4, 'name': 'Klinik Sehat'},
            'status': status, 'createdAt': '2026-12-10T03:00:00.000Z', 'purchasedAt': '2026-12-10T03:05:00.000Z',
            'expiresAt': hari(60) + 'T16:59:59.999Z', 'cancelledAt': None,
            'cancelReason': 'staff' if status == 'cancelled' else None, 'currency': 'IDR', 'price': 1500000, 'priceUsd': None,
            'items': [{'id': ITEM, 'serviceName': 'Konseling Individu', 'durationMinutes': 60, 'quantity': 4, 'used': 1, 'remaining': 3, 'available': True}],
            'totalSessions': 4, 'remainingSessions': 3, 'refundStatus': refund_status, 'refundAmount': refund_amount}


def rincian():
    r = baris(PUR, state['status'], state['refund']['status'], state['refund']['amount'], 'Ada Lovelace', 'ada@contoh.test')
    aktif = state['status'] == 'active'
    r.update({'sessions': [{'appointmentId': 950, 'purchaseItemId': ITEM, 'serviceName': 'Konseling Individu', 'date': hari(-3),
                            'startTime': '10:00', 'appointmentStatus': 'CHECK_OUT', 'quotaStatus': 'consumed', 'origin': 'link',
                            'amount': '375000', 'createdAt': '2026-12-10T03:10:00.000Z', 'resolvedAt': '2026-12-15T04:00:00.000Z'}],
              'refund': state['refund'], 'refundPreview': '1125000' if aktif else None, 'lastDate': hari(60) if aktif else None})
    return r


def rincian2():
    return {'id': PUR2, 'status': 'active', 'packageName': 'Paket Tes 2 Sesi', 'currency': 'IDR',
            'buyer': {'patientId': 77, 'name': 'Ada Lovelace', 'email': 'ada@contoh.test', 'mobile': '+62812'},
            'professional': {'id': 34, 'name': 'Dianda Azani'}, 'clinic': {'id': 4, 'name': 'Klinik Sehat'},
            'items': [{'id': ITEM2, 'serviceName': 'Tes Psikologi', 'durationMinutes': 60, 'quantity': 2, 'used': 1, 'remaining': 1, 'available': True}],
            'sessions': [], 'refund': {'status': 'NONE'}}


KUOTA = [{'purchaseId': PUR2, 'packageName': 'Paket Tes 2 Sesi', 'professional': {'id': 34, 'name': 'Dianda Azani'}, 'clinicId': 4,
          'expiresAt': hari(60) + 'T16:59:59.999Z', 'lastDate': hari(60),
          'items': [{'purchaseItemId': ITEM2, 'mappingId': 501, 'serviceId': 3001, 'serviceName': 'Tes Psikologi',
                     'durationMinutes': 60, 'quantity': 2, 'remaining': 2}]}]


class H(BaseHTTPRequestHandler):
    def send(self, code, body):
        raw = json.dumps(body).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        u = urlparse(self.path)
        p, q = u.path, parse_qs(u.query)
        if p == '/api/v1/package-purchases':
            rows = [baris(PUR, state['status'], state['refund']['status'], state['refund']['amount'], 'Ada Lovelace', 'ada@contoh.test'),
                    baris(PUR_LAMA, 'cancelled', 'NEEDED', '750000', 'Grace Hopper', 'grace@contoh.test')]
            if q.get('status'):
                rows = [r for r in rows if r['status'] == q['status'][0]]
            return self.send(200, {'data': rows, 'pagination': {'currentPage': 1, 'totalPages': 1, 'totalItems': len(rows), 'itemsPerPage': 50}})
        if p == f'/api/v1/package-purchases/{PUR}':
            return self.send(200, {'data': rincian()})
        if p == '/api/v1/clients/77/package-quota':
            return self.send(200, {'data': KUOTA})
        if p == f'/api/v1/package-purchases/{PUR2}/slots':
            d = q.get('from', [hari(0)])[0]
            return self.send(200, {'data': {'purchaseItemId': ITEM2, 'lastDate': hari(60), 'days': [{'date': d, 'slots': [
                {'date': d, 'startTime': '10:00:00', 'endTime': '11:00:00'}, {'date': d, 'startTime': '13:00:00', 'endTime': '14:00:00'}]}]}})
        if p == '/api/v1/clients':
            return self.send(200, {'data': [{'id': 77, 'fullName': 'Ada Lovelace', 'email': 'ada@contoh.test', 'mobileNumber': '+62812'}],
                                   'pagination': {'currentPage': 1, 'totalItems': 1}})
        if p == '/api/v1/public/professionals':
            return self.send(200, {'items': [{'id': 34, 'fullName': 'Dianda Azani'}]})
        return self.send(200, {'data': [], 'items': [], 'total': 0})

    def do_POST(self):
        p = urlparse(self.path).path
        length = int(self.headers.get('Content-Length') or 0)
        body = json.loads(self.rfile.read(length) or b'{}')
        if p == f'/api/v1/package-purchases/{PUR}/resend-link':
            return self.send(200, {'data': {'sentTo': 'ada@contoh.test'}})
        if p == f'/api/v1/package-purchases/{PUR}/cancel':
            state['status'] = 'cancelled'
            state['refund'] = {'status': 'NEEDED', 'amount': '1125000', 'note': None, 'refundedAt': None, 'closedBy': None}
            return self.send(200, {'data': rincian(), 'meta': {'failedAppointmentIds': []}})
        if p == f'/api/v1/package-purchases/{PUR}/refund-done':
            state['refund'] = {'status': 'DONE', 'amount': '1125000', 'note': body.get('note'),
                               'refundedAt': '2026-12-18T03:00:00.000Z', 'closedBy': {'id': 1, 'name': 'Super Smoke'}}
            return self.send(200, {'data': rincian()})
        if p == f'/api/v1/package-purchases/{PUR2}/sessions':
            return self.send(201, {'data': {'appointmentId': 9512, 'appointmentToken': 'tok-smoke-9512', 'purchase': rincian2()}})
        return self.send(404, {'status': 404, 'code': 'not_found'})


ThreadingHTTPServer(('0.0.0.0', 8766), H).serve_forever()
```

Tulis `$SP/sesi.php` (sesi super admin palsu; dicetak sebagai `nama=nilai` cookie):

```php
<?php
$s = app('session')->driver();
$s->start();
$s->put(App\Services\PraktiquApi::TOKEN_KEY, 'tok-smoke');
$s->put(App\Services\PraktiquApi::PROFILE_KEY, [
    'v' => App\Http\Controllers\AuthController::PROFILE_VERSION,
    'role' => 'super', 'name' => 'Super Smoke', 'userId' => 1,
]);
$s->save();
$nama = config('session.cookie');
echo $nama.'='.urlencode(encrypt(Illuminate\Cookie\CookieValuePrefix::create($nama, app('encrypter')->getKey()).$s->getId(), false));
```

- [ ] **Step 3: Jalankan stub dan FE di satu jaringan, lalu palsukan sesi**

```bash
SP=/tmp/claude-1000/paket-klien-smoke
docker network create pq-smoke 2>/dev/null || true
docker create --name pq-stub --network pq-smoke python:3.12-alpine python /stub.py
docker cp "$SP/stub.py" pq-stub:/stub.py
docker start pq-stub
docker create --name pq-fe --network pq-smoke -p 8765:8765 -w /app php:8.4-cli sh -c 'php artisan migrate --force && php artisan serve --host=0.0.0.0 --port=8765'
docker cp "$SP/app/." pq-fe:/app
docker cp "$SP/sesi.php" pq-fe:/app/sesi.php
docker start pq-fe && sleep 5
docker exec pq-fe php artisan tinker --execute "require '/app/sesi.php';" | tail -1 > "$SP/cookie.txt"
cat "$SP/cookie.txt" | cut -c1-40
curl -s -o /dev/null -w '%{http_code}\n' -b "$(cat "$SP/cookie.txt")" http://localhost:8765/admin
```

Expected: `cookie.txt` diawali nama cookie sesi (mis. `praktiqu_session=`), dan curl mencetak `200`. Kalau `302` ke login, ulangi langkah tinker (sesi tidak tersimpan) sebelum lanjut.

- [ ] **Step 4: Jalankan skrip Playwright**

Tulis `$SP/smoke.cjs`:

```js
// Paket Klien di browser sungguhan: daftar → rincian → kirim ulang → batal → refund selesai,
// lalu Janji Manual dari kuota paket. Sesi super admin palsu dari sesi.php.
const { chromium } = require('/be/node_modules/playwright-core');
const fs = require('fs');

(async () => {
  const baris = fs.readFileSync('/work/cookie.txt', 'utf8').trim();
  const i = baris.indexOf('=');
  const browser = await chromium.launch();
  const ctx = await browser.newContext();
  await ctx.addCookies([{ name: baris.slice(0, i), value: baris.slice(i + 1), domain: 'pq-fe', path: '/' }]);
  const page = await ctx.newPage();
  const tombol = (nama) => page.getByRole('button', { name: nama, exact: true });
  const jepret = async (nama) => { await page.waitForTimeout(400); await page.screenshot({ path: `/out/${nama}.png`, fullPage: true }); };

  await page.goto('http://pq-fe:8765/admin');
  await page.click('a.nav-item[aria-label="Paket Klien"]');
  await page.waitForSelector('text=Grace Hopper');
  await jepret('1-daftar');

  await page.selectOption('select[aria-label="Filter status"]', 'active');
  await page.waitForTimeout(600);
  await tombol('Rincian pembelian Ada Lovelace').click();
  await page.waitForSelector('text=Isi paket');
  await jepret('2-rincian');

  await tombol('Kirim ulang tautan').click();
  await tombol('Ya, kirim ulang').click();
  await page.waitForSelector('text=Tautan paket dikirim ulang ke ada@contoh.test.');

  await tombol('Batalkan pembelian').click();
  await page.waitForSelector('text=Refund yang akan ditandai: Rp1.125.000.');
  await page.fill('#pk-alasan', 'Klien pindah kota');
  await jepret('3-dialog-batal');
  await tombol('Ya, batalkan pembelian').click();
  await page.waitForSelector('text=Pembelian dibatalkan. Refund Rp1.125.000 ditandai perlu diproses.');

  await tombol('Tandai refund selesai').click();
  await page.fill('#pk-catatan', 'Transfer BCA 18 Des');
  await tombol('Tandai selesai').click();
  await page.waitForSelector('text=Refund ditandai selesai.');
  await jepret('4-refund-selesai');
  await page.click('[role="dialog"] button[aria-label="Tutup"]');

  await page.click('a.nav-item[aria-label="Appointments"]');
  await page.getByRole('button', { name: 'Add Appointment' }).click();
  await page.waitForSelector('text=Buat Janji Temu Manual');
  await page.selectOption('select[x-model="manualForm.clientId"]', '77');
  await page.waitForSelector('text=Pakai kuota paket');
  await page.check('label:has-text("Pakai kuota paket") input[type="checkbox"]');
  await page.waitForSelector('text=Psikolog dan layanan dikunci sesuai paket.');
  await tombol('10:00').click();
  await page.waitForSelector('text=Ringkasan · Lunas via paket');
  await jepret('5-janji-kuota');
  await tombol('Jadwalkan dari Paket').click();
  await page.waitForSelector('text=Sesi paket dijadwalkan');
  await jepret('6-janji-selesai');

  await browser.close();
  console.log('SMOKE OK');
})().catch((e) => { console.error(e); process.exit(1); });
```

```bash
SP=/tmp/claude-1000/paket-klien-smoke
docker run --rm --network pq-smoke \
  -v /usr/bin/node:/usr/local/bin/node:ro \
  -v /home/ahmad/projects/nextjs-appointment-praktiqu:/be:ro \
  -v "$HOME/.cache/ms-playwright":/ms-playwright:ro -e PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
  -v "$SP":/work -v "$SP/out":/out \
  mcr.microsoft.com/playwright/python:v1.48.0-jammy node /work/smoke.cjs
```

Expected:
- keluarannya `SMOKE OK`;
- enam tangkapan layar ada di `$SP/out/`.

Periksa setiap gambar:
- `1-daftar`: dua baris; "3 dari 4"; "Berlaku sampai" bertanggal; baris Grace Hopper berstatus "Dibatalkan" dengan lencana "Refund perlu diproses"; filter psikolog berisi psikolog halaman;
- `2-rincian`: isi paket "sisa 3 dari 4", tabel sesi (asal "Tautan klien", nilai Rp375.000), tiga tombol aksi (super);
- `3-dialog-batal`: kalimat refund Rp1.125.000 dan alasan terisi;
- `4-refund-selesai`: kotak hijau "Refund selesai" dengan catatan dan "oleh Super Smoke"; tombol batal/refund hilang;
- `5-janji-kuota`: pilihan "Pakai kuota paket" tercentang, layanan terkunci "Tes Psikologi · 60 menit", jam 10:00/13:00, ringkasan hijau "Lunas via paket", tombol "Jadwalkan dari Paket", isian Catatan tetap tampil;
- `6-janji-selesai`: "Sesi paket dijadwalkan: … Lunas via paket, tanpa tagihan. Sisa 1 dari 2 sesi Tes Psikologi." dan tidak ada nomor register di layar.

Pastikan register untuk sesi itu tertulis (spec §5b):

```bash
docker exec pq-fe php artisan tinker --execute "echo App\Models\PatientRegister::count().' '.App\Models\PatientRegister::first()?->professional_id;"
```

Expected: `1 34`.

Kalau sebuah langkah macet, periksa `docker logs pq-fe` dan `docker logs pq-stub` (path yang dipanggil) sebelum mengubah apa pun; ubah stub hanya bila bentuknya menyimpang dari kontrak.

- [ ] **Step 5: Bereskan**

```bash
docker stop pq-fe pq-stub && docker rm pq-fe pq-stub && docker network rm pq-smoke
```

Tidak ada yang di-commit dari task ini. Laporkan hasil smoke (lulus/gagal, beserta tangkapan layar yang janggal) di deskripsi PR FE.

---

## Rilis fase 3 FE

1. Tunggu sampai BE fase 3 live (rencana BE, bagian "Rilis fase 3"): SQL fase 3 di produksi, BE ter-merge, dan build Hostinger benar-benar jalan. FE yang mendahului BE hanya menampilkan 404 di menu Paket Klien dan "gagal" (tanpa pilihan) di Janji Manual, tapi jangan dirilis begitu.
2. Pastikan dua field BE di "Keputusan terbuka" (`PurchaseView.professionalId`, `client` di respons 201 tautan) sudah ikut BE fase 3. Kalau belum, FE tetap aman dirilis, tapi register checkout tanpa psikolog dan sesi tautan tanpa register; catat itu di PR.
3. Push cabang `feat/paket-sesi-fase-3` (perintah di Global Constraints), buka PR ke `main`. User yang me-merge.
4. Periksa di produksi (termasuk: sesi uji dari Janji Manual kuota punya nomor register di Hasil Klien psikolog, dan catatannya tampil di janji temu):
   - admin klinik: menu Paket Klien memuat; filter "Refund perlu diproses" menampilkan baris hasil backfill (pembelian `cancelled` yang dibayar terlambat di fase 2);
   - resepsionis: menu tampil, hanya tombol "Kirim ulang tautan";
   - Janji Manual untuk klien yang punya paket aktif: pilihan "Pakai kuota paket" muncul, dan satu sesi uji terjadwal BOOKED tanpa tagihan (batalkan lagi lewat daftar Appointments sesudahnya);
   - tautan bayar `pt` lama (> 7 hari): halaman kembali menampilkan "Tautan ini sudah kedaluwarsa; cek email Anda untuk tautan paket."
