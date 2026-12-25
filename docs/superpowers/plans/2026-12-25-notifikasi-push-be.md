# Notifikasi Push — Backend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Psikolog, admin klinik, dan resepsionis menerima notifikasi push di perangkat yang mereka daftarkan, untuk 20 kejadian di spec §6, tanpa pernah menggagalkan atau memperlambat booking.

**Architecture:** Modul baru `src/services/push/` berisi lapisan murni (alamat, teks), penyimpanan, pemilihan penerima, pengirim, dan satu berkas kejadian (`events.ts`) yang dipanggil `void` dari layanan yang sudah ada. Semua fungsi kejadian berhenti sebelum menyentuh basis data selama env VAPID kosong, dan tidak pernah menolak (reject).

**Tech Stack:** Next.js 14.2 App Router, Prisma 5.22 (MySQL/MariaDB), zod 3, vitest 2, `web-push@3.6.7`.

**Spec:** `docs/superpowers/specs/2026-12-24-notifikasi-push-design.md` (berwenang).

**Rencana pasangan:** `2026-12-25-notifikasi-push-fe.md`, ditulis dari §10–§12 spec.

## Global Constraints

- Jangan pernah `prisma db push` atau `prisma migrate`. SQL `prisma/manual/2026-12-24-notifikasi-push.sql` hanya diterapkan ke DB uji (`wordpress-praktiqu-test`) selama pengerjaan.
- Isi notifikasi tidak memuat nama klien, nama layanan, nama paket, atau nominal.
- Gagal mengirim tidak boleh menggagalkan atau menunda pekerjaan pemanggil: pemanggil memakai `void`, fungsi kejadian menangkap semua galatnya.
- 404/410 menghapus barisnya. Status lain dan timeout dicatat, barisnya dibiarkan, tidak dikirim ulang.
- Kunci VAPID hanya dari env. Tanpa env yang sah, tidak ada query.
- Endpoint hanya ke host §10; diperiksa saat menyimpan dan sebelum mengirim. Yang dikirimi adalah `URL.href` hasil parsing, bukan teks mentahnya.
- Penulisan status janji tetap di berkas yang terdaftar di `status-writers-invariant.test.ts`; rencana ini tidak menambah penulis baru.
- Tes tidak pernah mengirim push sungguhan: `tests/setup-env.ts` menghapus env VAPID.
- Commit diakhiri `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`. Tidak ada push sebelum langkah terakhir.

## Review Focus

1. **Tabelnya belum ada, atau basis data sibuk** saat kejadian terjadi: booking, pembayaran, dan ganti kata sandi tetap berhasil; kegagalannya dicatat. (Task 4, Task 7)
2. **Janji tanpa jam mulai atau zona waktunya rusak:** psikolog diam, klinik menerima kabar uang tanpa jam. Tidak pernah ada tulisan "Invalid Date". (Task 1, Task 4)
3. **Nama psikolog dan klinik yang sangat panjang:** isi terenkripsi tetap di bawah 4 KB. (Task 3)
4. **Perangkat yang sama dipakai akun lain:** barisnya pindah, akun pertama tidak lagi menerima di sana. (Task 2)
5. **Orang yang sama terdaftar di beberapa klinik atau dilepas dari klinik:** hanya kabar kliniknya sendiri, dengan nama klinik bila lebih dari satu. (Task 4)

## Susunan berkas

| Berkas | Tanggung jawab |
|---|---|
| `src/services/push/endpoint.ts` | murni: `checkPushEndpoint`, `endpointHash`, `decodedBytes` |
| `src/services/push/vapid.ts` | `pushConfig()`, `vapidAuthorization()` |
| `src/services/push/messages.ts` | murni: semua teks §8, `formatWhen` |
| `src/services/push/store.ts` | tabel `push_subscriptions` |
| `src/services/push/recipients.ts` | §7 |
| `src/services/push/send.ts` | §11, satu-satunya pemanggil `web-push` |
| `src/services/push/events.ts` | satu fungsi per kejadian, dipanggil layanan lain |
| `src/services/push/validation.ts` | skema zod rute |
| `src/app/api/v1/push/**` | tiga rute |

---

### Task 1: Lapisan murni — alamat, kunci, teks

**Files:** Create `src/services/push/{endpoint,vapid,messages}.ts`; Test `tests/unit/push/{endpoint,vapid,messages}.test.ts`; Modify `tests/setup-env.ts` (hapus `VAPID_*`), `package.json`, `package-lock.json`.

