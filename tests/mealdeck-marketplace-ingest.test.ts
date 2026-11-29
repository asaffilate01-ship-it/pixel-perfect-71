import { createHmac } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { handleMarketplaceProviderRequest } from "../src/lib/mealdeck-marketplace-ingest.server";
import { handleMarketplaceProviderWebhook } from "../src/lib/mealdeck-marketplace-webhook-dispatch.server";
import type { MealDeckRuntimeEnv } from "../src/lib/mealdeck-runtime-config";

const uid = (id: number) => "10000000-0000-4000-8000-" + String(id).padStart(12, "0");
const now = Date.parse("2026-11-29T13:00:00Z");
const at = new Date(now).toISOString();
const secret = "offline-marketplace-signing-fixture";
const authKey = "offline-jet-configured-authorization-key";
const prefix = "MEALDECK_MARKETPLACE_FIXTURE";
const common = { connectorId: uid(3), externalStoreId: "fixture-store-01", credentialPrefix: prefix,
  enabled: true, approval: "signed-off", environment: "production" };
const baseEnv: MealDeckRuntimeEnv = {
  MEALDECK_SUPABASE_URL: "https://marketplacefixture.supabase.co",
  MEALDECK_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_marketplace_fixture_public",
  MEALDECK_CHECKOUT_SERVER_KEY: "sb_secret_marketplace_fixture_server",
  MEALDECK_TENANT_ID: uid(1), MEALDECK_LUTON_LOCATION_ID: uid(2),
  MEALDECK_MARKETPLACE_PROVIDERS_ENABLED: "true", MEALDECK_MARKETPLACE_PROVIDERS_APPROVAL: "signed-off",
  [prefix + "_WEBHOOK_SECRET"]: secret, [prefix + "_CLIENT_SECRET"]: secret,
  [prefix + "_ACCESS_TOKEN"]: "offline-uber-access-token-never-live",
  [prefix + "_AUTHORIZATION_KEY"]: authKey,
};
const envFor = (platform: string): MealDeckRuntimeEnv => ({ ...baseEnv,
  MEALDECK_MARKETPLACE_CONNECTIONS: JSON.stringify([{ ...common, platform,
    ...(platform === "uber_eats" ? { uberReleaseMode: "standard" } : {}) }]),
});
const receipt = (patch: Record<string, unknown> = {}) => ({ ok: true, replayed: false,
  orderId: uid(5), held: false, platformState: "accepted", receivedAt: at, ...patch });
const roo = () => ({ event: "order.new", body: { order: {
  id: "gb:" + uid(4), location_id: common.externalStoreId, display_id: "001X", status: "accepted",
  status_log: [{ status: "placed", at }, { status: "accepted", at }],
  fulfillment_type: "deliveroo", cash_due: { fractional: 0, currency_code: "GBP" },
  partner_order_total: { fractional: 499, currency_code: "GBP" }, asap: true,
  items: [{ name: "Fixture burger", quantity: 1, total_price: { fractional: 499, currency_code: "GBP" }, modifiers: [] }],
} } });
const jet = () => ({ id: uid(4), posLocationId: common.externalStoreId, third_party_order_reference: "0009-JE",
  created_at: String(now / 1000), type: "delivery-by-delivery-partner", payment_method: "CARD",
  payment: { final: { inc_tax: 499 } }, items: [{ name: "Fixture burger", children: [], notes: "" }], promotions: [],
});
function request(platform = "deliveroo", payload: unknown = roo(), headers: Record<string, string> = {}) {
  const raw = JSON.stringify(payload), auth: Record<string, string> = platform === "deliveroo" ? {
    "x-deliveroo-sequence-guid": "event-1", "x-deliveroo-webhook-version": "1", "x-deliveroo-payload-type": "event/order.new",
    "x-deliveroo-hmac-sha256": createHmac("sha256", secret).update("event-1 " + raw).digest("hex"),
  } : platform === "uber_eats" ? { "x-environment": "production", "x-uber-signature": createHmac("sha256", secret).update(raw).digest("hex") } :
    { authorization: authKey };
  return new Request("https://mealdeck.co.uk/api/marketplace/providers/" + common.connectorId, {
    method: "POST", headers: { "content-type": "application/json", ...auth, ...headers }, body: raw,
  });
}
function harness(value: unknown = receipt(), options: { rpcStatus?: number; uberOrder?: unknown } = {}) {
  const calls: { host: string; path: string; args: Record<string, unknown> }[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const args = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : {};
    calls.push({ host: url.hostname, path: url.pathname, args });
    if (url.hostname === "api.uber.com" && url.pathname === "/v2/eats/order/" + uid(4))
      return Response.json(options.uberOrder);
    if (url.hostname !== "marketplacefixture.supabase.co" || url.pathname !== "/rest/v1/rpc/mealdeck_marketplace_ingest_native_event")
      throw new Error("Unexpected route in offline test");
    return Response.json(value, { status: options.rpcStatus ?? 200 });
  }) as typeof fetch;
  return { calls, fetcher };
}
const handle = (req: Request, env: MealDeckRuntimeEnv, fetcher: typeof fetch, kind: "order" | "cancelled" = "order", connectorId = uid(3)) =>
  handleMarketplaceProviderRequest(req, env, connectorId, kind, fetcher, () => now);

