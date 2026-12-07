-- CreateTable
CREATE TABLE `job_categories` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `slug` VARCHAR(80) NOT NULL,
    `name_vi` VARCHAR(120) NOT NULL,
    `sort_order` INTEGER NOT NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,

    UNIQUE INDEX `job_categories_slug_key`(`slug`),
    PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Insert system reference data
INSERT INTO `job_categories` (`id`, `slug`, `name_vi`, `sort_order`, `is_active`) VALUES
    (1, 'kinh-doanh-ban-hang', 'Kinh doanh và bán hàng', 10, TRUE),
    (2, 'cham-soc-khach-hang', 'Chăm sóc khách hàng', 20, TRUE),
    (3, 'marketing-truyen-thong', 'Marketing và truyền thông', 30, TRUE),
    (4, 'ke-toan-kiem-toan', 'Kế toán và kiểm toán', 40, TRUE),
    (5, 'tai-chinh-ngan-hang-bao-hiem', 'Tài chính, ngân hàng và bảo hiểm', 50, TRUE),
    (6, 'hanh-chinh-nhan-su', 'Hành chính và nhân sự', 60, TRUE),
    (7, 'phap-ly-tuan-thu', 'Pháp lý và tuân thủ', 70, TRUE),
    (8, 'giao-duc-dao-tao', 'Giáo dục và đào tạo', 80, TRUE),
    (9, 'y-te-duoc', 'Y tế và dược', 90, TRUE),
    (10, 'du-lich-khach-san-am-thuc', 'Du lịch, khách sạn và ẩm thực', 100, TRUE),
    (11, 'van-tai-kho-van', 'Vận tải và kho vận', 110, TRUE),
    (12, 'mua-hang-chuoi-cung-ung', 'Mua hàng và chuỗi cung ứng', 120, TRUE),
    (13, 'san-xuat-van-hanh', 'Sản xuất và vận hành', 130, TRUE),
    (14, 'ky-thuat-bao-tri', 'Kỹ thuật và bảo trì', 140, TRUE),
    (15, 'xay-dung-kien-truc', 'Xây dựng và kiến trúc', 150, TRUE),
    (16, 'bat-dong-san', 'Bất động sản', 160, TRUE),
    (17, 'nong-nghiep-moi-truong', 'Nông nghiệp và môi trường', 170, TRUE),
    (18, 'thiet-ke-sang-tao', 'Thiết kế và sáng tạo', 180, TRUE),
    (19, 'cong-nghe-du-lieu', 'Công nghệ thông tin và dữ liệu', 190, TRUE),
    (20, 'nghien-cuu-khoa-hoc', 'Nghiên cứu và khoa học', 200, TRUE),
    (21, 'dich-vu-cong-dong', 'Dịch vụ cộng đồng', 210, TRUE),
    (22, 'nganh-nghe-khac', 'Ngành nghề khác', 220, TRUE);

-- AlterTable: install the nullable column, index and constraint together.
ALTER TABLE `jobs`
    ADD COLUMN `job_category_id` INTEGER NULL,
    ADD INDEX `jobs_job_category_id_idx`(`job_category_id`),
    ADD CONSTRAINT `jobs_job_category_id_fkey` FOREIGN KEY (`job_category_id`)
        REFERENCES `job_categories`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
