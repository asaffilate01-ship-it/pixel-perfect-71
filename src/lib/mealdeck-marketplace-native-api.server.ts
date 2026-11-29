import { createHash } from "node:crypto";
import { z } from "zod";
import {
  MarketplaceProviderError,
  readMarketplaceProviderBytes,
} from "./mealdeck-marketplace-providers.server";

export type MarketplaceAcceptConfig =
  | { platform: "deliveroo"; clientId: string; clientSecret: string }
  | { platform: "uber_eats"; accessToken: string };
export type MarketplaceTransportOutcome = "acknowledged" | "uncertain" | "rejected";
const tokenSchema = z
  .string()
  .min(16)
  .max(8192)
  .regex(/^[\x21-\x7e]+$/);
const oauthSchema = z.object({
  access_token: tokenSchema,
  token_type: z.string().regex(/^Bearer$/i),
  expires_in: z.number().int().min(30).max(86400),
});
const deliverooTokens = new Map<string, { token: string; expiresAt: number }>();

/** Deliveroo's fixed production M2M endpoint. No provider resource URL is input. */
export async function getDeliverooMarketplaceAccessToken(
  config: Extract<MarketplaceAcceptConfig, { platform: "deliveroo" }>,
  fetcher: typeof fetch = fetch,
  clock: () => number = Date.now,
): Promise<string> {
  if (
    !tokenSchema.safeParse(config.clientId).success ||
    !tokenSchema.safeParse(config.clientSecret).success
  )
    throw new MarketplaceProviderError("provider_unconfigured", 503);
  const key = createHash("sha256")
    .update(config.clientId + "\0" + config.clientSecret)
    .digest("hex");
  const cached = deliverooTokens.get(key);
  if (cached && cached.expiresAt > clock() + 30_000) return cached.token;
  let response: Response;
  try {
    response = await fetcher("https://auth.developers.deliveroo.com/oauth2/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
        Accept: "application/json",
      },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        grant_type: "client_credentials",
      }),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    throw new MarketplaceProviderError("provider_auth_unavailable", 503);
  }
  if (!response.ok || response.redirected)
    throw new MarketplaceProviderError("provider_auth_unavailable", 503);
  let value: unknown;
  try {
    value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        await readMarketplaceProviderBytes(response.body),
      ),
    );
  } catch {
    throw new MarketplaceProviderError("provider_auth_unavailable", 503);
  }
  const parsed = oauthSchema.safeParse(value);
  if (!parsed.success) throw new MarketplaceProviderError("provider_auth_unavailable", 503);
  if (deliverooTokens.size >= 100) deliverooTokens.delete(deliverooTokens.keys().next().value!);
  deliverooTokens.set(key, {
    token: parsed.data.access_token,
    expiresAt: clock() + parsed.data.expires_in * 1000,
  });
  return parsed.data.access_token;
}

/** Exactly one network mutation per durable claim. 204 is a transport fact;
 * callers MUST wait for an authenticated source event/GET before confirming. */
export async function sendMarketplaceAcceptance(
  platform: "deliveroo" | "uber_eats",
  externalOrderId: string,
  accessToken: string,
  fetcher: typeof fetch = fetch,
): Promise<MarketplaceTransportOutcome> {
  if (
    !tokenSchema.safeParse(accessToken).success ||
    (platform === "uber_eats" && !z.uuid().safeParse(externalOrderId).success) ||
    (platform === "deliveroo" &&
      !/^gb:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(externalOrderId))
  )
    throw new MarketplaceProviderError("provider_order_identity_unverified", 503);
  const url =
    platform === "deliveroo"
      ? "https://api.developers.deliveroo.com/order/v1/orders/" +
        encodeURIComponent(externalOrderId)
      : "https://api.uber.com/v1/eats/orders/" +
        encodeURIComponent(externalOrderId) +
        "/accept_pos_order";
  try {
    const response = await fetcher(url, {
      method: platform === "deliveroo" ? "PATCH" : "POST",
      headers: {
        Authorization: "Bearer " + accessToken,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(
        platform === "deliveroo"
          ? { status: "accepted" }
          : { reason: "Accepted by authorised MealDeck kitchen staff" },
      ),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
    if (response.redirected) return "uncertain";
    await response.body?.cancel();
    return response.status === 204
      ? "acknowledged"
      : response.status >= 400 && response.status < 500
        ? "rejected"
        : "uncertain";
  } catch {
    return "uncertain";
  }
}
