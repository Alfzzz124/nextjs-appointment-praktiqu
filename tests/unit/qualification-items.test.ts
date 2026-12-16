import { describe, expect, it } from 'vitest';
import { qualificationItemsOf } from '@/repositories/wp/doctors.repo';

describe('qualificationItemsOf', () => {
  it('reads KiviCare rows {degree, university, year, file} and keeps the file', () => {
    expect(qualificationItemsOf([{ degree: 'S2 Profesi', university: 'UI', year: '2006', file: '1234' }])).toEqual([
      { degree: 'S2 Profesi', university: 'UI', year: '2006', file: '1234' },
    ]);
  });

  it('keeps a bare string from older writes as the degree', () => {
    expect(qualificationItemsOf(['S1 Psikologi'])).toEqual([{ degree: 'S1 Psikologi', university: '', year: '', file: '' }]);
  });

  it('keeps a legacy year as text, and rows without a degree when the university is set', () => {
    expect(qualificationItemsOf([{ university: 'UI', file: '7' }, { degree: 'S3', year: '' }, { degree: 'S2', year: '2010-2014' }])).toEqual([
      { degree: '', university: 'UI', year: '', file: '7' },
      { degree: 'S3', university: '', year: '', file: '' },
      { degree: 'S2', university: '', year: '2010-2014', file: '' },
    ]);
  });

  it('drops rows with neither degree nor university, and non-rows', () => {
    expect(qualificationItemsOf([{ year: '2010', file: '9' }, { degree: ' ', university: '' }, null, {}])).toEqual([]);
  });

  it('keeps file only as a string or number; anything else becomes empty', () => {
    expect(qualificationItemsOf([
      { degree: 'A', file: 12 }, { degree: 'B', file: { id: 1 } }, { degree: 'C', file: ['x'] }, { degree: 'D', file: true },
    ]).map((q) => q.file)).toEqual(['12', '', '', '']);
  });

  it("treats KiviCare's empty string as none", () => {
    expect(qualificationItemsOf('')).toEqual([]);
  });
});
