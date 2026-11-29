import { z } from "zod";
import {
  expenseDetailsSchema,
  expenseSchema,
  type FinanceScope,
  type ExpenseDetails,
} from "./mealdeck-finance-report";

const draftSchema = expenseDetailsSchema
  .extend({
    version: z.literal(1),
    requestId: z.uuid(),
    tenantId: z.uuid(),
    locationId: z.uuid(),
    actorId: z.uuid(),
  })
  .strict();
export type ExpenseDraft = z.infer<typeof draftSchema>;
type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;
export type ExpenseScope = FinanceScope & { actorId: string };
export function expenseRecoveryKey(scope: ExpenseScope): string {
  for (const value of [scope.tenantId, scope.locationId, scope.actorId])
    if (!z.uuid().safeParse(value).success)
      throw new Error("The expense recovery scope is invalid.");
  return "mealdeck-expense-v1:" + scope.tenantId + ":" + scope.locationId + ":" + scope.actorId;
}
function sameScope(value: ExpenseScope, expected: ExpenseScope) {
  return (
    value.tenantId === expected.tenantId &&
    value.locationId === expected.locationId &&
    value.actorId === expected.actorId
  );
}
export function sameExpense(a: ExpenseDetails, b: ExpenseDetails) {
  return (
    a.date === b.date &&
    a.category === b.category &&
    a.amountPence === b.amountPence &&
    a.note === b.note
  );
}
export function readExpenseDraft(storage: Storage, scope: ExpenseScope): ExpenseDraft | null {
  const raw = storage.getItem(expenseRecoveryKey(scope));
  if (raw === null) return null;
  let parsed;
  try {
    parsed = draftSchema.safeParse(JSON.parse(raw));
  } catch {
    throw new Error(
      "The saved expense needs review. Keep this tab open and ask your administrator to check it.",
    );
  }
  if (!parsed.success || !sameScope(parsed.data, scope))
    throw new Error("The saved expense could not be verified. No new expense was sent.");
  return parsed.data;
}
export function saveExpenseDraft(storage: Storage, draft: ExpenseDraft): void {
  if (!draftSchema.safeParse(draft).success)
    throw new Error("Check the expense details before saving.");
  const prior = readExpenseDraft(storage, draft);
  if (prior && (prior.requestId !== draft.requestId || !sameExpense(prior, draft)))
    throw new Error("Recover the saved expense before recording another.");
  storage.setItem(expenseRecoveryKey(draft), JSON.stringify(draft));
  const saved = readExpenseDraft(storage, draft);
  if (!saved || saved.requestId !== draft.requestId || !sameExpense(saved, draft))
    throw new Error("Expense recovery could not be saved on this device. No request was sent.");
}
export function clearExpenseDraft(storage: Storage, draft: ExpenseDraft): void {
  const saved = readExpenseDraft(storage, draft);
  if (!saved) return;
  if (saved.requestId !== draft.requestId || !sameExpense(saved, draft))
    throw new Error("A different saved expense is still awaiting review.");
  storage.removeItem(expenseRecoveryKey(draft));
  if (readExpenseDraft(storage, draft) !== null)
    throw new Error(
      "The saved result remains on this device. Check it before recording another expense.",
    );
}
const resultSchema = z
  .object({
    version: z.literal(1),
    tenantId: z.uuid(),
    locationId: z.uuid(),
    requestId: z.uuid(),
    state: z.enum(["recorded", "closed", "not_recorded"]),
    expense: expenseSchema.nullable(),
  })
  .strict();
export function parseExpenseResult(value: unknown, draft: ExpenseDraft) {
  const parsed = resultSchema.safeParse(value);
  if (!parsed.success)
    throw new Error("The expense result is unconfirmed. Check the saved request.");
  const r = parsed.data;
  if (
    r.tenantId !== draft.tenantId ||
    r.locationId !== draft.locationId ||
    r.requestId !== draft.requestId ||
    (r.state === "recorded") !== (r.expense !== null) ||
    (r.expense && !sameExpense(r.expense, draft))
  )
    throw new Error("The expense result does not match this saved request. Keep it for review.");
  return r;
}
