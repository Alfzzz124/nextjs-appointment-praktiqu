<?php
/** Media::mime_allowed(): profile photos are images only; other contexts unchanged. */

declare(strict_types=1);

namespace {
    use PraktiQU\Endpoint\Media;

    define('ABSPATH', __DIR__ . '/');
    require_once __DIR__ . '/../includes/class-praktiqu-endpoint-media.php';

    $failures = 0;
    function check(string $label, $actual, $expected): void
    {
        global $failures;
        if ($actual === $expected) { echo "  ok   {$label}\n"; return; }
        $failures++;
        echo "  FAIL {$label}\n";
    }

    foreach (['image/jpeg', 'image/png', 'image/webp'] as $mime) {
        check("profile-photo accepts {$mime}", Media::mime_allowed('profile-photo', $mime), true);
    }
    foreach (['image/gif', 'application/pdf', 'image/svg+xml', ''] as $mime) {
        check("profile-photo refuses '{$mime}'", Media::mime_allowed('profile-photo', $mime), false);
    }
    check('medical-report unrestricted here', Media::mime_allowed('medical-report', 'application/pdf'), true);
    check('custom-field unrestricted here', Media::mime_allowed('custom-field', 'application/pdf'), true);

    echo $failures > 0 ? "{$failures} FAILURE(S)\n" : "ALL PASS\n";
    exit($failures > 0 ? 1 : 0);
}
