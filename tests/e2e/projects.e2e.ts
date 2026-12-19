import { expect, test } from '@playwright/test';

test.describe('Projects Module & Billing Milestones E2E', () => {
  test('restores Projects in Demo sidebar, creates contract + milestones, links draft invoice via Create Invoice flow, and persists on reload', async ({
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

    // Enter Demo Mode from landing page
    const demoBtn = page.getByRole('button', { name: /enter demo|demo workspace|try demo/i }).first();
    await demoBtn.click();

    // Verify Projects appears under Catalog & Operations in sidebar
    const projectsNav = page.getByRole('button', { name: /^Projects$/i }).first();
    await expect(projectsNav).toBeVisible({ timeout: 10000 });
    await projectsNav.click();

    // Seeded PRJ-0001 should load with Billing Schedule & Activity tabs
    await expect(page.getByText('PRJ-0001').first()).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: /Billing Schedule/i }).click();
    await expect(page.getByText('Hardware Supply & Delivery')).toBeVisible();

    // Create a new project with Contract Value
    await page.getByRole('button', { name: /New Project/i }).click();
    await page.getByPlaceholder('Warehouse Mezzanine Fit-Out').fill('E2E Solar Carport Install');
    const contractInput = page
      .locator('label', { hasText: /Contract \/ Agreed Value/i })
      .locator('..')
      .locator('input');
    await contractInput.fill('200000');
    await page.getByRole('button', { name: 'Create Project' }).click();

    await expect(page.getByText('E2E Solar Carport Install').first()).toBeVisible({ timeout: 10000 });

    // Open Billing Schedule tab on newly created project
    await page.getByRole('button', { name: /Billing Schedule \(0\)/i }).click();

    // Add 30% percentage milestone (60,000)
    await page.getByRole('button', { name: 'Add Milestone' }).click();
    await page.getByPlaceholder('e.g., 30% Advance Deposit').fill('30% Advance');
    await page.getByPlaceholder('30', { exact: true }).fill('30');
    await expect(page.getByText(/60,000/).first()).toBeVisible();
    await page.locator('form button[type="submit"]', { hasText: 'Add Milestone' }).click();
    await expect(page.getByText('30% Advance').first()).toBeVisible({ timeout: 10000 });

    // Click Create Invoice from milestone -> opens SalesDocumentModal with context banner
    await page.getByRole('button', { name: 'Create Invoice' }).first().click();
    await expect(page.getByText(/Linking to project milestone:/i)).toBeVisible({ timeout: 10000 });
    await expect(page.getByText(/30% Advance/i).first()).toBeVisible();

    // Fill one line item and save as draft (verify no auto-issue)
    await page.getByPlaceholder(/Description/i).first().fill('Carport Advance Deposit');
    await page.getByLabel(/Unit Price/i).first().fill('60000');
    await page.getByRole('button', { name: /Save as Draft/i }).click();
    await expect(page.getByText(/Saved draft invoice and linked to/i)).toBeVisible({ timeout: 10000 });

    // Navigate back to Projects, reload, and verify IndexedDB persistence
    await page.reload({ waitUntil: 'networkidle' });
    const demoBtn2 = page.getByRole('button', { name: /enter demo|demo workspace|try demo/i }).first();
    if (await demoBtn2.isVisible().catch(() => false)) {
      await demoBtn2.click();
    }
    await page.getByRole('button', { name: /^Projects$/i }).first().click();
    await expect(page.getByText('E2E Solar Carport Install').first()).toBeVisible({ timeout: 10000 });
    await page.getByText('E2E Solar Carport Install').first().click();
    await page.getByRole('button', { name: /Billing Schedule \(1\)/i }).click();
    await expect(page.getByText('30% Advance').first()).toBeVisible();
    await expect(page.getByText(/draft/i).first()).toBeVisible();

    // Check Activity tab renders real events
    await page.getByRole('button', { name: /Activity/i }).click();
    await expect(page.getByText(/Chronological Project Activity/i)).toBeVisible();
    await expect(page.getByText(/Milestone added: 30% Advance/i)).toBeVisible();

    expect(errors).toEqual([]);
  });
});
