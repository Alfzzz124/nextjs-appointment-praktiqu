import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bacaMingguLalu } from '../../scripts/maintenance/arsip';

describe('bacaMingguLalu', () => {
  it('membaca hasil.json dari folder tanggal terakhir sebelum tanggal ini', () => {
    const dir = mkdtempSync(join(tmpdir(), 'arsip-'));
    for (const [tgl, id] of [['2026-11-23', 'X'], ['2026-11-30', 'Y'], ['2026-12-07', 'Z']]) {
      mkdirSync(join(dir, tgl));
      writeFileSync(join(dir, tgl, 'hasil.json'), JSON.stringify({ hasil: [{ id }] }));
    }
    mkdirSync(join(dir, 'bukan-tanggal'));
    expect(bacaMingguLalu(dir, '2026-12-07')).toEqual([{ id: 'Y' }]);
  });

  it('null bila folder tidak ada atau tidak ada minggu sebelumnya', () => {
    expect(bacaMingguLalu('/tidak/ada', '2026-12-07')).toBeNull();
    const dir = mkdtempSync(join(tmpdir(), 'arsip-'));
    expect(bacaMingguLalu(dir, '2026-12-07')).toBeNull();
  });
});
