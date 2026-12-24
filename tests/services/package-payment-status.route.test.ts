/**
 * GET payment-status tidak pernah membawa data register (client, appointmentToken), juga untuk pembelian
 * yang punya sesi (spec 2026-12-18 §5b). Rute dan purchaseView asli; repo dan status pembayaran dimock.
 */
import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const ID = 'clpembelian000000000000001';

vi.mock('@/services/payments/payment.service', () => ({
  checkPackagePaymentStatus: vi.fn().mockResolvedValue({
    status: 'paid', expectedAmount: 1_500_000, chargedAmount: 1_500_000, chargedCurrency: 'IDR', purchaseStatus: 'active', scheduleToken: 'tok',
  }),
  UnknownOrderError: class UnknownOrderError extends Error {},
}));
vi.mock('@/repositories/package-purchases.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/package-purchases.repo')>()),
  findPurchase: vi.fn().mockResolvedValue({
    id: 'clpembelian000000000000001', status: 'active', packageName: 'Paket Terapi 4 Sesi', doctorId: 34n, clinicId: 4n, patientId: 522n,
    currency: 'IDR', price: 1_500_000, priceUsd: null, validityDays: null, purchasedAt: null, expiresAt: null,
    items: [{
      id: 'clpitem0000000000000000001', mappingId: 502n, serviceName: 'Konseling Individu', durationMinutes: 60, quantity: 4,
      sessions: [{ appointmentId: 901n, status: 'scheduled', origin: 'checkout' }],
    }],
  }),
}));
vi.mock('@/repositories/wp/doctors.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/doctors.repo')>()),
  findDoctorById: vi.fn().mockResolvedValue({ id: 34n, firstName: 'Dianda', lastName: null, displayName: 'dianda', timezone: 'Asia/Jakarta' }),
}));
vi.mock('@/repositories/wp/services.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/services.repo')>()),
  findMappingsByIds: vi.fn().mockResolvedValue([]),
}));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()),
  listSessionsByIds: vi.fn().mockResolvedValue([{ id: 901, slotDate: '2026-12-22', startTime: '10:00:00', status: 'BOOKED', timezone: 'Asia/Jakarta' }]),
}));
vi.mock('@/services/approval/service', () => ({ publicApprovalView: vi.fn().mockResolvedValue(null) }));

import { GET } from '@/app/api/v1/public/package-purchases/[id]/payment-status/route';
import { signPackagePaymentToken } from '@/lib/public/package-token';

describe('payment-status', () => {
  it('pembelian dengan sesi: tanpa client dan appointmentToken', async () => {
    const res = await GET(new NextRequest('http://x', { headers: { 'x-package-token': signPackagePaymentToken(ID) } }), { params: { id: ID } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.purchase.sessions).toHaveLength(1);
    expect(body.data.purchase.sessions[0].appointmentId).toBe(901);
    expect(JSON.stringify(body)).not.toMatch(/"client"|appointmentToken/);
  });
});
