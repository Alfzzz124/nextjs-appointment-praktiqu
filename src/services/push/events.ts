/**
 * Kejadian yang dikabarkan lewat notifikasi, satu fungsi per kejadian (spec 2026-12-24-notifikasi-push
 * §6 untuk siapa menerima apa, §8 untuk teksnya). Nomor di komentar adalah nomor baris di §6.
 *
 * Dipanggil dengan `void` sesudah perubahannya tersimpan. Tidak satu pun melempar, dan tidak satu pun
 * menyentuh basis data selama env VAPID kosong, jadi pemanggilnya tidak perlu tahu fitur ini menyala
 * atau tidak. Yang harus dijaga pemanggil hanya satu: mengabarkan sekali, oleh pihak yang benar-benar
 * mengubah statusnya.
 */
import { prisma } from '@/lib/db';
import { logging } from '@/lib/logging';
import { professionalNameOf } from '@/lib/professional-name';
import { signApprovalToken } from '@/lib/public/approval-token';
import { SESSION_QUOTA_STATUS, type PurchaseRow } from '@/repositories/package-purchases.repo';
import { findDoctorById } from '@/repositories/wp/doctors.repo';
import { findSessionById, listSessionsByIds, SESSION_STATUS, type SessionRow } from '@/repositories/wp/sessions.repo';
import { APPROVAL_STATE, findApprovals } from '@/services/approval/store';
import { sessionStartsAtUtc } from '@/services/session/reminder-schedule';
import { formatWhen, toClinic, toProfessional, withClinicName, type Cause, type Party, type Text } from './messages';
import { findRecipients, type PushActor, type Recipient, type Subject } from './recipients';
import { deliver, type PushMessage } from './send';
import type { PushRole } from './store';
import { pushConfig } from './vapid';

export type { PushActor };

const EVERYONE: readonly PushRole[] = ['PROFESSIONAL', 'CLINIC_ADMIN', 'RECEPTIONIST'];
const CLINIC: readonly PushRole[] = ['CLINIC_ADMIN', 'RECEPTIONIST'];

/** Yang ditulis ke satu orang. Null berarti kejadian ini tidak dikabarkan kepadanya. */
type Note = Omit<PushMessage, keyof Text> & { text: Text };

interface Announcement<S extends Subject> {
  subjects: S[];
  roles: readonly PushRole[];
  actor: PushActor | null;
  note: (r: Recipient<S>) => Note | null;
}

/** Menjalankan satu kejadian dari awal sampai terkirim, dan menelan semua kegagalannya. */
async function announce<S extends Subject>(
  event: { kind: string; resource: string; resourceId: string },
  prepare: () => Announcement<S> | null | Promise<Announcement<S> | null>,
): Promise<void> {
  try {
    const cfg = pushConfig();
    if (!cfg) return;
    const a = await prepare();
    if (!a || a.subjects.length === 0) return;
    const items = (await findRecipients(a.subjects, a.roles, a.actor)).flatMap((r) => {
      const note = a.note(r);
      if (!note) return [];
      const { text, url, ...rest } = note;
      const message: PushMessage = { ...rest, ...withClinicName(text, r.clinicName), url: addressFor(r.role, url) };
      return r.devices.map((device) => ({ device, message }));
    });
    await deliver(cfg, event, items);
  } catch (err) {
    await logging.error(`push: kabar ${event.kind} gagal`, err, { resource: event.resource, resourceId: event.resourceId });
  }
}

/* ------------------------------------------------------------------ */
/* Waktu, tag, tujuan                                                  */
/* ------------------------------------------------------------------ */

const MAX_TTL = 3 * 86_400;

/** Jam mulai janji, atau null bila tidak lengkap atau zona waktunya rusak. */
function startOf(row: SessionRow): Date | null {
  const startsAt = sessionStartsAtUtc(row);
  return startsAt && !Number.isNaN(startsAt.getTime()) ? startsAt : null;
}
const whenOf = (row: SessionRow): string | null => formatWhen(startOf(row), row.timezone);

/** Hanya janji yang belum mulai yang dikabarkan; uang selalu dikabarkan. */
function isUpcoming(row: SessionRow): boolean {
  const startsAt = startOf(row);
  return startsAt !== null && startsAt.getTime() > Date.now();
}

