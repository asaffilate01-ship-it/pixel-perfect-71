import { z } from "zod";
import { createPaymentClients, PAYMENT_NO_STORE } from "./mealdeck-payment-server-core";
import {
  handleMarketplaceBridgeRequest,
  type MarketplaceBridgeStore,
} from "./mealdeck-marketplace-bridge.server";
import {
  MarketplaceProviderError,
  verifyMarketplaceProviderEvent,
  type MarketplaceProviderConfig,
} from "./mealdeck-marketplace-providers.server";
import type { MealDeckRuntimeEnv } from "./mealdeck-runtime-config";

const connectionSchema = z.strictObject({
  connectorId: z.uuid(),
  platform: z.enum(["deliveroo", "uber_eats", "just_eat"]),
  externalStoreId: z
    .string()
    .min(1)
    .max(200)
    .refine((v) => v.trim() === v && !/[\p{Cc}\p{Cf}]/u.test(v)),
  credentialPrefix: z.string().regex(/^MEALDECK_MARKETPLACE_[A-Z][A-Z0-9_]{0,70}$/),
  enabled: z.boolean(),
  approval: z.enum(["unconfigured", "signed-off"]),
  environment: z.literal("production"),
  uberReleaseMode: z.enum(["standard", "on_release"]).optional(),
});
const connectionsSchema = z
  .array(connectionSchema)
  .max(100)
  .refine((rows) => new Set(rows.map((r) => r.connectorId)).size === rows.length)
  .refine(
    (rows) => new Set(rows.map((r) => r.platform + ":" + r.externalStoreId)).size === rows.length,
  );
const receiptSchema = z.strictObject({
  ok: z.literal(true),
  replayed: z.boolean(),
  orderId: z.uuid().nullable(),
  held: z.boolean(),
  platformState: z
    .enum(["new", "accepted", "preparing", "ready", "handed_over", "cancelled"])
    .nullable(),
  receivedAt: z.iso.datetime({ offset: true }),
});

/** Server-only configured registrations; never return these identities to diagnostics. */
export function readMarketplaceProviderConnections(env: MealDeckRuntimeEnv) {
  if (
    env["MEALDECK_MARKETPLACE_PROVIDERS_ENABLED"] !== "true" ||
    env["MEALDECK_MARKETPLACE_PROVIDERS_APPROVAL"] !== "signed-off"
  )
    throw new MarketplaceProviderError("marketplace_unconfigured", 503);
  let value: unknown;
  try {
    value = JSON.parse(env["MEALDECK_MARKETPLACE_CONNECTIONS"] ?? "");
  } catch {
    throw new MarketplaceProviderError("marketplace_unconfigured", 503);
  }
  const rows = connectionsSchema.safeParse(value);
  if (!rows.success) throw new MarketplaceProviderError("marketplace_unconfigured", 503);
  return rows.data;
}

export function marketplaceProviderConfigForConnector(
  env: MealDeckRuntimeEnv,
  connectorId: string,
  eventKind: "order" | "cancelled",
): MarketplaceProviderConfig {
  if (!z.uuid().safeParse(connectorId).success)
    throw new MarketplaceProviderError("marketplace_unconfigured", 503);
  const connection = readMarketplaceProviderConnections(env).find(
    (row) => row.connectorId === connectorId,
  );
  if (!connection) throw new MarketplaceProviderError("marketplace_not_found", 404);
  if (eventKind === "cancelled" && connection.platform !== "just_eat")
    throw new MarketplaceProviderError("marketplace_not_found", 404);
  const secret = (suffix: string) => env[connection.credentialPrefix + "_" + suffix] ?? "";
  const base = {
    enabled: connection.enabled,
    approval: connection.approval,
    externalStoreId: connection.externalStoreId,
  };
  switch (connection.platform) {
    case "deliveroo":
      return { ...base, platform: "deliveroo", webhookSecret: secret("WEBHOOK_SECRET") };
    case "uber_eats":
      if (!connection.uberReleaseMode)
        throw new MarketplaceProviderError("marketplace_unconfigured", 503);
      return {
        ...base,
        platform: "uber_eats",
        clientSecret: secret("CLIENT_SECRET"),
        accessToken: secret("ACCESS_TOKEN"),
        environment: "production",
        releaseMode: connection.uberReleaseMode,
      };
    case "just_eat":
      return {
        ...base,
        platform: "just_eat",
        authorizationKey: secret("AUTHORIZATION_KEY"),
        ...(secret("HMAC_SECRET") ? { hmacSecret: secret("HMAC_SECRET") } : {}),
        currency: "GBP",
        eventKind,
      };
  }
}

