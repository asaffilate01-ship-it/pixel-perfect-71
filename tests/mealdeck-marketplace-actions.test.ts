import { describe, expect, test } from "bun:test";
import { handleMarketplaceActionsRequest } from "../src/lib/mealdeck-marketplace-actions.server";
import {
  marketplaceActionResultSchema,
  type MarketplaceNativeActions,
} from "../src/lib/mealdeck-marketplace-actions";
import type { MealDeckRuntimeEnv } from "../src/lib/mealdeck-runtime-config";

const id = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const now = Date.parse("2026-11-30T12:00:00.000Z"),
  at = new Date(now).toISOString();
const scope = { tenantId: id(1), locationId: id(2), orderId: id(3) };
const staffToken = "offline-marketplace-staff-token-1234567890",
  providerToken = "offline-marketplace-provider-token";
const input = { ...scope, action: "accept", expectedRevision: 1 };
type Platform = "deliveroo" | "uber_eats";
const env = (platform: Platform = "uber_eats"): MealDeckRuntimeEnv => ({
  MEALDECK_SUPABASE_URL: "https://marketplaceactionsfixture.supabase.co",
  MEALDECK_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_marketplace_fixture_public",
  MEALDECK_CHECKOUT_SERVER_KEY: "sb_secret_marketplace_fixture_private",
  MEALDECK_TENANT_ID: scope.tenantId,
  MEALDECK_LUTON_LOCATION_ID: scope.locationId,
  MEALDECK_MARKETPLACE_PROVIDERS_ENABLED: "true",
  MEALDECK_MARKETPLACE_PROVIDERS_APPROVAL: "signed-off",
  MEALDECK_MARKETPLACE_ACTIONS_ENABLED: "true",
  MEALDECK_MARKETPLACE_ACTIONS_APPROVAL: "signed-off",
  MEALDECK_MARKETPLACE_CONNECTIONS: JSON.stringify([
    {
      connectorId: id(4),
      platform,
      externalStoreId: id(5),
      credentialPrefix: "MEALDECK_MARKETPLACE_FIXTURE",
      enabled: true,
      approval: "signed-off",
      environment: "production",
      ...(platform === "uber_eats" ? { uberReleaseMode: "standard" } : {}),
    },
  ]),
  MEALDECK_MARKETPLACE_ACTION_CONNECTIONS: JSON.stringify([
    {
      connectorId: id(4),
      platform,
      externalStoreId: id(5),
      credentialPrefix: "MEALDECK_MARKETPLACE_FIXTURE",
      enabled: true,
      approval: "signed-off",
      environment: "production",
      registration:
        platform === "deliveroo" ? "deliveroo_tabletless" : "uber_order_manager_standard",
    },
  ]),
  MEALDECK_MARKETPLACE_FIXTURE_CLIENT_ID: "offline-fixture-client-id",
  MEALDECK_MARKETPLACE_FIXTURE_CLIENT_SECRET: "offline-fixture-client-secret",
  MEALDECK_MARKETPLACE_FIXTURE_WEBHOOK_SECRET: "offline-fixture-webhook-secret",
  MEALDECK_MARKETPLACE_FIXTURE_ACCESS_TOKEN: providerToken,
});
const request = (
  body: unknown = input,
  changes: { method?: string; origin?: string; token?: string } = {},
) =>
  new Request("https://mealdeck.co.uk/api/ops/marketplace/actions", {
    method: changes.method ?? "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: changes.origin ?? "https://mealdeck.co.uk",
      Authorization: "Bearer " + (changes.token ?? staffToken),
    },
    ...(changes.method === "GET" ? {} : { body: JSON.stringify(body) }),
  });
