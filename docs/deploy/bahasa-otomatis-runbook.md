# Runbook: bahasa otomatis (Fase 0–3)

**Isi rilis:** halaman pasien dan email pasien mengikuti bahasa pengunjung. Bahasa Indonesia untuk pengunjung dari Indonesia
atau yang negaranya tidak diketahui, bahasa Inggris untuk pengunjung dari luar negeri, dan pilihan `?lang=` dari pengunjung
selalu menang. Rinciannya ada di `docs/riset/2026-12-02-bahasa-otomatis-geolokasi.md`.

| Bagian | Branch / versi | Ke mana |
|---|---|---|
| Plugin `praktiqu-endpoint` | 1.9.0 (di `feat/bahasa-pasien`) | WordPress `api-appointment.praktiqu.com` (Hostinger, akun kita) |
| Backend Next.js | `feat/bahasa-pasien` | `endpoint.praktiqu.com`, deploy otomatis saat merge ke `main` |
| FE Laravel | `feat/bahasa-otomatis` → `feat/bahasa-booking` → `feat/bahasa-portal` | `appointment.praktiqu.com`, deploy otomatis saat merge (akun Hostinger Rafiq) |

## 0. Urutan dan keamanannya

Urutan yang disarankan: **plugin → backend → FE (tiga PR berurutan) → `IPINFO_TOKEN` + cron FE.**

Urutan lain tidak merusak apa pun:
- Kunci baru (`locale` dari FE, `language` dari backend) dibuang oleh versi lama yang belum mengenalnya.
- Tanpa `IPINFO_TOKEN`, semua pengunjung mendapat bahasa Indonesia, yang berarti perilakunya sama seperti hari ini, kecuali
  landing. Landing yang sekarang selalu berbahasa Inggris akan menjadi Indonesia sampai token terpasang. Itu sesuai keputusan
  2026-12-02 (negara yang tidak diketahui → `id`).

Prasyarat yang sudah dicek pada 2026-12-03:
- Plugin di server adalah 1.8.6, dan ke-26 filenya identik (md5) dengan `main`. Tidak ada hotfix di server yang akan tertimpa.
- Tidak ada branch lain yang memakai versi 1.9.0.
- 1.9.0 hanya mengubah lima file: `includes/class-praktiqu-endpoint-email-language.php` (baru),
  `includes/class-praktiqu-endpoint-patients.php`, `includes/class-praktiqu-endpoint-plugin.php`, `praktiqu-endpoint.php`,
  dan `readme.txt`.

> SSH ke Hostinger timeout kalau Cloudflare WARP menyala. Matikan dulu.

## 1. Plugin 1.9.0

Jalankan dari checkout repo backend. Kalau PR backend sudah di-merge, ganti `origin/feat/bahasa-pasien` dengan `origin/main`.

```bash
git fetch origin
rm -rf /tmp/p190 && mkdir -p /tmp/p190
git archive origin/feat/bahasa-pasien Wordpress-Plugin/praktiqu-endpoint | tar -x -C /tmp/p190
```

Backup plugin yang sedang berjalan, lalu unggah kelima file ke folder sementara:

```bash
ssh -o ConnectTimeout=40 praktiqu-hostinger 'cd ~/domains/api-appointment.praktiqu.com/public_html/wp-content/plugins && tar czf ~/praktiqu-endpoint-1.8.6-$(date -u +%Y%m%dT%H%M%SZ).tgz praktiqu-endpoint && mkdir -p ~/bahasa-1.9.0/includes && ls -la ~/praktiqu-endpoint-1.8.6-*.tgz'
```

```bash
cd /tmp/p190/Wordpress-Plugin/praktiqu-endpoint && scp -o ConnectTimeout=40 praktiqu-endpoint.php readme.txt praktiqu-hostinger:bahasa-1.9.0/ && scp -o ConnectTimeout=40 includes/class-praktiqu-endpoint-email-language.php includes/class-praktiqu-endpoint-patients.php includes/class-praktiqu-endpoint-plugin.php praktiqu-hostinger:bahasa-1.9.0/includes/
```

Cek sintaks di server, lalu salin. **Urutannya penting:**
1. File kelas baru dan `patients.php` lebih dulu.
2. Lalu `praktiqu-endpoint.php`, yang me-`require` kelas baru itu.
3. Terakhir `class-praktiqu-endpoint-plugin.php`, yang menjalankan `new EmailLanguage()`.

