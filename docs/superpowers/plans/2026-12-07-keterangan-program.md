# Keterangan Program — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Setiap layanan psikolog bisa diberi "keterangan program" berupa teks polos (maks 200 kata / 2.000 karakter). Teks ini diisi di form layanan dasbor, lalu tampil di kartu booking sebagai cuplikan 2 baris + pop-up "Selengkapnya".

**Architecture:** BE menyimpan teks di `wp_kc_service_doctor_mapping.extra` dengan kunci `praktiqu_description`, memakai pola baca-gabung-tulis yang sama dengan `praktiqu_price_usd`. Tidak ada SQL baru. BE menerima `description` di `POST/PUT /api/v1/services`, mengembalikannya di daftar dasbor, dan mengirimnya di `GET /public/professionals/{id}/services`; opsi durasi mewarisi teks induknya. FE (Laravel + Alpine) menambah textarea dengan penghitung kata, meneruskan field ke BE, dan merender cuplikan + pop-up. Field `desc` sebenarnya sudah dibaca `BookingApi` tapi selama ini kosong.

**Tech Stack:** BE Next.js 15 + Prisma + zod + vitest (repo `/home/ahmad/projects/nextjs-appointment-praktiqu`, cabang `feat/keterangan-program`). FE Laravel 12 + Alpine 3.14.9 + PHPUnit + tes node `tests/js/*.test.mjs` (worktree `/home/ahmad/projects/praktiqu-fe/keterangan-program`, cabang `feat/keterangan-program` dari `origin/main` af6e277).

**Spec:** `docs/superpowers/specs/2026-12-07-keterangan-program-design.md`

## Global Constraints

- Kunci penyimpanan: `praktiqu_description`. Isi lama yang bukan objek JSON disimpan di `praktiqu_legacy_extra`.
- Batas: **200 kata** DAN **2.000 karakter** (code point). Dihitung SETELAH normalisasi.
- Normalisasi (BE dan FE harus identik): `\r\n`/`\r` → `\n`; spasi/tab di ujung baris dibuang; 3+ baris baru → 2; lalu trim.
- Pesan 422 BE: `Keterangan program maksimal 200 kata` / `Keterangan program maksimal 2000 karakter`. Pesan FE sama, ditambah titik.
- `""` atau `null` = hapus. Field tidak dikirim = tidak disentuh.
- Hanya mapping **induk** yang menyimpan keterangan. PUT ke baris opsi durasi sudah ditolak `edit_via_parent`.
- Teks ditampilkan dengan `x-text` saja. **Jangan pernah `x-html`.**
- FE Blade: jangan menulis nama direktif Blade (diawali `@`) di komentar mana pun, termasuk komentar JS (lihat memori `blade-directive-name-in-js-comment`). Jangan memasangkan `:style` string dengan `style=""`; pakai sintaks objek (memori `alpine-string-style-overrides-static`).
- Label UI FE ditulis dalam Bahasa Indonesia langsung (halaman booking di FE `main` belum memakai `lang/`).
- Tidak ada SQL, plugin, atau env baru. BE di-merge lebih dulu, baru FE.
- Commit diakhiri baris `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Push memakai `git push -u origin feat/keterangan-program`. Cabang BE saat ini melacak `origin/main`, jadi `git push` polos **dilarang**.

## File Map

**BE**
- Create `src/repositories/wp/description-marker.ts`: konstanta, normalisasi, hitung, baca, dan gabung-tulis `extra`.
- Modify `src/services/service-catalog/validation.ts`: `descriptionSchema`, field `description` di create/update, `description` di `serviceSummarySchema`.
- Modify `src/services/service-catalog/service.ts`: tulis di `createService`/`updateService`, baca di `toSummary`, tambah tipe `ServiceSummary.description`.
- Modify `src/repositories/wp/services.repo.ts`: `WpDoctorService.description`, diisi di `listServicesForDoctor`.
- Modify `src/services/public/public-catalog.service.ts`: `PublicService.description`, opsi mewarisi induk.
- Modify `docs/api/openapi.yaml` (regenerasi + edit tangan `PublicService`) dan `docs/api/SERVICES-CRUD-GUIDE.md`.
- Tests: `tests/unit/repositories/description-marker.test.ts`, `tests/services/service-catalog.description.test.ts`, `tests/repositories/wp-description.repo.test.ts`, `tests/public-booking/description.test.ts`.

**FE** (worktree `/home/ahmad/projects/praktiqu-fe/keterangan-program`)
- Modify `app/Http/Controllers/ServiceController.php`: validasi + payload `description`, helper `rapikanKeterangan`/`hitungKata`.
- Modify `app/Http/Controllers/DashboardController.php`: baris layanan membawa `description`.
- Modify `resources/views/dashboard.blade.php`: `svcForm.description`, penghitung, gerbang simpan, textarea.
- Modify `resources/views/booking.blade.php`: cuplikan, tombol "Selengkapnya", state dan metode pop-up, markup pop-up.
- Modify `public/css/app.css`: kelas `.svc-desc`, `.svc-desc-lagi`, `.ket-*`.
- Tests: `tests/Feature/KeteranganProgramTest.php`, `tests/js/keterangan-program.test.mjs`.

## Cara menjalankan tes

**BE:** `cd /home/ahmad/projects/nextjs-appointment-praktiqu && npx vitest run <berkas>`. Semua tes baru di rencana ini memakai mock dan tidak butuh DB. Sebagian tes lama adalah tes integrasi yang memakai MySQL uji di Docker (`.env.test.local`, memori `docker-mysql-and-wsl-gotchas`); tanpa kontainer itu, tes tersebut gagal koneksi atau melewati dirinya sendiri. Kegagalan seperti itu bukan buatan perubahan ini; bandingkan dengan baseline. Baseline 2026-12-07: `npx tsc --noEmit` = 0 error, dan `npm run openapi:check` = up to date.

**FE (PHPUnit):** worktree baru belum punya `vendor/` dan `.env`. **Jangan symlink vendor** (memori `fe-worktree-vendor-symlink`); pakai bind-mount:

```bash
cd /home/ahmad/projects/praktiqu-fe/keterangan-program
test -f .env || cp ../main/.env .env
mkdir -p vendor
docker run --rm -v "$PWD/..":/pf -v "$PWD/../main/vendor":/pf/keterangan-program/vendor \
  -w /pf/keterangan-program php:8.4-cli php vendor/bin/phpunit --no-coverage --filter KeteranganProgramTest
```

**FE (JS):** `cd /home/ahmad/projects/praktiqu-fe/keterangan-program && node tests/js/keterangan-program.test.mjs`

---

## BAGIAN BE

### Task 1: Penanda keterangan di `extra`

**Files:**
- Create: `src/repositories/wp/description-marker.ts`
- Test: `tests/unit/repositories/description-marker.test.ts`

**Interfaces:**
- Produces:
  - `DESCRIPTION_KEY = 'praktiqu_description'`, `LEGACY_EXTRA_KEY = 'praktiqu_legacy_extra'`, `DESCRIPTION_MAX_WORDS = 200`, `DESCRIPTION_MAX_CHARS = 2000`
  - `normalizeDescription(raw: string): string`
  - `countWords(text: string): number`
  - `charCount(text: string): number`
  - `readDescription(extra: string | null | undefined): string | null`
  - `withDescription(extra: string | null | undefined, text: string | null): string`

- [ ] **Step 1: Tulis tes yang gagal**

```ts
// tests/unit/repositories/description-marker.test.ts
/**
 * Keterangan program di `wp_kc_service_doctor_mapping.extra`.
 *
 * Spec: docs/superpowers/specs/2026-12-07-keterangan-program-design.md §1
 */
import { describe, expect, it } from 'vitest';
import {
  DESCRIPTION_MAX_CHARS,
  DESCRIPTION_MAX_WORDS,
  charCount,
  countWords,
  normalizeDescription,
  readDescription,
  withDescription,
} from '@/repositories/wp/description-marker';

describe('readDescription', () => {
  it('membaca keterangan yang tersimpan', () => {
    expect(readDescription('{"praktiqu_description":"Sesi 1:1 untuk dewasa","product_id":12}')).toBe(
      'Sesi 1:1 untuk dewasa',
    );
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['string kosong', ''],
    ['teks bebas warisan', 'catatan admin'],
    ['array JSON', '[1,2]'],
    ['angka JSON', '42'],
    ['nilai bukan string', '{"praktiqu_description":5}'],
    ['hanya spasi', '{"praktiqu_description":"   "}'],
    ['kuncinya tidak ada', '{"product_id":12}'],
  ])('null untuk %s, tidak pernah melempar', (_label, extra) => {
    expect(readDescription(extra as string | null | undefined)).toBeNull();
  });
});

describe('withDescription', () => {
  it('menggabungkan tanpa membuang kunci lain', () => {
    const extra = JSON.stringify({ product_id: 12, praktiqu_price_usd: '55.00', praktiqu_duration_of: 501 });
    expect(JSON.parse(withDescription(extra, 'Halo'))).toEqual({
      product_id: 12,
      praktiqu_price_usd: '55.00',
      praktiqu_duration_of: 501,
      praktiqu_description: 'Halo',
    });
  });

  it('null menghapus kuncinya saja', () => {
    const extra = JSON.stringify({ product_id: 12, praktiqu_description: 'Lama' });
    expect(JSON.parse(withDescription(extra, null))).toEqual({ product_id: 12 });
  });

  it('string kosong sama dengan null', () => {
    expect(JSON.parse(withDescription('{"praktiqu_description":"Lama"}', ''))).toEqual({});
  });

  it('extra kosong menjadi objek baru', () => {
    expect(JSON.parse(withDescription(null, 'Halo'))).toEqual({ praktiqu_description: 'Halo' });
    expect(JSON.parse(withDescription('', 'Halo'))).toEqual({ praktiqu_description: 'Halo' });
  });

  it('teks bebas warisan disimpan utuh di praktiqu_legacy_extra, bukan dibuang', () => {
    expect(JSON.parse(withDescription('catatan admin', 'Halo'))).toEqual({
      praktiqu_legacy_extra: 'catatan admin',
      praktiqu_description: 'Halo',
    });
  });

  it('JSON yang bukan objek juga disimpan utuh sebagai teks', () => {
    expect(JSON.parse(withDescription('[1,2]', 'Halo'))).toEqual({
      praktiqu_legacy_extra: '[1,2]',
      praktiqu_description: 'Halo',
    });
  });
});

