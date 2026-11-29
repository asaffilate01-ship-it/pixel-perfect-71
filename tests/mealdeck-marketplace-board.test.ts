import { describe, expect, test } from "bun:test";
import { marketplaceBoardSchema } from "../src/lib/mealdeck-marketplace-board";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const now = "2026-11-29T12:00:00Z";
const order = {
  order_id: id(3), connector_id: id(4), station_id: id(5), station_name: "Hot food",
  brand_id: null, brand_name: null,
  marketplace: { platform: "deliveroo", display_reference: "00Ab-19", platform_state: "accepted",
    confirmed_at: now, sync_state: "idle", pending_action: null,
    capabilities: { accept: false, preparing: false, ready: false, handover: false } },
  fulfilment: "platform_delivery", payment_responsibility: "platform", payment_status: "provider_prepaid",
  kitchen_eligible: true, not_before: null, currency: "GBP", total_pence: 1599,
  placed_at: now, received_at: now, hold_reason: null, revision: 1,
  items: [{ externalLineId: "original-1", name: "Burger", quantity: 2, unitPricePence: null,
    modifiers: [{ name: "No onion", quantity: 1 }], notes: null }], notes: "Keep cold drink separate",
};
const board = {
  version: 1, tenant_id: id(1), location_id: id(2), server_time: now,
  board_limit: 200, has_more: false, connections_limited: false, connections: [], orders: [order],
  held_events: [], held_events_limited: false,
};
describe("Marketplace board source and kitchen admission", () => {
  test("preserves each platform reference and food with separate payment responsibility", () => {
    for (const platform of ["deliveroo", "uber_eats", "just_eat"])
      expect(marketplaceBoardSchema.parse({ ...board, orders: [{ ...order,
        marketplace: { ...order.marketplace, platform } }] }).orders[0].marketplace.display_reference).toBe("00Ab-19");
    expect(marketplaceBoardSchema.parse(board).orders[0].items[0].unitPricePence).toBeNull();
  });
  test("rejects paid-looking kitchen flags on incomplete, new, cancelled, held or scheduled orders", () => {
    for (const patch of [
      { payment_status: "unverified" }, { payment_status: "cash_due" }, { hold_reason: "snapshot_changed" },
      { hold_reason: "stale_intake" },
      { marketplace: { ...order.marketplace, platform_state: "new" } },
      { marketplace: { ...order.marketplace, platform_state: "cancelled" } },
      { marketplace: { ...order.marketplace, sync_state: "unconfigured" } },
      { marketplace: { ...order.marketplace, sync_state: "needs_checking" } },
      { not_before: "2026-11-29T13:00:00Z" },
    ]) expect(marketplaceBoardSchema.safeParse({ ...board, orders: [{ ...order, ...patch }] }).success).toBe(false);
    expect(marketplaceBoardSchema.safeParse({ ...board, orders: [{ ...order, kitchen_eligible: false,
      payment_status: "unverified", marketplace: { ...order.marketplace, platform_state: "new" } }] }).success).toBe(true);
  });
  test("refuses duplicate orders, leaked credentials, hidden fields and unsignalled oversized boards", () => {
    expect(marketplaceBoardSchema.safeParse({ ...board, orders: [order, order] }).success).toBe(false);
    expect(marketplaceBoardSchema.safeParse({ ...board, service_key: "untrusted" }).success).toBe(false);
    expect(marketplaceBoardSchema.safeParse({ ...board, orders: [{ ...order, paid: true }] }).success).toBe(false);
    expect(marketplaceBoardSchema.safeParse({ ...board, orders: Array(201).fill(order) }).success).toBe(false);
    expect(marketplaceBoardSchema.safeParse({ ...board, has_more: true }).success).toBe(true);
  });
});