/** Sampai janji terakhirnya mulai: kabar yang basi tidak perlu sampai. */
function ttlUntilStart(rows: SessionRow[]): number {
  const seconds = Math.max(...rows.map((r) => ((startOf(r)?.getTime() ?? 0) - Date.now()) / 1000));
  return Math.floor(Math.min(MAX_TTL, Math.max(60, seconds)));
}

const byStart = (a: SessionRow, b: SessionRow): number => (startOf(a)?.getTime() ?? 0) - (startOf(b)?.getTime() ?? 0);

const OPEN_PAGE = '/dashboard/notifikasi/buka';

/** Halaman tujuan, lewat rute frontend yang memindahkan klinik aktif bila perlu (spec §12). */
function pageFor(ke: 'janji' | 'persetujuan' | 'refund' | 'paket' | 'tagihan', o: { id?: number | string; clinicId?: number } = {}): string {
  const query = new URLSearchParams({ ke });
  if (o.id !== undefined) query.set('id', String(o.id));
  if (o.clinicId) query.set('klinik', String(o.clinicId));
  return `${OPEN_PAGE}?${query}`;
}

/** Sesi login sering sudah habis saat notifikasinya diketuk, dan portal masuk psikolog lain dari portal staf. */
const addressFor = (role: PushRole, url: string): string =>
  role === 'PROFESSIONAL' && url.startsWith(OPEN_PAGE) ? `${url}&untuk=psikolog` : url;

/** Halaman setujui/tolak tanpa login, sama dengan tautan di email (`approvalActionLink`). */
const approvalPage = (row: SessionRow): string =>
  `/persetujuan/t/${signApprovalToken({ appointmentId: row.id, doctorWpUserId: row.professionalId })}`;

const sessionTag = (row: SessionRow): string => `sesi-${row.id}`;
const sessionRef = (kind: string, row: SessionRow) => ({ kind, resource: 'session', resourceId: String(row.id) });

function partyOf(role: string): Party {
  if (role === 'PROFESSIONAL') return 'psikolog';
  if (role === 'CLIENT') return 'klien';
  return 'klinik';
}

/** Kabar tentang satu janji yang belum mulai, hanya untuk psikolognya. */
function toItsProfessional(row: SessionRow, actor: PushActor | null, text: (when: string | null) => Text, url = pageFor('janji', { id: row.id })) {
  if (!isUpcoming(row)) return null;
  return {
    subjects: [row],
    roles: ['PROFESSIONAL'] as const,
    actor,
    note: (): Note => ({ text: text(whenOf(row)), tag: sessionTag(row), url, ttlSeconds: ttlUntilStart([row]) }),
  };
}

/* ------------------------------------------------------------------ */
/* Booking dan pembayaran                                              */
/* ------------------------------------------------------------------ */

/** 1, 2. Booking online yang baru lunas. `free`: order Rp 0, jadi klinik tidak membaca "Pembayaran masuk". */
export async function pushPaidBooking(row: SessionRow, o: { awaitingApproval: boolean; free: boolean }): Promise<void> {
  await announce(sessionRef('paid_booking', row), () => ({
    subjects: [row],
    roles: EVERYONE,
    actor: null,
    note: (r) => {
      if (r.role !== 'PROFESSIONAL') {
        return {
          text: toClinic.paid(whenOf(row), row.professionalName, o),
          tag: sessionTag(row),
          url: pageFor('janji', { id: row.id, clinicId: row.clinicId }),
          ttlSeconds: MAX_TTL,
        };
      }
      if (!isUpcoming(row)) return null;
      return {
        text: o.awaitingApproval ? toProfessional.approvalNeeded(whenOf(row)) : toProfessional.newBooking(whenOf(row)),
        tag: sessionTag(row),
        url: o.awaitingApproval ? approvalPage(row) : pageFor('janji', { id: row.id }),
        ttlSeconds: ttlUntilStart([row]),
      };
    },
  }));
}

/** 3. Janji Manual yang baru dibuat staf. Diam bila statusnya sudah berubah: "belum lunas" tidak lagi benar. */
export async function pushManualBooking(appointmentId: number, actor: PushActor): Promise<void> {
  await announce({ kind: 'manual_booking', resource: 'session', resourceId: String(appointmentId) }, async () => {
    const row = await findSessionById(appointmentId);
    if (!row || row.status !== SESSION_STATUS.PENDING) return null;
    return toItsProfessional(row, actor, (when) => toProfessional.newBooking(when, 'manual'));
  });
}

