import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { marketplaceObservationSchema } from "./mealdeck-marketplace-protocol";

type Observation = z.infer<typeof marketplaceObservationSchema>;
type BaseConfig = { enabled: boolean; approval: string; externalStoreId: string };
export type MarketplaceProviderConfig = BaseConfig &
  (
    | { platform: "deliveroo"; webhookSecret: string }
    | {
        platform: "uber_eats";
        clientSecret: string;
        accessToken: string;
        environment: "production" | "sandbox";
        releaseMode: "standard" | "on_release";
      }
    | {
        platform: "just_eat";
        authorizationKey: string;
        hmacSecret?: string;
        currency: "GBP";
        eventKind: "order" | "cancelled";
      }
  );

/** Provider responsibility is not a Stripe capture, cash tender or settlement. */
export type MarketplacePaymentEvidence = {
  responsibility: "platform" | "cash_due" | "unknown";
  cashDuePence: number | null;
};
export type VerifiedMarketplaceProviderEvent = {
  platform: MarketplaceProviderConfig["platform"];
  externalStoreId: string;
  externalOrderId: string;
  eventId: string;
  bodySha256: string;
  occurredAt: string;
  kind: "order" | "cancelled" | "held";
  observation: Observation | null;
  paymentEvidence: MarketplacePaymentEvidence;
  notBefore: string | null;
  holdReason: string | null;
};

export class MarketplaceProviderError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
  ) {
    super(code);
    this.name = "MarketplaceProviderError";
  }
}

export const MARKETPLACE_PROVIDER_MAX_BYTES = 256_000;
const MAX_BYTES = MARKETPLACE_PROVIDER_MAX_BYTES;
const MAX_PENCE = 10_000_000;
const FUTURE_SKEW_MS = 300_000;
const unknownPayment: MarketplacePaymentEvidence = {
  responsibility: "unknown",
  cashDuePence: null,
};
const invalid = () => new MarketplaceProviderError("invalid_provider_event", 400);
const unauthorised = () => new MarketplaceProviderError("provider_not_authorised", 401);
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
};
const list = (value: unknown, max = 200): unknown[] => {
  if (!Array.isArray(value) || value.length > max) throw invalid();
  return value;
};
const optionalList = (value: unknown, max = 100) => (value == null ? [] : list(value, max));
const text = (value: unknown, max = 200): string => {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    [...value].length > max ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)
  )
    throw invalid();
  return value;
};
const identity = (value: unknown) => {
  const result = text(value);
  if (result.trim() !== result) throw invalid();
  return result;
};
const pence = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > MAX_PENCE)
    throw invalid();
  return value;
};
const quantity = (value: unknown): number => {
  const result = pence(value);
  if (result < 1 || result > 999) throw invalid();
  return result;
};
const note = (value: unknown): string | null => {
  if (value === undefined || value === null || value === "") return null;
  if (
    typeof value !== "string" ||
    [...value].length > 1_000 ||
    /\p{Cf}/u.test(value) ||
    [...value].some((char) => /\p{Cc}/u.test(char) && char !== "\n" && char !== "\t")
  )
    throw invalid();
  return value;
};
const notesTogether = (...values: unknown[]) => {
  const result = values
    .map(note)
    .filter((value): value is string => value !== null)
    .join("\n");
  return note(result);
};
function stamp(value: unknown, now: number): string {
  if (
    typeof value !== "string" ||
    !z.iso.datetime({ offset: true }).safeParse(value).success ||
    !Number.isFinite(Date.parse(value)) ||
    Date.parse(value) > now + FUTURE_SKEW_MS
  )
    throw invalid();
  return new Date(value).toISOString();
}
function unixSeconds(value: unknown, now: number): string {
  const parsed = typeof value === "string" && /^\d{1,12}$/.test(value) ? Number(value) : value;
  if (
    typeof parsed !== "number" ||
    !Number.isSafeInteger(parsed) ||
    parsed < 0 ||
    parsed * 1_000 > now + FUTURE_SKEW_MS
  )
    throw invalid();
  return new Date(parsed * 1_000).toISOString();
}
function futureStamp(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (
    typeof value !== "string" ||
    !z.iso.datetime({ offset: true }).safeParse(value).success ||
    !Number.isFinite(Date.parse(value))
  )
    throw invalid();
  return new Date(value).toISOString();
}
const money = (value: unknown, field: "amount" | "fractional") => {
  const amount = object(value);
  if (amount["currency_code"] !== "GBP") throw invalid();
  return pence(amount[field]);
};
function cashEvidence(value: unknown, field: "amount" | "fractional"): MarketplacePaymentEvidence {
  if (value === undefined || value === null) return unknownPayment;
  const cashDuePence = money(value, field);
  return { responsibility: cashDuePence > 0 ? "cash_due" : "platform", cashDuePence };
}
function sameSecret(actual: string | null, expected: string): boolean {
  if (actual === null) return false;
  const a = Buffer.from(actual, "utf8"),
    b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}
