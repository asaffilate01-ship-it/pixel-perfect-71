import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { launchMenuBrands } from "../src/lib/launch-menu-catalogue";
import {
  CheckoutProblem,
  checkoutModifierId,
  checkoutPayInput,
  normaliseCheckoutSelection,
} from "../src/lib/mealdeck-checkout-selection";
import { openingOfferDiscountPence, parseKerbsideVehicle } from "../src/lib/mealdeck-opening-offer";
import { customerOrderElapsedMinutes } from "../src/lib/mealdeck-customer-order-timing";
import { paymentErrorResponse } from "../src/lib/mealdeck-payment-server-core";
import {
  readOnlineCheckoutStatus,
  handleOnlineCheckoutRequest,
} from "../src/lib/mealdeck-online-checkout.server";
import {
  readMealDeckStripeConfig,
  safeStripeCheckoutUrl,
  StripeProviderHttpProblem,
  stripeRequest,
  stripeSessionParameters,
  verifiedStripeEvent,
  verifyStripeSignature,
  type MealDeckStripeConfig,
  type PreparedStripeOrder,
} from "../src/lib/mealdeck-stripe.server";
import { launchModifierDatabaseId } from "../deploy/mealdeck/catalogue-import.mjs";

const tenant = "00000000-0000-4000-8000-000000000001";
const orderId = "00000000-0000-4000-8000-000000000002";
const quoteId = "00000000-0000-4000-8000-000000000003";
const skorch = launchMenuBrands.find((brand) => brand.id === "skorch-burgers")!;
const ace = skorch.sections
  .flatMap((section) => section.items)
  .find((item) => item.name === "The Ace")!;
const mojito = launchMenuBrands.find((brand) => brand.id === "moktl")!.sections[0]!.items[0]!;
const base = () => ({
  action: "quote",
  fulfilment: "pickup",
  picks: [{ brandId: skorch.id, itemId: ace.id, quantity: 1, selections: {} }],
  packing: { cutleryRequested: false, separateBags: false, bagCount: 1, allocations: [] },
});

