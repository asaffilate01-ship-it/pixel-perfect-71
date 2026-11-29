import { describe, expect, test } from "bun:test";
import {
  buildJustEatGoDeliveryRequest,
  buildUberDirectDeliveryRequest,
  CourierBookingProviderError,
  createJustEatGoDelivery,
  createUberDirectDelivery,
  lookupJustEatGoDelivery,
  lookupUberDirectDelivery,
  type CourierBookingReference,
  type JustEatGoBookingConfig,
  type UberDirectBookingConfig,
} from "../src/lib/mealdeck-courier-booking-providers.server";
import type { CourierProviderQuoteRequest } from "../src/lib/mealdeck-courier-quotes.server";
import type { SmartCourierQuote } from "../src/lib/mealdeck-smart-delivery";

const now = "2026-11-29T18:00:00.000Z";
const clock = () => Date.parse(now);
const attemptId = "50000000-0000-4000-8000-000000000001";
const reference: CourierBookingReference = {
  attemptId,
  idempotencyKey: "md_50000000000040008000000000000001",
  vendorOrderId: "MealDeck 0123",
  quoteId: "dqt_current_quote",
  providerBookingId: null,
  amountPence: 650,
};
const uberConfig: UberDirectBookingConfig = {
  accessToken: "test_access_token_only_1234567890",
  customerId: "cus_luton",
  environment: "sandbox",
  priceBasis: "all_in",
};
const jetConfig: JustEatGoBookingConfig = {
  accessToken: "test_access_token_only_1234567890",
  collectPointId: "collect_luton",
  environment: "sandbox",
  accountCurrency: "GBP",
  userAgent: "MealDeck/1.0",
  priceBasis: "all_in",
};
const request: CourierProviderQuoteRequest = {
  requestedAt: now,
  preparationMinutes: 5,
  order: {
    tenantId: "10000000-0000-4000-8000-000000000001",
    locationId: "20000000-0000-4000-8000-000000000001",
    orderId: "30000000-0000-4000-8000-000000000001",
    source: "mealdeck",
    fulfilment: "delivery",
    deliveryResponsibility: "mealdeck",
    paymentVerified: true,
    accepted: true,
    allItemsReady: true,
    packingConfirmed: true,
    cancelled: false,
    bookingState: "none",
    currency: "GBP",
    addressFingerprint: "a".repeat(64),
    requiredBagCapacity: 2,
    deliveryDistanceMetres: 1500,
  },
  pickup: {
    name: "MealDeck",
    addressLines: ["314-318 Selbourne Road"],
    city: "Luton",
    postalCode: "LU4 8NU",
    country: "GB",
    phoneNumber: "01582 123456",
    latitude: 51.887,
    longitude: -0.43,
  },
  dropoff: {
    name: "Synthetic Customer",
    addressLines: ["1 Test Road", "Flat 2"],
    city: "Luton",
    postalCode: "LU1 1AA",
    country: "GB",
    phoneNumber: "+44 7700 900123",
    emailAddress: "synthetic@example.invalid",
  },
};
const quote: SmartCourierQuote = {
  tenantId: request.order.tenantId,
  locationId: request.order.locationId,
  orderId: request.order.orderId,
  addressFingerprint: request.order.addressFingerprint,
  provider: "uber_direct",
  quoteId: reference.quoteId,
  amountPence: reference.amountPence,
  currency: "GBP",
  serviceable: true,
  estimatedMinutes: 25,
  pickupMinutes: 6,
  quotedAt: now,
  expiresAt: "2026-11-29T18:15:00.000Z",
  priceBasis: "all_in",
};
const jetReference: CourierBookingReference = { ...reference, quoteId: "request_frozen_quote" };
const jetQuote: SmartCourierQuote = {
  ...quote,
  provider: "just_eat_go",
  quoteId: jetReference.quoteId,
  expiresAt: "2026-11-29T18:05:00.000Z",
};
const uberBody = buildUberDirectDeliveryRequest(request, quote, reference);
const jetBody = buildJustEatGoDeliveryRequest(request, jetQuote, jetReference);
const uberReceipt = {
  kind: "delivery",
  id: "del_original_delivery",
  quote_id: reference.quoteId,
  external_id: reference.idempotencyKey,
  live_mode: false,
  status: "pending",
  currency: "gbp",
  fee: 650,
};
const jetReceipt = {
  status: "UNASSIGNED",
  orderId: "jet_original_order",
  vendorOrderId: reference.vendorOrderId,
  timestamp: now,
  metadata: { mealdeckReference: reference.idempotencyKey, mealdeckOrderId: request.order.orderId },
};
type Call = { url: string; init: RequestInit };
function transport(body: unknown, status = 200, calls: Call[] = []): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Response.json(body, { status });
  }) as typeof fetch;
}

