# Paket Sesi — Fase 3 BE (alat staf, kedaluwarsa, refund) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Staf bisa melihat pembelian paket klien, mengirim ulang tautan, membatalkan pembelian dengan refund yang terhitung, menandai refund selesai, dan menjadwalkan sesi paket dari Janji Manual; rekonsiliasi per jam menjalankan kedaluwarsa, pengingat, dan `completed`; empat tunggakan fase 2 ditutup.

**Architecture:** API staf baru di `/api/v1/package-purchases*` dan `/api/v1/clients/{id}/package-quota`, semuanya `withAuth` dengan cakupan `readScopeFor` (sama dengan layanan) dan terdaftar di OWNER_ROUTES. Logikanya di `src/services/packages/staff*.ts`, dengan tampilan staf terpisah (`staff-view.ts`) dan aturan murni di `refund.ts`/`policy.ts`. Semua penulisan yang bersaing memakai kunci baris `package_purchases` (`SELECT … FOR UPDATE`) di transaksi interaktif Prisma yang hanya memakai klien `tx`. Kedaluwarsa, pengingat, dan `completed` menjadi tiga langkah baru di `reconcilePackageSessions` (cron per jam yang sudah ada).

**Tech Stack:** Next.js 15, Prisma 5.22 (MySQL), zod 3.23, vitest. Repo `/home/ahmad/projects/nextjs-appointment-praktiqu`, cabang `feat/paket-sesi-fase-3` (dari `origin/main`, HEAD spec a3dfa6a).

**Spec:** `docs/superpowers/specs/2026-12-18-paket-sesi-fase-3-design.md` (berwenang), yang memperluas `docs/superpowers/specs/2026-12-08-paket-sesi-design.md`. Rencana fase 2 (`docs/superpowers/plans/2026-12-08-paket-sesi-fase-2-be.md`) adalah peta kode yang dipakai di sini.

**Rencana pasangan:** rencana FE fase 3 ditulis HANYA dari bagian "Kontrak API staf" di bawah. Nama field dan kode galat di sana adalah kontrak; jangan diubah tanpa mengubah rencana FE.

## Penyesuaian dari spec

Setiap butir di bawah adalah ambiguitas atau ketidakcocokan dengan kode nyata yang diputuskan di rencana ini.

1. **Path kuota klien** memakai `GET /api/v1/clients/{id}/package-quota`, bukan `/api/v1/patients/{patientId}/...`. Tidak ada namespace `/patients` di API; pasien KiviCare selalu `/clients/{id}` (wp user id), dan `/api/v1/clients` sudah dimiliki generator OpenAPI.
2. **Jumlah refund batal staf** = harga − Σ `amount` sesi `consumed` − Σ `amount` sesi `scheduled` yang jam mulainya **sudah lewat**. Spec §2 butir 3 hanya menyebut `consumed`, tapi butir 5 membiarkan sesi yang sudah mulai untuk diselesaikan rekonsiliasi, dan rekonsiliasi selalu menjadikannya `consumed` (check-out, atau batal setelah batas waktu). Tanpa pengurangan ini refund akan membayar balik sesi yang sudah berlangsung. **Ralat review akhir:** janji yang masih PENDING tidak pernah terkonfirmasi, jadi tidak pernah memakai kuota walau jamnya sudah lewat; ia dibatalkan, `returned`, dan ikut direfund (`sessionUsesQuota` di `refund.ts`). Refund dihitung **di dalam** transaksi berkunci, bersama perubahan status, supaya proses yang mati di tengah tidak meninggalkan pembelian batal tanpa refund.
3. **`refundAmount` selalu diisi saat batal staf, juga 0** (`refundStatus` tetap `NONE` kalau 0). `markRefundOwed` hanya menulis kalau `refundAmount IS NULL`, jadi replay webhook/polling untuk pembelian yang dibatalkan staf tidak pernah menimpanya dengan harga penuh. `applyPaidSideEffectsPackage` juga berhenti lebih awal untuk pembelian yang dibatalkan staf setelah lunas.
4. **Klaim pembayaran (tunggakan §5.1)** bukan baris `payment_orders`: `payment_orders.wcOrderId` adalah `Int NOT NULL @unique`, padahal order WooCommerce baru ada SESUDAH transaksi. Klaimnya berupa baris `booking_idempotency_keys` dengan kunci `paket-bayar:<purchaseId>`, ditulis di bawah kunci baris pembelian, basi setelah 2 menit (pola `IN_PROGRESS_STALE_MS`), dan dilepas setelah order tercatat atau gagal.
5. **Sapuan rekonsiliasi untuk pembelian yang dibatalkan staf.** Sapuan fase 2 membatalkan dan mengembalikan (`returned`) SETIAP sesi `scheduled` milik pembelian `cancelled`. Itu bertentangan dengan spec §2 butir 5 untuk sesi yang sudah mulai saat staf membatalkan. Sapuan kini memperlakukan sesi seperti itu dengan aturan biasa: janji CANCELLED → `settlePackageSession('cancelled')` (lewat batas waktu → `consumed`), CHECK_OUT → `consumed`, BOOKED/CHECK_IN → dibiarkan.
6. **Aturan slot staf.** Tanpa `outsideSchedule`: jam praktik + libur + janji lain + Google (sama dengan sesi paket), TANPA jeda minimum 60 menit booking publik (`isTooSoon` sengaja hanya untuk publik, lihat komentarnya di `booking-policy.ts`); jam mulai cukup di masa depan. Dengan `outsideSchedule`: masa depan dan tidak bentrok dengan janji psikolog (`findConflictingAppointments`). Keduanya ≤ `lastSchedulableDate`. Sesi yang melewati tengah malam ditolak (422 `crosses_midnight`).
7. **Endpoint slot staf baru** `GET /api/v1/package-purchases/{id}/slots`. Pemilih slot Janji Manual di FE membaca slot publik per `serviceId`, yang menyembunyikan layanan tidak publik, padahal layanan khusus paket boleh tidak publik. Endpoint ini memakai pembaca slot paket fase 2 (`packageSlotsForRange`), dipotong di masa berlaku.
8. **Rincian pembelian membawa `refundPreview`**: jumlah yang akan ditandai bila dibatalkan sekarang. Dialog batal di FE (spec §4) butuh angka ini sebelum memanggil `cancel`.
9. **Batal `pending_payment` saat order pembayaran masih hidup**: jalur batal-tak-dibayar menolak menyentuhnya, jadi jawabannya 409 `payment_in_progress`. Kalau pembelian ternyata sudah `active` (lunas di antara baca dan batal), jalur `active` yang dipakai.
10. **410 `payment_token_expired`** berlaku di `payment-status` (spec) DAN di `POST …/payment` (token yang sama).
11. **Pengingat untuk klien tanpa email** ditandai terkirim (dengan peringatan di log) supaya tidak memenuhi batch tiap jam. Kegagalan kirim yang lain tidak ditandai dan dicoba lagi.
12. **Rate limit kirim ulang tautan** dihitung dari baris audit `package_purchase.link_resent` 1 jam terakhir (indeks `(action, occurredAt)`), bukan limiter di memori, karena produksi menjalankan beberapa worker Passenger.
13. **Alasan batal** (`reason`, 3–500 karakter) hanya masuk audit log. Kolom `cancelReason` berisi `'staff'`, sesuai spec.
14. **Janji Manual dari kuota** mengembalikan `appointmentId`, `appointmentToken`, dan rincian pembelian; replay `Idempotency-Key` mengembalikan janji yang sama dengan status 200. Kunci staf diberi awalan `paket-staf:<purchaseId>:`.
15. **Token janji temu untuk nomor register (spec §5b).** `appointmentToken` = `signAppointmentToken(appointmentId)`, token yang sama dengan `data.token` booking publik. Token ini deterministik, jadi respons checkout yang dibangun ulang (replay `Idempotency-Key`) memberi token yang sama tanpa kolom baru. Di checkout ia menempel pada tiap elemen `sessions` (di samping `appointmentId`). Di tautan dan Janji Manual dari kuota, ia muncul di tingkat atas `data`, di samping `appointmentId` janji yang baru dibuat. Supaya register FE punya psikolog dan klien: `PurchaseView` (semua respons publik paket) mendapat `professionalId`, dan respons penjadwalan tautan mendapat `client { name, email }` dari pasien pembelian, hanya untuk server FE. Checkout tidak membawa `client`, karena FE sendiri yang mengirim `clientName`/`clientEmail` di badan checkout.

## Global Constraints

- **Jangan pernah** menjalankan `prisma db push` atau `prisma migrate`. Kolom baru hanya lewat `prisma/manual/2026-12-18-paket-sesi-fase-3.sql`, dan selama implementasi SQL itu hanya diterapkan ke DB **uji** (`wordpress-praktiqu-test` di Docker). Produksi hanya di langkah Rilis.
- Setelah mengubah `prisma/schema.prisma`, jalankan `npx prisma generate`. Klien Prisma yang dibangkitkan dipakai bersama oleh worktree yang berbagi `node_modules`.
- Nama kolom tabel aplikasi camelCase (`refundStatus`, `reminder14SentAt`, …), sama seperti fase 1 dan 2.
- **Status janji KiviCare** selalu lewat konstanta: `APPOINTMENT_STATUS` (`CANCELLED = 0`, `BOOKED = 1`, `PENDING = 2`, `CHECK_OUT = 3`, `CHECK_IN = 4`) dan `SESSION_STATUS` (string). Jangan menulis angka mentah.
- Penulisan status janji paket hanya di `src/services/packages/appointments.ts`, yang terdaftar di `tests/unit/approval/status-writers-invariant.test.ts` (jumlah tulisannya diperbarui di Task 11).
- **Kolom TIME MySQL**: jangan pernah mengikat `Date` Prisma ke kolom TIME (tidak cocok dengan apa pun). Bentrok jadwal lewat `findConflictingAppointments` (string `HH:MM:SS`).
- **Kolase berbeda** antara `package_purchases` dan `payment_orders`: JOIN mentah antar keduanya galat 1267. Selalu dua query.
- **Transaksi interaktif Prisma hanya memakai klien `tx`.** Jangan memanggil `prisma` global, repo lain, atau pembaca WP di dalam callback transaksi: pool produksi bisa sekecil 1 koneksi (`max_user_connections = 5` untuk 4 worker + WordPress), dan query di luar `tx` akan menunggu koneksi yang dipegang transaksi itu sendiri.
- **Batch terbatas dan berurutan**: loop rekonsiliasi paling banyak 100 pembelian per langkah, pembacaan WP per halaman dibatch atau berurutan. Jangan `Promise.all` atas query DB.
- MariaDB produksi mengenal `ADD COLUMN IF NOT EXISTS`; MySQL 8 uji tidak. Berkas SQL memakai bentuk polos.
- Tidak ada INSERT mentah baru (id tabel aplikasi adalah cuid dari Prisma), jadi jebakan `LAST_INSERT_ID` + pool tidak berlaku. Kalau ada yang menambah INSERT mentah, pakai helper bersama `src/lib/last-insert-id.ts`.
- **Uang**: refund dalam mata uang pembelian (IDR rupiah atau USD), dihitung dalam satuan terkecil lewat `toMinor`/`fromMinor`. Di JSON staf, uang adalah string: IDR bulat (`"1500000"`), USD dua desimal (`"23.68"`).
- **Peran**: batal pembelian dan tandai refund selesai hanya `canWrite` (SUPER_ADMIN, CLINIC_ADMIN, termasuk psikolog pemilik klinik di OWNER_ROUTES). Peran lain 403. Pembelian di luar cakupan selalu 404 `purchase_not_found`, bukan 403.
- `LEGACY_PAY_TOKEN_UNTIL = 2027-01-15T00:00:00Z` dan umur token `pt` 7 hari, keduanya di `src/services/packages/policy.ts`.
- Tidak ada rilis plugin dan tidak ada cron/skrip hPanel baru.
- Pesan untuk staf dan klien dalam bahasa Indonesia. Kode galat (`purchase_not_active`, `purchase_not_cancellable`, `refund_not_needed`, `quota_exhausted`, …) adalah kontrak dengan FE.
- **Commit** diakhiri baris `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Push** hanya bila user meminta, dan hanya `git push origin feat/paket-sesi-fase-3:refs/heads/feat/paket-sesi-fase-3`. Jangan `git push` polos.
- Proxy `rtk` merusak `grep -h` dan `diff`: pakai `/bin/grep`, `/usr/bin/diff -u`, atau `rtk proxy <perintah>`.

## Cara menjalankan tes

**BE, tes bermock:**

```bash
cd /home/ahmad/projects/nextjs-appointment-praktiqu && npx vitest run <berkas>
```

Baris stderr tentang MySQL 3306 dari global setup adalah derau lama, bukan kegagalan. Kalau keluaran tampak terfilter oleh proxy `rtk`, pakai `rtk proxy npx vitest run <berkas>`.

**BE, tes integrasi:** butuh MySQL uji di Docker dengan SQL fase 1 dan fase 2 sudah diterapkan. Terapkan SQL fase 3 sekali (Task 1, Step 4):

```bash
docker start praktiqu-mysql
cd /home/ahmad/projects/nextjs-appointment-praktiqu
eval "$(node -e 'const u=new URL(require("fs").readFileSync(".env.test.local","utf8").match(/DATABASE_URL="([^"]+)"/)[1]);console.log("DBU="+JSON.stringify(decodeURIComponent(u.username))+" DBP="+JSON.stringify(decodeURIComponent(u.password)))')"
docker exec -i -e MYSQL_PWD="$DBP" praktiqu-mysql mysql -u"$DBU" wordpress-praktiqu-test < prisma/manual/2026-12-18-paket-sesi-fase-3.sql
```

SQL fase 3 adalah SATU `ALTER` ditambah satu `UPDATE`. Kalau diterapkan untuk kedua kalinya, `ALTER` gagal utuh di "Duplicate column" dan tidak ada yang setengah jalan; `UPDATE` backfill ikut tidak jalan (`mysql` berhenti di galat pertama), tetapi aman diulang terpisah karena syaratnya `refundAmount > 0` dan `refundStatus = 'NONE'`.

**BE, gerbang:** `npx tsc --noEmit` harus 0 error (baseline 0), dan `npm run openapi:check` harus up to date.

## File Map

**Create**
- SQL: `prisma/manual/2026-12-18-paket-sesi-fase-3.sql`
- Aturan murni: `src/services/packages/refund.ts`
- Staf:
  - `src/services/packages/staff-validation.ts` (masukan + skema jawaban)
  - `src/services/packages/staff-view.ts` (baris dan rincian untuk staf)
  - `src/services/packages/staff.service.ts` (daftar, rincian, kirim ulang tautan, refund selesai, kuota klien)
  - `src/services/packages/staff-cancel.service.ts` (batal pembelian)
  - `src/services/packages/staff-sessions.service.ts` (slot dan Janji Manual dari kuota)
- Pengingat: `src/services/packages/reminders.ts`
- Rute:
  - `src/app/api/v1/package-purchases/errors.ts`
  - `src/app/api/v1/package-purchases/route.ts`
  - `src/app/api/v1/package-purchases/[id]/route.ts`
  - `src/app/api/v1/package-purchases/[id]/resend-link/route.ts`
  - `src/app/api/v1/package-purchases/[id]/cancel/route.ts`
  - `src/app/api/v1/package-purchases/[id]/refund-done/route.ts`
  - `src/app/api/v1/package-purchases/[id]/slots/route.ts`
  - `src/app/api/v1/package-purchases/[id]/sessions/route.ts`
  - `src/app/api/v1/clients/[id]/package-quota/route.ts`

**Modify**
- Data: `prisma/schema.prisma`, `src/repositories/package-purchases.repo.ts`, `src/repositories/wp/patients.repo.ts`
- Paket: `src/services/packages/allocation.ts`, `policy.ts`, `errors.ts`, `service.ts` (`export` pada `inScope`), `link.service.ts`, `slots.ts`, `appointments.ts`, `unpaid.ts`, `paid.service.ts`, `emails.ts`, `reconcile.service.ts`, `public-validation.ts`, `purchase.service.ts`
- Token dan pembayaran: `src/lib/public/package-token.ts`, `src/services/payments/payment.service.ts`, `src/app/api/v1/public/package-purchases/[id]/payment/route.ts`, `src/app/api/v1/public/package-purchases/[id]/payment-status/route.ts`
- Auth: `src/lib/auth/owner-routes.ts`
- OpenAPI: `scripts/generate-openapi.ts`, `docs/api/openapi.yaml`

**Tests — Create**
- `tests/helpers/staff-request.ts`
- Unit: `tests/unit/packages/refund.test.ts`, `tests/unit/packages/policy-fase-3.test.ts`, `tests/unit/packages/staff-slots.test.ts`, `tests/unit/packages/staff-contract.test.ts`
- Service bermock: `tests/services/package-purchases-staff.service.test.ts`, `tests/services/package-purchases-cancel.service.test.ts`, `tests/services/package-purchases-sessions.service.test.ts`, `tests/services/packages-reminders.test.ts`
- Rute: `tests/services/package-purchases.routes.test.ts`, `tests/services/package-purchases-actions.routes.test.ts`, `tests/services/package-purchases-sessions.routes.test.ts`
- Integrasi: `tests/integration/packages/fase-3.test.ts`

**Tests — Modify**
- `tests/helpers/id-blocks.ts` (blok 9_480_000)
- `tests/unit/packages/allocation.test.ts`, `tests/unit/packages/package-token.test.ts`, `tests/unit/packages/appointments.test.ts`, `tests/unit/packages/emails.test.ts`
- `tests/unit/approval/status-writers-invariant.test.ts`
- `tests/lib/auth/owner-routes.test.ts`
- `tests/payments/package-payment.test.ts`, `tests/payments/package-routes.test.ts`
- `tests/services/packages-link.service.test.ts`, `tests/services/packages-paid.service.test.ts`, `tests/services/packages-reconcile.test.ts`, `tests/services/packages-purchase.service.test.ts`
- `tests/integration/packages/fase-2.test.ts` (bentuk baris sapuan)

## Kontrak API staf

Semua rute di bawah memakai `Authorization: Bearer <JWT>` dan header `X-Praktiqu-Clinic-Id` seperti rute dasbor lain (admin multi-klinik, mode pemilik). Galat memakai RFC 7807: `{ "type", "title", "status", "code", "detail" }`. Galat 422 `validation_failed`/`invalid_query` membawa `fields: { "<path>": ["pesan"] }`. Galat slot (409/422) membawa juga `purchaseItemId`, `date`, `startTime` di tingkat atas.

**Cakupan**: SUPER_ADMIN semua pembelian; CLINIC_ADMIN dan RECEPTIONIST kliniknya; PROFESSIONAL hanya pembelian miliknya; psikolog pemilik klinik menjadi CLINIC_ADMIN kliniknya di semua rute ini (OWNER_ROUTES); CLIENT tidak melihat apa pun. Pembelian di luar cakupan → 404 `purchase_not_found`. 401 tanpa/dengan token rusak berbentuk `{ "error": "..." }` (dari `withAuth`). 403 bila akun belum terhubung ke WordPress (jawaban `scopeForRequest` yang sudah ada).

### Tipe

```ts
type PurchaseStatus = 'pending_payment' | 'active' | 'completed' | 'expired' | 'cancelled';
type RefundStatus = 'NONE' | 'NEEDED' | 'DONE';
/** Uang dalam mata uang pembelian: IDR bulat ("1500000"), USD dua desimal ("23.68"). */
type Money = string;

type StaffPurchaseItem = {
  id: string;               // purchaseItemId (dipakai Janji Manual dan slot)
  serviceName: string;
  durationMinutes: number;
  quantity: number;
  used: number;             // sesi scheduled + consumed
  remaining: number;        // max(0, quantity − used)
  available: boolean;       // layanannya masih aktif dan milik psikolog/klinik pembelian
};

type StaffPurchaseRow = {
  id: string;
  buyer: { patientId: number; name: string; email: string; mobile: string | null };
  packageId: string;
  packageName: string;
  professional: { id: number; name: string };
  clinic: { id: number; name: string };
  status: PurchaseStatus;
  createdAt: string;            // ISO 8601
  purchasedAt: string | null;
  expiresAt: string | null;     // null = tanpa batas
  cancelledAt: string | null;
  cancelReason: string | null;  // 'unpaid' | 'payment_failed' | 'checkout_failed' | 'staff' | null
  currency: 'IDR' | 'USD';
  price: number;                // rupiah (untuk USD: rupiah yang diturunkan dari kurs saat beli)
  priceUsd: string | null;      // "120.00" untuk pembelian USD
  items: StaffPurchaseItem[];
  totalSessions: number;        // Σ quantity
  remainingSessions: number;    // Σ remaining ("3 dari 4" = remainingSessions dari totalSessions)
  refundStatus: RefundStatus;
  refundAmount: Money | null;
};

type StaffPurchaseSession = {
  appointmentId: number;
  purchaseItemId: string;
  serviceName: string;
  date: string | null;          // YYYY-MM-DD (null kalau janjinya hilang di KiviCare)
  startTime: string | null;     // HH:MM
  appointmentStatus: 'CANCELLED' | 'BOOKED' | 'PENDING' | 'CHECK_OUT' | 'CHECK_IN' | null;
  quotaStatus: 'scheduled' | 'consumed' | 'returned';
  origin: 'checkout' | 'link' | 'staff';
  amount: Money;                // nilai alokasi sesi
  createdAt: string;
  resolvedAt: string | null;
};

type StaffPurchaseDetail = StaffPurchaseRow & {
  sessions: StaffPurchaseSession[];  // urut tanggal+jam naik, tanpa tanggal di akhir
  refund: {
    status: RefundStatus;
    amount: Money | null;
    note: string | null;
    refundedAt: string | null;
    closedBy: { id: number; name: string } | null;  // wp user penutup refund
  };
  refundPreview: Money | null;  // hanya status active: refund yang akan ditandai bila dibatalkan SEKARANG
  lastDate: string | null;      // hanya status active: tanggal terakhir yang boleh dijadwalkan (YYYY-MM-DD)
};

type QuotaPurchase = {
  purchaseId: string;
  packageName: string;
  professional: { id: number; name: string };
  clinicId: number;
  expiresAt: string | null;
  lastDate: string;             // batas tanggal pemilih slot (YYYY-MM-DD)
  items: {
    purchaseItemId: string;
    mappingId: number;
    serviceId: number;          // id katalog layanan saat ini (untuk mengunci pilihan layanan)
    serviceName: string;
    durationMinutes: number;    // durasi sesi mengikuti item
    quantity: number;
    remaining: number;          // selalu > 0
  }[];                          // hanya item tersedia dengan sisa > 0
};

type DaySlots = { date: string; slots: { date: string; startTime: string; endTime: string }[] };
```

### Endpoint

**1. `GET /api/v1/package-purchases`** — daftar Paket Klien.

Query (semua opsional):

| Param | Tipe | Arti |
|---|---|---|
| `doctorId` | int > 0 | Filter psikolog. Diabaikan untuk PROFESSIONAL (selalu dirinya) |
| `status` | `PurchaseStatus` | Filter status |
| `refund` | `needed` | Hanya `refundStatus = NEEDED` |
| `patientId` | int > 0 | Hanya klien ini |
| `q` | string 2–100 | Nama depan/belakang, nama tampilan, atau email klien (LIKE). String kosong diabaikan |
| `page` | int ≥ 1 | Bawaan 1 |
| `perPage` | int 1–50 | Bawaan 50 |

200:

```json
{
  "data": [StaffPurchaseRow],
  "pagination": { "currentPage": 1, "totalPages": 3, "totalItems": 104, "itemsPerPage": 50 }
}
```

Urutan: `createdAt` turun. Galat: 401; 403 (akun tanpa WordPress); 422 `invalid_query` (+`fields`).

**2. `GET /api/v1/package-purchases/{id}`** — rincian.

200: `{ "data": StaffPurchaseDetail }`. Galat: 400 `invalid_purchase_id`; 401; 404 `purchase_not_found`.

**3. `POST /api/v1/package-purchases/{id}/resend-link`** — kirim ulang email konfirmasi dengan **tautan yang sama**. Semua peran staf dalam cakupan. Tanpa badan.

200: `{ "data": { "sentTo": "klien@contoh.id" } }`.

| Status | `code` | Kapan |
|---|---|---|
| 400 | `invalid_purchase_id` | id bukan cuid |
| 404 | `purchase_not_found` | tidak ada / di luar cakupan |
| 409 | `purchase_not_active` | status bukan `active` |
| 422 | `client_has_no_email` | klien tanpa email |
| 429 | `resend_rate_limited` | sudah 3 kali dalam 1 jam untuk pembelian ini; header `Retry-After` (detik) dan field `retryAfter` |
| 502 | `confirmation_email_failed` | pengirim email menolak / gagal |

**4. `POST /api/v1/package-purchases/{id}/cancel`** — batalkan pembelian. Hanya SUPER_ADMIN dan CLINIC_ADMIN.

Badan: `{ "reason": string }` (dipangkas, 3–500 karakter; hanya masuk audit log).

200:

```json
{ "data": StaffPurchaseDetail, "meta": { "failedAppointmentIds": [950] } }
```

`failedAppointmentIds` = janji yang gagal dibatalkan lewat plugin; rekonsiliasi per jam mengulangnya. Pembeliannya tetap `cancelled`.

| Status | `code` | Kapan |
|---|---|---|
| 400 | `invalid_purchase_id` / `invalid_json` | |
| 403 | `forbidden` | PROFESSIONAL, RECEPTIONIST, CLIENT |
| 404 | `purchase_not_found` | |
| 409 | `purchase_not_cancellable` | `expired`, `completed`, `cancelled` (termasuk dibatalkan admin lain barusan) |
| 409 | `payment_in_progress` | `pending_payment` dengan pembayaran yang sedang berjalan |
| 422 | `validation_failed` | `reason` kosong/terlalu pendek/panjang |
| 503 | `purchase_view_failed` | pembelian SUDAH dibatalkan (dan tercatat), tapi rinciannya gagal dimuat: muat ulang halaman, jangan kirim ulang |

Efek: `pending_payment` → `cancelled` (`cancelReason = 'staff'`), janji PENDING dilepas (termasuk yang menunggu persetujuan psikolog), tanpa refund. `active` → `cancelled` (`cancelReason = 'staff'`), sesi yang tidak memakai kuota dibatalkan → `returned`, `refundAmount` = harga − nilai sesi yang memakai kuota (consumed, sudah check-in/check-out, atau sudah mulai dan pernah terkonfirmasi), `refundStatus = NEEDED` bila > 0. Janji yang masih PENDING tidak pernah memakai kuota, apa pun jamnya: dibatalkan dan ikut direfund.

**5. `POST /api/v1/package-purchases/{id}/refund-done`** — tandai refund selesai. Hanya SUPER_ADMIN dan CLINIC_ADMIN.

Badan: `{ "note"?: string | null }` (dipangkas, ≤ 500; kosong = null). Badan kosong boleh.

200: `{ "data": StaffPurchaseDetail }` (dengan `refund.status = "DONE"`, `refund.note`, `refund.refundedAt`, `refund.closedBy`).

| Status | `code` | Kapan |
|---|---|---|
| 403 | `forbidden` | peran lain |
| 404 | `purchase_not_found` | |
| 409 | `refund_not_needed` | `refundStatus` bukan `NEEDED` |
| 422 | `validation_failed` | `note` > 500 |
| 503 | `purchase_view_failed` | refund SUDAH ditandai selesai (dan tercatat), tapi rinciannya gagal dimuat: muat ulang halaman, jangan kirim ulang |

**6. `GET /api/v1/clients/{id}/package-quota`** — kuota paket klien untuk Janji Manual. Semua peran staf; hasil dibatasi cakupan.

200: `{ "data": QuotaPurchase[] }` — pembelian `active`, dengan `lastDate` ≥ hari ini dan minimal satu item tersedia bersisa. Urut `expiresAt` naik (tanpa batas di akhir). Kosong = tidak ada pilihan "Pakai kuota paket". Galat: 400 `invalid_client_id`; 401; 403.

**7. `GET /api/v1/package-purchases/{id}/slots?purchaseItemId=&from=&to=`** — slot dalam jadwal untuk satu item (rentang ≤ 31 hari, `from ≤ to`).

200: `{ "data": { "purchaseItemId": string, "lastDate": string | null, "days": DaySlots[] } }`. `lastDate = null` dan `days = []` kalau pembelian tidak `active` atau layanannya tidak tersedia. Slot berasal dari pembaca slot paket (aturan publik termasuk jeda 60 menit); jam yang lebih dekat dipilih lewat `outsideSchedule`.

Galat: 400 `invalid_purchase_id` / `invalid_item` / `invalid_range`; 404 `purchase_not_found`; 404 `item_not_found`.

**8. `POST /api/v1/package-purchases/{id}/sessions`** — Janji Manual dari kuota. Semua peran staf dalam cakupan. Janji langsung BOOKED, tanpa pembayaran dan tanpa persetujuan psikolog.

Header opsional `Idempotency-Key` (1–128 karakter). Badan:

```json
{ "purchaseItemId": "clpitem...", "date": "2026-12-22", "startTime": "10:00", "outsideSchedule": false, "notes": "Klien minta sesi daring" }
```

`startTime` `HH:MM` (atau `HH:MM:SS`); `outsideSchedule` opsional, bawaan `false`; `notes` opsional, string ≤ 1000 karakter (tidak dipangkas), diteruskan ke catatan janji (`description` janji KiviCare), sama dengan Janji Manual.

201 (200 saat replay `Idempotency-Key`):

```json
{ "data": { "appointmentId": 9512, "appointmentToken": "OTUxMg.Qm9rZW5TaWduYXR1cmVCYXNlNjR1cmxfX19fX19fX18", "purchase": StaffPurchaseDetail } }
```

`appointmentToken: string` = `signAppointmentToken(appointmentId)`, token yang sama dengan `data.token` di `POST /api/v1/public/appointments`. FE menerbitkan nomor register darinya (spec §5b). Replay memberi token yang sama.

| Status | `code` | Kapan |
|---|---|---|
| 400 | `invalid_purchase_id` / `invalid_json` / `invalid_idempotency_key` | |
| 404 | `purchase_not_found` | |
| 409 | `purchase_not_active` | pembelian tidak `active` (termasuk dibatalkan admin di tengah jalan) |
| 409 | `quota_exhausted` | sisa kuota item habis (juga dua staf bersamaan) |
| 409 | `slot_taken` (+slot) | jam tidak ada di jadwal, terisi, Google sibuk, atau bentrok janji |
| 409 | `booking_in_progress` | `Idempotency-Key` yang sama masih berjalan; header `Retry-After: 2` |
| 409 | `upstream_write_rejected` | plugin menolak penulisan, atau janjinya dibatalkan di KiviCare saat dijadwalkan (kuota kembali; muat ulang rincian, lalu jadwalkan lagi) |
| 422 | `validation_failed` | badan tidak sah (termasuk `notes` > 1000), atau `purchaseItemId` bukan milik pembelian |
| 422 | `service_unavailable` | layanan item nonaktif/dihapus/pindah |
| 422 | `beyond_validity` (+slot) | tanggal > `lastDate` |
| 422 | `slot_in_past` (+slot) | jam mulai sudah lewat |
| 422 | `crosses_midnight` (+slot) | sesi melewati tengah malam |
| 422 | `idempotency_key_reused` | kunci dipakai untuk badan lain |
| 503 | `upstream_write_failed` / `upstream_misconfigured` / `service_unavailable` | plugin/DB sementara gagal |
| 503 | `purchase_view_failed` / `session_key_not_recorded` | sesi TERSIMPAN tapi jawaban gagal dibangun: kirim ulang dengan `Idempotency-Key` yang sama |

### Perubahan pada rute yang sudah ada

- `GET /api/v1/public/package-purchases/{id}/payment-status` dan `POST /api/v1/public/package-purchases/{id}/payment`: token `pt` berumur > 7 hari, atau token lama tanpa waktu terbit setelah `2027-01-15T00:00:00Z`, → **410 `payment_token_expired`** dengan `detail` "Tautan ini sudah kedaluwarsa; cek email Anda untuk tautan paket". Halaman kembali FE menampilkan teks itu.
- `POST /api/v1/public/package-purchases/by-token/{token}/sessions/{appointmentId}/cancel`: pembelian `expired`/`completed` → **409 `purchase_not_active`**.
- `POST /api/v1/internal/package-sessions/reconcile`: `data` mendapat angka baru `expired`, `remindersSent`, `completed`, `paymentsChecked`, `paymentsRecovered`, `paymentsStuck`.
- `POST /api/v1/sessions/{id}/reschedule`: sesi paket yang dipindah melewati tanggal terakhir masa berlaku pembeliannya → **422 `beyond_validity`** (kodenya di `title`, seperti galat lain rute ini; `detail` berbahasa Indonesia menyebut tanggal terakhirnya). Batas 60 hari pemesanan publik tidak berlaku. Daftar slot tidak menyaring tanggal ini. Janji non-paket dan pembelian tanpa masa berlaku tidak berubah.
- `POST /api/v1/public/package-purchases/{id}/payment`: dua permintaan bersamaan menghasilkan satu order; yang kalah 409 `payment_already_initiated` (kode lama).
- **`POST /api/v1/public/package-purchases`** (checkout, 201/200 replay): elemen `data.sessions[]` yang berasal dari checkout (sesi awal) mendapat field baru `appointmentToken?: string` di samping `appointmentId` (aditif; field lain tetap). Jadi `PurchaseCreated.sessions` bertipe `(PurchaseView['sessions'][number] & { appointmentToken?: string })[]`. Replay `Idempotency-Key` yang datang setelah sesi lain dijadwalkan lewat tautan atau staf tidak membawa token untuk sesi-sesi itu.
- **`PurchaseView`** (dipakai `GET …/by-token/{token}`, `POST …/by-token/{token}/sessions` dan `…/cancel`, `payment-status`, serta checkout) mendapat `professionalId: number` (= `doctorId` pembelian, wp user id psikolog), di samping `professionalName` (aditif). Register FE memakainya supaya muncul di daftar unggah hasil psikolog.
- **`POST /api/v1/public/package-purchases/by-token/{token}/sessions`** (201): tanpa header, `data` = `PurchaseView` (bentuk fase 2 plus `professionalId`). Dengan header **`X-Praktiqu-Register: 1`**, `data` = `PurchaseView & { appointmentId: number; appointmentToken: string; client: { name: string; email: string } }`, tiga field di tingkat atas untuk janji yang baru dijadwalkan. `client` = nama tampilan dan email pasien pembelian (string kosong bila tidak ada). Hanya server FE yang mengirim header itu, dari `PaketApi::jadwalkan`, dan **FE tidak boleh meneruskan ketiga field itu ke peramban**. Header ini ada karena FE fase 2 meneruskan seluruh `data` ke peramban: tanpa gerbang ini, di antara rilis BE dan FE siapa pun pemegang tautan menerima nama, email, dan token janji. BE tidak punya daftar header CORS, jadi tidak ada yang perlu didaftarkan.
- Checkout tidak mendapat `client`: FE server sudah memegang `clientName`/`clientEmail` dari badan permintaannya sendiri.
- Ketiga token (checkout, tautan, Janji Manual dari kuota) = `signAppointmentToken(appointmentId)`, sama dengan `data.token` booking publik. FE menerbitkan nomor register per token (spec §5b); nomornya tidak ditampilkan di layar paket.

---

### Task 1: SQL fase 3, model Prisma, dan `markRefundOwed` yang mengisi NEEDED

**Files:**
- Create: `prisma/manual/2026-12-18-paket-sesi-fase-3.sql`
- Modify: `prisma/schema.prisma` (model `PackagePurchase`)
- Modify: `src/repositories/package-purchases.repo.ts` (konstanta refund, `markRefundOwed`)
- Modify: `tests/helpers/id-blocks.ts`
- Create: `tests/integration/packages/fase-3.test.ts`

**Interfaces:**
- Consumes: `insertPurchase`, `PurchaseRow` (fase 2).
- Produces:
  - Kolom Prisma `PackagePurchase.refundStatus: string` (bawaan `'NONE'`), `refundNote: string | null`, `refundedAt: Date | null`, `refundClosedBy: bigint | null`, `reminder14SentAt: Date | null`, `reminder3SentAt: Date | null`.
  - `PURCHASE_REFUND_STATUS = { NONE, NEEDED, DONE }` dan `type PurchaseRefundStatus` dari `@/repositories/package-purchases.repo`.
  - `markRefundOwed(id, amount)` kini juga menulis `refundStatus = 'NEEDED'`.
  - Berkas `tests/integration/packages/fase-3.test.ts` dengan helper `wipe()`, `purchase(items?, over?)`, `seedWpPatient(id, name, email)`, konstanta `BASE`, `END`, `D`, `C`, `PATIENT`. Task 2, 5, 6, 8, dan 12 menambah `describe` ke berkas ini.

- [ ] **Step 1: Daftarkan blok id**

Di `tests/helpers/id-blocks.ts`, tambahkan baris ini setelah baris `[9_470_000, 'repositories/wp-specializations.repo.test.ts', …]`:

```ts
  [9_480_000, 'integration/packages/fase-3.test.ts', 'service_packages, package_purchases (by doctorId), payment_orders (by wcOrderId), booking_idempotency_keys (paket-bayar:/paket-staf: per pembelian), kc_appointments (by doctor_id), wp_users, wp_usermeta'],
```

- [ ] **Step 2: Tulis tes integrasi yang gagal**

Buat `tests/integration/packages/fase-3.test.ts`:

```ts
// tests/integration/packages/fase-3.test.ts
/**
 * Paket sesi fase 3 di MySQL uji: SQL fase 3 dan backfill, penanda refund, alokasi tanpa selisih,
 * klaim pembayaran bersamaan, daftar staf beserta cakupannya, pembatalan staf yang berbarengan
 * dengan penjadwalan, dan kueri kandidat rekonsiliasi. Bagian-bagiannya ditambahkan Task 1, 2,
 * 5, 6, 8, dan 12.
 *
 * Spec: docs/superpowers/specs/2026-12-18-paket-sesi-fase-3-design.md §1, §3, §5, §6, §7
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { assertTestDb } from '../../billing/fixtures';
import { idBlock } from '../../helpers/id-blocks';
import { insertPurchase, markRefundOwed, type PurchaseRow } from '@/repositories/package-purchases.repo';

const { BASE, END } = idBlock('integration/packages/fase-3.test.ts');
const D = BigInt(BASE + 1);
const C = BigInt(BASE + 2);
const PATIENT = BigInt(BASE + 20);

async function wipe() {
  assertTestDb();
  const ids = (
    await prisma.packagePurchase.findMany({ where: { doctorId: { gte: BigInt(BASE), lt: BigInt(END) } }, select: { id: true } })
  ).map((p) => p.id);
  for (const id of ids) {
    await prisma.bookingIdempotencyKey.deleteMany({ where: { key: { startsWith: `paket-bayar:${id}` } } });
    await prisma.bookingIdempotencyKey.deleteMany({ where: { key: { startsWith: `paket-staf:${id}:` } } });
  }
  await prisma.$executeRawUnsafe('DELETE FROM wp_kc_appointments WHERE doctor_id >= ? AND doctor_id < ?', BASE, END);
  await prisma.paymentOrder.deleteMany({ where: { wcOrderId: { gte: BASE, lt: END } } });
  await prisma.packagePurchase.deleteMany({ where: { doctorId: { gte: BigInt(BASE), lt: BigInt(END) } } });
  await prisma.servicePackage.deleteMany({ where: { doctorId: { gte: BigInt(BASE), lt: BigInt(END) } } });
  await prisma.kcUserMeta.deleteMany({ where: { userId: { gte: BigInt(BASE), lt: BigInt(END) } } });
  await prisma.kcUser.deleteMany({ where: { id: { gte: BigInt(BASE), lt: BigInt(END) } } });
}

let packageId = '';

beforeAll(async () => {
  await wipe();
  const pkg = await prisma.servicePackage.create({
    data: { doctorId: D, clinicId: C, name: 'Paket Uji Fase 3', description: null, price: 1500000, priceUsd: null, validityDays: 90, createdBy: 'paket-uji-3' },
  });
  packageId = pkg.id;
});
afterAll(wipe);

type ItemSeed = { quantity: number; allocatedAmount: string; allocatedLast: string };

async function purchase(
  items: ItemSeed[] = [{ quantity: 2, allocatedAmount: '750000', allocatedLast: '750000' }],
  over: { doctorId?: bigint; clinicId?: bigint; patientId?: bigint } = {},
): Promise<PurchaseRow> {
  return insertPurchase(
    {
      packageId,
      patientId: over.patientId ?? PATIENT,
      doctorId: over.doctorId ?? D,
      clinicId: over.clinicId ?? C,
      packageName: 'Paket Uji Fase 3',
      price: 1500000,
      priceUsd: null,
      currency: 'IDR',
      validityDays: 90,
    },
    items.map((it, i) => ({
      mappingId: BigInt(BASE + 100 + i),
      serviceId: BigInt(BASE + 200 + i),
      serviceName: `Layanan ${i}`,
      durationMinutes: 60,
      quantity: it.quantity,
      normalPrice: new Prisma.Decimal(it.allocatedAmount),
      allocatedAmount: new Prisma.Decimal(it.allocatedAmount),
      allocatedLast: new Prisma.Decimal(it.allocatedLast),
      sortOrder: i,
    })),
  );
}

/** Klien WP dengan kapabilitas kiviCare_patient (dibaca findPatientsByIds / findPatientIdsMatching). */
async function seedWpPatient(id: number, name: string, email: string) {
  await prisma.kcUser.create({
    data: { id: BigInt(id), userLogin: `paket3-${id}`, userEmail: email, displayName: name, userRegistered: new Date() },
  });
  await prisma.kcUserMeta.createMany({
    data: [
      { userId: BigInt(id), metaKey: 'wp_capabilities', metaValue: 'a:1:{s:16:"kiviCare_patient";b:1;}' },
      { userId: BigInt(id), metaKey: 'first_name', metaValue: name.split(' ')[0] },
      { userId: BigInt(id), metaKey: 'last_name', metaValue: name.split(' ').slice(1).join(' ') },
    ],
  });
}

describe('SQL fase 3', () => {
  it('enam kolom baru di package_purchases dengan tipe yang benar', async () => {
    const cols = await prisma.$queryRawUnsafe<Array<{ COLUMN_NAME: string; COLUMN_TYPE: string; IS_NULLABLE: string; COLUMN_DEFAULT: string | null }>>(
      `SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'package_purchases'
          AND COLUMN_NAME IN ('refundStatus','refundNote','refundedAt','refundClosedBy','reminder14SentAt','reminder3SentAt')`,
    );
    const by = Object.fromEntries(cols.map((c) => [c.COLUMN_NAME, c]));
    expect(Object.keys(by).sort()).toEqual(['refundClosedBy', 'refundNote', 'refundStatus', 'refundedAt', 'reminder14SentAt', 'reminder3SentAt']);
    expect(by.refundStatus).toMatchObject({ COLUMN_TYPE: 'varchar(10)', IS_NULLABLE: 'NO', COLUMN_DEFAULT: 'NONE' });
    expect(by.refundNote).toMatchObject({ COLUMN_TYPE: 'varchar(500)', IS_NULLABLE: 'YES' });
    expect(by.refundedAt).toMatchObject({ COLUMN_TYPE: 'datetime(3)', IS_NULLABLE: 'YES' });
    expect(by.refundClosedBy.COLUMN_TYPE).toMatch(/^bigint(\(20\))? unsigned$/);
    expect(by.refundClosedBy.IS_NULLABLE).toBe('YES');
    expect(by.reminder14SentAt).toMatchObject({ COLUMN_TYPE: 'datetime(3)', IS_NULLABLE: 'YES' });
    expect(by.reminder3SentAt).toMatchObject({ COLUMN_TYPE: 'datetime(3)', IS_NULLABLE: 'YES' });
  });

  it('indeks refundStatus ada', async () => {
    const idx = await prisma.$queryRawUnsafe<Array<{ INDEX_NAME: string }>>(
      `SELECT INDEX_NAME FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'package_purchases' AND INDEX_NAME = 'package_purchases_refundStatus_idx'`,
    );
    expect(idx.length).toBeGreaterThan(0);
  });

  it('backfill: refundAmount terisi dan refundStatus NONE → NEEDED; yang lain tidak berubah', async () => {
    const owed = await purchase();
    await prisma.packagePurchase.update({
      where: { id: owed.id },
      data: { status: 'cancelled', refundAmount: new Prisma.Decimal(1500000), refundStatus: 'NONE' },
    });
    const clean = await purchase();
    const backfill = readFileSync(resolve(process.cwd(), 'prisma/manual/2026-12-18-paket-sesi-fase-3.sql'), 'utf8')
      .split('\n')
      .find((l) => l.startsWith('UPDATE'));
    expect(backfill).toBeDefined();
    await prisma.$executeRawUnsafe(backfill!.replace(/;\s*$/, ''));
    expect((await prisma.packagePurchase.findUniqueOrThrow({ where: { id: owed.id } })).refundStatus).toBe('NEEDED');
    expect((await prisma.packagePurchase.findUniqueOrThrow({ where: { id: clean.id } })).refundStatus).toBe('NONE');
  });
});

describe('markRefundOwed (fase 3)', () => {
  it('mengisi refundAmount dan refundStatus NEEDED, sekali saja', async () => {
    const p = await purchase();
    expect(await markRefundOwed(p.id, new Prisma.Decimal(1500000))).toBe(true);
    expect(await markRefundOwed(p.id, new Prisma.Decimal(1))).toBe(false);
    const row = await prisma.packagePurchase.findUniqueOrThrow({ where: { id: p.id } });
    expect(row.refundAmount?.toFixed(0)).toBe('1500000');
    expect(row.refundStatus).toBe('NEEDED');
  });
});
```

- [ ] **Step 3: Jalankan tes untuk memastikan gagal**

Run: `npx vitest run tests/integration/packages/fase-3.test.ts tests/unit/test-id-blocks.test.ts`
Expected:
- `test-id-blocks` PASS (blok terdaftar dan diklaim berkas);
- `fase-3` FAIL: `Object.keys(by)` kosong (kolom belum ada) dan `Unknown argument refundStatus` dari Prisma.

- [ ] **Step 4: Tulis SQL dan terapkan ke DB uji**

Buat `prisma/manual/2026-12-18-paket-sesi-fase-3.sql`:

```sql
-- Paket sesi fase 3 (spec docs/superpowers/specs/2026-12-18-paket-sesi-fase-3-design.md §1).
-- Refund pembelian (status, catatan, waktu, penutup) dan penanda pengingat masa berlaku.
--
-- Terapkan manual per lingkungan, SEBELUM backend fase 3 live. Prisma membaca semua kolom model,
-- jadi BE fase 3 tanpa kolom ini menggagalkan SETIAP query pembelian paket:
--   mysql -u <user> -p <database> < prisma/manual/2026-12-18-paket-sesi-fase-3.sql
--
-- Satu ALTER untuk semua kolom: kalau dijalankan ulang, ia gagal utuh di "Duplicate column" dan
-- tidak ada yang setengah jalan. MariaDB produksi boleh memakai ADD COLUMN IF NOT EXISTS dan
-- ADD INDEX IF NOT EXISTS; MySQL 8 uji tidak mengenalnya.

ALTER TABLE `package_purchases`
  ADD COLUMN `refundStatus` varchar(10) NOT NULL DEFAULT 'NONE',
  ADD COLUMN `refundNote` varchar(500) NULL,
  ADD COLUMN `refundedAt` datetime(3) NULL,
  ADD COLUMN `refundClosedBy` bigint unsigned NULL,
  ADD COLUMN `reminder14SentAt` datetime(3) NULL,
  ADD COLUMN `reminder3SentAt` datetime(3) NULL,
  ADD INDEX `package_purchases_refundStatus_idx` (`refundStatus`);

-- Backfill: refund yang ditandai fase 2 (uang masuk setelah pembelian batal) menjadi NEEDED.
UPDATE package_purchases SET refundStatus = 'NEEDED' WHERE refundAmount > 0 AND refundStatus = 'NONE';
```

Terapkan ke DB uji (lihat "Cara menjalankan tes"):

```bash
docker start praktiqu-mysql
cd /home/ahmad/projects/nextjs-appointment-praktiqu
eval "$(node -e 'const u=new URL(require("fs").readFileSync(".env.test.local","utf8").match(/DATABASE_URL="([^"]+)"/)[1]);console.log("DBU="+JSON.stringify(decodeURIComponent(u.username))+" DBP="+JSON.stringify(decodeURIComponent(u.password)))')"
docker exec -i -e MYSQL_PWD="$DBP" praktiqu-mysql mysql -u"$DBU" wordpress-praktiqu-test < prisma/manual/2026-12-18-paket-sesi-fase-3.sql
```

Expected: tanpa keluaran, kode keluar 0.

- [ ] **Step 5: Tambahkan kolom ke model Prisma dan bangkitkan klien**

Di `prisma/schema.prisma`, model `PackagePurchase`, ganti:

```prisma
  refundAmount      Decimal?  @db.Decimal(12, 2)
  confirmationSentAt DateTime?
```

dengan:

```prisma
  refundAmount      Decimal?  @db.Decimal(12, 2)
  confirmationSentAt DateTime?
  /// Fase 3: NONE | NEEDED | DONE. NEEDED diisi markRefundOwed (dibayar setelah batal) dan batal staf.
  refundStatus      String    @default("NONE") @db.VarChar(10)
  /// Catatan admin saat menandai refund selesai.
  refundNote        String?   @db.VarChar(500)
  refundedAt        DateTime?
  /// wp user id admin yang menandai refund selesai.
  refundClosedBy    BigInt?   @db.UnsignedBigInt
  /// Pengingat masa berlaku H-14 / H-3 terkirim (diisi SETELAH kirim berhasil).
  reminder14SentAt  DateTime?
  reminder3SentAt   DateTime?
```

dan ganti:

```prisma
  @@index([status, expiresAt])
  @@map("package_purchases")
```

dengan:

```prisma
  @@index([status, expiresAt])
  @@index([refundStatus])
  @@map("package_purchases")
```

Run: `npx prisma generate`
Expected: `Generated Prisma Client`.

- [ ] **Step 6: `markRefundOwed` mengisi NEEDED**

Di `src/repositories/package-purchases.repo.ts`, tambahkan setelah `export type SessionOrigin = …;`:

```ts
export const PURCHASE_REFUND_STATUS = { NONE: 'NONE', NEEDED: 'NEEDED', DONE: 'DONE' } as const;
export type PurchaseRefundStatus = (typeof PURCHASE_REFUND_STATUS)[keyof typeof PURCHASE_REFUND_STATUS];
```

Ganti fungsi `markRefundOwed` seluruhnya dengan:

```ts
/**
 * Refund ditandai sekali: replay webhook tidak menimpa atau menyurati lagi. Fase 3: refundAmount dan
 * refundStatus NEEDED ditulis bersama (spec 2026-12-18 §1). Batal staf selalu mengisi refundAmount
 * (juga 0), jadi pembelian yang dibatalkan staf tidak pernah tertimpa harga penuh di sini.
 */
export async function markRefundOwed(id: string, amount: Prisma.Decimal): Promise<boolean> {
  const { count } = await prisma.packagePurchase.updateMany({
    where: { id, refundAmount: null },
    data: { refundAmount: amount, refundStatus: PURCHASE_REFUND_STATUS.NEEDED },
  });
  return count === 1;
}
```

- [ ] **Step 7: Jalankan tes untuk memastikan lolos**

Run: `npx vitest run tests/integration/packages/fase-3.test.ts tests/integration/packages/fase-2.test.ts tests/services/packages-paid.service.test.ts && npx tsc --noEmit`
Expected: semua PASS; tsc 0 error.

- [ ] **Step 8: Commit**

```bash
git add prisma/manual/2026-12-18-paket-sesi-fase-3.sql prisma/schema.prisma src/repositories/package-purchases.repo.ts tests/helpers/id-blocks.ts tests/integration/packages/fase-3.test.ts
git commit -m "feat(paket-sesi): kolom refund dan pengingat fase 3, markRefundOwed menandai NEEDED

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Alokasi tanpa selisih pembulatan (tunggakan §5.2)

**Files:**
- Modify: `src/services/packages/allocation.ts` (`sessionAmount`)
- Modify: `src/repositories/package-purchases.repo.ts` (`recordSession`)
- Modify: `tests/unit/packages/allocation.test.ts`
- Modify: `tests/integration/packages/fase-3.test.ts`

**Interfaces:**
- Consumes: `allocate(totalMinor, items)` (fase 2), `recordSession`, `resolveSession`.
- Produces: `sessionAmount(item: { quantity: number; allocatedAmount: Prisma.Decimal; allocatedLast: Prisma.Decimal }, isLastItem: boolean, liveAmounts: Prisma.Decimal[]): Prisma.Decimal` — `liveAmounts` = nilai sesi item ini yang TIDAK `returned`, SEBELUM sesi baru masuk. Satu-satunya pemanggil: `recordSession`.

Bug fase 2: `sessionAmount(item, isLast, usedAfterInsert)` memberi `allocatedLast` kepada setiap sesi yang menjadi sesi hidup ke-`quantity`. Kalau sesi biasa dikembalikan sementara penanggung sisa masih hidup, sesi berikutnya juga mendapat `allocatedLast`, dan jumlah sesi hidup melebihi harga paket.

- [ ] **Step 1: Tulis tes yang gagal**

Di `tests/unit/packages/allocation.test.ts`, ganti seluruh blok `describe('sessionAmount', …)` dengan:

```ts
describe('sessionAmount', () => {
  const item = { quantity: 3, allocatedAmount: new Prisma.Decimal(404761), allocatedLast: new Prisma.Decimal(404764) };
  const biasa = (n: number) => Array.from({ length: n }, () => new Prisma.Decimal(404761));

  it('sesi hidup ke-quantity dari item terakhir menanggung sisa pembulatan', () => {
    expect(sessionAmount(item, true, biasa(2)).toFixed(0)).toBe('404764');
    expect(sessionAmount(item, true, biasa(1)).toFixed(0)).toBe('404761');
  });

  it('item yang bukan terakhir selalu allocatedAmount', () => {
    expect(sessionAmount(item, false, biasa(2)).toFixed(0)).toBe('404761');
  });

  it('sisa pembulatan tidak diberikan dua kali: penanggungnya masih hidup', () => {
    // A (biasa), B (biasa), C (penanggung sisa) terjadwal; A dikembalikan; D dijadwalkan.
    const hidup = [new Prisma.Decimal(404761), new Prisma.Decimal(404764)];
    expect(sessionAmount(item, true, hidup).toFixed(0)).toBe('404761');
  });
});

/** PRNG kecil yang bisa diulang (mulberry32): kegagalan selalu bisa direproduksi dari seed-nya. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('sessionAmount — properti (spec 2026-12-18 §5.2)', () => {
  it('500 pembelian acak × 80 langkah jadwal/kembali/pakai: Σ sesi hidup ≤ harga, dan = harga saat kuota penuh', () => {
    for (let seed = 1; seed <= 500; seed++) {
      const r = rng(seed);
      const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
      const n = int(1, 4);
      const inputs = Array.from({ length: n }, () => ({ quantity: int(1, 5), normalMinor: int(0, 3) * 150_000 + int(0, 99_999) }));
      const total = int(1, 5_000_000);
      const alloc = allocate(total, inputs);
      const items = inputs.map((it, i) => ({
        quantity: it.quantity,
        allocatedAmount: new Prisma.Decimal(alloc[i].allocatedMinor),
        allocatedLast: new Prisma.Decimal(alloc[i].allocatedLastMinor),
      }));
      type S = { item: number; amount: Prisma.Decimal; status: 'scheduled' | 'consumed' | 'returned' };
      const sessions: S[] = [];
      const live = (i: number) => sessions.filter((s) => s.item === i && s.status !== 'returned');
      const sum = () =>
        sessions.filter((s) => s.status !== 'returned').reduce((acc, s) => acc.add(s.amount), new Prisma.Decimal(0));
      const schedule = (i: number) =>
        sessions.push({ item: i, status: 'scheduled', amount: sessionAmount(items[i], i === n - 1, live(i).map((s) => s.amount)) });

      for (let step = 0; step < 80; step++) {
        const op = r();
        if (op < 0.55) {
          const i = int(0, n - 1);
          if (live(i).length < items[i].quantity) schedule(i);
        } else {
          const open = sessions.filter((s) => s.status === 'scheduled');
          if (open.length > 0) open[int(0, open.length - 1)].status = op < 0.8 ? 'returned' : 'consumed';
        }
        expect(sum().lte(total), `seed ${seed}, langkah ${step}`).toBe(true);
      }
      for (let i = 0; i < n; i++) while (live(i).length < items[i].quantity) schedule(i);
      expect(sum().toNumber(), `seed ${seed}: kuota penuh`).toBe(total);
    }
  });
});
```

Pastikan impor di atas berkas memuat `allocate` (sudah: `import { allocate, fromMinor, purchasePricing, sessionAmount, toMinor, type PricingMapping } from '@/services/packages/allocation';`).

Di `tests/integration/packages/fase-3.test.ts`, ganti baris impor repo dengan:

```ts
import { insertPurchase, markRefundOwed, recordSession, resolveSession, type PurchaseRow } from '@/repositories/package-purchases.repo';
```

lalu tambahkan di akhir berkas:

```ts
describe('alokasi tanpa selisih (recordSession, spec 2026-12-18 §5.2)', () => {
  it('penanggung sisa yang masih hidup tidak digandakan setelah sesi lain dikembalikan', async () => {
    const p = await purchase([{ quantity: 2, allocatedAmount: '749999', allocatedLast: '750001' }]);
    const item = p.items[0].id;
    const rec = (appointmentId: number) =>
      recordSession({ purchaseItemId: item, appointmentId, origin: 'link', openStatuses: ['pending_payment'] });
    const a = await rec(BASE + 31);
    const b = await rec(BASE + 32);
    if (!a.ok || !b.ok) throw new Error('setup gagal');
    expect([a.session.amount.toFixed(0), b.session.amount.toFixed(0)]).toEqual(['749999', '750001']);
    await resolveSession(a.session.id, 'returned', new Date());
    const c = await rec(BASE + 33);
    expect(c.ok && c.session.amount.toFixed(0)).toBe('749999');
    const live = await prisma.packagePurchaseSession.findMany({ where: { purchaseItemId: item, status: { not: 'returned' } } });
    expect(live.reduce((s, x) => s.add(x.amount), new Prisma.Decimal(0)).toFixed(0)).toBe('1500000');
  });
});
```

- [ ] **Step 2: Jalankan tes untuk memastikan gagal**

Run: `npx vitest run tests/unit/packages/allocation.test.ts tests/integration/packages/fase-3.test.ts`
Expected:
- unit FAIL: argumen ketiga kini array (`biasa(2)` dibandingkan dengan `item.quantity` sebagai angka → nilai salah) dan properti gagal di seed pertama yang mengembalikan sesi biasa;
- integrasi FAIL: `c` bernilai `'750001'`.

- [ ] **Step 3: Perbaiki `sessionAmount`**

Di `src/services/packages/allocation.ts`, ganti fungsi `sessionAmount` beserta komentarnya dengan:

```ts
/**
 * Nilai sesi yang baru dicatat (spec 2026-12-18 §5.2). `liveAmounts` = nilai sesi item ini yang TIDAK
 * returned, sebelum sesi ini masuk. Sisa pembulatan (`allocatedLast`) hanya untuk sesi hidup ke-quantity
 * dari item terakhir, dan hanya kalau belum ada sesi hidup lain yang menanggungnya — misalnya ketika
 * sesi biasa dikembalikan sementara penanggung sisa masih terjadwal. Dengan begitu Σ sesi hidup satu
 * pembelian tidak pernah melebihi harga paket, dan sama persis dengannya saat kuota penuh.
 */
export function sessionAmount(
  item: { quantity: number; allocatedAmount: Prisma.Decimal; allocatedLast: Prisma.Decimal },
  isLastItem: boolean,
  liveAmounts: Prisma.Decimal[],
): Prisma.Decimal {
  if (!isLastItem || liveAmounts.length + 1 !== item.quantity) return item.allocatedAmount;
  if (item.allocatedLast.equals(item.allocatedAmount)) return item.allocatedAmount;
  return liveAmounts.some((a) => a.equals(item.allocatedLast)) ? item.allocatedAmount : item.allocatedLast;
}
```

- [ ] **Step 4: `recordSession` meneruskan nilai sesi hidup**

Di `src/repositories/package-purchases.repo.ts`, fungsi `recordSession`, ganti:

```ts
      const item = await tx.packagePurchaseItem.findUniqueOrThrow({ where: { id: input.purchaseItemId } });
      const used = await tx.packagePurchaseSession.count({
        where: {
          purchaseItemId: item.id,
          status: { in: [SESSION_QUOTA_STATUS.SCHEDULED, SESSION_QUOTA_STATUS.CONSUMED] },
        },
      });
      if (used >= item.quantity) return { ok: false, reason: 'quota_exhausted' } as const;
```

dengan:

```ts
      const item = await tx.packagePurchaseItem.findUniqueOrThrow({ where: { id: input.purchaseItemId } });
      // Sesi yang memakai kuota beserta nilainya: sessionAmount perlu tahu apakah penanggung sisa
      // pembulatan masih hidup.
      const live = await tx.packagePurchaseSession.findMany({
        where: {
          purchaseItemId: item.id,
          status: { in: [SESSION_QUOTA_STATUS.SCHEDULED, SESSION_QUOTA_STATUS.CONSUMED] },
        },
        select: { amount: true },
      });
      if (live.length >= item.quantity) return { ok: false, reason: 'quota_exhausted' } as const;
```

dan ganti:

```ts
          amount: sessionAmount(item, last?.id === item.id, used + 1),
```

dengan:

```ts
          amount: sessionAmount(item, last?.id === item.id, live.map((s) => s.amount)),
```

- [ ] **Step 5: Jalankan tes untuk memastikan lolos**

Run: `npx vitest run tests/unit/packages/allocation.test.ts tests/integration/packages/fase-3.test.ts tests/integration/packages/fase-2.test.ts && npx tsc --noEmit`
Expected: semua PASS (termasuk tes fase 2 "nilai sesi: sesi terakhir item terakhir menanggung sisa pembulatan"); tsc 0 error.

- [ ] **Step 6: Commit**

```bash
git add src/services/packages/allocation.ts src/repositories/package-purchases.repo.ts tests/unit/packages/allocation.test.ts tests/integration/packages/fase-3.test.ts
git commit -m "fix(paket-sesi): sisa pembulatan alokasi tidak pernah diberikan dua kali

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Aturan murni — refund batal staf, pengingat, dan `completed`

**Files:**
- Create: `src/services/packages/refund.ts`
- Modify: `src/services/packages/policy.ts`
- Create: `tests/unit/packages/refund.test.ts`
- Create: `tests/unit/packages/policy-fase-3.test.ts`

**Interfaces:**
- Consumes: `toMinor`, `fromMinor`, `PurchaseCurrency` dari `allocation.ts`; `minutesUntil` dari `@/services/booking/booking-policy`.
- Produces (dipakai Task 6, 8, 12):
  - `refund.ts`:
    - `type StartRow = { slotDate: string | null; startTime: string | null; timezone: string }`
    - `purchaseCurrency(p: { currency: string; priceUsd: Prisma.Decimal | null }): PurchaseCurrency`
    - `sessionStarted(row: StartRow | undefined, now: Date): boolean`
    - `keptAmounts(p: RefundPurchase, rows: Map<number, StartRow>, now: Date): Prisma.Decimal[]`
    - `refundAmountFor(p: { currency: string; price: number; priceUsd: Prisma.Decimal | null }, kept: Prisma.Decimal[]): Prisma.Decimal`
    - `moneyString(amount: Prisma.Decimal | null, currency: PurchaseCurrency): string | null`
  - `policy.ts`:
    - `type ReminderKind = 'h14' | 'h3'`, `REMINDER_LEAD_DAYS: Record<ReminderKind, number>`, `type ReminderPlan = { send: ReminderKind; mark: ReminderKind[] }`
    - `reminderPlan(p: { expiresAt: Date | null; reminder14SentAt: Date | null; reminder3SentAt: Date | null }, remaining: number, now: Date): ReminderPlan | null`
    - `remainingSessions(items: QuotaItem[]): number`, `isFullyConsumed(items: QuotaItem[]): boolean`, dengan `type QuotaItem = { quantity: number; sessions: Array<{ status: string }> }`

- [ ] **Step 1: Tulis tes refund yang gagal**

Buat `tests/unit/packages/refund.test.ts`:

```ts
/**
 * Refund batal staf (spec 2026-12-18 §2): harga − nilai sesi yang memakai kuota. Sesi consumed dan
 * sesi scheduled yang sudah mulai dihitung terpakai; sesi yang belum mulai dan sesi returned tidak.
 */
import { describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import { keptAmounts, moneyString, purchaseCurrency, refundAmountFor, sessionStarted } from '@/services/packages/refund';

const NOW = new Date('2026-12-18T03:00:00Z'); // 10:00 WIB
const d = (v: string) => new Prisma.Decimal(v);
const ses = (appointmentId: number, status: string, amount: string) => ({ appointmentId: BigInt(appointmentId), status, amount: d(amount) });
const row = (slotDate: string | null, startTime: string | null) => ({ slotDate, startTime, timezone: 'Asia/Jakarta' });

describe('sessionStarted', () => {
  it('tepat pada jam mulai atau sesudahnya: sudah mulai; semenit sebelumnya: belum', () => {
    expect(sessionStarted(row('2026-12-18', '10:00:00'), NOW)).toBe(true);
    expect(sessionStarted(row('2026-12-17', '15:00:00'), NOW)).toBe(true);
    expect(sessionStarted(row('2026-12-18', '10:01:00'), NOW)).toBe(false);
  });
  it('tanpa janji, tanggal, atau jam: belum mulai', () => {
    expect(sessionStarted(undefined, NOW)).toBe(false);
    expect(sessionStarted(row(null, '10:00:00'), NOW)).toBe(false);
    expect(sessionStarted(row('2026-12-18', null), NOW)).toBe(false);
  });
});

describe('refund IDR', () => {
  const p = {
    currency: 'IDR', price: 1_500_000, priceUsd: null,
    items: [{ sessions: [ses(901, 'consumed', '375000'), ses(902, 'scheduled', '375000'), ses(903, 'scheduled', '375000'), ses(904, 'returned', '375000')] }],
  };
  const rows = new Map([
    [902, row('2026-12-17', '09:00:00')], // sudah lewat, belum check-out
    [903, row('2026-12-22', '10:00:00')], // akan datang
  ]);

  it('consumed dan sesi yang sudah mulai dihitung terpakai; yang akan datang dan returned tidak', () => {
    const kept = keptAmounts(p, rows, NOW);
    expect(kept.map((k) => k.toFixed(0))).toEqual(['375000', '375000']);
    expect(refundAmountFor(p, kept).toFixed(0)).toBe('750000');
  });

  it('tanpa sesi terpakai: harga penuh; tidak pernah negatif', () => {
    expect(refundAmountFor(p, []).toFixed(0)).toBe('1500000');
    expect(refundAmountFor(p, [d('2000000')]).toFixed(0)).toBe('0');
  });
});

describe('refund USD (dalam sen, mata uang pembelian)', () => {
  const p = { currency: 'USD', price: 1_600_000, priceUsd: d('100.00'), items: [] };
  it('100.00 − 33.33 = 66.67', () => {
    expect(purchaseCurrency(p)).toBe('USD');
    expect(refundAmountFor(p, [d('33.33')]).toFixed(2)).toBe('66.67');
  });
  it('USD tanpa priceUsd diperlakukan rupiah', () => {
    expect(purchaseCurrency({ currency: 'USD', priceUsd: null })).toBe('IDR');
  });
});

describe('moneyString', () => {
  it('IDR bulat, USD dua desimal, null tetap null', () => {
    expect(moneyString(d('1500000'), 'IDR')).toBe('1500000');
    expect(moneyString(d('23.6'), 'USD')).toBe('23.60');
    expect(moneyString(null, 'IDR')).toBeNull();
  });
});
```

- [ ] **Step 2: Tulis tes aturan pengingat dan selesai yang gagal**

Buat `tests/unit/packages/policy-fase-3.test.ts`:

```ts
/**
 * Pengingat masa berlaku (H-14, H-3) dan aturan completed. Spec 2026-12-18 §3.
 */
import { describe, expect, it } from 'vitest';
import { isFullyConsumed, reminderPlan, remainingSessions } from '@/services/packages/policy';

const NOW = new Date('2026-12-18T03:00:00Z');
const DAY = 86_400_000;
const at = (days: number) => new Date(NOW.getTime() + days * DAY);
const p = (expiresAt: Date | null, h14: Date | null = null, h3: Date | null = null) => ({
  expiresAt,
  reminder14SentAt: h14,
  reminder3SentAt: h3,
});

describe('reminderPlan', () => {
  it('tanpa masa berlaku, tanpa sisa kuota, atau sudah lewat: tidak ada', () => {
    expect(reminderPlan(p(null), 3, NOW)).toBeNull();
    expect(reminderPlan(p(at(10)), 0, NOW)).toBeNull();
    expect(reminderPlan(p(at(-1)), 3, NOW)).toBeNull();
  });
  it('lebih dari 14 hari: belum', () => {
    expect(reminderPlan(p(at(20)), 3, NOW)).toBeNull();
  });
  it('tepat 14 hari: H-14 saja', () => {
    expect(reminderPlan(p(at(14)), 3, NOW)).toEqual({ send: 'h14', mark: ['h14'] });
  });
  it('H-14 sudah terkirim, masih 10 hari: tidak ada', () => {
    expect(reminderPlan(p(at(10), NOW), 3, NOW)).toBeNull();
  });
  it('keduanya jatuh tempo bersamaan: hanya H-3 dikirim, keduanya ditandai', () => {
    expect(reminderPlan(p(at(2)), 1, NOW)).toEqual({ send: 'h3', mark: ['h14', 'h3'] });
  });
  it('H-14 sudah, 3 hari tersisa: H-3 saja', () => {
    expect(reminderPlan(p(at(3), at(-11)), 1, NOW)).toEqual({ send: 'h3', mark: ['h3'] });
  });
  it('keduanya sudah: tidak ada', () => {
    expect(reminderPlan(p(at(1), at(-13), at(-2)), 1, NOW)).toBeNull();
  });
});

describe('remainingSessions dan isFullyConsumed', () => {
  const item = (quantity: number, statuses: string[]) => ({ quantity, sessions: statuses.map((status) => ({ status })) });
  it('sisa = Σ max(0, quantity − sesi tidak returned)', () => {
    expect(remainingSessions([item(4, ['consumed', 'scheduled', 'returned']), item(1, [])])).toBe(3);
  });
  it('completed hanya bila setiap item punya consumed sebanyak quantity', () => {
    expect(isFullyConsumed([item(2, ['consumed', 'consumed']), item(1, ['consumed'])])).toBe(true);
    expect(isFullyConsumed([item(2, ['consumed', 'scheduled'])])).toBe(false);
    expect(isFullyConsumed([item(1, ['returned', 'consumed'])])).toBe(true);
    expect(isFullyConsumed([])).toBe(false);
  });
});
```

- [ ] **Step 3: Jalankan tes untuk memastikan gagal**

Run: `npx vitest run tests/unit/packages/refund.test.ts tests/unit/packages/policy-fase-3.test.ts`
Expected: FAIL — `Cannot find module '@/services/packages/refund'` dan `reminderPlan is not a function`.

- [ ] **Step 4: Tulis `refund.ts`**

Buat `src/services/packages/refund.ts`:

```ts
// src/services/packages/refund.ts
/**
 * Refund pembatalan staf (spec 2026-12-18 §2). Murni.
 *
 * refundAmount = harga − nilai sesi yang memakai kuota: sesi consumed, ditambah sesi scheduled yang
 * jam mulainya sudah lewat (sedang berlangsung atau belum di-check-out). Yang kedua dibiarkan oleh
 * pembatalan dan selalu diselesaikan rekonsiliasi menjadi consumed, jadi tidak ikut dikembalikan.
 * Dihitung dalam satuan terkecil (rupiah atau sen), dalam mata uang pembelian.
 */
import { Prisma } from '@prisma/client';
import { DEFAULT_TIMEZONE } from '@/lib/time';
import type { SessionQuotaStatus } from '@/repositories/package-purchases.repo';
import { minutesUntil } from '@/services/booking/booking-policy';
import { fromMinor, toMinor, type PurchaseCurrency } from './allocation';

const CONSUMED: SessionQuotaStatus = 'consumed';
const SCHEDULED: SessionQuotaStatus = 'scheduled';

export type StartRow = { slotDate: string | null; startTime: string | null; timezone: string };

type RefundPurchase = {
  currency: string;
  price: number;
  priceUsd: Prisma.Decimal | null;
  items: Array<{ sessions: Array<{ appointmentId: bigint; status: string; amount: Prisma.Decimal }> }>;
};

export function purchaseCurrency(p: { currency: string; priceUsd: Prisma.Decimal | null }): PurchaseCurrency {
  return p.currency === 'USD' && p.priceUsd !== null ? 'USD' : 'IDR';
}

/** Jam mulai janji sudah lewat (atau tepat sekarang), di zona janji. Tanpa tanggal/jam → belum. */
export function sessionStarted(row: StartRow | undefined, now: Date): boolean {
  if (!row?.slotDate || !row.startTime) return false;
  return minutesUntil(row.slotDate, row.startTime, now, row.timezone || DEFAULT_TIMEZONE) <= 0;
}

/** Nilai sesi yang tetap terpakai walau pembelian dibatalkan sekarang. `rows` dikunci appointmentId. */
export function keptAmounts(p: RefundPurchase, rows: Map<number, StartRow>, now: Date): Prisma.Decimal[] {
  return p.items
    .flatMap((i) => i.sessions)
    .filter(
      (s) => s.status === CONSUMED || (s.status === SCHEDULED && sessionStarted(rows.get(Number(s.appointmentId)), now)),
    )
    .map((s) => s.amount);
}

export function refundAmountFor(
  p: { currency: string; price: number; priceUsd: Prisma.Decimal | null },
  kept: Prisma.Decimal[],
): Prisma.Decimal {
  const currency = purchaseCurrency(p);
  const total = currency === 'USD' ? toMinor(p.priceUsd!, 'USD') : p.price;
  const used = kept.reduce((sum, a) => sum + toMinor(a, currency), 0);
  return fromMinor(Math.max(0, total - used), currency);
}

/** Uang di JSON staf: IDR bulat, USD dua desimal. */
export function moneyString(amount: Prisma.Decimal | null, currency: PurchaseCurrency): string | null {
  return amount === null ? null : amount.toFixed(currency === 'USD' ? 2 : 0);
}
```

- [ ] **Step 5: Tambahkan aturan pengingat dan selesai ke `policy.ts`**

Di `src/services/packages/policy.ts`, tambahkan impor tipe setelah impor yang ada:

```ts
import type { SessionQuotaStatus } from '@/repositories/package-purchases.repo';
```

lalu tambahkan di akhir berkas:

```ts
/* ------------------------------------------------------------------ */
/* Fase 3 (spec 2026-12-18 §3): pengingat masa berlaku dan completed   */
/* ------------------------------------------------------------------ */

export type ReminderKind = 'h14' | 'h3';
export const REMINDER_LEAD_DAYS: Record<ReminderKind, number> = { h14: 14, h3: 3 };
export type ReminderPlan = { send: ReminderKind; mark: ReminderKind[] };

const DAY_MS = 86_400_000;
const RETURNED: SessionQuotaStatus = 'returned';
const CONSUMED: SessionQuotaStatus = 'consumed';

/**
 * Pengingat yang jatuh tempo, atau null. Hanya untuk pembelian bermasa berlaku yang belum lewat dan
 * masih bersisa kuota. Kalau H-14 dan H-3 jatuh tempo bersamaan (masa berlaku pendek, atau H-14 belum
 * pernah terkirim), hanya H-3 yang dikirim dan keduanya ditandai.
 */
export function reminderPlan(
  p: { expiresAt: Date | null; reminder14SentAt: Date | null; reminder3SentAt: Date | null },
  remaining: number,
  now: Date,
): ReminderPlan | null {
  if (p.expiresAt === null || remaining <= 0) return null;
  const left = p.expiresAt.getTime() - now.getTime();
  if (left <= 0) return null;
  const due3 = p.reminder3SentAt === null && left <= REMINDER_LEAD_DAYS.h3 * DAY_MS;
  const due14 = p.reminder14SentAt === null && left <= REMINDER_LEAD_DAYS.h14 * DAY_MS;
  if (due3) return { send: 'h3', mark: p.reminder14SentAt === null ? ['h14', 'h3'] : ['h3'] };
  if (due14) return { send: 'h14', mark: ['h14'] };
  return null;
}

type QuotaItem = { quantity: number; sessions: Array<{ status: string }> };

/** Sisa kuota seluruh pembelian: Σ max(0, quantity − sesi yang tidak returned). */
export function remainingSessions(items: QuotaItem[]): number {
  return items.reduce(
    (n, i) => n + Math.max(0, i.quantity - i.sessions.filter((s) => s.status !== RETURNED).length),
    0,
  );
}

/** Setiap item punya sesi consumed sebanyak quantity-nya → pembelian completed. */
export function isFullyConsumed(items: QuotaItem[]): boolean {
  return items.length > 0 && items.every((i) => i.sessions.filter((s) => s.status === CONSUMED).length >= i.quantity);
}
```

- [ ] **Step 6: Jalankan tes untuk memastikan lolos**

Run: `npx vitest run tests/unit/packages && npx tsc --noEmit`
Expected: semua PASS; tsc 0 error.

- [ ] **Step 7: Commit**

```bash
git add src/services/packages/refund.ts src/services/packages/policy.ts tests/unit/packages/refund.test.ts tests/unit/packages/policy-fase-3.test.ts
git commit -m "feat(paket-sesi): aturan refund batal staf, pengingat H-14/H-3, dan completed

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Umur token `pt` dan batal tautan pada pembelian tidak aktif (tunggakan §5.3, §5.4)

**Files:**
- Modify: `src/lib/public/package-token.ts`
- Modify: `src/services/packages/policy.ts`
- Modify: `src/app/api/v1/public/package-purchases/[id]/payment-status/route.ts`
- Modify: `src/app/api/v1/public/package-purchases/[id]/payment/route.ts`
- Modify: `src/services/packages/link.service.ts` (`cancelFromLink`)
- Modify: `tests/unit/packages/package-token.test.ts`, `tests/unit/packages/policy-fase-3.test.ts`, `tests/payments/package-routes.test.ts`, `tests/payments/package-payment.test.ts`, `tests/services/packages-link.service.test.ts`

**Interfaces:**
- Consumes: `signAppointmentToken`, `verifyAppointmentToken`.
- Produces:
  - `signPackagePaymentToken(purchaseId: string, issuedAt?: Date): string` (format baru `pkg:<id>:<detik Unix>`).
  - `readPackagePaymentToken(token: string): { purchaseId: string; issuedAt: Date | null } | null` — `issuedAt` null untuk token lama.
  - `verifyPackagePaymentToken(token)` tetap `string | null` (tanpa memeriksa umur).
  - `policy.ts`: `PAY_TOKEN_MAX_AGE_MS = 7 hari`, `LEGACY_PAY_TOKEN_UNTIL = new Date('2027-01-15T00:00:00Z')`, `isPayTokenExpired(issuedAt: Date | null, now: Date): boolean`.

- [ ] **Step 1: Tulis tes yang gagal**

Di `tests/unit/packages/package-token.test.ts`, ganti blok impor `@/lib/public/package-token` dengan:

```ts
import {
  SCHEDULE_TOKEN_RE,
  hashScheduleToken,
  readPackagePaymentToken,
  scheduleTokenFor,
  signPackagePaymentToken,
  verifyPackagePaymentToken,
} from '@/lib/public/package-token';
```

dan tambahkan di akhir berkas:

```ts
describe('token pembayaran paket — waktu terbit (fase 3)', () => {
  const ID = 'clpaket0000000000000000001';
  it('membawa waktu terbit dalam detik', () => {
    const t = signPackagePaymentToken(ID, new Date('2026-12-18T03:00:00.900Z'));
    expect(readPackagePaymentToken(t)).toEqual({ purchaseId: ID, issuedAt: new Date('2026-12-18T03:00:00Z') });
    expect(verifyPackagePaymentToken(t)).toBe(ID);
  });
  it('token lama (sebelum fase 3) terbaca tanpa waktu terbit', () => {
    expect(readPackagePaymentToken(signAppointmentToken(`pkg:${ID}`))).toEqual({ purchaseId: ID, issuedAt: null });
  });
  it('waktu terbit bukan angka, atau bagian tambahan: ditolak', () => {
    expect(readPackagePaymentToken(signAppointmentToken(`pkg:${ID}:abc`))).toBeNull();
    expect(readPackagePaymentToken(signAppointmentToken(`pkg:${ID}:1:2`))).toBeNull();
  });
});
```

Di `tests/unit/packages/policy-fase-3.test.ts`, ganti baris impor policy dengan:

```ts
import { LEGACY_PAY_TOKEN_UNTIL, isFullyConsumed, isPayTokenExpired, reminderPlan, remainingSessions } from '@/services/packages/policy';
```

dan tambahkan di akhir berkas:

```ts
describe('isPayTokenExpired (spec 2026-12-18 §5.3)', () => {
  it('lebih tua dari 7 hari: kedaluwarsa; tepat 7 hari: belum', () => {
    expect(isPayTokenExpired(new Date(NOW.getTime() - 7 * DAY - 1000), NOW)).toBe(true);
    expect(isPayTokenExpired(new Date(NOW.getTime() - 7 * DAY), NOW)).toBe(false);
  });
  it('token lama tanpa waktu terbit: berlaku sampai LEGACY_PAY_TOKEN_UNTIL', () => {
    expect(LEGACY_PAY_TOKEN_UNTIL.toISOString()).toBe('2027-01-15T00:00:00.000Z');
    expect(isPayTokenExpired(null, new Date('2027-01-14T23:59:59Z'))).toBe(false);
    expect(isPayTokenExpired(null, new Date('2027-01-15T00:00:00Z'))).toBe(true);
  });
});
```

Di `tests/payments/package-routes.test.ts`, ganti baris `import { beforeEach, describe, expect, it, vi } from 'vitest';` dengan:

```ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signAppointmentToken } from '@/lib/public/appointment-token';
```

dan tambahkan di akhir berkas:

```ts
describe('umur token pt (spec 2026-12-18 §5.3)', () => {
  const DAY = 86_400_000;
  afterEach(() => vi.useRealTimers());

  it('lebih tua dari 7 hari: 410 payment_token_expired di payment-status dan payment', async () => {
    const old = signPackagePaymentToken(A, new Date(Date.now() - 8 * DAY));
    const s = await get(A, old);
    expect(s.status).toBe(410);
    const body = JSON.stringify(await s.json());
    expect(body).toContain('payment_token_expired');
    expect(body).toContain('Tautan ini sudah kedaluwarsa; cek email Anda untuk tautan paket');
    expect((await post(A, { token: old })).status).toBe(410);
    expect(svc.checkPackagePaymentStatus).not.toHaveBeenCalled();
    expect(svc.initiatePackagePayment).not.toHaveBeenCalled();
  });

  it('6 hari: masih diterima', async () => {
    m(svc.checkPackagePaymentStatus).mockResolvedValue({ status: 'pending' });
    expect((await get(A, signPackagePaymentToken(A, new Date(Date.now() - 6 * DAY)))).status).toBe(200);
  });

  it('token lama tanpa waktu terbit: diterima sebelum 2027-01-15, 410 sesudahnya', async () => {
    const legacy = signAppointmentToken(`pkg:${A}`);
    m(svc.checkPackagePaymentStatus).mockResolvedValue({ status: 'pending' });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-14T23:59:59Z'));
    expect((await get(A, legacy)).status).toBe(200);
    vi.setSystemTime(new Date('2027-01-15T00:00:00Z'));
    expect((await get(A, legacy)).status).toBe(410);
  });
});
```

Di `tests/services/packages-link.service.test.ts`, tambahkan di akhir berkas:

```ts
describe('cancelFromLink — fase 3: hanya pembelian active (spec 2026-12-18 §5.4)', () => {
  it.each(['expired', 'completed'])('%s: 409 purchase_not_active, janji tidak disentuh', async (status) => {
    repo.findPurchaseByTokenHash.mockResolvedValueOnce(purchase({ status }, [{ id: 's1', appointmentId: 950n, status: 'scheduled' }]));
    await expect(cancelFromLink(TOKEN, 950, NOW)).rejects.toMatchObject({ code: 'purchase_not_active' });
    expect(appts.cancelPackageAppointment).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Jalankan tes untuk memastikan gagal**

Run: `npx vitest run tests/unit/packages/package-token.test.ts tests/unit/packages/policy-fase-3.test.ts tests/payments/package-routes.test.ts tests/services/packages-link.service.test.ts`
Expected: FAIL — `readPackagePaymentToken is not a function`, `isPayTokenExpired is not a function`, status 200 alih-alih 410, dan `cancelFromLink` membatalkan janji pada pembelian `expired`.

- [ ] **Step 3: Token dengan waktu terbit**

Di `src/lib/public/package-token.ts`, ganti dua fungsi token pembayaran (`signPackagePaymentToken` dan `verifyPackagePaymentToken`) dengan:

```ts
export type PackagePaymentToken = { purchaseId: string; issuedAt: Date | null };

/**
 * Token pembayaran `pt` dengan waktu terbit (detik Unix): `pkg:<id>:<detik>`. Umurnya diputuskan
 * isPayTokenExpired (policy.ts), bukan di sini.
 */
export function signPackagePaymentToken(purchaseId: string, issuedAt: Date = new Date()): string {
  return signAppointmentToken(`${PAY_PREFIX}${purchaseId}:${Math.floor(issuedAt.getTime() / 1000)}`);
}

/** Isi token pembayaran. issuedAt null = token lama (terbit sebelum fase 3) tanpa waktu terbit. */
export function readPackagePaymentToken(token: string): PackagePaymentToken | null {
  const raw = verifyAppointmentToken(token);
  if (!raw || !raw.startsWith(PAY_PREFIX)) return null;
  const [id, ts, ...rest] = raw.slice(PAY_PREFIX.length).split(':');
  if (rest.length > 0 || !PURCHASE_ID_RE.test(id)) return null;
  if (ts === undefined) return { purchaseId: id, issuedAt: null };
  if (!/^\d{1,12}$/.test(ts)) return null;
  return { purchaseId: id, issuedAt: new Date(Number(ts) * 1000) };
}

/** Id pembelian dari token sah, tanpa memeriksa umur. */
export function verifyPackagePaymentToken(token: string): string | null {
  return readPackagePaymentToken(token)?.purchaseId ?? null;
}
```

Di `src/services/packages/policy.ts`, tambahkan di akhir berkas:

```ts
/* ------------------------------------------------------------------ */
/* Umur token pembayaran `pt` (spec 2026-12-18 §5.3)                   */
/* ------------------------------------------------------------------ */

export const PAY_TOKEN_MAX_AGE_MS = 7 * 86_400_000;
/** Token lama tanpa waktu terbit (terbit sebelum fase 3) diterima sampai saat ini, lalu ditolak. */
export const LEGACY_PAY_TOKEN_UNTIL = new Date('2027-01-15T00:00:00Z');

export function isPayTokenExpired(issuedAt: Date | null, now: Date): boolean {
  if (issuedAt === null) return now.getTime() >= LEGACY_PAY_TOKEN_UNTIL.getTime();
  return now.getTime() - issuedAt.getTime() > PAY_TOKEN_MAX_AGE_MS;
}
```

- [ ] **Step 4: Rute menolak token kedaluwarsa dengan 410**

Ganti isi `src/app/api/v1/public/package-purchases/[id]/payment-status/route.ts` dengan:

```ts
// src/app/api/v1/public/package-purchases/[id]/payment-status/route.ts
/**
 * GET /api/v1/public/package-purchases/{id}/payment-status, header X-Package-Token.
 * Pola checkPublicPaymentStatus: redirect browser bukan bukti bayar, jadi FE menanyakan ini.
 * Token di header, bukan query, supaya tidak tercatat di log URL. Token berumur > 7 hari, atau
 * token lama tanpa waktu terbit sesudah LEGACY_PAY_TOKEN_UNTIL → 410 payment_token_expired.
 */
import { NextRequest, NextResponse } from 'next/server';
import { readPackagePaymentToken } from '@/lib/public/package-token';
import { badRequest, gone, notFound } from '@/lib/problem-details';
import { findPurchase } from '@/repositories/package-purchases.repo';
import { isPayTokenExpired } from '@/services/packages/policy';
import { purchaseView } from '@/services/packages/view';
import { UnknownOrderError, checkPackagePaymentStatus } from '@/services/payments/payment.service';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const token = readPackagePaymentToken(req.headers.get('x-package-token') ?? '');
  if (!token || token.purchaseId !== params.id) {
    const p = badRequest('invalid_token', 'Token pembayaran paket tidak sah');
    return NextResponse.json(p, { status: p.status });
  }
  if (isPayTokenExpired(token.issuedAt, new Date())) {
    const p = gone('payment_token_expired', 'Tautan ini sudah kedaluwarsa; cek email Anda untuk tautan paket');
    return NextResponse.json(p, { status: p.status });
  }
  const purchaseId = token.purchaseId;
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

Di `src/app/api/v1/public/package-purchases/[id]/payment/route.ts`:

(a) Ganti impor:

```ts
import { verifyPackagePaymentToken } from '@/lib/public/package-token';
import { badRequest, conflict, notFound } from '@/lib/problem-details';
```

dengan:

```ts
import { readPackagePaymentToken } from '@/lib/public/package-token';
import { badRequest, conflict, gone, notFound } from '@/lib/problem-details';
import { isPayTokenExpired } from '@/services/packages/policy';
```

(b) Ganti:

```ts
  const purchaseId = verifyPackagePaymentToken(parsed.data.token);
  if (!purchaseId || purchaseId !== params.id) {
    const p = badRequest('invalid_token', 'Token pembayaran paket tidak sah');
    return NextResponse.json(p, { status: p.status });
  }
```

dengan:

```ts
  const token = readPackagePaymentToken(parsed.data.token);
  if (!token || token.purchaseId !== params.id) {
    const p = badRequest('invalid_token', 'Token pembayaran paket tidak sah');
    return NextResponse.json(p, { status: p.status });
  }
  if (isPayTokenExpired(token.issuedAt, new Date())) {
    const p = gone('payment_token_expired', 'Tautan ini sudah kedaluwarsa; cek email Anda untuk tautan paket');
    return NextResponse.json(p, { status: p.status });
  }
  const purchaseId = token.purchaseId;
```

- [ ] **Step 5: Tes pembayaran tidak lagi membandingkan token yang bergantung waktu**

Di `tests/payments/package-payment.test.ts`:

(a) Ganti `import { scheduleTokenFor, signPackagePaymentToken } from '@/lib/public/package-token';` dengan:

```ts
import { scheduleTokenFor, verifyPackagePaymentToken } from '@/lib/public/package-token';
```

(b) Di tes `'Xendit: satu baris bernama paket tanpa pajak, source package, kembali ke /book/paket'`, ganti:

```ts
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
```

dengan:

```ts
    const res = await initiatePackagePayment(PUR, 'xendit');
    expect(wp.createWcOrder).toHaveBeenCalledWith(expect.objectContaining({
      source: 'package',
      packagePurchaseId: PUR,
      customerEmail: 'ada@contoh.test',
      items: [{ name: 'Paket Terapi 4 Sesi', price: 1_500_000 }],
      taxes: [],
      method: 'xendit',
    }));
    // Token membawa waktu terbit, jadi dibaca balik, bukan dibandingkan dengan token yang ditandatangani ulang.
    const arg = wp.createWcOrder.mock.calls[0][0] as { returnUrl: string; cancelUrl: string };
    const pt = new URL(arg.returnUrl).searchParams.get('pt')!;
    expect(arg.returnUrl).toBe(`https://fe.test/book/paket/success?pt=${pt}`);
    expect(arg.cancelUrl).toBe(`https://fe.test/book/paket/cancel?pt=${pt}`);
    expect(verifyPackagePaymentToken(pt)).toBe(PUR);
```

Kalau `signPackagePaymentToken` masih dipakai di tempat lain di berkas itu, biarkan impornya juga ada (`/bin/grep -n signPackagePaymentToken tests/payments/package-payment.test.ts`).

- [ ] **Step 6: Batal lewat tautan hanya untuk pembelian `active`**

Di `src/services/packages/link.service.ts`, fungsi `cancelFromLink`, ganti:

```ts
  const p = await purchaseForToken(token);
  if (!p) throw PURCHASE_NOT_FOUND;
  const session = p.items.flatMap((i) => i.sessions).find((s) => Number(s.appointmentId) === appointmentId);
```

dengan:

```ts
  const p = await purchaseForToken(token);
  if (!p) throw PURCHASE_NOT_FOUND;
  // expired/completed: tidak ada sesi masa depan di sana; aturannya dirapikan (spec 2026-12-18 §5.4).
  if (p.status !== PURCHASE_STATUS.ACTIVE) throw NOT_ACTIVE;
  const session = p.items.flatMap((i) => i.sessions).find((s) => Number(s.appointmentId) === appointmentId);
```

- [ ] **Step 7: Jalankan tes untuk memastikan lolos**

Run: `npx vitest run tests/unit/packages tests/payments tests/services/packages-link.service.test.ts tests/services/packages-purchase.service.test.ts && npx tsc --noEmit`
Expected: semua PASS; tsc 0 error.

- [ ] **Step 8: Commit**

```bash
git add src/lib/public/package-token.ts src/services/packages/policy.ts src/services/packages/link.service.ts 'src/app/api/v1/public/package-purchases/[id]/payment-status/route.ts' 'src/app/api/v1/public/package-purchases/[id]/payment/route.ts' tests/unit/packages/package-token.test.ts tests/unit/packages/policy-fase-3.test.ts tests/payments/package-routes.test.ts tests/payments/package-payment.test.ts tests/services/packages-link.service.test.ts
git commit -m "fix(paket-sesi): token pt kedaluwarsa setelah 7 hari (410), batal tautan hanya untuk paket aktif

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Satu order per pembelian saat inisiasi pembayaran bersamaan (tunggakan §5.1)

**Files:**
- Modify: `src/repositories/package-purchases.repo.ts` (`claimPackagePayment`, `releasePackagePaymentClaim`)
- Modify: `src/services/payments/payment.service.ts` (`initiatePackagePayment`)
- Modify: `tests/payments/package-payment.test.ts`
- Modify: `tests/integration/packages/fase-3.test.ts`

**Interfaces:**
- Consumes: `findPurchase`, `PURCHASE_STATUS`; tabel `booking_idempotency_keys` (model `BookingIdempotencyKey`).
- Produces:
  - `PAYMENT_CLAIM_STALE_MS = 120_000`, `paymentClaimKey(purchaseId: string): string` (= `` `paket-bayar:${purchaseId}` ``).
  - `type PaymentClaim = { ok: true; key: string } | { ok: false; reason: 'not_found' | 'not_pending' | 'already_initiated' }`.
  - `claimPackagePayment(purchaseId: string, now: Date): Promise<PaymentClaim>`; `releasePackagePaymentClaim(key: string): Promise<void>`.
  - `initiatePackagePayment(purchaseId, method = 'xendit', now = new Date())` (parameter ketiga baru, opsional).

- [ ] **Step 1: Tulis tes yang gagal**

Di `tests/payments/package-payment.test.ts`:

(a) Ganti `const repo = vi.hoisted(() => ({ findPurchase: vi.fn() }));` dengan:

```ts
const repo = vi.hoisted(() => ({ findPurchase: vi.fn(), claimPackagePayment: vi.fn(), releasePackagePaymentClaim: vi.fn() }));
```

(b) Di `beforeEach`, tambahkan setelah `repo.findPurchase.mockResolvedValue(purchase());`:

```ts
  repo.claimPackagePayment.mockResolvedValue({ ok: true, key: `paket-bayar:${PUR}` });
  repo.releasePackagePaymentClaim.mockResolvedValue(undefined);
```

(c) Ganti dua tes `'order yang masih menunggu: ditolak, tidak membuat order kedua'` dan `'order yang sudah lunas: ditolak, tidak membuat order kedua'` dengan:

```ts
  it('klaim ditolak (order pending/paid, atau klaim lain masih berjalan): PaymentAlreadyInitiatedError, tanpa order kedua', async () => {
    repo.claimPackagePayment.mockResolvedValue({ ok: false, reason: 'already_initiated' });
    await expect(initiatePackagePayment(PUR)).rejects.toBeInstanceOf(PaymentAlreadyInitiatedError);
    expect(wp.createWcOrder).not.toHaveBeenCalled();
    expect(repo.releasePackagePaymentClaim).not.toHaveBeenCalled();
  });

  it('status berubah di bawah kunci: not_pending → PurchaseNotPendingError', async () => {
    repo.claimPackagePayment.mockResolvedValue({ ok: false, reason: 'not_pending' });
    await expect(initiatePackagePayment(PUR)).rejects.toBeInstanceOf(PurchaseNotPendingError);
    expect(wp.createWcOrder).not.toHaveBeenCalled();
  });

  it('klaim dilepas setelah order tercatat, dan juga saat WooCommerce gagal', async () => {
    await initiatePackagePayment(PUR, 'xendit');
    expect(repo.releasePackagePaymentClaim).toHaveBeenCalledWith(`paket-bayar:${PUR}`);
    expect(repo.releasePackagePaymentClaim.mock.invocationCallOrder[0]).toBeGreaterThan(db.paymentOrder.create.mock.invocationCallOrder[0]);

    repo.releasePackagePaymentClaim.mockClear();
    db.paymentOrder.create.mockClear();
    wp.createWcOrder.mockRejectedValueOnce(new Error('WC down'));
    await expect(initiatePackagePayment(PUR, 'xendit')).rejects.toThrow('WC down');
    expect(repo.releasePackagePaymentClaim).toHaveBeenCalledWith(`paket-bayar:${PUR}`);
    expect(db.paymentOrder.create).not.toHaveBeenCalled();
  });
```

Di `tests/integration/packages/fase-3.test.ts`:

(a) Ganti baris impor vitest dengan:

```ts
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
```

(b) Ganti baris impor repo dengan:

```ts
import {
  claimPackagePayment,
  insertPurchase,
  markRefundOwed,
  recordSession,
  releasePackagePaymentClaim,
  resolveSession,
  type PurchaseRow,
} from '@/repositories/package-purchases.repo';
import { PaymentAlreadyInitiatedError, initiatePackagePayment } from '@/services/payments/payment.service';
```

(c) Tambahkan tepat di bawah blok impor:

```ts
// Hanya rute WooCommerce dan Action Scheduler yang dipalsukan; DB-nya asli.
const wp = vi.hoisted(() => ({ createWcOrder: vi.fn() }));
vi.mock('@/lib/wp-endpoint', async (orig) => ({ ...(await orig<typeof import('@/lib/wp-endpoint')>()), ...wp }));
vi.mock('@/lib/jobs/client', () => ({ jobs: { enqueue: vi.fn(), cancel: vi.fn() } }));
```

(d) Tambahkan di akhir berkas:

```ts
describe('inisiasi pembayaran bersamaan (spec 2026-12-18 §5.1)', () => {
  it('dua permintaan serentak: satu order WooCommerce; yang kalah PaymentAlreadyInitiatedError', async () => {
    process.env.APP_PUBLIC_URL = 'https://fe.test';
    const p = await purchase();
    let n = 0;
    wp.createWcOrder.mockReset();
    wp.createWcOrder.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 150));
      n += 1;
      return { orderId: BASE + 500 + n, checkoutUrl: `https://pay.test/${n}`, chargedAmount: 1500000, chargedCurrency: 'IDR', fxRate: null };
    });
    const results = await Promise.allSettled([initiatePackagePayment(p.id, 'xendit'), initiatePackagePayment(p.id, 'xendit')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason).toBeInstanceOf(PaymentAlreadyInitiatedError);
    expect(wp.createWcOrder).toHaveBeenCalledTimes(1);
    expect(await prisma.paymentOrder.count({ where: { packagePurchaseId: p.id } })).toBe(1);
    expect(await prisma.bookingIdempotencyKey.count({ where: { key: `paket-bayar:${p.id}` } })).toBe(0);
  });

  it('klaim segar menolak; klaim basi (proses mati) diambil alih', async () => {
    const p = await purchase();
    const t0 = new Date();
    expect(await claimPackagePayment(p.id, t0)).toEqual({ ok: true, key: `paket-bayar:${p.id}` });
    expect(await claimPackagePayment(p.id, new Date(t0.getTime() + 60_000))).toEqual({ ok: false, reason: 'already_initiated' });
    expect(await claimPackagePayment(p.id, new Date(t0.getTime() + 3 * 60_000))).toEqual({ ok: true, key: `paket-bayar:${p.id}` });
    await releasePackagePaymentClaim(`paket-bayar:${p.id}`);
    expect(await claimPackagePayment('clbelumpernahada000000001', t0)).toEqual({ ok: false, reason: 'not_found' });
  });
});
```

- [ ] **Step 2: Jalankan tes untuk memastikan gagal**

Run: `npx vitest run tests/payments/package-payment.test.ts tests/integration/packages/fase-3.test.ts`
Expected: FAIL — `claimPackagePayment` tidak diekspor; `createWcOrder` dipanggil dua kali dan dua baris `payment_orders` tercipta.

- [ ] **Step 3: Klaim di bawah kunci baris pembelian**

Di `src/repositories/package-purchases.repo.ts`, tambahkan setelah `findPaidOrderForPurchase`:

```ts
/** Klaim pembukaan checkout paket dianggap masih berjalan selama ini (pola IN_PROGRESS_STALE_MS). */
export const PAYMENT_CLAIM_STALE_MS = 2 * 60_000;
const PAYMENT_CLAIM_FINGERPRINT = '0'.repeat(64);

export function paymentClaimKey(purchaseId: string): string {
  return `paket-bayar:${purchaseId}`;
}

export type PaymentClaim =
  | { ok: true; key: string }
  | { ok: false; reason: 'not_found' | 'not_pending' | 'already_initiated' };

/**
 * Satu pembukaan checkout per pembelian (spec 2026-12-18 §5.1). Baris pembelian dikunci FOR UPDATE;
 * di bawah kunci itu order pending/paid diperiksa dan klaim ditulis sebagai baris
 * booking_idempotency_keys `paket-bayar:<id>`. Klaim bukan baris payment_orders: wcOrderId di sana
 * NOT NULL dan unik, padahal order WooCommerce baru dibuat SESUDAH transaksi ini, di luar kunci.
 * package_purchases dan payment_orders dibaca dengan dua query (kolase berbeda, JOIN mentah galat 1267).
 * Hanya klien `tx` di dalam transaksi.
 */
export async function claimPackagePayment(purchaseId: string, now: Date): Promise<PaymentClaim> {
  const key = paymentClaimKey(purchaseId);
  return prisma.$transaction(
    async (tx) => {
      const locked = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT status FROM package_purchases WHERE id = ${purchaseId} FOR UPDATE`;
      if (locked.length === 0) return { ok: false, reason: 'not_found' } as const;
      if (locked[0].status !== PURCHASE_STATUS.PENDING_PAYMENT) return { ok: false, reason: 'not_pending' } as const;
      const live = await tx.paymentOrder.findFirst({
        where: { packagePurchaseId: purchaseId, status: { in: ['pending', 'paid'] } },
        select: { id: true },
      });
      if (live) return { ok: false, reason: 'already_initiated' } as const;
      const held = await tx.bookingIdempotencyKey.findUnique({ where: { key } });
      if (held && held.createdAt.getTime() > now.getTime() - PAYMENT_CLAIM_STALE_MS) {
        return { ok: false, reason: 'already_initiated' } as const;
      }
      if (held) await tx.bookingIdempotencyKey.update({ where: { key }, data: { createdAt: now } });
      else await tx.bookingIdempotencyKey.create({ data: { key, fingerprint: PAYMENT_CLAIM_FINGERPRINT, createdAt: now } });
      return { ok: true, key } as const;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  );
}

export async function releasePackagePaymentClaim(key: string): Promise<void> {
  await prisma.bookingIdempotencyKey.deleteMany({ where: { key } });
}
```

- [ ] **Step 4: `initiatePackagePayment` memakai klaim**

Di `src/services/payments/payment.service.ts`:

(a) Ganti `import { findPurchase } from '@/repositories/package-purchases.repo';` dengan:

```ts
import { claimPackagePayment, findPurchase, releasePackagePaymentClaim } from '@/repositories/package-purchases.repo';
```

(b) Ganti seluruh fungsi `initiatePackagePayment` dengan:

```ts
/**
 * Satu order WooCommerce untuk satu pembelian paket: satu baris bernama paket, tanpa pajak.
 * Pemilihan metode dan dolar sama dengan initiatePublicPayment: pembelian USD ditagih tepat
 * harga dolarnya; rupiahnya diturunkan dari kurs saat ini.
 *
 * Dua permintaan bersamaan (spec 2026-12-18 §5.1): klaim di bawah kunci baris pembelian
 * (claimPackagePayment) membiarkan satu saja lewat; yang kalah mendapat PaymentAlreadyInitiatedError.
 * Order WooCommerce dibuat di luar transaksi. Klaim dilepas setelah baris payment_orders tercatat
 * (order pending itu yang menahan pembukaan berikutnya) atau setelah gagal (supaya kiriman ulang bisa).
 */
export async function initiatePackagePayment(
  purchaseId: string,
  method: PaymentMethod = 'xendit',
  now: Date = new Date(),
): Promise<{ checkoutUrl: string; chargedAmount: number; chargedCurrency: string }> {
  const purchase = await findPurchase(purchaseId);
  if (!purchase) throw new PurchaseNotFoundError();
  if (purchase.status !== 'pending_payment') throw new PurchaseNotPendingError();

  const claim = await claimPackagePayment(purchaseId, now);
  if (!claim.ok) {
    if (claim.reason === 'not_found') throw new PurchaseNotFoundError();
    if (claim.reason === 'not_pending') throw new PurchaseNotPendingError();
    throw new PaymentAlreadyInitiatedError();
  }

  try {
    const clinicId = Number(purchase.clinicId);
    const priceUsd = purchase.currency === 'USD' && purchase.priceUsd !== null ? formatUsd(purchase.priceUsd) : null;
    const settings = method !== 'xendit' || priceUsd !== null ? await resolveClinicPayment(clinicId) : null;
    const price =
      priceUsd !== null && settings?.rate != null ? idrFromUsd(new Prisma.Decimal(priceUsd), settings.rate) : purchase.price;
    const items: PaymentLineItem[] = [{ name: purchase.packageName, price, ...(priceUsd ? { priceUsd } : {}) }];
    const taxes: PaymentTaxLine[] = [];
    const usd: UsdCharge | null = method === 'xendit' || settings === null ? null : gateUsdCharge(items, taxes, settings);

    const contact = await findWpUserContact(Number(purchase.patientId));
    const token = signPackagePaymentToken(purchaseId, now);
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
  } finally {
    await releasePackagePaymentClaim(claim.key).catch((err) =>
      logging.error('package: klaim checkout gagal dilepas (basi sendiri setelah 2 menit)', err, {
        resource: 'package_purchase',
        resourceId: purchaseId,
      }),
    );
  }
}
```

`getPaymentOrderByPurchase` tetap ada (dipakai `checkPackagePaymentStatus`).

- [ ] **Step 5: Jalankan tes untuk memastikan lolos**

Run: `npx vitest run tests/payments tests/integration/packages/fase-3.test.ts && npx tsc --noEmit`
Expected: semua PASS; tsc 0 error.

- [ ] **Step 6: Commit**

```bash
git add src/repositories/package-purchases.repo.ts src/services/payments/payment.service.ts tests/payments/package-payment.test.ts tests/integration/packages/fase-3.test.ts
git commit -m "fix(paket-sesi): kunci baris pembelian saat membuka checkout, satu order per pembelian

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Paket Klien — daftar dan rincian untuk staf (+ OWNER_ROUTES)

**Files:**
- Modify: `src/repositories/wp/patients.repo.ts` (`findPatientsByIds`, `findPatientIdsMatching`)
- Modify: `src/repositories/package-purchases.repo.ts` (`listPurchasesForStaff`)
- Modify: `src/services/packages/service.ts` (`export function inScope`)
- Create: `src/services/packages/staff-validation.ts`
- Create: `src/services/packages/staff-view.ts`
- Create: `src/services/packages/staff.service.ts`
- Create: `src/app/api/v1/package-purchases/errors.ts`
- Create: `src/app/api/v1/package-purchases/route.ts`
- Create: `src/app/api/v1/package-purchases/[id]/route.ts`
- Modify: `src/lib/auth/owner-routes.ts`
- Create: `tests/helpers/staff-request.ts`
- Create: `tests/services/package-purchases-staff.service.test.ts`
- Create: `tests/services/package-purchases.routes.test.ts`
- Modify: `tests/lib/auth/owner-routes.test.ts`
- Modify: `tests/integration/packages/fase-3.test.ts`

**Interfaces:**
- Consumes: `refund.ts` (Task 3), `lastSchedulableDate`, `professionalNameOf` (view.ts), `PURCHASE_REFUND_STATUS` (Task 1), `readScopeFor`/`scopeForRequest`/`canWrite`.
- Produces:
  - `findPatientsByIds(ids: bigint[]): Promise<WpPatient[]>`, `findPatientIdsMatching(search: string, limit: number): Promise<bigint[]>`.
  - `listPurchasesForStaff(f: StaffPurchaseFilter): Promise<{ rows: PurchaseRow[]; total: number }>` dengan `StaffPurchaseFilter = { clinicId?: bigint; doctorId?: bigint; status?: PurchaseStatus; refundStatus?: PurchaseRefundStatus; patientIds?: bigint[]; skip: number; take: number }`.
  - `inScope(row: { clinicId: bigint; doctorId: bigint }, scope: ServiceScope): boolean` (kini diekspor dari `service.ts`).
  - `staff-validation.ts`: `PURCHASE_STATUSES`, `STAFF_PAGE_MAX = 50`, `staffPurchaseListQuerySchema`, `type StaffPurchaseListQuery`.
  - `staff-view.ts`: tipe `StaffPurchaseItem`, `StaffPurchaseRow`, `StaffPurchaseSession`, `StaffPurchaseDetail` (persis "Kontrak API staf"); `mappingUsable(m, p)`, `staffRows(purchases: PurchaseRow[]): Promise<StaffPurchaseRow[]>`, `staffDetail(p: PurchaseRow, now?: Date): Promise<StaffPurchaseDetail>`.
  - `staff.service.ts`: `PURCHASE_NOT_FOUND`, `NOT_ACTIVE` (PackageError), `loadInScope(id, scope): Promise<PurchaseRow>`, `type StaffPurchasePage`, `listStaffPurchases(query, scope)`, `getStaffPurchase(id, scope, now?)`.
  - Rute: `staffPurchaseErrorResponse(err): NextResponse`, `invalidPurchaseId(): NextResponse` di `src/app/api/v1/package-purchases/errors.ts`.
  - `tests/helpers/staff-request.ts`: `type Role`, `tokenFor(role)`, `callRoute(handler, opts)`.

- [ ] **Step 1: Helper tes rute staf**

Buat `tests/helpers/staff-request.ts`:

```ts
/**
 * Panggil rute staf ber-withAuth dengan JWT asli. Tanpa header X-Praktiqu-Clinic-Id, getActor hanya
 * memverifikasi tanda tangan dan tidak menyentuh DB. Pola dari tests/services/packages.routes-roles.test.ts.
 */
import { NextRequest } from 'next/server';
import { SignJWT } from 'jose';

export type Role = 'SUPER_ADMIN' | 'CLINIC_ADMIN' | 'PROFESSIONAL' | 'RECEPTIONIST' | 'CLIENT';

const KEY = new TextEncoder().encode(process.env.AUTH_SECRET ?? 'dev-secret-change-me');

export async function tokenFor(role: Role): Promise<string> {
  return new SignJWT({ role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(`uji-${role}`)
    .setIssuedAt()
    .setExpirationTime('10m')
    .sign(KEY);
}

type Handler = (req: NextRequest, ctx: never) => Promise<Response>;

export async function callRoute(
  handler: unknown,
  opts: {
    method: string;
    path: string;
    role: Role | null;
    body?: unknown;
    params?: Record<string, string>;
    headers?: Record<string, string>;
  },
): Promise<{ status: number; headers: Headers; json: Record<string, any> }> {
  const headers: Record<string, string> = { 'content-type': 'application/json', ...(opts.headers ?? {}) };
  if (opts.role) headers.authorization = `Bearer ${await tokenFor(opts.role)}`;
  const req = new NextRequest(`http://localhost${opts.path}`, {
    method: opts.method,
    headers,
    body: opts.body === undefined ? undefined : typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body),
  });
  const res = await (handler as Handler)(req, { params: opts.params ?? {} } as never);
  return { status: res.status, headers: res.headers, json: (await res.json()) as Record<string, any> };
}
```

- [ ] **Step 2: Tulis tes service yang gagal**

Buat `tests/services/package-purchases-staff.service.test.ts`. Mock di bagian atas sudah mencakup modul yang dipakai Task 7, 9, dan 10 (kirim ulang tautan, refund selesai, kuota), supaya task itu cukup menambah `describe`.

```ts
/**
 * Paket Klien untuk staf (spec 2026-12-18 §2): daftar dengan filter dan cakupan, rincian, tampilan
 * staf, dan — ditambahkan Task 7, 9, 10 — kirim ulang tautan, refund selesai, dan kuota klien.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import type { Actor } from '@/lib/auth';
import type { ServiceScope } from '@/services/service-catalog/scope';

const repo = vi.hoisted(() => ({
  findPurchase: vi.fn(),
  listPurchasesForStaff: vi.fn(),
  listPurchaseAuditTimes: vi.fn(),
  markPurchaseRefundDone: vi.fn(),
  listActivePurchasesForPatient: vi.fn(),
}));
vi.mock('@/repositories/package-purchases.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/package-purchases.repo')>()), ...repo }));
const patients = vi.hoisted(() => ({ findPatientsByIds: vi.fn(), findPatientIdsMatching: vi.fn() }));
vi.mock('@/repositories/wp/patients.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/patients.repo')>()), ...patients }));
const doctors = vi.hoisted(() => ({ findDoctorById: vi.fn() }));
vi.mock('@/repositories/wp/doctors.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/doctors.repo')>()), ...doctors }));
const clinics = vi.hoisted(() => ({ findClinicById: vi.fn() }));
vi.mock('@/repositories/wp/clinics.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/clinics.repo')>()), ...clinics }));
const services = vi.hoisted(() => ({ findMappingsByIds: vi.fn() }));
vi.mock('@/repositories/wp/services.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/services.repo')>()), ...services }));
const sessions = vi.hoisted(() => ({ listSessionsByIds: vi.fn() }));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()),
  listSessionsByIds: (...a: unknown[]) => sessions.listSessionsByIds(...a),
}));
const store = vi.hoisted(() => ({ findWpUserContact: vi.fn() }));
vi.mock('@/services/approval/store', async (orig) => ({ ...(await orig<typeof import('@/services/approval/store')>()), ...store }));
const paid = vi.hoisted(() => ({ deliverPackageConfirmation: vi.fn() }));
vi.mock('@/services/packages/paid.service', () => paid);
const kc = vi.hoisted(() => ({ resolveKcActor: vi.fn() }));
vi.mock('@/services/billing/kc-actor', async (orig) => ({ ...(await orig<typeof import('@/services/billing/kc-actor')>()), ...kc }));
const log = vi.hoisted(() => ({ audit: vi.fn(), logging: { audit: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import * as staff from '@/services/packages/staff.service';
import { staffPurchaseListQuerySchema } from '@/services/packages/staff-validation';

const NOW = new Date('2026-12-18T03:00:00Z'); // 10:00 WIB
const PUR = 'clpembelian000000000000001';
const ITEM = 'clpitem0000000000000000001';
const ACTOR = { id: 'u-admin', role: 'CLINIC_ADMIN', practiceId: null } as Actor;

const ses = (appointmentId: number, status: string) => ({
  id: `s${appointmentId}`, purchaseItemId: ITEM, appointmentId: BigInt(appointmentId), status,
  amount: new Prisma.Decimal(375000), origin: 'link', resolvedAt: null, createdAt: new Date('2026-12-02T00:00:00Z'),
});
const purchase = (over: Record<string, unknown> = {}) => ({
  id: PUR, packageId: 'clpaket0000000000000000001', patientId: 522n, doctorId: 34n, clinicId: 4n, status: 'active',
  packageName: 'Paket Terapi 4 Sesi', price: 1_500_000, priceUsd: null, currency: 'IDR', validityDays: 90,
  purchasedAt: new Date('2026-12-01T03:00:00Z'), expiresAt: new Date('2027-03-01T16:59:59.999Z'),
  cancelledAt: null, cancelReason: null, scheduleTokenHash: 'a'.repeat(64),
  refundAmount: null, refundStatus: 'NONE', refundNote: null, refundedAt: null, refundClosedBy: null,
  reminder14SentAt: null, reminder3SentAt: null, confirmationSentAt: null,
  createdAt: new Date('2026-12-01T02:00:00Z'), updatedAt: new Date('2026-12-01T03:00:00Z'),
  items: [{
    id: ITEM, purchaseId: PUR, mappingId: 502n, serviceId: 3002n, serviceName: 'Konseling Individu', durationMinutes: 60, quantity: 4,
    normalPrice: new Prisma.Decimal(400000), allocatedAmount: new Prisma.Decimal(375000), allocatedLast: new Prisma.Decimal(375000), sortOrder: 0,
    sessions: [ses(901, 'consumed'), ses(902, 'scheduled'), ses(903, 'scheduled'), ses(904, 'returned')],
  }],
  ...over,
});
const scope = (clinicId: bigint | null, doctorId: bigint | null, empty = false): ServiceScope => ({ clinicId, doctorId, empty });
const query = (raw: Record<string, string> = {}) => staffPurchaseListQuerySchema.parse(raw);

beforeEach(() => {
  vi.clearAllMocks();
  repo.listPurchasesForStaff.mockResolvedValue({ rows: [purchase()], total: 1 });
  repo.findPurchase.mockResolvedValue(purchase());
  patients.findPatientsByIds.mockResolvedValue([
    { id: 522n, email: 'ada@contoh.test', displayName: 'ada', firstName: 'Ada', lastName: 'Lovelace', mobileNumber: '+628111111' },
  ]);
  patients.findPatientIdsMatching.mockResolvedValue([]);
  doctors.findDoctorById.mockResolvedValue({ id: 34n, firstName: 'Dianda', lastName: null, displayName: 'dianda', timezone: 'Asia/Jakarta' });
  clinics.findClinicById.mockResolvedValue({ id: 4n, name: 'Klinik Uji' });
  services.findMappingsByIds.mockResolvedValue([{ id: 502n, serviceId: 3002n, doctorId: 34n, clinicId: 4n, isActive: true, optionOf: null }]);
  sessions.listSessionsByIds.mockResolvedValue([
    { id: 901, slotDate: '2026-12-10', startTime: '09:00:00', timezone: 'Asia/Jakarta', status: 'CHECK_OUT' },
    { id: 902, slotDate: '2026-12-17', startTime: '09:00:00', timezone: 'Asia/Jakarta', status: 'BOOKED' },
    { id: 903, slotDate: '2026-12-22', startTime: '10:00:00', timezone: 'Asia/Jakarta', status: 'BOOKED' },
    { id: 904, slotDate: '2026-12-05', startTime: '10:00:00', timezone: 'Asia/Jakarta', status: 'CANCELLED' },
  ]);
  store.findWpUserContact.mockResolvedValue({ email: 'admin@klinik.test', name: 'Admin Klinik' });
});

describe('listStaffPurchases: cakupan dan filter', () => {
  it('cakupan kosong: halaman kosong tanpa query pembelian', async () => {
    expect(await staff.listStaffPurchases(query(), scope(null, null, true))).toEqual({
      data: [],
      pagination: { currentPage: 1, totalPages: 0, totalItems: 0, itemsPerPage: 50 },
    });
    expect(repo.listPurchasesForStaff).not.toHaveBeenCalled();
  });

  it('admin klinik: klinik dari cakupan; psikolog, status, dan refund dari query', async () => {
    await staff.listStaffPurchases(query({ doctorId: '34', status: 'active', refund: 'needed' }), scope(4n, null));
    expect(repo.listPurchasesForStaff).toHaveBeenCalledWith({
      clinicId: 4n, doctorId: 34n, status: 'active', refundStatus: 'NEEDED', patientIds: undefined, skip: 0, take: 50,
    });
  });

  it('psikolog: doctorId cakupan menang atas query', async () => {
    await staff.listStaffPurchases(query({ doctorId: '99' }), scope(null, 34n));
    expect(repo.listPurchasesForStaff).toHaveBeenCalledWith(expect.objectContaining({ clinicId: undefined, doctorId: 34n }));
  });

  it('q tanpa klien cocok: kosong tanpa query pembelian; q + patientId: irisannya', async () => {
    expect((await staff.listStaffPurchases(query({ q: 'zzz' }), scope(null, null))).data).toEqual([]);
    expect(repo.listPurchasesForStaff).not.toHaveBeenCalled();
    patients.findPatientIdsMatching.mockResolvedValue([522n, 523n]);
    await staff.listStaffPurchases(query({ q: 'ada', patientId: '523' }), scope(null, null));
    expect(patients.findPatientIdsMatching).toHaveBeenCalledWith('ada', 500);
    expect(repo.listPurchasesForStaff).toHaveBeenCalledWith(expect.objectContaining({ patientIds: [523n] }));
  });

  it('halaman: skip/take dan totalPages', async () => {
    repo.listPurchasesForStaff.mockResolvedValue({ rows: [], total: 25 });
    const page = await staff.listStaffPurchases(query({ page: '2', perPage: '10' }), scope(null, null));
    expect(repo.listPurchasesForStaff).toHaveBeenCalledWith(expect.objectContaining({ skip: 10, take: 10 }));
    expect(page.pagination).toEqual({ currentPage: 2, totalPages: 3, totalItems: 25, itemsPerPage: 10 });
  });
});

describe('baris staf', () => {
  it('pembeli, psikolog, klinik, sisa kuota per item, dan uang', async () => {
    const [row] = (await staff.listStaffPurchases(query(), scope(null, null))).data;
    expect(row).toMatchObject({
      id: PUR,
      buyer: { patientId: 522, name: 'Ada Lovelace', email: 'ada@contoh.test', mobile: '+628111111' },
      packageId: 'clpaket0000000000000000001',
      professional: { id: 34, name: 'Dianda' },
      clinic: { id: 4, name: 'Klinik Uji' },
      status: 'active', currency: 'IDR', price: 1500000, priceUsd: null,
      totalSessions: 4, remainingSessions: 1, refundStatus: 'NONE', refundAmount: null,
      expiresAt: '2027-03-01T16:59:59.999Z',
    });
    expect(row.items).toEqual([
      { id: ITEM, serviceName: 'Konseling Individu', durationMinutes: 60, quantity: 4, used: 3, remaining: 1, available: true },
    ]);
  });

  it('USD: priceUsd dan refundAmount dua desimal', async () => {
    repo.listPurchasesForStaff.mockResolvedValue({
      rows: [purchase({ currency: 'USD', priceUsd: new Prisma.Decimal('90'), refundAmount: new Prisma.Decimal('45.5'), refundStatus: 'NEEDED' })],
      total: 1,
    });
    const [row] = (await staff.listStaffPurchases(query(), scope(null, null))).data;
    expect(row).toMatchObject({ currency: 'USD', priceUsd: '90.00', refundAmount: '45.50', refundStatus: 'NEEDED' });
  });

  it('layanan sudah nonaktif: available false', async () => {
    services.findMappingsByIds.mockResolvedValue([{ id: 502n, serviceId: 3002n, doctorId: 34n, clinicId: 4n, isActive: false, optionOf: null }]);
    const [row] = (await staff.listStaffPurchases(query(), scope(null, null))).data;
    expect(row.items[0].available).toBe(false);
  });
});

describe('getStaffPurchase', () => {
  it('di luar cakupan: purchase_not_found, tanpa membaca janji', async () => {
    await expect(staff.getStaffPurchase(PUR, scope(5n, null), NOW)).rejects.toMatchObject({ code: 'purchase_not_found' });
    await expect(staff.getStaffPurchase(PUR, scope(null, 35n), NOW)).rejects.toMatchObject({ code: 'purchase_not_found' });
    expect(sessions.listSessionsByIds).not.toHaveBeenCalled();
  });

  it('rincian: sesi urut tanggal; refundPreview = harga − consumed − sesi yang sudah mulai', async () => {
    const d = await staff.getStaffPurchase(PUR, scope(4n, null), NOW);
    expect(d.sessions.map((s) => [s.appointmentId, s.date, s.startTime, s.appointmentStatus, s.quotaStatus, s.origin, s.amount])).toEqual([
      [904, '2026-12-05', '10:00', 'CANCELLED', 'returned', 'link', '375000'],
      [901, '2026-12-10', '09:00', 'CHECK_OUT', 'consumed', 'link', '375000'],
      [902, '2026-12-17', '09:00', 'BOOKED', 'scheduled', 'link', '375000'],
      [903, '2026-12-22', '10:00', 'BOOKED', 'scheduled', 'link', '375000'],
    ]);
    expect(d.refundPreview).toBe('750000');
    expect(d.lastDate).toBe('2027-02-16');
    expect(d.refund).toEqual({ status: 'NONE', amount: null, note: null, refundedAt: null, closedBy: null });
  });

  it('refund selesai: penutup dan catatan; bukan active → tanpa refundPreview dan lastDate', async () => {
    repo.findPurchase.mockResolvedValue(
      purchase({ status: 'cancelled', refundAmount: new Prisma.Decimal(750000), refundStatus: 'DONE', refundNote: 'transfer BCA', refundedAt: NOW, refundClosedBy: 77n }),
    );
    const d = await staff.getStaffPurchase(PUR, scope(null, null), NOW);
    expect(d.refund).toEqual({ status: 'DONE', amount: '750000', note: 'transfer BCA', refundedAt: NOW.toISOString(), closedBy: { id: 77, name: 'Admin Klinik' } });
    expect(store.findWpUserContact).toHaveBeenCalledWith(77);
    expect(d.refundPreview).toBeNull();
    expect(d.lastDate).toBeNull();
  });
});
```

`ACTOR` dipakai Task 7 dan 9.

- [ ] **Step 3: Tulis tes rute yang gagal**

Buat `tests/services/package-purchases.routes.test.ts`:

```ts
/**
 * Rute staf Paket Klien (daftar, rincian): auth, validasi query, cakupan, dan pemetaan galat.
 * JWT asli lewat tests/helpers/staff-request.ts; service dan cakupan dipalsukan.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServiceScope } from '@/services/service-catalog/scope';
import { callRoute } from '../helpers/staff-request';

vi.mock('@/services/service-catalog/scope', async (orig) => ({
  ...(await orig<typeof import('@/services/service-catalog/scope')>()),
  scopeForRequest: vi.fn(),
}));
const svc = vi.hoisted(() => ({ listStaffPurchases: vi.fn(), getStaffPurchase: vi.fn() }));
vi.mock('@/services/packages/staff.service', () => svc);

import { scopeForRequest } from '@/services/service-catalog/scope';
import * as collection from '@/app/api/v1/package-purchases/route';
import * as item from '@/app/api/v1/package-purchases/[id]/route';

const PUR = 'clpembelian000000000000001';
const SCOPE: ServiceScope = { clinicId: 4n, doctorId: null, empty: false };
const NOT_FOUND = { _tag: 'not_found', code: 'purchase_not_found', message: 'Pembelian paket tidak ditemukan' };
const page = { data: [], pagination: { currentPage: 1, totalPages: 0, totalItems: 0, itemsPerPage: 50 } };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(scopeForRequest).mockResolvedValue({ scope: SCOPE });
  svc.listStaffPurchases.mockResolvedValue(page);
});

describe('GET /api/v1/package-purchases', () => {
  it('tanpa Authorization: 401, cakupan dan service tidak disentuh', async () => {
    const res = await callRoute(collection.GET, { method: 'GET', path: '/api/v1/package-purchases', role: null });
    expect(res.status).toBe(401);
    expect(scopeForRequest).not.toHaveBeenCalled();
    expect(svc.listStaffPurchases).not.toHaveBeenCalled();
  });

  it('query diurai (perPage bawaan 50, q kosong diabaikan), cakupan diteruskan', async () => {
    const res = await callRoute(collection.GET, {
      method: 'GET', path: '/api/v1/package-purchases?status=active&refund=needed&q=', role: 'CLINIC_ADMIN',
    });
    expect(res.status).toBe(200);
    expect(res.json).toEqual(page);
    expect(svc.listStaffPurchases).toHaveBeenCalledWith({ status: 'active', refund: 'needed', page: 1, perPage: 50 }, SCOPE);
  });

  it.each(['perPage=51', 'status=lunas', 'refund=done', 'q=a', 'page=0'])('%s: 422 invalid_query', async (qs) => {
    const res = await callRoute(collection.GET, { method: 'GET', path: `/api/v1/package-purchases?${qs}`, role: 'SUPER_ADMIN' });
    expect(res.status).toBe(422);
    expect(res.json.code).toBe('invalid_query');
    expect(svc.listStaffPurchases).not.toHaveBeenCalled();
  });
});

describe('GET /api/v1/package-purchases/{id}', () => {
  it('id bukan cuid: 400 invalid_purchase_id', async () => {
    const res = await callRoute(item.GET, { method: 'GET', path: '/api/v1/package-purchases/ABC', role: 'SUPER_ADMIN', params: { id: 'ABC' } });
    expect(res.status).toBe(400);
    expect(res.json.code).toBe('invalid_purchase_id');
  });

  it('di luar cakupan: 404 purchase_not_found', async () => {
    svc.getStaffPurchase.mockRejectedValue(NOT_FOUND);
    const res = await callRoute(item.GET, { method: 'GET', path: `/api/v1/package-purchases/${PUR}`, role: 'PROFESSIONAL', params: { id: PUR } });
    expect(res.status).toBe(404);
    expect(res.json.code).toBe('purchase_not_found');
  });

  it('dalam cakupan: 200 { data }', async () => {
    svc.getStaffPurchase.mockResolvedValue({ id: PUR });
    const res = await callRoute(item.GET, { method: 'GET', path: `/api/v1/package-purchases/${PUR}`, role: 'RECEPTIONIST', params: { id: PUR } });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ data: { id: PUR } });
    expect(svc.getStaffPurchase).toHaveBeenCalledWith(PUR, SCOPE);
  });
});
```

Di `tests/lib/auth/owner-routes.test.ts`, tambahkan di akhir berkas:

```ts
describe('isOwnerRoute — pembelian paket klien (spec 2026-12-18)', () => {
  const PUR = 'clx0abcdefghij0123456789';
  it.each([
    ['GET', '/api/v1/package-purchases'],
    ['GET', `/api/v1/package-purchases/${PUR}`],
    ['POST', `/api/v1/package-purchases/${PUR}/resend-link`],
    ['POST', `/api/v1/package-purchases/${PUR}/cancel`],
    ['POST', `/api/v1/package-purchases/${PUR}/refund-done`],
    ['POST', `/api/v1/package-purchases/${PUR}/sessions`],
    ['GET', `/api/v1/package-purchases/${PUR}/slots`],
    ['GET', '/api/v1/clients/17/package-quota'],
  ])('%s %s dinaikkan', (method, path) => {
    expect(isOwnerRoute(method, path)).toBe(true);
  });

  it.each([
    ['POST', '/api/v1/package-purchases'],
    ['DELETE', `/api/v1/package-purchases/${PUR}`],
    ['GET', `/api/v1/package-purchases/${PUR}/sessions`],
    ['POST', `/api/v1/package-purchases/${PUR}/slots`],
    ['GET', '/api/v1/clients/abc/package-quota'],
    ['GET', `/api/v1/package-purchases/${PUR}/cancel`],
  ])('%s %s tetap PROFESSIONAL', (method, path) => {
    expect(isOwnerRoute(method, path)).toBe(false);
  });
});
```

Di `tests/integration/packages/fase-3.test.ts`:

(a) Tambahkan ke impor repo: `activatePurchase,` (urut abjad di daftar yang ada). Tambahkan impor:

```ts
import { listStaffPurchases } from '@/services/packages/staff.service';
import { staffPurchaseListQuerySchema } from '@/services/packages/staff-validation';
```

(b) Tambahkan di akhir berkas:

```ts
describe('daftar staf: filter dan cakupan di MySQL (spec 2026-12-18 §7)', () => {
  const D2 = BigInt(BASE + 3);
  const C2 = BigInt(BASE + 4);
  const P1 = BASE + 21;
  const P2 = BASE + 22;
  let a: PurchaseRow;
  let b: PurchaseRow;
  let c: PurchaseRow;

  beforeAll(async () => {
    await seedWpPatient(P1, 'Sekar Wangi', `sekar${P1}@uji.test`);
    await seedWpPatient(P2, 'Bima Sakti', `bima${P2}@uji.test`);
    a = await purchase(undefined, { patientId: BigInt(P1) });
    b = await purchase(undefined, { patientId: BigInt(P2), doctorId: D2 });
    c = await purchase(undefined, { patientId: BigInt(P2), doctorId: D2, clinicId: C2 });
    await activatePurchase(a.id, new Date(), null);
    await prisma.packagePurchase.update({
      where: { id: b.id },
      data: { status: 'cancelled', refundAmount: new Prisma.Decimal(1500000), refundStatus: 'NEEDED' },
    });
  });

  const ours = (p: { data: Array<{ id: string }> }) => p.data.map((r) => r.id).filter((id) => [a.id, b.id, c.id].includes(id)).sort();
  const list = (raw: Record<string, string>, scope: { clinicId: bigint | null; doctorId: bigint | null }) =>
    listStaffPurchases(staffPurchaseListQuerySchema.parse(raw), { ...scope, empty: false });

  it('super melihat ketiganya; admin klinik C hanya a dan b; psikolog D2 hanya b dan c', async () => {
    expect(ours(await list({}, { clinicId: null, doctorId: null }))).toEqual([a.id, b.id, c.id].sort());
    expect(ours(await list({}, { clinicId: C, doctorId: null }))).toEqual([a.id, b.id].sort());
    expect(ours(await list({ doctorId: String(D) }, { clinicId: null, doctorId: D2 }))).toEqual([b.id, c.id].sort());
  });

  it('filter status, refund, patientId, dan q (nama atau email klien)', async () => {
    const all = { clinicId: null, doctorId: null };
    expect(ours(await list({ status: 'active' }, all))).toEqual([a.id]);
    expect(ours(await list({ refund: 'needed' }, all))).toEqual([b.id]);
    expect(ours(await list({ patientId: String(P2) }, all))).toEqual([b.id, c.id].sort());
    expect(ours(await list({ q: 'Sekar' }, all))).toEqual([a.id]);
    expect(ours(await list({ q: `bima${P2}@uji` }, all))).toEqual([b.id, c.id].sort());
    const row = (await list({ q: 'Sekar' }, all)).data.find((r) => r.id === a.id)!;
    expect(row.buyer).toEqual({ patientId: P1, name: 'Sekar Wangi', email: `sekar${P1}@uji.test`, mobile: null });
  });
});
```

- [ ] **Step 4: Jalankan tes untuk memastikan gagal**

Run: `npx vitest run tests/services/package-purchases-staff.service.test.ts tests/services/package-purchases.routes.test.ts tests/lib/auth/owner-routes.test.ts tests/integration/packages/fase-3.test.ts`
Expected: FAIL — modul `staff.service`, `staff-validation`, dan rute belum ada; `isOwnerRoute` menjawab false untuk rute pembelian.

- [ ] **Step 5: Pembacaan pasien per id dan pencarian**

Di akhir `src/repositories/wp/patients.repo.ts`, tambahkan:

```ts
/**
 * Pasien per id, satu query (daftar dan rincian Paket Klien membaca ≤ 50 sekaligus). Pengguna tanpa
 * kapabilitas kiviCare_patient tidak ikut.
 */
export async function findPatientsByIds(ids: bigint[]): Promise<WpPatient[]> {
  const wanted = [...new Set(ids.map(String))];
  if (wanted.length === 0) return [];
  const rows = await prisma.$queryRawUnsafe<RawRow[]>(
    `SELECT ${USER_COLUMNS},
            ${metaSelects(META_KEYS)},
            (SELECT pcm.clinic_id FROM wp_kc_patient_clinic_mappings pcm
              WHERE pcm.patient_id = u.ID ORDER BY pcm.id ASC LIMIT 1) AS clinic_id
       FROM wp_users AS u
       ${metaJoins(META_KEYS)}
      WHERE u.ID IN (${wanted.map(() => '?').join(',')}) AND ${HAS_ROLE_SQL}`,
    ...wanted.map((id) => BigInt(id)),
    ...ROLE_ARGS,
  );
  return rows.map(toPatient);
}

/**
 * Id pasien yang email, nama tampilan, nama depan, atau nama belakangnya cocok (LIKE), terbaru dulu,
 * paling banyak `limit`. Dipakai pencarian Paket Klien; daftar pembeliannya disaring dengan IN (…),
 * bukan JOIN, karena kolase wp_users dan tabel aplikasi berbeda.
 */
export async function findPatientIdsMatching(search: string, limit: number): Promise<bigint[]> {
  const term = likeTerm(search.trim());
  const rows = await prisma.$queryRawUnsafe<Array<{ ID: bigint | number }>>(
    `SELECT u.ID
       FROM wp_users AS u
       ${metaJoins(['first_name', 'last_name'])}
      WHERE ${HAS_ROLE_SQL}
        AND (u.user_email LIKE ? OR u.display_name LIKE ? OR m_first_name.meta_value LIKE ? OR m_last_name.meta_value LIKE ?)
      ORDER BY u.ID DESC
      LIMIT ?`,
    ...ROLE_ARGS,
    term,
    term,
    term,
    term,
    limit,
  );
  return rows.map((r) => BigInt(r.ID));
}
```

- [ ] **Step 6: Daftar pembelian untuk staf di repo**

Di `src/repositories/package-purchases.repo.ts`, tambahkan setelah `findPurchaseByTokenHash`:

```ts
export type StaffPurchaseFilter = {
  clinicId?: bigint;
  doctorId?: bigint;
  status?: PurchaseStatus;
  refundStatus?: PurchaseRefundStatus;
  /** undefined = tanpa filter klien; [] tidak pernah dikirim (service menjawab kosong lebih dulu). */
  patientIds?: bigint[];
  skip: number;
  take: number;
};

/** Paket Klien: satu halaman pembelian terbaru dulu, beserta jumlah totalnya. Dua query berurutan. */
export async function listPurchasesForStaff(f: StaffPurchaseFilter): Promise<{ rows: PurchaseRow[]; total: number }> {
  const where: Prisma.PackagePurchaseWhereInput = {
    ...(f.clinicId !== undefined ? { clinicId: f.clinicId } : {}),
    ...(f.doctorId !== undefined ? { doctorId: f.doctorId } : {}),
    ...(f.status !== undefined ? { status: f.status } : {}),
    ...(f.refundStatus !== undefined ? { refundStatus: f.refundStatus } : {}),
    ...(f.patientIds !== undefined ? { patientId: { in: f.patientIds } } : {}),
  };
  const rows = (await prisma.packagePurchase.findMany({
    where,
    include: INCLUDE,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    skip: f.skip,
    take: f.take,
  })) as PurchaseRow[];
  const total = await prisma.packagePurchase.count({ where });
  return { rows, total };
}
```

- [ ] **Step 7: Ekspor `inScope`**

Di `src/services/packages/service.ts`, ganti `function inScope(row: { clinicId: bigint; doctorId: bigint }, scope: ServiceScope): boolean {` dengan:

```ts
export function inScope(row: { clinicId: bigint; doctorId: bigint }, scope: ServiceScope): boolean {
```

- [ ] **Step 8: Skema query daftar**

Buat `src/services/packages/staff-validation.ts`:

```ts
// src/services/packages/staff-validation.ts
/**
 * Masukan API staf pembelian paket (spec 2026-12-18 §2). Task 14 menambah skema jawaban yang dibaca
 * scripts/generate-openapi.ts. Rencana FE dibangun dari "Kontrak API staf" rencana BE fase 3.
 */
import { z } from 'zod';

export const PURCHASE_STATUSES = ['pending_payment', 'active', 'completed', 'expired', 'cancelled'] as const;
export const STAFF_PAGE_MAX = 50;

/** String kosong (`?q=`) dibaca sebagai tidak dikirim. */
const blankAsMissing = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);

export const staffPurchaseListQuerySchema = z.object({
  doctorId: z.coerce.number().int().positive().optional(),
  status: z.enum(PURCHASE_STATUSES).optional(),
  refund: z.enum(['needed']).optional(),
  patientId: z.coerce.number().int().positive().optional(),
  q: z.preprocess(blankAsMissing, z.string().trim().min(2, 'Pencarian minimal 2 huruf').max(100).optional()),
  page: z.coerce.number().int().min(1).default(1),
  perPage: z.coerce.number().int().min(1).max(STAFF_PAGE_MAX).default(STAFF_PAGE_MAX),
});
export type StaffPurchaseListQuery = z.infer<typeof staffPurchaseListQuerySchema>;
```

- [ ] **Step 9: Tampilan staf**

Buat `src/services/packages/staff-view.ts`:

```ts
// src/services/packages/staff-view.ts
/**
 * Tampilan pembelian paket untuk staf (menu "Paket Klien", spec 2026-12-18 §2): pembeli, psikolog,
 * klinik, sisa kuota per item, refund, dan — di rincian — sesi-sesinya. Pembacaan WP dibatch per
 * halaman dan berurutan (max_user_connections kecil di produksi). Bentuknya kontrak FE.
 */
import { DEFAULT_TIMEZONE } from '@/lib/time';
import {
  PURCHASE_STATUS,
  SESSION_QUOTA_STATUS,
  type PurchaseRefundStatus,
  type PurchaseRow,
  type PurchaseStatus,
  type SessionOrigin,
  type SessionQuotaStatus,
} from '@/repositories/package-purchases.repo';
import { findClinicById, type WpClinic } from '@/repositories/wp/clinics.repo';
import { findDoctorById, type WpDoctor } from '@/repositories/wp/doctors.repo';
import { findPatientsByIds, type WpPatient } from '@/repositories/wp/patients.repo';
import { findMappingsByIds, type ClinicServiceRow } from '@/repositories/wp/services.repo';
import { listSessionsByIds, type SessionStatus } from '@/repositories/wp/sessions.repo';
import { formatUsd } from '@/repositories/wp/usd-price-marker';
import { findWpUserContact } from '@/services/approval/store';
import { localDate } from '@/services/booking/booking-policy';
import { lastSchedulableDate } from './policy';
import { keptAmounts, moneyString, purchaseCurrency, refundAmountFor } from './refund';
import { professionalNameOf } from './view';

export type StaffPurchaseItem = {
  id: string;
  serviceName: string;
  durationMinutes: number;
  quantity: number;
  used: number;
  remaining: number;
  available: boolean;
};

export type StaffPurchaseRow = {
  id: string;
  buyer: { patientId: number; name: string; email: string; mobile: string | null };
  packageId: string;
  packageName: string;
  professional: { id: number; name: string };
  clinic: { id: number; name: string };
  status: PurchaseStatus;
  createdAt: string;
  purchasedAt: string | null;
  expiresAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  currency: 'IDR' | 'USD';
  price: number;
  priceUsd: string | null;
  items: StaffPurchaseItem[];
  totalSessions: number;
  remainingSessions: number;
  refundStatus: PurchaseRefundStatus;
  refundAmount: string | null;
};

export type StaffPurchaseSession = {
  appointmentId: number;
  purchaseItemId: string;
  serviceName: string;
  date: string | null;
  startTime: string | null;
  appointmentStatus: SessionStatus | null;
  quotaStatus: SessionQuotaStatus;
  origin: SessionOrigin;
  amount: string;
  createdAt: string;
  resolvedAt: string | null;
};

export type StaffPurchaseDetail = StaffPurchaseRow & {
  sessions: StaffPurchaseSession[];
  refund: {
    status: PurchaseRefundStatus;
    amount: string | null;
    note: string | null;
    refundedAt: string | null;
    closedBy: { id: number; name: string } | null;
  };
  refundPreview: string | null;
  lastDate: string | null;
};

type Lookups = {
  patients: Map<string, WpPatient>;
  doctors: Map<string, WpDoctor | null>;
  clinics: Map<string, WpClinic | null>;
  mappings: Map<string, ClinicServiceRow>;
};

const uniq = (xs: bigint[]): bigint[] => [...new Set(xs.map(String))].map((s) => BigInt(s));

/** Layanan item masih bisa dijadwalkan: ada, aktif, bukan opsi yang dihapus, dan tetap milik psikolog/klinik pembelian. */
export function mappingUsable(
  m: ClinicServiceRow | undefined,
  p: { doctorId: bigint; clinicId: bigint },
): m is ClinicServiceRow {
  return !!m && m.isActive && m.doctorId === p.doctorId && m.clinicId === p.clinicId && m.optionOf?.removed !== true;
}

async function lookups(purchases: PurchaseRow[]): Promise<Lookups> {
  const patients = new Map(
    (await findPatientsByIds(uniq(purchases.map((p) => p.patientId)))).map((p) => [p.id.toString(), p] as const),
  );
  const doctors = new Map<string, WpDoctor | null>();
  for (const id of uniq(purchases.map((p) => p.doctorId))) doctors.set(id.toString(), await findDoctorById(id));
  const clinics = new Map<string, WpClinic | null>();
  for (const id of uniq(purchases.map((p) => p.clinicId))) clinics.set(id.toString(), await findClinicById(id));
  const mappings = new Map(
    (await findMappingsByIds(uniq(purchases.flatMap((p) => p.items.map((i) => i.mappingId))))).map(
      (m) => [m.id.toString(), m] as const,
    ),
  );
  return { patients, doctors, clinics, mappings };
}

function buyerName(p: WpPatient | undefined): string {
  if (!p) return '';
  return [p.firstName, p.lastName].filter(Boolean).join(' ').trim() || p.displayName;
}

function rowOf(p: PurchaseRow, l: Lookups): StaffPurchaseRow {
  const currency = purchaseCurrency(p);
  const items: StaffPurchaseItem[] = p.items.map((i) => {
    const used = i.sessions.filter((s) => s.status !== SESSION_QUOTA_STATUS.RETURNED).length;
    return {
      id: i.id,
      serviceName: i.serviceName,
      durationMinutes: i.durationMinutes,
      quantity: i.quantity,
      used,
      remaining: Math.max(0, i.quantity - used),
      available: mappingUsable(l.mappings.get(i.mappingId.toString()), p),
    };
  });
  const patient = l.patients.get(p.patientId.toString());
  return {
    id: p.id,
    buyer: {
      patientId: Number(p.patientId),
      name: buyerName(patient),
      email: patient?.email ?? '',
      mobile: patient?.mobileNumber ?? null,
    },
    packageId: p.packageId,
    packageName: p.packageName,
    professional: { id: Number(p.doctorId), name: professionalNameOf(l.doctors.get(p.doctorId.toString()) ?? null) },
    clinic: { id: Number(p.clinicId), name: l.clinics.get(p.clinicId.toString())?.name ?? '' },
    status: p.status as PurchaseStatus,
    createdAt: p.createdAt.toISOString(),
    purchasedAt: p.purchasedAt ? p.purchasedAt.toISOString() : null,
    expiresAt: p.expiresAt ? p.expiresAt.toISOString() : null,
    cancelledAt: p.cancelledAt ? p.cancelledAt.toISOString() : null,
    cancelReason: p.cancelReason,
    currency,
    price: p.price,
    priceUsd: p.priceUsd === null ? null : formatUsd(p.priceUsd),
    items,
    totalSessions: items.reduce((n, i) => n + i.quantity, 0),
    remainingSessions: items.reduce((n, i) => n + i.remaining, 0),
    refundStatus: p.refundStatus as PurchaseRefundStatus,
    refundAmount: moneyString(p.refundAmount, currency),
  };
}

export async function staffRows(purchases: PurchaseRow[]): Promise<StaffPurchaseRow[]> {
  if (purchases.length === 0) return [];
  const l = await lookups(purchases);
  return purchases.map((p) => rowOf(p, l));
}

export async function staffDetail(p: PurchaseRow, now: Date = new Date()): Promise<StaffPurchaseDetail> {
  const l = await lookups([p]);
  const row = rowOf(p, l);
  const pairs = p.items.flatMap((item) => item.sessions.map((session) => ({ item, session })));
  const appts = new Map(
    (pairs.length > 0 ? await listSessionsByIds(pairs.map((x) => Number(x.session.appointmentId))) : []).map(
      (r) => [r.id, r] as const,
    ),
  );
  const sessions: StaffPurchaseSession[] = pairs.map(({ item, session }) => {
    const r = appts.get(Number(session.appointmentId));
    return {
      appointmentId: Number(session.appointmentId),
      purchaseItemId: item.id,
      serviceName: item.serviceName,
      date: r?.slotDate ?? null,
      startTime: r?.startTime ? r.startTime.slice(0, 5) : null,
      appointmentStatus: r?.status ?? null,
      quotaStatus: session.status as SessionQuotaStatus,
      origin: session.origin as SessionOrigin,
      amount: moneyString(session.amount, row.currency) ?? '0',
      createdAt: session.createdAt.toISOString(),
      resolvedAt: session.resolvedAt ? session.resolvedAt.toISOString() : null,
    };
  });
  sessions.sort((a, b) =>
    `${a.date ?? '9999-99-99'} ${a.startTime ?? ''}`.localeCompare(`${b.date ?? '9999-99-99'} ${b.startTime ?? ''}`),
  );

  const tz = l.doctors.get(p.doctorId.toString())?.timezone || DEFAULT_TIMEZONE;
  const active = p.status === PURCHASE_STATUS.ACTIVE;
  const closer = p.refundClosedBy !== null ? await findWpUserContact(Number(p.refundClosedBy)) : null;
  return {
    ...row,
    sessions,
    refund: {
      status: row.refundStatus,
      amount: row.refundAmount,
      note: p.refundNote,
      refundedAt: p.refundedAt ? p.refundedAt.toISOString() : null,
      closedBy: p.refundClosedBy !== null ? { id: Number(p.refundClosedBy), name: closer?.name ?? '' } : null,
    },
    refundPreview: active ? moneyString(refundAmountFor(p, keptAmounts(p, appts, now)), row.currency) : null,
    lastDate: active ? lastSchedulableDate(now, p.expiresAt ? localDate(p.expiresAt, tz) : null, tz) : null,
  };
}
```

- [ ] **Step 10: Service staf (daftar dan rincian)**

Buat `src/services/packages/staff.service.ts`:

```ts
// src/services/packages/staff.service.ts
/**
 * Menu "Paket Klien" (spec 2026-12-18 §2): daftar dan rincian pembelian untuk staf. Task berikutnya
 * menambah kirim ulang tautan, tandai refund selesai, dan kuota klien untuk Janji Manual.
 *
 * Cakupan sama dengan layanan (readScopeFor): super semua, admin dan resepsionis kliniknya, psikolog
 * miliknya, pemilik klinik lewat OWNER_ROUTES. Di luar cakupan dijawab sama dengan "tidak ada" (404).
 */
import {
  PURCHASE_REFUND_STATUS,
  findPurchase,
  listPurchasesForStaff,
  type PurchaseRow,
} from '@/repositories/package-purchases.repo';
import { findPatientIdsMatching } from '@/repositories/wp/patients.repo';
import type { ServiceScope } from '@/services/service-catalog/scope';
import type { PackageError } from './errors';
import { inScope } from './service';
import { staffDetail, staffRows, type StaffPurchaseDetail, type StaffPurchaseRow } from './staff-view';
import type { StaffPurchaseListQuery } from './staff-validation';

export const PURCHASE_NOT_FOUND: PackageError = {
  _tag: 'not_found',
  code: 'purchase_not_found',
  message: 'Pembelian paket tidak ditemukan',
};
export const NOT_ACTIVE: PackageError = { _tag: 'conflict', code: 'purchase_not_active', message: 'Paket ini tidak aktif.' };

/** Batas hasil pencarian klien yang dipakai menyaring daftar. */
const SEARCH_PATIENT_LIMIT = 500;

export type StaffPurchasePage = {
  data: StaffPurchaseRow[];
  pagination: { currentPage: number; totalPages: number; totalItems: number; itemsPerPage: number };
};

export async function loadInScope(id: string, scope: ServiceScope): Promise<PurchaseRow> {
  if (scope.empty) throw PURCHASE_NOT_FOUND;
  const p = await findPurchase(id);
  if (!p || !inScope(p, scope)) throw PURCHASE_NOT_FOUND;
  return p;
}

export async function listStaffPurchases(query: StaffPurchaseListQuery, scope: ServiceScope): Promise<StaffPurchasePage> {
  const page = (totalItems: number, data: StaffPurchaseRow[]): StaffPurchasePage => ({
    data,
    pagination: {
      currentPage: query.page,
      totalPages: Math.ceil(totalItems / query.perPage),
      totalItems,
      itemsPerPage: query.perPage,
    },
  });
  if (scope.empty) return page(0, []);

  let patientIds: bigint[] | undefined;
  if (query.q !== undefined) {
    patientIds = await findPatientIdsMatching(query.q, SEARCH_PATIENT_LIMIT);
    if (patientIds.length === 0) return page(0, []);
  }
  if (query.patientId !== undefined) {
    const wanted = BigInt(query.patientId);
    patientIds = patientIds === undefined ? [wanted] : patientIds.filter((id) => id === wanted);
    if (patientIds.length === 0) return page(0, []);
  }

  // Cakupan menang atas query string, seperti listPackages: admin klinik yang meminta klinik lain mendapat kliniknya.
  const { rows, total } = await listPurchasesForStaff({
    clinicId: scope.clinicId ?? undefined,
    doctorId: scope.doctorId ?? (query.doctorId !== undefined ? BigInt(query.doctorId) : undefined),
    status: query.status,
    refundStatus: query.refund === 'needed' ? PURCHASE_REFUND_STATUS.NEEDED : undefined,
    patientIds,
    skip: (query.page - 1) * query.perPage,
    take: query.perPage,
  });
  return page(total, await staffRows(rows));
}

export async function getStaffPurchase(id: string, scope: ServiceScope, now: Date = new Date()): Promise<StaffPurchaseDetail> {
  return staffDetail(await loadInScope(id, scope), now);
}
```

- [ ] **Step 11: Penerjemah galat dan rute**

Buat `src/app/api/v1/package-purchases/errors.ts`:

```ts
// src/app/api/v1/package-purchases/errors.ts
/** Satu penerjemah galat → RFC 7807 untuk rute staf pembelian paket. Kode galat tetap dari service. */
import { NextResponse } from 'next/server';
import { publicPackageErrorResponse } from '@/app/api/v1/public/package-purchases/errors';
import { badRequest, conflict, forbidden, notFound, validationError } from '@/lib/problem-details';
import { isPackageError } from '@/services/packages/errors';

export function staffPurchaseErrorResponse(err: unknown): NextResponse {
  if (isPackageError(err)) {
    switch (err._tag) {
      case 'validation':
        return NextResponse.json(validationError('validation_failed', 'Data tidak sah', undefined, err.errors), { status: 422 });
      case 'unprocessable':
        return NextResponse.json({ ...validationError(err.code, err.message), ...(err.extra ?? {}) }, { status: 422 });
      case 'conflict':
        return NextResponse.json({ ...conflict(err.code, err.message), ...(err.extra ?? {}) }, { status: 409 });
      case 'not_found':
        return NextResponse.json(
          notFound(err.code ?? 'purchase_not_found', err.message ?? 'Pembelian paket tidak ditemukan'),
          { status: 404 },
        );
      case 'forbidden':
        return NextResponse.json(forbidden(err.code, err.message), { status: 403 });
      case 'bad_request':
        return NextResponse.json(badRequest(err.code, err.message), { status: 400 });
    }
  }
  // Plugin/DB sementara (503), plugin menolak (409), dan 500 lainnya: sama dengan rute publik paket.
  return publicPackageErrorResponse(err);
}

export function invalidPurchaseId(): NextResponse {
  return NextResponse.json(badRequest('invalid_purchase_id', 'Id pembelian tidak sah'), { status: 400 });
}
```

Buat `src/app/api/v1/package-purchases/route.ts`:

```ts
/**
 * GET /api/v1/package-purchases — Paket Klien: pembelian paket dalam cakupan peran.
 * Spec: docs/superpowers/specs/2026-12-18-paket-sesi-fase-3-design.md §2
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import type { Actor } from '@/lib/auth';
import { validationError } from '@/lib/problem-details';
import { scopeForRequest } from '@/services/service-catalog/scope';
import { toFieldErrors } from '@/services/service-catalog/validation';
import { listStaffPurchases } from '@/services/packages/staff.service';
import { staffPurchaseListQuerySchema } from '@/services/packages/staff-validation';

export const dynamic = 'force-dynamic';

export const GET = withAuth(async (req: NextRequest, ctx) => {
  const { actor } = ctx as { actor: Actor };
  const parsed = staffPurchaseListQuerySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success) {
    return NextResponse.json(
      validationError('invalid_query', 'Parameter query tidak sah', undefined, toFieldErrors(parsed.error)),
      { status: 422 },
    );
  }
  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;
  return NextResponse.json(await listStaffPurchases(parsed.data, scoped.scope));
});
```

Buat `src/app/api/v1/package-purchases/[id]/route.ts`:

```ts
/**
 * GET /api/v1/package-purchases/{id} — rincian pembelian (sesi, refund, refundPreview). Di luar cakupan 404.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import type { Actor } from '@/lib/auth';
import { scopeForRequest } from '@/services/service-catalog/scope';
import { getStaffPurchase } from '@/services/packages/staff.service';
import { packageIdSchema } from '@/services/packages/validation';
import { invalidPurchaseId, staffPurchaseErrorResponse } from '../errors';

export const dynamic = 'force-dynamic';

type RouteParams = { params: { id: string } };

export const GET = withAuth(async (_req: NextRequest, ctx) => {
  const { actor, params } = ctx as { actor: Actor } & RouteParams;
  if (!packageIdSchema.safeParse(params.id).success) return invalidPurchaseId();
  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;
  try {
    return NextResponse.json({ data: await getStaffPurchase(params.id, scoped.scope) });
  } catch (err) {
    return staffPurchaseErrorResponse(err);
  }
});
```

- [ ] **Step 12: OWNER_ROUTES**

Di `src/lib/auth/owner-routes.ts`, tambahkan setelah baris `rule('/api/v1/service-packages/[a-z0-9]{10,40}', ['GET', 'PUT', 'DELETE']),`:

```ts

  // Pembelian paket klien (Paket Klien, Janji Manual dari kuota) — cakupan sama dengan paket, spec 2026-12-18
  rule('/api/v1/package-purchases', ['GET']),
  rule('/api/v1/package-purchases/[a-z0-9]{10,40}', ['GET']),
  rule('/api/v1/package-purchases/[a-z0-9]{10,40}/(?:resend-link|cancel|refund-done|sessions)', ['POST']),
  rule('/api/v1/package-purchases/[a-z0-9]{10,40}/slots', ['GET']),
  rule(`/api/v1/clients/${ID}/package-quota`, ['GET']),
```

- [ ] **Step 13: Jalankan tes untuk memastikan lolos**

Run: `npx vitest run tests/services/package-purchases-staff.service.test.ts tests/services/package-purchases.routes.test.ts tests/lib/auth/owner-routes.test.ts tests/integration/packages/fase-3.test.ts tests/services/packages.routes-roles.test.ts && npx tsc --noEmit`
Expected: semua PASS; tsc 0 error.

- [ ] **Step 14: Commit**

```bash
git add src/repositories/wp/patients.repo.ts src/repositories/package-purchases.repo.ts src/services/packages/service.ts src/services/packages/staff-validation.ts src/services/packages/staff-view.ts src/services/packages/staff.service.ts src/app/api/v1/package-purchases src/lib/auth/owner-routes.ts tests/helpers/staff-request.ts tests/services/package-purchases-staff.service.test.ts tests/services/package-purchases.routes.test.ts tests/lib/auth/owner-routes.test.ts tests/integration/packages/fase-3.test.ts
git commit -m "feat(paket-sesi): API staf Paket Klien — daftar dan rincian pembelian

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Kirim ulang tautan

**Files:**
- Modify: `src/services/packages/paid.service.ts` (`deliverPackageConfirmation`, `sendPackageConfirmation`)
- Modify: `src/services/packages/errors.ts` (`ResendRateLimitedError`, `ConfirmationEmailFailedError`)
- Modify: `src/repositories/package-purchases.repo.ts` (`listPurchaseAuditTimes`)
- Modify: `src/services/packages/staff.service.ts` (`resendPurchaseLink`)
- Modify: `src/app/api/v1/package-purchases/errors.ts`
- Create: `src/app/api/v1/package-purchases/[id]/resend-link/route.ts`
- Modify: `tests/services/package-purchases-staff.service.test.ts`, `tests/services/packages-paid.service.test.ts`
- Create: `tests/services/package-purchases-actions.routes.test.ts`

**Interfaces:**
- Consumes: `loadInScope`, `NOT_ACTIVE` (Task 6); `findWpUserContact`; `logging.audit`.
- Produces:
  - `type ConfirmationDelivery = 'sent' | 'no_email' | 'failed'`; `deliverPackageConfirmation(purchaseId: string, now?: Date): Promise<ConfirmationDelivery>` (tidak pernah melempar, tidak menandai). `sendPackageConfirmation` tetap ada, kini memanggilnya lalu `markConfirmationSent` bila `'sent'`.
  - `class ResendRateLimitedError extends Error { retryAfterSeconds: number }`, `class ConfirmationEmailFailedError extends Error` di `src/services/packages/errors.ts`.
  - `listPurchaseAuditTimes(action: string, purchaseId: string, since: Date): Promise<Date[]>` (naik).
  - `RESEND_LIMIT_PER_HOUR = 3`, `LINK_RESENT_ACTION = 'package_purchase.link_resent'`, `resendPurchaseLink(id: string, scope: ServiceScope, actor: Actor, now?: Date): Promise<{ sentTo: string }>`.
  - Berkas tes rute `tests/services/package-purchases-actions.routes.test.ts` dengan mock `staff.service` (`resendPurchaseLink`, `markPurchaseRefunded`, `packageQuotaForClient`) dan helper `actionCall(handler, role, opts)`; Task 8, 9, 10 menambah `describe`.

- [ ] **Step 1: Tulis tes yang gagal**

Di `tests/services/package-purchases-staff.service.test.ts`, tambahkan impor setelah impor `staff-validation`:

```ts
import { ConfirmationEmailFailedError, ResendRateLimitedError } from '@/services/packages/errors';
```

lalu tambahkan di akhir berkas:

```ts
describe('resendPurchaseLink (spec 2026-12-18 §2)', () => {
  beforeEach(() => {
    repo.listPurchaseAuditTimes.mockResolvedValue([]);
    store.findWpUserContact.mockResolvedValue({ email: 'ada@contoh.test', name: 'Ada' });
    paid.deliverPackageConfirmation.mockResolvedValue('sent');
  });

  it('active: email konfirmasi fase 2 (tautan yang sama) dikirim ulang, audit dicatat', async () => {
    expect(await staff.resendPurchaseLink(PUR, scope(4n, null), ACTOR, NOW)).toEqual({ sentTo: 'ada@contoh.test' });
    expect(paid.deliverPackageConfirmation).toHaveBeenCalledWith(PUR, NOW);
    expect(repo.listPurchaseAuditTimes).toHaveBeenCalledWith('package_purchase.link_resent', PUR, new Date(NOW.getTime() - 3_600_000));
    expect(log.logging.audit).toHaveBeenCalledWith(
      'package_purchase.link_resent',
      expect.objectContaining({ userId: 'u-admin', resource: 'package_purchase', resourceId: PUR }),
    );
  });

  it.each(['pending_payment', 'expired', 'completed', 'cancelled'])('%s: 409 purchase_not_active', async (status) => {
    repo.findPurchase.mockResolvedValue(purchase({ status }));
    await expect(staff.resendPurchaseLink(PUR, scope(null, null), ACTOR, NOW)).rejects.toMatchObject({ code: 'purchase_not_active' });
    expect(paid.deliverPackageConfirmation).not.toHaveBeenCalled();
  });

  it('sudah 3 kali dalam sejam: ResendRateLimitedError sampai yang tertua keluar jendela', async () => {
    repo.listPurchaseAuditTimes.mockResolvedValue([
      new Date(NOW.getTime() - 50 * 60_000),
      new Date(NOW.getTime() - 20 * 60_000),
      new Date(NOW.getTime() - 5 * 60_000),
    ]);
    const err = await staff.resendPurchaseLink(PUR, scope(null, null), ACTOR, NOW).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ResendRateLimitedError);
    expect((err as ResendRateLimitedError).retryAfterSeconds).toBe(600);
    expect(paid.deliverPackageConfirmation).not.toHaveBeenCalled();
  });

  it('klien tanpa email: 422 client_has_no_email', async () => {
    store.findWpUserContact.mockResolvedValue(null);
    await expect(staff.resendPurchaseLink(PUR, scope(null, null), ACTOR, NOW)).rejects.toMatchObject({ code: 'client_has_no_email' });
  });

  it('pengirim gagal: ConfirmationEmailFailedError, tanpa audit', async () => {
    paid.deliverPackageConfirmation.mockResolvedValue('failed');
    await expect(staff.resendPurchaseLink(PUR, scope(null, null), ACTOR, NOW)).rejects.toBeInstanceOf(ConfirmationEmailFailedError);
    expect(log.logging.audit).not.toHaveBeenCalled();
  });
});
```

Di `tests/services/packages-paid.service.test.ts`, ganti `import { applyPaidSideEffectsPackage } from '@/services/packages/paid.service';` dengan:

```ts
import { applyPaidSideEffectsPackage, deliverPackageConfirmation } from '@/services/packages/paid.service';
```

dan tambahkan di akhir berkas:

```ts
describe('deliverPackageConfirmation (fase 3: juga dipakai kirim ulang tautan)', () => {
  it('no_email / failed / sent, dan tidak pernah menandai confirmationSentAt', async () => {
    repo.findPurchase.mockResolvedValue(purchase('active'));
    view.purchaseView.mockResolvedValue({ packageName: 'Paket Terapi 4 Sesi', professionalName: 'Dianda', sessions: [], items: [{ remaining: 4 }] });
    bahasa.findPatientLanguage.mockResolvedValue('id');
    store.findWpUserContact.mockResolvedValueOnce(null);
    expect(await deliverPackageConfirmation(PUR, NOW)).toBe('no_email');
    store.findWpUserContact.mockResolvedValue({ email: 'ada@contoh.test', name: 'Ada' });
    email.sendEmail.mockResolvedValueOnce({ ok: false });
    expect(await deliverPackageConfirmation(PUR, NOW)).toBe('failed');
    email.sendEmail.mockResolvedValueOnce({ ok: true });
    expect(await deliverPackageConfirmation(PUR, NOW)).toBe('sent');
    expect(email.sendEmail).toHaveBeenLastCalledWith(expect.objectContaining({ to: 'ada@contoh.test', template: 'package_confirmation' }));
    expect(repo.markConfirmationSent).not.toHaveBeenCalled();
  });
});
```

Buat `tests/services/package-purchases-actions.routes.test.ts`:

```ts
/**
 * Rute aksi staf Paket Klien: kirim ulang tautan, batal (Task 8), refund selesai (Task 9), kuota klien
 * (Task 10). JWT asli; service dan cakupan dipalsukan. Spec 2026-12-18 §2.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServiceScope } from '@/services/service-catalog/scope';
import { ConfirmationEmailFailedError, ResendRateLimitedError } from '@/services/packages/errors';
import { callRoute, type Role } from '../helpers/staff-request';

vi.mock('@/services/service-catalog/scope', async (orig) => ({
  ...(await orig<typeof import('@/services/service-catalog/scope')>()),
  scopeForRequest: vi.fn(),
}));
const svc = vi.hoisted(() => ({ resendPurchaseLink: vi.fn(), markPurchaseRefunded: vi.fn(), packageQuotaForClient: vi.fn() }));
vi.mock('@/services/packages/staff.service', () => svc);

import { scopeForRequest } from '@/services/service-catalog/scope';
import * as resend from '@/app/api/v1/package-purchases/[id]/resend-link/route';

const PUR = 'clpembelian000000000000001';
const SCOPE: ServiceScope = { clinicId: 4n, doctorId: null, empty: false };

function actionCall(handler: unknown, role: Role | null, opts: { action: string; body?: unknown; id?: string }) {
  const id = opts.id ?? PUR;
  return callRoute(handler, { method: 'POST', path: `/api/v1/package-purchases/${id}/${opts.action}`, role, body: opts.body, params: { id } });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(scopeForRequest).mockResolvedValue({ scope: SCOPE });
});

describe('POST …/resend-link', () => {
  it('tanpa Authorization: 401', async () => {
    expect((await actionCall(resend.POST, null, { action: 'resend-link' })).status).toBe(401);
    expect(svc.resendPurchaseLink).not.toHaveBeenCalled();
  });

  it.each<Role>(['SUPER_ADMIN', 'CLINIC_ADMIN', 'RECEPTIONIST', 'PROFESSIONAL'])('%s: 200 { data: { sentTo } }', async (role) => {
    svc.resendPurchaseLink.mockResolvedValue({ sentTo: 'ada@contoh.test' });
    const res = await actionCall(resend.POST, role, { action: 'resend-link' });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ data: { sentTo: 'ada@contoh.test' } });
    expect(svc.resendPurchaseLink).toHaveBeenCalledWith(PUR, SCOPE, expect.objectContaining({ role }));
  });

  it('batas per jam: 429 resend_rate_limited dengan Retry-After', async () => {
    svc.resendPurchaseLink.mockRejectedValue(new ResendRateLimitedError(600));
    const res = await actionCall(resend.POST, 'CLINIC_ADMIN', { action: 'resend-link' });
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('600');
    expect(res.json).toMatchObject({ code: 'resend_rate_limited', retryAfter: 600 });
  });

  it('pengirim gagal: 502 confirmation_email_failed; tidak aktif: 409 purchase_not_active', async () => {
    svc.resendPurchaseLink.mockRejectedValueOnce(new ConfirmationEmailFailedError());
    expect((await actionCall(resend.POST, 'CLINIC_ADMIN', { action: 'resend-link' })).json.code).toBe('confirmation_email_failed');
    svc.resendPurchaseLink.mockRejectedValueOnce({ _tag: 'conflict', code: 'purchase_not_active', message: 'Paket ini tidak aktif.' });
    const res = await actionCall(resend.POST, 'CLINIC_ADMIN', { action: 'resend-link' });
    expect(res.status).toBe(409);
    expect(res.json.code).toBe('purchase_not_active');
  });

  it('id bukan cuid: 400 invalid_purchase_id', async () => {
    const res = await actionCall(resend.POST, 'CLINIC_ADMIN', { action: 'resend-link', id: 'BUKAN' });
    expect(res.status).toBe(400);
    expect(res.json.code).toBe('invalid_purchase_id');
  });
});
```

- [ ] **Step 2: Jalankan tes untuk memastikan gagal**

Run: `npx vitest run tests/services/package-purchases-staff.service.test.ts tests/services/packages-paid.service.test.ts tests/services/package-purchases-actions.routes.test.ts`
Expected: FAIL — `ResendRateLimitedError` tidak diekspor, `deliverPackageConfirmation is not a function`, rute `resend-link` belum ada.

- [ ] **Step 3: Kelas galat 429 dan 502**

Di akhir `src/services/packages/errors.ts`, tambahkan:

```ts
/**
 * 429 kirim ulang tautan (spec 2026-12-18 §2). Kelas, bukan PackageError: penerjemah rute fase 1 dan
 * publik men-switch PackageError secara lengkap dan tidak mengenal 429/502.
 */
export class ResendRateLimitedError extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super('resend_rate_limited');
  }
}

/** 502: pengirim email menolak atau gagal saat kirim ulang tautan. */
export class ConfirmationEmailFailedError extends Error {
  constructor() {
    super('confirmation_email_failed');
  }
}
```

- [ ] **Step 4: Pisahkan pengiriman email konfirmasi dari penandaannya**

Di `src/services/packages/paid.service.ts`, ganti seluruh fungsi `sendPackageConfirmation` dengan:

```ts
export type ConfirmationDelivery = 'sent' | 'no_email' | 'failed';

/**
 * Kirim email konfirmasi paket (dengan tautan penjadwalan) sekali, tanpa menandai apa pun. Tidak pernah
 * melempar. Dipakai jalur lunas (lewat sendPackageConfirmation) dan "Kirim ulang tautan" staf
 * (spec 2026-12-18 §2), yang mengirim TAUTAN YANG SAMA: token tautan deterministik per pembelian.
 */
export async function deliverPackageConfirmation(purchaseId: string, now: Date = new Date()): Promise<ConfirmationDelivery> {
  try {
    const purchase = await findPurchase(purchaseId);
    if (!purchase) return 'failed';
    const contact = await findWpUserContact(Number(purchase.patientId));
    if (!contact) {
      await logging.warn('package: klien tanpa email — konfirmasi paket tidak terkirim', {
        resource: 'package_purchase',
        resourceId: purchaseId,
      });
      return 'no_email';
    }
    const view = await purchaseView(purchase, now);
    const doctor = await findDoctorById(purchase.doctorId);
    const tz = doctor?.timezone || DEFAULT_TIMEZONE;
    const language = await findPatientLanguage(Number(purchase.patientId));
    const scheduledRows = view.sessions.filter((s) => s.status === SESSION_QUOTA_STATUS.SCHEDULED && s.date && s.startTime);
    const fmt = (s: (typeof scheduledRows)[number]) => {
      const w = formatWaktu(buildUtcDateTime(s.date!, toMinutes(s.startTime!), tz), tz, language);
      return { serviceName: s.serviceName, tanggal: w.tanggal, jam: w.jam };
    };
    // Janji PENDING milik pembelian aktif = ditahan untuk persetujuan psikolog, belum terjadwal.
    const held = (s: (typeof scheduledRows)[number]) => s.appointmentStatus === SESSION_STATUS.PENDING;
    const sessions = scheduledRows.filter((s) => !held(s)).map(fmt);
    const awaitingApproval = scheduledRows.filter(held).map(fmt);
    const built = buildPackageConfirmationEmail(
      {
        clientName: contact.name,
        packageName: view.packageName,
        professionalName: view.professionalName,
        sessions,
        awaitingApproval,
        remaining: view.items.reduce((n, i) => n + i.remaining, 0),
        expiresOn: purchase.expiresAt ? formatWaktu(purchase.expiresAt, tz, language).tanggal : null,
        link: `${getPublicAppUrl()}/paket/${scheduleTokenFor(purchase.id)}`,
      },
      language,
    );
    const sent = await sendEmail({ to: contact.email, subject: built.subject, html: built.html, text: built.text, template: 'package_confirmation' });
    if (sent && sent.ok === false) {
      await logging.error('package: email konfirmasi paket ditolak pengirim', sent, { resource: 'package_purchase', resourceId: purchaseId });
      return 'failed';
    }
    return 'sent';
  } catch (err) {
    await logging.error('package: email konfirmasi paket gagal', err, { resource: 'package_purchase', resourceId: purchaseId });
    return 'failed';
  }
}

export async function sendPackageConfirmation(purchaseId: string, now: Date = new Date()): Promise<void> {
  if ((await deliverPackageConfirmation(purchaseId, now)) !== 'sent') return;
  // Ditandai hanya setelah terkirim; gagal kirim membiarkannya NULL supaya panggilan berikutnya mengulang.
  // Proses yang mati di antara kirim dan tanda ini mengirim satu email dobel: diterima.
  try {
    await markConfirmationSent(purchaseId, now);
  } catch (err) {
    await logging.error('package: email konfirmasi paket gagal', err, { resource: 'package_purchase', resourceId: purchaseId });
  }
}
```

- [ ] **Step 5: Hitungan audit untuk batas per jam**

Di `src/repositories/package-purchases.repo.ts`, tambahkan setelah `listPurchasesForStaff`:

```ts
/**
 * Waktu baris audit `action` untuk pembelian ini sejak `since`, naik. Batas kirim ulang tautan dihitung
 * dari sini (indeks log_entries (action, occurredAt)), supaya berlaku lintas worker Passenger.
 */
export async function listPurchaseAuditTimes(action: string, purchaseId: string, since: Date): Promise<Date[]> {
  const rows = await prisma.logEntry.findMany({
    where: { action, resource: 'package_purchase', resourceId: purchaseId, occurredAt: { gte: since } },
    select: { occurredAt: true },
    orderBy: { occurredAt: 'asc' },
    take: 20,
  });
  return rows.map((r) => r.occurredAt);
}
```

- [ ] **Step 6: `resendPurchaseLink`**

Di `src/services/packages/staff.service.ts`:

(a) Ganti blok impor repo dengan:

```ts
import type { Actor } from '@/lib/auth';
import { logging } from '@/lib/logging';
import {
  PURCHASE_REFUND_STATUS,
  PURCHASE_STATUS,
  findPurchase,
  listPurchaseAuditTimes,
  listPurchasesForStaff,
  type PurchaseRow,
} from '@/repositories/package-purchases.repo';
import { findWpUserContact } from '@/services/approval/store';
import { deliverPackageConfirmation } from './paid.service';
import { ConfirmationEmailFailedError, ResendRateLimitedError } from './errors';
```

(b) Tambahkan di akhir berkas:

```ts
/* ------------------------------------------------------------------ */
/* Kirim ulang tautan                                                  */
/* ------------------------------------------------------------------ */

/** Paling banyak 3 kali per pembelian per jam (spec 2026-12-18 §2). */
export const RESEND_LIMIT_PER_HOUR = 3;
export const LINK_RESENT_ACTION = 'package_purchase.link_resent';
const HOUR_MS = 3_600_000;
const NO_EMAIL: PackageError = {
  _tag: 'unprocessable',
  code: 'client_has_no_email',
  message: 'Klien ini tidak punya email, jadi tautan tidak bisa dikirim.',
};

/**
 * Kirim ulang email konfirmasi paket dengan TAUTAN YANG SAMA (keputusan 1 spec fase 3: tautan tidak
 * bisa dicabut; tautan yang bocor hanya bisa dimatikan dengan membatalkan pembeliannya). Hanya untuk
 * pembelian active. Semua peran staf dalam cakupan boleh.
 */
export async function resendPurchaseLink(
  id: string,
  scope: ServiceScope,
  actor: Actor,
  now: Date = new Date(),
): Promise<{ sentTo: string }> {
  const p = await loadInScope(id, scope);
  if (p.status !== PURCHASE_STATUS.ACTIVE) throw NOT_ACTIVE;

  const recent = await listPurchaseAuditTimes(LINK_RESENT_ACTION, p.id, new Date(now.getTime() - HOUR_MS));
  if (recent.length >= RESEND_LIMIT_PER_HOUR) {
    // Boleh lagi saat kiriman yang membuat jumlahnya mencapai batas keluar dari jendela satu jam.
    const oldest = recent[recent.length - RESEND_LIMIT_PER_HOUR];
    throw new ResendRateLimitedError(Math.max(1, Math.ceil((oldest.getTime() + HOUR_MS - now.getTime()) / 1000)));
  }

  const contact = await findWpUserContact(Number(p.patientId));
  if (!contact) throw NO_EMAIL;
  const outcome = await deliverPackageConfirmation(p.id, now);
  if (outcome === 'no_email') throw NO_EMAIL;
  if (outcome !== 'sent') throw new ConfirmationEmailFailedError();

  await logging.audit(LINK_RESENT_ACTION, {
    userId: actor.id,
    resource: 'package_purchase',
    resourceId: p.id,
    action: LINK_RESENT_ACTION,
    metadata: { to: contact.email },
  });
  return { sentTo: contact.email };
}
```

- [ ] **Step 7: Rute dan pemetaan galat**

Di `src/app/api/v1/package-purchases/errors.ts`:

(a) Ganti impor `problem-details` dan `errors` dengan:

```ts
import { badGateway, badRequest, conflict, forbidden, notFound, tooManyRequests, validationError } from '@/lib/problem-details';
import { ConfirmationEmailFailedError, ResendRateLimitedError, isPackageError } from '@/services/packages/errors';
```

(b) Ganti:

```ts
  // Plugin/DB sementara (503), plugin menolak (409), dan 500 lainnya: sama dengan rute publik paket.
  return publicPackageErrorResponse(err);
```

dengan:

```ts
  if (err instanceof ResendRateLimitedError) {
    const p = tooManyRequests(
      'resend_rate_limited',
      err.retryAfterSeconds,
      'Tautan sudah dikirim ulang 3 kali dalam satu jam terakhir. Coba lagi nanti.',
    );
    return NextResponse.json(p, { status: 429, headers: { 'Retry-After': String(err.retryAfterSeconds) } });
  }
  if (err instanceof ConfirmationEmailFailedError) {
    return NextResponse.json(badGateway('confirmation_email_failed', 'Email gagal dikirim. Coba lagi sebentar.'), { status: 502 });
  }
  // Plugin/DB sementara (503), plugin menolak (409), dan 500 lainnya: sama dengan rute publik paket.
  return publicPackageErrorResponse(err);
```

Buat `src/app/api/v1/package-purchases/[id]/resend-link/route.ts`:

```ts
/**
 * POST /api/v1/package-purchases/{id}/resend-link — kirim ulang email konfirmasi paket dengan tautan
 * yang sama. Hanya pembelian active; 3 kali per pembelian per jam. Spec 2026-12-18 §2.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import type { Actor } from '@/lib/auth';
import { scopeForRequest } from '@/services/service-catalog/scope';
import { resendPurchaseLink } from '@/services/packages/staff.service';
import { packageIdSchema } from '@/services/packages/validation';
import { invalidPurchaseId, staffPurchaseErrorResponse } from '../../errors';

export const dynamic = 'force-dynamic';

type RouteParams = { params: { id: string } };

export const POST = withAuth(async (_req: NextRequest, ctx) => {
  const { actor, params } = ctx as { actor: Actor } & RouteParams;
  if (!packageIdSchema.safeParse(params.id).success) return invalidPurchaseId();
  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;
  try {
    return NextResponse.json({ data: await resendPurchaseLink(params.id, scoped.scope, actor) });
  } catch (err) {
    return staffPurchaseErrorResponse(err);
  }
});
```

- [ ] **Step 8: Jalankan tes untuk memastikan lolos**

Run: `npx vitest run tests/services/package-purchases-staff.service.test.ts tests/services/packages-paid.service.test.ts tests/services/package-purchases-actions.routes.test.ts tests/services/package-purchases.routes.test.ts tests/services/packages-reconcile.test.ts && npx tsc --noEmit`
Expected: semua PASS; tsc 0 error.

- [ ] **Step 9: Commit**

```bash
git add src/services/packages/paid.service.ts src/services/packages/errors.ts src/repositories/package-purchases.repo.ts src/services/packages/staff.service.ts src/app/api/v1/package-purchases tests/services/package-purchases-staff.service.test.ts tests/services/packages-paid.service.test.ts tests/services/package-purchases-actions.routes.test.ts
git commit -m "feat(paket-sesi): kirim ulang tautan paket oleh staf (tautan sama, 3 kali per jam)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Batalkan pembelian oleh admin (refund terhitung, kunci baris, sapuan rekonsiliasi)

**Files:**
- Modify: `src/repositories/package-purchases.repo.ts` (`STAFF_CANCEL_REASON`, `cancelActivePurchaseLocked`, `listScheduledSessionsOfCancelledPurchases`)
- Modify: `src/services/packages/unpaid.ts` (`PurchaseCancelReason`)
- Modify: `src/services/packages/paid.service.ts` (penjaga dibayar-setelah-batal)
- Modify: `src/services/packages/reconcile.service.ts` (sapuan pembelian batal staf)
- Modify: `src/services/packages/staff-validation.ts` (`cancelPurchaseBodySchema`)
- Create: `src/services/packages/staff-cancel.service.ts`
- Create: `src/app/api/v1/package-purchases/[id]/cancel/route.ts`
- Create: `tests/services/package-purchases-cancel.service.test.ts`
- Modify: `tests/services/package-purchases-actions.routes.test.ts`, `tests/services/packages-reconcile.test.ts`, `tests/services/packages-paid.service.test.ts`, `tests/integration/packages/fase-3.test.ts`, `tests/integration/packages/fase-2.test.ts`

**Interfaces:**
- Consumes: `loadInScope` (Task 6), `staffDetail` (Task 6), `keptAmounts`/`refundAmountFor`/`sessionStarted` (Task 3), `cancelPurchaseIfUnpaid`, `cancelPackageAppointment`, `resolveSession`, `PURCHASE_REFUND_STATUS`.
- Produces:
  - `STAFF_CANCEL_REASON = 'staff'` (repo).
  - `type StaffCancelResult = { ok: true; purchase: PurchaseRow; refundAmount: Prisma.Decimal } | { ok: false; status: string | null }`; `cancelActivePurchaseLocked(id: string, at: Date, refundFor: (locked: PurchaseRow) => Prisma.Decimal): Promise<StaffCancelResult>`.
  - `listScheduledSessionsOfCancelledPurchases(limit)` kini mengembalikan juga `cancelReason: string | null` dan `cancelledAt: Date | null`.
  - `PurchaseCancelReason` mencakup `'staff'`.
  - `cancelPurchaseBodySchema` (`{ reason: string 3–500 }`).
  - `STAFF_CANCELLED_ACTION = 'package_purchase.staff_cancelled'`, `type StaffCancelOutcome = { purchase: StaffPurchaseDetail; failedAppointmentIds: number[] }`, `cancelPurchaseByStaff(id: string, scope: ServiceScope, actor: Actor, reason: string, now?: Date): Promise<StaffCancelOutcome>`.

- [ ] **Step 1: Tulis tes service yang gagal**

Buat `tests/services/package-purchases-cancel.service.test.ts`:

```ts
/**
 * Batal pembelian oleh admin (spec 2026-12-18 §2): pending_payment lewat jalur tak-dibayar, active
 * dengan refund terhitung di bawah kunci, sesi yang belum mulai dibatalkan satu per satu, sesi yang
 * sudah mulai dibiarkan, dan satu janji gagal tidak menggagalkan pembatalan.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import type { Actor } from '@/lib/auth';
import type { ServiceScope } from '@/services/service-catalog/scope';

const repo = vi.hoisted(() => ({ findPurchase: vi.fn(), cancelActivePurchaseLocked: vi.fn(), resolveSession: vi.fn() }));
vi.mock('@/repositories/package-purchases.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/package-purchases.repo')>()), ...repo }));
const sessions = vi.hoisted(() => ({ listSessionsByIds: vi.fn() }));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()),
  listSessionsByIds: (...a: unknown[]) => sessions.listSessionsByIds(...a),
}));
const appts = vi.hoisted(() => ({ cancelPackageAppointment: vi.fn() }));
vi.mock('@/services/packages/appointments', () => appts);
const unpaid = vi.hoisted(() => ({ cancelPurchaseIfUnpaid: vi.fn() }));
vi.mock('@/services/packages/unpaid', () => unpaid);
const view = vi.hoisted(() => ({ staffDetail: vi.fn() }));
vi.mock('@/services/packages/staff-view', async (orig) => ({ ...(await orig<typeof import('@/services/packages/staff-view')>()), ...view }));
const log = vi.hoisted(() => ({ audit: vi.fn(), logging: { audit: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import { cancelPurchaseByStaff } from '@/services/packages/staff-cancel.service';

const NOW = new Date('2026-12-18T03:00:00Z'); // 10:00 WIB
const PUR = 'clpembelian000000000000001';
const ACTOR = { id: 'u-admin', role: 'CLINIC_ADMIN', practiceId: null } as Actor;
const SCOPE: ServiceScope = { clinicId: 4n, doctorId: null, empty: false };

const ses = (appointmentId: number, status: string) => ({
  id: `s${appointmentId}`, appointmentId: BigInt(appointmentId), status, amount: new Prisma.Decimal(375000), origin: 'link',
});
const purchase = (over: Record<string, unknown> = {}) => ({
  id: PUR, status: 'active', doctorId: 34n, clinicId: 4n, patientId: 522n, currency: 'IDR', price: 1_500_000, priceUsd: null,
  items: [{ id: 'it1', quantity: 4, sessions: [ses(901, 'consumed'), ses(902, 'scheduled'), ses(903, 'scheduled'), ses(904, 'returned')] }],
  ...over,
});
const rows = [
  { id: 902, slotDate: '2026-12-18', startTime: '09:30:00', timezone: 'Asia/Jakarta', status: 'BOOKED' }, // sudah mulai
  { id: 903, slotDate: '2026-12-22', startTime: '10:00:00', timezone: 'Asia/Jakarta', status: 'BOOKED' }, // akan datang
];

beforeEach(() => {
  vi.clearAllMocks();
  repo.findPurchase.mockResolvedValue(purchase());
  repo.resolveSession.mockResolvedValue(true);
  sessions.listSessionsByIds.mockResolvedValue(rows);
  appts.cancelPackageAppointment.mockResolvedValue(undefined);
  view.staffDetail.mockImplementation(async (p: { id: string; status: string }) => ({ id: p.id, status: p.status }));
  repo.cancelActivePurchaseLocked.mockImplementation(async (_id: string, _at: Date, refundFor: (p: unknown) => Prisma.Decimal) => {
    const locked = purchase();
    const refundAmount = refundFor(locked);
    return { ok: true, purchase: { ...locked, status: 'cancelled', cancelReason: 'staff', refundAmount, refundStatus: 'NEEDED' }, refundAmount };
  });
});

describe('active', () => {
  it('refund = harga − consumed − sesi yang sudah mulai; sesi akan datang dibatalkan → returned; audit', async () => {
    const out = await cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'Klien pindah kota', NOW);
    expect(repo.cancelActivePurchaseLocked).toHaveBeenCalledWith(PUR, NOW, expect.any(Function));
    const { refundAmount } = await repo.cancelActivePurchaseLocked.mock.results[0].value;
    expect((refundAmount as Prisma.Decimal).toFixed(0)).toBe('750000');
    expect(appts.cancelPackageAppointment).toHaveBeenCalledTimes(1);
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(903, 'u-admin', NOW);
    expect(repo.resolveSession).toHaveBeenCalledTimes(1);
    expect(repo.resolveSession).toHaveBeenCalledWith('s903', 'returned', NOW);
    expect(log.logging.audit).toHaveBeenCalledWith(
      'package_purchase.staff_cancelled',
      expect.objectContaining({
        userId: 'u-admin',
        resourceId: PUR,
        metadata: expect.objectContaining({ from: 'active', reason: 'Klien pindah kota', refundAmount: '750000.00', failedAppointmentIds: [] }),
      }),
    );
    expect(out).toEqual({ purchase: { id: PUR, status: 'active' }, failedAppointmentIds: [] });
  });

  it('janji WP dibaca SEBELUM transaksi (tidak ada query di luar tx di dalam callback)', async () => {
    await cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW);
    expect(sessions.listSessionsByIds.mock.invocationCallOrder[0]).toBeLessThan(repo.cancelActivePurchaseLocked.mock.invocationCallOrder[0]);
  });

  it('satu janji gagal dibatalkan: dicatat, sesinya tetap scheduled, pembatalan tetap sukses', async () => {
    appts.cancelPackageAppointment.mockRejectedValue(new Error('plugin 503'));
    const out = await cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW);
    expect(out.failedAppointmentIds).toEqual([903]);
    expect(repo.resolveSession).not.toHaveBeenCalled();
    expect(log.logging.error).toHaveBeenCalled();
  });

  it('janji yang sudah CANCELLED atau hilang di KiviCare: langsung returned tanpa plugin', async () => {
    sessions.listSessionsByIds.mockResolvedValue([{ ...rows[0] }, { ...rows[1], status: 'CANCELLED' }]);
    await cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW);
    expect(appts.cancelPackageAppointment).not.toHaveBeenCalled();
    expect(repo.resolveSession).toHaveBeenCalledWith('s903', 'returned', NOW);
  });

  it('kalah balapan (status sudah berubah di bawah kunci): 409 purchase_not_cancellable', async () => {
    repo.cancelActivePurchaseLocked.mockResolvedValue({ ok: false, status: 'cancelled' });
    await expect(cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW)).rejects.toMatchObject({ code: 'purchase_not_cancellable' });
    expect(appts.cancelPackageAppointment).not.toHaveBeenCalled();
  });
});

describe('pending_payment', () => {
  beforeEach(() => repo.findPurchase.mockResolvedValue(purchase({ status: 'pending_payment' })));

  it('lewat jalur batal-tak-dibayar dengan alasan staff; tanpa refund', async () => {
    unpaid.cancelPurchaseIfUnpaid.mockResolvedValue(true);
    repo.findPurchase.mockResolvedValueOnce(purchase({ status: 'pending_payment' })).mockResolvedValue(purchase({ status: 'cancelled' }));
    const out = await cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW);
    expect(unpaid.cancelPurchaseIfUnpaid).toHaveBeenCalledWith(PUR, 'staff', NOW);
    expect(repo.cancelActivePurchaseLocked).not.toHaveBeenCalled();
    expect(log.logging.audit).toHaveBeenCalledWith('package_purchase.staff_cancelled', expect.objectContaining({ metadata: expect.objectContaining({ from: 'pending_payment', refundAmount: null }) }));
    expect(out.purchase).toEqual({ id: PUR, status: 'cancelled' });
  });

  it('pembayaran sedang berjalan: 409 payment_in_progress', async () => {
    unpaid.cancelPurchaseIfUnpaid.mockResolvedValue(false);
    await expect(cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW)).rejects.toMatchObject({ code: 'payment_in_progress' });
  });

  it('lunas di antara baca dan batal: memakai jalur active', async () => {
    unpaid.cancelPurchaseIfUnpaid.mockResolvedValue(false);
    repo.findPurchase.mockResolvedValueOnce(purchase({ status: 'pending_payment' })).mockResolvedValue(purchase({ status: 'active' }));
    await cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW);
    expect(repo.cancelActivePurchaseLocked).toHaveBeenCalled();
  });

  it('pelepasan janji melempar SETELAH status cancelled tertulis: tetap sukses, janji yang tertinggal dilaporkan', async () => {
    unpaid.cancelPurchaseIfUnpaid.mockRejectedValue(new Error('package: pembatalan janji gagal untuk appointment 903'));
    repo.findPurchase
      .mockResolvedValueOnce(purchase({ status: 'pending_payment' }))
      .mockResolvedValue(purchase({ status: 'cancelled', items: [{ id: 'it1', quantity: 4, sessions: [ses(903, 'scheduled')] }] }));
    const out = await cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW);
    expect(out.failedAppointmentIds).toEqual([903]);
  });
});

describe('status lain dan cakupan', () => {
  it.each(['expired', 'completed', 'cancelled'])('%s: 409 purchase_not_cancellable', async (status) => {
    repo.findPurchase.mockResolvedValue(purchase({ status }));
    await expect(cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW)).rejects.toMatchObject({ code: 'purchase_not_cancellable' });
  });

  it('klinik lain: 404 purchase_not_found', async () => {
    await expect(cancelPurchaseByStaff(PUR, { clinicId: 5n, doctorId: null, empty: false }, ACTOR, 'alasan uji', NOW)).rejects.toMatchObject({ code: 'purchase_not_found' });
  });
});
```

Di `tests/services/package-purchases-actions.routes.test.ts`:

(a) Tambahkan setelah `vi.mock('@/services/packages/staff.service', () => svc);`:

```ts
const cancelSvc = vi.hoisted(() => ({ cancelPurchaseByStaff: vi.fn() }));
vi.mock('@/services/packages/staff-cancel.service', () => cancelSvc);
```

(b) Tambahkan setelah `import * as resend …`:

```ts
import * as cancel from '@/app/api/v1/package-purchases/[id]/cancel/route';
```

(c) Tambahkan di akhir berkas:

```ts
describe('POST …/cancel', () => {
  it.each<Role>(['PROFESSIONAL', 'RECEPTIONIST', 'CLIENT'])('%s: 403, service tidak dipanggil', async (role) => {
    const res = await actionCall(cancel.POST, role, { action: 'cancel', body: { reason: 'Klien pindah kota' } });
    expect(res.status).toBe(403);
    expect(res.json.code).toBe('forbidden');
    expect(cancelSvc.cancelPurchaseByStaff).not.toHaveBeenCalled();
  });

  it.each<Role>(['CLINIC_ADMIN', 'SUPER_ADMIN'])('%s: 200 { data, meta.failedAppointmentIds }', async (role) => {
    cancelSvc.cancelPurchaseByStaff.mockResolvedValue({ purchase: { id: PUR, status: 'cancelled' }, failedAppointmentIds: [903] });
    const res = await actionCall(cancel.POST, role, { action: 'cancel', body: { reason: '  Klien pindah kota  ' } });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ data: { id: PUR, status: 'cancelled' }, meta: { failedAppointmentIds: [903] } });
    expect(cancelSvc.cancelPurchaseByStaff).toHaveBeenCalledWith(PUR, SCOPE, expect.objectContaining({ role }), 'Klien pindah kota');
  });

  it.each([[{}], [{ reason: 'ab' }], [{ reason: 'x'.repeat(501) }], [{ reason: 'cukup panjang', extra: 1 }]])('badan %j: 422 validation_failed', async (body) => {
    const res = await actionCall(cancel.POST, 'CLINIC_ADMIN', { action: 'cancel', body });
    expect(res.status).toBe(422);
    expect(res.json.code).toBe('validation_failed');
  });

  it('bukan JSON: 400 invalid_json', async () => {
    const res = await actionCall(cancel.POST, 'CLINIC_ADMIN', { action: 'cancel', body: 'bukan json' });
    expect(res.status).toBe(400);
    expect(res.json.code).toBe('invalid_json');
  });

  it('admin klinik lain: 404; sudah tidak bisa dibatalkan: 409', async () => {
    cancelSvc.cancelPurchaseByStaff.mockRejectedValueOnce({ _tag: 'not_found', code: 'purchase_not_found', message: 'x' });
    expect((await actionCall(cancel.POST, 'CLINIC_ADMIN', { action: 'cancel', body: { reason: 'alasan uji' } })).status).toBe(404);
    cancelSvc.cancelPurchaseByStaff.mockRejectedValueOnce({ _tag: 'conflict', code: 'purchase_not_cancellable', message: 'x' });
    const res = await actionCall(cancel.POST, 'CLINIC_ADMIN', { action: 'cancel', body: { reason: 'alasan uji' } });
    expect(res.status).toBe(409);
    expect(res.json.code).toBe('purchase_not_cancellable');
  });
});
```

Di `tests/services/packages-reconcile.test.ts`, tambahkan di akhir berkas:

```ts
describe('sapuan pembelian yang dibatalkan staf (spec 2026-12-18 §2 butir 5)', () => {
  const CANCELLED_AT = new Date('2026-12-09T01:00:00Z'); // 08:00 WIB
  const staffRow = (appointmentId: number) => ({
    appointmentId: BigInt(appointmentId), purchaseItemId: 'it1', purchaseId: 'clpembelian000000000000001',
    cancelReason: 'staff', cancelledAt: CANCELLED_AT,
  });

  it('sesi yang sudah mulai saat dibatalkan diselesaikan dengan aturan biasa; yang belum mulai tetap dilepas', async () => {
    repo.listScheduledSessions.mockResolvedValue([]);
    repo.listScheduledSessionsOfCancelledPurchases.mockResolvedValue([staffRow(961), staffRow(962), staffRow(963), staffRow(964)]);
    sessions.listSessionsByIds.mockResolvedValue([
      { id: 961, status: 'CANCELLED', slotDate: '2026-12-08', startTime: '09:00:00', timezone: 'Asia/Jakarta' },
      { id: 962, status: 'CHECK_OUT', slotDate: '2026-12-09', startTime: '07:00:00', timezone: 'Asia/Jakarta' },
      { id: 963, status: 'BOOKED', slotDate: '2026-12-09', startTime: '07:30:00', timezone: 'Asia/Jakarta' },
      { id: 964, status: 'BOOKED', slotDate: '2026-12-12', startTime: '10:00:00', timezone: 'Asia/Jakarta' },
    ]);
    hooks.settlePackageSession.mockResolvedValue('consumed');
    const r = await reconcilePackageSessions(NOW);
    expect(hooks.settlePackageSession).toHaveBeenCalledWith(961, 'cancelled', NOW);
    expect(hooks.settlePackageSession).toHaveBeenCalledWith(962, 'checked_out', NOW);
    expect(hooks.settlePackageSession).toHaveBeenCalledTimes(2);
    expect(appts.cancelPackageAppointment).toHaveBeenCalledTimes(1);
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(964, null, NOW);
    expect(r).toMatchObject({ consumed: 2, returned: 1, cancelledSwept: 1, failed: 0 });
  });
});
```

Di `tests/services/packages-paid.service.test.ts`, tambahkan di akhir berkas:

```ts
describe('pembelian yang dibatalkan staf (fase 3)', () => {
  it('dibatalkan setelah lunas: replay webhook/polling tidak menandai refund penuh', async () => {
    repo.findPurchase.mockResolvedValue({ ...purchase('cancelled'), cancelReason: 'staff', purchasedAt: NOW });
    await applyPaidSideEffectsPackage(ORDER, { justPaid: false }, NOW);
    expect(repo.markRefundOwed).not.toHaveBeenCalled();
  });

  it('dibatalkan staf saat masih pending_payment, lalu dibayar: tetap dibayar-setelah-batal (harga penuh)', async () => {
    repo.findPurchase.mockResolvedValue({ ...purchase('cancelled'), cancelReason: 'staff', purchasedAt: null });
    repo.markRefundOwed.mockResolvedValue(true);
    pac.refundRecipient.mockResolvedValue(null);
    await applyPaidSideEffectsPackage(ORDER, { justPaid: true }, NOW);
    expect(repo.markRefundOwed).toHaveBeenCalledWith(PUR, new Prisma.Decimal(1_500_000));
  });
});
```

Di `tests/integration/packages/fase-2.test.ts`, ganti:

```ts
    expect(rows).toEqual([{ appointmentId: BigInt(BASE + 71), purchaseItemId: p.items[0].id, purchaseId: p.id }]);
```

dengan:

```ts
    expect(rows).toEqual([
      { appointmentId: BigInt(BASE + 71), purchaseItemId: p.items[0].id, purchaseId: p.id, cancelReason: 'unpaid', cancelledAt: expect.any(Date) },
    ]);
```

Di `tests/integration/packages/fase-3.test.ts`, tambahkan `cancelActivePurchaseLocked,` ke impor repo, lalu tambahkan di akhir berkas:

```ts
describe('batal staf berbarengan dengan penjadwalan (spec 2026-12-18 §6)', () => {
  it('kunci baris: yang menang konsisten — sesi tercatat ikut terbaca, atau penjadwalan mendapat purchase_not_open', async () => {
    for (let k = 0; k < 6; k++) {
      const p = await purchase();
      expect(await activatePurchase(p.id, new Date(), null)).toBe(true);
      const appt = BASE + 600 + k;
      const [cancelled, rec] = await Promise.all([
        cancelActivePurchaseLocked(p.id, new Date(), () => new Prisma.Decimal(0)),
        recordSession({ purchaseItemId: p.items[0].id, appointmentId: appt, origin: 'link', openStatuses: ['active'] }),
      ]);
      expect(cancelled.ok).toBe(true);
      if (!cancelled.ok) continue;
      const seen = cancelled.purchase.items.flatMap((i) => i.sessions.map((s) => Number(s.appointmentId)));
      if (rec.ok) {
        expect(seen).toContain(appt);
      } else {
        expect(rec).toEqual({ ok: false, reason: 'purchase_not_open' });
        expect(await prisma.packagePurchaseSession.count({ where: { appointmentId: BigInt(appt) } })).toBe(0);
      }
    }
  });

  it('status, alasan, dan refund ditulis bersama; refund 0 tetap tercatat dan menutup jalur dibayar-setelah-batal', async () => {
    const p = await purchase();
    await activatePurchase(p.id, new Date(), null);
    const r = await cancelActivePurchaseLocked(p.id, new Date(), () => new Prisma.Decimal(750000));
    expect(r.ok && [r.purchase.status, r.purchase.cancelReason, r.purchase.refundStatus, r.purchase.refundAmount?.toFixed(0)]).toEqual([
      'cancelled', 'staff', 'NEEDED', '750000',
    ]);
    expect(await cancelActivePurchaseLocked(p.id, new Date(), () => new Prisma.Decimal(1))).toEqual({ ok: false, status: 'cancelled' });
    expect(await markRefundOwed(p.id, new Prisma.Decimal(1500000))).toBe(false);

    const q = await purchase();
    await activatePurchase(q.id, new Date(), null);
    const zero = await cancelActivePurchaseLocked(q.id, new Date(), () => new Prisma.Decimal(0));
    expect(zero.ok && [zero.purchase.refundStatus, zero.purchase.refundAmount?.toFixed(0)]).toEqual(['NONE', '0']);
    expect(await markRefundOwed(q.id, new Prisma.Decimal(1500000))).toBe(false);
  });
});
```

- [ ] **Step 2: Jalankan tes untuk memastikan gagal**

Run: `npx vitest run tests/services/package-purchases-cancel.service.test.ts tests/services/package-purchases-actions.routes.test.ts tests/services/packages-reconcile.test.ts tests/services/packages-paid.service.test.ts tests/integration/packages`
Expected: FAIL — `staff-cancel.service` dan rute `cancel` belum ada; `cancelActivePurchaseLocked` tidak diekspor; sapuan membatalkan 963 dan mengembalikan 961/962; `markRefundOwed` dipanggil untuk pembelian batal staf; baris sapuan fase 2 belum membawa `cancelReason`.

- [ ] **Step 3: Repo — batal berkunci dan baris sapuan**

Di `src/repositories/package-purchases.repo.ts`:

(a) Tambahkan setelah `PURCHASE_REFUND_STATUS`/`PurchaseRefundStatus`:

```ts
/** cancelReason pembatalan oleh admin klinik / super admin (spec 2026-12-18 §2). */
export const STAFF_CANCEL_REASON = 'staff' as const;
```

(b) Tambahkan setelah `cancelPendingPurchase`:

```ts
export type StaffCancelResult =
  | { ok: true; purchase: PurchaseRow; refundAmount: Prisma.Decimal }
  | { ok: false; status: string | null };

/**
 * Batal staf untuk pembelian active (spec 2026-12-18 §2) dalam urutan aman: baris pembelian dikunci
 * FOR UPDATE, refund dihitung (`refundFor`, MURNI — janji WP dibaca pemanggil SEBELUM transaksi) dari
 * sesi yang terbaca di bawah kunci, lalu status, alasan, dan refund ditulis bersama. Penjadwalan yang
 * bersamaan (recordSession mengunci baris yang sama) entah sudah tercatat dan ikut terbaca, entah
 * menunggu lalu melihat status cancelled (purchase_not_open). refundAmount selalu diisi, juga 0,
 * supaya markRefundOwed (syarat refundAmount IS NULL) tidak pernah menimpanya.
 */
export async function cancelActivePurchaseLocked(
  id: string,
  at: Date,
  refundFor: (locked: PurchaseRow) => Prisma.Decimal,
): Promise<StaffCancelResult> {
  return prisma.$transaction(
    async (tx) => {
      const locked = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT status FROM package_purchases WHERE id = ${id} FOR UPDATE`;
      if (locked.length === 0) return { ok: false, status: null } as const;
      if (locked[0].status !== PURCHASE_STATUS.ACTIVE) return { ok: false, status: locked[0].status } as const;
      const current = (await tx.packagePurchase.findUniqueOrThrow({ where: { id }, include: INCLUDE })) as PurchaseRow;
      const refundAmount = refundFor(current);
      const purchase = (await tx.packagePurchase.update({
        where: { id },
        data: {
          status: PURCHASE_STATUS.CANCELLED,
          cancelledAt: at,
          cancelReason: STAFF_CANCEL_REASON,
          refundAmount,
          refundStatus: refundAmount.gt(0) ? PURCHASE_REFUND_STATUS.NEEDED : PURCHASE_REFUND_STATUS.NONE,
        },
        include: INCLUDE,
      })) as PurchaseRow;
      return { ok: true, purchase, refundAmount } as const;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 15_000 },
  );
}
```

(c) Ganti seluruh fungsi `listScheduledSessionsOfCancelledPurchases` (beserta komentarnya) dengan:

```ts
export type CancelledPurchaseSessionRow = {
  appointmentId: bigint;
  purchaseItemId: string;
  purchaseId: string;
  cancelReason: string | null;
  cancelledAt: Date | null;
};

/**
 * Sesi yang masih scheduled padahal pembeliannya sudah cancelled: pembatalan janji PENDING-nya
 * gagal saat pelepasan, atau — untuk batal staf — sesinya sudah mulai saat dibatalkan. Dipakai
 * rekonsiliasi per jam. Janji yang sapuan pasti lewati (CHECK_IN, CHECK_OUT pembelian non-staf,
 * PENDING yang ditahan untuk persetujuan, atau hilang di KiviCare) disaring di SQL supaya tidak
 * memegang jendela `limit`. CHECK_OUT pembelian batal staf ikut: sapuan menyelesaikannya consumed.
 */
export async function listScheduledSessionsOfCancelledPurchases(limit = 100): Promise<CancelledPurchaseSessionRow[]> {
  const rows = await prisma.$queryRaw<Array<CancelledPurchaseSessionRow>>`
    SELECT s.appointmentId AS appointmentId, s.purchaseItemId AS purchaseItemId, i.purchaseId AS purchaseId,
           p.cancelReason AS cancelReason, p.cancelledAt AS cancelledAt
      FROM package_purchase_sessions s
      JOIN package_purchase_items i ON i.id = s.purchaseItemId
      JOIN package_purchases p ON p.id = i.purchaseId
      JOIN wp_kc_appointments a ON a.id = s.appointmentId
      LEFT JOIN session_approvals sa ON sa.appointmentId = s.appointmentId
     WHERE s.status = ${SESSION_QUOTA_STATUS.SCHEDULED}
       AND p.status = ${PURCHASE_STATUS.CANCELLED}
       AND (
         a.status IN (${APPOINTMENT_STATUS.CANCELLED}, ${APPOINTMENT_STATUS.BOOKED}, ${APPOINTMENT_STATUS.PENDING})
         OR (p.cancelReason = ${STAFF_CANCEL_REASON} AND a.status = ${APPOINTMENT_STATUS.CHECK_OUT})
       )
       AND NOT (a.status = ${APPOINTMENT_STATUS.PENDING} AND COALESCE(sa.state, '') IN ('AWAITING', 'APPROVED'))
     ORDER BY s.createdAt ASC
     LIMIT ${limit}`;
  return rows.map((r) => ({
    appointmentId: BigInt(r.appointmentId),
    purchaseItemId: r.purchaseItemId,
    purchaseId: r.purchaseId,
    cancelReason: r.cancelReason,
    cancelledAt: r.cancelledAt,
  }));
}
```

- [ ] **Step 4: Alasan `staff` di jalur tak-dibayar**

Di `src/services/packages/unpaid.ts`, ganti:

```ts
export type PurchaseCancelReason = 'unpaid' | 'payment_failed' | 'checkout_failed';
```

dengan:

```ts
/** 'staff': admin membatalkan pembelian yang masih pending_payment (spec 2026-12-18 §2). */
export type PurchaseCancelReason = 'unpaid' | 'payment_failed' | 'checkout_failed' | 'staff';
```

- [ ] **Step 5: Penjaga dibayar-setelah-batal**

Di `src/services/packages/paid.service.ts`:

(a) Tambahkan `STAFF_CANCEL_REASON,` ke daftar impor dari `@/repositories/package-purchases.repo`.

(b) Ganti:

```ts
  if (purchase.status === PURCHASE_STATUS.CANCELLED) {
    // Di fase 2 satu-satunya jalur batal adalah cancelPendingPurchase, jadi pembelian batal dengan
    // order lunas selalu pembayaran-setelah-batal. Tanpa gerbang justPaid: bila proses mati setelah
    // markPaid, polling/rekonsiliasi berikutnya tetap mencatatnya (markRefundOwed idempoten).
    await recordPurchasePaidAfterCancel(purchase, order, now);
    return;
  }
```

dengan:

```ts
  if (purchase.status === PURCHASE_STATUS.CANCELLED) {
    // Dibatalkan staf SETELAH lunas (fase 3): uangnya sudah diperhitungkan di refund pembatalan itu,
    // jadi replay webhook/polling bukan pembayaran-setelah-batal.
    if (purchase.cancelReason === STAFF_CANCEL_REASON && purchase.purchasedAt) return;
    // Selain itu pembelian batal dengan order lunas = pembayaran-setelah-batal. Tanpa gerbang justPaid:
    // bila proses mati setelah markPaid, polling/rekonsiliasi berikutnya tetap mencatatnya (markRefundOwed idempoten).
    await recordPurchasePaidAfterCancel(purchase, order, now);
    return;
  }
```

- [ ] **Step 6: Sapuan rekonsiliasi untuk sesi yang sudah mulai saat batal staf**

Di `src/services/packages/reconcile.service.ts`:

(a) Tambahkan `STAFF_CANCEL_REASON,` ke impor dari `@/repositories/package-purchases.repo`, dan tambahkan impor:

```ts
import { sessionStarted } from './refund';
```

(b) Di `sweepCancelledPurchases`, ganti:

```ts
      if (row.status === SESSION_STATUS.PENDING || row.status === SESSION_STATUS.BOOKED) {
        const approval = row.status === SESSION_STATUS.PENDING ? await findApproval(id) : null;
```

dengan:

```ts
      if (s.cancelReason === STAFF_CANCEL_REASON && s.cancelledAt && sessionStarted(row, s.cancelledAt)) {
        // Batal staf saat sesi ini sudah mulai (spec 2026-12-18 §2 butir 5): refundnya sudah tidak
        // menghitung sesi ini, jadi ia diselesaikan dengan aturan biasa, bukan dikembalikan ke kuota.
        // Batal (setelah batas waktu) atau check-out → consumed; BOOKED/CHECK_IN dibiarkan menunggu.
        if (row.status === SESSION_STATUS.CANCELLED || row.status === SESSION_STATUS.CHECK_OUT) {
          const settled = await settlePackageSession(id, row.status === SESSION_STATUS.CHECK_OUT ? 'checked_out' : 'cancelled', now);
          if (settled) result[settled] += 1;
        }
        continue;
      }
      if (row.status === SESSION_STATUS.PENDING || row.status === SESSION_STATUS.BOOKED) {
        const approval = row.status === SESSION_STATUS.PENDING ? await findApproval(id) : null;
```

- [ ] **Step 7: Skema badan batal**

Di akhir `src/services/packages/staff-validation.ts`, tambahkan:

```ts
/** POST …/cancel. Alasan hanya masuk audit log; kolom cancelReason berisi 'staff'. */
export const cancelPurchaseBodySchema = z
  .object({ reason: z.string().trim().min(3, 'Alasan minimal 3 karakter').max(500, 'Alasan paling panjang 500 karakter') })
  .strict();
```

- [ ] **Step 8: Service batal staf**

Buat `src/services/packages/staff-cancel.service.ts`:

```ts
// src/services/packages/staff-cancel.service.ts
/**
 * "Batalkan pembelian" oleh admin klinik atau super admin (spec 2026-12-18 §2).
 *
 *   pending_payment → jalur batal-tak-dibayar fase 2 (cancelReason 'staff'): janji PENDING dilepas,
 *                     tanpa refund. Pembayaran yang sedang berjalan → 409 payment_in_progress.
 *   active          → di bawah kunci baris: status cancelled (cancelReason 'staff') + refund = harga −
 *                     nilai sesi yang memakai kuota (refund.ts). Sesudahnya sesi scheduled yang belum
 *                     mulai dibatalkan satu per satu → returned. Sesi yang sudah mulai dibiarkan;
 *                     rekonsiliasi per jam menyelesaikannya.
 *   lainnya         → 409 purchase_not_cancellable.
 *
 * Satu janji yang gagal dibatalkan dicatat dan tidak menggagalkan pembatalan: sapuan pembelian
 * cancelled di rekonsiliasi per jam mengulangnya.
 */
import type { Actor } from '@/lib/auth';
import { logging } from '@/lib/logging';
import {
  PURCHASE_STATUS,
  SESSION_QUOTA_STATUS,
  STAFF_CANCEL_REASON,
  cancelActivePurchaseLocked,
  findPurchase,
  resolveSession,
  type PurchaseRow,
} from '@/repositories/package-purchases.repo';
import { SESSION_STATUS, listSessionsByIds, type SessionRow } from '@/repositories/wp/sessions.repo';
import type { ServiceScope } from '@/services/service-catalog/scope';
import { cancelPackageAppointment } from './appointments';
import type { PackageError } from './errors';
import { keptAmounts, refundAmountFor, sessionStarted } from './refund';
import { loadInScope } from './staff.service';
import { staffDetail, type StaffPurchaseDetail } from './staff-view';
import { cancelPurchaseIfUnpaid } from './unpaid';

const NOT_CANCELLABLE: PackageError = {
  _tag: 'conflict',
  code: 'purchase_not_cancellable',
  message: 'Pembelian ini tidak bisa dibatalkan lagi.',
};
const PAYMENT_IN_PROGRESS: PackageError = {
  _tag: 'conflict',
  code: 'payment_in_progress',
  message: 'Klien sedang membayar paket ini. Coba lagi beberapa menit lagi.',
};

export const STAFF_CANCELLED_ACTION = 'package_purchase.staff_cancelled';

export type StaffCancelOutcome = { purchase: StaffPurchaseDetail; failedAppointmentIds: number[] };

const scheduledOf = (p: PurchaseRow) =>
  p.items.flatMap((i) => i.sessions.filter((s) => s.status === SESSION_QUOTA_STATUS.SCHEDULED));

async function appointmentRows(p: PurchaseRow): Promise<Map<number, SessionRow>> {
  const ids = scheduledOf(p).map((s) => Number(s.appointmentId));
  return new Map((ids.length > 0 ? await listSessionsByIds(ids) : []).map((r) => [r.id, r] as const));
}

/** Sesi scheduled yang belum mulai: janji dibatalkan lewat plugin, lalu sesi → returned. Mengembalikan janji yang gagal. */
async function releaseFutureSessions(p: PurchaseRow, actorId: string, now: Date): Promise<number[]> {
  const rows = await appointmentRows(p);
  const failed: number[] = [];
  for (const s of scheduledOf(p)) {
    const id = Number(s.appointmentId);
    const row = rows.get(id);
    if (row && sessionStarted(row, now)) continue; // sudah mulai: diselesaikan rekonsiliasi
    if (row && (row.status === SESSION_STATUS.PENDING || row.status === SESSION_STATUS.BOOKED)) {
      try {
        await cancelPackageAppointment(id, actorId, now);
      } catch (err) {
        await logging.error('package: janji gagal dibatalkan saat staf membatalkan pembelian — sapuan per jam mengulang', err, {
          resource: 'session',
          resourceId: String(id),
          metadata: { purchaseId: p.id },
        });
        failed.push(id);
        continue;
      }
    } else if (row && row.status !== SESSION_STATUS.CANCELLED) {
      await logging.warn('package: janji belum mulai tapi sudah CHECK_IN/CHECK_OUT — dibiarkan', {
        resource: 'session',
        resourceId: String(id),
        metadata: { purchaseId: p.id, status: row.status },
      });
      continue;
    }
    await resolveSession(s.id, SESSION_QUOTA_STATUS.RETURNED, now);
  }
  return failed;
}

async function audit(actor: Actor, id: string, metadata: Record<string, unknown>): Promise<void> {
  await logging.audit(STAFF_CANCELLED_ACTION, {
    userId: actor.id,
    resource: 'package_purchase',
    resourceId: id,
    action: STAFF_CANCELLED_ACTION,
    metadata,
  });
}

async function cancelActive(p: PurchaseRow, actor: Actor, reason: string, now: Date): Promise<StaffCancelOutcome> {
  // Janji WP dibaca SEBELUM transaksi: di dalamnya hanya klien tx (pool produksi bisa 1 koneksi).
  // Sesi yang tercatat bersamaan dan tidak ada di peta ini belum mulai (penjadwalan selalu ke masa
  // depan), jadi memang tidak ikut terpakai.
  const rows = await appointmentRows(p);
  const res = await cancelActivePurchaseLocked(p.id, now, (locked) => refundAmountFor(locked, keptAmounts(locked, rows, now)));
  if (!res.ok) throw NOT_CANCELLABLE;

  const failed = await releaseFutureSessions(res.purchase, actor.id, now);
  await audit(actor, p.id, {
    from: PURCHASE_STATUS.ACTIVE,
    reason,
    refundAmount: res.refundAmount.toFixed(2),
    currency: res.purchase.currency,
    refundStatus: res.purchase.refundStatus,
    failedAppointmentIds: failed,
  });
  const fresh = (await findPurchase(p.id)) ?? res.purchase;
  return { purchase: await staffDetail(fresh, now), failedAppointmentIds: failed };
}

async function cancelPending(p: PurchaseRow, actor: Actor, reason: string, now: Date): Promise<StaffCancelOutcome> {
  let cancelled: boolean;
  try {
    cancelled = await cancelPurchaseIfUnpaid(p.id, STAFF_CANCEL_REASON, now);
  } catch (err) {
    // releaseSessions melempar SETELAH status cancelled tertulis: pembatalannya tetap terjadi.
    const after = await findPurchase(p.id);
    if (after?.status !== PURCHASE_STATUS.CANCELLED) throw err;
    await logging.error('package: sebagian janji gagal dilepas saat staf membatalkan pembelian pending', err, {
      resource: 'package_purchase',
      resourceId: p.id,
    });
    cancelled = true;
  }

  if (!cancelled) {
    const again = await findPurchase(p.id);
    // Lunas di antara baca dan batal: pembeliannya sekarang active, jadi refund berlaku.
    if (again?.status === PURCHASE_STATUS.ACTIVE) return cancelActive(again, actor, reason, now);
    if (again?.status === PURCHASE_STATUS.PENDING_PAYMENT) throw PAYMENT_IN_PROGRESS;
    throw NOT_CANCELLABLE;
  }

  const fresh = (await findPurchase(p.id)) ?? p;
  const failed = scheduledOf(fresh).map((s) => Number(s.appointmentId));
  await audit(actor, p.id, { from: PURCHASE_STATUS.PENDING_PAYMENT, reason, refundAmount: null, failedAppointmentIds: failed });
  return { purchase: await staffDetail(fresh, now), failedAppointmentIds: failed };
}

export async function cancelPurchaseByStaff(
  id: string,
  scope: ServiceScope,
  actor: Actor,
  reason: string,
  now: Date = new Date(),
): Promise<StaffCancelOutcome> {
  const p = await loadInScope(id, scope);
  if (p.status === PURCHASE_STATUS.PENDING_PAYMENT) return cancelPending(p, actor, reason, now);
  if (p.status === PURCHASE_STATUS.ACTIVE) return cancelActive(p, actor, reason, now);
  throw NOT_CANCELLABLE;
}
```

- [ ] **Step 9: Rute batal**

Buat `src/app/api/v1/package-purchases/[id]/cancel/route.ts`:

```ts
/**
 * POST /api/v1/package-purchases/{id}/cancel { reason } — admin klinik dan super admin saja
 * (spec 2026-12-18 keputusan 2). Peran lain 403; di luar cakupan 404.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import type { Actor } from '@/lib/auth';
import { badRequest, forbidden, validationError } from '@/lib/problem-details';
import { canWrite, scopeForRequest } from '@/services/service-catalog/scope';
import { toFieldErrors } from '@/services/service-catalog/validation';
import { cancelPurchaseByStaff } from '@/services/packages/staff-cancel.service';
import { cancelPurchaseBodySchema } from '@/services/packages/staff-validation';
import { packageIdSchema } from '@/services/packages/validation';
import { invalidPurchaseId, staffPurchaseErrorResponse } from '../../errors';

export const dynamic = 'force-dynamic';

type RouteParams = { params: { id: string } };

export const POST = withAuth(async (req: NextRequest, ctx) => {
  const { actor, params } = ctx as { actor: Actor } & RouteParams;
  if (!packageIdSchema.safeParse(params.id).success) return invalidPurchaseId();
  if (!canWrite(actor.role)) {
    return NextResponse.json(
      forbidden('forbidden', 'Hanya admin klinik dan super admin yang boleh membatalkan pembelian paket'),
      { status: 403 },
    );
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(badRequest('invalid_json', 'Badan permintaan harus JSON'), { status: 400 });
  }
  const parsed = cancelPurchaseBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      validationError('validation_failed', 'Data tidak sah', undefined, toFieldErrors(parsed.error)),
      { status: 422 },
    );
  }
  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;
  try {
    const out = await cancelPurchaseByStaff(params.id, scoped.scope, actor, parsed.data.reason);
    return NextResponse.json({ data: out.purchase, meta: { failedAppointmentIds: out.failedAppointmentIds } });
  } catch (err) {
    return staffPurchaseErrorResponse(err);
  }
});
```

- [ ] **Step 10: Jalankan tes untuk memastikan lolos**

Run: `npx vitest run tests/services/package-purchases-cancel.service.test.ts tests/services/package-purchases-actions.routes.test.ts tests/services/packages-reconcile.test.ts tests/services/packages-paid.service.test.ts tests/services/packages-unpaid.test.ts tests/integration/packages && npx tsc --noEmit`
Expected: semua PASS; tsc 0 error.

- [ ] **Step 11: Commit**

```bash
git add src/repositories/package-purchases.repo.ts src/services/packages/unpaid.ts src/services/packages/paid.service.ts src/services/packages/reconcile.service.ts src/services/packages/staff-validation.ts src/services/packages/staff-cancel.service.ts src/app/api/v1/package-purchases tests/services/package-purchases-cancel.service.test.ts tests/services/package-purchases-actions.routes.test.ts tests/services/packages-reconcile.test.ts tests/services/packages-paid.service.test.ts tests/integration/packages
git commit -m "feat(paket-sesi): admin membatalkan pembelian dengan refund terhitung di bawah kunci baris

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: Tandai refund selesai

**Files:**
- Modify: `src/repositories/package-purchases.repo.ts` (`markPurchaseRefundDone`)
- Modify: `src/services/packages/staff-validation.ts` (`refundDoneBodySchema`)
- Modify: `src/services/packages/staff.service.ts` (`markPurchaseRefunded`)
- Modify: `src/app/api/v1/package-purchases/errors.ts` (KcError → 403)
- Create: `src/app/api/v1/package-purchases/[id]/refund-done/route.ts`
- Modify: `tests/services/package-purchases-staff.service.test.ts`, `tests/services/package-purchases-actions.routes.test.ts`

**Interfaces:**
- Consumes: `loadInScope`, `staffDetail`, `PURCHASE_REFUND_STATUS`, `resolveKcActor` (`@/services/billing/kc-actor`).
- Produces:
  - `markPurchaseRefundDone(id: string, by: bigint, note: string | null, at: Date): Promise<boolean>` (NEEDED → DONE, bersyarat).
  - `refundDoneBodySchema` (`{ note?: string | null }`, ≤ 500, kosong = tidak dikirim).
  - `REFUND_DONE_ACTION = 'package_purchase.refund_done'`; `markPurchaseRefunded(id: string, scope: ServiceScope, actor: Actor, note: string | null, now?: Date): Promise<StaffPurchaseDetail>`.

- [ ] **Step 1: Tulis tes yang gagal**

Di `tests/services/package-purchases-staff.service.test.ts`, tambahkan di akhir berkas:

```ts
describe('markPurchaseRefunded (spec 2026-12-18 §2)', () => {
  beforeEach(() => {
    repo.findPurchase.mockResolvedValue(purchase({ status: 'cancelled', refundAmount: new Prisma.Decimal(750000), refundStatus: 'NEEDED' }));
    kc.resolveKcActor.mockResolvedValue({ actor: ACTOR, wpUserId: 77n, clinicId: 4n });
    repo.markPurchaseRefundDone.mockResolvedValue(true);
  });

  it('NEEDED → DONE dengan catatan, waktu, dan penutup (wp user id); audit; rincian terbaru dikembalikan', async () => {
    const d = await staff.markPurchaseRefunded(PUR, scope(4n, null), ACTOR, 'transfer BCA 18/12', NOW);
    expect(repo.markPurchaseRefundDone).toHaveBeenCalledWith(PUR, 77n, 'transfer BCA 18/12', NOW);
    expect(log.logging.audit).toHaveBeenCalledWith(
      'package_purchase.refund_done',
      expect.objectContaining({
        userId: 'u-admin',
        resourceId: PUR,
        metadata: expect.objectContaining({ refundAmount: '750000.00', currency: 'IDR', note: 'transfer BCA 18/12' }),
      }),
    );
    expect(repo.findPurchase).toHaveBeenCalledTimes(2);
    expect(d.id).toBe(PUR);
  });

  it.each(['NONE', 'DONE'])('refundStatus %s: 409 refund_not_needed tanpa menulis', async (refundStatus) => {
    repo.findPurchase.mockResolvedValue(purchase({ status: 'cancelled', refundStatus }));
    await expect(staff.markPurchaseRefunded(PUR, scope(null, null), ACTOR, null, NOW)).rejects.toMatchObject({ code: 'refund_not_needed' });
    expect(repo.markPurchaseRefundDone).not.toHaveBeenCalled();
  });

  it('admin lain menutupnya lebih dulu (update bersyarat gagal): 409 refund_not_needed, tanpa audit', async () => {
    repo.markPurchaseRefundDone.mockResolvedValue(false);
    await expect(staff.markPurchaseRefunded(PUR, scope(null, null), ACTOR, null, NOW)).rejects.toMatchObject({ code: 'refund_not_needed' });
    expect(log.logging.audit).not.toHaveBeenCalled();
  });

  it('klinik lain: 404 purchase_not_found', async () => {
    await expect(staff.markPurchaseRefunded(PUR, scope(5n, null), ACTOR, null, NOW)).rejects.toMatchObject({ code: 'purchase_not_found' });
  });
});
```

Di `tests/services/package-purchases-actions.routes.test.ts`:

(a) Tambahkan setelah impor rute `cancel`:

```ts
import * as refundDone from '@/app/api/v1/package-purchases/[id]/refund-done/route';
```

(b) Tambahkan di akhir berkas:

```ts
describe('POST …/refund-done', () => {
  it.each<Role>(['PROFESSIONAL', 'RECEPTIONIST', 'CLIENT'])('%s: 403', async (role) => {
    const res = await actionCall(refundDone.POST, role, { action: 'refund-done', body: { note: 'transfer' } });
    expect(res.status).toBe(403);
    expect(svc.markPurchaseRefunded).not.toHaveBeenCalled();
  });

  it('admin: catatan dipangkas dan diteruskan; 200 { data }', async () => {
    svc.markPurchaseRefunded.mockResolvedValue({ id: PUR, refund: { status: 'DONE' } });
    const res = await actionCall(refundDone.POST, 'CLINIC_ADMIN', { action: 'refund-done', body: { note: '  transfer BCA  ' } });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ data: { id: PUR, refund: { status: 'DONE' } } });
    expect(svc.markPurchaseRefunded).toHaveBeenCalledWith(PUR, SCOPE, expect.objectContaining({ role: 'CLINIC_ADMIN' }), 'transfer BCA');
  });

  it.each([[undefined], [{}], [{ note: '' }], [{ note: null }]])('badan %j: catatan null', async (body) => {
    svc.markPurchaseRefunded.mockResolvedValue({ id: PUR });
    const res = await actionCall(refundDone.POST, 'SUPER_ADMIN', { action: 'refund-done', body });
    expect(res.status).toBe(200);
    expect(svc.markPurchaseRefunded).toHaveBeenCalledWith(PUR, SCOPE, expect.anything(), null);
  });

  it('catatan > 500: 422; tidak perlu refund: 409 refund_not_needed', async () => {
    expect((await actionCall(refundDone.POST, 'CLINIC_ADMIN', { action: 'refund-done', body: { note: 'x'.repeat(501) } })).status).toBe(422);
    svc.markPurchaseRefunded.mockRejectedValue({ _tag: 'conflict', code: 'refund_not_needed', message: 'x' });
    const res = await actionCall(refundDone.POST, 'CLINIC_ADMIN', { action: 'refund-done', body: {} });
    expect(res.status).toBe(409);
    expect(res.json.code).toBe('refund_not_needed');
  });
});
```

- [ ] **Step 2: Jalankan tes untuk memastikan gagal**

Run: `npx vitest run tests/services/package-purchases-staff.service.test.ts tests/services/package-purchases-actions.routes.test.ts`
Expected: FAIL — `staff.markPurchaseRefunded is not a function` dan rute `refund-done` belum ada.

- [ ] **Step 3: Repo, skema, dan service**

Di `src/repositories/package-purchases.repo.ts`, tambahkan setelah `markRefundOwed`:

```ts
/** NEEDED → DONE, sekali (spec 2026-12-18 §2). False kalau refund tidak sedang NEEDED (mis. admin lain lebih dulu). */
export async function markPurchaseRefundDone(id: string, by: bigint, note: string | null, at: Date): Promise<boolean> {
  const { count } = await prisma.packagePurchase.updateMany({
    where: { id, refundStatus: PURCHASE_REFUND_STATUS.NEEDED },
    data: { refundStatus: PURCHASE_REFUND_STATUS.DONE, refundNote: note, refundedAt: at, refundClosedBy: by },
  });
  return count === 1;
}
```

Di akhir `src/services/packages/staff-validation.ts`, tambahkan:

```ts
/** POST …/refund-done. Catatan kosong = tanpa catatan. */
export const refundDoneBodySchema = z
  .object({
    note: z.preprocess(blankAsMissing, z.string().trim().max(500, 'Catatan paling panjang 500 karakter').nullable().optional()),
  })
  .strict();
```

Di `src/services/packages/staff.service.ts`:

(a) Tambahkan `markPurchaseRefundDone,` ke impor dari `@/repositories/package-purchases.repo`, dan tambahkan impor:

```ts
import { resolveKcActor } from '@/services/billing/kc-actor';
```

(b) Tambahkan di akhir berkas:

```ts
/* ------------------------------------------------------------------ */
/* Tandai refund selesai                                               */
/* ------------------------------------------------------------------ */

export const REFUND_DONE_ACTION = 'package_purchase.refund_done';
const REFUND_NOT_NEEDED: PackageError = {
  _tag: 'conflict',
  code: 'refund_not_needed',
  message: 'Tidak ada refund yang perlu ditandai untuk pembelian ini.',
};

/**
 * Admin menandai refund pembelian sudah diproses manual (spec 2026-12-18 §2). Peran (admin klinik,
 * super admin) diperiksa rute dengan canWrite; penutupnya dicatat sebagai wp user id.
 */
export async function markPurchaseRefunded(
  id: string,
  scope: ServiceScope,
  actor: Actor,
  note: string | null,
  now: Date = new Date(),
): Promise<StaffPurchaseDetail> {
  const p = await loadInScope(id, scope);
  if (p.refundStatus !== PURCHASE_REFUND_STATUS.NEEDED) throw REFUND_NOT_NEEDED;
  const { wpUserId } = await resolveKcActor(actor);
  if (!(await markPurchaseRefundDone(p.id, wpUserId, note, now))) throw REFUND_NOT_NEEDED;
  await logging.audit(REFUND_DONE_ACTION, {
    userId: actor.id,
    resource: 'package_purchase',
    resourceId: p.id,
    action: REFUND_DONE_ACTION,
    metadata: { refundAmount: p.refundAmount ? p.refundAmount.toFixed(2) : null, currency: p.currency, note },
  });
  return staffDetail((await findPurchase(p.id)) ?? p, now);
}
```

- [ ] **Step 4: KcError → 403 dan rute**

Di `src/app/api/v1/package-purchases/errors.ts`, tambahkan impor:

```ts
import { KcError } from '@/lib/kc-response';
```

dan tambahkan tepat sebelum `if (err instanceof ResendRateLimitedError) {`:

```ts
  // Akun tanpa tautan WordPress (resolveKcActor): sama dengan scopeForRequest, 403.
  if (err instanceof KcError) {
    return NextResponse.json(forbidden('forbidden', err.message), { status: 403 });
  }
```

Buat `src/app/api/v1/package-purchases/[id]/refund-done/route.ts`:

```ts
/**
 * POST /api/v1/package-purchases/{id}/refund-done { note? } — admin klinik dan super admin saja
 * (spec 2026-12-18 keputusan 2). 409 refund_not_needed bila refundStatus bukan NEEDED.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import type { Actor } from '@/lib/auth';
import { badRequest, forbidden, validationError } from '@/lib/problem-details';
import { canWrite, scopeForRequest } from '@/services/service-catalog/scope';
import { toFieldErrors } from '@/services/service-catalog/validation';
import { markPurchaseRefunded } from '@/services/packages/staff.service';
import { refundDoneBodySchema } from '@/services/packages/staff-validation';
import { packageIdSchema } from '@/services/packages/validation';
import { invalidPurchaseId, staffPurchaseErrorResponse } from '../../errors';

export const dynamic = 'force-dynamic';

type RouteParams = { params: { id: string } };

export const POST = withAuth(async (req: NextRequest, ctx) => {
  const { actor, params } = ctx as { actor: Actor } & RouteParams;
  if (!packageIdSchema.safeParse(params.id).success) return invalidPurchaseId();
  if (!canWrite(actor.role)) {
    return NextResponse.json(
      forbidden('forbidden', 'Hanya admin klinik dan super admin yang boleh menandai refund selesai'),
      { status: 403 },
    );
  }
  // Badan kosong boleh (tanpa catatan).
  let body: unknown = {};
  const raw = await req.text();
  if (raw.trim() !== '') {
    try {
      body = JSON.parse(raw);
    } catch {
      return NextResponse.json(badRequest('invalid_json', 'Badan permintaan harus JSON'), { status: 400 });
    }
  }
  const parsed = refundDoneBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      validationError('validation_failed', 'Data tidak sah', undefined, toFieldErrors(parsed.error)),
      { status: 422 },
    );
  }
  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;
  try {
    return NextResponse.json({ data: await markPurchaseRefunded(params.id, scoped.scope, actor, parsed.data.note ?? null) });
  } catch (err) {
    return staffPurchaseErrorResponse(err);
  }
});
```

- [ ] **Step 5: Jalankan tes untuk memastikan lolos**

Run: `npx vitest run tests/services/package-purchases-staff.service.test.ts tests/services/package-purchases-actions.routes.test.ts && npx tsc --noEmit`
Expected: semua PASS; tsc 0 error.

- [ ] **Step 6: Commit**

```bash
git add src/repositories/package-purchases.repo.ts src/services/packages/staff-validation.ts src/services/packages/staff.service.ts src/app/api/v1/package-purchases tests/services/package-purchases-staff.service.test.ts tests/services/package-purchases-actions.routes.test.ts
git commit -m "feat(paket-sesi): admin menandai refund pembelian paket selesai

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 10: Kuota paket klien untuk Janji Manual

**Files:**
- Modify: `src/repositories/package-purchases.repo.ts` (`listActivePurchasesForPatient`)
- Modify: `src/services/packages/staff.service.ts` (`packageQuotaForClient`)
- Create: `src/app/api/v1/clients/[id]/package-quota/route.ts`
- Modify: `tests/services/package-purchases-staff.service.test.ts`, `tests/services/package-purchases-actions.routes.test.ts`

**Interfaces:**
- Consumes: `mappingUsable` (staff-view), `lastSchedulableDate`, `professionalNameOf`, `findMappingsByIds`, `findDoctorById`.
- Produces:
  - `listActivePurchasesForPatient(patientId: bigint, scope: { clinicId?: bigint; doctorId?: bigint }, limit?: number): Promise<PurchaseRow[]>`.
  - `type QuotaItem`, `type QuotaPurchase` (persis "Kontrak API staf"); `packageQuotaForClient(patientId: number, scope: ServiceScope, now?: Date): Promise<QuotaPurchase[]>`.

- [ ] **Step 1: Tulis tes yang gagal**

Di `tests/services/package-purchases-staff.service.test.ts`, tambahkan di akhir berkas:

```ts
describe('packageQuotaForClient (Janji Manual, spec 2026-12-18 §2, §6)', () => {
  const quotaPurchase = (id: string, expiresAt: Date | null) => purchase({ id, expiresAt });

  beforeEach(() => {
    repo.listActivePurchasesForPatient.mockResolvedValue([
      quotaPurchase('clbeli0000000000000000002', null),
      quotaPurchase('clbeli0000000000000000001', new Date('2027-01-31T16:59:59.999Z')),
    ]);
  });

  it('cakupan diteruskan; kedaluwarsa paling dulu di atas; item membawa sisa dan id layanan', async () => {
    const out = await staff.packageQuotaForClient(522, scope(4n, null), NOW);
    expect(repo.listActivePurchasesForPatient).toHaveBeenCalledWith(522n, { clinicId: 4n, doctorId: undefined });
    expect(out.map((q) => q.purchaseId)).toEqual(['clbeli0000000000000000001', 'clbeli0000000000000000002']);
    expect(out[0]).toEqual({
      purchaseId: 'clbeli0000000000000000001',
      packageName: 'Paket Terapi 4 Sesi',
      professional: { id: 34, name: 'Dianda' },
      clinicId: 4,
      expiresAt: '2027-01-31T16:59:59.999Z',
      lastDate: '2027-01-31',
      items: [{ purchaseItemId: ITEM, mappingId: 502, serviceId: 3002, serviceName: 'Konseling Individu', durationMinutes: 60, quantity: 4, remaining: 1 }],
    });
    expect(out[1]).toMatchObject({ expiresAt: null, lastDate: '2027-02-16' });
  });

  it('psikolog: hanya pembelian miliknya', async () => {
    await staff.packageQuotaForClient(522, scope(null, 34n), NOW);
    expect(repo.listActivePurchasesForPatient).toHaveBeenCalledWith(522n, { clinicId: undefined, doctorId: 34n });
  });

  it('layanan nonaktif atau item tanpa sisa: pembelian tidak muncul', async () => {
    services.findMappingsByIds.mockResolvedValue([{ id: 502n, serviceId: 3002n, doctorId: 34n, clinicId: 4n, isActive: false, optionOf: null }]);
    expect(await staff.packageQuotaForClient(522, scope(null, null), NOW)).toEqual([]);
  });

  it('masa berlaku sudah lewat hari ini: tidak muncul', async () => {
    repo.listActivePurchasesForPatient.mockResolvedValue([quotaPurchase('clbeli0000000000000000003', new Date('2026-12-16T16:59:59.999Z'))]);
    expect(await staff.packageQuotaForClient(522, scope(null, null), NOW)).toEqual([]);
  });

  it('cakupan kosong: [] tanpa query', async () => {
    expect(await staff.packageQuotaForClient(522, scope(null, null, true), NOW)).toEqual([]);
    expect(repo.listActivePurchasesForPatient).not.toHaveBeenCalled();
  });
});
```

Di `tests/services/package-purchases-actions.routes.test.ts`:

(a) Tambahkan setelah impor rute `refundDone`:

```ts
import * as quota from '@/app/api/v1/clients/[id]/package-quota/route';
```

(b) Tambahkan di akhir berkas:

```ts
describe('GET /api/v1/clients/{id}/package-quota', () => {
  const get = (role: Role | null, id: string) =>
    callRoute(quota.GET, { method: 'GET', path: `/api/v1/clients/${id}/package-quota`, role, params: { id } });

  it('tanpa Authorization: 401', async () => {
    expect((await get(null, '522')).status).toBe(401);
  });

  it('id bukan angka positif: 400 invalid_client_id', async () => {
    for (const id of ['abc', '0', '-3']) {
      const res = await get('RECEPTIONIST', id);
      expect(res.status).toBe(400);
      expect(res.json.code).toBe('invalid_client_id');
    }
    expect(svc.packageQuotaForClient).not.toHaveBeenCalled();
  });

  it.each<Role>(['RECEPTIONIST', 'PROFESSIONAL', 'CLINIC_ADMIN'])('%s: 200 { data } dengan cakupan', async (role) => {
    svc.packageQuotaForClient.mockResolvedValue([{ purchaseId: PUR }]);
    const res = await get(role, '522');
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ data: [{ purchaseId: PUR }] });
    expect(svc.packageQuotaForClient).toHaveBeenCalledWith(522, SCOPE);
  });
});
```

- [ ] **Step 2: Jalankan tes untuk memastikan gagal**

Run: `npx vitest run tests/services/package-purchases-staff.service.test.ts tests/services/package-purchases-actions.routes.test.ts`
Expected: FAIL — `staff.packageQuotaForClient is not a function`, rute kuota belum ada.

- [ ] **Step 3: Repo dan service**

Di `src/repositories/package-purchases.repo.ts`, tambahkan setelah `listPurchasesForStaff`:

```ts
/** Pembelian active milik satu klien dalam cakupan (Janji Manual). Urutan akhir diatur service. */
export async function listActivePurchasesForPatient(
  patientId: bigint,
  scope: { clinicId?: bigint; doctorId?: bigint },
  limit = 20,
): Promise<PurchaseRow[]> {
  return (await prisma.packagePurchase.findMany({
    where: {
      patientId,
      status: PURCHASE_STATUS.ACTIVE,
      ...(scope.clinicId !== undefined ? { clinicId: scope.clinicId } : {}),
      ...(scope.doctorId !== undefined ? { doctorId: scope.doctorId } : {}),
    },
    include: INCLUDE,
    orderBy: [{ expiresAt: 'asc' }, { createdAt: 'asc' }],
    take: limit,
  })) as PurchaseRow[];
}
```

Di `src/services/packages/staff.service.ts`:

(a) Tambahkan `SESSION_QUOTA_STATUS,` dan `listActivePurchasesForPatient,` ke impor dari `@/repositories/package-purchases.repo`, lalu tambahkan impor:

```ts
import { DEFAULT_TIMEZONE } from '@/lib/time';
import { findDoctorById, type WpDoctor } from '@/repositories/wp/doctors.repo';
import { findMappingsByIds } from '@/repositories/wp/services.repo';
import { localDate } from '@/services/booking/booking-policy';
import { lastSchedulableDate } from './policy';
import { mappingUsable } from './staff-view';
import { professionalNameOf } from './view';
```

(Gabungkan `mappingUsable` ke impor `./staff-view` yang sudah ada.)

(b) Tambahkan di akhir berkas:

```ts
/* ------------------------------------------------------------------ */
/* Kuota klien untuk Janji Manual                                      */
/* ------------------------------------------------------------------ */

export type QuotaItem = {
  purchaseItemId: string;
  mappingId: number;
  serviceId: number;
  serviceName: string;
  durationMinutes: number;
  quantity: number;
  remaining: number;
};

export type QuotaPurchase = {
  purchaseId: string;
  packageName: string;
  professional: { id: number; name: string };
  clinicId: number;
  expiresAt: string | null;
  lastDate: string;
  items: QuotaItem[];
};

/**
 * Pembelian active klien dalam cakupan staf yang masih bisa dijadwalkan: lastDate ≥ hari ini dan
 * minimal satu item tersedia dengan sisa > 0 (spec 2026-12-18 §2). Kedaluwarsa paling dulu di atas,
 * tanpa batas di akhir (§6). Daftar kosong = Janji Manual tanpa pilihan "Pakai kuota paket".
 */
export async function packageQuotaForClient(patientId: number, scope: ServiceScope, now: Date = new Date()): Promise<QuotaPurchase[]> {
  if (scope.empty) return [];
  const rows = await listActivePurchasesForPatient(BigInt(patientId), {
    clinicId: scope.clinicId ?? undefined,
    doctorId: scope.doctorId ?? undefined,
  });
  if (rows.length === 0) return [];

  const mappingIds = [...new Set(rows.flatMap((p) => p.items.map((i) => i.mappingId.toString())))].map((s) => BigInt(s));
  const mappings = new Map((await findMappingsByIds(mappingIds)).map((m) => [m.id.toString(), m] as const));
  const doctors = new Map<string, WpDoctor | null>();
  for (const id of [...new Set(rows.map((p) => p.doctorId.toString()))]) doctors.set(id, await findDoctorById(BigInt(id)));

  const out: QuotaPurchase[] = [];
  for (const p of rows) {
    const doctor = doctors.get(p.doctorId.toString()) ?? null;
    const tz = doctor?.timezone || DEFAULT_TIMEZONE;
    const lastDate = lastSchedulableDate(now, p.expiresAt ? localDate(p.expiresAt, tz) : null, tz);
    if (lastDate < localDate(now, tz)) continue;
    const items = p.items.flatMap((i): QuotaItem[] => {
      const m = mappings.get(i.mappingId.toString());
      const remaining = i.quantity - i.sessions.filter((s) => s.status !== SESSION_QUOTA_STATUS.RETURNED).length;
      if (remaining <= 0 || !mappingUsable(m, p)) return [];
      return [
        {
          purchaseItemId: i.id,
          mappingId: Number(i.mappingId),
          serviceId: Number(m.serviceId),
          serviceName: i.serviceName,
          durationMinutes: i.durationMinutes,
          quantity: i.quantity,
          remaining,
        },
      ];
    });
    if (items.length === 0) continue;
    out.push({
      purchaseId: p.id,
      packageName: p.packageName,
      professional: { id: Number(p.doctorId), name: professionalNameOf(doctor) },
      clinicId: Number(p.clinicId),
      expiresAt: p.expiresAt ? p.expiresAt.toISOString() : null,
      lastDate,
      items,
    });
  }
  return out.sort((a, b) => (a.expiresAt ?? '9999').localeCompare(b.expiresAt ?? '9999'));
}
```

- [ ] **Step 4: Rute**

Buat `src/app/api/v1/clients/[id]/package-quota/route.ts`:

```ts
/**
 * GET /api/v1/clients/{id}/package-quota — kuota paket klien untuk Janji Manual (spec 2026-12-18 §2).
 * Semua peran staf; hasil dibatasi cakupan (readScopeFor). Klien sendiri tidak melihat apa pun.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import type { Actor } from '@/lib/auth';
import { badRequest } from '@/lib/problem-details';
import { scopeForRequest } from '@/services/service-catalog/scope';
import { packageQuotaForClient } from '@/services/packages/staff.service';

export const dynamic = 'force-dynamic';

type RouteParams = { params: { id: string } };

export const GET = withAuth(async (_req: NextRequest, ctx) => {
  const { actor, params } = ctx as { actor: Actor } & RouteParams;
  const id = Number(params.id);
  if (!/^\d+$/.test(params.id) || !Number.isSafeInteger(id) || id <= 0) {
    return NextResponse.json(badRequest('invalid_client_id', 'Id klien tidak sah'), { status: 400 });
  }
  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;
  return NextResponse.json({ data: await packageQuotaForClient(id, scoped.scope) });
});
```

- [ ] **Step 5: Jalankan tes untuk memastikan lolos**

Run: `npx vitest run tests/services/package-purchases-staff.service.test.ts tests/services/package-purchases-actions.routes.test.ts tests/lib/auth/owner-routes.test.ts && npx tsc --noEmit`
Expected: semua PASS; tsc 0 error.

- [ ] **Step 6: Commit**

```bash
git add src/repositories/package-purchases.repo.ts src/services/packages/staff.service.ts 'src/app/api/v1/clients/[id]/package-quota/route.ts' tests/services/package-purchases-staff.service.test.ts tests/services/package-purchases-actions.routes.test.ts
git commit -m "feat(paket-sesi): kuota paket klien untuk Janji Manual

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 11: Janji Manual dari kuota paket (sesi staf, slot, Idempotency-Key, catatan, token janji)

**Files:**
- Modify: `src/services/packages/appointments.ts` (`bookStaffPackageAppointment`)
- Modify: `tests/unit/approval/status-writers-invariant.test.ts`
- Modify: `src/services/packages/slots.ts` (`checkStaffPackageSlot`, refactor `freeInSchedule`)
- Modify: `src/services/packages/link.service.ts` (`export` pada `usableMapping`, `lastDateFor`)
- Modify: `src/services/packages/staff-validation.ts` (`staffSessionBodySchema`, `IDEMPOTENCY_KEY_MAX`)
- Create: `src/services/packages/staff-sessions.service.ts`
- Create: `src/app/api/v1/package-purchases/[id]/sessions/route.ts`
- Create: `src/app/api/v1/package-purchases/[id]/slots/route.ts`
- Modify: `tests/unit/packages/appointments.test.ts`
- Create: `tests/unit/packages/staff-slots.test.ts`, `tests/services/package-purchases-sessions.service.test.ts`, `tests/services/package-purchases-sessions.routes.test.ts`

**Interfaces:**
- Consumes: `recordSession`, `findPaidOrderForPurchase`, `createAppointment`, `cancelPackageAppointment`, `hhmmss`/`plusMinutes`/`slotProblem`/`packageSlotsForRange`, `loadInScope`/`NOT_ACTIVE`/`getStaffPurchase` (Task 6), `claimIdempotencyKey`/`completeIdempotencyKey`/`releaseIdempotencyKey`/`fingerprintOf`.
- Produces:
  - `bookStaffPackageAppointment(appointmentId: number, order: Pick<PaymentOrder, 'gateway' | 'wcOrderId' | 'transactionId'>): Promise<void>`.
  - `type StaffSlotVerdict = 'ok' | 'past' | 'crosses_midnight' | 'beyond_validity' | 'taken'`; `checkStaffPackageSlot(target: SlotTarget, slot: { date: string; startTime: string; lastDate: string; timeZone: string; outsideSchedule: boolean }, now?: Date): Promise<StaffSlotVerdict>`.
  - `usableMapping(purchase: PurchaseRow, mappingId: bigint): Promise<ClinicServiceRow | null>`, `lastDateFor(purchase: PurchaseRow, now: Date): Promise<{ tz: string; lastDate: string }>` (kini diekspor dari link.service).
  - `staffSessionBodySchema`, `type StaffSessionInput` (`{ purchaseItemId: string; date: string; startTime: string; outsideSchedule: boolean; notes?: string }`), `IDEMPOTENCY_KEY_MAX = 128`.
  - Respons rute `POST …/sessions`: `{ data: { appointmentId: number; appointmentToken: string; purchase: StaffPurchaseDetail } }` (spec §5b).
  - `STAFF_SCHEDULED_ACTION = 'package_session.staff_scheduled'`; `scheduleByStaff(id, scope, actor, input: StaffSessionInput, now?): Promise<{ appointmentId: number }>`; `staffSlots(id, scope, purchaseItemId, from, to, now?): Promise<{ purchaseItemId: string; lastDate: string | null; days: PublicDaySlots[] }>`; `findStaffSessionAt(purchaseId, purchaseItemId, date, startTime): Promise<number | null>`.

- [ ] **Step 1: Tulis tes unit yang gagal**

Di `tests/unit/packages/appointments.test.ts`, ganti `import { cancelPackageAppointment, confirmPackageAppointment } from '@/services/packages/appointments';` dengan:

```ts
import { bookStaffPackageAppointment, cancelPackageAppointment, confirmPackageAppointment } from '@/services/packages/appointments';
import { APPOINTMENT_STATUS } from '@/repositories/wp/appointments.repo';
```

dan tambahkan di akhir berkas:

```ts
describe('bookStaffPackageAppointment (Janji Manual dari kuota, spec 2026-12-18 keputusan 4)', () => {
  it('BOOKED dengan data pembayaran order paket, pengingat disinkronkan, tanpa menanyakan persetujuan', async () => {
    sessions.findSessionById.mockResolvedValue(row({ status: SESSION_STATUS.BOOKED }));
    await bookStaffPackageAppointment(901, ORDER);
    expect(writes.setAppointmentStatus).toHaveBeenCalledWith(901, APPOINTMENT_STATUS.BOOKED, { gateway: 'xendit', wcOrderId: 4001, transactionId: 'tx1' });
    expect(reminders.syncSessionReminders).toHaveBeenCalledWith(expect.objectContaining({ id: 901 }));
    expect(approval.shouldHoldForApproval).not.toHaveBeenCalled();
    expect(approval.holdForApproval).not.toHaveBeenCalled();
  });
});
```

Di `tests/unit/approval/status-writers-invariant.test.ts`, ganti entri:

```ts
  'src/services/packages/appointments.ts': {
    writes: 2,
    approvalAware: true,
    why: 'paket sesi: pembatalan janji paket (tanpa refund) dan konfirmasi sesi lunas (persetujuan atau BOOKED)',
  },
```

dengan:

```ts
  'src/services/packages/appointments.ts': {
    writes: 3,
    approvalAware: true,
    why: 'paket sesi: pembatalan janji paket (tanpa refund), konfirmasi sesi lunas (persetujuan atau BOOKED), dan Janji Manual dari kuota (BOOKED tanpa persetujuan psikolog, spec 2026-12-18 keputusan 4)',
  },
```

Buat `tests/unit/packages/staff-slots.test.ts`:

```ts
/**
 * Slot Janji Manual dari kuota (spec 2026-12-18 §2): masa depan saja (tanpa jeda 60 menit publik),
 * dalam jadwal seperti sesi paket, atau di luar jadwal dengan pemeriksaan bentrok janji saja.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const gen = vi.hoisted(() => ({ generateSlots: vi.fn() }));
vi.mock('@/services/professional/availability.service', () => gen);
const google = vi.hoisted(() => ({ googleBusyForRange: vi.fn() }));
vi.mock('@/services/integrations/google-busy.service', () => google);
const appts = vi.hoisted(() => ({ findConflictingAppointments: vi.fn() }));
vi.mock('@/repositories/wp/appointments.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/appointments.repo')>()), ...appts }));
vi.mock('@/services/public/public-catalog.service', () => ({ slotsForRange: vi.fn() }));

import { checkStaffPackageSlot } from '@/services/packages/slots';

const NOW = new Date('2026-12-18T03:00:00Z'); // 10:00 WIB
const target = { doctorId: 34, clinicId: 4, serviceId: 3002, durationMinutes: 60 };
const slot = (over: Record<string, unknown> = {}) => ({
  date: '2026-12-18', startTime: '10:30:00', lastDate: '2027-02-16', timeZone: 'Asia/Jakarta', outsideSchedule: false, ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  gen.generateSlots.mockResolvedValue([{ startTime: '10:30:00' }]);
  google.googleBusyForRange.mockResolvedValue({});
  appts.findConflictingAppointments.mockResolvedValue([]);
});

describe('checkStaffPackageSlot', () => {
  it('30 menit lagi, dalam jadwal: ok (staf tidak terkena jeda 60 menit booking publik); Google dibaca langsung', async () => {
    expect(await checkStaffPackageSlot(target, slot(), NOW)).toBe('ok');
    expect(gen.generateSlots).toHaveBeenCalledWith(34, '2026-12-18', 3002, 4);
    expect(google.googleBusyForRange).toHaveBeenCalledWith(expect.objectContaining({ professionalId: 34, cache: false }));
  });

  it('jam mulai tepat sekarang atau sudah lewat: past', async () => {
    expect(await checkStaffPackageSlot(target, slot({ startTime: '10:00:00' }), NOW)).toBe('past');
    expect(await checkStaffPackageSlot(target, slot({ date: '2026-12-17', startTime: '15:00:00' }), NOW)).toBe('past');
    expect(gen.generateSlots).not.toHaveBeenCalled();
  });

  it('melewati tengah malam: crosses_midnight', async () => {
    expect(await checkStaffPackageSlot(target, slot({ date: '2026-12-19', startTime: '23:30:00' }), NOW)).toBe('crosses_midnight');
  });

  it('setelah lastDate: beyond_validity', async () => {
    expect(await checkStaffPackageSlot(target, slot({ date: '2027-02-17' }), NOW)).toBe('beyond_validity');
  });

  it('dalam jadwal: tidak ada di slot, atau Google sibuk → taken', async () => {
    gen.generateSlots.mockResolvedValueOnce([{ startTime: '11:00:00' }]);
    expect(await checkStaffPackageSlot(target, slot(), NOW)).toBe('taken');
    google.googleBusyForRange.mockResolvedValueOnce({ '2026-12-18': [{ start: 600, end: 660 }] });
    expect(await checkStaffPackageSlot(target, slot(), NOW)).toBe('taken');
  });

  it('di luar jadwal: hanya bentrok janji psikolog yang diperiksa', async () => {
    expect(await checkStaffPackageSlot(target, slot({ startTime: '20:00:00', outsideSchedule: true }), NOW)).toBe('ok');
    expect(gen.generateSlots).not.toHaveBeenCalled();
    expect(google.googleBusyForRange).not.toHaveBeenCalled();
    expect(appts.findConflictingAppointments).toHaveBeenCalledWith({ doctorId: 34n, date: '2026-12-18', startTime: '20:00:00', endTime: '21:00:00' });
    appts.findConflictingAppointments.mockResolvedValueOnce([{ id: 1n }]);
    expect(await checkStaffPackageSlot(target, slot({ startTime: '20:00:00', outsideSchedule: true }), NOW)).toBe('taken');
  });
});
```

- [ ] **Step 2: Tulis tes service yang gagal**

Buat `tests/services/package-purchases-sessions.service.test.ts`:

```ts
/**
 * Janji Manual dari kuota (spec 2026-12-18 keputusan 4, §2): sukses, kuota habis, layanan nonaktif,
 * di luar jadwal, batal admin di tengah jalan, dan slot staf. Urutan: plugin → recordSession → BOOKED.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '@/lib/auth';
import type { ServiceScope } from '@/services/service-catalog/scope';

const repo = vi.hoisted(() => ({ findPurchase: vi.fn(), recordSession: vi.fn(), findPaidOrderForPurchase: vi.fn() }));
vi.mock('@/repositories/package-purchases.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/package-purchases.repo')>()), ...repo }));
const services = vi.hoisted(() => ({ findMappingsByIds: vi.fn() }));
vi.mock('@/repositories/wp/services.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/services.repo')>()), ...services }));
const doctors = vi.hoisted(() => ({ findDoctorById: vi.fn() }));
vi.mock('@/repositories/wp/doctors.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/doctors.repo')>()), ...doctors }));
const slots = vi.hoisted(() => ({ checkStaffPackageSlot: vi.fn(), packageSlotsForRange: vi.fn() }));
vi.mock('@/services/packages/slots', async (orig) => ({ ...(await orig<typeof import('@/services/packages/slots')>()), ...slots }));
const writes = vi.hoisted(() => ({ createAppointment: vi.fn() }));
vi.mock('@/repositories/wp/appointments.write', () => writes);
const appts = vi.hoisted(() => ({ cancelPackageAppointment: vi.fn(), bookStaffPackageAppointment: vi.fn() }));
vi.mock('@/services/packages/appointments', () => appts);
const sessions = vi.hoisted(() => ({ listSessionsByIds: vi.fn() }));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()),
  listSessionsByIds: (...a: unknown[]) => sessions.listSessionsByIds(...a),
}));
const log = vi.hoisted(() => ({ audit: vi.fn(), logging: { audit: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import { WpEndpointError } from '@/lib/wp-endpoint';
import { findStaffSessionAt, scheduleByStaff, staffSlots } from '@/services/packages/staff-sessions.service';

const NOW = new Date('2026-12-18T03:00:00Z'); // 10:00 WIB
const PUR = 'clpembelian000000000000001';
const ITEM = 'clpitem0000000000000000001';
const ACTOR = { id: 'u-resepsionis', role: 'RECEPTIONIST', practiceId: null } as Actor;
const SCOPE: ServiceScope = { clinicId: 4n, doctorId: null, empty: false };
const ORDER = { id: 'po1', gateway: 'xendit', wcOrderId: 4001, transactionId: 'tx' };

const ses = (appointmentId: number, status: string, origin = 'link') => ({ id: `s${appointmentId}`, appointmentId: BigInt(appointmentId), status, origin });
const purchase = (over: Record<string, unknown> = {}, sessionsList = [ses(901, 'consumed'), ses(960, 'scheduled', 'staff')]) => ({
  id: PUR, status: 'active', doctorId: 34n, clinicId: 4n, patientId: 522n, expiresAt: new Date('2027-03-01T16:59:59.999Z'),
  items: [{ id: ITEM, mappingId: 502n, serviceId: 3002n, serviceName: 'Konseling Individu', durationMinutes: 60, quantity: 4, sessions: sessionsList }],
  ...over,
});
const input = (over: Record<string, unknown> = {}) => ({ purchaseItemId: ITEM, date: '2026-12-22', startTime: '10:00', outsideSchedule: false, ...over });

beforeEach(() => {
  vi.clearAllMocks();
  repo.findPurchase.mockResolvedValue(purchase());
  repo.recordSession.mockResolvedValue({ ok: true, session: { id: 'ses-baru' } });
  repo.findPaidOrderForPurchase.mockResolvedValue(ORDER);
  services.findMappingsByIds.mockResolvedValue([{ id: 502n, serviceId: 3002n, doctorId: 34n, clinicId: 4n, isActive: true, optionOf: null }]);
  doctors.findDoctorById.mockResolvedValue({ id: 34n, timezone: 'Asia/Jakarta' });
  slots.checkStaffPackageSlot.mockResolvedValue('ok');
  writes.createAppointment.mockResolvedValue({ id: 950, status: 2 });
  appts.cancelPackageAppointment.mockResolvedValue(undefined);
  appts.bookStaffPackageAppointment.mockResolvedValue(undefined);
});

describe('scheduleByStaff', () => {
  it('sukses: janji lewat plugin → kuota origin staff → BOOKED dengan order paket; audit', async () => {
    expect(await scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).toEqual({ appointmentId: 950 });
    expect(slots.checkStaffPackageSlot).toHaveBeenCalledWith(
      { doctorId: 34, clinicId: 4, serviceId: 3002, durationMinutes: 60 },
      { date: '2026-12-22', startTime: '10:00:00', lastDate: '2027-02-16', timeZone: 'Asia/Jakarta', outsideSchedule: false },
      NOW,
    );
    expect(writes.createAppointment).toHaveBeenCalledWith({
      clinicId: 4, doctorId: 34, patientId: 522, startDate: '2026-12-22', startTime: '10:00:00', endDate: '2026-12-22', endTime: '11:00:00', serviceIds: [3002],
    });
    expect(repo.recordSession).toHaveBeenCalledWith({ purchaseItemId: ITEM, appointmentId: 950, origin: 'staff', openStatuses: ['active'] });
    expect(appts.bookStaffPackageAppointment).toHaveBeenCalledWith(950, ORDER);
    const order = [writes.createAppointment, repo.recordSession, appts.bookStaffPackageAppointment].map((f) => f.mock.invocationCallOrder[0]);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(log.logging.audit).toHaveBeenCalledWith(
      'package_session.staff_scheduled',
      expect.objectContaining({ userId: 'u-resepsionis', resourceId: PUR, metadata: expect.objectContaining({ appointmentId: 950, outsideSchedule: false }) }),
    );
  });

  it('catatan diteruskan ke description janji, seperti Janji Manual (spec §5b)', async () => {
    await scheduleByStaff(PUR, SCOPE, ACTOR, input({ notes: 'Klien minta sesi daring' }), NOW);
    expect(writes.createAppointment).toHaveBeenCalledWith(expect.objectContaining({ description: 'Klien minta sesi daring' }));
  });

  it('di luar jadwal: flag diteruskan ke pemeriksa slot', async () => {
    await scheduleByStaff(PUR, SCOPE, ACTOR, input({ startTime: '19:30', outsideSchedule: true }), NOW);
    expect(slots.checkStaffPackageSlot.mock.calls[0][1]).toMatchObject({ startTime: '19:30:00', outsideSchedule: true });
  });

  it('kuota habis saat dicatat (staf lain lebih dulu): janji dibatalkan lagi, 409 quota_exhausted', async () => {
    repo.recordSession.mockResolvedValue({ ok: false, reason: 'quota_exhausted' });
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).rejects.toMatchObject({ code: 'quota_exhausted' });
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(950, null, NOW);
    expect(appts.bookStaffPackageAppointment).not.toHaveBeenCalled();
  });

  it('admin membatalkan pembelian di antara pemeriksaan dan kunci: janji dibatalkan, 409 purchase_not_active', async () => {
    repo.recordSession.mockResolvedValue({ ok: false, reason: 'purchase_not_open' });
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).rejects.toMatchObject({ code: 'purchase_not_active' });
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(950, null, NOW);
  });

  it('recordSession melempar: janji dibatalkan, galat asli diteruskan (5xx)', async () => {
    repo.recordSession.mockRejectedValue(new Error('deadlock'));
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).rejects.toThrow('deadlock');
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(950, null, NOW);
  });

  it('melepas janji yatim gagal: dicatat level error, galat kuota tetap 409', async () => {
    repo.recordSession.mockResolvedValue({ ok: false, reason: 'quota_exhausted' });
    appts.cancelPackageAppointment.mockRejectedValue(new Error('plugin 503'));
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).rejects.toMatchObject({ code: 'quota_exhausted' });
    expect(log.logging.error).toHaveBeenCalled();
  });

  it('layanan nonaktif: 422 service_unavailable tanpa membuat janji', async () => {
    services.findMappingsByIds.mockResolvedValue([{ id: 502n, serviceId: 3002n, doctorId: 34n, clinicId: 4n, isActive: false, optionOf: null }]);
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).rejects.toMatchObject({ code: 'service_unavailable' });
    expect(writes.createAppointment).not.toHaveBeenCalled();
  });

  it('kuota sudah penuh (pemeriksaan awal): 409 quota_exhausted tanpa membuat janji', async () => {
    repo.findPurchase.mockResolvedValue(purchase({}, [ses(901, 'consumed'), ses(902, 'scheduled'), ses(903, 'scheduled'), ses(904, 'consumed')]));
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).rejects.toMatchObject({ code: 'quota_exhausted' });
    expect(writes.createAppointment).not.toHaveBeenCalled();
  });

  it('item bukan milik pembelian: 422 validation_failed', async () => {
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input({ purchaseItemId: 'clitemlain00000000000001' }), NOW)).rejects.toMatchObject({
      _tag: 'validation',
    });
  });

  it.each([
    ['past', 'slot_in_past'],
    ['crosses_midnight', 'crosses_midnight'],
    ['beyond_validity', 'beyond_validity'],
    ['taken', 'slot_taken'],
  ])('slot %s → %s dengan info sesi', async (verdict, code) => {
    slots.checkStaffPackageSlot.mockResolvedValue(verdict);
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).rejects.toMatchObject({
      code,
      extra: { purchaseItemId: ITEM, date: '2026-12-22', startTime: '10:00' },
    });
    expect(writes.createAppointment).not.toHaveBeenCalled();
  });

  it('plugin menyatakan slot terisi: 409 slot_taken', async () => {
    writes.createAppointment.mockRejectedValue(new WpEndpointError('jadwal bentrok', 409, 'praktiqu_schedule_conflict'));
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).rejects.toMatchObject({ code: 'slot_taken' });
  });

  it('BOOKED gagal SETELAH kuota tercatat: tidak melempar (rekonsiliasi per jam menyusul)', async () => {
    appts.bookStaffPackageAppointment.mockRejectedValue(new Error('plugin 503'));
    expect(await scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).toEqual({ appointmentId: 950 });
    expect(log.logging.error).toHaveBeenCalled();
  });

  it.each(['pending_payment', 'expired', 'completed', 'cancelled'])('pembelian %s: 409 purchase_not_active', async (status) => {
    repo.findPurchase.mockResolvedValue(purchase({ status }));
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).rejects.toMatchObject({ code: 'purchase_not_active' });
  });

  it('klinik lain: 404 purchase_not_found', async () => {
    await expect(scheduleByStaff(PUR, { clinicId: 5n, doctorId: null, empty: false }, ACTOR, input(), NOW)).rejects.toMatchObject({ code: 'purchase_not_found' });
  });
});

describe('staffSlots', () => {
  it('slot paket dipotong di lastDate', async () => {
    slots.packageSlotsForRange.mockResolvedValue([{ date: '2026-12-22', slots: [] }]);
    expect(await staffSlots(PUR, SCOPE, ITEM, '2026-12-20', '2026-12-31', NOW)).toEqual({
      purchaseItemId: ITEM, lastDate: '2027-02-16', days: [{ date: '2026-12-22', slots: [] }],
    });
    expect(slots.packageSlotsForRange).toHaveBeenCalledWith(
      { doctorId: 34, clinicId: 4, serviceId: 3002, durationMinutes: 60 },
      { from: '2026-12-20', to: '2026-12-31', lastDate: '2027-02-16' },
      NOW,
    );
  });

  it('pembelian tidak active atau layanan tidak tersedia: kosong; item asing: 404 item_not_found', async () => {
    repo.findPurchase.mockResolvedValueOnce(purchase({ status: 'expired' }));
    expect(await staffSlots(PUR, SCOPE, ITEM, '2026-12-20', '2026-12-31', NOW)).toEqual({ purchaseItemId: ITEM, lastDate: null, days: [] });
    await expect(staffSlots(PUR, SCOPE, 'clitemlain00000000000001', '2026-12-20', '2026-12-31', NOW)).rejects.toMatchObject({ code: 'item_not_found' });
  });
});

describe('findStaffSessionAt (pengambilalihan Idempotency-Key basi)', () => {
  it('janji staf yang hidup di tanggal dan jam itu, atau null', async () => {
    sessions.listSessionsByIds.mockResolvedValue([{ id: 960, slotDate: '2026-12-22', startTime: '10:00:00', status: 'BOOKED' }]);
    expect(await findStaffSessionAt(PUR, ITEM, '2026-12-22', '10:00')).toBe(960);
    expect(await findStaffSessionAt(PUR, ITEM, '2026-12-22', '11:00')).toBeNull();
    expect(sessions.listSessionsByIds).toHaveBeenCalledWith([960]);
  });
});
```

`isWpSlotTaken` mengenali `WpEndpointError` berstatus 409 dengan kode `praktiqu_schedule_conflict` (`src/lib/wp-endpoint.ts`).

- [ ] **Step 3: Tulis tes rute yang gagal**

Buat `tests/services/package-purchases-sessions.routes.test.ts`:

```ts
/**
 * Rute Janji Manual dari kuota dan slot staf (spec 2026-12-18 §2): validasi, Idempotency-Key
 * (replay, kunci dipakai ulang, masih berjalan), dan pemetaan galat.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServiceScope } from '@/services/service-catalog/scope';
import { callRoute, type Role } from '../helpers/staff-request';

vi.mock('@/services/service-catalog/scope', async (orig) => ({
  ...(await orig<typeof import('@/services/service-catalog/scope')>()),
  scopeForRequest: vi.fn(),
}));
const svc = vi.hoisted(() => ({ scheduleByStaff: vi.fn(), staffSlots: vi.fn(), findStaffSessionAt: vi.fn() }));
vi.mock('@/services/packages/staff-sessions.service', () => svc);
const staff = vi.hoisted(() => ({ getStaffPurchase: vi.fn() }));
vi.mock('@/services/packages/staff.service', () => staff);
const idem = vi.hoisted(() => ({ claimIdempotencyKey: vi.fn(), completeIdempotencyKey: vi.fn(), releaseIdempotencyKey: vi.fn() }));
vi.mock('@/services/public/booking-idempotency.service', async (orig) => ({
  ...(await orig<typeof import('@/services/public/booking-idempotency.service')>()),
  ...idem,
}));

import { scopeForRequest } from '@/services/service-catalog/scope';
import { fingerprintOf } from '@/services/public/booking-idempotency.service';
import { signAppointmentToken, verifyAppointmentIdToken } from '@/lib/public/appointment-token';
import * as sessionsRoute from '@/app/api/v1/package-purchases/[id]/sessions/route';
import * as slotsRoute from '@/app/api/v1/package-purchases/[id]/slots/route';

const PUR = 'clpembelian000000000000001';
const ITEM = 'clpitem0000000000000000001';
const SCOPE: ServiceScope = { clinicId: 4n, doctorId: null, empty: false };
const BODY = { purchaseItemId: ITEM, date: '2026-12-22', startTime: '10:00' };
const PARSED = { ...BODY, outsideSchedule: false };

const post = (role: Role | null, body: unknown, headers: Record<string, string> = {}) =>
  callRoute(sessionsRoute.POST, { method: 'POST', path: `/api/v1/package-purchases/${PUR}/sessions`, role, body, headers, params: { id: PUR } });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(scopeForRequest).mockResolvedValue({ scope: SCOPE });
  svc.scheduleByStaff.mockResolvedValue({ appointmentId: 950 });
  staff.getStaffPurchase.mockResolvedValue({ id: PUR });
  idem.claimIdempotencyKey.mockResolvedValue({ kind: 'claimed' });
  idem.completeIdempotencyKey.mockResolvedValue(undefined);
  idem.releaseIdempotencyKey.mockResolvedValue(undefined);
});

describe('POST …/sessions', () => {
  it('tanpa Authorization: 401', async () => {
    expect((await post(null, BODY)).status).toBe(401);
  });

  it.each<Role>(['RECEPTIONIST', 'PROFESSIONAL', 'CLINIC_ADMIN', 'SUPER_ADMIN'])('%s tanpa kunci: 201 { data: { appointmentId, purchase } }', async (role) => {
    const res = await post(role, BODY);
    expect(res.status).toBe(201);
    expect(res.json).toEqual({ data: { appointmentId: 950, appointmentToken: signAppointmentToken(950), purchase: { id: PUR } } });
    expect(svc.scheduleByStaff).toHaveBeenCalledWith(PUR, SCOPE, expect.objectContaining({ role }), PARSED);
    expect(idem.claimIdempotencyKey).not.toHaveBeenCalled();
  });

  it('dengan kunci: diklaim dengan awalan paket-staf dan sidik badan, lalu dicatat dengan appointmentId', async () => {
    const res = await post('RECEPTIONIST', BODY, { 'Idempotency-Key': 'abc-123' });
    expect(res.status).toBe(201);
    expect(idem.claimIdempotencyKey).toHaveBeenCalledWith(`paket-staf:${PUR}:abc-123`, fingerprintOf(PARSED), expect.any(Function));
    expect(idem.completeIdempotencyKey).toHaveBeenCalledWith(`paket-staf:${PUR}:abc-123`, 950);
  });

  it('replay: 200 dengan janji yang sama, service tidak dipanggil lagi', async () => {
    idem.claimIdempotencyKey.mockResolvedValue({ kind: 'replay', appointmentId: 950 });
    const res = await post('RECEPTIONIST', BODY, { 'Idempotency-Key': 'abc-123' });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ data: { appointmentId: 950, appointmentToken: signAppointmentToken(950), purchase: { id: PUR } } });
    expect(svc.scheduleByStaff).not.toHaveBeenCalled();
  });

  it('kunci untuk badan lain: 422 idempotency_key_reused; masih berjalan: 409 booking_in_progress + Retry-After', async () => {
    idem.claimIdempotencyKey.mockResolvedValueOnce({ kind: 'fingerprint_mismatch' });
    expect((await post('RECEPTIONIST', BODY, { 'Idempotency-Key': 'k' })).json.code).toBe('idempotency_key_reused');
    idem.claimIdempotencyKey.mockResolvedValueOnce({ kind: 'in_progress' });
    const res = await post('RECEPTIONIST', BODY, { 'Idempotency-Key': 'k' });
    expect(res.status).toBe(409);
    expect(res.json.code).toBe('booking_in_progress');
    expect(res.headers.get('Retry-After')).toBe('2');
  });

  it('kunci > 128 karakter: 400 invalid_idempotency_key', async () => {
    const res = await post('RECEPTIONIST', BODY, { 'Idempotency-Key': 'x'.repeat(129) });
    expect(res.status).toBe(400);
    expect(res.json.code).toBe('invalid_idempotency_key');
  });

  it('service menolak: kunci dilepas dan galatnya dipetakan (409 quota_exhausted)', async () => {
    svc.scheduleByStaff.mockRejectedValue({ _tag: 'conflict', code: 'quota_exhausted', message: 'Kuota habis' });
    const res = await post('RECEPTIONIST', BODY, { 'Idempotency-Key': 'abc' });
    expect(res.status).toBe(409);
    expect(res.json.code).toBe('quota_exhausted');
    expect(idem.releaseIdempotencyKey).toHaveBeenCalledWith(`paket-staf:${PUR}:abc`);
  });

  it('galat slot membawa info sesi di tingkat atas', async () => {
    svc.scheduleByStaff.mockRejectedValue({
      _tag: 'unprocessable', code: 'slot_in_past', message: 'x', extra: { purchaseItemId: ITEM, date: '2026-12-22', startTime: '10:00' },
    });
    const res = await post('RECEPTIONIST', BODY);
    expect(res.status).toBe(422);
    expect(res.json).toMatchObject({ code: 'slot_in_past', purchaseItemId: ITEM, date: '2026-12-22', startTime: '10:00' });
  });

  it('token janji temu bisa diverifikasi seperti token booking publik (nomor register, spec §5b)', async () => {
    const res = await post('RECEPTIONIST', BODY);
    expect(verifyAppointmentIdToken(res.json.data.appointmentToken)).toBe(950);
  });

  it('catatan ≤ 1000 diteruskan apa adanya', async () => {
    await post('RECEPTIONIST', { ...BODY, notes: '  sesi daring  ' });
    expect(svc.scheduleByStaff).toHaveBeenCalledWith(PUR, SCOPE, expect.anything(), { ...PARSED, notes: '  sesi daring  ' });
  });

  it.each([[{}], [{ ...BODY, date: '22-12-2026' }], [{ ...BODY, outsideSchedule: 'ya' }], [{ ...BODY, extra: 1 }], [{ ...BODY, notes: 'x'.repeat(1001) }]])('badan %j: 422 validation_failed', async (body) => {
    const res = await post('RECEPTIONIST', body);
    expect(res.status).toBe(422);
    expect(res.json.code).toBe('validation_failed');
    expect(svc.scheduleByStaff).not.toHaveBeenCalled();
  });

  it('sesi tersimpan tapi rincian gagal dibangun: 503 purchase_view_failed', async () => {
    staff.getStaffPurchase.mockRejectedValue(new Error('db down'));
    const res = await post('RECEPTIONIST', BODY);
    expect(res.status).toBe(503);
    expect(res.json.code).toBe('purchase_view_failed');
  });
});

describe('GET …/slots', () => {
  const get = (qs: string) =>
    callRoute(slotsRoute.GET, { method: 'GET', path: `/api/v1/package-purchases/${PUR}/slots?${qs}`, role: 'RECEPTIONIST', params: { id: PUR } });

  it('200 { data }', async () => {
    svc.staffSlots.mockResolvedValue({ purchaseItemId: ITEM, lastDate: '2027-02-16', days: [] });
    const res = await get(`purchaseItemId=${ITEM}&from=2026-12-20&to=2026-12-31`);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ data: { purchaseItemId: ITEM, lastDate: '2027-02-16', days: [] } });
    expect(svc.staffSlots).toHaveBeenCalledWith(PUR, SCOPE, ITEM, '2026-12-20', '2026-12-31');
  });

  it('item tidak sah: 400 invalid_item; rentang > 31 hari: 400 invalid_range', async () => {
    expect((await get('purchaseItemId=X&from=2026-12-20&to=2026-12-31')).json.code).toBe('invalid_item');
    expect((await get(`purchaseItemId=${ITEM}&from=2026-12-01&to=2027-01-31`)).json.code).toBe('invalid_range');
  });
});
```

- [ ] **Step 4: Jalankan tes untuk memastikan gagal**

Run: `npx vitest run tests/unit/packages/appointments.test.ts tests/unit/approval/status-writers-invariant.test.ts tests/unit/packages/staff-slots.test.ts tests/services/package-purchases-sessions.service.test.ts tests/services/package-purchases-sessions.routes.test.ts`
Expected: FAIL — `bookStaffPackageAppointment`, `checkStaffPackageSlot`, `staff-sessions.service`, dan dua rute belum ada; invarian melihat 2 tulisan, bukan 3.

- [ ] **Step 5: Penulis status untuk Janji Manual**

Di `src/services/packages/appointments.ts`, tambahkan di akhir berkas:

```ts
/**
 * Janji Manual dari kuota paket (spec 2026-12-18 keputusan 4): langsung BOOKED tanpa persetujuan
 * psikolog, dengan data pembayaran order paket supaya KiviCare mengirim email booking-nya.
 * Sengaja tidak memanggil shouldHoldForApproval: staf yang menjadwalkan, bukan klien.
 */
export async function bookStaffPackageAppointment(
  appointmentId: number,
  order: Pick<PaymentOrder, 'gateway' | 'wcOrderId' | 'transactionId'>,
): Promise<void> {
  await setAppointmentStatus(appointmentId, APPOINTMENT_STATUS.BOOKED, {
    gateway: order.gateway,
    wcOrderId: order.wcOrderId,
    transactionId: order.transactionId,
  });
  const booked = await findSessionById(appointmentId);
  if (booked) await syncSessionReminders(booked);
}
```

- [ ] **Step 6: Pemeriksa slot staf**

Di `src/services/packages/slots.ts`:

(a) Ganti `import { isTooSoon } from '@/services/booking/booking-policy';` dengan:

```ts
import { findConflictingAppointments } from '@/repositories/wp/appointments.repo';
import { isTooSoon, minutesUntil } from '@/services/booking/booking-policy';
```

(b) Ganti seluruh fungsi `checkPackageSlot` dengan:

```ts
/** Jam praktik lewat generateSlots (libur, janji lain, Google ter-cache, jeda), lalu Google langsung. */
async function freeInSchedule(
  target: SlotTarget,
  slot: { date: string; startTime: string; timeZone: string },
): Promise<'ok' | 'taken'> {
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

export async function checkPackageSlot(
  target: SlotTarget,
  slot: { date: string; startTime: string; lastDate: string; timeZone: string },
  now: Date = new Date(),
): Promise<SlotVerdict> {
  if (isTooSoon(slot.date, slot.startTime, now)) return 'too_soon';
  if (slot.date > slot.lastDate) return 'beyond_validity';
  return freeInSchedule(target, slot);
}

export type StaffSlotVerdict = 'ok' | 'past' | 'crosses_midnight' | 'beyond_validity' | 'taken';

/**
 * Slot Janji Manual dari kuota paket (spec 2026-12-18 §2). Staf tidak terkena jeda minimum booking
 * publik (isTooSoon sengaja hanya untuk publik); jam mulainya cukup di masa depan. Tanpa
 * outsideSchedule: aturan jadwal yang sama dengan sesi paket. Dengan outsideSchedule (aturan "Jam lain
 * / di luar jadwal"): hanya tidak boleh bentrok dengan janji psikolog yang masih hidup.
 */
export async function checkStaffPackageSlot(
  target: SlotTarget,
  slot: { date: string; startTime: string; lastDate: string; timeZone: string; outsideSchedule: boolean },
  now: Date = new Date(),
): Promise<StaffSlotVerdict> {
  if (minutesUntil(slot.date, slot.startTime, now, slot.timeZone) <= 0) return 'past';
  // Jam selesai harus tetap di hari yang sama (TIME KiviCare tidak membungkus tengah malam).
  if (toMinutes(slot.startTime) + target.durationMinutes >= 24 * 60) return 'crosses_midnight';
  if (slot.date > slot.lastDate) return 'beyond_validity';
  if (!slot.outsideSchedule) return freeInSchedule(target, slot);
  const clashes = await findConflictingAppointments({
    doctorId: BigInt(target.doctorId),
    date: slot.date,
    startTime: slot.startTime,
    endTime: plusMinutes(slot.startTime, target.durationMinutes),
  });
  return clashes.length > 0 ? 'taken' : 'ok';
}
```

- [ ] **Step 7: Ekspor helper tautan dan skema badan**

Di `src/services/packages/link.service.ts`, ganti `async function lastDateFor(` dengan `export async function lastDateFor(`, dan `async function usableMapping(` dengan `export async function usableMapping(`.

Di `src/services/packages/staff-validation.ts`, tambahkan impor tepat setelah `import { z } from 'zod';`:

```ts
import { DATE_RE, PACKAGE_ID_RE, TIME_RE } from './public-validation';
```

lalu tambahkan di akhir berkas:

```ts
/** Panjang maksimum header Idempotency-Key Janji Manual dari kuota (kolom kunci varchar 191). */
export const IDEMPOTENCY_KEY_MAX = 128;

/** POST …/sessions — Janji Manual dari kuota. */
export const staffSessionBodySchema = z
  .object({
    purchaseItemId: z.string().regex(PACKAGE_ID_RE, 'purchaseItemId tidak sah'),
    date: z.string().regex(DATE_RE, 'date harus YYYY-MM-DD'),
    startTime: z.string().regex(TIME_RE, 'startTime harus HH:MM'),
    outsideSchedule: z.boolean().default(false),
    /** Catatan janji, sama dengan Janji Manual (`notes` booking publik): ≤ 1000, tidak dipangkas. */
    notes: z.string().max(1000, 'Catatan paling panjang 1000 karakter').optional(),
  })
  .strict();
export type StaffSessionInput = z.infer<typeof staffSessionBodySchema>;
```

- [ ] **Step 8: Service Janji Manual dari kuota**

Buat `src/services/packages/staff-sessions.service.ts`:

```ts
// src/services/packages/staff-sessions.service.ts
/**
 * Janji Manual dari kuota paket (spec 2026-12-18 keputusan 4, §2). Staf menjadwalkan sesi untuk klien:
 * langsung BOOKED, tanpa pembayaran dan tanpa persetujuan psikolog, dan sesinya dicatat origin 'staff'.
 * Urutannya sama dengan tautan (link.service): janji dibuat lewat plugin, kuota dicatat dalam transaksi
 * berkunci (recordSession, FOR UPDATE), lalu janji di-BOOKED dengan data pembayaran order paket. Kalau
 * recordSession menolak atau gagal, janjinya dibatalkan lagi.
 */
import type { Actor } from '@/lib/auth';
import { logging } from '@/lib/logging';
import { isWpSlotTaken } from '@/lib/wp-endpoint';
import {
  PURCHASE_STATUS,
  SESSION_QUOTA_STATUS,
  findPaidOrderForPurchase,
  findPurchase,
  recordSession,
  type RecordSessionResult,
} from '@/repositories/package-purchases.repo';
import { createAppointment } from '@/repositories/wp/appointments.write';
import { SESSION_STATUS, listSessionsByIds } from '@/repositories/wp/sessions.repo';
import type { PublicDaySlots } from '@/services/public/public-catalog.service';
import type { ServiceScope } from '@/services/service-catalog/scope';
import { bookStaffPackageAppointment, cancelPackageAppointment } from './appointments';
import type { PackageError } from './errors';
import { lastDateFor, usableMapping } from './link.service';
import { checkStaffPackageSlot, hhmmss, packageSlotsForRange, plusMinutes, slotProblem, type StaffSlotVerdict } from './slots';
import { NOT_ACTIVE, loadInScope } from './staff.service';
import type { StaffSessionInput } from './staff-validation';

const QUOTA: PackageError = { _tag: 'conflict', code: 'quota_exhausted', message: 'Kuota sesi untuk layanan ini sudah habis.' };
const SERVICE_UNAVAILABLE: PackageError = {
  _tag: 'unprocessable',
  code: 'service_unavailable',
  message: 'Layanan ini sedang tidak tersedia, jadi belum bisa dijadwalkan dari paket.',
};
const ITEM_NOT_FOUND: PackageError = { _tag: 'not_found', code: 'item_not_found', message: 'Layanan ini bukan bagian dari paket tersebut' };
const ITEM_INVALID: PackageError = { _tag: 'validation', errors: { purchaseItemId: ['Layanan ini bukan bagian dari paket tersebut'] } };

export const STAFF_SCHEDULED_ACTION = 'package_session.staff_scheduled';

function staffSlotProblem(verdict: Exclude<StaffSlotVerdict, 'ok'>, at: Record<string, string>): PackageError {
  if (verdict === 'past') {
    return { _tag: 'unprocessable', code: 'slot_in_past', message: 'Jam ini sudah lewat. Pilih jam yang akan datang.', extra: at };
  }
  if (verdict === 'crosses_midnight') {
    return { _tag: 'unprocessable', code: 'crosses_midnight', message: 'Sesi tidak boleh melewati tengah malam.', extra: at };
  }
  return slotProblem(verdict, at);
}

/** Janji yang dibuat plugin tetapi tidak tercatat di kuota harus dilepas; rekonsiliasi tidak menemukannya. */
async function releaseOrphan(appointmentId: number, purchaseId: string, now: Date): Promise<void> {
  try {
    await cancelPackageAppointment(appointmentId, null, now);
  } catch (err) {
    await logging.error('package: janji yatim (tanpa baris kuota) gagal dibatalkan, perlu dibersihkan manual', err, {
      resource: 'session',
      resourceId: String(appointmentId),
      metadata: { appointmentId, purchaseId },
    });
  }
}

export async function staffSlots(
  id: string,
  scope: ServiceScope,
  purchaseItemId: string,
  from: string,
  to: string,
  now: Date = new Date(),
): Promise<{ purchaseItemId: string; lastDate: string | null; days: PublicDaySlots[] }> {
  const p = await loadInScope(id, scope);
  const item = p.items.find((i) => i.id === purchaseItemId);
  if (!item) throw ITEM_NOT_FOUND;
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

export async function scheduleByStaff(
  id: string,
  scope: ServiceScope,
  actor: Actor,
  input: StaffSessionInput,
  now: Date = new Date(),
): Promise<{ appointmentId: number }> {
  const p = await loadInScope(id, scope);
  if (p.status !== PURCHASE_STATUS.ACTIVE) throw NOT_ACTIVE;
  const item = p.items.find((i) => i.id === input.purchaseItemId);
  if (!item) throw ITEM_INVALID;
  const m = await usableMapping(p, item.mappingId);
  if (!m) throw SERVICE_UNAVAILABLE;
  // Pemeriksaan awal yang murah; penentu sebenarnya recordSession yang berkunci.
  if (item.sessions.filter((s) => s.status !== SESSION_QUOTA_STATUS.RETURNED).length >= item.quantity) throw QUOTA;

  const { tz, lastDate } = await lastDateFor(p, now);
  const start = hhmmss(input.startTime);
  const at = { purchaseItemId: item.id, date: input.date, startTime: start.slice(0, 5) };
  const target = {
    doctorId: Number(p.doctorId),
    clinicId: Number(p.clinicId),
    serviceId: Number(m.serviceId),
    durationMinutes: item.durationMinutes,
  };
  const verdict = await checkStaffPackageSlot(
    target,
    { date: input.date, startTime: start, lastDate, timeZone: tz, outsideSchedule: input.outsideSchedule },
    now,
  );
  if (verdict !== 'ok') throw staffSlotProblem(verdict, at);

  const order = await findPaidOrderForPurchase(p.id);
  if (!order) throw NOT_ACTIVE;

  let created: { id: number };
  try {
    created = await createAppointment({
      clinicId: target.clinicId,
      doctorId: target.doctorId,
      patientId: Number(p.patientId),
      startDate: input.date,
      startTime: start,
      endDate: input.date,
      endTime: plusMinutes(start, item.durationMinutes),
      serviceIds: [target.serviceId],
      // Catatan Janji Manual → description janji, seperti public-booking.service (spec §5b).
      description: input.notes,
    });
  } catch (err) {
    if (isWpSlotTaken(err)) throw slotProblem('taken', at);
    throw err;
  }

  let rec: RecordSessionResult;
  try {
    rec = await recordSession({ purchaseItemId: item.id, appointmentId: created.id, origin: 'staff', openStatuses: [PURCHASE_STATUS.ACTIVE] });
  } catch (err) {
    await releaseOrphan(created.id, p.id, now);
    throw err;
  }
  if (!rec.ok) {
    // Staf lain mengambil kuota terakhir, atau admin membatalkan pembelian di antara pemeriksaan dan kunci (§6).
    await releaseOrphan(created.id, p.id, now);
    throw rec.reason === 'quota_exhausted' ? QUOTA : NOT_ACTIVE;
  }

  // Kuota sudah tercatat: mulai dari sini tidak ada yang boleh melempar (500 mengundang kiriman ulang).
  // Janji PENDING yang tertinggal pada pembelian active dikonfirmasi rekonsiliasi per jam.
  try {
    await bookStaffPackageAppointment(created.id, order);
  } catch (err) {
    await logging.error('package: Janji Manual dari kuota tercatat tetapi gagal di-BOOKED; menunggu rekonsiliasi', err, {
      resource: 'package_purchase',
      resourceId: p.id,
      metadata: { appointmentId: created.id },
    });
  }
  await logging.audit(STAFF_SCHEDULED_ACTION, {
    userId: actor.id,
    resource: 'package_purchase',
    resourceId: p.id,
    action: STAFF_SCHEDULED_ACTION,
    metadata: {
      appointmentId: created.id,
      purchaseItemId: item.id,
      date: input.date,
      startTime: at.startTime,
      outsideSchedule: input.outsideSchedule,
    },
  });
  return { appointmentId: created.id };
}

/** Janji staf yang sudah tertulis untuk item, tanggal, dan jam ini (pengambilalihan Idempotency-Key basi). */
export async function findStaffSessionAt(
  purchaseId: string,
  purchaseItemId: string,
  date: string,
  startTime: string,
): Promise<number | null> {
  const p = await findPurchase(purchaseId);
  const item = p?.items.find((i) => i.id === purchaseItemId);
  const staffSessions = item?.sessions.filter((s) => s.origin === 'staff' && s.status !== SESSION_QUOTA_STATUS.RETURNED) ?? [];
  if (staffSessions.length === 0) return null;
  const hhmm = hhmmss(startTime).slice(0, 5);
  const hit = (await listSessionsByIds(staffSessions.map((s) => Number(s.appointmentId)))).find(
    (r) => r.slotDate === date && r.startTime?.slice(0, 5) === hhmm && r.status !== SESSION_STATUS.CANCELLED,
  );
  return hit ? hit.id : null;
}
```

- [ ] **Step 9: Rute sesi dan slot**

Buat `src/app/api/v1/package-purchases/[id]/sessions/route.ts`:

```ts
/**
 * POST /api/v1/package-purchases/{id}/sessions — Janji Manual dari kuota paket (spec 2026-12-18 §2).
 * Semua peran staf dalam cakupan. Idempotency-Key opsional seperti booking publik: replay mengembalikan
 * janji yang sama (200). Kunci disimpan dengan awalan `paket-staf:<purchaseId>:`.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import type { Actor } from '@/lib/auth';
import { signAppointmentToken } from '@/lib/public/appointment-token';
import { badRequest, conflict, serviceUnavailable, validationError } from '@/lib/problem-details';
import { isPackageError } from '@/services/packages/errors';
import { getStaffPurchase } from '@/services/packages/staff.service';
import { findStaffSessionAt, scheduleByStaff } from '@/services/packages/staff-sessions.service';
import { IDEMPOTENCY_KEY_MAX, staffSessionBodySchema } from '@/services/packages/staff-validation';
import { packageIdSchema } from '@/services/packages/validation';
import {
  claimIdempotencyKey,
  completeIdempotencyKey,
  fingerprintOf,
  releaseIdempotencyKey,
} from '@/services/public/booking-idempotency.service';
import { scopeForRequest, type ServiceScope } from '@/services/service-catalog/scope';
import { toFieldErrors } from '@/services/service-catalog/validation';
import { invalidPurchaseId, staffPurchaseErrorResponse } from '../../errors';

export const dynamic = 'force-dynamic';

type RouteParams = { params: { id: string } };

async function respond(id: string, scope: ServiceScope, appointmentId: number, status: 200 | 201): Promise<NextResponse> {
  try {
    const purchase = await getStaffPurchase(id, scope);
    // appointmentToken: token janji temu yang sama dengan booking publik, untuk nomor register FE (spec §5b).
    return NextResponse.json({ data: { appointmentId, appointmentToken: signAppointmentToken(appointmentId), purchase } }, { status });
  } catch (err) {
    if (isPackageError(err)) return staffPurchaseErrorResponse(err);
    console.error('[package-purchases/sessions] sesi tersimpan tetapi jawaban gagal dibangun', { id, appointmentId }, err);
    const p = serviceUnavailable(
      'purchase_view_failed',
      'Sesi tersimpan tetapi jawaban gagal dibangun. Kirim ulang dengan Idempotency-Key yang sama.',
    );
    return NextResponse.json(p, { status: 503 });
  }
}

export const POST = withAuth(async (req: NextRequest, ctx) => {
  const { actor, params } = ctx as { actor: Actor } & RouteParams;
  if (!packageIdSchema.safeParse(params.id).success) return invalidPurchaseId();
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(badRequest('invalid_json', 'Badan permintaan harus JSON'), { status: 400 });
  }
  const parsed = staffSessionBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      validationError('validation_failed', 'Data tidak sah', undefined, toFieldErrors(parsed.error)),
      { status: 422 },
    );
  }
  const raw = req.headers.get('Idempotency-Key')?.trim() || null;
  if (raw !== null && raw.length > IDEMPOTENCY_KEY_MAX) {
    return NextResponse.json(
      badRequest('invalid_idempotency_key', `Idempotency-Key paling panjang ${IDEMPOTENCY_KEY_MAX} karakter`),
      { status: 400 },
    );
  }
  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;
  const input = parsed.data;

  const idem = raw ? `paket-staf:${params.id}:${raw}` : null;
  if (idem) {
    const claim = await claimIdempotencyKey(idem, fingerprintOf(input), () =>
      findStaffSessionAt(params.id, input.purchaseItemId, input.date, input.startTime),
    );
    if (claim.kind === 'replay') return respond(params.id, scoped.scope, claim.appointmentId, 200);
    if (claim.kind === 'in_progress') {
      const p = conflict('booking_in_progress', 'Permintaan dengan Idempotency-Key ini masih berjalan. Coba lagi sebentar.');
      return NextResponse.json(p, { status: 409, headers: { 'Retry-After': '2' } });
    }
    if (claim.kind === 'fingerprint_mismatch') {
      return NextResponse.json(
        validationError('idempotency_key_reused', 'Idempotency-Key ini sudah dipakai untuk jadwal lain.'),
        { status: 422 },
      );
    }
  }

  let appointmentId: number;
  try {
    ({ appointmentId } = await scheduleByStaff(params.id, scoped.scope, actor, input));
  } catch (err) {
    // Gagal SEBELUM kuota tercatat (service melepas janji yatimnya sendiri): kunci dikembalikan.
    if (idem) await releaseIdempotencyKey(idem);
    return staffPurchaseErrorResponse(err);
  }

  if (idem) {
    let completed = false;
    for (let attempt = 0; attempt < 2 && !completed; attempt++) {
      try {
        await completeIdempotencyKey(idem, appointmentId);
        completed = true;
      } catch (err) {
        console.error('[package-purchases/sessions] sesi tertulis tetapi kuncinya tidak dicatat', { id: params.id, appointmentId, attempt }, err);
      }
    }
    if (!completed) {
      // Kunci sengaja TIDAK dilepas: tetap in_progress sampai basi, lalu findStaffSessionAt menemukan janji ini.
      const p = serviceUnavailable(
        'session_key_not_recorded',
        'Sesi tersimpan tetapi belum dapat dikonfirmasi. Jangan ulangi dengan kunci lain; periksa rincian paket.',
      );
      return NextResponse.json(p, { status: 503 });
    }
  }
  return respond(params.id, scoped.scope, appointmentId, 201);
});
```

Buat `src/app/api/v1/package-purchases/[id]/slots/route.ts`:

```ts
/**
 * GET /api/v1/package-purchases/{id}/slots?purchaseItemId=&from=&to= — slot dalam jadwal untuk Janji
 * Manual dari kuota. Layanan khusus paket boleh tidak publik, jadi pemilih slot publik tidak cukup.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import type { Actor } from '@/lib/auth';
import { badRequest } from '@/lib/problem-details';
import { scopeForRequest } from '@/services/service-catalog/scope';
import { PACKAGE_ID_RE, slotRangeSchema } from '@/services/packages/public-validation';
import { staffSlots } from '@/services/packages/staff-sessions.service';
import { packageIdSchema } from '@/services/packages/validation';
import { invalidPurchaseId, staffPurchaseErrorResponse } from '../../errors';

export const dynamic = 'force-dynamic';

type RouteParams = { params: { id: string } };

export const GET = withAuth(async (req: NextRequest, ctx) => {
  const { actor, params } = ctx as { actor: Actor } & RouteParams;
  if (!packageIdSchema.safeParse(params.id).success) return invalidPurchaseId();
  const q = req.nextUrl.searchParams;
  const purchaseItemId = q.get('purchaseItemId') ?? '';
  if (!PACKAGE_ID_RE.test(purchaseItemId)) {
    return NextResponse.json(badRequest('invalid_item', 'purchaseItemId tidak sah'), { status: 400 });
  }
  const range = slotRangeSchema.safeParse({ from: q.get('from'), to: q.get('to') });
  if (!range.success) {
    return NextResponse.json(badRequest('invalid_range', range.error.issues[0]?.message ?? 'Rentang tanggal tidak sah'), { status: 400 });
  }
  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;
  try {
    return NextResponse.json({ data: await staffSlots(params.id, scoped.scope, purchaseItemId, range.data.from, range.data.to) });
  } catch (err) {
    return staffPurchaseErrorResponse(err);
  }
});
```

- [ ] **Step 10: Jalankan tes untuk memastikan lolos**

Run: `npx vitest run tests/unit/packages tests/unit/approval/status-writers-invariant.test.ts tests/services/package-purchases-sessions.service.test.ts tests/services/package-purchases-sessions.routes.test.ts tests/services/packages-link.service.test.ts tests/services/packages-public.test.ts && npx tsc --noEmit`
Expected: semua PASS; tsc 0 error.

- [ ] **Step 11: Commit**

```bash
git add src/services/packages/appointments.ts src/services/packages/slots.ts src/services/packages/link.service.ts src/services/packages/staff-validation.ts src/services/packages/staff-sessions.service.ts src/app/api/v1/package-purchases tests/unit/packages/appointments.test.ts tests/unit/approval/status-writers-invariant.test.ts tests/unit/packages/staff-slots.test.ts tests/services/package-purchases-sessions.service.test.ts tests/services/package-purchases-sessions.routes.test.ts
git commit -m "feat(paket-sesi): Janji Manual dari kuota paket (BOOKED tanpa persetujuan, di luar jadwal, catatan, token janji)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 12: Rekonsiliasi per jam — selesai, kedaluwarsa, dan pengingat

**Files:**
- Modify: `src/services/packages/emails.ts` (`buildPackageReminderEmail`)
- Create: `src/services/packages/reminders.ts`
- Modify: `src/repositories/package-purchases.repo.ts` (enam fungsi kandidat/penanda)
- Modify: `src/services/packages/reconcile.service.ts`
- Modify: `tests/unit/packages/emails.test.ts`, `tests/services/packages-reconcile.test.ts`, `tests/integration/packages/fase-3.test.ts`
- Create: `tests/services/packages-reminders.test.ts`

**Interfaces:**
- Consumes: `reminderPlan`, `remainingSessions`, `isFullyConsumed`, `REMINDER_LEAD_DAYS`, `type ReminderKind` (Task 3); `findPurchase`; lease rekonsiliasi fase 2.
- Produces:
  - `buildPackageReminderEmail(f: PackageReminderInput, language?: PatientLanguage): BuiltEmail`.
  - `type ReminderDelivery = 'sent' | 'no_email' | 'failed'`; `deliverPackageReminder(purchase: PurchaseRow): Promise<ReminderDelivery>`.
  - Repo: `listFullyConsumedActivePurchaseIds(limit: number): Promise<string[]>`, `completePurchase(id: string): Promise<boolean>`, `listExpiredActivePurchaseIds(now: Date, limit: number): Promise<string[]>`, `expirePurchase(id: string, now: Date): Promise<boolean>`, `listReminderCandidates(now: Date, limit: number): Promise<PurchaseRow[]>`, `markRemindersSent(id: string, kinds: ReminderKind[], at: Date): Promise<void>`.
  - `ReconcileResult` mendapat `expired: number`, `remindersSent: number`, `completed: number`.

- [ ] **Step 1: Tulis tes yang gagal**

Di `tests/unit/packages/emails.test.ts`, ganti baris impor dengan:

```ts
import { buildPackageConfirmationEmail, buildPackageReminderEmail, buildPurchasePaidAfterCancelEmail } from '@/services/packages/emails';
```

dan tambahkan di akhir berkas:

```ts
describe('email pengingat masa berlaku (spec 2026-12-18 §3)', () => {
  const f = {
    clientName: 'Ada <b>', packageName: 'Paket Terapi 4 Sesi', professionalName: 'Dianda',
    expiresOn: 'Senin, 1 Maret 2027', remaining: 2,
    link: 'https://appointment.praktiqu.test/paket/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE',
  };
  it('menyebut tanggal berlaku, sisa sesi, dan tautan penjadwalan', () => {
    const e = buildPackageReminderEmail(f, 'id');
    expect(e.subject).toBe('Paket Paket Terapi 4 Sesi berlaku sampai Senin, 1 Maret 2027');
    expect(e.text).toContain('berlaku sampai Senin, 1 Maret 2027; sisa 2 sesi');
    expect(e.text).toContain('hangus');
    expect(e.text).toContain(f.link);
    expect(e.html).toContain(`href="${f.link}"`);
    expect(e.html).toContain('Ada &lt;b&gt;');
  });
  it('bahasa Inggris', () => {
    const e = buildPackageReminderEmail(f, 'en');
    expect(e.subject).toBe('Your package Paket Terapi 4 Sesi is valid until Senin, 1 Maret 2027');
    expect(e.text).toContain('2 session(s) left');
  });
});
```

Buat `tests/services/packages-reminders.test.ts`:

```ts
/** Kirim pengingat masa berlaku (spec 2026-12-18 §3): tidak pernah melempar, tidak menandai apa pun. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { scheduleTokenFor } from '@/lib/public/package-token';

const email = vi.hoisted(() => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/email', () => email);
const store = vi.hoisted(() => ({ findWpUserContact: vi.fn() }));
vi.mock('@/services/approval/store', async (orig) => ({ ...(await orig<typeof import('@/services/approval/store')>()), ...store }));
const doctors = vi.hoisted(() => ({ findDoctorById: vi.fn() }));
vi.mock('@/repositories/wp/doctors.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/doctors.repo')>()), ...doctors }));
const bahasa = vi.hoisted(() => ({ findPatientLanguage: vi.fn() }));
vi.mock('@/repositories/wp/patient-language.repo', () => bahasa);
const log = vi.hoisted(() => ({ logging: { warn: vi.fn(), error: vi.fn(), audit: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import { deliverPackageReminder } from '@/services/packages/reminders';

const PUR = 'clpembelian000000000000001';
const purchase = {
  id: PUR, patientId: 522n, doctorId: 34n, packageName: 'Paket Terapi 4 Sesi', expiresAt: new Date('2027-03-01T16:59:59.999Z'),
  items: [{ quantity: 4, sessions: [{ status: 'consumed' }, { status: 'returned' }] }],
} as never;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.APP_PUBLIC_URL = 'https://appointment.praktiqu.test';
  store.findWpUserContact.mockResolvedValue({ email: 'ada@contoh.test', name: 'Ada' });
  doctors.findDoctorById.mockResolvedValue({ id: 34n, firstName: 'Dianda', lastName: null, displayName: 'dianda', timezone: 'Asia/Jakarta' });
  bahasa.findPatientLanguage.mockResolvedValue('id');
  email.sendEmail.mockResolvedValue({ ok: true });
});

describe('deliverPackageReminder', () => {
  it('terkirim: tanggal berlaku waktu klinik, sisa kuota, dan tautan yang sama dengan email konfirmasi', async () => {
    expect(await deliverPackageReminder(purchase)).toBe('sent');
    const sent = email.sendEmail.mock.calls[0][0];
    expect(sent).toMatchObject({ to: 'ada@contoh.test', template: 'package_reminder' });
    expect(sent.text).toContain('sisa 3 sesi');
    expect(sent.text).toContain('2027');
    expect(sent.text).toContain(`https://appointment.praktiqu.test/paket/${scheduleTokenFor(PUR)}`);
  });

  it('klien tanpa email: no_email; pengirim menolak atau melempar: failed', async () => {
    store.findWpUserContact.mockResolvedValueOnce(null);
    expect(await deliverPackageReminder(purchase)).toBe('no_email');
    email.sendEmail.mockResolvedValueOnce({ ok: false });
    expect(await deliverPackageReminder(purchase)).toBe('failed');
    email.sendEmail.mockRejectedValueOnce(new Error('resend down'));
    expect(await deliverPackageReminder(purchase)).toBe('failed');
  });
});
```

Di `tests/services/packages-reconcile.test.ts`:

(a) Di objek `repo` hoisted, tambahkan kunci:

```ts
  findPurchase: vi.fn(),
  listFullyConsumedActivePurchaseIds: vi.fn(),
  completePurchase: vi.fn(),
  listExpiredActivePurchaseIds: vi.fn(),
  expirePurchase: vi.fn(),
  listReminderCandidates: vi.fn(),
  markRemindersSent: vi.fn(),
```

(b) Tambahkan setelah `vi.mock('@/services/packages/unpaid', () => unpaid);`:

```ts
const reminders = vi.hoisted(() => ({ deliverPackageReminder: vi.fn() }));
vi.mock('@/services/packages/reminders', () => reminders);
```

(c) Di `beforeEach` tingkat atas, tambahkan di akhirnya:

```ts
  repo.findPurchase.mockResolvedValue(null);
  repo.listFullyConsumedActivePurchaseIds.mockResolvedValue([]);
  repo.completePurchase.mockResolvedValue(true);
  repo.listExpiredActivePurchaseIds.mockResolvedValue([]);
  repo.expirePurchase.mockResolvedValue(true);
  repo.listReminderCandidates.mockResolvedValue([]);
  repo.markRemindersSent.mockResolvedValue(undefined);
  reminders.deliverPackageReminder.mockResolvedValue('sent');
```

(d) Di tes pertama `'batal → settle cancelled, check-out → consumed, …'`, ganti harapan `toEqual` dengan:

```ts
    expect(r).toEqual({ checked: 4, returned: 1, consumed: 1, confirmed: 1, cancelledSwept: 0, unpaidCancelled: 1, confirmationsRetried: 0, skipped: 0, orphaned: 0, failed: 0, expired: 0, remindersSent: 0, completed: 0 });
```

(e) Tambahkan di akhir berkas:

```ts
describe('fase 3: selesai, kedaluwarsa, dan pengingat (spec 2026-12-18 §3)', () => {
  const DAY = 86_400_000;
  const active = (id: string, items: unknown[], over: Record<string, unknown> = {}) => ({ id, status: 'active', items, ...over });

  beforeEach(() => {
    repo.listScheduledSessions.mockResolvedValue([]);
    repo.listStaleUnpaidPurchaseIds.mockResolvedValue([]);
  });

  it('selesai: hanya yang setiap itemnya consumed sebanyak quantity; dijalankan sebelum kedaluwarsa', async () => {
    repo.listFullyConsumedActivePurchaseIds.mockResolvedValue(['clselesai0000000000000001', 'clbelum00000000000000001']);
    repo.findPurchase.mockImplementation(async (id: string) =>
      id.startsWith('clselesai')
        ? active(id, [{ quantity: 1, sessions: [{ status: 'consumed' }] }])
        : active(id, [{ quantity: 2, sessions: [{ status: 'consumed' }] }]),
    );
    repo.listExpiredActivePurchaseIds.mockResolvedValue(['clkedaluwarsa000000000001']);
    const r = await reconcilePackageSessions(NOW);
    expect(repo.completePurchase).toHaveBeenCalledTimes(1);
    expect(repo.completePurchase).toHaveBeenCalledWith('clselesai0000000000000001');
    expect(repo.listExpiredActivePurchaseIds).toHaveBeenCalledWith(NOW, 100);
    expect(repo.expirePurchase).toHaveBeenCalledWith('clkedaluwarsa000000000001', NOW);
    expect(repo.completePurchase.mock.invocationCallOrder[0]).toBeLessThan(repo.expirePurchase.mock.invocationCallOrder[0]);
    expect(r).toMatchObject({ completed: 1, expired: 1, failed: 0 });
    expect(log.logging.audit).toHaveBeenCalledWith('package_purchase.completed', expect.objectContaining({ resourceId: 'clselesai0000000000000001' }));
    expect(log.logging.audit).toHaveBeenCalledWith('package_purchase.expired', expect.objectContaining({ resourceId: 'clkedaluwarsa000000000001' }));
  });

  it('kedaluwarsa yang kalah balapan tidak dihitung; satu pembelian gagal hanya dicatat', async () => {
    repo.listExpiredActivePurchaseIds.mockResolvedValue(['cla00000000000000000000001', 'clb00000000000000000000001', 'clc00000000000000000000001']);
    repo.expirePurchase.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('db')).mockResolvedValueOnce(true);
    const r = await reconcilePackageSessions(NOW);
    expect(r).toMatchObject({ expired: 1, failed: 1 });
  });

  it('pengingat: H-14 dan H-3 bersamaan → satu email, keduanya ditandai SETELAH terkirim', async () => {
    const p = active('clingat00000000000000001', [{ quantity: 2, sessions: [] }], {
      expiresAt: new Date(NOW.getTime() + 2 * DAY), reminder14SentAt: null, reminder3SentAt: null,
    });
    repo.listReminderCandidates.mockResolvedValue([p]);
    const r = await reconcilePackageSessions(NOW);
    expect(repo.listReminderCandidates).toHaveBeenCalledWith(NOW, 100);
    expect(reminders.deliverPackageReminder).toHaveBeenCalledTimes(1);
    expect(repo.markRemindersSent).toHaveBeenCalledWith(p.id, ['h14', 'h3'], NOW);
    expect(reminders.deliverPackageReminder.mock.invocationCallOrder[0]).toBeLessThan(repo.markRemindersSent.mock.invocationCallOrder[0]);
    expect(r.remindersSent).toBe(1);
  });

  it('kirim gagal: tidak ditandai (dicoba jam berikutnya); klien tanpa email: ditandai, tidak dihitung', async () => {
    const p = (id: string) =>
      active(id, [{ quantity: 2, sessions: [] }], { expiresAt: new Date(NOW.getTime() + 10 * DAY), reminder14SentAt: null, reminder3SentAt: null });
    repo.listReminderCandidates.mockResolvedValue([p('clgagal00000000000000001'), p('cltanpaemail0000000000001')]);
    reminders.deliverPackageReminder.mockResolvedValueOnce('failed').mockResolvedValueOnce('no_email');
    const r = await reconcilePackageSessions(NOW);
    expect(repo.markRemindersSent).toHaveBeenCalledTimes(1);
    expect(repo.markRemindersSent).toHaveBeenCalledWith('cltanpaemail0000000000001', ['h14'], NOW);
    expect(r.remindersSent).toBe(0);
  });

  it('kandidat yang ternyata belum jatuh tempo (masa berlaku tanpa sisa, dsb.) dilewati tanpa email', async () => {
    repo.listReminderCandidates.mockResolvedValue([
      active('clhabis00000000000000001', [{ quantity: 1, sessions: [{ status: 'scheduled' }] }], {
        expiresAt: new Date(NOW.getTime() + 2 * DAY), reminder14SentAt: null, reminder3SentAt: null,
      }),
    ]);
    await reconcilePackageSessions(NOW);
    expect(reminders.deliverPackageReminder).not.toHaveBeenCalled();
  });

  it('langkah yang gagal total hanya menambah failed', async () => {
    repo.listExpiredActivePurchaseIds.mockRejectedValue(new Error('db down'));
    const r = await reconcilePackageSessions(NOW);
    expect(r.failed).toBe(1);
    expect(log.logging.error).toHaveBeenCalled();
  });
});
```

Di `tests/integration/packages/fase-3.test.ts`, tambahkan ke impor repo: `completePurchase, expirePurchase, listExpiredActivePurchaseIds, listFullyConsumedActivePurchaseIds, listReminderCandidates, markRemindersSent,`, lalu tambahkan di akhir berkas:

```ts
describe('rekonsiliasi fase 3: kueri kandidat di MySQL (spec 2026-12-18 §3)', () => {
  const DAY = 86_400_000;

  it('pengingat: hanya active, expiresAt ≤ 14 hari, sisa kuota > 0, dan belum ditandai', async () => {
    const now = new Date();
    const soon = await purchase();
    await activatePurchase(soon.id, now, new Date(now.getTime() + 2 * DAY));
    const far = await purchase();
    await activatePurchase(far.id, now, new Date(now.getTime() + 30 * DAY));
    const full = await purchase([{ quantity: 1, allocatedAmount: '1500000', allocatedLast: '1500000' }]);
    await activatePurchase(full.id, now, new Date(now.getTime() + 2 * DAY));
    const r = await recordSession({ purchaseItemId: full.items[0].id, appointmentId: BASE + 701, origin: 'link', openStatuses: ['active'] });
    expect(r.ok).toBe(true);

    const ids = async () => (await listReminderCandidates(now, 10_000)).map((p) => p.id);
    expect(await ids()).toContain(soon.id);
    expect(await ids()).not.toContain(far.id);
    expect(await ids()).not.toContain(full.id);
    await markRemindersSent(soon.id, ['h14'], now);
    expect(await ids()).toContain(soon.id); // H-3 masih jatuh tempo
    await markRemindersSent(soon.id, ['h3'], now);
    expect(await ids()).not.toContain(soon.id);
    const row = await prisma.packagePurchase.findUniqueOrThrow({ where: { id: soon.id } });
    expect(row.reminder14SentAt).not.toBeNull();
    expect(row.reminder3SentAt).not.toBeNull();
  });

  it('selesai: setiap item consumed sebanyak quantity; kedaluwarsa: expiresAt sudah lewat; keduanya sekali saja', async () => {
    const now = new Date();
    const done = await purchase([{ quantity: 1, allocatedAmount: '1500000', allocatedLast: '1500000' }]);
    await activatePurchase(done.id, now, null);
    const rec = await recordSession({ purchaseItemId: done.items[0].id, appointmentId: BASE + 711, origin: 'link', openStatuses: ['active'] });
    if (!rec.ok) throw new Error('setup gagal');
    expect(await listFullyConsumedActivePurchaseIds(10_000)).not.toContain(done.id);
    await resolveSession(rec.session.id, 'consumed', now);
    expect(await listFullyConsumedActivePurchaseIds(10_000)).toContain(done.id);
    expect(await completePurchase(done.id)).toBe(true);
    expect(await completePurchase(done.id)).toBe(false);

    const old = await purchase();
    await activatePurchase(old.id, new Date(now.getTime() - 100 * DAY), new Date(now.getTime() - 1000));
    const forever = await purchase();
    await activatePurchase(forever.id, now, null);
    expect(await listExpiredActivePurchaseIds(now, 10_000)).toContain(old.id);
    expect(await listExpiredActivePurchaseIds(now, 10_000)).not.toContain(forever.id); // tanpa masa berlaku: tidak pernah expired
    expect((await listReminderCandidates(now, 10_000)).map((p) => p.id)).not.toContain(forever.id);
    expect(await expirePurchase(old.id, now)).toBe(true);
    expect(await expirePurchase(old.id, now)).toBe(false);
    expect((await prisma.packagePurchase.findUniqueOrThrow({ where: { id: old.id } })).status).toBe('expired');
  });
});
```

- [ ] **Step 2: Jalankan tes untuk memastikan gagal**

Run: `npx vitest run tests/unit/packages/emails.test.ts tests/services/packages-reminders.test.ts tests/services/packages-reconcile.test.ts tests/integration/packages/fase-3.test.ts`
Expected: FAIL — `buildPackageReminderEmail is not a function`, modul `reminders` belum ada, hasil rekonsiliasi tanpa tiga angka baru, fungsi repo belum ada.

- [ ] **Step 3: Email pengingat**

Di akhir `src/services/packages/emails.ts`, tambahkan:

```ts
export type PackageReminderInput = {
  clientName: string;
  packageName: string;
  professionalName: string;
  /** Tanggal kedaluwarsa yang sudah diformat (formatWaktu, zona klinik). */
  expiresOn: string;
  remaining: number;
  link: string;
};

/** Pengingat masa berlaku H-14 / H-3 (spec 2026-12-18 §3). Gaya sama dengan email konfirmasi paket. */
export function buildPackageReminderEmail(f: PackageReminderInput, language: PatientLanguage = 'id'): BuiltEmail {
  const en = language === 'en';
  const subject = en ? `Your package ${f.packageName} is valid until ${f.expiresOn}` : `Paket ${f.packageName} berlaku sampai ${f.expiresOn}`;
  const hello = en ? `Hello ${f.clientName},` : `Halo ${f.clientName},`;
  const main = en
    ? `Your package ${f.packageName} with ${f.professionalName} is valid until ${f.expiresOn}; ${f.remaining} session(s) left.`
    : `Paket Anda (${f.packageName} bersama ${f.professionalName}) berlaku sampai ${f.expiresOn}; sisa ${f.remaining} sesi.`;
  const rule = en
    ? 'Every session has to take place by that date. Sessions not used by then expire.'
    : 'Semua sesi harus berlangsung paling lambat tanggal itu. Sesi yang belum terpakai setelahnya hangus.';
  const label = en ? 'Book your sessions' : 'Jadwalkan sesi';
  const keep = en
    ? 'The link is the key to your package. Do not forward it.'
    : 'Tautan ini adalah kunci paket Anda. Jangan diteruskan ke orang lain.';

  const text = [hello, main, rule, `${label}: ${f.link}`, keep].join('\n\n');
  const p = (s: string) => `<p>${escapeHtml(s)}</p>`;
  const html = [p(hello), p(main), p(rule), `<p><a href="${escapeHtml(f.link)}">${escapeHtml(label)}</a></p>`, p(keep)].join('\n');
  return { subject, html, text };
}
```

- [ ] **Step 4: Pengirim pengingat**

Buat `src/services/packages/reminders.ts`:

```ts
// src/services/packages/reminders.ts
/**
 * Email pengingat masa berlaku paket (spec 2026-12-18 §3). Dikirim rekonsiliasi per jam; penandanya
 * (reminder14SentAt / reminder3SentAt) diisi pemanggil SETELAH kirim berhasil. Tautannya sama dengan
 * email konfirmasi (token deterministik per pembelian).
 */
import { sendEmail } from '@/lib/email';
import { logging } from '@/lib/logging';
import { scheduleTokenFor } from '@/lib/public/package-token';
import { getPublicAppUrl } from '@/lib/public-url';
import { DEFAULT_TIMEZONE } from '@/lib/time';
import type { PurchaseRow } from '@/repositories/package-purchases.repo';
import { findDoctorById } from '@/repositories/wp/doctors.repo';
import { findPatientLanguage } from '@/repositories/wp/patient-language.repo';
import { findWpUserContact } from '@/services/approval/store';
import { formatWaktu } from '@/services/session/reminder-email';
import { buildPackageReminderEmail } from './emails';
import { remainingSessions } from './policy';
import { professionalNameOf } from './view';

export type ReminderDelivery = 'sent' | 'no_email' | 'failed';

/** Tidak pernah melempar. */
export async function deliverPackageReminder(purchase: PurchaseRow): Promise<ReminderDelivery> {
  try {
    if (!purchase.expiresAt) return 'failed';
    const contact = await findWpUserContact(Number(purchase.patientId));
    if (!contact) {
      await logging.warn('package: klien tanpa email — pengingat masa berlaku tidak terkirim', {
        resource: 'package_purchase',
        resourceId: purchase.id,
      });
      return 'no_email';
    }
    const doctor = await findDoctorById(purchase.doctorId);
    const tz = doctor?.timezone || DEFAULT_TIMEZONE;
    const language = await findPatientLanguage(Number(purchase.patientId));
    const built = buildPackageReminderEmail(
      {
        clientName: contact.name,
        packageName: purchase.packageName,
        professionalName: professionalNameOf(doctor),
        expiresOn: formatWaktu(purchase.expiresAt, tz, language).tanggal,
        remaining: remainingSessions(purchase.items),
        link: `${getPublicAppUrl()}/paket/${scheduleTokenFor(purchase.id)}`,
      },
      language,
    );
    const sent = await sendEmail({ to: contact.email, subject: built.subject, html: built.html, text: built.text, template: 'package_reminder' });
    if (sent && sent.ok === false) {
      await logging.error('package: email pengingat paket ditolak pengirim', sent, { resource: 'package_purchase', resourceId: purchase.id });
      return 'failed';
    }
    return 'sent';
  } catch (err) {
    await logging.error('package: email pengingat paket gagal', err, { resource: 'package_purchase', resourceId: purchase.id });
    return 'failed';
  }
}
```

- [ ] **Step 5: Kueri kandidat dan penanda di repo**

Di `src/repositories/package-purchases.repo.ts`:

(a) Tambahkan impor:

```ts
import { REMINDER_LEAD_DAYS, type ReminderKind } from '@/services/packages/policy';
```

(b) Tambahkan di akhir berkas (sebelum `RECONCILE_LOCK_KEY` juga boleh; letakkan di akhir supaya diff rapi):

```ts
/* ------------------------------------------------------------------ */
/* Rekonsiliasi fase 3 (spec 2026-12-18 §3)                            */
/* ------------------------------------------------------------------ */

const DAY_MS = 86_400_000;

/**
 * Pembelian active yang setiap itemnya punya sesi consumed sebanyak quantity. Hanya tabel aplikasi
 * (kolase sama); service memeriksa ulang dengan isFullyConsumed sebelum menulis.
 */
export async function listFullyConsumedActivePurchaseIds(limit: number): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT p.id AS id
      FROM package_purchases p
     WHERE p.status = ${PURCHASE_STATUS.ACTIVE}
       AND NOT EXISTS (
         SELECT 1 FROM package_purchase_items i
          WHERE i.purchaseId = p.id
            AND i.quantity > (SELECT COUNT(*) FROM package_purchase_sessions s
                               WHERE s.purchaseItemId = i.id AND s.status = ${SESSION_QUOTA_STATUS.CONSUMED}))
     ORDER BY p.updatedAt ASC
     LIMIT ${limit}`;
  return rows.map((r) => r.id);
}

export async function completePurchase(id: string): Promise<boolean> {
  const { count } = await prisma.packagePurchase.updateMany({
    where: { id, status: PURCHASE_STATUS.ACTIVE },
    data: { status: PURCHASE_STATUS.COMPLETED },
  });
  return count === 1;
}

/** Pembelian active yang masa berlakunya sudah lewat. expiresAt NULL (tanpa batas) tidak pernah ikut. */
export async function listExpiredActivePurchaseIds(now: Date, limit: number): Promise<string[]> {
  const rows = await prisma.packagePurchase.findMany({
    where: { status: PURCHASE_STATUS.ACTIVE, expiresAt: { lt: now } },
    select: { id: true },
    orderBy: { expiresAt: 'asc' },
    take: limit,
  });
  return rows.map((r) => r.id);
}

export async function expirePurchase(id: string, now: Date): Promise<boolean> {
  const { count } = await prisma.packagePurchase.updateMany({
    where: { id, status: PURCHASE_STATUS.ACTIVE, expiresAt: { lt: now } },
    data: { status: PURCHASE_STATUS.EXPIRED },
  });
  return count === 1;
}

/**
 * Pembelian active yang mungkin butuh pengingat: belum lewat, kedaluwarsa ≤ 14 hari lagi, masih bersisa
 * kuota, dan H-14 belum ditandai — atau H-3 belum ditandai padahal ≤ 3 hari lagi. reminderPlan (policy)
 * yang memutuskan; kueri ini hanya menyaring supaya batch tidak terisi pembelian yang tidak relevan.
 */
export async function listReminderCandidates(now: Date, limit: number): Promise<PurchaseRow[]> {
  const in14 = new Date(now.getTime() + REMINDER_LEAD_DAYS.h14 * DAY_MS);
  const in3 = new Date(now.getTime() + REMINDER_LEAD_DAYS.h3 * DAY_MS);
  const ids = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT p.id AS id
      FROM package_purchases p
     WHERE p.status = ${PURCHASE_STATUS.ACTIVE}
       AND p.expiresAt IS NOT NULL AND p.expiresAt > ${now} AND p.expiresAt <= ${in14}
       AND (p.reminder14SentAt IS NULL OR (p.reminder3SentAt IS NULL AND p.expiresAt <= ${in3}))
       AND EXISTS (
         SELECT 1 FROM package_purchase_items i
          WHERE i.purchaseId = p.id
            AND i.quantity > (SELECT COUNT(*) FROM package_purchase_sessions s
                               WHERE s.purchaseItemId = i.id
                                 AND s.status IN (${SESSION_QUOTA_STATUS.SCHEDULED}, ${SESSION_QUOTA_STATUS.CONSUMED})))
     ORDER BY p.expiresAt ASC
     LIMIT ${limit}`;
  if (ids.length === 0) return [];
  return (await prisma.packagePurchase.findMany({
    where: { id: { in: ids.map((r) => r.id) } },
    include: INCLUDE,
    orderBy: { expiresAt: 'asc' },
  })) as PurchaseRow[];
}

/** Diisi SETELAH email terkirim (atau klien tanpa email), supaya kegagalan kirim dicoba lagi jam berikutnya. */
export async function markRemindersSent(id: string, kinds: ReminderKind[], at: Date): Promise<void> {
  await prisma.packagePurchase.update({
    where: { id },
    data: {
      ...(kinds.includes('h14') ? { reminder14SentAt: at } : {}),
      ...(kinds.includes('h3') ? { reminder3SentAt: at } : {}),
    },
  });
}
```

- [ ] **Step 6: Tiga langkah baru di rekonsiliasi**

Di `src/services/packages/reconcile.service.ts`:

(a) Tambahkan ke impor dari `@/repositories/package-purchases.repo`: `completePurchase, expirePurchase, findPurchase, listExpiredActivePurchaseIds, listFullyConsumedActivePurchaseIds, listReminderCandidates, markRemindersSent,`. Tambahkan impor:

```ts
import { isFullyConsumed, reminderPlan, remainingSessions } from './policy';
import { deliverPackageReminder } from './reminders';
```

(b) Di tipe `ReconcileResult`, tambahkan sebelum `failed: number;`:

```ts
  /** Fase 3: pembelian active yang masa berlakunya lewat → expired. */
  expired: number;
  /** Fase 3: email pengingat H-14/H-3 yang terkirim. */
  remindersSent: number;
  /** Fase 3: pembelian yang semua kuotanya consumed → completed. */
  completed: number;
```

(c) Ganti `emptyResult` dengan:

```ts
const emptyResult = (): ReconcileResult => ({
  checked: 0,
  returned: 0,
  consumed: 0,
  confirmed: 0,
  cancelledSwept: 0,
  unpaidCancelled: 0,
  confirmationsRetried: 0,
  skipped: 0,
  orphaned: 0,
  expired: 0,
  remindersSent: 0,
  completed: 0,
  failed: 0,
});
```

(d) Di `runReconcile`, ganti literal awal:

```ts
  const result: ReconcileResult = {
    checked: 0,
    returned: 0,
    consumed: 0,
    confirmed: 0,
    cancelledSwept: 0,
    unpaidCancelled: 0,
    confirmationsRetried: 0,
    skipped: 0,
    orphaned: 0,
    failed: 0,
  };
```

dengan:

```ts
  const result = emptyResult();
```

(e) Ganti akhir `runReconcile`:

```ts
        await logging.error('package: pelepasan pembelian basi gagal', err, { resource: 'package_purchase', resourceId: purchaseId });
      }
    }
  }
  return result;
}
```

dengan:

```ts
        await logging.error('package: pelepasan pembelian basi gagal', err, { resource: 'package_purchase', resourceId: purchaseId });
      }
    }
  }

  // Fase 3 (spec 2026-12-18 §3). Selesai lebih dulu: pembelian yang kuotanya habis terpakai tepat saat
  // masa berlakunya lewat dihitung completed, bukan expired.
  await step('selesai', result, () => completeFinished(result));
  await step('kedaluwarsa', result, () => expireOverdue(result, now));
  await step('pengingat', result, () => sendReminders(result, now));
  return result;
}

/** Batch tiap langkah fase 3: paling banyak sekian pembelian per jam; sisanya jam berikutnya. */
const PURCHASE_BATCH = 100;

async function step(name: string, result: ReconcileResult, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (err) {
    result.failed += 1;
    await logging.error(`package: langkah rekonsiliasi ${name} gagal`, err, { resource: 'package_purchase' });
  }
}

async function completeFinished(result: ReconcileResult): Promise<void> {
  for (const id of await listFullyConsumedActivePurchaseIds(PURCHASE_BATCH)) {
    try {
      const p = await findPurchase(id);
      if (!p || p.status !== PURCHASE_STATUS.ACTIVE || !isFullyConsumed(p.items)) continue;
      if (!(await completePurchase(id))) continue;
      result.completed += 1;
      await logging.audit('package_purchase.completed', {
        userId: null,
        resource: 'package_purchase',
        resourceId: id,
        action: 'package_purchase.completed',
      });
    } catch (err) {
      result.failed += 1;
      await logging.error('package: menandai pembelian selesai gagal', err, { resource: 'package_purchase', resourceId: id });
    }
  }
}

/** Sisa kuota hangus, tanpa refund (keputusan 8 spec awal). Sesi scheduled tetap diselesaikan loop utama. */
async function expireOverdue(result: ReconcileResult, now: Date): Promise<void> {
  for (const id of await listExpiredActivePurchaseIds(now, PURCHASE_BATCH)) {
    try {
      if (!(await expirePurchase(id, now))) continue;
      result.expired += 1;
      await logging.audit('package_purchase.expired', {
        userId: null,
        resource: 'package_purchase',
        resourceId: id,
        action: 'package_purchase.expired',
        metadata: { at: now.toISOString() },
      });
    } catch (err) {
      result.failed += 1;
      await logging.error('package: menandai pembelian kedaluwarsa gagal', err, { resource: 'package_purchase', resourceId: id });
    }
  }
}

/**
 * Penanda diisi SETELAH kirim berhasil; kegagalan kirim dicoba lagi jam berikutnya. Klien tanpa email
 * ditandai juga (dengan peringatan di log), supaya tidak memenuhi batch setiap jam.
 */
async function sendReminders(result: ReconcileResult, now: Date): Promise<void> {
  for (const p of await listReminderCandidates(now, PURCHASE_BATCH)) {
    try {
      const plan = reminderPlan(p, remainingSessions(p.items), now);
      if (!plan) continue;
      const outcome = await deliverPackageReminder(p);
      if (outcome === 'failed') continue;
      await markRemindersSent(p.id, plan.mark, now);
      if (outcome !== 'sent') continue;
      result.remindersSent += 1;
      await logging.audit('package_purchase.reminder_sent', {
        userId: null,
        resource: 'package_purchase',
        resourceId: p.id,
        action: 'package_purchase.reminder_sent',
        metadata: { kind: plan.send, marked: plan.mark },
      });
    } catch (err) {
      result.failed += 1;
      await logging.error('package: pengingat masa berlaku gagal', err, { resource: 'package_purchase', resourceId: p.id });
    }
  }
}
```

- [ ] **Step 7: Jalankan tes untuk memastikan lolos**

Run: `npx vitest run tests/unit/packages tests/services/packages-reminders.test.ts tests/services/packages-reconcile.test.ts tests/integration/packages && npx tsc --noEmit`
Expected: semua PASS; tsc 0 error.

- [ ] **Step 8: Commit**

```bash
git add src/services/packages/emails.ts src/services/packages/reminders.ts src/repositories/package-purchases.repo.ts src/services/packages/reconcile.service.ts tests/unit/packages/emails.test.ts tests/services/packages-reminders.test.ts tests/services/packages-reconcile.test.ts tests/integration/packages/fase-3.test.ts
git commit -m "feat(paket-sesi): rekonsiliasi per jam menjalankan completed, kedaluwarsa, dan pengingat H-14/H-3

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 13: Token janji temu, `professionalId`, dan klien di respons publik paket (spec §5b)

FE menerbitkan nomor register (`patient_registers`) dari token janji temu yang dikembalikan BE saat janji dibuat. Jalur paket fase 2 tidak pernah mengembalikannya, jadi hasil sesi paket tidak bisa diunggah. Task 11 sudah menambahkan token ke Janji Manual dari kuota. Task ini menambahkannya ke dua rute publik fase 2, secara aditif.

**Files:**
- Modify: `src/services/packages/purchase.service.ts` (`PurchaseCreated`, `purchaseCreatedView`)
- Modify: `src/services/packages/link.service.ts` (`scheduleFromLink`, `scheduledFallbackView`)
- Modify: `src/services/packages/view.ts` (`PurchaseView.professionalId`)
- Modify: `tests/services/packages-purchase.service.test.ts`, `tests/services/packages-link.service.test.ts`
- Create: `tests/unit/packages/view.test.ts`

Rute `POST /api/v1/public/package-purchases` dan `POST …/by-token/{token}/sessions` meneruskan hasil service apa adanya (`{ data }`), jadi tidak berubah.

**Interfaces:**
- Consumes: `signAppointmentToken` (`@/lib/public/appointment-token`), `PurchaseView`/`PurchaseSessionView` (view.ts).
- Produces:
  - `type CreatedSessionView = PurchaseSessionView & { appointmentToken: string }`; `PurchaseCreated = Omit<PurchaseView, 'sessions'> & { sessions: CreatedSessionView[]; paymentToken: string; paymentMethods: PaymentMethod[]; usd: PublicUsdView | null }`.
  - `PurchaseView.professionalId: number` (= `Number(purchase.doctorId)`), juga di `scheduledFallbackView`.
  - `type LinkScheduled = PurchaseView & { appointmentId: number; appointmentToken: string; client: { name: string; email: string } }`; `scheduleFromLink(token, input, now?): Promise<LinkScheduled>`. `client` dari `findWpUserContact(patientId)`, string kosong bila tidak ada; tidak pernah melempar.

- [ ] **Step 1: Tulis tes yang gagal**

Di `tests/services/packages-purchase.service.test.ts`, tambahkan impor setelah `import { verifyPackagePaymentToken } from '@/lib/public/package-token';`:

```ts
import { signAppointmentToken, verifyAppointmentIdToken } from '@/lib/public/appointment-token';
```

dan tambahkan di akhir berkas:

```ts
describe('token janji temu per sesi awal (spec 2026-12-18 §5b)', () => {
  it('tiap sesi di respons checkout membawa appointmentToken; replay memberi token yang sama', async () => {
    view.purchaseView.mockResolvedValue({
      id: purchaseRow.id, status: 'pending_payment', items: [],
      sessions: [
        { appointmentId: 950, purchaseItemId: 'it1', status: 'scheduled' },
        { appointmentId: 951, purchaseItemId: 'it2', status: 'scheduled' },
      ],
    });
    const a = (await purchaseCreatedView(purchaseRow.id, NOW))!;
    expect(a.sessions.map((s) => [s.appointmentId, verifyAppointmentIdToken(s.appointmentToken)])).toEqual([[950, 950], [951, 951]]);
    expect(a.sessions[0]).toMatchObject({ purchaseItemId: 'it1', appointmentToken: signAppointmentToken(950) });
    const b = (await purchaseCreatedView(purchaseRow.id, NOW))!;
    expect(b.sessions.map((s) => s.appointmentToken)).toEqual(a.sessions.map((s) => s.appointmentToken));
  });
});
```

Di `tests/services/packages-link.service.test.ts`:

(a) Tambahkan impor setelah `import { scheduleTokenFor } from '@/lib/public/package-token';`:

```ts
import { signAppointmentToken, verifyAppointmentIdToken } from '@/lib/public/appointment-token';
```

(b) Ganti `const store = vi.hoisted(() => ({ findApproval: vi.fn() }));` dengan:

```ts
const store = vi.hoisted(() => ({ findApproval: vi.fn(), findWpUserContact: vi.fn() }));
```

dan di `beforeEach`, setelah `store.findApproval.mockResolvedValue(null);`, tambahkan:

```ts
  store.findWpUserContact.mockResolvedValue({ email: 'ada@contoh.test', name: 'Ada' });
```

Lalu ganti kedua baris:

```ts
    await expect(scheduleFromLink(TOKEN, input, NOW)).resolves.toEqual({ id: PUR });
```

dengan:

```ts
    await expect(scheduleFromLink(TOKEN, input, NOW)).resolves.toEqual({
      id: PUR, appointmentId: 950, appointmentToken: signAppointmentToken(950), client: { name: 'Ada', email: 'ada@contoh.test' },
    });
```

(c) Tambahkan di akhir berkas:

```ts
describe('scheduleFromLink — token janji temu (spec 2026-12-18 §5b)', () => {
  const input = { purchaseItemId: ITEM, date: '2026-12-11', startTime: '10:00' };

  it('respons membawa appointmentId dan appointmentToken janji yang baru dibuat', async () => {
    const r = await scheduleFromLink(TOKEN, input, NOW);
    expect(r).toMatchObject({ id: PUR, appointmentId: 950, appointmentToken: signAppointmentToken(950) });
    expect(verifyAppointmentIdToken(r.appointmentToken)).toBe(950);
  });

  it('tampilan gagal dibangun: token, klien, dan professionalId tetap ada di jawaban cadangan', async () => {
    view.purchaseView.mockRejectedValue(new Error('db'));
    const r = await scheduleFromLink(TOKEN, input, NOW);
    expect(r).toMatchObject({
      professionalId: 34, appointmentId: 950, appointmentToken: signAppointmentToken(950), client: { name: 'Ada', email: 'ada@contoh.test' },
    });
  });

  it('klien untuk server FE: dari pasien pembelian; tanpa kontak atau galat baca → string kosong, sesi tetap terjadwal', async () => {
    await scheduleFromLink(TOKEN, input, NOW);
    expect(store.findWpUserContact).toHaveBeenCalledWith(522);
    store.findWpUserContact.mockResolvedValueOnce(null);
    expect((await scheduleFromLink(TOKEN, input, NOW)).client).toEqual({ name: '', email: '' });
    store.findWpUserContact.mockRejectedValueOnce(new Error('db'));
    expect((await scheduleFromLink(TOKEN, input, NOW)).client).toEqual({ name: '', email: '' });
  });
});

Buat `tests/unit/packages/view.test.ts`:

```ts
/** PurchaseView membawa professionalId untuk register FE (spec 2026-12-18 §5b). */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const doctors = vi.hoisted(() => ({ findDoctorById: vi.fn() }));
vi.mock('@/repositories/wp/doctors.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/doctors.repo')>()), ...doctors }));
const services = vi.hoisted(() => ({ findMappingsByIds: vi.fn() }));
vi.mock('@/repositories/wp/services.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/services.repo')>()), ...services }));

import { purchaseView } from '@/services/packages/view';

beforeEach(() => {
  vi.clearAllMocks();
  doctors.findDoctorById.mockResolvedValue({ id: 34n, firstName: 'Dianda', lastName: null, displayName: 'dianda', timezone: 'Asia/Jakarta' });
  services.findMappingsByIds.mockResolvedValue([]);
});

describe('purchaseView', () => {
  it('professionalId = doctorId pembelian, di samping professionalName', async () => {
    const v = await purchaseView(
      {
        id: 'clpembelian000000000000001', status: 'active', packageName: 'Paket Terapi 4 Sesi', doctorId: 34n, clinicId: 4n, patientId: 522n,
        currency: 'IDR', price: 1_500_000, priceUsd: null, validityDays: null, purchasedAt: null, expiresAt: null,
        items: [{ id: 'clpitem0000000000000000001', mappingId: 502n, serviceName: 'Konseling Individu', durationMinutes: 60, quantity: 4, sessions: [] }],
      } as never,
      new Date('2026-12-18T03:00:00Z'),
    );
    expect(v).toMatchObject({ professionalId: 34, professionalName: 'Dianda' });
  });
});
```
```

- [ ] **Step 2: Jalankan tes untuk memastikan gagal**

Run: `npx vitest run tests/services/packages-purchase.service.test.ts tests/services/packages-link.service.test.ts`
Expected: FAIL — `appointmentToken` tidak ada di sesi checkout maupun di respons tautan; `professionalId` dan `client` belum ada.

- [ ] **Step 3: Token di respons checkout**

Di `src/services/packages/purchase.service.ts`:

(a) Tambahkan impor:

```ts
import { signAppointmentToken } from '@/lib/public/appointment-token';
```

dan ganti `import { purchaseView, type PurchaseView } from './view';` dengan:

```ts
import { purchaseView, type PurchaseSessionView, type PurchaseView } from './view';
```

(b) Ganti:

```ts
export type PurchaseCreated = PurchaseView & {
  paymentToken: string;
  paymentMethods: PaymentMethod[];
  usd: PublicUsdView | null;
};
```

dengan:

```ts
/** Sesi awal di respons checkout, dengan token janji temu untuk nomor register FE (spec 2026-12-18 §5b). */
export type CreatedSessionView = PurchaseSessionView & { appointmentToken: string };

export type PurchaseCreated = Omit<PurchaseView, 'sessions'> & {
  sessions: CreatedSessionView[];
  paymentToken: string;
  paymentMethods: PaymentMethod[];
  usd: PublicUsdView | null;
};
```

(c) Di `purchaseCreatedView`, ganti:

```ts
  return { ...view, paymentToken: signPackagePaymentToken(purchase.id), ...display };
```

dengan:

```ts
  return {
    ...view,
    // Token deterministik (signAppointmentToken), jadi replay Idempotency-Key memberi token yang sama.
    sessions: view.sessions.map((s) => ({ ...s, appointmentToken: signAppointmentToken(s.appointmentId) })),
    paymentToken: signPackagePaymentToken(purchase.id),
    ...display,
  };
```

- [ ] **Step 4: `professionalId` di `PurchaseView`**

Di `src/services/packages/view.ts`, di tipe `PurchaseView`, ganti:

```ts
  professionalName: string;
  clinicId: number;
```

dengan:

```ts
  professionalName: string;
  /** wp user id psikolog (= doctorId pembelian), untuk register FE (spec 2026-12-18 §5b). */
  professionalId: number;
  clinicId: number;
```

dan di objek yang dikembalikan `purchaseView`, ganti `    professionalName: professionalNameOf(doctor),` dengan:

```ts
    professionalName: professionalNameOf(doctor),
    professionalId: Number(purchase.doctorId),
```

Di `src/services/packages/link.service.ts`, di `scheduledFallbackView`, ganti `    professionalName: '',` dengan:

```ts
    professionalName: '',
    professionalId: Number(p.doctorId),
```

- [ ] **Step 5: Token dan klien di respons tautan**

Di `src/services/packages/link.service.ts`:

(a) Tambahkan impor, dan tambahkan `findWpUserContact` ke impor dari `@/services/approval/store` (`import { findApproval, findWpUserContact } from '@/services/approval/store';`):

```ts
import { signAppointmentToken } from '@/lib/public/appointment-token';
```

(b) Tambahkan setelah konstanta `PAST_CUTOFF`:

```ts
/**
 * Respons penjadwalan lewat tautan: tampilan pembelian + janji yang baru dibuat (spec 2026-12-18 §5b).
 * `client` hanya untuk server FE (penerbitan nomor register); FE tidak meneruskannya ke peramban.
 */
export type LinkScheduled = PurchaseView & {
  appointmentId: number;
  appointmentToken: string;
  client: { name: string; email: string };
};

/** Nama dan email pasien pembelian. Tidak pernah melempar: sesinya sudah tercatat saat ini dipanggil. */
async function clientOf(p: PurchaseRow): Promise<{ name: string; email: string }> {
  try {
    const c = await findWpUserContact(Number(p.patientId));
    return { name: c?.name ?? '', email: c?.email ?? '' };
  } catch (err) {
    await logging.warn('package: kontak klien tidak terbaca untuk respons tautan', {
      resource: 'package_purchase',
      resourceId: p.id,
      metadata: { error: err instanceof Error ? err.message : String(err) },
    });
    return { name: '', email: '' };
  }
}
```

(c) Ganti tanda tangan:

```ts
export async function scheduleFromLink(
  token: string,
  input: LinkSessionInput,
  now: Date = new Date(),
): Promise<PurchaseView> {
```

dengan:

```ts
export async function scheduleFromLink(
  token: string,
  input: LinkSessionInput,
  now: Date = new Date(),
): Promise<LinkScheduled> {
```

(d) Ganti akhir `scheduleFromLink`:

```ts
  try {
    return await freshView(p, now);
  } catch (err) {
```

dengan:

```ts
  // Token janji temu yang sama dengan booking publik dan klien pembelian: server FE menerbitkan nomor register darinya.
  const scheduled = { appointmentId: created.id, appointmentToken: signAppointmentToken(created.id), client: await clientOf(p) };
  try {
    return { ...(await freshView(p, now)), ...scheduled };
  } catch (err) {
```

dan ganti:

```ts
  return scheduledFallbackView(p, item, created.id, input.date, start.slice(0, 5), now);
}
```

dengan:

```ts
  return { ...scheduledFallbackView(p, item, created.id, input.date, start.slice(0, 5), now), ...scheduled };
}
```

- [ ] **Step 6: Jalankan tes untuk memastikan lolos**

Run: `npx vitest run tests/unit/packages/view.test.ts tests/services/packages-purchase.service.test.ts tests/services/packages-purchase.route.test.ts tests/services/packages-link.service.test.ts tests/services/packages-public.test.ts tests/services/packages-paid.service.test.ts tests/payments && npx tsc --noEmit`
Expected: semua PASS; tsc 0 error.

- [ ] **Step 7: Commit**

```bash
git add src/services/packages/purchase.service.ts src/services/packages/link.service.ts src/services/packages/view.ts tests/unit/packages/view.test.ts tests/services/packages-purchase.service.test.ts tests/services/packages-link.service.test.ts
git commit -m "feat(paket-sesi): token janji, professionalId, dan klien di respons publik paket untuk nomor register

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 14: OpenAPI, kontrak, dan gerbang akhir

**Files:**
- Modify: `src/services/packages/staff-validation.ts` (skema jawaban)
- Modify: `src/services/packages/public-validation.ts` (`reconcileResponseSchema`)
- Modify: `scripts/generate-openapi.ts`
- Modify: `docs/api/openapi.yaml` (regenerasi)
- Create: `tests/unit/packages/staff-contract.test.ts`

**Interfaces:**
- Consumes: semua rute Task 4–13; tipe `StaffPurchaseDetail` (staff-view), `QuotaPurchase` (staff.service), `PurchaseCreated` (purchase.service), `LinkScheduled` (link.service).
- Produces: skema `staffPurchaseItemSchema`, `staffPurchaseRowSchema`, `staffPurchaseSessionSchema`, `staffPurchaseDetailSchema`, `quotaPurchaseSchema`, `staffPurchaseListResponseSchema`, `staffPurchaseResponseSchema`, `staffCancelResponseSchema`, `resendLinkResponseSchema`, `packageQuotaResponseSchema`, `staffScheduledResponseSchema`; path OpenAPI untuk semua rute "Kontrak API staf".

- [ ] **Step 1: Tulis tes kontrak yang gagal**

Buat `tests/unit/packages/staff-contract.test.ts`:

```ts
/**
 * "Kontrak API staf" (rencana BE fase 3) = tipe TS staff-view / staff.service = skema zod OpenAPI.
 * Skema .strict(): field yang ditambah di tipe tapi tidak di skema (atau sebaliknya) gagal di sini.
 */
import { describe, expect, it } from 'vitest';
import type { QuotaPurchase } from '@/services/packages/staff.service';
import type { StaffPurchaseDetail } from '@/services/packages/staff-view';
import { quotaPurchaseSchema, staffPurchaseDetailSchema, staffPurchaseRowSchema } from '@/services/packages/staff-validation';

const detail: StaffPurchaseDetail = {
  id: 'clpembelian000000000000001',
  buyer: { patientId: 522, name: 'Ada Lovelace', email: 'ada@contoh.test', mobile: null },
  packageId: 'clpaket0000000000000000001',
  packageName: 'Paket Terapi 4 Sesi',
  professional: { id: 34, name: 'Dianda' },
  clinic: { id: 4, name: 'Klinik Uji' },
  status: 'active',
  createdAt: '2026-12-01T02:00:00.000Z',
  purchasedAt: '2026-12-01T03:00:00.000Z',
  expiresAt: '2027-03-01T16:59:59.999Z',
  cancelledAt: null,
  cancelReason: null,
  currency: 'IDR',
  price: 1500000,
  priceUsd: null,
  items: [{ id: 'clpitem0000000000000000001', serviceName: 'Konseling Individu', durationMinutes: 60, quantity: 4, used: 3, remaining: 1, available: true }],
  totalSessions: 4,
  remainingSessions: 1,
  refundStatus: 'NONE',
  refundAmount: null,
  sessions: [
    {
      appointmentId: 901, purchaseItemId: 'clpitem0000000000000000001', serviceName: 'Konseling Individu',
      date: '2026-12-10', startTime: '09:00', appointmentStatus: 'CHECK_OUT', quotaStatus: 'consumed', origin: 'staff',
      amount: '375000', createdAt: '2026-12-02T00:00:00.000Z', resolvedAt: '2026-12-10T03:00:00.000Z',
    },
  ],
  refund: { status: 'NONE', amount: null, note: null, refundedAt: null, closedBy: null },
  refundPreview: '750000',
  lastDate: '2027-02-16',
};

const quota: QuotaPurchase = {
  purchaseId: 'clpembelian000000000000001',
  packageName: 'Paket Terapi 4 Sesi',
  professional: { id: 34, name: 'Dianda' },
  clinicId: 4,
  expiresAt: null,
  lastDate: '2027-02-16',
  items: [{ purchaseItemId: 'clpitem0000000000000000001', mappingId: 502, serviceId: 3002, serviceName: 'Konseling Individu', durationMinutes: 60, quantity: 4, remaining: 1 }],
};

describe('kontrak API staf', () => {
  it('rincian lolos skema strict', () => {
    expect(staffPurchaseDetailSchema.parse(detail)).toEqual(detail);
  });
  it('baris = rincian tanpa field khusus rincian', () => {
    const { sessions: _s, refund: _r, refundPreview: _p, lastDate: _l, ...row } = detail;
    expect(staffPurchaseRowSchema.parse(row)).toEqual(row);
  });
  it('kuota lolos skema strict', () => {
    expect(quotaPurchaseSchema.parse(quota)).toEqual(quota);
  });
  it('field asing ditolak', () => {
    expect(() => staffPurchaseDetailSchema.parse({ ...detail, extra: 1 })).toThrow();
    expect(() => quotaPurchaseSchema.parse({ ...quota, items: [{ ...quota.items[0], extra: 1 }] })).toThrow();
  });
});
```

Run: `npx vitest run tests/unit/packages/staff-contract.test.ts`
Expected: FAIL — `staffPurchaseDetailSchema` tidak diekspor.

- [ ] **Step 2: Skema jawaban**

Di akhir `src/services/packages/staff-validation.ts`, tambahkan:

```ts
/* ------------------------------------------------------------------ */
/* Jawaban — dibaca scripts/generate-openapi.ts dan staff-contract    */
/* ------------------------------------------------------------------ */

const refundStatusSchema = z.enum(['NONE', 'NEEDED', 'DONE']);
const appointmentStatusSchema = z.enum(['CANCELLED', 'BOOKED', 'PENDING', 'CHECK_OUT', 'CHECK_IN']);
const personSchema = z.object({ id: z.number(), name: z.string() }).strict();

export const staffPurchaseItemSchema = z
  .object({
    id: z.string(),
    serviceName: z.string(),
    durationMinutes: z.number(),
    quantity: z.number(),
    used: z.number(),
    remaining: z.number(),
    available: z.boolean(),
  })
  .strict();

export const staffPurchaseRowSchema = z
  .object({
    id: z.string(),
    buyer: z.object({ patientId: z.number(), name: z.string(), email: z.string(), mobile: z.string().nullable() }).strict(),
    packageId: z.string(),
    packageName: z.string(),
    professional: personSchema,
    clinic: personSchema,
    status: z.enum(PURCHASE_STATUSES),
    createdAt: z.string(),
    purchasedAt: z.string().nullable(),
    expiresAt: z.string().nullable(),
    cancelledAt: z.string().nullable(),
    cancelReason: z.string().nullable(),
    currency: z.enum(['IDR', 'USD']),
    price: z.number(),
    priceUsd: z.string().nullable(),
    items: z.array(staffPurchaseItemSchema),
    totalSessions: z.number(),
    remainingSessions: z.number(),
    refundStatus: refundStatusSchema,
    refundAmount: z.string().nullable(),
  })
  .strict();

export const staffPurchaseSessionSchema = z
  .object({
    appointmentId: z.number(),
    purchaseItemId: z.string(),
    serviceName: z.string(),
    date: z.string().nullable(),
    startTime: z.string().nullable(),
    appointmentStatus: appointmentStatusSchema.nullable(),
    quotaStatus: z.enum(['scheduled', 'consumed', 'returned']),
    origin: z.enum(['checkout', 'link', 'staff']),
    amount: z.string(),
    createdAt: z.string(),
    resolvedAt: z.string().nullable(),
  })
  .strict();

export const staffPurchaseDetailSchema = staffPurchaseRowSchema
  .extend({
    sessions: z.array(staffPurchaseSessionSchema),
    refund: z
      .object({
        status: refundStatusSchema,
        amount: z.string().nullable(),
        note: z.string().nullable(),
        refundedAt: z.string().nullable(),
        closedBy: personSchema.nullable(),
      })
      .strict(),
    refundPreview: z.string().nullable(),
    lastDate: z.string().nullable(),
  })
  .strict();

export const quotaPurchaseSchema = z
  .object({
    purchaseId: z.string(),
    packageName: z.string(),
    professional: personSchema,
    clinicId: z.number(),
    expiresAt: z.string().nullable(),
    lastDate: z.string(),
    items: z.array(
      z
        .object({
          purchaseItemId: z.string(),
          mappingId: z.number(),
          serviceId: z.number(),
          serviceName: z.string(),
          durationMinutes: z.number(),
          quantity: z.number(),
          remaining: z.number(),
        })
        .strict(),
    ),
  })
  .strict();

const paginationSchema = z.object({
  currentPage: z.number(),
  totalPages: z.number(),
  totalItems: z.number(),
  itemsPerPage: z.number(),
});

export const staffPurchaseListResponseSchema = z.object({ data: z.array(staffPurchaseRowSchema), pagination: paginationSchema });
export const staffPurchaseResponseSchema = z.object({ data: staffPurchaseDetailSchema });
export const staffCancelResponseSchema = z.object({
  data: staffPurchaseDetailSchema,
  meta: z.object({ failedAppointmentIds: z.array(z.number()) }),
});
export const resendLinkResponseSchema = z.object({ data: z.object({ sentTo: z.string() }) });
export const packageQuotaResponseSchema = z.object({ data: z.array(quotaPurchaseSchema) });
export const staffScheduledResponseSchema = z.object({
  data: z.object({ appointmentId: z.number(), appointmentToken: z.string(), purchase: staffPurchaseDetailSchema }),
});
```

Di `src/services/packages/public-validation.ts`, di `reconcileResponseSchema`, ganti:

```ts
    unpaidCancelled: z.number(),
    failed: z.number(),
```

dengan:

```ts
    unpaidCancelled: z.number(),
    expired: z.number(),
    remindersSent: z.number(),
    completed: z.number(),
    failed: z.number(),
```

Masih di `public-validation.ts`, di `purchaseViewSchema` ganti `  professionalName: z.string(),` dengan:

```ts
  professionalName: z.string(),
  professionalId: z.number(),
```

lalu ganti:

```ts
export const purchaseCreatedResponseSchema = z.object({
  data: purchaseViewSchema.extend({
    paymentToken: z.string(),
```

dengan:

```ts
/** Sesi di respons checkout dan janji baru di respons tautan membawa token janji temu (spec 2026-12-18 §5b). */
const createdSessionSchema = purchaseViewSchema.shape.sessions.element.extend({ appointmentToken: z.string() });
export const linkScheduledResponseSchema = z.object({
  data: purchaseViewSchema.extend({
    appointmentId: z.number(),
    appointmentToken: z.string(),
    /** Hanya untuk server FE (register); jangan diteruskan ke peramban. */
    client: z.object({ name: z.string(), email: z.string() }),
  }),
});
export const purchaseCreatedResponseSchema = z.object({
  data: purchaseViewSchema.extend({
    sessions: z.array(createdSessionSchema),
    paymentToken: z.string(),
```

Run: `npx vitest run tests/unit/packages/staff-contract.test.ts`
Expected: PASS.

- [ ] **Step 3: Daftarkan path di generator**

Di `scripts/generate-openapi.ts`:

(a) Tambahkan ke `OWNED_PREFIXES`, setelah `'/api/v1/internal/package-sessions',`:

```ts
  // Paket sesi fase 3 — API staf, milik generator sejak lahir (/api/v1/clients sudah dimiliki).
  '/api/v1/package-purchases',
```

(b) Tambahkan impor setelah impor dari `../src/services/packages/public-validation`:

```ts
import {
  PURCHASE_STATUSES,
  cancelPurchaseBodySchema,
  packageQuotaResponseSchema,
  resendLinkResponseSchema,
  staffCancelResponseSchema,
  staffPurchaseListResponseSchema,
  staffPurchaseResponseSchema,
  staffScheduledResponseSchema,
  staffSessionBodySchema,
} from '../src/services/packages/staff-validation';
```

(c) Tambahkan di bawah registrasi `/api/v1/internal/package-sessions/reconcile`:

```ts
/* ------------------------------------------------------------------ */
/* Paket sesi fase 3 — API staf (spec 2026-12-18 §2)                   */
/* ------------------------------------------------------------------ */

// Skema dokumen tanpa preprocess/coerce: nilai runtime-nya tetap dari staff-validation.ts.
const staffPurchaseListQueryDocSchema = z.object({
  doctorId: z.number().int().positive().optional(),
  status: z.enum(PURCHASE_STATUSES).optional(),
  refund: z.enum(['needed']).optional(),
  patientId: z.number().int().positive().optional(),
  q: z.string().min(2).max(100).optional(),
  page: z.number().int().min(1).optional(),
  perPage: z.number().int().min(1).max(50).optional(),
});
const refundDoneBodyDocSchema = z.object({ note: z.string().max(500).nullable().optional() });
const STAFF_SCOPE_NOTE =
  'Cakupan sama dengan layanan: super semua, admin dan resepsionis kliniknya, psikolog miliknya, pemilik klinik ' +
  'lewat OWNER_ROUTES. Di luar cakupan → 404 `purchase_not_found`.';

registry.registerPath({
  method: 'get',
  path: '/api/v1/package-purchases',
  tags: ['package-purchases'],
  summary: 'List package purchases (Paket Klien)',
  description: `${STAFF_SCOPE_NOTE} Terbaru dulu. \`q\` mencari nama atau email klien. \`perPage\` ≤ 50 (bawaan 50).`,
  security: auth,
  request: { query: staffPurchaseListQueryDocSchema },
  responses: { 200: json(staffPurchaseListResponseSchema, 'Purchases'), 401: problem, 403: problem, 422: problem },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/package-purchases/{id}',
  tags: ['package-purchases'],
  summary: 'One package purchase with sessions and refund',
  description: `${STAFF_SCOPE_NOTE} \`refundPreview\` dan \`lastDate\` hanya untuk pembelian active.`,
  security: auth,
  request: { params: z.object({ id: purchaseIdParam }) },
  responses: { 200: json(staffPurchaseResponseSchema, 'Purchase'), 400: problem, 401: problem, 404: problem },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/package-purchases/{id}/resend-link',
  tags: ['package-purchases'],
  summary: 'Resend the package confirmation email (same link)',
  description:
    'Hanya pembelian active (409 `purchase_not_active`). Tautan yang sama, tidak bisa dicabut. 3 kali per pembelian ' +
    'per jam (429 `resend_rate_limited`, header Retry-After). 422 `client_has_no_email`, 502 `confirmation_email_failed`.',
  security: auth,
  request: { params: z.object({ id: purchaseIdParam }) },
  responses: { 200: json(resendLinkResponseSchema, 'Sent'), 400: problem, 401: problem, 404: problem, 409: problem, 422: problem, 429: problem, 502: problem },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/package-purchases/{id}/cancel',
  tags: ['package-purchases'],
  summary: 'Cancel a package purchase (admin, super admin)',
  description:
    'pending_payment → batal tanpa refund (409 `payment_in_progress` bila pembayaran berjalan). active → batal, sesi yang ' +
    'belum mulai dikembalikan, refund = harga − nilai sesi consumed dan sesi yang sudah mulai (NEEDED bila > 0). ' +
    'Status lain → 409 `purchase_not_cancellable`. Peran selain admin/super → 403.',
  security: auth,
  request: {
    params: z.object({ id: purchaseIdParam }),
    body: { content: { 'application/json': { schema: cancelPurchaseBodySchema } }, required: true },
  },
  responses: { 200: json(staffCancelResponseSchema, 'Cancelled'), 400: problem, 401: problem, 403: problem, 404: problem, 409: problem, 422: problem },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/package-purchases/{id}/refund-done',
  tags: ['package-purchases'],
  summary: 'Mark a package refund as done (admin, super admin)',
  description: 'Hanya bila refundStatus NEEDED (409 `refund_not_needed`). Badan boleh kosong.',
  security: auth,
  request: {
    params: z.object({ id: purchaseIdParam }),
    body: { content: { 'application/json': { schema: refundDoneBodyDocSchema } }, required: false },
  },
  responses: { 200: json(staffPurchaseResponseSchema, 'Refund done'), 400: problem, 401: problem, 403: problem, 404: problem, 409: problem, 422: problem },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/package-purchases/{id}/slots',
  tags: ['package-purchases'],
  summary: 'Bookable slots for one purchased item (staff)',
  description: 'Rentang ≤ 31 hari, dipotong di `lastDate`. Kosong bila pembelian tidak active atau layanannya tidak tersedia.',
  security: auth,
  request: { params: z.object({ id: purchaseIdParam }), query: z.object({ purchaseItemId: z.string(), ...rangeQuery }) },
  responses: { 200: json(linkSlotsResponseSchema, 'Slots'), 400: problem, 401: problem, 404: problem },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/package-purchases/{id}/sessions',
  tags: ['package-purchases'],
  summary: 'Schedule a session from the package quota (Janji Manual)',
  description:
    'Langsung BOOKED, tanpa pembayaran dan tanpa persetujuan psikolog; sesi origin `staff`. Tanpa `outsideSchedule`: ' +
    'jam praktik + Google; dengan `outsideSchedule`: masa depan dan tidak bentrok janji. Idempotency-Key opsional ' +
    '(replay 200). 409 `quota_exhausted`/`slot_taken`/`purchase_not_active`; 422 `service_unavailable`/' +
    '`beyond_validity`/`slot_in_past`/`crosses_midnight`. `notes` (≤ 1000) menjadi catatan janji. `appointmentToken` = ' +
    'token janji temu booking publik, untuk nomor register FE.',
  security: auth,
  request: {
    params: z.object({ id: purchaseIdParam }),
    headers: z.object({ 'Idempotency-Key': z.string().max(128).optional() }),
    body: { content: { 'application/json': { schema: staffSessionBodySchema } }, required: true },
  },
  responses: {
    200: json(staffScheduledResponseSchema, 'Replayed'),
    201: json(staffScheduledResponseSchema, 'Scheduled'),
    400: problem,
    401: problem,
    404: problem,
    409: problem,
    422: problem,
    503: problem,
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/clients/{id}/package-quota',
  tags: ['package-purchases'],
  summary: 'Active package quota of a client (Janji Manual)',
  description:
    'Pembelian active dalam cakupan staf dengan item tersedia bersisa > 0, kedaluwarsa paling dulu di atas. Kosong = ' +
    'tidak ada pilihan "Pakai kuota paket".',
  security: auth,
  request: { params: z.object({ id: clientIdParam }) },
  responses: { 200: json(packageQuotaResponseSchema, 'Quota'), 400: problem, 401: problem, 403: problem },
});
```

(d) Rute tautan: tambahkan `linkScheduledResponseSchema` ke impor dari `../src/services/packages/public-validation`, lalu di registrasi path `'/api/v1/public/package-purchases/by-token/{token}/sessions'` ganti:

```ts
  responses: { 201: json(purchaseResponseSchema, 'Purchase'), 404: problem, 409: problem, 422: problem, 429: problem, 503: problem },
```

dengan:

```ts
  responses: { 201: json(linkScheduledResponseSchema, 'Purchase + scheduled appointment'), 404: problem, 409: problem, 422: problem, 429: problem, 503: problem },
```

dan tambahkan ke akhir string `description`-nya:

```ts
' Respons membawa `appointmentId`, `appointmentToken`, dan `client` janji yang baru dibuat (nomor register FE); `client` hanya untuk server FE, jangan diteruskan ke peramban.'
```

Di registrasi `'/api/v1/public/package-purchases'` (POST), tambahkan ke akhir `description`:

```ts
' Tiap sesi di `sessions` membawa `appointmentToken` (nomor register FE).'
```

(e) Di registrasi path `'/api/v1/public/package-purchases/{id}/payment'` dan `'/api/v1/public/package-purchases/{id}/payment-status'` (temukan dengan `/bin/grep -n "package-purchases/{id}/payment" scripts/generate-openapi.ts`), tambahkan `410: problem,` ke `responses` masing-masing, dan tambahkan ke akhir string `description` masing-masing:

```ts
' Token `pt` berumur > 7 hari (atau token lama tanpa waktu terbit setelah 2027-01-15) → 410 `payment_token_expired`.'
```

(Kalau registrasi `payment` belum punya `description`, tambahkan `description: 'Token \`pt\` berumur > 7 hari (atau token lama tanpa waktu terbit setelah 2027-01-15) → 410 \`payment_token_expired\`.',`.)

- [ ] **Step 4: Regenerasi dan periksa**

Run: `npm run openapi && npm run openapi:check && git diff --stat docs/api/openapi.yaml`
Expected:
- `openapi.yaml is up to date`;
- diff hanya menambah path `/api/v1/package-purchases*` dan `/api/v1/clients/{id}/package-quota`, menambah 410 di dua path pembayaran paket, tiga field di jawaban rekonsiliasi, `appointmentToken` di sesi respons checkout, `professionalId` di `PurchaseView`, serta `appointmentId`/`appointmentToken`/`client` di respons penjadwalan tautan.

Kalau bagian lain ikut berubah, hentikan dan laporkan.

- [ ] **Step 5: Gerbang BE lengkap**

Run:

```bash
npx tsc --noEmit && npx vitest run && npx next build
```

Expected:
- tsc 0 error;
- seluruh vitest PASS (butuh MySQL uji di Docker dengan SQL fase 1–3; derau stderr MySQL 3306 dari global setup bukan kegagalan);
- `next build` sukses dan daftar rute memuat `/api/v1/package-purchases`, `/api/v1/package-purchases/[id]/*`, dan `/api/v1/clients/[id]/package-quota`.

Catat jumlah berkas dan tes dari ringkasan vitest di pesan commit.

- [ ] **Step 6: Commit**

```bash
git add src/services/packages/staff-validation.ts src/services/packages/public-validation.ts scripts/generate-openapi.ts docs/api/openapi.yaml tests/unit/packages/staff-contract.test.ts
git commit -m "docs(paket-sesi): kontrak OpenAPI API staf fase 3 dan gerbang akhir

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Rilis fase 3 (urutan wajib)

1. **SQL fase 3 di produksi** (Hostinger, `ssh praktiqu-hostinger`; matikan Cloudflare WARP dan VPN lain dulu). Simpan `SHOW CREATE TABLE package_purchases` ke `~/rollback/sebelum-paket-sesi-fase-3-<tanggal>.sql`, lalu jalankan `mysql … < prisma/manual/2026-12-18-paket-sesi-fase-3.sql` (MariaDB boleh memakai varian `ADD COLUMN IF NOT EXISTS` / `ADD INDEX IF NOT EXISTS`). Kredensial DB dari `DATABASE_URL` di `~/domains/endpoint.praktiqu.com/hbuilds/config/.env` (bertanda kutip tunggal; buang kutipnya). Periksa:
   - keenam kolom, masing-masing satu baris: `SHOW COLUMNS FROM package_purchases WHERE Field IN ('refundStatus','refundNote','refundedAt','refundClosedBy','reminder14SentAt','reminder3SentAt');` (6 baris);
   - indeks: `SHOW INDEX FROM package_purchases WHERE Key_name = 'package_purchases_refundStatus_idx';`;
   - backfill: `SELECT COUNT(*) FROM package_purchases WHERE refundAmount > 0 AND refundStatus = 'NONE';` = 0.

   Kolom WAJIB ada sebelum build BE fase 3 live: Prisma membaca semua kolom model, jadi tanpa kolom ini setiap query pembelian (checkout, tautan, webhook, rekonsiliasi) gagal.
2. **Sebelum merge BE, periksa plugin `praktiqu-endpoint` yang live ≥ 1.8.4** (dukungan `expect_status`; saat rencana ini ditulis yang live 1.12.x). Tidak ada rilis plugin untuk fase 3. Kalau lebih lama, jangan merge BE dulu.
   Periksa juga dua hal ini, karena rekonsiliasi baru bertindak pada lari pertamanya:
   - Pembelian yang sudah dibayar tapi belum aktif. Kalau ada, cek satu per satu dulu: yang sudah terlanjur direfund manual jangan sampai diaktifkan otomatis (dan kliennya dikirimi email).

     ```sql
     SELECT p.id, p.status, o.wcOrderId, o.status AS statusOrder FROM package_purchases p
     JOIN payment_orders o ON o.packagePurchaseId COLLATE utf8mb4_unicode_ci = p.id COLLATE utf8mb4_unicode_ci
     WHERE p.status = 'pending_payment' AND o.status = 'paid';
     ```
   - `PUBLIC_BOOKING_UNPAID_TTL_MINUTES` di env produksi bukan `0` (kosong = bawaan 60). Nilai 0 juga mematikan pemulihan pembelian yang sudah dibayar.
3. **Merge BE** (cabang `feat/paket-sesi-fase-3`), lalu pastikan build Hostinger benar-benar jalan (memori `hostinger-auto-deploy-skipped-merges`):
   - `curl -s -o /dev/null -w '%{http_code}' https://endpoint.praktiqu.com/api/v1/package-purchases` → `401` (rute belum ada = 404);
   - setelah lari cron per jam berikutnya, log `[package-sessions-reconcile] selesai` memuat `expired`, `remindersSent`, `completed`, `paymentsChecked`; `paymentsStuck` > 0 berarti ada pembayaran yang perlu diperiksa manual.
4. **Merge FE** (rencana FE fase 3, dibangun dari "Kontrak API staf").
5. **Tidak ada rilis plugin dan tidak ada cron baru**: cron rekonsiliasi per jam yang sudah terpasang (`~/package-sessions-reconcile.sh`) ikut menjalankan tiga langkah baru.
6. **Beri tahu user sebelum merge BE:** lari rekonsiliasi pertama bisa sekaligus menandai `expired` pembelian lama yang masa berlakunya sudah lewat dan mengirim pengingat H-14/H-3 ke pembelian yang sudah dekat (paling banyak 100 per langkah per jam). Pembelian lama yang macet di `pending_payment` juga dicek ke WooCommerce (paling banyak 20 per jam): yang ternyata lunas menjadi aktif dan kliennya mendapat email konfirmasi, yang tidak pernah dibayar dibatalkan.
7. Mulai `2027-01-15T00:00:00Z` token `pt` lama (tanpa waktu terbit) ditolak 410. Tidak ada tindakan; halaman kembali FE menampilkan pesannya.
8. **Setelah BE fase 3 live** (langkah 3 terbukti), jalankan backfill refund sekali lagi: kode fase 2 masih bisa menulis `refundAmount` tanpa `refundStatus` sampai saat itu. Pernyataannya sama dengan di berkas SQL; jangan longgarkan syaratnya ke `IS NOT NULL`, karena batal staf tanpa refund di fase 3 menulis `refundAmount = 0` dengan status `NONE`, dan itu tidak boleh menjadi `NEEDED`:

   ```sql
   UPDATE package_purchases SET refundStatus = 'NEEDED' WHERE refundAmount > 0 AND refundStatus = 'NONE';
   SELECT COUNT(*) FROM package_purchases WHERE refundAmount > 0 AND refundStatus = 'NONE'; -- harus 0
   ```
