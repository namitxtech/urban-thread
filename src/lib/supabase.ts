import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

/**
 * Production mode requires both VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.
 * Without them the app runs in a clearly-labelled DEMO mode with local
 * starter data (see demoData.ts) so the design can be previewed. Demo mode
 * never pretends to be connected: the UI shows a banner and checkout is
 * simulated locally. The anon key is browser-safe; RLS does the protecting.
 * The service-role key must NEVER be added here.
 */
export const isSupabaseConfigured = Boolean(
  url && anonKey && !url.includes('YOUR-PROJECT-REF'),
);

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(url as string, anonKey as string)
  : null;
