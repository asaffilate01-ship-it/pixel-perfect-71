import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/** Authenticated notifications only request recovery of an existing attempt.
 * They never establish a booking status, physical handover or customer payment.
 * https://developer.uber.com/docs/deliveries/guides/webhooks
 * https://uk.api.just-eat.io/docs/daas/openapi.yaml
 */
export type CourierEventProvider = "uber_direct" | "just_eat_go";
export type CourierEventConfig =
  | { provider: "uber_direct"; account: string; live: true; signingKey: string }
  | {
      provider: "just_eat_go";
      account: string;
      live: true;
      authType: "TOKEN";
      secret: string;
    }
  | {
      provider: "just_eat_go";
      account: string;
      live: true;
      authType: "BASIC";
      secret: string;
      username: string;
    };

export type CourierEventSignal = {
  provider: CourierEventProvider;
  account: string;
  live: true;
  eventId: string;
  eventAt: string;
  kind: string;
  bodySha256: string;
  /** The private immutable md_ attempt reference, when the event supplies it. */
  reference: string | null;
  /** Uber quote ID or the original JET estimate/request ID. */
  quoteId: string | null;
  /** Original Uber del_ ID or JET orderId, never a JET logistics deliveryId. */
  providerBookingId: string | null;
};

export class CourierEventError extends Error {
  constructor(
    public readonly code:
      | "courier_events_unavailable"
      | "courier_event_not_authorised"
      | "courier_event_too_large"
      | "invalid_courier_event",
    public readonly status: number,
  ) {
    super(code);
    this.name = "CourierEventError";
  }
}

export const MAX_COURIER_EVENT_BYTES = 131_072;
export const COURIER_EVENT_MAX_AGE_MS = 24 * 60 * 60 * 1_000;
export const COURIER_EVENT_FUTURE_SKEW_MS = 5 * 60 * 1_000;
const id = z.string().regex(/^[A-Za-z0-9_-]{1,120}$/);
const secret = z
  .string()
  .min(32)
  .max(4096)
  .regex(/^[\x21-\x7e]+$/);
const username = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[\x21-\x39\x3b-\x7e]+$/);
const reference = z.string().regex(/^md_[0-9a-f]{32}$/);
const uberDeliveryId = z.string().regex(/^del_[A-Za-z0-9_-]{1,100}$/);
const uberQuoteId = z.string().regex(/^dqt_[A-Za-z0-9_-]{1,100}$/);
const eventKind = z.string().regex(/^[A-Za-z0-9_.-]{1,80}$/);
const timestamp = z.iso.datetime({ offset: true });
const configSchema = z.union([
  z.strictObject({
    provider: z.literal("uber_direct"),
    account: id,
    live: z.literal(true),
    signingKey: secret,
  }),
  z.strictObject({
    provider: z.literal("just_eat_go"),
    account: id,
    live: z.literal(true),
    authType: z.literal("TOKEN"),
    secret,
  }),
  z.strictObject({
    provider: z.literal("just_eat_go"),
    account: id,
    live: z.literal(true),
    authType: z.literal("BASIC"),
    secret,
    username,
  }),
]);
const invalid = () => new CourierEventError("invalid_courier_event", 400);
const unauthorised = () => new CourierEventError("courier_event_not_authorised", 401);

/** Recovery is separately commissioned and continues when new bookings stop.
 * OAuth availability is checked by the readback worker, independently of inbox
 * authentication, so provider outages do not discard a valid notification. */
export function courierRecoveryProviderEnabled(
  env: Record<string, string | undefined>,
  provider: CourierEventProvider,
): boolean {
  if (
    env["MEALDECK_COURIER_RECOVERY_ENABLED"] !== "true" ||
    env["MEALDECK_COURIER_RECOVERY_APPROVAL"] !== "signed-off"
  )
    return false;
  if (provider === "uber_direct") {
    return (
      env["MEALDECK_UBER_DIRECT_APPROVAL"] === "signed-off" &&
      id.safeParse(env["MEALDECK_UBER_DIRECT_CUSTOMER_ID"]).success
    );
  }
  if (provider !== "just_eat_go") return false;
  return (
    env["MEALDECK_JUST_EAT_GO_APPROVAL"] === "signed-off" &&
    env["MEALDECK_JUST_EAT_GO_ENVIRONMENT"] === "production" &&
    env["MEALDECK_JUST_EAT_GO_ACCOUNT_CURRENCY"] === "GBP" &&
    id.safeParse(env["MEALDECK_JUST_EAT_GO_COLLECT_POINT_ID"]).success
  );
}

export function readCourierEventConfig(
  env: Record<string, string | undefined>,
  provider: CourierEventProvider,
): CourierEventConfig | null {
  if (!courierRecoveryProviderEnabled(env, provider)) return null;
  const config =
    provider === "uber_direct"
      ? {
          provider,
          live: true,
          account: env["MEALDECK_UBER_DIRECT_CUSTOMER_ID"],
          signingKey: env["MEALDECK_UBER_DIRECT_WEBHOOK_SIGNING_KEY"],
        }
      : {
          provider,
          live: true,
          account: env["MEALDECK_JUST_EAT_GO_COLLECT_POINT_ID"],
          authType: env["MEALDECK_JUST_EAT_GO_WEBHOOK_AUTH_TYPE"],
          secret: env["MEALDECK_JUST_EAT_GO_WEBHOOK_SECRET"],
          ...(env["MEALDECK_JUST_EAT_GO_WEBHOOK_AUTH_TYPE"] === "BASIC"
            ? { username: env["MEALDECK_JUST_EAT_GO_WEBHOOK_USERNAME"] }
            : {}),
        };
  const parsed = configSchema.safeParse(config);
  return parsed.success ? parsed.data : null;
}

