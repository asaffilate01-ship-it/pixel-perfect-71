import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";
import {
  handleMarketplaceDriverStatusRequest,
  MARKETPLACE_DRIVER_STATUS_MAX_BYTES,
} from "../src/lib/mealdeck-marketplace-driver-status.server";
import type { MealDeckRuntimeEnv } from "../src/lib/mealdeck-runtime-config";

const uid = (value: number) => "59000000-0000-4000-8000-" + String(value).padStart(12, "0");
const now = Date.parse("2026-11-29T18:00:00.000Z");
const checkedAt = new Date(now).toISOString();
const happenedAt = "2026-11-29T17:59:58.371917Z";
const key = "offline-private-jet-driver-status-key";
const prefix = "MEALDECK_MARKETPLACE_DRIVER_FIXTURE";
const registration = {
  connectorId: uid(3),
  platform: "just_eat",
  externalStoreId: "private-original-store-id",
  credentialPrefix: prefix,
  enabled: true,
  approval: "signed-off",
  environment: "production",
};
const settings = (): MealDeckRuntimeEnv => ({
  MEALDECK_SUPABASE_URL: "https://driverstatusfixture.supabase.co",
  MEALDECK_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_driver_status_fixture_public",
  MEALDECK_CHECKOUT_SERVER_KEY: "sb_secret_driver_status_fixture_private",
  MEALDECK_TENANT_ID: uid(1),
  MEALDECK_LUTON_LOCATION_ID: uid(2),
  MEALDECK_MARKETPLACE_PROVIDERS_ENABLED: "true",
  MEALDECK_MARKETPLACE_PROVIDERS_APPROVAL: "signed-off",
  MEALDECK_MARKETPLACE_CONNECTIONS: JSON.stringify([registration]),
  MEALDECK_JUST_EAT_DRIVER_STATUS_ENABLED: "true",
  MEALDECK_JUST_EAT_DRIVER_STATUS_APPROVAL: "signed-off",
  [prefix + "_AUTHORIZATION_KEY"]: key,
});
const payload = (code = "driverAtRestaurant") => ({
  orderID: uid(4),
  driverStatus: { code },
  happenedAt,
});
const receipt = (patch: Record<string, unknown> = {}) => ({
  received: true,
  duplicate: false,
  checkedAt,
  ...patch,
});
function request(
  value: unknown = payload(),
  options: { headers?: Record<string, string>; raw?: string; method?: string } = {},
) {
  const method = options.method ?? "POST";
  return new Request("https://mealdeck.co.uk/api/marketplace/" + uid(3) + "/driver-status", {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: key,
      ...options.headers,
    },
    ...(method !== "GET" ? { body: options.raw ?? JSON.stringify(value) } : {}),
  });
}
function harness(
  value: unknown = receipt(),
  options: { status?: number; onCall?: () => void; fail?: boolean } = {},
) {
  const calls: {
    host: string;
    path: string;
    args: Record<string, unknown>;
    headers: Headers;
    signal: AbortSignal | null | undefined;
  }[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    calls.push({
      host: url.hostname,
      path: url.pathname,
      args: JSON.parse(String(init?.body)),
      headers: new Headers(init?.headers),
      signal: init?.signal,
    });
    options.onCall?.();
    if (
      url.hostname !== "driverstatusfixture.supabase.co" ||
      url.pathname !== "/rest/v1/rpc/mealdeck_marketplace_receive_courier_status"
    )
      throw new Error("Unexpected network destination in offline fixture");
    if (options.fail) throw new Error("private-provider-network-failure");
    return Response.json(value, { status: options.status ?? 200 });
  }) as typeof fetch;
  return { calls, fetcher };
}
const handle = (
  req: Request,
  env: MealDeckRuntimeEnv,
  fetcher: typeof fetch,
  connector = uid(3),
  clock: () => number = () => now,
) => handleMarketplaceDriverStatusRequest(req, env, connector, fetcher, clock);