describe('normalizeDescription', () => {
  it('CRLF dan CR menjadi LF', () => {
    expect(normalizeDescription('a\r\nb\rc')).toBe('a\nb\nc');
  });

  it('paling banyak satu baris kosong di antara paragraf, ujung dipangkas', () => {
    expect(normalizeDescription('  a  \n\n\n\nb  ')).toBe('a\n\nb');
  });

  it('baris yang hanya berisi spasi ikut diringkas', () => {
    expect(normalizeDescription('a  \n \n \nb')).toBe('a\n\nb');
  });

  it('satu baris kosong dipertahankan', () => {
    expect(normalizeDescription('a\n\nb')).toBe('a\n\nb');
  });
});

describe('countWords', () => {
  it('kosong dan spasi saja = 0', () => {
    expect(countWords('')).toBe(0);
    expect(countWords('   \n\t ')).toBe(0);
  });

  it('pemisah apa pun dihitung sekali', () => {
    expect(countWords('satu dua\ttiga\nempat')).toBe(4);
    expect(countWords('a    b')).toBe(2);
  });
});

describe('charCount', () => {
  it('menghitung code point, bukan unit UTF-16', () => {
    expect(charCount('ééé')).toBe(3);
    expect(charCount('👍')).toBe(1);
  });
});

it('batasnya sesuai spec', () => {
  expect(DESCRIPTION_MAX_WORDS).toBe(200);
  expect(DESCRIPTION_MAX_CHARS).toBe(2000);
});
```

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `npx vitest run tests/unit/repositories/description-marker.test.ts`
Expected: FAIL, `Failed to resolve import "@/repositories/wp/description-marker"`

- [ ] **Step 3: Implementasi**

```ts
// src/repositories/wp/description-marker.ts
/**
 * Keterangan program satu baris pemetaan layanan.
 *
 * Disimpan di `wp_kc_service_doctor_mapping.extra` (LONGTEXT), kunci `praktiqu_description`,
 * sebagai teks polos. Kolom yang sama dipakai `duration-option-marker.ts`,
 * `usd-price-marker.ts`, dan JSON `product_id` warisan, jadi SETIAP penulisan di sini
 * baca-gabung-tulis.
 *
 * Isi lama yang bukan objek JSON (ada baris produksi berisi catatan admin) TIDAK dibuang:
 * disimpan utuh di `praktiqu_legacy_extra`. Menimpanya berarti menghapus tulisan orang lain
 * tanpa jejak, dan itu ditukar dengan satu fitur teks yang sama sekali tidak butuh isinya.
 *
 * Isi yang tidak sah dibaca sebagai "tidak ada keterangan", tidak pernah melempar: satu baris
 * rusak tidak boleh menjatuhkan daftar layanan.
 *
 * Normalisasi di sini harus identik dengan `ServiceController::rapikanKeterangan` di FE,
 * karena kedua sisi menghitung batas yang sama.
 *
 * Spec: docs/superpowers/specs/2026-12-07-keterangan-program-design.md §1
 */
export const DESCRIPTION_KEY = 'praktiqu_description';
export const LEGACY_EXTRA_KEY = 'praktiqu_legacy_extra';
export const DESCRIPTION_MAX_WORDS = 200;
export const DESCRIPTION_MAX_CHARS = 2000;

