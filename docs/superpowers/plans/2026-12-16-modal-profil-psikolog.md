# Modal Profil Psikolog Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the standalone psychologist profile page with a dashboard modal that carries every field of KiviCare's Edit Doctor form. The psychologist edits their own personal data; a super admin edits any psychologist, including email, clinics and status.

**Architecture:** FE modal (Blade partial + an Alpine component in its own JS file) → FE JSON endpoints in `ProfilPsikologController` → BE `/api/v1/professionals/*` → `praktiqu-endpoint` plugin, the only writer of `wp_usermeta`. New profile fields are stored in KiviCare's own format (`basic_data`, `doctor_signature`, `timezone`), so WP Admin shows what the modal saved. The BE validates every field and enforces who may change what. New specialties are inserted straight into `wp_kc_static_data`, as `createClinicServiceType` already does.

**Tech Stack:**
- WordPress plugin: PHP 8.4, plain-PHP tests in `php:8.4-cli`.
- BE: Next.js 14 route handlers, zod, Prisma raw SQL; vitest against the MySQL test DB in Docker.
- FE: Laravel 11, Blade and Alpine 3.14; PHPUnit in `php:8.4-cli`, plus plain `node` scripts for the JS component.

**Spec:** `docs/superpowers/specs/2026-12-16-modal-profil-psikolog-design.md`. It builds on `2026-12-15-profil-psikolog` (merged, live). This plan changes code from that feature.

## Global Constraints

Copied verbatim from the spec. Every task's requirements include this section.

- "Semua kolom form Edit Doctor KiviCare."
- "Psikolog mengubah **data diri** saja. Email (dipakai login), klinik, dan status hanya bisa diubah super admin; bagi psikolog ketiganya tampil terkunci."
- "Spesialisasi baru (ketik lalu Enter) hanya bisa dibuat super admin. Psikolog hanya memilih dari daftar."
- "Tampilan mengikuti tata letak KiviCare tetapi memakai gaya terang dashboard kita (bukan tema gelap KiviCare)."
- "Admin klinik dan resepsionis tidak mendapat modal ini (sama seperti sekarang)."
- "Satu modal lebar (`modal-overlay` / `modal-card` + `x-trap`, pola yang sama dengan modal "Klinik" dan "Tambah Profesional"), tinggi maks 90vh, isi bisa di-scroll, footer **Batal / Simpan** menempel di bawah."
- "Kanan, grid 2 kolom (1 kolom di layar < 720px)"
- "**Qualifications**: tabel No / Gelar / Universitas / Tahun / Aksi, tombol "+ Tambah", hapus per baris. Maks 10 baris."
- "Galat per kolom tampil di bawah kolomnya; galat umum di atas footer. Tombol Simpan menunjukkan "Menyimpan…" dan terkunci selama proses."
- "Mengubah nama juga mengubah link booking pribadi Anda."
- "select kode negara (default +62; daftar: +62, +60, +65, +61, +1, +44, +81, +82, +86, +91, +966, +971, +31, +49, +33) + input nomor. Disimpan sebagai `"+{kode} {nomor}"`, nomor tanpa 0 di depan. Data lama dibaca begini: `"+62 811…"` → (+62, `811…`); `"0811…"` → (+62, `811…`); `"62811…"` → (+62, `811…`); selain itu (+62, isi apa adanya tanpa karakter non-angka)."
- "**Tanda tangan**: kanvas 360×120, gambar dengan mouse/sentuh, tombol Undo dan Clear. Dikirim hanya bila berubah, sebagai PNG data URL; Clear lalu simpan = hapus."
- "**Zona waktu**: select dari `Intl.supportedValuesOf('timeZone')`, plus opsi kosong."
- "**Klinik**: chip nama klinik. Super admin mendapat tombol "Atur klinik" yang membuka modal Klinik yang sudah ada (`bukaKlinik`). Psikolog: chip saja."
- "**Status**: super admin memilih Aktif/Nonaktif; disimpan lewat endpoint status yang sudah ada. Psikolog: teks terkunci."
- "GET membalas `{ profil: {...}, pilihanSpesialisasi: [{id,label}] | null, bolehAdmin: bool }`. POST membalas `{ ok: true, profil }` atau `422 { errors: { kolom: pesan } }`."
- "Urutan simpan tetap: foto (unggah/hapus) dulu, lalu PATCH data, lalu (super) status bila berubah. Bila foto berhasil tetapi data gagal: galat umum "Foto sudah tersimpan, tetapi data lain belum.""
- "Modal dan komponen Alpine-nya tinggal di partial baru `resources/views/dashboard/partials/modal-profil.blade.php`, di-`@include` dari `dashboard.blade.php` (monolit 6.500 baris tidak ditambah logika baru)."
- "`signature` — **`signature` hanya untuk SUPER_ADMIN atau psikolog itu sendiri** (admin klinik yang boleh melihat profil tidak menerimanya; tanda tangan dipakai di dokumen medis)."
- PATCH validation table:
  - "`firstName` | wajib bila dikirim, 1–60"
  - "`lastName` | 0–120"
  - "`gender` | `male` / `female` / `other`"
  - "`dateOfBirth` | `YYYY-MM-DD` valid, ≥ 1900-01-01, < hari ini; `''` menghapus"
  - "`yearsOfExperience` | bilangan bulat 0–70; `null` menghapus"
  - "`address` ≤ 255, `city` ≤ 100, `country` ≤ 100, `postalCode` ≤ 20 | teks; `''` menghapus"
  - "`googleMapUrl` | URL `https://` ≤ 500; `''` menghapus"
  - "`timezone` | nama IANA yang dikenal `Intl.supportedValuesOf('timeZone')`; `''` menghapus"
  - "`signature` | `data:image/png;base64,…`, isi base64 sah, ≤ 200 KB; `''` menghapus"
  - "`qualifications` | maks 10 `{degree (1–120, wajib), university (0–160), year (1950–tahun ini+1, opsional)}`"
  - "`contactNumber` | `^\+[1-9][0-9]{0,3} [1-9][0-9]{5,14}$` atau `''`"
- "`SELF_EDITABLE` (profil sendiri): `biography, specialties, specialtyIds, contactNumber, firstName, lastName, gender, dateOfBirth, yearsOfExperience, address, city, country, postalCode, googleMapUrl, timezone, signature, qualifications`. Tidak termasuk `email`, `clinicId`, status, `registrationNumber`, `professionalType`."
- "**Ganti nama tidak boleh merebut link klinik**: bila slug nama baru sama dengan slug klinik aktif (FE mencari klinik lebih dulu untuk `/{slug}`), PATCH membalas 422 `firstName`: "Nama ini sama dengan link klinik …". Slug psikolog lain yang sama tidak ditolak (aturan lama: id terendah menang)."
- "`POST /api/v1/professionals/specialties` (SUPER_ADMIN): `{label}` 2–60 karakter; bila sudah ada (tanpa beda huruf besar/kecil, aktif) → kembalikan yang ada `200`; bila belum → sisip `wp_kc_static_data` (`type='specialization'`, `value`=slug label, `status=1`) → `201 {id,label}`."
- Plugin: "`google_map_url` ditambahkan ke `BASIC_DATA_KEYS`"; "Parameter `signature` → meta `doctor_signature`; `''` menghapus meta. Hanya `data:image/png;base64,` yang diterima, selain itu 400 `praktiqu_invalid_signature`."; "`timezone: ''` menghapus meta"; "Kualifikasi `{degree, university, year, file}` … `file` dibiarkan `""`."
- "Plugin 1.12.0 → BE → FE (BE ter-deploy otomatis saat merge; deploy FE lewat GitHub Actions pernah tidak jalan — cek dan jalankan ulang bila perlu)."
- Out of scope: "Form lain menjadi modal (spec terpisah). SIP/SIK dan jenis profesional (tetap lewat API). Tanda tangan hasil unggah gambar (hanya digambar di kanvas). Menghapus berkas foto lama dari media library. Menghapus EXIF foto."

**Project rules (not from the spec):**
- Repos:
  - Plugin + BE: `/home/ahmad/projects/nextjs-appointment-praktiqu/.claude/worktrees/modal-profil-psikolog`, branch `feat/modal-profil-psikolog`, from origin/main `735b0b8`.
  - FE: `/home/ahmad/projects/praktiqu-fe/modal-profil-psikolog`, branch `feat/modal-profil-psikolog`, from origin/main `c5c6ef9`.
- Every commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Code comments are in English in BE/plugin and in Indonesian in FE.
- `node_modules` in the BE worktree is a shared symlink. NEVER run `prisma generate`, `prisma db push` or `prisma migrate`. `DATABASE_URL` in production is the WordPress DB.
- The BE `canEdit` still lets a CLINIC_ADMIN PATCH a professional in their clinic. That stays; only the FE hides the modal from them.
- Blade: any `@word(` inside attributes or comments is compiled as a directive. In new Blade code use `x-on:` (not `@click`/`@error`), and write no `@` in comments. Alpine 3.14: never pair `x-show` with a string `:style` or a static inline `display:flex`.
- `layouts.base` has no `btn-blue`; use `btn-primary` / `btn-white`.
- RTK rewrites `grep -h` and `diff`; use `/bin/grep` and `/usr/bin/diff -u`.

## How to run tests

- **Plugin** (from the BE worktree):
  ```bash
  cd Wordpress-Plugin && tar cf - praktiqu-endpoint | docker run --rm -i php:8.4-cli sh -c 'mkdir -p /src && tar xf - -C /src && cd /src/praktiqu-endpoint && php tests/<file>.php'
  ```
  - There is no PHP on the host.
  - The source is piped in with tar because WSL bind mounts come up empty.
  - Skip `tests/*-db.php`; they need a WordPress DB.
- **BE** (from the BE worktree):
  - Run `npx vitest run <paths>`. The MySQL test DB is the Docker container `praktiqu-mysql`; if it is down, run `docker start praktiqu-mysql`.
  - Run `npx tsc --noEmit -p .` for types.
  - Every suite that writes to the DB takes a block from `tests/helpers/id-blocks.ts`. This plan takes `9_460_000` and `9_470_000`. Check that nobody took them first: `tail -25 tests/helpers/id-blocks.ts`.
- **FE PHPUnit**, from `/home/ahmad/projects/praktiqu-fe/modal-profil-psikolog`. `vendor/` there is an empty directory and `.env` already exists:
  ```bash
  docker run --rm -v "$PWD/..":/pf -v "$PWD/../main/vendor":/pf/modal-profil-psikolog/vendor -w /pf/modal-profil-psikolog php:8.4-cli php vendor/bin/phpunit --no-coverage --filter <Test>
  ```
  - Never symlink `vendor`. The classmap would then load another worktree's source.
  - The image has no GD. Use `UploadedFile::fake()->createWithContent()` with magic bytes, never `fake()->image()`.
  - 11 geo tests fail with main's vendor and are not ours: `NegaraPengunjungTest`, `GeoPerbaruiTest` and `LandingLanguageTest`.
- **FE JS**, from the same directory: `node tests/js/modal-profil.test.mjs`. Plain node, no test runner; it prints `OK`/`FAIL` lines and exits 1 on any failure. CI does not run these.
- **Manual browser check:** PHPUnit cannot execute Alpine. The modal's behaviour in a real browser (canvas, focus trap, stacking with the Klinik modal, Escape) is checked by hand at release, in Task 8.

## File map

**Plugin** (`Wordpress-Plugin/praktiqu-endpoint/`)
- `includes/class-praktiqu-endpoint-doctors.php`:
  - `google_map_url` in `BASIC_DATA_KEYS`;
  - `signature` validated in `update()`, written in `write_profile_meta()`;
  - `timezone: ''` deletes;
  - new `is_png_data_url()`.
- `praktiqu-endpoint.php`, `readme.txt`: version 1.12.0.
- `tests/test-doctors-profile.php`: new cases.

**BE** (`src/`)
- `repositories/wp/doctors.repo.ts`: `QualificationItem`, `qualificationItemsOf`, `WpDoctor.googleMapUrl`/`.qualificationItems`, `findDoctorSignature`.
- `repositories/wp/doctors.write.ts`: `QualificationRow`; `googleMapUrl`/`signature` → `google_map_url`/`signature`.
- `repositories/wp/static-data.repo.ts`: `findActiveSpecializationByLabel`, `createSpecialization`.
- `services/professional/validation.ts`: new `contactNumberSchema` and the profile field schemas.
- `services/professional/profile-fields.ts` (new): `parseProfileFields`.
- `services/professional/name-slug.ts` (new): `findClinicClashForRename`.
- `services/professional/specialty.service.ts` (new): `createSpecialty`, `specialtyValueOf`.
- `services/professional/professional.service.ts`: `ProfessionalDetail`, `getProfessional(id, opts)`, `SELF_EDITABLE`, `updateProfessional`.
- `app/api/v1/professionals/[id]/route.ts`: GET gates `signature`.
- `app/api/v1/professionals/specialties/route.ts`: POST.
- Tests:
  - `tests/unit/qualification-items.test.ts`
  - `tests/unit/professional-detail-route.test.ts`
  - `tests/repositories/wp-doctor-signature.repo.test.ts`
  - `tests/unit/profile-fields.test.ts`
  - `tests/unit/professional-profile-update.test.ts` (rewritten)
  - `tests/unit/professional-specialty-create.test.ts`
  - `tests/repositories/wp-specializations.repo.test.ts`
  - `tests/helpers/id-blocks.ts`

**FE** (`/home/ahmad/projects/praktiqu-fe/modal-profil-psikolog`)
- `app/Support/NomorHp.php` (new): `pecah()`, `gabung()`.
- `app/Http/Controllers/ProfilPsikologController.php`: rewritten as JSON endpoints.
- `routes/web.php`: data/save/specialty routes, plus redirects for the old URLs.
- `resources/views/dashboard/profil-psikolog.blade.php`: deleted.
- `public/js/modal-profil.js` (new): `window.ModalProfil`, `window.modalProfil()`.
- `resources/views/dashboard/partials/modal-profil.blade.php` (new): markup.
- `public/css/app.css`: `.mp-*` styles.
- `resources/views/dashboard.blade.php`: script tag, Settings card button, Professionals button, `@include`.
- Tests:
  - `tests/Unit/NomorHpTest.php`
  - `tests/Feature/ProfilPsikologTest.php` (rewritten)
  - `tests/Feature/ProfilPsikologMasukTest.php` (rewritten)
  - `tests/js/modal-profil.test.mjs`

---

### Task 1: Plugin 1.12.0: `google_map_url`, `signature`, clearing `timezone`

**Files:**
- Modify: `Wordpress-Plugin/praktiqu-endpoint/includes/class-praktiqu-endpoint-doctors.php`:
  - `BASIC_DATA_KEYS` (lines 29-44);
  - `update()` (after the `specialty_ids` block, ~line 207);
  - `write_profile_meta()` (lines 366-418);
  - a new private static method next to `sanitize_list_item()`.
- Modify: `Wordpress-Plugin/praktiqu-endpoint/praktiqu-endpoint.php:6,19`, `Wordpress-Plugin/praktiqu-endpoint/readme.txt`
- Test: `Wordpress-Plugin/praktiqu-endpoint/tests/test-doctors-profile.php` (append)

**Interfaces:**
- Produces: `PUT /praktiqu/v1/doctors/{id}`:
  - `google_map_url: string` is stored in `basic_data.google_map_url` through `esc_url_raw(…, ['https'])`; `''` clears it.
  - `signature: string` is stored in meta `doctor_signature`. `''` deletes the meta. Anything that is not a PNG data URL of at most 262,144 characters answers 400 `praktiqu_invalid_signature` and writes nothing. It is only written on update, never on create.
  - `timezone: ''` deletes meta `timezone`.
  - Qualification objects `{degree, university, year, file}` round-trip unchanged (already true since 1.11.0; now tested).

- [ ] **Step 1: Write the failing tests.** In `tests/test-doctors-profile.php`:

(a) Add a shim directly after the line `function do_action(string $hook, ...$args): void {}`:

```php
    function esc_url_raw(string $url, ?array $protocols = null): string { return str_starts_with($url, 'https://') ? $url : ''; }
```

(b) Insert these cases directly before the final block that starts with `echo "\n";` and `if ($failures > 0) {`:

```php
    echo "\ngoogle_map_url\n";
    reset_world();
    update(['google_map_url' => 'https://maps.google.com/?q=-6.2%2C106.8']);
    check('written to basic_data, %-escapes kept', basic()['google_map_url'], 'https://maps.google.com/?q=-6.2%2C106.8');
    check('other basic_data keys kept', basic()['mobile_number'], '+62 811');
    reset_world();
    update(['google_map_url' => '']);
    check("'' clears it", basic()['google_map_url'], '');
    reset_world();
    update(['first_name' => 'X']);
    check('absent: key not added on update', array_key_exists('google_map_url', basic()), false);

    echo "\nsignature\n";
    $png = 'data:image/png;base64,' . base64_encode("\x89PNG\r\n\x1a\n" . str_repeat("\0", 16));
    reset_world();
    check('PNG data URL accepted', update(['signature' => $png])[0], 200);
    check('stored in doctor_signature', $GLOBALS['meta'][501]['doctor_signature'], $png);
    reset_world();
    $GLOBALS['meta'][501]['doctor_signature'] = $png;
    update(['signature' => '']);
    check("'' deletes the meta", array_key_exists('doctor_signature', $GLOBALS['meta'][501]), false);
    reset_world();
    $GLOBALS['meta'][501]['doctor_signature'] = $png;
    update(['first_name' => 'X']);
    check('absent leaves it', $GLOBALS['meta'][501]['doctor_signature'], $png);
    foreach ([
        'jpeg data URL'           => 'data:image/jpeg;base64,' . base64_encode("\xFF\xD8\xFF\xE0"),
        'not base64'              => 'data:image/png;base64,@@@@',
        'base64 of non-PNG bytes' => 'data:image/png;base64,' . base64_encode('hello world!'),
        'plain text'              => 'tanda tangan',
        'too long'                => 'data:image/png;base64,' . base64_encode("\x89PNG\r\n\x1a\n" . str_repeat("\0", 200000)),
        'not a string'            => ['data:image/png;base64,'],
    ] as $label => $bad) {
        reset_world();
        $GLOBALS['meta'][501]['doctor_signature'] = $png;
        check("{$label} refused", update(['signature' => $bad, 'first_name' => 'Baru']), [400, 'praktiqu_invalid_signature']);
        check("{$label}: signature untouched", $GLOBALS['meta'][501]['doctor_signature'], $png);
        check("{$label}: user row untouched", $GLOBALS['updated_users'], []);
    }

    echo "\ntimezone\n";
    reset_world();
    update(['timezone' => 'Asia/Jakarta']);
    check('set', $GLOBALS['meta'][501]['timezone'], 'Asia/Jakarta');
    update(['timezone' => '']);
    check("'' deletes it", array_key_exists('timezone', $GLOBALS['meta'][501]), false);
    reset_world();
    $GLOBALS['meta'][501]['timezone'] = 'Asia/Makassar';
    update(['first_name' => 'X']);
    check('absent leaves it', $GLOBALS['meta'][501]['timezone'], 'Asia/Makassar');

    echo "\nqualifications round trip\n";
    reset_world();
    $rows = [['degree' => 'S2 Psikologi Profesi', 'university' => 'Universitas Indonesia', 'year' => '2006', 'file' => '']];
    update(['qualifications' => $rows]);
    check('stored as sent', basic()['qualifications'], $rows);
    check('echoed back by the payload', update(['first_name' => 'X'])[1]['qualifications'], $rows);
```

- [ ] **Step 2: Run them and see them fail.**

```bash
cd Wordpress-Plugin && tar cf - praktiqu-endpoint | docker run --rm -i php:8.4-cli sh -c 'mkdir -p /src && tar xf - -C /src && cd /src/praktiqu-endpoint && php tests/test-doctors-profile.php'
```

Expected:
- FAIL for `google_map_url` (key missing).
- FAIL for `stored in doctor_signature` (undefined key).
- FAIL for every `refused` line (200 instead of 400).
- FAIL for `'' deletes it` under timezone.
- The qualification round-trip passes already.

- [ ] **Step 3: Implement.** In `includes/class-praktiqu-endpoint-doctors.php`:

(a) Replace the `BASIC_DATA_KEYS` docblock and constant with:

```php
    /**
     * Keys KiviCare packs into the `basic_data` usermeta blob for a doctor.
     * Mirrors KCDoctor.php:139-151 — note this differs from a patient's set — plus
     * `google_map_url`, which KiviCare 4.5.6's Edit Doctor form also keeps here.
     */
    private const BASIC_DATA_KEYS = [
        'mobile_number',
        'gender',
        'dob',
        'address',
        'city',
        'country',
        'postal_code',
        'qualifications',
        'no_of_experience',
        'specialties',
        'google_map_url',
    ];

    /** KiviCare's signature pad stores a PNG data URL in `doctor_signature`. */
    private const SIGNATURE_PREFIX = 'data:image/png;base64,';

    /** A backstop above the BE's 200 KB limit; real signatures are 8–18 KB. */
    private const SIGNATURE_MAX_LENGTH = 262144;
```

(b) In `update()`, directly after the `specialty_ids` block (the one ending in `unset($params['specialty_ids']);` and its closing `}`), and before `foreach (['first_name', 'last_name'] as $key)`, add:

```php
        // The drawn signature is printed on medical documents. Only a real PNG data
        // URL is stored; '' removes it. Checked before any write.
        if (array_key_exists('signature', $params)) {
            $signature = $params['signature'];
            if (!is_string($signature) || ($signature !== '' && !self::is_png_data_url($signature))) {
                return new \WP_Error(
                    'praktiqu_invalid_signature',
                    'signature must be a data:image/png;base64 URL, or empty to remove it.',
                    ['status' => 400]
                );
            }
        }
```

(c) In `write_profile_meta()`, replace

```php
            $value = $params[$source];
            $basic[$key] = in_array($key, ['qualifications', 'specialties'], true)
                ? array_values(array_map(static fn ($item) => self::sanitize_list_item($item), (array) $value))
                : sanitize_text_field((string) $value);
```

with

```php
            $value = $params[$source];
            if (in_array($key, ['qualifications', 'specialties'], true)) {
                $basic[$key] = array_values(array_map(static fn ($item) => self::sanitize_list_item($item), (array) $value));
            } elseif ($key === 'google_map_url') {
                // sanitize_text_field() strips %-escapes, and map links are full of them.
                $basic[$key] = esc_url_raw((string) $value, ['https']);
            } else {
                $basic[$key] = sanitize_text_field((string) $value);
            }
```

and replace

```php
        if (!empty($params['timezone'])) {
            update_user_meta($user_id, 'timezone', sanitize_text_field((string) $params['timezone']));
        }
```

with

```php
        if (array_key_exists('timezone', $params)) {
            $timezone = sanitize_text_field((string) $params['timezone']);
            if ($timezone !== '') {
                update_user_meta($user_id, 'timezone', $timezone);
            } elseif ($merge) {
                // '' on update clears it; KiviCare then falls back to the site's zone.
                delete_user_meta($user_id, 'timezone');
            }
        }
        if ($merge && array_key_exists('signature', $params)) {
            // Validated in update(); create() never writes a signature.
            $signature = (string) $params['signature'];
            if ($signature !== '') {
                update_user_meta($user_id, 'doctor_signature', $signature);
            } else {
                delete_user_meta($user_id, 'doctor_signature');
            }
        }
```

(d) Add this private static method directly after `sanitize_list_item()`:

```php
    /** A `data:image/png;base64,` URL whose decoded bytes really start like a PNG. */
    private static function is_png_data_url(string $value): bool
    {
        if (strlen($value) > self::SIGNATURE_MAX_LENGTH || !str_starts_with($value, self::SIGNATURE_PREFIX)) {
            return false;
        }
        $bytes = base64_decode(substr($value, strlen(self::SIGNATURE_PREFIX)), true);
        return is_string($bytes) && str_starts_with($bytes, "\x89PNG\r\n\x1a\n");
    }
```

(e) Version. In `praktiqu-endpoint.php`, change `1.11.0` to `1.12.0` on line 6 (`* Version:`) and on line 19 (`define('PRAKTIQU_ENDPOINT_VERSION', …)`). In `readme.txt`, set `Stable tag: 1.12.0` and add above `= 1.11.0 =`:

```
= 1.12.0 =
* PUT /doctors/{id} accepts google_map_url, stored in basic_data as KiviCare's
  Edit Doctor form stores it (https only, via esc_url_raw). '' clears it.
* PUT /doctors/{id} accepts signature: a data:image/png;base64 URL written to
  doctor_signature; '' removes it. Anything else answers 400
  praktiqu_invalid_signature and writes nothing.
* timezone: '' on PUT /doctors/{id} now removes the meta (it was ignored).

```

- [ ] **Step 4: Run every plugin test that needs no DB, and lint.**

```bash
cd Wordpress-Plugin && tar cf - praktiqu-endpoint | docker run --rm -i php:8.4-cli sh -c 'mkdir -p /src && tar xf - -C /src && cd /src/praktiqu-endpoint && for f in includes/*.php *.php; do php -l $f >/dev/null || echo LINT-FAIL $f; done; for t in tests/test-*.php; do case $t in *-db.php) continue;; esac; php $t >/tmp/o 2>&1 || { echo "FAILED: $t"; tail -5 /tmp/o; }; done; echo done'
```

Expected: only `done`.

- [ ] **Step 5: Commit**

```bash
git add Wordpress-Plugin/praktiqu-endpoint
git commit -m "feat(plugin): 1.12.0 — google_map_url, tanda tangan, dan zona waktu bisa dikosongkan

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 2: BE read: profile fields, clinic names, `signature` for super admin or self only

**Files:**
- Modify: `src/repositories/wp/doctors.repo.ts`:
  - new type and helper above `WpDoctor`;
  - two `WpDoctor` fields;
  - the `toDoctor` mapper;
  - new `findDoctorSignature` after `findDoctorById`.
- Modify: `src/services/professional/professional.service.ts` (imports, `ProfessionalDetail`, `getProfessional`)
- Modify: `src/app/api/v1/professionals/[id]/route.ts` (GET)
- Modify: `tests/helpers/id-blocks.ts`, `tests/unit/professional-profile-update.test.ts` (mocks only)
- Test (new):
  - `tests/unit/qualification-items.test.ts`
  - `tests/unit/professional-detail-route.test.ts`
  - `tests/repositories/wp-doctor-signature.repo.test.ts`

**Interfaces:**
- Consumes: `listClinicNames(): Promise<Array<{ id: number; name: string | null }>>` from `@/repositories/wp/clinics.repo` (exists).
- Produces:
  - `export type QualificationItem = { degree: string; university: string; year: number | null }`
  - `export function qualificationItemsOf(value: unknown): QualificationItem[]`
  - `WpDoctor.googleMapUrl: string | null`, `WpDoctor.qualificationItems: QualificationItem[]`
  - `export async function findDoctorSignature(id: bigint): Promise<string | null>`
  - `getProfessional(id: number, opts?: { withSignature?: boolean }): Promise<ProfessionalDetail | null>`
  - `ProfessionalDetail` gains `clinics: Array<{id: number; name: string}>`, `firstName`, `lastName`, `gender`, `dateOfBirth`, `address`, `city`, `country`, `postalCode`, `googleMapUrl` (all `string | null`), `qualificationItems: QualificationItem[]` and `signature?: string | null`. `signature` is present only when `withSignature`.
  - `GET /api/v1/professionals/{id}` carries all of the above. `signature` is a key only for SUPER_ADMIN or `scope.isSelf`.

- [ ] **Step 1: Write the failing tests.**

`tests/unit/qualification-items.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { qualificationItemsOf } from '@/repositories/wp/doctors.repo';

