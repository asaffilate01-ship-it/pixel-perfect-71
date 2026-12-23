import { describe, expect, test } from "bun:test";
import {
  evaluateSmartDelivery,
  type SmartCourierCandidate,
  type SmartCourierQuote,
  type SmartDeliveryOrder,
  type SmartDeliveryPolicy,
} from "../src/lib/mealdeck-smart-delivery";

const now = "2026-11-29T13:00:00.000Z";
const order: SmartDeliveryOrder = {
  tenantId: "10000000-0000-4000-8000-000000000001",
  locationId: "10000000-0000-4000-8000-000000000002",
  orderId: "10000000-0000-4000-8000-000000000003",
  source: "mealdeck", fulfilment: "delivery", deliveryResponsibility: "mealdeck",
  paymentVerified: true, accepted: true, allItemsReady: true, packingConfirmed: true,
  cancelled: false, bookingState: "none", currency: "GBP", addressFingerprint: "a".repeat(64),
  requiredBagCapacity: 2, deliveryDistanceMetres: 2500,
};
const policy: SmartDeliveryPolicy = {
  maximumCostPence: 700, maximumPickupMinutes: 20, maximumDeliveryMinutes: 60,
  maximumQuoteAgeSeconds: 120, minQuoteValiditySeconds: 30,
};
const q = (provider: SmartCourierQuote["provider"], amountPence = 400): SmartCourierQuote => ({
  tenantId: order.tenantId, locationId: order.locationId, orderId: order.orderId,
  addressFingerprint: order.addressFingerprint, provider, quoteId: "quote_" + provider,
  amountPence, currency: "GBP", estimatedMinutes: 30, pickupMinutes: 10,
  serviceable: true, quotedAt: now, expiresAt: "2026-11-29T13:05:00.000Z", priceBasis: "all_in",
  ...(provider === "own_fleet" ? { ownDriver: {
    tenantId: order.tenantId, locationId: order.locationId,
    driverId: "10000000-0000-4000-8000-000000000004", approved: true, onShift: true,
    activeJobs: 0, capacityJobs: 1, capacityBags: 3, observedAt: now,
  } } : {}),
});
const c = (quote: SmartCourierQuote): SmartCourierCandidate => ({
  provider: quote.provider, enabled: true, connected: true, quote,
});
const review = (quotes: SmartCourierQuote[], change: Partial<SmartDeliveryOrder> = {}) =>
  evaluateSmartDelivery({ ...order, ...change }, policy, quotes.map(c), now);

