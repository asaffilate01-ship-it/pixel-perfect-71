import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  MarketplaceOrderCard,
  MarketplaceOrderActions,
  OpsMarketplaceKitchenPanel,
} from "../src/components/ops/marketplace-kitchen-panel";
import {
  marketplaceBoardOrderSchema,
  marketplaceCourierEvidenceSchema,
  type MarketplaceBoardOrder,
} from "../src/lib/mealdeck-marketplace-board";

const stamp = "2026-11-29T12:00:00Z";
const order = marketplaceBoardOrderSchema.parse({
  order_id: "00000000-0000-4000-8000-000000000001",
  connector_id: "00000000-0000-4000-8000-000000000002",
  station_id: "00000000-0000-4000-8000-000000000003",
  station_name: "Hot food",
  brand_id: null,
  brand_name: "Fixture brand",
  marketplace: {
    platform: "deliveroo",
    display_reference: "00Ab-19",
    platform_state: "accepted",
    confirmed_at: stamp,
    sync_state: "idle",
    pending_action: null,
    capabilities: { accept: false, preparing: false, ready: false, handover: false },
  },
  fulfilment: "platform_delivery",
  payment_responsibility: "platform",
  payment_status: "provider_prepaid",
  kitchen_eligible: true,
  preparation_requires_confirmation: false,
  not_before: null,
  currency: "GBP",
  total_pence: 1599,
  placed_at: stamp,
  received_at: stamp,
  hold_reason: null,
  revision: 1,
  items: [
    {
      externalLineId: "original-1",
      name: "Fixture burger",
      quantity: 2,
      unitPricePence: null,
      modifiers: [
        { name: "Extra cheese", quantity: 3 },
        { name: "No onion", quantity: 1 },
      ],
      notes: "Item instruction\nKeep sauce separate",
    },
  ],
  notes: "Order instruction\nSeparate cold drinks",
});
const render = (patch: Partial<MarketplaceBoardOrder> = {}, fresh = true) =>
  renderToStaticMarkup(<MarketplaceOrderCard order={{ ...order, ...patch }} fresh={fresh} />);

