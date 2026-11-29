import { z } from "zod";
import type {
  CourierAddress,
  CourierProviderQuoteRequest,
  JustEatGoQuoteConfig,
  UberDirectQuoteConfig,
} from "./mealdeck-courier-quotes.server";
import type { SmartCourierQuote } from "./mealdeck-smart-delivery";

/** Server-only, one-submission adapters. The caller must persist the returned
 * request and atomically claim that exact intent before calling create. An
 * uncertain response never permits another create or a replacement provider.
 * Official contracts:
 * https://developer.uber.com/docs/deliveries/get-started
 * https://www.postman.com/uber/uber-direct/documentation/avopunf/uber-direct-api
 * https://uk.api.just-eat.io/docs/daas/openapi.yaml
 */
export type CourierBookingReference = {
  attemptId: string;
  idempotencyKey: string;
  vendorOrderId: string;
  quoteId: string;
  providerBookingId: string | null;
  amountPence: number;
};
export type UberDirectBookingConfig = UberDirectQuoteConfig & {
  environment: "sandbox" | "production";
};
export type JustEatGoBookingConfig = JustEatGoQuoteConfig;
export type CourierBookingProviderStatus =
  | "created"
  | "pickup"
  | "dropoff"
  | "delivered"
  | "cancelled"
  | "returning"
  | "returned"
  | "failed"
  | "unknown";
export type CourierBookingProviderResult = {
  source: "create" | "status";
  outcome: "verified" | "uncertain" | "rejected";
  providerBookingId: string | null;
  providerStatus: CourierBookingProviderStatus;
  /** Local request start, not an invented provider event timestamp. */
  observedAt: string;
  reference: string;
  quoteId: string;
  reason:
    | "verified"
    | "invalid_request"
    | "invalid_configuration"
    | "provider_unavailable"
    | "provider_rejected"
    | "response_invalid"
    | "binding_mismatch"
    | "cost_changed"
    | "return_job_observed"
    | "awaiting_confirmation"
    | "booking_id_required";
};

const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value.trim().length > 0 && !/[\p{Cc}\p{Cf}]/u.test(value));
const id = z.string().regex(/^[A-Za-z0-9_-]{1,120}$/);
const quoteId = z.string().regex(/^dqt_[A-Za-z0-9_-]{1,100}$/);
const uberDeliveryId = z.string().regex(/^del_[A-Za-z0-9_-]{1,100}$/);
const iso = z.iso.datetime({ offset: true });
const pence = z.number().int().min(0).max(10_000_000);
const token = z
  .string()
  .min(16)
  .max(8192)
  .regex(/^[\x21-\x7e]+$/);
const environment = z.enum(["sandbox", "production"]);
const referenceSchema = z
  .strictObject({
    attemptId: z.uuid(),
    idempotencyKey: z.string().regex(/^md_[0-9a-f]{32}$/),
    vendorOrderId: text(100),
    quoteId: id,
    providerBookingId: id.nullable(),
    amountPence: pence,
  })
  .refine(
    (value) => value.idempotencyKey === "md_" + value.attemptId.replaceAll("-", "").toLowerCase(),
  );
const address = z
  .strictObject({
    name: text(100),
    addressLines: z.array(text(200)).min(1).max(3),
    city: text(50),
    postalCode: text(15),
    country: z.literal("GB"),
    phoneNumber: text(40),
    emailAddress: z.email().max(100).optional(),
    latitude: z.number().finite().min(-90).max(90).optional(),
    longitude: z.number().finite().min(-180).max(180).optional(),
  })
  .refine((value) => (value.latitude === undefined) === (value.longitude === undefined));
const structuredAddress = z
  .string()
  .max(1200)
  .refine((value) => {
    try {
      return z
        .strictObject({
          street_address: z.array(text(200)).min(1).max(3),
          city: text(50),
          zip_code: text(15),
          country: z.literal("GB"),
        })
        .safeParse(JSON.parse(value)).success;
    } catch {
      return false;
    }
  });
