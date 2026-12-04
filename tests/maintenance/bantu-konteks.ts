import { muatConfig } from '../../scripts/maintenance/config';
import type { Konteks } from '../../scripts/maintenance/runner';

export function buatKonteks(sebagian: Partial<Konteks> = {}): Konteks {
  return {
    config: muatConfig({ TEST_CLINIC_ID: '45', PLUGIN_VERSION: '1.8.6', DISK_LIMIT_GB: '100' }),
    sql: {},
    berkas: {},
    mainHash: null,
    mingguLalu: null,
    sekarang: new Date('2026-12-07T01:00:00Z'),
    masalahSumber: { sql: null, berkas: null, git: null },
    ...sebagian,
  };
}
