/**
 * "Kontrak API staf" (rencana BE fase 3) = tipe TS staff-view / staff.service = skema zod OpenAPI.
 * Skema .strict(): field yang ditambah di tipe tapi tidak di skema (atau sebaliknya) gagal di sini.
 */
import { describe, expect, it } from 'vitest';
import type { LinkScheduled } from '@/services/packages/link.service';
import {
  linkScheduledResponseSchema,
  purchaseCreatedResponseSchema,
  purchaseResponseSchema,
  reconcileResponseSchema,
} from '@/services/packages/public-validation';
import type { PurchaseCreated } from '@/services/packages/purchase.service';
import type { QuotaPurchase } from '@/services/packages/staff.service';
import type { PurchaseView } from '@/services/packages/view';
import type { StaffPurchaseDetail } from '@/services/packages/staff-view';
import {
  packageQuotaResponseSchema,
  quotaPurchaseSchema,
  resendLinkResponseSchema,
  staffCancelResponseSchema,
  staffPurchaseDetailSchema,
  staffPurchaseListResponseSchema,
  staffPurchaseResponseSchema,
  staffPurchaseRowSchema,
  staffScheduledResponseSchema,
} from '@/services/packages/staff-validation';

const detail: StaffPurchaseDetail = {
  id: 'clpembelian000000000000001',
  buyer: { patientId: 522, name: 'Ada Lovelace', email: 'ada@contoh.test', mobile: null },
  packageId: 'clpaket0000000000000000001',
  packageName: 'Paket Terapi 4 Sesi',
  professional: { id: 34, name: 'Dianda' },
  clinic: { id: 4, name: 'Klinik Uji' },
  status: 'active',
  createdAt: '2026-12-01T02:00:00.000Z',
  purchasedAt: '2026-12-01T03:00:00.000Z',
  expiresAt: '2027-03-01T16:59:59.999Z',
  cancelledAt: null,
  cancelReason: null,
  currency: 'IDR',
  price: 1500000,
  priceUsd: null,
  items: [{ id: 'clpitem0000000000000000001', serviceName: 'Konseling Individu', durationMinutes: 60, quantity: 4, used: 3, remaining: 1, available: true }],
  totalSessions: 4,
  remainingSessions: 1,
  refundStatus: 'NONE',
  refundAmount: null,
  sessions: [
    {
      appointmentId: 901, purchaseItemId: 'clpitem0000000000000000001', serviceName: 'Konseling Individu',
      date: '2026-12-10', startTime: '09:00', appointmentStatus: 'CHECK_OUT', quotaStatus: 'consumed', origin: 'staff',
      amount: '375000', createdAt: '2026-12-02T00:00:00.000Z', resolvedAt: '2026-12-10T03:00:00.000Z',
    },
  ],
  refund: { status: 'NONE', amount: null, note: null, refundedAt: null, closedBy: null },
  refundPreview: '750000',
  lastDate: '2027-02-16',
};

const quota: QuotaPurchase = {
  purchaseId: 'clpembelian000000000000001',
  packageName: 'Paket Terapi 4 Sesi',
  professional: { id: 34, name: 'Dianda' },
  clinicId: 4,
  expiresAt: null,
  lastDate: '2027-02-16',
  items: [{ purchaseItemId: 'clpitem0000000000000000001', mappingId: 502, serviceId: 3002, serviceName: 'Konseling Individu', durationMinutes: 60, quantity: 4, remaining: 1 }],
};

describe('kontrak API staf', () => {
  it('rincian lolos skema strict', () => {
    expect(staffPurchaseDetailSchema.parse(detail)).toEqual(detail);
  });
  it('baris = rincian tanpa field khusus rincian', () => {
    const { sessions: _s, refund: _r, refundPreview: _p, lastDate: _l, ...row } = detail;
    expect(staffPurchaseRowSchema.parse(row)).toEqual(row);
  });
  it('kuota lolos skema strict', () => {
    expect(quotaPurchaseSchema.parse(quota)).toEqual(quota);
  });
  it('field asing ditolak', () => {
    expect(() => staffPurchaseDetailSchema.parse({ ...detail, extra: 1 })).toThrow();
    expect(() => quotaPurchaseSchema.parse({ ...quota, items: [{ ...quota.items[0], extra: 1 }] })).toThrow();
  });
});