function verifyHexSignature(
  body: Uint8Array,
  signature: string | null,
  secret: string,
  prefix?: string,
) {
  if (!signature || !/^[a-f0-9]{64}$/.test(signature)) throw unauthorised();
  const digest = createHmac("sha256", secret);
  if (prefix !== undefined) digest.update(prefix, "utf8");
  if (!timingSafeEqual(Buffer.from(signature, "hex"), digest.update(body).digest()))
    throw unauthorised();
}
export async function readMarketplaceProviderBytes(
  body: ReadableStream<Uint8Array> | null,
): Promise<Uint8Array> {
  if (!body) throw invalid();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.byteLength;
      if (length > MAX_BYTES) {
        await reader.cancel();
        throw new MarketplaceProviderError("provider_payload_too_large", 413);
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, length);
}
function json(body: Uint8Array): Record<string, unknown> {
  try {
    return object(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)));
  } catch {
    throw invalid();
  }
}
function completedObservation(value: unknown): Observation {
  const result = marketplaceObservationSchema.safeParse(value);
  if (!result.success) throw invalid();
  return result.data;
}
function held(
  event: VerifiedMarketplaceProviderEvent,
  reason: string,
): VerifiedMarketplaceProviderEvent {
  return { ...event, kind: "held", observation: null, holdReason: reason };
}
function paymentHold(
  event: VerifiedMarketplaceProviderEvent,
): VerifiedMarketplaceProviderEvent | null {
  return event.paymentEvidence.responsibility === "platform" &&
    event.paymentEvidence.cashDuePence === 0
    ? null
    : held(
        event,
        event.paymentEvidence.responsibility === "cash_due" ? "cash_due" : "payment_unverified",
      );
}
function envelope(
  config: MarketplaceProviderConfig,
  hash: string,
  externalOrderId: string,
  eventId: string,
  occurredAt: string,
): VerifiedMarketplaceProviderEvent {
  return {
    platform: config.platform,
    externalStoreId: config.externalStoreId,
    externalOrderId,
    eventId: identity(eventId),
    bodySha256: hash,
    occurredAt,
    kind: "order",
    observation: null,
    paymentEvidence: unknownPayment,
    notBefore: null,
    holdReason: null,
  };
}

/**
 * Modern Deliveroo Order Events, not deprecated POS webhooks.
 * https://api-docs.deliveroo.com/docs/securing-webhooks
 * https://api-docs.deliveroo.com/docs/fulfillment-types
 * https://api-docs.deliveroo.com/reference/order-events-webhook-1
 */
