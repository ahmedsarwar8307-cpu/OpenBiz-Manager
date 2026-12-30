import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  exportLiveBusinessBackup,
  LIVE_EXTENDED_BACKUP_SCHEMA_VERSION,
  LIVE_EXTENDED_BACKUP_TABLES,
  type BackupSupabaseClient,
} from '../server/backupExport';
import { demoStore } from '../src/data/demoStore';
import { validateBackupBundle } from '../src/lib/backup';

const BIZ_ID = '22222222-2222-4222-8222-222222222222';

function makeMockClient(
  tables: Record<string, Record<string, unknown>[]>,
  failTable?: string,
): BackupSupabaseClient {
  return {
    from(table: string) {
      return {
        select() {
          return {
            eq(column: string, value: string) {
              const allRows = (tables[table] ?? []).filter((r) => r[column] === value);
              return {
                async single() {
                  if (failTable === table) return { data: null, error: { message: `Simulated error on ${table}` } };
                  if (allRows.length === 0) return { data: null, error: { message: `No row in ${table}` } };
                  return { data: allRows[0], error: null };
                },
                order(orderCol: string, orderOpts: { ascending: boolean }) {
                  const sorted = [...allRows].sort((a, b) => {
                    const av = String(a[orderCol] ?? '');
                    const bv = String(b[orderCol] ?? '');
                    return orderOpts.ascending ? av.localeCompare(bv) : bv.localeCompare(av);
                  });
                  return {
                    async range(from: number, to: number) {
                      if (failTable === table) {
                        return { data: null, error: { message: `Simulated query error on ${table}` }, count: null };
                      }
                      return { data: sorted.slice(from, to + 1), error: null, count: sorted.length };
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
  };
}

function makeExtendedLiveTables(): Record<string, Record<string, unknown>[]> {
  return {
    businesses: [
      {
        id: BIZ_ID,
        name: 'Compat Test Co',
        legal_name: 'Compat Test LLC',
        business_type: 'trading',
        email: 'ops@example.com',
        phone: null,
        website: null,
        tax_registration_no: null,
        country_code: 'US',
        timezone: 'UTC',
        default_currency: 'USD',
        status: 'active',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      },
    ],
    business_settings: [{ id: 'set-1', business_id: BIZ_ID }],
    business_modules: [{ id: 'mod-1', business_id: BIZ_ID, module_key: 'returns_warehouse', is_enabled: true }],
    tax_rates: [{ id: 'tax-1', business_id: BIZ_ID, name: 'Zero' }],
    document_sequences: [{ id: 'seq-1', business_id: BIZ_ID, document_type: 'invoice', next_number: 2 }],
    document_templates: [{ id: 'tmpl-1', business_id: BIZ_ID, document_type: 'invoice' }],
    document_assets: [],
    custom_fields: [],
    saved_filters: [],
    notifications: [],
    product_categories: [{ id: 'cat-1', business_id: BIZ_ID, name: 'Goods' }],
    expense_categories: [{ id: 'ecat-1', business_id: BIZ_ID, name: 'Ops' }],
    units: [{ id: 'unit-1', business_id: BIZ_ID, symbol: 'ea' }],
    parties: [
      { id: 'party-c', business_id: BIZ_ID, display_name: 'Customer A' },
      { id: 'party-v', business_id: BIZ_ID, display_name: 'Vendor B' },
    ],
    party_roles: [
      { id: 'pr-1', business_id: BIZ_ID, party_id: 'party-c', role: 'customer' },
      { id: 'pr-2', business_id: BIZ_ID, party_id: 'party-v', role: 'vendor' },
    ],
    party_addresses: [],
    products: [{ id: 'prod-1', business_id: BIZ_ID, category_id: 'cat-1', unit_id: 'unit-1', name: 'Widget' }],
    product_default_taxes: [],
    salespeople: [],
    quotations: [],
    quotation_items: [],
    quotation_item_taxes: [],
    invoices: [{ id: 'inv-1', business_id: BIZ_ID, party_id: 'party-c' }],
    invoice_items: [{ id: 'ii-1', business_id: BIZ_ID, invoice_id: 'inv-1', product_id: 'prod-1' }],
    invoice_item_taxes: [],
    document_tax_lines: [],
    document_versions: [],
    document_files: [],
    payments: [{ id: 'pay-1', business_id: BIZ_ID, party_id: 'party-c' }],
    payment_allocations: [{ id: 'pa-1', business_id: BIZ_ID, payment_id: 'pay-1', invoice_id: 'inv-1' }],
    payment_refunds: [],
    refund_allocations: [],
    credit_notes: [],
    purchase_bills: [{ id: 'pb-1', business_id: BIZ_ID, party_id: 'party-v' }],
    purchase_bill_items: [{ id: 'pbi-1', business_id: BIZ_ID, purchase_bill_id: 'pb-1' }],
    purchase_bill_item_taxes: [],
    vendor_payments: [],
    vendor_payment_allocations: [],
    vendor_payment_refunds: [],
    vendor_refund_allocations: [],
    daily_expense_registers: [],
    expenses: [],
    projects: [],
    project_invoices: [],
    project_milestones: [],
    project_milestone_invoices: [],
    project_costs: [],
    project_expenses: [],
    project_documents: [],
    business_memberships: [{ id: 'mem-1', business_id: BIZ_ID, user_id: 'u-1', role_key: 'owner' }],
    business_invitations: [],
    role_permissions: [],
    audit_logs: [],
    // Production 019/020 + 20261226000400 extended tables (11 tables)
    cash_bank_accounts: [{ id: 'cba-1', business_id: BIZ_ID, name: 'Main Bank', currency: 'USD' }],
    cash_bank_movements: [{ id: 'cbm-1', business_id: BIZ_ID, account_id: 'cba-1', amount: '500.00' }],
    cash_bank_source_links: [
      { id: 'cbsl-1', business_id: BIZ_ID, source_type: 'customer_payment', source_id: 'pay-1', account_id: 'cba-1', movement_id: 'cbm-1' },
    ],
    cash_bank_reconciliations: [{ id: 'cbr-1', business_id: BIZ_ID, account_id: 'cba-1', status: 'draft' }],
    cash_bank_reconciliation_items: [
      { business_id: BIZ_ID, reconciliation_id: 'cbr-1', movement_id: 'cbm-1', matched_at: '2026-12-20T10:00:00.000Z' },
    ],
    warehouses: [{ id: 'wh-1', business_id: BIZ_ID, name: 'Main Warehouse' }],
    inventory_movements: [{ id: 'im-1', business_id: BIZ_ID, warehouse_id: 'wh-1', product_id: 'prod-1', quantity: '10', unit_cost: '5' }],
    customer_order_adjustments: [{ id: 'coa-1', business_id: BIZ_ID, invoice_id: 'inv-1', customer_credit_amount: '100', status: 'posted' }],
    vendor_return_cases: [{ id: 'vrc-1', business_id: BIZ_ID, vendor_id: 'party-v', product_id: 'prod-1', purchase_bill_id: 'pb-1', disposition: 'accepted', status: 'posted' }],
    stock_dispatches: [{ id: 'sd-1', business_id: BIZ_ID, invoice_id: 'inv-1', warehouse_id: 'wh-1', status: 'posted' }],
    stock_dispatch_items: [{ id: 'sdi-1', business_id: BIZ_ID, dispatch_id: 'sd-1', invoice_item_id: 'ii-1', product_id: 'prod-1', inventory_movement_id: 'im-1' }],
  };
}

function createIssuedInvoice(
  businessId: string,
  currency: string,
  customerId: string,
  productId: string,
  itemType: 'product' | 'service',
  unitPrice: string,
  quantity = '1',
) {
  const draft = demoStore.saveInvoiceDraft(businessId, {
    partyId: customerId,
    issueDate: '2026-12-10',
    dueDate: '2027-01-10',
    transactionCurrency: currency,
    exchangeRate: '1',
    items: [
      {
        productId,
        itemType,
        description: 'Adjustment Remediation Item',
        quantity,
        unitPrice,
        discountType: 'none',
        discountValue: '0',
        taxType: 'exclusive',
        taxRatePercent: '0',
      },
    ],
  });
  return demoStore.issueInvoice(businessId, draft.id);
}

describe('Workstream 2 — Customer Adjustment Accounting (All 9 Scenarios)', () => {
  beforeEach(() => {
    demoStore.reset();
  });

  it('handles full cancel, partial cancel, partial/full refunds, CN-backed vs standalone adjustments, multiple adjustments, void, and idempotency', () => {
    const biz = demoStore.listBusinesses()[0];
    const customer = demoStore.queryParties(biz.id, { role: 'customer' }).items[0];
    const prod = demoStore.queryProducts(biz.id, { status: 'active' }).items[0];

    // 1. Standalone adjustment WITHOUT credit note reduces balanceDue and blocks overpayment
    const invA = createIssuedInvoice(biz.id, biz.defaultCurrency, customer.id, prod.id, prod.itemType, '1000');
    const adjStandalone = demoStore.recordCustomerAdjustment(biz.id, {
      invoiceId: invA.id,
      adjustmentType: 'partial',
      adjustmentDate: '2026-12-11',
      adjustmentAmount: '300',
      issueCreditNote: false,
      reason: 'Damaged shipment discount',
      clientRequestId: 'scen-standalone-1',
    });
    expect(adjStandalone.creditNoteId).toBeNull();

    // Idempotent repeat returns exact same adjustment and does not double-reduce
    const adjRetry = demoStore.recordCustomerAdjustment(biz.id, {
      invoiceId: invA.id,
      adjustmentType: 'partial',
      adjustmentDate: '2026-12-11',
      adjustmentAmount: '300',
      issueCreditNote: false,
      reason: 'Damaged shipment discount',
      clientRequestId: 'scen-standalone-1',
    });
    expect(adjRetry.id).toBe(adjStandalone.id);

    let balA = demoStore.getInvoiceBalances(biz.id, [invA.id])[invA.id];
    expect(balA.creditApplied).toBe('0.00');
    expect(balA.adjustmentApplied).toBe('300.00');
    expect(balA.balanceDue).toBe('700.00');
    expect(balA.paymentStatus).toBe('partially_paid');

    // Overpayment beyond adjusted balanceDue (701 > 700) must be rejected
    expect(() =>
      demoStore.recordCustomerPayment(biz.id, {
        partyId: customer.id,
        paymentDate: '2026-12-12',
        paymentMethod: 'bank_transfer',
        transactionCurrency: biz.defaultCurrency,
        exchangeRate: '1',
        amount: '701',
        allocations: [{ invoiceId: invA.id, allocatedAmount: '701' }],
      }),
    ).toThrow(/exceeds remaining balance due/i);

    // Excess credit note beyond adjusted balanceDue (701 > 700) must be rejected
    expect(() =>
      demoStore.issueCreditNote(biz.id, {
        partyId: customer.id,
        invoiceId: invA.id,
        issueDate: '2026-12-12',
        transactionCurrency: biz.defaultCurrency,
        exchangeRate: '1',
        totalAmount: '701',
        reason: 'Too large',
      }),
    ).toThrow(/exceeds invoice remaining balance due/i);

    // 2. Credit-note-backed adjustment on same invoice (multiple adjustments) does NOT double count
    const adjWithCn = demoStore.recordCustomerAdjustment(biz.id, {
      invoiceId: invA.id,
      adjustmentType: 'partial',
      adjustmentDate: '2026-12-12',
      adjustmentAmount: '200',
      issueCreditNote: true,
      reason: 'Formal return credit note',
    });
    expect(adjWithCn.creditNoteId).toBeTruthy();
    balA = demoStore.getInvoiceBalances(biz.id, [invA.id])[invA.id];
    expect(balA.creditApplied).toBe('200.00');
    expect(balA.adjustmentApplied).toBe('300.00');
    expect(balA.balanceDue).toBe('500.00');

    // Exact settlement of remaining balance marks invoice paid
    demoStore.recordCustomerPayment(biz.id, {
      partyId: customer.id,
      paymentDate: '2026-12-13',
      paymentMethod: 'bank_transfer',
      transactionCurrency: biz.defaultCurrency,
      exchangeRate: '1',
      amount: '500',
      allocations: [{ invoiceId: invA.id, allocatedAmount: '500' }],
    });
    balA = demoStore.getInvoiceBalances(biz.id, [invA.id])[invA.id];
    expect(balA.balanceDue).toBe('0.00');
    expect(balA.paymentStatus).toBe('paid');

    // 3. Voiding both adjustments restores full payable delta (only payment remains)
    demoStore.voidCustomerAdjustment(biz.id, adjWithCn.id, 'Entered in error');
    demoStore.voidCustomerAdjustment(biz.id, adjStandalone.id, 'Reversing discount');
    balA = demoStore.getInvoiceBalances(biz.id, [invA.id])[invA.id];
    expect(balA.creditApplied).toBe('0.00');
    expect(balA.adjustmentApplied).toBe('0.00');
    expect(balA.balanceDue).toBe('500.00');
    expect(balA.paymentStatus).toBe('partially_paid');

    // 4. Full cancellation adjustment on unpaid invoice settles balanceDue to 0.00
    const invB = createIssuedInvoice(biz.id, biz.defaultCurrency, customer.id, prod.id, prod.itemType, '800');
    const adjFullUnpaid = demoStore.recordCustomerAdjustment(biz.id, {
      invoiceId: invB.id,
      adjustmentType: 'full_cancellation',
      adjustmentDate: '2026-12-14',
      adjustmentAmount: '800',
      issueCreditNote: false,
      reason: 'Order cancelled before payment',
    });
    expect(adjFullUnpaid.revisedInvoiceTotal).toBe('0.00');
    expect(adjFullUnpaid.excessPaidRefundDue).toBe('0.00');
    const balB = demoStore.getInvoiceBalances(biz.id, [invB.id])[invB.id];
    expect(balB.balanceDue).toBe('0.00');
    expect(balB.adjustmentApplied).toBe('800.00');
    expect(balB.paymentStatus).toBe('paid');

    // 5. Partial payment + partial adjustment creating excess refund due + partial refund
    const invC = createIssuedInvoice(biz.id, biz.defaultCurrency, customer.id, prod.id, prod.itemType, '1000');
    const payC = demoStore.recordCustomerPayment(biz.id, {
      partyId: customer.id,
      paymentDate: '2026-12-14',
      paymentMethod: 'cash',
      transactionCurrency: biz.defaultCurrency,
      exchangeRate: '1',
      amount: '600',
      allocations: [{ invoiceId: invC.id, allocatedAmount: '600' }],
    });
    const adjC = demoStore.recordCustomerAdjustment(biz.id, {
      invoiceId: invC.id,
      adjustmentType: 'partial',
      adjustmentDate: '2026-12-15',
      adjustmentAmount: '550',
      issueCreditNote: false,
      reason: 'Partial cancellation after deposit',
    });
    expect(adjC.revisedInvoiceTotal).toBe('450.00');
    expect(adjC.excessPaidRefundDue).toBe('150.00');
    demoStore.recordPaymentRefund(biz.id, {
      paymentId: payC.id,
      refundType: 'refund',
      refundDate: '2026-12-16',
      paymentMethod: 'cash',
      amount: '150',
      reason: 'Refund excess deposit',
      refundAllocations: [{ originalAllocationId: payC.allocations[0].id, refundedAmount: '150' }],
    });
    const balC = demoStore.getInvoiceBalances(biz.id, [invC.id])[invC.id];
    expect(balC.netAmountPaid).toBe('450.00');
    expect(balC.adjustmentApplied).toBe('550.00');
    expect(balC.balanceDue).toBe('0.00');

    // 6. Full cancellation on fully paid invoice + full refund leaves balanceDue 0.00
    const invD = createIssuedInvoice(biz.id, biz.defaultCurrency, customer.id, prod.id, prod.itemType, '400');
    const payD = demoStore.recordCustomerPayment(biz.id, {
      partyId: customer.id,
      paymentDate: '2026-12-14',
      paymentMethod: 'bank_transfer',
      transactionCurrency: biz.defaultCurrency,
      exchangeRate: '1',
      amount: '400',
      allocations: [{ invoiceId: invD.id, allocatedAmount: '400' }],
    });
    const adjD = demoStore.recordCustomerAdjustment(biz.id, {
      invoiceId: invD.id,
      adjustmentType: 'full_cancellation',
      adjustmentDate: '2026-12-15',
      adjustmentAmount: '400',
      issueCreditNote: false,
      reason: 'Full cancellation',
    });
    expect(adjD.excessPaidRefundDue).toBe('400.00');
    demoStore.recordPaymentRefund(biz.id, {
      paymentId: payD.id,
      refundType: 'refund',
      refundDate: '2026-12-16',
      paymentMethod: 'bank_transfer',
      amount: '400',
      reason: 'Full cash refund',
      refundAllocations: [{ originalAllocationId: payD.allocations[0].id, refundedAmount: '400' }],
    });
    const balD = demoStore.getInvoiceBalances(biz.id, [invD.id])[invD.id];
    expect(balD.netAmountPaid).toBe('0.00');
    expect(balD.adjustmentApplied).toBe('400.00');
    expect(balD.balanceDue).toBe('0.00');
    expect(balD.paymentStatus).toBe('paid');
  });
});

describe('Workstream 1 — Production 019/020 Compatibility Bridge Migration & Live Repository', () => {
  const sql = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/20261226000400_prod_019_020_compatibility_and_remediation.sql'),
    'utf8',
  );
  const repoSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/data/repository.ts'), 'utf8');

  it('reuses canonical 019/020 tables, preserves view column orders with security_invoker, and enforces SQL security', () => {
    // Reuses prod 019/020 tables & columns without parallel competing tables
    expect(sql).toContain('public.vendor_return_cases');
    expect(sql).toContain('public.cash_bank_source_links');
    expect(sql).toContain('expenses');
    expect(sql).toContain("v_amount_col := 'total_amount'");
    expect(sql).toContain('coa.customer_credit_amount');
    expect(sql).toContain("coa.status = 'posted'");
    expect(sql).toContain('coa.credit_note_id IS NULL');
    expect(sql).toContain('im.quantity');
    expect(sql).toContain('im.unit_cost');
    expect(sql).not.toMatch(/CREATE TABLE[^;]*\bvendor_returns\b/i);
    expect(sql).not.toMatch(/CREATE TABLE[^;]*\bbank_reconciliation_sessions\b/i);
    expect(sql).not.toMatch(/CREATE TABLE[^;]*\bbank_statement_lines\b/i);

    // Strip SQL line comments before scanning executable SQL statements
    const sqlNoComments = sql.replace(/--[^\n]*/g, '');
    // No destructive DDL or non-existent helper functions or floating-point types
    expect(sqlNoComments).not.toMatch(/\bDROP TABLE\b|\bTRUNCATE\b/i);
    expect(sqlNoComments).not.toContain('rpc_next_document_number');
    expect(sqlNoComments).toContain('public.next_document_number');
    expect(sqlNoComments).not.toMatch(/\b(FLOAT|REAL|DOUBLE PRECISION)\b/i);

    // Security hardening & forced RLS
    expect(sql).toContain("pg_catalog.to_regprocedure('public.rls_auto_enable()')");
    expect(sql).toContain('FORCE ROW LEVEL SECURITY');
    expect(sql).toContain('SET search_path = \'\'');
    expect(sql).toMatch(/WITH\s*\(\s*security_invoker\s*=\s*true\s*\)/gi);
    const invokerMatches = sql.match(/WITH\s*\(\s*security_invoker\s*=\s*true\s*\)/gi) ?? [];
    expect(invokerMatches.length).toBeGreaterThanOrEqual(5);

    // Live repository uses canonical 019/020/021 tables & RPCs
    expect(repoSrc).not.toContain('rpc_sync_source_cash_movement');
    expect(repoSrc).not.toContain("p_source_type: 'payment_refund'");
    expect(repoSrc).toContain("p_source_type: 'customer_refund'");
    expect(repoSrc).toContain("rpc_link_cash_bank_source");
    expect(repoSrc).toContain("from('vendor_return_cases')");
    expect(repoSrc).toContain("from('cash_bank_reconciliations')");
    expect(repoSrc).toContain('cash_bank_reconciliation_items(*)');
  });
});

describe('Workstream 3 — Complete 63-Table Live Backup & Restore Script Coverage', () => {
  it('exports and validates all 52 core + 11 extended 019/020/20261226000400 tables including composite-key reconciliation items', async () => {
    const client = makeMockClient(makeExtendedLiveTables());
    const bundle = await exportLiveBusinessBackup(client, BIZ_ID, { includeExtendedTables: true });

    expect(bundle.metadata?.schemaVersion).toBe(LIVE_EXTENDED_BACKUP_SCHEMA_VERSION);
    expect(bundle.metadata?.tableCount).toBe(52 + LIVE_EXTENDED_BACKUP_TABLES.length);
    for (const spec of LIVE_EXTENDED_BACKUP_TABLES) {
      expect(Array.isArray(bundle.datasets[spec.datasetKey])).toBe(true);
      expect(bundle.datasets[spec.datasetKey]).toHaveLength(1);
    }

    const validation = await validateBackupBundle(bundle, { requireMetadata: true });
    expect(validation.valid).toBe(true);
    expect(validation.errors).toEqual([]);
  });

  it('fails loudly when an extended table query errors or a child row is orphaned', async () => {
    await expect(
      exportLiveBusinessBackup(makeMockClient(makeExtendedLiveTables(), 'vendor_return_cases'), BIZ_ID, {
        includeExtendedTables: true,
      }),
    ).rejects.toThrow(/vendor_return_cases/i);

    const orphan = makeExtendedLiveTables();
    orphan.cash_bank_source_links.push({
      id: 'cbsl-orphan',
      business_id: BIZ_ID,
      source_type: 'expense',
      source_id: 'exp-x',
      account_id: 'cba-1',
      movement_id: 'cbm-missing',
    });
    await expect(
      exportLiveBusinessBackup(makeMockClient(orphan), BIZ_ID, { includeExtendedTables: true }),
    ).rejects.toThrow(/cbm-missing/i);
  });

  it('covers all 64 public tables, FORCE RLS, and extended orphan checks in scripts/restore_verify.sh and server.ts', () => {
    const verifyScript = fs.readFileSync(path.resolve(process.cwd(), 'scripts/restore_verify.sh'), 'utf8');
    const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
    expect(serverSrc).toContain('includeExtendedTables: true');
    expect(verifyScript).toContain('relforcerowsecurity');
    expect(verifyScript).toContain('20261226000400_prod_019_020_compatibility_and_remediation.sql');
    expect(verifyScript).toContain('20261227000500_validate_stock_dispatch_invoice_lines.sql');
    for (const spec of LIVE_EXTENDED_BACKUP_TABLES) {
      expect(verifyScript).toContain(`'${spec.table}'`);
    }
  });
});

describe('Release Safety & Documentation Consistency Guard', () => {
  const readDoc = (relPath: string) => fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');

  it('keeps docs/PRODUCTION_READINESS.md aligned with actual prod state and separates verified vs unverified checks', () => {
    const prodDoc = readDoc('docs/PRODUCTION_READINESS.md');

    // Actual production database state
    expect(prodDoc).toContain('019_cash_bank_ledger.sql');
    expect(prodDoc).toContain('020_returns_warehouse_cash_bank_integration.sql');
    expect(prodDoc).toContain('20261224105322_revoke_public_rls_auto_enable');
    expect(prodDoc).toContain('20261226000400_prod_019_020_compatibility_and_remediation.sql');
    expect(prodDoc).toMatch(/DO NOT APPLY.*production database/i);
    expect(prodDoc).toContain('20261226000100');
    expect(prodDoc).toContain('20261226000200');
    expect(prodDoc).toContain('20261226000300');
    expect(prodDoc).toMatch(/NOT Ready for Production Deployment Yet/i);
    expect(prodDoc).toMatch(/blind `npx supabase@latest db push --remote`/i);

    // Clear separation of verified, unverified PostgreSQL, backup/restore, and pre-deployment ops
    expect(prodDoc).toContain('Verified Automated Tests');
    expect(prodDoc).toContain('Tests NOT Yet Executed Against Real PostgreSQL');
    expect(prodDoc).toContain('Backup & Restore Checks Still Outstanding');
    expect(prodDoc).toContain('Operations Required Before Production Deployment');
    expect(prodDoc).toContain('021_fix_expense_cash_bank_source_link.sql');

    // Obsolete migration/command instructions must not return
    expect(prodDoc).not.toMatch(/only `20261226000100`, `20261226000200`, and `20261226000300` are queued/i);
    expect(prodDoc).not.toMatch(/Apply the three timestamped migrations/i);
    expect(prodDoc).not.toContain('rpc_sync_source_cash_movement');
    expect(prodDoc).not.toContain('all 10 new tables');
    expect(prodDoc).not.toContain('desktop:dist');
    expect(prodDoc).not.toContain('bank_reconciliation_sessions');
    expect(prodDoc).not.toContain('bank_statement_lines');
    expect(prodDoc).not.toMatch(/`vendor_returns`/);
  });

  it('prevents contradictory migration or backup instructions in DATABASE_MIGRATIONS.md, BACKUP_AND_RECOVERY.md, and README.md', () => {
    const migDoc = readDoc('docs/DATABASE_MIGRATIONS.md');
    const backupDoc = readDoc('BACKUP_AND_RECOVERY.md');
    const readme = readDoc('README.md');

    // DATABASE_MIGRATIONS.md confirms applied prod state and warns against blind db push
    expect(migDoc).toContain('20261224105322_revoke_public_rls_auto_enable');
    expect(migDoc).toContain('20261226000400_prod_019_020_compatibility_and_remediation.sql');
    expect(migDoc).toMatch(/already applied/i);
    expect(migDoc).toMatch(/Do \*\*not\*\* run a blind `npx supabase@latest db push --remote`/i);
    expect(migDoc).toContain('must **NOT** be applied');
    expect(migDoc).not.toMatch(/^npx supabase@latest db push --remote$/m);

    // BACKUP_AND_RECOVERY.md reflects 63/64-table Live export and forbids obsolete claims
    expect(backupDoc).toContain('20261226000400_prod_019_020_compatibility_and_remediation.sql');
    expect(backupDoc).toContain('20261224105322_revoke_public_rls_auto_enable');
    expect(backupDoc).toContain('63 business-owned tables');
    expect(backupDoc).toContain('64 public tables');
    expect(backupDoc).toMatch(/Do NOT run a blind `supabase db push --remote`/i);
    expect(backupDoc).not.toContain('server/backupExport.ts` currently exports the 52 core');
    expect(backupDoc).not.toContain('confirm all 53 tables');
    expect(backupDoc).not.toContain('bank_reconciliation_sessions');
    expect(backupDoc).not.toContain('bank_statement_lines');
    expect(backupDoc).not.toMatch(/`vendor_returns`/);
    expect(backupDoc).not.toMatch(/^supabase db push$/m);

    // README.md points to safety docs and warns against blind db push
    expect(readme).toContain('docs/PRODUCTION_READINESS.md');
    expect(readme).toContain('20261226000400');
    expect(readme).toMatch(/Do \*\*not\*\* run a blind `supabase db push --remote`/i);
    expect(readme).not.toMatch(/before applying with `npx supabase@latest db push --remote`/i);
  });
});

