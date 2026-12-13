import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * Browser Supabase client, used for authentication and for uploading to API-signed storage targets
 * (storageUpload.ts). Uses the public anon key — data access goes through our API, which enforces tenancy and
 * permissions; the private bucket has no storage policies, so this client can't read or list files.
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
              // `?code=` (PKCE) links are still exchanged automatically. Links that carry tokens in the #hash
              // (Supabase's default invite email) are NOT processed here: /auth/confirm handles them, so it
              // can check them with Supabase and never replace a session that already exists.
              detectSessionInUrl: () => false,
            },
          })
        : null;
  }
  return client;
}
