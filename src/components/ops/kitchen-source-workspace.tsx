import { useState } from "react";
import { OpsKdsPanel } from "./kds-panel";
import { OpsMarketplaceKitchenPanel } from "./marketplace-kitchen-panel";
import type { OpsPermission } from "@/lib/mealdeck-ops-access";

export function KitchenSourceWorkspace({
  tenantId,
  locationId,
  can,
  mobileNavigation,
}: {
  tenantId: string;
  locationId: string;
  can: (permission: OpsPermission) => boolean;
  mobileNavigation: boolean;
}) {
  const [source, setSource] = useState<"mealdeck" | "marketplace">("mealdeck");
  return (
    <div className="space-y-4">
      <div
        role="group"
        aria-label="Kitchen order source"
        className="md-ops-card flex flex-wrap gap-2 p-3"
      >
        <button
          type="button"
          aria-pressed={source === "mealdeck"}
          className={
            "md-ops-button " + (source === "mealdeck" ? "md-ops-primary" : "md-ops-secondary")
          }
          onClick={() => setSource("mealdeck")}
        >
          MealDeck orders
        </button>
        <button
          type="button"
          aria-pressed={source === "marketplace"}
          className={
            "md-ops-button " + (source === "marketplace" ? "md-ops-primary" : "md-ops-secondary")
          }
          onClick={() => setSource("marketplace")}
        >
          Marketplace orders
        </button>
      </div>
      <div hidden={source !== "mealdeck"}>
        <OpsKdsPanel
          tenantId={tenantId}
          locationId={locationId}
          can={can}
          mobileNavigation={mobileNavigation}
        />
      </div>
      <div hidden={source !== "marketplace"}>
        <OpsMarketplaceKitchenPanel
          tenantId={tenantId}
          locationId={locationId}
          active={source === "marketplace"}
          canManage={can("orders.status")}
        />
      </div>
    </div>
  );
}
