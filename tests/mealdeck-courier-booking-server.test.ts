import { describe, expect, test } from "bun:test";
import {
  handleCourierBookingRequest,
  handleCourierRecoveryRequest,
} from "../src/lib/mealdeck-courier-booking.server";
import {
  courierBookingResponseSchema,
  type CourierBookingSummary,
} from "../src/lib/mealdeck-courier-booking";
import type { CourierBookingProviderResult } from "../src/lib/mealdeck-courier-booking-providers.server";
import type { MealDeckRuntimeEnv } from "../src/lib/mealdeck-runtime-config";

const uid = (n: number) => "11000000-0000-4000-8000-" + String(n).padStart(12, "0");
const now = Date.parse("2026-11-29T15:00:00Z"),
  at = new Date(now).toISOString();
const scope = { tenantId: uid(1), locationId: uid(2), orderId: uid(3) };
const configuration = () => ({
  policy: {
    maximumCostPence: 800,
    maximumPickupMinutes: 20,
    maximumDeliveryMinutes: 60,
    maximumQuoteAgeSeconds: 120,
    minQuoteValiditySeconds: 20,
  },
  pickup: {
    name: "Fixture kitchen",
    addressLines: ["1 Private Kitchen Road"],
    city: "Luton",
    postalCode: "LU4 8NU",
    country: "GB",
    phoneNumber: "+441234567890",
  },
  deliveryCity: "Luton",
  preparationMinutes: 5,
  ownFleet: null,
});
const env = (): MealDeckRuntimeEnv => ({
  // Preserve shared multi-provider coverage outside the default Luton policy.
  MEALDECK_LUTON_WEBSITE_COURIER: "multi_provider",
  MEALDECK_SUPABASE_URL: "https://bookingfixture.supabase.co",
  MEALDECK_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_booking_fixture_public",
  MEALDECK_CHECKOUT_SERVER_KEY: "sb_secret_booking_fixture_private",
  MEALDECK_TENANT_ID: scope.tenantId,
  MEALDECK_LUTON_LOCATION_ID: scope.locationId,
  MEALDECK_SMART_DELIVERY_ENABLED: "true",
  MEALDECK_SMART_DELIVERY_APPROVAL: "signed-off",
  MEALDECK_SMART_DELIVERY_CONFIG: JSON.stringify(configuration()),
  MEALDECK_COURIER_BOOKING_ENABLED: "true",
  MEALDECK_COURIER_BOOKING_APPROVAL: "signed-off",
  MEALDECK_UBER_DIRECT_APPROVAL: "signed-off",
  MEALDECK_UBER_DIRECT_BOOKING_APPROVAL: "signed-off",
  MEALDECK_UBER_DIRECT_ALL_IN_PRICE_APPROVAL: "signed-off",
  MEALDECK_UBER_DIRECT_CUSTOMER_ID: "cus_fixture",
  MEALDECK_UBER_DIRECT_CLIENT_ID: "fixture_client",
  MEALDECK_UBER_DIRECT_CLIENT_SECRET: "fixture_secret",
  MEALDECK_JUST_EAT_GO_APPROVAL: "signed-off",
  MEALDECK_JUST_EAT_GO_BOOKING_APPROVAL: "signed-off",
  MEALDECK_JUST_EAT_GO_ALL_IN_PRICE_APPROVAL: "signed-off",
  MEALDECK_JUST_EAT_GO_COLLECT_POINT_ID: "collect_fixture",
  MEALDECK_JUST_EAT_GO_CLIENT_ID: "fixture_client",
  MEALDECK_JUST_EAT_GO_CLIENT_SECRET: "fixture_secret",
  MEALDECK_JUST_EAT_GO_ENVIRONMENT: "production",
  MEALDECK_JUST_EAT_GO_USER_AGENT: "MealDeck/1.0",
  MEALDECK_JUST_EAT_GO_ACCOUNT_CURRENCY: "GBP",
});
const context = (provider = "uber_direct") => ({
  version: 1,
  ...scope,
  serverTime: at,
  deadlineAt: new Date(now + 60 * 60_000).toISOString(),
  address: {
    postcode: "LU1 1BU",
    doorNumber: "2",
    roadName: "Private Lane",
    addressLine2: "Flat 1",
  },
  distanceMetres: 2511,
  requiredBagCapacity: 2,
  customerName: "Private fixture customer",
  customerPhone: "+447700900123",
  customerEmail: "private@example.test",
  drivers: [],
  providers: ["own_fleet", "uber_direct", "just_eat_go", "deliveroo_express", "stuart"].map(
    (value) => ({
      provider: value,
      enabled: value === provider,
    }),
  ),
});
type Stored = {
  booking: CourierBookingSummary;
  context: Record<string, unknown>;
  quote: Record<string, unknown>;
  request: Record<string, unknown>;
  account: string;
  live: boolean;
  reference: string;
  providerBookingId: string | null;
};
type Options = {
  provider?: "uber_direct" | "just_eat_go";
  verified?: boolean;
  mfa?: boolean;
  quoteAmount?: number;
  createTimeout?: boolean;
  status404?: boolean;
  wrongReadback?: boolean;
  recordFailure?: boolean;
  prepareFailure?: boolean;
  existing?: Stored;
  claimAlready?: boolean;
  newerIntentWins?: boolean;
  initialReadFailure?: boolean;
  providerFee?: number;
  providerStatus?: string;
  advanceOnOAuth?: number;
  advanceOnClaim?: number;
};
function harness(options: Options = {}) {
  const provider = options.provider ?? "uber_direct";
  const calls: { path: string; host: string; method: string; args: Record<string, unknown> }[] = [];
  let stored: Stored | null = options.existing ? structuredClone(options.existing) : null;
  let currentTime = now;
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const headers = new Headers(init?.headers);
    const args =
      typeof init?.body === "string" && headers.get("content-type")?.includes("json")
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : {};
    const method = init?.method ?? "GET";
    calls.push({ path: url.pathname, host: url.hostname, method, args });
    if (url.hostname === "bookingfixture.supabase.co") {
      if (url.pathname === "/auth/v1/user")
        return options.verified === false
          ? Response.json({ message: "Invalid token" }, { status: 401 })
          : Response.json({
              id: uid(9),
              email: "staff@example.test",
              email_confirmed_at: at,
              is_anonymous: false,
              ...(options.mfa
                ? { factors: [{ id: uid(8), status: "verified", factor_type: "totp" }] }
                : {}),
            });
      const name = url.pathname.split("/").at(-1);
      if (name === "mealdeck_courier_booking_get")
        return options.initialReadFailure
          ? Response.json({ code: "42501", message: "private SQL scope details" }, { status: 403 })
          : Response.json(stored);
      if (name === "mealdeck_smart_delivery_context")
        return Response.json({
          ...context(provider),
          serverTime: new Date(currentTime).toISOString(),
        });
      if (name === "mealdeck_courier_booking_prepare") {
        if (options.prepareFailure)
          return Response.json(
            { code: "P0001", message: "mealdeck_courier_booking_context_changed" },
            { status: 400 },
          );
        const attempt = options.newerIntentWins ? uid(44) : String(args.p_attempt);
        const reference = "md_" + attempt.replaceAll("-", "");
        stored = {
          context: args.p_expected_context as Record<string, unknown>,
          quote: args.p_quote as Record<string, unknown>,
          request: args.p_request as Record<string, unknown>,
          account: String(args.p_account),
          live: true,
          reference,
          providerBookingId: null,
          booking: {
            attemptId: attempt,
            orderId: scope.orderId,
            orderNumber: "0021",
            provider,
            reference,
            providerBookingId: null,
            state: "prepared",
            providerStatus: "unknown",
            version: 1,
            amountPence: Number((args.p_quote as Record<string, unknown>).amountPence),
            currency: "GBP",
            createdAt: at,
            updatedAt: at,
            lastVerifiedAt: null,
          },
        };
        return Response.json({ ...stored, created: !options.newerIntentWins });
      }
      if (!stored) throw new Error("Fixture has no durable booking");
      if (name === "mealdeck_courier_booking_claim") {
        stored.booking = {
          ...stored.booking,
          state: "submitting",
          version: stored.booking.version + 1,
        };
        currentTime += options.advanceOnClaim ?? 0;
        return Response.json({ ...stored, submit: !options.claimAlready });
      }
      if (name === "mealdeck_courier_booking_record") {
        if (options.recordFailure)
          return Response.json(
            { code: "P0001", message: "private provider write failure" },
            { status: 500 },
          );
        expect(args.p_expected_version).toBe(stored.booking.version);
        const result = args.p_result as CourierBookingProviderResult;
        const id = result.providerBookingId ?? stored.providerBookingId;
        const state =
          result.outcome === "verified"
            ? ["created", "pickup", "dropoff"].includes(result.providerStatus)
              ? "booked"
              : result.providerStatus
            : result.outcome === "rejected"
              ? "rejected"
              : "uncertain";
        stored.providerBookingId = id;
        stored.booking = {
          ...stored.booking,
          state: state as CourierBookingSummary["state"],
          providerBookingId: id,
          providerStatus: result.providerStatus,
          version: stored.booking.version + 1,
          lastVerifiedAt: result.outcome === "verified" ? result.observedAt : null,
        };
        return Response.json(stored);
      }
      throw new Error("Unexpected fixture RPC " + name);
    }
    expect(init?.redirect).toBe("error");
    if (
      url.pathname === "/oauth/v2/token" ||
      url.pathname.endsWith("/protocol/openid-connect/token")
    ) {
      currentTime += options.advanceOnOAuth ?? 0;
      return Response.json({
        access_token: "offline_provider_token_1234567890",
        token_type: "Bearer",
        expires_in: 3600,
      });
    }
    if (url.pathname.endsWith("/delivery_quotes"))
      return Response.json({
        kind: "delivery_quote",
        id: "dqt_fixture",
        created: at,
        expires: new Date(now + 15 * 60_000).toISOString(),
        fee: options.quoteAmount ?? 500,
        currency: "gbp",
        currency_type: "GBP",
        duration: 30,
        pickup_duration: 10,
        dropoff_eta: new Date(now + 30 * 60_000).toISOString(),
      });
    if (url.pathname.endsWith("/delivery/estimate"))
      return Response.json({
        requestId: "jet_fixture",
        dynamicDeliveryFee: options.quoteAmount ?? 450,
        estimatedEarliestCollectTime: new Date(now + 10 * 60_000).toISOString(),
        estimatedEarliestDeliverTime: new Date(now + 25 * 60_000).toISOString(),
      });
    if (!stored) throw new Error("Provider called before durable save");
    if (
      method === "POST" &&
      (url.pathname.endsWith("/deliveries") || url.pathname === "/v1/delivery")
    ) {
      expect(stored.booking.state).toBe("submitting");
      expect(args).toEqual(stored.request);
      if (options.createTimeout) throw new Error("Fixture network timeout with private details");
      if (provider === "just_eat_go")
        return Response.json(
          { requestId: "jet_fixture", collect: { id: "collect_fixture" } },
          { status: 202 },
        );
    }
    if (method === "GET" && options.status404)
      return Response.json({ error: "private not found" }, { status: 404 });
    if (provider === "uber_direct")
      return Response.json({
        kind: "delivery",
        id: "del_fixture",
        quote_id: "dqt_fixture",
        external_id: options.wrongReadback ? "another_order" : stored.reference,
        live_mode: true,
        currency: "gbp",
        fee: options.providerFee ?? 500,
        status: options.providerStatus ?? "pickup",
      });
    return Response.json({
      orderId: "jet_order_fixture",
      vendorOrderId: stored.reference,
      metadata: { mealdeckReference: options.wrongReadback ? "another_order" : stored.reference },
      timestamp: at,
      status: options.providerStatus ?? "IN_TRANSIT_TO_COLLECT",
    });
  }) as typeof fetch;
  return {
    calls,
    fetcher,
    stored: () => stored,
    clock: () => currentTime,
    creates: () =>
      calls.filter(
        (call) =>
          call.method === "POST" &&
          (call.path.endsWith("/deliveries") || call.path === "/v1/delivery"),
      ),
  };
}
function request(
  body: unknown,
  recovery = false,
  options: { method?: string; origin?: string; token?: string } = {},
) {
  const method = options.method ?? "POST";
  return new Request(
    "https://mealdeck.co.uk/api/ops/delivery/" + (recovery ? "reconcile" : "book"),
    {
      method,
      headers: {
        "Content-Type": "application/json",
        Origin: options.origin ?? "https://mealdeck.co.uk",
        Authorization: "Bearer " + (options.token ?? "offline_staff_session_1234567890"),
      },
      ...(method === "GET" ? {} : { body: JSON.stringify(body) }),
    },
  );
}
const bookInput = { ...scope, provider: "uber_direct", maxAmountPence: 500 };
const book = (h: ReturnType<typeof harness>, body: unknown = bookInput, settings = env()) =>
  handleCourierBookingRequest(request(body), settings, h.fetcher, h.clock);
