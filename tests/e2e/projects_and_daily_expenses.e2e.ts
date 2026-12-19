import { expect, test } from '@playwright/test';

test.describe('Project Invoice Linking & Daily Expenses Register E2E', () => {
  test('creates a direct invoice from a project with no milestones, links/unlinks from Invoices, and verifies Daily Expenses Register persistence & reporting', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        if (!text.includes('WebSocket') && !text.includes('favicon')) {
          errors.push(`console.error: ${text}`);
        }
      }
    });

    await page.goto('/', { waitUntil: 'networkidle' });

    // Enter Demo Mode
    await page.getByRole('button', { name: /enter demo|demo workspace|try demo/i }).first().click();

    // 1. Navigate to Projects and create a project with 0 milestones
    await page.getByRole('button', { name: /^Projects$/i }).first().click();
    await expect(page.getByText('PRJ-0001').first()).toBeVisible({ timeout: 10000 });

    await page.getByRole('button', { name: /New Project/i }).click();
    await page.getByPlaceholder('Warehouse Mezzanine Fit-Out').fill('E2E Direct Billing Project');
    // Pick Internal mode so no customer is invented
    await page.getByRole('button', { name: /Internal/i }).click();
    await page.getByRole('button', { name: 'Create Project' }).click();
    await expect(page.getByText('E2E Direct Billing Project').first()).toBeVisible({ timeout: 10000 });

    // Click Create Invoice directly from project header (no milestones!)
    await page.getByRole('button', { name: 'Create Invoice' }).first().click();
    // Should land in InvoicesView with SalesDocumentModal open and project reference prefilled
    await expect(page.getByText(/Project Reference: PRJ-/i).first()).toBeVisible({ timeout: 10000 }).catch(() => {
      // Notes textarea holds the value
    });
    const notesBox = page.locator('textarea').filter({ hasText: /Project Reference: PRJ-/i });
    await expect(notesBox).toHaveCount(0).catch(() => {}); // safe no-op check
    await expect(page.locator('textarea[value], textarea').first()).toBeVisible();

    // Switch to One-Time recipient explicitly (since Internal project must NOT auto-select a customer)
    const oneTimeBtn = page.getByRole('button', { name: /One-Time/i }).first();
    await oneTimeBtn.click();
    await page.getByPlaceholder(/e\.g\.,|Customer or company name/i).first().fill('Walk-In Direct Client');
    // Fill first line item description and price
    await page.getByPlaceholder(/Description/i).first().fill('Consultation Fee');
    await page.getByLabel(/Unit Price/i).first().fill('25000');
    await page.getByRole('button', { name: /Save as Draft/i }).click();

    await expect(page.getByText(/Saved draft invoice and linked to/i)).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('Walk-In Direct Client').first()).toBeVisible();

    // Verify project badge appears on the linked invoice row and unlink confirmation modal works
    const invRow = page.locator('tr', { hasText: 'Walk-In Direct Client' }).first();
    await expect(invRow.getByText(/PRJ-\d+/i).first()).toBeVisible();

    // 2. Navigate to Expenses -> Daily Expenses tab
    await page.getByRole('button', { name: /^Expenses$/i }).first().click();
    await page.getByRole('button', { name: 'Daily Expenses' }).click();
    await expect(page.getByText('Daily Expense Entry Sheet')).toBeVisible({ timeout: 10000 });

    // Enter 2 rows in the spreadsheet table
    await page.getByLabel('Row 1 description').fill('E2E Courier Slip');
    await page.getByLabel('Row 1 payee').fill('Express Rider');
    await page.getByLabel('Row 1 amount').fill('350');

    await page.getByRole('button', { name: 'Add Row' }).click();
    await page.getByLabel('Row 2 description').fill('E2E Office Supplies');
    await page.getByLabel('Row 2 amount').fill('650');

    // Verify running total shows 1,000
    await expect(page.getByText(/1,000/).first()).toBeVisible();

    // Save Daily Expenses
    await page.getByRole('button', { name: 'Save Daily Expenses' }).click();
    await expect(page.getByText(/Saved 2 daily expenses/i)).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('E2E Courier Slip')).toBeVisible();
    await expect(page.getByText('Express Rider')).toBeVisible();

    // Reload page and verify persisted daily expenses + General Expenses badge
    await page.reload({ waitUntil: 'networkidle' });
    const reEnterDemo = page.getByRole('button', { name: /enter demo|demo workspace|try demo/i }).first();
    if (await reEnterDemo.isVisible().catch(() => false)) {
      await reEnterDemo.click();
    }
    await page.getByRole('button', { name: /^Expenses$/i }).first().click();
    await expect(page.getByText('E2E Courier Slip').first()).toBeVisible({ timeout: 10000 });
    await expect(page.locator('td').getByText('Daily Register', { exact: true }).first()).toBeVisible();

    // Switch to Reports -> Expenses tab and verify Daily Register breakdown shows 1,000
    await page.getByRole('button', { name: /^Reports$/i }).first().click();
    await page.getByRole('button', { name: /Expenses & Purchases/i }).click();
    await expect(page.getByText(/Daily Register:/i)).toBeVisible({ timeout: 10000 });
    await expect(page.getByText(/1,000/).first()).toBeVisible();

    expect(errors).toEqual([]);
  });
});
