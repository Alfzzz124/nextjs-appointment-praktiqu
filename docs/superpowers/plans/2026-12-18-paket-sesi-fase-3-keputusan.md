# Paket sesi fase 3 — keputusan yang diambil saat eksekusi

Spec dan rencana tidak menjawab semuanya. Keputusan di bawah diambil tanpa bertanya supaya pekerjaan tidak berhenti; semuanya bisa diubah.

## Yang terasa oleh klien dan staf (tolong dibaca)

1. **Refund saat admin membatalkan pembelian** = harga paket − sesi yang benar-benar terpakai. Terpakai berarti: sudah selesai/check-in, atau sudah terkonfirmasi dan jamnya sudah lewat. Sesi yang belum pernah dikonfirmasi (menunggu persetujuan, atau konfirmasinya gagal) selalu ikut direfund, walau jamnya sudah lewat. Kalau keliru: refund selisih satu sesi.
2. **Sesi yang tidak pernah terkonfirmasi** dan jamnya lewat dibiarkan 24 jam (staf masih bisa check-in), lalu janjinya dibatalkan dan kuotanya kembali ke klien. Kalau keliru: satu sesi yang ternyata berlangsung mendapat kuotanya kembali.
3. **Pindah jadwal sesi paket melewati masa berlaku ditolak**, sesuai keputusan 8 spec awal. Kalau keliru: staf tidak bisa memberi kelonggaran tanggal.
4. **Pendapatan pembelian yang dibatalkan admin** = nilai sesi yang sudah terpakai saja.
5. **PIN portal klien** dikirim saat paket dibeli (sebelum bayar), sama seperti booking biasa. Kalau semua sesi "atur nanti", PIN dikirim saat sesi pertama dijadwalkan.
6. **Janji Manual**: kalau pengecekan paket gagal, layar mengatakannya. Kalau hasil penjadwalan tidak pasti, booking lain untuk klien itu ditahan sampai staf mencentang "Sudah dicek di Appointments".
7. **Isian klien baru di Janji Manual** (desktop) kini dua kolom. Dulu memang dirancang begitu, tapi tampil menumpuk karena bug tampilan.
8. **Pembelian yang sudah dibayar tapi tidak aktif** kini dipulihkan cron per jam dengan bertanya ke WooCommerce (bawaan fase 2).

## Semua keputusan teknis, urut waktu

"salah =" menerangkan akibatnya kalau keputusan itu keliru.

