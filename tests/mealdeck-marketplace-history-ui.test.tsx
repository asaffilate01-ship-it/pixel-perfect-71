import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  MarketplaceHistoryDetailCard,
  MarketplaceHistoryPanel,
  MarketplaceHistoryResults,
} from "../src/components/ops/marketplace-history-panel";
import {
  MarketplaceOrderCard,
  OpsMarketplaceKitchenPanel,
} from "../src/components/ops/marketplace-kitchen-panel";
import {
  marketplaceHistoryDetailSchema,
  marketplaceHistoryListSchema,
  type MarketplaceHistoryDetail,
} from "../src/lib/mealdeck-marketplace-history";

const uid = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const stamp = "2020-01-30T12:00:00.123456Z";
const scope = { tenantId: uid(1), locationId: uid(2) };
const detail = marketplaceHistoryDetailSchema.parse({
  ...scope,
  version: 1,
  action: "detail",
  readOnly: true,
  checkedAt: "2026-11-29T12:00:00Z",
  reviewReasons: ["ready_unconfirmed"],
  order: {
    order_id: uid(3),
    connector_id: uid(4),
    station_id: uid(5),
    station_name: "Original kitchen",
    brand_id: null,
    brand_name: "Fixture brand",
    marketplace: {
      platform: "deliveroo",
      display_reference: "HIST_%+001",
      platform_state: "cancelled",
      confirmed_at: stamp,
      sync_state: "unconfigured",
      pending_action: null,
      capabilities: { accept: false, preparing: false, ready: false, handover: false },
    },
    fulfilment: "platform_delivery",
    payment_responsibility: "platform",
    payment_status: "provider_prepaid",
    kitchen_eligible: false,
    preparation_requires_confirmation: false,
    not_before: null,
    currency: "GBP",
    total_pence: 1599,
    placed_at: stamp,
    received_at: stamp,
    hold_reason: null,
    revision: 4,
    items: [
      {
        externalLineId: "frozen-main",
        name: "Original main",
        quantity: 2,
        unitPricePence: 650,
        modifiers: [
          { name: "Included side · Rice", quantity: 2 },
          { name: "Extra cheese", quantity: 3 },
        ],
        notes: "Keep the side with each main.\nSauce separate.",
      },
    ],
    notes: "Original order note\nKeep cold drinks separate.",
    native_actions: {
      can_accept: false,
      can_refresh: false,
      refresh_mode: "unsupported",
      acceptance: {
        command_id: uid(6),
        status: "confirmed",
        requested_at: stamp,
        confirmed_at: stamp,
        last_checked_at: stamp,
        problem: null,
      },
    },
    preparation: {
      revision: 5,
      item_states: [{ external_line_id: "frozen-main", ready_at: stamp }],
      packed_at: stamp,
      can_update: false,
      can_send_ready: false,
      ready_signal: {
        command_id: uid(7),
        status: "sending",
        requested_at: stamp,
        acknowledged_at: null,
        problem: "awaiting_acknowledgement",
      },
    },
  },
});
const page = marketplaceHistoryListSchema.parse({
  ...scope,
  version: 1,
  action: "list",
  readOnly: true,
  checkedAt: "2026-11-29T12:00:00Z",
  platform: "all",
  view: "needs_checking",
  reference: null,
  pageSize: 25,
  hasMore: false,
  nextCursor: null,
  rows: [
    {
      orderId: detail.order.order_id,
      platform: "deliveroo",
      displayReference: detail.order.marketplace.display_reference,
      stationName: detail.order.station_name,
      brandName: detail.order.brand_name,
      platformState: "cancelled",
      fulfilment: "platform_delivery",
      placedAt: stamp,
      receivedAt: stamp,
      totalPence: 1599,
      revision: 4,
      preparationRevision: 5,
      acceptanceStatus: "confirmed",
      readySignalStatus: "sending",
      reviewReasons: ["ready_unconfirmed"],
    },
  ],
});