describe("actual menu selection and optional numbered packing", () => {
  test("customer time starts at verified payment and advances independently of the device clock", () => {
    // A Checkout session may have been pending for 35 minutes before payment.
    const paidAt = "2026-11-05T18:35:00.000Z";
    const serverNow = "2026-11-05T18:36:10.000Z";
    expect(customerOrderElapsedMinutes(paidAt, serverNow)).toBe(1);
    expect(customerOrderElapsedMinutes(paidAt, serverNow, 50_000)).toBe(2);
    expect(customerOrderElapsedMinutes(null, serverNow)).toBeNull();
    expect(customerOrderElapsedMinutes("invalid", serverNow)).toBeNull();
    expect(customerOrderElapsedMinutes(paidAt, "2026-11-05T18:34:00.000Z")).toBe(0);
  });
  test("derives stable database IDs identical to the reviewed importer", () => {
    for (const kind of ["group", "option"] as const)
      expect(checkoutModifierId(tenant, kind, "skorch-burgers-make-it-a-meal")).toBe(
        launchModifierDatabaseId(tenant, kind, "skorch-burgers-make-it-a-meal"),
      );
    expect(() => checkoutModifierId("wrong", "group", "valid-id")).toThrow();
  });
  test("rejects prices, destination/identity injections, delivery and unknown selections", () => {
    for (const extra of [
      { totalPence: 1 },
      { customerId: tenant },
      { address: {} },
      { location: "stalbans" },
    ])
      expect(() => normaliseCheckoutSelection({ ...base(), ...extra }, tenant)).toThrow();
    expect(() =>
      normaliseCheckoutSelection({ ...base(), fulfilment: "delivery" }, tenant),
    ).toThrow();
    expect(() =>
      normaliseCheckoutSelection(
        {
          ...base(),
          picks: [{ ...base().picks[0], selections: { "invented-group": ["free-burger"] } }],
        },
        tenant,
      ),
    ).toThrow();
  });
  test("only kerbside needs car make, colour and exactly four registration characters", () => {
    expect(parseKerbsideVehicle({ make: "VW", colour: "Blue", registrationLast4: "4abc" })).toEqual(
      { make: "VW", colour: "Blue", registrationLast4: "4ABC" },
    );
    expect(
      parseKerbsideVehicle({ make: "VW", colour: "Blue", registrationLast4: "AB12ABC" }),
    ).toBeNull();
    expect(
      parseKerbsideVehicle({
        make: "VW",
        colour: "Blue",
        registrationLast4: "4ABC",
        fullRegistration: "AB12ABC",
      }),
    ).toBeNull();
    expect(() => normaliseCheckoutSelection({ ...base(), fulfilment: "curbside" }, tenant)).toThrow(
      /car make/,
    );
    expect(() =>
      normaliseCheckoutSelection(
        { ...base(), vehicle: { make: "VW", colour: "Blue", registrationLast4: "4ABC" } },
        tenant,
      ),
    ).toThrow(/only needed/);
  });
  test("pack together defaults to one bag with all purchased quantities, no cutlery charge", () => {
    const one = normaliseCheckoutSelection(base(), tenant);
    expect(one.packingPlan).toEqual({
      version: 1,
      separateBags: false,
      cutleryRequested: false,
      bags: [{ number: 1, allocations: [{ lineId: "line-1", quantity: 1 }] }],
    });
    const cutlery = normaliseCheckoutSelection(
      { ...base(), packing: { ...base().packing, cutleryRequested: true } },
      tenant,
    );
    expect(cutlery.lines).toEqual(one.lines);
    expect(cutlery.requestHash).not.toBe(one.requestHash);
  });
  test("special requests bind the reviewed quote without changing money choices or legacy blank hashes", () => {
    const original = normaliseCheckoutSelection(base(), tenant);
    for (const notes of [undefined, "", " \r\n\t\u3000"])
      expect(normaliseCheckoutSelection({ ...base(), notes }, tenant)).toEqual(original);
    const saved = normaliseCheckoutSelection(
      { ...base(), notes: "  No onions\r\nSauce on the side 🍋  " },
      tenant,
    );
    expect(saved.notes).toBe("No onions\nSauce on the side 🍋");
    expect(saved.lines).toEqual(original.lines);
    expect(saved.packingPlan).toEqual(original.packingPlan);
    expect(saved.requestHash).not.toBe(original.requestHash);
    expect(normaliseCheckoutSelection({ ...base(), notes: saved.notes }, tenant).requestHash).toBe(
      saved.requestHash,
    );
    expect(
      normaliseCheckoutSelection({ ...base(), notes: "Keep the onions" }, tenant).requestHash,
    ).not.toBe(saved.requestHash);
    for (const notes of ["x".repeat(1001), "No\u001b onions", "Hide\u202e words", "\uD800"])
      expect(() => normaliseCheckoutSelection({ ...base(), notes }, tenant)).toThrow(
        /1,000 characters of plain text/,
      );
    expect(() =>
      normaliseCheckoutSelection({ ...base(), notes: { totalPence: 1 } }, tenant),
    ).toThrow(CheckoutProblem);
    expect(
      checkoutPayInput.safeParse({
        action: "pay",
        quoteId,
        attemptId: tenant,
        reviewConfirmed: true,
        notes: "Changed after review",
      }).success,
    ).toBe(false);
  });
  test("ordinary checkout cannot inject room participant names or named packing snapshots", () => {
    for (const extra of [
      { name: "Amer" },
      { participantName: "Amer" },
      { bags: [{ number: 1, name: "Amer", allocations: [{ lineId: "line-1", quantity: 1 }] }] },
      { allocations: [{ lineId: "line-1", bag: 1, quantity: 1, name: "Amer" }] },
    ])
      expect(() =>
        normaliseCheckoutSelection({ ...base(), packing: { ...base().packing, ...extra } }, tenant),
      ).toThrow();
    expect(() =>
      normaliseCheckoutSelection({ ...base(), participantName: "Amer" }, tenant),
    ).toThrow();
  });
  test("split quantities are exact and a linked cross-brand extra follows its parent in each bag", () => {
    const input = {
      ...base(),
      picks: [
        {
          ...base().picks[0],
          quantity: 3,
          crossSelections: [{ slot: "drink", mode: "extra", brandId: "moktl", itemId: mojito.id }],
        },
      ],
      packing: {
        cutleryRequested: true,
        separateBags: true,
        bagCount: 2,
        allocations: [
          { lineId: "line-1", bag: 1, quantity: 1 },
          { lineId: "line-1", bag: 2, quantity: 2 },
        ],
      },
    };
    const result = normaliseCheckoutSelection(input, tenant);
    expect(result.lines.find((line) => line.parentLineId)?.lineId).toBe("line-1-extra-drink");
    expect(result.packingPlan.bags[1]?.allocations).toEqual([
      { lineId: "line-1", quantity: 2 },
      { lineId: "line-1-extra-drink", quantity: 2 },
    ]);
    for (const allocations of [
      input.packing.allocations.slice(0, 1),
      [...input.packing.allocations, input.packing.allocations[0]],
      [{ lineId: "line-2", bag: 1, quantity: 3 }],
    ])
      expect(() =>
        normaliseCheckoutSelection(
          { ...input, packing: { ...input.packing, allocations } },
          tenant,
        ),
      ).toThrow();
    expect(() =>
      normaliseCheckoutSelection({ ...input, packing: { ...input.packing, bagCount: 3 } }, tenant),
    ).toThrow(/every numbered bag/);
  });
  test("selects a server-derived Tavo flavour/portion matrix option, never a submitted variant", () => {
    const brand = launchMenuBrands.find((entry) => entry.id === "tavo-chicken")!;
    const item = brand.sections
      .flatMap((section) => section.items)
      .find((entry) => entry.priceVariants)!;
    for (const variant of item.priceVariants!) {
      const selections = Object.fromEntries(
        Object.entries(variant.selections).map(([group, option]) => [group, [option]]),
      );
      const result = normaliseCheckoutSelection(
        { ...base(), picks: [{ brandId: brand.id, itemId: item.id, quantity: 1, selections }] },
        tenant,
      );
      expect(result.lines[0]?.modifiers.filter((modifier) => modifier.kind === "variant")).toEqual([
        {
          groupId: checkoutModifierId(tenant, "group", variant.groupId),
          optionId: checkoutModifierId(tenant, "option", variant.optionId),
          kind: "variant",
        },
      ]);
      expect(() =>
        normaliseCheckoutSelection(
          {
            ...base(),
            picks: [
              {
                brandId: brand.id,
                itemId: item.id,
                quantity: 1,
                selections: { ...selections, [variant.groupId]: [variant.optionId] },
              },
            ],
          },
          tenant,
        ),
      ).toThrow();
    }
  });
  test("requires included can unless a named replacement is selected, and blocks unavailable milkshake", () => {
    const mealGroup = skorch.optionGroups.find(
      (group) => group.id === "skorch-burgers-make-it-a-meal",
    )!;
    const selections = { [mealGroup.id]: [mealGroup.options[0]!.id] };
    expect(() =>
      normaliseCheckoutSelection(
        { ...base(), picks: [{ ...base().picks[0], selections }] },
        tenant,
      ),
    ).toThrow(/finish your meal choices/);
    const result = normaliseCheckoutSelection(
      {
        ...base(),
        picks: [
          {
            ...base().picks[0],
            selections,
            crossSelections: [
              { slot: "drink", mode: "upgrade", brandId: "moktl", itemId: mojito.id },
            ],
          },
        ],
      },
      tenant,
    );
    expect(result.lines[0]?.modifiers.filter((modifier) => modifier.kind === "cross")).toHaveLength(
      1,
    );
    const upgrades = skorch.optionGroups.find(
      (group) => group.id === "skorch-burgers-meal-upgrades",
    )!;
    const milkshake = upgrades.options.find((option) => option.id.includes("milkshake"))!;
    expect(() =>
      normaliseCheckoutSelection(
        {
          ...base(),
          picks: [
            { ...base().picks[0], selections: { ...selections, [upgrades.id]: [milkshake.id] } },
          ],
        },
        tenant,
      ),
    ).toThrow();
  });
  test("whole-order 30% discount rounds once and no order minimum is imposed", () => {
    expect(openingOfferDiscountPence(100)).toBe(30);
    expect(openingOfferDiscountPence(399)).toBe(120);
    expect(openingOfferDiscountPence(1098)).toBe(329);
    expect(openingOfferDiscountPence(1)).toBe(0);
    expect(() => openingOfferDiscountPence(3.5)).toThrow();
  });
  test("pay request needs an explicit final order review acknowledgment", () => {
    const input = { action: "pay", quoteId, attemptId: tenant };
    expect(checkoutPayInput.safeParse(input).success).toBe(false);
    expect(checkoutPayInput.safeParse({ ...input, reviewConfirmed: false }).success).toBe(false);
    expect(checkoutPayInput.safeParse({ ...input, reviewConfirmed: true }).success).toBe(true);
  });
});

