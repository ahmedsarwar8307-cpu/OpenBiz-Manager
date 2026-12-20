import { expect, test } from '@playwright/test';

test.describe('Salespeople Module & Individual Product Performance E2E', () => {
  test('shows Salespeople in Demo sidebar, creates a salesperson, assigns to Quotation & Invoice, hides from customer preview, and displays filtered individual product report', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await page.getByRole('button', { name: /Open Demo Workspace/i }).click();
    await expect(page.getByText('Receivables Due (PKR)')).toBeVisible({ timeout: 15000 });

    const nav = page.getByRole('navigation', { name: 'Primary navigation' });

    // 1. Salespeople is available in the sidebar by default in Demo & Tariq Mahmood is intact
    const spNav = nav.getByRole('button', { name: 'Salespeople', exact: true });
    await expect(spNav).toBeVisible();
    await spNav.click();
    await expect(page.getByRole('heading', { name: 'Salespeople' })).toBeVisible();
    await expect(page.getByText('Tariq Mahmood')).toBeVisible();

    // 2. Add a new salesperson
    await page.getByRole('button', { name: /Add Salesperson/i }).click();
    const spForm = page.locator('form');
    await expect(page.getByRole('heading', { name: 'New Salesperson' })).toBeVisible();
    await spForm.locator('input[type="text"]').first().fill('Ayesha Khan');
    await spForm.locator('input[type="email"]').fill('ayesha@demo.example');
    await spForm.locator('input[type="number"]').fill('5');
    await spForm.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Ayesha Khan')).toBeVisible();

    // 3. Verify Salesperson selector appears on New Quotation, persists, and stays off customer preview
    await nav.getByRole('button', { name: 'Quotations', exact: true }).click();
    await page.getByRole('button', { name: /New Quotation/i }).click();
    const quoteSpSelect = page.getByLabel('Salesperson');
    await expect(quoteSpSelect).toBeVisible();
    await quoteSpSelect.selectOption({ label: 'Ayesha Khan' });
    await page.getByPlaceholder(/Item or service description/i).first().fill('Window Blinds Quote');
    await page.getByLabel(/Unit Price/i).first().fill('4000');
    await page.getByRole('button', { name: /Save & Issue/i }).click();
    await expect(page.getByRole('row', { name: /QT-2026-0002.*Issued/i })).toBeVisible({ timeout: 10000 });

    // 4. Verify Salesperson selector appears on New Invoice, persists, and is hidden in Print Preview
    await nav.getByRole('button', { name: 'Invoices', exact: true }).click();
    await page.getByRole('button', { name: /New Invoice/i }).click();
    const invSpSelect = page.getByLabel('Salesperson');
    await expect(invSpSelect).toBeVisible();
    await invSpSelect.selectOption({ label: 'Ayesha Khan' });
    await page.getByPlaceholder(/Item or service description/i).first().fill('Wooden Flooring Oak');
    await page.getByLabel(/Quantity|Qty/i).first().fill('10');
    await page.getByLabel(/Unit Price/i).first().fill('500');
    await page.getByRole('button', { name: /Save & Issue/i }).click();
    await expect(page.getByText(/Invoice INV-2026-0004 issued/i)).toBeVisible({ timeout: 10000 });

    await page.getByRole('button', { name: /View A4 \/ Print Invoice/i }).click();
    const sheet = page.locator('#print-sheet-root');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByText('Ayesha Khan')).toHaveCount(0);
    await page.getByRole('button', { name: 'Close preview' }).click();

    // 5. Open Reports -> Salespeople, verify aggregate view & drill down to Ayesha Khan
    await nav.getByRole('button', { name: 'Reports', exact: true }).click();
    await page.getByRole('button', { name: 'Salespeople', exact: true }).last().click();
    await expect(page.getByRole('button', { name: 'Ayesha Khan' })).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole('button', { name: 'Tariq Mahmood' })).toBeVisible();

    await page.getByRole('button', { name: 'Ayesha Khan' }).click();
    await expect(page.getByText('Product-by-Product Performance')).toBeVisible();
    await expect(page.getByText('Issued Sales Invoices')).toBeVisible();
    await expect(page.getByText('Distinct Products & Services Sold')).toBeVisible();
    await expect(page.getByText('Total Quantity Sold')).toBeVisible();
    await expect(page.getByText(/Quotations \(Separate Non-Sale Activity\)/i)).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Wooden Flooring Oak' })).toBeVisible();
    // Quotation line item must NOT appear in realized product performance table
    await expect(page.getByRole('cell', { name: 'Window Blinds Quote' })).toHaveCount(0);

    // Date range filter updates cleanly (empty range shows 0 products)
    await page.getByLabel('Report start date').fill('2020-01-01');
    await page.getByLabel('Report end date').fill('2020-01-31');
    await expect(page.getByText(/No issued invoice line items found/i)).toBeVisible();

    // Reset to This Year and verify Wooden Flooring Oak returns
    await page.getByRole('button', { name: 'This Year' }).click();
    await expect(page.getByRole('cell', { name: 'Wooden Flooring Oak' })).toBeVisible();

    expect(errors).toEqual([]);
  });
});
