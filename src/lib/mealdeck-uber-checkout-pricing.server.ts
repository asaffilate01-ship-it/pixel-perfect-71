import { roadBand } from "./mealdeck-road-delivery";
import {
  priceMealDeckDelivery,
  splitDeliveryFunding,
  type DeliveryFunding,
} from "./mealdeck-delivery-pricing-policy";
import {
  getUberDirectAccessToken,
  quoteUberDirectCheckout,
  uberCheckoutQuoteBinding,
  type UberCheckoutQuote,
  type UberCheckoutQuoteRequest,
} from "./mealdeck-courier-quotes.server";
import { readSmartDeliveryConfiguration } from "./mealdeck-smart-delivery.server";
import { readMealDeckRuntimeConfig, type MealDeckRuntimeEnv } from "./mealdeck-runtime-config";
import { parseOwnDriverAddress } from "./mealdeck-own-driver-delivery";

const grossCourierPence = { 1: 576, 1.5: 642, 2: 708, 2.5: 774, 3: 840 } as const;
export function roadFunding(metres: number, food: number, allIn: number) {
  const band = roadBand(metres);
  if (!band || !Number.isSafeInteger(food) || food < 1500 || food > 10000000 ||
      allIn !== grossCourierPence[band.miles]) return null;
  const fee = food >= 5000 ? 0 : band.fee;
  return { foodPence: food, customerDeliveryPence: fee, merchantCourierPence: allIn - fee,
    payablePence: food + fee };
}

const integerSetting = (value: string | undefined) => {
  if (!value || !/^(0|[1-9][0-9]{0,5})$/.test(value)) return null;
  const amount = Number(value);
  return amount <= 100_000 ? amount : null;
};

export function readUberCheckoutFunding(env: MealDeckRuntimeEnv) {
  if (env["MEALDECK_UBER_DIRECT_CHECKOUT_ENABLED"] !== "true" ||
      env["MEALDECK_UBER_DIRECT_CHECKOUT_APPROVAL"] !== "signed-off" ||
      env["MEALDECK_UBER_DIRECT_APPROVAL"] !== "signed-off" ||
      env["MEALDECK_UBER_DIRECT_ALL_IN_PRICE_APPROVAL"] !== "signed-off") return null;
  const cap = integerSetting(env["MEALDECK_UBER_DIRECT_CHECKOUT_MAX_COST_PENCE"]);
  const merchantCap = integerSetting(env["MEALDECK_UBER_DIRECT_CHECKOUT_MAX_MERCHANT_PENCE"]);
  const revision = env["MEALDECK_UBER_DIRECT_CHECKOUT_POLICY_VERSION"];
  const mode = env["MEALDECK_UBER_DIRECT_CHECKOUT_FUNDING"];
  if (cap === null || merchantCap === null || !revision || !/^[A-Za-z0-9_-]{1,80}$/.test(revision))
    return null;
  let funding: DeliveryFunding;
  if (mode === "road_bands") return { cap, merchantCap, revision, road: true as const };
  if (mode === "customer_funded" || mode === "merchant_funded") funding = { mode };
  else if (mode === "subsidised") {
    const subsidyPence = integerSetting(env["MEALDECK_UBER_DIRECT_CHECKOUT_SUBSIDY_PENCE"]);
    if (subsidyPence === null || subsidyPence > merchantCap) return null;
    funding = { mode, subsidyPence };
  } else return null;
  return { cap, merchantCap, revision, funding, road: false as const };
}

/** All values originate from the verified actor-scoped checkout quote and the
 * server's address/area check. This is not a browser request schema. */
export type CanonicalUberCheckout = {
  tenantId: string;
  locationId: string;
  checkoutQuoteId: string;
  requestHash: string;
  deliveryAddress: unknown;
  distanceMetres: number;
  foodAfterDiscountPence: number;
  fulfilmentAtIso: string;
};
type FundingPolicy = NonNullable<ReturnType<typeof readUberCheckoutFunding>>;
type QuoteConfiguration = {
  policy: FundingPolicy;
  request: UberCheckoutQuoteRequest;
  smartPolicy: ReturnType<typeof readSmartDeliveryConfiguration>["policy"];
  account: string;
  clientId: string;
  clientSecret: string;
};

