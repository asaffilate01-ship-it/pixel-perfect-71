import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  MarketplaceOrderCard,
  MarketplaceOrderActions,
  MarketplaceHeldEvents,
  OpsMarketplaceKitchenPanel,
  type MarketplacePreparationControls,
} from "../src/components/ops/marketplace-kitchen-panel";
import {
  marketplaceBoardOrderSchema,
  marketplaceCourierEvidenceSchema,
  type MarketplaceBoardOrder,
} from "../src/lib/mealdeck-marketplace-board";
import { marketplacePreparationSchema } from "../src/lib/mealdeck-marketplace-preparation";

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
  test("held-event warnings follow the selected source and never render an empty warning", () => {
    const events = [
      {
        connector_id: order.connector_id,
        platform: "uber_eats" as const,
        external_order_id: "UE-0002",
        received_at: stamp,
        reason: "provider_review_required" as const,
      },
    ];
    expect(renderToStaticMarkup(<MarketplaceHeldEvents events={events} source="deliveroo" />)).toBe(
      "",
    );
    expect(renderToStaticMarkup(<MarketplaceHeldEvents events={[]} source="all" />)).toBe("");
    for (const source of ["all", "uber_eats"] as const) {
      const html = renderToStaticMarkup(<MarketplaceHeldEvents events={events} source={source} />);
      expect(html).toContain("Marketplace orders requiring review");
      expect(html).toContain("UE-0002");
      expect(html).toContain("Uber Eats");
    }
  });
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

