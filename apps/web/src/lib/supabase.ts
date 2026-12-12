import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * Browser Supabase client, used for authentication only.
 * Uses the public anon key — data access goes through our API, which enforces tenancy and permissions.
 */
let client: SupabaseClient | null | undefined;

/** Returns the shared client, or null when the public Supabase settings are missing (sign-in is then unavailable). */
export function getSupabase(): SupabaseClient | null {
  if (client === undefined) {
    const url = import.meta.env.VITE_SUPABASE_URL;
    const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
    client =
      url && anonKey
        ? createClient(url, anonKey, {
            auth: {
              // PKCE keeps tokens out of the redirect URL; the magic link must be opened in the same browser.
              flowType: "pkce",
              persistSession: true,
              autoRefreshToken: true,
              detectSessionInUrl: true,
            },
          })
        : null;
  }
  return client;
}
