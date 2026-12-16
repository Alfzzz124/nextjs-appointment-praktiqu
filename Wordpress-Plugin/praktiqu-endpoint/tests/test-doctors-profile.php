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
    function esc_url_raw(string $url, ?array $protocols = null): string { return str_starts_with($url, 'https://') ? $url : ''; }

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
            $GLOBALS['last_query'] = $query;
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

    reset_world();
    $before = $GLOBALS['meta'][501]['basic_data'];
    check('21 ids refused', update(['specialty_ids' => range(100, 120)]), [400, 'praktiqu_invalid_specialty']);
    check('21 ids: basic_data untouched', $GLOBALS['meta'][501]['basic_data'], $before);
    reset_world();
    check('20 ids pass the cap (then fail as unknown)', update(['specialty_ids' => range(100, 119)]), [400, 'praktiqu_invalid_specialty']);

    reset_world();
    update(['specialty_ids' => [27]]);
    check('SQL filters type', str_contains($GLOBALS['last_query'], "type = 'specialization'"), true);
    check('SQL filters status', str_contains($GLOBALS['last_query'], 'status = 1'), true);

    echo "\nqualifications\n";
    reset_world();
    update(['qualifications' => [['degree' => 'S2 <b>Profesi</b>', 'university' => 'UI', 'year' => '2006', 'file' => null, 'nested' => ['x']], 'S1']]);
    check('object items keep keys, sanitized', basic()['qualifications'], [['degree' => 'S2 Profesi', 'university' => 'UI', 'year' => '2006', 'file' => null], 'S1']);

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

    echo "\n";
    if ($failures > 0) {
        echo "{$failures} FAILURE(S)\n";
        exit(1);
    }
    echo "ALL PASS\n";
}