const e164 = z.string().regex(/^\+[1-9][0-9]{5,14}$/);
const uberPayloadSchema = z
  .strictObject({
    quote_id: quoteId,
    idempotency_key: z.string().regex(/^md_[0-9a-f]{32}$/),
    external_id: z.string().regex(/^md_[0-9a-f]{32}$/),
    manifest_reference: text(100),
    pickup_name: text(100),
    pickup_address: structuredAddress,
    pickup_phone_number: e164,
    dropoff_name: text(100),
    dropoff_address: structuredAddress,
    dropoff_phone_number: e164,
    pickup_latitude: z.number().finite().min(-90).max(90).optional(),
    pickup_longitude: z.number().finite().min(-180).max(180).optional(),
    dropoff_latitude: z.number().finite().min(-90).max(90).optional(),
    dropoff_longitude: z.number().finite().min(-180).max(180).optional(),
    manifest_items: z
      .array(
        z.strictObject({
          name: z.literal("MealDeck sealed food bag"),
          quantity: z.number().int().min(1).max(100),
        }),
      )
      .length(1),
    deliverable_action: z.literal("deliverable_action_meet_at_door"),
  })
  .refine(
    (value) =>
      (value.pickup_latitude === undefined) === (value.pickup_longitude === undefined) &&
      (value.dropoff_latitude === undefined) === (value.dropoff_longitude === undefined),
  );
const jetPayloadSchema = z.strictObject({
  requestId: id,
  vendorOrderId: text(100),
  paymentType: z.literal("PREPAID"),
  targetCollectTime: iso,
  metadata: z.strictObject({
    mealdeckReference: z.string().regex(/^md_[0-9a-f]{32}$/),
    mealdeckOrderId: z.uuid(),
  }),
});
export type UberDirectDeliveryRequest = z.infer<typeof uberPayloadSchema>;
export type JustEatGoDeliveryRequest = z.infer<typeof jetPayloadSchema>;

export class CourierBookingProviderError extends Error {
  readonly code = "invalid_booking_request";
  constructor() {
    super("The frozen courier booking request could not be verified.");
    this.name = "CourierBookingProviderError";
  }
}

function validateBuilder(
  request: CourierProviderQuoteRequest,
  selected: SmartCourierQuote,
  reference: CourierBookingReference,
  provider: "uber_direct" | "just_eat_go",
) {
  const order = request.order;
  const now = Date.parse(request.requestedAt);
  if (
    !referenceSchema.safeParse(reference).success ||
    reference.providerBookingId !== null ||
    !order ||
    order.source !== "mealdeck" ||
    order.currency !== "GBP" ||
    order.fulfilment !== "delivery" ||
    order.deliveryResponsibility !== "mealdeck" ||
    order.paymentVerified !== true ||
    order.accepted !== true ||
    order.allItemsReady !== true ||
    order.packingConfirmed !== true ||
    order.cancelled !== false ||
    order.bookingState !== "none" ||
    !z.uuid().safeParse(order.tenantId).success ||
    !z.uuid().safeParse(order.locationId).success ||
    !z.uuid().safeParse(order.orderId).success ||
    !/^[0-9a-f]{64}$/.test(order.addressFingerprint) ||
    !Number.isSafeInteger(order.requiredBagCapacity) ||
    order.requiredBagCapacity < 1 ||
    order.requiredBagCapacity > 100 ||
    !iso.safeParse(request.requestedAt).success ||
    !address.safeParse(request.pickup).success ||
    !address.safeParse(request.dropoff).success ||
    !selected ||
    selected.provider !== provider ||
    selected.tenantId !== order.tenantId ||
    selected.locationId !== order.locationId ||
    selected.orderId !== order.orderId ||
    selected.addressFingerprint !== order.addressFingerprint ||
    selected.quoteId !== reference.quoteId ||
    selected.amountPence !== reference.amountPence ||
    !pence.safeParse(selected.amountPence).success ||
    selected.currency !== "GBP" ||
    selected.priceBasis !== "all_in" ||
    selected.serviceable !== true ||
    !iso.safeParse(selected.quotedAt).success ||
    !iso.safeParse(selected.expiresAt).success ||
    Date.parse(selected.quotedAt) < now - 5 * 60_000 ||
    Date.parse(selected.quotedAt) > now + 30_000 ||
    Date.parse(selected.expiresAt) <= now ||
    Date.parse(selected.expiresAt) > Date.parse(selected.quotedAt) + 30 * 60_000 ||
    !Number.isSafeInteger(selected.pickupMinutes) ||
    selected.pickupMinutes < 0 ||
    selected.pickupMinutes > 180
  ) {
    throw new CourierBookingProviderError();
  }
}

