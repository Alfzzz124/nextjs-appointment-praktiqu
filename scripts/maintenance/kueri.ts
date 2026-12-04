// scripts/maintenance/kueri.ts
import type { Config } from './config';

/** Tanggal hari ini di WIB. Kolom tanggal KiviCare adalah tanggal lokal klinik. */
const HARI_INI = 'DATE(UTC_TIMESTAMP() + INTERVAL 7 HOUR)';

/** Satu SELECT per id. Kolom Prisma (camelCase) disimpan UTC. */
export function susunKueri(c: Config): Record<string, string> {
  const klinikUji = c.testClinicId; // bilangan bulat tervalidasi di muatConfig
  return {
    j1_reminder: `
      SELECT status, COUNT(*) AS jumlah
      FROM wp_actionscheduler_actions
      WHERE hook = 'praktiqu_session_send_reminder'
        AND scheduled_date_gmt >= UTC_TIMESTAMP() - INTERVAL 7 DAY
        AND scheduled_date_gmt < UTC_TIMESTAMP() - INTERVAL 1 HOUR
      GROUP BY status`,

    j2_job: `
      SELECT hook,
        SUM(status = 'pending' AND scheduled_date_gmt < UTC_TIMESTAMP() - INTERVAL 1 HOUR) AS macet,
        SUM(status = 'failed' AND scheduled_date_gmt >= UTC_TIMESTAMP() - INTERVAL 7 DAY) AS gagal,
        SUM(status = 'complete' AND scheduled_date_gmt >= UTC_TIMESTAMP() - INTERVAL 7 DAY) AS selesai
      FROM wp_actionscheduler_actions
      WHERE hook IN ('praktiqu_session_auto_complete', 'praktiqu_payment_auto_cancel',
                     'praktiqu_booking_unpaid_cancel', 'praktiqu_approval_reminder')
      GROUP BY hook`,

    j3_antrean: `
      SELECT
        (SELECT COUNT(*) FROM wp_actionscheduler_actions
          WHERE hook LIKE 'praktiqu\\_%' AND status = 'pending'
            AND scheduled_date_gmt < UTC_TIMESTAMP() - INTERVAL 1 HOUR) AS macet,
        (SELECT COUNT(*) FROM wp_actionscheduler_actions
          WHERE hook LIKE 'praktiqu\\_%' AND status = 'failed'
            AND scheduled_date_gmt >= UTC_TIMESTAMP() - INTERVAL 7 DAY) AS gagal,
        (SELECT COUNT(*) FROM wp_actionscheduler_claims
          WHERE date_created_gmt < UTC_TIMESTAMP() - INTERVAL 1 HOUR) AS klaim_lama`,

    d1_pending_lewat: `
      SELECT a.id AS janji, a.doctor_id AS psikolog, a.clinic_id AS klinik,
             a.appointment_start_date AS tanggal
      FROM wp_kc_appointments a
      WHERE a.status = 2 AND a.appointment_start_date < ${HARI_INI}
        AND a.appointment_start_date >= ${HARI_INI} - INTERVAL 90 DAY
        AND a.clinic_id <> ${klinikUji}
      ORDER BY a.appointment_start_date DESC
      LIMIT 200`,

    d2_bentrok: `
      SELECT a.id AS janji_a, b.id AS janji_b, a.doctor_id AS psikolog,
             a.appointment_start_date AS tanggal,
             TIME_FORMAT(a.appointment_start_time, '%H:%i') AS mulai_a,
             TIME_FORMAT(b.appointment_start_time, '%H:%i') AS mulai_b
      FROM wp_kc_appointments a
      JOIN wp_kc_appointments b
        ON b.doctor_id = a.doctor_id
       AND b.appointment_start_date = a.appointment_start_date
       AND b.id > a.id
       AND a.appointment_start_time < b.appointment_end_time
       AND b.appointment_start_time < a.appointment_end_time
      WHERE a.status IN (1, 2, 4) AND b.status IN (1, 2, 4)
        AND a.appointment_start_date >= ${HARI_INI}
      ORDER BY tanggal
      LIMIT 100`,

    d3_tanpa_harga: `
      SELECT a.id AS janji, a.doctor_id AS psikolog, a.clinic_id AS klinik,
             m.service_id AS layanan, a.appointment_start_date AS tanggal
      FROM wp_kc_appointments a
      JOIN wp_kc_appointment_service_mapping m ON m.appointment_id = a.id
      WHERE a.status IN (1, 2, 4) AND a.appointment_start_date >= ${HARI_INI}
        AND NOT EXISTS (
          SELECT 1 FROM wp_kc_service_doctor_mapping s
          WHERE s.service_id = m.service_id AND s.doctor_id = a.doctor_id
            AND s.clinic_id = a.clinic_id AND s.status = 1)
      ORDER BY tanggal
      LIMIT 100`,

    d4_approval_lama: `
      SELECT appointmentId AS janji, doctorWpUserId AS psikolog,
             TIMESTAMPDIFF(HOUR, requestedAt, UTC_TIMESTAMP()) AS umur_jam
      FROM session_approvals
      WHERE state = 'AWAITING' AND requestedAt < UTC_TIMESTAMP() - INTERVAL 24 HOUR
        AND clinicId <> ${klinikUji}
      ORDER BY requestedAt
      LIMIT 100`,

    p3_bayar_nyangkut: `
      SELECT o.wcOrderId AS order_wc, o.appointmentId AS janji,
             DATE_FORMAT(o.paidAt, '%Y-%m-%d %H:%i') AS dibayar_utc
      FROM payment_orders o
      JOIN wp_kc_appointments a ON a.id = o.appointmentId
      WHERE o.source = 'public' AND o.status = 'paid'
        AND o.paidAt < UTC_TIMESTAMP() - INTERVAL 1 HOUR
        AND o.paidAt >= UTC_TIMESTAMP() - INTERVAL 7 DAY
        AND a.status = 2
        AND NOT EXISTS (SELECT 1 FROM session_approvals s WHERE s.appointmentId = a.id)
      LIMIT 100`,

    g1_google: `
      SELECT COALESCE(u.display_name, CONCAT('ID ', g.professionalId)) AS nama, g.status,
             DATE_FORMAT(g.lastErrorAt, '%Y-%m-%d %H:%i') AS error_terakhir_utc,
             (g.lastErrorAt IS NOT NULL AND g.lastErrorAt >= UTC_TIMESTAMP() - INTERVAL 7 DAY) AS error_minggu_ini
      FROM google_calendar_connections g
      LEFT JOIN wp_users u ON u.ID = g.professionalId
      ORDER BY nama`,

    a3_plugin: `
      SELECT (option_value LIKE '%praktiqu-endpoint/praktiqu-endpoint.php%') AS aktif
      FROM wp_options WHERE option_name = 'active_plugins'`,

    s3_db: `
      SELECT ROUND(SUM(data_length + index_length) / 1024 / 1024) AS ukuran_mb,
             @@max_user_connections AS batas_koneksi,
             (SELECT COUNT(*) FROM information_schema.PROCESSLIST
               WHERE USER = SUBSTRING_INDEX(CURRENT_USER(), '@', 1)) AS koneksi_user
      FROM information_schema.TABLES WHERE table_schema = DATABASE()`,
  };
}
