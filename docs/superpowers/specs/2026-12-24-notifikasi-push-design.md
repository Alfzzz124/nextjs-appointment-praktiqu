# Notifikasi push untuk aplikasi HP

**Tanggal:** 2026-12-24
**Status:** disetujui pengguna dan dibangun 2026-12-25. Belum tayang.
**Membangun di atas:** aplikasi HP (PWA) di repo frontend, `CATATAN-PWA.md`;
`2026-10-19-approval-psikolog-design.md`; `2026-10-29-approval-tautan-email-design.md`;
`2026-12-08-paket-sesi-design.md` dan `2026-12-18-paket-sesi-fase-3-design.md`
**Cabang:** `feat/notifikasi-push` di backend dan di frontend. Plugin WordPress tidak diubah.

## 1. Tujuan

Dashboard sudah bisa dipasang di HP, tetapi orang baru tahu ada kabar kalau membukanya atau
membaca email. Dengan notifikasi push, HP berbunyi saat ada booking, pembayaran, atau
perubahan jadwal, walaupun aplikasinya sedang ditutup.

Berhasil bila psikolog dan staf klinik mendapat kabar yang memang urusannya, dalam hitungan
detik, dan mengetuknya membuka halaman yang tepat.

**Yang tidak boleh terjadi:**
- booking, pembayaran, atau pembatalan gagal atau melambat karena push;
- nama klien atau nama layanan terbaca di layar kunci;
- kabar klinik A sampai ke orang yang tidak bekerja di klinik A;
- kabar terlalu sering, sampai orang mematikannya.

## 2. Keputusan pengguna (2026-12-24)

| Peran | Kabar yang diterima |
|---|---|
| Psikolog | Perlu disetujui, booking baru, pembatalan, pindah jadwal |
| Admin klinik | Pembayaran masuk, perlu refund, persetujuan belum dijawab, batal dan pindah jadwal |
| Resepsionis | Pembayaran masuk, batal dan pindah jadwal |

- Booking online dikabarkan **setelah dibayar**. Yang belum dibayar batal sendiri dalam 1 jam.
- "Pembayaran masuk" sekaligus menjadi kabar booking baru bagi klinik.
- Refund dan persetujuan hanya ke admin, karena resepsionis tidak punya akses ke halamannya.
- Psikolog pemilik klinik **tidak** menerima kabar pihak klinik. Ia menerima kabar psikolog.
- Setiap orang menyalakannya sendiri dari Settings, per perangkat.

## 3. Keputusan yang saya ambil

Tidak ada yang ditanyakan ke pengguna untuk butir-butir ini. Semuanya boleh dibantah saat
meninjau.

1. **Yang melakukan tidak dikabari.** Admin yang membatalkan janji tidak mendapat notifikasi
   tentang pembatalannya sendiri. Resepsionis dan psikolognya mendapat.
2. **Satu kejadian, satu notifikasi per orang.** Pembatalan janji yang sudah lunas sampai ke
   admin sebagai "Perlu refund" saja, tidak ditambah "Janji dibatalkan".
3. **Janji Manual memberi psikolog dua kabar:** saat staf membuatnya ("belum lunas") dan saat
   ditandai lunas. Di layar HP kabar kedua menggantikan yang pertama.
4. **Nama psikolog tampil di notifikasi klinik.** Tanpa itu staf tidak tahu janji siapa yang
   dimaksud. Nama klinik ditambahkan bila penerimanya bekerja di lebih dari satu klinik.
5. **Nominal tidak ditulis**, begitu juga nama paket.
6. **"Perlu persetujuan" membuka halaman setujui/tolak yang sama dengan tautan di email**, jadi
   psikolog tidak perlu masuk dulu. Sesi login habis setelah 120 menit; tanpa ini hampir setiap
   notifikasi berujung di halaman masuk.
7. **Email yang ada sekarang tetap jalan.** Push menambah, tidak menggantikan.
8. **Tidak ada pilihan per jenis kabar.** Notifikasi nyala atau mati untuk satu perangkat.
9. **Super admin dan klien tidak menerima apa pun.**
10. **"Persetujuan belum dijawab" dikirim paling cepat satu jam sesudah permintaannya.** Untuk
    sesi yang kurang dari sehari lagi, pekerjaan pengingat berjalan satu menit setelah
    pembayaran. Kabar "Pembayaran masuk" sudah menulis "menunggu persetujuan psikolog", jadi
    kabar kedua semenit kemudian hanya mengulang. Kabarnya ditahan, lalu dikirim saat
    permintaannya berumur satu jam bila masih belum dijawab. Email ke admin tetap seperti
    sekarang.
11. **"Perlu refund" mengikuti daftar refund yang sudah ada**, sama dengan email dan tab Refund,
    supaya notifikasi dan halaman yang dibukanya tidak pernah berbeda.

## 4. Di luar cakupan

Notifikasi untuk klien; pilihan per jenis kabar; jam tenang (HP punya mode Jangan Ganggu);
angka di ikon aplikasi; daftar riwayat notifikasi; pengiriman ulang bila gagal; push tentang
sesi yang akan dimulai (pengingat sesi tetap lewat email).

**Perubahan yang dibuat langsung di dashboard WordPress/KiviCare tidak dikabarkan**, begitu juga
pembatalan otomatis oleh KiviCare. Aplikasi ini tidak ikut memproses perubahan itu.

## 5. Pendekatan

**Dipilih: dikirim dari backend Next.js, dipanggil di fungsi yang memproses tiap kejadian,
memakai pustaka `web-push`.** Di titik itu backend tahu siapa pelakunya, apakah uangnya masuk,
perlu persetujuan atau tidak, dan siapa yang berhak. Email yang ada sekarang dikirim dari
titik-titik yang sama.

