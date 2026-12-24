import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const migration = readFileSync(
  new URL('../supabase/migrations/019_cash_bank_ledger.sql', import.meta.url),
  'utf8',
);

describe('cash/bank migration safety contract', () => {
  it('creates tenant-scoped account and movement ledgers with forced RLS', () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.cash_bank_accounts/i);
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.cash_bank_movements/i);
    expect(migration.match(/ENABLE ROW LEVEL SECURITY;/gi)).toHaveLength(2);
    expect(migration.match(/FORCE ROW LEVEL SECURITY;/gi)).toHaveLength(2);
    expect(migration).toMatch(/FOREIGN KEY \(business_id, account_id\)/i);
  });

  it('denies direct movement writes and account mutation that could rewrite opening balances', () => {
    expect(migration).toMatch(/cash_bank_movements_insert[\s\S]*?WITH CHECK \(FALSE\)/i);
    expect(migration).toMatch(/cash_bank_movements_update[\s\S]*?USING \(FALSE\) WITH CHECK \(FALSE\)/i);
    expect(migration).toMatch(/cash_bank_movements_delete[\s\S]*?USING \(FALSE\)/i);
    expect(migration).toMatch(/cash_bank_accounts_update[\s\S]*?USING \(FALSE\) WITH CHECK \(FALSE\)/i);
    expect(migration).toMatch(/cash_bank_accounts_delete[\s\S]*?USING \(FALSE\)/i);
  });

  it('uses audited role-checked RPCs and rejects cross-currency transfers', () => {
    for (const fn of [
      'rpc_create_cash_bank_account',
      'rpc_record_cash_bank_movement',
      'rpc_transfer_cash_bank',
      'rpc_void_cash_bank_movement',
    ]) {
      expect(migration).toContain(`FUNCTION public.${fn}`);
    }
    expect(migration.match(/auth_has_business_role\(p_business_id/gi)?.length).toBeGreaterThanOrEqual(4);
    expect(migration.match(/client_request_id IN \\(v_req\\|\\|':out',v_req\\|\\|':in'\\)/gi)?.length).toBeGreaterThanOrEqual(2);
    expect(migration).toMatch(/Transfers require matching currencies/i);
    expect(migration).toMatch(/UPDATE public\.cash_bank_movements SET status='voided'/i);
    expect(migration).toMatch(/transfer_group_id=v_group/i);
  });

  it('does not backfill existing payments, refunds, vendor payments, or expenses', () => {
    expect(migration).not.toMatch(/INSERT INTO public\.cash_bank_movements[\s\S]{0,500}FROM public\.(payments|payment_refunds|vendor_payments|expenses)/i);
    expect(migration).toMatch(/NOT be backfilled/i);
  });
});
