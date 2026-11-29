import { createHmac } from "node:crypto";
import { describe, expect, test } from "bun:test";
import {
  handleCourierEventRequest,
  handleCourierRecoveryWorker,
} from "../src/lib/mealdeck-courier-recovery.server";
import type { MealDeckRuntimeEnv } from "../src/lib/mealdeck-runtime-config";

const uid = (value: number) => "22000000-0000-4000-8000-" + String(value).padStart(12, "0");
const now = Date.parse("2026-11-29T16:00:00Z");
const at = new Date(now).toISOString();
const reference = "md_" + uid(4).replaceAll("-", "");
const secret = "fixture_courier_worker_secret_0123456789";
const eventSecret = "fixture_provider_event_secret_0123456789";
type Provider = "uber_direct" | "just_eat_go";
const env = (): MealDeckRuntimeEnv => ({
  MEALDECK_SUPABASE_URL: "https://recoveryfixture.supabase.co",
  MEALDECK_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_recovery_fixture_public",
  MEALDECK_CHECKOUT_SERVER_KEY: "sb_secret_recovery_fixture_private",
  MEALDECK_TENANT_ID: uid(1),
  MEALDECK_LUTON_LOCATION_ID: uid(2),
  MEALDECK_COURIER_RECOVERY_ENABLED: "true",
  MEALDECK_COURIER_RECOVERY_APPROVAL: "signed-off",
  MEALDECK_COURIER_RECOVERY_WORKER_SECRET: secret,
  MEALDECK_COURIER_BOOKING_ENABLED: "false",
  MEALDECK_UBER_DIRECT_APPROVAL: "signed-off",
  MEALDECK_UBER_DIRECT_CUSTOMER_ID: "cus_fixture",
  MEALDECK_UBER_DIRECT_CLIENT_ID: "fixture_client",
  MEALDECK_UBER_DIRECT_CLIENT_SECRET: "fixture_client_secret",
  MEALDECK_UBER_DIRECT_WEBHOOK_SIGNING_KEY: eventSecret,
  MEALDECK_JUST_EAT_GO_APPROVAL: "signed-off",
  MEALDECK_JUST_EAT_GO_COLLECT_POINT_ID: "collect_fixture",
  MEALDECK_JUST_EAT_GO_CLIENT_ID: "fixture_client",
  MEALDECK_JUST_EAT_GO_CLIENT_SECRET: "fixture_client_secret",
  MEALDECK_JUST_EAT_GO_ENVIRONMENT: "production",
  MEALDECK_JUST_EAT_GO_ACCOUNT_CURRENCY: "GBP",
  MEALDECK_JUST_EAT_GO_USER_AGENT: "MealDeck/1.0",
  MEALDECK_JUST_EAT_GO_WEBHOOK_AUTH_TYPE: "TOKEN",
  MEALDECK_JUST_EAT_GO_WEBHOOK_SECRET: eventSecret,
});

