/**
 * Halaman /paket/<token> (spec 2026-12-08 §4): baca, jadwalkan dari kuota, batalkan sebelum
 * batas waktu. Kuota habis dan dua tab bersamaan → 409 quota_exhausted.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { scheduleTokenFor } from '@/lib/public/package-token';
import { signAppointmentToken, verifyAppointmentIdToken } from '@/lib/public/appointment-token';
import { SESSION_STATUS } from '@/repositories/wp/sessions.repo';

const repo = vi.hoisted(() => ({
  findPurchaseByTokenHash: vi.fn(), findPurchase: vi.fn(), recordSession: vi.fn(), findPaidOrderForPurchase: vi.fn(),
}));
vi.mock('@/repositories/package-purchases.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/package-purchases.repo')>()), ...repo }));
const services = vi.hoisted(() => ({ findMappingsByIds: vi.fn() }));
vi.mock('@/repositories/wp/services.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/services.repo')>()), ...services }));
const doctors = vi.hoisted(() => ({ findDoctorById: vi.fn() }));
vi.mock('@/repositories/wp/doctors.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/doctors.repo')>()), ...doctors }));
const slots = vi.hoisted(() => ({ checkPackageSlot: vi.fn(), packageSlotsForRange: vi.fn() }));
vi.mock('@/services/packages/slots', async (orig) => ({ ...(await orig<typeof import('@/services/packages/slots')>()), ...slots }));
const writes = vi.hoisted(() => ({ createAppointment: vi.fn() }));
vi.mock('@/repositories/wp/appointments.write', () => writes);
const appts = vi.hoisted(() => ({ cancelPackageAppointment: vi.fn(), confirmPackageAppointment: vi.fn() }));
vi.mock('@/services/packages/appointments', () => appts);
const sessions = vi.hoisted(() => ({ findSessionById: vi.fn() }));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()),
  findSessionById: (...a: unknown[]) => sessions.findSessionById(...a),
}));
const hooks = vi.hoisted(() => ({ settlePackageSession: vi.fn() }));
vi.mock('@/services/packages/session-hooks', () => hooks);
const store = vi.hoisted(() => ({ findApproval: vi.fn(), findWpUserContact: vi.fn() }));
vi.mock('@/services/approval/store', async (orig) => ({ ...(await orig<typeof import('@/services/approval/store')>()), ...store }));
const log = vi.hoisted(() => ({ logging: { error: vi.fn(), warn: vi.fn(), activity: vi.fn(), system: vi.fn(), audit: vi.fn() } }));
vi.mock('@/lib/logging', () => log);
const view = vi.hoisted(() => ({ purchaseView: vi.fn() }));
vi.mock('@/services/packages/view', () => view);

const push = vi.hoisted(() => ({ pushCancelled: vi.fn() }));
vi.mock('@/services/push/events', () => push);

import { cancelFromLink, linkView, scheduleFromLink } from '@/services/packages/link.service';

const PUR = 'clpembelian000000000000001';
const TOKEN = scheduleTokenFor(PUR);
const NOW = new Date('2026-12-09T03:00:00Z'); // 10:00 WIB
const ITEM = 'clpitem0000000000000000002';

const purchase = (over: Record<string, unknown> = {}, sessionsList: unknown[] = []) => ({
  id: PUR, status: 'active', doctorId: 34n, clinicId: 4n, patientId: 522n, expiresAt: new Date('2027-03-08T16:59:59.999Z'),
  items: [{ id: ITEM, mappingId: 502n, serviceId: 3002n, durationMinutes: 60, quantity: 3, sessions: sessionsList }],
  ...over,
});
const mapping = { id: 502n, serviceId: 3002n, doctorId: 34n, clinicId: 4n, isActive: true, optionOf: null, durationMinutes: 60 };
const ORDER = { id: 'po1', gateway: 'xendit', wcOrderId: 4001, transactionId: 'tx' };

beforeEach(() => {
  vi.clearAllMocks();
  repo.findPurchaseByTokenHash.mockResolvedValue(purchase());
  repo.findPurchase.mockResolvedValue(purchase());
  repo.findPaidOrderForPurchase.mockResolvedValue(ORDER);
  repo.recordSession.mockResolvedValue({ ok: true, session: { id: 'ses-baru' } });
  services.findMappingsByIds.mockResolvedValue([mapping]);
  doctors.findDoctorById.mockResolvedValue({ id: 34n, timezone: 'Asia/Jakarta' });
  slots.checkPackageSlot.mockResolvedValue('ok');
  writes.createAppointment.mockResolvedValue({ id: 950, status: 2 });
  sessions.findSessionById.mockResolvedValue({ id: 950, status: SESSION_STATUS.PENDING, slotDate: '2026-12-11', startTime: '10:00:00', timezone: 'Asia/Jakarta' });
  view.purchaseView.mockResolvedValue({ id: PUR });
  store.findApproval.mockResolvedValue(null);
  store.findWpUserContact.mockResolvedValue({ email: 'ada@contoh.test', name: 'Ada' });
  appts.cancelPackageAppointment.mockResolvedValue(undefined);
  appts.confirmPackageAppointment.mockResolvedValue('booked');
});

describe('linkView', () => {
  it('token tidak berformat, tidak dikenal, atau pembelian batal: null (404)', async () => {
    expect(await linkView('pendek')).toBeNull();
    repo.findPurchaseByTokenHash.mockResolvedValueOnce(null);
    expect(await linkView(TOKEN)).toBeNull();
    repo.findPurchaseByTokenHash.mockResolvedValueOnce(purchase({ status: 'cancelled' }));
    expect(await linkView(TOKEN)).toBeNull();
  });
  it('pembelian kedaluwarsa tetap bisa dibaca', async () => {
    repo.findPurchaseByTokenHash.mockResolvedValueOnce(purchase({ status: 'expired' }));
    expect(await linkView(TOKEN)).toEqual({ id: PUR });
  });
});

describe('scheduleFromLink', () => {
  const input = { purchaseItemId: ITEM, date: '2026-12-11', startTime: '10:00' };

  it('janji lewat plugin, dicatat sebagai sesi tautan, lalu diproses seperti janji lunas', async () => {
    await scheduleFromLink(TOKEN, input, NOW);
    expect(writes.createAppointment).toHaveBeenCalledWith(expect.objectContaining({
      clinicId: 4, doctorId: 34, patientId: 522, startDate: '2026-12-11', startTime: '10:00:00', endTime: '11:00:00', serviceIds: [3002],
    }));
    expect(repo.recordSession).toHaveBeenCalledWith({ purchaseItemId: ITEM, appointmentId: 950, origin: 'link', openStatuses: ['active'] });
    expect(appts.confirmPackageAppointment).toHaveBeenCalledWith(expect.objectContaining({ id: 950 }), ORDER, NOW);
  });

  it('kuota sudah habis: 409 sebelum ada janji', async () => {
    const full = [1, 2, 3].map((n) => ({ id: `s${n}`, appointmentId: BigInt(900 + n), status: n === 3 ? 'consumed' : 'scheduled' }));
    repo.findPurchaseByTokenHash.mockResolvedValue(purchase({}, full));
    await expect(scheduleFromLink(TOKEN, input, NOW)).rejects.toMatchObject({ _tag: 'conflict', code: 'quota_exhausted' });
    expect(writes.createAppointment).not.toHaveBeenCalled();
  });

  it('dua tab untuk sesi terakhir: yang kalah dibatalkan lagi dan mendapat 409', async () => {
    repo.recordSession.mockResolvedValue({ ok: false, reason: 'quota_exhausted' });
    await expect(scheduleFromLink(TOKEN, input, NOW)).rejects.toMatchObject({ code: 'quota_exhausted' });
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(950, null, NOW);
    expect(appts.confirmPackageAppointment).not.toHaveBeenCalled();
  });

  it('recordSession melempar: janji baru dibatalkan lagi dan galatnya diteruskan', async () => {
    repo.recordSession.mockRejectedValue(new Error('deadlock'));
    await expect(scheduleFromLink(TOKEN, input, NOW)).rejects.toThrow('deadlock');
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(950, null, NOW);
    expect(appts.confirmPackageAppointment).not.toHaveBeenCalled();
  });

  it('kuota kalah + pembatalan janji gagal: tetap 409 kuota (bukan 500), galat dicatat', async () => {
    repo.recordSession.mockResolvedValue({ ok: false, reason: 'quota_exhausted' });
    appts.cancelPackageAppointment.mockRejectedValue(new Error('plugin mati'));
    await expect(scheduleFromLink(TOKEN, input, NOW)).rejects.toMatchObject({ _tag: 'conflict', code: 'quota_exhausted' });
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(950, null, NOW);
    expect(log.logging.error).toHaveBeenCalledWith(expect.any(String), expect.any(Error), expect.objectContaining({ resource: 'session', resourceId: '950' }));
  });

  it('recordSession melempar + pembatalan janji gagal: galat asli diteruskan, janji yatim dicatat level error', async () => {
    repo.recordSession.mockRejectedValue(new Error('deadlock'));
    appts.cancelPackageAppointment.mockRejectedValue(new Error('plugin mati'));
    await expect(scheduleFromLink(TOKEN, input, NOW)).rejects.toThrow('deadlock');
    expect(log.logging.error).toHaveBeenCalledWith(expect.any(String), expect.any(Error), expect.objectContaining({ resource: 'session', resourceId: '950' }));
  });

  it('konfirmasi gagal setelah tercatat: tetap berhasil, galat dicatat', async () => {
    appts.confirmPackageAppointment.mockRejectedValue(new Error('plugin mati'));
    await expect(scheduleFromLink(TOKEN, input, NOW)).resolves.toEqual({ id: PUR });
    expect(log.logging.error).toHaveBeenCalledWith(expect.any(String), expect.any(Error), expect.objectContaining({ resource: 'package_purchase' }));
  });

  it.each(['skipped', 'held', 'booked'])('admin membatalkan pembelian selagi sesi dikonfirmasi (%s): 409, bukan "terjadwal"', async (outcome) => {
    appts.confirmPackageAppointment.mockResolvedValue(outcome);
    repo.findPurchase.mockResolvedValue(purchase({ status: 'cancelled' }));
    await expect(scheduleFromLink(TOKEN, input, NOW)).rejects.toMatchObject({ _tag: 'conflict', code: 'purchase_not_active' });
    expect(view.purchaseView).not.toHaveBeenCalled();
  });

  it('janji tidak terbaca setelah tercatat: peringatan, bukan galat', async () => {
    sessions.findSessionById.mockResolvedValue(null);
    await expect(scheduleFromLink(TOKEN, input, NOW)).resolves.toEqual({ id: PUR });
    expect(appts.confirmPackageAppointment).not.toHaveBeenCalled();
    expect(log.logging.warn).toHaveBeenCalled();
  });

  it('tampilan gagal setelah tercatat: tetap sukses dengan info sesi yang baru dijadwalkan', async () => {
    view.purchaseView.mockRejectedValue(new Error('db'));
    const r = await scheduleFromLink(TOKEN, input, NOW);
    expect(r).toMatchObject({ id: PUR, status: 'active' });
    expect(r.sessions).toEqual([expect.objectContaining({ appointmentId: 950, purchaseItemId: ITEM, date: '2026-12-11', startTime: '10:00', status: 'scheduled' })]);
    expect(log.logging.error).toHaveBeenCalled();
  });

  it('tanggal melewati batas jadwal: ditolak, tidak ada janji', async () => {
    slots.checkPackageSlot.mockResolvedValue('beyond_validity');
    await expect(scheduleFromLink(TOKEN, { ...input, date: '2027-06-01' }, NOW)).rejects.toMatchObject({ _tag: 'unprocessable', code: 'beyond_validity' });
    expect(writes.createAppointment).not.toHaveBeenCalled();
  });

  it('pembelian kedaluwarsa: tidak bisa menjadwalkan', async () => {
    repo.findPurchaseByTokenHash.mockResolvedValue(purchase({ status: 'expired' }));
    await expect(scheduleFromLink(TOKEN, input, NOW)).rejects.toMatchObject({ code: 'purchase_not_active' });
  });

  it('layanan dinonaktifkan setelah dibeli: 422 service_unavailable', async () => {
    services.findMappingsByIds.mockResolvedValue([{ ...mapping, isActive: false }]);
    await expect(scheduleFromLink(TOKEN, input, NOW)).rejects.toMatchObject({ _tag: 'unprocessable', code: 'service_unavailable' });
  });

  it('slot tidak lolos: 409 slot_taken dengan purchaseItemId', async () => {
    slots.checkPackageSlot.mockResolvedValue('taken');
    await expect(scheduleFromLink(TOKEN, input, NOW)).rejects.toMatchObject({
      code: 'slot_taken', extra: { purchaseItemId: ITEM, date: '2026-12-11', startTime: '10:00' },
    });
  });
});

describe('cancelFromLink', () => {
  const scheduled = [{ id: 's1', appointmentId: 950n, status: 'scheduled' }];

  it('lebih dari 24 jam sebelum sesi: batal lewat plugin, kuota kembali', async () => {
    repo.findPurchaseByTokenHash.mockResolvedValue(purchase({}, scheduled));
    sessions.findSessionById.mockResolvedValue({ id: 950, status: SESSION_STATUS.BOOKED, slotDate: '2026-12-11', startTime: '10:00:00', timezone: 'Asia/Jakarta' });
    await cancelFromLink(TOKEN, 950, NOW);
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(950, null, NOW);
    expect(hooks.settlePackageSession).toHaveBeenCalledWith(950, 'cancelled', NOW);
  });

  it('dalam 24 jam: 409 past_cancel_cutoff, tidak ada yang dibatalkan', async () => {
    repo.findPurchaseByTokenHash.mockResolvedValue(purchase({}, scheduled));
    sessions.findSessionById.mockResolvedValue({ id: 950, status: SESSION_STATUS.BOOKED, slotDate: '2026-12-10', startTime: '09:00:00', timezone: 'Asia/Jakarta' });
    await expect(cancelFromLink(TOKEN, 950, NOW)).rejects.toMatchObject({ code: 'past_cancel_cutoff' });
    expect(appts.cancelPackageAppointment).not.toHaveBeenCalled();
  });

  it('sesi bukan milik pembelian ini: 404', async () => {
    await expect(cancelFromLink(TOKEN, 999, NOW)).rejects.toMatchObject({ _tag: 'not_found', code: 'session_not_found' });
  });

  it('sesi tertahan (menunggu persetujuan) bisa dibatalkan; penutupan persetujuan dilakukan cancelPackageAppointment', async () => {
    repo.findPurchaseByTokenHash.mockResolvedValue(purchase({}, scheduled));
    sessions.findSessionById.mockResolvedValue({ id: 950, status: SESSION_STATUS.PENDING, slotDate: '2026-12-11', startTime: '10:00:00', timezone: 'Asia/Jakarta' });
    store.findApproval.mockResolvedValue({ state: 'AWAITING' });
    await cancelFromLink(TOKEN, 950, NOW);
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(950, null, NOW);
    expect(hooks.settlePackageSession).toHaveBeenCalledWith(950, 'cancelled', NOW);
  });

  it('sesi sudah disetujui tapi masih PENDING: ditolak not_cancellable', async () => {
    repo.findPurchaseByTokenHash.mockResolvedValue(purchase({}, scheduled));
    sessions.findSessionById.mockResolvedValue({ id: 950, status: SESSION_STATUS.PENDING, slotDate: '2026-12-11', startTime: '10:00:00', timezone: 'Asia/Jakarta' });
    store.findApproval.mockResolvedValue({ state: 'APPROVED' });
    await expect(cancelFromLink(TOKEN, 950, NOW)).rejects.toMatchObject({ code: 'not_cancellable' });
    expect(appts.cancelPackageAppointment).not.toHaveBeenCalled();
  });

  it('sesi sudah dibatalkan/terpakai: 404 session_not_found', async () => {
    for (const status of ['returned', 'consumed']) {
      repo.findPurchaseByTokenHash.mockResolvedValue(purchase({}, [{ id: 's1', appointmentId: 950n, status }]));
      await expect(cancelFromLink(TOKEN, 950, NOW)).rejects.toMatchObject({ _tag: 'not_found', code: 'session_not_found' });
    }
    expect(appts.cancelPackageAppointment).not.toHaveBeenCalled();
  });
});

describe('cancelFromLink — kabar notifikasi', () => {
  const at = (status: string) => ({ id: 950, status, slotDate: '2026-12-11', startTime: '10:00:00', timezone: 'Asia/Jakarta' });
  beforeEach(() => {
    push.pushCancelled.mockReturnValue(new Promise(() => {}));
    repo.findPurchaseByTokenHash.mockResolvedValue(purchase({}, [{ id: 's1', appointmentId: 950n, status: 'scheduled' }]));
  });

  it.each([
    ['sudah terjadwal', SESSION_STATUS.BOOKED, null],
    ['menunggu persetujuan', SESSION_STATUS.PENDING, { state: 'AWAITING' }],
  ])('sesi yang %s: dikabarkan tanpa refund, karena uangnya milik paketnya', async (_nama, status, approval) => {
    sessions.findSessionById.mockResolvedValue(at(status));
    store.findApproval.mockResolvedValue(approval);
    await cancelFromLink(TOKEN, 950, NOW);
    expect(push.pushCancelled.mock.calls).toEqual([[[{ row: at(status), refundOwed: false }], { role: 'CLIENT' }]]);
  });

  it('sesi yang konfirmasinya belum sampai: diam, psikolognya belum pernah mendengarnya', async () => {
    sessions.findSessionById.mockResolvedValue(at(SESSION_STATUS.PENDING));
    await cancelFromLink(TOKEN, 950, NOW);
    expect(appts.cancelPackageAppointment).toHaveBeenCalled();
    expect(push.pushCancelled).not.toHaveBeenCalled();
  });

  it('plugin menolak: diam; kuotanya gagal dicatat: tetap dikabarkan karena janjinya sudah batal', async () => {
    sessions.findSessionById.mockResolvedValue(at(SESSION_STATUS.BOOKED));
    appts.cancelPackageAppointment.mockRejectedValueOnce(new Error('plugin mati'));
    await expect(cancelFromLink(TOKEN, 950, NOW)).rejects.toThrow('plugin mati');
    expect(push.pushCancelled).not.toHaveBeenCalled();

    hooks.settlePackageSession.mockRejectedValueOnce(new Error('db sibuk'));
    await expect(cancelFromLink(TOKEN, 950, NOW)).rejects.toThrow('db sibuk');
    expect(push.pushCancelled).toHaveBeenCalledTimes(1);
  });
});

describe('cancelFromLink — fase 3: hanya pembelian active (spec 2026-12-18 §5.4)', () => {
  it.each(['expired', 'completed'])('%s: 409 purchase_not_active, janji tidak disentuh', async (status) => {
    repo.findPurchaseByTokenHash.mockResolvedValueOnce(purchase({ status }, [{ id: 's1', appointmentId: 950n, status: 'scheduled' }]));
    await expect(cancelFromLink(TOKEN, 950, NOW)).rejects.toMatchObject({ code: 'purchase_not_active' });
    expect(appts.cancelPackageAppointment).not.toHaveBeenCalled();
  });
});

describe('scheduleFromLink — data register hanya bila diminta (spec 2026-12-18 §5b)', () => {
  const input = { purchaseItemId: ITEM, date: '2026-12-11', startTime: '10:00' };
  const REGISTER = { register: true };
  const FIELDS = ['appointmentId', 'appointmentToken', 'client'];
  const none = (r: object) => FIELDS.forEach((f) => expect(r).not.toHaveProperty(f));

  it('tanpa permintaan: tidak satu pun dari tiga field, dan kontak klien tidak dibaca', async () => {
    none(await scheduleFromLink(TOKEN, input, NOW));
    none(await scheduleFromLink(TOKEN, input, NOW, { register: false }));
    expect(store.findWpUserContact).not.toHaveBeenCalled();
  });

  it('tanpa permintaan, jawaban cadangan: professionalId ada, data register tidak', async () => {
    view.purchaseView.mockRejectedValue(new Error('db'));
    const r = await scheduleFromLink(TOKEN, input, NOW);
    expect(r).toMatchObject({ id: PUR, professionalId: 34 });
    none(r);
    expect(store.findWpUserContact).not.toHaveBeenCalled();
  });

  it('diminta: appointmentId, appointmentToken, dan klien janji yang baru dibuat', async () => {
    const r = await scheduleFromLink(TOKEN, input, NOW, REGISTER);
    expect(r).toEqual({ id: PUR, appointmentId: 950, appointmentToken: signAppointmentToken(950), client: { name: 'Ada', email: 'ada@contoh.test' } });
    expect(verifyAppointmentIdToken(r.appointmentToken!)).toBe(950);
    expect(store.findWpUserContact).toHaveBeenCalledWith(522);
  });

  it('diminta, tampilan gagal dibangun: token, klien, dan professionalId tetap ada di jawaban cadangan', async () => {
    view.purchaseView.mockRejectedValue(new Error('db'));
    expect(await scheduleFromLink(TOKEN, input, NOW, REGISTER)).toMatchObject({
      professionalId: 34, appointmentId: 950, appointmentToken: signAppointmentToken(950), client: { name: 'Ada', email: 'ada@contoh.test' },
    });
  });

  it('tanpa kontak atau galat baca: string kosong, sesi tetap terjadwal', async () => {
    store.findWpUserContact.mockResolvedValueOnce(null);
    expect((await scheduleFromLink(TOKEN, input, NOW, REGISTER)).client).toEqual({ name: '', email: '' });
    store.findWpUserContact.mockRejectedValueOnce(new Error('db'));
    expect((await scheduleFromLink(TOKEN, input, NOW, REGISTER)).client).toEqual({ name: '', email: '' });
  });

  it('nama dan email klien tidak ditulis ke log mana pun, juga saat tampilan gagal dibangun', async () => {
    view.purchaseView.mockRejectedValue(new Error('db'));
    await scheduleFromLink(TOKEN, input, NOW, REGISTER);
    const logged = JSON.stringify(Object.values(log.logging).flatMap((f) => f.mock.calls));
    expect(logged).not.toContain('Ada');
    expect(logged).not.toContain('ada@contoh.test');
  });

  it('GET tautan dan batal tidak pernah membawa data register', async () => {
    repo.findPurchaseByTokenHash.mockResolvedValue(purchase({}, [{ id: 's1', appointmentId: 950n, status: 'scheduled' }]));
    sessions.findSessionById.mockResolvedValue({ id: 950, status: SESSION_STATUS.BOOKED, slotDate: '2026-12-11', startTime: '10:00:00', timezone: 'Asia/Jakarta' });
    none((await linkView(TOKEN, NOW))!);
    none(await cancelFromLink(TOKEN, 950, NOW));
    expect(store.findWpUserContact).not.toHaveBeenCalled();
  });
});
