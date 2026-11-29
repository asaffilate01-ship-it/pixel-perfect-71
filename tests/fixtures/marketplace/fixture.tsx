import { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  MarketplaceOrderCard,
  type MarketplacePreparationChange,
} from "../../../src/components/ops/marketplace-kitchen-panel";
import type { MarketplaceBoardOrder } from "../../../src/lib/mealdeck-marketplace-board";
import type { MarketplacePreparation } from "../../../src/lib/mealdeck-marketplace-preparation";
import "../../../src/styles.css";
import "../../../src/components/ops/ops-theme.css";

const uid = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const now = new Date().toISOString();
const sample: MarketplaceBoardOrder = {
  order_id: uid(1),
  connector_id: uid(2),
  station_id: uid(3),
  station_name: "Grill and packing",
  brand_id: null,
  brand_name: "Synthetic QA kitchen",
  marketplace: {
    platform: "deliveroo",
    display_reference: "00AB-19",
    platform_state: "accepted",
    confirmed_at: now,
    sync_state: "idle",
    pending_action: null,
    capabilities: { accept: false, preparing: false, ready: false, handover: false },
  },
  fulfilment: "platform_delivery",
  payment_responsibility: "platform",
  payment_status: "provider_prepaid",
  kitchen_eligible: true,
  not_before: null,
  preparation_requires_confirmation: false,
  currency: "GBP",
  total_pence: 1599,
  placed_at: now,
  received_at: now,
  hold_reason: null,
  revision: 1,
  items: [
    {
      externalLineId: "fixture-main",
      name: "Stir-Fry Doner",
      quantity: 2,
      unitPricePence: 650,
      modifiers: [
        { name: "Included side · Rice", quantity: 2 },
        { name: "Doner flavour · Medium", quantity: 2 },
      ],
      notes: "Keep the selected side with each main.",
    },
    {
      externalLineId: "fixture-extra",
      name: "Additional fries",
      quantity: 1,
      unitPricePence: 299,
      modifiers: [],
      notes: null,
    },
  ],
  notes:
    "Synthetic layout fixture only. Complete food and packing notes remain visible throughout preparation.",
};
const emptyPreparation: MarketplacePreparation = {
  revision: 0,
  item_states: sample.items.map((item) => ({
    external_line_id: item.externalLineId,
    ready_at: null,
  })),
  packed_at: null,
  can_update: true,
  can_send_ready: false,
  ready_signal: null,
};
const acknowledged: MarketplacePreparation = {
  revision: 5,
  item_states: emptyPreparation.item_states.map((item) => ({ ...item, ready_at: now })),
  packed_at: now,
  can_update: false,
  can_send_ready: false,
  ready_signal: {
    command_id: uid(8),
    status: "acknowledged",
    requested_at: now,
    acknowledged_at: now,
    problem: null,
  },
};
const staticSamples: MarketplaceBoardOrder[] = [
  {
    ...sample,
    order_id: uid(4),
    marketplace: {
      ...sample.marketplace,
      platform: "uber_eats",
      display_reference: "00031-UE",
      platform_state: "preparing",
    },
    fulfilment: "merchant_delivery",
    preparation: {
      ...emptyPreparation,
      revision: 1,
      item_states: emptyPreparation.item_states.map((item, i) => ({
        ...item,
        ready_at: i === 0 ? now : null,
      })),
    },
  },
  {
    ...sample,
    order_id: uid(5),
    marketplace: {
      ...sample.marketplace,
      platform: "just_eat",
      display_reference: "00062-JE",
      platform_state: "new",
    },
    fulfilment: "collection",
    kitchen_eligible: false,
    preparation: { ...emptyPreparation, can_update: false },
  },
  {
    ...sample,
    order_id: uid(6),
    marketplace: {
      ...sample.marketplace,
      display_reference: "CANCELLED-ROO",
      platform_state: "cancelled",
    },
    kitchen_eligible: false,
    preparation: acknowledged,
  },
];
export function Fixture() {
  const [state, setState] = useState({ preparation: emptyPreparation, requests: 0 });
  const [fresh, setFresh] = useState(true);
  const [uncertain, setUncertain] = useState(false);
  const [refreshes, setRefreshes] = useState(0);
  function change(change: MarketplacePreparationChange) {
    setState((previous) => {
      const prep = previous.preparation;
      if (!fresh || prep.ready_signal) return previous;
      const at = new Date().toISOString();
      let next = { ...prep, revision: prep.revision + 1 };
      if (change.action === "set_item_ready") {
        next.item_states = prep.item_states.map((item) =>
          item.external_line_id === change.externalLineId
            ? { ...item, ready_at: change.ready ? at : null }
            : item,
        );
        if (!change.ready) next.packed_at = null;
      } else if (change.action === "set_packed") {
        if (change.packed && prep.item_states.some((item) => item.ready_at === null))
          return previous;
        next.packed_at = change.packed ? at : null;
      } else {
        if (!prep.can_send_ready || !prep.packed_at) return previous;
        next = {
          ...next,
          can_update: false,
          can_send_ready: false,
          ready_signal: {
            command_id: uid(9),
            status: uncertain ? "needs_checking" : "acknowledged",
            requested_at: at,
            acknowledged_at: uncertain ? null : at,
            problem: uncertain ? "dispatch_uncertain" : null,
          },
        };
        return { preparation: next, requests: previous.requests + 1 };
      }
      next.can_send_ready =
        next.packed_at !== null && next.item_states.every((item) => item.ready_at !== null);
      return { ...previous, preparation: next };
    });
  }
  return (
    <main className="md-ops min-h-screen p-3 sm:p-6">
      <div className="mx-auto max-w-6xl space-y-5">
        <header>
          <p className="text-xs font-bold md-ops-muted">
            SYNTHETIC QA · NO LIVE ORDERS OR PROVIDER REQUESTS
          </p>
          <h1 className="mt-2 text-2xl font-black md-ops-ink">Marketplace kitchen orders</h1>
        </header>
        <section
          aria-label="Synthetic fixture controls"
          className="md-ops-card flex flex-wrap items-center gap-3 p-4"
        >
          <h2 className="w-full font-bold md-ops-ink">Fixture scenarios</h2>
          <button
            className="md-ops-button md-ops-secondary"
            onClick={() => setFresh((value) => !value)}
          >
            {fresh ? "Show stale board" : "Restore fresh board"}
          </button>
          <button
            className="md-ops-button md-ops-secondary"
            aria-pressed={uncertain}
            onClick={() => setUncertain((value) => !value)}
          >
            Use uncertain response
          </button>
          <button
            className="md-ops-button md-ops-secondary"
            onClick={() => {
              setState({ preparation: emptyPreparation, requests: 0 });
              setFresh(true);
              setRefreshes(0);
            }}
          >
            Reset fixture
          </button>
          <output className="text-sm md-ops-text" aria-label="Synthetic ready requests">
            {state.requests}
          </output>
          <output className="text-sm md-ops-text" aria-label="Synthetic refreshes">
            {refreshes}
          </output>
        </section>
        <section aria-label="Synthetic kitchen tickets" className="space-y-4">
          <h2 className="text-xl font-bold md-ops-ink">Kitchen tickets</h2>
          <div className="grid items-start gap-4 lg:grid-cols-2">
            <MarketplaceOrderCard
              order={{ ...sample, preparation: state.preparation }}
              fresh={fresh}
              preparationControls={{
                canManage: true,
                busy: null,
                needsRefresh: false,
                onChange: change,
                onRefresh: () => setRefreshes((value) => value + 1),
              }}
            />
            {staticSamples.map((order) => (
              <MarketplaceOrderCard
                key={order.order_id}
                order={order}
                fresh
                preparationControls={
                  order.marketplace.platform === "just_eat"
                    ? {
                        canManage: true,
                        busy: null,
                        needsRefresh: false,
                        onChange: () => {
                          throw new Error("Blocked source must not change preparation");
                        },
                        onRefresh: () => {},
                      }
                    : undefined
                }
              />
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
