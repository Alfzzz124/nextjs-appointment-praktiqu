# Paket Sesi — Fase 1 (paket di dasbor) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Psikolog dan admin bisa membuat, mengubah, menonaktifkan, dan menghapus paket sesi di dasbor. Paket belum ditampilkan ke klien.

**Architecture:** Lima tabel aplikasi baru dibuat lewat SQL manual dan dipetakan sebagai model Prisma. Kolom `packagePurchaseId` ditambahkan ke `payment_orders`. Tabel pembelian sudah dibuat sekarang, tapi baru dipakai di fase 2. BE menambah `/api/v1/service-packages` (CRUD) dengan cakupan peran yang sama seperti `/api/v1/services`. FE menambah penerus `ServicePackageController` dan tab **Paket** di halaman Services.

**Tech Stack:**
- BE: Next.js 15, Prisma (MySQL), zod, vitest. Repo `/home/ahmad/projects/nextjs-appointment-praktiqu`, cabang `feat/paket-sesi`.
- FE: Laravel 12, Alpine 3.14.9, PHPUnit, tes node. Worktree `/home/ahmad/projects/praktiqu-fe/paket-sesi`, cabang `feat/paket-sesi` dari `origin/main` d99a9e5.

**Spec:** `docs/superpowers/specs/2026-12-08-paket-sesi-design.md` §1 (Data), §2 (Membuat paket), §7 (Fase 1).

## Global Constraints

- **Jangan pernah** menjalankan `prisma db push` atau `prisma migrate`. DB yang sama menampung tabel WordPress/KiviCare. Tabel dibuat hanya dengan `prisma/manual/2026-12-08-paket-sesi.sql`.
- **Nama kolom tabel aplikasi memakai camelCase.** Ini mengikuti `payment_orders` dan `service_type_clinics`; spec menulisnya dalam snake_case. Nama tabel tetap snake_case lewat `@@map`. Semua tabel `ENGINE=InnoDB`, `utf8mb4_unicode_ci`.
- Id paket dan pembelian berupa `cuid` (string). Id WP/KiviCare disimpan sebagai `BIGINT UNSIGNED`.
- **Batas paket:**
  - nama 2–150 karakter
  - 1–10 item
  - tiap item 1–20 sesi, total paket ≤ 20 sesi
  - masa berlaku 1–730 hari atau `null`
  - harga rupiah bilangan bulat ≥ 0, ATAU `priceUsd` string `^\d{1,6}(\.\d{1,2})?$` ≤ 100000 (tepat satu)
  - keterangan memakai `descriptionSchema` yang sudah ada (200 kata / 2000 karakter)
- **Setiap item** harus mapping milik psikolog dan klinik paket. Mapping itu harus aktif dan bukan opsi durasi yang sudah dihapus. Mapping yang tidak publik **boleh** dipakai.
- **Harga dolar** hanya untuk klinik internasional berkurs. Rupiahnya diturunkan dengan `idrFromUsd`, persis aturan `priceWrite` layanan.
- **Cakupan peran:**
  - PROFESSIONAL hanya paket miliknya sendiri.
  - CLINIC_ADMIN hanya klinik miliknya.
  - SUPER_ADMIN semua.
  - RECEPTIONIST dan CLIENT tidak boleh menulis.
  - Paket di luar cakupan dijawab 404, bukan 403.
- **Hapus:** paket yang belum pernah dibeli dihapus permanen. Yang sudah pernah dibeli ditolak dengan 409 `package_has_purchases`.
- **Pesan validasi untuk pengguna berbahasa Indonesia.**
- **FE Blade:**
  - Jangan menulis nama direktif Blade (diawali `@`) di komentar mana pun, termasuk komentar JS.
  - Jangan memasangkan `:style` string dengan `style=""`; pakai sintaks objek.
  - Teks pengguna hanya lewat `x-text`.
  - Jangan pernah symlink `vendor/`.
- **Commit** diakhiri baris `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Push** hanya dengan `git push origin feat/paket-sesi:refs/heads/feat/paket-sesi`. Cabang ini melacak `origin/main`, jadi `git push` polos **dilarang**.

## Cara menjalankan tes

**BE, tes bermock:**

```bash
cd /home/ahmad/projects/nextjs-appointment-praktiqu && npx vitest run <berkas>
```

Baris stderr tentang MySQL 3306 dari global setup adalah derau lama, bukan kegagalan. Kalau keluaran tampak terfilter oleh proxy `rtk`, pakai `rtk proxy npx vitest ...`.

**BE, tes integrasi:** butuh MySQL uji di Docker. Nyalakan sekali, lalu terapkan SQL (Task 1):

```bash
docker start praktiqu-mysql
cd /home/ahmad/projects/nextjs-appointment-praktiqu
eval "$(node -e 'const u=new URL(require("fs").readFileSync(".env.test.local","utf8").match(/DATABASE_URL="([^"]+)"/)[1]);console.log("DBU="+JSON.stringify(decodeURIComponent(u.username))+" DBP="+JSON.stringify(decodeURIComponent(u.password)))')"
docker exec -i -e MYSQL_PWD="$DBP" praktiqu-mysql mysql -u"$DBU" wordpress-praktiqu-test < prisma/manual/2026-12-08-paket-sesi.sql
```

`ALTER TABLE payment_orders` gagal dengan "Duplicate column" kalau SQL diterapkan dua kali. Itu aman diabaikan, karena semua `CREATE TABLE` memakai `IF NOT EXISTS`.

**BE, gerbang:** `npx tsc --noEmit` harus 0 error (baseline 0), dan `npm run openapi:check` harus up to date.

**FE:** worktree baru belum punya `vendor/` dan `.env`.

```bash
cd /home/ahmad/projects/praktiqu-fe/paket-sesi
test -f .env || cp ../main/.env .env
mkdir -p vendor
docker run --rm -v "$PWD/..":/pf -v "$PWD/../main/vendor":/pf/paket-sesi/vendor \
  -w /pf/paket-sesi php:8.4-cli php vendor/bin/phpunit --no-coverage [--filter ...]
for f in tests/js/*.test.mjs; do node "$f" >/dev/null || echo "GAGAL $f"; done
```

Baseline FE: 11 kegagalan yang sudah ada sebelumnya, karena file geo `.mmdb` tidak ada (NegaraPengunjung, GeoPerbarui, LandingLanguage). Kegagalan lain apa pun adalah buatan perubahan ini.

## File Map

**BE**
- Create:
  - `prisma/manual/2026-12-08-paket-sesi.sql`
  - `src/services/packages/errors.ts`
  - `src/services/packages/validation.ts`
  - `src/services/packages/pricing.ts`
  - `src/services/packages/service.ts`
  - `src/repositories/packages.repo.ts`
  - `src/app/api/v1/service-packages/route.ts`
  - `src/app/api/v1/service-packages/[id]/route.ts`
- Modify:
  - `prisma/schema.prisma` (5 model + `PaymentOrder.packagePurchaseId`)
  - `src/repositories/wp/services.repo.ts` (`findMappingsByIds`)
  - `scripts/generate-openapi.ts`
  - `docs/api/openapi.yaml` (regenerasi)
  - `tests/helpers/id-blocks.ts`
- Tests:
  - `tests/integration/packages/schema.test.ts`
  - `tests/unit/packages/validation.test.ts`
  - `tests/unit/packages/pricing.test.ts`
  - `tests/repositories/wp-mappings-by-ids.repo.test.ts`
  - `tests/services/packages.service.test.ts`
  - `tests/integration/packages/routes.test.ts`

**FE** (worktree `/home/ahmad/projects/praktiqu-fe/paket-sesi`)
- Create: `app/Http/Controllers/ServicePackageController.php`
- Modify:
  - `routes/web.php`
  - `app/Http/Controllers/DashboardController.php` (`doctorId` pada baris layanan)
  - `resources/views/dashboard.blade.php`
- Tests: `tests/Feature/PaketLayananTest.php`, `tests/js/paket-layanan.test.mjs`

---

## BAGIAN BE

### Task 1: SQL manual dan model Prisma

**Files:**
- Create: `prisma/manual/2026-12-08-paket-sesi.sql`
- Modify: `prisma/schema.prisma`, `tests/helpers/id-blocks.ts`
- Test: `tests/integration/packages/schema.test.ts`

**Interfaces:**
- Produces:
  - Model Prisma `ServicePackage`, `ServicePackageItem`, `PackagePurchase`, `PackagePurchaseItem`, `PackagePurchaseSession` (field di bawah)
  - `PaymentOrder.packagePurchaseId: string | null`
  - Klien Prisma: `prisma.servicePackage`, `prisma.servicePackageItem`, `prisma.packagePurchase`, …

- [ ] **Step 1: Daftarkan blok id untuk dua suite integrasi baru**

Di `tests/helpers/id-blocks.ts`, tambahkan dua baris terakhir di dalam `ID_BLOCKS`, tepat sebelum baris `];`:

```ts
  [9_420_000, 'integration/packages/schema.test.ts', 'service_packages, package_purchases (by doctorId)'],
  [9_430_000, 'integration/packages/routes.test.ts', 'kc_services (by name), kc_service_doctor_mapping, kc_doctor_clinic_mappings, service_packages (by doctorId), users (paket-test-*)'],
```

- [ ] **Step 2: Tulis tes yang gagal**

```ts
// tests/integration/packages/schema.test.ts
/**
 * Tabel paket sesi ada di DB uji dan cocok dengan model Prisma.
 *
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §1
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { assertTestDb } from '../../billing/fixtures';
import { idBlock } from '../../helpers/id-blocks';

const { BASE, END } = idBlock('integration/packages/schema.test.ts');
const D = BigInt(BASE + 1);
const C = BigInt(BASE + 2);

async function wipe() {
  assertTestDb();
  await prisma.packagePurchase.deleteMany({ where: { doctorId: { gte: BigInt(BASE), lt: BigInt(END) } } });
  await prisma.servicePackage.deleteMany({ where: { doctorId: { gte: BigInt(BASE), lt: BigInt(END) } } });
}

beforeAll(wipe);
afterAll(wipe);

describe('tabel paket sesi', () => {
  it('paket, isi, pembelian, item pembelian, dan sesi bisa ditulis dan dibaca', async () => {
    const pkg = await prisma.servicePackage.create({
      data: {
        doctorId: D, clinicId: C, name: 'Paket Uji', description: null, price: 1500000, priceUsd: null,
        validityDays: 90, createdBy: 'paket-test-super',
        items: { create: [{ mappingId: BigInt(BASE + 10), quantity: 3, sortOrder: 0 }] },
      },
      include: { items: true },
    });
    expect(pkg.isActive).toBe(true);
    expect(pkg.isPublic).toBe(true);
    expect(pkg.items).toHaveLength(1);

    const purchase = await prisma.packagePurchase.create({
      data: {
        packageId: pkg.id, patientId: BigInt(BASE + 20), doctorId: D, clinicId: C, status: 'pending_payment',
        packageName: pkg.name, price: 1500000, currency: 'IDR', validityDays: 90,
        scheduleTokenHash: 'a'.repeat(64),
        items: {
          create: [{
            mappingId: BigInt(BASE + 10), serviceId: BigInt(BASE + 11), serviceName: 'Konseling', durationMinutes: 60,
            quantity: 3, normalPrice: new Prisma.Decimal('425000'), allocatedAmount: new Prisma.Decimal('500000'),
            allocatedLast: new Prisma.Decimal('500000'), sortOrder: 0,
          }],
        },
      },
      include: { items: true },
    });
    const session = await prisma.packagePurchaseSession.create({
      data: { purchaseItemId: purchase.items[0].id, appointmentId: BigInt(BASE + 30), status: 'scheduled', amount: new Prisma.Decimal('500000'), origin: 'checkout' },
    });
    expect(session.resolvedAt).toBeNull();
  });

  it('payment_orders punya kolom packagePurchaseId', async () => {
    const cols = await prisma.$queryRawUnsafe<Array<{ COLUMN_NAME: string }>>(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payment_orders' AND COLUMN_NAME = 'packagePurchaseId'`,
    );
    expect(cols).toHaveLength(1);
  });

  it('paket yang sudah dibeli tidak bisa dihapus di level DB (RESTRICT)', async () => {
    const pkg = await prisma.servicePackage.findFirstOrThrow({ where: { doctorId: D } });
    await expect(prisma.servicePackage.delete({ where: { id: pkg.id } })).rejects.toThrow();
  });
});
```

Catatan untuk `wipe()`: hapus pembelian lebih dulu. Item dan sesi pembelian ikut terhapus lewat CASCADE, dan baru setelah itu paketnya bisa dihapus.

- [ ] **Step 3: Jalankan, pastikan gagal**

Run: `docker start praktiqu-mysql && npx vitest run tests/integration/packages/schema.test.ts`
Expected: FAIL. TypeScript/vitest melaporkan `prisma.servicePackage` undefined karena modelnya belum ada.

- [ ] **Step 4: Tulis SQL manual**

```sql
-- prisma/manual/2026-12-08-paket-sesi.sql
-- Paket sesi (spec docs/superpowers/specs/2026-12-08-paket-sesi-design.md §1).
-- Terapkan manual per lingkungan, SEBELUM backend yang membacanya live:
--   mysql -u <user> -p <database> < prisma/manual/2026-12-08-paket-sesi.sql
--
-- Ditulis tangan, bukan digenerate: DB ini juga menampung tabel wp_* milik KiviCare, dan
-- `prisma db push` akan mencoba menyelaraskannya dengan skema yang tidak menggambarkannya.
--
-- Nama kolom camelCase, sama seperti payment_orders dan service_type_clinics. Id paket dan
-- pembelian adalah cuid; id WordPress/KiviCare disimpan sebagai BIGINT UNSIGNED. Uang di
-- tabel pembelian disimpan DECIMAL(12,2) dalam mata uang pembelian (IDR atau USD).
--
-- ALTER TABLE payment_orders di akhir tidak idempoten di MySQL 8: menjalankan berkas ini
-- untuk kedua kalinya gagal di baris itu dengan "Duplicate column", dan itu aman.

CREATE TABLE IF NOT EXISTS `service_packages` (
  `id`           varchar(191)    NOT NULL,
  `doctorId`     bigint unsigned NOT NULL,
  `clinicId`     bigint unsigned NOT NULL,
  `name`         varchar(150)    NOT NULL,
  `description`  text            NULL,
  `price`        int             NOT NULL,
  `priceUsd`     decimal(10,2)   NULL,
  `validityDays` int             NULL,
  `isActive`     tinyint(1)      NOT NULL DEFAULT 1,
  `isPublic`     tinyint(1)      NOT NULL DEFAULT 1,
  `createdBy`    varchar(191)    NOT NULL,
  `createdAt`    datetime(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt`    datetime(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `service_packages_doctorId_clinicId_idx` (`doctorId`, `clinicId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `service_package_items` (
  `id`        varchar(191)    NOT NULL,
  `packageId` varchar(191)    NOT NULL,
  `mappingId` bigint unsigned NOT NULL,
  `quantity`  int             NOT NULL,
  `sortOrder` int             NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `service_package_items_packageId_mappingId_key` (`packageId`, `mappingId`),
  CONSTRAINT `service_package_items_packageId_fkey` FOREIGN KEY (`packageId`)
    REFERENCES `service_packages` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `package_purchases` (
  `id`                varchar(191)    NOT NULL,
  `packageId`         varchar(191)    NOT NULL,
  `patientId`         bigint unsigned NOT NULL,
  `doctorId`          bigint unsigned NOT NULL,
  `clinicId`          bigint unsigned NOT NULL,
  `status`            varchar(20)     NOT NULL,
  `packageName`       varchar(150)    NOT NULL,
  `price`             int             NOT NULL,
  `priceUsd`          decimal(10,2)   NULL,
  `currency`          varchar(3)      NOT NULL DEFAULT 'IDR',
  `validityDays`      int             NULL,
  `purchasedAt`       datetime(3)     NULL,
  `expiresAt`         datetime(3)     NULL,
  `cancelledAt`       datetime(3)     NULL,
  `cancelReason`      varchar(40)     NULL,
  `scheduleTokenHash` char(64)        NOT NULL,
  `refundAmount`      decimal(12,2)   NULL,
  `createdAt`         datetime(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt`         datetime(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `package_purchases_scheduleTokenHash_key` (`scheduleTokenHash`),
  KEY `package_purchases_packageId_idx` (`packageId`),
  KEY `package_purchases_patientId_idx` (`patientId`),
  KEY `package_purchases_doctorId_status_idx` (`doctorId`, `status`),
  KEY `package_purchases_status_expiresAt_idx` (`status`, `expiresAt`),
  CONSTRAINT `package_purchases_packageId_fkey` FOREIGN KEY (`packageId`)
    REFERENCES `service_packages` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `package_purchase_items` (
  `id`              varchar(191)    NOT NULL,
  `purchaseId`      varchar(191)    NOT NULL,
  `mappingId`       bigint unsigned NOT NULL,
  `serviceId`       bigint unsigned NOT NULL,
  `serviceName`     varchar(255)    NOT NULL,
  `durationMinutes` int             NOT NULL,
  `quantity`        int             NOT NULL,
  `normalPrice`     decimal(12,2)   NOT NULL,
  `allocatedAmount` decimal(12,2)   NOT NULL,
  `allocatedLast`   decimal(12,2)   NOT NULL,
  `sortOrder`       int             NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  KEY `package_purchase_items_purchaseId_idx` (`purchaseId`),
  CONSTRAINT `package_purchase_items_purchaseId_fkey` FOREIGN KEY (`purchaseId`)
    REFERENCES `package_purchases` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `package_purchase_sessions` (
  `id`             varchar(191)    NOT NULL,
  `purchaseItemId` varchar(191)    NOT NULL,
  `appointmentId`  bigint unsigned NOT NULL,
  `status`         varchar(20)     NOT NULL,
  `amount`         decimal(12,2)   NOT NULL,
  `origin`         varchar(20)     NOT NULL,
  `resolvedAt`     datetime(3)     NULL,
  `createdAt`      datetime(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `package_purchase_sessions_appointmentId_key` (`appointmentId`),
  KEY `package_purchase_sessions_purchaseItemId_status_idx` (`purchaseItemId`, `status`),
  CONSTRAINT `package_purchase_sessions_purchaseItemId_fkey` FOREIGN KEY (`purchaseItemId`)
    REFERENCES `package_purchase_items` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE `payment_orders`
  ADD COLUMN `packagePurchaseId` varchar(191) NULL,
  ADD KEY `payment_orders_packagePurchaseId_idx` (`packagePurchaseId`);
```

- [ ] **Step 5: Tambah model Prisma**

Di `prisma/schema.prisma`:

(a) Di `model PaymentOrder`, tambahkan setelah baris `encounterId    String? // legacy wp_kc_patient_encounters.id, stored as string`:

```prisma
  packagePurchaseId String? // package_purchases.id — paket sesi (spec 2026-12-08)
```

dan di blok indeksnya, setelah `@@index([billId])`:

```prisma
  @@index([packagePurchaseId])
```

(b) Tambahkan di akhir berkas:

```prisma
// ============================================
// PAKET SESI (spec 2026-12-08) — tabel dari prisma/manual/2026-12-08-paket-sesi.sql
// ============================================

model ServicePackage {
  id           String   @id @default(cuid())
  doctorId     BigInt   @db.UnsignedBigInt
  clinicId     BigInt   @db.UnsignedBigInt
  name         String   @db.VarChar(150)
  description  String?  @db.Text
  price        Int
  priceUsd     Decimal? @db.Decimal(10, 2)
  validityDays Int?
  isActive     Boolean  @default(true)
  isPublic     Boolean  @default(true)
  createdBy    String
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt

  items     ServicePackageItem[]
  purchases PackagePurchase[]

  @@index([doctorId, clinicId])
  @@map("service_packages")
}

model ServicePackageItem {
  id        String @id @default(cuid())
  packageId String
  mappingId BigInt @db.UnsignedBigInt
  quantity  Int
  sortOrder Int    @default(0)

  package ServicePackage @relation(fields: [packageId], references: [id], onDelete: Cascade)

  @@unique([packageId, mappingId])
  @@map("service_package_items")
}

model PackagePurchase {
  id                String    @id @default(cuid())
  packageId         String
  patientId         BigInt    @db.UnsignedBigInt
  doctorId          BigInt    @db.UnsignedBigInt
  clinicId          BigInt    @db.UnsignedBigInt
  status            String    @db.VarChar(20)
  packageName       String    @db.VarChar(150)
  price             Int
  priceUsd          Decimal?  @db.Decimal(10, 2)
  currency          String    @default("IDR") @db.VarChar(3)
  validityDays      Int?
  purchasedAt       DateTime?
  expiresAt         DateTime?
  cancelledAt       DateTime?
  cancelReason      String?   @db.VarChar(40)
  scheduleTokenHash String    @unique @db.Char(64)
  refundAmount      Decimal?  @db.Decimal(12, 2)
  createdAt         DateTime  @default(now())
  updatedAt         DateTime  @updatedAt

  package ServicePackage        @relation(fields: [packageId], references: [id], onDelete: Restrict)
  items   PackagePurchaseItem[]

  @@index([packageId])
  @@index([patientId])
  @@index([doctorId, status])
  @@index([status, expiresAt])
  @@map("package_purchases")
}

model PackagePurchaseItem {
  id              String  @id @default(cuid())
  purchaseId      String
  mappingId       BigInt  @db.UnsignedBigInt
  serviceId       BigInt  @db.UnsignedBigInt
  serviceName     String  @db.VarChar(255)
  durationMinutes Int
  quantity        Int
  normalPrice     Decimal @db.Decimal(12, 2)
  allocatedAmount Decimal @db.Decimal(12, 2)
  allocatedLast   Decimal @db.Decimal(12, 2)
  sortOrder       Int     @default(0)

  purchase PackagePurchase          @relation(fields: [purchaseId], references: [id], onDelete: Cascade)
  sessions PackagePurchaseSession[]

  @@index([purchaseId])
  @@map("package_purchase_items")
}

model PackagePurchaseSession {
  id             String    @id @default(cuid())
  purchaseItemId String
  appointmentId  BigInt    @unique @db.UnsignedBigInt
  status         String    @db.VarChar(20)
  amount         Decimal   @db.Decimal(12, 2)
  origin         String    @db.VarChar(20)
  resolvedAt     DateTime?
  createdAt      DateTime  @default(now())

  purchaseItem PackagePurchaseItem @relation(fields: [purchaseItemId], references: [id], onDelete: Cascade)

  @@index([purchaseItemId, status])
  @@map("package_purchase_sessions")
}
```

- [ ] **Step 6: Generate klien dan terapkan SQL ke DB uji**

```bash
cd /home/ahmad/projects/nextjs-appointment-praktiqu
npx prisma validate && npx prisma generate
```

Lalu jalankan blok "BE, tes integrasi" di atas untuk menerapkan SQL ke `wordpress-praktiqu-test`.
Expected: `prisma validate` → "The schema … is valid", `generate` sukses, dan `mysql` keluar tanpa error.

Catatan: `prisma generate` menulis ulang klien di `node_modules` yang dipakai bersama worktree lain (memori `shared-node-modules-prisma-client`). Itu wajar; jangan dikembalikan.

- [ ] **Step 7: Jalankan tes, pastikan lolos, dan tsc bersih**

Run: `npx vitest run tests/integration/packages/schema.test.ts tests/unit/test-id-blocks.test.ts && npx tsc --noEmit`
Expected: PASS (3 tes skema + tes registri blok id), dan tsc 0 error.

- [ ] **Step 8: Commit**

```bash
git add prisma/manual/2026-12-08-paket-sesi.sql prisma/schema.prisma tests/helpers/id-blocks.ts tests/integration/packages/schema.test.ts
git commit -m "feat(paket-sesi): tabel paket sesi (SQL manual) dan model Prisma

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Validasi permintaan paket

**Files:**
- Create: `src/services/packages/validation.ts`
- Test: `tests/unit/packages/validation.test.ts`

**Interfaces:**
- Consumes: `descriptionSchema`, `toFieldErrors` dari `@/services/service-catalog/validation`
- Produces:
  - Konstanta: `PACKAGE_MAX_ITEMS = 10`, `PACKAGE_MAX_ITEM_QUANTITY = 20`, `PACKAGE_MAX_SESSIONS = 20`, `PACKAGE_MAX_VALIDITY_DAYS = 730`
  - Skema: `createPackageSchema`, `updatePackageSchema`, `listPackagesQuerySchema`, `packageIdSchema`
  - Tipe: `CreatePackageInput`, `UpdatePackageInput`, `ListPackagesQuery`, `PackageItemInput = { mappingId: number; quantity: number }`
  - Skema respons (untuk OpenAPI): `packageItemViewSchema`, `packageViewSchema`, `packageListResponseSchema`, `deletePackageResponseSchema`

- [ ] **Step 1: Tulis tes yang gagal**

```ts
// tests/unit/packages/validation.test.ts
/**
 * Bentuk permintaan /api/v1/service-packages.
 *
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §2
 */
