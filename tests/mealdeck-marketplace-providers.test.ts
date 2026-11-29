import { createHash, createHmac } from "node:crypto";
import { describe, expect, test } from "bun:test";
import {
  MarketplaceProviderError,
  verifyMarketplaceProviderEvent,
  type MarketplaceProviderConfig,
} from "../src/lib/mealdeck-marketplace-providers.server";

const now = Date.parse("2026-11-29T13:00:00Z");
const at = (offset = 0) => new Date(now + offset).toISOString();
const secret = "offline-signing-fixture-never-a-live-secret";
const storeId = "00000000-0000-4000-8000-000000000010";
const orderId = "00000000-0000-4000-8000-000000000020";
const base = { enabled: true, approval: "signed-off", externalStoreId: storeId };
const deliverooConfig: Extract<MarketplaceProviderConfig, { platform: "deliveroo" }> = {
  ...base,
  platform: "deliveroo",
  webhookSecret: secret,
};
const uberConfig: Extract<MarketplaceProviderConfig, { platform: "uber_eats" }> = {
  ...base,
  platform: "uber_eats",
  clientSecret: secret,
  accessToken: "offline-token-not-for-any-provider",
  environment: "sandbox",
  releaseMode: "standard",
};
const jetConfig: Extract<MarketplaceProviderConfig, { platform: "just_eat" }> = {
  ...base,
  platform: "just_eat",
  authorizationKey: "offline-configured-authorization-key",
  hmacSecret: secret,
  currency: "GBP",
  eventKind: "order",
};
const price = (amount: number) => ({ amount, currency_code: "GBP" });
const fractional = (amount: number) => ({ fractional: amount, currency_code: "GBP" });
const rooOrder = () => ({
  id: "gb:" + orderId,
  location_id: storeId,
  display_id: "00A7",
  status: "accepted",
  status_log: [
    { status: "placed", at: at(-60_000) },
    { status: "accepted", at: at(-30_000) },
  ],
  fulfillment_type: "deliveroo",
  cash_due: fractional(0),
  partner_order_total: fractional(1699),
  asap: true,
  start_preparing_at: at(-25_000),
  order_notes: "Allergy: no sesame",
  cutlery_notes: "NO CUTLERY",
  items: [
    {
      name: "Burger",
      quantity: 2,
      total_price: fractional(1599),
      modifiers: [{ name: "Cheese", quantity: 1 }],
    },
  ],
});
const uberOrder = () => ({
  id: orderId,
  store: { id: storeId },
  display_id: "00ABC",
  current_state: "ACCEPTED",
  type: "DELIVERY_BY_UBER",
  placed_at: at(-60_000),
  payment: { charges: { total: price(1599) } },
  cart: {
    special_instructions: "Allergy: no sesame",
    items: [
      {
        instance_id: "line-1",
        title: "Burger",
        quantity: 2,
        special_instructions: "No onions",
        price: { unit_price: price(799) },
        selected_modifier_groups: [
          {
            title: "Cheese",
            selected_items: [{ title: "Cheddar", quantity: 1 }],
            removed_items: [{ title: "Swiss", quantity: 0 }],
          },
        ],
      },
    ],
  },
  packaging: { disposable_items: { should_include: false } },
});
const uberEvent = (event_type = "orders.notification") => ({
  event_id: "event-1",
  event_type,
  event_time: now / 1000 - 30,
  meta: { resource_id: orderId, user_id: storeId },
  resource_href: "https://untrusted.invalid/private",
});
const jetItem = () => ({
  name: "Burger",
  price: 1299,
  notes: "No onions",
  plu: "sku-1",
  children: [{ name: "Cheddar", notes: "", children: [] }],
});
const jetOrder = () => ({
  id: orderId,
  posLocationId: storeId,
  third_party_order_reference: "001-AB",
  created_at: String(now / 1000 - 60),
  type: "delivery-by-delivery-partner",
  payment_method: "CARD",
  kitchen_notes: "No cutlery",
  payment: { final: { inc_tax: 1299 } },
  items: [jetItem()],
  promotions: [{ items: [{ name: "Free fries", price: 300, notes: "", children: [] }] }],
  total: 1599,
});
function signed(
  provider: "deliveroo" | "uber_eats" | "just_eat",
  payload: unknown,
  extraHeaders: Record<string, string> = {},
  raw?: string,
): Request {
  const body = raw ?? JSON.stringify(payload),
    headers: Record<string, string> = { "content-type": "application/json" };
  if (provider === "deliveroo")
    Object.assign(headers, {
      "x-deliveroo-sequence-guid": "sequence-1",
      "x-deliveroo-webhook-version": "1",
      "x-deliveroo-payload-type": "event/order.new",
      "x-deliveroo-hmac-sha256": createHmac("sha256", secret)
        .update("sequence-1 " + body)
        .digest("hex"),
    });
  if (provider === "uber_eats")
    Object.assign(headers, {
      "x-environment": "sandbox",
      "x-uber-signature": createHmac("sha256", secret).update(body).digest("hex"),
    });
  if (provider === "just_eat")
    Object.assign(headers, {
      authorization: jetConfig.authorizationKey,
      "x-jet-connect-hash":
        "HMAC-SHA256 t=" +
        now +
        ",signature=" +
        createHmac("sha256", secret).update(body).digest("base64"),
    });
  return new Request("https://mealdeck.co.uk/api/marketplace/providers/fixture", {
    method: "POST",
    headers: { ...headers, ...extraHeaders },
    body,
  });
}
const runRoo = (order = rooOrder(), headers: Record<string, string> = {}) =>
  verifyMarketplaceProviderEvent({
    request: signed("deliveroo", { event: "order.new", body: { order } }, headers),
    config: deliverooConfig,
    now,
  });
