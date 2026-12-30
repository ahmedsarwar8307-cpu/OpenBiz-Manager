import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import { demoStore } from '../src/data/demoStore';
import { hasRolePermission } from '../src/lib/rbac';
import {
  assertValidCashMovement,
  assertValidVendorReturnDecision,
  deriveCashAccountBalance,
  deriveCogsSummary,
  deriveReconciliationSummary,
  deriveWarehouseStockBalances,
} from '../src/lib/phase1Math';
import { ALL_PHASE1_BACKUP_DATASETS, PHASE1_EXTENDED_BACKUP_DATASETS } from '../src/lib/backup';
import { MODULE_DEFINITIONS, type RoleKey } from '../src/types/openbiz';

const ALL_ROLES: RoleKey[] = ['owner', 'admin', 'manager', 'accountant', 'salesperson', 'viewer'];

describe('OpenBiz Manager — Six-Phase Production Readiness Acceptance Suite', () => {
  beforeEach(() => {
    demoStore.reset();
  });

  describe('Phase 1 — Invoice Cancellation Guards & Customer Order Adjustments', () => {
    it('blocks cancelling an invoice with active customer adjustment, then allows cancelling after voiding it', () => {
      const biz = demoStore.listBusinesses()[0];
      const customer = demoStore.queryParties(biz.id, { role: 'customer' }).items[0];
      const prod = demoStore.queryProducts(biz.id, { status: 'active' }).items[0];

      const draft = demoStore.saveInvoiceDraft(biz.id, {
        partyId: customer.id,
        issueDate: '2026-12-15',
        dueDate: '2026-12-30',
        transactionCurrency: biz.defaultCurrency,
        exchangeRate: '1',
        items: [
          {
            productId: prod.id,
            itemType: prod.itemType,
            description: 'Adjustable Order Item',
            quantity: '2',
            unitPrice: '1000',
            discountType: 'none',
            discountValue: '0',
            taxType: 'exclusive',
            taxRatePercent: '0',
          },
        ],
      });
      const inv = demoStore.issueInvoice(biz.id, draft.id);

      const adj = demoStore.recordCustomerAdjustment(biz.id, {
        invoiceId: inv.id,
        adjustmentType: 'partial',
        adjustmentDate: '2026-12-16',
        adjustmentAmount: '250',
        reason: 'Damaged packaging allowance',
        clientRequestId: 'adj-idemp-1',
      });
      expect(adj.adjustmentAmount).toBe('250.00');
      expect(adj.status).toBe('recorded');

      // Idempotency retry returns the same record without creating a duplicate
      const adjRetry = demoStore.recordCustomerAdjustment(biz.id, {
        invoiceId: inv.id,
        adjustmentType: 'partial',
        adjustmentDate: '2026-12-16',
        adjustmentAmount: '250',
        reason: 'Damaged packaging allowance',
        clientRequestId: 'adj-idemp-1',
      });
      expect(adjRetry.id).toBe(adj.id);
      expect(demoStore.listCustomerAdjustments(biz.id).filter((a) => a.invoiceId === inv.id)).toHaveLength(1);

      // Cancellation must be blocked while active adjustment exists
      expect(() => demoStore.cancelInvoice(biz.id, inv.id, 'Customer changed mind')).toThrow(/adjustment/i);

      // Void adjustment then cancel succeeds
      const voided = demoStore.voidCustomerAdjustment(biz.id, adj.id, 'Reversing adjustment');
      expect(voided.status).toBe('voided');

      const cancelled = demoStore.cancelInvoice(biz.id, inv.id, 'Cancelled cleanly after void');
      expect(cancelled.status).toBe('cancelled');
    });

    it('rejects customer adjustments exceeding invoice grand total or on non-issued invoices', () => {
      const biz = demoStore.listBusinesses()[0];
      const customer = demoStore.queryParties(biz.id, { role: 'customer' }).items[0];
      const prod = demoStore.queryProducts(biz.id, { status: 'active' }).items[0];

      const draft = demoStore.saveInvoiceDraft(biz.id, {
        partyId: customer.id,
        issueDate: '2026-12-15',
        dueDate: '2026-12-30',
        transactionCurrency: biz.defaultCurrency,
        exchangeRate: '1',
        items: [
          {
            productId: prod.id,
            itemType: prod.itemType,
            description: 'Draft Item',
            quantity: '1',
            unitPrice: '500',
            discountType: 'none',
            discountValue: '0',
            taxType: 'exclusive',
            taxRatePercent: '0',
          },
        ],
      });

      expect(() =>
        demoStore.recordCustomerAdjustment(biz.id, {
          invoiceId: draft.id,
          adjustmentType: 'full_cancellation',
          adjustmentDate: '2026-12-16',
          adjustmentAmount: '100',
          reason: 'Should fail on draft',
        }),
      ).toThrow();

      const inv = demoStore.issueInvoice(biz.id, draft.id);
      expect(() =>
        demoStore.recordCustomerAdjustment(biz.id, {
          invoiceId: inv.id,
          adjustmentType: 'price_adjustment',
          adjustmentDate: '2026-12-16',
          adjustmentAmount: '999',
          reason: 'Exceeds total',
        }),
      ).toThrow();
    });
  });

  describe('Phase 2 — Warehouses, Weighted-Average Inventory, Dispatches/COGS & Strict Vendor Returns', () => {
    it('computes weighted-average inventory cost, never auto-deducts on invoice issue, tracks dispatch COGS, and blocks negative stock', () => {
      const biz = demoStore.listBusinesses()[0];
      const customer = demoStore.queryParties(biz.id, { role: 'customer' }).items[0];
      const prod = demoStore.queryProducts(biz.id, { status: 'active' }).items[0];
      const mainWh = demoStore.listWarehouses(biz.id)[0];
      expect(mainWh).toBeDefined();

      const branchWh = demoStore.upsertWarehouse(biz.id, {
        code: 'WH-BR',
        name: 'Branch Depot',
        isDefault: false,
      });

      // Receive 10 @ 100 and 10 @ 200 => weighted avg = 150, value = 3000
      const mv1 = demoStore.recordInventoryMovement(biz.id, {
        warehouseId: mainWh.id,
        productId: prod.id,
        movementType: 'opening_stock',
        quantity: '10',
        unitCostBase: '100',
        movementDate: '2026-12-01',
        notes: 'Initial batch',
      });
      demoStore.recordInventoryMovement(biz.id, {
        warehouseId: mainWh.id,
        productId: prod.id,
        movementType: 'purchase_receipt',
        quantity: '10',
        unitCostBase: '200',
        movementDate: '2026-12-02',
        notes: 'Second batch',
      });

      let bal = demoStore.getInventoryStockBalances(biz.id).rows.find(
        (b) => b.warehouseId === mainWh.id && b.productId === prod.id,
      )!;
      expect(Number(bal.quantityOnHand)).toBe(20);
      expect(Number(bal.avgUnitCostBase)).toBeCloseTo(150, 4);
      expect(bal.inventoryValueBase).toBe('3000.00');

      // Issuing an invoice MUST NOT auto-deduct inventory
      const draft = demoStore.saveInvoiceDraft(biz.id, {
        partyId: customer.id,
        issueDate: '2026-12-05',
        dueDate: '2026-12-20',
        transactionCurrency: biz.defaultCurrency,
        exchangeRate: '1',
        items: [
          {
            productId: prod.id,
            itemType: prod.itemType,
            description: prod.name,
            quantity: '6',
            unitPrice: '300',
            discountType: 'none',
            discountValue: '0',
            taxType: 'exclusive',
            taxRatePercent: '0',
          },
        ],
      });
      const inv = demoStore.issueInvoice(biz.id, draft.id);

      bal = demoStore.getInventoryStockBalances(biz.id).rows.find(
        (b) => b.warehouseId === mainWh.id && b.productId === prod.id,
      )!;
      expect(Number(bal.quantityOnHand)).toBe(20);

      // Transfer 4 units to Branch Depot (qty left = 16 @ 150)
      demoStore.transferWarehouseStock(biz.id, {
        fromWarehouseId: mainWh.id,
        toWarehouseId: branchWh.id,
        productId: prod.id,
        quantity: '4',
        transferDate: '2026-12-06',
        notes: 'Stock rebalance',
      });
      const mainAfterTransfer = demoStore.getInventoryStockBalances(biz.id).rows.find(
        (b) => b.warehouseId === mainWh.id && b.productId === prod.id,
      )!;
      const branchAfterTransfer = demoStore.getInventoryStockBalances(biz.id).rows.find(
        (b) => b.warehouseId === branchWh.id && b.productId === prod.id,
      )!;
      expect(Number(mainAfterTransfer.quantityOnHand)).toBe(16);
      expect(Number(branchAfterTransfer.quantityOnHand)).toBe(4);
      expect(Number(branchAfterTransfer.avgUnitCostBase)).toBeCloseTo(150, 4);

      // Explicit stock dispatch of 6 units => COGS = 6 * 150 = 900
      const dispatch = demoStore.createStockDispatch(biz.id, {
        invoiceId: inv.id,
        warehouseId: mainWh.id,
        dispatchDate: '2026-12-07',
        items: [{ invoiceItemId: inv.items[0].id, productId: prod.id, quantity: '6' }],
      });
      expect(Number(dispatch.items[0].cogsTotalBase)).toBe(900);
      expect(demoStore.getCogsSummary(biz.id).totalCogsBase).toBe('900.00');

      // Dispatching beyond invoice line quantity MUST be blocked
      expect(() =>
        demoStore.createStockDispatch(biz.id, {
          invoiceId: inv.id,
          warehouseId: mainWh.id,
          dispatchDate: '2026-12-08',
          items: [{ invoiceItemId: inv.items[0].id, productId: prod.id, quantity: '1' }],
        }),
      ).toThrow(/undispatched/i);

      // Reducing warehouse stock below zero MUST be blocked (10 on hand remaining)
      expect(() =>
        demoStore.recordInventoryMovement(biz.id, {
          warehouseId: mainWh.id,
          productId: prod.id,
          movementType: 'adjustment_out',
          quantity: '11',
          unitCostBase: '150',
          movementDate: '2026-12-08',
          notes: 'Should fail negative stock check',
        }),
      ).toThrow(/insufficient|negative/i);

      // Reversing dispatch restores stock & zeroes COGS
      const revDisp = demoStore.reverseStockDispatch(biz.id, dispatch.id, 'Delivery aborted');
      expect(revDisp.status).toBe('reversed');
      expect(demoStore.getCogsSummary(biz.id).totalCogsBase).toBe('0.00');

      // Reversing opening stock (10) works when 16 on hand remains (returns immutable compensating reversal row)
      const revMv = demoStore.reverseInventoryMovement(biz.id, mv1.id, 'Re-count correction');
      expect(revMv.movementType).toBe('reversal');
      expect(revMv.reversedMovementId).toBe(mv1.id);
      expect(revMv.status).toBe('posted');
      expect(demoStore.listInventoryMovements(biz.id).find((m) => m.id === mv1.id)?.status).toBe('reversed');

      // Pure math helpers
      expect(deriveWarehouseStockBalances([], [], [])).toEqual({
        rows: [],
        totalValueBase: '0.00',
        totalUnits: '0',
      });
      expect(deriveCogsSummary([])).toEqual({
        dispatchCount: 0,
        totalCogsBase: '0.00',
      });
    });

    it('strictly separates Accepted (reduces payable, NO stock) vs Refused (unchanged payable, receives stock) vendor returns', () => {
      const biz = demoStore.listBusinesses()[0];
      const bill = demoStore.queryPurchaseBills(biz.id, { status: 'issued' }).items[0];
      const billItem = bill.items[0];
      const wh = demoStore.listWarehouses(biz.id)[0];

      const beforeBal = demoStore.getPurchaseBillBalances(biz.id)[bill.id];
      const stockBefore = demoStore.getInventoryStockBalances(biz.id).rows.find(
        (b) => b.warehouseId === wh.id && b.productId === billItem.productId,
      )?.quantityOnHand ?? '0';

      // Guard helper check rejects invalid decisions
      expect(() => assertValidVendorReturnDecision('maybe')).toThrow(/Invalid vendor return decision/i);

      // Accepted return: reduces payable, zero stock added
      const accepted = demoStore.recordVendorReturn(biz.id, {
        purchaseBillId: bill.id,
        purchaseBillItemId: billItem.id,
        returnDate: '2026-12-10',
        quantity: '1',
        decision: 'accepted',
        agreedCreditAmount: '1000',
        warehouseId: null,
        reason: 'Vendor approved credit',
      });
      expect(accepted.inventoryMovementId).toBeNull();
      const afterAccepted = demoStore.getPurchaseBillBalances(biz.id)[bill.id];
      expect(Number(afterAccepted.balanceDue)).toBeCloseTo(Number(beforeBal.balanceDue) - 1000, 2);

      // Accepted return MUST reject warehouseId
      expect(() =>
        demoStore.recordVendorReturn(biz.id, {
          purchaseBillId: bill.id,
          purchaseBillItemId: billItem.id,
          returnDate: '2026-12-10',
          quantity: '1',
          decision: 'accepted',
          agreedCreditAmount: '100',
          warehouseId: wh.id,
          reason: 'Should fail',
        }),
      ).toThrow();

      // Refused return: leaves payable unchanged, receives stock into warehouse
      const refused = demoStore.recordVendorReturn(biz.id, {
        purchaseBillId: bill.id,
        purchaseBillItemId: billItem.id,
        returnDate: '2026-12-11',
        quantity: '1',
        decision: 'refused',
        agreedCreditAmount: '0',
        warehouseId: wh.id,
        reason: 'Vendor refused warranty claim',
      });
      expect(refused.inventoryMovementId).toBeTruthy();
      const afterRefused = demoStore.getPurchaseBillBalances(biz.id)[bill.id];
      expect(afterRefused.balanceDue).toBe(afterAccepted.balanceDue);

      const stockAfterRefused = demoStore.getInventoryStockBalances(biz.id).rows.find(
        (b) => b.warehouseId === wh.id && b.productId === billItem.productId,
      )!;
      expect(Number(stockAfterRefused.quantityOnHand)).toBeCloseTo(Number(stockBefore) + 1, 4);

      // Reverse accepted return restores payable
      demoStore.reverseVendorReturn(biz.id, accepted.id, 'Credit withdrawn');
      const afterRevAccepted = demoStore.getPurchaseBillBalances(biz.id)[bill.id];
      expect(afterRevAccepted.balanceDue).toBe(beforeBal.balanceDue);
    });
  });

  describe('Phase 3 — Cash & Bank Accounts, Auto-Posting, Idempotency, Transfers, Void Sync & Reconciliation', () => {
    it('supports accounts, source-linked auto-posting, void synchronization, currency checks, transfers, and reconciliation', () => {
      const biz = demoStore.listBusinesses()[0];
      const accounts = demoStore.listCashBankAccounts(biz.id);
      expect(accounts.length).toBeGreaterThanOrEqual(2);
      const bankPkr = accounts.find((a) => a.accountType === 'bank' && a.currency === biz.defaultCurrency)!;
      const cashPkr = accounts.find((a) => a.accountType === 'cash' && a.currency === biz.defaultCurrency)!;
      const bankUsd = demoStore.upsertCashBankAccount(biz.id, {
        name: 'USD Export Account',
        accountType: 'bank',
        currency: 'USD',
        openingBalance: '1000',
        openingBalanceDate: '2026-12-01',
      });

      const openingBank = Number(bankPkr.currentBalance);
      const openingCash = Number(cashPkr.currentBalance);

      // Direct validation helper
      expect(() =>
        assertValidCashMovement({
          movementType: 'deposit',
          status: 'posted',
          signedAmount: 'NaN',
        }),
      ).toThrow();

      // Same-currency internal transfer
      const transferGroupId = demoStore.transferCashBank(biz.id, {
        fromAccountId: bankPkr.id,
        toAccountId: cashPkr.id,
        amount: '5000',
        transferDate: '2026-12-12',
        description: 'Petty cash replenishment',
      });
      expect(transferGroupId).toBeTruthy();

      // Cross-currency transfer rejected
      expect(() =>
        demoStore.transferCashBank(biz.id, {
          fromAccountId: bankPkr.id,
          toAccountId: bankUsd.id,
          amount: '100',
          transferDate: '2026-12-12',
          description: 'Invalid cross-currency',
        }),
      ).toThrow(/currency/i);

      // Expense auto-posts to Cash & Bank ledger using totalAmount (subtotal + tax)
      const cat = demoStore.getWorkspaceSnapshot(biz.id).expenseCategories[0];
      const exp = demoStore.recordExpense(biz.id, {
        categoryId: cat.id,
        expenseDate: '2026-12-13',
        paymentMethod: 'bank_transfer',
        cashAccountId: bankPkr.id,
        transactionCurrency: biz.defaultCurrency,
        exchangeRate: '1',
        subtotal: '1000',
        taxAmount: '180',
        description: 'Office fiber internet',
      });

      const linkedMv = demoStore
        .listCashBankMovements(biz.id, bankPkr.id)
        .find((m) => m.sourceType === 'expense' && m.sourceId === exp.id)!;
      expect(linkedMv).toBeDefined();
      expect(linkedMv.amount).toBe('1180.00');
      expect(linkedMv.direction).toBe('out');

      // Manual void of source-linked movement MUST be blocked while expense is active
      expect(() =>
        demoStore.voidCashBankMovement(biz.id, linkedMv.id, 'Attempt manual void'),
      ).toThrow(/source/i);

      // Voiding expense automatically voids the linked cash movement
      demoStore.voidExpense(biz.id, exp.id, 'Duplicate bill');
      const voidedMv = demoStore
        .listCashBankMovements(biz.id, bankPkr.id)
        .find((m) => m.id === linkedMv.id)!;
      expect(voidedMv.status).toBe('voided');

      // Voiding one leg of a transfer voids both legs
      const transferLegsBefore = demoStore
        .listCashBankMovements(biz.id)
        .filter((m) => m.transferGroupId === transferGroupId);
      expect(transferLegsBefore).toHaveLength(2);
      demoStore.voidCashBankMovement(biz.id, transferLegsBefore[0].id, 'Entered wrong amount');
      const legsAfter = demoStore
        .listCashBankMovements(biz.id)
        .filter((m) => m.transferGroupId === transferGroupId);
      expect(legsAfter.every((l) => l.status === 'voided')).toBe(true);

      // Balances restored cleanly
      const updatedBank = demoStore.listCashBankAccounts(biz.id).find((a) => a.id === bankPkr.id)!;
      const updatedCash = demoStore.listCashBankAccounts(biz.id).find((a) => a.id === cashPkr.id)!;
      expect(Number(updatedBank.currentBalance)).toBeCloseTo(openingBank, 2);
      expect(Number(updatedCash.currentBalance)).toBeCloseTo(openingCash, 2);

      // Bank reconciliation session match & finalize
      const manualDep = demoStore.recordCashBankMovement(biz.id, {
        accountId: bankPkr.id,
        movementType: 'deposit',
        direction: 'in',
        amount: '2500',
        movementDate: '2026-12-14',
        description: 'Client bank deposit',
        idempotencyKey: 'cash-idemp-dep',
      });
      const rec = demoStore.createBankReconciliation(biz.id, {
        accountId: bankPkr.id,
        statementDate: '2026-12-14',
        statementClosingBalance: String(openingBank + 2500),
        lines: [
          {
            lineDate: '2026-12-14',
            description: 'Deposit 2500',
            signedAmount: '2500',
          },
        ],
      });
      const updatedRec = demoStore.matchStatementLine(biz.id, rec.id, rec.lines[0].id, manualDep.id);
      expect(updatedRec.lines[0].matchedMovementId).toBe(manualDep.id);
      const finalized = demoStore.finalizeBankReconciliation(biz.id, rec.id);
      expect(finalized.status).toBe('finalized');

      // Pure helper checks
      const balCalc = deriveCashAccountBalance(bankPkr, [manualDep]);
      expect(Number(balCalc.currentBalance)).toBeCloseTo(Number(bankPkr.openingBalance) + 2500, 2);
      const recCalc = deriveReconciliationSummary(bankPkr, [manualDep], {
        statementDate: '2026-12-14',
        statementClosingBalance: balCalc.currentBalance,
        lines: updatedRec.lines,
      });
      expect(recCalc.isBalanced).toBe(true);
    });
  });

  describe('Phase 4 — Demo Module Defaults, Isolation & Backup/Restore Round-Trip', () => {
    it('keeps returns_warehouse and cash_bank defaultEnabled=false in Live while enabling in Demo, and round-trips all 8 datasets', async () => {
      expect(MODULE_DEFINITIONS.find((m) => m.key === 'returns_warehouse')?.defaultEnabled).toBe(false);
      expect(MODULE_DEFINITIONS.find((m) => m.key === 'cash_bank')?.defaultEnabled).toBe(false);

      const biz = demoStore.listBusinesses()[0];
      const snap = demoStore.getWorkspaceSnapshot(biz.id);
      expect(snap.modules.find((m) => m.moduleKey === 'returns_warehouse')?.isEnabled).toBe(true);
      expect(snap.modules.find((m) => m.moduleKey === 'cash_bank')?.isEnabled).toBe(true);

      // Seed one record in Phase 1-3 tables
      const wh = demoStore.upsertWarehouse(biz.id, { code: 'BK-WH', name: 'Backup Warehouse' });
      const acc = demoStore.upsertCashBankAccount(biz.id, {
        name: 'Backup Vault',
        accountType: 'cash',
        currency: biz.defaultCurrency,
        openingBalance: '777',
        openingBalanceDate: '2026-12-01',
      });

      const bundle = await demoStore.exportBusinessBackup(biz.id);
      for (const key of PHASE1_EXTENDED_BACKUP_DATASETS) {
        expect(Array.isArray((bundle.datasets as Record<string, unknown>)[key])).toBe(true);
      }
      expect(ALL_PHASE1_BACKUP_DATASETS.length).toBeGreaterThan(PHASE1_EXTENDED_BACKUP_DATASETS.length);

      // Mutate/reset and restore
      demoStore.reset();
      await demoStore.restoreBusinessBackup(bundle);
      expect(demoStore.listWarehouses(biz.id).some((w) => w.id === wh.id)).toBe(true);
      expect(demoStore.listCashBankAccounts(biz.id).some((a) => a.id === acc.id)).toBe(true);
    });
  });

  describe('Phase 5 — RBAC Matrix & Static SQL Security Audit', () => {
    it('enforces inventory.write and cash_bank.write strictly across all 6 roles', () => {
      const expectedAllowed: RoleKey[] = ['owner', 'admin', 'manager', 'accountant'];
      for (const role of ALL_ROLES) {
        const allow = expectedAllowed.includes(role);
        expect(hasRolePermission(role, 'inventory.write', [], true)).toBe(allow);
        expect(hasRolePermission(role, 'cash_bank.write', [], true)).toBe(allow);
      }
      // When employee_rbac is disabled, non-owner/admin roles are read-only
      expect(hasRolePermission('manager', 'inventory.write', [], false)).toBe(false);
      expect(hasRolePermission('accountant', 'cash_bank.write', [], false)).toBe(false);
      expect(hasRolePermission('owner', 'inventory.write', [], false)).toBe(true);
    });

    it('passes static security invariants across the canonical production migration chain', () => {
      const migDir = path.resolve(process.cwd(), 'supabase/migrations');
      const mGrant = fs.readFileSync(path.join(migDir, '20261223142616_grant_authenticated_table_access.sql'), 'utf8');
      const m19 = fs.readFileSync(path.join(migDir, '20261224144252_019_cash_bank_ledger.sql'), 'utf8');
      const m20 = fs.readFileSync(path.join(migDir, '20261224144300_020_returns_warehouse_cash_bank_integration.sql'), 'utf8');
      const m004 = fs.readFileSync(path.join(migDir, '20261226000400_prod_019_020_compatibility_and_remediation.sql'), 'utf8');
      const m005 = fs.readFileSync(path.join(migDir, '20261227000100_restore_rls_auto_enable_event_trigger.sql'), 'utf8');
      const mPolicy = fs.readFileSync(path.join(migDir, '20261227000200_fix_businesses_select_policy.sql'), 'utf8');
      const mStorage = fs.readFileSync(path.join(migDir, '20261227000300_restore_tenant_storage_policies.sql'), 'utf8');
      const mRls = fs.readFileSync(path.join(migDir, '20261227000400_optimize_rls_auth_initplans.sql'), 'utf8');
      const allSql = `${mGrant}\n${m19}\n${m20}\n${m004}\n${m005}\n${mPolicy}\n${mStorage}\n${mRls}`;

      // Canonical 019/020 schema is used; no parallel table families.
      expect(m19).toContain('cash_bank_accounts');
      expect(m19).toContain('cash_bank_movements');
      expect(m20).toContain('vendor_return_cases');
      expect(m20).toContain('inventory_movements');
      expect(allSql).not.toMatch(/CREATE TABLE[^;]*\b(vendor_returns|bank_reconciliation_sessions|bank_statement_lines)\b/i);

      // 00400 carries the production-specific corrections.
      expect(m004).toContain('pg_catalog.btrim');
      expect(m004).not.toMatch(/pg_catalog\.trim\s*\(/);
      expect(m004).toContain('rpc_cancel_invoice');
      expect(m004).toContain('credit_note_id');
      expect(m004).toContain('total_amount');
      expect(m004).toContain('security_invoker = true');
      expect(mGrant).toContain('GRANT SELECT, INSERT, UPDATE, DELETE');
      expect(mGrant).toContain('GRANT SELECT ON TABLE public.currencies TO authenticated');
      expect(mGrant).toContain('REVOKE INSERT, UPDATE, DELETE ON TABLE public.currencies');
      expect(m005).toContain('CREATE OR REPLACE FUNCTION public.rls_auto_enable()');
      expect(m005).toContain("SET search_path TO 'pg_catalog'");
      expect(m005).toContain('CREATE EVENT TRIGGER ensure_rls');
      expect(m005).toContain('REVOKE ALL ON FUNCTION public.rls_auto_enable()');
      expect(mPolicy).toContain('public.auth_has_business_access(id)');
      expect(mPolicy).not.toContain('created_by');
      expect(mStorage).toContain('CREATE POLICY tenant_storage_select ON storage.objects');
      expect(mStorage).toContain('CREATE POLICY tenant_storage_insert ON storage.objects');
      expect(mStorage).toContain('CREATE POLICY tenant_storage_update ON storage.objects');
      expect(mStorage).toContain('CREATE POLICY tenant_storage_delete ON storage.objects');
      expect(mStorage).toContain('REVOKE INSERT, UPDATE, DELETE ON TABLE');
      expect(mRls).toContain('(SELECT auth.uid())');
      expect(mRls).toContain('(SELECT auth.jwt())');

      // Financial and SECURITY DEFINER invariants across the canonical chain.
      expect(allSql).not.toMatch(/\b(FLOAT|REAL|DOUBLE PRECISION)\b/i);
      const secDefCount = (allSql.match(/SECURITY DEFINER/gi) || []).length;
      const searchPathCount = (allSql.match(/SET search_path = ''|SET search_path TO 'pg_catalog'/gi) || []).length;
      expect(secDefCount).toBeGreaterThanOrEqual(15);
      expect(searchPathCount).toBeGreaterThanOrEqual(secDefCount);
      expect(allSql).toContain('REVOKE ALL ON FUNCTION');
      expect(allSql).toContain('GRANT EXECUTE ON FUNCTION');

      // Canonical migration 019 explicitly protects its two account/ledger tables.
      expect(m19).toContain('ALTER TABLE public.cash_bank_accounts FORCE ROW LEVEL SECURITY');
      expect(m19).toContain('ALTER TABLE public.cash_bank_movements FORCE ROW LEVEL SECURITY');

      // Migrations 020 and 00400 apply FORCE RLS through controlled identifier loops.
      const phase2Tables = [
        'warehouses',
        'inventory_movements',
        'customer_order_adjustments',
        'vendor_return_cases',
        'cash_bank_source_links',
        'cash_bank_reconciliations',
        'cash_bank_reconciliation_items',
      ];
      for (const table of phase2Tables) expect(m20).toContain(`'${table}'`);
      expect(m20).toContain("EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',t)");

      for (const table of ['stock_dispatches', 'stock_dispatch_items']) expect(m004).toContain(`'${table}'`);
      expect(m004).toContain("EXECUTE pg_catalog.format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t)");
    });
  });
});