const money = (amount: number) => ({ amount, currency_code: "GBP" });
const providerOrder = (state = "CREATED") => ({
  id: id(6),
  store: { id: id(5) },
  display_id: "0006A",
  current_state: state,
  type: "DELIVERY_BY_UBER",
  placed_at: new Date(now - 30_000).toISOString(),
  payment: { charges: { total: money(1599) } },
  cart: {
    special_instructions: "No sesame",
    items: [
      {
        instance_id: "line-1",
        title: "Burger",
        quantity: 2,
        price: { unit_price: money(799) },
        special_instructions: "No onion",
        selected_modifier_groups: [],
      },
    ],
  },
});
type Options = {
  platform?: Platform;
  verified?: boolean;
  mfa?: boolean;
  forbidden?: boolean;
  sourceState?: string;
  timeout?: boolean;
  pendingAfterAccept?: boolean;
  wrongStore?: boolean;
  changedSnapshot?: boolean;
  resultFailure?: boolean;
  readbackFailureAfterAccept?: boolean;
  badContext?: boolean;
  changedClaimIdentity?: boolean;
};
function harness(options: Options = {}) {
  const platform = options.platform ?? "uber_eats";
  let sourceState = options.sourceState ?? "CREATED",
    state = "new",
    revision = 1,
    held = false,
    claimed = false,
    postCount = 0;
  let acceptance: MarketplaceNativeActions["acceptance"] = null;
  const calls: { path: string; host: string; method: string; body: Record<string, unknown> }[] = [];
  const actions = (): MarketplaceNativeActions => ({
    can_accept: !claimed && !held && state === "new",
    can_refresh: true,
    refresh_mode: platform === "uber_eats" ? "source_readback" : "signed_events",
    acceptance,
  });
  const context = (execute = false, readback = false) => ({
    version: 1,
    ...scope,
    connectorId: id(4),
    platform,
    externalStoreId: id(5),
    externalOrderId: platform === "deliveroo" ? "gb:" + id(6) : id(6),
    serverTime: at,
    revision,
    platformState: state,
    nativeActions: actions(),
    execute,
    dispatchToken: execute ? id(8) : null,
    readbackToken: readback ? id(9) : null,
  });
  const fetcher = (async (urlInput, init) => {
    const url = new URL(urlInput instanceof Request ? urlInput.url : String(urlInput));
    const body =
      typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    calls.push({ host: url.hostname, path: url.pathname, method: init?.method ?? "GET", body });
    if (url.hostname === "marketplaceactionsfixture.supabase.co") {
      if (url.pathname === "/auth/v1/user")
        return options.verified === false
          ? Response.json({ message: "Invalid token" }, { status: 401 })
          : Response.json({
              id: id(7),
              email: "staff@example.test",
              email_confirmed_at: at,
              is_anonymous: false,
              ...(options.mfa
                ? { factors: [{ id: id(8), status: "verified", factor_type: "totp" }] }
                : {}),
            });
      if (url.pathname.endsWith("mealdeck_marketplace_native_action_begin")) {
        expect(body["p_actor"]).toBe(id(7));
        expect(body["p_tenant"]).toBe(scope.tenantId);
        expect(body["p_location"]).toBe(scope.locationId);
        if (options.forbidden)
          return Response.json(
            { code: "42501", message: "private staff permission" },
            { status: 403 },
          );
        if (options.badContext) return Response.json({ ...context(), orderId: id(99) });
        if (body["p_action"] === "accept" && !claimed) {
          claimed = true;
          acceptance = {
            command_id: id(10),
            status: "sending",
            requested_at: at,
            confirmed_at: null,
            last_checked_at: null,
            problem: "awaiting_source_confirmation",
          };
          return Response.json({
            ...context(true, platform === "uber_eats"),
            ...(options.changedClaimIdentity ? { externalOrderId: id(99) } : {}),
          });
        }
        return Response.json(
          context(false, body["p_action"] === "refresh" && platform === "uber_eats"),
        );
      }
      if (url.pathname.endsWith("mealdeck_marketplace_native_action_result")) {
        expect(body["p_dispatch_token"]).toBe(id(8));
        expect(body["p_command"]).toBe(id(10));
        if (options.resultFailure)
          return Response.json({ code: "P0001", message: "private result fault" }, { status: 503 });
        if (acceptance && body["p_outcome"] !== "acknowledged")
          acceptance = { ...acceptance, status: "needs_checking", problem: "dispatch_uncertain" };
        return new Response(null, { status: 204 });
      }
      if (url.pathname.endsWith("mealdeck_marketplace_ingest_native_event")) {
        const event = body["p_event"] as { kind: string; observation: { state: string } | null };
        if (event.kind === "cancelled") state = "cancelled";
        else if (event.kind === "held" || options.changedSnapshot) held = true;
        else state = event.observation!.state;
        revision++;
        if (acceptance && state === "accepted" && !held)
          acceptance = {
            ...acceptance,
            status: "confirmed",
            confirmed_at: at,
            last_checked_at: at,
            problem: null,
          };
        return Response.json({
          ok: true,
          replayed: false,
          orderId: scope.orderId,
          held,
          platformState: state,
          receivedAt: at,
        });
      }
      throw new Error("Unapproved database operation in offline fixture");
    }
    expect(init?.redirect).toBe("error");
    if (url.hostname === "auth.developers.deliveroo.com" && url.pathname === "/oauth2/token")
      return Response.json({ access_token: providerToken, expires_in: 300, token_type: "Bearer" });
    if (url.hostname === "api.uber.com" && url.pathname === "/v2/eats/order/" + id(6)) {
      if (options.readbackFailureAfterAccept && postCount)
        throw new Error("offline simulated readback timeout");
      return Response.json({
        ...providerOrder(sourceState),
        ...(options.wrongStore ? { store: { id: id(99) } } : {}),
      });
    }
    if (
      url.pathname.endsWith("/accept_pos_order") ||
      url.hostname === "api.developers.deliveroo.com"
    ) {
      postCount++;
      expect(claimed).toBe(true);
      if (platform === "deliveroo") expect(body).toEqual({ status: "accepted" });
      else expect(body).toEqual({ reason: "Accepted by authorised MealDeck kitchen staff" });
      if (!options.pendingAfterAccept) sourceState = "ACCEPTED";
      if (options.timeout) throw new Error("offline simulated lost response");
      return new Response(null, { status: 204 });
    }
    throw new Error("Unapproved provider host or operation in offline fixture");
  }) as typeof fetch;
  return {
    fetcher,
    calls,
    postCount: () => postCount,
    claimCount: () => Number(claimed),
    handle: (body: unknown = input, configuration = env(platform), req = request(body)) =>
      handleMarketplaceActionsRequest(req, configuration, fetcher, () => now),
  };
}

