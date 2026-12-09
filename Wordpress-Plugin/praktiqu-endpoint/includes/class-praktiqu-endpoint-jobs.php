<?php
/**
 * Jobs — enqueue background tasks from PraktiQU and run them via
 * WooCommerce Action Scheduler.
 *
 * Pattern (per audit C8):
 *   1. PraktiQU POSTs to /wp-json/praktiqu/v1/jobs
 *   2. We call as_schedule_single_action($runAt, $hook, $args, $group)
 *   3. WP-Cron fires the hook at $runAt
 *   4. The hook handler runs the job and (if needed) calls back to PraktiQU
 *      via the configured webhook URL.
 *
 * Supported hooks (registered in Jobs::register_handlers):
 *   - praktiqu_session_auto_complete   — session CHECK_OUT → COMPLETED after 24h
 *   - praktiqu_session_send_reminder   — T-24h or T-1h reminder trigger
 *   - praktiqu_log_purge              — daily log retention purge
 *   - praktiqu_payment_auto_cancel    — cancel a WC order whose payment window expired
 *   - praktiqu_booking_unpaid_cancel  — release a guest booking nobody started paying for
 *   - praktiqu_approval_reminder      — remind a psychologist (and escalate to the clinic admin)
 *                                       about a paid booking waiting for their approval
 *   - praktiqu_package_unpaid_cancel  — release a session-package purchase nobody paid for (1.10.0)
 *
 * Action Scheduler is a soft dependency. If WooCommerce / Action Scheduler
 * is not active, the enqueue endpoint returns 503 and the job is dropped
 * (PraktiQU should treat this as a fatal error during the handshake).
 *
 * @package PraktiQU\Endpoint
 */

declare(strict_types=1);

namespace PraktiQU\Endpoint;

defined('ABSPATH') || exit;

final class Jobs
{
    public const GROUP = 'praktiqu-jobs';

    private Service $service;
    private Payments $payments;
    private Jobs_Webhook $jobs_webhook;

    /** Retries schedule-move side effects (Meet, Google Calendar, KiviCare reminders). */
    public const OUTBOX_SWEEP_HOOK = 'praktiqu_schedule_outbox_sweep';

    /** Set once the recurring sweep exists; deleted on deactivation, which unschedules it. */
    public const OUTBOX_SWEEP_OPTION = 'praktiqu_outbox_sweep_registered';

    public function __construct(Service $service, Payments $payments, Jobs_Webhook $jobs_webhook)
    {
        $this->service      = $service;
        $this->payments     = $payments;
        $this->jobs_webhook = $jobs_webhook;
    }

    /**
     * Register the WP hooks (action_scheduler callbacks + the REST routes are
     * in REST_Controller; this class only handles dispatch + handlers).
     */
    public function register(): void
    {
        add_action('praktiqu_session_auto_complete', [$this, 'handle_session_auto_complete'], 10, 1);
        add_action('praktiqu_session_send_reminder', [$this, 'handle_session_send_reminder'], 10, 2);
        add_action('praktiqu_log_purge', [$this, 'handle_log_purge'], 10, 0);
        add_action('praktiqu_payment_auto_cancel', [$this, 'handle_payment_auto_cancel'], 10, 1);
        add_action('praktiqu_booking_unpaid_cancel', [$this, 'handle_booking_unpaid_cancel'], 10, 1);
        add_action('praktiqu_approval_reminder', [$this, 'handle_approval_reminder'], 10, 1);
        add_action('praktiqu_package_unpaid_cancel', [$this, 'handle_package_unpaid_cancel'], 10, 1);
        add_action(self::OUTBOX_SWEEP_HOOK, [$this, 'handle_schedule_outbox_sweep'], 10, 0);
        add_action('action_scheduler_init', [$this, 'ensure_outbox_sweep']);

        // Daily purge schedule (registers a recurring AS event on activation).
        // The actual schedule registration lives in Plugin::on_activation.
    }

