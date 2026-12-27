import fs from 'fs';
import http from 'http';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServer } from '../server';
import { demoStore } from '../src/data/demoStore';
import { createRepository } from '../src/data/repository';
import { escapeCsvCell } from '../src/lib/csvExport';
import { formatCurrency, getEffectiveDecimalPlaces, roundCurrency, roundToStorageString } from '../src/lib/currency';
import { MODULE_DEFINITIONS } from '../src/types/openbiz';

describe('Stage 1 — Currency Precision & Deterministic Rounding', () => {
  it('handles 0-decimal (JPY), 2-decimal (PKR/USD), and 3-decimal (KWD) currencies accurately', () => {
    expect(roundCurrency('100.5', 0, 'half_up').toString()).toBe('101');
    expect(roundCurrency('100.5', 0, 'half_even').toString()).toBe('100');
    expect(roundCurrency('101.5', 0, 'half_even').toString()).toBe('102');
    expect(roundCurrency('100.5', 0, 'half_down').toString()).toBe('100');

    expect(formatCurrency('12345', 'JPY', { roundingMode: 'half_up' })).toBe('¥ 12,345');
    expect(formatCurrency('500000', 'PKR')).toBe('Rs. 500,000.00');
    expect(formatCurrency('1250.555', 'USD', { roundingMode: 'half_up' })).toBe('$ 1,250.56');
    expect(formatCurrency('125.4565', 'KWD', { roundingMode: 'half_up' })).toBe('KD 125.457');
    expect(roundToStorageString('125.4565', 3, 'half_even')).toBe('125.456');
    expect(getEffectiveDecimalPlaces('KWD', null)).toBe(3);
    expect(getEffectiveDecimalPlaces('KWD', 2)).toBe(2);
  });

  it('escapes CSV values with commas, quotes, and newlines safely', () => {
    expect(escapeCsvCell(null)).toBe('');
    expect(escapeCsvCell('Acme Corp')).toBe('Acme Corp');
    expect(escapeCsvCell('Apex, "Supply" Co.')).toBe('"Apex, ""Supply"" Co."');
    expect(escapeCsvCell('Line 1\nLine 2')).toBe('"Line 1\nLine 2"');
  });
});