describe('qualificationItemsOf', () => {
  it('reads KiviCare rows {degree, university, year, file}', () => {
    expect(qualificationItemsOf([{ degree: 'S2 Profesi', university: 'UI', year: '2006', file: '' }])).toEqual([
      { degree: 'S2 Profesi', university: 'UI', year: 2006 },
    ]);
  });

  it('keeps a bare string from older writes as the degree', () => {
    expect(qualificationItemsOf(['S1 Psikologi'])).toEqual([{ degree: 'S1 Psikologi', university: '', year: null }]);
  });

  it('drops rows without a degree; a missing or non-numeric year is null', () => {
    expect(qualificationItemsOf([{ university: 'UI' }, { degree: 'S3', year: '' }, { degree: 'S2', year: 'dua ribu' }, null])).toEqual([
      { degree: 'S3', university: '', year: null },
      { degree: 'S2', university: '', year: null },
    ]);
  });

  it("treats KiviCare's empty string as none", () => {
    expect(qualificationItemsOf('')).toEqual([]);
  });
});
```

`tests/unit/professional-detail-route.test.ts`:

```ts
/**
 * GET /api/v1/professionals/{id}: the KiviCare profile fields the modal edits, clinic
 * names, and the signature — which only a SUPER_ADMIN or the professional themselves
 * may read, because it is printed on medical documents.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const auth = vi.hoisted(() => ({ actor: { id: 'a1', role: 'PROFESSIONAL', practiceId: null } as { id: string; role: string; practiceId: null } }));
const scope = vi.hoisted(() => ({ value: { isSelf: true, sharesClinic: false } as null | { isSelf: boolean; sharesClinic: boolean } }));
const findDoctorById = vi.hoisted(() => vi.fn());
const findDoctorSignature = vi.hoisted(() => vi.fn());

vi.mock('@/lib/auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth')>()),
  withAuth: (h: any) => (req: any, ctx?: any) => h(req, { actor: auth.actor, params: ctx?.params ?? {} }),
}));
vi.mock('@/services/professional/route-scope', async (orig) => ({
  ...(await orig<typeof import('@/services/professional/route-scope')>()),
  scopeFor: vi.fn(async () => (scope.value ? { kc: {}, ...scope.value } : null)),
}));
vi.mock('@/repositories/wp/doctors.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/doctors.repo')>()),
  findDoctorById,
  findDoctorSignature,
  listDoctorClinicIds: vi.fn(async () => [46n, 47n]),
}));
vi.mock('@/repositories/wp/doctor-photos.repo', () => ({ findDoctorPhotoUrl: vi.fn(async () => null), findDoctorPhotoUrls: vi.fn() }));
vi.mock('@/repositories/wp/clinics.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/clinics.repo')>()),
  listClinicNames: vi.fn(async () => [{ id: 46, name: 'Klinik Sehat' }, { id: 47, name: null }, { id: 48, name: 'Lain' }]),
}));

const { GET } = await import('@/app/api/v1/professionals/[id]/route');

const SIGNATURE = 'data:image/png;base64,iVBORw0KGgo=';
const doctor = {
  id: 1070n, email: 'g@contoh.id', firstName: 'Gisella', lastName: 'Tani', displayName: 'Gisella Tani',
  registeredAt: new Date('2026-12-14T00:00:00Z'), description: 'Bio', timezone: 'Asia/Jakarta',
  professionalType: 'PSIKOLOG_KLINIS', registrationNumber: null, status: 'ACTIVE',
  mobileNumber: '+62 81514736123', gender: 'female', dateOfBirth: '1990-05-01', address: 'Jl. Merdeka 1',
  city: 'Bandung', country: 'Indonesia', postalCode: '40111', googleMapUrl: 'https://maps.app.goo.gl/x',
  qualifications: ['S2 Profesi'], qualificationItems: [{ degree: 'S2 Profesi', university: 'UI', year: 2006 }],
  specialties: ['Psikolog'], specialtyItems: [{ id: 27, label: 'Psikolog' }], yearsOfExperience: '10',
};

async function get() {
  const res = await GET(new NextRequest('http://x/api/v1/professionals/1070'), { params: { id: '1070' } });
  return { status: res.status, body: await res.json() };
}

beforeEach(() => {
  vi.clearAllMocks();
  auth.actor = { id: 'a1', role: 'PROFESSIONAL', practiceId: null };
  scope.value = { isSelf: true, sharesClinic: false };
  findDoctorById.mockResolvedValue(doctor);
  findDoctorSignature.mockResolvedValue(SIGNATURE);
});

describe('GET /professionals/{id} — profile fields', () => {
  it('returns every field the profile modal edits, with clinic names', async () => {
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body).toMatchObject({
      firstName: 'Gisella', lastName: 'Tani', gender: 'female', dateOfBirth: '1990-05-01',
      address: 'Jl. Merdeka 1', city: 'Bandung', country: 'Indonesia', postalCode: '40111',
      googleMapUrl: 'https://maps.app.goo.gl/x', yearsOfExperience: '10', timezone: 'Asia/Jakarta',
      contactNumber: '+62 81514736123',
      qualificationItems: [{ degree: 'S2 Profesi', university: 'UI', year: 2006 }],
      clinicIds: [46, 47],
      clinics: [{ id: 46, name: 'Klinik Sehat' }, { id: 47, name: 'Klinik 47' }],
    });
  });
});

describe('GET /professionals/{id} — signature', () => {
  it('the professional themselves gets it', async () => {
    expect((await get()).body.signature).toBe(SIGNATURE);
  });

  it('a super admin gets it', async () => {
    auth.actor = { id: 's', role: 'SUPER_ADMIN', practiceId: null };
    scope.value = { isSelf: false, sharesClinic: false };
    expect((await get()).body.signature).toBe(SIGNATURE);
  });

  it('is null, not absent, for an allowed reader when none is stored', async () => {
    findDoctorSignature.mockResolvedValue(null);
    const { body } = await get();
    expect('signature' in body).toBe(true);
    expect(body.signature).toBeNull();
  });

  it.each(['CLINIC_ADMIN', 'RECEPTIONIST'])('a %s sharing the clinic gets no signature key, and it is never read', async (role) => {
    auth.actor = { id: 'c', role, practiceId: null };
    scope.value = { isSelf: false, sharesClinic: true };
    const { status, body } = await get();
    expect(status).toBe(200);
    expect('signature' in body).toBe(false);
    expect(findDoctorSignature).not.toHaveBeenCalled();
  });
});
```

`tests/repositories/wp-doctor-signature.repo.test.ts`:

```ts
/**
 * findDoctorSignature against the real test DB. wp_usermeta has no unique key and a
 * re-save can leave two rows, so the newest wins; a blank value reads as null.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { assertTestDb } from '../billing/fixtures';
import { idBlock } from '../helpers/id-blocks';
import { findDoctorSignature } from '@/repositories/wp/doctors.repo';

const { BASE, END } = idBlock('repositories/wp-doctor-signature.repo.test.ts');
const SIGNED = BASE + 1;
const BLANK = BASE + 2;
const NONE = BASE + 3;

async function wipe() {
  await prisma.$executeRawUnsafe(`DELETE FROM wp_usermeta WHERE user_id >= ? AND user_id < ?`, BASE, END);
}

beforeAll(async () => {
  assertTestDb();
  await wipe();
  await prisma.$executeRawUnsafe(
    `INSERT INTO wp_usermeta (user_id, meta_key, meta_value) VALUES
       (?, 'doctor_signature', 'data:image/png;base64,TUFOQQ=='),
       (?, 'doctor_signature', 'data:image/png;base64,QkFSVQ=='),
       (?, 'doctor_signature', '')`,
    SIGNED, SIGNED, BLANK,
  );
});

afterAll(wipe);

describe('findDoctorSignature', () => {
  it('reads the newest row', async () => {
    expect(await findDoctorSignature(BigInt(SIGNED))).toBe('data:image/png;base64,QkFSVQ==');
  });

  it('blank or missing is null', async () => {
    expect(await findDoctorSignature(BigInt(BLANK))).toBeNull();
    expect(await findDoctorSignature(BigInt(NONE))).toBeNull();
  });
});
```

Register the block in `tests/helpers/id-blocks.ts`, directly after the `9_450_000` row:

```ts
  [9_460_000, 'repositories/wp-doctor-signature.repo.test.ts', 'wp_usermeta (by user_id)'],
```

Keep the existing `getProfessional` test in `tests/unit/professional-profile-update.test.ts` working, because `getProfessional` now reads clinic names:
- After `const findDoctorPhotoUrl = vi.fn();`, add `const listClinicNames = vi.fn();`.
- After the `vi.mock('@/repositories/wp/doctor-photos.repo', …)` line, add `vi.mock('@/repositories/wp/clinics.repo', () => ({ listClinicNames }));`.
- In the `doctor` fixture, after `postalCode: null,`, add `googleMapUrl: null, qualificationItems: [],`.
- In `beforeEach`, add `listClinicNames.mockResolvedValue([{ id: 46, name: 'Klinik Sehat' }]);`.
- In the `getProfessional` test, change the expectation to:

```ts
    expect(p).toMatchObject({ photoUrl: 'https://wp.test/u/f.jpg', specialtyItems: [{ id: 27, label: 'Psikolog' }], clinicIds: [46], clinics: [{ id: 46, name: 'Klinik Sehat' }] });
    expect('signature' in p!).toBe(false);
```

- [ ] **Step 2: Run them and see them fail.**

`npx vitest run tests/unit/qualification-items.test.ts tests/unit/professional-detail-route.test.ts tests/repositories/wp-doctor-signature.repo.test.ts tests/unit/professional-profile-update.test.ts`

Expected: FAIL with `qualificationItemsOf is not a function`, `findDoctorSignature is not a function`, and missing `clinics`/`firstName`/`signature`.

- [ ] **Step 3: Implement.**

`src/repositories/wp/doctors.repo.ts`. Add above `export type WpDoctor`:

```ts
/** A qualification as KiviCare stores it (`{degree, university, year, file}`), or a bare degree from older writes. */
export type QualificationItem = { degree: string; university: string; year: number | null };

export function qualificationItemsOf(value: unknown): QualificationItem[] {
  if (!Array.isArray(value)) return [];
  const out: QualificationItem[] = [];
  for (const entry of value) {
    if (entry !== null && typeof entry === 'object') {
      const o = entry as Record<string, unknown>;
      const degree = str(o.degree);
      if (degree === null) continue;
      const year = Number(str(o.year));
      out.push({ degree, university: str(o.university) ?? '', year: Number.isInteger(year) && year > 0 ? year : null });
    } else {
      const degree = str(entry);
      if (degree !== null) out.push({ degree, university: '', year: null });
    }
  }
  return out;
}
```

In `WpDoctor`, after `postalCode: string | null;` add:

```ts
  googleMapUrl: string | null;
```

and after `qualifications: string[];` add:

```ts
  qualificationItems: QualificationItem[];
```

In `toDoctor`, after `postalCode: str(basic.postal_code),` add `googleMapUrl: str(basic.google_map_url),`. After `qualifications: strArray(basic.qualifications),` add `qualificationItems: qualificationItemsOf(basic.qualifications),`.

After `findDoctorById`, add:

```ts
/**
 * The doctor's drawn signature (`doctor_signature`, a PNG data URL), or null.
 *
 * Kept out of META_KEYS on purpose: it is printed on medical documents, so only a
 * caller that has checked who is asking may read it. The newest row wins.
 */
export async function findDoctorSignature(id: bigint): Promise<string | null> {
  const rows = await prisma.$queryRawUnsafe<Array<{ meta_value: string | null }>>(
    `SELECT meta_value FROM wp_usermeta
      WHERE user_id = ? AND meta_key = 'doctor_signature'
      ORDER BY umeta_id DESC
      LIMIT 1`,
    id,
  );
  return str(rows[0]?.meta_value);
}
```

`src/services/professional/professional.service.ts`:
- In the `@/repositories/wp/doctors.repo` import, add `findDoctorSignature,` after `findDoctorById,` and `type QualificationItem,` after `type ProfessionalType,`.
- After `import { findDoctorPhotoUrl } from '@/repositories/wp/doctor-photos.repo';`, add:

```ts
import { listClinicNames } from '@/repositories/wp/clinics.repo';
```

- Replace the `ProfessionalDetail` interface with:

```ts
/** The single-professional read: everything in `Professional`, plus clinic membership. */
export interface ProfessionalDetail extends Professional {
  /**
   * Clinics the professional is mapped to (`wp_kc_doctor_clinic_mappings`), lowest first.
   * POST /professionals answers only `{ id }`, so this is how a caller confirms which
   * clinic a newly created professional actually landed in.
   */
  clinicIds: number[];
  /** The same clinics with their names, for the profile form's chips. */
  clinics: Array<{ id: number; name: string }>;
  /** Public URL of the profile photo, or null. */
  photoUrl: string | null;
  /** Specialties with their KiviCare ids (null for a label-only legacy entry). */
  specialtyItems: SpecialtyItem[];
  // The rest of KiviCare's Edit Doctor form (spec 2026-12-16).
  firstName: string | null;
  lastName: string | null;
  gender: string | null;
  dateOfBirth: string | null;
  address: string | null;
  city: string | null;
  country: string | null;
  postalCode: string | null;
  googleMapUrl: string | null;
  qualificationItems: QualificationItem[];
  /**
   * `doctor_signature` (a PNG data URL, or null). Present only when the caller asked
   * for it: the route does so for a SUPER_ADMIN or the professional themselves.
   */
  signature?: string | null;
}
```

- Replace `getProfessional` with:

```ts
export async function getProfessional(
  id: number,
  opts: { withSignature?: boolean } = {},
): Promise<ProfessionalDetail | null> {
  const doctor = await findDoctorById(BigInt(id));
  if (!doctor) return null;

  const [clinicIds, photoUrl, clinicNames, signature] = await Promise.all([
    listDoctorClinicIds(doctor.id),
    findDoctorPhotoUrl(doctor.id),
    listClinicNames(),
    opts.withSignature ? findDoctorSignature(doctor.id) : Promise.resolve(null),
  ]);
  const names = new Map(clinicNames.map((c) => [c.id, c.name]));
  const ids = clinicIds.map(Number);

  return {
    ...toProfessional(doctor),
    clinicIds: ids,
    clinics: ids.map((cid) => ({ id: cid, name: names.get(cid) || `Klinik ${cid}` })),
    photoUrl,
    specialtyItems: doctor.specialtyItems ?? [],
    firstName: doctor.firstName,
    lastName: doctor.lastName,
    gender: doctor.gender,
    dateOfBirth: doctor.dateOfBirth,
    address: doctor.address,
    city: doctor.city,
    country: doctor.country,
    postalCode: doctor.postalCode,
    googleMapUrl: doctor.googleMapUrl ?? null,
    qualificationItems: doctor.qualificationItems ?? [],
    // Printed on medical documents: only for callers that checked the actor.
    ...(opts.withSignature ? { signature } : {}),
  };
}
```

`src/app/api/v1/professionals/[id]/route.ts`: in GET, replace `return NextResponse.json(await getProfessional(id));` with:

```ts
  // The signature lands on medical documents: a clinic admin who may view the profile
  // does not receive it (spec 2026-12-16 §4).
  const withSignature = actor.role === 'SUPER_ADMIN' || scope.isSelf;
  return NextResponse.json(await getProfessional(id, { withSignature }));
```

- [ ] **Step 4: Run the new tests and their neighbours.**
  - `npx vitest run tests/unit/qualification-items.test.ts tests/unit/professional-detail-route.test.ts tests/repositories/wp-doctor-signature.repo.test.ts tests/unit/professional-profile-update.test.ts tests/unit/test-id-blocks.test.ts tests/integration/professional/professional-detail-clinics.test.ts tests/repositories/wp-doctors.repo.test.ts tests/unit/specialty-items.test.ts`: all PASS.
  - `npx tsc --noEmit -p .`: 0 errors. If a test builds a typed `WpDoctor` literal and tsc complains, add `googleMapUrl: null, qualificationItems: []` to it.

- [ ] **Step 5: Commit**

```bash
git add src/repositories/wp/doctors.repo.ts src/services/professional/professional.service.ts "src/app/api/v1/professionals/[id]/route.ts" tests/helpers/id-blocks.ts tests/unit/qualification-items.test.ts tests/unit/professional-detail-route.test.ts tests/repositories/wp-doctor-signature.repo.test.ts tests/unit/professional-profile-update.test.ts
git commit -m "feat(profesional): GET membawa seluruh kolom profil KiviCare; tanda tangan hanya untuk super admin atau diri sendiri

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 3: BE PATCH: every new field validated, `SELF_EDITABLE`, renames that would take a clinic link refused

**Files:**
- Modify: `src/services/professional/validation.ts`. Replace `contactNumberSchema` and add the schemas below.
- Create: `src/services/professional/profile-fields.ts`, `src/services/professional/name-slug.ts`
- Modify: `src/repositories/wp/doctors.write.ts` (types, `toRequestBody` map)
- Modify: `src/services/professional/professional.service.ts` (imports, `SELF_EDITABLE`, `updateProfessional`)
- Modify: `src/app/api/v1/professionals/[id]/route.ts` (one comment)
- Test: `tests/unit/profile-fields.test.ts` (new), `tests/unit/professional-profile-update.test.ts` (rewrite)

**Interfaces:**
- Consumes: `listClinicNames` (exists), `slugifyName` from `@/lib/public/professional-slug` (exists), `WpDoctor` (Task 2).
- Produces:
  - `parseProfileFields(input: Record<string, unknown>, current: { timezone: string | null }): { payload: UpdateDoctorInput; errors: Record<string, string[]> }`.
  - `findClinicClashForRename(existing: Pick<WpDoctor,'firstName'|'lastName'|'displayName'|'email'>, next: { firstName?: string; lastName?: string }): Promise<{ id: number; name: string } | null>`.
  - `export type QualificationRow = { degree: string; university: string; year: string; file: string }`.
  - `UpdateDoctorInput` gains `googleMapUrl?: string; signature?: string`, sent as `google_map_url` / `signature`.
  - `emailSchema`, and the new `contactNumberSchema` (`^\+[1-9][0-9]{0,3} [1-9][0-9]{5,14}$` or `''`).
  - PATCH `/api/v1/professionals/{id}`:
    - accepts `firstName, lastName, gender, dateOfBirth, yearsOfExperience, address, city, country, postalCode, googleMapUrl, timezone, signature, qualifications`;
    - reports all field errors together as 422 `fields`, keyed like `qualifications.0.degree`;
    - answers 422 `fields.firstName` "Nama ini sama dengan link klinik …";
    - on self-edit, refuses `email`/`clinicId`/`status`/`registrationNumber`/`professionalType`/`fullName` with 403.

- [ ] **Step 1: Write the failing tests.**

`tests/unit/profile-fields.test.ts`:

```ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseProfileFields } from '@/services/professional/profile-fields';

const PNG = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString('base64');
const none = { timezone: null };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-16T05:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

function ok(input: Record<string, unknown>) {
  const r = parseProfileFields(input, none);
  expect(r.errors).toEqual({});
  return r.payload;
}
const bad = (input: Record<string, unknown>) => parseProfileFields(input, none).errors;

describe('parseProfileFields', () => {
  it('leaves absent fields absent', () => {
    expect(ok({ biography: 'not mine', specialtyIds: [1] })).toEqual({});
  });

  it('names: firstName 1–60 and required when sent, lastName 0–120, both trimmed', () => {
    expect(ok({ firstName: ' Gisella ', lastName: '' })).toEqual({ firstName: 'Gisella', lastName: '' });
    expect(ok({ firstName: 'x'.repeat(60), lastName: 'y'.repeat(120) })).toEqual({ firstName: 'x'.repeat(60), lastName: 'y'.repeat(120) });
    expect(bad({ firstName: '  ' })).toHaveProperty('firstName');
    expect(bad({ firstName: 'x'.repeat(61) })).toHaveProperty('firstName');
    expect(bad({ lastName: 'y'.repeat(121) })).toHaveProperty('lastName');
  });

  it('gender is male, female or other', () => {
    for (const g of ['male', 'female', 'other']) expect(ok({ gender: g })).toEqual({ gender: g });
    expect(bad({ gender: 'Male' })).toHaveProperty('gender');
    expect(bad({ gender: '' })).toHaveProperty('gender');
  });

  it('dateOfBirth: a real date from 1900-01-01 up to yesterday; empty clears', () => {
    expect(ok({ dateOfBirth: '1900-01-01' })).toEqual({ dateOfBirth: '1900-01-01' });
    expect(ok({ dateOfBirth: '2026-12-15' })).toEqual({ dateOfBirth: '2026-12-15' });
    expect(ok({ dateOfBirth: '' })).toEqual({ dateOfBirth: '' });
    for (const v of ['1899-12-31', '2026-12-16', '2027-01-01', '2026-02-30', '16-12-1990', '1990/05/01']) {
      expect(bad({ dateOfBirth: v }), v).toHaveProperty('dateOfBirth');
    }
  });

  it('yearsOfExperience: integer 0–70, null clears; sent to the plugin as text', () => {
    expect(ok({ yearsOfExperience: 0 })).toEqual({ yearsOfExperience: '0' });
    expect(ok({ yearsOfExperience: 70 })).toEqual({ yearsOfExperience: '70' });
    expect(ok({ yearsOfExperience: null })).toEqual({ yearsOfExperience: '' });
    for (const v of [-1, 71, 2.5, '10']) expect(bad({ yearsOfExperience: v }), String(v)).toHaveProperty('yearsOfExperience');
  });

  it('address fields: 255/100/100/20, empty clears', () => {
    expect(ok({ address: 'a'.repeat(255), city: 'b'.repeat(100), country: 'c'.repeat(100), postalCode: '1'.repeat(20) }))
      .toEqual({ address: 'a'.repeat(255), city: 'b'.repeat(100), country: 'c'.repeat(100), postalCode: '1'.repeat(20) });
    expect(ok({ address: '', city: '', country: '', postalCode: '' })).toEqual({ address: '', city: '', country: '', postalCode: '' });
    expect(Object.keys(bad({ address: 'a'.repeat(256), city: 'b'.repeat(101), country: 'c'.repeat(101), postalCode: '1'.repeat(21) })).sort())
      .toEqual(['address', 'city', 'country', 'postalCode']);
  });

  it('googleMapUrl: https only, at most 500, empty clears', () => {
    const long = 'https://maps.google.com/?q=' + 'a'.repeat(500 - 27);
    expect(long.length).toBe(500);
    expect(ok({ googleMapUrl: 'https://maps.app.goo.gl/abc' })).toEqual({ googleMapUrl: 'https://maps.app.goo.gl/abc' });
    expect(ok({ googleMapUrl: long })).toEqual({ googleMapUrl: long });
    expect(ok({ googleMapUrl: '' })).toEqual({ googleMapUrl: '' });
    for (const v of ['http://maps.google.com', 'javascript:alert(1)', 'maps.google.com', long + 'a']) {
      expect(bad({ googleMapUrl: v }), v).toHaveProperty('googleMapUrl');
    }
  });

  it('timezone: a known IANA name, empty clears, the stored one always passes', () => {
    expect(ok({ timezone: 'Asia/Jakarta' })).toEqual({ timezone: 'Asia/Jakarta' });
    expect(ok({ timezone: '' })).toEqual({ timezone: '' });
    expect(bad({ timezone: 'Mars/Olympus' })).toHaveProperty('timezone');
    expect(parseProfileFields({ timezone: 'Legacy/Zone' }, { timezone: 'Legacy/Zone' })).toEqual({ payload: { timezone: 'Legacy/Zone' }, errors: {} });
  });

  it('signature: a real PNG data URL up to 200 KB; empty clears', () => {
    const big = 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(160 * 1024)]).toString('base64');
    expect(big.length).toBeGreaterThan(200 * 1024);
    expect(ok({ signature: PNG })).toEqual({ signature: PNG });
    expect(ok({ signature: '' })).toEqual({ signature: '' });
    for (const v of [
      'data:image/jpeg;base64,/9j/4AAQ',
      'data:image/png;base64,@@@@',
      'data:image/png;base64,' + Buffer.from('hello world!').toString('base64'),
      'tanda tangan',
      big,
    ]) {
      expect(bad({ signature: v }), v.slice(0, 30)).toHaveProperty('signature');
    }
  });

  it('qualifications: up to 10 rows, degree required, year 1950–next year, sent with file ""', () => {
    expect(ok({ qualifications: [{ degree: ' S2 Profesi ', university: 'UI', year: 2006 }, { degree: 'S1' }] })).toEqual({
      qualifications: [
        { degree: 'S2 Profesi', university: 'UI', year: '2006', file: '' },
        { degree: 'S1', university: '', year: '', file: '' },
      ],
    });
    expect(ok({ qualifications: [{ degree: 'S3', year: 2027 }] })).toEqual({ qualifications: [{ degree: 'S3', university: '', year: '2027', file: '' }] });
    expect(ok({ qualifications: [] })).toEqual({ qualifications: [] });
    expect(bad({ qualifications: [{ degree: '' }] })).toHaveProperty(['qualifications.0.degree']);
    expect(bad({ qualifications: [{ degree: 'S1', year: 1949 }] })).toHaveProperty(['qualifications.0.year']);
    expect(bad({ qualifications: [{ degree: 'S1', year: 2028 }] })).toHaveProperty(['qualifications.0.year']);
    expect(bad({ qualifications: [{ degree: 'S1', university: 'u'.repeat(161) }] })).toHaveProperty(['qualifications.0.university']);
    expect(bad({ qualifications: Array.from({ length: 11 }, () => ({ degree: 'S1' })) })).toHaveProperty('qualifications');
    expect(bad({ qualifications: 'S1' })).toHaveProperty('qualifications');
  });

  it('contactNumber: "+code number" without a leading 0, or empty', () => {
    expect(ok({ contactNumber: ' +62 81514736123 ' })).toEqual({ contactNumber: '+62 81514736123' });
    expect(ok({ contactNumber: '+971 501234567' })).toEqual({ contactNumber: '+971 501234567' });
    expect(ok({ contactNumber: '' })).toEqual({ contactNumber: '' });
    expect(ok({ contactNumber: null })).toEqual({ contactNumber: '' });
    for (const v of ['081514736123', '+62 081514736123', '+62 812-3456-7890', '+0 8151473612', '+62 81234', '+62 8123456789012345', '+12345 812345678', '62 81514736123']) {
      expect(bad({ contactNumber: v }), v).toHaveProperty('contactNumber');
    }
  });

  it('reports every bad field at once', () => {
    expect(Object.keys(bad({ firstName: '', gender: 'x', googleMapUrl: 'http://a' })).sort()).toEqual(['firstName', 'gender', 'googleMapUrl']);
  });
});
```

Replace `tests/unit/professional-profile-update.test.ts` entirely with:

```ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const updateDoctor = vi.fn();
const findDoctorById = vi.fn();
const findDoctorSignature = vi.fn();
const listSpecializations = vi.fn();
const findDoctorPhotoUrl = vi.fn();
const listClinicNames = vi.fn();
const queryRawUnsafe = vi.fn();

vi.mock('@/repositories/wp/doctors.write', () => ({ createDoctor: vi.fn(), updateDoctor }));
vi.mock('@/repositories/wp/doctors.repo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repositories/wp/doctors.repo')>()),
  findDoctorById,
  findDoctorSignature,
  listDoctorClinicIds: vi.fn(async () => [46n]),
}));
vi.mock('@/repositories/wp/static-data.repo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repositories/wp/static-data.repo')>()),
  listSpecializations,
}));
vi.mock('@/repositories/wp/doctor-photos.repo', () => ({ findDoctorPhotoUrl, findDoctorPhotoUrls: vi.fn() }));
vi.mock('@/repositories/wp/clinics.repo', () => ({ listClinicNames }));
vi.mock('@/lib/db', () => ({ prisma: { $queryRawUnsafe: queryRawUnsafe } }));
vi.mock('@/lib/audit', () => ({ professionalAudit: vi.fn(async () => undefined), statusChangeAudit: vi.fn(async () => undefined) }));

const { updateProfessional, getProfessional } = await import('@/services/professional/professional.service');

const PNG = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString('base64');

const doctor = {
  id: 1070n, email: 'g@contoh.id', firstName: 'Gisella', lastName: 'Tani', displayName: 'Gisella',
  registeredAt: new Date('2026-12-14T00:00:00Z'), description: 'Bio', timezone: null,
  professionalType: 'PSIKOLOG_KLINIS', registrationNumber: null, status: 'ACTIVE',
  mobileNumber: '+62 811', gender: null, dateOfBirth: null, address: null, city: null, country: null,
  postalCode: null, googleMapUrl: null, qualifications: [], qualificationItems: [], specialties: ['Psikolog'],
  specialtyItems: [{ id: 27, label: 'Psikolog' }], yearsOfExperience: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  findDoctorById.mockResolvedValue(doctor);
  findDoctorSignature.mockResolvedValue(PNG);
  updateDoctor.mockResolvedValue({ id: 1070 });
  findDoctorPhotoUrl.mockResolvedValue('https://wp.test/u/f.jpg');
  queryRawUnsafe.mockResolvedValue([]);
  listSpecializations.mockResolvedValue([
    { id: 27n, label: 'Psikolog', isActive: true },
    { id: 30n, label: 'Psikoterapis', isActive: true },
  ]);
  listClinicNames.mockResolvedValue([
    { id: 46, name: 'Klinik Sehat Jiwa' },
    { id: 47, name: 'Gisella Tani' }, // already this professional's own slug
    { id: 48, name: 'Gisella Pratiwi' },
  ]);
});

describe('updateProfessional — profile fields', () => {
  it('forwards specialtyIds (deduplicated), a trimmed contactNumber and the biography, self-edit allowed', async () => {
    await updateProfessional(1070, { specialtyIds: [30, 27, 30], contactNumber: ' +62 81234567890 ', biography: 'Baris 1\n\nBaris 2' }, 'actor', true);
    expect(updateDoctor).toHaveBeenCalledWith(1070, {
      description: 'Baris 1\n\nBaris 2',
      contactNumber: '+62 81234567890',
      specialtyIds: [30, 27],
    });
  });

  it('empty contactNumber clears it', async () => {
    await updateProfessional(1070, { contactNumber: '' }, 'actor', true);
    expect(updateDoctor).toHaveBeenCalledWith(1070, { contactNumber: '' });
  });

  it.each([['abc'], ['123'], ['081234567890'], ['+62 081234567890'], ['+62 812-3456-7890'], ['08x2']])('rejects contactNumber %j', async (bad) => {
    await expect(updateProfessional(1070, { contactNumber: bad }, 'actor', true)).rejects.toMatchObject({
      _tag: 'validation', errors: { contactNumber: [expect.any(String)] },
    });
    expect(updateDoctor).not.toHaveBeenCalled();
  });

  it('forwards every KiviCare field a professional may edit on their own profile', async () => {
    await updateProfessional(1070, {
      firstName: ' Gisella ', lastName: 'Tani Pratiwi', gender: 'female', dateOfBirth: '1990-05-01',
      yearsOfExperience: 10, address: 'Jl. Merdeka 1', city: 'Bandung', country: 'Indonesia', postalCode: '40111',
      googleMapUrl: 'https://maps.app.goo.gl/x', timezone: 'Asia/Jakarta', signature: PNG,
      qualifications: [{ degree: 'S2 Profesi', university: 'UI', year: 2006 }],
    }, 'actor', true);
    expect(updateDoctor).toHaveBeenCalledWith(1070, {
      firstName: 'Gisella', lastName: 'Tani Pratiwi', gender: 'female', dateOfBirth: '1990-05-01',
      yearsOfExperience: '10', address: 'Jl. Merdeka 1', city: 'Bandung', country: 'Indonesia', postalCode: '40111',
      googleMapUrl: 'https://maps.app.goo.gl/x', timezone: 'Asia/Jakarta', signature: PNG,
      qualifications: [{ degree: 'S2 Profesi', university: 'UI', year: '2006', file: '' }],
    });
  });

  it('clears with empty values', async () => {
    await updateProfessional(1070, { dateOfBirth: '', yearsOfExperience: null, googleMapUrl: '', timezone: '', signature: '', qualifications: [] }, 'actor', true);
    expect(updateDoctor).toHaveBeenCalledWith(1070, { dateOfBirth: '', yearsOfExperience: '', googleMapUrl: '', timezone: '', signature: '', qualifications: [] });
  });

  it.each(['email', 'clinicId', 'status', 'registrationNumber', 'professionalType', 'fullName'])('self-edit refuses %s', async (field) => {
    await expect(updateProfessional(1070, { [field]: 'x' }, 'actor', true)).rejects.toMatchObject({ _tag: 'forbidden' });
    expect(updateDoctor).not.toHaveBeenCalled();
  });

  it('collects every field error in one answer', async () => {
    await expect(updateProfessional(1070, { biography: 'x'.repeat(2001), gender: 'pria', googleMapUrl: 'http://a', specialtyIds: [99] }, 'actor', true))
      .rejects.toMatchObject({
        _tag: 'validation',
        errors: {
          biography: [expect.any(String)],
          gender: [expect.any(String)],
          googleMapUrl: [expect.any(String)],
          specialtyIds: [expect.stringContaining('99')],
        },
      });
    expect(updateDoctor).not.toHaveBeenCalled();
  });

  it('rejects an unknown or inactive specialty id without writing', async () => {
    await expect(updateProfessional(1070, { specialtyIds: [27, 99] }, 'actor', true)).rejects.toMatchObject({
      _tag: 'validation', errors: { specialtyIds: [expect.stringContaining('99')] },
    });
    expect(updateDoctor).not.toHaveBeenCalled();
  });

  it('rejects more than 20 specialties and non-integers', async () => {
    await expect(updateProfessional(1070, { specialtyIds: Array.from({ length: 21 }, (_, i) => i + 1) }, 'a', true))
      .rejects.toMatchObject({ _tag: 'validation' });
    await expect(updateProfessional(1070, { specialtyIds: ['x'] }, 'a', true)).rejects.toMatchObject({ _tag: 'validation' });
  });

  it('[] clears specialties', async () => {
    await updateProfessional(1070, { specialtyIds: [] }, 'actor', true);
    expect(updateDoctor).toHaveBeenCalledWith(1070, { specialtyIds: [] });
  });

  it('rejects an unknown timezone but keeps the stored one', async () => {
    await expect(updateProfessional(1070, { timezone: 'Mars/Olympus' }, 'a', true)).rejects.toMatchObject({ errors: { timezone: [expect.any(String)] } });
    findDoctorById.mockResolvedValue({ ...doctor, timezone: 'Legacy/Zone' });
    await updateProfessional(1070, { timezone: 'Legacy/Zone' }, 'a', true);
    expect(updateDoctor).toHaveBeenCalledWith(1070, { timezone: 'Legacy/Zone' });
  });
});

describe('updateProfessional — email (super admin)', () => {
  it('trims and forwards a valid, unused email', async () => {
    await updateProfessional(1070, { email: ' baru@contoh.id ' }, 'super');
    expect(updateDoctor).toHaveBeenCalledWith(1070, { email: 'baru@contoh.id' });
  });

  it('rejects a malformed email', async () => {
    await expect(updateProfessional(1070, { email: 'bukan-email' }, 'super')).rejects.toMatchObject({
      _tag: 'validation', errors: { email: [expect.any(String)] },
    });
  });

  it('rejects an email another user holds', async () => {
    queryRawUnsafe.mockResolvedValue([{ ID: 999 }]);
    await expect(updateProfessional(1070, { email: 'dipakai@contoh.id' }, 'super')).rejects.toMatchObject({
      _tag: 'validation', errors: { email: [expect.any(String)] },
    });
    expect(updateDoctor).not.toHaveBeenCalled();
  });
});

describe('updateProfessional — a rename must not take a clinic link', () => {
  it("refuses a name whose slug is a clinic's", async () => {
    await expect(updateProfessional(1070, { firstName: 'Klinik', lastName: 'Sehat Jiwa' }, 'a', true)).rejects.toMatchObject({
      _tag: 'validation', errors: { firstName: [expect.stringContaining('Klinik Sehat Jiwa')] },
    });
    expect(updateDoctor).not.toHaveBeenCalled();
  });

  it('compares slugs, not spelling', async () => {
    await expect(updateProfessional(1070, { firstName: 'KLINIK', lastName: 'sehat-jiwa!' }, 'a', true)).rejects.toMatchObject({ _tag: 'validation' });
  });

  it('catches a clash made by the last name alone', async () => {
    await expect(updateProfessional(1070, { lastName: 'Pratiwi' }, 'a', true)).rejects.toMatchObject({
      errors: { firstName: [expect.stringContaining('Gisella Pratiwi')] },
    });
  });

  it('lets an unchanged name through even when it already matches a clinic', async () => {
    await updateProfessional(1070, { firstName: 'Gisella', lastName: 'Tani', city: 'Bandung' }, 'a', true);
    expect(updateDoctor).toHaveBeenCalledWith(1070, { firstName: 'Gisella', lastName: 'Tani', city: 'Bandung' });
  });

  it('does not refuse another professional\'s slug (the lowest id keeps the link)', async () => {
    await updateProfessional(1070, { firstName: 'Dinni', lastName: 'Khaerani' }, 'a', true);
    expect(updateDoctor).toHaveBeenCalled();
  });

  it('does not read clinics when no name is sent', async () => {
    await updateProfessional(1070, { city: 'Bandung' }, 'a', true);
    expect(listClinicNames).not.toHaveBeenCalled();
  });
});

describe('getProfessional', () => {
  it('adds photoUrl, specialtyItems, the profile fields and clinic names', async () => {
    const p = await getProfessional(1070);
    expect(p).toMatchObject({
      photoUrl: 'https://wp.test/u/f.jpg', specialtyItems: [{ id: 27, label: 'Psikolog' }], clinicIds: [46],
      clinics: [{ id: 46, name: 'Klinik Sehat Jiwa' }], firstName: 'Gisella', lastName: 'Tani', googleMapUrl: null, qualificationItems: [],
    });
  });

  it('omits the signature unless asked', async () => {
    expect('signature' in (await getProfessional(1070))!).toBe(false);
    expect(findDoctorSignature).not.toHaveBeenCalled();
    expect((await getProfessional(1070, { withSignature: true }))!.signature).toBe(PNG);
  });
});
```

- [ ] **Step 2: Run them and see them fail.**

`npx vitest run tests/unit/profile-fields.test.ts tests/unit/professional-profile-update.test.ts`

Expected:
- FAIL `Cannot find module '@/services/professional/profile-fields'`.
- The service suite fails on the new fields: they are forbidden on self-edit and unvalidated.

- [ ] **Step 3: Implement.**

`src/services/professional/validation.ts`. Replace the existing `CONTACT_NUMBER_REGEX` + `contactNumberSchema` block with:

```ts
/**
 * KiviCare's own format: "+{country code} {number without the leading 0}", e.g.
 * "+62 8545345236". '' clears it. A number saved without a code ("0815…") shows in
 * KiviCare as a US number, which is why the profile form always sends a code.
 */
const CONTACT_NUMBER_REGEX = /^\+[1-9][0-9]{0,3} [1-9][0-9]{5,14}$/;

export const contactNumberSchema = z
  .string({ invalid_type_error: 'Nomor HP harus teks' })
  .trim()
  .refine(
    (v) => v === '' || CONTACT_NUMBER_REGEX.test(v),
    'Nomor HP harus kode negara lalu nomor tanpa 0 di depan, mis. +62 81234567890',
  );
```

Then add, directly after `specialtyIdsSchema`:

```ts
// ============================================
// Profile fields — KiviCare's Edit Doctor form (spec 2026-12-16)
// ============================================

const text = (max: number, label: string) =>
  z.string({ invalid_type_error: `${label} harus teks` }).trim().max(max, `${label} maksimal ${max} karakter`);

export const emailSchema = z
  .string({ invalid_type_error: 'Email harus teks' })
  .trim()
  .email('Email tidak valid')
  .max(100, 'Email maksimal 100 karakter');

export const firstNameSchema = z
  .string({ invalid_type_error: 'Nama depan harus teks' })
  .trim()
  .min(1, 'Nama depan wajib diisi')
  .max(60, 'Nama depan maksimal 60 karakter');

export const lastNameSchema = text(120, 'Nama belakang');

export const genderSchema = z.enum(['male', 'female', 'other'], {
  errorMap: () => ({ message: 'Pilih gender: laki-laki, perempuan, atau lainnya' }),
});

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(v: string): boolean {
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** '' clears it. Compared as text: both sides are YYYY-MM-DD. */
export const dateOfBirthSchema = z
  .string({ invalid_type_error: 'Tanggal lahir harus teks' })
  .trim()
  .refine(
    (v) => v === '' || (ISO_DATE.test(v) && isRealDate(v) && v >= '1900-01-01' && v < new Date().toISOString().slice(0, 10)),
    'Tanggal lahir harus tanggal sah antara 1900-01-01 dan kemarin',
  );

const EXPERIENCE_MESSAGE = 'Pengalaman harus bilangan bulat 0–70 tahun';
/** null clears it. */
export const yearsOfExperienceSchema = z
  .number({ invalid_type_error: EXPERIENCE_MESSAGE })
  .int(EXPERIENCE_MESSAGE)
  .min(0, EXPERIENCE_MESSAGE)
  .max(70, EXPERIENCE_MESSAGE)
  .nullable();

export const addressSchema = text(255, 'Alamat');
export const citySchema = text(100, 'Kota');
export const countrySchema = text(100, 'Negara');
export const postalCodeSchema = text(20, 'Kode pos');

function isHttpsUrl(v: string): boolean {
  try {
    return new URL(v).protocol === 'https:';
  } catch {
    return false;
  }
}

export const googleMapUrlSchema = text(500, 'Google Map URL').refine(
  (v) => v === '' || isHttpsUrl(v),
  'Google Map URL harus alamat https://',
);

/** ES2020 lib typings lack supportedValuesOf; Node 22 has it. */
const KNOWN_TIMEZONES: ReadonlySet<string> = new Set(
  (Intl as unknown as { supportedValuesOf(key: 'timeZone'): string[] }).supportedValuesOf('timeZone'),
);

export const timezoneSchema = z
  .string({ invalid_type_error: 'Zona waktu harus teks' })
  .trim()
  .refine((v) => v === '' || KNOWN_TIMEZONES.has(v), 'Zona waktu tidak dikenal');

export const SIGNATURE_MAX_LENGTH = 200 * 1024;
const SIGNATURE_PREFIX = 'data:image/png;base64,';
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A `data:image/png;base64,` URL with well-formed base64 that decodes to PNG bytes. */
export function isPngDataUrl(v: string): boolean {
  if (!v.startsWith(SIGNATURE_PREFIX)) return false;
  const b64 = v.slice(SIGNATURE_PREFIX.length);
  if (b64.length === 0 || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return false;
  const bytes = Buffer.from(b64, 'base64');
  return bytes.length >= PNG_MAGIC.length && bytes.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC);
}

/** '' clears it. The limit is on the whole data URL. */
export const signatureSchema = z
  .string({ invalid_type_error: 'Tanda tangan harus teks' })
  .refine((v) => v === '' || v.length <= SIGNATURE_MAX_LENGTH, 'Tanda tangan maksimal 200 KB')
  .refine((v) => v === '' || isPngDataUrl(v), 'Tanda tangan harus gambar PNG');

const qualificationSchema = z.object({
  degree: z
    .string({ invalid_type_error: 'Gelar harus teks' })
    .trim()
    .min(1, 'Gelar wajib diisi')
    .max(120, 'Gelar maksimal 120 karakter'),
  university: z
    .string({ invalid_type_error: 'Universitas harus teks' })
    .trim()
    .max(160, 'Universitas maksimal 160 karakter')
    .optional()
    .transform((v) => v ?? ''),
  year: z
    .number({ invalid_type_error: 'Tahun harus angka' })
    .int('Tahun harus bilangan bulat')
    .nullable()
    .optional()
    .refine((y) => y == null || (y >= 1950 && y <= new Date().getUTCFullYear() + 1), 'Tahun antara 1950 dan tahun depan')
    .transform((y) => y ?? null),
});

export const qualificationsSchema = z
  .array(qualificationSchema, { invalid_type_error: 'Kualifikasi harus daftar' })
  .max(10, 'Maksimal 10 kualifikasi');
```

`src/repositories/wp/doctors.write.ts`:
- Above `export type CreateDoctorInput`, add:

```ts
/** A qualification row as KiviCare stores it in `basic_data.qualifications`. */
export type QualificationRow = { degree: string; university: string; year: string; file: string };
```

- In `CreateDoctorInput`, change `qualifications?: string[];` to `qualifications?: Array<string | QualificationRow>;`.
- Replace `UpdateDoctorInput` with:

```ts
export type UpdateDoctorInput = Partial<Omit<CreateDoctorInput, 'password'>> & {
  status?: ProfessionalStatus;
  specialtyIds?: number[];
  /** basic_data.google_map_url; '' clears it (plugin ≥ 1.12.0). */
  googleMapUrl?: string;
  /** doctor_signature, a PNG data URL; '' removes it (plugin ≥ 1.12.0). */
  signature?: string;
};
```

- In `toRequestBody`'s `map`, add after `['profileImageId', 'profile_image'],`:

```ts
    ['googleMapUrl', 'google_map_url'],
    ['signature', 'signature'],
```

Create `src/services/professional/profile-fields.ts`:

```ts
/**
 * The KiviCare "Edit Doctor" fields a PATCH /professionals/{id} may carry, validated
 * one by one, so that the profile form gets every field's error in one answer. Each
 * field is then mapped onto the plugin's write input.
 *
 * Absent keys stay absent. '' clears a text field, and null clears yearsOfExperience.
 * Spec: docs/superpowers/specs/2026-12-16-modal-profil-psikolog-design.md §4.
 */
import type { z } from 'zod';
import type { UpdateDoctorInput } from '@/repositories/wp/doctors.write';
import {
  addressSchema,
  citySchema,
  contactNumberSchema,
  countrySchema,
  dateOfBirthSchema,
  firstNameSchema,
  genderSchema,
  googleMapUrlSchema,
  lastNameSchema,
  postalCodeSchema,
  qualificationsSchema,
  signatureSchema,
  timezoneSchema,
  yearsOfExperienceSchema,
} from './validation';

export type ProfileFieldErrors = Record<string, string[]>;

type Rule = { schema: z.ZodTypeAny; write: (value: any, out: UpdateDoctorInput) => void };

const RULES: Record<string, Rule> = {
  firstName: { schema: firstNameSchema, write: (v, o) => { o.firstName = v; } },
  lastName: { schema: lastNameSchema, write: (v, o) => { o.lastName = v; } },
  gender: { schema: genderSchema, write: (v, o) => { o.gender = v; } },
  dateOfBirth: { schema: dateOfBirthSchema, write: (v, o) => { o.dateOfBirth = v; } },
  // KiviCare keeps experience as text ("10"); '' is "not set".
  yearsOfExperience: { schema: yearsOfExperienceSchema, write: (v, o) => { o.yearsOfExperience = v === null ? '' : String(v); } },
  address: { schema: addressSchema, write: (v, o) => { o.address = v; } },
  city: { schema: citySchema, write: (v, o) => { o.city = v; } },
  country: { schema: countrySchema, write: (v, o) => { o.country = v; } },
  postalCode: { schema: postalCodeSchema, write: (v, o) => { o.postalCode = v; } },
  googleMapUrl: { schema: googleMapUrlSchema, write: (v, o) => { o.googleMapUrl = v; } },
  timezone: { schema: timezoneSchema, write: (v, o) => { o.timezone = v; } },
  signature: { schema: signatureSchema, write: (v, o) => { o.signature = v; } },
  contactNumber: { schema: contactNumberSchema, write: (v, o) => { o.contactNumber = v; } },
  qualifications: {
    schema: qualificationsSchema,
    write: (v: Array<{ degree: string; university: string; year: number | null }>, o) => {
      // KiviCare's row shape; the certificate file is not managed here (spec: file "").
      o.qualifications = v.map((q) => ({ degree: q.degree, university: q.university, year: q.year === null ? '' : String(q.year), file: '' }));
    },
  },
};

export function parseProfileFields(
  input: Record<string, unknown>,
  current: { timezone: string | null },
): { payload: UpdateDoctorInput; errors: ProfileFieldErrors } {
  const payload: UpdateDoctorInput = {};
  const errors: ProfileFieldErrors = {};

  for (const [field, rule] of Object.entries(RULES)) {
    if (!(field in input) || input[field] === undefined) continue;
    const raw = field === 'contactNumber' && input[field] === null ? '' : input[field];

    // A zone the profile already has passes even if this runtime's list lacks it, so
    // saving an untouched form never fails on a legacy value.
    if (field === 'timezone' && typeof raw === 'string' && raw !== '' && raw === current.timezone) {
      payload.timezone = raw;
      continue;
    }

    const parsed = rule.schema.safeParse(raw);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const key = [field, ...issue.path].join('.');
        if (!errors[key]) errors[key] = [];
        errors[key].push(issue.message);
      }
      continue;
    }
    rule.write(parsed.data, payload);
  }

  return { payload, errors };
}
```

Create `src/services/professional/name-slug.ts`:

```ts
/**
 * A professional's personal booking link is /{slugifyName(name)}, built by the FE from
 * the name the directory returns (first + last). The FE resolves /{slug} to a clinic
 * before a professional, so a rename whose slug equals a clinic's would silently hand
 * the link to that clinic. Spec: docs/superpowers/specs/2026-12-16-modal-profil-psikolog-design.md §4.
 *
 * Only a CHANGED slug is checked: a professional whose name already matches a clinic
 * must still be able to save the rest of their profile. Clinics include inactive ones,
 * as in services/practice/clinic-names.ts, because they can be reactivated. Another
 * professional's identical slug is not refused (the lowest id keeps the link).
 */
import { slugifyName } from '@/lib/public/professional-slug';
import { listClinicNames } from '@/repositories/wp/clinics.repo';
import type { WpDoctor } from '@/repositories/wp/doctors.repo';

type NameFields = Pick<WpDoctor, 'firstName' | 'lastName' | 'displayName' | 'email'>;

/** The name the link is built from — the public directory's own fallback. */
function linkName(first: string | null, last: string | null, d: NameFields): string {
  return [first, last].filter(Boolean).join(' ').trim() || d.displayName || d.email;
}

export async function findClinicClashForRename(
  existing: NameFields,
  next: { firstName?: string; lastName?: string },
): Promise<{ id: number; name: string } | null> {
  const before = slugifyName(linkName(existing.firstName, existing.lastName, existing));
  const after = slugifyName(
    linkName(next.firstName ?? existing.firstName, next.lastName ?? existing.lastName, existing),
  );
  if (after === '' || after === before) return null;

  const clash = (await listClinicNames()).find((c) => slugifyName(c.name ?? '') === after);
  return clash ? { id: clash.id, name: clash.name ?? '' } : null;
}
```

`src/services/professional/professional.service.ts`:
- In the `./validation` import, replace `contactNumberSchema,` with `emailSchema,`.
- After that import, add:

```ts
import { parseProfileFields } from './profile-fields';
import { findClinicClashForRename } from './name-slug';
```

- Replace everything from the line `/** Fields a professional may change on their own profile (US2). */` through the closing `}` of `updateProfessional` with:

```ts
/**
 * Fields a professional may change on their own profile: everything in KiviCare's Edit
 * Doctor form except the login email, clinics and status, which only a SUPER_ADMIN
 * changes (spec 2026-12-16 §2). SIP/SIK and type stay read-only for them too.
 */
const SELF_EDITABLE = new Set([
  'biography', 'specialties', 'specialtyIds', 'contactNumber',
  'firstName', 'lastName', 'gender', 'dateOfBirth', 'yearsOfExperience',
  'address', 'city', 'country', 'postalCode', 'googleMapUrl',
  'timezone', 'signature', 'qualifications',
]);

export async function updateProfessional(
  id: number,
  input: Record<string, unknown>,
  actorId: string,
  isSelfEdit = false,
): Promise<Professional> {
  const existing = await findDoctorById(BigInt(id));
  if (!existing) throw { _tag: 'not_found' as const };

  if (isSelfEdit) {
    const rejected = Object.keys(input).filter((k) => !SELF_EDITABLE.has(k));
    if (rejected.length > 0) {
      // Rejected rather than silently stripped: the email, clinics, status, SIP/SIK and
      // type are read-only for the professional themselves.
      throw {
        _tag: 'forbidden' as const,
        message: `Not editable on your own profile: ${rejected.join(', ')}`,
      };
    }
  }

  // SIP/SIK: a non-blank value must match the format and be unique; blank or null
  // clears it (it is optional). Absent leaves it alone.
  let registrationNumber: string | undefined;
  if ('registrationNumber' in input && input.registrationNumber !== undefined) {
    const parsedReg = optionalRegistrationNumberSchema.safeParse(input.registrationNumber);
    if (!parsedReg.success) {
      throw {
        _tag: 'validation' as const,
        errors: buildFieldErrors(
          parsedReg.error.issues.map((i) => ({ ...i, path: ['registrationNumber', ...i.path] })),
        ),
      };
    }
    registrationNumber = parsedReg.data ?? '';
    if (registrationNumber !== '') {
      try {
        await checkUniqueRegistrationNumber(registrationNumber, id);
      } catch (err) {
        asValidationError(err);
      }
    }
  }

  // Every other field is checked before anything is written, and all errors are
  // reported together so the profile form can mark each field at once.
  const errors: Record<string, string[]> = {};

  if (typeof input.biography === 'string' && input.biography.length > 2000) {
    errors.biography = ['Bio maksimal 2000 karakter'];
  }

  let email: string | undefined;
  if (input.email !== undefined) {
    const parsedEmail = emailSchema.safeParse(input.email);
    if (parsedEmail.success) email = parsedEmail.data;
    else errors.email = parsedEmail.error.issues.map((i) => i.message);
  }

  const profile = parseProfileFields(input, { timezone: existing.timezone });
  Object.assign(errors, profile.errors);

  let specialtyIds: number[] | undefined;
  if (input.specialtyIds !== undefined) {
    const parsedIds = specialtyIdsSchema.safeParse(input.specialtyIds);
    if (!parsedIds.success) {
      Object.assign(
        errors,
        buildFieldErrors(parsedIds.error.issues.map((i) => ({ ...i, path: ['specialtyIds', ...i.path] }))),
      );
    } else {
      const active = new Set((await listSpecializations()).map((s) => Number(s.id)));
      const unknown = parsedIds.data.filter((sid) => !active.has(sid));
      if (unknown.length > 0) {
        errors.specialtyIds = [`Spesialisasi tidak dikenal atau nonaktif: ${unknown.join(', ')}`];
      } else {
        specialtyIds = parsedIds.data;
      }
    }
  }

  if (Object.keys(errors).length > 0) throw { _tag: 'validation' as const, errors };

  if (email !== undefined) {
    try {
      await checkUniqueEmail(email, id);
    } catch (err) {
      asValidationError(err);
    }
  }

  // The personal booking link is /{slug of the name}, and the FE resolves /{slug} to a
  // clinic first: a rename onto a clinic's slug would hand the link to the clinic.
  if (profile.payload.firstName !== undefined || profile.payload.lastName !== undefined) {
    const clash = await findClinicClashForRename(existing, {
      firstName: profile.payload.firstName,
      lastName: profile.payload.lastName,
    });
    if (clash) {
      throw {
        _tag: 'validation' as const,
        errors: {
          firstName: [`Nama ini sama dengan link klinik "${clash.name}". Pakai nama lain, misalnya dengan gelar.`],
        },
      };
    }
  }

  const payload: Parameters<typeof updateDoctor>[1] = { ...profile.payload };
  if (typeof input.fullName === 'string') {
    const [first, ...rest] = input.fullName.trim().split(/\s+/);
    payload.firstName = first;
    payload.lastName = rest.join(' ');
  }
  if (email !== undefined) payload.email = email;
  // '' reaches the plugin, which deletes the number.
  if (registrationNumber !== undefined) payload.registrationNumber = registrationNumber;
  if (typeof input.professionalType === 'string') {
    payload.professionalType = input.professionalType as ProfessionalType;
  }
  // null clears the field, so `=== null` must reach the plugin as ''.
  if (typeof input.biography === 'string' || input.biography === null) {
    payload.description = (input.biography as string | null) ?? '';
  }
  if (Array.isArray(input.specialties)) payload.specialties = input.specialties as string[];
  if (specialtyIds !== undefined) payload.specialtyIds = specialtyIds;
  if (typeof input.clinicId === 'number') payload.clinicId = input.clinicId;

  if (Object.keys(payload).length > 0) {
    try {
      await updateDoctor(id, payload);
    } catch (err) {
      rethrowWpError(err);
    }
  }

  await professionalAudit('professional.updated', {
    professionalId: String(id),
    actorId,
    after: { fields: Object.keys(payload) },
  });

  const updated = await findDoctorById(BigInt(id));
  if (!updated) throw { _tag: 'not_found' as const };
  return toProfessional(updated);
}
```

`src/app/api/v1/professionals/[id]/route.ts`: in PATCH, replace the comment

```ts
  // A professional editing their own profile is restricted to biography, specialties
  // and contact number — the service rejects anything else rather than stripping it.
```

with

```ts
  // A professional editing their own profile may not touch the email, clinics, status,
  // SIP/SIK or type — the service rejects those rather than stripping them.
```

- [ ] **Step 4: Run the tests and their neighbours.**
  - `npx vitest run tests/unit/profile-fields.test.ts tests/unit/professional-profile-update.test.ts tests/unit/professional-sip-optional.test.ts tests/unit/professional-detail-route.test.ts tests/unit/practice/clinic-names.test.ts tests/integration/professional/`: all PASS.
  - `npx tsc --noEmit -p .`: 0 errors.
  - `/bin/grep -rn "contactNumberSchema" src`: only `validation.ts` and `profile-fields.ts`.

- [ ] **Step 5: Commit**

