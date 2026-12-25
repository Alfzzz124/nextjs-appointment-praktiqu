/**
 * Dua puluh kejadian (spec 2026-12-24-notifikasi-push §6): apa yang dibaca tiap peran, ke mana
 * ketukannya, dan kapan diam.
 *
 * Pemilihan penerima dan pengirimannya diuji di berkasnya sendiri. Di sini penerima selalu satu
 * psikolog, satu admin, dan satu resepsionis, sejauh perannya diminta.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_STATUS, type SessionRow } from '@/repositories/wp/sessions.repo';

const CFG = { publicKey: 'pub', privateKey: 'priv', subject: 'https://contoh.test' };
const vapid = vi.hoisted(() => ({ pushConfig: vi.fn() }));
vi.mock('@/services/push/vapid', () => vapid);
const recipients = vi.hoisted(() => ({ findRecipients: vi.fn() }));
vi.mock('@/services/push/recipients', () => recipients);
const send = vi.hoisted(() => ({ deliver: vi.fn() }));
vi.mock('@/services/push/send', () => send);
const sessions = vi.hoisted(() => ({ findSessionById: vi.fn(), listSessionsByIds: vi.fn() }));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()), ...sessions }));
const doctors = vi.hoisted(() => ({ findDoctorById: vi.fn() }));
vi.mock('@/repositories/wp/doctors.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/doctors.repo')>()), ...doctors }));
const approvals = vi.hoisted(() => ({ findApprovals: vi.fn() }));
vi.mock('@/services/approval/store', async (orig) => ({ ...(await orig<typeof import('@/services/approval/store')>()), ...approvals }));
const db = vi.hoisted(() => ({ prisma: { kcBill: { findUnique: vi.fn() }, kcPatientEncounter: { findUnique: vi.fn() } } }));
vi.mock('@/lib/db', () => db);
const log = vi.hoisted(() => ({ logging: { error: vi.fn(), warn: vi.fn(), activity: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import { verifyApprovalToken } from '@/lib/public/approval-token';
import type { PurchaseRow } from '@/repositories/package-purchases.repo';
import * as events from '@/services/push/events';

const NOW = new Date('2026-12-24T03:00:00Z');
const DAY = 86_400;
const WHEN = 'Jumat, 25 Des · 10:00 WIB'; // tepat 24 jam sesudah NOW

const row = (over: Partial<SessionRow> = {}): SessionRow => ({
  id: 901, clinicId: 4, professionalId: 34, clientId: 522, professionalName: 'Pamela Dewi', clientName: 'Klien Rahasia',
  clientEmail: 'rahasia@contoh.test', professionalEmail: 'pamela@contoh.test', slotDate: '2026-12-25', startTime: '10:00:00',
  endTime: '11:00:00', timezone: 'Asia/Jakarta', status: SESSION_STATUS.BOOKED, serviceIds: [3], description: 'keluhan rahasia',
  createdAt: NOW, ...over,
});
const past = (over: Partial<SessionRow> = {}) => row({ slotDate: '2026-12-23', ...over });

const quota = (appointmentId: number, status = 'scheduled') => ({ appointmentId: BigInt(appointmentId), status });
const purchase = (over: Record<string, unknown> = {}) =>
  ({
    id: 'cmj3paket0000abcd1234efgh', clinicId: 4n, doctorId: 34n, patientId: 522n, packageName: 'Paket Rahasia', price: 1_234_567,
    items: [{ serviceName: 'Layanan Rahasia', sessions: [quota(901), quota(902)] }, { serviceName: 'Layanan Rahasia', sessions: [quota(903, 'returned')] }],
    ...over,
  }) as unknown as PurchaseRow;

const STAFF = { role: 'CLINIC_ADMIN', wpUserId: 26 };
const CLIENT = { role: 'CLIENT' };
const PSIKOLOG = { role: 'PROFESSIONAL', wpUserId: 34 };

const PEOPLE = { PROFESSIONAL: 34, CLINIC_ADMIN: 26, RECEPTIONIST: 41 } as const;
type Role = keyof typeof PEOPLE;
let clinicName: string | null;

/** Yang diterima tiap peran: [judul, isi, tag, tujuan, TTL detik]. */
function received(): Partial<Record<Role, [string, string, string, string, number]>> {
  expect(send.deliver).toHaveBeenCalledTimes(1);
  const items = send.deliver.mock.calls[0][2] as { device: { role: Role }; message: Record<string, any> }[];
  return Object.fromEntries(items.map(({ device, message: m }) => [device.role, [m.title, m.body, m.tag, m.url, m.ttlSeconds]]));
}
const nothingSent = () => (send.deliver.mock.calls.length === 0 ? true : (send.deliver.mock.calls[0][2] as unknown[]).length === 0);
const actorPassed = () => recipients.findRecipients.mock.calls[0][2];
const buka = (query: string) => `/dashboard/notifikasi/buka?${query}`;
/** Untuk psikolog. Tandanya memilih portal masuknya di frontend, saat sesi loginnya sudah habis. */
const bukaPsikolog = (query: string) => buka(`${query}&untuk=psikolog`);

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  clinicName = null;
  vapid.pushConfig.mockReturnValue(CFG);
  recipients.findRecipients.mockImplementation(async (subjects: unknown[], roles: Role[]) =>
    roles.map((role) => ({ wpUserId: PEOPLE[role], role, subjects, clinicName, devices: [{ id: BigInt(PEOPLE[role]), role }] })),
  );
  send.deliver.mockResolvedValue(undefined);
  doctors.findDoctorById.mockResolvedValue({ firstName: 'Pamela', lastName: 'Dewi', displayName: 'pamela' });
  approvals.findApprovals.mockResolvedValue(new Map());
});
afterEach(() => {
  // Notifikasi terbaca di layar kunci. Berlaku untuk setiap kejadian di berkas ini.
  const items = send.deliver.mock.calls.flatMap((c) => c[2] as { message: object }[]);
  const everything = items.map((i) => Object.values(i.message).join('\n')).join('\n');
  expect(everything).not.toMatch(/rahasia|1234567|1\.234\.567/i);
  expect(everything).not.toMatch(/undefined|null|NaN|Invalid/);
  vi.useRealTimers();
});

