import { beforeEach, describe, expect, it } from 'vitest';
import { demoStore } from '../src/data/demoStore';

describe('Cash & Bank Demo repository integration', () => {
  beforeEach(() => { demoStore.reset(); });

  it('starts with business-isolated sample accounts and currency-specific balances', () => {
    const [business, otherBusiness] = demoStore.listBusinesses();
    const accounts = demoStore.listCashBankAccounts(business.id);
    expect(accounts.length).toBeGreaterThan(0);
    expect(accounts.every((account) => account.businessId === business.id)).toBe(true);
    expect(demoStore.listCashBankAccounts(otherBusiness.id).every((account) => account.businessId === otherBusiness.id)).toBe(true);
    expect(accounts.some((account) => account.currency === 'PKR')).toBe(true);
  });

  it('creates an account and records a movement without crossing business boundaries', () => {
    const [business, otherBusiness] = demoStore.listBusinesses();
    const account = demoStore.createCashBankAccount(business.id, {
      name: 'Petty Cash', accountType: 'cash', currency: 'PKR', openingBalance: '5000',
    });
    expect(account.businessId).toBe(business.id);
    const movement = demoStore.recordCashBankMovement(business.id, {
      accountId: account.id, movementType: 'deposit', movementDate: '2026-12-24',
      amount: '1200', description: 'Cash top-up', clientRequestId: 'cash-req-1',
    });
    expect(movement.currency).toBe('PKR');
    expect(demoStore.recordCashBankMovement(business.id, {
      accountId: account.id, movementType: 'deposit', movementDate: '2026-12-24',
      amount: '1200', description: 'Cash top-up', clientRequestId: 'cash-req-1',
    }).id).toBe(movement.id);
    expect(demoStore.queryCashBankMovements(otherBusiness.id).items).toHaveLength(0);
    expect(() => demoStore.recordCashBankMovement(otherBusiness.id, {
      accountId: account.id, movementType: 'deposit', movementDate: '2026-12-24',
      amount: '1', description: 'Cross-tenant attempt',
    })).toThrow(/not found/i);
  });

  it('rejects unsupported currencies and invalid calendar dates in Demo mode', () => {
    const business = demoStore.listBusinesses()[0];
    expect(() => demoStore.createCashBankAccount(business.id, {
      name: 'Invalid Currency', accountType: 'cash', currency: 'ZZZ', openingBalance: '0',
    })).toThrow(/supported currency/i);
    const account = demoStore.listCashBankAccounts(business.id)[0];
    expect(() => demoStore.recordCashBankMovement(business.id, {
      accountId: account.id, movementType: 'deposit', movementDate: '2026-02-30',
      amount: '10', description: 'Invalid date',
    })).toThrow(/valid YYYY-MM-DD/i);
    expect(() => demoStore.transferCashBank(business.id, {
      fromAccountId: account.id, toAccountId: account.id, transferDate: 'not-a-date',
      amount: '10', description: 'Invalid transfer date',
    })).toThrow(/valid YYYY-MM-DD/i);
  });

  it('posts a transfer as equal and opposite linked entries and retries idempotently', () => {
    const business = demoStore.listBusinesses()[0];
    const [from, to] = demoStore.listCashBankAccounts(business.id);
    const input = {
      fromAccountId: from.id, toAccountId: to.id, transferDate: '2026-12-24',
      amount: '7500', description: 'Cash deposit to bank', clientRequestId: 'transfer-req-1',
    };
    const first = demoStore.transferCashBank(business.id, input);
    const retry = demoStore.transferCashBank(business.id, input);
    expect(first).toHaveLength(2);
    expect(retry.map((row) => row.id).sort()).toEqual(first.map((row) => row.id).sort());
    expect(first.map((row) => row.movementType).sort()).toEqual(['transfer_in', 'transfer_out']);
    expect(first[0].transferGroupId).toBe(first[1].transferGroupId);
    expect(first[0].amount).toBe(first[1].amount);
  });

  it('voids both sides of a transfer together and requires a reason', () => {
    const business = demoStore.listBusinesses()[0];
    const [from, to] = demoStore.listCashBankAccounts(business.id);
    const [out] = demoStore.transferCashBank(business.id, {
      fromAccountId: from.id, toAccountId: to.id, transferDate: '2026-12-24',
      amount: '100', description: 'Test transfer',
    });
    expect(() => demoStore.voidCashBankMovement(business.id, out.id, '  ')).toThrow(/required/i);
    const voided = demoStore.voidCashBankMovement(business.id, out.id, 'Entered in error');
    expect(voided).toHaveLength(2);
    expect(voided.every((row) => row.status === 'voided')).toBe(true);
  });

  it('exports the new ledgers in Demo backups', async () => {
    const business = demoStore.listBusinesses()[0];
    const account = demoStore.listCashBankAccounts(business.id)[0];
    demoStore.recordCashBankMovement(business.id, {
      accountId: account.id, movementType: 'deposit', movementDate: '2026-12-24',
      amount: '345', description: 'Backup test movement',
    });
    const otherBusinessId = demoStore.listBusinesses()[1].id;
    const otherBusinessAccountsBefore = demoStore.listCashBankAccounts(otherBusinessId).map((row) => row.id);
    const bundle = await demoStore.exportBusinessBackup(business.id);
    expect(bundle.datasets.cashBankAccounts).toHaveLength(demoStore.listCashBankAccounts(business.id).length);
    expect(bundle.datasets.cashBankMovements).toHaveLength(1);
    expect(bundle.metadata?.schemaVersion).toBe('019_cash_bank_ledger');
    expect(bundle.metadata?.migrationCount).toBe(19);

    await demoStore.restoreBusinessBackup(bundle);
    expect(demoStore.queryCashBankMovements(business.id).items).toHaveLength(1);
    expect(demoStore.listCashBankAccounts(otherBusinessId).map((row) => row.id)).toEqual(otherBusinessAccountsBefore);
  });
});