describe("Marketplace kitchen presentation with synthetic source evidence", () => {
  test("native acceptance controls respect staff capability, freshness and an existing durable command", () => {
    const actionable: MarketplaceBoardOrder = {
      ...order,
      marketplace: { ...order.marketplace, platform_state: "new" },
      kitchen_eligible: false,
      native_actions: {
        can_accept: true,
        can_refresh: true,
        refresh_mode: "signed_events",
        acceptance: null,
      },
    };
    const actions = (value: MarketplaceBoardOrder, canManage = true, fresh = true) =>
      renderToStaticMarkup(
        <MarketplaceOrderActions
          tenantId={order.order_id}
          locationId={order.station_id}
          order={value}
          canManage={canManage}
          fresh={fresh}
          onChanged={async () => {}}
        />,
      );
    expect(actions(actionable)).toContain("Accept on Deliveroo");
    expect(actions(actionable)).toContain("Check provider updates");
    expect(actions(actionable, false)).not.toContain("<button");
    expect(actions(actionable, true, false)).toMatch(/<button[^>]*disabled/);
    const pending: MarketplaceBoardOrder = {
      ...actionable,
      native_actions: {
        ...actionable.native_actions!,
        can_accept: false,
        acceptance: {
          command_id: order.order_id,
          status: "needs_checking",
          requested_at: stamp,
          confirmed_at: null,
          last_checked_at: stamp,
          problem: "dispatch_uncertain",
        },
      },
    };
    expect(actions(pending)).toContain("Acceptance needs checking");
    expect(actions(pending)).not.toContain("Accept on Deliveroo");
    const cancelled: MarketplaceBoardOrder = {
      ...pending,
      marketplace: { ...order.marketplace, platform_state: "cancelled" },
      native_actions: {
        ...pending.native_actions!,
        acceptance: {
          ...pending.native_actions!.acceptance!,
          status: "confirmed",
          confirmed_at: stamp,
          problem: null,
        },
      },
    };
    const html = actions(cancelled);
    expect(html).toContain(
      "Cancelled by Deliveroo. Any earlier acceptance no longer releases this order.",
    );
    expect(html).not.toContain("Acceptance confirmed by");
    expect(html).not.toContain("text-emerald-900");
  });
  test("renders original reference, every food choice and complete notes without merchant mutation controls", () => {
    const html = render();
    for (const text of [
      "Deliveroo",
      "00Ab-19",
      "Fixture burger",
      "Extra cheese",
      "No onion",
      "Item instruction",
      "Keep sauce separate",
      "Order instruction",
      "Separate cold drinks",
      "£15.99",
    ])
      expect(html).toContain(text);
    expect(html).toContain("3× Extra cheese");
    expect(html).toContain("Confirmed for kitchen preparation");
    expect(html).toContain("Marketplace total");
    expect(html).toContain("Accept, reject and update this order in the Deliveroo merchant app.");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("Collection code");
  });

  test("unverified, new, held, scheduled and stale observations never say ready to prepare", () => {
    const cases: Partial<MarketplaceBoardOrder>[] = [
      { payment_status: "unverified", kitchen_eligible: false },
      { payment_status: "cash_due", kitchen_eligible: false },
      { marketplace: { ...order.marketplace, platform_state: "new" }, kitchen_eligible: false },
      { hold_reason: "snapshot_changed", kitchen_eligible: false },
      { hold_reason: "stale_intake", kitchen_eligible: false },
      { not_before: "2099-11-29T12:00:00Z", kitchen_eligible: false },
    ];
    for (const patch of cases) {
      const html = render(patch);
      expect(html).not.toContain("Confirmed for kitchen preparation");
      expect(html).toContain("Review in Deliveroo");
    }
    expect(render({}, false)).not.toContain("Confirmed for kitchen preparation");
    expect(render({}, false)).toContain("Refresh the feed before relying on this status.");
    expect(render(cases[0])).toContain("Do not collect a second payment");
    expect(render(cases[2])).toContain("Confirm acceptance with the marketplace before preparing.");
    const delayed = render({ hold_reason: "stale_intake", kitchen_eligible: false });
    expect(delayed).toContain(
      "This order arrived late. Check its current status in the merchant app before preparing.",
    );
    expect(delayed).not.toContain("This order changed or returned conflicting status.");
  });

  test("scheduled and legacy Deliveroo acceptance never releases preparation on a timer", () => {
    const scheduled = render({
      preparation_requires_confirmation: true,
      not_before: "2020-01-01T00:00:00Z",
      kitchen_eligible: true,
    });
    expect(scheduled).not.toContain("Confirmed for kitchen preparation");
    expect(scheduled).toContain("Awaiting preparation confirmation in Deliveroo");
    const legacy = { ...order };
    delete legacy.preparation_requires_confirmation;
    expect(
      renderToStaticMarkup(<MarketplaceOrderCard order={legacy} fresh={true} />),
    ).not.toContain("Confirmed for kitchen preparation");
    expect(
      render({
        preparation_requires_confirmation: true,
        marketplace: { ...order.marketplace, platform_state: "preparing" },
      }),
    ).toContain("Confirmed for kitchen preparation");
  });

  test("platform courier ownership and handover remain distinct from customer delivery", () => {
    expect(render()).toContain(
      "The marketplace arranges the driver. Do not request another courier.",
    );
    const handed = render({
      marketplace: { ...order.marketplace, platform_state: "handed_over" },
      kitchen_eligible: false,
    });
    expect(handed).toContain("Handed over on the marketplace");
    expect(handed).toContain("Handover does not confirm customer delivery.");
    expect(handed).not.toContain("Confirmed for kitchen preparation");
    const cancelled = render({
      marketplace: { ...order.marketplace, platform_state: "cancelled" },
      kitchen_eligible: false,
    });
    expect(cancelled).toContain("Cancelled — do not prepare or hand over");
    expect(render({ fulfilment: "merchant_delivery" })).toContain(
      "Arrange delivery through the original merchant workflow",
    );
    expect(render({ fulfilment: "collection" })).toContain("Customer collection");
  });

  test("food, references and notes render as escaped text rather than markup", () => {
    const unsafe = '<img src="x" onerror="alert(1)">';
    const html = render({
      items: [
        {
          ...order.items[0]!,
          name: unsafe,
          modifiers: [{ name: "<script>bad()</script>", quantity: 1 }],
          notes: unsafe,
        },
      ],
      notes: unsafe,
    });
    expect(html).toContain("&lt;img");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
  });

  test("initial authenticated feed screen names all three sources without fabricated orders", () => {
    const html = renderToStaticMarkup(
      <OpsMarketplaceKitchenPanel
        tenantId={order.order_id}
        locationId={order.station_id}
        active={false}
      />,
    );
    for (const name of ["Deliveroo", "Uber Eats", "Just Eat", "All marketplaces", "Needs review"])
      expect(html).toContain(name);
    expect(html).not.toContain("00Ab-19");
    expect(html).not.toContain("Confirmed for kitchen preparation");
  });
});

