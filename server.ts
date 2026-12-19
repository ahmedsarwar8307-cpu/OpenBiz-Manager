import crypto from 'crypto';
import express, { type Request, type Response, type NextFunction } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createClient } from '@supabase/supabase-js';
import { renderSalesDocumentPdf, type PdfRenderPayload } from './server/pdfRenderer.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getSupabaseEnv() {
  return {
    url: process.env.VITE_SUPABASE_URL?.trim() || '',
    anonKey: process.env.VITE_SUPABASE_ANON_KEY?.trim() || '',
  };
}

interface AuthenticatedRequest extends Request {
  userToken?: string;
  userId?: string;
}

/**
 * Verifies user identity via Supabase Auth using the public anon key and caller's Bearer JWT.
 * Never uses service-role credentials for ordinary user verification or CRUD.
 */
async function requireAuthenticatedUser(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const { url: supabaseUrl, anonKey: supabaseAnonKey } = getSupabaseEnv();
  if (!supabaseUrl || !supabaseAnonKey) {
    return res.status(503).json({
      error: 'Supabase authentication is not configured on the server.',
    });
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing or invalid Authorization Bearer token.' });
  }

  const token = authHeader.slice('Bearer '.length).trim();
  const userClient = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data, error } = await userClient.auth.getUser(token);
  if (error || !data.user) {
    return res.status(401).json({ error: 'Invalid or expired authentication session.' });
  }

  req.userToken = token;
  req.userId = data.user.id;
  return next();
}

