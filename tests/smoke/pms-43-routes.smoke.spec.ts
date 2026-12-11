import { PMS_ROUTES } from '../../scripts/pms-routes.config';
import {
  test,
  expect,
  inspectResponsiveLayout,
  measureHeapDeltaMB,
} from '../helpers/pms-safety-guard';

interface RouteExpectation {
  heading?: string;
  tab?: string;
  button?: string | RegExp;
  placeholder?: string;
  tableColumns?: string[];
}

const ROUTE_EXPECTATIONS: Record<string, RouteExpectation> = {
  // 1. Front Desk & Real-time Operations (9)
  timeline: {
    button: 'Tạo đặt phòng',
    placeholder: 'Tìm khách, mã phòng...',
  },
  'room-map': {
    button: /^Tất cả \d+/,
    placeholder: 'Số phòng, tên khách...',
  },
  'front-office': {
    heading: 'Bàn làm việc Lễ tân',
    button: 'Làm mới',
    tableColumns: ['Phòng', 'Khách hàng', 'Lưu trú', 'Trạng thái', 'Thao tác'],
  },
  'admin-bookings': {
    heading: 'Danh sách đặt phòng',
    placeholder: 'Tìm mã booking hoặc khách hàng',
    tableColumns: ['Mã đặt phòng', 'Khách hàng', 'Trạng thái', 'Tổng Folio'],
  },
  bca: {
    heading: 'Đăng ký lưu trú Bộ Công An (KBTT)',
    tab: 'Quản lý Khai báo Lưu trú (BCA)',
    tableColumns: ['Phòng & Mã Booking', 'Thời gian lưu trú', 'Trạng thái BCA'],
  },
  handovers: {
    heading: 'Bàn giao ca Lễ tân',
    tab: 'Danh sách phiếu bàn giao',
    tableColumns: ['Mã', 'Ca trực', 'Ngày ca', 'Tiền chốt nộp', 'Trạng thái'],
  },
  'reception-tools': {
    heading: 'Công cụ & Tiện ích Lễ tân',
    tab: 'Tài khoản & Link',
    button: 'Export Backup',
  },
  loans: {
    heading: 'Quản lý Mượn đồ & Kho đồ',
    tab: 'Phiếu mượn đồ',
    placeholder: 'Lọc theo số phòng...',
    tableColumns: ['Mã', 'Phòng', 'Vật dụng', 'SL', 'Trạng thái'],
  },
  'meeting-rooms': {
    heading: 'Quản lý Phòng họp',
    tab: 'Lịch đặt phòng họp (Timeline 24h)',
    tableColumns: ['Phòng họp', 'Khung giờ', 'Phòng lưu trú', 'Khách hàng'],
  },

  // 2. Housekeeping & Ancillary Operations (6)
  inspections: {
    heading: 'Kiểm phòng Check-out',
    tableColumns: ['Mã', 'Phòng', 'Tổng tiền phạt', 'Trạng thái'],
  },
  'housekeeping-tasks': {
    heading: 'Quản lý Buồng phòng & AI Vision',
    tab: 'Danh sách Task dọn phòng',
    tableColumns: ['Phòng', 'Loại task', 'Nhân viên', 'Điểm AI', 'Trạng thái'],
  },
  orders: {
    heading: 'Quản lý Đơn hàng & GrabFood',
    placeholder: 'Lọc theo số phòng (vd: 101)...',
    tableColumns: ['Mã đơn', 'Phòng', 'Khách hàng', 'Tổng tiền', 'Trạng thái'],
  },
  'vending-machines': {
    heading: 'Máy bán hàng tự động (Vending Machines)',
    button: 'Đồng bộ từ Ourvend',
    tableColumns: ['Mã GD', 'Tên sản phẩm', 'Số tiền', 'Mã PIN phòng'],
  },
  'admin-service-categories': {
    heading: 'Danh mục dịch vụ',
    button: '+ Thêm danh mục',
    tableColumns: ['Tên danh mục', 'Mô tả', 'Trạng thái'],
  },
  'admin-services': {
    heading: 'Danh sách dịch vụ & GrabFood',
    button: '+ Thêm dịch vụ',
    tableColumns: ['Tên dịch vụ / Món ăn', 'Danh mục', 'Giá bán', 'Trạng thái'],
  },

  // 3. Finance, Billing & Inventory (4)
  invoices: {
    heading: 'Xuất hóa đơn kế toán & VAT',
    tab: 'Quản lý & Xuất hóa đơn VAT',
    tableColumns: ['Mã Booking / Phòng', 'Tiền hóa đơn', 'MISA meInvoice'],
  },
  finance: {
    tab: 'Tổng quan Dòng tiền',
    button: 'Lập Phiếu Thu',
    tableColumns: ['Danh mục', 'Số phiếu', 'Số tiền', 'Tỷ trọng'],
  },
  inventory: {
    tab: 'Tồn kho & Đồ dùng tại phòng',
    button: 'Xuất Excel tồn kho',
    tableColumns: ['Mã SKU', 'Tên vật tư / Hàng hóa', 'Tồn kho dự trữ'],
  },
  'admin-payment-methods': {
    heading: 'Phương thức thanh toán',
    button: '+ Thêm phương thức',
    tableColumns: ['Tên phương thức', 'Mã', 'Phân loại', 'Trạng thái'],
  },

  // 4. OTA Channel Manager & Pricing (5)
  'admin-channel-manager': {
    heading: 'Quản lý kênh bán (OTA)',
    tab: 'Kết nối kênh OTA',
    button: 'Đồng bộ ngay',
  },
  'admin-ota-agoda': {
    heading: 'Kênh bán phòng - Agoda (Direct)',
    tab: 'Tổng quan & Trạng thái kết nối',
    button: 'Kiểm tra IMAP',
  },
  'admin-airbnb-pricing': {
    tab: 'Bảng giá 7 ngày theo Tòa nhà & Channex',
    button: 'Cào ngay tất cả',
    tableColumns: ['Tòa nhà', 'Tự động & Thao tác'],
  },
  'admin-rate-plans': {
    heading: 'Gói giá & Lịch trống',
    tab: 'Danh sách Gói giá',
    button: 'Thêm gói giá',
    tableColumns: ['Tên gói giá', 'Giờ cơ bản', 'Phút miễn phí', 'Ngưỡng giá ngày'],
  },
  'admin-booking-sources': {
    heading: 'Nguồn đặt phòng',
    button: '+ Thêm nguồn đặt',
    tableColumns: ['Mã', 'Tên nguồn đặt', 'Trạng thái'],
  },

  // 5. Property Setup & Media Suite (7)
  'admin-media': {
    heading: 'Thư viện Media',
    button: 'Tải ảnh lên',
    placeholder: 'Tìm theo tên file...',
  },
  'admin-properties': {
    heading: 'Quản lý khách sạn',
    button: '+ Thêm khách sạn',
    tableColumns: ['ID', 'Khách sạn', 'Loại hình', 'Mã BCA', 'Trạng thái'],
  },
  'admin-tenants': {
    heading: 'Quản lý tenant',
    button: '+ Thêm tenant',
    tableColumns: ['Mã tenant', 'Tên tenant', 'Email liên hệ', 'Trạng thái'],
  },
  'admin-room-types': {
    heading: 'Quản lý loại phòng',
    button: '+ Thêm loại phòng',
    tableColumns: ['ID', 'Hình ảnh', 'Tên loại phòng', 'Giá mặc định'],
  },
  'admin-floors': {
    heading: 'Quản lý tầng',
    button: '+ Thêm tầng',
    tableColumns: ['ID', 'Tên tầng', 'Thứ tự', 'Thao tác'],
  },
  'admin-rooms': {
    heading: 'Quản lý phòng',
    button: '+ Thêm phòng',
    tableColumns: ['Số phòng', 'Tầng', 'Loại phòng', 'Trạng thái'],
  },
  'admin-room-amenities': {
    heading: 'Nội thất & Tiện nghi phòng',
    button: 'Thêm nội thất / tiện nghi',
    tableColumns: ['Tên đồ vật / Tiện nghi', 'SL chuẩn', 'Giá đền bù'],
  },

  // 6. Customer Chat & Chatbot CMS (2)
  'admin-chat': {
    heading: 'Hội thoại Khách hàng (Live Chat)',
    button: 'Tạo hội thoại',
    placeholder: 'Lọc theo phòng, tên khách...',
  },
  'chatbot-cms': {
    heading: 'Quản lý Kiến thức Chatbot CMS',
    button: 'Thêm kiến thức',
    tableColumns: ['Chủ đề / Câu hỏi', 'Nội dung trả lời / Kiến thức', 'Hoạt động'],
  },

  // 7. HR, KPI, SOP & RBAC Governance (6)
  hr: {
    heading: 'Quản lý Nhân sự, Phân ca & Chấm công',
    tab: 'Chấm công & Lịch sử',
    tableColumns: ['Nhân viên', 'Ngày công', 'Giờ vào / ra', 'Trạng thái'],
  },
  kpi: {
    heading: 'Quản lý KPI Hợp nhất',
    tab: 'Tổng hợp KPI tháng',
    tableColumns: ['Nhân viên', 'KPI Cơ bản', 'Tổng thực nhận', 'Trạng thái'],
  },
  sop: {
    heading: 'Hệ thống Đào tạo SOP',
    tab: 'Thư viện Khóa học & Quy trình SOP',
    tableColumns: ['Khóa học / Quy trình SOP', 'Bộ phận', 'Ca trực'],
  },
  'admin-employees': {
    heading: 'Nhân sự & Tài khoản',
    tab: 'Danh sách nhân sự',
    tableColumns: ['Mã nhân viên', 'Họ và tên', 'Chức vụ', 'Phòng ban'],
  },
  'admin-departments': {
    heading: 'Phòng ban',
    button: '+ Thêm phòng ban',
    tableColumns: ['Mã phòng ban', 'Tên phòng ban', 'Mô tả'],
  },
  'admin-roles': {
    heading: 'Quản lý vai trò',
    button: '+ Thêm vai trò',
    tableColumns: ['ID', 'Tên vai trò', 'Cấp độ', 'Quyền'],
  },

  // 8. Executive Reports & Analytics (4)
  'admin-reports': {
    heading: 'Báo cáo',
    tab: 'Báo cáo ngày',
    button: 'Áp dụng bộ lọc',
  },
  'admin-reports-daily': {
    button: 'Áp dụng bộ lọc',
    placeholder: 'Chọn thời điểm',
  },
  'admin-reports-monthly': {
    button: 'Áp dụng bộ lọc',
    placeholder: 'Chọn tháng',
    tableColumns: ['Nguồn / Kênh', 'Tổng doanh thu', 'Đã thu', 'Còn nợ'],
  },
  'admin-reports-bookings': {
    heading: 'Báo cáo đặt phòng',
    button: 'Reset bộ lọc',
    tableColumns: ['Mã đặt phòng', 'Khách hàng', 'Nguồn đặt phòng', 'Tổng Folio'],
  },
};