import { describe, expect, it } from 'vitest';
import {
  createPackageSchema,
  updatePackageSchema,
  listPackagesQuerySchema,
  packageIdSchema,
} from '@/services/packages/validation';
import { toFieldErrors } from '@/services/service-catalog/validation';

const valid = {
  name: 'Paket Terapi 4 Sesi',
  doctorId: 34,
  items: [{ mappingId: 501, quantity: 1 }, { mappingId: 502, quantity: 3 }],
  price: 1500000,
};

const errorsOf = (schema: typeof createPackageSchema | typeof updatePackageSchema, input: unknown) => {
  const r = schema.safeParse(input);
  expect(r.success).toBe(false);
  return toFieldErrors((r as { error: import('zod').ZodError }).error);
};

describe('createPackageSchema', () => {
  it('menerima paket sah dan mengisi bawaan', () => {
    const r = createPackageSchema.parse(valid);
    expect(r).toMatchObject({ isActive: true, isPublic: true, name: 'Paket Terapi 4 Sesi' });
    expect(r.validityDays).toBeUndefined();
  });

  it('merapatkan spasi di nama', () => {
    expect(createPackageSchema.parse({ ...valid, name: '  Paket   Terapi  ' }).name).toBe('Paket Terapi');
  });

  it('nama terlalu pendek ditolak dengan pesan Indonesia', () => {
    expect(errorsOf(createPackageSchema, { ...valid, name: 'P' })).toEqual({ name: ['Nama paket 2–150 karakter'] });
  });

  it('tanpa item ditolak', () => {
    expect(errorsOf(createPackageSchema, { ...valid, items: [] })).toEqual({ items: ['Paket harus berisi minimal satu layanan'] });
  });

  it('lebih dari 10 item ditolak', () => {
    const items = Array.from({ length: 11 }, (_, i) => ({ mappingId: 600 + i, quantity: 1 }));
    expect(errorsOf(createPackageSchema, { ...valid, items })).toEqual({ items: ['Paket berisi paling banyak 10 layanan'] });
  });

  it('jumlah sesi per item 1–20', () => {
    expect(errorsOf(createPackageSchema, { ...valid, items: [{ mappingId: 501, quantity: 0 }] })).toEqual({
      'items.0.quantity': ['Jumlah sesi per layanan 1–20'],
    });
  });

  it('total sesi lebih dari 20 ditolak', () => {
    const items = [{ mappingId: 501, quantity: 15 }, { mappingId: 502, quantity: 6 }];
    expect(errorsOf(createPackageSchema, { ...valid, items })).toEqual({ items: ['Total sesi dalam satu paket paling banyak 20'] });
  });

  it('layanan yang sama dua kali ditolak', () => {
    const items = [{ mappingId: 501, quantity: 1 }, { mappingId: 501, quantity: 2 }];
    expect(errorsOf(createPackageSchema, { ...valid, items })).toEqual({
      'items.1.mappingId': ['Layanan ini sudah ada di paket. Naikkan jumlah sesinya saja'],
    });
  });

  it('harga wajib, dan price atau priceUsd — bukan keduanya', () => {
    const { price: _p, ...tanpaHarga } = valid;
    expect(errorsOf(createPackageSchema, tanpaHarga)).toEqual({ price: ['Harga paket wajib diisi'] });
    expect(errorsOf(createPackageSchema, { ...valid, priceUsd: '90.00' })).toEqual({
      priceUsd: ['Kirim harga rupiah atau harga dolar, bukan keduanya'],
    });
  });

  it('priceUsd berformat polos', () => {
    const { price: _p, ...tanpaHarga } = valid;
    expect(createPackageSchema.parse({ ...tanpaHarga, priceUsd: '90.5' }).priceUsd).toBe('90.5');
    expect(errorsOf(createPackageSchema, { ...tanpaHarga, priceUsd: '1e3' })).toEqual({
      priceUsd: ['Harga dolar maksimal 2 angka di belakang koma, mis. 90 atau 90.50'],
    });
  });

  it('masa berlaku 1–730 hari atau null', () => {
    expect(createPackageSchema.parse({ ...valid, validityDays: null }).validityDays).toBeNull();
    expect(createPackageSchema.parse({ ...valid, validityDays: 90 }).validityDays).toBe(90);
    expect(errorsOf(createPackageSchema, { ...valid, validityDays: 731 })).toEqual({ validityDays: ['Masa berlaku 1–730 hari'] });
  });

  it('keterangan memakai aturan keterangan program', () => {
    const kata = Array.from({ length: 201 }, () => 'kata').join(' ');
    expect(errorsOf(createPackageSchema, { ...valid, description: kata })).toEqual({
      description: ['Keterangan program maksimal 200 kata'],
    });
  });

  it('kunci yang tidak dikenal dibuang', () => {
    expect(createPackageSchema.parse({ ...valid, maxClients: 3 })).not.toHaveProperty('maxClients');
  });
});

describe('updatePackageSchema', () => {
  it('semua opsional, tapi minimal satu field', () => {
    expect(updatePackageSchema.safeParse({ isActive: false }).success).toBe(true);
    expect(updatePackageSchema.safeParse({}).success).toBe(false);
  });

  it('doctorId dan clinicId tidak bisa diubah (dibuang)', () => {
    const r = updatePackageSchema.parse({ name: 'Baru', doctorId: 9, clinicId: 9 });
    expect(r).toEqual({ name: 'Baru' });
  });

  it('price dan priceUsd sekaligus ditolak', () => {
    expect(errorsOf(updatePackageSchema, { price: 1, priceUsd: '1.00' })).toEqual({
      priceUsd: ['Kirim harga rupiah atau harga dolar, bukan keduanya'],
    });
  });
});

describe('listPackagesQuerySchema dan packageIdSchema', () => {
  it('membaca angka dari query string dan includeInactive literal', () => {
    expect(listPackagesQuerySchema.parse({ clinicId: '4', doctorId: '34', includeInactive: 'false' })).toEqual({
      clinicId: 4, doctorId: 34, includeInactive: false,
    });
  });

  it('id paket hanya huruf kecil dan angka', () => {
    expect(packageIdSchema.safeParse('ckx1a2b3c4d5e6f7g8h9i0j1').success).toBe(true);
    expect(packageIdSchema.safeParse('../etc').success).toBe(false);
  });
});
```

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `npx vitest run tests/unit/packages/validation.test.ts`
Expected: FAIL, `Failed to resolve import "@/services/packages/validation"`.

- [ ] **Step 3: Implementasi**

```ts
// src/services/packages/validation.ts
/**
 * Bentuk permintaan dan jawaban /api/v1/service-packages.
 *
 * Pesan berbahasa Indonesia karena FE meneruskannya apa adanya ke psikolog dan admin.
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §2
 */
import { z } from 'zod';
import { descriptionSchema } from '@/services/service-catalog/validation';

export const PACKAGE_MAX_ITEMS = 10;
export const PACKAGE_MAX_ITEM_QUANTITY = 20;
export const PACKAGE_MAX_SESSIONS = 20;
export const PACKAGE_MAX_VALIDITY_DAYS = 730;

const idSchema = z.number().int().positive();

const nameSchema = z
  .string()
  .transform((v) => v.replace(/\s+/g, ' ').trim())
  .pipe(z.string().min(2, 'Nama paket 2–150 karakter').max(150, 'Nama paket 2–150 karakter'));

const priceSchema = z
  .number()
  .int('Harga paket harus bilangan bulat (Rp)')
  .min(0, 'Harga paket tidak boleh negatif');

/** Sama dengan harga dolar layanan: string desimal polos, supaya 55.10 tidak pulang sebagai 55.1. */
const priceUsdSchema = z
  .string()
  .trim()
  .regex(/^\d{1,6}(\.\d{1,2})?$/, 'Harga dolar maksimal 2 angka di belakang koma, mis. 90 atau 90.50')
  .refine((v) => Number(v) <= 100_000, 'Harga dolar 0–100000');

const validitySchema = z
  .number()
  .int('Masa berlaku 1–730 hari')
  .min(1, 'Masa berlaku 1–730 hari')
  .max(PACKAGE_MAX_VALIDITY_DAYS, 'Masa berlaku 1–730 hari')
  .nullable();

const itemSchema = z.object({
  mappingId: idSchema,
  quantity: z
    .number()
    .int('Jumlah sesi per layanan 1–20')
    .min(1, 'Jumlah sesi per layanan 1–20')
    .max(PACKAGE_MAX_ITEM_QUANTITY, 'Jumlah sesi per layanan 1–20'),
});

const itemsSchema = z
  .array(itemSchema)
  .min(1, 'Paket harus berisi minimal satu layanan')
  .max(PACKAGE_MAX_ITEMS, 'Paket berisi paling banyak 10 layanan')
  .superRefine((items, ctx) => {
    const seen = new Set<number>();
    items.forEach((it, i) => {
      if (seen.has(it.mappingId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [i, 'mappingId'],
          message: 'Layanan ini sudah ada di paket. Naikkan jumlah sesinya saja',
        });
      }
      seen.add(it.mappingId);
    });
    const total = items.reduce((s, it) => s + it.quantity, 0);
    if (total > PACKAGE_MAX_SESSIONS) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Total sesi dalam satu paket paling banyak 20' });
    }
  });

/**
 * Rupiah ATAU dolar, tepat satu: menerima keduanya berarti menebak mana yang menang,
 * dan tebakan itu menjadi harga yang dibayar klien.
 */
function onePrice(required: boolean) {
  return (v: { price?: number; priceUsd?: string }, ctx: z.RefinementCtx) => {
    if (v.price !== undefined && v.priceUsd !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['priceUsd'],
        message: 'Kirim harga rupiah atau harga dolar, bukan keduanya',
      });
    }
    if (required && v.price === undefined && v.priceUsd === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['price'], message: 'Harga paket wajib diisi' });
    }
  };
}

/**
 * `doctorId`: wajib untuk admin dan super admin, diabaikan untuk psikolog (dirinya sendiri).
 * `clinicId`: wajib untuk super admin, diabaikan untuk admin klinik (kliniknya sendiri), dan
 * untuk psikolog hanya kalau ia praktik di beberapa klinik. Lihat `resolveCreateTarget`.
 */
export const createPackageSchema = z
  .object({
    name: nameSchema,
    doctorId: idSchema.optional(),
    clinicId: idSchema.optional(),
    items: itemsSchema,
    price: priceSchema.optional(),
    priceUsd: priceUsdSchema.optional(),
    validityDays: validitySchema.optional(),
    description: descriptionSchema.optional(),
    isActive: z.boolean().default(true),
    isPublic: z.boolean().default(true),
  })
  .superRefine(onePrice(true));

/** Psikolog dan klinik paket tidak bisa dipindah: hapus lalu buat paket baru. */
export const updatePackageSchema = z
  .object({
    name: nameSchema.optional(),
    items: itemsSchema.optional(),
    price: priceSchema.optional(),
    priceUsd: priceUsdSchema.optional(),
    validityDays: validitySchema.optional(),
    description: descriptionSchema.optional(),
    isActive: z.boolean().optional(),
    isPublic: z.boolean().optional(),
  })
  .superRefine(onePrice(false))
  .refine((v) => Object.keys(v).length > 0, { message: 'Minimal satu field harus dikirim' });

/** `includeInactive` dibaca sebagai string literal: `z.coerce.boolean()` mengubah 'false' jadi true. */
export const listPackagesQuerySchema = z.object({
  clinicId: z.coerce.number().int().positive().optional(),
  doctorId: z.coerce.number().int().positive().optional(),
  includeInactive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});

/** cuid: huruf kecil dan angka. Segmen lain menjadi 400 sebelum sampai ke kueri. */
export const packageIdSchema = z.string().regex(/^[a-z0-9]{10,40}$/);

export type CreatePackageInput = z.infer<typeof createPackageSchema>;
export type UpdatePackageInput = z.infer<typeof updatePackageSchema>;
export type ListPackagesQuery = z.infer<typeof listPackagesQuerySchema>;
export type PackageItemInput = z.infer<typeof itemSchema>;

/* ------------------------------------------------------------------ */
/* Jawaban — dibaca scripts/generate-openapi.ts                        */
/* ------------------------------------------------------------------ */

export const packageItemViewSchema = z.object({
  id: z.string(),
  mappingId: z.number().int(),
  serviceId: z.number().int().nullable(),
  name: z.string(),
  durationMinutes: z.number().int().nullable(),
  quantity: z.number().int(),
  price: z.number().nullable().describe('Harga normal per sesi (rupiah, dari mapping)'),
  priceUsd: z.string().nullable(),
  available: z.boolean().describe('false kalau layanannya kini nonaktif, dihapus, atau pindah psikolog/klinik'),
});

