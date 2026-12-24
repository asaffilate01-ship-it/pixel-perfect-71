import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/counter")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { handleCounter } = await import("@/lib/counter-link.server");
        return handleCounter(request, process.env);
      },
    },
  },
});
