import { describe, expect, test } from "bun:test";
import {
  marketplaceHistoryDetailSchema,
  marketplaceHistoryInputSchema,
  marketplaceHistoryListSchema,
  marketplaceHistoryMatchesRequest,
  type MarketplaceHistoryDetail,
  type MarketplaceHistoryInput,
  type MarketplaceHistoryList,
  type MarketplaceHistoryResult,
} from "../src/lib/mealdeck-marketplace-history";
import { handleMarketplaceHistoryRequest } from "../src/lib/mealdeck-marketplace-history.server";

const id = (number: number) => "10000000-0000-4000-8000-" + String(number).padStart(12, "0");
const now = Date.parse("2026-11-29T20:00:00.123Z");
const checkedAt = "2026-11-29T20:00:00.123456Z";
const receivedAt = "2026-11-25T12:00:00.123456Z";
const scope = { tenantId: id(1), locationId: id(2) };
const input: MarketplaceHistoryInput = {
  ...scope,
  action: "list",
  platform: "all",
  view: "needs_checking",
  reference: null,
  cursor: null,
};
const detailInput: MarketplaceHistoryInput = { ...scope, action: "detail", orderId: id(20) };
const summary = (number = 20) => ({
  orderId: id(number),
  platform: "deliveroo" as const,
  displayReference: "00A-7",
  stationName: "Shared kitchen",
  brandName: "Tavo",
  platformState: "cancelled" as const,
  fulfilment: "platform_delivery" as const,
  placedAt: "2026-11-25T11:55:00Z",
  receivedAt,
  totalPence: 1200,
  revision: 9,
  preparationRevision: 5,
  acceptanceStatus: "confirmed" as const,
  readySignalStatus: "needs_checking" as const,
  reviewReasons: ["ready_unconfirmed" as const],
});
const listing = (): MarketplaceHistoryList => ({
  version: 1,
  readOnly: true,
  action: "list",
  ...scope,
  checkedAt,
  platform: "all",
  view: "needs_checking",
  reference: null,
  pageSize: 25,
  rows: [summary()],
  hasMore: false,
  nextCursor: null,
});
const detail = (): MarketplaceHistoryDetail => ({
  version: 1,
  action: "detail",
  readOnly: true,
  ...scope,
  checkedAt,
  reviewReasons: ["ready_unconfirmed"],
  order: {
    order_id: id(20),
    connector_id: id(30),
    station_id: id(31),
    station_name: "Shared kitchen",
    brand_id: id(32),
    brand_name: "Tavo",
    fulfilment: "platform_delivery",
    marketplace: {
      platform: "deliveroo",
      display_reference: "00A-7",
      platform_state: "cancelled",
      confirmed_at: "2026-11-25T12:20:00Z",
      sync_state: "unconfigured",
      pending_action: null,
      capabilities: { accept: false, preparing: false, ready: false, handover: false },
    },
    payment_responsibility: "platform",
    payment_status: "provider_prepaid",
    kitchen_eligible: false,
    preparation_requires_confirmation: false,
    not_before: null,
    currency: "GBP",
    total_pence: 1200,
    placed_at: "2026-11-25T11:55:00Z",
    received_at: receivedAt,
    hold_reason: null,
    revision: 9,
    items: [
      {
        externalLineId: "original-line-1",
        name: "Wings <do not interpret>",
        quantity: 2,
        unitPricePence: 600,
        modifiers: [
          { name: "KOREAN BBQ", quantity: 2 },
          { name: "Included rice", quantity: 2 },
        ],
        notes: "Keep both portions separate",
      },
    ],
    notes: "Original note only",
    courier_evidence: null,
    native_actions: {
      can_accept: false,
      can_refresh: false,
      refresh_mode: "unsupported",
      acceptance: {
        command_id: id(33),
        status: "confirmed",
        requested_at: receivedAt,
        confirmed_at: "2026-11-25T12:01:00Z",
        last_checked_at: "2026-11-25T12:01:00Z",
        problem: null,
      },
    },
    preparation: {
      revision: 5,
      item_states: [{ external_line_id: "original-line-1", ready_at: "2026-11-25T12:10:00Z" }],
      packed_at: "2026-11-25T12:11:00Z",
      can_update: false,
      can_send_ready: false,
      ready_signal: {
        command_id: id(34),
        status: "needs_checking",
        requested_at: "2026-11-25T12:12:00.123456Z",
        acknowledged_at: null,
        problem: "dispatch_uncertain",
      },
    },
  },
});

