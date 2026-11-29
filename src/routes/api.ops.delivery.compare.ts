import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/ops/delivery/compare")({
  server: { handlers: { POST: async ({ request }) => {
    const { handleSmartDeliveryRequest } = await import("@/lib/mealdeck-smart-delivery.server");
    return handleSmartDeliveryRequest(request,process.env);
  } } },
});
