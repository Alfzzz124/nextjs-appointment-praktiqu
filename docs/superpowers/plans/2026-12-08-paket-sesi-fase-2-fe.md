# Paket Sesi — Fase 2 FE (klien membeli dan menjadwalkan) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Klien melihat grup **Paket** di halaman booking dan membeli paket lewat wizard (sesi bisa diatur sekarang atau nanti). Setelah membayar, ia mendarat di halaman status paket, lalu menjadwalkan dan membatalkan sesi lewat `/paket/<token>`.

**Architecture:**
- **Penerus tipis:** `PaketApi` (klien HTTP ke API publik paket, selalu tanpa bearer) dan dua controller:
  - `PaketBookingController`: daftar, slot, beli, bayar, halaman kembali;
  - `PaketTautanController`: halaman tautan dan aksinya.
- **Logika layar:** semuanya di `public/js/paket-sesi.js`. Berkas ini dimuat apa adanya oleh tes node:
  - `PaketSesi.pasang()` menempelkan mode paket ke komponen `bookingApp()` yang sudah ada tanpa menulis ulang alurnya;
  - `paketTautanApp()` adalah komponen Alpine halaman tautan.
- **Markup wizard paket:** tiga partial Blade di `resources/views/booking/`.

**Tech Stack:** Laravel 12, Alpine 3.14.9, PHPUnit, tes node (`tests/js`). Repo FE `/home/ahmad/projects/praktiqu-fe`, worktree `/home/ahmad/projects/praktiqu-fe/paket-sesi-fase-2`, cabang `feat/paket-sesi-fase-2` dari `origin/main` (fef742e atau sesudahnya).

**Spec:** `docs/superpowers/specs/2026-12-08-paket-sesi-design.md` (repo backend):
- §3: grup Paket, wizard, ringkasan, halaman kembali;
- §4: halaman `/paket/<token>`;
- §7: Fase 2.

**Kontrak API:** bagian "Kontrak API publik" di `docs/superpowers/plans/2026-12-08-paket-sesi-fase-2-be.md`. Nama field di sana adalah kontrak.

## Penyesuaian dari spec

1. **Pemilih slot di wizard paket** memakai markup kartu tanggal/jam yang sama dengan langkah Jadwal, tapi datanya dari `/booking/paket/slot` (endpoint slot paket backend), dimuat sekali per layanan untuk horizon 14 hari. Endpoint slot layanan biasa hanya melayani layanan publik, sedangkan layanan paket boleh tidak publik.
2. **Halaman kembali dari checkout paket** adalah halaman tersendiri, `/book/paket/{success|cancel}?pt=<token>`, yang dirender server dan memuat ulang sendiri selama menunggu. Ia bukan layar sukses di halaman klinik. Layar sukses itu terikat ke token janji temu dan nomor register.
3. **Paket dimuat lewat AJAX** setelah psikolognya diketahui (`/booking/paket`), tidak lewat `BookingApi::resolveTenant`. Gagal memuat paket tidak pernah menutup halaman booking.
4. **Tanpa nomor register dan PIN untuk pembelian paket** di fase 2. Kunci klien ke paketnya adalah tautan `/paket/<token>` di email dan di halaman kembali.
5. **Batas tanggal di wizard** = 14 kartu tanggal yang sudah ada, dipotong oleh `lastDate` dari backend (60 hari atau masa berlaku, yang lebih awal).
6. **Klien HTTP paket** adalah kelas baru `App\Services\PaketApi`, bukan perluasan `BookingApi` (sudah 1.298 baris). Helper statis `BookingApi::usdOf()` dan `BookingApi::metodeBayar()` dipakai ulang.

## Keputusan terbuka

Tidak ada yang khusus FE. Tombol "Atur jadwal sesi" di halaman kembali bergantung pada Keputusan terbuka 1 rencana BE (token tautan HMAC). Kalau user memilih alternatifnya, tombol itu diganti teks "tautan sudah dikirim ke email Anda" (Task 4, view `paket-kembali`).

## Global Constraints

- **Teks** untuk pengguna dalam bahasa Indonesia, langsung di kode.
- **Semua panggilan ke API publik paket tanpa bearer:**
  - `PraktiquApi::getPublic` untuk GET tanpa header;
  - `call(…, PraktiquApi::NO_TOKEN, $headers)` untuk POST dan untuk GET yang membawa header.
  - Staf yang sedang masuk di peramban yang sama tidak boleh ikut mengirim identitasnya.
- **Galat backend yang ditolak** dijawab FE dengan `Controller::UPSTREAM_REJECTED` (424) + `{ message, ref?, code?, sesi?, fixEmail? }`.
- **Pembelian paket** memakai `throttle:booking-submit`, dan pembayaran `throttle:booking-pay`.
- **Halaman bertoken** (`/paket/{token}`, `/book/paket/*`) memakai middleware `NoStore` serta header `X-Robots-Tag: noindex, nofollow` dan `Referrer-Policy: no-referrer`.
- **Token:**
  - tautan paket: tepat 43 karakter `[A-Za-z0-9_-]`;
  - id pembelian/paket/item: `^[a-z0-9]{10,40}$`.
- **Blade:**
  - Jangan menulis nama direktif Blade (diawali `@`) di komentar mana pun, termasuk komentar JS.
  - Jangan memasangkan `:style` string dengan `style=""`; pakai sintaks objek.
  - Teks pengguna di Alpine hanya lewat `x-text`.
  - Jangan pernah symlink `vendor/`.
- **Commit** diakhiri baris `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Push** hanya `git push origin feat/paket-sesi-fase-2:refs/heads/feat/paket-sesi-fase-2`, dengan kunci SSH repo FE (memori `laravel-fe-repo-access`). Jangan `git push` polos.
- **Rilis:** FE di-merge **setelah** BE fase 2 live (lihat bagian Rilis rencana BE).

## Cara menjalankan tes

**Siapkan worktree sekali:**

```bash
cd /home/ahmad/projects/praktiqu-fe/main && git fetch -q origin
git worktree add -b feat/paket-sesi-fase-2 ../paket-sesi-fase-2 origin/main
cd ../paket-sesi-fase-2 && git branch --unset-upstream
test -f .env || cp ../main/.env .env
mkdir -p vendor
```

**PHPUnit** (vendor dipasang lewat bind-mount, **bukan** symlink):

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-2
docker run --rm -v "$PWD/..":/pf -v "$PWD/../main/vendor":/pf/paket-sesi-fase-2/vendor \
  -w /pf/paket-sesi-fase-2 php:8.4-cli php vendor/bin/phpunit --no-coverage [--filter ...]
```

**Tes JS:**

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-2
for f in tests/js/*.test.mjs; do node "$f" >/dev/null || echo "GAGAL $f"; done
```

**Baseline FE:** 11 kegagalan PHPUnit yang sudah ada sebelumnya, karena file geo `.mmdb` tidak ada (`NegaraPengunjung`, `GeoPerbarui`, `LandingLanguage`). Kegagalan lain apa pun adalah buatan perubahan ini.

## File Map

**Create**
- Kode aplikasi:
  - `app/Services/PaketApi.php`
  - `app/Http/Controllers/PaketBookingController.php`
  - `app/Http/Controllers/PaketTautanController.php`
  - `public/js/paket-sesi.js`
- View:
  - `resources/views/booking/paket-layanan.blade.php`
  - `resources/views/booking/paket-jadwal.blade.php`
  - `resources/views/booking/paket-ringkasan.blade.php`
  - `resources/views/paket-kembali.blade.php`
  - `resources/views/paket-tautan.blade.php`
- Tes:
  - `tests/Feature/PaketBookingTest.php`
  - `tests/Feature/BookingPaketHalamanTest.php`
  - `tests/Feature/PaketKembaliTest.php`
  - `tests/Feature/PaketTautanTest.php`
  - `tests/js/paket-sesi.test.mjs`
  - `tests/js/paket-tautan.test.mjs`

**Modify:** `routes/web.php`, `resources/views/booking.blade.php`

---

### Task 1: Klien API paket dan endpoint booking paket

**Files:**
- Create: `app/Services/PaketApi.php`, `app/Http/Controllers/PaketBookingController.php`
- Modify: `routes/web.php`
- Test: `tests/Feature/PaketBookingTest.php`

**Interfaces:**
- Consumes (backend):
  - `GET /api/v1/public/professionals/{id}/packages`
  - `GET /api/v1/public/packages/{id}/slots`
  - `POST /api/v1/public/package-purchases`
  - `POST /api/v1/public/package-purchases/{id}/payment`
- Produces dari `PaketApi`:
  - `daftar(string $professionalId, ?string $clinicId): array` → daftar kartu paket, masing-masing:
    - `['paket' => true, 'id', 'key' => 'paket:<id>', 'clinicId' => ?string, 'name', 'desc']`
    - `['price', 'normalPrice', 'savings', 'validityDays' => ?int, 'totalSessions']`
    - `['items' => [['id', 'name', 'menit', 'quantity']], 'paymentMethods' => string[], 'usd' => ?array]`
  - `slot(string $packageId, string $packageItemId, string $from, string $to): array` → `['days' => [iso => ['HH:MM', …]], 'lastDate' => ?string, 'live' => bool, 'unavailable'?: true]`
  - `beli(array $body, ?string $kunci): array` (jawaban `PurchaseCreated` backend)
  - `static kunci(?string $percobaan, array $body): ?string`
  - `bayar(string $purchaseId, string $token, ?string $method): array` → `['checkoutUrl' => ?string, 'pending' => bool]`
  - `status(string $purchaseId, string $token): ?array` (dipakai Task 4)
  - `tautan(string $token): ?array`, `slotTautan(…)`, `jadwalkan(…)`, `batalkan(…)` (dipakai Task 5)
  - `static idDariToken(string $token): ?string`
- Produces (rute):
  - `GET /booking/paket?professionalId=&clinicId=` → `{ paket: [...] }`
  - `GET /booking/paket/slot?packageId=&packageItemId=&from=&to=` → hasil `slot()`
  - `POST /booking/paket/beli` → `{ purchaseId, paymentToken }`, atau 424 `{ message, ref, sesi?, fixEmail? }`
  - `POST /booking/paket/bayar { purchaseId, token, method }` → `{ checkoutUrl, pending }`, atau 424 `{ message, code? }`

- [ ] **Step 1: Siapkan worktree** (blok "Siapkan worktree sekali" di atas).

- [ ] **Step 2: Tulis tes yang gagal**

```php
<?php
// tests/Feature/PaketBookingTest.php

namespace Tests\Feature;

use App\Services\PaketApi;
use App\Services\PraktiquApi;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

// Paket sesi di halaman booking (spec backend 2026-12-08-paket-sesi-design.md §3): penerus
// tipis ke API publik paket. Selalu tanpa bearer, sekalipun staf sedang masuk di peramban ini.
class PaketBookingTest extends TestCase
{
    private const PAKET = 'clpaket0000000000000000001';

    private const ITEM = 'clitem00000000000000000002';

    private const PEMBELIAN = 'clpembelian000000000000001';

    private function paketBackend(array $over = []): array
    {
        return array_merge([
            'id' => self::PAKET, 'clinicId' => 4, 'name' => 'Paket Terapi 4 Sesi', 'description' => 'Empat pertemuan.',
            'price' => 1500000, 'priceUsd' => null, 'normalPrice' => 1575000, 'savings' => 75000, 'validityDays' => 90,
            'totalSessions' => 4,
            'items' => [['id' => self::ITEM, 'serviceId' => 3002, 'name' => 'Konseling Individu', 'durationMinutes' => 60, 'quantity' => 4]],
            'paymentMethods' => ['xendit'], 'usd' => null,
        ], $over);
    }

    private function isi(array $over = []): array
    {
        return array_merge([
            'packageId' => self::PAKET,
            'clinicId' => '4',
            'clientName' => '  Ada Lovelace ',
            'clientEmail' => 'Ada@Contoh.test',
            'clientMobile' => '+6281234567',
            'notes' => 'Sulit tidur',
            'sessions' => [['packageItemId' => self::ITEM, 'date' => '2026-12-11', 'startTime' => '10:00']],
            'percobaan' => 'nonce-percobaan-0001',
        ], $over);
    }

    private function badan(Request $r): array
    {
        return json_decode($r->body(), true) ?: [];
    }

    public function test_daftar_paket_dibentuk_untuk_kartu_dan_dikirim_tanpa_bearer(): void
    {
        Http::fake(['*/api/v1/public/professionals/34/packages*' => Http::response(['data' => [$this->paketBackend()]])]);

        $this->withSession([PraktiquApi::TOKEN_KEY => 'tok-staf'])
            ->getJson('/booking/paket?professionalId=34&clinicId=4')
            ->assertOk()
            ->assertJsonPath('paket.0.id', self::PAKET)
            ->assertJsonPath('paket.0.paket', true)
            ->assertJsonPath('paket.0.key', 'paket:'.self::PAKET)
            ->assertJsonPath('paket.0.desc', 'Empat pertemuan.')
            ->assertJsonPath('paket.0.items.0.menit', 60)
            ->assertJsonPath('paket.0.items.0.quantity', 4)
            ->assertJsonPath('paket.0.paymentMethods', ['xendit']);

        Http::assertSent(fn (Request $r) => str_contains($r->url(), '/packages')
            && str_contains($r->url(), 'clinicId=4')
            && ! $r->hasHeader('Authorization'));
    }

    public function test_paket_tanpa_usd_utuh_hanya_menawarkan_xendit(): void
    {
        Http::fake(['*/packages*' => Http::response(['data' => [$this->paketBackend(['paymentMethods' => ['xendit', 'paypal', 'card'], 'usd' => ['price' => 'x']])]])]);

        $this->getJson('/booking/paket?professionalId=34')
            ->assertOk()
            ->assertJsonPath('paket.0.usd', null)
            ->assertJsonPath('paket.0.paymentMethods', ['xendit']);
    }

    public function test_daftar_gagal_tidak_menutup_halaman_booking(): void
    {
        Http::fake(['*/packages*' => Http::response(['title' => 'Internal Server Error'], 500)]);

        $this->getJson('/booking/paket?professionalId=34')->assertOk()->assertJsonPath('paket', []);
    }

    public function test_slot_paket_dibentuk_per_tanggal(): void
    {
        Http::fake(['*/api/v1/public/packages/'.self::PAKET.'/slots*' => Http::response(['data' => [
            'packageItemId' => self::ITEM, 'lastDate' => '2026-12-20',
            'days' => [
                ['date' => '2026-12-10', 'slots' => [['date' => '2026-12-10', 'startTime' => '09:00:00', 'endTime' => '10:00:00']]],
                ['date' => '2026-12-11', 'slots' => []],
            ],
        ]])]);

        $this->getJson('/booking/paket/slot?packageId='.self::PAKET.'&packageItemId='.self::ITEM.'&from=2026-12-10&to=2026-12-23')
            ->assertOk()
            ->assertJsonPath('live', true)
            ->assertJsonPath('lastDate', '2026-12-20')
            ->assertJsonPath('days.2026-12-10', ['09:00'])
            ->assertJsonPath('days.2026-12-11', []);
    }

    public function test_slot_backend_gagal_dibedakan_dari_jadwal_penuh(): void
    {
        Http::fake(['*/slots*' => Http::response([], 500)]);

        $this->getJson('/booking/paket/slot?packageId='.self::PAKET.'&packageItemId='.self::ITEM.'&from=2026-12-10&to=2026-12-23')
            ->assertOk()->assertJsonPath('live', false);
    }

    public function test_beli_mengirim_badan_backend_dengan_idempotency_key(): void
    {
        Http::fake(['*/api/v1/public/package-purchases' => Http::response(['data' => [
            'id' => self::PEMBELIAN, 'paymentToken' => 'cGtnOmNscGVtYmVsaWFu.abcdefghijklmnopqrstuvwxyz012345', 'status' => 'pending_payment',
        ]], 201)]);

        $this->withSession([PraktiquApi::TOKEN_KEY => 'tok-staf'])
            ->postJson('/booking/paket/beli', $this->isi())
            ->assertOk()
            ->assertJsonPath('purchaseId', self::PEMBELIAN)
            ->assertJsonPath('paymentToken', 'cGtnOmNscGVtYmVsaWFu.abcdefghijklmnopqrstuvwxyz012345');

        Http::assertSent(function (Request $r) {
            return $r->method() === 'POST'
                && str_ends_with((string) parse_url($r->url(), PHP_URL_PATH), '/api/v1/public/package-purchases')
                && str_starts_with($r->header('Idempotency-Key')[0] ?? '', 'fe-')
                && ! $r->hasHeader('Authorization')
                && $this->badan($r) === [
                    'packageId' => self::PAKET,
                    'clinicId' => 4,
                    'clientName' => 'Ada Lovelace',
                    'clientEmail' => 'ada@contoh.test',
                    'clientMobile' => '+6281234567',
                    'sessions' => [['packageItemId' => self::ITEM, 'date' => '2026-12-11', 'startTime' => '10:00']],
                    'notes' => 'Sulit tidur',
                ];
        });
    }

    public function test_beli_tanpa_jadwal_boleh(): void
    {
        Http::fake(['*/package-purchases' => Http::response(['data' => ['id' => self::PEMBELIAN, 'paymentToken' => 'a.bcdefghijklmnopqrstuvwxyz']], 201)]);

        $this->postJson('/booking/paket/beli', $this->isi(['sessions' => []]))->assertOk();

        Http::assertSent(fn (Request $r) => ($this->badan($r)['sessions'] ?? null) === []);
    }

    public function test_slot_diambil_dijawab_dengan_sesi_yang_bermasalah(): void
    {
        Http::fake(['*/package-purchases' => Http::response([
            'type' => 'about:blank', 'status' => 409, 'code' => 'slot_taken', 'detail' => 'Jadwal ini baru saja terisi.',
            'packageItemId' => self::ITEM, 'date' => '2026-12-11', 'startTime' => '10:00',
        ], 409)]);

        $this->postJson('/booking/paket/beli', $this->isi())
            ->assertStatus(424)
            ->assertJsonPath('sesi.packageItemId', self::ITEM)
            ->assertJsonPath('sesi.date', '2026-12-11')
            ->assertJsonPath('sesi.startTime', '10:00')
            ->assertJsonPath('ref', '409/slot_taken')
            ->assertJsonPath('message', 'Jadwal 2026-12-11 pukul 10:00 baru saja terisi. Pilih jam lain untuk sesi itu.');
    }

    public function test_email_milik_akun_lain_mengantar_ke_kolom_email(): void
    {
        Http::fake(['*/package-purchases' => Http::response(['status' => 409, 'code' => 'email_conflict'], 409)]);

        $this->postJson('/booking/paket/beli', $this->isi())->assertStatus(424)->assertJsonPath('fixEmail', true);
    }

    public function test_isian_yang_tidak_sah_ditolak_tanpa_satu_panggilan_pun(): void
    {
        Http::fake();

        $this->postJson('/booking/paket/beli', $this->isi(['packageId' => 'PAKET!', 'sessions' => [['packageItemId' => self::ITEM, 'date' => '11-12-2026', 'startTime' => '10:00']]]))
            ->assertStatus(422);

        Http::assertNothingSent();
    }

    public function test_bayar_meneruskan_token_dan_metode_tanpa_bearer(): void
    {
        Http::fake(['*/api/v1/public/package-purchases/'.self::PEMBELIAN.'/payment' => Http::response(['data' => [
            'checkoutUrl' => 'https://pay.test/4001', 'chargedAmount' => 1500000, 'chargedCurrency' => 'IDR',
        ]], 201)]);

        $this->withSession([PraktiquApi::TOKEN_KEY => 'tok-staf'])
            ->postJson('/booking/paket/bayar', ['purchaseId' => self::PEMBELIAN, 'token' => 'tok-bayar', 'method' => 'xendit'])
            ->assertOk()
            ->assertJsonPath('checkoutUrl', 'https://pay.test/4001')
            ->assertJsonPath('pending', false);

        Http::assertSent(fn (Request $r) => $this->badan($r) === ['token' => 'tok-bayar', 'method' => 'xendit'] && ! $r->hasHeader('Authorization'));
    }

    public function test_pembayaran_yang_sudah_dibuka_dijawab_pending(): void
    {
        Http::fake(['*/payment' => Http::response(['status' => 409, 'code' => 'payment_already_initiated'], 409)]);

        $this->postJson('/booking/paket/bayar', ['purchaseId' => self::PEMBELIAN, 'token' => 'tok-bayar'])
            ->assertOk()->assertJsonPath('pending', true)->assertJsonPath('checkoutUrl', null);
    }

    public function test_id_pembelian_dibaca_dari_token_pembayaran(): void
    {
        $token = rtrim(strtr(base64_encode('pkg:'.self::PEMBELIAN), '+/', '-_'), '=').'.'.str_repeat('a', 43);

        $this->assertSame(self::PEMBELIAN, PaketApi::idDariToken($token));
        $this->assertNull(PaketApi::idDariToken(rtrim(strtr(base64_encode('7712'), '+/', '-_'), '=').'.'.str_repeat('a', 43)));
        $this->assertNull(PaketApi::idDariToken('bukan-token'));
    }
}
```

- [ ] **Step 3: Jalankan, pastikan gagal**

Run: PHPUnit dengan `--filter PaketBookingTest`
Expected: FAIL. Rute `/booking/paket*` belum ada (404), dan `App\Services\PaketApi` tidak ditemukan.

- [ ] **Step 4: Tulis `PaketApi`**

```php
<?php

