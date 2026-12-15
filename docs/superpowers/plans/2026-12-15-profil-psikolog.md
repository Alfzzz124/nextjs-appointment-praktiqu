# Profil Psikolog Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a psychologist (and a super admin, for any psychologist) edit bio, specialties, phone number and profile photo from the Laravel FE, and show the photo on the booking page.

**Architecture:** FE page → BE `/api/v1/professionals/*` → `praktiqu-endpoint` WordPress plugin, the only writer of `wp_usermeta`. Specialties are written in KiviCare's `{id, label}` format, chosen from `wp_kc_static_data`. Photos go into the WP media library through the existing `/media` endpoint with a new `profile-photo` context. The attachment id is stored in `doctor_profile_image`. Reads build the photo URL from `_wp_attached_file`.

**Tech Stack:** WordPress plugin (PHP 8.4, plain-PHP tests in `php:8.4-cli`), Next.js 14 route handlers + Prisma raw SQL (vitest, MySQL test DB in Docker), Laravel 11 + Blade/Alpine (PHPUnit in `php:8.4-cli`).

**Spec:** `docs/superpowers/specs/2026-12-15-profil-psikolog-design.md`

## Global Constraints

- Who may edit: the psychologist for themselves, and SUPER_ADMIN for anyone. No clinic admin, no receptionist.
- Fields: bio, specialties, phone number, photo. Name, email, SIP/SIK and type are NOT editable here.
- Bio is plain text, max 2000 characters, line breaks kept. Never convert it back to HTML.
- Specialties are only ids from `wp_kc_static_data` with `type='specialization' AND status=1`, max 20. Stored as `[{"id":"<id>","label":"<label>"}]`.
- Phone: `^\+?[0-9][0-9 \-]{6,18}[0-9]$` after trimming. Empty string clears it.
- Photo: `image/jpeg`, `image/png` or `image/webp`, max 2 MB (2 * 1024 * 1024 bytes), magic-byte checked.
- Plugin version **1.11.0**. Release order: plugin → BE → FE.
- Repos:
  - BE + plugin: `/home/ahmad/projects/nextjs-appointment-praktiqu/.claude/worktrees/profil-psikolog`, branch `feat/profil-psikolog`.
  - FE: `/home/ahmad/projects/praktiqu-fe/profil-psikolog`, branch `feat/profil-psikolog`.
- Commit trailer on every commit: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Code comments follow each repo's habit: English in BE/plugin, Indonesian in FE.

## How to run tests

- **Plugin** (from the BE worktree):
  ```bash
  cd Wordpress-Plugin && tar cf - praktiqu-endpoint | docker run --rm -i php:8.4-cli sh -c 'mkdir -p /src && tar xf - -C /src && cd /src/praktiqu-endpoint && php tests/<file>.php'
  ```
  Bind mounts from WSL come up empty, which is why the source is piped in with tar.
- **BE:** `npx vitest run <paths>`. The MySQL test DB container `praktiqu-mysql` must be up. Use `npx tsc --noEmit -p .` for types.
- **FE** (from `/home/ahmad/projects/praktiqu-fe/profil-psikolog`, once only: `cp ../main/.env . && rm -f vendor && mkdir vendor`):
  ```bash
  docker run --rm -v "$PWD/..":/pf -v "$PWD/../main/vendor":/pf/profil-psikolog/vendor -w /pf/profil-psikolog php:8.4-cli php vendor/bin/phpunit --no-coverage --filter <Test>
  ```
  Never symlink `vendor`: the classmap then loads another worktree's source. The 11 geo tests (`NegaraPengunjungTest`, `GeoPerbaruiTest`, `LandingLanguageTest`) fail with main's vendor and are not ours.

## File map

**Plugin** (`Wordpress-Plugin/praktiqu-endpoint/`)
- `includes/class-praktiqu-endpoint-doctors.php`: `specialty_ids` resolution, list items as objects, `profile_image = 0` deletes.
- `includes/class-praktiqu-endpoint-media.php`: `profile-photo` context, images only.
- `includes/class-praktiqu-endpoint-rest-controller.php`: `profile-photo` in the `/media` context enum.
- `praktiqu-endpoint.php`, `readme.txt`: version 1.11.0.
- `tests/test-doctors-profile.php` (new), `tests/test-media-context.php` (new).

**BE** (`src/`)
- `repositories/wp/doctors.repo.ts`: `SpecialtyItem`, `specialtyItemsOf`, `WpDoctor.specialtyItems`.
- `repositories/wp/doctor-photos.repo.ts` (new): `wpUploadsBaseUrl`, `findDoctorPhotoUrls`, `findDoctorPhotoUrl`.
- `repositories/wp/doctors.write.ts`: `specialtyIds` → `specialty_ids`.
- `lib/wp-endpoint.ts`: `UploadContext` gains `'profile-photo'`.
- `services/professional/validation.ts`: `contactNumberSchema`, `specialtyIdsSchema`.
- `services/professional/professional.service.ts`: PATCH handles `specialtyIds`/`contactNumber`/biography length; `getProfessional` adds `photoUrl`, `specialtyItems`.
- `services/professional/photo.service.ts` (new): `setProfessionalPhoto`, `removeProfessionalPhoto`.
- `services/professional/route-scope.ts`: `canEditOwnProfile`.
- `app/api/v1/professionals/[id]/photo/route.ts` (new): POST, DELETE.
- `app/api/v1/professionals/specialties/route.ts` (new): GET.
- `services/public/public-catalog.service.ts`: `photoUrl` on `PublicProfessional`.
- Tests:
  - `tests/unit/specialty-items.test.ts`
  - `tests/repositories/wp-doctor-photos.repo.test.ts`
  - `tests/unit/professional-profile-update.test.ts`
  - `tests/unit/professional-photo-route.test.ts`
  - `tests/unit/public/professional-photo.test.ts`
  - registry `tests/helpers/id-blocks.ts`

**FE** (`/home/ahmad/projects/praktiqu-fe/profil-psikolog`)
- `app/Http/Controllers/ProfilPsikologController.php` (new).
- `resources/views/dashboard/profil-psikolog.blade.php` (new).
- `routes/web.php`: four routes.
- `resources/views/dashboard.blade.php`: Settings card "Profil Saya" and a "Profil" button in the Professionals table.
- `app/Services/BookingApi.php`: `foto` on `psy` and roster entries.
- `resources/views/booking.blade.php`: photo instead of initials, `choosePsy` copies `foto`.
- Tests: `tests/Feature/ProfilPsikologTest.php`, `tests/Feature/ProfilPsikologMasukTest.php`, `tests/Feature/BookingFotoPsikologTest.php`.

---

### Task 1: Plugin: specialties by id and photo removal

**Files:**
- Modify: `Wordpress-Plugin/praktiqu-endpoint/includes/class-praktiqu-endpoint-doctors.php` (`update()`, `write_profile_meta()`, new `resolve_specialties()`, `sanitize_list_item()`)
- Create test: `Wordpress-Plugin/praktiqu-endpoint/tests/test-doctors-profile.php`

**Interfaces:**
- Produces: `PUT /praktiqu/v1/doctors/{id}`
  - accepts `specialty_ids: int[]`: 400 `praktiqu_invalid_specialty` on an unknown or inactive id, `[]` clears;
  - accepts `profile_image: 0`, which deletes the photo meta.

- [ ] **Step 1: Write the failing test** — create `tests/test-doctors-profile.php`:

```php
<?php
/**
 * Doctors::update() profile writes: specialty_ids resolved into KiviCare's {id,label}
 * objects, and profile_image = 0 removing the photo. Plain PHP, runs in php:8.4-cli
 * like the other files here.
 */

declare(strict_types=1);

namespace {
    use PraktiQU\Endpoint\Doctors;

    define('ABSPATH', __DIR__ . '/');
    define('ARRAY_A', 'ARRAY_A');

    final class WP_Error
    {
        public function __construct(public string $code = '', public string $message = '', public mixed $data = null)
        {
        }

        public function get_error_code(): string
        {
            return $this->code;
        }

        public function get_error_data(): mixed
        {
            return $this->data;
        }
    }

    final class WP_REST_Request
    {
    }

    final class WP_User
    {
        public string $first_name = '';
        public string $last_name = '';
        public string $user_email = '';
        public string $user_login = '';
        /** @var string[] */
        public array $roles = [];

        public function __construct(public int $ID)
        {
            $row = $GLOBALS['users'][$ID] ?? [];
            $this->first_name = $row['first_name'] ?? '';
            $this->last_name = $row['last_name'] ?? '';
            $this->user_email = $row['user_email'] ?? '';
            $this->user_login = $row['user_login'] ?? '';
            $this->roles = $row['roles'] ?? [];
        }
    }

    function is_wp_error($thing): bool { return $thing instanceof WP_Error; }
    function sanitize_email(string $email): string { return trim($email); }
    function is_email(string $email): bool { return filter_var($email, FILTER_VALIDATE_EMAIL) !== false; }
    function sanitize_text_field(string $text): string { return trim(strip_tags($text)); }
    function sanitize_textarea_field(string $text): string { return trim(strip_tags($text)); }
    function email_exists(string $email) { return false; }
    function wp_update_user(array $data) { $GLOBALS['updated_users'][] = $data; return $data['ID']; }
    function get_user_by(string $field, $value) { return isset($GLOBALS['users'][(int) $value]) ? new WP_User((int) $value) : false; }
    function get_user_meta(int $user_id, string $key, bool $single = false) { return $GLOBALS['meta'][$user_id][$key] ?? ''; }
    function update_user_meta(int $user_id, string $key, $value): void { $GLOBALS['meta'][$user_id][$key] = $value; }
    function delete_user_meta(int $user_id, string $key): void { unset($GLOBALS['meta'][$user_id][$key]); }
    function wp_json_encode($value, int $flags = 0) { return json_encode($value, $flags); }
    function wp_get_attachment_url(int $id): string { return ''; }
    function current_time(string $type): string { return '2026-12-15 00:00:00'; }
    function do_action(string $hook, ...$args): void {}

    final class FakeWpdb
    {
        public string $prefix = 'wp_';
        public string $usermeta = 'wp_usermeta';

        public function prepare(string $query, ...$args): string
        {
            return vsprintf(str_replace(['%s', '%d'], ["'%s'", '%d'], $query), $args);
        }

        /** Models only the specialization lookup: type + status=1 + id IN (...). */
        public function get_results(string $query, $output = null): array
        {
            if (preg_match('/id IN \(([0-9, ]+)\)/', $query, $m) !== 1) {
                return [];
            }
            $ids = array_map('intval', explode(',', $m[1]));
            $out = [];
            foreach ($GLOBALS['static'] as $row) {
                if ($row['type'] === 'specialization' && $row['status'] === 1 && in_array($row['id'], $ids, true)) {
                    $out[] = ['id' => (string) $row['id'], 'label' => $row['label']];
                }
            }
            return $out;
        }

        public function get_var(string $query) { return null; }
        public function insert(string $table, array $row, array $format = []): int { return 1; }
    }

    function reset_world(): void
    {
        global $wpdb;
        $wpdb = new FakeWpdb();
        $GLOBALS['users'] = [501 => ['user_email' => 'psi@contoh.id', 'first_name' => 'Psi', 'roles' => ['kiviCare_doctor']]];
        $GLOBALS['meta'] = [501 => [
            'basic_data' => json_encode(['mobile_number' => '+62 811', 'specialties' => [['id' => '9', 'label' => 'Lama']]]),
            'doctor_profile_image' => 77,
        ]];
        $GLOBALS['static'] = [
            ['id' => 27, 'type' => 'specialization', 'status' => 1, 'label' => 'Psikolog'],
            ['id' => 30, 'type' => 'specialization', 'status' => 1, 'label' => 'Psikoterapis'],
            ['id' => 31, 'type' => 'specialization', 'status' => 0, 'label' => 'Nonaktif'],
            ['id' => 40, 'type' => 'blood_group', 'status' => 1, 'label' => 'A+'],
        ];
        $GLOBALS['updated_users'] = [];
    }

    require_once __DIR__ . '/../includes/class-praktiqu-endpoint-doctors.php';

    $failures = 0;

    function check(string $label, $actual, $expected): void
    {
        global $failures;
        if ($actual === $expected) {
            echo "  ok   {$label}\n";
            return;
        }
        $failures++;
        echo "  FAIL {$label}\n       expected: " . var_export($expected, true) . "\n       actual:   " . var_export($actual, true) . "\n";
    }

    function update(array $params): array
    {
        $r = (new Doctors())->update(501, $params, new WP_REST_Request());
        return $r instanceof WP_Error ? [$r->get_error_data()['status'] ?? null, $r->get_error_code()] : [200, $r];
    }

    function basic(): array
    {
        return json_decode((string) $GLOBALS['meta'][501]['basic_data'], true);
    }

    echo "specialty_ids\n";
    reset_world();
    check('resolved', update(['specialty_ids' => [30, 27]])[0], 200);
    check('written as KiviCare objects, in request order', basic()['specialties'], [['id' => '30', 'label' => 'Psikoterapis'], ['id' => '27', 'label' => 'Psikolog']]);
    check('other basic_data keys kept', basic()['mobile_number'], '+62 811');

    reset_world();
    update(['specialty_ids' => [27, '27']]);
    check('duplicates collapse', basic()['specialties'], [['id' => '27', 'label' => 'Psikolog']]);

    reset_world();
    update(['specialty_ids' => []]);
    check('empty clears', basic()['specialties'], []);

    foreach (['unknown' => [999], 'inactive' => [31], 'other type' => [40], 'not a number' => ['abc'], 'zero' => [0], 'not a list' => '27'] as $label => $ids) {
        reset_world();
        $before = $GLOBALS['meta'][501]['basic_data'];
        check("{$label} refused", update(['specialty_ids' => $ids, 'first_name' => 'Baru']), [400, 'praktiqu_invalid_specialty']);
        check("{$label}: basic_data untouched", $GLOBALS['meta'][501]['basic_data'], $before);
        check("{$label}: user row untouched", $GLOBALS['updated_users'], []);
    }

    echo "\ncontact_number\n";
    reset_world();
    update(['contact_number' => '+62 812-3456-7890']);
    check('written to mobile_number', basic()['mobile_number'], '+62 812-3456-7890');
    check('specialties kept', basic()['specialties'], [['id' => '9', 'label' => 'Lama']]);

    echo "\nprofile_image\n";
    reset_world();
    update(['profile_image' => 0]);
    check('0 deletes the meta', array_key_exists('doctor_profile_image', $GLOBALS['meta'][501]), false);
    reset_world();
    update(['profile_image' => 88]);
    check('id sets it', $GLOBALS['meta'][501]['doctor_profile_image'], 88);
    reset_world();
    update(['first_name' => 'X']);
    check('absent leaves it', $GLOBALS['meta'][501]['doctor_profile_image'], 77);

    echo "\n";
    if ($failures > 0) {
        echo "{$failures} FAILURE(S)\n";
        exit(1);
    }
    echo "ALL PASS\n";
}
```

