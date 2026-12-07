/**
 * Every outbound request to WordPress, the jobs endpoint and Resend must bypass
 * Next.js's data cache.
 *
 * Next 14 patches the global `fetch` inside route handlers and, unless told
 * otherwise, stores responses on disk under `.next/cache/fetch-cache` with a
 * one-year revalidate — POST requests included. On 2026-12-07 that froze
 * Google's token and free/busy replies in production (see
 * tests/unit/google/fetch-no-store.test.ts). The same would happen to a WooCommerce
 * order-status GET (a paid order read as pending forever), a byte-identical order
 * POST, a media GET, or a repeated enqueue/email.
 *
 * `wpFetch` forces `cache: 'no-store'` itself, so a new caller cannot forget it;
 * this test pins that for every exported caller, and for the two modules that
 * call fetch directly.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/services/audit', () => ({
  audit: { emailDeliveryFailed: vi.fn(async () => undefined) },
}));

const REPLY = {
  orderId: 1,
  checkoutUrl: 'https://wp.example/checkout/1',
  status: 'pending',
  mediaId: 7,
  id: 7,
  url: 'https://wp.example/f.pdf',
  name: 'f.pdf',
};

let calls: { url: string; init: RequestInit | undefined }[];

beforeEach(() => {
  calls = [];
  vi.stubEnv('WORDPRESS_SERVICE_TOKEN', 'svc');
  vi.stubEnv('RESEND_API_KEY', 're_test');
  vi.stubGlobal('fetch', (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(REPLY), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch);
  // jobs/client and email read their env at module load.
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const CASES: [string, () => Promise<unknown>][] = [
  ['wpRequestJson GET', async () => (await import('@/lib/wp-endpoint')).wpRequestJson('/clinics/1')],
  ['wpRequestJson POST', async () =>
    (await import('@/lib/wp-endpoint')).wpRequestJson('/patients', { method: 'POST', body: { a: 1 } })],
  ['putClinicPaymentSettings', async () =>
    (await import('@/lib/wp-endpoint')).putClinicPaymentSettings(1, {} as never)],
  ['createWcOrder', async () =>
    (await import('@/lib/wp-endpoint')).createWcOrder({ items: [] } as never)],
  ['getWcOrderStatus', async () => (await import('@/lib/wp-endpoint')).getWcOrderStatus(1)],
  ['uploadMedia', async () =>
    (await import('@/lib/wp-endpoint')).uploadMedia({
      filename: 'f.pdf',
      contentType: 'application/pdf' as never,
      bytes: new Uint8Array([1, 2, 3]),
      context: 'medical-report',
    })],
  ['fetchMedia', async () => (await import('@/lib/wp-endpoint')).fetchMedia(7)],
  ['jobs.enqueue', async () =>
    (await import('@/lib/jobs/client')).enqueue({
      hook: 'praktiqu_session_send_reminder',
      runAt: new Date('2026-12-14T00:00:00Z'),
      args: { sessionId: 's' },
    })],
  ['jobs.cancel', async () =>
    (await import('@/lib/jobs/client')).cancel({
      hook: 'praktiqu_session_send_reminder',
      args: { sessionId: 's' },
    })],
  ['sendEmail', async () =>
    (await import('@/lib/email')).sendEmail({ to: 'p@example.com', subject: 's', html: '<p>h</p>' })],
];

describe("outbound requests opt out of Next's data cache", () => {
  it.each(CASES)('%s sends cache: no-store on every request', async (_name, call) => {
    // The outcome is not under test; only what was asked of fetch.
    await call().catch(() => undefined);

    expect(calls.length).toBeGreaterThan(0);
    for (const { url, init } of calls) {
      expect({ url, cache: init?.cache }).toEqual({ url, cache: 'no-store' });
    }
  });
});