describe("smart delivery eligibility and responsibility", () => {
  test("ranks genuine all-in costs, then ETA, retaining every exclusion reason", () => {
    const result = review([q("uber_direct", 480), q("just_eat_go", 350), q("own_fleet", 420)]);
    expect(result.status).toBe("selected");
    expect(result.ranked.map(quote => quote.provider)).toEqual(["just_eat_go", "own_fleet", "uber_direct"]);
    expect(result.providers.find(row => row.provider === "stuart")?.reasons).toEqual(["disabled"]);
    expect(review([q("just_eat_go"), q("uber_direct"), q("own_fleet")]).selected?.provider).toBe("own_fleet");
    expect(review([{ ...q("uber_direct"), estimatedMinutes: 20 }, q("own_fleet")]).selected?.provider).toBe("uber_direct");
  });

  test("marketplace couriers and unknown responsibilities never enter the competition", () => {
    for (const source of ["deliveroo", "uber_eats", "just_eat"] as const) {
      const result = review([q("own_fleet")], { source, deliveryResponsibility: "marketplace" });
      expect(result).toMatchObject({ status: "blocked", reason: "marketplace_delivery", selected: null, providers: [] });
      expect(review([q("own_fleet")], { source, deliveryResponsibility: "unknown" }).reason).toBe("unknown_responsibility");
    }
  });

  test("verified self-delivery marketplace orders may be compared but unverified cash-due cannot", () => {
    expect(review([q("uber_direct")], { source: "just_eat" }).status).toBe("selected");
    expect(review([q("uber_direct")], { source: "just_eat", paymentVerified: false }).reason).toBe("payment_unverified");
    expect(review([q("uber_direct")], { source: "deliveroo", cancelled: true }).reason).toBe("order_cancelled");
  });

  test("all kitchen and packing gates remain required", () => {
    for (const flag of ["accepted", "allItemsReady", "packingConfirmed"] as const) {
      expect(review([q("uber_direct")], { [flag]: false }).reason).toBe("kitchen_not_ready");
    }
    expect(review([q("uber_direct")], { fulfilment: "pickup" }).reason).toBe("not_delivery");
    expect(review([q("uber_direct")], { fulfilment: "kerbside" }).reason).toBe("not_delivery");
  });

  test("existing, uncertain, failed and cancelled attempts require recovery, never fallback", () => {
    for (const bookingState of ["requesting", "uncertain", "booked", "failed", "cancelled", "delivered"] as const) {
      expect(review([q("uber_direct"), q("own_fleet")], { bookingState }).reason).toBe("booking_exists");
    }
  });

  test("refuses quote reuse across a tenant, kitchen, order or changed address", () => {
    for (const field of ["tenantId", "locationId", "orderId", "addressFingerprint"] as const) {
      const result = review([{ ...q("uber_direct"), [field]: "different" }]);
      expect(result.selected).toBeNull();
      expect(result.providers.find(row => row.provider === "uber_direct")?.reasons).toEqual(["scope_mismatch"]);
    }
  });

  test("never equates a cheap bare fee with verified full cost", () => {
    const result = review([{ ...q("uber_direct", 1), priceBasis: "unverified" }, q("just_eat_go", 600)]);
    expect(result.selected?.provider).toBe("just_eat_go");
    expect(result.providers.find(row => row.provider === "uber_direct")?.reasons).toContain("price_unverified");
  });

  test("reports cost, pickup and delivery limits independently", () => {
    const result = review([{ ...q("uber_direct", 701), pickupMinutes: 21, estimatedMinutes: 61 }]);
    expect(result.providers.find(row => row.provider === "uber_direct")?.reasons)
      .toEqual(["over_budget", "pickup_too_late", "delivery_too_late"]);
  });

  test("freshness and remaining validity are checked at the time of review", () => {
    const result = review([
      { ...q("uber_direct"), quotedAt: "2026-11-29T12:57:59Z" },
      { ...q("just_eat_go"), expiresAt: "2026-11-29T13:00:30Z" },
    ]);
    expect(result.selected).toBeNull();
    expect(result.providers.find(row => row.provider === "uber_direct")?.reasons).toEqual(["stale_quote"]);
    expect(result.providers.find(row => row.provider === "just_eat_go")?.reasons).toEqual(["expired_quote"]);
    expect(review([{ ...q("uber_direct"), quotedAt: "2026-11-29T13:00:01Z" }]).selected).toBeNull();
  });

  test("own drivers need fresh scoped approval, shift, job and bag capacity", () => {
    const own = q("own_fleet");
    for (const change of [
      { approved: false }, { onShift: false }, { activeJobs: 1 }, { capacityBags: 1 },
      { locationId: "different" }, { observedAt: "2026-11-29T12:58:59Z" },
    ]) {
      const result = review([{ ...own, ownDriver: { ...own.ownDriver!, ...change } }, q("uber_direct", 500)]);
      expect(result.selected?.provider).toBe("uber_direct");
      expect(result.providers[0]?.reasons).toContain("driver_unavailable");
    }
    expect(review([{ ...own, ownDriver: undefined }]).providers[0]?.reasons).toContain("driver_unavailable");
  });

  test("the existing own-driver 3-mile boundary is exact; missing distance is not approval", () => {
    expect(review([q("own_fleet")], { deliveryDistanceMetres: 4828 }).status).toBe("selected");
    for (const deliveryDistanceMetres of [4829, null]) {
      expect(review([q("own_fleet")], { deliveryDistanceMetres }).providers[0]?.reasons).toContain("outside_own_area");
    }
  });

  test("batching cannot assume that an active driver's bag capacity is empty", () => {
    const own = q("own_fleet");
    const busy = { ...own.ownDriver!, activeJobs: 1, capacityJobs: 2, capacityBags: 3 };
    expect(review([{ ...own, ownDriver: busy }]).selected).toBeNull();
    expect(review([{ ...own, ownDriver: { ...busy, activeBagLoad: 2 } }]).selected).toBeNull();
    expect(review([{ ...own, ownDriver: { ...busy, activeBagLoad: 1 } }]).selected?.provider).toBe("own_fleet");
    expect(review([{ ...own, ownDriver: { ...own.ownDriver!, activeBagLoad: 1 } }]).selected).toBeNull();
  });

  test("duplicates and disabled or disconnected providers cannot provide an eligible quote", () => {
    const result = evaluateSmartDelivery(order, policy, [c(q("uber_direct")), c(q("uber_direct", 1)),
      { ...c(q("own_fleet")), connected: false }, { ...c(q("just_eat_go")), enabled: false }], now);
    expect(result.selected).toBeNull();
    expect(result.providers.find(row => row.provider === "uber_direct")?.reasons).toEqual(["duplicate_provider"]);
    expect(result.providers.find(row => row.provider === "own_fleet")?.reasons).toEqual(["not_connected"]);
    expect(result.providers.find(row => row.provider === "just_eat_go")?.reasons).toEqual(["disabled"]);
  });

  test("invalid money, currency, ids and missing policy fail closed without fallback prices", () => {
    for (const change of [{ amountPence: -1 }, { amountPence: 3.4 }, { currency: "EUR" },
      { quoteId: "../untrusted" }, { estimatedMinutes: 0 }, { pickupMinutes: 31 }]) {
      expect(review([{ ...q("uber_direct"), ...change }]).selected).toBeNull();
    }
    expect(evaluateSmartDelivery(order, { ...policy, maximumCostPence: Number.NaN }, [], now).reason).toBe("invalid_policy");
    expect(evaluateSmartDelivery({ ...order, orderId: "unknown" }, policy, [], now).reason).toBe("invalid_order");
    expect(evaluateSmartDelivery(order, policy, [], "invalid").reason).toBe("invalid_order");
  });
});