const fetchOrder = (
  order: unknown,
  inspect?: (input: string | URL | Request, init?: RequestInit) => void,
) =>
  (async (input, init) => {
    inspect?.(input, init);
    return Response.json(order);
  }) as typeof fetch;
const runUber = (order = uberOrder(), event = uberEvent()) =>
  verifyMarketplaceProviderEvent({
    request: signed("uber_eats", event),
    config: uberConfig,
    now,
    fetcher: fetchOrder(order),
  });
const runJet = (order = jetOrder()) =>
  verifyMarketplaceProviderEvent({
    request: signed("just_eat", order),
    config: jetConfig,
    now,
  });

describe("Native marketplace webhook admission", () => {
  test("disabled, unapproved and missing credential configurations fail before parsing", async () => {
    for (const config of [
      { ...deliverooConfig, enabled: false },
      { ...deliverooConfig, approval: "" },
      { ...deliverooConfig, webhookSecret: "" },
      { ...jetConfig, authorizationKey: "short" },
    ]) {
      await expect(
        verifyMarketplaceProviderEvent({ request: signed("deliveroo", {}), config, now }),
      ).rejects.toMatchObject({ code: "provider_unconfigured", status: 503 });
    }
  });

  test("browser cookies, wrong media types and oversized raw bodies cannot be admitted", async () => {
    for (const headers of [
      { Cookie: "staff=session" },
      { Origin: "https://mealdeck.co.uk" },
      { "Sec-Fetch-Site": "same-origin" },
    ]) {
      await expect(runRoo(rooOrder(), headers)).rejects.toMatchObject({ status: 401 });
    }
    await expect(runRoo(rooOrder(), { "content-type": "text/plain" })).rejects.toMatchObject({
      status: 415,
    });
    const request = signed("deliveroo", {}, {}, " ".repeat(256_001));
    await expect(
      verifyMarketplaceProviderEvent({ request, config: deliverooConfig, now }),
    ).rejects.toMatchObject({ status: 413 });
  });
});

