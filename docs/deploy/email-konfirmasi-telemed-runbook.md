# Runbook: email konfirmasi untuk booking online (plugin 1.9.1)

**Temuan:** laporan maintenance 2026-12-07, item B2. Janji uji 3431 sudah dibayar dan disetujui psikolog pukul 10.46 WIB,
tetapi klien tidak menerima email konfirmasi. Halaman `/dashboard/persetujuan/{id}` menjanjikan email itu.

## Akar masalah

Email sebenarnya tidak pernah dibuat. Masalahnya bukan pengiriman yang gagal dan bukan alamat yang salah.

1. Approve → `confirmBooked` → plugin `POST /appointments/3431/status` dengan `payment`. Klaim plugin berhasil, lalu plugin
   memicu `kc_appointment_payment_completed`. Antrean Action Scheduler pada 03:46:53 UTC membuktikan hook ini jalan.
2. Listener KiviCare (`KCAppointmentNotificationListener::handleAppointmentBooked`, versi core dan Pro) hanya mengirim
   `book_appointment` (klien) dan `doctor_book_appointment` (psikolog) bila **tidak ada** layanan yang bertanda telemed.
   Untuk janji telemed, KiviCare hanya mengirim email klinik, lalu menyerahkan sisanya ke add-on Zoom/Google Meet, yang
   seharusnya mengirim email berisi tautan.
3. Layanan 538 "Uji Maintenance — Konseling Online" (mapping 451) bertanda `telemed_service = 'yes'`. Tautan Meet PraktiQU
   dibuat oleh sinkronisasi Google di Next.js, bukan oleh add-on KiviCare. Karena itu `wp_kc_appointment_google_meet_mappings`
   kosong untuk janji ini (baris terakhirnya untuk janji 3226), dan email tautan pun tidak pernah ada.
4. Hasilnya, antrean untuk 3431 hanya berisi `kiviCare_clinic_book_appointment`, dan klinik 45 tidak punya alamat email.
   Tidak ada satu email pun yang terkirim.

Masalah ini **bukan khusus approval**. Dalam 30 hari terakhir, setiap booking berbayar dengan layanan telemed hanya
menghasilkan email klinik: 3400, 3407, 3423, dan 3431. Booking non-telemed (3393, 3409, 3422, 3429, 3430) mendapat ketiga
email. Di produksi ada 55 mapping layanan telemed yang aktif.

## Perbaikan: plugin `praktiqu-endpoint` 1.9.1

Kelas baru `TelemedBookingMail` mendengarkan `kc_after_create_appointment` dan `kc_appointment_payment_completed` pada
prioritas 20, setelah KiviCare. Untuk janji telemed, kelas ini mengantrekan dua email yang dilewati KiviCare lewat pengirim
KiviCare sendiri (`KCEmailSender`). Dengan begitu, template, kunci telepon `praktiqu_*`, dan salinan bahasa Inggris
(`EmailLanguage`) tetap berlaku. Kelas ini diam bila:
- statusnya PENDING atau CANCELLED;
- janjinya bukan telemed (KiviCare sudah mengirim keduanya);
- tautan Zoom/Meet dari add-on sudah ada (KiviCare sudah mengirim email tautan).

"Telemed" ditentukan dengan kueri KiviCare sendiri: mapping layanan-psikolog **pertama** dari tiap layanan. Dengan begitu,
keputusannya tidak berbeda dengan KiviCare, sehingga tidak ada email ganda atau email yang hilang.

Yang berubah: `includes/class-praktiqu-endpoint-telemed-booking-mail.php` (baru), `includes/class-praktiqu-endpoint-plugin.php`,
`praktiqu-endpoint.php`, dan `readme.txt`. Tidak ada perubahan skema dan tidak ada opsi baru.

Prasyarat yang sudah dicek pada 2026-12-07: semua file runtime plugin di server identik (md5) dengan `main` (1.9.0). Hanya
`tests/test-appointments-set-status.php` dan `tests/test-patients-adopt.php` yang berbeda, dan keduanya tidak dimuat
WordPress.

> SSH ke Hostinger timeout kalau Cloudflare WARP menyala. Matikan dulu.

### Pasang

Jalankan dari checkout repo backend. Kalau PR sudah di-merge, ganti `origin/fix/email-konfirmasi-telemed` dengan `origin/main`.

```bash
git fetch origin && rm -rf /tmp/p191 && mkdir -p /tmp/p191 && git archive origin/fix/email-konfirmasi-telemed Wordpress-Plugin/praktiqu-endpoint | tar -x -C /tmp/p191
```

```bash
ssh -o ConnectTimeout=40 praktiqu-hostinger 'cd ~/domains/api-appointment.praktiqu.com/public_html/wp-content/plugins && tar czf ~/praktiqu-endpoint-1.9.0-$(date -u +%Y%m%dT%H%M%SZ).tgz praktiqu-endpoint && mkdir -p ~/telemed-1.9.1/includes && ls -la ~/praktiqu-endpoint-1.9.0-*.tgz'
```

```bash
cd /tmp/p191/Wordpress-Plugin/praktiqu-endpoint && scp -o ConnectTimeout=40 praktiqu-endpoint.php readme.txt praktiqu-hostinger:telemed-1.9.1/ && scp -o ConnectTimeout=40 includes/class-praktiqu-endpoint-telemed-booking-mail.php includes/class-praktiqu-endpoint-plugin.php praktiqu-hostinger:telemed-1.9.1/includes/
```

Urutan salin: kelas baru → `praktiqu-endpoint.php` (yang me-`require` kelas itu) → `class-praktiqu-endpoint-plugin.php`
(yang menjalankan `new TelemedBookingMail()`). Setiap file disalin lewat `cp` ke nama sementara lalu `mv`.