/** CRLF → LF, spasi di ujung baris dibuang, paling banyak satu baris kosong, lalu trim. */
export function normalizeDescription(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function countWords(text: string): number {
  const t = text.trim();
  return t === '' ? 0 : t.split(/\s+/u).length;
}

/** Code point, bukan unit UTF-16: sama dengan `mb_strlen` di FE. */
export function charCount(text: string): number {
  return [...text].length;
}

function parseObject(extra: string | null | undefined): Record<string, unknown> | null {
  if (!extra) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(extra);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  return parsed as Record<string, unknown>;
}

/** Keterangan pada baris ini, atau null. Tidak pernah melempar. */
export function readDescription(extra: string | null | undefined): string | null {
  const raw = parseObject(extra)?.[DESCRIPTION_KEY];
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  return raw;
}

/**
 * `extra` baru dengan keterangan disetel, atau dibuang kalau `text` null/kosong. Kunci lain
 * dipertahankan utuh; isi lama yang bukan objek JSON pindah ke `praktiqu_legacy_extra`.
 */
export function withDescription(extra: string | null | undefined, text: string | null): string {
  const obj =
    parseObject(extra) ?? (extra && extra.trim() !== '' ? { [LEGACY_EXTRA_KEY]: extra } : {});
  if (text === null || text === '') delete obj[DESCRIPTION_KEY];
  else obj[DESCRIPTION_KEY] = text;
  return JSON.stringify(obj);
}
```

- [ ] **Step 4: Jalankan, pastikan lolos**

Run: `npx vitest run tests/unit/repositories/description-marker.test.ts`
Expected: PASS (semua tes)

- [ ] **Step 5: Commit**

```bash
git add src/repositories/wp/description-marker.ts tests/unit/repositories/description-marker.test.ts
git commit -m "feat(keterangan-program): penanda keterangan di extra mapping layanan

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Validasi `description` di POST/PUT

**Files:**
- Modify: `src/services/service-catalog/validation.ts`
- Test: `tests/services/service-catalog.description.test.ts` (dibuat di sini, ditambah di Task 3)

**Interfaces:**
- Consumes: `normalizeDescription`, `countWords`, `charCount`, `DESCRIPTION_MAX_WORDS`, `DESCRIPTION_MAX_CHARS` (Task 1)
- Produces: `descriptionSchema`. `CreateServiceInput.description?: string` dan `UpdateServiceInput.description?: string` sudah dinormalisasi; `''` berarti hapus. `serviceSummarySchema.description: string | null`.

- [ ] **Step 1: Tulis tes yang gagal**

```ts
// tests/services/service-catalog.description.test.ts
/**
 * Keterangan program lewat /api/v1/services: validasi, tulis, dan baca.
 *
 * Spec: docs/superpowers/specs/2026-12-07-keterangan-program-design.md §1, §2
 */
import { describe, expect, it } from 'vitest';
import {
  createServiceSchema,
  updateServiceSchema,
  toFieldErrors,
} from '@/services/service-catalog/validation';

const validCreate = {
  name: 'Konseling Individu',
  categoryId: 1,
  price: 425000,
  duration: 60,
  doctorIds: [8100001],
};

const kata = (n: number) => Array.from({ length: n }, () => 'kata').join(' ');

describe('validasi description', () => {
  it('dinormalisasi sebelum dipakai', () => {
    const r = createServiceSchema.parse({ ...validCreate, description: '  Halo\r\n\r\n\r\nDunia  ' });
    expect(r.description).toBe('Halo\n\nDunia');
  });

  it('tepat 200 kata diterima', () => {
    expect(createServiceSchema.safeParse({ ...validCreate, description: kata(200) }).success).toBe(true);
  });

  it('201 kata ditolak dengan pesan Indonesia', () => {
    const r = createServiceSchema.safeParse({ ...validCreate, description: kata(201) });
    expect(r.success).toBe(false);
    expect(toFieldErrors(r.error!)).toEqual({ description: ['Keterangan program maksimal 200 kata'] });
  });

  it('2001 karakter tanpa spasi ditolak lewat batas karakter', () => {
    const r = updateServiceSchema.safeParse({ description: 'a'.repeat(2001) });
    expect(r.success).toBe(false);
    expect(toFieldErrors(r.error!)).toEqual({ description: ['Keterangan program maksimal 2000 karakter'] });
  });

  it('batas dihitung setelah normalisasi: spasi di ujung tidak ikut', () => {
    expect(updateServiceSchema.safeParse({ description: `${'a'.repeat(2000)}     ` }).success).toBe(true);
  });

  it('null dan string kosong sama-sama berarti hapus', () => {
    expect(updateServiceSchema.parse({ description: null }).description).toBe('');
    expect(updateServiceSchema.parse({ description: '   ' }).description).toBe('');
  });

  it('PUT yang hanya berisi description sah', () => {
    expect(updateServiceSchema.safeParse({ description: 'Halo' }).success).toBe(true);
  });

  it('tidak dikirim tetap undefined, supaya PUT lain tidak menyentuhnya', () => {
    expect(updateServiceSchema.parse({ status: 1 }).description).toBeUndefined();
  });

  it('bukan string ditolak', () => {
    expect(updateServiceSchema.safeParse({ description: 5 }).success).toBe(false);
  });
});
```

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `npx vitest run tests/services/service-catalog.description.test.ts`
Expected: FAIL. `description` dibuang `.strip()`, jadi `r.description` undefined dan 201 kata lolos.

- [ ] **Step 3: Implementasi di `validation.ts`**

Tambahkan import di bawah `import { z } from 'zod';`:

```ts
import {
  DESCRIPTION_MAX_CHARS,
  DESCRIPTION_MAX_WORDS,
  charCount,
  countWords,
  normalizeDescription,
} from '@/repositories/wp/description-marker';
```

Tambahkan sesudah definisi `priceUsdSchema`:

```ts
/**
 * Keterangan program (spec 2026-12-07 §2): teks polos, maks 200 kata DAN 2.000 karakter.
 *
 * Dinormalisasi dulu, baru dihitung, supaya baris kosong beruntun atau spasi di ujung tidak
 * menghabiskan jatah. Batas karakter menutup celah 200 "kata" tanpa spasi. `null` dan `''`
 * sama-sama keluar sebagai `''`, yang berarti hapus; tidak dikirim = tidak disentuh.
 * Pesannya berbahasa Indonesia karena FE meneruskannya apa adanya ke psikolog.
 */
export const descriptionSchema = z
  .string()
  .nullable()
  .transform((v) => (v === null ? '' : normalizeDescription(v)))
  .superRefine((v, ctx) => {
    if (countWords(v) > DESCRIPTION_MAX_WORDS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Keterangan program maksimal ${DESCRIPTION_MAX_WORDS} kata`,
      });
    }
    if (charCount(v) > DESCRIPTION_MAX_CHARS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Keterangan program maksimal ${DESCRIPTION_MAX_CHARS} karakter`,
      });
    }
  });
```

Di `createServiceSchema`, tambahkan setelah baris `isPublic: flag.default(1),`:

```ts
  /** Keterangan program; kosong atau tidak dikirim = tanpa keterangan. */
  description: descriptionSchema.optional(),
```

Di `updateServiceSchema`, tambahkan setelah baris `isPublic: flag.optional(),`:

```ts
    /** `''`/`null` menghapus; tidak dikirim = tidak disentuh. */
    description: descriptionSchema.optional(),
```

Di `serviceSummarySchema`, tambahkan setelah baris `isActive: z.boolean(),`:

```ts
  description: z
    .string()
    .nullable()
    .describe('Keterangan program, teks polos. null kalau belum diisi; selalu null untuk baris opsi durasi'),
```

- [ ] **Step 4: Jalankan, pastikan lolos, dan tes validasi lama tetap hijau**

Run: `npx vitest run tests/services/service-catalog.description.test.ts tests/services/service-catalog.validation.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/services/service-catalog/validation.ts tests/services/service-catalog.description.test.ts
git commit -m "feat(keterangan-program): terima description di POST/PUT layanan

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Tulis di create/update, baca di ringkasan dasbor

**Files:**
- Modify: `src/services/service-catalog/service.ts`
- Test: `tests/services/service-catalog.description.test.ts` (tambah blok baru)

**Interfaces:**
- Consumes: `readDescription`, `withDescription` (Task 1); `input.description` (Task 2)
- Produces: `ServiceSummary.description: string | null`

- [ ] **Step 1: Tulis tes yang gagal**

Di `tests/services/service-catalog.description.test.ts`, ganti baris `import { describe, expect, it } from 'vitest';` dengan blok di bawah. Import `validation` yang sudah ada tetap di bawahnya. Mock ditiru dari `tests/services/service-catalog.usd-price.test.ts`; `vi.mock` di-hoist vitest, jadi urutannya terhadap import lain tidak masalah.

```ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';

vi.mock('@/repositories/wp/services.repo', () => ({
  listClinicServices: vi.fn(),
  findMappingById: vi.fn(),
  listOptionRowsOf: vi.fn().mockResolvedValue([]),
}));
vi.mock('@/repositories/wp/services.write', () => ({
  findCatalogueByNameAndType: vi.fn().mockResolvedValue(null),
  createCatalogue: vi.fn().mockResolvedValue(909n),
  createServiceWithMappings: vi.fn().mockResolvedValue({ serviceId: 909n, mappingIds: [777n] }),
  doctorsMappedToClinic: vi.fn(async (ids: bigint[]) => ids),
  findConflictingMapping: vi.fn().mockResolvedValue(null),
  saveServiceUpdate: vi.fn(),
  countBlockingAppointments: vi.fn().mockResolvedValue(0),
}));
vi.mock('@/repositories/wp/static-data.repo', () => ({
  findServiceTypeForClinic: vi.fn().mockResolvedValue({ id: 1n, label: 'Konseling', value: 'psychology_services' }),
}));
vi.mock('@/services/payments/clinic-payment.service', () => ({
  resolveClinicPayment: vi.fn(),
  resolveClinicPaymentManyForDisplay: vi.fn(),
}));
vi.mock('@/lib/logging', () => ({ audit: vi.fn(), logging: { warn: vi.fn(), error: vi.fn() } }));

import * as repo from '@/repositories/wp/services.repo';
import * as write from '@/repositories/wp/services.write';
import * as payments from '@/services/payments/clinic-payment.service';
import { createService, getService, updateService } from '@/services/service-catalog/service';
import { notInternational, type ClinicPaymentSettings } from '@/services/payments/intl-pricing';
```

Lalu tambahkan di **akhir** berkas:

```ts
const CLINIC = 44;

const intl = (): ClinicPaymentSettings => ({
  clinicId: CLINIC,
  international: true,
  methods: ['xendit', 'paypal', 'card'],
  rate: new Prisma.Decimal('16500'),
  markupPercent: new Prisma.Decimal('10'),
  fixedFeeIdr: new Prisma.Decimal('0'),
  source: { fxRate: 'clinic', markupPercent: 'clinic', fixedFeeIdr: 'default' },
  problems: [],
});

const scope = { clinicId: BigInt(CLINIC), doctorId: null, empty: false };

const row = (over: Partial<Record<string, unknown>> = {}) => ({
  id: 501n,
  serviceId: 201n,
  doctorId: 8100001n,
  clinicId: BigInt(CLINIC),
  name: 'Konseling Individu',
  type: 'psychology_services',
  category: '{"id":1,"label":"Konseling","value":"psychology_services"}',
  charges: '425000',
  durationMinutes: 60,
  telemedService: 'no',
  isPublic: true,
  isActive: true,
  nameAlias: null,
  optionOf: null,
  priceUsd: null,
  extra: null,
  ...over,
});

const baseCreate = {
  name: 'Konseling Individu',
  categoryId: 1,
  duration: 60,
  doctorIds: [8100001],
  telemedService: 'no' as const,
  status: 1 as const,
  isPublic: 1 as const,
};

const created = () => (write.createServiceWithMappings as ReturnType<typeof vi.fn>).mock.calls[0][0];
const savedPatch = () => (write.saveServiceUpdate as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0].parent.patch;

describe('menulis keterangan', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (write.createServiceWithMappings as ReturnType<typeof vi.fn>).mockResolvedValue({ serviceId: 909n, mappingIds: [777n] });
    (write.findCatalogueByNameAndType as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    (write.doctorsMappedToClinic as ReturnType<typeof vi.fn>).mockImplementation(async (ids: bigint[]) => ids);
    (write.findConflictingMapping as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    (write.countBlockingAppointments as ReturnType<typeof vi.fn>).mockResolvedValue(0);
    (repo.listOptionRowsOf as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (payments.resolveClinicPayment as ReturnType<typeof vi.fn>).mockResolvedValue(notInternational(CLINIC));
    (payments.resolveClinicPaymentManyForDisplay as ReturnType<typeof vi.fn>).mockResolvedValue(
      new Map([[CLINIC, notInternational(CLINIC)]]),
    );
  });

  it('create menulis keterangan ke extra', async () => {
    await createService({ ...baseCreate, price: 425000, description: 'Sesi 1:1 untuk dewasa' } as never, CLINIC, 'a');
    expect(JSON.parse(created().mappings[0].extra)).toEqual({ praktiqu_description: 'Sesi 1:1 untuk dewasa' });
  });

  it('create menggabungkan dengan harga dolar di extra yang sama', async () => {
    (payments.resolveClinicPayment as ReturnType<typeof vi.fn>).mockResolvedValue(intl());
    await createService({ ...baseCreate, priceUsd: '55.00', description: 'Halo' } as never, CLINIC, 'a');
    expect(JSON.parse(created().mappings[0].extra)).toEqual({ praktiqu_price_usd: '55.00', praktiqu_description: 'Halo' });
  });

  it('create dengan keterangan kosong tidak menyentuh extra', async () => {
    await createService({ ...baseCreate, price: 425000, description: '' } as never, CLINIC, 'a');
    expect(created().mappings[0].extra).toBeUndefined();
  });

  it('create tanpa field description tidak menyentuh extra', async () => {
    await createService({ ...baseCreate, price: 425000 } as never, CLINIC, 'a');
    expect(created().mappings[0].extra).toBeUndefined();
  });

  it('update menggabungkan ke extra lama tanpa membuang kunci lain', async () => {
    (repo.findMappingById as ReturnType<typeof vi.fn>).mockResolvedValue(row({ extra: '{"product_id":12}' }));
    await updateService(501, { description: 'Halo' } as never, scope, 'a');
    expect(JSON.parse(savedPatch().extra)).toEqual({ product_id: 12, praktiqu_description: 'Halo' });
  });

  it('update menggabung SETELAH harga dolar ditulis pada PUT yang sama', async () => {
    (payments.resolveClinicPayment as ReturnType<typeof vi.fn>).mockResolvedValue(intl());
    (repo.findMappingById as ReturnType<typeof vi.fn>).mockResolvedValue(row());
    await updateService(501, { priceUsd: '55.00', description: 'Halo' } as never, scope, 'a');
    expect(JSON.parse(savedPatch().extra)).toEqual({ praktiqu_price_usd: '55.00', praktiqu_description: 'Halo' });
  });

  it('string kosong menghapus keterangan dan menyisakan kunci lain', async () => {
    (repo.findMappingById as ReturnType<typeof vi.fn>).mockResolvedValue(
      row({ extra: '{"praktiqu_description":"Lama","product_id":12}' }),
    );
    await updateService(501, { description: '' } as never, scope, 'a');
    expect(JSON.parse(savedPatch().extra)).toEqual({ product_id: 12 });
  });

  it('menghapus keterangan yang memang tidak ada tidak menulis extra', async () => {
    (repo.findMappingById as ReturnType<typeof vi.fn>).mockResolvedValue(row({ extra: 'catatan admin' }));
    await updateService(501, { description: '' } as never, scope, 'a');
    expect(savedPatch().extra).toBeUndefined();
  });

  it('teks bebas warisan dipertahankan saat keterangan ditambahkan', async () => {
    (repo.findMappingById as ReturnType<typeof vi.fn>).mockResolvedValue(row({ extra: 'catatan admin' }));
    await updateService(501, { description: 'Halo' } as never, scope, 'a');
    expect(JSON.parse(savedPatch().extra)).toEqual({ praktiqu_legacy_extra: 'catatan admin', praktiqu_description: 'Halo' });
  });

  it('tidak dikirim = extra tidak disentuh', async () => {
    (repo.findMappingById as ReturnType<typeof vi.fn>).mockResolvedValue(row({ extra: '{"praktiqu_description":"Lama"}' }));
    await updateService(501, { status: 1 } as never, scope, 'a');
    expect(savedPatch().extra).toBeUndefined();
  });

  it('baris opsi durasi ditolak edit_via_parent', async () => {
    (repo.findMappingById as ReturnType<typeof vi.fn>).mockResolvedValue(
      row({ optionOf: { parentId: 500n, removed: false } }),
    );
    await expect(updateService(501, { description: 'Halo' } as never, scope, 'a')).rejects.toMatchObject({
      _tag: 'unprocessable',
      code: 'edit_via_parent',
    });
  });
});

describe('ringkasan dasbor membawa keterangan', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (repo.listOptionRowsOf as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (payments.resolveClinicPaymentManyForDisplay as ReturnType<typeof vi.fn>).mockResolvedValue(
      new Map([[CLINIC, notInternational(CLINIC)]]),
    );
  });

  it('keterangan baris induk', async () => {
    (repo.findMappingById as ReturnType<typeof vi.fn>).mockResolvedValue(row({ extra: '{"praktiqu_description":"Halo"}' }));
    expect((await getService(501, scope))!.service.description).toBe('Halo');
  });

  it('null tanpa keterangan', async () => {
    (repo.findMappingById as ReturnType<typeof vi.fn>).mockResolvedValue(row());
    expect((await getService(501, scope))!.service.description).toBeNull();
  });

  it('baris opsi durasi selalu null', async () => {
    (repo.findMappingById as ReturnType<typeof vi.fn>).mockResolvedValue(
      row({ optionOf: { parentId: 500n, removed: false }, extra: '{"praktiqu_duration_of":500,"praktiqu_description":"x"}' }),
    );
    expect((await getService(501, scope))!.service.description).toBeNull();
  });
});
```

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `npx vitest run tests/services/service-catalog.description.test.ts`
Expected: FAIL. Blok "menulis keterangan" mendapati `extra` undefined; blok ringkasan mendapati `description` undefined.

- [ ] **Step 3: Implementasi di `service.ts`**

(a) Import, di bawah baris `import { idrFromUsd, parseUsdInput, readUsdPrice, withUsdPrice } from '@/repositories/wp/usd-price-marker';`:

```ts
import { readDescription, withDescription } from '@/repositories/wp/description-marker';
```

(b) Tipe `ServiceSummary`, tambahkan setelah baris `isActive: boolean;` (yang di dalam `ServiceSummary`, sebelum komentar `/** Parent mapping id ...`):

```ts
  /**
   * Keterangan program, teks polos (spec 2026-12-07). Dibaca dari baris ini sendiri, jadi
   * baris opsi durasi selalu null: opsi tidak punya form ubah sendiri.
   */
  description: string | null;
