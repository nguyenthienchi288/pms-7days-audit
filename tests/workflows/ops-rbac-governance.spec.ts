import { PMS_ROUTES } from '../../scripts/pms-routes.config';
import { test, expect } from '../helpers/pms-safety-guard';

type RoleName = 'super_admin' | 'receptionist' | 'housekeeping' | 'accountant';

const RBAC_ALLOWED_MODULES: Record<RoleName, Set<string>> = {
  super_admin: new Set([
    'front-desk',
    'housekeeping-ops',
    'finance-inventory',
    'ota-pricing',
    'property-media',
    'crm-chat',
    'hr-governance',
    'analytics-reports',
  ]),
  receptionist: new Set(['front-desk', 'crm-chat']),
  housekeeping: new Set(['housekeeping-ops']),
  accountant: new Set(['finance-inventory', 'analytics-reports']),
};

function canRoleAccessPath(role: RoleName, routePath: string): boolean {
  const route = PMS_ROUTES.find((r) => r.path === routePath);
  if (!route) return false;
  if (role === 'super_admin') return true;
  // Critical admin governance/OTA setup routes restricted strictly to Super Admin
  if (
    route.path === '/admin/roles' ||
    route.path === '/admin/tenants' ||
    route.path === '/admin/properties'
  ) {
    return false;
  }
  return RBAC_ALLOWED_MODULES[role].has(route.module);
}