export const packageViewSchema = z.object({
  id: z.string(),
  doctorId: z.number().int(),
  clinicId: z.number().int(),
  name: z.string(),
  description: z.string().nullable(),
  price: z.number().int().describe('Harga paket dalam rupiah (diturunkan dari priceUsd kalau ada)'),
  priceUsd: z.string().nullable(),
  normalPrice: z.number().int().describe('Σ harga normal × jumlah sesi, rupiah'),
  normalPriceUsd: z.string().nullable().describe('Hanya kalau semua layanan di paket berharga dolar'),
  savings: z.number().int().describe('normalPrice − price, minimal 0'),
  savingsUsd: z.string().nullable(),
  validityDays: z.number().int().nullable(),
  isActive: z.boolean(),
  isPublic: z.boolean(),
  hasPurchases: z.boolean(),
  totalSessions: z.number().int(),
  items: z.array(packageItemViewSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const packageListResponseSchema = z.object({ packages: z.array(packageViewSchema) });
export const deletePackageResponseSchema = z.object({ ok: z.literal(true) });
```

- [ ] **Step 4: Jalankan, pastikan lolos**

Run: `npx vitest run tests/unit/packages/validation.test.ts`
Expected: PASS. Kalau ada pesan yang tidak cocok persis, sesuaikan **kodenya** dengan teks di tes, karena tes inilah kontraknya.

- [ ] **Step 5: Commit**

```bash
git add src/services/packages/validation.ts tests/unit/packages/validation.test.ts
git commit -m "feat(paket-sesi): validasi permintaan paket

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Galat dan harga paket

**Files:**
- Create: `src/services/packages/errors.ts`, `src/services/packages/pricing.ts`
- Test: `tests/unit/packages/pricing.test.ts`

**Interfaces:**
- Consumes: `parseUsdInput`, `idrFromUsd`, `formatUsd` dari `@/repositories/wp/usd-price-marker`; tipe `ClinicPaymentSettings` dari `@/services/payments/intl-pricing`
- Produces:
  - `PackageError` = `{ _tag: 'validation'; errors: Record<string, string[]> }` | `{ _tag: 'not_found' }` | `{ _tag: 'forbidden'; code: string; message: string }` | `{ _tag: 'bad_request'; code: string; message: string }` | `{ _tag: 'unprocessable'; code: string; message: string; field?: string }` | `{ _tag: 'conflict'; code: string; message: string }`
  - `isPackageError(e: unknown): e is PackageError`
  - `chargesToIdr(raw: string | null): number | null`
  - `type PricedItem = { quantity: number; price: number | null; priceUsd: string | null }`
  - `normalPriceIdr(items: PricedItem[]): number`
  - `normalPriceUsd(items: PricedItem[]): string | null`
  - `savingsIdr(packagePrice: number, normal: number): number`
  - `savingsUsd(packageUsd: string | null, normalUsd: string | null): string | null`
  - `packagePriceWrite(input: { price?: number; priceUsd?: string }, settings: ClinicPaymentSettings): { price: number; priceUsd: Prisma.Decimal | null }`

- [ ] **Step 1: Tulis tes yang gagal**

```ts
// tests/unit/packages/pricing.test.ts
/**
 * Harga normal, hemat, dan penulisan harga paket (rupiah atau dolar).
 *
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §2
 */
import { describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import {
  chargesToIdr,
  normalPriceIdr,
  normalPriceUsd,
  packagePriceWrite,
  savingsIdr,
  savingsUsd,
} from '@/services/packages/pricing';
import { isPackageError } from '@/services/packages/errors';
import { notInternational, type ClinicPaymentSettings } from '@/services/payments/intl-pricing';

const intl = (rate: string | null): ClinicPaymentSettings => ({
  clinicId: 44,
  international: true,
  methods: rate === null ? ['xendit'] : ['xendit', 'paypal', 'card'],
  rate: rate === null ? null : new Prisma.Decimal(rate),
  markupPercent: new Prisma.Decimal('10'),
  fixedFeeIdr: new Prisma.Decimal('0'),
  source: { fxRate: rate === null ? null : 'clinic', markupPercent: 'clinic', fixedFeeIdr: 'default' },
  problems: [],
});

describe('chargesToIdr', () => {
  it.each([
    ['425000', 425000],
    [' 300000 ', 300000],
    ['0', 0],
    ['', null],
    ['Rp 250.000', null],
    [null, null],
  ])('%s → %s', (raw, want) => {
    expect(chargesToIdr(raw as string | null)).toBe(want);
  });
});

describe('harga normal dan hemat', () => {
  const items = [
    { quantity: 1, price: 300000, priceUsd: '18.00' },
    { quantity: 3, price: 425000, priceUsd: '25.50' },
  ];

  it('rupiah: Σ harga × jumlah', () => {
    expect(normalPriceIdr(items)).toBe(1575000);
  });

  it('rupiah: harga kosong dihitung 0', () => {
    expect(normalPriceIdr([{ quantity: 2, price: null, priceUsd: null }])).toBe(0);
  });

  it('dolar: hanya kalau semua item berharga dolar', () => {
    expect(normalPriceUsd(items)).toBe('94.50');
    expect(normalPriceUsd([...items, { quantity: 1, price: 1, priceUsd: null }])).toBeNull();
  });

  it('hemat tidak pernah negatif', () => {
    expect(savingsIdr(1500000, 1575000)).toBe(75000);
    expect(savingsIdr(2000000, 1575000)).toBe(0);
    expect(savingsUsd('90.00', '94.50')).toBe('4.50');
    expect(savingsUsd('99.00', '94.50')).toBe('0.00');
    expect(savingsUsd(null, '94.50')).toBeNull();
    expect(savingsUsd('90.00', null)).toBeNull();
  });
});

describe('packagePriceWrite', () => {
  it('rupiah disimpan apa adanya tanpa dolar', () => {
    expect(packagePriceWrite({ price: 1500000 }, notInternational(4))).toEqual({ price: 1500000, priceUsd: null });
  });

  it('dolar di klinik internasional berkurs: rupiah diturunkan dari kurs', () => {
    const r = packagePriceWrite({ priceUsd: '90.00' }, intl('16500'));
    expect(r.price).toBe(1485000);
    expect(r.priceUsd?.toFixed(2)).toBe('90.00');
  });

  it('dolar di klinik bukan internasional ditolak', () => {
    try {
      packagePriceWrite({ priceUsd: '90.00' }, notInternational(4));
      throw new Error('tidak menolak');
    } catch (e) {
      expect(isPackageError(e)).toBe(true);
      expect(e).toMatchObject({ _tag: 'unprocessable', code: 'usd_price_not_allowed', field: 'priceUsd' });
    }
  });

  it('dolar di klinik internasional tanpa kurs ditolak', () => {
    expect(() => packagePriceWrite({ priceUsd: '90.00' }, intl(null))).toThrow();
    try {
      packagePriceWrite({ priceUsd: '90.00' }, intl(null));
    } catch (e) {
      expect(e).toMatchObject({ _tag: 'unprocessable', code: 'fx_rate_required' });
    }
  });
});
```

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `npx vitest run tests/unit/packages/pricing.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implementasi**

```ts
// src/services/packages/errors.ts
/**
 * Galat bisnis paket sesi. Rute yang menerjemahkannya ke HTTP; service melemparnya sebagai
 * objek biasa, sama seperti `ServiceCatalogError` di katalog layanan.
 */
export type PackageError =
  | { _tag: 'validation'; errors: Record<string, string[]> }
  | { _tag: 'not_found' }
  | { _tag: 'forbidden'; code: string; message: string }
  | { _tag: 'bad_request'; code: string; message: string }
  | { _tag: 'unprocessable'; code: string; message: string; field?: string }
  | { _tag: 'conflict'; code: string; message: string };

export function isPackageError(err: unknown): err is PackageError {
  return typeof err === 'object' && err !== null && '_tag' in err;
}
```

```ts
// src/services/packages/pricing.ts
/**
 * Harga paket: harga normal isinya, hematnya, dan penulisan harga rupiah/dolar.
 *
 * Murni (tanpa I/O). Aturan dolar sama dengan `priceWrite` di service-catalog/service.ts:
 * dolar hanya untuk klinik internasional berkurs, dan rupiahnya diturunkan dari kurs.
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §2
 */
import { Prisma } from '@prisma/client';
import { formatUsd, idrFromUsd, parseUsdInput } from '@/repositories/wp/usd-price-marker';
import type { ClinicPaymentSettings } from '@/services/payments/intl-pricing';
import type { PackageError } from './errors';

/**
 * `charges` mapping KiviCare adalah varchar bebas: "Rp 250.000" atau "-" ada di produksi.
 * Yang bukan angka bulat polos dibaca sebagai "tidak ada harga", bukan NaN.
 */
export function chargesToIdr(raw: string | null): number | null {
  if (raw === null) return null;
  const t = raw.trim();
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  return Math.round(Number(t));
}

export type PricedItem = { quantity: number; price: number | null; priceUsd: string | null };

export function normalPriceIdr(items: PricedItem[]): number {
  return items.reduce((sum, it) => sum + it.quantity * (it.price ?? 0), 0);
}

/** Null kalau ada item tanpa harga dolar: menjumlah sebagian akan menampilkan angka yang salah. */
export function normalPriceUsd(items: PricedItem[]): string | null {
  if (items.length === 0 || items.some((it) => it.priceUsd === null)) return null;
  const total = items.reduce(
    (sum, it) => sum.add(new Prisma.Decimal(it.priceUsd!).mul(it.quantity)),
    new Prisma.Decimal(0),
  );
  return formatUsd(total);
}

export function savingsIdr(packagePrice: number, normal: number): number {
  return Math.max(0, normal - packagePrice);
}

export function savingsUsd(packageUsd: string | null, normalUsd: string | null): string | null {
  if (packageUsd === null || normalUsd === null) return null;
  const diff = new Prisma.Decimal(normalUsd).sub(new Prisma.Decimal(packageUsd));
  return formatUsd(diff.isNegative() ? new Prisma.Decimal(0) : diff);
}

/**
 * Rupiah, atau dolar untuk klinik internasional berkurs. Selain itu ditolak: menyimpan
 * angka 90 sebagai Rp 90 adalah kesalahan yang baru ketahuan saat ada yang membayar.
 */
export function packagePriceWrite(
  input: { price?: number; priceUsd?: string },
  settings: ClinicPaymentSettings,
): { price: number; priceUsd: Prisma.Decimal | null } {
  if (input.priceUsd !== undefined) {
    if (!settings.international) {
      throw {
        _tag: 'unprocessable',
        code: 'usd_price_not_allowed',
        field: 'priceUsd',
        message: 'Klinik ini bukan klinik internasional, jadi harga paketnya dalam rupiah',
      } satisfies PackageError;
    }
    if (settings.rate === null) {
      throw {
        _tag: 'unprocessable',
        code: 'fx_rate_required',
        field: 'priceUsd',
        message: 'Klinik ini belum punya kurs yang bisa dipakai, jadi harga dolar belum bisa disimpan',
      } satisfies PackageError;
    }
    const usd = parseUsdInput(input.priceUsd)!;
    return { price: idrFromUsd(usd, settings.rate), priceUsd: usd };
  }
  return { price: input.price ?? 0, priceUsd: null };
}
```

- [ ] **Step 4: Jalankan, pastikan lolos**

Run: `npx vitest run tests/unit/packages/pricing.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/services/packages/errors.ts src/services/packages/pricing.ts tests/unit/packages/pricing.test.ts
git commit -m "feat(paket-sesi): harga normal, hemat, dan penulisan harga paket

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Repository dan service paket

**Files:**
- Create: `src/repositories/packages.repo.ts`, `src/services/packages/service.ts`
- Modify: `src/repositories/wp/services.repo.ts`
- Test: `tests/repositories/wp-mappings-by-ids.repo.test.ts`, `tests/services/packages.service.test.ts`

**Interfaces:**
- Consumes: Task 1–3; `ServiceScope` dan `canEdit` dari `@/services/service-catalog/scope`; `resolveOwnCreateTarget` dari `@/services/service-catalog/own-create`; `doctorsMappedToClinic` dari `@/repositories/wp/services.write`; `resolveClinicPayment` dari `@/services/payments/clinic-payment.service`; `audit` dari `@/lib/logging`
- Produces:
  - `findMappingsByIds(ids: bigint[]): Promise<ClinicServiceRow[]>` di services.repo
  - Repo:
    - `type PackageRow` (`ServicePackage` + `items: ServicePackageItem[]` + `_count: { purchases: number }`)
    - `listPackageRows(where)`, `findPackageRow(id)`
    - `insertPackage(data, items)`, `savePackage(id, patch, items?)`, `removePackage(id)`
  - Service:
    - `type PackageView`, `type PackageItemView` (bentuk = `packageViewSchema`)
    - `listPackages(query, scope)` → `{ packages: PackageView[] }`
    - `getPackage(id, scope)` → `PackageView | null`
    - `resolveCreateTarget(role, scope, input)` → `{ target: { doctorId: bigint; clinicId: bigint } } | { error: PackageError }`
    - `createPackage(input, target, actorId)` → `PackageView`
    - `updatePackage(id, input, scope, actorId)` → `PackageView`
    - `deletePackage(id, scope, actorId)` → `void`

- [ ] **Step 1: Tulis tes `findMappingsByIds` yang gagal**

```ts
// tests/repositories/wp-mappings-by-ids.repo.test.ts
/**
 * Beberapa mapping sekaligus, dalam dua kueri, bukan satu per item paket.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  kcServiceDoctorMapping: { findMany: vi.fn() },
  kcService: { findMany: vi.fn() },
}));
vi.mock('@/lib/db', () => ({ prisma: db }));

import { findMappingsByIds } from '@/repositories/wp/services.repo';

const mapping = (over: Record<string, unknown> = {}) => ({
  id: 501n, serviceId: 101n, doctorId: 34n, clinicId: 4n, charges: '425000', duration: 60,
  isPublic: 1, status: 1, telemedService: 'no', serviceNameAlias: null, extra: null, ...over,
});

beforeEach(() => {
  db.kcServiceDoctorMapping.findMany.mockReset();
  db.kcService.findMany.mockReset();
  db.kcService.findMany.mockResolvedValue([{ id: 101n, name: 'Konseling Individu', type: 'konseling', category: null }]);
});

describe('findMappingsByIds', () => {
  it('kosong tanpa kueri', async () => {
    expect(await findMappingsByIds([])).toEqual([]);
    expect(db.kcServiceDoctorMapping.findMany).not.toHaveBeenCalled();
  });

  it('satu kueri mapping berdasarkan id, nama dari katalog', async () => {
    db.kcServiceDoctorMapping.findMany.mockResolvedValue([mapping(), mapping({ id: 502n, status: 0 })]);
    const rows = await findMappingsByIds([501n, 502n]);
    expect(db.kcServiceDoctorMapping.findMany).toHaveBeenCalledTimes(1);
    expect(db.kcServiceDoctorMapping.findMany.mock.calls[0][0].where).toEqual({ id: { in: [501n, 502n] } });
    expect(rows.map((r) => [r.id, r.name, r.isActive])).toEqual([
      [501n, 'Konseling Individu', true],
      [502n, 'Konseling Individu', false],
    ]);
  });

  it('mapping yatim (katalog hilang) dilewati', async () => {
    db.kcServiceDoctorMapping.findMany.mockResolvedValue([mapping({ serviceId: 999n })]);
    expect(await findMappingsByIds([501n])).toEqual([]);
  });
});
```

- [ ] **Step 2: Jalankan, pastikan gagal, lalu implementasi `findMappingsByIds`**

Run: `npx vitest run tests/repositories/wp-mappings-by-ids.repo.test.ts`. Expected: FAIL (`findMappingsByIds` is not a function).

Di `src/repositories/wp/services.repo.ts`, tambahkan tepat setelah fungsi `findMappingById` (setelah `}` penutupnya):

```ts
/**
 * Beberapa mapping sekaligus, status apa pun. Dua kueri untuk berapa pun jumlah id: paket
 * sesi membaca isi banyak paket sekaligus, dan satu kueri per item akan menghabiskan
 * pool koneksi MySQL yang kecil (lihat memori prisma-pool-vs-mysql-connection-cap).
 */
export async function findMappingsByIds(ids: bigint[]): Promise<ClinicServiceRow[]> {
  if (ids.length === 0) return [];
  const rows = (await prisma.kcServiceDoctorMapping.findMany({
    where: { id: { in: ids } },
    select: MAPPING_SELECT,
  })) as MappingRow[];
  const byId = await catalogueFor(rows);
  return rows
    .filter((m) => byId.has(m.serviceId.toString()))
    .map((m) => toClinicService(m, byId.get(m.serviceId.toString())!));
}
```

Run lagi. Expected: PASS.

- [ ] **Step 3: Tulis tes service yang gagal**

```ts
// tests/services/packages.service.test.ts
/**
 * Aturan bisnis paket sesi: cakupan, isi paket, harga, hapus.
 *
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §2
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';

vi.mock('@/repositories/packages.repo', () => ({
  listPackageRows: vi.fn(),
  findPackageRow: vi.fn(),
  insertPackage: vi.fn(),
  savePackage: vi.fn(),
  removePackage: vi.fn(),
}));
vi.mock('@/repositories/wp/services.repo', () => ({ findMappingsByIds: vi.fn() }));
vi.mock('@/repositories/wp/services.write', () => ({ doctorsMappedToClinic: vi.fn() }));
vi.mock('@/services/service-catalog/own-create', () => ({ resolveOwnCreateTarget: vi.fn() }));
vi.mock('@/services/payments/clinic-payment.service', () => ({ resolveClinicPayment: vi.fn() }));
vi.mock('@/lib/logging', () => ({ audit: vi.fn(), logging: { warn: vi.fn(), error: vi.fn() } }));

import * as repo from '@/repositories/packages.repo';
import { findMappingsByIds } from '@/repositories/wp/services.repo';
import { doctorsMappedToClinic } from '@/repositories/wp/services.write';
import { resolveOwnCreateTarget } from '@/services/service-catalog/own-create';
import { resolveClinicPayment } from '@/services/payments/clinic-payment.service';
import { notInternational } from '@/services/payments/intl-pricing';
import {
  createPackage,
  deletePackage,
  getPackage,
  listPackages,
  resolveCreateTarget,
  updatePackage,
} from '@/services/packages/service';

const D = 34n;
const C = 4n;
const ALL = { clinicId: null, doctorId: null, empty: false };

const mapping = (over: Record<string, unknown> = {}) => ({
  id: 501n, serviceId: 101n, doctorId: D, clinicId: C, name: 'Konseling Individu', type: 'konseling',
  category: null, charges: '425000', durationMinutes: 60, telemedService: 'no', isPublic: true, isActive: true,
  nameAlias: null, optionOf: null, priceUsd: null, extra: null, ...over,
});

const pkgRow = (over: Record<string, unknown> = {}) => ({
  id: 'pkg1', doctorId: D, clinicId: C, name: 'Paket Terapi', description: null, price: 1500000, priceUsd: null,
  validityDays: 90, isActive: true, isPublic: true, createdBy: 'u1',
  createdAt: new Date('2026-12-08T00:00:00Z'), updatedAt: new Date('2026-12-08T00:00:00Z'),
  items: [
    { id: 'it1', packageId: 'pkg1', mappingId: 500n, quantity: 1, sortOrder: 0 },
    { id: 'it2', packageId: 'pkg1', mappingId: 501n, quantity: 3, sortOrder: 1 },
  ],
  _count: { purchases: 0 },
  ...over,
});

const mappings = [
  mapping({ id: 500n, serviceId: 100n, name: 'Tes Psikologi', charges: '300000', durationMinutes: 120 }),
  mapping(),
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(findMappingsByIds).mockResolvedValue(mappings as never);
  vi.mocked(resolveClinicPayment).mockResolvedValue(notInternational(Number(C)));
  vi.mocked(repo.insertPackage).mockResolvedValue(pkgRow() as never);
  vi.mocked(repo.savePackage).mockResolvedValue(pkgRow() as never);
  vi.mocked(repo.findPackageRow).mockResolvedValue(pkgRow() as never);
  vi.mocked(repo.listPackageRows).mockResolvedValue([pkgRow()] as never);
});

describe('tampilan paket', () => {
  it('menghitung harga normal, hemat, total sesi, dan ketersediaan item', async () => {
    const view = (await getPackage('pkg1', ALL))!;
    expect(view).toMatchObject({
      id: 'pkg1', doctorId: 34, clinicId: 4, price: 1500000, normalPrice: 1575000, savings: 75000,
      totalSessions: 4, hasPurchases: false, normalPriceUsd: null, savingsUsd: null,
    });
    expect(view.items.map((i) => [i.mappingId, i.name, i.quantity, i.price, i.available])).toEqual([
      [500, 'Tes Psikologi', 1, 300000, true],
      [501, 'Konseling Individu', 3, 425000, true],
    ]);
  });

  it('item yang layanannya nonaktif atau hilang ditandai tidak tersedia', async () => {
    vi.mocked(findMappingsByIds).mockResolvedValue([mapping({ isActive: false })] as never);
    const view = (await getPackage('pkg1', ALL))!;
    expect(view.items.map((i) => [i.mappingId, i.name, i.available])).toEqual([
      [500, '(layanan tidak ditemukan)', false],
      [501, 'Konseling Individu', false],
    ]);
  });

  it('paket di luar cakupan tidak terlihat', async () => {
    expect(await getPackage('pkg1', { clinicId: 9n, doctorId: null, empty: false })).toBeNull();
    expect(await getPackage('pkg1', { clinicId: null, doctorId: 99n, empty: false })).toBeNull();
    expect(await getPackage('pkg1', { clinicId: null, doctorId: null, empty: true })).toBeNull();
  });

  it('list memakai klinik dari cakupan, bukan dari query', async () => {
    await listPackages({ clinicId: 99 }, { clinicId: C, doctorId: null, empty: false });
    expect(repo.listPackageRows).toHaveBeenCalledWith({ clinicId: C, doctorId: undefined, includeInactive: false });
  });

  it('list cakupan kosong tidak menyentuh repo', async () => {
    expect(await listPackages({}, { clinicId: null, doctorId: null, empty: true })).toEqual({ packages: [] });
    expect(repo.listPackageRows).not.toHaveBeenCalled();
  });
});

describe('resolveCreateTarget', () => {
  it('psikolog: dirinya sendiri, klinik dari own-create', async () => {
    vi.mocked(resolveOwnCreateTarget).mockResolvedValue({ clinicId: 4 });
    expect(await resolveCreateTarget('PROFESSIONAL', { clinicId: null, doctorId: D, empty: false }, {})).toEqual({
      target: { doctorId: D, clinicId: C },
    });
  });

  it('psikolog yang menyebut psikolog lain ditolak 403', async () => {
    const r = await resolveCreateTarget('PROFESSIONAL', { clinicId: null, doctorId: D, empty: false }, { doctorId: 99 });
    expect(r).toEqual({ error: expect.objectContaining({ _tag: 'forbidden', code: 'not_self' }) });
  });

  it('psikolog dengan beberapa klinik tanpa pilihan → 422 clinic_required', async () => {
    vi.mocked(resolveOwnCreateTarget).mockResolvedValue({ refusal: 'clinic_required' });
    const r = await resolveCreateTarget('PROFESSIONAL', { clinicId: null, doctorId: D, empty: false }, {});
    expect(r).toEqual({ error: expect.objectContaining({ _tag: 'unprocessable', code: 'clinic_required', field: 'clinicId' }) });
  });

  it('admin klinik: klinik dari cakupan, psikolog wajib dan harus praktik di sana', async () => {
    const scope = { clinicId: C, doctorId: null, empty: false };
    expect(await resolveCreateTarget('CLINIC_ADMIN', scope, {})).toEqual({
      error: expect.objectContaining({ _tag: 'unprocessable', code: 'doctor_required', field: 'doctorId' }),
    });
    vi.mocked(doctorsMappedToClinic).mockResolvedValue([]);
    expect(await resolveCreateTarget('CLINIC_ADMIN', scope, { doctorId: 34, clinicId: 99 })).toEqual({
      error: expect.objectContaining({ _tag: 'bad_request', code: 'doctor_not_in_clinic' }),
    });
    vi.mocked(doctorsMappedToClinic).mockResolvedValue([D]);
    expect(await resolveCreateTarget('CLINIC_ADMIN', scope, { doctorId: 34, clinicId: 99 })).toEqual({
      target: { doctorId: D, clinicId: C },
    });
  });

  it('super admin: klinik dan psikolog wajib', async () => {
    expect(await resolveCreateTarget('SUPER_ADMIN', ALL, { doctorId: 34 })).toEqual({
      error: expect.objectContaining({ code: 'clinic_required' }),
    });
    vi.mocked(doctorsMappedToClinic).mockResolvedValue([D]);
    expect(await resolveCreateTarget('SUPER_ADMIN', ALL, { doctorId: 34, clinicId: 4 })).toEqual({
      target: { doctorId: D, clinicId: C },
    });
  });

  it('resepsionis tidak boleh', async () => {
    expect(await resolveCreateTarget('RECEPTIONIST', { clinicId: C, doctorId: null, empty: false }, { doctorId: 34 })).toEqual({
      error: expect.objectContaining({ _tag: 'forbidden' }),
    });
  });
});

describe('createPackage', () => {
  const input = {
    name: 'Paket Terapi', items: [{ mappingId: 500, quantity: 1 }, { mappingId: 501, quantity: 3 }],
    price: 1500000, validityDays: 90, isActive: true, isPublic: true,
  };

  it('menyimpan paket dengan isi dan harga rupiah', async () => {
    await createPackage(input as never, { doctorId: D, clinicId: C }, 'u1');
    expect(repo.insertPackage).toHaveBeenCalledWith(
      {
        doctorId: D, clinicId: C, name: 'Paket Terapi', description: null, price: 1500000, priceUsd: null,
        validityDays: 90, isActive: true, isPublic: true, createdBy: 'u1',
      },
      input.items,
    );
  });

  it('keterangan kosong disimpan null, terisi disimpan apa adanya', async () => {
    await createPackage({ ...input, description: '' } as never, { doctorId: D, clinicId: C }, 'u1');
    expect(vi.mocked(repo.insertPackage).mock.calls[0][0].description).toBeNull();
    await createPackage({ ...input, description: 'Halo' } as never, { doctorId: D, clinicId: C }, 'u1');
    expect(vi.mocked(repo.insertPackage).mock.calls[1][0].description).toBe('Halo');
  });

  it('item milik psikolog lain ditolak per baris', async () => {
    vi.mocked(findMappingsByIds).mockResolvedValue([mappings[0], mapping({ doctorId: 99n })] as never);
    await expect(createPackage(input as never, { doctorId: D, clinicId: C }, 'u1')).rejects.toEqual({
      _tag: 'validation',
      errors: { 'items.1.mappingId': ['Layanan ini bukan milik psikolog dan klinik paket ini'] },
    });
    expect(repo.insertPackage).not.toHaveBeenCalled();
  });

  it('item nonaktif atau opsi durasi yang dihapus ditolak', async () => {
    vi.mocked(findMappingsByIds).mockResolvedValue([
      mapping({ id: 500n, isActive: false }),
      mapping({ optionOf: { parentId: 400n, removed: true } }),
    ] as never);
    await expect(createPackage(input as never, { doctorId: D, clinicId: C }, 'u1')).rejects.toEqual({
      _tag: 'validation',
      errors: {
        'items.0.mappingId': ['Layanan ini nonaktif. Aktifkan dulu atau pilih layanan lain'],
        'items.1.mappingId': ['Layanan ini bukan milik psikolog dan klinik paket ini'],
      },
    });
  });

  it('layanan tidak publik boleh dimasukkan', async () => {
    vi.mocked(findMappingsByIds).mockResolvedValue([mappings[0], mapping({ isPublic: false })] as never);
    await createPackage(input as never, { doctorId: D, clinicId: C }, 'u1');
    expect(repo.insertPackage).toHaveBeenCalled();
  });

  it('harga dolar di klinik bukan internasional ditolak', async () => {
    const { price: _p, ...rest } = input;
    await expect(createPackage({ ...rest, priceUsd: '90.00' } as never, { doctorId: D, clinicId: C }, 'u1')).rejects.toMatchObject({
      _tag: 'unprocessable', code: 'usd_price_not_allowed',
    });
  });
});

describe('updatePackage', () => {
  it('di luar cakupan → not_found', async () => {
    await expect(updatePackage('pkg1', { name: 'X' } as never, { clinicId: 9n, doctorId: null, empty: false }, 'u1')).rejects.toEqual({
      _tag: 'not_found',
    });
  });

  it('hanya field yang dikirim yang diubah; isi tidak disentuh kalau tidak dikirim', async () => {
    await updatePackage('pkg1', { isActive: false } as never, ALL, 'u1');
    expect(repo.savePackage).toHaveBeenCalledWith('pkg1', { isActive: false }, undefined);
    expect(findMappingsByIds).toHaveBeenCalledTimes(1); // hanya untuk tampilan hasil
  });

  it('isi baru diperiksa terhadap psikolog dan klinik paket', async () => {
    vi.mocked(findMappingsByIds).mockResolvedValueOnce([mapping({ clinicId: 9n })] as never);
    await expect(updatePackage('pkg1', { items: [{ mappingId: 501, quantity: 2 }] } as never, ALL, 'u1')).rejects.toMatchObject({
      _tag: 'validation',
    });
    expect(repo.savePackage).not.toHaveBeenCalled();
  });

  it('masa berlaku null mengosongkan; keterangan kosong jadi null', async () => {
    await updatePackage('pkg1', { validityDays: null, description: '' } as never, ALL, 'u1');
    expect(repo.savePackage).toHaveBeenCalledWith('pkg1', { validityDays: null, description: null }, undefined);
  });

  it('harga baru melewati aturan mata uang klinik paket', async () => {
    await updatePackage('pkg1', { price: 1400000 } as never, ALL, 'u1');
    expect(resolveClinicPayment).toHaveBeenCalledWith(4);
    expect(repo.savePackage).toHaveBeenCalledWith('pkg1', { price: 1400000, priceUsd: null }, undefined);
  });
});

describe('deletePackage', () => {
  it('paket yang sudah dibeli ditolak 409', async () => {
    vi.mocked(repo.findPackageRow).mockResolvedValue(pkgRow({ _count: { purchases: 2 } }) as never);
    await expect(deletePackage('pkg1', ALL, 'u1')).rejects.toMatchObject({ _tag: 'conflict', code: 'package_has_purchases' });
    expect(repo.removePackage).not.toHaveBeenCalled();
  });

  it('paket yang belum dibeli dihapus', async () => {
    await deletePackage('pkg1', ALL, 'u1');
    expect(repo.removePackage).toHaveBeenCalledWith('pkg1');
  });

  it('di luar cakupan → not_found', async () => {
    await expect(deletePackage('pkg1', { clinicId: null, doctorId: 99n, empty: false }, 'u1')).rejects.toEqual({ _tag: 'not_found' });
  });
});

it('Prisma.Decimal priceUsd tampil sebagai string 2 desimal', async () => {
  vi.mocked(repo.findPackageRow).mockResolvedValue(pkgRow({ priceUsd: new Prisma.Decimal('90') }) as never);
  expect((await getPackage('pkg1', ALL))!.priceUsd).toBe('90.00');
});
```

- [ ] **Step 4: Jalankan, pastikan gagal**

Run: `npx vitest run tests/services/packages.service.test.ts`
Expected: FAIL, module `@/services/packages/service` / `@/repositories/packages.repo` not found.

- [ ] **Step 5: Implementasi repository**

```ts
// src/repositories/packages.repo.ts
/**
 * Tabel paket sesi (prisma/manual/2026-12-08-paket-sesi.sql). Tabel aplikasi kita, InnoDB,
 * jadi isi dan paket ditulis dalam satu transaksi.
 */
import type { Prisma, ServicePackage, ServicePackageItem } from '@prisma/client';
import { prisma } from '@/lib/db';

export type PackageRow = ServicePackage & { items: ServicePackageItem[]; _count: { purchases: number } };

const INCLUDE = {
  items: { orderBy: { sortOrder: 'asc' } },
  _count: { select: { purchases: true } },
} as const;

export type PackageData = {
  doctorId: bigint;
  clinicId: bigint;
  name: string;
  description: string | null;
  price: number;
  priceUsd: Prisma.Decimal | null;
  validityDays: number | null;
  isActive: boolean;
  isPublic: boolean;
  createdBy: string;
};

export type PackagePatch = Partial<
  Pick<PackageData, 'name' | 'description' | 'price' | 'priceUsd' | 'validityDays' | 'isActive' | 'isPublic'>
>;

export type ItemData = { mappingId: number; quantity: number };

const itemRows = (items: ItemData[]) =>
  items.map((it, i) => ({ mappingId: BigInt(it.mappingId), quantity: it.quantity, sortOrder: i }));

export async function listPackageRows(where: {
  clinicId?: bigint;
  doctorId?: bigint;
  includeInactive: boolean;
}): Promise<PackageRow[]> {
  return (await prisma.servicePackage.findMany({
    where: {
      ...(where.clinicId !== undefined ? { clinicId: where.clinicId } : {}),
      ...(where.doctorId !== undefined ? { doctorId: where.doctorId } : {}),
      ...(where.includeInactive ? {} : { isActive: true }),
    },
    include: INCLUDE,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: 200,
  })) as PackageRow[];
}

export async function findPackageRow(id: string): Promise<PackageRow | null> {
  return (await prisma.servicePackage.findUnique({ where: { id }, include: INCLUDE })) as PackageRow | null;
}

export async function insertPackage(data: PackageData, items: ItemData[]): Promise<PackageRow> {
  return (await prisma.servicePackage.create({
    data: { ...data, items: { create: itemRows(items) } },
    include: INCLUDE,
  })) as PackageRow;
}

/** `items` undefined = isi tidak disentuh; terisi = daftar LENGKAP pengganti. */
export async function savePackage(id: string, patch: PackagePatch, items?: ItemData[]): Promise<PackageRow> {
  return (await prisma.$transaction(async (tx) => {
    if (items !== undefined) {
      await tx.servicePackageItem.deleteMany({ where: { packageId: id } });
      await tx.servicePackageItem.createMany({ data: itemRows(items).map((r) => ({ ...r, packageId: id })) });
    }
    return tx.servicePackage.update({ where: { id }, data: patch, include: INCLUDE });
  })) as PackageRow;
}

export async function removePackage(id: string): Promise<void> {
  await prisma.servicePackage.delete({ where: { id } });
}
```

- [ ] **Step 6: Implementasi service**

```ts
// src/services/packages/service.ts
/**
 * Paket sesi — aturan bisnis di atas service_packages (fase 1: dibuat dan dikelola staf).
 *
 * Cakupan sama dengan katalog layanan (`readScopeFor`): psikolog hanya paket miliknya,
 * admin klinik hanya kliniknya, super admin semua. Di luar cakupan dijawab sama dengan
 * "tidak ada" supaya id paket klinik lain tidak bisa diintip.
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §2
 */
import type { Actor } from '@/lib/auth';
import { audit } from '@/lib/logging';
import * as repo from '@/repositories/packages.repo';
import { findMappingsByIds, type ClinicServiceRow } from '@/repositories/wp/services.repo';
import { doctorsMappedToClinic } from '@/repositories/wp/services.write';
import { formatUsd } from '@/repositories/wp/usd-price-marker';
import { resolveClinicPayment } from '@/services/payments/clinic-payment.service';
import { resolveOwnCreateTarget } from '@/services/service-catalog/own-create';
import { canEdit, type ServiceScope } from '@/services/service-catalog/scope';
import type { PackageError } from './errors';
import {
  chargesToIdr,
  normalPriceIdr,
  normalPriceUsd,
  packagePriceWrite,
  savingsIdr,
  savingsUsd,
} from './pricing';
import type { CreatePackageInput, ListPackagesQuery, PackageItemInput, UpdatePackageInput } from './validation';

export type PackageItemView = {
  id: string;
  mappingId: number;
  serviceId: number | null;
  name: string;
  durationMinutes: number | null;
  quantity: number;
  price: number | null;
  priceUsd: string | null;
  available: boolean;
};

export type PackageView = {
  id: string;
  doctorId: number;
  clinicId: number;
  name: string;
  description: string | null;
  price: number;
  priceUsd: string | null;
  normalPrice: number;
  normalPriceUsd: string | null;
  savings: number;
  savingsUsd: string | null;
  validityDays: number | null;
  isActive: boolean;
  isPublic: boolean;
  hasPurchases: boolean;
  totalSessions: number;
  items: PackageItemView[];
  createdAt: string;
  updatedAt: string;
};

const MISSING_NAME = '(layanan tidak ditemukan)';

function inScope(row: { clinicId: bigint; doctorId: bigint }, scope: ServiceScope): boolean {
  if (scope.empty) return false;
  if (scope.clinicId !== null && row.clinicId !== scope.clinicId) return false;
  if (scope.doctorId !== null && row.doctorId !== scope.doctorId) return false;
  return true;
}

/** Layanan yang masih bisa dipesan lewat paket ini: ada, aktif, bukan opsi yang dihapus, dan tetap milik paketnya. */
function usable(m: ClinicServiceRow | undefined, pkg: { doctorId: bigint; clinicId: bigint }): m is ClinicServiceRow {
  return !!m && m.doctorId === pkg.doctorId && m.clinicId === pkg.clinicId && m.optionOf?.removed !== true;
}

function toView(row: repo.PackageRow, byId: Map<string, ClinicServiceRow>): PackageView {
  const items: PackageItemView[] = row.items.map((it) => {
    const m = byId.get(it.mappingId.toString());
    const ok = usable(m, row);
    return {
      id: it.id,
      mappingId: Number(it.mappingId),
      serviceId: m ? Number(m.serviceId) : null,
      name: m ? m.name : MISSING_NAME,
      durationMinutes: m ? m.durationMinutes : null,
      quantity: it.quantity,
      price: m ? chargesToIdr(m.charges) : null,
      priceUsd: m ? m.priceUsd : null,
      available: ok && m.isActive,
    };
  });
  const normal = normalPriceIdr(items);
  const normalUsd = normalPriceUsd(items);
  const priceUsd = row.priceUsd === null ? null : formatUsd(row.priceUsd);
  return {
    id: row.id,
    doctorId: Number(row.doctorId),
    clinicId: Number(row.clinicId),
    name: row.name,
    description: row.description,
    price: row.price,
    priceUsd,
    normalPrice: normal,
    normalPriceUsd: normalUsd,
    savings: savingsIdr(row.price, normal),
    savingsUsd: savingsUsd(priceUsd, normalUsd),
    validityDays: row.validityDays,
    isActive: row.isActive,
    isPublic: row.isPublic,
    hasPurchases: row._count.purchases > 0,
    totalSessions: items.reduce((s, i) => s + i.quantity, 0),
    items,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Satu pembacaan mapping untuk semua paket di halaman, bukan satu per item. */
async function toViews(rows: repo.PackageRow[]): Promise<PackageView[]> {
  const ids = [...new Set(rows.flatMap((r) => r.items.map((i) => i.mappingId.toString())))].map((s) => BigInt(s));
  const mappings = await findMappingsByIds(ids);
  const byId = new Map(mappings.map((m) => [m.id.toString(), m]));
  return rows.map((r) => toView(r, byId));
}

/** Isi paket harus layanan aktif milik psikolog dan klinik paket. Galat per baris. */
async function checkItems(items: PackageItemInput[], doctorId: bigint, clinicId: bigint): Promise<void> {
  const rows = await findMappingsByIds(items.map((i) => BigInt(i.mappingId)));
  const byId = new Map(rows.map((r) => [r.id.toString(), r]));
  const errors: Record<string, string[]> = {};
  items.forEach((it, i) => {
    const m = byId.get(String(it.mappingId));
    if (!usable(m, { doctorId, clinicId })) {
      errors[`items.${i}.mappingId`] = ['Layanan ini bukan milik psikolog dan klinik paket ini'];
    } else if (!m.isActive) {
      errors[`items.${i}.mappingId`] = ['Layanan ini nonaktif. Aktifkan dulu atau pilih layanan lain'];
    }
  });
  if (Object.keys(errors).length > 0) throw { _tag: 'validation', errors } satisfies PackageError;
}

export async function listPackages(query: ListPackagesQuery, scope: ServiceScope): Promise<{ packages: PackageView[] }> {
  if (scope.empty) return { packages: [] };
  // Cakupan menang atas query string: admin klinik yang meminta klinik lain mendapat kliniknya sendiri.
  const clinicId = scope.clinicId ?? (query.clinicId !== undefined ? BigInt(query.clinicId) : undefined);
  const doctorId = scope.doctorId ?? (query.doctorId !== undefined ? BigInt(query.doctorId) : undefined);
  const rows = await repo.listPackageRows({ clinicId, doctorId, includeInactive: query.includeInactive ?? false });
  return { packages: await toViews(rows) };
}

export async function getPackage(id: string, scope: ServiceScope): Promise<PackageView | null> {
  if (scope.empty) return null;
  const row = await repo.findPackageRow(id);
  if (!row || !inScope(row, scope)) return null;
  return (await toViews([row]))[0];
}

/**
 * Psikolog dan klinik paket baru.
 *
 * Psikolog: dirinya sendiri, di klinik praktiknya (`resolveOwnCreateTarget`). Admin klinik:
 * kliniknya sendiri, psikolog wajib dan harus praktik di sana. Super admin: keduanya wajib.
 */
export async function resolveCreateTarget(
  role: Actor['role'],
  scope: ServiceScope,
  input: { doctorId?: number; clinicId?: number },
): Promise<{ target: { doctorId: bigint; clinicId: bigint } } | { error: PackageError }> {
  if (!canEdit(role) || scope.empty) {
    return { error: { _tag: 'forbidden', code: 'forbidden', message: 'Peran Anda tidak boleh membuat paket' } };
  }

  if (role === 'PROFESSIONAL') {
    const self = scope.doctorId;
    if (self === null) {
      return { error: { _tag: 'forbidden', code: 'not_linked', message: 'Akun psikolog belum terhubung ke WordPress' } };
    }
    if (input.doctorId !== undefined && BigInt(input.doctorId) !== self) {
      return { error: { _tag: 'forbidden', code: 'not_self', message: 'Psikolog hanya bisa membuat paket untuk dirinya sendiri' } };
    }
    const own = await resolveOwnCreateTarget({ self, doctorIds: [Number(self)], clinicId: input.clinicId });
    if ('refusal' in own) {
      if (own.refusal === 'clinic_required') {
        return {
          error: { _tag: 'unprocessable', code: 'clinic_required', field: 'clinicId', message: 'Pilih klinik praktik untuk paket ini' },
        };
      }
      return { error: { _tag: 'forbidden', code: own.refusal, message: 'Klinik ini bukan klinik praktik Anda' } };
    }
    return { target: { doctorId: self, clinicId: BigInt(own.clinicId) } };
  }

  const clinic = scope.clinicId ?? (input.clinicId !== undefined ? BigInt(input.clinicId) : null);
  if (clinic === null) {
    return { error: { _tag: 'unprocessable', code: 'clinic_required', field: 'clinicId', message: 'Pilih klinik untuk paket ini' } };
  }
  if (input.doctorId === undefined) {
    return { error: { _tag: 'unprocessable', code: 'doctor_required', field: 'doctorId', message: 'Pilih psikolog untuk paket ini' } };
  }
  const doctor = BigInt(input.doctorId);
  const mapped = await doctorsMappedToClinic([doctor], clinic);
  if (!mapped.includes(doctor)) {
    return { error: { _tag: 'bad_request', code: 'doctor_not_in_clinic', message: 'Psikolog ini tidak praktik di klinik tersebut' } };
  }
  return { target: { doctorId: doctor, clinicId: clinic } };
}

export async function createPackage(
  input: CreatePackageInput,
  target: { doctorId: bigint; clinicId: bigint },
  actorId: string,
): Promise<PackageView> {
  await checkItems(input.items, target.doctorId, target.clinicId);
  const money = packagePriceWrite(input, await resolveClinicPayment(Number(target.clinicId)));
  const row = await repo.insertPackage(
    {
      doctorId: target.doctorId,
      clinicId: target.clinicId,
      name: input.name,
      description: input.description ? input.description : null,
      price: money.price,
      priceUsd: money.priceUsd,
      validityDays: input.validityDays ?? null,
      isActive: input.isActive,
      isPublic: input.isPublic,
      createdBy: actorId,
    },
    input.items,
  );
  await audit('service_package.created', {
    userId: actorId,
    resource: 'service_package',
    resourceId: row.id,
    metadata: { doctorId: Number(target.doctorId), clinicId: Number(target.clinicId), items: input.items },
  });
  return (await toViews([row]))[0];
}

export async function updatePackage(
  id: string,
  input: UpdatePackageInput,
  scope: ServiceScope,
  actorId: string,
): Promise<PackageView> {
  const existing = scope.empty ? null : await repo.findPackageRow(id);
  if (!existing || !inScope(existing, scope)) throw { _tag: 'not_found' } satisfies PackageError;

  // Semua penolakan dulu, baru menulis.
  if (input.items !== undefined) await checkItems(input.items, existing.doctorId, existing.clinicId);

  const patch: repo.PackagePatch = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.description !== undefined) patch.description = input.description === '' ? null : input.description;
  if (input.validityDays !== undefined) patch.validityDays = input.validityDays;
  if (input.isActive !== undefined) patch.isActive = input.isActive;
  if (input.isPublic !== undefined) patch.isPublic = input.isPublic;
  if (input.price !== undefined || input.priceUsd !== undefined) {
    const money = packagePriceWrite(input, await resolveClinicPayment(Number(existing.clinicId)));
    patch.price = money.price;
    patch.priceUsd = money.priceUsd;
  }

  const row = await repo.savePackage(id, patch, input.items);
  await audit('service_package.updated', {
    userId: actorId,
    resource: 'service_package',
    resourceId: id,
    metadata: { fields: Object.keys(input) },
  });
  return (await toViews([row]))[0];
}

export async function deletePackage(id: string, scope: ServiceScope, actorId: string): Promise<void> {
  const existing = scope.empty ? null : await repo.findPackageRow(id);
  if (!existing || !inScope(existing, scope)) throw { _tag: 'not_found' } satisfies PackageError;
  if (existing._count.purchases > 0) {
    throw {
      _tag: 'conflict',
      code: 'package_has_purchases',
      message: 'Paket ini sudah pernah dibeli, jadi tidak bisa dihapus. Nonaktifkan saja.',
    } satisfies PackageError;
  }
  await repo.removePackage(id);
  await audit('service_package.deleted', { userId: actorId, resource: 'service_package', resourceId: id });
}
```

- [ ] **Step 7: Jalankan tes, pastikan lolos, dan tsc bersih**

Run: `npx vitest run tests/services/packages.service.test.ts tests/repositories/wp-mappings-by-ids.repo.test.ts && npx tsc --noEmit`
Expected: PASS, dan tsc 0 error.

Catatan: di tes "hanya field yang dikirim yang diubah", `findMappingsByIds` dipanggil sekali, hanya untuk tampilan hasil, karena `checkItems` tidak berjalan tanpa `items`. Kalau implementasi memanggilnya lebih dari sekali tanpa `items`, perbaiki **kodenya**.

- [ ] **Step 8: Commit**

```bash
git add src/repositories/packages.repo.ts src/repositories/wp/services.repo.ts src/services/packages/service.ts tests/services/packages.service.test.ts tests/repositories/wp-mappings-by-ids.repo.test.ts
git commit -m "feat(paket-sesi): repository dan service paket (cakupan, isi, harga, hapus)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Rute API, OpenAPI, dan tes ujung ke ujung

**Files:**
- Create: `src/app/api/v1/service-packages/route.ts`, `src/app/api/v1/service-packages/[id]/route.ts`, `src/app/api/v1/service-packages/errors.ts`
- Modify: `scripts/generate-openapi.ts`, `docs/api/openapi.yaml` (regenerasi)
- Test: `tests/integration/packages/routes.test.ts`

**Interfaces:**
- Consumes: Task 2–4
- Produces:
  - `GET /api/v1/service-packages` → 200 `{ packages: PackageView[] }`
  - `POST /api/v1/service-packages` → 201 `PackageView`
  - `GET /api/v1/service-packages/{id}` → 200 `PackageView` | 404
  - `PUT /api/v1/service-packages/{id}` → 200 `PackageView`
  - `DELETE /api/v1/service-packages/{id}` → 200 `{ ok: true }`
  - Galat: RFC 7807 seperti `/api/v1/services`. `validation` → 422 dengan `fields`; `unprocessable` → 422 dengan `code` dan `fields[field]` kalau ada; `forbidden` → 403; `bad_request` → 400; `conflict` → 409; `not_found` → 404 `package_not_found`; id tidak sah → 400.

- [ ] **Step 1: Tulis tes ujung ke ujung yang gagal**

```ts
// tests/integration/packages/routes.test.ts
/**
 * /api/v1/service-packages ujung ke ujung: rute asli, JWT asli, baris wp_kc_* dan
 * service_packages asli di DB uji. Langkahnya berurutan, seperti admin memakai formnya.
 *
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §2
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { issueAccessToken } from '@/lib/auth/jwt';
import { assertTestDb } from '../../billing/fixtures';
import { idBlock } from '../../helpers/id-blocks';

const collection = await import('@/app/api/v1/service-packages/route');
const item = await import('@/app/api/v1/service-packages/[id]/route');

const { BASE, END } = idBlock('integration/packages/routes.test.ts');
const D = BASE + 500;
const C = BASE + 600;
const DCM = BASE + 700;
const S1 = BASE + 1;
const S2 = BASE + 2;
const M1 = BASE + 101;
const M2 = BASE + 102;
const M_OTHER = BASE + 103; // milik psikolog lain
const SUPER = 'paket-test-super';
const PREFIX = `Uji Paket ${BASE}`;

let token = '';

async function wipe() {
  assertTestDb();
  await prisma.packagePurchase.deleteMany({ where: { doctorId: { gte: BigInt(BASE), lt: BigInt(END) } } });
  await prisma.servicePackage.deleteMany({ where: { doctorId: { gte: BigInt(BASE), lt: BigInt(END) } } });
  await prisma.$executeRawUnsafe(`DELETE FROM wp_kc_service_doctor_mapping WHERE id >= ? AND id < ?`, BASE, END);
  await prisma.$executeRawUnsafe(`DELETE FROM wp_kc_doctor_clinic_mappings WHERE id >= ? AND id < ?`, BASE, END);
  await prisma.$executeRawUnsafe(`DELETE FROM wp_kc_services WHERE name LIKE ? OR (id >= ? AND id < ?)`, `${PREFIX}%`, BASE, END);
  await prisma.logEntry.deleteMany({ where: { userId: { startsWith: 'paket-test-' } } });
  await prisma.user.deleteMany({ where: { id: { startsWith: 'paket-test-' } } });
}

beforeAll(async () => {
  await wipe();
  await prisma.kcService.createMany({
    data: [
      { id: BigInt(S1), name: `${PREFIX} Tes Psikologi`, type: 'uji_paket', price: '300000', category: null, status: 1, createdAt: new Date() },
      { id: BigInt(S2), name: `${PREFIX} Konseling`, type: 'uji_paket', price: '425000', category: null, status: 1, createdAt: new Date() },
    ] as never,
  });
  const map = (id: number, serviceId: number, doctorId: number, charges: string) => ({
    id: BigInt(id), serviceId: BigInt(serviceId), doctorId: BigInt(doctorId), clinicId: BigInt(C), charges,
    duration: 60, status: 1, isPublic: 1, telemedService: 'no', extra: null, createdAt: new Date(),
  });
  await prisma.kcServiceDoctorMapping.createMany({
    data: [map(M1, S1, D, '300000'), map(M2, S2, D, '425000'), map(M_OTHER, S2, D + 1, '425000')] as never,
  });
  await prisma.kcDoctorClinicMapping.create({
    data: { id: BigInt(DCM), doctorId: BigInt(D), clinicId: BigInt(C), owner: 0, createdAt: new Date() } as never,
  });
  await prisma.user.create({
    data: {
      id: SUPER, email: `${SUPER}@test.local`, username: SUPER, firstName: 'S', lastName: 'A',
      displayName: 'S A', role: 'SUPER_ADMIN' as never, wpUserId: BigInt(BASE + 900), status: 1,
    },
  });
  ({ token } = await issueAccessToken({ userId: SUPER, role: 'SUPER_ADMIN', email: `${SUPER}@test.local`, username: SUPER }));
});

afterAll(wipe);

const headers = () => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });

async function post(body: unknown) {
  const req = new NextRequest('http://localhost/api/v1/service-packages', { method: 'POST', headers: headers(), body: JSON.stringify(body) });
  const res = await collection.POST(req, { params: {} } as never);
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}

async function list(qs: string) {
  const req = new NextRequest(`http://localhost/api/v1/service-packages?${qs}`, { headers: headers() });
  const res = await collection.GET(req, { params: {} } as never);
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}

async function one(method: 'GET' | 'PUT' | 'DELETE', id: string, body?: unknown) {
  const req = new NextRequest(`http://localhost/api/v1/service-packages/${id}`, {
    method, headers: headers(), body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await item[method](req, { params: { id } });
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}

let id = '';

describe('/api/v1/service-packages', () => {
  it('POST membuat paket dengan isi dan harga normal', async () => {
    const { status, json } = await post({
      name: 'Paket Terapi 4 Sesi', doctorId: D, clinicId: C,
      items: [{ mappingId: M1, quantity: 1 }, { mappingId: M2, quantity: 3 }],
      price: 1500000, validityDays: 90, description: 'Empat pertemuan.',
    });
    expect(status).toBe(201);
    expect(json).toMatchObject({
      name: 'Paket Terapi 4 Sesi', doctorId: D, clinicId: C, price: 1500000, normalPrice: 1575000, savings: 75000,
      totalSessions: 4, validityDays: 90, description: 'Empat pertemuan.', isActive: true, isPublic: true, hasPurchases: false,
    });
    expect(json.items.map((i: any) => [i.mappingId, i.quantity, i.available])).toEqual([[M1, 1, true], [M2, 3, true]]);
    id = json.id;
  });

  it('POST dengan layanan psikolog lain → 422 per baris', async () => {
    const { status, json } = await post({
      name: 'Paket Salah', doctorId: D, clinicId: C, items: [{ mappingId: M_OTHER, quantity: 1 }], price: 1,
    });
    expect(status).toBe(422);
    expect(json.fields).toEqual({ 'items.0.mappingId': ['Layanan ini bukan milik psikolog dan klinik paket ini'] });
  });

  it('POST tanpa clinicId sebagai super admin → 422 clinic_required', async () => {
    const { status, json } = await post({ name: 'Paket X', doctorId: D, items: [{ mappingId: M1, quantity: 1 }], price: 1 });
    expect(status).toBe(422);
    expect(json.code).toBe('clinic_required');
  });

  it('GET daftar per klinik membawa paketnya', async () => {
    const { status, json } = await list(`clinicId=${C}`);
    expect(status).toBe(200);
    expect(json.packages.map((p: any) => p.id)).toEqual([id]);
  });

  it('PUT mengubah isi dan menonaktifkan; daftar bawaan menyembunyikan yang nonaktif', async () => {
    const { status, json } = await one('PUT', id, { items: [{ mappingId: M2, quantity: 4 }], isActive: false });
    expect(status).toBe(200);
    expect(json).toMatchObject({ totalSessions: 4, isActive: false, normalPrice: 1700000 });
    expect((await list(`clinicId=${C}`)).json.packages).toEqual([]);
    expect((await list(`clinicId=${C}&includeInactive=true`)).json.packages).toHaveLength(1);
  });

  it('GET id tak sah → 400, tak dikenal → 404', async () => {
    expect((await one('GET', 'X/../y')).status).toBe(400);
    expect((await one('GET', 'abcdefghijklmnopqrstuvwxy')).status).toBe(404);
  });

  it('DELETE paket yang sudah dibeli → 409, yang belum → dihapus', async () => {
    const purchase = await prisma.packagePurchase.create({
      data: {
        packageId: id, patientId: BigInt(BASE + 800), doctorId: BigInt(D), clinicId: BigInt(C), status: 'cancelled',
        packageName: 'x', price: 1, currency: 'IDR', scheduleTokenHash: 'b'.repeat(64),
      },
    });
    const blocked = await one('DELETE', id);
    expect(blocked.status).toBe(409);
    expect(blocked.json.code).toBe('package_has_purchases');

    await prisma.packagePurchase.delete({ where: { id: purchase.id } });
    const ok = await one('DELETE', id);
    expect(ok).toEqual({ status: 200, json: { ok: true } });
    expect(await prisma.servicePackage.findUnique({ where: { id } })).toBeNull();
  });
});
```

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `npx vitest run tests/integration/packages/routes.test.ts`
Expected: FAIL. Impor `@/app/api/v1/service-packages/route` gagal (berkas belum ada).

- [ ] **Step 3: Implementasi rute koleksi**

```ts
// src/app/api/v1/service-packages/route.ts
/**
 * GET  /api/v1/service-packages — paket sesi dalam cakupan peran
 * POST /api/v1/service-packages — buat paket (psikolog untuk dirinya, admin untuk kliniknya,
 *                                 super admin untuk klinik mana pun)
 *
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §2
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import type { Actor } from '@/lib/auth';
import { validationError } from '@/lib/problem-details';
import { scopeForRequest } from '@/services/service-catalog/scope';
import { toFieldErrors } from '@/services/service-catalog/validation';
import { createPackage, listPackages, resolveCreateTarget } from '@/services/packages/service';
import { createPackageSchema, listPackagesQuerySchema } from '@/services/packages/validation';
import { packageErrorResponse } from './errors';

export const GET = withAuth(async (req: NextRequest, ctx) => {
  const { actor } = ctx as { actor: Actor };
  const parsed = listPackagesQuerySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success) {
    return NextResponse.json(
      validationError('invalid_query', 'Invalid query parameters', undefined, toFieldErrors(parsed.error)),
      { status: 422 },
    );
  }
  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;
  return NextResponse.json(await listPackages(parsed.data, scoped.scope));
});

export const POST = withAuth(async (req: NextRequest, ctx) => {
  const { actor } = ctx as { actor: Actor };
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(validationError('invalid_json', 'Request body must be valid JSON'), { status: 400 });
  }
  const parsed = createPackageSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      validationError('validation_failed', 'Data paket tidak sah', undefined, toFieldErrors(parsed.error)),
      { status: 422 },
    );
  }

  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;

  const resolved = await resolveCreateTarget(actor.role, scoped.scope, parsed.data);
  if ('error' in resolved) return packageErrorResponse(resolved.error);

  try {
    return NextResponse.json(await createPackage(parsed.data, resolved.target, actor.id), { status: 201 });
  } catch (err) {
    return packageErrorResponse(err);
  }
});
```

```ts
// src/app/api/v1/service-packages/errors.ts
/** Satu penerjemah PackageError → RFC 7807 untuk kedua rute paket. */
import { NextResponse } from 'next/server';
import { badRequest, conflict, forbidden, notFound, validationError } from '@/lib/problem-details';
import { isPackageError } from '@/services/packages/errors';

export function packageErrorResponse(err: unknown): NextResponse {
  if (!isPackageError(err)) throw err;
  switch (err._tag) {
    case 'validation':
      return NextResponse.json(validationError('validation_failed', 'Data paket tidak sah', undefined, err.errors), { status: 422 });
    case 'unprocessable':
      return NextResponse.json(
        validationError(err.code, err.message, undefined, err.field ? { [err.field]: [err.message] } : undefined),
        { status: 422 },
      );
    case 'forbidden':
      return NextResponse.json(forbidden(err.code, err.message), { status: 403 });
    case 'bad_request':
      return NextResponse.json(badRequest(err.code, err.message), { status: 400 });
    case 'conflict':
      return NextResponse.json(conflict(err.code, err.message), { status: 409 });
    case 'not_found':
      return NextResponse.json(notFound('package_not_found', 'Paket tidak ditemukan'), { status: 404 });
  }
}
```

Catatan: `errors.ts` di dalam folder rute aman karena Next.js hanya menjadikan `route.ts` sebagai endpoint. Tambahkan `src/app/api/v1/service-packages/errors.ts` ke daftar **Create** di commit.

- [ ] **Step 4: Implementasi rute item**

```ts
// src/app/api/v1/service-packages/[id]/route.ts
/**
 * GET    /api/v1/service-packages/{id}
 * PUT    /api/v1/service-packages/{id} — psikolog dan klinik tidak bisa diubah
 * DELETE /api/v1/service-packages/{id} — 409 package_has_purchases kalau sudah pernah dibeli
 *
 * Paket di luar cakupan peran dijawab 404, bukan 403.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import type { Actor } from '@/lib/auth';
import { badRequest, forbidden, notFound, validationError } from '@/lib/problem-details';
import { canEdit, scopeForRequest } from '@/services/service-catalog/scope';
import { toFieldErrors } from '@/services/service-catalog/validation';
import { deletePackage, getPackage, updatePackage } from '@/services/packages/service';
import { packageIdSchema, updatePackageSchema } from '@/services/packages/validation';
import { packageErrorResponse } from '../errors';

type RouteParams = { params: { id: string } };

function invalidId(): NextResponse {
  return NextResponse.json(badRequest('invalid_package_id', 'Id paket tidak sah'), { status: 400 });
}

export const GET = withAuth(async (_req: NextRequest, ctx) => {
  const { actor, params } = ctx as { actor: Actor } & RouteParams;
  if (!packageIdSchema.safeParse(params.id).success) return invalidId();
  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;
  const view = await getPackage(params.id, scoped.scope);
  if (!view) return NextResponse.json(notFound('package_not_found', 'Paket tidak ditemukan'), { status: 404 });
  return NextResponse.json(view);
});

export const PUT = withAuth(async (req: NextRequest, ctx) => {
  const { actor, params } = ctx as { actor: Actor } & RouteParams;
  if (!packageIdSchema.safeParse(params.id).success) return invalidId();
  if (!canEdit(actor.role)) {
    return NextResponse.json(forbidden('forbidden', 'Peran Anda tidak boleh mengubah paket'), { status: 403 });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(validationError('invalid_json', 'Request body must be valid JSON'), { status: 400 });
  }
  const parsed = updatePackageSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      validationError('validation_failed', 'Data paket tidak sah', undefined, toFieldErrors(parsed.error)),
      { status: 422 },
    );
  }
  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;
  try {
    return NextResponse.json(await updatePackage(params.id, parsed.data, scoped.scope, actor.id));
  } catch (err) {
    return packageErrorResponse(err);
  }
});

export const DELETE = withAuth(async (_req: NextRequest, ctx) => {
  const { actor, params } = ctx as { actor: Actor } & RouteParams;
  if (!packageIdSchema.safeParse(params.id).success) return invalidId();
  if (!canEdit(actor.role)) {
    return NextResponse.json(forbidden('forbidden', 'Peran Anda tidak boleh menghapus paket'), { status: 403 });
  }
  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;
  try {
    await deletePackage(params.id, scoped.scope, actor.id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return packageErrorResponse(err);
  }
});
```

Bentuk `ctx` mengikuti `src/app/api/v1/services/[id]/route.ts`: `withAuth` memberi `ctx.actor`, dan `ctx.params` adalah argumen kedua yang diteruskan pemanggil. Tes integrasi memanggil `item[method](req, { params: { id } })`.

- [ ] **Step 5: Jalankan tes ujung ke ujung**

Run: `npx vitest run tests/integration/packages/routes.test.ts`
Expected: PASS (7 tes). Kalau `kcDoctorClinicMapping.create` gagal karena kolom wajib lain, lihat model `KcDoctorClinicMapping` di `prisma/schema.prisma` dan lengkapi datanya. Jangan mengubah kode produksi untuk itu.

- [ ] **Step 6: OpenAPI**

Di `scripts/generate-openapi.ts`:

(a) Tambah `'/api/v1/service-packages',` ke `OWNED_PREFIXES`, setelah `'/api/v1/service-categories',`.

(b) Tambah import:

```ts
import {
  createPackageSchema,
  updatePackageSchema,
  listPackagesQuerySchema,
  packageViewSchema,
  packageListResponseSchema,
  deletePackageResponseSchema,
} from '../src/services/packages/validation';
```

Ikuti gaya path impor yang sudah dipakai berkas itu untuk `service-catalog/validation`; kalau di sana memakai alias `@/`, pakai alias juga.

(c) Daftarkan path, di bawah registrasi `/api/v1/services/{id}` DELETE:

```ts
const packageIdParam = z.string().openapi({ param: { name: 'id', in: 'path' }, example: 'clx0paket0000000000000001' });

registry.registerPath({
  method: 'get',
  path: '/api/v1/service-packages',
  tags: ['service-packages'],
  summary: 'List session packages',
  description:
    'Paket sesi dalam cakupan peran: psikolog hanya miliknya, admin klinik hanya kliniknya, super admin semua. ' +
    'Paket nonaktif disembunyikan kecuali `includeInactive=true`.',
  security: auth,
  request: { query: listPackagesQuerySchema },
  responses: {
    200: { description: 'Packages', content: { 'application/json': { schema: packageListResponseSchema } } },
    401: problem,
    422: problem,
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/service-packages',
  tags: ['service-packages'],
  summary: 'Create a session package',
  description:
    'Isi paket berupa mapping layanan (`wp_kc_service_doctor_mapping.id`) milik psikolog dan klinik paket, aktif, ' +
    'boleh tidak publik. 1–10 item, 1–20 sesi per item, total ≤ 20. `price` rupiah ATAU `priceUsd` (klinik ' +
    'internasional berkurs). PROFESSIONAL: untuk dirinya (422 `clinic_required` kalau praktik di beberapa klinik). ' +
    'CLINIC_ADMIN: kliniknya, `doctorId` wajib. SUPER_ADMIN: `doctorId` dan `clinicId` wajib.',
  security: auth,
  request: { body: { content: { 'application/json': { schema: createPackageSchema } }, required: true } },
  responses: {
    201: { description: 'Created', content: { 'application/json': { schema: packageViewSchema } } },
    400: problem,
    401: problem,
    403: problem,
    422: problem,
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/service-packages/{id}',
  tags: ['service-packages'],
  summary: 'Get one session package',
  description: "Di luar cakupan peran dijawab 404, bukan 403.",
  security: auth,
  request: { params: z.object({ id: packageIdParam }) },
  responses: {
    200: { description: 'The package', content: { 'application/json': { schema: packageViewSchema } } },
    400: problem,
    401: problem,
    404: problem,
  },
});

registry.registerPath({
  method: 'put',
  path: '/api/v1/service-packages/{id}',
  tags: ['service-packages'],
  summary: 'Update a session package',
  description:
    'Semua field opsional. `items`, kalau dikirim, adalah daftar LENGKAP pengganti. Psikolog dan klinik tidak bisa ' +
    'diubah. Perubahan hanya berlaku untuk pembelian berikutnya.',
  security: auth,
  request: {
    params: z.object({ id: packageIdParam }),
    body: { content: { 'application/json': { schema: updatePackageSchema } }, required: true },
  },
  responses: {
    200: { description: 'The updated package', content: { 'application/json': { schema: packageViewSchema } } },
    400: problem,
    401: problem,
    403: problem,
    404: problem,
    422: problem,
  },
});

registry.registerPath({
  method: 'delete',
  path: '/api/v1/service-packages/{id}',
  tags: ['service-packages'],
  summary: 'Delete a session package',
  description: 'Hapus permanen. Paket yang sudah pernah dibeli dijawab 409 `package_has_purchases`; nonaktifkan lewat PUT.',
  security: auth,
  request: { params: z.object({ id: packageIdParam }) },
  responses: {
    200: { description: 'Deleted', content: { 'application/json': { schema: deletePackageResponseSchema } } },
    400: problem,
    401: problem,
    403: problem,
    404: problem,
    409: problem,
  },
});
```

Run: `npm run openapi && npm run openapi:check`
Expected: yaml berubah hanya di path `/api/v1/service-packages*`, dan `openapi.yaml is up to date`. Kalau perubahannya juga menyentuh bagian lain yang tidak terkait, hentikan dan laporkan.

- [ ] **Step 7: Gerbang BE**

Run: `npx tsc --noEmit && npx vitest run tests/unit/packages tests/services/packages.service.test.ts tests/repositories/wp-mappings-by-ids.repo.test.ts tests/integration/packages tests/unit/test-id-blocks.test.ts`
Expected: 0 error TS, dan semua PASS.

- [ ] **Step 8: Commit**

```bash
git add src/app/api/v1/service-packages/route.ts "src/app/api/v1/service-packages/[id]/route.ts" src/app/api/v1/service-packages/errors.ts scripts/generate-openapi.ts docs/api/openapi.yaml tests/integration/packages/routes.test.ts
git commit -m "feat(paket-sesi): API /api/v1/service-packages dan kontrak OpenAPI

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## BAGIAN FE

Siapkan worktree sekali, sebelum Task 6:

```bash
cd /home/ahmad/projects/praktiqu-fe/main && git fetch -q origin
git worktree add ../paket-sesi -b feat/paket-sesi origin/main
cd ../paket-sesi && cp ../main/.env .env && mkdir -p vendor
docker run --rm -v "$PWD/..":/pf -v "$PWD/../main/vendor":/pf/paket-sesi/vendor -w /pf/paket-sesi php:8.4-cli php vendor/bin/phpunit --no-coverage 2>&1 | tail -5
for f in tests/js/*.test.mjs; do node "$f" >/dev/null || echo "GAGAL $f"; done
```

Expected: hanya 11 kegagalan geo yang sudah ada sebelumnya, dan loop JS tidak mencetak `GAGAL`. Catat hasilnya ke `/home/ahmad/projects/nextjs-appointment-praktiqu/.superpowers/sdd/fe-baseline-paket.md`.

### Task 6: Penerus paket di FE

**Files:**
- Create: `app/Http/Controllers/ServicePackageController.php`
- Modify: `routes/web.php`, `app/Http/Controllers/DashboardController.php`
- Test: `tests/Feature/PaketLayananTest.php`

**Interfaces:**
- Consumes: kontrak BE Task 5
- Produces:
  - `GET /dashboard/paket[?clinicId=]` → `{ paket: PackageView[] }`, diteruskan apa adanya dari BE
  - `POST /dashboard/paket`, `PUT /dashboard/paket/{id}`, `DELETE /dashboard/paket/{id}` → `{ message, paket? }`, atau galat `{ message }` dengan status 401/403/422/424
  - Baris `/dashboard/services` mendapat `doctorId` (int|null)

- [ ] **Step 1: Tulis tes yang gagal**

```php
<?php
// tests/Feature/PaketLayananTest.php

namespace Tests\Feature;

use App\Http\Controllers\AuthController;
use App\Http\Controllers\Controller;
use App\Services\PraktiquApi;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

// Paket sesi di dasbor (spec BE 2026-12-08-paket-sesi-design.md §2). Penerus tipis ke
// /api/v1/service-packages: cakupan dan isi paket dijaga backend, di sini bentuk dasar
// saja supaya salah ketik ditolak tanpa satu panggilan pun.
class PaketLayananTest extends TestCase
{
    private function staf(string $role = 'super', array $extra = []): array
    {
        return [
            PraktiquApi::TOKEN_KEY => 'tok',
            PraktiquApi::PROFILE_KEY => [
                'v' => AuthController::PROFILE_VERSION,
                'role' => $role, 'name' => 'Rina Admin', 'userId' => 9,
            ] + $extra,
        ];
    }

    private function isi(array $overrides = []): array
    {
        return array_merge([
            'name' => 'Paket Terapi 4 Sesi',
            'doctorId' => 34,
            'clinicId' => 4,
            'items' => [['mappingId' => 501, 'quantity' => 1], ['mappingId' => 502, 'quantity' => 3]],
            'price' => 1500000,
            'validityDays' => 90,
            'description' => 'Empat pertemuan.',
            'isActive' => true,
            'isPublic' => true,
        ], $overrides);
    }

    private function badan(Request $r): array
    {
        return json_decode($r->body(), true) ?: [];
    }

    public function test_daftar_diteruskan_dengan_klinik_dan_nonaktif(): void
    {
        Http::fake(['*/api/v1/service-packages*' => Http::response(['packages' => [
            ['id' => 'pkg1', 'name' => 'Paket Terapi', 'items' => [], 'price' => 1500000],
        ]])]);

        $this->withSession($this->staf())->getJson('/dashboard/paket?clinicId=4')
            ->assertOk()->assertJsonPath('paket.0.id', 'pkg1');

        Http::assertSent(function (Request $r) {
            parse_str((string) parse_url($r->url(), PHP_URL_QUERY), $q);

            return str_contains($r->url(), '/api/v1/service-packages')
                && ($q['clinicId'] ?? null) === '4' && ($q['includeInactive'] ?? null) === 'true';
        });
    }

    public function test_tambah_mengirim_nama_field_backend(): void
    {
        Http::fake(['*/api/v1/service-packages' => Http::response(['id' => 'pkg1'], 201)]);

        $this->withSession($this->staf())->postJson('/dashboard/paket', $this->isi(['name' => '  Paket   Terapi  ']))
            ->assertOk()->assertJsonPath('message', 'Paket ditambahkan.');

        Http::assertSent(fn (Request $r) => $r->method() === 'POST' && $this->badan($r) === [
            'name' => 'Paket Terapi',
            'items' => [['mappingId' => 501, 'quantity' => 1], ['mappingId' => 502, 'quantity' => 3]],
            'isActive' => true,
            'isPublic' => true,
            'validityDays' => 90,
            'price' => 1500000,
            'description' => 'Empat pertemuan.',
            'doctorId' => 34,
            'clinicId' => 4,
        ]);
    }

    public function test_harga_dolar_dikirim_sebagai_price_usd_saja(): void
    {
        Http::fake(['*/api/v1/service-packages' => Http::response(['id' => 'pkg1'], 201)]);

        $this->withSession($this->staf())->postJson('/dashboard/paket', $this->isi(['price' => null, 'priceUsd' => '90.00']))
            ->assertOk();

        Http::assertSent(fn (Request $r) => ($this->badan($r)['priceUsd'] ?? null) === '90.00'
            && ! array_key_exists('price', $this->badan($r)));
    }

    public function test_ubah_tidak_mengirim_psikolog_dan_klinik_dan_masa_berlaku_kosong_jadi_null(): void
    {
        Http::fake(['*/api/v1/service-packages/pkg1' => Http::response(['id' => 'pkg1'])]);

        $this->withSession($this->staf())->putJson('/dashboard/paket/pkg1', $this->isi(['validityDays' => '']))
            ->assertOk()->assertJsonPath('message', 'Paket diperbarui.');

        Http::assertSent(function (Request $r) {
            $b = $this->badan($r);

            return $r->method() === 'PUT' && str_ends_with($r->url(), '/api/v1/service-packages/pkg1')
                && ! array_key_exists('doctorId', $b) && ! array_key_exists('clinicId', $b)
                && array_key_exists('validityDays', $b) && $b['validityDays'] === null;
        });
    }

    public function test_tanpa_isi_ditolak_sebelum_ke_backend(): void
    {
        Http::fake();

        $this->withSession($this->staf())->postJson('/dashboard/paket', $this->isi(['items' => []]))
            ->assertStatus(422)->assertJsonValidationErrors(['items' => 'Paket harus berisi minimal satu layanan.']);

        Http::assertNothingSent();
    }

    public function test_jumlah_sesi_di_luar_batas_ditolak(): void
    {
        Http::fake();

        $this->withSession($this->staf())
            ->postJson('/dashboard/paket', $this->isi(['items' => [['mappingId' => 501, 'quantity' => 21]]]))
            ->assertStatus(422)->assertJsonValidationErrors(['items.0.quantity']);

        Http::assertNothingSent();
    }

    public function test_hapus_paket_yang_sudah_dibeli_dijawab_kalimat_indonesia(): void
    {
        Http::fake(['*/api/v1/service-packages/pkg1' => Http::response([
            'title' => 'Conflict', 'code' => 'package_has_purchases',
            'detail' => 'Paket ini sudah pernah dibeli, jadi tidak bisa dihapus. Nonaktifkan saja.',
        ], 409)]);

        $this->withSession($this->staf())->deleteJson('/dashboard/paket/pkg1')
            ->assertStatus(Controller::UPSTREAM_REJECTED)
            ->assertJsonPath('message', 'Paket ini sudah pernah dibeli, jadi tidak bisa dihapus. Nonaktifkan saja.');
    }

    public function test_rincian_422_backend_ikut_diteruskan(): void
    {
        Http::fake(['*/api/v1/service-packages' => Http::response([
            'title' => 'Validation Error', 'detail' => 'Data paket tidak sah',
            'fields' => ['items.0.mappingId' => ['Layanan ini bukan milik psikolog dan klinik paket ini']],
        ], 422)]);

        $res = $this->withSession($this->staf())->postJson('/dashboard/paket', $this->isi());

        $res->assertStatus(Controller::UPSTREAM_REJECTED);
        $this->assertStringContainsString('Layanan ini bukan milik psikolog dan klinik paket ini', $res->json('message'));
    }

    public function test_peran_di_luar_super_admin_psikolog_tidak_boleh(): void
    {
        Http::fake();

        $this->withSession($this->staf('pasien'))->postJson('/dashboard/paket', $this->isi())->assertStatus(403);
        Http::assertNothingSent();
    }

    public function test_baris_layanan_membawa_doctor_id(): void
    {
        Http::fake([
            '*/api/v1/services*' => Http::response(['data' => [
                ['id' => 501, 'doctorId' => 34, 'clinicId' => 4, 'name' => 'Konseling', 'price' => 425000,
                    'durationMinutes' => 60, 'telemedService' => 'no', 'isActive' => true],
            ], 'total' => 1]),
            '*/api/v1/public/practices' => Http::response(['data' => [['id' => 4, 'name' => 'Klinik Pamela']]]),
            '*/api/v1/service-categories' => Http::response(['categories' => []]),
        ]);

        $this->withSession($this->staf('psikolog', ['professionalId' => 34]))->getJson('/dashboard/services?clinicId=4')
            ->assertOk()->assertJsonPath('services.0.doctorId', 34);
    }
}
```

Catatan: di sesi FE, resepsionis dipetakan ke peran `admin` (`AuthController`, cabang `str_contains($raw, 'receptionist') => 'admin'`), jadi FE tidak bisa membedakannya. Penolakan resepsionis dijaga BE (`canEdit` menolak RECEPTIONIST → 403), dan FE meneruskannya sebagai "Peran Anda tidak berwenang…". Tes di atas memakai peran non-staf (`pasien`), yang harus berakhir 403 tanpa panggilan ke backend. Kalau `withSession` dengan peran itu membuat `profilOperasional()` mengembalikan null, hasilnya tetap 403 dari `penulis()`.

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `... phpunit --no-coverage --filter PaketLayananTest`
Expected: FAIL. Rutenya 404, dan `doctorId` tidak ada di baris layanan.

- [ ] **Step 3: Implementasi controller**

```php
<?php
// app/Http/Controllers/ServicePackageController.php

