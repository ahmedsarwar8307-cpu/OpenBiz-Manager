'use strict';

function validateDesktopConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'Configuration must be an object.' };
  }

  const supabaseUrl = typeof input.supabaseUrl === 'string' ? input.supabaseUrl.trim().replace(/\/+$/, '') : '';
  const supabaseAnonKey = typeof input.supabaseAnonKey === 'string' ? input.supabaseAnonKey.trim() : '';

  if (!supabaseUrl && !supabaseAnonKey) {
    return { ok: true, value: { configured: true, supabaseUrl: '', supabaseAnonKey: '' } };
  }
  if (!supabaseUrl || !supabaseAnonKey) {
    return { ok: false, error: 'Enter both the Supabase Project URL and the publishable/anon key, or choose Demo mode.' };
  }

  let parsed;
  try {
    parsed = new URL(supabaseUrl);
  } catch {
    return { ok: false, error: 'The Supabase Project URL is not a valid URL.' };
  }

  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(isLocal && parsed.protocol === 'http:')) {
    return { ok: false, error: 'Use an HTTPS Supabase URL. HTTP is allowed only for localhost testing.' };
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash || (parsed.pathname !== '/' && parsed.pathname !== '')) {
    return { ok: false, error: 'Enter only the Supabase project origin, without credentials, paths, query strings, or fragments.' };
  }
  if (/^sb_secret_/i.test(supabaseAnonKey)) {
    return { ok: false, error: 'Supabase secret/service-role keys are not allowed. Use the public publishable/anon key.' };
  }
  const jwtParts = supabaseAnonKey.split('.');
  if (jwtParts.length === 3) {
    try {
      const jwtPayload = JSON.parse(Buffer.from(jwtParts[1], 'base64url').toString('utf8'));
      if (jwtPayload.role === 'service_role') {
        return { ok: false, error: 'A service-role JWT is not allowed. Use the public anon key.' };
      }
    } catch {
      // Non-JWT public keys are validated by their URL/key pairing and length below.
    }
  }
  if (supabaseAnonKey.length < 20) {
    return { ok: false, error: 'The Supabase publishable/anon key appears too short. Check the key in Supabase API settings.' };
  }

  return {
    ok: true,
    value: { configured: true, supabaseUrl: parsed.origin, supabaseAnonKey },
  };
}

module.exports = { validateDesktopConfig };
