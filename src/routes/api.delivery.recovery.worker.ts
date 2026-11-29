import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/delivery/recovery/worker")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { handleCourierRecoveryWorker } =
          await import("@/lib/mealdeck-courier-recovery.server");
        return handleCourierRecoveryWorker(request, process.env);
      },
    },
  },
});
