# Laporan maintenance mingguan — Rencana 1: fondasi, cek server, dan PDF

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Satu perintah (`npm run maintenance:jalankan`) menjalankan 14 cek otomatis terhadap produksi
lewat SSH (read-only), menyiapkan isian untuk 14 item manual, dan satu perintah lagi
(`npm run maintenance:render`) menghasilkan `laporan.pdf` mingguan sesuai spec.

**Architecture:** Data dikumpulkan dalam **dua sesi SSH**: satu batch SQL read-only dengan penanda
per kueri, dan satu skrip shell yang membaca log serta berkas. Pemeriksa adalah fungsi murni
`Konteks → HasilItem`, sehingga semuanya bisa diuji unit tanpa server. Runner membungkus setiap
pemeriksa supaya exception menjadi `tidak_diperiksa`, bukan `lolos`. Item tanpa pemeriksa masuk ke
`manual.yaml`. Render menggabungkan `hasil.json` dan `manual.yaml` menjadi HTML, lalu PDF lewat
Chromium Playwright.

**Tech Stack:** TypeScript dijalankan `tsx`, Vitest (sudah ada), `@playwright/test` (sudah ada,
untuk `chromium.launch` + `page.pdf`), `yaml@2.9.0` (devDependency baru), `ssh` + `mysql` di
Hostinger.

**Spec:** `docs/superpowers/specs/2026-12-02-laporan-maintenance-mingguan-design.md`. Rencana 2
(otomatisasi alur browser A1, A2, B1, B3–B5, P1, P2, P4, G3) ditulis terpisah setelah Task 12.

## Global Constraints

- **Uji yang tidak berjalan tidak pernah dihitung lolos.** Setiap exception, data yang hilang, atau
  SSH yang gagal menghasilkan `tidak_diperiksa`.
- Verdict: `tidak_aman` bila ada item **kritis** `gagal`; `aman` hanya bila **semua 28** item
  `lolos`; selain itu `aman_dengan_catatan`.
- Semua akses database lewat SSH bersifat **read-only**: batch selalu diawali
  `SET SESSION TRANSACTION READ ONLY;`, dan hanya berisi `SELECT`.
- Kredensial tidak pernah masuk repo, log, atau laporan. `.env.maintenance` dan
  `laporan-maintenance/` di-gitignore. Kredensial DB hanya ada di Hostinger (`~/.praktiqu-maintenance.cnf`).
- Tabel bukti **tidak memuat nama klien**; yang ditampilkan hanya ID janji, ID psikolog, dan nama psikolog.
- Status janji WP: `0` batal, `1` booked, `2` pending, `3` check-out, `4` check-in. Status aktif
  (yang menutup slot) adalah `1, 2, 4`.
- Tanggal "hari ini" = WIB: `DATE(UTC_TIMESTAMP() + INTERVAL 7 HOUR)` di SQL dan `tanggalWib()` di TS.
  Kolom Prisma (`requestedAt`, `paidAt`, `lastErrorAt`) disimpan UTC, jadi dibandingkan dengan
  `UTC_TIMESTAMP()`.
- Semua teks laporan berbahasa Indonesia, dalam sentence case.
- SSH ke Hostinger gagal bila Cloudflare WARP menyala. Pesan error harus menyebut ini.
- Jangan jalankan `npm install` biasa di worktree. `node_modules` di sini adalah symlink bersama, jadi
  pakai `npm install … --package-lock-only`.

## File Structure

```
scripts/maintenance/
  kontrak.ts            # tipe Status/Area/Bukti/HasilItem/ItemUji/BerkasHasil + nama area
  verdict.ts            # statusTerburuk, statusItem, statusArea, hitungVerdict (murni)
  daftar.ts             # DAFTAR: 28 ItemUji
  config.ts             # uraiEnv, muatConfig → Config
  tanggal.ts            # tanggalWib, mingguIso, periodeMinggu, tanggalPanjang
  kueri.ts              # susunKueri(Config) → Record<id, SELECT>
  runner.ts             # Konteks, Pemeriksa, DataTidakAda, ambilSql, ambilBerkas, jalankanSemua
  arsip.ts              # bacaMingguLalu(outputDir, tanggal)
  manual.ts             # susunKerangkaManual, bacaManual, periksaManual, hasilDariManual
  jalankan.ts           # entry: kumpulkan data → hasil.json + manual.yaml
  render.ts             # entry: hasil.json + manual.yaml → laporan.html → laporan.pdf
  sumber/ssh.ts         # jalankanSsh, pesanSsh
  sumber/ssh-sql.ts     # susunBatch, uraiBatch, perintahMysql, Baris
  sumber/ssh-berkas.ts  # susunSkripBerkas, uraiBerkas
  pemeriksa/bantu.ts    # tabelDari, angka, hasil (pembuat HasilItem ringkas)
  pemeriksa/otomatis.ts # J1–J4
  pemeriksa/data.ts     # D1–D4, P3, G1
  pemeriksa/server.ts   # A3, S1–S3, ambilCommitLive, waktuErrorLogWp
  pemeriksa/index.ts    # PEMERIKSA: Record<id, Pemeriksa>
  render/html.ts        # susunHtml(DataLaporan) (murni)
  server/buat-cnf.sh    # dijalankan DI Hostinger: membuat ~/.praktiqu-maintenance.cnf
.env.maintenance.example
tests/maintenance/      # satu *.test.ts per modul murni
docs/deploy/2026-12-02-laporan-maintenance-setup.md   # runbook Fase 0
docs/panduan/laporan-maintenance/README.md            # panduan tiap Senin
```

Kueri SQL ditaruh sebagai string di `kueri.ts`, bukan file `sql/*.sql` seperti di spec §9. Alasannya,
kueri membutuhkan `TEST_CLINIC_ID` dari config, dan string di TS bisa diuji tanpa fs. Isi kuerinya
tetap satu `SELECT` per id.

---

### Task 1: Kontrak, verdict, dan kerangka proyek

**Files:**
- Create: `scripts/maintenance/kontrak.ts`, `scripts/maintenance/verdict.ts`, `.env.maintenance.example`
- Modify: `.gitignore`, `package.json` (scripts + devDependency `yaml`)
- Test: `tests/maintenance/verdict.test.ts`

**Interfaces:**
- Produces: `Status`, `Area`, `Cara`, `Bukti`, `HasilItem`, `ItemUji`, `BerkasHasil`, `URUTAN_AREA`,
  `NAMA_AREA`, `STATUS_VALID` (kontrak.ts); `Verdict`, `Ringkasan`, `statusTerburuk(s: Status[]): Status`,
  `statusItem(id: string, hasil: HasilItem[]): Status`, `statusArea(area: Area, items: ItemUji[], hasil: HasilItem[]): Status`,
  `hitungVerdict(items: ItemUji[], hasil: HasilItem[]): Ringkasan` (verdict.ts).

- [ ] **Step 1: Tulis `kontrak.ts`**

```ts
// scripts/maintenance/kontrak.ts
/** Kontrak bersama laporan maintenance mingguan. Spec: docs/superpowers/specs/2026-12-02-laporan-maintenance-mingguan-design.md */

export type Status = 'lolos' | 'catatan' | 'gagal' | 'tidak_diperiksa';
export type Area = 'A' | 'B' | 'P' | 'G' | 'J' | 'D' | 'S';
export type Cara = 'otomatis' | 'manual' | 'semi';

export type Bukti =
  | { jenis: 'screenshot'; berkas: string; keterangan: string }
  | { jenis: 'tabel'; kolom: string[]; baris: string[][] };

export interface HasilItem {
  id: string;
  status: Status;
  /** Bahasa awam, 1–3 kalimat. */
  deskripsi: string;
  bukti: Bukti[];
  /** Endpoint, kode, ID, pesan error. Untuk dev. */
  teknis?: string;
  /** Wajib bila status bukan 'lolos'. */
  tindakLanjut?: string;
  /** Siapa yang benar-benar memeriksa item ini minggu ini. */
  oleh: 'script' | 'manusia';
  /** Angka untuk dibandingkan dengan minggu lalu (mis. S2). */
  metrik?: Record<string, number>;
}

export interface ItemUji {
  id: string;
  area: Area;
  judul: string;
  kritis: boolean;
  /** Cara yang dituju spec. Minggu ini bisa saja dikerjakan manusia — lihat HasilItem.oleh. */
  cara: Cara;
  /** "Kenapa dicek", satu kalimat awam. */
  alasan: string;
}

/** Isi hasil.json yang ditulis `jalankan.ts`. */
export interface BerkasHasil {
  tanggal: string;
  dibuat: string;
  commitLive: string | null;
  hasil: HasilItem[];
}

export const URUTAN_AREA: Area[] = ['A', 'B', 'P', 'G', 'J', 'D', 'S'];

export const NAMA_AREA: Record<Area, string> = {
  A: 'Akses dan login',
  B: 'Booking',
  P: 'Pembayaran',
  G: 'Sinkron Google Calendar',
  J: 'Proses otomatis',
  D: 'Kesehatan data',
  S: 'Server dan rilis',
};

export const STATUS_VALID: Status[] = ['lolos', 'catatan', 'gagal', 'tidak_diperiksa'];
```

- [ ] **Step 2: Tulis tes verdict yang gagal**

```ts
// tests/maintenance/verdict.test.ts
import { describe, expect, it } from 'vitest';
import type { HasilItem, ItemUji, Status } from '../../scripts/maintenance/kontrak';
import { hitungVerdict, statusArea, statusTerburuk } from '../../scripts/maintenance/verdict';

const item = (id: string, kritis: boolean): ItemUji => ({
  id, area: id[0] as ItemUji['area'], judul: id, kritis, cara: 'otomatis', alasan: 'x',
});
const hasil = (id: string, status: Status): HasilItem => ({ id, status, deskripsi: 'x', bukti: [], oleh: 'script' });

const ITEMS = [item('A1', true), item('A2', false), item('J1', true)];

describe('hitungVerdict', () => {
  it('aman hanya bila semua lolos', () => {
    const r = hitungVerdict(ITEMS, [hasil('A1', 'lolos'), hasil('A2', 'lolos'), hasil('J1', 'lolos')]);
    expect(r).toEqual({ verdict: 'aman', total: 3, lolos: 3, kritisGagal: 0, catatan: 0 });
  });

  it('non-kritis gagal → aman dengan catatan', () => {
    const r = hitungVerdict(ITEMS, [hasil('A1', 'lolos'), hasil('A2', 'gagal'), hasil('J1', 'lolos')]);
    expect(r.verdict).toBe('aman_dengan_catatan');
    expect(r.catatan).toBe(1);
  });

  it('kritis tidak diperiksa → aman dengan catatan, bukan aman', () => {
    const r = hitungVerdict(ITEMS, [hasil('A1', 'tidak_diperiksa'), hasil('A2', 'lolos'), hasil('J1', 'lolos')]);
    expect(r.verdict).toBe('aman_dengan_catatan');
  });

  it('satu kritis gagal → tidak aman', () => {
    const r = hitungVerdict(ITEMS, [hasil('A1', 'lolos'), hasil('A2', 'lolos'), hasil('J1', 'gagal')]);
    expect(r).toEqual({ verdict: 'tidak_aman', total: 3, lolos: 2, kritisGagal: 1, catatan: 0 });
  });

  it('item tanpa hasil dihitung tidak diperiksa', () => {
    const r = hitungVerdict(ITEMS, [hasil('A1', 'lolos'), hasil('A2', 'lolos')]);
    expect(r.verdict).toBe('aman_dengan_catatan');
    expect(r.lolos).toBe(2);
  });
});

describe('statusArea', () => {
  it('mengambil status terburuk di area itu saja', () => {
    expect(statusArea('A', ITEMS, [hasil('A1', 'catatan'), hasil('A2', 'lolos'), hasil('J1', 'gagal')])).toBe('catatan');
  });

  it('urutan keparahan: gagal > tidak_diperiksa > catatan > lolos', () => {
    expect(statusTerburuk(['lolos', 'catatan', 'tidak_diperiksa'])).toBe('tidak_diperiksa');
    expect(statusTerburuk(['tidak_diperiksa', 'gagal'])).toBe('gagal');
    expect(statusTerburuk([])).toBe('tidak_diperiksa');
  });
});
```

- [ ] **Step 3: Jalankan tes, pastikan gagal**

Run: `npx vitest run tests/maintenance/verdict.test.ts`
Expected: FAIL — `Failed to resolve import "../../scripts/maintenance/verdict"`

- [ ] **Step 4: Tulis `verdict.ts`**

```ts
// scripts/maintenance/verdict.ts
import type { Area, HasilItem, ItemUji, Status } from './kontrak';

export type Verdict = 'aman' | 'aman_dengan_catatan' | 'tidak_aman';

export interface Ringkasan {
  verdict: Verdict;
  total: number;
  lolos: number;
  kritisGagal: number;
  /** Item yang bukan lolos dan bukan kritis-gagal. */
  catatan: number;
}

const PERINGKAT: Record<Status, number> = { lolos: 0, catatan: 1, tidak_diperiksa: 2, gagal: 3 };

export function statusTerburuk(daftar: Status[]): Status {
  if (daftar.length === 0) return 'tidak_diperiksa';
  return daftar.reduce((a, b) => (PERINGKAT[b] > PERINGKAT[a] ? b : a));
}

export function statusItem(id: string, hasil: HasilItem[]): Status {
  return hasil.find((h) => h.id === id)?.status ?? 'tidak_diperiksa';
}

export function statusArea(area: Area, items: ItemUji[], hasil: HasilItem[]): Status {
  return statusTerburuk(items.filter((i) => i.area === area).map((i) => statusItem(i.id, hasil)));
}

export function hitungVerdict(items: ItemUji[], hasil: HasilItem[]): Ringkasan {
  let lolos = 0;
  let kritisGagal = 0;
  for (const item of items) {
    const s = statusItem(item.id, hasil);
    if (s === 'lolos') lolos++;
    else if (s === 'gagal' && item.kritis) kritisGagal++;
  }
  const total = items.length;
  const verdict: Verdict =
    kritisGagal > 0 ? 'tidak_aman' : lolos === total ? 'aman' : 'aman_dengan_catatan';
  return { verdict, total, lolos, kritisGagal, catatan: total - lolos - kritisGagal };
}
```

- [ ] **Step 5: Jalankan tes, pastikan lolos**

Run: `npx vitest run tests/maintenance/verdict.test.ts`
Expected: PASS (7 tests)

- [ ] **Step 6: Kerangka proyek — gitignore, contoh env, scripts npm, dependensi yaml**

Tambahkan di akhir `.gitignore`:

```gitignore

# Laporan maintenance mingguan (kredensial lokal + hasil per minggu)
.env.maintenance
/laporan-maintenance/
```

Buat `.env.maintenance.example`:

```bash
# Salin ke .env.maintenance (di-gitignore) lalu isi. Lihat docs/deploy/2026-12-02-laporan-maintenance-setup.md
SSH_HOST=praktiqu-hostinger
# Path relatif terhadap $HOME di Hostinger
MYSQL_CNF=.praktiqu-maintenance.cnf
WP_DIR=domains/api-appointment.praktiqu.com/public_html
API_DIR=domains/endpoint.praktiqu.com
WP_URL=https://api-appointment.praktiqu.com
# ID klinik uji dari langkah setup (wajib)
TEST_CLINIC_ID=
TEST_DOCTOR_ID=120
TEST_PATIENT_ID=920
# Versi plugin praktiqu-endpoint yang diharapkan live (perbarui tiap rilis plugin)
PLUGIN_VERSION=1.8.6
# Batas disk paket Hostinger dalam GB (lihat hPanel → Dashboard)
DISK_LIMIT_GB=
AMBANG_ERROR_LOG=20
GIT_REMOTE=origin
OUTPUT_DIR=laporan-maintenance
```

Di `package.json`, tambahkan dua baris ini di dalam `"scripts"`, setelah `"openapi:check"`:

```json
    "maintenance:jalankan": "tsx scripts/maintenance/jalankan.ts",
    "maintenance:render": "tsx scripts/maintenance/render.ts",
```

Tambahkan dependensi `yaml` tanpa menyentuh `node_modules` bersama:

Run: `npm install yaml@2.9.0 --save-dev --package-lock-only`
Expected: `package.json` punya `"yaml": "^2.9.0"` di `devDependencies`, dan `package-lock.json` ikut berubah. `node -p "require('yaml').stringify({a:1})"` mencetak `a: 1`.

- [ ] **Step 7: Commit**

```bash
git add scripts/maintenance/kontrak.ts scripts/maintenance/verdict.ts tests/maintenance/verdict.test.ts .gitignore .env.maintenance.example package.json package-lock.json
git commit -m "feat(maintenance): kontrak, aturan verdict, dan kerangka laporan mingguan"
```

---

### Task 2: Daftar 28 item uji

**Files:**
- Create: `scripts/maintenance/daftar.ts`
- Test: `tests/maintenance/daftar.test.ts`

**Interfaces:**
- Consumes: `ItemUji`, `URUTAN_AREA` (Task 1)
- Produces: `DAFTAR: ItemUji[]` (28 item, urut A→S, lalu nomor)

- [ ] **Step 1: Tulis tes yang gagal**

```ts
// tests/maintenance/daftar.test.ts
import { describe, expect, it } from 'vitest';
import { DAFTAR } from '../../scripts/maintenance/daftar';
import { URUTAN_AREA } from '../../scripts/maintenance/kontrak';

describe('DAFTAR', () => {
  it('berisi 28 item dengan id unik', () => {
    expect(DAFTAR).toHaveLength(28);
    expect(new Set(DAFTAR.map((i) => i.id)).size).toBe(28);
  });

  it('huruf pertama id sama dengan area, dan urut per area', () => {
    for (const i of DAFTAR) expect(i.id[0]).toBe(i.area);
    const urutanArea = DAFTAR.map((i) => URUTAN_AREA.indexOf(i.area));
    expect([...urutanArea].sort((a, b) => a - b)).toEqual(urutanArea);
  });

  it('setiap item punya judul dan alasan', () => {
    for (const i of DAFTAR) {
      expect(i.judul.length).toBeGreaterThan(5);
      expect(i.alasan.endsWith('.')).toBe(true);
    }
  });

  it('item kritis sesuai spec §5', () => {
    const kritis = DAFTAR.filter((i) => i.kritis).map((i) => i.id);
    expect(kritis).toEqual(['A1', 'A2', 'A3', 'B1', 'B2', 'B3', 'B5', 'P1', 'P3', 'P4', 'G3', 'J1', 'J2', 'D2', 'S4']);
  });
});
```

- [ ] **Step 2: Jalankan tes, pastikan gagal**

Run: `npx vitest run tests/maintenance/daftar.test.ts`
Expected: FAIL — `Failed to resolve import "../../scripts/maintenance/daftar"`

- [ ] **Step 3: Tulis `daftar.ts`**

