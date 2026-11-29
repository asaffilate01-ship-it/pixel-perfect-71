import { z } from "zod";
import { marketplaceProjectionSchema } from "./mealdeck-marketplace";
import {
  marketplacePlatformSchema,
  marketplaceHealthErrorSchema,
  marketplaceObservationSchema,
} from "./mealdeck-marketplace-protocol";
import { opsRpc, OpsRequestError } from "./mealdeck-ops-browser";
import { marketplaceNativeActionsSchema } from "./mealdeck-marketplace-actions";

const timestamp = z.iso.datetime({ offset: true });
const text = (maximum: number) =>
  z
    .string()
    .min(1)
    .max(maximum)
    .refine((value) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value));

export const marketplaceBoardConnectionSchema = z.strictObject({
  connector_id: z.uuid(),
  platform: marketplacePlatformSchema,
  label: text(120),
  observe_enabled: z.boolean(),
  commissioned_at: timestamp.nullable(),
  last_seen_at: timestamp.nullable(),
  health_status: z.enum(["unconfigured", "healthy", "degraded"]),
  health_error_code: marketplaceHealthErrorSchema.nullable(),
});

export const marketplaceBoardOrderSchema = z.strictObject({
  order_id: z.uuid(),
  connector_id: z.uuid(),
  station_id: z.uuid(),
  station_name: text(200),
  brand_id: z.uuid().nullable(),
  brand_name: text(200).nullable(),
  marketplace: marketplaceProjectionSchema,
  fulfilment: z.enum(["collection", "platform_delivery", "merchant_delivery"]),
  payment_responsibility: z.literal("platform"),
  payment_status: z.enum(["provider_prepaid", "cash_due", "unverified"]),
  kitchen_eligible: z.boolean(),
  preparation_requires_confirmation: z.boolean().optional(),
  native_actions: marketplaceNativeActionsSchema.optional(),
  not_before: timestamp.nullable(),
  currency: z.literal("GBP"),
  total_pence: z.number().int().min(0).max(10_000_000),
  placed_at: timestamp,
  received_at: timestamp,
  hold_reason: z.enum(["snapshot_changed", "state_regressed", "stale_intake"]).nullable(),
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  items: marketplaceObservationSchema.shape.items,
  notes: marketplaceObservationSchema.shape.notes,
});

export const marketplaceBoardSchema = z
  .strictObject({
    version: z.literal(1),
    tenant_id: z.uuid(),
    location_id: z.uuid(),
    server_time: timestamp,
    board_limit: z.literal(200),
    has_more: z.boolean(),
    connections_limited: z.boolean(),
    connections: z.array(marketplaceBoardConnectionSchema).max(100),
    orders: z.array(marketplaceBoardOrderSchema).max(200),
    held_events: z
      .array(
        z.strictObject({
          connector_id: z.uuid(),
          platform: marketplacePlatformSchema,
          external_order_id: text(200),
          received_at: timestamp,
          reason: z.literal("provider_review_required"),
        }),
      )
      .max(100),
    held_events_limited: z.boolean(),
  })
  .refine(
    (value) => new Set(value.orders.map((order) => order.order_id)).size === value.orders.length,
  )
  .refine(
    (value) =>
      new Set(value.connections.map((connection) => connection.connector_id)).size ===
      value.connections.length,
  )
  .refine(
    (value) =>
      value.orders.every(
        (order) =>
          !order.kitchen_eligible ||
          (order.payment_status === "provider_prepaid" &&
            order.hold_reason === null &&
            ["accepted", "preparing", "ready"].includes(order.marketplace.platform_state) &&
            (!order.preparation_requires_confirmation ||
              ["preparing", "ready"].includes(order.marketplace.platform_state)) &&
            order.marketplace.sync_state !== "unconfigured" &&
            order.marketplace.sync_state !== "needs_checking" &&
            (order.not_before === null ||
              Date.parse(order.not_before) <= Date.parse(value.server_time))),
      ),
    "Only verified, accepted and due marketplace orders enter the kitchen lane.",
  );

export type MarketplaceBoard = z.infer<typeof marketplaceBoardSchema>;
export type MarketplaceBoardOrder = z.infer<typeof marketplaceBoardOrderSchema>;

/** Source-specific read model. Its amounts never establish direct MealDeck payment. */
export async function fetchMarketplaceBoard(
  tenantId: string,
  locationId: string,
): Promise<MarketplaceBoard> {
  const value = await opsRpc<unknown>("mealdeck_ops_marketplace_board", {
    p_tenant: tenantId,
    p_location: locationId,
  });
  const parsed = marketplaceBoardSchema.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.tenant_id !== tenantId ||
    parsed.data.location_id !== locationId
  )
    throw new OpsRequestError(
      "unavailable",
      "The marketplace kitchen feed could not be verified. Check the original merchant apps.",
    );
  return parsed.data;
}
