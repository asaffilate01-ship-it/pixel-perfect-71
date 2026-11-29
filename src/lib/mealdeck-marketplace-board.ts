import { z } from "zod";
import { marketplaceProjectionSchema } from "./mealdeck-marketplace";
import {
  marketplacePlatformSchema,
  marketplaceHealthErrorSchema,
  marketplaceObservationSchema,
} from "./mealdeck-marketplace-protocol";
import { opsRpc, OpsRequestError } from "./mealdeck-ops-browser";
import {
  marketplaceNativeActionsSchema,
  type MarketplaceActionResult,
  type MarketplaceNativeActions,
} from "./mealdeck-marketplace-actions";
import {
  marketplacePreparationSchema,
  type MarketplacePreparation,
  type MarketplacePreparationResult,
} from "./mealdeck-marketplace-preparation";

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
    preparation: marketplacePreparationSchema.nullable().optional(),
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
      !order.preparation ||
      (order.preparation.item_states.length === order.items.length &&
        order.preparation.item_states.every(
          (item, index) => item.external_line_id === order.items[index]?.externalLineId,
        ) &&
        (!order.preparation.can_update || order.kitchen_eligible) &&
        (!order.preparation.ready_signal ||
          (order.marketplace.platform === "deliveroo" &&
            order.fulfilment === "platform_delivery")) &&
        (!order.preparation.can_send_ready ||
          (order.marketplace.platform === "deliveroo" &&
            order.fulfilment === "platform_delivery" &&
            ["accepted", "preparing"].includes(order.marketplace.platform_state)))),
    "Preparation must retain every original food line and current source authority.",
  )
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
export type MarketplaceBoardActionResult = MarketplaceActionResult | MarketplacePreparationResult;
export type MarketplaceBoardActionFloor = {
  tenantId: string;
  locationId: string;
  orderId: string;
  checkedAt: string;
  revision: number;
  platformState: MarketplaceBoardActionResult["platformState"];
  nativeActions?: MarketplaceNativeActions;
  preparation?: MarketplacePreparation;
};

const snapshotUnavailable = () =>
  new OpsRequestError(
    "unavailable",
    "Marketplace updates arrived out of order. Refresh the feed or check the original merchant apps.",
  );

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

function nativeAcceptanceHistoryCurrent(
  previous: MarketplaceBoardOrder["native_actions"],
  incoming: MarketplaceBoardOrder["native_actions"],
) {
  const prior = previous?.acceptance;
  if (!prior) return true;
  const current = incoming?.acceptance;
  if (
    !current ||
    current.command_id !== prior.command_id ||
    compareSnapshotTimes(current.requested_at, prior.requested_at) !== 0 ||
    (prior.last_checked_at !== null &&
      (current.last_checked_at === null ||
        (compareSnapshotTimes(current.last_checked_at, prior.last_checked_at) ?? -1) < 0))
  )
    return false;
  if (prior.status === "confirmed")
    return (
      current.status === "confirmed" &&
      current.confirmed_at !== null &&
      prior.confirmed_at !== null &&
      compareSnapshotTimes(current.confirmed_at, prior.confirmed_at) === 0
    );
  return prior.status !== "needs_checking" || current.status !== "sending";
}

function sameOptionalTime(left: string | null, right: string | null) {
  return left === null || right === null ? left === right : compareSnapshotTimes(left, right) === 0;
}

function samePreparationChecks(previous: MarketplacePreparation, incoming: MarketplacePreparation) {
  return (
    sameOptionalTime(previous.packed_at, incoming.packed_at) &&
    previous.item_states.length === incoming.item_states.length &&
    previous.item_states.every(
      (item, index) =>
        item.external_line_id === incoming.item_states[index]?.external_line_id &&
        sameOptionalTime(item.ready_at, incoming.item_states[index]!.ready_at),
    )
  );
}

