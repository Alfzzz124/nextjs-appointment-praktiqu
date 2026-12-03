/**
 * Membaca bahasa pasien dari wp_usermeta. Dipakai pengirim email latar, jadi ia tidak
 * boleh melempar: kalau bacaannya gagal, email tetap terkirim dalam bahasa Indonesia —
 * lebih baik daripada tidak terkirim sama sekali.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ prisma: { $queryRawUnsafe: vi.fn() } }));
vi.mock('@/lib/db', () => db);

import { findPatientLanguage } from '@/repositories/wp/patient-language.repo';

beforeEach(() => db.prisma.$queryRawUnsafe.mockReset());

describe('findPatientLanguage', () => {
  it('reads praktiqu_lang for that user', async () => {
    db.prisma.$queryRawUnsafe.mockResolvedValue([{ meta_value: 'en' }]);

    expect(await findPatientLanguage(522)).toBe('en');
    const [sql, ...params] = db.prisma.$queryRawUnsafe.mock.calls[0];
    expect(sql).toMatch(/FROM wp_usermeta/);
    expect(params).toEqual([522, 'praktiqu_lang']);
  });

  it('no meta, an odd value or a failed read: Indonesian', async () => {
    db.prisma.$queryRawUnsafe.mockResolvedValueOnce([]);
    expect(await findPatientLanguage(522)).toBe('id');

    db.prisma.$queryRawUnsafe.mockResolvedValueOnce([{ meta_value: 'fr' }]);
    expect(await findPatientLanguage(522)).toBe('id');

    db.prisma.$queryRawUnsafe.mockRejectedValueOnce(new Error('Too many connections'));
    expect(await findPatientLanguage(522)).toBe('id');
  });

  it('does not query for a missing patient id', async () => {
    expect(await findPatientLanguage(0)).toBe('id');
    expect(db.prisma.$queryRawUnsafe).not.toHaveBeenCalled();
  });
});
