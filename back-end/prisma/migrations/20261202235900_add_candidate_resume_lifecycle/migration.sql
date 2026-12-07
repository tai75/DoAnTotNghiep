-- Preserve every existing resume as active with lifecycle version zero.
ALTER TABLE `candidate_resumes`
  ADD COLUMN `archived_at` DATETIME(3) NULL DEFAULT NULL,
  ADD COLUMN `lifecycle_version` INT NOT NULL DEFAULT 0,
  ADD INDEX `candidate_resumes_lifecycle_active_idx` (`candidate_id`, `archived_at`, `created_at`, `id`),
  ADD INDEX `candidate_resumes_lifecycle_archive_idx` (`candidate_id`, `archived_at`, `id`);