```ts
// scripts/maintenance/daftar.ts
import type { ItemUji } from './kontrak';

/** 28 item uji, spec §5. Urutan di sini = urutan di laporan. */
export const DAFTAR: ItemUji[] = [
  { id: 'A1', area: 'A', judul: 'Login akun admin sampai dasbor', kritis: true, cara: 'otomatis', alasan: 'Kalau admin tidak bisa masuk, jadwal dan janji klinik tidak bisa dikelola.' },
  { id: 'A2', area: 'A', judul: 'Login psikolog uji sampai dasbor', kritis: true, cara: 'otomatis', alasan: 'Psikolog harus bisa masuk untuk melihat dan menyetujui sesi.' },
  { id: 'A3', area: 'A', judul: 'WordPress hidup dan plugin praktiqu-endpoint aktif', kritis: true, cara: 'otomatis', alasan: 'Plugin ini jembatan login; pernah terlepas dan login mati 7 minggu.' },
  { id: 'B1', area: 'B', judul: 'Booking publik di klinik uji', kritis: true, cara: 'otomatis', alasan: 'Kalau ini gagal, klien tidak bisa membuat janji sama sekali.' },
  { id: 'B2', area: 'B', judul: 'Email booking sampai ke klien dan psikolog', kritis: true, cara: 'manual', alasan: 'Klien dan psikolog mengandalkan email untuk tahu jadwalnya.' },
  { id: 'B3', area: 'B', judul: 'Janji uji muncul di dasbor admin dan psikolog', kritis: true, cara: 'otomatis', alasan: 'Janji yang tidak terlihat staf sama saja dengan janji yang hilang.' },
  { id: 'B4', area: 'B', judul: 'Pindah jadwal lalu batal, slot terbuka lagi', kritis: false, cara: 'otomatis', alasan: 'Slot yang tidak terbuka lagi setelah batal mengurangi kapasitas psikolog.' },
  { id: 'B5', area: 'B', judul: 'Psikolog menyetujui booking yang sudah dibayar', kritis: true, cara: 'otomatis', alasan: 'Booking berbayar baru terjadwal setelah disetujui psikolog.' },
  { id: 'P1', area: 'P', judul: 'Halaman pembayaran Xendit terbuka dengan nominal benar', kritis: true, cara: 'otomatis', alasan: 'Klien tidak bisa membayar bila halaman ini gagal atau nominalnya salah.' },
  { id: 'P2', area: 'P', judul: 'Harga USD klinik internasional benar', kritis: false, cara: 'otomatis', alasan: 'Klinik internasional menagih dalam dolar.' },
  { id: 'P3', area: 'P', judul: 'Tidak ada pembayaran nyangkut', kritis: true, cara: 'otomatis', alasan: 'Klien yang sudah membayar harus mendapat jadwal.' },
  { id: 'P4', area: 'P', judul: 'Pembayaran sungguhan booking uji diterima', kritis: true, cara: 'semi', alasan: 'Membuktikan uang masuk dan sistem mengenalinya sebagai lunas.' },
  { id: 'P5', area: 'P', judul: 'Refund booking uji sudah diajukan', kritis: false, cara: 'manual', alasan: 'Uang uji harus kembali supaya pembukuan bersih.' },
  { id: 'G1', area: 'G', judul: 'Koneksi Google Calendar semua psikolog', kritis: false, cara: 'otomatis', alasan: 'Koneksi yang putus membuat acara pribadi psikolog tidak menutup slot booking.' },
  { id: 'G2', area: 'G', judul: 'Booking uji muncul di Google Calendar psikolog', kritis: false, cara: 'manual', alasan: 'Psikolog melihat jadwalnya dari Google Calendar.' },
  { id: 'G3', area: 'G', judul: 'Acara di Google Calendar menutup slot booking', kritis: true, cara: 'semi', alasan: 'Mencegah klien memesan jam saat psikolog punya acara lain.' },
  { id: 'J1', area: 'J', judul: 'Reminder sesi terkirim', kritis: true, cara: 'otomatis', alasan: 'Klien yang tidak diingatkan lebih sering tidak datang.' },
  { id: 'J2', area: 'J', judul: 'Job otomatis tidak macet', kritis: true, cara: 'otomatis', alasan: 'Pembatalan dan penyelesaian otomatis pernah mati diam-diam selama dua bulan.' },
  { id: 'J3', area: 'J', judul: 'Antrean job WordPress sehat', kritis: false, cara: 'otomatis', alasan: 'Antrean yang macet menunda semua proses otomatis.' },
  { id: 'J4', area: 'J', judul: 'Cron pemindaian bentrok hidup', kritis: false, cara: 'otomatis', alasan: 'Pemindaian ini memberi tahu staf bila ada jadwal bentrok.' },
  { id: 'D1', area: 'D', judul: 'Janji pending yang sudah lewat waktunya', kritis: false, cara: 'otomatis', alasan: 'Janji menggantung membingungkan klien dan laporan.' },
  { id: 'D2', area: 'D', judul: 'Janji bentrok', kritis: true, cara: 'otomatis', alasan: 'Dua klien di jam yang sama untuk satu psikolog berarti salah satunya dirugikan.' },
  { id: 'D3', area: 'D', judul: 'Janji mendatang tanpa harga layanan', kritis: false, cara: 'otomatis', alasan: 'Janji yang layanannya hilang tidak bisa ditagih dengan benar.' },
  { id: 'D4', area: 'D', judul: 'Booking menunggu persetujuan terlalu lama', kritis: false, cara: 'otomatis', alasan: 'Klien yang sudah membayar menunggu kepastian jadwal.' },
  { id: 'S1', area: 'S', judul: 'Versi live sama dengan kode terbaru', kritis: false, cara: 'otomatis', alasan: 'Perbaikan yang sudah di-merge belum tentu sudah live.' },
  { id: 'S2', area: 'S', judul: 'Error di log aplikasi', kritis: false, cara: 'otomatis', alasan: 'Lonjakan error adalah tanda awal masalah.' },
  { id: 'S3', area: 'S', judul: 'Kapasitas disk, database, dan koneksi', kritis: false, cara: 'otomatis', alasan: 'Disk yang penuh membuat aplikasi berhenti.' },
  { id: 'S4', area: 'S', judul: 'Backup database terbaru ada', kritis: true, cara: 'manual', alasan: 'Tanpa backup, data yang rusak tidak bisa dipulihkan.' },
];
```

- [ ] **Step 4: Jalankan tes, pastikan lolos**

Run: `npx vitest run tests/maintenance/daftar.test.ts`
Expected: PASS (4 tests)

- [ ] **Step 5: Commit**

```bash
git add scripts/maintenance/daftar.ts tests/maintenance/daftar.test.ts
git commit -m "feat(maintenance): daftar 28 item uji"
```

---

### Task 3: Config dan tanggal

**Files:**
- Create: `scripts/maintenance/config.ts`, `scripts/maintenance/tanggal.ts`
- Test: `tests/maintenance/config.test.ts`, `tests/maintenance/tanggal.test.ts`

**Interfaces:**
- Produces: `Config` (field: `sshHost, mysqlCnf, wpDir, apiDir, wpUrl, testClinicId, testDoctorId, testPatientId, pluginVersion, diskLimitGb, ambangErrorLog, gitRemote, outputDir`), `uraiEnv(teks: string): Record<string,string>`, `muatConfig(env: Record<string,string>): Config`, `bacaConfig(path?: string): Config`; `tanggalWib(d: Date): string` (YYYY-MM-DD), `mingguIso(tgl: string): number`, `periodeMinggu(tgl: string): string`, `tanggalPanjang(tgl: string): string`.

- [ ] **Step 1: Tulis tes yang gagal**

```ts
// tests/maintenance/config.test.ts
import { describe, expect, it } from 'vitest';
import { muatConfig, uraiEnv } from '../../scripts/maintenance/config';

const LENGKAP = { TEST_CLINIC_ID: '45', PLUGIN_VERSION: '1.8.6', DISK_LIMIT_GB: '100' };

describe('uraiEnv', () => {
  it('membaca KEY=VALUE, melewati komentar dan baris kosong, membuang kutip', () => {
    expect(uraiEnv('# komentar\n\nA=1\nB="dua"\nC=\'tiga\'\r\nD = empat \n')).toEqual({ A: '1', B: 'dua', C: 'tiga', D: 'empat' });
  });
});

describe('muatConfig', () => {
  it('mengisi bawaan dan membaca angka', () => {
    const c = muatConfig(LENGKAP);
    expect(c.sshHost).toBe('praktiqu-hostinger');
    expect(c.testClinicId).toBe(45);
    expect(c.testDoctorId).toBe(120);
    expect(c.ambangErrorLog).toBe(20);
    expect(c.wpUrl).toBe('https://api-appointment.praktiqu.com');
  });

  it('menyebut semua kunci wajib yang hilang sekaligus', () => {
    expect(() => muatConfig({})).toThrow(/TEST_CLINIC_ID wajib diisi[\s\S]*PLUGIN_VERSION wajib diisi[\s\S]*DISK_LIMIT_GB wajib diisi/);
  });

  it('menolak nilai yang tidak aman dipakai di perintah shell', () => {
    expect(() => muatConfig({ ...LENGKAP, WP_DIR: 'a; rm -rf ~' })).toThrow(/WP_DIR hanya boleh/);
  });

  it('menolak angka bukan bilangan bulat positif', () => {
    expect(() => muatConfig({ ...LENGKAP, TEST_CLINIC_ID: '4x' })).toThrow(/TEST_CLINIC_ID harus bilangan bulat positif/);
  });

  it('menolak WP_URL bukan https', () => {
    expect(() => muatConfig({ ...LENGKAP, WP_URL: 'http://x.com' })).toThrow(/WP_URL/);
  });
});
```

```ts
// tests/maintenance/tanggal.test.ts
import { describe, expect, it } from 'vitest';
import { mingguIso, periodeMinggu, tanggalPanjang, tanggalWib } from '../../scripts/maintenance/tanggal';

describe('tanggal', () => {
  it('tanggalWib memakai UTC+7', () => {
    expect(tanggalWib(new Date('2026-12-06T17:30:00Z'))).toBe('2026-12-07');
    expect(tanggalWib(new Date('2026-12-06T16:59:00Z'))).toBe('2026-12-06');
  });

  it('mingguIso', () => {
    expect(mingguIso('2026-12-07')).toBe(50);
    expect(mingguIso('2026-01-01')).toBe(1);
    expect(mingguIso('2027-01-01')).toBe(53);
  });

  it('periodeMinggu = Senin s.d. Minggu sebelum tanggal laporan', () => {
    expect(periodeMinggu('2026-12-07')).toBe('30 Nov – 6 Des 2026');
    expect(periodeMinggu('2027-01-04')).toBe('28 Des 2026 – 3 Jan 2027');
  });

  it('tanggalPanjang', () => {
    expect(tanggalPanjang('2026-12-07')).toBe('Senin, 7 Desember 2026');
  });
});
```

- [ ] **Step 2: Jalankan tes, pastikan gagal**

Run: `npx vitest run tests/maintenance/config.test.ts tests/maintenance/tanggal.test.ts`
Expected: FAIL — modul tidak ditemukan

- [ ] **Step 3: Tulis `config.ts`**

```ts
// scripts/maintenance/config.ts
import { readFileSync } from 'node:fs';

export interface Config {
  sshHost: string;
  /** Path relatif $HOME di Hostinger. */
  mysqlCnf: string;
  wpDir: string;
  apiDir: string;
  wpUrl: string;
  testClinicId: number;
  testDoctorId: number;
  testPatientId: number;
  pluginVersion: string;
  diskLimitGb: number;
  ambangErrorLog: number;
  gitRemote: string;
  outputDir: string;
}

export function uraiEnv(teks: string): Record<string, string> {
  const hasil: Record<string, string> = {};
  for (const baris of teks.split(/\r?\n/)) {
    const t = baris.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i <= 0) continue;
    let v = t.slice(i + 1).trim();
    if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
      v = v.slice(1, -1);
    }
    hasil[t.slice(0, i).trim()] = v;
  }
  return hasil;
}

/** Nilai yang ikut masuk ke perintah shell jarak jauh. */
const AMAN_SHELL = /^[A-Za-z0-9_.\/-]+$/;

export function muatConfig(env: Record<string, string>): Config {
  const salah: string[] = [];

  const teks = (k: string, bawaan?: string): string => {
    const v = env[k] || bawaan;
    if (!v) {
      salah.push(`${k} wajib diisi`);
      return '';
    }
    if (!AMAN_SHELL.test(v)) salah.push(`${k} hanya boleh berisi huruf, angka, _ . / -`);
    return v;
  };

  const angka = (k: string, bawaan?: number): number => {
    const mentah = env[k];
    if (mentah === undefined || mentah === '') {
      if (bawaan === undefined) salah.push(`${k} wajib diisi`);
      return bawaan ?? 0;
    }
    const n = Number(mentah);
    if (!Number.isInteger(n) || n <= 0) {
      salah.push(`${k} harus bilangan bulat positif`);
      return 0;
    }
    return n;
  };

  const wpUrl = env.WP_URL || 'https://api-appointment.praktiqu.com';
  if (!/^https:\/\/[a-z0-9.-]+$/.test(wpUrl)) salah.push('WP_URL harus berbentuk https://domain tanpa garis miring di akhir');

  const config: Config = {
    sshHost: teks('SSH_HOST', 'praktiqu-hostinger'),
    mysqlCnf: teks('MYSQL_CNF', '.praktiqu-maintenance.cnf'),
    wpDir: teks('WP_DIR', 'domains/api-appointment.praktiqu.com/public_html'),
    apiDir: teks('API_DIR', 'domains/endpoint.praktiqu.com'),
    wpUrl,
    testClinicId: angka('TEST_CLINIC_ID'),
    testDoctorId: angka('TEST_DOCTOR_ID', 120),
    testPatientId: angka('TEST_PATIENT_ID', 920),
    pluginVersion: teks('PLUGIN_VERSION'),
    diskLimitGb: angka('DISK_LIMIT_GB'),
    ambangErrorLog: angka('AMBANG_ERROR_LOG', 20),
    gitRemote: teks('GIT_REMOTE', 'origin'),
    outputDir: teks('OUTPUT_DIR', 'laporan-maintenance'),
  };

  if (salah.length) throw new Error(`.env.maintenance tidak lengkap atau salah:\n- ${salah.join('\n- ')}`);
  return config;
}

export function bacaConfig(path = '.env.maintenance'): Config {
  let teks: string;
  try {
    teks = readFileSync(path, 'utf8');
  } catch {
    throw new Error(`${path} tidak ditemukan. Salin .env.maintenance.example ke ${path} lalu isi.`);
  }
  return muatConfig(uraiEnv(teks));
}
```

- [ ] **Step 4: Tulis `tanggal.ts`**

