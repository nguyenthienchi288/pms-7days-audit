# Báo cáo Kiểm toán Kỹ thuật Hệ thống 7 Days PMS (43 Routes / 8 Phân hệ)

**Hệ thống mục tiêu:** `https://pms.hotel7days.com`  
**Ngày thu thập ngữ cảnh CDP:** `2026-12-11` (Chrome CDP `127.0.0.1:9222`, chế độ `READ_ONLY_MODE=true`)  
**Nguồn dữ liệu kiểm toán:** [system-index.json](file:///c:/Users/OS/Downloads/pms-7days-audit/cdp-artifacts/system-index.json) và 43 cặp snapshot `.json`/`.png` trong `cdp-artifacts/modules/`

---

## 1. Hướng dẫn chạy kiểm thử theo từng phân hệ & viewport

Mặc định trong [pms.playwright.config.ts](file:///c:/Users/OS/Downloads/pms-7days-audit/tests/config/pms.playwright.config.ts), biến `READ_ONLY_MODE` luôn bật (`process.env.READ_ONLY_MODE !== 'false'`), chạy an toàn trên cả Windows (PowerShell/CMD) và macOS (Terminal) mà không cần truyền biến môi trường thủ công.

### 1.1. Quét thu thập ngữ cảnh CDP (Crawl)
- **Kiểm tra cấu hình tĩnh 43 đường dẫn (không chạm trình duyệt):**
  `npm run crawl:dry`
- **Quét thử nghiệm phân hệ nhẹ (`analytics-reports`, 4 trang):**
  `npm run crawl:pilot`
- **Quét toàn bộ 43 trang (ghi đè `cdp-artifacts/`):**
  `npm run crawl:all`

### 1.2. Chạy bộ kiểm thử Playwright ở chế độ chỉ đọc an toàn (`READ_ONLY_MODE=true`)
- **Chạy toàn bộ Smoke + Workflow trên cả 2 viewport (`1440x900` và `375x812`):**
  `npm run test:readonly`
- **Chỉ chạy Smoke Test 43 trang:**
  `npx playwright test tests/smoke/pms-43-routes.smoke.spec.ts --config=tests/config/pms.playwright.config.ts`
- **Chạy riêng từng luồng nghiệp vụ (theo phân hệ):**
  - Tiền sảnh – Gói giá – Hóa đơn – Tài chính:  
    `npx playwright test tests/workflows/frontdesk-booking-finance.spec.ts --config=tests/config/pms.playwright.config.ts`
  - Media Suite – Loại phòng – Đồng bộ OTA (Dry-Run/Hard-Locked):  
    `npx playwright test tests/workflows/media-ota-sync.spec.ts --config=tests/config/pms.playwright.config.ts`
  - Vận hành nội bộ – Validate client BCA – Phân quyền RBAC & Nhân sự:  
    `npx playwright test tests/workflows/ops-rbac-governance.spec.ts --config=tests/config/pms.playwright.config.ts`
- **Lọc theo từng phân hệ trong Smoke Test (ví dụ `front-desk`, `ota-pricing`, `finance-inventory`, `hr-governance`):**
  `npx playwright test tests/smoke/pms-43-routes.smoke.spec.ts --config=tests/config/pms.playwright.config.ts -g "\[front-desk\]"`
- **Lọc riêng theo thiết bị / kích thước màn hình:**
  - Desktop Lễ tân (`1440x900`): `npx playwright test --config=tests/config/pms.playwright.config.ts --project=desktop-reception-1440`
  - Mobile Safari iPhone 11 (`375x812`): `npx playwright test --config=tests/config/pms.playwright.config.ts --project=iphone-11-safari-375`
- **Chế độ kiểm tra tràn khung ngang nghiêm ngặt (`overflowPx <= 4`):**
  - Windows PowerShell: `$env:STRICT_RESPONSIVE_OVERFLOW="true"; npm run test:readonly`
  - macOS Terminal: `STRICT_RESPONSIVE_OVERFLOW=true npm run test:readonly`
- **Mở báo cáo trực quan HTML:**
  `npx playwright show-report`

### 1.3. Chế độ Sandbox Write có kiểm soát (chỉ dùng trên môi trường/phòng thử nghiệm cách ly)
Các test ghi dữ liệu chỉ kích hoạt khi hội tụ đủ cả 6 biến môi trường (`READ_ONLY_MODE=false`, `ALLOW_SANDBOX_WRITE=true`, `TEST_TENANT_ID`, `TEST_PROPERTY_ID`, `TEST_ROOM_ID`, `TEST_BOOKING_ID`). Mọi request tới 6 route khóa cứng (`/bca`, `/admin/channel-manager`, `/admin/ota-agoda`, `/admin/airbnb-pricing`, `/finance`, `/invoices`) vẫn luôn bị chặn ở tầng middleware trong [pms-safety-guard.ts](file:///c:/Users/OS/Downloads/pms-7days-audit/tests/helpers/pms-safety-guard.ts).

---

## 2. Quy trình Rollback & đóng phiên an toàn

1. **Khi hủy lệnh quét/test giữa chừng (`Ctrl + C`):** Bấm `F5` (Reload) trên tab Chrome đang mở tại cổng `9222` để giải phóng toàn bộ hook `page.route('**/*', ...)` trong bộ nhớ tab.
2. **Rollback dữ liệu nếu chạy Sandbox Write:** Lớp `RollbackManager` trong [pms-safety-guard.ts](file:///c:/Users/OS/Downloads/pms-7days-audit/tests/helpers/pms-safety-guard.ts) tự động thực thi các tác vụ hoàn tác theo thứ tự LIFO trong `afterEach` fixture ngay cả khi assertion thất bại. Trong `READ_ONLY_MODE=true`, hệ thống ghi nhận `0` request ghi ra ngoài nên không phát sinh thay đổi dữ liệu.
3. **Đóng cổng điều khiển CDP 9222 sau ca kiểm thử:**
   - Đóng hoàn toàn cửa sổ Chrome chạy profile `chrome-cdp-pms`.
   - Tắt hoặc xóa tạm server `pms-browser-cdp` trong `mcp_config.json` (nếu đã bật).
4. **Xác nhận cổng đã đóng:** Chạy `curl.exe http://127.0.0.1:9222/json/version` (Windows) hoặc `curl http://127.0.0.1:9222/json/version` (macOS). Kết quả phải báo từ chối kết nối (`Failed to connect to 127.0.0.1 port 9222`).
5. **Hủy dữ liệu phiên đăng nhập tạm (khi kết thúc đợt audit):** Xóa thư mục `C:\temp\chrome-cdp-pms` (Windows) hoặc `~/chrome-cdp-pms` (macOS) để xóa toàn bộ cookie phiên lưu trên đĩa.

---

## 3. Tóm tắt Điều hành & Phát hiện Trọng yếu (Executive Summary)

| Chỉ số tổng hợp | Giá trị đo được | Ghi chú kỹ thuật |
| --- | --- | --- |
| Tổng số route khảo sát | **43 / 43** | 100% route đều truy cập thành công, **0** route bị đẩy về `/login` (`redirected: false`) |
| Lỗi API `4xx` / `5xx` khi tải trang | **0** (trong ngưỡng 3.5s) | 32 endpoint `GET` duy nhất trên `api-pms.hotel7days.com` đều trả `[200]` |
| Lỗi nền hiển thị trong UI thực tế | **1 lỗi nghiêm trọng OTA** | `/admin/channel-manager` hiển thị lỗi `Channex API error (500): Internal Server Error` |
| Lỗi Console ứng dụng (JS) | **0** | Mọi console error ghi nhận trên 17 route là `net::ERR_BLOCKED_BY_CLIENT` do chặn `POST /socket.io/` ở chế độ Read-Only |
| Tỷ lệ route chạm trần chờ hydration `3.5s` | **38 / 43** (88.4%) | 5 route tải xong dưới 1s (`/timeline`, `/admin/bookings`, `/reception-tools`, `/admin/ota-agoda`, `/admin/airbnb-pricing`) |
| Thuộc tính `data-testid` toàn hệ thống | **0** | Chưa gắn `data-testid` trên nút bấm/bộ lọc; Ant Design Select sinh `name="_r_*"` động |
| Route thiếu thẻ Heading (`h1/h2/h3`) | **7 / 43** | `/timeline`, `/room-map`, `/finance`, `/inventory`, `/admin/airbnb-pricing`, `/admin/reports/daily`, `/admin/reports/monthly` |

### 10 Phát hiện Trọng yếu cần ưu tiên xử lý
1. **[P0 – OTA Sync]** **Channex.io (Hub OTA) đang báo lỗi `500 Internal Server Error` trên Production** (`admin-channel-manager.png`): Thẻ `Channex.io (Hub OTA)` hiện badge `"Lỗi đồng bộ"` (lần cuối `08/12/2026 15:51`) kèm thông báo `Channex API error (500): {"code":"internal_server_error","title":"Internal Server Error"}`. Rủi ro mất đồng bộ tồn phòng và quá tải đặt trùng (overbooking) với kênh OTA.
2. **[P0 – i18n Defect]** **Nút bấm trên `/hr` lộ mã nguồn template `{t('hr.ui.selfieBtn')}`** (`hr.json`, `hr.png`): Nút chụp selfie chấm công nhanh hiển thị nguyên chuỗi code `{t('hr.ui.selfieBtn')}` thay vì nhãn tiếng Việt.
3. **[P1 – Global UI Bug]** **Thanh Top Bar bị chồng lấn (Overlap) giữa ô chọn Khách sạn và nút `"Sổ tay"` trên toàn bộ hệ thống**: Khi tên chi nhánh dài (song ngữ Hàn–Việt), `.ant-select` không giới hạn `max-width` / `text-overflow: ellipsis`, tràn sang phải đè trực tiếp lên nút `"Sổ tay"`, được xác nhận qua chạy thực tế trên **42/43** route ở `1440x900` và **43/43** route ở `375x812` (trên `/timeline` mobile đè thêm các nút `0/12`, `Chọn ngôn ngữ`, `Bật tắt âm báo thông báo`).
4. **[P1 – Performance / Hydration Waterfall]** **38/43 route mất 3.79s–3.96s khi nạp trang trực tiếp**: Mỗi lần chuyển URL đầy đủ đều lặp lại ~8 API nền (`/users/profile`, `/properties`, `/onboarding/me`, `/notifications`, `/notifications/unread-count`, `/chat/conversations`, `/kbtt/pending-bookings`, `/socket.io/`). Trên **27/43 route**, API nghiệp vụ chưa xong trong 3.5s đầu, làm ô chọn khách sạn hiện ID thô (`12` thay vì tên khách sạn trong `bca.png`, `finance.png`, `admin-roles.png`, `admin-reports-daily.png`) và nội dung bảng kẹt ở trạng thái skeleton/spinner.
5. **[P1 – Backend Rate-Limit & CORS on Error]** **Lỗi `ThrottlerException: Too Many Requests` (`429`) khi chuyển trang liên tục**: Khi tải lại trang liên tiếp với độ trễ thấp (`300ms`), `api-pms.hotel7days.com` vượt ngưỡng rate-limit và trả `429` kèm thông báo framework thô `ThrottlerException: Too Many Requests` lên toast người dùng; ở một số phản hồi bị throttle tại proxy còn thiếu header `Access-Control-Allow-Origin`, gây lỗi CORS dây chuyền và treo màn hình `"Không thể tải lịch đặt phòng. Network Error"`. Khi chuyển sang điều hướng SPA (`pushState`/`popstate`), lưu lượng API nền giảm mạnh và ghi nhận `0` lỗi `429`.
6. **[P1 – Mobile `375x812` Responsive Layout]** **Thanh sidebar cố định `80px` không thu gọn thành drawer trên iPhone 11 (`375x812`)**: Ở kích thước `375x812`, thanh menu trái vẫn chiếm cố định `80px`, làm logo `7 DAYS` bị cắt còn chữ `"7"`, đẩy các nút icon trên header lệch khỏi vùng nhìn và ép bảng dữ liệu (như `/loans`, `/admin/rate-plans`) cuộn ngang bên trong container dù `documentElement.scrollWidth` bị `overflow-x: hidden` che đi.
7. **[P1 – DOM & Memory 24/7]** **`/timeline` dựng cùng lúc `608` nút bấm (`117 MB` JS Heap)**; 5 trang có JS Heap cao nhất khi nạp trực tiếp gồm `/meeting-rooms` (`148 MB`), `/reception-tools` (`136 MB`, `107` nút), `/loans` (`135 MB`), `/admin/bookings` (`126 MB`), `/timeline` (`117 MB`). Cần ảo hóa lưới (grid virtualization) và dọn listener khi chuyển route để vận hành ổn định 24/7.
8. **[P1 – Security & Secret Hygiene]** **Rủi ro lộ thông tin nhạy cảm trên giao diện vận hành**:
   - `/reception-tools` (tab `Tài khoản & Link`) chứa các nút `Hiện mật khẩu`, `Import JSON`, `Export Backup` ngay trong khu vực lễ tân.
   - `/admin/ota-agoda` chứa trường mật khẩu Portal và IMAP kèm nút `Hiển thị` và nút đẩy trực tiếp `Đẩy giá & phòng trống ngay`.
9. **[P2 – Accessibility & Testability]** **0/43 route có `data-testid`**, Ant Design sinh `name="_r_d_"`, `_r_p_`, `_r_q_` thay đổi theo phiên render; **7 route** thiếu thẻ tiêu đề ngữ nghĩa `h1/h2/h3`; logo `7 DAYS` chữ vàng trên nền trắng có độ tương phản thấp; nhãn menu sidebar bị cắt chữ; nhiều bảng 10–11 cột (`/admin/rate-plans`, `/inventory`, `/kpi`, `/admin/reports/monthly`) không có card view cho mobile `375x812`.
10. **[P2 – Operational Safety]** Trên `/room-map` của chi nhánh mặc định đang hiển thị `Tất cả 27` / `Bảo trì 27` (và các ô trên `/timeline` đều hiện `"Khóa phò..."`), cần cảnh báo trực quan rõ hơn khi lễ tân đang xem chi nhánh đang đóng/bảo trì toàn bộ để tránh thao tác nhầm chi nhánh.

---

## 4. Chi tiết Kiểm toán 43 Đường dẫn theo 8 Phân hệ

### 4.1. Phân hệ `front-desk` — Tiền sảnh & Vận hành Thời gian thực (9 trang)
| ID | Đường dẫn | Mức rủi ro | Thời gian tải (ms) | JS Heap (MB) | Bảng / Nút / Control | API riêng & Trạng thái | Ghi chú UI / Rủi ro |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `timeline` | `/timeline` | CRITICAL | 797 | 117 | 0 / 608 / 7 | `GET /front-office/timeline`, `/bookings`, `/rate-plans`, `/room-types`, `/floors`, `/booking-sources` `[200]` | Thiếu `h1/h2/h3`; 608 button gây nặng DOM; cần virtual scroll |
| `room-map` | `/room-map` | CRITICAL | 3900 | 90 | 0 / 47 / 5 | `GET /front-office/timeline`, `/bookings`, `/room-types`, `/floors` `[200]` | Thiếu `h1/h2/h3`; 27/27 phòng đang ở trạng thái Bảo trì |
| `front-office` | `/front-office` | CRITICAL | 3825 | 110 | 2 / 15 / 2 | Đang chờ hydration sau 3.5s | 2 bảng (`Lưu trú`, `Công nợ`) + 5 nút điều hướng nhanh |
| `admin-bookings` | `/admin/bookings` | CRITICAL | 819 | 126 | 1 / 12 / 8 | Đã cache/nạp trước từ `/bookings` | Heap `126 MB`; 8 cột (`Mã đặt phòng` ... `Tổng Folio`) |
| `bca` | `/bca` | CRITICAL | 3799 | 85 | 1 / 16 / 8 | Chờ hydration (`ID 12` ở topbar) | Nhạy cảm pháp lý; nút `Khai báo hàng loạt (0 phòng)` bị khóa khi chưa chọn |
| `handovers` | `/handovers` | CRITICAL | 3822 | 101 | 1 / 9 / 3 | `GET /handovers`, `/handovers/pending/latest`, `/handovers/master-data`, `/handovers/my-history`, `/users` `[200]` | 3 tab bàn giao ca; có cột `Tiền chốt nộp` |
| `reception-tools` | `/reception-tools` | HIGH | 804 | 136 | 0 / 107 / 2 | Bootstrap APIs `[200]` | `136 MB` Heap, 107 nút; có `Hiện mật khẩu`, `Import JSON`, `Export Backup` |
| `loans` | `/loans` | HIGH | 3817 | 135 | 1 / 10 / 4 | Chờ hydration | `135 MB` Heap; 2 tab mượn trả vật dụng |
| `meeting-rooms` | `/meeting-rooms` | HIGH | 3801 | 148 | 1 / 9 / 5 | Chờ hydration | **JS Heap cao nhất toàn hệ thống (148 MB)** |

### 4.2. Phân hệ `housekeeping-ops` — Buồng phòng, Kiểm phòng & Dịch vụ (6 trang)
| ID | Đường dẫn | Mức rủi ro | Thời gian tải (ms) | JS Heap (MB) | Bảng / Nút / Control | API riêng & Trạng thái | Ghi chú UI / Rủi ro |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `inspections` | `/inspections` | MEDIUM | 3832 | 72 | 1 / 9 / 4 | Chờ hydration | Kiểm phòng check-out & tiền phạt đồ hư hỏng |
| `housekeeping-tasks` | `/housekeeping-tasks` | MEDIUM | 3865 | 87 | 1 / 22 / 8 | `GET /housekeeping-tasks`, `/housekeeping-tasks/instructions` `[200]` | 5 tab (`AI Vision`, `Spot-Check`, `KPI`...); có nút `Xóa` trực tiếp trên hàng |
| `orders` | `/orders` | HIGH | 3933 | 111 | 1 / 10 / 4 | Chờ hydration | Chậm top 2 (`3933 ms`); quản lý đơn hàng & GrabFood |
| `vending-machines` | `/vending-machines` | HIGH | 3899 | 74 | 1 / 12 / 5 | Chờ hydration | Có nút `Đồng bộ từ Ourvend` và cột `Mã PIN phòng` |
| `admin-service-categories` | `/admin/service-categories` | MEDIUM | 3903 | 64 | 1 / 11 / 3 | Chờ hydration | Nhẹ, Heap thấp nhất (`64 MB`) |
| `admin-services` | `/admin/services` | MEDIUM | 3886 | 71 | 1 / 11 / 3 | `GET /services` `[200]` | Bảng 8 cột dịch vụ & GrabFood |

### 4.3. Phân hệ `finance-inventory` — Tài chính, Hóa đơn VAT & Kho (4 trang)
| ID | Đường dẫn | Mức rủi ro | Thời gian tải (ms) | JS Heap (MB) | Bảng / Nút / Control | API riêng & Trạng thái | Ghi chú UI / Rủi ro |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `invoices` | `/invoices` | CRITICAL | 3899 | 82 | 1 / 13 / 5 | Chờ hydration | Kết nối `MISA meInvoice`; 12 tab trạng thái/biểu mẫu in ấn |
| `finance` | `/finance` | CRITICAL | 3917 | 67 | 2 / 15 / 4 | Chờ hydration (skeleton cards) | Thiếu `h1/h2/h3`; có nút `Lập Phiếu Thu`, `Lập Phiếu Chi`, `Xóa` |
| `inventory` | `/inventory` | HIGH | 3883 | 78 | 1 / 14 / 4 | Chờ hydration | Thiếu `h1/h2/h3`; bảng 11 cột tồn kho dễ tràn màn hình nhỏ |
| `admin-payment-methods` | `/admin/payment-methods` | CRITICAL | 3866 | 71 | 1 / 20 / 5 | `GET /payment-methods`, `/tenants`, `/properties` `[200]` | Có nút Sửa/Xóa trực tiếp phương thức thanh toán hệ thống |

### 4.4. Phân hệ `ota-pricing` — Quản lý Kênh bán OTA & Bảng giá (5 trang)
| ID | Đường dẫn | Mức rủi ro | Thời gian tải (ms) | JS Heap (MB) | Bảng / Nút / Control | API riêng & Trạng thái | Ghi chú UI / Rủi ro |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `admin-channel-manager` | `/admin/channel-manager` | CRITICAL | 3865 | 99 | 0 / 20 / 2 | `GET /channel-manager/connections` `[200]` | **Lỗi live Channex API (500)** hiển thị trên card kết nối |
| `admin-ota-agoda` | `/admin/ota-agoda` | CRITICAL | 876 | 73 | 0 / 20 / 8 | Không gọi API khi mở tab đầu | Form credential (`portalPassword`, `imapPassword`) có nút `Hiển thị` và đẩy giá trực tiếp |
| `admin-airbnb-pricing` | `/admin/airbnb-pricing` | CRITICAL | 933 | 97 | 1 / 21 / 6 | Không gọi API tự động | Thiếu `h1/h2/h3`; có nút thao tác hàng loạt `Nạp Seed TSV`, `Cào ngay tất cả` |
| `admin-rate-plans` | `/admin/rate-plans` | CRITICAL | 3965 | 95 | 1 / 11 / 6 | Chờ hydration | **Chậm nhất toàn hệ thống (3965 ms)**; bảng 11 cột |
| `admin-booking-sources` | `/admin/booking-sources` | HIGH | 3917 | 76 | 1 / 11 / 4 | Chờ hydration | Đồng hạng top 5 chậm nhất (`3917 ms`) |

### 4.5. Phân hệ `property-media` — Cấu hình Cơ sở & Thư viện Media (7 trang)
| ID | Đường dẫn | Mức rủi ro | Thời gian tải (ms) | JS Heap (MB) | Bảng / Nút / Control | API riêng & Trạng thái | Ghi chú UI / Rủi ro |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `admin-media` | `/admin/media` | HIGH | 3915 | 106 | 0 / 12 / 3 | `GET /media` `[200]` | Đang rỗng tệp media; nút `Tải ảnh lên`, tìm theo tên file |
| `admin-properties` | `/admin/properties` | CRITICAL | 3883 | 116 | 1 / 11 / 4 | Chờ hydration | Bảng 9 cột gồm `Mã BCA`, `Tenant`, `Hotline` |
| `admin-tenants` | `/admin/tenants` | CRITICAL | 3883 | 77 | 1 / 15 / 5 | Chờ hydration | Quản lý đa Tenant (Multi-tenant isolation boundary) |
| `admin-room-types` | `/admin/room-types` | HIGH | 3882 | 89 | 1 / 11 / 3 | Chờ hydration | Gắn `Hình ảnh` & `Giá mặc định` theo loại phòng |
| `admin-floors` | `/admin/floors` | MEDIUM | 3868 | 85 | 1 / 17 / 4 | `GET /floors`, `/properties` `[200]` | Phân trang tốt, có `Tạo nhiều tầng` |
| `admin-rooms` | `/admin/rooms` | HIGH | 3876 | 99 | 1 / 12 / 4 | `GET /socket.io/` `[200]` | Quản lý số phòng, tầng, loại phòng, đặc điểm |
| `admin-room-amenities` | `/admin/room-amenities` | MEDIUM | 3865 | 75 | 1 / 12 / 7 | Chờ hydration | Cấu hình giá đền bù & copy nội thất giữa các phòng |

### 4.6. Phân hệ `crm-chat` — Hội thoại Khách hàng & Chatbot CMS (2 trang)
| ID | Đường dẫn | Mức rủi ro | Thời gian tải (ms) | JS Heap (MB) | Bảng / Nút / Control | API riêng & Trạng thái | Ghi chú UI / Rủi ro |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `admin-chat` | `/admin/chat` | HIGH | 3852 | 74 | 0 / 12 / 4 | Chờ hydration | Live Chat; ô tìm kiếm yêu cầu `≥ 2 ký tự` |
| `chatbot-cms` | `/chatbot-cms` | MEDIUM | 3866 | 80 | 1 / 11 / 4 | `GET /chatbot-cms` `[200]` | Bảng 5 cột quản lý tri thức Chatbot |

### 4.7. Phân hệ `hr-governance` — Nhân sự, KPI, SOP & Phân quyền RBAC (6 trang)
| ID | Đường dẫn | Mức rủi ro | Thời gian tải (ms) | JS Heap (MB) | Bảng / Nút / Control | API riêng & Trạng thái | Ghi chú UI / Rủi ro |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `hr` | `/hr` | HIGH | 3852 | 93 | 1 / 18 / 8 | `GET /hr/attendance`, `/users`, `/roles` `[200]` | **Lỗi i18n**: nút hiển thị `{t('hr.ui.selfieBtn')}` |
| `kpi` | `/kpi` | MEDIUM | 3866 | 77 | 1 / 10 / 4 | Chờ hydration | 6 tab, bảng 10 cột (`KPI Cơ bản` ... `Tổng thực nhận`) |
| `sop` | `/sop` | LOW | 3849 | 75 | 1 / 11 / 6 | Chờ hydration | 2 tab đào tạo & theo dõi tiến độ SOP |
| `admin-employees` | `/admin/employees` | HIGH | 3850 | 78 | 1 / 11 / 5 | `GET /employees`, `/departments`, `/users`, `/roles` `[200]` | Liên kết hồ sơ nhân sự với tài khoản đăng nhập |
| `admin-departments` | `/admin/departments` | MEDIUM | 3848 | 102 | 1 / 24 / 4 | `GET /departments` `[200]` | Có nút sửa/xóa từng phòng ban |
| `admin-roles` | `/admin/roles` | CRITICAL | 3849 | 78 | 1 / 11 / 5 | Chờ hydration | Ô lọc `Property ID` bị cắt chữ (`Property...`); sidebar không highlight mục đang chọn |

### 4.8. Phân hệ `analytics-reports` — Báo cáo Điều hành & Thống kê (4 trang)
| ID | Đường dẫn | Mức rủi ro | Thời gian tải (ms) | JS Heap (MB) | Bảng / Nút / Control | API riêng & Trạng thái | Ghi chú UI / Rủi ro |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `admin-reports` | `/admin/reports` | LOW | 3865 | 92 | 0 / 12 / 6 | Chờ hydration | 6 tab tổng hợp báo cáo |
| `admin-reports-daily` | `/admin/reports/daily` | LOW | 3899 | 109 | 0 / 12 / 6 | Chờ hydration (spinner) | Thiếu `h1/h2/h3`; tiêu đề đặt trong div thường |
| `admin-reports-monthly` | `/admin/reports/monthly` | LOW | 3920 | 99 | 3 / 12 / 6 | `GET /reports/monthly-operational` `[200]` | **Chậm top 3 (`3920 ms`)**; thiếu `h1/h2/h3`; 3 bảng lớn (9–10 cột) |
| `admin-reports-bookings` | `/admin/reports/bookings` | LOW | 3916 | 81 | 4 / 11 / 8 | Chờ hydration | 4 bảng tổng hợp & chi tiết Folio theo nhân viên/nguồn |

---

## 5. Phân tích Chuyên sâu Nghiệp vụ & Kiến trúc Kiểm thử

### 5.1. Tiền sảnh, Chống Trùng phòng (Anti-overbooking) & Tài chính Tuyệt đối
- **Chống trùng phòng:** Đồng bộ trạng thái giữa `/timeline` (lưới ngày × phòng), `/room-map` (trạng thái thực tế), `/front-office` (bàn check-in/out) và `/admin/bookings` dựa trên bất biến giao khoảng thời gian `[checkIn, checkOut)` cho các booking khác trạng thái `CANCELLED`/`CHECKED_OUT`.
- **Chính xác tiền tệ & phân hạng giá:** Mọi tính toán VND (`0` chữ số thập phân) và ngoại tệ (`USD`/`EUR` `2` chữ số, `KRW` `0` chữ số) phải quy đổi sang đơn vị nhỏ nhất dạng số nguyên (`minor units`) để loại bỏ sai số dấu phẩy động (`0.1 + 0.2 !== 0.3`). Trên `/admin/rate-plans` đã có các cột `Giờ cơ bản`, `Phút miễn phí`, `Ngưỡng giá ngày`, làm căn cứ đối soát phụ thu nhận sớm/trả muộn và 3 phân hạng khách (`walk-in`, `7club`, `corporate`).
- **Đối soát dây chuyền:** Tổng phát sinh `Tiền phòng + Đơn hàng (/orders) + Phụ thu` phải khớp bằng `0` chênh lệch với `Tổng tiền hóa đơn (/invoices)` → `Phiếu thu (/finance)` → `Doanh thu thực tế (/admin/reports/daily)`.

### 5.2. Phân hệ Media Suite & Đồng bộ OTA
- **Kiểm soát tệp đầu vào (`/admin/media`):** Không tin cậy phần mở rộng `.jpg/.png` hay `Content-Type`; phải kiểm tra **magic bytes** (`FF D8 FF` JPEG, `89 50 4E 47` PNG, `52 49 46 46 ... 57 45 42 50` WebP), băm **SHA-256** để loại ảnh trùng, kiểm chuẩn **16:9** và độ phân giải tối thiểu `1280×720` để hiển thị sắc nét trên `/admin/room-types` và các kênh OTA.
- **Rate-limit & Khắc phục lỗi OTA:** Áp dụng hàng đợi bất đồng bộ giới hạn đồng thời (`concurrency`) và giãn cách tối thiểu (`minIntervalMs`) khi đẩy ảnh/giá ra Channex, Agoda, Airbnb. Đồng thời cần kiểm tra log backend endpoint `/channel-manager/connections` để xử lý dứt điểm lỗi `Channex API error (500)`.

### 5.3. Ma trận Phân quyền RBAC (`/admin/roles`) cho 43 Routes
| Vai trò | Phân hệ được phép | Đường dẫn cấm tuyệt đối (ví dụ) |
| --- | --- | --- |
| `Super Admin` | Toàn bộ 8 phân hệ (43/43 route) | Không giới hạn |
| `Lễ tân (Receptionist)` | `front-desk`, `crm-chat` | `/admin/roles`, `/admin/tenants`, `/admin/properties`, `/finance`, `/admin/channel-manager` |
| `Buồng phòng (Housekeeping)` | `housekeeping-ops` | `/invoices`, `/finance`, `/admin/rate-plans`, `/admin/roles`, `/bca` |
| `Kế toán (Accountant)` | `finance-inventory`, `analytics-reports` | `/admin/roles`, `/admin/tenants`, `/admin/ota-agoda`, `/hr` (chỉ đọc công nếu được cấp riêng) |

### 5.4. Lộ trình Khắc phục Đề xuất (Remediation Roadmap)
- **P0 (Xử lý ngay trong 24–48h):**
  1. Kiểm tra và khắc phục lỗi `Channex API error (500)` trên `/admin/channel-manager`.
  2. Sửa khóa dịch bị lộ `{t('hr.ui.selfieBtn')}` trên `/hr`.
- **P1 (Trong Sprint hiện tại):**
  3. Sửa CSS thanh Top Bar (`min-width: 0`, `max-width: 280px`, `text-overflow: ellipsis`) để chấm dứt lỗi ô chọn Khách sạn đè nút `"Sổ tay"`, đồng thời chuyển sidebar sang drawer ẩn dưới breakpoint `< 768px` cho mobile `375x812`.
  4. Gộp/cache 8 API bootstrap vào 1 endpoint `/bootstrap` hoặc lưu Context cấp Layout để giảm thời gian tải dưới `1.5s`; bổ sung header `Access-Control-Allow-Origin` cho phản hồi lỗi `429` ở tầng proxy/API và ẩn thông báo framework thô `ThrottlerException`.
  5. Áp dụng Virtual Scroll cho lưới `/timeline` (giảm từ `608` DOM button xuống chỉ phần đang hiển thị) và kiểm tra cleanup khi unmount trên `/meeting-rooms`, `/reception-tools`, `/loans`.
  6. Kiểm soát quyền hiển thị nút `Hiện mật khẩu` / `Export Backup` trên `/reception-tools` và `/admin/ota-agoda`.
- **P2 (Chuẩn hóa dài hạn):**
  7. Bổ sung `data-testid` ổn định cho các control chính, thêm `h1` cho 7 trang thiếu heading, nâng độ tương phản logo và chuyển các bảng 10–11 cột sang layout dạng thẻ (card list) ở breakpoint `< 768px`.

---

## 6. Kết quả nghiệm thu chạy thực tế Playwright Read-Only

**Lệnh chạy:** `npm run test:readonly` (`READ_ONLY_MODE=true` mặc định qua Chrome CDP `127.0.0.1:9222`, xuất kết quả JSON tại [pms-audit-results.json](file:///c:/Users/OS/Downloads/pms-7days-audit/test-results/pms-audit-results.json))  
**Tổng kết toàn bộ 106 test case (4 file `.spec.ts` × 2 viewport):** **104 passed / 2 skipped / 0 failed** (thời gian chạy: `3.2 phút`).

| Project Viewport | Passed | Skipped (Sandbox Write) | Failed | Lỗi `5xx` / JS `pageerror` | Lệnh ghi thực (`executedMutations`) | Lỗi `429` khi chạy SPA | Routes chồng lấn Top Bar | Biến thiên JS Heap (sau GC) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `desktop-reception-1440` (`1440x900`) | **52** | **1** | **0** | **0** | **0** | **0** | **42 / 43** | `38 MB → 39 MB` (`+1 MB`) |
| `iphone-11-safari-375` (`375x812`) | **52** | **1** | **0** | **0** | **0** | **0** | **43 / 43** | `39 MB → 35 MB` (`-4 MB`) |

### Chi tiết đo đạc thực tế theo từng hạng mục
- **Chuyển trang SPA chậm nhất (đã gồm độ trễ lịch sự `450–900ms`):**
  - `1440x900`: `/timeline` (`1745 ms`), `/admin/airbnb-pricing` (`1121 ms`), `/reception-tools` (`1021 ms`), `/orders` (`1019 ms`), `/kpi` (`1018 ms`).
  - `375x812`: `/timeline` (`1766 ms`), `/admin/airbnb-pricing` (`1285 ms`), `/admin/reports/monthly` (`1228 ms`), `/admin/reports/daily` (`1195 ms`), `/admin/reports` (`1151 ms`).
- **Độ ổn định bộ nhớ JS Heap:** Khi đi qua chu trình 5 trang nặng (`/timeline` → `/room-map` → `/meeting-rooms` → `/reception-tools` → `/admin/bookings` → `/timeline`) và kích hoạt GC qua CDP, JS Heap giữ ổn định ở mức `+1 MB` (Desktop) và `-4 MB` (Mobile), nằm xa dưới ngưỡng cảnh báo `80 MB`.
- **Responsive & Chồng lấn Header thực tế:**
  - Chỉ số `documentElement.scrollWidth - innerWidth` trả về `0 px` trên cả 2 viewport do container gốc dùng `overflow-x: hidden`, nhưng đo bằng bounding-box thực tế phát hiện chồng lấn nút ở header trên **42/43** trang Desktop và **43/43** trang Mobile (ô chọn chi nhánh đè nút `"Sổ tay"`, và trên `/timeline` Mobile đè thêm `0/12`, `Chọn ngôn ngữ`, `Bật tắt âm báo thông báo`).
- **Xác nhận lại 2 lỗi Production trong phiên chạy Live:**
  - `media-ota-sync.spec.ts` (`1440x900`) ghi nhận trực tiếp banner `Channex API error (500)` trên `/admin/channel-manager`.
  - `ops-rbac-governance.spec.ts` (cả 2 viewport) xác nhận nút selfie trên `/hr` vẫn hiển thị nguyên chuỗi `{t('hr.ui.selfieBtn')}`.