```bash
git add src/services/professional/validation.ts src/services/professional/profile-fields.ts src/services/professional/name-slug.ts src/services/professional/professional.service.ts src/repositories/wp/doctors.write.ts "src/app/api/v1/professionals/[id]/route.ts" tests/unit/profile-fields.test.ts tests/unit/professional-profile-update.test.ts
git commit -m "feat(profesional): PATCH menerima seluruh kolom Edit Doctor KiviCare, nama tidak boleh merebut link klinik

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 4: BE `POST /api/v1/professionals/specialties` (super admin)

**Files:**
- Modify: `src/repositories/wp/static-data.repo.ts` (two functions after `listSpecializations`)
- Create: `src/services/professional/specialty.service.ts`
- Modify: `src/app/api/v1/professionals/specialties/route.ts` (add POST)
- Modify: `tests/helpers/id-blocks.ts`
- Test: `tests/unit/professional-specialty-create.test.ts`, `tests/repositories/wp-specializations.repo.test.ts`

**Interfaces:**
- Consumes: `lastInsertId(tx)` (`@/lib/last-insert-id`), `audit(action, ctx)` (`@/lib/logging`).
- Produces:
  - `findActiveSpecializationByLabel(label: string): Promise<{ id: bigint; label: string } | null>`. Matching ignores case and surrounding spaces; the lowest id wins.
  - `createSpecialization(label: string, value: string): Promise<{ id: bigint; label: string }>`
  - `specialtyValueOf(label: string): string` (snake_case slug, fallback `'spesialisasi'`)
  - `createSpecialty(rawLabel: unknown, actorId: string): Promise<{ created: boolean; specialty: { id: number; label: string } }>`. Throws `{ _tag: 'validation', errors: { label: string[] } }`.
  - `POST /api/v1/professionals/specialties` with `{ label }`:
    - a new specialty answers `201 { id, label }`;
    - an existing active one answers `200 { id, label }`;
    - a bad label answers `422 fields.label`;
    - a role other than SUPER_ADMIN gets `403`, and invalid JSON gets `400`.

- [ ] **Step 1: Write the failing tests.**

`tests/unit/professional-specialty-create.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const auth = vi.hoisted(() => ({ actor: { id: 's1', role: 'SUPER_ADMIN', practiceId: null } as { id: string; role: string; practiceId: null } }));
const findActiveSpecializationByLabel = vi.hoisted(() => vi.fn());
const createSpecialization = vi.hoisted(() => vi.fn());
const audit = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock('@/lib/auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth')>()),
  withAuth: (h: any) => (req: any, ctx?: any) => h(req, { actor: auth.actor, params: ctx?.params ?? {} }),
}));
vi.mock('@/repositories/wp/static-data.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/static-data.repo')>()),
  findActiveSpecializationByLabel,
  createSpecialization,
}));
vi.mock('@/lib/logging', async (orig) => ({ ...(await orig<typeof import('@/lib/logging')>()), audit }));

const { POST } = await import('@/app/api/v1/professionals/specialties/route');
const { specialtyValueOf } = await import('@/services/professional/specialty.service');

function post(body: unknown) {
  return POST(
    new NextRequest('http://x/api/v1/professionals/specialties', {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    }),
    { params: {} },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  auth.actor = { id: 's1', role: 'SUPER_ADMIN', practiceId: null };
  findActiveSpecializationByLabel.mockResolvedValue(null);
  createSpecialization.mockImplementation(async (label: string) => ({ id: 9001n, label }));
});

describe('POST /professionals/specialties', () => {
  it('creates a new one: 201, whitespace collapsed, value a snake_case slug, audited', async () => {
    const res = await post({ label: '  Psikolog   Anak ' });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: 9001, label: 'Psikolog Anak' });
    expect(findActiveSpecializationByLabel).toHaveBeenCalledWith('Psikolog Anak');
    expect(createSpecialization).toHaveBeenCalledWith('Psikolog Anak', 'psikolog_anak');
    expect(audit).toHaveBeenCalledWith('specialization.created', expect.objectContaining({ userId: 's1', resourceId: '9001' }));
  });

  it('returns the existing active one (any case) with 200 and inserts nothing', async () => {
    findActiveSpecializationByLabel.mockResolvedValue({ id: 27n, label: 'Psikolog Anak' });
    const res = await post({ label: 'psikolog anak' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 27, label: 'Psikolog Anak' });
    expect(createSpecialization).not.toHaveBeenCalled();
  });

  it.each([['A'], ['x'.repeat(61)], ['<b>Psikolog</b>'], [''], [42], [null]])('rejects label %j with 422 on `label`', async (label) => {
    const res = await post({ label });
    expect(res.status).toBe(422);
    expect((await res.json()).fields.label[0]).toEqual(expect.any(String));
    expect(createSpecialization).not.toHaveBeenCalled();
  });

  it('accepts exactly 2 and 60 characters', async () => {
    expect((await post({ label: 'AB' })).status).toBe(201);
    expect((await post({ label: 'y'.repeat(60) })).status).toBe(201);
  });

  it.each(['PROFESSIONAL', 'CLINIC_ADMIN', 'RECEPTIONIST'])('%s is refused', async (role) => {
    auth.actor = { id: 'x', role, practiceId: null };
    expect((await post({ label: 'Psikolog Anak' })).status).toBe(403);
    expect(findActiveSpecializationByLabel).not.toHaveBeenCalled();
  });

  it('invalid JSON is 400', async () => {
    expect((await post('{nope')).status).toBe(400);
  });
});

describe('specialtyValueOf', () => {
  it('snake_cases the label', () => {
    expect(specialtyValueOf('Psikologi Klinis & Anak')).toBe('psikologi_klinis_anak');
    expect(specialtyValueOf('Terapi Keluarga (Pasangan)')).toBe('terapi_keluarga_pasangan');
    expect(specialtyValueOf('Ψψ')).toBe('spesialisasi');
  });
});
```

`tests/repositories/wp-specializations.repo.test.ts`:

```ts
/**
 * Specialization lookup and insert against the real test DB: the SQL filters on type
 * and status, and matches labels ignoring case and surrounding spaces.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { assertTestDb } from '../billing/fixtures';
import { idBlock } from '../helpers/id-blocks';
import {
  createSpecialization,
  findActiveSpecializationByLabel,
  listSpecializations,
} from '@/repositories/wp/static-data.repo';

const { BASE, END } = idBlock('repositories/wp-specializations.repo.test.ts');
const ACTIVE = BASE + 1;
const RETIRED = BASE + 2;
const OTHER_TYPE = BASE + 3;
const TAG = `uji${BASE}`;

async function wipe() {
  // Seeded rows sit in the block; rows the code inserts get AUTO_INCREMENT ids above
  // every block, so they are found by the tag in their label.
  await prisma.$executeRawUnsafe(
    `DELETE FROM wp_kc_static_data WHERE (id >= ? AND id < ?) OR label LIKE ?`,
    BASE, END, `%${TAG}%`,
  );
}

beforeAll(async () => {
  assertTestDb();
  await wipe();
  for (const [id, type, label, status] of [
    [ACTIVE, 'specialization', `Psikolog Forensik ${TAG}`, 1],
    [RETIRED, 'specialization', `Psikolog Lama ${TAG}`, 0],
    [OTHER_TYPE, 'blood_group', `Golongan ${TAG}`, 1],
  ] as const) {
    await prisma.$executeRawUnsafe(
      `INSERT INTO wp_kc_static_data (id, type, label, value, parent_id, status, created_at) VALUES (?, ?, ?, ?, NULL, ?, NOW())`,
      id, type, label, label.toLowerCase().replace(/ /g, '_'), status,
    );
  }
});

afterAll(wipe);

describe('findActiveSpecializationByLabel', () => {
  it('matches ignoring case and surrounding spaces', async () => {
    const row = await findActiveSpecializationByLabel(`  psikolog FORENSIK ${TAG.toUpperCase()} `);
    expect(row).toEqual({ id: BigInt(ACTIVE), label: `Psikolog Forensik ${TAG}` });
  });

  it('ignores inactive rows and other types', async () => {
    expect(await findActiveSpecializationByLabel(`Psikolog Lama ${TAG}`)).toBeNull();
    expect(await findActiveSpecializationByLabel(`Golongan ${TAG}`)).toBeNull();
  });
});

describe('createSpecialization', () => {
  it('inserts an active specialization the list and the lookup then find', async () => {
    const created = await createSpecialization(`Psikolog Baru ${TAG}`, `psikolog_baru_${TAG}`);
    expect(created.label).toBe(`Psikolog Baru ${TAG}`);

    const rows = await prisma.$queryRawUnsafe<Array<{ type: string; value: string; status: bigint }>>(
      `SELECT type, value, status FROM wp_kc_static_data WHERE id = ?`, created.id,
    );
    expect(rows).toEqual([{ type: 'specialization', value: `psikolog_baru_${TAG}`, status: 1n }]);
    expect((await findActiveSpecializationByLabel(`psikolog baru ${TAG}`))?.id).toBe(created.id);
    expect((await listSpecializations()).some((s) => s.id === created.id)).toBe(true);
  });
});
```

Register the block in `tests/helpers/id-blocks.ts`, after the `9_460_000` row:

```ts
  [9_470_000, 'repositories/wp-specializations.repo.test.ts', 'kc_static_data (by id, and created rows by label tag)'],
```

- [ ] **Step 2: Run them and see them fail.**

`npx vitest run tests/unit/professional-specialty-create.test.ts tests/repositories/wp-specializations.repo.test.ts`

Expected: FAIL. `POST` is undefined, and `Cannot find module …/specialty.service`; `createSpecialization` is not exported.

- [ ] **Step 3: Implement.**

`src/repositories/wp/static-data.repo.ts`. Update the header sentence `Reads only, with one exception: a clinic's own service types (...)` to read `Reads only, with two exceptions: a clinic's own service types (\`createClinicServiceType\`) and a new specialization (\`createSpecialization\`), both plain rows KiviCare itself would write.`. Then add after `listSpecializations`:

```ts
/**
 * An active specialization whose label equals `label`, ignoring case and surrounding
 * spaces, so typing "psikolog anak" picks the existing "Psikolog Anak". Lowest id wins.
 */
export async function findActiveSpecializationByLabel(label: string): Promise<{ id: bigint; label: string } | null> {
  const rows = await prisma.$queryRaw<Array<{ id: bigint | number; label: string | null }>>`
    SELECT id, label FROM wp_kc_static_data
     WHERE type = ${STATIC_DATA_TYPE.SPECIALIZATION} AND status = 1
       AND LOWER(TRIM(label)) = LOWER(TRIM(${label}))
     ORDER BY id ASC
     LIMIT 1`;
  return rows.length ? { id: BigInt(rows[0].id), label: (rows[0].label ?? '').trim() } : null;
}

/**
 * Insert a specialization as KiviCare's "type and press enter" does: one active row,
 * `value` a snake_case slug of the label. Written directly, as createClinicServiceType
 * is (spec 2026-12-16 §4); the id is read on the same connection (see lastInsertId).
 */
export async function createSpecialization(label: string, value: string): Promise<{ id: bigint; label: string }> {
  const id = await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      `INSERT INTO wp_kc_static_data (type, label, value, parent_id, status, created_at)
       VALUES (?, ?, ?, NULL, 1, NOW())`,
      STATIC_DATA_TYPE.SPECIALIZATION,
      label,
      value,
    );
    return lastInsertId(tx);
  });
  return { id, label };
}
```

Create `src/services/professional/specialty.service.ts`:

```ts
/**
 * A super admin types a specialty that is not in KiviCare's list and presses Enter
 * (spec 2026-12-16 §4). An active one with the same label (any case) is reused;
 * otherwise a new `wp_kc_static_data` row is inserted.
 */
import { audit } from '@/lib/logging';
import { createSpecialization, findActiveSpecializationByLabel } from '@/repositories/wp/static-data.repo';

const LABEL_MIN = 2;
const LABEL_MAX = 60;

export type SpecialtyError = { _tag: 'validation'; errors: { label: string[] } };

/** Whitespace collapsed and trimmed; null when it is not a usable label. */
export function normaliseSpecialtyLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const label = raw.replace(/\s+/g, ' ').trim();
  if (label.length < LABEL_MIN || label.length > LABEL_MAX || /[<>]/.test(label)) return null;
  return label;
}

/** KiviCare-style `value`: snake_case of the label, accents dropped. */
export function specialtyValueOf(label: string): string {
  const slug = label
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug || 'spesialisasi';
}

export async function createSpecialty(
  rawLabel: unknown,
  actorId: string,
): Promise<{ created: boolean; specialty: { id: number; label: string } }> {
  const label = normaliseSpecialtyLabel(rawLabel);
  if (label === null) {
    throw {
      _tag: 'validation',
      errors: { label: [`Nama spesialisasi ${LABEL_MIN}–${LABEL_MAX} karakter, tanpa < atau >`] },
    } satisfies SpecialtyError;
  }

  const found = await findActiveSpecializationByLabel(label);
  if (found) return { created: false, specialty: { id: Number(found.id), label: found.label } };

  const row = await createSpecialization(label, specialtyValueOf(label));
  await audit('specialization.created', {
    userId: actorId,
    resource: 'specialization',
    resourceId: String(row.id),
    metadata: { label },
  });
  return { created: true, specialty: { id: Number(row.id), label } };
}
```

Replace `src/app/api/v1/professionals/specialties/route.ts` with:

```ts
/**
 * GET  /api/v1/professionals/specialties — the active specialization list (KiviCare's
 *      wp_kc_static_data), for the profile form. A static segment, so it wins over [id].
 * POST /api/v1/professionals/specialties — `{ label }`: SUPER_ADMIN adds one, or gets
 *      the existing active one with that label back (spec 2026-12-16 §4).
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth, type Actor } from '@/lib/auth';
import { forbidden, validationError } from '@/lib/problem-details';
import { listSpecializations } from '@/repositories/wp/static-data.repo';
import { createSpecialty, type SpecialtyError } from '@/services/professional/specialty.service';

export const GET = withAuth(async (_req: NextRequest, ctx) => {
  const { actor } = ctx as { actor: Actor };
  if (actor.role !== 'SUPER_ADMIN' && actor.role !== 'PROFESSIONAL') {
    return NextResponse.json(forbidden('forbidden', 'Not available for this role'), { status: 403 });
  }
  const rows = await listSpecializations();
  return NextResponse.json({
    data: rows
      .filter((r) => (r.label ?? '').trim() !== '')
      .map((r) => ({ id: Number(r.id), label: (r.label as string).trim() })),
  });
});

export const POST = withAuth(async (req: NextRequest, ctx) => {
  const { actor } = ctx as { actor: Actor };
  if (actor.role !== 'SUPER_ADMIN') {
    return NextResponse.json(forbidden('forbidden', 'Only a Super Admin can add a specialization'), { status: 403 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(validationError('invalid_json', 'Request body must be valid JSON'), { status: 400 });
  }

  try {
    const label = body !== null && typeof body === 'object' ? (body as { label?: unknown }).label : undefined;
    const { created, specialty } = await createSpecialty(label, actor.id);
    return NextResponse.json(specialty, { status: created ? 201 : 200 });
  } catch (err) {
    if (typeof err === 'object' && err !== null && (err as SpecialtyError)._tag === 'validation') {
      return NextResponse.json(
        validationError('validation_failed', 'Specialization label is invalid', undefined, (err as SpecialtyError).errors),
        { status: 422 },
      );
    }
    throw err;
  }
});
```

- [ ] **Step 4: Run them, then the whole BE side of this feature.**
  - `npx vitest run tests/unit/professional-specialty-create.test.ts tests/repositories/wp-specializations.repo.test.ts tests/unit/professional-photo-route.test.ts tests/unit/test-id-blocks.test.ts tests/repositories/service-type-clinics.repo.test.ts tests/unit/db/last-insert-id-pinning.test.ts`: all PASS.
  - `npx vitest run tests/unit tests/repositories tests/integration/professional`. Expected: no new failures. Compare any failure against the same command on `main`.
  - `npx tsc --noEmit -p .`: 0 errors.

- [ ] **Step 5: Commit**

```bash
git add src/repositories/wp/static-data.repo.ts src/services/professional/specialty.service.ts src/app/api/v1/professionals/specialties/route.ts tests/helpers/id-blocks.ts tests/unit/professional-specialty-create.test.ts tests/repositories/wp-specializations.repo.test.ts
git commit -m "feat(profesional): super admin bisa menambah spesialisasi baru (POST /professionals/specialties)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 5: FE: JSON endpoints, phone parser, redirects from the old page

All FE tasks run in `/home/ahmad/projects/praktiqu-fe/modal-profil-psikolog`.

**Files:**
- Create: `app/Support/NomorHp.php`
- Rewrite: `app/Http/Controllers/ProfilPsikologController.php`
- Modify: `routes/web.php`. Replace the two profile groups after the calendar group, around lines 458-471.
- Delete: `resources/views/dashboard/profil-psikolog.blade.php`
- Test: `tests/Unit/NomorHpTest.php` (new), `tests/Feature/ProfilPsikologTest.php` (rewrite)

**Interfaces:**
- Consumes (BE):
  - `GET api/v1/professionals/{id}`: the fields from Task 2, including `signature` when allowed and `clinics`.
  - `PATCH api/v1/professionals/{id}`: the Task 3 fields; a 422 carries `fields`.
  - `PATCH api/v1/professionals/{id}/status` with `{status: 'ACTIVE'|'INACTIVE'}` (exists).
  - `POST/DELETE api/v1/professionals/{id}/photo` (exists).
  - `GET api/v1/professionals/specialties`, and `POST` from Task 4.
- Produces:
  - `NomorHp::pecah(?string): array{0: string, 1: string}`, `NomorHp::gabung(string $kode, string $nomor): ?string`.
  - Routes:

    | Method and path | Middleware | Name |
    |---|---|---|
    | `GET /dashboard/profil` → 302 `/psikolog?profil=1` | `staff:psikolog` | `profil.saya` |
    | `GET /dashboard/profil/data` | `staff:psikolog` | `profil.saya.data` |
    | `POST /dashboard/profil/data` | `staff:psikolog` | `profil.saya.simpan` |
    | `GET /dashboard/professionals/{id}/profil` → 302 `/admin?profil={id}` | `staff:super` | `profil.psikolog` |
    | `GET /dashboard/professionals/{id}/profil/data` | `staff:super` | `profil.psikolog.data` |
    | `POST /dashboard/professionals/{id}/profil/data` | `staff:super` | `profil.psikolog.simpan` |
    | `POST /dashboard/spesialisasi` | `staff:super` | `spesialisasi.buat` |

  - GET → `{ profil, pilihanSpesialisasi: [{id,label}]|null, bolehAdmin }`. `profil` has these keys:
    - `id, firstName, lastName, email, photoUrl`;
    - `hpKode, hpNomor`;
    - `dateOfBirth, gender, yearsOfExperience` (string), `biography` (plain text), `timezone`;
    - `signature` (string|null);
    - `address, city, country, postalCode, googleMapUrl`;
    - `qualifications: [{degree, university, year: string}]`;
    - `specialtyIds: int[]`, `specialtyLepas: string[]`;
    - `status`, `clinics: [{id, name}]`.
  - POST (multipart):
    - Fields: `data` = a JSON string using the BE field names plus `hpKode`/`hpNomor`, an optional `foto` file, and `hapus_foto=1`.
    - Success: `200 { ok: true, profil }`.
    - Failure: `422 { ok: false, errors: { field: message }, fotoTersimpan?: true }`, or `401` when the session has ended.
  - `POST /dashboard/spesialisasi` with `{label}` → `{ ok: true, spesialisasi: {id, label} }` or `422 { errors: { label } }`.

- [ ] **Step 1: Write the failing tests.**

`tests/Unit/NomorHpTest.php`:

```php
<?php

namespace Tests\Unit;

use App\Support\NomorHp;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/** Nomor HP format KiviCare "+62 8545345236": membaca data lama dan menyusun yang baru. */
class NomorHpTest extends TestCase
{
    public static function dataLama(): array
    {
        return [
            'format KiviCare' => ['+62 8545345236', ['+62', '8545345236']],
            'kode negara lain' => ['+971 501234567', ['+971', '501234567']],
            'nol sesudah kode' => ['+62 0811234567', ['+62', '811234567']],
            'tanda hubung' => ['+62 812-3456-7890', ['+62', '81234567890']],
            'form lama 08…' => ['081514736123', ['+62', '81514736123']],
            '62 tanpa plus' => ['62811234567', ['+62', '811234567']],
            '+62 tanpa spasi' => ['+62811234567', ['+62', '811234567']],
            'selain itu: angkanya saja' => ['nomor 811 2233', ['+62', '8112233']],
            'kosong' => ['', ['+62', '']],
            'null' => [null, ['+62', '']],
        ];
    }

    #[DataProvider('dataLama')]
    public function test_pecah_data_lama(?string $mentah, array $harap): void
    {
        $this->assertSame($harap, NomorHp::pecah($mentah));
    }

    public function test_gabung_ke_format_kivicare(): void
    {
        $this->assertSame('+62 81514736123', NomorHp::gabung('+62', '0815-1473-6123'));
        $this->assertSame('+971 501234567', NomorHp::gabung(' +971 ', '501234567'));
        $this->assertSame('', NomorHp::gabung('+62', ''));
        $this->assertSame('', NomorHp::gabung('+62', '000'));
        $this->assertNull(NomorHp::gabung('62', '811'));
        $this->assertNull(NomorHp::gabung('+0', '811'));
        $this->assertNull(NomorHp::gabung('+12345', '811'));
    }
}
```

Replace `tests/Feature/ProfilPsikologTest.php` entirely with:

```php
<?php

namespace Tests\Feature;

use App\Http\Controllers\AuthController;
use App\Http\Controllers\ProfilPsikologController;
use App\Services\PraktiquApi;
use Illuminate\Http\Client\Request;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * Endpoint JSON modal profil psikolog (ProfilPsikologController): baca, simpan
 * (foto → data → status), spesialisasi baru, dan URL halaman lama.
 */
class ProfilPsikologTest extends TestCase
{
    private const JPEG = "\xFF\xD8\xFF\xE0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xFF\xD9";
    private const PNG = "\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xDE";

    private function sesi(string $role, int $id = 1070): array
    {
        return [
            PraktiquApi::TOKEN_KEY => 'tok',
            PraktiquApi::PROFILE_KEY => [
                'v' => AuthController::PROFILE_VERSION,
                'role' => $role,
                'name' => 'Uji',
                'userId' => $id,
                'professionalId' => $role === 'psikolog' ? $id : null,
                'practiceId' => 46,
            ],
        ];
    }

    private function profilBackend(int $id, array $ubah = []): array
    {
        return array_merge([
            'id' => $id, 'fullName' => 'Gisella Tani Pratiwi', 'firstName' => 'Gisella', 'lastName' => 'Tani Pratiwi',
            'email' => 'gisella@contoh.id', 'biography' => '<p>Halo <b>saya</b></p><p>Paragraf dua</p>',
            'contactNumber' => '081514736123', 'photoUrl' => null, 'gender' => 'female', 'dateOfBirth' => '1990-05-01',
            'yearsOfExperience' => '10', 'timezone' => 'Asia/Jakarta', 'address' => 'Jl. Merdeka 1', 'city' => 'Bandung',
            'country' => 'Indonesia', 'postalCode' => '40111', 'googleMapUrl' => 'https://maps.app.goo.gl/x',
            'qualificationItems' => [['degree' => 'S2 Profesi', 'university' => 'UI', 'year' => 2006]],
            'specialtyItems' => [['id' => 27, 'label' => 'Psikolog'], ['id' => null, 'label' => 'Lama Sekali']],
            'status' => 'ACTIVE', 'clinicIds' => [46], 'clinics' => [['id' => 46, 'name' => 'Klinik Sehat']],
        ], $ubah);
    }

    /** @param array<string, mixed> $tambahan pola Http::fake tambahan; pola yang sama menimpa bawaan */
    private function fakeBackend(int $id = 1070, array $ubah = [], array $tambahan = []): void
    {
        Http::fake(array_merge([
            '*/api/v1/professionals/specialties' => Http::response(['data' => [
                ['id' => 27, 'label' => 'Psikolog'], ['id' => 30, 'label' => 'Psikoterapis'],
            ]]),
            "*/api/v1/professionals/{$id}/photo" => Http::response(['photoUrl' => 'https://wp.test/f.jpg']),
            "*/api/v1/professionals/{$id}/status" => Http::response(['ok' => true]),
            "*/api/v1/professionals/{$id}" => fn (Request $r) => $r->method() === 'GET'
                ? Http::response($this->profilBackend($id, $ubah))
                : Http::response(['id' => $id]),
        ], $tambahan));
    }

    /** Urutan panggilan ke backend, "METHOD /path". */
    private function urutan(): array
    {
        return collect(Http::recorded())
            ->map(fn ($pair) => $pair[0]->method().' '.parse_url($pair[0]->url(), PHP_URL_PATH))
            ->values()->all();
    }

    private function simpanSaya(array $data, array $tambahan = [])
    {
        return $this->withSession($this->sesi('psikolog'))->post('/dashboard/profil/data', ['data' => json_encode($data)] + $tambahan);
    }

    // ── Baca ────────────────────────────────────────────────────────────

    public function test_psikolog_mendapat_data_profilnya_sendiri(): void
    {
        $this->fakeBackend();

        $this->withSession($this->sesi('psikolog'))->getJson('/dashboard/profil/data')
            ->assertOk()
            ->assertJsonPath('bolehAdmin', false)
            ->assertJsonPath('pilihanSpesialisasi.1.label', 'Psikoterapis')
            ->assertJsonPath('profil.id', 1070)
            ->assertJsonPath('profil.firstName', 'Gisella')
            ->assertJsonPath('profil.lastName', 'Tani Pratiwi')
            ->assertJsonPath('profil.email', 'gisella@contoh.id')
            ->assertJsonPath('profil.hpKode', '+62')
            ->assertJsonPath('profil.hpNomor', '81514736123')
            ->assertJsonPath('profil.biography', "Halo saya\n\nParagraf dua")
            ->assertJsonPath('profil.gender', 'female')
            ->assertJsonPath('profil.dateOfBirth', '1990-05-01')
            ->assertJsonPath('profil.yearsOfExperience', '10')
            ->assertJsonPath('profil.timezone', 'Asia/Jakarta')
            ->assertJsonPath('profil.googleMapUrl', 'https://maps.app.goo.gl/x')
            ->assertJsonPath('profil.qualifications', [['degree' => 'S2 Profesi', 'university' => 'UI', 'year' => '2006']])
            ->assertJsonPath('profil.specialtyIds', [27])
            ->assertJsonPath('profil.specialtyLepas', ['Lama Sekali'])
            ->assertJsonPath('profil.clinics', [['id' => 46, 'name' => 'Klinik Sehat']])
            ->assertJsonPath('profil.signature', null)
            ->assertJsonPath('profil.status', 'ACTIVE');

        Http::assertSent(fn (Request $r) => $r->method() === 'GET' && str_ends_with($r->url(), '/api/v1/professionals/1070'));
    }

    public function test_super_mendapat_data_psikolog_mana_pun_dengan_tanda_tangan(): void
    {
        $this->fakeBackend(1071, ['signature' => 'data:image/png;base64,QUJD', 'contactNumber' => '+971 501234567']);

        $this->withSession($this->sesi('super', 1))->getJson('/dashboard/professionals/1071/profil/data')
            ->assertOk()
            ->assertJsonPath('bolehAdmin', true)
            ->assertJsonPath('profil.id', 1071)
            ->assertJsonPath('profil.signature', 'data:image/png;base64,QUJD')
            ->assertJsonPath('profil.hpKode', '+971')
            ->assertJsonPath('profil.hpNomor', '501234567');
    }

    public function test_daftar_spesialisasi_gagal_dimuat_jadi_null(): void
    {
        $this->fakeBackend(1070, [], ['*/api/v1/professionals/specialties' => Http::response(['message' => 'x'], 404)]);

        $this->withSession($this->sesi('psikolog'))->getJson('/dashboard/profil/data')
            ->assertOk()
            ->assertJsonPath('pilihanSpesialisasi', null)
            ->assertJsonPath('profil.specialtyIds', []);
    }

    public function test_profil_yang_tidak_boleh_dilihat_jadi_404(): void
    {
        $this->fakeBackend(1070, [], ['*/api/v1/professionals/1070' => Http::response(['title' => 'Forbidden'], 403)]);

        $this->withSession($this->sesi('psikolog'))->getJson('/dashboard/profil/data')
            ->assertNotFound()
            ->assertJsonPath('message', 'Profil psikolog ini tidak ditemukan.');
    }