```ts
// scripts/maintenance/tanggal.ts
const BULAN_PENDEK = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const BULAN_PANJANG = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const HARI = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

const keUtc = (tgl: string): Date => new Date(`${tgl}T00:00:00Z`);
const tambahHari = (d: Date, n: number): Date => new Date(d.getTime() + n * 86_400_000);

/** Tanggal kalender WIB (UTC+7) dalam format YYYY-MM-DD. */
export function tanggalWib(d: Date): string {
  return new Date(d.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);
}

/** Nomor minggu ISO-8601 untuk tanggal YYYY-MM-DD. */
export function mingguIso(tgl: string): number {
  const d = keUtc(tgl);
  const hari = (d.getUTCDay() + 6) % 7; // Senin = 0
  const kamis = tambahHari(d, 3 - hari);
  const awalTahun = Date.UTC(kamis.getUTCFullYear(), 0, 1);
  return 1 + Math.floor((kamis.getTime() - awalTahun) / (7 * 86_400_000));
}

/** "30 Nov – 6 Des 2026": Senin s.d. Minggu sebelum tanggal laporan. */
export function periodeMinggu(tgl: string): string {
  const akhir = tambahHari(keUtc(tgl), -1);
  const awal = tambahHari(keUtc(tgl), -7);
  const pendek = (d: Date) => `${d.getUTCDate()} ${BULAN_PENDEK[d.getUTCMonth()]}`;
  const tahunAwal = awal.getUTCFullYear() !== akhir.getUTCFullYear() ? ` ${awal.getUTCFullYear()}` : '';
  return `${pendek(awal)}${tahunAwal} – ${pendek(akhir)} ${akhir.getUTCFullYear()}`;
}

/** "Senin, 7 Desember 2026". */
export function tanggalPanjang(tgl: string): string {
  const d = keUtc(tgl);
  return `${HARI[d.getUTCDay()]}, ${d.getUTCDate()} ${BULAN_PANJANG[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
```

- [ ] **Step 5: Jalankan tes, pastikan lolos**

Run: `npx vitest run tests/maintenance/config.test.ts tests/maintenance/tanggal.test.ts`
Expected: PASS (10 tests)

- [ ] **Step 6: Commit**

```bash
git add scripts/maintenance/config.ts scripts/maintenance/tanggal.ts tests/maintenance/config.test.ts tests/maintenance/tanggal.test.ts
git commit -m "feat(maintenance): config .env.maintenance dan helper tanggal WIB"
```

---

### Task 4: Sumber data SSH — batch SQL dan skrip berkas

**Files:**
- Create: `scripts/maintenance/sumber/ssh.ts`, `scripts/maintenance/sumber/ssh-sql.ts`, `scripts/maintenance/sumber/ssh-berkas.ts`
- Test: `tests/maintenance/ssh-sql.test.ts`, `tests/maintenance/ssh-berkas.test.ts`

**Interfaces:**
- Consumes: `Config` (Task 3)
- Produces:
  - `HasilSsh { stdout; stderr; kode: number | null }`, `jalankanSsh(host: string, perintah: string, stdin: string, timeoutMs?: number): Promise<HasilSsh>`, `pesanSsh(h: HasilSsh): string | null`
  - `Baris = Record<string, string | null>`, `susunBatch(kueri: Record<string,string>): string`, `uraiBatch(keluaran: string): Record<string, Baris[]>`, `perintahMysql(cnf: string): string`
  - `susunSkripBerkas(c: Config): string`, `uraiBerkas(keluaran: string): Record<string, string>`; kunci berkas: `s1_build, s2_api, s2_wp, s3_du, j4_jadwal, j4_google, a3_versi, a3_http`

Inti keamanan task ini: **sebuah kueri baru dianggap punya hasil bila penanda `@@AKHIR:<id>`-nya
tercetak.** `mysql` tanpa `--force` berhenti di kueri pertama yang error. Akibatnya kueri yang error
tidak punya penanda akhir, sehingga hasilnya tidak ada (dan nantinya ⏸), bukan "0 baris" yang
akan terbaca lolos.

- [ ] **Step 1: Tulis tes yang gagal**

```ts
// tests/maintenance/ssh-sql.test.ts
import { describe, expect, it } from 'vitest';
import { perintahMysql, susunBatch, uraiBatch } from '../../scripts/maintenance/sumber/ssh-sql';

describe('susunBatch', () => {
  it('diawali READ ONLY dan membungkus tiap kueri dengan penanda awal/akhir', () => {
    const b = susunBatch({ j1: 'SELECT 1 AS a;', d2: 'SELECT 2 AS b' });
    const baris = b.trim().split('\n');
    expect(baris[0]).toBe('SET SESSION TRANSACTION READ ONLY;');
    expect(baris.slice(1)).toEqual([
      "SELECT '@@AWAL:j1' AS penanda;", 'SELECT 1 AS a;', "SELECT '@@AKHIR:j1' AS penanda;",
      "SELECT '@@AWAL:d2' AS penanda;", 'SELECT 2 AS b;', "SELECT '@@AKHIR:d2' AS penanda;",
    ]);
  });

  it('menolak id yang bisa merusak SQL', () => {
    expect(() => susunBatch({ "x'; DROP": 'SELECT 1' })).toThrow(/id kueri tidak valid/);
  });
});

describe('uraiBatch', () => {
  const keluaran = [
    'penanda', '@@AWAL:j1',
    'status\tjumlah', 'complete\t24', 'failed\tNULL',
    'penanda', '@@AKHIR:j1',
    'penanda', '@@AWAL:d2',
    'penanda', '@@AKHIR:d2',
    'penanda', '@@AWAL:rusak',
    '',
  ].join('\n');

  it('memetakan baris ke objek dan NULL ke null', () => {
    expect(uraiBatch(keluaran).j1).toEqual([
      { status: 'complete', jumlah: '24' },
      { status: 'failed', jumlah: null },
    ]);
  });

  it('kueri tanpa baris → array kosong', () => {
    expect(uraiBatch(keluaran).d2).toEqual([]);
  });

  it('kueri tanpa penanda akhir (error/terpotong) → tidak ada', () => {
    expect(uraiBatch(keluaran)).not.toHaveProperty('rusak');
  });
});

describe('perintahMysql', () => {
  it('membaca kredensial dari file di $HOME, bukan argumen', () => {
    expect(perintahMysql('.praktiqu-maintenance.cnf')).toBe('mysql --defaults-extra-file="$HOME/.praktiqu-maintenance.cnf" --batch --raw');
  });
});
```

```ts
// tests/maintenance/ssh-berkas.test.ts
import { describe, expect, it } from 'vitest';
import { muatConfig } from '../../scripts/maintenance/config';
import { susunSkripBerkas, uraiBerkas } from '../../scripts/maintenance/sumber/ssh-berkas';

const c = muatConfig({ TEST_CLINIC_ID: '45', PLUGIN_VERSION: '1.8.6', DISK_LIMIT_GB: '100' });

describe('susunSkripBerkas', () => {
  it('memakai path dari config dan mencetak semua penanda', () => {
    const s = susunSkripBerkas(c);
    expect(s).toContain('"$HOME/domains/endpoint.praktiqu.com"/hbuilds/current');
    expect(s).toContain('https://api-appointment.praktiqu.com/wp-json/');
    for (const k of ['s1_build', 's2_api', 's2_wp', 's3_du', 'j4_jadwal', 'j4_google', 'a3_versi', 'a3_http']) {
      expect(s).toContain(`p ${k};`);
    }
    expect(s.trimEnd().endsWith('p selesai')).toBe(true);
  });
});

describe('uraiBerkas', () => {
  it('memotong per penanda dan membuang newline di akhir', () => {
    const out = '\n@@BERKAS:s1_build\nChecking out commit a51ae17\n\n@@BERKAS:s3_du\n9500000\n\n@@BERKAS:j4_jadwal\n\n@@BERKAS:selesai\n';
    expect(uraiBerkas(out)).toEqual({ s1_build: 'Checking out commit a51ae17', s3_du: '9500000', j4_jadwal: '', selesai: '' });
  });

  it('bagian terakhir dibuang bila penanda selesai tidak tercetak (keluaran terpotong)', () => {
    const out = '\n@@BERKAS:s1_build\nChecking out commit a51ae17\n\n@@BERKAS:s2_api\n"timestamp":"2026-12-01T00:00:00Z"\n';
    expect(uraiBerkas(out)).toEqual({ s1_build: 'Checking out commit a51ae17' });
  });
});
```

- [ ] **Step 2: Jalankan tes, pastikan gagal**

Run: `npx vitest run tests/maintenance/ssh-sql.test.ts tests/maintenance/ssh-berkas.test.ts`
Expected: FAIL — modul tidak ditemukan

- [ ] **Step 3: Tulis `sumber/ssh.ts`**

```ts
// scripts/maintenance/sumber/ssh.ts
import { spawn } from 'node:child_process';

export interface HasilSsh {
  stdout: string;
  stderr: string;
  /** null bila proses dibunuh (timeout). -1 bila `ssh` tidak bisa dijalankan. */
  kode: number | null;
}

/** Menjalankan `perintah` di host lewat ssh, mengalirkan `stdin`. Tidak pernah reject. */
export function jalankanSsh(host: string, perintah: string, stdin: string, timeoutMs = 180_000): Promise<HasilSsh> {
  return new Promise((resolve) => {
    const anak = spawn('ssh', ['-o', 'ConnectTimeout=20', '-o', 'BatchMode=yes', host, perintah]);
    let stdout = '';
    let stderr = '';
    let selesai = false;
    const akhiri = (kode: number | null) => {
      if (selesai) return;
      selesai = true;
      clearTimeout(jam);
      resolve({ stdout, stderr, kode });
    };
    const jam = setTimeout(() => {
      stderr += `\n[timeout setelah ${timeoutMs} ms]`;
      anak.kill('SIGKILL');
    }, timeoutMs);
    anak.stdout.on('data', (d) => (stdout += d));
    anak.stderr.on('data', (d) => (stderr += d));
    anak.on('error', (e) => {
      stderr += String(e);
      akhiri(-1);
    });
    anak.on('close', (kode) => akhiri(kode));
    anak.stdin.end(stdin);
  });
}

/** Pesan untuk laporan bila SSH/perintah tidak bersih, atau null bila kode 0. */
export function pesanSsh(h: HasilSsh): string | null {
  if (h.kode === 0) return null;
  const sisa = h.stderr.trim().slice(0, 300);
  if (h.kode === 255 || h.kode === -1 || h.kode === null) {
    return `SSH ke Hostinger gagal (kode ${h.kode}). Matikan Cloudflare WARP lalu jalankan ulang. ${sisa}`;
  }
  return `Perintah di Hostinger berakhir dengan kode ${h.kode}: ${sisa}`;
}
```

- [ ] **Step 4: Tulis `sumber/ssh-sql.ts`**

```ts
// scripts/maintenance/sumber/ssh-sql.ts
export type Baris = Record<string, string | null>;

const AWAL = '@@AWAL:';
const AKHIR = '@@AKHIR:';

/** Satu batch untuk dialirkan ke `mysql --batch --raw`. Selalu read-only. */
export function susunBatch(kueri: Record<string, string>): string {
  const bagian = ['SET SESSION TRANSACTION READ ONLY;'];
  for (const [id, sql] of Object.entries(kueri)) {
    if (!/^[a-z0-9_]+$/.test(id)) throw new Error(`id kueri tidak valid: ${id}`);
    bagian.push(
      `SELECT '${AWAL}${id}' AS penanda;`,
      `${sql.trim().replace(/;\s*$/, '')};`,
      `SELECT '${AKHIR}${id}' AS penanda;`,
    );
  }
  return `${bagian.join('\n')}\n`;
}

/**
 * Mengurai keluaran `mysql --batch --raw`. Kueri hanya muncul di hasil bila penanda akhirnya
 * tercetak — kueri yang error (mysql berhenti) atau terpotong tidak muncul sama sekali.
 * mysql tidak mencetak baris judul kolom untuk hasil kosong, jadi kueri tanpa baris = [].
 */
export function uraiBatch(keluaran: string): Record<string, Baris[]> {
  const baris = keluaran.split('\n');
  const hasil: Record<string, Baris[]> = {};
  let id: string | null = null;
  let kepala: string[] | null = null;
  let isi: Baris[] = [];

  for (let i = 0; i < baris.length; i++) {
    const b = baris[i];
    if (b === 'penanda' && i + 1 < baris.length) {
      const n = baris[i + 1];
      if (n.startsWith(AWAL)) {
        id = n.slice(AWAL.length);
        kepala = null;
        isi = [];
        i++;
        continue;
      }
      if (n.startsWith(AKHIR)) {
        if (id !== null && n.slice(AKHIR.length) === id) hasil[id] = isi;
        id = null;
        i++;
        continue;
      }
    }
    if (id === null || b === '') continue;
    const sel = b.split('\t');
    if (kepala === null) {
      kepala = sel;
      continue;
    }
    const r: Baris = {};
    kepala.forEach((k, j) => {
      const v = sel[j];
      r[k] = v === undefined || v === 'NULL' ? null : v;
    });
    isi.push(r);
  }
  return hasil;
}

/** Perintah jarak jauh. Kredensial dibaca dari file .cnf di $HOME Hostinger (chmod 600). */
export function perintahMysql(cnf: string): string {
  return `mysql --defaults-extra-file="$HOME/${cnf}" --batch --raw`;
}
```

- [ ] **Step 5: Tulis `sumber/ssh-berkas.ts`**

```ts
// scripts/maintenance/sumber/ssh-berkas.ts
import type { Config } from '../config';

const PENANDA = '@@BERKAS:';

/** Skrip bash (dialirkan ke `bash -s`) yang membaca log/berkas server. Hanya membaca. */
export function susunSkripBerkas(c: Config): string {
  const api = `"$HOME/${c.apiDir}"`;
  const wp = `"$HOME/${c.wpDir}"`;
  return [
    'set -u',
    `p() { printf '\\n${PENANDA}%s\\n' "$1"; }`,
    `p s1_build; B=$(basename "$(readlink ${api}/hbuilds/current)"); grep -h -m1 'Checking out commit' ${api}/hbuilds/logs/"$B"/*_deploy.log 2>/dev/null`,
    `p s2_api; grep '"level":"ERROR"' ${api}/hbuilds/current/nodejs/console.log 2>/dev/null | grep -v 'lsnode: no request in' | grep -o '"timestamp":"[^"]*"'`,
    `p s2_wp; grep -o '^\\[[^]]*\\]' ${wp}/error_log 2>/dev/null`,
    `p s3_du; du -sk "$HOME" 2>/dev/null | cut -f1`,
    `p j4_jadwal; tail -n 1 "$HOME/schedule-conflict-scan.log" 2>/dev/null`,
    `p j4_google; tail -n 1 "$HOME/google-conflict-scan.log" 2>/dev/null`,
    `p a3_versi; grep -m1 'Version:' ${wp}/wp-content/plugins/praktiqu-endpoint/praktiqu-endpoint.php 2>/dev/null`,
    `p a3_http; curl -s -o /dev/null -w '%{http_code}' --max-time 20 ${c.wpUrl}/wp-json/ 2>/dev/null`,
    'p selesai',
  ].join('\n') + '\n';
}

/** Memotong keluaran per penanda. Bagian terakhir dibuang bila `selesai` tidak tercetak. */
export function uraiBerkas(keluaran: string): Record<string, string> {
  const potong = keluaran.split(new RegExp(`\\n?${PENANDA}([a-z0-9_]+)\\n`));
  const hasil: Record<string, string> = {};
  const id: string[] = [];
  for (let i = 1; i + 1 < potong.length; i += 2) {
    hasil[potong[i]] = potong[i + 1].replace(/\n+$/, '');
    id.push(potong[i]);
  }
  const terakhir = id[id.length - 1];
  if (terakhir !== undefined && terakhir !== 'selesai') delete hasil[terakhir];
  return hasil;
}
```

- [ ] **Step 6: Jalankan tes, pastikan lolos**

Run: `npx vitest run tests/maintenance/ssh-sql.test.ts tests/maintenance/ssh-berkas.test.ts`
Expected: PASS (9 tests)

- [ ] **Step 7: Commit**

```bash
git add scripts/maintenance/sumber tests/maintenance/ssh-sql.test.ts tests/maintenance/ssh-berkas.test.ts
git commit -m "feat(maintenance): sumber data SSH — batch SQL read-only dan skrip baca berkas"
```

---

### Task 5: Runner, konteks, dan arsip minggu lalu

**Files:**
- Create: `scripts/maintenance/runner.ts`, `scripts/maintenance/arsip.ts`, `scripts/maintenance/pemeriksa/bantu.ts`
- Test: `tests/maintenance/runner.test.ts`, `tests/maintenance/arsip.test.ts`

**Interfaces:**
- Consumes: `Config`, `Baris`, `HasilItem`, `ItemUji`, `Bukti`, `Status`
- Produces:
  - `Konteks { config: Config; sql: Record<string, Baris[]>; berkas: Record<string,string>; mainHash: string | null; mingguLalu: HasilItem[] | null; sekarang: Date; masalahSumber: { sql: string|null; berkas: string|null; git: string|null } }`
  - `Pemeriksa = (k: Konteks) => HasilItem`, `class DataTidakAda extends Error`, `ambilSql(k, id): Baris[]`, `ambilBerkas(k, id): string`, `jalankanSemua(items: ItemUji[], pemeriksa: Record<string, Pemeriksa>, k: Konteks): HasilItem[]`
  - `bacaMingguLalu(outputDir: string, tanggal: string): HasilItem[] | null`
  - `tabelDari(rows: Baris[], kolom: string[]): Bukti`, `angka(v: string | null | undefined): number`, `hasil(id: string, status: Status, deskripsi: string, extra?: Partial<HasilItem>): HasilItem`
  - Untuk tes: `buatKonteks(sebagian?: Partial<Konteks>): Konteks` di `tests/maintenance/bantu-konteks.ts`

- [ ] **Step 1: Tulis helper tes dan tes yang gagal**

```ts
// tests/maintenance/bantu-konteks.ts
import { muatConfig } from '../../scripts/maintenance/config';
import type { Konteks } from '../../scripts/maintenance/runner';

export function buatKonteks(sebagian: Partial<Konteks> = {}): Konteks {
  return {
    config: muatConfig({ TEST_CLINIC_ID: '45', PLUGIN_VERSION: '1.8.6', DISK_LIMIT_GB: '100' }),
    sql: {},
    berkas: {},
    mainHash: null,
    mingguLalu: null,
    sekarang: new Date('2026-12-07T01:00:00Z'),
    masalahSumber: { sql: null, berkas: null, git: null },
    ...sebagian,
  };
}
```

```ts
// tests/maintenance/runner.test.ts
import { describe, expect, it } from 'vitest';
import type { ItemUji } from '../../scripts/maintenance/kontrak';
import { ambilSql, jalankanSemua } from '../../scripts/maintenance/runner';
import { hasil } from '../../scripts/maintenance/pemeriksa/bantu';
import { buatKonteks } from './bantu-konteks';

const item = (id: string): ItemUji => ({ id, area: 'J', judul: id, kritis: true, cara: 'otomatis', alasan: 'x.' });

describe('jalankanSemua', () => {
  it('melewati item tanpa pemeriksa (item manual)', () => {
    const r = jalankanSemua([item('J1'), item('B2')], { J1: () => hasil('J1', 'lolos', 'ok') }, buatKonteks());
    expect(r.map((h) => h.id)).toEqual(['J1']);
  });

  it('exception → tidak_diperiksa dengan pesan di teknis, item lain tetap jalan', () => {
    const r = jalankanSemua(
      [item('J1'), item('J2')],
      { J1: () => { throw new Error('meledak'); }, J2: () => hasil('J2', 'lolos', 'ok') },
      buatKonteks(),
    );
    expect(r[0]).toMatchObject({ id: 'J1', status: 'tidak_diperiksa', teknis: 'meledak', oleh: 'script' });
    expect(r[0].tindakLanjut).toBeTruthy();
    expect(r[1].status).toBe('lolos');
  });

  it('data SQL yang hilang → tidak_diperiksa, menyebut masalah SSH', () => {
    const k = buatKonteks({ masalahSumber: { sql: 'SSH ke Hostinger gagal. Matikan Cloudflare WARP.', berkas: null, git: null } });
    const r = jalankanSemua([item('J1')], { J1: (kk) => { ambilSql(kk, 'j1_reminder'); return hasil('J1', 'lolos', 'ok'); } }, k);
    expect(r[0].status).toBe('tidak_diperiksa');
    expect(r[0].teknis).toMatch(/j1_reminder[\s\S]*WARP/);
  });

  it('status bukan lolos tanpa tindak lanjut diberi tindak lanjut bawaan', () => {
    const r = jalankanSemua([item('J1')], { J1: () => hasil('J1', 'catatan', 'hmm') }, buatKonteks());
    expect(r[0].tindakLanjut).toBe('Periksa detail teknis item ini.');
  });

  it('pemeriksa yang mengembalikan id lain dianggap rusak', () => {
    const r = jalankanSemua([item('J1')], { J1: () => hasil('J9', 'lolos', 'ok') }, buatKonteks());
    expect(r[0]).toMatchObject({ id: 'J1', status: 'tidak_diperiksa' });
  });
});
```

```ts
// tests/maintenance/arsip.test.ts
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bacaMingguLalu } from '../../scripts/maintenance/arsip';

describe('bacaMingguLalu', () => {
  it('membaca hasil.json dari folder tanggal terakhir sebelum tanggal ini', () => {
    const dir = mkdtempSync(join(tmpdir(), 'arsip-'));
    for (const [tgl, id] of [['2026-11-23', 'X'], ['2026-11-30', 'Y'], ['2026-12-07', 'Z']]) {
      mkdirSync(join(dir, tgl));
      writeFileSync(join(dir, tgl, 'hasil.json'), JSON.stringify({ hasil: [{ id }] }));
    }
    mkdirSync(join(dir, 'bukan-tanggal'));
    expect(bacaMingguLalu(dir, '2026-12-07')).toEqual([{ id: 'Y' }]);
  });

  it('null bila folder tidak ada atau tidak ada minggu sebelumnya', () => {
    expect(bacaMingguLalu('/tidak/ada', '2026-12-07')).toBeNull();
    const dir = mkdtempSync(join(tmpdir(), 'arsip-'));
    expect(bacaMingguLalu(dir, '2026-12-07')).toBeNull();
  });
});
```

- [ ] **Step 2: Jalankan tes, pastikan gagal**

Run: `npx vitest run tests/maintenance/runner.test.ts tests/maintenance/arsip.test.ts`
Expected: FAIL — modul tidak ditemukan

- [ ] **Step 3: Tulis `runner.ts`, `arsip.ts`, `pemeriksa/bantu.ts`**

```ts
// scripts/maintenance/runner.ts
import type { Config } from './config';
import type { HasilItem, ItemUji } from './kontrak';
import type { Baris } from './sumber/ssh-sql';

export interface Konteks {
  config: Config;
  sql: Record<string, Baris[]>;
  berkas: Record<string, string>;
  /** Hash 40 karakter `refs/heads/main` di remote, atau null bila gagal dibaca. */
  mainHash: string | null;
  mingguLalu: HasilItem[] | null;
  sekarang: Date;
  /** Kenapa sebuah sumber mungkin tidak lengkap; ikut ditulis di pesan ⏸. */
  masalahSumber: { sql: string | null; berkas: string | null; git: string | null };
}

export type Pemeriksa = (k: Konteks) => HasilItem;

export class DataTidakAda extends Error {}

export function ambilSql(k: Konteks, id: string): Baris[] {
  const r = k.sql[id];
  if (r === undefined) {
    throw new DataTidakAda(`Hasil kueri ${id} tidak ada.${k.masalahSumber.sql ? ` ${k.masalahSumber.sql}` : ''}`);
  }
  return r;
}

export function ambilBerkas(k: Konteks, id: string): string {
  const r = k.berkas[id];
  if (r === undefined) {
    throw new DataTidakAda(`Data ${id} dari server tidak ada.${k.masalahSumber.berkas ? ` ${k.masalahSumber.berkas}` : ''}`);
  }
  return r;
}

export function jalankanSemua(items: ItemUji[], pemeriksa: Record<string, Pemeriksa>, k: Konteks): HasilItem[] {
  const hasil: HasilItem[] = [];
  for (const item of items) {
    const fn = pemeriksa[item.id];
    if (!fn) continue;
    try {
      const h = fn(k);
      if (h.id !== item.id) throw new Error(`Pemeriksa ${item.id} mengembalikan id ${h.id}.`);
      if (h.status !== 'lolos' && !h.tindakLanjut) h.tindakLanjut = 'Periksa detail teknis item ini.';
      hasil.push(h);
    } catch (e) {
      hasil.push({
        id: item.id,
        status: 'tidak_diperiksa',
        deskripsi: 'Uji ini tidak berjalan sampai selesai, jadi hasilnya tidak bisa dinyatakan aman.',
        bukti: [],
        teknis: e instanceof Error ? e.message : String(e),
        tindakLanjut: 'Perbaiki penyebab di detail teknis, lalu jalankan ulang npm run maintenance:jalankan.',
        oleh: 'script',
      });
    }
  }
  return hasil;
}
```

```ts
// scripts/maintenance/arsip.ts
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HasilItem } from './kontrak';

/** Hasil minggu sebelumnya (folder YYYY-MM-DD terakhir sebelum `tanggal`), atau null. */
export function bacaMingguLalu(outputDir: string, tanggal: string): HasilItem[] | null {
  try {
    const lalu = readdirSync(outputDir)
      .filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n) && n < tanggal)
      .sort()
      .pop();
    if (!lalu) return null;
    const isi = JSON.parse(readFileSync(join(outputDir, lalu, 'hasil.json'), 'utf8'));
    return Array.isArray(isi.hasil) ? isi.hasil : null;
  } catch {
    return null;
  }
}
```

```ts
// scripts/maintenance/pemeriksa/bantu.ts
import type { Bukti, HasilItem, Status } from '../kontrak';
import type { Baris } from '../sumber/ssh-sql';