function claim(provider: Provider = "uber_direct") {
  return {
    tenantId: uid(1),
    locationId: uid(2),
    provider,
    account: provider === "uber_direct" ? "cus_fixture" : "collect_fixture",
    live: true,
    claims: [
      {
        leaseId: uid(5),
        leaseUntil: new Date(now + 120_000).toISOString(),
        expectedVersion: 2,
        providerBookingIdHint: null as string | null,
        record: {
          attemptId: uid(4),
          orderId: uid(3),
          provider,
          account: provider === "uber_direct" ? "cus_fixture" : "collect_fixture",
          live: true,
          reference,
          quoteId: provider === "uber_direct" ? "dqt_fixture" : "jet_request_fixture",
          amountPence: 500,
          providerBookingId: (provider === "uber_direct" ? "del_fixture" : "jet_order_fixture") as
            string | null,
          version: 2,
        },
      },
    ],
  };
}
type Options = {
  provider?: Provider;
  claim?: unknown;
  noWork?: boolean;
  receiveFail?: boolean;
  duplicate?: boolean;
  claimFail?: boolean;
  finishFail?: boolean;
  finishReceipt?: unknown;
  conflict?: boolean;
  heldByDatabase?: boolean;
  networkFail?: boolean;
  oauthFail?: boolean;
  wrongBinding?: boolean;
  providerStatus?: string;
  returnLeg?: boolean;
  advanceOnOAuth?: number;
};
function harness(options: Options = {}) {
  const provider = options.provider ?? "uber_direct";
  const calls: { host: string; path: string; method: string; body: Record<string, unknown> }[] = [];
  let time = now;
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body =
      typeof init?.body === "string" && headers.get("Content-Type")?.includes("json")
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : {};
    calls.push({ host: url.hostname, path: url.pathname, method, body });
    if (url.hostname === "recoveryfixture.supabase.co") {
      expect(headers.get("Authorization")).toBe("Bearer sb_secret_recovery_fixture_private");
      if (url.pathname.endsWith("mealdeck_courier_event_receive"))
        return options.receiveFail
          ? Response.json({ message: "private SQL details" }, { status: 500 })
          : Response.json({ received: true, duplicate: options.duplicate ?? false });
      if (url.pathname.endsWith("mealdeck_courier_recovery_claim")) {
        if (options.claimFail)
          return Response.json({ message: "private SQL scope" }, { status: 403 });
        const data = options.claim ?? claim(provider);
        if (options.noWork) return Response.json({ ...claim(provider), claims: [] });
        return Response.json(data);
      }
      if (url.pathname.endsWith("mealdeck_courier_recovery_finish"))
        return options.finishFail
          ? Response.json({ message: "private persistence failure" }, { status: 500 })
          : Response.json(
              options.finishReceipt ?? {
                saved: !options.conflict,
                conflict: options.conflict ?? false,
                verified:
                  !options.conflict &&
                  !options.heldByDatabase &&
                  (body.p_result as { outcome?: string } | null)?.outcome === "verified",
              },
            );
      throw new Error("Unexpected database call");
    }
    if (url.pathname.endsWith("/token")) {
      time += options.advanceOnOAuth ?? 0;
      if (options.oauthFail)
        return Response.json({ message: "Private OAuth diagnostic" }, { status: 503 });
      return Response.json({
        access_token: "fixture_access_token_0123456789",
        token_type: "Bearer",
        expires_in: 3600,
      });
    }
    expect(method).toBe("GET");
    if (options.networkFail) throw new Error("Private provider diagnostic text");
    if (provider === "uber_direct")
      return Response.json({
        kind: "delivery",
        id: "del_fixture",
        quote_id: "dqt_fixture",
        external_id: options.wrongBinding ? "md_00000000000000000000000000000000" : reference,
        live_mode: true,
        currency: "gbp",
        fee: 500,
        status: options.providerStatus ?? "pickup",
      });
    return Response.json({
      orderId: "jet_order_fixture",
      vendorOrderId: reference,
      metadata: { mealdeckReference: options.wrongBinding ? "other_reference" : reference },
      timestamp: at,
      status: options.providerStatus ?? "IN_TRANSIT_TO_COLLECT",
      ...(options.returnLeg ? { deliveryProperties: { isReturn: true } } : {}),
    });
  }) as typeof fetch;
  return {
    calls,
    fetcher,
    clock: () => time,
    finish: () =>
      calls.find((value) => value.path.endsWith("mealdeck_courier_recovery_finish"))?.body,
    providerGets: () =>
      calls.filter(
        (value) => value.host !== "recoveryfixture.supabase.co" && value.method === "GET",
      ),
  };
}
function workerRequest(body: unknown = { provider: "uber_direct" }, token = secret) {
  return new Request("https://mealdeck.co.uk/api/delivery/recovery/worker", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: JSON.stringify(body),
  });
}
function eventBody(provider: Provider = "uber_direct") {
  if (provider === "just_eat_go")
    return {
      id: uid(6),
      type: "COURIERJOBSTATUS",
      timestamp: at,
      data: {
        requestId: "jet_request_fixture",
        orderId: "jet_order_fixture",
        deliveryId: "return_logistics_job",
        courier: { name: "Private courier" },
        metadata: { mealdeckReference: reference },
      },
    };
  return {
    id: "evt_fixture",
    kind: "event.delivery_status",
    created: at,
    customer_id: "cus_fixture",
    delivery_id: "del_fixture",
    live_mode: true,
    status: "pickup",
    data: {
      id: "del_fixture",
      kind: "delivery",
      live_mode: true,
      status: "pickup",
      external_id: reference,
      quote_id: "dqt_fixture",
      dropoff: { name: "Private customer", phone_number: "+447700900123" },
    },
  };
}
function eventRequest(body: unknown = eventBody(), provider: Provider = "uber_direct") {
  const raw = JSON.stringify(body);
  return new Request("https://mealdeck.co.uk/api/delivery/webhooks/" + provider, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(provider === "uber_direct"
        ? { "x-uber-signature": createHmac("sha256", eventSecret).update(raw).digest("hex") }
        : { "x-api-key": eventSecret }),
    },
    body: raw,
  });
}