function uberAddress(value: CourierAddress): string {
  // Preserve exactly the structured format used by quoteUberDirect.
  return JSON.stringify({
    street_address: value.addressLines,
    city: value.city,
    zip_code: value.postalCode,
    country: value.country,
  });
}
function phone(value: string): string {
  const compact = value.replace(/[ ()-]/g, "");
  if (/^0[0-9]{9,10}$/.test(compact)) return "+44" + compact.slice(1);
  if (/^44[0-9]{9,10}$/.test(compact)) return "+" + compact;
  return compact;
}

/** Build once, persist, then submit the same JSON. No provider request is made. */
export function buildUberDirectDeliveryRequest(
  request: CourierProviderQuoteRequest,
  selected: SmartCourierQuote,
  reference: CourierBookingReference,
): UberDirectDeliveryRequest {
  validateBuilder(request, selected, reference, "uber_direct");
  const parsed = uberPayloadSchema.safeParse({
    quote_id: reference.quoteId,
    idempotency_key: reference.idempotencyKey,
    external_id: reference.idempotencyKey,
    manifest_reference: reference.vendorOrderId,
    pickup_name: request.pickup.name,
    pickup_address: uberAddress(request.pickup),
    pickup_phone_number: phone(request.pickup.phoneNumber),
    dropoff_name: request.dropoff.name,
    dropoff_address: uberAddress(request.dropoff),
    dropoff_phone_number: phone(request.dropoff.phoneNumber),
    ...(request.pickup.latitude === undefined
      ? {}
      : {
          pickup_latitude: request.pickup.latitude,
          pickup_longitude: request.pickup.longitude,
        }),
    ...(request.dropoff.latitude === undefined
      ? {}
      : {
          dropoff_latitude: request.dropoff.latitude,
          dropoff_longitude: request.dropoff.longitude,
        }),
    manifest_items: [
      { name: "MealDeck sealed food bag", quantity: request.order.requiredBagCapacity },
    ],
    deliverable_action: "deliverable_action_meet_at_door",
  });
  if (!parsed.success) throw new CourierBookingProviderError();
  return parsed.data;
}

export function buildJustEatGoDeliveryRequest(
  request: CourierProviderQuoteRequest,
  selected: SmartCourierQuote,
  reference: CourierBookingReference,
): JustEatGoDeliveryRequest {
  validateBuilder(request, selected, reference, "just_eat_go");
  if (
    !request.dropoff.emailAddress ||
    !Number.isSafeInteger(request.preparationMinutes) ||
    request.preparationMinutes < 5 ||
    request.preparationMinutes > 60
  )
    throw new CourierBookingProviderError();
  // The ASAP estimate did not send targetDeliverTime, so targetCollectTime is
  // required. Rounding in the quote adapter makes this no earlier than its ETA.
  const targetCollectTime = new Date(
    Date.parse(selected.quotedAt) + selected.pickupMinutes * 60_000,
  ).toISOString();
  if (Date.parse(targetCollectTime) < Date.parse(request.requestedAt))
    throw new CourierBookingProviderError();
  const parsed = jetPayloadSchema.safeParse({
    requestId: reference.quoteId,
    vendorOrderId: reference.vendorOrderId,
    paymentType: "PREPAID",
    targetCollectTime,
    metadata: {
      mealdeckReference: reference.idempotencyKey,
      mealdeckOrderId: request.order.orderId,
    },
  });
  if (!parsed.success) throw new CourierBookingProviderError();
  return parsed.data;
}