describe('Stage 1 — Demo Workspace Isolation, CRUD, Similarity, Settings & Modules', () => {
  beforeEach(() => {
    demoStore.reset();
  });

  it('creates a new business with explicit default module settings and configured currency', () => {
    const biz = demoStore.createBusiness({
      name: 'Kyoto Precision Co.',
      businessType: 'wholesale_and_services',
      countryCode: 'JP',
      timezone: 'Asia/Tokyo',
      defaultCurrency: 'JPY',
      roundingMode: 'half_up',
    });

    const snap = demoStore.getWorkspaceSnapshot(biz.id);
    expect(snap.business.defaultCurrency).toBe('JPY');

    const byKey = Object.fromEntries(snap.modules.map((m) => [m.moduleKey, m.isEnabled]));
    expect(byKey.core_crm_catalog).toBe(true);
    expect(byKey.sales_invoices).toBe(true);
    expect(byKey.sales_quotations).toBe(true);
    expect(byKey.payments).toBe(true);
    expect(byKey.purchases).toBe(true);
    expect(byKey.expenses).toBe(true);
    expect(byKey.projects).toBe(true);
    expect(byKey.salespeople).toBe(true);
    expect(byKey.employee_rbac).toBe(false);
  });

  it('enforces tenant isolation across businesses for parties, products, filters, assets, and taxes', () => {
    const businesses = demoStore.listBusinesses();
    expect(businesses.length).toBeGreaterThanOrEqual(2);
    const bizA = businesses[0];
    const bizB = businesses[1];

    const bizAParties = demoStore.queryParties(bizA.id, { role: 'all', pageSize: 50 }).items;
    const bizBParties = demoStore.queryParties(bizB.id, { role: 'all', pageSize: 50 }).items;

    expect(bizAParties.some((p) => p.businessId === bizB.id)).toBe(false);
    expect(bizBParties.some((p) => p.businessId === bizA.id)).toBe(false);

    // Cross-tenant mutation must fail
    expect(() => demoStore.deleteParty(bizA.id, bizBParties[0].id)).toThrow(/not found/i);

    const bizBProducts = demoStore.queryProducts(bizB.id, { pageSize: 50 }).items;
    expect(() => demoStore.deleteProduct(bizA.id, bizBProducts[0].id)).toThrow(/not found/i);

    // Saved filter presets are strictly isolated per business
    demoStore.saveFilterPreset(bizA.id, 'products', 'High Value', { minPrice: '5000' });
    expect(demoStore.listSavedFilters(bizA.id, 'products').length).toBe(1);
    expect(demoStore.listSavedFilters(bizB.id, 'products').length).toBe(0);
  });

  it('supports unified customer + vendor roles, editing, soft-delete archival, and CSV/filter queries', () => {
    const biz = demoStore.listBusinesses()[0];
    const dual = demoStore.saveParty(biz.id, {
      displayName: 'Unified Partner Corp',
      paymentTermsDays: 30,
      isActive: true,
      roles: [
        { role: 'customer', creditLimit: '250000', openingBalance: '0' },
        { role: 'vendor', creditLimit: '0', openingBalance: '0' },
      ],
    });

    const customers = demoStore.queryParties(biz.id, { role: 'customer', search: 'Unified Partner Corp' }).items;
    const vendors = demoStore.queryParties(biz.id, { role: 'vendor', search: 'Unified Partner Corp' }).items;
    expect(customers.map((c) => c.id)).toContain(dual.id);
    expect(vendors.map((v) => v.id)).toContain(dual.id);

    const updated = demoStore.saveParty(
      biz.id,
      {
        displayName: 'Unified Partner Corp Updated',
        paymentTermsDays: 45,
        isActive: true,
        roles: [{ role: 'customer', creditLimit: '300000', openingBalance: '0' }],
      },
      dual.id,
    );
    expect(updated.paymentTermsDays).toBe(45);

    demoStore.deleteParty(biz.id, dual.id);
    const afterArchive = demoStore.queryParties(biz.id, { role: 'all', status: 'all', search: 'Unified Partner' }).items;
    expect(afterArchive.length).toBe(0);
  });

  it('warns on similar products/services without blocking manual creation and supports price range filters', () => {
    const biz = demoStore.listBusinesses()[0];
    const matches = demoStore.findSimilarProducts(biz.id, 'Heavy-Duty Mounting Bracket');
    expect(matches.length).toBeGreaterThan(0);

    const skuMatches = demoStore.findSimilarProducts(biz.id, 'Completely Different Name', 'SUP-BRK-100');
    expect(skuMatches.length).toBeGreaterThan(0);

    const created = demoStore.saveProduct(biz.id, {
      itemType: 'product',
      name: 'Heavy-Duty Mounting Bracket V2',
      sku: 'SUP-BRK-102',
      defaultPrice: '4800',
      defaultCost: '3200',
      isActive: true,
    });
    expect(created.name).toBe('Heavy-Duty Mounting Bracket V2');

    const filtered = demoStore.queryProducts(biz.id, { minPrice: '10000', maxPrice: '15000' }).items;
    expect(filtered.every((p) => Number(p.defaultPrice) >= 10000 && Number(p.defaultPrice) <= 15000)).toBe(true);
  });

  it('updates business profile, tax rates, sequences, brand assets, notifications, and audit logs cleanly', () => {
    const biz = demoStore.listBusinesses()[0];
    demoStore.updateBusinessProfile(
      biz.id,
      { name: 'Apex Trading Updated', defaultCurrency: 'KWD' },
      { roundingMode: 'half_even', decimalPlacesOverride: 3 },
    );

    const tax = demoStore.upsertTaxRate(biz.id, {
      name: 'Luxury VAT',
      code: 'LVAT-20',
      ratePercent: '20',
      taxType: 'exclusive',
      isDefault: true,
      isActive: true,
    });
    expect(tax.code).toBe('LVAT-20');

    const snapBefore = demoStore.getWorkspaceSnapshot(biz.id);
    const invSeq = snapBefore.sequences.find((s) => s.documentType === 'invoice')!;
    demoStore.updateSequence(biz.id, invSeq.id, {
      prefix: 'APEX-INV-',
      nextNumber: 100,
      padding: 5,
      resetPolicy: 'monthly',
    });

    const asset = demoStore.saveAsset(biz.id, {
      assetType: 'logo',
      fileName: 'apex-logo.png',
      mimeType: 'image/png',
      fileSizeBytes: 1200,
      previewDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    });
    expect(asset.isActive).toBe(true);

    const notif = snapBefore.notifications[0];
    demoStore.markNotificationRead(biz.id, notif.id);

    const snapAfter = demoStore.getWorkspaceSnapshot(biz.id);
    expect(snapAfter.business.name).toBe('Apex Trading Updated');
    expect(snapAfter.business.defaultCurrency).toBe('KWD');
    expect(snapAfter.settings.roundingMode).toBe('half_even');
    expect(snapAfter.sequences.find((s) => s.id === invSeq.id)?.prefix).toBe('APEX-INV-');
    expect(snapAfter.assets.length).toBe(1);
    expect(snapAfter.notifications.find((n) => n.id === notif.id)?.readAt).not.toBeNull();
    expect(snapAfter.auditLogs.length).toBeGreaterThan(snapBefore.auditLogs.length);

    demoStore.removeAsset(biz.id, asset.id);
    expect(demoStore.getWorkspaceSnapshot(biz.id).assets.length).toBe(0);
  });

  it('preserves historical data and blocks new writes when disabling an optional module', () => {
    const biz = demoStore.listBusinesses()[0];
    demoStore.setModuleEnabled(biz.id, 'salespeople', true);
    const sp = demoStore.saveSalesperson(biz.id, {
      name: 'Ayesha Khan',
      email: 'ayesha@apextrading.example',
      commissionRate: '3.5',
      isActive: true,
    });

    demoStore.setModuleEnabled(biz.id, 'salespeople', false);

    // Writes and deletes blocked while disabled
    expect(() =>
      demoStore.saveSalesperson(biz.id, {
        name: 'Blocked Rep',
        commissionRate: '2',
        isActive: true,
      }),
    ).toThrow(/disabled/i);
    expect(() => demoStore.deleteSalesperson(biz.id, sp.id)).toThrow(/disabled/i);

    // Re-enabling preserves all historical data
    demoStore.setModuleEnabled(biz.id, 'salespeople', true);
    const list = demoStore.querySalespeople(biz.id, { status: 'all' }).items;
    expect(list.some((item) => item.id === sp.id)).toBe(true);

    // Core modules cannot be disabled
    const coreDef = MODULE_DEFINITIONS.find((m) => m.isCore)!;
    expect(() => demoStore.setModuleEnabled(biz.id, coreDef.key, false)).toThrow(/cannot be disabled/i);
  });

  it('fails closed in live repository mode when Supabase credentials are absent', async () => {
    const liveRepo = createRepository('live');
    await expect(liveRepo.listBusinesses()).rejects.toThrow(/not configured/i);
  });
});