/** 4, 17. Janji yang menunggu persetujuan, tanpa pembayaran online yang perlu dikabarkan ke klinik. */
export async function pushApprovalRequested(row: SessionRow, actor: PushActor | null = null): Promise<void> {
  await announce(sessionRef('approval_requested', row), () => toItsProfessional(row, actor, toProfessional.approvalNeeded, approvalPage(row)));
}

/** 5, 8. Janji yang ditandai lunas atau disetujui oleh staf. */
export async function pushConfirmed(row: SessionRow, actor: PushActor, reason: 'paid' | 'approved'): Promise<void> {
  await announce(sessionRef('confirmed', row), () => toItsProfessional(row, actor, (when) => toProfessional.confirmed(when, reason)));
}

/** 6, 7, 17. Sesi yang langsung terjadwal: dibuat staf, atau dijadwalkan klien dari paketnya. */
export async function pushNewSession(row: SessionRow, by: 'client' | 'staff', actor: PushActor | null = null): Promise<void> {
  await announce(sessionRef('new_session', row), () =>
    toItsProfessional(row, actor, (when) => toProfessional.newBooking(when, by === 'staff' ? 'staff' : undefined)),
  );
}

/** 14. Psikolognya belum menjawab. */
export async function pushApprovalUnanswered(row: SessionRow): Promise<void> {
  await announce(sessionRef('approval_unanswered', row), () => ({
    subjects: isUpcoming(row) ? [row] : [],
    roles: ['CLINIC_ADMIN'],
    actor: null,
    note: () => ({
      text: toClinic.approvalUnanswered(whenOf(row), row.professionalName),
      tag: sessionTag(row),
      url: pageFor('persetujuan', { id: row.id, clinicId: row.clinicId }),
      ttlSeconds: ttlUntilStart([row]),
    }),
  }));
}

/* ------------------------------------------------------------------ */
/* Batal, ditolak, pindah                                              */
/* ------------------------------------------------------------------ */

type Cancelled = SessionRow & { refundOwed: boolean };

/**
 * Kabar pembatalan untuk satu orang: satu janji ditulis lengkap, beberapa sekaligus dihitung. Hanya admin
 * yang membaca soal refund; bagi yang lain janji yang sudah lewat tidak perlu dikabarkan lagi.
 */
function cancellationNote(r: Recipient<Cancelled>, cause: Cause, batchTag: string): Note | null {
  const isAdmin = r.role === 'CLINIC_ADMIN';
  const rows = r.subjects.filter((s) => isUpcoming(s) || (isAdmin && s.refundOwed)).sort(byStart);
  if (rows.length === 0) return null;
  const refunds = isAdmin ? rows.filter((s) => s.refundOwed).length : 0;
  const [first] = rows;
  const clinicIds = new Set(rows.map((s) => s.clinicId));
  const at = r.role !== 'PROFESSIONAL' && clinicIds.size === 1 ? { clinicId: first.clinicId } : {};
  const ttlSeconds = refunds > 0 ? MAX_TTL : ttlUntilStart(rows);

  if (rows.length === 1) {
    const when = whenOf(first);
    const url = pageFor(refunds > 0 ? 'refund' : 'janji', { id: first.id, ...at });
    if (refunds > 0) return { text: toClinic.refund(when, first.professionalName, cause), tag: `refund-${sessionTag(first)}`, url, ttlSeconds };
    const text = r.role === 'PROFESSIONAL' ? toProfessional.cancelled(when, cause) : toClinic.cancelled(when, first.professionalName, cause);
    return { text, tag: sessionTag(first), url, ttlSeconds };
  }

  const text =
    r.role === 'PROFESSIONAL'
      ? toProfessional.cancelledMany(rows.length, whenOf(first), cause)
      : toClinic.cancelledMany(rows.length, rows.map((s) => s.professionalName), refunds);
  return { text, tag: batchTag, url: pageFor(refunds > 0 ? 'refund' : 'janji', at), ttlSeconds };
}