describe("Native marketplace staff acceptance and recovery", () => {
  test("requires exact origin, verified staff, scope, current permission and strict input", async () => {
    for (const req of [
      request(input, { origin: "https://other.invalid" }),
      request({ ...input, tenantId: id(99) }),
      request({ ...input, actorId: id(7) }),
      request({ ...input, paid: true }),
      request({ ...input, action: "reject" }),
    ]) {
      const h = harness();
      expect((await h.handle(input, env(), req)).status).toBeGreaterThanOrEqual(400);
      expect(h.calls).toHaveLength(0);
    }
    for (const options of [{ verified: false }, { forbidden: true }, { badContext: true }]) {
      const h = harness(options);
      expect((await h.handle()).status).toBeGreaterThanOrEqual(400);
      expect(h.postCount()).toBe(0);
      expect(h.calls.every((call) => call.host.endsWith("supabase.co"))).toBe(true);
    }
    const h = harness();
    expect((await h.handle(input, env(), request(input, { method: "GET" }))).status).toBe(405);
  });
  test("MFA enrollment requires aal2 before any command or provider request", async () => {
    const jwt = [
      Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
      Buffer.from(
        JSON.stringify({ sub: id(7), exp: 2_000_000_000, iat: now / 1000, aal: "aal1" }),
      ).toString("base64url"),
      Buffer.alloc(32, 1).toString("base64url"),
    ].join(".");
    const h = harness({ mfa: true });
    expect((await h.handle(input, env(), request(input, { token: jwt }))).status).toBe(403);
    expect(h.calls.every((call) => call.path === "/auth/v1/user")).toBe(true);
  });
  test("disabled or unapproved registration and on-release Uber configuration cannot dispatch", async () => {
    const base = env();
    for (const configuration of [
      { ...base, MEALDECK_MARKETPLACE_ACTIONS_ENABLED: "false" },
      { ...base, MEALDECK_MARKETPLACE_ACTIONS_APPROVAL: "" },
      { ...base, MEALDECK_MARKETPLACE_ACTION_CONNECTIONS: "[]" },
      {
        ...base,
        MEALDECK_MARKETPLACE_CONNECTIONS: base["MEALDECK_MARKETPLACE_CONNECTIONS"]!.replace(
          '"standard"',
          '"on_release"',
        ),
      },
    ]) {
      const h = harness();
      expect((await h.handle(input, configuration)).status).toBe(503);
      expect(h.postCount()).toBe(0);
      expect(h.calls.every((call) => call.host.endsWith("supabase.co"))).toBe(true);
    }
  });
  test("Uber performs preflight, one durable claim, one mutation, and full source readback", async () => {
    const h = harness(),
      response = await h.handle(),
      body = await response.json();
    expect(response.status).toBe(200);
    expect(marketplaceActionResultSchema.safeParse(body).success).toBe(true);
    expect(body.platformState).toBe("accepted");
    expect(body.nativeActions.acceptance.status).toBe("confirmed");
    expect(h.postCount()).toBe(1);
    expect(h.claimCount()).toBe(1);
    expect(
      h.calls.filter((call) => call.host === "api.uber.com").map((call) => call.method),
    ).toEqual(["GET", "POST", "GET"]);
    expect(response.headers.get("Cache-Control")).toBe("no-store, private");
    for (const value of [
      providerToken,
      staffToken,
      "dispatchToken",
      "externalStoreId",
      "externalOrderId",
      "No sesame",
      "sb_secret",
    ])
      expect(JSON.stringify(body)).not.toContain(value);
  });
  test("a lost HTTP response is recovered by GET without repeating acceptance", async () => {
    const h = harness({ timeout: true });
    expect((await (await h.handle()).json()).nativeActions.acceptance.status).toBe("confirmed");
    expect((await (await h.handle()).json()).nativeActions.acceptance.status).toBe("confirmed");
    expect(h.postCount()).toBe(1);
  });
  test("HTTP acknowledgment with unchanged source stays pending; repeat accept only reads", async () => {
    const h = harness({ pendingAfterAccept: true });
    for (let n = 0; n < 2; n++) {
      const response = await h.handle(),
        body = await response.json();
      expect(response.status).toBe(200);
      expect(body.platformState).toBe("new");
      expect(body.nativeActions.acceptance.status).toBe("sending");
    }
    expect(h.postCount()).toBe(1);
  });

  test("turning new acceptance off preserves approved readback of the existing command", async () => {
    const h = harness({ pendingAfterAccept: true });
    expect((await h.handle()).status).toBe(200);
    const configuration = env();
    const disabled = {
      ...configuration,
      MEALDECK_MARKETPLACE_ACTIONS_ENABLED: "false",
      MEALDECK_MARKETPLACE_ACTION_CONNECTIONS: configuration[
        "MEALDECK_MARKETPLACE_ACTION_CONNECTIONS"
      ]!.replace('"enabled":true', '"enabled":false'),
    };
    expect((await h.handle({ ...input, action: "refresh" }, disabled)).status).toBe(200);
    expect((await h.handle(input, disabled)).status).toBe(200);
    expect(h.postCount()).toBe(1);
    expect(
      (
        await h.handle(
          { ...input, action: "refresh" },
          { ...disabled, MEALDECK_MARKETPLACE_ACTIONS_APPROVAL: "" },
        )
      ).status,
    ).toBe(503);
  });
  test("mismatched store, changed food, POS denial and current cancellation block acceptance", async () => {
    for (const options of [
      { wrongStore: true },
      { changedSnapshot: true },
      { sourceState: "DENIED" },
      { sourceState: "CANCELED" },
    ]) {
      const h = harness(options);
      const response = await h.handle();
      if (options.sourceState === "CANCELED")
        expect((await response.json()).platformState).toBe("cancelled");
      else expect(response.status).toBeGreaterThanOrEqual(400);
      expect(h.postCount()).toBe(0);
      expect(h.claimCount()).toBe(0);
    }
  });
  test("failed result persistence or post-accept readback never loses the one-shot command", async () => {
    for (const options of [{ resultFailure: true }, { readbackFailureAfterAccept: true }]) {
      const h = harness(options);
      expect((await h.handle()).status).toBe(503);
      expect(h.postCount()).toBe(1);
      await h.handle({ ...input, action: "refresh" });
      expect(h.postCount()).toBe(1);
    }
  });

  test("an external identity changed after the claim cannot receive the old credentials or an accept", async () => {
    const h = harness({ changedClaimIdentity: true });
    expect((await h.handle()).status).toBe(503);
    expect(h.claimCount()).toBe(1);
    expect(h.postCount()).toBe(0);
    expect(
      h.calls.filter((call) => call.host === "api.uber.com").map((call) => call.method),
    ).toEqual(["GET"]);
  });
  test("Deliveroo accepts once and waits for signed source confirmation", async () => {
    const h = harness({ platform: "deliveroo" }),
      response = await h.handle(),
      body = await response.json();
    expect(response.status).toBe(200);
    expect(body.platformState).toBe("new");
    expect(body.nativeActions.acceptance.status).toBe("sending");
    expect(body.nativeActions.refresh_mode).toBe("signed_events");
    await h.handle({ ...input, action: "refresh" });
    await h.handle();
    expect(h.postCount()).toBe(1);
    expect(
      h.calls
        .filter((call) => call.host === "api.developers.deliveroo.com")
        .map((call) => call.method),
    ).toEqual(["PATCH"]);
  });
});
