import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/marketplace/$connectorId/driver-status")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const { handleMarketplaceDriverStatusRequest } =
          await import("@/lib/mealdeck-marketplace-driver-status.server");
        return handleMarketplaceDriverStatusRequest(request, process.env, params.connectorId);
      },
    },
  },
});