### BE
- Ruling: dua tipe `QuotaItem` dibiarkan — modul berbeda, tidak diimpor bersama; kalau bentrok impor, Task 10 pakai alias — salah = ganti nama kecil.
- Ruling: trailer commit = Claude Opus 5.6 (aturan atribusi harness terbaru), bukan 5.5 seperti di rencana — tanpa akibat fungsional.
- Ruling: node_modules bersama masih next 14.2.18 / papaparse 5.5.4, padahal package.json main sudah 14.2.35 / 5.7.1. Tidak di-install sekarang (dipakai worktree dan sesi lain); diputuskan di Task 14 sebelum gerbang build — salah = build lokal memakai versi tambalan lama.
- Ruling: tiga minor Task 3 (penjaga H-14 setelah H-3, tes `every`, tes zona waktu) dititipkan ke Task 4 sebagai commit terpisah karena berkasnya sama — salah = diff Task 4 sedikit lebih besar
- Task 4: Ruling: waktu terbit pindah ke segmen tanda tangan: `base64url("pkg:<id>") . <hmac 43 huruf atas "pkg:<id>:<detik>"><detik>`; segmen pertama tetap seperti fase 2 sehingga FE lama membacanya — spec §5.3 hanya meminta "menyertakan waktu terbit", formatnya bebas — salah = ganti format token lagi (umur 7 hari)
- Task 5: Ruling: urutan baca klaim-dulu-baru-order (deviasi implementer) diterima — urutan di brief membolehkan order kedua
- Task 5: Ruling: PAYMENT_CLAIM_STALE_MS 120_000 -> 360_000, karena fetch createWcOrder baru menyerah di 300 dtk (default undici) — order ganda lebih mahal daripada menunggu 6 menit setelah proses mati — salah = klien menunggu lebih lama pada kasus crash
- Task 5: review Approved (0 Critical/Important). Ruling: minor 1 (tes order pending/paid), 2 (batal-tak-dibayar mengabaikan klaim) dan 5 (kunci publik "paket-") dikerjakan sekarang, bukan ditunda — Task 8 bersandar pada minor 2 (409 payment_in_progress) — salah = satu commit kecil ekstra
- Ruling: sisa itu (tolak karakter di luar ASCII cetak pada kunci publik) dititipkan sebagai commit kecil pertama Task 6 — butuh id pembelian, akibat hanya jeda — salah = tidak ada
- Task 6: Ruling: penerjemah galat ganda (plan-mandated) TIDAK diterima; rute staf mendelegasikan ke penerjemah publik, hanya judul validasi dan bawaan not_found yang beda — salah = satu fungsi kecil
- Task 8: Ruling: sesi "memakai kuota" saat batal staf = consumed, ATAU scheduled dengan janji CHECK_IN/CHECK_OUT, ATAU scheduled yang sudah mulai DAN tidak sedang menunggu persetujuan. Sisanya dibatalkan, kuota kembali, ikut direfund — sejalan aturan fase 2 "AWAITING selalu returned" — salah = refund satu sesi beda
- Task 8: Ruling: confirmPackageAppointment menulis BOOKED hanya dari PENDING (expectStatus) supaya janji yang baru dibatalkan admin tidak hidup lagi — salah = konfirmasi tertunda ke rekonsiliasi berikutnya
- Task 8: Ruling: gagal membangun rincian sesudah commit = 503 `purchase_view_failed` (kode sudah ada di endpoint 8), kontrak endpoint 4 ditambah; FE harus memuat ulang, bukan mengulang — salah = teks galat
- Task 8: Ruling: pendapatan pembelian batal staf = nilai sesi `consumed` saja, dikerjakan di Task 8 — salah = angka laporan
- Task 11: Ruling: kelima deviasi diterima (satu tulisan BOOKED bersama; nilai balik booked|skipped; 409 upstream_write_rejected bila hanya janjinya yang batal; tanggal/jam mustahil 422; audit ditulis juga saat 409)
- Task 11: Ruling: durasi yang dibeli dipakai juga di pemeriksaan slot (warisan fase 2 checkPackageSlot) — diperbaiki di sini untuk staf, tautan, dan checkout; dua minor (tandai lunas, kuota pada jalur 'skipped') ikut putaran 1 — salah = perubahan aditif di generateSlots
- Task 12: Ruling: sesi PENDING yang jam mulainya sudah lewat TIDAK dikonfirmasi (active maupun expired). Dibiarkan 24 jam setelah mulai (staf masih bisa check-in), sesudah itu janjinya dibatalkan dan kuota kembali (cancelled_unbooked), dicatat warning — sejalan "tak pernah terkonfirmasi = returned" — salah = satu sesi yang ternyata berlangsung kembali kuotanya
- Task 13: Ruling: field register di respons penjadwalan tautan (appointmentToken, client, appointmentId) hanya dikirim bila permintaan membawa header `X-Praktiqu-Register: 1` — FE live meneruskan seluruh `data` ke peramban, jadi tanpa ini nama+email pembeli bocor di jendela rilis BE->FE — salah = satu header ekstra
- Task 13: Ruling: token di replay checkout hanya untuk sesi berasal 'checkout' (kontrak: sesi awal)
- Task 13: Ruling: sisa itu dikerjakan di Task 14 (tes kontrak), kodenya sudah benar — salah = tidak ada
- Ruling: `next build` di gerbang dijalankan controller di worktree sementara dengan `npm ci` (next 14.2.35 sesuai lockfile), bukan di node_modules bersama yang masih 14.2.18 — salah = hanya waktu
- Ruling: temuan Task 14 (fixture kontrak null, schema.parse atas staffDetail nyata, backfill `refundAmount > 0` di berkas SQL, langkah plugin sebelum merge BE, kode galat di deskripsi OpenAPI, refundDoneBody strict, empat angka rekonsiliasi) digabung ke satu gelombang perbaikan review akhir — salah = tidak ada
- Ruling: I-1 — janji yang masih PENDING tidak pernah "memakai kuota" saat batal staf, walau jamnya lewat (mengganti bagian "sudah mulai" dari ruling Task 8) — salah = refund satu sesi yang ternyata berlangsung tanpa check-in
- Ruling: I-2 — pindah jadwal sesi paket melewati masa berlaku ditolak 422 beyond_validity, sesuai spec awal keputusan 8 ("semua sesi harus berlangsung sebelum kedaluwarsa") — salah = staf tak bisa memberi kelonggaran tanggal
- Ruling: I-3 (bawaan fase 2) ikut diperbaiki: rekonsiliasi mengecek order ke WooCommerce untuk pembelian pending yang tak bisa dibatalkan — uang sudah masuk — salah = beberapa panggilan WC ekstra per jam
- Ruling (dari review FE Task 7): `initiatePublicPayment` tidak menolak janji sesi paket (beda dengan ensureSessionPayment) — ditutup dengan 409 paid_by_package sebelum merge — salah = tidak ada