namespace App\Services;

// Paket sesi untuk klien (spec backend docs/superpowers/specs/2026-12-08-paket-sesi-design.md §3–4).
//
// Semua panggilan lewat jalur publik PraktiquApi, tanpa bearer: halaman booking dan tautan
// paket terbuka untuk umum, dan staf yang kebetulan sedang masuk di peramban yang sama tidak
// boleh ikut mengirim identitasnya ke endpoint yang menerima data orang lain.
class PaketApi
{
    public function __construct(private readonly PraktiquApi $api) {}

    /** Paket aktif dan publik satu psikolog, dibentuk untuk kartu di halaman booking. */
    public function daftar(string $professionalId, ?string $clinicId = null): array
    {
        $raw = $this->api->getPublic(
            'api/v1/public/professionals/'.rawurlencode($professionalId).'/packages',
            ['clinicId' => $clinicId]
        );

        $out = [];
        foreach (is_array($raw) && array_is_list($raw) ? $raw : [] as $p) {
            if (! is_array($p) || empty($p['id']) || ! is_string($p['id'])) {
                continue;
            }
            $usd = BookingApi::usdOf($p['usd'] ?? null);
            $items = [];
            foreach ((array) ($p['items'] ?? []) as $i) {
                if (is_array($i) && ! empty($i['id'])) {
                    $items[] = [
                        'id' => (string) $i['id'],
                        'name' => (string) ($i['name'] ?? ''),
                        'menit' => (int) ($i['durationMinutes'] ?? 60),
                        'quantity' => (int) ($i['quantity'] ?? 1),
                    ];
                }
            }
            $out[] = [
                // Penanda untuk layar: kartu ini paket, bukan layanan (lihat PaketSesi.pasang).
                'paket' => true,
                'id' => $p['id'],
                'key' => 'paket:'.$p['id'],
                'clinicId' => is_numeric($p['clinicId'] ?? null) ? (string) (int) $p['clinicId'] : null,
                'name' => (string) ($p['name'] ?? ''),
                'desc' => (string) ($p['description'] ?? ''),
                'price' => (float) ($p['price'] ?? 0),
                'normalPrice' => (float) ($p['normalPrice'] ?? 0),
                'savings' => (float) ($p['savings'] ?? 0),
                'validityDays' => isset($p['validityDays']) ? (int) $p['validityDays'] : null,
                'totalSessions' => (int) ($p['totalSessions'] ?? 0),
                'items' => $items,
                // Tanpa `usd` yang utuh halaman menampilkan Rupiah, jadi hanya Xendit yang ditawarkan.
                'paymentMethods' => $usd === null ? ['xendit'] : BookingApi::metodeBayar($p['paymentMethods'] ?? null),
                'usd' => $usd,
            ];
        }

        return $out;
    }

    /** Jam per tanggal untuk satu isi paket, sebelum membeli. `live` false = backend gagal menjawab. */
    public function slot(string $packageId, string $packageItemId, string $from, string $to): array
    {
        return $this->ambilSlot(
            'api/v1/public/packages/'.rawurlencode($packageId).'/slots',
            ['packageItemId' => $packageItemId, 'from' => $from, 'to' => $to]
        );
    }

    /** Jam per tanggal untuk satu layanan yang sudah dibeli (halaman tautan). */
    public function slotTautan(string $token, string $purchaseItemId, string $from, string $to): array
    {
        return $this->ambilSlot(
            'api/v1/public/package-purchases/by-token/'.rawurlencode($token).'/slots',
            ['purchaseItemId' => $purchaseItemId, 'from' => $from, 'to' => $to]
        );
    }

    private function ambilSlot(string $path, array $query): array
    {
        try {
            $raw = $this->api->getPublic($path, $query);
        } catch (ApiException $e) {
            if ($e->status === 404) {
                return ['days' => [], 'lastDate' => null, 'live' => true, 'unavailable' => true];
            }
            logger()->warning('[paket] slot gagal: '.$e->getMessage());

            return ['days' => [], 'lastDate' => null, 'live' => false];
        }

        $days = [];
        foreach ((array) (is_array($raw) ? ($raw['days'] ?? []) : []) as $d) {
            if (! is_array($d) || ! is_string($d['date'] ?? null)) {
                continue;
            }
            $jam = [];
            foreach ((array) ($d['slots'] ?? []) as $s) {
                if (is_array($s) && is_string($s['startTime'] ?? null)) {
                    $jam[] = substr($s['startTime'], 0, 5);
                }
            }
            $days[$d['date']] = array_values(array_unique($jam));
        }

        return [
            'days' => $days,
            'lastDate' => is_array($raw) && is_string($raw['lastDate'] ?? null) ? $raw['lastDate'] : null,
            'live' => true,
        ];
    }

    /** Beli paket. Kiriman ulang dengan kunci yang sama mengembalikan pembelian yang sama. */
    public function beli(array $body, ?string $kunci): array
    {
        $headers = $kunci !== null ? ['Idempotency-Key' => $kunci] : [];

        return (array) $this->api->call('POST', 'api/v1/public/package-purchases', [], $body, PraktiquApi::NO_TOKEN, $headers);
    }

    /**
     * Idempotency-Key satu pembelian: nonce percobaan halaman + isi pembeliannya. Nonce saja
     * tidak cukup (pasien yang mengganti jadwal dengan nonce yang sama akan ditolak backend),
     * isi saja juga tidak (membeli paket yang sama dua kali memang dua pembelian).
     */
    public static function kunci(?string $percobaan, array $body): ?string
    {
        $percobaan = trim((string) $percobaan);
        if ($percobaan === '') {
            return null;
        }

        return 'fe-'.hash('sha256', $percobaan.'|'.json_encode($body));
    }

    /** Buka checkout. 409 payment_already_initiated = order masih menunggu, tanpa tautan baru. */
    public function bayar(string $purchaseId, string $token, ?string $method): array
    {
        $body = ['token' => $token];
        if ($method !== null && $method !== '') {
            $body['method'] = $method;
        }
        try {
            $res = (array) $this->api->call(
                'POST',
                'api/v1/public/package-purchases/'.rawurlencode($purchaseId).'/payment',
                [],
                $body,
                PraktiquApi::NO_TOKEN
            );
        } catch (ApiException $e) {
            $code = is_array($e->body) ? ($e->body['code'] ?? null) : null;
            if ($e->status === 409 && $code === 'payment_already_initiated') {
                return ['checkoutUrl' => null, 'pending' => true];
            }
            throw $e;
        }

        $url = $res['checkoutUrl'] ?? null;
        if (! is_string($url) || $url === '') {
            throw new ApiException('Sistem tidak mengembalikan tautan pembayaran.', 502, $res);
        }

        return ['checkoutUrl' => $url, 'pending' => false];
    }

    /** Status pembayaran + ringkasan pembelian. null = belum ada pembayaran atau token tidak dikenal. */
    public function status(string $purchaseId, string $token): ?array
    {
        try {
            $res = $this->api->call(
                'GET',
                'api/v1/public/package-purchases/'.rawurlencode($purchaseId).'/payment-status',
                [],
                null,
                PraktiquApi::NO_TOKEN,
                ['X-Package-Token' => $token]
            );
        } catch (ApiException $e) {
            if (! in_array($e->status, [400, 404], true)) {
                logger()->warning('[paket] status pembayaran gagal: '.$e->getMessage());
            }

            return null;
        }

        return is_array($res) && isset($res['status']) ? $res : null;
    }

    /** Pembelian lewat tautannya. null = tautan tidak dikenal, pembelian batal, atau belum dibayar. */
    public function tautan(string $token): ?array
    {
        try {
            $res = $this->api->getPublic('api/v1/public/package-purchases/by-token/'.rawurlencode($token));
        } catch (ApiException $e) {
            if ($e->status === 404) {
                return null;
            }
            throw $e;
        }

        return is_array($res) && isset($res['id']) ? $res : null;
    }

    public function jadwalkan(string $token, array $body): array
    {
        return (array) $this->api->call(
            'POST',
            'api/v1/public/package-purchases/by-token/'.rawurlencode($token).'/sessions',
            [],
            $body,
            PraktiquApi::NO_TOKEN
        );
    }

    public function batalkan(string $token, string $appointmentId): array
    {
        return (array) $this->api->call(
            'POST',
            'api/v1/public/package-purchases/by-token/'.rawurlencode($token).'/sessions/'.rawurlencode($appointmentId).'/cancel',
            [],
            [],
            PraktiquApi::NO_TOKEN
        );
    }

    /** Id pembelian dari token pembayaran `base64url("pkg:<id>").<hmac>`. Id-nya bukan rahasia. */
    public static function idDariToken(string $token): ?string
    {
        if (! preg_match('/^[A-Za-z0-9_-]{8,80}\.[A-Za-z0-9_-]{16,128}$/', $token)) {
            return null;
        }
        $raw = base64_decode(strtr(explode('.', $token)[0], '-_', '+/'), true);
        if (! is_string($raw) || ! str_starts_with($raw, 'pkg:')) {
            return null;
        }
        $id = substr($raw, 4);

        return preg_match('/^[a-z0-9]{10,40}$/', $id) ? $id : null;
    }
}
```

- [ ] **Step 5: Tulis `PaketBookingController` (tanpa `kembali`, yang ditambahkan di Task 4)**

```php
<?php

namespace App\Http\Controllers;

use App\Services\ApiException;
use App\Services\PaketApi;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

// Paket sesi di halaman booking publik (spec backend 2026-12-08-paket-sesi-design.md §3):
// daftar paket, slot sebelum membeli, beli, dan buka pembayaran.
class PaketBookingController extends Controller
{
    public function __construct(private readonly PaketApi $paket) {}

    public function daftar(Request $request): JsonResponse
    {
        $data = $request->validate([
            'professionalId' => ['required', 'regex:/^[1-9][0-9]{0,9}$/'],
            'clinicId' => ['nullable', 'regex:/^[1-9][0-9]{0,9}$/'],
        ]);

        try {
            return response()->json(['paket' => $this->paket->daftar($data['professionalId'], $data['clinicId'] ?? null)]);
        } catch (ApiException $e) {
            // Paket hanya tambahan: gagal memuatnya tidak boleh menutup halaman booking.
            logger()->warning('[paket] daftar paket gagal: '.$e->getMessage());

            return response()->json(['paket' => []]);
        }
    }

    public function slot(Request $request): JsonResponse
    {
        $data = $request->validate([
            'packageId' => ['required', 'regex:/^[a-z0-9]{10,40}$/'],
            'packageItemId' => ['required', 'regex:/^[a-z0-9]{10,40}$/'],
            'from' => 'required|date_format:Y-m-d',
            'to' => 'required|date_format:Y-m-d|after_or_equal:from',
        ]);

        return response()->json($this->paket->slot($data['packageId'], $data['packageItemId'], $data['from'], $data['to']));
    }

    public function beli(Request $request): JsonResponse
    {
        $data = $request->validate([
            'packageId' => ['required', 'regex:/^[a-z0-9]{10,40}$/'],
            'clinicId' => ['required', 'regex:/^[1-9][0-9]{0,9}$/'],
            'clientName' => 'required|string|min:2|max:120',
            'clientEmail' => 'required|email|max:190',
            'clientMobile' => 'required|string|min:6|max:30',
            'notes' => 'nullable|string|max:1000',
            'sessions' => 'present|array|max:20',
            'sessions.*.packageItemId' => ['required', 'regex:/^[a-z0-9]{10,40}$/'],
            'sessions.*.date' => 'required|date_format:Y-m-d',
            'sessions.*.startTime' => ['required', 'regex:/^\d{2}:\d{2}$/'],
            'percobaan' => ['nullable', 'regex:/^[A-Za-z0-9-]{16,64}$/'],
        ], [
            'clientName.required' => 'Nama lengkap wajib diisi.',
            'clientEmail.required' => 'Email wajib diisi — tautan penjadwalan paket dikirim ke sana.',
            'clientEmail.email' => 'Format email belum benar, mis. nama@email.com',
            'clientMobile.required' => 'Nomor WhatsApp wajib diisi.',
        ]);

        $body = [
            'packageId' => $data['packageId'],
            'clinicId' => (int) $data['clinicId'],
            'clientName' => trim($data['clientName']),
            'clientEmail' => strtolower(trim($data['clientEmail'])),
            'clientMobile' => trim($data['clientMobile']),
            'sessions' => array_map(fn (array $s) => [
                'packageItemId' => $s['packageItemId'],
                'date' => $s['date'],
                'startTime' => $s['startTime'],
            ], $data['sessions']),
        ];
        if (! empty($data['notes'])) {
            $body['notes'] = $data['notes'];
        }

        try {
            $res = $this->paket->beli($body, PaketApi::kunci($data['percobaan'] ?? null, $body));
        } catch (ApiException $e) {
            return $this->gagalBeli($e);
        }

        if (empty($res['id']) || empty($res['paymentToken'])) {
            logger()->error('[paket] jawaban pembelian tanpa id atau token', ['keys' => array_keys($res)]);

            return response()->json([
                'message' => 'Pembelian tercatat, tetapi tautan pembayarannya tidak kembali. Hubungi klinik sebelum memesan ulang.',
                'retry' => false,
            ], self::UPSTREAM_REJECTED);
        }

        return response()->json(['purchaseId' => (string) $res['id'], 'paymentToken' => (string) $res['paymentToken']]);
    }

    private function gagalBeli(ApiException $e): JsonResponse
    {
        $b = is_array($e->body) ? $e->body : [];
        $code = $b['code'] ?? null;
        logger()->warning("[paket] beli gagal → {$e->status}", ['code' => $code]);

        $pesan = match (true) {
            $code === 'slot_taken' => 'Jadwal '.($b['date'] ?? '').' pukul '.($b['startTime'] ?? '').' baru saja terisi. Pilih jam lain untuk sesi itu.',
            $code === 'booking_too_soon' => 'Jadwal ini terlalu dekat untuk dipesan online. Pilih jam yang lebih siang.',
            $code === 'beyond_validity' => 'Tanggal ini melewati masa berlaku paket. Pilih tanggal yang lebih awal.',
            $code === 'email_conflict' => 'Email ini sudah terdaftar di sistem klinik pada akun lain, jadi belum bisa dipakai membeli. Gunakan email lain, atau hubungi admin klinik.',
            $code === 'package_not_found' => 'Paket ini tidak lagi ditawarkan. Muat ulang halaman untuk melihat pilihan terbaru.',
            $code === 'booking_in_progress' => 'Pembelian Anda masih diproses. Tunggu sebentar lalu tekan tombolnya lagi.',
            $e->status === 429 => 'Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi.',
            $e->status === 422 => 'Data pembelian belum lengkap atau tidak sah. Periksa kembali isiannya.',
            default => 'Pembelian paket belum berhasil. Tekan tombolnya sekali lagi — pembelian yang sama tidak akan tercatat dua kali.',
        };

        $sesi = in_array($code, ['slot_taken', 'booking_too_soon', 'beyond_validity'], true)
            ? ['packageItemId' => $b['packageItemId'] ?? null, 'date' => $b['date'] ?? null, 'startTime' => $b['startTime'] ?? null]
            : null;

        return response()->json(array_filter([
            'message' => $pesan,
            'ref' => ($e->status ?: 'timeout').($code ? '/'.$code : ''),
            'sesi' => $sesi,
            'fixEmail' => $code === 'email_conflict' ? true : null,
        ], fn ($v) => $v !== null), self::UPSTREAM_REJECTED);
    }

    public function bayar(Request $request): JsonResponse
    {
        $data = $request->validate([
            'purchaseId' => ['required', 'regex:/^[a-z0-9]{10,40}$/'],
            'token' => ['required', 'string', 'max:400'],
            'method' => 'nullable|string|in:xendit,paypal,card',
        ]);

        try {
            return response()->json($this->paket->bayar($data['purchaseId'], $data['token'], $data['method'] ?? null));
        } catch (ApiException $e) {
            $code = is_array($e->body) ? ($e->body['code'] ?? null) : null;
            logger()->warning("[paket] bayar gagal → {$e->status}", ['code' => $code]);
            $pesan = match (true) {
                $code === 'purchase_not_pending' => 'Paket ini tidak lagi menunggu pembayaran. Periksa email Anda.',
                $code === 'payment_method_not_allowed' => 'Metode ini tidak tersedia untuk klinik ini. Silakan pilih metode pembayaran lain.',
                in_array($code, ['paypal_rate_missing', 'payment_method_unavailable'], true) => 'PayPal sementara tidak tersedia, silakan pakai Xendit.',
                default => 'Halaman pembayaran belum bisa dibuka, dan belum ada yang ditagih. Coba lagi sebentar lagi.',
            };

            return response()->json(array_filter(['message' => $pesan, 'code' => $code]), self::UPSTREAM_REJECTED);
        }
    }
}
```

- [ ] **Step 6: Daftarkan rute**

Di `routes/web.php`:
- Tambahkan `use App\Http\Controllers\PaketBookingController;` setelah `use App\Http\Controllers\KlinikPembayaranController;`.
- Di grup `Route::prefix('booking')`, ganti

  ```php
      Route::get('/verify', [BookingController::class, 'paymentReturn']);
  });
  ```

  dengan

  ```php
      Route::get('/verify', [BookingController::class, 'paymentReturn']);

      // Paket sesi (spec backend 2026-12-08 §3). Pembelian dan pembayarannya dibatasi
      // seperti submit dan pay: pembelian membuat user WordPress dan menyurati alamatnya.
      Route::get('/paket', [PaketBookingController::class, 'daftar']);
      Route::get('/paket/slot', [PaketBookingController::class, 'slot']);
      Route::post('/paket/beli', [PaketBookingController::class, 'beli'])->middleware('throttle:booking-submit');
      Route::post('/paket/bayar', [PaketBookingController::class, 'bayar'])->middleware('throttle:booking-pay');
  });
  ```

- [ ] **Step 7: Jalankan, pastikan lolos**

Run: PHPUnit dengan `--filter PaketBookingTest`, lalu seluruh `tests/Feature/Booking*`.
Expected: 13 tes `PaketBookingTest` PASS, dan tes Booking lama tetap PASS.

- [ ] **Step 8: Commit**

```bash
git add app/Services/PaketApi.php app/Http/Controllers/PaketBookingController.php routes/web.php tests/Feature/PaketBookingTest.php
git commit -m "feat(paket-sesi): penerus API paket untuk halaman booking

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Logika wizard paket (`public/js/paket-sesi.js`)