test.describe('PMS 43-Route Read-Only Smoke & Responsive Audit', () => {
  for (const route of PMS_ROUTES.filter((r) => r.enabled)) {
    test(`[${route.module}] ${route.path} (${route.risk}) renders cleanly without 5xx or mutations`, async ({
      pmsPage,
      safetyGuard,
      navigateSafely,
    }, testInfo) => {
      const spec = ROUTE_EXPECTATIONS[route.id];
      expect(spec, `Missing ROUTE_EXPECTATIONS entry for ${route.id}`).toBeDefined();

      const loadDurationMs = await navigateSafely(route.path);
      const currentPath = new URL(pmsPage.url()).pathname;
      expect(currentPath).toBe(route.path);
      expect(loadDurationMs).toBeLessThan(20_000);

      if (spec.heading) {
        await expect(
          pmsPage.getByRole('heading', { name: spec.heading }).first()
        ).toBeVisible({ timeout: 12_000 });
      }
      if (spec.tab) {
        await expect(
          pmsPage.getByRole('tab', { name: spec.tab }).first()
        ).toBeVisible({ timeout: 12_000 });
      }
      if (spec.button) {
        await expect(
          pmsPage.getByRole('button', { name: spec.button }).first()
        ).toBeVisible({ timeout: 12_000 });
      }
      if (spec.placeholder) {
        await expect(
          pmsPage.getByPlaceholder(spec.placeholder).first()
        ).toBeVisible({ timeout: 12_000 });
      }

      if (spec.tableColumns && spec.tableColumns.length > 0) {
        const headerTexts = await pmsPage
          .locator('th, [role="columnheader"]')
          .allInnerTexts()
          .catch(() => []);
        if (headerTexts.length > 0) {
          const joined = headerTexts.join(' | ');
          for (const expectedCol of spec.tableColumns) {
            expect(
              joined,
              `Expected column "${expectedCol}" on ${route.path}`
            ).toContain(expectedCol);
          }
        }
      }

      const layout = await inspectResponsiveLayout(pmsPage);
      expect(layout.bodyTextLength).toBeGreaterThan(20);

      testInfo.annotations.push(
        { type: 'loadDurationMs', description: `${loadDurationMs}` },
        { type: 'overflowPx', description: `${layout.overflowPx}` },
        {
          type: 'headerOverlaps',
          description: layout.headerOverlaps.join('; ') || 'none',
        },
        {
          type: 'rateLimit429Count',
          description: `${safetyGuard.rateLimitErrors429.length}`,
        }
      );

      if (process.env.STRICT_RESPONSIVE_OVERFLOW === 'true') {
        expect(
          layout.overflowPx,
          `Horizontal overflow on ${route.path} (${testInfo.project.name})`
        ).toBeLessThanOrEqual(4);
      }

      expect(safetyGuard.serverErrors5xx, `5xx APIs on ${route.path}`).toEqual([]);
      expect(safetyGuard.pageErrors, `Uncaught pageErrors on ${route.path}`).toEqual([]);
      expect(
        safetyGuard.appConsoleErrors,
        `App console errors on ${route.path}`
      ).toEqual([]);
      expect(safetyGuard.executedMutations).toEqual([]);
    });
  }

  test('JS Heap stability check across heavy operational routes', async ({
    pmsPage,
    safetyGuard,
    navigateSafely,
  }, testInfo) => {
    await navigateSafely('/timeline');
    const heapMetrics = await measureHeapDeltaMB(
      pmsPage,
      async () => {
        for (const heavyPath of [
          '/room-map',
          '/meeting-rooms',
          '/reception-tools',
          '/admin/bookings',
          '/timeline',
        ]) {
          await navigateSafely(heavyPath);
        }
      },
      { maxGrowthMB: 80 }
    );

    testInfo.annotations.push({
      type: 'heapDeltaMB',
      description: `before=${heapMetrics.beforeMB}MB, after=${heapMetrics.afterMB}MB, delta=${heapMetrics.deltaMB}MB`,
    });

    expect(safetyGuard.serverErrors5xx).toEqual([]);
    expect(safetyGuard.pageErrors).toEqual([]);
    expect(safetyGuard.executedMutations).toEqual([]);
  });
});
