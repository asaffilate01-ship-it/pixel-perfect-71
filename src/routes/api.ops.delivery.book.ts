import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/ops/delivery/book")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { handleCourierBookingRequest } =
          await import("@/lib/mealdeck-courier-booking.server");
        return handleCourierBookingRequest(request, process.env);
      },
    },
  },
});
