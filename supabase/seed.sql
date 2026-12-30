-- Local-only private Storage buckets for the disposable Supabase recovery tests.
-- These rows are created only by "supabase db reset" in local development/CI.
INSERT INTO storage.buckets (id, name, public)
VALUES
  ('business-assets', 'business-assets', FALSE),
  ('document-pdfs', 'document-pdfs', FALSE),
  ('expense-receipts', 'expense-receipts', FALSE)
ON CONFLICT (id) DO UPDATE SET public = EXCLUDED.public;
