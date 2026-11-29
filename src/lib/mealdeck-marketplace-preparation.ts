import { z } from "zod";
import {
  marketplaceObservationSchema,
  marketplaceRemoteStateSchema,
} from "./mealdeck-marketplace-protocol";
import { operationalEvidenceFresh } from "./mealdeck-ops-evidence";

const timestamp = z.iso.datetime({ offset: true }).max(64);
const revision = z.number().int().nonnegative().safe();
const lineId = marketplaceObservationSchema.shape.items.element.shape.externalLineId;

/** A provider acknowledgement is a transport receipt, not a source order state. */
export const marketplaceReadySignalSchema = z
  .strictObject({
    command_id: z.uuid(),
    status: z.enum(["sending", "acknowledged", "needs_checking"]),
    requested_at: timestamp,
    acknowledged_at: timestamp.nullable(),
    problem: z
      .enum(["awaiting_acknowledgement", "dispatch_uncertain", "provider_rejected"])
      .nullable(),
  })
  .refine((value) =>
    value.status === "acknowledged"
      ? value.acknowledged_at !== null && value.problem === null
      : value.acknowledged_at === null &&
        (value.status === "sending"
          ? value.problem === "awaiting_acknowledgement"
          : value.problem === "dispatch_uncertain" || value.problem === "provider_rejected"),
  )
  .refine(
    (value) =>
      value.acknowledged_at === null ||
      Date.parse(value.acknowledged_at) >= Date.parse(value.requested_at),
  );

/** Staff preparation is separate from native acceptance and physical handover. */
export const marketplacePreparationSchema = z
  .strictObject({
    revision,
    item_states: z
      .array(z.strictObject({ external_line_id: lineId, ready_at: timestamp.nullable() }))
      .min(1)
      .max(200),
    packed_at: timestamp.nullable(),
    can_update: z.boolean(),
    can_send_ready: z.boolean(),
    ready_signal: marketplaceReadySignalSchema.nullable(),
  })
  .refine(
    (value) =>
      new Set(value.item_states.map((item) => item.external_line_id)).size ===
      value.item_states.length,
  )
  .refine(
    (value) =>
      value.packed_at === null ||
      value.item_states.every(
        (item) =>
          item.ready_at !== null && Date.parse(item.ready_at) <= Date.parse(value.packed_at!),
      ),
  )
  .refine(
    (value) =>
      value.revision > 0 ||
      (value.packed_at === null &&
        value.ready_signal === null &&
        value.item_states.every((item) => item.ready_at === null)),
  )
  .refine(
    (value) =>
      !value.ready_signal ||
      (value.revision > 0 &&
        value.packed_at !== null &&
        Date.parse(value.ready_signal.requested_at) >= Date.parse(value.packed_at) &&
        !value.can_update &&
        !value.can_send_ready),
  )
  .refine(
    (value) =>
      !value.can_send_ready ||
      (value.can_update && value.packed_at !== null && value.ready_signal === null),
  );

const scope = {
  tenantId: z.uuid(),
  locationId: z.uuid(),
  orderId: z.uuid(),
  expectedRevision: z.number().int().positive().safe(),
  expectedPreparationRevision: revision,
};

export const marketplacePreparationInputSchema = z.discriminatedUnion("action", [
  z.strictObject({
    ...scope,
    action: z.literal("set_item_ready"),
    externalLineId: lineId,
    ready: z.boolean(),
  }),
  z.strictObject({ ...scope, action: z.literal("set_packed"), packed: z.boolean() }),
  z.strictObject({ ...scope, action: z.literal("send_ready") }),
]);

export const marketplacePreparationResultSchema = z.strictObject({
  version: z.literal(1),
  tenantId: z.uuid(),
  locationId: z.uuid(),
  orderId: z.uuid(),
  checkedAt: timestamp,
  revision: z.number().int().positive().safe(),
  platformState: marketplaceRemoteStateSchema,
  preparation: marketplacePreparationSchema,
});

export type MarketplacePreparation = z.infer<typeof marketplacePreparationSchema>;
export type MarketplacePreparationInput = z.infer<typeof marketplacePreparationInputSchema>;
export type MarketplacePreparationResult = z.infer<typeof marketplacePreparationResultSchema>;

export async function requestMarketplacePreparation(
  input: MarketplacePreparationInput,
  signal: AbortSignal,
): Promise<MarketplacePreparationResult> {
  const { requestOpsAction } = await import("./mealdeck-ops-action");
  const value = await requestOpsAction(
    "/api/ops/marketplace/preparation",
    marketplacePreparationInputSchema.parse(input),
    marketplacePreparationResultSchema,
    signal,
  );
  if (
    value.tenantId !== input.tenantId ||
    value.locationId !== input.locationId ||
    value.orderId !== input.orderId ||
    value.revision < input.expectedRevision ||
    value.preparation.revision < input.expectedPreparationRevision ||
    !operationalEvidenceFresh(value.checkedAt, Date.now())
  )
    throw new Error(
      "The marketplace preparation result could not be verified. Refresh this order.",
    );
  return value;
}
