import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MarketplaceOrderCard, OpsMarketplaceKitchenPanel } from "../src/components/ops/marketplace-kitchen-panel";
import { marketplaceBoardOrderSchema, type MarketplaceBoardOrder } from "../src/lib/mealdeck-marketplace-board";

const stamp = "2026-11-29T12:00:00Z";
const order = marketplaceBoardOrderSchema.parse({
  order_id: "00000000-0000-4000-8000-000000000001",
  connector_id: "00000000-0000-4000-8000-000000000002",
  station_id: "00000000-0000-4000-8000-000000000003",
  station_name: "Hot food", brand_id: null, brand_name: "Fixture brand",
  marketplace: { platform: "deliveroo", display_reference: "00Ab-19", platform_state: "accepted",
    confirmed_at: stamp, sync_state: "idle", pending_action: null,
    capabilities: { accept: false, preparing: false, ready: false, handover: false } },
  fulfilment: "platform_delivery", payment_responsibility: "platform", payment_status: "provider_prepaid",
  kitchen_eligible: true, not_before: null, currency: "GBP", total_pence: 1599,
  placed_at: stamp, received_at: stamp, hold_reason: null, revision: 1,
  items: [{ externalLineId: "original-1", name: "Fixture burger", quantity: 2, unitPricePence: null,
    modifiers: [{ name: "Extra cheese", quantity: 3 }, { name: "No onion", quantity: 1 }],
    notes: "Item instruction\nKeep sauce separate" }], notes: "Order instruction\nSeparate cold drinks",
});
const render = (patch: Partial<MarketplaceBoardOrder> = {}, fresh = true) =>
  renderToStaticMarkup(<MarketplaceOrderCard order={{ ...order, ...patch }} fresh={fresh}/>);

describe("Marketplace kitchen presentation with synthetic source evidence", () => {
  test("renders original reference, every food choice and complete notes without merchant mutation controls", () => {
    const html = render();
    for (const text of ["Deliveroo", "00Ab-19", "Fixture burger", "Extra cheese", "No onion",
      "Item instruction", "Keep sauce separate", "Order instruction", "Separate cold drinks", "£15.99"])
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
    expect(render(cases[2])).toContain("Confirm acceptance in the marketplace before preparing.");
    const delayed = render({ hold_reason: "stale_intake", kitchen_eligible: false });
    expect(delayed).toContain("This order arrived late. Check its current status in the merchant app before preparing.");
    expect(delayed).not.toContain("This order changed or returned conflicting status.");
  });

  test("platform courier ownership and handover remain distinct from customer delivery", () => {
    expect(render()).toContain("The marketplace arranges the driver. Do not request another courier.");
    const handed = render({ marketplace: { ...order.marketplace, platform_state: "handed_over" }, kitchen_eligible: false });
    expect(handed).toContain("Handed over on the marketplace");
    expect(handed).toContain("Handover does not confirm customer delivery.");
    expect(handed).not.toContain("Confirmed for kitchen preparation");
    const cancelled = render({ marketplace: { ...order.marketplace, platform_state: "cancelled" }, kitchen_eligible: false });
    expect(cancelled).toContain("Cancelled — do not prepare or hand over");
    expect(render({ fulfilment: "merchant_delivery" })).toContain("Arrange delivery through the original merchant workflow");
    expect(render({ fulfilment: "collection" })).toContain("Customer collection");
  });

  test("food, references and notes render as escaped text rather than markup", () => {
    const unsafe = '<img src="x" onerror="alert(1)">';
    const html = render({ items: [{ ...order.items[0]!, name: unsafe,
      modifiers: [{ name: "<script>bad()</script>", quantity: 1 }], notes: unsafe }], notes: unsafe });
    expect(html).toContain("&lt;img");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
  });

  test("initial authenticated feed screen names all three sources without fabricated orders", () => {
    const html = renderToStaticMarkup(<OpsMarketplaceKitchenPanel tenantId={order.order_id}
      locationId={order.station_id} active={false}/>);
    for (const name of ["Deliveroo", "Uber Eats", "Just Eat", "All marketplaces", "Needs review"])
      expect(html).toContain(name);
    expect(html).not.toContain("00Ab-19");
    expect(html).not.toContain("Confirmed for kitchen preparation");
  });
});
