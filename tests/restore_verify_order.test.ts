import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('isolated production snapshot restore ordering', () => {
  const script = fs.readFileSync(
    path.resolve(process.cwd(), 'scripts/restore_verify.sh'),
    'utf8',
  );

  it('drops migration-created dependent views before pg_restore so base tables can be replaced', () => {
    const dropViews = script.indexOf('DROP VIEW IF EXISTS public.v_sales_cogs_summary');
    const restore = script.indexOf('Restoring dump into target verification database');
    expect(dropViews).toBeGreaterThan(-1);
    expect(dropViews).toBeLessThan(restore);
    expect(script).toContain('DROP VIEW IF EXISTS public.v_warehouse_stock_balances');
    expect(script).toContain('DROP VIEW IF EXISTS public.v_cash_bank_account_balances');
    expect(script).toContain('Applying the forward-only 019/020 production compatibility bridge');
  });

  it('detaches and restores only the migration-created stock-dispatch warehouse FK around pg_restore', () => {
    const detach = script.indexOf('DROP CONSTRAINT stock_dispatches_business_id_warehouse_id_fkey');
    const restore = script.indexOf('Restoring dump into target verification database');
    const reattach = script.indexOf('ADD CONSTRAINT stock_dispatches_business_id_warehouse_id_fkey');

    expect(detach).toBeGreaterThan(-1);
    expect(restore).toBeGreaterThan(detach);
    expect(reattach).toBeGreaterThan(restore);
    expect(script).toContain('REFERENCES public.warehouses(business_id, id)');
    expect(script).toContain('ON DELETE RESTRICT');

    const detachProduct = script.indexOf('DROP CONSTRAINT stock_dispatch_items_business_id_product_id_fkey');
    const reattachProduct = script.indexOf('ADD CONSTRAINT stock_dispatch_items_business_id_product_id_fkey');
    expect(detachProduct).toBeGreaterThan(-1);
    expect(detachProduct).toBeLessThan(restore);
    expect(reattachProduct).toBeGreaterThan(restore);
    expect(script).toContain('REFERENCES public.products(business_id, id)');

    const detachInvoice = script.indexOf('DROP CONSTRAINT stock_dispatches_business_id_invoice_id_fkey');
    const reattachInvoice = script.indexOf('ADD CONSTRAINT stock_dispatches_business_id_invoice_id_fkey');
    expect(detachInvoice).toBeGreaterThan(-1);
    expect(detachInvoice).toBeLessThan(restore);
    expect(reattachInvoice).toBeGreaterThan(restore);
    expect(script).toContain('REFERENCES public.invoices(business_id, id)');

    const detachInvoiceItem = script.indexOf('DROP CONSTRAINT stock_dispatch_items_business_id_invoice_item_id_fkey');
    const reattachInvoiceItem = script.indexOf('ADD CONSTRAINT stock_dispatch_items_business_id_invoice_item_id_fkey');
    expect(detachInvoiceItem).toBeGreaterThan(-1);
    expect(detachInvoiceItem).toBeLessThan(restore);
    expect(reattachInvoiceItem).toBeGreaterThan(restore);
    expect(script).toContain('REFERENCES public.invoice_items(business_id, id)');

    const detachMovement = script.indexOf('DROP CONSTRAINT stock_dispatch_items_business_id_inventory_movement_id_fkey');
    const reattachMovement = script.indexOf('ADD CONSTRAINT stock_dispatch_items_business_id_inventory_movement_id_fkey');
    expect(detachMovement).toBeGreaterThan(-1);
    expect(detachMovement).toBeLessThan(restore);
    expect(reattachMovement).toBeGreaterThan(restore);
    expect(script).toContain('REFERENCES public.inventory_movements(business_id, id)');

    const detachCreditNote = script.indexOf('DROP CONSTRAINT fk_customer_order_adjustments_credit_note');
    const reattachCreditNote = script.indexOf('ADD CONSTRAINT fk_customer_order_adjustments_credit_note');
    expect(detachCreditNote).toBeGreaterThan(-1);
    expect(detachCreditNote).toBeLessThan(restore);
    expect(reattachCreditNote).toBeGreaterThan(restore);
    expect(script).toContain('REFERENCES public.credit_notes(business_id, id)');

    const detachDispatchBusiness = script.indexOf('DROP CONSTRAINT stock_dispatches_business_id_fkey');
    const reattachDispatchBusiness = script.indexOf('ADD CONSTRAINT stock_dispatches_business_id_fkey');
    expect(detachDispatchBusiness).toBeGreaterThan(-1);
    expect(detachDispatchBusiness).toBeLessThan(restore);
    expect(reattachDispatchBusiness).toBeGreaterThan(restore);
    expect(script).toContain('FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE RESTRICT');

    const detachDispatchItemBusiness = script.indexOf('DROP CONSTRAINT stock_dispatch_items_business_id_fkey');
    const reattachDispatchItemBusiness = script.indexOf('ADD CONSTRAINT stock_dispatch_items_business_id_fkey');
    expect(detachDispatchItemBusiness).toBeGreaterThan(-1);
    expect(detachDispatchItemBusiness).toBeLessThan(restore);
    expect(reattachDispatchItemBusiness).toBeGreaterThan(restore);
    expect(script).not.toMatch(/DROP CONSTRAINT stock_dispatches_business_id_warehouse_id_fkey[^;]*CASCADE/i);
    expect(script).not.toMatch(/DROP CONSTRAINT stock_dispatch_items_business_id_invoice_item_id_fkey[^;]*CASCADE/i);
    expect(script).not.toMatch(/DROP CONSTRAINT stock_dispatch_items_business_id_inventory_movement_id_fkey[^;]*CASCADE/i);
    expect(script).not.toMatch(/DROP CONSTRAINT fk_customer_order_adjustments_credit_note[^;]*CASCADE/i);
    expect(script).not.toMatch(/DROP CONSTRAINT stock_dispatches_business_id_invoice_id_fkey[^;]*CASCADE/i);
  });
});
