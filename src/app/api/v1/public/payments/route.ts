import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyAppointmentIdToken } from '@/lib/public/appointment-token';
import {
  initiatePublicPayment,
  AppointmentNotFoundError,
  AppointmentNotPendingError,
  PaymentAlreadyInitiatedError,
} from '@/services/payments/payment.service';
import { badRequest, notFound, conflict } from '@/lib/problem-details';
import type { PaymentMethod } from '@/lib/wp-endpoint';
import { PaidByPackageError, paymentErrorProblem } from '@/services/payments/payment-errors';

export const dynamic = 'force-dynamic';

// `satisfies` ties this list to `PaymentMethod` at compile time: adding a method to one
// without the other is now a type error, not a silent gap. No runtime behaviour change —
// `as const satisfies` only narrows the literal type checked by `tsc`.
const PAYMENT_METHODS = ['xendit', 'paypal', 'card'] as const satisfies readonly PaymentMethod[];

const bodySchema = z.object({
  token: z.string().min(1),
  method: z.enum(PAYMENT_METHODS).default('xendit'),
});

export async function POST(req: NextRequest): Promise<NextResponse> {
  const body = await req.json().catch(() => ({}));
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    const p = badRequest('invalid_input', 'token is required');
    return NextResponse.json(p, { status: p.status });
  }

  const appointmentId = verifyAppointmentIdToken(parsed.data.token);
  if (!appointmentId) {
    const p = badRequest('invalid_token', 'Invalid or expired appointment token');
    return NextResponse.json(p, { status: p.status });
  }

  try {
    const result = await initiatePublicPayment(appointmentId, parsed.data.method);
    return NextResponse.json({ data: result }, { status: 201 });
  } catch (err) {
    if (err instanceof AppointmentNotFoundError) {
      const p = notFound('appointment_not_found', 'Appointment not found');
      return NextResponse.json(p, { status: p.status });
    }
    if (err instanceof AppointmentNotPendingError) {
      const p = conflict('appointment_not_pending', 'Appointment is not awaiting payment');
      return NextResponse.json(p, { status: p.status });
    }
    if (err instanceof PaymentAlreadyInitiatedError) {
      const p = conflict('payment_already_initiated', 'Payment already initiated — check status instead');
      return NextResponse.json(p, { status: p.status });
    }
    // Before the shared mapping: its sentence for this code is written for staff and bills.
    if (err instanceof PaidByPackageError) {
      const p = conflict('paid_by_package', 'Sesi ini termasuk paket Anda, jadi tidak perlu pembayaran terpisah.');
      return NextResponse.json(p, { status: p.status });
    }
    const paymentProblem = paymentErrorProblem(err);
    if (paymentProblem) return NextResponse.json(paymentProblem, { status: paymentProblem.status });
    console.error('[public/payments] unexpected error:', err);
    return NextResponse.json({ type: 'about:blank', title: 'Internal Server Error', status: 500 }, { status: 500 });
  }
}