/** Tabel bukti dengan kolom tetap, sehingga hasil kosong tetap punya judul kolom. */
export function tabelDari(rows: Baris[], kolom: string[]): Bukti {
  return { jenis: 'tabel', kolom, baris: rows.map((r) => kolom.map((k) => r[k] ?? '—')) };
}

export function angka(v: string | null | undefined): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export function hasil(id: string, status: Status, deskripsi: string, extra: Partial<HasilItem> = {}): HasilItem {
  return { id, status, deskripsi, bukti: [], oleh: 'script', ...extra };
}
```

- [ ] **Step 4: Jalankan tes, pastikan lolos**

Run: `npx vitest run tests/maintenance/runner.test.ts tests/maintenance/arsip.test.ts`
Expected: PASS (7 tests)

- [ ] **Step 5: Commit**

```bash
git add scripts/maintenance/runner.ts scripts/maintenance/arsip.ts scripts/maintenance/pemeriksa/bantu.ts tests/maintenance/runner.test.ts tests/maintenance/arsip.test.ts tests/maintenance/bantu-konteks.ts
git commit -m "feat(maintenance): runner yang mengubah error menjadi tidak_diperiksa"
```

---

### Task 6: Kueri SQL dan pemeriksa proses otomatis (J1–J4)

**Files:**
- Create: `scripts/maintenance/kueri.ts`, `scripts/maintenance/pemeriksa/otomatis.ts`
- Test: `tests/maintenance/kueri.test.ts`, `tests/maintenance/pemeriksa-otomatis.test.ts`

**Interfaces:**
- Consumes: `Config`, `Konteks`, `ambilSql`, `ambilBerkas`, `tabelDari`, `angka`, `hasil`
- Produces: `susunKueri(c: Config): Record<string, string>` dengan id `j1_reminder, j2_job, j3_antrean, d1_pending_lewat, d2_bentrok, d3_tanpa_harga, d4_approval_lama, p3_bayar_nyangkut, g1_google, a3_plugin, s3_db`; `periksaJ1..periksaJ4: Pemeriksa`; `HOOK_J2: string[]`; `umurBarisLog(baris: string, sekarang: Date): { menit: number; http: string | null } | null`

Semua kueri untuk Task 6–8 ditulis sekaligus di task ini, supaya `kueri.ts` utuh dalam satu tempat.

- [ ] **Step 1: Tulis tes yang gagal**

```ts
// tests/maintenance/kueri.test.ts
import { describe, expect, it } from 'vitest';
import { muatConfig } from '../../scripts/maintenance/config';
import { susunKueri } from '../../scripts/maintenance/kueri';

const k = susunKueri(muatConfig({ TEST_CLINIC_ID: '45', PLUGIN_VERSION: '1.8.6', DISK_LIMIT_GB: '100' }));

describe('susunKueri', () => {
  it('berisi semua id yang dipakai pemeriksa', () => {
    expect(Object.keys(k).sort()).toEqual([
      'a3_plugin', 'd1_pending_lewat', 'd2_bentrok', 'd3_tanpa_harga', 'd4_approval_lama',
      'g1_google', 'j1_reminder', 'j2_job', 'j3_antrean', 'p3_bayar_nyangkut', 's3_db',
    ]);
  });

  it('setiap kueri adalah satu SELECT, tanpa perintah tulis', () => {
    for (const [id, sql] of Object.entries(k)) {
      expect(sql.trim().toUpperCase().startsWith('SELECT'), id).toBe(true);
      expect(sql, id).not.toMatch(/\b(INSERT|UPDATE|DELETE|REPLACE|ALTER|DROP|CREATE|TRUNCATE|GRANT)\b/i);
      expect(sql.replace(/;\s*$/, ''), id).not.toContain(';');
    }
  });

  it('kueri yang mengecualikan klinik uji memakai TEST_CLINIC_ID', () => {
    expect(k.d1_pending_lewat).toContain('<> 45');
    expect(k.d4_approval_lama).toContain('<> 45');
  });

  it('kueri D2 hanya membandingkan janji aktif (1, 2, 4)', () => {
    expect(k.d2_bentrok).toContain('a.status IN (1, 2, 4)');
    expect(k.d2_bentrok).toContain('b.status IN (1, 2, 4)');
  });
});
```

```ts
// tests/maintenance/pemeriksa-otomatis.test.ts
import { describe, expect, it } from 'vitest';
import { periksaJ1, periksaJ2, periksaJ3, periksaJ4, umurBarisLog } from '../../scripts/maintenance/pemeriksa/otomatis';
import { buatKonteks } from './bantu-konteks';

describe('J1 reminder', () => {
  const j1 = (rows: Record<string, string>[]) => periksaJ1(buatKonteks({ sql: { j1_reminder: rows } }));

  it('lolos bila ≥ 90% complete (canceled tidak dihitung)', () => {
    const h = j1([{ status: 'complete', jumlah: '24' }, { status: 'failed', jumlah: '1' }, { status: 'canceled', jumlah: '9' }]);
    expect(h.status).toBe('lolos');
    expect(h.metrik).toEqual({ total: 25, selesai: 24, persen: 96 });
  });

  it('catatan bila di bawah 90%', () => {
    expect(j1([{ status: 'complete', jumlah: '8' }, { status: 'failed', jumlah: '2' }]).status).toBe('catatan');
  });

  it('gagal bila ada yang terjadwal tapi 0 complete', () => {
    expect(j1([{ status: 'pending', jumlah: '5' }]).status).toBe('gagal');
  });

  it('catatan bila tidak ada satu pun reminder terjadwal', () => {
    expect(j1([]).status).toBe('catatan');
  });
});

describe('J2 job macet', () => {
  it('lolos dan menampilkan keempat hook meski tidak ada barisnya', () => {
    const h = periksaJ2(buatKonteks({ sql: { j2_job: [{ hook: 'praktiqu_booking_unpaid_cancel', macet: '0', gagal: '0', selesai: '5' }] } }));
    expect(h.status).toBe('lolos');
    const tabel = h.bukti[0];
    expect(tabel.jenis === 'tabel' && tabel.baris.length).toBe(4);
  });

  it('gagal bila ada yang macet atau gagal', () => {
    const h = periksaJ2(buatKonteks({ sql: { j2_job: [{ hook: 'praktiqu_session_auto_complete', macet: '3', gagal: '0', selesai: '0' }] } }));
    expect(h.status).toBe('gagal');
    expect(h.deskripsi).toContain('praktiqu_session_auto_complete');
  });
});

describe('J3 antrean', () => {
  it('lolos bila semua nol, catatan bila ada yang tidak nol', () => {
    expect(periksaJ3(buatKonteks({ sql: { j3_antrean: [{ macet: '0', gagal: '0', klaim_lama: '0' }] } })).status).toBe('lolos');
    expect(periksaJ3(buatKonteks({ sql: { j3_antrean: [{ macet: '0', gagal: '0', klaim_lama: '2' }] } })).status).toBe('catatan');
  });
});

describe('J4 cron', () => {
  const sekarang = new Date('2026-12-07T01:00:00Z');
  const k = (jadwal: string, google: string) => buatKonteks({ sekarang, berkas: { j4_jadwal: jadwal, j4_google: google } });

  it('umurBarisLog membaca waktu dan kode HTTP', () => {
    expect(umurBarisLog('[2026-12-07T00:00:06+00:00] {"data":{}} HTTP 200', sekarang)).toEqual({ menit: 60, http: '200' });
    expect(umurBarisLog('sampah', sekarang)).toBeNull();
  });

  it('lolos bila kedua log segar dan HTTP 200', () => {
    expect(periksaJ4(k('[2026-12-07T00:00:06+00:00] {} HTTP 200', '[2026-12-06T00:00:03+00:00] {} HTTP 200')).status).toBe('lolos');
  });

  it('gagal bila log per jam berumur > 2 jam', () => {
    expect(periksaJ4(k('[2026-12-06T20:00:00+00:00] {} HTTP 200', '[2026-12-06T00:00:03+00:00] {} HTTP 200')).status).toBe('gagal');
  });

  it('gagal bila HTTP bukan 200, atau log kosong', () => {
    expect(periksaJ4(k('[2026-12-07T00:00:06+00:00] {} HTTP 503', '[2026-12-06T00:00:03+00:00] {} HTTP 200')).status).toBe('gagal');
    expect(periksaJ4(k('', '[2026-12-06T00:00:03+00:00] {} HTTP 200')).status).toBe('gagal');
  });
});
```

- [ ] **Step 2: Jalankan tes, pastikan gagal**

Run: `npx vitest run tests/maintenance/kueri.test.ts tests/maintenance/pemeriksa-otomatis.test.ts`
Expected: FAIL — modul tidak ditemukan

- [ ] **Step 3: Tulis `kueri.ts`**

```ts
// scripts/maintenance/kueri.ts
import type { Config } from './config';

/** Tanggal hari ini di WIB. Kolom tanggal KiviCare adalah tanggal lokal klinik. */
const HARI_INI = 'DATE(UTC_TIMESTAMP() + INTERVAL 7 HOUR)';

/** Satu SELECT per id. Kolom Prisma (camelCase) disimpan UTC. */
export function susunKueri(c: Config): Record<string, string> {
  const klinikUji = c.testClinicId; // bilangan bulat tervalidasi di muatConfig
  return {
    j1_reminder: `
      SELECT status, COUNT(*) AS jumlah
      FROM wp_actionscheduler_actions
      WHERE hook = 'praktiqu_session_send_reminder'
        AND scheduled_date_gmt >= UTC_TIMESTAMP() - INTERVAL 7 DAY
        AND scheduled_date_gmt < UTC_TIMESTAMP() - INTERVAL 1 HOUR
      GROUP BY status`,

    j2_job: `
      SELECT hook,
        SUM(status = 'pending' AND scheduled_date_gmt < UTC_TIMESTAMP() - INTERVAL 1 HOUR) AS macet,
        SUM(status = 'failed' AND scheduled_date_gmt >= UTC_TIMESTAMP() - INTERVAL 7 DAY) AS gagal,
        SUM(status = 'complete' AND scheduled_date_gmt >= UTC_TIMESTAMP() - INTERVAL 7 DAY) AS selesai
      FROM wp_actionscheduler_actions
      WHERE hook IN ('praktiqu_session_auto_complete', 'praktiqu_payment_auto_cancel',
                     'praktiqu_booking_unpaid_cancel', 'praktiqu_approval_reminder')
      GROUP BY hook`,

    j3_antrean: `
      SELECT
        (SELECT COUNT(*) FROM wp_actionscheduler_actions
          WHERE hook LIKE 'praktiqu\\_%' AND status = 'pending'
            AND scheduled_date_gmt < UTC_TIMESTAMP() - INTERVAL 1 HOUR) AS macet,
        (SELECT COUNT(*) FROM wp_actionscheduler_actions
          WHERE hook LIKE 'praktiqu\\_%' AND status = 'failed'
            AND scheduled_date_gmt >= UTC_TIMESTAMP() - INTERVAL 7 DAY) AS gagal,
        (SELECT COUNT(*) FROM wp_actionscheduler_claims
          WHERE date_created_gmt < UTC_TIMESTAMP() - INTERVAL 1 HOUR) AS klaim_lama`,

    d1_pending_lewat: `
      SELECT a.id AS janji, a.doctor_id AS psikolog, a.clinic_id AS klinik,
             a.appointment_start_date AS tanggal
      FROM wp_kc_appointments a
      WHERE a.status = 2 AND a.appointment_start_date < ${HARI_INI}
        AND a.clinic_id <> ${klinikUji}
      ORDER BY a.appointment_start_date DESC
      LIMIT 200`,

    d2_bentrok: `
      SELECT a.id AS janji_a, b.id AS janji_b, a.doctor_id AS psikolog,
             a.appointment_start_date AS tanggal,
             TIME_FORMAT(a.appointment_start_time, '%H:%i') AS mulai_a,
             TIME_FORMAT(b.appointment_start_time, '%H:%i') AS mulai_b
      FROM wp_kc_appointments a
      JOIN wp_kc_appointments b
        ON b.doctor_id = a.doctor_id
       AND b.appointment_start_date = a.appointment_start_date
       AND b.id > a.id
       AND a.appointment_start_time < b.appointment_end_time
       AND b.appointment_start_time < a.appointment_end_time
      WHERE a.status IN (1, 2, 4) AND b.status IN (1, 2, 4)
        AND a.appointment_start_date >= ${HARI_INI}
      ORDER BY tanggal
      LIMIT 100`,

    d3_tanpa_harga: `
      SELECT a.id AS janji, a.doctor_id AS psikolog, a.clinic_id AS klinik,
             m.service_id AS layanan, a.appointment_start_date AS tanggal
      FROM wp_kc_appointments a
      JOIN wp_kc_appointment_service_mapping m ON m.appointment_id = a.id
      WHERE a.status IN (1, 2, 4) AND a.appointment_start_date >= ${HARI_INI}
        AND NOT EXISTS (
          SELECT 1 FROM wp_kc_service_doctor_mapping s
          WHERE s.service_id = m.service_id AND s.doctor_id = a.doctor_id
            AND s.clinic_id = a.clinic_id AND s.status = 1)
      ORDER BY tanggal
      LIMIT 100`,

    d4_approval_lama: `
      SELECT appointmentId AS janji, doctorWpUserId AS psikolog,
             TIMESTAMPDIFF(HOUR, requestedAt, UTC_TIMESTAMP()) AS umur_jam
      FROM session_approvals
      WHERE state = 'AWAITING' AND requestedAt < UTC_TIMESTAMP() - INTERVAL 24 HOUR
        AND clinicId <> ${klinikUji}
      ORDER BY requestedAt
      LIMIT 100`,

    p3_bayar_nyangkut: `
      SELECT o.wcOrderId AS order_wc, o.appointmentId AS janji,
             DATE_FORMAT(o.paidAt, '%Y-%m-%d %H:%i') AS dibayar_utc
      FROM payment_orders o
      JOIN wp_kc_appointments a ON a.id = o.appointmentId
      WHERE o.source = 'public' AND o.status = 'paid'
        AND o.paidAt < UTC_TIMESTAMP() - INTERVAL 1 HOUR
        AND o.paidAt >= UTC_TIMESTAMP() - INTERVAL 7 DAY
        AND a.status = 2
        AND NOT EXISTS (SELECT 1 FROM session_approvals s WHERE s.appointmentId = a.id)
      LIMIT 100`,

    g1_google: `
      SELECT COALESCE(u.display_name, CONCAT('ID ', g.professionalId)) AS nama, g.status,
             DATE_FORMAT(g.lastErrorAt, '%Y-%m-%d %H:%i') AS error_terakhir_utc,
             (g.lastErrorAt IS NOT NULL AND g.lastErrorAt >= UTC_TIMESTAMP() - INTERVAL 7 DAY) AS error_minggu_ini
      FROM google_calendar_connections g
      LEFT JOIN wp_users u ON u.ID = g.professionalId
      ORDER BY nama`,

    a3_plugin: `
      SELECT (option_value LIKE '%praktiqu-endpoint/praktiqu-endpoint.php%') AS aktif
      FROM wp_options WHERE option_name = 'active_plugins'`,

    s3_db: `
      SELECT ROUND(SUM(data_length + index_length) / 1024 / 1024) AS ukuran_mb,
             @@max_user_connections AS batas_koneksi,
             (SELECT COUNT(*) FROM information_schema.PROCESSLIST
               WHERE USER = SUBSTRING_INDEX(CURRENT_USER(), '@', 1)) AS koneksi_user
      FROM information_schema.TABLES WHERE table_schema = DATABASE()`,
  };
}
```

- [ ] **Step 4: Tulis `pemeriksa/otomatis.ts`**

```ts
// scripts/maintenance/pemeriksa/otomatis.ts
import { ambilBerkas, ambilSql, type Konteks } from '../runner';
import type { HasilItem } from '../kontrak';
import { angka, hasil, tabelDari } from './bantu';

export function periksaJ1(k: Konteks): HasilItem {
  const rows = ambilSql(k, 'j1_reminder');
  const bukti = [tabelDari(rows, ['status', 'jumlah'])];
  const total = rows.filter((r) => r.status !== 'canceled').reduce((a, r) => a + angka(r.jumlah), 0);
  const selesai = angka(rows.find((r) => r.status === 'complete')?.jumlah);
  if (total === 0) {
    return hasil('J1', 'catatan', 'Tidak ada reminder sesi yang terjadwal 7 hari terakhir. Wajar bila memang tidak ada sesi, tapi tidak biasa.', {
      bukti,
      tindakLanjut: 'Cocokkan dengan jumlah janji minggu lalu. Bila ada janji, periksa penjadwalan reminder (docs/deploy/session-reminders-runbook.md).',
    });
  }
  const persen = Math.round((selesai / total) * 100);
  const metrik = { total, selesai, persen };
  const teks = `${selesai} dari ${total} reminder sesi terkirim (${persen}%).`;
  if (selesai === 0) {
    return hasil('J1', 'gagal', `${total} reminder terjadwal minggu ini, tidak satu pun terkirim.`, {
      bukti, metrik,
      tindakLanjut: 'Periksa Action Scheduler dan webhook jobs (docs/deploy/session-reminders-runbook.md).',
    });
  }
  if (persen < 90) {
    return hasil('J1', 'catatan', teks, {
      bukti, metrik,
      tindakLanjut: "Lihat aksi praktiqu_session_send_reminder yang bukan 'complete' di wp_actionscheduler_actions dan lognya.",
    });
  }
  return hasil('J1', 'lolos', teks, { bukti, metrik });
}

export const HOOK_J2 = [
  'praktiqu_session_auto_complete',
  'praktiqu_payment_auto_cancel',
  'praktiqu_booking_unpaid_cancel',
  'praktiqu_approval_reminder',
];

export function periksaJ2(k: Konteks): HasilItem {
  const rows = ambilSql(k, 'j2_job');
  const lengkap = HOOK_J2.map((hook) => rows.find((r) => r.hook === hook) ?? { hook, macet: '0', gagal: '0', selesai: '0' });
  const bukti = [tabelDari(lengkap, ['hook', 'macet', 'gagal', 'selesai'])];
  const bermasalah = lengkap.filter((r) => angka(r.macet) > 0 || angka(r.gagal) > 0);
  if (bermasalah.length) {
    return hasil('J2', 'gagal', `Job otomatis bermasalah: ${bermasalah.map((r) => `${r.hook} (macet ${angka(r.macet)}, gagal ${angka(r.gagal)})`).join('; ')}.`, {
      bukti,
      tindakLanjut: 'Buka WP Admin → Tools → Scheduled Actions, cari hook tersebut, baca lognya. Bila semua macet, periksa cron Action Scheduler.',
    });
  }
  return hasil('J2', 'lolos', 'Tidak ada job otomatis yang macet atau gagal 7 hari terakhir.', { bukti });
}

export function periksaJ3(k: Konteks): HasilItem {
  const r = ambilSql(k, 'j3_antrean')[0] ?? {};
  const bukti = [tabelDari([r], ['macet', 'gagal', 'klaim_lama'])];
  if (angka(r.macet) + angka(r.gagal) + angka(r.klaim_lama) > 0) {
    return hasil('J3', 'catatan', `Antrean job: ${angka(r.macet)} macet > 1 jam, ${angka(r.gagal)} gagal minggu ini, ${angka(r.klaim_lama)} klaim berumur > 1 jam.`, {
      bukti,
      tindakLanjut: 'Klaim lama = Action Scheduler pernah macet. Periksa cron Action Scheduler dan aksi yang gagal.',
    });
  }
  return hasil('J3', 'lolos', 'Antrean job WordPress bersih.', { bukti });
}

export function umurBarisLog(baris: string, sekarang: Date): { menit: number; http: string | null } | null {
  const m = baris.match(/^\[([^\]]+)\]/);
  if (!m) return null;
  const t = Date.parse(m[1]);
  if (Number.isNaN(t)) return null;
  const h = baris.match(/HTTP (\d{3})\s*$/);
  return { menit: Math.round((sekarang.getTime() - t) / 60_000), http: h ? h[1] : null };
}

