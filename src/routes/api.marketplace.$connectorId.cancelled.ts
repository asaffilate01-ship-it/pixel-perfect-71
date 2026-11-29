import { createFileRoute } from "@tanstack/react-router";
export const Route=createFileRoute("/api/marketplace/$connectorId/cancelled")({server:{handlers:{POST:async({request,params})=>{
  const {handleMarketplaceProviderRequest}=await import("@/lib/mealdeck-marketplace-ingest.server");
  return handleMarketplaceProviderRequest(request,process.env,params.connectorId,"cancelled");
}}}});
