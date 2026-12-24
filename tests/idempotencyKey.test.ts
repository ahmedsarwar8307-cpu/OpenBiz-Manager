import { describe, expect, it, vi } from 'vitest';
import { resolveIdempotencyKey } from '../src/lib/returnsAndCashBank';

describe('resolveIdempotencyKey', () => {
  it('reuses the same key for an identical retry payload', () => {
    const createKey = vi.fn().mockReturnValue('request-1');
    const first = resolveIdempotencyKey({ accountId: 'a', amount: '100' }, null, createKey);
    const retry = resolveIdempotencyKey({ accountId: 'a', amount: '100' }, first, createKey);
    expect(retry).toEqual(first);
    expect(createKey).toHaveBeenCalledTimes(1);
  });

  it('creates a new key when the request payload changes', () => {
    const first = resolveIdempotencyKey({ accountId: 'a', amount: '100' }, null, () => 'request-1');
    const changed = resolveIdempotencyKey({ accountId: 'a', amount: '150' }, first, () => 'request-2');
    expect(changed.key).toBe('request-2');
    expect(changed.fingerprint).not.toBe(first.fingerprint);
  });

  it('rejects non-serializable or empty-key requests', () => {
    expect(() => resolveIdempotencyKey(undefined, null, () => 'key')).toThrow(/serializable/i);
    expect(() => resolveIdempotencyKey({ amount: '1' }, null, () => '  ')).toThrow(/empty key/i);
  });
});