    public function test_peran_lain_dipulangkan(): void
    {
        Http::fake();

        $this->withSession($this->sesi('admin'))->get('/dashboard/profil/data')->assertRedirect('/klinik');
        $this->withSession($this->sesi('admin'))->getJson('/dashboard/profil/data')->assertForbidden();
        $this->withSession($this->sesi('psikolog'))->get('/dashboard/professionals/1071/profil/data')->assertRedirect('/psikolog');
        $this->withSession($this->sesi('admin'))->post('/dashboard/professionals/1071/profil/data', ['data' => '{}'])->assertRedirect('/klinik');
        $this->withSession($this->sesi('psikolog'))->postJson('/dashboard/spesialisasi', ['label' => 'Baru'])->assertForbidden();

        Http::assertNothingSent();
    }

    // ── URL halaman lama ────────────────────────────────────────────────

    public function test_url_halaman_lama_dialihkan_ke_dashboard(): void
    {
        Http::fake();

        $this->withSession($this->sesi('psikolog'))->get('/dashboard/profil')->assertRedirect('/psikolog?profil=1');
        $this->withSession($this->sesi('super', 1))->get('/dashboard/professionals/1071/profil')->assertRedirect('/admin?profil=1071');
        $this->assertFalse(view()->exists('dashboard.profil-psikolog'));

        Http::assertNothingSent();
    }

    // ── Simpan ──────────────────────────────────────────────────────────

    public function test_psikolog_menyimpan_data_diri_saja(): void
    {
        $this->fakeBackend();

        $this->simpanSaya([
            'firstName' => 'Gisella', 'lastName' => 'Tani', 'email' => 'iseng@contoh.id', 'status' => 'INACTIVE',
            'hpKode' => '+62', 'hpNomor' => '0815 1473 6123', 'yearsOfExperience' => '10',
            'biography' => "Baris 1\r\nBaris 2", 'specialtyIds' => ['30', 27],
            'qualifications' => [
                ['degree' => 'S2', 'university' => 'UI', 'year' => '2006'],
                ['degree' => '', 'university' => '', 'year' => ''],
            ],
            'signature' => '',
        ])->assertOk()->assertJsonPath('ok', true)->assertJsonPath('profil.firstName', 'Gisella');

        Http::assertSent(fn (Request $r) => $r->method() === 'PATCH'
            && str_ends_with($r->url(), '/api/v1/professionals/1070')
            && $r->data() === [
                'firstName' => 'Gisella', 'lastName' => 'Tani', 'biography' => "Baris 1\nBaris 2", 'signature' => '',
                'contactNumber' => '+62 81514736123', 'yearsOfExperience' => 10, 'specialtyIds' => [30, 27],
                'qualifications' => [['degree' => 'S2', 'university' => 'UI', 'year' => 2006]],
            ]);
        Http::assertNotSent(fn (Request $r) => str_ends_with($r->url(), '/status'));
    }

    public function test_super_menyimpan_email_lalu_status_sesudah_data(): void
    {
        $this->fakeBackend(1071);

        $this->withSession($this->sesi('super', 1))->post('/dashboard/professionals/1071/profil/data', [
            'data' => json_encode(['firstName' => 'Dinni', 'email' => ' dinni@contoh.id ', 'status' => 'INACTIVE']),
        ])->assertOk()->assertJsonPath('ok', true);

        $this->assertSame(['PATCH /api/v1/professionals/1071', 'PATCH /api/v1/professionals/1071/status'], array_slice($this->urutan(), 0, 2));
        Http::assertSent(fn (Request $r) => $r->method() === 'PATCH' && str_ends_with($r->url(), '/1071')
            && $r->data() === ['firstName' => 'Dinni', 'email' => 'dinni@contoh.id']);
        Http::assertSent(fn (Request $r) => str_ends_with($r->url(), '/1071/status') && $r->data() === ['status' => 'INACTIVE']);
    }

    public function test_status_tidak_dikirim_bila_tidak_ada(): void
    {
        $this->fakeBackend(1071);

        $this->withSession($this->sesi('super', 1))->post('/dashboard/professionals/1071/profil/data', [
            'data' => json_encode(['firstName' => 'Dinni', 'status' => 'PENDING_ACTIVATION']),
        ])->assertOk();

        Http::assertNotSent(fn (Request $r) => str_ends_with($r->url(), '/status'));
    }

    public function test_galat_422_backend_diteruskan_per_kolom(): void
    {
        $this->fakeBackend(1070, [], ['*/api/v1/professionals/1070' => fn (Request $r) => $r->method() === 'PATCH'
            ? Http::response(['status' => 422, 'code' => 'validation_failed', 'fields' => [
                'firstName' => ['Nama ini sama dengan link klinik "Klinik Sehat". Pakai nama lain, misalnya dengan gelar.'],
                'qualifications.0.degree' => ['Gelar wajib diisi'],
            ]], 422)
            : Http::response($this->profilBackend(1070))]);

        $res = $this->simpanSaya(['firstName' => 'Klinik', 'lastName' => 'Sehat'])->assertStatus(422);

        $this->assertSame('Nama ini sama dengan link klinik "Klinik Sehat". Pakai nama lain, misalnya dengan gelar.', $res->json('errors')['firstName']);
        $this->assertSame('Gelar wajib diisi', $res->json('errors')['qualifications.0.degree']);
    }

    public function test_kode_negara_atau_pengalaman_salah_ditolak_tanpa_kirim(): void
    {
        Http::fake();

        $this->simpanSaya(['hpKode' => '62', 'hpNomor' => '811', 'yearsOfExperience' => 'sepuluh'])
            ->assertStatus(422)
            ->assertJsonPath('errors.contactNumber', 'Kode negara tidak dikenal.')
            ->assertJsonPath('errors.yearsOfExperience', 'Pengalaman diisi angka tahun.');

        Http::assertNothingSent();
    }

    public function test_data_yang_tidak_terbaca_ditolak(): void
    {
        Http::fake();

        $this->withSession($this->sesi('psikolog'))->post('/dashboard/profil/data', ['data' => '{rusak'])
            ->assertStatus(422)
            ->assertJsonPath('errors.umum', 'Isian tidak terbaca. Muat ulang halaman lalu coba lagi.');
        $this->withSession($this->sesi('psikolog'))->post('/dashboard/profil/data', [])->assertStatus(422);

        Http::assertNothingSent();
    }

    // ── Foto ────────────────────────────────────────────────────────────

    public function test_foto_diunggah_dulu_lalu_data_lalu_status(): void
    {
        $this->fakeBackend(1071);

        $this->withSession($this->sesi('super', 1))->post('/dashboard/professionals/1071/profil/data', [
            'data' => json_encode(['firstName' => 'Dinni', 'status' => 'INACTIVE']),
            'foto' => UploadedFile::fake()->createWithContent('foto.jpg', self::JPEG),
        ])->assertOk();

        $this->assertSame(
            ['POST /api/v1/professionals/1071/photo', 'PATCH /api/v1/professionals/1071', 'PATCH /api/v1/professionals/1071/status'],
            array_slice($this->urutan(), 0, 3),
        );
    }

    public function test_foto_ditolak_data_tidak_dikirim(): void
    {
        $this->fakeBackend(1070, [], ['*/api/v1/professionals/1070/photo' => Http::response(['status' => 422, 'fields' => ['file' => ['Foto harus JPG, PNG, atau WebP.']]], 422)]);

        $this->simpanSaya(['firstName' => 'Gisella'], ['foto' => UploadedFile::fake()->createWithContent('foto.png', self::PNG)])
            ->assertStatus(422)
            ->assertJsonPath('errors.foto', 'Foto harus JPG, PNG, atau WebP.');

        Http::assertNotSent(fn (Request $r) => $r->method() === 'PATCH');
    }

    public function test_hapus_foto(): void
    {
        $this->fakeBackend(1070, [], ['*/api/v1/professionals/1070/photo' => Http::response(null, 204)]);

        $this->simpanSaya(['firstName' => 'Gisella'], ['hapus_foto' => '1'])->assertOk();

        Http::assertSent(fn (Request $r) => $r->method() === 'DELETE' && str_ends_with($r->url(), '/api/v1/professionals/1070/photo'));
    }

    public function test_bukan_gambar_ditolak_sebelum_dikirim(): void
    {
        Http::fake();

        $this->simpanSaya(['firstName' => 'Gisella'], ['foto' => UploadedFile::fake()->create('cv.pdf', 10, 'application/pdf')])
            ->assertStatus(422)
            ->assertJsonPath('errors.foto', 'Foto harus JPG, PNG, atau WebP.');

        Http::assertNothingSent();
    }

    public function test_nama_berkas_asli_klien_tidak_diteruskan(): void
    {
        $this->fakeBackend();

        $this->simpanSaya(['firstName' => 'Gisella'], ['foto' => UploadedFile::fake()->createWithContent('KTP rahasia.jpg', self::JPEG)])
            ->assertOk();

        Http::assertSent(function (Request $r) {
            if ($r->method() !== 'POST' || ! str_ends_with($r->url(), '/photo')) {
                return false;
            }
            $bagian = collect($r->data())->firstWhere('name', 'file');
            $this->assertSame('foto.jpg', $bagian['filename'] ?? null);
            $this->assertStringNotContainsString('rahasia', json_encode($r->data()));

            return true;
        });
    }

    public function test_foto_tersimpan_tetapi_data_gagal_memberi_tahu(): void
    {
        $this->fakeBackend(1070, [], ['*/api/v1/professionals/1070' => fn (Request $r) => $r->method() === 'PATCH'
            ? Http::response(['status' => 422, 'fields' => ['gender' => ['Pilih gender']]], 422)
            : Http::response($this->profilBackend(1070))]);

        $this->simpanSaya(['gender' => 'x'], ['foto' => UploadedFile::fake()->createWithContent('foto.jpg', self::JPEG)])
            ->assertStatus(422)
            ->assertJsonPath('errors.gender', 'Pilih gender')
            ->assertJsonPath('errors.umum', 'Foto sudah tersimpan, tetapi data lain belum.')
            ->assertJsonPath('fotoTersimpan', true);
    }

    // ── Spesialisasi baru ───────────────────────────────────────────────

    public function test_super_membuat_spesialisasi_baru(): void
    {
        Http::fake(['*/api/v1/professionals/specialties' => Http::response(['id' => 88, 'label' => 'Psikolog Anak'], 201)]);

        $this->withSession($this->sesi('super', 1))->postJson('/dashboard/spesialisasi', ['label' => '  Psikolog   Anak '])
            ->assertOk()
            ->assertJson(['ok' => true, 'spesialisasi' => ['id' => 88, 'label' => 'Psikolog Anak']]);

        Http::assertSent(fn (Request $r) => $r->method() === 'POST'
            && str_ends_with($r->url(), '/api/v1/professionals/specialties')
            && $r->data() === ['label' => 'Psikolog Anak']);
    }

    public function test_label_spesialisasi_salah_tidak_dikirim(): void
    {
        Http::fake();

        $this->withSession($this->sesi('super', 1))->postJson('/dashboard/spesialisasi', ['label' => 'A'])
            ->assertStatus(422)
            ->assertJsonPath('errors.label', 'Nama spesialisasi 2–60 karakter.');

        Http::assertNothingSent();
    }

    public function test_galat_backend_spesialisasi_diteruskan(): void
    {
        Http::fake(['*/api/v1/professionals/specialties' => Http::response(['status' => 422, 'fields' => ['label' => ['Nama spesialisasi 2–60 karakter, tanpa < atau >']]], 422)]);

        $this->withSession($this->sesi('super', 1))->postJson('/dashboard/spesialisasi', ['label' => '<b>Ab</b>'])
            ->assertStatus(422)
            ->assertJsonPath('errors.label', 'Nama spesialisasi 2–60 karakter, tanpa < atau >');
    }

    public function test_spesialisasi_terpilih_cocokkan_id_lalu_label(): void
    {
        $pilihan = [['id' => 27, 'label' => 'Psikolog'], ['id' => 30, 'label' => 'Psikoterapis']];
        [$dipilih, $lepas] = ProfilPsikologController::spesialisasiTerpilih([
            ['id' => 27, 'label' => 'Psikolog'],
            ['id' => null, 'label' => 'psikoterapis'],
            ['id' => 99, 'label' => 'Hilang'],
            ['id' => 27, 'label' => 'Psikolog'],
        ], $pilihan);

        $this->assertSame([27, 30], $dipilih);
        $this->assertSame(['Hilang'], $lepas);
    }
}
```

- [ ] **Step 2: Run them and see them fail.** Run the FE command with `--filter 'NomorHpTest|ProfilPsikologTest'`.

Expected:
- FAIL `Class "App\Support\NomorHp" not found`.
- 404/405 for `/dashboard/profil/data`.

- [ ] **Step 3: Implement.**

Create `app/Support/NomorHp.php`:

```php
<?php

namespace App\Support;

/**
 * Nomor HP dalam format KiviCare: "+{kode negara} {nomor tanpa 0 di depan}", mis.
 * "+62 8545345236". Form lama menyimpan "081514736123" tanpa kode, dan KiviCare
 * menampilkannya sebagai nomor AS — modal profil selalu menyimpan dengan kode.
 */
final class NomorHp
{
    /**
     * Data lama → [kode, nomor] untuk modal.
     * "+62 811…" → [+62, 811…]; "0811…" → [+62, 811…]; "62811…" → [+62, 811…];
     * selain itu [+62, angkanya saja].
     *
     * @return array{0: string, 1: string}
     */
    public static function pecah(?string $mentah): array
    {
        $teks = trim((string) $mentah);
        if (preg_match('/^\+([1-9][0-9]{0,3})\s+(.+)$/', $teks, $m) === 1) {
            return ['+'.$m[1], ltrim((string) preg_replace('/\D+/', '', $m[2]), '0')];
        }

        $angka = (string) preg_replace('/\D+/', '', $teks);
        if (str_starts_with($angka, '0')) {
            return ['+62', ltrim($angka, '0')];
        }
        if (str_starts_with($angka, '62')) {
            return ['+62', ltrim(substr($angka, 2), '0')];
        }

        return ['+62', $angka];
    }

    /** [kode, nomor] → "+62 811…"; "" bila nomornya kosong; null bila kodenya tidak sah. */
    public static function gabung(string $kode, string $nomor): ?string
    {
        $nomor = ltrim((string) preg_replace('/\D+/', '', $nomor), '0');
        if ($nomor === '') {
            return '';
        }
        $kode = trim($kode);
        if (preg_match('/^\+[1-9][0-9]{0,3}$/', $kode) !== 1) {
            return null;
        }

        return "{$kode} {$nomor}";
    }
}
```

Replace `app/Http/Controllers/ProfilPsikologController.php` entirely with:

```php
<?php

namespace App\Http\Controllers;

use App\Services\ApiException;
use App\Services\BookingApi;
use App\Services\PraktiquApi;
use App\Support\NomorHp;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Validator;

/**
 * Data untuk modal profil psikolog di dashboard
 * (resources/views/dashboard/partials/modal-profil.blade.php, komponennya
 * public/js/modal-profil.js).
 *
 * Psikolog membaca dan mengubah data dirinya sendiri (/dashboard/profil/data,
 * id dari sesi). Super admin membaca dan mengubah profil psikolog mana pun
 * (/dashboard/professionals/{id}/profil/data), termasuk email dan status, dan
 * boleh membuat spesialisasi baru. Peran lain dipulangkan middleware
 * staff:<peran>; backend menegakkan aturan yang sama.
 *
 * Urutan simpan: foto (unggah/hapus) dulu, lalu PATCH data, lalu status
 * (super, bila dikirim). Halaman lama /dashboard/profil dan
 * /dashboard/professionals/{id}/profil dialihkan ke dashboard, yang membuka
 * modalnya dari ?profil=.
 */
class ProfilPsikologController extends Controller
{
    /** Kolom teks dari modal yang diteruskan apa adanya ke PATCH backend. */
    private const KOLOM_TEKS = [
        'firstName', 'lastName', 'gender', 'dateOfBirth', 'biography', 'timezone',
        'address', 'city', 'country', 'postalCode', 'googleMapUrl', 'signature',
    ];

    private const ISIAN_RUSAK = 'Isian tidak terbaca. Muat ulang halaman lalu coba lagi.';

    public function __construct(private readonly PraktiquApi $api) {}

    // ── URL halaman lama → dashboard ────────────────────────────────────

    public function alihkanSaya(): RedirectResponse
    {
        return redirect(AuthController::ROLE_DEST['psikolog'].'?profil=1');
    }

    public function alihkanPsikolog(string $id): RedirectResponse
    {
        return redirect(AuthController::ROLE_DEST['super'].'?profil='.$id);
    }

    // ── Baca ────────────────────────────────────────────────────────────

    public function dataSaya(): JsonResponse
    {
        return $this->data(self::idSaya(), false);
    }

    public function dataPsikolog(string $id): JsonResponse
    {
        return $this->data($id, true);
    }

    private function data(string $id, bool $admin): JsonResponse
    {
        try {
            $p = $this->api->get("api/v1/professionals/{$id}");
        } catch (ApiException $e) {
            return self::galatBaca($e);
        }
        $pilihan = $this->pilihanSpesialisasi();

        return response()->json([
            'profil' => self::profil(is_array($p) ? $p : [], $pilihan),
            // null = daftar gagal dimuat: modal tidak mengirim spesialisasi, supaya
            // pilihan lama tidak terhapus diam-diam.
            'pilihanSpesialisasi' => $pilihan,
            'bolehAdmin' => $admin,
        ]);
    }

    /**
     * Detail psikolog dari backend → isian modal.
     *
     * @param  array<string, mixed>  $p
     * @param  array<int, array{id: int, label: string}>|null  $pilihan
     * @return array<string, mixed>
     */
    public static function profil(array $p, ?array $pilihan): array
    {
        $teks = fn (string $k) => is_string($p[$k] ?? null) ? $p[$k] : '';
        [$kode, $nomor] = NomorHp::pecah(is_string($p['contactNumber'] ?? null) ? $p['contactNumber'] : null);
        [$dipilih, $lepas] = self::spesialisasiTerpilih(
            is_array($p['specialtyItems'] ?? null) ? $p['specialtyItems'] : [],
            $pilihan ?? [],
        );

        $namaDepan = $teks('firstName');
        $namaBelakang = $teks('lastName');
        if ($namaDepan === '' && $namaBelakang === '') {
            [$namaDepan, $namaBelakang] = array_pad(explode(' ', trim($teks('fullName')), 2), 2, '');
        }

        // KiviCare menyimpan pengalaman sebagai teks ("10"); data lama kadang "10 tahun".
        $pengalaman = preg_match('/^\s*(\d{1,2})/', (string) ($p['yearsOfExperience'] ?? ''), $m) === 1 ? $m[1] : '';

        $kualifikasi = [];
        foreach (is_array($p['qualificationItems'] ?? null) ? $p['qualificationItems'] : [] as $q) {
            if (! is_array($q)) {
                continue;
            }
            $kualifikasi[] = [
                'degree' => is_scalar($q['degree'] ?? null) ? (string) $q['degree'] : '',
                'university' => is_scalar($q['university'] ?? null) ? (string) $q['university'] : '',
                'year' => is_numeric($q['year'] ?? null) ? (string) (int) $q['year'] : '',
            ];
        }

        $klinik = [];
        foreach (is_array($p['clinics'] ?? null) ? $p['clinics'] : [] as $c) {
            if (is_array($c) && is_numeric($c['id'] ?? null)) {
                $klinik[] = ['id' => (int) $c['id'], 'name' => is_string($c['name'] ?? null) ? $c['name'] : ''];
            }
        }

        return [
            'id' => (int) ($p['id'] ?? 0),
            'firstName' => $namaDepan,
            'lastName' => $namaBelakang,
            'email' => $teks('email'),
            'photoUrl' => is_string($p['photoUrl'] ?? null) ? $p['photoUrl'] : null,
            'hpKode' => $kode,
            'hpNomor' => $nomor,
            'dateOfBirth' => $teks('dateOfBirth'),
            'gender' => in_array($p['gender'] ?? null, ['male', 'female', 'other'], true) ? $p['gender'] : '',
            'yearsOfExperience' => $pengalaman,
            'biography' => BookingApi::teksBio($p['biography'] ?? null),
            'timezone' => $teks('timezone'),
            'signature' => is_string($p['signature'] ?? null) ? $p['signature'] : null,
            'address' => $teks('address'),
            'city' => $teks('city'),
            'country' => $teks('country'),
            'postalCode' => $teks('postalCode'),
            'googleMapUrl' => $teks('googleMapUrl'),
            'qualifications' => $kualifikasi,
            'specialtyIds' => $dipilih,
            'specialtyLepas' => $lepas,
            'status' => in_array($p['status'] ?? null, ['ACTIVE', 'INACTIVE', 'PENDING_ACTIVATION'], true) ? $p['status'] : 'ACTIVE',
            'clinics' => $klinik,
        ];
    }

    /**
     * Item spesialisasi psikolog → id yang terpilih, dan label yang tidak ada
     * di daftar (akan dilepas saat disimpan). Cocokkan id dulu, lalu label
     * tanpa beda huruf besar/kecil — entri lama kadang hanya punya label.
     *
     * @param  array<int, array{id?: mixed, label?: mixed}>  $items
     * @param  array<int, array{id: int, label: string}>  $pilihan
     * @return array{0: list<int>, 1: list<string>}
     */
    public static function spesialisasiTerpilih(array $items, array $pilihan): array
    {
        $idSah = array_map(fn ($o) => (int) $o['id'], $pilihan);
        $menurutLabel = [];
        foreach ($pilihan as $o) {
            $menurutLabel[mb_strtolower(trim((string) $o['label']))] = (int) $o['id'];
        }

        $dipilih = [];
        $lepas = [];
        foreach ($items as $it) {
            $id = is_numeric($it['id'] ?? null) ? (int) $it['id'] : null;
            $label = trim((string) ($it['label'] ?? ''));
            if ($id !== null && in_array($id, $idSah, true)) {
                $dipilih[] = $id;
            } elseif (isset($menurutLabel[mb_strtolower($label)])) {
                $dipilih[] = $menurutLabel[mb_strtolower($label)];
            } elseif ($label !== '') {
                $lepas[] = $label;
            }
        }

        return [array_values(array_unique($dipilih)), $lepas];
    }

    // ── Simpan ──────────────────────────────────────────────────────────

    public function simpanSaya(Request $request): JsonResponse
    {
        return $this->simpan($request, self::idSaya(), false);
    }

    public function simpanPsikolog(Request $request, string $id): JsonResponse
    {
        return $this->simpan($request, $id, true);
    }

    private function simpan(Request $request, string $id, bool $admin): JsonResponse
    {
        $v = Validator::make($request->all(), [
            // Tanda tangan ≤ 200 KB ditambah isian lain.
            'data' => ['required', 'string', 'max:400000'],
            'foto' => ['nullable', 'file', 'mimes:jpg,jpeg,png,webp', 'max:2048'],
            'hapus_foto' => ['nullable', 'in:1'],
        ], [
            'foto.mimes' => 'Foto harus JPG, PNG, atau WebP.',
            'foto.max' => 'Ukuran foto maksimal 2 MB.',
            'foto.file' => 'Foto gagal dibaca. Pilih ulang berkasnya.',
        ]);
        if ($v->fails()) {
            $e = $v->errors();

            return self::galat422($e->has('foto') ? ['foto' => $e->first('foto')] : ['umum' => self::ISIAN_RUSAK]);
        }

        $data = json_decode((string) $request->input('data'), true);
        if (! is_array($data)) {
            return self::galat422(['umum' => self::ISIAN_RUSAK]);
        }

        [$body, $status, $galat] = self::susunBody($data, $admin);
        if ($galat !== []) {
            return self::galat422($galat);
        }

        // Foto dulu: kalau ditolak, data lain belum terkirim dan cukup satu hal
        // yang diperbaiki.
        $adaFoto = $request->hasFile('foto') || $request->input('hapus_foto') === '1';
        $galatFoto = $this->fotoDulu($request, $id);
        if ($galatFoto !== null) {
            return self::galat422(['foto' => $galatFoto]);
        }
        $catatanFoto = $adaFoto ? ['fotoTersimpan' => true] : [];

        try {
            $this->api->call('PATCH', "api/v1/professionals/{$id}", [], $body);
        } catch (ApiException $e) {
            $galat = self::galatBackend($e);
            if ($adaFoto) {
                // Tanpa catatan ini psikolog mengira fotonya juga gagal.
                $galat['umum'] = 'Foto sudah tersimpan, tetapi data lain belum.';
            }

            return self::galat422($galat, $e->status === 401 ? 401 : 422, $catatanFoto);
        }

        if ($status !== null) {
            try {
                $this->api->call('PATCH', "api/v1/professionals/{$id}/status", [], ['status' => $status]);
            } catch (ApiException $e) {
                return self::galat422(['status' => 'Data tersimpan, tetapi status belum berubah. Coba lagi.'], $e->status === 401 ? 401 : 422, $catatanFoto);
            }
        }

        try {
            $p = $this->api->get("api/v1/professionals/{$id}");
        } catch (ApiException) {
            return response()->json(['ok' => true, 'profil' => null]);
        }

        return response()->json(['ok' => true, 'profil' => self::profil(is_array($p) ? $p : [], $this->pilihanSpesialisasi())]);
    }

    /**
     * Isian modal → [body PATCH backend, status (super, bila dikirim), galat yang
     * bisa ditolak tanpa bertanya ke backend]. Email dan status dari psikolog
     * dibuang: keduanya hanya milik super admin.
     *
     * @param  array<string, mixed>  $data
     * @return array{0: array<string, mixed>, 1: ?string, 2: array<string, string>}
     */
    public static function susunBody(array $data, bool $admin): array
    {
        $teks = fn ($v) => is_scalar($v) ? trim((string) $v) : '';
        $body = [];
        $galat = [];

        foreach (self::KOLOM_TEKS as $k) {
            if (is_string($data[$k] ?? null)) {
                // Peramban mengirim baris baru sebagai CRLF; samakan jadi LF supaya
                // satu baris baru tidak dihitung dua terhadap batas 2000.
                $body[$k] = $k === 'biography' ? str_replace(["\r\n", "\r"], "\n", $data[$k]) : $data[$k];
            }
        }

        if (array_key_exists('hpKode', $data) || array_key_exists('hpNomor', $data)) {
            $hp = NomorHp::gabung($teks($data['hpKode'] ?? ''), $teks($data['hpNomor'] ?? ''));
            if ($hp === null) {
                $galat['contactNumber'] = 'Kode negara tidak dikenal.';
            } else {
                $body['contactNumber'] = $hp;
            }
        }

        if (array_key_exists('yearsOfExperience', $data)) {
            $x = $teks($data['yearsOfExperience']);
            if ($x === '') {
                $body['yearsOfExperience'] = null;
            } elseif (ctype_digit($x) && strlen($x) <= 3) {
                $body['yearsOfExperience'] = (int) $x;
            } else {
                $galat['yearsOfExperience'] = 'Pengalaman diisi angka tahun.';
            }
        }

        if (is_array($data['specialtyIds'] ?? null)) {
            $body['specialtyIds'] = array_values(array_map('intval', array_filter($data['specialtyIds'], 'is_numeric')));
        }

        if (is_array($data['qualifications'] ?? null)) {
            $baris = [];
            foreach ($data['qualifications'] as $q) {
                if (! is_array($q)) {
                    continue;
                }
                $gelar = $teks($q['degree'] ?? '');
                $kampus = $teks($q['university'] ?? '');
                $tahun = $teks($q['year'] ?? '');
                if ($gelar === '' && $kampus === '' && $tahun === '') {
                    continue; // baris kosong dari tombol "+ Tambah"
                }
                $baris[] = ['degree' => $gelar, 'university' => $kampus, 'year' => ctype_digit($tahun) ? (int) $tahun : null];
            }
            $body['qualifications'] = $baris;
        }

        $status = null;
        if ($admin) {
            if (is_string($data['email'] ?? null)) {
                $body['email'] = trim($data['email']);
            }
            if (in_array($data['status'] ?? null, ['ACTIVE', 'INACTIVE'], true)) {
                $status = $data['status'];
            }
        }

        return [$body, $status, $galat];
    }

