import {
  test,
  expect,
  deduplicateMediaBatch,
  detectImageFormatByMagicBytes,
  runRateLimitedBatchQueue,
  validateAspect16By9,
} from '../helpers/pms-safety-guard';

test.describe('Workflow: Property Media Suite & OTA Sync (Dry-Run / Hard-Locked)', () => {
  test('Media Suite UI (/admin/media, /admin/room-types, /admin/rooms) + magic bytes, SHA-256 dedup, 16:9 & rate-limit queue', async ({
    pmsPage,
    safetyGuard,
    navigateSafely,
  }) => {
    // 1. /admin/media
    await navigateSafely('/admin/media');
    await expect(pmsPage.getByRole('heading', { name: 'Thư viện Media' })).toBeVisible();
    await expect(pmsPage.getByRole('button', { name: 'Tải ảnh lên' })).toBeVisible();
    await expect(pmsPage.getByRole('button', { name: 'Làm mới' })).toBeVisible();
    await expect(pmsPage.getByPlaceholder('Tìm theo tên file...')).toBeVisible();

    // 2. /admin/room-types
    await navigateSafely('/admin/room-types');
    await expect(
      pmsPage.getByRole('heading', { name: 'Quản lý loại phòng' })
    ).toBeVisible();
    await expect(
      pmsPage.getByRole('button', { name: '+ Thêm loại phòng' })
    ).toBeVisible();

    // 3. /admin/rooms
    await navigateSafely('/admin/rooms');
    await expect(pmsPage.getByRole('heading', { name: 'Quản lý phòng' })).toBeVisible();
    await expect(pmsPage.getByRole('button', { name: '+ Thêm phòng' })).toBeVisible();

    // Binary Media Validation: Magic Bytes + SHA-256 Dedup + 16:9 HD Sharpness
    const validJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
    const validPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]);
    const validWebp = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
    ]);
    const spoofedExeAsJpg = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]); // "MZ" PE header

    expect(detectImageFormatByMagicBytes(validJpeg)).toBe('jpeg');
    expect(detectImageFormatByMagicBytes(validPng)).toBe('png');
    expect(detectImageFormatByMagicBytes(validWebp)).toBe('webp');
    expect(detectImageFormatByMagicBytes(spoofedExeAsJpg)).toBe('unknown');

    const batchResult = deduplicateMediaBatch([
      { filename: 'suite-hero.jpg', bytes: validJpeg, width: 1920, height: 1080 },
      { filename: 'suite-hero-copy.jpg', bytes: validJpeg, width: 1920, height: 1080 },
      { filename: 'deluxe-bath.webp', bytes: validWebp, width: 1600, height: 900 },
      { filename: 'malicious.jpg', bytes: spoofedExeAsJpg, width: 1920, height: 1080 },
    ]);

    expect(batchResult.accepted.map((a) => a.filename)).toEqual([
      'suite-hero.jpg',
      'deluxe-bath.webp',
    ]);
    expect(batchResult.duplicates).toEqual(['suite-hero-copy.jpg']);
    expect(batchResult.invalidFormat).toEqual(['malicious.jpg']);

    // Verify 16:9 ratio & HD sharpness thresholds
    expect(validateAspect16By9(1920, 1080, 1280).valid).toBe(true);
    expect(validateAspect16By9(1280, 720, 1280).valid).toBe(true);
    expect(validateAspect16By9(640, 360, 1280).valid).toBe(false); // Too low-res
    expect(validateAspect16By9(1200, 1200, 1280).valid).toBe(false); // 1:1 not 16:9

    // Verify async rate-limited batch queue pacing for OTA sync
    const tasks = [1, 2, 3, 4].map((n) => async () => `img-${n}`);
    const queued = await runRateLimitedBatchQueue(tasks, {
      concurrency: 2,
      minIntervalMs: 80,
    });
    expect(queued.results).toEqual(['img-1', 'img-2', 'img-3', 'img-4']);
    for (let i = 1; i < queued.timestamps.length; i++) {
      expect(queued.timestamps[i] - queued.timestamps[i - 1]).toBeGreaterThanOrEqual(65);
    }

    expect(safetyGuard.serverErrors5xx).toEqual([]);
    expect(safetyGuard.executedMutations).toEqual([]);
  });

  test('OTA Channel Manager, Agoda Direct & Airbnb Pricing under hard-locked read-only & dry-run mock sync', async ({
    pmsPage,
    safetyGuard,
    navigateSafely,
  }, testInfo) => {
    // Register dry-run mock for simulated sync payload test without touching live Channex/Agoda/Airbnb
    safetyGuard.addDryRunMock({
      name: 'ota-dry-run-sync',
      urlPattern: /\/(channel-manager|ota-agoda|airbnb-pricing)\/dry-run-sync/,
      method: 'POST',
      status: 200,
      responseBody: { status: 'mocked-ok', syncedChannels: ['CHANNEX', 'AGODA', 'AIRBNB'] },
    });

    // 1. /admin/channel-manager
    await navigateSafely('/admin/channel-manager');
    await expect(
      pmsPage.getByRole('heading', { name: 'Quản lý kênh bán (OTA)' })
    ).toBeVisible();
    for (const tabName of [
      'Kết nối kênh OTA',
      'Khóa bán & Hạn chế (Stop-Sell)',
      'Đối soát OTA',
      'Nhật ký đồng bộ',
      'Cấu hình Master Key',
    ]) {
      await expect(pmsPage.getByRole('tab', { name: tabName })).toBeVisible();
    }

    // Check if live Channex sync error banner is currently displayed and annotate
    const channexErrorVisible = await pmsPage
      .getByText(/Channex API error \(500\)/i)
      .isVisible()
      .catch(() => false);
    testInfo.annotations.push({
      type: 'channexSyncStatus',
      description: channexErrorVisible
        ? 'Channex.io card shows live "Channex API error (500)"'
        : 'No Channex 500 error banner visible',
    });

    // Safe read-only tab navigation on channel manager
    await pmsPage.getByRole('tab', { name: 'Nhật ký đồng bộ' }).click();
    await pmsPage.waitForTimeout(250);

    // Verify dry-run mock intercepts sync test safely (never hits live OTA)
    const dryRunRes = await pmsPage.evaluate(async () => {
      const res = await fetch(
        'https://api-pms.hotel7days.com/channel-manager/dry-run-sync',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ propertyId: 'DRY_RUN_ONLY', ratePlan: 'STANDARD' }),
        }
      );
      return res.json();
    });
    expect(dryRunRes).toMatchObject({ dryRun: true, status: 'mocked-ok' });
    expect(safetyGuard.mockedDryRunRequests.length).toBe(1);

    // Prove real unmocked OTA push is hard-blocked
    const realPushBlocked = await pmsPage.evaluate(async () => {
      try {
        await fetch('https://api-pms.hotel7days.com/channel-manager/sync-now', {
          method: 'POST',
          body: '{}',
        });
        return false;
      } catch {
        return true;
      }
    });
    expect(realPushBlocked).toBe(true);
    expect(
      safetyGuard.blockedMutations.some((m) =>
        m.includes('/channel-manager/sync-now [HARD_LOCKED]')
      )
    ).toBe(true);

    // 2. /admin/ota-agoda (verify masked credential inputs; never click push/re-login)
    await navigateSafely('/admin/ota-agoda');
    await expect(
      pmsPage.getByRole('heading', { name: 'Kênh bán phòng - Agoda (Direct)' })
    ).toBeVisible();
    await expect(
      pmsPage.getByRole('tab', { name: 'Tổng quan & Trạng thái kết nối' })
    ).toBeVisible();
    await expect(
      pmsPage.getByRole('tab', { name: 'Mapping Tòa nhà & Hạng phòng' })
    ).toBeVisible();
    await expect(pmsPage.getByLabel('Mật khẩu Portal')).toHaveAttribute(
      'type',
      'password'
    );
    await expect(pmsPage.getByLabel('Mật khẩu IMAP')).toHaveAttribute(
      'type',
      'password'
    );

    // 3. /admin/airbnb-pricing
    await navigateSafely('/admin/airbnb-pricing');
    await expect(
      pmsPage.getByRole('tab', { name: 'Bảng giá 7 ngày theo Tòa nhà & Channex' })
    ).toBeVisible();
    await expect(
      pmsPage.getByRole('tab', { name: 'Tòa nhà & Host' })
    ).toBeVisible();
    await expect(
      pmsPage.getByPlaceholder('Tìm room_code, airbnb_room_id...')
    ).toBeVisible();

    expect(safetyGuard.serverErrors5xx).toEqual([]);
    expect(safetyGuard.executedMutations).toEqual([]);
  });
});
