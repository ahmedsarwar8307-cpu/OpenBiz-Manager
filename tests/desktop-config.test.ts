import { describe, expect, it } from 'vitest';
import { validateDesktopConfig } from '../desktop/config.cjs';

const validKey = 'public-anon-key-for-desktop-tests-123456789';

describe('Electron desktop Supabase setup validation', () => {
  it('allows Demo-only setup without storing a key', () => {
    expect(validateDesktopConfig({ supabaseUrl: '', supabaseAnonKey: '' })).toEqual({
      ok: true,
      value: { configured: true, supabaseUrl: '', supabaseAnonKey: '' },
    });
  });

  it('normalizes whitespace and trailing slashes from a valid HTTPS project URL', () => {
    const result = validateDesktopConfig({
      supabaseUrl: '  https://example.supabase.co///  ',
      supabaseAnonKey: `  ${validKey}  `,
    });
    expect(result.ok).toBe(true);
    expect(result.value?.supabaseUrl).toBe('https://example.supabase.co');
    expect(result.value?.supabaseAnonKey).toBe(validKey);
  });

  it('rejects a missing project URL when a key is supplied', () => {
    expect(validateDesktopConfig({ supabaseUrl: '', supabaseAnonKey: validKey }).ok).toBe(false);
  });

  it('rejects a missing key when a project URL is supplied', () => {
    expect(validateDesktopConfig({ supabaseUrl: 'https://example.supabase.co', supabaseAnonKey: '' }).ok).toBe(false);
  });

  it('rejects malformed project URLs', () => {
    expect(validateDesktopConfig({ supabaseUrl: 'not-a-url', supabaseAnonKey: validKey }).ok).toBe(false);
  });

  it('rejects plain HTTP for non-local hosts', () => {
    expect(validateDesktopConfig({ supabaseUrl: 'http://example.supabase.co', supabaseAnonKey: validKey }).ok).toBe(false);
  });

  it('allows HTTP only for localhost development', () => {
    expect(validateDesktopConfig({ supabaseUrl: 'http://localhost:54321', supabaseAnonKey: validKey }).ok).toBe(true);
  });

  it('rejects credentials embedded in the project URL', () => {
    expect(validateDesktopConfig({ supabaseUrl: 'https://user:pass@example.supabase.co', supabaseAnonKey: validKey }).ok).toBe(false);
  });

  it('rejects project URL paths', () => {
    expect(validateDesktopConfig({ supabaseUrl: 'https://example.supabase.co/rest/v1', supabaseAnonKey: validKey }).ok).toBe(false);
  });

  it('rejects query strings and fragments in the project URL', () => {
    expect(validateDesktopConfig({ supabaseUrl: 'https://example.supabase.co?token=x', supabaseAnonKey: validKey }).ok).toBe(false);
    expect(validateDesktopConfig({ supabaseUrl: 'https://example.supabase.co#fragment', supabaseAnonKey: validKey }).ok).toBe(false);
  });

  it('rejects a suspiciously short public key', () => {
    expect(validateDesktopConfig({ supabaseUrl: 'https://example.supabase.co', supabaseAnonKey: 'short' }).ok).toBe(false);
  });

  it('rejects a Supabase secret key prefix', () => {
    expect(validateDesktopConfig({
      supabaseUrl: 'https://example.supabase.co',
      supabaseAnonKey: 'sb_secret_123456789012345678901234',
    }).ok).toBe(false);
  });

  it('rejects legacy service-role JWTs by inspecting the role claim', () => {
    const payload = Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url');
    const serviceRoleJwt = `eyJhbGciOiJub25lIn0.${payload}.signature-placeholder`;
    expect(validateDesktopConfig({
      supabaseUrl: 'https://example.supabase.co',
      supabaseAnonKey: serviceRoleJwt,
    }).ok).toBe(false);
  });

  it('rejects null, arrays, and non-object values', () => {
    expect(validateDesktopConfig(null).ok).toBe(false);
    expect(validateDesktopConfig([]).ok).toBe(false);
    expect(validateDesktopConfig('invalid').ok).toBe(false);
  });
});