- [ ] **Step 2: Run it and see it fail.** Run the plugin command with `tests/test-doctors-profile.php`. Expected: FAIL lines for `specialty_ids` (written as `[]` or strings) and for `0 deletes the meta`.

- [ ] **Step 3: Implement.** In `class-praktiqu-endpoint-doctors.php`:

(a) In `update()`, directly after the `professional_status` validation block (before `foreach (['first_name', 'last_name'] as $key)`), add the following. Validation has to happen before anything is written:

```php
        // Specialties chosen from KiviCare's list arrive as ids and are stored the way
        // KiviCare stores them: [{id, label}]. Strings here render as nothing in WP
        // Admin. Resolved before any write so a bad id changes nothing.
        if (array_key_exists('specialty_ids', $params)) {
            $resolved = $this->resolve_specialties($params['specialty_ids']);
            if (is_wp_error($resolved)) {
                return $resolved;
            }
            $params['specialties'] = $resolved;
            unset($params['specialty_ids']);
        }
```

(b) In `write_profile_meta()`, replace the list branch:

```php
            $basic[$key] = in_array($key, ['qualifications', 'specialties'], true)
                ? array_values(array_map(static fn ($item) => self::sanitize_list_item($item), (array) $value))
                : sanitize_text_field((string) $value);
```

and replace the `profile_image` block:

```php
        if (array_key_exists('profile_image', $params)) {
            $image = (int) $params['profile_image'];
            if ($image > 0) {
                update_user_meta($user_id, 'doctor_profile_image', $image);
            } elseif ($merge) {
                // 0 on update removes the photo; the attachment itself stays in the
                // media library, which KiviCare may still reference.
                delete_user_meta($user_id, 'doctor_profile_image');
            }
        }
```

(c) Add two private methods to the class (next to `registration_number_taken()`):

```php
    /**
     * Ids from wp_kc_static_data (type specialization, active) → KiviCare's objects.
     *
     * @return list<array{id:string,label:string}>|\WP_Error
     */
    private function resolve_specialties(mixed $raw): array|\WP_Error
    {
        $invalid = static fn (string $why) => new \WP_Error('praktiqu_invalid_specialty', $why, ['status' => 400]);
        if (!is_array($raw)) {
            return $invalid('specialty_ids must be a list of ids.');
        }

        $ids = [];
        foreach ($raw as $value) {
            $id = filter_var($value, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
            if ($id === false) {
                return $invalid('specialty_ids must be positive integers.');
            }
            $ids[$id] = true;
        }
        $ids = array_keys($ids);
        if ($ids === []) {
            return [];
        }

        global $wpdb;
        $table = $wpdb->prefix . 'kc_static_data';
        $placeholders = implode(',', array_fill(0, count($ids), '%d'));
        $rows = $wpdb->get_results($wpdb->prepare(
            "SELECT id, label FROM {$table} WHERE type = 'specialization' AND status = 1 AND id IN ({$placeholders})",
            ...$ids
        ), ARRAY_A);

        $labels = [];
        foreach ((array) $rows as $row) {
            $labels[(int) $row['id']] = (string) $row['label'];
        }

        $out = [];
        foreach ($ids as $id) {
            if (!isset($labels[$id])) {
                return $invalid("Unknown or inactive specialty id {$id}.");
            }
            $out[] = ['id' => (string) $id, 'label' => $labels[$id]];
        }
        return $out;
    }

    /** A list item is a plain string or KiviCare's {id, label} object. */
    private static function sanitize_list_item(mixed $item): mixed
    {
        if (is_array($item) && isset($item['label'])) {
            return [
                'id'    => sanitize_text_field((string) ($item['id'] ?? '')),
                'label' => sanitize_text_field((string) $item['label']),
            ];
        }
        return sanitize_text_field((string) $item);
    }
```

- [ ] **Step 4: Run the test again, plus the existing doctor test.**
  - `tests/test-doctors-profile.php`: expected `ALL PASS`.
  - `tests/test-doctors-registration.php`: expected `ALL PASS`. This one shims no `get_results`, and it does not need it.

- [ ] **Step 5: Commit**

```bash
git add Wordpress-Plugin/praktiqu-endpoint/includes/class-praktiqu-endpoint-doctors.php Wordpress-Plugin/praktiqu-endpoint/tests/test-doctors-profile.php
git commit -m "feat(plugin): spesialisasi psikolog lewat id KiviCare, foto bisa dihapus

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 2: Plugin: `profile-photo` upload context and version 1.11.0

**Files:**
- Modify: `includes/class-praktiqu-endpoint-media.php`, `includes/class-praktiqu-endpoint-rest-controller.php:323-327`, `praktiqu-endpoint.php:6,19`, `readme.txt`
- Create test: `tests/test-media-context.php`

**Interfaces:**
- Produces: `POST /praktiqu/v1/media` with `context=profile-photo`.
  - Saves into `/kivicare-uploads`, which is public.
  - Non-image files get 400 `praktiqu_unsupported_type`.
  - `Media::mime_allowed(string $context, string $mime): bool`.

- [ ] **Step 1: Write the failing test** — `tests/test-media-context.php`:

```php
<?php
/** Media::mime_allowed(): profile photos are images only; other contexts unchanged. */

declare(strict_types=1);

namespace {
    use PraktiQU\Endpoint\Media;

    define('ABSPATH', __DIR__ . '/');
    require_once __DIR__ . '/../includes/class-praktiqu-endpoint-media.php';

    $failures = 0;
    function check(string $label, $actual, $expected): void
    {
        global $failures;
        if ($actual === $expected) { echo "  ok   {$label}\n"; return; }
        $failures++;
        echo "  FAIL {$label}\n";
    }

    foreach (['image/jpeg', 'image/png', 'image/webp'] as $mime) {
        check("profile-photo accepts {$mime}", Media::mime_allowed('profile-photo', $mime), true);
    }
    foreach (['image/gif', 'application/pdf', 'image/svg+xml', ''] as $mime) {
        check("profile-photo refuses '{$mime}'", Media::mime_allowed('profile-photo', $mime), false);
    }
    check('medical-report unrestricted here', Media::mime_allowed('medical-report', 'application/pdf'), true);
    check('custom-field unrestricted here', Media::mime_allowed('custom-field', 'application/pdf'), true);

    echo $failures > 0 ? "{$failures} FAILURE(S)\n" : "ALL PASS\n";
    exit($failures > 0 ? 1 : 0);
}
```

- [ ] **Step 2: Run it and see it fail.** Expected: a fatal "Call to undefined method … mime_allowed".

- [ ] **Step 3: Implement.** In `class-praktiqu-endpoint-media.php`:

```php
    private const SUBDIR_BY_CONTEXT = [
        'medical-report' => '/kivicare-reports',
        'custom-field'   => '/kivicare-uploads',
        // Public: a profile photo is shown on the booking page. kivicare-reports is
        // `Deny from all`.
        'profile-photo'  => '/kivicare-uploads',
    ];

    /** Contexts that accept only these MIME types. Others accept whatever WP allows. */
    private const MIMES_BY_CONTEXT = [
        'profile-photo' => ['image/jpeg', 'image/png', 'image/webp'],
    ];

    public static function mime_allowed(string $context, string $mime): bool
    {
        $allowed = self::MIMES_BY_CONTEXT[$context] ?? null;
        return $allowed === null || in_array($mime, $allowed, true);
    }
```

In `sideload()`, directly after `$subdir = self::SUBDIR_BY_CONTEXT[$context] ?? …;`:

```php
        if (isset(self::MIMES_BY_CONTEXT[$context])) {
            // Real type from the bytes and the name, not the client's Content-Type.
            $check = wp_check_filetype_and_ext((string) $file['tmp_name'], (string) ($file['name'] ?? ''));
            if (!self::mime_allowed($context, (string) ($check['type'] ?? ''))) {
                return new \WP_Error(
                    'praktiqu_unsupported_type',
                    'Only JPG, PNG or WebP images are accepted for a profile photo.',
                    ['status' => 400]
                );
            }
        }
```

In `class-praktiqu-endpoint-rest-controller.php`, in the `/media` route args, change the enum to `['medical-report', 'custom-field', 'profile-photo']`.

Version: in `praktiqu-endpoint.php`, change `1.10.2` to `1.11.0` in both places. In `readme.txt`, set `Stable tag: 1.11.0` and add above `= 1.10.2 =`:

```
= 1.11.0 =
* PUT /doctors/{id} accepts specialty_ids: ids of active specializations in
  wp_kc_static_data, stored in basic_data.specialties as KiviCare's {id, label}
  objects. An unknown or inactive id answers 400 praktiqu_invalid_specialty and
  writes nothing.
* profile_image: 0 on PUT /doctors/{id} removes the photo.
* POST /media context=profile-photo: JPG/PNG/WebP only, stored in the public
  kivicare-uploads folder.

```

- [ ] **Step 4: Run all plugin tests that need no DB.**

```bash
cd Wordpress-Plugin && tar cf - praktiqu-endpoint | docker run --rm -i php:8.4-cli sh -c 'mkdir -p /src && tar xf - -C /src && cd /src/praktiqu-endpoint && for f in includes/*.php *.php; do php -l $f >/dev/null || echo LINT-FAIL $f; done; for t in tests/test-*.php; do case $t in *-db.php) continue;; esac; php $t >/tmp/o 2>&1 || { echo "FAILED: $t"; tail -5 /tmp/o; }; done; echo done'
```

Expected: only `done`, with no `LINT-FAIL` and no `FAILED`.

- [ ] **Step 5: Commit**

```bash
git add Wordpress-Plugin/praktiqu-endpoint
git commit -m "feat(plugin): 1.11.0 — unggah foto profil (gambar saja) dan spesialisasi berbasis id

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 3: BE: read specialty ids and photo URLs

**Files:**
- Modify: `src/repositories/wp/doctors.repo.ts` (type `WpDoctor`, mapper, import)
- Create: `src/repositories/wp/doctor-photos.repo.ts`
- Modify: `tests/helpers/id-blocks.ts` (register block)
- Test: `tests/unit/specialty-items.test.ts`, `tests/repositories/wp-doctor-photos.repo.test.ts`

**Interfaces:**
- Produces:
  - `export type SpecialtyItem = { id: number | null; label: string }`
  - `export function specialtyItemsOf(value: unknown): SpecialtyItem[]`
  - `WpDoctor.specialtyItems: SpecialtyItem[]`
  - `export function wpUploadsBaseUrl(): string`
  - `export async function findDoctorPhotoUrls(doctorIds: bigint[]): Promise<Map<string, string>>`, keyed by `String(id)`
  - `export async function findDoctorPhotoUrl(doctorId: bigint): Promise<string | null>`

- [ ] **Step 1: Write the failing tests.**

