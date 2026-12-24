/** Kirim pengingat masa berlaku (spec 2026-12-18 §3): tidak pernah melempar, tidak menandai apa pun. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { scheduleTokenFor } from '@/lib/public/package-token';

const email = vi.hoisted(() => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/email', () => email);
const store = vi.hoisted(() => ({ findWpUserContact: vi.fn() }));
vi.mock('@/services/approval/store', async (orig) => ({ ...(await orig<typeof import('@/services/approval/store')>()), ...store }));
const doctors = vi.hoisted(() => ({ findDoctorById: vi.fn() }));
vi.mock('@/repositories/wp/doctors.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/doctors.repo')>()), ...doctors }));
const bahasa = vi.hoisted(() => ({ findPatientLanguage: vi.fn() }));
vi.mock('@/repositories/wp/patient-language.repo', () => bahasa);
const log = vi.hoisted(() => ({ logging: { warn: vi.fn(), error: vi.fn(), audit: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import { deliverPackageReminder } from '@/services/packages/reminders';

const PUR = 'clpembelian000000000000001';
const purchase = {
  id: PUR, patientId: 522n, doctorId: 34n, packageName: 'Paket Terapi 4 Sesi', expiresAt: new Date('2027-03-01T16:59:59.999Z'),
  items: [{ quantity: 4, sessions: [{ status: 'consumed' }, { status: 'returned' }] }],
} as never;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.APP_PUBLIC_URL = 'https://appointment.praktiqu.test';
  store.findWpUserContact.mockResolvedValue({ email: 'ada@contoh.test', name: 'Ada' });
  doctors.findDoctorById.mockResolvedValue({ id: 34n, firstName: 'Dianda', lastName: null, displayName: 'dianda', timezone: 'Asia/Jakarta' });
  bahasa.findPatientLanguage.mockResolvedValue('id');
  email.sendEmail.mockResolvedValue({ ok: true });
});

describe('deliverPackageReminder', () => {
  it('terkirim: tanggal berlaku waktu klinik, sisa kuota, dan tautan yang sama dengan email konfirmasi', async () => {
    expect(await deliverPackageReminder(purchase)).toBe('sent');
    const sent = email.sendEmail.mock.calls[0][0];
    expect(sent).toMatchObject({ to: 'ada@contoh.test', template: 'package_reminder' });
    expect(sent.text).toContain('sisa 3 sesi');
    expect(sent.text).toContain('2027');
    expect(sent.text).toContain(`https://appointment.praktiqu.test/paket/${scheduleTokenFor(PUR)}`);
  });

  it('klien tanpa email: no_email; pengirim menolak atau melempar: failed', async () => {
    store.findWpUserContact.mockResolvedValueOnce(null);
    expect(await deliverPackageReminder(purchase)).toBe('no_email');
    email.sendEmail.mockResolvedValueOnce({ ok: false });
    expect(await deliverPackageReminder(purchase)).toBe('failed');
    email.sendEmail.mockRejectedValueOnce(new Error('resend down'));
    expect(await deliverPackageReminder(purchase)).toBe('failed');
  });
});
