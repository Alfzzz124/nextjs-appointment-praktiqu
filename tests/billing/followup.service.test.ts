import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

// The real sender (which only logs without RESEND_API_KEY), with its calls recorded.
vi.mock('@/lib/email', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/email')>();
  return { ...actual, sendEmail: vi.fn(actual.sendEmail) };
});

import { assertTestDb, seedFollowupChain, seedFollowup, seedPatient, cleanup, useIdBlock } from './fixtures';
import { prisma } from '@/lib/db';
import { sendEmail } from '@/lib/email';
import {
  createChain, getChain, createFollowup, getFollowup, listFollowups,
  completeFollowup, bulkSetFollowupStatus, listDueFollowups, listActivity,
  createReminder, sendReminderNow,
} from '@/services/billing/followup.service';

const { BASE } = useIdBlock('billing/followup.service.test.ts');

const CLINIC = BASE + 1, DOCTOR = BASE + 2, PATIENT = BASE + 3;
const OTHER_DOCTOR = BASE + 12;

// KcActor shapes (see encounter.service.test.ts). SUPER_ADMIN → null scope.
const kcSuper = { actor: { id: 'a', role: 'SUPER_ADMIN', practiceId: null }, wpUserId: BigInt(DOCTOR), clinicId: BigInt(CLINIC) } as any;
const kcPro = { actor: { id: 'p', role: 'PROFESSIONAL', practiceId: null }, wpUserId: BigInt(DOCTOR), clinicId: BigInt(CLINIC) } as any;
// scope objects mirror followupScopeFor()
const scopeSuper = null;
const scopePro = { doctorId: BigInt(DOCTOR) };
const scopeOtherPro = { doctorId: BigInt(OTHER_DOCTOR) };