`tests/unit/specialty-items.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { specialtyItemsOf } from '@/repositories/wp/doctors.repo';

describe('specialtyItemsOf', () => {
  it('keeps KiviCare ids and labels', () => {
    expect(specialtyItemsOf([{ id: '27', label: 'Psikolog' }, { id: 30, label: 'Psikoterapis' }])).toEqual([
      { id: 27, label: 'Psikolog' },
      { id: 30, label: 'Psikoterapis' },
    ]);
  });

  it('reads plain strings as label-only items', () => {
    expect(specialtyItemsOf(['Psikolog Anak'])).toEqual([{ id: null, label: 'Psikolog Anak' }]);
  });

  it('drops entries without a label and a non-positive id', () => {
    expect(specialtyItemsOf([{ id: '5' }, { id: '0', label: 'X' }, null])).toEqual([{ id: null, label: 'X' }]);
  });

  it('treats KiviCare\'s empty string as no specialties', () => {
    expect(specialtyItemsOf('')).toEqual([]);
  });
});
```

`tests/repositories/wp-doctor-photos.repo.test.ts`:

```ts
/**
 * Photo URLs come from _wp_attached_file + the public uploads base, not wp_posts.guid:
 * the guid keeps the domain the file was uploaded on, and the site has moved since.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/db';
import { assertTestDb } from '../billing/fixtures';
import { idBlock } from '../helpers/id-blocks';
import { findDoctorPhotoUrl, findDoctorPhotoUrls } from '@/repositories/wp/doctor-photos.repo';

const { BASE, END } = idBlock('repositories/wp-doctor-photos.repo.test.ts');
const WITH_PHOTO = BASE + 1;
const NO_PHOTO = BASE + 2;
const ZERO_PHOTO = BASE + 3;
const DANGLING = BASE + 4;
const ATTACHMENT = BASE + 100;

async function wipe() {
  await prisma.$executeRawUnsafe(`DELETE FROM wp_usermeta WHERE user_id >= ? AND user_id < ?`, BASE, END);
  await prisma.$executeRawUnsafe(`DELETE FROM wp_postmeta WHERE post_id >= ? AND post_id < ?`, BASE, END);
}

beforeAll(async () => {
  assertTestDb();
  vi.stubEnv('WORDPRESS_UPLOADS_URL', 'https://wp.test/wp-content/uploads/');
  await wipe();
  await prisma.$executeRawUnsafe(
    `INSERT INTO wp_usermeta (user_id, meta_key, meta_value) VALUES (?, 'doctor_profile_image', ?), (?, 'doctor_profile_image', '0'), (?, 'doctor_profile_image', ?)`,
    WITH_PHOTO, String(ATTACHMENT), ZERO_PHOTO, DANGLING, String(BASE + 999),
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO wp_postmeta (post_id, meta_key, meta_value) VALUES (?, '_wp_attached_file', 'kivicare-uploads/foto gisella.jpg')`,
    ATTACHMENT,
  );
});

afterAll(async () => {
  await wipe();
  vi.unstubAllEnvs();
});

describe('findDoctorPhotoUrls', () => {
  it('builds the public URL from the attached file, encoding each path segment', async () => {
    const urls = await findDoctorPhotoUrls([BigInt(WITH_PHOTO), BigInt(NO_PHOTO), BigInt(ZERO_PHOTO), BigInt(DANGLING)]);
    expect(Object.fromEntries(urls)).toEqual({
      [String(WITH_PHOTO)]: 'https://wp.test/wp-content/uploads/kivicare-uploads/foto%20gisella.jpg',
    });
  });

  it('answers an empty map for no ids without querying', async () => {
    expect((await findDoctorPhotoUrls([])).size).toBe(0);
  });

  it('single lookup', async () => {
    expect(await findDoctorPhotoUrl(BigInt(NO_PHOTO))).toBeNull();
    expect(await findDoctorPhotoUrl(BigInt(WITH_PHOTO))).toMatch(/foto%20gisella\.jpg$/);
  });
});
```

Register the block in `tests/helpers/id-blocks.ts`, after the `9_440_000` row:

```ts
  [9_450_000, 'repositories/wp-doctor-photos.repo.test.ts', 'wp_usermeta (by user_id), wp_postmeta (by post_id)'],
```

- [ ] **Step 2: Run and see them fail.** `npx vitest run tests/unit/specialty-items.test.ts tests/repositories/wp-doctor-photos.repo.test.ts`. Expected: "specialtyItemsOf is not exported" and "Cannot find module doctor-photos.repo".

- [ ] **Step 3: Implement.**

In `src/repositories/wp/doctors.repo.ts`:
- Add `labelOf` to the existing import from `./wp-user`. That is where `strArray` already comes from: `import { …, labelOf, strArray } from './wp-user';`.
- Add above `export type WpDoctor`:

```ts
/** A specialty as KiviCare stores it: `{ id, label }`, or a bare label from older writes. */
export type SpecialtyItem = { id: number | null; label: string };

export function specialtyItemsOf(value: unknown): SpecialtyItem[] {
  if (!Array.isArray(value)) return [];
  const out: SpecialtyItem[] = [];
  for (const entry of value) {
    const label = labelOf(entry);
    if (label === null) continue;
    let id: number | null = null;
    if (entry !== null && typeof entry === 'object') {
      const n = Number((entry as Record<string, unknown>).id);
      if (Number.isInteger(n) && n > 0) id = n;
    }
    out.push({ id, label });
  }
  return out;
}
```

- In `WpDoctor`, after `specialties: string[];`, add `specialtyItems: SpecialtyItem[];`.
- In the row mapper, after `specialties: strArray(basic.specialties),`, add `specialtyItems: specialtyItemsOf(basic.specialties),`.

Create `src/repositories/wp/doctor-photos.repo.ts`:

```ts
/**
 * A doctor's profile photo: `wp_usermeta.doctor_profile_image` holds an attachment id,
 * and the file path relative to the uploads folder is that attachment's
 * `_wp_attached_file`. The URL is built from the public uploads base rather than read
 * from `wp_posts.guid`, which keeps whatever domain the file was uploaded on.
 */
import { prisma } from '@/lib/db';

export const DOCTOR_PHOTO_META_KEY = 'doctor_profile_image';

/** `WORDPRESS_UPLOADS_URL` when set, else `${WORDPRESS_URL}/wp-content/uploads`. No trailing slash. */
export function wpUploadsBaseUrl(): string {
  const explicit = process.env.WORDPRESS_UPLOADS_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const wp = (process.env.WORDPRESS_URL ?? 'http://localhost:9001').trim().replace(/\/+$/, '');
  return `${wp}/wp-content/uploads`;
}

