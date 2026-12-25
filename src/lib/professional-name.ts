/** Nama psikolog untuk ditampilkan: nama depan dan belakangnya, atau nama tampilan akunnya. Kosong bila tidak dikenal. */
export function professionalNameOf(
  d: { firstName: string | null; lastName: string | null; displayName: string } | null,
): string {
  if (!d) return '';
  return [d.firstName, d.lastName].filter(Boolean).join(' ').trim() || d.displayName;
}