    /** Unggah atau hapus foto. null = beres (atau tidak ada yang diminta). */
    private function fotoDulu(Request $request, string $id): ?string
    {
        $url = rtrim(config('praktiqu.base'), '/')."/api/v1/professionals/{$id}/photo";

        if ($request->hasFile('foto')) {
            /** @var UploadedFile $foto */
            $foto = $request->file('foto');
            // Nama berkas asli klien tidak diteruskan: bisa memuat data pribadi
            // dan menjadi bagian URL publik. Berkas dibuka ulang di dalam closure:
            // kirimMentah() bisa memanggilnya dua kali (sebelum dan sesudah refresh token).
            $res = $this->api->kirimMentah(fn (?string $bearer) => Http::timeout(60)
                ->withToken((string) $bearer)
                ->withHeaders(PraktiquApi::headerIpKlien())
                ->attach('file', fopen($foto->getRealPath(), 'r'), 'foto.'.($foto->guessExtension() ?: 'jpg'))
                ->post($url));
        } elseif ($request->input('hapus_foto') === '1') {
            $res = $this->api->kirimMentah(fn (?string $bearer) => Http::timeout(30)
                ->withToken((string) $bearer)
                ->withHeaders(PraktiquApi::headerIpKlien())
                ->delete($url));
        } else {
            return null;
        }

        if ($res->successful()) {
            return null;
        }
        if ($res->status() === 401) {
            return 'Sesi Anda berakhir. Silakan masuk lagi.';
        }
        $pesan = $res->json('fields.file.0');

        return is_string($pesan) && $pesan !== '' ? $pesan : 'Foto belum bisa disimpan. Coba lagi.';
    }

    // ── Spesialisasi baru (super admin) ─────────────────────────────────

    public function buatSpesialisasi(Request $request): JsonResponse
    {
        $mentah = $request->input('label');
        $label = is_string($mentah) ? trim((string) preg_replace('/\s+/u', ' ', $mentah)) : '';
        $panjang = mb_strlen($label);
        if ($panjang < 2 || $panjang > 60) {
            return self::galat422(['label' => 'Nama spesialisasi 2–60 karakter.']);
        }

        try {
            $s = $this->api->call('POST', 'api/v1/professionals/specialties', [], ['label' => $label]);
        } catch (ApiException $e) {
            $galat = self::galatBackend($e);

            return self::galat422(['label' => $galat['label'] ?? 'Spesialisasi belum bisa dibuat. Coba lagi.'], $e->status === 401 ? 401 : 422);
        }

        return response()->json(['ok' => true, 'spesialisasi' => [
            'id' => (int) (is_array($s) ? ($s['id'] ?? 0) : 0),
            'label' => is_array($s) && is_string($s['label'] ?? null) ? $s['label'] : $label,
        ]]);
    }

    // ── Bantuan ─────────────────────────────────────────────────────────

    private static function idSaya(): string
    {
        $id = (string) (AuthController::validProfile()['professionalId'] ?? '');
        abort_unless(preg_match('/^[1-9][0-9]*$/', $id) === 1, 404);

        return $id;
    }

    /** @return array<int, array{id: int, label: string}>|null null bila gagal dimuat */
    private function pilihanSpesialisasi(): ?array
    {
        try {
            $res = $this->api->get('api/v1/professionals/specialties');
        } catch (ApiException) {
            return null;
        }
        // PraktiquApi::get() sudah membuka pembungkus {data: [...]}; terima kedua bentuk.
        $rows = is_array($res) ? (is_array($res['data'] ?? null) ? $res['data'] : $res) : [];

        return array_values(array_map(
            fn ($o) => ['id' => (int) $o['id'], 'label' => (string) $o['label']],
            array_filter($rows, fn ($o) => is_array($o) && is_numeric($o['id'] ?? null) && is_string($o['label'] ?? null)),
        ));
    }

    private static function galatBaca(ApiException $e): JsonResponse
    {
        return match (true) {
            $e->status === 401 => response()->json(['message' => 'Sesi Anda berakhir. Silakan masuk lagi.'], 401),
            in_array($e->status, [403, 404], true) => response()->json(['message' => 'Profil psikolog ini tidak ditemukan.'], 404),
            default => response()->json(['message' => 'Profil tidak bisa dimuat. Coba lagi.'], 503),
        };
    }

    /**
     * `fields` backend → pesan pertama per kolom, dengan nama kolom backend
     * (modal memakai nama yang sama). Tanpa `fields` → satu galat umum.
     *
     * @return array<string, string>
     */
    private static function galatBackend(ApiException $e): array
    {
        $fields = is_array($e->body) && is_array($e->body['fields'] ?? null) ? $e->body['fields'] : [];
        $out = [];
        foreach ($fields as $kolom => $pesan) {
            $teks = is_array($pesan) ? (string) ($pesan[0] ?? '') : (string) $pesan;
            if ($teks !== '') {
                $out[(string) $kolom] = $teks;
            }
        }
        if ($out !== []) {
            return $out;
        }

        $judul = is_array($e->body) && is_string($e->body['title'] ?? null) ? $e->body['title'] : null;

        return ['umum' => match (true) {
            $e->status === 0 => 'Server tidak bisa dihubungi. Coba lagi.',
            $e->status === 401 => 'Sesi Anda berakhir. Silakan masuk lagi.',
            $e->status === 403 => 'Anda tidak boleh mengubah sebagian isian ini.',
            $e->status === 409 && $judul !== null => "Profil belum bisa disimpan: {$judul}",
            default => 'Profil belum bisa disimpan. Coba lagi.',
        }];
    }

    /**
     * @param  array<string, string>  $galat
     * @param  array<string, mixed>  $tambahan
     */
    private static function galat422(array $galat, int $kode = 422, array $tambahan = []): JsonResponse
    {
        return response()->json(['ok' => false, 'errors' => $galat] + $tambahan, $kode);
    }
}
```

`routes/web.php`: replace both profile groups, from the comment line `// Profil psikolog (bio, spesialisasi, nomor HP, foto). Psikolog untuk dirinya` down to the `});` that closes the `staff:super` group with `simpanMilikPsikolog`, with:

```php
// Profil psikolog — modal di dashboard (partial dashboard.partials.modal-profil,
// lihat ProfilPsikologController). Psikolog untuk dirinya sendiri — id-nya dari
// sesi, bukan dari URL — di luar grup staff:any dengan alasan yang sama seperti
// pengaturan kalender di atas. URL halaman lama dialihkan ke dashboard, yang
// lalu membuka modalnya dari ?profil=.
Route::middleware('staff:psikolog')->group(function () {
    Route::get('/dashboard/profil', [ProfilPsikologController::class, 'alihkanSaya'])->name('profil.saya');
    Route::get('/dashboard/profil/data', [ProfilPsikologController::class, 'dataSaya'])->name('profil.saya.data');
    Route::post('/dashboard/profil/data', [ProfilPsikologController::class, 'simpanSaya'])->name('profil.saya.simpan');
});
// Super admin, psikolog mana pun — dari tombol Profil di tabel Professionals.
Route::middleware('staff:super')->group(function () {
    Route::get('/dashboard/professionals/{id}/profil', [ProfilPsikologController::class, 'alihkanPsikolog'])
        ->whereNumber('id')->name('profil.psikolog');
    Route::get('/dashboard/professionals/{id}/profil/data', [ProfilPsikologController::class, 'dataPsikolog'])
        ->whereNumber('id')->name('profil.psikolog.data');
    Route::post('/dashboard/professionals/{id}/profil/data', [ProfilPsikologController::class, 'simpanPsikolog'])
        ->whereNumber('id')->name('profil.psikolog.simpan');
    // Spesialisasi baru (ketik lalu Enter di modal) — super admin saja.
    Route::post('/dashboard/spesialisasi', [ProfilPsikologController::class, 'buatSpesialisasi'])->name('spesialisasi.buat');
});
```

Delete the old view:

```bash
git rm resources/views/dashboard/profil-psikolog.blade.php
```

- [ ] **Step 4: Run them and see them pass, plus the entry-point test that still uses the old link.**
  - `--filter 'NomorHpTest|ProfilPsikologTest|ProfilPsikologMasukTest|BookingFotoPsikologTest'`: all PASS. `ProfilPsikologMasukTest` still passes: the Settings link now redirects to `/psikolog?profil=1`.
  - `/bin/grep -rn "profil-psikolog\|milikSaya\|milikPsikolog" app routes resources tests`: no hits.

- [ ] **Step 5: Commit**

```bash
git add app/Support/NomorHp.php app/Http/Controllers/ProfilPsikologController.php routes/web.php tests/Unit/NomorHpTest.php tests/Feature/ProfilPsikologTest.php
git commit -m "feat(profil): endpoint JSON untuk modal profil psikolog; halaman lama dialihkan ke dashboard

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 6: FE: the `modalProfil()` Alpine component (`public/js/modal-profil.js`)

**Files:**
- Create: `public/js/modal-profil.js`
- Test: `tests/js/modal-profil.test.mjs`

**Interfaces:**
- Consumes: the Task 5 endpoints and JSON shapes.
- Produces:
  - `window.ModalProfil = { KODE_HP, MAKS_KUALIFIKASI, MAKS_FOTO, targetDariUrl(search, peran), urlTanpaProfil(href), alamatData(target), daftarZonaWaktu(sekarang), susunData(p, statusAwal, opsi) }`.
  - `window.modalProfil(peran: 'psikolog'|'super')`: an Alpine data object. The markup in Task 7 relies on these members:
    - state: `peran`, `KODE_HP`, `MAKS_KUALIFIKASI`, `terbuka`, `memuat`, `menyimpan`, `galatMuat`, `p`, `pilihan`, `bolehAdmin`, `galat`, `statusAwal`, `cariSpesialisasi`, `membuatSpesialisasi`, `ttdGaris`, `klinikDibuka`;
    - getters: `namaLengkap`, `inisial`, `fotoTampil`, `kodeHp`, `zonaWaktu`, `labelStatus`, `tglMaks`, `tahunMaks`, `spesialisasiTerpilih`, `saranSpesialisasi`, `galatKualifikasi`, `adaPerubahan`;
    - methods:
      - `buka(target)`, `tutup()`, `simpan()`;
      - `pilihFoto(e)`, `buangFoto()`;
      - `pilihSpesialisasi(id)`, `lepasSpesialisasi(id)`, `enterSpesialisasi()`;
      - `tambahKualifikasi()`, `hapusKualifikasi(i)`;
      - `ttdMulai(e)`, `ttdGerak(e)`, `ttdSelesai()`, `ttdUndo()`, `ttdClear()`, `gambarUlangTtd()`;
      - `sinkronKlinik(klinikPsikolog, klinikDaftar, klinikGalat)`.
  - It dispatches the window event `pq-profil-tersimpan` with `detail: { id, nama, status }` after a save.
  - `target` is `{ mode: 'saya' }` or `{ mode: 'psikolog', id: number }`.

- [ ] **Step 1: Write the failing test** — `tests/js/modal-profil.test.mjs`:

```js
// tests/js/modal-profil.test.mjs
// Komponen Alpine modalProfil() dari public/js/modal-profil.js, dijalankan apa
// adanya dengan fetch palsu yang meniru ProfilPsikologController. Yang diuji:
// target dari ?profil=, muat profil, isi yang dikirim saat simpan (per peran),
// spesialisasi baru (super), kualifikasi, foto, tanda tangan, dan sinkron klinik.
// Jalankan: node tests/js/modal-profil.test.mjs

import { readFileSync } from 'node:fs';
import { runInThisContext } from 'node:vm';

globalThis.window = globalThis;
globalThis.document = { querySelector: (s) => (s === 'meta[name="csrf-token"]' ? { content: 'csrf-uji' } : null) };
let setuju = true;
globalThis.confirm = () => setuju;
const kejadian = [];
globalThis.dispatchEvent = (e) => { kejadian.push(e); return true; };
globalThis.Image = class { constructor() { this.complete = false; } set src(v) { this._src = v; this.complete = true; } get src() { return this._src; } };

let permintaan = [];
let jawab = () => ({ status: 200, body: {} });
globalThis.fetch = (url, init = {}) => {
  permintaan.push({ url: String(url), method: init.method || 'GET', body: init.body, headers: init.headers || {} });
  const { status, body } = jawab(String(url), init);
  return Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body });
};

runInThisContext(readFileSync(new URL('../../public/js/modal-profil.js', import.meta.url), 'utf8'));
const MP = globalThis.ModalProfil;

let gagal = 0;
const cek = (nama, ok, info = '') => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${nama}${ok ? '' : '  ' + info}`);
  if (!ok) gagal++;
};
const sama = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const PROFIL = {
  id: 1070, firstName: 'Gisella', lastName: 'Tani', email: 'g@contoh.id', photoUrl: null,
  hpKode: '+62', hpNomor: '81514736123', dateOfBirth: '1990-05-01', gender: 'female', yearsOfExperience: '10',
  biography: 'Halo', timezone: 'Asia/Jakarta', signature: null, address: '', city: 'Bandung', country: 'Indonesia',
  postalCode: '', googleMapUrl: '', qualifications: [{ degree: 'S2', university: 'UI', year: '2006' }],
  specialtyIds: [27], specialtyLepas: [], status: 'ACTIVE', clinics: [{ id: 46, name: 'Klinik Sehat' }],
};
const PILIHAN = [{ id: 27, label: 'Psikolog' }, { id: 30, label: 'Psikoterapis' }];
const jawabanGet = (bolehAdmin, ubah = {}) => ({ profil: { ...structuredClone(PROFIL), ...ubah }, pilihanSpesialisasi: structuredClone(PILIHAN), bolehAdmin });
const berhasil = (ubah = {}) => () => ({ status: 200, body: { ok: true, profil: { ...PROFIL, ...ubah } } });
const dataTerkirim = () => JSON.parse(permintaan.at(-1).body.get('data'));
const kanvasPalsu = () => {
  const ctx = new Proxy({}, { get: () => () => {}, set: () => true });
  return {
    width: 360, height: 120, getContext: () => ctx, setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 360, height: 120 }),
    toDataURL: () => 'data:image/png;base64,QUJD',
  };
};
async function bukaSebagai(peran, bolehAdmin, ubah = {}) {
  const m = globalThis.modalProfil(peran);
  jawab = () => ({ status: 200, body: jawabanGet(bolehAdmin, ubah) });
  await m.buka(peran === 'psikolog' ? { mode: 'saya' } : { mode: 'psikolog', id: PROFIL.id });
  return m;
}

// ── Bantuan murni ──
cek('daftar kode negara sesuai spec', sama(MP.KODE_HP, ['+62', '+60', '+65', '+61', '+1', '+44', '+81', '+82', '+86', '+91', '+966', '+971', '+31', '+49', '+33']));
cek('psikolog ?profil=1 → profil sendiri', sama(MP.targetDariUrl('?profil=1', 'psikolog'), { mode: 'saya' }));
cek('super ?profil=1071 → psikolog 1071', sama(MP.targetDariUrl('?profil=1071', 'super'), { mode: 'psikolog', id: 1071 }));
cek('super ?profil=abc → tidak ada', MP.targetDariUrl('?profil=abc', 'super') === null);
cek('tanpa ?profil → tidak ada', MP.targetDariUrl('?view=x', 'psikolog') === null);
cek('peran lain → tidak ada', MP.targetDariUrl('?profil=1', 'admin') === null);
cek('URL dibersihkan dari profil saja', MP.urlTanpaProfil('https://x.id/admin?profil=1071&a=b#k') === '/admin?a=b#k', MP.urlTanpaProfil('https://x.id/admin?profil=1071&a=b#k'));
cek('alamat data psikolog sendiri', MP.alamatData({ mode: 'saya' }) === '/dashboard/profil/data');
cek('alamat data psikolog lain (super)', MP.alamatData({ mode: 'psikolog', id: 1071 }) === '/dashboard/professionals/1071/profil/data');
cek('zona waktu tersimpan yang tak terdaftar tetap jadi pilihan', MP.daftarZonaWaktu('Asia/Saigon_Lama')[0] === 'Asia/Saigon_Lama');
cek('zona waktu dari Intl', MP.daftarZonaWaktu('').includes('Asia/Jakarta'));

// ── Psikolog: buka dan simpan ──
{
  const m = await bukaSebagai('psikolog', false);
  cek('buka memuat GET /dashboard/profil/data', permintaan.at(-1).url === '/dashboard/profil/data' && permintaan.at(-1).method === 'GET');
  cek('modal terbuka, isian terisi', m.terbuka && !m.memuat && m.p.firstName === 'Gisella' && m.bolehAdmin === false);
  cek('belum ada perubahan', m.adaPerubahan === false);
  cek('status psikolog berlabel', m.labelStatus === 'Aktif');

  m.p.lastName = 'Tani Pratiwi';
  m.p.email = 'iseng@contoh.id';
  m.p.status = 'INACTIVE';
  cek('ada perubahan', m.adaPerubahan === true);
  jawab = berhasil({ lastName: 'Tani Pratiwi' });
  await m.simpan();
  const kirim = permintaan.at(-1);
  const d = dataTerkirim();
  cek('simpan POST ke /dashboard/profil/data dengan CSRF', kirim.method === 'POST' && kirim.url === '/dashboard/profil/data' && kirim.headers['X-CSRF-TOKEN'] === 'csrf-uji');
  cek('nama terkirim', d.firstName === 'Gisella' && d.lastName === 'Tani Pratiwi');
  cek('email dan status tidak dikirim psikolog', !('email' in d) && !('status' in d), JSON.stringify(d));
  cek('tanda tangan tidak dikirim bila tidak berubah', !('signature' in d));
  cek('spesialisasi dikirim karena daftar dimuat', sama(d.specialtyIds, [27]));
  cek('nomor HP dikirim sebagai kode + nomor', d.hpKode === '+62' && d.hpNomor === '81514736123');
  cek('kualifikasi dikirim', sama(d.qualifications, [{ degree: 'S2', university: 'UI', year: '2006' }]));
  cek('tanpa foto, tanpa hapus_foto', kirim.body.get('foto') === null && kirim.body.get('hapus_foto') === null);
  cek('modal tertutup setelah berhasil', m.terbuka === false && m.p === null);
  const k = kejadian.at(-1);
  cek('dashboard diberi tahu', k && k.type === 'pq-profil-tersimpan' && k.detail.id === 1070 && k.detail.nama === 'Gisella Tani Pratiwi', JSON.stringify(k && k.detail));
}

// ── Isian wajib dicek sebelum kirim ──
{
  const m = await bukaSebagai('psikolog', false);
  m.p.firstName = '  '; m.p.gender = ''; m.p.hpNomor = ''; m.p.specialtyIds = [];
  const sebelum = permintaan.length;
  await m.simpan();
  cek('isian wajib dicek sebelum kirim', permintaan.length === sebelum && sama(Object.keys(m.galat).sort(), ['contactNumber', 'firstName', 'gender', 'specialtyIds']), JSON.stringify(m.galat));
}

// ── Galat 422 dan foto yang sudah tersimpan ──
{
  const m = await bukaSebagai('psikolog', false);
  m.pilihFoto({ target: { files: [new File([new Uint8Array([0xff, 0xd8, 0xff])], 'f.jpg', { type: 'image/jpeg' })], value: 'x' } });
  cek('foto dipilih → pratinjau', m.foto !== null && String(m.fotoTampil).startsWith('blob:'));
  jawab = () => ({ status: 422, body: { ok: false, fotoTersimpan: true, errors: { umum: 'Foto sudah tersimpan, tetapi data lain belum.', 'qualifications.0.degree': 'Gelar wajib diisi' } } });
  await m.simpan();
  cek('foto ikut terkirim', permintaan.at(-1).body.get('foto') instanceof File);
  cek('galat server tampil, modal tetap terbuka', m.terbuka && m.galat.umum.startsWith('Foto sudah tersimpan'));
  cek('galat kualifikasi menyebut barisnya', m.galatKualifikasi === 'Baris 1: Gelar wajib diisi', m.galatKualifikasi);
  cek('foto yang sudah tersimpan tidak diunggah lagi', m.foto === null && m.hapusFoto === false);
  jawab = () => ({ status: 401, body: { ok: false } });
  await m.simpan();
  cek('401 → sesi berakhir', m.galat.umum === 'Sesi Anda berakhir. Silakan masuk lagi.');
}

// ── Foto: jenis, ukuran, hapus ──
{
  const m = await bukaSebagai('psikolog', false, { photoUrl: 'https://wp.test/f.jpg' });
  m.pilihFoto({ target: { files: [new File(['GIF89a'], 'a.gif', { type: 'image/gif' })], value: 'x' } });
  cek('GIF ditolak', m.galat.foto === 'Foto harus JPG, PNG, atau WebP.' && m.foto === null);
  m.pilihFoto({ target: { files: [new File([new Uint8Array(MP.MAKS_FOTO + 1)], 'b.jpg', { type: 'image/jpeg' })], value: 'x' } });
  cek('lebih dari 2 MB ditolak', m.galat.foto === 'Ukuran foto maksimal 2 MB.' && m.foto === null);
  m.buangFoto();
  cek('hapus foto yang tersimpan', m.hapusFoto === true && m.fotoTampil === null);
  jawab = berhasil({ photoUrl: null });
  await m.simpan();
  cek('hapus_foto terkirim', permintaan.at(-1).body.get('hapus_foto') === '1' && permintaan.at(-1).body.get('foto') === null);
}

// ── Super: spesialisasi baru, email dan status ──
{
  const m = await bukaSebagai('super', true);
  cek('super memuat dari alamat psikolog itu', permintaan.at(-1).url === '/dashboard/professionals/1070/profil/data');
  m.cariSpesialisasi = 'psikoterapis';
  const sebelum = permintaan.length;
  await m.enterSpesialisasi();
  cek('label yang sudah ada dipilih, tanpa POST', permintaan.length === sebelum && m.p.specialtyIds.includes(30));
  m.cariSpesialisasi = '  Psikolog   Anak ';
  jawab = () => ({ status: 200, body: { ok: true, spesialisasi: { id: 88, label: 'Psikolog Anak' } } });
  await m.enterSpesialisasi();
  const buat = permintaan.at(-1);
  cek('Enter membuat spesialisasi lewat POST /dashboard/spesialisasi', buat.method === 'POST' && buat.url === '/dashboard/spesialisasi' && JSON.parse(buat.body).label === 'Psikolog Anak', buat.body);
  cek('spesialisasi baru masuk daftar dan terpilih', m.pilihan.some((o) => o.id === 88) && m.p.specialtyIds.includes(88) && m.cariSpesialisasi === '');
  m.p.email = ' baru@contoh.id ';
  m.p.status = 'INACTIVE';
  jawab = berhasil({ status: 'INACTIVE' });
  await m.simpan();
  const d = dataTerkirim();
  cek('super mengirim email dan status yang berubah', d.email === 'baru@contoh.id' && d.status === 'INACTIVE', JSON.stringify(d));
  cek('spesialisasi terkirim dalam urutan pilihan', sama(d.specialtyIds, [27, 30, 88]), JSON.stringify(d.specialtyIds));
  cek('dashboard diberi tahu status baru', kejadian.at(-1).detail.status === 'INACTIVE');
}
{
  const m = await bukaSebagai('super', true);
  jawab = berhasil();
  await m.simpan();
  cek('status yang tidak berubah tidak dikirim', !('status' in dataTerkirim()));
}

// ── Psikolog tidak membuat spesialisasi ──
{
  const m = await bukaSebagai('psikolog', false);
  m.cariSpesialisasi = 'Spesialisasi Karangan';
  const sebelum = permintaan.length;
  await m.enterSpesialisasi();
  cek('psikolog tidak bisa membuat spesialisasi', permintaan.length === sebelum && sama(m.p.specialtyIds, [27]));
  m.cariSpesialisasi = 'terap';
  await m.enterSpesialisasi();
  cek('psikolog: Enter memilih satu-satunya saran', m.p.specialtyIds.includes(30));
  m.lepasSpesialisasi(30);
  cek('lepas spesialisasi', sama(m.p.specialtyIds, [27]));
}

// ── Daftar spesialisasi gagal dimuat ──
{
  const m = globalThis.modalProfil('psikolog');
  jawab = () => ({ status: 200, body: { ...jawabanGet(false), pilihanSpesialisasi: null } });
  await m.buka({ mode: 'saya' });
  m.p.specialtyIds = [];
  jawab = berhasil();
  await m.simpan();
  cek('daftar gagal dimuat → spesialisasi tidak wajib dan tidak dikirim', !('specialtyIds' in dataTerkirim()));
}

// ── Kualifikasi ──
{
  const m = await bukaSebagai('psikolog', false);
  for (let i = 0; i < 12; i++) m.tambahKualifikasi();
  cek('kualifikasi maksimal 10 baris', m.p.qualifications.length === 10);
  m.hapusKualifikasi(9);
  cek('hapus baris', m.p.qualifications.length === 9);
  jawab = berhasil();
  await m.simpan();
  cek('baris kosong tidak dikirim', sama(dataTerkirim().qualifications, [{ degree: 'S2', university: 'UI', year: '2006' }]), JSON.stringify(dataTerkirim().qualifications));
}

// ── Tanda tangan ──
{
  const m = await bukaSebagai('psikolog', false);
  m.$refs = { ttd: kanvasPalsu() };
  m.ttdMulai({ clientX: 10, clientY: 10, pointerId: 1 });
  m.ttdGerak({ clientX: 50, clientY: 40 });
  m.ttdSelesai();
  cek('menggambar mengubah tanda tangan', m.ttdDiubah && m.ttdGaris.length === 1);
  m.ttdUndo();
  cek('Undo membuang goresan terakhir', m.ttdGaris.length === 0);
  m.ttdMulai({ clientX: 10, clientY: 10 }); m.ttdGerak({ clientX: 60, clientY: 30 }); m.ttdSelesai();
  jawab = berhasil();
  await m.simpan();
  cek('tanda tangan terkirim sebagai PNG data URL', dataTerkirim().signature === 'data:image/png;base64,QUJD');
}
{
  const m = await bukaSebagai('psikolog', false, { signature: 'data:image/png;base64,TUFOQQ==' });
  m.$refs = { ttd: kanvasPalsu() };
  m.ttdClear();
  jawab = berhasil();
  await m.simpan();
  cek('Clear lalu simpan = hapus (signature "")', dataTerkirim().signature === '');
}
{
  const m = await bukaSebagai('psikolog', false);
  m.ttdMulai({ clientX: 1, clientY: 1 });
  cek('tanpa kanvas tidak ada goresan', m.ttdAktif === null);
}

// ── Klinik (super): chip ikut berubah setelah modal Klinik ditutup ──
{
  const m = await bukaSebagai('super', true);
  m.klinikDibuka = true;
  m.sinkronKlinik({ id: 1070 }, [], '');
  cek('selama modal Klinik terbuka chip tidak berubah', sama(m.p.clinics, PROFIL.clinics));
  m.sinkronKlinik(null, [{ id: '46', name: 'Klinik Sehat', janji: 1 }, { id: '50', name: 'Klinik Baru' }], '');
  cek('modal Klinik ditutup → chip diperbarui', sama(m.p.clinics, [{ id: 46, name: 'Klinik Sehat' }, { id: 50, name: 'Klinik Baru' }]) && m.klinikDibuka === false);
  cek('perubahan klinik tidak membuat isian "kotor"', m.adaPerubahan === false);
  m.klinikDibuka = true;
  m.sinkronKlinik(null, [], 'Daftar klinik psikolog ini gagal dimuat.');
  cek('galat modal Klinik → chip dibiarkan', m.p.clinics.length === 2);
}

// ── Tutup ──
{
  const m = await bukaSebagai('psikolog', false);
  m.p.city = 'Jakarta';
  setuju = false; m.tutup();
  cek('ada perubahan + konfirmasi dibatalkan → tetap terbuka', m.terbuka === true);
  setuju = true; m.tutup();
  cek('konfirmasi → tertutup', m.terbuka === false && m.p === null);
}

// ── Galat muat ──
{
  const m = globalThis.modalProfil('super');
  jawab = () => ({ status: 404, body: { message: 'Profil psikolog ini tidak ditemukan.' } });
  await m.buka({ mode: 'psikolog', id: 9999 });
  cek('galat muat tampil', m.galatMuat === 'Profil psikolog ini tidak ditemukan.' && m.p === null && m.memuat === false);
}

if (gagal) { console.log(`\n${gagal} gagal`); process.exit(1); }
console.log('\nsemua lolos');
```

- [ ] **Step 2: Run it and see it fail.** `node tests/js/modal-profil.test.mjs`. Expected: `ENOENT … public/js/modal-profil.js`.

- [ ] **Step 3: Implement** — `public/js/modal-profil.js`:

