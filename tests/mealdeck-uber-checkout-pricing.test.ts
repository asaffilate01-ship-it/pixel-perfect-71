import { describe, expect, test } from "bun:test";
import {
  prepareUberCheckoutFunding,
  roadFunding,
  readUberCheckoutFunding,
  revalidateUberCheckoutFunding,
  type CanonicalUberCheckout,
} from "../src/lib/mealdeck-uber-checkout-pricing.server";
import type { MealDeckRuntimeEnv } from "../src/lib/mealdeck-runtime-config";

const uid = (n: number) => "11000000-0000-4000-8000-" + String(n).padStart(12, "0");
const at = "2026-12-09T15:00:00.000Z";
const now = Date.parse(at);
const order: CanonicalUberCheckout = {
  tenantId: uid(1), locationId: uid(2), checkoutQuoteId: uid(3),
  requestHash: "a".repeat(64),
  deliveryAddress: { postcode: "LU1 1BU", doorNumber: "2", roadName: "Fixture Lane", addressLine2: "" },
  distanceMetres: 2000, foodAfterDiscountPence: 1000, fulfilmentAtIso: at,
};
const env = (): MealDeckRuntimeEnv => ({
  MEALDECK_SUPABASE_URL: "https://bookingfixture.supabase.co",
  MEALDECK_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_booking_fixture_public",
  MEALDECK_CHECKOUT_SERVER_KEY: "sb_secret_booking_fixture_private",
  MEALDECK_TENANT_ID: order.tenantId,
  MEALDECK_LUTON_LOCATION_ID: order.locationId,
  MEALDECK_SMART_DELIVERY_ENABLED: "true",
  MEALDECK_SMART_DELIVERY_APPROVAL: "signed-off",
  MEALDECK_SMART_DELIVERY_CONFIG: JSON.stringify({
    policy: { maximumCostPence: 800, maximumPickupMinutes: 20,
      maximumDeliveryMinutes: 60, maximumQuoteAgeSeconds: 120, minQuoteValiditySeconds: 20 },
    pickup: { name: "Fixture kitchen", addressLines: ["1 Fixture Road"], city: "Luton",
      postalCode: "LU4 8NU", country: "GB", phoneNumber: "+441234567890" },
    deliveryCity: "Luton", preparationMinutes: 5, ownFleet: null,
  }),
  MEALDECK_UBER_DIRECT_CHECKOUT_ENABLED: "true",
  MEALDECK_UBER_DIRECT_CHECKOUT_APPROVAL: "signed-off",
  MEALDECK_UBER_DIRECT_APPROVAL: "signed-off",
  MEALDECK_UBER_DIRECT_ALL_IN_PRICE_APPROVAL: "signed-off",
  MEALDECK_UBER_DIRECT_CUSTOMER_ID: "cus_fixture",
  MEALDECK_UBER_DIRECT_CLIENT_ID: "fixture_client",
  MEALDECK_UBER_DIRECT_CLIENT_SECRET: "fixture_secret",
  MEALDECK_UBER_DIRECT_CHECKOUT_FUNDING: "subsidised",
  MEALDECK_UBER_DIRECT_CHECKOUT_MAX_COST_PENCE: "600",
  MEALDECK_UBER_DIRECT_CHECKOUT_MAX_MERCHANT_PENCE: "500",
  MEALDECK_UBER_DIRECT_CHECKOUT_SUBSIDY_PENCE: "200",
  MEALDECK_UBER_DIRECT_CHECKOUT_POLICY_VERSION: "fixture-v1",
});
const quote = { kind: "delivery_quote", id: "dqt_fixture", created: at,
  expires: "2026-12-09T15:15:00.000Z", fee: 500, currency: "gbp",
  currency_type: "GBP", duration: 30, pickup_duration: 10, dropoff_eta: "2026-12-09T15:30:00Z" };
