import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/ops/marketplace/preparation")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { handleMarketplacePreparationRequest } =
          await import("@/lib/mealdeck-marketplace-preparation.server");
        return handleMarketplacePreparationRequest(request, process.env);
      },
    },
  },
});
