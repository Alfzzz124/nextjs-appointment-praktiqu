<?php
/**
 * Jobs: hook praktiqu_package_unpaid_cancel (plugin 1.10.0, paket sesi).
 *
 * Plain PHP — no PHPUnit, no WordPress. Kontraknya dengan Next.js:
 *   - enqueue() harus menerima hook ini, atau setiap pembelian tak dibayar menahan slotnya;
 *   - register() memasangnya dengan SATU argumen posisional (Action Scheduler memanggil
 *     do_action_ref_array($hook, array_values($args)), jadi { purchaseId } tiba sebagai id);
 *   - handler memanggil balik dengan event package.unpaid_cancel dan data { purchaseId },
 *     yang dibaca src/services/packages/unpaid.ts.
 */

declare(strict_types=1);

namespace {
    define('ABSPATH', __DIR__ . '/');
    define('PRAKTIQU_ENDPOINT_JOBS_WEBHOOK_TEST', true);

    $GLOBALS['pq_actions'] = [];
    $GLOBALS['pq_scheduled'] = [];
    $GLOBALS['pq_posts'] = [];

    function add_action(string $hook, $callback, int $priority = 10, int $accepted_args = 1): void
    {
        $GLOBALS['pq_actions'][$hook] = $accepted_args;
    }

    function as_schedule_single_action(int $timestamp, string $hook, array $args = [], string $group = '')
    {
        $GLOBALS['pq_scheduled'][] = [$timestamp, $hook, $args, $group];
        return 43;
    }

    function get_option(string $name, $default = false)
    {
        return [
            'praktiqu_endpoint_jobs_webhook_url'    => 'https://next.test/api/v1/webhooks/wordpress-jobs',
            'praktiqu_endpoint_jobs_webhook_secret' => 'rahasia',
        ][$name] ?? $default;
    }

    function wp_remote_post(string $url, array $args = [])
    {
        $GLOBALS['pq_posts'][] = ['url' => $url, 'args' => $args];
        return ['response' => ['code' => 200]];
    }

    function is_wp_error($thing): bool
    {
        return false;
    }
}

namespace PraktiQU\Endpoint {
    // Only type hints in Jobs::__construct refer to these; the real classes need WordPress.
    final class Service {}
    final class Payments {}
}

namespace {
    use PraktiQU\Endpoint\Jobs;
    use PraktiQU\Endpoint\Jobs_Webhook;
    use PraktiQU\Endpoint\Payments;
    use PraktiQU\Endpoint\Service;

    require_once __DIR__ . '/../includes/class-praktiqu-endpoint-jobs-webhook.php';
    require_once __DIR__ . '/../includes/class-praktiqu-endpoint-jobs.php';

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

    $jobs = new Jobs(new Service(), new Payments(), new Jobs_Webhook());

    echo "Jobs::register\n";
    $jobs->register();
    check('wires praktiqu_package_unpaid_cancel with one argument', $GLOBALS['pq_actions']['praktiqu_package_unpaid_cancel'] ?? null, 1);
    check('keeps the booking unpaid-cancel hook', $GLOBALS['pq_actions']['praktiqu_booking_unpaid_cancel'] ?? null, 1);

    echo "Jobs::enqueue\n";
    check('accepts praktiqu_package_unpaid_cancel', $jobs->enqueue('praktiqu_package_unpaid_cancel', 1765000000, ['purchaseId' => 'clpembelian000000000000001']), 43);
    check('schedules it in the praktiqu-jobs group', $GLOBALS['pq_scheduled'][0] ?? null, [1765000000, 'praktiqu_package_unpaid_cancel', ['purchaseId' => 'clpembelian000000000000001'], 'praktiqu-jobs']);

    echo "Jobs::handle_package_unpaid_cancel\n";
    $jobs->handle_package_unpaid_cancel('clpembelian000000000000001');
    $post = $GLOBALS['pq_posts'][0] ?? null;
    check('calls the jobs webhook once', count($GLOBALS['pq_posts']), 1);
    check('body is { event, data }', json_decode((string) ($post['args']['body'] ?? ''), true), ['event' => 'package.unpaid_cancel', 'data' => ['purchaseId' => 'clpembelian000000000000001']]);
    check('event header names package.unpaid_cancel', $post['args']['headers']['X-PraktiQU-Webhook-Event'] ?? null, 'package.unpaid_cancel');

    if ($failures > 0) {
        echo "{$failures} FAILURE(S)\n";
        exit(1);
    }
    echo "ALL PASS\n";
}