describe('Stage 1 — Express API Health, Auth Guard & Stage 2 PDF 501 Stub', () => {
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

  it('serves /api/health with Stage 1 status and fails closed on protected endpoints when Supabase is unconfigured', async () => {
    const prevUrl = process.env.VITE_SUPABASE_URL;
    const prevKey = process.env.VITE_SUPABASE_ANON_KEY;
    delete process.env.VITE_SUPABASE_URL;
    delete process.env.VITE_SUPABASE_ANON_KEY;

    try {
      const healthRes = await fetch(`${baseUrl}/api/health`);
      expect(healthRes.status).toBe(200);
      const healthBody = await healthRes.json();
      expect(healthBody).toEqual({
        ok: true,
        service: 'openbiz-manager',
        stage: 6,
        supabaseConfigured: false,
      });

      const verifyRes = await fetch(`${baseUrl}/api/businesses/11111111-1111-4111-8111-111111111111/verify-access`, {
        method: 'POST',
      });
      expect(verifyRes.status).toBe(503);

      const pdfRes = await fetch(`${baseUrl}/api/documents/invoice/11111111-1111-4111-8111-111111111111/pdf`, {
        method: 'POST',
      });
      expect(pdfRes.status).toBe(503);

      const backupRes = await fetch(`${baseUrl}/api/businesses/11111111-1111-4111-8111-111111111111/backup-export`);
      expect(backupRes.status).toBe(503);
    } finally {
      if (prevUrl !== undefined) process.env.VITE_SUPABASE_URL = prevUrl;
      if (prevKey !== undefined) process.env.VITE_SUPABASE_ANON_KEY = prevKey;
    }
  });

  it('requires Bearer token on protected endpoints when Supabase env vars are present', async () => {
    const prevUrl = process.env.VITE_SUPABASE_URL;
    const prevKey = process.env.VITE_SUPABASE_ANON_KEY;
    process.env.VITE_SUPABASE_URL = 'https://example.supabase.co';
    process.env.VITE_SUPABASE_ANON_KEY = 'anon-test-key';

    try {
      const verifyNoAuth = await fetch(`${baseUrl}/api/businesses/11111111-1111-4111-8111-111111111111/verify-access`, {
        method: 'POST',
      });
      expect(verifyNoAuth.status).toBe(401);

      const pdfNoAuth = await fetch(`${baseUrl}/api/documents/invoice/11111111-1111-4111-8111-111111111111/pdf`, {
        method: 'POST',
      });
      expect(pdfNoAuth.status).toBe(401);

      const backupNoAuth = await fetch(`${baseUrl}/api/businesses/11111111-1111-4111-8111-111111111111/backup-export`);
      expect(backupNoAuth.status).toBe(401);
    } finally {
      if (prevUrl === undefined) delete process.env.VITE_SUPABASE_URL;
      else process.env.VITE_SUPABASE_URL = prevUrl;
      if (prevKey === undefined) delete process.env.VITE_SUPABASE_ANON_KEY;
      else process.env.VITE_SUPABASE_ANON_KEY = prevKey;
    }
  });
});