```js
// Modal profil psikolog di dashboard — komponen Alpine `modalProfil(peran)`.
//
// Markup: resources/views/dashboard/partials/modal-profil.blade.php. Server:
// ProfilPsikologController — GET/POST /dashboard/profil/data (psikolog, dirinya),
// GET/POST /dashboard/professionals/{id}/profil/data dan POST /dashboard/spesialisasi
// (super admin). Dipisah dari dashboard.blade.php supaya bisa diuji dengan node
// (tests/js/modal-profil.test.mjs) dan supaya monolit itu tidak bertambah logika.
//
// Komponen induk (dashApp) hanya disentuh dari markup partial: go(), bukaKlinik(),
// klinikPsikolog/klinikDaftar/klinikGalat, doctors, showToast(). Di berkas ini tidak.
(function (root) {
  const KODE_HP = ["+62", "+60", "+65", "+61", "+1", "+44", "+81", "+82", "+86", "+91", "+966", "+971", "+31", "+49", "+33"];
  const MAKS_KUALIFIKASI = 10;
  const MAKS_SPESIALISASI = 20;
  const MAKS_FOTO = 2 * 1024 * 1024;
  const JENIS_FOTO = ["image/jpeg", "image/png", "image/webp"];
  const LABEL_STATUS = { ACTIVE: "Aktif", INACTIVE: "Nonaktif", PENDING_ACTIVATION: "Menunggu aktivasi" };

  // ?profil=1 (psikolog, profilnya sendiri) atau ?profil={id} (super admin) → target modal.
  function targetDariUrl(search, peran) {
    const nilai = new URLSearchParams(search || "").get("profil");
    if (!nilai) return null;
    if (peran === "psikolog") return { mode: "saya" };
    if (peran === "super" && /^[1-9][0-9]*$/.test(nilai)) return { mode: "psikolog", id: Number(nilai) };
    return null;
  }

  // Alamat yang sama tanpa ?profil=, supaya muat ulang halaman tidak membuka modal lagi.
  function urlTanpaProfil(href) {
    const u = new URL(href);
    u.searchParams.delete("profil");
    return u.pathname + u.search + u.hash;
  }

  function alamatData(target) {
    return target.mode === "saya"
      ? "/dashboard/profil/data"
      : `/dashboard/professionals/${encodeURIComponent(target.id)}/profil/data`;
  }

  // Zona waktu IANA yang dikenal peramban. Nilai tersimpan yang tidak ada di daftar
  // tetap jadi pilihan pertama, supaya menyimpan tidak diam-diam mengosongkannya.
  function daftarZonaWaktu(sekarang) {
    let semua = [];
    try { semua = Intl.supportedValuesOf("timeZone"); } catch (e) { semua = []; }
    return sekarang && !semua.includes(sekarang) ? [sekarang, ...semua] : semua;
  }

  function csrf() {
    const m = root.document && root.document.querySelector('meta[name="csrf-token"]');
    return m ? m.content : "";
  }

  const isoLokal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

  // Isian modal → `data` yang dikirim. Nama kolom = nama kolom backend; nomor HP
  // dikirim sebagai kode + nomor dan digabung server (App\Support\NomorHp).
  function susunData(p, statusAwal, opsi) {
    const d = {
      firstName: p.firstName.trim(),
      lastName: p.lastName.trim(),
      hpKode: p.hpKode,
      hpNomor: String(p.hpNomor || "").trim(),
      dateOfBirth: p.dateOfBirth || "",
      gender: p.gender || "",
      yearsOfExperience: String(p.yearsOfExperience == null ? "" : p.yearsOfExperience).trim(),
      biography: p.biography || "",
      timezone: p.timezone || "",
      address: p.address || "",
      city: p.city || "",
      country: p.country || "",
      postalCode: p.postalCode || "",
      googleMapUrl: (p.googleMapUrl || "").trim(),
      qualifications: p.qualifications.map((q) => ({ degree: q.degree, university: q.university, year: String(q.year == null ? "" : q.year) })),
    };
    // Daftar gagal dimuat: spesialisasi tidak dikirim, supaya pilihan lama tidak terhapus.
    if (opsi.pilihanDimuat) d.specialtyIds = p.specialtyIds.slice();
    // Tanda tangan hanya dikirim bila berubah; "" = dihapus.
    if (opsi.ttdDiubah) d.signature = opsi.ttd || "";
    if (opsi.bolehAdmin) {
      d.email = (p.email || "").trim();
      if (p.status !== statusAwal && (p.status === "ACTIVE" || p.status === "INACTIVE")) d.status = p.status;
    }
    return d;
  }

  function modalProfil(peran) {
    // Gambar tanda tangan tersimpan, dimuat sekali per sumber (di luar state Alpine).
    let gambarDasar = null;
    let sumberDasar = null;

    return {
      peran,
      KODE_HP,
      MAKS_KUALIFIKASI,
      terbuka: false,
      memuat: false,
      menyimpan: false,
      galatMuat: "",
      urutanMuat: 0,
      target: null,
      p: null,
      awal: "",
      statusAwal: "",
      pilihan: null,
      bolehAdmin: false,
      galat: {},
      foto: null,
      fotoPratinjau: null,
      hapusFoto: false,
      cariSpesialisasi: "",
      membuatSpesialisasi: false,
      ttdDasar: null,
      ttdGaris: [],
      ttdAktif: null,
      ttdDiubah: false,
      klinikDibuka: false,

      // ── Buka / tutup ──
      async buka(target) {
        if (!target || (target.mode !== "saya" && !target.id)) return;
        // Urutan, bukan perbandingan objek: Alpine membungkus objek dalam proxy.
        const urutan = ++this.urutanMuat;
        this.resetFoto();
        Object.assign(this, { target: { ...target }, terbuka: true, memuat: true, galatMuat: "", p: null, galat: {}, cariSpesialisasi: "" });
        try {
          const res = await fetch(alamatData(target), { headers: { Accept: "application/json" } });
          const json = await res.json().catch(() => null);
          if (!res.ok || !json || !json.profil) throw new Error((json && json.message) || "Profil tidak bisa dimuat. Coba lagi.");
          if (this.urutanMuat === urutan) this.isi(json);
        } catch (e) {
          if (this.urutanMuat === urutan) this.galatMuat = e.message || "Profil tidak bisa dimuat. Coba lagi.";
        } finally {
          if (this.urutanMuat === urutan) this.memuat = false;
        }
      },
      isi(json) {
        const p = JSON.parse(JSON.stringify(json.profil));
        p.qualifications = (p.qualifications || []).map((q) => ({ degree: q.degree || "", university: q.university || "", year: q.year == null ? "" : String(q.year) }));
        p.specialtyIds = (p.specialtyIds || []).map(Number);
        p.specialtyLepas = p.specialtyLepas || [];
        p.clinics = p.clinics || [];
        p.yearsOfExperience = p.yearsOfExperience == null ? "" : String(p.yearsOfExperience);
        this.p = p;
        this.pilihan = Array.isArray(json.pilihanSpesialisasi)
          ? json.pilihanSpesialisasi.map((o) => ({ id: Number(o.id), label: String(o.label) }))
          : null;
        this.bolehAdmin = !!json.bolehAdmin;
        this.statusAwal = p.status;
        this.ttdDasar = p.signature || null;
        this.ttdGaris = [];
        this.ttdAktif = null;
        this.ttdDiubah = false;
        this.awal = JSON.stringify(p);
        this.gambarUlangTtd();
      },
      get adaPerubahan() {
        return !!this.p && (JSON.stringify(this.p) !== this.awal || !!this.foto || this.hapusFoto || this.ttdDiubah);
      },
      tutup() {
        if (this.menyimpan) return;
        if (this.adaPerubahan && !root.confirm("Buang isian yang belum disimpan?")) return;
        this.selesai();
      },
      selesai() {
        this.urutanMuat++;
        this.resetFoto();
        Object.assign(this, { terbuka: false, target: null, p: null, galat: {}, galatMuat: "", memuat: false });
      },

      // ── Tampilan ──
      get namaLengkap() {
        return this.p ? [this.p.firstName, this.p.lastName].map((s) => String(s || "").trim()).filter(Boolean).join(" ") : "";
      },
      get inisial() {
        return this.namaLengkap.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";
      },
      get kodeHp() {
        return this.p && this.p.hpKode && !KODE_HP.includes(this.p.hpKode) ? [this.p.hpKode, ...KODE_HP] : KODE_HP;
      },
      get zonaWaktu() { return daftarZonaWaktu(this.p ? this.p.timezone : ""); },
      get labelStatus() { return this.p ? LABEL_STATUS[this.p.status] || this.p.status : ""; },
      // Tanggal lahir harus sebelum hari ini (aturan backend).
      get tglMaks() { const d = new Date(); d.setDate(d.getDate() - 1); return isoLokal(d); },
      get tahunMaks() { return new Date().getFullYear() + 1; },

      // ── Foto ──
      resetFoto() {
        if (this.fotoPratinjau && root.URL && root.URL.revokeObjectURL) root.URL.revokeObjectURL(this.fotoPratinjau);
        this.foto = null;
        this.fotoPratinjau = null;
        this.hapusFoto = false;
      },
      pilihFoto(e) {
        const berkas = e.target.files && e.target.files[0];
        const { foto: _lama, ...sisa } = this.galat;
        this.galat = sisa;
        if (!berkas) return;
        let salah = "";
        if (!JENIS_FOTO.includes(berkas.type)) salah = "Foto harus JPG, PNG, atau WebP.";
        else if (berkas.size > MAKS_FOTO) salah = "Ukuran foto maksimal 2 MB.";
        if (salah) {
          this.galat = { ...this.galat, foto: salah };
          e.target.value = "";
          return;
        }
        this.resetFoto();
        this.foto = berkas;
        this.fotoPratinjau = root.URL.createObjectURL(berkas);
      },
      buangFoto() {
        this.resetFoto();
        this.hapusFoto = !!(this.p && this.p.photoUrl);
      },
      get fotoTampil() {
        if (this.fotoPratinjau) return this.fotoPratinjau;
        return this.hapusFoto || !this.p ? null : this.p.photoUrl || null;
      },

      // ── Spesialisasi ──
      get spesialisasiTerpilih() {
        if (!this.p || !this.pilihan) return [];
        const per = new Map(this.pilihan.map((o) => [Number(o.id), o]));
        return this.p.specialtyIds.map((id) => per.get(id)).filter(Boolean);
      },
      get saranSpesialisasi() {
        if (!this.p || !this.pilihan) return [];
        const q = this.cariSpesialisasi.trim().toLowerCase();
        return this.pilihan
          .filter((o) => !this.p.specialtyIds.includes(Number(o.id)) && (!q || o.label.toLowerCase().includes(q)))
          .slice(0, 8);
      },
      pilihSpesialisasi(id) {
        const n = Number(id);
        if (!this.p.specialtyIds.includes(n) && this.p.specialtyIds.length < MAKS_SPESIALISASI) this.p.specialtyIds.push(n);
        this.cariSpesialisasi = "";
      },
      lepasSpesialisasi(id) {
        this.p.specialtyIds = this.p.specialtyIds.filter((x) => x !== Number(id));
      },
      // Enter di kotak cari: pilih yang sama persis; super admin membuat yang baru;
      // psikolog hanya bisa memilih satu-satunya saran.
      async enterSpesialisasi() {
        const q = this.cariSpesialisasi.replace(/\s+/g, " ").trim();
        if (!q || !this.pilihan || this.membuatSpesialisasi) return;
        const sama = this.pilihan.find((o) => o.label.toLowerCase() === q.toLowerCase());
        if (sama) { this.pilihSpesialisasi(sama.id); return; }
        if (!this.bolehAdmin) {
          const saran = this.saranSpesialisasi;
          if (saran.length === 1) this.pilihSpesialisasi(saran[0].id);
          return;
        }
        this.membuatSpesialisasi = true;
        try {
          const res = await fetch("/dashboard/spesialisasi", {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json", "X-CSRF-TOKEN": csrf() },
            body: JSON.stringify({ label: q }),
          });
          const json = await res.json().catch(() => null);
          if (!res.ok || !json || !json.ok) {
            this.galat = { ...this.galat, specialtyIds: (json && json.errors && json.errors.label) || "Spesialisasi belum bisa dibuat." };
            return;
          }
          const s = { id: Number(json.spesialisasi.id), label: String(json.spesialisasi.label) };
          if (!this.pilihan.some((o) => o.id === s.id)) this.pilihan = [...this.pilihan, s].sort((a, b) => a.label.localeCompare(b.label));
          this.pilihSpesialisasi(s.id);
        } catch (e) {
          this.galat = { ...this.galat, specialtyIds: "Tidak dapat menghubungi server." };
        } finally {
          this.membuatSpesialisasi = false;
        }
      },

      // ── Kualifikasi ──
      tambahKualifikasi() {
        if (this.p.qualifications.length < MAKS_KUALIFIKASI) this.p.qualifications.push({ degree: "", university: "", year: "" });
      },
      hapusKualifikasi(i) { this.p.qualifications.splice(i, 1); },
      get galatKualifikasi() {
        const kunci = Object.keys(this.galat).find((k) => k === "qualifications" || k.startsWith("qualifications."));
        if (!kunci) return "";
        const m = /^qualifications\.(\d+)/.exec(kunci);
        return m ? `Baris ${Number(m[1]) + 1}: ${this.galat[kunci]}` : this.galat[kunci];
      },

      // ── Tanda tangan (kanvas 360×120) ──
      kanvasTtd() { return (this.$refs && this.$refs.ttd) || null; },
      titikTtd(e) {
        const c = this.kanvasTtd();
        const r = c.getBoundingClientRect();
        const sx = r.width ? c.width / r.width : 1;
        const sy = r.height ? c.height / r.height : 1;
        return [Math.round((e.clientX - r.left) * sx), Math.round((e.clientY - r.top) * sy)];
      },
      ttdMulai(e) {
        const c = this.kanvasTtd();
        if (!c) return;
        if (e.pointerId != null && c.setPointerCapture) c.setPointerCapture(e.pointerId);
        this.ttdAktif = [this.titikTtd(e)];
      },
      ttdGerak(e) {
        if (!this.ttdAktif) return;
        this.ttdAktif.push(this.titikTtd(e));
        this.gambarUlangTtd();
      },
      ttdSelesai() {
        if (!this.ttdAktif) return;
        if (this.ttdAktif.length > 1) {
          this.ttdGaris.push(this.ttdAktif);
          this.ttdDiubah = true;
        }
        this.ttdAktif = null;
        this.gambarUlangTtd();
      },
      ttdUndo() {
        if (this.ttdGaris.length === 0) return;
        this.ttdGaris.pop();
        this.ttdDiubah = true;
        this.gambarUlangTtd();
      },
      ttdClear() {
        if (!this.ttdDasar && this.ttdGaris.length === 0) return;
        this.ttdDasar = null;
        this.ttdGaris = [];
        this.ttdDiubah = true;
        this.gambarUlangTtd();
      },
      gambarUlangTtd() {
        const c = this.kanvasTtd();
        if (!c || !c.getContext) return;
        const ctx = c.getContext("2d");
        if (this.ttdDasar && sumberDasar !== this.ttdDasar) {
          sumberDasar = this.ttdDasar;
          gambarDasar = new root.Image();
          gambarDasar.onload = () => this.gambarUlangTtd();
          gambarDasar.src = this.ttdDasar;
        }
        ctx.clearRect(0, 0, c.width, c.height);
        if (this.ttdDasar && gambarDasar && gambarDasar.complete) ctx.drawImage(gambarDasar, 0, 0, c.width, c.height);
        ctx.lineWidth = 2.2;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.strokeStyle = "#1E2236";
        const semua = this.ttdAktif ? [...this.ttdGaris, this.ttdAktif] : this.ttdGaris;
        for (const g of semua) {
          ctx.beginPath();
          ctx.moveTo(g[0][0], g[0][1]);
          for (let i = 1; i < g.length; i++) ctx.lineTo(g[i][0], g[i][1]);
          ctx.stroke();
        }
      },
      ttdDataUrl() {
        if (!this.ttdDasar && this.ttdGaris.length === 0) return "";
        const c = this.kanvasTtd();
        return c ? c.toDataURL("image/png") : this.ttdDasar || "";
      },

      // ── Klinik (super) ──
      // Dipanggil x-effect dengan state modal Klinik milik dashApp. Saat modal itu
      // ditutup, chip mengikuti daftar terakhirnya (hubungkan/lepas sudah tersimpan).
      sinkronKlinik(terbuka, daftar, galat) {
        if (!this.klinikDibuka || terbuka) return;
        this.klinikDibuka = false;
        if (!this.p || galat) return;
        const klinik = (daftar || []).map((k) => ({ id: Number(k.id), name: String(k.name || "") }));
        this.p.clinics = klinik;
        const awal = JSON.parse(this.awal);
        awal.clinics = klinik;
        this.awal = JSON.stringify(awal);
      },

      // ── Simpan ──
      cekIsian() {
        const p = this.p;
        const g = {};
        if (!p.firstName.trim()) g.firstName = "Nama depan wajib diisi.";
        if (!String(p.hpNomor || "").trim()) g.contactNumber = "Nomor HP wajib diisi.";
        if (!p.gender) g.gender = "Pilih gender.";
        if (this.pilihan && p.specialtyIds.length === 0) g.specialtyIds = "Pilih minimal satu spesialisasi.";
        if (this.bolehAdmin && !String(p.email || "").trim()) g.email = "Email wajib diisi.";
        return g;
      },
      async simpan() {
        if (this.menyimpan || !this.p) return;
        // Baris kualifikasi yang kosong sama sekali dibuang dulu, supaya nomor baris
        // di pesan galat server sama dengan yang tampil.
        this.p.qualifications = this.p.qualifications.filter((q) => String(q.degree).trim() || String(q.university).trim() || String(q.year).trim());
        const galat = this.cekIsian();
        this.galat = galat;
        if (Object.keys(galat).length > 0) return;

        const isian = new FormData();
        isian.append("data", JSON.stringify(susunData(this.p, this.statusAwal, {
          pilihanDimuat: this.pilihan !== null,
          bolehAdmin: this.bolehAdmin,
          ttdDiubah: this.ttdDiubah,
          ttd: this.ttdDiubah ? this.ttdDataUrl() : "",
        })));
        if (this.foto) isian.append("foto", this.foto);
        else if (this.hapusFoto) isian.append("hapus_foto", "1");

        this.menyimpan = true;
        let res;
        let json = null;
        try {
          res = await fetch(alamatData(this.target), {
            method: "POST",
            headers: { Accept: "application/json", "X-CSRF-TOKEN": csrf() },
            body: isian,
          });
          json = await res.json().catch(() => null);
        } catch (e) {
          this.menyimpan = false;
          this.galat = { umum: "Tidak dapat menghubungi server." };
          return;
        }
        this.menyimpan = false;

        if (res.status === 401 || res.status === 419) {
          this.galat = { umum: "Sesi Anda berakhir. Silakan masuk lagi." };
          return;
        }
        if (!res.ok || !json || !json.ok) {
          if (json && json.fotoTersimpan) {
            // Foto sudah tersimpan: jangan diunggah lagi pada simpan berikutnya.
            this.p.photoUrl = this.hapusFoto ? null : this.fotoPratinjau;
            this.foto = null;
            this.fotoPratinjau = null;
            this.hapusFoto = false;
          }
          this.galat = (json && json.errors) || { umum: (json && json.message) || "Profil belum bisa disimpan. Coba lagi." };
          return;
        }

        const baru = json.profil || this.p;
        root.dispatchEvent(new root.CustomEvent("pq-profil-tersimpan", {
          detail: {
            id: baru.id,
            nama: [baru.firstName, baru.lastName].map((s) => String(s || "").trim()).filter(Boolean).join(" "),
            status: baru.status,
          },
        }));
        this.selesai();
      },
    };
  }

  root.ModalProfil = { KODE_HP, MAKS_KUALIFIKASI, MAKS_FOTO, targetDariUrl, urlTanpaProfil, alamatData, daftarZonaWaktu, susunData };
  root.modalProfil = modalProfil;
})(typeof window !== "undefined" ? window : globalThis);
```

- [ ] **Step 4: Run it and see it pass.** `node tests/js/modal-profil.test.mjs`. Expected: every line `OK`, ending with `semua lolos`.

- [ ] **Step 5: Commit**

```bash
git add public/js/modal-profil.js tests/js/modal-profil.test.mjs
git commit -m "feat(profil): komponen Alpine modal profil psikolog beserta tesnya

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 7: FE: modal markup, styles, and wiring into the dashboard

**Files:**
- Create: `resources/views/dashboard/partials/modal-profil.blade.php`
- Modify: `public/css/app.css` (append)
- Modify: `resources/views/dashboard.blade.php`:
  - `@push('head')` after the `jadwal-mingguan.js` script (line 8);
  - the Settings card "Profil Saya" (~line 5555);
  - the Professionals row button (line 4088);
  - the `@include` before `{{-- TOAST --}}` (~line 6370).
- Test: `tests/Feature/ProfilPsikologMasukTest.php` (rewrite)

**Interfaces:**
- Consumes:
  - `window.modalProfil(peran)` and `window.ModalProfil` (Task 6).
  - From `dashApp`: `go(id)`, `bukaKlinik(r)`, `klinikPsikolog`, `klinikDaftar`, `klinikGalat`, `doctors`, `showToast(m)`.
- Produces:
  - The window event `pq-buka-profil`, with `detail: { mode: 'saya' }` or `{ mode: 'psikolog', id }`, opens the modal.
  - `?profil=1` (psikolog) or `?profil={id}` (super) opens it on load.
  - The partial is included only for the `psikolog` and `super` roles.

- [ ] **Step 1: Write the failing test** — replace `tests/Feature/ProfilPsikologMasukTest.php` entirely with:

```php
<?php

namespace Tests\Feature;

use App\Http\Controllers\AuthController;
use App\Services\PraktiquApi;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * Jalan masuk modal profil psikolog di dashboard. Perilaku JS-nya diuji di
 * tests/js/modal-profil.test.mjs; di sini markup, id, dan endpoint-nya.
 */
class ProfilPsikologMasukTest extends TestCase
{
    private function sesi(string $role): array
    {
        return [
            PraktiquApi::TOKEN_KEY => 'tok',
            PraktiquApi::PROFILE_KEY => [
                'v' => AuthController::PROFILE_VERSION, 'role' => $role, 'name' => 'Uji',
                'userId' => 120, 'professionalId' => $role === 'psikolog' ? 120 : null, 'practiceId' => 42,
            ],
        ];
    }

    private function halaman(string $role, string $url): string
    {
        Http::fake(['*' => Http::response(['data' => []])]);

        return $this->withSession($this->sesi($role))->get($url)->assertOk()->getContent();
    }

    public function test_psikolog_membuka_modal_dari_kartu_profil_saya(): void
    {
        $html = $this->halaman('psikolog', '/psikolog');

        $this->assertStringContainsString('Profil Saya', $html);
        $this->assertStringContainsString('x-on:click="$dispatch(\'pq-buka-profil\', { mode: \'saya\' })"', $html);
        $this->assertStringNotContainsString('href="/dashboard/profil"', $html);
        $this->assertStringContainsString('id="modal-profil"', $html);
        $this->assertStringContainsString('x-data="modalProfil(\'psikolog\')"', $html);
        $this->assertMatchesRegularExpression('#<script src="/js/modal-profil\.js\?v=[0-9a-f]{8}"></script>#', $html);
    }

    public function test_super_membuka_modal_dari_tabel_professionals(): void
    {
        $html = $this->halaman('super', '/admin');

        $this->assertStringContainsString('$dispatch(\'pq-buka-profil\', { mode: \'psikolog\', id: r.id })', $html);
        $this->assertStringNotContainsString('/dashboard/professionals/${r.id}/profil', $html);
        $this->assertStringContainsString('x-data="modalProfil(\'super\')"', $html);
        $this->assertStringContainsString('Atur klinik', $html);
        $this->assertStringContainsString('bukaKlinik(Alpine.reactive({ id: p.id, name: namaLengkap }))', $html);
    }

    public function test_admin_klinik_tidak_mendapat_modal(): void
    {
        $html = $this->halaman('admin', '/klinik');

        $this->assertStringNotContainsString('id="modal-profil"', $html);
        $this->assertStringNotContainsString('pq-buka-profil', $html);
    }

    public function test_dashboard_membuka_modal_dari_query_profil(): void
    {
        $this->assertStringContainsString('ModalProfil.targetDariUrl(location.search, peran)', $this->halaman('psikolog', '/psikolog?profil=1'));
        $this->assertStringContainsString("if (t.mode === 'psikolog') go('doctors')", $this->halaman('super', '/admin?profil=1071'));
    }

    public function test_modal_memuat_semua_kolom_kivicare(): void
    {
        $html = $this->halaman('psikolog', '/psikolog');

        foreach ([
            'p.firstName', 'p.lastName', 'p.email', 'p.hpKode', 'p.hpNomor', 'p.dateOfBirth', 'p.yearsOfExperience',
            'p.gender', 'p.timezone', 'p.biography', 'x-ref="ttd"', 'ttdUndo()', 'ttdClear()', 'p.address', 'p.city',
            'p.country', 'p.postalCode', 'p.googleMapUrl', 'q.degree', 'q.university', 'q.year', 'tambahKualifikasi()',
            'p.clinics', 'labelStatus', 'enterSpesialisasi()', 'pilihFoto($event)', 'buangFoto()', 'x-trap="terbuka"',
        ] as $kolom) {
            $this->assertStringContainsString($kolom, $html, "{$kolom} tidak ada di modal");
        }
        $this->assertStringContainsString('Mengubah nama juga mengubah link booking pribadi Anda.', $html);
        $this->assertStringContainsString("menyimpan ? 'Menyimpan…' : 'Simpan'", $html);
    }

    public function test_komponen_js_dan_rute_saling_cocok(): void
    {
        $js = file_get_contents(public_path('js/modal-profil.js'));
        foreach (['/dashboard/profil/data', '/dashboard/professionals/', '/profil/data', '/dashboard/spesialisasi', 'X-CSRF-TOKEN', 'pq-profil-tersimpan'] as $s) {
            $this->assertStringContainsString($s, $js);
        }

        $rute = collect(app('router')->getRoutes()->getRoutes())->map(fn ($r) => implode('|', $r->methods()).' '.$r->uri())->all();
        foreach ([
            'GET|HEAD dashboard/profil/data', 'POST dashboard/profil/data',
            'GET|HEAD dashboard/professionals/{id}/profil/data', 'POST dashboard/professionals/{id}/profil/data',
            'POST dashboard/spesialisasi',
        ] as $r) {
            $this->assertContains($r, $rute);
        }
    }

    public function test_gaya_modal_ada_dan_satu_kolom_di_layar_sempit(): void
    {
        $css = file_get_contents(public_path('css/app.css'));

        $this->assertStringContainsString('.mp-grid { flex: 1; min-width: 0; display: grid; grid-template-columns: 1fr 1fr;', $css);
        $this->assertMatchesRegularExpression('/@media \(max-width: 720px\) \{\s*\.mp-atas \{[^}]*\}\s*\.mp-grid \{ grid-template-columns: 1fr; width: 100%; \}/', $css);
    }
}
```

- [ ] **Step 2: Run it and see it fail.** `--filter ProfilPsikologMasukTest`. Expected: FAIL on `pq-buka-profil`, `modal-profil`, the script tag and the CSS.

- [ ] **Step 3: Implement.**

(a) Append to `public/css/app.css`:

```css

