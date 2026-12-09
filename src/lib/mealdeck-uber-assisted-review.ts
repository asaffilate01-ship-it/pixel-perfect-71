import { z } from "zod";
import { dashboardReceipt } from "./mealdeck-uber-dashboard-preview";

const reference = z.string().min(1).max(100).regex(/^[A-Za-z0-9][A-Za-z0-9_. -]*$/);
const foodText = (max: number) =>
  z.string().trim().max(max).refine((value) => !/[\u0000-\u001f\u007f]/.test(value));
const line = z.strictObject({
  name: foodText(160).min(1),
  quantity: z.number().int().min(1).max(99),
  modifiers: foodText(500),
  instructions: foodText(500),
});
export const assistedEatsDraftSchema = z.strictObject({
  storeId: reference,
  externalReference: reference,
  items: z.array(line).min(1).max(40),
});
export type AssistedEatsDraft = z.infer<typeof assistedEatsDraftSchema>;

export function assistedEatsKey(storeId: string, externalReference: string) {
  // Case and leading zeros are source identity, not display formatting.
  return JSON.stringify([storeId, externalReference]);
}

/** Staff transcription only. Never return a native order, payment or ready event. */
export function reviewAssistedEatsDraft(
  input: unknown,
  expectedStoreId: string,
  existingKeys: readonly string[],
) {
  const parsed = assistedEatsDraftSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "invalid_draft" } as const;
  if (parsed.data.storeId !== expectedStoreId)
    return { ok: false, reason: "wrong_store" } as const;
  const key = assistedEatsKey(parsed.data.storeId, parsed.data.externalReference);
  if (existingKeys.includes(key)) return { ok: false, reason: "already_reviewed" } as const;
  return { ok: true, key, draft: parsed.data, evidence: "staff_transcription_only" } as const;
}

/** A checklist confirms that lines were transcribed, not prepared or accepted. */
export function transcriptionComplete(lineCount: number, checked: readonly number[]) {
  return (
    Number.isInteger(lineCount) &&
    lineCount >= 1 &&
    lineCount <= 40 &&
    checked.length === lineCount &&
    new Set(checked).size === lineCount &&
    checked.every((index) => Number.isInteger(index) && index >= 0 && index < lineCount)
  );
}

export type DashboardReviewDecision =
  | "read_required"
  | "request_claim_review"
  | "new_claim_review"
  | "recover_original"
  | "staff_evidence"
  | "fee_review";

/**
 * Presentation only. A fresh, newly-created receipt is not provider acceptance.
 * No branch authorises booking, collection, payment, or completion. The server
 * and durable claim must remain the authority in a later commissioned UI.
 */
export function dashboardReviewDecision(input: {
  orderId: string;
  readConfirmed: boolean;
  receipt: unknown;
  attemptedClaimId: string | null;
  now: number;
}): DashboardReviewDecision {
  if (!input.readConfirmed || !Number.isFinite(input.now)) return "read_required";
  if (input.receipt === null)
    return input.attemptedClaimId === null ? "request_claim_review" : "recover_original";
  const result = dashboardReceipt.safeParse(input.receipt);
  if (!result.success || result.data.orderId !== input.orderId) return "read_required";
  const receipt = result.data;
  if (receipt.state === "staff_recorded")
    return receipt.feeReviewRequired ? "fee_review" : "staff_evidence";
  const age = input.now - Date.parse(receipt.updatedAt);
  if (
    receipt.state === "claimed" &&
    receipt.created &&
    receipt.claimedByCurrentActor &&
    input.attemptedClaimId === receipt.claimId &&
    age >= 0 &&
    age <= 60_000
  )
    return "new_claim_review";
  return "recover_original";
}
