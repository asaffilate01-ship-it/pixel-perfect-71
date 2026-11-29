import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { marketplaceProviderConfigForConnector } from "./mealdeck-marketplace-ingest.server";
import {
  assertMarketplaceProviderConfig,
  MarketplaceProviderError,
} from "./mealdeck-marketplace-providers.server";
import { operationalEvidenceFresh } from "./mealdeck-ops-evidence";
import { createPaymentClients, PAYMENT_NO_STORE } from "./mealdeck-payment-server-core";
import type { MealDeckRuntimeEnv } from "./mealdeck-runtime-config";

export const MARKETPLACE_DRIVER_STATUS_MAX_BYTES = 16_384;
const MAX_EVENT_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const FUTURE_SKEW_MS = 5 * 60 * 1000;
const statusSchema = z.enum([
  "driverArrivingAtRestaurant",
  "driverAtRestaurant",
  "onItsWay",
  "delivered",
]);
const timestamp = z.iso.datetime({ offset: true }).max(64);
const payloadSchema = z.strictObject({
  orderID: z
    .string()
    .min(1)
    .max(400)
    .refine(
      (value) =>
        [...value].length <= 200 &&
        value.trim() === value &&
        !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value),
    ),
  driverStatus: z.strictObject({ code: statusSchema }),
  // JET documents UTC RFC3339. Preserve the original precision and spelling for
  // its required echo and the database's semantic timestamp deduplication.
  happenedAt: timestamp.refine((value) => /(?:Z|\+00:00)$/.test(value)),
});
const receiptSchema = z.strictObject({
  received: z.literal(true),
  duplicate: z.boolean(),
  checkedAt: timestamp,
});

export type MarketplaceDriverStatusEvent = {
  externalStoreId: string;
  externalOrderId: string;
  status: z.infer<typeof statusSchema>;
  happenedAt: string;
  bodySha256: string;
};

class DriverStatusProblem extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
  ) {
    super(code);
    this.name = "DriverStatusProblem";
  }
}

const failure = (code: string, status: number) =>
  Response.json({ message: code }, { status, headers: PAYMENT_NO_STORE });

function authorise(headers: Headers, expected: string) {
  if (headers.has("Origin") || headers.has("Cookie") || headers.has("Sec-Fetch-Site"))
    throw new DriverStatusProblem("driver_status_not_authorised", 403);
  const supplied = headers.get("Authorization");
  if (!supplied || supplied.length > 4096)
    throw new DriverStatusProblem("driver_status_not_authorised", 401);
  const left = Buffer.from(supplied, "utf8");
  const right = Buffer.from(expected, "utf8");
  if (left.length !== right.length || !timingSafeEqual(left, right))
    throw new DriverStatusProblem("driver_status_not_authorised", 401);
}

async function readBody(request: Request): Promise<Uint8Array> {
  if (
    request.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase() !==
      "application/json" ||
    ![null, "identity"].includes(request.headers.get("Content-Encoding"))
  )
    throw new DriverStatusProblem("invalid_driver_status_content_type", 415);
  const declared = request.headers.get("Content-Length");
  if (
    declared !== null &&
    (!/^\d+$/.test(declared) || Number(declared) > MARKETPLACE_DRIVER_STATUS_MAX_BYTES)
  )
    throw new DriverStatusProblem("driver_status_too_large", 413);
  const reader = request.body?.getReader();
  if (!reader) throw new DriverStatusProblem("invalid_driver_status", 400);
  const chunks: Uint8Array[] = [];
  let size = 0;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void reader.cancel().catch(() => undefined);
  }, 5_000);
  try {
    while (true) {
      const next = await reader.read();
      if (timedOut) throw new DriverStatusProblem("driver_status_read_timeout", 408);
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MARKETPLACE_DRIVER_STATUS_MAX_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw new DriverStatusProblem("driver_status_too_large", 413);
      }
      chunks.push(next.value);
    }
    if (size === 0) throw new DriverStatusProblem("invalid_driver_status", 400);
    const body = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      body.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return body;
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}

