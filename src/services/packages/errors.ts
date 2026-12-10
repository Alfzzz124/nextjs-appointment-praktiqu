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
