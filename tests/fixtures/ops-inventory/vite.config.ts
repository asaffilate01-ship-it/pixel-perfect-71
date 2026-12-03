import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Disposable UI only. All staff calls terminate in a synthetic in-browser
// ledger; this server has no application routes, credentials or provider calls.
export default defineConfig({
  appType: "mpa",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      {
        find: "@/lib/mealdeck-staff-voucher.functions",
        replacement: fileURLToPath(new URL("../staff-voucher-readiness.ts", import.meta.url)),
      },
      {
        // These two unrelated areas import Start server functions. They are
        // denied by this fixture's role and throw if accidentally mounted.
        find: /^@\/components\/ops\/(cash-order-panel|staff-password-panel)$/,
        replacement: fileURLToPath(new URL("./excluded-areas.tsx", import.meta.url)),
      },
      {
        find: "@/lib/mealdeck-ops-browser",
        replacement: fileURLToPath(new URL("./synthetic-backend.ts", import.meta.url)),
      },
      {
        find: "./mealdeck-ops-browser",
        replacement: fileURLToPath(new URL("./synthetic-backend.ts", import.meta.url)),
      },
      { find: "@", replacement: fileURLToPath(new URL("../../../src", import.meta.url)) },
    ],
  },
  server: { host: "127.0.0.1", port: 4173, strictPort: true },
  build: {
    rollupOptions: { input: fileURLToPath(new URL("./__ops-inventory-qa.html", import.meta.url)) },
  },
});
