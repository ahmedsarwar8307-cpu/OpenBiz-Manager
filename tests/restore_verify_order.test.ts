import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('isolated production snapshot restore ordering', () => {
  const script = fs.readFileSync(path.resolve(process.cwd(), 'scripts/restore_verify.sh'), 'utf8');

  it('detaches and restores only the known stock-dispatch FKs around pg_restore', () => {
    const restore = script.indexOf('Restoring dump into isolated target verification database');
    expect(restore).toBeGreaterThan(-1);
    const pairs = [
      ['stock_dispatches_business_id_warehouse_id_fkey', 'public.warehouses(business_id, id)'],
      ['stock_dispatch_items_business_id_product_id_fkey', 'public.products(business_id, id)'],
      ['stock_dispatches_business_id_invoice_id_fkey', 'public.invoices(business_id, id)'],
      ['stock_dispatch_items_business_id_invoice_item_id_fkey', 'public.invoice_items(business_id, id)'],
      ['stock_dispatch_items_business_id_inventory_movement_id_fkey', 'public.inventory_movements(business_id, id)'],
    ];
    for (const [constraint, reference] of pairs) {
      const detach = script.indexOf(`DROP CONSTRAINT ${constraint}`);
      const reattach = script.indexOf(`ADD CONSTRAINT ${constraint}`);
      expect(detach, `missing detach for ${constraint}`).toBeGreaterThan(-1);
      expect(detach, `${constraint} must detach before restore`).toBeLessThan(restore);
      expect(reattach, `missing reattach for ${constraint}`).toBeGreaterThan(restore);
      expect(script).toContain(`REFERENCES ${reference}`);
    }
    expect(script).not.toMatch(/DROP CONSTRAINT stock_dispatch_items_business_id_inventory_movement_id_fkey[^;]*CASCADE/i);
    expect(script).not.toMatch(/DROP CONSTRAINT stock_dispatch_items_business_id_invoice_item_id_fkey[^;]*CASCADE/i);
  });
});
