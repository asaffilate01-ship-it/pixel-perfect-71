import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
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
        find: /^@\/components\/ops\/(cash-order-panel|staff-password-panel)$/,
        replacement: fileURLToPath(new URL("../food-review/excluded-areas.tsx", import.meta.url)),
      },
      {
        find: "@/lib/mealdeck-customer.functions",
        replacement: fileURLToPath(new URL("./customer-functions.ts", import.meta.url)),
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
  server: { host: "127.0.0.1", port: 4179, strictPort: true },
  build: {
    rollupOptions: {
      input: fileURLToPath(new URL("./__menu-publication-qa.html", import.meta.url)),
    },
  },
});