| Cara lain | Kenapa tidak |
|---|---|
| Satu titik di `appointments.write.ts`, tempat semua status ditulis | Tempat itu tidak tahu siapa pelakunya, sudah lunas atau belum, dan apakah pembatalannya otomatis. Hasilnya kabar yang salah atau dobel |
| Lewat plugin WordPress | Satu-satunya cara yang juga menangkap perubahan di dashboard KiviCare, tetapi buta soal persetujuan dan refund, dan setiap perubahan teks berarti rilis plugin ke WordPress yang sedang dipakai |
| `KCPushChannel` bawaan KiviCare Pro | Membutuhkan plugin KiviCare API (`KCApi`) yang tidak terpasang di server. Diperiksa 2026-12-24 |
| Layanan luar seperti OneSignal | Data pemakaian dan skrip pihak ketiga masuk ke dashboard berisi data klien, plus biaya langganan. Web Push sendiri gratis |

Pustaka: `web-push@3.6.7` (dependensi) dan `@types/web-push@3.6.4` (dev). Keduanya tanpa celah
yang diketahui (`npm audit`, 2026-12-24). Versi 4.0.0 baru berumur tujuh minggu, hanya ESM,
belum punya definisi tipe, dan menarik dependensi opsional `kerberos` yang rawan mengganggu
build Next.

## 6. Kejadian dan penerimanya

"Pelaku" tidak pernah menerima kabarnya sendiri (§3.1). Kolom terakhir adalah tempat memanggil.
Bila di sana tertulis sebuah tanda, hanya pemanggil yang mendapat tanda itu yang mengabarkan,
karena webhook, polling, dan pekerjaan terjadwal bisa memproses kejadian yang sama bersamaan.

| # | Kejadian | Psikolog | Admin | Resepsionis | Dipanggil dari |
|---|---|---|---|---|---|
| 1 | Booking online lunas, tanpa persetujuan | Booking baru | Pembayaran masuk | Pembayaran masuk | `applyPaidSideEffectsPublic`, bila `setAppointmentStatus` menjawab `payment_confirmed: true` |
| 2 | Booking online lunas, menunggu persetujuan | Perlu persetujuan | Pembayaran masuk | Pembayaran masuk | `applyPaidSideEffectsPublic`, bila `holdForApproval` menjawab `true` |
| 3 | Janji Manual dibuat staf | Booking baru | – | – | `POST /api/v1/public/appointments`, bila pengirimnya staf |
| 4 | Staf menandai lunas, psikolog memakai persetujuan | Perlu persetujuan | – | – | `transitionSession`, bila `holdForApproval` menjawab `true` |
| 5 | Staf menandai lunas, tanpa persetujuan | Janji terjadwal | – | – | `transitionSession`, PENDING → BOOKED |
| 6 | Sesi dibuat staf lewat `POST /api/v1/sessions` | Booking baru | – | – | `createSession`, bila statusnya BOOKED |
| 7 | Janji Manual dari kuota paket | Booking baru | – | – | `scheduleByStaff`, bila statusnya berhasil dipindah ke BOOKED |
| 8 | Staf menyetujui atas nama psikolog | Janji terjadwal | – | – | `approveAwaiting`, bila hasilnya `booked` |
| 9 | Permintaan ditolak | Janji dibatalkan | Perlu refund | Janji dibatalkan | `rejectAwaiting`, sesudah status tertulis |
| 10 | Janji dibatalkan, tidak ada uang yang harus kembali | Janji dibatalkan | Janji dibatalkan | Janji dibatalkan | `transitionSession`, `bulkCancelSessions`, `cancelPublicAppointment`, `cancelFromLink` |
| 11 | Janji lunas dibatalkan | Janji dibatalkan | Perlu refund | Janji dibatalkan | sama dengan 10, bila `flagRefundOnCancel` menjawab `true` |
| 12 | Uang masuk setelah janji batal | – | Perlu refund | – | `recordPaidAfterCancel`, sesudah `recordRefundNeeded` menang |
| 13 | Jadwal dipindah | Jadwal dipindah | Jadwal dipindah | Jadwal dipindah | `rescheduleSession`, sesudah plugin menerima |
| 14 | Persetujuan belum dijawab | – | Persetujuan belum dijawab | – | `handleApprovalReminder`, bila `plan.pushAdmins` (§3.10) |
| 15 | Paket sesi lunas | – | Pembayaran masuk | Pembayaran masuk | `applyPaidSideEffectsPackage`, bila `activatePurchase` menjawab `true` |
| 16 | Sesi awal paket ikut terkonfirmasi | satu kabar gabungan | – | – | `applyPaidSideEffectsPackage`, sesudah `confirmScheduledSessions`, hanya oleh pemenang `activatePurchase` |
| 17 | Klien menjadwalkan sesi dari paketnya | Booking baru / Perlu persetujuan | – | – | `scheduleFromLink`, sesudah `confirmPackageAppointment` |
| 18 | Staf membatalkan pembelian paket yang aktif | Janji dibatalkan (gabungan) | Perlu refund bila ada, selain itu Janji dibatalkan | Janji dibatalkan (gabungan) | `cancelActive` di `staff-cancel.service.ts`, sesudah `cancelActivePurchaseLocked` menang |
| 19 | Uang masuk setelah pembelian paket batal | – | Perlu refund | – | `recordPurchasePaidAfterCancel`, sesudah `markRefundOwed` menang |
| 20 | Tagihan sesi dibayar online | – | Pembayaran masuk | Pembayaran masuk | `applyPaidSideEffectsSession`, bila `justPaid` (diteruskan dari `markPaid`, seperti dua jalur lain) |

Rincian:

- **Sesi paket yang ditolak (9)** tidak menimbulkan refund, jadi admin menerima "Janji
  dibatalkan".
- **Membatalkan pembelian paket (18)** melepas beberapa janji sekaligus. Yang dikabarkan adalah
  janji yang dilepas (`releaseUnusedSessions`), termasuk yang gagal dibatalkan saat itu, karena
  sapuan per jam menyelesaikannya tanpa kabar lagi. Pembelian tanpa janji terjadwal hanya
  menghasilkan "Perlu refund" untuk admin.