describe("durable provider event receipt", () => {
  test("only persists scoped identity metadata after authentication, with no provider read", async () => {
    const h = harness();
    const response = await handleCourierEventRequest(
      eventRequest(),
      "uber_direct",
      env(),
      h.fetcher,
      h.clock,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true });
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(h.calls).toHaveLength(1);
    const args = h.calls[0]!.body;
    expect(args).toMatchObject({
      p_tenant: uid(1),
      p_location: uid(2),
      p_provider: "uber_direct",
      p_account: "cus_fixture",
      p_reference: reference,
      p_quote_id: "dqt_fixture",
      p_provider_booking_id: "del_fixture",
    });
    expect(args.p_digest).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(args)).not.toMatch(/Private customer|447700|dropoff|status.*pickup/);
  });
  test("duplicates have the same public acknowledgement, and failed persistence is never acknowledged", async () => {
    for (const duplicate of [true, false]) {
      const h = harness({ duplicate });
      const r = await handleCourierEventRequest(
        eventRequest(),
        "uber_direct",
        env(),
        h.fetcher,
        h.clock,
      );
      expect(await r.json()).toEqual({ received: true });
    }
    const h = harness({ receiveFail: true });
    const r = await handleCourierEventRequest(
      eventRequest(),
      "uber_direct",
      env(),
      h.fetcher,
      h.clock,
    );
    expect(r.status).toBe(503);
    expect(await r.text()).not.toContain("private");
  });
  test("JET receives original request/order IDs rather than the logistics or return job ID", async () => {
    const h = harness();
    const r = await handleCourierEventRequest(
      eventRequest(eventBody("just_eat_go"), "just_eat_go"),
      "just_eat_go",
      env(),
      h.fetcher,
      h.clock,
    );
    expect(r.status).toBe(200);
    expect(h.calls[0]!.body).toMatchObject({
      p_provider: "just_eat_go",
      p_account: "collect_fixture",
      p_quote_id: "jet_request_fixture",
      p_provider_booking_id: "jet_order_fixture",
    });
    expect(JSON.stringify(h.calls)).not.toContain("return_logistics_job");
  });
  test("bad authentication, scope, unsupported routes and disabled recovery cannot reach the database", async () => {
    const h = harness();
    const bad = eventRequest();
    bad.headers.set("x-uber-signature", "0".repeat(64));
    expect(
      (await handleCourierEventRequest(bad, "uber_direct", env(), h.fetcher, h.clock)).status,
    ).toBe(401);
    expect(
      (
        await handleCourierEventRequest(
          eventRequest({ ...eventBody(), customer_id: "cus_other" }),
          "uber_direct",
          env(),
          h.fetcher,
          h.clock,
        )
      ).status,
    ).toBe(400);
    expect(
      (await handleCourierEventRequest(eventRequest(), "other", env(), h.fetcher, h.clock)).status,
    ).toBe(404);
    expect(
      (
        await handleCourierEventRequest(
          eventRequest(),
          "uber_direct",
          { ...env(), MEALDECK_COURIER_RECOVERY_ENABLED: "false" },
          h.fetcher,
          h.clock,
        )
      ).status,
    ).toBe(503);
    expect(h.calls).toHaveLength(0);
  });
  test("bounded raw streams reject encoded or oversized events, and irrelevant authenticated events are ignored", async () => {
    const h = harness();
    const encoded = eventRequest();
    encoded.headers.set("Content-Encoding", "gzip");
    expect(
      (await handleCourierEventRequest(encoded, "uber_direct", env(), h.fetcher, h.clock)).status,
    ).toBe(415);
    const tooBig = eventRequest({ padding: "x".repeat(132_000) });
    expect(
      (await handleCourierEventRequest(tooBig, "uber_direct", env(), h.fetcher, h.clock)).status,
    ).toBe(413);
    const irrelevant = eventRequest({ kind: "event.courier_update" });
    expect(
      (await handleCourierEventRequest(irrelevant, "uber_direct", env(), h.fetcher, h.clock))
        .status,
    ).toBe(200);
    expect(h.calls).toHaveLength(0);
  });
});