describe("Saved marketplace preparation controls", () => {
  const kitchenOrder: MarketplaceBoardOrder = {
    ...order,
    items: [
      ...order.items,
      {
        externalLineId: "original-2",
        name: "Cold drink",
        quantity: 1,
        unitPricePence: null,
        modifiers: [],
        notes: "Pack chilled",
      },
    ],
  };
  const empty = marketplacePreparationSchema.parse({
    revision: 0,
    item_states: kitchenOrder.items.map((item) => ({
      external_line_id: item.externalLineId,
      ready_at: null,
    })),
    packed_at: null,
    can_update: true,
    can_send_ready: false,
    ready_signal: null,
  });
  const prepared = marketplacePreparationSchema.parse({
    ...empty,
    revision: 2,
    item_states: empty.item_states.map((item) => ({ ...item, ready_at: stamp })),
  });
  const packed = marketplacePreparationSchema.parse({
    ...prepared,
    revision: 3,
    packed_at: stamp,
    can_send_ready: true,
  });
  const sending = marketplacePreparationSchema.parse({
    ...packed,
    revision: 4,
    can_update: false,
    can_send_ready: false,
    ready_signal: {
      command_id: order.order_id,
      status: "sending",
      requested_at: stamp,
      acknowledged_at: null,
      problem: "awaiting_acknowledgement",
    },
  });
  const controls: MarketplacePreparationControls = {
    canManage: true,
    busy: null,
    needsRefresh: false,
    onChange: () => {},
    onRefresh: () => {},
  };
  const show = (
    preparation: MarketplaceBoardOrder["preparation"] = empty,
    patch: Partial<MarketplaceBoardOrder> = {},
    controlPatch: Partial<MarketplacePreparationControls> = {},
    fresh = true,
  ) =>
    renderToStaticMarkup(
      <MarketplaceOrderCard
        order={{ ...kitchenOrder, ...patch, preparation }}
        fresh={fresh}
        preparationControls={{ ...controls, ...controlPatch }}
      />,
    );
  const button = (html: string, text: string) => {
    const found = (html.match(/<button\b[\s\S]*?<\/button>/g) ?? []).find((entry) =>
      entry.includes(text),
    );
    expect(found).toBeDefined();
    return found!;
  };

  test("whole-line checks retain every quantity, choice and note and packing needs all lines", () => {
    const html = show();
    for (const text of [
      "Fixture burger",
      "2×",
      "3× Extra cheese",
      "No onion",
      "Item instruction",
      "Keep sauce separate",
      "Order instruction",
      "Separate cold drinks",
      "Cold drink",
      "Pack chilled",
      "Each prepared check covers every unit, modifier and instruction on that food line.",
      "0 of 2 food lines prepared",
      "Kitchen preparation",
      "Confirm all food packed",
    ])
      expect(html).toContain(text);
    expect(button(html, "Mark all 2× prepared")).toContain('aria-pressed="false"');
    expect(button(html, "Mark all 2× prepared")).not.toContain("disabled");
    expect(button(html, "Confirm all food packed")).toContain("disabled");
    expect(html).not.toContain("Food cooked and packed — send ready signal");
    const partial = show({
      ...empty,
      revision: 1,
      item_states: [{ ...empty.item_states[0]!, ready_at: stamp }, empty.item_states[1]!],
    });
    expect(partial).toContain("1 of 2 food lines prepared");
    expect(button(partial, "Prepared · all 2×")).toContain('aria-pressed="true"');
    expect(button(partial, "Confirm all food packed")).toContain("disabled");
  });

  test("packing and the Deliveroo signal require separate explicit controls and preserve source state", () => {
    const readyToPack = show(prepared);
    expect(button(readyToPack, "Confirm all food packed")).not.toContain("disabled");
    expect(readyToPack).not.toContain("Food cooked and packed — send ready signal");
    const html = show(packed);
    expect(html).toContain("All food packed");
    expect(button(html, "Reopen packing")).not.toContain("disabled");
    expect(button(html, "Food cooked and packed — send ready signal")).not.toContain("disabled");
    expect(html).toContain(">Accepted<");
    expect(html).toContain("Marketplace acceptance, payment and physical handover stay separate");
    expect(html).not.toContain("Handed over on the marketplace");
    expect(html).not.toContain("Collection code");
  });

  test("staff permission, current kitchen eligibility and fresh source evidence gate every mutation", () => {
    const readOnly = show(packed, {}, { canManage: false });
    expect(readOnly).not.toContain("<button");
    expect(readOnly).toContain("Your role can view the saved preparation checks");
    const frozen = show({ ...packed, can_update: false, can_send_ready: false });
    expect(button(frozen, "Reopen packing")).toContain("disabled");
    for (const [patch, fresh] of [
      [{}, false],
      [{ kitchen_eligible: false }, true],
      [{ kitchen_eligible: false, hold_reason: "snapshot_changed" }, true],
      [{ kitchen_eligible: false, payment_status: "unverified" }, true],
      [
        { kitchen_eligible: false, marketplace: { ...order.marketplace, platform_state: "new" } },
        true,
      ],
      [
        {
          kitchen_eligible: false,
          marketplace: { ...order.marketplace, platform_state: "cancelled" },
        },
        true,
      ],
      [{ preparation_requires_confirmation: true }, true],
      [{ not_before: "2099-11-29T12:00:00Z" }, true],
    ] as [Partial<MarketplaceBoardOrder>, boolean][]) {
      const html = show(packed, patch, {}, fresh);
      expect(button(html, "Prepared · all 2×")).toContain("disabled");
      expect(button(html, "Reopen packing")).toContain("disabled");
      expect(button(html, "Food cooked and packed — send ready signal")).toContain("disabled");
    }
  });

  test("unsupported providers, legacy capabilities and courier reports cannot offer the ready signal", () => {
    for (const patch of [
      { marketplace: { ...order.marketplace, platform: "uber_eats" as const } },
      { marketplace: { ...order.marketplace, platform: "just_eat" as const } },
      { fulfilment: "collection" as const },
      { fulfilment: "merchant_delivery" as const },
    ])
      expect(show(packed, patch)).not.toContain("Food cooked and packed — send ready signal");
    const legacy = show(null, {
      marketplace: {
        ...order.marketplace,
        capabilities: { ...order.marketplace.capabilities, ready: true },
      },
    });
    expect(legacy).not.toContain("Kitchen preparation");
    expect(legacy).not.toContain("Food cooked and packed — send ready signal");
    const courier = show(empty, {
      kitchen_eligible: false,
      marketplace: { ...order.marketplace, platform: "just_eat", platform_state: "new" },
      courier_evidence: {
        source: "just_eat_driver_status",
        status: "delivered",
        reported_at: stamp,
        received_at: stamp,
        revision: 1,
        verification: "reported",
        problem: null,
      },
    });
    expect(courier).toContain("Just Eat reports delivery");
    expect(courier).toContain("Courier activity does not authorise preparation or handover");
    expect(button(courier, "Mark all 2× prepared")).toContain("disabled");
    expect(courier).not.toContain("Food cooked and packed — send ready signal");
  });

  test("uncertain local changes pause further mutations until an explicit refresh", () => {
    const html = show(
      packed,
      {},
      {
        needsRefresh: true,
        error: "The response was not confirmed. Check the saved preparation.",
      },
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("Refresh to check the saved preparation before another change");
    expect(button(html, "Prepared · all 2×")).toContain("disabled");
    expect(button(html, "Food cooked and packed — send ready signal")).toContain("disabled");
    expect(button(html, "Refresh preparation")).not.toContain("disabled");
    const pending = show(
      empty,
      {},
      {
        needsRefresh: true,
        busy: { action: "set_item_ready", externalLineId: "original-1", ready: true },
      },
    );
    expect(button(pending, "Saving prepared check…")).toContain("disabled");
    expect(button(pending, "Mark all 1× prepared")).toContain("disabled");
  });

  test("saved ready transport history locks checks without claiming source-ready or handover", () => {
    const variants = [
      [sending, "Sending ready signal to Deliveroo"],
      [
        {
          ...sending,
          revision: 5,
          ready_signal: {
            ...sending.ready_signal!,
            status: "acknowledged",
            acknowledged_at: stamp,
            problem: null,
          },
        },
        "Ready signal acknowledged by Deliveroo",
      ],
      [
        {
          ...sending,
          revision: 5,
          ready_signal: {
            ...sending.ready_signal!,
            status: "needs_checking",
            problem: "dispatch_uncertain",
          },
        },
        "Ready signal needs checking in Deliveroo",
      ],
    ] as const;
    for (const [preparation, message] of variants) {
      const html = show(preparation);
      expect(html).toContain(message);
      expect(html).toContain('role="group"');
      expect(html).toContain('aria-label="Deliveroo ready signal"');
      expect(html).toContain("The saved checklist and packing are locked");
      expect(html).toContain("does not confirm a source status change or physical handover");
      expect(html).toContain(">Accepted<");
      expect(html).toContain("3× Extra cheese");
      expect(html).not.toContain("Reopen packing");
      expect(html).not.toContain("Mark all 2× prepared");
      expect(html).not.toContain("Food cooked and packed — send ready signal");
      expect(html).not.toContain("Handed over on the marketplace");
    }
    const cancelled = show(sending, {
      kitchen_eligible: false,
      marketplace: { ...order.marketplace, platform_state: "cancelled" },
    });
    expect(cancelled).toContain("Cancelled — do not prepare or hand over");
    expect(cancelled).toContain("Sending ready signal to Deliveroo");
    expect(cancelled).toContain("Saved checks do not authorise preparation or handover");
  });
});