describe("saved marketplace history contract", () => {
  test("retains old cancelled food and saved commands without granting an action", () => {
    const value = detail();
    expect(marketplaceHistoryDetailSchema.parse(value)).toEqual(value);
    expect(marketplaceHistoryListSchema.parse(listing())).toEqual(listing());
    expect(marketplaceHistoryMatchesRequest(detailInput, value, now)).toBe(true);
    expect(value.order.items[0]!.modifiers).toHaveLength(2);
    expect(value.order.preparation!.ready_signal!.requested_at).toEndWith(".123456Z");
  });
  test("rejects arbitrary scope/actor/command parameters and invalid reference/cursor input", () => {
    for (const body of [
      { ...input, actor: id(99) },
      { ...input, action: "send_ready" },
      { ...input, platform: "unknown" },
      { ...input, reference: "" },
      { ...input, reference: " 00A-7 " },
      { ...input, reference: "a".repeat(81) },
      { ...input, reference: "A\u200b7" },
      { ...input, reference: "A\n7" },
      { ...input, cursor: { receivedAt } },
      { ...input, cursor: { receivedAt: "infinity", orderId: id(20) } },
      { ...input, cursor: { receivedAt: "2026-11-25T12:00:00.1234567Z", orderId: id(20) } },
      { ...detailInput, cursor: null },
      { ...detailInput, platform: "all" },
    ])
      expect(marketplaceHistoryInputSchema.safeParse(body).success).toBe(false);
    expect(marketplaceHistoryInputSchema.safeParse({ ...input, reference: "A%_7" }).success).toBe(
      true,
    );
  });
  test("checks page order at microsecond precision and the exact last-row cursor", () => {
    const page = listing();
    page.rows = Array.from({ length: 25 }, (_, index) => summary(100 - index));
    page.hasMore = true;
    page.nextCursor = { receivedAt, orderId: page.rows.at(-1)!.orderId };
    expect(marketplaceHistoryListSchema.safeParse(page).success).toBe(true);
    const nextInput = { ...input, cursor: page.nextCursor };
    const older = listing();
    older.rows[0]!.receivedAt = "2026-11-25T12:00:00.123455Z";
    expect(marketplaceHistoryMatchesRequest(nextInput, older, now)).toBe(true);
    older.rows[0]!.receivedAt = "2026-11-25T12:00:00.123457Z";
    expect(marketplaceHistoryMatchesRequest(nextInput, older, now)).toBe(false);
    older.rows[0]!.receivedAt = "2026-11-25T13:00:00.123456+01:00";
    expect(marketplaceHistoryMatchesRequest(nextInput, older, now)).toBe(true);
    page.nextCursor.orderId = id(999);
    expect(marketplaceHistoryListSchema.safeParse(page).success).toBe(false);
    page.nextCursor.orderId = page.rows.at(-1)!.orderId;
    page.rows.reverse();
    expect(marketplaceHistoryListSchema.safeParse(page).success).toBe(false);
  });
  test("rejects duplicate rows, missing continuation, oversized pages and inconsistent filtering", () => {
    const cases: unknown[] = [
      { ...listing(), rows: [summary(), summary()] },
      { ...listing(), hasMore: true },
      { ...listing(), nextCursor: { receivedAt, orderId: id(20) } },
      { ...listing(), rows: Array.from({ length: 26 }, (_, n) => summary(100 - n)) },
      { ...listing(), platform: "uber_eats" },
      { ...listing(), reference: "Different" },
      { ...listing(), view: "completed", rows: [{ ...summary(), platformState: "ready" }] },
      { ...listing(), rows: [{ ...summary(), reviewReasons: [] }] },
      {
        ...listing(),
        rows: [
          {
            ...summary(),
            acceptanceStatus: "needs_checking",
            reviewReasons: ["ready_unconfirmed", "acceptance_unconfirmed"],
          },
        ],
      },
      { ...listing(), rows: [{ ...summary(), receivedAt: "invalid" }] },
      { ...listing(), rows: [{ ...summary(), receivedAt: "2026-12-01T00:00:00Z" }] },
    ];
    for (const value of cases)
      expect(marketplaceHistoryListSchema.safeParse(value).success).toBe(false);
  });
  test("binds action, kitchen, exact filters and fresh response time", () => {
    for (const value of [
      { ...listing(), tenantId: id(100) },
      { ...listing(), locationId: id(100) },
      { ...listing(), platform: "deliveroo" as const },
      { ...listing(), view: "all" as const },
      { ...listing(), reference: "00A-7" },
      { ...listing(), checkedAt: new Date(now - 61_000).toISOString() },
      { ...listing(), checkedAt: new Date(now + 10_000).toISOString() },
      detail(),
    ])
      expect(marketplaceHistoryMatchesRequest(input, value, now)).toBe(false);
    expect(marketplaceHistoryMatchesRequest(detailInput, listing(), now)).toBe(false);
    expect(
      marketplaceHistoryMatchesRequest({ ...detailInput, orderId: id(99) }, detail(), now),
    ).toBe(false);
  });
  test("rejects every enabled operational flag, private fields and mismatched saved food", () => {
    const mutations: Array<(value: MarketplaceHistoryDetail) => void> = [
      (v) => {
        v.readOnly = false as true;
      },
      (v) => {
        v.order.kitchen_eligible = true;
      },
      (v) => {
        v.order.marketplace.capabilities.accept = true;
      },
      (v) => {
        v.order.marketplace.capabilities.preparing = true;
      },
      (v) => {
        v.order.marketplace.capabilities.ready = true;
      },
      (v) => {
        v.order.marketplace.capabilities.handover = true;
      },
      (v) => {
        v.order.native_actions!.can_refresh = true;
      },
      (v) => {
        v.order.native_actions!.can_accept = true;
      },
      (v) => {
        v.order.native_actions!.refresh_mode = "signed_events";
      },
      (v) => {
        v.order.preparation!.can_update = true;
      },
      (v) => {
        v.order.preparation!.can_send_ready = true;
      },
      (v) => {
        delete v.order.native_actions;
      },
      (v) => {
        delete v.order.preparation;
      },
      (v) => {
        v.order.preparation!.item_states[0]!.external_line_id = "other-line";
      },
      (v) => {
        v.order.preparation!.ready_signal!.requested_at = "2026-12-01T12:00:00Z";
      },
      (v) => {
        v.reviewReasons = [];
      },
      (v) => {
        Object.assign(v.order, { dispatchToken: "private-token" });
      },
    ];
    for (const mutate of mutations) {
      const value = detail();
      mutate(value);
      expect(marketplaceHistoryDetailSchema.safeParse(value).success).toBe(false);
    }
  });
});