function deliveroo(
  body: Uint8Array,
  headers: Headers,
  config: Extract<MarketplaceProviderConfig, { platform: "deliveroo" }>,
  hash: string,
  now: number,
): VerifiedMarketplaceProviderEvent {
  const sequence = identity(headers.get("x-deliveroo-sequence-guid"));
  verifyHexSignature(
    body,
    headers.get("x-deliveroo-hmac-sha256"),
    config.webhookSecret,
    sequence + " ",
  );
  if (headers.get("x-deliveroo-webhook-version") !== "1") throw invalid();
  const input = json(body),
    order = object(object(input["body"])["order"]);
  if (
    !new Set(["order.new", "order.status_update"]).has(String(input["event"])) ||
    headers.get("x-deliveroo-payload-type")?.toLowerCase() !== "event/" + String(input["event"])
  )
    throw invalid();
  if (identity(order["location_id"]) !== config.externalStoreId) throw unauthorised();
  const logs = list(order["status_log"], 100).map((value) => {
    const entry = object(value);
    return { state: text(entry["status"]), at: stamp(entry["at"], now) };
  });
  const state = text(order["status"]),
    matching = logs.filter((entry) => entry.state === state);
  if (!logs.length || !matching.length) throw invalid();
  const occurredAt = matching
    .map((entry) => entry.at)
    .sort()
    .at(-1)!;
  if (
    occurredAt !==
    logs
      .map((entry) => entry.at)
      .sort()
      .at(-1)
  )
    throw invalid();
  const event = envelope(config, hash, identity(order["id"]), sequence, occurredAt);
  if (state === "canceled" || state === "rejected") return { ...event, kind: "cancelled" };
  const states = { placed: "new", accepted: "accepted", confirmed: "preparing" } as const;
  if (!(state in states)) return held(event, "unsupported_order_state");
  const fulfilments = {
    customer: "collection",
    deliveroo: "platform_delivery",
    restaurant: "merchant_delivery",
  } as const;
  const fulfilment = text(order["fulfillment_type"]);
  if (!(fulfilment in fulfilments)) return held(event, "unsupported_fulfilment");
  event.paymentEvidence = cashEvidence(order["cash_due"], "fractional");
  const hold = paymentHold(event);
  if (hold) return hold;
  event.notBefore = futureStamp(order["start_preparing_at"]);
  if (order["asap"] !== true && order["asap"] !== false) throw invalid();
  if (order["asap"] === false && !event.notBefore) return held(event, "scheduled_time_unverified");
  event.observation = completedObservation({
    platform: config.platform,
    externalStoreId: config.externalStoreId,
    externalOrderId: event.externalOrderId,
    displayReference: identity(order["display_id"]),
    state: states[state as keyof typeof states],
    fulfilment: fulfilments[fulfilment as keyof typeof fulfilments],
    paymentResponsibility: "platform",
    paymentStatus: "provider_prepaid",
    cashDuePence: 0,
    currency: "GBP",
    preparationRequiresConfirmation: order["asap"] === false,
    totalPence: money(order["partner_order_total"], "fractional"),
    placedAt: logs.map((entry) => entry.at).sort()[0],
    observedAt: new Date(now).toISOString(),
    notes: notesTogether(order["order_notes"], order["cutlery_notes"]),
    evidence: { profileId: "deliveroo-order-events", profileVersion: "1" },
    items: list(order["items"]).map((value, index) => {
      const item = object(value),
        count = quantity(item["quantity"]);
      const total = money(item["total_price"], "fractional");
      return {
        externalLineId: "line-" + (index + 1),
        name: text(item["name"], 300),
        quantity: count,
        unitPricePence: total % count === 0 ? total / count : null,
        notes: note(item["notes"]),
        modifiers: optionalList(item["modifiers"]).map((value) => {
          const option = object(value);
          // Do not silently flatten a future nested schema or lose its preparation notes.
          if (optionalList(option["modifiers"]).length > 0) throw invalid();
          const optionNotes = note(option["notes"]);
          return {
            name: text(text(option["name"], 300) + (optionNotes ? " · " + optionNotes : ""), 300),
            quantity: quantity(option["quantity"]),
          };
        }),
      };
    }),
  });
  return event;
}

function uberModifiers(value: unknown, depth = 0): Observation["items"][number]["modifiers"] {
  if (depth > 4) throw invalid();
  const result: Observation["items"][number]["modifiers"] = [];
  for (const entry of optionalList(value)) {
    const group = object(entry),
      groupName = text(group["title"], 120);
    for (const value of optionalList(group["selected_items"])) {
      const item = object(value);
      result.push({
        name: text(groupName + " · " + text(item["title"], 170), 300),
        quantity: quantity(item["quantity"]),
      });
      result.push(...uberModifiers(item["selected_modifier_groups"], depth + 1));
    }
    for (const value of optionalList(group["removed_items"])) {
      const item = object(value);
      // The upstream removal often has quantity 0; retain the removal explicitly.
      result.push({
        name: text("Remove " + groupName + " · " + text(item["title"], 160), 300),
        quantity: 1,
      });
    }
    if (result.length > 100) throw invalid();
  }
  return result;
}

