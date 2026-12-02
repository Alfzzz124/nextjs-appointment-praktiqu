<?php
/**
 * KiviCare's patient emails in the patient's language.
 *
 * KiviCare 4.4 keeps one template per email (post type `kivicare_mail_tmp`, post_name
 * `kivicare_<slug>`) and has no language support at all. Our templates are Indonesian.
 * A patient who booked from the English page (usermeta `praktiqu_lang` = 'en', written
 * by Patients) gets the English copy `kivicare_<slug>_en` instead, when one exists.
 *
 * How, without touching KiviCare's code:
 *   1. Every context email is sent by Action Scheduler through the action
 *      `kivicare_send_scheduled_email` (KCEmailNotificationInit, priority 10).
 *      begin() runs at priority 9: it reads the context (template, module, entity,
 *      recipient type), finds the patient and their language.
 *   2. KiviCare then looks the template up with a plain WP_Query by `name`
 *      (KCEmailTemplateManager::getTemplate). redirect_template() on `pre_get_posts`
 *      rewrites that name to the `_en` copy. Subject (post_title) and body
 *      (post_content) both come from the copy.
 *   3. end() at priority 11 clears the switch, so nothing after that mail is affected.
 *
 * Only PATIENT recipients are switched. The cancellation template is shared by patient
 * and doctor; the doctor's copy stays Indonesian. A missing `_en` copy falls back to
 * the Indonesian template — an Indonesian email beats no email.
 *
 * The English copies are seeded once (seed_english_templates) with our own copy, not
 * KiviCare's defaults: those use the template label as subject ("Patient Registration
 * Template") and say "Welcome to KiviCare". They are ordinary template posts, so the
 * clinic can edit them in KiviCare's email template screen; a seeded copy is never
 * overwritten.
 *
 * Not covered: KiviCare Pro's reminder (it renders the SMS template through its own
 * notification manager) and the WooCommerce/Xendit order emails. The Next.js backend
 * sends its own session reminders in the patient's language.
 *
 * Source of truth: docs/riset/2026-12-02-bahasa-otomatis-geolokasi.md (Fase 2, backend repo)
 */

declare(strict_types=1);

namespace PraktiQU\Endpoint;

if (!defined('ABSPATH')) {
    exit;
}

final class EmailLanguage
{
    public const META_KEY = 'praktiqu_lang';
    public const SUFFIX = '_en';
    public const SEED_OPTION = 'praktiqu_email_en_seeded';
    /** Bump to seed copies for templates added to ENGLISH later. Existing copies stay. */
    public const SEED_VERSION = '1';

    /** WordPress stores post types lowercased: KiviCare's 'kiviCare_mail_tmp' is this. */
    private const POST_TYPE = 'kivicare_mail_tmp';
    private const PREFIX = 'kivicare_';

    /**
     * The patient emails KiviCare sends, slug => [subject, body]. Placeholders are
     * KiviCare's own (and ours from EmailKeys); times are the clinic's local time.
     */
    private const ENGLISH = [
        'patient_register' => [
            'Your PraktiQu account is ready',
            '<p>Hello,</p><p>An account was created for {{user_email}} when you booked your session.</p><p>Your password is <strong>{{user_password}}</strong>. You do not need it to attend your session; keep it in case the clinic asks you to sign in.</p><p>Thank you.</p>',
        ],
        'book_appointment' => [
            'Your appointment is confirmed: {{appointment_date}}, {{appointment_time}}',
            '<p>Dear {{patient_name}},</p><p>Your appointment is confirmed.</p><p>Date: {{appointment_date}}<br>Time: {{appointment_time}} (clinic local time)<br>Psychologist: {{doctor_name}}<br>Service: {{service_name}}<br>Clinic: {{clinic_name}}, {{clinic_address}}<br>Psychologist contact: {{praktiqu_professional_phone}}</p><p>If you need to change the time, please contact the clinic as soon as possible.</p><p>Thank you.</p>',
        ],
        'payment_confirmation' => [
            'Payment received for your appointment',
            '<p>Dear {{patient_name}},</p><p>We have received your payment.</p><p>Amount: {{total_amount}}<br>Service: {{service_name}}<br>Appointment date: {{appointment_date}}</p><p>Thank you.</p>',
        ],
        'meet_link' => [
            'Your online session link: {{appointment_date}}, {{appointment_time}}',
            '<p>Dear {{patient_name}},</p><p>Your session is held online with Google Meet.</p><p>Date: {{appointment_date}}<br>Time: {{appointment_time}} (clinic local time)<br>Psychologist: {{doctor_name}}<br>Psychologist contact: {{praktiqu_professional_phone}}</p><p>Join the session: {{meet_link}}</p><p>Thank you.</p>',
        ],
        'zoom_link' => [
            'Your online session link: {{appointment_date}}, {{appointment_time}}',
            '<p>Dear {{patient_name}},</p><p>Your session is held online with Zoom.</p><p>Date: {{appointment_date}}<br>Time: {{appointment_time}} (clinic local time)<br>Psychologist: {{doctor_name}}</p><p>Join the session: {{zoom_link}}</p><p>Thank you.</p>',
        ],
        'cancel_appointment' => [
            'Your appointment has been cancelled',
            '<p>Hello,</p><p>Your appointment has been cancelled.</p><p>Date: {{appointment_date}}<br>Time: {{appointment_time}}<br>Clinic: {{clinic_name}}<br>Psychologist: {{doctor_name}}</p><p>To book another time, visit the clinic\'s booking page or contact the clinic.</p>',
        ],
        'book_appointment_reminder' => [
            'Reminder: your appointment on {{appointment_date}}',
            '<p>Hello,</p><p>This is a reminder of your appointment on {{appointment_date}} at {{appointment_time}} (clinic local time).</p><p>If you need to change the time, please contact the clinic as soon as possible.</p>',
        ],
    ];