namespace App\Http\Controllers;

use App\Services\ApiException;
use App\Services\PraktiquApi;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * Paket sesi di dasbor (spec BE docs/superpowers/specs/2026-12-08-paket-sesi-design.md §2).
 *
 * Penerus tipis ke /api/v1/service-packages. Siapa boleh menyentuh paket mana dijaga
 * backend (psikolog hanya miliknya, admin hanya kliniknya, di luar cakupan = 404). Di sini
 * hanya bentuk dasar, dengan batas yang SAMA dengan backend, supaya salah ketik ditolak
 * dengan kalimat Indonesia tanpa satu panggilan pun.
 */
class ServicePackageController extends Controller
{
    public function __construct(private readonly PraktiquApi $api) {}

    /** Peran yang boleh mengelola paket: psikolog untuk paketnya sendiri, admin, super. */
    private function penulis(): ?array
    {
        $p = AuthController::profilOperasional();

        return in_array($p['role'] ?? null, ['super', 'admin', 'psikolog'], true) ? $p : null;
    }

    private function tolak(): JsonResponse
    {
        return response()->json(['message' => 'Peran Anda tidak boleh mengelola paket sesi.'], 403);
    }

    /** GET /dashboard/paket?clinicId= */
    public function index(Request $request): JsonResponse
    {
        if (! $this->penulis()) {
            return $this->tolak();
        }
        $query = ['includeInactive' => 'true'];
        $klinik = $request->query('clinicId');
        if (is_string($klinik) && ctype_digit($klinik)) {
            $query['clinicId'] = $klinik;
        }

        try {
            $hasil = $this->api->get('api/v1/service-packages', $query);
        } catch (ApiException $e) {
            return $this->gagal($e, 'Paket gagal dimuat.');
        }

        return response()->json([
            'paket' => is_array($hasil['packages'] ?? null) ? array_values($hasil['packages']) : [],
        ]);
    }