export async function findDoctorPhotoUrls(doctorIds: bigint[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (doctorIds.length === 0) return out;

  const rows = await prisma.$queryRawUnsafe<Array<{ user_id: bigint | number; file: string | null }>>(
    `SELECT um.user_id, pm.meta_value AS file
       FROM wp_usermeta AS um
       JOIN wp_postmeta AS pm
         ON pm.post_id = CAST(um.meta_value AS UNSIGNED)
        AND pm.meta_key = '_wp_attached_file'
      WHERE um.meta_key = ?
        AND um.meta_value NOT IN ('', '0')
        AND um.user_id IN (${doctorIds.map(() => '?').join(',')})`,
    DOCTOR_PHOTO_META_KEY,
    ...doctorIds,
  );

  const base = wpUploadsBaseUrl();
  for (const row of rows) {
    const file = (row.file ?? '').trim().replace(/^\/+/, '');
    if (file === '') continue;
    out.set(String(row.user_id), `${base}/${file.split('/').map(encodeURIComponent).join('/')}`);
  }
  return out;
}

export async function findDoctorPhotoUrl(doctorId: bigint): Promise<string | null> {
  return (await findDoctorPhotoUrls([doctorId])).get(String(doctorId)) ?? null;
}
```

- [ ] **Step 4: Run the new tests and the registry guard.**
  - `npx vitest run tests/unit/specialty-items.test.ts tests/repositories/wp-doctor-photos.repo.test.ts tests/unit/test-id-blocks.test.ts tests/repositories/wp-doctors.repo.test.ts`: all PASS.
  - `npx tsc --noEmit -p .`: 0 errors. If a test builds a `WpDoctor` literal, add `specialtyItems: []` to it.

- [ ] **Step 5: Commit**

```bash
git add src/repositories/wp/doctors.repo.ts src/repositories/wp/doctor-photos.repo.ts tests/unit/specialty-items.test.ts tests/repositories/wp-doctor-photos.repo.test.ts tests/helpers/id-blocks.ts
git commit -m "feat(profesional): baca id spesialisasi dan URL foto psikolog

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 4: BE: PATCH with `specialtyIds`/`contactNumber`, GET with the photo

**Files:**
- Modify:
  - `src/services/professional/validation.ts`
  - `src/services/professional/professional.service.ts` (`ProfessionalDetail`, `SELF_EDITABLE`, `updateProfessional`, `getProfessional`)
  - `src/repositories/wp/doctors.write.ts` (`UpdateDoctorInput`, `toRequestBody` map)
- Test: `tests/unit/professional-profile-update.test.ts`

**Interfaces:**
- Consumes: `specialtyItemsOf` and `WpDoctor.specialtyItems` (Task 3), `findDoctorPhotoUrl` (Task 3), `listSpecializations()` from `@/repositories/wp/static-data.repo`.
- Produces:
  - `ProfessionalDetail` gains `photoUrl: string | null; specialtyItems: SpecialtyItem[]`.
  - PATCH accepts `specialtyIds: number[]`, validated against the active list, otherwise 422 `fields.specialtyIds`.
  - PATCH validates `contactNumber`, otherwise 422 `fields.contactNumber`.
  - PATCH caps `biography` at 2000, otherwise 422 `fields.biography`.
  - `UpdateDoctorInput.specialtyIds?: number[]` is sent to the plugin as `specialty_ids`.

- [ ] **Step 1: Write the failing test** — `tests/unit/professional-profile-update.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const updateDoctor = vi.fn();
const findDoctorById = vi.fn();
const listSpecializations = vi.fn();
const findDoctorPhotoUrl = vi.fn();

vi.mock('@/repositories/wp/doctors.write', () => ({ createDoctor: vi.fn(), updateDoctor }));
vi.mock('@/repositories/wp/doctors.repo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repositories/wp/doctors.repo')>()),
  findDoctorById,
  listDoctorClinicIds: vi.fn(async () => [46n]),
}));
vi.mock('@/repositories/wp/static-data.repo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repositories/wp/static-data.repo')>()),
  listSpecializations,
}));
vi.mock('@/repositories/wp/doctor-photos.repo', () => ({ findDoctorPhotoUrl, findDoctorPhotoUrls: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: { $queryRawUnsafe: vi.fn(async () => []) } }));
vi.mock('@/lib/audit', () => ({ professionalAudit: vi.fn(async () => undefined), statusChangeAudit: vi.fn(async () => undefined) }));

const { updateProfessional, getProfessional } = await import('@/services/professional/professional.service');

const doctor = {
  id: 1070n, email: 'g@contoh.id', firstName: 'Gisella', lastName: 'Tani', displayName: 'Gisella',
  registeredAt: new Date('2026-12-14T00:00:00Z'), description: 'Bio', timezone: null,
  professionalType: 'PSIKOLOG_KLINIS', registrationNumber: null, status: 'ACTIVE',
  mobileNumber: '+62 811', gender: null, dateOfBirth: null, address: null, city: null, country: null,
  postalCode: null, qualifications: [], specialties: ['Psikolog'],
  specialtyItems: [{ id: 27, label: 'Psikolog' }], yearsOfExperience: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  findDoctorById.mockResolvedValue(doctor);
  updateDoctor.mockResolvedValue({ id: 1070 });
  findDoctorPhotoUrl.mockResolvedValue('https://wp.test/u/f.jpg');
  listSpecializations.mockResolvedValue([
    { id: 27n, label: 'Psikolog', isActive: true },
    { id: 30n, label: 'Psikoterapis', isActive: true },
  ]);
});

describe('updateProfessional — profile fields', () => {
  it('forwards specialtyIds (deduplicated) and trimmed contactNumber, self-edit allowed', async () => {
    await updateProfessional(1070, { specialtyIds: [30, 27, 30], contactNumber: ' +62 812-3456-7890 ', biography: 'Baris 1\n\nBaris 2' }, 'actor', true);
    expect(updateDoctor).toHaveBeenCalledWith(1070, {
      description: 'Baris 1\n\nBaris 2',
      contactNumber: '+62 812-3456-7890',
      specialtyIds: [30, 27],
    });
  });

  it('empty contactNumber clears it', async () => {
    await updateProfessional(1070, { contactNumber: '' }, 'actor', true);
    expect(updateDoctor).toHaveBeenCalledWith(1070, { contactNumber: '' });
  });

  it.each([['abc'], ['123'], ['+62 812 3456 7890 1234 5'], ['08x2']])('rejects contactNumber %j', async (bad) => {
    await expect(updateProfessional(1070, { contactNumber: bad }, 'actor', true)).rejects.toMatchObject({
      _tag: 'validation', errors: { contactNumber: [expect.any(String)] },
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

  it('rejects a biography over 2000 characters', async () => {
    await expect(updateProfessional(1070, { biography: 'x'.repeat(2001) }, 'actor', true)).rejects.toMatchObject({
      _tag: 'validation', errors: { biography: [expect.any(String)] },
    });
  });

  it('still refuses non-profile fields on self-edit', async () => {
    await expect(updateProfessional(1070, { email: 'x@y.z' }, 'actor', true)).rejects.toMatchObject({ _tag: 'forbidden' });
  });
});

describe('getProfessional', () => {
  it('adds photoUrl and specialtyItems', async () => {
    const p = await getProfessional(1070);
    expect(p).toMatchObject({ photoUrl: 'https://wp.test/u/f.jpg', specialtyItems: [{ id: 27, label: 'Psikolog' }], clinicIds: [46] });
  });
});
```

- [ ] **Step 2: Run it and see it fail.** `npx vitest run tests/unit/professional-profile-update.test.ts`. Expected: FAIL. `specialtyIds` is forbidden on self-edit, there is no validation, and there is no `photoUrl`.

- [ ] **Step 3: Implement.**

`validation.ts`: add after `phoneSchema`:

```ts
/** Phone as typed in the profile form: digits, +, spaces, dashes; '' clears it. */
const CONTACT_NUMBER_REGEX = /^\+?[0-9][0-9 \-]{6,18}[0-9]$/;

export const contactNumberSchema = z
  .string()
  .trim()
  .refine(
    (v) => v === '' || CONTACT_NUMBER_REGEX.test(v),
    'Nomor HP hanya boleh angka, +, spasi, dan -, 8–20 karakter',
  );

/** Specialty ids from KiviCare's list. Duplicates collapse; order is kept. */
export const specialtyIdsSchema = z
  .array(z.number().int().positive())
  .max(20, 'Maksimal 20 spesialisasi')
  .transform((ids) => [...new Set(ids)]);
```

`doctors.write.ts`:
- `UpdateDoctorInput` becomes `Partial<Omit<CreateDoctorInput, 'password'>> & { status?: ProfessionalStatus; specialtyIds?: number[] }`.
- In `toRequestBody`'s map, add `['specialtyIds', 'specialty_ids'],` after `['specialties', 'specialties'],`.

`professional.service.ts`:
- imports:
  - `import { listSpecializations } from '@/repositories/wp/static-data.repo';`
  - `import { findDoctorPhotoUrl } from '@/repositories/wp/doctor-photos.repo';`
  - `type SpecialtyItem` from `doctors.repo`.
  - Add `contactNumberSchema, specialtyIdsSchema` to the `./validation` import.
- `ProfessionalDetail` gets two more fields:

```ts
  /** Public URL of the profile photo, or null. */
  photoUrl: string | null;
  /** Specialties with their KiviCare ids (null for a label-only legacy entry). */
  specialtyItems: SpecialtyItem[];
```

- `getProfessional`:

```ts
export async function getProfessional(id: number): Promise<ProfessionalDetail | null> {
  const doctor = await findDoctorById(BigInt(id));
  if (!doctor) return null;

  const [clinicIds, photoUrl] = await Promise.all([
    listDoctorClinicIds(doctor.id),
    findDoctorPhotoUrl(doctor.id),
  ]);
  return {
    ...toProfessional(doctor),
    clinicIds: clinicIds.map(Number),
    photoUrl,
    specialtyItems: doctor.specialtyItems ?? [],
  };
}
```

- `const SELF_EDITABLE = new Set(['biography', 'specialties', 'specialtyIds', 'contactNumber']);`
- In `updateProfessional`, after the `registrationNumber` block, add:

```ts
  const fieldError = (field: string, issues: z.ZodIssue[]) => ({
    _tag: 'validation' as const,
    errors: buildFieldErrors(issues.map((i) => ({ ...i, path: [field, ...i.path] }))),
  });

  if (typeof input.biography === 'string' && input.biography.length > 2000) {
    throw { _tag: 'validation' as const, errors: { biography: ['Bio maksimal 2000 karakter'] } };
  }

  let contactNumber: string | undefined;
  if (input.contactNumber !== undefined) {
    const parsedPhone = contactNumberSchema.safeParse(input.contactNumber ?? '');
    if (!parsedPhone.success) throw fieldError('contactNumber', parsedPhone.error.issues);
    contactNumber = parsedPhone.data;
  }

  let specialtyIds: number[] | undefined;
  if (input.specialtyIds !== undefined) {
    const parsedIds = specialtyIdsSchema.safeParse(input.specialtyIds);
    if (!parsedIds.success) throw fieldError('specialtyIds', parsedIds.error.issues);
    const active = new Set((await listSpecializations()).map((s) => Number(s.id)));
    const unknown = parsedIds.data.filter((sid) => !active.has(sid));
    if (unknown.length > 0) {
      throw {
        _tag: 'validation' as const,
        errors: { specialtyIds: [`Spesialisasi tidak dikenal atau nonaktif: ${unknown.join(', ')}`] },
      };
    }
    specialtyIds = parsedIds.data;
  }
```

- In the payload section, replace `if (typeof input.contactNumber === 'string') payload.contactNumber = input.contactNumber;` with:

```ts
  if (contactNumber !== undefined) payload.contactNumber = contactNumber;
  if (specialtyIds !== undefined) payload.specialtyIds = specialtyIds;
```

- [ ] **Step 4: Run it and see it pass, then the neighbours.**
  - `npx vitest run tests/unit/professional-profile-update.test.ts tests/unit/professional-sip-optional.test.ts tests/integration/professional/`: all PASS.
  - `npx tsc --noEmit -p .`: 0 errors.

- [ ] **Step 5: Commit**

```bash
git add src/services/professional/validation.ts src/services/professional/professional.service.ts src/repositories/wp/doctors.write.ts tests/unit/professional-profile-update.test.ts
git commit -m "feat(profesional): PATCH profil menerima specialtyIds dan nomor HP tervalidasi; GET membawa foto

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 5: BE: photo endpoint and specialty list

**Files:**
- Modify: `src/lib/wp-endpoint.ts` (`UploadContext`), `src/services/professional/route-scope.ts` (`canEditOwnProfile`)
- Create:
  - `src/services/professional/photo.service.ts`
  - `src/app/api/v1/professionals/[id]/photo/route.ts`
  - `src/app/api/v1/professionals/specialties/route.ts`
- Test: `tests/unit/professional-photo-route.test.ts`

**Interfaces:**
- Consumes: `uploadMedia` (`@/lib/wp-endpoint`), `validateUpload` (`@/services/uploads/validate-upload`), `updateDoctor`, `findDoctorPhotoUrl`, `listSpecializations`.
- Produces:
  - `POST /api/v1/professionals/{id}/photo` (multipart `file`) → `200 { photoUrl }` or `422 { fields: { file: [...] } }`.
  - `DELETE …/photo` → `204`.
  - `GET /api/v1/professionals/specialties` → `200 { data: [{ id: number, label: string }] }`.
  - Access: SUPER_ADMIN, or PROFESSIONAL acting on themselves. Otherwise 403; an unknown professional gets 404.
  - `canEditOwnProfile(scope, role): boolean`.

- [ ] **Step 1: Write the failing test** — `tests/unit/professional-photo-route.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const auth = vi.hoisted(() => ({ actor: { id: 'a1', role: 'PROFESSIONAL', practiceId: null } as { id: string; role: string; practiceId: null } }));
const scope = vi.hoisted(() => ({ value: { isSelf: true, sharesClinic: false } as null | { isSelf: boolean; sharesClinic: boolean } }));
const uploadMedia = vi.hoisted(() => vi.fn());
const updateDoctor = vi.hoisted(() => vi.fn());
const listSpecializations = vi.hoisted(() => vi.fn());

vi.mock('@/lib/auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth')>()),
  withAuth: (h: any) => (req: any, ctx?: any) => h(req, { actor: auth.actor, params: ctx?.params ?? {} }),
}));
vi.mock('@/services/professional/route-scope', async (orig) => ({
  ...(await orig<typeof import('@/services/professional/route-scope')>()),
  scopeFor: vi.fn(async () => (scope.value ? { kc: {}, ...scope.value } : null)),
}));
vi.mock('@/lib/wp-endpoint', async (orig) => ({ ...(await orig<typeof import('@/lib/wp-endpoint')>()), uploadMedia }));
vi.mock('@/repositories/wp/doctors.write', () => ({ createDoctor: vi.fn(), updateDoctor }));
vi.mock('@/repositories/wp/doctor-photos.repo', () => ({ findDoctorPhotoUrl: vi.fn(async () => 'https://wp.test/u/kivicare-uploads/f.jpg'), findDoctorPhotoUrls: vi.fn() }));
vi.mock('@/repositories/wp/static-data.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/static-data.repo')>()), listSpecializations }));
vi.mock('@/lib/audit', async (orig) => ({ ...(await orig<typeof import('@/lib/audit')>()), professionalAudit: vi.fn(async () => undefined) }));

const { POST, DELETE } = await import('@/app/api/v1/professionals/[id]/photo/route');
const { GET: SPECIALTIES } = await import('@/app/api/v1/professionals/specialties/route');

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0]);

function upload(bytes: Uint8Array, name: string, type: string) {
  const form = new FormData();
  form.append('file', new File([bytes], name, { type }));
  return new NextRequest('http://x/api/v1/professionals/1070/photo', { method: 'POST', body: form });
}
const params = { params: { id: '1070' } };

beforeEach(() => {
  vi.clearAllMocks();
  auth.actor = { id: 'a1', role: 'PROFESSIONAL', practiceId: null };
  scope.value = { isSelf: true, sharesClinic: false };
  uploadMedia.mockResolvedValue({ mediaId: 555, url: 'https://old.example/f.jpg', name: 'f' });
  updateDoctor.mockResolvedValue({ id: 1070 });
  listSpecializations.mockResolvedValue([{ id: 27n, label: 'Psikolog' }, { id: 30n, label: null }]);
});

describe('POST /professionals/{id}/photo', () => {
  it('a professional uploads their own photo', async () => {
    const res = await POST(upload(JPEG, 'foto.jpg', 'image/jpeg'), params);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ photoUrl: 'https://wp.test/u/kivicare-uploads/f.jpg' });
    expect(uploadMedia).toHaveBeenCalledWith(expect.objectContaining({ context: 'profile-photo', contentType: 'image/jpeg', filename: 'foto.jpg' }));
    expect(updateDoctor).toHaveBeenCalledWith(1070, { profileImageId: 555 });
  });

  it.each([
    ['another professional', 'PROFESSIONAL', false],
    ['a clinic admin', 'CLINIC_ADMIN', false],
    ['a receptionist', 'RECEPTIONIST', false],
  ])('%s is refused', async (_l, role, isSelf) => {
    auth.actor = { id: 'a2', role, practiceId: null };
    scope.value = { isSelf, sharesClinic: true };
    expect((await POST(upload(JPEG, 'foto.jpg', 'image/jpeg'), params)).status).toBe(403);
    expect(uploadMedia).not.toHaveBeenCalled();
  });

  it('super admin may upload for anyone', async () => {
    auth.actor = { id: 's', role: 'SUPER_ADMIN', practiceId: null };
    scope.value = { isSelf: false, sharesClinic: false };
    expect((await POST(upload(JPEG, 'foto.jpg', 'image/jpeg'), params)).status).toBe(200);
  });

  it('unknown professional is 404', async () => {
    scope.value = null;
    expect((await POST(upload(JPEG, 'foto.jpg', 'image/jpeg'), params)).status).toBe(404);
  });

  it.each([
    ['a GIF', GIF, 'a.gif', 'image/gif'],
    ['a PDF named .jpg (magic bytes)', new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]), 'a.jpg', 'image/jpeg'],
    ['over 2 MB', (() => { const b = new Uint8Array(2 * 1024 * 1024 + 1); b.set(JPEG); return b; })(), 'big.jpg', 'image/jpeg'],
  ])('rejects %s with 422 on `file`', async (_l, bytes, name, type) => {
    const res = await POST(upload(bytes, name, type), params);
    expect(res.status).toBe(422);
    expect((await res.json()).fields.file[0]).toEqual(expect.any(String));
    expect(uploadMedia).not.toHaveBeenCalled();
  });

  it('missing file is 422', async () => {
    const req = new NextRequest('http://x/api/v1/professionals/1070/photo', { method: 'POST', body: new FormData() });
    expect((await POST(req, params)).status).toBe(422);
  });
});