const recover = (h: ReturnType<typeof harness>, body: unknown = scope, settings = env()) =>
  handleCourierRecoveryRequest(request(body, true), settings, h.fetcher, h.clock);

describe("Durable staff courier booking routes", () => {
  test("requires exact origin, scoped verified staff and bounded strict input before provider access", async () => {
    for (const req of [
      request(bookInput, false, { method: "GET" }),
      request(bookInput, false, { origin: "https://other.invalid" }),
      request({ ...bookInput, tenantId: uid(99) }),
      request({ ...bookInput, paid: true }),
      request({ ...bookInput, address: "untrusted" }),
      request({ ...bookInput, provider: "own_fleet" }),
      request({ ...bookInput, maxAmountPence: 500.5 }),
    ]) {
      const h = harness();
      expect(
        (await handleCourierBookingRequest(req, env(), h.fetcher, () => now)).status,
      ).toBeGreaterThanOrEqual(400);
      expect(h.calls).toHaveLength(0);
    }
    const h = harness({ verified: false });
    expect((await book(h)).status).toBe(401);
    expect(h.calls.every((call) => call.path === "/auth/v1/user")).toBe(true);
    const denied = harness({ initialReadFailure: true });
    const response = await book(denied);
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain("private SQL");
    expect(denied.creates()).toHaveLength(0);
  });

  test("enrolled staff MFA is independently required", async () => {
    const token = [
      Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
      Buffer.from(
        JSON.stringify({ sub: uid(9), exp: 2_000_000_000, iat: now / 1000, aal: "aal1" }),
      ).toString("base64url"),
      Buffer.alloc(32, 1).toString("base64url"),
    ].join(".");
    const h = harness({ mfa: true });
    expect(
      (
        await handleCourierBookingRequest(
          request(bookInput, false, { token }),
          env(),
          h.fetcher,
          () => now,
        )
      ).status,
    ).toBe(403);
    expect(h.calls.some((call) => call.path.includes("rpc"))).toBe(false);
  });

  test("global/per-provider approval and current quote cap gate all creates", async () => {
    for (const settings of [
      { ...env(), MEALDECK_COURIER_BOOKING_ENABLED: "false" },
      { ...env(), MEALDECK_COURIER_BOOKING_APPROVAL: "" },
      { ...env(), MEALDECK_UBER_DIRECT_BOOKING_APPROVAL: "" },
    ]) {
      const h = harness();
      expect((await book(h, bookInput, settings)).status).toBe(503);
      expect(h.calls.every((call) => call.host === "bookingfixture.supabase.co")).toBe(true);
    }
    for (const amount of [501, 801]) {
      const h = harness({ quoteAmount: amount });
      expect((await book(h)).status).toBe(409);
      expect(h.creates()).toHaveLength(0);
      expect(h.stored()).toBeNull();
    }
    const changedProvider = harness({ provider: "just_eat_go" });
    expect((await book(changedProvider)).status).toBe(409);
    expect(changedProvider.creates()).toHaveLength(0);
  });

  test("persists the exact private request, claims once, then creates and exposes only the safe register", async () => {
    const h = harness(),
      response = await book(h),
      body = await response.json();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store, private");
    expect(courierBookingResponseSchema.safeParse(body).success).toBe(true);
    expect(body.booking).toMatchObject({
      orderId: scope.orderId,
      state: "booked",
      providerBookingId: "del_fixture",
      providerStatus: "pickup",
      amountPence: 500,
    });
    expect(h.creates()).toHaveLength(1);
    const paths = h.calls.map((call) => call.path);
    expect(paths.indexOf("/rest/v1/rpc/mealdeck_courier_booking_prepare")).toBeLessThan(
      paths.indexOf("/rest/v1/rpc/mealdeck_courier_booking_claim"),
    );
    expect(paths.indexOf("/rest/v1/rpc/mealdeck_courier_booking_claim")).toBeLessThan(
      paths.indexOf("/v1/customers/cus_fixture/deliveries"),
    );
    for (const privateValue of [
      "Private Lane",
      "Private Kitchen Road",
      "private@example.test",
      "+447700900123",
      "fixture_secret",
      "dqt_fixture",
      "addressFingerprint",
      "accessToken",
    ])
      expect(JSON.stringify(body)).not.toContain(privateValue);
    const previousCalls = h.calls.length;
    expect((await book(h)).status).toBe(200);
    expect(h.creates()).toHaveLength(1);
    expect(
      h.calls.slice(previousCalls).every((call) => call.host === "bookingfixture.supabase.co"),
    ).toBe(true);
  });

  test("a losing prepare, repeated claim or changed locked context never creates a courier", async () => {
    for (const options of [
      { newerIntentWins: true },
      { claimAlready: true },
      { prepareFailure: true },
    ]) {
      const h = harness(options);
      await book(h);
      expect(h.creates()).toHaveLength(0);
    }
  });

  test("timeouts and persistence failures retain the original attempt and cannot become a replacement", async () => {
    const timeout = harness({ createTimeout: true });
    const body = await (await book(timeout)).json();
    expect(body.booking.state).toBe("uncertain");
    await book(timeout, { ...bookInput, provider: "just_eat_go" });
    expect(timeout.creates()).toHaveLength(1);
    const failed = harness({ recordFailure: true });
    const response = await book(failed);
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("private provider");
    expect(failed.stored()?.booking.state).toBe("submitting");
    await book(failed);
    expect(failed.creates()).toHaveLength(1);
  });

  test("JET 202 is durably uncertain before GET of the original estimate confirms the actual booking", async () => {
    const h = harness({ provider: "just_eat_go" });
    const body = await (await book(h, { ...bookInput, provider: "just_eat_go" })).json();
    expect(body.booking).toMatchObject({
      state: "booked",
      providerBookingId: "jet_order_fixture",
      providerStatus: "pickup",
    });
    expect(h.creates()).toHaveLength(1);
    const records = h.calls.filter((call) => call.path.endsWith("mealdeck_courier_booking_record"));
    expect(records[0]?.args.p_result).toMatchObject({
      outcome: "uncertain",
      providerBookingId: null,
      source: "create",
    });
    expect(
      h.calls.some(
        (call) => call.method === "GET" && call.path === "/v1/delivery/status/jet_fixture",
      ),
    ).toBe(true);
    const unknown = harness({ provider: "just_eat_go", status404: true });
    expect(
      (await (await book(unknown, { ...bookInput, provider: "just_eat_go" })).json()).booking.state,
    ).toBe("uncertain");
    await recover(unknown);
    expect(unknown.creates()).toHaveLength(1);
  });

  test("Uber lost-response recovery verifies the supplied original ID and never posts again", async () => {
    const first = harness({ createTimeout: true });
    await book(first);
    const original = first.stored()!;
    const h = harness({ existing: original });
    const body = await (
      await recover(
        h,
        { ...scope, providerBookingId: "del_fixture" },
        { ...env(), MEALDECK_COURIER_BOOKING_ENABLED: "false" },
      )
    ).json();
    expect(body.booking.state).toBe("booked");
    expect(h.creates()).toHaveLength(0);
    expect(
      h.calls.some(
        (call) => call.method === "GET" && call.path.endsWith("/deliveries/del_fixture"),
      ),
    ).toBe(true);
    const mismatch = harness({ existing: original, wrongReadback: true });
    const rejected = await (
      await recover(mismatch, { ...scope, providerBookingId: "del_fixture" })
    ).json();
    expect(rejected.booking.state).toBe("uncertain");
    expect(rejected.booking.providerBookingId).toBeNull();
    const moved = harness({ existing: original });
    expect(
      (
        await recover(
          moved,
          { ...scope, providerBookingId: "del_fixture" },
          { ...env(), MEALDECK_UBER_DIRECT_CUSTOMER_ID: "another_customer" },
        )
      ).status,
    ).toBe(409);
    expect(moved.calls.every((call) => call.host === "bookingfixture.supabase.co")).toBe(true);
  });

  test("a higher charged fee retains the verified provider ID and requires review", async () => {
    const h = harness({ providerFee: 750 });
    const body = await (await book(h)).json();
    expect(body.booking).toMatchObject({
      state: "uncertain",
      providerBookingId: "del_fixture",
      providerStatus: "unknown",
      lastVerifiedAt: null,
    });
    expect(h.creates()).toHaveLength(1);
  });

  test("prepared attempts require explicit original-attempt resume and current policy approval", async () => {
    const first = harness({ claimAlready: true });
    await book(first);
    const saved = first.stored()!;
    saved.booking.state = "prepared";
    const plain = harness({ existing: saved });
    await book(plain);
    expect(plain.creates()).toHaveLength(0);
    const h = harness({ existing: saved });
    expect((await book(h, { ...bookInput, attemptId: saved.booking.attemptId })).status).toBe(200);
    expect(h.creates()).toHaveLength(1);
    const policy = configuration();
    policy.policy.maximumCostPence = 499;
    const changed = harness({ existing: saved });
    expect(
      (
        await book(
          changed,
          { ...bookInput, attemptId: saved.booking.attemptId },
          {
            ...env(),
            MEALDECK_SMART_DELIVERY_CONFIG: JSON.stringify(policy),
          },
        )
      ).status,
    ).toBe(409);
    expect(changed.creates()).toHaveLength(0);
    const slowOAuth = harness({ existing: saved, advanceOnOAuth: 121_000 });
    expect(
      (await book(slowOAuth, { ...bookInput, attemptId: saved.booking.attemptId })).status,
    ).toBe(409);
    expect(slowOAuth.creates()).toHaveLength(0);
    expect(
      slowOAuth.calls.some((call) => call.path.endsWith("mealdeck_courier_booking_claim")),
    ).toBe(false);
  });

  test("a slow claim cannot submit a quote beyond the current approved freshness limit", async () => {
    const h = harness({ advanceOnClaim: 121_000 });
    const body = await (await book(h)).json();
    expect(body.booking.state).toBe("rejected");
    expect(h.creates()).toHaveLength(0);
    expect(h.stored()?.booking.state).toBe("rejected");
  });
});