```

(c) `toSummary`, tambahkan setelah baris `isActive: row.isActive,`:

```ts
    description: row.optionOf ? null : readDescription(row.extra),
```

(d) `createService`, ganti baris

```ts
  const { charges: price, extra } = priceWrite(input, null, await resolveClinicPayment(clinicId));
```

dengan

```ts
  const { charges: price, extra: priceExtra } = priceWrite(input, null, await resolveClinicPayment(clinicId));
  // Keterangan program menumpang di `extra` yang sama (spec 2026-12-07 §1). Kosong = kolom
  // tidak disentuh, sama seperti harga rupiah.
  const extra = input.description ? withDescription(priceExtra ?? null, input.description) : priceExtra;
```

(e) `updateService`, tambahkan tepat setelah blok

```ts
  if (input.price !== undefined || input.priceUsd !== undefined) {
    const written = priceWrite(input, existing.extra, settings);
    patch.charges = written.charges;
    patch.extra = written.extra;
  }
```

blok berikut:

```ts
  if (input.description !== undefined) {
    // Digabung ke `extra` yang SUDAH memuat perubahan harga di atas, bukan ke yang lama:
    // keduanya hidup di kolom yang sama, dan memakai yang lama akan membuang harga dolarnya.
    const base = patch.extra !== undefined ? patch.extra : existing.extra;
    const text = input.description === '' ? null : input.description;
    // Menghapus keterangan yang memang tidak ada tidak menulis apa pun: kolom yang berisi
    // teks bebas warisan dibiarkan persis seperti adanya.
    if (text !== null || readDescription(base) !== null) patch.extra = withDescription(base, text);
  }
```

- [ ] **Step 4: Jalankan tes baru dan seluruh tes katalog layanan**

Run: `npx vitest run tests/services/service-catalog tests/integration/services/`
Expected: PASS untuk semua tes bermock. Tes yang membandingkan ringkasan utuh dengan `toEqual` mungkin gagal karena field baru; kalau ada, tambahkan `description: null` ke objek yang diharapkan di tes itu, jangan mengubah kodenya. Tes integrasi ber-DB mengikuti catatan di "Cara menjalankan tes".

- [ ] **Step 5: Commit**

```bash
git add src/services/service-catalog/service.ts tests/services/
git commit -m "feat(keterangan-program): tulis keterangan saat simpan layanan, bawa di ringkasan

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Kirim keterangan ke halaman booking publik

**Files:**
- Modify: `src/repositories/wp/services.repo.ts`
- Modify: `src/services/public/public-catalog.service.ts`
- Test: `tests/repositories/wp-description.repo.test.ts`, `tests/public-booking/description.test.ts`

**Interfaces:**
- Consumes: `readDescription` (Task 1)
- Produces: `WpDoctorService.description?: string | null` (selalu diisi oleh `listServicesForDoctor`). `PublicService.description: string | null`; opsi durasi memakai teks induknya.

- [ ] **Step 1: Tulis dua tes yang gagal**

```ts
// tests/repositories/wp-description.repo.test.ts
/**
 * listServicesForDoctor membaca keterangan program dari `extra` mapping.
 *
 * Spec: docs/superpowers/specs/2026-12-07-keterangan-program-design.md §2
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  kcServiceDoctorMapping: { findMany: vi.fn() },
  kcService: { findMany: vi.fn() },
}));
vi.mock('@/lib/db', () => ({ prisma: db }));

import { listServicesForDoctor } from '@/repositories/wp/services.repo';

const mapping = (over: Record<string, unknown> = {}) => ({
  id: 501n, serviceId: 101n, doctorId: 34n, clinicId: 4n, charges: '425000', duration: 60,
  isPublic: 1, status: 1, telemedService: 'no', serviceNameAlias: null, extra: null, ...over,
});

beforeEach(() => {
  db.kcServiceDoctorMapping.findMany.mockReset();
  db.kcService.findMany.mockReset();
  db.kcService.findMany.mockResolvedValue([{ id: 101n, name: 'Konseling', type: 'konseling', category: null }]);
});

describe('listServicesForDoctor — description', () => {
  it('membaca keterangan dari extra tanpa terganggu kunci lain', async () => {
    db.kcServiceDoctorMapping.findMany.mockResolvedValue([
      mapping({ extra: '{"praktiqu_description":"Halo","product_id":3}' }),
    ]);
    const rows = await listServicesForDoctor({ doctorId: 34n });
    expect(rows[0].description).toBe('Halo');
  });

  it('null kalau tidak ada keterangan atau extra rusak', async () => {
    db.kcServiceDoctorMapping.findMany.mockResolvedValue([mapping(), mapping({ id: 502n, extra: 'catatan admin' })]);
    const rows = await listServicesForDoctor({ doctorId: 34n });
    expect(rows.map((r) => r.description)).toEqual([null, null]);
  });
});
```

```ts
// tests/public-booking/description.test.ts
/**
 * Katalog publik mengirim keterangan program; opsi durasi memakai teks induknya.
 *
 * Spec: docs/superpowers/specs/2026-12-07-keterangan-program-design.md §2
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/repositories/wp/doctors.repo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repositories/wp/doctors.repo')>()),
  findDoctorById: vi.fn(),
}));
vi.mock('@/repositories/wp/services.repo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repositories/wp/services.repo')>()),
  listServicesForDoctor: vi.fn(),
}));
vi.mock('@/repositories/wp/static-data.repo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repositories/wp/static-data.repo')>()),
  listStaticData: vi.fn(),
}));
vi.mock('@/services/payments/clinic-payment.service', () => ({
  resolveClinicPaymentForDisplay: vi.fn(),
  resolveClinicPaymentManyForDisplay: vi.fn(),
}));
vi.mock('@/lib/logging', () => ({
  logging: {
    audit: vi.fn().mockResolvedValue(undefined),
    activity: vi.fn().mockResolvedValue(undefined),
    error: vi.fn().mockResolvedValue(undefined),
    system: vi.fn().mockResolvedValue(undefined),
    warn: vi.fn().mockResolvedValue(undefined),
  },
}));

import { findDoctorById } from '@/repositories/wp/doctors.repo';
import { listServicesForDoctor, type WpDoctorService } from '@/repositories/wp/services.repo';
import { listStaticData } from '@/repositories/wp/static-data.repo';
import { resolveClinicPaymentManyForDisplay } from '@/services/payments/clinic-payment.service';
import { notInternational } from '@/services/payments/intl-pricing';
import { getPublicProfessionalServices } from '@/services/public/public-catalog.service';

const DOCTOR = 34;

function mapping(over: Partial<WpDoctorService>): WpDoctorService {
  return {
    mappingId: 501n, serviceId: 101n, doctorId: BigInt(DOCTOR), clinicId: 4n,
    name: 'Konseling Individu', type: 'konseling', category: null, charges: '425000',
    durationMinutes: 60, isPublic: true, isActive: true, telemedService: null, nameAlias: null,
    durationOf: null, priceUsd: null, description: null, ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(findDoctorById).mockResolvedValue({ id: BigInt(DOCTOR), status: 'ACTIVE' } as never);
  vi.mocked(resolveClinicPaymentManyForDisplay).mockImplementation(
    async (ids: number[]) => new Map(ids.map((id) => [id, notInternational(id)])),
  );
  vi.mocked(listStaticData).mockResolvedValue([]);
});

describe('PublicService.description', () => {
  it('induk membawa teksnya sendiri, opsinya mewarisi, layanan lain null', async () => {
    vi.mocked(listServicesForDoctor).mockResolvedValue([
      mapping({ description: 'Sesi 1:1 untuk dewasa' }),
      mapping({ mappingId: 601n, serviceId: 201n, name: 'Konseling Individu (90 menit)', charges: '600000', durationMinutes: 90, durationOf: 501n }),
      mapping({ mappingId: 701n, serviceId: 301n, name: 'Tes Psikologi' }),
    ]);

    const rows = (await getPublicProfessionalServices(DOCTOR))!;

    expect(rows.map((r) => [r.id, r.description])).toEqual([
      [101, 'Sesi 1:1 untuk dewasa'],
      [201, 'Sesi 1:1 untuk dewasa'],
      [301, null],
    ]);
  });

  it('baris tanpa field description (fixture lama) tetap null, bukan undefined', async () => {
    const { description: _hilang, ...tanpa } = mapping({});
    vi.mocked(listServicesForDoctor).mockResolvedValue([tanpa as WpDoctorService]);
    const rows = (await getPublicProfessionalServices(DOCTOR))!;
    expect(rows[0].description).toBeNull();
  });
});
```

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `npx vitest run tests/repositories/wp-description.repo.test.ts tests/public-booking/description.test.ts`
Expected: FAIL, `description` undefined.