/**
 * Official JET Connect Driver Status Notification only:
 * https://uk.api.just-eat.io/docs/jetconnect/openapi.yaml
 *
 * Its example orderID is the Receive Order example id, not the customer-facing
 * third_party_order_reference. The database additionally requires commissioned
 * dispatch_id_exact mapping and binds only that original connector/order ID.
 * Never use an alternative ID, infer restaurant acceptance or update an order.
 */
export async function handleMarketplaceDriverStatusRequest(
  request: Request,
  env: MealDeckRuntimeEnv,
  connectorId: string,
  fetcher: typeof fetch = fetch,
  clock: () => number = Date.now,
): Promise<Response> {
  if (request.method !== "POST")
    return Response.json(
      { message: "method_not_allowed" },
      { status: 405, headers: { ...PAYMENT_NO_STORE, Allow: "POST" } },
    );
  const snapshot = Object.freeze({ ...env });
  if (
    snapshot["MEALDECK_JUST_EAT_DRIVER_STATUS_ENABLED"] !== "true" ||
    snapshot["MEALDECK_JUST_EAT_DRIVER_STATUS_APPROVAL"] !== "signed-off"
  )
    return failure("driver_status_unconfigured", 503);
  try {
    const config = marketplaceProviderConfigForConnector(snapshot, connectorId, "order");
    if (config.platform !== "just_eat") return failure("driver_status_not_found", 404);
    assertMarketplaceProviderConfig(config);
    // This published callback uses the configured key; order HMAC is not part
    // of its header contract. Authenticate before reading or parsing the body.
    authorise(request.headers, config.authorizationKey);
    const body = await readBody(request);
    let value: unknown;
    try {
      value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    } catch {
      throw new DriverStatusProblem("invalid_driver_status", 400);
    }
    const payload = payloadSchema.safeParse(value);
    const now = clock();
    if (
      !payload.success ||
      !Number.isSafeInteger(now) ||
      now < 0 ||
      !Number.isFinite(Date.parse(payload.data.happenedAt)) ||
      Date.parse(payload.data.happenedAt) < now - MAX_EVENT_AGE_MS ||
      Date.parse(payload.data.happenedAt) > now + FUTURE_SKEW_MS
    )
      throw new DriverStatusProblem("invalid_driver_status", 400);
    const event: MarketplaceDriverStatusEvent = {
      externalStoreId: config.externalStoreId,
      externalOrderId: payload.data.orderID,
      status: payload.data.driverStatus.code,
      happenedAt: payload.data.happenedAt,
      bodySha256: createHash("sha256").update(body).digest("hex"),
    };
    const clients = createPaymentClients(snapshot, fetcher);
    if (!clients) return failure("driver_status_unconfigured", 503);
    const { data, error } = await clients.service
      .rpc("mealdeck_marketplace_receive_courier_status", {
        p_tenant: clients.config.tenantId,
        p_location: clients.config.locationId,
        p_connector: connectorId,
        p_event: event,
      })
      .abortSignal(AbortSignal.timeout(5_000));
    if (error) throw new DriverStatusProblem("driver_status_storage_unavailable", 500);
    const receipt = receiptSchema.safeParse(data);
    if (!receipt.success || !operationalEvidenceFresh(receipt.data.checkedAt, clock()))
      throw new DriverStatusProblem("driver_status_storage_unverified", 500);
    // The provider requires the same documented payload, without local IDs,
    // match results or deduplication details. Acknowledgement is receipt only.
    return Response.json(payload.data, { headers: PAYMENT_NO_STORE });
  } catch (error) {
    if (error instanceof DriverStatusProblem || error instanceof MarketplaceProviderError)
      return failure(error.code, error.status);
    return failure("driver_status_unavailable", 500);
  }
}
