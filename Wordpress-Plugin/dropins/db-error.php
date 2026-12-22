<?php
/**
 * WordPress drop-in: shown when WordPress cannot connect to its database.
 *
 * Deployed to wp-content/db-error.php on api-appointment.praktiqu.com. Core loads it from
 * dead_db() instead of its own "Error establishing a database connection" page.
 *
 * Why it exists: Hostinger refuses more than 20 new MySQL connections per second for this
 * account (~/.logs/mysql_connection_limit.log). During such a burst core's page is a 500,
 * which says "broken". This one says "busy, come back in 5 seconds": 503 + Retry-After.
 *
 * Keep the sentence "Error establishing a database connection" in the output. The Next.js
 * API (src/lib/transient-failure.ts) recognises WordPress dying in bootstrap by exactly
 * that text, which proves no plugin code ran and lets it replay the request safely.
 * Contract test: tests/lib/wp-db-error-dropin.test.ts in the backend repo.
 *
 * No database, no WordPress functions: by the time this runs neither is available.
 */

if (!headers_sent()) {
    http_response_code(503);
    header('Retry-After: 5');
    header('Cache-Control: no-store');
    header('Content-Type: text/html; charset=utf-8');
}
?><!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Sedang sibuk sebentar — PraktiQu</title>
<style>
body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#f4f5fb;color:#1f2a4d;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:16px}
main{background:#fff;border-radius:16px;padding:32px;max-width:420px;text-align:center;box-shadow:0 2px 12px rgba(31,42,77,.08)}
h1{font-size:20px;margin:0 0 8px}p{margin:0 0 16px;line-height:1.5;color:#4a5578}
a{display:inline-block;background:#3f5fb0;color:#fff;text-decoration:none;padding:10px 20px;border-radius:10px}
small{display:block;margin-top:16px;color:#9aa1b9;font-size:12px}
</style>
</head>
<body>
<main>
<h1>Server sedang sibuk sebentar</h1>
<p>Silakan coba lagi dalam beberapa detik. Data Anda aman.</p>
<a href="javascript:location.reload()">Coba lagi</a>
<small>Error establishing a database connection</small>
</main>
</body>
</html>