function equalSecret(received: string | null, expected: string): boolean {
  if (received === null || received.length === 0 || received.length > 8192) return false;
  return timingSafeEqual(
    createHash("sha256").update(received, "utf8").digest(),
    createHash("sha256").update(expected, "utf8").digest(),
  );
}

function authenticate(raw: Uint8Array, headers: Headers, config: CourierEventConfig): void {
  if (config.provider === "uber_direct") {
    const primary = headers.get("x-uber-signature");
    const legacy = headers.get("x-postmates-signature");
    const signatures = [primary, legacy].filter((value): value is string => value !== null);
    const expected = createHmac("sha256", config.signingKey).update(raw).digest();
    // Both documented aliases work. Conflicting or malformed supplied aliases
    // are rejected instead of letting one valid value mask another header.
    if (
      !signatures.length ||
      signatures.some(
        (value) =>
          !/^[0-9a-f]{64}$/i.test(value) || !timingSafeEqual(Buffer.from(value, "hex"), expected),
      )
    )
      throw unauthorised();
    return;
  }
  if (config.authType === "TOKEN") {
    if (headers.has("authorization") || !equalSecret(headers.get("x-api-key"), config.secret)) {
      throw unauthorised();
    }
    return;
  }
  const expected =
    "Basic " + Buffer.from(config.username + ":" + config.secret, "utf8").toString("base64");
  if (headers.has("x-api-key") || !equalSecret(headers.get("authorization"), expected)) {
    throw unauthorised();
  }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}
function read<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw invalid();
  return parsed.data;
}
function eventTime(value: unknown, now: number): string {
  const at = Date.parse(read(timestamp, value));
  if (
    !Number.isFinite(now) ||
    !Number.isFinite(at) ||
    at > now + COURIER_EVENT_FUTURE_SKEW_MS ||
    at < now - COURIER_EVENT_MAX_AGE_MS
  ) {
    throw invalid();
  }
  return new Date(at).toISOString();
}

/** Verifies unchanged bytes before parsing. Returned data contains no address,
 * contact, courier location, tracking URL, proof of delivery or provider status.
 * Event timestamps are admission evidence only; a worker must obtain a fresh
 * authenticated GET with its own local observation time before recording status.
 * Duplicate/colliding event IDs are enforced by the durable inbox, not memory.
 */
export async function parseAuthenticatedCourierEvent(
  rawBody: Uint8Array,
  headers: Headers,
  configuration: CourierEventConfig,
  clock: () => number = Date.now,
): Promise<CourierEventSignal | null> {
  const config = configSchema.safeParse(configuration);
  if (!config.success) throw new CourierEventError("courier_events_unavailable", 503);
  if (!(rawBody instanceof Uint8Array) || !rawBody.byteLength) throw invalid();
  if (rawBody.byteLength > MAX_COURIER_EVENT_BYTES) {
    throw new CourierEventError("courier_event_too_large", 413);
  }
  const raw = Buffer.from(rawBody);
  authenticate(raw, headers, config.data);
  let body: Record<string, unknown>;
  try {
    body = object(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)));
  } catch {
    throw invalid();
  }
  const kind = read(eventKind, body[config.data.provider === "uber_direct" ? "kind" : "type"]);
  const common = {
    provider: config.data.provider,
    account: config.data.account,
    live: true as const,
    kind,
    bodySha256: createHash("sha256").update(raw).digest("hex"),
  };
  if (config.data.provider === "uber_direct") {
    if (kind !== "event.delivery_status") return null;
    const data = object(body["data"]);
    const deliveryId = read(uberDeliveryId, body["delivery_id"]);
    if (
      body["customer_id"] !== config.data.account ||
      body["live_mode"] !== true ||
      data["live_mode"] !== true ||
      data["id"] !== deliveryId ||
      data["kind"] !== "delivery" ||
      read(eventKind, body["status"]) !== read(eventKind, data["status"])
    )
      throw invalid();
    return {
      ...common,
      eventId: read(z.string().regex(/^evt_[A-Za-z0-9_-]{1,100}$/), body["id"]),
      eventAt: eventTime(body["created"], clock()),
      reference: read(reference, data["external_id"]),
      quoteId: read(uberQuoteId, data["quote_id"]),
      providerBookingId: deliveryId,
    };
  }
  if (
    !["COURIERJOBSTATUS", "DELIVERYCREATED", "CANCELJOBSTATUS", "DELIVERYREJECTED"].includes(kind)
  ) {
    return null;
  }
  const data = object(body["data"]);
  const metadata = data["metadata"] == null ? null : object(data["metadata"]);
  const suppliedReference = metadata?.["mealdeckReference"];
  return {
    ...common,
    eventId: read(z.uuid(), body["id"]),
    eventAt: eventTime(body["timestamp"], clock()),
    reference: suppliedReference === undefined ? null : read(reference, suppliedReference),
    quoteId: read(id, data["requestId"]),
    providerBookingId: data["orderId"] == null ? null : read(id, data["orderId"]),
  };
}