const uberConfigSchema = z.object({
  accessToken: token,
  customerId: id,
  environment,
  priceBasis: z.enum(["all_in", "unverified"]),
});
const jetConfigSchema = z.object({
  accessToken: token,
  collectPointId: id,
  environment,
  userAgent: text(120),
  accountCurrency: z.literal("GBP"),
  priceBasis: z.enum(["all_in", "unverified"]),
});
const uberResponseSchema = z.object({
  kind: z.literal("delivery"),
  id: uberDeliveryId,
  quote_id: quoteId,
  external_id: z.string(),
  live_mode: z.boolean(),
  currency: z.literal("gbp"),
  fee: pence,
  status: z.enum([
    "pending",
    "pickup",
    "pickup_complete",
    "dropoff",
    "delivered",
    "canceled",
    "returned",
  ]),
});
const jetResponseSchema = z.object({
  status: z.enum([
    "UNASSIGNED",
    "ASSIGNED",
    "IN_TRANSIT_TO_COLLECT",
    "ARRIVED_TO_COLLECT",
    "COLLECTED",
    "IN_TRANSIT_TO_DELIVER",
    "ARRIVED_TO_DELIVER",
    "DELIVERED",
    "RETURN_INITIATED",
    "UNKNOWN",
    "CANCELLED",
    "CANCELLATION_FAILURE",
  ]),
  orderId: id,
  vendorOrderId: text(100),
  timestamp: iso,
  metadata: z.object({ mealdeckReference: z.string() }),
  deliveryProperties: z.object({ isReturn: z.boolean() }).optional(),
});
const uberStatuses: Record<
  z.infer<typeof uberResponseSchema>["status"],
  CourierBookingProviderStatus
> = {
  pending: "created",
  pickup: "pickup",
  pickup_complete: "dropoff",
  dropoff: "dropoff",
  delivered: "delivered",
  canceled: "cancelled",
  returned: "returned",
};
const jetStatuses: Record<
  z.infer<typeof jetResponseSchema>["status"],
  CourierBookingProviderStatus
> = {
  // JET ASSIGNED means an offer was sent, not that a courier accepted it.
  UNASSIGNED: "created",
  ASSIGNED: "created",
  IN_TRANSIT_TO_COLLECT: "pickup",
  ARRIVED_TO_COLLECT: "pickup",
  COLLECTED: "dropoff",
  IN_TRANSIT_TO_DELIVER: "dropoff",
  ARRIVED_TO_DELIVER: "dropoff",
  DELIVERED: "delivered",
  RETURN_INITIATED: "returning",
  UNKNOWN: "unknown",
  CANCELLED: "cancelled",
  CANCELLATION_FAILURE: "unknown",
};