describe('DELETE /professionals/{id}/photo', () => {
  it('clears the photo', async () => {
    const res = await DELETE(new NextRequest('http://x', { method: 'DELETE' }), params);
    expect(res.status).toBe(204);
    expect(updateDoctor).toHaveBeenCalledWith(1070, { profileImageId: 0 });
  });

  it('clinic admin is refused', async () => {
    auth.actor = { id: 'c', role: 'CLINIC_ADMIN', practiceId: null };
    scope.value = { isSelf: false, sharesClinic: true };
    expect((await DELETE(new NextRequest('http://x', { method: 'DELETE' }), params)).status).toBe(403);
  });
});

describe('GET /professionals/specialties', () => {
  it('lists active specialties with a label', async () => {
    const res = await SPECIALTIES(new NextRequest('http://x'), { params: {} });
    expect(await res.json()).toEqual({ data: [{ id: 27, label: 'Psikolog' }] });
  });

  it('clinic admin is refused', async () => {
    auth.actor = { id: 'c', role: 'CLINIC_ADMIN', practiceId: null };
    expect((await SPECIALTIES(new NextRequest('http://x'), { params: {} })).status).toBe(403);
  });
});
```

- [ ] **Step 2: Run it and see it fail.** `npx vitest run tests/unit/professional-photo-route.test.ts`. Expected: "Cannot find module …/photo/route".

- [ ] **Step 3: Implement.**

`src/lib/wp-endpoint.ts`: `export type UploadContext = 'medical-report' | 'custom-field' | 'profile-photo';`

`src/services/professional/route-scope.ts`, after `canEdit`:

```ts
/**
 * Profile-only writes (photo; the FE profile page): SUPER_ADMIN for anyone, a
 * professional for themselves. Narrower than `canEdit` on purpose — clinic staff do
 * not manage a professional's public profile (spec 2026-12-15).
 */
export function canEditOwnProfile(scope: ProfessionalScope, actorRole: Actor['role']): boolean {
  if (actorRole === 'SUPER_ADMIN') return true;
  return actorRole === 'PROFESSIONAL' && scope.isSelf;
}
```

`src/services/professional/photo.service.ts`:

```ts
/**
 * Profile photo: stored as a WordPress attachment (plugin /media, context
 * `profile-photo`, images only), referenced by `doctor_profile_image`.
 */
import { uploadMedia } from '@/lib/wp-endpoint';
import { validateUpload, type AllowedMime } from '@/services/uploads/validate-upload';
import { updateDoctor } from '@/repositories/wp/doctors.write';
import { findDoctorPhotoUrl } from '@/repositories/wp/doctor-photos.repo';
import { professionalAudit } from '@/lib/audit';

export const PHOTO_MAX_BYTES = 2 * 1024 * 1024;
const PHOTO_MIMES: ReadonlySet<AllowedMime> = new Set<AllowedMime>(['image/jpeg', 'image/png', 'image/webp']);

export type PhotoValidationError = { _tag: 'validation'; errors: { file: string[] } };

function invalid(message: string): PhotoValidationError {
  return { _tag: 'validation', errors: { file: [message] } };
}

export async function setProfessionalPhoto(
  id: number,
  file: { name: string; bytes: Uint8Array },
  actorId: string,
): Promise<{ photoUrl: string }> {
  if (file.bytes.length > PHOTO_MAX_BYTES) throw invalid('Ukuran foto maksimal 2 MB.');
  const checked = validateUpload(file);
  if (!checked.ok || !PHOTO_MIMES.has(checked.mime)) throw invalid('Foto harus JPG, PNG, atau WebP.');

  const uploaded = await uploadMedia({
    filename: file.name,
    contentType: checked.mime,
    bytes: file.bytes,
    context: 'profile-photo',
  });
  await updateDoctor(id, { profileImageId: uploaded.mediaId });
  await professionalAudit('professional.updated', {
    professionalId: String(id),
    actorId,
    after: { fields: ['profileImageId'] },
  });

  return { photoUrl: (await findDoctorPhotoUrl(BigInt(id))) ?? uploaded.url };
}

export async function removeProfessionalPhoto(id: number, actorId: string): Promise<void> {
  await updateDoctor(id, { profileImageId: 0 });
  await professionalAudit('professional.updated', {
    professionalId: String(id),
    actorId,
    after: { fields: ['profileImageId'] },
  });
}
```

`src/app/api/v1/professionals/[id]/photo/route.ts`:

```ts
/**
 * POST   /api/v1/professionals/[id]/photo — upload a profile photo (multipart `file`)
 * DELETE /api/v1/professionals/[id]/photo — remove it
 *
 * SUPER_ADMIN for anyone, a professional for themselves (canEditOwnProfile).
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth, type Actor } from '@/lib/auth';
import { badGateway, forbidden, notFound, validationError } from '@/lib/problem-details';
import { WpEndpointError } from '@/lib/wp-endpoint';
import {
  canEditOwnProfile,
  invalidIdResponse,
  parseProfessionalId,
  scopeFor,
} from '@/services/professional/route-scope';
import {
  PHOTO_MAX_BYTES,
  removeProfessionalPhoto,
  setProfessionalPhoto,
} from '@/services/professional/photo.service';

type RouteParams = { params: { id: string } };

async function authorise(actor: Actor, rawId: string): Promise<number | NextResponse> {
  const id = parseProfessionalId(rawId);
  if (id === null) return invalidIdResponse();
  const scope = await scopeFor(actor, id);
  if (!scope) return NextResponse.json(notFound('professional_not_found', 'Professional not found'), { status: 404 });
  if (!canEditOwnProfile(scope, actor.role)) {
    return NextResponse.json(forbidden('forbidden', 'Cannot change this professional\'s photo'), { status: 403 });
  }
  return id;
}

function fileError(message: string): NextResponse {
  return NextResponse.json(validationError('validation_failed', message, undefined, { file: [message] }), { status: 422 });
}

function failure(err: unknown): NextResponse {
  if (typeof err === 'object' && err !== null && (err as { _tag?: string })._tag === 'validation') {
    const msg = (err as { errors: { file: string[] } }).errors.file[0] ?? 'Foto tidak valid.';
    return fileError(msg);
  }
  if (err instanceof WpEndpointError) {
    if (err.status === 400) return fileError('Foto ditolak server. Pakai JPG, PNG, atau WebP.');
    return NextResponse.json(badGateway('wordpress_unavailable', 'Foto belum bisa disimpan. Coba lagi.'), { status: 502 });
  }
  throw err;
}

export const POST = withAuth(async (req: NextRequest, ctx: RouteParams) => {
  const { actor } = ctx as { actor: Actor; params: RouteParams['params'] };
  const id = await authorise(actor, ctx.params.id);
  if (id instanceof NextResponse) return id;

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return fileError('Pilih foto.');
  }
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) return fileError('Pilih foto.');
  if (file.size > PHOTO_MAX_BYTES) return fileError('Ukuran foto maksimal 2 MB.');

  try {
    const result = await setProfessionalPhoto(id, { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) }, actor.id);
    return NextResponse.json(result);
  } catch (err) {
    return failure(err);
  }
});

export const DELETE = withAuth(async (_req: NextRequest, ctx: RouteParams) => {
  const { actor } = ctx as { actor: Actor; params: RouteParams['params'] };
  const id = await authorise(actor, ctx.params.id);
  if (id instanceof NextResponse) return id;

  try {
    await removeProfessionalPhoto(id, actor.id);
    return new NextResponse(null, { status: 204 });
  } catch (err) {
    return failure(err);
  }
});
```

`src/app/api/v1/professionals/specialties/route.ts`:

```ts
/**
 * GET /api/v1/professionals/specialties — the active specialization list (KiviCare's
 * wp_kc_static_data), for the profile form. A static segment, so it wins over [id].
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth, type Actor } from '@/lib/auth';
import { forbidden } from '@/lib/problem-details';
import { listSpecializations } from '@/repositories/wp/static-data.repo';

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
```

- [ ] **Step 4: Run it and see it pass.**
  - `npx vitest run tests/unit/professional-photo-route.test.ts tests/unit/access-scope/professionals-scope.test.ts`: PASS.
  - `npx tsc --noEmit -p .`: 0 errors.

- [ ] **Step 5: Commit**

```bash
git add src/lib/wp-endpoint.ts src/services/professional/route-scope.ts src/services/professional/photo.service.ts "src/app/api/v1/professionals/[id]/photo/route.ts" src/app/api/v1/professionals/specialties/route.ts tests/unit/professional-photo-route.test.ts
git commit -m "feat(profesional): unggah/hapus foto profil dan daftar pilihan spesialisasi

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 6: BE: `photoUrl` on the public endpoints

**Files:**
- Modify: `src/services/public/public-catalog.service.ts` (`PublicProfessional`, `toPublicProfessional`, `listPublicProfessionals`, `getPublicProfessional`)
- Test: `tests/unit/public/professional-photo.test.ts`

**Interfaces:**
- Consumes: `findDoctorPhotoUrls`, `findDoctorPhotoUrl` (Task 3).
- Produces: `PublicProfessional.photoUrl: string | null` on `/public/professionals`, `/public/professionals/{id}` and `/public/professionals/by-slug/{slug}`. The by-slug route goes through `getPublicProfessional`.

- [ ] **Step 1: Write the failing test** — `tests/unit/public/professional-photo.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const listDoctors = vi.fn();
const findDoctorById = vi.fn();
const findDoctorPhotoUrls = vi.fn();
const findDoctorPhotoUrl = vi.fn();

vi.mock('@/repositories/wp/doctors.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/doctors.repo')>()),
  listDoctors, findDoctorById,
}));
vi.mock('@/repositories/wp/doctor-photos.repo', () => ({ findDoctorPhotoUrls, findDoctorPhotoUrl }));
vi.mock('@/repositories/wp/clinic-sessions.repo', () => ({ listClinicSessions: vi.fn(async () => []) }));
vi.mock('@/services/approval/settings', () => ({
  professionalsRequiringApproval: vi.fn(async () => new Set<number>()),
  requiresApproval: vi.fn(async () => false),
}));

const { listPublicProfessionals, getPublicProfessional } = await import('@/services/public/public-catalog.service');

const doc = (id: number) => ({
  id: BigInt(id), email: `${id}@x.id`, firstName: 'Psi', lastName: String(id), displayName: 'Psi',
  registeredAt: new Date(), description: null, timezone: null, professionalType: null, registrationNumber: null,
  status: 'ACTIVE', mobileNumber: null, gender: null, dateOfBirth: null, address: null, city: null, country: null,
  postalCode: null, qualifications: [], specialties: [], specialtyItems: [], yearsOfExperience: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  listDoctors.mockResolvedValue({ items: [doc(1), doc(2)], total: 2 });
  findDoctorById.mockResolvedValue(doc(1));
  findDoctorPhotoUrls.mockResolvedValue(new Map([['1', 'https://wp.test/u/1.jpg']]));
  findDoctorPhotoUrl.mockResolvedValue('https://wp.test/u/1.jpg');
});

describe('public professionals photoUrl', () => {
  it('list: one lookup for the page, null when none', async () => {
    const list = await listPublicProfessionals({});
    expect(list.map((p) => [p.id, p.photoUrl])).toEqual([[1, 'https://wp.test/u/1.jpg'], [2, null]]);
    expect(findDoctorPhotoUrls).toHaveBeenCalledTimes(1);
    expect(findDoctorPhotoUrls).toHaveBeenCalledWith([1n, 2n]);
  });

  it('single', async () => {
    expect((await getPublicProfessional(1))?.photoUrl).toBe('https://wp.test/u/1.jpg');
  });
});
```

- [ ] **Step 2: Run it and see it fail.** `npx vitest run tests/unit/public/professional-photo.test.ts`. Expected: `photoUrl` is undefined. If the first argument of `listPublicProfessionals` has a different name, read its signature at `public-catalog.service.ts:148` and pass `{}` in the same shape.

- [ ] **Step 3: Implement** in `public-catalog.service.ts`:
- Import: `import { findDoctorPhotoUrl, findDoctorPhotoUrls } from '@/repositories/wp/doctor-photos.repo';`
- `PublicProfessional`: add `/** Public URL of the profile photo; null shows initials. */ photoUrl: string | null;`
- `toPublicProfessional(d, sessions, today, requiresApproval, photoUrl: string | null)`: add `photoUrl,` to the returned object.
- In `listPublicProfessionals`, next to `needApproval`: `const photos = await findDoctorPhotoUrls(doctors.map((d) => d.id));`. In the map, pass `photos.get(d.id.toString()) ?? null` as the 5th argument.
- In `getPublicProfessional`: `return toPublicProfessional(doctor, sessions, new Date(), await requiresApproval(Number(doctor.id)), await findDoctorPhotoUrl(doctor.id));`

- [ ] **Step 4: Run it and see it pass, then the public suites.**
  - `npx vitest run tests/unit/public tests/integration/public`: PASS.
  - `npx tsc --noEmit -p .`: 0 errors.
  - Then the whole BE suite: `npx vitest run`. Expected: all pass, the same count as main plus the new tests.

- [ ] **Step 5: Commit**

```bash
git add src/services/public/public-catalog.service.ts tests/unit/public/professional-photo.test.ts
git commit -m "feat(publik): photoUrl psikolog di daftar, detail, dan link pribadi

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 7: FE: Profil Psikolog page (data without the photo)

