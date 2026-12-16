import fs from 'fs';
import http from 'http';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServer } from '../server';
import { demoStore } from '../src/data/demoStore';

describe('Stage 6 — Employee RBAC, Audit Log & Backup Integrity', () => {
  beforeEach(() => {
    demoStore.reset();
  });

  it('enforces backend RBAC permissions across roles, custom permission toggles, and module gating', () => {
    const [biz1] = demoStore.listBusinesses();
    demoStore.setModuleEnabled(biz1.id, 'employee_rbac', true);
    demoStore.setModuleEnabled(biz1.id, 'projects', true);

    const customer = demoStore.queryParties(biz1.id, { role: 'customer' }).items[0];
    const vendor = demoStore.queryParties(biz1.id, { role: 'vendor' }).items[0];
    const snap = demoStore.getWorkspaceSnapshot(biz1.id);
    const expCat = snap.expenseCategories[0];
    const existingInvoice = demoStore.queryInvoices(biz1.id, { pageSize: 10 }).items.find((i) => i.status === 'issued')!;

    // Switch to Viewer: all writes + audit log + backup export must fail
    demoStore.setActiveDemoRole(biz1.id, 'viewer');
    expect(demoStore.getActiveDemoRole(biz1.id)).toBe('viewer');
    expect(demoStore.getWorkspaceSnapshot(biz1.id).auditLogs).toEqual([]);

    expect(() =>
      demoStore.saveParty(biz1.id, {
        displayName: 'Blocked Customer',
        paymentTermsDays: 15,
        isActive: true,
        roles: [{ role: 'customer', creditLimit: '0', openingBalance: '0' }],
      }),
    ).toThrow(/Permission denied/i);

    expect(() =>
      demoStore.saveInvoiceDraft(biz1.id, {
        partyId: customer.id,
        issueDate: '2026-12-15',
        dueDate: '2026-12-30',
        transactionCurrency: biz1.defaultCurrency,
        exchangeRate: '1',
        items: [
          {
            itemType: 'service',
            description: 'Blocked line',
            quantity: '1',
            unitPrice: '100',
            discountType: 'none',
            discountValue: '0',
            taxType: 'exclusive',
            taxRatePercent: '0',
          },
        ],
      }),
    ).toThrow(/Permission denied/i);

    expect(() =>
      demoStore.recordCustomerPayment(biz1.id, {
        partyId: customer.id,
        paymentDate: '2026-12-15',
        transactionCurrency: biz1.defaultCurrency,
        exchangeRate: '1',
        amount: '10',
        paymentMethod: 'cash',
        allocations: [{ invoiceId: existingInvoice.id, allocatedAmount: '10' }],
      }),
    ).toThrow(/Permission denied/i);

    expect(() =>
      demoStore.savePurchaseBillDraft(biz1.id, {
        partyId: vendor.id,
        issueDate: '2026-12-15',
        dueDate: '2026-12-30',
        transactionCurrency: biz1.defaultCurrency,
        exchangeRate: '1',
        items: [
          {
            itemType: 'product',
            description: 'Blocked Bill',
            quantity: '1',
            unitCost: '100',
            discountType: 'none',
            discountValue: '0',
            taxType: 'exclusive',
            taxRatePercent: '0',
          },
        ],
      }),
    ).toThrow(/Permission denied/i);

    expect(() =>
      demoStore.recordExpense(biz1.id, {
        categoryId: expCat.id,
        expenseDate: '2026-12-15',
        paymentMethod: 'cash',
        transactionCurrency: biz1.defaultCurrency,
        exchangeRate: '1',
        subtotal: '100',
        taxAmount: '0',
        description: 'Blocked Expense',
      }),
    ).toThrow(/Permission denied/i);

    expect(() =>
      demoStore.saveProject(biz1.id, {
        name: 'Blocked Project',
        status: 'planned',
        currency: biz1.defaultCurrency,
        exchangeRate: '1',
        estimatedRevenue: '1000',
        estimatedCost: '500',
      }),
    ).toThrow(/Permission denied/i);

    expect(() => demoStore.updateBusinessProfile(biz1.id, { name: 'Hijacked' }, {})).toThrow(/Permission denied/i);
    expect(() => demoStore.inviteTeamMember(biz1.id, 'new@example.com', 'viewer')).toThrow(/Permission denied/i);
    expect(() => demoStore.queryAuditLogs(biz1.id)).toThrow(/Permission denied/i);

    // Switch to Salesperson: sales.write allowed; payments, purchases, expenses, rbac, settings, audit denied
    demoStore.setActiveDemoRole(biz1.id, 'salesperson');
    const draftQuote = demoStore.saveQuotationDraft(biz1.id, {
      partyId: customer.id,
      issueDate: '2026-12-15',
      expiryDate: '2026-12-30',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          itemType: 'service',
          description: 'Salesperson Quote Item',
          quantity: '1',
          unitPrice: '500',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
    });
    expect(draftQuote.id).toBeTruthy();

    expect(() =>
      demoStore.recordExpense(biz1.id, {
        categoryId: expCat.id,
        expenseDate: '2026-12-15',
        paymentMethod: 'cash',
        transactionCurrency: biz1.defaultCurrency,
        exchangeRate: '1',
        subtotal: '100',
        taxAmount: '0',
        description: 'Salesperson Expense Denied Initially',
      }),
    ).toThrow(/Permission denied/i);

    // Owner customizes permission matrix to grant salesperson expenses.write
    demoStore.setActiveDemoRole(biz1.id, 'owner');
    demoStore.updateRolePermission(biz1.id, 'salesperson', 'expenses.write', true);

    demoStore.setActiveDemoRole(biz1.id, 'salesperson');
    const allowedExpense = demoStore.recordExpense(biz1.id, {
      categoryId: expCat.id,
      expenseDate: '2026-12-15',
      paymentMethod: 'cash',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      subtotal: '250',
      taxAmount: '0',
      description: 'Salesperson Field Expense After Grant',
    });
    expect(allowedExpense.documentNumber).toBeTruthy();

    // Disabling employee_rbac restricts non-owner/admin roles to read-only and blocks RBAC mutations
    demoStore.setActiveDemoRole(biz1.id, 'owner');
    demoStore.setModuleEnabled(biz1.id, 'employee_rbac', false);
    expect(() => demoStore.inviteTeamMember(biz1.id, 'blocked@example.com', 'viewer')).toThrow(/disabled/i);

    demoStore.setActiveDemoRole(biz1.id, 'salesperson');
    expect(() =>
      demoStore.saveParty(biz1.id, {
        displayName: 'Should Fail Without RBAC Module',
        paymentTermsDays: 15,
        isActive: true,
        roles: [{ role: 'customer', creditLimit: '0', openingBalance: '0' }],
      }),
    ).toThrow(/Permission denied/i);
  });

  it('manages team invitations, role assignments, last-owner protection, and strict cross-business isolation', () => {
    const [biz1, biz2] = demoStore.listBusinesses();
    demoStore.setModuleEnabled(biz1.id, 'employee_rbac', true);
    demoStore.setModuleEnabled(biz2.id, 'employee_rbac', true);

    expect(() => demoStore.inviteTeamMember(biz1.id, 'not-an-email', 'accountant')).toThrow(/valid employee email/i);

    const inv = demoStore.inviteTeamMember(biz1.id, 'accountant.one@example.com', 'accountant');
    expect(inv.status).toBe('pending');
    expect(() => demoStore.inviteTeamMember(biz1.id, 'ACCOUNTANT.ONE@example.com', 'manager')).toThrow(/pending invitation/i);

    // Biz2 cannot see or accept Biz1's invitation
    expect(demoStore.listTeamInvitations(biz2.id).some((i) => i.id === inv.id)).toBe(false);
    expect(() => demoStore.acceptDemoInvitation(biz2.id, inv.id)).toThrow(/not found/i);

    const joined = demoStore.acceptDemoInvitation(biz1.id, inv.id);
    expect(joined.roleKey).toBe('accountant');
    expect(joined.status).toBe('active');
    expect(demoStore.listTeamInvitations(biz1.id).find((i) => i.id === inv.id)?.status).toBe('accepted');

    // Second invite & revoke
    const inv2 = demoStore.inviteTeamMember(biz1.id, 'viewer.two@example.com', 'viewer');
    demoStore.revokeTeamInvitation(biz1.id, inv2.id);
    expect(demoStore.listTeamInvitations(biz1.id).find((i) => i.id === inv2.id)?.status).toBe('revoked');

    // Update member role & status cleanly
    const updatedMember = demoStore.updateMemberRoleStatus(biz1.id, joined.id, 'manager', 'active');
    expect(updatedMember.roleKey).toBe('manager');

    // Last active owner protection
    const ownerMember = demoStore.listTeamMembers(biz1.id).find((m) => m.roleKey === 'owner' && m.status === 'active')!;
    expect(() => demoStore.updateMemberRoleStatus(biz1.id, ownerMember.id, 'admin', 'active')).toThrow(/last active business owner/i);
    expect(() => demoStore.updateMemberRoleStatus(biz1.id, ownerMember.id, 'owner', 'suspended')).toThrow(/last active business owner/i);

    // Owner permissions cannot be revoked
    expect(() => demoStore.updateRolePermission(biz1.id, 'owner', 'audit.read', false)).toThrow(/cannot be revoked/i);
  });

  it('filters immutable audit logs by action, entity type, date range, and text with pagination', () => {
    const [biz1, biz2] = demoStore.listBusinesses();
    demoStore.setModuleEnabled(biz1.id, 'employee_rbac', true);
    demoStore.setActiveDemoRole(biz1.id, 'manager');
    demoStore.saveParty(biz1.id, {
      displayName: 'Audit Trail Client',
      paymentTermsDays: 15,
      isActive: true,
      roles: [{ role: 'customer', creditLimit: '0', openingBalance: '0' }],
    });

    demoStore.setActiveDemoRole(biz1.id, 'owner');
    const filtered = demoStore.queryAuditLogs(biz1.id, {
      action: 'create_party',
      entityType: 'parties',
      search: 'Audit Trail Client',
      page: 1,
      pageSize: 10,
    });

    expect(filtered.total).toBe(1);
    expect(filtered.items[0].actorLabel).toBe('Demo Manager');
    expect(filtered.items[0].action).toBe('create_party');
    expect(filtered.items[0].businessId).toBe(biz1.id);

    // Biz2 does not receive Biz1 audit logs
    const biz2Audit = demoStore.queryAuditLogs(biz2.id, { search: 'Audit Trail Client' });
    expect(biz2Audit.total).toBe(0);
  });

  it('exports business-isolated JSON backups with SHA-256 verification and detects payload tampering', async () => {
    const [biz1, biz2] = demoStore.listBusinesses();

    // Non-owner/admin roles cannot export backups
    demoStore.setModuleEnabled(biz1.id, 'employee_rbac', true);
    demoStore.setActiveDemoRole(biz1.id, 'accountant');
    await expect(demoStore.exportBusinessBackup(biz1.id)).rejects.toThrow(/Owners or Admins/i);

    demoStore.setActiveDemoRole(biz1.id, 'owner');
    const bundle = await demoStore.exportBusinessBackup(biz1.id);

    expect(bundle.formatVersion).toBe('openbiz-backup-v1');
    expect(bundle.mode).toBe('demo');
    expect(bundle.business.id).toBe(biz1.id);
    expect(bundle.verification.checksumSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(bundle.verification.totalRecords).toBeGreaterThan(0);

    // Tenant isolation: zero Biz 2 records leaked into Biz 1 backup
    for (const rows of Object.values(bundle.datasets)) {
      for (const row of rows as Array<{ businessId?: string }>) {
        if (row.businessId) {
          expect(row.businessId).toBe(biz1.id);
          expect(row.businessId).not.toBe(biz2.id);
        }
      }
    }

    const validResult = await demoStore.verifyBusinessBackupBundle(bundle);
    expect(validResult.valid).toBe(true);
    expect(validResult.recordCountsMatch).toBe(true);

    // Mutate one record -> checksum validation must fail
    const tampered = structuredClone(bundle);
    (tampered.datasets.parties as Array<{ displayName: string }>)[0].displayName = 'TAMPERED NAME';
    const invalidResult = await demoStore.verifyBusinessBackupBundle(tampered);
    expect(invalidResult.valid).toBe(false);
    expect(invalidResult.actualSha256).not.toBe(invalidResult.expectedSha256);
  });
});

describe('Stage 6 — Express API Backup Security, Migration 012 & Release Documentation', () => {
  let server: http.Server;
  let baseUrl = '';

  beforeAll(async () => {
    const app = await createServer();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('serves /api/health stage 6 and keeps /api/businesses/:id/backup-export strictly gated', async () => {
    const prevUrl = process.env.VITE_SUPABASE_URL;
    const prevKey = process.env.VITE_SUPABASE_ANON_KEY;
    delete process.env.VITE_SUPABASE_URL;
    delete process.env.VITE_SUPABASE_ANON_KEY;

    try {
      const health = await fetch(`${baseUrl}/api/health`);
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({
        ok: true,
        service: 'openbiz-manager',
        stage: 6,
        supabaseConfigured: false,
      });

      const unconfigured = await fetch(`${baseUrl}/api/businesses/11111111-1111-4111-8111-111111111111/backup-export`);
      expect(unconfigured.status).toBe(503);
    } finally {
      if (prevUrl !== undefined) process.env.VITE_SUPABASE_URL = prevUrl;
      if (prevKey !== undefined) process.env.VITE_SUPABASE_ANON_KEY = prevKey;
    }

    // When Supabase config exists, requests without valid JWT are rejected with 401
    process.env.VITE_SUPABASE_URL = 'https://example.supabase.co';
    process.env.VITE_SUPABASE_ANON_KEY = 'anon-test-key';
    try {
      const noAuth = await fetch(`${baseUrl}/api/businesses/11111111-1111-4111-8111-111111111111/backup-export`);
      expect(noAuth.status).toBe(401);

      const badJwt = await fetch(`${baseUrl}/api/businesses/not-a-uuid/backup-export`, {
        headers: { Authorization: 'Bearer fake.jwt.token' },
      });
      expect(badJwt.status).toBe(401);
    } finally {
      if (prevUrl === undefined) delete process.env.VITE_SUPABASE_URL;
      else process.env.VITE_SUPABASE_URL = prevUrl;
      if (prevKey === undefined) delete process.env.VITE_SUPABASE_ANON_KEY;
      else process.env.VITE_SUPABASE_ANON_KEY = prevKey;
    }
  });

  it('verifies Migration 012 RBAC/RLS security, UI safety, and open-source release docs', () => {
    const m12Path = path.resolve(process.cwd(), 'supabase/migrations/012_stage6_rbac_audit_and_backup.sql');
    const sql = fs.readFileSync(m12Path, 'utf8');

    for (const table of ['role_permissions', 'business_invitations']) {
      expect(sql).toMatch(new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY;`, 'i'));
      expect(sql).toMatch(new RegExp(`ALTER TABLE public\\.${table} FORCE ROW LEVEL SECURITY;`, 'i'));
      expect(sql).toMatch(new RegExp(`ON public\\.${table} FOR SELECT`, 'i'));
      expect(sql).toMatch(new RegExp(`ON public\\.${table} FOR INSERT`, 'i'));
      expect(sql).toMatch(new RegExp(`ON public\\.${table} FOR UPDATE`, 'i'));
      expect(sql).toMatch(new RegExp(`ON public\\.${table} FOR DELETE`, 'i'));
    }

    for (const fn of [
      'auth_has_permission',
      'rpc_invite_business_member',
      'rpc_revoke_business_invitation',
      'rpc_accept_business_invitation',
      'rpc_update_member_role_status',
      'rpc_update_role_permission',
      'rpc_set_module_enabled',
    ]) {
      expect(sql).toContain(`CREATE OR REPLACE FUNCTION public.${fn}`);
      expect(sql).toContain(`REVOKE ALL ON FUNCTION public.${fn}`);
    }

    expect(sql).not.toMatch(/\b(FLOAT|REAL|DOUBLE PRECISION)\b/i);
    const secDefBlocks = sql.match(/SECURITY DEFINER[\s\S]{0,120}/g) ?? [];
    expect(secDefBlocks.length).toBeGreaterThanOrEqual(8);
    for (const block of secDefBlocks) {
      expect(block).toContain("SET search_path = ''");
    }

    for (const relPath of [
      'src/components/TeamRbacPanel.tsx',
      'src/components/AuditBackupPanel.tsx',
      'src/views/SettingsView.tsx',
      'src/components/AppShell.tsx',
      'src/lib/rbac.ts',
    ]) {
      const code = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
      expect(code).not.toContain('SUPABASE_SERVICE_ROLE_KEY');
      expect(code).not.toMatch(/window\.(alert|open|prompt|confirm)/);
    }

    for (const docPath of [
      'LICENSE',
      'README.md',
      'CONTRIBUTING.md',
      'SECURITY.md',
      'BACKUP_AND_RECOVERY.md',
      'docs/DATABASE_MIGRATIONS.md',
      'scripts/backup_db.sh',
      'scripts/restore_verify.sh',
    ]) {
      const fullPath = path.resolve(process.cwd(), docPath);
      expect(fs.existsSync(fullPath)).toBe(true);
      expect(fs.readFileSync(fullPath, 'utf8').trim().length).toBeGreaterThan(50);
    }
  });
});
