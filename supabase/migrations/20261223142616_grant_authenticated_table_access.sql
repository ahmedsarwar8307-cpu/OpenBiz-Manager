-- OpenBiz Manager — Reconstructed source for applied production migration 20261223142616.
--
-- The original SQL source was missing from the Git branch, but production
-- migration history confirms this exact version/name is already applied.
-- This explicit table list reproduces the verified live privilege snapshot:
-- authenticated has CRUD on these 53 core tables; currencies is read-only.
-- No ALTER DEFAULT PRIVILEGES are changed. Extended 019/020/00400 tables are
-- created later and remain RPC-write-only.

GRANT USAGE ON SCHEMA public TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.audit_logs,
  public.business_invitations,
  public.business_memberships,
  public.business_modules,
  public.business_settings,
  public.businesses,
  public.credit_notes,
  public.custom_fields,
  public.daily_expense_registers,
  public.document_assets,
  public.document_files,
  public.document_sequences,
  public.document_tax_lines,
  public.document_templates,
  public.document_versions,
  public.expense_categories,
  public.expenses,
  public.invoice_item_taxes,
  public.invoice_items,
  public.invoices,
  public.notifications,
  public.parties,
  public.party_addresses,
  public.party_roles,
  public.payment_allocations,
  public.payment_refunds,
  public.payments,
  public.product_categories,
  public.product_default_taxes,
  public.products,
  public.project_costs,
  public.project_documents,
  public.project_expenses,
  public.project_invoices,
  public.project_milestone_invoices,
  public.project_milestones,
  public.projects,
  public.purchase_bill_item_taxes,
  public.purchase_bill_items,
  public.purchase_bills,
  public.quotation_item_taxes,
  public.quotation_items,
  public.quotations,
  public.refund_allocations,
  public.role_permissions,
  public.salespeople,
  public.saved_filters,
  public.tax_rates,
  public.units,
  public.vendor_payment_allocations,
  public.vendor_payment_refunds,
  public.vendor_payments,
  public.vendor_refund_allocations
TO authenticated;

GRANT SELECT ON TABLE public.currencies TO authenticated;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.currencies FROM authenticated;