**Files:**
- Create: `app/Http/Controllers/ProfilPsikologController.php`, `resources/views/dashboard/profil-psikolog.blade.php`
- Modify: `routes/web.php` (two groups, next to `staff:psikolog` for the calendar, about line 448)
- Test: `tests/Feature/ProfilPsikologTest.php`

**Interfaces:**
- Consumes (BE):
  - `GET api/v1/professionals/{id}` → `{ fullName, biography, contactNumber, photoUrl, specialtyItems[] }`
  - `GET api/v1/professionals/specialties` → `{ data: [{id,label}] }`
  - `PATCH api/v1/professionals/{id}` with `{ biography, contactNumber, specialtyIds? }`; a 422 carries `fields`.
- Produces:
  - Routes `profil.saya` (GET/POST `/dashboard/profil`, `staff:psikolog`) and `profil.psikolog` (GET/POST `/dashboard/professionals/{id}/profil`, `staff:super`).
  - `ProfilPsikologController::spesialisasiTerpilih(array $items, array $pilihan): array{0: list<int>, 1: list<string>}`.

- [ ] **Step 1: Write the failing test** — `tests/Feature/ProfilPsikologTest.php`:

```php
<?php

namespace Tests\Feature;

use App\Http\Controllers\AuthController;
use App\Http\Controllers\ProfilPsikologController;
use App\Services\PraktiquApi;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

class ProfilPsikologTest extends TestCase
{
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

    private function fakeBackend(int $id = 1070): void
    {
        Http::fake([
            '*/api/v1/professionals/specialties' => Http::response(['data' => [
                ['id' => 27, 'label' => 'Psikolog'], ['id' => 30, 'label' => 'Psikoterapis'],
            ]]),
            "*/api/v1/professionals/{$id}" => fn (Request $r) => $r->method() === 'GET'
                ? Http::response([
                    'id' => $id, 'fullName' => 'Gisella Tani Pratiwi',
                    'biography' => '<p>Halo <b>saya</b></p><p>Paragraf dua</p>',
                    'contactNumber' => '+62 811', 'photoUrl' => null,
                    'specialtyItems' => [['id' => 27, 'label' => 'Psikolog'], ['id' => null, 'label' => 'Lama Sekali']],
                ])
                : Http::response(['id' => $id]),
        ]);
    }

    public function test_psikolog_melihat_profilnya_sendiri(): void
    {
        $this->fakeBackend();

        $this->withSession($this->sesi('psikolog'))->get('/dashboard/profil')
            ->assertOk()
            ->assertSee('Gisella Tani Pratiwi')
            ->assertSee("Halo saya\n\nParagraf dua", false)
            ->assertSee('value="+62 811"', false)
            ->assertSee('name="spesialisasi[]" value="27" checked', false)
            ->assertDontSee('name="spesialisasi[]" value="30" checked', false)
            ->assertSee('Lama Sekali');
    }

    public function test_peran_lain_tidak_bisa_membuka_halaman_psikolog(): void
    {
        Http::fake();
        $this->withSession($this->sesi('admin'))->get('/dashboard/profil')->assertRedirect();
        $this->withSession($this->sesi('psikolog'))->get('/dashboard/professionals/1071/profil')->assertRedirect();
        $this->withSession($this->sesi('admin'))->get('/dashboard/professionals/1071/profil')->assertRedirect();
        Http::assertNothingSent();
    }

    public function test_super_admin_membuka_profil_psikolog_mana_pun(): void
    {
        $this->fakeBackend(1071);

        $this->withSession($this->sesi('super', 1))->get('/dashboard/professionals/1071/profil')
            ->assertOk()->assertSee('/dashboard/professionals/1071/profil', false);
    }

    public function test_simpan_mengirim_patch_ke_dirinya_sendiri(): void
    {
        $this->fakeBackend();

        $this->withSession($this->sesi('psikolog'))->post('/dashboard/profil', [
            'bio' => "Baris satu\n\nBaris dua",
            'hp' => ' +62 812-3456-7890 ',
            'spesialisasi' => ['30', '27'],
            'spesialisasi_dimuat' => '1',
        ])->assertRedirect('/dashboard/profil')->assertSessionHas('profilPesan');

        Http::assertSent(fn (Request $r) => $r->method() === 'PATCH'
            && str_ends_with($r->url(), '/api/v1/professionals/1070')
            && $r->data() === ['biography' => "Baris satu\n\nBaris dua", 'contactNumber' => '+62 812-3456-7890', 'specialtyIds' => [30, 27]]);
    }

    public function test_tanpa_daftar_spesialisasi_spesialisasi_tidak_dikirim(): void
    {
        $this->fakeBackend();

        $this->withSession($this->sesi('psikolog'))->post('/dashboard/profil', ['bio' => '', 'hp' => ''])
            ->assertRedirect('/dashboard/profil');

        Http::assertSent(fn (Request $r) => $r->method() === 'PATCH'
            && $r->data() === ['biography' => '', 'contactNumber' => '']);
    }

    public function test_nomor_hp_salah_tidak_dikirim(): void
    {
        $this->fakeBackend();

        $this->withSession($this->sesi('psikolog'))->post('/dashboard/profil', ['hp' => '08x2'])
            ->assertSessionHasErrors('hp');

        Http::assertNotSent(fn (Request $r) => $r->method() === 'PATCH');
    }

    public function test_galat_422_backend_jatuh_ke_kolomnya(): void
    {
        Http::fake(['*/api/v1/professionals/1070' => Http::response([
            'status' => 422, 'code' => 'validation_failed',
            'fields' => ['specialtyIds' => ['Spesialisasi tidak dikenal atau nonaktif: 99']],
        ], 422)]);

        $this->withSession($this->sesi('psikolog'))->post('/dashboard/profil', ['spesialisasi' => ['99'], 'spesialisasi_dimuat' => '1'])
            ->assertSessionHasErrors(['spesialisasi' => 'Spesialisasi tidak dikenal atau nonaktif: 99']);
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

- [ ] **Step 2: Run it and see it fail.** Use the FE command with `--filter ProfilPsikologTest`. Expected: 404 or "Class ProfilPsikologController not found".

- [ ] **Step 3: Implement.**

`routes/web.php`: add the `use App\Http\Controllers\ProfilPsikologController;` import at the top next to the other `use` lines. Then, right after the `staff:psikolog` group for the calendar, add:

```php
// Profil psikolog (bio, spesialisasi, nomor HP, foto). Psikolog untuk dirinya
// sendiri — id-nya dari sesi, bukan dari URL — di luar grup staff:any dengan
// alasan yang sama seperti pengaturan kalender di atas.
Route::middleware('staff:psikolog')->group(function () {
    Route::get('/dashboard/profil', [ProfilPsikologController::class, 'milikSaya'])->name('profil.saya');
    Route::post('/dashboard/profil', [ProfilPsikologController::class, 'simpanMilikSaya'])->name('profil.saya.simpan');
});
// Super admin, psikolog mana pun — dari tombol Profil di tabel Professionals.
Route::middleware('staff:super')->group(function () {
    Route::get('/dashboard/professionals/{id}/profil', [ProfilPsikologController::class, 'milikPsikolog'])
        ->whereNumber('id')->name('profil.psikolog');
    Route::post('/dashboard/professionals/{id}/profil', [ProfilPsikologController::class, 'simpanMilikPsikolog'])
        ->whereNumber('id')->name('profil.psikolog.simpan');
});
```

`app/Http/Controllers/ProfilPsikologController.php`:

```php
<?php

namespace App\Http\Controllers;

use App\Services\ApiException;
use App\Services\BookingApi;
use App\Services\PraktiquApi;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\View\View;

/**
 * Profil psikolog yang dilihat klien: bio, spesialisasi, nomor HP, foto.
 *
 * Psikolog mengubah profilnya sendiri (/dashboard/profil, id dari sesi);
 * super admin mengubah profil psikolog mana pun
 * (/dashboard/professionals/{id}/profil). Peran lain dipulangkan oleh
 * middleware staff:<peran>. Backend menegakkan aturan yang sama.
 *
 * Bio disimpan sebagai teks biasa: plugin membuang tag saat menyimpan, dan
 * halaman booking menampilkannya dengan white-space: pre-line. Bio HTML lama
 * dimuat lewat BookingApi::teksBio().
 */
class ProfilPsikologController extends Controller
{
    public const HP_REGEX = '/^\+?[0-9][0-9 \-]{6,18}[0-9]$/';

    public function __construct(private readonly PraktiquApi $api) {}

    public function milikSaya(): View
    {
        return $this->halaman(self::idSaya(), route('profil.saya.simpan', [], false), AuthController::ROLE_DEST['psikolog']);
    }

    public function simpanMilikSaya(Request $request): RedirectResponse
    {
        return $this->simpan($request, self::idSaya(), route('profil.saya', [], false));
    }

    public function milikPsikolog(string $id): View
    {
        return $this->halaman($id, route('profil.psikolog.simpan', ['id' => $id], false), '/admin');
    }

    public function simpanMilikPsikolog(Request $request, string $id): RedirectResponse
    {
        return $this->simpan($request, $id, route('profil.psikolog', ['id' => $id], false));
    }

    // ── Halaman ─────────────────────────────────────────────────────────

    private function halaman(string $id, string $aksi, string $kembali): View
    {
        $p = $this->psikolog($id);
        $pilihan = $this->pilihanSpesialisasi();
        [$dipilih, $lepas] = self::spesialisasiTerpilih(
            is_array($p['specialtyItems'] ?? null) ? $p['specialtyItems'] : [],
            $pilihan ?? [],
        );

        return view('dashboard.profil-psikolog', [
            'nama' => (string) ($p['fullName'] ?? ''),
            'fotoUrl' => is_string($p['photoUrl'] ?? null) ? $p['photoUrl'] : null,
            'bio' => BookingApi::teksBio($p['biography'] ?? null),
            'hp' => (string) ($p['contactNumber'] ?? ''),
            // null = daftar gagal dimuat: kolom spesialisasi disembunyikan dan
            // tidak dikirim, supaya pilihan lama tidak terhapus diam-diam.
            'pilihan' => $pilihan,
            'dipilih' => $dipilih,
            'lepas' => $lepas,
            'aksi' => $aksi,
            'kembali' => $kembali,
        ]);
    }

    /**
     * Item spesialisasi psikolog → id yang tercentang, dan label yang tidak ada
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

    private function simpan(Request $request, string $id, string $halaman): RedirectResponse
    {
        $data = $request->validate([
            'bio' => ['nullable', 'string', 'max:2000'],
            'hp' => ['nullable', 'string', 'max:20', 'regex:'.self::HP_REGEX],
            'spesialisasi' => ['nullable', 'array', 'max:20'],
            'spesialisasi.*' => ['integer', 'min:1'],
            'spesialisasi_dimuat' => ['nullable', 'in:1'],
        ], [
            'bio.max' => 'Bio maksimal 2000 karakter.',
            'hp.regex' => 'Nomor HP hanya boleh angka, +, spasi, dan -, 8–20 karakter.',
            'hp.max' => 'Nomor HP hanya boleh angka, +, spasi, dan -, 8–20 karakter.',
            'spesialisasi.max' => 'Maksimal 20 spesialisasi.',
        ]);

        $body = [
            'biography' => str_replace(["\r\n", "\r"], "\n", (string) ($data['bio'] ?? '')),
            'contactNumber' => trim((string) ($data['hp'] ?? '')),
        ];
        if (($data['spesialisasi_dimuat'] ?? null) === '1') {
            $body['specialtyIds'] = array_values(array_map('intval', $data['spesialisasi'] ?? []));
        }

        try {
            $this->api->call('PATCH', "api/v1/professionals/{$id}", [], $body);
        } catch (ApiException $e) {
            return redirect($halaman)->withInput()->withErrors(self::galat($e));
        }

        return redirect($halaman)->with('profilPesan', 'Profil disimpan.');
    }

    // ── Bantuan ─────────────────────────────────────────────────────────

    private static function idSaya(): string
    {
        $id = (string) (AuthController::validProfile()['professionalId'] ?? '');
        abort_unless(preg_match('/^[1-9][0-9]*$/', $id) === 1, 404);

        return $id;
    }

    /** Detail psikolog dari backend. Tidak ada / di luar scope → 404; backend gagal → 503. */
    private function psikolog(string $id): array
    {
        try {
            $p = $this->api->get("api/v1/professionals/{$id}");
        } catch (ApiException $e) {
            abort_if(in_array($e->status, [403, 404], true), 404);
            abort(503, 'Profil tidak bisa dimuat. Muat ulang halaman.');
        }

        return is_array($p) ? $p : [];
    }

