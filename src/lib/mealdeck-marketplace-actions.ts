import { z } from "zod";
import { marketplaceRemoteStateSchema } from "./mealdeck-marketplace-protocol";

const timestamp = z.iso.datetime({ offset: true });
export const marketplaceNativeActionsSchema = z
  .strictObject({
    can_accept: z.boolean(),
    can_refresh: z.boolean(),
    refresh_mode: z.enum(["source_readback", "signed_events", "unsupported"]),
    acceptance: z
      .strictObject({
        command_id: z.uuid(),
        status: z.enum(["sending", "confirmed", "needs_checking"]),
        requested_at: timestamp,
        confirmed_at: timestamp.nullable(),
        last_checked_at: timestamp.nullable(),
        problem: z
          .enum([
            "awaiting_source_confirmation",
            "source_unavailable",
            "source_cancelled",
            "order_held",
            "dispatch_uncertain",
          ])
          .nullable(),
      })
      .nullable(),
  })
  .refine((value) => !value.can_accept || value.acceptance === null)
  .refine(
    (value) => value.acceptance?.status !== "confirmed" || value.acceptance.confirmed_at !== null,
  );

export const marketplaceActionInputSchema = z.strictObject({
  tenantId: z.uuid(),
  locationId: z.uuid(),
  orderId: z.uuid(),
  action: z.enum(["accept", "refresh"]),
  expectedRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});
export const marketplaceActionResultSchema = z.strictObject({
  version: z.literal(1),
  tenantId: z.uuid(),
  locationId: z.uuid(),
  orderId: z.uuid(),
  checkedAt: timestamp,
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  platformState: marketplaceRemoteStateSchema,
  nativeActions: marketplaceNativeActionsSchema,
});
export type MarketplaceNativeActions = z.infer<typeof marketplaceNativeActionsSchema>;
export type MarketplaceActionInput = z.infer<typeof marketplaceActionInputSchema>;
export type MarketplaceActionResult = z.infer<typeof marketplaceActionResultSchema>;

/** An uncertain accept is recovered by refreshing the same durable command. */
export async function requestMarketplaceAction(
  input: MarketplaceActionInput,
  signal: AbortSignal,
): Promise<MarketplaceActionResult> {
  const { requestOpsAction } = await import("./mealdeck-ops-action");
  const value = await requestOpsAction(
    "/api/ops/marketplace/actions",
    marketplaceActionInputSchema.parse(input),
    marketplaceActionResultSchema,
    signal,
  );
  if (
    value.tenantId !== input.tenantId ||
    value.locationId !== input.locationId ||
    value.orderId !== input.orderId ||
    Math.abs(Date.now() - Date.parse(value.checkedAt)) > 60_000
  )
    throw new Error("The marketplace result could not be verified. Refresh this order.");
  return value;
}
