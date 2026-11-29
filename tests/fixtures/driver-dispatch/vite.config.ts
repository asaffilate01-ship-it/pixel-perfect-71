import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// CI-only standalone fixture, never an application route or a provider client.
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
      input: fileURLToPath(new URL("./__driver-dispatch-qa.html", import.meta.url)),
    },
  },
});