    /** @return array<int, array{id: int, label: string}>|null null bila gagal dimuat */
    private function pilihanSpesialisasi(): ?array
    {
        try {
            $res = $this->api->get('api/v1/professionals/specialties');
        } catch (ApiException) {
            return null;
        }
        $rows = is_array($res['data'] ?? null) ? $res['data'] : [];

        return array_values(array_map(
            fn ($o) => ['id' => (int) $o['id'], 'label' => (string) $o['label']],
            array_filter($rows, fn ($o) => is_array($o) && is_numeric($o['id'] ?? null) && is_string($o['label'] ?? null)),
        ));
    }

    /** `fields` backend → nama kolom form. */
    private static function galat(ApiException $e): array
    {
        $kolom = ['biography' => 'bio', 'contactNumber' => 'hp', 'specialtyIds' => 'spesialisasi', 'file' => 'foto'];
        $fields = is_array($e->body) && is_array($e->body['fields'] ?? null) ? $e->body['fields'] : [];
        $out = [];
        foreach ($fields as $nama => $pesan) {
            $out[$kolom[$nama] ?? 'umum'] = is_array($pesan) ? (string) ($pesan[0] ?? '') : (string) $pesan;
        }

        return $out ?: ['umum' => $e->status === 0 ? 'Server tidak bisa dihubungi. Coba lagi.' : 'Profil belum bisa disimpan. Coba lagi.'];
    }
}
```

`resources/views/dashboard/profil-psikolog.blade.php`:

```blade
@extends('layouts.base')

{{-- Profil psikolog — lihat ProfilPsikologController. --}}

@php
  $aksen = '#425FAD'; $teks = '#1E2236'; $redup = '#6B7090'; $garis = '#DDE1EC';
  $label = "display:block;font-size:13px;font-weight:700;color:{$teks};margin-bottom:6px";
  $kotak = "width:100%;border:1.5px solid {$garis};border-radius:12px;padding:11px 13px;font-size:14px;font-family:inherit;color:{$teks};background:#fff";
  $galat = 'font-size:12.5px;color:#C2410C;margin-top:6px';
  $inisial = collect(preg_split('/\s+/', trim($nama)))->filter()->take(2)->map(fn ($w) => mb_strtoupper(mb_substr($w, 0, 1)))->implode('');
  $tercentang = array_map('intval', old('spesialisasi', $dipilih));
@endphp

@section('title', 'Profil — '.$nama.' — PraktiQu')

@section('content')
<div style="max-width:720px;margin:0 auto;padding:28px 20px 64px">
  <a href="{{ $kembali }}" style="font-size:13.5px;color:{{ $redup }};text-decoration:none">← Kembali ke dashboard</a>

  <h1 style="font-size:26px;font-weight:800;color:{{ $teks }};letter-spacing:-.01em;margin:18px 0 6px">Profil Psikolog</h1>
  <p style="font-size:14px;color:{{ $redup }};line-height:1.65;margin:0 0 24px">
    {{ $nama }} — yang diisi di sini tampil untuk klien di halaman booking.
  </p>

  @if (session('profilPesan'))
    <div style="border:1.5px solid #BFE3D2;background:#F2FBF7;border-radius:14px;padding:14px 16px;margin-bottom:16px;font-size:14px;font-weight:700;color:#1B6B4A">{{ session('profilPesan') }}</div>
  @endif
  @error('umum')
    <div style="border:1.5px solid #F5C2B5;background:#FFF4F0;border-radius:14px;padding:14px 16px;margin-bottom:16px;font-size:13.5px;color:#9A3412">{{ $message }}</div>
  @enderror

  <form method="POST" action="{{ $aksi }}" enctype="multipart/form-data"
        style="background:#fff;border:1px solid #ECEEF3;border-radius:18px;padding:24px;display:flex;flex-direction:column;gap:22px">
    @csrf

    <div>
      <span style="{{ $label }}">Foto</span>
      <div style="display:flex;align-items:center;gap:16px">
        @if ($fotoUrl)
          <img src="{{ $fotoUrl }}" alt="Foto {{ $nama }}" style="width:84px;height:84px;border-radius:50%;object-fit:cover;border:1px solid {{ $garis }}">
        @else
          <div style="width:84px;height:84px;border-radius:50%;background:{{ $aksen }};color:#fff;display:flex;align-items:center;justify-content:center;font-size:26px;font-weight:800">{{ $inisial }}</div>
        @endif
        <div style="font-size:13px;color:{{ $redup }};line-height:1.6">
          <input type="file" name="foto" accept="image/jpeg,image/png,image/webp" data-maks-byte="2097152"
                 onchange="if (this.files[0] && this.files[0].size > this.dataset.maksByte) { alert('Ukuran foto maksimal 2 MB.'); this.value=''; }">
          <div>JPG, PNG, atau WebP, maksimal 2 MB.</div>
          @if ($fotoUrl)
            <label style="display:inline-flex;gap:6px;align-items:center;margin-top:6px"><input type="checkbox" name="hapus_foto" value="1"> Hapus foto</label>
          @endif
        </div>
      </div>
      @error('foto') <div style="{{ $galat }}">{{ $message }}</div> @enderror
    </div>

    <div>
      <label for="bio" style="{{ $label }}">Bio</label>
      <textarea id="bio" name="bio" rows="8" maxlength="2000" style="{{ $kotak }};line-height:1.6">{{ old('bio', $bio) }}</textarea>
      <div style="font-size:12.5px;color:{{ $redup }};margin-top:6px">Baris kosong memisahkan paragraf. Maksimal 2000 karakter.</div>
      @error('bio') <div style="{{ $galat }}">{{ $message }}</div> @enderror
    </div>

    <div>
      <span style="{{ $label }}">Spesialisasi</span>
      @if ($pilihan === null)
        <div style="font-size:13px;color:{{ $redup }}">Daftar spesialisasi tidak bisa dimuat, jadi spesialisasi tidak diubah kali ini.</div>
      @else
        <input type="hidden" name="spesialisasi_dimuat" value="1">
        <div style="display:flex;flex-wrap:wrap;gap:8px 16px">
          @foreach ($pilihan as $o)
            <label style="display:inline-flex;gap:6px;align-items:center;font-size:14px;color:{{ $teks }}">
              <input type="checkbox" name="spesialisasi[]" value="{{ $o['id'] }}"@if (in_array($o['id'], $tercentang, true)) checked @endif> {{ $o['label'] }}
            </label>
          @endforeach
        </div>
        @if ($lepas)
          <div style="font-size:12.5px;color:#8A5A00;margin-top:8px">Tidak ada di daftar dan akan dilepas saat disimpan: {{ implode(', ', $lepas) }}.</div>
        @endif
      @endif
      @error('spesialisasi') <div style="{{ $galat }}">{{ $message }}</div> @enderror
    </div>

    <div>
      <label for="hp" style="{{ $label }}">Nomor HP</label>
      <input id="hp" name="hp" type="tel" maxlength="20" value="{{ old('hp', $hp) }}" placeholder="+62 812-3456-7890" style="{{ $kotak }}">
      @error('hp') <div style="{{ $galat }}">{{ $message }}</div> @enderror
    </div>

    <div><button type="submit" class="btn-blue" style="padding:11px 22px">Simpan</button></div>
  </form>
</div>
@endsection
```

Note: the test checks `name="spesialisasi[]" value="27" checked`. Keep exactly one space before `checked`, as written above. Check that `layouts.base` is used by `dashboard/klinik-pemilik.blade.php`, and that `btn-blue` exists in that layout's CSS. If it does not, copy the button style from `klinik-pemilik.blade.php`.

- [ ] **Step 4: Run it and see it pass.** `--filter ProfilPsikologTest`: all PASS.

- [ ] **Step 5: Commit**

```bash
git add app/Http/Controllers/ProfilPsikologController.php resources/views/dashboard/profil-psikolog.blade.php routes/web.php tests/Feature/ProfilPsikologTest.php
git commit -m "feat(profil): halaman profil psikolog — bio, spesialisasi, nomor HP

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 8: FE: photo on the profile page (upload or delete, before the data)

**Files:**
- Modify: `app/Http/Controllers/ProfilPsikologController.php` (`simpan`, new `fotoDulu`)
- Test: `tests/Feature/ProfilPsikologTest.php` (append)

**Interfaces:**
- Consumes (BE): `POST api/v1/professionals/{id}/photo` (multipart `file`) → `{photoUrl}` or 422 `fields.file`; `DELETE …/photo` → 204.
- Produces: a failed photo stops the PATCH and sets an error on the `foto` field.

- [ ] **Step 1: Write the failing tests.** Append to `ProfilPsikologTest`, and add `use Illuminate\Http\UploadedFile;` at the top. Do NOT use `UploadedFile::fake()->image()`: the `php:8.4-cli` image has no GD extension. Add these constants to the class, and send real magic bytes through `createWithContent`; the `mimes` rule reads the content with finfo:

```php
    private const JPEG = "\xFF\xD8\xFF\xE0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xFF\xD9";
    private const PNG = "\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xDE";
```

Then the tests:

```php
    public function test_foto_diunggah_dulu_baru_data(): void
    {
        $this->fakeBackend();
        Http::fake(['*/api/v1/professionals/1070/photo' => Http::response(['photoUrl' => 'https://wp.test/f.jpg'])]);

        $this->withSession($this->sesi('psikolog'))->post('/dashboard/profil', [
            'bio' => 'x', 'foto' => UploadedFile::fake()->createWithContent('foto.jpg', self::JPEG),
        ])->assertRedirect('/dashboard/profil')->assertSessionHasNoErrors();

        $urutan = collect(Http::recorded())->map(fn ($pair) => $pair[0]->method().' '.parse_url($pair[0]->url(), PHP_URL_PATH))->values()->all();
        $this->assertSame(['POST /api/v1/professionals/1070/photo', 'PATCH /api/v1/professionals/1070'], $urutan);
    }

    public function test_foto_gagal_data_tidak_dikirim(): void
    {
        Http::fake([
            '*/api/v1/professionals/1070/photo' => Http::response(['status' => 422, 'fields' => ['file' => ['Foto harus JPG, PNG, atau WebP.']]], 422),
            '*' => Http::response([]),
        ]);

        $this->withSession($this->sesi('psikolog'))->post('/dashboard/profil', [
            'bio' => 'x', 'foto' => UploadedFile::fake()->createWithContent('foto.png', self::PNG),
        ])->assertSessionHasErrors(['foto' => 'Foto harus JPG, PNG, atau WebP.']);

        Http::assertNotSent(fn (Request $r) => $r->method() === 'PATCH');
    }

    public function test_hapus_foto(): void
    {
        $this->fakeBackend();
        Http::fake(['*/api/v1/professionals/1070/photo' => Http::response(null, 204)]);

        $this->withSession($this->sesi('psikolog'))->post('/dashboard/profil', ['bio' => 'x', 'hapus_foto' => '1'])
            ->assertRedirect('/dashboard/profil');

        Http::assertSent(fn (Request $r) => $r->method() === 'DELETE' && str_ends_with($r->url(), '/api/v1/professionals/1070/photo'));
    }

    public function test_bukan_gambar_ditolak_sebelum_dikirim(): void
    {
        Http::fake();

        $this->withSession($this->sesi('psikolog'))->post('/dashboard/profil', [
            'foto' => UploadedFile::fake()->create('cv.pdf', 10, 'application/pdf'),
        ])->assertSessionHasErrors('foto');

        Http::assertNothingSent();
    }
```

**Note on `Http::fake`:** a second `Http::fake()` call ADDS patterns, and the first match wins. In `test_foto_diunggah_dulu_baru_data`, the `.../1070` pattern from `fakeBackend()` does not match `.../1070/photo`, because Laravel's `Str::is` anchors the pattern. If the photo request still hits the wrong fake, register the photo pattern first: call `Http::fake([...photo...])` before `$this->fakeBackend()`.

- [ ] **Step 2: Run it and see it fail.** `--filter ProfilPsikologTest`: the 4 new tests FAIL. The photo is never sent, and the PDF is not rejected.

- [ ] **Step 3: Implement.** In `ProfilPsikologController`:
- Imports: `use Illuminate\Http\UploadedFile;` and `use Illuminate\Support\Facades\Http;`.
- Add to the validate rules: `'foto' => ['nullable', 'file', 'mimes:jpg,jpeg,png,webp', 'max:2048'], 'hapus_foto' => ['nullable', 'in:1'],`.
- Add these messages: `'foto.mimes' => 'Foto harus JPG, PNG, atau WebP.', 'foto.max' => 'Ukuran foto maksimal 2 MB.', 'foto.file' => 'Foto gagal dibaca. Pilih ulang berkasnya.'`.
- Insert right after `$request->validate(...)`:

