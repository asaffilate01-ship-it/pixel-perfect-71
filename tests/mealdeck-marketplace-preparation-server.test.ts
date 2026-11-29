import { describe, expect, test } from "bun:test";
import { handleMarketplacePreparationRequest } from "../src/lib/mealdeck-marketplace-preparation.server";
import {
  marketplacePreparationResultSchema,
  type MarketplacePreparation,
  type MarketplacePreparationResult,
} from "../src/lib/mealdeck-marketplace-preparation";
import type { MealDeckRuntimeEnv } from "../src/lib/mealdeck-runtime-config";

const id = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const now = Date.parse("2026-11-30T12:00:00.123Z");
const at = new Date(now).toISOString();
const commandAt = "2026-11-30T12:00:00.123456Z";
const ackAt = new Date(now + 1).toISOString();
const scope = { tenantId: id(1), locationId: id(2), orderId: id(3) };
const staffToken = "offline-preparation-staff-token-1234567890";
const providerToken = "offline-deliveroo-preparation-token";
const readyInput = {
  ...scope,
  expectedRevision: 7,
  expectedPreparationRevision: 3,
  action: "send_ready",
};
const itemInput = (revision: number, externalLineId = "line-original-1", ready = true) => ({
  ...scope,
  expectedRevision: 7,
  expectedPreparationRevision: revision,
  action: "set_item_ready",
  externalLineId,
  ready,
});
const packedInput = (revision: number, packed = true) => ({
  ...scope,
  expectedRevision: 7,
  expectedPreparationRevision: revision,
  action: "set_packed",
  packed,
});
type Platform = "deliveroo" | "uber_eats" | "just_eat";
type Context = {
  version: 1;
  tenantId: string;
  locationId: string;
  orderId: string;
  connectorId: string;
  platform: Platform;
  externalStoreId: string;
  externalOrderId: string;
  serverTime: string;
  revision: number;
  platformState: MarketplacePreparationResult["platformState"];
  preparation: MarketplacePreparation;
  execute: boolean;
  dispatchToken: string | null;
  occurredAt: string | null;
};
type Receipt = {
  recorded: true;
  commandId: string;
  checkedAt: string;
  preparationRevision: number;
};
type Options = {
  platform?: Platform;
  empty?: boolean;
  state?: MarketplacePreparationResult["platformState"];
  canUpdate?: boolean;
  verified?: boolean;
  mfa?: boolean;
  forbiddenAt?: string;
  oauthFailure?: boolean;
  providerStatus?: number;
  providerFailure?: boolean;
  claimReplyFailure?: boolean;
  resultFailure?: boolean;
  afterAuth?: () => void;
  afterOAuth?: () => void;
  afterProvider?: () => void;
  context?: (value: Context, action: string, count: number) => unknown;
  receipt?: (value: Receipt) => unknown;
};
const request = (
  body: unknown = readyInput,
  changes: { method?: string; origin?: string; token?: string; site?: string } = {},
) =>
  new Request("https://mealdeck.co.uk/api/ops/marketplace/preparation", {
    method: changes.method ?? "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: changes.origin ?? "https://mealdeck.co.uk",
      Authorization: "Bearer " + (changes.token ?? staffToken),
      ...(changes.site ? { "Sec-Fetch-Site": changes.site } : {}),
    },
    ...(changes.method === "GET" ? {} : { body: JSON.stringify(body) }),
  });
