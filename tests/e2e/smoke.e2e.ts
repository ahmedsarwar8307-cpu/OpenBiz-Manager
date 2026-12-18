import { expect, test } from '@playwright/test';

test.describe('OpenBiz Manager — Demo Sandbox E2E Smoke Suite', () => {
  test('enters Demo Workspace, tests Dashboard, Global Search, Customers, Quotations, Multi-Tax Invoices, Print Preview & IndexedDB persistence', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/');

    // 1. Entry view renders without requiring Supabase credentials
    await expect(page.getByRole('heading', { name: 'OpenBiz Manager' })).toBeVisible();
    const enterDemoBtn = page.getByRole('button', { name: /Open Demo Workspace/i });
    await expect(enterDemoBtn).toBeVisible();
    await enterDemoBtn.click();

    // 2. Dashboard renders Apex Trading & Supply Co. with full-dataset KPIs & period filtering
    await expect(page.getByRole('heading', { name: 'Apex Trading & Supply Co.' })).toBeVisible();
    await expect(page.getByText(/Receivables Due/i)).toBeVisible();
    await expect(page.getByText(/Cash Received \(Net of Refunds\)/i)).toBeVisible();
    await expect(page.getByText(/Vendor Payables Due/i)).toBeVisible();

    const periodSelect = page.locator('#dashboard-period-select');
    await expect(periodSelect).toBeVisible();
    await periodSelect.selectOption('this_month');
    await expect(periodSelect).toHaveValue('this_month');
    await periodSelect.selectOption('all_time');
    await expect(periodSelect).toHaveValue('all_time');

    // 3. Collapsible grouped sidebar + Global Search deep-link
    const nav = page.getByRole('navigation', { name: 'Primary navigation' });
    const salesToggle = nav.getByRole('button', { name: /Sales & Receivables/i });
    await expect(salesToggle).toHaveAttribute('aria-expanded', 'true');
    await salesToggle.click();
    await expect(salesToggle).toHaveAttribute('aria-expanded', 'false');
    await salesToggle.click();
    await expect(salesToggle).toHaveAttribute('aria-expanded', 'true');

    const globalSearch = page.getByRole('searchbox', { name: 'Global search' }).first();
    await globalSearch.fill('INV-2026-0003');
    const searchMatch = page.getByRole('button', { name: /INV-2026-0003/i }).first();
    await expect(searchMatch).toBeVisible();
    await searchMatch.click();

    // Clicking INV-2026-0003 in search deep-links into Invoices & opens preview modal
    await expect(page.getByRole('heading', { name: 'Invoices' })).toBeVisible();
    await expect(page.getByRole('heading', { name: /Invoice Preview.*INV-2026-0003/i })).toBeVisible();
    await page.getByRole('button', { name: 'Close preview' }).click();

    // 4. Create a new Customer
    await nav.getByRole('button', { name: 'Customers', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Customers' })).toBeVisible();
    await page.getByRole('button', { name: /New Customer/i }).click();
    await expect(page.getByRole('heading', { name: 'New Customer' })).toBeVisible();
    await page.locator('form input[type="text"]').first().fill('Playwright Client Ltd');
    await page.getByRole('button', { name: 'Save Party' }).click();
    await expect(page.getByText('Playwright Client Ltd')).toBeVisible();

    // 5. Create & Issue a Quotation
    await nav.getByRole('button', { name: 'Quotations', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Quotations' })).toBeVisible();
    await page.getByRole('button', { name: /New Quotation/i }).click();
    await page.getByPlaceholder('Item or service description').first().fill('Playwright Consultation Scope');
    await page.getByLabel(/Unit Price/i).first().fill('5000');
    await page.getByRole('button', { name: /Save & Issue/i }).click();
    await expect(page.getByRole('row', { name: /QT-2026-0002.*Issued.*5,900\.00/i })).toBeVisible();

    // 6. Create & Issue a Multi-Tax + Withholding Invoice & open Print Preview
    await nav.getByRole('button', { name: 'Invoices', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Invoices' })).toBeVisible();
    await page.getByRole('button', { name: /New Invoice/i }).click();
    await page.getByPlaceholder('Item or service description').first().fill('Multi-Tax Architectural Fee');
    await page.getByLabel(/Unit Price/i).first().fill('10000');

    const taxSelect = page.getByLabel('Add tax rate to line 1');
    const whtOption = await taxSelect.locator('option', { hasText: 'WHT-55' }).getAttribute('value');
    expect(whtOption).toBeTruthy();
    await taxSelect.selectOption(whtOption!);
    await expect(page.getByText('Withholding Deductions')).toBeVisible();

    await page.getByRole('button', { name: /Save & Issue/i }).click();
    await expect(page.getByRole('row', { name: /INV-2026-0004.*unpaid.*11,250\.00/i })).toBeVisible();

    const firstPreviewBtn = page.getByTitle('Preview, Print & Share').first();
    await firstPreviewBtn.click();
    await expect(page.getByRole('heading', { name: /Invoice Preview/i })).toBeVisible();
    await expect(page.getByText('Download Server PDF')).toBeVisible();
    await page.getByRole('button', { name: 'Close preview' }).click();

    // 7. Create & Issue an Invoice with Full payment received at creation
    await page.getByRole('button', { name: /New Invoice/i }).click();
    await page.getByPlaceholder('Item or service description').first().fill('Immediate Cash Sale Item');
    await page.getByLabel(/Unit Price/i).first().fill('2000');
    await page.getByLabel(/Full payment received/i).check();
    await page.getByLabel(/Payment Method/i).selectOption('cash');
    await page.getByLabel(/Reference \/ Transaction #/i).fill('POS-9001');
    await page.getByRole('button', { name: /Save & Issue/i }).click();

    await expect(page.getByText(/Invoice INV-2026-0005 issued/i)).toBeVisible();
    await expect(page.getByRole('row', { name: /INV-2026-0005.*paid.*0\.00/i })).toBeVisible();

    await page.getByRole('button', { name: /View A4 \/ Print Invoice/i }).click();
    await expect(page.getByRole('heading', { name: /Invoice Preview.*INV-2026-0005/i })).toBeVisible();
    const sheetFull = page.locator('#print-sheet-root');
    await expect(sheetFull.getByText('Payment Summary')).toBeVisible();
    await expect(sheetFull.getByText('Payments Received')).toBeVisible();
    await expect(sheetFull.getByText(/POS-9001/)).toBeVisible();
    const zoomBtn = page.getByRole('button', { name: /Fit to Screen|100%/i });
    await expect(zoomBtn).toBeVisible();
    await zoomBtn.click();
    await expect(page.getByRole('button', { name: '100%' })).toBeVisible();
    await page.getByRole('button', { name: 'Close preview' }).click();

    // 8. Create & Issue an Invoice with Partial payment / Advance received
    await page.getByRole('button', { name: /New Invoice/i }).click();
    await page.getByPlaceholder('Item or service description').first().fill('Advance Deposit Project');
    await page.getByLabel(/Unit Price/i).first().fill('1000');
    await page.getByLabel(/Partial payment \/ Advance received/i).check();
    await page.getByLabel(/Amount Received/i).fill('500');
    await page.getByLabel(/Reference \/ Transaction #/i).fill('ADV-500');
    await page.getByRole('button', { name: /Save & Issue/i }).click();

    await expect(page.getByRole('row', { name: /INV-2026-0006.*partially paid.*680\.00/i })).toBeVisible();
    await page.getByRole('button', { name: 'View A4 for INV-2026-0006' }).click();
    const sheetPartial = page.locator('#print-sheet-root');
    await expect(sheetPartial.getByText('Payment Summary')).toBeVisible();
    await expect(sheetPartial.getByText('Partially Paid', { exact: true })).toBeVisible();
    await expect(sheetPartial.getByText(/ADV-500/)).toBeVisible();
    await page.getByRole('button', { name: 'Close preview' }).click();

    // 9. Reload page & verify IndexedDB persistence retains created records & payment statuses
    await page.reload();
    const openDemoAfterReload = page.getByRole('button', { name: /Open Demo Workspace/i });
    if (await openDemoAfterReload.isVisible({ timeout: 3_000 }).catch(() => false)) {
      await openDemoAfterReload.click();
    }
    await expect(page.getByRole('heading', { name: 'Apex Trading & Supply Co.' })).toBeVisible();
    const navAfterReload = page.getByRole('navigation', { name: 'Primary navigation' });
    await navAfterReload.getByRole('button', { name: 'Customers', exact: true }).click();
    await expect(page.getByText('Playwright Client Ltd')).toBeVisible();

    await navAfterReload.getByRole('button', { name: 'Invoices', exact: true }).click();
    await expect(page.getByRole('row', { name: /INV-2026-0005.*paid.*0\.00/i })).toBeVisible();
    await expect(page.getByRole('row', { name: /INV-2026-0006.*partially paid.*680\.00/i })).toBeVisible();

    expect(pageErrors).toEqual([]);
  });
});
