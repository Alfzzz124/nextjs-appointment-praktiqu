/**
 * WordPress's database-error page (`wp-content/db-error.php` drop-in).
 *
 * When Hostinger refuses WordPress a MySQL connection (more than 20 new connections per
 * second), core dies in bootstrap through dead_db(). Without a drop-in that is a 500 with
 * no hint that waiting helps. The drop-in answers 503 + Retry-After instead, so the API,
 * the Laravel site and crawlers come back later rather than treating it as broken.
 *
 * It must keep core's own sentence: `isRetrySafeFailure` recognises WordPress dying in
 * bootstrap by that text, and that is what lets wpRequestJson replay even a POST safely.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isRetrySafeFailure, TRANSIENT_RETRY_AFTER_SECONDS } from '@/lib/transient-failure';
import { WpEndpointError } from '@/lib/wp-endpoint';

const page = readFileSync('Wordpress-Plugin/dropins/db-error.php', 'utf8');

describe('db-error.php drop-in', () => {
  it('answers 503, not 500', () => {
    expect(page).toMatch(/http_response_code\(\s*503\s*\)/);
  });

  it('tells clients when to come back, the same wait the API advertises', () => {
    expect(page).toContain(`Retry-After: ${TRANSIENT_RETRY_AFTER_SECONDS}`);
  });

  it('is never cached by LiteSpeed or a browser', () => {
    expect(page).toMatch(/Cache-Control: no-store/);
  });

  it("keeps core's sentence, so the API knows WordPress did no work and replays", () => {
    const err = new WpEndpointError(`/appointments failed 503: ${page}`, 503);
    expect(isRetrySafeFailure(err)).toBe(true);
  });
});
