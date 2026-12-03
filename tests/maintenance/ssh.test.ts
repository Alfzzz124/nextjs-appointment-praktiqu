import { describe, expect, it } from 'vitest';
import { pesanSsh } from '../../scripts/maintenance/sumber/ssh';

describe('pesanSsh', () => {
  it('kode 0 -> null', () => {
    expect(pesanSsh({ stdout: '', stderr: '', kode: 0 })).toBeNull();
  });
  it('255 -> menyebut WARP', () => {
    expect(pesanSsh({ stdout: '', stderr: 'timeout', kode: 255 })).toContain('WARP');
  });
  it('kode lain -> menyebut kodenya', () => {
    expect(pesanSsh({ stdout: '', stderr: 'x', kode: 1 })).toContain('kode 1');
  });
  it('stderr tidak pernah masuk pesan', () => {
    const rahasia = "ERROR 1045 Access denied for user 'u580667380_abc'";
    expect(pesanSsh({ stdout: '', stderr: rahasia, kode: 1 })).not.toContain('u580667380');
    expect(pesanSsh({ stdout: '', stderr: rahasia, kode: 255 })).not.toContain('u580667380');
  });
});