async function boundedJson(response: Response): Promise<unknown> {
  if (
    !response.body ||
    !response.headers.get("content-type")?.toLowerCase().includes("application/json")
  )
    return null;
  const length = response.headers.get("content-length");
  if (length && (!/^\d+$/.test(length) || Number(length) > 65_536)) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > 65_536) {
        await reader.cancel();
        return null;
      }
      chunks.push(next.value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

function result(
  source: CourierBookingProviderResult["source"],
  reference: CourierBookingReference,
  observedAt: string,
  reason: CourierBookingProviderResult["reason"],
  extra: Partial<
    Pick<CourierBookingProviderResult, "outcome" | "providerBookingId" | "providerStatus">
  > = {},
): CourierBookingProviderResult {
  return {
    source,
    outcome: "uncertain",
    providerBookingId: null,
    providerStatus: "unknown",
    observedAt,
    reference: reference.idempotencyKey,
    quoteId: reference.quoteId,
    reason,
    ...extra,
  };
}
async function requestJson(
  url: string,
  method: "POST" | "GET",
  config: { accessToken: string; userAgent?: string },
  fetcher: typeof fetch,
  payload?: unknown,
): Promise<{ status: number; body: unknown } | null> {
  try {
    const response = await fetcher(url, {
      method,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
      headers: {
        Accept: "application/json",
        Authorization: "Bearer " + config.accessToken,
        ...(config.userAgent ? { "User-Agent": config.userAgent } : {}),
        ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
      },
      ...(method === "POST" ? { body: JSON.stringify(payload) } : {}),
    });
    return { status: response.status, body: await boundedJson(response) };
  } catch {
    return null;
  }
}

function uberResult(
  response: { status: number; body: unknown } | null,
  reference: CourierBookingReference,
  config: UberDirectBookingConfig,
  source: "create" | "status",
  observedAt: string,
): CourierBookingProviderResult {
  if (!response) return result(source, reference, observedAt, "provider_unavailable");
  if (response.status !== 200 && !(source === "create" && response.status === 201)) {
    // In particular, 409 and 404 are not evidence that no delivery exists.
    return result(source, reference, observedAt, "provider_unavailable");
  }
  const parsed = uberResponseSchema.safeParse(response.body);
  if (!parsed.success) return result(source, reference, observedAt, "response_invalid");
  const data = parsed.data;
  if (
    data.external_id !== reference.idempotencyKey ||
    data.quote_id !== reference.quoteId ||
    data.live_mode !== (config.environment === "production") ||
    (reference.providerBookingId !== null && data.id !== reference.providerBookingId)
  ) {
    return result(source, reference, observedAt, "binding_mismatch");
  }
  if (data.fee > reference.amountPence) {
    return result(source, reference, observedAt, "cost_changed", { providerBookingId: data.id });
  }
  return result(source, reference, observedAt, "verified", {
    outcome: "verified",
    providerBookingId: data.id,
    providerStatus: uberStatuses[data.status],
  });
}

export async function createUberDirectDelivery(
  preparedPayload: unknown,
  reference: CourierBookingReference,
  config: UberDirectBookingConfig,
  fetcher: typeof fetch = fetch,
  clock: () => number = Date.now,
): Promise<CourierBookingProviderResult> {
  const observedAt = new Date(clock()).toISOString();
  const parsed = uberPayloadSchema.safeParse(preparedPayload);
  if (
    !referenceSchema.safeParse(reference).success ||
    reference.providerBookingId !== null ||
    !parsed.success ||
    parsed.data.external_id !== reference.idempotencyKey ||
    parsed.data.idempotency_key !== reference.idempotencyKey ||
    parsed.data.quote_id !== reference.quoteId ||
    parsed.data.manifest_reference !== reference.vendorOrderId
  ) {
    return result("create", reference, observedAt, "invalid_request", { outcome: "rejected" });
  }
  if (!uberConfigSchema.safeParse(config).success || config.priceBasis !== "all_in") {
    return result("create", reference, observedAt, "invalid_configuration", {
      outcome: "rejected",
    });
  }
  return uberResult(
    await requestJson(
      "https://api.uber.com/v1/customers/" + encodeURIComponent(config.customerId) + "/deliveries",
      "POST",
      config,
      fetcher,
      preparedPayload,
    ),
    reference,
    config,
    "create",
    observedAt,
  );
}

/** An unknown Uber ID is never recovered by creating again or following a URL.
 * A staff-supplied candidate ID is GET-only and must pass every identity check. */
export async function lookupUberDirectDelivery(
  reference: CourierBookingReference,
  config: UberDirectBookingConfig,
  fetcher: typeof fetch = fetch,
  clock: () => number = Date.now,
): Promise<CourierBookingProviderResult> {
  const observedAt = new Date(clock()).toISOString();
  if (!referenceSchema.safeParse(reference).success)
    return result("status", reference, observedAt, "invalid_request");
  if (!uberDeliveryId.safeParse(reference.providerBookingId).success)
    return result("status", reference, observedAt, "booking_id_required");
  if (!uberConfigSchema.safeParse(config).success)
    return result("status", reference, observedAt, "invalid_configuration");
  return uberResult(
    await requestJson(
      "https://api.uber.com/v1/customers/" +
        encodeURIComponent(config.customerId) +
        "/deliveries/" +
        encodeURIComponent(reference.providerBookingId!),
      "GET",
      config,
      fetcher,
    ),
    reference,
    config,
    "status",
    observedAt,
  );
}

function jetHost(config: JustEatGoBookingConfig): string {
  return config.environment === "production"
    ? "https://api-daas-produk.skipthedishes.com"
    : "https://api-daas-staguk.skipthedishes.com";
}

export async function createJustEatGoDelivery(
  preparedPayload: unknown,
  reference: CourierBookingReference,
  config: JustEatGoBookingConfig,
  fetcher: typeof fetch = fetch,
  clock: () => number = Date.now,
): Promise<CourierBookingProviderResult> {
  const observedAt = new Date(clock()).toISOString();
  const parsed = jetPayloadSchema.safeParse(preparedPayload);
  if (
    !referenceSchema.safeParse(reference).success ||
    reference.providerBookingId !== null ||
    !parsed.success ||
    parsed.data.requestId !== reference.quoteId ||
    parsed.data.metadata.mealdeckReference !== reference.idempotencyKey ||
    parsed.data.vendorOrderId !== reference.vendorOrderId
  ) {
    return result("create", reference, observedAt, "invalid_request", { outcome: "rejected" });
  }
  if (!jetConfigSchema.safeParse(config).success || config.priceBasis !== "all_in") {
    return result("create", reference, observedAt, "invalid_configuration", {
      outcome: "rejected",
    });
  }
  const response = await requestJson(
    jetHost(config) + "/v1/delivery",
    "POST",
    config,
    fetcher,
    preparedPayload,
  );
  if (!response) return result("create", reference, observedAt, "provider_unavailable");
  if (response.status !== 202)
    return result("create", reference, observedAt, "provider_unavailable");
  const receipt = z.object({ requestId: id, collect: z.object({ id }) }).safeParse(response.body);
  if (!receipt.success) return result("create", reference, observedAt, "response_invalid");
  if (
    receipt.data.requestId !== reference.quoteId ||
    receipt.data.collect.id !== config.collectPointId
  ) {
    return result("create", reference, observedAt, "binding_mismatch");
  }
  // 202 is asynchronous acceptance, not proof that a logistics job exists.
  return result("create", reference, observedAt, "awaiting_confirmation");
}

export async function lookupJustEatGoDelivery(
  reference: CourierBookingReference,
  config: JustEatGoBookingConfig,
  fetcher: typeof fetch = fetch,
  clock: () => number = Date.now,
): Promise<CourierBookingProviderResult> {
  const observedAt = new Date(clock()).toISOString();
  if (!referenceSchema.safeParse(reference).success)
    return result("status", reference, observedAt, "invalid_request");
  if (!jetConfigSchema.safeParse(config).success)
    return result("status", reference, observedAt, "invalid_configuration");
  const response = await requestJson(
    jetHost(config) + "/v1/delivery/status/" + encodeURIComponent(reference.quoteId),
    "GET",
    config,
    fetcher,
  );
  if (!response || response.status !== 200)
    return result("status", reference, observedAt, "provider_unavailable");
  const parsed = jetResponseSchema.safeParse(response.body);
  if (!parsed.success) return result("status", reference, observedAt, "response_invalid");
  const data = parsed.data;
  if (
    data.metadata.mealdeckReference !== reference.idempotencyKey ||
    data.vendorOrderId !== reference.vendorOrderId ||
    (reference.providerBookingId !== null && data.orderId !== reference.providerBookingId)
  ) {
    return result("status", reference, observedAt, "binding_mismatch");
  }
  // The original request can include a separate return logistics job. Its
  // DELIVERED status is not evidence of delivery to the customer. The current
  // documented GET enum does not establish return-leg progression, so retain
  // the verified original order identity for operational review.
  if (data.deliveryProperties?.isReturn === true) {
    return result("status", reference, observedAt, "return_job_observed", {
      providerBookingId: data.orderId,
    });
  }
  if (jetStatuses[data.status] === "unknown") {
    return result("status", reference, observedAt, "awaiting_confirmation", {
      providerBookingId: data.orderId,
    });
  }
  return result("status", reference, observedAt, "verified", {
    outcome: "verified",
    providerBookingId: data.orderId,
    providerStatus: jetStatuses[data.status],
  });
}