    /** POST /dashboard/paket */
    public function store(Request $request): JsonResponse
    {
        if (! $this->penulis()) {
            return $this->tolak();
        }
        $data = $this->validasi($request, baru: true);

        return $this->teruskan(fn () => $this->api->post('api/v1/service-packages', $this->payload($data, true)), 'Paket ditambahkan.');
    }

    /** PUT /dashboard/paket/{id} */
    public function update(Request $request, string $id): JsonResponse
    {
        if (! $this->penulis()) {
            return $this->tolak();
        }
        $data = $this->validasi($request, baru: false);

        return $this->teruskan(
            fn () => $this->api->call('PUT', "api/v1/service-packages/{$id}", [], $this->payload($data, false)),
            'Paket diperbarui.',
        );
    }

    /** DELETE /dashboard/paket/{id} */
    public function destroy(string $id): JsonResponse
    {
        if (! $this->penulis()) {
            return $this->tolak();
        }

        return $this->teruskan(fn () => $this->api->call('DELETE', "api/v1/service-packages/{$id}"), 'Paket dihapus.');
    }

    private function validasi(Request $request, bool $baru): array
    {
        return $request->validate(($baru ? [
            'doctorId' => ['nullable', 'integer', 'min:1'],
            'clinicId' => ['nullable', 'integer', 'min:1'],
        ] : []) + [
            'name' => ['required', 'string', 'min:2', 'max:150'],
            'items' => ['required', 'array', 'min:1', 'max:10'],
            'items.*.mappingId' => ['required', 'integer', 'min:1'],
            'items.*.quantity' => ['required', 'integer', 'min:1', 'max:20'],
            'price' => ['nullable', 'required_without:priceUsd', 'integer', 'min:0'],
            'priceUsd' => ['nullable', 'required_without:price', 'string', 'regex:/^\d{1,6}(\.\d{1,2})?$/'],
            'validityDays' => ['nullable', 'integer', 'min:1', 'max:730'],
            // Batas yang sama dengan keterangan program (ServiceController).
            'description' => ['sometimes', 'nullable', 'string', function (string $atribut, mixed $nilai, \Closure $gagal) {
                $teks = ServiceController::rapikanKeterangan((string) $nilai);
                if (ServiceController::hitungKata($teks) > 200) {
                    $gagal('Keterangan program maksimal 200 kata.');
                } elseif (mb_strlen($teks) > 2000) {
                    $gagal('Keterangan program maksimal 2000 karakter.');
                }
            }],
            'isActive' => ['required', 'boolean'],
            'isPublic' => ['required', 'boolean'],
        ], [
            'name.required' => 'Nama paket wajib diisi.',
            'name.min' => 'Nama paket 2–150 karakter.',
            'name.max' => 'Nama paket 2–150 karakter.',
            'items.required' => 'Paket harus berisi minimal satu layanan.',
            'items.min' => 'Paket harus berisi minimal satu layanan.',
            'items.max' => 'Paket berisi paling banyak 10 layanan.',
            'items.*.mappingId.required' => 'Pilih layanan untuk setiap baris isi paket.',
            'items.*.quantity.min' => 'Jumlah sesi per layanan 1–20.',
            'items.*.quantity.max' => 'Jumlah sesi per layanan 1–20.',
            'price.required_without' => 'Harga paket wajib diisi.',
            'priceUsd.required_without' => 'Harga paket wajib diisi.',
            'priceUsd.regex' => 'Harga dolar maksimal 2 angka di belakang koma, mis. 90 atau 90.50.',
            'validityDays.min' => 'Masa berlaku 1–730 hari, atau kosongkan.',
            'validityDays.max' => 'Masa berlaku 1–730 hari, atau kosongkan.',
        ]);
    }

