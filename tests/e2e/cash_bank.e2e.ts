import { expect, test } from '@playwright/test';

test('Cash & Bank UI creates accounts, posts movements, transfers and voids both transfer sides', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.goto('/');
  await page.getByRole('button', { name: /Open Demo Workspace/i }).click();
  await expect(page.getByRole('heading', { name: 'Apex Trading & Supply Co.' })).toBeVisible();

  const nav = page.getByRole('navigation', { name: 'Primary navigation' });
  await nav.getByRole('button', { name: 'Cash & Bank', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Cash & Bank' })).toBeVisible();
  await expect(page.getByText('Cash on Hand', { exact: true }).first()).toBeVisible();

  await page.getByRole('button', { name: 'New account' }).click();
  await page.getByLabel('Account name').fill('Playwright Petty Cash');
  await page.getByLabel('Account type').selectOption('cash');
  await page.getByLabel('Currency').selectOption('PKR');
  await page.getByLabel('Opening balance').fill('5000');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText('Playwright Petty Cash', { exact: true }).first()).toBeVisible();

  await page.getByRole('button', { name: 'Record movement' }).click();
  await page.getByLabel('Account', { exact: true }).selectOption({ label: 'Playwright Petty Cash · PKR' });
  await page.getByLabel('Movement type').selectOption('deposit');
  await page.getByLabel('Amount', { exact: true }).fill('1500');
  await page.getByLabel('Description', { exact: true }).fill('Opening petty cash top-up');
  await page.getByRole('button', { name: 'Save movement' }).click();
  await expect(page.getByText('Movement recorded.')).toBeVisible();
  await expect(page.getByText(/6,500\.00/)).toBeVisible();

  await page.getByRole('button', { name: 'Transfer', exact: true }).click();
  await page.getByLabel('From', { exact: true }).selectOption({ label: 'Playwright Petty Cash · PKR' });
  await page.getByLabel('To', { exact: true }).selectOption({ label: 'Main Bank Account · PKR' });
  await page.getByLabel('Amount', { exact: true }).fill('500');
  await page.getByLabel('Description', { exact: true }).fill('Petty cash bank transfer');
  await page.getByRole('button', { name: 'Transfer funds' }).click();
  await expect(page.getByText('Transfer recorded as two linked movements.')).toBeVisible();
  await expect(page.getByText('Transfer sent')).toBeVisible();
  await expect(page.getByText('Transfer received')).toBeVisible();

  const transferRow = page.getByRole('row', { name: /Transfer sent.*Petty cash bank transfer/i }).first();
  await transferRow.getByRole('button', { name: 'Void' }).click();
  await page.getByLabel('Reason (required)').fill('Duplicate transfer entry');
  await page.getByRole('button', { name: 'Confirm void' }).click();
  await expect(page.getByText('Both sides of the transfer were voided.')).toBeVisible();
  await expect(page.getByText('voided').first()).toBeVisible();

  expect(pageErrors).toEqual([]);
});
