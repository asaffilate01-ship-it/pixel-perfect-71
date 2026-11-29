import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/ops/marketplace/actions")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { handleMarketplaceActionsRequest } =
          await import("@/lib/mealdeck-marketplace-actions.server");
        return handleMarketplaceActionsRequest(request, process.env);
      },
    },
  },
});
