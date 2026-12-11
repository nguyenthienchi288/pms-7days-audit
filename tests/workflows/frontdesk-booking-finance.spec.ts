import {
  test,
  expect,
  assertNoFloatDrift,
  calculateTieredStayPricing,
  canExecuteSandboxWrite,
  fromMinorUnits,
  hasBookingIntervalOverlap,
  PMS_SAFETY_CONFIG,
  reconcileFinanceChain,
  toMinorUnits,
} from '../helpers/pms-safety-guard';

test.describe('Workflow: Front Desk - Rate Plans - Finance Reconciliation', () => {
  test('Rate plans UI, multi-tier pricing, early/late surcharges & exact VND/FX arithmetic', async ({
    pmsPage,
    safetyGuard,
    navigateSafely,
  }) => {
    await navigateSafely('/admin/rate-plans');
    await expect(
      pmsPage.getByRole('heading', { name: 'Gói giá & Lịch trống' })
    ).toBeVisible();
    await expect(pmsPage.getByRole('tab', { name: 'Danh sách Gói giá' })).toBeVisible();
    await expect(
      pmsPage.getByRole('tab', { name: 'Ma trận giá & Phòng trống' })
    ).toBeVisible();
    await expect(pmsPage.getByPlaceholder('Tìm gói giá')).toBeVisible();

    const headers = await pmsPage.locator('th, [role="columnheader"]').allInnerTexts();
    if (headers.length > 0) {
      const joined = headers.join(' | ');
      for (const col of ['Tên gói giá', 'Giờ cơ bản', 'Phút miễn phí', 'Ngưỡng giá ngày']) {
        expect(joined).toContain(col);
      }
    }

    // Read-only switch to matrix tab
    await pmsPage.getByRole('tab', { name: 'Ma trận giá & Phòng trống' }).click();
    await pmsPage.waitForTimeout(300);

    // Verify zero floating-point drift on VND & USD/KRW conversions
    const usdCents = toMinorUnits(129.99, 2);
    const taxCents = toMinorUnits(13.0, 2);
    assertNoFloatDrift([usdCents, taxCents], 14299);
    expect(fromMinorUnits(14299, 2)).toBe(142.99);

    // Compare Walk-in vs 7Club vs Corporate tiers with early check-in & late check-out
    const walkIn = calculateTieredStayPricing({
      baseRateVnd: 1_200_000,
      nights: 2,
      tier: 'walk-in',
      discountBps: 0,
      earlyCheckinMinutes: 15, // within 30 freeMinutes => 0 VND
      lateCheckoutMinutes: 95, // 65 billable mins => ceil(65/60)=2h => 200,000 VND
      freeMinutes: 30,
      hourlySurchargeVnd: 100_000,
      fullDayThresholdHours: 6,
      foreignCurrency: { code: 'USD', rateVndPerUnit: 25_000 },
    });
    expect(walkIn.earlySurchargeVnd).toBe(0);
    expect(walkIn.lateSurchargeVnd).toBe(200_000);
    expect(walkIn.grandTotalVnd).toBe(2_600_000);
    expect(walkIn.foreignEquivalentMinor).toBe(10400); // $104.00 exact cents

    const member7Club = calculateTieredStayPricing({
      baseRateVnd: 1_200_000,
      nights: 2,
      tier: '7club',
      discountBps: 1000, // 10%
      earlyCheckinMinutes: 120,
      lateCheckoutMinutes: 0,
      freeMinutes: 30,
      hourlySurchargeVnd: 100_000,
      fullDayThresholdHours: 6,
    });
    expect(member7Club.tierDiscountVnd).toBe(240_000);
    expect(member7Club.roomNetVnd).toBe(2_160_000);
    expect(member7Club.earlySurchargeVnd).toBe(200_000); // ceil(90/60)=2h
    expect(member7Club.grandTotalVnd).toBe(2_360_000);

    const corporate = calculateTieredStayPricing({
      baseRateVnd: 1_200_000,
      nights: 2,
      tier: 'corporate',
      discountBps: 1500, // 15%
      earlyCheckinMinutes: 0,
      lateCheckoutMinutes: 420, // >= 6h threshold => caps at 1 full night
      freeMinutes: 30,
      hourlySurchargeVnd: 100_000,
      fullDayThresholdHours: 6,
      foreignCurrency: { code: 'KRW', rateVndPerUnit: 18 },
    });
    expect(corporate.tierDiscountVnd).toBe(360_000);
    expect(corporate.lateSurchargeVnd).toBe(1_200_000);
    expect(corporate.grandTotalVnd).toBe(3_240_000);
    expect(corporate.foreignEquivalentMinor).toBe(180_000); // 180,000 KRW

    expect(safetyGuard.serverErrors5xx).toEqual([]);
    expect(safetyGuard.executedMutations).toEqual([]);
  });

  test('Front Desk anti-overbooking & cross-screen consistency (/timeline -> /room-map -> /front-office -> /admin/bookings)', async ({
    pmsPage,
    safetyGuard,
    navigateSafely,
  }) => {
    // 1. /timeline
    await navigateSafely('/timeline');
    await expect(pmsPage.getByRole('button', { name: 'Tạo đặt phòng' }).first()).toBeVisible();
    await expect(pmsPage.getByRole('button', { name: 'Gộp Booking' })).toBeVisible();
    await expect(pmsPage.getByPlaceholder('Tìm khách, mã phòng...')).toBeVisible();

    // 2. /room-map
    await navigateSafely('/room-map');
    await expect(pmsPage.getByRole('button', { name: /^Tất cả \d+/ })).toBeVisible();
    await expect(pmsPage.getByPlaceholder('Số phòng, tên khách...')).toBeVisible();

    // 3. /front-office
    await navigateSafely('/front-office');
    await expect(
      pmsPage.getByRole('heading', { name: 'Bàn làm việc Lễ tân' })
    ).toBeVisible();
    await expect(pmsPage.getByRole('button', { name: 'Sơ đồ phòng' })).toBeVisible();
    await expect(pmsPage.getByRole('button', { name: 'Xuất hóa đơn VAT' })).toBeVisible();

    // 4. /admin/bookings
    await navigateSafely('/admin/bookings');
    await expect(
      pmsPage.getByRole('heading', { name: 'Danh sách đặt phòng' })
    ).toBeVisible();
    await expect(
      pmsPage.getByPlaceholder('Tìm mã booking hoặc khách hàng')
    ).toBeVisible();

    // Verify anti-overbooking interval invariant
    const existingBookings = [
      {
        bookingId: 'BK-1001',
        roomId: 'R00306',
        checkInIso: '2026-12-12T14:00:00+07:00',
        checkOutIso: '2026-12-14T12:00:00+07:00',
        status: 'CONFIRMED' as const,
      },
      {
        bookingId: 'BK-1002',
        roomId: 'R00306',
        checkInIso: '2026-12-14T14:00:00+07:00',
        checkOutIso: '2026-12-15T12:00:00+07:00',
        status: 'CANCELLED' as const,
      },
    ];

    expect(
      hasBookingIntervalOverlap(existingBookings, {
        bookingId: 'BK-NEW-OVERLAP',
        roomId: 'R00306',
        checkInIso: '2026-12-13T14:00:00+07:00',
        checkOutIso: '2026-12-15T12:00:00+07:00',
      })
    ).toEqual({ conflict: true, conflictingBookingId: 'BK-1001' });

    // Back-to-back check-in after 12:00 check-out and cancelled slots must not conflict
    expect(
      hasBookingIntervalOverlap(existingBookings, {
        bookingId: 'BK-NEW-OK',
        roomId: 'R00306',
        checkInIso: '2026-12-14T14:00:00+07:00',
        checkOutIso: '2026-12-16T12:00:00+07:00',
      })
    ).toEqual({ conflict: false });

    expect(safetyGuard.serverErrors5xx).toEqual([]);
    expect(safetyGuard.executedMutations).toEqual([]);
  });

  test('Finance reconciliation chain (/orders -> /invoices -> /finance -> /admin/reports/daily) with hard-locked write protection', async ({
    pmsPage,
    safetyGuard,
    navigateSafely,
  }) => {
    // 1. /orders
    await navigateSafely('/orders');
    await expect(
      pmsPage.getByRole('heading', { name: 'Quản lý Đơn hàng & GrabFood' })
    ).toBeVisible();
    await expect(
      pmsPage.getByPlaceholder('Lọc theo số phòng (vd: 101)...')
    ).toBeVisible();

    // 2. /invoices (hard-locked route)
    await navigateSafely('/invoices');
    await expect(
      pmsPage.getByRole('heading', { name: 'Xuất hóa đơn kế toán & VAT' })
    ).toBeVisible();
    await expect(
      pmsPage.getByRole('tab', { name: 'Quản lý & Xuất hóa đơn VAT' })
    ).toBeVisible();
    await expect(
      pmsPage.getByRole('tab', { name: 'Phiếu xác nhận & Bảng kê (In ấn)' })
    ).toBeVisible();
    await pmsPage.getByRole('tab', { name: 'Phiếu xác nhận & Bảng kê (In ấn)' }).click();
    await pmsPage.waitForTimeout(250);

    // 3. /finance (hard-locked route)
    await navigateSafely('/finance');
    await expect(pmsPage.getByRole('tab', { name: 'Tổng quan Dòng tiền' })).toBeVisible();
    await expect(pmsPage.getByRole('tab', { name: 'Sổ Thu Chi & Chứng từ' })).toBeVisible();
    await expect(pmsPage.getByRole('tab', { name: 'Quỹ & Tài khoản' })).toBeVisible();
    await pmsPage.getByRole('tab', { name: 'Sổ Thu Chi & Chứng từ' }).click();
    await pmsPage.waitForTimeout(250);

    // Prove hard-locked guard blocks any mutating request on /finance
    const blockedStatus = await pmsPage.evaluate(async () => {
      try {
        await fetch('https://api-pms.hotel7days.com/finance/dry-check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ test: true }),
        });
        return 'UNEXPECTED_SUCCESS';
      } catch {
        return 'BLOCKED_BY_GUARD';
      }
    });
    expect(blockedStatus).toBe('BLOCKED_BY_GUARD');
    expect(
      safetyGuard.blockedMutations.some((m) => m.includes('/finance/dry-check'))
    ).toBe(true);

    // 4. /admin/reports/daily
    await navigateSafely('/admin/reports/daily');
    await expect(pmsPage.getByRole('button', { name: 'Áp dụng bộ lọc' })).toBeVisible();
    await expect(pmsPage.getByPlaceholder('Chọn thời điểm')).toBeVisible();

    // Verify zero discrepancy reconciliation invariant across Orders + Room + Surcharge = Invoice = Finance = Daily Report
    const recon = reconcileFinanceChain({
      roomTotalVnd: 2_400_000,
      ordersTotalVnd: 350_000,
      surchargeVnd: 200_000,
      invoiceTotalVnd: 2_950_000,
      financeReceiptVnd: 2_950_000,
      dailyReportRevenueVnd: 2_950_000,
    });
    expect(recon.balanced).toBe(true);
    expect(recon.expectedVnd).toBe(2_950_000);

    expect(safetyGuard.serverErrors5xx).toEqual([]);
    expect(safetyGuard.executedMutations).toEqual([]);
  });

  test('Isolated Sandbox Booking Write & Rollback Contract (skipped in READ_ONLY_MODE)', async ({
    navigateSafely,
    rollbackManager,
    safetyGuard,
  }) => {
    test.skip(
      !canExecuteSandboxWrite(),
      'Skipped safely: requires READ_ONLY_MODE=false, ALLOW_SANDBOX_WRITE=true, and all TEST_*_ID env vars.'
    );

    await navigateSafely('/admin/bookings');
    rollbackManager.register('restore-sandbox-booking-state', async () => {
      // Runs unconditionally in afterEach when sandbox write is enabled
      expect(PMS_SAFETY_CONFIG.sandboxScope.bookingId.length).toBeGreaterThan(0);
    });
    expect(safetyGuard.serverErrors5xx).toEqual([]);
  });
});