Dengan urutan ini, tidak ada satu request pun yang memuat kelas yang belum ada. Setiap file disalin lewat `cp` ke nama
sementara lalu `mv`, supaya tidak ada request yang membaca file setengah tersalin.

```bash
ssh -o ConnectTimeout=40 praktiqu-hostinger 'set -e; cd ~/bahasa-1.9.0; for f in praktiqu-endpoint.php includes/*.php; do php -l "$f"; done; D=~/domains/api-appointment.praktiqu.com/public_html/wp-content/plugins/praktiqu-endpoint; for f in includes/class-praktiqu-endpoint-email-language.php includes/class-praktiqu-endpoint-patients.php praktiqu-endpoint.php includes/class-praktiqu-endpoint-plugin.php readme.txt; do cp "$f" "$D/$f.baru" && mv "$D/$f.baru" "$D/$f"; done; echo terpasang'
```

**Verifikasi.**
- Request pertama ke situs memicu `init`, yang membuat ketujuh salinan template Inggris.
- Sesudah itu, cek versi plugin, status aktifnya, opsi `praktiqu_email_en_seeded`, dan daftar salinan `_en`. Harus ada
  tujuh: `book_appointment`, `book_appointment_reminder`, `cancel_appointment`, `meet_link`, `patient_register`,
  `payment_confirmation`, `zoom_link`.

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://api-appointment.praktiqu.com/
```

```bash
ssh -o ConnectTimeout=40 praktiqu-hostinger "cd ~/domains/api-appointment.praktiqu.com/public_html && php -r 'define(\"WP_USE_THEMES\", false); require \"wp-load.php\"; echo PRAKTIQU_ENDPOINT_VERSION, PHP_EOL; var_dump(in_array(\"praktiqu-endpoint/praktiqu-endpoint.php\", (array) get_option(\"active_plugins\"), true)); var_dump(get_option(\"praktiqu_email_en_seeded\")); global \$wpdb; print_r(\$wpdb->get_col(\"SELECT post_name FROM {\$wpdb->posts} WHERE post_type = \\\"kivicare_mail_tmp\\\" AND post_name LIKE \\\"%\\\\_en\\\" ORDER BY post_name\"));'"
```

Hasil yang diharapkan: `1.9.0`, `bool(true)`, `string(1) "1"`, dan tujuh nama berakhiran `_en`.

- Beberapa menit kemudian, cek bahwa `class-praktiqu-endpoint-email-language.php` masih ada. Imunify360 pernah
  mengkarantina file PHP sebagai false positive dan membuat WordPress mati 38 jam.
- Buka WP admin → KiviCare → Email Templates. Ketujuh salinan Inggris muncul di kelompok "common". Isinya boleh disunting
  tim klinik, dan plugin tidak akan pernah menimpanya.

**Rollback:** pulihkan tar backup.

```bash
ssh -o ConnectTimeout=40 praktiqu-hostinger 'cd ~/domains/api-appointment.praktiqu.com/public_html/wp-content/plugins && mv praktiqu-endpoint praktiqu-endpoint.1.9.0-gagal && tar xzf ~/praktiqu-endpoint-1.8.6-<UTC>.tgz'
```

Salinan template `_en` boleh dibiarkan. Plugin 1.8.6 tidak pernah memilihnya, jadi pasien tetap menerima template Indonesia.

## 2. Backend

- [Buka PR backend (judul dan deskripsi sudah terisi)](https://github.com/Alfzzz124/nextjs-appointment-praktiqu/compare/main...feat/bahasa-pasien?expand=1&title=feat%28bahasa%29%3A%20email%20pasien%20ikut%20bahasa%20booking%20%2B%20plugin%201.9.0&body=Fase%202%20dari%20docs%2Friset%2F2026-12-02-bahasa-otomatis-geolokasi.md%3A%20email%20pasien%20ikut%20bahasa%20yang%20dipilih%20di%20halaman%20booking.%0A%0A%23%23%20Isi%0A-%20%60POST%20%2Fapi%2Fv1%2Fpublic%2Fappointments%60%20menerima%20%60locale%60%20%28%27id%27%20%7C%20%27en%27%29.%20Nilainya%20diteruskan%20ke%20plugin%20sebagai%20%60language%60%20saat%20pasien%20dibuat%20atau%20diperbarui.%20Nilai%20lain%20dibuang%20tanpa%20menggagalkan%20booking.%20Tanpa%20locale%20%28janji%20manual%20staf%2C%20FE%20lama%29%2C%20tidak%20ada%20yang%20dikirim.%0A-%20Email%20ke%20klien%20mengikuti%20%60wp_usermeta.praktiqu_lang%60%3A%20pengingat%2024%20jam%2F1%20jam%2C%20%22pembayaran%20diterima%2C%20menunggu%20psikolog%22%2C%20dan%20%22jadwal%20tidak%20dapat%20diterima%22.%20Email%20ke%20psikolog%20dan%20admin%20tetap%20bahasa%20Indonesia.%20Bacaan%20yang%20gagal%20berarti%20bahasa%20Indonesia%2C%20emailnya%20tetap%20terkirim.%0A-%20Plugin%20praktiqu-endpoint%201.9.0%3A%0A%20%20-%20%60language%60%20disimpan%20sebagai%20%60praktiqu_lang%60%2C%20sebelum%20%60kc_patient_save%60.%0A%20%20-%20EmailLanguage%20mengarahkan%20email%20KiviCare%20ke%20salinan%20%60kivicare_%3Cslug%3E_en%60%20untuk%20pasien%20berbahasa%20Inggris.%0A%20%20-%20Tujuh%20salinan%20Inggris%20dibuat%20sekali%20saat%20%60init%60.%0A%0A%23%23%20Pasang%0AIkuti%20%60docs%2Fdeploy%2Fbahasa-otomatis-runbook.md%60.%20Urutan%20yang%20disarankan%3A%20plugin%20%E2%86%92%20PR%20ini%20%E2%86%92%20PR%20FE.%20Semua%20urutan%20aman%2C%20karena%20versi%20lama%20membuang%20kunci%20yang%20tidak%20dikenalnya.%0A%0A%23%23%20Tes%0A-%20Vitest%20terkait%20lulus%2C%20dan%20%60tsc%60%20bersih.%0A-%20Rangkaian%20penuh%3A%2098%20file%20yang%20gagal%20identik%20dengan%20%60main%60%20%28butuh%20DB%2Fenv%29.%0A-%20Tes%20plugin%20lulus%2C%20kecuali%204%20tes%20yang%20butuh%20MySQL%20sekali%20pakai.%0A%0A%F0%9F%A4%96%20Generated%20with%20%5BClaude%20Code%5D%28https%3A%2F%2Fclaude.com%2Fclaude-code%29)
- Merge ke `main`. Hostinger membangunnya otomatis.
- Pernah terjadi merge yang tidak ikut terbangun (memori "Hostinger auto-deploy skipped merges"). Jadi setelah merge, pastikan
  build untuk commit merge itu muncul dan selesai di hPanel → Deployments.

Tidak ada migrasi, tidak ada env baru.

## 3. FE (tiga PR, berurutan)

1. [PR FE 1 — `feat/bahasa-otomatis` → `main`](https://github.com/raakanaka/laravel-praktiqu/compare/main...feat/bahasa-otomatis?expand=1&title=feat%28bahasa%29%3A%20pilih%20bahasa%20landing%20dari%20negara%20pengunjung&body=Fase%200%3A%20pengunjung%20dari%20Indonesia%20mendapat%20bahasa%20Indonesia%2C%20dari%20luar%20negeri%20bahasa%20Inggris.%20Kalau%20negaranya%20tidak%20diketahui%2C%20bahasa%20Indonesia.%0A%0A-%20%60PilihBahasa%60%20menggantikan%20%60LandingLocale%60%2C%20dengan%20urutan%3A%20%60%3Flang%3D%60%20%E2%86%92%20cookie%20%60pq_lang%60%20%E2%86%92%20sesi%20%E2%86%92%20negara%20%E2%86%92%20%60id%60.%0A-%20%60NegaraPengunjung%60%20membaca%20IPinfo%20Lite%20%28%60.mmdb%60%29%20di%20server%20ini.%20%60CF-IPCountry%60%20hanya%20dipercaya%20dari%20proxy%20tepercaya.%0A-%20%60praktiqu%3Ageo-perbarui%60%20mengunduh%20database%20itu%20setiap%20hari%20pukul%2003%3A10%20WIB.%20Unduhan%20yang%20rusak%20tidak%20menimpa%20berkas%20lama.%0A-%20Landing%20mendapat%20hreflang%2C%20header%20%60Content-Language%60%2C%20dan%20atribusi%20IPinfo%20%28syarat%20lisensi%20CC%20BY-SA%204.0%29.%0A-%20Dependensi%20baru%3A%20%60maxmind-db%2Freader%60.%0A%0A%2A%2AButuh%20setelah%20deploy%3A%2A%2A%20%60IPINFO_TOKEN%60%20di%20%60.env%60%20dan%20cron%20%60schedule%3Arun%60.%20Tanpa%20keduanya%20semua%20pengunjung%20mendapat%20bahasa%20Indonesia.%20Lihat%20runbook%20di%20repo%20backend%3A%20%60docs%2Fdeploy%2Fbahasa-otomatis-runbook.md%60.%0A%0A%F0%9F%A4%96%20Generated%20with%20%5BClaude%20Code%5D%28https%3A%2F%2Fclaude.com%2Fclaude-code%29)
2. [PR FE 2 — `feat/bahasa-booking`](https://github.com/raakanaka/laravel-praktiqu/compare/feat/bahasa-otomatis...feat/bahasa-booking?expand=1&title=feat%28bahasa%29%3A%20alur%20booking%20dua%20bahasa%20mengikuti%20negara%20pengunjung&body=Fase%201%20%28di%20atas%20feat%2Fbahasa-otomatis%29%3A%20alur%20booking%20mengikuti%20bahasa%20pengunjung.%0A%0A-%20Yang%20tercakup%3A%20%60%2F%7Bklinik%7D%60%2C%20%60%2Fbooking%2F%2A%60%2C%20dan%20%60%2Fbook%2Fpayment%2F%2A%60.%20Teksnya%20pindah%20ke%20%60lang%2F%7Bid%2Cen%7D%2Fbooking.php%60.%0A-%20Versi%20Indonesia%20tidak%20berubah%20%28potret%20HTML%20sebelum%2Fsesudah%20dibandingkan%29.%20Pengecualiannya%20tautan%20%22English%22%20dan%20label%20biaya%20internasional.%0A-%20Pesan%20server%20dan%20pesan%20429%20ikut%20bahasa.%20Pesan%20validasi%20bawaan%20Laravel%20yang%20bocor%20dalam%20bahasa%20Inggris%20sudah%20ditutup.%0A-%20Submit%20mengirim%20%60locale%60%20ke%20backend%20untuk%20bahasa%20email%20pasien.%20Backend%20lama%20membuang%20kunci%20itu%2C%20jadi%20aman.%0A-%20Sudah%20dicek%20di%20Chromium%20headless%20%28en%2Fid%29%2C%20tanpa%20galat%20JS.%0A%0AMerge%20setelah%20PR%20feat%2Fbahasa-otomatis.%0A%0A%F0%9F%A4%96%20Generated%20with%20%5BClaude%20Code%5D%28https%3A%2F%2Fclaude.com%2Fclaude-code%29). Base-nya `feat/bahasa-otomatis`. Setelah PR 1 di-merge, ubah base ke `main` kalau
   GitHub tidak memindahkannya sendiri.
3. [PR FE 3 — `feat/bahasa-portal`](https://github.com/raakanaka/laravel-praktiqu/compare/feat/bahasa-booking...feat/bahasa-portal?expand=1&title=feat%28bahasa%29%3A%20portal%20pasien%20dan%20surel%20PIN%2Fhasil%20mengikuti%20bahasa%20pasien&body=Fase%203%20%28di%20atas%20feat%2Fbahasa-booking%29%3A%20portal%20pasien%20dan%20surel%20FE%20dua%20bahasa.%0A%0A-%20%60%2Fpasien%2F%2A%60%20memakai%20%60PilihBahasa%60%2C%20dengan%20pemilih%20bahasa%20di%20halaman%20Cek%20Hasil.%20Teksnya%20ada%20di%20%60lang%2F%7Bid%2Cen%7D%2Fportal.php%60.%0A-%20Surel%20PIN%20dan%20hasil%20pemeriksaan%20dua%20bahasa.%20Bawaannya%20bahasa%20Indonesia%2C%20bukan%20%60APP_LOCALE%60.%0A-%20Migrasi%3A%20kolom%20nullable%20%60patient_registers.bahasa%60.%20Surel%20yang%20dipicu%20staf%20memakai%20bahasa%20terakhir%20pasien.%0A-%20Ikut%20terperbaiki%3A%20tanggal%20di%20surel%20hasil%20dulu%20tertulis%20dalam%20bahasa%20Inggris.%0A%0AMerge%20setelah%20PR%20feat%2Fbahasa-booking.%0A%0A%F0%9F%A4%96%20Generated%20with%20%5BClaude%20Code%5D%28https%3A%2F%2Fclaude.com%2Fclaude-code%29). Sama: ubah base ke `main` setelah PR 2 di-merge.

`deploy.yml` sudah menjalankan `composer install`, `migrate --force` (PR 3 membawa satu kolom nullable baru,
`patient_registers.bahasa`), dan `config:cache`. Folder `storage/` dikecualikan dari rsync, jadi berkas database IP bertahan
antar deploy.

**Verifikasi setelah PR 3 live.** Dari Indonesia tanpa VPN, `/` harus `lang="id"` karena IP-nya Indonesia (atau tidak dikenal
selama token belum ada). `?lang=en` harus `lang="en"` dan mengirim header `Content-Language: en`.

```bash
curl -s https://appointment.praktiqu.com/ | grep -o '<html lang="[a-z]*"'
```

```bash
curl -s -D - -o /dev/null 'https://appointment.praktiqu.com/pasien/cek-hasil?lang=en' | grep -i 'content-language'
```

## 4. FE: `IPINFO_TOKEN` dan cron (oleh Rafiq / pemegang akses host FE)

1. Daftar akun gratis di ipinfo.io, lalu salin token dari dashboard.
2. Di `/home/u615745027/domains/appointment.praktiqu.com/app/.env`, tambahkan `IPINFO_TOKEN=<token>`. Jangan dimasukkan
   ke git.
3. Muat ulang config, lalu unduh database IP sekali secara manual:

```bash
cd ~/domains/appointment.praktiqu.com/app && /opt/alt/php84/usr/bin/php artisan config:cache && /opt/alt/php84/usr/bin/php artisan praktiqu:geo-perbarui
```

   Hasil yang diharapkan: `Database negara diperbarui: …/storage/app/geo/ipinfo_lite.mmdb (≈40 MB)`. Kalau muncul `HTTP 401`,
   tokennya salah.

4. Cek bahwa negara terbaca:

```bash
cd ~/domains/appointment.praktiqu.com/app && /opt/alt/php84/usr/bin/php artisan tinker --execute="echo app(App\Support\NegaraPengunjung::class)->dari(Illuminate\Http\Request::create('/', 'GET', [], [], [], ['REMOTE_ADDR' => '8.8.8.8'])), PHP_EOL;"
```

   Hasil yang diharapkan: `US`.

5. Pembaruan harian berjalan lewat penjadwal Laravel. Pastikan di hPanel → Advanced → Cron Jobs ada entri per menit:
   `/opt/alt/php84/usr/bin/php /home/u615745027/domains/appointment.praktiqu.com/app/artisan schedule:run`. Cron yang sama
   juga dibutuhkan kampanye outreach. Kalau entri itu belum ada, kampanye itu pun selama ini tidak berjalan.

## 5. Uji ujung ke ujung (manual, setelah semuanya live)

Pakai VPN luar negeri atau `?lang=en`, klinik uji, dan alamat email uji yang **belum pernah** booking (supaya email akun baru
ikut terkirim).

- [ ] Halaman klinik dan wizard berbahasa Inggris. Jam tampil "WIB (… your time)".
- [ ] Email PIN pertama berbahasa Inggris.
- [ ] Setelah lunas: email KiviCare (konfirmasi booking atau tautan Meet) memakai template `_en`.
- [ ] Pasien itu punya `praktiqu_lang = en` di WordPress (`get_user_meta`).
- [ ] Portal `/pasien/cek-hasil` berbahasa Inggris, dan PIN di sana bisa membuka janji temunya.
- [ ] Ulangi dengan `?lang=id`: semuanya bahasa Indonesia, seperti sebelum rilis ini.

Belum tercakup (bukan bug rilis ini): pengingat KiviCare Pro, email order WooCommerce, bahasa halaman invoice Xendit, dan
email tagihan/laporan/follow-up yang dikirim staf.
