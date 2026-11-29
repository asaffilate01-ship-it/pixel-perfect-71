import { z } from "zod";
import {
  sameStockMovement,
  sameStockSource,
  stockMovementDetailsSchema,
  stockMovementRowSchema,
  type StockScope,
} from "./mealdeck-stock-movement";

const draftSchema = stockMovementDetailsSchema
  .safeExtend({
    version: z.literal(1),
    requestId: z.uuid(),
    tenantId: z.uuid(),
    locationId: z.uuid(),
    actorId: z.uuid(),
  })
  .strict();
export type StockMovementDraft = z.infer<typeof draftSchema>;
type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;
export function stockRecoveryKey(scope: StockScope) {
  if (
    [scope.tenantId, scope.locationId, scope.actorId].some(
      (value) => !z.uuid().safeParse(value).success,
    )
  )
    throw new Error("The stock recovery scope is invalid.");
  return `mealdeck-stock-movement-v1:${scope.tenantId}:${scope.locationId}:${scope.actorId}`;
}
export function readStockMovementDraft(
  storage: Storage,
  scope: StockScope,
): StockMovementDraft | null {
  const raw = storage.getItem(stockRecoveryKey(scope));
  if (raw === null) return null;
  let result;
  try {
    result = draftSchema.safeParse(JSON.parse(raw));
  } catch {
    throw new Error(
      "The saved stock request needs review. Keep this tab open and ask your administrator to check it.",
    );
  }
  if (
    !result.success ||
    result.data.tenantId !== scope.tenantId ||
    result.data.locationId !== scope.locationId ||
    result.data.actorId !== scope.actorId
  )
    throw new Error("The saved stock request could not be verified. No new movement was sent.");
  return result.data;
}
export function saveStockMovementDraft(storage: Storage, draft: StockMovementDraft) {
  if (!draftSchema.safeParse(draft).success)
    throw new Error("Check the stock movement before saving.");
  const prior = readStockMovementDraft(storage, draft);
  if (prior && (prior.requestId !== draft.requestId || !sameStockMovement(prior, draft)))
    throw new Error("Resolve the saved stock request before recording another movement.");
  storage.setItem(stockRecoveryKey(draft), JSON.stringify(draft));
  const saved = readStockMovementDraft(storage, draft);
  if (!saved || saved.requestId !== draft.requestId || !sameStockMovement(saved, draft))
    throw new Error("Stock recovery could not be saved on this device. No request was sent.");
}
export function clearStockMovementDraft(storage: Storage, draft: StockMovementDraft) {
  const saved = readStockMovementDraft(storage, draft);
  if (!saved) return;
  if (saved.requestId !== draft.requestId || !sameStockMovement(saved, draft))
    throw new Error("A different stock request is still awaiting review.");
  storage.removeItem(stockRecoveryKey(draft));
  if (readStockMovementDraft(storage, draft) !== null)
    throw new Error(
      "The saved stock result remains on this device. Check it before recording another movement.",
    );
}
const resultSchema = z
  .object({
    version: z.literal(1),
    tenantId: z.uuid(),
    locationId: z.uuid(),
    actorId: z.uuid(),
    requestId: z.uuid(),
    state: z.enum(["recorded", "closed", "not_recorded"]),
    movement: stockMovementRowSchema.nullable(),
  })
  .strict();
export function parseStockMovementResult(value: unknown, draft: StockMovementDraft) {
  const result = resultSchema.safeParse(value);
  if (!result.success) throw new Error("The stock result is unconfirmed. Check the saved request.");
  const r = result.data,
    m = r.movement;
  if (
    r.tenantId !== draft.tenantId ||
    r.locationId !== draft.locationId ||
    r.actorId !== draft.actorId ||
    r.requestId !== draft.requestId ||
    (r.state === "recorded") !== (m !== null) ||
    (m &&
      (m.ingredientId !== draft.ingredientId ||
        m.deltaThousandths !== draft.deltaThousandths ||
        m.reason !== draft.reason ||
        m.note !== draft.note ||
        !m.snapshot ||
        !sameStockSource(m.snapshot, draft.source)))
  )
    throw new Error("The stock result does not match the saved request. Keep it for review.");
  return r;
}
