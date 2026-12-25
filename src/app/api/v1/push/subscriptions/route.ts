/** POST /api/v1/push/subscriptions — simpan atau perbarui satu perangkat pemanggil (spec 2026-12-24-notifikasi-push §10). */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import { badRequest, serviceUnavailable, validationError } from '@/lib/problem-details';
import { checkPushEndpoint } from '@/services/push/endpoint';
import { TEST_MESSAGE } from '@/services/push/messages';
import { sendToDevice } from '@/services/push/send';
import { saveDevice } from '@/services/push/store';
import { subscribeBodySchema } from '@/services/push/validation';
import { pushConfig } from '@/services/push/vapid';
import { toFieldErrors } from '@/services/service-catalog/validation';
import { pushAccount } from '../account';

export const dynamic = 'force-dynamic';

const invalid = (fields: Record<string, string[]>) =>
  NextResponse.json(validationError('validation_failed', 'Data langganan tidak sah', undefined, fields), { status: 422 });

export const POST = withAuth(async (req: NextRequest, { actor }) => {
  const account = await pushAccount(actor);
  if ('response' in account) return account.response;

  const cfg = pushConfig();
  if (!cfg) {
    return NextResponse.json(serviceUnavailable('push_not_configured', 'Notifikasi belum dipasang di server'), { status: 503 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(badRequest('invalid_json', 'Badan permintaan harus JSON'), { status: 400 });
  }
  const parsed = subscribeBodySchema.safeParse(body);
  if (!parsed.success) return invalid(toFieldErrors(parsed.error));
  const { endpoint, keys, userAgent, test } = parsed.data;

  const checked = checkPushEndpoint(endpoint);
  if (checked.ok === false) {
    return checked.reason === 'invalid'
      ? invalid({ endpoint: ['harus alamat https dari browser'] })
      : NextResponse.json(validationError('push_service_unsupported', 'Browser ini memakai layanan notifikasi yang belum didukung'), { status: 422 });
  }

  const device = await saveDevice({ ...account, endpoint, p256dh: keys.p256dh, auth: keys.auth, userAgent: userAgent ?? null });
  if (!test) return NextResponse.json({ data: { test: null } });

  const outcome = await sendToDevice(cfg, device, { ...TEST_MESSAGE, tag: 'uji', url: '/dashboard/notifikasi/buka', ttlSeconds: 60 });
  return NextResponse.json({ data: { test: outcome === 'sent' ? 'sent' : 'failed' } });
});
