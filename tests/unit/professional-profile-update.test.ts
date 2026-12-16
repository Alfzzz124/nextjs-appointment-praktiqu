import { beforeEach, describe, expect, it, vi } from 'vitest';

const updateDoctor = vi.fn();
const findDoctorById = vi.fn();
const findDoctorSignature = vi.fn();
const listSpecializations = vi.fn();
const findDoctorPhotoUrl = vi.fn();
const listClinicNames = vi.fn();
const queryRawUnsafe = vi.fn();

vi.mock('@/repositories/wp/doctors.write', () => ({ createDoctor: vi.fn(), updateDoctor }));
vi.mock('@/repositories/wp/doctors.repo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repositories/wp/doctors.repo')>()),
  findDoctorById,
  findDoctorSignature,
  listDoctorClinicIds: vi.fn(async () => [46n]),
}));
vi.mock('@/repositories/wp/static-data.repo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repositories/wp/static-data.repo')>()),
  listSpecializations,
}));
vi.mock('@/repositories/wp/doctor-photos.repo', () => ({ findDoctorPhotoUrl, findDoctorPhotoUrls: vi.fn() }));
vi.mock('@/repositories/wp/clinics.repo', () => ({ listClinicNames }));
vi.mock('@/lib/db', () => ({ prisma: { $queryRawUnsafe: queryRawUnsafe } }));
vi.mock('@/lib/audit', () => ({ professionalAudit: vi.fn(async () => undefined), statusChangeAudit: vi.fn(async () => undefined) }));

const { updateProfessional, getProfessional } = await import('@/services/professional/professional.service');

const PNG = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString('base64');

const doctor = {
  id: 1070n, email: 'g@contoh.id', firstName: 'Gisella', lastName: 'Tani', displayName: 'Gisella',
  registeredAt: new Date('2026-12-14T00:00:00Z'), description: 'Bio', timezone: null,
  professionalType: 'PSIKOLOG_KLINIS', registrationNumber: null, status: 'ACTIVE',
  mobileNumber: '+62 811', gender: null, dateOfBirth: null, address: null, city: null, country: null,
  postalCode: null, googleMapUrl: null, qualifications: [], qualificationItems: [], specialties: ['Psikolog'],
  specialtyItems: [{ id: 27, label: 'Psikolog' }], yearsOfExperience: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  findDoctorById.mockResolvedValue(doctor);
  findDoctorSignature.mockResolvedValue(PNG);
  updateDoctor.mockResolvedValue({ id: 1070 });
  findDoctorPhotoUrl.mockResolvedValue('https://wp.test/u/f.jpg');
  queryRawUnsafe.mockResolvedValue([]);
  listSpecializations.mockResolvedValue([
    { id: 27n, label: 'Psikolog', isActive: true },
    { id: 30n, label: 'Psikoterapis', isActive: true },
  ]);
  listClinicNames.mockResolvedValue([
    { id: 46, name: 'Klinik Sehat Jiwa' },
    { id: 47, name: 'Gisella Tani' }, // already this professional's own slug
    { id: 48, name: 'Gisella Pratiwi' },
  ]);
});

