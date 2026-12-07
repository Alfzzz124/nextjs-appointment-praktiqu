/**
 * Every request to Google must bypass Next.js's data cache.
 *
 * Next 14 patches the global `fetch` inside route handlers and, unless told
 * otherwise, stores responses on disk under `.next/cache/fetch-cache` with a
 * one-year revalidate — POST requests included. In production that froze both
 * halves of the free/busy read (seen 2026-12-07, professional 120):
 *
 * - the token refresh is a byte-identical POST every time, so its first answer
 *   was served forever, and with it the same access token;
 * - the same token plus the same window made the freebusy POST byte-identical
 *   too, so Google's answer from 03:05 UTC — an event at 07:00 UTC — kept
 *   blocking 14:00 WIB after the event had moved to 07:00 WIB, and 07:00 stayed
 *   bookable.
 *
 * Once the cached access token expires (1 h), any NEW window is sent with it,
 * Google answers 401, and the connection is marked revoked and its refresh token
 * deleted — a professional "revoked" by our own cache.
 *
 * So this test is about the request, not the response: whatever each call does
 * with Google's answer, the init it hands to fetch must say `cache: 'no-store'`.
 */
import { describe, it, expect } from 'vitest';
import { refreshAccessToken, queryFreeBusy } from '@/lib/google/freebusy';
import { exchangeCodeForTokens } from '@/lib/google/oauth-client';
import {
  createAppCalendar,
  createEvent,
  updateEvent,
  deleteEvent,
  markerOf,
  eventLinks,
  MARKER_KEY,
} from '@/lib/google/events';

// A reply generous enough that every caller gets past its own checks and makes
// every request it would make in real life (marker GET, then PUT or DELETE).
const REPLY = {
  access_token: 'at',
  refresh_token: 'rt',
  id_token: `x.${Buffer.from(JSON.stringify({ email: 'p@example.com' })).toString('base64url')}.y`,
  scope: 'openid',
  id: 'ev1',
  htmlLink: 'https://calendar.google.com/ev1',
  extendedProperties: { private: { [MARKER_KEY]: '1' } },
  calendars: { primary: { busy: [] } },
};

function recorder() {
  const inits: { url: string; init: RequestInit | undefined }[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    inits.push({ url: String(url), init });
    return new Response(JSON.stringify(REPLY), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return { inits, fetchImpl };
}

const CALL = { accessToken: 'at', calendarId: 'primary' };
const BODY = {
  summary: 's',
  start: { dateTime: '2026-12-14T07:00:00', timeZone: 'Asia/Jakarta' },
  end: { dateTime: '2026-12-14T08:00:00', timeZone: 'Asia/Jakarta' },
  extendedProperties: { private: { [MARKER_KEY]: '1' } },
};

const CASES: [string, (f: typeof fetch) => Promise<unknown>][] = [
  ['refreshAccessToken', (f) =>
    refreshAccessToken({ clientId: 'c', clientSecret: 's', refreshToken: 'r' }, f)],
  ['queryFreeBusy', (f) =>
    queryFreeBusy({
      accessToken: 'at',
      calendarIds: ['primary'],
      timeMin: new Date('2026-12-13T17:00:00Z'),
      timeMax: new Date('2026-12-14T16:59:59.999Z'),
    }, f)],
  ['exchangeCodeForTokens', (f) =>
    exchangeCodeForTokens(
      { clientId: 'c', clientSecret: 's', redirectUri: 'https://x/cb', code: 'code' } as never,
      f,
    )],
  ['createAppCalendar', (f) =>
    createAppCalendar({ accessToken: 'at', timeZone: 'Asia/Jakarta', fetchImpl: f })],
  ['createEvent', (f) => createEvent({ ...CALL, body: BODY as never, fetchImpl: f })],
  ['markerOf', (f) => markerOf({ ...CALL, eventId: 'ev1', fetchImpl: f })],
  ['updateEvent', (f) =>
    updateEvent({ ...CALL, eventId: 'ev1', body: BODY as never, expectMarker: '1', fetchImpl: f })],
  ['eventLinks', (f) =>
    eventLinks({ ...CALL, eventId: 'ev1', expectMarker: '1', wantedConference: false, fetchImpl: f })],
  ['deleteEvent', (f) =>
    deleteEvent({ ...CALL, eventId: 'ev1', expectMarker: '1', fetchImpl: f })],
];

describe("Google requests opt out of Next's data cache", () => {
  it.each(CASES)('%s sends cache: no-store on every request', async (_name, call) => {
    const { inits, fetchImpl } = recorder();
    // The outcome is not under test; only what was asked of fetch.
    await call(fetchImpl).catch(() => undefined);

    expect(inits.length).toBeGreaterThan(0);
    for (const { url, init } of inits) {
      expect({ url, cache: init?.cache }).toEqual({ url, cache: 'no-store' });
    }
  });
});
