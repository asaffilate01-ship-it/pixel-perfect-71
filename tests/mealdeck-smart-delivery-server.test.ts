import { describe, expect, test } from "bun:test";
import { handleSmartDeliveryRequest } from "../src/lib/mealdeck-smart-delivery.server";
import { smartDeliveryReviewSchema } from "../src/lib/mealdeck-smart-delivery-review";
import type { MealDeckRuntimeEnv } from "../src/lib/mealdeck-runtime-config";

const uid = (id: number) => "10000000-0000-4000-8000-" + String(id).padStart(12, "0");
const now = Date.parse("2026-11-29T13:00:00.000Z");
const at = new Date(now).toISOString();
const scope = { tenantId: uid(1), locationId: uid(2), orderId: uid(3) };
const token = "offline_staff_session_1234567890";
const providerToken = "offline_provider_token_1234567890";
const config = () => ({
  policy: { maximumCostPence: 1000, maximumPickupMinutes: 20, maximumDeliveryMinutes: 60,
    maximumQuoteAgeSeconds: 120, minQuoteValiditySeconds: 20 },
  pickup: { name: "Fixture kitchen", addressLines: ["1 Private Kitchen Road"],
    city: "Luton", postalCode: "LU4 8NU", country: "GB", phoneNumber: "+441234567890" },
  deliveryCity: "Luton", preparationMinutes: 5,
  ownFleet: { approval: "signed-off", baseCostPence: 275, perKilometrePence: 135,
    pickupMinutes: 4, travelMinutesPerKilometre: 3.2, drivers: [{ driverId: uid(4), capacityBags: 4 }] },
});
const env = (): MealDeckRuntimeEnv => ({
  // Preserve shared multi-provider coverage outside the default Luton policy.
  MEALDECK_LUTON_WEBSITE_COURIER: "multi_provider",
  MEALDECK_SUPABASE_URL: "https://deliveryfixture.supabase.co",
  MEALDECK_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_delivery_fixture_public",
  MEALDECK_CHECKOUT_SERVER_KEY: "sb_secret_delivery_fixture_private",
  MEALDECK_TENANT_ID: scope.tenantId, MEALDECK_LUTON_LOCATION_ID: scope.locationId,
  MEALDECK_SMART_DELIVERY_ENABLED: "true", MEALDECK_SMART_DELIVERY_APPROVAL: "signed-off",
  MEALDECK_SMART_DELIVERY_CONFIG: JSON.stringify(config()),
});
const uberEnv = (): MealDeckRuntimeEnv => ({ ...env(),
  MEALDECK_UBER_DIRECT_APPROVAL: "signed-off", MEALDECK_UBER_DIRECT_CLIENT_ID: "fixture_client",
  MEALDECK_UBER_DIRECT_CLIENT_SECRET: "fixture_uber_private_secret", MEALDECK_UBER_DIRECT_CUSTOMER_ID: "cus_fixture",
  MEALDECK_UBER_DIRECT_ALL_IN_PRICE_APPROVAL: "signed-off",
});
const jetEnv = (): MealDeckRuntimeEnv => ({ ...env(),
  MEALDECK_JUST_EAT_GO_APPROVAL: "signed-off", MEALDECK_JUST_EAT_GO_CLIENT_ID: "fixture_client",
  MEALDECK_JUST_EAT_GO_CLIENT_SECRET: "fixture_jet_private_secret", MEALDECK_JUST_EAT_GO_COLLECT_POINT_ID: "collect_fixture",
  MEALDECK_JUST_EAT_GO_USER_AGENT: "MealDeck/1.0", MEALDECK_JUST_EAT_GO_ENVIRONMENT: "production",
  MEALDECK_JUST_EAT_GO_ACCOUNT_CURRENCY: "GBP", MEALDECK_JUST_EAT_GO_ALL_IN_PRICE_APPROVAL: "signed-off",
});
const context = () => ({
  version: 1, ...scope, serverTime: at, deadlineAt: new Date(now + 3_600_000).toISOString(),
  address: { postcode: "LU1 1BU", doorNumber: "2", roadName: "Private Lane", addressLine2: "Flat 1" },
  distanceMetres: 2511, requiredBagCapacity: 2,
  customerName: "Private fixture customer", customerPhone: "+447700900123", customerEmail: "private-customer@example.test",
  drivers: [{ driverId: uid(4), approved: true, onShift: true, activeJobs: 0, observedAt: at }],
  providers: ["own_fleet", "uber_direct", "just_eat_go", "deliveroo_express", "stuart"].map(provider => ({
    provider, enabled: provider === "own_fleet",
  })),
});
const withProviders = (providers: string[]) => ({ ...context(),
  providers: context().providers.map(row => ({ ...row, enabled: providers.includes(row.provider) })),
});
const uberQuote = () => ({ kind: "delivery_quote", id: "dqt_private_reference", created: at,
  expires: new Date(now + 15 * 60_000).toISOString(), fee: 500, currency: "gbp", currency_type: "GBP",
  duration: 30, pickup_duration: 10, dropoff_eta: new Date(now + 30 * 60_000).toISOString() });

