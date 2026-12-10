// src/app/api/v1/public/package-purchases/[id]/payment-status/route.ts
/**
 * GET /api/v1/public/package-purchases/{id}/payment-status, header X-Package-Token.
 * Pola checkPublicPaymentStatus: redirect browser bukan bukti bayar, jadi FE menanyakan ini.
 * Token di header, bukan query, supaya tidak tercatat di log URL.
 */
import { NextRequest, NextResponse } from 'next/server';
import { verifyPackagePaymentToken } from '@/lib/public/package-token';
import { badRequest, notFound } from '@/lib/problem-details';
import { findPurchase } from '@/repositories/package-purchases.repo';
import { purchaseView } from '@/services/packages/view';
import { UnknownOrderError, checkPackagePaymentStatus } from '@/services/payments/payment.service';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const purchaseId = verifyPackagePaymentToken(req.headers.get('x-package-token') ?? '');
  if (!purchaseId || purchaseId !== params.id) {
    const p = badRequest('invalid_token', 'Token pembayaran paket tidak sah');
    return NextResponse.json(p, { status: p.status });
  }
  try {
    const status = await checkPackagePaymentStatus(purchaseId);
    const purchase = await findPurchase(purchaseId);
    return NextResponse.json({ data: { ...status, purchase: purchase ? await purchaseView(purchase) : null } });
  } catch (err) {
    if (err instanceof UnknownOrderError) {
      const p = notFound('payment_not_found', 'Belum ada pembayaran untuk paket ini');
      return NextResponse.json(p, { status: p.status });
    }
    console.error('[public/package-purchases/payment-status] unexpected error:', err);
    return NextResponse.json({ type: 'about:blank', title: 'Internal Server Error', status: 500 }, { status: 500 });
  }
}