describe("Guarded automatic Uber Direct dispatch", () => {
  const automaticStaffToken = (aal: "aal1" | "aal2") =>
    [
      Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
      Buffer.from(
        JSON.stringify({ sub: uid(9), exp: 2_000_000_000, iat: now / 1000, aal }),
      ).toString("base64url"),
      Buffer.alloc(32, 1).toString("base64url"),
    ].join(".");
  const automaticBooking = (
    h: ReturnType<typeof harness>,
    aal: "aal1" | "aal2" = "aal2",
  ) =>
    handleCourierBookingRequest(
      request(automaticInput, false, { token: automaticStaffToken(aal) }),
      automaticEnv(),
      h.fetcher,
      h.clock,
    );
  const automaticInput = { ...scope, automatic: true };
  const automaticEnv = (): MealDeckRuntimeEnv => ({
    ...env(),
    MEALDECK_UBER_DIRECT_AUTO_DISPATCH_ENABLED: "true",
    MEALDECK_UBER_DIRECT_AUTO_DISPATCH_APPROVAL: "signed-off",
    // Synthetic fixture only; not a merchant tariff.
    MEALDECK_UBER_DIRECT_AUTO_DISPATCH_MAX_PENCE: "500",
  });
  test("disabled or invalid approval and ceiling create no booking or quote", async () => {
    for (const settings of [env(), { ...automaticEnv(), MEALDECK_UBER_DIRECT_AUTO_DISPATCH_APPROVAL: "" },
      { ...automaticEnv(), MEALDECK_UBER_DIRECT_AUTO_DISPATCH_MAX_PENCE: "-1" },
      { ...automaticEnv(), MEALDECK_UBER_DIRECT_AUTO_DISPATCH_MAX_PENCE: "1e3" }]) {
      const h = harness();
      expect(await (await book(h, automaticInput, settings)).json()).toEqual({ automatic: "disabled" });
      expect(h.calls).toHaveLength(0);
    }
  });
  test("automatic mode rejects browser price, provider, address, or attempt override", async () => {
    for (const extra of [{ maxAmountPence: 5000 }, { provider: "uber_direct" },
      { address: "not authoritative" }, { attemptId: uid(42) }]) {
      const h = harness();
      expect((await book(h, { ...automaticInput, ...extra }, automaticEnv())).status).toBe(400);
      expect(h.creates()).toHaveLength(0);
    }
  });
  test("automatic dispatch requires an enrolled factor and independently verified AAL2", async () => {
    for (const [mfa, aal] of [[false, "aal2"], [true, "aal1"]] as const) {
      const h = harness({ mfa });
      expect((await automaticBooking(h, aal)).status).toBe(403);
      expect(h.calls.every((call) => call.path === "/auth/v1/user")).toBe(true);
      expect(h.creates()).toHaveLength(0);
    }
  });
  test("automatic dispatch keeps the server price ceiling and selected provider", async () => {
    for (const options of [{ quoteAmount: 501 }, { provider: "just_eat_go" as const }]) {
      const h = harness({ ...options, mfa: true });
      expect((await automaticBooking(h)).status).toBe(409);
      expect(h.calls.some((call) => call.path.endsWith("mealdeck_smart_delivery_context"))).toBe(true);
      expect(h.creates()).toHaveLength(0);
    }
  });
  test("one multi-bag order creates once; repeats and a manual request recover the original", async () => {
    const h = harness({ mfa: true });
    const first = await automaticBooking(h);
    expect(first.status).toBe(200);
    expect((await first.json()).booking.state).toBe("booked");
    expect(h.creates()).toHaveLength(1);
    expect(h.creates()[0]?.args["manifest_items"]).toEqual([
      { name: "MealDeck sealed food bag", quantity: 2 },
    ]);
    await automaticBooking(h);
    const manual = await handleCourierBookingRequest(
      request(bookInput, false, { token: automaticStaffToken("aal2") }),
      env(),
      h.fetcher,
      h.clock,
    );
    expect((await manual.json()).booking.state).toBe("booked");
    expect(h.creates()).toHaveLength(1);
  });
  test("uncertain create, losing durable prepare and expiry after claim never auto-retry", async () => {
    for (const options of [{ createTimeout: true }, { newerIntentWins: true },
      { claimAlready: true }, { advanceOnClaim: 121_000 }]) {
      const h = harness({ ...options, mfa: true });
      await automaticBooking(h);
      const count = h.creates().length;
      expect(count).toBe("createTimeout" in options ? 1 : 0);
      await automaticBooking(h);
      expect(h.creates()).toHaveLength(count);
    }
  });
});