type Context = ReturnType<typeof context>;
type RpcError = { message: string; code: string };
type HarnessOptions = {
  verified?: boolean;
  mfa?: boolean;
  context?: Context;
  secondContext?: Context;
  rpcError?: RpcError;
  secondRpcError?: RpcError;
  uberQuote?: unknown;
  advanceOnQuote?: number;
};
function harness(options: HarnessOptions = {}) {
  const calls: { host: string; path: string; args: Record<string, unknown>; redirect?: RequestRedirect }[] = [];
  let currentTime = now, reads = 0;
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const body = typeof init?.body === "string" ? init.body : "";
    const contentType = new Headers(init?.headers).get("content-type") ?? "";
    const args = body && contentType.includes("json") ? JSON.parse(body) as Record<string, unknown> : {};
    calls.push({ host: url.hostname, path: url.pathname, args, redirect: init?.redirect });
    if (url.hostname === "deliveryfixture.supabase.co") {
      if (url.pathname === "/auth/v1/user") return options.verified === false
        ? Response.json({ message: "Invalid token" }, { status: 401 })
        : Response.json({ id: uid(9), email: "staff@example.test", email_confirmed_at: at, is_anonymous: false,
          ...(options.mfa ? { factors: [{ id: uid(8), status: "verified", factor_type: "totp" }] } : {}) });
      if (url.pathname !== "/rest/v1/rpc/mealdeck_smart_delivery_context") throw new Error("Unexpected database action in offline test");
      reads++;
      const error = reads > 1 ? options.secondRpcError : options.rpcError;
      if (error) return Response.json(error, { status: 400 });
      const value = reads > 1 ? options.secondContext ?? options.context : options.context;
      return Response.json(value ?? { ...context(), serverTime: new Date(currentTime).toISOString(),
        drivers: context().drivers.map(driver => ({ ...driver, observedAt: new Date(currentTime).toISOString() })) });
    }
    if ((url.hostname === "auth.uber.com" && url.pathname === "/oauth/v2/token") ||
        (url.hostname === "api-produk.skipthedishes.com" && url.pathname === "/auth/realms/daas/protocol/openid-connect/token")) {
      expect(init?.redirect).toBe("error");
      return Response.json({ access_token: providerToken, expires_in: 3600, token_type: "Bearer" });
    }
    if (url.hostname === "api.uber.com" && url.pathname === "/v1/customers/cus_fixture/delivery_quotes") {
      expect(init?.redirect).toBe("error");
      currentTime += options.advanceOnQuote ?? 0;
      return Response.json(options.uberQuote ?? uberQuote());
    }
    if (url.hostname === "api-daas-produk.skipthedishes.com" && url.pathname === "/v1/delivery/estimate") {
      expect(init?.redirect).toBe("error");
      currentTime += options.advanceOnQuote ?? 0;
      return Response.json({ requestId: "jet_private_reference", dynamicDeliveryFee: 450,
        estimatedEarliestCollectTime: new Date(now + 10 * 60_000).toISOString(),
        estimatedEarliestDeliverTime: new Date(now + 25 * 60_000).toISOString() });
    }
    throw new Error("Unapproved host or mutation in offline test");
  }) as typeof fetch;
  return { calls, fetcher, clock: () => currentTime,
    providerCalls: () => calls.filter(call => call.host !== "deliveryfixture.supabase.co"),
    contextCalls: () => calls.filter(call => call.path === "/rest/v1/rpc/mealdeck_smart_delivery_context") };
}