function checkoutConfiguration(
  canonical: CanonicalUberCheckout,
  env: MealDeckRuntimeEnv,
  now: number,
): QuoteConfiguration | null {
  const policy = readUberCheckoutFunding(env);
  const backend = readMealDeckRuntimeConfig(env, "luton");
  const account = env["MEALDECK_UBER_DIRECT_CUSTOMER_ID"];
  const clientId = env["MEALDECK_UBER_DIRECT_CLIENT_ID"];
  const clientSecret = env["MEALDECK_UBER_DIRECT_CLIENT_SECRET"];
  const address = parseOwnDriverAddress(canonical.deliveryAddress);
  if (!policy || !backend || !account || !/^[A-Za-z0-9_-]{1,80}$/.test(account) ||
      !clientId || !clientSecret || !address ||
      canonical.tenantId !== backend.tenantId || canonical.locationId !== backend.locationId ||
      !Number.isFinite(now) || !Number.isSafeInteger(canonical.distanceMetres) ||
      canonical.distanceMetres < 0 || (policy.road ? !roadBand(canonical.distanceMetres) : canonical.distanceMetres > 4000) ||
      !Number.isSafeInteger(canonical.foodAfterDiscountPence) || canonical.foodAfterDiscountPence < (policy.road ? 1500 : 1000) ||
      !Number.isFinite(Date.parse(canonical.fulfilmentAtIso))) return null;
  try {
    const smart = readSmartDeliveryConfiguration(env);
    const request: UberCheckoutQuoteRequest = {
      tenantId: canonical.tenantId, locationId: canonical.locationId,
      checkoutQuoteId: canonical.checkoutQuoteId, requestHash: canonical.requestHash,
      requestedAt: new Date(now).toISOString(),
      pickup: {
        addressLines: smart.pickup.addressLines, city: smart.pickup.city,
        postalCode: smart.pickup.postalCode, country: smart.pickup.country,
        ...(smart.pickup.latitude === undefined ? {} : {
          latitude: smart.pickup.latitude, longitude: smart.pickup.longitude,
        }),
      },
      dropoff: {
        addressLines: [address.doorNumber + " " + address.roadName, address.addressLine2].filter(Boolean),
        city: smart.deliveryCity, postalCode: address.postcode, country: "GB",
      },
    };
    if (!uberCheckoutQuoteBinding(request, account)) return null;
    return { request, account, clientId, clientSecret, policy, smartPolicy: smart.policy };
  } catch {
    return null;
  }
}

/** Private persistence contract for the forthcoming atomic DB bind. No
 * provider credential or plaintext contact/address belongs in the snapshot. */
export type UberCheckoutFundingSnapshot = {
  quote: UberCheckoutQuote;
  policyVersion: string;
  funding: DeliveryFunding;
  foodPence: number;
  customerDeliveryPence: number;
  merchantCourierPence: number;
  payablePence: number;
  fulfilmentAtIso: string;
};