    /** 'en' while a patient-bound English mail is being sent, null otherwise. */
    private ?string $active = null;

    public function register(): void
    {
        add_action('kivicare_send_scheduled_email', [$this, 'begin'], 9, 1);
        add_action('kivicare_send_scheduled_email', [$this, 'end'], 11, 0);
        add_action('pre_get_posts', [$this, 'redirect_template'], 10, 1);
        // After KiviCare registers its post types on init (priority 10).
        add_action('init', [$this, 'seed_english_templates'], 20, 0);
    }

    /** @param mixed $context KiviCare's email context (see KCEmailSender::sendEmailWithContext). */
    public function begin($context): void
    {
        $this->active = null;
        if (!is_array($context)) {
            return;
        }
        // KiviCare's own default for a context without a recipient type is 'patient'.
        if (($context['recipient_type'] ?? 'patient') !== 'patient') {
            return;
        }
        if ($this->slug((string) ($context['template_name'] ?? '')) === null) {
            return;
        }
        $patient = $this->patient_id((string) ($context['module'] ?? ''), (int) ($context['entity_id'] ?? 0));
        if ($patient > 0 && get_user_meta($patient, self::META_KEY, true) === 'en') {
            $this->active = 'en';
        }
    }

    public function end(): void
    {
        $this->active = null;
    }

    /** @param mixed $query WP_Query */
    public function redirect_template($query): void
    {
        if ($this->active !== 'en' || !is_object($query) || !method_exists($query, 'get')) {
            return;
        }
        if (strtolower((string) $query->get('post_type')) !== self::POST_TYPE) {
            return;
        }
        $slug = $this->slug((string) $query->get('name'));
        if ($slug === null) {
            return;
        }
        $english = self::PREFIX . $slug . self::SUFFIX;
        if ($this->template_exists($english)) {
            $query->set('name', $english);
        }
    }

    /** Create the missing `_en` copies once. Never overwrites, never touches the Indonesian ones. */
    public function seed_english_templates(): void
    {
        if (get_option(self::SEED_OPTION) === self::SEED_VERSION) {
            return;
        }
        foreach (self::ENGLISH as $slug => [$subject, $body]) {
            $name = self::PREFIX . $slug . self::SUFFIX;
            if ($this->template_exists($name)) {
                continue;
            }
            wp_insert_post([
                'post_type' => self::POST_TYPE,
                'post_name' => $name,
                'post_title' => $subject,
                'post_content' => $body,
                'post_status' => 'publish',
            ]);
        }
        update_option(self::SEED_OPTION, self::SEED_VERSION, false);
    }

    /** 'book_appointment' for 'kiviCare_book_appointment' when it is a patient email; else null. */
    private function slug(string $template_name): ?string
    {
        $name = strtolower($template_name);
        if (!str_starts_with($name, self::PREFIX)) {
            return null;
        }
        $slug = substr($name, strlen(self::PREFIX));
        return array_key_exists($slug, self::ENGLISH) ? $slug : null;
    }

    private function patient_id(string $module, int $entity_id): int
    {
        if ($entity_id <= 0) {
            return 0;
        }
        if ($module === 'user') {
            return $entity_id;
        }
        if ($module === 'appointment') {
            global $wpdb;
            return (int) $wpdb->get_var($wpdb->prepare(
                "SELECT patient_id FROM {$wpdb->prefix}kc_appointments WHERE id = %d",
                $entity_id
            ));
        }
        return 0;
    }

    private function template_exists(string $post_name): bool
    {
        global $wpdb;
        return (bool) $wpdb->get_var($wpdb->prepare(
            "SELECT ID FROM {$wpdb->posts} WHERE post_type = %s AND post_name = %s LIMIT 1",
            self::POST_TYPE,
            $post_name
        ));
    }
}
