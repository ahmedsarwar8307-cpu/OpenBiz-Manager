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

  test('upgrades an existing IndexedDB workspace with old-default projects (isEnabled: false, enabledAt: null, disabledAt: null) without resetting data or overriding explicit opt-outs', async ({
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
    await page.getByRole('button', { name: /enter demo|demo workspace|try demo/i }).first().click();
    await expect(page.getByRole('button', { name: /^Projects$/i }).first()).toBeVisible({ timeout: 10000 });

    // Mutate IndexedDB directly to simulate an existing workspace created under the old default:
    // - biz0 has projects = { isEnabled: false, enabledAt: null, disabledAt: null } and NO toggle_module audit log
    // - biz1 has projects = { isEnabled: false, enabledAt: ..., disabledAt: '2026-12-10T00:00:00.000Z' } (intentional user opt-out)
    const beforeState = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('openbiz_demo_db', 1);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const state = await new Promise<any>((resolve, reject) => {
        const tx = db.transaction('state', 'readonly');
        const req = tx.objectStore('state').get('current');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const biz0 = state.businesses[0];
      const biz1 = state.businesses[1];
      const invCountBefore = state.invoices.filter((i: any) => i.businessId === biz0.id).length;

      for (const m of state.modules) {
        if (m.businessId === biz0.id && m.moduleKey === 'projects') {
          m.isEnabled = false;
          m.enabledAt = null;
          m.disabledAt = null;
        }
        if (biz1 && m.businessId === biz1.id && m.moduleKey === 'projects') {
          m.isEnabled = false;
          m.enabledAt = biz1.createdAt;
          m.disabledAt = '2026-12-10T00:00:00.000Z';
        }
      }
      // Remove any toggle_module entries on biz0
      state.auditLogs = (state.auditLogs || []).filter(
        (l: any) => !(l.businessId === biz0.id && l.action === 'toggle_module'),
      );

      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('state', 'readwrite');
        tx.objectStore('state').put(state, 'current');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return { biz0Id: biz0.id, biz0Name: biz0.name, biz1Id: biz1?.id ?? null, invCountBefore };
    });

    // Reload and re-enter Demo Workspace
    await page.reload({ waitUntil: 'networkidle' });
    const demoBtn = page.getByRole('button', { name: /enter demo|demo workspace|try demo/i }).first();
    if (await demoBtn.isVisible().catch(() => false)) {
      await demoBtn.click();
    }

    // Active business (old default) MUST show Projects under Catalog & Operations
    const projectsNav = page.getByRole('button', { name: /^Projects$/i }).first();
    await expect(projectsNav).toBeVisible({ timeout: 10000 });

    // Read IndexedDB directly to confirm the migration persisted back to IDB and preserved data + opt-out
    const afterIdb = await page.evaluate(async ({ biz0Id, biz1Id }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('openbiz_demo_db', 1);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const state = await new Promise<any>((resolve, reject) => {
        const tx = db.transaction('state', 'readonly');
        const req = tx.objectStore('state').get('current');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      db.close();
      return {
        biz0Modules: state.modules.filter((m: any) => m.businessId === biz0Id),
        biz1Projects: biz1Id ? state.modules.find((m: any) => m.businessId === biz1Id && m.moduleKey === 'projects') : null,
        invCountAfter: state.invoices.filter((i: any) => i.businessId === biz0Id).length,
      };
    }, beforeState);

    const biz0Proj = afterIdb.biz0Modules.find((m: any) => m.moduleKey === 'projects');
    expect(biz0Proj?.isEnabled).toBe(true);
    expect(biz0Proj?.enabledAt).toBeTruthy();
    expect(biz0Proj?.disabledAt).toBeNull();
    // Other optional modules stay disabled
    expect(afterIdb.biz0Modules.find((m: any) => m.moduleKey === 'salespeople')?.isEnabled).toBe(false);
    expect(afterIdb.biz0Modules.find((m: any) => m.moduleKey === 'employee_rbac')?.isEnabled).toBe(false);
    // Intentional opt-out on biz1 stays disabled
    if (beforeState.biz1Id) {
      expect(afterIdb.biz1Projects?.isEnabled).toBe(false);
      expect(afterIdb.biz1Projects?.disabledAt).toBe('2026-12-10T00:00:00.000Z');
    }
    // Existing invoices preserved untouched
    expect(afterIdb.invCountAfter).toBe(beforeState.invCountBefore);

    // Click Projects, create a project, and verify Billing Schedule tab opens
    await projectsNav.click();
    await expect(page.getByRole('heading', { name: /Projects & Job Costing/i })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: /New Project/i }).click();
    await page.getByPlaceholder('Warehouse Mezzanine Fit-Out').fill('Restored Workspace Project');
    await page.getByRole('button', { name: 'Create Project' }).click();
    await expect(page.getByText('Restored Workspace Project').first()).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: /Billing Schedule/i }).click();
    await expect(page.getByRole('button', { name: 'Add Milestone' })).toBeVisible();

    expect(errors).toEqual([]);
  });
});
