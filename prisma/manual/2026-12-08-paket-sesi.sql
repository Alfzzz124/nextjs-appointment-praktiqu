-- Paket sesi (spec docs/superpowers/specs/2026-12-08-paket-sesi-design.md §1).
-- Terapkan manual per lingkungan, SEBELUM backend yang membacanya live:
--   mysql -u <user> -p <database> < prisma/manual/2026-12-08-paket-sesi.sql
--
-- Ditulis tangan, bukan digenerate: DB ini juga menampung tabel wp_* milik KiviCare, dan
-- `prisma db push` akan mencoba menyelaraskannya dengan skema yang tidak menggambarkannya.
--
-- Nama kolom camelCase, sama seperti payment_orders dan service_type_clinics. Id paket dan
-- pembelian adalah cuid; id WordPress/KiviCare disimpan sebagai BIGINT UNSIGNED. Uang di
-- tabel pembelian disimpan DECIMAL(12,2) dalam mata uang pembelian (IDR atau USD).
--
-- ALTER TABLE payment_orders di akhir tidak idempoten di MySQL 8: menjalankan berkas ini
-- untuk kedua kalinya gagal di baris itu dengan "Duplicate column", dan itu aman.

CREATE TABLE IF NOT EXISTS `service_packages` (
  `id`           varchar(191)    NOT NULL,
  `doctorId`     bigint unsigned NOT NULL,
  `clinicId`     bigint unsigned NOT NULL,
  `name`         varchar(150)    NOT NULL,
  `description`  text            NULL,
  `price`        int             NOT NULL,
  `priceUsd`     decimal(10,2)   NULL,
  `validityDays` int             NULL,
  `isActive`     tinyint(1)      NOT NULL DEFAULT 1,
  `isPublic`     tinyint(1)      NOT NULL DEFAULT 1,
  `createdBy`    varchar(191)    NOT NULL,
  `createdAt`    datetime(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt`    datetime(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `service_packages_doctorId_clinicId_idx` (`doctorId`, `clinicId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `service_package_items` (
  `id`        varchar(191)    NOT NULL,
  `packageId` varchar(191)    NOT NULL,
  `mappingId` bigint unsigned NOT NULL,
  `quantity`  int             NOT NULL,
  `sortOrder` int             NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `service_package_items_packageId_mappingId_key` (`packageId`, `mappingId`),
  CONSTRAINT `service_package_items_packageId_fkey` FOREIGN KEY (`packageId`)
    REFERENCES `service_packages` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `package_purchases` (
  `id`                varchar(191)    NOT NULL,
  `packageId`         varchar(191)    NOT NULL,
  `patientId`         bigint unsigned NOT NULL,
  `doctorId`          bigint unsigned NOT NULL,
  `clinicId`          bigint unsigned NOT NULL,
  `status`            varchar(20)     NOT NULL,
  `packageName`       varchar(150)    NOT NULL,
  `price`             int             NOT NULL,
  `priceUsd`          decimal(10,2)   NULL,
  `currency`          varchar(3)      NOT NULL DEFAULT 'IDR',
  `validityDays`      int             NULL,
  `purchasedAt`       datetime(3)     NULL,
  `expiresAt`         datetime(3)     NULL,
  `cancelledAt`       datetime(3)     NULL,
  `cancelReason`      varchar(40)     NULL,
  `scheduleTokenHash` char(64)        NOT NULL,
  `refundAmount`      decimal(12,2)   NULL,
  `createdAt`         datetime(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt`         datetime(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `package_purchases_scheduleTokenHash_key` (`scheduleTokenHash`),
  KEY `package_purchases_packageId_idx` (`packageId`),
  KEY `package_purchases_patientId_idx` (`patientId`),
  KEY `package_purchases_doctorId_status_idx` (`doctorId`, `status`),
  KEY `package_purchases_status_expiresAt_idx` (`status`, `expiresAt`),
  CONSTRAINT `package_purchases_packageId_fkey` FOREIGN KEY (`packageId`)
    REFERENCES `service_packages` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `package_purchase_items` (
  `id`              varchar(191)    NOT NULL,
  `purchaseId`      varchar(191)    NOT NULL,
  `mappingId`       bigint unsigned NOT NULL,
  `serviceId`       bigint unsigned NOT NULL,
  `serviceName`     varchar(255)    NOT NULL,
  `durationMinutes` int             NOT NULL,
  `quantity`        int             NOT NULL,
  `normalPrice`     decimal(12,2)   NOT NULL,
  `allocatedAmount` decimal(12,2)   NOT NULL,
  `allocatedLast`   decimal(12,2)   NOT NULL,
  `sortOrder`       int             NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  KEY `package_purchase_items_purchaseId_idx` (`purchaseId`),
  CONSTRAINT `package_purchase_items_purchaseId_fkey` FOREIGN KEY (`purchaseId`)
    REFERENCES `package_purchases` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `package_purchase_sessions` (
  `id`             varchar(191)    NOT NULL,
  `purchaseItemId` varchar(191)    NOT NULL,
  `appointmentId`  bigint unsigned NOT NULL,
  `status`         varchar(20)     NOT NULL,
  `amount`         decimal(12,2)   NOT NULL,
  `origin`         varchar(20)     NOT NULL,
  `resolvedAt`     datetime(3)     NULL,
  `createdAt`      datetime(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `package_purchase_sessions_appointmentId_key` (`appointmentId`),
  KEY `package_purchase_sessions_purchaseItemId_status_idx` (`purchaseItemId`, `status`),
  CONSTRAINT `package_purchase_sessions_purchaseItemId_fkey` FOREIGN KEY (`purchaseItemId`)
    REFERENCES `package_purchase_items` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE `payment_orders`
  ADD COLUMN `packagePurchaseId` varchar(191) NULL,
  ADD KEY `payment_orders_packagePurchaseId_idx` (`packagePurchaseId`);