const config: MealDeckStripeConfig = {
  secretKey: "sk_test_" + "a".repeat(30),
  webhookSecret: "whsec_" + "b".repeat(30),
  accountId: "acct_MealDeckTest",
  livemode: false,
};
const prepared: PreparedStripeOrder = {
  orderId,
  quoteId,
  totalPence: 279,
  grossPence: 399,
  discountPence: 120,
  currency: "gbp",
  email: "fixture@example.invalid",
  fulfilment: "pickup",
  sessionId: null,
  sessionUrl: null,
  expiresAt: new Date(Date.now() + 35 * 60_000).toISOString(),
  requestHash: "a".repeat(64),
  lines: [{ name: "The Ace", quantity: 1, line_pence: 399 }],
};
const event = {
  id: "evt_verified",
  type: "checkout.session.completed",
  livemode: false,
  data: { object: { id: "cs_test_verified" } },
};
const metadata = {
  source: "mealdeck",
  mealdeck_order_id: orderId,
  mealdeck_quote_id: quoteId,
  mealdeck_request_hash: "a".repeat(64),
};
const session = {
  id: "cs_test_verified",
  mode: "payment",
  status: "complete",
  payment_status: "paid",
  amount_total: 279,
  currency: "gbp",
  livemode: false,
  client_reference_id: orderId,
  metadata,
  payment_intent: {
    id: "pi_verified",
    livemode: false,
    status: "succeeded",
    amount_received: 279,
    currency: "gbp",
    metadata,
    latest_charge: {
      livemode: false,
      paid: true,
      captured: true,
      status: "succeeded",
      currency: "gbp",
      amount: 279,
      amount_captured: 279,
      amount_refunded: 0,
      disputed: false,
    },
  },
};
function signed(value: unknown, timestamp = Math.floor(Date.now() / 1000)) {
  const body = JSON.stringify(value);
  return {
    body,
    header: `t=${timestamp},v1=${createHmac("sha256", config.webhookSecret)
      .update(timestamp + "." + body)
      .digest("hex")}`,
  };
}
const fetchFixture = (change?: (value: typeof session) => unknown) =>
  (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/account"))
      return Response.json({ id: config.accountId, charges_enabled: true });
    if (url.includes("/events/")) return Response.json(event);
    if (url.includes("/checkout/sessions/"))
      return Response.json(change ? change(structuredClone(session)) : session);
    throw new Error("Unexpected external call " + url);
  }) as typeof fetch;

