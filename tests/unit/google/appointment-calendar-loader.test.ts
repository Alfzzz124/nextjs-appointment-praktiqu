/**
 * Which name goes into the psychologist's calendar event.
 *
 * Found in production 2026-12-14: booking 3436 was made as "Klien Uji Maintenance",
 * but the event read "… — whiteenjel277". The loader used wp_users.display_name,
 * which for a returning or adopted WooCommerce customer is the email's local part.
 * An event title is seen by the psychologist (and by the client, who is invited),
 * so an address — or half of one — must never be the name in it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type UserRow = { id: bigint; displayName: string; userEmail: string };
type MetaRow = { userId: bigint; metaKey: string | null; metaValue: string | null };

const users: UserRow[] = [];
const meta: MetaRow[] = [];

const kcUserFindMany = vi.fn(async (args: { where: { id: { in: bigint[] } } }) =>
  users.filter((u) => args.where.id.in.includes(u.id)),
);
const kcUserMetaFindMany = vi.fn(
  async (args: { where: { userId: { in: bigint[] }; metaKey: { in: string[] } } }) =>
    meta.filter(
      (m) => args.where.userId.in.includes(m.userId) && args.where.metaKey.in.includes(m.metaKey ?? ''),
    ),
);

vi.mock('@/lib/prisma', () => ({
  prisma: {
    kcService: { findMany: vi.fn(async () => [{ id: 7n, name: 'Konseling Online' }]) },
    kcClinic: { findMany: vi.fn(async () => [{ id: 1n, name: 'Klinik A' }]) },
    kcUser: { findMany: (args: never) => kcUserFindMany(args) },
    kcUserMeta: { findMany: (args: never) => kcUserMetaFindMany(args) },
    kcServiceDoctorMapping: { findMany: vi.fn(async () => []) },
  },
}));

const PATIENT = 501n;
const DOCTOR = 29n;

vi.mock('@/repositories/wp/appointments.repo', () => ({
  findAppointmentsByIds: vi.fn(async () => [
    {
      id: 3436n,
      clinicId: 1n,
      doctorId: DOCTOR,
      patientId: PATIENT,
      startDate: '2026-12-15',
      startTime: '10:00:00',
      endTime: '11:00:00',
      visitType: '7',
      status: 1,
    },
  ]),
}));

import { loadAppointmentsForCalendar } from '@/services/integrations/appointment-calendar-loader';

function patient(displayName: string, userEmail = 'whiteenjel277@gmail.com') {
  users.push({ id: PATIENT, displayName, userEmail });
}

function patientMeta(values: Record<string, string>) {
  for (const [metaKey, metaValue] of Object.entries(values)) {
    meta.push({ userId: PATIENT, metaKey, metaValue });
  }
}

async function clientName(): Promise<string> {
  const out = await loadAppointmentsForCalendar([3436]);
  const appt = out.get(3436);
  if (!appt) throw new Error('appointment not loaded');
  return appt.clientName;
}

beforeEach(() => {
  users.length = 0;
  meta.length = 0;
  users.push({ id: DOCTOR, displayName: 'Dr Psikolog', userEmail: 'psikolog@praktiqu.com' });
  kcUserFindMany.mockClear();
  kcUserMetaFindMany.mockClear();
});

describe('loadAppointmentsForCalendar — client name', () => {
  it('uses the KiviCare first and last name over display_name (the 3436 case)', async () => {
    patient('whiteenjel277');
    patientMeta({ first_name: 'Klien', last_name: 'Uji Maintenance' });

    expect(await clientName()).toBe('Klien Uji Maintenance');
  });

  it('uses the first name alone when there is no last name', async () => {
    patient('whiteenjel277');
    patientMeta({ first_name: 'Anjeli', last_name: '' });

    expect(await clientName()).toBe('Anjeli');
  });

  it('falls back to the WooCommerce billing name the client typed at checkout', async () => {
    patient('whiteenjel277');
    patientMeta({ first_name: '', billing_first_name: 'Anjeli', billing_last_name: 'Putri' });

    expect(await clientName()).toBe('Anjeli Putri');
  });

  it('uses display_name when it is a real name and no meta name exists', async () => {
    patient('Anjeli Putri');

    expect(await clientName()).toBe('Anjeli Putri');
  });

  it('never uses a display_name that is the email local part', async () => {
    patient('whiteenjel277');

    expect(await clientName()).toBe('Klien');
  });

  it('matches the local part case-insensitively and ignores a +tag', async () => {
    patient('WhiteEnjel277', 'whiteenjel277+uji@gmail.com');

    expect(await clientName()).toBe('Klien');
  });

  it('never uses a display_name that is a whole email address', async () => {
    patient('someone@else.com');

    expect(await clientName()).toBe('Klien');
  });

  it('skips a meta name that is email-shaped and keeps looking', async () => {
    patient('Anjeli Putri');
    patientMeta({ first_name: 'whiteenjel277@gmail.com', last_name: '' });

    expect(await clientName()).toBe('Anjeli Putri');
  });

  it('drops an email-shaped part but keeps the real one beside it', async () => {
    patient('whiteenjel277');
    patientMeta({ first_name: 'Anjeli', last_name: 'whiteenjel277' });

    expect(await clientName()).toBe('Anjeli');
  });

  it('collapses stray whitespace in the composed name', async () => {
    patient('whiteenjel277');
    patientMeta({ first_name: '  Anjeli ', last_name: ' Putri  ' });

    expect(await clientName()).toBe('Anjeli Putri');
  });

  it('says "Klien" when the patient row is missing entirely', async () => {
    expect(await clientName()).toBe('Klien');
  });

  it('asks wp_usermeta only for the patients, the name keys, and no date column', async () => {
    patient('whiteenjel277');

    await loadAppointmentsForCalendar([3436]);

    expect(kcUserMetaFindMany).toHaveBeenCalledTimes(1);
    const args = kcUserMetaFindMany.mock.calls[0][0] as unknown as {
      where: { userId: { in: bigint[] }; metaKey: { in: string[] } };
      select: Record<string, boolean>;
    };
    expect(args.where.userId.in).toEqual([PATIENT]);
    expect([...args.where.metaKey.in].sort()).toEqual(
      ['billing_first_name', 'billing_last_name', 'first_name', 'last_name'].sort(),
    );
    expect(args.select).toEqual({ userId: true, metaKey: true, metaValue: true });

    // wp_users.user_registered is a datetime; never select it here.
    const userArgs = kcUserFindMany.mock.calls[0][0] as unknown as { select: Record<string, boolean> };
    expect(userArgs.select).not.toHaveProperty('userRegistered');
  });

  it('keeps the client email for the invitation (only the title changes)', async () => {
    patient('whiteenjel277');
    patientMeta({ first_name: 'Klien', last_name: 'Uji Maintenance' });

    const appt = (await loadAppointmentsForCalendar([3436])).get(3436);
    expect(appt?.clientEmail).toBe('whiteenjel277@gmail.com');
    expect(appt?.professionalEmail).toBe('psikolog@praktiqu.com');
  });
});
