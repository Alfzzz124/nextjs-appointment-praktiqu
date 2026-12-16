/**
 * GET /api/v1/professionals/{id}: the KiviCare profile fields the modal edits, clinic
 * names, and the signature — which only a SUPER_ADMIN or the professional themselves
 * may read, because it is printed on medical documents.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const auth = vi.hoisted(() => ({ actor: { id: 'a1', role: 'PROFESSIONAL', practiceId: null } as { id: string; role: string; practiceId: null } }));
const scope = vi.hoisted(() => ({ value: { isSelf: true, sharesClinic: false } as null | { isSelf: boolean; sharesClinic: boolean } }));
const findDoctorById = vi.hoisted(() => vi.fn());
const findDoctorSignature = vi.hoisted(() => vi.fn());

vi.mock('@/lib/auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth')>()),
  withAuth: (h: any) => (req: any, ctx?: any) => h(req, { actor: auth.actor, params: ctx?.params ?? {} }),
}));
vi.mock('@/services/professional/route-scope', async (orig) => ({
  ...(await orig<typeof import('@/services/professional/route-scope')>()),
  scopeFor: vi.fn(async () => (scope.value ? { kc: {}, ...scope.value } : null)),
}));
vi.mock('@/repositories/wp/doctors.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/doctors.repo')>()),
  findDoctorById,
  findDoctorSignature,
  listDoctorClinicIds: vi.fn(async () => [46n, 47n]),
}));
vi.mock('@/repositories/wp/doctor-photos.repo', () => ({ findDoctorPhotoUrl: vi.fn(async () => null), findDoctorPhotoUrls: vi.fn() }));
vi.mock('@/repositories/wp/clinics.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/clinics.repo')>()),
  listClinicNames: vi.fn(async () => [{ id: 46, name: 'Klinik Sehat' }, { id: 47, name: null }, { id: 48, name: 'Lain' }]),
}));

const { GET } = await import('@/app/api/v1/professionals/[id]/route');

const SIGNATURE = 'data:image/png;base64,iVBORw0KGgo=';
const doctor = {
  id: 1070n, email: 'g@contoh.id', firstName: 'Gisella', lastName: 'Tani', displayName: 'Gisella Tani',
  registeredAt: new Date('2026-12-14T00:00:00Z'), description: 'Bio', timezone: 'Asia/Jakarta',
  professionalType: 'PSIKOLOG_KLINIS', registrationNumber: null, status: 'ACTIVE',
  mobileNumber: '+62 81514736123', gender: 'female', dateOfBirth: '1990-05-01', address: 'Jl. Merdeka 1',
  city: 'Bandung', country: 'Indonesia', postalCode: '40111', googleMapUrl: 'https://maps.app.goo.gl/x',
  qualifications: ['S2 Profesi'], qualificationItems: [{ degree: 'S2 Profesi', university: 'UI', year: '2006', file: '12' }],
  specialties: ['Psikolog'], specialtyItems: [{ id: 27, label: 'Psikolog' }], yearsOfExperience: '10',
};

async function get() {
  const res = await GET(new NextRequest('http://x/api/v1/professionals/1070'), { params: { id: '1070' } });
  return { status: res.status, body: await res.json() };
}

beforeEach(() => {
  vi.clearAllMocks();
  auth.actor = { id: 'a1', role: 'PROFESSIONAL', practiceId: null };
  scope.value = { isSelf: true, sharesClinic: false };
  findDoctorById.mockResolvedValue(doctor);
  findDoctorSignature.mockResolvedValue(SIGNATURE);
});

describe('GET /professionals/{id} — profile fields', () => {
  it('returns every field the profile modal edits, with clinic names', async () => {
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body).toMatchObject({
      firstName: 'Gisella', lastName: 'Tani', gender: 'female', dateOfBirth: '1990-05-01',
      address: 'Jl. Merdeka 1', city: 'Bandung', country: 'Indonesia', postalCode: '40111',
      googleMapUrl: 'https://maps.app.goo.gl/x', yearsOfExperience: '10', timezone: 'Asia/Jakarta',
      contactNumber: '+62 81514736123',
      qualificationItems: [{ degree: 'S2 Profesi', university: 'UI', year: '2006', file: '12' }],
      clinicIds: [46, 47],
      clinics: [{ id: 46, name: 'Klinik Sehat' }, { id: 47, name: 'Klinik 47' }],
    });
  });
});

describe('GET /professionals/{id} — signature', () => {
  it('the professional themselves gets it', async () => {
    expect((await get()).body.signature).toBe(SIGNATURE);
  });

  it('a super admin gets it', async () => {
    auth.actor = { id: 's', role: 'SUPER_ADMIN', practiceId: null };
    scope.value = { isSelf: false, sharesClinic: false };
    expect((await get()).body.signature).toBe(SIGNATURE);
  });

  it('is null, not absent, for an allowed reader when none is stored', async () => {
    findDoctorSignature.mockResolvedValue(null);
    const { body } = await get();
    expect('signature' in body).toBe(true);
    expect(body.signature).toBeNull();
  });

  it.each(['CLINIC_ADMIN', 'RECEPTIONIST'])('a %s sharing the clinic gets no signature key, and it is never read', async (role) => {
    auth.actor = { id: 'c', role, practiceId: null };
    scope.value = { isSelf: false, sharesClinic: true };
    const { status, body } = await get();
    expect(status).toBe(200);
    expect('signature' in body).toBe(false);
    expect(findDoctorSignature).not.toHaveBeenCalled();
  });
});
