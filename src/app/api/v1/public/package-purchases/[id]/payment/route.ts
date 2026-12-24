// src/app/api/v1/public/package-purchases/[id]/payment/route.ts
/**
 * POST /api/v1/public/package-purchases/{id}/payment { token, method } — membuka checkout
 * untuk pembelian paket. Token = token pembayaran dari jawaban checkout (spec 2026-12-08 §3).
 */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { readPackagePaymentToken } from '@/lib/public/package-token';
import { badRequest, conflict, gone, notFound } from '@/lib/problem-details';
import { isPayTokenExpired } from '@/services/packages/policy';
import type { PaymentMethod } from '@/lib/wp-endpoint';
import { paymentErrorProblem } from '@/services/payments/payment-errors';
import {
  PaymentAlreadyInitiatedError,
  PurchaseNotFoundError,
  PurchaseNotPendingError,
  initiatePackagePayment,
} from '@/services/payments/payment.service';

export const dynamic = 'force-dynamic';

const PAYMENT_METHODS = ['xendit', 'paypal', 'card'] as const satisfies readonly PaymentMethod[];
const bodySchema = z.object({ token: z.string().min(1), method: z.enum(PAYMENT_METHODS).default('xendit') });

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const parsed = bodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    const p = badRequest('invalid_input', 'token is required');
    return NextResponse.json(p, { status: p.status });
  }
  const token = readPackagePaymentToken(parsed.data.token);
  if (!token || token.purchaseId !== params.id) {
    const p = badRequest('invalid_token', 'Token pembayaran paket tidak sah');
    return NextResponse.json(p, { status: p.status });
  }
  if (isPayTokenExpired(token.issuedAt, new Date())) {
    const p = gone('payment_token_expired', 'Tautan ini sudah kedaluwarsa; cek email Anda untuk tautan paket');
    return NextResponse.json(p, { status: p.status });
  }
  const purchaseId = token.purchaseId;
  try {
    const data = await initiatePackagePayment(purchaseId, parsed.data.method);
    return NextResponse.json({ data }, { status: 201 });
  } catch (err) {
    if (err instanceof PurchaseNotFoundError) {
      const p = notFound('purchase_not_found', 'Pembelian paket tidak ditemukan');
      return NextResponse.json(p, { status: p.status });
    }
    if (err instanceof PurchaseNotPendingError) {
      const p = conflict('purchase_not_pending', 'Pembelian paket ini tidak lagi menunggu pembayaran');
      return NextResponse.json(p, { status: p.status });
    }
    if (err instanceof PaymentAlreadyInitiatedError) {
      const p = conflict('payment_already_initiated', 'Pembayaran sudah dibuka — periksa statusnya');
      return NextResponse.json(p, { status: p.status });
    }
    const problem = paymentErrorProblem(err);
    if (problem) return NextResponse.json(problem, { status: problem.status });
    console.error('[public/package-purchases/payment] unexpected error:', err);
    return NextResponse.json({ type: 'about:blank', title: 'Internal Server Error', status: 500 }, { status: 500 });
  }
}
