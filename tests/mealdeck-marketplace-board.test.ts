import { describe, expect, test } from "bun:test";
import {
  marketplaceBoardSchema,
  marketplaceCourierEvidenceSchema,
  reconcileMarketplaceBoardSnapshot,
} from "../src/lib/mealdeck-marketplace-board";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const now = "2026-11-29T12:00:00Z";
const order = {
  order_id: id(3),
  connector_id: id(4),
  station_id: id(5),
  station_name: "Hot food",
  brand_id: null,
  brand_name: null,
  marketplace: {
    platform: "deliveroo",
    display_reference: "00Ab-19",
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
  currency: "GBP",
  total_pence: 1599,
  placed_at: now,
  received_at: now,
  hold_reason: null,
  revision: 1,
  items: [
    {
      externalLineId: "original-1",
      name: "Burger",
      quantity: 2,
      unitPricePence: null,
      modifiers: [{ name: "No onion", quantity: 1 }],
      notes: null,
    },
  ],
  notes: "Keep cold drink separate",
};
const board = {
  version: 1,
  tenant_id: id(1),
  location_id: id(2),
  server_time: now,
  board_limit: 200,
  has_more: false,
  connections_limited: false,
  connections: [],
  orders: [order],
  held_events: [],
  held_events_limited: false,
};
describe("Marketplace board source and kitchen admission", () => {
  test("preserves each platform reference and food with separate payment responsibility", () => {
    for (const platform of ["deliveroo", "uber_eats", "just_eat"])
      expect(
        marketplaceBoardSchema.parse({
          ...board,
          orders: [{ ...order, marketplace: { ...order.marketplace, platform } }],
        }).orders[0].marketplace.display_reference,
      ).toBe("00Ab-19");
    expect(marketplaceBoardSchema.parse(board).orders[0].items[0].unitPricePence).toBeNull();
  });
  test("rejects paid-looking kitchen flags on incomplete, new, cancelled, held or scheduled orders", () => {
    for (const patch of [
      { payment_status: "unverified" },
      { payment_status: "cash_due" },
      { hold_reason: "snapshot_changed" },
      { hold_reason: "stale_intake" },
      { marketplace: { ...order.marketplace, platform_state: "new" } },
      { marketplace: { ...order.marketplace, platform_state: "cancelled" } },
      { marketplace: { ...order.marketplace, sync_state: "unconfigured" } },
      { marketplace: { ...order.marketplace, sync_state: "needs_checking" } },
      { not_before: "2026-11-29T13:00:00Z" },
    ])
      expect(
        marketplaceBoardSchema.safeParse({ ...board, orders: [{ ...order, ...patch }] }).success,
      ).toBe(false);
    expect(
      marketplaceBoardSchema.safeParse({
        ...board,
        orders: [
          {
            ...order,
            kitchen_eligible: false,
            payment_status: "unverified",
            marketplace: { ...order.marketplace, platform_state: "new" },
          },
        ],
      }).success,
    ).toBe(true);
  });
  test("refuses duplicate orders, leaked credentials, hidden fields and unsignalled oversized boards", () => {
    expect(marketplaceBoardSchema.safeParse({ ...board, orders: [order, order] }).success).toBe(
      false,
    );
    expect(marketplaceBoardSchema.safeParse({ ...board, service_key: "untrusted" }).success).toBe(
      false,
    );
    expect(
      marketplaceBoardSchema.safeParse({ ...board, orders: [{ ...order, paid: true }] }).success,
    ).toBe(false);
    expect(
      marketplaceBoardSchema.safeParse({ ...board, orders: Array(201).fill(order) }).success,
    ).toBe(false);
    expect(marketplaceBoardSchema.safeParse({ ...board, has_more: true }).success).toBe(true);
  });
});

describe("Marketplace polling rejects stale snapshots without preserving withdrawn evidence", () => {
  const courier = marketplaceCourierEvidenceSchema.parse({
    source: "just_eat_driver_status",
    status: "driverAtRestaurant",
    reported_at: now,
    received_at: now,
    revision: 3,
    verification: "reported",
    problem: null,
  });
  const prior = marketplaceBoardSchema.parse({
    ...board,
    server_time: "2026-11-29T12:00:00.000001Z",
    orders: [
      {
        ...order,
        revision: 5,
        marketplace: { ...order.marketplace, platform: "just_eat" },
        courier_evidence: courier,
      },
    ],
  });
  const later = (patch = {}, orderPatch = {}) =>
    marketplaceBoardSchema.parse({
      ...prior,
      server_time: "2026-11-29T12:00:01Z",
      orders: [{ ...prior.orders[0], ...orderPatch }],
      ...patch,
    });

  test("first snapshots and independently advanced courier revisions are accepted as whole boards", () => {
    expect(reconcileMarketplaceBoardSnapshot(null, prior)).toBe(prior);
    const next = later({}, { courier_evidence: { ...courier, revision: 4, status: "onItsWay" } });
    expect(next.orders[0]!.revision).toBe(prior.orders[0]!.revision);
    expect(reconcileMarketplaceBoardSnapshot(prior, next)).toBe(next);
    const equivalent = later(
      { server_time: "2026-11-29T12:00:00.000001+00:00" },
      {
        courier_evidence: { ...courier, reported_at: "2026-11-29T12:00:00.000000+00:00" },
      },
    );
    expect(reconcileMarketplaceBoardSnapshot(prior, equivalent)).toBe(equivalent);
  });

  test("later requests cannot regress source or independent courier revisions, even with a newer server time", () => {
    const unchanged = structuredClone(prior);
    for (const next of [
      later({ server_time: "2026-11-29T12:00:00Z" }),
      later({}, { revision: 4 }),
      later({}, { courier_evidence: { ...courier, revision: 2 } }),
      later({}, { courier_evidence: { ...courier, status: "onItsWay" } }),
      later({}, { courier_evidence: { ...courier, received_at: "2026-11-29T12:00:00.000001Z" } }),
      later(
        {},
        {
          courier_evidence: {
            ...courier,
            verification: "needs_checking",
            problem: "same_time_conflict",
          },
        },
      ),
      later({}, { connector_id: id(99) }),
    ])
      expect(() => reconcileMarketplaceBoardSnapshot(prior, next)).toThrow(
        "Marketplace updates arrived out of order",
      );
    expect(prior).toEqual(unchanged);
  });

  test("newer approval withdrawal, cancellation and board limits remove evidence without merge-back", () => {
    const withdrawn = later({}, { courier_evidence: null });
    expect(
      reconcileMarketplaceBoardSnapshot(prior, withdrawn).orders[0]!.courier_evidence,
    ).toBeNull();
    const legacy = later();
    delete legacy.orders[0]!.courier_evidence;
    expect(reconcileMarketplaceBoardSnapshot(prior, legacy).orders[0]).not.toHaveProperty(
      "courier_evidence",
    );
    const cancelled = later(
      {},
      {
        marketplace: { ...prior.orders[0]!.marketplace, platform_state: "cancelled" },
        revision: 6,
        kitchen_eligible: false,
        courier_evidence: null,
      },
    );
    expect(
      reconcileMarketplaceBoardSnapshot(prior, cancelled).orders[0]!.marketplace.platform_state,
    ).toBe("cancelled");
    const noLongerLoaded = later({ orders: [], has_more: true });
    expect(reconcileMarketplaceBoardSnapshot(prior, noLongerLoaded).orders).toEqual([]);
  });

  test("sub-millisecond ordering is preserved and ambiguous same-time removal fails closed", () => {
    const newer = later({ server_time: "2026-11-29T12:00:00.000002Z" }, { courier_evidence: null });
    expect(Date.parse(newer.server_time)).toBe(Date.parse(prior.server_time));
    expect(reconcileMarketplaceBoardSnapshot(prior, newer)).toBe(newer);
    const sameTime = later({ server_time: prior.server_time }, { courier_evidence: null });
    expect(() => reconcileMarketplaceBoardSnapshot(prior, sameTime)).toThrow();
    expect(() => reconcileMarketplaceBoardSnapshot(newer, prior)).toThrow();
  });

  test("a previous kitchen cannot be used as the baseline for another scope", () => {
    for (const next of [later({ tenant_id: id(99) }), later({ location_id: id(99) })])
      expect(() => reconcileMarketplaceBoardSnapshot(prior, next)).toThrow();
    const differentScope = later({ tenant_id: id(99), location_id: id(98) });
    expect(reconcileMarketplaceBoardSnapshot(null, differentScope)).toBe(differentScope);
  });
});

describe("Just Eat courier evidence stays separate from kitchen authority", () => {
  const evidence = marketplaceCourierEvidenceSchema.parse({
    source: "just_eat_driver_status",
    status: "driverAtRestaurant",
    reported_at: now,
    received_at: now,
    revision: 1,
    verification: "reported",
    problem: null,
  });
  const justEatOrder = { ...order, marketplace: { ...order.marketplace, platform: "just_eat" } };
  const withEvidence = (courier_evidence: unknown, patch = {}) => ({
    ...board,
    orders: [{ ...justEatOrder, courier_evidence, ...patch }],
  });

  test("preserves legacy absence/null and accepts only the strict source-reported evidence shape", () => {
    expect(marketplaceBoardSchema.safeParse(board).success).toBe(true);
    expect(marketplaceBoardSchema.safeParse(withEvidence(null)).success).toBe(true);
    for (const status of [
      "driverArrivingAtRestaurant",
      "driverAtRestaurant",
      "onItsWay",
      "delivered",
    ])
      expect(
        marketplaceBoardSchema.parse(withEvidence({ ...evidence, status })).orders[0]!.marketplace
          .platform_state,
      ).toBe("accepted");
    for (const invalid of [
      { ...evidence, source: "just_eat_go" },
      { ...evidence, status: "accepted" },
      { ...evidence, revision: 0 },
      { ...evidence, revision: Number.MAX_SAFE_INTEGER + 1 },
      { ...evidence, reported_at: "not-a-date" },
      { ...evidence, verification: "verified" },
      { ...evidence, verification: "needs_checking", problem: null },
      { ...evidence, verification: "reported", problem: "status_regressed" },
      { ...evidence, tracking_url: "https://provider.invalid/private-link" },
      { ...evidence, driver_phone: "+447700900123" },
    ])
      expect(marketplaceBoardSchema.safeParse(withEvidence(invalid)).success).toBe(false);
    for (const problem of ["status_regressed", "same_time_conflict"])
      expect(
        marketplaceBoardSchema.safeParse(
          withEvidence({ ...evidence, verification: "needs_checking", problem }),
        ).success,
      ).toBe(true);
  });

  test("refuses foreign platforms, merchant delivery, collection and cancelled-source projections", () => {
    for (const patch of [
      { marketplace: { ...order.marketplace, platform: "deliveroo" } },
      { marketplace: { ...order.marketplace, platform: "uber_eats" } },
      {
        marketplace: { ...justEatOrder.marketplace, platform_state: "cancelled" },
        kitchen_eligible: false,
      },
      { fulfilment: "merchant_delivery" },
      { fulfilment: "collection" },
    ])
      expect(marketplaceBoardSchema.safeParse(withEvidence(evidence, patch)).success).toBe(false);
  });

  test("delayed order intake may follow courier receipt, but impossible source times fail closed", () => {
    expect(
      marketplaceBoardSchema.safeParse({
        ...withEvidence(
          { ...evidence, reported_at: "2026-11-29T12:05:00Z", received_at: "2026-11-29T12:06:00Z" },
          { received_at: "2026-11-29T12:20:00Z" },
        ),
        server_time: "2026-11-29T12:21:00Z",
      }).success,
    ).toBe(true);
    expect(
      marketplaceBoardSchema.safeParse(
        withEvidence({ ...evidence, reported_at: "2026-11-29T11:55:00Z" }),
      ).success,
    ).toBe(true);
    for (const patch of [
      { reported_at: "2026-11-29T11:54:59Z" },
      { reported_at: "2026-11-29T12:05:01Z" },
      { received_at: "2026-11-29T12:05:01Z" },
    ])
      expect(
        marketplaceBoardSchema.safeParse(withEvidence({ ...evidence, ...patch })).success,
      ).toBe(false);
  });

  test("courier delivery cannot release new or held food or replace restaurant state", () => {
    const delivered = { ...evidence, status: "delivered" };
    for (const patch of [
      { marketplace: { ...justEatOrder.marketplace, platform_state: "new" } },
      { hold_reason: "snapshot_changed" },
      { payment_status: "unverified" },
    ]) {
      const held = marketplaceBoardSchema.parse(
        withEvidence(delivered, { ...patch, kitchen_eligible: false }),
      ).orders[0]!;
      expect(held.kitchen_eligible).toBe(false);
      expect(held.revision).toBe(order.revision);
      expect(held.items).toEqual(order.items);
      expect(held.courier_evidence?.status).toBe("delivered");
      expect(
        marketplaceBoardSchema.safeParse(
          withEvidence(delivered, { ...patch, kitchen_eligible: true }),
        ).success,
      ).toBe(false);
    }
    const accepted = marketplaceBoardSchema.parse(withEvidence(delivered)).orders[0]!;
    expect(accepted.marketplace.platform_state).toBe("accepted");
    expect(accepted.kitchen_eligible).toBe(true);
    expect(accepted.revision).toBe(order.revision);
    expect(accepted.marketplace.capabilities).toEqual(order.marketplace.capabilities);
  });
});