**Interfaces — Produces:**
```ts
// endpoint.ts
export const MAX_ENDPOINT_LENGTH = 2048;
export type EndpointCheck = { ok: true; url: URL } | { ok: false; reason: 'invalid' | 'unsupported' };
export function checkPushEndpoint(raw: string): EndpointCheck;
export function endpointHash(endpoint: string): string;          // sha256 hex dari teks mentah
export function decodedBytes(base64url: string): Buffer | null;  // null bila ada karakter di luar base64url
// vapid.ts
export interface PushConfig { publicKey: string; privateKey: string; subject: string }
export function pushConfig(): PushConfig | null;                 // dibaca saat dipanggil; galat dicatat sekali per isi env
export function vapidAuthorization(cfg: PushConfig, origin: string, now?: number): string;
// messages.ts
export interface Text { title: string; body: string }
export function formatWhen(startsAt: Date, timezone: string): string;  // 'Jumat, 25 Des · 10:00 WIB'
export const toProfessional: {...}; export const toClinic: {...};       // satu fungsi per baris §8
```

- [ ] **Step 1: Tes yang gagal.** `endpoint`: lima host sah; ditolak `unsupported`: `https://fcm.googleapis.com.evil.example/x`, `https://evil.example/#fcm.googleapis.com`, `https://evilpush.apple.com/x`, `https://push.apple.com/x`, `https://10.0.0.1/x`; ditolak `invalid`: `http:`, `https://a@fcm.googleapis.com/x`, `https://fcm.googleapis.com:8443/x`, 2.049 karakter, bukan URL. `vapid`: env kosong → `null`; pasangan kunci tidak cocok → `null` + satu `logging.error` walau dipanggil dua kali; subjek `http:` → `null`; bawaan subjek `getPublicAppUrl()`; tanda tangan dipakai ulang < 6 jam, dibuat baru sesudahnya, terpisah per origin. `messages`: setiap baris §8 persis; `formatWhen` untuk WIB/WITA/WIT/zona lain.
- [ ] **Step 2: Jalankan, pastikan gagal.** `npx vitest run tests/unit/push`
- [ ] **Step 3: Implementasi.** Pasangan kunci diperiksa dengan `createECDH('prime256v1')`.
- [ ] **Step 4: Lolos, lalu commit** `feat(push): alamat, kunci, dan teks notifikasi`.

### Task 2: Tabel dan penyimpanan

**Files:** Create `prisma/manual/2026-12-24-notifikasi-push.sql`, `src/services/push/store.ts`, `tests/integration/push/push-store.test.ts`; Modify `prisma/schema.prisma` (model `PushSubscription`), `tests/helpers/id-blocks.ts` (9_500_000).

**Interfaces — Produces:**
```ts
export const PUSH_ROLES = ['PROFESSIONAL', 'CLINIC_ADMIN', 'RECEPTIONIST'] as const;
export type PushRole = (typeof PUSH_ROLES)[number];
export interface PushDevice { id: bigint; wpUserId: number; role: PushRole; endpoint: string; p256dh: string; auth: string }
export const MAX_DEVICES = 10;
export function saveDevice(d: { wpUserId: number; role: PushRole; endpoint: string; p256dh: string; auth: string; userAgent: string | null }, now?: Date): Promise<PushDevice>;
export function removeDevice(wpUserId: number, hash: string): Promise<void>;
export function removeDevicesById(ids: bigint[]): Promise<void>;
export function devicesFor(q: { professionals: number[]; staff: boolean }): Promise<PushDevice[]>;
export function forgetDevices(wpUserId: number | bigint | null): Promise<void>;   // tidak pernah melempar
```

- [ ] **Step 1: Terapkan SQL ke DB uji saja**, `npx prisma generate`.
- [ ] **Step 2: Tes yang gagal:** simpan lalu simpan lagi = satu baris yang diperbarui; endpoint sama dari akun lain → `wpUserId`/`role` pindah; perangkat ke-11 menghapus yang `updatedAt`-nya paling lama; `removeDevice` akun lain tidak menghapus; `forgetDevices` dengan Prisma yang melempar tetap selesai.
- [ ] **Step 3: Implementasi** `saveDevice` dengan `$executeRaw INSERT … ON DUPLICATE KEY UPDATE`; waktu dari argumen, bukan jam MySQL.
- [ ] **Step 4: Lolos, commit** `feat(push): tabel langganan perangkat`.

### Task 3: Pengirim

**Files:** Create `src/services/push/send.ts`; Test `tests/unit/push/send.test.ts`.

**Interfaces — Produces:**
```ts
export interface PushMessage { title: string; body: string; tag: string; url: string; ttlSeconds: number }
export type DeliveryOutcome = 'sent' | 'gone' | 'failed';
export function sendToDevice(cfg: PushConfig, device: PushDevice, message: PushMessage): Promise<DeliveryOutcome>; // tidak pernah melempar
export function deliver(cfg: PushConfig, event: { kind: string; resource: string; resourceId: string }, items: { device: PushDevice; message: PushMessage }[]): Promise<void>;
export function topicFor(tag: string): string;
```

