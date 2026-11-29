import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/ops/delivery/reconcile")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { handleCourierRecoveryRequest } =
          await import("@/lib/mealdeck-courier-booking.server");
        return handleCourierRecoveryRequest(request, process.env);
      },
    },
  },
});