function preparationHistoryCurrent(
  previous: MarketplaceBoardOrder["preparation"],
  incoming: MarketplaceBoardOrder["preparation"],
) {
  if (!previous) return true;
  if (!incoming) return previous.revision === 0;
  if (incoming.revision < previous.revision) return false;
  const priorSignal = previous.ready_signal,
    currentSignal = incoming.ready_signal;
  if (priorSignal) {
    if (
      !currentSignal ||
      currentSignal.command_id !== priorSignal.command_id ||
      !sameOptionalTime(currentSignal.requested_at, priorSignal.requested_at) ||
      !samePreparationChecks(previous, incoming)
    )
      return false;
    // The first recorded transport result is final; it cannot be replaced by a
    // different result or a newly pending signal on a later board read.
    if (
      priorSignal.status !== "sending" &&
      (currentSignal.status !== priorSignal.status ||
        currentSignal.problem !== priorSignal.problem ||
        !sameOptionalTime(currentSignal.acknowledged_at, priorSignal.acknowledged_at))
    )
      return false;
  }
  if (incoming.revision === previous.revision) {
    if (!samePreparationChecks(previous, incoming)) return false;
    if (!priorSignal || !currentSignal) return priorSignal === currentSignal;
    return (
      priorSignal.status === currentSignal.status &&
      priorSignal.problem === currentSignal.problem &&
      sameOptionalTime(priorSignal.acknowledged_at, currentSignal.acknowledged_at)
    );
  }
  return true;
}

/** Action responses establish lower bounds for a subsequent full board read.
 * They never replace food, source state or kitchen eligibility on the screen. */
export function retainMarketplaceActionFloor(
  previous: MarketplaceBoardActionFloor | undefined,
  incoming: MarketplaceBoardActionResult,
): MarketplaceBoardActionFloor {
  if (compareSnapshotTimes(incoming.checkedAt, incoming.checkedAt) === null)
    throw snapshotUnavailable();
  if (
    previous &&
    (previous.tenantId !== incoming.tenantId ||
      previous.locationId !== incoming.locationId ||
      previous.orderId !== incoming.orderId ||
      (previous.revision === incoming.revision &&
        previous.platformState !== incoming.platformState))
  )
    throw snapshotUnavailable();
  let nativeActions = previous?.nativeActions;
  if ("nativeActions" in incoming) {
    if (nativeAcceptanceHistoryCurrent(nativeActions, incoming.nativeActions))
      nativeActions = incoming.nativeActions;
    else if (!nativeAcceptanceHistoryCurrent(incoming.nativeActions, nativeActions))
      throw snapshotUnavailable();
  }
  let preparation = previous?.preparation;
  if ("preparation" in incoming) {
    if (preparationHistoryCurrent(preparation, incoming.preparation))
      preparation = incoming.preparation;
    else if (!preparationHistoryCurrent(incoming.preparation, preparation))
      throw snapshotUnavailable();
  }
  const checked = previous ? compareSnapshotTimes(incoming.checkedAt, previous.checkedAt) : 1;
  if (checked === null) throw snapshotUnavailable();
  return {
    tenantId: incoming.tenantId,
    locationId: incoming.locationId,
    orderId: incoming.orderId,
    checkedAt: previous && checked < 0 ? previous.checkedAt : incoming.checkedAt,
    revision: Math.max(previous?.revision ?? 0, incoming.revision),
    platformState:
      previous && previous.revision > incoming.revision
        ? previous.platformState
        : incoming.platformState,
    ...(nativeActions ? { nativeActions } : {}),
    ...(preparation ? { preparation } : {}),
  };
}

/** Keep only revision/history requirements when a loaded row leaves the capped
 * board. A later reappearance must retain saved commands, without restoring an
 * omitted ticket or carrying its food/customer content into the visible board. */
