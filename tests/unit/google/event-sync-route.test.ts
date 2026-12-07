/**
 * Endpoint cron arah tulis Google Calendar.
 *
 * Yang dijaga di sini: putaran yang GAGAL harus meninggalkan sebabnya di
 * ~/gcal-event-sync.log. Skrip cron mencatat kode HTTP plus badan jawaban, dan
 * stderr aplikasi ditimpa setiap deploy — jadi dua HTTP 500 pada 2026-11-26 dan
 * 2026-11-28 tidak meninggalkan apa pun yang bisa dibaca. Sekarang badannya
 * membawa tahap yang gagal dan kelas/kode galatnya, tanpa pesannya (pesan
 * Prisma bisa memuat isi query).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/services/integrations/google-event-sync.service', () => ({
  reconcileCalendarIntents: vi.fn(async () => ({ reconciled: 0 })),
  runEventSweep: vi.fn(async () => ({ created: 0, skippedNoWriteScope: 2 })),
}));
vi.mock('@/lib/logging', () => ({
  logging: { system: vi.fn(async () => undefined), error: vi.fn(async () => undefined) },
}));

import { POST } from '@/app/api/v1/internal/google-calendar/event-sync/route';
import {
  reconcileCalendarIntents,
  runEventSweep,
} from '@/services/integrations/google-event-sync.service';

const RAHASIA = 'rahasia-cron-yang-panjang-sekali';

function req(secret?: string) {
  const headers: Record<string, string> = {};
  if (secret !== undefined) headers['x-cron-secret'] = secret;
  return new NextRequest('http://x/api/v1/internal/google-calendar/event-sync', {
    method: 'POST',
    headers,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  process.env.CRON_SECRET = RAHASIA;
});

describe('POST event-sync', () => {
  it('menjalankan rekonsiliasi lalu sapuan dan mengembalikan ringkasannya', async () => {
    const res = await POST(req(RAHASIA));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { created: 0, skippedNoWriteScope: 2 } });
  });

  it('menolak rahasia yang salah', async () => {
    const res = await POST(req('salah'));
    expect(res.status).toBe(401);
    expect(runEventSweep).not.toHaveBeenCalled();
  });

  it('galat Prisma di sapuan menjawab 500 yang menyebut tahap dan kodenya', async () => {
    const galat = Object.assign(new Error('Timed out fetching a new connection … SELECT secret'), {
      name: 'PrismaClientKnownRequestError',
      code: 'P2024',
    });
    vi.mocked(runEventSweep).mockRejectedValueOnce(galat);

    const res = await POST(req(RAHASIA));

    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toMatchObject({
      code: 'event_sync_failed',
      stage: 'sweep',
      errorName: 'PrismaClientKnownRequestError',
      errorCode: 'P2024',
    });
    // Pesannya tidak ikut ke log cron.
    expect(JSON.stringify(body)).not.toContain('SELECT secret');
  });

  it('galat di rekonsiliasi disebut sebagai tahap rekonsiliasi, dan sapuan tidak dijalankan', async () => {
    vi.mocked(reconcileCalendarIntents).mockRejectedValueOnce(new TypeError('x'));

    const res = await POST(req(RAHASIA));

    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({
      stage: 'reconcile',
      errorName: 'TypeError',
      errorCode: null,
    });
    expect(runEventSweep).not.toHaveBeenCalled();
  });
});
