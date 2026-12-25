// src/services/packages/reminders.ts
/**
 * Email pengingat masa berlaku paket (spec 2026-12-18 §3). Dikirim rekonsiliasi per jam; penandanya
 * (reminder14SentAt / reminder3SentAt) diisi pemanggil SETELAH kirim berhasil. Tautannya sama dengan
 * email konfirmasi (token deterministik per pembelian).
 */
import { sendEmail } from '@/lib/email';
import { logging } from '@/lib/logging';
import { professionalNameOf } from '@/lib/professional-name';
import { scheduleTokenFor } from '@/lib/public/package-token';
import { getPublicAppUrl } from '@/lib/public-url';
import { DEFAULT_TIMEZONE } from '@/lib/time';
import type { PurchaseRow } from '@/repositories/package-purchases.repo';
import { findDoctorById } from '@/repositories/wp/doctors.repo';
import { findPatientLanguage } from '@/repositories/wp/patient-language.repo';
import { findWpUserContact } from '@/services/approval/store';
import { formatWaktu } from '@/services/session/reminder-email';
import { buildPackageReminderEmail } from './emails';
import { remainingSessions } from './policy';

export type ReminderDelivery = 'sent' | 'no_email' | 'failed';

/** Tidak pernah melempar. */
export async function deliverPackageReminder(purchase: PurchaseRow): Promise<ReminderDelivery> {
  try {
    if (!purchase.expiresAt) return 'failed';
    const contact = await findWpUserContact(Number(purchase.patientId));
    if (!contact) {
      await logging.warn('package: klien tanpa email — pengingat masa berlaku tidak terkirim', {
        resource: 'package_purchase',
        resourceId: purchase.id,
      });
      return 'no_email';
    }
    const doctor = await findDoctorById(purchase.doctorId);
    const tz = doctor?.timezone || DEFAULT_TIMEZONE;
    const language = await findPatientLanguage(Number(purchase.patientId));
    const built = buildPackageReminderEmail(
      {
        clientName: contact.name,
        packageName: purchase.packageName,
        professionalName: professionalNameOf(doctor),
        expiresOn: formatWaktu(purchase.expiresAt, tz, language).tanggal,
        remaining: remainingSessions(purchase.items),
        link: `${getPublicAppUrl()}/paket/${scheduleTokenFor(purchase.id)}`,
      },
      language,
    );
    const sent = await sendEmail({ to: contact.email, subject: built.subject, html: built.html, text: built.text, template: 'package_reminder' });
    if (sent && sent.ok === false) {
      await logging.error('package: email pengingat paket ditolak pengirim', sent, { resource: 'package_purchase', resourceId: purchase.id });
      return 'failed';
    }
    return 'sent';
  } catch (err) {
    await logging.error('package: email pengingat paket gagal', err, { resource: 'package_purchase', resourceId: purchase.id });
    return 'failed';
  }
}
