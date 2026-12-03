import { describe, expect, it } from 'vitest';
import { DAFTAR } from '../../scripts/maintenance/daftar';
import { URUTAN_AREA } from '../../scripts/maintenance/kontrak';

describe('DAFTAR', () => {
  it('berisi 28 item dengan id unik', () => {
    expect(DAFTAR).toHaveLength(28);
    expect(new Set(DAFTAR.map((i) => i.id)).size).toBe(28);
  });

  it('huruf pertama id sama dengan area, dan urut per area', () => {
    for (const i of DAFTAR) expect(i.id[0]).toBe(i.area);
    const urutanArea = DAFTAR.map((i) => URUTAN_AREA.indexOf(i.area));
    expect([...urutanArea].sort((a, b) => a - b)).toEqual(urutanArea);
  });

  it('setiap item punya judul dan alasan', () => {
    for (const i of DAFTAR) {
      expect(i.judul.length).toBeGreaterThan(5);
      expect(i.alasan.endsWith('.')).toBe(true);
    }
  });

  it('item kritis sesuai spec §5', () => {
    const kritis = DAFTAR.filter((i) => i.kritis).map((i) => i.id);
    expect(kritis).toEqual(['A1', 'A2', 'A3', 'B1', 'B2', 'B3', 'B5', 'P1', 'P3', 'P4', 'G3', 'J1', 'J2', 'D2', 'S4']);
  });
});
