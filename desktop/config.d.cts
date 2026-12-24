export interface DesktopSupabaseConfig {
  configured: boolean;
  supabaseUrl: string;
  supabaseAnonKey: string;
}

export type DesktopConfigValidation =
  | { ok: true; value: DesktopSupabaseConfig }
  | { ok: false; error: string };

export function validateDesktopConfig(input: unknown): DesktopConfigValidation;
