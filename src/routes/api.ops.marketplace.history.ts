import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/ops/marketplace/history")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { handleMarketplaceHistoryRequest } =
          await import("@/lib/mealdeck-marketplace-history.server");
        return handleMarketplaceHistoryRequest(request, process.env);
      },
    },
  },
});
