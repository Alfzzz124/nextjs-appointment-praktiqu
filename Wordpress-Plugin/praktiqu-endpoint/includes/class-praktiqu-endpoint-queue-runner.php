<?php
/**
 * Action Scheduler runs from WP-Cron only — its async loopback runner is switched off.
 *
 * Action Scheduler has two ways to work through its queue: WP-Cron (`action_scheduler_run_queue`)
 * and an "async request" — a loopback HTTP call to admin-ajax.php that WordPress fires at
 * the end of a page view. On this shared host the loopback is a web request like any other
 * and can be cut off mid-batch without a single log line. When that happens the claimed
 * action stays in-progress until Action Scheduler marks it failed after 300 s, and its
 * claim row is never released.
 *
 * Seen on 2026-12-15 15:12:34 WIB: the async runner claimed praktiqu_booking_unpaid_cancel
 * (action 701224) and died; the weekly maintenance report flagged it as a failed job (J2).
 * The 59 leaked claims behind the J3 note came from the same kind of death, all on
 * mailpoet/cron/daemon-run. Over the same seven days WP-Cron ran 6,697 actions and the
 * async runner only 58.
 *
 * WP-Cron here is fired every minute by a CLI cron job in hPanel (php wp-cron.php), which
 * is not a web request and is not cut off the same way. So the async runner adds nothing
 * but a second, fragile path. Turning it off is Action Scheduler's own documented switch,
 * `action_scheduler_allow_async_request_runner`.
 *
 * Precondition: that CLI cron must keep running. If it is ever removed, remove this too,
 * or the queue only moves on page views.
 */

declare(strict_types=1);

namespace PraktiQU\Endpoint;

defined('ABSPATH') || exit;

final class Queue_Runner
{
    public static function register(): void
    {
        add_filter('action_scheduler_allow_async_request_runner', '__return_false');
    }
}
