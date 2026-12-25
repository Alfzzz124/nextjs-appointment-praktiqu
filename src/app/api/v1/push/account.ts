import { NextResponse } from 'next/server';
import type { Actor } from '@/lib/auth';
import { KcError } from '@/lib/kc-response';
import { forbidden } from '@/lib/problem-details';
import { resolveKcActor } from '@/services/billing/kc-actor';
import { PUSH_ROLES, type PushRole } from '@/services/push/store';

const refuse = (detail: string) => ({ response: NextResponse.json(forbidden('forbidden', detail), { status: 403 }) });

/** Peran yang menerima notifikasi. Super admin dan klien tidak menerima apa pun, jadi tidak bisa mendaftar. */
export function pushRole(actor: Actor): { role: PushRole } | { response: NextResponse } {
  const role = PUSH_ROLES.find((r) => r === actor.role);
  return role ? { role } : refuse('Notifikasi hanya untuk psikolog, admin klinik, dan resepsionis');
}

/** Akun WordPress pemanggil beserta perannya: pemilik perangkat yang disimpan atau dihapus. */
export async function pushAccount(actor: Actor): Promise<{ wpUserId: number; role: PushRole } | { response: NextResponse }> {
  const allowed = pushRole(actor);
  if ('response' in allowed) return allowed;
  try {
    return { wpUserId: Number((await resolveKcActor(actor)).wpUserId), role: allowed.role };
  } catch (err) {
    if (err instanceof KcError) return refuse(err.message);
    throw err;
  }
}