- **Pembelian paket yang belum lunas dilepas** (`releaseSessions`, otomatis atau oleh staf):
  diam, kecuali untuk janji yang sudah pernah dikabarkan. Itu janji yang ditandai lunas manual
  (BOOKED) atau yang menunggu persetujuan. Pembatalannya dikabarkan seperti 10, termasuk yang
  gagal dibatalkan saat itu, dengan alasan yang sama seperti 18.
- **Sesi awal paket (16):** webhook dan polling bisa mengonfirmasi sesi yang sama berselang-
  seling, jadi hitungan "yang dikonfirmasi panggilan ini" bisa separuh. Pemenang
  `activatePurchase` mengabarkan semua janji terjadwal pembelian itu, sekali.
- **Klien membatalkan booking yang belum dibayar (10): diam.** Psikolog dan klinik belum pernah
  mendengar booking itu. Tandanya: status sebelumnya PENDING dan tidak ada catatan persetujuan.
  Staf yang membatalkan janji PENDING tetap dikabarkan, karena bisa jadi itu Janji Manual yang
  sudah diumumkan. Aturan yang sama berlaku bila klien membatalkannya lewat endpoint yang butuh
  login.
- **`cancelPublicAppointment` hari ini tidak punya tombol di frontend**; klien hanya bisa
  membatalkan sesi paket (`cancelFromLink`). Tetap disambungkan, karena endpoint-nya terbuka.
  Janji Manual yang belum lunas dan dibatalkan lewat sana ikut diam: tidak ada catatan bahwa
  janji itu dibuat staf.
- **Diam juga:** booking online yang baru dibuat; pelepasan otomatis booking yang tidak dibayar
  (`handleUnpaidBookingCancel`, `cancelIfStillPending`, `packages/unpaid.ts`); hari libur baru
  (`invalidatePendingForOffDay`, hanya menyentuh yang belum dibayar); jalur pemulihan
  (`completeApproval`, `finishRejection`, `settleExternal`); dan sapuan pembatalan di
  rekonsiliasi paket.
- **Rekonsiliasi paket yang mengonfirmasi sesi** (`handlePending`) mengabarkan psikolog seperti
  7 atau 17 bila asal sesinya `link` atau `staff`. Itu berarti konfirmasi pertamanya gagal dan
  belum pernah dikabarkan. Sesi `checkout` sudah terhitung di 16.
- **Tagihan online (20):** endpoint-nya ada, tetapi belum ada layar yang memulainya. Kabarnya
  baru muncul bila layar itu dibuat.
- **Layanan gratis (1, 2)** lewat jalur pembayaran yang sama dengan order Rp 0. Klinik menerima
  judul "Booking baru", bukan "Pembayaran masuk". Paket seharga 0 menerima "Paket baru".
- **Sesi yang jam mulainya sudah lewat tidak dikabarkan**, kecuali pembayaran dan refund.
- **Beberapa sesi sekaligus (10, 11, 16, 18)** dikirim sebagai satu notifikasi per orang. Fungsi
  kejadian pembatalan dan booking baru karena itu menerima daftar baris. Tiap orang menerima
  hitungan sesi yang menjadi urusannya: psikolog sesinya sendiri, staf sesi di kliniknya. Super
  admin bisa membatalkan sesi dari beberapa klinik sekaligus.
- **Yang dihitung batal** hanya janji yang sebelumnya PENDING atau BOOKED. `bulkCancelSessions`
  menerima id apa pun, termasuk yang sudah batal atau sudah selesai, jadi barisnya dibaca dulu.
- **`confirmPackageAppointment` dan `bookStaffPackageAppointment`** hari ini menjawab
  `'booked'`/`'held'` juga kepada pemanggil yang kalah (plugin menjawab `claimed: false`, atau
  `holdForApproval` menjawab `false`). Hanya panggilan yang benar-benar memindahkan statusnya
  yang boleh mengabarkan. `scheduleByStaff` tetap melaporkan sukses bila janjinya sudah BOOKED.
- **Janji Manual (3):** `isStaffRequest` hanya menjawab ya/tidak. Diperlukan juga siapa
  orangnya, supaya psikolog yang membuat janjinya sendiri tidak dikabari.

## 7. Siapa yang dianggap penerima

Penerima dibaca **saat mengirim**, dengan aturan akses yang sama dengan endpoint lain:

- **Psikolog:** langganan milik `row.professionalId` yang berperan PROFESSIONAL.
- **Admin:** langganan berperan CLINIC_ADMIN yang `listAdminClinicIds()`-nya memuat klinik itu.
  Calonnya `clinic_admin_id` klinik itu ditambah pemetaan dokternya, karena `listAdminClinicIds`
  jatuh ke pemetaan dokter untuk admin yang tidak memegang klinik mana pun.
- **Resepsionis:** langganan berperan RECEPTIONIST yang `resolveClinicId()`-nya klinik itu.
- Semua: ia bukan pelakunya, dan akunnya masih aktif. Pemeriksaannya sama dengan tautan
  persetujuan di email (`linkActor`): `findWpAccountStatus` menjawab `active`, dan untuk
  psikolog juga status profesinya bukan INACTIVE. Menonaktifkan psikolog dari dashboard hanya
  mengubah yang kedua.

Peran yang disimpan di langganan hanya penyaring pertama. Orang yang dilepas dari klinik berhenti
menerima kabar klinik itu saat itu juga, tanpa perlu masuk ulang.

Langganan dicari lebih dulu. Bila tidak ada, tidak ada pertanyaan lain ke basis data.

## 8. Isi notifikasi

Waktu ditulis `Jumat, 25 Des · 10:00 WIB` di zona waktu janjinya; label WIB/WITA/WIT untuk tiga
zona Indonesia, tanpa label untuk zona lain. Tidak ada kata "besok" atau "hari ini", karena
notifikasi bisa dibaca belakangan.

**Untuk psikolog**