describe("Mounted native marketplace intake", () => {
  test("uncommissioned, ambiguous and missing mappings cannot call the database", async () => {
    const h = harness();
    const configurations = [
      {}, { ...envFor("deliveroo"), MEALDECK_MARKETPLACE_PROVIDERS_ENABLED: "false" },
      { ...envFor("deliveroo"), MEALDECK_MARKETPLACE_PROVIDERS_APPROVAL: "" },
      { ...envFor("deliveroo"), MEALDECK_MARKETPLACE_CONNECTIONS: JSON.stringify([{ ...common, platform: "deliveroo" }, { ...common, platform: "deliveroo" }]) },
      { ...envFor("deliveroo"), MEALDECK_CHECKOUT_SERVER_KEY: "" },
    ];
    for (const env of configurations) expect((await handle(request(), env, h.fetcher)).status).toBe(503);
    expect((await handle(request(), envFor("deliveroo"), h.fetcher, "order", uid(99))).status).toBe(404);
    expect(h.calls).toHaveLength(0);
  });

  test("invalid raw signature, browser sessions and wrong store stop before RPC", async () => {
    const h = harness();
    expect((await handle(request("deliveroo", roo(), { "x-deliveroo-hmac-sha256": "0".repeat(64) }), envFor("deliveroo"), h.fetcher)).status).toBe(401);
    expect((await handle(request("deliveroo", roo(), { Cookie: "staff=fixture" }), envFor("deliveroo"), h.fetcher)).status).toBe(403);
    const payload = roo();
    payload.body.order.location_id = "unconfigured-store";
    expect((await handle(request("deliveroo", payload), envFor("deliveroo"), h.fetcher)).status).toBe(401);
    expect(h.calls).toHaveLength(0);
  });

  test("persists exact configured scope and verified evidence before acknowledging", async () => {
    const h = harness(), response = await handle(request(), envFor("deliveroo"), h.fetcher);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(h.calls).toHaveLength(1);
    const args = h.calls[0]!.args;
    expect(args["p_tenant"]).toBe(uid(1));
    expect(args["p_location"]).toBe(uid(2));
    expect(args["p_connector"]).toBe(uid(3));
    expect(args["p_event"]).toMatchObject({ platform: "deliveroo", externalStoreId: common.externalStoreId,
      externalOrderId: "gb:" + uid(4), eventId: "event-1", kind: "order",
      paymentEvidence: { responsibility: "platform", cashDuePence: 0 } });
    expect(JSON.stringify(args)).not.toContain(secret);
    expect(JSON.stringify(args)).not.toContain("sb_secret");
  });

  test("failed, stale and malformed persistence receipts never receive successful acknowledgement", async () => {
    for (const value of [receipt({ receivedAt: new Date(now - 60_001).toISOString() }),
      receipt({ secret: "private-detail" }), { ok: false }]) {
      const h = harness(value);
      const response = await handle(request(), envFor("deliveroo"), h.fetcher);
      expect(response.status).toBe(503);
    }
    const h = harness({ message: secret + " sb_secret_private_diagnostic", code: "XX000" }, { rpcStatus: 500 });
    const response = await handle(request(), envFor("deliveroo"), h.fetcher);
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain(secret);
  });

  test("a complete order requires either a durable order or an explicit durable hold", async () => {
    const h = harness(receipt({ held: false, orderId: null, platformState: null }));
    expect((await handle(request(), envFor("deliveroo"), h.fetcher)).status).toBe(503);
    const held = harness(receipt({ held: true, orderId: null, platformState: null }));
    expect((await handle(request(), envFor("deliveroo"), held.fetcher)).status).toBe(200);
  });

  test("Uber notifications retrieve the exact order before the native RPC", async () => {
    const payload = { event_id: "ue-1", event_time: now / 1000, event_type: "orders.notification",
      resource_href: "https://wrong.invalid/ignore", meta: { user_id: common.externalStoreId, resource_id: uid(4) } };
    const h = harness(receipt(), { uberOrder: { id: uid(4), store: { id: common.externalStoreId }, display_id: "001UE",
      current_state: "ACCEPTED", type: "DELIVERY_BY_UBER", placed_at: at,
      payment: { charges: { total: { amount: 499, currency_code: "GBP" } } },
      cart: { items: [{ instance_id: "line-1", title: "Fixture burger", quantity: 1,
        price: { unit_price: { amount: 499, currency_code: "GBP" } } }] } } });
    const response = await handle(request("uber_eats", payload), envFor("uber_eats"), h.fetcher);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
    expect(h.calls.map(call => call.host)).toEqual(["api.uber.com", "marketplacefixture.supabase.co"]);
  });

  test("JET success returns only its durable OrderId and preserves new/inbox state", async () => {
    const h = harness(receipt({ platformState: "new" }));
    const response = await handle(request("just_eat", jet()), envFor("just_eat"), h.fetcher);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ OrderId: uid(5) });
    expect(h.calls[0]!.args["p_event"]).toMatchObject({ kind: "order", observation: { state: "new" } });
  });

  test("JET held/cash and missing order receipts use fallback and cannot acknowledge an incomplete injection", async () => {
    const held = harness(receipt({ held: true }));
    expect((await handle(request("just_eat", jet()), envFor("just_eat"), held.fetcher)).status).toBe(409);
    const malformed = harness(receipt({ orderId: null, platformState: null }));
    expect((await handle(request("just_eat", jet()), envFor("just_eat"), malformed.fetcher)).status).toBe(503);
    const h = harness(receipt({ held: true, orderId: null, platformState: null }));
    const response = await handle(request("just_eat", { ...jet(), payment_method: "CASH" }), envFor("just_eat"), h.fetcher);
    expect(response.status).toBe(409);
    expect(h.calls[0]!.args["p_event"]).toMatchObject({ kind: "held", observation: null, holdReason: "cash_due" });
  });

  test("a contradictory JET receipt cannot turn a cash hold into a successful injection", async () => {
    const h = harness(receipt({ platformState: "new" }));
    const response = await handle(request("just_eat", { ...jet(), payment_method: "CASH" }), envFor("just_eat"), h.fetcher);
    expect(response.status).not.toBe(200);
  });

  test("a cancellation tombstone is acknowledged without inventing an order or payment", async () => {
    const h = harness(receipt({ orderId: null, platformState: "cancelled", held: true }));
    const payload = { orderID: uid(4), happenedAt: at, reason: { code: "customer_cancelled" } };
    const response = await handle(request("just_eat", payload), envFor("just_eat"), h.fetcher, "cancelled");
    expect(response.status).toBe(202);
    expect(await response.text()).toBe("");
    expect(h.calls[0]!.args["p_event"]).toMatchObject({ kind: "cancelled", observation: null,
      externalStoreId: common.externalStoreId, externalOrderId: uid(4),
      paymentEvidence: { responsibility: "unknown", cashDuePence: null } });
    expect((await handle(request(), envFor("deliveroo"), h.fetcher, "cancelled")).status).toBe(404);
    const terminalShape = harness(receipt({ orderId: null, platformState: "cancelled", held: false }));
    const terminalResponse = await handle(request("just_eat", payload), envFor("just_eat"), terminalShape.fetcher, "cancelled");
    expect(terminalResponse.status).toBe(202);
    expect(await terminalResponse.text()).toBe("");
    const malformed = harness(receipt({ orderId: null, platformState: null, held: false }));
    expect((await handle(request("just_eat", payload), envFor("just_eat"), malformed.fetcher, "cancelled")).status).toBe(503);
  });

  test("an exact Uber replay retains its durable original receipt when current API state has advanced", async () => {
    const payload = { event_id: "ue-1", event_time: now / 1000, event_type: "orders.notification",
      meta: { user_id: common.externalStoreId, resource_id: uid(4) } };
    const h = harness(receipt({ replayed: true }), { uberOrder: { id: uid(4), store: { id: common.externalStoreId }, current_state: "CANCELED" } });
    const response = await handle(request("uber_eats", payload), envFor("uber_eats"), h.fetcher);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
    expect(h.calls[1]!.args["p_event"]).toMatchObject({ eventId: "ue-1", kind: "cancelled" });
  });
});

