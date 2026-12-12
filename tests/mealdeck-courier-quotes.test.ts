import { describe, expect, test } from "bun:test";
import {
  getJustEatGoAccessToken, getUberDirectAccessToken, quoteJustEatGo, quoteUberDirect, quoteUberDirectCheckout,
  type JustEatGoQuoteConfig, type SmartDeliveryQuoteRequest, type UberDirectQuoteConfig,
} from "../src/lib/mealdeck-courier-quotes.server";

const now = "2026-11-29T13:00:00.000Z";
const request: SmartDeliveryQuoteRequest = {
  order: {
    tenantId: "10000000-0000-4000-8000-000000000001",
    locationId: "10000000-0000-4000-8000-000000000002",
    orderId: "10000000-0000-4000-8000-000000000003",
    source: "mealdeck", fulfilment: "delivery", deliveryResponsibility: "mealdeck",
    paymentVerified: true, accepted: true, allItemsReady: true, packingConfirmed: true,
    cancelled: false, bookingState: "none", currency: "GBP", addressFingerprint: "a".repeat(64),
    requiredBagCapacity: 1, deliveryDistanceMetres: 2000,
  },
  requestedAt: now, preparationMinutes: 5,
  pickup: { name: "Test kitchen", addressLines: ["1 Test Road"], city: "Luton", postalCode: "LU4 8NU",
    country: "GB", phoneNumber: "+441234567890", latitude: 51.89, longitude: -0.44 },
  dropoff: { name: "Test customer", addressLines: ["2 Test Lane", "Flat 1"], city: "Luton", postalCode: "LU1 1BU",
    country: "GB", phoneNumber: "+441234567891", emailAddress: "synthetic@example.test", latitude: 51.88, longitude: -0.43 },
};
const token = "synthetic_token_not_live_123456";
const uberConfig: UberDirectQuoteConfig = { accessToken: token, customerId: "cus_synthetic", priceBasis: "all_in" };
const jetConfig: JustEatGoQuoteConfig = { accessToken: token, collectPointId: "test_collect",
  environment: "sandbox", userAgent: "MealDeck/1.0", accountCurrency: "GBP", priceBasis: "all_in" };
const uber = { kind: "delivery_quote", id: "dqt_test", created: now, expires: "2026-11-29T13:15:00.000Z",
  fee: 450, currency: "gbp", currency_type: "GBP", duration: 35, pickup_duration: 10, dropoff_eta: "2026-11-29T13:35:15Z" };
const jet = { requestId: "test_estimate", dynamicDeliveryFee: 395,
  estimatedEarliestCollectTime: "2026-11-29T13:12:00Z", estimatedEarliestDeliverTime: "2026-11-29T13:32:00Z" };
const respond = (body: unknown, status = 200) => (async () => Response.json(body, { status })) as typeof fetch;