### FE
- Ruling: selisih kontrak BE dibawa lewat perubahan.md, bukan menulis ulang rencana — salah = implementer memakai kalimat lama, tertangkap di review
- Ruling: aturan PWA (lapisan(), tbl-kartu, tab-hp) ditambahkan karena main sudah memuatnya setelah rencana ditulis — salah = tidak ada
- Ruling: enam minor Task 1 (sukses tak terverifikasi, kalimat kirim ulang status 0/5xx, `forbidden` keliru, pesan throttle Inggris, KUNCIAN_429 terlalu lebar, celah tes) dikerjakan sebagai commit pertama Task 2 karena berkasnya sama — salah = diff Task 2 lebih besar
- Ruling: Task 3 (berkas JS baru, berdiri sendiri) dimulai bersamaan dengan re-review kecil Task 2 — salah = commit perbaikan menyelip di antara
- Ruling: Task 4 (markup) dimulai bersamaan dengan re-review kecil Task 3 — antarmuka JS-nya tetap — salah = penyesuaian kecil markup
- Ruling: tiga minor Task 4 (tombol muat ulang rincian, tes malas-muat, tes mode pemilik) dikerjakan sebagai commit pertama Task 5 — salah = tidak ada
- Task 5: Ruling: kuota gagal dimuat TIDAK diam — tampil satu baris "Paket klien gagal diperiksa" + Coba lagi, form biasa tetap jalan (spec: "berjalan seperti biasa tanpa pilihan itu") — salah = satu baris teks ekstra
- Task 5: Ruling: isian klien baru di desktop jadi dua kolom (niat aslinya; dulu gepeng karena x-show menghapus grid) dibiarkan dan diberitahukan ke user — salah = kembalikan satu pembungkus
- Ruling: Task 6 (berkas berbeda) dimulai bersamaan dengan re-review Task 5 — salah = tidak ada
- Ruling: Task 7 dimulai bersamaan dengan review Task 6 (diff kecil, metode berbeda di berkas yang sama) — salah = konflik kecil
- Ruling: smoke Task 8 berjalan di atas salinan 3138a02 bersamaan dengan review Task 7 — salah = ulangi satu alur bila perbaikannya menyentuh layar
- Ruling: Task 7 minor masuk gelombang akhir FE — (1) PIN portal dikirim di jalur paket seperti booking biasa (tanpa PIN klien tak bisa membuka portal), (2) kunci cache rusak → tetap tulis register tanpa kunci — salah = satu email PIN tambahan per klien baru
- Ruling: PIN portal di checkout dikirim saat pembelian (sebelum bayar), sama dengan booking biasa; pembelian "atur nanti semua" menerima PIN saat sesi pertama dijadwalkan — salah = email PIN ke klien yang tak jadi bayar (sudah begitu di booking biasa)

