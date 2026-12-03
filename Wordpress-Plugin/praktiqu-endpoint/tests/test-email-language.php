<?php
/**
 * Assertions for EmailLanguage — KiviCare's patient emails in the patient's language.
 * Plain PHP — no PHPUnit, no real WordPress — runs in a bare `php:8.4-cli` container,
 * same as the other files in this directory.
 *
 * KiviCare 4.4 has one template per email and looks it up with an unfiltered WP_Query
 * (KCEmailTemplateManager::getTemplate). EmailLanguage learns who the mail is for at
 * priority 9 of `kivicare_send_scheduled_email` (before KiviCare's own handler at 10)
 * and, for a patient whose praktiqu_lang is 'en', points that query at `<slug>_en`.
 *
 * add_action/do_action (with priorities), get_user_meta, options, wp_insert_post, a
 * WP_Query with get/set and $wpdb are shimmed over plain arrays.
 */

declare(strict_types=1);

namespace {
    use PraktiQU\Endpoint\EmailLanguage;

    define('ABSPATH', __DIR__ . '/');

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

    function get_user_meta(int $user_id, string $key = '', bool $single = false)
    {
        return $GLOBALS['usermeta'][$user_id][$key] ?? '';
    }

    function get_option(string $name, $default = false)
    {
        return $GLOBALS['options'][$name] ?? $default;
    }

    function update_option(string $name, $value, $autoload = null): bool
    {
        $GLOBALS['options'][$name] = $value;
        return true;
    }

    function wp_insert_post(array $post, bool $wp_error = false)
    {
        $id = 1000 + count($GLOBALS['posts']);
        $GLOBALS['posts'][$id] = $post;
        return $id;
    }

    /** The bit of WP_Query KiviCare's getTemplate relies on: query vars with get/set. */
    final class WP_Query
    {
        public function __construct(public array $query_vars = [])
        {
        }

        public function get(string $key, $default = '')
        {
            return $this->query_vars[$key] ?? $default;
        }

        public function set(string $key, $value): void
        {
            $this->query_vars[$key] = $value;
        }
    }

    final class FakeWpdb
    {
        public string $prefix = 'wp_';
        public string $posts = 'wp_posts';

        public function prepare(string $query, ...$args): string
        {
            return vsprintf(str_replace(['%s', '%d'], ["'%s'", '%d'], $query), $args);
        }

