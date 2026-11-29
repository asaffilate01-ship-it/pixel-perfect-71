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

/** Source-reported courier evidence is separate from restaurant acceptance,
 * kitchen eligibility, physical handover and direct MealDeck delivery. */
export const marketplaceCourierEvidenceSchema = z
  .strictObject({
    source: z.literal("just_eat_driver_status"),
    status: z.enum(["driverArrivingAtRestaurant", "driverAtRestaurant", "onItsWay", "delivered"]),
    reported_at: timestamp,
    received_at: timestamp,
    revision: z.number().int().positive().safe(),
    verification: z.enum(["reported", "needs_checking"]),
    problem: z.enum(["status_regressed", "same_time_conflict"]).nullable(),
  })
  .refine((value) => (value.verification === "reported") === (value.problem === null));

export const marketplaceBoardOrderSchema = z
  .strictObject({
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
    courier_evidence: marketplaceCourierEvidenceSchema.nullable().optional(),
    not_before: timestamp.nullable(),
    currency: z.literal("GBP"),
    total_pence: z.number().int().min(0).max(10_000_000),
    placed_at: timestamp,
    received_at: timestamp,
    hold_reason: z.enum(["snapshot_changed", "state_regressed", "stale_intake"]).nullable(),
    revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    items: marketplaceObservationSchema.shape.items,
    notes: marketplaceObservationSchema.shape.notes,
  })
  .refine(
    (order) =>
      !order.courier_evidence ||
      (order.marketplace.platform === "just_eat" &&
        order.fulfilment === "platform_delivery" &&
        order.marketplace.platform_state !== "cancelled" &&
        Date.parse(order.courier_evidence.reported_at) >= Date.parse(order.placed_at) - 5 * 60_000),
    "Courier evidence must belong to the current Just Eat platform-delivery order.",
  );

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
          !order.courier_evidence ||
          (Date.parse(order.courier_evidence.reported_at) <=
            Date.parse(value.server_time) + 5 * 60_000 &&
            Date.parse(order.courier_evidence.received_at) <=
              Date.parse(value.server_time) + 5 * 60_000),
      ),
    "Courier evidence cannot report a future update beyond the permitted clock skew.",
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

/** PostgreSQL snapshots can differ within one millisecond. Keep the fractional
 * precision when comparing valid bounded ISO timestamps, including UTC offsets. */
function compareSnapshotTimes(left: string, right: string): -1 | 0 | 1 | null {
  if (left.length > 64 || right.length > 64) return null;
  const leftSecond = Math.floor(Date.parse(left) / 1000);
  const rightSecond = Math.floor(Date.parse(right) / 1000);
  if (!Number.isFinite(leftSecond) || !Number.isFinite(rightSecond)) return null;
  if (leftSecond !== rightSecond) return leftSecond < rightSecond ? -1 : 1;
  const fraction = (value: string) => /\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/.exec(value)?.[1] ?? "";
  const leftFraction = fraction(left),
    rightFraction = fraction(right);
  const precision = Math.max(leftFraction.length, rightFraction.length);
  const a = leftFraction.padEnd(precision, "0"),
    b = rightFraction.padEnd(precision, "0");
  return a === b ? 0 : a < b ? -1 : 1;
}

/** Accept an entire current snapshot or fail closed; never combine retained
 * courier evidence with a newer approval withdrawal or source cancellation. */
export function reconcileMarketplaceBoardSnapshot(
  previous: MarketplaceBoard | null,
  incoming: MarketplaceBoard,
): MarketplaceBoard {
  const unavailable = () =>
    new OpsRequestError(
      "unavailable",
      "Marketplace updates arrived out of order. Refresh the feed or check the original merchant apps.",
    );
  if (compareSnapshotTimes(incoming.server_time, incoming.server_time) === null)
    throw unavailable();
  if (!previous) return incoming;
  if (previous.tenant_id !== incoming.tenant_id || previous.location_id !== incoming.location_id)
    throw unavailable();
  const compared = compareSnapshotTimes(incoming.server_time, previous.server_time);
  if (compared === null || compared < 0) throw unavailable();
  const priorOrders = new Map(previous.orders.map((order) => [order.order_id, order]));
  for (const order of incoming.orders) {
    const prior = priorOrders.get(order.order_id);
    if (!prior) continue;
    if (
      order.connector_id !== prior.connector_id ||
      order.marketplace.platform !== prior.marketplace.platform ||
      order.revision < prior.revision
    )
      throw unavailable();
    const currentEvidence = order.courier_evidence,
      priorEvidence = prior.courier_evidence;
    if (priorEvidence && !currentEvidence) {
      // A newer authoritative snapshot may remove evidence. A same-time change
      // has no ordering proof, so wait for another current read instead.
      if (compared === 0) throw unavailable();
      continue;
    }
    if (!priorEvidence || !currentEvidence) continue;
    if (currentEvidence.revision < priorEvidence.revision) throw unavailable();
    if (
      currentEvidence.revision === priorEvidence.revision &&
      (currentEvidence.status !== priorEvidence.status ||
        currentEvidence.verification !== priorEvidence.verification ||
        currentEvidence.problem !== priorEvidence.problem ||
        compareSnapshotTimes(currentEvidence.reported_at, priorEvidence.reported_at) !== 0 ||
        compareSnapshotTimes(currentEvidence.received_at, priorEvidence.received_at) !== 0)
    )
      throw unavailable();
  }
  return incoming;
}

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
