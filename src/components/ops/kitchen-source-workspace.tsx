import { TradingDesk } from "./trading-desk";
import { HubriseDeveloper, LutonMarket } from "./hubrise-developer";
import { useState } from "react";
import { LutonTodayHours } from "@/components/luton-today-hours";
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
  const luton = locationId === import.meta.env["VITE_MEALDECK_LUTON_LOCATION_ID"] && !!locationId;
  const developer = luton && can("orders.status");
  const [source, setSource] = useState<"all" | "mealdeck" | "marketplace" | "developer">(
    luton ? "all" : "mealdeck",
  );
  return (
    <div className="space-y-4">
      {/* Regular hours and the website's saved state only. Whether an order
          board can be reached is never used to say the kitchen is trading. */}
      {luton && <LutonTodayHours variant="staff" />}
      {developer && can("finance.manage") && can("staff.manage") && (
        <TradingDesk key={tenantId+locationId} tenantId={tenantId} locationId={locationId} stock={can("menu.write")} />
      )}
      <div
        role="group"
        aria-label="Kitchen order source"
        className="md-ops-card flex flex-wrap gap-2 p-3"
      >
        {luton && (
          <button
            type="button"
            aria-pressed={source === "all"}
            className={"md-ops-button " + (source === "all" ? "md-ops-primary" : "md-ops-secondary")}
            onClick={() => setSource("all")}
          >
            All orders
          </button>
        )}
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
        {developer && (
          <button type="button" className="md-ops-button md-ops-secondary"
            aria-pressed={source === "developer"} onClick={() => setSource("developer")}>
            Test orders
          </button>
        )}
      </div>
      {developer && source === "developer" && (
        <HubriseDeveloper key={locationId} tenantId={tenantId} locationId={locationId} />
      )}
      {developer && (source==="all" || source==="marketplace") &&
        import.meta.env["VITE_MEALDECK_LUTON_MARKET_QUEUE"]!=="false" &&
        <LutonMarket key={tenantId+locationId} tenantId={tenantId} locationId={locationId} owner={can("staff.manage")} />}
      <div hidden={source === "developer"}>
        <div className={source === "all" && !luton ? "grid items-start gap-4 2xl:grid-cols-2" : ""}>
          <div className="min-w-0" hidden={source === "marketplace"}>
            {source === "all" && <h2 className="mb-2 font-bold">MealDeck website &amp; direct orders</h2>}
            <OpsKdsPanel
              tenantId={tenantId}
              locationId={locationId}
              can={can}
              mobileNavigation={mobileNavigation}
            />
          </div>
          <div className="min-w-0" hidden={source === "mealdeck" || luton}>
            {/* Luton's marketplace orders come from the panel above. The older
                connector board has no backing data there, so it is neither
                shown nor asked for. Other kitchens keep it unchanged. */}
            {!luton && source === "all" && <h2 className="mb-2 font-bold">Just Eat, Uber Eats &amp; Deliveroo</h2>}
            {!luton && <OpsMarketplaceKitchenPanel
              tenantId={tenantId}
              locationId={locationId}
              active={source === "all" || source === "marketplace"}
              canManage={can("orders.status")}
            />}
          </div>
        </div>
      </div>
    </div>
  );
}