describe("leased courier readback worker", () => {
  test("requires its own credential and strict provider request before any database work", async () => {
    const h = harness();
    expect(
      (
        await handleCourierRecoveryWorker(
          workerRequest(undefined, "wrong_token_012345678901234567890123"),
          env(),
          h.fetcher,
          h.clock,
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await handleCourierRecoveryWorker(
          workerRequest({ provider: "uber_direct", orderId: uid(3) }),
          env(),
          h.fetcher,
          h.clock,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await handleCourierRecoveryWorker(
          workerRequest(),
          { ...env(), MEALDECK_COURIER_RECOVERY_APPROVAL: "unconfigured" },
          h.fetcher,
          h.clock,
        )
      ).status,
    ).toBe(503);
    expect(h.calls).toHaveLength(0);
  });
  test("checks the original Uber job after claim, works with bookings disabled, and records a fenced result", async () => {
    const h = harness();
    const r = await handleCourierRecoveryWorker(workerRequest(), env(), h.fetcher, h.clock);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ processed: 1, verified: 1, deferred: 0, conflicts: 0 });
    expect(h.calls[0]!.path).toContain("recovery_claim");
    expect(h.providerGets()[0]).toMatchObject({
      host: "api.uber.com",
      path: "/v1/customers/cus_fixture/deliveries/del_fixture",
    });
    expect(h.finish()).toMatchObject({
      p_attempt: uid(4),
      p_lease: uid(5),
      p_expected_version: 2,
      p_account: "cus_fixture",
      p_live: true,
      p_provider: "uber_direct",
      p_problem: null,
      p_result: {
        source: "status",
        outcome: "verified",
        reference,
        quoteId: "dqt_fixture",
        providerBookingId: "del_fixture",
        providerStatus: "pickup",
      },
    });
    expect(
      h.calls.some((c) => c.method === "POST" && /\/deliveries$|\/v1\/delivery$/.test(c.path)),
    ).toBe(false);
  });
  test("a correlated event can recover a lost Uber ID only through original-reference GET verification", async () => {
    const data = claim();
    data.claims[0]!.record.providerBookingId = null;
    data.claims[0]!.providerBookingIdHint = "del_fixture";
    const h = harness({ claim: data });
    expect(
      (await handleCourierRecoveryWorker(workerRequest(), env(), h.fetcher, h.clock)).status,
    ).toBe(200);
    expect(h.finish()!.p_result).toMatchObject({
      outcome: "verified",
      providerBookingId: "del_fixture",
    });
    const wrong = harness({ claim: data, wrongBinding: true });
    const r = await handleCourierRecoveryWorker(workerRequest(), env(), wrong.fetcher, wrong.clock);
    expect(await r.json()).toMatchObject({ verified: 0, deferred: 1 });
    expect(wrong.finish()!.p_result).toMatchObject({
      outcome: "uncertain",
      providerBookingId: null,
      reason: "binding_mismatch",
    });
    expect(wrong.finish()!.p_problem).toBe("identity_mismatch");
  });
  test("a missing original Uber ID records an actionable hold without token, search or create requests", async () => {
    const data = claim();
    data.claims[0]!.record.providerBookingId = null;
    const h = harness({ claim: data });
    expect(
      (await handleCourierRecoveryWorker(workerRequest(), env(), h.fetcher, h.clock)).status,
    ).toBe(200);
    expect(h.calls).toHaveLength(2);
    expect(h.finish()).toMatchObject({ p_problem: "original_reference_required", p_result: null });
  });
  test("JET status uses the persisted estimate request even when the create response was lost", async () => {
    const data = claim("just_eat_go");
    data.claims[0]!.record.providerBookingId = null;
    const h = harness({ provider: "just_eat_go", claim: data });
    const r = await handleCourierRecoveryWorker(
      workerRequest({ provider: "just_eat_go" }),
      env(),
      h.fetcher,
      h.clock,
    );
    expect(await r.json()).toMatchObject({ verified: 1 });
    expect(h.providerGets()[0]).toMatchObject({
      host: "api-daas-produk.skipthedishes.com",
      path: "/v1/delivery/status/jet_request_fixture",
    });
    expect(h.finish()!.p_result).toMatchObject({
      providerBookingId: "jet_order_fixture",
      reference,
      source: "status",
    });
  });
  test("return-leg delivered stays held and cannot become customer-delivery evidence", async () => {
    const h = harness({ provider: "just_eat_go", providerStatus: "DELIVERED", returnLeg: true });
    const r = await handleCourierRecoveryWorker(
      workerRequest({ provider: "just_eat_go" }),
      env(),
      h.fetcher,
      h.clock,
    );
    expect(await r.json()).toMatchObject({ verified: 0, deferred: 1 });
    expect(h.finish()!.p_result).toMatchObject({
      outcome: "uncertain",
      providerStatus: "unknown",
      providerBookingId: "jet_order_fixture",
    });
  });
  test("empty queues never call a provider, and failed claims never create readback work", async () => {
    for (const option of [{ noWork: true }, { claimFail: true }]) {
      const h = harness(option);
      const r = await handleCourierRecoveryWorker(workerRequest(), env(), h.fetcher, h.clock);
      expect(r.status).toBe(option.noWork ? 200 : 503);
      expect(h.calls).toHaveLength(1);
    }
  });
  test("mismatched kitchen/account, conflicting hints and expired leases cannot reach providers", async () => {
    const variants = [claim(), claim(), claim(), claim(), claim()];
    variants[0]!.tenantId = uid(99);
    variants[1]!.claims[0]!.record.account = "cus_other";
    variants[2]!.claims[0]!.providerBookingIdHint = "del_other";
    variants[3]!.claims[0]!.leaseUntil = new Date(now - 1000).toISOString();
    variants[4]!.claims[0]!.record.reference = "md_00000000000000000000000000000000";
    for (const data of variants) {
      const h = harness({ claim: data });
      expect(
        (await handleCourierRecoveryWorker(workerRequest(), env(), h.fetcher, h.clock)).status,
      ).toBe(503);
      expect(h.calls).toHaveLength(1);
    }
  });
  test("network failures preserve old evidence through a non-success result, with no leaked details", async () => {
    const h = harness({ networkFail: true });
    const r = await handleCourierRecoveryWorker(workerRequest(), env(), h.fetcher, h.clock);
    expect(await r.json()).toEqual({ processed: 1, verified: 0, deferred: 1, conflicts: 0 });
    expect(h.finish()).toMatchObject({ p_problem: "provider_unavailable", p_result: null });
    expect(JSON.stringify(h.calls)).not.toContain("Private provider");
  });
  test("configuration failures and leases consumed by OAuth are recorded without a late GET", async () => {
    const h = harness();
    expect(
      (
        await handleCourierRecoveryWorker(
          workerRequest(),
          { ...env(), MEALDECK_UBER_DIRECT_CLIENT_SECRET: "" },
          h.fetcher,
          h.clock,
        )
      ).status,
    ).toBe(200);
    expect(h.finish()).toMatchObject({ p_problem: "configuration_changed", p_result: null });
    const slow = harness({ advanceOnOAuth: 115_000 });
    expect(
      (await handleCourierRecoveryWorker(workerRequest(), env(), slow.fetcher, slow.clock)).status,
    ).toBe(200);
    expect(slow.providerGets()).toHaveLength(0);
    expect(slow.finish()).toMatchObject({ p_problem: "provider_unavailable", p_result: null });
  });
  test("a temporary OAuth outage is retried without mislabelling the saved account as changed", async () => {
    const h = harness({ oauthFail: true });
    const r = await handleCourierRecoveryWorker(workerRequest(), env(), h.fetcher, h.clock);
    expect(await r.json()).toMatchObject({ verified: 0, deferred: 1 });
    expect(h.finish()).toMatchObject({ p_problem: "provider_unavailable", p_result: null });
    expect(h.providerGets()).toHaveLength(0);
    expect(JSON.stringify(h.calls)).not.toContain("Private OAuth");
  });
  test("database return-history holds override an otherwise verified provider response", async () => {
    const h = harness({ heldByDatabase: true, providerStatus: "delivered" });
    const r = await handleCourierRecoveryWorker(workerRequest(), env(), h.fetcher, h.clock);
    expect(h.finish()!.p_result).toMatchObject({
      outcome: "verified",
      providerStatus: "delivered",
    });
    expect(await r.json()).toEqual({ processed: 1, verified: 0, deferred: 1, conflicts: 0 });
  });
  test("contradictory or unsupported database receipts never report verified work", async () => {
    for (const finishReceipt of [
      { saved: true, conflict: true, verified: true },
      { saved: false, conflict: false, verified: false },
      { saved: false, conflict: true, verified: true },
      { saved: true, conflict: false, verified: true, privateDetail: "hidden" },
    ]) {
      const h = harness({ finishReceipt });
      const r = await handleCourierRecoveryWorker(workerRequest(), env(), h.fetcher, h.clock);
      expect(r.status).toBe(503);
      expect(await r.text()).not.toContain("hidden");
    }
  });
  test("a lost result-save and concurrent staff update never claim successful recovery", async () => {
    const lost = harness({ finishFail: true });
    const r = await handleCourierRecoveryWorker(workerRequest(), env(), lost.fetcher, lost.clock);
    expect(r.status).toBe(503);
    expect(await r.text()).not.toContain("private");
    const raced = harness({ conflict: true });
    const r2 = await handleCourierRecoveryWorker(
      workerRequest(),
      env(),
      raced.fetcher,
      raced.clock,
    );
    expect(await r2.json()).toEqual({ processed: 1, verified: 0, deferred: 0, conflicts: 1 });
  });
});
