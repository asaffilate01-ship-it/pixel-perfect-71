import { createHash } from "node:crypto";
import { z } from "zod";
import type { SmartCourierQuote, SmartDeliveryOrder } from "./mealdeck-smart-delivery";

/** Server-only quote adapters. These functions never create or cancel a delivery.
 * Credentials, provider account mappings and priceBasis come from reviewed server
 * configuration. In particular, a provider's bare fee is not assumed tax-inclusive.
 * Official contracts: developer.uber.com/docs/deliveries/get-started and
 * uk.api.just-eat.io/docs/daas/openapi.yaml (UK JET Go DaaS, not marketplace orders).
 */
export type CourierAddress = {
  name: string;
  addressLines: string[];
  city: string;
  postalCode: string;
  country: "GB";
  phoneNumber: string;
  emailAddress?: string | undefined;
  latitude?: number | undefined;
  longitude?: number | undefined;
};
export type SmartDeliveryQuoteRequest = {
  order: SmartDeliveryOrder;
  requestedAt: string;
  pickup: CourierAddress;
  dropoff: CourierAddress;
  preparationMinutes: number;
};
export type CourierProviderQuoteRequest = SmartDeliveryQuoteRequest;
export type UberDirectQuoteConfig = {
  accessToken: string;
  customerId: string;
  priceBasis: "all_in" | "unverified";
};
export type JustEatGoQuoteConfig = {
  accessToken: string;
  collectPointId: string;
  environment: "sandbox" | "production";
  userAgent: string;
  /** JET Go estimate has no currency field: bind the provisioned UK account. */
  accountCurrency: "GBP";
  priceBasis: "all_in" | "unverified";
};

const safeText = (max: number) => z.string().trim().min(1).max(max)
  .refine(value => !/[\p{Cc}\p{Cf}]/u.test(value));
const addressSchema = z.object({
  name: safeText(100), addressLines: z.array(safeText(200)).min(1).max(3),
  city: safeText(50), postalCode: safeText(15), country: z.literal("GB"),
  phoneNumber: z.string().regex(/^\+?[0-9 ()-]{6,40}$/),
  emailAddress: z.email().max(100).optional(),
  latitude: z.number().finite().min(-90).max(90).optional(),
  longitude: z.number().finite().min(-180).max(180).optional(),
}).refine(value => (value.latitude === undefined) === (value.longitude === undefined));
const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const isoSchema = z.iso.datetime({ offset: true });
const tokenSchema = z.string().min(16).max(8192).regex(/^[\x21-\x7e]+$/);
const oauthSchema = z.object({
  access_token: tokenSchema, token_type: z.string().regex(/^Bearer$/i),
  expires_in: z.number().int().positive(),
});
const uberSchema = z.object({
  kind: z.literal("delivery_quote"), id: idSchema,
  created: isoSchema, expires: isoSchema, fee: z.number().int().nonnegative().safe(),
  currency: z.literal("gbp"), currency_type: z.literal("GBP"),
  duration: z.number().int().positive().max(360),
  pickup_duration: z.number().int().nonnegative().max(180),
  dropoff_eta: isoSchema,
});
const jetSchema = z.object({
  requestId: idSchema, dynamicDeliveryFee: z.number().int().nonnegative().safe(),
  estimatedEarliestCollectTime: isoSchema, estimatedEarliestDeliverTime: isoSchema,
});

async function boundedJson(response: Response): Promise<unknown> {
  if (!response.ok || !response.body || !response.headers.get("content-type")?.includes("application/json")) return null;
  const length = response.headers.get("content-length");
  if (length && (!/^\d+$/.test(length) || Number(length) > 65_536)) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > 65_536) { await reader.cancel(); return null; }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