        public function get_var(string $query)
        {
            if (preg_match("/FROM wp_kc_appointments WHERE id = (\d+)/", $query, $m)) {
                return $GLOBALS['appointments'][(int) $m[1]] ?? null;
            }
            if (preg_match("/post_type = '([^']+)' AND post_name = '([^']+)'/", $query, $m)) {
                foreach ($GLOBALS['posts'] as $id => $p) {
                    if ($p['post_type'] === $m[1] && $p['post_name'] === $m[2]) {
                        return $id;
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
        $GLOBALS['options'] = [];
        $GLOBALS['usermeta'] = [900 => ['praktiqu_lang' => 'en'], 901 => ['praktiqu_lang' => 'id'], 902 => []];
        // appointment id => patient id
        $GLOBALS['appointments'] = [7 => 900, 8 => 901, 9 => 902];
        // The Indonesian templates production has, plus the English copy of one of them.
        $GLOBALS['posts'] = [
            47 => ['post_type' => 'kivicare_mail_tmp', 'post_name' => 'kivicare_doctor_book_appointment'],
            60 => ['post_type' => 'kivicare_mail_tmp', 'post_name' => 'kivicare_book_appointment'],
            61 => ['post_type' => 'kivicare_mail_tmp', 'post_name' => 'kivicare_patient_register'],
            70 => ['post_type' => 'kivicare_mail_tmp', 'post_name' => 'kivicare_book_appointment_en'],
        ];
    }

    require_once __DIR__ . '/../includes/class-praktiqu-endpoint-email-language.php';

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

    /**
     * Run one queued KiviCare email: our hooks around a stand-in for KiviCare's handler
     * at priority 10, which looks the template up exactly as getTemplate does.
     * Returns the post_name the lookup ended up asking for.
     */
    function send(array $context): string
    {
        $asked = '';
        add_action('kivicare_send_scheduled_email', static function (array $context) use (&$asked): void {
            $q = new WP_Query(['post_type' => 'kiviCare_mail_tmp', 'name' => $context['template_name'], 'post_status' => 'any']);
            do_action('pre_get_posts', $q);
            $asked = $q->get('name');
        }, 10, 1);
        do_action('kivicare_send_scheduled_email', $context);
        unset($GLOBALS['hooks']['kivicare_send_scheduled_email'][10]);
        return $asked;
    }

    function booked(int $appointment, string $recipient = 'patient', string $template = 'kiviCare_book_appointment'): array
    {
        return ['module' => 'appointment', 'entity_id' => $appointment, 'template_name' => $template, 'recipient_type' => $recipient, 'options' => []];
    }

    echo "\nkivicare_send_scheduled_email → template lookup\n";
    reset_world();
    (new EmailLanguage())->register();
    check('English patient → the _en copy', send(booked(7)), 'kivicare_book_appointment_en');
    check('Indonesian patient → unchanged', send(booked(8)), 'kiviCare_book_appointment');
    check('patient without a language → unchanged', send(booked(9)), 'kiviCare_book_appointment');
    check('the doctor\'s copy of an English patient\'s booking → unchanged', send(booked(7, 'doctor', 'kiviCare_doctor_book_appointment')), 'kiviCare_doctor_book_appointment');
    check('shared template, doctor recipient → unchanged', send(booked(7, 'doctor', 'kiviCare_cancel_appointment')), 'kiviCare_cancel_appointment');
    check('no _en copy → falls back to the Indonesian one', send(booked(7, 'patient', 'kiviCare_payment_confirmation')), 'kiviCare_payment_confirmation');
    check('user module (welcome mail) reads the user id directly, no copy yet → unchanged',
        send(['module' => 'user', 'entity_id' => 900, 'template_name' => 'kiviCare_patient_register', 'recipient_type' => 'patient']), 'kiviCare_patient_register');
    $GLOBALS['posts'][71] = ['post_type' => 'kivicare_mail_tmp', 'post_name' => 'kivicare_patient_register_en'];
    check('user module with an _en copy → the welcome mail switches too',
        send(['module' => 'user', 'entity_id' => 900, 'template_name' => 'kiviCare_patient_register', 'recipient_type' => 'patient']), 'kivicare_patient_register_en');

    echo "\nthe switch does not leak past the mail it was set for\n";
    reset_world();
    (new EmailLanguage())->register();
    send(booked(7));
    $q = new WP_Query(['post_type' => 'kiviCare_mail_tmp', 'name' => 'kiviCare_book_appointment']);
    do_action('pre_get_posts', $q);
    check('a lookup after the send is left alone', $q->get('name'), 'kiviCare_book_appointment');
    $q = new WP_Query(['post_type' => 'post', 'name' => 'kiviCare_book_appointment']);
    send(booked(7));
    do_action('pre_get_posts', $q);
    check('other post types are never touched', $q->get('name'), 'kiviCare_book_appointment');

    echo "\nseeding the English copies\n";
    reset_world();
    $lang = new EmailLanguage();
    $lang->seed_english_templates();
    $made = array_values(array_filter($GLOBALS['posts'], static fn ($p) => str_ends_with($p['post_name'], '_en')));
    $names = array_map(static fn ($p) => $p['post_name'], $made);
    sort($names);
    check('every patient template gets an _en copy, the existing one is not duplicated', $names, [
        'kivicare_book_appointment_en',
        'kivicare_book_appointment_reminder_en',
        'kivicare_cancel_appointment_en',
        'kivicare_meet_link_en',
        'kivicare_patient_register_en',
        'kivicare_payment_confirmation_en',
        'kivicare_zoom_link_en',
    ]);
    $register = current(array_filter($GLOBALS['posts'], static fn ($p) => $p['post_name'] === 'kivicare_patient_register_en'));
    check('subject is real English, not a template label', $register['post_title'], 'Your PraktiQu account is ready');
    check('body keeps KiviCare placeholders', str_contains($register['post_content'], '{{user_password}}'), true);
    check('published like the KiviCare defaults', $register['post_status'], 'publish');
    check('stored in KiviCare\'s template post type', $register['post_type'], 'kivicare_mail_tmp');
    check('no Indonesian template was written', count(array_filter($GLOBALS['posts'], static fn ($p) => !str_ends_with($p['post_name'], '_en'))), 3);

    $before = count($GLOBALS['posts']);
    $lang->seed_english_templates();
    check('runs once: the option stops a second pass', count($GLOBALS['posts']), $before);
    unset($GLOBALS['options'][EmailLanguage::SEED_OPTION]);
    $lang->seed_english_templates();
    check('even without the option, existing copies (admin edits) are never re-created', count($GLOBALS['posts']), $before);

    echo "\n";
    if ($failures > 0) {
        echo "{$failures} FAILURE(S)\n";
        exit(1);
    }
    echo "ALL PASS\n";
}