describe("frozen courier booking request builders", () => {
  test("Uber uses the exact quote address format, real bag count and stable reference", () => {
    expect(uberBody).toMatchObject({
      quote_id: reference.quoteId,
      idempotency_key: reference.idempotencyKey,
      external_id: reference.idempotencyKey,
      manifest_reference: "MealDeck 0123",
      pickup_phone_number: "+441582123456",
      dropoff_phone_number: "+447700900123",
      manifest_items: [{ name: "MealDeck sealed food bag", quantity: 2 }],
      deliverable_action: "deliverable_action_meet_at_door",
    });
    expect(uberBody.dropoff_address).toBe(
      JSON.stringify({
        street_address: request.dropoff.addressLines,
        city: request.dropoff.city,
        zip_code: request.dropoff.postalCode,
        country: request.dropoff.country,
      }),
    );
    expect(uberBody).not.toHaveProperty("tip");
    expect(uberBody.manifest_items[0]).not.toHaveProperty("size");
    expect(uberBody.manifest_items[0]).not.toHaveProperty("weight");
  });

  test("JET uses the original estimate, prepaid flow, conservative pickup time and opaque binding", () => {
    expect(jetBody).toEqual({
      requestId: jetReference.quoteId,
      vendorOrderId: reference.vendorOrderId,
      paymentType: "PREPAID",
      targetCollectTime: "2026-11-29T18:06:00.000Z",
      metadata: {
        mealdeckReference: reference.idempotencyKey,
        mealdeckOrderId: request.order.orderId,
      },
    });
    expect(jetBody).not.toHaveProperty("orderValue");
    expect(jetBody).not.toHaveProperty("tip");
  });

  test("unpaid, unaccepted, unsealed, cancelled, marketplace and previously requested orders cannot build", () => {
    for (const patch of [
      { paymentVerified: false },
      { accepted: false },
      { allItemsReady: false },
      { packingConfirmed: false },
      { cancelled: true },
      { source: "uber_eats" as const },
      { bookingState: "uncertain" as const },
      { fulfilment: "pickup" as const },
      { deliveryResponsibility: "marketplace" as const },
    ]) {
      expect(() =>
        buildUberDirectDeliveryRequest(
          { ...request, order: { ...request.order, ...patch } },
          quote,
          reference,
        ),
      ).toThrow(CourierBookingProviderError);
    }
  });

  test("mismatched, unverified, expired and implausibly stale quotes cannot build", () => {
    for (const patch of [
      { amountPence: 700 },
      { tenantId: "40000000-0000-4000-8000-000000000001" },
      { addressFingerprint: "b".repeat(64) },
      { quoteId: "dqt_other" },
      { priceBasis: "unverified" as const },
      { serviceable: false },
      { expiresAt: now },
      { quotedAt: "2026-11-29T17:00:00.000Z" },
    ])
      expect(() =>
        buildUberDirectDeliveryRequest(request, { ...quote, ...patch }, reference),
      ).toThrow(CourierBookingProviderError);
    expect(() =>
      buildUberDirectDeliveryRequest(request, quote, { ...reference, idempotencyKey: "md_other" }),
    ).toThrow(CourierBookingProviderError);
    expect(() =>
      buildUberDirectDeliveryRequest(request, quote, {
        ...reference,
        providerBookingId: "del_existing",
      }),
    ).toThrow(CourierBookingProviderError);
  });

  test("missing real JET recipient email or invalid preparation bounds cannot manufacture a request", () => {
    const { emailAddress: _email, ...dropoff } = request.dropoff;
    expect(() =>
      buildJustEatGoDeliveryRequest({ ...request, dropoff }, jetQuote, jetReference),
    ).toThrow(CourierBookingProviderError);
    expect(() =>
      buildJustEatGoDeliveryRequest({ ...request, preparationMinutes: 1 }, jetQuote, jetReference),
    ).toThrow(CourierBookingProviderError);
  });
});

