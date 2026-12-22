<?php
/**
 * Queue_Runner: Action Scheduler runs only from WP-Cron, never from its async loopback.
 *
 * Plain PHP — no PHPUnit, no WordPress. add_filter is stubbed below; the class under
 * test is the real file.
 *
 * Why (maintenance report 2026-12-21, item J2): on 2026-12-15 15:12:34 WIB the async
 * request runner claimed praktiqu_booking_unpaid_cancel (action 701224) and died without
 * a log line; Action Scheduler marked it failed after 300 s. The same week WP-Cron —
 * fired every minute by the CLI cron in hPanel — ran 6,697 actions and the async runner
 * 58. The leaked claims behind the J3 note come from the same kind of death
 * (mailpoet/cron/daemon-run).
 */

declare(strict_types=1);

namespace {
    define('ABSPATH', __DIR__ . '/');

    $GLOBALS['pq_filters'] = [];

    function add_filter(string $hook, $callback, int $priority = 10, int $accepted_args = 1): bool
    {
        $GLOBALS['pq_filters'][$hook][] = $callback;
        return true;
    }

    function __return_false(): bool
    {
        return false;
    }
}

namespace {
    require_once __DIR__ . '/../includes/class-praktiqu-endpoint-queue-runner.php';

    use PraktiQU\Endpoint\Queue_Runner;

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

    echo "Queue_Runner::register\n";

    Queue_Runner::register();
    $cbs = $GLOBALS['pq_filters']['action_scheduler_allow_async_request_runner'] ?? [];
    check('hooks the async-runner filter once', count($cbs), 1);
    check('the filter answers false', call_user_func($cbs[0], true), false);

    echo "\n";
    if ($failures > 0) {
        echo "{$failures} failure(s)\n";
        exit(1);
    }
    echo "all passed\n";
}