describe('booking dan pembayaran', () => {
  it('1: lunas tanpa persetujuan', async () => {
    await events.pushPaidBooking(row(), { awaitingApproval: false, free: false });
    expect(received()).toEqual({
      PROFESSIONAL: ['Booking baru', WHEN, 'sesi-901', bukaPsikolog('ke=janji&id=901'), DAY],
      CLINIC_ADMIN: ['Pembayaran masuk', `${WHEN} · Pamela Dewi`, 'sesi-901', buka('ke=janji&id=901&klinik=4'), 3 * DAY],
      RECEPTIONIST: ['Pembayaran masuk', `${WHEN} · Pamela Dewi`, 'sesi-901', buka('ke=janji&id=901&klinik=4'), 3 * DAY],
    });
  });

  it('2: lunas dan menunggu persetujuan; psikolog dibawa ke halaman setujui yang sama dengan tautan email', async () => {
    await events.pushPaidBooking(row(), { awaitingApproval: true, free: false });
    const got = received();
    const [title, body, tag, url, ttl] = got.PROFESSIONAL!;
    expect([title, body, tag, ttl]).toEqual(['Perlu persetujuan Anda', WHEN, 'sesi-901', DAY]);
    const token = url.match(/^\/persetujuan\/t\/([^/?#]+)$/)![1];
    expect(verifyApprovalToken(token)).toEqual({ appointmentId: 901, doctorWpUserId: 34 });
    expect(got.CLINIC_ADMIN![1]).toBe(`${WHEN} · Pamela Dewi · menunggu persetujuan psikolog`);
    expect(got.RECEPTIONIST![1]).toBe(`${WHEN} · Pamela Dewi · menunggu persetujuan psikolog`);
  });

  it('layanan gratis: klinik membaca "Booking baru", bukan "Pembayaran masuk"', async () => {
    await events.pushPaidBooking(row(), { awaitingApproval: false, free: true });
    expect(received().CLINIC_ADMIN!.slice(0, 2)).toEqual(['Booking baru', `${WHEN} · Pamela Dewi`]);
  });

  it('lunas sesudah jam mulainya lewat: hanya klinik, karena uangnya tetap masuk', async () => {
    await events.pushPaidBooking(past(), { awaitingApproval: false, free: false });
    expect(Object.keys(received())).toEqual(['CLINIC_ADMIN', 'RECEPTIONIST']);
  });

  it.each([
    ['tanpa jam mulai', { slotDate: null, startTime: null }],
    ['zona waktu rusak', { timezone: 'Bukan/Zona' }],
  ])('%s: psikolog diam, klinik membaca kabarnya tanpa jam', async (_nama, over) => {
    await events.pushPaidBooking(row(over as Partial<SessionRow>), { awaitingApproval: false, free: false });
    expect(received()).toEqual({
      CLINIC_ADMIN: ['Pembayaran masuk', 'Pamela Dewi', 'sesi-901', buka('ke=janji&id=901&klinik=4'), 3 * DAY],
      RECEPTIONIST: ['Pembayaran masuk', 'Pamela Dewi', 'sesi-901', buka('ke=janji&id=901&klinik=4'), 3 * DAY],
    });
  });

  it('3: Janji Manual', async () => {
    sessions.findSessionById.mockResolvedValue(row({ status: SESSION_STATUS.PENDING }));
    await events.pushManualBooking(901, STAFF);
    expect(sessions.findSessionById).toHaveBeenCalledWith(901);
    expect(received()).toEqual({
      PROFESSIONAL: ['Booking baru', `${WHEN} · dibuat klinik, belum lunas`, 'sesi-901', bukaPsikolog('ke=janji&id=901'), DAY],
    });
    expect(actorPassed()).toBe(STAFF);
  });

  it.each([
    ['sudah lunas', row({ status: SESSION_STATUS.BOOKED })],
    ['sudah batal', row({ status: SESSION_STATUS.CANCELLED })],
    ['tidak ditemukan', null],
  ])('3: diam bila janjinya %s saat dibaca, karena "belum lunas" sudah tidak benar', async (_nama, found) => {
    sessions.findSessionById.mockResolvedValue(found);
    await events.pushManualBooking(901, STAFF);
    expect(nothingSent()).toBe(true);
  });

  it('4 dan 17: menunggu persetujuan tanpa kabar pembayaran', async () => {
    await events.pushApprovalRequested(row(), STAFF);
    const got = received();
    expect(Object.keys(got)).toEqual(['PROFESSIONAL']);
    expect(got.PROFESSIONAL!.slice(0, 3)).toEqual(['Perlu persetujuan Anda', WHEN, 'sesi-901']);
    expect(actorPassed()).toBe(STAFF);
  });

  it('5 dan 8: ditandai lunas, atau disetujui klinik', async () => {
    await events.pushConfirmed(row(), STAFF, 'paid');
    expect(received()).toEqual({ PROFESSIONAL: ['Janji terjadwal', `${WHEN} · sudah lunas`, 'sesi-901', bukaPsikolog('ke=janji&id=901'), DAY] });
    send.deliver.mockClear();
    await events.pushConfirmed(row(), STAFF, 'approved');
    expect(received().PROFESSIONAL![1]).toBe(`${WHEN} · disetujui klinik`);
  });

  it('6, 7, dan 17: sesi baru yang langsung terjadwal', async () => {
    await events.pushNewSession(row(), 'staff', STAFF);
    expect(received()).toEqual({ PROFESSIONAL: ['Booking baru', `${WHEN} · dibuat klinik`, 'sesi-901', bukaPsikolog('ke=janji&id=901'), DAY] });
    expect(actorPassed()).toBe(STAFF);
    send.deliver.mockClear();
    await events.pushNewSession(row(), 'client');
    expect(received().PROFESSIONAL![1]).toBe(WHEN);
  });

  it('TTL paling sedikit satu menit dan paling lama tiga hari', async () => {
    await events.pushNewSession(row({ slotDate: '2026-12-24', startTime: '10:00:20' }), 'client');
    expect(nothingSent()).toBe(true); // 10:00 = NOW: sudah mulai
    send.deliver.mockClear();
    vi.setSystemTime(new Date('2026-12-25T02:59:30Z'));
    await events.pushNewSession(row(), 'client');
    expect(received().PROFESSIONAL![4]).toBe(60);
    send.deliver.mockClear();
    vi.setSystemTime(new Date('2026-12-01T03:00:00Z'));
    await events.pushNewSession(row(), 'client');
    expect(received().PROFESSIONAL![4]).toBe(3 * DAY);
  });
});

describe('batal, ditolak, dan pindah', () => {
  it('10: dibatalkan klien, tidak ada uang yang harus kembali', async () => {
    await events.pushCancelled([{ row: row(), refundOwed: false }], CLIENT);
    expect(received()).toEqual({
      PROFESSIONAL: ['Janji dibatalkan', `${WHEN} · dibatalkan klien`, 'sesi-901', bukaPsikolog('ke=janji&id=901'), DAY],
      CLINIC_ADMIN: ['Janji dibatalkan', `${WHEN} · Pamela Dewi · dibatalkan klien`, 'sesi-901', buka('ke=janji&id=901&klinik=4'), DAY],
      RECEPTIONIST: ['Janji dibatalkan', `${WHEN} · Pamela Dewi · dibatalkan klien`, 'sesi-901', buka('ke=janji&id=901&klinik=4'), DAY],
    });
  });

  it('11: janji lunas dibatalkan; admin membaca "Perlu refund" saja, dengan tag sendiri', async () => {
    await events.pushCancelled([{ row: row(), refundOwed: true }], PSIKOLOG);
    const got = received();
    expect(got.CLINIC_ADMIN).toEqual([
      'Perlu refund', `${WHEN} · Pamela Dewi · dibatalkan psikolog setelah lunas`, 'refund-sesi-901', buka('ke=refund&id=901&klinik=4'), 3 * DAY,
    ]);
    expect(got.RECEPTIONIST!.slice(0, 3)).toEqual(['Janji dibatalkan', `${WHEN} · Pamela Dewi · dibatalkan psikolog`, 'sesi-901']);
    expect(actorPassed()).toBe(PSIKOLOG);
  });

  it.each(['SUPER_ADMIN', 'CLINIC_ADMIN', 'RECEPTIONIST'])('%s disebut "klinik"', async (role) => {
    await events.pushCancelled([{ row: row(), refundOwed: false }], { role });
    expect(received().PROFESSIONAL![1]).toBe(`${WHEN} · dibatalkan klinik`);
  });

  it('paketnya tidak dibayar', async () => {
    await events.pushCancelled([{ row: row(), refundOwed: false }], CLIENT, 'unpaid');
    expect(received().PROFESSIONAL![1]).toBe(`${WHEN} · paketnya tidak dibayar`);
    expect(received().CLINIC_ADMIN![1]).toBe(`${WHEN} · Pamela Dewi · paketnya tidak dibayar`);
  });

  it('sesi yang sudah lewat: diam, kecuali uangnya harus kembali', async () => {
    await events.pushCancelled([{ row: past(), refundOwed: false }], STAFF);
    expect(nothingSent()).toBe(true);
    send.deliver.mockClear();
    await events.pushCancelled([{ row: past(), refundOwed: true }], STAFF);
    expect(Object.keys(received())).toEqual(['CLINIC_ADMIN']);
    expect(received().CLINIC_ADMIN![0]).toBe('Perlu refund');
  });

  it('beberapa sekaligus: satu kabar per orang, dengan hitungan yang menjadi urusannya', async () => {
    await events.pushCancelled(
      [
        { row: row(), refundOwed: true },
        { row: row({ id: 902, slotDate: '2026-12-26', professionalId: 35, professionalName: 'Dianda' }), refundOwed: false },
        { row: past({ id: 903 }), refundOwed: false }, // sudah lewat, tidak ada uang: tidak dihitung siapa pun
        { row: past({ id: 904 }), refundOwed: true }, // sudah lewat, tapi uangnya harus kembali
      ],
      STAFF,
    );
    const tag = `massal-${NOW.getTime()}`;
    expect(received()).toEqual({
      PROFESSIONAL: ['2 janji dibatalkan', `Dibatalkan klinik. Paling dekat ${WHEN}`, tag, bukaPsikolog('ke=janji'), 2 * DAY],
      CLINIC_ADMIN: ['3 janji dibatalkan', 'Beberapa psikolog · 2 perlu refund', tag, buka('ke=refund&klinik=4'), 3 * DAY],
      RECEPTIONIST: ['2 janji dibatalkan', 'Beberapa psikolog', tag, buka('ke=janji&klinik=4'), 2 * DAY],
    });
  });

  it('beberapa klinik sekaligus: tujuannya tidak memaksa pindah ke salah satu klinik', async () => {
    await events.pushCancelled([{ row: row(), refundOwed: false }, { row: row({ id: 902, clinicId: 5 }), refundOwed: false }], STAFF);
    expect(received().CLINIC_ADMIN).toEqual(['2 janji dibatalkan', 'Pamela Dewi', `massal-${NOW.getTime()}`, buka('ke=janji'), DAY]);
  });

  it('9: ditolak psikolog', async () => {
    await events.pushRejected(row(), PSIKOLOG, true);
    const got = received();
    expect(got.CLINIC_ADMIN).toEqual([
      'Perlu refund', `${WHEN} · Pamela Dewi · ditolak psikolog`, 'refund-sesi-901', buka('ke=refund&id=901&klinik=4'), 3 * DAY,
    ]);
    expect(got.RECEPTIONIST!.slice(0, 2)).toEqual(['Janji dibatalkan', `${WHEN} · Pamela Dewi · ditolak psikolog`]);
    expect(actorPassed()).toBe(PSIKOLOG);
  });

  it('9: sesi paket yang ditolak tidak menimbulkan refund; ditolak staf disebut "klinik"', async () => {
    await events.pushRejected(row(), STAFF, false);
    expect(received().CLINIC_ADMIN!.slice(0, 2)).toEqual(['Janji dibatalkan', `${WHEN} · Pamela Dewi · ditolak klinik`]);
    expect(received().PROFESSIONAL!.slice(0, 2)).toEqual(['Janji dibatalkan', `${WHEN} · ditolak klinik`]);
  });

  it('12: dibayar setelah dibatalkan, juga untuk sesi yang sudah lewat', async () => {
    await events.pushPaidAfterCancel(past());
    expect(received()).toEqual({
      CLINIC_ADMIN: [
        'Perlu refund', 'Rabu, 23 Des · 10:00 WIB · Pamela Dewi · dibayar setelah dibatalkan', 'refund-sesi-901', buka('ke=refund&id=901&klinik=4'), 3 * DAY,
      ],
    });
  });

  it('13: jadwal dipindah', async () => {
    await events.pushMoved(row({ slotDate: '2026-12-26', startTime: '13:00:00' }), new Date('2026-12-25T03:00:00Z'), STAFF);
    const moved = `${WHEN} → Sabtu, 26 Des · 13:00 WIB`;
    expect(received()).toEqual({
      PROFESSIONAL: ['Jadwal dipindah', moved, 'sesi-901', bukaPsikolog('ke=janji&id=901'), 2 * DAY + 3 * 3600],
      CLINIC_ADMIN: ['Jadwal dipindah', `${moved} · Pamela Dewi`, 'sesi-901', buka('ke=janji&id=901&klinik=4'), 2 * DAY + 3 * 3600],
      RECEPTIONIST: ['Jadwal dipindah', `${moved} · Pamela Dewi`, 'sesi-901', buka('ke=janji&id=901&klinik=4'), 2 * DAY + 3 * 3600],
    });
    expect(actorPassed()).toBe(STAFF);
  });

  it('14: persetujuan belum dijawab, hanya admin', async () => {
    await events.pushApprovalUnanswered(row());
    expect(received()).toEqual({
      CLINIC_ADMIN: ['Persetujuan belum dijawab', `${WHEN} · Pamela Dewi`, 'sesi-901', buka('ke=persetujuan&id=901&klinik=4'), DAY],
    });
  });
});

describe('paket sesi dan tagihan', () => {
  const PAKET = 'cmj3paket0000abcd1234efgh';

  it('15 dan 16: paket lunas; psikolog menerima satu kabar untuk semua sesi awalnya', async () => {
    sessions.listSessionsByIds.mockResolvedValue([row({ id: 902, slotDate: '2026-12-26', status: SESSION_STATUS.PENDING }), row()]);
    approvals.findApprovals.mockResolvedValue(new Map([[902, { state: 'AWAITING' }]]));
    await events.pushPackageActivated(purchase(), false);
    expect(sessions.listSessionsByIds).toHaveBeenCalledWith([901, 902]); // yang sudah kembali ke kuota tidak ikut
    const got = received();
    expect(got.PROFESSIONAL).toEqual([
      '2 sesi baru', `Paling dekat ${WHEN} · 1 perlu persetujuan Anda`, `paket-${PAKET}`, bukaPsikolog('ke=persetujuan'), 2 * DAY,
    ]);
    const klinik = ['Pembayaran masuk', 'Paket sesi · Pamela Dewi', `paket-${PAKET}`, buka(`ke=paket&id=${PAKET}&klinik=4`), 3 * DAY];
    expect(got.CLINIC_ADMIN).toEqual(klinik);
    expect(got.RECEPTIONIST).toEqual(klinik);
  });

  it('16: tanpa yang menunggu persetujuan, ketukannya ke daftar janji', async () => {
    sessions.listSessionsByIds.mockResolvedValue([row(), row({ id: 902, slotDate: '2026-12-26' })]);
    await events.pushPackageActivated(purchase(), false);
    expect(received().PROFESSIONAL!.slice(0, 4)).toEqual(['2 sesi baru', `Paling dekat ${WHEN}`, `paket-${PAKET}`, bukaPsikolog('ke=janji')]);
  });

  it('16: satu sesi awal dikabarkan seperti booking biasa', async () => {
    sessions.listSessionsByIds.mockResolvedValue([row(), row({ id: 902, status: SESSION_STATUS.CANCELLED })]);
    await events.pushPackageActivated(purchase(), false);
    expect(received().PROFESSIONAL).toEqual(['Booking baru', WHEN, 'sesi-901', bukaPsikolog('ke=janji&id=901'), DAY]);
    send.deliver.mockClear();
    approvals.findApprovals.mockResolvedValue(new Map([[901, { state: 'AWAITING' }]]));
    await events.pushPackageActivated(purchase(), false);
    expect(received().PROFESSIONAL![0]).toBe('Perlu persetujuan Anda');
    expect(received().PROFESSIONAL![3]).toMatch(/^\/persetujuan\/t\//);
  });

  it('16: catatan persetujuan yang sudah dijawab tidak dihitung menunggu', async () => {
    sessions.listSessionsByIds.mockResolvedValue([row(), row({ id: 902 })]);
    approvals.findApprovals.mockResolvedValue(new Map([[901, { state: 'APPROVED' }], [902, { state: 'CANCELLED' }]]));
    await events.pushPackageActivated(purchase(), false);
    expect(received().PROFESSIONAL![1]).toBe(`Paling dekat ${WHEN}`);
  });

  it('15: paket tanpa sesi awal hanya menjadi kabar klinik; paket gratis disebut "Paket baru"', async () => {
    sessions.listSessionsByIds.mockResolvedValue([]);
    await events.pushPackageActivated(purchase({ items: [{ sessions: [] }] }), true);
    expect(Object.keys(received())).toEqual(['CLINIC_ADMIN', 'RECEPTIONIST']);
    expect(received().CLINIC_ADMIN!.slice(0, 2)).toEqual(['Paket baru', 'Paket sesi · Pamela Dewi']);
  });

  it('18: pembelian aktif dibatalkan staf, dengan refund', async () => {
    await events.pushPackageCancelled(purchase(), [row(), row({ id: 902, slotDate: '2026-12-26' }), past({ id: 904 })], true, STAFF);
    expect(received()).toEqual({
      PROFESSIONAL: ['2 janji dibatalkan', `Dibatalkan klinik. Paling dekat ${WHEN}`, `paket-${PAKET}`, bukaPsikolog('ke=janji'), 2 * DAY],
      CLINIC_ADMIN: ['Perlu refund', 'Paket sesi · Pamela Dewi · dibatalkan klinik', `refund-paket-${PAKET}`, buka(`ke=paket&id=${PAKET}&klinik=4`), 3 * DAY],
      RECEPTIONIST: ['2 janji dibatalkan', 'Pamela Dewi', `paket-${PAKET}`, buka('ke=janji&klinik=4'), 2 * DAY],
    });
    expect(actorPassed()).toBe(STAFF);
  });

  it('18: tanpa refund, admin membaca yang sama dengan resepsionis', async () => {
    await events.pushPackageCancelled(purchase(), [row()], false, STAFF);
    const got = received();
    expect(got.CLINIC_ADMIN).toEqual(['Janji dibatalkan', `${WHEN} · Pamela Dewi · dibatalkan klinik`, 'sesi-901', buka('ke=janji&id=901&klinik=4'), DAY]);
    expect(got.RECEPTIONIST).toEqual(got.CLINIC_ADMIN);
    expect(got.PROFESSIONAL![1]).toBe(`${WHEN} · dibatalkan klinik`);
  });

  it('18: tanpa janji terjadwal hanya admin yang dikabari, dan hanya bila ada refund', async () => {
    await events.pushPackageCancelled(purchase(), [], true, STAFF);
    expect(Object.keys(received())).toEqual(['CLINIC_ADMIN']);
    send.deliver.mockClear();
    await events.pushPackageCancelled(purchase(), [], false, STAFF);
    expect(nothingSent()).toBe(true);
  });

  it('19: paket dibayar setelah dibatalkan', async () => {
    await events.pushPackagePaidAfterCancel(purchase());
    expect(received()).toEqual({
      CLINIC_ADMIN: ['Perlu refund', 'Paket sesi · Pamela Dewi · dibayar setelah dibatalkan', `refund-paket-${PAKET}`, buka(`ke=paket&id=${PAKET}&klinik=4`), 3 * DAY],
    });
  });

  it('20: tagihan sesi dibayar online', async () => {
    db.prisma.kcBill.findUnique.mockResolvedValue({ encounterId: 77n });
    db.prisma.kcPatientEncounter.findUnique.mockResolvedValue({ doctorId: 34n, clinicId: 4n });
    await events.pushBillPaid(55);
    expect(recipients.findRecipients.mock.calls[0][0]).toEqual([{ professionalId: 34, clinicId: 4 }]);
    const klinik = ['Pembayaran masuk', 'Tagihan sesi · Pamela Dewi', 'tagihan-55', buka('ke=tagihan&id=55&klinik=4'), 3 * DAY];
    expect(received()).toEqual({ CLINIC_ADMIN: klinik, RECEPTIONIST: klinik });
  });

  it('20: tagihan atau rekam sesinya tidak ditemukan: diam', async () => {
    db.prisma.kcBill.findUnique.mockResolvedValue(null);
    await events.pushBillPaid(55);
    db.prisma.kcBill.findUnique.mockResolvedValue({ encounterId: 77n });
    db.prisma.kcPatientEncounter.findUnique.mockResolvedValue(null);
    await events.pushBillPaid(55);
    expect(nothingSent()).toBe(true);
  });
});

it('nama klinik ditulis di akhir untuk penerima yang bekerja di beberapa klinik', async () => {
  clinicName = 'Klinik Teduh';
  await events.pushPaidBooking(row(), { awaitingApproval: false, free: false });
  expect(received().CLINIC_ADMIN![1]).toBe(`${WHEN} · Pamela Dewi · Klinik Teduh`);
  expect(received().PROFESSIONAL![1]).toBe(`${WHEN} · Klinik Teduh`);
});

it('semua perangkat satu orang menerima kabar yang sama', async () => {
  recipients.findRecipients.mockResolvedValue([
    { wpUserId: 34, role: 'PROFESSIONAL', subjects: [row()], clinicName: null, devices: [{ id: 1n }, { id: 2n }] },
  ]);
  await events.pushNewSession(row(), 'client');
  const items = send.deliver.mock.calls[0][2];
  expect(items.map((i: any) => i.device.id)).toEqual([1n, 2n]);
  expect(items[0].message).toEqual(items[1].message);
  expect(send.deliver.mock.calls[0].slice(0, 2)).toEqual([CFG, { kind: 'new_session', resource: 'session', resourceId: '901' }]);
});

/** Setiap kejadian, untuk dua aturan yang berlaku bagi semuanya. */
const EVERY: [string, () => Promise<void>][] = [
  ['pushPaidBooking', () => events.pushPaidBooking(row(), { awaitingApproval: true, free: false })],
  ['pushManualBooking', () => events.pushManualBooking(901, STAFF)],
  ['pushApprovalRequested', () => events.pushApprovalRequested(row(), STAFF)],
  ['pushConfirmed', () => events.pushConfirmed(row(), STAFF, 'paid')],
  ['pushNewSession', () => events.pushNewSession(row(), 'client')],
  ['pushRejected', () => events.pushRejected(row(), STAFF, true)],
  ['pushCancelled', () => events.pushCancelled([{ row: row(), refundOwed: true }], STAFF)],
  ['pushPaidAfterCancel', () => events.pushPaidAfterCancel(row())],
  ['pushMoved', () => events.pushMoved(row(), NOW, STAFF)],
  ['pushApprovalUnanswered', () => events.pushApprovalUnanswered(row())],
  ['pushPackageActivated', () => events.pushPackageActivated(purchase(), false)],
  ['pushPackageCancelled', () => events.pushPackageCancelled(purchase(), [row()], true, STAFF)],
  ['pushPackagePaidAfterCancel', () => events.pushPackagePaidAfterCancel(purchase())],
  ['pushBillPaid', () => events.pushBillPaid(55)],
];

describe('aturan yang berlaku untuk setiap kejadian', () => {
  beforeEach(() => {
    sessions.findSessionById.mockResolvedValue(row({ status: SESSION_STATUS.PENDING }));
    sessions.listSessionsByIds.mockResolvedValue([row()]);
    db.prisma.kcBill.findUnique.mockResolvedValue({ encounterId: 77n });
    db.prisma.kcPatientEncounter.findUnique.mockResolvedValue({ doctorId: 34n, clinicId: 4n });
  });

  it('tidak ada kejadian yang terlewat di daftar ini', () => {
    expect(EVERY.map(([name]) => name).sort()).toEqual(Object.keys(events).filter((n) => n.startsWith('push')).sort());
  });

  it.each(EVERY)('%s: env belum dipasang → tidak menyentuh basis data', async (_nama, fire) => {
    vapid.pushConfig.mockReturnValue(null);
    await fire();
    for (const f of [recipients.findRecipients, sessions.findSessionById, sessions.listSessionsByIds, approvals.findApprovals, doctors.findDoctorById, db.prisma.kcBill.findUnique, send.deliver, log.logging.error]) {
      expect(f).not.toHaveBeenCalled();
    }
  });

  it.each(EVERY)('%s: basis data sibuk → selesai tanpa melempar, dan dicatat', async (_nama, fire) => {
    recipients.findRecipients.mockRejectedValue(new Error('basis data sibuk'));
    await expect(fire()).resolves.toBeUndefined();
    expect(log.logging.error).toHaveBeenCalledTimes(1);
  });

  it.each(EVERY)('%s: pengirimnya melempar → selesai tanpa melempar, dan dicatat', async (_nama, fire) => {
    send.deliver.mockRejectedValue(new Error('meledak'));
    await expect(fire()).resolves.toBeUndefined();
    expect(log.logging.error).toHaveBeenCalledTimes(1);
  });
});
