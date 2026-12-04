#!/usr/bin/env bash
# Dijalankan DI Hostinger:  ssh praktiqu-hostinger 'bash -s' < scripts/maintenance/server/buat-cnf.sh
# Membuat ~/.praktiqu-maintenance.cnf (chmod 600) dari wp-config.php, supaya kredensial DB
# tidak pernah keluar dari server dan tidak muncul di daftar proses.
# Layout: user/password (dan host bila bukan localhost) di [client]; database di [mysql] saja,
# karena `database=` di [client] bisa membingungkan mysqldump (--databases). Klien mysql tetap
# mendapat nama DB dari [mysql]; mysqldump mengabaikannya.
set -euo pipefail
umask 077
W="$HOME/domains/api-appointment.praktiqu.com/public_html/wp-config.php"
CNF="$HOME/.praktiqu-maintenance.cnf"

if [ -e "$CNF" ]; then
  echo "$CNF sudah ada; tidak ditimpa (mungkin cnf SELECT-only buatan tangan)." >&2
  echo "Bila memang ingin dibuat ulang: rm \"$CNF\" dulu, lalu jalankan skrip ini lagi." >&2
  exit 1
fi

gagal() {
  rm -f "$CNF"
  echo "$1" >&2
  echo "Buat $CNF dengan tangan (chmod 600): [client] user, password; [mysql] database." >&2
  exit 1
}

# Hanya baris define() sungguhan: awal baris, spasi opsional, lalu define (komentar // atau # diabaikan).
# Nilai harus ditutup kutip lalu ")" supaya nilai yang memuat kutip tidak terbaca terpotong.
ambil() {
  sed -n -E "s/^[[:space:]]*define[[:space:]]*\([[:space:]]*['\"]$1['\"][[:space:]]*,[[:space:]]*['\"]([^'\"]*)['\"][[:space:]]*\).*/\1/p" "$W" | head -1
}

U=$(ambil DB_USER); P=$(ambil DB_PASSWORD); N=$(ambil DB_NAME); H=$(ambil DB_HOST)
if [ -z "$U" ] || [ -z "$P" ] || [ -z "$N" ]; then
  gagal "Gagal membaca DB_USER/DB_PASSWORD/DB_NAME dari $W (kosong atau memuat tanda kutip)."
fi
case "$P" in
  *'"'* | *'\'*) gagal "Password memuat tanda kutip ganda atau backslash; tidak aman ditulis otomatis." ;;
esac

{
  printf '[client]\nuser=%s\npassword="%s"\n' "$U" "$P"
  if [ -n "$H" ] && [ "$H" != "localhost" ]; then printf 'host=%s\n' "$H"; fi
  printf '[mysql]\ndatabase=%s\n' "$N"
} > "$CNF"
chmod 600 "$CNF"

HASIL=$(mysql --defaults-extra-file="$CNF" -N -e 'SELECT 1' 2>/dev/null || true)
if [ "$HASIL" != "1" ]; then
  gagal "Uji koneksi gagal (SELECT 1 tidak mengembalikan 1); file dihapus."
fi
ls -l "$CNF"
