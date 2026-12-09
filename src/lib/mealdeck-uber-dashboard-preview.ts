import { z } from "zod";

const scope = z.strictObject({ tenantId: z.uuid(), locationId: z.uuid(), orderId: z.uuid() });
const amount = z.number().int().min(0).max(100_000);
const receiptId = z.string().regex(/^del_[A-Za-z0-9_-]{1,120}$/);
export const dashboardRequest = z.discriminatedUnion("action", [
  scope.extend({ action: z.literal("read") }),
  scope.extend({ action: z.literal("claim"), claimId: z.uuid() }),
  scope.extend({
    action: z.literal("record"),
    claimId: z.uuid(),
    expectedVersion: z.number().int().min(1).max(3),
    outcome: z.union([
      z.strictObject({ kind: z.literal("uncertain") }),
      z.strictObject({ kind: z.literal("staff_recorded"), receiptId, feePence: amount }),
    ]),
  }),
]);

export const dashboardReceipt = z
  .strictObject({
    orderId: z.uuid(),
    claimId: z.uuid(),
    storeOrderId: z.string().regex(/^[0-9]{4,19}$/),
    claimedByCurrentActor: z.boolean(),
    state: z.enum(["claimed", "uncertain", "staff_recorded"]),
    version: z.number().int().min(1).max(3),
    created: z.boolean(),
    maxFeePence: amount,
    staffDeliveryId: receiptId.nullable(),
    staffFeePence: amount.nullable(),
    feeReviewRequired: z.boolean(),
    updatedAt: z.iso.datetime({ offset: true }),
  })
  .superRefine((value, ctx) => {
    const expectedVersion =
      value.state === "claimed"
        ? value.version === 1
        : value.state === "uncertain"
          ? value.version === 2
          : value.version >= 2;
    const hasEvidence = value.staffDeliveryId !== null && value.staffFeePence !== null;
    const lacksEvidence = value.staffDeliveryId === null && value.staffFeePence === null;
    const feeReview = value.staffFeePence !== null && value.staffFeePence > value.maxFeePence;
    if (
      !expectedVersion ||
      !(value.state === "staff_recorded" ? hasEvidence : lacksEvidence) ||
      value.feeReviewRequired !== feeReview ||
      (value.created && (value.state !== "claimed" || !value.claimedByCurrentActor))
    )
      ctx.addIssue({ code: "custom", message: "Inconsistent dashboard claim evidence" });
  });

export type DashboardReceipt = z.infer<typeof dashboardReceipt>;

/** A separately commissioned UI would gate first submission on fresh claim proof. */
export function dashboardPreviewState(receipt: DashboardReceipt | null) {
  if (!receipt) return "not_claimed";
  if (receipt.state === "staff_recorded") return "staff_evidence";
  if (receipt.state === "uncertain") return "verify_original_dashboard_order";
  return "claim_reserved";
}
