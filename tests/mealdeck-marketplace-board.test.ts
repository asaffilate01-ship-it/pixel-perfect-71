import { describe, expect, test } from "bun:test";
import {
  marketplaceBoardSchema,
  marketplaceCourierEvidenceSchema,
  reconcileMarketplaceBoardSnapshot,
  retainMarketplaceActionFloor,
  retainMarketplaceBoardHistoryFloors,
} from "../src/lib/mealdeck-marketplace-board";
import {
  marketplacePreparationSchema,
  type MarketplacePreparationResult,
} from "../src/lib/mealdeck-marketplace-preparation";
import type { MarketplaceActionResult } from "../src/lib/mealdeck-marketplace-actions";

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

  test("saved native acceptance cannot disappear, change identity or lose confirmed history", () => {
    const acceptance = {
      command_id: id(80),
      status: "sending",
      requested_at: now,
      confirmed_at: null,
      last_checked_at: now,
      problem: "awaiting_source_confirmation",
    };
    const commandBoard = marketplaceBoardSchema.parse({
      ...board,
      orders: [
        {
          ...order,
          kitchen_eligible: false,
          marketplace: { ...order.marketplace, platform_state: "new" },
          native_actions: {
            can_accept: false,
            can_refresh: true,
            refresh_mode: "signed_events",
            acceptance,
          },
        },
      ],
    });
    const changed = (native_actions: unknown, patch = {}) =>
      marketplaceBoardSchema.parse({
        ...commandBoard,
        server_time: "2026-11-29T12:00:01Z",
        orders: [{ ...commandBoard.orders[0], native_actions, ...patch }],
      });
    const native = commandBoard.orders[0]!.native_actions!;
    for (const next of [
      changed(undefined),
      changed({ ...native, can_accept: true, acceptance: null }),
      changed({ ...native, acceptance: { ...acceptance, command_id: id(81) } }),
      changed({ ...native, acceptance: { ...acceptance, requested_at: "2026-11-29T11:59:59Z" } }),
      changed({ ...native, acceptance: { ...acceptance, last_checked_at: null } }),
      changed({
        ...native,
        acceptance: { ...acceptance, last_checked_at: "2026-11-29T11:59:59Z" },
      }),
    ])
      expect(() => reconcileMarketplaceBoardSnapshot(commandBoard, next)).toThrow();
    const confirmed = changed(
      {
        ...native,
        acceptance: { ...acceptance, status: "confirmed", confirmed_at: now, problem: null },
      },
      { marketplace: { ...order.marketplace, platform_state: "accepted" }, revision: 2 },
    );
    expect(reconcileMarketplaceBoardSnapshot(commandBoard, confirmed)).toBe(confirmed);
    const regressed = changed(native, { revision: 2 });
    expect(() => reconcileMarketplaceBoardSnapshot(confirmed, regressed)).toThrow();
    const disabled = structuredClone(confirmed);
    disabled.server_time = "2026-11-29T12:00:02Z";
    disabled.orders[0]!.native_actions!.can_refresh = false;
    disabled.orders[0]!.native_actions!.refresh_mode = "unsupported";
    expect(reconcileMarketplaceBoardSnapshot(confirmed, disabled)).toBe(disabled);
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

describe("Marketplace preparation history and action-response floors", () => {
  const empty = marketplacePreparationSchema.parse({
    revision: 0,
    item_states: [{ external_line_id: "original-1", ready_at: null }],
    packed_at: null,
    can_update: true,
    can_send_ready: false,
    ready_signal: null,
  });
  const prepared = marketplacePreparationSchema.parse({
    ...empty,
    revision: 1,
    item_states: [{ external_line_id: "original-1", ready_at: now }],
  });
  const packed = marketplacePreparationSchema.parse({
    ...prepared,
    revision: 2,
    packed_at: now,
    can_send_ready: true,
  });
  const sending = marketplacePreparationSchema.parse({
    ...packed,
    revision: 3,
    can_update: false,
    can_send_ready: false,
    ready_signal: {
      command_id: id(80),
      status: "sending",
      requested_at: now,
      acknowledged_at: null,
      problem: "awaiting_acknowledgement",
    },
  });
  const acknowledged = marketplacePreparationSchema.parse({
    ...sending,
    revision: 4,
    ready_signal: {
      ...sending.ready_signal,
      status: "acknowledged",
      acknowledged_at: now,
      problem: null,
    },
  });
  const snapshot = (preparation: unknown, patch = {}, outer = {}) =>
    marketplaceBoardSchema.parse({
      ...board,
      ...outer,
      orders: [{ ...order, preparation_requires_confirmation: false, preparation, ...patch }],
    });
  const second = "2026-11-29T12:00:01Z";
  const result = (preparation = sending): MarketplacePreparationResult => ({
    version: 1,
    tenantId: id(1),
    locationId: id(2),
    orderId: id(3),
    checkedAt: now,
    revision: 2,
    platformState: "accepted",
    preparation,
  });
  const accepted: MarketplaceActionResult = {
    version: 1,
    tenantId: id(1),
    locationId: id(2),
    orderId: id(3),
    checkedAt: now,
    revision: 2,
    platformState: "accepted",
    nativeActions: {
      can_accept: false,
      can_refresh: true,
      refresh_mode: "signed_events",
      acceptance: {
        command_id: id(81),
        status: "confirmed",
        requested_at: now,
        confirmed_at: now,
        last_checked_at: now,
        problem: null,
      },
    },
  };

  test("preparation binds every original food line and never supplies source eligibility", () => {
    expect(snapshot(undefined).orders[0]!.preparation).toBeUndefined();
    expect(snapshot(null).orders[0]!.preparation).toBeNull();
    expect(snapshot(empty).orders[0]!.preparation?.revision).toBe(0);
    for (const preparation of [
      { ...empty, item_states: [] },
      { ...empty, item_states: [{ external_line_id: "wrong-line", ready_at: null }] },
      {
        ...empty,
        item_states: [...empty.item_states, { external_line_id: "extra-line", ready_at: null }],
      },
    ])
      expect(() => snapshot(preparation)).toThrow();
    const twoItems = [...order.items, { ...order.items[0]!, externalLineId: "original-2" }];
    expect(() =>
      snapshot(
        {
          ...empty,
          item_states: [{ external_line_id: "original-2", ready_at: null }, ...empty.item_states],
        },
        { items: twoItems },
      ),
    ).toThrow();
    for (const patch of [
      { kitchen_eligible: false },
      { kitchen_eligible: false, hold_reason: "snapshot_changed" },
      { kitchen_eligible: false, marketplace: { ...order.marketplace, platform_state: "new" } },
    ])
      expect(() => snapshot(empty, patch)).toThrow();
    const held = snapshot(
      { ...prepared, can_update: false },
      {
        kitchen_eligible: false,
        hold_reason: "snapshot_changed",
      },
    ).orders[0]!;
    expect(held.preparation?.item_states[0]!.ready_at).toBe(now);
    expect(held.kitchen_eligible).toBe(false);
    expect(held.items).toEqual(order.items);
    expect(held.notes).toBe(order.notes);
  });

  test("only eligible Deliveroo platform delivery can offer a signal, with historical cancellation retained", () => {
    expect(snapshot(packed).orders[0]!.preparation?.can_send_ready).toBe(true);
    for (const patch of [
      { marketplace: { ...order.marketplace, platform: "uber_eats" } },
      { marketplace: { ...order.marketplace, platform: "just_eat" } },
      { marketplace: { ...order.marketplace, platform_state: "ready" } },
      { fulfilment: "collection" },
      { fulfilment: "merchant_delivery" },
    ])
      expect(() => snapshot(packed, patch)).toThrow();
    for (const platform of ["uber_eats", "just_eat"])
      expect(() =>
        snapshot(sending, { marketplace: { ...order.marketplace, platform } }),
      ).toThrow();
    const cancelled = snapshot(acknowledged, {
      kitchen_eligible: false,
      revision: 2,
      marketplace: { ...order.marketplace, platform_state: "cancelled" },
    }).orders[0]!;
    expect(cancelled.marketplace.platform_state).toBe("cancelled");
    expect(cancelled.preparation?.ready_signal?.status).toBe("acknowledged");
    expect(cancelled.preparation?.can_update).toBe(false);
  });

  test("preparation and acknowledgement advance independently of the unchanged source order", () => {
    let previous = snapshot(empty);
    for (const preparation of [prepared, packed, sending, acknowledged]) {
      const next = snapshot(preparation);
      expect(next.orders[0]!.revision).toBe(previous.orders[0]!.revision);
      expect(reconcileMarketplaceBoardSnapshot(previous, next)).toBe(next);
      previous = next;
    }
    const unready = snapshot({ ...empty, revision: 3 });
    expect(reconcileMarketplaceBoardSnapshot(snapshot(packed), unready)).toBe(unready);
    const withdrawn = snapshot(
      { ...packed, can_update: false, can_send_ready: false },
      {},
      { server_time: second },
    );
    expect(reconcileMarketplaceBoardSnapshot(snapshot(packed), withdrawn)).toBe(withdrawn);
    expect(withdrawn.orders[0]!.items).toEqual(order.items);
  });

  test("saved preparation cannot regress and a claimed signal freezes its complete checklist", () => {
    const current = snapshot(sending);
    for (const preparation of [
      null,
      undefined,
      empty,
      prepared,
      packed,
      { ...packed, revision: 4 },
      { ...sending, revision: 4, ready_signal: { ...sending.ready_signal, command_id: id(82) } },
      { ...sending, revision: 4, ready_signal: { ...sending.ready_signal, requested_at: second } },
      {
        ...sending,
        revision: 4,
        packed_at: "2026-11-29T11:59:59Z",
        item_states: [{ external_line_id: "original-1", ready_at: "2026-11-29T11:59:58Z" }],
      },
      { ...acknowledged, revision: sending.revision },
    ])
      expect(() =>
        reconcileMarketplaceBoardSnapshot(
          current,
          snapshot(preparation, {}, { server_time: second }),
        ),
      ).toThrow();
    const differentCheck = snapshot(
      {
        ...prepared,
        item_states: [{ external_line_id: "original-1", ready_at: "2026-11-29T11:59:59Z" }],
      },
      {},
      { server_time: second },
    );
    expect(() => reconcileMarketplaceBoardSnapshot(snapshot(prepared), differentCheck)).toThrow();
    const rejected = snapshot(
      {
        ...sending,
        revision: 5,
        ready_signal: {
          ...sending.ready_signal,
          status: "needs_checking",
          problem: "provider_rejected",
        },
      },
      {},
      { server_time: second },
    );
    expect(() => reconcileMarketplaceBoardSnapshot(snapshot(acknowledged), rejected)).toThrow();
    expect(() =>
      reconcileMarketplaceBoardSnapshot(
        rejected,
        snapshot({ ...acknowledged, revision: 6 }, {}, { server_time: second }),
      ),
    ).toThrow();
  });

  test("action replies establish independent floors before a full board refresh without inventing board data", () => {
    const before = snapshot(empty);
    const original = structuredClone(before);
    const acceptanceFloor = retainMarketplaceActionFloor(undefined, accepted);
    const floor = retainMarketplaceActionFloor(acceptanceFloor, result());
    expect(before).toEqual(original);
    expect(floor.preparation?.revision).toBe(3);
    expect(floor.nativeActions?.acceptance?.command_id).toBe(id(81));
    const latest = snapshot(sending, { revision: 2, native_actions: accepted.nativeActions });
    expect(reconcileMarketplaceBoardSnapshot(before, latest, [floor])).toBe(latest);
    expect(reconcileMarketplaceBoardSnapshot(null, latest, [floor])).toBe(latest);
    for (const next of [
      before,
      snapshot(sending, { revision: 2 }),
      snapshot(packed, { revision: 2, native_actions: accepted.nativeActions }),
      snapshot(
        sending,
        { revision: 2, native_actions: accepted.nativeActions },
        { server_time: "2026-11-29T11:59:59Z" },
      ),
    ])
      expect(() => reconcileMarketplaceBoardSnapshot(null, next, [floor])).toThrow();
    const removed = { ...latest, orders: [], has_more: true };
    expect(reconcileMarketplaceBoardSnapshot(before, removed, [floor]).orders).toEqual([]);
    expect(() =>
      reconcileMarketplaceBoardSnapshot(null, { ...latest, location_id: id(99) }, [floor]),
    ).toThrow();
  });

  test("late action responses retain the strongest history and cannot cross identities", () => {
    const newest = retainMarketplaceActionFloor(undefined, {
      ...result(acknowledged),
      checkedAt: second,
      revision: 3,
    });
    const combined = retainMarketplaceActionFloor(newest, accepted);
    const retained = retainMarketplaceActionFloor(combined, result(packed));
    expect(retained.revision).toBe(3);
    expect(retained.checkedAt).toBe(second);
    expect(retained.preparation?.ready_signal?.status).toBe("acknowledged");
    expect(retained.nativeActions?.acceptance?.command_id).toBe(id(81));
    for (const patch of [
      { tenantId: id(99) },
      { locationId: id(99) },
      { orderId: id(99) },
      { revision: 3, platformState: "preparing" as const },
    ])
      expect(() =>
        retainMarketplaceActionFloor(retained, { ...result(acknowledged), ...patch }),
      ).toThrow();
    expect(() =>
      retainMarketplaceActionFloor(retained, {
        ...accepted,
        nativeActions: {
          ...accepted.nativeActions,
          acceptance: { ...accepted.nativeActions.acceptance!, command_id: id(99) },
        },
      }),
    ).toThrow();
    expect(
      retainMarketplaceActionFloor(retained, {
        ...accepted,
        nativeActions: { ...accepted.nativeActions, can_accept: true, acceptance: null },
      }).nativeActions?.acceptance?.command_id,
    ).toBe(id(81));
  });

  test("observed history survives temporary omission without restoring a capped or completed ticket", () => {
    const seen = snapshot(sending, { revision: 2, native_actions: accepted.nativeActions });
    const floors = retainMarketplaceBoardHistoryFloors({}, seen);
    expect(Object.keys(floors)).toEqual([id(3)]);
    const omitted = { ...seen, server_time: second, orders: [], has_more: true };
    expect(reconcileMarketplaceBoardSnapshot(seen, omitted, Object.values(floors)).orders).toEqual(
      [],
    );
    const retained = retainMarketplaceBoardHistoryFloors(floors, omitted);
    expect(retained[id(3)]?.preparation?.ready_signal?.command_id).toBe(id(80));
    expect(retained[id(3)]?.nativeActions?.acceptance?.command_id).toBe(id(81));
    expect(retained[id(3)]).not.toHaveProperty("items");
    const staleReturn = snapshot(packed, { revision: 2 }, { server_time: "2026-11-29T12:00:02Z" });
    expect(() =>
      reconcileMarketplaceBoardSnapshot(omitted, staleReturn, Object.values(retained)),
    ).toThrow();
    const currentReturn = snapshot(
      acknowledged,
      { revision: 2, native_actions: accepted.nativeActions },
      {
        server_time: "2026-11-29T12:00:02Z",
      },
    );
    expect(reconcileMarketplaceBoardSnapshot(omitted, currentReturn, Object.values(retained))).toBe(
      currentReturn,
    );
    expect(retainMarketplaceBoardHistoryFloors({}, snapshot(empty))).toEqual({});
  });
});