**Files:**
- Create: `public/js/paket-sesi.js`
- Test: `tests/js/paket-sesi.test.mjs`

**Interfaces:**
- Consumes:
  - rute Task 1 (`/booking/paket`, `/booking/paket/slot`, `/booking/paket/beli`, `/booking/paket/bayar`)
  - anggota `bookingApp()` yang sudah ada: getter `valid` dan `btnLabel`; method `next`, `scanSlots`, `selectService`, `pilihKartu`, `reset`, `init`, `choosePsy`, `lepasPsikolog`, `bookable`, `waDigits`, `waFull`, `catatan`; state `rawDates`, `psy`, `percobaan`, `payMethod`, `step`
- Produces `window.PaketSesi`:
  - helper murni:
    - `menitDari(t)`, `barisJadwal(paket)`, `labelBaris(b)`, `bentrok(a, b)`
    - `jamBebas(times, baris, idx, iso)`, `sesiTerjadwal(baris)`, `ringkasan(baris)`
    - `isiPaket(paket)`, `tanpaKunci(obj, kunci)`, `validPaket(app)`, `lanjutPaket(app, deps)`
  - `pasang(app, deps)`, dengan `deps = { post, tenant, fetch, pindah }`. `app` mendapat:
    - state: `paketList`, `paket`, `paketBaris`, `paketBuka`, `paketTanggal`, `paketSlot`, `paketSlotSiap`, `paketBatas`, `paketMemuat`, `paketSlotError`
    - method: `paketDipilih(p)`, `muatPaket()`, `pilihPaket(p)`, `bukaBaris(i)`, `tutupBaris()`, `aturNanti(i)`, `muatSlotPaket(itemId)`, `pilihTanggalPaket(iso)`, `pilihJamPaket(t)`, `jamUntuk(i, iso)`, `jadwalBaris(b)`, `labelBaris(b)`, `isiPaket(p)`
    - getter: `paketTanggalList`, `paketJamList`, `paketRingkasan`, `paketMetode`, `paketPakaiUsd`
    - pembungkus: `valid`, `btnLabel`, `next`, `scanSlots`, `selectService`, `pilihKartu`, `reset`, `init`, `choosePsy`, `lepasPsikolog`
  - Bentuk baris: `{ kunci, packageItemId, nama, ke, menit, date: string|null, time: 'HH:MM'|null }`

- [ ] **Step 1: Tulis tes yang gagal**

```js
// tests/js/paket-sesi.test.mjs
// Wizard paket di halaman booking, pada berkas yang SEBENARNYA dilayani ke browser
// (public/js/paket-sesi.js). Spec backend 2026-12-08-paket-sesi-design.md §3.
//
// Yang dibuktikan:
//  - satu baris per sesi, bawaannya "Atur nanti";
//  - jam yang dipilih di baris lain tidak ditawarkan lagi (durasi tiap layanan dihormati);
//  - pasang() tidak mengubah perilaku tanpa paket, dan mengambil alih valid/next/scanSlots saat paket dipilih;
//  - beli → bayar → checkout; slot diambil orang → kembali ke Atur jadwal dengan baris dikosongkan.

import { readFileSync } from 'node:fs';
import { runInThisContext } from 'node:vm';

runInThisContext(readFileSync(new URL('../../public/js/paket-sesi.js', import.meta.url), 'utf8'));
const P = globalThis.PaketSesi;

let gagal = 0;
const cek = (nama, aktual, harap) => {
  const ok = JSON.stringify(aktual) === JSON.stringify(harap);
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${nama}${ok ? '' : `  dapat ${JSON.stringify(aktual)}, harap ${JSON.stringify(harap)}`}`);
  if (!ok) gagal++;
};
const tenang = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

const paket = {
  paket: true, id: 'clpaket0000000000000000001', key: 'paket:clpaket0000000000000000001', clinicId: '4', name: 'Paket Terapi',
  price: 1500000, paymentMethods: ['xendit'], usd: null,
  items: [{ id: 'A', name: 'Tes Psikologi', menit: 90, quantity: 1 }, { id: 'B', name: 'Konseling', menit: 60, quantity: 2 }],
};

// ── helper murni ──
const baris = P.barisJadwal(paket);
cek('satu baris per sesi', baris.map(P.labelBaris), ['Tes Psikologi · sesi 1', 'Konseling · sesi 1', 'Konseling · sesi 2']);
cek('bawaannya atur nanti', baris.every((b) => b.date === null && b.time === null), true);
baris[0].date = '2026-12-11'; baris[0].time = '09:00'; // Tes 90 menit: 09:00–10:30
cek('jam yang bertabrakan dengan baris lain tidak ditawarkan', P.jamBebas(['09:00', '10:00', '10:30', '11:00'], baris, 1, '2026-12-11'), ['10:30', '11:00']);
cek('tanggal lain tidak terpengaruh', P.jamBebas(['09:00'], baris, 1, '2026-12-12'), ['09:00']);
cek('baris itu sendiri tidak dihitung', P.jamBebas(['09:00'], baris, 0, '2026-12-11'), ['09:00']);
cek('hanya sesi terjadwal yang dikirim', P.sesiTerjadwal(baris), [{ packageItemId: 'A', date: '2026-12-11', startTime: '09:00' }]);
cek('ringkasan', P.ringkasan(baris), { terjadwal: 1, nanti: 2 });
cek('isi paket untuk kartu', P.isiPaket(paket), '1× Tes Psikologi · 2× Konseling');

// ── pasang() pada komponen tiruan ──
function base() {
  return {
    step: 0, submitting: false, submitBlocked: false, serviceId: 'S1', dateIso: null, time: null, payMethod: 'paypal',
    psy: { apiId: '34' },
    rawDates: [{ iso: '2026-12-10', full: 'Kam, 10 Des' }, { iso: '2026-12-11', full: 'Jum, 11 Des' }],
    name: 'Ada', email: 'ada@contoh.test', emailDitolak: null, percobaan: 'nonce-percobaan-0001',
    submitError: null, submitRef: null, menujuCheckout: false, calls: [],
    get valid() { return 'asli-valid'; },
    get btnLabel() { return 'asli-label'; },
    next() { this.calls.push('next'); },
    scanSlots() { this.calls.push('scan'); },
    selectService(id) { this.calls.push('select:' + id); this.serviceId = id; },
    pilihKartu(x) { this.calls.push('kartu:' + x.key); },
    reset() { this.calls.push('reset'); },
    init() { this.calls.push('init'); },
    async choosePsy() { this.calls.push('psy'); },
    lepasPsikolog() { this.calls.push('lepas'); },
    waDigits() { return '81234567'; },
    waFull() { return '+6281234567'; },
    catatan() { return 'Sulit tidur'; },
    bookable(iso, times) { return times; },
  };
}

const fetches = [];
const posts = [];
let tujuan = null;
const deps = {
  tenant: { apiId: 4 },
  fetch: async (url) => {
    fetches.push(url);
    if (url.startsWith('/booking/paket?')) return { ok: true, json: async () => ({ paket: [paket] }) };
    return { ok: true, json: async () => ({ live: true, lastDate: '2026-12-11', days: { '2026-12-10': ['09:00', '10:00'], '2026-12-11': ['09:00', '10:00'] } }) };
  },
  post: async (url, body) => {
    posts.push({ url, body });
    if (url === '/booking/paket/beli') return { purchaseId: 'clpembelian000000000000001', paymentToken: 'tok' };
    return { checkoutUrl: 'https://pay.test/4001', pending: false };
  },
  pindah: (u) => { tujuan = u; },
};

const a = P.pasang(base(), deps);
cek('tanpa paket: valid dan label asli', [a.valid, a.btnLabel], ['asli-valid', 'asli-label']);
a.init();
await tenang();
cek('init asli tetap jalan dan paket dimuat untuk psikolog + klinik', [a.calls.includes('init'), a.paketList.length, fetches[0]], [true, 1, '/booking/paket?professionalId=34&clinicId=4']);

a.pilihKartu(paket);
cek('kartu paket memilih paket, bukan layanan', [a.paket && a.paket.id, a.serviceId, a.calls.some((c) => c.startsWith('kartu:'))], [paket.id, null, false]);
cek('baris dibuat dari isi paket', a.paketBaris.length, 3);
cek('metode yang tidak ditawarkan paket diganti', a.payMethod, 'xendit');
a.scanSlots();
cek('pemindaian slot layanan dilewati saat paket', a.calls.includes('scan'), false);
cek('langkah 0 valid dengan paket', a.valid, true);
cek('label langkah 5', (() => { a.step = 5; const l = a.btnLabel; a.step = 0; return l; })(), 'Bayar Sekarang ›');

await a.bukaBaris(1);
await a.bukaBaris(1);
cek('slot satu layanan dimuat sekali untuk seluruh kartu tanggal', fetches.filter((u) => u.startsWith('/booking/paket/slot')).length, 1);
cek('rentangnya kartu tanggal pertama sampai terakhir', fetches.find((u) => u.startsWith('/booking/paket/slot')).includes('from=2026-12-10&to=2026-12-11'), true);
a.pilihTanggalPaket('2026-12-10');
a.pilihJamPaket('09:00');
cek('jam terpilih tercatat di barisnya dan pemilih tertutup', [a.paketBaris[1].date, a.paketBaris[1].time, a.paketBuka], ['2026-12-10', '09:00', null]);
cek('jadwal baris ditulis dengan WIB', a.jadwalBaris(a.paketBaris[1]), 'Kam, 10 Des · 09:00 WIB');
await a.bukaBaris(2);
a.pilihTanggalPaket('2026-12-10');
cek('jam yang dipakai baris lain tidak ditawarkan lagi', a.paketJamList, ['10:00']);
a.tutupBaris();
a.aturNanti(1);
cek('atur nanti mengosongkan baris', [a.paketBaris[1].date, a.paketBaris[1].time], [null, null]);
a.paketBaris[1].date = '2026-12-10'; a.paketBaris[1].time = '09:00';

a.step = 1;
await a.next();
cek('next saat paket maju satu langkah tanpa memanggil next asli', [a.step, a.calls.includes('next')], [2, false]);
a.step = 5;
await a.next();
cek('beli lalu bayar', posts.map((p) => p.url), ['/booking/paket/beli', '/booking/paket/bayar']);
cek('badan beli', posts[0].body, {
  packageId: paket.id, clinicId: '4', clientName: 'Ada', clientEmail: 'ada@contoh.test', clientMobile: '+6281234567',
  notes: 'Sulit tidur', sessions: [{ packageItemId: 'B', date: '2026-12-10', startTime: '09:00' }], percobaan: 'nonce-percobaan-0001',
});
cek('bayar dengan token dan metode', posts[1].body, { purchaseId: 'clpembelian000000000000001', token: 'tok', method: 'xendit' });
cek('diarahkan ke checkout', tujuan, 'https://pay.test/4001');

// ── slot diambil orang di tengah jalan ──
const ditolak = (url) => {
  const e = new Error('Jadwal 2026-12-10 pukul 09:00 baru saja terisi. Pilih jam lain untuk sesi itu.');
  e.status = 424;
  e.body = { sesi: { packageItemId: 'B', date: '2026-12-10', startTime: '09:00' }, ref: '409/slot_taken' };
  throw e;
};
const b = P.pasang(base(), { ...deps, post: async (url) => ditolak(url) });
b.pilihPaket(paket);
b.paketBaris[1].date = '2026-12-10'; b.paketBaris[1].time = '09:00';
b.paketSlot = { 'B|2026-12-10': ['09:00'] }; b.paketSlotSiap = { B: true };
b.step = 5;
await b.next();
cek('kembali ke Atur jadwal, baris dikosongkan, cache tanggal itu dibuang',
  [b.step, b.paketBaris[1].time, 'B|2026-12-10' in b.paketSlot, b.paketSlotSiap.B],
  [1, null, false, undefined]);
cek('pesan dan kode tampil', [b.submitError, b.submitRef], ['Jadwal 2026-12-10 pukul 09:00 baru saja terisi. Pilih jam lain untuk sesi itu.', '409/slot_taken']);
cek('tidak lagi "menuju checkout"', b.menujuCheckout, false);

// ── kembali ke layanan biasa ──
b.selectService('S2');
cek('memilih layanan mengosongkan paket', [b.paket, b.paketBaris.length, b.calls.includes('select:S2')], [null, 0, true]);
b.pilihKartu({ key: 'S3' });
cek('kartu layanan tetap lewat pilihKartu asli', b.calls.includes('kartu:S3'), true);
b.lepasPsikolog();
cek('melepas psikolog mengosongkan daftar paket', [b.paketList.length, b.calls.includes('lepas')], [0, true]);