describe("Uber Direct one-submit and original-ID lookup", () => {
  test("sends exactly the persisted body once to the configured fixed account endpoint", async () => {
    const persisted = JSON.parse(JSON.stringify(uberBody));
    const calls: Call[] = [];
    const result = await createUberDirectDelivery(
      persisted,
      reference,
      uberConfig,
      transport(uberReceipt, 200, calls),
      clock,
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.uber.com/v1/customers/cus_luton/deliveries");
    expect(calls[0]?.init).toMatchObject({
      method: "POST",
      body: JSON.stringify(persisted),
      redirect: "error",
      cache: "no-store",
    });
    expect(new Headers(calls[0]?.init.headers).get("authorization")).toBe(
      "Bearer " + uberConfig.accessToken,
    );
    expect(result).toMatchObject({
      source: "create",
      outcome: "verified",
      providerStatus: "created",
      providerBookingId: "del_original_delivery",
      observedAt: now,
      reference: reference.idempotencyKey,
      quoteId: reference.quoteId,
    });
  });

  test("mutated bindings, unapproved cost basis and malformed account IDs never send", async () => {
    const calls: Call[] = [];
    const fetcher = transport(uberReceipt, 200, calls);
    for (const patch of [
      { external_id: "md_wrong" },
      { idempotency_key: "md_wrong" },
      { quote_id: "dqt_wrong" },
      { manifest_reference: "Other order" },
      { callbackUrl: "https://untrusted.invalid" },
    ]) {
      expect(
        (
          await createUberDirectDelivery(
            { ...uberBody, ...patch },
            reference,
            uberConfig,
            fetcher,
            clock,
          )
        ).outcome,
      ).toBe("rejected");
    }
    expect(
      (
        await createUberDirectDelivery(
          uberBody,
          reference,
          { ...uberConfig, priceBasis: "unverified" },
          fetcher,
          clock,
        )
      ).outcome,
    ).toBe("rejected");
    expect(
      (
        await createUberDirectDelivery(
          uberBody,
          reference,
          { ...uberConfig, customerId: "../foreign" },
          fetcher,
          clock,
        )
      ).outcome,
    ).toBe("rejected");
    expect(calls).toHaveLength(0);
  });

  test("wrong original reference, quote, mode and returned ID never bind a booking", async () => {
    for (const patch of [
      { external_id: "foreign" },
      { quote_id: "dqt_foreign" },
      { live_mode: true },
    ]) {
      const result = await createUberDirectDelivery(
        uberBody,
        reference,
        uberConfig,
        transport({ ...uberReceipt, ...patch }),
        clock,
      );
      expect(result.outcome).toBe("uncertain");
      expect(result.providerBookingId).toBeNull();
    }
    const result = await lookupUberDirectDelivery(
      { ...reference, providerBookingId: "del_original_delivery" },
      uberConfig,
      transport({ ...uberReceipt, id: "del_foreign" }),
      clock,
    );
    expect(result.reason).toBe("binding_mismatch");
  });

  test("a higher actual fee holds the booking but preserves its verified recovery ID", async () => {
    const result = await createUberDirectDelivery(
      uberBody,
      reference,
      uberConfig,
      transport({ ...uberReceipt, fee: 651 }),
      clock,
    );
    expect(result).toMatchObject({
      outcome: "uncertain",
      providerStatus: "unknown",
      reason: "cost_changed",
      providerBookingId: "del_original_delivery",
    });
    expect(
      (
        await createUberDirectDelivery(
          uberBody,
          reference,
          uberConfig,
          transport({ ...uberReceipt, fee: 649 }),
          clock,
        )
      ).outcome,
    ).toBe("verified");
  });

  test("lost responses and all HTTP failures stay uncertain without retry or fallback", async () => {
    for (const status of [400, 401, 403, 404, 409, 422, 429, 500, 503]) {
      const calls: Call[] = [];
      const result = await createUberDirectDelivery(
        uberBody,
        reference,
        uberConfig,
        transport(
          { code: "duplicate_delivery", message: "private customer address" },
          status,
          calls,
        ),
        clock,
      );
      expect(result.outcome).toBe("uncertain");
      expect(calls).toHaveLength(1);
      expect(JSON.stringify(result)).not.toContain("private customer");
    }
    let calls = 0;
    const failed = (async () => {
      calls++;
      throw new Error("private token or request");
    }) as typeof fetch;
    expect(
      (await createUberDirectDelivery(uberBody, reference, uberConfig, failed, clock)).outcome,
    ).toBe("uncertain");
    expect(calls).toBe(1);
  });

  test("unknown IDs do not call a create endpoint during recovery", async () => {
    const calls: Call[] = [];
    const result = await lookupUberDirectDelivery(
      reference,
      uberConfig,
      transport(uberReceipt, 200, calls),
      clock,
    );
    expect(result).toMatchObject({ outcome: "uncertain", reason: "booking_id_required" });
    expect(calls).toHaveLength(0);
  });

  test("GET recovery checks the original candidate ID and remains available with new bookings disabled", async () => {
    const calls: Call[] = [];
    const result = await lookupUberDirectDelivery(
      { ...reference, providerBookingId: "del_original_delivery" },
      { ...uberConfig, priceBasis: "unverified" },
      transport(
        {
          ...uberReceipt,
          status: "delivered",
          resource_href: "https://untrusted.invalid/credentials",
        },
        200,
        calls,
      ),
      clock,
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      "https://api.uber.com/v1/customers/cus_luton/deliveries/del_original_delivery",
    );
    expect(calls[0]?.init.method).toBe("GET");
    expect(calls[0]?.init.body).toBeUndefined();
    expect(result).toMatchObject({
      source: "status",
      outcome: "verified",
      providerStatus: "delivered",
    });
  });

  test("maps only documented original delivery statuses and holds unsupported return/shopping shapes", async () => {
    for (const [status, expected] of Object.entries({
      pending: "created",
      pickup: "pickup",
      pickup_complete: "dropoff",
      dropoff: "dropoff",
      delivered: "delivered",
      canceled: "cancelled",
      returned: "returned",
    })) {
      const result = await lookupUberDirectDelivery(
        { ...reference, providerBookingId: "del_original_delivery" },
        uberConfig,
        transport({ ...uberReceipt, status }),
        clock,
      );
      expect(result.providerStatus).toBe(expected);
    }
    expect(
      (
        await createUberDirectDelivery(
          uberBody,
          reference,
          uberConfig,
          transport({ ...uberReceipt, status: "shopping_completed" }),
          clock,
        )
      ).outcome,
    ).toBe("uncertain");
    expect(
      (
        await createUberDirectDelivery(
          uberBody,
          reference,
          uberConfig,
          transport({ ...uberReceipt, id: "ret_return_job" }),
          clock,
        )
      ).outcome,
    ).toBe("uncertain");
  });
});

describe("JET Go asynchronous creation and request-ID recovery", () => {
  test("202 sends the exact frozen prepaid request and waits for authoritative GET confirmation", async () => {
    const calls: Call[] = [];
    const result = await createJustEatGoDelivery(
      jetBody,
      jetReference,
      jetConfig,
      transport(
        { requestId: jetReference.quoteId, collect: { id: jetConfig.collectPointId } },
        202,
        calls,
      ),
      clock,
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api-daas-staguk.skipthedishes.com/v1/delivery");
    expect(calls[0]?.init).toMatchObject({
      method: "POST",
      body: JSON.stringify(jetBody),
      redirect: "error",
    });
    expect(new Headers(calls[0]?.init.headers).get("user-agent")).toBe("MealDeck/1.0");
    expect(result).toMatchObject({
      outcome: "uncertain",
      reason: "awaiting_confirmation",
      providerBookingId: null,
    });
  });

  test("wrong create receipt cannot imply successful dispatch", async () => {
    for (const receipt of [
      { requestId: "other", collect: { id: jetConfig.collectPointId } },
      { requestId: jetReference.quoteId, collect: { id: "foreign_kitchen" } },
      {},
      null,
    ]) {
      expect(
        (
          await createJustEatGoDelivery(
            jetBody,
            jetReference,
            jetConfig,
            transport(receipt, 202),
            clock,
          )
        ).outcome,
      ).toBe("uncertain");
    }
  });

  test("original estimate request ID recovers even when create returned no provider ID", async () => {
    const calls: Call[] = [];
    const result = await lookupJustEatGoDelivery(
      jetReference,
      { ...jetConfig, environment: "production" },
      transport(jetReceipt, 200, calls),
      clock,
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      "https://api-daas-produk.skipthedishes.com/v1/delivery/status/request_frozen_quote",
    );
    expect(calls[0]?.init.method).toBe("GET");
    expect(result).toMatchObject({
      source: "status",
      outcome: "verified",
      providerBookingId: "jet_original_order",
      providerStatus: "created",
      quoteId: jetReference.quoteId,
      reference: reference.idempotencyKey,
      observedAt: now,
    });
  });

  test("vendor order number alone is never sufficient correlation", async () => {
    for (const patch of [
      { metadata: undefined },
      { metadata: {} },
      { metadata: { mealdeckReference: "foreign" } },
      { vendorOrderId: "Another order" },
    ]) {
      const result = await lookupJustEatGoDelivery(
        jetReference,
        jetConfig,
        transport({ ...jetReceipt, ...patch }),
        clock,
      );
      expect(result.outcome).toBe("uncertain");
      expect(result.providerBookingId).toBeNull();
    }
    const result = await lookupJustEatGoDelivery(
      { ...jetReference, providerBookingId: "jet_bound_order" },
      jetConfig,
      transport(jetReceipt),
      clock,
    );
    expect(result.reason).toBe("binding_mismatch");
  });

  test("offers, confirmed couriers, delivery, cancellation failures and returns stay distinct", async () => {
    for (const [status, expected] of Object.entries({
      UNASSIGNED: "created",
      ASSIGNED: "created",
      IN_TRANSIT_TO_COLLECT: "pickup",
      ARRIVED_TO_COLLECT: "pickup",
      COLLECTED: "dropoff",
      IN_TRANSIT_TO_DELIVER: "dropoff",
      ARRIVED_TO_DELIVER: "dropoff",
      DELIVERED: "delivered",
      RETURN_INITIATED: "returning",
      CANCELLED: "cancelled",
      UNKNOWN: "unknown",
      CANCELLATION_FAILURE: "unknown",
    })) {
      const result = await lookupJustEatGoDelivery(
        jetReference,
        jetConfig,
        transport({ ...jetReceipt, status }),
        clock,
      );
      expect(result.outcome).toBe(expected === "unknown" ? "uncertain" : "verified");
      expect(result.providerBookingId).toBe("jet_original_order");
      expect(result.providerStatus).toBe(expected);
    }
  });

  test("a separate return job cannot provide customer handover or completion evidence", async () => {
    for (const status of ["IN_TRANSIT_TO_COLLECT", "COLLECTED", "DELIVERED", "CANCELLED"]) {
      const calls: Call[] = [];
      const result = await lookupJustEatGoDelivery(
        { ...jetReference, providerBookingId: "jet_original_order" },
        jetConfig,
        transport(
          {
            ...jetReceipt,
            status,
            deliveryId: "separate_return_logistics_job",
            deliveryProperties: { isReturn: true, reasonForReturn: "private address details" },
          },
          200,
          calls,
        ),
        clock,
      );
      expect(result).toMatchObject({
        outcome: "uncertain",
        providerStatus: "unknown",
        reason: "return_job_observed",
        providerBookingId: "jet_original_order",
      });
      expect(calls).toHaveLength(1);
      expect(calls[0]?.init.method).toBe("GET");
      expect(calls[0]?.url).toContain("/status/request_frozen_quote");
      expect(JSON.stringify(result)).not.toContain("separate_return");
      expect(JSON.stringify(result)).not.toContain("private address");
    }
    expect(
      await lookupJustEatGoDelivery(
        jetReference,
        jetConfig,
        transport({
          ...jetReceipt,
          status: "DELIVERED",
          deliveryProperties: { isReturn: true },
        }),
        clock,
      ),
    ).toMatchObject({
      outcome: "uncertain",
      providerStatus: "unknown",
      reason: "return_job_observed",
      providerBookingId: "jet_original_order",
    });
    expect(
      await lookupJustEatGoDelivery(
        jetReference,
        jetConfig,
        transport({ ...jetReceipt, status: "DELIVERED", deliveryProperties: { isReturn: false } }),
        clock,
      ),
    ).toMatchObject({ outcome: "verified", providerStatus: "delivered" });
  });

  test("malformed return flags and simulator-only statuses cannot expand GET authority", async () => {
    for (const deliveryProperties of [null, {}, { isReturn: "false" }, { isReturn: 0 }]) {
      expect(
        await lookupJustEatGoDelivery(
          jetReference,
          jetConfig,
          transport({ ...jetReceipt, status: "DELIVERED", deliveryProperties }),
          clock,
        ),
      ).toMatchObject({
        outcome: "uncertain",
        providerStatus: "unknown",
        reason: "response_invalid",
      });
    }
    // OpenAPI 1.0.11 defines these for the simulator request, but its live GET
    // response enum does not document them. Do not invent a completion mapping.
    for (const status of ["RETURNED", "IN_TRANSIT_TO_RETURN"]) {
      expect(
        await lookupJustEatGoDelivery(
          jetReference,
          jetConfig,
          transport({ ...jetReceipt, status }),
          clock,
        ),
      ).toMatchObject({
        outcome: "uncertain",
        providerStatus: "unknown",
        reason: "response_invalid",
      });
    }
  });

  test("404, unknown responses and timeouts never create a replacement delivery", async () => {
    for (const status of [404, 401, 403, 429, 500]) {
      const calls: Call[] = [];
      expect(
        (
          await lookupJustEatGoDelivery(
            jetReference,
            jetConfig,
            transport({ message: "private provider error" }, status, calls),
            clock,
          )
        ).outcome,
      ).toBe("uncertain");
      expect(calls).toHaveLength(1);
      expect(calls.every((call) => call.init.method === "GET")).toBe(true);
    }
    const calls: Call[] = [];
    expect(
      (
        await createJustEatGoDelivery(
          { ...jetBody, paymentType: "COD" },
          jetReference,
          jetConfig,
          transport(jetReceipt, 200, calls),
          clock,
        )
      ).outcome,
    ).toBe("rejected");
    expect(calls).toHaveLength(0);
  });
});

describe("bounded and private provider transport", () => {
  test("redirects, wrong content types, malformed UTF-8 and oversized bodies do not verify", async () => {
    const responses = [
      new Response(null, { status: 302, headers: { Location: "https://untrusted.invalid" } }),
      new Response(JSON.stringify(uberReceipt), {
        status: 200,
        headers: { "Content-Type": "text/html" },
      }),
      new Response(new Uint8Array([0xc3, 0x28]), {
        headers: { "Content-Type": "application/json" },
      }),
      Response.json({ ...uberReceipt, untrusted: "x".repeat(70_000) }),
      new Response("{}", {
        headers: { "Content-Type": "application/json", "Content-Length": "99999999" },
      }),
    ];
    for (const response of responses) {
      let calls = 0;
      const fetcher = (async (_url: string, init: RequestInit) => {
        calls++;
        expect(init.redirect).toBe("error");
        return response;
      }) as typeof fetch;
      const result = await createUberDirectDelivery(
        uberBody,
        reference,
        uberConfig,
        fetcher,
        clock,
      );
      expect(result.outcome).toBe("uncertain");
      expect(calls).toBe(1);
      expect(JSON.stringify(result)).not.toContain(uberConfig.accessToken);
      expect(JSON.stringify(result)).not.toContain(request.dropoff.name);
    }
  });
});
