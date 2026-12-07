-- Expand Job Alert data with capture disabled. Preserve existing publication and delivery history.

-- AlterTable
ALTER TABLE `job_alerts` ADD COLUMN `deleted_at` DATETIME(3) NULL,
    ADD COLUMN `next_digest_at` DATETIME(3) NULL,
    ADD COLUMN `scan_version` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `scope_revision` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `start_after_publication_seq` BIGINT NULL;

-- AlterTable
ALTER TABLE `job_alert_events` ADD COLUMN `attempt_started_at` DATETIME(3) NULL,
    ADD COLUMN `delivery_contract_version` SMALLINT UNSIGNED NOT NULL DEFAULT 1,
    ADD COLUMN `dispatch_authorized_at` DATETIME(3) NULL,
    ADD COLUMN `lease_token` CHAR(36) NULL,
    ADD COLUMN `scope_revision` INTEGER NULL,
    ADD COLUMN `skip_reason` VARCHAR(100) NULL,
    MODIFY `in_app_status` ENUM('PENDING', 'PROCESSING', 'SENT', 'FAILED', 'UNKNOWN', 'SKIPPED') NOT NULL DEFAULT 'PENDING',
    MODIFY `email_status` ENUM('PENDING', 'PROCESSING', 'SENT', 'FAILED', 'UNKNOWN', 'SKIPPED') NOT NULL DEFAULT 'PENDING';

-- CreateTable
CREATE TABLE `alert_publication_control` (
    `id` TINYINT UNSIGNED NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 0,
    `capture_epoch` INTEGER NOT NULL DEFAULT 0,
    `capture_enabled` BOOLEAN NOT NULL DEFAULT false,
    `last_publication_seq` BIGINT NOT NULL DEFAULT 0,

    PRIMARY KEY (`id`),
    CONSTRAINT `alert_publication_control_singleton` CHECK (`id` = 1)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `job_publications` (
    `job_id` INTEGER NOT NULL,
    `publication_seq` BIGINT NOT NULL,
    `published_at` DATETIME(3) NOT NULL,
    `capture_epoch` INTEGER NOT NULL,
    `audience_high_alert_id` INTEGER NOT NULL,
    `fanout_after_alert_id` INTEGER NOT NULL DEFAULT 0,
    `status` ENUM('PENDING', 'FANOUT', 'DONE', 'SUPPRESSED') NOT NULL DEFAULT 'PENDING',
    `runnable_at` DATETIME(3) NOT NULL,
    `lease_owner` VARCHAR(100) NULL,
    `lease_token` CHAR(36) NULL,
    `lease_expires_at` DATETIME(3) NULL,
    `version` INTEGER NOT NULL DEFAULT 0,

    UNIQUE INDEX `job_publications_publication_seq_key`(`publication_seq`),
    INDEX `job_publications_runnable_idx`(`capture_epoch`, `status`, `runnable_at`, `publication_seq`),
    INDEX `job_publications_recovery_idx`(`status`, `lease_expires_at`, `publication_seq`),
    PRIMARY KEY (`job_id`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `job_alert_match_work` (
    `alert_id` INTEGER NOT NULL,
    `job_id` INTEGER NOT NULL,
    `publication_seq` BIGINT NOT NULL,
    `scope_revision` INTEGER NOT NULL,
    `queued_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `job_alert_match_work_reserve_idx`(`alert_id`, `scope_revision`, `publication_seq`, `job_id`),
    INDEX `job_alert_match_work_job_idx`(`job_id`),
    PRIMARY KEY (`alert_id`, `job_id`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `job_alerts_owner_live_idx` ON `job_alerts`(`candidate_id`, `deleted_at`, `id`);

-- CreateIndex
CREATE INDEX `job_alerts_digest_due_idx` ON `job_alerts`(`is_active`, `deleted_at`, `next_digest_at`, `id`);

-- CreateIndex
CREATE INDEX `job_alert_events_delivery_due_idx` ON `job_alert_events`(`delivery_contract_version`, `status`, `email_status`, `next_retry_at`, `id`);

-- CreateIndex
CREATE INDEX `job_alert_events_delivery_recovery_idx` ON `job_alert_events`(`delivery_contract_version`, `status`, `email_status`, `lease_expires_at`, `id`);

-- AddForeignKey
ALTER TABLE `job_publications` ADD CONSTRAINT `job_publications_job_id_fkey` FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `job_alert_match_work` ADD CONSTRAINT `job_alert_match_work_alert_id_fkey` FOREIGN KEY (`alert_id`) REFERENCES `job_alerts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `job_alert_match_work` ADD CONSTRAINT `job_alert_match_work_job_id_fkey` FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- Initialize the disabled admission fence using column defaults.
INSERT INTO `alert_publication_control` (`id`) VALUES (1);
