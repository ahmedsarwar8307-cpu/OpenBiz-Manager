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

    // Create a new project with Contract Value — verify Saved Customer defaults to explicit "Choose customer..."
    await page.getByRole('button', { name: /New Project/i }).click();
    await expect(page.getByRole('button', { name: 'Choose customer...' })).toBeVisible();
    await page.getByPlaceholder('Warehouse Mezzanine Fit-Out').fill('E2E Solar Carport Install');
    // Pick the first saved customer explicitly
    await page.getByRole('button', { name: 'Choose customer...' }).click();
    await page.getByPlaceholder('Search saved customers by name, email, or phone...').fill('');
    const firstCustOption = page.locator('div.max-h-56 button').first();
    await expect(firstCustOption).toBeVisible({ timeout: 10000 });
    await firstCustOption.click();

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

    // Click Create Invoice from the milestone card (after the project header's direct Create Invoice button)
    await page.getByRole('button', { name: 'Create Invoice' }).nth(1).click();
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

  test('supports one-time customer project, invoice prefill & snapshot immutability, and internal project without auto-selecting a customer', async ({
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
    await page.getByRole('button', { name: /^Projects$/i }).first().click();
    await expect(page.getByRole('heading', { name: /Projects & Job Costing/i })).toBeVisible({ timeout: 10000 });

    // Create a One-Time Customer project
    await page.getByRole('button', { name: /New Project/i }).click();
    await page.getByPlaceholder('Warehouse Mezzanine Fit-Out').fill('E2E One-Time Expo Booth');
    await page.getByRole('button', { name: 'One-Time Customer' }).click();
    await page.getByPlaceholder('e.g., Horizon Event Planners').fill('Apex Pop-Up Studio');
    await page.getByPlaceholder('Registered or company name').fill('Apex Studio Pvt Ltd');
    await page.getByPlaceholder('+1 555 0100').fill('+1 555 0188');
    await page.getByPlaceholder('contact@example.com').fill('ap@apexpopup.example');
    await page.getByPlaceholder('VAT / NTN / EIN (optional)').fill('TX-4455');
    await page.getByPlaceholder('Street, city, postal code').fill('120 Exhibition Way');
    const contractInput = page
      .locator('label', { hasText: /Contract \/ Agreed Value/i })
      .locator('..')
      .locator('input');
    await contractInput.fill('80000');
    await page.getByRole('button', { name: 'Create Project' }).click();
    await expect(page.getByText('Apex Pop-Up Studio (One-time)').first()).toBeVisible({ timeout: 10000 });

    // Reload and verify one-time customer persists on the project
    await page.reload({ waitUntil: 'networkidle' });
    const demoBtnReload = page.getByRole('button', { name: /enter demo|demo workspace|try demo/i }).first();
    if (await demoBtnReload.isVisible().catch(() => false)) {
      await demoBtnReload.click();
    }
    await page.getByRole('button', { name: /^Projects$/i }).first().click();
    await expect(page.getByText('E2E One-Time Expo Booth').first()).toBeVisible({ timeout: 10000 });
    await page.getByText('E2E One-Time Expo Booth').first().click();

    // Add a milestone and click Create Invoice -> verify all 6 one-time fields prepopulate
    await page.getByRole('button', { name: /Billing Schedule \(0\)/i }).click();
    await page.getByRole('button', { name: 'Add Milestone' }).click();
    await page.getByPlaceholder('e.g., 30% Advance Deposit').fill('Booth Deposit');
    await page.getByPlaceholder('30', { exact: true }).fill('50');
    await page.locator('form button[type="submit"]', { hasText: 'Add Milestone' }).click();
    await expect(page.getByText('Booth Deposit').first()).toBeVisible({ timeout: 10000 });

    await page.getByRole('button', { name: 'Create Invoice' }).first().click();
    await expect(page.getByText(/Linking to project milestone:/i)).toBeVisible({ timeout: 10000 });
    await expect(page.locator('input[value="Apex Pop-Up Studio"]')).toBeVisible();
    await expect(page.locator('input[value="Apex Studio Pvt Ltd"]')).toBeVisible();
    await expect(page.locator('input[value="+1 555 0188"]')).toBeVisible();
    await expect(page.locator('input[value="ap@apexpopup.example"]')).toBeVisible();
    await expect(page.locator('input[value="TX-4455"]')).toBeVisible();
    await expect(page.locator('input[value="120 Exhibition Way"]')).toBeVisible();

    // Issue the invoice so its snapshot is locked
    await page.getByPlaceholder(/Description/i).first().fill('Expo Booth Deposit');
    await page.getByLabel(/Unit Price/i).first().fill('40000');
    await page.getByRole('button', { name: /Save & Issue/i }).click();
    await expect(page.getByText(/Invoice issued and linked to/i)).toBeVisible({ timeout: 10000 });

    // Edit project one-time contact details and verify issued invoice snapshot stays unchanged
    await page.getByRole('button', { name: /^Projects$/i }).first().click();
    await page.getByText('E2E One-Time Expo Booth').first().click();
    await page.getByRole('button', { name: /Edit Project/i }).click();
    await page.getByPlaceholder('e.g., Horizon Event Planners').fill('Apex Pop-Up Renamed');
    await page.getByPlaceholder('contact@example.com').fill('new@apexpopup.example');
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect(page.getByText('Apex Pop-Up Renamed (One-time)').first()).toBeVisible({ timeout: 10000 });

    // Confirm Customers directory does NOT contain either one-time name
    await page.getByRole('button', { name: /^Customers$/i }).first().click();
    await expect(page.getByText('Apex Pop-Up Studio')).toHaveCount(0);
    await expect(page.getByText('Apex Pop-Up Renamed')).toHaveCount(0);

    // Confirm issued invoice still shows original snapshot ("Apex Pop-Up Studio")
    await page.getByRole('button', { name: /^Invoices$/i }).first().click();
    await expect(page.getByText('Apex Pop-Up Studio').first()).toBeVisible({ timeout: 10000 });

    // Create Internal Project and verify Create Invoice does NOT auto-select a saved customer
    await page.getByRole('button', { name: /^Projects$/i }).first().click();
    await page.getByRole('button', { name: /New Project/i }).click();
    await page.getByPlaceholder('Warehouse Mezzanine Fit-Out').fill('E2E Internal R&D Upgrade');
    await page.getByRole('button', { name: 'Internal Project' }).click();
    await page.getByRole('button', { name: 'Create Project' }).click();
    await expect(page.getByText('Internal Project').first()).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: /Billing Schedule \(0\)/i }).click();
    await page.getByRole('button', { name: 'Add Milestone' }).click();
    await page.getByPlaceholder('e.g., 30% Advance Deposit').fill('Internal Recharge');
    await page.locator('label', { hasText: 'Amount Type' }).locator('..').locator('select').selectOption('fixed');
    await page.getByPlaceholder('50000').fill('10000');
    await page.locator('form button[type="submit"]', { hasText: 'Add Milestone' }).click();
    await page.getByRole('button', { name: 'Create Invoice' }).first().click();
    await expect(page.getByText(/Linking to project milestone:/i)).toBeVisible({ timeout: 10000 });
    await expect(page.locator('select').filter({ hasText: /Select customer|Choose customer/i }).first()).toHaveValue('');

    expect(errors).toEqual([]);
  });

  test('upgrades an existing IndexedDB workspace with old-default projects (isEnabled: false, enabledAt: null, disabledAt: null) without resetting data or overriding explicit opt-outs', async ({
    page,
  }) => {
    interface StoredModule {
      businessId: string;
      moduleKey: string;
      isEnabled: boolean;
      enabledAt: string | null;
      disabledAt: string | null;
    }
    interface StoredState {
      businesses: Array<{ id: string; name: string; createdAt: string }>;
      invoices: Array<{ businessId: string }>;
      modules: StoredModule[];
      auditLogs?: Array<{ businessId: string; action: string }>;
    }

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
      const state = await new Promise<StoredState>((resolve, reject) => {
        const tx = db.transaction('state', 'readonly');
        const req = tx.objectStore('state').get('current');
        req.onsuccess = () => resolve(req.result as StoredState);
        req.onerror = () => reject(req.error);
      });
      const biz0 = state.businesses[0];
      const biz1 = state.businesses[1];
      const invCountBefore = state.invoices.filter((i) => i.businessId === biz0.id).length;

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
        (l) => !(l.businessId === biz0.id && l.action === 'toggle_module'),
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
      const state = await new Promise<StoredState>((resolve, reject) => {
        const tx = db.transaction('state', 'readonly');
        const req = tx.objectStore('state').get('current');
        req.onsuccess = () => resolve(req.result as StoredState);
        req.onerror = () => reject(req.error);
      });
      db.close();
      return {
        biz0Modules: state.modules.filter((m) => m.businessId === biz0Id),
        biz1Projects: biz1Id ? state.modules.find((m) => m.businessId === biz1Id && m.moduleKey === 'projects') : null,
        invCountAfter: state.invoices.filter((i) => i.businessId === biz0Id).length,
      };
    }, beforeState);

    const biz0Proj = afterIdb.biz0Modules.find((m) => m.moduleKey === 'projects');
    expect(biz0Proj?.isEnabled).toBe(true);
    expect(biz0Proj?.enabledAt).toBeTruthy();
    expect(biz0Proj?.disabledAt).toBeNull();
    // Salespeople untouched old-default upgrades in Demo; other optional modules stay disabled
    expect(afterIdb.biz0Modules.find((m) => m.moduleKey === 'salespeople')?.isEnabled).toBe(true);
    expect(afterIdb.biz0Modules.find((m) => m.moduleKey === 'employee_rbac')?.isEnabled).toBe(false);
    // Intentional opt-out on biz1 stays disabled
    if (beforeState.biz1Id) {
      expect(afterIdb.biz1Projects?.isEnabled).toBe(false);
      expect(afterIdb.biz1Projects?.disabledAt).toBe('2026-12-10T00:00:00.000Z');
    }
    // Existing invoices preserved untouched
    expect(afterIdb.invCountAfter).toBe(beforeState.invCountBefore);

    // Click Projects, create an Internal Project, and verify Billing Schedule tab opens
    await projectsNav.click();
    await expect(page.getByRole('heading', { name: /Projects & Job Costing/i })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: /New Project/i }).click();
    await page.getByPlaceholder('Warehouse Mezzanine Fit-Out').fill('Restored Workspace Project');
    await page.getByRole('button', { name: 'Internal Project' }).click();
    await page.getByRole('button', { name: 'Create Project' }).click();
    await expect(page.getByText('Restored Workspace Project').first()).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: /Billing Schedule/i }).click();
    await expect(page.getByRole('button', { name: 'Add Milestone' })).toBeVisible();

    expect(errors).toEqual([]);
  });
});

