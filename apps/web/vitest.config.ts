import { defineConfig } from "vitest/config";

// Separate from vite.config.ts on purpose: unit tests run in plain Node and must
// not boot the Cloudflare plugin (workerd). Domain logic is pure functions, and
// the Hono app is exercised with `app.request(...)` — no bindings needed.
export default defineConfig({
  resolve: {
    alias: {
      "cloudflare:workers": new URL("./worker/test-workerd.ts", import.meta.url).pathname,
    },
  },
  test: {
    include: ["src/**/*.test.{ts,tsx}", "worker/**/*.test.ts"],
    // The alias reaches only what Vite loads, and Vitest leaves node_modules to
    // Node: the one dependency that imports from `cloudflare:` is named here.
    server: { deps: { inline: ["@cloudflare/workers-oauth-provider"] } },
  },
});