/** 10, 11. Janji yang batal. Beberapa sekaligus menjadi satu kabar per orang. */
export async function pushCancelled(items: { row: SessionRow; refundOwed: boolean }[], by: PushActor, cause?: 'unpaid'): Promise<void> {
  await announce({ kind: 'cancelled', resource: 'session', resourceId: items.length === 1 ? String(items[0].row.id) : 'bulk' }, () => ({
    subjects: items.map(({ row, refundOwed }): Cancelled => ({ ...row, refundOwed })),
    roles: EVERYONE,
    actor: by,
    note: (r) => cancellationNote(r, cause === 'unpaid' ? { kind: 'unpaid' } : { kind: 'cancelled', by: partyOf(by.role) }, `massal-${Date.now()}`),
  }));
}

/** 9. Permintaan persetujuan yang ditolak. */
export async function pushRejected(row: SessionRow, actor: PushActor, refundOwed: boolean): Promise<void> {
  await announce(sessionRef('rejected', row), () => ({
    subjects: [{ ...row, refundOwed }],
    roles: EVERYONE,
    actor,
    note: (r) => cancellationNote(r, { kind: 'rejected', by: partyOf(actor.role) }, sessionTag(row)),
  }));
}

/** 12. Uangnya baru masuk setelah janjinya batal. */
export async function pushPaidAfterCancel(row: SessionRow): Promise<void> {
  await announce(sessionRef('paid_after_cancel', row), () => ({
    subjects: [{ ...row, refundOwed: true }],
    roles: ['CLINIC_ADMIN'],
    actor: null,
    note: (r) => cancellationNote(r, { kind: 'paid-late' }, sessionTag(row)),
  }));
}

/** 13. Jadwal dipindah. `row` sudah memuat jadwal barunya. */
export async function pushMoved(row: SessionRow, previous: Date | null, actor: PushActor): Promise<void> {
  await announce(sessionRef('moved', row), () => ({
    subjects: isUpcoming(row) ? [row] : [],
    roles: EVERYONE,
    actor,
    note: (r) => {
      const from = formatWhen(previous, row.timezone);
      const isProfessional = r.role === 'PROFESSIONAL';
      return {
        text: isProfessional ? toProfessional.moved(from, whenOf(row)) : toClinic.moved(from, whenOf(row), row.professionalName),
        tag: sessionTag(row),
        url: pageFor('janji', { id: row.id, ...(isProfessional ? {} : { clinicId: row.clinicId }) }),
        ttlSeconds: ttlUntilStart([row]),
      };
    },
  }));
}

/* ------------------------------------------------------------------ */
/* Paket sesi dan tagihan                                              */
/* ------------------------------------------------------------------ */

const purchaseSubject = (p: PurchaseRow): Subject => ({ professionalId: Number(p.doctorId), clinicId: Number(p.clinicId) });
const purchaseTag = (p: PurchaseRow): string => `paket-${p.id}`;
const purchaseRef = (kind: string, p: PurchaseRow) => ({ kind, resource: 'package_purchase', resourceId: p.id });

/** Kabar uang tentang satu pembelian paket, untuk pihak klinik. */
const purchaseNote = (p: PurchaseRow, text: Text, tag: string): Note => ({
  text,
  tag,
  url: pageFor('paket', { id: p.id, clinicId: Number(p.clinicId) }),
  ttlSeconds: MAX_TTL,
});

const professionalName = async (wpUserId: bigint): Promise<string> => professionalNameOf(await findDoctorById(wpUserId));

/**
 * 15, 16. Paket yang baru lunas: klinik menerima kabar uangnya, psikolog satu kabar untuk semua sesi
 * awalnya. Dipanggil sesudah sesi awal itu dikonfirmasi, hanya oleh pemenang `activatePurchase`.
 */