const token = "synthetic-history-staff-token-1234567890";
const request = (body: unknown = input, headers: Record<string, string> = {}, method = "POST") =>
  new Request("https://mealdeck.co.uk/api/ops/marketplace/history", {
    method,
    headers: {
      "Content-Type": "application/json",
      Origin: "https://mealdeck.co.uk",
      Authorization: "Bearer " + token,
      ...headers,
    },
    ...(method === "GET" ? {} : { body: JSON.stringify(body) }),
  });
function harness(
  options: {
    result?: unknown;
    error?: { code: string; message: string };
    auth?: "unverified" | "anonymous" | "invalid" | "mfa";
    afterAuth?: (env: Record<string, string>) => void;
  } = {},
) {
  const env: Record<string, string> = {
    MEALDECK_SUPABASE_URL: "https://marketplacehistoryfixture.supabase.co",
    MEALDECK_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_history_fixture_public",
    MEALDECK_CHECKOUT_SERVER_KEY: "sb_secret_history_fixture_private",
    MEALDECK_TENANT_ID: scope.tenantId,
    MEALDECK_LUTON_LOCATION_ID: scope.locationId,
    MEALDECK_MARKETPLACE_PROVIDERS_ENABLED: "false",
    MEALDECK_MARKETPLACE_ACTIONS_ENABLED: "false",
    MEALDECK_MARKETPLACE_PREPARATION_ENABLED: "false",
    MEALDECK_MARKETPLACE_READY_ENABLED: "false",
  };
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    const parsed = new URL(url instanceof Request ? url.url : String(url));
    expect(parsed.hostname).toBe("marketplacehistoryfixture.supabase.co");
    const body =
      typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    calls.push({ path: parsed.pathname, body });
    if (parsed.pathname === "/auth/v1/user") {
      options.afterAuth?.(env);
      if (options.auth === "invalid")
        return Response.json({ message: "PRIVATE invalid token" }, { status: 401 });
      return Response.json({
        id: id(7),
        email: "staff@example.invalid",
        email_confirmed_at: options.auth === "unverified" ? null : checkedAt,
        is_anonymous: options.auth === "anonymous",
        ...(options.auth === "mfa"
          ? { factors: [{ id: id(8), status: "verified", factor_type: "totp" }] }
          : {}),
      });
    }
    expect(parsed.pathname).toBe("/rest/v1/rpc/mealdeck_marketplace_history");
    expect(body.p_actor).toBe(id(7));
    expect(body.p_tenant).toBe(scope.tenantId);
    expect(body.p_location).toBe(scope.locationId);
    if (options.error) return Response.json(options.error, { status: 400 });
    return Response.json(options.result ?? (body.p_action === "detail" ? detail() : listing()));
  }) as typeof fetch;
  return {
    env,
    calls,
    run: (req = request()) =>
      handleMarketplaceHistoryRequest(req, env, { fetch: fetcher, clock: () => now }),
  };
}