```bash
ssh -o ConnectTimeout=40 praktiqu-hostinger 'set -e; cd ~/telemed-1.9.1; for f in praktiqu-endpoint.php includes/*.php; do php -l "$f"; done; D=~/domains/api-appointment.praktiqu.com/public_html/wp-content/plugins/praktiqu-endpoint; for f in includes/class-praktiqu-endpoint-telemed-booking-mail.php praktiqu-endpoint.php includes/class-praktiqu-endpoint-plugin.php readme.txt; do cp "$f" "$D/$f.baru" && mv "$D/$f.baru" "$D/$f"; done; echo terpasang'
```

### Verifikasi

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://api-appointment.praktiqu.com/
```

```bash
ssh -o ConnectTimeout=40 praktiqu-hostinger "cd ~/domains/api-appointment.praktiqu.com/public_html && php -r 'define(\"WP_USE_THEMES\", false); require \"wp-load.php\"; echo PRAKTIQU_ENDPOINT_VERSION, PHP_EOL; var_dump(has_action(\"kc_appointment_payment_completed\", [PraktiQU\\Endpoint\\Plugin::instance()->telemed_booking_mail, \"on_booked\"]));'"
```

Hasil yang diharapkan: `1.9.1` dan `int(20)`.

Setelah booking telemed berbayar berikutnya (misalnya uji maintenance mingguan), antrean harus berisi tiga email:

```sql
SET SESSION TRANSACTION READ ONLY;
SELECT JSON_UNQUOTE(JSON_EXTRACT(COALESCE(extended_args,args),'$.context.template_name')) tpl,
       JSON_UNQUOTE(JSON_EXTRACT(COALESCE(extended_args,args),'$.context.recipient_type')) rcpt, status
FROM wp_actionscheduler_actions
WHERE hook = 'kivicare_send_scheduled_email'
  AND JSON_EXTRACT(COALESCE(extended_args,args),'$.context.entity_id') = <appointment_id>;
```

Yang diharapkan: `kiviCare_clinic_book_appointment`/clinic, `kiviCare_book_appointment`/patient,
`kiviCare_doctor_book_appointment`/doctor.

Beberapa menit kemudian, cek bahwa file kelas baru masih ada. Imunify360 pernah mengkarantina file PHP sebagai false positive.

**Rollback:** pulihkan tar backup.

```bash
ssh -o ConnectTimeout=40 praktiqu-hostinger 'cd ~/domains/api-appointment.praktiqu.com/public_html/wp-content/plugins && mv praktiqu-endpoint praktiqu-endpoint.1.9.1-gagal && tar xzf ~/praktiqu-endpoint-1.9.0-<UTC>.tgz'
```

## Template email: bahasa dan merek (data produksi, butuh izin)

Email "Cancel appointment" di laporan berasal dari template KiviCare **post 49** (`kivicare_cancel_appointment`). Template
ini tersimpan di database WordPress, bukan di kode kita. Isinya bahasa Inggris dengan merek "PraktiQu", padahal email
Next.js memakai "PraktiQU". Pasien 920 tidak punya `praktiqu_lang`, jadi `EmailLanguage` memakai template "Indonesia" ini.

Template yang sekarang **akan mulai terkirim** untuk booking telemed, yaitu **post 60** (`kivicare_book_appointment`,
"New Appointment"), juga berbahasa Inggris dengan "Welcome to PraktiQu". Kira-kira 40 template KiviCare lain juga menulis
"PraktiQu", termasuk salinan `-2` yang tidak dipakai.

Perubahan yang diusulkan hanya untuk post 49 dan 60, yaitu dua email yang muncul di alur booking/batal. Belum dijalankan.
Bisa disunting lewat WP admin → KiviCare → Email Templates, atau dengan SQL di bawah ini (backup dulu). Post 49 dipakai untuk
klien dan psikolog, jadi teksnya netral. Pasien berbahasa Inggris tetap menerima salinan `_en`.

```sql
-- backup
SELECT ID, post_title, post_content FROM wp_posts WHERE ID IN (49, 60);

UPDATE wp_posts SET
  post_title = 'Janji temu dibatalkan: {{appointment_date}}',
  post_content = '<p>Halo,</p><p>Janji temu berikut telah dibatalkan.</p><p>Tanggal: {{appointment_date}}<br>Jam: {{appointment_time}}<br>Klinik: {{clinic_name}}<br>Psikolog: {{doctor_name}}</p><p>Untuk memesan jadwal lain, kunjungi halaman booking klinik atau hubungi klinik.</p><p>Terima kasih.</p><p>PraktiQU<br>Building Mental Health Ecosystem</p>'
WHERE ID = 49 AND post_type = 'kivicare_mail_tmp' AND post_name = 'kivicare_cancel_appointment';

UPDATE wp_posts SET
  post_title = 'Janji temu terkonfirmasi: {{appointment_date}}, {{appointment_time}}',
  post_content = '<p>Halo {{patient_name}},</p><p>Janji temu Anda sudah terkonfirmasi.</p><p>Tanggal: {{appointment_date}}<br>Jam: {{appointment_time}} (waktu setempat klinik)<br>Psikolog: {{doctor_name}}<br>Layanan: {{service_name}}<br>Kontak psikolog: {{praktiqu_professional_phone}} atau {{doctor_email}}</p><p>Bila perlu mengubah jadwal, hubungi klinik secepatnya.</p><p>Terima kasih.</p><p>PraktiQU<br>Building Mental Health Ecosystem</p>'
WHERE ID = 60 AND post_type = 'kivicare_mail_tmp' AND post_name = 'kivicare_book_appointment';
```