describe("documented courier quote contracts", () => {
  test("Uber quote binds the merchant route, preserves integer fee, and uses conservative total ETA", async () => {
    let calls = 0;
    const fetcher = (async (url: string, init: RequestInit) => {
      calls++;
      expect(url).toBe("https://api.uber.com/v1/customers/cus_synthetic/delivery_quotes");
      expect(init.redirect).toBe("error");
      expect(init.cache).toBe("no-store");
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer " + token);
      const body = JSON.parse(String(init.body));
      expect(JSON.parse(body.pickup_address)).toEqual({ street_address: ["1 Test Road"], city: "Luton", zip_code: "LU4 8NU", country: "GB" });
      expect(JSON.parse(body.dropoff_address).street_address).toEqual(["2 Test Lane", "Flat 1"]);
      expect(body.pickup_latitude).toBe(51.89);
      expect(body.dropoff_longitude).toBe(-0.43);
      expect(body).not.toHaveProperty("quote_id");
      return Response.json(uber);
    }) as typeof fetch;
    const result = await quoteUberDirect(request, uberConfig, fetcher);
    expect(calls).toBe(1);
    expect(result).toMatchObject({ provider: "uber_direct", quoteId: "dqt_test", amountPence: 450,
      pickupMinutes: 10, estimatedMinutes: 36, expiresAt: uber.expires,
      tenantId: request.order.tenantId, orderId: request.order.orderId,
      addressFingerprint: request.order.addressFingerprint, priceBasis: "all_in" });
    expect(JSON.stringify(result)).not.toContain(token);
    expect(JSON.stringify(result)).not.toContain("Test Lane");
  });

  test("JET Go uses UK DaaS, exact collect point and documented latitude-longitude order", async () => {
    const fetcher = (async (url: string, init: RequestInit) => {
      expect(url).toBe("https://api-daas-staguk.skipthedishes.com/v1/delivery/estimate");
      expect(init.redirect).toBe("error");
      expect(new Headers(init.headers).get("user-agent")).toBe("MealDeck/1.0");
      const body = JSON.parse(String(init.body));
      expect(body.collect.id).toBe("test_collect");
      expect(body.delivery.emailAddress).toBe("synthetic@example.test");
      expect(body.delivery.address).toBe("2 Test Lane, Flat 1");
      expect(body.delivery.geolocation).toEqual({ type: "point", coordinates: [51.88, -0.43] });
      expect(body.deliveryDetails.preparationDuration).toBe(5);
      return Response.json(jet);
    }) as typeof fetch;
    const result = await quoteJustEatGo(request, jetConfig, fetcher);
    expect(result).toMatchObject({ provider: "just_eat_go", quoteId: "test_estimate", amountPence: 395,
      currency: "GBP", pickupMinutes: 12, estimatedMinutes: 32, quotedAt: now,
      expiresAt: "2026-11-29T13:05:00.000Z", addressFingerprint: request.order.addressFingerprint });
  });

  test("neither provider fee is labelled all-in without reviewed contract configuration", async () => {
    expect((await quoteUberDirect(request, { ...uberConfig, priceBasis: "unverified" }, respond(uber)))?.priceBasis).toBe("unverified");
    expect((await quoteJustEatGo(request, { ...jetConfig, priceBasis: "unverified" }, respond(jet)))?.priceBasis).toBe("unverified");
  });

  test("never contacts a provider for marketplace-owned, unpaid, unpacked or already requested delivery", async () => {
    let calls = 0;
    const fetcher = (async () => { calls++; return Response.json(uber); }) as typeof fetch;
    for (const change of [{ deliveryResponsibility: "marketplace" as const }, { paymentVerified: false },
      { packingConfirmed: false }, { bookingState: "uncertain" as const }, { cancelled: true }]) {
      const input = { ...request, order: { ...request.order, ...change } };
      expect(await quoteUberDirect(input, uberConfig, fetcher)).toBeNull();
      expect(await quoteJustEatGo(input, jetConfig, fetcher)).toBeNull();
    }
    expect(calls).toBe(0);
  });

  test("missing real email or a non-UK account cannot be silently fabricated for JET Go", async () => {
    let calls = 0;
    const fetcher = (async () => { calls++; return Response.json(jet); }) as typeof fetch;
    expect(await quoteJustEatGo({ ...request, dropoff: { ...request.dropoff, emailAddress: undefined } }, jetConfig, fetcher)).toBeNull();
    expect(await quoteJustEatGo(request, { ...jetConfig, accountCurrency: "EUR" as "GBP" }, fetcher)).toBeNull();
    expect(await quoteJustEatGo({ ...request, preparationMinutes: 0 }, jetConfig, fetcher)).toBeNull();
    expect(calls).toBe(0);
  });

  test("refuses stale, expired, mismatched currency or malformed Uber responses", async () => {
    for (const change of [{ created: "2026-11-29T12:00:00Z" }, { expires: now },
      { currency: "usd" }, { currency_type: "USD" }, { fee: 1.2 }, { fee: -1 },
      { pickup_duration: 40 }, { id: "../other" }, { dropoff_eta: "bad" }]) {
      expect(await quoteUberDirect(request, uberConfig, respond({ ...uber, ...change }))).toBeNull();
    }
  });

  test("JET Go rejects missing ETA, inverted time and invalid minor-unit fees", async () => {
    for (const change of [{ estimatedEarliestCollectTime: null }, { estimatedEarliestDeliverTime: now },
      { dynamicDeliveryFee: 1.2 }, { requestId: "../untrusted" }]) {
      expect(await quoteJustEatGo(request, jetConfig, respond({ ...jet, ...change }))).toBeNull();
    }
  });

  test("fixed hosts and no redirects keep credentials away from untrusted endpoints", async () => {
    let calls = 0;
    const fetcher = (async (_url: string, init: RequestInit) => {
      calls++; expect(init.redirect).toBe("error");
      return new Response(null, { status: 302, headers: { Location: "https://untrusted.invalid/steal" } });
    }) as typeof fetch;
    expect(await quoteUberDirect(request, { ...uberConfig, customerId: "../evil" }, fetcher)).toBeNull();
    expect(calls).toBe(0);
    expect(await quoteUberDirect(request, uberConfig, fetcher)).toBeNull();
    expect(await quoteJustEatGo(request, jetConfig, fetcher)).toBeNull();
    expect(calls).toBe(2);
  });

  test("provider failures, oversized bodies and private error text return only null", async () => {
    expect(await quoteUberDirect(request, uberConfig, respond({ message: "private provider address/token" }, 401))).toBeNull();
    expect(await quoteJustEatGo(request, jetConfig, respond({ message: "x".repeat(70_000) }))).toBeNull();
    const failed = (async () => { throw new Error("private connection details"); }) as typeof fetch;
    expect(await quoteUberDirect(request, uberConfig, failed)).toBeNull();
  });

  test("OAuth has provider-specific scopes/authentication and does not return credentials", async () => {
    const credential = { clientId: "test_client", clientSecret: "test_secret_123456" };
    const fetcher = (async (url: string, init: RequestInit) => {
      expect(init.redirect).toBe("error");
      expect(init.cache).toBe("no-store");
      const body = new URLSearchParams(String(init.body));
      if (url === "https://auth.uber.com/oauth/v2/token") {
        expect(body.get("scope")).toBe("eats.deliveries");
        expect(body.get("client_secret")).toBe(credential.clientSecret);
      } else {
        expect(url).toBe("https://api-staguk.skipthedishes.com/auth/realms/daas/protocol/openid-connect/token");
        expect(new Headers(init.headers).get("authorization")).toBe("Basic " + btoa(credential.clientId + ":" + credential.clientSecret));
        expect(body.has("client_secret")).toBe(false);
        expect(new Headers(init.headers).get("user-agent")).toBe("MealDeck/1.0");
      }
      expect(body.get("grant_type")).toBe("client_credentials");
      return Response.json({ access_token: token, token_type: "Bearer", expires_in: 3600 });
    }) as typeof fetch;
    expect(await getUberDirectAccessToken(credential, fetcher)).toBe(token);
    expect(await getJustEatGoAccessToken({ ...credential, environment: "sandbox", userAgent: "MealDeck/1.0" }, fetcher)).toBe(token);
    expect(await getUberDirectAccessToken(credential, respond({ access_token: token, token_type: "Basic", expires_in: 3600 }))).toBeNull();
    expect(await getJustEatGoAccessToken({ ...credential, environment: "sandbox", userAgent: "MealDeck\r\nInjected" }, fetcher)).toBeNull();
  });
});

