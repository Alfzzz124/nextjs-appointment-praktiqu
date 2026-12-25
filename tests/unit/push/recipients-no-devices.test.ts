/**
 * Selama belum ada yang menyalakan notifikasi, setiap booking dan pembatalan hanya menambah satu
 * pertanyaan ke basis data (spec 2026-12-24-notifikasi-push §7).
 */
import { expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ devicesFor: vi.fn() }));
vi.mock('@/services/push/store', () => store);
vi.mock('@/lib/db', () => ({
  prisma: new Proxy({}, { get: (_, name) => { throw new Error(`basis data disentuh: ${String(name)}`); } }),
}));

import { findRecipients } from '@/services/push/recipients';

const JANJI = { professionalId: 34, clinicId: 4 };

it('tanpa perangkat terdaftar tidak ada pertanyaan lain, juga tidak untuk mengenali pelakunya', async () => {
  store.devicesFor.mockResolvedValue([]);
  expect(await findRecipients([JANJI], ['PROFESSIONAL', 'CLINIC_ADMIN', 'RECEPTIONIST'], { role: 'CLINIC_ADMIN', userId: 'u_admin' })).toEqual([]);
  expect(store.devicesFor).toHaveBeenCalledWith({ professionals: [34], staff: true });
});

it('hanya menanyakan pihak yang perlu, dan setiap psikolog sekali', async () => {
  store.devicesFor.mockResolvedValue([]);
  await findRecipients([JANJI, JANJI], ['PROFESSIONAL'], null);
  expect(store.devicesFor).toHaveBeenLastCalledWith({ professionals: [34], staff: false });
  await findRecipients([JANJI], ['CLINIC_ADMIN'], null);
  expect(store.devicesFor).toHaveBeenLastCalledWith({ professionals: [], staff: true });
});