export function periksaJ4(k: Konteks): HasilItem {
  const cek = [
    { nama: 'Pemindaian bentrok jadwal (per jam)', baris: ambilBerkas(k, 'j4_jadwal'), batasMenit: 120 },
    { nama: 'Pemindaian bentrok Google (harian)', baris: ambilBerkas(k, 'j4_google'), batasMenit: 26 * 60 },
  ];
  const masalah: string[] = [];
  const tabel = cek.map((c) => {
    const u = umurBarisLog(c.baris, k.sekarang);
    if (!u) masalah.push(`${c.nama}: log kosong atau tidak terbaca`);
    else if (u.menit > c.batasMenit) masalah.push(`${c.nama}: run terakhir ${Math.round(u.menit / 60)} jam lalu`);
    else if (u.http !== '200') masalah.push(`${c.nama}: run terakhir HTTP ${u.http ?? '?'}`);
    return [c.nama, u ? `${u.menit} menit lalu` : '—', u?.http ?? '—'];
  });
  const bukti = [{ jenis: 'tabel' as const, kolom: ['cron', 'run terakhir', 'http'], baris: tabel }];
  if (masalah.length) {
    return hasil('J4', 'gagal', `${masalah.join('. ')}.`, {
      bukti,
      teknis: cek.map((c) => c.baris || '(kosong)').join('\n'),
      tindakLanjut: 'Periksa hPanel → Cron Jobs dan skrip ~/schedule-conflict-scan.sh / ~/google-conflict-scan.sh (docs/deploy/2026-10-21-schedule-conflict-scan-cron.md).',
    });
  }
  return hasil('J4', 'lolos', 'Kedua cron pemindaian bentrok berjalan sesuai jadwal dengan HTTP 200.', { bukti });
}
```

- [ ] **Step 5: Jalankan tes, pastikan lolos**

Run: `npx vitest run tests/maintenance/kueri.test.ts tests/maintenance/pemeriksa-otomatis.test.ts`
Expected: PASS (15 tests)

- [ ] **Step 6: Commit**

```bash
git add scripts/maintenance/kueri.ts scripts/maintenance/pemeriksa/otomatis.ts tests/maintenance/kueri.test.ts tests/maintenance/pemeriksa-otomatis.test.ts
git commit -m "feat(maintenance): kueri SQL read-only dan cek proses otomatis J1–J4"
```

---

### Task 7: Pemeriksa data, pembayaran, dan Google (D1–D4, P3, G1)

**Files:**
- Create: `scripts/maintenance/pemeriksa/data.ts`
- Test: `tests/maintenance/pemeriksa-data.test.ts`

**Interfaces:**
- Consumes: `ambilSql`, `tabelDari`, `angka`, `hasil`, kueri id dari Task 6
- Produces: `periksaD1, periksaD2, periksaD3, periksaD4, periksaP3, periksaG1: Pemeriksa`

- [ ] **Step 1: Tulis tes yang gagal**

```ts
// tests/maintenance/pemeriksa-data.test.ts
import { describe, expect, it } from 'vitest';
import { periksaD1, periksaD2, periksaD3, periksaD4, periksaG1, periksaP3 } from '../../scripts/maintenance/pemeriksa/data';
import { buatKonteks } from './bantu-konteks';

const k = (id: string, rows: Record<string, string | null>[]) => buatKonteks({ sql: { [id]: rows } });

describe('data', () => {
  it('D1: kosong lolos, ada baris catatan dengan jumlah', () => {
    expect(periksaD1(k('d1_pending_lewat', [])).status).toBe('lolos');
    const h = periksaD1(k('d1_pending_lewat', [{ janji: '1', psikolog: '34', klinik: '43', tanggal: '2026-11-01' }]));
    expect(h.status).toBe('catatan');
    expect(h.metrik).toEqual({ jumlah: 1 });
  });

  it('D1: 200 baris ditulis "200+"', () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ janji: String(i), psikolog: '1', klinik: '1', tanggal: '2026-01-01' }));
    expect(periksaD1(k('d1_pending_lewat', rows)).deskripsi).toContain('200+');
  });

  it('D2: ada bentrok → gagal (kritis)', () => {
    expect(periksaD2(k('d2_bentrok', [])).status).toBe('lolos');
    expect(periksaD2(k('d2_bentrok', [{ janji_a: '1', janji_b: '2', psikolog: '34', tanggal: '2026-12-08', mulai_a: '09:00', mulai_b: '09:30' }])).status).toBe('gagal');
  });

  it('D3 dan D4: ada baris → catatan', () => {
    expect(periksaD3(k('d3_tanpa_harga', [{ janji: '1', psikolog: '1', klinik: '1', layanan: '9', tanggal: '2026-12-08' }])).status).toBe('catatan');
    expect(periksaD4(k('d4_approval_lama', [{ janji: '1', psikolog: '34', umur_jam: '30' }])).status).toBe('catatan');
  });

  it('P3: pembayaran nyangkut → gagal', () => {
    expect(periksaP3(k('p3_bayar_nyangkut', [])).status).toBe('lolos');
    expect(periksaP3(k('p3_bayar_nyangkut', [{ order_wc: '5', janji: '1', dibayar_utc: '2026-12-05 10:00' }])).status).toBe('gagal');
  });

  it('G1: catatan bila ada koneksi tidak aktif atau error minggu ini, tanpa email di bukti', () => {
    const ok = { nama: 'A', status: 'active', error_terakhir_utc: null, error_minggu_ini: '0' };
    expect(periksaG1(k('g1_google', [ok])).status).toBe('lolos');
    const h = periksaG1(k('g1_google', [ok, { nama: 'Dianda', status: 'revoked', error_terakhir_utc: '2026-11-19 12:52', error_minggu_ini: '0' }]));
    expect(h.status).toBe('catatan');
    expect(h.deskripsi).toContain('Dianda');
    expect(JSON.stringify(h.bukti)).not.toContain('@');
  });
});
```

- [ ] **Step 2: Jalankan tes, pastikan gagal**

Run: `npx vitest run tests/maintenance/pemeriksa-data.test.ts`
Expected: FAIL — modul tidak ditemukan

- [ ] **Step 3: Tulis `pemeriksa/data.ts`**

```ts
// scripts/maintenance/pemeriksa/data.ts
import { ambilSql, type Konteks } from '../runner';
import type { HasilItem, Status } from '../kontrak';
import type { Baris } from '../sumber/ssh-sql';
import { angka, hasil, tabelDari } from './bantu';

/** Tabel bukti dibatasi 20 baris supaya lampiran tetap terbaca; jumlah lengkap ada di deskripsi. */
const MAKS_BARIS = 20;

function daftarBaris(
  id: string, rows: Baris[], kolom: string[], batasKueri: number,
  jikaAda: { status: Status; teks: (jumlah: string) => string; tindakLanjut: string },
  jikaKosong: string,
): HasilItem {
  const bukti = [tabelDari(rows.slice(0, MAKS_BARIS), kolom)];
  if (rows.length === 0) return hasil(id, 'lolos', jikaKosong, { bukti, metrik: { jumlah: 0 } });
  const jumlah = rows.length >= batasKueri ? `${batasKueri}+` : String(rows.length);
  return hasil(id, jikaAda.status, jikaAda.teks(jumlah), {
    bukti,
    metrik: { jumlah: rows.length },
    teknis: rows.length > MAKS_BARIS ? `Tabel hanya menampilkan ${MAKS_BARIS} baris pertama.` : undefined,
    tindakLanjut: jikaAda.tindakLanjut,
  });
}

export function periksaD1(k: Konteks): HasilItem {
  return daftarBaris('D1', ambilSql(k, 'd1_pending_lewat'), ['janji', 'psikolog', 'klinik', 'tanggal'], 200, {
    status: 'catatan',
    teks: (n) => `${n} janji masih berstatus pending padahal tanggalnya sudah lewat.`,
    tindakLanjut: 'Minta staf klinik terkait menandai janji tersebut selesai atau batal.',
  }, 'Tidak ada janji pending yang tanggalnya sudah lewat.');
}

export function periksaD2(k: Konteks): HasilItem {
  return daftarBaris('D2', ambilSql(k, 'd2_bentrok'), ['janji_a', 'janji_b', 'psikolog', 'tanggal', 'mulai_a', 'mulai_b'], 100, {
    status: 'gagal',
    teks: (n) => `${n} pasang janji mendatang bentrok: psikolog sama, jam tumpang tindih.`,
    tindakLanjut: 'Hubungi klinik untuk memindahkan salah satu janji, lalu cari tahu kenapa slot itu bisa dipesan dua kali.',
  }, 'Tidak ada janji mendatang yang bentrok.');
}

export function periksaD3(k: Konteks): HasilItem {
  return daftarBaris('D3', ambilSql(k, 'd3_tanpa_harga'), ['janji', 'psikolog', 'klinik', 'layanan', 'tanggal'], 100, {
    status: 'catatan',
    teks: (n) => `${n} janji mendatang memakai layanan yang sudah nonaktif atau tidak ada lagi.`,
    tindakLanjut: 'Aktifkan kembali layanannya atau ganti layanan di janji tersebut sebelum ditagih.',
  }, 'Semua janji mendatang memakai layanan yang masih aktif.');
}

export function periksaD4(k: Konteks): HasilItem {
  return daftarBaris('D4', ambilSql(k, 'd4_approval_lama'), ['janji', 'psikolog', 'umur_jam'], 100, {
    status: 'catatan',
    teks: (n) => `${n} booking berbayar menunggu persetujuan psikolog lebih dari 24 jam.`,
    tindakLanjut: 'Ingatkan psikolog terkait untuk menyetujui atau menolak; klien sudah membayar.',
  }, 'Tidak ada booking yang menunggu persetujuan lebih dari 24 jam.');
}

export function periksaP3(k: Konteks): HasilItem {
  return daftarBaris('P3', ambilSql(k, 'p3_bayar_nyangkut'), ['order_wc', 'janji', 'dibayar_utc'], 100, {
    status: 'gagal',
    teks: (n) => `${n} pembayaran lunas minggu ini belum menjadi jadwal maupun menunggu persetujuan.`,
    tindakLanjut: 'Buka janji tersebut di dasbor; jalankan ulang verifikasi pembayaran (/public/payment-verify) atau jadwalkan manual.',
  }, 'Semua pembayaran lunas minggu ini sudah terjadwal atau menunggu persetujuan.');
}

export function periksaG1(k: Konteks): HasilItem {
  const rows = ambilSql(k, 'g1_google');
  const bukti = [tabelDari(rows, ['nama', 'status', 'error_terakhir_utc'])];
  const bermasalah = rows.filter((r) => r.status !== 'active' || angka(r.error_minggu_ini) > 0);
  if (rows.length === 0) {
    return hasil('G1', 'catatan', 'Belum ada psikolog yang menghubungkan Google Calendar.', {
      bukti, tindakLanjut: 'Pastikan tabel google_calendar_connections memang kosong, bukan gagal dibaca.',
    });
  }
  if (bermasalah.length) {
    return hasil('G1', 'catatan', `${bermasalah.length} dari ${rows.length} psikolog bermasalah: ${bermasalah.map((r) => `${r.nama} (${r.status})`).join(', ')}. Selama itu, acara pribadinya tidak menutup slot booking.`, {
      bukti, tindakLanjut: 'Minta psikolog tersebut menyambungkan ulang Google Calendar dari dasbornya.',
    });
  }
  return hasil('G1', 'lolos', `Semua ${rows.length} koneksi Google Calendar aktif tanpa error minggu ini.`, { bukti });
}
```

- [ ] **Step 4: Jalankan tes, pastikan lolos**

Run: `npx vitest run tests/maintenance/pemeriksa-data.test.ts`
Expected: PASS (6 tests)

- [ ] **Step 5: Commit**

```bash
git add scripts/maintenance/pemeriksa/data.ts tests/maintenance/pemeriksa-data.test.ts
git commit -m "feat(maintenance): cek kesehatan data, pembayaran nyangkut, dan koneksi Google"
```

---

### Task 8: Pemeriksa server (A3, S1–S3) dan registri pemeriksa

**Files:**
- Create: `scripts/maintenance/pemeriksa/server.ts`, `scripts/maintenance/pemeriksa/index.ts`
- Test: `tests/maintenance/pemeriksa-server.test.ts`

**Interfaces:**
- Consumes: `ambilSql`, `ambilBerkas`, `Konteks.mainHash`, `Konteks.mingguLalu`, `Config.pluginVersion/diskLimitGb/ambangErrorLog`
- Produces: `periksaA3, periksaS1, periksaS2, periksaS3: Pemeriksa`; `ambilCommitLive(baris: string | undefined): string | null`; `waktuErrorLogWp(baris: string): number | null`; `PEMERIKSA: Record<string, Pemeriksa>` (14 kunci: A3, P3, G1, J1–J4, D1–D4, S1–S3)

- [ ] **Step 1: Tulis tes yang gagal**

```ts
// tests/maintenance/pemeriksa-server.test.ts
import { describe, expect, it } from 'vitest';
import { PEMERIKSA } from '../../scripts/maintenance/pemeriksa';
import { ambilCommitLive, periksaA3, periksaS1, periksaS2, periksaS3, waktuErrorLogWp } from '../../scripts/maintenance/pemeriksa/server';
import { buatKonteks } from './bantu-konteks';

describe('A3 plugin', () => {
  const k = (aktif: string, versi: string, http: string) =>
    buatKonteks({ sql: { a3_plugin: [{ aktif }] }, berkas: { a3_versi: ` * Version:           ${versi}`, a3_http: http } });

  it('lolos bila aktif, versi sesuai, HTTP 200', () => expect(periksaA3(k('1', '1.8.6', '200')).status).toBe('lolos'));
  it('gagal bila plugin tidak aktif', () => expect(periksaA3(k('0', '1.8.6', '200')).status).toBe('gagal'));
  it('gagal bila WordPress tidak menjawab 200', () => expect(periksaA3(k('1', '1.8.6', '503')).status).toBe('gagal'));
  it('catatan bila versi berbeda dari config', () => expect(periksaA3(k('1', '1.8.7', '200')).status).toBe('catatan'));
});

describe('S1 versi live', () => {
  it('ambilCommitLive', () => {
    expect(ambilCommitLive('Checking out commit a51ae17')).toBe('a51ae17');
    expect(ambilCommitLive('')).toBeNull();
    expect(ambilCommitLive(undefined)).toBeNull();
  });

  it('lolos bila hash live adalah awalan hash main', () => {
    const k = buatKonteks({ berkas: { s1_build: 'Checking out commit a51ae17' }, mainHash: 'a51ae17' + '0'.repeat(33) });
    expect(periksaS1(k).status).toBe('lolos');
  });

  it('catatan bila berbeda', () => {
    const k = buatKonteks({ berkas: { s1_build: 'Checking out commit 1234567' }, mainHash: 'a51ae17' + '0'.repeat(33) });
    expect(periksaS1(k).status).toBe('catatan');
  });

  it('melempar (→ tidak diperiksa) bila hash main tidak terbaca', () => {
    expect(() => periksaS1(buatKonteks({ berkas: { s1_build: 'Checking out commit a51ae17' } }))).toThrow();
  });
});

describe('S2 error log', () => {
  const sekarang = new Date('2026-12-07T01:00:00Z');

  it('waktuErrorLogWp', () => {
    expect(waktuErrorLogWp('[16-Oct-2026 11:43:00 UTC]')).toBe(Date.UTC(2026, 9, 16, 11, 43, 0));
    expect(waktuErrorLogWp('[sampah]')).toBeNull();
  });

  it('hanya menghitung 7 hari terakhir, lolos di bawah ambang', () => {
    const k = buatKonteks({
      sekarang,
      berkas: {
        s2_api: '"timestamp":"2026-12-06T08:05:05.287Z"\n"timestamp":"2026-11-01T00:00:00.000Z"',
        s2_wp: '[05-Dec-2026 10:00:00 UTC]\n[16-Oct-2026 11:43:00 UTC]',
      },
    });
    const h = periksaS2(k);
    expect(h.status).toBe('lolos');
    expect(h.metrik).toEqual({ api: 1, wp: 1, total: 2 });
  });

  it('catatan bila melewati ambang', () => {
    const api = Array.from({ length: 21 }, () => '"timestamp":"2026-12-06T08:00:00.000Z"').join('\n');
    expect(periksaS2(buatKonteks({ sekarang, berkas: { s2_api: api, s2_wp: '' } })).status).toBe('catatan');
  });

  it('catatan bila naik lebih dari 1,5× minggu lalu', () => {
    const api = Array.from({ length: 10 }, () => '"timestamp":"2026-12-06T08:00:00.000Z"').join('\n');
    const mingguLalu = [{ id: 'S2', status: 'lolos' as const, deskripsi: '', bukti: [], oleh: 'script' as const, metrik: { total: 4 } }];
    expect(periksaS2(buatKonteks({ sekarang, berkas: { s2_api: api, s2_wp: '' }, mingguLalu })).status).toBe('catatan');
  });
});

describe('S3 kapasitas', () => {
  const k = (kb: string) => buatKonteks({
    berkas: { s3_du: kb },
    sql: { s3_db: [{ ukuran_mb: '850', batas_koneksi: '75', koneksi_user: '3' }] },
  });
  // DISK_LIMIT_GB = 100 di buatKonteks
  it('lolos < 80%', () => expect(periksaS3(k(String(50 * 1024 * 1024))).status).toBe('lolos'));
  it('catatan ≥ 80%', () => expect(periksaS3(k(String(85 * 1024 * 1024))).status).toBe('catatan'));
  it('gagal ≥ 90%', () => expect(periksaS3(k(String(95 * 1024 * 1024))).status).toBe('gagal'));
  it('melempar bila du kosong', () => expect(() => periksaS3(k(''))).toThrow());
});

describe('PEMERIKSA', () => {
  it('mendaftarkan 14 item otomatis Fase 1', () => {
    expect(Object.keys(PEMERIKSA).sort()).toEqual(['A3', 'D1', 'D2', 'D3', 'D4', 'G1', 'J1', 'J2', 'J3', 'J4', 'P3', 'S1', 'S2', 'S3']);
  });
});
```

- [ ] **Step 2: Jalankan tes, pastikan gagal**

Run: `npx vitest run tests/maintenance/pemeriksa-server.test.ts`
Expected: FAIL — modul tidak ditemukan

- [ ] **Step 3: Tulis `pemeriksa/server.ts` dan `pemeriksa/index.ts`**

```ts
// scripts/maintenance/pemeriksa/server.ts
import { ambilBerkas, ambilSql, DataTidakAda, type Konteks } from '../runner';
import type { HasilItem } from '../kontrak';
import { angka, hasil } from './bantu';

export function periksaA3(k: Konteks): HasilItem {
  const aktif = ambilSql(k, 'a3_plugin')[0]?.aktif === '1';
  const versi = ambilBerkas(k, 'a3_versi').match(/Version:\s*([\d.]+)/)?.[1] ?? null;
  const http = ambilBerkas(k, 'a3_http').trim();
  const bukti = [{
    jenis: 'tabel' as const,
    kolom: ['pemeriksaan', 'hasil', 'diharapkan'],
    baris: [
      ['Plugin praktiqu-endpoint aktif', aktif ? 'ya' : 'TIDAK', 'ya'],
      ['Versi plugin', versi ?? '—', k.config.pluginVersion],
      [`${k.config.wpUrl}/wp-json/`, http || '—', '200'],
    ],
  }];
  if (!aktif) {
    return hasil('A3', 'gagal', 'Plugin praktiqu-endpoint TIDAK aktif. Semua login lewat aplikasi akan gagal.', {
      bukti, tindakLanjut: 'Aktifkan segera di WP Admin → Plugins, lalu uji login.',
    });
  }
  if (http !== '200') {
    return hasil('A3', 'gagal', `WordPress tidak menjawab normal (HTTP ${http || 'tanpa jawaban'}).`, {
      bukti, tindakLanjut: 'Buka situs WordPress; periksa error_log dan karantina keamanan hosting.',
    });
  }
  if (versi !== k.config.pluginVersion) {
    return hasil('A3', 'catatan', `Plugin aktif, tapi versinya ${versi ?? 'tidak terbaca'}, bukan ${k.config.pluginVersion}.`, {
      bukti, tindakLanjut: 'Bila memang ada rilis plugin baru, perbarui PLUGIN_VERSION di .env.maintenance; bila tidak, cari tahu siapa yang mengubahnya.',
    });
  }
  return hasil('A3', 'lolos', `WordPress hidup dan plugin praktiqu-endpoint ${versi} aktif.`, { bukti });
}

