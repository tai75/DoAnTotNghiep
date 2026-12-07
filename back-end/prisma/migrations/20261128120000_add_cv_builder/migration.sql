-- CreateTable
CREATE TABLE `cv_drafts` (
    `id` CHAR(36) NOT NULL,
    `candidate_id` INTEGER NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `document` JSON NOT NULL,
    `schema_version` SMALLINT NOT NULL,
    `revision` INTEGER NOT NULL DEFAULT 1,
    `template_id` VARCHAR(24) NOT NULL,
    `font_id` VARCHAR(24) NOT NULL,
    `palette_id` VARCHAR(24) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `cv_drafts_owner_updated_idx`(`candidate_id`, `updated_at`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `cv_draft_mutations` (
    `candidate_id` INTEGER NOT NULL,
    `operation_id` CHAR(36) NOT NULL,
    `kind` ENUM('CREATE', 'UPDATE', 'DELETE') NOT NULL,
    `draft_id` CHAR(36) NOT NULL,
    `input_hash` CHAR(64) NOT NULL,
    `revision` INTEGER NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expires_at` DATETIME(3) NOT NULL,

    INDEX `cv_draft_mutations_expiry_idx`(`expires_at`),
    PRIMARY KEY (`candidate_id`, `operation_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `cv_pdf_exports` (
    `id` CHAR(36) NOT NULL,
    `candidate_id` INTEGER NOT NULL,
    `operation_id` CHAR(36) NOT NULL,
    `draft_id` CHAR(36) NOT NULL,
    `revision` INTEGER NOT NULL,
    `input_hash` CHAR(64) NOT NULL,
    `snapshot` JSON NULL,
    `template_id` VARCHAR(24) NOT NULL,
    `template_version` VARCHAR(64) NOT NULL,
    `font_id` VARCHAR(24) NOT NULL,
    `font_version` VARCHAR(128) NOT NULL,
    `palette_id` VARCHAR(24) NOT NULL,
    `renderer_version` VARCHAR(128) NOT NULL,
    `page_spec_version` VARCHAR(24) NOT NULL,
    `status` ENUM('QUEUED', 'RENDERING', 'READY', 'FAILED', 'CANCELLED', 'EXPIRED') NOT NULL,
    `failure_code` VARCHAR(48) NULL,
    `lease_id` CHAR(36) NULL,
    `lease_until` DATETIME(3) NULL,
    `storage_key` VARCHAR(40) NULL,
    `content_hash` CHAR(64) NULL,
    `size_bytes` INTEGER NULL,
    `page_count` SMALLINT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expires_at` DATETIME(3) NULL,
    `retain_until` DATETIME(3) NOT NULL,

    UNIQUE INDEX `cv_pdf_exports_storage_uk`(`storage_key`),
    INDEX `cv_pdf_exports_owner_draft_idx`(`candidate_id`, `draft_id`, `status`),
    INDEX `cv_pdf_exports_queue_idx`(`status`, `created_at`),
    INDEX `cv_pdf_exports_lease_idx`(`status`, `lease_until`),
    INDEX `cv_pdf_exports_expiry_idx`(`status`, `expires_at`),
    INDEX `cv_pdf_exports_retention_idx`(`retain_until`),
    UNIQUE INDEX `cv_pdf_exports_owner_op_uk`(`candidate_id`, `operation_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `cv_resume_publishes` (
    `candidate_id` INTEGER NOT NULL,
    `operation_id` CHAR(36) NOT NULL,
    `export_id` CHAR(36) NOT NULL,
    `draft_id` CHAR(36) NOT NULL,
    `revision` INTEGER NOT NULL,
    `input_hash` CHAR(64) NOT NULL,
    `template_version` VARCHAR(64) NOT NULL,
    `renderer_version` VARCHAR(128) NOT NULL,
    `content_hash` CHAR(64) NOT NULL,
    `storage_key` VARCHAR(40) NOT NULL,
    `status` ENUM('PENDING', 'RETRYABLE', 'COMMITTED', 'ABANDONED') NOT NULL,
    `lease_id` CHAR(36) NULL,
    `lease_until` DATETIME(3) NULL,
    `resume_id` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `retain_until` DATETIME(3) NOT NULL,

    UNIQUE INDEX `cv_resume_publishes_storage_uk`(`storage_key`),
    UNIQUE INDEX `cv_resume_publishes_resume_uk`(`resume_id`),
    INDEX `cv_resume_publishes_owner_export_idx`(`candidate_id`, `export_id`, `status`),
    INDEX `cv_resume_publishes_lease_idx`(`status`, `lease_until`),
    INDEX `cv_resume_publishes_retention_idx`(`retain_until`),
    PRIMARY KEY (`candidate_id`, `operation_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `cv_drafts` ADD CONSTRAINT `cv_drafts_candidate_id_fkey` FOREIGN KEY (`candidate_id`) REFERENCES `candidates`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `cv_draft_mutations` ADD CONSTRAINT `cv_draft_mutations_candidate_id_fkey` FOREIGN KEY (`candidate_id`) REFERENCES `candidates`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `cv_pdf_exports` ADD CONSTRAINT `cv_pdf_exports_candidate_id_fkey` FOREIGN KEY (`candidate_id`) REFERENCES `candidates`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `cv_resume_publishes` ADD CONSTRAINT `cv_resume_publishes_candidate_id_fkey` FOREIGN KEY (`candidate_id`) REFERENCES `candidates`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `cv_resume_publishes` ADD CONSTRAINT `cv_resume_publishes_resume_id_fkey` FOREIGN KEY (`resume_id`) REFERENCES `candidate_resumes`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