function harness(overrides: Record<string, unknown> = {}) {
  const paths: string[] = [];
  const fetcher = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    paths.push(url.pathname);
    if (url.hostname === "auth.uber.com") return Response.json({
      access_token: "synthetic_token_1234567890", token_type: "Bearer", expires_in: 3600,
    });
    if (url.hostname === "api.uber.com" && url.pathname.endsWith("/delivery_quotes"))
      return Response.json({ ...quote, ...overrides });
    throw new Error("Unexpected network request");
  }) as typeof fetch;
  return { paths, fetcher };
}
const prepare = (h: ReturnType<typeof harness>, canonical = order, settings = env()) =>
  prepareUberCheckoutFunding(canonical, settings, h.fetcher, () => now);

describe("Server-controlled Uber checkout funding contract", () => {
  test("OFF, missing all-in approval, wrong scope, out of area, low food and bad cap fail before network", async () => {
    for (const settings of [{}, { ...env(), MEALDECK_UBER_DIRECT_ALL_IN_PRICE_APPROVAL: "" },
      { ...env(), MEALDECK_UBER_DIRECT_CHECKOUT_MAX_COST_PENCE: "10.5" }]) {
      const h = harness();
      expect(await prepare(h, order, settings)).toBeNull();
      expect(h.paths).toHaveLength(0);
    }
    for (const canonical of [{ ...order, tenantId: uid(9) }, { ...order, distanceMetres: 4001 },
      { ...order, foodAfterDiscountPence: 999 }]) {
      const h = harness();
      expect(await prepare(h, canonical)).toBeNull();
      expect(h.paths).toHaveLength(0);
    }
    expect(readUberCheckoutFunding({ ...env(), MEALDECK_UBER_DIRECT_CHECKOUT_SUBSIDY_PENCE: "501" })).toBeNull();
  });
  test("all three modes use a single trusted quote and exact pence", async () => {
    for (const [funding, delivery, merchant] of [
      ["customer_funded", 500, 0], ["merchant_funded", 0, 500], ["subsidised", 300, 200],
    ] as const) {
      const h = harness(), settings = { ...env(), MEALDECK_UBER_DIRECT_CHECKOUT_FUNDING: funding };
      const result = await prepare(h, order, settings);
      expect(result).toMatchObject({ customerDeliveryPence: delivery, merchantCourierPence: merchant,
        payablePence: 1000 + delivery, policyVersion: "fixture-v1" });
      expect(h.paths).toEqual(["/oauth/v2/token", "/v1/customers/cus_fixture/delivery_quotes"]);
      expect(result && revalidateUberCheckoutFunding(order, result, settings, now)).toBe(true);
    }
  });
  test("expiry, over-budget, untrusted currency and merchant cap reject", async () => {
    for (const response of [{ expires: at }, { fee: 601 }, { currency_type: "USD" },
      { duration: 90 }]) expect(await prepare(harness(response))).toBeNull();
    expect(await prepare(harness(), order, { ...env(), MEALDECK_UBER_DIRECT_CHECKOUT_MAX_MERCHANT_PENCE: "199" })).toBeNull();
  });
  test("prepayment revalidation rejects changed price, food, address, cart, policy, account or expiry", async () => {
    const h = harness(), snapshot = await prepare(h);
    if (!snapshot) throw new Error("Missing fixture snapshot");
    expect(revalidateUberCheckoutFunding(order, snapshot, env(), now)).toBe(true);
    for (const canonical of [{ ...order, requestHash: "b".repeat(64) },
      { ...order, foodAfterDiscountPence: 1100 },
      { ...order, deliveryAddress: { ...order.deliveryAddress as object, doorNumber: "3" } },
      { ...order, checkoutQuoteId: uid(4) }])
      expect(revalidateUberCheckoutFunding(canonical, snapshot, env(), now)).toBe(false);
    for (const settings of [{ ...env(), MEALDECK_UBER_DIRECT_CHECKOUT_POLICY_VERSION: "fixture-v2" },
      { ...env(), MEALDECK_UBER_DIRECT_CUSTOMER_ID: "cus_other" },
      { ...env(), MEALDECK_UBER_DIRECT_CHECKOUT_ENABLED: "false" }])
      expect(revalidateUberCheckoutFunding(order, snapshot, settings, now)).toBe(false);
    expect(revalidateUberCheckoutFunding(order, { ...snapshot, payablePence: 1000 }, env(), now)).toBe(false);
    expect(revalidateUberCheckoutFunding(order, snapshot, env(), now + 15 * 60_000)).toBe(false);
    expect(h.paths).toHaveLength(2);
  });
});