describe("Stripe server boundaries", () => {
  test("provider reads and writes cannot follow redirects or forward the payment key", async () => {
    for (const options of [
      undefined,
      { body: new URLSearchParams({ mode: "payment" }), idempotencyKey: "fixture-attempt" },
    ]) {
      for (const providerStatus of [200, 301, 302, 303, 307, 308]) {
        const path = options ? "checkout/sessions" : "account";
        const providerResponse = Response.json(
          { id: "fixture-provider-result" },
          {
            status: providerStatus,
            headers: { Location: "https://untrusted.example.invalid/collect" },
          },
        );
        const requests: Request[] = [];
        const fetcher = (async (input, init) => {
          const request = new Request(input, init);
          requests.push(request);
          // This is the supported Workers mode that returns 3xx without any
          // automatic second request, even when Location changes the origin.
          expect(request.redirect).toBe("manual");
          return providerResponse;
        }) as typeof fetch;
        let result: unknown;
        let failure: unknown;
        try {
          result = await stripeRequest(config, path, fetcher, options);
        } catch (error) {
          failure = error;
        }
        expect(requests).toHaveLength(1);
        const request = requests[0]!;
        expect(request.url).toBe("https://api.stripe.com/v1/" + path);
        expect(request.method).toBe(options ? "POST" : "GET");
        expect(request.headers.get("Authorization")).toBe("Bearer " + config.secretKey);
        expect(request.headers.get("Idempotency-Key")).toBe(options?.idempotencyKey ?? null);
        expect(await request.text()).toBe(options?.body.toString() ?? "");
        if (providerStatus === 200) {
          expect(failure).toBeUndefined();
          expect(result).toEqual({ id: "fixture-provider-result" });
        } else {
          expect(result).toBeUndefined();
          expect(failure).toBeInstanceOf(StripeProviderHttpProblem);
          expect((failure as StripeProviderHttpProblem).providerStatus).toBe(providerStatus);
          expect(providerResponse.bodyUsed).toBe(false);
          const customerResponse = paymentErrorResponse(failure);
          expect(customerResponse.status).toBe(503);
          expect(await customerResponse.json()).toEqual({
            error: "payment_service_unavailable",
            message: "Secure payment is temporarily unavailable. Please try again.",
          });
        }
      }
    }
  });
  test("provider HTTP status stays server-only, error bodies stay unread and customer errors stay generic", async () => {
    for (const providerStatus of [401, 403, 429, 500, 503]) {
      const providerResponse = Response.json(
        { error: { message: `private_error_body ${config.secretKey} ${config.accountId}` } },
        { status: providerStatus, headers: { "Request-Id": "private_request_identifier" } },
      );
      let caught: unknown;
      let calls = 0;
      try {
        await stripeRequest(config, "account", (async () => {
          calls++;
          return providerResponse;
        }) as typeof fetch);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(StripeProviderHttpProblem);
      expect(caught).toBeInstanceOf(CheckoutProblem);
      if (!(caught instanceof StripeProviderHttpProblem))
        throw new Error("Expected safe Stripe HTTP failure");
      expect(caught.providerStatus).toBe(providerStatus);
      expect(caught.status).toBe(503);
      expect(caught.code).toBe("payment_service_unavailable");
      expect(caught.message).toBe("Secure payment is temporarily unavailable. Please try again.");
      expect(providerResponse.bodyUsed).toBe(false);
      expect(calls).toBe(1);
      for (const property of ["request", "response", "headers", "body", "cause"])
        expect(Object.hasOwn(caught, property)).toBe(false);
      const customerResponse = paymentErrorResponse(caught);
      expect(customerResponse.status).toBe(503);
      expect(customerResponse.headers.get("Cache-Control")).toContain("no-store");
      expect(await customerResponse.json()).toEqual({
        error: "payment_service_unavailable",
        message: "Secure payment is temporarily unavailable. Please try again.",
      });
    }
  });
  test("public keys or mixed live/test secrets never establish readiness", () => {
    expect(
      readMealDeckStripeConfig({ VITE_PAYMENTS_CLIENT_TOKEN: "pk_live_untrusted" }),
    ).toBeNull();
    expect(
      readMealDeckStripeConfig({
        MEALDECK_STRIPE_SECRET_KEY: config.secretKey,
        MEALDECK_STRIPE_WEBHOOK_SECRET: config.webhookSecret,
        MEALDECK_STRIPE_ACCOUNT_ID: config.accountId,
        MEALDECK_STRIPE_MODE: "live",
      }),
    ).toBeNull();
  });
  test("Stripe collects the reviewed website fee once, with no independent shipping charge", () => {
    const delivery = { ...prepared, fulfilment: "delivery" as const, roadDelivery: true,
      grossPence: 3000, discountPence: 900, deliveryFeePence: 649, totalPence: 2749 };
    const params = stripeSessionParameters(delivery);
    expect(params.get("line_items[0][price_data][unit_amount]")).toBe("2749");
    expect(params.get("custom_text[submit][message]")).toContain("£6.49");
    expect([...params.keys()].some(k => k.startsWith("shipping_options") || k.startsWith("line_items[1]"))).toBe(false);
    expect(() => stripeSessionParameters({ ...delivery, totalPence: 3398 })).toThrow();
  });
  test("Hosted Checkout uses canonical total, fixed return URLs, card wallets and automatic 3DS without pickup address fields", () => {
    const params = stripeSessionParameters(prepared);
    expect(params.get("line_items[0][price_data][unit_amount]")).toBe("279");
    expect([...params].filter(([key]) => key.startsWith("allowed_payment_method_types"))).toEqual([
      ["allowed_payment_method_types[0]", "card"],
    ]);
    expect([...params.keys()].some((key) => key.startsWith("payment_method_types"))).toBe(false);
    expect(params.get("payment_method_options[card][request_three_d_secure]")).toBe("automatic");
    expect(params.get("success_url")).toBe("https://mealdeck.co.uk/checkout?order=" + orderId);
    expect(
      [...params.keys()].some(
        (key) => key.includes("shipping_address") || key.includes("billing_address"),
      ),
    ).toBe(false);
    expect(params.get("payment_intent_data[metadata][mealdeck_order_id]")).toBe(orderId);
    expect(
      safeStripeCheckoutUrl("https://checkout.stripe.com.evil.invalid/c/pay/cs_test_foo"),
    ).toBeNull();
    expect(safeStripeCheckoutUrl("https://checkout.stripe.com/c/pay/cs_test_foo")).not.toBeNull();
  });
  test("Hosted Checkout charges the capped milkcake quote once, including all discounts", () => {
    const promotion = {
      id: "sunday-milk-cake-20261108",
      finalUnitPence: 99,
      regularUnitPence: 399,
      maximumQuantityPerOrder: 1,
      eligibleQuantity: 1,
      discountPence: 300,
      discountIncluded: true,
      startsAt: "2026-11-08T15:00:00Z",
      endsAt: "2026-11-08T23:00:00Z",
    };
    for (const [quantity, totalPence] of [
      [1, 99],
      [2, 378],
      [3, 658],
    ] as const) {
      const params = stripeSessionParameters({
        ...prepared,
        grossPence: 399 * quantity,
        discountPence: 399 * quantity - totalPence,
        totalPence,
        lines: [
          {
            name: "Oreo Milkcake",
            quantity,
            base_unit_pence: 399,
            line_pence: 399 * quantity,
            promotion,
          },
        ],
      });
      expect(params.get("line_items[0][price_data][unit_amount]")).toBe(String(totalPence));
      expect(params.get("line_items[0][quantity]")).toBe("1");
      expect(params.get("line_items[0][price_data][product_data][description]")).toContain(
        "One milkcake per order is 99p after the 30% discount",
      );
      expect([...params.keys()].some((key) => /discount|coupon|promotion_code/.test(key))).toBe(
        false,
      );
    }

    const mixed = stripeSessionParameters({
      ...prepared,
      grossPence: 1798,
      discountPence: 720,
      totalPence: 1078,
      lines: [
        { name: "Oreo Milkcake", quantity: 1, base_unit_pence: 399, line_pence: 399, promotion },
        { name: "Biscoff Milkcake", quantity: 1, base_unit_pence: 399, line_pence: 399 },
        { name: "Other eligible food", quantity: 1, line_pence: 1000 },
      ],
    });
    expect(mixed.get("line_items[0][price_data][unit_amount]")).toBe("1078");
    expect(mixed.get("line_items[0][price_data][product_data][description]")).toContain(
      "30% discount on the remaining items",
    );
    expect([...mixed.keys()].some((key) => /discount|coupon|promotion_code/.test(key))).toBe(false);

    const unverified = stripeSessionParameters({
      ...prepared,
      lines: [
        {
          ...prepared.lines[0]!,
          base_unit_pence: 399,
          promotion: { ...promotion, eligibleQuantity: 2 },
        },
      ],
    });
    expect(unverified.get("line_items[0][price_data][product_data][description]")).not.toContain(
      "One milkcake per order is 99p",
    );
  });
  test("signature checks bind raw bytes, timestamp and secret with replay tolerance", () => {
    const { body, header } = signed(event);
    expect(verifyStripeSignature(body, header, config.webhookSecret)).toBe(true);
    expect(verifyStripeSignature(body + " ", header, config.webhookSecret)).toBe(false);
    expect(verifyStripeSignature(body, header, "whsec_wrong")).toBe(false);
    expect(verifyStripeSignature(body, header + ",t=1000000000", config.webhookSecret)).toBe(false);
    const expired = signed(event, Math.floor(Date.now() / 1000) - 301);
    expect(verifyStripeSignature(expired.body, expired.header, config.webhookSecret)).toBe(false);
  });
  test("verified webhook independently fetches provider event and captured payment before narrow RPC data", async () => {
    const { body, header } = signed(event);
    const result = await verifiedStripeEvent(body, header, config, fetchFixture());
    expect(result).toMatchObject({
      p_order: orderId,
      p_captured: 279,
      p_refunded: 0,
      p_disputed: false,
      p_session: "cs_test_verified",
      p_intent: "pi_verified",
      p_account: config.accountId,
    });
    for (const change of [
      (s: typeof session) => ({ ...s, payment_status: "unpaid" }),
      (s: typeof session) => ({ ...s, status: "open" }),
      (s: typeof session) => ({ ...s, amount_total: 1 }),
      (s: typeof session) => ({ ...s, livemode: true }),
      (s: typeof session) => ({
        ...s,
        payment_intent: { ...s.payment_intent, status: "requires_action" },
      }),
      (s: typeof session) => ({
        ...s,
        payment_intent: {
          ...s.payment_intent,
          latest_charge: { ...s.payment_intent.latest_charge, captured: false },
        },
      }),
    ])
      await expect(verifiedStripeEvent(body, header, config, fetchFixture(change))).rejects.toThrow(
        /could not be verified/,
      );
  });
  test("forged webhooks never contact Stripe and other merchant activity is ignored", async () => {
    let calls = 0;
    await expect(
      verifiedStripeEvent("{}", "wrong", config, (async () => {
        calls++;
        return Response.json({});
      }) as typeof fetch),
    ).rejects.toThrow(/signature/);
    expect(calls).toBe(0);
    const { body, header } = signed(event);
    expect(
      await verifiedStripeEvent(
        body,
        header,
        config,
        fetchFixture((s) => ({ ...s, metadata: { source: "another-app" } })),
      ),
    ).toBeNull();
  });
  test("verified events still reconcile when the account stops accepting new charges", async () => {
    const { body, header } = signed(event);
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith("/account")
        ? Response.json({ id: config.accountId, charges_enabled: false })
        : fetchFixture()(input, init)) as typeof fetch;
    expect((await verifiedStripeEvent(body, header, config, fetcher))?.p_captured).toBe(279);
  });
  test("an unconfigured site shows no invented opening dates and rejects checkout instead of accepting payment flags", async () => {
    const status = await readOnlineCheckoutStatus({});
    expect(status.available).toBe(false);
    expect(status.openingOffer.status).toBe("unscheduled");
    const result = await handleOnlineCheckoutRequest(
      new Request("https://mealdeck.co.uk/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paid: true }),
      }),
      {},
    );
    expect(result.status).toBe(503);
    expect(result.headers.get("Cache-Control")).toContain("no-store");
  });
});
