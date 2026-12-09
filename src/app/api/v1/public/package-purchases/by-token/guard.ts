// src/app/api/v1/public/package-purchases/by-token/guard.ts
/**
 * Pembatas laju untuk rute tautan paket. Setiap permintaan dihitung, seperti /public/booking/hold:
 * tautannya tanpa login, jadi volumenya sendiri yang dijaga. Hanya alamat yang dijamin FE
 * yang dibatasi (src/lib/client-ip.ts).
 */
import { NextRequest, NextResponse } from 'next/server';
import { forwardedClientIp } from '@/lib/client-ip';
import { tooManyRequests } from '@/lib/problem-details';
import { createRateLimiter } from '@/lib/rate-limit';

const limiter = createRateLimiter({
  config: { lockoutAfter: 120, windowMs: 15 * 60_000, progressiveAfter: Number.MAX_SAFE_INTEGER },
});

export function linkRateLimit(req: NextRequest): NextResponse | null {
  const ip = forwardedClientIp(req.headers);
  if (!ip) return null;
  const verdict = limiter.check(ip);
  if (verdict.kind === 'lockout') {
    const retryAfter = Math.ceil(verdict.retryAfterMs / 1000);
    const p = tooManyRequests('rate_limited', retryAfter);
    return NextResponse.json(p, { status: p.status, headers: { 'Retry-After': String(retryAfter) } });
  }
  limiter.recordFailure(ip);
  return null;
}
