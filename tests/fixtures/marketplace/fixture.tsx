import { useCallback, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  MarketplaceOrderCard,
  type MarketplacePreparationChange,
} from "../../../src/components/ops/marketplace-kitchen-panel";
import type { MarketplaceBoardOrder } from "../../../src/lib/mealdeck-marketplace-board";
import type { MarketplacePreparation } from "../../../src/lib/mealdeck-marketplace-preparation";
import { MarketplaceHistoryPanel } from "../../../src/components/ops/marketplace-history-panel";
import type {
  MarketplaceHistoryInput,
  MarketplaceHistoryResult,
  MarketplaceHistorySummary,
} from "../../../src/lib/mealdeck-marketplace-history";
import "../../../src/styles.css";
import "../../../src/styles.mealdeck-rebuild.css";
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

const historyOrders: MarketplaceBoardOrder[] = Array.from({ length: 30 }, (_, index) => {
  const at = new Date(Date.UTC(2020, 0, 31, 12) - index * 60_000)
    .toISOString()
    .replace(".000Z", ".123456Z");
  const platform = (["deliveroo", "uber_eats", "just_eat"] as const)[index % 3]!;
  return {
    ...sample,
    order_id: uid(100 + index),
    marketplace: {
      ...sample.marketplace,
      platform,
      display_reference:
        index === 0
          ? "HIST_%+000"
          : index === 2
            ? "LONG-" + "0".repeat(75)
            : "ARCHIVE-" + String(index).padStart(3, "0"),
      platform_state:
        platform === "deliveroo" ? "cancelled" : platform === "uber_eats" ? "handed_over" : "new",
      confirmed_at: at,
      sync_state: platform === "just_eat" ? "needs_checking" : "unconfigured",
    },
    kitchen_eligible: false,
    placed_at: at,
    received_at: at,
    hold_reason: platform === "just_eat" ? "snapshot_changed" : null,
    revision: 4,
    native_actions: {
      can_accept: false,
      can_refresh: false,
      refresh_mode: "unsupported",
      acceptance:
        platform === "just_eat"
          ? null
          : {
              command_id: uid(200 + index),
              status: platform === "deliveroo" ? "confirmed" : "needs_checking",
              requested_at: at,
              confirmed_at: platform === "deliveroo" ? at : null,
              last_checked_at: at,
              problem: platform === "deliveroo" ? null : "dispatch_uncertain",
            },
    },
    preparation: {
      revision: platform === "deliveroo" ? 5 : 1,
      item_states: sample.items.map((item, position) => ({
        external_line_id: item.externalLineId,
        ready_at: platform === "deliveroo" || position === 0 ? at : null,
      })),
      packed_at: platform === "deliveroo" ? at : null,
      can_update: false,
      can_send_ready: false,
      ready_signal:
        platform === "deliveroo"
          ? {
              command_id: uid(300 + index),
              status: "sending",
              requested_at: at,
              acknowledged_at: null,
              problem: "awaiting_acknowledgement",
            }
          : null,
    },
  };
});
function reasons(order: MarketplaceBoardOrder): MarketplaceHistorySummary["reviewReasons"] {
  return [
    ...(order.hold_reason ? ["source_held" as const] : []),
    ...(order.native_actions?.acceptance && order.native_actions.acceptance.status !== "confirmed"
      ? ["acceptance_unconfirmed" as const]
      : []),
    ...(order.preparation?.ready_signal && order.preparation.ready_signal.status !== "acknowledged"
      ? ["ready_unconfirmed" as const]
      : []),
  ];
}
function savedHistory(input: MarketplaceHistoryInput): MarketplaceHistoryResult {
  const envelope = {
    version: 1 as const,
    readOnly: true as const,
    tenantId: input.tenantId,
    locationId: input.locationId,
    checkedAt: new Date().toISOString(),
  };
  if (input.action === "detail") {
    const order = historyOrders.find((candidate) => candidate.order_id === input.orderId)!;
    return { ...envelope, action: "detail", order, reviewReasons: reasons(order) };
  }
  const candidates = (input.locationId === uid(81) ? historyOrders : []).filter(
    (order) =>
      (input.platform === "all" || input.platform === order.marketplace.platform) &&
      (input.view !== "completed" ||
        ["handed_over", "cancelled"].includes(order.marketplace.platform_state)) &&
      (input.view !== "needs_checking" || reasons(order).length > 0) &&
      (input.reference === null || order.marketplace.display_reference === input.reference) &&
      (!input.cursor ||
        order.received_at < input.cursor.receivedAt ||
        (order.received_at === input.cursor.receivedAt && order.order_id < input.cursor.orderId)),
  );
  const rows: MarketplaceHistorySummary[] = candidates.slice(0, 25).map((order) => ({
    orderId: order.order_id,
    platform: order.marketplace.platform,
    displayReference: order.marketplace.display_reference,
    stationName: order.station_name,
    brandName: order.brand_name,
    platformState: order.marketplace.platform_state,
    fulfilment: order.fulfilment,
    placedAt: order.placed_at,
    receivedAt: order.received_at,
    totalPence: order.total_pence,
    revision: order.revision,
    preparationRevision: order.preparation?.revision ?? 0,
    acceptanceStatus: order.native_actions?.acceptance?.status ?? null,
    readySignalStatus: order.preparation?.ready_signal?.status ?? null,
    reviewReasons: reasons(order),
  }));
  const last = rows.at(-1);
  return {
    ...envelope,
    action: "list",
    platform: input.platform,
    view: input.view,
    reference: input.reference,
    pageSize: 25,
    rows,
    hasMore: candidates.length > 25,
    nextCursor:
      candidates.length > 25 && last
        ? { receivedAt: last.receivedAt, orderId: last.orderId }
        : null,
  };
}