/* ── Modal profil psikolog (dashboard/partials/modal-profil) ── */
.mp-kartu { max-width: 980px; display: flex; flex-direction: column; overflow: hidden; }
.mp-kepala { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; padding: 20px 24px; border-bottom: 1px solid #ECEEF3; }
.mp-isi { flex: 1; overflow-y: auto; padding: 20px 24px; }
.mp-kaki { display: flex; align-items: center; gap: 10px; justify-content: flex-end; padding: 14px 24px; border-top: 1px solid #ECEEF3; background: #fff; }
.mp-bagian { border: 1px solid #ECEEF3; border-radius: 16px; padding: 18px; }
.mp-bagian-judul { font-size: 15px; font-weight: 800; color: #1E2236; margin-bottom: 14px; }
.mp-atas { display: flex; gap: 24px; align-items: flex-start; }
.mp-foto { flex: none; width: 160px; display: flex; flex-direction: column; align-items: center; gap: 10px; }
.mp-foto-bulat { width: 160px; height: 160px; border-radius: 50%; object-fit: cover; border: 1px solid #DDE1EC; background: #425FAD; color: #fff; display: flex; align-items: center; justify-content: center; font-size: 44px; font-weight: 800; }
.mp-grid { flex: 1; min-width: 0; display: grid; grid-template-columns: 1fr 1fr; gap: 14px 16px; }
.mp-penuh { grid-column: 1 / -1; }
.mp-galat { font-size: 12px; color: #C2410C; margin-top: 5px; }
.mp-catatan { font-size: 12px; color: #8A90A6; margin-top: 5px; line-height: 1.5; }
.mp-chips { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; border: 1.5px solid #DDE1EC; border-radius: 11px; padding: 6px 8px; min-height: 46px; background: #fff; }
.mp-chip { display: inline-flex; align-items: center; gap: 6px; background: #ECEFFB; color: #425FAD; border-radius: 99px; padding: 4px 10px; font-size: 12.5px; font-weight: 700; }
.mp-chip button { border: none; background: none; color: inherit; cursor: pointer; font-size: 14px; line-height: 1; padding: 0; }
.mp-chip-input { flex: 1; min-width: 140px; border: none; outline: none; font: inherit; font-size: 13.5px; padding: 6px 4px; background: transparent; }
.mp-saran { margin-top: 6px; border: 1px solid #E4E6EF; border-radius: 11px; background: #fff; max-height: 200px; overflow-y: auto; }
.mp-saran button { display: block; width: 100%; text-align: left; border: none; background: none; padding: 9px 12px; font: inherit; font-size: 13.5px; cursor: pointer; }
.mp-saran button:hover { background: #F4F5F9; }
.mp-hp { display: flex; gap: 8px; }
.mp-hp select { flex: none; width: 104px; }
.mp-ttd { width: 100%; max-width: 360px; height: auto; aspect-ratio: 3 / 1; border: 1.5px dashed #C7CDE0; border-radius: 11px; background: #fff; touch-action: none; cursor: crosshair; display: block; }
.mp-tabel { width: 100%; border-collapse: collapse; font-size: 13.5px; }
.mp-tabel th { text-align: left; font-size: 12px; color: #8A90A6; font-weight: 700; padding: 6px 8px; border-bottom: 1px solid #ECEEF3; }
.mp-tabel td { padding: 6px 8px; vertical-align: top; }
.mp-kunci { background: #F4F5F9 !important; color: #6B7186 !important; }
@media (max-width: 720px) {
  .mp-atas { flex-direction: column; align-items: center; }
  .mp-grid { grid-template-columns: 1fr; width: 100%; }
}
```

(b) Create `resources/views/dashboard/partials/modal-profil.blade.php`:

```blade
{{-- Modal profil psikolog, mengikuti form Edit Doctor KiviCare dengan gaya terang
     dashboard. Komponen Alpine: modalProfil() di public/js/modal-profil.js; data dari
     ProfilPsikologController. Dibuka lewat event pq-buka-profil (kartu Profil Saya di
     Settings, tombol Profil di tabel Professionals) atau ?profil= di URL.
     Yang dipakai dari dashApp: go, bukaKlinik, klinikPsikolog, klinikDaftar,
     klinikGalat, doctors, showToast.
     bukaKlinik membandingkan objek psikolog yang tersimpan dengan argumennya, jadi
     argumennya harus objek reaktif (Alpine.reactive), bukan objek polos.
     Escape didengar pada fase capture: listener modal Klinik terdaftar lebih dulu
     dan menutup dirinya; tanpa capture modal ini ikut tertutup.
     Variabel: $peranProfil ('psikolog' atau 'super'). --}}
<div id="modal-profil"
     x-data="modalProfil('{{ $peranProfil === 'super' ? 'super' : 'psikolog' }}')"
     x-init="$nextTick(() => { const t = ModalProfil.targetDariUrl(location.search, peran); if (!t) return; history.replaceState(null, '', ModalProfil.urlTanpaProfil(location.href)); if (t.mode === 'psikolog') go('doctors'); buka(t); })"
     x-on:pq-buka-profil.window="buka($event.detail)"
     x-on:pq-profil-tersimpan.window="(doctors || []).filter((d) => String(d.id) === String($event.detail.id)).forEach((d) => { if ($event.detail.nama) d.name = $event.detail.nama; if ($event.detail.status === 'ACTIVE' || $event.detail.status === 'INACTIVE') { d.active = $event.detail.status === 'ACTIVE'; d.menungguAktivasi = false; } }); showToast('Profil disimpan')"
     x-on:keydown.escape.window.capture="terbuka && !klinikPsikolog && tutup()"
     x-effect="sinkronKlinik(klinikPsikolog, klinikDaftar, klinikGalat)">
  <template x-if="terbuka">
    <div class="modal-overlay" x-on:click.self="tutup()">
      <div class="modal-card mp-kartu" role="dialog" aria-modal="true" aria-labelledby="mp-judul" x-trap="terbuka">
        <div class="mp-kepala">
          <div>
            <div id="mp-judul" style="font-size:18px;font-weight:800;color:#1E2236">Profil Psikolog</div>
            <div style="font-size:13px;color:#8A90A6;margin-top:2px" x-text="p ? namaLengkap : 'Memuat…'"></div>
          </div>
          <button type="button" aria-label="Tutup" x-on:click="tutup()" style="border:none;width:32px;height:32px;flex:none;border-radius:9px;background:#F4F5F9;color:#6B7186;cursor:pointer;font-size:18px">×</button>
        </div>

        <div class="mp-isi">
          <div x-show="memuat" style="font-size:13px;color:#9499AE">Memuat profil…</div>
          <div x-show="galatMuat" role="alert" style="background:#FCE9E7;color:#D7453B;font-size:13px;font-weight:600;padding:10px 13px;border-radius:11px" x-text="galatMuat"></div>

          <template x-if="p">
            <div style="display:flex;flex-direction:column;gap:22px">

              {{-- Informasi profil --}}
              <section class="mp-bagian" aria-labelledby="mp-info">
                <div class="mp-bagian-judul" id="mp-info">Informasi Profil</div>
                <div class="mp-atas">
                  <div class="mp-foto">
                    <template x-if="fotoTampil"><img class="mp-foto-bulat" :src="fotoTampil" :alt="`Foto ${namaLengkap}`" x-on:error="p.photoUrl = null"></template>
                    <template x-if="!fotoTampil"><div class="mp-foto-bulat" aria-hidden="true" x-text="inisial"></div></template>
                    <label class="btn-white" style="padding:7px 12px;font-size:12.5px;cursor:pointer">
                      Ganti foto
                      <input type="file" accept="image/jpeg,image/png,image/webp" class="sr-only" x-on:change="pilihFoto($event)">
                    </label>
                    <button type="button" class="btn-white" style="padding:7px 12px;font-size:12.5px;color:#D7453B" x-show="fotoTampil" x-on:click="buangFoto()">Hapus foto</button>
                    <div class="mp-catatan" style="text-align:center">JPG, PNG, atau WebP, maks. 2 MB.</div>
                    <div class="mp-galat" x-show="galat.foto" x-text="galat.foto"></div>
                  </div>

                  <div class="mp-grid">
                    <div>
                      <label class="lbl" for="mp-nama-depan">Nama depan <span style="color:#E0594E">*</span></label>
                      <input id="mp-nama-depan" class="inp-sm inp-blue" x-model="p.firstName" maxlength="60" autocomplete="off">
                      <div class="mp-galat" x-show="galat.firstName" x-text="galat.firstName"></div>
                    </div>
                    <div>
                      <label class="lbl" for="mp-nama-belakang">Nama belakang</label>
                      <input id="mp-nama-belakang" class="inp-sm inp-blue" x-model="p.lastName" maxlength="120" autocomplete="off">
                      <div class="mp-galat" x-show="galat.lastName" x-text="galat.lastName"></div>
                    </div>
                    <div class="mp-penuh mp-catatan" style="margin-top:-8px" x-text="peran === 'super' ? 'Mengubah nama juga mengubah link booking pribadi psikolog ini.' : 'Mengubah nama juga mengubah link booking pribadi Anda.'"></div>

                    <div>
                      <label class="lbl" for="mp-email">Email <span style="color:#E0594E">*</span></label>
                      <input id="mp-email" type="email" class="inp-sm inp-blue" :class="{ 'mp-kunci': !bolehAdmin }" x-model="p.email" :readonly="!bolehAdmin" maxlength="100">
                      <div class="mp-catatan" x-show="!bolehAdmin">Email dipakai untuk masuk; hanya super admin yang bisa mengubahnya.</div>
                      <div class="mp-galat" x-show="galat.email" x-text="galat.email"></div>
                    </div>
                    <div>
                      <span class="lbl">Klinik</span>
                      <div class="mp-chips" :class="{ 'mp-kunci': !bolehAdmin }">
                        <template x-for="k in p.clinics" :key="k.id"><span class="mp-chip" x-text="k.name"></span></template>
                        <span x-show="p.clinics.length === 0" style="font-size:13px;color:#9499AE">Belum terhubung ke klinik</span>
                      </div>
                      <button type="button" class="btn-white" style="margin-top:6px;padding:6px 12px;font-size:12.5px" x-show="bolehAdmin" x-on:click="klinikDibuka = true; bukaKlinik(Alpine.reactive({ id: p.id, name: namaLengkap }))">Atur klinik</button>
                    </div>

                    <div>
                      <label class="lbl" for="mp-hp">Nomor HP <span style="color:#E0594E">*</span></label>
                      <div class="mp-hp">
                        <select class="inp-sm inp-blue" x-model="p.hpKode" aria-label="Kode negara">
                          <template x-for="k in kodeHp" :key="k"><option :value="k" x-text="k" :selected="k === p.hpKode"></option></template>
                        </select>
                        <input id="mp-hp" class="inp-sm inp-blue" type="tel" inputmode="numeric" x-model="p.hpNomor" placeholder="81234567890" maxlength="16">
                      </div>
                      <div class="mp-galat" x-show="galat.contactNumber" x-text="galat.contactNumber"></div>
                    </div>
                    <div>
                      <label class="lbl" for="mp-lahir">Tanggal lahir</label>
                      <input id="mp-lahir" type="date" class="inp-sm inp-blue" x-model="p.dateOfBirth" min="1900-01-01" :max="tglMaks">
                      <div class="mp-galat" x-show="galat.dateOfBirth" x-text="galat.dateOfBirth"></div>
                    </div>

                    <div class="mp-penuh">
                      <span class="lbl">Spesialisasi <span style="color:#E0594E">*</span></span>
                      <template x-if="pilihan === null">
                        <div class="mp-catatan">Daftar spesialisasi tidak bisa dimuat, jadi spesialisasi tidak diubah kali ini.</div>
                      </template>
                      <template x-if="pilihan !== null">
                        <div>
                          <div class="mp-chips">
                            <template x-for="s in spesialisasiTerpilih" :key="s.id">
                              <span class="mp-chip"><span x-text="s.label"></span><button type="button" x-on:click="lepasSpesialisasi(s.id)" :aria-label="`Lepas ${s.label}`">×</button></span>
                            </template>
                            <input class="mp-chip-input" x-model="cariSpesialisasi" x-on:keydown.enter.prevent="enterSpesialisasi()" aria-label="Cari spesialisasi"
                                   :placeholder="bolehAdmin ? 'Cari, atau ketik lalu Enter untuk menambah' : 'Cari spesialisasi'">
                          </div>
                          <div class="mp-saran" x-show="cariSpesialisasi.trim() !== '' && saranSpesialisasi.length > 0">
                            <template x-for="s in saranSpesialisasi" :key="s.id"><button type="button" x-on:click="pilihSpesialisasi(s.id)" x-text="s.label"></button></template>
                          </div>
                          <div class="mp-catatan" x-show="membuatSpesialisasi">Menambahkan spesialisasi…</div>
                          <div class="mp-catatan" style="color:#8A5A00" x-show="p.specialtyLepas.length > 0" x-text="`Tidak ada di daftar dan akan dilepas saat disimpan: ${p.specialtyLepas.join(', ')}.`"></div>
                        </div>
                      </template>
                      <div class="mp-galat" x-show="galat.specialtyIds" x-text="galat.specialtyIds"></div>
                    </div>

                    <div>
                      <label class="lbl" for="mp-pengalaman">Pengalaman (tahun)</label>
                      <input id="mp-pengalaman" type="number" min="0" max="70" step="1" class="inp-sm inp-blue" x-model="p.yearsOfExperience">
                      <div class="mp-galat" x-show="galat.yearsOfExperience" x-text="galat.yearsOfExperience"></div>
                    </div>
                    <div>
                      <label class="lbl" for="mp-status">Status <span style="color:#E0594E">*</span></label>
                      <template x-if="bolehAdmin">
                        <select id="mp-status" class="inp-sm inp-blue" x-model="p.status">
                          <template x-if="statusAwal === 'PENDING_ACTIVATION'"><option value="PENDING_ACTIVATION" disabled>Menunggu aktivasi</option></template>
                          <option value="ACTIVE">Aktif</option>
                          <option value="INACTIVE">Nonaktif</option>
                        </select>
                      </template>
                      <template x-if="!bolehAdmin">
                        <input id="mp-status" class="inp-sm mp-kunci" readonly :value="labelStatus">
                      </template>
                      <div class="mp-galat" x-show="galat.status" x-text="galat.status"></div>
                    </div>

                    <div>
                      <label class="lbl" for="mp-gender">Gender <span style="color:#E0594E">*</span></label>
                      <select id="mp-gender" class="inp-sm inp-blue" x-model="p.gender">
                        <option value="">— Pilih —</option>
                        <option value="male">Laki-laki</option>
                        <option value="female">Perempuan</option>
                        <option value="other">Lainnya</option>
                      </select>
                      <div class="mp-galat" x-show="galat.gender" x-text="galat.gender"></div>
                    </div>
                    <div>
                      <label class="lbl" for="mp-zona">Zona waktu</label>
                      <select id="mp-zona" class="inp-sm inp-blue" x-model="p.timezone">
                        <option value="">— Tidak diatur —</option>
                        <template x-for="z in zonaWaktu" :key="z"><option :value="z" x-text="z" :selected="z === p.timezone"></option></template>
                      </select>
                      <div class="mp-galat" x-show="galat.timezone" x-text="galat.timezone"></div>
                    </div>

                    <div class="mp-penuh">
                      <label class="lbl" for="mp-bio">Deskripsi</label>
                      <textarea id="mp-bio" class="inp-sm inp-blue" rows="5" maxlength="2000" x-model="p.biography" style="line-height:1.6"></textarea>
                      <div class="mp-catatan">Tampil di halaman booking. Baris kosong memisahkan paragraf. Maksimal 2000 karakter.</div>
                      <div class="mp-galat" x-show="galat.biography" x-text="galat.biography"></div>
                    </div>

                    <div class="mp-penuh">
                      <span class="lbl">Tanda tangan</span>
                      <canvas x-ref="ttd" width="360" height="120" class="mp-ttd" aria-label="Kanvas tanda tangan"
                              x-init="$nextTick(() => gambarUlangTtd())"
                              x-on:pointerdown.prevent="ttdMulai($event)" x-on:pointermove="ttdGerak($event)"
                              x-on:pointerup="ttdSelesai()" x-on:pointerleave="ttdSelesai()" x-on:pointercancel="ttdSelesai()"></canvas>
                      <div style="display:flex;gap:8px;margin-top:6px">
                        <button type="button" class="btn-white" style="padding:6px 12px;font-size:12.5px" x-on:click="ttdUndo()" :disabled="ttdGaris.length === 0">Undo</button>
                        <button type="button" class="btn-white" style="padding:6px 12px;font-size:12.5px" x-on:click="ttdClear()">Clear</button>
                      </div>
                      <div class="mp-catatan">Gambar dengan mouse atau jari. Dipakai di dokumen medis.</div>
                      <div class="mp-galat" x-show="galat.signature" x-text="galat.signature"></div>
                    </div>
                  </div>
                </div>
              </section>

              {{-- Alamat --}}
              <section class="mp-bagian" aria-labelledby="mp-alamat-judul">
                <div class="mp-bagian-judul" id="mp-alamat-judul">Alamat</div>
                <div class="mp-grid">
                  <div class="mp-penuh">
                    <label class="lbl" for="mp-alamat">Alamat</label>
                    <input id="mp-alamat" class="inp-sm inp-blue" x-model="p.address" maxlength="255">
                    <div class="mp-galat" x-show="galat.address" x-text="galat.address"></div>
                  </div>
                  <div>
                    <label class="lbl" for="mp-kota">Kota</label>
                    <input id="mp-kota" class="inp-sm inp-blue" x-model="p.city" maxlength="100">
                    <div class="mp-galat" x-show="galat.city" x-text="galat.city"></div>
                  </div>
                  <div>
                    <label class="lbl" for="mp-negara">Negara</label>
                    <input id="mp-negara" class="inp-sm inp-blue" x-model="p.country" maxlength="100">
                    <div class="mp-galat" x-show="galat.country" x-text="galat.country"></div>
                  </div>
                  <div>
                    <label class="lbl" for="mp-kodepos">Kode pos</label>
                    <input id="mp-kodepos" class="inp-sm inp-blue" x-model="p.postalCode" maxlength="20">
                    <div class="mp-galat" x-show="galat.postalCode" x-text="galat.postalCode"></div>
                  </div>
                  <div>
                    <label class="lbl" for="mp-peta">Google Map URL</label>
                    <input id="mp-peta" type="url" class="inp-sm inp-blue" x-model="p.googleMapUrl" maxlength="500" placeholder="https://maps.app.goo.gl/…">
                    <div class="mp-galat" x-show="galat.googleMapUrl" x-text="galat.googleMapUrl"></div>
                  </div>
                </div>
              </section>

              {{-- Kualifikasi --}}
              <section class="mp-bagian" aria-labelledby="mp-kualifikasi-judul">
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
                  <div class="mp-bagian-judul" id="mp-kualifikasi-judul" style="margin:0">Kualifikasi</div>
                  <button type="button" class="btn-white" style="padding:6px 12px;font-size:12.5px" x-on:click="tambahKualifikasi()" :disabled="p.qualifications.length >= MAKS_KUALIFIKASI">+ Tambah</button>
                </div>
                <div style="overflow-x:auto">
                  <table class="mp-tabel">
                    <thead><tr><th style="width:44px">No</th><th>Gelar</th><th>Universitas</th><th style="width:110px">Tahun</th><th style="width:80px">Aksi</th></tr></thead>
                    <tbody>
                      <template x-for="(q, i) in p.qualifications" :key="i">
                        <tr>
                          <td x-text="i + 1"></td>
                          <td><input class="inp-sm inp-blue" x-model="q.degree" maxlength="120" :aria-label="`Gelar baris ${i + 1}`"></td>
                          <td><input class="inp-sm inp-blue" x-model="q.university" maxlength="160" :aria-label="`Universitas baris ${i + 1}`"></td>
                          <td><input class="inp-sm inp-blue" type="number" min="1950" :max="tahunMaks" x-model="q.year" :aria-label="`Tahun baris ${i + 1}`"></td>
                          <td><button type="button" class="btn-white" style="padding:6px 10px;font-size:12.5px;color:#D7453B" x-on:click="hapusKualifikasi(i)" :aria-label="`Hapus baris ${i + 1}`">Hapus</button></td>
                        </tr>
                      </template>
                      <tr x-show="p.qualifications.length === 0"><td colspan="5" style="color:#9499AE;font-size:13px">Belum ada kualifikasi.</td></tr>
                    </tbody>
                  </table>
                </div>
                <div class="mp-galat" x-show="galatKualifikasi" x-text="galatKualifikasi"></div>
              </section>
            </div>
          </template>
        </div>

        <div class="mp-kaki">
          <div role="alert" x-show="galat.umum" x-text="galat.umum" style="margin-right:auto;background:#FCE9E7;color:#D7453B;font-size:12.5px;font-weight:600;padding:8px 12px;border-radius:10px"></div>
          <button type="button" class="btn-white" x-on:click="tutup()" :disabled="menyimpan">Batal</button>
          <button type="button" class="btn-primary" x-on:click="simpan()" :disabled="menyimpan || memuat || !p" x-text="menyimpan ? 'Menyimpan…' : 'Simpan'"></button>
        </div>
      </div>
    </div>
  </template>
</div>
```

(c) `resources/views/dashboard.blade.php`:

1. In `@push('head')`, directly after the `jadwal-mingguan.js` `<script>` line (line 8), add:

```blade
{{-- Komponen modal profil psikolog (partial dashboard.partials.modal-profil) — berkas
     terpisah supaya bisa diuji lewat tests/js/modal-profil.test.mjs. --}}
<script src="/js/modal-profil.js?v={{ substr(md5_file(public_path('js/modal-profil.js')), 0, 8) }}"></script>
```

2. Settings card. Replace:

```blade
            <div style="font-size:13px;color:#8A90A6;margin-bottom:18px;line-height:1.6">Foto, bio, spesialisasi, dan nomor HP yang dilihat klien di halaman booking.</div>
            <a class="btn-white" href="/dashboard/profil" style="text-decoration:none;display:inline-flex;align-items:center">Ubah Profil</a>
```

with:

```blade
            <div style="font-size:13px;color:#8A90A6;margin-bottom:18px;line-height:1.6">Foto, data diri, spesialisasi, alamat, kualifikasi, dan tanda tangan. Foto, bio, dan spesialisasi tampil untuk klien di halaman booking.</div>
            <button type="button" class="btn-white" style="display:inline-flex;align-items:center" x-on:click="$dispatch('pq-buka-profil', { mode: 'saya' })">Ubah Profil</button>
```

3. Professionals row (line 4088). Replace:

```blade
<a class="btn-white" style="padding:6px 12px;font-size:12.5px;text-decoration:none" x-show="r.id != null" :href="`/dashboard/professionals/${r.id}/profil`" :aria-label="`Ubah profil ${r.name}`">Profil</a>
```

with:

```blade
<button type="button" class="btn-white" style="padding:6px 12px;font-size:12.5px" x-show="r.id != null" x-on:click="$dispatch('pq-buka-profil', { mode: 'psikolog', id: r.id })" :aria-label="`Ubah profil ${r.name}`">Profil</button>
```

Keep the surrounding `@if (($role ?? null) === 'super')` … `@endif` exactly as they are.

4. Directly above the line `  {{-- TOAST --}}`, add:

```blade
  {{-- Modal profil psikolog: psikolog untuk dirinya, super admin untuk psikolog mana pun. --}}
  @if (in_array($role ?? null, ['psikolog', 'super'], true))
    @include('dashboard.partials.modal-profil', ['peranProfil' => $role])
  @endif

```

- [ ] **Step 4: Run the tests, the full FE suite, and the JS scripts.**
  - `--filter ProfilPsikologMasukTest`: PASS.
  - The full FE suite (the command without `--filter`). Expected: the only failures are the 11 geo tests. A failure in `FokusModalTest`, `DeadFeatureAuditTest` or any other dashboard test is ours; fix it before committing.
  - JS scripts:
    ```bash
    for f in tests/js/*.test.mjs; do node "$f" >/dev/null 2>&1 || echo "FAILED $f"; done
    ```
    Expected: no `FAILED` line for `modal-profil.test.mjs`. For any other script that fails, run the same loop in `../main`. It must fail there too.
  - `/bin/grep -n "@" resources/views/dashboard/partials/modal-profil.blade.php`: no hits (no Blade directives in the partial).

- [ ] **Step 5: Commit**

```bash
git add public/css/app.css resources/views/dashboard/partials/modal-profil.blade.php resources/views/dashboard.blade.php tests/Feature/ProfilPsikologMasukTest.php
git commit -m "feat(profil): modal profil psikolog ala KiviCare di dashboard (Settings dan tabel Professionals)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 8: Release (needs the user's OK at every outward step)

This task writes no code. It is the checklist after everything is green.

- [ ] **Step 1:** Run the full plugin, BE and FE suites, plus `node tests/js/modal-profil.test.mjs`, one last time. Report the counts.
- [ ] **Step 2:** Push both `feat/modal-profil-psikolog` branches and open the PRs. Ask the user first.
- [ ] **Step 3: Plugin 1.12.0 to Hostinger.** Use the 1.11.0 procedure:
  1. Compare the live checksums against 1.11.0, i.e. origin/main without `tests/`.
  2. Make a backup tgz and a backup directory in `~/plugin-backups/`.
  3. Upload to a staging directory, run `php -l`, then swap the directories.
  4. Check with `wp plugin list` and a 200 health check.

  Ask the user first. Without 1.12.0, Google Map URL, signature and clearing the timezone report "saved" but are dropped.
- [ ] **Step 4:** The user merges the BE PR. Check that the Hostinger build of the merge commit is in `hbuilds/current`. Auto-deploy has skipped merges before.
- [ ] **Step 5:** The user merges the FE PR. Check that the GitHub Actions deploy ran; re-run it if it did not.
- [ ] **Step 6: Manual browser check with the user.** PHPUnit cannot run Alpine, so check these by hand.
  1. **Psikolog:** Settings → Ubah Profil.
     - The modal opens and every field is filled.
     - Tab stays inside the modal.
     - Draw a signature, try Undo and Clear, then draw again.
     - Change the phone number to `+62` plus a number, add a qualification, pick a timezone, and save. Expect the "Profil disimpan" toast.
     - Reopen the modal: the values are there.
     - In WP Admin → Doctors, the phone shows `+62 …`, and the address, Google Map URL and signature are there.
  2. **Psikolog:** `/dashboard/profil` opens the dashboard with the modal open, and the URL loses `?profil=`.
  3. **Super admin:** Professionals → Profil for one psychologist.
     - Change the status. The table row follows after saving.
     - Type a new specialty and press Enter. It appears as a chip.
     - Atur klinik opens the Klinik modal on top. Escape closes only the Klinik modal. Connect or disconnect a clinic: after closing, the chips follow.
  4. **Super admin:** `/dashboard/professionals/{id}/profil` opens the Professionals tab with that modal.
  5. **Clinic admin:** no modal, and no Profil button.
  6. **Narrow screen (< 720px):** the grid is one column, and the footer stays at the bottom.

---

## Self-review

**Spec coverage:**

| Spec item | Task |
|---|---|
| §1 modal layout | 7 |
| §1 special controls: phone | 5 (`NomorHp`), 6, 7 |
| §1 special controls: specialty create | 4, 5, 6 |
| §1 special controls: signature | 1, 3, 6, 7 |
| §1 special controls: timezone | 1, 3, 6 |
| §1 special controls: clinic chips and Atur klinik | 2 (`clinics`), 6 (`sinkronKlinik`), 7 |
| §1 special controls: status | 5, 6 |
| §1 special controls: email | 3, 5 |
| §2 access matrix | 3 (`SELF_EDITABLE`), 5 (FE drops email/status from a psychologist; `staff:*`), 7 (partial only for psikolog/super) |
| §3 entry points and old URLs | 5 (redirects, view deleted), 7 (Settings, Professionals, `?profil=`) |
| §4 FE routes and JSON shapes | 5 |
| §4 BE GET fields and signature gate | 2 |
| §4 BE PATCH validation table | 3 |
| §4 slug vs clinic | 3 |
| §4 POST specialties | 4 |
| §4 plugin | 1 |
| §5 tests | every task |
| §6 release order | 8 |

**Placeholder scan:** none. Every code step has complete code, and every command is exact.

**Type and name consistency:**
- `getProfessional(id, { withSignature })` is defined in Task 2 and used by the route (Task 2) and the tests (Tasks 2 and 3).
- `parseProfileFields`, `findClinicClashForRename`, `emailSchema` and `QualificationRow` are defined and consumed in Task 3.
- `createSpecialty`, `specialtyValueOf`, `findActiveSpecializationByLabel` and `createSpecialization` are defined in Task 4.
- FE JSON keys match between Tasks 5, 6 and 7:
  - `profil.*` includes `hpKode`, `hpNomor`, `specialtyIds`, `specialtyLepas`, `qualifications[].year` (a string) and `clinics`.
  - The 422 response carries `errors` (keyed by BE names), plus `fotoTersimpan`.
  - The specialty endpoint answers `spesialisasi`.
- The members the Task 7 markup uses all exist in the Task 6 component, including `tglMaks`, `tahunMaks`, `labelStatus`, `galatKualifikasi`, `sinkronKlinik`, `klinikDibuka` and `MAKS_KUALIFIKASI`.

**Decisions this plan makes where the spec is open:**
1. **Slug vs clinic.** The spec says "klinik aktif". The check uses every clinic, inactive ones included, the same rule as `services/practice/clinic-names.ts`, because those can be reactivated. Only a changed slug is checked, so a psychologist whose name already equals a clinic's can still save.
2. **Clinic names.** The BE GET gains `clinics: [{id, name}]`, which the spec's list does not name. The chips need names, and the psychologist cannot call the super-only `/professionals/{id}/clinics`.
3. **Where the Alpine component lives.** It is in `public/js/modal-profil.js`, like `jadwal-mingguan.js`, and the partial holds only markup. That way the component can be tested with node, and it avoids Blade compiling `@` inside script code. The monolith gets no new logic either way.
4. **Timezone.** A stored timezone that the runtime's IANA list lacks is accepted unchanged, so saving an untouched form cannot fail or clear it.
5. **Signature size.** "≤ 200 KB" is measured on the whole data URL. The plugin's own cap is 256 KB, as a backstop.
6. **Phone.** The FE server parses and composes the number in `App\Support\NomorHp`. The modal sends `hpKode` and `hpNomor`.
7. **Status for a pending psychologist.** A super admin sees "Menunggu aktivasi" as a disabled option. The status is sent only when they pick Aktif or Nonaktif.