    /**
     * Enqueue a job. Called by REST_Controller::handle_enqueue_job().
     *
     * @param string $hook One of the supported hook names (see register()).
     * @param int    $runAt Unix timestamp.
     * @param array  $args  Args to pass to the handler.
     * @return int|false   Action Scheduler action ID, or false on failure.
     */
    public function enqueue(string $hook, int $runAt, array $args = [])
    {
        if (!function_exists('as_schedule_single_action')) {
            return false;
        }
        $allowed = [
            'praktiqu_session_auto_complete',
            'praktiqu_session_send_reminder',
            'praktiqu_log_purge',
            'praktiqu_payment_auto_cancel',
            'praktiqu_booking_unpaid_cancel',
            'praktiqu_approval_reminder',
            'praktiqu_package_unpaid_cancel',
        ];
        if (!in_array($hook, $allowed, true)) {
            return false;
        }
        return as_schedule_single_action($runAt, $hook, $args, self::GROUP);
    }

    /**
     * Cancel a previously-enqueued job by (hook, args) tuple. Best-effort.
     * Used when a session is cancelled and we need to drop its reminders.
     */
    public function cancel(string $hook, array $argsMatcher): bool
    {
        if (!function_exists('as_unschedule_all_actions')) {
            return false;
        }
        // Action Scheduler's unschedule is by exact args; we approximate by
        // unscheduling all actions with this hook + group and rely on the
        // handler being idempotent.
        as_unschedule_all_actions($hook, $argsMatcher, self::GROUP);
        return true;
    }

    /**
     * Register the recurring outbox sweep, once. A plugin update does not run the
     * activation hook, so this cannot live in Plugin::on_activation like the log purge;
     * the option keeps it to one Action Scheduler query for the plugin's lifetime.
     */
    public function ensure_outbox_sweep(): void
    {
        if (get_option(self::OUTBOX_SWEEP_OPTION) === '1' || !function_exists('as_schedule_recurring_action')) {
            return;
        }
        if (!as_has_scheduled_action(self::OUTBOX_SWEEP_HOOK, [], self::GROUP)) {
            as_schedule_recurring_action(time() + 300, 300, self::OUTBOX_SWEEP_HOOK, [], self::GROUP);
        }
        update_option(self::OUTBOX_SWEEP_OPTION, '1', true);
    }

    // -------------------------------------------------------------------
    // Handlers
    // -------------------------------------------------------------------

    /** Retry the schedule-move side effects that are due. */
    public function handle_schedule_outbox_sweep(): void
    {
        global $wpdb;
        $sync = new Schedule_Sync();
        (new Schedule_Outbox_Processor(
            $wpdb,
            \Closure::fromCallable([$sync, 'calendar']),
            \Closure::fromCallable([$sync, 'reminders'])
        ))->sweep();
    }

    /**
     * Auto-complete a session 24h after its scheduled end time.
     * Called by Action Scheduler. We just call the PraktiQU webhook to
     * perform the actual state transition (so PraktiQU stays in control).
     */
    public function handle_session_auto_complete(int $session_id): void
    {
        $this->jobs_webhook->send('session.auto_complete', [
            'sessionId' => $session_id,
        ]);
    }

    /**
     * Send a session reminder. We only notify PraktiQU; it composes and sends
     * the email itself (via Resend, not SMTP).
     *
     * Args: [sessionId (int), channel (string: 'email_24h'|'email_1h')].
     *
     * The ORDER of those two matters and their names do not: Action Scheduler
     * executes with `do_action_ref_array($hook, array_values($args))`, so the
     * keys are discarded and the values arrive positionally.
     */
    public function handle_session_send_reminder(int $session_id, string $channel = 'email'): void
    {
        $this->jobs_webhook->send('session.reminder', [
            'sessionId' => $session_id,
            'channel'   => $channel,
        ]);
    }

