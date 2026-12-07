ALTER TABLE `companies`
  ADD COLUMN `tax_code` VARCHAR(14) NULL,
  ADD UNIQUE INDEX `companies_tax_code_key` (`tax_code`);

ALTER TABLE `company_verification_requests`
  ADD COLUMN `tax_code` VARCHAR(14) NULL,
  ADD COLUMN `license_file_name` VARCHAR(255) NULL,
  ADD COLUMN `license_pdf` MEDIUMBLOB NULL;
