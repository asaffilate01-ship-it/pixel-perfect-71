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
    rollupOptions: { input: fileURLToPath(new URL("./__ops-details-qa.html", import.meta.url)) },
  },
});