    /**
     * Badan untuk backend. Psikolog dan klinik hanya dikirim saat membuat: PUT backend
     * tidak mengenalnya. `validityDays` selalu dikirim; null berarti tanpa masa berlaku.
     */
    private function payload(array $data, bool $baru): array
    {
        $b = [
            'name' => trim((string) preg_replace('/\s+/u', ' ', (string) $data['name'])),
            'items' => array_map(fn (array $i) => [
                'mappingId' => (int) $i['mappingId'],
                'quantity' => (int) $i['quantity'],
            ], array_values($data['items'])),
            'isActive' => (bool) $data['isActive'],
            'isPublic' => (bool) $data['isPublic'],
            'validityDays' => isset($data['validityDays']) ? (int) $data['validityDays'] : null,
        ];
        // Tepat satu: backend menolak keduanya sekaligus.
        if (isset($data['priceUsd']) && $data['priceUsd'] !== '') {
            $b['priceUsd'] = (string) $data['priceUsd'];
        } else {
            $b['price'] = (int) ($data['price'] ?? 0);
        }
        if (array_key_exists('description', $data)) {
            $b['description'] = ServiceController::rapikanKeterangan((string) ($data['description'] ?? ''));
        }
        if ($baru) {
            foreach (['doctorId', 'clinicId'] as $k) {
                if (isset($data[$k])) {
                    $b[$k] = (int) $data[$k];
                }
            }
        }

        return $b;
    }

