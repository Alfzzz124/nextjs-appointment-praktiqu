-- Jenis layanan buatan klinik ("jenis layanan ketikan sendiri").
-- Apply by hand, per environment, BEFORE the backend that reads it goes live:
--   mysql -u <user> -p <database> < prisma/manual/2026-11-30-service-type-clinics.sql
--
-- Written out rather than generated because this database also holds KiviCare's
-- wp_* tables, and `prisma db push` would try to reconcile them against a schema
-- that does not describe them.
--
-- The type itself is still an ordinary KiviCare row in wp_kc_static_data
-- (type = 'service_type'): wp_kc_services.type joins to its `value`, and KiviCare's
-- own screens keep working. This table only says WHICH clinic made it.
--
--   * A service_type row WITHOUT a row here is built in and shown to every clinic.
--   * A service_type row WITH a row here is shown only to that clinic.
--
-- Not stored in wp_kc_static_data.parent_id: KiviCare uses that column for a
-- static-data hierarchy (KCStaticData::children), not for clinics.
--
-- `createdBy` is users.id (a cuid) of whoever typed the new type.
-- Without this table the backend answers 500 on GET /api/v1/service-categories.

CREATE TABLE IF NOT EXISTS `service_type_clinics` (
  `staticDataId`  bigint unsigned NOT NULL,
  `clinicId`      bigint unsigned NOT NULL,
  `createdBy`     varchar(191)    NOT NULL,
  `createdAt`     datetime(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`staticDataId`),
  KEY `service_type_clinics_clinicId_idx` (`clinicId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
