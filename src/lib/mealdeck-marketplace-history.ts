import { z } from "zod";
import { marketplaceBoardOrderSchema } from "./mealdeck-marketplace-board";
import {
  marketplacePlatformSchema,
  marketplaceRemoteStateSchema,
} from "./mealdeck-marketplace-protocol";
import { operationalEvidenceFresh } from "./mealdeck-ops-evidence";

const timestamp = z.iso
  .datetime({ offset: true })
  .max(64)
  .refine(
    (value) => !/\.\d{7}/.test(value),
    "Preserve the database timestamp without inventing finer precision.",
  );
const text = (maximum: number) =>
  z
    .string()
    .min(1)
    .max(maximum)
    .refine((value) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value));
const reference = text(80)
  .refine((value) => value === value.trim())
  .nullable();
const platform = z.enum(["all", "deliveroo", "uber_eats", "just_eat"]);
const view = z.enum(["needs_checking", "completed", "all"]);
const cursor = z.strictObject({ receivedAt: timestamp, orderId: z.uuid() });
const reviewReason = z.enum(["source_held", "acceptance_unconfirmed", "ready_unconfirmed"]);
const reviewReasons = z
  .array(reviewReason)
  .max(3)
  .refine((value) =>
    value.every(
      (reason, index) =>
        index === 0 ||
        reviewReason.options.indexOf(value[index - 1]!) < reviewReason.options.indexOf(reason),
    ),
  );
const scope = { tenantId: z.uuid(), locationId: z.uuid() };

export const marketplaceHistoryInputSchema = z.discriminatedUnion("action", [
  z.strictObject({
    ...scope,
    action: z.literal("list"),
    platform,
    view,
    reference,
    cursor: cursor.nullable(),
  }),
  z.strictObject({ ...scope, action: z.literal("detail"), orderId: z.uuid() }),
]);

export const marketplaceHistorySummarySchema = z
  .strictObject({
    orderId: z.uuid(),
    platform: marketplacePlatformSchema,
    displayReference: text(80),
    stationName: text(200),
    brandName: text(200).nullable(),
    platformState: marketplaceRemoteStateSchema,
    fulfilment: z.enum(["collection", "platform_delivery", "merchant_delivery"]),
    placedAt: timestamp,
    receivedAt: timestamp,
    totalPence: z.number().int().min(0).max(10_000_000),
    revision: z.number().int().positive().safe(),
    preparationRevision: z.number().int().nonnegative().safe(),
    acceptanceStatus: z.enum(["sending", "confirmed", "needs_checking"]).nullable(),
    readySignalStatus: z.enum(["sending", "acknowledged", "needs_checking"]).nullable(),
    reviewReasons,
  })
  .refine(
    (value) =>
      value.reviewReasons.includes("acceptance_unconfirmed") ===
        (value.acceptanceStatus !== null && value.acceptanceStatus !== "confirmed") &&
      value.reviewReasons.includes("ready_unconfirmed") ===
        (value.readySignalStatus !== null && value.readySignalStatus !== "acknowledged") &&
      (value.readySignalStatus === null ||
        (value.platform === "deliveroo" && value.fulfilment === "platform_delivery")),
  );

// PostgreSQL orders timestamps at microsecond precision. Date alone would collapse
// distinct cursors into the same millisecond and can skip or repeat saved orders.
function instant(value: string): bigint | null {
  const seconds = Math.floor(Date.parse(value) / 1000);
  const fraction = /\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/.exec(value)?.[1] ?? "";
  if (!Number.isFinite(seconds) || fraction.length > 6) return null;
  return BigInt(seconds) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
}
function before(left: MarketplaceHistoryCursor, right: MarketplaceHistoryCursor): boolean {
  const a = instant(left.receivedAt),
    b = instant(right.receivedAt);
  if (a === null || b === null) return false;
  return a < b || (a === b && left.orderId.toLowerCase() < right.orderId.toLowerCase());
}
const envelope = {
  ...scope,
  version: z.literal(1),
  readOnly: z.literal(true),
  checkedAt: timestamp,
};

export const marketplaceHistoryListSchema = z
  .strictObject({
    ...envelope,
    action: z.literal("list"),
    platform,
    view,
    reference,
    pageSize: z.literal(25),
    rows: z.array(marketplaceHistorySummarySchema).max(25),
    hasMore: z.boolean(),
    nextCursor: cursor.nullable(),
  })
  .refine((value) => {
    if (new Set(value.rows.map((row) => row.orderId)).size !== value.rows.length) return false;
    if (value.hasMore !== (value.nextCursor !== null)) return false;
    if (value.hasMore && value.rows.length !== 25) return false;
    const last = value.rows.at(-1);
    if (
      value.nextCursor &&
      (!last ||
        value.nextCursor.orderId !== last.orderId ||
        instant(value.nextCursor.receivedAt) !== instant(last.receivedAt))
    )
      return false;
    return value.rows.every(
      (row, index) =>
        Date.parse(row.receivedAt) <= Date.parse(value.checkedAt) + 5_000 &&
        (value.platform === "all" || row.platform === value.platform) &&
        (value.reference === null || row.displayReference === value.reference) &&
        (value.view !== "completed" || ["handed_over", "cancelled"].includes(row.platformState)) &&
        (value.view !== "needs_checking" || row.reviewReasons.length > 0) &&
        (index === 0 || before(row, value.rows[index - 1]!)),
    );
  });

