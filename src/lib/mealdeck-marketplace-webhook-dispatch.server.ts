import { z } from "zod";
import { handleMarketplaceProviderRequest } from "./mealdeck-marketplace-ingest.server";
import { PAYMENT_NO_STORE } from "./mealdeck-payment-server-core";
import {
  MARKETPLACE_PROVIDER_MAX_BYTES,
  MarketplaceProviderError,
  readMarketplaceProviderBytes,
} from "./mealdeck-marketplace-providers.server";
import type { MealDeckRuntimeEnv } from "./mealdeck-runtime-config";

const platformSchema = z.enum(["deliveroo", "uber_eats", "just_eat"]);
const storeIdSchema = z.string().min(1).max(200)
  .refine(value => value.trim() === value && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value));
// This selects a candidate only. The existing handler validates the entire
// configuration and verifies its signature/store binding before any RPC.
const routingSchema = z.array(z.object({
  connectorId: z.uuid(), platform: platformSchema, externalStoreId: storeIdSchema,
})).max(100);
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new MarketplaceProviderError("invalid_provider_event", 400);
  return value as Record<string, unknown>;
};

/**
 * Uber permits one primary webhook per app; Deliveroo configures Order Events
 * at integrator level. Multiple brand stores therefore share one callback.
 * https://developer.uber.com/docs/eats/guides/webhooks
 * https://api-docs.deliveroo.com/reference/put-order-events-webhook-config
 *
 * The unsigned store hint only chooses which trusted verifier to try. It never
 * supplies tenant, kitchen, connector, credentials or observation authority.
 * Original bytes reach that verifier unchanged; mismatched hints fail auth.
 * JET cancellations lack a store field and use their dedicated connector URL.
 */
export async function handleMarketplaceProviderWebhook(
  request: Request, env: MealDeckRuntimeEnv, requestedPlatform: string,
  fetcher: typeof fetch = fetch, clock: () => number = Date.now,
): Promise<Response> {
  try {
    if (request.method !== "POST") return Response.json({ error: "method_not_allowed" }, {
      status: 405, headers: { ...PAYMENT_NO_STORE, Allow: "POST" },
    });
    const platform = platformSchema.safeParse(requestedPlatform);
    if (!platform.success) throw new MarketplaceProviderError("marketplace_not_found", 404);
    if (request.headers.has("Origin") || request.headers.has("Cookie") || request.headers.has("Sec-Fetch-Site"))
      throw new MarketplaceProviderError("provider_not_authorised", 403);
    if (env["MEALDECK_MARKETPLACE_PROVIDERS_ENABLED"] !== "true" ||
        env["MEALDECK_MARKETPLACE_PROVIDERS_APPROVAL"] !== "signed-off")
      throw new MarketplaceProviderError("marketplace_unconfigured", 503);
    if (request.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json")
      throw new MarketplaceProviderError("invalid_provider_content_type", 415);
    const declared = request.headers.get("Content-Length");
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MARKETPLACE_PROVIDER_MAX_BYTES))
      throw new MarketplaceProviderError("provider_payload_too_large", 413);
    let configValue: unknown;
    try { configValue = JSON.parse(env["MEALDECK_MARKETPLACE_CONNECTIONS"] ?? ""); }
    catch { throw new MarketplaceProviderError("marketplace_unconfigured", 503); }
    const mappings = routingSchema.safeParse(configValue);
    if (!mappings.success) throw new MarketplaceProviderError("marketplace_unconfigured", 503);
    const raw = await readMarketplaceProviderBytes(request.body);
    let payload: Record<string, unknown>;
    try { payload = object(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw))); }
    catch { throw new MarketplaceProviderError("invalid_provider_event", 400); }
    const hint = platform.data === "deliveroo" ? object(object(payload["body"])["order"])["location_id"] :
      platform.data === "uber_eats" ? object(payload["meta"])["user_id"] : payload["posLocationId"];
    const externalStoreId = storeIdSchema.safeParse(hint);
    if (!externalStoreId.success) throw new MarketplaceProviderError("invalid_provider_event", 400);
    const candidates = mappings.data.filter(row => row.platform === platform.data && row.externalStoreId === externalStoreId.data);
    if (candidates.length !== 1) throw new MarketplaceProviderError("provider_not_authorised", 401);
    const original = new Request(request.url, {
      method: "POST", headers: request.headers, body: Buffer.from(raw), signal: request.signal,
    });
    return handleMarketplaceProviderRequest(original, env, candidates[0]!.connectorId, "order", fetcher, clock);
  } catch (error) {
    const failure = error instanceof MarketplaceProviderError ? error : new MarketplaceProviderError("marketplace_unavailable", 503);
    return Response.json({ error: failure.code }, { status: failure.status, headers: PAYMENT_NO_STORE });
  }
}