| Judul | Isi |
|---|---|
| Perlu persetujuan Anda | `{waktu}` |
| Booking baru | `{waktu}` |
| Booking baru | `{waktu} · dibuat klinik, belum lunas` (Janji Manual) |
| Booking baru | `{waktu} · dibuat klinik` (dari kuota paket, atau sesi yang langsung terjadwal) |
| Janji terjadwal | `{waktu} · sudah lunas` atau `{waktu} · disetujui klinik` |
| Janji dibatalkan | `{waktu} · dibatalkan klien`, `· dibatalkan klinik`, `· ditolak klinik`, atau `· paketnya tidak dibayar` |
| Jadwal dipindah | `{waktu lama} → {waktu baru}` |
| 3 sesi baru | `Paling dekat {waktu}`, ditambah ` · 2 perlu persetujuan Anda` bila ada |
| 5 janji dibatalkan | `Dibatalkan klinik. Paling dekat {waktu}` |

**Untuk klinik**

| Judul | Isi |
|---|---|
| Pembayaran masuk | `{waktu} · {psikolog}`, ditambah ` · menunggu persetujuan psikolog` bila perlu |
| Pembayaran masuk | `Paket sesi · {psikolog}` atau `Tagihan sesi · {psikolog}` |
| Perlu refund | `{waktu} · {psikolog} · dibatalkan klien setelah lunas` (atau `psikolog`, `klinik`) |
| Perlu refund | `{waktu} · {psikolog} · ditolak psikolog` (atau `klinik`) |
| Perlu refund | `{waktu} · {psikolog} · dibayar setelah dibatalkan` |
| Perlu refund | `Paket sesi · {psikolog} · dibatalkan klinik` atau `· dibayar setelah dibatalkan` |
| Persetujuan belum dijawab | `{waktu} · {psikolog}` |
| Janji dibatalkan | `{waktu} · {psikolog} · dibatalkan klien` (atau `psikolog`, `klinik`), `· ditolak psikolog` (atau `klinik`), atau `· paketnya tidak dibayar` |
| Jadwal dipindah | `{waktu lama} → {waktu baru} · {psikolog}` |
| 5 janji dibatalkan | `{psikolog}` atau `Beberapa psikolog`; untuk admin ditambah ` · 2 perlu refund` |

Nama klinik ditambahkan di akhir bila penerimanya punya lebih dari satu klinik
(`listAdminClinicIds` atau `listPracticeClinics`). "Klinik" dipakai untuk admin, resepsionis,
super admin, dan psikolog pemilik yang sedang mengelola klinik.

**Tujuan saat diketuk**

| Notifikasi | Tujuan |
|---|---|
| Perlu persetujuan Anda | `/persetujuan/t/{token}`, tautan yang sama dengan email |
| 3 sesi baru, sebagian perlu persetujuan | halaman Persetujuan |
| Perlu refund (janji) | tab Perlu refund di halaman Persetujuan |
| Persetujuan belum dijawab | halaman Persetujuan untuk booking itu |
| Paket sesi lunas, perlu refund (paket) | Paket Klien |
| Tagihan sesi | Billing |
| Lainnya | daftar Appointments |

## 9. Data

Satu tabel, ditulis tangan di `prisma/manual/2026-12-24-notifikasi-push.sql`. **Jangan pernah
`prisma db push` atau `prisma migrate`:** basis datanya juga memuat tabel `wp_*`. Model Prisma
`PushSubscription` ditambahkan dengan `@@map` dan nama indeks yang sama.

```sql
CREATE TABLE IF NOT EXISTS `push_subscriptions` (
  `id`           bigint unsigned NOT NULL AUTO_INCREMENT,
  `wpUserId`     bigint unsigned NOT NULL,
  `role`         varchar(20)     NOT NULL,
  `endpointHash` char(64)        NOT NULL,
  `endpoint`     text            NOT NULL,
  `p256dh`       varchar(120)    NOT NULL,
  `auth`         varchar(40)     NOT NULL,
  `userAgent`    varchar(255)        NULL,
  `createdAt`    datetime(3)     NOT NULL DEFAULT current_timestamp(3),
  `updatedAt`    datetime(3)     NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `push_subscriptions_endpointHash_key` (`endpointHash`),
  KEY `push_subscriptions_wpUserId_idx` (`wpUserId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

- `role`: `PROFESSIONAL`, `CLINIC_ADMIN`, atau `RECEPTIONIST`, dari token yang mendaftar.
- `endpointHash`: sha256 heksadesimal dari `endpoint`. Kunci unik, karena `endpoint` terlalu
  panjang untuk diindeks. Endpoint yang sama dari akun lain memindahkan barisnya ke akun itu.
- Satu akun paling banyak 10 perangkat. Yang ke-11 menggantikan yang paling lama tidak diperbarui.

**Baris dihapus saat:** pengguna mematikannya atau keluar dari akun; layanan push menjawab 404
atau 410; kata sandi diganti atau diatur ulang (`changePassword`, `resetPassword`); akunnya
dihapus (`softDeleteUser`). Akun yang dinonaktifkan admin tidak dihapus barisnya, tetapi sudah
tersaring saat mengirim (§7), jadi langsung aktif lagi bila akunnya diaktifkan kembali.

Sesi yang habis karena 120 menit tidak dipakai **tidak** menghapusnya. Justru saat itulah
notifikasi berguna.

## 10. Endpoint backend

Semua memakai `withAuth`. PROFESSIONAL, CLINIC_ADMIN, dan RECEPTIONIST boleh; SUPER_ADMIN dan
CLIENT dijawab 403. Rute ini tidak masuk `owner-routes.ts`, jadi psikolog dalam mode pemilik
tetap tercatat sebagai psikolog.

