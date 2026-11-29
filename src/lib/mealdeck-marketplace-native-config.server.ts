import { z } from "zod";
import { CheckoutProblem } from "./mealdeck-checkout-selection";
import { marketplaceProviderConfigForConnector } from "./mealdeck-marketplace-ingest.server";
import type { MealDeckRuntimeEnv } from "./mealdeck-runtime-config";

export type MarketplaceActionScope = {
  connectorId: string;
  platform: "deliveroo" | "uber_eats" | "just_eat";
  externalStoreId: string;
};

const plain = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value.trim() === value && !/[\p{Cc}\p{Cf}]/u.test(value));
const connectionsSchema = z
  .array(
    z.strictObject({
      connectorId: z.uuid(),
      platform: z.enum(["deliveroo", "uber_eats"]),
      externalStoreId: plain,
      credentialPrefix: z.string().regex(/^MEALDECK_MARKETPLACE_[A-Z][A-Z0-9_]{0,70}$/),
      enabled: z.boolean(),
      approval: z.enum(["unconfigured", "signed-off"]),
      environment: z.literal("production"),
      registration: z.enum(["deliveroo_tabletless", "uber_order_manager_standard"]),
    }),
  )
  .max(100)
  .refine((rows) => new Set(rows.map((row) => row.connectorId)).size === rows.length)
  .refine(
    (rows) =>
      new Set(rows.map((row) => row.platform + ":" + row.externalStoreId)).size === rows.length,
  );
const unavailable = () =>
  new CheckoutProblem(
    "marketplace_actions_unavailable",
    "Marketplace acceptance needs setup for this kitchen. Use the original merchant app.",
    503,
  );

/** Exact native registration and credential binding, shared by acceptance and
 * separately approved readiness. The new-acceptance switch never grants a
 * different action or changes the meaning of saved recovery. */
export function configuredMarketplaceActions(
  env: MealDeckRuntimeEnv,
  context: MarketplaceActionScope,
  newAcceptance: boolean,
) {
  if (
    (newAcceptance && env["MEALDECK_MARKETPLACE_ACTIONS_ENABLED"] !== "true") ||
    env["MEALDECK_MARKETPLACE_ACTIONS_APPROVAL"] !== "signed-off"
  )
    throw unavailable();
  let value: unknown;
  try {
    value = JSON.parse(env["MEALDECK_MARKETPLACE_ACTION_CONNECTIONS"] ?? "");
  } catch {
    throw unavailable();
  }
  const rows = connectionsSchema.safeParse(value);
  if (!rows.success) throw unavailable();
  const connection = rows.data.find((row) => row.connectorId === context.connectorId);
  if (
    !connection ||
    (newAcceptance && !connection.enabled) ||
    connection.approval !== "signed-off" ||
    connection.platform !== context.platform ||
    connection.externalStoreId !== context.externalStoreId ||
    connection.registration !==
      (connection.platform === "deliveroo" ? "deliveroo_tabletless" : "uber_order_manager_standard")
  )
    throw unavailable();
  const ingestion = marketplaceProviderConfigForConnector(env, connection.connectorId, "order");
  if (
    !ingestion.enabled ||
    ingestion.approval !== "signed-off" ||
    ingestion.platform !== connection.platform ||
    ingestion.externalStoreId !== connection.externalStoreId
  )
    throw unavailable();
  const secret = (suffix: string) => env[connection.credentialPrefix + "_" + suffix] ?? "";
  if (connection.platform === "deliveroo") {
    if (ingestion.platform !== "deliveroo" || ingestion.webhookSecret.length < 16)
      throw unavailable();
    return {
      platform: "deliveroo" as const,
      clientId: secret("CLIENT_ID"),
      clientSecret: secret("CLIENT_SECRET"),
    };
  }
  if (
    ingestion.platform !== "uber_eats" ||
    ingestion.releaseMode !== "standard" ||
    ingestion.accessToken.length < 16 ||
    ingestion.accessToken !== secret("ACCESS_TOKEN") ||
    ingestion.clientSecret !== secret("CLIENT_SECRET")
  )
    throw unavailable();
  return { platform: "uber_eats" as const, accessToken: ingestion.accessToken };
}
