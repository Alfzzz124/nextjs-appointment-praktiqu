#!/usr/bin/env bash
# Dijalankan DI Hostinger:  ssh praktiqu-hostinger 'bash -s' < scripts/maintenance/server/buat-cnf.sh
# Membuat ~/.praktiqu-maintenance.cnf (chmod 600) dari wp-config.php, supaya kredensial DB
# tidak pernah keluar dari server dan tidak muncul di daftar proses.
set -euo pipefail
umask 077
W="$HOME/domains/api-appointment.praktiqu.com/public_html/wp-config.php"
ambil() { sed -n "s/.*define( *['\"]$1['\"] *, *['\"]\([^'\"]*\)['\"].*/\1/p" "$W" | head -1; }
U=$(ambil DB_USER); P=$(ambil DB_PASSWORD); N=$(ambil DB_NAME)
if [ -z "$U" ] || [ -z "$P" ] || [ -z "$N" ]; then
  echo "Gagal membaca DB_USER/DB_PASSWORD/DB_NAME dari $W" >&2
  exit 1
fi
printf '[client]\nuser=%s\npassword="%s"\ndatabase=%s\n' "$U" "$P" "$N" > "$HOME/.praktiqu-maintenance.cnf"
ls -l "$HOME/.praktiqu-maintenance.cnf"
