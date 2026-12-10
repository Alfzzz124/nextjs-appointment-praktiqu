<?php
/**
 * Payments 1.10.0 (paket sesi): order paket dikenali is_praktiqu_order(), dan webhook
 * pembayarannya membawa packagePurchaseId. Tanpa itu webhook pembayaran paket tidak pernah
 * dikirim, dan pembelian tidak pernah aktif.
 *
 * Plain PHP — no PHPUnit, no WordPress. Hanya yang disentuh on_payment_complete(),
 * on_order_status_changed() dan dispatch_payment_webhook() yang di-shim; kelasnya asli.
 */

declare(strict_types=1);

define('ABSPATH', __DIR__ . '/');

$GLOBALS['__orders'] = [];
$GLOBALS['__posts']  = [];

class WC_Order
{
    /** @var array<string, mixed> */
    public array $meta = [];

    public function __construct(public int $id, public float $total = 1500000.0, public string $currency = 'IDR')
    {
    }

    public function get_id(): int
    {
        return $this->id;
    }

    public function get_meta(string $key)
    {
        return $this->meta[$key] ?? '';
    }

    public function get_total(): float
    {
        return $this->total;
    }

    public function get_currency(): string
    {
        return $this->currency;
    }

    public function get_transaction_id(): string
    {
        return 'tx-' . $this->id;
    }
}

function wc_get_order(int $id)
{
    return $GLOBALS['__orders'][$id] ?? false;
}

function get_option(string $name, $default = false)
{
    return [
        'praktiqu_endpoint_payment_webhook_url'    => 'https://next.test/api/v1/sessions/payment-webhook',
        'praktiqu_endpoint_payment_webhook_secret' => 'rahasia',
    ][$name] ?? $default;
}

function wp_json_encode($data)
{
    return json_encode($data);
}

function wp_remote_post(string $url, array $args = [])
{
    $GLOBALS['__posts'][] = ['url' => $url, 'args' => $args];
    return ['response' => ['code' => 200]];
}

function is_wp_error($thing): bool
{
    return false;
}

function add_action(...$args): void
{
}

function add_filter(...$args): bool
{
    return true;
}

function remove_filter(...$args): bool
{
    return true;
}

require_once __DIR__ . '/../includes/class-praktiqu-endpoint-money.php';
require_once __DIR__ . '/../includes/class-praktiqu-endpoint-clinic-payment-settings.php';
require_once __DIR__ . '/../includes/class-praktiqu-endpoint-charge-validator.php';
require_once __DIR__ . '/../includes/class-praktiqu-endpoint-payments.php';

use PraktiQU\Endpoint\Payments;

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

function order(int $id, array $meta): WC_Order
{
    $o = new WC_Order($id);
    $o->meta = $meta;
    $GLOBALS['__orders'][$id] = $o;
    return $o;
}

function last_payload(): ?array
{
    $post = end($GLOBALS['__posts']);
    return $post ? json_decode((string) $post['args']['body'], true) : null;
}

$payments = new Payments();

echo "on_payment_complete\n";
order(77, ['praktiqu_package_purchase_id' => 'clpembelian000000000000001', 'praktiqu_source' => 'package', 'praktiqu_charge_currency' => 'IDR']);
$payments->on_payment_complete(77);
check('a package-only order is a PraktiQU order (one webhook)', count($GLOBALS['__posts']), 1);
check('payload carries packagePurchaseId', last_payload()['packagePurchaseId'] ?? null, 'clpembelian000000000000001');
check('payload source is package', last_payload()['source'] ?? null, 'package');
check('payload event is payment.completed', last_payload()['event'] ?? null, 'payment.completed');
check('rupiah amount stays an integer', last_payload()['amountPaid'] ?? null, 1500000);

$GLOBALS['__posts'] = [];
order(78, ['praktiqu_appointment_id' => '901', 'praktiqu_charge_currency' => 'IDR']);
$payments->on_payment_complete(78);
check('an appointment order still dispatches', count($GLOBALS['__posts']), 1);
check('... with packagePurchaseId null', array_key_exists('packagePurchaseId', last_payload() ?? []) ? last_payload()['packagePurchaseId'] : 'missing', null);

$GLOBALS['__posts'] = [];
order(79, []);
$payments->on_payment_complete(79);
check('an order without PraktiQU meta is ignored', count($GLOBALS['__posts']), 0);

echo "on_order_status_changed\n";
$payments->on_order_status_changed(77, 'pending', 'cancelled', $GLOBALS['__orders'][77]);
check('a cancelled package order sends payment.expired', last_payload()['event'] ?? null, 'payment.expired');

echo "\n";
if ($failures > 0) {
    echo "{$failures} FAILURE(S)\n";
    exit(1);
}
echo "ALL PASS\n";