## Catatan kecil yang sengaja ditunda

### BE
- Task 1: minor (deferred): ulangi UPDATE backfill setelah BE fase 3 live (kode fase 2 masih bisa menulis refundAmount tanpa status) — masuk langkah Rilis
- Task 1: minor (deferred): tes backfill tidak menyemai baris DONE
- Task 2: minor (deferred): early return redundan di allocation.ts:58
- Task 4: minor (deferred): 410 belum di OpenAPI (Task 14); kalimat NOT_ACTIVE saat batal terasa aneh; replay checkout menerbitkan pt baru 7 hari
- Task 5: minor (deferred): Idempotency-Key publik tanpa awalan bisa menempati "paket-bayar:<id>" (butuh id pembelian; akibat hanya jeda)
- Task 5: minor (deferred): pemanggil yang kehilangan klaim >360 dtk tetap mencatat order; kegagalan WC ambigu bisa meninggalkan order tak terlacak (bawaan)
- Task 6: minor (deferred): mappingUsable vs salinan di view.ts:95/link.service.ts:82/purchase.service.ts:70; findDoctorById/findClinicById satu per id unik; batas 500 klien sebelum cakupan
- Task 7: minor (deferred): batas 3/jam bisa terlampaui bila bersamaan; kirim ulang sukses tidak menandai confirmationSentAt (email otomatis bisa menyusul dobel); celah assert status rute
- Task 8: minor (deferred): admin tak diberi tahu sesi yang di-check-in selama batal; email "menunggu persetujuan" bisa menyusul batal; email batal KiviCare bisa dobel (sapuan + batal)
- Task 8: minor (deferred): sesi APPROVED setelah cancelledAt bisa jadi consumed walau direfund; sesi check-in di tengah batal; galat ganda di cancelPending tanpa audit; dua sesi "kept" yang janjinya batal belakangan -> returned. Lihat task-8-report "Still open"
- Task 10: minor (deferred): tes item habis di samping item tersisa, zona waktu non-bawaan, peran CLIENT; take 20 sebelum saringan (NULL expiresAt duluan); hitungan tz+lastDate di 3 tempat
- Task 11: minor (deferred): "tandai lunas" pada sesi staf PENDING bisa menahannya untuk persetujuan; janji PENDING yatim bila proses mati sebelum recordSession (sama seperti tautan)
- Task 11: minor (deferred): audit settled tetap 'consumed' bila dibalik ke returned; celah detik batal admin vs pengembalian; tandai-lunas bergantung tabel paket terbaca
- Task 12: minor (deferred): gagal kirim permanen diulang tiap jam tanpa penanda; expired tak pernah jadi completed; dua listing di luar try (bawaan)
- Task 12: minor (deferred): sesi lewat jam tampil "Menunggu persetujuan" di email konfirmasi (paid.service.ts:122); gagal di antara batal dan settle -> consumed (reconcile:196-198); reminder-handler.ts completeApproval tanpa penjaga jam; auto-batal KiviCare atas PENDING -> consumed (belum diverifikasi)
- Minor akhir (deferred): order WC terhapus permanen (404 order_not_found) tak pernah melepas pembelian; menyerah 24 jam tidak menutup order WC; sesi pembelian pending_payment bisa dipindah melewati masa berlaku; audit batal pending_payment ditulis setelah pelepasan; sapuan bisa consumed untuk sesi yang direfund (pendapatan lebih)

### FE
- Task 2: minor (deferred): lastDate bukan string/null dibaca unavailable
- Task 3: minor (deferred): 429 dari hosting (bukan JSON) masih berbunyi "mungkin sudah terkirim/dibatalkan"
- Task 5: minor (deferred): sesudah memakai kuota terakhir, form di bawah pesan sukses kembali ke tanggal awal
- Task 6: minor (deferred): status() menganggap semua 410 = kedaluwarsa (tidak mencocokkan kode)
- Gelombang akhir: di Paket Klien, penolakan 429/403 tanpa pesan bisa menimpa kalimat "Email mungkin sudah terkirim" dari percobaan sebelumnya.