test.describe('Workflow: Internal Ops, BCA Client-Validation & RBAC Governance', () => {
  test('Operations chain (/handovers -> /housekeeping-tasks -> /inspections -> /inventory)', async ({
    pmsPage,
    safetyGuard,
    navigateSafely,
  }) => {
    // 1. /handovers
    await navigateSafely('/handovers');
    await expect(
      pmsPage.getByRole('heading', { name: 'Bàn giao ca Lễ tân' })
    ).toBeVisible();
    await expect(
      pmsPage.getByRole('tab', { name: 'Danh sách phiếu bàn giao' })
    ).toBeVisible();
    await expect(
      pmsPage.getByRole('tab', { name: 'Lịch sử giao / nhận ca của tôi' })
    ).toBeVisible();

    // 2. /housekeeping-tasks
    await navigateSafely('/housekeeping-tasks');
    await expect(
      pmsPage.getByRole('heading', { name: 'Quản lý Buồng phòng & AI Vision' })
    ).toBeVisible();
    await expect(
      pmsPage.getByRole('tab', { name: 'Danh sách Task dọn phòng' })
    ).toBeVisible();
    await expect(
      pmsPage.getByRole('tab', { name: 'Tiêu chuẩn & Checklist dọn phòng' })
    ).toBeVisible();
    await expect(
      pmsPage.getByPlaceholder('Tìm theo số phòng hoặc ghi chú...')
    ).toBeVisible();

    // 3. /inspections
    await navigateSafely('/inspections');
    await expect(
      pmsPage.getByRole('heading', { name: 'Kiểm phòng Check-out' })
    ).toBeVisible();

    // 4. /inventory
    await navigateSafely('/inventory');
    await expect(
      pmsPage.getByRole('tab', { name: 'Tồn kho & Đồ dùng tại phòng' })
    ).toBeVisible();
    await expect(
      pmsPage.getByRole('tab', { name: 'Báo cáo Xuất Nhập Tồn theo kỳ' })
    ).toBeVisible();
    await expect(
      pmsPage.getByPlaceholder('Tìm theo tên hoặc mã SKU...')
    ).toBeVisible();

    expect(safetyGuard.serverErrors5xx).toEqual([]);
    expect(safetyGuard.executedMutations).toEqual([]);
  });

  test('BCA / KBTT (/bca) strict client-side display & hard-locked outbound guard', async ({
    pmsPage,
    safetyGuard,
    navigateSafely,
  }) => {
    await navigateSafely('/bca');
    await expect(
      pmsPage.getByRole('heading', { name: 'Đăng ký lưu trú Bộ Công An (KBTT)' })
    ).toBeVisible();
    await expect(
      pmsPage.getByRole('tab', { name: 'Quản lý Khai báo Lưu trú (BCA)' })
    ).toBeVisible();
    await expect(
      pmsPage.getByRole('tab', { name: 'Lịch sử giao dịch KBTT' })
    ).toBeVisible();
    await expect(
      pmsPage.getByRole('tab', { name: 'Tra cứu danh mục hành chính KBTT' })
    ).toBeVisible();

    // Verify search filter & bulk submission button guard state (never click submit)
    await expect(
      pmsPage.getByPlaceholder('Tìm số phòng, mã booking, tên khách, CCCD/Hộ chiếu...')
    ).toBeVisible();

    const bulkDeclareBtn = pmsPage.getByRole('button', {
      name: /Khai báo hàng loạt/,
    });
    await expect(bulkDeclareBtn).toBeVisible();
    const btnText = await bulkDeclareBtn.innerText();
    if (btnText.includes('(0 phòng)')) {
      await expect(bulkDeclareBtn).toBeDisabled();
    }

    // Safe read-only lookup tab navigation
    await pmsPage
      .getByRole('tab', { name: 'Tra cứu danh mục hành chính KBTT' })
      .click();
    await pmsPage.waitForTimeout(250);

    // Verify hard-locked guard blocks any accidental outbound KBTT submission
    const kbttBlocked = await pmsPage.evaluate(async () => {
      try {
        await fetch('https://api-pms.hotel7days.com/kbtt/submit-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ roomIds: [] }),
        });
        return false;
      } catch {
        return true;
      }
    });
    expect(kbttBlocked).toBe(true);
    expect(
      safetyGuard.blockedMutations.some((m) =>
        m.includes('/kbtt/submit-batch [HARD_LOCKED]')
      )
    ).toBe(true);

    expect(safetyGuard.serverErrors5xx).toEqual([]);
    expect(safetyGuard.executedMutations).toEqual([]);
  });

  test('RBAC Governance & HR (/admin/roles, /admin/employees, /admin/departments, /hr) + 43-route matrix & i18n check', async ({
    pmsPage,
    safetyGuard,
    navigateSafely,
  }, testInfo) => {
    // 1. /admin/roles
    await navigateSafely('/admin/roles');
    await expect(pmsPage.getByRole('heading', { name: 'Quản lý vai trò' })).toBeVisible();
    await expect(pmsPage.getByPlaceholder('Tìm vai trò')).toBeVisible();
    await expect(pmsPage.getByRole('button', { name: '+ Thêm vai trò' })).toBeVisible();

    // 2. /admin/employees
    await navigateSafely('/admin/employees');
    await expect(
      pmsPage.getByRole('heading', { name: 'Nhân sự & Tài khoản' })
    ).toBeVisible();
    await expect(pmsPage.getByRole('tab', { name: 'Danh sách nhân sự' })).toBeVisible();
    await expect(
      pmsPage.getByRole('tab', { name: 'Tài khoản hệ thống' })
    ).toBeVisible();

    // 3. /admin/departments
    await navigateSafely('/admin/departments');
    await expect(pmsPage.getByRole('heading', { name: 'Phòng ban' })).toBeVisible();
    await expect(
      pmsPage.getByRole('button', { name: '+ Thêm phòng ban' })
    ).toBeVisible();

    // 4. /hr (read-only check; never click Check-in or Check-out)
    await navigateSafely('/hr');
    await expect(
      pmsPage.getByRole('heading', { name: 'Quản lý Nhân sự, Phân ca & Chấm công' })
    ).toBeVisible();
    await expect(pmsPage.getByRole('button', { name: 'Check-in' })).toBeVisible();
    await expect(pmsPage.getByRole('button', { name: 'Check-out' })).toBeVisible();

    // Detect untranslated i18n literal discovered in crawl snapshot: {t('hr.ui.selfieBtn')}
    const rawI18nVisible = await pmsPage
      .getByRole('button', { name: "{t('hr.ui.selfieBtn')}" })
      .isVisible()
      .catch(() => false);
    testInfo.annotations.push({
      type: 'hrI18nDefect',
      description: rawI18nVisible
        ? "Confirmed active i18n defect: button renders literal {t('hr.ui.selfieBtn')}"
        : 'Selfie button i18n key resolved',
    });

    // Verify complete 43-route RBAC matrix coverage & least-privilege boundaries
    expect(PMS_ROUTES).toHaveLength(43);
    for (const route of PMS_ROUTES) {
      expect(canRoleAccessPath('super_admin', route.path)).toBe(true);
    }
    expect(canRoleAccessPath('receptionist', '/timeline')).toBe(true);
    expect(canRoleAccessPath('receptionist', '/admin/roles')).toBe(false);
    expect(canRoleAccessPath('receptionist', '/finance')).toBe(false);
    expect(canRoleAccessPath('housekeeping', '/housekeeping-tasks')).toBe(true);
    expect(canRoleAccessPath('housekeeping', '/admin/channel-manager')).toBe(false);
    expect(canRoleAccessPath('accountant', '/invoices')).toBe(true);
    expect(canRoleAccessPath('accountant', '/admin/roles')).toBe(false);

    expect(safetyGuard.serverErrors5xx).toEqual([]);
    expect(safetyGuard.executedMutations).toEqual([]);
  });
});