export function ambilCommitLive(baris: string | undefined): string | null {
  return baris?.match(/Checking out commit ([0-9a-f]{7,40})/)?.[1] ?? null;
}

export function periksaS1(k: Konteks): HasilItem {
  const live = ambilCommitLive(ambilBerkas(k, 's1_build'));
  if (!live) throw new DataTidakAda('Commit build aktif tidak ditemukan di log deploy Hostinger.');
  if (!k.mainHash) throw new DataTidakAda(`Hash main tidak terbaca. ${k.masalahSumber.git ?? ''}`);
  const bukti = [{ jenis: 'tabel' as const, kolom: ['', 'commit'], baris: [['Live di Hostinger', live], ['origin/main', k.mainHash.slice(0, 7)]] }];
  if (!k.mainHash.startsWith(live)) {
    return hasil('S1', 'catatan', `Versi live (${live}) berbeda dari kode terbaru main (${k.mainHash.slice(0, 7)}). Ada perubahan yang belum live.`, {
      bukti, tindakLanjut: 'Periksa build terakhir di hPanel. Auto-deploy pernah melewatkan merge; picu deploy ulang bila perlu.',
    });
  }
  return hasil('S1', 'lolos', `Versi live sama dengan main (${live}).`, { bukti });
}

const BULAN: Record<string, number> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

export function waktuErrorLogWp(baris: string): number | null {
  const m = baris.match(/^\[(\d{2})-([A-Za-z]{3})-(\d{4}) (\d{2}):(\d{2}):(\d{2}) UTC\]$/);
  if (!m || BULAN[m[2]] === undefined) return null;
  return Date.UTC(+m[3], BULAN[m[2]], +m[1], +m[4], +m[5], +m[6]);
}