- [ ] **Step 3: Implementasi**

`src/repositories/wp/services.repo.ts`:

(a) Import, di bawah `import { formatUsd, readUsdPrice } from './usd-price-marker';`:

```ts
import { readDescription } from './description-marker';
```

(b) Tipe `WpDoctorService`, tambahkan setelah blok `durationOf: bigint | null;` (field terakhir tipe itu, sebelum `};`):

```ts
  /**
   * Keterangan program baris ini sendiri (spec 2026-12-07). Opsi durasi tidak menyimpan
   * keterangan; yang mewariskan teks induknya adalah katalog publik. Opsional hanya supaya
   * fixture tes yang lama tetap sah; `listServicesForDoctor` selalu mengisinya.
   */
  description?: string | null;
```

(c) Di `listServicesForDoctor`, di objek yang dikembalikan `.map((m) => { ... return { ... } })`, tambahkan setelah `durationOf: parseDurationOf(m.extra),`:

```ts
        description: readDescription(m.extra),
```

`src/services/public/public-catalog.service.ts`:

(d) Interface `PublicService`, tambahkan setelah field `durationOf: number | null;`:

```ts
  /**
   * Keterangan program, teks polos (spec 2026-12-07). Opsi durasi membawa teks induknya:
   * programnya sama, hanya panjangnya yang berbeda. null kalau belum diisi.
   */
  description: string | null;
```

(e) Di `getPublicProfessionalServices`, tambahkan setelah baris `const publicIdByMapping = new Map(...)`:

```ts
  // Opsi tidak menyimpan keterangan sendiri; induknya selalu ada di daftar yang sama
  // (listServicesForDoctor tidak pernah mengembalikan opsi tanpa induknya).
  const descriptionByMapping = new Map(rows.map((r) => [r.mappingId.toString(), r.description ?? null]));
```

dan di objek `services.push({ ... })`, tambahkan setelah baris `durationOf: ...`:

```ts
      description: (s.durationOf ? descriptionByMapping.get(s.durationOf.toString()) : s.description) ?? null,
```

- [ ] **Step 4: Jalankan tes baru dan tes katalog publik yang ada**

Run: `npx vitest run tests/repositories/wp-description.repo.test.ts tests/public-booking/description.test.ts tests/public-booking/duration-of.test.ts tests/public-booking/service-name-category.test.ts tests/payments/public-catalog-payment.test.ts tests/payments/public-usd-direct.test.ts`
Expected: PASS. Kalau ada tes yang membandingkan `PublicService` utuh dengan `toEqual`, tambahkan `description: null` di objek yang diharapkan.

- [ ] **Step 5: Commit**

```bash
git add src/repositories/wp/services.repo.ts src/services/public/public-catalog.service.ts tests/repositories/wp-description.repo.test.ts tests/public-booking/description.test.ts
git commit -m "feat(keterangan-program): kirim keterangan di katalog publik, opsi mewarisi induk

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Kontrak API, panduan, dan gerbang akhir BE

**Files:**
- Modify: `docs/api/openapi.yaml`
- Modify: `docs/api/SERVICES-CRUD-GUIDE.md`

- [ ] **Step 1: Regenerasi bagian OpenAPI yang dimiliki generator**

Run: `npm run openapi`
Expected: `docs/api/openapi.yaml` berubah di skema `/api/v1/services` (request create/update dan ringkasan mendapat `description`).

- [ ] **Step 2: Edit tangan `PublicService`** (bagian ini tidak dimiliki generator)

Di `docs/api/openapi.yaml`, di `components.schemas.PublicService.properties`, tambahkan setelah blok `durationOf:` (yang diakhiri `null for every other row.`):

```yaml
        description:
          type: string
          nullable: true
          description: >-
            Keterangan program, teks polos dengan baris baru (maks 200 kata / 2000 karakter). Opsi durasi
            membawa teks induknya. Tampilkan sebagai teks, jangan sebagai HTML.
```

- [ ] **Step 3: Tambah bagian di panduan**

Tambahkan di akhir `docs/api/SERVICES-CRUD-GUIDE.md`:

```markdown
## Keterangan program (2026-12-07)

- `POST /api/v1/services` dan `PUT /api/v1/services/{id}` menerima `description?: string | null`.
  - Teks polos. Baris baru dipertahankan, tapi paling banyak satu baris kosong berturut-turut. Spasi di awal dan akhir dipangkas.
  - Batasnya 200 kata DAN 2.000 karakter, dihitung setelah dirapikan. Lewat batas → 422 dengan `fields.description` berbahasa Indonesia. Teks tidak pernah dipotong diam-diam.
  - `""` atau `null` menghapus keterangan. Tidak dikirim = tidak disentuh, jadi PUT yang hanya mengubah harga tidak menghapusnya.
  - PUT ke baris opsi durasi tetap ditolak `edit_via_parent`: keterangan diisi di layanan induk.
- `GET /api/v1/services` dan `GET /api/v1/services/{id}` membawa `description: string | null`. Baris opsi durasi selalu `null`.
- `GET /api/v1/public/professionals/{id}/services` membawa `description: string | null`. Opsi durasi membawa teks induknya.
- Penyimpanan: `wp_kc_service_doctor_mapping.extra`, kunci `praktiqu_description`, digabung dengan kunci lain. Isi lama yang bukan objek JSON disimpan di `praktiqu_legacy_extra`, tidak dibuang.
```

- [ ] **Step 4: Gerbang akhir BE**

Run: `npm run openapi:check && npx tsc --noEmit && npx vitest run`
Expected: `openapi.yaml is up to date` dan 0 error TS. Baseline 2026-12-07 adalah 0 error TS, jadi error baru apa pun berasal dari perubahan ini dan harus diperbaiki. Untuk `vitest run` penuh: kalau ada kegagalan di tes integrasi ber-DB, jalankan berkas yang sama di `origin/main` (worktree sementara) untuk membuktikan kegagalan itu sudah ada sebelumnya, atau nyalakan MySQL uji lalu ulangi.

- [ ] **Step 5: Commit**

```bash
git add docs/api/openapi.yaml docs/api/SERVICES-CRUD-GUIDE.md
git commit -m "docs(keterangan-program): kontrak API description dan panduan layanan

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## BAGIAN FE

Semua langkah FE dijalankan di `/home/ahmad/projects/praktiqu-fe/keterangan-program`. Sebelum Task 6, jalankan baseline:

```bash
cd /home/ahmad/projects/praktiqu-fe/keterangan-program
test -f .env || cp ../main/.env .env
mkdir -p vendor
docker run --rm -v "$PWD/..":/pf -v "$PWD/../main/vendor":/pf/keterangan-program/vendor \
  -w /pf/keterangan-program php:8.4-cli php vendor/bin/phpunit --no-coverage 2>&1 | tail -5
for f in tests/js/*.test.mjs; do node "$f" >/dev/null || echo "GAGAL $f"; done
```

Expected: PHPUnit `OK`, dan loop JS tidak mencetak `GAGAL`. Catat kegagalan yang sudah ada sebelum menyentuh apa pun; jangan menganggapnya buatan sendiri.

### Task 6: Form dasbor meneruskan keterangan ke BE

**Files:**
- Modify: `app/Http/Controllers/ServiceController.php`
- Modify: `app/Http/Controllers/DashboardController.php`
- Test: `tests/Feature/KeteranganProgramTest.php`

**Interfaces:**
- Consumes: kontrak BE Task 2–4 (`description` di POST/PUT dan di baris `/api/v1/services`)
- Produces:
  - `ServiceController::rapikanKeterangan(string): string` dan `ServiceController::hitungKata(string): int` (public static)
  - Baris `/dashboard/services` membawa `description` (string, `''` kalau kosong); dipakai Task 7

- [ ] **Step 1: Tulis tes yang gagal**