- [ ] **Step 1: Tes yang gagal** (hanya `sendNotification` yang diganti): opsi yang dikirim `{ TTL, urgency: 'high', topic, timeout: 10000, vapidDetails: null, headers.Authorization }`; isi `{title, body, tag, url}` tanpa `ttlSeconds`; 410 dan 404 → baris dihapus; 500, 403, dan galat jaringan → baris tetap, `logging.warn` berisi host dan status tanpa endpoint lengkap; endpoint tersimpan yang tidak lagi sah → `failed` tanpa permintaan; satu `logging.activity('push.sent')` per kejadian; nama 250 karakter emoji → badan terenkripsi < 4.096 bita; `topicFor` ≤ 32 karakter base64url.
- [ ] **Step 2–4: Gagal → implementasi → lolos, commit** `feat(push): pengirim`.

### Task 4: Penerima dan kejadian

**Files:** Create `src/services/push/{recipients,events}.ts`; Test `tests/unit/push/events.test.ts`, `tests/integration/push/push-recipients.test.ts` (blok 9_510_000).

**Interfaces — Produces:**
```ts
export interface PushActor { role: string; userId?: string | null; wpUserId?: number | null }
export function pushPaidBooking(row: SessionRow, o: { awaitingApproval: boolean; free: boolean }): Promise<void>;      // 1, 2
export function pushManualBooking(appointmentId: number, actor: PushActor): Promise<void>;                             // 3
export function pushApprovalRequested(row: SessionRow, actor: PushActor | null): Promise<void>;                        // 4, 17
export function pushConfirmed(row: SessionRow, actor: PushActor, reason: 'paid' | 'approved'): Promise<void>;          // 5, 8
export function pushNewSession(row: SessionRow, by: 'client' | 'staff', actor?: PushActor | null): Promise<void>;      // 6, 7, 17
export function pushRejected(row: SessionRow, actor: PushActor, refundOwed: boolean): Promise<void>;                   // 9
export function pushCancelled(items: { row: SessionRow; refundOwed: boolean }[], by: PushActor, cause?: 'unpaid'): Promise<void>; // 10, 11
export function pushPaidAfterCancel(row: SessionRow): Promise<void>;                                                   // 12
export function pushMoved(row: SessionRow, previous: Date | null, actor: PushActor): Promise<void>;                    // 13
export function pushApprovalUnanswered(row: SessionRow): Promise<void>;                                                // 14
export function pushPackageActivated(purchase: PurchaseRow, free: boolean): Promise<void>;                             // 15, 16
export function pushPackageCancelled(purchase: PurchaseRow, rows: SessionRow[], refundOwed: boolean, actor: PushActor): Promise<void>; // 18
export function pushPackagePaidAfterCancel(purchase: PurchaseRow): Promise<void>;                                      // 19
export function pushBillPaid(billId: string): Promise<void>;                                                           // 20
```

- [ ] **Step 1: Tes yang gagal.** Unit (penerima dan `deliver` diganti): judul, isi, `tag`, `url`, TTL tiap kejadian; sesi yang sudah mulai diam kecuali uang; tanpa jam mulai; env kosong → tidak ada query; `deliver` melempar → janji tetap selesai dan dicatat. Integrasi: psikolog, admin, resepsionis klinik itu; klinik lain tidak; pelaku tidak; akun nonaktif, psikolog INACTIVE, akun aplikasi `status = 0` tidak; resepsionis yang dilepas tidak; admin dua klinik mendapat nama klinik; pembatalan lintas klinik dihitung per orang.
- [ ] **Step 2–4: Gagal → implementasi → lolos, commit** `feat(push): penerima dan kejadian`.

### Task 5: Rute

**Files:** Create `src/services/push/validation.ts`, `src/app/api/v1/push/public-key/route.ts`, `src/app/api/v1/push/subscriptions/route.ts`, `src/app/api/v1/push/subscriptions/[hash]/route.ts`; Modify `scripts/generate-openapi.ts`, `docs/api/openapi.yaml`, `tests/integration/auth/route-auth-guard.test.ts`; Test `tests/integration/push/push-routes.test.ts` (blok 9_520_000).

