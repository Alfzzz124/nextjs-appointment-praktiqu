<?php
/**
 * Assertions for Doctors::create() and Doctors::update(): the SIP/SIK (registration
 * number) rules, and the kc_doctor_save payload KiviCare's listeners depend on. Plain PHP — no PHPUnit, no real WordPress — runs in a bare
 * `php:8.4-cli` container, same as the other files in this directory.
 *
 * SIP/SIK is optional: a professional may be created without one and get it later,
 * and an empty value clears it. Empty is stored as NO meta row, never as '', so two
 * professionals without a number never collide on uniqueness.
 */

declare(strict_types=1);

namespace {
    use PraktiQU\Endpoint\Doctors;

    define('ABSPATH', __DIR__ . '/');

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

        public function set_role(string $role): void
        {
            $GLOBALS['users'][$this->ID]['roles'] = [$role];
        }
    }

    function is_wp_error($thing): bool
    {
        return $thing instanceof WP_Error;
    }

    function sanitize_email(string $email): string
    {
        return trim($email);
    }

    function is_email(string $email): bool
    {
        return filter_var($email, FILTER_VALIDATE_EMAIL) !== false;
    }

    function sanitize_text_field(string $text): string
    {
        return trim(strip_tags($text));
    }

    function sanitize_textarea_field(string $text): string
    {
        return trim(strip_tags($text));
    }

    function sanitize_user(string $username, bool $strict = false): string
    {
        return (string) preg_replace('/[^a-z0-9._-]/i', '', $username);
    }

    function email_exists(string $email)
    {
        foreach ($GLOBALS['users'] as $id => $u) {
            if (strtolower($u['user_email'] ?? '') === strtolower($email)) {
                return $id;
            }
        }
        return false;
    }

    function username_exists(string $username)
    {
        return false;
    }

    function wp_generate_password(int $length = 12, bool $special = true): string
    {
        return 'Rahasia#1234';
    }

    function wp_insert_user(array $data)
    {
        $id = 900 + count($GLOBALS['users']);
        $GLOBALS['users'][$id] = $data + ['roles' => []];
        return $id;
    }

    function wp_update_user(array $data)
    {
        $GLOBALS['users'][$data['ID']] = $data + $GLOBALS['users'][$data['ID']];
        return $data['ID'];
    }

    function get_user_by(string $field, $value)
    {
        return isset($GLOBALS['users'][(int) $value]) ? new WP_User((int) $value) : false;
    }

    function get_user_meta(int $user_id, string $key, bool $single = false)
    {
        return $GLOBALS['meta'][$user_id][$key] ?? '';
    }

    function update_user_meta(int $user_id, string $key, $value): void
    {
        $GLOBALS['meta'][$user_id][$key] = $value;
    }

    function delete_user_meta(int $user_id, string $key): void
    {
        unset($GLOBALS['meta'][$user_id][$key]);
    }

    function wp_json_encode($value, int $flags = 0)
    {
        return json_encode($value, $flags);
    }

    function wp_get_attachment_url(int $id): string
    {
        return '';
    }

    function current_time(string $type): string
    {
        return '2026-12-15 00:00:00';
    }

    function do_action(string $hook, ...$args): void
    {
        $GLOBALS['actions'][] = [$hook, $args[0] ?? null];
    }

    final class FakeWpdb
    {
        public string $prefix = 'wp_';
        public string $usermeta = 'wp_usermeta';

        public function prepare(string $query, ...$args): string
        {
            return vsprintf(str_replace(['%s', '%d'], ["'%s'", '%d'], $query), $args);
        }

        /** Only the registration-number lookup is modelled. */
        public function get_var(string $query)
        {
            if (preg_match("/meta_key = 'praktiqu_registration_number' AND meta_value = '([^']*)' AND user_id <> (\d+)/", $query, $m) === 1) {
                foreach ($GLOBALS['meta'] as $id => $meta) {
                    if ($id !== (int) $m[2] && ($meta['praktiqu_registration_number'] ?? null) === $m[1]) {
                        return (string) $id;
                    }
                }
            }
            return null;
        }

        public function insert(string $table, array $row, array $format = []): int
        {
            return 1;
        }
    }

    function reset_world(): void
    {
        global $wpdb;
        $wpdb = new FakeWpdb();
        // 501 already holds a number; 502 has none.
        $GLOBALS['users'] = [
            501 => ['user_email' => 'lama@contoh.id', 'first_name' => 'Lama', 'roles' => ['kiviCare_doctor']],
            502 => ['user_email' => 'tanpa@contoh.id', 'first_name' => 'Tanpa', 'roles' => ['kiviCare_doctor']],
        ];
        $GLOBALS['meta'] = [
            501 => ['praktiqu_registration_number' => 'PSI-12345-2024'],
            502 => [],
        ];
        $GLOBALS['actions'] = [];
    }

    /** The payload a hook was fired with, or null. */
    function fired(string $hook): ?array
    {
        foreach ($GLOBALS['actions'] as [$name, $payload]) {
            if ($name === $hook) {
                return $payload;
            }
        }
        return null;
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
        echo "  FAIL {$label}\n";
        echo "       expected: " . var_export($expected, true) . "\n";
        echo "       actual:   " . var_export($actual, true) . "\n";
    }

    /** [status, code] of an error, or [200, body] of a success. */
    function outcome($result): array
    {
        if ($result instanceof WP_Error) {
            return [$result->get_error_data()['status'] ?? null, $result->get_error_code()];
        }
        return [200, $result];
    }

    /** The echoed registration_number, or 'missing' when the key is absent. */
    function reg_of($body)
    {
        return is_array($body) && array_key_exists('registration_number', $body) ? $body['registration_number'] : 'missing';
    }

    function create(array $params): array
    {
        return outcome((new Doctors())->create($params, new WP_REST_Request()));
    }

    function update(int $id, array $params): array
    {
        return outcome((new Doctors())->update($id, $params, new WP_REST_Request()));
    }

    $base = ['email' => 'baru@contoh.id', 'first_name' => 'Gisella', 'professional_type' => 'PSIKOLOG_KLINIS'];

    echo "POST /doctors — without SIP/SIK\n";
    reset_world();
    [$status, $body] = create($base);
    check('created without registration_number', $status, 200);
    check('echoes null', reg_of($body), null);
    check('no meta row written', array_key_exists('praktiqu_registration_number', $GLOBALS['meta'][$body['user_id']] ?? []), false);
    check('still pending activation', $GLOBALS['meta'][$body['user_id']]['praktiqu_professional_status'] ?? null, 'PENDING_ACTIVATION');

    reset_world();
    [$status, $body] = create($base + ['registration_number' => '   ']);
    check('blank registration_number counts as none', [$status, reg_of($body)], [200, null]);
    check('blank writes no meta row', array_key_exists('praktiqu_registration_number', $GLOBALS['meta'][$body['user_id']] ?? []), false);

    echo "\nPOST /doctors — with SIP/SIK\n";
    reset_world();
    [$status, $body] = create($base + ['registration_number' => 'PSI-55555-2025']);
    check('stored when given', [$status, $body['registration_number'] ?? null], [200, 'PSI-55555-2025']);
    reset_world();
    check('duplicate still refused', create($base + ['registration_number' => 'PSI-12345-2024']), [409, 'praktiqu_registration_taken']);

    echo "\nPUT /doctors/{id}\n";
    reset_world();
    [$status, $body] = update(501, ['registration_number' => '']);
    check('empty clears it', [$status, reg_of($body)], [200, null]);
    check('meta row deleted', array_key_exists('praktiqu_registration_number', $GLOBALS['meta'][501]), false);

    reset_world();
    update(501, ['first_name' => 'Baru']);
    check('absent key leaves it alone', $GLOBALS['meta'][501]['praktiqu_registration_number'] ?? null, 'PSI-12345-2024');

    reset_world();
    [$status, $body] = update(502, ['registration_number' => 'PSI-77777-2026']);
    check('added later', [$status, $body['registration_number'] ?? null], [200, 'PSI-77777-2026']);

    reset_world();
    check('another holder still refused', update(502, ['registration_number' => 'PSI-12345-2024']), [409, 'praktiqu_registration_taken']);
    check('own number re-saved is fine', update(501, ['registration_number' => 'PSI-12345-2024'])[0], 200);

    // KiviCare's own DoctorController fires kc_doctor_save with BOTH `id` and `user_id`,
    // and its listeners read `id`: KCDoctorNotificationListener (the welcome email with
    // the password, and the new-user mail to the site admin) and KCDoctorControllerFilters.
    // With only `user_id` they saw an empty id and returned without sending anything.
    echo "\nkc_doctor_save payload\n";
    reset_world();
    [, $body] = create($base + ['clinic_id' => 46]);
    $payload = fired('kc_doctor_save');
    check('kc_doctor_save fired', is_array($payload), true);
    check('carries id (what KiviCare listeners read)', $payload['id'] ?? null, $body['user_id']);
    check('still carries user_id', $payload['user_id'] ?? null, $body['user_id']);
    check('carries the generated password', $payload['temp_password'] ?? null, 'Rahasia#1234');
    check('carries clinic_id like KiviCare', $payload['clinic_id'] ?? null, 46);
    check('kc_doctor_register gets the same payload', fired('kc_doctor_register'), $payload);

    echo "\n";
    if ($failures > 0) {
        echo "{$failures} FAILURE(S)\n";
        exit(1);
    }
    echo "ALL PASS\n";
}