export function retainMarketplaceBoardHistoryFloors(
  previous: Readonly<Record<string, MarketplaceBoardActionFloor>>,
  board: MarketplaceBoard,
): Record<string, MarketplaceBoardActionFloor> {
  const floors = { ...previous };
  for (const order of board.orders) {
    if (order.marketplace.platform_state === "unknown") continue;
    const identity = {
      version: 1 as const,
      tenantId: board.tenant_id,
      locationId: board.location_id,
      orderId: order.order_id,
      checkedAt: board.server_time,
      revision: order.revision,
      platformState: order.marketplace.platform_state,
    };
    if (order.native_actions?.acceptance)
      floors[order.order_id] = retainMarketplaceActionFloor(floors[order.order_id], {
        ...identity,
        nativeActions: order.native_actions,
      });
    if (order.preparation && order.preparation.revision > 0)
      floors[order.order_id] = retainMarketplaceActionFloor(floors[order.order_id], {
        ...identity,
        preparation: order.preparation,
      });
  }
  return floors;
}

/** Accept an entire current snapshot or fail closed; never combine retained
 * courier evidence with a newer approval withdrawal or source cancellation. */
export function reconcileMarketplaceBoardSnapshot(
  previous: MarketplaceBoard | null,
  incoming: MarketplaceBoard,
  actionFloors: readonly MarketplaceBoardActionFloor[] = [],
): MarketplaceBoard {
  if (compareSnapshotTimes(incoming.server_time, incoming.server_time) === null)
    throw snapshotUnavailable();
  if (
    previous &&
    (previous.tenant_id !== incoming.tenant_id || previous.location_id !== incoming.location_id)
  )
    throw snapshotUnavailable();
  const compared = previous ? compareSnapshotTimes(incoming.server_time, previous.server_time) : 1;
  if (compared === null || compared < 0) throw snapshotUnavailable();
  const priorOrders = new Map(previous?.orders.map((order) => [order.order_id, order]) ?? []);
  for (const order of incoming.orders) {
    const prior = priorOrders.get(order.order_id);
    if (!prior) continue;
    if (
      order.connector_id !== prior.connector_id ||
      order.marketplace.platform !== prior.marketplace.platform ||
      order.revision < prior.revision ||
      (order.revision === prior.revision &&
        order.marketplace.platform_state !== prior.marketplace.platform_state) ||
      !nativeAcceptanceHistoryCurrent(prior.native_actions, order.native_actions) ||
      !preparationHistoryCurrent(prior.preparation, order.preparation)
    )
      throw snapshotUnavailable();
    const currentEvidence = order.courier_evidence,
      priorEvidence = prior.courier_evidence;
    if (priorEvidence && !currentEvidence) {
      // A newer authoritative snapshot may remove evidence. A same-time change
      // has no ordering proof, so wait for another current read instead.
      if (compared === 0) throw snapshotUnavailable();
      continue;
    }
    if (!priorEvidence || !currentEvidence) continue;
    if (currentEvidence.revision < priorEvidence.revision) throw snapshotUnavailable();
    if (
      currentEvidence.revision === priorEvidence.revision &&
      (currentEvidence.status !== priorEvidence.status ||
        currentEvidence.verification !== priorEvidence.verification ||
        currentEvidence.problem !== priorEvidence.problem ||
        compareSnapshotTimes(currentEvidence.reported_at, priorEvidence.reported_at) !== 0 ||
        compareSnapshotTimes(currentEvidence.received_at, priorEvidence.received_at) !== 0)
    )
      throw snapshotUnavailable();
  }
  const currentOrders = new Map(incoming.orders.map((order) => [order.order_id, order]));
  for (const floor of actionFloors) {
    if (
      floor.tenantId !== incoming.tenant_id ||
      floor.locationId !== incoming.location_id ||
      (compareSnapshotTimes(incoming.server_time, floor.checkedAt) ?? -1) < 0
    )
      throw snapshotUnavailable();
    const order = currentOrders.get(floor.orderId);
    if (!order) continue;
    if (
      order.revision < floor.revision ||
      (order.revision === floor.revision &&
        order.marketplace.platform_state !== floor.platformState) ||
      !nativeAcceptanceHistoryCurrent(floor.nativeActions, order.native_actions) ||
      !preparationHistoryCurrent(floor.preparation, order.preparation)
    )
      throw snapshotUnavailable();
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