- [ ] **Step 1: Tes yang gagal:** 401 tanpa token; 403 untuk SUPER_ADMIN dan CLIENT di ketiga rute; `public-key` `null` tanpa env; `POST` tanpa env → 503 `push_not_configured`; host palsu → 422 `push_service_unsupported`; `p256dh` 64 bita → 422 `validation_failed`; `test: true` → `sent`/`failed`; `DELETE` milik orang lain → 204 dan barisnya tetap; hash tidak sah → 404; psikolog dengan header klinik miliknya tetap tersimpan sebagai PROFESSIONAL.
- [ ] **Step 2–4: Gagal → implementasi → `npm run openapi` → lolos, commit** `feat(push): rute langganan`.

### Task 6: Sambungkan kejadian janji

**Files:** Modify `src/services/approval/{service,reminder-handler}.ts`, `src/services/session/{session,reschedule}.service.ts`, `src/services/public/{public-booking.service,unpaid-booking}.ts`, `src/app/api/v1/public/appointments/route.ts`; Test: suite yang sudah ada untuk tiap berkas.

- `approveAwaiting`: `pushConfirmed(row, actor, 'approved')` bila hasilnya `booked`. `rejectAwaiting`: `pushRejected(row, actor, !paket)` sesudah statusnya tertulis.
- `transitionSession`: menahan → `pushApprovalRequested`; PENDING → BOOKED → `pushConfirmed('paid')`; CANCELLED → `pushCancelled([{ row, refundOwed: <jawaban flagRefundOnCancel> }], kanal)`.
- `bulkCancelSessions`: baris dibaca sebelum perulangan hanya bila `pushConfig()`, gagal baca → tanpa kabar; satu `pushCancelled` di akhir untuk yang tadinya PENDING/BOOKED.
- `cancelPublicAppointment`: hanya bila tadinya BOOKED atau punya catatan persetujuan.
- `rescheduleSession`: `pushMoved` sesudah baca ulang. `handleApprovalReminder`: bila umur permintaan ≥ 1 jam.
- Rute booking publik: `staffActorOf(req)` menggantikan `isStaffRequest`; staf → `pushManualBooking`.

- [ ] **Step 1: Tes yang gagal** di suite yang ada, dengan `vi.mock('@/services/push/events')`: tiap titik di atas dipanggil sekali dengan argumen yang benar; pemanggil kedua (klaim kalah) diam; jalur pemulihan diam; push yang tidak pernah selesai tidak menahan jawabannya.
- [ ] **Step 2–4: Gagal → implementasi → lolos, commit** `feat(push): kabar janji`.

### Task 7: Sambungkan pembayaran, paket, dan akun

**Files:** Modify `src/services/payments/{payment.service,paid-after-cancel}.ts`, `src/app/api/v1/sessions/payment-webhook/route.ts`, `src/services/packages/{appointments,paid.service,link.service,staff-sessions.service,staff-cancel.service,unpaid}.ts`, `src/services/auth/{service,admin-auth.service}.ts`; Test: suite yang sudah ada.

- `applyPaidSideEffectsPublic`: `payment_confirmed === true` atau `holdForApproval` `true` → `pushPaidBooking`. `applyPaidSideEffectsSession(order, { justPaid })` → `pushBillPaid`; `justPaid` diteruskan webhook dan `verifyOrder`.
- `packages/appointments.ts`: kabar 7 dan 17 dikirim di sini, karena hanya di sini diketahui siapa yang benar-benar memindahkan statusnya (`claimed !== false`, `holdForApproval` `true`). Asal `checkout` diam. `bookStaffPackageAppointment(id, order, actor?)`.
- `applyPaidSideEffectsPackage`: pemenang `activatePurchase` → `pushPackageActivated`, sesudah `confirmScheduledSessions`.
- `cancelFromLink`: aturan yang sama dengan `cancelPublicAppointment`. `cancelActive`: `pushPackageCancelled`. `releaseSessions(purchase, now, releaseAwaiting, by?)`: `pushCancelled` untuk yang BOOKED atau menunggu persetujuan.
- `recordPaidAfterCancel`, `recordPurchasePaidAfterCancel`: sesudah catatannya menang.
- `changePassword`, `resetPassword`, `softDeleteUser`: `forgetDevices`.

- [ ] **Step 1–4: Tes yang gagal → implementasi → lolos, commit** `feat(push): kabar pembayaran dan paket`.

### Task 8: Dokumen rilis dan pemeriksaan akhir

**Files:** Create `docs/deploy/notifikasi-push-runbook.md`; Modify `.env.example`.

- [ ] `npx tsc --noEmit` (bandingkan jumlah galat dengan `origin/main`), `npm run lint`, `npm run openapi:check`, `npx vitest run`, `npm run build`.
- [ ] Runbook: SQL, urutan rilis, cara membuat dan memasang kunci, uji jangkauan host push dari SSH, cara mematikan, cara memeriksa catatan `push.sent`.
- [ ] Commit `docs(push): runbook rilis`.