describe("Deliveroo Order Events", () => {
  test("verifies the modern GUID-space-raw-body signature and preserves full food notes", async () => {
    const order = rooOrder(),
      payload = { event: "order.new", body: { order } };
    const raw = JSON.stringify(payload, null, 2).replace("Cheese", "Ch\\u0065ese");
    const result = await verifyMarketplaceProviderEvent({
      request: signed("deliveroo", payload, {}, raw),
      config: deliverooConfig,
      now,
    });
    expect(result.kind).toBe("order");
    expect(result.paymentEvidence).toEqual({ responsibility: "platform", cashDuePence: 0 });
    expect(result.bodySha256).toBe(createHash("sha256").update(raw).digest("hex"));
    expect(result.observation).toMatchObject({
      platform: "deliveroo",
      state: "accepted",
      displayReference: "00A7",
      paymentStatus: "provider_prepaid",
      notes: "Allergy: no sesame\nNO CUTLERY",
    });
    expect(result.observation?.items[0]).toMatchObject({
      quantity: 2,
      unitPricePence: null,
      modifiers: [{ name: "Cheese", quantity: 1 }],
    });
    expect(result.occurredAt).toBe(at(-30_000));
    expect(result.observation?.observedAt).toBe(at());
  });

  test("wrong signatures, legacy separators and other stores fail closed", async () => {
    const order = rooOrder(),
      body = JSON.stringify({ event: "order.new", body: { order } });
    await expect(
      runRoo(order, { "x-deliveroo-hmac-sha256": "a".repeat(64) }),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      runRoo(order, {
        "x-deliveroo-hmac-sha256": createHmac("sha256", secret)
          .update("sequence-1 \n " + body)
          .digest("hex"),
      }),
    ).rejects.toMatchObject({ status: 401 });
    await expect(runRoo({ ...order, location_id: "different-store" })).rejects.toMatchObject({
      status: 401,
    });
  });

  test("cash due, missing cash evidence and unsupported fulfilment never create a prepaid observation", async () => {
    expect(await runRoo({ ...rooOrder(), cash_due: fractional(500) })).toMatchObject({
      kind: "held",
      observation: null,
      holdReason: "cash_due",
      paymentEvidence: { responsibility: "cash_due", cashDuePence: 500 },
    });
    const order: Record<string, unknown> = rooOrder();
    delete order.cash_due;
    const result = await verifyMarketplaceProviderEvent({
      request: signed("deliveroo", { event: "order.new", body: { order } }),
      config: deliverooConfig,
      now,
    });
    expect(result).toMatchObject({
      kind: "held",
      observation: null,
      holdReason: "payment_unverified",
    });
    expect(await runRoo({ ...rooOrder(), fulfillment_type: "table_service" })).toMatchObject({
      kind: "held",
      observation: null,
    });
  });

  test("scheduled preparation is preserved, cancellation never requires a fake paid snapshot", async () => {
    const scheduled = await runRoo({
      ...rooOrder(),
      asap: false,
      start_preparing_at: at(3_600_000),
    });
    expect(scheduled.notBefore).toBe(at(3_600_000));
    expect(scheduled.observation?.state).toBe("accepted");
    expect(scheduled.observation?.preparationRequiresConfirmation).toBe(true);
    const order = {
      ...rooOrder(),
      status: "canceled",
      status_log: [{ status: "canceled", at: at(-10_000) }],
      items: [],
    };
    expect(await runRoo(order)).toMatchObject({
      kind: "cancelled",
      observation: null,
      externalOrderId: "gb:" + orderId,
      paymentEvidence: { responsibility: "unknown", cashDuePence: null },
    });
  });

  test("contradictory status history and unsupported nested food never silently enter the kitchen", async () => {
    const order = rooOrder();
    order.status_log.push({ status: "canceled", at: at(-5_000) });
    await expect(runRoo(order)).rejects.toMatchObject({ status: 400 });
    const nested = rooOrder();
    Object.assign(nested.items[0]!.modifiers[0]!, {
      modifiers: [{ name: "Important nested choice", quantity: 1 }],
    });
    await expect(runRoo(nested)).rejects.toMatchObject({ status: 400 });
  });
});

