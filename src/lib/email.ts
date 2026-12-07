/**
 * Email delivery — Resend integration (transactional, free tier).
 *
 * Env: `RESEND_API_KEY`. If absent (dev), we log a structured
 * `email.delivery_failed` event and return `{ ok: true }` so password-reset
 * flow never reveals whether an email was actually sent (no user
 * enumeration, per U8 of the spec).
 */

import { audit } from '@/services/audit';

export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  text?: string;
  template?: string;
  attachments?: { filename: string; content: string }[];
}

export interface SendEmailResult {
  ok: boolean;
  messageId?: string;
  error?: string;
}

const FROM = process.env.EMAIL_FROM ?? 'noreply@praktiqu.local';
const RESEND_API_KEY = process.env.RESEND_API_KEY ?? '';

/** Send a transactional email. Falls back to console.log in dev. */
export async function sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
  if (!RESEND_API_KEY) {
    // Dev fallback — never throw; ensure no-enumeration guarantee.
    // Redacted by default: the OTP email puts the sign-in code in `subject`
    // (readable from a phone notification), so logging `subject`/`text` here
    // would write the code to the log in plain text, breaking the guarantee
    // that the code is never stored or logged — only its SHA-256 hash is.
    // Opt into the full payload locally via EMAIL_DEV_LOG_BODY=true, read at
    // call time (not module load) so it isn't baked in at build time.
    const logBody = process.env.EMAIL_DEV_LOG_BODY === 'true';
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        level: 'INFO',
        event: 'email.dev_fallback',
        to: input.to,
        template: input.template ?? null,
        timestamp: new Date().toISOString(),
        ...(logBody ? { subject: input.subject, text: input.text ?? null } : {}),
      }),
    );
    return { ok: true };
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      // A resent identical email (same OTP retry, same reminder) must reach Resend,
      // not Next's data cache.
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: FROM,
        to: input.to,
        subject: input.subject,
        html: input.html,
        text: input.text ?? '',
        attachments: input.attachments ?? undefined,
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => res.statusText);
      await audit.emailDeliveryFailed({
        to: input.to,
        template: input.template ?? 'unknown',
        error: text,
        timestamp: new Date().toISOString(),
      });
      return { ok: false, error: text };
    }
    const json = (await res.json().catch(() => ({}))) as { id?: string };
    return { ok: true, messageId: json.id };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await audit.emailDeliveryFailed({
      to: input.to,
      template: input.template ?? 'unknown',
      error: message,
      timestamp: new Date().toISOString(),
    });
    return { ok: false, error: message };
  }
}

/**
 * Conservative "is this one address" check — not RFC 5322. It exists because
 * `to` fields (here and at the Resend boundary) accept a bare string with no
 * further validation, and a comma- or semicolon-joined list of addresses is
 * still `typeof 'string'`. Anywhere a single recipient is a security
 * invariant (e.g. redirecting a clinical document), a plain `typeof` check
 * is not enough — this is. Whitespace is rejected everywhere (including
 * padding) because it too can separate addresses in some mail tooling, and a
 * padded address is not one we should send to.
 */
export function isSingleEmailAddress(value: string): boolean {
  if (/[,;\s]/.test(value)) return false;
  const at = value.indexOf('@');
  if (at <= 0 || at !== value.lastIndexOf('@')) return false;
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (!local) return false;
  if (!domain || domain.startsWith('.') || domain.endsWith('.')) return false;
  if (!domain.includes('.')) return false;
  const labels = domain.split('.');
  return labels.every((label) => label.length > 0 && !/^-|-$/.test(label));
}

/** Build a password-reset email. */
export function buildPasswordResetEmail(input: {
  appUrl: string;
  resetToken: string;
  ttlMinutes: number;
}): { subject: string; html: string; text: string } {
  const link = `${input.appUrl}/reset-password?token=${encodeURIComponent(input.resetToken)}`;
  return {
    subject: 'Reset your PraktiQU password',
    html: `<p>We received a request to reset your password.</p>
<p>This link expires in ${input.ttlMinutes} minutes.</p>
<p><a href="${link}">Reset your password</a></p>
<p>If you didn't request this, you can safely ignore this email.</p>`,
    text: `Reset your password: ${link} (expires in ${input.ttlMinutes} minutes)`,
  };
}

/** Build a sign-in code email. No link: a code mail that also contains a link teaches
 *  people to click links in mail that asks for credentials. */
export function buildOtpEmail(input: {
  code: string;
  ttlMinutes: number;
}): { subject: string; html: string; text: string } {
  return {
    subject: `${input.code} is your PraktiQU sign-in code`,
    html: `<p>Your PraktiQU sign-in code is:</p>
<p style="font-size:28px;font-weight:bold;letter-spacing:4px">${input.code}</p>
<p>It expires in ${input.ttlMinutes} minutes.</p>
<p>If you didn't try to sign in, you can ignore this email.</p>`,
    text: `Your PraktiQU sign-in code is ${input.code}. It expires in ${input.ttlMinutes} minutes. If you didn't try to sign in, you can ignore this email.`,
  };
}