export function periksaS2(k: Konteks): HasilItem {
  const batas = k.sekarang.getTime() - 7 * 86_400_000;
  const api = ambilBerkas(k, 's2_api').split('\n')
    .map((b) => Date.parse(b.match(/"timestamp":"([^"]+)"/)?.[1] ?? ''))
    .filter((t) => !Number.isNaN(t) && t >= batas).length;
  const wp = ambilBerkas(k, 's2_wp').split('\n')
    .map(waktuErrorLogWp)
    .filter((t): t is number => t !== null && t >= batas).length;
  const total = api + wp;
  const laluTotal = k.mingguLalu?.find((h) => h.id === 'S2')?.metrik?.total;
  const bukti = [{
    jenis: 'tabel' as const,
    kolom: ['sumber', 'error 7 hari'],
    baris: [['Aplikasi (API)', String(api)], ['WordPress', String(wp)], ['Minggu lalu (total)', laluTotal === undefined ? '—' : String(laluTotal)]],
  }];
  const metrik = { api, wp, total };
  const teknis = 'Log API (console.log) dimulai kosong lagi setiap deploy; angka API hanya mencakup sejak build terakhir. Baris "lsnode: no request" tidak dihitung.';
  const naik = laluTotal !== undefined && total > laluTotal * 1.5;
  if (total > k.config.ambangErrorLog || naik) {
    return hasil('S2', 'catatan', `${total} error tercatat 7 hari terakhir${naik ? `, naik dari ${laluTotal} minggu lalu` : ''}.`, {
      bukti, metrik, teknis,
      tindakLanjut: 'Baca hbuilds/current/nodejs/console.log dan error_log WordPress; kelompokkan error yang paling sering.',
    });
  }
  return hasil('S2', 'lolos', `${total} error tercatat 7 hari terakhir, dalam batas normal.`, { bukti, metrik, teknis });
}

export function periksaS3(k: Konteks): HasilItem {
  const mentah = ambilBerkas(k, 's3_du').trim();
  if (!/^\d+$/.test(mentah)) throw new DataTidakAda(`Pemakaian disk tidak terbaca: "${mentah}"`);
  const pakaiGb = Number(mentah) / 1024 / 1024;
  const persen = Math.round((pakaiGb / k.config.diskLimitGb) * 100);
  const db = ambilSql(k, 's3_db')[0] ?? {};
  const bukti = [{
    jenis: 'tabel' as const,
    kolom: ['', 'nilai'],
    baris: [
      ['Disk terpakai', `${pakaiGb.toFixed(1)} GB dari ${k.config.diskLimitGb} GB (${persen}%)`],
      ['Ukuran database', `${angka(db.ukuran_mb)} MB`],
      ['Koneksi DB user ini / batas per user', `${angka(db.koneksi_user)} / ${angka(db.batas_koneksi)}`],
    ],
  }];
  const metrik = { diskPersen: persen, dbMb: angka(db.ukuran_mb) };
  if (persen >= 90) {
    return hasil('S3', 'gagal', `Disk hampir penuh: ${persen}% terpakai.`, { bukti, metrik, tindakLanjut: 'Bersihkan backup/log lama di Hostinger atau naikkan paket, segera.' });
  }
  if (persen >= 80) {
    return hasil('S3', 'catatan', `Disk ${persen}% terpakai.`, { bukti, metrik, tindakLanjut: 'Rencanakan pembersihan backup/log lama sebelum melewati 90%.' });
  }
  return hasil('S3', 'lolos', `Disk ${persen}% terpakai; database ${angka(db.ukuran_mb)} MB.`, { bukti, metrik });
}
```

```ts
// scripts/maintenance/pemeriksa/index.ts
import type { Pemeriksa } from '../runner';
import { periksaD1, periksaD2, periksaD3, periksaD4, periksaG1, periksaP3 } from './data';
import { periksaJ1, periksaJ2, periksaJ3, periksaJ4 } from './otomatis';
import { periksaA3, periksaS1, periksaS2, periksaS3 } from './server';

/** Item yang diperiksa script. Item lain di DAFTAR dikerjakan manusia lewat manual.yaml. */
export const PEMERIKSA: Record<string, Pemeriksa> = {
  A3: periksaA3,
  P3: periksaP3,
  G1: periksaG1,
  J1: periksaJ1, J2: periksaJ2, J3: periksaJ3, J4: periksaJ4,
  D1: periksaD1, D2: periksaD2, D3: periksaD3, D4: periksaD4,
  S1: periksaS1, S2: periksaS2, S3: periksaS3,
};
```

- [ ] **Step 4: Jalankan tes, pastikan lolos**

Run: `npx vitest run tests/maintenance/pemeriksa-server.test.ts`
Expected: PASS (17 tests)

- [ ] **Step 5: Commit**

```bash
git add scripts/maintenance/pemeriksa/server.ts scripts/maintenance/pemeriksa/index.ts tests/maintenance/pemeriksa-server.test.ts
git commit -m "feat(maintenance): cek plugin WP, versi live, error log, dan kapasitas"
```

---

### Task 9: Isian manual (`manual.yaml`)

**Files:**
- Create: `scripts/maintenance/manual.ts`
- Test: `tests/maintenance/manual.test.ts`

**Interfaces:**
- Consumes: `ItemUji`, `HasilItem`, `STATUS_VALID`, paket `yaml`
- Produces: `IsianManual { pemeriksa: string; kesimpulan: string; item: Record<string, { status: string; deskripsi: string; tindakLanjut: string; screenshot: string[] }> }`, `susunKerangkaManual(items: ItemUji[]): string`, `bacaManual(teks: string): IsianManual`, `periksaManual(isi: IsianManual, adaBerkas: (nama: string) => boolean): string[]`, `hasilDariManual(isi: IsianManual): HasilItem[]`

- [ ] **Step 1: Tulis tes yang gagal**

```ts
// tests/maintenance/manual.test.ts
import { describe, expect, it } from 'vitest';
import type { ItemUji } from '../../scripts/maintenance/kontrak';
import { bacaManual, hasilDariManual, periksaManual, susunKerangkaManual } from '../../scripts/maintenance/manual';

const ITEMS: ItemUji[] = [
  { id: 'B2', area: 'B', judul: 'Email booking sampai', kritis: true, cara: 'manual', alasan: 'x.' },
  { id: 'S4', area: 'S', judul: 'Backup database terbaru ada', kritis: true, cara: 'manual', alasan: 'x.' },
];

describe('manual.yaml', () => {
  it('kerangka bisa dibaca ulang dan semua item tidak_diperiksa', () => {
    const teks = susunKerangkaManual(ITEMS);
    expect(teks).toContain('#   B2 — Email booking sampai');
    const isi = bacaManual(teks);
    expect(Object.keys(isi.item)).toEqual(['B2', 'S4']);
    expect(isi.item.B2.status).toBe('tidak_diperiksa');
    expect(isi.kesimpulan).toBe('');
  });

  it('periksaManual menuntut pemeriksa, kesimpulan, deskripsi, tindak lanjut, dan screenshot yang ada', () => {
    const isi = bacaManual(`
pemeriksa: ""
kesimpulan: ""
item:
  B2: { status: catatan, deskripsi: "", tindakLanjut: "", screenshot: [] }
  S4: { status: lolos, deskripsi: "Backup 6 Des", tindakLanjut: "", screenshot: [hilang.png, "../rahasia"] }
`);
    expect(periksaManual(isi, (f) => f !== 'hilang.png')).toEqual([
      'pemeriksa belum diisi',
      'kesimpulan belum diisi',
      'B2: deskripsi belum diisi',
      'B2: tindakLanjut wajib bila status bukan lolos',
      'B2: minimal satu screenshot',
      'S4: berkas manual/hilang.png tidak ada',
      'S4: nama berkas "../rahasia" tidak boleh berisi / atau ..',
    ]);
  });

  it('status tidak dikenal ditolak', () => {
    const isi = bacaManual('pemeriksa: A\nkesimpulan: B\nitem:\n  B2: { status: aman }\n');
    expect(periksaManual(isi, () => true)).toEqual(['B2: status "aman" tidak dikenal']);
  });

  it('hasilDariManual: tidak_diperiksa tetap muncul, screenshot jadi bukti di folder manual/', () => {
    const isi = bacaManual(`
pemeriksa: Ahmad
kesimpulan: |
  Aman.
item:
  B2: { status: tidak_diperiksa }
  S4: { status: lolos, deskripsi: "Backup 6 Des 03.00", screenshot: [S4.png] }
`);
    const h = hasilDariManual(isi);
    expect(h[0]).toMatchObject({ id: 'B2', status: 'tidak_diperiksa', oleh: 'manusia' });
    expect(h[1]).toMatchObject({ id: 'S4', status: 'lolos', oleh: 'manusia', bukti: [{ jenis: 'screenshot', berkas: 'manual/S4.png', keterangan: 'S4.png' }] });
    expect(isi.kesimpulan).toBe('Aman.');
  });
});
```

- [ ] **Step 2: Jalankan tes, pastikan gagal**

Run: `npx vitest run tests/maintenance/manual.test.ts`
Expected: FAIL — modul tidak ditemukan

- [ ] **Step 3: Tulis `manual.ts`**

```ts
// scripts/maintenance/manual.ts
import { parse, stringify } from 'yaml';
import { STATUS_VALID, type HasilItem, type ItemUji, type Status } from './kontrak';

export interface IsianManualItem {
  status: string;
  deskripsi: string;
  tindakLanjut: string;
  screenshot: string[];
}

export interface IsianManual {
  pemeriksa: string;
  kesimpulan: string;
  item: Record<string, IsianManualItem>;
}

export function susunKerangkaManual(items: ItemUji[]): string {
  const isi: IsianManual = { pemeriksa: '', kesimpulan: '', item: {} };
  for (const i of items) isi.item[i.id] = { status: 'tidak_diperiksa', deskripsi: '', tindakLanjut: '', screenshot: [] };
  const kepala = [
    '# Isian manual laporan maintenance mingguan.',
    '# status: lolos | catatan | gagal | tidak_diperiksa',
    '# screenshot: daftar nama berkas di folder manual/ (mis. [B2-klien.png, B2-psikolog.png])',
    '# kesimpulan: tulis dengan "kesimpulan: |" lalu paragraf di baris berikutnya, menjorok 2 spasi.',
    '# Item yang dikerjakan manusia minggu ini:',
    ...items.map((i) => `#   ${i.id} — ${i.judul}`),
    '',
  ].join('\n');
  return `${kepala}\n${stringify(isi)}`;
}

const teks = (v: unknown): string => (v === undefined || v === null ? '' : String(v).trim());

export function bacaManual(isiYaml: string): IsianManual {
  const d = (parse(isiYaml) ?? {}) as Record<string, any>;
  const item: Record<string, IsianManualItem> = {};
  for (const [id, v] of Object.entries((d.item ?? {}) as Record<string, any>)) {
    item[id] = {
      status: teks(v?.status) || 'tidak_diperiksa',
      deskripsi: teks(v?.deskripsi),
      tindakLanjut: teks(v?.tindakLanjut),
      screenshot: Array.isArray(v?.screenshot) ? v.screenshot.map((s: unknown) => teks(s)).filter(Boolean) : [],
    };
  }
  return { pemeriksa: teks(d.pemeriksa), kesimpulan: teks(d.kesimpulan), item };
}

export function periksaManual(isi: IsianManual, adaBerkas: (nama: string) => boolean): string[] {
  const salah: string[] = [];
  if (!isi.pemeriksa) salah.push('pemeriksa belum diisi');
  if (!isi.kesimpulan) salah.push('kesimpulan belum diisi');
  for (const [id, v] of Object.entries(isi.item)) {
    if (!STATUS_VALID.includes(v.status as Status)) {
      salah.push(`${id}: status "${v.status}" tidak dikenal`);
      continue;
    }
    if (v.status === 'tidak_diperiksa') continue;
    if (!v.deskripsi) salah.push(`${id}: deskripsi belum diisi`);
    if (v.status !== 'lolos' && !v.tindakLanjut) salah.push(`${id}: tindakLanjut wajib bila status bukan lolos`);
    if (v.screenshot.length === 0) salah.push(`${id}: minimal satu screenshot`);
    for (const f of v.screenshot) {
      if (!/^[A-Za-z0-9_.-]+$/.test(f) || f.includes('..')) salah.push(`${id}: nama berkas "${f}" tidak boleh berisi / atau ..`);
      else if (!adaBerkas(f)) salah.push(`${id}: berkas manual/${f} tidak ada`);
    }
  }
  return salah;
}

export function hasilDariManual(isi: IsianManual): HasilItem[] {
  return Object.entries(isi.item).map(([id, v]): HasilItem => {
    if (v.status === 'tidak_diperiksa') {
      return {
        id, status: 'tidak_diperiksa', oleh: 'manusia', bukti: [],
        deskripsi: 'Item manual ini belum dikerjakan minggu ini.',
        tindakLanjut: 'Kerjakan item ini, isi manual.yaml, lalu render ulang.',
      };
    }
    return {
      id, status: v.status as Status, oleh: 'manusia',
      deskripsi: v.deskripsi,
      bukti: v.screenshot.map((f) => ({ jenis: 'screenshot' as const, berkas: `manual/${f}`, keterangan: f })),
      tindakLanjut: v.tindakLanjut || undefined,
    };
  });
}
```

- [ ] **Step 4: Jalankan tes, pastikan lolos**

Run: `npx vitest run tests/maintenance/manual.test.ts`
Expected: PASS (4 tests)

- [ ] **Step 5: Commit**

```bash
git add scripts/maintenance/manual.ts tests/maintenance/manual.test.ts
git commit -m "feat(maintenance): isian manual.yaml dengan validasi bukti"
```

---

### Task 10: Perintah `maintenance:jalankan`

**Files:**
- Create: `scripts/maintenance/jalankan.ts`

**Interfaces:**
- Consumes: semua dari Task 1–9
- Produces: `laporan-maintenance/<YYYY-MM-DD>/hasil.json` (`BerkasHasil`), `manual.yaml` (hanya dibuat bila belum ada), folder `bukti/` dan `manual/`

Task ini tidak punya tes unit, karena isinya hanya merangkai modul yang sudah diuji. Verifikasinya
ada di Task 13 (run nyata).

- [ ] **Step 1: Tulis `jalankan.ts`**

```ts
// scripts/maintenance/jalankan.ts
/**
 * npm run maintenance:jalankan
 * Menjalankan cek otomatis terhadap produksi (read-only, lewat SSH) dan menyiapkan isian manual.
 * Spec: docs/superpowers/specs/2026-12-02-laporan-maintenance-mingguan-design.md
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { bacaMingguLalu } from './arsip';
import { bacaConfig } from './config';
import { DAFTAR } from './daftar';
import type { BerkasHasil, Status } from './kontrak';
import { susunKueri } from './kueri';
import { susunKerangkaManual } from './manual';
import { PEMERIKSA } from './pemeriksa';
import { ambilCommitLive } from './pemeriksa/server';
import { jalankanSemua, type Konteks } from './runner';
import { jalankanSsh, pesanSsh } from './sumber/ssh';
import { susunSkripBerkas, uraiBerkas } from './sumber/ssh-berkas';
import { perintahMysql, susunBatch, uraiBatch } from './sumber/ssh-sql';
import { tanggalWib } from './tanggal';

const LABEL: Record<Status, string> = {
  lolos: 'LOLOS          ',
  catatan: 'CATATAN        ',
  gagal: 'GAGAL          ',
  tidak_diperiksa: 'TIDAK DIPERIKSA',
};

function hashMain(remote: string): { hash: string | null; masalah: string | null } {
  try {
    const out = execFileSync('git', ['ls-remote', remote, 'refs/heads/main'], { encoding: 'utf8', timeout: 30_000 });
    const hash = out.split(/\s/)[0];
    return /^[0-9a-f]{40}$/.test(hash) ? { hash, masalah: null } : { hash: null, masalah: `git ls-remote tidak mengembalikan hash: ${out.slice(0, 100)}` };
  } catch (e) {
    return { hash: null, masalah: `git ls-remote gagal: ${(e as Error).message.slice(0, 200)}` };
  }
}

async function utama(): Promise<void> {
  const c = bacaConfig();
  const sekarang = new Date();
  const tanggal = tanggalWib(sekarang);
  const folder = resolve(c.outputDir, tanggal);
  mkdirSync(join(folder, 'bukti'), { recursive: true });
  mkdirSync(join(folder, 'manual'), { recursive: true });

  console.log(`Laporan ${tanggal} → ${folder}`);
  console.log('1/3 Menjalankan kueri SQL read-only di Hostinger…');
  const hSql = await jalankanSsh(c.sshHost, perintahMysql(c.mysqlCnf), susunBatch(susunKueri(c)));
  console.log('2/3 Membaca log dan berkas server…');
  const hBerkas = await jalankanSsh(c.sshHost, 'bash -s', susunSkripBerkas(c));
  console.log('3/3 Membaca commit terbaru main…');
  const git = hashMain(c.gitRemote);

  const k: Konteks = {
    config: c,
    sql: uraiBatch(hSql.stdout),
    berkas: uraiBerkas(hBerkas.stdout),
    mainHash: git.hash,
    mingguLalu: bacaMingguLalu(c.outputDir, tanggal),
    sekarang,
    masalahSumber: { sql: pesanSsh(hSql), berkas: pesanSsh(hBerkas), git: git.masalah },
  };
  for (const [nama, pesan] of Object.entries(k.masalahSumber)) if (pesan) console.warn(`PERINGATAN (${nama}): ${pesan}`);

  const hasil = jalankanSemua(DAFTAR, PEMERIKSA, k);
  const isi: BerkasHasil = { tanggal, dibuat: sekarang.toISOString(), commitLive: ambilCommitLive(k.berkas.s1_build), hasil };
  writeFileSync(join(folder, 'hasil.json'), `${JSON.stringify(isi, null, 2)}\n`);

  const itemManual = DAFTAR.filter((i) => !PEMERIKSA[i.id]);
  const pathManual = join(folder, 'manual.yaml');
  if (existsSync(pathManual)) console.log('manual.yaml sudah ada — tidak ditimpa.');
  else writeFileSync(pathManual, susunKerangkaManual(itemManual));

  console.log('\nHasil cek otomatis:');
  for (const h of hasil) console.log(`  ${h.id.padEnd(3)} ${LABEL[h.status]} ${h.deskripsi}`);
  console.log(`\nItem manual (${itemManual.length}): ${itemManual.map((i) => i.id).join(', ')}`);
  console.log(`Langkah berikut: isi ${pathManual}, simpan screenshot di ${join(folder, 'manual')}/, lalu jalankan npm run maintenance:render`);
}

utama().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
```

- [ ] **Step 2: Pastikan berkas bisa dimuat dan berhenti rapi tanpa `.env.maintenance`**

Run: `mv .env.maintenance /tmp/env-maint-sementara 2>/dev/null; npm run -s maintenance:jalankan; echo "kode=$?"; mv /tmp/env-maint-sementara .env.maintenance 2>/dev/null; true`
Expected: mencetak `.env.maintenance tidak ditemukan. Salin .env.maintenance.example ke .env.maintenance lalu isi.` dan `kode=1`. Tidak ada koneksi SSH yang dibuat.

- [ ] **Step 3: Jalankan seluruh tes maintenance**

Run: `npx vitest run tests/maintenance`
Expected: PASS, semua berkas tes

- [ ] **Step 4: Commit**

```bash
git add scripts/maintenance/jalankan.ts
git commit -m "feat(maintenance): perintah maintenance:jalankan"
```

---

### Task 11: Render laporan HTML → PDF

**Files:**
- Create: `scripts/maintenance/render/html.ts`, `scripts/maintenance/render.ts`
- Test: `tests/maintenance/render-html.test.ts`

**Interfaces:**
- Consumes: `DAFTAR`, `hitungVerdict`, `statusArea`, `statusItem`, `NAMA_AREA`, `URUTAN_AREA`, `mingguIso`, `periodeMinggu`, `tanggalPanjang`, `bacaManual`, `periksaManual`, `hasilDariManual`, `BerkasHasil`
- Produces: `DataLaporan { tanggal: string; pemeriksa: string; commitLive: string | null; kesimpulan: string; items: ItemUji[]; hasil: HasilItem[] }`, `susunHtml(d: DataLaporan): string`, `esc(s: string): string`; berkas `laporan.html` + `laporan.pdf` di folder minggu itu

- [ ] **Step 1: Tulis tes yang gagal**

```ts
// tests/maintenance/render-html.test.ts
import { describe, expect, it } from 'vitest';
import { DAFTAR } from '../../scripts/maintenance/daftar';
import type { HasilItem } from '../../scripts/maintenance/kontrak';
import { esc, susunHtml } from '../../scripts/maintenance/render/html';

const semua = (status: HasilItem['status']): HasilItem[] =>
  DAFTAR.map((i) => ({ id: i.id, status, deskripsi: `hasil ${i.id}`, bukti: [], oleh: 'script' }));

const dasar = { tanggal: '2026-12-07', pemeriksa: 'Ahmad', commitLive: 'a51ae17', kesimpulan: 'Semua aman.\nBaris dua.', items: DAFTAR };

describe('susunHtml', () => {
  it('halaman 1: judul, minggu, periode, verdict, kesimpulan', () => {
    const html = susunHtml({ ...dasar, hasil: semua('lolos') });
    expect(html).toContain('Laporan pemeliharaan mingguan Praktiqu');
    expect(html).toContain('Minggu ke-50');
    expect(html).toContain('Senin, 7 Desember 2026');
    expect(html).toContain('30 Nov – 6 Des 2026');
    expect(html).toContain('>Aman<');
    expect(html).toContain('28 dari 28 uji lolos');
    expect(html).toContain('Semua aman.<br>Baris dua.');
    expect(html).toContain('a51ae17');
  });

  it('verdict tidak aman bila ada kritis gagal', () => {
    const hasil = semua('lolos').map((h) => (h.id === 'D2' ? { ...h, status: 'gagal' as const } : h));
    expect(susunHtml({ ...dasar, hasil })).toContain('>Tidak aman<');
  });

  it('satu kartu lampiran per item, urut sesuai DAFTAR', () => {
    const html = susunHtml({ ...dasar, hasil: semua('lolos') });
    const urutan = [...html.matchAll(/data-item="([A-Z]\d)"/g)].map((m) => m[1]);
    expect(urutan).toEqual(DAFTAR.map((i) => i.id));
  });

  it('item tanpa hasil tampil sebagai tidak diperiksa', () => {
    const html = susunHtml({ ...dasar, hasil: [] });
    expect(html).toContain('>Aman dengan catatan<');
    expect(html).toContain('0 dari 28 uji lolos');
  });

  it('meng-escape isi dari data', () => {
    const hasil = semua('lolos').map((h) => (h.id === 'A1' ? { ...h, deskripsi: '<script>alert(1)</script>' } : h));
    const html = susunHtml({ ...dasar, hasil });
    expect(html).not.toContain('<script>alert(1)');
    expect(html).toContain('&lt;script&gt;');
  });

  it('merender tabel bukti, tabel kosong, dan screenshot', () => {
    const hasil = semua('lolos').map((h) => {
      if (h.id === 'D1') return { ...h, bukti: [{ jenis: 'tabel' as const, kolom: ['janji', 'tanggal'], baris: [] }] };
      if (h.id === 'S4') return { ...h, bukti: [{ jenis: 'screenshot' as const, berkas: 'manual/S4.png', keterangan: 'S4.png' }] };
      return h;
    });
    const html = susunHtml({ ...dasar, hasil });
    expect(html).toContain('(tidak ada baris)');
    expect(html).toContain('src="manual/S4.png"');
  });

  it('esc', () => expect(esc(`a&b<"'>`)).toBe('a&amp;b&lt;&quot;&#39;&gt;'));
});
```

- [ ] **Step 2: Jalankan tes, pastikan gagal**

Run: `npx vitest run tests/maintenance/render-html.test.ts`
Expected: FAIL — modul tidak ditemukan

- [ ] **Step 3: Tulis `render/html.ts`**

```ts
// scripts/maintenance/render/html.ts
import { NAMA_AREA, URUTAN_AREA, type Bukti, type HasilItem, type ItemUji, type Status } from '../kontrak';
import { mingguIso, periodeMinggu, tanggalPanjang } from '../tanggal';
import { hitungVerdict, statusArea, statusItem, type Verdict } from '../verdict';

export interface DataLaporan {
  tanggal: string;
  pemeriksa: string;
  commitLive: string | null;
  kesimpulan: string;
  items: ItemUji[];
  hasil: HasilItem[];
}

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const LABEL_STATUS: Record<Status, string> = { lolos: 'Lolos', catatan: 'Catatan', gagal: 'Gagal', tidak_diperiksa: 'Tidak diperiksa' };
const KELAS_STATUS: Record<Status, string> = { lolos: 'hijau', catatan: 'kuning', gagal: 'merah', tidak_diperiksa: 'abu' };
const LABEL_VERDICT: Record<Verdict, string> = { aman: 'Aman', aman_dengan_catatan: 'Aman dengan catatan', tidak_aman: 'Tidak aman' };
const KELAS_VERDICT: Record<Verdict, string> = { aman: 'hijau', aman_dengan_catatan: 'kuning', tidak_aman: 'merah' };

/** Ikon SVG inline — mesin render tidak punya font emoji. */
const IKON: Record<string, string> = {
  hijau: '<svg viewBox="0 0 16 16" width="14" height="14"><circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M4.5 8.2l2.2 2.2 4.8-4.8" stroke="#fff" stroke-width="1.8" fill="none"/></svg>',
  kuning: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M8 1l7 13H1z" fill="currentColor"/><rect x="7.2" y="5.5" width="1.6" height="4.5" fill="#fff"/><rect x="7.2" y="11" width="1.6" height="1.6" fill="#fff"/></svg>',
  merah: '<svg viewBox="0 0 16 16" width="14" height="14"><circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M5 5l6 6M11 5l-6 6" stroke="#fff" stroke-width="1.8"/></svg>',
  abu: '<svg viewBox="0 0 16 16" width="14" height="14"><circle cx="8" cy="8" r="7" fill="currentColor"/><rect x="5.5" y="4.5" width="1.8" height="7" fill="#fff"/><rect x="8.7" y="4.5" width="1.8" height="7" fill="#fff"/></svg>',
};

const pil = (status: Status) => `<span class="pil ${KELAS_STATUS[status]}">${IKON[KELAS_STATUS[status]]} ${LABEL_STATUS[status]}</span>`;

function renderBukti(b: Bukti): string {
  if (b.jenis === 'screenshot') {
    return `<figure><img src="${esc(b.berkas)}" alt="${esc(b.keterangan)}"><figcaption>${esc(b.keterangan)}</figcaption></figure>`;
  }
  const kepala = b.kolom.map((k) => `<th>${esc(k)}</th>`).join('');
  const isi = b.baris.length
    ? b.baris.map((r) => `<tr>${r.map((v) => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')
    : `<tr><td colspan="${Math.max(b.kolom.length, 1)}" class="kosong">(tidak ada baris)</td></tr>`;
  return `<table class="bukti"><thead><tr>${kepala}</tr></thead><tbody>${isi}</tbody></table>`;
}

function kartu(item: ItemUji, h: HasilItem | undefined): string {
  const status = h?.status ?? 'tidak_diperiksa';
  const oleh = h ? (h.oleh === 'script' ? 'diperiksa script' : 'diperiksa manusia') : 'belum diperiksa';
  const shots = (h?.bukti ?? []).filter((b) => b.jenis === 'screenshot');
  const tabel = (h?.bukti ?? []).filter((b) => b.jenis === 'tabel');
  return `
<section class="kartu" data-item="${item.id}">
  <div class="kartu-kepala">
    <h3><span class="id">${item.id}</span> ${esc(item.judul)}</h3>
    <div>${pil(status)} <span class="label">${item.kritis ? 'kritis' : 'non-kritis'} · ${oleh}</span></div>
  </div>
  <p class="alasan">Kenapa dicek: ${esc(item.alasan)}</p>
  ${shots.length ? `<div class="galeri">${shots.map(renderBukti).join('')}</div>` : ''}
  ${tabel.map(renderBukti).join('')}
  <p class="hasil">${esc(h?.deskripsi ?? 'Item ini tidak punya hasil minggu ini.')}</p>
  ${h?.tindakLanjut ? `<p class="tindak"><b>Tindak lanjut:</b> ${esc(h.tindakLanjut)}</p>` : ''}
  ${h?.teknis ? `<pre class="teknis">${esc(h.teknis)}</pre>` : ''}
</section>`;
}

const CSS = `
@page { size: A4; }
* { box-sizing: border-box; }
body { font-family: Ubuntu, "DejaVu Sans", sans-serif; color: #1f1f1f; font-size: 11pt; line-height: 1.5; margin: 0; }
h1 { font-size: 17pt; font-weight: 500; margin: 0 0 2px; }
h2 { font-size: 13pt; font-weight: 500; margin: 18px 0 8px; }
h3 { font-size: 11.5pt; font-weight: 500; margin: 0; }
.meta { color: #5f5e5a; font-size: 9.5pt; }
.kepala { display: flex; justify-content: space-between; gap: 12px; }
.verdict { margin: 14px 0; padding: 12px 14px; border-radius: 8px; display: flex; gap: 12px; align-items: center; }
.verdict .judul { font-size: 14pt; font-weight: 500; margin: 0; }
.verdict p { margin: 0; }
.hijau { color: #27500a; } .kuning { color: #633806; } .merah { color: #791f1f; } .abu { color: #444441; }
.verdict.hijau { background: #eaf3de; } .verdict.kuning { background: #faeeda; } .verdict.merah { background: #fcebeb; }
.verdict svg { width: 26px; height: 26px; }
table { width: 100%; border-collapse: collapse; font-size: 9.5pt; }
th { text-align: left; color: #5f5e5a; font-weight: 500; }
th, td { padding: 4px 6px; border-top: 0.5px solid #d3d1c7; vertical-align: top; }
.pil { display: inline-flex; align-items: center; gap: 4px; font-size: 9pt; }
.pil svg { vertical-align: -2px; }
.lampiran { page-break-before: always; }
.kartu { border: 0.5px solid #d3d1c7; border-radius: 10px; padding: 10px 12px; margin: 0 0 10px; page-break-inside: avoid; }
.kartu-kepala { display: flex; justify-content: space-between; gap: 8px; align-items: baseline; }
.id { font-family: "DejaVu Sans Mono", monospace; color: #888780; font-weight: 400; }
.label { color: #5f5e5a; font-size: 8.5pt; }
.alasan { color: #5f5e5a; font-size: 9.5pt; margin: 4px 0 8px; }
.hasil { margin: 8px 0 0; }
.tindak { margin: 4px 0 0; font-size: 9.5pt; }
.teknis { font-family: "DejaVu Sans Mono", monospace; font-size: 8pt; color: #5f5e5a; white-space: pre-wrap; margin: 6px 0 0; }
.galeri { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 8px; }
figure { margin: 0; } figure img { width: 100%; border: 0.5px solid #d3d1c7; border-radius: 6px; }
figcaption { font-size: 8pt; color: #888780; }
table.bukti { margin-top: 6px; }
.kosong { color: #888780; font-style: italic; }
`;

export function susunHtml(d: DataLaporan): string {
  const r = hitungVerdict(d.items, d.hasil);
  const kelas = KELAS_VERDICT[r.verdict];
  const barisArea = URUTAN_AREA.map((area) => {
    const items = d.items.filter((i) => i.area === area);
    const lolos = items.filter((i) => statusItem(i.id, d.hasil) === 'lolos').length;
    return `<tr><td>${NAMA_AREA[area]}</td><td>${pil(statusArea(area, d.items, d.hasil))}</td><td>${lolos}/${items.length} lolos</td></tr>`;
  }).join('');
  const kartuSemua = d.items.map((i) => kartu(i, d.hasil.find((h) => h.id === i.id))).join('');

  return `<!doctype html>
<html lang="id"><head><meta charset="utf-8"><title>Laporan pemeliharaan ${d.tanggal}</title><style>${CSS}</style></head>
<body>
<header class="kepala">
  <div>
    <h1>Laporan pemeliharaan mingguan Praktiqu</h1>
    <div class="meta">Minggu ke-${mingguIso(d.tanggal)} · ${tanggalPanjang(d.tanggal)} · periode ${periodeMinggu(d.tanggal)}</div>
  </div>
  <div class="meta" style="text-align:right">Pemeriksa: ${esc(d.pemeriksa)}<br>Versi live: ${esc(d.commitLive ?? 'tidak terbaca')}</div>
</header>
<div class="verdict ${kelas}">
  ${IKON[kelas]}
  <div><p class="judul">${LABEL_VERDICT[r.verdict]}</p><p>${r.lolos} dari ${r.total} uji lolos · ${r.kritisGagal} kritis gagal · ${r.catatan} catatan</p></div>
</div>
<h2>Kesimpulan</h2>
<p>${esc(d.kesimpulan).replace(/\n/g, '<br>')}</p>
<h2>Ringkasan per area</h2>
<table><thead><tr><th>Area</th><th>Status</th><th>Catatan</th></tr></thead><tbody>${barisArea}</tbody></table>
<div class="lampiran"><h2>Lampiran — bukti per item</h2>${kartuSemua}</div>
</body></html>
`;
}
```

- [ ] **Step 4: Jalankan tes, pastikan lolos**

Run: `npx vitest run tests/maintenance/render-html.test.ts`
Expected: PASS (7 tests)

- [ ] **Step 5: Tulis `render.ts`**

```ts
// scripts/maintenance/render.ts
/**
 * npm run maintenance:render [YYYY-MM-DD]
 * Menggabungkan hasil.json (script) + manual.yaml (manusia) menjadi laporan.html dan laporan.pdf.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import { bacaConfig } from './config';
import { DAFTAR } from './daftar';
import type { BerkasHasil } from './kontrak';
import { bacaManual, hasilDariManual, periksaManual } from './manual';
import { susunHtml } from './render/html';
import { tanggalWib } from './tanggal';

async function utama(): Promise<void> {
  const c = bacaConfig();
  const tanggal = process.argv[2] ?? tanggalWib(new Date());
  const folder = resolve(c.outputDir, tanggal);
  const pathHasil = join(folder, 'hasil.json');
  const pathManual = join(folder, 'manual.yaml');
  if (!existsSync(pathHasil)) throw new Error(`${pathHasil} tidak ada. Jalankan npm run maintenance:jalankan dulu.`);
  if (!existsSync(pathManual)) throw new Error(`${pathManual} tidak ada.`);

  const data = JSON.parse(readFileSync(pathHasil, 'utf8')) as BerkasHasil;
  const isi = bacaManual(readFileSync(pathManual, 'utf8'));
  const salah = periksaManual(isi, (f) => existsSync(join(folder, 'manual', f)));

  const hasil = [...data.hasil, ...hasilDariManual(isi)];
  const tanpaHasil = DAFTAR.filter((i) => !hasil.some((h) => h.id === i.id)).map((i) => i.id);
  if (tanpaHasil.length) salah.push(`item tanpa hasil maupun isian manual: ${tanpaHasil.join(', ')}`);
  if (salah.length) throw new Error(`manual.yaml belum siap:\n- ${salah.join('\n- ')}`);

  const html = susunHtml({ tanggal, pemeriksa: isi.pemeriksa, commitLive: data.commitLive, kesimpulan: isi.kesimpulan, items: DAFTAR, hasil });
  const pathHtml = join(folder, 'laporan.html');
  writeFileSync(pathHtml, html);

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    // goto file://, bukan setContent: setContent memblokir gambar file:// tanpa pesan.
    await page.goto(pathToFileURL(pathHtml).href, { waitUntil: 'load' });
    const rusak = await page.evaluate(() =>
      Array.from(document.images).filter((i) => !i.complete || i.naturalWidth === 0).map((i) => i.getAttribute('src')),
    );
    if (rusak.length) throw new Error(`Gambar gagal dimuat: ${rusak.join(', ')}`);
    await page.pdf({
      path: join(folder, 'laporan.pdf'),
      format: 'A4',
      printBackground: true,
      margin: { top: '14mm', bottom: '14mm', left: '12mm', right: '12mm' },
    });
  } finally {
    await browser.close();
  }
  console.log(`Selesai: ${join(folder, 'laporan.pdf')}`);
}

utama().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
```

- [ ] **Step 6: Uji render end-to-end dengan data contoh, tanpa server**

Run:
```bash
D=laporan-maintenance/2099-01-05 && mkdir -p $D/manual && \
node -e "require('fs').writeFileSync('$D/hasil.json', JSON.stringify({tanggal:'2099-01-05',dibuat:'x',commitLive:'abc1234',hasil:[{id:'J1',status:'lolos',deskripsi:'24 dari 24 reminder terkirim.',bukti:[{jenis:'tabel',kolom:['status','jumlah'],baris:[['complete','24']]}],oleh:'script'}]}))" && \
printf 'pemeriksa: Uji\nkesimpulan: Uji render.\nitem: {}\n' > $D/manual.yaml && \
printf 'TEST_CLINIC_ID=1\nPLUGIN_VERSION=1.8.6\nDISK_LIMIT_GB=100\n' > /tmp/env-uji && cp -n .env.maintenance /tmp/env-asli 2>/dev/null; cp /tmp/env-uji .env.maintenance && \
npm run -s maintenance:render -- 2099-01-05; echo "kode=$?"
```
Expected: gagal dengan `manual.yaml belum siap:` dan `item tanpa hasil maupun isian manual: A1, A2, …` (27 id). Ini membuktikan item yang lupa tidak bisa lolos diam-diam.

Lalu isi kerangka lengkap supaya semua item selain J1 punya isian (semua `tidak_diperiksa`), dan render lagi:

```bash
D=laporan-maintenance/2099-01-05 && \
{ printf 'pemeriksa: Uji\nkesimpulan: Uji render.\nitem:\n'; for i in A1 A2 A3 B1 B2 B3 B4 B5 P1 P2 P3 P4 P5 G1 G2 G3 J2 J3 J4 D1 D2 D3 D4 S1 S2 S3 S4; do printf '  %s: { status: tidak_diperiksa }\n' "$i"; done; } > $D/manual.yaml && \
npm run -s maintenance:render -- 2099-01-05; echo "kode=$?"; ls -la $D
```
Expected: `Selesai: …/laporan.pdf`, `kode=0`, dan `laporan.pdf` > 50 KB. Bila Chromium gagal dengan `libnspr4.so: cannot open shared object file`, jalankan dulu:

```bash
L=$HOME/.cache/praktiqu-chromium-libs && mkdir -p $L && cd $L && apt-get download libnspr4 libnss3 libasound2 && for f in *.deb; do dpkg -x $f .; done && cd - && export LD_LIBRARY_PATH=$L/usr/lib/x86_64-linux-gnu
```

lalu ulangi render. Buka PDF-nya dan periksa: verdict kuning "Aman dengan catatan", "1 dari 28 uji lolos", kartu J1 punya tabel, dan semua kartu lain "Tidak diperiksa".

Bersihkan: `rm -rf laporan-maintenance/2099-01-05; [ -f /tmp/env-asli ] && mv /tmp/env-asli .env.maintenance || rm -f .env.maintenance`

- [ ] **Step 7: Commit**

```bash
git add scripts/maintenance/render scripts/maintenance/render.ts tests/maintenance/render-html.test.ts
git commit -m "feat(maintenance): render laporan HTML dan PDF"
```

---

### Task 12: Runbook setup Fase 0 (dijalankan di produksi hanya dengan izin)

**Files:**
- Create: `scripts/maintenance/server/buat-cnf.sh`, `docs/deploy/2026-12-02-laporan-maintenance-setup.md`

**Interfaces:**
- Produces: `~/.praktiqu-maintenance.cnf` di Hostinger (chmod 600), klinik uji + layanan + jadwal, `.env.maintenance` lokal terisi

> ⛔ **STOP sebelum langkah apa pun yang mengubah produksi (Step 3–6).** Tampilkan langkah dan
> perintahnya ke pemilik proyek, lalu tunggu jawaban "ya" yang eksplisit untuk langkah itu. Izin
> untuk satu langkah tidak berlaku untuk langkah lain.

- [ ] **Step 1: Tulis `server/buat-cnf.sh`**

```bash
#!/usr/bin/env bash
# Dijalankan DI Hostinger:  ssh praktiqu-hostinger 'bash -s' < scripts/maintenance/server/buat-cnf.sh
# Membuat ~/.praktiqu-maintenance.cnf (chmod 600) dari wp-config.php, supaya kredensial DB
# tidak pernah keluar dari server dan tidak muncul di daftar proses.
set -euo pipefail
umask 077
W="$HOME/domains/api-appointment.praktiqu.com/public_html/wp-config.php"
ambil() { sed -n "s/.*define( *['\"]$1['\"] *, *['\"]\([^'\"]*\)['\"].*/\1/p" "$W" | head -1; }
U=$(ambil DB_USER); P=$(ambil DB_PASSWORD); N=$(ambil DB_NAME)
if [ -z "$U" ] || [ -z "$P" ] || [ -z "$N" ]; then
  echo "Gagal membaca DB_USER/DB_PASSWORD/DB_NAME dari $W" >&2
  exit 1
fi
printf '[client]\nuser=%s\npassword="%s"\ndatabase=%s\n' "$U" "$P" "$N" > "$HOME/.praktiqu-maintenance.cnf"
ls -l "$HOME/.praktiqu-maintenance.cnf"
```

- [ ] **Step 2: Tulis runbook `docs/deploy/2026-12-02-laporan-maintenance-setup.md`**

````markdown
# Setup laporan maintenance mingguan (Fase 0)

Sekali saja, sebelum laporan Senin pertama. Spec: `docs/superpowers/specs/2026-12-02-laporan-maintenance-mingguan-design.md` §6–§7.
Setiap langkah yang mengubah produksi butuh izin pemilik proyek **per langkah**.

## 1. Ganti password akun admin (WP 115) — manusia

WP Admin → Users → akun 115 → Set new password → password acak ≥ 20 karakter → simpan di password
manager. Password lama tidak boleh dipakai lagi (sempat tertulis di percakapan).

## 2. Kredensial DB read-only untuk script

Coba dulu: hPanel → Databases → buat user MySQL baru untuk DB `u580667380_nnmkapn` dengan hak
**SELECT saja**. Bila hPanel tidak menyediakan pilihan hak terbatas, pakai kredensial WordPress
lewat skrip di bawah. Script laporan tetap aman karena setiap batch diawali
`SET SESSION TRANSACTION READ ONLY` dan hanya berisi SELECT.

```bash
ssh praktiqu-hostinger 'bash -s' < scripts/maintenance/server/buat-cnf.sh
```

Harus mencetak `-rw------- … .praktiqu-maintenance.cnf`. Lalu buktikan penguncian read-only bekerja:

```bash
ssh praktiqu-hostinger 'mysql --defaults-extra-file="$HOME/.praktiqu-maintenance.cnf" -e "SET SESSION TRANSACTION READ ONLY; UPDATE wp_options SET option_value = option_value WHERE 1 = 0;"'
```

Harus gagal dengan `ERROR 1792 (25006): Cannot execute statement in a READ ONLY transaction`.
(`WHERE 1 = 0` membuat perintah itu tidak mengubah apa pun, bahkan bila penguncian tidak bekerja.)

## 3. Klinik, layanan, dan jadwal uji — manusia, lewat FE (login akun 115)

1. Buat klinik **Praktiqu — Uji Maintenance**, status aktif. Catat ID-nya → `TEST_CLINIC_ID`.
2. Hubungkan psikolog **Dinni Khaerani - Trial** (WP 120) ke klinik uji.
3. Tambahkan layanan untuk psikolog 120 di klinik uji: **Rp 10.000, 60 menit, online**.
4. Jadwal psikolog 120 di klinik uji: **Senin 06.00–08.00 saja**.
5. Biarkan approval psikolog 120 **ON**.

Periksa hasilnya (read-only):

```bash
ssh praktiqu-hostinger 'mysql --defaults-extra-file="$HOME/.praktiqu-maintenance.cnf" --table -e "
SELECT id, name, status FROM wp_kc_clinics WHERE name LIKE \"%Uji Maintenance%\";
SELECT clinic_id FROM wp_kc_doctor_clinic_mappings WHERE doctor_id = 120;
SELECT id, service_id, clinic_id, charges, duration, status FROM wp_kc_service_doctor_mapping WHERE doctor_id = 120;
SELECT clinic_id, day, start_time, end_time FROM wp_kc_clinic_sessions WHERE doctor_id = 120;"'
```

## 4. Batalkan 42 janji pending lama psikolog 120

Janji ini berasal dari 2024 sampai 2026-08-31. Tanpa dibersihkan, cek D1 akan berstatus catatan
setiap minggu. **Butuh izin.**

```bash
ssh praktiqu-hostinger 'bash -s' <<'SKRIP'
set -euo pipefail
CNF="$HOME/.praktiqu-maintenance.cnf"
DB=$(sed -n 's/^database=//p' "$CNF")
TGL=$(date +%Y%m%d)
WHERE="doctor_id = 120 AND status = 2 AND appointment_start_date < CURDATE()"
mysqldump --defaults-extra-file="$CNF" --no-create-info --skip-triggers --skip-extended-insert "$DB" wp_kc_appointments --where="$WHERE" > "$HOME/backup-pending-120-$TGL.sql"
mysql --defaults-extra-file="$CNF" -N -e "SELECT id FROM wp_kc_appointments WHERE $WHERE" > "$HOME/backup-pending-120-$TGL.ids"
echo "akan dibatalkan: $(wc -l < "$HOME/backup-pending-120-$TGL.ids") janji; backup baris lengkap: backup-pending-120-$TGL.sql"
mysql --defaults-extra-file="$CNF" -e "UPDATE wp_kc_appointments SET status = 0 WHERE $WHERE; SELECT ROW_COUNT() AS dibatalkan;"
SKRIP
```

Harus `akan dibatalkan: 42 janji` dan `dibatalkan = 42`. Bila angkanya bukan 42, **berhenti** dan
laporkan sebelum lanjut.

Rollback (mengembalikan status 2 hanya ke id yang tadi dibatalkan):

```bash
ssh praktiqu-hostinger 'bash -s' <<'SKRIP'
set -euo pipefail
CNF="$HOME/.praktiqu-maintenance.cnf"
F=$(ls -t "$HOME"/backup-pending-120-*.ids | head -1)
IDS=$(paste -sd, "$F")
mysql --defaults-extra-file="$CNF" -e "UPDATE wp_kc_appointments SET status = 2 WHERE status = 0 AND id IN ($IDS); SELECT ROW_COUNT() AS dikembalikan;"
SKRIP
```

## 5. `.env.maintenance` lokal

```bash
cp .env.maintenance.example .env.maintenance
```

Isi `TEST_CLINIC_ID` (dari langkah 3) dan `DISK_LIMIT_GB` (hPanel → Dashboard → Disk usage, angka
batasnya). Biarkan nilai lain sesuai bawaan.

## 6. Chromium untuk render PDF (sekali per mesin)

```bash
npx playwright install chromium
```

Bila render gagal dengan `libnspr4.so: cannot open shared object file` (WSL tanpa root):

```bash
L=$HOME/.cache/praktiqu-chromium-libs && mkdir -p $L && cd $L && apt-get download libnspr4 libnss3 libasound2 && for f in *.deb; do dpkg -x $f .; done && cd -
echo "export LD_LIBRARY_PATH=$L/usr/lib/x86_64-linux-gnu" >> ~/.bashrc
```
````

- [ ] **Step 3: ⛔ Minta izin, lalu jalankan langkah 2 runbook (cnf + bukti read-only)**

Run: dua perintah di §2 runbook.
Expected: `-rw-------`, lalu `ERROR 1792`. Bila `UPDATE` **tidak** error, berhenti. Itu berarti
penguncian read-only tidak bekerja di server ini; laporkan ke pemilik proyek sebelum lanjut.

- [ ] **Step 4: ⛔ Pemilik proyek mengerjakan langkah 1 dan 3 runbook (lewat UI); lalu jalankan kueri pemeriksaan §3**

Expected: satu klinik "Uji Maintenance" berstatus 1; psikolog 120 terhubung ke klinik itu; ada
layanan 10000/60 menit status 1 di klinik uji; ada sesi `mon` 06:00–08:00.

- [ ] **Step 5: ⛔ Minta izin, lalu jalankan langkah 4 runbook (batalkan 42 janji)**

Expected: `akan dibatalkan: 42 janji`, `dibatalkan = 42`, dan berkas `.sql` + `.ids` ada di home Hostinger.

- [ ] **Step 6: Isi `.env.maintenance` (langkah 5) dan pasang Chromium (langkah 6)**

Expected: `grep -E '^TEST_CLINIC_ID=[0-9]+$' .env.maintenance` mencetak satu baris, dan `grep -E '^DISK_LIMIT_GB=[0-9]+$' .env.maintenance` juga.

- [ ] **Step 7: Commit**

```bash
git add scripts/maintenance/server/buat-cnf.sh docs/deploy/2026-12-02-laporan-maintenance-setup.md
git commit -m "docs(maintenance): runbook setup Fase 0 dan skrip kredensial read-only"
```

---

### Task 13: Panduan Senin dan run pertama di produksi

**Files:**
- Create: `docs/panduan/laporan-maintenance/README.md`

**Interfaces:**
- Consumes: semua yang di atas, plus setup Task 12

- [ ] **Step 1: Tulis panduan Senin**

````markdown
# Laporan maintenance mingguan — panduan tiap Senin

Waktu: ±20 menit. Hasil: `laporan-maintenance/<tanggal>/laporan.pdf`, siap dikirim.
Latar belakang dan aturan: `docs/superpowers/specs/2026-12-02-laporan-maintenance-mingguan-design.md`.

## Sebelum mulai

- **Matikan Cloudflare WARP.** Selama WARP menyala, SSH ke Hostinger tidak tembus, dan semua cek
  server akan berstatus "Tidak diperiksa".
- `.env.maintenance` sudah terisi (lihat `docs/deploy/2026-12-02-laporan-maintenance-setup.md`).

## 1. Jalankan cek otomatis

```bash
npm run maintenance:jalankan
```

Perintah ini menampilkan hasil 14 cek otomatis, lalu membuat `manual.yaml` di folder minggu ini.
Bila ada **TIDAK DIPERIKSA** karena SSH, matikan WARP lalu jalankan ulang. Menjalankan ulang aman:
`manual.yaml` yang sudah diisi tidak akan ditimpa.

## 2. Kerjakan item manual

Simpan setiap screenshot ke folder `manual/` di folder minggu ini, lalu isi `manual.yaml`.
Sampai Rencana 2 selesai, alur browser juga masih manual:

| Item | Yang dilakukan | Screenshot |
|---|---|---|
| A1, A2 | Login di FE sebagai admin (115) dan psikolog uji (120) | dasbor masing-masing |
| G3 (siapkan dulu) | Di Google Calendar psikolog uji, buat acara **Senin depan 07.00–08.00** | — |
| B1 | Buka halaman booking publik psikolog uji, pilih Senin depan. Slot 06.00 harus ada, slot 07.00 **tidak ada** (G3). Booking jam 06.00 sebagai klien uji (920) | pemilih slot, konfirmasi + harga |
| G3 | Dari screenshot B1: 07.00 tidak ditawarkan | pemilih slot |
| P1, P4 | Lanjut ke pembayaran. Halaman Xendit harus menunjukkan Rp 10.000. Bayar lewat QRIS/e-wallet | halaman Xendit, bukti bayar |
| B2 | Inbox klien uji: "menunggu konfirmasi psikolog". Inbox psikolog uji: "Booking baru…" | dua inbox |
| B5 | Login psikolog uji → booking itu → **Setujui** | status terjadwal |
| G2 | Google Calendar psikolog uji: event booking ada di Senin depan 06.00 | kalender |
| B3 | Dasbor admin (filter klinik uji) dan dasbor psikolog: janji terlihat | dua dasbor |
| B4 | Pindahkan janji ke jam lain, lalu batalkan. Slot 06.00 terbuka lagi | slot terbuka |
| P5 | Ajukan refund Rp 10.000 di dasbor Xendit/WooCommerce. Catat nomornya di deskripsi | refund |
| P2 | Halaman booking klinik internasional: harga tampil dalam USD | harga |
| S4 | hPanel → Backups: backup database terbaru berumur < 7 hari | daftar backup |

**Privasi:** jangan simpan screenshot yang memperlihatkan nama atau data klien asli. Saring dasbor
ke klinik uji, atau potong gambarnya.

Contoh isian:

```yaml
pemeriksa: Ahmad
kesimpulan: |
  Booking, pembayaran, dan login berjalan normal minggu ini. Satu psikolog perlu menyambungkan
  ulang Google Calendar-nya.
item:
  S4:
    status: lolos
    deskripsi: Backup database terbaru 6 Desember 03.00 WIB.
    tindakLanjut: ""
    screenshot: [S4-backup.png]
```

## 3. Render PDF

```bash
npm run maintenance:render
```

Bila `manual.yaml` belum lengkap, perintah ini menolak dan menyebut apa yang kurang. Untuk
merender minggu lain: `npm run maintenance:render -- 2026-12-07`.

## 4. Kirim dan bereskan

- Kirim `laporan.pdf`.
- Hapus acara G3 di Google Calendar psikolog uji.
- Pastikan janji uji berstatus batal (B4) dan refund sudah diajukan (P5).
````

- [ ] **Step 2: ⛔ Run pertama di produksi (read-only), dengan izin pemilik proyek**

Run: `npm run maintenance:jalankan`
Expected:
- Tiga baris kemajuan, tanpa `PERINGATAN (sql)` maupun `PERINGATAN (berkas)`.
- 14 item otomatis masing-masing punya status, dan **tidak ada** yang `TIDAK DIPERIKSA`.
- `laporan-maintenance/<hari ini>/hasil.json` dan `manual.yaml` (14 item) terbentuk.

- [ ] **Step 3: Cocokkan hasil dengan kenyataan (cegah lolos palsu dan gagal palsu)**

Untuk setiap item, bandingkan angkanya dengan kueri manual yang setara. Yang wajib dicek:
- **J1:** jumlah `complete` harus sama dengan
  `SELECT COUNT(*) FROM wp_actionscheduler_actions WHERE hook='praktiqu_session_send_reminder' AND status='complete' AND scheduled_date_gmt >= UTC_TIMESTAMP() - INTERVAL 7 DAY AND scheduled_date_gmt < UTC_TIMESTAMP() - INTERVAL 1 HOUR`.
- **D3:** ambil satu janji dari tabel (bila ada). Pastikan `wp_kc_appointment_service_mapping.service_id`
  memang merujuk `wp_kc_services.id`, dan bahwa layanannya benar-benar nonaktif atau hilang untuk
  psikolog dan klinik itu. Bila ternyata kolomnya merujuk `wp_kc_service_doctor_mapping.id`, ubah
  kueri `d3_tanpa_harga` (join ke `s.id = m.service_id`) dan perbarui tesnya.
- **P3:** pastikan `payment_orders.appointmentId` untuk `source='public'` berisi id `wp_kc_appointments`
  (cocokkan satu order lunas terbaru dengan janjinya). Bila bukan, sesuaikan join-nya.
- **S1:** commit live harus sama dengan yang tercatat di hPanel → build terakhir.
- **A3:** HTTP harus `200`. Bila `403`/`415` dari WAF meski situs normal, ganti URL cek ke
  `${WP_URL}/wp-json/praktiqu/v1/` (atau endpoint publik plugin yang menjawab 200) dan perbarui tes A3.

Setiap koreksi dikerjakan dengan TDD: perbarui tes dulu, lihat gagal, perbaiki, lihat lolos, commit.

- [ ] **Step 4: Isi `manual.yaml` dengan contoh minimal dan render**

Isi `pemeriksa`, `kesimpulan`, dan minimal satu item manual (misalnya S4) dengan screenshot nyata.
Item lain biarkan `tidak_diperiksa`. Lalu:

Run: `npm run maintenance:render`
Expected: `laporan.pdf` terbentuk. Buka PDF-nya dan periksa:
- halaman 1 menampilkan verdict, kesimpulan, dan 7 area;
- lampiran punya 28 kartu;
- tabel bukti terbaca dan tidak memuat email maupun nama klien;
- screenshot S4 tampil.

- [ ] **Step 5: Jalankan semua tes, lalu commit**

Run: `npx vitest run tests/maintenance`
Expected: PASS semua

```bash
git add docs/panduan/laporan-maintenance/README.md scripts/maintenance tests/maintenance
git commit -m "docs(maintenance): panduan Senin; koreksi dari run pertama"
```

---

## Setelah rencana ini

- Tulis **Rencana 2** (Playwright untuk A1, A2, B1, B3–B5, P1, P2, P4, G3, plus `--kering`). Rencana
  ini butuh riset selector FE di repo Laravel (`/home/ahmad/projects/praktiqu-fe`) dan klinik uji
  dari Task 12. Item-item itu tetap dikerjakan manusia lewat `manual.yaml` sampai Rencana 2 selesai,
  tanpa perubahan format laporan.