export async function createServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '10mb' }));
  app.use((err: Error & { type?: string; status?: number }, _req: Request, res: Response, next: NextFunction) => {
    if (err?.type === 'entity.too.large' || err?.status === 413) {
      return res.status(413).json({ error: 'Request payload exceeds the 10 MB limit.' });
    }
    if (err instanceof SyntaxError && err?.status === 400) {
      return res.status(400).json({ error: 'Malformed JSON request payload.' });
    }
    return next(err);
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    const { url, anonKey } = getSupabaseEnv();
    res.json({
      ok: true,
      service: 'openbiz-manager',
      stage: 6,
      supabaseConfigured: Boolean(url && anonKey),
    });
  });

  // Protected business access verification endpoint (uses caller JWT + RLS, not service-role)
  app.post('/api/businesses/:businessId/verify-access', requireAuthenticatedUser, async (req: AuthenticatedRequest, res: Response) => {
    const businessId = String(req.params.businessId || '');
    if (!UUID_RE.test(businessId)) {
      return res.status(400).json({ error: 'Invalid business UUID format.' });
    }

    const { url: supabaseUrl, anonKey: supabaseAnonKey } = getSupabaseEnv();
    const userClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: `Bearer ${req.userToken}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data, error } = await userClient
      .from('business_memberships')
      .select('business_id, role_key, status')
      .eq('business_id', businessId)
      .eq('user_id', req.userId!)
      .eq('status', 'active')
      .maybeSingle();

    if (error) {
      return res.status(403).json({ error: 'Business membership check failed.' });
    }
    if (!data) {
      return res.status(403).json({ error: 'Access denied for the requested business.' });
    }
    return res.json({ authorized: true, membership: data });
  });

  // Protected manual business JSON backup export (caller JWT + RLS; owner/admin only; no service-role)
  app.get('/api/businesses/:businessId/backup-export', requireAuthenticatedUser, async (req: AuthenticatedRequest, res: Response) => {
    const businessId = String(req.params.businessId || '');
    if (!UUID_RE.test(businessId)) {
      return res.status(400).json({ error: 'Invalid business UUID format.' });
    }

    const { url: supabaseUrl, anonKey: supabaseAnonKey } = getSupabaseEnv();
    const userClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: `Bearer ${req.userToken}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: membership, error: memErr } = await userClient
      .from('business_memberships')
      .select('role_key, status')
      .eq('business_id', businessId)
      .eq('user_id', req.userId!)
      .eq('status', 'active')
      .maybeSingle();

    if (memErr || !membership || (membership.role_key !== 'owner' && membership.role_key !== 'admin')) {
      return res.status(403).json({ error: 'Only active business Owners or Admins can export business backups.' });
    }

    const [
      bizRes,
      setRes,
      modRes,
      taxRes,
      seqRes,
      tmplRes,
      assetRes,
      catRes,
      expCatRes,
      unitRes,
      partyRes,
      prodRes,
      prodTaxRes,
      spRes,
      quotRes,
      invRes,
      docFileRes,
      payRes,
      refRes,
      cnRes,
      billRes,
      vpRes,
      vRefRes,
      expRes,
      dailyRegRes,
      projRes,
      projInvRes,
      projCostRes,
      projExpRes,
      projDocRes,
      memRes,
      invitRes,
      permRes,
      auditRes,
    ] = await Promise.all([
      userClient.from('businesses').select('*').eq('id', businessId).single(),
      userClient.from('business_settings').select('*').eq('business_id', businessId).single(),
      userClient.from('business_modules').select('*').eq('business_id', businessId),
      userClient.from('tax_rates').select('*').eq('business_id', businessId),
      userClient.from('document_sequences').select('*').eq('business_id', businessId),
      userClient.from('document_templates').select('*').eq('business_id', businessId),
      userClient.from('document_assets').select('*').eq('business_id', businessId),
      userClient.from('product_categories').select('*').eq('business_id', businessId),
      userClient.from('expense_categories').select('*').eq('business_id', businessId),
      userClient.from('units').select('*').eq('business_id', businessId),
      userClient.from('parties').select('*, party_roles(*), party_addresses(*)').eq('business_id', businessId).limit(5000),
      userClient.from('products').select('*').eq('business_id', businessId).limit(5000),
      userClient.from('product_default_taxes').select('*').eq('business_id', businessId).limit(10000),
      userClient.from('salespeople').select('*').eq('business_id', businessId).limit(1000),
      userClient.from('quotations').select('*, quotation_items(*, quotation_item_taxes(*))').eq('business_id', businessId).limit(5000),
      userClient.from('invoices').select('*, invoice_items(*, invoice_item_taxes(*))').eq('business_id', businessId).limit(5000),
      userClient.from('document_files').select('*').eq('business_id', businessId).limit(5000),
      userClient.from('payments').select('*, payment_allocations(*)').eq('business_id', businessId).limit(5000),
      userClient.from('payment_refunds').select('*, refund_allocations(*)').eq('business_id', businessId).limit(5000),
      userClient.from('credit_notes').select('*').eq('business_id', businessId).limit(5000),
      userClient.from('purchase_bills').select('*, purchase_bill_items(*, purchase_bill_item_taxes(*))').eq('business_id', businessId).limit(5000),
      userClient.from('vendor_payments').select('*, vendor_payment_allocations(*)').eq('business_id', businessId).limit(5000),
      userClient.from('vendor_payment_refunds').select('*, vendor_refund_allocations(*)').eq('business_id', businessId).limit(5000),
      userClient.from('expenses').select('*').eq('business_id', businessId).limit(5000),
      userClient.from('daily_expense_registers').select('*').eq('business_id', businessId).limit(5000),
      userClient.from('projects').select('*').eq('business_id', businessId).limit(2000),
      userClient.from('project_invoices').select('*').eq('business_id', businessId).limit(5000),
      userClient.from('project_costs').select('*').eq('business_id', businessId).limit(5000),
      userClient.from('project_expenses').select('*').eq('business_id', businessId).limit(5000),
      userClient.from('project_documents').select('*').eq('business_id', businessId).limit(5000),
      userClient.from('business_memberships').select('*').eq('business_id', businessId),
      userClient.from('business_invitations').select('*').eq('business_id', businessId),
      userClient.from('role_permissions').select('*').eq('business_id', businessId),
      userClient.from('audit_logs').select('*').eq('business_id', businessId).order('created_at', { ascending: false }).limit(5000),
    ]);

    if (bizRes.error || setRes.error) {
      return res.status(400).json({ error: 'Failed to read business record for backup export.' });
    }

    const datasets: Record<string, unknown[]> = {
      businessSettings: setRes.data ? [setRes.data] : [],
      businessModules: modRes.data ?? [],
      taxRates: taxRes.data ?? [],
      documentSequences: seqRes.data ?? [],
      documentTemplates: tmplRes.data ?? [],
      documentAssets: assetRes.data ?? [],
      productCategories: catRes.data ?? [],
      expenseCategories: expCatRes.data ?? [],
      units: unitRes.data ?? [],
      parties: partyRes.data ?? [],
      products: prodRes.data ?? [],
      productDefaultTaxes: prodTaxRes.data ?? [],
      salespeople: spRes.data ?? [],
      quotations: quotRes.data ?? [],
      invoices: invRes.data ?? [],
      documentFiles: docFileRes.data ?? [],
      payments: payRes.data ?? [],
      paymentRefunds: refRes.data ?? [],
      creditNotes: cnRes.data ?? [],
      purchaseBills: billRes.data ?? [],
      vendorPayments: vpRes.data ?? [],
      vendorPaymentRefunds: vRefRes.data ?? [],
      expenses: expRes.data ?? [],
      dailyExpenseRegisters: dailyRegRes.data ?? [],
      projects: projRes.data ?? [],
      projectInvoices: projInvRes.data ?? [],
      projectCosts: projCostRes.data ?? [],
      projectExpenses: projExpRes.data ?? [],
      projectDocuments: projDocRes.data ?? [],
      memberships: memRes.data ?? [],
      invitations: invitRes.data ?? [],
      rolePermissions: permRes.data ?? [],
      auditLogs: auditRes.data ?? [],
    };

    const storageManifest = [
      ...(assetRes.data ?? []).map((a) => ({
        bucket: 'business-assets',
        storagePath: a.storage_path,
        fileName: a.file_name,
        mimeType: a.mime_type,
        fileSizeBytes: Number(a.file_size_bytes || 0),
        sha256Hex: null,
      })),
      ...(docFileRes.data ?? []).map((f) => ({
        bucket: 'document-pdfs',
        storagePath: f.storage_path,
        fileName: f.file_name,
        mimeType: f.mime_type,
        fileSizeBytes: Number(f.file_size_bytes || 0),
        sha256Hex: f.sha256_hex ?? null,
      })),
      ...(expRes.data ?? [])
        .filter((e) => Boolean(e.receipt_storage_path))
        .map((e) => ({
          bucket: 'expense-receipts',
          storagePath: e.receipt_storage_path,
          fileName: e.receipt_file_name || 'receipt',
          mimeType: 'application/octet-stream',
          fileSizeBytes: 0,
          sha256Hex: null,
        })),
    ];

    const recordCounts: Record<string, number> = {};
    let totalRecords = 0;
    for (const [key, rows] of Object.entries(datasets)) {
      recordCounts[key] = rows.length;
      totalRecords += rows.length;
    }

    const canonicalPayload = JSON.stringify({
      formatVersion: 'openbiz-backup-v1',
      businessId,
      datasets,
      storageManifest,
    });
    const checksumSha256 = crypto.createHash('sha256').update(canonicalPayload).digest('hex');

    await userClient.from('audit_logs').insert({
      business_id: businessId,
      actor_user_id: req.userId,
      action: 'export_business_backup',
      entity_type: 'businesses',
      entity_id: businessId,
      after_json: { totalRecords, checksumSha256 },
    });

    return res.json({
      formatVersion: 'openbiz-backup-v1',
      mode: 'live',
      exportedAt: new Date().toISOString(),
      business: {
        id: bizRes.data.id,
        name: bizRes.data.name,
        legalName: bizRes.data.legal_name,
        businessType: bizRes.data.business_type,
        email: bizRes.data.email,
        phone: bizRes.data.phone,
        website: bizRes.data.website,
        taxRegistrationNo: bizRes.data.tax_registration_no,
        countryCode: bizRes.data.country_code,
        timezone: bizRes.data.timezone,
        defaultCurrency: bizRes.data.default_currency,
        status: bizRes.data.status,
        createdAt: bizRes.data.created_at,
        updatedAt: bizRes.data.updated_at,
      },
      datasets,
      storageManifest,
      verification: {
        checksumSha256,
        recordCounts,
        totalRecords,
      },
    });
  });

  // Explicit Demo Workspace PDF rendering endpoint (isolated from Supabase; validates payload & uses pdfkit)
  app.post('/api/demo/documents/:type/:id/pdf', async (req: Request, res: Response) => {
    const docType = String(req.params.type || '');
    const docId = String(req.params.id || '');
    if (docType !== 'quotation' && docType !== 'invoice') {
      return res.status(400).json({ error: 'Unsupported document type for PDF generation.' });
    }
    if (!docId || docId.length > 120) {
      return res.status(400).json({ error: 'Invalid document ID.' });
    }

    const body = req.body as Partial<PdfRenderPayload> | undefined;
    if (!body || !body.business?.name || !body.party?.displayName || !Array.isArray(body.items) || body.items.length === 0) {
      return res.status(400).json({ error: 'Incomplete demo document payload for PDF generation.' });
    }

    try {
      const pdfBuffer = await renderSalesDocumentPdf({
        ...body,
        documentType: docType,
      } as PdfRenderPayload);
      const sha256 = crypto.createHash('sha256').update(pdfBuffer).digest('hex');
      const safeFileName = `${(body.documentNumber || `${docType}-${docId}`).replace(/[^A-Za-z0-9_-]/g, '_')}.pdf`;

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFileName}"`);
      res.setHeader('X-Document-Sha256', sha256);
      return res.status(200).send(pdfBuffer);
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to render Demo PDF.',
      });
    }
  });

  // Live Supabase authenticated server-side PDF generation (user-scoped RLS + Storage persistence)
  app.post('/api/documents/:type/:id/pdf', requireAuthenticatedUser, async (req: AuthenticatedRequest, res: Response) => {
    const docType = String(req.params.type || '');
    const docId = String(req.params.id || '');
    if (docType !== 'quotation' && docType !== 'invoice') {
      return res.status(400).json({ error: 'Unsupported document type.' });
    }
    if (!UUID_RE.test(docId)) {
      return res.status(400).json({ error: 'Invalid document UUID format.' });
    }

    const { url: supabaseUrl, anonKey: supabaseAnonKey } = getSupabaseEnv();
    const userClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: `Bearer ${req.userToken}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const headerTable = docType === 'invoice' ? 'invoices' : 'quotations';
    const itemsTable = docType === 'invoice' ? 'invoice_items' : 'quotation_items';
    const itemTaxesTable = docType === 'invoice' ? 'invoice_item_taxes' : 'quotation_item_taxes';
    const fkCol = docType === 'invoice' ? 'invoice_id' : 'quotation_id';

    const { data: docRow, error: docErr } = await userClient
      .from(headerTable)
      .select('*')
      .eq('id', docId)
      .maybeSingle();

    if (docErr) {
      return res.status(403).json({ error: docErr.message });
    }
    if (!docRow) {
      return res.status(404).json({ error: 'Document not found or access denied.' });
    }

    const businessId = String(docRow.business_id);
    const [itemsRes, taxRes, bizRes, setRes, partyRes, currRes, tmplRes, assetsRes] = await Promise.all([
      userClient
        .from(itemsTable)
        .select(`*, ${itemTaxesTable}(*)`)
        .eq('business_id', businessId)
        .eq(fkCol, docId)
        .order('line_order'),
      userClient
        .from('document_tax_lines')
        .select('*')
        .eq('business_id', businessId)
        .eq('document_type', docType)
        .eq('document_id', docId)
        .order('calculation_order', { ascending: true }),
      userClient.from('businesses').select('*').eq('id', businessId).single(),
      userClient.from('business_settings').select('*').eq('business_id', businessId).single(),
      docRow.party_id
        ? userClient.from('parties').select('*').eq('id', docRow.party_id).eq('business_id', businessId).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      userClient.from('currencies').select('*').eq('code', docRow.transaction_currency).single(),
      userClient.from('document_templates').select('*').eq('business_id', businessId).eq('document_type', docType).eq('is_default', true).maybeSingle(),
      userClient.from('document_assets').select('*').eq('business_id', businessId).eq('is_active', true),
    ]);

    if (itemsRes.error || bizRes.error || setRes.error || partyRes.error) {
      return res.status(400).json({ error: 'Failed to load document details for PDF generation.' });
    }

    const bizSnap = (docRow.business_snapshot as Record<string, string | null> | null) ?? null;
    const partySnap = (docRow.party_snapshot as Record<string, string | null> | null) ?? null;
    const recipientSnap = (docRow.recipient_snapshot as Record<string, string | null> | null) ?? null;
    const tmpl = tmplRes.data;
    const layoutKey = (tmpl?.layout_key as PdfRenderPayload['template']['layoutKey']) || 'classic_ledger';
    const decimals = setRes.data.decimal_places_override ?? currRes.data?.decimal_places ?? 2;

    // Load active brand assets via user-scoped Supabase Storage client (respects storage RLS)
    const assetDataUrls: Record<string, string | null> = { logo: null, letterhead: null, e_stamp: null, signature: null };
    for (const asset of assetsRes.data ?? []) {
      const { data: blobData } = await userClient.storage.from('business-assets').download(asset.storage_path);
      if (blobData) {
        const arrBuf = await blobData.arrayBuffer();
        const b64 = Buffer.from(arrBuf).toString('base64');
        assetDataUrls[asset.asset_type] = `data:${asset.mime_type};base64,${b64}`;
      }
    }

    let livePaymentSummary: PdfRenderPayload['paymentSummary'] | undefined;
    if (docType === 'invoice' && String(docRow.status) === 'issued') {
      const [balRes, allocRes] = await Promise.all([
        userClient
          .from('v_invoice_balances')
          .select('*')
          .eq('business_id', businessId)
          .eq('invoice_id', docId)
          .maybeSingle(),
        userClient
          .from('payment_allocations')
          .select('id, allocated_amount, payments!inner(id, document_number, payment_date, payment_method, reference_no, status)')
          .eq('business_id', businessId)
          .eq('invoice_id', docId),
      ]);

      const allocRows = (allocRes.data ?? []) as Array<{
        id: string;
        allocated_amount: string | number;
        payments:
          | {
              id: string;
              document_number: string;
              payment_date: string;
              payment_method: string;
              reference_no: string | null;
              status: string;
            }
          | Array<{
              id: string;
              document_number: string;
              payment_date: string;
              payment_method: string;
              reference_no: string | null;
              status: string;
            }>;
      }>;

      const allocIds = allocRows.map((a) => a.id);
      const refundedByAlloc = new Map<string, number>();
      if (allocIds.length > 0) {
        const { data: refAllocRows } = await userClient
          .from('refund_allocations')
          .select('payment_allocation_id, refund_amount, payment_refunds!inner(status)')
          .eq('business_id', businessId)
          .in('payment_allocation_id', allocIds);
        for (const ra of (refAllocRows ?? []) as Array<{
          payment_allocation_id: string;
          refund_amount: string | number;
          payment_refunds: { status: string } | Array<{ status: string }>;
        }>) {
          const refObj = Array.isArray(ra.payment_refunds) ? ra.payment_refunds[0] : ra.payment_refunds;
          if (refObj?.status === 'recorded') {
            refundedByAlloc.set(
              ra.payment_allocation_id,
              (refundedByAlloc.get(ra.payment_allocation_id) ?? 0) + Number(ra.refund_amount || 0),
            );
          }
        }
      }

      const receipts = allocRows
        .map((a) => {
          const pay = Array.isArray(a.payments) ? a.payments[0] : a.payments;
          if (!pay || pay.status !== 'recorded') return null;
          const refunded = refundedByAlloc.get(a.id) ?? 0;
          const netAllocated = Math.max(0, Number(a.allocated_amount || 0) - refunded);
          if (netAllocated <= 0) return null;
          return {
            paymentNumber: String(pay.document_number),
            paymentDate: String(pay.payment_date),
            paymentMethod: String(pay.payment_method),
            referenceNo: pay.reference_no ? String(pay.reference_no) : null,
            allocatedAmount: Number(a.allocated_amount || 0).toFixed(Number(decimals)),
            refundedAmount: refunded.toFixed(Number(decimals)),
            netAllocatedAmount: netAllocated.toFixed(Number(decimals)),
          };
        })
        .filter((r): r is NonNullable<typeof r> => Boolean(r))
        .sort((a, b) => a.paymentDate.localeCompare(b.paymentDate) || a.paymentNumber.localeCompare(b.paymentNumber));

      const bal = balRes.data;
      livePaymentSummary = {
        paymentStatus: bal ? String(bal.derived_payment_status) : 'unpaid',
        finalPayable: String(docRow.grand_total),
        netAmountPaid: bal ? String(bal.net_amount_paid) : '0',
        creditApplied: bal ? String(bal.credit_applied) : '0',
        balanceDue: bal ? String(bal.balance_due) : String(docRow.grand_total),
        receipts,
      };
    }

    const docNumber = String(docRow.document_number || `DRAFT-${docId.slice(0, 8).toUpperCase()}`);
    const tmplHeader = (tmpl?.header_config as Record<string, unknown> | null) ?? {};
    const tmplFooter = (tmpl?.footer_config as Record<string, unknown> | null) ?? {};
    const payload: PdfRenderPayload = {
      documentType: docType,
      documentNumber: docNumber,
      statusLabel: String(docRow.status),
      issueDate: String(docRow.issue_date),
      secondaryDateLabel: docType === 'invoice' ? 'Due Date' : 'Valid Until',
      secondaryDate: docType === 'invoice' ? (docRow.due_date ? String(docRow.due_date) : null) : (docRow.expiry_date ? String(docRow.expiry_date) : null),
      transactionCurrency: String(docRow.transaction_currency),
      baseCurrency: String(docRow.base_currency),
      exchangeRate: String(docRow.exchange_rate),
      decimalPlaces: Number(decimals),
      roundingMode: setRes.data.rounding_mode,
      subtotal: String(docRow.subtotal),
      discountTotal: String(docRow.discount_total),
      taxableAmount: docRow.taxable_amount != null ? String(docRow.taxable_amount) : String(docRow.subtotal),
      additionalTaxTotal: docRow.additional_tax_total != null ? String(docRow.additional_tax_total) : undefined,
      grossTotal: docRow.gross_total != null ? String(docRow.gross_total) : undefined,
      withholdingTotal: docRow.withholding_total != null ? String(docRow.withholding_total) : undefined,
      taxTotal: String(docRow.tax_total),
      grandTotal: String(docRow.grand_total),
      baseGrandTotal: String(docRow.base_grand_total),
      notes: docRow.notes,
      terms: docRow.terms,
      template: {
        layoutKey,
        showLogo: tmpl?.show_logo ?? true,
        showLetterhead: tmpl?.show_letterhead ?? false,
        showStamp: tmpl?.show_stamp ?? false,
        showSignature: tmpl?.show_signature ?? false,
        headerConfig: {
          customHeading: typeof tmplHeader.customHeading === 'string' ? tmplHeader.customHeading : '',
          subtitleText: typeof tmplHeader.subtitleText === 'string' ? tmplHeader.subtitleText : '',
          showTaxId: tmplHeader.showTaxId !== false,
          showContact: tmplHeader.showContact !== false,
          showCountry: tmplHeader.showCountry !== false,
        },
        footerConfig: {
          footerText: typeof tmplFooter.footerText === 'string' ? tmplFooter.footerText : '',
          showPageNumbers: tmplFooter.showPageNumbers !== false,
        },
        marginTopMm: Number(tmpl?.margin_top_mm ?? 15),
        marginRightMm: Number(tmpl?.margin_right_mm ?? 15),
        marginBottomMm: Number(tmpl?.margin_bottom_mm ?? 15),
        marginLeftMm: Number(tmpl?.margin_left_mm ?? 15),
        stampPlacement: (tmpl?.stamp_placement as PdfRenderPayload['template']['stampPlacement']) ?? 'totals_left',
        signaturePlacement: (tmpl?.signature_placement as PdfRenderPayload['template']['signaturePlacement']) ?? 'totals_right',
      },
      business: {
        name: bizSnap?.name || bizRes.data.name,
        legalName: bizSnap?.legalName ?? bizRes.data.legal_name,
        email: bizSnap?.email ?? bizRes.data.email,
        phone: bizSnap?.phone ?? bizRes.data.phone,
        website: bizSnap?.website ?? bizRes.data.website,
        taxRegistrationNo: bizSnap?.taxRegistrationNo ?? bizRes.data.tax_registration_no,
        addressLine1: bizSnap?.addressLine1 ?? setRes.data.address_line1,
        city: bizSnap?.city ?? setRes.data.city,
        postalCode: bizSnap?.postalCode ?? setRes.data.postal_code,
        countryCode: bizSnap?.countryCode || bizRes.data.country_code,
      },
      party: {
        displayName: partySnap?.displayName || partyRes.data?.display_name || recipientSnap?.displayName || 'Customer',
        legalName: partySnap?.legalName ?? partyRes.data?.legal_name ?? recipientSnap?.legalName ?? null,
        email: partySnap?.email ?? partyRes.data?.email ?? recipientSnap?.email ?? null,
        phone: partySnap?.phone ?? partyRes.data?.phone ?? recipientSnap?.phone ?? null,
        taxId: partySnap?.taxId ?? partyRes.data?.tax_id ?? recipientSnap?.taxId ?? null,
        billingAddress: partySnap?.billingAddress ?? recipientSnap?.billingAddress ?? null,
        isOneTimeRecipient: !docRow.party_id,
      },
      items: (itemsRes.data ?? []).map((it) => {
        const rawItemTaxes = Array.isArray((it as Record<string, unknown>)[itemTaxesTable])
          ? ((it as Record<string, unknown>)[itemTaxesTable] as Array<Record<string, unknown>>)
          : [];
        rawItemTaxes.sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0));
        return {
          description: String(it.description),
          sku: it.sku ? String(it.sku) : null,
          quantity: String(it.quantity),
          unitSymbol: it.unit_symbol ? String(it.unit_symbol) : null,
          unitPrice: String(it.unit_price),
          discountAmount: String(it.discount_amount),
          taxRateName: it.tax_rate_name ? String(it.tax_rate_name) : null,
          taxRatePercent: String(it.tax_rate_percent),
          taxes: rawItemTaxes.map((t) => ({
            taxName: String(t.tax_name),
            taxCategory: t.tax_category ? String(t.tax_category) : undefined,
            taxType: String(t.tax_type),
            ratePercent: String(t.rate_percent),
            isWithholding: Boolean(t.is_withholding),
            taxAmount: String(t.tax_amount),
          })),
          lineSubtotal: String(it.line_subtotal),
          lineTaxAmount: String(it.line_tax_amount),
          lineTotal: String(it.line_total),
        };
      }),
      taxLines: (taxRes.data ?? []).map((tl) => ({
        taxName: String(tl.tax_name),
        taxCategory: tl.tax_category ? String(tl.tax_category) : undefined,
        taxType: String(tl.tax_type),
        ratePercent: String(tl.rate_percent),
        isCompound: Boolean(tl.is_compound),
        isWithholding: Boolean(tl.is_withholding),
        taxableAmount: String(tl.taxable_amount),
        taxAmount: String(tl.tax_amount),
      })),
      assets: {
        logoDataUrl: assetDataUrls.logo,
        letterheadDataUrl: assetDataUrls.letterhead,
        stampDataUrl: assetDataUrls.e_stamp,
        signatureDataUrl: assetDataUrls.signature,
      },
      paymentSummary: livePaymentSummary,
    };

    try {
      const pdfBuffer = await renderSalesDocumentPdf(payload);
      const sha256 = crypto.createHash('sha256').update(pdfBuffer).digest('hex');
      const safeFileName = `${docNumber.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf`;
      const storagePath = `${businessId}/${docType}/${docId}/${Date.now()}-${safeFileName}`;

      // Persist PDF to private Storage bucket & document_files via caller's RLS-enforced JWT
      const { error: uploadErr } = await userClient.storage.from('document-pdfs').upload(storagePath, pdfBuffer, {
        contentType: 'application/pdf',
        upsert: true,
      });
      if (!uploadErr) {
        await userClient.from('document_files').insert({
          business_id: businessId,
          document_type: docType,
          document_id: docId,
          document_number: docNumber,
          template_key: layoutKey,
          file_name: safeFileName,
          mime_type: 'application/pdf',
          file_size_bytes: pdfBuffer.length,
          storage_path: storagePath,
          sha256_hex: sha256,
          created_by: req.userId,
        });
      }

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFileName}"`);
      res.setHeader('X-Document-Sha256', sha256);
      return res.status(200).send(pdfBuffer);
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'PDF rendering failed.',
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(__dirname, 'dist');
    app.use(express.static(distDir));
    app.use('/api', (_req: Request, res: Response) => {
      res.status(404).json({ error: 'API route not found.' });
    });
    app.get('/{*splat}', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return app;
}

if (process.env.VITEST !== 'true') {
  createServer()
    .then((app) => {
      app.listen(PORT, '0.0.0.0', () => {
        console.log(`OpenBiz Manager server listening on http://0.0.0.0:${PORT}`);
      });
    })
    .catch((err) => {
      console.error('Failed to start OpenBiz Manager server:', err);
      process.exit(1);
    });
}
