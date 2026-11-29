import { createFileRoute } from "@tanstack/react-router";
export const Route=createFileRoute("/api/marketplace/bridge")({server:{handlers:{POST:async({request})=>{
  const {handleMarketplaceBridgeRoute}=await import("@/lib/mealdeck-marketplace-ingest.server");
  return handleMarketplaceBridgeRoute(request,process.env);
}}}});