    private function teruskan(callable $panggil, string $sukses): JsonResponse
    {
        try {
            $hasil = $panggil();
        } catch (ApiException $e) {
            return $this->gagal($e, 'Paket gagal disimpan.');
        }

        return response()->json(['message' => $sukses, 'paket' => is_array($hasil) ? $hasil : null]);
    }

    private function gagal(ApiException $e, string $bawaan): JsonResponse
    {
        if ($e->status === 401) {
            return response()->json(['message' => 'Sesi Anda berakhir. Silakan masuk lagi.'], 401);
        }
        $body = is_array($e->body) ? $e->body : [];
        // "HTTP 409" bukan kalimat: placeholder PraktiquApi saat backend tidak mengirim apa pun.
        $pesan = preg_match('/^HTTP \d+$/', $e->getMessage()) ? '' : $e->getMessage();
        $detail = is_string($body['detail'] ?? null) ? $body['detail'] : $pesan;

        return response()->json([
            'message' => match ($e->status) {
                403 => 'Peran Anda tidak berwenang mengelola paket ini.',
                404 => 'Paket ini tidak ditemukan, atau bukan milik klinik Anda.',
                409 => $detail ?: 'Paket ini sudah pernah dibeli, jadi tidak bisa dihapus. Nonaktifkan saja.',
                422, 400 => ($detail ?: 'Sistem menolak data paket ini.').ResourceController::rincianValidasi($e->body),
                default => $detail ?: $bawaan,
            },
        ], self::UPSTREAM_REJECTED);
    }
}
```

Sebelum menjalankan, cek di `ServiceController` atau `ResourceController` apakah `ApiException` punya properti publik `status` dan `body`, dan apakah `ResourceController::rincianValidasi` publik statis. Keduanya sudah dipakai `ServiceController::teruskan`, jadi seharusnya sama.

- [ ] **Step 4: Rute dan `doctorId` pada baris layanan**

Di `routes/web.php`, tambahkan setelah baris `Route::delete('/dashboard/layanan/{id}', [ServiceController::class, 'destroy'])->whereNumber('id');`:

```php
    Route::get('/dashboard/paket', [ServicePackageController::class, 'index']);
    Route::post('/dashboard/paket', [ServicePackageController::class, 'store']);
    Route::put('/dashboard/paket/{id}', [ServicePackageController::class, 'update'])->where('id', '[a-z0-9]{10,40}');
    Route::delete('/dashboard/paket/{id}', [ServicePackageController::class, 'destroy'])->where('id', '[a-z0-9]{10,40}');
```

dan tambahkan `use App\Http\Controllers\ServicePackageController;` di samping `use App\Http\Controllers\ServiceController;`.

Di `app/Http/Controllers/DashboardController.php`, di dalam `mapLayanan`, tambahkan setelah baris `'clinicId' => is_numeric($r['clinicId'] ?? null) ? (int) $r['clinicId'] : null,`:

```php
            // Psikolog baris ini: form Paket memilih layanan per psikolog (2026-12-08).
            'doctorId' => is_numeric($r['doctorId'] ?? null) ? (int) $r['doctorId'] : null,
```

Kalau baris `'clinicId' => …` itu muncul lebih dari sekali di berkas, pakai yang berada di dalam fungsi `mapLayanan`.

- [ ] **Step 5: Jalankan, pastikan lolos, lalu tes terkait**

Run: `... phpunit --no-coverage --filter 'PaketLayananTest|ServiceCrudTest|DashboardServicesTest|DashboardFieldMappingTest'`
Expected: PASS. Kalau `DashboardFieldMappingTest` mengunci daftar kunci baris layanan secara persis, tambahkan `doctorId` ke daftar yang diharapkan.

- [ ] **Step 6: Commit**

```bash
git add app/Http/Controllers/ServicePackageController.php routes/web.php app/Http/Controllers/DashboardController.php tests/Feature/PaketLayananTest.php
git commit -m "feat(paket-sesi): penerus /dashboard/paket dan doctorId pada baris layanan

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Tab Paket di halaman Services

**Files:**
- Modify: `resources/views/dashboard.blade.php`
- Test: `tests/js/paket-layanan.test.mjs`

**Interfaces:**
- Consumes:
  - `/dashboard/paket` (Task 6)
  - baris `this.services`: `id`, `name`, `doctor`, `doctorId`, `clinicId`, `clinic`, `duration`, `rawPrice`, `priceUsd`, `active`, `durasiOpsi[{id, rawDuration, rawPrice, priceUsd}]`
  - `this.svcClinic`, `this.role`, `this.peranUi`, `this.klinikPraktik`, `this.uang()`, `this.pakaiDolar()`, `this.showToast()`, variabel `csrf`
- Produces:
  - State: `svcTab`, `paket`, `paketLoading`, `paketError`, `paketModal`, `paketBusy`, `paketFormError`, `paketHapus`, `paketForm`
  - Metode/getter: `bukaTabPaket()`, `loadPaket()`, `get paketPsikolog`, `get paketKlinik`, `get paketLayananPilihan`, `get paketHargaNormal`, `get paketTotalSesi`, `get paketKataKeterangan`, `get paketBolehSimpan`, `bukaPaket(p)`, `tutupPaket()`, `tambahItemPaket()`, `hapusItemPaket(i)`, `simpanPaket()`, `hapusPaket(p)`, `hargaPaket(p)`

- [ ] **Step 1: Tulis tes JS yang gagal**

```js
// tests/js/paket-layanan.test.mjs
// Tab Paket di halaman Services, pada komponen dashApp() yang SEBENARNYA.
//
// Yang dibuktikan:
//  - pilihan layanan form paket hanya milik psikolog dan klinik paket, termasuk opsi durasinya;
//  - harga normal dan total sesi dihitung dari isi;
//  - tombol Simpan mati tanpa isi, di atas 20 sesi, atau keterangan > 200 kata;
//  - simpan mengirim badan yang benar untuk Tambah (dengan psikolog/klinik) dan Ubah (tanpa).
//
// Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md (repo backend) §2

import { runInThisContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import { skripDashApp } from './_skrip-dashboard.mjs';

globalThis.window = globalThis;

const payloadHalaman = { role: 'super', profile: {}, patients: [], totals: {}, sessions: [], clinics: [], doctors: [] };
globalThis.document = {
  getElementById: (id) => (id === 'dash-payload' ? { textContent: JSON.stringify(payloadHalaman) } : null),
  querySelector: () => ({ content: 'csrf' }),
  createElement: () => ({ click() {}, remove() {} }),
  body: { appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {} };

let terkirim = [];
globalThis.fetch = (url, init = {}) => {
  terkirim.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null, method: init.method || 'GET' });
  return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, paket: [] }) });
};
const tenang = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

runInThisContext(readFileSync(new URL('../../public/js/jadwal-mingguan.js', import.meta.url), 'utf8'));
runInThisContext(skripDashApp);

let gagal = 0;
const cek = (nama, ok, info = '') => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${nama}${ok ? '' : '  ' + info}`);
  if (!ok) gagal++;
};

const layanan = [
  { id: 501, name: 'Tes Psikologi', doctor: 'Dianda', doctorId: 34, clinicId: 4, clinic: 'Klinik A', duration: '120 mnt', rawPrice: 300000, priceUsd: null, active: true, durasiOpsi: [] },
  { id: 502, name: 'Konseling', doctor: 'Dianda', doctorId: 34, clinicId: 4, clinic: 'Klinik A', duration: '60 mnt', rawPrice: 425000, priceUsd: null, active: true,
    durasiOpsi: [{ id: 602, rawDuration: 90, rawPrice: 600000, priceUsd: null }] },
  { id: 503, name: 'Konseling', doctor: 'Budi', doctorId: 35, clinicId: 4, clinic: 'Klinik A', duration: '60 mnt', rawPrice: 400000, priceUsd: null, active: true, durasiOpsi: [] },
  { id: 504, name: 'Nonaktif', doctor: 'Dianda', doctorId: 34, clinicId: 4, clinic: 'Klinik A', duration: '60 mnt', rawPrice: 1, priceUsd: null, active: false, durasiOpsi: [] },
];

const app = () => {
  const a = window.dashApp();
  a.showToast = () => {};
  a.services = layanan;
  a.svcClinic = { id: 4, name: 'Klinik A' };
  return a;
};

// ── pilihan dan hitungan ──
const a1 = app();
a1.bukaPaket(null);
a1.paketForm.doctorId = 34;
const pilihan = a1.paketLayananPilihan.map((p) => p.mappingId);
cek('pilihan hanya layanan aktif psikolog itu, plus opsi durasinya', JSON.stringify(pilihan) === JSON.stringify([501, 502, 602]), JSON.stringify(pilihan));
cek('psikolog yang bisa dipilih: unik per doctorId', JSON.stringify(a1.paketPsikolog.map((d) => d.id)) === JSON.stringify([34, 35]), JSON.stringify(a1.paketPsikolog));

a1.paketForm.items = [{ mappingId: 501, quantity: 1 }, { mappingId: 502, quantity: 3 }];
cek('harga normal = Σ harga × jumlah', a1.paketHargaNormal === 1575000, String(a1.paketHargaNormal));
cek('total sesi', a1.paketTotalSesi === 4, String(a1.paketTotalSesi));

// ── gerbang simpan ──
a1.paketForm.name = 'Paket Terapi';
a1.paketForm.price = 1500000;
cek('paket lengkap boleh disimpan', a1.paketBolehSimpan === true);
a1.paketForm.items = [{ mappingId: 502, quantity: 21 }];
cek('lebih dari 20 sesi: Simpan mati', a1.paketBolehSimpan === false);
a1.paketForm.items = [];
cek('tanpa isi: Simpan mati', a1.paketBolehSimpan === false);
a1.paketForm.items = [{ mappingId: 502, quantity: 2 }];
a1.paketForm.description = Array.from({ length: 201 }, () => 'kata').join(' ');
cek('keterangan > 200 kata: Simpan mati', a1.paketBolehSimpan === false);

// ── simpan ──
const simpan = async (siap) => {
  terkirim = [];
  const a = app();
  siap(a);
  await a.simpanPaket();
  await tenang();
  return terkirim.find((t) => t.url.startsWith('/dashboard/paket') && t.method !== 'GET');
};

const tambah = await simpan((a) => {
  a.bukaPaket(null);
  Object.assign(a.paketForm, {
    doctorId: 34, name: 'Paket Terapi', price: 1500000, validityDays: 90, description: 'Halo',
    items: [{ mappingId: 501, quantity: 1 }, { mappingId: 502, quantity: 3 }],
  });
});
cek('Tambah: POST ke /dashboard/paket', tambah && tambah.method === 'POST' && tambah.url === '/dashboard/paket', JSON.stringify(tambah));
cek('Tambah: membawa psikolog dan klinik super', tambah && tambah.body.doctorId === 34 && tambah.body.clinicId === 4, JSON.stringify(tambah && tambah.body));
cek('Tambah: isi, harga, masa berlaku, keterangan',
  tambah && JSON.stringify(tambah.body.items) === JSON.stringify([{ mappingId: 501, quantity: 1 }, { mappingId: 502, quantity: 3 }])
  && tambah.body.price === 1500000 && tambah.body.validityDays === 90 && tambah.body.description === 'Halo' && !('priceUsd' in tambah.body),
  JSON.stringify(tambah && tambah.body));

const ubah = await simpan((a) => {
  a.bukaPaket({
    id: 'pkg1', doctorId: 34, clinicId: 4, name: 'Paket Lama', price: 1000000, priceUsd: null, validityDays: null,
    description: null, isActive: true, isPublic: false, hasPurchases: true,
    items: [{ mappingId: 502, quantity: 4 }],
  });
});
cek('Ubah: PUT ke /dashboard/paket/pkg1', ubah && ubah.method === 'PUT' && ubah.url === '/dashboard/paket/pkg1', JSON.stringify(ubah));
cek('Ubah: tanpa psikolog/klinik, masa berlaku kosong = null, status ikut',
  ubah && !('doctorId' in ubah.body) && !('clinicId' in ubah.body) && ubah.body.validityDays === null && ubah.body.isPublic === false && ubah.body.description === '',
  JSON.stringify(ubah && ubah.body));