describe("Separate Uber prepayment quote", () => {
  const checkout = {
    tenantId: request.order.tenantId, locationId: request.order.locationId,
    checkoutQuoteId: request.order.orderId, requestHash: "c".repeat(64),
    requestedAt: now, pickup: request.pickup, dropoff: request.dropoff,
  };
  test("shares quote-only endpoint without paid-order or contact data", async () => {
    const fetcher = (async (url: string, init: RequestInit) => {
      expect(url).toEndWith("/delivery_quotes");
      const body = JSON.parse(String(init.body));
      expect(JSON.stringify(body)).not.toContain(request.dropoff.phoneNumber);
      expect(JSON.stringify(body)).not.toContain("synthetic@example.test");
      expect(body).not.toHaveProperty("order_id");
      return Response.json(uber);
    }) as typeof fetch;
    const result = await quoteUberDirectCheckout(checkout, uberConfig, fetcher);
    expect(result).toMatchObject({ checkoutQuoteId: checkout.checkoutQuoteId,
      requestHash: checkout.requestHash, account: uberConfig.customerId, amountPence: 450 });
    expect(result).not.toHaveProperty("orderId");
    expect(result?.addressFingerprint).toHaveLength(64);
    const changed = await quoteUberDirectCheckout({
      ...checkout, requestHash: "d".repeat(64),
    }, uberConfig, respond(uber));
    expect(changed?.addressFingerprint).not.toBe(result?.addressFingerprint);
  });
  test("unverified price and invalid scope never access provider", async () => {
    let count = 0;
    const fetcher = (async () => { count++; return Response.json(uber); }) as typeof fetch;
    expect(await quoteUberDirectCheckout(checkout, { ...uberConfig, priceBasis: "unverified" }, fetcher)).toBeNull();
    expect(await quoteUberDirectCheckout({ ...checkout, checkoutQuoteId: "fake" }, uberConfig, fetcher)).toBeNull();
    expect(count).toBe(0);
  });
});
