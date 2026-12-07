<?php
/**
 * Assertions for TelemedBookingMail — the booking confirmation KiviCare skips for online
 * services. Plain PHP — no PHPUnit, no real WordPress — runs in a bare `php:8.4-cli`
 * container, same as the other files in this directory.
 *
 * KiviCare's listener sends `book_appointment` (patient) and `doctor_book_appointment`
 * (doctor) only when no booked service is a telemed service, and leaves telemed bookings
 * to the Zoom / Meet add-on's link mail. PraktiQU makes its Meet links elsewhere, so a
 * paid online booking — appointment 3431 on 2026-12-07, approved by its psychologist —
 * reached nobody but the clinic. These pin down when the two mails go out, and that they
 * never double what KiviCare sent itself.
 *
 * add_action/do_action (with priorities), $wpdb and KiviCare's KCEmailSender are shimmed
 * over plain arrays.
 */

declare(strict_types=1);

namespace App\emails {
    /** Stand-in for KiviCare core's sender: records what would be queued. */
    final class KCEmailSender
    {
        private static ?KCEmailSender $instance = null;

        public static function get_instance(): KCEmailSender
        {
            return self::$instance ??= new self();
        }

        public function sendAppointmentNotification(string $templateName, array $appointmentData, string $recipientType = 'patient'): bool
        {
            if (!empty($GLOBALS['sender_throws'])) {
                throw new \RuntimeException('queue down');
            }
            $GLOBALS['sent'][] = [$templateName, $appointmentData['appointment']['id'], $recipientType];
            return true;
        }
    }
}

namespace KCGMApp\models {
    /** Its existence is what KiviCare checks before reading Meet links. */
    final class KCGMAppointmentGoogleMeetMapping
    {
    }
}

namespace PraktiQU\Endpoint {
    /** Shadows the built-in for the class under test (its unqualified call resolves here first). */
    function error_log(string $message): bool
    {
        $GLOBALS['errors'][] = $message;
        return true;
    }
}

namespace {
    use PraktiQU\Endpoint\TelemedBookingMail;

    define('ABSPATH', __DIR__ . '/');
    define('KIVI_CARE_PREFIX', 'kiviCare_');

    function add_action(string $hook, callable $callback, int $priority = 10, int $accepted_args = 1): void
    {
        $GLOBALS['hooks'][$hook][$priority][] = [$callback, $accepted_args];
    }

    function do_action(string $hook, ...$args): void
    {
        $by_priority = $GLOBALS['hooks'][$hook] ?? [];
        ksort($by_priority);
        foreach ($by_priority as $callbacks) {
            foreach ($callbacks as [$callback, $accepted]) {
                $callback(...array_slice($args, 0, $accepted));
            }
        }
    }

    final class FakeWpdb
    {
        public string $prefix = 'wp_';
        public array $queries = [];

        public function prepare(string $query, ...$args): string
        {
            return vsprintf(str_replace(['%s', '%d'], ["'%s'", '%d'], $query), $args);
        }

        public function get_var(string $query)
        {
            $this->queries[] = $query;
            if (preg_match('/SELECT status FROM wp_kc_appointments WHERE id = (\d+)/', $query, $m)) {
                $a = $GLOBALS['appointments'][(int) $m[1]] ?? null;
                return $a === null ? null : (string) $a['status'];
            }
            if (preg_match('/SELECT url FROM wp_kc_appointment_google_meet_mappings WHERE appointment_id = (\d+)/', $query, $m)) {
                return $GLOBALS['meet'][(int) $m[1]] ?? null;
            }
            if (preg_match('/SELECT join_url FROM wp_kc_appointment_zoom_mappings/', $query)) {
                throw new RuntimeException('the Zoom add-on is not active here: its table must not be read');
            }
            throw new RuntimeException('unexpected query: ' . $query);
        }

        public function get_col(string $query): array
        {
            $this->queries[] = $query;
            if (preg_match('/SELECT service_id FROM wp_kc_appointment_service_mapping WHERE appointment_id = (\d+)/', $query, $m)) {
                return array_map('strval', $GLOBALS['appointments'][(int) $m[1]]['services'] ?? []);
            }
            throw new RuntimeException('unexpected query: ' . $query);
        }

        /** KiviCare's lookup: the first mapping of the service, whoever's it is. */
        public function get_row(string $query)
        {
            $this->queries[] = $query;
            if (preg_match('/FROM wp_kc_service_doctor_mapping AS sdm LEFT JOIN wp_kc_services AS s ON sdm.service_id = s.id WHERE s.id = (\d+) LIMIT 1/', $query, $m)) {
                foreach ($GLOBALS['sdm'] as $row) {
                    if ($row['service_id'] === (int) $m[1]) {
                        return (object) $row;
                    }
                }
                return null;
            }
            throw new RuntimeException('unexpected query: ' . $query);
        }
    }

