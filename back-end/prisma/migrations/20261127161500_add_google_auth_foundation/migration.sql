-- Keep existing password digests and require MySQL's online DDL path.
ALTER TABLE `users`
    MODIFY COLUMN `password_hash` VARCHAR(255) NULL,
    ALGORITHM=INPLACE, LOCK=NONE;

CREATE TABLE `oauth_identities` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `user_id` INTEGER NOT NULL,
    `provider` ENUM('GOOGLE') NOT NULL,
    `subject` VARBINARY(255) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`id`),
    UNIQUE INDEX `oauth_identities_provider_subject_key` (`provider`, `subject`),
    UNIQUE INDEX `oauth_identities_user_id_provider_key` (`user_id`, `provider`),
    CONSTRAINT `oauth_identities_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `oauth_attempts` (
    `handle_hash` BINARY(32) NOT NULL,
    `state_hash` BINARY(32) NOT NULL,
    `nonce_hash` BINARY(32) NOT NULL,
    `pkce_verifier_ciphertext` VARBINARY(512) NOT NULL,
    `return_to` VARCHAR(2048) NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `consumed_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`handle_hash`),
    UNIQUE INDEX `oauth_attempts_state_hash_key` (`state_hash`),
    INDEX `oauth_attempts_expires_at_idx` (`expires_at`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `google_onboardings` (
    `handle_hash` BINARY(32) NOT NULL,
    `provider` ENUM('GOOGLE') NOT NULL DEFAULT 'GOOGLE',
    `subject` VARBINARY(255) NOT NULL,
    `email` VARCHAR(191) NOT NULL,
    `suggested_full_name` VARCHAR(150) NULL,
    `return_to` VARCHAR(2048) NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `consumed_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`handle_hash`),
    INDEX `google_onboardings_expires_at_idx` (`expires_at`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `welcome_email_events` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `user_id` INTEGER NOT NULL,
    `status` ENUM('PENDING', 'SENDING', 'ACCEPTED', 'FAILED', 'UNKNOWN') NOT NULL DEFAULT 'PENDING',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `next_attempt_at` DATETIME(3) NULL,
    `lease_owner` VARCHAR(100) NULL,
    `lease_expires_at` DATETIME(3) NULL,
    `accepted_at` DATETIME(3) NULL,
    `provider_message_id` VARCHAR(255) NULL,
    `last_error_code` VARCHAR(100) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`),
    UNIQUE INDEX `welcome_email_events_user_id_key` (`user_id`),
    INDEX `welcome_email_events_status_next_attempt_at_idx` (`status`, `next_attempt_at`),
    INDEX `welcome_email_events_lease_expires_at_idx` (`lease_expires_at`),
    CONSTRAINT `welcome_email_events_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