```php
<?php
// tests/Feature/KeteranganProgramTest.php

namespace Tests\Feature;

use App\Http\Controllers\AuthController;
use App\Services\BookingApi;
use App\Services\PraktiquApi;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

// Keterangan program pada layanan (spec BE 2026-12-07-keterangan-program-design.md).
// Batasnya sama dengan backend: 200 kata DAN 2000 karakter setelah dirapikan.
// Dicek di sini supaya pesannya Indonesia dan ditolak tanpa satu panggilan pun.
class KeteranganProgramTest extends TestCase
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
            'name' => 'Konseling Individu',
            'categoryId' => 29,
            'duration' => 60,
            'price' => 425000,
            'mode' => 'offline',
            'active' => true,
            'doctors' => [34],
            'clinicId' => '4',
        ], $overrides);
    }

    private function badan(Request $r): array
    {
        return json_decode($r->body(), true) ?: [];
    }

    private static function kata(int $n): string
    {
        return implode(' ', array_fill(0, $n, 'kata'));
    }

    public function test_keterangan_dirapikan_lalu_dikirim(): void
    {
        Http::fake(['*/api/v1/services' => Http::response(['data' => ['id' => 99]])]);

        $this->withSession($this->staf())
            ->postJson('/dashboard/layanan', $this->isi(['description' => "  Sesi 1:1  \r\n\r\n\r\nUntuk dewasa  "]))
            ->assertOk();

        Http::assertSent(fn (Request $r) => $this->badan($r)['description'] === "Sesi 1:1\n\nUntuk dewasa");
    }

    public function test_tanpa_keterangan_field_tidak_dikirim(): void
    {
        Http::fake(['*/api/v1/services' => Http::response(['data' => ['id' => 99]])]);

        $this->withSession($this->staf())->postJson('/dashboard/layanan', $this->isi())->assertOk();

        Http::assertSent(fn (Request $r) => ! array_key_exists('description', $this->badan($r)));
    }

    public function test_keterangan_kosong_saat_ubah_dikirim_sebagai_string_kosong(): void
    {
        // ConvertEmptyStringsToNull mengubah "" menjadi null, dan payload() membuang null.
        // Tanpa penanganan khusus, keterangan tidak akan pernah bisa dihapus.
        Http::fake(['*/api/v1/services/9' => Http::response(['data' => []])]);

        $this->withSession($this->staf())
            ->putJson('/dashboard/layanan/9', $this->isi(['description' => '']))
            ->assertOk();

        Http::assertSent(fn (Request $r) => $r->method() === 'PUT'
            && array_key_exists('description', $this->badan($r))
            && $this->badan($r)['description'] === '');
    }

    public function test_tepat_200_kata_diterima(): void
    {
        Http::fake(['*/api/v1/services' => Http::response(['data' => ['id' => 99]])]);

        $this->withSession($this->staf())
            ->postJson('/dashboard/layanan', $this->isi(['description' => self::kata(200)]))
            ->assertOk();
    }

    public function test_201_kata_ditolak_sebelum_ke_backend(): void
    {
        Http::fake();

        $this->withSession($this->staf())
            ->postJson('/dashboard/layanan', $this->isi(['description' => self::kata(201)]))
            ->assertStatus(422)
            ->assertJsonValidationErrors(['description' => 'Keterangan program maksimal 200 kata.']);

        Http::assertNothingSent();
    }

    public function test_2001_karakter_ditolak_sebelum_ke_backend(): void
    {
        Http::fake();

        $this->withSession($this->staf())
            ->putJson('/dashboard/layanan/9', $this->isi(['description' => str_repeat('a', 2001)]))
            ->assertStatus(422)
            ->assertJsonValidationErrors(['description' => 'Keterangan program maksimal 2000 karakter.']);

        Http::assertNothingSent();
    }

    public function test_rapikan_sama_dengan_backend(): void
    {
        $this->assertSame("a\nb\nc", \App\Http\Controllers\ServiceController::rapikanKeterangan("a\r\nb\rc"));
        $this->assertSame("a\n\nb", \App\Http\Controllers\ServiceController::rapikanKeterangan("  a  \n\n\n\nb  "));
        $this->assertSame("a\n\nb", \App\Http\Controllers\ServiceController::rapikanKeterangan("a  \n \n \nb"));
        $this->assertSame(0, \App\Http\Controllers\ServiceController::hitungKata("  \n\t "));
        $this->assertSame(4, \App\Http\Controllers\ServiceController::hitungKata("satu dua\ttiga\nempat"));
    }

    public function test_daftar_dasbor_membawa_keterangan(): void
    {
        Http::fake([
            '*/api/v1/services*' => Http::response(['data' => [
                ['id' => 501, 'doctorId' => 34, 'clinicId' => 4, 'name' => 'Konseling Individu',
                    'price' => 425000, 'durationMinutes' => 60, 'telemedService' => 'no', 'isActive' => true,
                    'description' => "Sesi 1:1\n\nUntuk dewasa"],
                ['id' => 502, 'doctorId' => 34, 'clinicId' => 4, 'name' => 'Tes Psikologi',
                    'price' => 300000, 'durationMinutes' => 120, 'telemedService' => 'no', 'isActive' => true,
                    'description' => null],
            ], 'total' => 2]),
            '*/api/v1/public/practices' => Http::response(['data' => [['id' => 4, 'name' => 'Klinik Pamela']]]),
            '*/api/v1/service-categories' => Http::response(['categories' => []]),
        ]);

        $res = $this->withSession($this->staf('psikolog', ['professionalId' => 34]))
            ->getJson('/dashboard/services?clinicId=4')->assertOk();

        $res->assertJsonPath('services.0.description', "Sesi 1:1\n\nUntuk dewasa");
        $res->assertJsonPath('services.1.description', '');
    }

    public function test_booking_api_mengisi_desc_dari_description(): void
    {
        Http::fake(['*/api/v1/public/professionals/34/services*' => Http::response(['data' => [
            ['id' => 101, 'name' => 'Konseling Individu', 'price' => '425000', 'durationMinutes' => 60, 'clinicId' => 4,
                'description' => 'Sesi 1:1 untuk dewasa'],
        ]])]);

        $s = app(BookingApi::class)->fetchServices('34', '4');

        $this->assertSame('Sesi 1:1 untuk dewasa', $s[0]['desc']);
    }
}
```

- [ ] **Step 2: Jalankan, pastikan gagal**

Run (lihat "Cara menjalankan tes"): `... phpunit --no-coverage --filter KeteranganProgramTest`
Expected: FAIL pada tes dirapikan, ubah-kosong, 201 kata, 2001 karakter, rapikan, dan daftar dasbor. Dua tes lolos sejak awal: `test_tanpa_keterangan_field_tidak_dikirim` dan `test_booking_api_mengisi_desc_dari_description` (perilaku yang sudah ada).

- [ ] **Step 3: Implementasi `ServiceController.php`**

(a) Di `validasi()`, di array aturan bersama (yang dibuka dengan `return $request->validate($aturanBaru + [`), tambahkan setelah baris `'active' => ['required', 'boolean'],`:

```php
            // Keterangan program (spec BE 2026-12-07): batas yang SAMA dengan backend,
            // dihitung setelah dirapikan dengan cara yang sama. Dicek di sini supaya
            // pesannya Indonesia dan ditolak tanpa satu panggilan pun.
            'description' => ['sometimes', 'nullable', 'string', function (string $atribut, mixed $nilai, \Closure $gagal) {
                $teks = self::rapikanKeterangan((string) $nilai);
                if (self::hitungKata($teks) > 200) {
                    $gagal('Keterangan program maksimal 200 kata.');
                } elseif (mb_strlen($teks) > 2000) {
                    $gagal('Keterangan program maksimal 2000 karakter.');
                }
            }],
```

(b) Di `payload()`, ganti `return array_filter([` (baris pertama badan fungsi) dengan `$badan = array_filter([`. Lalu ganti penutup fungsi, yaitu

```php
                : null,
        ], fn ($v) => $v !== null);
    }

    /** Nama jenis yang diketik: spasi beruntun dirapatkan, ujungnya dipangkas. */
```

dengan

```php
                : null,
        ], fn ($v) => $v !== null);

        // Keterangan: ADA di request = dikirim, termasuk kosong, yang berarti hapus.
        // ConvertEmptyStringsToNull mengubah "" menjadi null dan array_filter di atas
        // membuang null, jadi tanpa ini keterangan tidak akan pernah bisa dihapus.
        // Tidak ada di request = tidak dikirim, dan backend tidak menyentuhnya.
        if (array_key_exists('description', $data)) {
            $badan['description'] = self::rapikanKeterangan((string) ($data['description'] ?? ''));
        }

        return $badan;
    }

    /**
     * Sama persis dengan normalizeDescription di backend
     * (src/repositories/wp/description-marker.ts): CRLF menjadi LF, spasi di ujung
     * baris dibuang, paling banyak satu baris kosong, lalu trim. Kalau keduanya
     * berbeda, batas 200 kata di sini dan di sana menghitung teks yang berbeda.
     */
    public static function rapikanKeterangan(string $teks): string
    {
        $teks = str_replace(["\r\n", "\r"], "\n", $teks);
        $teks = (string) preg_replace('/[ \t]+\n/u', "\n", $teks);
        $teks = (string) preg_replace('/\n{3,}/', "\n\n", $teks);

        return trim($teks);
    }

    public static function hitungKata(string $teks): int
    {
        $teks = trim($teks);

        return $teks === '' ? 0 : count(preg_split('/\s+/u', $teks));
    }

    /** Nama jenis yang diketik: spasi beruntun dirapatkan, ujungnya dipangkas. */
```

(c) Validasi `sometimes` hanya mengembalikan `description` di `$data` kalau field itu ada di request. Karena itu `array_key_exists` di (b) sekaligus berarti "dikirim oleh form".

- [ ] **Step 4: Implementasi `DashboardController.php`**

Di pemeta baris layanan, tambahkan tepat sebelum baris `'durasiDari' => is_numeric($r['durationOf'] ?? null) ? (int) $r['durationOf'] : null,`:

```php
            // Keterangan program (2026-12-07): mengisi ulang textarea di form Ubah.
            // Selalu string, supaya x-model tidak menulis "null" ke textarea.
            'description' => is_string($r['description'] ?? null) ? $r['description'] : '',
```

- [ ] **Step 5: Jalankan, pastikan lolos, lalu seluruh tes layanan**

Run: `... phpunit --no-coverage --filter 'KeteranganProgramTest|ServiceCrudTest|DashboardServicesTest|DashboardFieldMappingTest'`
Expected: PASS. Kalau `DashboardFieldMappingTest` mengunci daftar kunci baris layanan secara persis, tambahkan `description` ke daftar yang diharapkan.

- [ ] **Step 6: Commit**

```bash
git add app/Http/Controllers/ServiceController.php app/Http/Controllers/DashboardController.php tests/Feature/KeteranganProgramTest.php
git commit -m "feat(keterangan-program): validasi dan teruskan keterangan program ke backend

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Textarea dan penghitung kata di form layanan

**Files:**
- Modify: `resources/views/dashboard.blade.php`
- Test: `tests/js/keterangan-program.test.mjs`

**Interfaces:**
- Consumes: baris layanan `r.description` (Task 6)
- Produces: `svcForm.description` (string), getter `svcKataKeterangan` (number) dan `svcKeteranganLebih` (boolean); simpan mengirim `description`

- [ ] **Step 1: Tulis tes yang gagal**

```js
// tests/js/keterangan-program.test.mjs
// Keterangan program di form layanan, pada komponen dashApp() yang SEBENARNYA.
//
// Yang dibuktikan:
//  - form Ubah terisi keterangan baris itu; form Tambah kosong;
//  - penghitung kata cocok dengan aturan backend (pemisah apa pun dihitung sekali);
//  - lebih dari 200 kata atau 2000 karakter mematikan tombol Simpan, untuk Tambah dan Ubah;
//  - simpan mengirim `description`, termasuk string kosong (= hapus).
//
// Spec: docs/superpowers/specs/2026-12-07-keterangan-program-design.md (repo backend)

import { runInThisContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import { skripDashApp } from './_skrip-dashboard.mjs';

globalThis.window = globalThis;

const payloadHalaman = { role: 'admin', profile: { practiceId: 4 }, patients: [], totals: {}, sessions: [], clinics: [], doctors: [] };
globalThis.document = {
  getElementById: (id) => (id === 'dash-payload' ? { textContent: JSON.stringify(payloadHalaman) } : null),
  querySelector: () => ({ content: 'csrf' }),
  createElement: () => ({ click() {}, remove() {} }),
  body: { appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {} };

let terkirim = [];
globalThis.fetch = (url, init = {}) => {
  terkirim.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null, method: init.method });
  return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
};
const tenang = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