describe("Uber Eats Order API", () => {
  test("fetches the exact official order URL, ignoring the webhook resource URL", async () => {
    let calls = 0;
    const result = await verifyMarketplaceProviderEvent({
      request: signed("uber_eats", uberEvent()),
      config: uberConfig,
      now,
      fetcher: fetchOrder(uberOrder(), (url, init) => {
        calls++;
        expect(url).toBe("https://api.uber.com/v2/eats/order/" + orderId);
        expect(init?.method).toBe("GET");
        expect(init?.redirect).toBe("error");
        expect(new Headers(init?.headers).get("Authorization")).toBe(
          "Bearer " + uberConfig.accessToken,
        );
      }),
    });
    expect(calls).toBe(1);
    expect(result.observation).toMatchObject({
      state: "accepted",
      fulfilment: "platform_delivery",
      notes: "Allergy: no sesame\nNo disposable items",
    });
    expect(result.observation?.items[0]).toMatchObject({
      notes: "No onions",
      modifiers: [
        { name: "Cheese · Cheddar", quantity: 1 },
        { name: "Remove Cheese · Swiss", quantity: 1 },
      ],
    });
  });

  test("signature, environment and signed notification store mismatch never fetch", async () => {
    let calls = 0;
    const fetcher = fetchOrder(uberOrder(), () => {
      calls++;
    });
    for (const headers of [
      { "x-uber-signature": "f".repeat(64) },
      { "x-environment": "production" },
    ]) {
      await expect(
        verifyMarketplaceProviderEvent({
          request: signed("uber_eats", uberEvent(), headers),
          config: uberConfig,
          now,
          fetcher,
        }),
      ).rejects.toMatchObject({ status: 401 });
    }
    const event = { ...uberEvent(), meta: { resource_id: orderId, user_id: "other-store" } };
    await expect(
      verifyMarketplaceProviderEvent({
        request: signed("uber_eats", event),
        config: uberConfig,
        now,
        fetcher,
      }),
    ).rejects.toMatchObject({ status: 401 });
    expect(calls).toBe(0);
  });

  test("fetched order identity and currency must independently match", async () => {
    await expect(runUber({ ...uberOrder(), id: "different-order" })).rejects.toMatchObject({
      status: 401,
    });
    await expect(
      runUber({ ...uberOrder(), store: { id: "different-store" } }),
    ).rejects.toMatchObject({ status: 401 });
    const order = uberOrder();
    order.payment.charges.total.currency_code = "USD";
    await expect(runUber(order)).rejects.toBeInstanceOf(MarketplaceProviderError);
  });

  test("merchant delivery without exact cash evidence is held, explicit cash can never become prepaid", async () => {
    const order = { ...uberOrder(), type: "DELIVERY_BY_RESTAURANT" };
    expect(await runUber(order)).toMatchObject({
      kind: "held",
      holdReason: "payment_unverified",
      observation: null,
    });
    const cash = {
      ...order,
      payment: { charges: { ...order.payment.charges, cash_amount_due: price(1500) } },
    };
    expect(await runUber(cash)).toMatchObject({
      kind: "held",
      holdReason: "cash_due",
      observation: null,
    });
    const prepaid = {
      ...order,
      payment: { charges: { ...order.payment.charges, cash_amount_due: price(0) } },
    };
    expect((await runUber(prepaid)).observation?.fulfilment).toBe("merchant_delivery");
  });

  test("accepted fast-release orders wait for the release event; conflicting cancellation remains held", async () => {
    const config = { ...uberConfig, releaseMode: "on_release" as const };
    const verify = (event: unknown) =>
      verifyMarketplaceProviderEvent({
        request: signed("uber_eats", event),
        config,
        now,
        fetcher: fetchOrder(uberOrder()),
      });
    expect(await verify(uberEvent())).toMatchObject({
      kind: "held",
      holdReason: "awaiting_kitchen_release",
      observation: null,
    });
    expect((await verify(uberEvent("orders.release"))).observation?.state).toBe("accepted");
    expect(await runUber(uberOrder(), uberEvent("orders.cancel"))).toMatchObject({
      kind: "held",
      holdReason: "cancellation_not_confirmed",
    });
    expect(
      await runUber({ ...uberOrder(), current_state: "CANCELED" }, uberEvent("orders.cancel")),
    ).toMatchObject({ kind: "cancelled", observation: null });
  });
});

