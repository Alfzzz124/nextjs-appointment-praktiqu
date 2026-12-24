/**
 * Galat bisnis paket sesi. Rute yang menerjemahkannya ke HTTP; service melemparnya sebagai
 * objek biasa, sama seperti `ServiceCatalogError` di katalog layanan.
 */
export type PackageError =
  | { _tag: 'validation'; errors: Record<string, string[]> }
  | { _tag: 'not_found'; code?: string; message?: string }
  | { _tag: 'forbidden'; code: string; message: string }
  | { _tag: 'bad_request'; code: string; message: string }
  | { _tag: 'unprocessable'; code: string; message: string; field?: string; extra?: Record<string, unknown> }
  | { _tag: 'conflict'; code: string; message: string; extra?: Record<string, unknown> };

export function isPackageError(err: unknown): err is PackageError {
  return typeof err === 'object' && err !== null && '_tag' in err;
}

/**
 * 429 kirim ulang tautan (spec 2026-12-18 §2). Kelas, bukan PackageError: penerjemah rute fase 1 dan
 * publik men-switch PackageError secara lengkap dan tidak mengenal 429/502.
 */
export class ResendRateLimitedError extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super('resend_rate_limited');
  }
}

/** 502: pengirim email menolak atau gagal saat kirim ulang tautan. */
export class ConfirmationEmailFailedError extends Error {
  constructor() {
    super('confirmation_email_failed');
  }
}