describe('Stage 1 — PostgreSQL Migration Security, Constraints & Frontend Boundaries', () => {
  const migrationsDir = path.resolve(process.cwd(), 'supabase/migrations');
  const sqlFiles = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  const sqlByFile = Object.fromEntries(
    sqlFiles.map((f) => [f, fs.readFileSync(path.join(migrationsDir, f), 'utf8')]),
  );
  const fullSql = Object.values(sqlByFile).join('\n');

  const stage1BusinessOwnedTables = [
    'businesses',
    'business_settings',
    'business_modules',
    'business_memberships',
    'tax_rates',
    'document_templates',
    'document_assets',
    'document_sequences',
    'custom_fields',
    'saved_filters',
    'notifications',
    'audit_logs',
    'parties',
    'party_roles',
    'party_addresses',
    'product_categories',
    'units',
    'products',
    'salespeople',
  ];

  it('enables and forces RLS with SELECT/INSERT/UPDATE/DELETE policies on every Stage 1 business-owned table', () => {
    for (const table of stage1BusinessOwnedTables) {
      expect(fullSql).toMatch(new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY;`, 'i'));
      expect(fullSql).toMatch(new RegExp(`ALTER TABLE public\\.${table} FORCE ROW LEVEL SECURITY;`, 'i'));
      expect(fullSql).toMatch(new RegExp(`ON public\\.${table} FOR SELECT`, 'i'));
      expect(fullSql).toMatch(new RegExp(`ON public\\.${table} FOR INSERT`, 'i'));
      expect(fullSql).toMatch(new RegExp(`ON public\\.${table} FOR UPDATE`, 'i'));
      expect(fullSql).toMatch(new RegExp(`ON public\\.${table} FOR DELETE`, 'i'));
    }
  });

  it('uses column-scoped ON DELETE SET NULL on composite FKs, blocks core module disabling, and guards storage UUID casts', () => {
    const m3 = sqlByFile['003_stage1_master_records.sql'];
    expect(m3).toContain('ON DELETE SET NULL (parent_id)');
    expect(m3).toContain('ON DELETE SET NULL (category_id)');
    expect(m3).toContain('ON DELETE SET NULL (unit_id)');
    expect(m3).toContain('ON DELETE SET NULL (default_tax_rate_id)');
    expect(m3).toContain('ON DELETE SET NULL (membership_id)');

    const m4 = sqlByFile['004_stage1_rls_and_functions.sql'];
    expect(m4).toContain('CREATE TRIGGER trg_prevent_core_module_disable');
    expect(m4).toContain('CREATE OR REPLACE FUNCTION public.prevent_core_module_disable()');
    expect(m4).toContain("WHEN pg_catalog.split_part(name, '/', 1) ~*");
  });

  it('uses NUMERIC exclusively (zero FLOAT/REAL/DOUBLE PRECISION) and pins search_path on all SECURITY DEFINER functions', () => {
    expect(fullSql).not.toMatch(/\b(FLOAT|REAL|DOUBLE PRECISION)\b/i);

    const secDefBlocks = fullSql.match(/SECURITY DEFINER[\s\S]{0,120}/g) ?? [];
    expect(secDefBlocks.length).toBeGreaterThanOrEqual(5);
    for (const block of secDefBlocks) {
      expect(block).toMatch(/SET search_path = ''|SET search_path TO 'pg_catalog'/);
    }
  });

  it('keeps SUPABASE_SERVICE_ROLE_KEY and window.alert/open/prompt out of frontend src/, and disables HMR safely', () => {
    const srcDir = path.resolve(process.cwd(), 'src');
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? walk(full) : [full];
      });

    for (const file of walk(srcDir)) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toContain('SUPABASE_SERVICE_ROLE_KEY');
      expect(content).not.toMatch(/\bwindow\.(alert|open|prompt)\b/);
    }

    const viteCfg = fs.readFileSync(path.resolve(process.cwd(), 'vite.config.ts'), 'utf8');
    const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
    expect(viteCfg).toContain('hmr: false');
    expect(viteCfg).toContain('navigateFallbackDenylist');
    expect(serverSrc).toContain('hmr: false');
  });
});
