// Idempotency keys for public booking.
//
// The gateway gives up at ~8 seconds while the write carries on, so a caller whose
// POST times out cannot tell "the booking landed" from "the booking was lost". The
// front end currently guesses by re-reading /slots and asking whether the slot is
// still offered — a guess that is wrong whenever a slot disappears for some reason
// other than being taken (its time passed; later, the professional blocked it in
// Google Calendar). With a key there is nothing to guess: replaying it returns the
// same appointment instead of creating a second one.

import { createHash } from 'node:crypto';
import { prisma } from '@/lib/prisma';

/**
 * How long an unfinished claim is believed to be running.
 *
 * Longer than the slowest legitimate write (the gateway gives up at ~8 s and the write
 * itself is a few seconds more), so anything older was abandoned: its process was
 * restarted or killed mid-request. Without a bound such a key answered
 * `booking_in_progress` forever, and the retry the key exists for could never book.
 */
export const IN_PROGRESS_STALE_MS = 2 * 60_000;

export type ClaimResult =
  /** The caller owns this key and should carry out the booking. */
  | { kind: 'claimed' }
  /** This key already booked something; hand back that appointment. */
  | { kind: 'replay'; appointmentId: number; packagePurchaseId?: string }
  /** Another attempt holds this key right now. */
  | { kind: 'in_progress' }
  /** This key was used for a different booking. Answering it would be a lie. */
  | { kind: 'fingerprint_mismatch' };

/**
 * Stable hash of a request body.
 *
 * Key order must not matter — JSON.stringify alone would make `{a,b}` and `{b,a}`
 * different bookings — and `undefined` is dropped so an optional field left out
 * matches one sent as undefined.
 */
export function fingerprintOf(input: unknown): string {
  return createHash('sha256').update(canonical(input)).digest('hex');
}

/**
 * Fingerprint of a public booking request — what makes two requests "the same booking".
 *
 * `holdKey` is left out. It is a ticket for the slot, not part of the booking: a caller
 * retrying after a timeout takes a FRESH hold first (the old one may have expired or
 * been consumed by the very write that timed out). Fingerprinting it made exactly that
 * retry — the one this mechanism exists for — answer 422 idempotency_key_reused
 * instead of replaying the booking that had landed. Everything that identifies the
 * booking (who, with whom, which service, when) still counts.
 */
export function bookingFingerprintOf(input: Record<string, unknown>): string {
  const { holdKey: _ticket, ...booking } = input;
  return fingerprintOf(booking);
}

function canonical(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  const entries = Object.entries(v as Record<string, unknown>)
    .filter(([, val]) => val !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, val]) => `${JSON.stringify(k)}:${canonical(val)}`).join(',')}}`;
}

/**
 * Finds the appointment a request already wrote, or null. Supplied by the route, which
 * knows what identifies the booking (professional, date, start, client email); this
 * file only knows the key.
 */
export type FindWrittenAppointment = () => Promise<number | null>;

/**
 * Take ownership of a key, or learn why you cannot.
 *
 * The INSERT is the lock: concurrent attempts race for the primary key and exactly
 * one wins. The loser reads the row to find out whether the winner is still working
 * or already finished.
 *
 * A claim older than IN_PROGRESS_STALE_MS that never finished belongs to a process that
 * died. It is taken over — after `findWritten` confirms that process did not get as far
 * as writing the booking, since a second write would double-book.
 */
export async function claimIdempotencyKey(
  key: string,
  fingerprint: string,
  findWritten?: FindWrittenAppointment,
): Promise<ClaimResult> {
  return claim(key, fingerprint, findWritten, 0);
}

async function claim(
  key: string,
  fingerprint: string,
  findWritten: FindWrittenAppointment | undefined,
  // Guards the one legitimate re-read, below.
  attempt: number,
): Promise<ClaimResult> {
  // createMany+skipDuplicates rather than create-and-catch: losing the race is the
  // normal path here, and `create` would throw and have Prisma log a constraint
  // violation every time two attempts collide. On MySQL this is INSERT IGNORE, so
  // it stays one atomic statement.
  //
  // createdAt is set here, from the same clock the staleness test below reads, rather
  // than left to the column default: this is what tells a live claim from a dead one.
  const { count } = await prisma.bookingIdempotencyKey.createMany({
    data: [{ key, fingerprint, createdAt: new Date() }],
    skipDuplicates: true,
  });
  if (count === 1) return { kind: 'claimed' };

  const existing = await prisma.bookingIdempotencyKey.findUnique({ where: { key } });
  if (!existing) {
    // The holder released it between our INSERT being ignored and this read — the key is
    // free again. Retry once; looping here would spin against a pathological caller.
    if (attempt >= 1) return { kind: 'in_progress' };
    return claim(key, fingerprint, findWritten, attempt + 1);
  }

  // Checked before the in-flight test: a mismatched body is wrong to answer either
  // way, and saying "in progress" would invite the caller to retry into the same wall.
  if (existing.fingerprint !== fingerprint) return { kind: 'fingerprint_mismatch' };
  // Paket sesi (spec 2026-12-08 §3): kunci pembelian paket menyimpan id pembelian, bukan janji.
  if (existing.packagePurchaseId) {
    return { kind: 'replay', appointmentId: 0, packagePurchaseId: existing.packagePurchaseId };
  }
  if (existing.appointmentId !== null) {
    return { kind: 'replay', appointmentId: existing.appointmentId };
  }

  const staleBefore = new Date(Date.now() - IN_PROGRESS_STALE_MS);
  if (existing.createdAt >= staleBefore) return { kind: 'in_progress' };

  // Abandoned. Did the dead attempt write the booking before it died? Not knowing is
  // not a licence to write again, so a failed lookup leaves the key as it was.
  let written: number | null = null;
  if (findWritten) {
    try {
      written = await findWritten();
    } catch (err) {
      console.error('[booking-idempotency] could not check for an already-written booking', err);
      return { kind: 'in_progress' };
    }
  }
  if (written !== null) {
    await prisma.bookingIdempotencyKey.updateMany({
      where: { key, appointmentId: null },
      data: { appointmentId: written, completedAt: new Date() },
    });
    return { kind: 'replay', appointmentId: written };
  }

  // Conditional on the claim still being the stale one, so of two simultaneous
  // takeovers the first moves createdAt forward and the second matches nothing.
  const { count: taken } = await prisma.bookingIdempotencyKey.updateMany({
    where: { key, appointmentId: null, createdAt: { lt: staleBefore } },
    data: { createdAt: new Date() },
  });
  return taken === 1 ? { kind: 'claimed' } : { kind: 'in_progress' };
}

/** Record which appointment this key produced, so a replay can return it. */
export async function completeIdempotencyKey(key: string, appointmentId: number): Promise<void> {
  await prisma.bookingIdempotencyKey.update({
    where: { key },
    data: { appointmentId, completedAt: new Date() },
  });
}

/**
 * Give the key back after a failed attempt, so an honest retry can claim it.
 *
 * Failures are not recorded: the caller's reason for retrying is that nothing was
 * written, and holding the key would deny exactly that retry.
 */
export async function releaseIdempotencyKey(key: string): Promise<void> {
  await prisma.bookingIdempotencyKey.deleteMany({ where: { key, appointmentId: null } });
}

/** Catat pembelian paket yang dihasilkan kunci ini, supaya replay mengembalikannya. */
export async function completeIdempotencyKeyForPurchase(key: string, purchaseId: string): Promise<void> {
  await prisma.bookingIdempotencyKey.update({
    where: { key },
    data: { packagePurchaseId: purchaseId, completedAt: new Date() },
  });
}
