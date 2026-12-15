import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/ops/hubrise")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { handleHubriseDeveloperRequest, handleDeveloperCallback } =
          await import("@/lib/mealdeck-hubrise-developer.server");
        if (new URL(request.url).searchParams.get("callback") === "developer") {
          return handleDeveloperCallback(request, process.env);
        }
        return handleHubriseDeveloperRequest(request, process.env);
      },
    },
  },
});
