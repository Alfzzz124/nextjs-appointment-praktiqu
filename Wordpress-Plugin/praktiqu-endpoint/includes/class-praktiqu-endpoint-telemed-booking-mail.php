<?php
/**
 * The booking confirmation for an online (telemed) service, to client and professional.
 *
 * KiviCare (core 4.x and Pro alike, KCAppointmentNotificationListener::handleAppointmentBooked)
 * sends `book_appointment` to the patient and `doctor_book_appointment` to the doctor only
 * when NONE of the appointment's services is a telemed service. For a telemed booking it
 * sends the clinic mail and then expects the Zoom / Google Meet add-on to mail the video
 * link instead (sendVideoConferenceLinks). PraktiQU does not use those add-ons for its
 * bookings: the Meet link comes from the Next.js Google Calendar sync. So nobody but the
 * clinic heard about a paid online booking — no confirmation for the client, none for the
 * psychologist, and none after a psychologist approved it (maintenance report 2026-12-07,
 * appointment 3431; also 3400, 3407, 3423).
 *
 * This listens on the same two hooks, after KiviCare (priority 20), and queues the two
 * mails KiviCare skipped, through KiviCare's own sender — the same templates, placeholders
 * (EmailKeys) and Action Scheduler queue, so EmailLanguage still picks the English copy.
 * It only fills that gap: it decides "telemed" with KiviCare's own lookup and stays quiet
 * whenever KiviCare mailed, or would have mailed, something itself:
 *   - status PENDING or CANCELLED: KiviCare mails nothing either (a booking awaiting
 *     payment or approval; the payment hook comes when it is BOOKED);
 *   - not telemed: KiviCare sent both mails;
 *   - a Zoom / Meet link already stored by the add-on: KiviCare mailed that link.
 *
 * @package PraktiQU\Endpoint
 */

declare(strict_types=1);

namespace PraktiQU\Endpoint;

defined('ABSPATH') || exit;

final class TelemedBookingMail
{
    /** KiviCare core's mail sender (app/emails/KCEmailSender.php). */
    private const SENDER = 'App\\emails\\KCEmailSender';
    /** The add-on models KiviCare checks before it looks a video link up. */
    private const MEET_MODEL = 'KCGMApp\\models\\KCGMAppointmentGoogleMeetMapping';
    private const ZOOM_MODEL = 'KCTApp\\models\\KCTAppointmentZoomMapping';

    private const STATUS_CANCELLED = 0;
    private const STATUS_PENDING = 2;

    public function register(): void
    {
        // After KiviCare's own listeners (priority 10): this fills in behind them.
        add_action('kc_after_create_appointment', [$this, 'on_booked'], 20, 1);
        add_action('kc_appointment_payment_completed', [$this, 'on_booked'], 20, 1);
    }

    /**
     * Never throws: both hooks fire after the appointment is committed, and the plugin's
     * own create() does not guard the action. A failed mail must not fail the booking.
     *
     * @param mixed $appointment_id
     */
    public function on_booked($appointment_id): void
    {
        $id = is_numeric($appointment_id) ? (int) $appointment_id : 0;
        if ($id <= 0 || !class_exists(self::SENDER) || !defined('KIVI_CARE_PREFIX')) {
            return;
        }

        try {
            if (!$this->is_booked($id) || !$this->is_telemed($id) || $this->has_video_link($id)) {
                return;
            }

            $sender = call_user_func([self::SENDER, 'get_instance']);
            $data = ['appointment' => ['id' => $id]];
            $sender->sendAppointmentNotification(KIVI_CARE_PREFIX . 'book_appointment', $data, 'patient');
            $sender->sendAppointmentNotification(KIVI_CARE_PREFIX . 'doctor_book_appointment', $data, 'doctor');
        } catch (\Throwable $e) {
            error_log(sprintf(
                '[praktiqu-endpoint] telemed booking mail failed for appointment %d: %s',
                $id,
                $e->getMessage()
            ));
        }
    }

    /** KiviCare's own guard: no booking mail while PENDING or once CANCELLED. */
    private function is_booked(int $id): bool
    {
        global $wpdb;
        $status = $wpdb->get_var($wpdb->prepare(
            "SELECT status FROM {$wpdb->prefix}kc_appointments WHERE id = %d",
            $id
        ));
        if ($status === null) {
            return false;
        }
        return !in_array((int) $status, [self::STATUS_CANCELLED, self::STATUS_PENDING], true);
    }

    /**
     * KiviCare's decision, by KiviCare's query. getAppointmentServices takes, for each
     * booked service, the FIRST service-doctor mapping of that service — any doctor, any
     * clinic — and isTelemedAppointment reads its telemed_service. A service several
     * professionals offer can be online for one and not for another, so asking "is it
     * online for THIS professional" could disagree with KiviCare and send a second mail,
     * or none. Same SQL, same row.
     */
    private function is_telemed(int $id): bool
    {
        global $wpdb;
        $service_ids = $wpdb->get_col($wpdb->prepare(
            "SELECT service_id FROM {$wpdb->prefix}kc_appointment_service_mapping WHERE appointment_id = %d",
            $id
        ));

        foreach ((array) $service_ids as $service_id) {
            $mapping = $wpdb->get_row($wpdb->prepare(
                "SELECT sdm.*, s.name FROM {$wpdb->prefix}kc_service_doctor_mapping AS sdm"
                . " LEFT JOIN {$wpdb->prefix}kc_services AS s ON sdm.service_id = s.id"
                . " WHERE s.id = %d LIMIT 1",
                (int) $service_id
            ));
            if ($mapping && ($mapping->telemed_service ?? null) === 'yes') {
                return true;
            }
        }
        return false;
    }

    /** A link KiviCare found, and so mailed (getZoomLink / getMeetLink). */
    private function has_video_link(int $id): bool
    {
        global $wpdb;
        if (class_exists(self::ZOOM_MODEL) && (string) $wpdb->get_var($wpdb->prepare(
            "SELECT join_url FROM {$wpdb->prefix}kc_appointment_zoom_mappings WHERE appointment_id = %d LIMIT 1",
            $id
        )) !== '') {
            return true;
        }
        if (class_exists(self::MEET_MODEL) && (string) $wpdb->get_var($wpdb->prepare(
            "SELECT url FROM {$wpdb->prefix}kc_appointment_google_meet_mappings WHERE appointment_id = %d LIMIT 1",
            $id
        )) !== '') {
            return true;
        }
        return false;
    }
}
