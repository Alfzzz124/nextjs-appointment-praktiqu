/**
 * When the approval reminder job runs and what it does (spec §4.4). Pure functions:
 * every scenario is a fixed clock, so the arithmetic is pinned exactly.
 */
import { describe, expect, it } from 'vitest';
import { firstReminderAt, isOverdue, planReminder } from '@/services/approval/schedule';

const HOUR = 3_600_000;
const T0 = new Date('2026-10-20T03:00:00.000Z');
const at = (hours: number) => new Date(T0.getTime() + hours * HOUR);

describe('firstReminderAt', () => {
  it('a session three days out: the first run is a day later', () => {
    expect(firstReminderAt(T0, at(72))).toEqual(at(24));
  });

  it('a session 30 hours out: the first run is when it gets within a day', () => {
    expect(firstReminderAt(T0, at(30))).toEqual(at(6));
  });

  it('a session within a day: runs in a minute, so the admin hears at once', () => {
    expect(firstReminderAt(T0, at(10))).toEqual(new Date(T0.getTime() + 60_000));
  });

  it('a session with no start time: a day later', () => {
    expect(firstReminderAt(T0, null)).toEqual(at(24));
  });
});

describe('planReminder', () => {
  it('72 h out, first run: reminds, escalates, runs again a day later', () => {
    expect(
      planReminder({ now: at(24), startsAt: at(72), requestedAt: T0, lastReminderAt: null, escalatedAt: null }),
    ).toEqual({ remindProfessional: true, escalate: true, pushAdmins: true, nextRunAt: at(48) });
  });

  it('72 h out, second run: reminds again, does not escalate twice, then stops', () => {
    expect(
      planReminder({ now: at(48), startsAt: at(72), requestedAt: T0, lastReminderAt: at(24), escalatedAt: at(24) }),
    ).toEqual({ remindProfessional: true, escalate: false, pushAdmins: false, nextRunAt: null });
  });

  it('30 h out, run at the 24 h mark: escalates (start within a day), no second reminder yet', () => {
    expect(
      planReminder({ now: at(6), startsAt: at(30), requestedAt: T0, lastReminderAt: null, escalatedAt: null }),
    ).toEqual({ remindProfessional: false, escalate: true, pushAdmins: true, nextRunAt: null });
  });

  it('10 h out, run a minute after the request: mails the admin, whose phone hears at one hour', () => {
    const now = new Date(T0.getTime() + 60_000);
    expect(
      planReminder({ now, startsAt: at(10), requestedAt: T0, lastReminderAt: null, escalatedAt: null }),
    ).toEqual({ remindProfessional: false, escalate: true, pushAdmins: false, nextRunAt: at(1) });
  });

  it('started already: nothing', () => {
    expect(
      planReminder({ now: at(5), startsAt: at(5), requestedAt: T0, lastReminderAt: null, escalatedAt: null }),
    ).toEqual({ remindProfessional: false, escalate: false, pushAdmins: false, nextRunAt: null });
  });

  it('a reminder 19 h ago is too recent to repeat', () => {
    const plan = planReminder({ now: at(43), startsAt: at(200), requestedAt: T0, lastReminderAt: at(24), escalatedAt: at(24) });
    expect(plan.remindProfessional).toBe(false);
    expect(plan.nextRunAt).toEqual(at(67));
  });

  /** Every run of one request nobody answers, until the job stops. `startsAt` may move, as when the session is rescheduled. */
  function unanswered(startsAt: (now: Date) => Date) {
    const mailed: number[] = [];
    const pushed: number[] = [];
    let lastReminderAt: Date | null = null;
    let escalatedAt: Date | null = null;
    let now: Date | null = firstReminderAt(T0, startsAt(T0));
    for (let run = 0; now && run < 20; run++) {
      const plan = planReminder({ now, startsAt: startsAt(now), requestedAt: T0, lastReminderAt, escalatedAt });
      const hours = (now.getTime() - T0.getTime()) / HOUR;
      if (plan.remindProfessional) lastReminderAt = now;
      if (plan.escalate) {
        escalatedAt = now;
        mailed.push(hours);
      }
      if (plan.pushAdmins) pushed.push(hours);
      now = plan.nextRunAt;
    }
    return { mailed, pushed };
  }

  it.each([1.5, 3, 8, 20, 23, 24, 24.5, 24.99, 25, 26, 30, 48, 72])(
    'nobody answers, %s h out: the admin gets one mail and one push, the push no sooner than an hour after the request',
    (hours) => {
      const { mailed, pushed } = unanswered(() => at(hours));
      expect(mailed).toHaveLength(1);
      expect(pushed).toHaveLength(1);
      expect(pushed[0]).toBeGreaterThanOrEqual(1);
      expect(pushed[0]).toBeLessThan(hours);
    },
  );

  it('the session starts within the hour: only the mail', () => {
    expect(unanswered(() => at(0.9))).toEqual({ mailed: [1 / 60], pushed: [] });
  });

  it.each([
    ['before the first run', 0, 30],
    ['before the hour, to a day later', 0.5, 30],
    ['before the hour, to next week', 0.5, 200],
    ['after the hour', 1.5, 200],
  ])('a session 8 h out, moved %s: still one mail and one push', (_when, movedAt, hours) => {
    const { mailed, pushed } = unanswered((now) => (now >= at(movedAt) ? at(hours) : at(8)));
    expect([mailed.length, pushed.length]).toEqual([1, 1]);
  });

  it('a run a moment before the hour comes back for it', () => {
    const now = new Date(at(1).getTime() - 5);
    const plan = planReminder({ now, startsAt: at(8), requestedAt: T0, lastReminderAt: null, escalatedAt: at(0.02) });
    expect([plan.pushAdmins, plan.nextRunAt]).toEqual([false, at(1)]);
  });
});

describe('isOverdue', () => {
  it('only when the start has passed', () => {
    expect(isOverdue(at(1), T0)).toBe(false);
    expect(isOverdue(T0, T0)).toBe(true);
    expect(isOverdue(null, T0)).toBe(false);
  });
});