export const marketplaceHistoryDetailSchema = z
  .strictObject({
    ...envelope,
    action: z.literal("detail"),
    order: marketplaceBoardOrderSchema,
    reviewReasons,
  })
  .refine(({ order, checkedAt, reviewReasons: reasons }) => {
    const actions = order.native_actions;
    const preparation = order.preparation;
    if (
      order.kitchen_eligible ||
      order.marketplace.pending_action !== null ||
      Object.values(order.marketplace.capabilities).some(Boolean) ||
      !actions ||
      actions.can_accept ||
      actions.can_refresh ||
      actions.refresh_mode !== "unsupported" ||
      preparation === undefined ||
      preparation?.can_update ||
      preparation?.can_send_ready
    )
      return false;
    const expected = [
      ...(order.hold_reason ? ["source_held"] : []),
      ...(actions.acceptance && actions.acceptance.status !== "confirmed"
        ? ["acceptance_unconfirmed"]
        : []),
      ...(preparation?.ready_signal && preparation.ready_signal.status !== "acknowledged"
        ? ["ready_unconfirmed"]
        : []),
    ];
    if (
      expected.length !== reasons.length ||
      expected.some((reason) => !reasons.includes(reason as z.infer<typeof reviewReason>))
    )
      return false;
    const latest = Date.parse(checkedAt) + 5_000;
    return (
      [
        order.received_at,
        actions.acceptance?.requested_at,
        actions.acceptance?.confirmed_at,
        actions.acceptance?.last_checked_at,
        ...(preparation?.item_states.map((line) => line.ready_at) ?? []),
        preparation?.packed_at,
        preparation?.ready_signal?.requested_at,
        preparation?.ready_signal?.acknowledged_at,
      ].every((value) => value == null || Date.parse(value) <= latest) &&
      (!order.courier_evidence ||
        (Date.parse(order.courier_evidence.reported_at) <= latest + 295_000 &&
          Date.parse(order.courier_evidence.received_at) <= latest))
    );
  });

export const marketplaceHistoryResultSchema = z.discriminatedUnion("action", [
  marketplaceHistoryListSchema,
  marketplaceHistoryDetailSchema,
]);
export type MarketplaceHistoryInput = z.infer<typeof marketplaceHistoryInputSchema>;
export type MarketplaceHistoryList = z.infer<typeof marketplaceHistoryListSchema>;
export type MarketplaceHistoryDetail = z.infer<typeof marketplaceHistoryDetailSchema>;
export type MarketplaceHistorySummary = z.infer<typeof marketplaceHistorySummarySchema>;
export type MarketplaceHistoryCursor = z.infer<typeof cursor>;
export type MarketplaceHistoryPlatform = z.infer<typeof platform>;
export type MarketplaceHistoryView = z.infer<typeof view>;
export type MarketplaceHistoryResult = z.infer<typeof marketplaceHistoryResultSchema>;

/** A history read is bound to its requested scope/filter/cursor, not just valid JSON. */
export function marketplaceHistoryMatchesRequest(
  input: MarketplaceHistoryInput,
  result: MarketplaceHistoryResult,
  now: number,
): boolean {
  if (
    input.tenantId !== result.tenantId ||
    input.locationId !== result.locationId ||
    !operationalEvidenceFresh(result.checkedAt, now)
  )
    return false;
  if (input.action === "detail")
    return result.action === "detail" && result.order.order_id === input.orderId;
  return (
    result.action === "list" &&
    result.platform === input.platform &&
    result.view === input.view &&
    result.reference === input.reference &&
    (!input.cursor || result.rows.every((row) => before(row, input.cursor!)))
  );
}

export async function requestMarketplaceHistory(
  input: MarketplaceHistoryInput,
  signal: AbortSignal,
): Promise<MarketplaceHistoryResult> {
  const validated = marketplaceHistoryInputSchema.parse(input);
  const { requestOpsAction } = await import("./mealdeck-ops-action");
  const result = await requestOpsAction(
    "/api/ops/marketplace/history",
    validated,
    marketplaceHistoryResultSchema,
    signal,
  );
  if (!marketplaceHistoryMatchesRequest(validated, result, Date.now()))
    throw new Error("Saved marketplace history could not be verified. Search again.");
  return result;
}