| Rute | Isi | Jawaban |
|---|---|---|
| `GET /api/v1/push/public-key` | – | `{ data: { publicKey } }`; `null` bila env belum dipasang |
| `POST /api/v1/push/subscriptions` | `{ endpoint, keys: { p256dh, auth }, userAgent?, test? }` | `200 { data: { test: "sent" \| "failed" \| null } }` |
| `DELETE /api/v1/push/subscriptions/{endpointHash}` | – | `204`, juga bila barisnya tidak ada |

- `POST` menyimpan atau memperbarui (`INSERT … ON DUPLICATE KEY UPDATE`). Dengan `test: true` ia
  mengirim satu notifikasi "Notifikasi aktif · Kabar jadwal akan muncul di perangkat ini" ke
  perangkat itu dan menunggu hasilnya, supaya kartu di Settings bisa berkata jujur. Env belum
  dipasang → 503 `push_not_configured`.
- `userAgent` dikirim di badan karena yang memanggil adalah server Laravel, bukan browsernya.
- `DELETE` hanya menghapus baris milik pemanggil. Hash dipakai di alamat supaya endpoint-nya, yang
  bersifat rahasia, tidak masuk log akses.
- **Pemeriksaan `endpoint`:** `https`, tanpa nama pengguna/sandi, port bawaan, paling panjang
  2.048 karakter, dan host hasil parsing URL persis `fcm.googleapis.com`, `jmt17.google.com`
  (keduanya Chrome dan turunannya), atau `updates.push.services.mozilla.com`, atau berakhiran
  `.push.apple.com` atau `.notify.windows.com`. Tanpa ini, endpoint palsu membuat server kami
  memanggil alamat pilihan orang lain. Host lain → 422 `push_service_unsupported`. Diperiksa lagi
  sebelum mengirim.
- `p256dh` harus 65 bita dan `auth` 16 bita setelah didekode.

## 11. Pengiriman

- Dipanggil **tanpa ditunggu** (`void`), sesudah perubahannya tersimpan. Prosesnya server Node
  yang hidup terus, seperti yang sudah dipakai rute booking publik. Fungsi kejadian menangkap
  semua galatnya sendiri dan tidak pernah melempar.
- Env belum dipasang → berhenti sebelum menyentuh basis data. Seluruh fitur mati selama env
  kosong, dan mengosongkannya lagi mematikan fitur ini tanpa rilis.
- Dikirim serentak ke semua perangkat penerima, batas waktu 10 detik per perangkat.
- Tiap alamat layanan push diberi 3 detik untuk tersambung. Bawaan Node hanya 250 ms: dari
  komputer pengembang, 11 dari 12 kiriman ke Apple gagal dengan bawaan itu, dan tidak ada yang
  gagal dengan 3 detik (diukur 2026-12-25).
- `TTL`: sampai sesi dimulai, paling lama 3 hari, paling sedikit 60 detik. Kabar pembayaran dan
  refund: 3 hari. HP yang mati lebih lama dari itu tidak menerima kabar basi.
- `Urgency: high`, supaya sampai saat HP tidur.
- `tag` per janji (`sesi-{id}`), per pembelian paket (`paket-{id}`), per tagihan
  (`tagihan-{id}`), atau per kejadian gabungan (`massal-{waktu}`). Kabar terbaru tentang janji
  yang sama menggantikan yang lama, dan HP tetap berbunyi (`renotify`).
- "Perlu refund" memakai tag sendiri (`refund-…`), supaya tidak pernah tertimpa kabar lain
  tentang janji yang sama sebelum sempat dibaca.
- Header `Topic` **tidak** dipakai. Google hanya menyimpan empat kabar ber-`Topic` untuk perangkat
  yang sedang offline dan membuang sisanya tanpa aturan ([dokumentasi FCM][fcm-topic]), jadi HP
  yang mati semalaman bisa kehilangan kabar. Akibatnya HP yang baru menyala bisa berbunyi dua kali
  untuk janji yang sama; di layarnya tetap satu, karena `tag`-nya sama.
- Tanda tangan VAPID dipakai ulang per layanan push selama 6 jam (berlaku 12 jam). Apple meminta
  tidak dibuat ulang lebih sering dari sekali per jam.
- **404 dan 410:** barisnya dihapus. **Lainnya** (403, 413, 429, 5xx, timeout): dicatat, barisnya
  dibiarkan, tidak dikirim ulang.
- Catatan: satu baris `logging.activity('push.sent')` per kejadian yang punya penerima, berisi
  jenis kejadian dan jumlah terkirim/kedaluwarsa/gagal. Kegagalan `logging.warn` dengan host dan
  status, tanpa endpoint lengkap.

[fcm-topic]: https://firebase.google.com/docs/cloud-messaging/customize-messages/collapsible-message-types

