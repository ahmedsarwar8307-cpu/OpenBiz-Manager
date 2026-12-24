'use strict';

function validateDesktopConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'Configuration must be an object.' };
  }

  const supabaseUrl = typeof input.supabaseUrl === 'string' ? input.supabaseUrl.trim().replace(/\\/+$/, '') : '';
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
  if (supabaseAnonKey.length < 20) {
    return { ok: false, error: 'The Supabase publishable/anon key appears too short. Check the key in Supabase API settings.' };
  }

  return {
    ok: true,
    value: { configured: true, supabaseUrl: parsed.origin, supabaseAnonKey },
  };
}

module.exports = { validateDesktopConfig };