console.log(gagal === 0 ? '\nsemua lolos' : `\n${gagal} gagal`);
process.exit(gagal === 0 ? 0 : 1);
```

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `node tests/js/paket-layanan.test.mjs`
Expected: galat atau baris FAIL (`bukaPaket is not a function`).

- [ ] **Step 3: State dan metode di `dashApp`**

(a) Tambahkan baris baru tepat **setelah** baris state `svcForm: { id: null, name: "", …` (baris itu sendiri tidak diubah):

```js
    // Paket sesi (2026-12-08): tab kedua di halaman Services.
    svcTab: "layanan", paket: [], paketLoading: false, paketError: "", paketModal: false, paketBusy: false,
    paketFormError: "", paketHapus: null,
    paketForm: { id: null, doctorId: "", clinicId: "", name: "", items: [], price: 0, priceUsd: "", validityDays: "",
      description: "", isActive: true, isPublic: true, hasPurchases: false },
```

(b) Di `loadServices(clinic)`, ganti baris

```js
        this.svcLoaded = true;
```

dengan

```js
        this.svcLoaded = true;
        if (this.svcTab === "paket") this.loadPaket();
```

Kalau `this.svcLoaded = true;` muncul lebih dari sekali di berkas, pakai yang ada di dalam `loadServices`.

(c) Tambahkan blok berikut tepat **sebelum** baris komentar `    // ── Tambah / ubah / hapus layanan ────`:

```js
    // ── Paket sesi (2026-12-08) ──────────────────────────────────────────
    // Spec backend docs/superpowers/specs/2026-12-08-paket-sesi-design.md.
    // Pilihan isi paket diambil dari baris layanan yang sudah dimuat untuk
    // klinik ini, jadi tab Paket tidak butuh permintaan layanan tambahan.
    bukaTabPaket() { this.svcTab = "paket"; this.loadPaket(); },
    async loadPaket() {
      this.paketLoading = true; this.paketError = "";
      try {
        const qs = this.svcClinic ? `?clinicId=${encodeURIComponent(this.svcClinic.id)}` : "";
        const res = await fetch(`/dashboard/paket${qs}`, { headers: { "Accept": "application/json" } });
        const json = await res.json().catch(() => null);
        if (!res.ok) throw new Error((json && json.message) || "HTTP " + res.status);
        this.paket = Array.isArray(json && json.paket) ? json.paket : [];
      } catch (e) {
        this.paketError = e.message || "Gagal memuat paket.";
      } finally { this.paketLoading = false; }
    },
    // Psikolog yang punya layanan di klinik yang sedang dibuka.
    get paketPsikolog() {
      const unik = new Map();
      for (const r of this.services) {
        if (r.doctorId != null && !unik.has(String(r.doctorId))) unik.set(String(r.doctorId), { id: r.doctorId, name: r.doctor });
      }
      return [...unik.values()];
    },
    // Klinik praktik psikolog yang sedang masuk; peran lain kliniknya sudah pasti.
    get paketKlinik() { return this.peranUi === "psikolog" ? (this.klinikPraktik || []) : []; },
    // Layanan aktif milik psikolog (dan klinik) paket, plus opsi durasinya.
    get paketLayananPilihan() {
      const f = this.paketForm;
      const out = [];
      for (const r of this.services) {
        if (r.active === false) continue;
        if (this.peranUi !== "psikolog" && String(r.doctorId) !== String(f.doctorId)) continue;
        if (f.clinicId !== "" && f.clinicId != null && r.clinicId != null && String(r.clinicId) !== String(f.clinicId)) continue;
        out.push({ mappingId: r.id, label: `${r.name} · ${r.duration}`, price: r.rawPrice, priceUsd: r.priceUsd ?? null });
        for (const o of (r.durasiOpsi || [])) {
          out.push({ mappingId: o.id, label: `${r.name} (${o.rawDuration} menit)`, price: o.rawPrice, priceUsd: o.priceUsd ?? null });
        }
      }
      return out;
    },
    get paketHargaNormal() {
      const harga = new Map(this.paketLayananPilihan.map((p) => [String(p.mappingId), Number(p.price) || 0]));
      return this.paketForm.items.reduce((s, it) => s + (Number(it.quantity) || 0) * (harga.get(String(it.mappingId)) || 0), 0);
    },
    get paketTotalSesi() { return this.paketForm.items.reduce((s, it) => s + (Number(it.quantity) || 0), 0); },
    // Perapian dan hitungan yang sama dengan keterangan program layanan (dan backend).
    get paketKataKeterangan() {
      const t = String(this.paketForm.description || "").replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
      return t === "" ? 0 : t.split(/\s+/u).length;
    },
    get paketBolehSimpan() {
      const f = this.paketForm;
      if (this.paketBusy) return false;
      if (String(f.name || "").trim().length < 2) return false;
      if (f.items.length === 0 || f.items.length > 10) return false;
      if (f.items.some((it) => !it.mappingId || !(Number(it.quantity) >= 1 && Number(it.quantity) <= 20))) return false;
      if (this.paketTotalSesi > 20) return false;
      if (this.paketKataKeterangan > 200) return false;
      if (!f.id && this.peranUi !== "psikolog" && !f.doctorId) return false;
      return true;
    },
    bukaPaket(p) {
      this.paketFormError = ""; this.paketHapus = null;
      this.paketForm = p
        ? { id: p.id, doctorId: p.doctorId, clinicId: p.clinicId, name: p.name,
            items: (p.items || []).map((i) => ({ mappingId: i.mappingId, quantity: i.quantity })),
            price: p.price ?? 0, priceUsd: p.priceUsd ?? "", validityDays: p.validityDays ?? "",
            description: typeof p.description === "string" ? p.description : "",
            isActive: p.isActive !== false, isPublic: p.isPublic !== false, hasPurchases: !!p.hasPurchases }
        : { id: null,
            doctorId: this.paketPsikolog.length === 1 ? this.paketPsikolog[0].id : "",
            clinicId: this.svcClinic ? this.svcClinic.id : (this.paketKlinik.length === 1 ? this.paketKlinik[0].id : ""),
            name: "", items: [{ mappingId: "", quantity: 1 }], price: 0, priceUsd: "", validityDays: "",
            description: "", isActive: true, isPublic: true, hasPurchases: false };
      this.paketModal = true;
    },
    tutupPaket() { this.paketModal = false; this.paketFormError = ""; },
    tambahItemPaket() { if (this.paketForm.items.length < 10) this.paketForm.items.push({ mappingId: "", quantity: 1 }); },
    hapusItemPaket(i) { this.paketForm.items.splice(i, 1); },
    hargaPaket(p) { return p.priceUsd && this.pakaiDolar() ? "$" + p.priceUsd : this.uang(p.price); },
    async simpanPaket() {
      if (!this.paketBolehSimpan) return;
      this.paketBusy = true; this.paketFormError = "";
      const f = this.paketForm;
      try {
        const badan = {
          name: f.name,
          items: f.items.map((it) => ({ mappingId: Number(it.mappingId), quantity: Number(it.quantity) })),
          validityDays: f.validityDays === "" || f.validityDays == null ? null : Number(f.validityDays),
          description: f.description || "",
          isActive: !!f.isActive,
          isPublic: !!f.isPublic,
        };
        // Tepat satu harga, sesuai mata uang klinik — backend menolak keduanya.
        if (this.pakaiDolar()) badan.priceUsd = String(f.priceUsd ?? ""); else badan.price = Number(f.price) || 0;
        if (!f.id) {
          if (this.peranUi !== "psikolog" && f.doctorId) badan.doctorId = Number(f.doctorId);
          if (f.clinicId !== "" && f.clinicId != null) badan.clinicId = Number(f.clinicId);
        }
        const res = await fetch(f.id ? `/dashboard/paket/${f.id}` : "/dashboard/paket", {
          method: f.id ? "PUT" : "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-TOKEN": csrf, "Accept": "application/json" },
          body: JSON.stringify(badan),
        });
        const json = await res.json().catch(() => null);
        if (!res.ok) throw new Error(
          (json && json.errors && Object.values(json.errors)[0][0]) || (json && json.message) || "Paket gagal disimpan."
        );
        this.paketModal = false;
        this.showToast(json.message || "Paket disimpan");
        this.loadPaket();
      } catch (e) {
        this.paketFormError = e.message;
      } finally { this.paketBusy = false; }
    },
    async hapusPaket(p) {
      this.paketBusy = true; this.paketError = "";
      try {
        const res = await fetch(`/dashboard/paket/${p.id}`, {
          method: "DELETE", headers: { "X-CSRF-TOKEN": csrf, "Accept": "application/json" },
        });
        const json = await res.json().catch(() => null);
        if (!res.ok) throw new Error((json && json.message) || "Paket gagal dihapus.");
        this.paketHapus = null;
        this.showToast(json.message || "Paket dihapus");
        this.loadPaket();
      } catch (e) {
        this.paketError = e.message;
      } finally { this.paketBusy = false; }
    },
```

- [ ] **Step 4: Markup**

(a) **Tombol Tambah di kepala halaman.** Ganti

```html
            <button class="btn-red" @click="bukaLayanan(null)"><x-icon name="plus" :size="16" :sw="2.2"/>Add Service</button>
```

dengan

```html
            <button class="btn-red" x-show="svcTab === 'layanan'" @click="bukaLayanan(null)"><x-icon name="plus" :size="16" :sw="2.2"/>Add Service</button>
            <button class="btn-red" x-show="svcTab === 'paket'" @click="bukaPaket(null)"><x-icon name="plus" :size="16" :sw="2.2"/>Tambah Paket</button>
```

(b) **Tab.** Tambahkan tepat setelah blok berikut (yang berisi placeholder "Cari layanan"):

```html
            <div class="search-box"><x-icon name="search" :size="16" :sw="2" stroke="#9499AE"/><input x-model="search" placeholder="Cari layanan"></div>
          </div>
```

blok:

```html

          {{-- Layanan | Paket (2026-12-08). Paket memakai baris layanan yang
               sudah dimuat untuk klinik ini sebagai pilihan isinya. --}}
          <div role="tablist" style="display:flex;gap:6px;margin-bottom:16px;border-bottom:1px solid #ECEEF3">
            <button type="button" role="tab" :aria-selected="svcTab === 'layanan' ? 'true' : 'false'" @click="svcTab = 'layanan'"
                    style="background:none;border:0;padding:10px 14px;font-size:13.5px;font-weight:700;cursor:pointer;margin-bottom:-1px"
                    :style="{ color: svcTab === 'layanan' ? '#425FAD' : '#8A90A6', borderBottom: svcTab === 'layanan' ? '2px solid #425FAD' : '2px solid transparent' }">Layanan</button>
            <button type="button" role="tab" :aria-selected="svcTab === 'paket' ? 'true' : 'false'" @click="bukaTabPaket()"
                    style="background:none;border:0;padding:10px 14px;font-size:13.5px;font-weight:700;cursor:pointer;margin-bottom:-1px"
                    :style="{ color: svcTab === 'paket' ? '#425FAD' : '#8A90A6', borderBottom: svcTab === 'paket' ? '2px solid #425FAD' : '2px solid transparent' }">Paket</button>
          </div>
```

(c) **Bungkus isi tab Layanan.** Ganti baris

```html
          <div x-show="svcLoading" style="font-size:13px;color:#9499AE;text-align:center;padding:40px">
```

dengan

```html
          <div x-show="svcTab === 'layanan'">
          <div x-show="svcLoading" style="font-size:13px;color:#9499AE;text-align:center;padding:40px">
```

(d) **Tutup bungkus, lalu panel Paket.** Ganti

```html
          </div>
        </div>
      </div>

      {{-- ═══ DOCTOR SESSIONS ═══ --}}
```

dengan

```html
          </div>
          </div>

          {{-- ═══ PAKET (2026-12-08) ═══ --}}
          <div x-show="svcTab === 'paket'">
            <div x-show="paketLoading" style="font-size:13px;color:#9499AE;text-align:center;padding:40px">Memuat paket…</div>
            <div x-show="paketError" style="background:#FDECEC;color:#B3261E;font-size:12.5px;padding:10px 12px;border-radius:10px;line-height:1.5;margin-bottom:14px" x-text="paketError"></div>
            <div x-show="!paketLoading && !paketError && paket.length === 0" style="font-size:13px;color:#9499AE;text-align:center;padding:40px;line-height:1.6">
              Belum ada paket. Klik <b>Tambah Paket</b> untuk menyusun beberapa sesi dengan satu harga.
            </div>
            <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:16px">
              <template x-for="p in paket" :key="p.id">
                <div style="background:#fff;border:1px solid #ECEEF3;border-radius:16px;padding:20px;box-shadow:0 1px 2px rgba(30,40,80,.04);display:flex;flex-direction:column;gap:10px">
                  <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px">
                    <div style="font-size:15.5px;font-weight:800;color:#1E2236;overflow-wrap:anywhere" x-text="p.name"></div>
                    <span style="flex:none;font-size:11.5px;font-weight:700;color:#425FAD;background:#ECEFFB;border-radius:99px;padding:4px 10px" x-text="p.totalSessions + ' sesi'"></span>
                  </div>
                  <div style="font-size:12.5px;color:#6B7090;line-height:1.5" x-text="(p.items || []).map((i) => i.quantity + '× ' + i.name).join(' · ')"></div>
                  <div style="display:flex;align-items:baseline;gap:10px;flex-wrap:wrap">
                    <div style="font-size:18px;font-weight:800;color:#425FAD" x-text="hargaPaket(p)"></div>
                    <div x-show="p.savings > 0" style="font-size:12px;font-weight:700;color:#1F8A4C" x-text="'Hemat ' + uang(p.savings)"></div>
                  </div>
                  <div style="font-size:12px;color:#8A90A6" x-text="p.validityDays ? ('Berlaku ' + p.validityDays + ' hari sejak dibeli') : 'Tanpa masa berlaku'"></div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap">
                    <span x-show="!p.isActive" style="font-size:11.5px;font-weight:700;color:#8A6A1F;background:#FFF6E5;border-radius:99px;padding:3px 9px">Nonaktif</span>
                    <span x-show="p.isActive && !p.isPublic" style="font-size:11.5px;font-weight:700;color:#6B7090;background:#F1F2F6;border-radius:99px;padding:3px 9px">Tidak tampil di booking</span>
                    <span x-show="(p.items || []).some((i) => !i.available)" style="font-size:11.5px;font-weight:700;color:#B3261E;background:#FDECEC;border-radius:99px;padding:3px 9px">Ada layanan nonaktif</span>
                  </div>
                  <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:4px">
                    <button class="btn-white" style="padding:6px 14px;font-size:12.5px" @click="bukaPaket(p)">Ubah</button>
                    <button class="btn-white" style="padding:6px 14px;font-size:12.5px;color:#B3261E" x-show="!p.hasPurchases && paketHapus !== p.id" @click="paketHapus = p.id">Hapus</button>
                  </div>
                  <div x-show="paketHapus === p.id" style="padding:11px 12px;border:1px solid #F3D9A6;background:#FDF7EA;border-radius:11px;font-size:12.5px;color:#6B5626;line-height:1.5">
                    Hapus paket ini? Klien tidak bisa membelinya lagi.
                    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:8px">
                      <button class="btn-white" style="padding:6px 12px;font-size:12.5px" :disabled="paketBusy" @click="paketHapus = null">Batal</button>
                      <button class="btn-red" style="padding:6px 12px;font-size:12.5px" :disabled="paketBusy" @click="hapusPaket(p)">Hapus</button>
                    </div>
                  </div>
                </div>
              </template>
            </div>
          </div>
        </div>
      </div>

      {{-- ═══ DOCTOR SESSIONS ═══ --}}
```

(e) **Modal form paket.** Tambahkan tepat **sebelum** baris `      <div class="fx" x-show="svcModal" x-cloak`:

```html
      {{-- Form paket sesi (2026-12-08). Isi paket dipilih dari layanan psikolog
           paket di klinik ini; perubahan hanya berlaku untuk pembelian berikutnya. --}}
      <div class="fx" x-show="paketModal" x-cloak
           style="position:fixed;inset:0;z-index:60;background:rgba(19,25,48,.55);align-items:center;justify-content:center;padding:24px">
        <div @click.outside="tutupPaket()" x-trap="!!paketModal" role="dialog" aria-modal="true" aria-labelledby="paket-judul"
             style="width:100%;max-width:600px;max-height:92vh;overflow-y:auto;background:#fff;border-radius:20px;padding:26px;box-shadow:0 30px 70px -30px rgba(19,25,48,.8)">
          <div id="paket-judul" style="font-size:19px;font-weight:800;color:#1E2236" x-text="paketForm.id ? 'Ubah paket' : 'Tambah paket'"></div>
          <div x-show="paketForm.hasPurchases" style="margin-top:8px;background:#FFF6E5;color:#8A6A1F;font-size:12.5px;padding:9px 12px;border-radius:10px;line-height:1.5">
            Paket ini sudah pernah dibeli. Perubahan hanya berlaku untuk pembelian berikutnya.
          </div>
          <form @submit.prevent="simpanPaket()" style="margin-top:16px;display:flex;flex-direction:column;gap:14px">
            <div x-show="!paketForm.id && peranUi !== 'psikolog'">
              <label class="lbl" for="paket-psikolog" style="margin-bottom:7px">Psikolog <span style="color:#E0594E">*</span></label>
              <select id="paket-psikolog" class="inp inp-blue" x-model.number="paketForm.doctorId" @change="paketForm.items = [{ mappingId: '', quantity: 1 }]">
                <option value="" disabled>— pilih psikolog —</option>
                <template x-for="d in paketPsikolog" :key="d.id"><option :value="d.id" x-text="d.name"></option></template>
              </select>
            </div>
            <div x-show="!paketForm.id && peranUi === 'psikolog' && paketKlinik.length > 1">
              <label class="lbl" for="paket-klinik" style="margin-bottom:7px">Klinik <span style="color:#E0594E">*</span></label>
              <select id="paket-klinik" class="inp inp-blue" x-model.number="paketForm.clinicId" @change="paketForm.items = [{ mappingId: '', quantity: 1 }]">
                <option value="" disabled>— pilih klinik —</option>
                <template x-for="k in paketKlinik" :key="k.id"><option :value="k.id" x-text="k.name"></option></template>
              </select>
            </div>
            <div>
              <label class="lbl" for="paket-nama" style="margin-bottom:7px">Nama paket <span style="color:#E0594E">*</span></label>
              <input id="paket-nama" class="inp inp-blue" x-model="paketForm.name" placeholder="mis. Paket Terapi 4 Sesi" required>
            </div>
            <div>
              <label class="lbl" style="margin-bottom:7px">Isi paket <span style="color:#E0594E">*</span></label>
              <template x-for="(it, i) in paketForm.items" :key="i">
                <div style="display:grid;grid-template-columns:1fr 90px auto;gap:10px;margin-bottom:8px;align-items:center">
                  <select class="inp inp-blue" x-model.number="it.mappingId" :aria-label="'Layanan baris ' + (i + 1)">
                    <option value="" disabled>— pilih layanan —</option>
                    <template x-for="o in paketLayananPilihan" :key="o.mappingId"><option :value="o.mappingId" x-text="o.label"></option></template>
                  </select>
                  <input class="inp inp-blue" type="number" min="1" max="20" step="1" x-model.number="it.quantity" :aria-label="'Jumlah sesi baris ' + (i + 1)">
                  <button type="button" class="btn-white" @click="hapusItemPaket(i)" :aria-label="'Hapus baris ' + (i + 1)">Hapus</button>
                </div>
              </template>
              <button type="button" class="btn-white" x-show="paketForm.items.length < 10" @click="tambahItemPaket()">+ Tambah layanan</button>
              <div style="font-size:11.5px;color:#9499AE;margin-top:6px;line-height:1.5">
                Total <span x-text="paketTotalSesi"></span> sesi (maksimal 20). Layanan yang tidak tampil di halaman booking juga boleh dimasukkan.
              </div>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">
              <div>
                <label class="lbl" style="margin-bottom:7px"><span x-text="pakaiDolar() ? 'Harga paket (USD)' : 'Harga paket (Rp)'"></span> <span style="color:#E0594E">*</span></label>
                <input x-show="!pakaiDolar()" class="inp inp-blue" type="number" min="0" step="1000" x-model.number="paketForm.price" :required="!pakaiDolar()">
                <input x-show="pakaiDolar()" class="inp inp-blue" type="number" min="0" max="100000" step="0.01" x-model="paketForm.priceUsd" :required="pakaiDolar()" placeholder="0.00">
              </div>
              <div>
                <label class="lbl" for="paket-berlaku" style="margin-bottom:7px">Masa berlaku (hari)</label>
                <input id="paket-berlaku" class="inp inp-blue" type="number" min="1" max="730" step="1" x-model="paketForm.validityDays" placeholder="Kosong = tanpa batas">
              </div>
            </div>
            <div x-show="paketHargaNormal > 0" style="font-size:12.5px;color:#6B7090;margin-top:-6px">
              Harga normal <b x-text="uang(paketHargaNormal)"></b><span x-show="!pakaiDolar() && paketHargaNormal > (Number(paketForm.price) || 0)"> · klien hemat <b x-text="uang(paketHargaNormal - (Number(paketForm.price) || 0))"></b></span>
            </div>
            <div>
              <label class="lbl" for="paket-keterangan" style="margin-bottom:7px">Keterangan paket <span style="color:#9499AE;font-weight:500">(opsional)</span></label>
              <textarea id="paket-keterangan" class="inp inp-blue" rows="5" x-model="paketForm.description"
                        style="resize:vertical;line-height:1.5;min-height:100px"
                        placeholder="Mis. untuk siapa paket ini dan bagaimana sesi-sesinya berjalan."></textarea>
              <div style="font-size:11.5px;margin-top:5px" :style="{ color: paketKataKeterangan > 200 ? '#E0594E' : '#9499AE' }">
                <span x-text="paketKataKeterangan"></span> / 200 kata
              </div>
            </div>
            <div style="display:flex;gap:18px;flex-wrap:wrap;font-size:13px;color:#1E2236">
              <label style="display:flex;gap:8px;align-items:center;cursor:pointer"><input type="checkbox" x-model="paketForm.isActive"> Aktif</label>
              <label style="display:flex;gap:8px;align-items:center;cursor:pointer"><input type="checkbox" x-model="paketForm.isPublic"> Tampil di halaman booking</label>
            </div>
            <div x-show="paketFormError" style="background:#FDECEC;color:#B3261E;font-size:12.5px;padding:10px 12px;border-radius:10px;line-height:1.5" x-text="paketFormError"></div>
            <div style="display:flex;gap:10px;justify-content:flex-end">
              <button type="button" class="btn-white" @click="tutupPaket()">Batal</button>
              <button type="submit" class="btn-blue" :disabled="!paketBolehSimpan" x-text="paketBusy ? 'Menyimpan…' : (paketForm.id ? 'Simpan perubahan' : 'Tambah paket')"></button>
            </div>
          </form>
        </div>
      </div>

```

Kalau kelas `btn-blue` tidak ada atau tampil berbeda dari tombol simpan di form layanan, pakai kelas yang sama dengan tombol submit form layanan (cari `simpanLayanan()` di markup). Pastikan juga tidak ada `:style` string yang dipasangkan dengan `style=""` (`StyleBindingTest`).

- [ ] **Step 5: Jalankan tes**

```bash
node tests/js/paket-layanan.test.mjs
for f in tests/js/*.test.mjs; do node "$f" >/dev/null || echo "GAGAL $f"; done
docker run --rm -v "$PWD/..":/pf -v "$PWD/../main/vendor":/pf/paket-sesi/vendor -w /pf/paket-sesi php:8.4-cli php vendor/bin/phpunit --no-coverage 2>&1 | tail -5
```

Expected:
- `semua lolos`
- tidak ada baris `GAGAL`
- PHPUnit hanya menyisakan 11 kegagalan geo yang sudah ada sebelumnya, termasuk `StyleBindingTest` dan `FokusModalTest` yang tetap hijau

Kalau banyak tes tiba-tiba 500 dengan `(View: …dashboard.blade.php)`, kemungkinan ada nama direktif Blade di komentar baru. Baca isi galatnya dan perbaiki.

- [ ] **Step 6: Commit**

```bash
git add resources/views/dashboard.blade.php tests/js/paket-layanan.test.mjs
git commit -m "feat(paket-sesi): tab Paket di halaman Services

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Smoke test di browser

- [ ] Ikuti memori `fe-local-browser-smoke-test`. Ulangi juga setup yang dipakai untuk panduan keterangan program (stub backend, sesi tiruan, Playwright di image mcr dengan node host), memakai worktree `paket-sesi`.
- [ ] Stub `GET /api/v1/services*` dengan 3–4 layanan dua psikolog di satu klinik. Stub `GET /api/v1/service-packages*` sebagai daftar: kosong dulu, lalu satu paket. Stub POST/PUT/DELETE `service-packages` membalas 201/200.
- [ ] Periksa sebagai **admin klinik** dan **psikolog**. Sertakan tangkapan layar:
  1. Tab Layanan dan Paket berpindah. Tombol di kepala halaman berganti antara Add Service dan Tambah Paket.
  2. Form Tambah: psikolog bisa dipilih (admin), dan daftar layanan hanya milik psikolog itu, termasuk opsi durasi.
  3. Harga normal dan "klien hemat" berubah ketika isi dan harga diubah.
  4. Simpan mati tanpa isi atau di atas 20 sesi.
  5. Setelah simpan, kartu paket tampil dengan sesi, harga, hemat, dan masa berlaku.
  6. Ubah membuka form terisi. Hapus memunculkan konfirmasi.
  7. Tidak ada galat konsol.
- [ ] Tulis laporan ke `/tmp/claude-1000/-home-ahmad-projects-nextjs-appointment-praktiqu/<sesi>/scratchpad/smoke-paket/REPORT.md`. Kalau ada bug, laporkan (jangan diperbaiki di langkah ini).

---

## Rilis fase 1

1. Terapkan `prisma/manual/2026-12-08-paket-sesi.sql` di produksi (Hostinger, MariaDB). Di MariaDB, `ALTER TABLE … ADD COLUMN` bisa diganti `ADD COLUMN IF NOT EXISTS` saat dijalankan manual. Lakukan dengan izin pengguna.
2. Merge BE, lalu pastikan build Hostinger benar-benar jalan (`prisma generate` ada di skrip build). Cek `GET /api/v1/service-packages` dengan token staf.
3. Merge FE.
4. Belum ada perubahan apa pun bagi klien. Paket baru tampil di fase 2.