describe('followup.service', () => {
  beforeAll(async () => {
    assertTestDb();
    await cleanup();

    // sendReminderNow reads the patient's email from wp_users. Nothing seeded that row,
    // so the reminder test could only ever fail with "Patient has no email address on
    // file". cleanup() removes it again via the TEST_MARKER range.
    await prisma.$executeRawUnsafe(
      `INSERT INTO wp_users (ID, user_login, user_pass, user_nicename, display_name, user_email, user_url, user_registered, user_activation_key, user_status)
       VALUES (?, ?, '', ?, ?, ?, '', NOW(), '', 0)`,
      PATIENT, `patient${PATIENT}`, `patient${PATIENT}`, 'Followup Patient', `patient${PATIENT}@test.local`,
    );
  });
  afterAll(cleanup);

  it('createChain → createFollowup enforces chain_id + in-scope chain', async () => {
    const chain = await createChain({ patientId: PATIENT, doctorId: DOCTOR, clinicId: CLINIC }, kcSuper);
    expect(chain.id).toBeGreaterThan(0);

    const { id } = await createFollowup({
      chainId: chain.id, patientId: PATIENT, doctorId: DOCTOR, clinicId: CLINIC,
      reason: 'BP check', priority: 'routine',
      suggestedDate: '2026-07-10 09:00:00', suggestedDeadline: '2026-07-20 09:00:00',
    }, kcSuper);
    expect(id).toBeGreaterThan(0);

    const got = await getFollowup(id, scopeSuper);
    expect(got.chain_id).toBe(chain.id);
    expect(got.status).toBe('pending');

    // assertChainInScope: a PROFESSIONAL not owning the chain's doctor cannot create in it.
    const otherChain = await seedFollowupChain({ id: BASE + 20, clinicId: CLINIC, doctorId: OTHER_DOCTOR, patientId: PATIENT });
    await expect(createFollowup({
      chainId: otherChain.id, patientId: PATIENT,
      reason: 'x', priority: 'routine',
      suggestedDate: '2026-07-10 09:00:00', suggestedDeadline: '2026-07-20 09:00:00',
    }, kcPro)).rejects.toThrow();
  });

  it('list/get is scoped by doctor_id for PROFESSIONAL', async () => {
    const chain = await seedFollowupChain({ id: BASE + 30, clinicId: CLINIC, doctorId: DOCTOR, patientId: PATIENT });
    const f = await seedFollowup({ id: BASE + 31, chainId: chain.id, clinicId: CLINIC, doctorId: DOCTOR, patientId: PATIENT });

    const mine = await listFollowups({ page: 1, perPage: 10 } as any, scopePro);
    expect(mine.followups.some((x) => x.id === Number(f.id))).toBe(true);

    // Another doctor's scope cannot see it.
    const theirs = await listFollowups({ page: 1, perPage: 10 } as any, scopeOtherPro);
    expect(theirs.followups.some((x) => x.id === Number(f.id))).toBe(false);
    await expect(getFollowup(Number(f.id), scopeOtherPro)).rejects.toThrow();
  });

  it('completeFollowup sets status/completed_at_utc and writes an activity_log row', async () => {
    const chain = await seedFollowupChain({ id: BASE + 40, clinicId: CLINIC, doctorId: DOCTOR, patientId: PATIENT });
    const f = await seedFollowup({ id: BASE + 41, chainId: chain.id, clinicId: CLINIC, doctorId: DOCTOR, patientId: PATIENT });

    await completeFollowup(Number(f.id), 'done', kcSuper, scopeSuper);
    const got = await getFollowup(Number(f.id), scopeSuper);
    expect(got.status).toBe('completed');
    expect(got.completed_at_utc).toBeTruthy();

    const { activity } = await listActivity(Number(f.id), scopeSuper);
    expect(activity.some((a) => a.action === 'completed' && a.new_status === 'completed')).toBe(true);
  });

  it('bulkSetFollowupStatus updates only in-scope rows', async () => {
    const chain = await seedFollowupChain({ id: BASE + 50, clinicId: CLINIC, doctorId: DOCTOR, patientId: PATIENT });
    const a = await seedFollowup({ id: BASE + 51, chainId: chain.id, clinicId: CLINIC, doctorId: DOCTOR, patientId: PATIENT });
    const b = await seedFollowup({ id: BASE + 52, chainId: chain.id, clinicId: CLINIC, doctorId: OTHER_DOCTOR, patientId: PATIENT });

    const n = await bulkSetFollowupStatus([Number(a.id), Number(b.id)], 'scheduled', 'batch', kcPro, scopePro);
    expect(n).toBe(1); // only the DOCTOR-owned row
    expect((await getFollowup(Number(a.id), scopeSuper)).status).toBe('scheduled');
    expect((await getFollowup(Number(b.id), scopeSuper)).status).toBe('pending');
  });

  it('listDueFollowups returns pending followups past their deadline', async () => {
    const chain = await seedFollowupChain({ id: BASE + 60, clinicId: CLINIC, doctorId: DOCTOR, patientId: PATIENT });
    const due = await seedFollowup({
      id: BASE + 61, chainId: chain.id, clinicId: CLINIC, doctorId: DOCTOR, patientId: PATIENT,
      status: 'pending', suggestedDeadline: '2020-01-01 09:00:00',
    });
    const notDue = await seedFollowup({
      id: BASE + 62, chainId: chain.id, clinicId: CLINIC, doctorId: DOCTOR, patientId: PATIENT,
      status: 'pending', suggestedDeadline: '2099-01-01 09:00:00',
    });

    const { followups } = await listDueFollowups(kcSuper, scopeSuper);
    expect(followups.some((x) => x.id === Number(due.id))).toBe(true);
    expect(followups.some((x) => x.id === Number(notDue.id))).toBe(false);
  });

  it('createReminder + sendReminderNow: email dev-logs ok and marks processed_at', async () => {
    const chain = await seedFollowupChain({ id: BASE + 70, clinicId: CLINIC, doctorId: DOCTOR, patientId: PATIENT });
    const f = await seedFollowup({ id: BASE + 71, chainId: chain.id, clinicId: CLINIC, doctorId: DOCTOR, patientId: PATIENT });

    const { id: reminderId } = await createReminder(
      Number(f.id), { reminderType: 'deadline', offsetDays: 0, channel: 'email' }, scopeSuper,
    );
    expect(reminderId).toBeGreaterThan(0);

    // sendEmail dev-logs without RESEND_API_KEY and never throws → sent >= 1.
    const res = await sendReminderNow(Number(f.id), kcSuper, scopeSuper);
    expect(res.sent).toBeGreaterThanOrEqual(1);

    const { reminders } = await import('@/services/billing/followup.service').then((m) => m.listReminders(Number(f.id), scopeSuper));
    expect(reminders.find((r) => r.id === reminderId)?.processed_at).toBeTruthy();
  });

  it('sendReminderNow throws KcError 501 for an sms reminder', async () => {
    const chain = await seedFollowupChain({ id: BASE + 80, clinicId: CLINIC, doctorId: DOCTOR, patientId: PATIENT });
    const f = await seedFollowup({ id: BASE + 81, chainId: chain.id, clinicId: CLINIC, doctorId: DOCTOR, patientId: PATIENT });
    await createReminder(Number(f.id), { reminderType: 'sms-alert', offsetDays: 0, channel: 'sms' }, scopeSuper);

    await expect(sendReminderNow(Number(f.id), kcSuper, scopeSuper)).rejects.toMatchObject({ httpStatus: 501 });
  });

  it('sendReminderNow puts the reason, client name and clinic name in the email as text, not HTML', async () => {
    const clinicId = BASE + 90, patientId = BASE + 91;
    await prisma.kcClinic.create({
      data: { id: BigInt(clinicId), name: 'Klinik <i>Damai</i>', clinicAdminId: 0n, clinicLogo: 0n, status: 1, createdAt: new Date() } as any,
    });
    await seedPatient({ id: patientId, name: 'Ani <u>Putri</u>' });
    const chain = await seedFollowupChain({ id: BASE + 92, clinicId, doctorId: DOCTOR, patientId });
    const reason = '<a href="https://evil.test">Klik di sini</a>';
    const f = await seedFollowup({ id: BASE + 93, chainId: chain.id, clinicId, doctorId: DOCTOR, patientId, reason });

    vi.mocked(sendEmail).mockClear();
    await sendReminderNow(Number(f.id), kcSuper, scopeSuper);

    const { html, text } = vi.mocked(sendEmail).mock.calls[0][0];
    expect(html).toContain('&lt;a href=&quot;https://evil.test&quot;&gt;Klik di sini&lt;/a&gt;');
    // The template's own paragraphs are the only markup left.
    expect(html.replace(/<\/?p>/g, '')).not.toMatch(/[<>]/);
    // The plain-text part is never rendered as HTML, so it keeps what was typed.
    expect(text).toContain(reason);
  });
});