describe("Shared multi-brand marketplace callback", () => {
  const secondPrefix = "MEALDECK_MARKETPLACE_SECOND";
  const secondSecret = secret + "-second-brand";
  const multiple = (): MealDeckRuntimeEnv => ({ ...envFor("deliveroo"),
    MEALDECK_MARKETPLACE_CONNECTIONS: JSON.stringify([
      { ...common, platform: "deliveroo" },
      { ...common, platform: "deliveroo", connectorId: uid(13), externalStoreId: "brand-two", credentialPrefix: secondPrefix },
    ]), [secondPrefix + "_WEBHOOK_SECRET"]: secondSecret,
  });
  const dispatch = (req: Request, env: MealDeckRuntimeEnv, fetcher: typeof fetch, platform = "deliveroo") =>
    handleMarketplaceProviderWebhook(req, env, platform, fetcher, () => now);

  test("one upstream callback selects the exact configured brand connector then verifies its credentials", async () => {
    const h = harness(), payload = roo();
    payload.body.order.location_id = "brand-two";
    const raw = JSON.stringify(payload), signature = createHmac("sha256", secondSecret).update("event-1 " + raw).digest("hex");
    const response = await dispatch(request("deliveroo", payload, { "x-deliveroo-hmac-sha256": signature }), multiple(), h.fetcher);
    expect(response.status).toBe(200);
    expect(h.calls[0]!.args).toMatchObject({ p_connector: uid(13), p_tenant: uid(1), p_location: uid(2),
      p_event: { externalStoreId: "brand-two" } });
  });

  test("changing the routing hint cannot move an order across store credentials", async () => {
    const h = harness(), payload = roo();
    payload.body.order.location_id = "brand-two";
    // Signed with the first store's key, but asks to use the second store's mapping.
    expect((await dispatch(request("deliveroo", payload), multiple(), h.fetcher)).status).toBe(401);
    expect(h.calls).toHaveLength(0);
  });

  test("ambiguous, unknown or unsupported routing is rejected without any provider or database call", async () => {
    const h = harness(), env = multiple(), payload = roo();
    payload.body.order.location_id = "unknown-store";
    expect((await dispatch(request("deliveroo", payload), env, h.fetcher)).status).toBe(401);
    expect((await dispatch(request(), env, h.fetcher, "unknown-provider")).status).toBe(404);
    const ambiguous = { ...env, MEALDECK_MARKETPLACE_CONNECTIONS: JSON.stringify([
      { ...common, platform: "deliveroo" }, { ...common, platform: "deliveroo", connectorId: uid(99) },
    ]) };
    expect((await dispatch(request(), ambiguous, h.fetcher)).status).toBe(401);
    expect(h.calls).toHaveLength(0);
  });

  test("routing preserves signed whitespace and escaped Unicode rather than reserialising JSON", async () => {
    const h = harness(), raw = JSON.stringify(roo(), null, 2).replace("Fixture burger", "Fix\\u0074ure burger");
    const original = request(), headers = new Headers(original.headers);
    headers.set("x-deliveroo-hmac-sha256", createHmac("sha256", secret).update("event-1 " + raw).digest("hex"));
    const response = await dispatch(new Request(original.url, { method: "POST", headers, body: raw }), multiple(), h.fetcher);
    expect(response.status).toBe(200);
    expect(h.calls[0]!.args["p_event"]).toMatchObject({ observation: { items: [{ name: "Fixture burger" }] } });
  });

  test("JET orders can select their store, but cancellation without a store must use its provisioned connector endpoint", async () => {
    const h = harness(receipt({ platformState: "new" }));
    const response = await dispatch(request("just_eat", jet()), envFor("just_eat"), h.fetcher, "just_eat");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ OrderId: uid(5) });
    const count = h.calls.length;
    const cancelled = { orderID: uid(4), happenedAt: at };
    expect((await dispatch(request("just_eat", cancelled), envFor("just_eat"), h.fetcher, "just_eat")).status).toBe(400);
    expect(h.calls).toHaveLength(count);
  });
});