describe("Just Eat JET Connect", () => {
  test("checks configured key and optional documented base64 HMAC, retains promotion food", async () => {
    const result = await runJet();
    expect(result.observation).toMatchObject({
      displayReference: "001-AB",
      totalPence: 1299,
      state: "new",
      paymentStatus: "provider_prepaid",
      notes: "No cutlery",
    });
    expect(result.observation?.items.map((item) => item.name)).toEqual(["Burger", "Free fries"]);
    expect(result.observation?.items[0]).toMatchObject({
      quantity: 1,
      unitPricePence: null,
      notes: "No onions",
      modifiers: [{ name: "Cheddar", quantity: 1 }],
    });
    // A successful POS injection does not prove the upstream restaurant accepted it.
    expect(result.observation?.state).not.toBe("accepted");
  });

  test("cannot bypass the configured HMAC or replay window with only an API key", async () => {
    for (const headers of [
      { authorization: "wrong-api-key" },
      { "x-jet-connect-hash": "" },
      {
        "x-jet-connect-hash":
          "HMAC-SHA256 t=" +
          (now - 300_001) +
          ",signature=" +
          createHmac("sha256", secret).update(JSON.stringify(jetOrder())).digest("base64"),
      },
    ]) {
      await expect(
        verifyMarketplaceProviderEvent({
          request: signed("just_eat", jetOrder(), headers),
          config: jetConfig,
          now,
        }),
      ).rejects.toMatchObject({ status: 401 });
    }
    await expect(runJet({ ...jetOrder(), posLocationId: "other-store" })).rejects.toMatchObject({
      status: 401,
    });
  });

  test("same injection retains replay identity, but changed signed food has a different digest", async () => {
    const first = await runJet(),
      second = await runJet();
    const changed = await runJet({ ...jetOrder(), kitchen_notes: "Changed food instructions" });
    expect(second.eventId).toBe(first.eventId);
    expect(second.bodySha256).toBe(first.bodySha256);
    expect(changed.eventId).toBe(first.eventId);
    expect(changed.bodySha256).not.toBe(first.bodySha256);
  });

  test("cash and unknown tender methods stay out of the prepaid projection", async () => {
    expect(await runJet({ ...jetOrder(), payment_method: "CASH" })).toMatchObject({
      kind: "held",
      observation: null,
      paymentEvidence: { responsibility: "cash_due", cashDuePence: 1299 },
    });
    expect(await runJet({ ...jetOrder(), payment_method: "UNKNOWN" })).toMatchObject({
      kind: "held",
      observation: null,
      holdReason: "payment_unverified",
    });
  });

  test("cancellation uses its documented configured-key auth, exact order and stable event identity", async () => {
    const payload = {
      orderID: orderId,
      happenedAt: at(-5_000),
      reason: { code: "customer_cancelled" },
    };
    const request = signed("just_eat", payload, { "x-jet-connect-hash": "" });
    const result = await verifyMarketplaceProviderEvent({
      request,
      config: { ...jetConfig, eventKind: "cancelled" },
      now,
    });
    expect(result).toMatchObject({
      kind: "cancelled",
      observation: null,
      externalOrderId: orderId,
      externalStoreId: storeId,
      paymentEvidence: { responsibility: "unknown", cashDuePence: null },
    });
  });
});