if (gagal) { console.log(`${gagal} GAGAL`); process.exit(1); }
console.log('SEMUA LOLOS');
```

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `node tests/js/paket-sesi.test.mjs`
Expected: gagal dengan `ENOENT … public/js/paket-sesi.js`.

- [ ] **Step 3: Tulis `public/js/paket-sesi.js`**

```js
// public/js/paket-sesi.js
// Paket sesi di halaman booking (dan, sejak Task 5, halaman tautan /paket/<token>).
// Spec backend: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §3–4.
//
// Berkas biasa, bukan skrip di dalam Blade, supaya tes node memuat kode yang sama persis
// dengan yang dilayani ke browser (tests/js/paket-sesi.test.mjs).
//
// pasang() menempelkan "mode paket" ke komponen bookingApp() yang sudah ada. Alur layanan
// biasa tidak ditulis ulang: setiap anggota yang diambil alih memanggil versi aslinya
// selama tidak ada paket yang dipilih.
(function (root) {
  "use strict";
  const P = {};

  P.menitDari = (t) => {
    const [h, m] = String(t).split(":").map(Number);
    return h * 60 + m;
  };

  /** Satu baris per sesi. Bawaannya "Atur nanti" (date/time null). */
  P.barisJadwal = (paket) => {
    const out = [];
    for (const it of (paket && paket.items) || []) {
      for (let k = 1; k <= it.quantity; k++) {
        out.push({ kunci: it.id + "#" + k, packageItemId: it.id, nama: it.name, ke: k, menit: it.menit, date: null, time: null });
      }
    }
    return out;
  };

  P.labelBaris = (b) => b.nama + " · sesi " + b.ke;

  /** Tanggal sama dan rentang jam tumpang tindih (setengah terbuka, seperti backend). */
  P.bentrok = (a, b) => {
    if (!a.date || !a.time || !b.date || !b.time || a.date !== b.date) return false;
    const a0 = P.menitDari(a.time);
    const b0 = P.menitDari(b.time);
    return a0 < b0 + b.menit && b0 < a0 + a.menit;
  };

  /** Jam untuk baris `idx` pada `iso`: jam yang sudah dipakai baris lain tidak ditawarkan lagi. */
  P.jamBebas = (times, baris, idx, iso) => {
    const saya = baris[idx];
    return times.filter((t) => !baris.some((lain, j) => j !== idx && P.bentrok({ date: iso, time: t, menit: saya.menit }, lain)));
  };

  P.sesiTerjadwal = (baris) =>
    baris.filter((b) => b.date && b.time).map((b) => ({ packageItemId: b.packageItemId, date: b.date, startTime: b.time }));

  P.ringkasan = (baris) => {
    const terjadwal = baris.filter((b) => b.date && b.time).length;
    return { terjadwal, nanti: baris.length - terjadwal };
  };

  P.isiPaket = (paket) => ((paket && paket.items) || []).map((i) => i.quantity + "× " + i.name).join(" · ");

  P.tanpaKunci = (obj, kunci) => {
    const o = { ...obj };
    delete o[kunci];
    return o;
  };

  P.validPaket = (app) => {
    if (app.submitting) return false;
    switch (app.step) {
      case 0: return !!app.paket;
      // Setiap baris terisi lengkap atau "Atur nanti"; tidak ada tanggal tanpa jam.
      case 1: return app.paketBaris.every((b) => !!b.date === !!b.time);
      case 2:
        return !!(app.name.trim() && /.+@.+\..+/.test(app.email) && app.waDigits().length >= 6
          && app.email.trim().toLowerCase() !== app.emailDitolak);
      case 3: case 4: case 5: return true;
      default: return false;
    }
  };

  /** Langkah berikutnya, atau di langkah terakhir: beli → bayar → checkout. */
  P.lanjutPaket = async (app, deps) => {
    if (!app.valid || app.submitBlocked) return;
    app.submitError = null; app.submitRef = null;
    if (app.step < 5) { app.step++; return; }
    app.submitting = true;
    try {
      const beli = await deps.post("/booking/paket/beli", {
        packageId: app.paket.id,
        clinicId: String(app.paket.clinicId || (deps.tenant && deps.tenant.apiId) || ""),
        clientName: app.name.trim(),
        clientEmail: app.email.trim(),
        clientMobile: app.waFull(),
        notes: app.catatan(),
        sessions: P.sesiTerjadwal(app.paketBaris),
        // Nonce yang sama selama pasien menekan tombol yang sama: kiriman ulang mengembalikan
        // pembelian yang sama, bukan pembelian kedua.
        percobaan: app.percobaan,
      });
      app.menujuCheckout = true;
      const bayar = await deps.post("/booking/paket/bayar", { purchaseId: beli.purchaseId, token: beli.paymentToken, method: app.payMethod });
      if (bayar.checkoutUrl && /^https?:\/\//i.test(bayar.checkoutUrl)) { deps.pindah(bayar.checkoutUrl); return; }
      app.menujuCheckout = false;
      app.submitError = bayar.pending
        ? "Pembayaran paket ini sudah dibuka. Selesaikan di tab pembayaran yang terbuka, atau tunggu 60 menit lalu pesan ulang."
        : "Halaman pembayaran belum bisa dibuka. Tekan tombolnya sekali lagi.";
    } catch (e) {
      app.menujuCheckout = false;
      const b = (e && e.body) || {};
      app.submitRef = b.ref || null;
      if (b.sesi) {
        // Jam itu tidak bisa dipakai lagi: kosongkan barisnya, buang cache tanggalnya, dan
        // antar pasien kembali ke Atur jadwal. Kalimat saja tidak cukup — jamnya masih tampil.
        const i = app.paketBaris.findIndex((r) => r.packageItemId === b.sesi.packageItemId
          && r.date === b.sesi.date && r.time === String(b.sesi.startTime || "").slice(0, 5));
        if (i >= 0) {
          const r = app.paketBaris[i];
          app.paketSlot = P.tanpaKunci(app.paketSlot, r.packageItemId + "|" + r.date);
          app.paketSlotSiap = P.tanpaKunci(app.paketSlotSiap, r.packageItemId);
          r.date = null; r.time = null;
        }
        app.submitError = e.message;
        app.step = 1;
        return;
      }
      if (b.fixEmail) {
        app.emailDitolak = app.email.trim().toLowerCase();
        app.submitError = null;
        app.step = 2;
        return;
      }
      app.submitError = (e && e.message) || "Pembelian paket gagal. Silakan coba lagi.";
    } finally {
      app.submitting = false;
    }
  };

  P.pasang = (app, deps) => {
    const desc = (k) => Object.getOwnPropertyDescriptor(app, k);
    const asli = {
      valid: desc("valid").get,
      btnLabel: desc("btnLabel").get,
      next: app.next,
      scanSlots: app.scanSlots,
      selectService: app.selectService,
      pilihKartu: app.pilihKartu,
      reset: app.reset,
      init: app.init,
      choosePsy: app.choosePsy,
      lepasPsikolog: app.lepasPsikolog,
    };

    const tambahan = {
      paketList: [],
      paket: null,
      paketBaris: [],
      paketBuka: null,
      paketTanggal: null,
      paketSlot: {},
      paketSlotSiap: {},
      paketBatas: {},
      paketMemuat: false,
      paketSlotError: null,
      labelBaris: P.labelBaris,
      isiPaket: P.isiPaket,
      paketDipilih(p) { return !!this.paket && this.paket.id === p.id; },
      async muatPaket() {
        const pid = this.psy && this.psy.apiId;
        if (!pid) { this.paketList = []; return; }
        const q = new URLSearchParams({ professionalId: String(pid) });
        if (deps.tenant && deps.tenant.apiId) q.set("clinicId", String(deps.tenant.apiId));
        try {
          const res = await deps.fetch("/booking/paket?" + q.toString(), { headers: { Accept: "application/json" } });
          const json = await res.json().catch(() => null);
          this.paketList = res.ok && json && Array.isArray(json.paket) ? json.paket : [];
        } catch { this.paketList = []; }
      },
      pilihPaket(p) {
        if (this.paketDipilih(p)) return;
        this.paket = p;
        this.serviceId = null; this.dateIso = null; this.time = null;
        this.paketBaris = P.barisJadwal(p);
        this.paketBuka = null; this.paketTanggal = null; this.paketSlotError = null;
        if (!this.paketMetode.includes(this.payMethod)) this.payMethod = this.paketMetode[0];
      },
      async bukaBaris(i) {
        this.paketBuka = i;
        this.paketTanggal = this.paketBaris[i].date;
        this.paketSlotError = null;
        await this.muatSlotPaket(this.paketBaris[i].packageItemId);
      },
      tutupBaris() { this.paketBuka = null; this.paketTanggal = null; },
      aturNanti(i) {
        const b = this.paketBaris[i];
        b.date = null; b.time = null;
        if (this.paketBuka === i) this.tutupBaris();
      },
      async muatSlotPaket(itemId) {
        if (this.paketSlotSiap[itemId] || !this.paket || !this.rawDates.length) return;
        const q = new URLSearchParams({
          packageId: this.paket.id, packageItemId: itemId,
          from: this.rawDates[0].iso, to: this.rawDates[this.rawDates.length - 1].iso,
        });
        this.paketMemuat = true;
        try {
          const res = await deps.fetch("/booking/paket/slot?" + q.toString(), { headers: { Accept: "application/json" } });
          const json = await res.json().catch(() => null);
          if (!res.ok || !json || json.live === false) { this.paketSlotError = "Gagal memuat jadwal. Coba lagi sebentar."; return; }
          const isi = {};
          for (const [iso, times] of Object.entries(json.days || {})) isi[itemId + "|" + iso] = times;
          this.paketSlot = { ...this.paketSlot, ...isi };
          this.paketBatas = { ...this.paketBatas, [itemId]: json.lastDate || null };
          this.paketSlotSiap = { ...this.paketSlotSiap, [itemId]: true };
        } catch {
          this.paketSlotError = "Gagal memuat jadwal. Periksa koneksi Anda lalu coba lagi.";
        } finally {
          this.paketMemuat = false;
        }
      },
      pilihTanggalPaket(iso) { this.paketTanggal = iso; },
      pilihJamPaket(t) {
        const b = this.paketBaris[this.paketBuka];
        if (!b || !this.paketTanggal) return;
        b.date = this.paketTanggal; b.time = t;
        this.tutupBaris();
      },
      jamUntuk(i, iso) {
        const b = this.paketBaris[i];
        if (!b) return [];
        return P.jamBebas(this.bookable(iso, this.paketSlot[b.packageItemId + "|" + iso] || []), this.paketBaris, i, iso);
      },
      jadwalBaris(b) {
        if (!b.date || !b.time) return "Atur nanti";
        const d = this.rawDates.find((x) => x.iso === b.date);
        return (d ? d.full : b.date) + " · " + b.time + " WIB";
      },
      get paketTanggalList() {
        const i = this.paketBuka;
        if (i === null) return [];
        const b = this.paketBaris[i];
        const batas = this.paketBatas[b.packageItemId];
        return this.rawDates
          .filter((d) => !batas || d.iso <= batas)
          .map((d) => ({ ...d, bookable: this.paketSlotSiap[b.packageItemId] ? this.jamUntuk(i, d.iso).length > 0 : true }));
      },
      get paketJamList() {
        return this.paketBuka === null || !this.paketTanggal ? [] : this.jamUntuk(this.paketBuka, this.paketTanggal);
      },
      get paketRingkasan() { return P.ringkasan(this.paketBaris); },
      get paketMetode() {
        const p = this.paket;
        if (!p || !p.usd || !Array.isArray(p.paymentMethods) || !p.paymentMethods.length) return ["xendit"];
        return p.paymentMethods;
      },
      get paketPakaiUsd() { return !!this.paket && !!this.paket.usd && this.payMethod !== "xendit"; },
    };
    Object.defineProperties(app, Object.getOwnPropertyDescriptors(tambahan));

    Object.defineProperty(app, "valid", {
      configurable: true, enumerable: true,
      get() { return this.paket ? P.validPaket(this) : asli.valid.call(this); },
    });
    Object.defineProperty(app, "btnLabel", {
      configurable: true, enumerable: true,
      get() {
        if (!this.paket) return asli.btnLabel.call(this);
        if (this.step === 4) return "Lanjut ke Konfirmasi";
        if (this.step === 5) return "Bayar Sekarang ›";
        return "Lanjutkan ›";
      },
    });
    app.next = function () { return this.paket ? P.lanjutPaket(this, deps) : asli.next.call(this); };
    app.scanSlots = function (...args) { return this.paket ? undefined : asli.scanSlots.apply(this, args); };
    app.selectService = function (id) {
      this.paket = null; this.paketBaris = []; this.paketBuka = null;
      return asli.selectService.call(this, id);
    };
    app.pilihKartu = function (x) { return x && x.paket ? this.pilihPaket(x) : asli.pilihKartu.call(this, x); };
    app.reset = function () {
      this.paket = null; this.paketBaris = []; this.paketBuka = null; this.paketSlot = {}; this.paketSlotSiap = {};
      return asli.reset.call(this);
    };
    app.init = function () {
      const r = asli.init.call(this);
      this.muatPaket();
      return r;
    };
    app.choosePsy = async function (p) {
      await asli.choosePsy.call(this, p);
      this.paket = null; this.paketBaris = [];
      await this.muatPaket();
    };
    app.lepasPsikolog = function () {
      asli.lepasPsikolog.call(this);
      this.paketList = []; this.paket = null; this.paketBaris = []; this.paketSlot = {}; this.paketSlotSiap = {};
    };
    return app;
  };

  root.PaketSesi = P;
})(typeof window !== "undefined" ? window : globalThis);
```

- [ ] **Step 4: Jalankan, pastikan lolos**

Run: `node tests/js/paket-sesi.test.mjs && for f in tests/js/*.test.mjs; do node "$f" >/dev/null || echo "GAGAL $f"; done`
Expected: berkas baru `SEMUA LOLOS`; loop tidak mencetak `GAGAL`.

- [ ] **Step 5: Commit**

```bash
git add public/js/paket-sesi.js tests/js/paket-sesi.test.mjs
git commit -m "feat(paket-sesi): logika wizard paket untuk halaman booking

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 3: Grup Paket dan wizard paket di halaman booking

**Files:**
- Create:
  - `resources/views/booking/paket-layanan.blade.php`
  - `resources/views/booking/paket-jadwal.blade.php`
  - `resources/views/booking/paket-ringkasan.blade.php`
- Modify: `resources/views/booking.blade.php`
- Test: `tests/Feature/BookingPaketHalamanTest.php`

**Interfaces:**
- Consumes:
  - `window.PaketSesi.pasang` dan semua anggota mode paket (Task 2)
  - anggota `bookingApp()` yang sudah ada: `fmt`, `psy`, `goStepBack`, `name`, `waDigits`, `waFull`, `zonaBeda`, `payMethod`, `bukaKeterangan`, `keterangan`, `pilihDariKeterangan`
- Produces: markup langkah 0/1/4/5 untuk paket. Penanda yang dipakai tes:
  - `aria-label="Pilih paket"`
  - `x-show="step === 1 && paket"`, `x-show="step === 4 && paket"`, `x-show="step === 5 && paket"`
  - `aria-label="Pilih tanggal sesi paket"`, `aria-label="Pilih jam sesi paket"`
  - `return window.PaketSesi.pasang(app, {`

- [ ] **Step 1: Tulis tes yang gagal**

```php
<?php
// tests/Feature/BookingPaketHalamanTest.php

namespace Tests\Feature;

use Illuminate\Support\Facades\Http;
use Tests\TestCase;

// Halaman booking memuat mode paket (spec backend 2026-12-08 §3). Paket sendiri dimuat lewat
// AJAX setelah halaman tampil, jadi yang diperiksa di sini adalah skrip dan markupnya.
class BookingPaketHalamanTest extends TestCase
{
    private function halaman(): string
    {
        Http::fake([
            '*/api/v1/public/config' => Http::response(['minBookingNoticeMinutes' => 60, 'maxAdvanceDays' => 60], 200),
            '*/api/v1/public/professionals/*/services*' => Http::response(['data' => [
                ['id' => 488, 'name' => 'Konsultasi', 'price' => 500000, 'durationMinutes' => 60,
                    'clinicId' => 4, 'paymentMethods' => ['xendit'], 'usd' => null],
            ]], 200),
            '*/api/v1/public/practices' => Http::response(['data' => [['id' => 4, 'name' => 'Klinik Sehat']]], 200),
            '*/api/v1/public/professionals*' => Http::response(['items' => [['id' => 34, 'fullName' => 'Dianda Azani']]], 200),
        ]);

        return $this->get('/klinik-sehat')->assertOk()->getContent();
    }

    public function test_skrip_paket_dimuat_sebelum_komponen_booking_dan_dipasang(): void
    {
        $html = $this->halaman();

        $this->assertMatchesRegularExpression('#<script src="/js/paket-sesi\.js\?v=[0-9a-f]{8}"></script>\s*<script>#', $html);
        $this->assertStringContainsString('return window.PaketSesi.pasang(app, {', $html);
        $this->assertFileExists(public_path('js/paket-sesi.js'));
    }

    public function test_markup_wizard_paket_ada_di_setiap_langkahnya(): void
    {
        $html = $this->halaman();

        foreach ([
            'aria-label="Pilih paket"',
            'x-show="step === 1 && paket"',
            'x-show="step === 1 && !paket"',
            'x-show="step === 4 && paket"',
            'x-show="step === 4 && !paket"',
            'x-show="step === 5 && paket"',
            'x-show="step === 5 && !paket"',
            'aria-label="Pilih tanggal sesi paket"',
            'aria-label="Pilih jam sesi paket"',
            "'Pilih paket ini'",
        ] as $jejak) {
            $this->assertStringContainsString($jejak, $html, $jejak);
        }
    }

    public function test_kotak_layanan_kosong_tidak_menutupi_grup_paket(): void
    {
        $this->assertStringContainsString('x-show="servicesEmpty && paketList.length === 0"', $this->halaman());
    }

    public function test_tidak_ada_style_string_berpasangan_dengan_style_statis_di_partial_paket(): void
    {
        foreach (['paket-layanan', 'paket-jadwal', 'paket-ringkasan'] as $berkas) {
            $isi = file_get_contents(resource_path("views/booking/{$berkas}.blade.php"));
            // :style hanya boleh berupa objek ({ ... }) di sini.
            $this->assertDoesNotMatchRegularExpression('/:style="[^{"]/', $isi, $berkas);
        }
    }
}
```

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: PHPUnit dengan `--filter BookingPaketHalamanTest`
Expected: FAIL. Skrip paket dan penandanya belum ada di halaman.

- [ ] **Step 3: Tulis tiga partial**

```blade
{{-- resources/views/booking/paket-layanan.blade.php
     Grup Paket (paket sesi, spec backend 2026-12-08 §3). Muncul paling atas di langkah Pilih
     Layanan, hanya kalau psikolog punya paket aktif dan publik. Kartu paket memakai pola kartu
     layanan: grup radio yang terjangkau Tab, dan tombol Selengkapnya di luar kartunya. --}}
<div x-show="paketList.length > 0" class="svc-group" style="margin-bottom:22px">
  <div class="svc-group-title">Paket</div>
  <div class="grid-2col" role="radiogroup" aria-label="Pilih paket" style="display:grid;grid-template-columns:1fr 1fr;gap:14px">
    <template x-for="p in paketList" :key="p.key">
      <div class="svc-pilihan">
        <div class="svc-card" :class="{ sel: paketDipilih(p) }" @click="pilihPaket(p)"
             role="radio" tabindex="0" :aria-checked="paketDipilih(p) ? 'true' : 'false'"
             @keydown.enter.prevent="pilihPaket(p)" @keydown.space.prevent="pilihPaket(p)">
          <div style="flex:1;min-width:0">
            <div style="display:inline-block;font-size:11.5px;font-weight:700;background:#EBF3FF;color:#425FAD;padding:2px 9px;border-radius:99px"
                 x-text="'Paket · ' + p.totalSessions + ' sesi'"></div>
            <div style="font-size:16px;font-weight:700;color:#1E2236;overflow-wrap:anywhere;margin-top:6px" x-text="p.name"></div>
            <div class="svc-desc" x-text="isiPaket(p)"></div>
            <div style="display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;margin-top:10px">
              <div style="font-size:15px;font-weight:800;color:#425FAD" x-text="p.usd ? '$' + p.usd.price : (p.price > 0 ? fmt(p.price) : 'Gratis')"></div>
              <div x-show="p.savings > 0 && !p.usd" style="font-size:12.5px;color:#8A90A6;text-decoration:line-through" x-text="fmt(p.normalPrice)"></div>
            </div>
            <div x-show="p.savings > 0 && !p.usd" style="font-size:12.5px;color:#1B7F4B;font-weight:700;margin-top:3px" x-text="'Hemat ' + fmt(p.savings)"></div>
            <div x-show="p.validityDays" style="font-size:12px;color:#8A90A6;margin-top:3px" x-text="'Berlaku ' + p.validityDays + ' hari'"></div>
          </div>
          <div class="radio"><div class="radio-dot" x-show="paketDipilih(p)"></div></div>
        </div>
        <button type="button" class="svc-desc-lagi" @click="bukaKeterangan(p, $el)"
                :aria-label="'Selengkapnya: isi ' + p.name">Selengkapnya</button>
      </div>
    </template>
  </div>
</div>
```

```blade
{{-- resources/views/booking/paket-jadwal.blade.php
     Langkah Atur jadwal untuk paket (spec backend 2026-12-08 §3). Satu baris per sesi, bawaannya
     "Atur nanti". Kartu tanggal dan jam memakai kelas yang sama dengan langkah Jadwal biasa,
     tapi datanya dari slot paket, karena layanan paket boleh tidak publik. --}}
<div x-show="step === 1 && paket" class="anim-rtup" style="max-width:640px">
  <div style="font-size:13px;color:#6B7090;line-height:1.55;margin-bottom:14px">
    Atur jadwal sesi sekarang, atau biarkan <b>Atur nanti</b>. Tautan untuk menjadwalkan sisanya kami kirim ke email Anda setelah pembayaran.
  </div>
  <div x-show="zonaBeda" style="font-size:12px;color:#9A6B00;background:#FFF6E5;border-radius:10px;padding:8px 11px;margin-bottom:12px;line-height:1.5">Jam di bawah adalah waktu klinik (WIB, UTC+7) dan berbeda dengan jam perangkat Anda.</div>
  <template x-for="(b, i) in paketBaris" :key="b.kunci">
    <div style="border:1.5px solid #DDE1EC;border-radius:14px;padding:14px 16px;margin-bottom:10px;background:#fff">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
        <div style="min-width:0">
          <div style="font-size:14px;font-weight:700;color:#1E2236" x-text="labelBaris(b)"></div>
          <div style="font-size:12.5px;margin-top:2px" :style="b.date ? { color: '#1B7F4B' } : { color: '#8A90A6' }" x-text="jadwalBaris(b)"></div>
        </div>
        <div style="display:flex;gap:8px">
          <button type="button" x-show="b.date" @click="aturNanti(i)"
                  style="padding:8px 12px;border-radius:10px;border:1.5px solid #DDE1EC;background:#fff;color:#4A4F6B;font-size:12.5px;font-weight:600;cursor:pointer">Atur nanti</button>
          <button type="button" @click="paketBuka === i ? tutupBaris() : bukaBaris(i)"
                  style="padding:8px 12px;border-radius:10px;border:none;background:#425FAD;color:#fff;font-size:12.5px;font-weight:700;cursor:pointer"
                  x-text="paketBuka === i ? 'Tutup' : (b.date ? 'Ubah jadwal' : 'Pilih jadwal')"></button>
        </div>
      </div>
      <div x-show="paketBuka === i" style="margin-top:14px">
        <div x-show="paketMemuat" style="font-size:12px;color:#9BA0B8;margin-bottom:8px">Memeriksa ketersediaan…</div>
        <div x-show="paketSlotError" style="background:#FDECEC;color:#B3261E;font-size:12.5px;padding:10px 12px;border-radius:10px;margin-bottom:10px" x-text="paketSlotError"></div>
        <div class="date-strip" role="radiogroup" aria-label="Pilih tanggal sesi paket" style="display:flex;gap:10px;overflow-x:auto;padding-bottom:8px">
          <template x-for="d in paketTanggalList" :key="d.iso">
            <div class="date-card" :class="{ sel: d.iso === paketTanggal, off: !d.bookable }" @click="d.bookable && pilihTanggalPaket(d.iso)"
                 role="radio" :tabindex="d.bookable ? 0 : -1" :aria-checked="d.iso === paketTanggal ? 'true' : 'false'"
                 :aria-disabled="d.bookable ? 'false' : 'true'" :aria-label="d.full"
                 @keydown.enter.prevent="d.bookable && pilihTanggalPaket(d.iso)" @keydown.space.prevent="d.bookable && pilihTanggalPaket(d.iso)">
              <div style="font-size:12px;font-weight:600;opacity:.7" x-text="d.day"></div>
              <div style="font-size:20px;font-weight:700;margin:3px 0" x-text="d.num"></div>
              <div style="font-size:11px;opacity:.7" x-text="d.mon"></div>
            </div>
          </template>
        </div>
        <div x-show="paketTanggal && paketJamList.length === 0 && !paketMemuat" style="font-size:13px;color:#9BA0B8;margin-top:10px">Tidak ada jam tersisa di tanggal ini.</div>
        <div class="gr time-grid" role="radiogroup" aria-label="Pilih jam sesi paket" x-show="paketJamList.length > 0"
             style="grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:10px;margin-top:12px">
          <template x-for="t in paketJamList" :key="t">
            <div class="time-card" :class="{ sel: b.time === t && b.date === paketTanggal }" @click="pilihJamPaket(t)" x-text="t"
                 role="radio" tabindex="0" :aria-checked="b.time === t && b.date === paketTanggal ? 'true' : 'false'"
                 @keydown.enter.prevent="pilihJamPaket(t)" @keydown.space.prevent="pilihJamPaket(t)"></div>
          </template>
        </div>
      </div>
    </div>
  </template>