describe("saved marketplace history HTTP boundary", () => {
  test("reads saved list and detail with all provider switches off and no provider requests", async () => {
    for (const body of [input, detailInput]) {
      const h = harness();
      const response = await h.run(request(body));
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store, private");
      expect(response.headers.get("vary")).toBe("Authorization, Cookie");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      const result = (await response.json()) as MarketplaceHistoryResult;
      expect(result.readOnly).toBe(true);
      expect(h.calls.map((call) => call.path)).toEqual([
        "/auth/v1/user",
        "/rest/v1/rpc/mealdeck_marketplace_history",
      ]);
      expect(h.calls[1]!.body).toEqual({
        p_actor: id(7),
        p_tenant: scope.tenantId,
        p_location: scope.locationId,
        p_action: body.action,
        p_platform: body.action === "list" ? body.platform : null,
        p_view: body.action === "list" ? body.view : null,
        p_reference: null,
        p_cursor: null,
        p_order: body.action === "detail" ? body.orderId : null,
      });
    }
  });
  test("fails method/origin/body/scope checks before database access", async () => {
    for (const [req, status] of [
      [request(input, {}, "GET"), 405],
      [request(input, { Origin: "https://other.invalid" }), 403],
      [request(input, { "Sec-Fetch-Site": "cross-site" }), 403],
      [request(input, { "Content-Type": "text/plain" }), 415],
      [request({ ...input, actorId: id(99) }), 400],
      [request({ ...input, cursor: { receivedAt: "2026-12-01T12:00:00Z", orderId: id(20) } }), 400],
      [request({ ...input, tenantId: id(100) }), 403],
      [request({ ...input, locationId: id(100) }), 403],
      [request({ ...input, reference: "x".repeat(4100) }), 413],
    ] as const) {
      const h = harness();
      const response = await h.run(req);
      expect(response.status).toBe(status);
      expect(h.calls).toHaveLength(0);
    }
  });
  test("requires verified nonanonymous staff identity and enrolled MFA", async () => {
    for (const auth of ["unverified", "anonymous", "invalid"] as const) {
      const h = harness({ auth });
      expect((await h.run()).status).toBe(401);
      expect(h.calls.every((call) => call.path === "/auth/v1/user")).toBe(true);
    }
    const jwt = [
      Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
      Buffer.from(
        JSON.stringify({ sub: id(7), exp: Math.floor(Date.now() / 1000) + 3600, aal: "aal1" }),
      ).toString("base64url"),
      "synthetic-signature",
    ].join(".");
    const h = harness({ auth: "mfa" });
    const response = await h.run(request(input, { Authorization: "Bearer " + jwt }));
    expect(response.status).toBe(403);
    expect((await response.json()).message).toContain("before reading saved orders");
    expect(h.calls.every((call) => call.path === "/auth/v1/user")).toBe(true);
    const missing = harness();
    expect((await missing.run(request(input, { Authorization: "" }))).status).toBe(401);
    expect(missing.calls).toHaveLength(0);
  });
  test("reports setup, permission and unavailable detail without exposing private SQL", async () => {
    for (const [code, message, status] of [
      ["42501", "PRIVATE role details", 403],
      ["PGRST202", "PRIVATE missing function", 503],
      ["42883", "PRIVATE undefined function", 503],
      ["P0001", "mealdeck_marketplace_history_order_unavailable", 404],
      ["P0001", "mealdeck_marketplace_history_invalid_request", 400],
      ["XX000", "PRIVATE table and customer info", 503],
    ] as const) {
      const h = harness({ error: { code, message } });
      const response = await h.run();
      expect(response.status).toBe(status);
      expect(await response.text()).not.toContain("PRIVATE");
    }
  });
  test("rejects wrong scope, stale or privileged database projections", async () => {
    const privileged = detail();
    privileged.order.native_actions!.can_refresh = true;
    for (const result of [
      { ...listing(), tenantId: id(100) },
      { ...listing(), view: "all" },
      { ...listing(), checkedAt: new Date(now - 61_000).toISOString() },
      { ...listing(), dispatchToken: "PRIVATE" },
      privileged,
    ]) {
      const h = harness({ result });
      const response = await h.run(request("order" in result ? detailInput : input));
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain("PRIVATE");
    }
  });
  test("pins backend and kitchen configuration before asynchronous Auth", async () => {
    const h = harness({
      afterAuth: (env) => {
        env.MEALDECK_SUPABASE_URL = "https://unrelated.invalid";
        env.MEALDECK_TENANT_ID = id(999);
        env.MEALDECK_LUTON_LOCATION_ID = id(998);
      },
    });
    expect((await h.run()).status).toBe(200);
    expect(h.calls[1]!.body.p_tenant).toBe(scope.tenantId);
  });
});