const view: PurchaseView = {
  id: 'clpembelian000000000000001',
  status: 'active',
  packageName: 'Paket Terapi 4 Sesi',
  professionalName: 'Dianda',
  professionalId: 34,
  clinicId: 4,
  currency: 'IDR',
  price: 1500000,
  priceUsd: null,
  validityDays: 90,
  purchasedAt: '2026-12-01T03:00:00.000Z',
  expiresAt: '2027-03-01T16:59:59.999Z',
  lastDate: '2027-02-16',
  canSchedule: true,
  cancelCutoffHours: 24,
  items: [{ id: 'clpitem0000000000000000001', serviceName: 'Konseling Individu', durationMinutes: 60, quantity: 4, remaining: 3, available: true }],
  sessions: [
    {
      appointmentId: 901, purchaseItemId: 'clpitem0000000000000000001', serviceName: 'Konseling Individu',
      date: '2026-12-10', startTime: '09:00', status: 'scheduled', appointmentStatus: 'BOOKED', approval: null, cancellable: true,
    },
  ],
};

/* Skema publik tidak strict: parse membuang field yang tidak dikenal, jadi toEqual menangkap field yang belum ditulis. */
describe('kontrak respons publik paket', () => {
  it('PurchaseView membawa professionalId', () => {
    expect(purchaseResponseSchema.parse({ data: view })).toEqual({ data: view });
  });

  it('checkout: appointmentToken per sesi, opsional (hanya sesi origin checkout)', () => {
    const created: PurchaseCreated = {
      ...view,
      sessions: [{ ...view.sessions[0], appointmentToken: 'OTAx.abc' }, { ...view.sessions[0], appointmentId: 902 }],
      paymentToken: 'pt',
      paymentMethods: ['xendit'],
      usd: null,
    };
    expect(purchaseCreatedResponseSchema.parse({ data: created })).toEqual({ data: created });
  });

  it('tautan: field register ada dengan header, tidak ada tanpanya', () => {
    const plain: LinkScheduled = view;
    const register: LinkScheduled = {
      ...view,
      appointmentId: 901,
      appointmentToken: 'OTAx.abc',
      client: { name: 'Ada Lovelace', email: 'ada@contoh.test' },
    };
    expect(linkScheduledResponseSchema.parse({ data: plain })).toEqual({ data: plain });
    expect(linkScheduledResponseSchema.parse({ data: register })).toEqual({ data: register });
  });

  it('rekonsiliasi membawa tiga angka fase 3', () => {
    const data = { checked: 1, returned: 0, consumed: 0, confirmed: 0, unpaidCancelled: 0, expired: 2, remindersSent: 3, completed: 4, failed: 0 };
    expect(reconcileResponseSchema.parse({ data })).toEqual({ data });
  });
});

describe('kontrak amplop respons staf', () => {
  it('daftar, batal, janji dari kuota, kuota, kirim ulang', () => {
    const { sessions: _s, refund: _r, refundPreview: _p, lastDate: _l, ...row } = detail;
    const cases = [
      [staffPurchaseListResponseSchema, { data: [row], pagination: { currentPage: 1, totalPages: 1, totalItems: 1, itemsPerPage: 50 } }],
      [staffPurchaseResponseSchema, { data: detail }],
      [staffCancelResponseSchema, { data: detail, meta: { failedAppointmentIds: [950] } }],
      [staffScheduledResponseSchema, { data: { appointmentId: 9512, appointmentToken: 'OTUxMg.abc', purchase: detail } }],
      [packageQuotaResponseSchema, { data: [quota] }],
      [resendLinkResponseSchema, { data: { sentTo: 'ada@contoh.test' } }],
    ] as const;
    for (const [schema, body] of cases) expect(schema.parse(body)).toEqual(body);
  });
});
