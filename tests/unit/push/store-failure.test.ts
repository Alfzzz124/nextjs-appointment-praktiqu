/**
 * Mengganti kata sandi atau menghapus akun memanggil `forgetDevices`. Tabelnya bisa belum ada (SQL
 * dijalankan terpisah dari rilis kodenya) atau basis datanya sibuk; keduanya tidak boleh menggagalkan
 * pekerjaan pemanggilnya.
 */
import { expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ prisma: { pushSubscription: { deleteMany: vi.fn() } } }));
vi.mock('@/lib/db', () => db);
const log = vi.hoisted(() => ({ logging: { warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import { forgetDevices } from '@/services/push/store';

it('forgetDevices mencatat kegagalannya dan tetap selesai', async () => {
  db.prisma.pushSubscription.deleteMany.mockRejectedValue(new Error("Table 'push_subscriptions' doesn't exist"));
  await expect(forgetDevices(34)).resolves.toBeUndefined();
  expect(log.logging.warn).toHaveBeenCalledTimes(1);
  expect(log.logging.warn.mock.calls[0][1]).toMatchObject({ metadata: { wpUserId: 34 } });
});
