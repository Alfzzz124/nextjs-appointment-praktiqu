/**
 * Rute POST …/by-token/{token}/sessions: data register hanya diminta bila server FE mengirim
 * `X-Praktiqu-Register: 1`. FE fase 2 meneruskan seluruh `data` ke peramban (spec 2026-12-18 §5b).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const svc = vi.hoisted(() => ({ scheduleFromLink: vi.fn() }));
vi.mock('@/services/packages/link.service', () => svc);

import { POST } from '@/app/api/v1/public/package-purchases/by-token/[token]/sessions/route';

const body = { purchaseItemId: 'clpitem0000000000000000002', date: '2026-12-11', startTime: '10:00' };
const call = (headers: Record<string, string> = {}) =>
  POST(
    new NextRequest('http://x/api/v1/public/package-purchases/by-token/t/sessions', {
      method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers },
    }),
    { params: { token: 't' } },
  );

beforeEach(() => {
  vi.clearAllMocks();
  svc.scheduleFromLink.mockResolvedValue({ id: 'p1' });
});

describe('POST by-token sessions — header register', () => {
  it.each([
    ['tanpa header', false, {}],
    ['nilai lain', false, { 'X-Praktiqu-Register': 'true' }],
    ['bernilai 1', true, { 'X-Praktiqu-Register': '1' }],
  ])('%s → register=%s', async (_n, register, headers) => {
    const res = await call(headers as Record<string, string>);
    expect(res.status).toBe(201);
    expect(svc.scheduleFromLink).toHaveBeenCalledWith('t', body, expect.any(Date), { register });
  });
});
