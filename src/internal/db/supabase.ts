import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { config } from "../config/config";

// Singleton Supabase client using service role key for privileged server-side operations
// Docs: https://supabase.com/docs/reference/javascript/initializing
let client: SupabaseClient | null = null;

export const getSupabaseClient = (): SupabaseClient => {
  if (!client) {
    client = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
  }
  return client;
};
