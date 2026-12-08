// Balapan antar permintaan harus menjadi 409/404, bukan 500.
import { describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import { packageErrorResponse } from '@/app/api/v1/service-packages/errors';

const known = (code: string) => new Prisma.PrismaClientKnownRequestError('x', { code, clientVersion: 'test' });

describe('packageErrorResponse — galat Prisma', () => {
  it('P2003 → 409 package_has_purchases', async () => {
    const res = packageErrorResponse(known('P2003'));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('package_has_purchases');
  });

  it('P2025 → 404 package_not_found', async () => {
    const res = packageErrorResponse(known('P2025'));
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('package_not_found');
  });

  it('galat lain dilempar ulang', () => {
    expect(() => packageErrorResponse(known('P2002'))).toThrow();
    expect(() => packageErrorResponse(new Error('boom'))).toThrow('boom');
  });
});
