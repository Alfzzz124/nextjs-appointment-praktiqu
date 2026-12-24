/** PurchaseView membawa professionalId untuk register FE (spec 2026-12-18 §5b). */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const doctors = vi.hoisted(() => ({ findDoctorById: vi.fn() }));
vi.mock('@/repositories/wp/doctors.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/doctors.repo')>()), ...doctors }));
const services = vi.hoisted(() => ({ findMappingsByIds: vi.fn() }));
vi.mock('@/repositories/wp/services.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/services.repo')>()), ...services }));
const sessionsRepo = vi.hoisted(() => ({ listSessionsByIds: vi.fn() }));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()), ...sessionsRepo }));
vi.mock('@/services/approval/service', () => ({ publicApprovalView: vi.fn().mockResolvedValue(null) }));

import { purchaseView } from '@/services/packages/view';

beforeEach(() => {
  vi.clearAllMocks();
  doctors.findDoctorById.mockResolvedValue({ id: 34n, firstName: 'Dianda', lastName: null, displayName: 'dianda', timezone: 'Asia/Jakarta' });
  services.findMappingsByIds.mockResolvedValue([]);
  sessionsRepo.listSessionsByIds.mockResolvedValue([{ id: 901, slotDate: '2026-12-22', startTime: '10:00:00', status: 'BOOKED', timezone: 'Asia/Jakarta' }]);
});

describe('purchaseView', () => {
  it('professionalId = doctorId pembelian, di samping professionalName', async () => {
    const v = await purchaseView(
      {
        id: 'clpembelian000000000000001', status: 'active', packageName: 'Paket Terapi 4 Sesi', doctorId: 34n, clinicId: 4n, patientId: 522n,
        currency: 'IDR', price: 1_500_000, priceUsd: null, validityDays: null, purchasedAt: null, expiresAt: null,
        items: [{ id: 'clpitem0000000000000000001', mappingId: 502n, serviceName: 'Konseling Individu', durationMinutes: 60, quantity: 4, sessions: [{ appointmentId: 901n, status: 'scheduled', origin: 'checkout' }] }],
      } as never,
      new Date('2026-12-18T03:00:00Z'),
    );
    expect(v).toMatchObject({ professionalId: 34, professionalName: 'Dianda' });
    expect(v.sessions).toHaveLength(1);
    // Dipakai GET tautan, batal, dan payment-status: data register tidak pernah ada di sini.
    expect(JSON.stringify(v)).not.toMatch(/"client"|appointmentToken/);
  });
});