</div>
```

```blade
{{-- resources/views/booking/paket-ringkasan.blade.php
     Ringkasan (langkah 4) dan konfirmasi pembayaran (langkah 5) untuk paket. Spec backend
     2026-12-08 §3: ringkasan menyebut sesi terjadwal dan berapa sesi yang bisa dijadwalkan
     nanti lewat tautan di email. --}}
<div x-show="step === 4 && paket" class="anim-rtup grid-2col gr" style="grid-template-columns:1.4fr 1fr;gap:18px;align-items:start">
  <div style="background:#fff;border:1.5px solid #DDE1EC;border-radius:18px;padding:22px;display:flex;flex-direction:column;gap:16px">
    <div style="display:flex;align-items:center;gap:14px">
      <div class="avatar" :style="{ width: '46px', height: '46px', borderRadius: '13px', fontSize: '15px', background: psy.c }" x-text="psy.init"></div>
      <div style="flex:1"><div style="font-size:15.5px;font-weight:700;color:#1E2236" x-text="psy.name"></div><div style="font-size:12.5px;color:#6B7090;margin-top:2px" x-text="psy.spec"></div></div>
    </div>
    <div style="height:1px;background:#F0F2F8"></div>
    <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px">
      <div style="min-width:0">
        <div style="font-size:11.5px;color:#9BA0B8">Paket</div>
        <div style="font-size:14px;font-weight:600;color:#1E2236;margin-top:2px" x-text="paket ? paket.name : '—'"></div>
        <div style="font-size:12.5px;color:#6B7090;margin-top:2px" x-text="paket ? isiPaket(paket) : ''"></div>
      </div>
      <button @click="goStepBack(0)" style="font-size:12.5px;font-weight:600;color:#425FAD;background:none;border:none;cursor:pointer">Ubah</button>
    </div>
    <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px">
      <div style="min-width:0">
        <div style="font-size:11.5px;color:#9BA0B8">Jadwal</div>
        <template x-for="b in paketBaris" :key="b.kunci">
          <div style="font-size:13px;color:#1E2236;margin-top:3px"><span style="font-weight:600" x-text="labelBaris(b)"></span> — <span x-text="jadwalBaris(b)"></span></div>
        </template>
        <div x-show="paketRingkasan.nanti > 0" style="font-size:12.5px;color:#6B7090;margin-top:8px;line-height:1.5"
             x-text="paketRingkasan.nanti + ' sesi bisa dijadwalkan nanti lewat tautan yang kami kirim ke email Anda.'"></div>
      </div>
      <button @click="goStepBack(1)" style="font-size:12.5px;font-weight:600;color:#425FAD;background:none;border:none;cursor:pointer">Ubah</button>
    </div>
    <div style="display:flex;align-items:flex-start;justify-content:space-between">
      <div><div style="font-size:11.5px;color:#9BA0B8">Atas Nama</div><div style="font-size:14px;font-weight:600;color:#1E2236;margin-top:2px" x-text="name || '—'"></div><div style="font-size:12.5px;color:#6B7090;margin-top:1px" x-text="waDigits() ? waFull() : '—'"></div></div>
      <button @click="goStepBack(2)" style="font-size:12.5px;font-weight:600;color:#425FAD;background:none;border:none;cursor:pointer">Ubah</button>
    </div>
  </div>
  <div style="background:#F2F4FA;border:1.5px solid #DDE1EC;border-radius:18px;padding:22px;display:flex;flex-direction:column;gap:13px">
    <div style="font-size:13.5px;font-weight:700;color:#1E2236;margin-bottom:2px">Rincian Biaya</div>
    <div x-show="paket && paket.savings > 0" style="display:flex;justify-content:space-between;font-size:13.5px;color:#8A90A6"><span>Harga normal</span><span style="text-decoration:line-through" x-text="paket ? fmt(paket.normalPrice) : ''"></span></div>
    <div style="display:flex;justify-content:space-between;align-items:center"><span style="font-size:15px;font-weight:700;color:#1E2236">Harga paket</span><span style="font-size:21px;font-weight:800;color:#425FAD" x-text="paket ? fmt(paket.price) : ''"></span></div>
    <div x-show="paket && paket.savings > 0" style="font-size:12.5px;color:#1B7F4B;font-weight:700" x-text="paket ? 'Anda hemat ' + fmt(paket.savings) : ''"></div>
    <template x-if="paket && paket.usd">
      <div style="display:flex;justify-content:space-between;align-items:center"><span style="font-size:14px;font-weight:700;color:#1E2236">Total (USD)</span><span style="font-size:17px;font-weight:800;color:#425FAD" x-text="'$' + paket.usd.total"></span></div>
    </template>
    <div x-show="paket && paket.validityDays" style="font-size:12px;color:#6B7090;line-height:1.5" x-text="paket ? 'Semua sesi harus berlangsung dalam ' + paket.validityDays + ' hari sejak pembayaran.' : ''"></div>
    <div style="font-size:12px;color:#6B7090;line-height:1.5">Anda bisa membatalkan sesi sendiri sampai 24 jam sebelum sesi dimulai; setelah itu sesi dihitung terpakai.</div>
    <div x-show="psy.requiresApproval" style="font-size:12px;color:#7A5A00;background:#FFF6E5;border:1.5px solid #F3E2BE;border-radius:10px;padding:9px 11px;line-height:1.5">Setiap sesi perlu dikonfirmasi psikolog. Sesi yang tidak dapat diterima kembali ke kuota paket Anda.</div>
  </div>
</div>

<div x-show="step === 5 && paket" class="anim-rtup" style="max-width:540px;margin:0 auto;display:flex;flex-direction:column;gap:18px">
  <div x-show="paketMetode.length > 1">
    <div style="font-size:14px;font-weight:700;color:#1E2236;margin-bottom:8px">Metode Pembayaran</div>
    <div role="radiogroup" aria-label="Metode pembayaran paket" style="background:#fff;border:1.5px solid #DDE1EC;border-radius:16px;overflow:hidden">
      <template x-for="m in paketMetode" :key="m">
        <label style="display:flex;gap:12px;align-items:center;padding:14px 16px;cursor:pointer"
               :style="payMethod === m ? { background: '#F2F5FF', borderLeft: '4px solid #425FAD' } : { background: '#fff', borderLeft: '4px solid transparent' }">
          <input type="radio" name="payMethodPaket" :value="m" x-model="payMethod" style="accent-color:#425FAD;width:16px;height:16px">
          <span style="font-weight:700;color:#1E2A52;font-size:13px" x-text="{ xendit: 'Xendit (IDR)', paypal: 'PayPal (USD)', card: 'Debit / Credit Card (USD)' }[m]"></span>
        </label>
      </template>
    </div>
  </div>
  <div style="background:#1E2A52;border-radius:18px;padding:22px 24px;display:flex;flex-direction:column;gap:14px">
    <div style="font-size:13.5px;color:#AAB4DC;font-weight:700;letter-spacing:.02em">RINGKASAN PEMBAYARAN</div>
    <div style="display:flex;justify-content:space-between;gap:12px;font-size:13.5px;color:#D3DCFF">
      <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" x-text="paket ? paket.name : ''"></span>
      <span style="flex:none;font-weight:600" x-text="paketPakaiUsd ? '$' + paket.usd.price : (paket ? fmt(paket.price) : '')"></span>
    </div>
    <div x-show="paketPakaiUsd && paket && paket.usd && paket.usd.fee" style="display:flex;justify-content:space-between;gap:12px;font-size:13.5px;color:#D3DCFF">
      <span>International service fee</span><span x-text="paket && paket.usd ? '$' + paket.usd.fee : ''"></span>
    </div>
    <div style="height:1px;background:rgba(255,255,255,.14);margin-top:4px"></div>
    <div style="display:flex;justify-content:space-between;align-items:center;padding-top:2px">
      <span style="font-size:15px;font-weight:700;color:#fff">Total Tagihan</span>
      <span style="font-size:23px;font-weight:800;color:#fff" x-text="paketPakaiUsd ? '$' + paket.usd.total : (paket ? fmt(paket.price) : '')"></span>
    </div>
  </div>
  <div style="font-size:12px;color:#6B7090;line-height:1.55">Selesaikan pembayaran dalam 60 menit. Kalau tidak, paket dan jadwal yang Anda pilih dilepas otomatis.</div>
