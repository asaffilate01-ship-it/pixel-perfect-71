import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/ops/hubrise")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { handleHubriseDeveloperRequest } =
          await import("@/lib/mealdeck-hubrise-developer.server");
        return handleHubriseDeveloperRequest(request, process.env);
      },
    },
  },
});
