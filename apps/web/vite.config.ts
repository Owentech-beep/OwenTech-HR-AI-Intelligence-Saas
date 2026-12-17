/// <reference types="vitest/config" />
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { securityHeaders } from "./src/securityHeaders";
import { appVersionPlugin } from "./src/appVersion";

const ENV_DIR = "../..";

export default defineConfig(({ mode, isPreview }) => {
  // Public VITE_* values only (a value already set in the shell wins over the .env file).
  const env = loadEnv(mode, ENV_DIR, "VITE_");
  return {
    plugins: [react(), tailwindcss(), appVersionPlugin(process.env.RENDER_GIT_COMMIT)],
    // Read VITE_* values from the repo-root .env. Only VITE_-prefixed (public) values reach the browser.
    envDir: ENV_DIR,
    server: { port: 5173, strictPort: true },
    // The built app is served with its production security headers (CSP etc.), so `vite preview` and the E2E
    // journeys run under the same policy the host will send (M10).
    preview: isPreview
      ? {
          headers: securityHeaders({
            apiUrl: env.VITE_API_URL || "http://localhost:3000",
            supabaseUrl: env.VITE_SUPABASE_URL || undefined,
          }),
        }
      : undefined,
    test: {
      environment: "jsdom",
      globals: true,
      setupFiles: ["./src/test/setup.ts"],
      css: false,
      // Must stay above asyncUtilTimeout in src/test/setup.ts, or a slow findBy* hits the test timeout first.
      testTimeout: 15_000,
    },
  };
});