function pricedSnapshot(
  canonical: CanonicalUberCheckout,
  configuration: QuoteConfiguration,
  quote: UberCheckoutQuote,
  now: number,
): UberCheckoutFundingSnapshot | null {
  const { policy, smartPolicy, request, account } = configuration;
  const binding = uberCheckoutQuoteBinding(request, account);
  const quoted = Date.parse(quote.quotedAt), expiry = Date.parse(quote.expiresAt);
  if (!binding || quote.tenantId !== binding.tenantId || quote.locationId !== binding.locationId ||
      quote.checkoutQuoteId !== binding.checkoutQuoteId || quote.requestHash !== binding.requestHash ||
      quote.addressFingerprint !== binding.addressFingerprint || quote.account !== binding.account ||
      quote.provider !== "uber_direct" || quote.priceBasis !== "all_in" ||
      quote.serviceable !== true || quote.currency !== "GBP" ||
      !Number.isFinite(quoted) || !Number.isFinite(expiry) || quoted > now ||
      now - quoted > smartPolicy.maximumQuoteAgeSeconds * 1000 ||
      expiry <= now + smartPolicy.minQuoteValiditySeconds * 1000 ||
      expiry > quoted + 15 * 60_000 ||
      !Number.isSafeInteger(quote.amountPence) || quote.amountPence < 0 ||
      quote.amountPence > Math.min(policy.cap, smartPolicy.maximumCostPence) ||
      !Number.isSafeInteger(quote.pickupMinutes) || quote.pickupMinutes < 0 ||
      quote.pickupMinutes > smartPolicy.maximumPickupMinutes ||
      !Number.isSafeInteger(quote.estimatedMinutes) || quote.estimatedMinutes < 1 ||
      quote.estimatedMinutes > smartPolicy.maximumDeliveryMinutes ||
      quote.pickupMinutes > quote.estimatedMinutes) return null;
  if (policy.road) {
    const split = roadFunding(canonical.distanceMetres, canonical.foodAfterDiscountPence, quote.amountPence);
    if (!split || split.merchantCourierPence > policy.merchantCap) return null;
    return { quote, policyVersion: policy.revision, ...split,
      funding: { mode: "subsidised", subsidyPence: split.merchantCourierPence },
      fulfilmentAtIso: canonical.fulfilmentAtIso };
  }
  const price = priceMealDeckDelivery({
    fulfilmentAtIso: canonical.fulfilmentAtIso,
    quoteCheckedAtIso: new Date(now).toISOString(),
    foodAfterDiscountPence: canonical.foodAfterDiscountPence,
    trustedCourierQuote: quote,
    pricingMode: "quoted_delivery",
    funding: policy.funding,
  });
  const split = splitDeliveryFunding(quote.amountPence, policy.funding);
  if (!price.ready || !split || split.merchantPence > policy.merchantCap) return null;
  return { quote, policyVersion: policy.revision, funding: policy.funding,
    foodPence: price.foodPence, customerDeliveryPence: price.deliveryPence,
    merchantCourierPence: split.merchantPence, payablePence: price.payablePence,
    fulfilmentAtIso: canonical.fulfilmentAtIso };
}

/** A quote cannot reserve a driver; no provider calls when off, wrong scope,
 * below the food minimum or outside the separately verified local area. */
export async function prepareUberCheckoutFunding(
  canonical: CanonicalUberCheckout,
  env: MealDeckRuntimeEnv,
  fetcher: typeof fetch = fetch,
  clock: () => number = Date.now,
): Promise<UberCheckoutFundingSnapshot | null> {
  const configuration = checkoutConfiguration(canonical, env, clock());
  if (!configuration) return null;
  const token = await getUberDirectAccessToken({
    clientId: configuration.clientId, clientSecret: configuration.clientSecret,
  }, fetcher);
  if (!token) return null;
  const fresh = checkoutConfiguration(canonical, env, clock());
  if (!fresh || fresh.account !== configuration.account ||
      fresh.clientId !== configuration.clientId || fresh.clientSecret !== configuration.clientSecret)
    return null;
  const quote = await quoteUberDirectCheckout(fresh.request, {
    accessToken: token, customerId: fresh.account, priceBasis: "all_in",
  }, fetcher);
  if (!quote) return null;
  const current = checkoutConfiguration(canonical, env, clock());
  return current ? pricedSnapshot(canonical, current, quote, clock()) : null;
}

/** Before FIRST payment only: validate a persisted server snapshot, canonical
 * total, scope, route, provider account, policy and expiry. Never call this to
 * reprice a paid order or to decide if an existing Stripe session was captured.
 * DB must enforce the same binding transactionally. */
export function revalidateUberCheckoutFunding(
  canonical: CanonicalUberCheckout,
  snapshot: UberCheckoutFundingSnapshot,
  env: MealDeckRuntimeEnv,
  now: number,
): boolean {
  if (!snapshot || !snapshot.quote) return false;
  const config = checkoutConfiguration(canonical, env, now);
  if (!config) return false;
  const expected = pricedSnapshot(canonical, config, snapshot.quote, now);
  return !!expected &&
    snapshot.policyVersion === expected.policyVersion &&
    snapshot.funding?.mode === expected.funding.mode &&
    (snapshot.funding.mode !== "subsidised" ||
      (expected.funding.mode === "subsidised" &&
        snapshot.funding.subsidyPence === expected.funding.subsidyPence)) &&
    snapshot.foodPence === expected.foodPence &&
    snapshot.customerDeliveryPence === expected.customerDeliveryPence &&
    snapshot.merchantCourierPence === expected.merchantCourierPence &&
    snapshot.payablePence === expected.payablePence &&
    snapshot.fulfilmentAtIso === expected.fulfilmentAtIso;
}
