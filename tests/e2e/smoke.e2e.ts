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

    // 7. Create & Issue an Invoice with Full payment received at creation (one-time recipient + multiline description)
    await page.getByRole('button', { name: /New Invoice/i }).click();
    await page.getByRole('button', { name: /One-Time Recipient/i }).click();
    await page.getByPlaceholder('e.g., Horizon Event Planners').fill('Mr. Touqeer');
    const descArea = page.getByPlaceholder(/Item or service description/i).first();
    await descArea.fill('Window Blinds');
    await descArea.press('Enter');
    await descArea.type('Living Room: 120 x 180 cm');
    await descArea.press('Enter');
    await descArea.type('Bedroom: 90 x 150 cm');
    // Pressing Enter inside the description textarea must NOT submit or close the modal
    await expect(page.getByRole('heading', { name: /New Invoice/i })).toBeVisible();
    await expect(descArea).toHaveValue('Window Blinds\nLiving Room: 120 x 180 cm\nBedroom: 90 x 150 cm');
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
    await expect(sheetFull.getByText('Bill To', { exact: true })).toBeVisible();
    await expect(sheetFull.getByText('Mr. Touqeer', { exact: true })).toBeVisible();
    await expect(sheetFull.getByText(/One-Time/i)).toHaveCount(0);
    await expect(sheetFull.getByText(/Window Blinds/)).toBeVisible();
    await expect(sheetFull.getByText(/Living Room: 120 x 180 cm/)).toBeVisible();
    await expect(sheetFull.getByText(/Bedroom: 90 x 150 cm/)).toBeVisible();
    await expect(sheetFull.getByText('Payment Status: Paid')).toBeVisible();
    await expect(sheetFull.getByText('Paid in full — no balance due.')).toBeVisible();
    await expect(sheetFull.getByText(/Original contractual terms preserved below/i)).toHaveCount(0);
    await expect(sheetFull.getByText(/This invoice has been paid in full/i)).toHaveCount(0);
    await expect(sheetFull.getByText('Payments Received')).toBeVisible();
    await expect(sheetFull.getByText(/POS-9001/)).toBeVisible();
    await expect(sheetFull.getByText('Outstanding Balance Due')).toHaveCount(0);
    const zoomBtn = page.getByRole('button', { name: /Fit to Screen|100%/i });
    await expect(zoomBtn).toBeVisible();
    await zoomBtn.click();
    await expect(page.getByRole('button', { name: '100%' })).toBeVisible();
    await page.getByRole('button', { name: 'Close preview' }).click();

    // 8. Create & Issue an Invoice with Partial payment / Advance received
    await page.getByRole('button', { name: /New Invoice/i }).click();
    await page.getByPlaceholder(/Item or service description/i).first().fill('Advance Deposit Project');
    await page.getByLabel(/Unit Price/i).first().fill('1000');
    await page.getByLabel(/Partial payment \/ Advance received/i).check();
    await page.getByLabel(/Amount Received/i).fill('500');
    await page.getByLabel(/Reference \/ Transaction #/i).fill('ADV-500');
    await page.getByRole('button', { name: /Save & Issue/i }).click();

    await expect(page.getByRole('row', { name: /INV-2026-0006.*partially paid.*680\.00/i })).toBeVisible();
    await page.getByRole('button', { name: 'View A4 for INV-2026-0006' }).click();
    const sheetPartial = page.locator('#print-sheet-root');
    await expect(sheetPartial.getByText('Payment Summary')).toBeVisible();
    await expect(sheetPartial.getByText('Partially Paid', { exact: true }).first()).toBeVisible();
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

  test('verifies custom tax quick-create & persistence, optional Notes trimming, PDF download, and independent Show Country letterhead toggle', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/');
    await page.getByRole('button', { name: /Open Demo Workspace/i }).click();
    await expect(page.getByRole('heading', { name: 'Apex Trading & Supply Co.' })).toBeVisible();

    const nav = page.getByRole('navigation', { name: 'Primary navigation' });

    // 1. Verify Manage Tax Rates shortcut opens Settings -> Currency & Taxes directly
    await nav.getByRole('button', { name: 'Invoices', exact: true }).click();
    await page.getByRole('button', { name: /New Invoice/i }).click();
    await page.getByRole('button', { name: /Manage Tax Rates/i }).first().click();
    await expect(page.getByRole('heading', { name: 'Currency, Decimal Precision & Rounding' })).toBeVisible();

    // 2. Quick-create custom tax "Provincial Service Levy" (PSL-5, 5%) from Invoice editor, apply it, and save whitespace-only Notes
    await nav.getByRole('button', { name: 'Invoices', exact: true }).click();
    await page.getByRole('button', { name: /New Invoice/i }).click();
    await page.getByPlaceholder('Item or service description').first().fill('Custom Levy Service');
    await page.getByLabel(/Unit Price/i).first().fill('1000');

    // Clear default GST first so tax math isolates PSL-5 (1000 + 50 = 1050.00)
    const clearTaxesBtn = page.getByRole('button', { name: /Clear taxes/i }).first();
    if (await clearTaxesBtn.isVisible().catch(() => false)) {
      await clearTaxesBtn.click();
    }

    await page.getByRole('button', { name: /Custom Tax/i }).first().click();
    await expect(page.getByRole('heading', { name: 'Create Custom Tax Rate' })).toBeVisible();
    await page.getByLabel(/Custom Tax Name/i).fill('Provincial Service Levy');
    await page.getByLabel(/Custom Tax Code/i).fill('PSL-5');
    await page.getByLabel(/Rate %/i).fill('5');
    await page.getByRole('button', { name: 'Save Custom Tax' }).click();

    // Verify new custom tax is immediately selectable in the tax dropdown
    const taxSelect = page.getByLabel('Add tax rate to line 1');
    const pslOption = await taxSelect.locator('option', { hasText: 'PSL-5' }).getAttribute('value');
    expect(pslOption).toBeTruthy();
    await taxSelect.selectOption(pslOption!);
    await expect(page.getByText(/Provincial Service Levy \(5%/i)).toBeVisible();

    // Whitespace-only Notes should produce zero Notes section on the rendered A4 sheet
    await page.getByLabel(/^Notes$/i).fill('   \n   ');
    await page.getByRole('button', { name: /Save & Issue/i }).click();
    await expect(page.getByRole('row', { name: /INV-2026-0004.*unpaid.*1,050\.00/i })).toBeVisible();

    await page.getByRole('button', { name: 'View A4 for INV-2026-0004' }).click();
    const blankNotesSheet = page.locator('#print-sheet-root');
    await expect(blankNotesSheet.getByText('Provincial Service Levy')).toBeVisible();
    await expect(blankNotesSheet.getByText('Notes', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Close preview' }).click();

    // 3. Create an invoice WITH real Notes and verify both A4 preview and PDF download
    await page.getByRole('button', { name: /New Invoice/i }).click();
    await page.getByPlaceholder('Item or service description').first().fill('Freight Delivery Service');
    await page.getByLabel(/Unit Price/i).first().fill('500');
    await page.getByLabel(/^Notes$/i).fill('Deliver via rear loading dock');
    await page.getByRole('button', { name: /Save & Issue/i }).click();
    await expect(page.getByRole('row', { name: /INV-2026-0005/i })).toBeVisible();

    await page.getByRole('button', { name: 'View A4 for INV-2026-0005' }).click();
    const populatedNotesSheet = page.locator('#print-sheet-root');
    await expect(populatedNotesSheet.getByText('Notes', { exact: true })).toBeVisible();
    await expect(populatedNotesSheet.getByText('Deliver via rear loading dock')).toBeVisible();

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download Server PDF' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('Invoice-INV-2026-0005.pdf');

    // Verify WhatsApp share fallback downloads actual PDF & shows manual-attachment notice (no silent text-only share)
    const waDownloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'WhatsApp', exact: true }).click();
    const waDownload = await waDownloadPromise;
    expect(waDownload.suggestedFilename()).toBe('Invoice-INV-2026-0005.pdf');
    await expect(page.getByText(/attach the downloaded PDF manually/i)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open WhatsApp' })).toBeVisible();
    await page.getByRole('button', { name: 'Close preview' }).click();

    // 4. Reload and confirm custom tax PSL-5 persisted in Settings -> Currency & Taxes
    await page.reload();
    const openDemoAfterReload = page.getByRole('button', { name: /Open Demo Workspace/i });
    if (await openDemoAfterReload.isVisible({ timeout: 3_000 }).catch(() => false)) {
      await openDemoAfterReload.click();
    }
    const navReloaded = page.getByRole('navigation', { name: 'Primary navigation' });
    await navReloaded.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: 'Currency & Taxes', exact: true }).click();
    await expect(page.getByText('Provincial Service Levy')).toBeVisible();
    await expect(page.getByText('PSL-5')).toBeVisible();

    // 5. Toggle "Show Country on Company Letterhead" OFF for Invoice template only
    await navReloaded.getByRole('button', { name: 'Documents', exact: true }).click();
    await page.getByRole('button', { name: 'PDF Templates', exact: true }).click();
    const invoiceTemplateCard = page.locator('section', { hasText: 'Standard Invoice' });
    const quotationTemplateCard = page.locator('section', { hasText: 'Standard Quotation' });
    const invShowCountry = invoiceTemplateCard.getByLabel('Show Country on Company Letterhead');
    const qtShowCountry = quotationTemplateCard.getByLabel('Show Country on Company Letterhead');
    await expect(invShowCountry).toBeChecked();
    await expect(qtShowCountry).toBeChecked();
    await invShowCountry.uncheck();
    await expect(invoiceTemplateCard.getByText('Country Hidden')).toBeVisible();
    await expect(quotationTemplateCard.getByText('Country Shown')).toBeVisible();

    // Invoice A4 preview omits ", PK" while Quotation A4 preview still shows ", PK"
    await navReloaded.getByRole('button', { name: 'Invoices', exact: true }).click();
    await page.getByTitle('Preview, Print & Share').first().click();
    const invSheet = page.locator('#print-sheet-root');
    await expect(invSheet.getByText(/Karachi, 75500/)).toBeVisible();
    await expect(invSheet.getByText(/Karachi, 75500, PK/)).toHaveCount(0);
    await page.getByRole('button', { name: 'Close preview' }).click();

    await navReloaded.getByRole('button', { name: 'Quotations', exact: true }).click();
    await page.getByTitle('Preview, Print & Share').first().click();
    const qtSheet = page.locator('#print-sheet-root');
    await expect(qtSheet.getByText(/Karachi, 75500, PK/)).toBeVisible();
    await page.getByRole('button', { name: 'Close preview' }).click();

    // Business Profile retains Country (PK) untouched
    await navReloaded.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.locator('input[maxlength="2"]')).toHaveValue('PK');

    expect(pageErrors).toEqual([]);
  });
});