```php
        // Foto dulu: kalau ditolak, data lain belum terkirim dan psikolog
        // cukup memperbaiki satu hal.
        $galatFoto = $this->fotoDulu($request, $id);
        if ($galatFoto !== null) {
            return redirect($halaman)->withInput($request->except('foto'))->withErrors(['foto' => $galatFoto]);
        }
```

- Add the method:

```php
    /** Unggah atau hapus foto. null = beres (atau tidak ada yang diminta). */
    private function fotoDulu(Request $request, string $id): ?string
    {
        $url = rtrim(config('praktiqu.base'), '/')."/api/v1/professionals/{$id}/photo";

        if ($request->hasFile('foto')) {
            /** @var UploadedFile $foto */
            $foto = $request->file('foto');
            // Berkas dibuka ulang di dalam closure: kirimMentah() bisa
            // memanggilnya dua kali (sebelum dan sesudah refresh token).
            $res = $this->api->kirimMentah(fn (?string $bearer) => Http::timeout(60)
                ->withToken((string) $bearer)
                ->withHeaders(PraktiquApi::headerIpKlien())
                ->attach('file', fopen($foto->getRealPath(), 'r'), $foto->getClientOriginalName())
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
```

- [ ] **Step 4: Run it and see it pass.** `--filter ProfilPsikologTest`: all PASS.

- [ ] **Step 5: Commit**

```bash
git add app/Http/Controllers/ProfilPsikologController.php tests/Feature/ProfilPsikologTest.php
git commit -m "feat(profil): unggah dan hapus foto profil psikolog

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 9: FE: entry points (Settings card and "Profil" button)

**Files:**
- Modify: `resources/views/dashboard.blade.php`:
  - Settings view: inside the psikolog-only `@if` block holding the Google Calendar card, around line 5553.
  - Professionals table header and row, lines 4072 and 4088.
- Test: `tests/Feature/ProfilPsikologMasukTest.php`

**Interfaces:**
- Consumes: routes `/dashboard/profil` and `/dashboard/professionals/{id}/profil` (Task 7).

- [ ] **Step 1: Write the failing test** — `tests/Feature/ProfilPsikologMasukTest.php`:

```php
<?php

namespace Tests\Feature;

use App\Http\Controllers\AuthController;
use App\Services\PraktiquApi;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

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

    public function test_psikolog_mendapat_kartu_profil_saya(): void
    {
        Http::fake(['*' => Http::response(['data' => []])]);

        $this->withSession($this->sesi('psikolog'))->get('/psikolog')
            ->assertOk()
            ->assertSee('Profil Saya')
            ->assertSee('href="/dashboard/profil"', false);
    }

    public function test_super_mendapat_tombol_profil_per_psikolog(): void
    {
        Http::fake(['*' => Http::response(['data' => []])]);

        $this->withSession($this->sesi('super'))->get('/admin')
            ->assertOk()
            ->assertSee('/dashboard/professionals/${r.id}/profil', false);
    }

    public function test_admin_klinik_tidak_mendapat_keduanya(): void
    {
        Http::fake(['*' => Http::response(['data' => []])]);

        $this->withSession($this->sesi('admin'))->get('/klinik')
            ->assertOk()
            ->assertDontSee('href="/dashboard/profil"', false)
            ->assertDontSee('/dashboard/professionals/${r.id}/profil', false);
    }
}
```

- [ ] **Step 2: Run it and see it fail.** `--filter ProfilPsikologMasukTest`: the first two FAIL.

- [ ] **Step 3: Implement** in `resources/views/dashboard.blade.php`:

(a) Settings: inside `@if (($role ?? null) === 'psikolog')`, which wraps the Google Calendar card, put this card ABOVE the Google Calendar card:

```blade
          <div style="background:#fff;border:1px solid #ECEEF3;border-radius:18px;padding:24px;box-shadow:0 1px 2px rgba(30,40,80,.04)">
            <div style="font-size:15px;font-weight:700;color:#1E2236;margin-bottom:4px">Profil Saya</div>
            <div style="font-size:13px;color:#8A90A6;margin-bottom:18px;line-height:1.6">Foto, bio, spesialisasi, dan nomor HP yang dilihat klien di halaman booking.</div>
            <a class="btn-white" href="/dashboard/profil" style="text-decoration:none;display:inline-flex;align-items:center">Ubah Profil</a>
          </div>
```

(b) Professionals table:
- In the header at line 4072, change `>Klinik</th>` to `>Atur</th>`. Only that header cell; leave the rest of the row untouched.
- In the row cell at line 4088, put a "Profil" link before the `Klinik` button inside the same flex `div`, and change `justify-content:center` to `justify-content:center;gap:6px`:

```blade
<a class="btn-white" style="padding:6px 12px;font-size:12.5px;text-decoration:none" x-show="r.id != null" :href="`/dashboard/professionals/${r.id}/profil`" :aria-label="`Ubah profil ${r.name}`">Profil</a>
```

**Warning (from memory):** Blade compiles directives even inside JS comments, so do not write `@json` or `@if` in any comment you add here.

- [ ] **Step 4: Run it and see it pass, then the whole FE suite.**
  - `--filter ProfilPsikologMasukTest`: PASS.
  - Then the whole suite without `--filter`. Expected: the only failures are the 11 geo tests.

- [ ] **Step 5: Commit**

```bash
git add resources/views/dashboard.blade.php tests/Feature/ProfilPsikologMasukTest.php
git commit -m "feat(profil): kartu Profil Saya untuk psikolog dan tombol Profil di tabel Professionals

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 10: FE: photos on the booking page

**Files:**
- Modify:
  - `app/Services/BookingApi.php` (`resolveTenant`: `roster[]` at line 631 and `psy` at line 641)
  - `resources/views/booking.blade.php`: avatars at lines 1143, 1202, 1244, 1542 and 1771, plus `choosePsy` around line 650.
- Test: `tests/Feature/BookingFotoPsikologTest.php`

**Interfaces:**
- Consumes: `photoUrl` from `/public/professionals*` (Task 6).
- Produces: `psy.foto` and `roster[].foto`, each `string|null`.

- [ ] **Step 1: Write the failing test** — `tests/Feature/BookingFotoPsikologTest.php`. The fakes are copied from `BookingBioTeksTest::test_tautan_pribadi…`:

```php
<?php

namespace Tests\Feature;

use App\Services\BookingApi;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

class BookingFotoPsikologTest extends TestCase
{
    private function fake(?string $foto): void
    {
        Http::fake([
            '*/api/v1/public/config' => Http::response(['minBookingNoticeMinutes' => 60, 'maxAdvanceDays' => 60], 200),
            '*/api/v1/public/professionals/*/services*' => Http::response(['data' => []], 200),
            '*/api/v1/public/practices' => Http::response(['data' => []], 200),
            '*/api/v1/public/professionals/by-slug/gisella-tani-pratiwi' => Http::response(['data' => [
                'id' => 1070, 'fullName' => 'Gisella Tani Pratiwi', 'professionalType' => null,
                'biography' => null, 'specialties' => [], 'nextAvailable' => null, 'photoUrl' => $foto,
            ]], 200),
            '*/api/v1/public/professionals' => Http::response(['items' => []], 200),
        ]);
    }

    public function test_foto_diteruskan_ke_psy(): void
    {
        $this->fake('https://wp.test/u/kivicare-uploads/g.jpg');

        $t = app(BookingApi::class)->resolveTenant('gisella-tani-pratiwi');

        $this->assertSame('https://wp.test/u/kivicare-uploads/g.jpg', $t['psy']['foto']);
    }

    public function test_tanpa_foto_null(): void
    {
        $this->fake(null);

        $this->assertNull(app(BookingApi::class)->resolveTenant('gisella-tani-pratiwi')['psy']['foto']);
    }

    public function test_url_bukan_http_dibuang(): void
    {
        $this->fake('javascript:alert(1)');

        $this->assertNull(app(BookingApi::class)->resolveTenant('gisella-tani-pratiwi')['psy']['foto']);
    }

    public function test_halaman_booking_merender_img_foto(): void
    {
        $this->fake('https://wp.test/u/kivicare-uploads/g.jpg');

        $this->get('/gisella-tani-pratiwi')->assertOk()->assertSee('x-show="psy.foto"', false);
    }
}
```

- [ ] **Step 2: Run it and see it fail.** `--filter BookingFotoPsikologTest`: FAIL, because the `foto` key is undefined.

- [ ] **Step 3: Implement.**

`BookingApi.php`: add a helper next to `initialsOf`:

```php
    /** URL foto profil dari backend; hanya http(s), selain itu null (inisial). */
    private static function fotoOf(?array $p): ?string
    {
        $url = is_array($p) ? ($p['photoUrl'] ?? null) : null;

        return is_string($url) && preg_match('~^https?://~i', $url) === 1 ? $url : null;
    }
```

- In the `roster` element array, after `'init' => …`, add `'foto' => self::fotoOf($p),`.
- In `psy`, after `'init' => self::initialsOf($proName),`, add `'foto' => self::fotoOf($professional),`.

`booking.blade.php`: for each of the four `psy` avatars (1143, 1244, 1542, 1771), keep the `<div class="avatar" …>` and add an `<img>` immediately before it. Then give the div `x-show="!psy.foto"`. Use the same width, height and border-radius as that avatar. Hero example (1143):

```blade
          <img x-show="psy.foto" :src="psy.foto" :alt="`Foto ${psy.name}`" @error="psy.foto = null"
               style="width:92px;height:92px;border-radius:26px;object-fit:cover;box-shadow:0 14px 30px -10px rgba(0,0,0,.4)">
          <div class="avatar" x-show="!psy.foto" :style="`width:92px;height:92px;border-radius:26px;font-size:32px;background:${psy.c};box-shadow:0 14px 30px -10px rgba(0,0,0,.4)`" x-text="psy.init"></div>
```

For 1244, use `width:42px;height:42px;border-radius:12px`. For 1542 and 1771, use `width:46px;height:46px;border-radius:13px`.

**Warning (from memory):** in Alpine 3.14, `x-show` drops a static `display:flex`. These avatars rely on the `.avatar` class for `display:flex`, not on an inline style. Before committing, check in the rendered HTML that `.avatar` keeps its flex centering. If it does not, wrap the div in a `<span x-show="!psy.foto">`.

Roster card (1202):

```blade
                  <img x-show="p.foto" class="psy-card-av" :src="p.foto" :alt="`Foto ${p.name}`" @error="p.foto = null" style="object-fit:cover;padding:0">
                  <div class="psy-card-av" x-show="!p.foto" x-text="p.init"></div>
```

In `choosePsy`, at about line 650, add `foto: p.foto || null` to the object that is copied in:

```js
        this.psy = { ...this.psy, apiId: p.apiId, name: p.name, init: p.init, foto: p.foto || null, spec: p.spec, focus: p.focus || [], requiresApproval: !!p.requiresApproval };
```

- [ ] **Step 4: Run it and see it pass.**
  - `--filter BookingFotoPsikologTest`: PASS.
  - Booking suites: `--filter Booking`, all PASS.

- [ ] **Step 5: Commit**

```bash
git add app/Services/BookingApi.php resources/views/booking.blade.php tests/Feature/BookingFotoPsikologTest.php
git commit -m "feat(booking): tampilkan foto psikolog, inisial bila tidak ada

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 11: Release (needs the user's OK at every outward step)

This task writes no code. It is the checklist after everything is green.

- [ ] **Step 1:** Run the full BE, plugin and FE suites one last time. Report the counts.
- [ ] **Step 2:** Push both `feat/profil-psikolog` branches. Ask the user first.
- [ ] **Step 3: Plugin 1.11.0 to Hostinger.** Use the same procedure as 1.10.1/1.10.2:
  1. Compare the live checksums against 1.10.2, i.e. origin/main without `tests/`.
  2. Make a backup tgz and a backup directory in `~/plugin-backups/`.
  3. Upload to a staging directory, run `php -l`, then swap the directories.
  4. Check with `wp plugin list` and a 200 health check.

  Ask the user first.
- [ ] **Step 4:** Before the BE build goes live, check the BE env `WORDPRESS_URL` on Hostinger. It must be the public WordPress URL (`https://api-appointment.praktiqu.com`). If it is an internal address, set `WORDPRESS_UPLOADS_URL=https://api-appointment.praktiqu.com/wp-content/uploads` in hPanel.
- [ ] **Step 5:** The user merges the BE PR. Check that the Hostinger build of the merge commit is in `hbuilds/current`. Then the user merges the FE PR.
- [ ] **Step 6: Smoke test with the user.**
  1. The user logs in as super admin.
  2. Open Professionals → Profil for Gisella (1070).
  3. Upload a photo and pick specialties.
  4. Check that `/gisella-tani-pratiwi` shows the photo.
  5. Check that WP Admin → Doctors → Gisella shows the specialties correctly.