describe("Just Eat marketplace driver-status admission", () => {
  test("accepts the four published codes as separate evidence and echoes the documented payload", async () => {
    for (const code of [
      "driverArrivingAtRestaurant",
      "driverAtRestaurant",
      "onItsWay",
      "delivered",
    ]) {
      const value = payload(code);
      const h = harness();
      const response = await handle(request(value), settings(), h.fetcher);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(value);
      expect(response.headers.get("Cache-Control")).toContain("no-store");
      expect(response.headers.get("Vary")).toContain("Authorization");
      expect(h.calls).toHaveLength(1);
      expect(h.calls[0]!.args).toEqual({
        p_tenant: uid(1),
        p_location: uid(2),
        p_connector: uid(3),
        p_event: {
          externalStoreId: registration.externalStoreId,
          externalOrderId: value.orderID,
          status: code,
          happenedAt,
          bodySha256: createHash("sha256").update(JSON.stringify(value)).digest("hex"),
        },
      });
      expect(h.calls[0]!.headers.get("apikey")).toBe(settings().MEALDECK_CHECKOUT_SERVER_KEY!);
      expect(h.calls[0]!.headers.get("Authorization")).not.toBe(key);
      expect(h.calls[0]!.signal).toBeInstanceOf(AbortSignal);
      expect(JSON.stringify(h.calls[0]!.args)).not.toContain(key);
      expect(JSON.stringify(h.calls[0]!.args)).not.toContain("eventId");
      expect(h.calls[0]!.args).not.toHaveProperty("p_order_state");
    }
  });

  test("both new runtime switches and the existing exact native registration are required", async () => {
    const env = settings();
    const h = harness();
    for (const change of [
      { MEALDECK_JUST_EAT_DRIVER_STATUS_ENABLED: undefined },
      { MEALDECK_JUST_EAT_DRIVER_STATUS_ENABLED: "false" },
      { MEALDECK_JUST_EAT_DRIVER_STATUS_APPROVAL: "" },
      { MEALDECK_MARKETPLACE_PROVIDERS_ENABLED: "false" },
      { MEALDECK_MARKETPLACE_PROVIDERS_APPROVAL: "" },
      { MEALDECK_MARKETPLACE_CONNECTIONS: "private-malformed-mapping" },
      { MEALDECK_MARKETPLACE_CONNECTIONS: JSON.stringify([registration, registration]) },
      {
        MEALDECK_MARKETPLACE_CONNECTIONS: JSON.stringify([{ ...registration, enabled: false }]),
      },
      {
        MEALDECK_MARKETPLACE_CONNECTIONS: JSON.stringify([
          { ...registration, approval: "unconfigured" },
        ]),
      },
      { [prefix + "_AUTHORIZATION_KEY"]: "short" },
      { MEALDECK_CHECKOUT_SERVER_KEY: "" },
      { MEALDECK_TENANT_ID: "invalid" },
    ]) {
      const response = await handle(request(), { ...env, ...change }, h.fetcher);
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain("private-");
    }
    expect(h.calls).toHaveLength(0);
  });

  test("a missing or non-JET connector cannot enter the driver ledger", async () => {
    const h = harness();
    expect((await handle(request(), settings(), h.fetcher, uid(99))).status).toBe(404);
    expect(
      (
        await handle(
          request(),
          {
            ...settings(),
            MEALDECK_MARKETPLACE_CONNECTIONS: JSON.stringify([
              { ...registration, platform: "deliveroo" },
            ]),
          },
          h.fetcher,
        )
      ).status,
    ).toBe(404);
    expect(h.calls).toHaveLength(0);
  });

  test("authenticates the exact configured key before reading or parsing JSON", async () => {
    const h = harness();
    for (const authorization of ["", "wrong-key", "Bearer " + key, key + "x", "x".repeat(4097)]) {
      const req = request(null, { raw: "not-json", headers: { Authorization: authorization } });
      const response = await handle(req, settings(), h.fetcher);
      expect(response.status).toBe(401);
      expect(req.bodyUsed).toBe(false);
      expect(await response.text()).not.toContain(authorization || "not-json");
    }
    expect(h.calls).toHaveLength(0);
  });

  test("browser sessions and non-POST requests are rejected without database access", async () => {
    const h = harness();
    for (const headers of [
      { Origin: "https://mealdeck.co.uk" },
      { Cookie: "staff=private-cookie" },
      { "Sec-Fetch-Site": "same-origin" },
    ]) {
      const req = request(payload(), { headers });
      expect((await handle(req, settings(), h.fetcher)).status).toBe(403);
      expect(req.bodyUsed).toBe(false);
    }
    const response = await handle(request(null, { method: "GET" }), settings(), h.fetcher);
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("POST");
    expect(h.calls).toHaveLength(0);
  });

  test("documented callback errors contain only a fixed safe message", async () => {
    for (const [req, fixture, status, message] of [
      [request(null), harness(), 400, "invalid_driver_status"],
      [
        request(payload(), { headers: { Authorization: "wrong-key" } }),
        harness(),
        401,
        "driver_status_not_authorised",
      ],
      [
        request(payload(), { headers: { Origin: "https://mealdeck.co.uk" } }),
        harness(),
        403,
        "driver_status_not_authorised",
      ],
      [
        request(),
        harness({ code: "42501", message: "private-database-reason" }, { status: 403 }),
        500,
        "driver_status_storage_unavailable",
      ],
    ] as const) {
      const response = await handle(req, settings(), fixture.fetcher);
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ message });
    }
  });

  test("does not require the order-only HMAC header for the documented configured-key callback", async () => {
    const h = harness();
    const response = await handle(
      request(),
      { ...settings(), [prefix + "_HMAC_SECRET"]: "offline-valid-order-only-hmac-secret" },
      h.fetcher,
    );
    expect(response.status).toBe(200);
    expect(h.calls).toHaveLength(1);
  });

  test("unknown fields, other products and malformed identifiers never enter the ledger", async () => {
    const h = harness();
    for (const value of [
      null,
      [],
      {},
      { ...payload(), orderID: "" },
      { ...payload(), orderID: " " + uid(4) },
      { ...payload(), orderID: "a".repeat(201) },
      { ...payload(), orderID: "hidden\u200bidentifier" },
      { ...payload(), orderID: "bad\nidentifier" },
      { ...payload(), orderID: 123456 },
      { ...payload(), orderId: uid(9) },
      { ...payload(), third_party_order_reference: "22721763" },
      { ...payload(), posLocationId: "private-other-store" },
      { ...payload(), customerPhone: "private-phone" },
      { ...payload(), driverStatus: { code: "driverAtRestaurant", name: "private-name" } },
      payload("DriverAtRestaurant"),
      payload("DriverAssigned"),
      payload("ARRIVED_TO_COLLECT"),
      payload("accepted"),
      payload("cancelled"),
      { OrderId: uid(4), Event: "DriverAtRestaurant", TimeStamp: happenedAt },
      { type: "COURIERJOBSTATUS", data: { orderId: uid(4), status: "DELIVERED" } },
    ]) {
      const response = await handle(request(value), settings(), h.fetcher);
      expect(response.status).toBe(400);
      expect(await response.text()).not.toContain("private-");
    }
    for (const raw of ["", "{", '"string"'])
      expect((await handle(request(null, { raw }), settings(), h.fetcher)).status).toBe(400);
    expect(h.calls).toHaveLength(0);
  });

  test("preserves original identifiers without converting them into customer references or local IDs", async () => {
    const h = harness();
    const value = { ...payload(), orderID: "00025doahk2txeo9ttd0ma" };
    const response = await handle(request(value), settings(), h.fetcher);
    expect(response.status).toBe(200);
    expect((h.calls[0]!.args.p_event as Record<string, unknown>).externalOrderId).toBe(
      value.orderID,
    );
    expect(await response.json()).toEqual(value);
  });

  test("enforces the bounded UTC event window without truncating fractional seconds", async () => {
    const h = harness();
    for (const eventTime of [
      happenedAt,
      "2026-11-29T17:59:58.371917+00:00",
      new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString(),
      new Date(now + 5 * 60 * 1000).toISOString(),
    ]) {
      const response = await handle(
        request({ ...payload(), happenedAt: eventTime }),
        settings(),
        h.fetcher,
      );
      expect(response.status).toBe(200);
      expect((await response.json()).happenedAt).toBe(eventTime);
      expect((h.calls.at(-1)!.args.p_event as Record<string, unknown>).happenedAt).toBe(eventTime);
    }
    const before = h.calls.length;
    for (const eventTime of [
      "invalid",
      "2026-02-30T12:00:00Z",
      "2026-11-29T17:59:58",
      "2026-11-29T17:59:58-00:00",
      "2026-11-29T18:59:58+01:00",
      new Date(now - 30 * 24 * 60 * 60 * 1000 - 1).toISOString(),
      new Date(now + 5 * 60 * 1000 + 1).toISOString(),
    ])
      expect(
        (await handle(request({ ...payload(), happenedAt: eventTime }), settings(), h.fetcher))
          .status,
      ).toBe(400);
    expect((await handle(request(), settings(), h.fetcher, uid(3), () => NaN)).status).toBe(400);
    expect(h.calls).toHaveLength(before);
  });

  test("enforces actual body size and JSON encoding even when content length understates it", async () => {
    const h = harness();
    for (const headers of [{ "Content-Type": "text/plain" }, { "Content-Encoding": "gzip" }])
      expect((await handle(request(payload(), { headers }), settings(), h.fetcher)).status).toBe(
        415,
      );
    for (const declared of [String(MARKETPLACE_DRIVER_STATUS_MAX_BYTES + 1), "invalid", "-1"])
      expect(
        (
          await handle(
            request(payload(), { headers: { "Content-Length": declared } }),
            settings(),
            h.fetcher,
          )
        ).status,
      ).toBe(413);
    const tooLarge = request(null, {
      raw: " ".repeat(MARKETPLACE_DRIVER_STATUS_MAX_BYTES + 1),
      headers: { "Content-Length": "1" },
    });
    expect((await handle(tooLarge, settings(), h.fetcher)).status).toBe(413);
    const malformedUtf8 = new Request("https://mealdeck.co.uk/callback", {
      method: "POST",
      headers: { Authorization: key, "Content-Type": "application/json" },
      body: new Uint8Array([0xc3, 0x28]),
    });
    expect((await handle(malformedUtf8, settings(), h.fetcher)).status).toBe(400);
    expect(h.calls).toHaveLength(0);
  });

  test("never acknowledges before durable storage, even if the provider is waiting", async () => {
    let finish: (() => void) | undefined;
    const stored = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const h = harness();
    const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
      await stored;
      return h.fetcher(input, init);
    }) as typeof fetch;
    let returned = false;
    const pending = handle(request(), settings(), fetcher).then((response) => {
      returned = true;
      return response;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(returned).toBe(false);
    finish!();
    expect((await pending).status).toBe(200);
  });

  test("semantic duplicate receipts have the same public echo and no synthesized event identifier", async () => {
    const first = harness(receipt());
    const replay = harness(receipt({ duplicate: true }));
    const value = payload();
    const initial = await handle(request(value), settings(), first.fetcher);
    const duplicate = await handle(
      request(value, { raw: JSON.stringify(value, null, 2) }),
      settings(),
      replay.fetcher,
    );
    expect(initial.status).toBe(200);
    expect(duplicate.status).toBe(200);
    expect(await initial.json()).toEqual(value);
    expect(await duplicate.json()).toEqual(value);
    const a = first.calls[0]!.args.p_event as Record<string, unknown>;
    const b = replay.calls[0]!.args.p_event as Record<string, unknown>;
    expect(a.bodySha256).not.toBe(b.bodySha256);
    expect({ ...a, bodySha256: undefined }).toEqual({ ...b, bodySha256: undefined });
    expect(Object.keys(a).sort()).toEqual([
      "bodySha256",
      "externalOrderId",
      "externalStoreId",
      "happenedAt",
      "status",
    ]);
  });

  test("failed, malformed, stale and future storage receipts produce retryable private errors", async () => {
    for (const h of [
      harness({ code: "42501", message: "private-database-reason" }, { status: 403 }),
      harness(receipt(), { fail: true }),
      harness(null),
      harness(receipt({ received: false })),
      harness(receipt({ duplicate: "true" })),
      harness(receipt({ privateProviderSecret: key })),
      harness({ received: true, duplicate: false }),
      harness(receipt({ checkedAt: new Date(now - 60_000).toISOString() })),
      harness(receipt({ checkedAt: new Date(now + 5_001).toISOString() })),
    ]) {
      const response = await handle(request(), settings(), h.fetcher);
      expect(response.status).toBe(500);
      expect(response.headers.get("Cache-Control")).toContain("no-store");
      const text = await response.text();
      expect(text).not.toContain("private-");
      expect(text).not.toContain(uid(4));
      expect(text).not.toContain(key);
      expect(h.calls).toHaveLength(1);
    }
  });

  test("freezes scope and provider credentials before asynchronous body processing", async () => {
    const env = settings();
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start(value) {
        controller = value;
      },
    });
    const req = new Request("https://mealdeck.co.uk/callback", {
      method: "POST",
      headers: { Authorization: key, "Content-Type": "application/json" },
      body: stream,
      duplex: "half",
    } as RequestInit);
    const h = harness();
    const pending = handle(req, env, h.fetcher);
    env.MEALDECK_TENANT_ID = uid(99);
    env.MEALDECK_LUTON_LOCATION_ID = uid(98);
    env.MEALDECK_MARKETPLACE_CONNECTIONS = "changed-private-mapping";
    env[prefix + "_AUTHORIZATION_KEY"] = "changed-private-auth-key";
    controller!.enqueue(new TextEncoder().encode(JSON.stringify(payload())));
    controller!.close();
    expect((await pending).status).toBe(200);
    expect(h.calls[0]!.args.p_tenant).toBe(uid(1));
    expect(h.calls[0]!.args.p_location).toBe(uid(2));
    expect((h.calls[0]!.args.p_event as Record<string, unknown>).externalStoreId).toBe(
      registration.externalStoreId,
    );
  });

  test("cancels a stalled body without contacting the database", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true;
      },
    });
    const req = new Request("https://mealdeck.co.uk/callback", {
      method: "POST",
      headers: { Authorization: key, "Content-Type": "application/json" },
      body: stream,
      duplex: "half",
    } as RequestInit);
    const h = harness();
    const response = await handle(req, settings(), h.fetcher);
    expect(response.status).toBe(408);
    expect(cancelled).toBe(true);
    expect(h.calls).toHaveLength(0);
  }, 10_000);
});
