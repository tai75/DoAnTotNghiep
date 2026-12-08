# Job Connect

Nền tảng kết nối việc làm

![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![Vite 8](https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-24-339933?logo=node.js&logoColor=white)
![Express 5](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)
![Prisma 6](https://img.shields.io/badge/Prisma-6-2D3748?logo=prisma&logoColor=white)
![MySQL](https://img.shields.io/badge/MySQL-8.0-4479A1?logo=mysql&logoColor=white)

## Mục tiêu

Giúp người tìm việc tìm vị trí phù hợp và theo dõi hồ sơ, hỗ trợ nhà tuyển dụng quản lý quy trình tuyển dụng và cung cấp công cụ kiểm duyệt cho quản trị viên.

## Chức năng

| Vai trò | Chức năng chính |
| --- | --- |
| Người tìm việc | Tìm, lọc và lưu tin, xem việc làm đề xuất theo hồ sơ, thiết lập cảnh báo, tạo và quản lý CV, nộp và theo dõi hồ sơ, rút đơn và ứng tuyển lại khi đủ điều kiện, nhắn tin, xác nhận hoặc đề xuất đổi lịch phỏng vấn. Xem và gửi đánh giá doanh nghiệp khi có hồ sơ ứng tuyển hợp lệ. Quản lý quyền riêng tư của hồ sơ và quyền đồng ý sử dụng AI. |
| Nhà tuyển dụng | Quản lý hồ sơ doanh nghiệp và yêu cầu xác minh, đăng tin, xử lý hồ sơ ứng tuyển, tìm hồ sơ được phép hiển thị, gửi lời mời, nhắn tin và lên lịch phỏng vấn. |
| Quản trị viên | Xem thống kê, quản lý tài khoản và doanh nghiệp, xử lý yêu cầu xác minh, kiểm duyệt tin tuyển dụng, quản lý và kiểm duyệt đánh giá doanh nghiệp, xử lý báo cáo và tra cứu nhật ký thao tác. |

Job Connect hỗ trợ đăng nhập bằng Google OAuth/OpenID Connect. CV Builder cho phép soạn CV từ mẫu, xem trước, xuất PDF và lưu CV để dùng khi nộp hồ sơ.

Danh sách việc làm và doanh nghiệp dùng nút mũi tên để chuyển trang. Các tin mô phỏng được cấu hình riêng trên DEV Local và có ghi chú trong phần mô tả công việc.

### Trợ lý AI Gemini

- **Tư vấn CV và định hướng nghề nghiệp** hỗ trợ cách trình bày mục tiêu, kỹ năng và kinh nghiệm, gợi ý nhóm vị trí và cách chuẩn bị hồ sơ ứng tuyển.
- **Chuẩn bị phỏng vấn** gợi ý cách chuẩn bị và luyện trả lời bằng các ví dụ tình huống.
- **Tìm việc bằng câu hỏi tự nhiên** hỗ trợ lọc theo ngành nghề, kỹ năng, địa điểm, mức lương hoặc kinh nghiệm. Trợ lý cũng tìm doanh nghiệp có vị trí phù hợp và gợi ý việc làm theo hồ sơ. Kết quả được lấy từ tin công khai trong Job Connect, tối đa 5 tin mỗi lượt, kèm liên kết chi tiết.

Trợ lý có ô nhập tự do. Trên DEV Local, mọi người tìm việc đủ điều kiện có thể sử dụng sau khi xác nhận 18+ cho phiên hiện tại và đồng ý trong Cài đặt tài khoản. Tìm việc được xử lý cục bộ. Với câu hỏi tư vấn, backend chỉ gửi phần nội dung đã được kiểm soát, không gửi hồ sơ, CV hoặc thông tin định danh tới Gemini.

## Kiến trúc và công nghệ

```mermaid
flowchart TB
    Browser["Trình duyệt"] --> Frontend["Frontend · React"]
    Frontend -->|REST API| Backend["Backend · Node.js và Express"]
    Backend -->|Prisma ORM| Database[("MySQL")]
    Backend --> Files["Kho tệp cục bộ"]
    Backend -->|Khi bật đăng nhập Google| OAuth["Google OAuth / OpenID Connect"]
    Backend -->|Tư vấn khi phiên đủ điều kiện| Gemini["Google Gemini"]
```

Frontend dùng React Router, Vite, CSS, Lexend và Recharts. Backend kiểm tra phiên và phân quyền, lưu dữ liệu nghiệp vụ bằng Prisma và MySQL, đồng thời quản lý logo, CV và tệp xác minh trong kho tệp cục bộ. Phiên bản thư viện được khóa trong `package-lock.json` của mỗi thành phần.

```text
front-end-web/
  src/       Giao diện, điều hướng và kết nối API
  public/    Tài nguyên tĩnh
back-end/
  src/       REST API, dịch vụ nghiệp vụ và lưu trữ
  prisma/   Schema và 31 migration MySQL
  scripts/  Công cụ vận hành
  tests/    Kiểm thử backend
```

## Chạy Local

### Frontend

Dùng Node.js 24 và npm. Trong `front-end-web`, sao chép `.env.example` thành `.env` nếu cần tùy chỉnh. Giữ `VITE_API_URL` trống để dùng proxy Vite.

```sh
npm ci
npm run dev
```

Mở `http://localhost:5173`. Proxy mặc định kết nối API tại `http://localhost:5000`. Các chức năng dùng dữ liệu cần backend sẵn sàng.

### Backend

Trong `back-end`, sao chép `.env.example` thành `.env`. Đặt `DATABASE_URL` theo cú pháp MySQL trước khi kiểm tra schema.

```sh
npm ci
npm run prisma:generate
npx --no-install prisma validate
```

Prisma validate kiểm tra schema mà không kết nối MySQL. Hai lệnh `npm run db:migrate:status` và `npm run db:migrate:deploy` dành cho MySQL 8.0 đích đã được duyệt, với quyền phù hợp và lịch sử dữ liệu đã được kiểm tra.

`npm start` chỉ mở cổng API sau khi startup verifier vượt qua policy **Required**. Môi trường đã được duyệt cần profile tại `back-end/src/config/startup-activation-profile.json` khớp SHA-256 mà policy đã ghim, kết nối MySQL cho tài khoản ghi và tài khoản chỉ đọc, `JWT_SECRET`, cấu hình disposition đã ký, Prisma Client và kho tệp tại `STORAGE_ROOT`. Người vận hành cấp các giá trị riêng qua kênh bảo mật.

**Chưa có quy trình cấp profile Required hoàn chỉnh cho MySQL mới với kho tệp trống.** Verifier còn kiểm tra lịch sử hồ sơ và đối chiếu kho CV sau khi áp dụng migration. Khi thiếu profile khớp, backend dừng với mã `CV_ACTIVATION_PROFILE_UNVERIFIED`. Xem [điều kiện khởi động API](back-end/README.md#điều-kiện-khởi-động-api).

### Tích hợp tùy chọn

- **Google Login.** Cấu hình OAuth theo mẫu backend, đăng ký redirect URI `http://localhost:5173/api/auth/google/callback` và bật `GOOGLE_OAUTH_ENABLED` cùng `VITE_GOOGLE_LOGIN_ENABLED`.
- **CV Builder.** Bật `CV_BUILDER_ENABLED` và cấp `CV_BUILDER_PREVIEW_SECRET` riêng gồm 64 ký tự hex. Xuất và lưu PDF cần các cờ tương ứng ở hai thành phần. Cài Chromium theo phiên bản Playwright đã khóa bằng `npx --no-install playwright install chromium` trong backend.
- **Giới hạn DEV Local.** Cờ `DEV_LOCAL_DEMO_RATE_LIMITS` chỉ có hiệu lực ở chế độ development, khi backend bind `127.0.0.1` và tắt trust proxy. Giới hạn API chung là 600 yêu cầu/IP/15 phút. Luồng đăng nhập Email giữ giới hạn chống thử mật khẩu và hoàn lại lượt đăng nhập thành công.
- **Trợ lý AI.** Cấu hình Local cần cửa vận hành được người vận hành phê duyệt, startup Required, xác nhận 18+, consent và giới hạn lượt gửi. Cấu hình dùng Gemini Free Tier, với khóa riêng được cấp qua môi trường bảo mật. Profile và marker thật do người vận hành quản lý riêng. Các tích hợp tùy chọn được tắt trong mẫu môi trường.

## Kiểm thử

Chạy `npm test` trong từng thành phần. Frontend có `npm run lint` và `npm run build`. Khi backend đã khởi động, dùng `/api/health/live` và `/api/health/ready` để kiểm tra tiến trình và khả năng kết nối MySQL.

## Thông tin đồ án

Job Connect là đồ án tốt nghiệp về kết nối việc làm và quản lý quy trình tuyển dụng.