    /**
     * Auto-cancel a WC order whose 1-hour payment window has expired
     * (2026-07-14 payment feature). No-op if the order is already paid.
     *
     * Args: [wcOrderId (int)] — matches the args passed by PraktiQU's
     * jobs.enqueue() call exactly, so jobs.cancel() with the same args can
     * unschedule this action if payment completes first.
     *
     * The is_paid() guard below is not merely defensive: it is the LAST
     * LINE OF DEFENSE against cancelling a genuinely-paid order. PraktiQU's
     * jobs.cancel() call is what's SUPPOSED to unschedule this action once
     * payment completes — but if that call fails, races, or is lost, this
     * job still fires on schedule. Do not remove or weaken this check.
     */
    public function handle_payment_auto_cancel(int $wcOrderId): void
    {
        $order = wc_get_order($wcOrderId);
        if (!$order instanceof \WC_Order || $order->is_paid()) {
            return;
        }
        // cancel_order()'s update_status('cancelled', ...) synchronously fires
        // woocommerce_order_status_changed, which Payments::on_order_status_changed()
        // maps to exactly one 'payment.expired' dispatch — do NOT also dispatch
        // here, or a single auto-cancel fires two webhooks (see the comment on
        // on_order_status_changed() for the bug this used to cause).
        $this->payments->cancel_order($wcOrderId);
    }

    /**
     * Release a guest booking that nobody went on to pay for.
     *
     * PraktiQU schedules this when POST /public/appointments creates a PENDING
     * booking. A PENDING booking blocks its slot, and until a payment starts
     * nothing else would ever release it (praktiqu_payment_auto_cancel is only
     * scheduled once there is a WC order to cancel).
     *
     * Args: [appointmentId (int)]. We only notify PraktiQU. It re-reads the
     * booking and its payment orders and decides there, so a booking that was
     * paid, confirmed or cancelled in the meantime is left alone and this
     * handler needs no guard of its own.
     */
    public function handle_booking_unpaid_cancel(int $appointment_id): void
    {
        $this->jobs_webhook->send('booking.unpaid_cancel', [
            'appointmentId' => $appointment_id,
        ]);
    }

    /**
     * Release a session-package purchase that nobody paid for (plugin 1.10.0).
     *
     * PraktiQU schedules it when POST /public/package-purchases creates a pending_payment
     * purchase. Args: [purchaseId (string)]. We only notify PraktiQU; it re-reads the
     * purchase and its payment orders and decides there, so this handler needs no guard.
     */
    public function handle_package_unpaid_cancel(string $purchase_id): void
    {
        $this->jobs_webhook->send('package.unpaid_cancel', [
            'purchaseId' => $purchase_id,
        ]);
    }

    /**
     * Remind a psychologist about a paid booking that waits for their approval
     * (plugin 1.8.3). PraktiQU schedules it when the booking is paid and reschedules
     * it from its own handler until the booking is decided or its start passes.
     *
     * Args: [appointmentId (int)]. We only notify PraktiQU. It re-reads the booking and
     * its approval record and decides there — who to remind, whether to escalate to
     * the clinic admin, and when to run next — so this handler needs no guard.
     */
    public function handle_approval_reminder(int $appointment_id): void
    {
        $this->jobs_webhook->send('approval.reminder', [
            'appointmentId' => $appointment_id,
        ]);
    }

    /**
     * Daily log retention purge. WordPress queries the shared MySQL
     * directly (we have the connection anyway) — no webhook needed.
     *
     * Retention rules (per docs/architecture/logging.md and constitution):
     *   - DEBUG, TRACE: 7 days
     *   - INFO, WARN, ERROR: 30 days
     *   - AUDIT: 90 days
     *   - PERF: 7 days
     */
    public function handle_log_purge(): void
    {
        global $wpdb;

        $levels = [
            'DEBUG' => 7,
            'TRACE' => 7,
            'INFO'  => 30,
            'WARN'  => 30,
            'ERROR' => 30,
            'AUDIT' => 90,
            'PERF'  => 7,
        ];

        $purged = 0;
        foreach ($levels as $level => $days) {
            $cutoff = gmdate('Y-m-d H:i:s', time() - ($days * DAY_IN_SECONDS));
            // phpcs:ignore WordPress.DB.DirectDatabaseQuery
            $rows = $wpdb->query(
                $wpdb->prepare(
                    "DELETE FROM `praktiqu_log_entries` WHERE `level` = %s AND `occurredAt` < %s",
                    $level,
                    $cutoff
                )
            );
            $purged += (int) $rows;
        }

        if (defined('WP_DEBUG') && WP_DEBUG) {
            error_log("[praktiqu-endpoint] log purge: removed {$purged} rows");
        }
    }
}