/**
 * Eats signs with the application CLIENT SECRET; Direct uses a different signing key.
 * https://developer.uber.com/docs/eats/guides/webhooks
 * https://developer.uber.com/docs/eats/references/api/v2/get-eats-order-orderid
 * Never follow resource_href from a callback, including an otherwise signed callback.
 */
async function uber(
  body: Uint8Array,
  headers: Headers,
  config: Extract<MarketplaceProviderConfig, { platform: "uber_eats" }>,
  hash: string,
  now: number,
  fetcher: typeof fetch,
): Promise<VerifiedMarketplaceProviderEvent> {
  verifyHexSignature(body, headers.get("x-uber-signature"), config.clientSecret);
  if (headers.get("x-environment") !== config.environment) throw unauthorised();
  const input = json(body),
    meta = object(input["meta"]),
    orderId = identity(meta["resource_id"]);
  if (!z.uuid().safeParse(orderId).success || identity(meta["user_id"]) !== config.externalStoreId)
    throw unauthorised();
  const event = envelope(
    config,
    hash,
    orderId,
    identity(input["event_id"]),
    unixSeconds(input["event_time"], now),
  );
  if (
    !new Set(["orders.notification", "orders.cancel", "orders.release"]).has(
      String(input["event_type"]),
    )
  )
    return held(event, "unsupported_event");
  let response: Response;
  try {
    response = await fetcher("https://api.uber.com/v2/eats/order/" + encodeURIComponent(orderId), {
      method: "GET",
      headers: { Authorization: "Bearer " + config.accessToken, Accept: "application/json" },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    throw new MarketplaceProviderError("provider_order_unavailable", 503);
  }
  if (!response.ok || response.redirected)
    throw new MarketplaceProviderError("provider_order_unavailable", 503);
  const order = json(await readMarketplaceProviderBytes(response.body));
  return normalizeUberOrder(order, config, event, String(input["event_type"]), now);
}

function normalizeUberOrder(
  order: Record<string, unknown>,
  config: Extract<MarketplaceProviderConfig, { platform: "uber_eats" }>,
  event: VerifiedMarketplaceProviderEvent,
  eventType: string,
  now: number,
): VerifiedMarketplaceProviderEvent {
  const orderId = event.externalOrderId;
  if (
    identity(order["id"]) !== orderId ||
    identity(object(order["store"])["id"]) !== config.externalStoreId
  )
    throw unauthorised();
  if (order["current_state"] === "CANCELED") return { ...event, kind: "cancelled" };
  // POS denial can still fall back to the merchant tablet. It is not proof of
  // final cancellation and must not create an irreversible cancellation tombstone.
  if (order["current_state"] === "DENIED") return held(event, "pos_denied_review");
  if (eventType === "orders.cancel") return held(event, "cancellation_not_confirmed");
  const states = { CREATED: "new", ACCEPTED: "accepted", FINISHED: "handed_over" } as const;
  const state = text(order["current_state"]);
  if (!(state in states)) return held(event, "unsupported_order_state");
  const fulfilments = {
    PICK_UP: "collection",
    DELIVERY_BY_UBER: "platform_delivery",
    DELIVERY_BY_RESTAURANT: "merchant_delivery",
  } as const;
  const fulfilment = text(order["type"]);
  if (!(fulfilment in fulfilments)) return held(event, "unsupported_fulfilment");
  const charges = object(object(order["payment"])["charges"]);
  event.paymentEvidence = cashEvidence(charges["cash_amount_due"], "amount");
  // cash_amount_due is documented only for merchant delivery. Its absence there is unknown.
  if (charges["cash_amount_due"] == null && fulfilment !== "DELIVERY_BY_RESTAURANT")
    event.paymentEvidence = { responsibility: "platform", cashDuePence: 0 };
  const hold = paymentHold(event);
  if (hold) return hold;
  if (config.releaseMode === "on_release" && eventType !== "orders.release" && state === "ACCEPTED")
    return held(event, "awaiting_kitchen_release");
  const cart = object(order["cart"]);
  if (optionalList(cart["fulfillment_issues"]).length > 0)
    return held(event, "fulfilment_issue_review");
  const packaging = order["packaging"] == null ? null : object(order["packaging"]);
  const disposables =
    packaging?.["disposable_items"] == null ? null : object(packaging["disposable_items"]);
  const cutlery =
    disposables?.["should_include"] === true
      ? "Include disposable items"
      : disposables?.["should_include"] === false
        ? "No disposable items"
        : null;
  event.observation = completedObservation({
    platform: config.platform,
    externalStoreId: config.externalStoreId,
    externalOrderId: orderId,
    displayReference: identity(order["display_id"]),
    state: states[state as keyof typeof states],
    fulfilment: fulfilments[fulfilment as keyof typeof fulfilments],
    paymentResponsibility: "platform",
    paymentStatus: "provider_prepaid",
    cashDuePence: 0,
    currency: "GBP",
    // Merchant amount, not a declaration of customer total or settled net proceeds.
    totalPence: money(charges["total"], "amount"),
    placedAt: stamp(order["placed_at"], now),
    observedAt: new Date(now).toISOString(),
    notes: notesTogether(cart["special_instructions"], cutlery),
    evidence: { profileId: "uber-eats-order-api", profileVersion: "2" },
    items: list(cart["items"]).map((value) => {
      const item = object(value);
      if (optionalList(item["special_requests"]).length > 0) throw invalid();
      return {
        externalLineId: identity(item["instance_id"]),
        name: text(item["title"], 300),
        quantity: quantity(item["quantity"]),
        unitPricePence: money(object(item["price"])["unit_price"], "amount"),
        modifiers: uberModifiers(item["selected_modifier_groups"]),
        notes: note(item["special_instructions"]),
      };
    }),
  });
  return event;
}

/** A real authenticated GET, never a fabricated webhook or browser observation.
 * The read starts before its occurredAt evidence; later concurrent source events
 * retain ordering priority. On-release stores require the signed release event. */
export async function readUberMarketplaceOrder(input: {
  externalStoreId: string;
  externalOrderId: string;
  accessToken: string;
  readbackId: string;
  now?: number;
  fetcher?: typeof fetch;
  clock?: () => number;
}): Promise<VerifiedMarketplaceProviderEvent> {
  const now = input.now ?? Date.now(),
    fetcher = input.fetcher ?? fetch;
  if (
    !z.uuid().safeParse(input.externalOrderId).success ||
    !z.uuid().safeParse(input.readbackId).success ||
    !Number.isSafeInteger(now) ||
    now < 0 ||
    !input.accessToken ||
    /[\r\n\0]/.test(input.accessToken)
  )
    throw invalid();
  identity(input.externalStoreId);
  let response: Response;
  try {
    response = await fetcher(
      "https://api.uber.com/v2/eats/order/" + encodeURIComponent(input.externalOrderId),
      {
        method: "GET",
        headers: { Authorization: "Bearer " + input.accessToken, Accept: "application/json" },
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(8_000),
      },
    );
  } catch {
    throw new MarketplaceProviderError("provider_order_unavailable", 503);
  }
  if (!response.ok || response.redirected)
    throw new MarketplaceProviderError("provider_order_unavailable", 503);
  const bytes = await readMarketplaceProviderBytes(response.body),
    verifiedAt = input.clock?.() ?? Date.now();
  const config: Extract<MarketplaceProviderConfig, { platform: "uber_eats" }> = {
    platform: "uber_eats",
    externalStoreId: input.externalStoreId,
    enabled: true,
    approval: "signed-off",
    accessToken: input.accessToken,
    clientSecret: "readback-does-not-use-webhook-secret",
    environment: "production",
    releaseMode: "standard",
  };
  return normalizeUberOrder(
    json(bytes),
    config,
    envelope(
      config,
      createHash("sha256").update(bytes).digest("hex"),
      input.externalOrderId,
      "readback:" + input.readbackId,
      new Date(now).toISOString(),
    ),
    "source.readback",
    verifiedAt,
  );
}

function jetModifiers(value: unknown, depth = 0): Observation["items"][number]["modifiers"] {
  if (depth > 4) throw invalid();
  const result: Observation["items"][number]["modifiers"] = [];
  for (const child of optionalList(value)) {
    const item = object(child);
    if (optionalList(item["items"]).length > 0) throw invalid();
    const optionNotes = note(item["notes"]);
    result.push({
      name: text(text(item["name"], 200) + (optionNotes ? " · " + optionNotes : ""), 300),
      quantity: item["quantity"] === undefined ? 1 : quantity(item["quantity"]),
    });
    result.push(...jetModifiers(item["children"], depth + 1));
    if (result.length > 100) throw invalid();
  }
  return result;
}

/**
 * Official JET Connect OpenAPI, not the older unrelated Just Eat order API:
 * https://uk.api.just-eat.io/docs/jetconnect/openapi.yaml
 * `t` is NOT part of the documented HMAC message. Persistent event/body dedupe,
 * not that unsigned timestamp alone, is the replay boundary.
 */
function justEat(
  body: Uint8Array,
  headers: Headers,
  config: Extract<MarketplaceProviderConfig, { platform: "just_eat" }>,
  hash: string,
  now: number,
): VerifiedMarketplaceProviderEvent {
  if (!sameSecret(headers.get("authorization"), config.authorizationKey)) throw unauthorised();
  if (config.eventKind === "order" && config.hmacSecret) {
    const signature = /^HMAC-SHA256 t=(\d{13}),signature=([A-Za-z0-9+/]{43}=)$/.exec(
      headers.get("x-jet-connect-hash") ?? "",
    );
    if (!signature || Math.abs(now - Number(signature[1])) > FUTURE_SKEW_MS) throw unauthorised();
    const expected = createHmac("sha256", config.hmacSecret).update(body).digest();
    const actual = Buffer.from(signature[2]!, "base64");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
      throw unauthorised();
  }
  const order = json(body);
  if (config.eventKind === "cancelled") {
    const at = stamp(order["happenedAt"], now),
      id = identity(order["orderID"]);
    return {
      ...envelope(
        config,
        hash,
        id,
        "cancel:" +
          createHash("sha256")
            .update(id + "\n" + at)
            .digest("hex"),
        at,
      ),
      kind: "cancelled",
    };
  }
  if (identity(order["posLocationId"]) !== config.externalStoreId || config.currency !== "GBP")
    throw unauthorised();
  const id = identity(order["id"]),
    occurredAt = unixSeconds(order["created_at"], now);
  const transmission =
    order["transmission_id"] === undefined ? "" : identity(order["transmission_id"]);
  const event = envelope(
    config,
    hash,
    id,
    "order:" +
      createHash("sha256")
        .update(id + "\n" + transmission)
        .digest("hex"),
    occurredAt,
  );
  const fulfilments = {
    "collection-by-customer": "collection",
    "delivery-by-delivery-partner": "platform_delivery",
    "delivery-by-merchant": "merchant_delivery",
  } as const;
  const fulfilment = text(order["type"]);
  if (!(fulfilment in fulfilments)) return held(event, "unsupported_fulfilment");
  const payment = object(order["payment"]),
    totalPence = pence(object(payment["final"])["inc_tax"]);
  event.paymentEvidence =
    order["payment_method"] === "CARD"
      ? { responsibility: "platform", cashDuePence: 0 }
      : order["payment_method"] === "CASH"
        ? { responsibility: "cash_due", cashDuePence: totalPence }
        : unknownPayment;
  const hold = paymentHold(event);
  if (hold) return hold;
  const rows = [...list(order["items"])];
  // JET moves promotion items out of the top-level array; never silently omit them.
  for (const value of optionalList(order["promotions"]))
    rows.push(...optionalList(object(value)["items"], 200));
  if (rows.length > 200) throw invalid();
  event.observation = completedObservation({
    platform: config.platform,
    externalStoreId: config.externalStoreId,
    externalOrderId: id,
    displayReference: identity(order["third_party_order_reference"]),
    state: "new",
    fulfilment: fulfilments[fulfilment as keyof typeof fulfilments],
    paymentResponsibility: "platform",
    paymentStatus: "provider_prepaid",
    cashDuePence: 0,
    currency: "GBP",
    totalPence,
    placedAt: occurredAt,
    observedAt: new Date(now).toISOString(),
    notes: note(order["kitchen_notes"]),
    evidence: { profileId: "jet-connect-dispatch", profileVersion: "0.0.1" },
    items: rows.map((value, index) => {
      const item = object(value);
      if (optionalList(item["items"]).length > 0) throw invalid();
      const weight = item["netQuantity"] === undefined ? null : pence(item["netQuantity"]) + " g";
      return {
        externalLineId: "line-" + (index + 1),
        name: text(item["name"], 300),
        quantity: item["quantity"] === undefined ? 1 : quantity(item["quantity"]),
        unitPricePence: null,
        modifiers: jetModifiers(item["children"]),
        notes: notesTogether(item["notes"], weight),
      };
    }),
  });
  return event;
}

/** Shared local validation only; provider acceptance and live traffic are separate evidence. */
export function assertMarketplaceProviderConfig(config: MarketplaceProviderConfig): void {
  if (config.enabled !== true || config.approval !== "signed-off")
    throw new MarketplaceProviderError("provider_unconfigured", 503);
  identity(config.externalStoreId);
  const secretValid = (secret: unknown, min = 16): secret is string =>
    typeof secret === "string" &&
    secret.length >= min &&
    secret.length <= 4_096 &&
    !/[\r\n\0]/.test(secret);
  if (
    (config.platform === "deliveroo" && !secretValid(config.webhookSecret)) ||
    (config.platform === "uber_eats" &&
      (!secretValid(config.clientSecret) ||
        !secretValid(config.accessToken) ||
        !["production", "sandbox"].includes(config.environment) ||
        !["standard", "on_release"].includes(config.releaseMode))) ||
    (config.platform === "just_eat" &&
      (!secretValid(config.authorizationKey, 24) ||
        (config.hmacSecret !== undefined && !secretValid(config.hmacSecret)) ||
        config.currency !== "GBP" ||
        !["order", "cancelled"].includes(config.eventKind)))
  )
    throw new MarketplaceProviderError("provider_unconfigured", 503);
}

/**
 * Server-only parsing boundary. The caller MUST persist eventId + bodySha256 and
 * the observation atomically under its provisioned connector/store before ACK.
 * Different payloads for one event must hold for review; a retry must not reinsert.
 * No order, payment, acceptance, outbound command or delivery is created here.
 */
export async function verifyMarketplaceProviderEvent(input: {
  request: Request;
  config: MarketplaceProviderConfig;
  now?: number;
  fetcher?: typeof fetch;
}): Promise<VerifiedMarketplaceProviderEvent> {
  const { request, config, fetcher = fetch } = input;
  const now = input.now ?? Date.now();
  if (!Number.isSafeInteger(now) || now < 0)
    throw new MarketplaceProviderError("provider_unconfigured", 503);
  assertMarketplaceProviderConfig(config);
  if (request.method !== "POST") throw new MarketplaceProviderError("method_not_allowed", 405);
  if (
    request.headers.has("Origin") ||
    request.headers.has("Cookie") ||
    request.headers.has("Sec-Fetch-Site")
  )
    throw unauthorised();
  if (
    request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !==
    "application/json"
  )
    throw new MarketplaceProviderError("invalid_provider_content_type", 415);
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_BYTES))
    throw new MarketplaceProviderError("provider_payload_too_large", 413);
  const body = await readMarketplaceProviderBytes(request.body),
    hash = createHash("sha256").update(body).digest("hex");
  switch (config.platform) {
    case "deliveroo":
      return deliveroo(body, request.headers, config, hash, now);
    case "uber_eats":
      return uber(body, request.headers, config, hash, now, fetcher);
    case "just_eat":
      return justEat(body, request.headers, config, hash, now);
    default:
      throw new MarketplaceProviderError("provider_unconfigured", 503);
  }
}
