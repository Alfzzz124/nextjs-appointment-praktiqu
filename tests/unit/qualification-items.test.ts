import { describe, expect, it } from 'vitest';
import { qualificationItemsOf } from '@/repositories/wp/doctors.repo';

describe('qualificationItemsOf', () => {
  it('reads KiviCare rows {degree, university, year, file}', () => {
    expect(qualificationItemsOf([{ degree: 'S2 Profesi', university: 'UI', year: '2006', file: '' }])).toEqual([
      { degree: 'S2 Profesi', university: 'UI', year: 2006 },
    ]);
  });

  it('keeps a bare string from older writes as the degree', () => {
    expect(qualificationItemsOf(['S1 Psikologi'])).toEqual([{ degree: 'S1 Psikologi', university: '', year: null }]);
  });

  it('drops rows without a degree; a missing or non-numeric year is null', () => {
    expect(qualificationItemsOf([{ university: 'UI' }, { degree: 'S3', year: '' }, { degree: 'S2', year: 'dua ribu' }, null])).toEqual([
      { degree: 'S3', university: '', year: null },
      { degree: 'S2', university: '', year: null },
    ]);
  });

  it("treats KiviCare's empty string as none", () => {
    expect(qualificationItemsOf('')).toEqual([]);
  });
});
