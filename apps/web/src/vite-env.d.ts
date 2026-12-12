/// <reference types="vite/client" />

/**
 * Public build-time values. Everything here is bundled into the browser, so only public values belong here.
 * The Supabase anon (publishable) key is designed to be public; server keys must never get a VITE_ prefix.
 */
interface ImportMetaEnv {
  readonly VITE_API_URL?: string;
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