function request(body: unknown = scope, overrides: { origin?: string | null; token?: string | null; method?: string } = {}) {
  const method = overrides.method ?? "POST";
  return new Request("https://mealdeck.co.uk/api/ops/delivery/compare", { method,
    headers: { "Content-Type": "application/json",
      ...(overrides.origin === null ? {} : { Origin: overrides.origin ?? "https://mealdeck.co.uk" }),
      ...(overrides.token === null ? {} : { Authorization: "Bearer " + (overrides.token ?? token) }) },
    ...(method === "GET" ? {} : { body: JSON.stringify(body) }) });
}
const handle = (h: ReturnType<typeof harness>, configuration = env(), req = request()) =>
  handleSmartDeliveryRequest(req, configuration, h.fetcher, h.clock);

describe("Mounted staff smart delivery comparison", () => {
  test("requires POST, exact origin, current verified session and the configured kitchen", async () => {
    for (const [req, status] of [[request(scope, { method: "GET" }), 405],
      [request(scope, { origin: null }), 403], [request(scope, { origin: "https://other.invalid" }), 403],
      [request(scope, { token: null }), 401], [request({ ...scope, tenantId: uid(99) }), 403],
      [request({ ...scope, locationId: uid(99) }), 403]] as const) {
      const h = harness();
      expect((await handle(h, uberEnv(), req)).status).toBe(status);
      expect(h.calls).toHaveLength(0);
    }
    const h = harness({ verified: false });
    expect((await handle(h)).status).toBe(401);
    expect(h.contextCalls()).toHaveLength(0);
  });

  test("enrolled MFA at aal1 cannot reach context or providers", async () => {
    const jwt = [Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
      Buffer.from(JSON.stringify({ sub: uid(9), exp: 2_000_000_000, iat: now / 1000, aal: "aal1" })).toString("base64url"),
      Buffer.alloc(32, 1).toString("base64url")].join(".");
    const h = harness({ mfa: true });
    expect((await handle(h, uberEnv(), request(scope, { token: jwt }))).status).toBe(403);
    expect(h.contextCalls()).toHaveLength(0);
    expect(h.providerCalls()).toHaveLength(0);
  });

  test("client prices, delivery flags and actor injection are rejected before any request", async () => {
    for (const body of [{ ...scope, amountPence: 1 }, { ...scope, paid: true },
      { ...scope, p_actor: uid(9) }, { ...scope, deliveryResponsibility: "mealdeck" }]) {
      const h = harness();
      expect((await handle(h, env(), request(body))).status).toBe(400);
      expect(h.calls).toHaveLength(0);
    }
  });

  test("disabled, unsigned or incomplete setup never obtains provider quotes", async () => {
    for (const configuration of [{ ...uberEnv(), MEALDECK_SMART_DELIVERY_ENABLED: "false" },
      { ...uberEnv(), MEALDECK_SMART_DELIVERY_APPROVAL: "" },
      { ...uberEnv(), MEALDECK_SMART_DELIVERY_CONFIG: "" },
      { ...uberEnv(), MEALDECK_CHECKOUT_SERVER_KEY: "" }]) {
      const h = harness({ context: withProviders(["uber_direct"]) });
      expect((await handle(h, configuration)).status).toBe(503);
      expect(h.contextCalls()).toHaveLength(0);
      expect(h.providerCalls()).toHaveLength(0);
    }
  });

  test("ambiguous driver configuration and duplicate provider evidence fail closed", async () => {
    const duplicateConfig = config();
    duplicateConfig.ownFleet.drivers.push({ driverId: uid(4), capacityBags: 1 });
    const h = harness();
    expect((await handle(h, { ...env(), MEALDECK_SMART_DELIVERY_CONFIG: JSON.stringify(duplicateConfig) })).status).toBe(503);
    expect(h.contextCalls()).toHaveLength(0);
    const duplicated = context();
    duplicated.providers[1] = duplicated.providers[0]!;
    const d = harness({ context: duplicated });
    expect((await handle(d)).status).toBe(503);
    expect(d.providerCalls()).toHaveLength(0);
  });

  test("only current scoped ready-order evidence permits comparison; errors stay private", async () => {
    for (const error of [{ code: "42501", message: "private permission details" },
      { code: "P0001", message: "mealdeck_smart_delivery_order_not_ready" },
      { code: "P0001", message: "mealdeck_smart_delivery_booking_exists" }]) {
      const h = harness({ rpcError: error });
      const response = await handle(h, uberEnv());
      expect(response.status).toBe(error.code === "42501" ? 403 : 409);
      expect(await response.text()).not.toContain(error.message);
      expect(h.providerCalls()).toHaveLength(0);
    }
    for (const change of [{ orderId: uid(99) }, { tenantId: uid(99) }, { locationId: uid(99) },
      { serverTime: new Date(now - 30_001).toISOString() }]) {
      const h = harness({ context: { ...context(), ...change } });
      expect((await handle(h, uberEnv())).status).toBe(503);
      expect(h.providerCalls()).toHaveLength(0);
    }
  });

  test("approved own-driver operating cost is exact, current and private, with no booking", async () => {
    const h = harness(), response = await handle(h);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store, private");
    const body = await response.json();
    expect(smartDeliveryReviewSchema.safeParse(body).success).toBe(true);
    expect(body).toMatchObject({ ...scope, status: "selected", booked: false, selectedDriverId: uid(4),
      selected: { provider: "own_fleet", amountPence: 614, estimatedMinutes: 13, pickupMinutes: 4 } });
    expect(h.contextCalls()).toHaveLength(2);
    expect(h.contextCalls().every(call => call.args["p_actor"] === uid(9) &&
      call.args["p_order"] === scope.orderId && call.args["p_tenant"] === scope.tenantId &&
      call.args["p_location"] === scope.locationId)).toBe(true);
    expect(h.providerCalls()).toHaveLength(0);
    const output = JSON.stringify(body);
    for (const privateValue of ["Private Lane", "Private Kitchen Road", "Private fixture customer",
      "+447700900123", "private-customer@example.test", "sb_secret", token, "addressFingerprint", "quoteId", "dqt_"])
      expect(output).not.toContain(privateValue);
  });

  test("own driver quotes require configured costs and a fresh available roster", async () => {
    const unconfigured = { ...config(), ownFleet: null };
    const h = harness();
    const response = await handle(h, { ...env(), MEALDECK_SMART_DELIVERY_CONFIG: JSON.stringify(unconfigured) });
    const body = await response.json();
    expect(body.selected).toBeNull();
    expect(body.providers.find((row: { provider: string }) => row.provider === "own_fleet").reasons).toEqual(["not_connected"]);
    for (const driverChange of [{ approved: false }, { onShift: false }, { activeJobs: 1 },
      { observedAt: new Date(now - 60_001).toISOString() }]) {
      const current = { ...context(), drivers: [{ ...context().drivers[0]!, ...driverChange }] };
      const invalid = harness({ context: current });
      expect((await (await handle(invalid)).json()).selected).toBeNull();
    }
  });

  test("Luton website policy does not fall back to an available driver or JET Go", async () => {
    const h = harness({ context: withProviders(["own_fleet", "just_eat_go"]) });
    const response = await handle(h, { ...jetEnv(), MEALDECK_LUTON_WEBSITE_COURIER: undefined });
    expect(response.status).toBe(200);
    expect((await response.json()).selected).toBeNull();
    expect(h.providerCalls()).toHaveLength(0);
  });

  test("Luton website policy requests Uber Direct only", async () => {
    const h = harness({ context: withProviders(["own_fleet", "just_eat_go", "uber_direct"]) });
    const response = await handle(h, { ...jetEnv(), ...uberEnv(), MEALDECK_LUTON_WEBSITE_COURIER: undefined });
    expect((await response.json()).selected?.provider).toBe("uber_direct");
    expect(h.providerCalls().map(call => call.path)).toEqual(["/oauth/v2/token", "/v1/customers/cus_fixture/delivery_quotes"]);
  });

  test("a current provider quote is compared and output omits provider credentials and reference", async () => {
    const h = harness({ context: withProviders(["own_fleet", "uber_direct"]) });
    const response = await handle(h, uberEnv()), body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ status: "selected", booked: false, selectedDriverId: null,
      selected: { provider: "uber_direct", amountPence: 500 } });
    expect(h.providerCalls().map(call => call.path)).toEqual(["/oauth/v2/token", "/v1/customers/cus_fixture/delivery_quotes"]);
    expect(JSON.stringify(body)).not.toContain("dqt_private_reference");
    expect(JSON.stringify(body)).not.toContain(providerToken);
    expect(JSON.stringify(body)).not.toContain("fixture_uber_private_secret");
  });

  test("provider switches and order ownership are read again after quoting", async () => {
    const switched = harness({ context: withProviders(["uber_direct"]), secondContext: withProviders([]) });
    const body = await (await handle(switched, uberEnv())).json();
    expect(body.selected).toBeNull();
    expect(body.providers.find((row: { provider: string }) => row.provider === "uber_direct").reasons).toEqual(["disabled"]);
    for (const change of [{ address: { ...context().address, doorNumber: "99" } }, { requiredBagCapacity: 3 }]) {
      const h = harness({ context: withProviders(["uber_direct"]), secondContext: { ...withProviders(["uber_direct"]), ...change } });
      expect((await handle(h, uberEnv())).status).toBe(409);
      expect(h.contextCalls()).toHaveLength(2);
    }
    const booked = harness({ context: withProviders(["uber_direct"]),
      secondRpcError: { code: "P0001", message: "mealdeck_smart_delivery_booking_exists" } });
    expect((await handle(booked, uberEnv())).status).toBe(409);
  });

  test("expiry during provider work and the paid-order deadline prevent stale recommendations", async () => {
    const delayed = harness({ context: withProviders(["uber_direct"]), advanceOnQuote: 25_000,
      secondContext: { ...withProviders(["uber_direct"]), serverTime: new Date(now + 25_000).toISOString() },
      uberQuote: { ...uberQuote(), expires: new Date(now + 40_000).toISOString() } });
    const body = await (await handle(delayed, uberEnv())).json();
    expect(body.selected).toBeNull();
    expect(body.providers.find((row: { provider: string }) => row.provider === "uber_direct").reasons).toContain("expired_quote");
    const late = harness({ context: { ...context(), deadlineAt: new Date(now + 59_999).toISOString() } });
    expect((await handle(late, uberEnv())).status).toBe(409);
    expect(late.providerCalls()).toHaveLength(0);
  });

  test("bare provider prices never become an all-in recommendation by default", async () => {
    const h = harness({ context: withProviders(["uber_direct"]) });
    const body = await (await handle(h, { ...uberEnv(), MEALDECK_UBER_DIRECT_ALL_IN_PRICE_APPROVAL: "" })).json();
    expect(body.selected).toBeNull();
    expect(body.providers.find((row: { provider: string }) => row.provider === "uber_direct").reasons).toContain("price_unverified");
  });

  test("JET Go sandbox or missing explicit GBP account approval never enters live comparison", async () => {
    for (const change of [{ MEALDECK_JUST_EAT_GO_ENVIRONMENT: "sandbox" },
      { MEALDECK_JUST_EAT_GO_ACCOUNT_CURRENCY: "" }, { MEALDECK_JUST_EAT_GO_ACCOUNT_CURRENCY: "EUR" }]) {
      const h = harness({ context: withProviders(["just_eat_go"]) });
      const body = await (await handle(h, { ...jetEnv(), ...change })).json();
      expect(body.selected).toBeNull();
      expect(body.providers.find((row: { provider: string }) => row.provider === "just_eat_go").reasons).toEqual(["not_connected"]);
      expect(h.providerCalls()).toHaveLength(0);
    }
    const h = harness({ context: withProviders(["just_eat_go"]) });
    const body = await (await handle(h, jetEnv())).json();
    expect(body.selected).toMatchObject({ provider: "just_eat_go", amountPence: 450 });
    expect(h.providerCalls().map(call => call.host)).toEqual(["api-produk.skipthedishes.com", "api-daas-produk.skipthedishes.com"]);
    expect(JSON.stringify(body)).not.toContain("jet_private_reference");
  });
});