export function Fixture() {
  const [state, setState] = useState({ preparation: emptyPreparation, requests: 0 });
  const [fresh, setFresh] = useState(true);
  const [uncertain, setUncertain] = useState(false);
  const [refreshes, setRefreshes] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyKitchen, setHistoryKitchen] = useState(uid(81));
  const [historyReads, setHistoryReads] = useState(0);
  const [historyCursor, setHistoryCursor] = useState("none");
  const [historyDelay, setHistoryDelay] = useState<"list" | "detail" | null>(null);
  const delay = useRef<"list" | "detail" | null>(null);
  const delayed = useRef<Array<() => void>>([]);
  const requestHistory = useCallback(
    async (input: MarketplaceHistoryInput, _signal: AbortSignal) => {
      setHistoryReads((value) => value + 1);
      if (input.action === "list") setHistoryCursor(input.cursor?.receivedAt ?? "none");
      // Deliberately return held responses even after abort so the actual history
      // panel must discard stale scope/filter/detail completions itself.
      if (delay.current === input.action)
        return await new Promise<MarketplaceHistoryResult>((resolve) =>
          delayed.current.push(() => resolve(savedHistory(input))),
        );
      return savedHistory(input);
    },
    [],
  );
  function delayHistory(kind: "list" | "detail") {
    const next = delay.current === kind ? null : kind;
    delay.current = next;
    setHistoryDelay(next);
  }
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
        <section
          aria-label="Synthetic history controls"
          className="md-ops-card flex flex-wrap items-center gap-3 p-4"
        >
          <h2 className="w-full text-xl font-bold md-ops-ink">Saved history scenarios</h2>
          <button
            type="button"
            className="md-ops-button md-ops-secondary"
            onClick={() => setHistoryOpen((value) => !value)}
          >
            {historyOpen ? "Close saved history fixture" : "Open saved history fixture"}
          </button>
          <button
            type="button"
            className="md-ops-button md-ops-secondary"
            aria-pressed={historyDelay === "list"}
            onClick={() => delayHistory("list")}
          >
            Delay history lists
          </button>
          <button
            type="button"
            className="md-ops-button md-ops-secondary"
            aria-pressed={historyDelay === "detail"}
            onClick={() => delayHistory("detail")}
          >
            Delay history details
          </button>
          <button
            type="button"
            className="md-ops-button md-ops-secondary"
            onClick={() => {
              const pending = delayed.current;
              delayed.current = [];
              pending.forEach((finish) => finish());
            }}
          >
            Release delayed history
          </button>
          <button
            type="button"
            className="md-ops-button md-ops-secondary"
            onClick={() => setHistoryKitchen((value) => (value === uid(81) ? uid(82) : uid(81)))}
          >
            Switch history kitchen
          </button>
          <output className="text-sm md-ops-text" aria-label="Synthetic history reads">
            {historyReads}
          </output>
          <output
            className="max-w-full break-all text-xs md-ops-text"
            aria-label="Synthetic history cursor"
          >
            {historyCursor}
          </output>
        </section>
        {historyOpen && (
          <MarketplaceHistoryPanel
            tenantId={uid(80)}
            locationId={historyKitchen}
            requestHistory={requestHistory}
          />
        )}
      </div>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