let fixtureSequence = 0;
function harness(options: Options = {}) {
  const fixture = ++fixtureSequence;
  const platform = options.platform ?? "deliveroo";
  const configuration: Record<string, string | undefined> = {
    MEALDECK_SUPABASE_URL: "https://marketplacepreparationfixture.supabase.co",
    MEALDECK_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_preparation_fixture_public",
    MEALDECK_CHECKOUT_SERVER_KEY: "sb_secret_preparation_fixture_private",
    MEALDECK_TENANT_ID: scope.tenantId,
    MEALDECK_LUTON_LOCATION_ID: scope.locationId,
    MEALDECK_MARKETPLACE_PROVIDERS_ENABLED: "true",
    MEALDECK_MARKETPLACE_PROVIDERS_APPROVAL: "signed-off",
    MEALDECK_MARKETPLACE_PREPARATION_ENABLED: "true",
    MEALDECK_MARKETPLACE_PREPARATION_APPROVAL: "signed-off",
    MEALDECK_MARKETPLACE_READY_ENABLED: "true",
    MEALDECK_MARKETPLACE_READY_APPROVAL: "signed-off",
    MEALDECK_MARKETPLACE_ACTIONS_ENABLED: "true",
    MEALDECK_MARKETPLACE_ACTIONS_APPROVAL: "signed-off",
    MEALDECK_MARKETPLACE_CONNECTIONS: JSON.stringify([
      {
        connectorId: id(4),
        platform,
        externalStoreId: id(5),
        credentialPrefix: "MEALDECK_MARKETPLACE_PREPARATION_FIXTURE",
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
        credentialPrefix: "MEALDECK_MARKETPLACE_PREPARATION_FIXTURE",
        enabled: true,
        approval: "signed-off",
        environment: "production",
        registration:
          platform === "deliveroo" ? "deliveroo_tabletless" : "uber_order_manager_standard",
      },
    ]),
    MEALDECK_MARKETPLACE_PREPARATION_FIXTURE_CLIENT_ID: "offline-preparation-client-" + fixture,
    MEALDECK_MARKETPLACE_PREPARATION_FIXTURE_CLIENT_SECRET: "offline-preparation-secret-" + fixture,
    MEALDECK_MARKETPLACE_PREPARATION_FIXTURE_WEBHOOK_SECRET:
      "offline-preparation-webhook-" + fixture,
    MEALDECK_MARKETPLACE_PREPARATION_FIXTURE_ACCESS_TOKEN: providerToken,
    MEALDECK_MARKETPLACE_PREPARATION_FIXTURE_AUTHORIZATION_KEY: "offline-jet-preparation-key",
  };
  let state = options.state ?? "accepted",
    sourceRevision = 7,
    prepRevision = options.empty ? 0 : 3;
  const readyAt: (string | null)[] = options.empty
    ? [null, null]
    : [new Date(now - 10_000).toISOString(), new Date(now - 10_000).toISOString()];
  let packedAt: string | null = options.empty ? null : new Date(now - 5_000).toISOString();
  let signal: MarketplacePreparation["ready_signal"] = null;
  let claims = 0,
    posts = 0,
    contexts = 0,
    recorded = false;
  const calls: { host: string; path: string; method: string; body: Record<string, unknown> }[] = [];
  const preparation = (): MarketplacePreparation => {
    const canUpdate =
      options.canUpdate !== false && !signal && ["accepted", "preparing", "ready"].includes(state);
    return {
      revision: prepRevision,
      item_states: readyAt.map((ready_at, index) => ({
        external_line_id: "line-original-" + (index + 1),
        ready_at,
      })),
      packed_at: packedAt,
      can_update: canUpdate,
      can_send_ready:
        canUpdate && platform === "deliveroo" && state !== "ready" && packedAt !== null,
      ready_signal: signal,
    };
  };
  const context = (execute = false): Context => ({
    version: 1,
    ...scope,
    connectorId: id(4),
    platform,
    externalStoreId: id(5),
    externalOrderId: platform === "deliveroo" ? "gb:" + id(6) : id(6),
    serverTime: new Date(now + 2).toISOString(),
    revision: sourceRevision,
    platformState: state,
    preparation: preparation(),
    execute,
    dispatchToken: execute ? id(8) : null,
    occurredAt: execute ? commandAt : null,
  });
  const fetcher = (async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const body =
      typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    calls.push({ host: url.hostname, path: url.pathname, method: init?.method ?? "GET", body });
    if (url.hostname === "marketplacepreparationfixture.supabase.co") {
      if (url.pathname === "/auth/v1/user") {
        options.afterAuth?.();
        return options.verified === false
          ? Response.json({ message: "private invalid token detail" }, { status: 401 })
          : Response.json({
              id: id(7),
              email: "staff@example.test",
              email_confirmed_at: at,
              is_anonymous: false,
              ...(options.mfa
                ? { factors: [{ id: id(10), status: "verified", factor_type: "totp" }] }
                : {}),
            });
      }
      if (url.pathname.endsWith("mealdeck_marketplace_preparation_begin")) {
        contexts++;
        expect(body.p_actor).toBe(id(7));
        expect(body.p_tenant).toBe(scope.tenantId);
        expect(body.p_location).toBe(scope.locationId);
        expect(body.p_order).toBe(scope.orderId);
        expect(Object.keys(body).sort()).toEqual(
          [
            "p_actor",
            "p_tenant",
            "p_location",
            "p_order",
            "p_action",
            "p_expected_revision",
            "p_expected_preparation_revision",
            "p_external_line_id",
            "p_value",
          ].sort(),
        );
        const action = String(body.p_action);
        if (action === options.forbiddenAt)
          return Response.json(
            { code: "42501", message: "private staff permission detail" },
            { status: 403 },
          );
        let execute = false;
        if (action !== "inspect" && !(action === "claim_ready" && signal)) {
          if (
            body.p_expected_revision !== sourceRevision ||
            body.p_expected_preparation_revision !== prepRevision ||
            !preparation().can_update
          )
            return Response.json(
              { code: "P0001", message: "preparation_changed" },
              { status: 409 },
            );
          if (action === "set_item_ready") {
            const index = Number(String(body.p_external_line_id).split("-").at(-1)) - 1;
            if ((readyAt[index] !== null) !== body.p_value) {
              readyAt[index] = body.p_value ? at : null;
              if (!body.p_value) packedAt = null;
              prepRevision++;
            }
          } else if (action === "set_packed") {
            expect(body.p_external_line_id).toBeNull();
            if (body.p_value && readyAt.some((value) => value === null))
              return Response.json(
                { code: "P0001", message: "mealdeck_marketplace_preparation_all_items_required" },
                { status: 409 },
              );
            if ((packedAt !== null) !== body.p_value) {
              packedAt = body.p_value ? at : null;
              prepRevision++;
            }
          } else if (action === "claim_ready") {
            expect(body.p_external_line_id).toBeNull();
            expect(body.p_value).toBeNull();
            if (!preparation().can_send_ready)
              return Response.json(
                { code: "P0001", message: "preparation_unavailable" },
                { status: 409 },
              );
            claims++;
            prepRevision++;
            signal = {
              command_id: id(9),
              status: "sending",
              requested_at: commandAt,
              acknowledged_at: null,
              problem: "awaiting_acknowledgement",
            };
            execute = true;
            if (options.claimReplyFailure)
              return Response.json(
                { code: "P0001", message: "private lost claim reply" },
                { status: 503 },
              );
          } else throw new Error("Unknown preparation action in fixture");
        }
        if (action === "inspect") {
          expect(body.p_external_line_id).toBeNull();
          expect(body.p_value).toBeNull();
        }
        const value = context(execute);
        return Response.json(options.context ? options.context(value, action, contexts) : value);
      }
      if (url.pathname.endsWith("mealdeck_marketplace_ready_result")) {
        expect(body).toEqual({
          p_tenant: scope.tenantId,
          p_location: scope.locationId,
          p_order: scope.orderId,
          p_command: id(9),
          p_dispatch_token: id(8),
          p_outcome: expect.any(String),
        });
        if (options.resultFailure)
          return Response.json(
            { code: "P0001", message: "private persistence detail" },
            { status: 503 },
          );
        if (!recorded) {
          recorded = true;
          prepRevision++;
          signal = {
            ...signal!,
            status: body.p_outcome === "acknowledged" ? "acknowledged" : "needs_checking",
            acknowledged_at: body.p_outcome === "acknowledged" ? ackAt : null,
            problem:
              body.p_outcome === "acknowledged"
                ? null
                : body.p_outcome === "rejected"
                  ? "provider_rejected"
                  : "dispatch_uncertain",
          };
        }
        const value: Receipt = {
          recorded: true,
          commandId: id(9),
          checkedAt: new Date(now + 2).toISOString(),
          preparationRevision: prepRevision,
        };
        return Response.json(options.receipt ? options.receipt(value) : value);
      }
      throw new Error("Unexpected database path in preparation fixture");
    }
    expect(init?.redirect).toBe("error");
    expect(init?.cache).toBe("no-store");
    if (url.hostname === "auth.developers.deliveroo.com" && url.pathname === "/oauth2/token") {
      expect(claims).toBe(0);
      options.afterOAuth?.();
      return options.oauthFailure
        ? Response.json({ error: "private oauth detail" }, { status: 401 })
        : Response.json({ access_token: providerToken, token_type: "Bearer", expires_in: 300 });
    }
    if (
      url.hostname === "api.developers.deliveroo.com" &&
      url.pathname === "/order/v1/orders/" + encodeURIComponent("gb:" + id(6)) + "/prep_stage"
    ) {
      posts++;
      expect(claims).toBe(1);
      expect(body).toEqual({ stage: "ready_for_collection", occurred_at: commandAt });
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer " + providerToken);
      options.afterProvider?.();
      if (options.providerFailure) throw new Error("private provider timeout");
      return new Response(null, { status: options.providerStatus ?? 200 });
    }
    throw new Error("Unapproved provider operation in preparation fixture");
  }) as typeof fetch;
  return {
    configuration,
    calls,
    preparation,
    context,
    claims: () => claims,
    posts: () => posts,
    cancel: () => {
      state = "cancelled";
      sourceRevision++;
    },
    handle: (
      body: unknown = readyInput,
      env: MealDeckRuntimeEnv = configuration,
      req = request(body),
    ) => handleMarketplacePreparationRequest(req, env, fetcher, () => now),
  };
}

