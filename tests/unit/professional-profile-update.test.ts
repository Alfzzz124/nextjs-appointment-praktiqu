import { beforeEach, describe, expect, it, vi } from 'vitest';

const updateDoctor = vi.fn();
const findDoctorById = vi.fn();
const listSpecializations = vi.fn();
const findDoctorPhotoUrl = vi.fn();
const listClinicNames = vi.fn();

vi.mock('@/repositories/wp/doctors.write', () => ({ createDoctor: vi.fn(), updateDoctor }));
vi.mock('@/repositories/wp/doctors.repo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repositories/wp/doctors.repo')>()),
  findDoctorById,
  listDoctorClinicIds: vi.fn(async () => [46n]),
}));
vi.mock('@/repositories/wp/static-data.repo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repositories/wp/static-data.repo')>()),
  listSpecializations,
}));
vi.mock('@/repositories/wp/doctor-photos.repo', () => ({ findDoctorPhotoUrl, findDoctorPhotoUrls: vi.fn() }));
vi.mock('@/repositories/wp/clinics.repo', () => ({ listClinicNames }));
vi.mock('@/lib/db', () => ({ prisma: { $queryRawUnsafe: vi.fn(async () => []) } }));
vi.mock('@/lib/audit', () => ({ professionalAudit: vi.fn(async () => undefined), statusChangeAudit: vi.fn(async () => undefined) }));

const { updateProfessional, getProfessional } = await import('@/services/professional/professional.service');

const doctor = {
  id: 1070n, email: 'g@contoh.id', firstName: 'Gisella', lastName: 'Tani', displayName: 'Gisella',
  registeredAt: new Date('2026-12-14T00:00:00Z'), description: 'Bio', timezone: null,
  professionalType: 'PSIKOLOG_KLINIS', registrationNumber: null, status: 'ACTIVE',
  mobileNumber: '+62 811', gender: null, dateOfBirth: null, address: null, city: null, country: null,
  postalCode: null, googleMapUrl: null, qualificationItems: [], qualifications: [], specialties: ['Psikolog'],
  specialtyItems: [{ id: 27, label: 'Psikolog' }], yearsOfExperience: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  findDoctorById.mockResolvedValue(doctor);
  updateDoctor.mockResolvedValue({ id: 1070 });
  findDoctorPhotoUrl.mockResolvedValue('https://wp.test/u/f.jpg');
  listClinicNames.mockResolvedValue([{ id: 46, name: 'Klinik Sehat' }]);
  listSpecializations.mockResolvedValue([
    { id: 27n, label: 'Psikolog', isActive: true },
    { id: 30n, label: 'Psikoterapis', isActive: true },
  ]);
});

describe('updateProfessional — profile fields', () => {
  it('forwards specialtyIds (deduplicated) and trimmed contactNumber, self-edit allowed', async () => {
    await updateProfessional(1070, { specialtyIds: [30, 27, 30], contactNumber: ' +62 812-3456-7890 ', biography: 'Baris 1\n\nBaris 2' }, 'actor', true);
    expect(updateDoctor).toHaveBeenCalledWith(1070, {
      description: 'Baris 1\n\nBaris 2',
      contactNumber: '+62 812-3456-7890',
      specialtyIds: [30, 27],
    });
  });

  it('empty contactNumber clears it', async () => {
    await updateProfessional(1070, { contactNumber: '' }, 'actor', true);
    expect(updateDoctor).toHaveBeenCalledWith(1070, { contactNumber: '' });
  });

  it.each([['abc'], ['123'], ['+62 812 3456 7890 1234 5'], ['08x2']])('rejects contactNumber %j', async (bad) => {
    await expect(updateProfessional(1070, { contactNumber: bad }, 'actor', true)).rejects.toMatchObject({
      _tag: 'validation', errors: { contactNumber: [expect.any(String)] },
    });
    expect(updateDoctor).not.toHaveBeenCalled();
  });

  it('rejects an unknown or inactive specialty id without writing', async () => {
    await expect(updateProfessional(1070, { specialtyIds: [27, 99] }, 'actor', true)).rejects.toMatchObject({
      _tag: 'validation', errors: { specialtyIds: [expect.stringContaining('99')] },
    });
    expect(updateDoctor).not.toHaveBeenCalled();
  });

  it('rejects more than 20 specialties and non-integers', async () => {
    await expect(updateProfessional(1070, { specialtyIds: Array.from({ length: 21 }, (_, i) => i + 1) }, 'a', true))
      .rejects.toMatchObject({ _tag: 'validation' });
    await expect(updateProfessional(1070, { specialtyIds: ['x'] }, 'a', true)).rejects.toMatchObject({ _tag: 'validation' });
  });

  it('[] clears specialties', async () => {
    await updateProfessional(1070, { specialtyIds: [] }, 'actor', true);
    expect(updateDoctor).toHaveBeenCalledWith(1070, { specialtyIds: [] });
  });

  it('rejects a biography over 2000 characters', async () => {
    await expect(updateProfessional(1070, { biography: 'x'.repeat(2001) }, 'actor', true)).rejects.toMatchObject({
      _tag: 'validation', errors: { biography: [expect.any(String)] },
    });
  });

  it('still refuses non-profile fields on self-edit', async () => {
    await expect(updateProfessional(1070, { email: 'x@y.z' }, 'actor', true)).rejects.toMatchObject({ _tag: 'forbidden' });
  });
});

describe('getProfessional', () => {
  it('adds photoUrl and specialtyItems', async () => {
    const p = await getProfessional(1070);
    expect(p).toMatchObject({ photoUrl: 'https://wp.test/u/f.jpg', specialtyItems: [{ id: 27, label: 'Psikolog' }], clinicIds: [46], clinics: [{ id: 46, name: 'Klinik Sehat' }] });
    expect('signature' in p!).toBe(false);
  });
});
