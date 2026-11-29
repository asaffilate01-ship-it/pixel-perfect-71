import { z } from "zod";
import { MarketplaceProviderError } from "./mealdeck-marketplace-providers.server";
import type { MarketplaceTransportOutcome } from "./mealdeck-marketplace-native-api.server";

const token = z
  .string()
  .min(16)
  .max(8192)
  .regex(/^[\x21-\x7e]+$/);
const timestamp = z.iso.datetime({ offset: true }).max(64);
const orderId = /^gb:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One explicit staff readiness signal per durable claim. HTTP 200 acknowledges
 * the signal only; it never supplies source order or physical handover authority.
 * https://api-docs.deliveroo.com/reference/create-prep-stage-1 */
export async function sendDeliverooMarketplaceReady(
  externalOrderId: string,
  accessToken: string,
  occurredAt: string,
  fetcher: typeof fetch = fetch,
  clock: () => number = Date.now,
): Promise<MarketplaceTransportOutcome> {
  const now = clock();
  const at = Date.parse(occurredAt);
  if (
    !orderId.test(externalOrderId) ||
    !token.safeParse(accessToken).success ||
    !timestamp.safeParse(occurredAt).success ||
    !/(?:Z|\+00:00)$/.test(occurredAt) ||
    !Number.isSafeInteger(now) ||
    now < 0 ||
    !Number.isFinite(at) ||
    at < now - 60 * 60_000 ||
    at > now + 5 * 60_000
  )
    throw new MarketplaceProviderError("provider_ready_request_unverified", 503);
  try {
    const response = await fetcher(
      "https://api.developers.deliveroo.com/order/v1/orders/" +
        encodeURIComponent(externalOrderId) +
        "/prep_stage",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer " + accessToken,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        // Preserve the saved command's original UTC timestamp and precision.
        body: JSON.stringify({ stage: "ready_for_collection", occurred_at: occurredAt }),
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (response.redirected) return "uncertain";
    await response.body?.cancel();
    return response.status === 200
      ? "acknowledged"
      : [400, 401, 404].includes(response.status)
        ? "rejected"
        : "uncertain";
  } catch {
    return "uncertain";
  }
}
