/**
 * A service type the user typed (`categoryName`) instead of picking (`categoryId`).
 *
 * The rules: an existing type the clinic may use with the same label is reused; a new one
 * is made for that clinic only, and only after every other check has passed.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const repo = vi.hoisted(() => ({ listClinicServices: vi.fn(), findMappingById: vi.fn(), listOptionRowsOf: vi.fn() }));
vi.mock('@/repositories/wp/services.repo', () => repo);

const write = vi.hoisted(() => ({
  findCatalogueByNameAndType: vi.fn(),
  createCatalogue: vi.fn(),
  createServiceWithMappings: vi.fn(),
  doctorsMappedToClinic: vi.fn(),
  findConflictingMapping: vi.fn(),
  saveServiceUpdate: vi.fn(),
  countBlockingAppointments: vi.fn(),
}));
vi.mock('@/repositories/wp/services.write', () => write);

const staticData = vi.hoisted(() => ({
  findServiceTypeForClinic: vi.fn(),
  findServiceTypeByLabelForClinic: vi.fn(),
  serviceTypeValueTaken: vi.fn(),
  createClinicServiceType: vi.fn(),
}));
vi.mock('@/repositories/wp/static-data.repo', () => staticData);

vi.mock('@/services/payments/clinic-payment.service', async () => {
  const { notInternational } = await import('@/services/payments/intl-pricing');
  return {
    resolveClinicPayment: vi.fn(async (id: number) => notInternational(id)),
    resolveClinicPaymentManyForDisplay: vi.fn(async () => new Map()),
  };
});

const logging = vi.hoisted(() => ({ audit: vi.fn() }));
vi.mock('@/lib/logging', () => logging);

import { createService, updateService, typeValueBase } from '@/services/service-catalog/service';
import type { ServiceScope } from '@/services/service-catalog/scope';

const input = {
  name: 'Konseling Individu',
  categoryName: 'Sesi Online Bahasa Indonesia (Klien Baru)',
  price: 250000,
  duration: 60,
  doctorIds: [8100001],
  telemedService: 'no' as const,
  status: 1 as const,
  isPublic: 1 as const,
};

const row = {
  id: 501n,
  serviceId: 101n,
  doctorId: 8100001n,
  clinicId: 3n,
  name: 'Konseling Individu',
  type: 'psychology_services',
  category: '{"id":7,"label":"Psychology Services","value":"psychology_services"}',
  charges: '250000',
  extra: null,
  durationMinutes: 60,
  telemedService: 'no',
  isPublic: true,
  isActive: true,
  nameAlias: null,
  optionOf: null,
  createdAt: new Date('2026-05-01T00:00:00Z'),
};
const clinicAdmin: ServiceScope = { clinicId: 3n, doctorId: null, empty: false };

beforeEach(() => {
  Object.values(write).forEach((f) => f.mockReset());
  Object.values(staticData).forEach((f) => f.mockReset());
  repo.findMappingById.mockReset();
  repo.listOptionRowsOf.mockReset();
  logging.audit.mockReset();

  write.doctorsMappedToClinic.mockResolvedValue([8100001n]);
  write.findConflictingMapping.mockResolvedValue(null);
  write.findCatalogueByNameAndType.mockResolvedValue(null);
  write.createServiceWithMappings.mockResolvedValue({ serviceId: 101n, mappingIds: [501n] });
  write.createCatalogue.mockResolvedValue(808n);
  write.saveServiceUpdate.mockResolvedValue(undefined);
  write.countBlockingAppointments.mockResolvedValue(0);
  repo.findMappingById.mockResolvedValue(row);
  repo.listOptionRowsOf.mockResolvedValue([]);

  staticData.findServiceTypeByLabelForClinic.mockResolvedValue(null);
  staticData.serviceTypeValueTaken.mockResolvedValue(false);
  staticData.createClinicServiceType.mockImplementation(async (i: { label: string; value: string; clinicId: bigint }) => ({
    id: 4321n,
    label: i.label,
    value: i.value,
    clinicId: i.clinicId,
  }));
});

describe('typeValueBase', () => {
  it('makes KiviCare-style snake case', () => {
    expect(typeValueBase('Sesi Online Bahasa Indonesia (Klien Baru)')).toBe('sesi_online_bahasa_indonesia_klien_baru');
    expect(typeValueBase('  Konseling – Pasangan  ')).toBe('konseling_pasangan');
    expect(typeValueBase('Psikoterapi Anak & Remaja')).toBe('psikoterapi_anak_remaja');
  });

  it('drops accents rather than the letters', () => {
    expect(typeValueBase('Séance café')).toBe('seance_cafe');
  });

  it('never returns an empty value', () => {
    expect(typeValueBase('心理咨询')).toBe('jenis_layanan');
    expect(typeValueBase('!!')).toBe('jenis_layanan');
  });
});

describe('createService with a typed service type', () => {
  it('makes a new type for this clinic only, and files the service under it', async () => {
    const result = await createService(input, 3, 'actor-1');

    expect(staticData.findServiceTypeByLabelForClinic).toHaveBeenCalledWith(
      'Sesi Online Bahasa Indonesia (Klien Baru)',
      3n,
    );
    expect(staticData.createClinicServiceType).toHaveBeenCalledWith({
      label: 'Sesi Online Bahasa Indonesia (Klien Baru)',
      value: 'sesi_online_bahasa_indonesia_klien_baru',
      clinicId: 3n,
      createdBy: 'actor-1',
    });
    const call = write.createServiceWithMappings.mock.calls[0][0];
    expect(call.catalogue).toMatchObject({
      type: 'sesi_online_bahasa_indonesia_klien_baru',
      category:
        '{"id":4321,"label":"Sesi Online Bahasa Indonesia (Klien Baru)","value":"sesi_online_bahasa_indonesia_klien_baru"}',
    });
    expect(result.category).toEqual({
      id: 4321,
      label: 'Sesi Online Bahasa Indonesia (Klien Baru)',
      value: 'sesi_online_bahasa_indonesia_klien_baru',
    });
    expect(logging.audit).toHaveBeenCalledWith(
      'service_type.created',
      expect.objectContaining({ resource: 'service_type', resourceId: '4321' }),
    );
  });

  it('reuses a type the clinic can already see when the label matches', async () => {
    staticData.findServiceTypeByLabelForClinic.mockResolvedValue({
      id: 7n,
      label: 'Konseling Online',
      value: 'konseling_online',
      clinicId: null,
    });

    const result = await createService({ ...input, categoryName: 'konseling online' }, 3, 'actor-1');

    expect(staticData.createClinicServiceType).not.toHaveBeenCalled();
    expect(result.category).toEqual({ id: 7, label: 'Konseling Online', value: 'konseling_online' });
    expect(write.createServiceWithMappings.mock.calls[0][0].catalogue.type).toBe('konseling_online');
  });

  it('gives the new type a value nobody uses, so catalogue rows are never shared with another clinic', async () => {
    staticData.serviceTypeValueTaken.mockImplementation(async (v: string) => v === 'konseling_online');

    await createService({ ...input, categoryName: 'Konseling Online' }, 3, 'actor-1');

    expect(staticData.createClinicServiceType).toHaveBeenCalledWith(
      expect.objectContaining({ value: 'konseling_online_k3' }),
    );
  });

  it('makes no type when the request is rejected for another reason', async () => {
    write.findConflictingMapping.mockResolvedValue({ mappingId: 400n, doctorId: 8100001n });

    await expect(createService(input, 3, 'actor-1')).rejects.toMatchObject({ _tag: 'conflict' });

    expect(staticData.createClinicServiceType).not.toHaveBeenCalled();
  });

  it('makes no type when a psychologist is not at the clinic', async () => {
    write.doctorsMappedToClinic.mockResolvedValue([]);

    await expect(createService(input, 3, 'actor-1')).rejects.toMatchObject({ _tag: 'bad_request' });

    expect(staticData.createClinicServiceType).not.toHaveBeenCalled();
  });
});

describe('createService with a picked service type', () => {
  it("refuses another clinic's own type as unknown", async () => {
    staticData.findServiceTypeForClinic.mockResolvedValue(null);

    await expect(createService({ ...input, categoryName: undefined, categoryId: 99 }, 3, 'actor-1')).rejects.toMatchObject({
      _tag: 'validation',
      errors: { categoryId: ['Unknown service category'] },
    });
    expect(staticData.findServiceTypeForClinic).toHaveBeenCalledWith(99n, 3n);
  });
});

describe('updateService with a typed service type', () => {
  const parentPatch = () => write.saveServiceUpdate.mock.calls[0][0].parent.patch;

  it('makes the new type for the service\'s own clinic and repoints the service to it', async () => {
    await updateService(501, { categoryName: 'Sesi Keluarga' }, clinicAdmin, 'actor-1');

    expect(staticData.createClinicServiceType).toHaveBeenCalledWith({
      label: 'Sesi Keluarga',
      value: 'sesi_keluarga',
      clinicId: 3n,
      createdBy: 'actor-1',
    });
    expect(write.createCatalogue).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Konseling Individu',
        type: 'sesi_keluarga',
        category: '{"id":4321,"label":"Sesi Keluarga","value":"sesi_keluarga"}',
      }),
    );
    expect(parentPatch()).toEqual({ serviceId: 808n });
  });

  it('changes nothing when the typed label is the current type', async () => {
    staticData.findServiceTypeByLabelForClinic.mockResolvedValue({
      id: 7n,
      label: 'Psychology Services',
      value: 'psychology_services',
      clinicId: null,
    });

    await updateService(501, { categoryName: 'psychology services' }, clinicAdmin, 'actor-1');

    expect(staticData.createClinicServiceType).not.toHaveBeenCalled();
    expect(write.createCatalogue).not.toHaveBeenCalled();
    expect(parentPatch()).toEqual({});
  });

  it('makes no type when a rename in the same request collides', async () => {
    write.findConflictingMapping.mockResolvedValue({ mappingId: 400n, doctorId: 8100001n });

    await expect(
      updateService(501, { name: 'Terapi', categoryName: 'Sesi Keluarga' }, clinicAdmin, 'actor-1'),
    ).rejects.toMatchObject({ _tag: 'conflict' });

    expect(staticData.createClinicServiceType).not.toHaveBeenCalled();
  });
});