**Env:** `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, dan `VAPID_SUBJECT` (opsional; bawaannya
`getPublicAppUrl()`, harus `https:` atau `mailto:`). Kunci yang tidak sah dicatat sekali lalu
diperlakukan seperti belum dipasang.

**Isi yang dikirim:** `{ title, body, tag, url }`. `url` selalu berupa path, tidak pernah alamat
lengkap.

## 12. Frontend

### Kartu di Settings

Di bawah kartu akun dan ajakan memasang aplikasi, gaya kartunya sama dengan yang lain. Tidak
tampil untuk super admin, dan tidak tampil selama backend menjawab `publicKey: null`.

```
┌───────────────────────────────────────────────┐
│ Notifikasi di perangkat ini                   │
│ Kabar booking yang perlu disetujui, booking   │
│ baru, pembatalan, dan pindah jadwal, walau    │
│ aplikasinya sedang ditutup.                   │
│                                               │
│ [ Nyalakan notifikasi ]                       │
└───────────────────────────────────────────────┘
```

Kalimat keduanya mengikuti peran (tabel §2). Admin dan resepsionis dibedakan dengan
`canManageClinicPayment`.

| Keadaan | Yang tampil |
|---|---|
| Mati | tombol **Nyalakan notifikasi** |
| Nyala | "Nyala di perangkat ini." dan tombol **Matikan** |
| Diblokir | cara membukanya lagi di pengaturan HP atau browser |
| iPhone, belum dipasang | "Di iPhone, pasang dulu aplikasinya ke layar utama, lalu nyalakan dari sana. Perlu iOS 16.4 ke atas." |
| Browser tidak mendukung | "Browser ini belum mendukung notifikasi." |
| Percobaan gagal terkirim | "Sudah nyala, tetapi notifikasi percobaan gagal dikirim." dan tombol **Coba lagi**, yang mendaftar ulang dari awal: layanan push bisa sudah melupakan langganan yang lama |

- Izin **hanya** diminta dari tombol itu. Kunci publik diambil saat Settings dibuka, supaya
  `Notification.requestPermission()` bisa dipanggil langsung di dalam ketukan. iPhone menolak
  bila didahului permintaan jaringan.
- Keadaan "nyala" dibaca dari `pushManager.getSubscription()`, bukan dari
  `Notification.permission`. Di sebagian versi iOS yang kedua salah menjawab setelah aplikasi
  dibuka dari notifikasi.

### Rute Laravel (`NotifikasiController`)

Middleware `staff:any`, di luar grup `klinik.halaman`, dan di atas rute umum
`/dashboard/{resource}/…`.

| Rute | Guna |
|---|---|
| `GET /dashboard/notifikasi` | kunci publik; jawaban yang berisi disimpan di cache 1 jam, `null` tidak |
| `POST /dashboard/notifikasi` | meneruskan langganan, lalu menyimpan hash endpoint-nya di sesi (`notifikasi.hash`); `throttle:20,1` |
| `DELETE /dashboard/notifikasi` | mematikan perangkat ini |
| `GET /dashboard/notifikasi/buka` | mengantar ketukan notifikasi ke halaman yang tepat |

`buka` menerima `ke` (`janji`, `persetujuan`, `refund`, `paket`, `tagihan`, selain itu beranda),
`id`, dan `klinik`:
- Admin yang memegang beberapa klinik dipindahkan ke klinik asal kabarnya, bila klinik itu ada di
  `clinics` miliknya. Tanpa ini tautannya berujung 404 atau daftar klinik yang salah.
- Psikolog yang sedang dalam mode pemilik dikembalikan ke "Praktik saya".
- `persetujuan` dan `refund` hanya bila `PersetujuanController::boleh()`; selain itu beranda.
- Alamatnya di bawah `/dashboard/`, jadi orang yang sesinya habis diantar ke sana setelah masuk
  (`StaffAuth` menyimpan `url.intended`). Alamat untuk psikolog memuat `untuk=psikolog`, yang
  mengantarnya ke portal masuk psikolog: portal staf menolak akunnya.

### Menjaga langganan tetap hidup

`localStorage.pq_notif` menyimpan akun yang menyalakannya. Saat dashboard dimuat penuh dan tanda
itu ada (`public/js/notifikasi.js`):
- **akun lain yang masuk** → langganan dibatalkan dan tandanya dihapus, supaya kabar orang
  pertama tidak muncul di layar orang kedua;
- **akun yang sama, sesi login baru** → langganan dikirim ulang ke backend sekali. Bila kunci
  VAPID berganti, atau langganannya hilang sementara izinnya masih ada, perangkat berlangganan
  lagi diam-diam.

Sudah atau belum terkirim dilihat dari `data-perangkat` di halaman: 16 heksa pertama hash yang
tersimpan di sesi, dicocokkan dengan alamat langganan yang ada di browser. Langganan baru yang
gagal disimpan karena itu dikirim lagi di halaman berikutnya.

Perangkat tanpa tanda itu tidak menambah satu permintaan pun.

### Keluar dari akun

`AuthController::logout()` membaca hash dari sesi dan memanggil `DELETE` sebelum logout backend.
Kegagalannya dicatat dan tidak menghalangi keluar. Urutannya penting: panggilan itu boleh
memperbarui token yang kedaluwarsa, lalu logout mencabut token yang terbaru. Tiap panggilannya
dibatasi 5 detik.

Di browser, form keluar juga menutup notifikasi yang masih tampil, membatalkan langganan, dan
menghapus tanda `pq_notif`, menunggu paling lama 1,5 detik. Menutupnya penting: "Perlu
persetujuan" membuka halaman yang tidak meminta masuk (§3.6). Hal yang sama dilakukan saat
notifikasi dimatikan dan saat akun lain masuk. Setelah masuk lagi, notifikasi harus dinyalakan
ulang.

### Service worker (`public/sw.js`)

`VERSI` dinaikkan.
- `push`: **selalu** menampilkan notifikasi, juga bila isinya rusak ("PraktiQu · Ada kabar baru").
  Safari mencabut izin situs yang menerima push tanpa menampilkannya.
- `notificationclick`: bila sudah ada jendela dashboard, jendela itu difokuskan dan diberi pesan.
  Halaman yang tidak menjawab dalam 2 detik (halaman galat, layar luring, aplikasi iPhone yang
  baru saja dibuka) dipindahkan langsung. Bila tidak ada jendelanya, `clients.openWindow`. Alamat
  di luar situs sendiri diabaikan.
- Halaman yang menerima pesan itu langsung berpindah, kecuali ada isian yang sudah diketik atau
  modal terbuka: di sana muncul bilah "Ada kabar baru" dengan tombol **Buka**. Tidak ada ketikan
  yang hilang.
- Ikon kecil Android satu warna: `public/badge-96.png`.

`persetujuan-tautan.blade.php` mendapat tautan ke dashboard di semua keadaan, karena aplikasi
terpasang tidak punya bilah alamat. `CATATAN-PWA.md` diperbarui.

## 13. Tes

**Backend (vitest)**
- Isi: setiap baris §8, termasuk pemeriksaan bahwa nama klien dan nama layanan tidak pernah ada
  di hasilnya.
- Penerima: peran, klinik lain, admin beberapa klinik, resepsionis yang dilepas, akun nonaktif,
  pelaku.
- Endpoint: 403 per peran, host palsu (`fcm.googleapis.com.evil.example`,
  `https://evil.example/#fcm.googleapis.com`), pindah akun, batas 10 perangkat, menghapus milik
  orang lain, env kosong.
