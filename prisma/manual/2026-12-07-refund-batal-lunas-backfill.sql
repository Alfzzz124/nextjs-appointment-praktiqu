-- Backfill: paid bookings that were cancelled before refund-on-cancel shipped.
--
-- Until 2026-12-07 only a booking still waiting for its psychologist was put on the refund
-- list when it was cancelled. A paid booking cancelled after approval (test booking 3431),
-- or one that never went through approval, kept refundStatus NONE or had no
-- session_approvals row at all, so the Refund tab of the Persetujuan page never showed it.
-- This puts those rows on the list once. Nothing else changes: no appointment is touched,
-- and nobody is mailed.
--
-- Run by hand, per environment, AFTER the Next.js with refund-on-cancel is live (rows
-- cancelled between this script and the deploy would be missed otherwise):
--   1. Run the two SELECTs (dry run) and review them. A refund that was already returned
--      outside the app can be marked done afterwards in the Refund tab, with a note; a
--      row that should not be on the list at all (e.g. a test booking) can be excluded by
--      adding `AND a.id NOT IN (...)` to BOTH the SELECT and the matching write below.
--   2. Run the transaction interactively and COMMIT by hand (it ends without one).
--
-- Same rules as src/services/payments/refund-on-cancel.ts: "paid" = a session_approvals
-- record, or a payment_orders row with status 'paid'. wp_kc_appointments.status 0 is
-- CANCELLED (not 1, which is BOOKED).

-- ---------------------------------------------------------------- dry run --

-- A. Approved, then cancelled: APPROVED → CANCELLED, refund NEEDED.
SELECT sa.appointmentId, sa.clinicId, sa.doctorWpUserId, sa.paymentOrderId, sa.decidedAt AS approvedAt,
       a.appointment_start_date AS slotDate, po.wcOrderId, po.expectedAmount, po.chargedCurrency
FROM session_approvals sa
JOIN wp_kc_appointments a ON a.id = sa.appointmentId
LEFT JOIN payment_orders po ON po.id = sa.paymentOrderId
WHERE sa.state = 'APPROVED' AND sa.refundStatus = 'NONE' AND a.status = 0
ORDER BY sa.appointmentId;

-- B. No approval record, a paid order, and cancelled: a new CANCELLED row, refund NEEDED.
SELECT a.id AS appointmentId, a.clinic_id, a.doctor_id, a.appointment_start_date AS slotDate,
       po.id AS paymentOrderId, po.wcOrderId, po.expectedAmount, po.chargedCurrency, po.paidAt
FROM wp_kc_appointments a
JOIN payment_orders po ON CAST(po.appointmentId AS UNSIGNED) = a.id AND po.status = 'paid'
LEFT JOIN session_approvals sa ON sa.appointmentId = a.id
WHERE a.status = 0 AND sa.appointmentId IS NULL
ORDER BY a.id, po.paidAt;

-- ------------------------------------------------------------------ write --

START TRANSACTION;

UPDATE session_approvals sa
JOIN wp_kc_appointments a ON a.id = sa.appointmentId
SET sa.state = 'CANCELLED',
    sa.refundStatus = 'NEEDED',
    sa.decidedAt = NOW(3),
    sa.decidedBy = NULL,
    sa.rejectReason = NULL
WHERE sa.state = 'APPROVED' AND sa.refundStatus = 'NONE' AND a.status = 0;
SELECT ROW_COUNT() AS updated_a;

-- One row per appointment: the latest paid order, as refund-on-cancel picks it.
INSERT INTO session_approvals
  (appointmentId, doctorWpUserId, clinicId, paymentOrderId, state, requestedAt, decidedAt, refundStatus)
SELECT a.id, a.doctor_id, a.clinic_id,
       (SELECT po2.id FROM payment_orders po2
         WHERE CAST(po2.appointmentId AS UNSIGNED) = a.id AND po2.status = 'paid'
         ORDER BY po2.paidAt DESC, po2.createdAt DESC LIMIT 1),
       'CANCELLED', NOW(3), NOW(3), 'NEEDED'
FROM wp_kc_appointments a
LEFT JOIN session_approvals sa ON sa.appointmentId = a.id
WHERE a.status = 0
  AND sa.appointmentId IS NULL
  AND EXISTS (SELECT 1 FROM payment_orders po
               WHERE CAST(po.appointmentId AS UNSIGNED) = a.id AND po.status = 'paid');

SELECT ROW_COUNT() AS inserted_b;

-- Run this part in an interactive mysql session: COMMIT only when updated_a and inserted_b
-- match the two dry-run SELECTs, otherwise ROLLBACK.
-- COMMIT;