describe("Read-only Just Eat courier evidence in marketplace tickets", () => {
  const courier = marketplaceCourierEvidenceSchema.parse({
    source: "just_eat_driver_status",
    status: "driverAtRestaurant",
    reported_at: "2026-11-29T12:05:00Z",
    received_at: "2026-11-29T12:06:00Z",
    revision: 2,
    verification: "reported",
    problem: null,
  });
  const justEat: Partial<MarketplaceBoardOrder> = {
    marketplace: { ...order.marketplace, platform: "just_eat" },
    courier_evidence: courier,
  };

  test("reports courier evidence and both times without hiding purchased food or adding actions", () => {
    const html = render(justEat);
    for (const text of [
      "Just Eat courier update",
      "Last saved report",
      "Courier at the restaurant",
      "Reported by Just Eat",
      "Received by MealDeck",
      "29 Nov, 12:05",
      "29 Nov, 12:06",
      "00Ab-19",
      "Fixture burger",
      "3× Extra cheese",
      "No onion",
      "Keep sauce separate",
      "Separate cold drinks",
      "The marketplace arranges the driver. Do not request another courier.",
      "Provider-reported courier progress does not accept an order or complete MealDeck’s KDS.",
    ])
      expect(html).toContain(text);
    expect(html).toMatch(/<time\b[^>]*datetime="2026-11-29T12:05:00Z"/i);
    expect(html).not.toContain("<button");
    expect(html).not.toContain("Live courier");
    expect(html).not.toContain("Collection code");
  });

  test("new and held orders still require restaurant review even when courier delivery is reported", () => {
    for (const patch of [
      {
        marketplace: {
          ...order.marketplace,
          platform: "just_eat" as const,
          platform_state: "new" as const,
        },
      },
      { hold_reason: "snapshot_changed" as const },
      { payment_status: "unverified" as const },
    ]) {
      const html = render({
        ...justEat,
        ...patch,
        kitchen_eligible: false,
        courier_evidence: { ...courier, status: "delivered" },
      });
      expect(html).toContain("Just Eat reports delivery");
      expect(html).toContain("Review in Just Eat");
      expect(html).toContain("Courier activity does not authorise preparation or handover");
      expect(html).not.toContain("Confirmed for kitchen preparation");
      expect(html).not.toContain("Handed over on the marketplace");
    }
  });

  test("contradictory reports preserve the restaurant banner while explicitly requiring review", () => {
    for (const courier_evidence of [
      { ...courier, status: "delivered" as const },
      { ...courier, verification: "needs_checking" as const, problem: "status_regressed" as const },
      {
        ...courier,
        verification: "needs_checking" as const,
        problem: "same_time_conflict" as const,
      },
    ]) {
      const html = render({ ...justEat, courier_evidence });
      expect(html).toContain("Confirmed for kitchen preparation");
      expect(html).toContain("This courier report conflicts with preparation still shown above");
      expect(html).toContain("Check the original Just Eat order before further kitchen work");
      expect(html).not.toContain("Handed over on the marketplace");
    }
    expect(
      render({
        ...justEat,
        courier_evidence: {
          ...courier,
          verification: "needs_checking",
          problem: "status_regressed",
        },
      }),
    ).toContain("A later courier report moved progress backwards");
    expect(
      render({
        ...justEat,
        courier_evidence: {
          ...courier,
          verification: "needs_checking",
          problem: "same_time_conflict",
        },
      }),
    ).toContain("Courier reports conflict at the same reported time");
  });

  test("stale views keep source reports historical and delivery stays separate from physical handover", () => {
    const stale = render(justEat, false);
    expect(stale).toContain("This feed is out of date. Refresh or check the Just Eat merchant app");
    expect(stale).not.toContain("Confirmed for kitchen preparation");
    const handedOver = render({
      ...justEat,
      marketplace: { ...order.marketplace, platform: "just_eat", platform_state: "handed_over" },
      kitchen_eligible: false,
      courier_evidence: { ...courier, status: "delivered" },
    });
    expect(handedOver).toContain("Handed over on the marketplace");
    expect(handedOver).toContain("Just Eat reports delivery");
    expect(handedOver).toContain("does not accept an order or complete MealDeck’s KDS");
  });

  test("absent, cancelled, foreign-source and merchant-delivery evidence never gains a courier display", () => {
    for (const patch of [
      {},
      { ...justEat, courier_evidence: null },
      {
        ...justEat,
        marketplace: {
          ...order.marketplace,
          platform: "just_eat" as const,
          platform_state: "cancelled" as const,
        },
        kitchen_eligible: false,
      },
      { ...justEat, marketplace: { ...order.marketplace, platform: "deliveroo" as const } },
      { ...justEat, marketplace: { ...order.marketplace, platform: "uber_eats" as const } },
      { ...justEat, fulfilment: "merchant_delivery" as const },
      { ...justEat, fulfilment: "collection" as const },
    ])
      expect(render(patch)).not.toContain("Just Eat courier update");
    expect(
      render({
        ...justEat,
        marketplace: { ...order.marketplace, platform: "just_eat", platform_state: "cancelled" },
        kitchen_eligible: false,
      }),
    ).toContain("Cancelled — do not prepare or hand over");
  });
});
