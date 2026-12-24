export interface DesktopSupabaseConfig {
  configured: boolean;
  supabaseUrl: string;
  supabaseAnonKey: string;
}

export interface DesktopConfigValidation {
  ok: boolean;
  error?: string;
  value?: DesktopSupabaseConfig;
}

export function validateDesktopConfig(input: unknown): DesktopConfigValidation;
