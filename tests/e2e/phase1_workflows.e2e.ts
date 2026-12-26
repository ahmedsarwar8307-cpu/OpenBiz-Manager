import { expect, test } from '@playwright/test';

test.describe('Returns, Warehouse & Cash/Bank Workflows E2E', () => {
  test('navigates Returns & Warehouse and Cash & Bank views, records an account, and persists across reload in Demo mode', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await page.getByRole('button', { name: /Open Demo Workspace/i }).click();
    await expect(page.getByText('Receivables Due (PKR)')).toBeVisible({ timeout: 15000 });

    const nav = page.getByRole('navigation', { name: 'Primary navigation' });

    // Returns & Warehouse view loads with all 4 tabs
    await nav.getByRole('button', { name: 'Returns & Warehouse', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Returns & Warehouse' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Customer Adjustments/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /Vendor Returns/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /Warehouses & Stock/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /Dispatches & COGS/i })).toBeVisible();

    // Cash & Bank view loads with default Demo accounts and inline Add Account form
    await nav.getByRole('button', { name: 'Cash & Bank', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Cash & Bank' })).toBeVisible();
    await expect(page.getByText('Petty Cash', { exact: true })).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('Business Bank Account', { exact: true })).toBeVisible();

    // Create a new Cash & Bank account and verify reload persistence
    await page.getByPlaceholder(/Account Name/i).fill('E2E Treasury Account');
    await page.getByRole('button', { name: /Save Account/i }).click();
    await expect(page.getByText('E2E Treasury Account', { exact: true })).toBeVisible({ timeout: 10000 });

    await page.reload();
    const openDemoBtn = page.getByRole('button', { name: /Open Demo Workspace/i });
    if (await openDemoBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
      await openDemoBtn.click();
    }
    await expect(page.getByText('Receivables Due (PKR)')).toBeVisible({ timeout: 15000 });
    await nav.getByRole('button', { name: 'Cash & Bank', exact: true }).click();
    await expect(page.getByText('E2E Treasury Account', { exact: true })).toBeVisible({ timeout: 10000 });

    expect(errors).toEqual([]);
  });
});