runInThisContext(readFileSync(new URL('../../public/js/jadwal-mingguan.js', import.meta.url), 'utf8'));
runInThisContext(skripDashApp);

let gagal = 0;
const cek = (nama, ok, info = '') => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${nama}${ok ? '' : '  ' + info}`);
  if (!ok) gagal++;
};

const app = () => {
  const a = window.dashApp();
  a.showToast = () => {};
  a.loadServices = () => {};
  return a;
};
const baris = (over = {}) => ({
  id: 501, name: 'Konseling Individu', rawCategoryId: 29, rawDuration: 60, rawPrice: 425000,
  mode: 'offline', active: true, doctor: 'Dianda', clinic: 'Klinik Sehat', durasiDidukung: true,
  durasiOpsi: [], description: '', ...over,
});
const kata = (n) => Array.from({ length: n }, () => 'kata').join(' ');

// ── form terisi ──
const a1 = app();
a1.bukaLayanan(baris({ description: 'Sesi 1:1\n\nUntuk dewasa' }));
cek('form Ubah terisi keterangan baris', a1.svcForm.description === 'Sesi 1:1\n\nUntuk dewasa', JSON.stringify(a1.svcForm.description));

const a2 = app();
a2.bukaLayanan(baris({ description: undefined }));
cek('baris tanpa keterangan: isian kosong, bukan "undefined"', a2.svcForm.description === '', JSON.stringify(a2.svcForm.description));

const a3 = app();
a3.bukaLayanan(null);
cek('layanan baru: isian kosong', a3.svcForm.description === '', JSON.stringify(a3.svcForm.description));

// ── penghitung ──
const a4 = app();
a4.bukaLayanan(baris({ description: '  satu dua\ttiga\n\nempat  ' }));
cek('penghitung kata mengikuti aturan backend', a4.svcKataKeterangan === 4, String(a4.svcKataKeterangan));
a4.svcForm.description = '   ';
cek('spasi saja = 0 kata', a4.svcKataKeterangan === 0, String(a4.svcKataKeterangan));

// ── gerbang simpan ──
const a5 = app();
a5.bukaLayanan(baris({ description: kata(200) }));
cek('200 kata boleh disimpan', a5.svcKeteranganLebih === false && a5.svcBolehSimpan === true);
a5.svcForm.description = kata(201);
cek('201 kata: tombol Simpan mati di form Ubah', a5.svcKeteranganLebih === true && a5.svcBolehSimpan === false);
a5.svcForm.description = 'a'.repeat(2001);
cek('2001 karakter: tombol Simpan mati', a5.svcKeteranganLebih === true && a5.svcBolehSimpan === false);

const a6 = app();
a6.bukaLayanan(null);
a6.svcForm.doctors = [34];
a6.svcForm.description = kata(201);
cek('201 kata: tombol Simpan mati di form Tambah juga', a6.svcBolehSimpan === false);

// ── simpan ──
const simpan = async (siap) => {
  terkirim = [];
  const a = app();
  siap(a);
  await a.simpanLayanan();
  await tenang();
  return terkirim[0]?.body ?? {};
};

const b1 = await simpan((a) => { a.bukaLayanan(baris({ description: 'Lama' })); a.svcForm.description = 'Baru'; });
cek('simpan mengirim keterangan', b1.description === 'Baru', JSON.stringify(b1.description));

const b2 = await simpan((a) => { a.bukaLayanan(baris({ description: 'Lama' })); a.svcForm.description = ''; });
cek('mengosongkan mengirim string kosong (= hapus)', b2.description === '', JSON.stringify(b2));

console.log(gagal === 0 ? '\nsemua lolos' : `\n${gagal} gagal`);
process.exit(gagal === 0 ? 0 : 1);
```

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `node tests/js/keterangan-program.test.mjs`
Expected: beberapa baris `FAIL` (misalnya "form Ubah terisi keterangan baris"), exit 1.

- [ ] **Step 3: Implementasi di `dashboard.blade.php`**

(a) State awal (sekitar baris 411). Ganti

```js
    svcForm: { id: null, name: "", categoryId: "", categoryName: "", duration: 60, price: 0, mode: "offline", active: true, doctors: [], durasiOpsi: [], durasiDidukung: false },
```

dengan

```js
    svcForm: { id: null, name: "", categoryId: "", categoryName: "", duration: 60, price: 0, mode: "offline", active: true, doctors: [], durasiOpsi: [], durasiDidukung: false, description: "" },
```

(b) `bukaLayanan`, cabang Ubah. Ganti

```js
            durasiDidukung: !!r.durasiDidukung,
```

dengan

```js
            durasiDidukung: !!r.durasiDidukung,
            // Keterangan program (2026-12-07). Selalu string: x-model menulis "null"
            // atau "undefined" apa adanya ke textarea.
            description: typeof r.description === "string" ? r.description : "",
```

(c) `bukaLayanan`, cabang Tambah. Ganti baris (dengan indentasi persisnya)

```js
            durasiOpsi: [], durasiDidukung: false,
```

dengan

```js
            durasiOpsi: [], durasiDidukung: false, description: "",
```

(d) Getter penghitung. Tambahkan tepat sebelum `get svcBolehSimpan() {`:

```js
    // Keterangan program: batas yang SAMA dengan backend, 200 kata dan 2000
    // karakter. Ini hanya perkiraan untuk tombol Simpan; backend dan
    // ServiceController yang memutuskan, setelah teksnya dirapikan.
    get svcKataKeterangan() {
      const t = String(this.svcForm.description || "").trim();
      return t === "" ? 0 : t.split(/\s+/u).length;
    },
    get svcKeteranganLebih() {
      return this.svcKataKeterangan > 200 || [...String(this.svcForm.description || "").trim()].length > 2000;
    },
```

(e) Gerbang simpan. Ganti

```js
    get svcBolehSimpan() {
      if (this.svcBusy) return false;
```

dengan

```js
    get svcBolehSimpan() {
      if (this.svcBusy) return false;
      if (this.svcKeteranganLebih) return false;
```

(f) Markup. Tambahkan tepat sebelum baris `            {{-- Opsi durasi lain (2026-11-06): durasi tambahan dengan harga`:

```html
            {{-- Keterangan program (2026-12-07): teks polos yang tampil sebagai
                 cuplikan dua baris + pop-up di kartu booking. Tanpa maxlength,
                 karena maxlength memotong teks tempelan diam-diam; penghitung
                 memberi tahu, dan tombol Simpan mati selama melewati batas. --}}
            <div>
              <label class="lbl" for="svc-keterangan" style="margin-bottom:7px">
                Keterangan program <span style="color:#9499AE;font-weight:500">(opsional)</span>
              </label>
              <textarea id="svc-keterangan" class="inp inp-blue" rows="6" x-model="svcForm.description"
                        style="resize:vertical;line-height:1.5;min-height:120px"
                        placeholder="Mis. untuk siapa sesi ini, apa yang dibahas, dan apa yang perlu disiapkan klien."></textarea>
              <div style="font-size:11.5px;margin-top:5px;line-height:1.5" :style="{ color: svcKeteranganLebih ? '#E0594E' : '#9499AE' }">
                <span x-text="svcKataKeterangan"></span> / 200 kata.
                <span x-show="svcKeteranganLebih">Terlalu panjang: maksimal 200 kata dan 2000 karakter.</span>
                <span x-show="!svcKeteranganLebih">Tampil di halaman booking sebagai cuplikan, teks lengkap muncul saat klien menekan "Selengkapnya".</span>
              </div>
            </div>
```

Catatan: elemen penghitung memakai `style` statis DAN `:style` **objek**. Ini aman; `:style` string akan menghapus gaya statisnya.

- [ ] **Step 4: Jalankan tes JS baru, seluruh tes JS, dan tes PHP yang merender dasbor**

Run:

```bash
node tests/js/keterangan-program.test.mjs
for f in tests/js/*.test.mjs; do node "$f" >/dev/null || echo "GAGAL $f"; done
docker run --rm -v "$PWD/..":/pf -v "$PWD/../main/vendor":/pf/keterangan-program/vendor \
  -w /pf/keterangan-program php:8.4-cli php vendor/bin/phpunit --no-coverage --filter 'StyleBindingTest|FokusModalTest|KeteranganProgramTest'
```

Expected: `semua lolos`, tidak ada baris `GAGAL`, PHPUnit OK.

- [ ] **Step 5: Commit**

```bash
git add resources/views/dashboard.blade.php tests/js/keterangan-program.test.mjs
git commit -m "feat(keterangan-program): textarea dan penghitung kata di form layanan

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Cuplikan dan pop-up di kartu booking

**Files:**
- Modify: `resources/views/booking.blade.php`
- Modify: `public/css/app.css`
- Test: `tests/Feature/KeteranganProgramTest.php` (tambah tes render)

**Interfaces:**
- Consumes: `x.desc` dari `BookingApi::mapService` (sudah ada, diisi BE Task 4); `pilihKartu(x)` yang sudah ada
- Produces: state `keterangan`/`keteranganAsal`; metode `bukaKeterangan(x, el)`, `tutupKeterangan()`, `pilihDariKeterangan()`

- [ ] **Step 1: Tulis tes yang gagal**

Tambahkan di akhir kelas `KeteranganProgramTest` (sebelum `}` penutup kelas):

```php
    private function halamanBooking(?string $keterangan): string
    {
        Http::fake([
            '*/api/v1/public/config' => Http::response(['minBookingNoticeMinutes' => 60, 'maxAdvanceDays' => 60], 200),
            '*/api/v1/public/professionals/*/services*' => Http::response(['data' => [
                ['id' => 488, 'name' => 'Konsultasi', 'price' => 500000, 'durationMinutes' => 60,
                    'clinicId' => 4, 'paymentMethods' => ['xendit'], 'usd' => null, 'description' => $keterangan],
            ]], 200),
            '*/api/v1/public/practices' => Http::response(['data' => [['id' => 4, 'name' => 'Klinik Sehat']]], 200),
            '*/api/v1/public/professionals*' => Http::response(['items' => [['id' => 34, 'fullName' => 'Dianda Azani']]], 200),
        ]);

        return $this->get('/klinik-sehat')->assertOk()->getContent();
    }

    public function test_kartu_booking_punya_cuplikan_dan_pop_up_keterangan(): void
    {
        $html = $this->halamanBooking('Sesi 1:1 untuk dewasa');

        $this->assertStringContainsString('class="svc-desc"', $html);
        $this->assertStringContainsString('bukaKeterangan(x, $el)', $html);
        $this->assertStringContainsString('role="dialog"', $html);
        $this->assertStringContainsString('Pilih layanan ini', $html);
        // Teks pengguna dirender dengan x-text, tidak pernah sebagai HTML.
        $this->assertStringNotContainsString('x-html="keterangan', $html);
    }

    public function test_keterangan_berisi_html_tidak_pernah_masuk_halaman_mentah(): void
    {
        $html = $this->halamanBooking('<img src=x onerror=alert(1)>');

        $this->assertStringNotContainsString('<img src=x onerror=alert(1)>', $html);
    }
