import { z } from "zod";

export const MANUAL_COURIER_PROVIDERS = ["uber_direct", "just_eat_go", "deliveroo_express", "stuart", "third_party"] as const;
export type ManualCourierProvider = (typeof MANUAL_COURIER_PROVIDERS)[number];
export const MANUAL_COURIER_NAMES: Record<ManualCourierProvider, string> = {
  uber_direct: "Uber Direct", just_eat_go: "Just Eat Go", deliveroo_express: "Deliveroo Express", stuart: "Stuart", third_party: "Other approved courier",
};
const account = z.string().regex(/^[A-Za-z0-9_.:-]{1,120}$/);
const reference = z.string().regex(/^[A-Za-z0-9_.:-]{1,200}$/);
const fee = z.number().int().min(0).max(100000);
const time = z.iso.datetime({ offset: true });
export const manualCourierAccountSchema = z.strictObject({ provider: z.enum(MANUAL_COURIER_PROVIDERS), accountRef: account, maxFeePence: fee, approvedUntil: time });
export const manualCourierClaimSchema = z.strictObject({
  orderId: z.uuid(), claimId: z.uuid(), provider: z.enum(MANUAL_COURIER_PROVIDERS), accountRef: account,
  storeOrderId: z.string().regex(/^\d{4,19}$/), state: z.enum(["claimed","uncertain","staff_recorded","handover_recorded","delivered_recorded"]),
  version: z.number().int().min(1).max(2147483646), created: z.boolean(), responsibleForClaim: z.boolean(),
  maxFeePence: fee, staffDeliveryReference: reference.nullable(), staffFeePence: fee.nullable(), feeReviewRequired: z.boolean(),
  handoverReference: reference.nullable(), deliveryProofReference: reference.nullable(), updatedAt: time,
}).refine(c => {
  const booked = !["claimed","uncertain"].includes(c.state);
  return (booked ? c.staffDeliveryReference !== null && c.staffFeePence !== null : c.staffDeliveryReference === null && c.staffFeePence === null) &&
    (c.handoverReference !== null) === ["handover_recorded","delivered_recorded"].includes(c.state) &&
    (c.deliveryProofReference !== null) === (c.state === "delivered_recorded") &&
    (!c.feeReviewRequired || (c.staffFeePence !== null && c.staffFeePence > c.maxFeePence)) &&
    (!c.created || (c.state === "claimed" && c.version === 1 && c.responsibleForClaim));
});
export type ManualCourierClaim = z.infer<typeof manualCourierClaimSchema>;
export type ManualCourierAccount = z.infer<typeof manualCourierAccountSchema>;
export const manualCourierBoardSchema = z.strictObject({
  tenantId: z.uuid(), locationId: z.uuid(), checkedAt: time,
  accounts: z.array(manualCourierAccountSchema).max(100), claims: z.array(manualCourierClaimSchema).max(100), limited: z.boolean(),
}).refine(b => b.claims.every(c => !c.created) &&
  new Set(b.claims.map(c => c.orderId)).size === b.claims.length &&
  new Set(b.accounts.map(a => a.provider + ":" + a.accountRef)).size === b.accounts.length);
export type ManualCourierBoard = z.infer<typeof manualCourierBoardSchema>;
export const manualCourierAccountKey = (a: ManualCourierAccount) => a.provider + ":" + a.accountRef;
export function manualCourierFresh(board: ManualCourierBoard, tenant: string, location: string, now: number) {
  const age = now - Date.parse(board.checkedAt);
  return board.tenantId === tenant && board.locationId === location && Number.isFinite(age) && age >= -5000 && age < 30000;
}
export type ManualCourierAction = "uncertain" | "confirm_booking" | "takeover" | "approve_fee" | "handover" | "delivered";
export function manualCourierActions(c: ManualCourierClaim, canManage: boolean, manager: boolean): ManualCourierAction[] {
  if (!canManage || c.state === "delivered_recorded") return [];
  const a: ManualCourierAction[] = [];
  if (c.responsibleForClaim) {
    if (c.state === "claimed") a.push("uncertain");
    if (["claimed","uncertain"].includes(c.state)) a.push("confirm_booking");
    if (c.state === "staff_recorded" && !c.feeReviewRequired) a.push("handover");
    if (c.state === "handover_recorded") a.push("delivered");
  }
  if (manager && !c.responsibleForClaim) a.push("takeover");
  if (manager && c.state === "staff_recorded" && c.feeReviewRequired) a.push("approve_fee");
  return a;
}
/** A replay/read, takeover, or receipt never grants submission authority. */
export function manualCourierFreshClaim(result: ManualCourierClaim, read: ManualCourierClaim | undefined, orderId: string, claimId: string, selected: ManualCourierAccount) {
  return result.created && result.orderId === orderId && result.claimId === claimId &&
    result.provider === selected.provider && result.accountRef === selected.accountRef &&
    result.maxFeePence === selected.maxFeePence && read !== undefined && !read.created &&
    read.orderId === result.orderId && read.claimId === result.claimId && read.version === 1 &&
    read.state === "claimed" && read.responsibleForClaim && read.provider === result.provider &&
    read.accountRef === result.accountRef && read.maxFeePence === result.maxFeePence;
}
export function manualCourierFeePence(value: string): number | null {
  if (!/^(?:0|[1-9]\d{0,3})(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole = "", fraction = ""] = value.split(".");
  const parsed = Number(whole) * 100 + Number(fraction.padEnd(2,"0"));
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= 100000 ? parsed : null;
}
export const manualCourierReferenceValid = (value: string) => reference.safeParse(value).success;
