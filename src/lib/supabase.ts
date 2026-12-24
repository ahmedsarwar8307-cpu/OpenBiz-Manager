import { createClient, type SupabaseClient } from '@supabase/supabase-js';

declare global {
  interface Window {
    /** Public Supabase configuration supplied by the secure Electron preload bridge. */
    openbizConfig?: {
      supabaseUrl?: string;
      supabaseAnonKey?: string;
    };
  }
}

const desktopConfig = typeof window !== 'undefined' ? window.openbizConfig : undefined;
const supabaseUrl = desktopConfig
  ? desktopConfig.supabaseUrl?.trim() || ''
  : import.meta.env.VITE_SUPABASE_URL?.trim() || '';
const supabaseAnonKey = desktopConfig
  ? desktopConfig.supabaseAnonKey?.trim() || ''
  : import.meta.env.VITE_SUPABASE_ANON_KEY?.trim() || '';

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

let cachedClient: SupabaseClient | null = null;

/**
 * Browser client strictly using the public anon key and authenticated user session JWT.
 * Never holds or references any service-role secret.
 */
export function getSupabaseClient(): SupabaseClient | null {
  if (!isSupabaseConfigured) return null;
  if (!cachedClient) {
    cachedClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
  }
  return cachedClient;
}