    function reset_world(): void
    {
        global $wpdb;
        $wpdb = new FakeWpdb();
        $GLOBALS['hooks'] = [];
        $GLOBALS['sent'] = [];
        $GLOBALS['errors'] = [];
        $GLOBALS['sender_throws'] = false;
        // Mappings in table order. Service 9 is offered by two professionals, online by
        // the first only; 538 is production's "Konseling Online" (mapping 451).
        $GLOBALS['sdm'] = [
            ['id' => 451, 'service_id' => 538, 'doctor_id' => 120, 'telemed_service' => 'yes'],
            ['id' => 12, 'service_id' => 40, 'doctor_id' => 120, 'telemed_service' => 'no'],
            ['id' => 20, 'service_id' => 9, 'doctor_id' => 5, 'telemed_service' => 'yes'],
            ['id' => 21, 'service_id' => 9, 'doctor_id' => 6, 'telemed_service' => 'no'],
        ];
        // status: 1 BOOKED, 2 PENDING, 0 CANCELLED, 4 CHECK_IN
        $GLOBALS['appointments'] = [
            3431 => ['status' => 1, 'services' => [538]],
            3430 => ['status' => 1, 'services' => [40]],
            3432 => ['status' => 2, 'services' => [538]],
            3433 => ['status' => 0, 'services' => [538]],
            3434 => ['status' => 1, 'services' => [40, 538]],
            3435 => ['status' => 1, 'services' => [538]],
            3436 => ['status' => 1, 'services' => [9]],
            3437 => ['status' => 4, 'services' => [538]],
            3438 => ['status' => 1, 'services' => []],
        ];
        $GLOBALS['meet'] = [3435 => 'https://meet.google.com/abc-defg-hij'];
    }

    require_once __DIR__ . '/../includes/class-praktiqu-endpoint-telemed-booking-mail.php';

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

    const BOTH = [
        ['kiviCare_book_appointment', 3431, 'patient'],
        ['kiviCare_doctor_book_appointment', 3431, 'doctor'],
    ];

    /** Fire a hook the way its source does, with the arguments it passes. */
    function booked_by(string $hook, int $id): array
    {
        $GLOBALS['sent'] = [];
        if ($hook === 'kc_appointment_payment_completed') {
            do_action($hook, $id, ['gateway' => 'xendit', 'transaction_id' => 'ps-1', 'payment_id' => '49913', 'payment_status' => 'completed']);
        } else {
            do_action($hook, $id, ['id' => $id], null);
        }
        return $GLOBALS['sent'];
    }

    echo "a paid online booking (the approval of appointment 3431)\n";
    reset_world();
    (new TelemedBookingMail())->register();
    check('payment hook: client and professional get the booking mail', booked_by('kc_appointment_payment_completed', 3431), BOTH);
    check('create hook (a booking made BOOKED, e.g. by staff): the same two', booked_by('kc_after_create_appointment', 3431), BOTH);
    check('registered after KiviCare\'s own listeners', array_keys($GLOBALS['hooks']['kc_appointment_payment_completed']), [20]);

    echo "\nwhen KiviCare already mailed, or mails nobody\n";
    check('not an online service: KiviCare sent both itself', booked_by('kc_appointment_payment_completed', 3430), []);
    check('still PENDING (awaiting payment or approval)', booked_by('kc_after_create_appointment', 3432), []);
    check('CANCELLED', booked_by('kc_appointment_payment_completed', 3433), []);
    check('a Meet link is stored: KiviCare mailed the link', booked_by('kc_appointment_payment_completed', 3435), []);
    check('no services booked', booked_by('kc_appointment_payment_completed', 3438), []);
    check('unknown appointment', booked_by('kc_appointment_payment_completed', 999999), []);
    check('a non-numeric id', booked_by('kc_appointment_payment_completed', 0), []);

    echo "\nKiviCare's notion of telemed, not ours\n";
    check('any online service among several makes it telemed', booked_by('kc_appointment_payment_completed', 3434), [
        ['kiviCare_book_appointment', 3434, 'patient'],
        ['kiviCare_doctor_book_appointment', 3434, 'doctor'],
    ]);
    check('a shared service goes by its FIRST mapping, as KiviCare reads it', booked_by('kc_appointment_payment_completed', 3436), [
        ['kiviCare_book_appointment', 3436, 'patient'],
        ['kiviCare_doctor_book_appointment', 3436, 'doctor'],
    ]);
    check('checked in counts as booked (KiviCare only skips pending/cancelled)', count(booked_by('kc_appointment_payment_completed', 3437)), 2);

    echo "\nnever breaks the booking\n";
    reset_world();
    (new TelemedBookingMail())->register();
    $GLOBALS['sender_throws'] = true;
    $threw = false;
    try {
        booked_by('kc_appointment_payment_completed', 3431);
    } catch (\Throwable $e) {
        $threw = true;
    }
    check('a failing sender does not throw out of the hook', $threw, false);
    check('it is logged with the appointment id', str_contains($GLOBALS['errors'][0] ?? '', 'appointment 3431'), true);

    echo "\n";
    if ($failures > 0) {
        echo "{$failures} FAILURE(S)\n";
        exit(1);
    }
    echo "ALL PASS\n";
}