```

- [ ] **Step 2: Jalankan, pastikan gagal**

Run: `... phpunit --no-coverage --filter KeteranganProgramTest`
Expected: FAIL pada `test_kartu_booking_punya_cuplikan_dan_pop_up_keterangan` (belum ada `svc-desc`). Tes HTML mentah kemungkinan sudah lolos, karena data layanan di-embed lewat JSON yang di-escape; tes itu menjaga agar tetap begitu.

- [ ] **Step 3: Implementasi `booking.blade.php`**

(a) Ganti baris cuplikan yang sudah ada

```html
                    <div x-show="x.desc" style="font-size:13px;color:#6B7090;margin-top:5px;line-height:1.5" x-text="x.desc"></div>
```

dengan

```html
                    {{-- Keterangan program (2026-12-07): dua baris cuplikan, teks
                         lengkap di pop-up. Tombolnya menghentikan klik dan tombol
                         keyboard di sini (.stop) supaya membaca tidak ikut memilih
                         layanan. Teks pengguna selalu lewat x-text, tidak pernah
                         sebagai HTML. --}}
                    <div x-show="x.desc" class="svc-desc" x-text="x.desc"></div>
                    <button type="button" x-show="x.desc" class="svc-desc-lagi"
                            @click.stop="bukaKeterangan(x, $el)" @keydown.enter.stop @keydown.space.stop
                            :aria-label="'Keterangan lengkap ' + x.name">Selengkapnya</button>
```

(b) State dan metode. Ganti

```js
    pilihKartu(x) { if (!this.kartuDipilih(x)) this.selectService(x.key); },
```

dengan

```js
    pilihKartu(x) { if (!this.kartuDipilih(x)) this.selectService(x.key); },
    // Pop-up keterangan program (2026-12-07). `keteranganAsal` = tombol yang
    // membukanya, supaya fokus kembali ke sana saat pop-up ditutup.
    keterangan: null,
    keteranganAsal: null,
    bukaKeterangan(x, el) { this.keterangan = x; this.keteranganAsal = el || null; },
    tutupKeterangan() {
      this.keterangan = null;
      const asal = this.keteranganAsal;
      this.keteranganAsal = null;
      if (asal) this.$nextTick(() => asal.focus({ preventScroll: true }));
    },
    pilihDariKeterangan() {
      const x = this.keterangan;
      if (x) this.pilihKartu(x);
      this.tutupKeterangan();
    },
```

(c) Markup pop-up. Tambahkan tepat setelah baris `<div class="bk-wrap" x-data="bookingApp()" x-cloak>`:

```html

  {{-- ═══ POP-UP KETERANGAN PROGRAM (2026-12-07) ═══
       Satu untuk seluruh halaman, diisi layanan yang tombolnya ditekan. x-trap
       mengunci Tab di dalam kartu (plugin Focus, sudah dimuat layout base). --}}
  <div x-show="keterangan" class="ket-latar" @click.self="tutupKeterangan()"
       @keydown.escape.window="keterangan && tutupKeterangan()">
    <div class="ket-kartu" role="dialog" aria-modal="true" aria-labelledby="ket-judul" x-trap.noscroll="!!keterangan">
      <div id="ket-judul" class="ket-judul" x-text="keterangan ? keterangan.name : ''"></div>
      <div class="ket-isi" x-text="keterangan ? keterangan.desc : ''"></div>
      <div class="ket-aksi">
        <button type="button" class="btn-back" @click="tutupKeterangan()">Tutup</button>
        <button type="button" class="btn-next" @click="pilihDariKeterangan()">Pilih layanan ini</button>
      </div>
    </div>
  </div>
```

- [ ] **Step 4: Implementasi `public/css/app.css`**

Tambahkan tepat setelah baris yang diawali `.svc-card.sel .radio {`:

```css
/* Keterangan program (2026-12-07): cuplikan dua baris di kartu, teks lengkap di pop-up. */
.svc-desc { font-size: 13px; color: #6B7090; margin-top: 5px; line-height: 1.5; white-space: pre-line; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.svc-desc-lagi { background: none; border: 0; padding: 0; margin-top: 4px; font: inherit; font-size: 12.5px; font-weight: 700; color: #425FAD; cursor: pointer; text-decoration: underline; text-underline-offset: 2px; }
.ket-latar { position: fixed; inset: 0; z-index: 60; background: rgba(30,34,54,.45); display: flex; align-items: center; justify-content: center; padding: 16px; }
.ket-kartu { background: #fff; border-radius: 16px; width: 100%; max-width: 520px; max-height: calc(100vh - 32px); display: flex; flex-direction: column; box-shadow: 0 20px 50px -12px rgba(30,42,82,.35); }
.ket-judul { padding: 20px 22px 0; font-size: 17px; font-weight: 800; color: #1E2236; overflow-wrap: anywhere; }
.ket-isi { padding: 12px 22px; font-size: 14px; color: #3D4260; line-height: 1.6; white-space: pre-line; overflow-wrap: anywhere; overflow-y: auto; }
.ket-aksi { display: flex; gap: 10px; align-items: center; padding: 14px 22px 20px; border-top: 1px solid #EEF0F6; }
```

- [ ] **Step 5: Jalankan tes, lalu seluruh suite FE**

Run:

```bash
docker run --rm -v "$PWD/..":/pf -v "$PWD/../main/vendor":/pf/keterangan-program/vendor \
  -w /pf/keterangan-program php:8.4-cli php vendor/bin/phpunit --no-coverage 2>&1 | tail -5
for f in tests/js/*.test.mjs; do node "$f" >/dev/null || echo "GAGAL $f"; done
```

Expected: PHPUnit OK (kegagalan yang dicatat di baseline boleh tetap ada, tapi tidak boleh bertambah). Tidak ada `GAGAL`.

- [ ] **Step 6: Commit**

```bash
git add resources/views/booking.blade.php public/css/app.css tests/Feature/KeteranganProgramTest.php
git commit -m "feat(keterangan-program): cuplikan dan pop-up keterangan di kartu booking

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: Smoke test di browser

Tes unit tidak merender Alpine. Clamp 2 baris, pop-up, `.stop`, Esc, dan fokus hanya terbukti di browser sungguhan.

- [ ] **Step 1: Jalankan FE lokal dengan backend stub**

Ikuti memori `fe-local-browser-smoke-test`: salin worktree ke scratchpad, siapkan `.env` sqlite + `PRAKTIQU_API_BASE=http://pq-stub:8766`, lalu jalankan `php artisan serve` dan stub Python di satu jaringan Docker. Stub-nya menjawab:
- `/api/v1/public/professionals/*/services` dengan dua layanan. Yang pertama punya `description` 120 kata berisi tiga paragraf. Yang kedua tanpa `description`.
- `/api/v1/public/professionals` dengan satu psikolog.
- `/api/v1/public/practices` dengan satu klinik.
- `/api/v1/public/config` dengan `{"minBookingNoticeMinutes":60,"maxAdvanceDays":60}`.
- Semua path lain dengan `{"data":[],"items":[],"total":0}`.

- [ ] **Step 2: Periksa di Playwright, desktop (1280×800) dan ponsel (390×844)**

Kelima hal ini harus benar semua, dengan tangkapan layar sebagai bukti:
1. Kartu pertama menampilkan tepat 2 baris cuplikan + "Selengkapnya". Kartu kedua tidak menampilkan keduanya.
2. Klik "Selengkapnya": pop-up terbuka dengan judul = nama layanan, paragraf terpisah, dan kartu **tidak** ikut terpilih (`aria-checked="false"`).
3. Esc menutup pop-up dan fokus kembali ke tombol "Selengkapnya".
4. Klik latar menutup pop-up.
5. "Pilih layanan ini" memilih layanan itu (`aria-checked="true"`) dan menutup pop-up.

Juga periksa form Ubah di dasbor: textarea terisi, penghitung berubah saat mengetik, dan lebih dari 200 kata membuat penghitung merah dan tombol Simpan mati.

- [ ] **Step 3: Catat hasil.** Kalau ada yang tidak sesuai (misalnya z-index pop-up kalah oleh footer langkah), perbaiki di `app.css` atau Blade, jalankan ulang Task 8 Step 5, lalu commit dengan pesan `fix(keterangan-program): ...`.

---

### Task 10: Rilis (butuh persetujuan pengguna di setiap langkah keluar)

- [ ] **Step 1: Kueri baca-saja di produksi, untuk catatan saja (bukan penghalang)**

```sql
SELECT COUNT(*) AS bukan_objek
FROM wp_kc_service_doctor_mapping
WHERE extra IS NOT NULL AND TRIM(extra) <> ''
  AND (JSON_VALID(extra) = 0 OR JSON_TYPE(extra) <> 'OBJECT');
```

Jalankan lewat `ssh praktiqu-hostinger` hanya kalau pengguna setuju. Kalau SSH timeout, minta pengguna mematikan Cloudflare WARP (memori `warp-blocks-hostinger-ssh`).

- [ ] **Step 2: Push dua cabang** (setelah pengguna setuju)

```bash
cd /home/ahmad/projects/nextjs-appointment-praktiqu && git push -u origin feat/keterangan-program
cd /home/ahmad/projects/praktiqu-fe/keterangan-program && git push -u origin feat/keterangan-program
```

Push BE butuh SSH key khusus repo (memori `git-push-ssh-key-setup`), dan push FE butuh `id_ed25519_praktiqu_fe` (memori `laravel-fe-repo-access`). Tidak ada `gh`, jadi PR dibuka dari tautan compare.

- [ ] **Step 3: Urutan merge:** BE dulu, lalu FE. Setelah setiap merge, pastikan build Hostinger benar-benar jalan (memori `hostinger-auto-deploy-skipped-merges`).
