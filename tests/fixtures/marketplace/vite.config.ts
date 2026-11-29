import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// The real application router deliberately does not expose arbitrary test HTML.
// This separate development server renders the actual ticket and production CSS
// for disposable CI only. It installs no application routes or backend handler.
export default defineConfig({
  appType: "mpa",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      {
        find: "./mealdeck-backend.functions",
        replacement: fileURLToPath(new URL("./backend-disabled.ts", import.meta.url)),
      },
      { find: "@", replacement: fileURLToPath(new URL("../../../src", import.meta.url)) },
    ],
  },
  server: { host: "127.0.0.1", port: 4173, strictPort: true },
  build: {
    rollupOptions: {
      input: fileURLToPath(new URL("./__marketplace-qa.html", import.meta.url)),
    },
  },
});