describe("Marketplace preparation staff boundary", () => {
  test("local whole-line readiness and packing preserve source revision and never call a provider", async () => {
    const h = harness({ empty: true });
    for (const [body, revision, packed] of [
      [itemInput(0), 1, false],
      [itemInput(1, "line-original-2"), 2, false],
      [packedInput(2), 3, true],
      [itemInput(3, "line-original-1", false), 4, false],
      [itemInput(4, "line-original-1", false), 4, false],
    ] as const) {
      const response = await h.handle(body);
      const result = await response.json();
      expect(response.status).toBe(200);
      expect(result.revision).toBe(7);
      expect(result.platformState).toBe("accepted");
      expect(result.preparation.revision).toBe(revision);
      expect(result.preparation.packed_at !== null).toBe(packed);
      expect(result.preparation.ready_signal).toBeNull();
    }
    expect(h.calls.every((call) => call.host.endsWith("supabase.co"))).toBe(true);
    expect(h.claims()).toBe(0);
  });

  test("requires exact origin, verified staff, MFA, current scope and SQL permission", async () => {
    for (const req of [
      request(readyInput, { origin: "https://other.invalid" }),
      request(readyInput, { site: "cross-site" }),
      request(readyInput, { token: "short" }),
    ]) {
      const h = harness();
      expect((await h.handle(readyInput, h.configuration, req)).status).toBeGreaterThanOrEqual(400);
      expect(h.calls).toHaveLength(0);
    }
    for (const options of [{ verified: false }, { forbiddenAt: "inspect" }]) {
      const h = harness(options);
      const response = await h.handle();
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(await response.text()).not.toContain("private");
      expect(h.claims()).toBe(0);
      expect(h.calls.every((call) => call.host.endsWith("supabase.co"))).toBe(true);
    }
    const jwt = [
      Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
      Buffer.from(
        JSON.stringify({ sub: id(7), exp: 2_000_000_000, iat: now / 1000, aal: "aal1" }),
      ).toString("base64url"),
      Buffer.alloc(32, 1).toString("base64url"),
    ].join(".");
    const mfa = harness({ mfa: true });
    expect(
      (await mfa.handle(readyInput, mfa.configuration, request(readyInput, { token: jwt }))).status,
    ).toBe(403);
    expect(mfa.calls.every((call) => call.path === "/auth/v1/user")).toBe(true);
    for (const body of [
      { ...readyInput, tenantId: id(99) },
      { ...readyInput, locationId: id(99) },
    ]) {
      const h = harness();
      expect((await h.handle(body)).status).toBe(403);
      expect(h.calls.every((call) => call.path === "/auth/v1/user")).toBe(true);
    }
    const method = harness();
    expect(
      (
        await method.handle(
          readyInput,
          method.configuration,
          request(readyInput, { method: "GET" }),
        )
      ).status,
    ).toBe(405);
    expect(method.calls).toHaveLength(0);
  });

  test("strict inputs cannot provide identities, timestamps, payment, source status or arbitrary action payloads", async () => {
    for (const body of [
      { ...readyInput, actorId: id(7) },
      { ...readyInput, externalOrderId: "gb:" + id(6) },
      { ...readyInput, occurredAt: at },
      { ...readyInput, paid: true },
      { ...readyInput, status: "ready" },
      { ...readyInput, expectedRevision: 0 },
      { ...readyInput, expectedPreparationRevision: -1 },
      { ...readyInput, action: "accept" },
      { ...readyInput, action: "handover" },
      { ...itemInput(0), ready: "true" },
      { ...packedInput(0), externalLineId: "line-original-1" },
    ]) {
      const h = harness();
      expect((await h.handle(body)).status).toBe(400);
      expect(h.calls.every((call) => call.path === "/auth/v1/user")).toBe(true);
    }
    const h = harness();
    const oversized = new Request("https://mealdeck.co.uk/api/ops/marketplace/preparation", {
      method: "POST",
      headers: {
        Origin: "https://mealdeck.co.uk",
        Authorization: "Bearer " + staffToken,
        "Content-Type": "application/json",
        "Content-Length": "0",
      },
      body: " ".repeat(2049),
    });
    expect((await h.handle(readyInput, h.configuration, oversized)).status).toBe(413);
    expect(h.calls.every((call) => call.path === "/auth/v1/user")).toBe(true);
  });

  test("local writes require runtime preparation approval and the exact commissioned native intake mapping", async () => {
    for (const [key, value] of [
      ["MEALDECK_MARKETPLACE_PREPARATION_ENABLED", "false"],
      ["MEALDECK_MARKETPLACE_PREPARATION_APPROVAL", "unconfigured"],
      ["MEALDECK_MARKETPLACE_PROVIDERS_ENABLED", "false"],
      ["MEALDECK_MARKETPLACE_PROVIDERS_APPROVAL", "unconfigured"],
      ["MEALDECK_MARKETPLACE_CONNECTIONS", "[]"],
      ["MEALDECK_MARKETPLACE_PREPARATION_FIXTURE_WEBHOOK_SECRET", "short"],
    ]) {
      const h = harness({ empty: true });
      expect((await h.handle(itemInput(0), { ...h.configuration, [key!]: value })).status).toBe(
        503,
      );
      expect(
        h.calls.filter((call) => call.body.p_action).map((call) => call.body.p_action),
      ).toEqual(["inspect"]);
    }
    for (const replacement of [
      '"enabled":false',
      '"approval":"unconfigured"',
      '"externalStoreId":"wrong-store"',
    ]) {
      const h = harness({ empty: true });
      const match = replacement.startsWith('"enabled"')
        ? /"enabled":true/
        : replacement.startsWith('"approval"')
          ? /"approval":"signed-off"/
          : /"externalStoreId":"[^"]+"/;
      h.configuration.MEALDECK_MARKETPLACE_CONNECTIONS =
        h.configuration.MEALDECK_MARKETPLACE_CONNECTIONS!.replace(match, replacement);
      expect((await h.handle(itemInput(0))).status).toBe(503);
      expect(h.claims()).toBe(0);
    }
  });

  test("revision changes, frozen/held source eligibility and incomplete packing block mutations", async () => {
    for (const options of [
      { state: "cancelled" as const },
      { state: "new" as const },
      { canUpdate: false },
      { empty: true },
    ]) {
      const h = harness(options);
      expect(
        (
          await h.handle(
            options.empty ? { ...readyInput, expectedPreparationRevision: 0 } : readyInput,
          )
        ).status,
      ).toBe(409);
      expect(h.calls.every((call) => call.host.endsWith("supabase.co"))).toBe(true);
      expect(h.claims()).toBe(0);
    }
    for (const body of [
      { ...readyInput, expectedRevision: 6 },
      { ...readyInput, expectedPreparationRevision: 2 },
      itemInput(3, "other-line"),
    ]) {
      const h = harness();
      expect((await h.handle(body)).status).toBe(409);
      expect(h.calls.every((call) => call.host.endsWith("supabase.co"))).toBe(true);
    }
    const incomplete = harness({ empty: true });
    expect((await incomplete.handle(packedInput(0))).status).toBe(409);
  });

  test("ready has its own runtime and registration gates and never guesses Uber or Just Eat commands", async () => {
    for (const [key, value] of [
      ["MEALDECK_MARKETPLACE_READY_ENABLED", "false"],
      ["MEALDECK_MARKETPLACE_READY_APPROVAL", "unconfigured"],
      ["MEALDECK_MARKETPLACE_ACTIONS_APPROVAL", "unconfigured"],
      ["MEALDECK_MARKETPLACE_ACTION_CONNECTIONS", "[]"],
    ]) {
      const h = harness();
      expect((await h.handle(readyInput, { ...h.configuration, [key!]: value })).status).toBe(503);
      expect(h.calls.every((call) => call.host.endsWith("supabase.co"))).toBe(true);
    }
    for (const platform of ["uber_eats", "just_eat"] as const) {
      const h = harness({ platform });
      expect((await h.handle()).status).toBe(503);
      expect(h.claims()).toBe(0);
      expect(h.calls.every((call) => call.host.endsWith("supabase.co"))).toBe(true);
    }
    const separate = harness();
    separate.configuration.MEALDECK_MARKETPLACE_ACTIONS_ENABLED = "false";
    separate.configuration.MEALDECK_MARKETPLACE_ACTION_CONNECTIONS =
      separate.configuration.MEALDECK_MARKETPLACE_ACTION_CONNECTIONS!.replace(
        '"enabled":true',
        '"enabled":false',
      );
    expect((await separate.handle()).status).toBe(200);
    expect(separate.posts()).toBe(1);
  });

  test("OAuth precedes one durable claim, HTTP 200 is recorded, and final inspect supplies the safe result", async () => {
    const h = harness();
    const response = await h.handle(),
      body = await response.json();
    expect(response.status).toBe(200);
    expect(marketplacePreparationResultSchema.safeParse(body).success).toBe(true);
    expect(body.platformState).toBe("accepted");
    expect(body.revision).toBe(7);
    expect(body.preparation.revision).toBe(5);
    expect(body.preparation.ready_signal.status).toBe("acknowledged");
    expect(body.preparation.can_update).toBe(false);
    expect(h.claims()).toBe(1);
    expect(h.posts()).toBe(1);
    expect(h.calls.filter((call) => call.body.p_action).map((call) => call.body.p_action)).toEqual([
      "inspect",
      "claim_ready",
      "inspect",
    ]);
    expect(response.headers.get("Cache-Control")).toBe("no-store, private");
    for (const secret of [
      staffToken,
      providerToken,
      "externalOrderId",
      "externalStoreId",
      "dispatchToken",
      "occurredAt",
      "sb_secret",
      "staff@example.test",
    ])
      expect(JSON.stringify(body)).not.toContain(secret);
  });

  test("an OAuth failure or current cancellation at claim never reaches the preparation endpoint", async () => {
    const auth = harness({ oauthFailure: true });
    expect((await auth.handle()).status).toBe(503);
    expect(auth.claims()).toBe(0);
    expect(auth.posts()).toBe(0);
    const cancelled = harness({ afterOAuth: () => cancelled.cancel() });
    expect((await cancelled.handle()).status).toBe(409);
    expect(cancelled.claims()).toBe(0);
    expect(cancelled.posts()).toBe(0);
  });

  test("an acknowledged signal never rewrites a cancellation that arrives while sending", async () => {
    const h = harness({ afterProvider: () => h.cancel() });
    const response = await h.handle(),
      body = await response.json();
    expect(response.status).toBe(200);
    expect(body.platformState).toBe("cancelled");
    expect(body.revision).toBe(8);
    expect(body.preparation.ready_signal.status).toBe("acknowledged");
    expect(body.preparation.can_update).toBe(false);
    expect(body.preparation.can_send_ready).toBe(false);
  });

  test("timeouts and non-success transport outcomes stay separate from source state and cannot resend", async () => {
    for (const [options, problem] of [
      [{ providerFailure: true }, "dispatch_uncertain"],
      [{ providerStatus: 204 }, "dispatch_uncertain"],
      [{ providerStatus: 400 }, "provider_rejected"],
    ] as const) {
      const h = harness(options);
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await h.handle(),
          body = await response.json();
        expect(response.status).toBe(200);
        expect(body.platformState).toBe("accepted");
        expect(body.preparation.ready_signal.status).toBe("needs_checking");
        expect(body.preparation.ready_signal.problem).toBe(problem);
      }
      expect(h.posts()).toBe(1);
      expect(h.claims()).toBe(1);
    }
  });

  test("existing ready history is readable after new-action gates and provider configuration are withdrawn", async () => {
    const h = harness();
    expect((await h.handle()).status).toBe(200);
    const before = h.calls.length;
    const disabled = {
      ...h.configuration,
      MEALDECK_MARKETPLACE_PREPARATION_ENABLED: "false",
      MEALDECK_MARKETPLACE_PREPARATION_APPROVAL: "unconfigured",
      MEALDECK_MARKETPLACE_READY_ENABLED: "false",
      MEALDECK_MARKETPLACE_READY_APPROVAL: "unconfigured",
      MEALDECK_MARKETPLACE_ACTION_CONNECTIONS: "[]",
      MEALDECK_MARKETPLACE_PROVIDERS_ENABLED: "false",
    };
    expect((await h.handle(readyInput, disabled)).status).toBe(200);
    expect(h.calls.slice(before).map((call) => call.path)).toEqual([
      "/auth/v1/user",
      "/rest/v1/rpc/mealdeck_marketplace_preparation_begin",
    ]);
    expect(h.posts()).toBe(1);
  });

  test("a lost claim reply or result persistence never reissues the execution token", async () => {
    for (const options of [{ claimReplyFailure: true }, { resultFailure: true }]) {
      const h = harness(options);
      const response = await h.handle();
      expect(response.status).toBe(503);
      expect((await response.json()).error).toBe("marketplace_ready_uncertain");
      expect((await h.handle()).status).toBe(200);
      expect(h.claims()).toBe(1);
      expect(h.posts()).toBe(options.resultFailure ? 1 : 0);
      expect(h.preparation().ready_signal?.status).toBe("sending");
    }
  });

  test("malformed, stale, future, partial or mismatched private contexts cannot dispatch", async () => {
    const changes: ((value: Context) => unknown)[] = [
      (value) => ({ ...value, tenantId: id(99) }),
      (value) => ({ ...value, orderId: id(99) }),
      (value) => ({ ...value, serverTime: new Date(now - 30_000).toISOString() }),
      (value) => ({ ...value, serverTime: new Date(now + 5_001).toISOString() }),
      (value) => ({ ...value, dispatchToken: id(8) }),
      (value) => ({ ...value, occurredAt: commandAt }),
      (value) => ({ ...value, execute: true }),
      (value) => ({ ...value, customerPhone: "private-customer" }),
      (value) => ({
        ...value,
        preparation: { ...value.preparation, packed_at: new Date(now + 10_000).toISOString() },
      }),
    ];
    for (const change of changes) {
      const h = harness({ context: change });
      expect((await h.handle()).status).toBe(503);
      expect(h.claims()).toBe(0);
      expect(h.calls.every((call) => call.host.endsWith("supabase.co"))).toBe(true);
    }
  });

  test("connector, store, source ID and frozen line IDs stay pinned through the claim", async () => {
    for (const change of [
      (value: Context) => ({ ...value, connectorId: id(99) }),
      (value: Context) => ({ ...value, externalStoreId: "another-store" }),
      (value: Context) => ({ ...value, externalOrderId: "gb:" + id(99) }),
      (value: Context) => ({
        ...value,
        preparation: {
          ...value.preparation,
          item_states: [...value.preparation.item_states].reverse(),
        },
      }),
      (value: Context) => ({ ...value, occurredAt: "2026-11-30T12:00:00.123457Z" }),
    ]) {
      const h = harness({
        context: (value, action) => (action === "claim_ready" ? change(value) : value),
      });
      const response = await h.handle();
      expect(response.status).toBe(503);
      expect((await response.json()).error).toBe("marketplace_ready_uncertain");
      expect(h.claims()).toBe(1);
      expect(h.posts()).toBe(0);
    }
  });

  test("a durable outcome requires a strict fresh matching receipt and an advanced preparation revision", async () => {
    const changes: ((value: Receipt) => unknown)[] = [
      () => null,
      (value) => ({ ...value, recorded: false }),
      (value) => ({ ...value, commandId: id(99) }),
      (value) => ({ ...value, checkedAt: new Date(now - 30_000).toISOString() }),
      (value) => ({ ...value, checkedAt: new Date(now + 5_001).toISOString() }),
      (value) => ({ ...value, preparationRevision: 4 }),
      (value) => ({ ...value, privateDetail: "private-database-info" }),
    ];
    for (const change of changes) {
      const h = harness({ receipt: change });
      const response = await h.handle();
      expect(response.status).toBe(503);
      expect((await response.json()).error).toBe("marketplace_ready_uncertain");
      expect((await h.handle()).status).toBe(200);
      expect(h.posts()).toBe(1);
    }
  });

  test("final inspect cannot regress revisions, lose history or substitute another result", async () => {
    for (const change of [
      (value: Context) => ({ ...value, revision: 6 }),
      (value: Context) => ({ ...value, platformState: "preparing" }),
      (value: Context) => ({ ...value, preparation: { ...value.preparation, revision: 4 } }),
      (value: Context) => ({ ...value, preparation: { ...value.preparation, ready_signal: null } }),
      (value: Context) => ({
        ...value,
        preparation: {
          ...value.preparation,
          ready_signal: { ...value.preparation.ready_signal!, command_id: id(99) },
        },
      }),
      (value: Context) => ({
        ...value,
        preparation: {
          ...value.preparation,
          ready_signal: {
            ...value.preparation.ready_signal!,
            status: "needs_checking",
            acknowledged_at: null,
            problem: "dispatch_uncertain",
          },
        },
      }),
    ]) {
      const h = harness({
        context: (value, action, count) =>
          action === "inspect" && count > 1 ? change(value) : value,
      });
      expect((await h.handle()).status).toBe(503);
      expect(h.posts()).toBe(1);
    }
  });

  test("the environment is snapshotted before Auth awaits and concurrent requests get one mutation", async () => {
    const h = harness({
      afterAuth: () => {
        h.configuration.MEALDECK_TENANT_ID = id(99);
        h.configuration.MEALDECK_MARKETPLACE_PREPARATION_FIXTURE_CLIENT_SECRET = "changed-secret";
        h.configuration.MEALDECK_MARKETPLACE_READY_ENABLED = "false";
      },
    });
    expect((await h.handle()).status).toBe(200);
    expect(h.posts()).toBe(1);
    const racing = harness();
    const responses = await Promise.all([racing.handle(), racing.handle()]);
    expect(responses.every((response) => response.status === 200)).toBe(true);
    expect(racing.claims()).toBe(1);
    expect(racing.posts()).toBe(1);
  });
});
