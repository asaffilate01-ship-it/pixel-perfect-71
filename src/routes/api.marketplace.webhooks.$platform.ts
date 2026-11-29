import { createFileRoute } from "@tanstack/react-router";
export const Route=createFileRoute("/api/marketplace/webhooks/$platform")({server:{handlers:{POST:async({request,params})=>{
  const {handleMarketplaceProviderWebhook}=await import("@/lib/mealdeck-marketplace-webhook-dispatch.server");
  return handleMarketplaceProviderWebhook(request,process.env,params.platform);
}}}});