export async function pushPackageActivated(purchase: PurchaseRow, free: boolean): Promise<void> {
  await announce(purchaseRef('package_paid', purchase), async () => {
    const ids = purchase.items.flatMap((i) => i.sessions).filter((s) => s.status === SESSION_QUOTA_STATUS.SCHEDULED).map((s) => Number(s.appointmentId));
    const rows = ids.length > 0 ? await listSessionsByIds(ids) : [];
    const upcoming = rows.filter((r) => r.status !== SESSION_STATUS.CANCELLED && isUpcoming(r)).sort(byStart);
    const approvals = await findApprovals(upcoming.map((r) => r.id));
    const isAwaiting = (r: SessionRow) => approvals.get(r.id)?.state === APPROVAL_STATE.AWAITING;
    const name = await professionalName(purchase.doctorId);

    return {
      subjects: [purchaseSubject(purchase)],
      roles: EVERYONE,
      actor: null,
      note: (r) => {
        if (r.role !== 'PROFESSIONAL') return purchaseNote(purchase, toClinic.packagePaid(name, free), purchaseTag(purchase));
        if (upcoming.length === 0) return null;
        const [first] = upcoming;
        const ttlSeconds = ttlUntilStart(upcoming);
        if (upcoming.length === 1) {
          return isAwaiting(first)
            ? { text: toProfessional.approvalNeeded(whenOf(first)), tag: sessionTag(first), url: approvalPage(first), ttlSeconds }
            : { text: toProfessional.newBooking(whenOf(first)), tag: sessionTag(first), url: pageFor('janji', { id: first.id }), ttlSeconds };
        }
        const awaiting = upcoming.filter(isAwaiting).length;
        return {
          text: toProfessional.newSessions(upcoming.length, whenOf(first), awaiting),
          tag: purchaseTag(purchase),
          url: pageFor(awaiting > 0 ? 'persetujuan' : 'janji'),
          ttlSeconds,
        };
      },
    };
  });
}

/**
 * 18. Pembelian aktif yang dibatalkan staf. `rows`: janji yang dilepas karenanya, termasuk yang gagal
 * dibatalkan saat itu, karena sapuan per jam menyelesaikannya tanpa kabar lagi.
 */
export async function pushPackageCancelled(purchase: PurchaseRow, rows: SessionRow[], refundOwed: boolean, actor: PushActor): Promise<void> {
  await announce(purchaseRef('package_cancelled', purchase), async () => {
    const cause: Cause = { kind: 'cancelled', by: partyOf(actor.role) };
    const released = rows.map((row): Cancelled => ({ ...row, refundOwed: false }));
    const name = refundOwed ? await professionalName(purchase.doctorId) : '';
    return {
      subjects: [purchaseSubject(purchase)],
      roles: EVERYONE,
      actor,
      note: (r) =>
        refundOwed && r.role === 'CLINIC_ADMIN'
          ? purchaseNote(purchase, toClinic.packageRefund(name, cause), `refund-${purchaseTag(purchase)}`)
          : cancellationNote({ ...r, subjects: released }, cause, purchaseTag(purchase)),
    };
  });
}

/** 19. Uangnya baru masuk setelah pembelian paketnya batal. */
export async function pushPackagePaidAfterCancel(purchase: PurchaseRow): Promise<void> {
  await announce(purchaseRef('package_paid_after_cancel', purchase), async () => {
    const text = toClinic.packageRefund(await professionalName(purchase.doctorId), { kind: 'paid-late' });
    return {
      subjects: [purchaseSubject(purchase)],
      roles: ['CLINIC_ADMIN'],
      actor: null,
      note: () => purchaseNote(purchase, text, `refund-${purchaseTag(purchase)}`),
    };
  });
}

/** 20. Tagihan sesi yang dibayar online. */
export async function pushBillPaid(billId: number): Promise<void> {
  await announce({ kind: 'bill_paid', resource: 'bill', resourceId: String(billId) }, async () => {
    const bill = await prisma.kcBill.findUnique({ where: { id: BigInt(billId) }, select: { encounterId: true } });
    const encounter = bill
      ? await prisma.kcPatientEncounter.findUnique({ where: { id: bill.encounterId }, select: { doctorId: true, clinicId: true } })
      : null;
    if (!encounter) return null;
    const clinicId = Number(encounter.clinicId);
    const text = toClinic.billPaid(await professionalName(encounter.doctorId));
    return {
      subjects: [{ professionalId: Number(encounter.doctorId), clinicId }],
      roles: CLINIC,
      actor: null,
      note: () => ({ text, tag: `tagihan-${billId}`, url: pageFor('tagihan', { id: billId, clinicId }), ttlSeconds: MAX_TTL }),
    };
  });
}