- Pengiriman: 404/410 menghapus, 500 dan timeout tidak, TTL, tanda tangan dipakai ulang.
- Setiap titik §6: siapa yang dikabari, siapa yang tidak, dan pemanggil kedua diam.
- **Pengirim yang melempar tidak menggagalkan** pembayaran, pembatalan, pindah jadwal, dan
  persetujuan.
- Tes integrasi memakai basis data uji dan blok id sendiri di `tests/helpers/id-blocks.ts`.
  `tests/setup-env.ts` menghapus env VAPID, supaya tes tidak pernah mengirim push sungguhan.
  Tes pengirim memasang kunci buatan sendiri dan mengganti fungsi kirimnya.

**Frontend**
- PHPUnit: rute, keluar, `buka` (pindah klinik, mode pemilik, resepsionis, tujuan ngawur).
- `tests/js`: keadaan kartu, akun berganti, kunci berganti, keluar, `push` dengan isi rusak,
  `notificationclick` dengan dan tanpa jendela terbuka.
- Browser sungguhan (Chromium): satu push dikirim langsung ke service worker lewat DevTools, lalu
  diketuk.

**Tidak bisa diuji di sini:** HP sungguhan. Setelah rilis perlu satu Android dan satu iPhone.

## 14. Rilis

Fitur ini mati sampai env dipasang, jadi env dipasang paling akhir. Rinciannya di
`docs/deploy/notifikasi-push-runbook.md`; tidak satu pun dijalankan sebelum pengguna setuju.

1. Jalankan SQL di basis data produksi.
2. Merge PR backend, lalu pastikan build-nya benar-benar jalan. Dari SSH, pastikan server bisa
   menjangkau layanan push Google, Apple, dan Mozilla (belum sempat dites saat merancang).
3. Merge PR frontend (langsung tayang).
4. Buat kunci di komputer sendiri dengan `npx web-push generate-vapid-keys`, pasang di hPanel,
   lalu jalankan ulang aplikasinya. Kunci privat tidak pernah masuk repo atau obrolan.
5. Coba di satu Android dan satu iPhone.

**Mematikan:** kosongkan `VAPID_PRIVATE_KEY` dan jalankan ulang. **Kunci jangan diganti** tanpa
alasan: semua langganan lama mati sampai pemiliknya membuka dashboard lagi.

## 15. Batas yang diketahui

- Janji yang ditandai lunas manual, untuk psikolog yang tidak memakai persetujuan, tidak
  tercatat sebagai lunas di mana pun. Bila dibatalkan, admin menerima "Janji dibatalkan", bukan
  "Perlu refund". Email dan tab Refund hari ini berperilaku sama.
- Booking gratis yang dibatalkan masuk daftar refund dengan nominal Rp 0, jadi notifikasinya
  ikut berbunyi "Perlu refund". Ini kekeliruan lama di daftar refund, diperbaiki terpisah.
- Dua orang yang membatalkan janji yang sama, atau menandainya lunas, di detik yang sama bisa
  menghasilkan dua kabar. Penulisan statusnya tidak punya tanda pemenang, dan rancangan ini
  tidak mengubahnya.
- Satu akun yang dipakai beberapa orang dihitung satu orang. Kalau salah satunya membatalkan
  janji, perangkat yang lain tidak dikabari.
- Push tidak dijamin sampai. HP yang mati, hemat daya, atau tanpa internet bisa melewatkannya.
  Email tetap jalur utamanya.
- Di sebagian versi iOS lama, mengetuk notifikasi saat aplikasinya tertutup membuka beranda,
  bukan halaman yang dituju.

## 16. Kaitan dengan pekerjaan lain

`feat/peserta-tambahan` (peserta tambahan dalam satu janji) mengubah tempat-tempat yang sama. Isi
notifikasinya tidak terpengaruh: satu janji tetap satu kabar, berapa pun pesertanya. Yang
di-merge belakangan bentrok di sembilan berkas (diperiksa 2026-12-25 terhadap `bb0717c`). Kedua
sisinya dipakai semua, dengan dua perhatian:
- `public/appointments/route.ts`: `isStaffRequest` sudah diganti `staffActorOf`. Kabar Janji
  Manual dan pembatalan otomatis memakai satu hasil pemeriksaan yang sama.
- `payment.service.ts`: `pushPaidBooking` harus dipanggil **sebelum** `if (!booked) return;` dari
  branch itu. Kalau sesudahnya, kabar pembayaran hilang setiap kali pembacaan ulang janjinya gagal.

`openapi.yaml` tidak digabung dengan tangan: jalankan ulang `npm run openapi`.
`fix/pengaman-halaman-dashboard` juga mengubah `package.json`.

## 17. Diserahkan ke pembangun

Nama dan pembagian berkas, bentuk fungsi pembantu, pengelompokan tes, kalimat galat kecil di
kartu, dan gambar ikon kecil Android. Yang mengikat adalah perilaku di dokumen ini, bukan
susunan kodenya. Pola yang ada di berkas sekitarnya didahulukan.

## 18. Keputusan selama pembangunan

Diambil tanpa bertanya ke pengguna, di luar §3. Sesudah tanda panah: akibatnya bila keputusan
itu ternyata keliru.

**Siapa yang dikabari**
- Admin menerima "Persetujuan belum dijawab" satu jam sesudah permintaan, juga untuk sesi yang
  dekat (§3.10). Rancangan yang disetujui menahan kabar ini tanpa pernah menyusulkannya. → satu
  kabar tambahan untuk booking mendadak.
- Klinik yang tidak punya akun admin selain psikolog pemiliknya (§2): "Perlu refund" dan
  "Persetujuan belum dijawab" tidak sampai ke siapa pun, dan pembayaran paket hanya ke
  resepsionis kalau ada. Kabar janjinya sendiri tetap sampai ke psikolognya. → refund dan
  persetujuan masih dikirim lewat email; pembayaran paket hanya terlihat di dashboard.
