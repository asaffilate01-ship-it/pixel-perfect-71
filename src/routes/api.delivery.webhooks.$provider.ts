import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/delivery/webhooks/$provider")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const { handleCourierEventRequest } =
          await import("@/lib/mealdeck-courier-recovery.server");
        return handleCourierEventRequest(request, params.provider, process.env);
      },
    },
  },
});
