# Paket Sesi — Fase 2 BE + plugin 1.10.0 (klien membeli dan menjadwalkan) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Klien bisa melihat paket di halaman booking, membeli paket dengan nol/sebagian/semua jadwal sesi, membayarnya, lalu menjadwalkan dan membatalkan sisa sesi lewat tautan `/paket/<token>`; kuota, persetujuan psikolog, refund, tagihan, dan laporan mengikuti aturan paket.

**Architecture:** Semua logika paket fase 2 tinggal di `src/services/packages/*` dan `src/repositories/package-purchases.repo.ts`. Penulisan sesi kuota memakai transaksi interaktif Prisma yang mengunci baris pembelian (`SELECT … FOR UPDATE`, READ COMMITTED). Janji KiviCare dibuat lewat plugin seperti booking publik. Pembayaran memakai `payment_orders` (`source = 'package'`) dan jalur webhook yang sudah ada, dengan cabang `package`. Jalur batal/tolak/check-out yang sudah ada memanggil satu kait `settlePackageSessionSafe`, dan rekonsiliasi per jam menangkap perubahan dari luar API. Plugin 1.10.0 menandai order paket dan menambah job batal-tak-dibayar untuk pembelian.

**Tech Stack:** Next.js 15, Prisma 5.22 (MySQL), zod 3.23, vitest. Plugin PHP 8 tanpa PHPUnit (skrip `check()`), dites di container `php:8.4-cli`. Repo `/home/ahmad/projects/nextjs-appointment-praktiqu`, cabang `feat/paket-sesi-fase-2` (sudah dibuat dari `origin/main` 8fba785).

**Spec:** `docs/superpowers/specs/2026-12-08-paket-sesi-design.md` §1 (sisa kuota, alokasi, kunci), §3 (API publik, pembelian, pembayaran, lunas, tidak dibayar, plugin 1.10.0), §4 (tautan, status kuota, kait settle, rekonsiliasi per jam, pengecualian refund, batas tanggal masa berlaku), §5 (hanya penjaga tagihan `paid_by_package` dan nilai laporan), §6, §7 Fase 2.

**Rencana pasangan:** `docs/superpowers/plans/2026-12-08-paket-sesi-fase-2-fe.md` memakai kontrak API di bagian "Kontrak API publik" di bawah. Nama field di sana adalah kontrak; jangan diubah tanpa mengubah rencana FE.

## Penyesuaian dari spec

1. **Batas hari booking klinik** belum ada di `main` (`feat/batas-hari-booking` belum di-merge). Batas tanggal memakai `MAX_ADVANCE_DAYS = 60` (angka yang sama dengan `maxAdvanceDays` di `/public/config`) dan masa berlaku, mana yang lebih awal.
2. **Pemeriksaan slot** memakai `generateSlots` (jam praktik, libur, janji lain, Google ter-cache, jeda) ditambah `isTooSoon` dan Google tanpa cache, bukan pembaca slot publik. Alasannya: pembaca publik memakai `publicOnly: true`, padahal layanan khusus paket boleh tidak publik. Tidak ada slot hold untuk paket.
3. **Idempotency pembelian** butuh kolom baru `booking_idempotency_keys.packagePurchaseId`. Kolom ini dibuat lewat SQL manual kedua, `prisma/manual/2026-12-09-paket-sesi-fase-2.sql`. Kunci paket diberi awalan `paket:`.
4. **Batal-tak-dibayar** butuh hook Action Scheduler baru `praktiqu_package_unpaid_cancel` (allow-list dan handler di plugin 1.10.0). Spec hanya menyebut perubahan di Payments.
5. **Status pembayaran** memakai `GET /api/v1/public/package-purchases/{id}/payment-status` dengan token di header `X-Package-Token`, bukan di query string, supaya token tidak masuk log URL.
6. **Basis URL tautan** memakai `getPublicAppUrl()` (`APP_PUBLIC_URL`, domain FE), sama seperti tautan persetujuan. `PRAKTIQU_SITE_URL` hanya ada di FE.
7. **Pengecualian refund** dibuat lewat parameter `refundOwed` di `claimDecision`, `cancelApproved`, dan `closeOnCancel`, bukan lewat pencarian di dalam store. Email klien untuk sesi paket yang menunggu atau ditolak psikolog tidak menjanjikan refund; isinya "sesi kembali ke kuota paket".
8. **Laporan** adalah `dashboard.service.ts` (pendapatan dari tagihan). Tagihan untuk janji paket dihitung lunas senilai `amount` sesinya. Untuk pembelian USD, nilai itu dikonversi ke rupiah secara proporsional (`amount × price ÷ priceUsd`).
9. **Halaman kembali dari checkout** memakai URL baru `/book/paket/{success|cancel}?pt=<token>`, bukan `/book/payment/*?appt=`.
10. **Layanan yang dipesan** memakai `serviceId` mapping saat ini, bukan salinan di item pembelian. Mengganti nama layanan memindahkan mapping ke baris katalog lain (memori `service-rename-strands-bookings`), dan salinan lama tidak akan lolos `generateSlots`. Salinan tetap dipakai untuk nama, durasi, dan harga.
11. **Uang masuk untuk pembelian yang sudah batal** mengisi `package_purchases.refundAmount` (harga penuh) dan menyurati admin klinik. Belum ada baris `session_approvals`, karena daftar refund paket baru dibuat di fase 3.
12. **Rekonsiliasi per jam** juga (a) mengonfirmasi ulang sesi PENDING milik pembelian `active` yang konfirmasinya gagal, dan (b) membatalkan pembelian `pending_payment` yang sudah lewat TTL. Poin (b) adalah cadangan, karena Action Scheduler pernah macet berminggu-minggu (memori `action-scheduler-dead-since-sep-5`).
13. **Order paket tanpa baris pajak.** Harga paket sudah final, dan alokasinya berjumlah tepat harga paket. Lihat Keputusan terbuka 2.

## Keputusan terbuka

1. **Token tautan dibuat deterministik.** Token = `base64url(HMAC-SHA256(AUTH_SECRET, "praktiqu-package-schedule.v1." + purchaseId))`: 32 byte, base64url, dan DB tetap hanya menyimpan sha256-nya. Keputusan "32 byte acak" tidak bisa dipenuhi bersama dua janji spec yang lain:
   - email lunas dikirim oleh proses webhook, yang tidak memegang token acak dari permintaan checkout;
   - halaman kembali menampilkan tombol ke `/paket/<token>`.
   Token acak juga tidak bisa dikirim ulang kalau email lunas gagal, sementara alat "kirim ulang tautan" baru ada di fase 3. **Default yang direkomendasikan dan dipakai di rencana ini:** token HMAC. Fase 3 ("kirim ulang tautan, yang lama tidak berlaku") perlu kolom versi atau beralih ke token acak yang langsung diemailkan.
   **Alternatif kalau user menolak:** token acak dibuat saat lunas, hanya dikirim lewat email, dan tombol di halaman kembali diganti teks "tautan sudah dikirim ke email Anda".
2. **Pajak pada order paket:** default **tanpa pajak**. Produksi tidak punya baris `wp_kc_tax` (memori `opsi-durasi-layanan`), dan alokasi per sesi harus berjumlah tepat harga paket.

## Global Constraints

- **Jangan pernah** menjalankan `prisma db push` atau `prisma migrate`. Kolom baru hanya lewat `prisma/manual/2026-12-09-paket-sesi-fase-2.sql`.
- Nama kolom tabel aplikasi camelCase (`packagePurchaseId`, `purchaseItemId`, …), sama seperti fase 1.
- `PACKAGE_CANCEL_CUTOFF_MINUTES = 1440` di `src/services/packages/policy.ts`. Klien boleh membatalkan hanya kalau sekarang < jam mulai − 1440 menit.
- **Alokasi:**
  - proporsional terhadap harga normal (`charges` mapping, atau `priceUsd` untuk pembelian USD), dihitung dengan `floor` dalam satuan terkecil (rupiah / sen);
  - seluruh sisa pembulatan ada di `allocatedLast` item terakhir, sehingga Σ nilai sesi = harga paket **persis**;
  - total harga normal 0 → dibagi rata per sesi.
- **Sisa kuota per item** = `quantity` − sesi `scheduled` − sesi `consumed`. Sesi `returned` tidak memakai kuota.
- Setiap penulisan sesi kuota lewat `recordSession` (transaksi berkunci). Janji KiviCare dibuat lewat plugin **sebelum** transaksi, dan dibatalkan lagi kalau transaksi menolak.
- **Persetujuan per sesi:** sesi paket dengan psikolog ber-approval ditahan (`holdForApproval`). Sesi yang ditolak → `returned`, **tanpa** refund. Pembelian tidak perlu disetujui.
- **Status janji** KiviCare: `CANCELLED = 0`, `BOOKED = 1`, `PENDING = 2`, `CHECK_OUT = 3`, `CHECK_IN = 4`. Penulisan status janji paket hanya di `src/services/packages/appointments.ts`, yang terdaftar di `tests/unit/approval/status-writers-invariant.test.ts`.
- **Pembelian tak dibayar** dibatalkan setelah `unpaidBookingTtlMinutes()` (default 60), sama dengan booking publik.
- Token pembayaran = `signAppointmentToken("pkg:" + purchaseId)`. Token tautan: lihat Keputusan terbuka 1. Hanya sha256 token tautan yang disimpan.
- Pesan galat untuk klien dalam bahasa Indonesia. Kode galat (`slot_taken`, `quota_exhausted`, `past_cancel_cutoff`, `paid_by_package`, …) adalah kontrak dengan FE.
- **Commit** diakhiri baris `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Push** hanya `git push origin feat/paket-sesi-fase-2:refs/heads/feat/paket-sesi-fase-2`. Jangan `git push` polos.

## Cara menjalankan tes

**BE, tes bermock:**

```bash
cd /home/ahmad/projects/nextjs-appointment-praktiqu && npx vitest run <berkas>
```

Baris stderr tentang MySQL 3306 dari global setup adalah derau lama, bukan kegagalan. Kalau keluaran tampak terfilter oleh proxy `rtk`, pakai `rtk proxy npx vitest ...`.

**BE, tes integrasi:** butuh MySQL uji di Docker, dengan SQL fase 1 sudah diterapkan. Terapkan SQL fase 2 sekali (Task 6):

```bash
docker start praktiqu-mysql
cd /home/ahmad/projects/nextjs-appointment-praktiqu
eval "$(node -e 'const u=new URL(require("fs").readFileSync(".env.test.local","utf8").match(/DATABASE_URL="([^"]+)"/)[1]);console.log("DBU="+JSON.stringify(decodeURIComponent(u.username))+" DBP="+JSON.stringify(decodeURIComponent(u.password)))')"
docker exec -i -e MYSQL_PWD="$DBP" praktiqu-mysql mysql -u"$DBU" wordpress-praktiqu-test < prisma/manual/2026-12-09-paket-sesi-fase-2.sql
```

Kalau SQL ini diterapkan untuk kedua kalinya, ia berhenti di galat "Duplicate column" pertama dan `ALTER` sesudahnya tidak jalan. Periksa tiap kolom (`SHOW COLUMNS`) dan jalankan hanya `ALTER` yang kolomnya belum ada.

**BE, gerbang:** `npx tsc --noEmit` harus 0 error (baseline 0), dan `npm run openapi:check` harus up to date.

**Plugin PHP** (tanpa PHP lokal; kredensial Docker WSL rusak, jadi `DOCKER_CONFIG` dibuat kosong):

```bash
cd /home/ahmad/projects/nextjs-appointment-praktiqu
export DOCKER_CONFIG="$(mktemp -d)" && echo '{}' > "$DOCKER_CONFIG/config.json"
tar cf - Wordpress-Plugin/praktiqu-endpoint | docker run --rm -i php:8.4-cli sh -c 'mkdir -p /src && tar xf - -C /src && cd /src/Wordpress-Plugin/praktiqu-endpoint && php <berkas-tes>'
```

## File Map

**BE — Create**
- Inti paket:
  - `src/services/packages/policy.ts`
  - `src/services/packages/allocation.ts`
  - `src/lib/public/package-token.ts`
  - `src/repositories/package-purchases.repo.ts`
  - `src/services/packages/session-hooks.ts`
- Jadwal, katalog, dan pembelian:
  - `src/services/packages/slots.ts`
  - `src/services/packages/public.service.ts`
  - `src/services/packages/appointments.ts`
  - `src/services/packages/unpaid.ts`
  - `src/services/packages/public-validation.ts`
  - `src/services/packages/view.ts`
  - `src/services/packages/purchase.service.ts`
- Lunas, tautan, dan rekonsiliasi:
  - `src/services/packages/emails.ts`
  - `src/services/packages/paid.service.ts`
  - `src/services/packages/link.service.ts`
  - `src/services/packages/reconcile.service.ts`
- `prisma/manual/2026-12-09-paket-sesi-fase-2.sql`
- Rute publik:
  - `src/app/api/v1/public/professionals/[id]/packages/route.ts`
  - `src/app/api/v1/public/packages/[id]/slots/route.ts`
  - `src/app/api/v1/public/package-purchases/errors.ts`
  - `src/app/api/v1/public/package-purchases/route.ts`
  - `src/app/api/v1/public/package-purchases/[id]/payment/route.ts`
  - `src/app/api/v1/public/package-purchases/[id]/payment-status/route.ts`
- Rute tautan:
  - `src/app/api/v1/public/package-purchases/by-token/[token]/route.ts`
  - `src/app/api/v1/public/package-purchases/by-token/[token]/slots/route.ts`
  - `src/app/api/v1/public/package-purchases/by-token/[token]/sessions/route.ts`
  - `src/app/api/v1/public/package-purchases/by-token/[token]/sessions/[appointmentId]/cancel/route.ts`
- `src/app/api/v1/internal/package-sessions/reconcile/route.ts`

**BE — Modify**
- Data dan helper bersama:
  - `prisma/schema.prisma`
  - `src/services/booking/booking-policy.ts`
  - `src/services/public/public-catalog.service.ts`
  - `src/services/packages/service.ts` (`export` pada `toViews`)
  - `src/services/packages/errors.ts`
- Persetujuan dan refund:
  - `src/services/approval/store.ts`
  - `src/services/approval/service.ts`
  - `src/services/approval/emails.ts`
  - `src/services/payments/refund-on-cancel.ts`
- Jalur batal dan booking publik:
  - `src/services/session/session.service.ts`
  - `src/services/public/public-booking.service.ts`
  - `src/services/public/booking-idempotency.service.ts`
- Pembayaran:
  - `src/services/payments/payment.service.ts`
  - `src/services/payments/payment-errors.ts`
  - `src/lib/wp-endpoint.ts`
  - `src/app/api/v1/sessions/payment-webhook/route.ts`
- Job:
  - `src/lib/jobs/client.ts`
  - `src/app/api/v1/webhooks/wordpress-jobs/route.ts`
- Laporan: `src/services/billing/dashboard.service.ts`
- OpenAPI:
  - `scripts/generate-openapi.ts`
  - `docs/api/openapi.yaml`
- Tes bersama:
  - `tests/helpers/id-blocks.ts`
  - `tests/unit/approval/status-writers-invariant.test.ts`

**Plugin — Modify**
- `Wordpress-Plugin/praktiqu-endpoint/praktiqu-endpoint.php` (1.10.0)
- `Wordpress-Plugin/praktiqu-endpoint/readme.txt`
- `Wordpress-Plugin/praktiqu-endpoint/includes/class-praktiqu-endpoint-payments.php`
- `Wordpress-Plugin/praktiqu-endpoint/includes/class-praktiqu-endpoint-jobs.php`

**Tests — Create**
- Unit:
  - `tests/unit/packages/policy.test.ts`
  - `tests/unit/packages/allocation.test.ts`
  - `tests/unit/packages/package-token.test.ts`
  - `tests/unit/packages/session-hooks.test.ts`
  - `tests/unit/packages/refund-exclusion.test.ts`
  - `tests/unit/packages/appointments.test.ts`
  - `tests/unit/packages/emails.test.ts`
- Service bermock:
  - `tests/services/packages-public.test.ts`
  - `tests/services/packages-unpaid.test.ts`
  - `tests/services/packages-purchase.service.test.ts`
  - `tests/services/packages-paid.service.test.ts`
  - `tests/services/packages-link.service.test.ts`
  - `tests/services/packages-reconcile.test.ts`
- Pembayaran:
  - `tests/payments/package-payment.test.ts`
  - `tests/payments/package-bill-guard.test.ts`
- Integrasi: `tests/integration/packages/fase-2.test.ts`
- Plugin:
  - `Wordpress-Plugin/praktiqu-endpoint/tests/test-payments-package-webhook.php`
  - `Wordpress-Plugin/praktiqu-endpoint/tests/test-jobs-package-unpaid.php`

**Tests — Modify:** `tests/unit/approval/service.test.ts`, `Wordpress-Plugin/praktiqu-endpoint/tests/test-payments-create-order.php`. Task 3 juga menambahkan satu blok `vi.mock` ke tes-tes yang sudah ada.

## Kontrak API publik (dipakai rencana FE)

Semua jawaban sukses dibungkus `{ "data": … }`. Galat memakai RFC 7807 dengan `code`.

| Metode & path | Badan / query | Jawaban `data` | Galat penting |
|---|---|---|---|
| `GET /api/v1/public/professionals/{id}/packages?clinicId=` | — | `PublicPackage[]` | 404 `professional_not_found` |
| `GET /api/v1/public/packages/{id}/slots?packageItemId=&from=&to=` | rentang ≤ 31 hari | `{ packageItemId, lastDate, days: [{ date, slots: [{ date, startTime, endTime }] }] }` | 404 `package_not_found`, 400 `invalid_range` |
| `POST /api/v1/public/package-purchases` (`Idempotency-Key` opsional) | `{ packageId, clinicId, clientName, clientEmail, clientMobile, notes?, locale?, sessions: [{ packageItemId, date, startTime }] }` | `PurchaseCreated` (201; 200 saat replay) | 404 `package_not_found`; 409 `slot_taken`/`booking_too_soon` + `{ packageItemId, date, startTime }`; 422 `beyond_validity` + sama; 422 `validation_failed` (`errors`); 409 `email_conflict`, `booking_in_progress`; 422 `idempotency_key_reused`; 503 `upstream_write_failed`/`upstream_misconfigured`/`service_unavailable` |
| `POST /api/v1/public/package-purchases/{id}/payment` | `{ token, method }` | `{ checkoutUrl, chargedAmount, chargedCurrency }` (201) | 400 `invalid_token`, 404 `purchase_not_found`, 409 `purchase_not_pending`, 409 `payment_already_initiated`, galat pembayaran yang sama dengan `/public/payments` |
| `GET /api/v1/public/package-purchases/{id}/payment-status` header `X-Package-Token` | — | `{ status, expectedAmount, chargedAmount, chargedCurrency, purchaseStatus, scheduleToken, purchase: PurchaseView \| null }` | 400 `invalid_token`, 404 `payment_not_found` |
| `GET /api/v1/public/package-purchases/by-token/{token}` | — | `PurchaseView` | 404 `purchase_not_found` |
| `GET …/by-token/{token}/slots?purchaseItemId=&from=&to=` | rentang ≤ 31 hari | `{ purchaseItemId, lastDate, days }` | 404 |
| `POST …/by-token/{token}/sessions` | `{ purchaseItemId, date, startTime }` | `PurchaseView` (201) | 409 `quota_exhausted`, `slot_taken`, `booking_too_soon`, `purchase_not_active`; 422 `beyond_validity`, `service_unavailable` |
| `POST …/by-token/{token}/sessions/{appointmentId}/cancel` | — | `PurchaseView` | 409 `past_cancel_cutoff`, `not_cancellable`; 404 `session_not_found` |

```ts
type PublicPackage = {
  id: string; clinicId: number; name: string; description: string | null;
  price: number; priceUsd: string | null; normalPrice: number; savings: number;
  validityDays: number | null; totalSessions: number;
  items: { id: string; serviceId: number; name: string; durationMinutes: number; quantity: number }[];
  paymentMethods: ('xendit' | 'paypal' | 'card')[]; usd: { price: string; taxes: { name: string; amount: string }[]; fee: string | null; total: string } | null;
};
type PurchaseView = {
  id: string; status: 'pending_payment' | 'active' | 'completed' | 'expired' | 'cancelled';
  packageName: string; professionalName: string; clinicId: number; currency: 'IDR' | 'USD';
  price: number; priceUsd: string | null; validityDays: number | null;
  purchasedAt: string | null; expiresAt: string | null; lastDate: string | null; canSchedule: boolean; cancelCutoffHours: number;
  items: { id: string; serviceName: string; durationMinutes: number; quantity: number; remaining: number; available: boolean }[];
  sessions: { appointmentId: number; purchaseItemId: string; serviceName: string; date: string | null; startTime: string | null;
    status: 'scheduled' | 'consumed' | 'returned'; appointmentStatus: 'CANCELLED' | 'BOOKED' | 'PENDING' | 'CHECK_OUT' | 'CHECK_IN' | null;
    approval: { state: string; requestedAt: string; decidedAt: string | null; refundStatus: string; isOverdue: boolean } | null; cancellable: boolean }[];
};
type PurchaseCreated = PurchaseView & { paymentToken: string; paymentMethods: ('xendit' | 'paypal' | 'card')[]; usd: PublicPackage['usd'] };
```

`returnUrl` checkout paket: `${APP_PUBLIC_URL}/book/paket/success?pt=<paymentToken>`; `cancelUrl`: `…/book/paket/cancel?pt=<paymentToken>`. URL tautan di email: `${APP_PUBLIC_URL}/paket/<scheduleToken>` (token 43 karakter `[A-Za-z0-9_-]`).

---

### Task 1: Kebijakan, alokasi, dan harga pembelian (fungsi murni)

**Files:**
- Create: `src/services/packages/policy.ts`, `src/services/packages/allocation.ts`
- Modify: `src/services/booking/booking-policy.ts`, `src/services/public/public-catalog.service.ts:684-690`
- Test: `tests/unit/packages/policy.test.ts`, `tests/unit/packages/allocation.test.ts`

**Interfaces:**
- Consumes: `minutesUntil`, `localDate`, `addDaysTo` (booking-policy); `buildUtcDateTime`, `DEFAULT_TIMEZONE` (`@/lib/time`); `chargesToIdr` (`./pricing`); `idrFromUsd` (`@/repositories/wp/usd-price-marker`); `ClinicPaymentSettings`.
- Produces:
  - `MAX_ADVANCE_DAYS = 60` (booking-policy)
  - `PACKAGE_CANCEL_CUTOFF_MINUTES = 1440`
  - `isBeforeCancelCutoff(date: string, startTime: string, at: Date, timeZone?: string): boolean`
  - `validityLastDate(from: Date, validityDays: number | null, timeZone?: string): string | null`
  - `expiresAtFor(purchasedAt: Date, validityDays: number | null, timeZone?: string): Date | null`
  - `lastSchedulableDate(now: Date, validityLast: string | null, timeZone?: string): string`
  - `allocate(totalMinor: number, items: AllocationInput[]): AllocationRow[]`
  - `toMinor(amount, currency): number`, `fromMinor(minor, currency): Prisma.Decimal`
  - `sessionAmount(item, isLastItem: boolean, usedAfterInsert: number): Prisma.Decimal`
  - `purchasePricing(pkg: PricingPackage, mappings: Map<string, PricingMapping>, settings: ClinicPaymentSettings): PurchasePricing`
  - `DEFAULT_SESSION_MINUTES = 30`
  - tipe `PurchaseCurrency = 'IDR' | 'USD'`, `PurchaseItemSnapshot`

- [ ] **Step 1: Tulis tes kebijakan yang gagal**

```ts
// tests/unit/packages/policy.test.ts
/**
 * Batas waktu pembatalan, masa berlaku, dan batas tanggal penjadwalan paket.
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §1, §4
 */
import { describe, expect, it } from 'vitest';
import {
  PACKAGE_CANCEL_CUTOFF_MINUTES,
  expiresAtFor,
  isBeforeCancelCutoff,
  lastSchedulableDate,
  validityLastDate,
} from '@/services/packages/policy';
import { MAX_ADVANCE_DAYS } from '@/services/booking/booking-policy';

describe('isBeforeCancelCutoff', () => {
  it('batasnya 24 jam, satu konstanta', () => {
    expect(PACKAGE_CANCEL_CUTOFF_MINUTES).toBe(1440);
  });
  it('lebih dari 24 jam sebelum mulai: boleh', () => {
    expect(isBeforeCancelCutoff('2026-12-10', '10:00:00', new Date('2026-12-09T09:59:00+07:00'))).toBe(true);
  });
  it('tepat 24 jam sebelum mulai: sudah lewat batas', () => {
    expect(isBeforeCancelCutoff('2026-12-10', '10:00:00', new Date('2026-12-09T10:00:00+07:00'))).toBe(false);
  });
  it('kurang dari 24 jam: lewat batas', () => {
    expect(isBeforeCancelCutoff('2026-12-10', '10:00', new Date('2026-12-09T10:01:00+07:00'))).toBe(false);
  });
});

describe('masa berlaku', () => {
  it('hari terakhir = tanggal lokal klinik saat lunas + masa berlaku', () => {
    // 20:00Z = 03:00 WIB tanggal 9.
    expect(validityLastDate(new Date('2026-12-08T20:00:00Z'), 90)).toBe('2027-03-09');
  });
  it('tanpa masa berlaku: null', () => {
    expect(validityLastDate(new Date('2026-12-08T20:00:00Z'), null)).toBeNull();
    expect(expiresAtFor(new Date('2026-12-08T20:00:00Z'), null)).toBeNull();
  });
  it('expiresAt = akhir hari terakhir, zona klinik', () => {
    expect(expiresAtFor(new Date('2026-12-08T03:00:00Z'), 1)!.toISOString()).toBe('2026-12-09T16:59:59.999Z');
  });
});

describe('lastSchedulableDate', () => {
  const now = new Date('2026-12-08T03:00:00Z'); // 10:00 WIB
  it('batas pemesanan publik 60 hari menang atas masa berlaku yang lebih panjang', () => {
    expect(MAX_ADVANCE_DAYS).toBe(60);
    expect(lastSchedulableDate(now, '2027-03-08')).toBe('2027-02-06');
  });
  it('masa berlaku yang lebih pendek menang', () => {
    expect(lastSchedulableDate(now, '2026-12-20')).toBe('2026-12-20');
  });
  it('tanpa masa berlaku: batas pemesanan publik', () => {
    expect(lastSchedulableDate(now, null)).toBe('2027-02-06');
  });
});
```

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `npx vitest run tests/unit/packages/policy.test.ts`
Expected: FAIL, "Failed to resolve import '@/services/packages/policy'".

- [ ] **Step 3: Tambah `MAX_ADVANCE_DAYS` dan tulis `policy.ts`**

Di `src/services/booking/booking-policy.ts`, tambahkan tepat setelah baris `export const MIN_BOOKING_NOTICE_MINUTES = 60;`:

```ts

/**
 * Seberapa jauh ke depan halaman booking publik menawarkan tanggal. Dulu angka 60 ini
 * tertulis langsung di getPublicBookingConfig; paket sesi (spec 2026-12-08) memakainya
 * sebagai batas tanggal penjadwalan, jadi ia menjadi satu konstanta.
 */
export const MAX_ADVANCE_DAYS = 60;
```

Di `src/services/public/public-catalog.service.ts`:
- Pada blok impor `@/services/booking/booking-policy`, ganti `  MIN_BOOKING_NOTICE_MINUTES,` dengan dua baris berikut:

  ```ts
    MAX_ADVANCE_DAYS,
    MIN_BOOKING_NOTICE_MINUTES,
  ```

- Di `getPublicBookingConfig`, ganti `    maxAdvanceDays: 60,` dengan `    maxAdvanceDays: MAX_ADVANCE_DAYS,`.

```ts
// src/services/packages/policy.ts
/**
 * Aturan waktu paket sesi. Murni: tanpa I/O, jam klinik lewat Intl (booking-policy).
 *
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §1, §4
 */
import { DEFAULT_TIMEZONE, buildUtcDateTime } from '@/lib/time';
import { MAX_ADVANCE_DAYS, addDaysTo, localDate, minutesUntil } from '@/services/booking/booking-policy';

/**
 * Batas waktu pembatalan sesi paket oleh klien: 24 jam sebelum jam mulai. Sebelum batas
 * ini kuota kembali; sesudahnya (atau tidak datang) kuota terpakai.
 */
export const PACKAGE_CANCEL_CUTOFF_MINUTES = 1440;

/** True selama `at` masih lebih awal dari jam mulai − batas waktu. */
export function isBeforeCancelCutoff(
  date: string,
  startTime: string,
  at: Date,
  timeZone: string = DEFAULT_TIMEZONE,
): boolean {
  return minutesUntil(date, startTime, at, timeZone) > PACKAGE_CANCEL_CUTOFF_MINUTES;
}

/** Hari terakhir sesi boleh berlangsung: tanggal lokal `from` + masa berlaku. null = tanpa batas. */
export function validityLastDate(
  from: Date,
  validityDays: number | null,
  timeZone: string = DEFAULT_TIMEZONE,
): string | null {
  if (validityDays === null || validityDays === undefined) return null;
  return addDaysTo(localDate(from, timeZone), validityDays);
}

/** `expires_at`: akhir hari terakhir masa berlaku (23:59:59.999 waktu klinik), atau null. */
export function expiresAtFor(
  purchasedAt: Date,
  validityDays: number | null,
  timeZone: string = DEFAULT_TIMEZONE,
): Date | null {
  const last = validityLastDate(purchasedAt, validityDays, timeZone);
  if (last === null) return null;
  return new Date(buildUtcDateTime(addDaysTo(last, 1), 0, timeZone).getTime() - 1);
}

/** Tanggal terakhir yang boleh dijadwalkan: batas pemesanan publik atau masa berlaku, yang lebih awal. */
export function lastSchedulableDate(
  now: Date,
  validityLast: string | null,
  timeZone: string = DEFAULT_TIMEZONE,
): string {
  const horizon = addDaysTo(localDate(now, timeZone), MAX_ADVANCE_DAYS);
  return validityLast !== null && validityLast < horizon ? validityLast : horizon;
}
```

- [ ] **Step 4: Jalankan, pastikan lolos**

Run: `npx vitest run tests/unit/packages/policy.test.ts`
Expected: PASS (9 tes).

- [ ] **Step 5: Tulis tes alokasi yang gagal**

```ts
// tests/unit/packages/allocation.test.ts
/**
 * Alokasi harga paket ke tiap sesi: proporsional, sisa pembulatan di sesi terakhir.
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §1 "Sisa kuota dan alokasi"
 */
import { describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import { allocate, fromMinor, purchasePricing, sessionAmount, toMinor, type PricingMapping } from '@/services/packages/allocation';
import { idrFromUsd } from '@/repositories/wp/usd-price-marker';
import { notInternational, type ClinicPaymentSettings } from '@/services/payments/intl-pricing';

const intl: ClinicPaymentSettings = {
  clinicId: 4,
  international: true,
  methods: ['xendit', 'paypal', 'card'],
  rate: new Prisma.Decimal(16000),
  markupPercent: new Prisma.Decimal(0),
  fixedFeeIdr: new Prisma.Decimal(0),
  source: { fxRate: 'clinic', markupPercent: 'default', fixedFeeIdr: 'default' },
  problems: [],
};

const sum = (rows: { allocatedMinor: number; allocatedLastMinor: number }[], qty: number[]) =>
  rows.reduce((s, r, i) => s + r.allocatedMinor * (qty[i] - 1) + (i === rows.length - 1 ? r.allocatedLastMinor : r.allocatedMinor), 0);

describe('allocate', () => {
  it('contoh spec: 1× Tes Rp300.000 + 3× Konseling Rp425.000, paket Rp1.500.000', () => {
    const rows = allocate(1_500_000, [
      { quantity: 1, normalMinor: 300_000 },
      { quantity: 3, normalMinor: 425_000 },
    ]);
    expect(rows).toEqual([
      { allocatedMinor: 285_714, allocatedLastMinor: 285_714 },
      { allocatedMinor: 404_761, allocatedLastMinor: 404_764 },
    ]);
    expect(sum(rows, [1, 3])).toBe(1_500_000);
  });

  it('semua layanan gratis: dibagi rata, sisa di sesi terakhir', () => {
    const rows = allocate(1000, [
      { quantity: 1, normalMinor: 0 },
      { quantity: 2, normalMinor: 0 },
    ]);
    expect(rows).toEqual([
      { allocatedMinor: 333, allocatedLastMinor: 333 },
      { allocatedMinor: 333, allocatedLastMinor: 334 },
    ]);
  });

  it('angka besar tidak kehilangan presisi (BigInt)', () => {
    const rows = allocate(99_000_000, [{ quantity: 20, normalMinor: 90_000_000 }]);
    expect(rows[0].allocatedMinor * 19 + rows[0].allocatedLastMinor).toBe(99_000_000);
  });
});

describe('satuan uang', () => {
  it('USD dalam sen, IDR dalam rupiah', () => {
    expect(toMinor('23.68', 'USD')).toBe(2368);
    expect(toMinor(new Prisma.Decimal('404761'), 'IDR')).toBe(404761);
    expect(fromMinor(2370, 'USD').toFixed(2)).toBe('23.70');
    expect(fromMinor(404764, 'IDR').toFixed(0)).toBe('404764');
  });
});

describe('sessionAmount', () => {
  const item = { quantity: 3, allocatedAmount: new Prisma.Decimal(404761), allocatedLast: new Prisma.Decimal(404764) };
  it('sesi ke-quantity dari item terakhir menanggung sisa pembulatan', () => {
    expect(sessionAmount(item, true, 3).toFixed(0)).toBe('404764');
    expect(sessionAmount(item, true, 2).toFixed(0)).toBe('404761');
  });
  it('item yang bukan terakhir selalu allocatedAmount', () => {
    expect(sessionAmount(item, false, 3).toFixed(0)).toBe('404761');
  });
});

const mapping = (id: number, charges: string, priceUsd: string | null, duration = 60): PricingMapping => ({
  id: BigInt(id), serviceId: BigInt(id + 1000), name: `Layanan ${id}`, durationMinutes: duration, charges, priceUsd,
});

describe('purchasePricing', () => {
  const items = [
    { mappingId: 1n, quantity: 1, sortOrder: 0 },
    { mappingId: 2n, quantity: 3, sortOrder: 1 },
  ];

  it('klinik biasa: rupiah, salinan nama/durasi/harga normal', () => {
    const p = purchasePricing(
      { price: 1_500_000, priceUsd: null, items },
      new Map([['1', mapping(1, '300000', null, 90)], ['2', mapping(2, '425000', null)]]),
      notInternational(4),
    );
    expect(p.currency).toBe('IDR');
    expect(p.price).toBe(1_500_000);
    expect(p.priceUsd).toBeNull();
    expect(p.items.map((i) => [i.serviceName, i.durationMinutes, i.quantity, i.normalPrice.toFixed(0), i.allocatedAmount.toFixed(0), i.allocatedLast.toFixed(0), i.sortOrder])).toEqual([
      ['Layanan 1', 90, 1, '300000', '285714', '285714', 0],
      ['Layanan 2', 60, 3, '425000', '404761', '404764', 1],
    ]);
  });

  it('klinik internasional berkurs, harga dolar: alokasi dalam sen dari harga dolar layanan', () => {
    const p = purchasePricing(
      { price: 1_440_000, priceUsd: new Prisma.Decimal('90.00'), items },
      new Map([['1', mapping(1, '320000', '20.00')], ['2', mapping(2, '400000', '25.00')]]),
      intl,
    );
    expect(p.currency).toBe('USD');
    expect(p.priceUsd!.toFixed(2)).toBe('90.00');
    expect(p.price).toBe(idrFromUsd(new Prisma.Decimal('90.00'), new Prisma.Decimal(16000)));
    expect(p.items.map((i) => [i.allocatedAmount.toFixed(2), i.allocatedLast.toFixed(2)])).toEqual([
      ['18.94', '18.94'],
      ['23.68', '23.70'],
    ]);
  });

  it('harga dolar tapi klinik tidak lagi internasional: kembali ke rupiah', () => {
    const p = purchasePricing(
      { price: 1_440_000, priceUsd: new Prisma.Decimal('90.00'), items },
      new Map([['1', mapping(1, '320000', '20.00')], ['2', mapping(2, '400000', '25.00')]]),
      notInternational(4),
    );
    expect(p.currency).toBe('IDR');
    expect(p.price).toBe(1_440_000);
    expect(p.priceUsd).toBeNull();
  });
});
```

- [ ] **Step 6: Jalankan, pastikan gagal**

Run: `npx vitest run tests/unit/packages/allocation.test.ts`
Expected: FAIL, "Failed to resolve import '@/services/packages/allocation'".

- [ ] **Step 7: Tulis `allocation.ts`**

```ts
// src/services/packages/allocation.ts
/**
 * Harga paket dibagi ke tiap sesi (spec 2026-12-08 §1). Murni.
 *
 * Nilai per sesi = floor(harga normal × harga paket ÷ total harga normal), dalam satuan
 * terkecil (rupiah, atau sen untuk pembelian USD). Seluruh sisa pembulatan ditaruh di
 * `allocatedLast` item terakhir, supaya jumlah semua sesi PERSIS harga paket. BigInt,
 * karena harga × harga rupiah melewati Number.MAX_SAFE_INTEGER.
 */
import { Prisma } from '@prisma/client';
import { idrFromUsd } from '@/repositories/wp/usd-price-marker';
import type { ClinicPaymentSettings } from '@/services/payments/intl-pricing';
import { chargesToIdr } from './pricing';

export type PurchaseCurrency = 'IDR' | 'USD';
export type AllocationInput = { quantity: number; normalMinor: number };
export type AllocationRow = { allocatedMinor: number; allocatedLastMinor: number };

/** Durasi bila mapping tidak menyebutnya — sama dengan booking publik. */
export const DEFAULT_SESSION_MINUTES = 30;

export function allocate(totalMinor: number, items: AllocationInput[]): AllocationRow[] {
  if (items.length === 0) return [];
  const total = BigInt(totalMinor);
  const sessions = BigInt(items.reduce((s, i) => s + i.quantity, 0));
  const sumNormal = items.reduce((s, i) => s + BigInt(i.normalMinor) * BigInt(i.quantity), BigInt(0));
  const per = items.map((i) => (sumNormal === BigInt(0) ? total / sessions : (BigInt(i.normalMinor) * total) / sumNormal));
  const used = per.reduce((s, p, idx) => s + p * BigInt(items[idx].quantity), BigInt(0));
  const rest = total - used;
  return per.map((p, idx) => ({
    allocatedMinor: Number(p),
    allocatedLastMinor: Number(idx === items.length - 1 ? p + rest : p),
  }));
}

export function toMinor(amount: Prisma.Decimal | number | string, currency: PurchaseCurrency): number {
  const d = new Prisma.Decimal(amount);
  return (currency === 'USD' ? d.mul(100) : d).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP).toNumber();
}

export function fromMinor(minor: number, currency: PurchaseCurrency): Prisma.Decimal {
  return currency === 'USD' ? new Prisma.Decimal(minor).div(100) : new Prisma.Decimal(minor);
}

/** Nilai sesi yang baru dicatat. `usedAfterInsert` = sesi tak-returned item ini SETELAH sesi ini masuk. */
export function sessionAmount(
  item: { quantity: number; allocatedAmount: Prisma.Decimal; allocatedLast: Prisma.Decimal },
  isLastItem: boolean,
  usedAfterInsert: number,
): Prisma.Decimal {
  return isLastItem && usedAfterInsert === item.quantity ? item.allocatedLast : item.allocatedAmount;
}

export type PricingMapping = {
  id: bigint;
  serviceId: bigint;
  name: string;
  durationMinutes: number | null;
  charges: string | null;
  priceUsd: string | null;
};

export type PricingPackage = {
  price: number;
  priceUsd: Prisma.Decimal | null;
  items: { mappingId: bigint; quantity: number; sortOrder: number }[];
};

export type PurchaseItemSnapshot = {
  mappingId: bigint;
  serviceId: bigint;
  serviceName: string;
  durationMinutes: number;
  quantity: number;
  normalPrice: Prisma.Decimal;
  allocatedAmount: Prisma.Decimal;
  allocatedLast: Prisma.Decimal;
  sortOrder: number;
};

export type PurchasePricing = {
  currency: PurchaseCurrency;
  /** Rupiah yang ditagih (diturunkan dari dolar untuk pembelian USD). */
  price: number;
  priceUsd: Prisma.Decimal | null;
  items: PurchaseItemSnapshot[];
};

/**
 * Salinan harga untuk satu pembelian. Dolar hanya kalau paketnya berharga dolar DAN klinik
 * masih internasional berkurs; selain itu rupiah dari harga paket yang tersimpan.
 * `mappings` dikunci `mappingId.toString()` dan harus memuat setiap item.
 */
export function purchasePricing(
  pkg: PricingPackage,
  mappings: Map<string, PricingMapping>,
  settings: ClinicPaymentSettings,
): PurchasePricing {
  const usd = pkg.priceUsd !== null && settings.international && settings.rate !== null;
  const currency: PurchaseCurrency = usd ? 'USD' : 'IDR';
  const ordered = [...pkg.items].sort((a, b) => a.sortOrder - b.sortOrder);
  const rows = ordered.map((it) => {
    const m = mappings.get(it.mappingId.toString());
    if (!m) throw new Error(`purchasePricing: mapping ${it.mappingId} tidak ada`);
    return { it, m };
  });
  const normals = rows.map(({ m }) => {
    const idr = chargesToIdr(m.charges) ?? 0;
    if (!usd) return idr;
    if (m.priceUsd !== null) return toMinor(m.priceUsd, 'USD');
    return toMinor(new Prisma.Decimal(idr).div(settings.rate!), 'USD');
  });
  const totalMinor = usd ? toMinor(pkg.priceUsd!, 'USD') : pkg.price;
  const alloc = allocate(totalMinor, rows.map(({ it }, i) => ({ quantity: it.quantity, normalMinor: normals[i] })));
  return {
    currency,
    price: usd ? idrFromUsd(pkg.priceUsd!, settings.rate!) : pkg.price,
    priceUsd: usd ? pkg.priceUsd : null,
    items: rows.map(({ it, m }, i) => ({
      mappingId: it.mappingId,
      serviceId: m.serviceId,
      serviceName: m.name,
      durationMinutes: m.durationMinutes ?? DEFAULT_SESSION_MINUTES,
      quantity: it.quantity,
      normalPrice: fromMinor(normals[i], currency),
      allocatedAmount: fromMinor(alloc[i].allocatedMinor, currency),
      allocatedLast: fromMinor(alloc[i].allocatedLastMinor, currency),
      sortOrder: i,
    })),
  };
}
```

- [ ] **Step 8: Jalankan, pastikan lolos, dan tsc bersih**

Run: `npx vitest run tests/unit/packages/policy.test.ts tests/unit/packages/allocation.test.ts tests/payments/public-routes.test.ts && npx tsc --noEmit`
Expected: semua PASS, tsc 0 error. `public-routes.test.ts` ikut dijalankan karena `getPublicBookingConfig` berubah.

- [ ] **Step 9: Commit**

```bash
git add src/services/packages/policy.ts src/services/packages/allocation.ts src/services/booking/booking-policy.ts src/services/public/public-catalog.service.ts tests/unit/packages/policy.test.ts tests/unit/packages/allocation.test.ts
git commit -m "feat(paket-sesi): kebijakan batas waktu, masa berlaku, dan alokasi harga

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Token dan repository pembelian dengan kunci kuota

**Files:**
- Create: `src/lib/public/package-token.ts`, `src/repositories/package-purchases.repo.ts`
- Modify: `tests/helpers/id-blocks.ts`
- Test: `tests/unit/packages/package-token.test.ts`, `tests/integration/packages/fase-2.test.ts`

**Interfaces:**
- Consumes: `signAppointmentToken`, `verifyAppointmentToken`; `sessionAmount` (Task 1).
- Produces:
  - Dari `package-token.ts`:
    - `scheduleTokenFor(purchaseId: string): string`
    - `hashScheduleToken(token: string): string`
    - `SCHEDULE_TOKEN_RE`
    - `signPackagePaymentToken(purchaseId: string): string`
    - `verifyPackagePaymentToken(token: string): string | null`
  - Dari `package-purchases.repo.ts`, tipe dan konstanta:
    - `PURCHASE_STATUS`, `PurchaseStatus`
    - `SESSION_QUOTA_STATUS`, `SessionQuotaStatus`, `SessionOrigin`
    - `PurchaseRow`, `PurchaseItemRow`, `NewPurchase`, `NewPurchaseItem`
    - `RecordSessionResult`, `SessionLinkRow`, `ScheduledSessionRow`
  - Dari `package-purchases.repo.ts`, fungsi:
    - `insertPurchase(data: NewPurchase, items: NewPurchaseItem[]): Promise<PurchaseRow>`
    - `findPurchase(id: string): Promise<PurchaseRow | null>`
    - `findPurchaseByTokenHash(hash: string): Promise<PurchaseRow | null>`
    - `recordSession(input: { purchaseItemId: string; appointmentId: number; origin: SessionOrigin; openStatuses: readonly PurchaseStatus[] }): Promise<RecordSessionResult>`
    - `findSessionByAppointment(appointmentId: number): Promise<SessionLinkRow | null>`
    - `isPackageAppointment(appointmentId: number): Promise<boolean>`
    - `resolveSession(sessionId: string, status: 'consumed' | 'returned', at: Date): Promise<boolean>`
    - `listScheduledSessions(limit: number): Promise<ScheduledSessionRow[]>`
    - `activatePurchase(id: string, purchasedAt: Date, expiresAt: Date | null): Promise<boolean>`
    - `cancelPendingPurchase(id: string, reason: string, at: Date): Promise<boolean>`
    - `markRefundOwed(id: string, amount: Prisma.Decimal): Promise<boolean>`
    - `listStaleUnpaidPurchaseIds(createdBefore: Date, limit: number): Promise<string[]>`
    - `findPaidOrderForPurchase(purchaseId: string): Promise<PaymentOrder | null>`

- [ ] **Step 1: Tulis tes token yang gagal**

```ts
// tests/unit/packages/package-token.test.ts
import { describe, expect, it } from 'vitest';
import {
  SCHEDULE_TOKEN_RE,
  hashScheduleToken,
  scheduleTokenFor,
  signPackagePaymentToken,
  verifyPackagePaymentToken,
} from '@/lib/public/package-token';
import { signAppointmentToken, verifyAppointmentIdToken } from '@/lib/public/appointment-token';

describe('token tautan paket', () => {
  it('32 byte base64url (43 karakter), stabil per pembelian, beda antar pembelian', () => {
    const a = scheduleTokenFor('clpaket0000000000000000001');
    expect(a).toMatch(SCHEDULE_TOKEN_RE);
    expect(Buffer.from(a, 'base64url')).toHaveLength(32);
    expect(scheduleTokenFor('clpaket0000000000000000001')).toBe(a);
    expect(scheduleTokenFor('clpaket0000000000000000002')).not.toBe(a);
  });
  it('yang disimpan hanya sha256 hex', () => {
    expect(hashScheduleToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('token pembayaran paket', () => {
  it('bolak-balik ke id pembelian', () => {
    expect(verifyPackagePaymentToken(signPackagePaymentToken('clpaket0000000000000000001'))).toBe('clpaket0000000000000000001');
  });
  it('token janji temu bukan token paket, dan sebaliknya', () => {
    expect(verifyPackagePaymentToken(signAppointmentToken(7712))).toBeNull();
    expect(verifyAppointmentIdToken(signPackagePaymentToken('clpaket0000000000000000001'))).toBeNull();
  });
  it('tanda tangan palsu ditolak', () => {
    const t = signPackagePaymentToken('clpaket0000000000000000001');
    expect(verifyPackagePaymentToken(t.slice(0, -2) + 'xx')).toBeNull();
  });
});
```

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `npx vitest run tests/unit/packages/package-token.test.ts`
Expected: FAIL, modul tidak ditemukan.

- [ ] **Step 3: Tulis `package-token.ts`**

```ts
// src/lib/public/package-token.ts
/**
 * Dua token paket sesi (spec 2026-12-08 §3, §4).
 *
 * Token tautan penjadwalan: HMAC-SHA256 atas id pembelian dengan AUTH_SECRET, 32 byte
 * base64url. Deterministik, supaya email lunas (dikirim proses webhook) dan halaman kembali
 * dari checkout bisa menyusun tautan yang sama tanpa menyimpan token mentah — DB hanya
 * menyimpan sha256-nya (`scheduleTokenHash`). Lihat "Keputusan terbuka 1" di rencana fase 2.
 *
 * Token pembayaran: pola signAppointmentToken dengan awalan `pkg:`, jadi tidak pernah lolos
 * sebagai token janji temu (yang harus angka) dan sebaliknya.
 */
import { createHash, createHmac } from 'node:crypto';
import { signAppointmentToken, verifyAppointmentToken } from '@/lib/public/appointment-token';

const DOMAIN = 'praktiqu-package-schedule.v1';
const PAY_PREFIX = 'pkg:';
const PURCHASE_ID_RE = /^[a-z0-9]{10,40}$/;

export const SCHEDULE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/** Dibaca per panggilan: mengimpor modul ini tidak boleh menggagalkan build tanpa env. */
function secret(): string {
  const s = process.env.AUTH_SECRET;
  if (!s && process.env.NODE_ENV === 'production') throw new Error('AUTH_SECRET must be set in production');
  return s ?? 'dev-secret-change-me';
}

export function scheduleTokenFor(purchaseId: string): string {
  return createHmac('sha256', secret()).update(`${DOMAIN}.${purchaseId}`).digest('base64url');
}

export function hashScheduleToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function signPackagePaymentToken(purchaseId: string): string {
  return signAppointmentToken(PAY_PREFIX + purchaseId);
}

export function verifyPackagePaymentToken(token: string): string | null {
  const raw = verifyAppointmentToken(token);
  if (!raw || !raw.startsWith(PAY_PREFIX)) return null;
  const id = raw.slice(PAY_PREFIX.length);
  return PURCHASE_ID_RE.test(id) ? id : null;
}
```

- [ ] **Step 4: Jalankan tes token, pastikan lolos**

Run: `npx vitest run tests/unit/packages/package-token.test.ts`
Expected: PASS (5 tes).

- [ ] **Step 5: Daftarkan blok id dan tulis tes integrasi kunci kuota yang gagal**

Di `tests/helpers/id-blocks.ts`, tambahkan tepat sebelum `];` penutup `ID_BLOCKS`:

```ts
  [9_440_000, 'integration/packages/fase-2.test.ts', 'service_packages, package_purchases (by doctorId), booking_idempotency_keys (key LIKE paket-uji-%), wp_kc_bills (by id)'],
```

```ts
// tests/integration/packages/fase-2.test.ts
/**
 * Paket sesi fase 2 di MySQL uji: kunci kuota (dua penjadwalan bersamaan), SQL fase 2,
 * dan nilai laporan. Bagian SQL dan laporan ditambahkan di Task 6 dan Task 10.
 *
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §1, §5, §7
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { assertTestDb } from '../../billing/fixtures';
import { idBlock } from '../../helpers/id-blocks';
import { insertPurchase, recordSession, resolveSession } from '@/repositories/package-purchases.repo';

const { BASE, END } = idBlock('integration/packages/fase-2.test.ts');
const D = BigInt(BASE + 1);
const C = BigInt(BASE + 2);

async function wipe() {
  assertTestDb();
  await prisma.packagePurchase.deleteMany({ where: { doctorId: { gte: BigInt(BASE), lt: BigInt(END) } } });
  await prisma.servicePackage.deleteMany({ where: { doctorId: { gte: BigInt(BASE), lt: BigInt(END) } } });
}

let packageId = '';

beforeAll(async () => {
  await wipe();
  const pkg = await prisma.servicePackage.create({
    data: { doctorId: D, clinicId: C, name: 'Paket Uji Fase 2', description: null, price: 1500000, priceUsd: null, validityDays: 90, createdBy: 'paket-uji' },
  });
  packageId = pkg.id;
});
afterAll(wipe);

async function purchaseWith(items: Array<{ quantity: number; allocatedAmount: string; allocatedLast: string }>) {
  return insertPurchase(
    { packageId, patientId: BigInt(BASE + 20), doctorId: D, clinicId: C, packageName: 'Paket Uji Fase 2', price: 1500000, priceUsd: null, currency: 'IDR', validityDays: 90 },
    items.map((it, i) => ({
      mappingId: BigInt(BASE + 100 + i), serviceId: BigInt(BASE + 200 + i), serviceName: `Layanan ${i}`, durationMinutes: 60,
      quantity: it.quantity, normalPrice: new Prisma.Decimal(it.allocatedAmount), allocatedAmount: new Prisma.Decimal(it.allocatedAmount),
      allocatedLast: new Prisma.Decimal(it.allocatedLast), sortOrder: i,
    })),
  );
}

describe('kunci kuota', () => {
  it('pembelian baru: pending_payment, hash token tersimpan (64 hex)', async () => {
    const p = await purchaseWith([{ quantity: 1, allocatedAmount: '1500000', allocatedLast: '1500000' }]);
    expect(p.status).toBe('pending_payment');
    expect(p.scheduleTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(p.items).toHaveLength(1);
  });

  it('dua penjadwalan bersamaan untuk kuota terakhir: tepat satu lolos', async () => {
    const p = await purchaseWith([{ quantity: 1, allocatedAmount: '1500000', allocatedLast: '1500000' }]);
    const itemId = p.items[0].id;
    const [a, b] = await Promise.all([
      recordSession({ purchaseItemId: itemId, appointmentId: BASE + 31, origin: 'link', openStatuses: ['pending_payment'] }),
      recordSession({ purchaseItemId: itemId, appointmentId: BASE + 32, origin: 'link', openStatuses: ['pending_payment'] }),
    ]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect(a.ok ? b : a).toEqual({ ok: false, reason: 'quota_exhausted' });
    expect(await prisma.packagePurchaseSession.count({ where: { purchaseItemId: itemId } })).toBe(1);
  });

  it('sesi returned tidak memakai kuota', async () => {
    const p = await purchaseWith([{ quantity: 1, allocatedAmount: '1500000', allocatedLast: '1500000' }]);
    const first = await recordSession({ purchaseItemId: p.items[0].id, appointmentId: BASE + 41, origin: 'checkout', openStatuses: ['pending_payment'] });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(await resolveSession(first.session.id, 'returned', new Date())).toBe(true);
    expect(await resolveSession(first.session.id, 'consumed', new Date())).toBe(false);
    const again = await recordSession({ purchaseItemId: p.items[0].id, appointmentId: BASE + 42, origin: 'link', openStatuses: ['pending_payment'] });
    expect(again.ok).toBe(true);
  });

  it('nilai sesi: sesi terakhir item terakhir menanggung sisa pembulatan', async () => {
    const p = await purchaseWith([
      { quantity: 1, allocatedAmount: '285714', allocatedLast: '285714' },
      { quantity: 2, allocatedAmount: '404761', allocatedLast: '404764' },
    ]);
    const s1 = await recordSession({ purchaseItemId: p.items[1].id, appointmentId: BASE + 51, origin: 'checkout', openStatuses: ['pending_payment'] });
    const s2 = await recordSession({ purchaseItemId: p.items[1].id, appointmentId: BASE + 52, origin: 'checkout', openStatuses: ['pending_payment'] });
    const s3 = await recordSession({ purchaseItemId: p.items[0].id, appointmentId: BASE + 53, origin: 'checkout', openStatuses: ['pending_payment'] });
    expect([s1, s2, s3].map((s) => (s.ok ? s.session.amount.toFixed(0) : s.reason))).toEqual(['404761', '404764', '285714']);
  });

  it('status pembelian di luar openStatuses ditolak', async () => {
    const p = await purchaseWith([{ quantity: 2, allocatedAmount: '750000', allocatedLast: '750000' }]);
    const r = await recordSession({ purchaseItemId: p.items[0].id, appointmentId: BASE + 61, origin: 'link', openStatuses: ['active'] });
    expect(r).toEqual({ ok: false, reason: 'purchase_not_open' });
  });
});
```

- [ ] **Step 6: Jalankan, pastikan gagal**

Run: `docker start praktiqu-mysql && npx vitest run tests/integration/packages/fase-2.test.ts`
Expected: FAIL, "Failed to resolve import '@/repositories/package-purchases.repo'".

- [ ] **Step 7: Tulis repository**

```ts
// src/repositories/package-purchases.repo.ts
/**
 * Pembelian paket sesi dan sesi yang memakai kuotanya (tabel aplikasi, InnoDB).
 *
 * Setiap penulisan sesi lewat recordSession: transaksi yang mengunci baris pembelian dan
 * itemnya (`SELECT … FOR UPDATE`), menghitung sisa kuota dengan pembacaan READ COMMITTED,
 * lalu menyisipkan sesi. Dua penjadwalan bersamaan untuk kuota terakhir: satu lolos, yang
 * lain mendapat quota_exhausted. Spec 2026-12-08 §1.
 */
import { randomBytes } from 'node:crypto';
import {
  Prisma,
  type PackagePurchase,
  type PackagePurchaseItem,
  type PackagePurchaseSession,
  type PaymentOrder,
} from '@prisma/client';
import { prisma } from '@/lib/db';
import { hashScheduleToken, scheduleTokenFor } from '@/lib/public/package-token';
import { sessionAmount } from '@/services/packages/allocation';

export const PURCHASE_STATUS = {
  PENDING_PAYMENT: 'pending_payment',
  ACTIVE: 'active',
  COMPLETED: 'completed',
  EXPIRED: 'expired',
  CANCELLED: 'cancelled',
} as const;
export type PurchaseStatus = (typeof PURCHASE_STATUS)[keyof typeof PURCHASE_STATUS];

export const SESSION_QUOTA_STATUS = { SCHEDULED: 'scheduled', CONSUMED: 'consumed', RETURNED: 'returned' } as const;
export type SessionQuotaStatus = (typeof SESSION_QUOTA_STATUS)[keyof typeof SESSION_QUOTA_STATUS];
export type SessionOrigin = 'checkout' | 'link' | 'staff';

export type PurchaseItemRow = PackagePurchaseItem & { sessions: PackagePurchaseSession[] };
export type PurchaseRow = PackagePurchase & { items: PurchaseItemRow[] };
export type SessionLinkRow = PackagePurchaseSession & { purchaseItem: PackagePurchaseItem & { purchase: PackagePurchase } };
export type ScheduledSessionRow = PackagePurchaseSession & {
  purchaseItem: { purchaseId: string; purchase: { status: string } };
};

const INCLUDE = {
  items: {
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    include: { sessions: { orderBy: { createdAt: 'asc' } } },
  },
} as const;

export type NewPurchase = {
  packageId: string;
  patientId: bigint;
  doctorId: bigint;
  clinicId: bigint;
  packageName: string;
  price: number;
  priceUsd: Prisma.Decimal | null;
  currency: 'IDR' | 'USD';
  validityDays: number | null;
};

export type NewPurchaseItem = {
  mappingId: bigint;
  serviceId: bigint;
  serviceName: string;
  durationMinutes: number;
  quantity: number;
  normalPrice: Prisma.Decimal;
  allocatedAmount: Prisma.Decimal;
  allocatedLast: Prisma.Decimal;
  sortOrder: number;
};

/**
 * Pembelian baru berstatus pending_payment. Hash token tautan diturunkan dari id, yang baru
 * ada setelah INSERT, jadi baris dibuat dengan hash acak sekali pakai lalu diperbarui dalam
 * transaksi yang sama.
 */
export async function insertPurchase(data: NewPurchase, items: NewPurchaseItem[]): Promise<PurchaseRow> {
  return (await prisma.$transaction(async (tx) => {
    const created = await tx.packagePurchase.create({
      data: {
        ...data,
        status: PURCHASE_STATUS.PENDING_PAYMENT,
        scheduleTokenHash: randomBytes(32).toString('hex'),
        items: { create: items },
      },
    });
    return tx.packagePurchase.update({
      where: { id: created.id },
      data: { scheduleTokenHash: hashScheduleToken(scheduleTokenFor(created.id)) },
      include: INCLUDE,
    });
  })) as PurchaseRow;
}

export async function findPurchase(id: string): Promise<PurchaseRow | null> {
  return (await prisma.packagePurchase.findUnique({ where: { id }, include: INCLUDE })) as PurchaseRow | null;
}

export async function findPurchaseByTokenHash(hash: string): Promise<PurchaseRow | null> {
  return (await prisma.packagePurchase.findUnique({ where: { scheduleTokenHash: hash }, include: INCLUDE })) as PurchaseRow | null;
}

export type RecordSessionResult =
  | { ok: true; session: PackagePurchaseSession }
  | { ok: false; reason: 'quota_exhausted' | 'purchase_not_open' | 'item_not_found' };

export async function recordSession(input: {
  purchaseItemId: string;
  appointmentId: number;
  origin: SessionOrigin;
  openStatuses: readonly PurchaseStatus[];
}): Promise<RecordSessionResult> {
  return prisma.$transaction(
    async (tx) => {
      const locked = await tx.$queryRaw<Array<{ purchaseId: string; status: string }>>`
        SELECT p.id AS purchaseId, p.status AS status
        FROM package_purchase_items i
        JOIN package_purchases p ON p.id = i.purchaseId
        WHERE i.id = ${input.purchaseItemId}
        FOR UPDATE`;
      if (locked.length === 0) return { ok: false, reason: 'item_not_found' } as const;
      const { purchaseId, status } = locked[0];
      if (!input.openStatuses.includes(status as PurchaseStatus)) return { ok: false, reason: 'purchase_not_open' } as const;

      const item = await tx.packagePurchaseItem.findUniqueOrThrow({ where: { id: input.purchaseItemId } });
      const used = await tx.packagePurchaseSession.count({
        where: {
          purchaseItemId: item.id,
          status: { in: [SESSION_QUOTA_STATUS.SCHEDULED, SESSION_QUOTA_STATUS.CONSUMED] },
        },
      });
      if (used >= item.quantity) return { ok: false, reason: 'quota_exhausted' } as const;

      const last = await tx.packagePurchaseItem.findFirst({
        where: { purchaseId },
        orderBy: [{ sortOrder: 'desc' }, { id: 'desc' }],
        select: { id: true },
      });
      const session = await tx.packagePurchaseSession.create({
        data: {
          purchaseItemId: item.id,
          appointmentId: BigInt(input.appointmentId),
          status: SESSION_QUOTA_STATUS.SCHEDULED,
          amount: sessionAmount(item, last?.id === item.id, used + 1),
          origin: input.origin,
        },
      });
      return { ok: true, session } as const;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  );
}

export async function findSessionByAppointment(appointmentId: number): Promise<SessionLinkRow | null> {
  return (await prisma.packagePurchaseSession.findUnique({
    where: { appointmentId: BigInt(appointmentId) },
    include: { purchaseItem: { include: { purchase: true } } },
  })) as SessionLinkRow | null;
}

/** Janji ini "lunas via paket" kalau punya baris sesi paket, apa pun statusnya. */
export async function isPackageAppointment(appointmentId: number): Promise<boolean> {
  const row = await prisma.packagePurchaseSession.findUnique({
    where: { appointmentId: BigInt(appointmentId) },
    select: { id: true },
  });
  return row !== null;
}

/** scheduled → consumed/returned, sekali. False kalau sesi sudah diselesaikan pemanggil lain. */
export async function resolveSession(sessionId: string, status: 'consumed' | 'returned', at: Date): Promise<boolean> {
  const { count } = await prisma.packagePurchaseSession.updateMany({
    where: { id: sessionId, status: SESSION_QUOTA_STATUS.SCHEDULED },
    data: { status, resolvedAt: at },
  });
  return count === 1;
}

export async function listScheduledSessions(limit: number): Promise<ScheduledSessionRow[]> {
  return (await prisma.packagePurchaseSession.findMany({
    where: { status: SESSION_QUOTA_STATUS.SCHEDULED },
    include: { purchaseItem: { select: { purchaseId: true, purchase: { select: { status: true } } } } },
    orderBy: { createdAt: 'asc' },
    take: limit,
  })) as ScheduledSessionRow[];
}

export async function activatePurchase(id: string, purchasedAt: Date, expiresAt: Date | null): Promise<boolean> {
  const { count } = await prisma.packagePurchase.updateMany({
    where: { id, status: PURCHASE_STATUS.PENDING_PAYMENT },
    data: { status: PURCHASE_STATUS.ACTIVE, purchasedAt, expiresAt },
  });
  return count === 1;
}

export async function cancelPendingPurchase(id: string, reason: string, at: Date): Promise<boolean> {
  const { count } = await prisma.packagePurchase.updateMany({
    where: { id, status: PURCHASE_STATUS.PENDING_PAYMENT },
    data: { status: PURCHASE_STATUS.CANCELLED, cancelledAt: at, cancelReason: reason },
  });
  return count === 1;
}

/** Refund ditandai sekali: replay webhook tidak menimpa atau menyurati lagi. */
export async function markRefundOwed(id: string, amount: Prisma.Decimal): Promise<boolean> {
  const { count } = await prisma.packagePurchase.updateMany({
    where: { id, refundAmount: null },
    data: { refundAmount: amount },
  });
  return count === 1;
}

export async function listStaleUnpaidPurchaseIds(createdBefore: Date, limit: number): Promise<string[]> {
  const rows = await prisma.packagePurchase.findMany({
    where: { status: PURCHASE_STATUS.PENDING_PAYMENT, createdAt: { lt: createdBefore } },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });
  return rows.map((r) => r.id);
}

export async function findPaidOrderForPurchase(purchaseId: string): Promise<PaymentOrder | null> {
  return prisma.paymentOrder.findFirst({
    where: { packagePurchaseId: purchaseId, status: 'paid' },
    orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }],
  });
}
```

- [ ] **Step 8: Jalankan, pastikan lolos**

Run: `npx vitest run tests/integration/packages/fase-2.test.ts tests/unit/test-id-blocks.test.ts && npx tsc --noEmit`
Expected: PASS (5 tes integrasi + registri blok id), tsc 0 error.

Kalau tes "dua penjadwalan bersamaan" gagal dengan dua `ok: true`, periksa `SHOW CREATE TABLE package_purchases` di DB uji. Engine-nya harus InnoDB. Jangan melonggarkan tesnya.

- [ ] **Step 9: Commit**

```bash
git add src/lib/public/package-token.ts src/repositories/package-purchases.repo.ts tests/helpers/id-blocks.ts tests/unit/packages/package-token.test.ts tests/integration/packages/fase-2.test.ts
git commit -m "feat(paket-sesi): token paket dan repository pembelian dengan kunci kuota

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Kait settle sesi paket dan pengecualian refund-saat-batal

**Files:**
- Create: `src/services/packages/session-hooks.ts`
- Modify:
  - `src/services/approval/store.ts` (`claimDecision`, `cancelApproved`)
  - `src/services/approval/service.ts`:
    - `HoldInput`, `holdForApproval`, `closeOnCancel`, `settleExternal`, `settleConflict`
    - `rejectAwaiting`, `finishRejection`, `notifyFinishedRejection`, `mailRejection`
  - `src/services/approval/emails.ts` (`buildClientAwaitingEmail`, `buildClientRejectedEmail`)
  - `src/services/payments/refund-on-cancel.ts` (`flagRefundOnCancel`)
  - `src/services/session/session.service.ts` (`transitionSession`, `bulkCancelSessions`)
  - `src/services/public/public-booking.service.ts` (`cancelPublicAppointment`)
- Test:
  - Create: `tests/unit/packages/session-hooks.test.ts`, `tests/unit/packages/refund-exclusion.test.ts`
  - Modify: `tests/unit/approval/service.test.ts`
  - Tambahkan blok mock ke tes-tes yang disebut di Step 9.

**Interfaces:**
- Consumes: `findSessionByAppointment`, `isPackageAppointment`, `resolveSession`, `SESSION_QUOTA_STATUS` (Task 2); `isBeforeCancelCutoff` (Task 1); `findSessionById`.
- Produces:
  - `type SettleEvent = 'cancelled' | 'rejected' | 'checked_out'`
  - `settlePackageSession(appointmentId: number, event: SettleEvent, at?: Date): Promise<'consumed' | 'returned' | null>`
  - `settlePackageSessionSafe(appointmentId: number, event: SettleEvent, at?: Date): Promise<'consumed' | 'returned' | null>` (tidak pernah melempar)
  - `isPackageAppointmentSafe(appointmentId: number): Promise<boolean>` (galat → false)
  - `store.claimDecision(appointmentId, d, opts?: { refundOwed?: boolean })`
  - `store.cancelApproved(appointmentId, now, decidedBy?, refundOwed = true)`
  - `closeOnCancel(appointmentId, actorId, now?, refundOwed = true)`
  - `HoldInput.paket?: boolean`
  - `buildClientAwaitingEmail(f, language?, opts?: { paket?: boolean })`
  - `buildClientRejectedEmail(f, language?, opts?: { paket?: boolean })`

- [ ] **Step 1: Tulis tes kait settle yang gagal**

```ts
// tests/unit/packages/session-hooks.test.ts
/**
 * settlePackageSession: status kuota mengikuti nasib janjinya (spec 2026-12-08 §4).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const repo = vi.hoisted(() => ({
  findSessionByAppointment: vi.fn(),
  isPackageAppointment: vi.fn(),
  resolveSession: vi.fn(),
}));
vi.mock('@/repositories/package-purchases.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/package-purchases.repo')>()),
  ...repo,
}));
const sessions = vi.hoisted(() => ({ findSessionById: vi.fn() }));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()),
  findSessionById: (...a: unknown[]) => sessions.findSessionById(...a),
}));
const log = vi.hoisted(() => ({ logging: { audit: vi.fn(), error: vi.fn(), warn: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import { isPackageAppointmentSafe, settlePackageSession, settlePackageSessionSafe } from '@/services/packages/session-hooks';

const link = (status = 'scheduled') => ({ id: 'ses1', status, purchaseItem: { purchaseId: 'pur1', purchase: { id: 'pur1' } } });
const row = { id: 7, slotDate: '2026-12-10', startTime: '10:00:00', timezone: 'Asia/Jakarta' };

beforeEach(() => {
  vi.clearAllMocks();
  repo.resolveSession.mockResolvedValue(true);
  sessions.findSessionById.mockResolvedValue(row);
});

describe('settlePackageSession', () => {
  it('janji yang bukan sesi paket: tidak ada yang ditulis', async () => {
    repo.findSessionByAppointment.mockResolvedValue(null);
    expect(await settlePackageSession(7, 'cancelled')).toBeNull();
    expect(repo.resolveSession).not.toHaveBeenCalled();
  });
  it('check-out → consumed', async () => {
    repo.findSessionByAppointment.mockResolvedValue(link());
    const at = new Date('2026-12-10T05:00:00Z');
    expect(await settlePackageSession(7, 'checked_out', at)).toBe('consumed');
    expect(repo.resolveSession).toHaveBeenCalledWith('ses1', 'consumed', at);
  });
  it('ditolak psikolog → returned', async () => {
    repo.findSessionByAppointment.mockResolvedValue(link());
    expect(await settlePackageSession(7, 'rejected', new Date('2026-12-10T02:00:00Z'))).toBe('returned');
  });
  it('dibatalkan lebih dari 24 jam sebelum mulai → returned', async () => {
    repo.findSessionByAppointment.mockResolvedValue(link());
    expect(await settlePackageSession(7, 'cancelled', new Date('2026-12-09T09:00:00+07:00'))).toBe('returned');
  });
  it('dibatalkan dalam 24 jam → consumed', async () => {
    repo.findSessionByAppointment.mockResolvedValue(link());
    expect(await settlePackageSession(7, 'cancelled', new Date('2026-12-09T11:00:00+07:00'))).toBe('consumed');
  });
  it('sesi yang sudah diselesaikan tidak disentuh', async () => {
    repo.findSessionByAppointment.mockResolvedValue(link('consumed'));
    expect(await settlePackageSession(7, 'rejected')).toBeNull();
    expect(repo.resolveSession).not.toHaveBeenCalled();
  });
});

describe('varian aman', () => {
  it('settlePackageSessionSafe menelan galat dan mencatatnya', async () => {
    repo.findSessionByAppointment.mockRejectedValue(new Error('db down'));
    expect(await settlePackageSessionSafe(7, 'cancelled')).toBeNull();
    expect(log.logging.error).toHaveBeenCalled();
  });
  it('isPackageAppointmentSafe: galat dibaca "bukan paket"', async () => {
    repo.isPackageAppointment.mockRejectedValue(new Error('db down'));
    expect(await isPackageAppointmentSafe(7)).toBe(false);
    repo.isPackageAppointment.mockResolvedValue(true);
    expect(await isPackageAppointmentSafe(7)).toBe(true);
  });
});
```

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `npx vitest run tests/unit/packages/session-hooks.test.ts`
Expected: FAIL, modul `session-hooks` tidak ditemukan.

- [ ] **Step 3: Tulis `session-hooks.ts`**

```ts
// src/services/packages/session-hooks.ts
/**
 * Satu kait untuk semua jalur yang mengubah nasib janji paket (spec 2026-12-08 §4):
 * batal publik/tautan, batal staf, tolak persetujuan, check-out, dan rekonsiliasi per jam.
 *
 *   consumed: check-out; dibatalkan setelah batas waktu (termasuk KiviCare membatalkan janji
 *             yang tidak di-check-in setelah jamnya lewat).
 *   returned: dibatalkan sebelum batas waktu, atau ditolak psikolog.
 *
 * Varian *Safe tidak pernah melempar: jalur pemanggilnya (batal, tolak) sudah terjadi, dan
 * pembukuan kuota yang gagal disusul rekonsiliasi per jam.
 */
import { DEFAULT_TIMEZONE } from '@/lib/time';
import { logging } from '@/lib/logging';
import { findSessionById } from '@/repositories/wp/sessions.repo';
import {
  SESSION_QUOTA_STATUS,
  findSessionByAppointment,
  isPackageAppointment,
  resolveSession,
} from '@/repositories/package-purchases.repo';
import { isBeforeCancelCutoff } from './policy';

export type SettleEvent = 'cancelled' | 'rejected' | 'checked_out';
export type SettledStatus = 'consumed' | 'returned';

export async function settlePackageSession(
  appointmentId: number,
  event: SettleEvent,
  at: Date = new Date(),
): Promise<SettledStatus | null> {
  const link = await findSessionByAppointment(appointmentId);
  if (!link || link.status !== SESSION_QUOTA_STATUS.SCHEDULED) return null;

  let next: SettledStatus;
  if (event === 'checked_out') next = 'consumed';
  else if (event === 'rejected') next = 'returned';
  else {
    const row = await findSessionById(appointmentId);
    const before =
      !!row?.slotDate &&
      !!row.startTime &&
      isBeforeCancelCutoff(row.slotDate, row.startTime, at, row.timezone || DEFAULT_TIMEZONE);
    next = before ? 'returned' : 'consumed';
  }

  if (!(await resolveSession(link.id, next, at))) return null;
  await logging.audit('package_session.settled', {
    userId: null,
    resource: 'package_purchase',
    resourceId: link.purchaseItem.purchaseId,
    action: 'package_session.settled',
    metadata: { appointmentId, event, status: next },
  });
  return next;
}

export async function settlePackageSessionSafe(
  appointmentId: number,
  event: SettleEvent,
  at: Date = new Date(),
): Promise<SettledStatus | null> {
  try {
    return await settlePackageSession(appointmentId, event, at);
  } catch (err) {
    await logging.error('package: menyelesaikan sesi kuota gagal — rekonsiliasi per jam akan menyusul', err, {
      resource: 'session',
      resourceId: String(appointmentId),
      metadata: { event },
    });
    return null;
  }
}

/** "Lunas via paket?" Galat dibaca tidak, supaya jalur batal tetap berjalan seperti sebelumnya. */
export async function isPackageAppointmentSafe(appointmentId: number): Promise<boolean> {
  try {
    return await isPackageAppointment(appointmentId);
  } catch (err) {
    await logging.error('package: memeriksa sesi paket gagal — diperlakukan sebagai janji biasa', err, {
      resource: 'session',
      resourceId: String(appointmentId),
    });
    return false;
  }
}
```

- [ ] **Step 4: Jalankan, pastikan lolos**

Run: `npx vitest run tests/unit/packages/session-hooks.test.ts`
Expected: PASS (8 tes).

- [ ] **Step 5: Tulis tes pengecualian refund yang gagal**

```ts
// tests/unit/packages/refund-exclusion.test.ts
/**
 * Sesi paket dikecualikan dari refund-saat-batal (spec 2026-12-08 §4): uangnya melekat pada
 * pembelian, bukan pada janji. Termasuk penolakan persetujuan.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ prisma: { sessionApproval: { updateMany: vi.fn() }, paymentOrder: { findFirst: vi.fn() } } }));
vi.mock('@/lib/db', () => db);
const hooks = vi.hoisted(() => ({ isPackageAppointmentSafe: vi.fn(), settlePackageSessionSafe: vi.fn() }));
vi.mock('@/services/packages/session-hooks', () => hooks);
const approval = vi.hoisted(() => ({ closeOnCancel: vi.fn() }));
vi.mock('@/services/approval/service', () => approval);
const email = vi.hoisted(() => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/email', () => email);
const log = vi.hoisted(() => ({ logging: { audit: vi.fn(), error: vi.fn(), warn: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import { cancelApproved, claimDecision } from '@/services/approval/store';
import { CLIENT_CANCELLER, flagRefundOnCancel } from '@/services/payments/refund-on-cancel';
import { buildClientAwaitingEmail, buildClientRejectedEmail } from '@/services/approval/emails';

const NOW = new Date('2026-12-09T03:00:00Z');

beforeEach(() => {
  vi.clearAllMocks();
  db.prisma.sessionApproval.updateMany.mockResolvedValue({ count: 1 });
});

describe('store', () => {
  it('penolakan biasa: refund NEEDED (tidak berubah)', async () => {
    await claimDecision(7, { state: 'REJECTED', decidedBy: 'u', decidedAt: NOW, rejectReason: 'x' });
    expect(db.prisma.sessionApproval.updateMany.mock.calls[0][0].data.refundStatus).toBe('NEEDED');
  });
  it('penolakan sesi paket: refund NONE', async () => {
    await claimDecision(7, { state: 'REJECTED', decidedBy: 'u', decidedAt: NOW, rejectReason: 'x' }, { refundOwed: false });
    expect(db.prisma.sessionApproval.updateMany.mock.calls[0][0].data.refundStatus).toBe('NONE');
  });
  it('cancelApproved untuk sesi paket: refund NONE', async () => {
    await cancelApproved(7, NOW, null, false);
    expect(db.prisma.sessionApproval.updateMany.mock.calls[0][0].data.refundStatus).toBe('NONE');
    await cancelApproved(8, NOW);
    expect(db.prisma.sessionApproval.updateMany.mock.calls[1][0].data.refundStatus).toBe('NEEDED');
  });
});

describe('flagRefundOnCancel', () => {
  it('sesi paket: permintaan persetujuan ditutup tanpa refund, tidak ada yang disurati', async () => {
    hooks.isPackageAppointmentSafe.mockResolvedValue(true);
    expect(await flagRefundOnCancel(7, CLIENT_CANCELLER, NOW)).toBe(false);
    expect(approval.closeOnCancel).toHaveBeenCalledWith(7, null, NOW, false);
    expect(db.prisma.paymentOrder.findFirst).not.toHaveBeenCalled();
    expect(email.sendEmail).not.toHaveBeenCalled();
  });
});

describe('email klien', () => {
  const facts = {
    clientName: 'Ada', professionalName: 'Dianda', serviceName: 'Konseling',
    startsAtUtc: new Date('2026-12-10T03:00:00Z'), timezone: 'Asia/Jakarta',
  };
  it('menunggu persetujuan, sesi paket: tidak menjanjikan refund', () => {
    const id = buildClientAwaitingEmail(facts, 'id', { paket: true });
    expect(id.text).toContain('kembali ke kuota paket Anda');
    expect(id.text).not.toContain('mengembalikan dana');
    const en = buildClientAwaitingEmail(facts, 'en', { paket: true });
    expect(en.text).toContain('goes back to your package');
    expect(en.text).not.toContain('refund');
  });
  it('menunggu persetujuan, booking biasa: kalimat lama tetap', () => {
    expect(buildClientAwaitingEmail(facts, 'id').text).toContain('klinik akan mengembalikan dana Anda');
  });
  it('ditolak, sesi paket: kuota kembali, tanpa refund', () => {
    const r = buildClientRejectedEmail({ ...facts, clinicName: 'Klinik Sehat', clinicEmail: 'a@k.test', clinicPhone: null }, 'id', { paket: true });
    expect(r.text).toContain('Sesi ini kembali ke kuota paket Anda');
    expect(r.text).not.toContain('dikembalikan oleh');
    expect(r.text).toContain('Klinik Sehat');
  });
});
```

- [ ] **Step 6: Jalankan, pastikan gagal**

Run: `npx vitest run tests/unit/packages/refund-exclusion.test.ts`
Expected: FAIL. `claimDecision` dengan opsi masih menulis NEEDED, dan email belum punya varian paket.

- [ ] **Step 7: Ubah store, service persetujuan, email, refund-on-cancel**

(a) `src/services/approval/store.ts`: ganti fungsi `claimDecision` dengan:

```ts
export async function claimDecision(
  appointmentId: number,
  d: Decision,
  opts: { refundOwed?: boolean } = {},
): Promise<boolean> {
  // Sesi paket (spec 2026-12-08 §4): uangnya melekat pada pembelian, jadi menolak atau
  // membatalkannya tidak meninggalkan refund untuk janji ini.
  const refund =
    d.state === APPROVAL_STATE.APPROVED || opts.refundOwed === false ? REFUND_STATUS.NONE : REFUND_STATUS.NEEDED;
  const { count } = await prisma.sessionApproval.updateMany({
    where: { appointmentId: BigInt(appointmentId), state: APPROVAL_STATE.AWAITING },
    data: {
      state: d.state,
      decidedAt: d.decidedAt,
      decidedBy: d.decidedBy,
      rejectReason: d.state === APPROVAL_STATE.REJECTED ? d.rejectReason : null,
      refundStatus: refund,
    },
  });
  return count === 1;
}
```

Masih di `store.ts`, ganti fungsi `cancelApproved` dengan:

```ts
export async function cancelApproved(
  appointmentId: number,
  now: Date,
  decidedBy: string | null = null,
  refundOwed = true,
): Promise<boolean> {
  const { count } = await prisma.sessionApproval.updateMany({
    where: { appointmentId: BigInt(appointmentId), state: APPROVAL_STATE.APPROVED },
    data: {
      state: APPROVAL_STATE.CANCELLED,
      decidedAt: now,
      decidedBy,
      rejectReason: null,
      refundStatus: refundOwed ? REFUND_STATUS.NEEDED : REFUND_STATUS.NONE,
    },
  });
  return count === 1;
}
```

(b) `src/services/approval/emails.ts`: ganti seluruh fungsi `buildClientAwaitingEmail` (dari `export function buildClientAwaitingEmail` sampai kurung kurawal penutupnya, tepat sebelum `export interface ProfessionalRequestInput`) dengan:

```ts
export function buildClientAwaitingEmail(
  f: SessionMailFacts,
  language: PatientLanguage = 'id',
  opts: { paket?: boolean } = {},
): BuiltEmail {
  if (language === 'en') {
    const r = rincian(f, 'en');
    const subject = opts.paket
      ? 'Your package session is waiting for the psychologist to confirm'
      : 'Payment received — waiting for the psychologist to confirm';
    const intro = opts.paket
      ? 'The session below from your package has been booked.'
      : 'We have received your payment for the session below.';
    const ifNot = opts.paket
      ? 'If the psychologist cannot take this time, this session goes back to your package and you can book another time.'
      : 'If the psychologist cannot take this time, the clinic will refund your payment.';
    const html = `<p>Hello ${escapeHtml(f.clientName)},</p>
<p>${intro}</p>
${r.html}
<p>Your psychologist, ${escapeHtml(f.professionalName)}, will confirm this time. We will email you again once it is confirmed.</p>
<p>${ifNot}</p>`;
    const text = `Hello ${f.clientName},

${intro}

${r.text}

Your psychologist, ${f.professionalName}, will confirm this time. We will email you again once it is confirmed.

${ifNot}`;
    return { subject, html, text };
  }

  const r = rincian(f);
  const subject = opts.paket
    ? 'Sesi paket Anda menunggu konfirmasi psikolog'
    : 'Pembayaran diterima — menunggu konfirmasi psikolog';
  const intro = opts.paket
    ? 'Sesi berikut dari paket Anda sudah kami catat.'
    : 'Pembayaran Anda untuk sesi berikut sudah kami terima.';
  const ifNot = opts.paket
    ? 'Kalau psikolog tidak dapat menerima jadwal ini, sesi ini kembali ke kuota paket Anda dan bisa dijadwalkan ulang.'
    : 'Kalau psikolog tidak dapat menerima jadwal ini, klinik akan mengembalikan dana Anda.';
  const html = `<p>Halo ${escapeHtml(f.clientName)},</p>
<p>${intro}</p>
${r.html}
<p>Psikolog ${escapeHtml(f.professionalName)} akan mengonfirmasi jadwal ini. Kami akan mengirim email lagi begitu jadwalnya dikonfirmasi.</p>
<p>${ifNot}</p>`;
  const text = `Halo ${f.clientName},

${intro}

${r.text}

Psikolog ${f.professionalName} akan mengonfirmasi jadwal ini. Kami akan mengirim email lagi begitu jadwalnya dikonfirmasi.

${ifNot}`;
  return { subject, html, text };
}
```

Masih di `emails.ts`, ganti seluruh fungsi `buildClientRejectedEmail` (sampai akhir berkas) dengan:

```ts
export function buildClientRejectedEmail(
  f: ClientRejectedInput,
  language: PatientLanguage = 'id',
  opts: { paket?: boolean } = {},
): BuiltEmail {
  const kontak = [f.clinicEmail, f.clinicPhone].filter((v): v is string => !!v && v.trim() !== '').join(' · ');
  if (language === 'en') {
    const r = rincian(f, 'en');
    const about = opts.paket ? 'For help choosing another time' : 'For questions about the refund, or to choose another time';
    const contactText = `${about}, contact ${f.clinicName}${kontak ? `: ${kontak}` : ''}.`;
    const contactHtml = `${about}, contact ${escapeHtml(f.clinicName)}${kontak ? `: ${escapeHtml(kontak)}` : ''}.`;
    const money = opts.paket
      ? 'This session goes back to your package. Choose another time through the package link we sent when you bought it.'
      : `Your payment will be refunded by ${f.clinicName}.`;
    const moneyHtml = opts.paket ? escapeHtml(money) : `Your payment will be refunded by ${escapeHtml(f.clinicName)}.`;
    const subject = 'Your session time could not be accepted';
    const html = `<p>Hello ${escapeHtml(f.clientName)},</p>
<p>We are sorry — your psychologist, ${escapeHtml(f.professionalName)}, cannot take the session below.</p>
${r.html}
<p>${moneyHtml}</p>
<p>${contactHtml}</p>`;
    const text = `Hello ${f.clientName},

We are sorry — your psychologist, ${f.professionalName}, cannot take the session below.

${r.text}

${money}

${contactText}`;
    return { subject, html, text };
  }

  const r = rincian(f);
  const tentang = opts.paket
    ? 'Untuk bantuan memilih jadwal lain'
    : 'Untuk pertanyaan tentang pengembalian dana atau untuk memilih jadwal lain';
  const hubungiText = kontak ? `${tentang}, hubungi ${f.clinicName}: ${kontak}.` : `${tentang}, hubungi ${f.clinicName}.`;
  const hubungiHtml = kontak
    ? `${tentang}, hubungi ${escapeHtml(f.clinicName)}: ${escapeHtml(kontak)}.`
    : `${tentang}, hubungi ${escapeHtml(f.clinicName)}.`;
  const uang = opts.paket
    ? 'Sesi ini kembali ke kuota paket Anda. Pilih jadwal lain lewat tautan paket yang kami kirim saat pembelian.'
    : `Pembayaran Anda akan dikembalikan oleh ${f.clinicName}.`;
  const uangHtml = opts.paket ? escapeHtml(uang) : `Pembayaran Anda akan dikembalikan oleh ${escapeHtml(f.clinicName)}.`;

  const subject = 'Jadwal sesi Anda tidak dapat diterima';
  const html = `<p>Halo ${escapeHtml(f.clientName)},</p>
<p>Mohon maaf, psikolog ${escapeHtml(f.professionalName)} tidak dapat menerima jadwal berikut.</p>
${r.html}
<p>${uangHtml}</p>
<p>${hubungiHtml}</p>`;
  const text = `Halo ${f.clientName},

Mohon maaf, psikolog ${f.professionalName} tidak dapat menerima jadwal berikut.

${r.text}

${uang}

${hubungiText}`;
  return { subject, html, text };
}
```

Untuk booking biasa (tanpa `paket`), teks keluaran kedua fungsi tetap persis sama dengan sebelumnya.

(c) `src/services/approval/service.ts`:
- Tambahkan impor: `import { isPackageAppointmentSafe, settlePackageSessionSafe } from '@/services/packages/session-hooks';`
- Di `interface HoldInput`, tambahkan field setelah `now?: Date;`:

  ```ts
    /** Sesi paket sesi: email klien tidak menjanjikan refund (spec 2026-12-08 §4). */
    paket?: boolean;
  ```

- Di `holdForApproval`, ganti `buildClientAwaitingEmail(facts, await findPatientLanguage(row.clientId)),` dengan `buildClientAwaitingEmail(facts, await findPatientLanguage(row.clientId), { paket: input.paket === true }),`.
- Di `settleConflict`, ganti blok:

  ```ts
    if (current?.status === SESSION_STATUS.CANCELLED) {
      if (await store.cancelApproved(appointmentId, now)) {
        await logging.audit('session.approval_cancelled', {
          userId: null,
          resource: 'session',
          resourceId: String(appointmentId),
          action: 'session.approval_cancelled',
          metadata: { refundStatus: store.REFUND_STATUS.NEEDED, raced: true, approvedBy },
        });
      }
  ```

  dengan:

  ```ts
    if (current?.status === SESSION_STATUS.CANCELLED) {
      // Sesi paket: uangnya melekat pada pembelian, jadi tidak ada refund untuk janji ini.
      const paket = await isPackageAppointmentSafe(appointmentId);
      const cancelled = paket
        ? await store.cancelApproved(appointmentId, now, null, false)
        : await store.cancelApproved(appointmentId, now);
      if (cancelled) {
        await logging.audit('session.approval_cancelled', {
          userId: null,
          resource: 'session',
          resourceId: String(appointmentId),
          action: 'session.approval_cancelled',
          metadata: { refundStatus: paket ? store.REFUND_STATUS.NONE : store.REFUND_STATUS.NEEDED, raced: true, approvedBy },
        });
      }
  ```

- Di `rejectAwaiting`, ganti:

  ```ts
    const claimed = await store.claimDecision(row.id, {
      state: store.APPROVAL_STATE.REJECTED,
      decidedBy: actor.id,
      decidedAt: now,
      rejectReason: reason,
    });
  ```

  dengan:

  ```ts
    // Sesi paket (spec 2026-12-08 §4): penolakan mengembalikan kuota, bukan uang.
    const paket = await isPackageAppointmentSafe(row.id);
    const decision: store.Decision = {
      state: store.APPROVAL_STATE.REJECTED,
      decidedBy: actor.id,
      decidedAt: now,
      rejectReason: reason,
    };
    const claimed = paket
      ? await store.claimDecision(row.id, decision, { refundOwed: false })
      : await store.claimDecision(row.id, decision);
  ```

  Lalu, masih di `rejectAwaiting`, ganti dua baris terakhirnya:

  ```ts
    await auditDecision(input, 'REJECTED', reason);
    await mailRejection(row);
  ```

  dengan:

  ```ts
    if (paket) await settlePackageSessionSafe(row.id, 'rejected', now);
    await auditDecision(input, 'REJECTED', reason);
    await mailRejection(row, paket);
  ```

- Ganti kepala `mailRejection`, `async function mailRejection(row: SessionRow): Promise<void> {`, dengan `async function mailRejection(row: SessionRow, paket = false): Promise<void> {`. Di dalam fungsi itu, ganti argumen kedua `      language,` (di dalam panggilan `buildClientRejectedEmail(`) dengan dua baris:

  ```ts
        language,
        { paket },
  ```

- Ganti seluruh fungsi `closeOnCancel` dengan:

  ```ts
  export async function closeOnCancel(
    appointmentId: number,
    actorId: string | null,
    now: Date = new Date(),
    refundOwed = true,
  ): Promise<boolean> {
    const decision: store.Decision = { state: store.APPROVAL_STATE.CANCELLED, decidedBy: actorId, decidedAt: now };
    const closed = refundOwed
      ? await store.claimDecision(appointmentId, decision)
      : await store.claimDecision(appointmentId, decision, { refundOwed: false });
    if (!closed) return false;

    await jobs.cancel({ hook: APPROVAL_REMINDER_HOOK, args: approvalReminderArgs(appointmentId) });
    await logging.audit('session.approval_cancelled', {
      userId: actorId,
      resource: 'session',
      resourceId: String(appointmentId),
      action: 'session.approval_cancelled',
      metadata: { refundStatus: refundOwed ? store.REFUND_STATUS.NEEDED : store.REFUND_STATUS.NONE },
    });
    return true;
  }
  ```

- Di `settleExternal`, ganti:

  ```ts
    if (status === SESSION_STATUS.CANCELLED) {
      await closeOnCancel(appointmentId, null, now);
      return;
    }
  ```

  dengan:

  ```ts
    if (status === SESSION_STATUS.CANCELLED) {
      if (await isPackageAppointmentSafe(appointmentId)) await closeOnCancel(appointmentId, null, now, false);
      else await closeOnCancel(appointmentId, null, now);
      return;
    }
  ```

- Di `finishRejection`, ganti `  if (!moved) return false;` dengan:

  ```ts
    if (!moved) return false;
    await settlePackageSessionSafe(approval.appointmentId, 'rejected');
  ```

- Di `notifyFinishedRejection`, ganti `  await mailRejection(row);` dengan `  await mailRejection(row, await isPackageAppointmentSafe(row.id));`.

(d) `src/services/payments/refund-on-cancel.ts`:
- Tambahkan impor: `import { isPackageAppointmentSafe } from '@/services/packages/session-hooks';`
- Di awal badan `flagRefundOnCancel`, sebelum `const owed = await markOwed(appointmentId, by, now);`, sisipkan:

  ```ts
    // Sesi paket (spec 2026-12-08 §4): uangnya melekat pada pembelian, bukan pada janji ini.
    // Permintaan persetujuan yang masih menunggu ditutup TANPA refund, dan tidak ada yang
    // disurati. Batal setelah batas waktu menghabiskan kuota, bukan uang.
    if (await isPackageAppointmentSafe(appointmentId)) {
      await closeOnCancel(appointmentId, by.userId, now, false);
      return false;
    }
  ```

- [ ] **Step 8: Pasang kait settle di jalur batal dan check-out**

`src/services/session/session.service.ts`:
- Tambahkan impor: `import { settlePackageSessionSafe } from '@/services/packages/session-hooks';`
- Di `transitionSession`, ganti:

  ```ts
    await syncSessionReminders(updated);
  ```

  dengan:

  ```ts
    await syncSessionReminders(updated);

    // Paket sesi: kuota kembali atau terpakai menurut batas waktu (spec 2026-12-08 §4).
    if (target === SESSION_STATUS.CANCELLED) await settlePackageSessionSafe(sessionId, 'cancelled');
    if (target === SESSION_STATUS.CHECK_OUT) await settlePackageSessionSafe(sessionId, 'checked_out');
  ```

- Di `bulkCancelSessions`, ganti:

  ```ts
      // A paid booking now has money to return. A failure here is logged, not thrown: the
  ```

  dengan:

  ```ts
      await settlePackageSessionSafe(id, 'cancelled');
      // A paid booking now has money to return. A failure here is logged, not thrown: the
  ```

`src/services/public/public-booking.service.ts`:
- Tambahkan impor: `import { settlePackageSessionSafe } from '@/services/packages/session-hooks';`
- Di `cancelPublicAppointment`, ganti `  await cancelAppointment(id);` dengan:

  ```ts
    await cancelAppointment(id);
    await settlePackageSessionSafe(id, 'cancelled');
  ```

- [ ] **Step 9: Lindungi tes lama dari kueri paket sungguhan, dan tambah tes penolakan sesi paket**

Tes-tes di bawah memanggil jalur yang kini memeriksa tabel paket, padahal `@/lib/db`-nya dimock atau DB-nya tidak dijamin hidup. Tambahkan blok ini tepat sesudah baris `import` terakhir di setiap berkas:

```ts
// Paket sesi (fase 2): jalur ini kini bertanya "sesi paket?" — di tes ini selalu bukan.
vi.mock('@/services/packages/session-hooks', () => ({
  isPackageAppointmentSafe: async () => false,
  settlePackageSessionSafe: async () => null,
}));
```

Berkas:
- `tests/payments/refund-on-cancel.test.ts`
- `tests/public-booking/cancel.test.ts`
- `tests/unit/approval/transition.test.ts`
- `tests/unit/session/reminder-hooks.test.ts`
- `tests/complete-in-progress/sessions.test.ts`
- `tests/unit/access-scope/bulk-sessions-clients-scope.test.ts`
- `tests/payments/displayed-equals-charged.test.ts`

`vi.mock` dikerek ke atas oleh vitest, jadi posisinya tidak penting.

Untuk `tests/unit/approval/service.test.ts`, tambahkan di **akhir** berkas mock yang bisa diatur, beserta tesnya:

```ts
// ── Paket sesi (spec 2026-12-08 §4): penolakan mengembalikan kuota, bukan uang ──
const paketHooks = vi.hoisted(() => ({
  isPackageAppointmentSafe: vi.fn(async () => false),
  settlePackageSessionSafe: vi.fn(async () => null),
}));
vi.mock('@/services/packages/session-hooks', () => paketHooks);

describe('rejectAwaiting untuk sesi paket', () => {
  it('klaim tanpa refund, kuota dikembalikan, email tanpa janji refund', async () => {
    paketHooks.isPackageAppointmentSafe.mockResolvedValueOnce(true);
    clinics.findClinicById.mockResolvedValue({ name: 'Klinik Sehat', email: 'klinik@sehat.test', telephone: null });

    await rejectAwaiting({ actor: PSIKOLOG as never, actorWpUserId: 34, row: row(), reason: 'x', now: NOW });

    expect(store.claimDecision).toHaveBeenCalledWith(
      7,
      { state: 'REJECTED', decidedBy: 'u_psi', decidedAt: NOW, rejectReason: 'x' },
      { refundOwed: false },
    );
    expect(paketHooks.settlePackageSessionSafe).toHaveBeenCalledWith(7, 'rejected', NOW);
    const sent = email.sendEmail.mock.calls[0][0] as { text: string };
    expect(sent.text).toContain('kembali ke kuota paket Anda');
    expect(sent.text).not.toContain('dikembalikan oleh');
  });
});
```

- [ ] **Step 10: Jalankan semua tes yang tersentuh**

Run: `npx vitest run tests/unit/packages tests/unit/approval tests/payments/refund-on-cancel.test.ts tests/public-booking tests/unit/session tests/complete-in-progress tests/unit/access-scope tests/payments/displayed-equals-charged.test.ts && npx tsc --noEmit`
Expected: semua PASS, tsc 0 error.

Kalau ada berkas tes **lain** gagal dengan `Cannot read properties of undefined (reading 'findUnique')` dari `package-purchases.repo`, tambahkan blok mock Step 9 ke berkas itu. Jangan mengubah kode produksi untuk itu.

- [ ] **Step 11: Commit**

```bash
git add src/services/packages/session-hooks.ts src/services/approval/store.ts src/services/approval/service.ts src/services/approval/emails.ts src/services/payments/refund-on-cancel.ts src/services/session/session.service.ts src/services/public/public-booking.service.ts tests/unit/packages tests/unit/approval/service.test.ts tests/payments/refund-on-cancel.test.ts tests/public-booking/cancel.test.ts tests/unit/approval/transition.test.ts tests/unit/session/reminder-hooks.test.ts tests/complete-in-progress/sessions.test.ts tests/unit/access-scope/bulk-sessions-clients-scope.test.ts tests/payments/displayed-equals-charged.test.ts
git commit -m "feat(paket-sesi): kait settle kuota dan pengecualian refund untuk sesi paket

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 4: Pemeriksa slot paket dan katalog paket publik

**Files:**
- Create:
  - `src/services/packages/slots.ts`
  - `src/services/packages/public.service.ts`
  - `src/services/packages/public-validation.ts`
  - `src/app/api/v1/public/professionals/[id]/packages/route.ts`
  - `src/app/api/v1/public/packages/[id]/slots/route.ts`
- Modify:
  - `src/services/public/public-catalog.service.ts` (`getPublicSlotsForRange` → `slotsForRange`)
  - `src/services/packages/service.ts` (`export` pada `toViews`)
  - `src/services/packages/errors.ts`
- Test: `tests/services/packages-public.test.ts`

**Interfaces:**
- Consumes:
  - `generateSlots(doctorId, date, serviceId, clinicId)`
  - `googleBusyForRange({ professionalId, from, to, timeZone, cache })`
  - `isTooSoon`
  - `listPackageRows`, `findPackageRow` (fase 1)
  - `toViews` (fase 1)
  - `findMappingsByIds`
  - `buildUsdQuote`, `toUsdView`, `XENDIT_ONLY`
  - `lastSchedulableDate`, `validityLastDate`, `DEFAULT_SESSION_MINUTES`
- Produces:
  - `slotsForRange(opts: { doctor: WpDoctor; professionalId: number; clinicId: bigint; durationMinutes: number | null; from: string; to: string; now: Date }): Promise<PublicDaySlots[]>` (public-catalog)
  - `type SlotTarget = { doctorId: number; clinicId: number; serviceId: number; durationMinutes: number }`
  - `type SlotVerdict = 'ok' | 'too_soon' | 'beyond_validity' | 'taken'`
  - `checkPackageSlot(target, slot: { date; startTime; lastDate; timeZone }, now?): Promise<SlotVerdict>`
  - `packageSlotsForRange(target, range: { from; to; lastDate }, now?): Promise<PublicDaySlots[]>`
  - `slotProblem(verdict: Exclude<SlotVerdict, 'ok'>, at: Record<string, string>): PackageError`
  - `hhmmss(t: string): string`, `plusMinutes(time: string, minutes: number): string`
  - `type PublicPackage` (lihat Kontrak)
  - `listPublicPackages(professionalId: number, clinicId?: number): Promise<PublicPackage[] | null>`
  - `slotsForPackageItem(packageId, packageItemId, from, to, now?): Promise<{ packageItemId: string; lastDate: string; days: PublicDaySlots[] } | null>`
  - `packagePaymentDisplay(name: string, priceIdr: number, priceUsd: string | null, settings: ClinicPaymentSettings): { paymentMethods: PaymentMethod[]; usd: PublicUsdView | null }`
  - Dari `public-validation.ts`: `DATE_RE`, `TIME_RE`, `PACKAGE_ID_RE`, `slotRangeSchema`
  - `PackageError` mendapat `code?`/`message?` di `not_found` dan `extra?` di `conflict`/`unprocessable`

- [ ] **Step 1: Tulis tes yang gagal**

```ts
// tests/services/packages-public.test.ts
/**
 * Paket di halaman booking, dan pemeriksa slot sesi paket.
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §3
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { notInternational, type ClinicPaymentSettings } from '@/services/payments/intl-pricing';

const pkgRepo = vi.hoisted(() => ({ listPackageRows: vi.fn(), findPackageRow: vi.fn() }));
vi.mock('@/repositories/packages.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/packages.repo')>()), ...pkgRepo }));
const services = vi.hoisted(() => ({ findMappingsByIds: vi.fn() }));
vi.mock('@/repositories/wp/services.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/services.repo')>()), ...services }));
const doctors = vi.hoisted(() => ({ findDoctorById: vi.fn() }));
vi.mock('@/repositories/wp/doctors.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/doctors.repo')>()), ...doctors }));
const pay = vi.hoisted(() => ({ resolveClinicPaymentManyForDisplay: vi.fn(), resolveClinicPayment: vi.fn() }));
vi.mock('@/services/payments/clinic-payment.service', async (orig) => ({ ...(await orig<typeof import('@/services/payments/clinic-payment.service')>()), ...pay }));
const avail = vi.hoisted(() => ({ generateSlots: vi.fn() }));
vi.mock('@/services/professional/availability.service', async (orig) => ({ ...(await orig<typeof import('@/services/professional/availability.service')>()), ...avail }));
const google = vi.hoisted(() => ({ googleBusyForRange: vi.fn() }));
vi.mock('@/services/integrations/google-busy.service', () => google);
const catalog = vi.hoisted(() => ({ slotsForRange: vi.fn() }));
vi.mock('@/services/public/public-catalog.service', () => catalog);

import { listPublicPackages, slotsForPackageItem } from '@/services/packages/public.service';
import { checkPackageSlot } from '@/services/packages/slots';

const ITEM1 = 'clitem00000000000000000001';
const ITEM2 = 'clitem00000000000000000002';
const PKG = 'clpaket0000000000000000001';

const pkgRow = (over: Record<string, unknown> = {}) => ({
  id: PKG, doctorId: 34n, clinicId: 4n, name: 'Paket Terapi 4 Sesi', description: 'Empat pertemuan.',
  price: 1_500_000, priceUsd: null, validityDays: 90, isActive: true, isPublic: true, createdBy: 'u',
  createdAt: new Date('2026-12-01T00:00:00Z'), updatedAt: new Date('2026-12-01T00:00:00Z'),
  items: [
    { id: ITEM1, packageId: PKG, mappingId: 501n, quantity: 1, sortOrder: 0 },
    { id: ITEM2, packageId: PKG, mappingId: 502n, quantity: 3, sortOrder: 1 },
  ],
  _count: { purchases: 0 },
  ...over,
});
const mapping = (id: number, serviceId: number, name: string, charges: string, over: Record<string, unknown> = {}) => ({
  id: BigInt(id), serviceId: BigInt(serviceId), doctorId: 34n, clinicId: 4n, name, type: null, category: null, charges,
  durationMinutes: 60, telemedService: null, isPublic: false, isActive: true, nameAlias: null, optionOf: null, priceUsd: null, extra: null,
  ...over,
});
const intl: ClinicPaymentSettings = {
  clinicId: 4, international: true, methods: ['xendit', 'paypal', 'card'], rate: new Prisma.Decimal(16000),
  markupPercent: new Prisma.Decimal(0), fixedFeeIdr: new Prisma.Decimal(0),
  source: { fxRate: 'clinic', markupPercent: 'default', fixedFeeIdr: 'default' }, problems: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  doctors.findDoctorById.mockResolvedValue({ id: 34n, status: 'ACTIVE', timezone: 'Asia/Jakarta', firstName: 'Dianda', lastName: null, displayName: 'Dianda' });
  services.findMappingsByIds.mockResolvedValue([mapping(501, 3001, 'Tes Psikologi', '300000'), mapping(502, 3002, 'Konseling Individu', '425000')]);
  pay.resolveClinicPaymentManyForDisplay.mockResolvedValue(new Map([[4, notInternational(4)]]));
  google.googleBusyForRange.mockResolvedValue({});
});

describe('listPublicPackages', () => {
  it('paket aktif dan publik, berisi layanan tidak publik pun boleh', async () => {
    pkgRepo.listPackageRows.mockResolvedValue([pkgRow()]);
    const list = await listPublicPackages(34, 4);
    expect(pkgRepo.listPackageRows).toHaveBeenCalledWith({ doctorId: 34n, clinicId: 4n, includeInactive: false });
    expect(list).toEqual([
      {
        id: PKG, clinicId: 4, name: 'Paket Terapi 4 Sesi', description: 'Empat pertemuan.', price: 1_500_000, priceUsd: null,
        normalPrice: 1_575_000, savings: 75_000, validityDays: 90, totalSessions: 4,
        items: [
          { id: ITEM1, serviceId: 3001, name: 'Tes Psikologi', durationMinutes: 60, quantity: 1 },
          { id: ITEM2, serviceId: 3002, name: 'Konseling Individu', durationMinutes: 60, quantity: 3 },
        ],
        paymentMethods: ['xendit'], usd: null,
      },
    ]);
  });
  it('paket tidak publik, atau berisi layanan nonaktif, disembunyikan', async () => {
    pkgRepo.listPackageRows.mockResolvedValue([pkgRow({ isPublic: false }), pkgRow({ id: 'clpaket0000000000000000002' })]);
    services.findMappingsByIds.mockResolvedValue([mapping(501, 3001, 'Tes', '300000'), mapping(502, 3002, 'Konseling', '425000', { isActive: false })]);
    expect(await listPublicPackages(34, 4)).toEqual([]);
  });
  it('psikolog tidak aktif: null (404)', async () => {
    doctors.findDoctorById.mockResolvedValue({ id: 34n, status: 'INACTIVE' });
    expect(await listPublicPackages(34, 4)).toBeNull();
  });
  it('klinik internasional, harga dolar: metode lengkap dan usd dari harga paket', async () => {
    pkgRepo.listPackageRows.mockResolvedValue([pkgRow({ priceUsd: new Prisma.Decimal('90.00') })]);
    pay.resolveClinicPaymentManyForDisplay.mockResolvedValue(new Map([[4, intl]]));
    const [p] = (await listPublicPackages(34, 4))!;
    expect(p.priceUsd).toBe('90.00');
    expect(p.paymentMethods).toEqual(['xendit', 'paypal', 'card']);
    expect(p.usd?.price).toBe('90.00');
  });
});

describe('checkPackageSlot', () => {
  const target = { doctorId: 34, clinicId: 4, serviceId: 3002, durationMinutes: 60 };
  const now = new Date('2026-12-08T03:00:00Z'); // 10:00 WIB
  const at = (date: string, startTime: string, lastDate = '2027-01-31') => ({ date, startTime, lastDate, timeZone: 'Asia/Jakarta' });

  it('terlalu dekat', async () => {
    expect(await checkPackageSlot(target, at('2026-12-08', '10:30:00'), now)).toBe('too_soon');
  });
  it('melewati masa berlaku', async () => {
    expect(await checkPackageSlot(target, at('2026-12-20', '10:00:00', '2026-12-18'), now)).toBe('beyond_validity');
  });
  it('tidak ada di slot yang tersedia', async () => {
    avail.generateSlots.mockResolvedValue([{ date: '2026-12-10', startTime: '11:00:00', endTime: '12:00:00' }]);
    expect(await checkPackageSlot(target, at('2026-12-10', '10:00:00'), now)).toBe('taken');
    expect(avail.generateSlots).toHaveBeenCalledWith(34, '2026-12-10', 3002, 4);
  });
  it('Google sibuk (tanpa cache)', async () => {
    avail.generateSlots.mockResolvedValue([{ date: '2026-12-10', startTime: '10:00:00', endTime: '11:00:00' }]);
    google.googleBusyForRange.mockResolvedValue({ '2026-12-10': [{ start: 630, end: 660 }] });
    expect(await checkPackageSlot(target, at('2026-12-10', '10:00:00'), now)).toBe('taken');
    expect(google.googleBusyForRange).toHaveBeenCalledWith(expect.objectContaining({ cache: false }));
  });
  it('lolos', async () => {
    avail.generateSlots.mockResolvedValue([{ date: '2026-12-10', startTime: '10:00:00', endTime: '11:00:00' }]);
    expect(await checkPackageSlot(target, at('2026-12-10', '10:00'), now)).toBe('ok');
  });
});

describe('slotsForPackageItem', () => {
  it('rentang dipotong di batas masa berlaku', async () => {
    pkgRepo.findPackageRow.mockResolvedValue(pkgRow({ validityDays: 10 }));
    catalog.slotsForRange.mockResolvedValue([]);
    const r = await slotsForPackageItem(PKG, ITEM2, '2026-12-08', '2026-12-21', new Date('2026-12-08T03:00:00Z'));
    expect(r).toEqual({ packageItemId: ITEM2, lastDate: '2026-12-18', days: [] });
    expect(catalog.slotsForRange).toHaveBeenCalledWith(expect.objectContaining({ clinicId: 4n, durationMinutes: 60, from: '2026-12-08', to: '2026-12-18' }));
  });
  it('item asing atau paket tidak publik: null', async () => {
    pkgRepo.findPackageRow.mockResolvedValue(pkgRow());
    expect(await slotsForPackageItem(PKG, 'clitemasing00000000000001', '2026-12-08', '2026-12-21')).toBeNull();
    pkgRepo.findPackageRow.mockResolvedValue(pkgRow({ isPublic: false }));
    expect(await slotsForPackageItem(PKG, ITEM2, '2026-12-08', '2026-12-21')).toBeNull();
  });
});
```

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `npx vitest run tests/services/packages-public.test.ts`
Expected: FAIL, modul `@/services/packages/public.service` tidak ditemukan.

- [ ] **Step 3: Pisahkan `slotsForRange` dari `getPublicSlotsForRange`**

Di `src/services/public/public-catalog.service.ts`, ganti seluruh fungsi `getPublicSlotsForRange` (dari `export async function getPublicSlotsForRange(opts: {` sampai kurung kurawal penutupnya, tepat sebelum `export interface PublicProfessionalSummary`) dengan:

```ts
export async function getPublicSlotsForRange(opts: {
  professionalId: number;
  serviceId: number;
  from: string;
  to: string;
  clinicId?: number;
  now?: Date;
}): Promise<PublicDaySlots[] | null> {
  const resolved = await resolvePublicServiceMapping(
    opts.professionalId,
    opts.serviceId,
    opts.clinicId,
  );
  if (!resolved) return null;
  const { doctor, mapping } = resolved;

  return slotsForRange({
    doctor,
    professionalId: opts.professionalId,
    clinicId: BigInt(mapping.clinicId),
    durationMinutes: mapping.durationMinutes ?? null,
    from: opts.from,
    to: opts.to,
    now: opts.now ?? new Date(),
  });
}

/**
 * Inti getPublicSlotsForRange: satu psikolog, satu klinik, satu durasi. Diekspor untuk paket
 * sesi (spec 2026-12-08 §3), yang layanannya boleh tidak publik sehingga tidak bisa lewat
 * resolvePublicServiceMapping. Aturannya tetap satu: jadwal, libur, janji, Google, jeda,
 * dan isTooSoon.
 */
export async function slotsForRange(opts: {
  doctor: WpDoctor;
  professionalId: number;
  clinicId: bigint;
  durationMinutes: number | null;
  from: string;
  to: string;
  now: Date;
}): Promise<PublicDaySlots[]> {
  const doctorId = BigInt(opts.professionalId);

  const [sessions, blockedByDate, crossBreaks] = await Promise.all([
    listClinicSessions({ clinicId: opts.clinicId, doctorId }),
    // One collector owns off days, bookings and Google Calendar busy blocks, so
    // this page and the staff calendar cannot disagree. The timezone is the
    // professional's own: Google answers in UTC instants, and everything else
    // here is local wall-clock.
    collectBlockedRanges({
      doctorId: opts.professionalId,
      from: opts.from,
      to: opts.to,
      timeZone: opts.doctor.timezone ?? undefined,
    }),
    // Same rule as generateSlots: only a psychologist who approves each booking gets
    // long services that run on through their breaks.
    requiresApproval(opts.professionalId),
  ]);

  return eachDate(opts.from, opts.to).map((date) => {
    // null is a full-day closure and is not the same answer as `[]`, which is an
    // open day with nothing blocked.
    const blocked = blockedByDate[date];
    if (blocked === null) return { date, slots: [] };

    const day = dayOfWeekFor(date);
    const windows = sessions
      .filter((s) => s.day === day && s.startTime !== null && s.endTime !== null)
      .map((s) => ({
        startTime: s.startTime as string,
        endTime: s.endTime as string,
        slotDurationMinutes: s.slotDurationMinutes,
      }));

    const slots = buildDaySlots({
      windows,
      blocked,
      durationMinutes: opts.durationMinutes ?? undefined,
      crossBreaks,
    });

    return {
      date,
      slots: slots
        .filter((s) => !isTooSoon(date, s.startTime, opts.now, MIN_BOOKING_NOTICE_MINUTES))
        .map((s) => ({ date, startTime: s.startTime, endTime: s.endTime })),
    };
  });
}
```

- [ ] **Step 4: Ekspor `toViews`, perluas `PackageError`, tulis `public-validation.ts`, `slots.ts`, `public.service.ts`**

Di `src/services/packages/service.ts`, ganti `async function toViews(rows: repo.PackageRow[]): Promise<PackageView[]> {` dengan `export async function toViews(rows: repo.PackageRow[]): Promise<PackageView[]> {`.

Ganti isi tipe di `src/services/packages/errors.ts` dengan:

```ts
export type PackageError =
  | { _tag: 'validation'; errors: Record<string, string[]> }
  | { _tag: 'not_found'; code?: string; message?: string }
  | { _tag: 'forbidden'; code: string; message: string }
  | { _tag: 'bad_request'; code: string; message: string }
  | { _tag: 'unprocessable'; code: string; message: string; field?: string; extra?: Record<string, unknown> }
  | { _tag: 'conflict'; code: string; message: string; extra?: Record<string, unknown> };
```

(`isPackageError` di bawahnya tidak berubah.)

```ts
// src/services/packages/public-validation.ts
/**
 * Bentuk permintaan API publik paket sesi (spec 2026-12-08 §3, §4). Skema pembelian
 * ditambahkan di Task 6, skema jawaban OpenAPI di Task 13.
 */
import { z } from 'zod';

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Halaman booking mengirim `HH:MM`; `HH:MM:SS` diterima untuk pemanggil API. */
export const TIME_RE = /^\d{2}:\d{2}(:\d{2})?$/;
export const PACKAGE_ID_RE = /^[a-z0-9]{10,40}$/;
export const MAX_SLOT_RANGE_DAYS = 31;

export const slotRangeSchema = z
  .object({
    from: z.string().regex(DATE_RE, 'from harus YYYY-MM-DD'),
    to: z.string().regex(DATE_RE, 'to harus YYYY-MM-DD'),
  })
  .refine((r) => r.from <= r.to, { message: 'from harus sebelum atau sama dengan to' })
  .refine((r) => (Date.parse(r.to) - Date.parse(r.from)) / 86_400_000 < MAX_SLOT_RANGE_DAYS, {
    message: 'Rentang tanggal paling panjang 31 hari',
  });
```

```ts
// src/services/packages/slots.ts
/**
 * Slot untuk sesi paket. Aturannya SAMA dengan booking publik (spec 2026-12-08 §3):
 * isTooSoon, jam praktik, libur, janji lain, Google Calendar (tanpa cache saat menulis),
 * jeda, dan batas tanggal (pemesanan publik atau masa berlaku). Bedanya satu: layanan
 * paket boleh tidak publik, jadi pemeriksaannya lewat generateSlots, bukan pembaca publik.
 */
import { PROFESSIONAL_STATUS, findDoctorById } from '@/repositories/wp/doctors.repo';
import { isTooSoon } from '@/services/booking/booking-policy';
import { toMinutes } from '@/services/booking/slot-math';
import { googleBusyForRange } from '@/services/integrations/google-busy.service';
import { generateSlots } from '@/services/professional/availability.service';
import { slotsForRange, type PublicDaySlots } from '@/services/public/public-catalog.service';
import type { PackageError } from './errors';

export type SlotTarget = { doctorId: number; clinicId: number; serviceId: number; durationMinutes: number };
export type SlotVerdict = 'ok' | 'too_soon' | 'beyond_validity' | 'taken';

const pad = (n: number) => String(n).padStart(2, '0');

/** `HH:MM` → `HH:MM:SS`. */
export function hhmmss(t: string): string {
  return t.length === 5 ? `${t}:00` : t;
}

/** Jam + menit, tanpa membungkus tengah malam (pembanding tumpang tindih tetap benar). */
export function plusMinutes(time: string, minutes: number): string {
  const total = toMinutes(time) + minutes;
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}:00`;
}

export async function packageSlotsForRange(
  target: SlotTarget,
  range: { from: string; to: string; lastDate: string },
  now: Date = new Date(),
): Promise<PublicDaySlots[]> {
  const doctor = await findDoctorById(BigInt(target.doctorId));
  if (!doctor || doctor.status !== PROFESSIONAL_STATUS.ACTIVE) return [];
  if (range.from > range.lastDate) return [];
  const to = range.to < range.lastDate ? range.to : range.lastDate;
  return slotsForRange({
    doctor,
    professionalId: target.doctorId,
    clinicId: BigInt(target.clinicId),
    durationMinutes: target.durationMinutes,
    from: range.from,
    to,
    now,
  });
}

export async function checkPackageSlot(
  target: SlotTarget,
  slot: { date: string; startTime: string; lastDate: string; timeZone: string },
  now: Date = new Date(),
): Promise<SlotVerdict> {
  if (isTooSoon(slot.date, slot.startTime, now)) return 'too_soon';
  if (slot.date > slot.lastDate) return 'beyond_validity';

  const free = await generateSlots(target.doctorId, slot.date, target.serviceId, target.clinicId);
  const hhmm = slot.startTime.slice(0, 5);
  if (!free.some((s) => s.startTime.slice(0, 5) === hhmm)) return 'taken';

  // Langsung ke Google, bukan cache: ini pemeriksaan terakhir sebelum jam klien dikunci.
  // googleBusyForRange gagal-terbuka, jadi gangguan Google tidak menghentikan penjualan.
  const busy = await googleBusyForRange({
    professionalId: target.doctorId,
    from: slot.date,
    to: slot.date,
    timeZone: slot.timeZone,
    cache: false,
  });
  const start = toMinutes(slot.startTime);
  const end = start + target.durationMinutes;
  if ((busy[slot.date] ?? []).some((b) => b.start < end && b.end > start)) return 'taken';
  return 'ok';
}

/** Galat untuk jawaban 409/422 yang menyebut sesi mana (`packageItemId`/`purchaseItemId`, `date`, `startTime`). */
export function slotProblem(verdict: Exclude<SlotVerdict, 'ok'>, at: Record<string, string>): PackageError {
  switch (verdict) {
    case 'too_soon':
      return {
        _tag: 'conflict',
        code: 'booking_too_soon',
        message: 'Jadwal ini terlalu dekat untuk dipesan online. Pilih jam yang lebih siang.',
        extra: at,
      };
    case 'beyond_validity':
      return { _tag: 'unprocessable', code: 'beyond_validity', message: 'Tanggal ini melewati masa berlaku paket.', extra: at };
    case 'taken':
      return { _tag: 'conflict', code: 'slot_taken', message: 'Jadwal ini baru saja terisi. Pilih jam lain.', extra: at };
  }
}
```

```ts
// src/services/packages/public.service.ts
/**
 * Paket di halaman booking publik (spec 2026-12-08 §3): yang aktif dan publik, dan hanya
 * kalau SEMUA layanannya masih bisa dipesan. Harga dan metode bayar dihitung seperti
 * layanan: dolar hanya untuk klinik internasional berkurs.
 */
import { Prisma } from '@prisma/client';
import { DEFAULT_TIMEZONE } from '@/lib/time';
import type { PaymentMethod } from '@/lib/wp-endpoint';
import { findPackageRow, listPackageRows } from '@/repositories/packages.repo';
import { PROFESSIONAL_STATUS, findDoctorById } from '@/repositories/wp/doctors.repo';
import { findMappingsByIds } from '@/repositories/wp/services.repo';
import { idrFromUsd } from '@/repositories/wp/usd-price-marker';
import { resolveClinicPaymentManyForDisplay } from '@/services/payments/clinic-payment.service';
import {
  XENDIT_ONLY,
  buildUsdQuote,
  notInternational,
  toUsdView,
  type ClinicPaymentSettings,
  type PublicUsdView,
} from '@/services/payments/intl-pricing';
import type { PublicDaySlots } from '@/services/public/public-catalog.service';
import { DEFAULT_SESSION_MINUTES } from './allocation';
import { lastSchedulableDate, validityLastDate } from './policy';
import { toViews, type PackageView } from './service';
import { packageSlotsForRange } from './slots';

export type PublicPackage = {
  id: string;
  clinicId: number;
  name: string;
  description: string | null;
  price: number;
  priceUsd: string | null;
  normalPrice: number;
  savings: number;
  validityDays: number | null;
  totalSessions: number;
  items: { id: string; serviceId: number; name: string; durationMinutes: number; quantity: number }[];
  paymentMethods: PaymentMethod[];
  usd: PublicUsdView | null;
};

/** Metode dan tampilan dolar satu baris order paket — persis yang nanti ditagih (tanpa pajak). */
export function packagePaymentDisplay(
  name: string,
  priceIdr: number,
  priceUsd: string | null,
  settings: ClinicPaymentSettings,
): { paymentMethods: PaymentMethod[]; usd: PublicUsdView | null } {
  if (!settings.methods.includes('paypal')) return { paymentMethods: [...XENDIT_ONLY], usd: null };
  const quote = buildUsdQuote([{ name, price: priceIdr, ...(priceUsd ? { priceUsd } : {}) }], [], settings);
  if (quote === null) return { paymentMethods: [...XENDIT_ONLY], usd: null };
  return { paymentMethods: [...settings.methods], usd: toUsdView(quote) };
}

function toPublic(v: PackageView, settings: ClinicPaymentSettings): PublicPackage {
  const price =
    v.priceUsd !== null && settings.rate !== null ? idrFromUsd(new Prisma.Decimal(v.priceUsd), settings.rate) : v.price;
  return {
    id: v.id,
    clinicId: v.clinicId,
    name: v.name,
    description: v.description,
    price,
    priceUsd: v.priceUsd,
    normalPrice: v.normalPrice,
    savings: v.savings,
    validityDays: v.validityDays,
    totalSessions: v.totalSessions,
    items: v.items.map((i) => ({
      id: i.id,
      serviceId: i.serviceId ?? 0,
      name: i.name,
      durationMinutes: i.durationMinutes ?? DEFAULT_SESSION_MINUTES,
      quantity: i.quantity,
    })),
    ...packagePaymentDisplay(v.name, price, v.priceUsd, settings),
  };
}

export async function listPublicPackages(professionalId: number, clinicId?: number): Promise<PublicPackage[] | null> {
  const doctor = await findDoctorById(BigInt(professionalId));
  if (!doctor || doctor.status !== PROFESSIONAL_STATUS.ACTIVE) return null;
  const rows = await listPackageRows({
    doctorId: BigInt(professionalId),
    clinicId: clinicId !== undefined ? BigInt(clinicId) : undefined,
    includeInactive: false,
  });
  const views = (await toViews(rows)).filter(
    (v) => v.isActive && v.isPublic && v.items.length > 0 && v.items.every((i) => i.available),
  );
  const settings = await resolveClinicPaymentManyForDisplay(views.map((v) => v.clinicId));
  return views.map((v) => toPublic(v, settings.get(v.clinicId) ?? notInternational(v.clinicId)));
}

export async function slotsForPackageItem(
  packageId: string,
  packageItemId: string,
  from: string,
  to: string,
  now: Date = new Date(),
): Promise<{ packageItemId: string; lastDate: string; days: PublicDaySlots[] } | null> {
  const row = await findPackageRow(packageId);
  if (!row || !row.isActive || !row.isPublic) return null;
  const item = row.items.find((i) => i.id === packageItemId);
  if (!item) return null;
  const m = (await findMappingsByIds([item.mappingId])).find((x) => x.id === item.mappingId);
  if (!m || !m.isActive || m.doctorId !== row.doctorId || m.clinicId !== row.clinicId || m.optionOf?.removed === true) {
    return null;
  }
  const doctor = await findDoctorById(row.doctorId);
  const tz = doctor?.timezone || DEFAULT_TIMEZONE;
  const lastDate = lastSchedulableDate(now, validityLastDate(now, row.validityDays, tz), tz);
  const days = await packageSlotsForRange(
    {
      doctorId: Number(row.doctorId),
      clinicId: Number(row.clinicId),
      serviceId: Number(m.serviceId),
      durationMinutes: m.durationMinutes ?? DEFAULT_SESSION_MINUTES,
    },
    { from, to, lastDate },
    now,
  );
  return { packageItemId, lastDate, days };
}
```

- [ ] **Step 5: Tulis dua rute publik**

```ts
// src/app/api/v1/public/professionals/[id]/packages/route.ts
/**
 * GET /api/v1/public/professionals/{id}/packages?clinicId= — paket aktif dan publik
 * psikolog ini (spec 2026-12-08 §3).
 */
import { NextRequest, NextResponse } from 'next/server';
import { badRequest, notFound } from '@/lib/problem-details';
import { listPublicPackages } from '@/services/packages/public.service';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const id = Number(params.id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    const p = notFound('professional_not_found', 'No active professional with that id');
    return NextResponse.json(p, { status: p.status });
  }
  const clinicParam = req.nextUrl.searchParams.get('clinicId');
  const clinicId = clinicParam === null ? undefined : Number(clinicParam);
  if (clinicId !== undefined && (!Number.isSafeInteger(clinicId) || clinicId <= 0)) {
    const p = badRequest('invalid_clinic', 'clinicId must be a positive integer');
    return NextResponse.json(p, { status: p.status });
  }
  try {
    const data = await listPublicPackages(id, clinicId);
    if (data === null) {
      const p = notFound('professional_not_found', 'No active professional with that id');
      return NextResponse.json(p, { status: p.status });
    }
    return NextResponse.json({ data });
  } catch (err) {
    console.error('[public/professionals/packages] error:', err);
    return NextResponse.json({ type: 'about:blank', title: 'Internal Server Error', status: 500 }, { status: 500 });
  }
}
```

```ts
// src/app/api/v1/public/packages/[id]/slots/route.ts
/**
 * GET /api/v1/public/packages/{id}/slots?packageItemId=&from=&to= — jam yang bisa dipesan
 * untuk satu layanan paket, sebelum membeli (wizard "Atur jadwal"). Spec 2026-12-08 §3.
 */
import { NextRequest, NextResponse } from 'next/server';
import { badRequest, notFound } from '@/lib/problem-details';
import { PACKAGE_ID_RE, slotRangeSchema } from '@/services/packages/public-validation';
import { slotsForPackageItem } from '@/services/packages/public.service';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const q = req.nextUrl.searchParams;
  const packageItemId = q.get('packageItemId') ?? '';
  if (!PACKAGE_ID_RE.test(params.id) || !PACKAGE_ID_RE.test(packageItemId)) {
    const p = notFound('package_not_found', 'Paket tidak ditemukan');
    return NextResponse.json(p, { status: p.status });
  }
  const range = slotRangeSchema.safeParse({ from: q.get('from'), to: q.get('to') });
  if (!range.success) {
    const p = badRequest('invalid_range', range.error.issues[0]?.message ?? 'Rentang tanggal tidak sah');
    return NextResponse.json(p, { status: p.status });
  }
  try {
    const data = await slotsForPackageItem(params.id, packageItemId, range.data.from, range.data.to);
    if (data === null) {
      const p = notFound('package_not_found', 'Paket tidak ditemukan');
      return NextResponse.json(p, { status: p.status });
    }
    return NextResponse.json({ data });
  } catch (err) {
    console.error('[public/packages/slots] error:', err);
    return NextResponse.json({ type: 'about:blank', title: 'Internal Server Error', status: 500 }, { status: 500 });
  }
}
```

- [ ] **Step 6: Jalankan, pastikan lolos**

Run: `npx vitest run tests/services/packages-public.test.ts tests/services/packages.service.test.ts tests/payments/public-catalog-payment.test.ts tests/public-booking && npx tsc --noEmit`
Expected: semua PASS (13 tes baru; tes katalog publik lama tetap hijau), tsc 0 error.

- [ ] **Step 7: Commit**

```bash
git add src/services/packages/slots.ts src/services/packages/public.service.ts src/services/packages/public-validation.ts src/services/packages/service.ts src/services/packages/errors.ts src/services/public/public-catalog.service.ts "src/app/api/v1/public/professionals/[id]/packages/route.ts" "src/app/api/v1/public/packages/[id]/slots/route.ts" tests/services/packages-public.test.ts
git commit -m "feat(paket-sesi): katalog paket publik dan pemeriksa slot sesi paket

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Penulis status janji paket dan job batal-tak-dibayar

**Files:**
- Create: `src/services/packages/appointments.ts`, `src/services/packages/unpaid.ts`
- Modify:
  - `src/lib/jobs/client.ts` (`JobHook`)
  - `src/app/api/v1/webhooks/wordpress-jobs/route.ts`
  - `tests/unit/approval/status-writers-invariant.test.ts`
- Test: `tests/unit/packages/appointments.test.ts`, `tests/services/packages-unpaid.test.ts`

**Interfaces:**
- Consumes:
  - `cancelAppointment`
  - `closeOnCancel(id, actorId, now, refundOwed)` (Task 3)
  - Dari repo Task 2: `findPurchase`, `cancelPendingPurchase`, `resolveSession`, `PURCHASE_STATUS`, `SESSION_QUOTA_STATUS`, `PurchaseRow`
  - `listSessionsByIds`, `findApprovals`, `unpaidBookingTtlMinutes`, `registerJobHandler`, `jobs`
- Produces:
  - `cancelPackageAppointment(appointmentId: number, actorId?: string | null, now?: Date): Promise<void>`
  - `PACKAGE_UNPAID_CANCEL_HOOK = 'praktiqu_package_unpaid_cancel'`
  - `PACKAGE_UNPAID_CANCEL_EVENT = 'package.unpaid_cancel'`
  - `schedulePackageUnpaidCancel(purchaseId: string, now?: Date): Promise<void>` (tidak pernah melempar)
  - `type PurchaseCancelReason = 'unpaid' | 'payment_failed' | 'checkout_failed'`
  - `cancelPurchaseIfUnpaid(purchaseId: string, reason: PurchaseCancelReason, now?: Date): Promise<boolean>`
  - `releaseSessions(purchase: PurchaseRow, now: Date): Promise<void>`
  - `handlePackageUnpaidCancel(data: Record<string, unknown>): Promise<void>`

- [ ] **Step 1: Tulis tes yang gagal**

```ts
// tests/unit/packages/appointments.test.ts
/**
 * Penulisan status janji paket (satu berkas, terdaftar di status-writers-invariant).
 * confirmPackageAppointment ditambahkan di Task 7.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const writes = vi.hoisted(() => ({ cancelAppointment: vi.fn(), setAppointmentStatus: vi.fn() }));
vi.mock('@/repositories/wp/appointments.write', () => writes);
const approval = vi.hoisted(() => ({
  closeOnCancel: vi.fn(), shouldHoldForApproval: vi.fn(), holdForApproval: vi.fn(), completeApproval: vi.fn(),
}));
vi.mock('@/services/approval/service', () => approval);

import { cancelPackageAppointment } from '@/services/packages/appointments';

beforeEach(() => vi.clearAllMocks());

describe('cancelPackageAppointment', () => {
  it('batal lewat plugin, lalu permintaan persetujuan ditutup TANPA refund', async () => {
    const now = new Date('2026-12-09T03:00:00Z');
    await cancelPackageAppointment(7, 'u_staf', now);
    expect(writes.cancelAppointment).toHaveBeenCalledWith(7);
    expect(approval.closeOnCancel).toHaveBeenCalledWith(7, 'u_staf', now, false);
  });
});
```

```ts
// tests/services/packages-unpaid.test.ts
/**
 * Pembelian paket yang tidak dibayar dilepas setelah TTL (spec 2026-12-08 §3).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const repo = vi.hoisted(() => ({ findPurchase: vi.fn(), cancelPendingPurchase: vi.fn(), resolveSession: vi.fn() }));
vi.mock('@/repositories/package-purchases.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/package-purchases.repo')>()), ...repo }));
const db = vi.hoisted(() => ({ prisma: { paymentOrder: { findFirst: vi.fn() } } }));
vi.mock('@/lib/db', () => db);
const sessions = vi.hoisted(() => ({ listSessionsByIds: vi.fn() }));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()),
  listSessionsByIds: (...a: unknown[]) => sessions.listSessionsByIds(...a),
}));
const store = vi.hoisted(() => ({ findApprovals: vi.fn() }));
vi.mock('@/services/approval/store', async (orig) => ({ ...(await orig<typeof import('@/services/approval/store')>()), ...store }));
const appts = vi.hoisted(() => ({ cancelPackageAppointment: vi.fn() }));
vi.mock('@/services/packages/appointments', () => appts);
const jobsClient = vi.hoisted(() => ({ jobs: { enqueue: vi.fn(), cancel: vi.fn() } }));
vi.mock('@/lib/jobs/client', () => jobsClient);
const log = vi.hoisted(() => ({ logging: { audit: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import {
  PACKAGE_UNPAID_CANCEL_HOOK,
  cancelPurchaseIfUnpaid,
  handlePackageUnpaidCancel,
  schedulePackageUnpaidCancel,
} from '@/services/packages/unpaid';

const PUR = 'clpaket0000000000000000001';
const NOW = new Date('2026-12-09T03:00:00Z');
const purchase = (status = 'pending_payment') => ({
  id: PUR, status,
  items: [{ id: 'it1', sessions: [
    { id: 's1', appointmentId: 901n, status: 'scheduled' },
    { id: 's2', appointmentId: 902n, status: 'returned' },
  ] }],
});

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.PUBLIC_BOOKING_UNPAID_TTL_MINUTES;
  repo.findPurchase.mockResolvedValue(purchase());
  repo.cancelPendingPurchase.mockResolvedValue(true);
  repo.resolveSession.mockResolvedValue(true);
  db.prisma.paymentOrder.findFirst.mockResolvedValue(null);
  sessions.listSessionsByIds.mockResolvedValue([{ id: 901, status: 'PENDING' }]);
  store.findApprovals.mockResolvedValue(new Map());
});

describe('schedulePackageUnpaidCancel', () => {
  it('menjadwalkan hook paket dengan args { purchaseId }, TTL 60 menit', async () => {
    await schedulePackageUnpaidCancel(PUR, NOW);
    expect(jobsClient.jobs.enqueue).toHaveBeenCalledWith({
      hook: PACKAGE_UNPAID_CANCEL_HOOK,
      runAt: new Date(NOW.getTime() + 60 * 60_000),
      args: { purchaseId: PUR },
    });
  });
  it('TTL 0 mematikan pelepasan', async () => {
    process.env.PUBLIC_BOOKING_UNPAID_TTL_MINUTES = '0';
    await schedulePackageUnpaidCancel(PUR, NOW);
    expect(jobsClient.jobs.enqueue).not.toHaveBeenCalled();
  });
});

describe('cancelPurchaseIfUnpaid', () => {
  it('membatalkan pembelian, janji PENDING-nya, dan mengembalikan kuota', async () => {
    expect(await cancelPurchaseIfUnpaid(PUR, 'unpaid', NOW)).toBe(true);
    expect(repo.cancelPendingPurchase).toHaveBeenCalledWith(PUR, 'unpaid', NOW);
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(901, null, NOW);
    expect(repo.resolveSession).toHaveBeenCalledWith('s1', 'returned', NOW);
    expect(repo.resolveSession).toHaveBeenCalledTimes(1);
  });
  it('pembayaran sedang berjalan atau lunas: tidak disentuh', async () => {
    db.prisma.paymentOrder.findFirst.mockResolvedValue({ id: 'po1' });
    expect(await cancelPurchaseIfUnpaid(PUR, 'unpaid', NOW)).toBe(false);
    expect(repo.cancelPendingPurchase).not.toHaveBeenCalled();
  });
  it('pembelian yang sudah aktif: tidak disentuh', async () => {
    repo.findPurchase.mockResolvedValue(purchase('active'));
    expect(await cancelPurchaseIfUnpaid(PUR, 'unpaid', NOW)).toBe(false);
  });
  it('janji yang sudah bukan PENDING tidak dibatalkan lagi, tapi kuotanya tetap kembali', async () => {
    sessions.listSessionsByIds.mockResolvedValue([{ id: 901, status: 'CANCELLED' }]);
    await cancelPurchaseIfUnpaid(PUR, 'payment_failed', NOW);
    expect(appts.cancelPackageAppointment).not.toHaveBeenCalled();
    expect(repo.resolveSession).toHaveBeenCalledWith('s1', 'returned', NOW);
  });
});

describe('handler job', () => {
  it('id tidak sah: dicatat, tidak ada yang dibaca', async () => {
    await handlePackageUnpaidCancel({ purchaseId: 7 });
    expect(log.logging.warn).toHaveBeenCalled();
    expect(repo.findPurchase).not.toHaveBeenCalled();
  });
  it('rute job mengimpor modul ini demi pendaftaran handler-nya', () => {
    const src = readFileSync('src/app/api/v1/webhooks/wordpress-jobs/route.ts', 'utf8');
    expect(src).toContain("import '@/services/packages/unpaid';");
  });
});
```

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `npx vitest run tests/unit/packages/appointments.test.ts tests/services/packages-unpaid.test.ts`
Expected: FAIL, modul tidak ditemukan.

- [ ] **Step 3: Tulis `appointments.ts` dan `unpaid.ts`**

```ts
// src/services/packages/appointments.ts
/**
 * SEMUA penulisan status janji milik paket sesi ada di berkas ini. Ia terdaftar di
 * tests/unit/approval/status-writers-invariant.test.ts dan memeriksa persetujuan psikolog.
 *
 * Membatalkan sesi paket tidak pernah meninggalkan refund untuk janjinya, karena uangnya
 * melekat pada pembelian (spec 2026-12-08 §4). Permintaan persetujuan yang masih menunggu
 * ditutup dengan refundOwed=false.
 */
import { cancelAppointment } from '@/repositories/wp/appointments.write';
import { closeOnCancel } from '@/services/approval/service';

export async function cancelPackageAppointment(
  appointmentId: number,
  actorId: string | null = null,
  now: Date = new Date(),
): Promise<void> {
  // Lewat plugin: email pembatalan KiviCare, telemed, dan pengingat ikut dibereskan.
  await cancelAppointment(appointmentId);
  await closeOnCancel(appointmentId, actorId, now, false);
}
```

```ts
// src/services/packages/unpaid.ts
/**
 * Pembelian paket yang tidak dibayar dilepas setelah TTL yang sama dengan booking publik
 * (spec 2026-12-08 §3): pembelian menjadi cancelled (cancelReason unpaid), janji PENDING-nya
 * dibatalkan lewat plugin, dan sesinya kembali. Pembayaran yang sedang berjalan atau sudah
 * lunas tidak disentuh — sama persis dengan unpaid-booking.ts.
 *
 * Dijalankan oleh job Action Scheduler `praktiqu_package_unpaid_cancel` (plugin 1.10.0),
 * oleh pembayaran yang gagal/kedaluwarsa, dan oleh rekonsiliasi per jam sebagai cadangan.
 */
import { prisma } from '@/lib/db';
import { jobs } from '@/lib/jobs/client';
import { registerJobHandler } from '@/lib/jobs/webhook-handler';
import { logging } from '@/lib/logging';
import {
  PURCHASE_STATUS,
  SESSION_QUOTA_STATUS,
  cancelPendingPurchase,
  findPurchase,
  resolveSession,
  type PurchaseRow,
} from '@/repositories/package-purchases.repo';
import { SESSION_STATUS, listSessionsByIds } from '@/repositories/wp/sessions.repo';
import { findApprovals } from '@/services/approval/store';
import { unpaidBookingTtlMinutes } from '@/services/public/unpaid-booking';
import { cancelPackageAppointment } from './appointments';

/** Hook Action Scheduler. Harus cocok dengan allow-list di Jobs::enqueue() plugin 1.10.0. */
export const PACKAGE_UNPAID_CANCEL_HOOK = 'praktiqu_package_unpaid_cancel' as const;
/** Event webhook yang dikirim Jobs::handle_package_unpaid_cancel(). */
export const PACKAGE_UNPAID_CANCEL_EVENT = 'package.unpaid_cancel' as const;

export type PurchaseCancelReason = 'unpaid' | 'payment_failed' | 'checkout_failed';

const PURCHASE_ID_RE = /^[a-z0-9]{10,40}$/;

/** Tidak pernah melempar: pembeliannya sudah tertulis, dan 500 akan mengundang pembelian kedua. */
export async function schedulePackageUnpaidCancel(purchaseId: string, now: Date = new Date()): Promise<void> {
  try {
    const ttl = unpaidBookingTtlMinutes();
    if (ttl === 0) return;
    await jobs.enqueue({
      hook: PACKAGE_UNPAID_CANCEL_HOOK,
      runAt: new Date(now.getTime() + ttl * 60_000),
      args: { purchaseId },
    });
  } catch (err) {
    console.error('[package-purchases] pelepasan pembelian tak dibayar gagal dijadwalkan', { purchaseId, err });
  }
}

/** Batalkan janji PENDING tanpa catatan persetujuan, lalu kembalikan semua sesi scheduled. */
export async function releaseSessions(purchase: PurchaseRow, now: Date): Promise<void> {
  const scheduled = purchase.items.flatMap((i) => i.sessions.filter((s) => s.status === SESSION_QUOTA_STATUS.SCHEDULED));
  if (scheduled.length === 0) return;
  const ids = scheduled.map((s) => Number(s.appointmentId));
  const rows = new Map((await listSessionsByIds(ids)).map((r) => [r.id, r]));
  // Janji paket yang dibayar dan menunggu psikolog tidak ada pada pembelian yang belum lunas;
  // pemeriksaan ini tetap dijaga, sama seperti unpaid-booking.ts.
  const approvals = await findApprovals(ids);
  for (const s of scheduled) {
    const id = Number(s.appointmentId);
    const row = rows.get(id);
    if (row && row.status === SESSION_STATUS.PENDING && !approvals.has(id)) {
      try {
        await cancelPackageAppointment(id, null, now);
      } catch (err) {
        await logging.error('package: janji gagal dibatalkan saat melepas pembelian', err, {
          resource: 'session',
          resourceId: String(id),
        });
        continue;
      }
    }
    await resolveSession(s.id, SESSION_QUOTA_STATUS.RETURNED, now);
  }
}

export async function cancelPurchaseIfUnpaid(
  purchaseId: string,
  reason: PurchaseCancelReason,
  now: Date = new Date(),
): Promise<boolean> {
  const purchase = await findPurchase(purchaseId);
  if (!purchase || purchase.status !== PURCHASE_STATUS.PENDING_PAYMENT) return false;

  const live = await prisma.paymentOrder.findFirst({
    where: { packagePurchaseId: purchaseId, status: { in: ['pending', 'paid'] } },
    select: { id: true },
  });
  if (live) return false;

  if (!(await cancelPendingPurchase(purchaseId, reason, now))) return false;
  await releaseSessions(purchase, now);
  await logging.audit('package_purchase.cancelled', {
    userId: null,
    resource: 'package_purchase',
    resourceId: purchaseId,
    action: 'package_purchase.cancelled',
    metadata: { reason },
  });
  return true;
}

export async function handlePackageUnpaidCancel(data: Record<string, unknown>): Promise<void> {
  const purchaseId = typeof data.purchaseId === 'string' ? data.purchaseId : '';
  if (!PURCHASE_ID_RE.test(purchaseId)) {
    await logging.warn(`${PACKAGE_UNPAID_CANCEL_EVENT}: purchaseId tidak sah`, { metadata: { data } });
    return;
  }
  await cancelPurchaseIfUnpaid(purchaseId, 'unpaid');
}

// Efek samping saat dimuat; rute webhook jobs mengimpor modul ini untuk itu.
registerJobHandler(PACKAGE_UNPAID_CANCEL_EVENT, (data) => handlePackageUnpaidCancel(data));
```

- [ ] **Step 4: Daftarkan hook, impor handler, catat penulis status baru**

(a) `src/lib/jobs/client.ts`: di tipe `JobHook`, ganti `  | 'praktiqu_approval_reminder';` dengan:

```ts
  | 'praktiqu_approval_reminder'
  | 'praktiqu_package_unpaid_cancel';
```

(b) `src/app/api/v1/webhooks/wordpress-jobs/route.ts`: tambahkan tepat setelah `import '@/services/approval/reminder-handler';`:

```ts
// Sama alasannya: mendaftarkan handler package.unpaid_cancel (paket sesi, plugin 1.10.0).
// Tanpa impor ini pembelian paket yang tak dibayar menahan slotnya selamanya.
import '@/services/packages/unpaid';
```

(c) `tests/unit/approval/status-writers-invariant.test.ts`: tambahkan entri ini ke objek `KNOWN`, tepat sebelum entri `'src/repositories/wp/sessions.repo.ts'`:

```ts
  'src/services/packages/appointments.ts': {
    writes: 1,
    approvalAware: true,
    why: 'paket sesi: pembatalan janji paket (menutup permintaan persetujuan tanpa refund)',
  },
```

- [ ] **Step 5: Jalankan, pastikan lolos**

Run: `npx vitest run tests/unit/packages/appointments.test.ts tests/services/packages-unpaid.test.ts tests/unit/approval/status-writers-invariant.test.ts tests/unit/public/unpaid-booking-registration.test.ts tests/payments/jobs-client.test.ts && npx tsc --noEmit`
Expected: semua PASS, tsc 0 error.

- [ ] **Step 6: Commit**

```bash
git add src/services/packages/appointments.ts src/services/packages/unpaid.ts src/lib/jobs/client.ts src/app/api/v1/webhooks/wordpress-jobs/route.ts tests/unit/approval/status-writers-invariant.test.ts tests/unit/packages/appointments.test.ts tests/services/packages-unpaid.test.ts
git commit -m "feat(paket-sesi): pembatalan janji paket dan pelepasan pembelian tak dibayar

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Pembelian paket (checkout) dengan idempotency

**Files:**
- Create:
  - `prisma/manual/2026-12-09-paket-sesi-fase-2.sql`
  - `src/services/packages/view.ts`
  - `src/services/packages/purchase.service.ts`
  - `src/app/api/v1/public/package-purchases/errors.ts`
  - `src/app/api/v1/public/package-purchases/route.ts`
- Modify:
  - `prisma/schema.prisma` (`BookingIdempotencyKey.packagePurchaseId`)
  - `src/services/public/booking-idempotency.service.ts`
  - `src/services/public/public-booking.service.ts` (ekspor `resolvePatient`)
  - `src/services/packages/public-validation.ts` (`createPurchaseSchema`)
- Test: `tests/services/packages-purchase.service.test.ts`, `tests/integration/packages/fase-2.test.ts` (tambah blok SQL)

**Interfaces:**
- Consumes:
  - Task 1: `purchasePricing`, `DEFAULT_SESSION_MINUTES`, `lastSchedulableDate`, `validityLastDate`
  - Task 2: `insertPurchase`, `recordSession`, `resolveSession`, `cancelPendingPurchase`, `findPurchase`, `PURCHASE_STATUS`
  - Task 4: `checkPackageSlot`, `slotProblem`, `hhmmss`, `plusMinutes`, `packagePaymentDisplay`
  - Task 5: `cancelPackageAppointment`, `schedulePackageUnpaidCancel`
  - `createAppointment`, `isWpSlotTaken`, `resolvePatient`, `publicApprovalView`
- Produces:
  - `resolvePatient(input: Pick<CreatePublicAppointmentInput, 'clientEmail' | 'clientName' | 'clientMobile' | 'locale'>, clinicId: number): Promise<number>` (diekspor)
  - `createPurchaseSchema`, `CreatePurchaseInput`
  - `PurchaseView`, `PurchaseItemView`, `PurchaseSessionView`
  - `purchaseView(purchase: PurchaseRow, now?: Date): Promise<PurchaseView>`, `professionalNameOf(d)`
  - `PurchaseCreated`
  - `createPackagePurchase(input: CreatePurchaseInput, now?: Date): Promise<PurchaseCreated>`
  - `purchaseCreatedView(purchaseId: string, now?: Date): Promise<PurchaseCreated | null>`
  - `publicPackageErrorResponse(err: unknown): NextResponse`
  - `ClaimResult` replay mendapat `packagePurchaseId?: string`
  - `completeIdempotencyKeyForPurchase(key: string, purchaseId: string): Promise<void>`

- [ ] **Step 1: SQL manual kedua dan model Prisma**

```sql
-- prisma/manual/2026-12-09-paket-sesi-fase-2.sql
-- Paket sesi fase 2 (spec docs/superpowers/specs/2026-12-08-paket-sesi-design.md §3).
-- Idempotency-Key pembelian paket: replay mengembalikan pembelian yang sama, bukan pembelian kedua.
--
-- Terapkan manual per lingkungan, SEBELUM backend fase 2 live:
--   mysql -u <user> -p <database> < prisma/manual/2026-12-09-paket-sesi-fase-2.sql
--
-- Tidak idempoten di MySQL 8: klien mysql berhenti di galat "Duplicate column" pertama, sehingga ALTER
-- berikutnya tidak jalan. Periksa tiap kolom dan jalankan hanya ALTER yang kolomnya belum ada.

ALTER TABLE `booking_idempotency_keys`
  ADD COLUMN `packagePurchaseId` varchar(191) NULL;
```

Di `prisma/schema.prisma`, `model BookingIdempotencyKey`, tambahkan tepat setelah baris `  appointmentId Int?`:

```prisma
  /// Paket sesi (spec 2026-12-08): pembelian yang dihasilkan kunci ini. NULL untuk booking biasa.
  packagePurchaseId String? @db.VarChar(191)
```

Run: `npx prisma validate && npx prisma generate`, lalu terapkan SQL ke DB uji (blok "BE, tes integrasi" di atas).
Expected: skema valid, generate sukses, mysql keluar tanpa error.

- [ ] **Step 2: Tulis tes integrasi SQL dan tes service yang gagal**

Di `tests/integration/packages/fase-2.test.ts`, tambahkan impor ini setelah impor `@/repositories/package-purchases.repo`:

```ts
import { claimIdempotencyKey, completeIdempotencyKeyForPurchase } from '@/services/public/booking-idempotency.service';
```

lalu tambahkan di akhir berkas:

```ts
describe('SQL fase 2', () => {
  it('booking_idempotency_keys punya kolom packagePurchaseId', async () => {
    const cols = await prisma.$queryRawUnsafe<Array<{ COLUMN_NAME: string }>>(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'booking_idempotency_keys' AND COLUMN_NAME = 'packagePurchaseId'`,
    );
    expect(cols).toHaveLength(1);
  });

  it('kunci idempotency menyimpan lalu me-replay pembelian paket', async () => {
    const key = `paket-uji-${BASE}`;
    await prisma.bookingIdempotencyKey.deleteMany({ where: { key } });
    expect(await claimIdempotencyKey(key, 'f'.repeat(64))).toEqual({ kind: 'claimed' });
    await completeIdempotencyKeyForPurchase(key, 'clpaket0000000000000000009');
    expect(await claimIdempotencyKey(key, 'f'.repeat(64))).toEqual({
      kind: 'replay',
      appointmentId: 0,
      packagePurchaseId: 'clpaket0000000000000000009',
    });
    await prisma.bookingIdempotencyKey.deleteMany({ where: { key } });
  });
});
```

```ts
// tests/services/packages-purchase.service.test.ts
/**
 * Pembelian paket dengan 0/sebagian/semua jadwal, dan pembatalan ulang bila slot diambil
 * di tengah jalan. Spec 2026-12-08 §3 langkah 1–6.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WpEndpointError } from '@/lib/wp-endpoint';
import { notInternational } from '@/services/payments/intl-pricing';
import { verifyPackagePaymentToken } from '@/lib/public/package-token';

const pkgRepo = vi.hoisted(() => ({ findPackageRow: vi.fn() }));
vi.mock('@/repositories/packages.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/packages.repo')>()), ...pkgRepo }));
const services = vi.hoisted(() => ({ findMappingsByIds: vi.fn() }));
vi.mock('@/repositories/wp/services.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/services.repo')>()), ...services }));
const doctors = vi.hoisted(() => ({ findDoctorById: vi.fn() }));
vi.mock('@/repositories/wp/doctors.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/doctors.repo')>()), ...doctors }));
const slots = vi.hoisted(() => ({ checkPackageSlot: vi.fn() }));
vi.mock('@/services/packages/slots', async (orig) => ({ ...(await orig<typeof import('@/services/packages/slots')>()), ...slots }));
const booking = vi.hoisted(() => ({ resolvePatient: vi.fn() }));
vi.mock('@/services/public/public-booking.service', async (orig) => ({ ...(await orig<typeof import('@/services/public/public-booking.service')>()), ...booking }));
const pay = vi.hoisted(() => ({ resolveClinicPayment: vi.fn(), resolveClinicPaymentForDisplay: vi.fn() }));
vi.mock('@/services/payments/clinic-payment.service', async (orig) => ({ ...(await orig<typeof import('@/services/payments/clinic-payment.service')>()), ...pay }));
const repo = vi.hoisted(() => ({
  insertPurchase: vi.fn(), recordSession: vi.fn(), resolveSession: vi.fn(), cancelPendingPurchase: vi.fn(), findPurchase: vi.fn(),
}));
vi.mock('@/repositories/package-purchases.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/package-purchases.repo')>()), ...repo }));
const writes = vi.hoisted(() => ({ createAppointment: vi.fn() }));
vi.mock('@/repositories/wp/appointments.write', () => writes);
const appts = vi.hoisted(() => ({ cancelPackageAppointment: vi.fn() }));
vi.mock('@/services/packages/appointments', () => appts);
const unpaid = vi.hoisted(() => ({ schedulePackageUnpaidCancel: vi.fn() }));
vi.mock('@/services/packages/unpaid', () => unpaid);
const view = vi.hoisted(() => ({ purchaseView: vi.fn() }));
vi.mock('@/services/packages/view', () => view);
const log = vi.hoisted(() => ({ logging: { audit: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import { createPackagePurchase } from '@/services/packages/purchase.service';

const PKG = 'clpaket0000000000000000001';
const ITEM1 = 'clitem00000000000000000001';
const ITEM2 = 'clitem00000000000000000002';
const NOW = new Date('2026-12-08T03:00:00Z');

const pkgRow = (over: Record<string, unknown> = {}) => ({
  id: PKG, doctorId: 34n, clinicId: 4n, name: 'Paket Terapi 4 Sesi', description: null, price: 1_500_000, priceUsd: null,
  validityDays: 90, isActive: true, isPublic: true, createdBy: 'u', createdAt: NOW, updatedAt: NOW,
  items: [
    { id: ITEM1, packageId: PKG, mappingId: 501n, quantity: 1, sortOrder: 0 },
    { id: ITEM2, packageId: PKG, mappingId: 502n, quantity: 3, sortOrder: 1 },
  ],
  _count: { purchases: 0 }, ...over,
});
const mapping = (id: number, serviceId: number, name: string, charges: string, duration = 60) => ({
  id: BigInt(id), serviceId: BigInt(serviceId), doctorId: 34n, clinicId: 4n, name, type: null, category: null, charges,
  durationMinutes: duration, telemedService: null, isPublic: true, isActive: true, nameAlias: null, optionOf: null, priceUsd: null, extra: null,
});
const input = (sessions: Array<{ packageItemId: string; date: string; startTime: string }>) => ({
  packageId: PKG, clinicId: 4, clientName: 'Ada Lovelace', clientEmail: 'ada@contoh.test', clientMobile: '+6281234', sessions,
});
const purchaseRow = {
  id: 'clpembelian000000000000001', status: 'pending_payment', packageName: 'Paket Terapi 4 Sesi', price: 1_500_000, priceUsd: null,
  currency: 'IDR', clinicId: 4n,
  items: [
    { id: 'clpitem0000000000000000001', mappingId: 501n, sessions: [] },
    { id: 'clpitem0000000000000000002', mappingId: 502n, sessions: [] },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  pkgRepo.findPackageRow.mockResolvedValue(pkgRow());
  services.findMappingsByIds.mockResolvedValue([mapping(501, 3001, 'Tes Psikologi', '300000', 90), mapping(502, 3002, 'Konseling', '425000')]);
  doctors.findDoctorById.mockResolvedValue({ id: 34n, status: 'ACTIVE', timezone: 'Asia/Jakarta' });
  slots.checkPackageSlot.mockResolvedValue('ok');
  booking.resolvePatient.mockResolvedValue(522);
  pay.resolveClinicPayment.mockResolvedValue(notInternational(4));
  pay.resolveClinicPaymentForDisplay.mockResolvedValue(notInternational(4));
  repo.insertPurchase.mockResolvedValue(purchaseRow);
  repo.findPurchase.mockResolvedValue(purchaseRow);
  repo.recordSession.mockImplementation(async ({ appointmentId }: { appointmentId: number }) => ({ ok: true, session: { id: `ses${appointmentId}` } }));
  repo.resolveSession.mockResolvedValue(true);
  repo.cancelPendingPurchase.mockResolvedValue(true);
  let next = 900;
  writes.createAppointment.mockImplementation(async () => ({ id: ++next, status: 2 }));
  view.purchaseView.mockResolvedValue({ id: purchaseRow.id, status: 'pending_payment', sessions: [], items: [] });
});

describe('createPackagePurchase', () => {
  it('tanpa jadwal: pembelian + alokasi dibuat, tidak ada janji, job pelepasan dijadwalkan', async () => {
    const out = await createPackagePurchase(input([]), NOW);
    expect(repo.insertPurchase).toHaveBeenCalledTimes(1);
    const [data, items] = repo.insertPurchase.mock.calls[0];
    expect(data).toMatchObject({ packageId: PKG, patientId: 522n, doctorId: 34n, clinicId: 4n, price: 1_500_000, currency: 'IDR', validityDays: 90 });
    expect(items.map((i: { allocatedAmount: { toFixed: (n: number) => string } }) => i.allocatedAmount.toFixed(0))).toEqual(['285714', '404761']);
    expect(writes.createAppointment).not.toHaveBeenCalled();
    expect(unpaid.schedulePackageUnpaidCancel).toHaveBeenCalledWith(purchaseRow.id, NOW);
    expect(verifyPackagePaymentToken(out.paymentToken)).toBe(purchaseRow.id);
    expect(out.paymentMethods).toEqual(['xendit']);
  });

  it('sebagian jadwal: janji PENDING per sesi, durasi layanannya, dicatat sebagai checkout', async () => {
    await createPackagePurchase(input([
      { packageItemId: ITEM1, date: '2026-12-10', startTime: '09:00' },
      { packageItemId: ITEM2, date: '2026-12-11', startTime: '10:00' },
    ]), NOW);
    expect(writes.createAppointment).toHaveBeenNthCalledWith(1, expect.objectContaining({
      clinicId: 4, doctorId: 34, patientId: 522, startDate: '2026-12-10', startTime: '09:00:00', endTime: '10:30:00', serviceIds: [3001],
    }));
    expect(writes.createAppointment).toHaveBeenNthCalledWith(2, expect.objectContaining({ startTime: '10:00:00', endTime: '11:00:00', serviceIds: [3002] }));
    expect(repo.recordSession).toHaveBeenNthCalledWith(1, {
      purchaseItemId: 'clpitem0000000000000000001', appointmentId: 901, origin: 'checkout', openStatuses: ['pending_payment'],
    });
  });

  it('lebih banyak jadwal daripada isi paket: 422, tidak ada yang ditulis', async () => {
    await expect(createPackagePurchase(input([
      { packageItemId: ITEM1, date: '2026-12-10', startTime: '09:00' },
      { packageItemId: ITEM1, date: '2026-12-11', startTime: '09:00' },
    ]), NOW)).rejects.toMatchObject({ _tag: 'validation', errors: { 'sessions.1.packageItemId': ['Paket ini hanya berisi 1 sesi Tes Psikologi'] } });
    expect(repo.insertPurchase).not.toHaveBeenCalled();
  });

  it('dua jadwal yang saling bertabrakan: 422', async () => {
    await expect(createPackagePurchase(input([
      { packageItemId: ITEM2, date: '2026-12-11', startTime: '10:00' },
      { packageItemId: ITEM2, date: '2026-12-11', startTime: '10:30' },
    ]), NOW)).rejects.toMatchObject({ _tag: 'validation', errors: { 'sessions.1.startTime': ['Jadwal ini bertabrakan dengan sesi lain di paket ini'] } });
  });

  it('slot tidak lolos pemeriksaan: 409 slot_taken yang menyebut sesinya, klien belum dibuat', async () => {
    slots.checkPackageSlot.mockResolvedValueOnce('taken');
    await expect(createPackagePurchase(input([{ packageItemId: ITEM2, date: '2026-12-11', startTime: '10:00' }]), NOW)).rejects.toMatchObject({
      _tag: 'conflict', code: 'slot_taken', extra: { packageItemId: ITEM2, date: '2026-12-11', startTime: '10:00' },
    });
    expect(booking.resolvePatient).not.toHaveBeenCalled();
  });

  it('slot diambil orang di tengah jalan: janji yang sudah dibuat dibatalkan, pembelian batal, 409', async () => {
    writes.createAppointment
      .mockResolvedValueOnce({ id: 901, status: 2 })
      .mockRejectedValueOnce(new WpEndpointError('conflict', 409, 'praktiqu_schedule_conflict'));
    await expect(createPackagePurchase(input([
      { packageItemId: ITEM1, date: '2026-12-10', startTime: '09:00' },
      { packageItemId: ITEM2, date: '2026-12-11', startTime: '10:00' },
    ]), NOW)).rejects.toMatchObject({ code: 'slot_taken', extra: { packageItemId: ITEM2, date: '2026-12-11', startTime: '10:00' } });
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(901, null, NOW);
    expect(repo.resolveSession).toHaveBeenCalledWith('ses901', 'returned', NOW);
    expect(repo.cancelPendingPurchase).toHaveBeenCalledWith(purchaseRow.id, 'checkout_failed', NOW);
    expect(unpaid.schedulePackageUnpaidCancel).not.toHaveBeenCalled();
  });

  it('paket tidak publik, klinik lain, atau layanan nonaktif: 404', async () => {
    pkgRepo.findPackageRow.mockResolvedValueOnce(pkgRow({ isPublic: false }));
    await expect(createPackagePurchase(input([]), NOW)).rejects.toMatchObject({ _tag: 'not_found', code: 'package_not_found' });
    pkgRepo.findPackageRow.mockResolvedValueOnce(pkgRow({ clinicId: 5n }));
    await expect(createPackagePurchase(input([]), NOW)).rejects.toMatchObject({ _tag: 'not_found' });
    services.findMappingsByIds.mockResolvedValueOnce([mapping(501, 3001, 'Tes', '300000'), { ...mapping(502, 3002, 'K', '425000'), isActive: false }]);
    await expect(createPackagePurchase(input([]), NOW)).rejects.toMatchObject({ _tag: 'not_found' });
  });
});
```

- [ ] **Step 3: Jalankan, pastikan gagal**

Run: `npx vitest run tests/services/packages-purchase.service.test.ts tests/integration/packages/fase-2.test.ts`
Expected: FAIL. `purchase.service` tidak ditemukan, dan `completeIdempotencyKeyForPurchase` belum diekspor.

- [ ] **Step 4: Idempotency, `resolvePatient`, skema pembelian**

(a) `src/services/public/booking-idempotency.service.ts`:
- Ganti baris tipe `  | { kind: 'replay'; appointmentId: number }` dengan:

  ```ts
    | { kind: 'replay'; appointmentId: number; packagePurchaseId?: string }
  ```

- Di fungsi `claim`, ganti:

  ```ts
    if (existing.appointmentId !== null) {
      return { kind: 'replay', appointmentId: existing.appointmentId };
    }
  ```

  dengan:

  ```ts
    // Paket sesi (spec 2026-12-08 §3): kunci pembelian paket menyimpan id pembelian, bukan janji.
    if (existing.packagePurchaseId) {
      return { kind: 'replay', appointmentId: 0, packagePurchaseId: existing.packagePurchaseId };
    }
    if (existing.appointmentId !== null) {
      return { kind: 'replay', appointmentId: existing.appointmentId };
    }
  ```

- Tambahkan di akhir berkas:

  ```ts
  /** Catat pembelian paket yang dihasilkan kunci ini, supaya replay mengembalikannya. */
  export async function completeIdempotencyKeyForPurchase(key: string, purchaseId: string): Promise<void> {
    await prisma.bookingIdempotencyKey.update({
      where: { key },
      data: { packagePurchaseId: purchaseId, completedAt: new Date() },
    });
  }
  ```

(b) `src/services/public/public-booking.service.ts`: ganti

```ts
async function resolvePatient(
  input: CreatePublicAppointmentInput,
  clinicId: number,
): Promise<number> {
```

dengan

```ts
export async function resolvePatient(
  input: Pick<CreatePublicAppointmentInput, 'clientEmail' | 'clientName' | 'clientMobile' | 'locale'>,
  clinicId: number,
): Promise<number> {
```

(c) Di `src/services/packages/public-validation.ts`, tambahkan dua impor ini tepat di bawah `import { z } from 'zod';`:

```ts
import { PATIENT_LANGUAGES } from '@/lib/patient-language';
import { PACKAGE_MAX_SESSIONS } from './validation';
```

lalu tambahkan di akhir berkas:

```ts
export const sessionRequestSchema = z.object({
  packageItemId: z.string().regex(PACKAGE_ID_RE, 'packageItemId tidak sah'),
  date: z.string().regex(DATE_RE, 'date harus YYYY-MM-DD'),
  startTime: z.string().regex(TIME_RE, 'startTime harus HH:MM'),
});

export const createPurchaseSchema = z.object({
  packageId: z.string().regex(PACKAGE_ID_RE, 'packageId tidak sah'),
  clinicId: z.coerce.number().int().positive(),
  clientName: z.string().trim().min(1).max(255),
  clientEmail: z.string().trim().email(),
  clientMobile: z.string().trim().min(1).max(32),
  notes: z.string().max(1000).optional(),
  // Bahasa halaman booking; nilai lain dibuang, bukan menggagalkan pembelian.
  locale: z.enum(PATIENT_LANGUAGES).optional().catch(undefined),
  sessions: z.array(sessionRequestSchema).max(PACKAGE_MAX_SESSIONS).default([]),
});
export type CreatePurchaseInput = z.infer<typeof createPurchaseSchema>;
```

- [ ] **Step 5: Tulis `view.ts` dan `purchase.service.ts`**

```ts
// src/services/packages/view.ts
/**
 * Tampilan satu pembelian untuk klien: dipakai jawaban checkout, status pembayaran, email
 * lunas, dan halaman tautan /paket/<token> (spec 2026-12-08 §3, §4).
 */
import { DEFAULT_TIMEZONE } from '@/lib/time';
import {
  PURCHASE_STATUS,
  SESSION_QUOTA_STATUS,
  type PurchaseRow,
  type SessionQuotaStatus,
} from '@/repositories/package-purchases.repo';
import { findDoctorById } from '@/repositories/wp/doctors.repo';
import { findMappingsByIds } from '@/repositories/wp/services.repo';
import { SESSION_STATUS, listSessionsByIds, type SessionStatus } from '@/repositories/wp/sessions.repo';
import { formatUsd } from '@/repositories/wp/usd-price-marker';
import { publicApprovalView, type PublicApprovalView } from '@/services/approval/service';
import { localDate } from '@/services/booking/booking-policy';
import { PACKAGE_CANCEL_CUTOFF_MINUTES, isBeforeCancelCutoff, lastSchedulableDate } from './policy';

export type PurchaseItemView = {
  id: string;
  serviceName: string;
  durationMinutes: number;
  quantity: number;
  remaining: number;
  /** Layanannya masih bisa dijadwalkan (aktif, milik psikolog dan klinik pembelian). */
  available: boolean;
};

export type PurchaseSessionView = {
  appointmentId: number;
  purchaseItemId: string;
  serviceName: string;
  date: string | null;
  startTime: string | null;
  status: SessionQuotaStatus;
  appointmentStatus: SessionStatus | null;
  approval: PublicApprovalView | null;
  cancellable: boolean;
};

export type PurchaseView = {
  id: string;
  status: 'pending_payment' | 'active' | 'completed' | 'expired' | 'cancelled';
  packageName: string;
  professionalName: string;
  clinicId: number;
  currency: 'IDR' | 'USD';
  price: number;
  priceUsd: string | null;
  validityDays: number | null;
  purchasedAt: string | null;
  expiresAt: string | null;
  /** Tanggal terakhir yang boleh dijadwalkan; null kalau pembelian belum/tidak lagi aktif. */
  lastDate: string | null;
  canSchedule: boolean;
  cancelCutoffHours: number;
  items: PurchaseItemView[];
  sessions: PurchaseSessionView[];
};

export function professionalNameOf(
  d: { firstName: string | null; lastName: string | null; displayName: string } | null,
): string {
  if (!d) return '';
  return [d.firstName, d.lastName].filter(Boolean).join(' ').trim() || d.displayName;
}

export async function purchaseView(purchase: PurchaseRow, now: Date = new Date()): Promise<PurchaseView> {
  const doctor = await findDoctorById(purchase.doctorId);
  const tz = doctor?.timezone || DEFAULT_TIMEZONE;
  const mappings = new Map(
    (await findMappingsByIds(purchase.items.map((i) => i.mappingId))).map((m) => [m.id.toString(), m]),
  );
  const pairs = purchase.items.flatMap((item) => item.sessions.map((session) => ({ item, session })));
  const rows = new Map(
    (pairs.length > 0 ? await listSessionsByIds(pairs.map((p) => Number(p.session.appointmentId))) : []).map((r) => [r.id, r]),
  );
  const active = purchase.status === PURCHASE_STATUS.ACTIVE;
  const lastDate = active
    ? lastSchedulableDate(now, purchase.expiresAt ? localDate(purchase.expiresAt, tz) : null, tz)
    : null;

  const items: PurchaseItemView[] = purchase.items.map((item) => {
    const m = mappings.get(item.mappingId.toString());
    const used = item.sessions.filter((s) => s.status !== SESSION_QUOTA_STATUS.RETURNED).length;
    return {
      id: item.id,
      serviceName: item.serviceName,
      durationMinutes: item.durationMinutes,
      quantity: item.quantity,
      remaining: Math.max(0, item.quantity - used),
      available:
        !!m && m.isActive && m.doctorId === purchase.doctorId && m.clinicId === purchase.clinicId && m.optionOf?.removed !== true,
    };
  });

  const sessions: PurchaseSessionView[] = [];
  for (const { item, session } of pairs) {
    const id = Number(session.appointmentId);
    const row = rows.get(id) ?? null;
    const approval = row ? await publicApprovalView(row, now) : null;
    const open = row?.status === SESSION_STATUS.PENDING || row?.status === SESSION_STATUS.BOOKED;
    // Disetujui dan sedang dikonfirmasi: setiap jalur batal menolak keadaan ini.
    const confirming = row?.status === SESSION_STATUS.PENDING && approval?.state === 'APPROVED';
    sessions.push({
      appointmentId: id,
      purchaseItemId: item.id,
      serviceName: item.serviceName,
      date: row?.slotDate ?? null,
      startTime: row?.startTime ? row.startTime.slice(0, 5) : null,
      status: session.status as SessionQuotaStatus,
      appointmentStatus: row?.status ?? null,
      approval,
      cancellable:
        session.status === SESSION_QUOTA_STATUS.SCHEDULED &&
        open &&
        !confirming &&
        !!row?.slotDate &&
        !!row?.startTime &&
        isBeforeCancelCutoff(row.slotDate, row.startTime, now, row.timezone || tz),
    });
  }
  sessions.sort((a, b) =>
    `${a.date ?? '9999-99-99'} ${a.startTime ?? ''}`.localeCompare(`${b.date ?? '9999-99-99'} ${b.startTime ?? ''}`),
  );

  const today = localDate(now, tz);
  return {
    id: purchase.id,
    status: purchase.status as PurchaseView['status'],
    packageName: purchase.packageName,
    professionalName: professionalNameOf(doctor),
    clinicId: Number(purchase.clinicId),
    currency: purchase.currency === 'USD' ? 'USD' : 'IDR',
    price: purchase.price,
    priceUsd: purchase.priceUsd === null ? null : formatUsd(purchase.priceUsd),
    validityDays: purchase.validityDays,
    purchasedAt: purchase.purchasedAt ? purchase.purchasedAt.toISOString() : null,
    expiresAt: purchase.expiresAt ? purchase.expiresAt.toISOString() : null,
    lastDate,
    canSchedule: active && lastDate !== null && lastDate >= today && items.some((i) => i.remaining > 0 && i.available),
    cancelCutoffHours: PACKAGE_CANCEL_CUTOFF_MINUTES / 60,
    items,
    sessions,
  };
}
```

```ts
// src/services/packages/purchase.service.ts
/**
 * Klien membeli paket (spec 2026-12-08 §3, POST /api/v1/public/package-purchases).
 *
 * Urutannya penting:
 *   1. semua penolakan lebih dulu (paket, isi, bentrok antarjadwal, setiap slot), sebelum
 *      apa pun ditulis;
 *   2. pasien (resolvePatient, sama dengan booking publik);
 *   3. pembelian pending_payment + salinan item + alokasi;
 *   4. janji PENDING satu per satu lewat plugin, masing-masing dicatat sebagai sesi checkout.
 *      Kalau satu gagal, semua yang sudah dibuat dibatalkan dan pembelian menjadi cancelled;
 *   5. job pelepasan tak-dibayar.
 */
import { DEFAULT_TIMEZONE } from '@/lib/time';
import { logging } from '@/lib/logging';
import { signPackagePaymentToken } from '@/lib/public/package-token';
import { isWpSlotTaken, type PaymentMethod } from '@/lib/wp-endpoint';
import { findPackageRow, type PackageRow } from '@/repositories/packages.repo';
import {
  PURCHASE_STATUS,
  SESSION_QUOTA_STATUS,
  cancelPendingPurchase,
  findPurchase,
  insertPurchase,
  recordSession,
  resolveSession,
} from '@/repositories/package-purchases.repo';
import { createAppointment } from '@/repositories/wp/appointments.write';
import { PROFESSIONAL_STATUS, findDoctorById } from '@/repositories/wp/doctors.repo';
import { findMappingsByIds, type ClinicServiceRow } from '@/repositories/wp/services.repo';
import { formatUsd } from '@/repositories/wp/usd-price-marker';
import { resolveClinicPayment, resolveClinicPaymentForDisplay } from '@/services/payments/clinic-payment.service';
import type { PublicUsdView } from '@/services/payments/intl-pricing';
import { resolvePatient } from '@/services/public/public-booking.service';
import { DEFAULT_SESSION_MINUTES, purchasePricing } from './allocation';
import { cancelPackageAppointment } from './appointments';
import type { PackageError } from './errors';
import { lastSchedulableDate, validityLastDate } from './policy';
import { packagePaymentDisplay } from './public.service';
import type { CreatePurchaseInput } from './public-validation';
import { checkPackageSlot, hhmmss, plusMinutes, slotProblem } from './slots';
import { schedulePackageUnpaidCancel } from './unpaid';
import { purchaseView, type PurchaseView } from './view';

export type PurchaseCreated = PurchaseView & {
  paymentToken: string;
  paymentMethods: PaymentMethod[];
  usd: PublicUsdView | null;
};

const NOT_FOUND: PackageError = {
  _tag: 'not_found',
  code: 'package_not_found',
  message: 'Paket tidak ditemukan atau tidak lagi ditawarkan',
};

type Planned = {
  index: number;
  packageItemId: string;
  mappingId: bigint;
  mapping: ClinicServiceRow;
  date: string;
  start: string;
  end: string;
};

function usable(m: ClinicServiceRow | undefined, pkg: { doctorId: bigint; clinicId: bigint }): m is ClinicServiceRow {
  return !!m && m.isActive && m.doctorId === pkg.doctorId && m.clinicId === pkg.clinicId && m.optionOf?.removed !== true;
}

function planSessions(input: CreatePurchaseInput, pkg: PackageRow, mappings: Map<string, ClinicServiceRow>): Planned[] {
  const items = new Map(pkg.items.map((i) => [i.id, i]));
  const counts = new Map<string, number>();
  const errors: Record<string, string[]> = {};
  const planned: Planned[] = [];

  input.sessions.forEach((s, index) => {
    const item = items.get(s.packageItemId);
    if (!item) {
      errors[`sessions.${index}.packageItemId`] = ['Layanan ini bukan bagian dari paket'];
      return;
    }
    const m = mappings.get(item.mappingId.toString())!;
    const n = (counts.get(item.id) ?? 0) + 1;
    counts.set(item.id, n);
    if (n > item.quantity) {
      errors[`sessions.${index}.packageItemId`] = [`Paket ini hanya berisi ${item.quantity} sesi ${m.name}`];
      return;
    }
    const start = hhmmss(s.startTime);
    planned.push({
      index,
      packageItemId: item.id,
      mappingId: item.mappingId,
      mapping: m,
      date: s.date,
      start,
      end: plusMinutes(start, m.durationMinutes ?? DEFAULT_SESSION_MINUTES),
    });
  });

  for (let i = 0; i < planned.length; i++) {
    for (let j = i + 1; j < planned.length; j++) {
      const a = planned[i];
      const b = planned[j];
      if (a.date === b.date && a.start < b.end && b.start < a.end) {
        errors[`sessions.${b.index}.startTime`] = ['Jadwal ini bertabrakan dengan sesi lain di paket ini'];
      }
    }
  }
  if (Object.keys(errors).length > 0) throw { _tag: 'validation', errors } satisfies PackageError;
  return planned;
}

async function rollback(
  purchaseId: string,
  written: Array<{ appointmentId: number; sessionId: string | null }>,
  now: Date,
): Promise<void> {
  for (const w of written) {
    try {
      await cancelPackageAppointment(w.appointmentId, null, now);
    } catch (err) {
      await logging.error('package: janji checkout gagal dibatalkan saat rollback', err, {
        resource: 'session',
        resourceId: String(w.appointmentId),
      });
    }
    if (w.sessionId) await resolveSession(w.sessionId, SESSION_QUOTA_STATUS.RETURNED, now);
  }
  await cancelPendingPurchase(purchaseId, 'checkout_failed', now);
}

export async function purchaseCreatedView(purchaseId: string, now: Date = new Date()): Promise<PurchaseCreated | null> {
  const purchase = await findPurchase(purchaseId);
  if (!purchase) return null;
  const view = await purchaseView(purchase, now);
  const priceUsd = purchase.currency === 'USD' && purchase.priceUsd !== null ? formatUsd(purchase.priceUsd) : null;
  const display = packagePaymentDisplay(
    purchase.packageName,
    purchase.price,
    priceUsd,
    await resolveClinicPaymentForDisplay(Number(purchase.clinicId)),
  );
  return { ...view, paymentToken: signPackagePaymentToken(purchase.id), ...display };
}

export async function createPackagePurchase(input: CreatePurchaseInput, now: Date = new Date()): Promise<PurchaseCreated> {
  const pkg = await findPackageRow(input.packageId);
  if (!pkg || !pkg.isActive || !pkg.isPublic || Number(pkg.clinicId) !== input.clinicId) throw NOT_FOUND;
  const doctor = await findDoctorById(pkg.doctorId);
  if (!doctor || doctor.status !== PROFESSIONAL_STATUS.ACTIVE) throw NOT_FOUND;
  const mappings = new Map(
    (await findMappingsByIds(pkg.items.map((i) => i.mappingId))).map((m) => [m.id.toString(), m]),
  );
  if (pkg.items.length === 0 || pkg.items.some((i) => !usable(mappings.get(i.mappingId.toString()), pkg))) throw NOT_FOUND;

  const planned = planSessions(input, pkg, mappings);
  const tz = doctor.timezone || DEFAULT_TIMEZONE;
  const lastDate = lastSchedulableDate(now, validityLastDate(now, pkg.validityDays, tz), tz);
  for (const p of planned) {
    const verdict = await checkPackageSlot(
      {
        doctorId: Number(pkg.doctorId),
        clinicId: input.clinicId,
        serviceId: Number(p.mapping.serviceId),
        durationMinutes: p.mapping.durationMinutes ?? DEFAULT_SESSION_MINUTES,
      },
      { date: p.date, startTime: p.start, lastDate, timeZone: tz },
      now,
    );
    if (verdict !== 'ok') {
      throw slotProblem(verdict, { packageItemId: p.packageItemId, date: p.date, startTime: p.start.slice(0, 5) });
    }
  }

  const patientId = await resolvePatient(
    { clientName: input.clientName, clientEmail: input.clientEmail, clientMobile: input.clientMobile, locale: input.locale },
    input.clinicId,
  );
  const pricing = purchasePricing(pkg, mappings, await resolveClinicPayment(input.clinicId));
  const purchase = await insertPurchase(
    {
      packageId: pkg.id,
      patientId: BigInt(patientId),
      doctorId: pkg.doctorId,
      clinicId: pkg.clinicId,
      packageName: pkg.name,
      price: pricing.price,
      priceUsd: pricing.priceUsd,
      currency: pricing.currency,
      validityDays: pkg.validityDays,
    },
    pricing.items,
  );

  const written: Array<{ appointmentId: number; sessionId: string | null }> = [];
  let current: Planned | null = null;
  try {
    for (const p of planned) {
      current = p;
      const item = purchase.items.find((i) => i.mappingId === p.mappingId)!;
      // PENDING: KiviCare menahan email "booked" sampai lunas, sama seperti booking publik.
      const created = await createAppointment({
        clinicId: input.clinicId,
        doctorId: Number(pkg.doctorId),
        patientId,
        startDate: p.date,
        startTime: p.start,
        endDate: p.date,
        endTime: p.end,
        description: input.notes,
        serviceIds: [Number(p.mapping.serviceId)],
      });
      written.push({ appointmentId: created.id, sessionId: null });
      const rec = await recordSession({
        purchaseItemId: item.id,
        appointmentId: created.id,
        origin: 'checkout',
        openStatuses: [PURCHASE_STATUS.PENDING_PAYMENT],
      });
      if (!rec.ok) {
        throw { _tag: 'conflict', code: 'quota_exhausted', message: 'Kuota sesi untuk layanan ini sudah habis.' } satisfies PackageError;
      }
      written[written.length - 1].sessionId = rec.session.id;
    }
  } catch (err) {
    await rollback(purchase.id, written, now);
    if (isWpSlotTaken(err) && current) {
      throw slotProblem('taken', { packageItemId: current.packageItemId, date: current.date, startTime: current.start.slice(0, 5) });
    }
    throw err;
  }

  await schedulePackageUnpaidCancel(purchase.id, now);
  await logging.audit('package_purchase.created', {
    userId: null,
    resource: 'package_purchase',
    resourceId: purchase.id,
    action: 'package_purchase.created',
    metadata: { packageId: pkg.id, patientId, scheduled: planned.length, currency: pricing.currency },
  });
  const out = await purchaseCreatedView(purchase.id, now);
  if (!out) throw new Error(`Pembelian ${purchase.id} hilang tepat setelah dibuat`);
  return out;
}
```

- [ ] **Step 6: Tulis penerjemah galat dan rute POST**

```ts
// src/app/api/v1/public/package-purchases/errors.ts
/** Satu penerjemah galat → RFC 7807 untuk rute publik pembelian paket dan tautannya. */
import { NextResponse } from 'next/server';
import { badRequest, conflict, forbidden, notFound, serviceUnavailable, validationError } from '@/lib/problem-details';
import { TRANSIENT_RETRY_AFTER_SECONDS, isTransientBackendFailure } from '@/lib/transient-failure';
import { WpConfigError, WpEndpointError } from '@/lib/wp-endpoint';
import { isPackageError } from '@/services/packages/errors';
import { EmailConflictError } from '@/services/public/public-booking.service';

export function publicPackageErrorResponse(err: unknown): NextResponse {
  if (isPackageError(err)) {
    switch (err._tag) {
      case 'validation':
        return NextResponse.json(validationError('validation_failed', 'Data pemesanan paket tidak sah', undefined, err.errors), { status: 422 });
      case 'unprocessable':
        return NextResponse.json({ ...validationError(err.code, err.message), ...(err.extra ?? {}) }, { status: 422 });
      case 'conflict':
        return NextResponse.json({ ...conflict(err.code, err.message), ...(err.extra ?? {}) }, { status: 409 });
      case 'not_found':
        return NextResponse.json(notFound(err.code ?? 'package_not_found', err.message ?? 'Paket tidak ditemukan'), { status: 404 });
      case 'forbidden':
        return NextResponse.json(forbidden(err.code, err.message), { status: 403 });
      case 'bad_request':
        return NextResponse.json(badRequest(err.code, err.message), { status: 400 });
    }
  }
  if (err instanceof EmailConflictError) {
    return NextResponse.json(conflict('email_conflict', 'Email ini sudah terdaftar pada akun lain'), { status: 409 });
  }
  if (err instanceof WpConfigError) {
    console.error('[public/package-purchases] upstream misconfigured:', err.message);
    return NextResponse.json(serviceUnavailable('upstream_misconfigured', 'Layanan booking belum terhubung ke sistem klinik.'), { status: 503 });
  }
  if (err instanceof WpEndpointError) {
    console.error('[public/package-purchases] upstream write:', { status: err.status, message: err.message });
    if (err.status >= 500 || err.status === 0) {
      return NextResponse.json(
        serviceUnavailable('upstream_write_failed', 'Sistem klinik menolak penulisan untuk sementara. Coba lagi sebentar.'),
        { status: 503, headers: { 'Retry-After': '30' } },
      );
    }
    return NextResponse.json(conflict('upstream_write_rejected', 'Sistem klinik menolak permintaan ini.'), { status: 409 });
  }
  if (isTransientBackendFailure(err)) {
    return NextResponse.json(serviceUnavailable('service_unavailable', 'Layanan sedang sibuk. Coba lagi sebentar.'), {
      status: 503,
      headers: { 'Retry-After': String(TRANSIENT_RETRY_AFTER_SECONDS) },
    });
  }
  console.error('[public/package-purchases] unexpected error:', err);
  return NextResponse.json({ type: 'about:blank', title: 'Internal Server Error', status: 500 }, { status: 500 });
}
```

```ts
// src/app/api/v1/public/package-purchases/route.ts
/**
 * POST /api/v1/public/package-purchases — klien membeli paket (spec 2026-12-08 §3).
 * `Idempotency-Key` opsional, seperti booking publik: kiriman ulang yang sama mengembalikan
 * pembelian yang sama. Kuncinya diberi awalan `paket:` di tabel yang sama.
 */
import { NextRequest, NextResponse } from 'next/server';
import { clientIpOrNull } from '@/lib/client-ip';
import { conflict, notFound, tooManyRequests, validationError } from '@/lib/problem-details';
import { createRateLimiter, tupleKey } from '@/lib/rate-limit';
import { createPurchaseSchema } from '@/services/packages/public-validation';
import { createPackagePurchase, purchaseCreatedView } from '@/services/packages/purchase.service';
import {
  claimIdempotencyKey,
  completeIdempotencyKeyForPurchase,
  fingerprintOf,
  releaseIdempotencyKey,
} from '@/services/public/booking-idempotency.service';
import { publicPackageErrorResponse } from './errors';

export const dynamic = 'force-dynamic';

const limiter = createRateLimiter({ config: { lockoutAfter: 30, windowMs: 15 * 60_000 } });

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const parsed = createPurchaseSchema.safeParse(body);
  if (!parsed.success) {
    const p = validationError('invalid_input', parsed.error.issues[0]?.message ?? 'Data tidak sah');
    return NextResponse.json(p, { status: p.status });
  }

  const key = tupleKey(clientIpOrNull(req.headers) ?? 'unknown', parsed.data.clientEmail);
  const verdict = limiter.check(key);
  if (verdict.kind === 'lockout') {
    const retryAfter = Math.ceil(verdict.retryAfterMs / 1000);
    const p = tooManyRequests('rate_limited', retryAfter);
    return NextResponse.json(p, { status: p.status, headers: { 'Retry-After': String(retryAfter) } });
  }

  const raw = req.headers.get('Idempotency-Key')?.trim() || null;
  const idem = raw ? `paket:${raw}`.slice(0, 191) : null;
  if (idem) {
    const claim = await claimIdempotencyKey(idem, fingerprintOf(parsed.data));
    if (claim.kind === 'replay') {
      const view = claim.packagePurchaseId ? await purchaseCreatedView(claim.packagePurchaseId) : null;
      if (!view) {
        const p = notFound('purchase_gone', 'Pembelian dari permintaan ini sudah tidak ada.');
        return NextResponse.json(p, { status: p.status });
      }
      limiter.recordSuccess(key);
      return NextResponse.json({ data: view }, { status: 200 });
    }
    if (claim.kind === 'in_progress') {
      const p = conflict('booking_in_progress', 'Permintaan dengan Idempotency-Key ini masih berjalan. Coba lagi sebentar.');
      return NextResponse.json(p, { status: p.status, headers: { 'Retry-After': '2' } });
    }
    if (claim.kind === 'fingerprint_mismatch') {
      const p = validationError('idempotency_key_reused', 'Idempotency-Key ini sudah dipakai untuk pembelian lain.');
      return NextResponse.json(p, { status: p.status });
    }
  }

  let created: Awaited<ReturnType<typeof createPackagePurchase>>;
  try {
    created = await createPackagePurchase(parsed.data);
  } catch (err) {
    // Pembelian yang gagal sudah dibatalkan oleh service; kuncinya dikembalikan untuk kiriman ulang.
    if (idem) await releaseIdempotencyKey(idem);
    const res = publicPackageErrorResponse(err);
    if (res.status >= 400 && res.status < 500) limiter.recordFailure(key);
    return res;
  }

  if (idem) {
    try {
      await completeIdempotencyKeyForPurchase(idem, created.id);
    } catch (err) {
      console.error('[public/package-purchases] pembelian tertulis tetapi kuncinya tidak dicatat', { purchaseId: created.id }, err);
    }
  }
  limiter.recordSuccess(key);
  return NextResponse.json({ data: created }, { status: 201 });
}
```

- [ ] **Step 7: Jalankan, pastikan lolos**

Run: `npx vitest run tests/services/packages-purchase.service.test.ts tests/integration/packages/fase-2.test.ts tests/public-booking tests/unit/public && npx tsc --noEmit`
Expected: semua PASS (7 tes service + 7 tes integrasi; tes booking publik dan idempotency lama tetap hijau), tsc 0 error.

- [ ] **Step 8: Commit**

```bash
git add prisma/manual/2026-12-09-paket-sesi-fase-2.sql prisma/schema.prisma src/services/public/booking-idempotency.service.ts src/services/public/public-booking.service.ts src/services/packages/public-validation.ts src/services/packages/view.ts src/services/packages/purchase.service.ts src/app/api/v1/public/package-purchases/errors.ts src/app/api/v1/public/package-purchases/route.ts tests/services/packages-purchase.service.test.ts tests/integration/packages/fase-2.test.ts
git commit -m "feat(paket-sesi): klien membeli paket dengan jadwal awal opsional

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 7: Jalur lunas paket dan email konfirmasi

**Files:**
- Create: `src/services/packages/emails.ts`, `src/services/packages/paid.service.ts`
- Modify: `src/services/packages/appointments.ts` (`confirmPackageAppointment`), `tests/unit/approval/status-writers-invariant.test.ts`
- Test: `tests/unit/packages/appointments.test.ts` (ganti seluruh isi), `tests/unit/packages/emails.test.ts`, `tests/services/packages-paid.service.test.ts`

**Interfaces:**
- Consumes:
  - Dari approval: `shouldHoldForApproval`, `holdForApproval({ row, paymentOrderId, now, paket })` (Task 3), `completeApproval`, `findApproval`
  - `setAppointmentStatus(id, BOOKED, payment)`, `syncSessionReminders`
  - Dari repo Task 2: `activatePurchase`, `findPurchase`, `markRefundOwed`
  - Lain-lain: `expiresAtFor`, `purchaseView`, `scheduleTokenFor`, `settlePackageSessionSafe`, `refundRecipient`, `findWpUserContact`, `findPatientLanguage`, `formatWaktu`
- Produces:
  - `type ConfirmOutcome = 'booked' | 'held' | 'skipped'`
  - `confirmPackageAppointment(row: SessionRow, order: Pick<PaymentOrder, 'id' | 'gateway' | 'wcOrderId' | 'transactionId'>, now?: Date): Promise<ConfirmOutcome>`
  - `type PackageConfirmationInput`
  - `buildPackageConfirmationEmail(f: PackageConfirmationInput, language?: PatientLanguage): BuiltEmail`
  - `buildPurchasePaidAfterCancelEmail(f: { name: string; clientName: string; packageName: string; purchaseId: string; wcOrderId: number; gateway: string; amount: string }): BuiltEmail`
  - `applyPaidSideEffectsPackage(order: PaymentOrder, opts?: { justPaid?: boolean }, now?: Date): Promise<void>`
  - `confirmScheduledSessions(purchase: PurchaseRow, order: PaymentOrder, now: Date): Promise<number>` (jumlah yang BOOKED atau ditahan)
  - `sendPackageConfirmation(purchaseId: string, now?: Date): Promise<void>` (tidak pernah melempar)
  - `recordPurchasePaidAfterCancel(purchase: PurchaseRow, order: PaymentOrder, now: Date): Promise<void>`

- [ ] **Step 1: Tulis tes yang gagal**

Ganti seluruh isi `tests/unit/packages/appointments.test.ts` dengan:

```ts
// tests/unit/packages/appointments.test.ts
/**
 * Penulisan status janji paket (satu berkas, terdaftar di status-writers-invariant).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_STATUS, type SessionRow } from '@/repositories/wp/sessions.repo';

const writes = vi.hoisted(() => ({ cancelAppointment: vi.fn(), setAppointmentStatus: vi.fn() }));
vi.mock('@/repositories/wp/appointments.write', () => writes);
const approval = vi.hoisted(() => ({
  closeOnCancel: vi.fn(), shouldHoldForApproval: vi.fn(), holdForApproval: vi.fn(), completeApproval: vi.fn(),
}));
vi.mock('@/services/approval/service', () => approval);
const store = vi.hoisted(() => ({ findApproval: vi.fn() }));
vi.mock('@/services/approval/store', async (orig) => ({ ...(await orig<typeof import('@/services/approval/store')>()), ...store }));
const sessions = vi.hoisted(() => ({ findSessionById: vi.fn() }));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()),
  findSessionById: (...a: unknown[]) => sessions.findSessionById(...a),
}));
const reminders = vi.hoisted(() => ({ syncSessionReminders: vi.fn() }));
vi.mock('@/services/session/reminder-schedule', async (orig) => ({
  ...(await orig<typeof import('@/services/session/reminder-schedule')>()),
  syncSessionReminders: (...a: unknown[]) => reminders.syncSessionReminders(...a),
}));

import { cancelPackageAppointment, confirmPackageAppointment } from '@/services/packages/appointments';

const NOW = new Date('2026-12-09T03:00:00Z');
const ORDER = { id: 'po_pkg', gateway: 'xendit', wcOrderId: 4001, transactionId: 'tx1' };
const row = (over: Partial<SessionRow> = {}): SessionRow => ({
  id: 901, clinicId: 4, professionalId: 34, clientId: 522, professionalName: 'Dianda', clientName: 'Ada',
  clientEmail: 'ada@contoh.test', professionalEmail: 'd@k.test', slotDate: '2026-12-11', startTime: '10:00:00',
  endTime: '11:00:00', timezone: 'Asia/Jakarta', status: SESSION_STATUS.PENDING, serviceIds: [3002], description: null,
  createdAt: NOW, ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  store.findApproval.mockResolvedValue(null);
  approval.shouldHoldForApproval.mockResolvedValue(false);
  sessions.findSessionById.mockResolvedValue(row({ status: SESSION_STATUS.BOOKED }));
});

describe('cancelPackageAppointment', () => {
  it('batal lewat plugin, lalu permintaan persetujuan ditutup TANPA refund', async () => {
    await cancelPackageAppointment(7, 'u_staf', NOW);
    expect(writes.cancelAppointment).toHaveBeenCalledWith(7);
    expect(approval.closeOnCancel).toHaveBeenCalledWith(7, 'u_staf', NOW, false);
  });
});

describe('confirmPackageAppointment', () => {
  it('tanpa persetujuan: BOOKED dengan data pembayaran paket, lalu pengingat', async () => {
    expect(await confirmPackageAppointment(row(), ORDER, NOW)).toBe('booked');
    expect(writes.setAppointmentStatus).toHaveBeenCalledWith(901, 1, { gateway: 'xendit', wcOrderId: 4001, transactionId: 'tx1' });
    expect(reminders.syncSessionReminders).toHaveBeenCalled();
  });
  it('psikolog ber-approval: ditahan, email tanpa janji refund', async () => {
    approval.shouldHoldForApproval.mockResolvedValue(true);
    expect(await confirmPackageAppointment(row(), ORDER, NOW)).toBe('held');
    expect(approval.holdForApproval).toHaveBeenCalledWith({ row: row(), paymentOrderId: 'po_pkg', now: NOW, paket: true });
    expect(writes.setAppointmentStatus).not.toHaveBeenCalled();
  });
  it('sudah punya catatan APPROVED yang belum sampai: diselesaikan', async () => {
    store.findApproval.mockResolvedValue({ state: 'APPROVED', appointmentId: 901 });
    expect(await confirmPackageAppointment(row(), ORDER, NOW)).toBe('skipped');
    expect(approval.completeApproval).toHaveBeenCalled();
  });
  it('bukan PENDING: tidak disentuh', async () => {
    expect(await confirmPackageAppointment(row({ status: SESSION_STATUS.BOOKED }), ORDER, NOW)).toBe('skipped');
    expect(writes.setAppointmentStatus).not.toHaveBeenCalled();
  });
});
```

```ts
// tests/unit/packages/emails.test.ts
import { describe, expect, it } from 'vitest';
import { buildPackageConfirmationEmail, buildPurchasePaidAfterCancelEmail } from '@/services/packages/emails';

const base = {
  clientName: 'Ada <b>', packageName: 'Paket Terapi 4 Sesi', professionalName: 'Dianda',
  sessions: [{ serviceName: 'Tes Psikologi', tanggal: 'Kamis, 10 Desember 2026', jam: '09:00' }],
  remaining: 3, expiresOn: 'Senin, 8 Maret 2027',
  link: 'https://appointment.praktiqu.test/paket/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE',
};

describe('email konfirmasi paket', () => {
  it('menyebut sesi terjadwal, sisa sesi, masa berlaku, batas batal, dan tautan', () => {
    const e = buildPackageConfirmationEmail(base, 'id');
    expect(e.subject).toBe('Paket Paket Terapi 4 Sesi sudah aktif');
    expect(e.text).toContain('Tes Psikologi: Kamis, 10 Desember 2026, pukul 09:00 (waktu klinik)');
    expect(e.text).toContain('3 sesi lagi bisa Anda jadwalkan');
    expect(e.text).toContain('Paket berlaku sampai Senin, 8 Maret 2027');
    expect(e.text).toContain('24 jam sebelum sesi dimulai');
    expect(e.text).toContain(base.link);
    expect(e.html).toContain(`href="${base.link}"`);
    expect(e.html).toContain('Ada &lt;b&gt;');
  });
  it('semua sesi sudah dijadwalkan, tanpa masa berlaku', () => {
    const e = buildPackageConfirmationEmail({ ...base, remaining: 0, expiresOn: null }, 'id');
    expect(e.text).toContain('Semua sesi sudah dijadwalkan');
    expect(e.text).not.toContain('berlaku sampai');
  });
  it('bahasa Inggris', () => {
    const e = buildPackageConfirmationEmail(base, 'en');
    expect(e.subject).toBe('Your package Paket Terapi 4 Sesi is active');
    expect(e.text).toContain('3 more session(s)');
  });
});

describe('email paket dibayar setelah batal', () => {
  it('untuk admin klinik: harus direfund manual', () => {
    const e = buildPurchasePaidAfterCancelEmail({
      name: 'Admin', clientName: 'Ada', packageName: 'Paket Terapi', purchaseId: 'clp1', wcOrderId: 4001, gateway: 'xendit', amount: 'Rp 1.500.000',
    });
    expect(e.subject).toBe('Pembayaran masuk untuk paket yang sudah dibatalkan: Ada');
    expect(e.text).toContain('Rp 1.500.000');
    expect(e.text).toContain('#4001');
  });
});
```

```ts
// tests/services/packages-paid.service.test.ts
/**
 * Lunas → pembelian aktif, sesi awal diproses seperti booking lunas (persetujuan atau BOOKED),
 * email konfirmasi sekali; uang setelah batal → refund ditandai. Spec 2026-12-08 §3.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { scheduleTokenFor } from '@/lib/public/package-token';

const repo = vi.hoisted(() => ({ findPurchase: vi.fn(), activatePurchase: vi.fn(), markRefundOwed: vi.fn() }));
vi.mock('@/repositories/package-purchases.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/package-purchases.repo')>()), ...repo }));
const doctors = vi.hoisted(() => ({ findDoctorById: vi.fn() }));
vi.mock('@/repositories/wp/doctors.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/doctors.repo')>()), ...doctors }));
const sessions = vi.hoisted(() => ({ listSessionsByIds: vi.fn() }));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()),
  listSessionsByIds: (...a: unknown[]) => sessions.listSessionsByIds(...a),
}));
const appts = vi.hoisted(() => ({ confirmPackageAppointment: vi.fn() }));
vi.mock('@/services/packages/appointments', () => appts);
const hooks = vi.hoisted(() => ({ settlePackageSessionSafe: vi.fn() }));
vi.mock('@/services/packages/session-hooks', () => hooks);
const jobsClient = vi.hoisted(() => ({ jobs: { enqueue: vi.fn(), cancel: vi.fn() } }));
vi.mock('@/lib/jobs/client', () => jobsClient);
const email = vi.hoisted(() => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/email', () => email);
const store = vi.hoisted(() => ({ findWpUserContact: vi.fn() }));
vi.mock('@/services/approval/store', async (orig) => ({ ...(await orig<typeof import('@/services/approval/store')>()), ...store }));
const bahasa = vi.hoisted(() => ({ findPatientLanguage: vi.fn() }));
vi.mock('@/repositories/wp/patient-language.repo', () => bahasa);
const view = vi.hoisted(() => ({ purchaseView: vi.fn() }));
vi.mock('@/services/packages/view', () => view);
const pac = vi.hoisted(() => ({ refundRecipient: vi.fn() }));
vi.mock('@/services/payments/paid-after-cancel', () => pac);
const log = vi.hoisted(() => ({ logging: { audit: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import { applyPaidSideEffectsPackage } from '@/services/packages/paid.service';

const PUR = 'clpembelian000000000000001';
const NOW = new Date('2026-12-08T03:00:00Z');
const ORDER = { id: 'po_pkg', source: 'package', packagePurchaseId: PUR, gateway: 'xendit', wcOrderId: 4001, transactionId: 'tx1' } as never;

const purchase = (status: string) => ({
  id: PUR, status, doctorId: 34n, clinicId: 4n, patientId: 522n, validityDays: 90, expiresAt: null,
  packageName: 'Paket Terapi 4 Sesi', price: 1_500_000, priceUsd: null, currency: 'IDR',
  items: [{ id: 'it1', sessions: [
    { id: 's1', appointmentId: 901n, status: 'scheduled' },
    { id: 's2', appointmentId: 902n, status: 'scheduled' },
  ] }],
});

beforeEach(() => {
  vi.clearAllMocks();
  process.env.APP_PUBLIC_URL = 'https://appointment.praktiqu.test';
  doctors.findDoctorById.mockResolvedValue({ id: 34n, timezone: 'Asia/Jakarta' });
  repo.activatePurchase.mockResolvedValue(true);
  sessions.listSessionsByIds.mockResolvedValue([{ id: 901, status: 'PENDING' }, { id: 902, status: 'CANCELLED' }]);
  appts.confirmPackageAppointment.mockResolvedValue('booked');
  store.findWpUserContact.mockResolvedValue({ email: 'ada@contoh.test', name: 'Ada' });
  bahasa.findPatientLanguage.mockResolvedValue('id');
  view.purchaseView.mockResolvedValue({
    packageName: 'Paket Terapi 4 Sesi', professionalName: 'Dianda',
    sessions: [{ status: 'scheduled', date: '2026-12-10', startTime: '09:00', serviceName: 'Tes Psikologi' }],
    items: [{ remaining: 3 }],
  });
});

describe('applyPaidSideEffectsPackage', () => {
  it('pembayaran pertama: aktif dengan expiresAt, sesi PENDING dikonfirmasi, sesi batal diselesaikan, email sekali', async () => {
    repo.findPurchase.mockResolvedValue(purchase('pending_payment'));
    await applyPaidSideEffectsPackage(ORDER, { justPaid: true }, NOW);

    expect(repo.activatePurchase).toHaveBeenCalledWith(PUR, NOW, new Date('2027-03-08T16:59:59.999Z'));
    expect(jobsClient.jobs.cancel).toHaveBeenCalledWith({ hook: 'praktiqu_payment_auto_cancel', args: { wcOrderId: 4001 } });
    expect(appts.confirmPackageAppointment).toHaveBeenCalledTimes(1);
    expect(appts.confirmPackageAppointment.mock.calls[0][0]).toMatchObject({ id: 901 });
    expect(hooks.settlePackageSessionSafe).toHaveBeenCalledWith(902, 'cancelled', NOW);
    expect(email.sendEmail).toHaveBeenCalledTimes(1);
    const sent = email.sendEmail.mock.calls[0][0] as { to: string; text: string; template: string };
    expect(sent.to).toBe('ada@contoh.test');
    expect(sent.template).toBe('package_confirmation');
    expect(sent.text).toContain(`https://appointment.praktiqu.test/paket/${scheduleTokenFor(PUR)}`);
  });

  it('replay (sudah aktif): sesi diproses ulang secara idempoten, tanpa email kedua', async () => {
    repo.findPurchase.mockResolvedValue(purchase('active'));
    await applyPaidSideEffectsPackage(ORDER, {}, NOW);
    expect(repo.activatePurchase).not.toHaveBeenCalled();
    expect(appts.confirmPackageAppointment).toHaveBeenCalledTimes(1);
    expect(email.sendEmail).not.toHaveBeenCalled();
  });

  it('uang masuk untuk pembelian yang sudah batal: refund harga penuh ditandai, admin klinik disurati', async () => {
    repo.findPurchase.mockResolvedValue(purchase('cancelled'));
    repo.markRefundOwed.mockResolvedValue(true);
    pac.refundRecipient.mockResolvedValue({ email: 'admin@klinik.test', name: 'Admin' });
    await applyPaidSideEffectsPackage(ORDER, { justPaid: true }, NOW);
    expect(repo.markRefundOwed).toHaveBeenCalledWith(PUR, new Prisma.Decimal(1_500_000));
    expect(email.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: 'admin@klinik.test', template: 'package-paid-after-cancel' }));
    expect(repo.activatePurchase).not.toHaveBeenCalled();
    expect(appts.confirmPackageAppointment).not.toHaveBeenCalled();
  });

  it('pembelian batal dan bukan pembayaran baru: tidak ada apa-apa', async () => {
    repo.findPurchase.mockResolvedValue(purchase('cancelled'));
    await applyPaidSideEffectsPackage(ORDER, {}, NOW);
    expect(repo.markRefundOwed).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `npx vitest run tests/unit/packages/appointments.test.ts tests/unit/packages/emails.test.ts tests/services/packages-paid.service.test.ts`
Expected: FAIL, `confirmPackageAppointment`, `emails`, dan `paid.service` belum ada.

- [ ] **Step 3: Tambah `confirmPackageAppointment`**

Ganti seluruh isi `src/services/packages/appointments.ts` dengan:

```ts
// src/services/packages/appointments.ts
/**
 * SEMUA penulisan status janji milik paket sesi ada di berkas ini. Ia terdaftar di
 * tests/unit/approval/status-writers-invariant.test.ts dan memeriksa persetujuan psikolog.
 *
 * Membatalkan sesi paket tidak pernah meninggalkan refund untuk janjinya, karena uangnya
 * melekat pada pembelian (spec 2026-12-08 §4). Mengonfirmasi sesi paket memakai jalur yang
 * sama dengan booking lunas: ditahan untuk psikolog ber-approval, atau BOOKED dengan data
 * pembayaran order paket supaya KiviCare mengirim email booking-nya.
 */
import type { PaymentOrder } from '@prisma/client';
import { APPOINTMENT_STATUS } from '@/repositories/wp/appointments.repo';
import { cancelAppointment, setAppointmentStatus } from '@/repositories/wp/appointments.write';
import { SESSION_STATUS, findSessionById, type SessionRow } from '@/repositories/wp/sessions.repo';
import { closeOnCancel, completeApproval, holdForApproval, shouldHoldForApproval } from '@/services/approval/service';
import { APPROVAL_STATE, findApproval } from '@/services/approval/store';
import { syncSessionReminders } from '@/services/session/reminder-schedule';

export type ConfirmOutcome = 'booked' | 'held' | 'skipped';

export async function cancelPackageAppointment(
  appointmentId: number,
  actorId: string | null = null,
  now: Date = new Date(),
): Promise<void> {
  // Lewat plugin: email pembatalan KiviCare, telemed, dan pengingat ikut dibereskan.
  await cancelAppointment(appointmentId);
  await closeOnCancel(appointmentId, actorId, now, false);
}

/** Sesi paket yang sudah dibayar lewat pembeliannya: persetujuan psikolog, atau BOOKED. Idempoten. */
export async function confirmPackageAppointment(
  row: SessionRow,
  order: Pick<PaymentOrder, 'id' | 'gateway' | 'wcOrderId' | 'transactionId'>,
  now: Date = new Date(),
): Promise<ConfirmOutcome> {
  if (row.status !== SESSION_STATUS.PENDING) return 'skipped';

  const approval = await findApproval(row.id);
  if (approval) {
    // Disetujui tapi konfirmasinya belum sampai ke plugin: selesaikan. AWAITING: biarkan.
    if (approval.state === APPROVAL_STATE.APPROVED) await completeApproval(approval);
    return 'skipped';
  }
  if (await shouldHoldForApproval(row, now)) {
    await holdForApproval({ row, paymentOrderId: order.id, now, paket: true });
    return 'held';
  }

  await setAppointmentStatus(row.id, APPOINTMENT_STATUS.BOOKED, {
    gateway: order.gateway,
    wcOrderId: order.wcOrderId,
    transactionId: order.transactionId,
  });
  const booked = await findSessionById(row.id);
  if (booked) await syncSessionReminders(booked);
  return 'booked';
}
```

Di `tests/unit/approval/status-writers-invariant.test.ts`, ganti entri `'src/services/packages/appointments.ts'` dengan:

```ts
  'src/services/packages/appointments.ts': {
    writes: 2,
    approvalAware: true,
    why: 'paket sesi: pembatalan janji paket (tanpa refund) dan konfirmasi sesi lunas (persetujuan atau BOOKED)',
  },
```

- [ ] **Step 4: Tulis `emails.ts` dan `paid.service.ts`**

```ts
// src/services/packages/emails.ts
/**
 * Email paket sesi (spec 2026-12-08 §3). Murni: semua masuk sebagai argumen, tanggal dan jam
 * sudah diformat pemanggil (formatWaktu), jadi setiap salinan teruji tanpa mock.
 */
import type { PatientLanguage } from '@/lib/patient-language';
import { escapeHtml, type BuiltEmail } from '@/services/session/reminder-email';

export type PackageConfirmationInput = {
  clientName: string;
  packageName: string;
  professionalName: string;
  sessions: { serviceName: string; tanggal: string; jam: string }[];
  /** Sesi yang masih bisa dijadwalkan. */
  remaining: number;
  /** Tanggal kedaluwarsa yang sudah diformat, atau null (tanpa batas). */
  expiresOn: string | null;
  link: string;
};

export function buildPackageConfirmationEmail(f: PackageConfirmationInput, language: PatientLanguage = 'id'): BuiltEmail {
  const en = language === 'en';
  const subject = en ? `Your package ${f.packageName} is active` : `Paket ${f.packageName} sudah aktif`;
  const hello = en ? `Hello ${f.clientName},` : `Halo ${f.clientName},`;
  const intro = en
    ? `We have received your payment for ${f.packageName} with ${f.professionalName}.`
    : `Pembayaran paket ${f.packageName} bersama ${f.professionalName} sudah kami terima.`;
  const head = f.sessions.length === 0 ? null : en ? 'Your scheduled sessions:' : 'Sesi yang sudah dijadwalkan:';
  const list = f.sessions.map((s) =>
    en ? `${s.serviceName}: ${s.tanggal}, ${s.jam} (clinic time)` : `${s.serviceName}: ${s.tanggal}, pukul ${s.jam} (waktu klinik)`,
  );
  const rest =
    f.remaining > 0
      ? en
        ? `You can book ${f.remaining} more session(s) at any time with the link below.`
        : `${f.remaining} sesi lagi bisa Anda jadwalkan kapan saja lewat tautan di bawah.`
      : en
        ? 'All sessions are scheduled. The link below still lets you view or cancel them.'
        : 'Semua sesi sudah dijadwalkan. Tautan di bawah tetap bisa dipakai untuk melihat atau membatalkan jadwal.';
  const valid = f.expiresOn
    ? en
      ? `The package is valid until ${f.expiresOn}. Every session has to take place before then.`
      : `Paket berlaku sampai ${f.expiresOn}. Semua sesi harus berlangsung sebelum tanggal itu.`
    : null;
  const cancel = en
    ? 'You can cancel a session yourself up to 24 hours before it starts; after that it counts as used.'
    : 'Anda bisa membatalkan sesi sendiri paling lambat 24 jam sebelum sesi dimulai; setelah itu sesi dihitung terpakai.';
  const label = en ? 'Manage your package' : 'Atur jadwal paket';
  const keep = en
    ? 'Keep this email: the link is the key to your package. Do not forward it.'
    : 'Simpan email ini: tautannya adalah kunci paket Anda. Jangan diteruskan ke orang lain.';

  const text = [
    hello,
    intro,
    head ? [head, ...list.map((l) => `- ${l}`)].join('\n') : null,
    rest,
    valid,
    cancel,
    `${label}: ${f.link}`,
    keep,
  ]
    .filter((p): p is string => p !== null)
    .join('\n\n');

  const p = (s: string) => `<p>${escapeHtml(s)}</p>`;
  const html = [
    p(hello),
    p(intro),
    head ? `${p(head)}\n<ul>\n${list.map((l) => `  <li>${escapeHtml(l)}</li>`).join('\n')}\n</ul>` : null,
    p(rest),
    valid ? p(valid) : null,
    p(cancel),
    `<p><a href="${escapeHtml(f.link)}">${escapeHtml(label)}</a></p>`,
    p(keep),
  ]
    .filter((s): s is string => s !== null)
    .join('\n');

  return { subject, html, text };
}

/** Untuk admin klinik: uang masuk untuk pembelian yang sudah dibatalkan. Refund manual. */
export function buildPurchasePaidAfterCancelEmail(f: {
  name: string;
  clientName: string;
  packageName: string;
  purchaseId: string;
  wcOrderId: number;
  gateway: string;
  amount: string;
}): BuiltEmail {
  const paragraphs = [
    `Halo ${f.name},`,
    `${f.clientName} membayar paket ${f.packageName} setelah pembeliannya dibatalkan (tidak dibayar tepat waktu). Uangnya sudah masuk, tetapi paketnya tetap batal, jadi pembayaran ini perlu dikembalikan ke klien.`,
    `Jumlah: ${f.amount}. Order WooCommerce #${f.wcOrderId} (${f.gateway}). Id pembelian: ${f.purchaseId}.`,
    'Proses pengembaliannya secara manual seperti refund lain. Daftar refund paket di dasbor menyusul di fase berikutnya.',
  ];
  return {
    subject: `Pembayaran masuk untuk paket yang sudah dibatalkan: ${f.clientName}`,
    text: paragraphs.join('\n\n'),
    html: paragraphs.map((s) => `<p>${escapeHtml(s)}</p>`).join('\n'),
  };
}
```

```ts
// src/services/packages/paid.service.ts
/**
 * Pembayaran paket lunas (spec 2026-12-08 §3, markPaid → applyPaidSideEffectsPackage).
 * Idempoten dan boleh diulang seperti jalur publik: webhook, polling status, dan
 * rekonsiliasi per jam bisa memanggilnya berkali-kali.
 *
 *   - Pembelian pending_payment → active (sekali), purchasedAt = sekarang, expiresAt = akhir
 *     hari terakhir masa berlaku (zona klinik).
 *   - Setiap janji awal yang masih PENDING diproses seperti booking lunas (confirmPackageAppointment).
 *     Janji yang sudah dibatalkan diselesaikan sebagai sesi kuota.
 *   - Email konfirmasi paket dengan tautan penjadwalan, HANYA oleh pemanggil yang mengaktifkan.
 *   - Uang masuk untuk pembelian yang sudah cancelled → refund ditandai dan admin klinik disurati.
 */
import { Prisma, type PaymentOrder } from '@prisma/client';
import { sendEmail } from '@/lib/email';
import { jobs } from '@/lib/jobs/client';
import { logging } from '@/lib/logging';
import { scheduleTokenFor } from '@/lib/public/package-token';
import { getPublicAppUrl } from '@/lib/public-url';
import { DEFAULT_TIMEZONE, buildUtcDateTime } from '@/lib/time';
import {
  PURCHASE_STATUS,
  SESSION_QUOTA_STATUS,
  activatePurchase,
  findPurchase,
  markRefundOwed,
  type PurchaseRow,
} from '@/repositories/package-purchases.repo';
import { findDoctorById } from '@/repositories/wp/doctors.repo';
import { findPatientLanguage } from '@/repositories/wp/patient-language.repo';
import { SESSION_STATUS, listSessionsByIds } from '@/repositories/wp/sessions.repo';
import { findWpUserContact } from '@/services/approval/store';
import { toMinutes } from '@/services/booking/slot-math';
import { refundRecipient } from '@/services/payments/paid-after-cancel';
import { formatWaktu } from '@/services/session/reminder-email';
import { confirmPackageAppointment } from './appointments';
import { buildPackageConfirmationEmail, buildPurchasePaidAfterCancelEmail } from './emails';
import { expiresAtFor } from './policy';
import { settlePackageSessionSafe } from './session-hooks';
import { purchaseView } from './view';

/** Jumlah sesi yang BOOKED atau ditahan untuk persetujuan oleh panggilan ini. */
export async function confirmScheduledSessions(purchase: PurchaseRow, order: PaymentOrder, now: Date): Promise<number> {
  const scheduled = purchase.items.flatMap((i) => i.sessions.filter((s) => s.status === SESSION_QUOTA_STATUS.SCHEDULED));
  if (scheduled.length === 0) return 0;
  const rows = await listSessionsByIds(scheduled.map((s) => Number(s.appointmentId)));
  let confirmed = 0;
  for (const row of rows) {
    try {
      if (row.status === SESSION_STATUS.CANCELLED) {
        await settlePackageSessionSafe(row.id, 'cancelled', now);
        continue;
      }
      const outcome = await confirmPackageAppointment(row, order, now);
      if (outcome !== 'skipped') confirmed += 1;
    } catch (err) {
      // Dicatat, tidak dilempar: panggilan berikutnya (polling, rekonsiliasi) mengulang sesi ini.
      await logging.error('package: mengonfirmasi sesi paket gagal', err, {
        resource: 'session',
        resourceId: String(row.id),
        metadata: { purchaseId: purchase.id },
      });
    }
  }
  return confirmed;
}

export async function sendPackageConfirmation(purchaseId: string, now: Date = new Date()): Promise<void> {
  try {
    const purchase = await findPurchase(purchaseId);
    if (!purchase) return;
    const contact = await findWpUserContact(Number(purchase.patientId));
    if (!contact) {
      await logging.warn('package: klien tanpa email — konfirmasi paket tidak terkirim', {
        resource: 'package_purchase',
        resourceId: purchaseId,
      });
      return;
    }
    const view = await purchaseView(purchase, now);
    const doctor = await findDoctorById(purchase.doctorId);
    const tz = doctor?.timezone || DEFAULT_TIMEZONE;
    const language = await findPatientLanguage(Number(purchase.patientId));
    const sessions = view.sessions
      .filter((s) => s.status === SESSION_QUOTA_STATUS.SCHEDULED && s.date && s.startTime)
      .map((s) => {
        const w = formatWaktu(buildUtcDateTime(s.date!, toMinutes(s.startTime!), tz), tz, language);
        return { serviceName: s.serviceName, tanggal: w.tanggal, jam: w.jam };
      });
    const built = buildPackageConfirmationEmail(
      {
        clientName: contact.name,
        packageName: view.packageName,
        professionalName: view.professionalName,
        sessions,
        remaining: view.items.reduce((n, i) => n + i.remaining, 0),
        expiresOn: purchase.expiresAt ? formatWaktu(purchase.expiresAt, tz, language).tanggal : null,
        link: `${getPublicAppUrl()}/paket/${scheduleTokenFor(purchase.id)}`,
      },
      language,
    );
    await sendEmail({ to: contact.email, subject: built.subject, html: built.html, text: built.text, template: 'package_confirmation' });
  } catch (err) {
    await logging.error('package: email konfirmasi paket gagal', err, { resource: 'package_purchase', resourceId: purchaseId });
  }
}

export async function recordPurchasePaidAfterCancel(purchase: PurchaseRow, order: PaymentOrder, now: Date): Promise<void> {
  const usd = purchase.currency === 'USD' && purchase.priceUsd !== null;
  const amount = usd ? purchase.priceUsd! : new Prisma.Decimal(purchase.price);
  // Catatan lebih dulu: replay yang datang selagi email dikirim harus sudah menemukannya.
  if (!(await markRefundOwed(purchase.id, amount))) return;

  await logging.audit('package_purchase.paid_after_cancel', {
    userId: null,
    resource: 'package_purchase',
    resourceId: purchase.id,
    action: 'package_purchase.paid_after_cancel',
    metadata: { wcOrderId: order.wcOrderId, paymentOrderId: order.id, refundAmount: amount.toFixed(2), at: now.toISOString() },
  });

  const to = await refundRecipient(Number(purchase.clinicId));
  if (!to) {
    await logging.warn('Paket dibayar setelah batal: klinik tanpa admin atau email', {
      resource: 'package_purchase',
      resourceId: purchase.id,
    });
    return;
  }
  try {
    const contact = await findWpUserContact(Number(purchase.patientId));
    const built = buildPurchasePaidAfterCancelEmail({
      name: to.name,
      clientName: contact?.name ?? 'Klien',
      packageName: purchase.packageName,
      purchaseId: purchase.id,
      wcOrderId: order.wcOrderId,
      gateway: order.gateway,
      amount: usd ? `USD ${amount.toFixed(2)}` : `Rp ${purchase.price.toLocaleString('id-ID')}`,
    });
    await sendEmail({ to: to.email, subject: built.subject, html: built.html, text: built.text, template: 'package-paid-after-cancel' });
  } catch (err) {
    await logging.error('Paket dibayar setelah batal: email ke klinik gagal', err, {
      resource: 'package_purchase',
      resourceId: purchase.id,
    });
  }
}

export async function applyPaidSideEffectsPackage(
  order: PaymentOrder,
  opts: { justPaid?: boolean } = {},
  now: Date = new Date(),
): Promise<void> {
  if (!order.packagePurchaseId) return;
  const purchase = await findPurchase(order.packagePurchaseId);
  if (!purchase) return;

  if (purchase.status === PURCHASE_STATUS.CANCELLED) {
    if (opts.justPaid) await recordPurchasePaidAfterCancel(purchase, order, now);
    return;
  }

  let activated = false;
  if (purchase.status === PURCHASE_STATUS.PENDING_PAYMENT) {
    const doctor = await findDoctorById(purchase.doctorId);
    activated = await activatePurchase(
      purchase.id,
      now,
      expiresAtFor(now, purchase.validityDays, doctor?.timezone || DEFAULT_TIMEZONE),
    );
    if (!activated) {
      // Pemanggil lain mengaktifkannya di antara baca dan tulis; ia yang mengirim email.
      const again = await findPurchase(purchase.id);
      if (!again || again.status !== PURCHASE_STATUS.ACTIVE) return;
    }
  } else if (purchase.status !== PURCHASE_STATUS.ACTIVE) {
    return;
  }

  await jobs.cancel({ hook: 'praktiqu_payment_auto_cancel', args: { wcOrderId: order.wcOrderId } });
  await confirmScheduledSessions(purchase, order, now);
  if (activated) await sendPackageConfirmation(purchase.id, now);
}
```

- [ ] **Step 5: Jalankan, pastikan lolos**

Run: `npx vitest run tests/unit/packages tests/services/packages-paid.service.test.ts tests/unit/approval/status-writers-invariant.test.ts && npx tsc --noEmit`
Expected: semua PASS, tsc 0 error.

- [ ] **Step 6: Commit**

```bash
git add src/services/packages/appointments.ts src/services/packages/emails.ts src/services/packages/paid.service.ts tests/unit/packages/appointments.test.ts tests/unit/packages/emails.test.ts tests/services/packages-paid.service.test.ts tests/unit/approval/status-writers-invariant.test.ts
git commit -m "feat(paket-sesi): jalur lunas paket, persetujuan per sesi, dan email konfirmasi

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Pembayaran paket (order WooCommerce, status, webhook)

**Files:**
- Create:
  - `src/app/api/v1/public/package-purchases/[id]/payment/route.ts`
  - `src/app/api/v1/public/package-purchases/[id]/payment-status/route.ts`
- Modify:
  - `src/lib/wp-endpoint.ts` (`CreateWcOrderInput`)
  - `src/services/payments/payment.service.ts`
  - `src/app/api/v1/sessions/payment-webhook/route.ts`
- Test: `tests/payments/package-payment.test.ts`

**Interfaces:**
- Consumes:
  - Dari payment.service (privat): `gateUsdCharge`, `assertChargedAsQuoted`, `reconcileIfStale`
  - `applyPaidSideEffectsPackage` (Task 7), `cancelPurchaseIfUnpaid` (Task 5)
  - Dari Task 2: `findPurchase`, `signPackagePaymentToken`, `verifyPackagePaymentToken`, `scheduleTokenFor`
  - `findWpUserContact`, `purchaseView`
- Produces:
  - `PaymentSource` mendapat `'package'`
  - `CreatePaymentOrderInput.packagePurchaseId?: string | null`
  - `CreateWcOrderInput.source` mendapat `'package'`, dan field baru `packagePurchaseId?: string`
  - `getPaymentOrderByPurchase(purchaseId: string): Promise<PaymentOrder | null>`
  - `class PurchaseNotFoundError`, `class PurchaseNotPendingError`
  - `initiatePackagePayment(purchaseId: string, method?: PaymentMethod): Promise<{ checkoutUrl: string; chargedAmount: number; chargedCurrency: string }>`
  - `interface PackagePaymentStatusView extends PaymentStatusView { purchaseStatus: string; scheduleToken: string | null }`
  - `checkPackagePaymentStatus(purchaseId: string): Promise<PackagePaymentStatusView>`

- [ ] **Step 1: Tulis tes yang gagal**

```ts
// tests/payments/package-payment.test.ts
/**
 * Pembayaran paket: satu order WooCommerce, satu baris bernama paket, source 'package'
 * (spec 2026-12-08 §3). Status, gagal/kedaluwarsa, dan jalur lunas lewat cabang package.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { scheduleTokenFor, signPackagePaymentToken } from '@/lib/public/package-token';
import { notInternational, type ClinicPaymentSettings } from '@/services/payments/intl-pricing';

const db = vi.hoisted(() => ({ paymentOrder: { create: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() } }));
vi.mock('@/lib/db', () => ({ prisma: db }));
const wp = vi.hoisted(() => ({ createWcOrder: vi.fn(), getWcOrderStatus: vi.fn() }));
vi.mock('@/lib/wp-endpoint', async (orig) => ({ ...(await orig<typeof import('@/lib/wp-endpoint')>()), ...wp }));
const jobsClient = vi.hoisted(() => ({ jobs: { enqueue: vi.fn(), cancel: vi.fn() } }));
vi.mock('@/lib/jobs/client', () => jobsClient);
vi.mock('@/services/billing/bill.service', () => ({
  calculateTax: vi.fn().mockResolvedValue({ total_tax: 0, calculated_taxes: [] }),
  getBill: vi.fn(),
}));
const repo = vi.hoisted(() => ({ findPurchase: vi.fn() }));
vi.mock('@/repositories/package-purchases.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/package-purchases.repo')>()), ...repo }));
const store = vi.hoisted(() => ({ findWpUserContact: vi.fn() }));
vi.mock('@/services/approval/store', async (orig) => ({ ...(await orig<typeof import('@/services/approval/store')>()), ...store }));
const pay = vi.hoisted(() => ({ resolveClinicPayment: vi.fn() }));
vi.mock('@/services/payments/clinic-payment.service', async (orig) => ({ ...(await orig<typeof import('@/services/payments/clinic-payment.service')>()), ...pay }));
const paid = vi.hoisted(() => ({ applyPaidSideEffectsPackage: vi.fn() }));
vi.mock('@/services/packages/paid.service', () => paid);
const unpaid = vi.hoisted(() => ({ cancelPurchaseIfUnpaid: vi.fn() }));
vi.mock('@/services/packages/unpaid', () => unpaid);
const log = vi.hoisted(() => ({ logging: { audit: vi.fn(), warn: vi.fn(), error: vi.fn(), activity: vi.fn(), system: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import {
  PaymentAlreadyInitiatedError,
  PurchaseNotPendingError,
  cancelIfStillPending,
  checkPackagePaymentStatus,
  initiatePackagePayment,
} from '@/services/payments/payment.service';

const PUR = 'clpembelian000000000000001';
const intl: ClinicPaymentSettings = {
  clinicId: 4, international: true, methods: ['xendit', 'paypal', 'card'], rate: new Prisma.Decimal(16000),
  markupPercent: new Prisma.Decimal(0), fixedFeeIdr: new Prisma.Decimal(0),
  source: { fxRate: 'clinic', markupPercent: 'default', fixedFeeIdr: 'default' }, problems: [],
};
const purchase = (over: Record<string, unknown> = {}) => ({
  id: PUR, status: 'pending_payment', packageName: 'Paket Terapi 4 Sesi', price: 1_500_000, priceUsd: null, currency: 'IDR',
  clinicId: 4n, patientId: 522n, doctorId: 34n, items: [], ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  process.env.APP_PUBLIC_URL = 'https://fe.test';
  repo.findPurchase.mockResolvedValue(purchase());
  db.paymentOrder.findFirst.mockResolvedValue(null);
  db.paymentOrder.create.mockImplementation(async ({ data }: { data: unknown }) => data);
  store.findWpUserContact.mockResolvedValue({ email: 'ada@contoh.test', name: 'Ada' });
  pay.resolveClinicPayment.mockResolvedValue(notInternational(4));
  wp.createWcOrder.mockResolvedValue({ orderId: 4001, checkoutUrl: 'https://pay.test/4001', chargedAmount: 1_500_000, chargedCurrency: 'IDR', fxRate: null });
});

describe('initiatePackagePayment', () => {
  it('Xendit: satu baris bernama paket tanpa pajak, source package, kembali ke /book/paket', async () => {
    const res = await initiatePackagePayment(PUR, 'xendit');
    const token = signPackagePaymentToken(PUR);
    expect(wp.createWcOrder).toHaveBeenCalledWith(expect.objectContaining({
      source: 'package',
      packagePurchaseId: PUR,
      customerEmail: 'ada@contoh.test',
      items: [{ name: 'Paket Terapi 4 Sesi', price: 1_500_000 }],
      taxes: [],
      method: 'xendit',
      returnUrl: `https://fe.test/book/paket/success?pt=${token}`,
      cancelUrl: `https://fe.test/book/paket/cancel?pt=${token}`,
    }));
    expect(db.paymentOrder.create.mock.calls[0][0].data).toMatchObject({
      source: 'package', packagePurchaseId: PUR, wcOrderId: 4001, expectedAmount: 1_500_000, gateway: 'xendit',
    });
    expect(jobsClient.jobs.enqueue).toHaveBeenCalledWith(expect.objectContaining({ hook: 'praktiqu_payment_auto_cancel', args: { wcOrderId: 4001 } }));
    expect(res).toEqual({ checkoutUrl: 'https://pay.test/4001', chargedAmount: 1_500_000, chargedCurrency: 'IDR' });
  });

  it('pembelian yang tidak menunggu pembayaran: ditolak', async () => {
    repo.findPurchase.mockResolvedValue(purchase({ status: 'active' }));
    await expect(initiatePackagePayment(PUR)).rejects.toBeInstanceOf(PurchaseNotPendingError);
  });

  it('order yang masih menunggu: ditolak, tidak membuat order kedua', async () => {
    db.paymentOrder.findFirst.mockResolvedValue({ status: 'pending' });
    await expect(initiatePackagePayment(PUR)).rejects.toBeInstanceOf(PaymentAlreadyInitiatedError);
    expect(wp.createWcOrder).not.toHaveBeenCalled();
  });

  it('pembelian USD lewat PayPal: harga dolar paket persis, dengan charge', async () => {
    repo.findPurchase.mockResolvedValue(purchase({ currency: 'USD', priceUsd: new Prisma.Decimal('90.00'), price: 1_440_000 }));
    pay.resolveClinicPayment.mockResolvedValue(intl);
    wp.createWcOrder.mockResolvedValue({ orderId: 4002, checkoutUrl: 'https://pay.test/4002', chargedAmount: 90, chargedCurrency: 'USD', fxRate: 16000 });
    await initiatePackagePayment(PUR, 'paypal');
    const arg = wp.createWcOrder.mock.calls[0][0];
    expect(arg.items[0]).toMatchObject({ name: 'Paket Terapi 4 Sesi', priceUsd: '90.00' });
    expect(arg.charge.total).toBe('90.00');
  });
});

describe('cancelIfStillPending', () => {
  it('order paket yang gagal/kedaluwarsa melepas pembeliannya', async () => {
    await cancelIfStillPending({ source: 'package', packagePurchaseId: PUR } as never);
    expect(unpaid.cancelPurchaseIfUnpaid).toHaveBeenCalledWith(PUR, 'payment_failed');
  });
});

describe('checkPackagePaymentStatus', () => {
  it('order lunas: jalur lunas paket diulang secara idempoten, token tautan disertakan untuk pembelian aktif', async () => {
    const order = { id: 'po1', source: 'package', packagePurchaseId: PUR, status: 'paid', expectedAmount: 1_500_000, chargedAmount: null, chargedCurrency: 'IDR', wcOrderId: 4001, createdAt: new Date() };
    db.paymentOrder.findFirst.mockResolvedValue(order);
    repo.findPurchase.mockResolvedValue(purchase({ status: 'active' }));
    const v = await checkPackagePaymentStatus(PUR);
    expect(paid.applyPaidSideEffectsPackage).toHaveBeenCalledWith(order);
    expect(v).toMatchObject({ status: 'paid', purchaseStatus: 'active', scheduleToken: scheduleTokenFor(PUR) });
  });
  it('pembelian belum aktif: tanpa token tautan', async () => {
    db.paymentOrder.findFirst.mockResolvedValue({ id: 'po1', source: 'package', packagePurchaseId: PUR, status: 'pending', expectedAmount: 1_500_000, chargedAmount: null, chargedCurrency: 'IDR', wcOrderId: 4001, createdAt: new Date() });
    const v = await checkPackagePaymentStatus(PUR);
    expect(v.scheduleToken).toBeNull();
    expect(v.purchaseStatus).toBe('pending_payment');
  });
});
```

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `npx vitest run tests/payments/package-payment.test.ts`
Expected: FAIL, `initiatePackagePayment` tidak diekspor.

- [ ] **Step 3: Perluas input order WooCommerce**

Di `src/lib/wp-endpoint.ts`, interface `CreateWcOrderInput`: ganti `  source: 'public' | 'session';` dengan:

```ts
  source: 'public' | 'session' | 'package';
  /** Paket sesi (plugin 1.10.0): disimpan sebagai meta praktiqu_package_purchase_id. */
  packagePurchaseId?: string;
```

- [ ] **Step 4: Tambah jalur paket di `payment.service.ts`**

(a) Ganti `export type PaymentSource = 'public' | 'session';` dengan `export type PaymentSource = 'public' | 'session' | 'package';`.

(b) Di `interface CreatePaymentOrderInput`, tambahkan setelah `  encounterId?: string | null;`:

```ts
  packagePurchaseId?: string | null;
```

(c) Di `createPaymentOrder`, tambahkan setelah `      encounterId: input.encounterId ?? null,`:

```ts
      // Hanya ditulis untuk order paket: bentuk baris booking/tagihan tetap persis seperti dulu.
      ...(input.packagePurchaseId ? { packagePurchaseId: input.packagePurchaseId } : {}),
```

(d) Tambahkan impor ini tepat setelah baris `import { recordPaidAfterCancel } from '@/services/payments/paid-after-cancel';`:

```ts
import { scheduleTokenFor, signPackagePaymentToken } from '@/lib/public/package-token';
import { findPurchase } from '@/repositories/package-purchases.repo';
import { formatUsd } from '@/repositories/wp/usd-price-marker';
import { findWpUserContact } from '@/services/approval/store';
import { applyPaidSideEffectsPackage } from '@/services/packages/paid.service';
import { cancelPurchaseIfUnpaid } from '@/services/packages/unpaid';
```

(e) Di `ensurePaidSideEffectsApplied`, ganti:

```ts
  if (order.source === 'public') await applyPaidSideEffectsPublic(order);
  else await applyPaidSideEffectsSession(order);
```

dengan:

```ts
  if (order.source === 'public') await applyPaidSideEffectsPublic(order);
  else if (order.source === 'package') await applyPaidSideEffectsPackage(order);
  else await applyPaidSideEffectsSession(order);
```

(f) Di `cancelIfStillPending`, sisipkan sebagai baris pertama badan fungsi:

```ts
  if (order.source === 'package') {
    // Pembelian paket yang order-nya gagal/kedaluwarsa dilepas seluruhnya (spec 2026-12-08 §3).
    if (order.packagePurchaseId) await cancelPurchaseIfUnpaid(order.packagePurchaseId, 'payment_failed');
    return;
  }
```

(g) Di `reconcileIfStale`, ganti:

```ts
    if (updated.source === 'public') await applyPaidSideEffectsPublic(updated, { justPaid: true });
    else await applyPaidSideEffectsSession(updated);
```

dengan:

```ts
    if (updated.source === 'public') await applyPaidSideEffectsPublic(updated, { justPaid: true });
    else if (updated.source === 'package') await applyPaidSideEffectsPackage(updated, { justPaid: true });
    else await applyPaidSideEffectsSession(updated);
```

(h) Tambahkan di akhir berkas:

```ts
/* ------------------------------------------------------------------ */
/* Paket sesi (spec 2026-12-08 §3)                                     */
/* ------------------------------------------------------------------ */

export class PurchaseNotFoundError extends Error {}
export class PurchaseNotPendingError extends Error {}

export async function getPaymentOrderByPurchase(purchaseId: string): Promise<PaymentOrder | null> {
  return prisma.paymentOrder.findFirst({ where: { packagePurchaseId: purchaseId }, orderBy: { createdAt: 'desc' } });
}

/**
 * Satu order WooCommerce untuk satu pembelian paket: satu baris bernama paket, tanpa pajak.
 * Pemilihan metode dan dolar sama dengan initiatePublicPayment: pembelian USD ditagih tepat
 * harga dolarnya; rupiahnya diturunkan dari kurs saat ini.
 */
export async function initiatePackagePayment(
  purchaseId: string,
  method: PaymentMethod = 'xendit',
): Promise<{ checkoutUrl: string; chargedAmount: number; chargedCurrency: string }> {
  const purchase = await findPurchase(purchaseId);
  if (!purchase) throw new PurchaseNotFoundError();
  if (purchase.status !== 'pending_payment') throw new PurchaseNotPendingError();

  const existing = await getPaymentOrderByPurchase(purchaseId);
  if (existing && existing.status === 'pending') throw new PaymentAlreadyInitiatedError();

  const clinicId = Number(purchase.clinicId);
  const priceUsd = purchase.currency === 'USD' && purchase.priceUsd !== null ? formatUsd(purchase.priceUsd) : null;
  const settings = method !== 'xendit' || priceUsd !== null ? await resolveClinicPayment(clinicId) : null;
  const price =
    priceUsd !== null && settings?.rate != null ? idrFromUsd(new Prisma.Decimal(priceUsd), settings.rate) : purchase.price;
  const items: PaymentLineItem[] = [{ name: purchase.packageName, price, ...(priceUsd ? { priceUsd } : {}) }];
  const taxes: PaymentTaxLine[] = [];
  const usd: UsdCharge | null = method === 'xendit' || settings === null ? null : gateUsdCharge(items, taxes, settings);

  const contact = await findWpUserContact(Number(purchase.patientId));
  const token = signPackagePaymentToken(purchaseId);
  const wcOrder = await createWcOrder({
    source: 'package',
    packagePurchaseId: purchaseId,
    customerName: contact?.name || 'Klien',
    customerEmail: contact?.email ?? '',
    items,
    taxes,
    returnUrl: `${getPublicAppUrl()}/book/paket/success?pt=${token}`,
    cancelUrl: `${getPublicAppUrl()}/book/paket/cancel?pt=${token}`,
    method,
    ...(usd ? { charge: usd.charge } : {}),
  });
  if (usd) await assertChargedAsQuoted(wcOrder, usd.quote);

  await createPaymentOrder({
    source: 'package',
    packagePurchaseId: purchaseId,
    wcOrderId: wcOrder.orderId,
    expectedAmount: usd ? usd.quote.expectedIdr : price,
    gateway: method,
    chargedAmount: wcOrder.chargedAmount,
    chargedCurrency: wcOrder.chargedCurrency,
    fxRate: usd ? Number(usd.quote.effectiveFxRate) : wcOrder.fxRate,
  });
  await jobs.enqueue({
    hook: 'praktiqu_payment_auto_cancel',
    runAt: new Date(Date.now() + AUTO_CANCEL_MS),
    args: { wcOrderId: wcOrder.orderId },
  });

  return {
    checkoutUrl: wcOrder.checkoutUrl,
    chargedAmount: wcOrder.chargedAmount ?? price,
    chargedCurrency: wcOrder.chargedCurrency,
  };
}

export interface PackagePaymentStatusView extends PaymentStatusView {
  purchaseStatus: string;
  /** Token tautan /paket/<token>, hanya setelah pembelian aktif (dipakai halaman kembali FE). */
  scheduleToken: string | null;
}

export async function checkPackagePaymentStatus(purchaseId: string): Promise<PackagePaymentStatusView> {
  const order = await getPaymentOrderByPurchase(purchaseId);
  if (!order) throw new UnknownOrderError('No payment found for this package purchase');
  const reconciled = await reconcileIfStale(order);
  const purchase = await findPurchase(purchaseId);
  const open = !!purchase && ['active', 'completed', 'expired'].includes(purchase.status);
  return {
    status: reconciled.status as PaymentStatus,
    expectedAmount: reconciled.expectedAmount,
    ...chargedView(reconciled),
    purchaseStatus: purchase?.status ?? 'cancelled',
    scheduleToken: open ? scheduleTokenFor(purchaseId) : null,
  };
}
```

- [ ] **Step 5: Cabang paket di webhook pembayaran, dan dua rute publik**

Di `src/app/api/v1/sessions/payment-webhook/route.ts`:
- Tambahkan impor `import { applyPaidSideEffectsPackage } from '@/services/packages/paid.service';`.
- Ganti:

  ```ts
          if (current.source === 'public') await applyPaidSideEffectsPublic(current, { justPaid: claimed !== null });
          else await applyPaidSideEffectsSession(current);
  ```

  dengan:

  ```ts
          if (current.source === 'public') await applyPaidSideEffectsPublic(current, { justPaid: claimed !== null });
          else if (current.source === 'package') await applyPaidSideEffectsPackage(current, { justPaid: claimed !== null });
          else await applyPaidSideEffectsSession(current);
  ```

```ts
// src/app/api/v1/public/package-purchases/[id]/payment/route.ts
/**
 * POST /api/v1/public/package-purchases/{id}/payment { token, method } — membuka checkout
 * untuk pembelian paket. Token = token pembayaran dari jawaban checkout (spec 2026-12-08 §3).
 */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyPackagePaymentToken } from '@/lib/public/package-token';
import { badRequest, conflict, notFound } from '@/lib/problem-details';
import type { PaymentMethod } from '@/lib/wp-endpoint';
import { paymentErrorProblem } from '@/services/payments/payment-errors';
import {
  PaymentAlreadyInitiatedError,
  PurchaseNotFoundError,
  PurchaseNotPendingError,
  initiatePackagePayment,
} from '@/services/payments/payment.service';

export const dynamic = 'force-dynamic';

const PAYMENT_METHODS = ['xendit', 'paypal', 'card'] as const satisfies readonly PaymentMethod[];
const bodySchema = z.object({ token: z.string().min(1), method: z.enum(PAYMENT_METHODS).default('xendit') });

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const parsed = bodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    const p = badRequest('invalid_input', 'token is required');
    return NextResponse.json(p, { status: p.status });
  }
  const purchaseId = verifyPackagePaymentToken(parsed.data.token);
  if (!purchaseId || purchaseId !== params.id) {
    const p = badRequest('invalid_token', 'Token pembayaran paket tidak sah');
    return NextResponse.json(p, { status: p.status });
  }
  try {
    const data = await initiatePackagePayment(purchaseId, parsed.data.method);
    return NextResponse.json({ data }, { status: 201 });
  } catch (err) {
    if (err instanceof PurchaseNotFoundError) {
      const p = notFound('purchase_not_found', 'Pembelian paket tidak ditemukan');
      return NextResponse.json(p, { status: p.status });
    }
    if (err instanceof PurchaseNotPendingError) {
      const p = conflict('purchase_not_pending', 'Pembelian paket ini tidak lagi menunggu pembayaran');
      return NextResponse.json(p, { status: p.status });
    }
    if (err instanceof PaymentAlreadyInitiatedError) {
      const p = conflict('payment_already_initiated', 'Pembayaran sudah dibuka — periksa statusnya');
      return NextResponse.json(p, { status: p.status });
    }
    const problem = paymentErrorProblem(err);
    if (problem) return NextResponse.json(problem, { status: problem.status });
    console.error('[public/package-purchases/payment] unexpected error:', err);
    return NextResponse.json({ type: 'about:blank', title: 'Internal Server Error', status: 500 }, { status: 500 });
  }
}
```

```ts
// src/app/api/v1/public/package-purchases/[id]/payment-status/route.ts
/**
 * GET /api/v1/public/package-purchases/{id}/payment-status, header X-Package-Token.
 * Pola checkPublicPaymentStatus: redirect browser bukan bukti bayar, jadi FE menanyakan ini.
 * Token di header, bukan query, supaya tidak tercatat di log URL.
 */
import { NextRequest, NextResponse } from 'next/server';
import { verifyPackagePaymentToken } from '@/lib/public/package-token';
import { badRequest, notFound } from '@/lib/problem-details';
import { findPurchase } from '@/repositories/package-purchases.repo';
import { purchaseView } from '@/services/packages/view';
import { UnknownOrderError, checkPackagePaymentStatus } from '@/services/payments/payment.service';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const purchaseId = verifyPackagePaymentToken(req.headers.get('x-package-token') ?? '');
  if (!purchaseId || purchaseId !== params.id) {
    const p = badRequest('invalid_token', 'Token pembayaran paket tidak sah');
    return NextResponse.json(p, { status: p.status });
  }
  try {
    const status = await checkPackagePaymentStatus(purchaseId);
    const purchase = await findPurchase(purchaseId);
    return NextResponse.json({ data: { ...status, purchase: purchase ? await purchaseView(purchase) : null } });
  } catch (err) {
    if (err instanceof UnknownOrderError) {
      const p = notFound('payment_not_found', 'Belum ada pembayaran untuk paket ini');
      return NextResponse.json(p, { status: p.status });
    }
    console.error('[public/package-purchases/payment-status] unexpected error:', err);
    return NextResponse.json({ type: 'about:blank', title: 'Internal Server Error', status: 500 }, { status: 500 });
  }
}
```

- [ ] **Step 6: Jalankan, pastikan lolos (dan tes pembayaran lama tetap hijau)**

Run: `npx vitest run tests/payments tests/unit/approval/status-writers-invariant.test.ts && npx tsc --noEmit`
Expected: semua PASS (7 tes baru), tsc 0 error.

Kalau `tests/payments/orchestration.test.ts` gagal karena `vi.mock('@/lib/wp-endpoint', () => wpEndpoint)` kehilangan ekspor yang kini diimpor tidak langsung, ganti mock itu menjadi:

```ts
vi.mock('@/lib/wp-endpoint', async (orig) => ({ ...(await orig<typeof import('@/lib/wp-endpoint')>()), ...wpEndpoint }));
```

- [ ] **Step 7: Commit**

```bash
git add src/lib/wp-endpoint.ts src/services/payments/payment.service.ts src/app/api/v1/sessions/payment-webhook/route.ts "src/app/api/v1/public/package-purchases/[id]/payment/route.ts" "src/app/api/v1/public/package-purchases/[id]/payment-status/route.ts" tests/payments
git commit -m "feat(paket-sesi): pembayaran paket lewat WooCommerce dan cabang paket di webhook

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: API tautan penjadwalan (lihat, slot, jadwalkan, batalkan)

**Files:**
- Create:
  - `src/services/packages/link.service.ts`
  - `src/app/api/v1/public/package-purchases/by-token/guard.ts`
  - `src/app/api/v1/public/package-purchases/by-token/[token]/route.ts`
  - `src/app/api/v1/public/package-purchases/by-token/[token]/slots/route.ts`
  - `src/app/api/v1/public/package-purchases/by-token/[token]/sessions/route.ts`
  - `src/app/api/v1/public/package-purchases/by-token/[token]/sessions/[appointmentId]/cancel/route.ts`
- Modify: `src/services/packages/public-validation.ts` (`linkSessionSchema`)
- Test: `tests/services/packages-link.service.test.ts`

**Interfaces:**
- Consumes:
  - Dari Task 2: `findPurchaseByTokenHash`, `findPurchase`, `recordSession`, `findPaidOrderForPurchase`, `SCHEDULE_TOKEN_RE`, `hashScheduleToken`
  - Dari Task 4: `checkPackageSlot`, `packageSlotsForRange`, `slotProblem`, `hhmmss`, `plusMinutes`
  - Dari Task 7: `cancelPackageAppointment`, `confirmPackageAppointment`
  - Dari Task 3: `settlePackageSession`
  - Lain-lain: `purchaseView`, `isBeforeCancelCutoff`, `lastSchedulableDate`, `isBeingConfirmed`, `findApproval`, `publicPackageErrorResponse`
- Produces:
  - `purchaseForToken(token: string): Promise<PurchaseRow | null>` (null untuk token asing, `cancelled`, atau `pending_payment`)
  - `linkView(token, now?): Promise<PurchaseView | null>`
  - `linkSlots(token, purchaseItemId, from, to, now?): Promise<{ purchaseItemId: string; lastDate: string | null; days: PublicDaySlots[] } | null>`
  - `scheduleFromLink(token, input: { purchaseItemId: string; date: string; startTime: string }, now?): Promise<PurchaseView>`
  - `cancelFromLink(token, appointmentId: number, now?): Promise<PurchaseView>`
  - `linkSessionSchema`
  - `linkRateLimit(req: NextRequest): NextResponse | null`

- [ ] **Step 1: Tulis tes yang gagal**

```ts
// tests/services/packages-link.service.test.ts
/**
 * Halaman /paket/<token> (spec 2026-12-08 §4): baca, jadwalkan dari kuota, batalkan sebelum
 * batas waktu. Kuota habis dan dua tab bersamaan → 409 quota_exhausted.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { scheduleTokenFor } from '@/lib/public/package-token';
import { SESSION_STATUS } from '@/repositories/wp/sessions.repo';

const repo = vi.hoisted(() => ({
  findPurchaseByTokenHash: vi.fn(), findPurchase: vi.fn(), recordSession: vi.fn(), findPaidOrderForPurchase: vi.fn(),
}));
vi.mock('@/repositories/package-purchases.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/package-purchases.repo')>()), ...repo }));
const services = vi.hoisted(() => ({ findMappingsByIds: vi.fn() }));
vi.mock('@/repositories/wp/services.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/services.repo')>()), ...services }));
const doctors = vi.hoisted(() => ({ findDoctorById: vi.fn() }));
vi.mock('@/repositories/wp/doctors.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/doctors.repo')>()), ...doctors }));
const slots = vi.hoisted(() => ({ checkPackageSlot: vi.fn(), packageSlotsForRange: vi.fn() }));
vi.mock('@/services/packages/slots', async (orig) => ({ ...(await orig<typeof import('@/services/packages/slots')>()), ...slots }));
const writes = vi.hoisted(() => ({ createAppointment: vi.fn() }));
vi.mock('@/repositories/wp/appointments.write', () => writes);
const appts = vi.hoisted(() => ({ cancelPackageAppointment: vi.fn(), confirmPackageAppointment: vi.fn() }));
vi.mock('@/services/packages/appointments', () => appts);
const sessions = vi.hoisted(() => ({ findSessionById: vi.fn() }));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()),
  findSessionById: (...a: unknown[]) => sessions.findSessionById(...a),
}));
const hooks = vi.hoisted(() => ({ settlePackageSession: vi.fn() }));
vi.mock('@/services/packages/session-hooks', () => hooks);
const store = vi.hoisted(() => ({ findApproval: vi.fn() }));
vi.mock('@/services/approval/store', async (orig) => ({ ...(await orig<typeof import('@/services/approval/store')>()), ...store }));
const view = vi.hoisted(() => ({ purchaseView: vi.fn() }));
vi.mock('@/services/packages/view', () => view);

import { cancelFromLink, linkView, scheduleFromLink } from '@/services/packages/link.service';

const PUR = 'clpembelian000000000000001';
const TOKEN = scheduleTokenFor(PUR);
const NOW = new Date('2026-12-09T03:00:00Z'); // 10:00 WIB
const ITEM = 'clpitem0000000000000000002';

const purchase = (over: Record<string, unknown> = {}, sessionsList: unknown[] = []) => ({
  id: PUR, status: 'active', doctorId: 34n, clinicId: 4n, patientId: 522n, expiresAt: new Date('2027-03-08T16:59:59.999Z'),
  items: [{ id: ITEM, mappingId: 502n, serviceId: 3002n, durationMinutes: 60, quantity: 3, sessions: sessionsList }],
  ...over,
});
const mapping = { id: 502n, serviceId: 3002n, doctorId: 34n, clinicId: 4n, isActive: true, optionOf: null, durationMinutes: 60 };
const ORDER = { id: 'po1', gateway: 'xendit', wcOrderId: 4001, transactionId: 'tx' };

beforeEach(() => {
  vi.clearAllMocks();
  repo.findPurchaseByTokenHash.mockResolvedValue(purchase());
  repo.findPurchase.mockResolvedValue(purchase());
  repo.findPaidOrderForPurchase.mockResolvedValue(ORDER);
  repo.recordSession.mockResolvedValue({ ok: true, session: { id: 'ses-baru' } });
  services.findMappingsByIds.mockResolvedValue([mapping]);
  doctors.findDoctorById.mockResolvedValue({ id: 34n, timezone: 'Asia/Jakarta' });
  slots.checkPackageSlot.mockResolvedValue('ok');
  writes.createAppointment.mockResolvedValue({ id: 950, status: 2 });
  sessions.findSessionById.mockResolvedValue({ id: 950, status: SESSION_STATUS.PENDING, slotDate: '2026-12-11', startTime: '10:00:00', timezone: 'Asia/Jakarta' });
  view.purchaseView.mockResolvedValue({ id: PUR });
  store.findApproval.mockResolvedValue(null);
});

describe('linkView', () => {
  it('token tidak berformat, tidak dikenal, atau pembelian batal: null (404)', async () => {
    expect(await linkView('pendek')).toBeNull();
    repo.findPurchaseByTokenHash.mockResolvedValueOnce(null);
    expect(await linkView(TOKEN)).toBeNull();
    repo.findPurchaseByTokenHash.mockResolvedValueOnce(purchase({ status: 'cancelled' }));
    expect(await linkView(TOKEN)).toBeNull();
  });
  it('pembelian kedaluwarsa tetap bisa dibaca', async () => {
    repo.findPurchaseByTokenHash.mockResolvedValueOnce(purchase({ status: 'expired' }));
    expect(await linkView(TOKEN)).toEqual({ id: PUR });
  });
});

describe('scheduleFromLink', () => {
  const input = { purchaseItemId: ITEM, date: '2026-12-11', startTime: '10:00' };

  it('janji lewat plugin, dicatat sebagai sesi tautan, lalu diproses seperti janji lunas', async () => {
    await scheduleFromLink(TOKEN, input, NOW);
    expect(writes.createAppointment).toHaveBeenCalledWith(expect.objectContaining({
      clinicId: 4, doctorId: 34, patientId: 522, startDate: '2026-12-11', startTime: '10:00:00', endTime: '11:00:00', serviceIds: [3002],
    }));
    expect(repo.recordSession).toHaveBeenCalledWith({ purchaseItemId: ITEM, appointmentId: 950, origin: 'link', openStatuses: ['active'] });
    expect(appts.confirmPackageAppointment).toHaveBeenCalledWith(expect.objectContaining({ id: 950 }), ORDER, NOW);
  });

  it('kuota sudah habis: 409 sebelum ada janji', async () => {
    const full = [1, 2, 3].map((n) => ({ id: `s${n}`, appointmentId: BigInt(900 + n), status: n === 3 ? 'consumed' : 'scheduled' }));
    repo.findPurchaseByTokenHash.mockResolvedValue(purchase({}, full));
    await expect(scheduleFromLink(TOKEN, input, NOW)).rejects.toMatchObject({ _tag: 'conflict', code: 'quota_exhausted' });
    expect(writes.createAppointment).not.toHaveBeenCalled();
  });

  it('dua tab untuk sesi terakhir: yang kalah dibatalkan lagi dan mendapat 409', async () => {
    repo.recordSession.mockResolvedValue({ ok: false, reason: 'quota_exhausted' });
    await expect(scheduleFromLink(TOKEN, input, NOW)).rejects.toMatchObject({ code: 'quota_exhausted' });
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(950, null, NOW);
    expect(appts.confirmPackageAppointment).not.toHaveBeenCalled();
  });

  it('pembelian kedaluwarsa: tidak bisa menjadwalkan', async () => {
    repo.findPurchaseByTokenHash.mockResolvedValue(purchase({ status: 'expired' }));
    await expect(scheduleFromLink(TOKEN, input, NOW)).rejects.toMatchObject({ code: 'purchase_not_active' });
  });

  it('layanan dinonaktifkan setelah dibeli: 422 service_unavailable', async () => {
    services.findMappingsByIds.mockResolvedValue([{ ...mapping, isActive: false }]);
    await expect(scheduleFromLink(TOKEN, input, NOW)).rejects.toMatchObject({ _tag: 'unprocessable', code: 'service_unavailable' });
  });

  it('slot tidak lolos: 409 slot_taken dengan purchaseItemId', async () => {
    slots.checkPackageSlot.mockResolvedValue('taken');
    await expect(scheduleFromLink(TOKEN, input, NOW)).rejects.toMatchObject({
      code: 'slot_taken', extra: { purchaseItemId: ITEM, date: '2026-12-11', startTime: '10:00' },
    });
  });
});

describe('cancelFromLink', () => {
  const scheduled = [{ id: 's1', appointmentId: 950n, status: 'scheduled' }];

  it('lebih dari 24 jam sebelum sesi: batal lewat plugin, kuota kembali', async () => {
    repo.findPurchaseByTokenHash.mockResolvedValue(purchase({}, scheduled));
    sessions.findSessionById.mockResolvedValue({ id: 950, status: SESSION_STATUS.BOOKED, slotDate: '2026-12-11', startTime: '10:00:00', timezone: 'Asia/Jakarta' });
    await cancelFromLink(TOKEN, 950, NOW);
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(950, null, NOW);
    expect(hooks.settlePackageSession).toHaveBeenCalledWith(950, 'cancelled', NOW);
  });

  it('dalam 24 jam: 409 past_cancel_cutoff, tidak ada yang dibatalkan', async () => {
    repo.findPurchaseByTokenHash.mockResolvedValue(purchase({}, scheduled));
    sessions.findSessionById.mockResolvedValue({ id: 950, status: SESSION_STATUS.BOOKED, slotDate: '2026-12-10', startTime: '09:00:00', timezone: 'Asia/Jakarta' });
    await expect(cancelFromLink(TOKEN, 950, NOW)).rejects.toMatchObject({ code: 'past_cancel_cutoff' });
    expect(appts.cancelPackageAppointment).not.toHaveBeenCalled();
  });

  it('sesi bukan milik pembelian ini: 404', async () => {
    await expect(cancelFromLink(TOKEN, 999, NOW)).rejects.toMatchObject({ _tag: 'not_found', code: 'session_not_found' });
  });
});
```

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `npx vitest run tests/services/packages-link.service.test.ts`
Expected: FAIL, modul `link.service` tidak ditemukan.

- [ ] **Step 3: Tulis `link.service.ts` dan skema tautan**

Tambahkan di akhir `src/services/packages/public-validation.ts`:

```ts
export const linkSessionSchema = z.object({
  purchaseItemId: z.string().regex(PACKAGE_ID_RE, 'purchaseItemId tidak sah'),
  date: z.string().regex(DATE_RE, 'date harus YYYY-MM-DD'),
  startTime: z.string().regex(TIME_RE, 'startTime harus HH:MM'),
});
```

```ts
// src/services/packages/link.service.ts
/**
 * Tautan penjadwalan /paket/<token> (spec 2026-12-08 §4). Tanpa login, seperti tautan
 * persetujuan lewat email: pemegang token adalah pembeli paket.
 *
 *   - Token asing, pembelian cancelled, atau belum dibayar → 404.
 *   - expired/completed bisa dibaca tapi tidak bisa menjadwalkan.
 *   - Menjadwalkan: slot diperiksa seperti booking publik dan ≤ expires_at; janji dibuat lewat
 *     plugin, dicatat dalam transaksi berkunci, lalu diproses seperti janji lunas.
 *   - Membatalkan: hanya sebelum jam mulai − 24 jam; sesudahnya 409 past_cancel_cutoff.
 */
import { DEFAULT_TIMEZONE } from '@/lib/time';
import { SCHEDULE_TOKEN_RE, hashScheduleToken } from '@/lib/public/package-token';
import { isWpSlotTaken } from '@/lib/wp-endpoint';
import {
  PURCHASE_STATUS,
  SESSION_QUOTA_STATUS,
  findPaidOrderForPurchase,
  findPurchase,
  findPurchaseByTokenHash,
  recordSession,
  type PurchaseRow,
} from '@/repositories/package-purchases.repo';
import { createAppointment } from '@/repositories/wp/appointments.write';
import { findDoctorById } from '@/repositories/wp/doctors.repo';
import { findMappingsByIds, type ClinicServiceRow } from '@/repositories/wp/services.repo';
import { SESSION_STATUS, findSessionById } from '@/repositories/wp/sessions.repo';
import { isBeingConfirmed } from '@/services/approval/service';
import { findApproval } from '@/services/approval/store';
import { localDate } from '@/services/booking/booking-policy';
import type { PublicDaySlots } from '@/services/public/public-catalog.service';
import { cancelPackageAppointment, confirmPackageAppointment } from './appointments';
import type { PackageError } from './errors';
import { isBeforeCancelCutoff, lastSchedulableDate } from './policy';
import { settlePackageSession } from './session-hooks';
import { checkPackageSlot, hhmmss, packageSlotsForRange, plusMinutes, slotProblem } from './slots';
import { purchaseView, type PurchaseView } from './view';

const PURCHASE_NOT_FOUND: PackageError = {
  _tag: 'not_found',
  code: 'purchase_not_found',
  message: 'Tautan paket tidak dikenal atau sudah tidak berlaku',
};
const NOT_ACTIVE: PackageError = {
  _tag: 'conflict',
  code: 'purchase_not_active',
  message: 'Paket ini tidak bisa dijadwalkan lagi.',
};
const QUOTA: PackageError = {
  _tag: 'conflict',
  code: 'quota_exhausted',
  message: 'Kuota sesi untuk layanan ini sudah habis.',
};
const NOT_CANCELLABLE: PackageError = {
  _tag: 'conflict',
  code: 'not_cancellable',
  message: 'Sesi ini tidak bisa dibatalkan lagi. Hubungi klinik.',
};
const PAST_CUTOFF: PackageError = {
  _tag: 'conflict',
  code: 'past_cancel_cutoff',
  message: 'Batas pembatalan sudah lewat (24 jam sebelum sesi). Hubungi klinik.',
};

export async function purchaseForToken(token: string): Promise<PurchaseRow | null> {
  if (!SCHEDULE_TOKEN_RE.test(token)) return null;
  const p = await findPurchaseByTokenHash(hashScheduleToken(token));
  if (!p || p.status === PURCHASE_STATUS.CANCELLED || p.status === PURCHASE_STATUS.PENDING_PAYMENT) return null;
  return p;
}

async function lastDateFor(purchase: PurchaseRow, now: Date): Promise<{ tz: string; lastDate: string }> {
  const doctor = await findDoctorById(purchase.doctorId);
  const tz = doctor?.timezone || DEFAULT_TIMEZONE;
  return { tz, lastDate: lastSchedulableDate(now, purchase.expiresAt ? localDate(purchase.expiresAt, tz) : null, tz) };
}

async function usableMapping(purchase: PurchaseRow, mappingId: bigint): Promise<ClinicServiceRow | null> {
  const m = (await findMappingsByIds([mappingId])).find((x) => x.id === mappingId);
  return m && m.isActive && m.doctorId === purchase.doctorId && m.clinicId === purchase.clinicId && m.optionOf?.removed !== true
    ? m
    : null;
}

async function freshView(purchase: PurchaseRow, now: Date): Promise<PurchaseView> {
  return purchaseView((await findPurchase(purchase.id)) ?? purchase, now);
}

export async function linkView(token: string, now: Date = new Date()): Promise<PurchaseView | null> {
  const p = await purchaseForToken(token);
  return p ? purchaseView(p, now) : null;
}

export async function linkSlots(
  token: string,
  purchaseItemId: string,
  from: string,
  to: string,
  now: Date = new Date(),
): Promise<{ purchaseItemId: string; lastDate: string | null; days: PublicDaySlots[] } | null> {
  const p = await purchaseForToken(token);
  if (!p) return null;
  const item = p.items.find((i) => i.id === purchaseItemId);
  if (!item) return null;
  if (p.status !== PURCHASE_STATUS.ACTIVE) return { purchaseItemId, lastDate: null, days: [] };
  const m = await usableMapping(p, item.mappingId);
  if (!m) return { purchaseItemId, lastDate: null, days: [] };
  const { lastDate } = await lastDateFor(p, now);
  const days = await packageSlotsForRange(
    { doctorId: Number(p.doctorId), clinicId: Number(p.clinicId), serviceId: Number(m.serviceId), durationMinutes: item.durationMinutes },
    { from, to, lastDate },
    now,
  );
  return { purchaseItemId, lastDate, days };
}

export async function scheduleFromLink(
  token: string,
  input: { purchaseItemId: string; date: string; startTime: string },
  now: Date = new Date(),
): Promise<PurchaseView> {
  const p = await purchaseForToken(token);
  if (!p) throw PURCHASE_NOT_FOUND;
  if (p.status !== PURCHASE_STATUS.ACTIVE) throw NOT_ACTIVE;
  const item = p.items.find((i) => i.id === input.purchaseItemId);
  if (!item) {
    throw { _tag: 'validation', errors: { purchaseItemId: ['Layanan ini bukan bagian dari paket Anda'] } } satisfies PackageError;
  }
  const m = await usableMapping(p, item.mappingId);
  if (!m) {
    throw {
      _tag: 'unprocessable',
      code: 'service_unavailable',
      message: 'Layanan ini sedang tidak tersedia. Hubungi klinik.',
    } satisfies PackageError;
  }
  // Pemeriksaan awal yang murah. Penentu sebenarnya adalah recordSession yang berkunci.
  const used = item.sessions.filter((s) => s.status !== SESSION_QUOTA_STATUS.RETURNED).length;
  if (used >= item.quantity) throw QUOTA;

  const { tz, lastDate } = await lastDateFor(p, now);
  const start = hhmmss(input.startTime);
  const at = { purchaseItemId: item.id, date: input.date, startTime: start.slice(0, 5) };
  const verdict = await checkPackageSlot(
    { doctorId: Number(p.doctorId), clinicId: Number(p.clinicId), serviceId: Number(m.serviceId), durationMinutes: item.durationMinutes },
    { date: input.date, startTime: start, lastDate, timeZone: tz },
    now,
  );
  if (verdict !== 'ok') throw slotProblem(verdict, at);

  const order = await findPaidOrderForPurchase(p.id);
  if (!order) throw NOT_ACTIVE;

  let created: { id: number };
  try {
    created = await createAppointment({
      clinicId: Number(p.clinicId),
      doctorId: Number(p.doctorId),
      patientId: Number(p.patientId),
      startDate: input.date,
      startTime: start,
      endDate: input.date,
      endTime: plusMinutes(start, item.durationMinutes),
      serviceIds: [Number(m.serviceId)],
    });
  } catch (err) {
    if (isWpSlotTaken(err)) throw slotProblem('taken', at);
    throw err;
  }

  const rec = await recordSession({
    purchaseItemId: item.id,
    appointmentId: created.id,
    origin: 'link',
    openStatuses: [PURCHASE_STATUS.ACTIVE],
  });
  if (!rec.ok) {
    // Tab lain mengambil kuota terakhir di antara pemeriksaan dan transaksi: lepas janji ini.
    await cancelPackageAppointment(created.id, null, now);
    throw rec.reason === 'quota_exhausted' ? QUOTA : NOT_ACTIVE;
  }

  const row = await findSessionById(created.id);
  if (row) await confirmPackageAppointment(row, order, now);
  return freshView(p, now);
}

export async function cancelFromLink(token: string, appointmentId: number, now: Date = new Date()): Promise<PurchaseView> {
  const p = await purchaseForToken(token);
  if (!p) throw PURCHASE_NOT_FOUND;
  const session = p.items.flatMap((i) => i.sessions).find((s) => Number(s.appointmentId) === appointmentId);
  if (!session || session.status !== SESSION_QUOTA_STATUS.SCHEDULED) {
    throw { _tag: 'not_found', code: 'session_not_found', message: 'Sesi tidak ditemukan' } satisfies PackageError;
  }
  const row = await findSessionById(appointmentId);
  if (!row || (row.status !== SESSION_STATUS.PENDING && row.status !== SESSION_STATUS.BOOKED)) throw NOT_CANCELLABLE;
  if (row.status === SESSION_STATUS.PENDING && isBeingConfirmed(row.status, await findApproval(appointmentId))) {
    throw NOT_CANCELLABLE;
  }
  if (!row.slotDate || !row.startTime || !isBeforeCancelCutoff(row.slotDate, row.startTime, now, row.timezone || DEFAULT_TIMEZONE)) {
    throw PAST_CUTOFF;
  }

  await cancelPackageAppointment(appointmentId, null, now);
  await settlePackageSession(appointmentId, 'cancelled', now);
  return freshView(p, now);
}
```

- [ ] **Step 4: Tulis penjaga laju dan empat rute tautan**

```ts
// src/app/api/v1/public/package-purchases/by-token/guard.ts
/**
 * Pembatas laju untuk rute tautan paket. Setiap permintaan dihitung, seperti /public/booking/hold:
 * tautannya tanpa login, jadi volumenya sendiri yang dijaga. Hanya alamat yang dijamin FE
 * yang dibatasi (src/lib/client-ip.ts).
 */
import { NextRequest, NextResponse } from 'next/server';
import { forwardedClientIp } from '@/lib/client-ip';
import { tooManyRequests } from '@/lib/problem-details';
import { createRateLimiter } from '@/lib/rate-limit';

const limiter = createRateLimiter({
  config: { lockoutAfter: 120, windowMs: 15 * 60_000, progressiveAfter: Number.MAX_SAFE_INTEGER },
});

export function linkRateLimit(req: NextRequest): NextResponse | null {
  const ip = forwardedClientIp(req.headers);
  if (!ip) return null;
  const verdict = limiter.check(ip);
  if (verdict.kind === 'lockout') {
    const retryAfter = Math.ceil(verdict.retryAfterMs / 1000);
    const p = tooManyRequests('rate_limited', retryAfter);
    return NextResponse.json(p, { status: p.status, headers: { 'Retry-After': String(retryAfter) } });
  }
  limiter.recordFailure(ip);
  return null;
}
```

```ts
// src/app/api/v1/public/package-purchases/by-token/[token]/route.ts
/** GET /api/v1/public/package-purchases/by-token/{token} — paket, kuota, dan sesi (spec 2026-12-08 §4). */
import { NextRequest, NextResponse } from 'next/server';
import { notFound } from '@/lib/problem-details';
import { linkView } from '@/services/packages/link.service';
import { publicPackageErrorResponse } from '../../errors';
import { linkRateLimit } from '../guard';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { token: string } }) {
  const limited = linkRateLimit(req);
  if (limited) return limited;
  try {
    const data = await linkView(params.token);
    if (!data) {
      const p = notFound('purchase_not_found', 'Tautan paket tidak dikenal atau sudah tidak berlaku');
      return NextResponse.json(p, { status: p.status });
    }
    return NextResponse.json({ data });
  } catch (err) {
    return publicPackageErrorResponse(err);
  }
}
```

```ts
// src/app/api/v1/public/package-purchases/by-token/[token]/slots/route.ts
/** GET …/by-token/{token}/slots?purchaseItemId=&from=&to= — jam yang bisa dijadwalkan dari kuota. */
import { NextRequest, NextResponse } from 'next/server';
import { badRequest, notFound } from '@/lib/problem-details';
import { linkSlots } from '@/services/packages/link.service';
import { PACKAGE_ID_RE, slotRangeSchema } from '@/services/packages/public-validation';
import { publicPackageErrorResponse } from '../../../errors';
import { linkRateLimit } from '../../guard';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { token: string } }) {
  const limited = linkRateLimit(req);
  if (limited) return limited;
  const q = req.nextUrl.searchParams;
  const purchaseItemId = q.get('purchaseItemId') ?? '';
  if (!PACKAGE_ID_RE.test(purchaseItemId)) {
    const p = badRequest('invalid_item', 'purchaseItemId tidak sah');
    return NextResponse.json(p, { status: p.status });
  }
  const range = slotRangeSchema.safeParse({ from: q.get('from'), to: q.get('to') });
  if (!range.success) {
    const p = badRequest('invalid_range', range.error.issues[0]?.message ?? 'Rentang tanggal tidak sah');
    return NextResponse.json(p, { status: p.status });
  }
  try {
    const data = await linkSlots(params.token, purchaseItemId, range.data.from, range.data.to);
    if (!data) {
      const p = notFound('purchase_not_found', 'Tautan paket tidak dikenal atau sudah tidak berlaku');
      return NextResponse.json(p, { status: p.status });
    }
    return NextResponse.json({ data });
  } catch (err) {
    return publicPackageErrorResponse(err);
  }
}
```

```ts
// src/app/api/v1/public/package-purchases/by-token/[token]/sessions/route.ts
/** POST …/by-token/{token}/sessions { purchaseItemId, date, startTime } — jadwalkan satu sesi dari kuota. */
import { NextRequest, NextResponse } from 'next/server';
import { validationError } from '@/lib/problem-details';
import { scheduleFromLink } from '@/services/packages/link.service';
import { linkSessionSchema } from '@/services/packages/public-validation';
import { publicPackageErrorResponse } from '../../../errors';
import { linkRateLimit } from '../../guard';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest, { params }: { params: { token: string } }) {
  const limited = linkRateLimit(req);
  if (limited) return limited;
  const parsed = linkSessionSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    const p = validationError('invalid_input', parsed.error.issues[0]?.message ?? 'Data tidak sah');
    return NextResponse.json(p, { status: p.status });
  }
  try {
    const data = await scheduleFromLink(params.token, parsed.data);
    return NextResponse.json({ data }, { status: 201 });
  } catch (err) {
    return publicPackageErrorResponse(err);
  }
}
```

```ts
// src/app/api/v1/public/package-purchases/by-token/[token]/sessions/[appointmentId]/cancel/route.ts
/** POST …/by-token/{token}/sessions/{appointmentId}/cancel — batal sebelum batas waktu, kuota kembali. */
import { NextRequest, NextResponse } from 'next/server';
import { notFound } from '@/lib/problem-details';
import { cancelFromLink } from '@/services/packages/link.service';
import { publicPackageErrorResponse } from '../../../../../errors';
import { linkRateLimit } from '../../../../guard';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest, { params }: { params: { token: string; appointmentId: string } }) {
  const limited = linkRateLimit(req);
  if (limited) return limited;
  const id = Number(params.appointmentId);
  if (!Number.isSafeInteger(id) || id <= 0) {
    const p = notFound('session_not_found', 'Sesi tidak ditemukan');
    return NextResponse.json(p, { status: p.status });
  }
  try {
    const data = await cancelFromLink(params.token, id);
    return NextResponse.json({ data });
  } catch (err) {
    return publicPackageErrorResponse(err);
  }
}
```

Periksa jalur impor relatif `errors`/`guard` terhadap kedalaman folder masing-masing:
- `by-token/[token]/route.ts` → `../../errors`, `../guard`
- `slots/route.ts` dan `sessions/route.ts` → `../../../errors`, `../../guard`
- `sessions/[appointmentId]/cancel/route.ts` → `../../../../../errors`, `../../../../guard`

tsc di Step 5 menangkap salah hitung.

- [ ] **Step 5: Jalankan, pastikan lolos**

Run: `npx vitest run tests/services/packages-link.service.test.ts && npx tsc --noEmit`
Expected: PASS (11 tes), tsc 0 error.

- [ ] **Step 6: Commit**

```bash
git add src/services/packages/link.service.ts src/services/packages/public-validation.ts src/app/api/v1/public/package-purchases/by-token tests/services/packages-link.service.test.ts
git commit -m "feat(paket-sesi): API tautan paket untuk melihat, menjadwalkan, dan membatalkan sesi

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 10: Tagihan "lunas via paket" dan nilai laporan

**Files:**
- Modify:
  - `src/services/payments/payment-errors.ts`
  - `src/services/payments/payment.service.ts` (`ensureSessionPayment`)
  - `src/services/billing/dashboard.service.ts`
  - `tests/payments/orchestration.test.ts`
- Test: `tests/payments/package-bill-guard.test.ts`, `tests/integration/packages/fase-2.test.ts` (tambah blok laporan)

**Interfaces:**
- Consumes: `isPackageAppointmentSafe` (Task 3), `getBill` (`BillDetail.patientEncounter.appointmentId`).
- Produces:
  - `class PaidByPackageError extends Error`, dipetakan ke 409 `paid_by_package`
  - `getStatistics`/`getRevenueChart` menghitung tagihan janji paket sebagai lunas, senilai alokasi sesinya

- [ ] **Step 1: Tulis tes yang gagal**

```ts
// tests/payments/package-bill-guard.test.ts
/**
 * Janji yang memakai kuota paket sudah lunas lewat pembeliannya: tagihannya tidak dibayar
 * terpisah (spec 2026-12-08 §5).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  paymentOrder: { findFirst: vi.fn(), create: vi.fn() },
  kcUser: { findUnique: vi.fn() },
}));
vi.mock('@/lib/db', () => ({ prisma: db }));
const bills = vi.hoisted(() => ({ getBill: vi.fn(), calculateTax: vi.fn() }));
vi.mock('@/services/billing/bill.service', () => bills);
const hooks = vi.hoisted(() => ({ isPackageAppointmentSafe: vi.fn(), settlePackageSessionSafe: vi.fn() }));
vi.mock('@/services/packages/session-hooks', () => hooks);
const wp = vi.hoisted(() => ({ createWcOrder: vi.fn(), getWcOrderStatus: vi.fn() }));
vi.mock('@/lib/wp-endpoint', async (orig) => ({ ...(await orig<typeof import('@/lib/wp-endpoint')>()), ...wp }));
const jobsClient = vi.hoisted(() => ({ jobs: { enqueue: vi.fn(), cancel: vi.fn() } }));
vi.mock('@/lib/jobs/client', () => jobsClient);
const log = vi.hoisted(() => ({ logging: { audit: vi.fn(), warn: vi.fn(), error: vi.fn(), activity: vi.fn(), system: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import { ensureSessionPayment } from '@/services/payments/payment.service';
import { PaidByPackageError, paymentErrorProblem } from '@/services/payments/payment-errors';

const bill = {
  id: 77, invoiceId: 77, date: new Date('2026-12-10T05:00:00Z'), status: 'unpaid',
  clinic: { id: 4 }, doctor: { id: 34 }, patient: { id: 522 }, patientEncounter: { id: 55, appointmentId: 901 },
  serviceItems: [{ id: 1, serviceId: 3002, service_name: 'Konseling', quantity: 1, price: 425000, total: 425000 }],
  taxItems: [], total_amount: 425000, discount: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  bills.getBill.mockResolvedValue(bill);
  db.paymentOrder.findFirst.mockResolvedValue(null);
  db.kcUser.findUnique.mockResolvedValue({ displayName: 'Ada', userEmail: 'ada@contoh.test' });
  wp.createWcOrder.mockResolvedValue({ orderId: 5001, checkoutUrl: 'https://pay.test/5001', chargedAmount: 425000, chargedCurrency: 'IDR', fxRate: null });
});

describe('penjaga tagihan paket', () => {
  it('tagihan untuk janji paket: 409 paid_by_package, tidak ada order WooCommerce', async () => {
    hooks.isPackageAppointmentSafe.mockResolvedValue(true);
    await expect(ensureSessionPayment('77')).rejects.toBeInstanceOf(PaidByPackageError);
    expect(hooks.isPackageAppointmentSafe).toHaveBeenCalledWith(901);
    expect(wp.createWcOrder).not.toHaveBeenCalled();
    expect(paymentErrorProblem(new PaidByPackageError('x'))).toMatchObject({ status: 409, code: 'paid_by_package' });
  });
  it('tagihan biasa tetap dibuka seperti dulu', async () => {
    hooks.isPackageAppointmentSafe.mockResolvedValue(false);
    const res = await ensureSessionPayment('77');
    expect(res.checkoutUrl).toBe('https://pay.test/5001');
  });
});
```

Di `tests/integration/packages/fase-2.test.ts`, tambahkan impor:

```ts
import { getRevenueChart, getStatistics } from '@/services/billing/dashboard.service';
```

lalu tambahkan di akhir berkas:

```ts
describe('laporan: tagihan sesi paket senilai alokasinya', () => {
  const APPT_IDR = BASE + 710;
  const APPT_USD = BASE + 711;

  beforeAll(async () => {
    await prisma.$executeRawUnsafe(`DELETE FROM wp_kc_bills WHERE id >= ? AND id < ?`, BASE, END);
    const idr = await purchaseWith([{ quantity: 3, allocatedAmount: '404761', allocatedLast: '404764' }]);
    await recordSession({ purchaseItemId: idr.items[0].id, appointmentId: APPT_IDR, origin: 'checkout', openStatuses: ['pending_payment'] });
    const usd = await insertPurchase(
      { packageId, patientId: BigInt(BASE + 20), doctorId: D, clinicId: C, packageName: 'Paket USD', price: 1440000, priceUsd: new Prisma.Decimal('90.00'), currency: 'USD', validityDays: null },
      [{
        mappingId: BigInt(BASE + 150), serviceId: BigInt(BASE + 250), serviceName: 'Konseling', durationMinutes: 60, quantity: 1,
        normalPrice: new Prisma.Decimal('25.00'), allocatedAmount: new Prisma.Decimal('23.68'), allocatedLast: new Prisma.Decimal('23.68'), sortOrder: 0,
      }],
    );
    await recordSession({ purchaseItemId: usd.items[0].id, appointmentId: APPT_USD, origin: 'checkout', openStatuses: ['pending_payment'] });
    await prisma.$executeRawUnsafe(
      `INSERT INTO wp_kc_bills (id, encounter_id, appointment_id, actual_amount, status, payment_status, created_at, clinic_id)
       VALUES (?, ?, ?, ?, 1, 'unpaid', '2026-12-10 12:00:00', ?), (?, ?, ?, ?, 1, 'unpaid', '2026-12-10 12:00:00', ?)`,
      BASE + 700, BASE + 720, APPT_IDR, '425000.00', Number(C),
      BASE + 701, BASE + 721, APPT_USD, '400000.00', Number(C),
    );
  });
  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DELETE FROM wp_kc_bills WHERE id >= ? AND id < ?`, BASE, END);
  });

  it('pendapatan = nilai alokasi sesi (USD dikonversi proporsional), tagihannya dihitung lunas', async () => {
    const stats = await getStatistics({ limit: 10, period: 'month' }, { clinicId: C });
    expect(stats.bills).toBe(2);
    expect(stats.paid_bills).toBe(2);
    expect(stats.revenue).toBe(404761 + 378880);
    expect(stats.billed).toBe(404761 + 378880);
    const { chart } = await getRevenueChart({ limit: 10, period: 'month' }, { clinicId: C });
    expect(chart.find((r) => r.bucket === '2026-12')?.revenue).toBe(404761 + 378880);
  });
});
```

(23,68 USD × Rp1.440.000 ÷ 90 USD = Rp378.880.)

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `npx vitest run tests/payments/package-bill-guard.test.ts tests/integration/packages/fase-2.test.ts`
Expected: FAIL. `PaidByPackageError` belum diekspor, dan pendapatan laporan masih 0 untuk tagihan `unpaid`.

- [ ] **Step 3: Galat, penjaga, dan SQL laporan**

(a) `src/services/payments/payment-errors.ts`:
- Tambahkan setelah `export class ServiceNotOfferedError extends Error {}`:

  ```ts
  /** Janji paket sesi: sudah lunas lewat pembelian paket (spec 2026-12-08 §5). */
  export class PaidByPackageError extends Error {}
  ```

- Di `paymentErrorProblem`, sisipkan sebelum `  if (err instanceof WpEndpointError) return wpErrorProblem(err);`:

  ```ts
    if (err instanceof PaidByPackageError) {
      return conflict('paid_by_package', 'Sesi ini sudah lunas lewat paket, jadi tagihannya tidak dibayar terpisah.');
    }
  ```

(b) `src/services/payments/payment.service.ts`:
- Pada impor dari `@/services/payments/payment-errors`, tambahkan `PaidByPackageError,` ke daftar namanya.
- Tambahkan impor `import { isPackageAppointmentSafe } from '@/services/packages/session-hooks';` di blok impor paket yang ditambahkan Task 8.
- Di `ensureSessionPayment`, ganti `  const bill = await getBill(Number(billId), scope);` dengan:

  ```ts
    const bill = await getBill(Number(billId), scope);

    // Paket sesi (spec 2026-12-08 §5): janji yang memakai kuota paket sudah lunas lewat pembeliannya.
    const packageAppointment = bill.patientEncounter.appointmentId;
    if (packageAppointment !== null && (await isPackageAppointmentSafe(packageAppointment))) {
      throw new PaidByPackageError(`Bill ${billId} belongs to package appointment ${packageAppointment}`);
    }
  ```

(c) `src/services/billing/dashboard.service.ts`:
- Tambahkan setelah fungsi `billScope`:

  ```ts
  /**
   * Paket sesi (spec 2026-12-08 §5): tagihan untuk janji yang memakai kuota paket sudah lunas
   * lewat pembeliannya, senilai `amount` sesinya — bukan harga layanan normal. Untuk pembelian
   * USD nilainya dikonversi ke rupiah secara proporsional terhadap harga rupiah pembelian.
   */
  const PACKAGE_JOIN = `LEFT JOIN package_purchase_sessions pps ON pps.appointmentId = b.appointment_id
       LEFT JOIN package_purchase_items ppi ON ppi.id = pps.purchaseItemId
       LEFT JOIN package_purchases pp ON pp.id = ppi.purchaseId`;
  const PACKAGE_IDR = `ROUND(CASE WHEN pp.currency = 'USD' AND pp.priceUsd > 0 THEN pps.amount * pp.price / pp.priceUsd ELSE pps.amount END)`;
  const REVENUE = `CASE WHEN pps.id IS NOT NULL THEN ${PACKAGE_IDR} WHEN b.payment_status = 'paid' THEN CAST(b.actual_amount AS DECIMAL(15,2)) ELSE 0 END`;
  const BILLED = `CASE WHEN pps.id IS NOT NULL THEN ${PACKAGE_IDR} ELSE CAST(b.actual_amount AS DECIMAL(15,2)) END`;
  ```

- Di `getStatistics`, ganti:

  ```ts
    const billJoin = b.joinEnc ? 'LEFT JOIN wp_kc_patient_encounters e ON b.encounter_id = e.id' : '';
  ```

  dengan:

  ```ts
    const billJoin = `${b.joinEnc ? 'LEFT JOIN wp_kc_patient_encounters e ON b.encounter_id = e.id' : ''} ${PACKAGE_JOIN}`;
  ```

  dan ganti tiga baris agregat di kueri `billRows`:

  ```ts
              SUM(CASE WHEN b.payment_status = 'paid' THEN 1 ELSE 0 END) AS paid_bills,
              COALESCE(SUM(CASE WHEN b.payment_status = 'paid' THEN CAST(b.actual_amount AS DECIMAL(15,2)) ELSE 0 END), 0) AS revenue,
              COALESCE(SUM(CAST(b.actual_amount AS DECIMAL(15,2))), 0) AS billed
  ```

  dengan:

  ```ts
              SUM(CASE WHEN pps.id IS NOT NULL OR b.payment_status = 'paid' THEN 1 ELSE 0 END) AS paid_bills,
              COALESCE(SUM(${REVENUE}), 0) AS revenue,
              COALESCE(SUM(${BILLED}), 0) AS billed
  ```

- Di `getRevenueChart`, ganti:

  ```ts
    const join = b.joinEnc ? 'LEFT JOIN wp_kc_patient_encounters e ON b.encounter_id = e.id' : '';
    const fmt = p.period === 'day' ? '%Y-%m-%d' : '%Y-%m';
  ```

  dengan:

  ```ts
    const join = `${b.joinEnc ? 'LEFT JOIN wp_kc_patient_encounters e ON b.encounter_id = e.id' : ''} ${PACKAGE_JOIN}`;
    const fmt = p.period === 'day' ? '%Y-%m-%d' : '%Y-%m';
  ```

  dan ganti dua baris agregatnya:

  ```ts
              COALESCE(SUM(CASE WHEN b.payment_status = 'paid' THEN CAST(b.actual_amount AS DECIMAL(15,2)) ELSE 0 END), 0) AS revenue,
              COALESCE(SUM(CAST(b.actual_amount AS DECIMAL(15,2))), 0) AS billed
  ```

  dengan:

  ```ts
              COALESCE(SUM(${REVENUE}), 0) AS revenue,
              COALESCE(SUM(${BILLED}), 0) AS billed
  ```

(d) `tests/payments/orchestration.test.ts`: tambahkan blok mock standar dari Task 3 Step 9. Tes `ensureSessionPayment` di berkas itu kini melewati penjaga paket.

- [ ] **Step 4: Jalankan, pastikan lolos**

Run: `npx vitest run tests/payments tests/billing/dashboard.service.test.ts tests/integration/packages/fase-2.test.ts && npx tsc --noEmit`
Expected: semua PASS (tes dasbor lama tetap: tanpa baris paket, hasilnya sama persis), tsc 0 error.

- [ ] **Step 5: Commit**

```bash
git add src/services/payments/payment-errors.ts src/services/payments/payment.service.ts src/services/billing/dashboard.service.ts tests/payments/package-bill-guard.test.ts tests/payments/orchestration.test.ts tests/integration/packages/fase-2.test.ts
git commit -m "feat(paket-sesi): tagihan lunas via paket dan nilai alokasi di laporan

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 11: Rekonsiliasi per jam

**Files:**
- Create: `src/services/packages/reconcile.service.ts`, `src/app/api/v1/internal/package-sessions/reconcile/route.ts`
- Test: `tests/services/packages-reconcile.test.ts`

**Interfaces:**
- Consumes:
  - Dari Task 2: `listScheduledSessions`, `listStaleUnpaidPurchaseIds`, `findPaidOrderForPurchase`
  - Dari Task 3: `settlePackageSession`
  - Dari Task 5: `cancelPurchaseIfUnpaid`
  - Dari Task 7: `confirmPackageAppointment`
  - `listSessionsByIds`, `unpaidBookingTtlMinutes`, `checkCronSecret`
- Produces:
  - `type ReconcileResult = { checked: number; returned: number; consumed: number; confirmed: number; unpaidCancelled: number; failed: number }`
  - `reconcilePackageSessions(now?: Date): Promise<ReconcileResult>`
  - `POST /api/v1/internal/package-sessions/reconcile` (header `x-cron-secret`) → `{ data: ReconcileResult }`

- [ ] **Step 1: Tulis tes yang gagal**

```ts
// tests/services/packages-reconcile.test.ts
/**
 * Rekonsiliasi per jam (spec 2026-12-08 §4): perubahan janji dari luar API kita (WP admin,
 * KiviCare membatalkan sesi yang tidak di-check-in) diterapkan ke kuota.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const repo = vi.hoisted(() => ({ listScheduledSessions: vi.fn(), listStaleUnpaidPurchaseIds: vi.fn(), findPaidOrderForPurchase: vi.fn() }));
vi.mock('@/repositories/package-purchases.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/package-purchases.repo')>()), ...repo }));
const sessions = vi.hoisted(() => ({ listSessionsByIds: vi.fn() }));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()),
  listSessionsByIds: (...a: unknown[]) => sessions.listSessionsByIds(...a),
}));
const hooks = vi.hoisted(() => ({ settlePackageSession: vi.fn() }));
vi.mock('@/services/packages/session-hooks', () => hooks);
const appts = vi.hoisted(() => ({ confirmPackageAppointment: vi.fn() }));
vi.mock('@/services/packages/appointments', () => appts);
const unpaid = vi.hoisted(() => ({ cancelPurchaseIfUnpaid: vi.fn() }));
vi.mock('@/services/packages/unpaid', () => unpaid);
const log = vi.hoisted(() => ({ logging: { audit: vi.fn(), warn: vi.fn(), error: vi.fn(), system: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import { reconcilePackageSessions } from '@/services/packages/reconcile.service';
import { POST } from '@/app/api/v1/internal/package-sessions/reconcile/route';

const NOW = new Date('2026-12-09T03:00:00Z');
const ses = (appointmentId: number, purchaseStatus = 'active') => ({
  id: `s${appointmentId}`, appointmentId: BigInt(appointmentId), status: 'scheduled',
  purchaseItem: { purchaseId: 'clpembelian000000000000001', purchase: { status: purchaseStatus } },
});

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.PUBLIC_BOOKING_UNPAID_TTL_MINUTES;
  repo.listScheduledSessions.mockResolvedValue([ses(901), ses(902), ses(903), ses(904, 'pending_payment')]);
  sessions.listSessionsByIds.mockResolvedValue([
    { id: 901, status: 'CANCELLED' }, { id: 902, status: 'CHECK_OUT' }, { id: 903, status: 'PENDING' }, { id: 904, status: 'PENDING' },
  ]);
  hooks.settlePackageSession.mockImplementation(async (_id: number, event: string) => (event === 'checked_out' ? 'consumed' : 'returned'));
  repo.findPaidOrderForPurchase.mockResolvedValue({ id: 'po1', gateway: 'xendit', wcOrderId: 4001, transactionId: 'tx' });
  appts.confirmPackageAppointment.mockResolvedValue('booked');
  repo.listStaleUnpaidPurchaseIds.mockResolvedValue(['clbasi00000000000000000001']);
  unpaid.cancelPurchaseIfUnpaid.mockResolvedValue(true);
});

describe('reconcilePackageSessions', () => {
  it('batal → settle cancelled, check-out → consumed, PENDING pembelian aktif → dikonfirmasi, pembelian basi dilepas', async () => {
    const r = await reconcilePackageSessions(NOW);
    expect(hooks.settlePackageSession).toHaveBeenCalledWith(901, 'cancelled', NOW);
    expect(hooks.settlePackageSession).toHaveBeenCalledWith(902, 'checked_out', NOW);
    expect(appts.confirmPackageAppointment).toHaveBeenCalledTimes(1);
    expect(appts.confirmPackageAppointment.mock.calls[0][0]).toMatchObject({ id: 903 });
    expect(repo.listStaleUnpaidPurchaseIds).toHaveBeenCalledWith(new Date(NOW.getTime() - 75 * 60_000), 100);
    expect(unpaid.cancelPurchaseIfUnpaid).toHaveBeenCalledWith('clbasi00000000000000000001', 'unpaid', NOW);
    expect(r).toEqual({ checked: 4, returned: 1, consumed: 1, confirmed: 1, unpaidCancelled: 1, failed: 0 });
  });

  it('satu kegagalan tidak menghentikan sapuan', async () => {
    hooks.settlePackageSession.mockRejectedValueOnce(new Error('db down'));
    const r = await reconcilePackageSessions(NOW);
    expect(r.failed).toBe(1);
    expect(r.consumed).toBe(1);
    expect(log.logging.error).toHaveBeenCalled();
  });
});

describe('POST /api/v1/internal/package-sessions/reconcile', () => {
  const req = (secret?: string) =>
    new NextRequest('http://localhost/api/v1/internal/package-sessions/reconcile', {
      method: 'POST',
      headers: secret ? { 'x-cron-secret': secret } : {},
    });
  it('tanpa CRON_SECRET: 503, gagal tertutup', async () => {
    delete process.env.CRON_SECRET;
    expect((await POST(req('apa-saja'))).status).toBe(503);
  });
  it('rahasia salah: 401', async () => {
    process.env.CRON_SECRET = 'rahasia-cron';
    expect((await POST(req('salah'))).status).toBe(401);
  });
  it('rahasia benar: 200 dengan ringkasan', async () => {
    process.env.CRON_SECRET = 'rahasia-cron';
    const res = await POST(req('rahasia-cron'));
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ checked: 4 });
  });
});
```

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `npx vitest run tests/services/packages-reconcile.test.ts`
Expected: FAIL, modul `reconcile.service` tidak ditemukan.

- [ ] **Step 3: Tulis service dan rute cron**

```ts
// src/services/packages/reconcile.service.ts
/**
 * Rekonsiliasi per jam paket sesi (spec 2026-12-08 §4), lewat cron server, bukan Action
 * Scheduler. Action Scheduler di instalasi ini pernah macet berminggu-minggu, dan satu baris
 * crontab sembuh sendiri.
 *
 *   - Sesi scheduled yang janjinya sudah CANCELLED → returned (sebelum batas waktu) atau consumed.
 *   - Sesi scheduled yang janjinya sudah CHECK_OUT → consumed.
 *   - Sesi PENDING milik pembelian active (konfirmasinya gagal) → dikonfirmasi ulang.
 *   - Pembelian pending_payment yang lewat TTL + 15 menit → dilepas (cadangan job tak-dibayar).
 */
import type { PaymentOrder } from '@prisma/client';
import { logging } from '@/lib/logging';
import {
  PURCHASE_STATUS,
  findPaidOrderForPurchase,
  listScheduledSessions,
  listStaleUnpaidPurchaseIds,
} from '@/repositories/package-purchases.repo';
import { SESSION_STATUS, listSessionsByIds } from '@/repositories/wp/sessions.repo';
import { unpaidBookingTtlMinutes } from '@/services/public/unpaid-booking';
import { confirmPackageAppointment } from './appointments';
import { settlePackageSession } from './session-hooks';
import { cancelPurchaseIfUnpaid } from './unpaid';

export type ReconcileResult = {
  checked: number;
  returned: number;
  consumed: number;
  confirmed: number;
  unpaidCancelled: number;
  failed: number;
};

const BATCH = 500;
const STALE_GRACE_MINUTES = 15;

export async function reconcilePackageSessions(now: Date = new Date()): Promise<ReconcileResult> {
  const result: ReconcileResult = { checked: 0, returned: 0, consumed: 0, confirmed: 0, unpaidCancelled: 0, failed: 0 };

  const scheduled = await listScheduledSessions(BATCH);
  const rows = new Map(
    (scheduled.length > 0 ? await listSessionsByIds(scheduled.map((s) => Number(s.appointmentId))) : []).map((r) => [r.id, r]),
  );
  const orders = new Map<string, PaymentOrder | null>();

  for (const s of scheduled) {
    const id = Number(s.appointmentId);
    const row = rows.get(id);
    if (!row) continue;
    result.checked += 1;
    try {
      if (row.status === SESSION_STATUS.CANCELLED) {
        const settled = await settlePackageSession(id, 'cancelled', now);
        if (settled) result[settled] += 1;
      } else if (row.status === SESSION_STATUS.CHECK_OUT) {
        const settled = await settlePackageSession(id, 'checked_out', now);
        if (settled) result[settled] += 1;
      } else if (row.status === SESSION_STATUS.PENDING && s.purchaseItem.purchase.status === PURCHASE_STATUS.ACTIVE) {
        const purchaseId = s.purchaseItem.purchaseId;
        if (!orders.has(purchaseId)) orders.set(purchaseId, await findPaidOrderForPurchase(purchaseId));
        const order = orders.get(purchaseId);
        if (order && (await confirmPackageAppointment(row, order, now)) !== 'skipped') result.confirmed += 1;
      }
    } catch (err) {
      result.failed += 1;
      await logging.error('package: rekonsiliasi satu sesi gagal', err, { resource: 'session', resourceId: String(id) });
    }
  }

  const ttl = unpaidBookingTtlMinutes();
  if (ttl > 0) {
    const before = new Date(now.getTime() - (ttl + STALE_GRACE_MINUTES) * 60_000);
    for (const purchaseId of await listStaleUnpaidPurchaseIds(before, 100)) {
      try {
        if (await cancelPurchaseIfUnpaid(purchaseId, 'unpaid', now)) result.unpaidCancelled += 1;
      } catch (err) {
        result.failed += 1;
        await logging.error('package: pelepasan pembelian basi gagal', err, { resource: 'package_purchase', resourceId: purchaseId });
      }
    }
  }
  return result;
}
```

```ts
// src/app/api/v1/internal/package-sessions/reconcile/route.ts
// Dipanggil cron server tiap jam: kuota paket sesi menyusul perubahan janji dari luar API kita.
// Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §4
import { NextRequest, NextResponse } from 'next/server';
import { LogLevel } from '@prisma/client';
import { checkCronSecret } from '@/lib/cron-secret';
import { logging } from '@/lib/logging';
import { problem } from '@/lib/problem-details';
import { reconcilePackageSessions } from '@/services/packages/reconcile.service';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const ditolak = checkCronSecret(req, 'package-sessions-reconcile');
  if (ditolak) return ditolak;

  const mulai = Date.now();
  try {
    const hasil = await reconcilePackageSessions();
    await logging.system('[package-sessions-reconcile] selesai', LogLevel.INFO, {
      action: 'package.sessions-reconcile',
      metadata: { ...hasil, ms: Date.now() - mulai },
    });
    return NextResponse.json({ data: hasil });
  } catch (err) {
    await logging.error('[package-sessions-reconcile] gagal', err, { action: 'package.sessions-reconcile' });
    const p = problem({
      type: 'about:blank',
      title: 'Internal Server Error',
      status: 500,
      code: 'reconcile_failed',
      detail: 'Rekonsiliasi sesi paket gagal.',
    });
    return NextResponse.json(p, { status: 500 });
  }
}
```

- [ ] **Step 4: Jalankan, pastikan lolos**

Run: `npx vitest run tests/services/packages-reconcile.test.ts && npx tsc --noEmit`
Expected: PASS (5 tes), tsc 0 error.

- [ ] **Step 5: Commit**

```bash
git add src/services/packages/reconcile.service.ts src/app/api/v1/internal/package-sessions/reconcile/route.ts tests/services/packages-reconcile.test.ts
git commit -m "feat(paket-sesi): rekonsiliasi kuota paket per jam lewat cron

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 12: Plugin praktiqu-endpoint 1.10.0

**Files:**
- Modify:
  - `Wordpress-Plugin/praktiqu-endpoint/includes/class-praktiqu-endpoint-payments.php`
  - `Wordpress-Plugin/praktiqu-endpoint/includes/class-praktiqu-endpoint-jobs.php`
  - `Wordpress-Plugin/praktiqu-endpoint/praktiqu-endpoint.php`
  - `Wordpress-Plugin/praktiqu-endpoint/readme.txt`
  - `Wordpress-Plugin/praktiqu-endpoint/tests/test-payments-create-order.php`
- Create:
  - `Wordpress-Plugin/praktiqu-endpoint/tests/test-payments-package-webhook.php`
  - `Wordpress-Plugin/praktiqu-endpoint/tests/test-jobs-package-unpaid.php`

**Interfaces:**
- Consumes:
  - `input.packagePurchaseId` dari `createWcOrder` (Task 8)
  - args `{ purchaseId }` dari `schedulePackageUnpaidCancel` (Task 5)
- Produces:
  - meta order `praktiqu_package_purchase_id`
  - `is_praktiqu_order` menerima order paket
  - payload webhook pembayaran mendapat `packagePurchaseId` (string atau null)
  - hook `praktiqu_package_unpaid_cancel` → webhook jobs `package.unpaid_cancel { purchaseId }`

- [ ] **Step 1: Tulis tes PHP yang gagal**

Tambahkan ke `tests/test-payments-create-order.php`, dengan mengganti blok penutup

```php
$GLOBALS['__gateway']->id = 'ppcp-gateway';

echo "\n";
if ($failures > 0) {
```

dengan:

```php
$GLOBALS['__gateway']->id = 'ppcp-gateway';

echo "\ncreate_order stores the package purchase meta (1.10.0, paket sesi)\n";
$paket = input(['method' => 'xendit', 'source' => 'package', 'packagePurchaseId' => 'clpembelian000000000000001']);
unset($paket['charge'], $paket['appointmentId']);
$GLOBALS['__gateway']->id = 'xendit_invoice';
$result = run($paket, null);
$order  = last_order();
check('package order succeeds', is_array($result) ? 'ok' : error_of($result), 'ok');
check('writes praktiqu_package_purchase_id', $order?->meta['praktiqu_package_purchase_id'] ?? null, 'clpembelian000000000000001');
check('writes praktiqu_source package', $order?->meta['praktiqu_source'] ?? null, 'package');
check('writes no appointment meta', array_key_exists('praktiqu_appointment_id', $order?->meta ?? []), false);
$GLOBALS['__gateway']->id = 'ppcp-gateway';

echo "\n";
if ($failures > 0) {
```

```php
<?php
/**
 * Payments 1.10.0 (paket sesi): order paket dikenali is_praktiqu_order(), dan webhook
 * pembayarannya membawa packagePurchaseId. Tanpa itu webhook pembayaran paket tidak pernah
 * dikirim, dan pembelian tidak pernah aktif.
 *
 * Plain PHP — no PHPUnit, no WordPress. Hanya yang disentuh on_payment_complete(),
 * on_order_status_changed() dan dispatch_payment_webhook() yang di-shim; kelasnya asli.
 */

declare(strict_types=1);

define('ABSPATH', __DIR__ . '/');

$GLOBALS['__orders'] = [];
$GLOBALS['__posts']  = [];

class WC_Order
{
    /** @var array<string, mixed> */
    public array $meta = [];

    public function __construct(public int $id, public float $total = 1500000.0, public string $currency = 'IDR')
    {
    }

    public function get_id(): int
    {
        return $this->id;
    }

    public function get_meta(string $key)
    {
        return $this->meta[$key] ?? '';
    }

    public function get_total(): float
    {
        return $this->total;
    }

    public function get_currency(): string
    {
        return $this->currency;
    }

    public function get_transaction_id(): string
    {
        return 'tx-' . $this->id;
    }
}

function wc_get_order(int $id)
{
    return $GLOBALS['__orders'][$id] ?? false;
}

function get_option(string $name, $default = false)
{
    return [
        'praktiqu_endpoint_payment_webhook_url'    => 'https://next.test/api/v1/sessions/payment-webhook',
        'praktiqu_endpoint_payment_webhook_secret' => 'rahasia',
    ][$name] ?? $default;
}

function wp_json_encode($data)
{
    return json_encode($data);
}

function wp_remote_post(string $url, array $args = [])
{
    $GLOBALS['__posts'][] = ['url' => $url, 'args' => $args];
    return ['response' => ['code' => 200]];
}

function is_wp_error($thing): bool
{
    return false;
}

function add_action(...$args): void
{
}

function add_filter(...$args): bool
{
    return true;
}

function remove_filter(...$args): bool
{
    return true;
}

require_once __DIR__ . '/../includes/class-praktiqu-endpoint-money.php';
require_once __DIR__ . '/../includes/class-praktiqu-endpoint-clinic-payment-settings.php';
require_once __DIR__ . '/../includes/class-praktiqu-endpoint-charge-validator.php';
require_once __DIR__ . '/../includes/class-praktiqu-endpoint-payments.php';

use PraktiQU\Endpoint\Payments;

$failures = 0;

function check(string $label, $actual, $expected): void
{
    global $failures;
    if ($actual === $expected) {
        echo "  ok   {$label}\n";
        return;
    }
    $failures++;
    echo "  FAIL {$label}\n";
    echo "       expected: " . var_export($expected, true) . "\n";
    echo "       actual:   " . var_export($actual, true) . "\n";
}

function order(int $id, array $meta): WC_Order
{
    $o = new WC_Order($id);
    $o->meta = $meta;
    $GLOBALS['__orders'][$id] = $o;
    return $o;
}

function last_payload(): ?array
{
    $post = end($GLOBALS['__posts']);
    return $post ? json_decode((string) $post['args']['body'], true) : null;
}

$payments = new Payments();

echo "on_payment_complete\n";
order(77, ['praktiqu_package_purchase_id' => 'clpembelian000000000000001', 'praktiqu_source' => 'package', 'praktiqu_charge_currency' => 'IDR']);
$payments->on_payment_complete(77);
check('a package-only order is a PraktiQU order (one webhook)', count($GLOBALS['__posts']), 1);
check('payload carries packagePurchaseId', last_payload()['packagePurchaseId'] ?? null, 'clpembelian000000000000001');
check('payload source is package', last_payload()['source'] ?? null, 'package');
check('payload event is payment.completed', last_payload()['event'] ?? null, 'payment.completed');
check('rupiah amount stays an integer', last_payload()['amountPaid'] ?? null, 1500000);

$GLOBALS['__posts'] = [];
order(78, ['praktiqu_appointment_id' => '901', 'praktiqu_charge_currency' => 'IDR']);
$payments->on_payment_complete(78);
check('an appointment order still dispatches', count($GLOBALS['__posts']), 1);
check('... with packagePurchaseId null', array_key_exists('packagePurchaseId', last_payload() ?? []) ? last_payload()['packagePurchaseId'] : 'missing', null);

$GLOBALS['__posts'] = [];
order(79, []);
$payments->on_payment_complete(79);
check('an order without PraktiQU meta is ignored', count($GLOBALS['__posts']), 0);

echo "on_order_status_changed\n";
$payments->on_order_status_changed(77, 'pending', 'cancelled', $GLOBALS['__orders'][77]);
check('a cancelled package order sends payment.expired', last_payload()['event'] ?? null, 'payment.expired');

echo "\n";
if ($failures > 0) {
    echo "{$failures} FAILURE(S)\n";
    exit(1);
}
echo "ALL PASS\n";
```

```php
<?php
/**
 * Jobs: hook praktiqu_package_unpaid_cancel (plugin 1.10.0, paket sesi).
 *
 * Plain PHP — no PHPUnit, no WordPress. Kontraknya dengan Next.js:
 *   - enqueue() harus menerima hook ini, atau setiap pembelian tak dibayar menahan slotnya;
 *   - register() memasangnya dengan SATU argumen posisional (Action Scheduler memanggil
 *     do_action_ref_array($hook, array_values($args)), jadi { purchaseId } tiba sebagai id);
 *   - handler memanggil balik dengan event package.unpaid_cancel dan data { purchaseId },
 *     yang dibaca src/services/packages/unpaid.ts.
 */

declare(strict_types=1);

namespace {
    define('ABSPATH', __DIR__ . '/');
    define('PRAKTIQU_ENDPOINT_JOBS_WEBHOOK_TEST', true);

    $GLOBALS['pq_actions'] = [];
    $GLOBALS['pq_scheduled'] = [];
    $GLOBALS['pq_posts'] = [];

    function add_action(string $hook, $callback, int $priority = 10, int $accepted_args = 1): void
    {
        $GLOBALS['pq_actions'][$hook] = $accepted_args;
    }

    function as_schedule_single_action(int $timestamp, string $hook, array $args = [], string $group = '')
    {
        $GLOBALS['pq_scheduled'][] = [$timestamp, $hook, $args, $group];
        return 43;
    }

    function get_option(string $name, $default = false)
    {
        return [
            'praktiqu_endpoint_jobs_webhook_url'    => 'https://next.test/api/v1/webhooks/wordpress-jobs',
            'praktiqu_endpoint_jobs_webhook_secret' => 'rahasia',
        ][$name] ?? $default;
    }

    function wp_remote_post(string $url, array $args = [])
    {
        $GLOBALS['pq_posts'][] = ['url' => $url, 'args' => $args];
        return ['response' => ['code' => 200]];
    }

    function is_wp_error($thing): bool
    {
        return false;
    }
}

namespace PraktiQU\Endpoint {
    // Only type hints in Jobs::__construct refer to these; the real classes need WordPress.
    final class Service {}
    final class Payments {}
}

namespace {
    use PraktiQU\Endpoint\Jobs;
    use PraktiQU\Endpoint\Jobs_Webhook;
    use PraktiQU\Endpoint\Payments;
    use PraktiQU\Endpoint\Service;

    require_once __DIR__ . '/../includes/class-praktiqu-endpoint-jobs-webhook.php';
    require_once __DIR__ . '/../includes/class-praktiqu-endpoint-jobs.php';

    $failures = 0;

    function check(string $label, $actual, $expected): void
    {
        global $failures;
        if ($actual === $expected) {
            echo "  ok   {$label}\n";
            return;
        }
        $failures++;
        echo "  FAIL {$label}\n";
        echo "       expected: " . var_export($expected, true) . "\n";
        echo "       actual:   " . var_export($actual, true) . "\n";
    }

    $jobs = new Jobs(new Service(), new Payments(), new Jobs_Webhook());

    echo "Jobs::register\n";
    $jobs->register();
    check('wires praktiqu_package_unpaid_cancel with one argument', $GLOBALS['pq_actions']['praktiqu_package_unpaid_cancel'] ?? null, 1);
    check('keeps the booking unpaid-cancel hook', $GLOBALS['pq_actions']['praktiqu_booking_unpaid_cancel'] ?? null, 1);

    echo "Jobs::enqueue\n";
    check('accepts praktiqu_package_unpaid_cancel', $jobs->enqueue('praktiqu_package_unpaid_cancel', 1765000000, ['purchaseId' => 'clpembelian000000000000001']), 43);
    check('schedules it in the praktiqu-jobs group', $GLOBALS['pq_scheduled'][0] ?? null, [1765000000, 'praktiqu_package_unpaid_cancel', ['purchaseId' => 'clpembelian000000000000001'], 'praktiqu-jobs']);

    echo "Jobs::handle_package_unpaid_cancel\n";
    $jobs->handle_package_unpaid_cancel('clpembelian000000000000001');
    $post = $GLOBALS['pq_posts'][0] ?? null;
    check('calls the jobs webhook once', count($GLOBALS['pq_posts']), 1);
    check('body is { event, data }', json_decode((string) ($post['args']['body'] ?? ''), true), ['event' => 'package.unpaid_cancel', 'data' => ['purchaseId' => 'clpembelian000000000000001']]);
    check('event header names package.unpaid_cancel', $post['args']['headers']['X-PraktiQU-Webhook-Event'] ?? null, 'package.unpaid_cancel');

    if ($failures > 0) {
        echo "{$failures} FAILURE(S)\n";
        exit(1);
    }
    echo "ALL PASS\n";
}
```

- [ ] **Step 2: Jalankan, pastikan gagal**

```bash
cd /home/ahmad/projects/nextjs-appointment-praktiqu
export DOCKER_CONFIG="$(mktemp -d)" && echo '{}' > "$DOCKER_CONFIG/config.json"
tar cf - Wordpress-Plugin/praktiqu-endpoint | docker run --rm -i php:8.4-cli sh -c 'mkdir -p /src && tar xf - -C /src && cd /src/Wordpress-Plugin/praktiqu-endpoint && for f in tests/test-payments-create-order.php tests/test-payments-package-webhook.php tests/test-jobs-package-unpaid.php; do echo "== $f"; php "$f" | tail -3; done'
```

Expected: ketiganya FAIL.
- `writes praktiqu_package_purchase_id` FAIL.
- `a package-only order is a PraktiQU order` → 0.
- `accepts praktiqu_package_unpaid_cancel` → false.

- [ ] **Step 3: Ubah Payments**

Di `includes/class-praktiqu-endpoint-payments.php`:

(a) Di docblock `create_order`, ganti baris `   *   source: 'public'|'session', appointmentId?: string, billId?: string,` dengan:

```php
     *   source: 'public'|'session'|'package', appointmentId?: string, billId?: string,
     *   packagePurchaseId?: string,
```

(b) Sisipkan setelah blok `if (!empty($input['encounterId'])) { ... }`:

```php
        if (!empty($input['packagePurchaseId'])) {
            // Paket sesi (1.10.0): order untuk satu pembelian paket, bukan janji atau tagihan.
            $order->update_meta_data('praktiqu_package_purchase_id', (string) $input['packagePurchaseId']);
        }
```

(c) Ganti badan `is_praktiqu_order`:

```php
        return (bool) ($order->get_meta('praktiqu_appointment_id') || $order->get_meta('praktiqu_bill_id'));
```

dengan:

```php
        // praktiqu_package_purchase_id (1.10.0): tanpa ini webhook pembayaran paket tidak pernah dikirim.
        return (bool) ($order->get_meta('praktiqu_appointment_id')
            || $order->get_meta('praktiqu_bill_id')
            || $order->get_meta('praktiqu_package_purchase_id'));
```

(d) Di `dispatch_payment_webhook`, tambahkan ke array `$payload`, tepat setelah baris `'source' => ...`:

```php
            'packagePurchaseId' => $order->get_meta('praktiqu_package_purchase_id') ?: null,
```

- [ ] **Step 4: Ubah Jobs**

Di `includes/class-praktiqu-endpoint-jobs.php`:

(a) Di docblock kelas, setelah baris `praktiqu_approval_reminder` (dan baris lanjutannya), tambahkan:

```php
 *   - praktiqu_package_unpaid_cancel  — release a session-package purchase nobody paid for (1.10.0)
```

(b) Di `register()`, tambahkan setelah baris `praktiqu_approval_reminder`:

```php
        add_action('praktiqu_package_unpaid_cancel', [$this, 'handle_package_unpaid_cancel'], 10, 1);
```

(c) Di `enqueue()`, tambahkan `'praktiqu_package_unpaid_cancel',` ke `$allowed`, setelah `'praktiqu_approval_reminder',`.

(d) Tambahkan method ini tepat setelah `handle_approval_reminder()`:

```php
    /**
     * Release a session-package purchase that nobody paid for (plugin 1.10.0).
     *
     * PraktiQU schedules it when POST /public/package-purchases creates a pending_payment
     * purchase. Args: [purchaseId (string)]. We only notify PraktiQU; it re-reads the
     * purchase and its payment orders and decides there, so this handler needs no guard.
     */
    public function handle_package_unpaid_cancel(string $purchase_id): void
    {
        $this->jobs_webhook->send('package.unpaid_cancel', [
            'purchaseId' => $purchase_id,
        ]);
    }
```

- [ ] **Step 5: Naikkan versi ke 1.10.0**

- `praktiqu-endpoint.php`: ganti ` * Version:           1.9.1` dengan ` * Version:           1.10.0`, lalu `define('PRAKTIQU_ENDPOINT_VERSION', '1.9.1');` dengan `define('PRAKTIQU_ENDPOINT_VERSION', '1.10.0');`.
- `readme.txt`: ganti `Stable tag: 1.9.1` dengan `Stable tag: 1.10.0`, lalu sisipkan tepat setelah baris `== Changelog ==` (dan baris kosong sesudahnya):

```
= 1.10.0 =
* Session packages: a WooCommerce order for a package purchase carries the meta
  praktiqu_package_purchase_id (from the packagePurchaseId input). is_praktiqu_order()
  recognises it, and the payment webhook payload carries packagePurchaseId. Without
  this, a package payment never reaches PraktiQU and the purchase never activates.
* New job hook praktiqu_package_unpaid_cancel. PraktiQU schedules it when a package
  purchase is created; it calls back with package.unpaid_cancel { purchaseId }, and
  PraktiQU releases the purchase if it is still unpaid.

```

- [ ] **Step 6: Jalankan semua tes plugin yang tersentuh dan lint**

```bash
cd /home/ahmad/projects/nextjs-appointment-praktiqu
export DOCKER_CONFIG="$(mktemp -d)" && echo '{}' > "$DOCKER_CONFIG/config.json"
tar cf - Wordpress-Plugin/praktiqu-endpoint | docker run --rm -i php:8.4-cli sh -c 'mkdir -p /src && tar xf - -C /src && cd /src/Wordpress-Plugin/praktiqu-endpoint && for f in tests/test-payments-create-order.php tests/test-payments-package-webhook.php tests/test-jobs-package-unpaid.php tests/test-jobs-approval-reminder.php tests/test-jobs-webhook.php; do echo "== $f"; php "$f" | tail -1; done && php -l includes/class-praktiqu-endpoint-payments.php && php -l includes/class-praktiqu-endpoint-jobs.php && php -l praktiqu-endpoint.php'
```

Expected:
- setiap berkas tes diakhiri `ALL PASS`;
- ketiga `php -l` menjawab `No syntax errors detected`.

- [ ] **Step 7: Commit**

```bash
git add Wordpress-Plugin/praktiqu-endpoint
git commit -m "feat(plugin): 1.10.0 — order dan webhook paket sesi, hook batal-tak-dibayar paket

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 13: OpenAPI dan gerbang akhir

**Files:**
- Modify:
  - `src/services/packages/public-validation.ts` (skema jawaban)
  - `scripts/generate-openapi.ts`
  - `docs/api/openapi.yaml` (regenerasi)

**Interfaces:**
- Consumes: semua rute Task 4, 6, 8, 9, 11.
- Produces: path OpenAPI untuk:
  - `/api/v1/public/professionals/{id}/packages`
  - `/api/v1/public/packages/{id}/slots`
  - `/api/v1/public/package-purchases*`
  - `/api/v1/internal/package-sessions/reconcile`

- [ ] **Step 1: Skema jawaban**

Tambahkan di akhir `src/services/packages/public-validation.ts`:

```ts
/* ------------------------------------------------------------------ */
/* Jawaban — dibaca scripts/generate-openapi.ts                        */
/* ------------------------------------------------------------------ */

const paymentMethodSchema = z.enum(['xendit', 'paypal', 'card']);
const usdViewSchema = z.object({
  price: z.string(),
  taxes: z.array(z.object({ name: z.string(), amount: z.string() })),
  fee: z.string().nullable(),
  total: z.string(),
});
const daySlotsSchema = z.array(
  z.object({
    date: z.string(),
    slots: z.array(z.object({ date: z.string(), startTime: z.string(), endTime: z.string() })),
  }),
);

export const publicPackageSchema = z.object({
  id: z.string(),
  clinicId: z.number(),
  name: z.string(),
  description: z.string().nullable(),
  price: z.number(),
  priceUsd: z.string().nullable(),
  normalPrice: z.number(),
  savings: z.number(),
  validityDays: z.number().nullable(),
  totalSessions: z.number(),
  items: z.array(z.object({ id: z.string(), serviceId: z.number(), name: z.string(), durationMinutes: z.number(), quantity: z.number() })),
  paymentMethods: z.array(paymentMethodSchema),
  usd: usdViewSchema.nullable(),
});
export const publicPackageListResponseSchema = z.object({ data: z.array(publicPackageSchema) });

export const packageSlotsResponseSchema = z.object({
  data: z.object({ packageItemId: z.string(), lastDate: z.string(), days: daySlotsSchema }),
});
export const linkSlotsResponseSchema = z.object({
  data: z.object({ purchaseItemId: z.string(), lastDate: z.string().nullable(), days: daySlotsSchema }),
});

export const purchaseViewSchema = z.object({
  id: z.string(),
  status: z.enum(['pending_payment', 'active', 'completed', 'expired', 'cancelled']),
  packageName: z.string(),
  professionalName: z.string(),
  clinicId: z.number(),
  currency: z.enum(['IDR', 'USD']),
  price: z.number(),
  priceUsd: z.string().nullable(),
  validityDays: z.number().nullable(),
  purchasedAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
  lastDate: z.string().nullable(),
  canSchedule: z.boolean(),
  cancelCutoffHours: z.number(),
  items: z.array(
    z.object({
      id: z.string(),
      serviceName: z.string(),
      durationMinutes: z.number(),
      quantity: z.number(),
      remaining: z.number(),
      available: z.boolean(),
    }),
  ),
  sessions: z.array(
    z.object({
      appointmentId: z.number(),
      purchaseItemId: z.string(),
      serviceName: z.string(),
      date: z.string().nullable(),
      startTime: z.string().nullable(),
      status: z.enum(['scheduled', 'consumed', 'returned']),
      appointmentStatus: z.enum(['CANCELLED', 'BOOKED', 'PENDING', 'CHECK_OUT', 'CHECK_IN']).nullable(),
      approval: z
        .object({
          state: z.string(),
          requestedAt: z.string(),
          decidedAt: z.string().nullable(),
          refundStatus: z.string(),
          isOverdue: z.boolean(),
        })
        .nullable(),
      cancellable: z.boolean(),
    }),
  ),
});
export const purchaseResponseSchema = z.object({ data: purchaseViewSchema });
export const purchaseCreatedResponseSchema = z.object({
  data: purchaseViewSchema.extend({
    paymentToken: z.string(),
    paymentMethods: z.array(paymentMethodSchema),
    usd: usdViewSchema.nullable(),
  }),
});
export const packagePaymentBodySchema = z.object({ token: z.string(), method: paymentMethodSchema.default('xendit') });
export const packagePaymentResponseSchema = z.object({
  data: z.object({ checkoutUrl: z.string(), chargedAmount: z.number(), chargedCurrency: z.string() }),
});
export const packagePaymentStatusResponseSchema = z.object({
  data: z.object({
    status: z.enum(['pending', 'paid', 'failed', 'expired', 'cancelled']),
    expectedAmount: z.number(),
    chargedAmount: z.number(),
    chargedCurrency: z.string(),
    purchaseStatus: z.string(),
    scheduleToken: z.string().nullable(),
    purchase: purchaseViewSchema.nullable(),
  }),
});
export const reconcileResponseSchema = z.object({
  data: z.object({
    checked: z.number(),
    returned: z.number(),
    consumed: z.number(),
    confirmed: z.number(),
    unpaidCancelled: z.number(),
    failed: z.number(),
  }),
});
```

- [ ] **Step 2: Daftarkan path di generator**

Di `scripts/generate-openapi.ts`:

(a) Tambahkan ke `OWNED_PREFIXES`, setelah `'/api/v1/service-packages',`:

```ts
  // Paket sesi fase 2 — milik generator sejak lahir.
  '/api/v1/public/professionals/{id}/packages',
  '/api/v1/public/packages',
  '/api/v1/public/package-purchases',
  '/api/v1/internal/package-sessions',
```

(b) Tambahkan impor setelah impor `../src/services/packages/validation`:

```ts
import {
  createPurchaseSchema,
  linkSessionSchema,
  linkSlotsResponseSchema,
  packagePaymentBodySchema,
  packagePaymentResponseSchema,
  packagePaymentStatusResponseSchema,
  packageSlotsResponseSchema,
  publicPackageListResponseSchema,
  purchaseCreatedResponseSchema,
  purchaseResponseSchema,
  reconcileResponseSchema,
} from '../src/services/packages/public-validation';
```

(c) Tambahkan registrasi ini di bawah registrasi `/api/v1/service-packages/{id}` DELETE:

```ts
const purchaseIdParam = z.string().openapi({ param: { name: 'id', in: 'path' }, example: 'clpembelian000000000000001' });
const scheduleTokenParam = z.string().openapi({ param: { name: 'token', in: 'path' }, example: 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE' });
const rangeQuery = { from: z.string().openapi({ example: '2026-12-10' }), to: z.string().openapi({ example: '2026-12-23' }) };
const json = (schema: z.ZodTypeAny, description: string) => ({ description, content: { 'application/json': { schema } } });

registry.registerPath({
  method: 'get',
  path: '/api/v1/public/professionals/{id}/packages',
  tags: ['public-packages'],
  summary: 'Public session packages of a professional',
  description:
    'Paket aktif dan publik. Paket disembunyikan kalau salah satu layanannya nonaktif atau sudah dihapus. Layanan ' +
    'tidak publik boleh menjadi isi paket. `usd` dan `paymentMethods` dihitung sama seperti layanan (tanpa pajak).',
  request: { params: z.object({ id: clientIdParam }), query: z.object({ clinicId: z.coerce.number().int().positive().optional() }) },
  responses: { 200: json(publicPackageListResponseSchema, 'Packages'), 400: problem, 404: problem },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/public/packages/{id}/slots',
  tags: ['public-packages'],
  summary: 'Bookable slots for one package item, before purchase',
  description: 'Aturan slot sama dengan booking publik, dipotong di `lastDate` (60 hari atau masa berlaku, yang lebih awal). Rentang ≤ 31 hari.',
  request: { params: z.object({ id: purchaseIdParam }), query: z.object({ packageItemId: z.string(), ...rangeQuery }) },
  responses: { 200: json(packageSlotsResponseSchema, 'Slots'), 400: problem, 404: problem },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/public/package-purchases',
  tags: ['public-packages'],
  summary: 'Buy a session package',
  description:
    '`Idempotency-Key` opsional (replay mengembalikan pembelian yang sama, 200). Jadwal opsional per sesi; janji ' +
    'dibuat PENDING dan dilepas kalau tidak dibayar dalam TTL booking publik. 409 `slot_taken`/`booking_too_soon` dan ' +
    '422 `beyond_validity` menyertakan `packageItemId`, `date`, `startTime`.',
  request: {
    headers: z.object({ 'Idempotency-Key': z.string().optional() }),
    body: { content: { 'application/json': { schema: createPurchaseSchema } }, required: true },
  },
  responses: {
    200: json(purchaseCreatedResponseSchema, 'Replayed purchase'),
    201: json(purchaseCreatedResponseSchema, 'Created purchase'),
    404: problem,
    409: problem,
    422: problem,
    429: problem,
    503: problem,
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/public/package-purchases/{id}/payment',
  tags: ['public-packages'],
  summary: 'Open checkout for a package purchase',
  description: 'Satu order WooCommerce, satu baris bernama paket, `source = package`. `token` = token pembayaran dari jawaban pembelian.',
  request: {
    params: z.object({ id: purchaseIdParam }),
    body: { content: { 'application/json': { schema: packagePaymentBodySchema } }, required: true },
  },
  responses: { 201: json(packagePaymentResponseSchema, 'Checkout'), 400: problem, 403: problem, 404: problem, 409: problem, 502: problem, 503: problem },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/public/package-purchases/{id}/payment-status',
  tags: ['public-packages'],
  summary: 'Payment status of a package purchase',
  description: 'Token pembayaran di header `X-Package-Token`. `scheduleToken` hanya terisi setelah pembelian aktif.',
  request: { params: z.object({ id: purchaseIdParam }), headers: z.object({ 'X-Package-Token': z.string() }) },
  responses: { 200: json(packagePaymentStatusResponseSchema, 'Status'), 400: problem, 404: problem },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/public/package-purchases/by-token/{token}',
  tags: ['public-packages'],
  summary: 'A package purchase by its schedule link',
  description: 'Tanpa login. Token tidak dikenal, pembelian batal, atau belum dibayar → 404. expired/completed bisa dibaca.',
  request: { params: z.object({ token: scheduleTokenParam }) },
  responses: { 200: json(purchaseResponseSchema, 'Purchase'), 404: problem, 429: problem },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/public/package-purchases/by-token/{token}/slots',
  tags: ['public-packages'],
  summary: 'Bookable slots for one purchased item',
  request: { params: z.object({ token: scheduleTokenParam }), query: z.object({ purchaseItemId: z.string(), ...rangeQuery }) },
  responses: { 200: json(linkSlotsResponseSchema, 'Slots'), 400: problem, 404: problem, 429: problem },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/public/package-purchases/by-token/{token}/sessions',
  tags: ['public-packages'],
  summary: 'Schedule a session from the package quota',
  description: 'Hanya untuk pembelian `active`. Kuota habis (termasuk dua tab bersamaan) → 409 `quota_exhausted`.',
  request: {
    params: z.object({ token: scheduleTokenParam }),
    body: { content: { 'application/json': { schema: linkSessionSchema } }, required: true },
  },
  responses: { 201: json(purchaseResponseSchema, 'Purchase'), 404: problem, 409: problem, 422: problem, 429: problem, 503: problem },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/public/package-purchases/by-token/{token}/sessions/{appointmentId}/cancel',
  tags: ['public-packages'],
  summary: 'Cancel a package session before the 24-hour cutoff',
  description: 'Sebelum jam mulai − 24 jam: janji dibatalkan dan kuota kembali. Sesudahnya → 409 `past_cancel_cutoff`.',
  request: {
    params: z.object({ token: scheduleTokenParam, appointmentId: z.coerce.number().int().positive().openapi({ param: { name: 'appointmentId', in: 'path' }, example: 950 }) }),
  },
  responses: { 200: json(purchaseResponseSchema, 'Purchase'), 404: problem, 409: problem, 429: problem },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/internal/package-sessions/reconcile',
  tags: ['internal'],
  summary: 'Hourly reconciliation of package session quota (cron)',
  description: 'Header `x-cron-secret` = CRON_SECRET. Tanpa CRON_SECRET → 503 (gagal tertutup).',
  request: { headers: z.object({ 'x-cron-secret': z.string() }) },
  responses: { 200: json(reconcileResponseSchema, 'Summary'), 401: problem, 500: problem, 503: problem },
});
```

Kalau berkas itu sudah mendefinisikan helper bernama `json`, ganti nama helper di atas menjadi `jsonBody` di semua pemakaiannya. Kalau `clientIdParam` tidak cocok dipakai ulang untuk `{id}` psikolog, buat `const professionalIdParam = z.coerce.number().int().positive().openapi({ param: { name: 'id', in: 'path' }, example: 34 });` dan pakai itu.

- [ ] **Step 3: Regenerasi dan periksa**

Run: `npm run openapi && npm run openapi:check && git diff --stat docs/api/openapi.yaml`
Expected:
- `openapi.yaml is up to date`;
- diff hanya menambah path `/api/v1/public/professionals/{id}/packages`, `/api/v1/public/packages/*`, `/api/v1/public/package-purchases*`, dan `/api/v1/internal/package-sessions/*`.

Kalau ada bagian lain yang ikut berubah, hentikan dan laporkan.

- [ ] **Step 4: Gerbang BE lengkap**

Run:

```bash
npx tsc --noEmit && npx vitest run tests/unit tests/services tests/payments tests/public-booking tests/complete-in-progress tests/billing/dashboard.service.test.ts tests/integration/packages tests/integration/approval
```

Expected:
- tsc 0 error;
- semua PASS.

Catat jumlah tes di pesan commit.

- [ ] **Step 5: Commit**

```bash
git add src/services/packages/public-validation.ts scripts/generate-openapi.ts docs/api/openapi.yaml
git commit -m "docs(paket-sesi): kontrak OpenAPI API publik paket dan rekonsiliasi

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Rilis fase 2 (urutan wajib)

1. **SQL fase 2 di produksi** (Hostinger, `ssh praktiqu-hostinger`; matikan Cloudflare WARP dulu): `mysql … < prisma/manual/2026-12-09-paket-sesi-fase-2.sql`, lalu periksa KEDUA kolom, masing-masing harus satu baris:
   - `SHOW COLUMNS FROM booking_idempotency_keys LIKE 'packagePurchaseId';`
   - `SHOW COLUMNS FROM package_purchases LIKE 'confirmationSentAt';`

   Kedua kolom WAJIB ada sebelum build BE fase 2 live (kode membacanya). Klien `mysql` berhenti di galat pertama, jadi kalau skrip dijalankan ulang dan gagal "Duplicate column" pada `ALTER` pertama, `ALTER` sesudahnya TIDAK ikut berjalan. Jangan abaikan galatnya: periksa tiap kolom dengan `SHOW COLUMNS` di atas, lalu jalankan hanya `ALTER` untuk kolom yang belum ada.
2. **Plugin 1.10.0** di WP `api-appointment.praktiqu.com`, lalu periksa versinya di halaman Plugins WP. Plugin harus lebih dulu: tanpa meta paket, webhook pembayaran paket tidak pernah dikirim.
3. **Merge BE** (cabang `feat/paket-sesi-fase-2`), lalu pastikan build Hostinger benar-benar jalan (memori `hostinger-auto-deploy-skipped-merges`). Periksa dengan:
   - `GET /api/v1/public/professionals/34/packages` → 200;
   - `POST /api/v1/internal/package-sessions/reconcile` tanpa header → 401.
4. **Cron per jam** di hPanel, mengikuti pola `schedule-conflict-detection`: `curl -fsS -X POST -H "x-cron-secret: $CRON_SECRET" https://endpoint.praktiqu.com/api/v1/internal/package-sessions/reconcile`.
5. **Merge FE** (rencana `2026-12-08-paket-sesi-fase-2-fe.md`).
6. Tidak perlu feature flag: selama belum ada paket aktif dan publik, halaman booking tidak berubah.