- Klien yang membatalkan booking-nya sendiri sebelum dibayar: diam, juga lewat endpoint yang
  butuh login. → staf tidak tahu pembatalan booking yang memang belum pernah dikabarkan.
- Janji Manual yang dibatalkan lewat endpoint publik: diam, karena tidak ada catatan bahwa janji
  itu dibuat staf. Belum ada tombolnya di frontend. → psikolog tidak tahu janjinya batal.
- Booking yang dibayar online sesudah staf menandainya lunas: diam. → klinik tidak dikabari
  bahwa uangnya benar-benar masuk.
- Tagihan yang dibayar online tetap dikabarkan walau staf sudah menandainya lunas. → satu kabar
  tambahan; belum ada layar yang memulainya. Tagihan yang ditandai lunas manual: diam. → rekan
  sekliniknya tidak tahu.
- Pembelian paket yang belum lunas, tetapi sesinya gagal dibatalkan saat itu, tetap dikabarkan.
  → kabarnya bisa mendahului pembatalannya sampai satu jam.
- Resepsionis di beberapa klinik hanya menerima kabar klinik pertamanya, sama dengan klinik yang
  bisa ia buka. → kabar klinik keduanya tidak sampai.
- Impor CSV: diam, seperti perubahan di WordPress (§4). → perubahannya tidak dikabarkan.

**Pengiriman**
- Tanpa header `Topic` (§11). → HP yang baru menyala bisa berbunyi dua kali untuk satu janji.
- Satu kabar per janji di layar, yang terbaru menggantikan yang lama (§11). → "Booking baru"
  yang belum dibaca bisa tertimpa "Jadwal dipindah".
- 3 detik untuk tersambung (§11). → jalur IPv6 yang mati menunda satu kabar 3 detik.
- Akun yang dinonaktifkan tidak dikabari, tetapi baris perangkatnya dibiarkan. → baris yang
  tidak terpakai.

**Di perangkat**
- Halaman yang tidak menjawab ketukan dalam 2 detik dipindahkan langsung. → HP yang sangat
  lambat bisa kehilangan isian yang belum disimpan.
- Ketukan mengabaikan saringan tanggal: Laporan selalu terbuka dengan dua tanggal terisi. →
  rentang tanggal yang sudah dipilih hilang.
- Ketukan hanya diserahkan ke alamat dashboard yang terdaftar di `HALAMAN_STAF`. → halaman
  dashboard baru di alamat lain dibukakan jendela baru.
- Muat ulang otomatis 30 menit ditahan selagi berpindah ke kabar (`Pwa.berpindah`). → data
  halaman lama tidak disegarkan sampai halaman berikutnya.
- Kabar dari klinik yang bukan lagi miliknya membuka beranda. → orangnya tidak tahu kenapa.
- Tautan notifikasi memindahkan klinik aktif, hanya ke klinik milik orang itu. → tautan iseng
  bisa mengganti klinik yang sedang ia buka.
- Keadaan "diblokir" punya tombol **Coba lagi**. → tidak berguna selama masih diblokir.
- **Coba lagi** sesudah percobaan gagal mendaftar dari awal. → kalau pendaftaran barunya gagal,
  notifikasinya mati dan harus dinyalakan lagi.
- Tanda akun di browser hanya dihapus bila langganannya memang lepas. → kalau gagal lepas dan
  orang yang sama masuk lagi, notifikasinya nyala tanpa diminta.
- Dua halaman yang dibuka bersamaan bisa saling menimpa catatan perangkat di sesi login. Halaman
  berikutnya mendaftarkannya lagi. → satu permintaan tambahan.
- Tiap panggilan saat keluar dibatasi 5 detik, termasuk pencabutan token yang tadinya 30. →
  backend yang tidak tersambung dalam 5 detik tidak mencabut token 7 harinya.
- Kabar tetap masuk setelah sesi login habis sendiri. → HP yang dipinjamkan tanpa keluar dari
  akun tetap menerima kabar.
- Kartu tidak selalu tahu bila notifikasi dimatikan di pengaturan HP, atau perangkatnya tergeser
  batas sepuluh. → kartunya berkata nyala, HP-nya diam, sampai orangnya masuk lagi.
- Tidak ada penangan `pushsubscriptionchange`; tiap halaman yang dibuka memeriksa langganannya.
  → kabar bisa terlewat sampai dashboard dibuka lagi.
- Browser yang mendukung notifikasi tetapi tidak punya layanan push (Brave bawaan) mendapat
  "Notifikasi belum bisa dinyalakan". → pesannya kurang menjelaskan.
- Bilah "Ada kabar baru" tidak dibacakan pembaca layar, sama seperti bilah PWA lainnya. →
  penggunanya tidak tahu ada yang menunggu.

**Kode, tanpa akibat bagi pengguna:** `isStaffRequest` menjadi `staffActorOf` (branch lain yang
masih memakai nama lama tidak akan ter-compile); `professionalNameOf` pindah ke
`src/lib/professional-name.ts`; `releaseUnusedSessions` menjawab `{ failed, released }`;
`pushBillPaid` menerima angka; `formatWhen` boleh menjawab `null`; pembatas laju frontend bernama
`notifikasi`; `adaIsian` pindah ke `pwa.js`.

**Diketahui, belum dikerjakan**
- Galat basis data tepat sesudah pembayaran atau status tersimpan membuat kabar itu hilang.
- Aplikasi yang dipasang di laptop mendapat petunjuk membuka blokir untuk HP.
- Tulisan di "Request Features" yang belum dikirim hilang bila notifikasi diketuk selagi tampilan
  lain terbuka.
- `performPasswordReset` di `src/services/auth/service.ts` tidak dipakai siapa pun dan tidak ikut
  menghapus perangkat.