/** Only acknowledged after the original authenticated provider event is durably reconciled. */
export async function handleMarketplaceProviderRequest(
  request: Request,
  env: MealDeckRuntimeEnv,
  connectorId: string,
  eventKind: "order" | "cancelled" = "order",
  fetcher: typeof fetch = fetch,
  clock: () => number = Date.now,
): Promise<Response> {
  try {
    if (request.method !== "POST")
      return Response.json(
        { error: "method_not_allowed" },
        { status: 405, headers: { ...PAYMENT_NO_STORE, Allow: "POST" } },
      );
    if (
      request.headers.has("Origin") ||
      request.headers.has("Cookie") ||
      request.headers.has("Sec-Fetch-Site")
    )
      throw new MarketplaceProviderError("provider_not_authorised", 403);
    const config = marketplaceProviderConfigForConnector(env, connectorId, eventKind);
    const clients = createPaymentClients(env, fetcher);
    if (!clients) throw new MarketplaceProviderError("marketplace_unconfigured", 503);
    const event = await verifyMarketplaceProviderEvent({ request, config, now: clock(), fetcher });
    const { data, error } = await clients.service.rpc("mealdeck_marketplace_ingest_native_event", {
      p_tenant: clients.config.tenantId,
      p_location: clients.config.locationId,
      p_connector: connectorId,
      p_event: event,
    });
    if (error) throw new MarketplaceProviderError("marketplace_persistence_unavailable", 503);
    const receipt = receiptSchema.safeParse(data);
    if (!receipt.success || Math.abs(Date.parse(receipt.data.receivedAt) - clock()) > 60_000)
      throw new MarketplaceProviderError("marketplace_persistence_unverified", 503);
    if (
      (!receipt.data.orderId && !receipt.data.held && receipt.data.platformState !== "cancelled") ||
      (receipt.data.orderId && !receipt.data.platformState) ||
      (!receipt.data.replayed && event.kind === "held" && !receipt.data.held) ||
      (!receipt.data.replayed &&
        event.kind === "cancelled" &&
        receipt.data.platformState !== "cancelled")
    )
      throw new MarketplaceProviderError("marketplace_persistence_unverified", 503);
    // JET Connect's successful injection acknowledgement is not restaurant acceptance.
    // An incomplete/held intake must fall back to its merchant process, never receive a false 200.
    if (config.platform === "just_eat" && eventKind === "order") {
      if (event.kind !== "order" || receipt.data.held || !receipt.data.orderId)
        throw new MarketplaceProviderError("marketplace_review_required", 409);
      return Response.json({ OrderId: receipt.data.orderId }, { headers: PAYMENT_NO_STORE });
    }
    if (config.platform === "uber_eats")
      return new Response(null, { status: 200, headers: PAYMENT_NO_STORE });
    if (config.platform === "just_eat" && eventKind === "cancelled")
      return new Response(null, { status: 202, headers: PAYMENT_NO_STORE });
    return Response.json({ received: true }, { headers: PAYMENT_NO_STORE });
  } catch (error) {
    const failure =
      error instanceof MarketplaceProviderError
        ? error
        : new MarketplaceProviderError("marketplace_unavailable", 503);
    return Response.json(
      { error: failure.code },
      { status: failure.status, headers: PAYMENT_NO_STORE },
    );
  }
}

/** Commissioned machine observation only; database command dispatch remains locked. */
export async function handleMarketplaceBridgeRoute(
  request: Request,
  env: MealDeckRuntimeEnv,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  const clients = createPaymentClients(env, fetcher);
  const store: MarketplaceBridgeStore | undefined = clients
    ? async (scope, tokenHash, input) => {
        if (
          scope.tenantId !== clients.config.tenantId ||
          scope.locationId !== clients.config.locationId
        )
          throw new Error("bridge_scope_mismatch");
        const { data, error } = await clients.service.rpc("mealdeck_marketplace_observe_bridge", {
          p_tenant: scope.tenantId,
          p_location: scope.locationId,
          p_token_hash: tokenHash,
          p_input: input,
        });
        if (error) throw new Error("bridge_unavailable");
        return data;
      }
    : undefined;
  return handleMarketplaceBridgeRequest(request, env, store);
}
