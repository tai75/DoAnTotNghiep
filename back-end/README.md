# Job Connect API

REST API dùng Node.js, Express, Prisma và MySQL. Xem [hướng dẫn chạy Local](../README.md#chạy-local) để cài dependency và kiểm tra source.

## Kiểm tra source

Trong thư mục này, dùng `npm ci`, `npm run prisma:generate`, `npx --no-install prisma validate` và `npm test`. Đặt `DATABASE_URL` theo cú pháp MySQL để validate. Chuỗi 31 migration nằm ở `prisma/migrations/`.

## Điều kiện khởi động API

`npm start` gọi `src/server.js`. Verifier chạy trước khi mở cổng HTTP. Startup policy **Required** ghim SHA-256 của profile theo môi trường. Với một môi trường đã được phê duyệt, người vận hành cấp profile khớp digest tại `src/config/startup-activation-profile.json` qua kênh riêng. Cấu hình riêng gồm kết nối writer và reader, chứng thực disposition đã ký và `STORAGE_ROOT`. Giữ các tệp và giá trị kích hoạt ngoài Git.

### Thẩm định môi trường mới

Để cấp một profile hợp lệ, người vận hành phải đối chiếu danh tính MySQL, quyền chỉ đọc của reader, tên và checksum toàn bộ ledger migration, schema của Prisma Client đã generate, disposition và inventory kho CV. Các giá trị đó phải thuộc cùng một môi trường. Sau khi thẩm định, profile và policy ghim digest của nó phải được phê duyệt và niêm phong trong bundle đích ở chế độ Required.

Verifier hiện hành chỉ chấp nhận inventory theo điều kiện legacy đã nghiệm thu, gồm đúng một tham chiếu lịch sử không có file khả dụng đã được xác minh và không có tệp được xác định là mồ côi có thể dọn. Vì vậy MySQL trắng với kho tệp trống chưa đáp ứng gate, kể cả sau khi áp dụng đủ migration. **Chưa có quy trình cấp phát hoàn chỉnh cho môi trường mới từ source công bố.**

Khi môi trường đã qua activation, `GET /api/health/live` kiểm tra tiến trình và `GET /api/health/ready` kiểm tra kết nối MySQL.