import { roadBand } from "../src/lib/mealdeck-road-delivery";
import { roadDistance } from "../src/lib/mealdeck-road-route.server";

function roadSettings() {
  const settings = env();
  const smart = JSON.parse(settings["MEALDECK_SMART_DELIVERY_CONFIG"]!);
  smart.policy.maximumCostPence = 840;
  return { ...settings, MEALDECK_GOOGLE_ROUTES_KEY: "server-only-fixture",
    MEALDECK_SMART_DELIVERY_CONFIG: JSON.stringify(smart),
    MEALDECK_UBER_DIRECT_CHECKOUT_FUNDING: "road_bands",
    MEALDECK_UBER_DIRECT_CHECKOUT_MAX_COST_PENCE: "840",
    MEALDECK_UBER_DIRECT_CHECKOUT_MAX_MERCHANT_PENCE: "840" };
}

describe("Luton website delivery", () => {
  test("each whole-metre boundary, free threshold and gross cost", () => {
    for (const [start,end,fee,cost] of [[1,1609,449,576],[1610,2414,549,642],
      [2415,3218,649,708],[3219,4023,699,774],[4024,4828,749,840]] as const) {
      for (const distance of [start,end]) {
        expect(roadFunding(distance,1499,cost)).toBeNull();
        expect(roadFunding(distance,1500,cost)?.payablePence).toBe(1500+fee);
        expect(roadFunding(distance,4999,cost)?.merchantCourierPence).toBe(cost-fee);
        expect(roadFunding(distance,5000,cost)).toEqual({ payablePence: 5000,
          customerDeliveryPence: 0, foodPence: 5000, merchantCourierPence: cost });
        expect(roadFunding(distance,5001,cost-1)).toBeNull();
      }
    }
    for (const bad of [-1,0,1.5,4829,Infinity,NaN]) expect(roadBand(bad)).toBeNull();
  });
  test("server sends full UK addresses by road and fails closed on malformed routes", async () => {
    const settings = roadSettings();
    for (const [distance,expected] of [[4828,4828],[4829,"outside"],[0,null],[null,null]] as const) {
      const fetcher: typeof fetch = async (url, options) => {
        expect(String(url)).toBe("https://routes.googleapis.com/directions/v2:computeRoutes");
        const body = JSON.parse(String(options?.body));
        expect(body.origin.address).toContain("1 Fixture Road");
        expect(body.destination.address).toContain("2 Fixture Lane");
        expect(body.travelMode).toBe("DRIVE");
        return Response.json({routes:[{distanceMeters:distance}]});
      };
      expect(await roadDistance(order.deliveryAddress, settings, fetcher)).toBe(expected);
    }
    expect(await roadDistance(order.deliveryAddress, settings, async () => { throw Error(); })).toBeNull();
    expect(await roadDistance(order.deliveryAddress, {}, async () => Response.json({}))).toBeNull();
  });
  test("route eligibility, quote parity, price lock and payment revalidation", async () => {
    const settings = roadSettings();
    const canonical = { ...order, distanceMetres: 4828, foodAfterDiscountPence: 4999 };
    const h = harness({fee:840});
    expect(await prepare(h, {...canonical,distanceMetres:4829},settings)).toBeNull();
    expect(await prepare(h, {...canonical,foodAfterDiscountPence:1499},settings)).toBeNull();
    expect(h.paths).toHaveLength(0);
    const saved = await prepare(h,canonical,settings);
    expect(saved?.payablePence).toBe(5748);
    expect(revalidateUberCheckoutFunding(canonical,saved!,settings,now)).toBe(true);
    expect(revalidateUberCheckoutFunding(canonical,saved!,settings,now+121000)).toBe(false);
    expect(revalidateUberCheckoutFunding({...canonical,distanceMetres:4023},saved!,settings,now)).toBe(false);
    expect(await prepare(harness({fee:700}),canonical,settings)).toBeNull();
    expect((await prepare(h,{...canonical,foodAfterDiscountPence:5000},settings))?.payablePence).toBe(5000);
  });
});