describe('updateProfessional — profile fields', () => {
  it('forwards specialtyIds (deduplicated), a trimmed contactNumber and the biography, self-edit allowed', async () => {
    await updateProfessional(1070, { specialtyIds: [30, 27, 30], contactNumber: ' +62 81234567890 ', biography: 'Baris 1\n\nBaris 2' }, 'actor', true);
    expect(updateDoctor).toHaveBeenCalledWith(1070, {
      description: 'Baris 1\n\nBaris 2',
      contactNumber: '+62 81234567890',
      specialtyIds: [30, 27],
    });
  });

  it('empty contactNumber clears it', async () => {
    await updateProfessional(1070, { contactNumber: '' }, 'actor', true);
    expect(updateDoctor).toHaveBeenCalledWith(1070, { contactNumber: '' });
  });

  it.each([
    ['081514736123', '+62 81514736123'],
    ['+62 812-3456-7890', '+62 81234567890'],
    ['62812345678', '+62 812345678'],
    ['+62812345678', '+62 812345678'],
    ['(0812) 3456.7890', '+62 81234567890'],
    ['+60 123456789', '+60 123456789'],
    ['+62 0812 3456 7890', '+62 81234567890'],
    ['+62 081234567890', '+62 81234567890'],
  ])('normalises the legacy contactNumber %j to %j', async (legacy, stored) => {
    await updateProfessional(1070, { contactNumber: legacy }, 'actor', true);
    expect(updateDoctor).toHaveBeenCalledWith(1070, { contactNumber: stored });
  });

  it.each([['abc'], ['123'], ['+0 8151473612'], ['08x2']])('rejects contactNumber %j', async (bad) => {
    await expect(updateProfessional(1070, { contactNumber: bad }, 'actor', true)).rejects.toMatchObject({
      _tag: 'validation', errors: { contactNumber: [expect.any(String)] },
    });
    expect(updateDoctor).not.toHaveBeenCalled();
  });

  it('forwards every KiviCare field a professional may edit on their own profile', async () => {
    await updateProfessional(1070, {
      firstName: ' Gisella ', lastName: 'Tani Pratiwi', gender: 'female', dateOfBirth: '1990-05-01',
      yearsOfExperience: 10, address: 'Jl. Merdeka 1', city: 'Bandung', country: 'Indonesia', postalCode: '40111',
      googleMapUrl: 'https://maps.app.goo.gl/x', timezone: 'Asia/Jakarta', signature: PNG,
      qualifications: [{ degree: 'S2 Profesi', university: 'UI', year: '2006', file: '' }],
    }, 'actor', true);
    expect(updateDoctor).toHaveBeenCalledWith(1070, {
      firstName: 'Gisella', lastName: 'Tani Pratiwi', gender: 'female', dateOfBirth: '1990-05-01',
      yearsOfExperience: '10', address: 'Jl. Merdeka 1', city: 'Bandung', country: 'Indonesia', postalCode: '40111',
      googleMapUrl: 'https://maps.app.goo.gl/x', timezone: 'Asia/Jakarta', signature: PNG,
      qualifications: [{ degree: 'S2 Profesi', university: 'UI', year: '2006', file: '' }],
    });
  });

  it('a stored row with a file round-trips with the file intact', async () => {
    const row = { degree: 'S2 Profesi', university: 'UI', year: '2010-2014', file: '4567' };
    await updateProfessional(1070, { qualifications: [row] }, 'actor', true);
    expect(updateDoctor).toHaveBeenCalledWith(1070, { qualifications: [row] });
  });

  it('accepts a university-only row; degree and file default to empty', async () => {
    await updateProfessional(1070, { qualifications: [{ university: ' UI ' }] }, 'actor', true);
    expect(updateDoctor).toHaveBeenCalledWith(1070, { qualifications: [{ degree: '', university: 'UI', year: '', file: '' }] });
  });

  it.each([['2010-2014'], ['2010'], [''], ['x'.repeat(20)]])('accepts the year %j', async (year) => {
    await updateProfessional(1070, { qualifications: [{ degree: 'S1', year }] }, 'actor', true);
    expect(updateDoctor).toHaveBeenCalledWith(1070, { qualifications: [{ degree: 'S1', university: '', year, file: '' }] });
  });

  it.each([
    ['year 1800', [{ degree: 'S1', year: '1800' }]],
    ['year next-next year', [{ degree: 'S1', year: '2999' }]],
    ['year over 20 chars', [{ degree: 'S1', year: 'x'.repeat(21) }]],
    ['no degree and no university', [{ degree: ' ', university: '', year: '2010' }]],
    ['degree over 120', [{ degree: 'x'.repeat(121) }]],
    ['university over 160', [{ university: 'x'.repeat(161) }]],
    ['file over 500', [{ degree: 'S1', file: 'x'.repeat(501) }]],
    ['numeric year', [{ degree: 'S1', year: 2010 }]],
    ['more than 10 rows', Array.from({ length: 11 }, () => ({ degree: 'S1' }))],
  ])('rejects %s', async (_label, qualifications) => {
    await expect(updateProfessional(1070, { qualifications }, 'actor', true)).rejects.toMatchObject({ _tag: 'validation' });
    expect(updateDoctor).not.toHaveBeenCalled();
  });

  it('clears with empty values', async () => {
    await updateProfessional(1070, { dateOfBirth: '', yearsOfExperience: null, googleMapUrl: '', timezone: '', signature: '', qualifications: [] }, 'actor', true);
    expect(updateDoctor).toHaveBeenCalledWith(1070, { dateOfBirth: '', yearsOfExperience: '', googleMapUrl: '', timezone: '', signature: '', qualifications: [] });
  });

  it.each(['email', 'clinicId', 'status', 'registrationNumber', 'professionalType', 'fullName'])('self-edit refuses %s', async (field) => {
    await expect(updateProfessional(1070, { [field]: 'x' }, 'actor', true)).rejects.toMatchObject({ _tag: 'forbidden' });
    expect(updateDoctor).not.toHaveBeenCalled();
  });

  it('collects every field error in one answer', async () => {
    await expect(updateProfessional(1070, { biography: 'x'.repeat(2001), gender: 'pria', googleMapUrl: 'http://a', specialtyIds: [99] }, 'actor', true))
      .rejects.toMatchObject({
        _tag: 'validation',
        errors: {
          biography: [expect.any(String)],
          gender: [expect.any(String)],
          googleMapUrl: [expect.any(String)],
          specialtyIds: [expect.stringContaining('99')],
        },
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

  it.each(['Asia/Kolkata', 'UTC', 'Asia/Jakarta'])('accepts the IANA zone %s', async (tz) => {
    await updateProfessional(1070, { timezone: tz }, 'a', true);
    expect(updateDoctor).toHaveBeenCalledWith(1070, { timezone: tz });
  });

  it('rejects Mars/Base', async () => {
    await expect(updateProfessional(1070, { timezone: 'Mars/Base' }, 'a', true)).rejects.toMatchObject({ errors: { timezone: [expect.any(String)] } });
  });

  it('rejects an unknown timezone but keeps the stored one', async () => {
    await expect(updateProfessional(1070, { timezone: 'Mars/Olympus' }, 'a', true)).rejects.toMatchObject({ errors: { timezone: [expect.any(String)] } });
    findDoctorById.mockResolvedValue({ ...doctor, timezone: 'Legacy/Zone' });
    await updateProfessional(1070, { timezone: 'Legacy/Zone' }, 'a', true);
    expect(updateDoctor).toHaveBeenCalledWith(1070, { timezone: 'Legacy/Zone' });
  });
});

describe('updateProfessional — email (super admin)', () => {
  it('trims and forwards a valid, unused email', async () => {
    await updateProfessional(1070, { email: ' baru@contoh.id ' }, 'super');
    expect(updateDoctor).toHaveBeenCalledWith(1070, { email: 'baru@contoh.id' });
  });

  it('rejects a malformed email', async () => {
    await expect(updateProfessional(1070, { email: 'bukan-email' }, 'super')).rejects.toMatchObject({
      _tag: 'validation', errors: { email: [expect.any(String)] },
    });
  });

  it('rejects an email another user holds', async () => {
    queryRawUnsafe.mockResolvedValue([{ ID: 999 }]);
    await expect(updateProfessional(1070, { email: 'dipakai@contoh.id' }, 'super')).rejects.toMatchObject({
      _tag: 'validation', errors: { email: [expect.any(String)] },
    });
    expect(updateDoctor).not.toHaveBeenCalled();
  });
});

describe('updateProfessional — a rename must not take a clinic link', () => {
  it("refuses a name whose slug is a clinic's", async () => {
    await expect(updateProfessional(1070, { firstName: 'Klinik', lastName: 'Sehat Jiwa' }, 'a', true)).rejects.toMatchObject({
      _tag: 'validation', errors: { firstName: [expect.stringContaining('Klinik Sehat Jiwa')] },
    });
    expect(updateDoctor).not.toHaveBeenCalled();
  });

  it('compares slugs, not spelling', async () => {
    await expect(updateProfessional(1070, { firstName: 'KLINIK', lastName: 'sehat-jiwa!' }, 'a', true)).rejects.toMatchObject({ _tag: 'validation' });
  });

  it('catches a clash made by the last name alone', async () => {
    await expect(updateProfessional(1070, { lastName: 'Pratiwi' }, 'a', true)).rejects.toMatchObject({
      errors: { firstName: [expect.stringContaining('Gisella Pratiwi')] },
    });
  });

  it('lets an unchanged name through even when it already matches a clinic', async () => {
    await updateProfessional(1070, { firstName: 'Gisella', lastName: 'Tani', city: 'Bandung' }, 'a', true);
    expect(updateDoctor).toHaveBeenCalledWith(1070, { firstName: 'Gisella', lastName: 'Tani', city: 'Bandung' });
  });

  it('does not refuse another professional\'s slug (the lowest id keeps the link)', async () => {
    await updateProfessional(1070, { firstName: 'Dinni', lastName: 'Khaerani' }, 'a', true);
    expect(updateDoctor).toHaveBeenCalled();
  });

  it('does not read clinics when no name is sent', async () => {
    await updateProfessional(1070, { city: 'Bandung' }, 'a', true);
    expect(listClinicNames).not.toHaveBeenCalled();
  });
});

describe('updateProfessional — fullName is checked like first/last name', () => {
  it("refuses a fullName whose slug is a clinic's", async () => {
    await expect(updateProfessional(1070, { fullName: 'Klinik Sehat Jiwa' }, 'super')).rejects.toMatchObject({
      _tag: 'validation', errors: { firstName: [expect.stringContaining('Klinik Sehat Jiwa')] },
    });
    expect(updateDoctor).not.toHaveBeenCalled();
  });

  it('applies the 60/120 length rules to the parts', async () => {
    await expect(updateProfessional(1070, { fullName: 'x'.repeat(61) }, 'super')).rejects.toMatchObject({ errors: { fullName: [expect.any(String)] } });
    await expect(updateProfessional(1070, { fullName: 'Ana ' + 'y'.repeat(121) }, 'super')).rejects.toMatchObject({ errors: { fullName: [expect.any(String)] } });
    expect(updateDoctor).not.toHaveBeenCalled();
  });

  it('still renames with an ordinary fullName', async () => {
    await updateProfessional(1070, { fullName: 'Dinni Khaerani Putri' }, 'super');
    expect(updateDoctor).toHaveBeenCalledWith(1070, { firstName: 'Dinni', lastName: 'Khaerani Putri' });
  });
});

describe('getProfessional', () => {
  it('adds photoUrl, specialtyItems, the profile fields and clinic names', async () => {
    const p = await getProfessional(1070);
    expect(p).toMatchObject({
      photoUrl: 'https://wp.test/u/f.jpg', specialtyItems: [{ id: 27, label: 'Psikolog' }], clinicIds: [46],
      clinics: [{ id: 46, name: 'Klinik Sehat Jiwa' }], firstName: 'Gisella', lastName: 'Tani', googleMapUrl: null, qualificationItems: [],
    });
  });

  it('omits the signature unless asked', async () => {
    expect('signature' in (await getProfessional(1070))!).toBe(false);
    expect(findDoctorSignature).not.toHaveBeenCalled();
    expect((await getProfessional(1070, { withSignature: true }))!.signature).toBe(PNG);
  });
});