async function postJson(url: string, body: unknown, headers: Record<string, string>, fetcher: typeof fetch) {
  try {
    const response = await fetcher(url, { method: "POST", redirect: "error", cache: "no-store",
      signal: AbortSignal.timeout(8_000), headers: { Accept: "application/json", "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body) });
    return await boundedJson(response);
  } catch {
    // Provider error text can contain private addresses or tokens. Never return it.
    return null;
  }
}

function validRequest(request: SmartDeliveryQuoteRequest): boolean {
  const order = request.order;
  return Boolean(order && order.currency === "GBP" && order.fulfilment === "delivery" &&
    order.deliveryResponsibility === "mealdeck" && order.paymentVerified === true &&
    order.accepted === true && order.allItemsReady === true && order.packingConfirmed === true &&
    order.cancelled === false && order.bookingState === "none" &&
    z.uuid().safeParse(order.tenantId).success && z.uuid().safeParse(order.locationId).success &&
    z.uuid().safeParse(order.orderId).success && /^[0-9a-f]{64}$/.test(order.addressFingerprint) &&
    isoSchema.safeParse(request.requestedAt).success &&
    addressSchema.safeParse(request.pickup).success && addressSchema.safeParse(request.dropoff).success);
}

function binding(order: SmartDeliveryOrder) {
  return { tenantId: order.tenantId, locationId: order.locationId,
    orderId: order.orderId, addressFingerprint: order.addressFingerprint };
}

export type UberQuoteAddress = Pick<CourierAddress,
  "addressLines" | "city" | "postalCode" | "country" | "latitude" | "longitude">;

const uberQuoteAddressSchema = z.object({
  addressLines: z.array(safeText(200)).min(1).max(3),
  city: safeText(50), postalCode: safeText(15), country: z.literal("GB"),
  latitude: z.number().finite().min(-90).max(90).optional(),
  longitude: z.number().finite().min(-180).max(180).optional(),
}).refine(value => (value.latitude === undefined) === (value.longitude === undefined));

const checkoutUberRequestSchema = z.strictObject({
  tenantId: z.uuid(), locationId: z.uuid(), checkoutQuoteId: z.uuid(),
  requestHash: z.string().regex(/^[a-f0-9]{64}$/),
  requestedAt: isoSchema,
  pickup: uberQuoteAddressSchema, dropoff: uberQuoteAddressSchema,
});
export type UberCheckoutQuoteRequest = z.infer<typeof checkoutUberRequestSchema>;
export type UberCheckoutQuote = Omit<SmartCourierQuote, "orderId" | "ownDriver" | "provider"> & {
  provider: "uber_direct";
  checkoutQuoteId: string;
  requestHash: string;
  account: string;
};

function uberAddress(address: UberQuoteAddress): string {
  return JSON.stringify({ street_address: address.addressLines, city: address.city,
    zip_code: address.postalCode, country: address.country });
}

/** Shared quote-only transport. Neither caller can create a delivery. */
async function requestUberDirectQuote(
  request: { pickup: UberQuoteAddress; dropoff: UberQuoteAddress; requestedAt: string },
  config: UberDirectQuoteConfig,
  fetcher: typeof fetch,
) {
  if (!idSchema.safeParse(config.customerId).success ||
      !tokenSchema.safeParse(config.accessToken).success) return null;
  const raw = await postJson(
    "https://api.uber.com/v1/customers/" + encodeURIComponent(config.customerId) + "/delivery_quotes",
    { pickup_address: uberAddress(request.pickup), dropoff_address: uberAddress(request.dropoff),
      ...(request.pickup.latitude === undefined ? {} : {
        pickup_latitude: request.pickup.latitude, pickup_longitude: request.pickup.longitude,
      }),
      ...(request.dropoff.latitude === undefined ? {} : {
        dropoff_latitude: request.dropoff.latitude, dropoff_longitude: request.dropoff.longitude,
      }) },
    { Authorization: "Bearer " + config.accessToken }, fetcher,
  );
  const checked = uberSchema.safeParse(raw);
  if (!checked.success) return null;
  const data = checked.data;
  const created = Date.parse(data.created), expires = Date.parse(data.expires);
  const requested = Date.parse(request.requestedAt), dropoff = Date.parse(data.dropoff_eta);
  if (created < requested - 5_000 || created > requested + 30_000 ||
      expires <= requested || expires > created + 30 * 60_000 || dropoff <= requested ||
      data.pickup_duration > data.duration) return null;
  return { provider: "uber_direct" as const, quoteId: data.id,
    amountPence: data.fee, currency: "GBP", serviceable: true,
    // Use the conservative total when provider duration and absolute ETA differ.
    estimatedMinutes: Math.max(data.duration, Math.ceil((dropoff - requested) / 60_000)),
    pickupMinutes: data.pickup_duration, quotedAt: data.created, expiresAt: data.expires,
    priceBasis: config.priceBasis === "all_in" ? "all_in" as const : "unverified" as const };
}

/** Existing ready-order quote retains the complete paid/packed guard. */
export async function quoteUberDirect(
  request: SmartDeliveryQuoteRequest, config: UberDirectQuoteConfig, fetcher: typeof fetch = fetch,
): Promise<SmartCourierQuote | null> {
  if (!validRequest(request)) return null;
  const quote = await requestUberDirectQuote(request, config, fetcher);
  return quote ? { ...binding(request.order), ...quote } : null;
}

/** Hash only the exact server-normalised route, account and canonical basket.
 * This is private binding evidence, not an authorisation token or public ID. */
export function uberCheckoutQuoteBinding(request: UberCheckoutQuoteRequest, account: string) {
  const parsed = checkoutUberRequestSchema.safeParse(request);
  if (!parsed.success || !idSchema.safeParse(account).success) return null;
  const { tenantId, locationId, checkoutQuoteId, requestHash, pickup, dropoff } = parsed.data;
  const addressFingerprint = createHash("sha256").update(JSON.stringify({
    tenantId, locationId, checkoutQuoteId, requestHash, account, pickup, dropoff,
  })).digest("hex");
  return { tenantId, locationId, checkoutQuoteId, requestHash, account, addressFingerprint };
}

/** Prepayment QUOTE ONLY: no fake paid order, contact details or booking
 * authority. Caller must use a DB-verified checkout quote/actor, canonical
 * basket, current kitchen coverage and server configuration. */
export async function quoteUberDirectCheckout(
  request: UberCheckoutQuoteRequest,
  config: UberDirectQuoteConfig,
  fetcher: typeof fetch = fetch,
): Promise<UberCheckoutQuote | null> {
  const parsed = checkoutUberRequestSchema.safeParse(request);
  if (!parsed.success || config.priceBasis !== "all_in") return null;
  const scoped = uberCheckoutQuoteBinding(parsed.data, config.customerId);
  if (!scoped) return null;
  const quote = await requestUberDirectQuote(parsed.data, config, fetcher);
  return quote ? { ...scoped, ...quote } : null;
}

/** UK JET Go ASAP estimate. A real recipient email is mandatory in this API;
 * never manufacture one for an anonymous customer. The five-minute request ID
 * lifetime is conservatively measured from request start, not response arrival. */
export async function quoteJustEatGo(
  request: SmartDeliveryQuoteRequest, config: JustEatGoQuoteConfig, fetcher: typeof fetch = fetch,
): Promise<SmartCourierQuote | null> {
  if (!validRequest(request) || !request.dropoff.emailAddress ||
      !idSchema.safeParse(config.collectPointId).success ||
      !tokenSchema.safeParse(config.accessToken).success || config.accountCurrency !== "GBP" ||
      !["sandbox", "production"].includes(config.environment) || !safeText(120).safeParse(config.userAgent).success ||
      !Number.isSafeInteger(request.preparationMinutes) || request.preparationMinutes < 5 || request.preparationMinutes > 60 ||
      request.dropoff.addressLines.join(", ").length > 255) return null;
  const host = config.environment === "production" ? "api-daas-produk" : "api-daas-staguk";
  const raw = await postJson("https://" + host + ".skipthedishes.com/v1/delivery/estimate", {
    collect: { id: config.collectPointId },
    delivery: { name: request.dropoff.name, emailAddress: request.dropoff.emailAddress,
      phoneNumber: request.dropoff.phoneNumber, address: request.dropoff.addressLines.join(", "),
      city: request.dropoff.city, postalCode: request.dropoff.postalCode,
      ...(request.dropoff.latitude === undefined ? {} : { geolocation: {
        // JET's contract uses latitude, longitude (despite the GeoJSON name).
        coordinates: [request.dropoff.latitude, request.dropoff.longitude], type: "point",
      } }) },
    deliveryDetails: { preparationDuration: request.preparationMinutes },
  }, { Authorization: "Bearer " + config.accessToken, "User-Agent": config.userAgent }, fetcher);
  const checked = jetSchema.safeParse(raw);
  if (!checked.success) return null;
  const data = checked.data;
  const requested = Date.parse(request.requestedAt);
  const pickup = Date.parse(data.estimatedEarliestCollectTime), dropoff = Date.parse(data.estimatedEarliestDeliverTime);
  if (pickup < requested || dropoff <= pickup || dropoff > requested + 6 * 60 * 60_000) return null;
  return { ...binding(request.order), provider: "just_eat_go", quoteId: data.requestId,
    amountPence: data.dynamicDeliveryFee, currency: "GBP", serviceable: true,
    pickupMinutes: Math.ceil((pickup - requested) / 60_000),
    estimatedMinutes: Math.ceil((dropoff - requested) / 60_000),
    quotedAt: request.requestedAt, expiresAt: new Date(requested + 5 * 60_000).toISOString(),
    priceBasis: config.priceBasis === "all_in" ? "all_in" : "unverified" };
}

type OAuthCredentials = { clientId: string; clientSecret: string };
const credentialsValid = (config: OAuthCredentials) =>
  safeText(1024).safeParse(config.clientId).success && safeText(4096).safeParse(config.clientSecret).success;

async function oauthToken(url: string, body: URLSearchParams, headers: Record<string, string>, fetcher: typeof fetch) {
  try {
    const response = await fetcher(url, { method: "POST", redirect: "error", cache: "no-store",
      signal: AbortSignal.timeout(8_000), headers: { Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded", ...headers }, body: body.toString() });
    const parsed = oauthSchema.safeParse(await boundedJson(response));
    return parsed.success ? parsed.data.access_token : null;
  } catch { return null; }
}

export async function getUberDirectAccessToken(config: OAuthCredentials, fetcher: typeof fetch = fetch): Promise<string | null> {
  if (!credentialsValid(config)) return null;
  return oauthToken("https://auth.uber.com/oauth/v2/token", new URLSearchParams({
    client_id: config.clientId, client_secret: config.clientSecret,
    grant_type: "client_credentials", scope: "eats.deliveries",
  }), {}, fetcher);
}

export async function getJustEatGoAccessToken(
  config: OAuthCredentials & Pick<JustEatGoQuoteConfig, "environment" | "userAgent">,
  fetcher: typeof fetch = fetch,
): Promise<string | null> {
  if (!credentialsValid(config) || !["sandbox", "production"].includes(config.environment) ||
      !safeText(120).safeParse(config.userAgent).success || !/^[\x21-\x7e]+$/.test(config.clientId + config.clientSecret) ||
      config.clientId.includes(":")) return null;
  const host = config.environment === "production" ? "api-produk" : "api-staguk";
  return oauthToken("https://" + host + ".skipthedishes.com/auth/realms/daas/protocol/openid-connect/token",
    new URLSearchParams({ grant_type: "client_credentials" }), {
      Authorization: "Basic " + btoa(config.clientId + ":" + config.clientSecret), "User-Agent": config.userAgent,
    }, fetcher);
}