</div>
```

- [ ] **Step 4: Pasang di `booking.blade.php`**

Delapan penggantian persis di `resources/views/booking.blade.php`:

1. Muat skrip paket sebelum komponen. Ganti

   ```blade
   @push('head')
   <script>
   // Payload tenant dari resolveTenant server-side + logika wizard booking —
   ```

   dengan

   ```blade
   @push('head')
   <script src="/js/paket-sesi.js?v={{ substr(md5_file(public_path('js/paket-sesi.js')), 0, 8) }}"></script>
   <script>
   // Payload tenant dari resolveTenant server-side + logika wizard booking —
   ```

2. Ganti

   ```js
     return {
       tenant, ADMIN, STEPS, titles, subtitles, TONE,
   ```

   dengan

   ```js
     const app = {
       tenant, ADMIN, STEPS, titles, subtitles, TONE,
   ```

3. Ganti akhir komponen

   ```js
         } finally { this.paying = false; }
       },
     };
   };
   </script>
   ```

   dengan

   ```js
         } finally { this.paying = false; }
       },
     };
     // Paket sesi: grup Paket, wizard paket, dan pembeliannya ada di public/js/paket-sesi.js.
     return window.PaketSesi.pasang(app, {
       post,
       tenant,
       fetch: (url, opts) => fetch(url, opts),
       pindah: (url) => { window.location.href = url; },
     });
   };
   </script>
   ```

4. Pop-up keterangan: daftar isi paket, dan label tombol. Ganti

   ```blade
         <div class="ket-isi" x-text="keterangan ? keterangan.desc : ''"></div>
   ```

   dengan

   ```blade
         <div class="ket-isi" x-text="keterangan ? keterangan.desc : ''"></div>
         {{-- Paket: isinya di bawah keterangan. --}}
         <ul x-show="keterangan && keterangan.paket" style="margin:12px 0 0;padding-left:18px;font-size:13.5px;color:#4A4F6B;line-height:1.7">
           <template x-for="it in (keterangan && keterangan.paket ? keterangan.items : [])" :key="it.id">
             <li x-text="it.quantity + '× ' + it.name + ' (' + it.menit + ' menit)'"></li>
           </template>
         </ul>
   ```

   lalu ganti

   ```blade
           <button type="button" class="btn-next" @click="pilihDariKeterangan()">Pilih layanan ini</button>
   ```

   dengan

   ```blade
           <button type="button" class="btn-next" @click="pilihDariKeterangan()" x-text="keterangan && keterangan.paket ? 'Pilih paket ini' : 'Pilih layanan ini'"></button>
   ```

5. Grup Paket di langkah 0. Ganti baris

   ```blade
               <div x-show="servicesEmpty" style="padding:22px;border:1px solid #E6E9F2;border-radius:13px;background:#FBFCFE;text-align:center">
   ```

   dengan

   ```blade
               @include('booking.paket-layanan')
               <div x-show="servicesEmpty && paketList.length === 0" style="padding:22px;border:1px solid #E6E9F2;border-radius:13px;background:#FBFCFE;text-align:center">
   ```

6. Langkah 1. Ganti

   ```blade
             {{-- Langkah 1: jadwal --}}
             <div x-show="step === 1" class="anim-rtup">
   ```

   dengan

   ```blade
             @include('booking.paket-jadwal')

             {{-- Langkah 1: jadwal --}}
             <div x-show="step === 1 && !paket" class="anim-rtup">
   ```

7. Langkah 4. Ganti

   ```blade
             <div x-show="step === 4" class="anim-rtup grid-2col gr" style="grid-template-columns:1.4fr 1fr;gap:18px;align-items:start">
   ```

   dengan

   ```blade
             <div x-show="step === 4 && !paket" class="anim-rtup grid-2col gr" style="grid-template-columns:1.4fr 1fr;gap:18px;align-items:start">
   ```

8. Langkah 5. Ganti

   ```blade
             {{-- Langkah 5: pembayaran --}}
             <div x-show="step === 5" class="anim-rtup" style="max-width:540px;margin:0 auto;display:flex;flex-direction:column;gap:18px">
   ```

   dengan

   ```blade
             @include('booking.paket-ringkasan')

             {{-- Langkah 5: pembayaran --}}
             <div x-show="step === 5 && !paket" class="anim-rtup" style="max-width:540px;margin:0 auto;display:flex;flex-direction:column;gap:18px">
   ```

Setiap `old_string` di atas unik di berkas, dengan dua catatan:
- penggantian 2 memakai dua baris supaya unik, karena `return {` muncul tiga kali;
- kalau indentasinya berbeda dengan yang tertulis di sini, salin indentasi aslinya, bukan isinya.

- [ ] **Step 5: Jalankan, pastikan lolos**

Run: PHPUnit dengan `--filter "BookingPaketHalamanTest|BookingHalamanTest|StyleBindingTest"`, lalu seluruh `tests/Feature/Booking*`, lalu loop tes JS.
Expected: semua PASS (`StyleBindingTest` adalah penjaga `:style` yang sudah ada), dan loop JS tidak mencetak `GAGAL`.

- [ ] **Step 6: Commit**

```bash
git add resources/views/booking.blade.php resources/views/booking tests/Feature/BookingPaketHalamanTest.php
git commit -m "feat(paket-sesi): grup Paket dan wizard paket di halaman booking

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 4: Halaman kembali dari checkout paket

**Files:**
- Create: `resources/views/paket-kembali.blade.php`
- Modify: `app/Http/Controllers/PaketBookingController.php` (method `kembali`), `routes/web.php`
- Test: `tests/Feature/PaketKembaliTest.php`

**Interfaces:**
- Consumes:
  - `PaketApi::idDariToken()`, `PaketApi::status()` (Task 1)
  - backend `GET /api/v1/public/package-purchases/{id}/payment-status` → `{ status, purchaseStatus, scheduleToken, purchase }`
- Produces: `GET /book/paket/{success|cancel}?pt=<token>`, bernama `paket.kembali`, dengan tombol "Atur jadwal sesi" ke `/paket/<scheduleToken>`.

- [ ] **Step 1: Tulis tes yang gagal**

```php
<?php
// tests/Feature/PaketKembaliTest.php

namespace Tests\Feature;

use App\Services\PraktiquApi;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

// Pulang dari checkout paket (`${APP_PUBLIC_URL}/book/paket/{success,cancel}?pt=<token>`,
// dirakit backend). Statusnya ditanyakan ke backend; redirect gateway bukan bukti bayar.
class PaketKembaliTest extends TestCase
{
    private const PEMBELIAN = 'clpembelian000000000000001';

    // 43 karakter base64url — bentuk token tautan paket.
    private const TAUTAN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE';

    private function token(): string
    {
        return rtrim(strtr(base64_encode('pkg:'.self::PEMBELIAN), '+/', '-_'), '=').'.'.str_repeat('a', 43);
    }

    private function pembelian(array $over = []): array
    {
        return array_merge([
            'id' => self::PEMBELIAN, 'status' => 'active', 'packageName' => 'Paket Terapi 4 Sesi', 'professionalName' => 'Dianda Azani',
            'items' => [['id' => 'it1', 'serviceName' => 'Konseling', 'quantity' => 3, 'remaining' => 3]],
            'sessions' => [['appointmentId' => 950, 'status' => 'scheduled', 'date' => '2026-12-11', 'startTime' => '10:00', 'serviceName' => 'Tes Psikologi']],
        ], $over);
    }

    private function fakeStatus(array $data, int $status = 200): void
    {
        Http::fake(['*/api/v1/public/package-purchases/'.self::PEMBELIAN.'/payment-status' => Http::response($status === 200 ? ['data' => $data] : $data, $status)]);
    }

    public function test_token_asal_diarahkan_pulang_tanpa_bertanya_ke_backend(): void
    {
        Http::fake();

        $this->get('/book/paket/success?pt=bukan-token')->assertRedirect('/');

        Http::assertNothingSent();
    }

    public function test_pembelian_aktif_menampilkan_ringkasan_dan_tombol_tautan(): void
    {
        $this->fakeStatus([
            'status' => 'paid', 'purchaseStatus' => 'active', 'scheduleToken' => self::TAUTAN,
            'expectedAmount' => 1500000, 'chargedAmount' => 1500000, 'chargedCurrency' => 'IDR', 'purchase' => $this->pembelian(),
        ]);

        $this->withSession([PraktiquApi::TOKEN_KEY => 'tok-staf'])
            ->get('/book/paket/success?pt='.$this->token())
            ->assertOk()
            ->assertSee('Paket Anda sudah aktif')
            ->assertSee('Paket Terapi 4 Sesi')
            ->assertSee('Tes Psikologi')
            ->assertSee('3 sesi lagi bisa Anda jadwalkan')
            ->assertSee('href="/paket/'.self::TAUTAN.'"', false)
            ->assertDontSee('http-equiv="refresh"', false)
            ->assertHeader('X-Robots-Tag', 'noindex, nofollow');

        Http::assertSent(fn (Request $r) => ($r->header('X-Package-Token')[0] ?? null) === $this->token() && ! $r->hasHeader('Authorization'));
    }

    public function test_menunggu_pembayaran_memuat_ulang_sendiri_tanpa_tautan(): void
    {
        $this->fakeStatus([
            'status' => 'pending', 'purchaseStatus' => 'pending_payment', 'scheduleToken' => null,
            'expectedAmount' => 1500000, 'chargedAmount' => 1500000, 'chargedCurrency' => 'IDR', 'purchase' => $this->pembelian(['status' => 'pending_payment']),
        ]);

        $this->get('/book/paket/success?pt='.$this->token())
            ->assertOk()
            ->assertSee('Menunggu pembayaran')
            ->assertSee('http-equiv="refresh"', false)
            ->assertDontSee('Atur jadwal sesi');
    }

    public function test_pulang_lewat_batal_menjelaskan_batas_waktu(): void
    {
        $this->fakeStatus([
            'status' => 'pending', 'purchaseStatus' => 'pending_payment', 'scheduleToken' => null,
            'expectedAmount' => 1500000, 'chargedAmount' => 1500000, 'chargedCurrency' => 'IDR', 'purchase' => null,
        ]);

        $this->get('/book/paket/cancel?pt='.$this->token())->assertOk()->assertSee('Pembayaran belum selesai')->assertSee('60 menit');
    }

    public function test_pembayaran_gagal_menyuruh_pesan_ulang(): void
    {
        $this->fakeStatus([
            'status' => 'expired', 'purchaseStatus' => 'cancelled', 'scheduleToken' => null,
            'expectedAmount' => 1500000, 'chargedAmount' => 1500000, 'chargedCurrency' => 'IDR', 'purchase' => null,
        ]);

        $this->get('/book/paket/success?pt='.$this->token())->assertOk()->assertSee('Pembayaran tidak selesai');
    }

    public function test_belum_ada_pembayaran(): void
    {
        $this->fakeStatus(['status' => 404, 'code' => 'payment_not_found'], 404);

        $this->get('/book/paket/success?pt='.$this->token())->assertOk()->assertSee('Status belum diketahui');
    }
}
```

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: PHPUnit dengan `--filter PaketKembaliTest`
Expected: FAIL. Rute `/book/paket/*` belum ada (404).

- [ ] **Step 3: Tambah `kembali` dan rutenya**

Di `app/Http/Controllers/PaketBookingController.php`:
- Tambahkan `use Illuminate\Http\RedirectResponse;` dan `use Illuminate\Http\Response;` ke blok `use`.
- Tambahkan method ini setelah `bayar()`:

```php
    /**
     * Pulang dari checkout paket: `/book/paket/{success|cancel}?pt=<token pembayaran>`, rakitan
     * backend. Token yang bukan token paket diarahkan pulang tanpa satu panggilan pun.
     */
    public function kembali(Request $request, string $hasil): Response|RedirectResponse
    {
        $token = (string) $request->query('pt', '');
        $id = PaketApi::idDariToken($token);
        if ($id === null) {
            $slug = session('pq_last_tenant');

            return redirect($slug ? '/'.$slug : '/');
        }

        $status = $this->paket->status($id, $token);

        return response()->view('paket-kembali', [
            'hasil' => $hasil,
            'status' => $status,
            'paket' => is_array($status['purchase'] ?? null) ? $status['purchase'] : null,
            'tautan' => is_string($status['scheduleToken'] ?? null) && preg_match('/^[A-Za-z0-9_-]{43}$/', $status['scheduleToken'])
                ? '/paket/'.$status['scheduleToken']
                : null,
            'tenant' => session('pq_last_tenant'),
        ])->withHeaders(['X-Robots-Tag' => 'noindex, nofollow', 'Referrer-Policy' => 'no-referrer']);
    }
```

Di `routes/web.php`, ganti

```php
    ->name('booking.kembali');
```

dengan

```php
    ->name('booking.kembali');

// Jalan pulang dari checkout PAKET sesi. URL-nya dirakit backend
// (`${APP_PUBLIC_URL}/book/paket/{success,cancel}?pt=<token>`). Dua segmen, jadi tidak
// tertelan /{tenant}. NoStore: tokennya ada di URL.
Route::get('/book/paket/{hasil}', [PaketBookingController::class, 'kembali'])
    ->whereIn('hasil', ['success', 'cancel'])
    ->middleware(NoStore::class)
    ->name('paket.kembali');
```

- [ ] **Step 4: Tulis view**

```blade
@extends('layouts.base')
@section('title', 'Status Paket — PraktiQu')
@section('robots', 'noindex, nofollow')

{{-- Pulang dari checkout paket sesi. Statusnya ditanyakan ke backend saat halaman dibuka;
     redirect gateway tidak pernah dianggap bukti bayar. Selama pembayaran atau aktivasinya
     belum terlihat, halaman memuat ulang sendiri setiap 10 detik. --}}
@php
    $s = $status['status'] ?? null;
    $ps = $status['purchaseStatus'] ?? null;
    $aktif = in_array($ps, ['active', 'completed', 'expired'], true);
    [$judul, $isi] = match (true) {
        $aktif => ['Paket Anda sudah aktif', 'Pembayaran sudah kami terima. Rincian paket dan tautan penjadwalan juga kami kirim ke email Anda.'],
        $s === 'pending' && $hasil === 'cancel' => ['Pembayaran belum selesai', 'Anda kembali sebelum membayar. Selesaikan pembayaran dalam 60 menit sejak pesanan dibuat; setelah itu paket dan jadwalnya dilepas otomatis.'],
        $s === 'pending' => ['Menunggu pembayaran', 'Pembayaran belum kami terima. Halaman ini memeriksa ulang sendiri setiap 10 detik.'],
        $s === 'paid' => ['Pembayaran lunas', 'Pembayaran sudah kami terima, dan paket Anda sedang diaktifkan. Halaman ini memeriksa ulang sendiri.'],
        in_array($s, ['failed', 'expired', 'cancelled'], true) || $ps === 'cancelled' => ['Pembayaran tidak selesai', 'Pembayaran tidak diterima, jadi paket dan jadwal yang Anda pilih sudah dilepas. Silakan pesan ulang dari halaman klinik.'],
        default => ['Status belum diketahui', 'Kami belum bisa memastikan status pembayaran Anda. Muat ulang halaman ini sebentar lagi.'],
    };
    $menunggu = ! $aktif && in_array($s, ['pending', 'paid'], true);
    $terjadwal = array_values(array_filter($paket['sessions'] ?? [], fn ($x) => ($x['status'] ?? '') === 'scheduled' && ! empty($x['date'])));
    $sisa = array_sum(array_map(fn ($i) => (int) ($i['remaining'] ?? 0), $paket['items'] ?? []));
@endphp

@if ($menunggu)
    @push('head')
        <meta http-equiv="refresh" content="10">
    @endpush
@endif

@section('content')
<div style="min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px 16px;background:#F2F4FA">
  <div style="width:100%;max-width:480px;background:#fff;border:1.5px solid #DDE1EC;border-radius:18px;padding:28px 24px">
    <img src="/praktiqu-logo.png" alt="PraktiQu" style="height:26px;width:auto">
    <div style="font-size:22px;font-weight:800;color:#1E2236;margin-top:20px">{{ $judul }}</div>
    <div style="font-size:14px;color:#6B7090;margin-top:10px;line-height:1.6">{{ $isi }}</div>

    @if ($paket)
      <div style="margin-top:18px;padding-top:16px;border-top:1px solid #F0F2F8">
        <div style="font-size:15px;font-weight:700;color:#1E2236">{{ $paket['packageName'] ?? '' }}</div>
        @if (! empty($paket['professionalName']))
          <div style="font-size:13px;color:#6B7090;margin-top:2px">bersama {{ $paket['professionalName'] }}</div>
        @endif
        @if ($terjadwal)
          <div style="font-size:12.5px;color:#9BA0B8;margin-top:12px">Sesi terjadwal</div>
          <ul style="margin:6px 0 0;padding-left:18px;font-size:13.5px;color:#4A4F6B;line-height:1.7">
            @foreach ($terjadwal as $x)
              <li>{{ $x['serviceName'] ?? '' }} — {{ \Illuminate\Support\Carbon::parse($x['date'])->locale('id')->translatedFormat('l, j F Y') }}, {{ $x['startTime'] ?? '' }} WIB</li>
            @endforeach
          </ul>
        @endif
        @if ($aktif && $sisa > 0)
          <div style="font-size:13.5px;color:#4A4F6B;margin-top:12px">{{ $sisa }} sesi lagi bisa Anda jadwalkan kapan saja.</div>
        @endif
      </div>
    @endif

    @if ($aktif && $tautan)
      <a href="{{ $tautan }}" style="display:block;text-align:center;margin-top:22px;padding:13px 22px;border-radius:12px;background:#425FAD;color:#fff;font-size:14px;font-weight:700;text-decoration:none">Atur jadwal sesi</a>
    @elseif ($tenant)
      <a href="/{{ $tenant }}" style="display:block;text-align:center;margin-top:22px;padding:12px 22px;border-radius:12px;border:1.5px solid #DDE1EC;color:#425FAD;font-size:14px;font-weight:700;text-decoration:none">Kembali ke halaman klinik</a>
    @endif
  </div>
</div>
@endsection
```

- [ ] **Step 5: Jalankan, pastikan lolos**

Run: PHPUnit dengan `--filter "PaketKembaliTest|BookingPulangCheckoutTest"`
Expected: 6 tes `PaketKembaliTest` PASS, dan tes pulang-checkout lama tetap PASS.

- [ ] **Step 6: Commit**

```bash
git add app/Http/Controllers/PaketBookingController.php routes/web.php resources/views/paket-kembali.blade.php tests/Feature/PaketKembaliTest.php
git commit -m "feat(paket-sesi): halaman kembali dari checkout paket

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Halaman tautan `/paket/{token}`

**Files:**
- Create:
  - `app/Http/Controllers/PaketTautanController.php`
  - `resources/views/paket-tautan.blade.php`
- Modify:
  - `public/js/paket-sesi.js` (komponen `paketTautanApp`)
  - `routes/web.php`
- Test: `tests/Feature/PaketTautanTest.php`, `tests/js/paket-tautan.test.mjs`

**Interfaces:**
- Consumes:
  - `PaketApi::tautan()`, `slotTautan()`, `jadwalkan()`, `batalkan()` (Task 1)
  - `PurchaseView` backend (lihat Kontrak di rencana BE)
- Produces:
  - Rute:
    - `GET /paket/{token}`
    - `GET /paket/{token}/slot?purchaseItemId=&from=&to=` → `{ days, lastDate, live }`
    - `POST /paket/{token}/jadwal { purchaseItemId, date, startTime }` → `{ paket: PurchaseView, message }`, atau 424 `{ message, code }`
    - `POST /paket/{token}/sesi/{appointmentId}/batal` → `{ paket, message }`, atau 424 `{ message, code }`
  - Di `window.PaketSesi`:
    - `tanggalKlinik(n, sekarangMs)`, `tanggalPanjang(iso)`
    - `labelSesi(s)`, `labelStatus(st)`
    - `tautanApp(data, token, deps)`, dengan `deps = { fetch, csrf, now }`
  - `window.paketTautanApp(data, token)`

- [ ] **Step 1: Tulis tes PHP yang gagal**

```php
<?php
// tests/Feature/PaketTautanTest.php

namespace Tests\Feature;

use App\Services\PraktiquApi;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

// Tautan paket TANPA login (spec backend 2026-12-08 §4). Penerus tipis ke API by-token; semua
// panggilan tanpa bearer, dan halamannya noindex serta tidak disimpan cache.
class PaketTautanTest extends TestCase
{
    private const TAUTAN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE';

    private const ITEM = 'clpitem0000000000000000001';

    private function view(array $over = []): array
    {
        return array_merge([
            'id' => 'clpembelian000000000000001', 'status' => 'active', 'packageName' => 'Paket Terapi 4 Sesi',
            'professionalName' => 'Dianda Azani', 'clinicId' => 4, 'currency' => 'IDR', 'price' => 1500000, 'priceUsd' => null,
            'validityDays' => 90, 'purchasedAt' => '2026-12-08T03:00:00.000Z', 'expiresAt' => '2027-03-08T16:59:59.999Z',
            'lastDate' => '2027-02-06', 'canSchedule' => true, 'cancelCutoffHours' => 24,
            'items' => [['id' => self::ITEM, 'serviceName' => 'Konseling', 'durationMinutes' => 60, 'quantity' => 4, 'remaining' => 3, 'available' => true]],
            'sessions' => [],
        ], $over);
    }

    public function test_halaman_tautan_merender_paket_tanpa_bearer(): void
    {
        Http::fake(['*/api/v1/public/package-purchases/by-token/'.self::TAUTAN => Http::response(['data' => $this->view()])]);

        $this->withSession([PraktiquApi::TOKEN_KEY => 'tok-staf'])
            ->get('/paket/'.self::TAUTAN)
            ->assertOk()
            ->assertSee('Paket Terapi 4 Sesi')
            ->assertSee('paketTautanApp(window.PAKET_TAUTAN, window.PAKET_TOKEN)', false)
            ->assertSee('/js/paket-sesi.js?v=', false)
            ->assertHeader('X-Robots-Tag', 'noindex, nofollow');

        Http::assertSent(fn (Request $r) => ! $r->hasHeader('Authorization'));
    }

    public function test_tautan_tidak_dikenal_dijawab_404_yang_bisa_dibaca(): void
    {
        Http::fake(['*/by-token/*' => Http::response(['status' => 404, 'code' => 'purchase_not_found'], 404)]);

        $this->get('/paket/'.self::TAUTAN)->assertNotFound()->assertSee('Tautan paket tidak berlaku');
    }

    public function test_token_bukan_43_karakter_tidak_sampai_ke_backend(): void
    {
        Http::fake();

        $this->get('/paket/pendek')->assertNotFound();

        Http::assertNothingSent();
    }

    public function test_jadwalkan_meneruskan_isi_dan_mengembalikan_paket_baru(): void
    {
        Http::fake(['*/by-token/'.self::TAUTAN.'/sessions' => Http::response(['data' => $this->view(['items' => [['id' => self::ITEM, 'serviceName' => 'Konseling', 'durationMinutes' => 60, 'quantity' => 4, 'remaining' => 2, 'available' => true]]])], 201)]);

        $this->postJson('/paket/'.self::TAUTAN.'/jadwal', ['purchaseItemId' => self::ITEM, 'date' => '2026-12-11', 'startTime' => '10:00'])
            ->assertOk()
            ->assertJsonPath('paket.items.0.remaining', 2)
            ->assertJsonPath('message', 'Sesi dijadwalkan. Konfirmasinya kami kirim ke email Anda.');

        Http::assertSent(fn (Request $r) => json_decode($r->body(), true) === ['purchaseItemId' => self::ITEM, 'date' => '2026-12-11', 'startTime' => '10:00']);
    }

    public function test_kuota_habis_dijelaskan(): void
    {
        Http::fake(['*/sessions' => Http::response(['status' => 409, 'code' => 'quota_exhausted'], 409)]);

        $this->postJson('/paket/'.self::TAUTAN.'/jadwal', ['purchaseItemId' => self::ITEM, 'date' => '2026-12-11', 'startTime' => '10:00'])
            ->assertStatus(424)
            ->assertJsonPath('code', 'quota_exhausted')
            ->assertJsonPath('message', 'Kuota sesi untuk layanan ini sudah habis.');
    }

    public function test_batal_setelah_batas_waktu_menyuruh_menghubungi_klinik(): void
    {
        Http::fake(['*/sessions/950/cancel' => Http::response(['status' => 409, 'code' => 'past_cancel_cutoff'], 409)]);

        $this->postJson('/paket/'.self::TAUTAN.'/sesi/950/batal')
            ->assertStatus(424)
            ->assertJsonPath('message', 'Batas pembatalan sudah lewat (24 jam sebelum sesi). Hubungi klinik untuk mengubah jadwal.');
    }

    public function test_batal_berhasil(): void
    {
        Http::fake(['*/sessions/950/cancel' => Http::response(['data' => $this->view()])]);

        $this->postJson('/paket/'.self::TAUTAN.'/sesi/950/batal')
            ->assertOk()->assertJsonPath('message', 'Sesi dibatalkan, dan kuotanya kembali ke paket Anda.');
    }

    public function test_slot_tautan_dibentuk_per_tanggal(): void
    {
        Http::fake(['*/by-token/'.self::TAUTAN.'/slots*' => Http::response(['data' => [
            'purchaseItemId' => self::ITEM, 'lastDate' => '2027-02-06',
            'days' => [['date' => '2026-12-10', 'slots' => [['date' => '2026-12-10', 'startTime' => '09:00:00', 'endTime' => '10:00:00']]]],
        ]])]);

        $this->getJson('/paket/'.self::TAUTAN.'/slot?purchaseItemId='.self::ITEM.'&from=2026-12-09&to=2026-12-22')
            ->assertOk()->assertJsonPath('days.2026-12-10', ['09:00'])->assertJsonPath('live', true);
    }
}
```

- [ ] **Step 2: Tulis tes JS yang gagal**

```js
// tests/js/paket-tautan.test.mjs
// Halaman /paket/<token> pada berkas yang SEBENARNYA dilayani (public/js/paket-sesi.js).
// Spec backend 2026-12-08-paket-sesi-design.md §4.

import { readFileSync } from 'node:fs';
import { runInThisContext } from 'node:vm';

runInThisContext(readFileSync(new URL('../../public/js/paket-sesi.js', import.meta.url), 'utf8'));
const P = globalThis.PaketSesi;

let gagal = 0;
const cek = (nama, aktual, harap) => {
  const ok = JSON.stringify(aktual) === JSON.stringify(harap);
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${nama}${ok ? '' : `  dapat ${JSON.stringify(aktual)}, harap ${JSON.stringify(harap)}`}`);
  if (!ok) gagal++;
};

const TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE';
const view = (over = {}) => ({
  id: 'clpembelian000000000000001', status: 'active', packageName: 'Paket Terapi', professionalName: 'Dianda',
  expiresAt: '2027-03-08T16:59:59.999Z', lastDate: '2026-12-12', canSchedule: true, cancelCutoffHours: 24,
  items: [
    { id: 'it1', serviceName: 'Konseling', durationMinutes: 60, quantity: 3, remaining: 2, available: true },
    { id: 'it2', serviceName: 'Tes', durationMinutes: 90, quantity: 1, remaining: 0, available: true },
  ],
  sessions: [{ appointmentId: 950, purchaseItemId: 'it1', serviceName: 'Konseling', date: '2026-12-11', startTime: '10:00', status: 'scheduled', appointmentStatus: 'BOOKED', approval: null, cancellable: true }],
  ...over,
});

const sent = [];
const ok = (json) => ({ ok: true, status: 200, json: async () => json });
const deps = (jawab) => ({
  fetch: async (url, opt = {}) => {
    sent.push({ url, method: opt.method || 'GET', body: opt.body ? JSON.parse(opt.body) : null, headers: opt.headers || {} });
    return jawab(url, opt);
  },
  csrf: () => 'csrf-1',
  now: () => Date.parse('2026-12-09T03:00:00Z'), // 10:00 WIB
});

// ── label ──
cek('label sesi', [
  P.labelSesi({ status: 'consumed' }),
  P.labelSesi({ status: 'returned' }),
  P.labelSesi({ status: 'scheduled', appointmentStatus: 'PENDING', approval: { state: 'AWAITING' } }),
  P.labelSesi({ status: 'scheduled', appointmentStatus: 'BOOKED' }),
], ['Terpakai', 'Dibatalkan · kuota kembali', 'Menunggu konfirmasi psikolog', 'Terjadwal']);
cek('label status', [P.labelStatus('active'), P.labelStatus('expired'), P.labelStatus('completed')], ['Aktif', 'Kedaluwarsa', 'Selesai']);

// ── jadwalkan ──
const sesudah = view({ items: [{ id: 'it1', serviceName: 'Konseling', durationMinutes: 60, quantity: 3, remaining: 1, available: true }] });
const app = P.tautanApp(view(), TOKEN, deps((url) => (url.includes('/slot?')
  ? ok({ live: true, lastDate: '2026-12-12', days: { '2026-12-10': ['09:00'], '2026-12-11': [] } })
  : ok({ paket: sesudah, message: 'Sesi dijadwalkan. Konfirmasinya kami kirim ke email Anda.' }))));
cek('kartu tanggal mulai hari ini (WIB), dipotong lastDate', app.tanggalList.map((d) => d.iso), ['2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12']);
cek('hanya layanan dengan sisa kuota yang bisa dipilih', app.itemBisa.map((i) => i.id), ['it1']);
await app.pilihItem('it1');
await app.pilihItem('it1');
cek('slot dimuat sekali untuk seluruh kartu tanggal', sent.filter((s) => s.url.includes('/slot?')).map((s) => s.url), [`/paket/${TOKEN}/slot?purchaseItemId=it1&from=2026-12-09&to=2026-12-22`]);
cek('tanggal tanpa jam redup', app.tanggalList.map((d) => d.bookable), [false, true, false, false]);
app.pilihTanggal = '2026-12-10';
cek('jam pada tanggal itu', app.jamList, ['09:00']);
app.jam = '09:00';
await app.jadwalkan();
const kirim = sent[sent.length - 1];
cek('jadwalkan: POST dengan CSRF dan isinya', [kirim.url, kirim.method, kirim.body, kirim.headers['X-CSRF-TOKEN']],
  [`/paket/${TOKEN}/jadwal`, 'POST', { purchaseItemId: 'it1', date: '2026-12-10', startTime: '09:00' }, 'csrf-1']);
cek('tampilan diganti jawaban, pilihan dikosongkan', [app.paket.items[0].remaining, app.pesan, app.itemId, app.jam], [1, 'Sesi dijadwalkan. Konfirmasinya kami kirim ke email Anda.', null, null]);

// ── batal ──
app.mintaBatal(950);
await app.batal();
cek('batal: POST ke sesi itu', sent[sent.length - 1].url, `/paket/${TOKEN}/sesi/950/batal`);
cek('konfirmasi batal ditutup', app.batalId, null);

const b = P.tautanApp(view(), TOKEN, deps(() => ({
  ok: false, status: 424,
  json: async () => ({ message: 'Batas pembatalan sudah lewat (24 jam sebelum sesi). Hubungi klinik untuk mengubah jadwal.', code: 'past_cancel_cutoff' }),
})));
b.mintaBatal(950);
await b.batal();
cek('galat batal ditampilkan, paket tidak berubah', [b.galat, b.paket.sessions.length, b.batalId],
  ['Batas pembatalan sudah lewat (24 jam sebelum sesi). Hubungi klinik untuk mengubah jadwal.', 1, null]);

if (gagal) { console.log(`${gagal} GAGAL`); process.exit(1); }
console.log('SEMUA LOLOS');
```

- [ ] **Step 3: Jalankan keduanya, pastikan gagal**

Run: PHPUnit dengan `--filter PaketTautanTest`, lalu `node tests/js/paket-tautan.test.mjs`.
Expected: PHPUnit FAIL (rute belum ada). Tes JS FAIL dengan `P.labelSesi is not a function`.

- [ ] **Step 4: Tambah komponen tautan di `public/js/paket-sesi.js`**

Ganti baris penutup

```js
  root.PaketSesi = P;
})(typeof window !== "undefined" ? window : globalThis);
```

dengan:

```js
  // ── Halaman tautan /paket/<token> (spec §4) ──────────────────────────────

  const HARI = ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"];
  const BULAN = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
  const fmtWib = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" });

  /** `n` tanggal mulai hari ini menurut jam KLINIK (WIB), bukan jam perangkat. */
  P.tanggalKlinik = (n, sekarangMs) => {
    const [y, m, d0] = fmtWib.format(new Date(sekarangMs)).split("-").map(Number);
    const out = [];
    for (let i = 0; i < n; i++) {
      // Tengah hari UTC: jauh dari batas hari mana pun.
      const d = new Date(Date.UTC(y, m - 1, d0 + i, 12));
      out.push({
        iso: d.toISOString().slice(0, 10),
        day: HARI[d.getUTCDay()],
        num: String(d.getUTCDate()),
        mon: BULAN[d.getUTCMonth()],
        full: HARI[d.getUTCDay()] + ", " + d.getUTCDate() + " " + BULAN[d.getUTCMonth()],
      });
    }
    return out;
  };

  P.tanggalPanjang = (iso) => {
    if (!iso) return "";
    const d = new Date(iso.length === 10 ? iso + "T12:00:00Z" : iso);
    return d.toLocaleDateString("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Jakarta" });
  };

  P.labelSesi = (s) => {
    if (s.status === "consumed") return "Terpakai";
    if (s.status === "returned") return "Dibatalkan · kuota kembali";
    if (s.appointmentStatus === "PENDING" && s.approval && s.approval.state === "AWAITING") return "Menunggu konfirmasi psikolog";
    if (s.appointmentStatus === "PENDING") return "Menunggu konfirmasi";
    if (s.appointmentStatus === "CHECK_IN") return "Sedang berlangsung";
    return "Terjadwal";
  };

  P.labelStatus = (st) =>
    ({ active: "Aktif", expired: "Kedaluwarsa", completed: "Selesai", pending_payment: "Menunggu pembayaran", cancelled: "Dibatalkan" })[st] || st;

  P.tautanApp = (data, token, deps) => {
    const kirim = async (url, opt = {}) => {
      const res = await deps.fetch(url, {
        ...opt,
        headers: { Accept: "application/json", "Content-Type": "application/json", "X-CSRF-TOKEN": deps.csrf() },
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        const e = new Error((json && json.message) || "Permintaan gagal. Coba lagi sebentar lagi.");
        e.status = res.status; e.body = json;
        throw e;
      }
      return json;
    };

    return {
      paket: data,
      token,
      tanggal: P.tanggalKlinik(14, deps.now()),
      itemId: null, pilihTanggal: null, jam: null,
      slot: {}, slotSiap: {},
      memuat: false, mengirim: false,
      pesan: null, galat: null, batalId: null,
      labelSesi: P.labelSesi,
      labelStatus: P.labelStatus,
      tanggalPanjang: P.tanggalPanjang,
      get itemBisa() { return (this.paket.items || []).filter((i) => i.remaining > 0 && i.available); },
      get tanggalList() {
        const batas = this.paket.lastDate;
        const id = this.itemId;
        return this.tanggal
          .filter((d) => !batas || d.iso <= batas)
          .map((d) => ({ ...d, bookable: this.slotSiap[id] ? (this.slot[id + "|" + d.iso] || []).length > 0 : true }));
      },
      get jamList() { return this.itemId && this.pilihTanggal ? this.slot[this.itemId + "|" + this.pilihTanggal] || [] : []; },
      get sesiUrut() { return this.paket.sessions || []; },
      async pilihItem(id) {
        this.itemId = id; this.pilihTanggal = null; this.jam = null; this.galat = null;
        await this.muatSlot(id);
      },
      async muatSlot(id) {
        if (this.slotSiap[id]) return;
        const t = this.tanggal;
        this.memuat = true;
        try {
          const q = new URLSearchParams({ purchaseItemId: id, from: t[0].iso, to: t[t.length - 1].iso });
          const json = await kirim("/paket/" + this.token + "/slot?" + q.toString(), { method: "GET" });
          if (json.live === false) { this.galat = "Gagal memuat jadwal. Coba lagi sebentar."; return; }
          const isi = {};
          for (const [iso, times] of Object.entries(json.days || {})) isi[id + "|" + iso] = times;
          this.slot = { ...this.slot, ...isi };
          this.slotSiap = { ...this.slotSiap, [id]: true };
        } catch (e) {
          this.galat = e.message;
        } finally {
          this.memuat = false;
        }
      },
      async jadwalkan() {
        if (!this.itemId || !this.pilihTanggal || !this.jam || this.mengirim) return;
        this.mengirim = true; this.galat = null; this.pesan = null;
        try {
          const json = await kirim("/paket/" + this.token + "/jadwal", {
            method: "POST",
            body: JSON.stringify({ purchaseItemId: this.itemId, date: this.pilihTanggal, startTime: this.jam }),
          });
          this.paket = json.paket;
          this.pesan = json.message || "Sesi dijadwalkan.";
          this.itemId = null; this.pilihTanggal = null; this.jam = null; this.slot = {}; this.slotSiap = {};
        } catch (e) {
          this.galat = e.message;
          if (e.body && e.body.code === "slot_taken") {
            // Jam itu sudah diambil orang: buang cache layanan ini dan muat ulang.
            const id = this.itemId;
            this.slot = P.tanpaKunci(this.slot, id + "|" + this.pilihTanggal);
            this.slotSiap = P.tanpaKunci(this.slotSiap, id);
            this.jam = null;
            await this.muatSlot(id);
          }
        } finally {
          this.mengirim = false;
        }
      },
      mintaBatal(id) { this.batalId = id; this.galat = null; this.pesan = null; },
      async batal() {
        const id = this.batalId;
        if (!id || this.mengirim) return;
        this.mengirim = true;
        try {
          const json = await kirim("/paket/" + this.token + "/sesi/" + id + "/batal", { method: "POST", body: "{}" });
          this.paket = json.paket;
          this.pesan = json.message || "Sesi dibatalkan.";
          this.slot = {}; this.slotSiap = {};
        } catch (e) {
          this.galat = e.message;
        } finally {
          this.mengirim = false;
          this.batalId = null;
        }
      },
    };
  };

  root.PaketSesi = P;
  root.paketTautanApp = (data, token) => P.tautanApp(data, token, {
    fetch: (url, opt) => root.fetch(url, opt),
    csrf: () => {
      const m = root.document && root.document.querySelector('meta[name="csrf-token"]');
      return m ? m.content : "";
    },
    now: () => Date.now(),
  });
})(typeof window !== "undefined" ? window : globalThis);
```

- [ ] **Step 5: Tulis controller, rute, dan view**

```php
<?php

namespace App\Http\Controllers;

use App\Services\ApiException;
use App\Services\PaketApi;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;

// Tautan paket sesi TANPA login (spec backend 2026-12-08-paket-sesi-design.md §4): klien
// melihat kuota dan sesinya, menjadwalkan dari kuota, dan membatalkan sebelum batas waktu.
// Tokennya ditandatangani backend; backend juga yang memutuskan apakah ia masih berlaku.
class PaketTautanController extends Controller
{
    /** Header untuk halaman yang tokennya ada di URL. Cache-Control dari NoStore di rute. */
    private const HEADER = ['X-Robots-Tag' => 'noindex, nofollow', 'Referrer-Policy' => 'no-referrer'];

    public function __construct(private readonly PaketApi $paket) {}

    public function show(string $token): Response
    {
        $paket = null;
        $keadaan = 'ada';
        $status = 200;
        try {
            $paket = $this->paket->tautan($token);
            if ($paket === null) {
                [$keadaan, $status] = ['tidak-berlaku', 404];
            }
        } catch (ApiException $e) {
            [$keadaan, $status] = $e->status === 429 ? ['terlalu-sering', 429] : ['gagal', 503];
        }

        return response()
            ->view('paket-tautan', ['token' => $token, 'paket' => $paket, 'keadaan' => $keadaan], $status)
            ->withHeaders(self::HEADER);
    }

    public function slot(Request $request, string $token): JsonResponse
    {
        $data = $request->validate([
            'purchaseItemId' => ['required', 'regex:/^[a-z0-9]{10,40}$/'],
            'from' => 'required|date_format:Y-m-d',
            'to' => 'required|date_format:Y-m-d|after_or_equal:from',
        ]);

        return response()->json($this->paket->slotTautan($token, $data['purchaseItemId'], $data['from'], $data['to']));
    }

    public function jadwalkan(Request $request, string $token): JsonResponse
    {
        $data = $request->validate([
            'purchaseItemId' => ['required', 'regex:/^[a-z0-9]{10,40}$/'],
            'date' => 'required|date_format:Y-m-d',
            'startTime' => ['required', 'regex:/^\d{2}:\d{2}$/'],
        ]);

        try {
            $paket = $this->paket->jadwalkan($token, [
                'purchaseItemId' => $data['purchaseItemId'],
                'date' => $data['date'],
                'startTime' => $data['startTime'],
            ]);
        } catch (ApiException $e) {
            return $this->gagal($e);
        }

        return response()->json(['paket' => $paket, 'message' => 'Sesi dijadwalkan. Konfirmasinya kami kirim ke email Anda.']);
    }

    public function batalkan(string $token, string $appointmentId): JsonResponse
    {
        try {
            $paket = $this->paket->batalkan($token, $appointmentId);
        } catch (ApiException $e) {
            return $this->gagal($e);
        }

        return response()->json(['paket' => $paket, 'message' => 'Sesi dibatalkan, dan kuotanya kembali ke paket Anda.']);
    }

    private function gagal(ApiException $e): JsonResponse
    {
        $code = is_array($e->body) ? ($e->body['code'] ?? null) : null;
        logger()->warning("[paket] tautan gagal → {$e->status}", ['code' => $code]);

        $pesan = match (true) {
            $code === 'quota_exhausted' => 'Kuota sesi untuk layanan ini sudah habis.',
            $code === 'slot_taken' => 'Jam ini baru saja terisi. Pilih jam lain.',
            $code === 'booking_too_soon' => 'Jam ini terlalu dekat untuk dipesan online. Pilih jam yang lebih siang.',
            $code === 'beyond_validity' => 'Tanggal ini melewati masa berlaku paket.',
            $code === 'service_unavailable' => 'Layanan ini sedang tidak tersedia. Hubungi klinik.',
            $code === 'purchase_not_active' => 'Paket ini tidak bisa dijadwalkan lagi.',
            $code === 'past_cancel_cutoff' => 'Batas pembatalan sudah lewat (24 jam sebelum sesi). Hubungi klinik untuk mengubah jadwal.',
            $code === 'not_cancellable' => 'Sesi ini tidak bisa dibatalkan lagi. Hubungi klinik.',
            in_array($code, ['purchase_not_found', 'session_not_found'], true) || $e->status === 404 => 'Tautan paket ini tidak berlaku lagi.',
            $e->status === 429 => 'Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi.',
            default => 'Permintaan gagal. Coba lagi sebentar lagi.',
        };

        return response()->json(array_filter(['message' => $pesan, 'code' => $code]), self::UPSTREAM_REJECTED);
    }
}
```

Di `routes/web.php`:
- Tambahkan `use App\Http\Controllers\PaketTautanController;` setelah `use App\Http\Controllers\PaketBookingController;`.
- Sisipkan blok ini tepat sebelum baris `// Token CSRF segar untuk halaman yang dibiarkan terbuka lebih lama dari`:

```php
// Tautan paket sesi, TANPA login (spec backend 2026-12-08 §4). Tokennya 43 karakter base64url,
// dan dua segmen tidak tertelan /{tenant}. NoStore: tokennya di URL dan halamannya memuat
// jadwal klien.
Route::middleware([NoStore::class, 'throttle:60,1'])->group(function () {
    $token = '[A-Za-z0-9_-]{43}';
    Route::get('/paket/{token}', [PaketTautanController::class, 'show'])->where('token', $token)->name('paket.tautan');
    Route::get('/paket/{token}/slot', [PaketTautanController::class, 'slot'])->where('token', $token);
    Route::post('/paket/{token}/jadwal', [PaketTautanController::class, 'jadwalkan'])->where('token', $token);
    Route::post('/paket/{token}/sesi/{appointmentId}/batal', [PaketTautanController::class, 'batalkan'])
        ->where(['token' => $token, 'appointmentId' => '[1-9][0-9]{0,9}']);
});

```

```blade
@extends('layouts.base')
@section('title', 'Paket Anda — PraktiQu')
@section('robots', 'noindex, nofollow')

@php
    [$judulGagal, $isiGagal] = match ($keadaan) {
        'tidak-berlaku' => ['Tautan paket tidak berlaku', 'Tautan ini tidak dikenal, atau paketnya sudah dibatalkan. Periksa email konfirmasi paket Anda, atau hubungi klinik.'],
        'terlalu-sering' => ['Terlalu banyak permintaan', 'Tunggu sebentar, lalu muat ulang halaman ini.'],
        default => ['Halaman belum bisa dimuat', 'Sistem sedang sibuk. Muat ulang halaman ini sebentar lagi.'],
    };
@endphp

@push('head')
<script src="/js/paket-sesi.js?v={{ substr(md5_file(public_path('js/paket-sesi.js')), 0, 8) }}"></script>
@if ($paket)
<script>
  window.PAKET_TAUTAN = @json($paket);
  window.PAKET_TOKEN = @json($token);
</script>
@endif
@endpush

@section('content')
<div style="min-height:100vh;background:#F2F4FA;padding:24px 16px">
  <div style="max-width:640px;margin:0 auto">
    <img src="/praktiqu-logo.png" alt="PraktiQu" style="height:26px;width:auto">

    @if ($keadaan !== 'ada')
      <div style="background:#fff;border:1.5px solid #DDE1EC;border-radius:18px;padding:24px;margin-top:20px">
        <div style="font-size:20px;font-weight:800;color:#1E2236">{{ $judulGagal }}</div>
        <div style="font-size:14px;color:#6B7090;margin-top:10px;line-height:1.6">{{ $isiGagal }}</div>
      </div>
    @else
      <div x-data="paketTautanApp(window.PAKET_TAUTAN, window.PAKET_TOKEN)" x-cloak style="margin-top:20px;display:flex;flex-direction:column;gap:16px">
        {{-- Kepala: nama paket, psikolog, masa berlaku, status, dan sisa kuota per layanan. --}}
        <div style="background:#fff;border:1.5px solid #DDE1EC;border-radius:18px;padding:22px">
          <div style="display:flex;justify-content:space-between;gap:12px;align-items:flex-start">
            <div style="min-width:0">
              <div style="font-size:20px;font-weight:800;color:#1E2236;overflow-wrap:anywhere" x-text="paket.packageName"></div>
              <div x-show="paket.professionalName" style="font-size:13.5px;color:#6B7090;margin-top:3px" x-text="'bersama ' + paket.professionalName"></div>
            </div>
            <span style="flex:none;font-size:12px;font-weight:700;padding:3px 10px;border-radius:99px"
                  :style="paket.status === 'active' ? { background: '#EAF7EF', color: '#1B7F4B' } : { background: '#F2F3F7', color: '#5A5F7A' }"
                  x-text="labelStatus(paket.status)"></span>
          </div>
          <div x-show="paket.expiresAt" style="font-size:13px;color:#4A4F6B;margin-top:12px" x-text="'Berlaku sampai ' + tanggalPanjang(paket.expiresAt)"></div>
          <div style="margin-top:14px;display:flex;flex-direction:column;gap:6px">
            <template x-for="it in paket.items" :key="it.id">
              <div style="display:flex;justify-content:space-between;gap:12px;font-size:13.5px;color:#1E2236">
                <span x-text="it.serviceName + (it.available ? '' : ' (sedang tidak tersedia)')"></span>
                <span style="font-weight:700" x-text="'Sisa ' + it.remaining + ' dari ' + it.quantity"></span>
              </div>
            </template>
          </div>
        </div>

        <div x-show="pesan" style="background:#EAF7EF;color:#1B7F4B;font-size:13px;padding:11px 13px;border-radius:12px" x-text="pesan"></div>
        <div x-show="galat" style="background:#FDECEC;color:#B3261E;font-size:13px;padding:11px 13px;border-radius:12px" x-text="galat"></div>

        {{-- Sesi --}}
        <div style="background:#fff;border:1.5px solid #DDE1EC;border-radius:18px;padding:22px">
          <div style="font-size:15px;font-weight:700;color:#1E2236">Sesi Anda</div>
          <div x-show="sesiUrut.length === 0" style="font-size:13.5px;color:#9BA0B8;margin-top:8px">Belum ada sesi terjadwal.</div>
          <template x-for="s in sesiUrut" :key="s.appointmentId">
            <div style="display:flex;justify-content:space-between;gap:12px;align-items:center;padding:12px 0;border-top:1px solid #F0F2F8;margin-top:10px">
              <div style="min-width:0">
                <div style="font-size:14px;font-weight:600;color:#1E2236" x-text="s.serviceName"></div>
                <div style="font-size:12.5px;color:#6B7090;margin-top:2px" x-text="(s.date ? tanggalPanjang(s.date) : '—') + (s.startTime ? ', ' + s.startTime + ' WIB' : '')"></div>
                <div style="font-size:12px;color:#8A90A6;margin-top:2px" x-text="labelSesi(s)"></div>
              </div>
              <div style="flex:none">
                <button type="button" x-show="s.cancellable && batalId !== s.appointmentId" @click="mintaBatal(s.appointmentId)"
                        style="padding:8px 12px;border-radius:10px;border:1.5px solid #F3C4C0;background:#fff;color:#B3261E;font-size:12.5px;font-weight:600;cursor:pointer">Batalkan</button>
                <div x-show="batalId === s.appointmentId" style="display:flex;gap:6px">
                  <button type="button" @click="batalId = null"
                          style="padding:8px 12px;border-radius:10px;border:1.5px solid #DDE1EC;background:#fff;color:#4A4F6B;font-size:12.5px;font-weight:600;cursor:pointer">Tidak</button>
                  <button type="button" @click="batal()" :disabled="mengirim"
                          style="padding:8px 12px;border-radius:10px;border:none;background:#B3261E;color:#fff;font-size:12.5px;font-weight:700;cursor:pointer">Ya, batalkan</button>
                </div>
              </div>
            </div>
          </template>
          <div style="font-size:12px;color:#8A90A6;margin-top:12px;line-height:1.5"
               x-text="'Pembatalan bisa dilakukan sampai ' + paket.cancelCutoffHours + ' jam sebelum sesi dimulai, dan kuotanya kembali. Setelah itu, hubungi klinik.'"></div>
        </div>

        {{-- Jadwalkan sesi dari kuota --}}
        <div x-show="paket.canSchedule" style="background:#fff;border:1.5px solid #DDE1EC;border-radius:18px;padding:22px">
          <div style="font-size:15px;font-weight:700;color:#1E2236">Jadwalkan sesi</div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:12px" role="radiogroup" aria-label="Pilih layanan">
            <template x-for="it in itemBisa" :key="it.id">
              <button type="button" role="radio" :aria-checked="itemId === it.id ? 'true' : 'false'" @click="pilihItem(it.id)"
                      style="padding:9px 13px;border-radius:10px;font-size:13px;font-weight:600;cursor:pointer"
                      :style="itemId === it.id ? { background: '#425FAD', color: '#fff', border: '1.5px solid #425FAD' } : { background: '#fff', color: '#1E2236', border: '1.5px solid #DDE1EC' }"
                      x-text="it.serviceName + ' · ' + it.durationMinutes + ' menit'"></button>
            </template>
          </div>
          <div x-show="itemId" style="margin-top:14px">
            <div x-show="memuat" style="font-size:12px;color:#9BA0B8;margin-bottom:6px">Memeriksa ketersediaan…</div>
            <div style="display:flex;gap:10px;overflow-x:auto;padding-bottom:8px" role="radiogroup" aria-label="Pilih tanggal">
              <template x-for="d in tanggalList" :key="d.iso">
                <button type="button" role="radio" :aria-checked="pilihTanggal === d.iso ? 'true' : 'false'" :disabled="!d.bookable"
                        @click="pilihTanggal = d.iso; jam = null"
                        style="flex:none;width:64px;padding:8px 0;border-radius:12px;text-align:center;cursor:pointer"
                        :style="pilihTanggal === d.iso ? { background: '#425FAD', color: '#fff', border: '1.5px solid #425FAD' } : { background: '#fff', color: d.bookable ? '#1E2236' : '#C4C8D6', border: '1.5px solid #DDE1EC' }">
                  <div style="font-size:11.5px;opacity:.75" x-text="d.day"></div>
                  <div style="font-size:18px;font-weight:700" x-text="d.num"></div>
                  <div style="font-size:11px;opacity:.75" x-text="d.mon"></div>
                </button>
              </template>
            </div>
            <div x-show="pilihTanggal && jamList.length === 0 && !memuat" style="font-size:13px;color:#9BA0B8;margin-top:8px">Tidak ada jam tersedia di tanggal ini.</div>
            <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(88px,1fr));gap:8px;margin-top:10px" role="radiogroup" aria-label="Pilih jam">
              <template x-for="t in jamList" :key="t">
                <button type="button" role="radio" :aria-checked="jam === t ? 'true' : 'false'" @click="jam = t"
                        style="padding:9px 0;border-radius:10px;font-size:13.5px;font-weight:600;cursor:pointer"
                        :style="jam === t ? { background: '#425FAD', color: '#fff', border: '1.5px solid #425FAD' } : { background: '#fff', color: '#1E2236', border: '1.5px solid #DDE1EC' }"
                        x-text="t"></button>
              </template>
            </div>
            <div style="font-size:12px;color:#8A90A6;margin-top:8px">Jam adalah waktu klinik (WIB).</div>
            <button type="button" x-show="jam" @click="jadwalkan()" :disabled="mengirim"
                    style="margin-top:14px;width:100%;padding:13px;border-radius:12px;border:none;background:#425FAD;color:#fff;font-size:14px;font-weight:700;cursor:pointer"
                    x-text="mengirim ? 'Menyimpan…' : 'Konfirmasi jadwal'"></button>
          </div>
        </div>
        <div x-show="!paket.canSchedule" style="font-size:13px;color:#6B7090;text-align:center"
             x-text="paket.status === 'expired' ? 'Masa berlaku paket ini sudah habis, jadi tidak bisa dijadwalkan lagi.' : (paket.status === 'active' ? 'Tidak ada sisa sesi yang bisa dijadwalkan saat ini.' : 'Semua sesi paket ini sudah dipakai.')"></div>
      </div>
    @endif
  </div>
</div>
@endsection
```

- [ ] **Step 6: Jalankan, pastikan lolos**

Run: PHPUnit dengan `--filter "PaketTautanTest|StyleBindingTest"`, lalu `node tests/js/paket-tautan.test.mjs && node tests/js/paket-sesi.test.mjs`, lalu loop seluruh tes JS.
Expected: 8 tes `PaketTautanTest` PASS, kedua berkas JS `SEMUA LOLOS`, dan loop tidak mencetak `GAGAL`.

- [ ] **Step 7: Commit**

```bash
git add app/Http/Controllers/PaketTautanController.php resources/views/paket-tautan.blade.php public/js/paket-sesi.js routes/web.php tests/Feature/PaketTautanTest.php tests/js/paket-tautan.test.mjs
git commit -m "feat(paket-sesi): halaman tautan paket untuk menjadwalkan dan membatalkan sesi

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Gerbang FE dan smoke test di browser

**Files:** tidak ada berkas repo baru. Skrip smoke ditulis ke scratchpad (`$SP`) dan tidak di-commit.

**Interfaces:**
- Consumes: semua rute dan halaman Task 1–5.
- Produces: tangkapan layar alur beli → bayar → kembali → tautan → batal, di `$SP/out/`.

- [ ] **Step 1: Gerbang otomatis**

Jalankan seluruh PHPUnit dan loop tes JS (blok "Cara menjalankan tes").
Expected:
- PHPUnit: hanya 11 kegagalan baseline geo `.mmdb`;
- tes JS: tidak ada `GAGAL`.

- [ ] **Step 2: Siapkan salinan aplikasi dan backend tiruan**

Ikuti memori `fe-local-browser-smoke-test`: salinan aplikasi, `docker create` + `docker cp`, jaringan Docker sendiri, dan jangan `--network host`.

```bash
SP=/tmp/claude-1000/paket-smoke && mkdir -p "$SP/out"
rsync -a --exclude .git --exclude .superpowers --exclude storage/framework/testing /home/ahmad/projects/praktiqu-fe/paket-sesi-fase-2/ "$SP/app/"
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
# Backend tiruan untuk smoke test paket sesi. Berstatus: jadwalkan/batal mengubah tampilan.
import json
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse

PAKET = 'clpaket0000000000000000001'
ITEM_A = 'clitem00000000000000000001'
ITEM_B = 'clitem00000000000000000002'
PUR = 'clpembelian000000000000001'
PITEM = 'clpitem0000000000000000001'
TAUTAN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE'
TOKEN_BAYAR = 'cGtnOmNscGVtYmVsaWFuMDAwMDAwMDAwMDAwMDAx.' + 'a' * 43
DAYS = [{'date': d, 'slots': [{'date': d, 'startTime': '10:00:00', 'endTime': '11:00:00'},
                              {'date': d, 'startTime': '13:00:00', 'endTime': '14:00:00'}]}
        for d in ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-28', '2026-12-29']]
state = {'sessions': [{'appointmentId': 950, 'purchaseItemId': PITEM, 'serviceName': 'Konseling Individu', 'date': '2026-12-22',
                       'startTime': '10:00', 'status': 'scheduled', 'appointmentStatus': 'BOOKED', 'approval': None, 'cancellable': True}]}

def view():
    used = sum(1 for s in state['sessions'] if s['status'] != 'returned')
    return {'id': PUR, 'status': 'active', 'packageName': 'Paket Terapi 4 Sesi', 'professionalName': 'Dianda Azani', 'clinicId': 4,
            'currency': 'IDR', 'price': 1500000, 'priceUsd': None, 'validityDays': 90, 'purchasedAt': '2026-12-20T03:00:00.000Z',
            'expiresAt': '2027-03-20T16:59:59.999Z', 'lastDate': '2027-02-18', 'canSchedule': used < 4, 'cancelCutoffHours': 24,
            'items': [{'id': PITEM, 'serviceName': 'Konseling Individu', 'durationMinutes': 60, 'quantity': 4, 'remaining': 4 - used, 'available': True}],
            'sessions': state['sessions']}

PUBLIC_PACKAGE = {'id': PAKET, 'clinicId': 4, 'name': 'Paket Terapi 4 Sesi', 'description': 'Satu tes dan tiga konseling.',
                  'price': 1500000, 'priceUsd': None, 'normalPrice': 1575000, 'savings': 75000, 'validityDays': 90, 'totalSessions': 4,
                  'items': [{'id': ITEM_A, 'serviceId': 3001, 'name': 'Tes Psikologi', 'durationMinutes': 60, 'quantity': 1},
                            {'id': ITEM_B, 'serviceId': 3002, 'name': 'Konseling Individu', 'durationMinutes': 60, 'quantity': 3}],
                  'paymentMethods': ['xendit'], 'usd': None}

class H(BaseHTTPRequestHandler):
    def send(self, code, body):
        raw = json.dumps(body).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        p = urlparse(self.path).path
        if p == '/api/v1/public/config':
            return self.send(200, {'minBookingNoticeMinutes': 60, 'maxAdvanceDays': 60})
        if p == '/api/v1/public/practices':
            return self.send(200, {'data': [{'id': 4, 'name': 'Klinik Sehat'}]})
        if p == '/api/v1/public/professionals/34/services':
            return self.send(200, {'data': [{'id': 488, 'name': 'Konsultasi', 'price': 500000, 'durationMinutes': 60,
                                             'clinicId': 4, 'paymentMethods': ['xendit'], 'usd': None}]})
        if p == '/api/v1/public/professionals/34/packages':
            return self.send(200, {'data': [PUBLIC_PACKAGE]})
        if p.startswith('/api/v1/public/professionals'):
            return self.send(200, {'items': [{'id': 34, 'fullName': 'Dianda Azani'}]})
        if p == f'/api/v1/public/packages/{PAKET}/slots':
            return self.send(200, {'data': {'packageItemId': ITEM_B, 'lastDate': '2027-02-18', 'days': DAYS}})
        if p == f'/api/v1/public/package-purchases/{PUR}/payment-status':
            return self.send(200, {'data': {'status': 'paid', 'expectedAmount': 1500000, 'chargedAmount': 1500000, 'chargedCurrency': 'IDR',
                                            'purchaseStatus': 'active', 'scheduleToken': TAUTAN, 'purchase': view()}})
        if p == f'/api/v1/public/package-purchases/by-token/{TAUTAN}':
            return self.send(200, {'data': view()})
        if p == f'/api/v1/public/package-purchases/by-token/{TAUTAN}/slots':
            return self.send(200, {'data': {'purchaseItemId': PITEM, 'lastDate': '2027-02-18', 'days': DAYS}})
        return self.send(200, {'data': [], 'items': [], 'total': 0})

    def do_POST(self):
        p = urlparse(self.path).path
        length = int(self.headers.get('Content-Length') or 0)
        body = json.loads(self.rfile.read(length) or b'{}')
        if p == '/api/v1/public/package-purchases':
            return self.send(201, {'data': {**view(), 'status': 'pending_payment', 'paymentToken': TOKEN_BAYAR, 'paymentMethods': ['xendit'], 'usd': None}})
        if p == f'/api/v1/public/package-purchases/{PUR}/payment':
            return self.send(201, {'data': {'checkoutUrl': f'http://pq-fe:8765/book/paket/success?pt={TOKEN_BAYAR}', 'chargedAmount': 1500000, 'chargedCurrency': 'IDR'}})
        if p == f'/api/v1/public/package-purchases/by-token/{TAUTAN}/sessions':
            state['sessions'].append({'appointmentId': 951, 'purchaseItemId': PITEM, 'serviceName': 'Konseling Individu', 'date': body['date'],
                                      'startTime': body['startTime'], 'status': 'scheduled', 'appointmentStatus': 'BOOKED', 'approval': None, 'cancellable': True})
            return self.send(201, {'data': view()})
        if p.endswith('/cancel'):
            appt = int(p.split('/')[-2])
            for s in state['sessions']:
                if s['appointmentId'] == appt:
                    s.update({'status': 'returned', 'appointmentStatus': 'CANCELLED', 'cancellable': False})
            return self.send(200, {'data': view()})
        return self.send(404, {'status': 404, 'code': 'not_found'})

ThreadingHTTPServer(('0.0.0.0', 8766), H).serve_forever()
```

Tanggal stub (21–29 Des 2026) harus berada di dalam 14 kartu tanggal pada hari smoke test dijalankan. Kalau tidak, geser semua tanggal `DAYS` dan sesi awal ke depan.

- [ ] **Step 3: Jalankan stub dan FE di satu jaringan**

```bash
SP=/tmp/claude-1000/paket-smoke
docker network create pq-smoke 2>/dev/null || true
docker create --name pq-stub --network pq-smoke python:3.12-alpine python /stub.py
docker cp "$SP/stub.py" pq-stub:/stub.py
docker start pq-stub
docker create --name pq-fe --network pq-smoke -p 8765:8765 -w /app php:8.4-cli sh -c 'php artisan migrate --force && php artisan serve --host=0.0.0.0 --port=8765'
docker cp "$SP/app/." pq-fe:/app
docker start pq-fe && sleep 4 && curl -s -o /dev/null -w '%{http_code}\n' http://localhost:8765/klinik-sehat
```

Expected: `200`.

- [ ] **Step 4: Jalankan skrip Playwright**

Tulis `$SP/smoke.cjs`:

```js
// Alur paket sesi di browser sungguhan: pilih paket → atur 1 sesi → data diri → bayar →
// halaman kembali → tautan paket → jadwalkan → batalkan.
const { chromium } = require('/be/node_modules/playwright-core');

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const lanjut = () => page.click('.bk-foot-pad .btn-next');
  const jepret = async (nama) => { await page.waitForTimeout(300); await page.screenshot({ path: `/out/${nama}.png`, fullPage: true }); };

  await page.goto('http://pq-fe:8765/klinik-sehat');
  await page.click('text=Buat Janji Temu ›');
  await page.waitForSelector('[aria-label="Pilih paket"] .svc-card');
  await jepret('1-grup-paket');
  await page.click('[aria-label="Pilih paket"] .svc-card');
  await lanjut();
  await page.click('text=Pilih jadwal >> nth=1');
  await page.click('[aria-label="Pilih tanggal sesi paket"] .date-card:not(.off) >> nth=0');
  await page.click('[aria-label="Pilih jam sesi paket"] .time-card >> nth=0');
  await jepret('2-atur-jadwal');
  await lanjut();
  await page.fill('#bk-nama', 'Ada Lovelace');
  await page.fill('#bk-email', 'ada@contoh.test');
  await page.fill('#bk-wa', '81234567890');
  await lanjut();
  await lanjut();
  await jepret('3-ringkasan');
  await lanjut();
  await jepret('4-bayar');
  await lanjut();
  await page.waitForURL('**/book/paket/success**');
  await jepret('5-kembali');
  await page.click('text=Atur jadwal sesi');
  await page.waitForURL('**/paket/**');
  await page.click('[aria-label="Pilih layanan"] button >> nth=0');
  await page.click('[aria-label="Pilih tanggal"] button:not([disabled]) >> nth=0');
  await page.click('[aria-label="Pilih jam"] button >> nth=0');
  await page.click('text=Konfirmasi jadwal');
  await page.waitForSelector('text=Sesi dijadwalkan');
  await jepret('6-dijadwalkan');
  await page.click('text=Batalkan >> nth=0');
  await page.click('text=Ya, batalkan');
  await page.waitForSelector('text=Sesi dibatalkan');
  await jepret('7-dibatalkan');
  await browser.close();
  console.log('SMOKE OK');
})().catch((e) => { console.error(e); process.exit(1); });
```

```bash
SP=/tmp/claude-1000/paket-smoke
docker run --rm --network pq-smoke \
  -v /usr/bin/node:/usr/local/bin/node:ro \
  -v /home/ahmad/projects/nextjs-appointment-praktiqu:/be:ro \
  -v "$HOME/.cache/ms-playwright":/ms-playwright:ro -e PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
  -v "$SP":/work -v "$SP/out":/out \
  mcr.microsoft.com/playwright/python:v1.48.0-jammy node /work/smoke.cjs
```

Expected:
- keluarannya `SMOKE OK`;
- tujuh tangkapan layar ada di `$SP/out/`.

Periksa setiap gambar:
- `1-grup-paket`: kartu "Paket · 4 sesi" dengan harga coret dan "Hemat Rp75.000";
- `2-atur-jadwal`: baris yang dipilih bertanggal, baris lain "Atur nanti";
- `3-ringkasan`: "3 sesi bisa dijadwalkan nanti …";
- `5-kembali`: "Paket Anda sudah aktif" dan tombol "Atur jadwal sesi";
- `7-dibatalkan`: sesi berlabel "Dibatalkan · kuota kembali".

- [ ] **Step 5: Bereskan**

```bash
docker stop pq-fe pq-stub && docker rm pq-fe pq-stub && docker network rm pq-smoke
```

Tidak ada yang di-commit dari task ini. Laporkan hasil smoke (lulus/gagal, beserta tangkapan layar yang janggal) di deskripsi PR FE.

---

## Rilis fase 2 FE

1. Tunggu sampai BE fase 2 live: SQL fase 2, plugin 1.10.0, BE ter-merge dan ter-build, dan cron rekonsiliasi terpasang (rencana BE, bagian Rilis).
2. Push cabang `feat/paket-sesi-fase-2`, buka PR ke `main`, lalu merge.
3. Uji di produksi dengan satu paket uji yang **tidak publik dulu**. Setelah dinyalakan publik, lakukan satu pembelian kecil sungguhan: Xendit, satu sesi terjadwal, satu "Atur nanti". Periksa:
   - email konfirmasi paket diterima;
   - tautan membuka `/paket/<token>`;
   - menjadwalkan dan membatalkan sesi bekerja.
