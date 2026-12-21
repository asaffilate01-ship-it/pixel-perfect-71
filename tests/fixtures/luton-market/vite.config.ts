import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Disposable test server for the Luton marketplace panel. It has no application
// routes and no backend: the staff client is replaced by a stub, and the test
// script answers every request the panel makes.
export default defineConfig({
  appType: "mpa",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      {
        find: "@/lib/mealdeck-ops-browser",
        replacement: fileURLToPath(new URL("./ops-browser-stub.ts", import.meta.url)),
      },
      { find: "@", replacement: fileURLToPath(new URL("../../../src", import.meta.url)) },
    ],
  },
  // Scan only this fixture, so the application's server entry is never pre-bundled.
  optimizeDeps: { entries: ["tests/fixtures/luton-market/__luton-market-qa.html"] },
  server: { host: "127.0.0.1", port: 4174, strictPort: true },
});
