import { beforeEach, describe, expect, it, vi } from 'vitest';

const listDoctors = vi.fn();
const findDoctorById = vi.fn();
const findDoctorPhotoUrls = vi.fn();
const findDoctorPhotoUrl = vi.fn();

vi.mock('@/repositories/wp/doctors.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/doctors.repo')>()),
  listDoctors, findDoctorById,
}));
vi.mock('@/repositories/wp/doctor-photos.repo', () => ({ findDoctorPhotoUrls, findDoctorPhotoUrl }));
vi.mock('@/repositories/wp/clinic-sessions.repo', () => ({ listClinicSessions: vi.fn(async () => []) }));
vi.mock('@/services/approval/settings', () => ({
  professionalsRequiringApproval: vi.fn(async () => new Set<number>()),
  requiresApproval: vi.fn(async () => false),
}));

const { listPublicProfessionals, getPublicProfessional } = await import('@/services/public/public-catalog.service');

const doc = (id: number) => ({
  id: BigInt(id), email: `${id}@x.id`, firstName: 'Psi', lastName: String(id), displayName: 'Psi',
  registeredAt: new Date(), description: null, timezone: null, professionalType: null, registrationNumber: null,
  status: 'ACTIVE', mobileNumber: null, gender: null, dateOfBirth: null, address: null, city: null, country: null,
  postalCode: null, qualifications: [], specialties: [], specialtyItems: [], yearsOfExperience: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  listDoctors.mockResolvedValue({ items: [doc(1), doc(2)], total: 2 });
  findDoctorById.mockResolvedValue(doc(1));
  findDoctorPhotoUrls.mockResolvedValue(new Map([['1', 'https://wp.test/u/1.jpg']]));
  findDoctorPhotoUrl.mockResolvedValue('https://wp.test/u/1.jpg');
});

describe('public professionals photoUrl', () => {
  it('list: one lookup for the page, null when none', async () => {
    const list = await listPublicProfessionals({});
    expect(list.map((p) => [p.id, p.photoUrl])).toEqual([[1, 'https://wp.test/u/1.jpg'], [2, null]]);
    expect(findDoctorPhotoUrls).toHaveBeenCalledTimes(1);
    expect(findDoctorPhotoUrls).toHaveBeenCalledWith([1n, 2n]);
  });

  it('single', async () => {
    expect((await getPublicProfessional(1))?.photoUrl).toBe('https://wp.test/u/1.jpg');
  });
});