describe("Read-only marketplace history presentation", () => {
  test("saved detail preserves complete food, dates and separate original command records", () => {
    const html = renderToStaticMarkup(<MarketplaceHistoryDetailCard detail={detail} />);
    for (const text of [
      "Original main",
      "2×",
      "2× Included side · Rice",
      "3× Extra cheese",
      "Keep the side with each main.",
      "Sauce separate.",
      "Original order note",
      "Keep cold drinks separate.",
      "£15.99",
      "HIST_%+001",
      "Saved source: Cancelled",
      "Saved acceptance record",
      "Acceptance confirmation saved from Deliveroo",
      "Source confirmation",
      "Last saved check",
      "30 Jan 2020",
      "Saved prepared check · all 2×",
      "Packing recorded",
      "Ready request saved — acknowledgement not recorded",
      "Ready acknowledgement not recorded",
    ])
      expect(html).toContain(text);
    expect(html).toMatch(/datetime="2020-01-30T12:00:00\.123456Z"/i);
    expect(html).not.toContain("<button");
    expect(html).not.toContain("Sending ready signal");
    expect(html).not.toContain("Confirmed for kitchen preparation");
    expect(html).not.toContain("Refresh preparation");
    expect(html).not.toContain("Accept, reject and update");
    expect(html).not.toContain("Arrange delivery through");
    expect(html).not.toContain("Current courier position");
  });

  test("saved mode suppresses even accidentally supplied actions and active preparation controls", () => {
    const unsafe = {
      ...detail.order,
      kitchen_eligible: true,
      marketplace: { ...detail.order.marketplace, platform_state: "accepted" as const },
      preparation: {
        ...detail.order.preparation!,
        can_update: true,
        can_send_ready: true,
        ready_signal: null,
      },
    };
    const html = renderToStaticMarkup(
      <MarketplaceOrderCard
        order={unsafe}
        fresh
        savedHistory
        actions={<button>Accept on Deliveroo</button>}
        preparationControls={{
          canManage: true,
          busy: null,
          needsRefresh: true,
          error: "Active action error",
          onChange: () => {
            throw new Error("History cannot mutate");
          },
          onRefresh: () => {
            throw new Error("History cannot refresh providers");
          },
        }}
      />,
    );
    expect(html).not.toContain("<button");
    expect(html).not.toContain("Accept on Deliveroo");
    expect(html).not.toContain("Active action error");
    expect(html).not.toContain("Refresh the feed");
    expect(html).not.toContain("Check every food line");
    expect(html).not.toContain("Confirmed for kitchen preparation");
    expect(html).toContain("Saved marketplace record");
    expect(html).toContain("No ready-signal request is saved");
  });

  test("acknowledgements and unconfirmed acceptance remain historical after cancellation", () => {
    const acknowledged: MarketplaceHistoryDetail = {
      ...detail,
      reviewReasons: ["acceptance_unconfirmed"],
      order: {
        ...detail.order,
        native_actions: {
          ...detail.order.native_actions!,
          acceptance: {
            ...detail.order.native_actions!.acceptance!,
            status: "sending",
            confirmed_at: null,
            problem: "dispatch_uncertain",
          },
        },
        preparation: {
          ...detail.order.preparation!,
          ready_signal: {
            ...detail.order.preparation!.ready_signal!,
            status: "acknowledged",
            acknowledged_at: stamp,
            problem: null,
          },
        },
      },
    };
    const html = renderToStaticMarkup(<MarketplaceHistoryDetailCard detail={acknowledged} />);
    expect(html).toContain("Acceptance request saved — source confirmation not recorded");
    expect(html).toContain("Saved Deliveroo ready acknowledgement");
    expect(html).toContain("Saved source: Cancelled");
    expect(html).not.toContain("Sending");
    expect(html).not.toContain("text-emerald");
    expect(html).not.toContain("<button");
  });

  test("records without preparation or acceptance do not invent kitchen progress", () => {
    const value: MarketplaceHistoryDetail = {
      ...detail,
      reviewReasons: [],
      order: {
        ...detail.order,
        native_actions: { ...detail.order.native_actions!, acceptance: null },
        preparation: null,
      },
    };
    const html = renderToStaticMarkup(<MarketplaceHistoryDetailCard detail={value} />);
    expect(html).toContain("No MealDeck acceptance request is saved");
    expect(html).not.toContain("Packing recorded");
    expect(html).not.toContain("Saved prepared check");
    expect(html).not.toContain("No ready-signal request");
  });

  test("saved Just Eat courier evidence uses historical copy without new restaurant authority", () => {
    const value: MarketplaceHistoryDetail = {
      ...detail,
      reviewReasons: [],
      order: {
        ...detail.order,
        marketplace: {
          ...detail.order.marketplace,
          platform: "just_eat",
          platform_state: "new",
          sync_state: "idle",
        },
        native_actions: { ...detail.order.native_actions!, acceptance: null },
        preparation: null,
        courier_evidence: {
          source: "just_eat_driver_status",
          status: "driverAtRestaurant",
          reported_at: stamp,
          received_at: stamp,
          revision: 1,
          verification: "reported",
          problem: null,
        },
      },
    };
    const html = renderToStaticMarkup(<MarketplaceHistoryDetailCard detail={value} />);
    expect(html).toContain("Saved Just Eat courier evidence");
    expect(html).toContain("Courier at the restaurant");
    expect(html).toContain("does not establish the courier’s current position");
    expect(html).not.toContain("This order still needs restaurant review");
    expect(html).not.toContain("Confirm physical kitchen handover");
    expect(html).not.toContain("<button");
  });

  test("summary shows exact references, unresolved evidence and one read-only detail control", () => {
    const html = renderToStaticMarkup(<MarketplaceHistoryResults page={page} onOpen={() => {}} />);
    expect(html).toContain('aria-label="Saved marketplace results"');
    expect(html).toContain("HIST_%+001");
    expect(html).toContain("Ready acknowledgement not recorded");
    expect(html).toContain("Saved source: Cancelled");
    expect(html).toContain("Acceptance confirmation saved");
    expect(html).toContain("30 Jan 2020");
    expect(html).toContain('aria-label="View saved Deliveroo order HIST_%+001"');
    expect(html.match(/<button\b/g)?.length).toBe(1);
    expect(html).not.toContain("Sending");
    for (const view of ["needs_checking", "completed", "all"] as const) {
      const empty = renderToStaticMarkup(
        <MarketplaceHistoryResults page={{ ...page, view, rows: [] }} onOpen={() => {}} />,
      );
      expect(empty).toContain('role="status"');
      expect(empty).not.toContain("<button");
      expect(empty).toContain(
        view === "needs_checking" ? "No saved orders need checking" : "No saved orders match",
      );
    }
  });

  test("references and notes are escaped, including historical records", () => {
    const dangerous = '<img src=x onerror="bad()">';
    const value: MarketplaceHistoryDetail = {
      ...detail,
      order: {
        ...detail.order,
        notes: dangerous,
        items: [
          {
            ...detail.order.items[0]!,
            name: dangerous,
            modifiers: [{ name: "<script>bad()</script>", quantity: 1 }],
          },
        ],
      },
    };
    const html = renderToStaticMarkup(<MarketplaceHistoryDetailCard detail={value} />);
    expect(html).toContain("&lt;img");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
  });

  test("history starts with explicit exact filters and an inactive scope never reads", () => {
    let reads = 0;
    const requester = async () => {
      reads += 1;
      return page;
    };
    const closed = renderToStaticMarkup(
      <MarketplaceHistoryPanel {...scope} active={false} requestHistory={requester} />,
    );
    expect(closed).toContain("Open saved history from your current authorised kitchen");
    expect(closed).not.toContain("HIST_%+001");
    const open = renderToStaticMarkup(
      <MarketplaceHistoryPanel {...scope} requestHistory={requester} />,
    );
    for (const text of [
      "Exact marketplace reference",
      "All marketplaces",
      "Deliveroo",
      "Uber Eats",
      "Just Eat",
      "Needs checking",
      "Searching saved history",
      "Loading saved marketplace records",
    ])
      expect(open).toContain(text);
    expect(open).toContain('value="needs_checking" selected');
    expect(open).toMatch(/maxlength="80"/i);
    expect(reads).toBe(0);
    const workspace = renderToStaticMarkup(
      <OpsMarketplaceKitchenPanel {...scope} active={false} />,
    );
    expect(workspace).toContain('aria-label="Marketplace workspace"');
    expect(workspace).toContain("Saved history");
    expect(workspace).toContain("Active orders");
    expect(workspace).not.toContain("HIST_%+001");
  });
});
