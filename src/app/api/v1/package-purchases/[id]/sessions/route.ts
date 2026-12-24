/**
 * POST /api/v1/package-purchases/{id}/sessions — Janji Manual dari kuota paket (spec 2026-12-18 §2).
 * Semua peran staf dalam cakupan. Idempotency-Key opsional seperti booking publik: replay mengembalikan
 * janji yang sama (200). Kunci disimpan dengan awalan `paket-staf:<purchaseId>:`.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import type { Actor } from '@/lib/auth';
import { signAppointmentToken } from '@/lib/public/appointment-token';
import { badRequest, conflict, serviceUnavailable, validationError } from '@/lib/problem-details';
import { PurchaseViewFailedError, isPackageError } from '@/services/packages/errors';
import { getStaffPurchase } from '@/services/packages/staff.service';
import { findStaffSessionAt, scheduleByStaff } from '@/services/packages/staff-sessions.service';
import { IDEMPOTENCY_KEY_MAX, staffSessionBodySchema } from '@/services/packages/staff-validation';
import { packageIdSchema } from '@/services/packages/validation';
import {
  claimIdempotencyKey,
  completeIdempotencyKey,
  fingerprintOf,
  releaseIdempotencyKey,
} from '@/services/public/booking-idempotency.service';
import { scopeForRequest, type ServiceScope } from '@/services/service-catalog/scope';
import { toFieldErrors } from '@/services/service-catalog/validation';
import { invalidPurchaseId, staffPurchaseErrorResponse } from '../../errors';

export const dynamic = 'force-dynamic';

type RouteParams = { params: { id: string } };

async function respond(id: string, scope: ServiceScope, appointmentId: number, status: 200 | 201): Promise<NextResponse> {
  try {
    const purchase = await getStaffPurchase(id, scope);
    // appointmentToken: token janji temu yang sama dengan booking publik, untuk nomor register FE (spec §5b).
    return NextResponse.json({ data: { appointmentId, appointmentToken: signAppointmentToken(appointmentId), purchase } }, { status });
  } catch (err) {
    if (isPackageError(err)) return staffPurchaseErrorResponse(err);
    console.error('[package-purchases/sessions] sesi tersimpan tetapi jawaban gagal dibangun', { id, appointmentId }, err);
    return staffPurchaseErrorResponse(
      new PurchaseViewFailedError(
        'Sesi SUDAH tersimpan, tetapi jawabannya gagal dibangun. Kirim ulang dengan Idempotency-Key yang sama, atau muat ulang rincian paket.',
      ),
    );
  }
}

export const POST = withAuth(async (req: NextRequest, ctx) => {
  const { actor, params } = ctx as { actor: Actor } & RouteParams;
  if (!packageIdSchema.safeParse(params.id).success) return invalidPurchaseId();
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(badRequest('invalid_json', 'Badan permintaan harus JSON'), { status: 400 });
  }
  const parsed = staffSessionBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      validationError('validation_failed', 'Data tidak sah', undefined, toFieldErrors(parsed.error)),
      { status: 422 },
    );
  }
  const raw = req.headers.get('Idempotency-Key')?.trim() || null;
  // Hanya ASCII cetak: kolasi kolom kunci mengabaikan aksen, jadi dua kunci berbeda bisa dianggap sama.
  if (raw !== null && (raw.length > IDEMPOTENCY_KEY_MAX || /[^\x20-\x7e]/.test(raw))) {
    return NextResponse.json(
      badRequest('invalid_idempotency_key', `Idempotency-Key paling panjang ${IDEMPOTENCY_KEY_MAX} karakter ASCII cetak`),
      { status: 400 },
    );
  }
  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;
  const input = parsed.data;

  const idem = raw ? `paket-staf:${params.id}:${raw}` : null;
  if (idem) {
    const claim = await claimIdempotencyKey(idem, fingerprintOf(input), () =>
      findStaffSessionAt(params.id, input.purchaseItemId, input.date, input.startTime),
    );
    if (claim.kind === 'replay') return respond(params.id, scoped.scope, claim.appointmentId, 200);
    if (claim.kind === 'in_progress') {
      const p = conflict('booking_in_progress', 'Permintaan dengan Idempotency-Key ini masih berjalan. Coba lagi sebentar.');
      return NextResponse.json(p, { status: 409, headers: { 'Retry-After': '2' } });
    }
    if (claim.kind === 'fingerprint_mismatch') {
      return NextResponse.json(
        validationError('idempotency_key_reused', 'Idempotency-Key ini sudah dipakai untuk jadwal lain.'),
        { status: 422 },
      );
    }
  }

  let appointmentId: number;
  try {
    ({ appointmentId } = await scheduleByStaff(params.id, scoped.scope, actor, input));
  } catch (err) {
    // Tidak ada sesi hidup: gagal sebelum kuota tercatat (service melepas janji yatimnya sendiri), atau
    // janjinya sudah dibatalkan orang lain. Kunci dikembalikan.
    if (idem) await releaseIdempotencyKey(idem);
    return staffPurchaseErrorResponse(err);
  }

  if (idem) {
    let completed = false;
    for (let attempt = 0; attempt < 2 && !completed; attempt++) {
      try {
        await completeIdempotencyKey(idem, appointmentId);
        completed = true;
      } catch (err) {
        console.error('[package-purchases/sessions] sesi tertulis tetapi kuncinya tidak dicatat', { id: params.id, appointmentId, attempt }, err);
      }
    }
    if (!completed) {
      // Kunci sengaja TIDAK dilepas: tetap in_progress sampai basi, lalu findStaffSessionAt menemukan janji ini.
      const p = serviceUnavailable(
        'session_key_not_recorded',
        'Sesi tersimpan tetapi belum dapat dikonfirmasi. Jangan ulangi dengan kunci lain; periksa rincian paket.',
      );
      return NextResponse.json(p, { status: 503 });
    }
  }
  return respond(params.id, scoped.scope, appointmentId, 201);
});
