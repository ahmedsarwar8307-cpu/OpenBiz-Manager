import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import { demoStore, hydrateStageDefaults } from '../src/data/demoStore';
import {
  computeMilestonePlannedAmount,
  deriveMilestoneScheduleRollup,
  deriveMilestoneSummaries,
} from '../src/lib/projectMilestones';
import { MODULE_DEFINITIONS } from '../src/types/openbiz';

describe('Projects Restoration & Billing Milestones', () => {
  beforeEach(() => {
    demoStore.reset();
  });

  it('defaults projects.defaultEnabled to true and enables Projects for newly created Demo businesses', () => {
    const def = MODULE_DEFINITIONS.find((m) => m.key === 'projects');
    expect(def?.defaultEnabled).toBe(true);

    const created = demoStore.createBusiness({
      name: 'Meridian Fabrication Co',
      businessType: 'services',
      countryCode: 'US',
      timezone: 'UTC',
      defaultCurrency: 'USD',
      roundingMode: 'half_up',
    });
    const snap = demoStore.getWorkspaceSnapshot(created.id);
    expect(snap.modules.find((m) => m.moduleKey === 'projects')?.isEnabled).toBe(true);
    // Demo enables salespeople by default, while Live MODULE_DEFINITIONS default stays false
    expect(MODULE_DEFINITIONS.find((m) => m.key === 'salespeople')?.defaultEnabled).toBe(false);
    expect(snap.modules.find((m) => m.moduleKey === 'salespeople')?.isEnabled).toBe(true);
    // Unrelated optional modules stay disabled by default
    expect(snap.modules.find((m) => m.moduleKey === 'employee_rbac')?.isEnabled).toBe(false);
  });

  it('hydrates missing and untouched old-default projects module idempotently while preserving explicit user opt-outs and other disabled modules', () => {
    const raw = {
      businesses: [
        { id: 'biz-missing', name: 'Legacy Missing', createdAt: '2025-01-01T00:00:00.000Z', defaultCurrency: 'USD' },
        { id: 'biz-old-default', name: 'Old Default Biz', createdAt: '2026-12-17T08:00:00.000Z', defaultCurrency: 'PKR' },
        { id: 'biz-optout', name: 'Explicit Opt-Out', createdAt: '2025-01-01T00:00:00.000Z', defaultCurrency: 'USD' },
        { id: 'biz-audit-optout', name: 'Audit Opt-Out', createdAt: '2025-01-01T00:00:00.000Z', defaultCurrency: 'USD' },
      ],
      settings: [],
      modules: [
        // biz-missing has NO projects row and salespeople is disabled
        { id: 'm1', businessId: 'biz-missing', moduleKey: 'salespeople', isEnabled: false, enabledAt: null, disabledAt: null },
        // biz-old-default mirrors a business created under old projects.defaultEnabled = false
        { id: 'm-old-proj', businessId: 'biz-old-default', moduleKey: 'projects', isEnabled: false, enabledAt: null, disabledAt: null },
        { id: 'm-old-sales', businessId: 'biz-old-default', moduleKey: 'salespeople', isEnabled: false, enabledAt: null, disabledAt: null },
        { id: 'm-old-rbac', businessId: 'biz-old-default', moduleKey: 'employee_rbac', isEnabled: false, enabledAt: null, disabledAt: null },
        // biz-optout explicitly disabled projects (has enabledAt & disabledAt)
        {
          id: 'm2',
          businessId: 'biz-optout',
          moduleKey: 'projects',
          isEnabled: false,
          enabledAt: '2025-01-01T00:00:00.000Z',
          disabledAt: '2025-02-01T00:00:00.000Z',
        },
        { id: 'm3', businessId: 'biz-optout', moduleKey: 'employee_rbac', isEnabled: false, enabledAt: null, disabledAt: null },
        // biz-audit-optout has no timestamps but DOES have a toggle_module audit record
        { id: 'm4', businessId: 'biz-audit-optout', moduleKey: 'projects', isEnabled: false, enabledAt: null, disabledAt: null },
      ],
      auditLogs: [
        {
          id: 'a1',
          businessId: 'biz-old-default',
          actorLabel: 'Demo Owner',
          actorUserId: 'demo-owner-user',
          action: 'create_business',
          entityType: 'businesses',
          entityId: 'biz-old-default',
          summary: 'Created business Old Default Biz (PKR)',
          beforeJson: null,
          afterJson: null,
          createdAt: '2026-12-17T08:00:00.000Z',
        },
        {
          id: 'a2',
          businessId: 'biz-audit-optout',
          actorLabel: 'Demo Owner',
          actorUserId: 'demo-owner-user',
          action: 'toggle_module',
          entityType: 'business_modules',
          entityId: 'm4',
          summary: 'Disabled module Projects (historical records preserved).',
          beforeJson: null,
          afterJson: null,
          createdAt: '2025-02-10T00:00:00.000Z',
        },
      ],
      templates: [],
      projects: [
        {
          id: 'p-legacy',
          businessId: 'biz-missing',
          projectCode: 'PRJ-LEG',
          name: 'Legacy Job',
          currency: 'USD',
          exchangeRate: '1',
          estimatedRevenue: '12000.00',
          estimatedCost: '7000.00',
        },
      ],
    } as unknown as Parameters<typeof hydrateStageDefaults>[0];

    const first = hydrateStageDefaults(raw);
    const missingProjMod = first.modules.find((m) => m.businessId === 'biz-missing' && m.moduleKey === 'projects');
    const oldDefaultProjMod = first.modules.find((m) => m.businessId === 'biz-old-default' && m.moduleKey === 'projects');
    const optOutProjMod = first.modules.find((m) => m.businessId === 'biz-optout' && m.moduleKey === 'projects');
    const auditOptOutProjMod = first.modules.find((m) => m.businessId === 'biz-audit-optout' && m.moduleKey === 'projects');
    const otherDisabled = first.modules.find((m) => m.businessId === 'biz-missing' && m.moduleKey === 'salespeople');
    const otherDisabled2 = first.modules.find((m) => m.businessId === 'biz-optout' && m.moduleKey === 'employee_rbac');
    const oldDefaultSales = first.modules.find((m) => m.businessId === 'biz-old-default' && m.moduleKey === 'salespeople');
    const oldDefaultRbac = first.modules.find((m) => m.businessId === 'biz-old-default' && m.moduleKey === 'employee_rbac');

    expect(missingProjMod?.isEnabled).toBe(true);
    expect(oldDefaultProjMod?.isEnabled).toBe(true);
    expect(oldDefaultProjMod?.enabledAt).toBe('2026-12-17T08:00:00.000Z');
    expect(oldDefaultProjMod?.disabledAt).toBeNull();
    expect(optOutProjMod?.isEnabled).toBe(false);
    expect(optOutProjMod?.disabledAt).toBe('2025-02-01T00:00:00.000Z');
    expect(auditOptOutProjMod?.isEnabled).toBe(false);
    // Untouched old-default salespeople upgrades in Demo mode (respects Live default=false)
    expect(otherDisabled?.isEnabled).toBe(true);
    expect(oldDefaultSales?.isEnabled).toBe(true);
    // Unrelated optional modules remain disabled
    expect(otherDisabled2?.isEnabled).toBe(false);
    expect(oldDefaultRbac?.isEnabled).toBe(false);

    // Existing legacy project retains estimatedRevenue and gets safe contractValue/contractDate defaults
    expect(first.projects[0].estimatedRevenue).toBe('12000.00');
    expect(first.projects[0].contractValue).toBe('0.00');
    expect(first.projects[0].contractDate).toBeNull();
    expect(Array.isArray(first.projectMilestones)).toBe(true);
    expect(Array.isArray(first.projectMilestoneInvoices)).toBe(true);

    // Idempotency: running hydration again adds no duplicate rows and alters nothing
    const moduleCountAfterFirst = first.modules.length;
    const second = hydrateStageDefaults(first);
    expect(second.modules.length).toBe(moduleCountAfterFirst);
    expect(second.modules.find((m) => m.businessId === 'biz-optout' && m.moduleKey === 'projects')?.isEnabled).toBe(false);
    expect(second.modules.find((m) => m.businessId === 'biz-audit-optout' && m.moduleKey === 'projects')?.isEnabled).toBe(false);
  });

  it('computes percentage and fixed milestones with Decimal.js currency precision (USD, KWD, JPY)', () => {
    expect(
      computeMilestonePlannedAmount({
        amountType: 'percent',
        percentageValue: '33.33',
        contractValue: '1000.00',
        currency: 'USD',
        roundingMode: 'half_up',
      }),
    ).toBe('333.30');

    expect(
      computeMilestonePlannedAmount({
        amountType: 'percent',
        percentageValue: '12.5',
        contractValue: '1000.000',
        currency: 'KWD',
        roundingMode: 'half_up',
      }),
    ).toBe('125.000');

    expect(
      computeMilestonePlannedAmount({
        amountType: 'percent',
        percentageValue: '33.3333',
        contractValue: '100000',
        currency: 'JPY',
        roundingMode: 'half_up',
      }),
    ).toBe('33333');

    expect(() =>
      computeMilestonePlannedAmount({
        amountType: 'percent',
        percentageValue: '20',
        contractValue: '0',
        currency: 'USD',
        roundingMode: 'half_up',
      }),
    ).toThrow(/contract value/i);
  });

  it('handles split invoices, proportional payments/refunds/credit notes, derived statuses, locked guards, and reporting separation', () => {
    const [biz1, biz2] = demoStore.listBusinesses();
    const customer = demoStore.queryParties(biz1.id, { role: 'customer' }).items[0];
    const product = demoStore.queryProducts(biz1.id, { status: 'active' }).items[0];

    const proj = demoStore.saveProject(biz1.id, {
      name: 'Phased Factory Build',
      partyId: customer.id,
      status: 'active',
      startDate: '2026-12-01',
      currency: biz1.defaultCurrency,
      exchangeRate: '1',
      contractValue: '100000',
      contractDate: '2026-12-01',
      estimatedRevenue: '84745.76',
      estimatedCost: '50000',
    });

    // Unbilled contract value never counts as earned revenue or profit
    const initialProf = demoStore.getProjectProfitability(biz1.id, proj.id)[proj.id];
    expect(initialProf.contractValueBase).toBe('100000.00');
    expect(initialProf.unbilledContractValue).toBe('100000.00');
    expect(initialProf.revenueExTax).toBe('0.00');
    expect(initialProf.profit).toBe('0.00');

    const ms1 = demoStore.saveProjectMilestone(biz1.id, {
      projectId: proj.id,
      name: 'Deposit (30%)',
      amountType: 'percent',
      percentageValue: '30',
      expectedInvoiceDate: '2026-12-02',
      expectedPaymentDate: '2026-12-10',
    });
    const ms2 = demoStore.saveProjectMilestone(biz1.id, {
      projectId: proj.id,
      name: 'Delivery (50%)',
      amountType: 'percent',
      percentageValue: '50',
      expectedInvoiceDate: '2026-12-15',
      expectedPaymentDate: '2026-12-30',
    });
    const ms3 = demoStore.saveProjectMilestone(biz1.id, {
      projectId: proj.id,
      name: 'Handover (20%)',
      amountType: 'fixed',
      fixedAmount: '20000',
      expectedInvoiceDate: '2027-01-15',
      expectedPaymentDate: '2027-01-30',
    });

    expect(ms1.plannedAmount).toBe('30000.00');
    expect(ms2.plannedAmount).toBe('50000.00');
    expect(ms3.plannedAmount).toBe('20000.00');

    // Reorder milestones
    demoStore.reorderProjectMilestones(biz1.id, proj.id, [ms2.id, ms1.id, ms3.id]);
    expect(demoStore.listProjectMilestones(biz1.id, proj.id).map((m) => m.id)).toEqual([ms2.id, ms1.id, ms3.id]);
    demoStore.reorderProjectMilestones(biz1.id, proj.id, [ms1.id, ms2.id, ms3.id]);

    // Issue one invoice for 80,000.00 (no tax for clear split math) and split 30,000 to ms1 + 50,000 to ms2
    const invDraft = demoStore.saveInvoiceDraft(biz1.id, {
      partyId: customer.id,
      issueDate: '2026-12-02',
      dueDate: '2026-12-28',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          productId: product.id,
          itemType: product.itemType,
          description: 'Deposit + Delivery Combined Billing',
          quantity: '1',
          unitPrice: '80000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
    });
    const inv = demoStore.issueInvoice(biz1.id, invDraft.id);

    demoStore.linkInvoiceToMilestone(biz1.id, proj.id, ms1.id, inv.id, '30000');
    demoStore.linkInvoiceToMilestone(biz1.id, proj.id, ms2.id, inv.id, '50000');

    // Over-allocation must fail
    expect(() =>
      demoStore.linkInvoiceToMilestone(biz1.id, proj.id, ms3.id, inv.id, '1000'),
    ).toThrow(/cannot exceed/i);

    // 1-invoice-to-1-project invariant
    const otherProj = demoStore.queryProjects(biz1.id).items.find((p) => p.id !== proj.id)!;
    const otherMs = demoStore.saveProjectMilestone(biz1.id, {
      projectId: otherProj.id,
      name: 'Foreign Milestone',
      amountType: 'fixed',
      fixedAmount: '5000',
    });
    expect(() =>
      demoStore.linkInvoiceToMilestone(biz1.id, otherProj.id, otherMs.id, inv.id, '5000'),
    ).toThrow(/different project/i);

    // Locked milestone guard: cannot mutate amount or delete milestone linked to issued invoice
    expect(() =>
      demoStore.saveProjectMilestone(
        biz1.id,
        {
          projectId: proj.id,
          name: 'Deposit (changed)',
          amountType: 'fixed',
          fixedAmount: '25000',
        },
        ms1.id,
      ),
    ).toThrow(/issued invoices/i);
    expect(() => demoStore.deleteProjectMilestone(biz1.id, proj.id, ms1.id)).toThrow(/issued invoices/i);

    // Record partial payment of 40,000 (50% of invoice) -> ms1 collected 15,000, ms2 collected 25,000
    const pay = demoStore.recordCustomerPayment(biz1.id, {
      partyId: customer.id,
      paymentDate: '2026-12-05',
      paymentMethod: 'bank_transfer',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      amount: '40000',
      allocations: [{ invoiceId: inv.id, allocatedAmount: '40000' }],
    });

    const summariesPartial = deriveMilestoneSummaries({
      project: proj,
      milestones: demoStore.listProjectMilestones(biz1.id, proj.id),
      links: demoStore.listProjectMilestoneInvoices(biz1.id, proj.id),
      invoices: [inv],
      invoiceBalances: demoStore.getInvoiceBalances(biz1.id, [inv.id]),
      roundingMode: 'half_up',
      today: '2026-12-10',
    });
    expect(summariesPartial[0].cashCollectedAmount).toBe('15000.00');
    expect(summariesPartial[0].outstandingAmount).toBe('15000.00');
    expect(summariesPartial[0].derivedStatus).toBe('partially_paid');
    expect(summariesPartial[1].cashCollectedAmount).toBe('25000.00');
    expect(summariesPartial[1].outstandingAmount).toBe('25000.00');
    expect(summariesPartial[1].derivedStatus).toBe('partially_paid');
    expect(summariesPartial[2].derivedStatus).toBe('planned');

    // Refund 8,000 (10% of invoice) -> net collected drops to 32,000 (ms1: 12,000, ms2: 20,000)
    demoStore.recordPaymentRefund(biz1.id, {
      paymentId: pay.id,
      refundType: 'refund',
      refundDate: '2026-12-06',
      amount: '8000',
      paymentMethod: 'bank_transfer',
      reason: 'Adjustment refund',
      refundAllocations: [{ originalAllocationId: pay.allocations[0].id, refundedAmount: '8000' }],
    });

    // Apply credit note of 48,000 to settle remaining balance -> derivedStatus becomes 'paid'!
    const cn = demoStore.issueCreditNote(biz1.id, {
      partyId: customer.id,
      invoiceId: inv.id,
      issueDate: '2026-12-07',
      reason: 'Scope adjustment credit',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      totalAmount: '48000',
    });
    expect(cn.status).toBe('issued');

    const summariesPaid = deriveMilestoneSummaries({
      project: proj,
      milestones: demoStore.listProjectMilestones(biz1.id, proj.id),
      links: demoStore.listProjectMilestoneInvoices(biz1.id, proj.id),
      invoices: [inv],
      invoiceBalances: demoStore.getInvoiceBalances(biz1.id, [inv.id]),
      roundingMode: 'half_up',
      today: '2026-12-10',
    });
    expect(summariesPaid[0].cashCollectedAmount).toBe('12000.00');
    expect(summariesPaid[0].creditAppliedAmount).toBe('18000.00');
    expect(summariesPaid[0].outstandingAmount).toBe('0.00');
    expect(summariesPaid[0].derivedStatus).toBe('paid');
    expect(summariesPaid[1].cashCollectedAmount).toBe('20000.00');
    expect(summariesPaid[1].creditAppliedAmount).toBe('30000.00');
    expect(summariesPaid[1].derivedStatus).toBe('paid');

    // No double-counting in project profitability
    const finalProf = demoStore.getProjectProfitability(biz1.id, proj.id)[proj.id];
    expect(finalProf.revenueExTax).toBe('80000.00');
    expect(finalProf.invoicedGrossTotal).toBe('80000.00');
    expect(finalProf.unbilledContractValue).toBe('20000.00');
    expect(finalProf.milestoneInvoicedTotal).toBe('80000.00');
    expect(finalProf.cashCollected).toBe('32000.00');
    expect(finalProf.milestoneCollectedTotal).toBe('32000.00');

    // Rollup check
    const rollup = deriveMilestoneScheduleRollup({
      project: proj,
      summaries: summariesPaid,
      roundingMode: 'half_up',
    });
    expect(rollup.paidCount).toBe(2);
    expect(rollup.scheduledPercentOfContract).toBe('100.0');

    // Real activity timeline includes project, milestones, invoice, payment, refund
    const activity = demoStore.getProjectActivity(biz1.id, proj.id);
    expect(activity.some((e) => e.kind === 'project')).toBe(true);
    expect(activity.some((e) => e.kind === 'milestone')).toBe(true);
    expect(activity.some((e) => e.kind === 'invoice')).toBe(true);
    expect(activity.some((e) => e.kind === 'payment')).toBe(true);

    // Cross-tenant isolation: biz2 cannot see or modify biz1 milestones
    expect(demoStore.listProjectMilestones(biz2.id, proj.id)).toEqual([]);
    expect(() =>
      demoStore.saveProjectMilestone(biz2.id, {
        projectId: proj.id,
        name: 'Cross-Tenant Milestone',
        amountType: 'fixed',
        fixedAmount: '100',
      }),
    ).toThrow(/not found/i);

    // Disabled module blocks writes while preserving reads
    demoStore.setModuleEnabled(biz1.id, 'projects', false);
    expect(demoStore.listProjectMilestones(biz1.id, proj.id).length).toBe(3);
    expect(() =>
      demoStore.saveProjectMilestone(biz1.id, {
        projectId: proj.id,
        name: 'Blocked MS',
        amountType: 'fixed',
        fixedAmount: '500',
      }),
    ).toThrow(/disabled/i);
  });

  it('derives overdue and partially_invoiced milestone statuses accurately', () => {
    const biz1 = demoStore.listBusinesses()[0];
    const customer = demoStore.queryParties(biz1.id, { role: 'customer' }).items[0];
    const proj = demoStore.saveProject(biz1.id, {
      name: 'Overdue Check Project',
      partyId: customer.id,
      status: 'active',
      currency: biz1.defaultCurrency,
      exchangeRate: '1',
      contractValue: '50000',
      estimatedRevenue: '50000',
      estimatedCost: '25000',
    });
    const ms = demoStore.saveProjectMilestone(biz1.id, {
      projectId: proj.id,
      name: 'Phase 1',
      amountType: 'fixed',
      fixedAmount: '50000',
      expectedPaymentDate: '2026-12-31',
    });
    const invDraft = demoStore.saveInvoiceDraft(biz1.id, {
      partyId: customer.id,
      issueDate: '2026-12-01',
      dueDate: '2026-12-10',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          itemType: 'service',
          description: 'Partial phase billing',
          quantity: '1',
          unitPrice: '20000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
    });
    const inv = demoStore.issueInvoice(biz1.id, invDraft.id);
    demoStore.linkInvoiceToMilestone(biz1.id, proj.id, ms.id, inv.id, '20000');

    // Before dueDate -> partially_invoiced
    const beforeDue = deriveMilestoneSummaries({
      project: proj,
      milestones: [ms],
      links: demoStore.listProjectMilestoneInvoices(biz1.id, proj.id),
      invoices: [inv],
      invoiceBalances: demoStore.getInvoiceBalances(biz1.id, [inv.id]),
      roundingMode: 'half_up',
      today: '2026-12-05',
    });
    expect(beforeDue[0].derivedStatus).toBe('partially_invoiced');
    expect(beforeDue[0].unbilledAmount).toBe('30000.00');

    // After dueDate -> overdue with exact overdueAmount
    const afterDue = deriveMilestoneSummaries({
      project: proj,
      milestones: [ms],
      links: demoStore.listProjectMilestoneInvoices(biz1.id, proj.id),
      invoices: [inv],
      invoiceBalances: demoStore.getInvoiceBalances(biz1.id, [inv.id]),
      roundingMode: 'half_up',
      today: '2026-12-15',
    });
    expect(afterDue[0].derivedStatus).toBe('overdue');
    expect(afterDue[0].overdueAmount).toBe('20000.00');
  });

  it('enforces RLS, module write-gating, NUMERIC math, security_invoker view, and safe SECURITY DEFINER RPCs in migration 016', () => {
    const sqlPath = path.resolve(
      process.cwd(),
      'supabase/migrations/016_project_contracts_and_billing_milestones.sql',
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');

    for (const table of ['project_milestones', 'project_milestone_invoices']) {
      expect(sql).toMatch(new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY`, 'i'));
      expect(sql).toMatch(new RegExp(`ALTER TABLE public\\.${table} FORCE ROW LEVEL SECURITY`, 'i'));
      expect(sql).toMatch(new RegExp(`ON public\\.${table} FOR SELECT`, 'i'));
      expect(sql).toMatch(new RegExp(`ON public\\.${table} FOR INSERT`, 'i'));
      expect(sql).toMatch(new RegExp(`ON public\\.${table} FOR UPDATE`, 'i'));
      expect(sql).toMatch(new RegExp(`ON public\\.${table} FOR DELETE`, 'i'));
      expect(sql).toMatch(
        new RegExp(`ON public\\.${table}[\\s\\S]*auth_is_module_enabled\\(business_id,\\s*'projects'\\)`, 'i'),
      );
    }

    expect(sql).not.toMatch(/\b(FLOAT|REAL|DOUBLE PRECISION)\b/i);
    expect(sql).toMatch(
      /CREATE OR REPLACE VIEW public\.v_project_profitability\s+WITH\s*\(\s*security_invoker\s*=\s*true\s*\)/i,
    );

    const rpcs = [
      'rpc_create_project',
      'rpc_upsert_project_milestone',
      'rpc_delete_project_milestone',
      'rpc_reorder_project_milestones',
      'rpc_link_invoice_to_milestone',
      'rpc_unlink_invoice_from_milestone',
      'rpc_unlink_project_invoice',
    ];
    for (const fn of rpcs) {
      expect(sql).toMatch(
        new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}[\\s\\S]*SECURITY DEFINER\\s+SET search_path = ''`, 'i'),
      );
      expect(sql).toMatch(new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn}[\\s\\S]*FROM PUBLIC`, 'i'));
      expect(sql).toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}[\\s\\S]*TO authenticated`, 'i'));
    }

    const scheduleUi = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/ProjectBillingScheduleTab.tsx'),
      'utf8',
    );
    const activityUi = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/ProjectActivityTimeline.tsx'),
      'utf8',
    );
    for (const code of [scheduleUi, activityUi]) {
      expect(code).not.toMatch(/window\.(alert|open|prompt|confirm)/);
      expect(code).not.toMatch(/dangerouslySetInnerHTML/);
      expect(code).not.toMatch(/SUPABASE_SERVICE_ROLE_KEY/);
    }
  });

  it('supports one-time customer and internal projects without creating permanent parties, preserves issued invoice snapshots on edit, and supports customer mode switching', () => {
    const biz1 = demoStore.listBusinesses()[0];
    const customer = demoStore.queryParties(biz1.id, { role: 'customer' }).items[0];
    const partyCountBefore = demoStore.queryParties(biz1.id, { role: 'all', status: 'all', pageSize: 500 }).total;

    // Validation: mutual exclusion rejected
    expect(() =>
      demoStore.saveProject(biz1.id, {
        name: 'Bad Both Modes',
        partyId: customer.id,
        recipientSnapshot: { displayName: 'Conflict Co', legalName: null, email: null, phone: null, taxId: null, billingAddress: null },
        status: 'planned',
        currency: biz1.defaultCurrency,
        exchangeRate: '1',
        estimatedRevenue: '0',
        estimatedCost: '0',
      }),
    ).toThrow(/not both/i);

    // Validation: missing display name and invalid email rejected
    expect(() =>
      demoStore.saveProject(biz1.id, {
        name: 'Missing One-Time Name',
        partyId: null,
        recipientSnapshot: { displayName: '   ', legalName: null, email: null, phone: null, taxId: null, billingAddress: null },
        status: 'planned',
        currency: biz1.defaultCurrency,
        exchangeRate: '1',
        estimatedRevenue: '0',
        estimatedCost: '0',
      }),
    ).toThrow(/recipient name is required/i);

    expect(() =>
      demoStore.saveProject(biz1.id, {
        name: 'Bad Email One-Time',
        partyId: null,
        recipientSnapshot: {
          displayName: 'Temp Event Co',
          legalName: null,
          email: 'not-an-email',
          phone: null,
          taxId: null,
          billingAddress: null,
        },
        status: 'planned',
        currency: biz1.defaultCurrency,
        exchangeRate: '1',
        estimatedRevenue: '0',
        estimatedCost: '0',
      }),
    ).toThrow(/valid email/i);

    // Create One-Time Customer project
    const oneTimeProj = demoStore.saveProject(biz1.id, {
      name: 'Expo Pavilion One-Time',
      partyId: null,
      recipientSnapshot: {
        displayName: '  Horizon Events  ',
        legalName: 'Horizon Events LLC',
        email: 'billing@horizonevents.example',
        phone: '+1 555 0144',
        taxId: 'TAX-9001',
        billingAddress: '742 Harbor Blvd',
      },
      status: 'active',
      currency: biz1.defaultCurrency,
      exchangeRate: '1',
      contractValue: '50000',
      estimatedRevenue: '50000',
      estimatedCost: '20000',
    });

    // No permanent customer record created
    const partyCountAfter = demoStore.queryParties(biz1.id, { role: 'all', status: 'all', pageSize: 500 }).total;
    expect(partyCountAfter).toBe(partyCountBefore);
    expect(oneTimeProj.partyId).toBeNull();
    expect(oneTimeProj.recipientSnapshot).toEqual({
      displayName: 'Horizon Events',
      legalName: 'Horizon Events LLC',
      email: 'billing@horizonevents.example',
      phone: '+1 555 0144',
      taxId: 'TAX-9001',
      billingAddress: '742 Harbor Blvd',
    });

    // queryProjects searches one-time recipient fields (displayName, email, phone)
    expect(demoStore.queryProjects(biz1.id, { search: 'Horizon Events' }).items.map((p) => p.id)).toContain(oneTimeProj.id);
    expect(demoStore.queryProjects(biz1.id, { search: 'horizonevents.example' }).items.map((p) => p.id)).toContain(oneTimeProj.id);
    expect(demoStore.queryProjects(biz1.id, { search: '0144' }).items.map((p) => p.id)).toContain(oneTimeProj.id);

    // Create milestone and issue a one-time invoice linked to it
    const ms = demoStore.saveProjectMilestone(biz1.id, {
      projectId: oneTimeProj.id,
      name: 'Advance (50%)',
      amountType: 'percent',
      percentageValue: '50',
    });
    const invDraft = demoStore.saveInvoiceDraft(biz1.id, {
      partyId: null,
      recipientSnapshot: oneTimeProj.recipientSnapshot,
      issueDate: '2026-12-10',
      dueDate: '2026-12-25',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          itemType: 'service',
          description: 'Pavilion Fabrication Advance',
          quantity: '1',
          unitPrice: '25000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
    });
    const issuedInv = demoStore.issueInvoice(biz1.id, invDraft.id);
    demoStore.linkInvoiceToMilestone(biz1.id, oneTimeProj.id, ms.id, issuedInv.id, '25000');

    // Edit project's one-time contact details -> issued invoice snapshot MUST stay immutable
    const updatedOneTime = demoStore.saveProject(
      biz1.id,
      {
        name: oneTimeProj.name,
        partyId: null,
        recipientSnapshot: {
          displayName: 'Horizon Events Updated',
          legalName: 'Horizon Global LLC',
          email: 'ap@horizonglobal.example',
          phone: '+1 555 0199',
          taxId: 'TAX-9999',
          billingAddress: '999 New Plaza',
        },
        status: oneTimeProj.status,
        currency: oneTimeProj.currency,
        exchangeRate: oneTimeProj.exchangeRate,
        contractValue: oneTimeProj.contractValue,
        estimatedRevenue: oneTimeProj.estimatedRevenue,
        estimatedCost: oneTimeProj.estimatedCost,
      },
      oneTimeProj.id,
    );
    expect(updatedOneTime.recipientSnapshot?.displayName).toBe('Horizon Events Updated');
    const reloadedInv = demoStore.getInvoice(biz1.id, issuedInv.id);
    expect(reloadedInv?.partySnapshot?.displayName).toBe('Horizon Events');
    expect(reloadedInv?.partySnapshot?.email).toBe('billing@horizonevents.example');
    expect(reloadedInv?.recipientSnapshot?.displayName).toBe('Horizon Events');

    // Switch customer modes on edit: one_time -> internal -> saved
    const asInternal = demoStore.saveProject(
      biz1.id,
      {
        name: oneTimeProj.name,
        partyId: null,
        recipientSnapshot: null,
        status: oneTimeProj.status,
        currency: oneTimeProj.currency,
        exchangeRate: oneTimeProj.exchangeRate,
        contractValue: oneTimeProj.contractValue,
        estimatedRevenue: oneTimeProj.estimatedRevenue,
        estimatedCost: oneTimeProj.estimatedCost,
      },
      oneTimeProj.id,
    );
    expect(asInternal.partyId).toBeNull();
    expect(asInternal.recipientSnapshot).toBeNull();

    const asSaved = demoStore.saveProject(
      biz1.id,
      {
        name: oneTimeProj.name,
        partyId: customer.id,
        recipientSnapshot: null,
        status: oneTimeProj.status,
        currency: oneTimeProj.currency,
        exchangeRate: oneTimeProj.exchangeRate,
        contractValue: oneTimeProj.contractValue,
        estimatedRevenue: oneTimeProj.estimatedRevenue,
        estimatedCost: oneTimeProj.estimatedCost,
      },
      oneTimeProj.id,
    );
    expect(asSaved.partyId).toBe(customer.id);
    expect(asSaved.recipientSnapshot).toBeNull();
    // Issued invoice snapshot still untouched even after mode switching
    expect(demoStore.getInvoice(biz1.id, issuedInv.id)?.partySnapshot?.displayName).toBe('Horizon Events');
    expect(demoStore.queryParties(biz1.id, { role: 'all', status: 'all', pageSize: 500 }).total).toBe(partyCountBefore);
  });

  it('finds customers and invoices beyond 300 records via paginated server-side search', () => {
    const biz1 = demoStore.listBusinesses()[0];
    for (let i = 1; i <= 315; i += 1) {
      demoStore.saveParty(biz1.id, {
        displayName: `Scale Customer ${String(i).padStart(3, '0')}`,
        roles: [{ role: 'customer', creditLimit: '0', openingBalance: '0' }],
        email: `cust${i}@scale.example`,
        paymentTermsDays: 15,
        isActive: true,
      });
    }
    const page1 = demoStore.queryParties(biz1.id, { role: 'customer', status: 'active', page: 1, pageSize: 20 });
    expect(page1.total).toBeGreaterThan(315);
    expect(page1.items.length).toBe(20);
    expect(page1.totalPages).toBeGreaterThan(15);

    const foundCust = demoStore.queryParties(biz1.id, {
      role: 'customer',
      status: 'active',
      search: 'Scale Customer 315',
      page: 1,
      pageSize: 20,
    });
    expect(foundCust.items.map((c) => c.displayName)).toEqual(['Scale Customer 315']);

    const targetCust = foundCust.items[0];
    for (let i = 1; i <= 305; i += 1) {
      demoStore.saveInvoiceDraft(biz1.id, {
        partyId: targetCust.id,
        issueDate: '2026-12-01',
        dueDate: '2026-12-20',
        transactionCurrency: biz1.defaultCurrency,
        exchangeRate: '1',
        items: [
          {
            itemType: 'service',
            description: i === 305 ? 'NEEDLE_INVOICE_305' : `Batch item ${i}`,
            quantity: '1',
            unitPrice: '100',
            discountType: 'none',
            discountValue: '0',
            taxType: 'exclusive',
            taxRatePercent: '0',
          },
        ],
      });
    }
    const invPage1 = demoStore.queryInvoices(biz1.id, { page: 1, pageSize: 20 });
    expect(invPage1.total).toBeGreaterThan(305);
    expect(invPage1.items.length).toBe(20);

    const foundInv = demoStore.queryInvoices(biz1.id, {
      search: 'Scale Customer 315',
      page: 1,
      pageSize: 20,
    });
    expect(foundInv.total).toBe(305);
  });

  it('enforces mutual exclusion, trigram index, and safe SECURITY DEFINER RPCs in migration 017', () => {
    const sqlPath = path.resolve(
      process.cwd(),
      'supabase/migrations/017_project_one_time_recipient_snapshot.sql',
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');

    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS recipient_snapshot JSONB/i);
    expect(sql).toMatch(/chk_projects_recipient_mode/i);
    expect(sql).toMatch(/NOT\s*\(\s*party_id IS NOT NULL AND recipient_snapshot IS NOT NULL\s*\)/i);
    expect(sql).toMatch(/idx_projects_recipient_display_name_trgm/i);
    expect(sql).not.toMatch(/\b(FLOAT|REAL|DOUBLE PRECISION)\b/i);

    for (const fn of ['rpc_create_project', 'rpc_update_project']) {
      expect(sql).toMatch(
        new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}[\\s\\S]*SECURITY DEFINER\\s+SET search_path = ''`, 'i'),
      );
      expect(sql).toMatch(new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn}[\\s\\S]*FROM PUBLIC`, 'i'));
      expect(sql).toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}[\\s\\S]*TO authenticated`, 'i'));
    }

    // Verify Live repository passes p_recipient_snapshot and uses rpc_update_project
    const repoCode = fs.readFileSync(path.resolve(process.cwd(), 'src/data/repository.ts'), 'utf8');
    expect(repoCode).toMatch(/p_recipient_snapshot/);
    expect(repoCode).toMatch(/rpc_update_project/);
  });
});

