/**
 * SIP/SIK (registrationNumber) is optional.
 *
 * Not every professional has a number when their account is made; it is added later.
 * Create without one must reach the plugin without the key, and update must be able to
 * add, change or clear it. A non-blank value is still format-checked and unique.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const createDoctor = vi.fn();
const updateDoctor = vi.fn();
const findDoctorById = vi.fn();
const findDoctorByRegistrationNumber = vi.fn();

vi.mock('@/repositories/wp/doctors.write', () => ({ createDoctor, updateDoctor }));
vi.mock('@/repositories/wp/doctors.repo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repositories/wp/doctors.repo')>()),
  findDoctorById,
  findDoctorByRegistrationNumber,
}));
vi.mock('@/repositories/wp/clinics.repo', () => ({ listClinicNames: vi.fn(async () => []) }));
vi.mock('@/lib/db', () => ({ prisma: { $queryRawUnsafe: vi.fn(async () => []) } }));
vi.mock('@/lib/audit', () => ({
  professionalAudit: vi.fn(async () => undefined),
  statusChangeAudit: vi.fn(async () => undefined),
}));

const { createProfessional, updateProfessional } = await import(
  '@/services/professional/professional.service'
);
const { createProfessionalInputSchema } = await import('@/services/professional/validation');

const base = {
  fullName: 'Gisella Tani Pratiwi, M.Psi., Psikolog',
  email: 'gisella@contoh.id',
  professionalType: 'PSIKOLOG_KLINIS' as const,
  clinicId: 46,
};

const doctorRow = {
  id: 1070n,
  email: 'gisella@contoh.id',
  firstName: 'Gisella',
  lastName: 'Tani Pratiwi',
  displayName: 'Gisella Tani Pratiwi',
  registrationNumber: null,
  professionalType: 'PSIKOLOG_KLINIS',
  status: 'ACTIVE',
};

beforeEach(() => {
  vi.clearAllMocks();
  createDoctor.mockResolvedValue({ id: 1070, professionalType: 'PSIKOLOG_KLINIS', status: 'PENDING_ACTIVATION' });
  updateDoctor.mockResolvedValue({ id: 1070 });
  findDoctorById.mockResolvedValue(doctorRow);
  findDoctorByRegistrationNumber.mockResolvedValue(null);
});

describe('create schema', () => {
  it.each([
    ['absent', {}],
    ['empty', { registrationNumber: '' }],
    ['blank', { registrationNumber: '   ' }],
    ['null', { registrationNumber: null }],
  ])('accepts a %s registration number as none', (_label, extra) => {
    const r = createProfessionalInputSchema.safeParse({ ...base, ...extra });
    expect(r.success).toBe(true);
    expect(r.success && r.data.registrationNumber).toBeUndefined();
  });

  it('still rejects a malformed one', () => {
    const r = createProfessionalInputSchema.safeParse({ ...base, registrationNumber: 'BELUM-ADA' });
    expect(r.success).toBe(false);
  });
});

describe('createProfessional', () => {
  it('creates without SIP/SIK and does not send the key to the plugin', async () => {
    await expect(createProfessional({ ...base, registrationNumber: '' } as never, 'actor')).resolves.toEqual({ id: 1070 });
    expect(findDoctorByRegistrationNumber).not.toHaveBeenCalled();
    expect(createDoctor).toHaveBeenCalledOnce();
    expect(createDoctor.mock.calls[0][0].registrationNumber).toBeUndefined();
  });

  it('checks uniqueness and forwards it when given', async () => {
    await createProfessional({ ...base, registrationNumber: 'PSI-12345-2024' } as never, 'actor');
    expect(findDoctorByRegistrationNumber).toHaveBeenCalledWith('PSI-12345-2024');
    expect(createDoctor.mock.calls[0][0].registrationNumber).toBe('PSI-12345-2024');
  });

  it('refuses a number another professional holds', async () => {
    findDoctorByRegistrationNumber.mockResolvedValue({ id: 5n });
    await expect(
      createProfessional({ ...base, registrationNumber: 'PSI-12345-2024' } as never, 'actor'),
    ).rejects.toMatchObject({ _tag: 'validation', errors: { registrationNumber: [expect.any(String)] } });
    expect(createDoctor).not.toHaveBeenCalled();
  });
});

describe('updateProfessional', () => {
  it.each([[''], [null]])('clears it with %j (sends "" to the plugin)', async (value) => {
    await updateProfessional(1070, { registrationNumber: value }, 'actor');
    expect(findDoctorByRegistrationNumber).not.toHaveBeenCalled();
    expect(updateDoctor).toHaveBeenCalledWith(1070, { registrationNumber: '' });
  });

  it('adds one later', async () => {
    await updateProfessional(1070, { registrationNumber: 'PSI-77777-2026' }, 'actor');
    expect(findDoctorByRegistrationNumber).toHaveBeenCalledWith('PSI-77777-2026');
    expect(updateDoctor).toHaveBeenCalledWith(1070, { registrationNumber: 'PSI-77777-2026' });
  });

  it('rejects a malformed one without writing', async () => {
    await expect(updateProfessional(1070, { registrationNumber: 'TMP' }, 'actor')).rejects.toMatchObject({
      _tag: 'validation',
      errors: { registrationNumber: [expect.any(String)] },
    });
    expect(updateDoctor).not.toHaveBeenCalled();
  });

  it('leaves it alone when absent', async () => {
    await updateProfessional(1070, { fullName: 'Gisella Pratiwi' }, 'actor');
    expect(updateDoctor.mock.calls[0][1]).not.toHaveProperty('registrationNumber');
  });
});
