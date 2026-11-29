import { z } from "zod";
import { opsRpc } from "./mealdeck-ops-browser";

const unsafe = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const text = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) =>
      [...value].every((c) => c === "\t" || c === "\n" || c === "\r" || !unsafe.test(c)),
    );
const timestamp = z
  .string()
  .max(64)
  .refine((value) => /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value)));
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const parsed = new Date(value + "T12:00:00Z");
    return (
      Number.isFinite(parsed.valueOf()) &&
      parsed.toISOString().slice(0, 10) === value &&
      value >= "2000-01-01" &&
      value <= "2100-12-31"
    );
  });
const quantity = z
  .number()
  .finite()
  .min(0)
  .max(100_000_000)
  .refine((value) => Math.abs(value * 1000 - Math.round(value * 1000)) < 0.00001);
const revision = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER - 1);
const snapshot = z.string().regex(/^[a-f0-9]{32}$/);
const terms = z
  .array(text(80).trim().min(1))
  .max(30)
  .refine((values) => new Set(values.map((value) => value.toLowerCase())).size === values.length);

export const ingredientSourceSchema = z
  .object({
    supplier: text(160),
    productCode: text(120),
    specification: text(300),
    evidence: text(1500),
    checkedOn: date.nullable(),
  })
  .strict();
export type IngredientSource = z.infer<typeof ingredientSourceSchema>;
export const emptyIngredientSource = (): IngredientSource => ({
  supplier: "",
  productCode: "",
  specification: "",
  evidence: "",
  checkedOn: null,
});
export const ingredientDocumentSchema = z
  .object({
    name: text(140).trim().min(2),
    baseUnit: z.enum(["g", "ml", "each"]),
    allergens: terms,
    reorderThreshold: quantity,
    active: z.boolean(),
    source: ingredientSourceSchema,
  })
  .strict();
export type IngredientDocument = z.infer<typeof ingredientDocumentSchema>;
const canonical = ingredientDocumentSchema
  .omit({ source: true })
  .extend({ updatedAt: timestamp })
  .strict();
const historyValue = z.object({ ingredient: canonical, source: ingredientSourceSchema }).strict();
const historyEntry = z
  .object({
    revision: revision.refine((value) => value > 0),
    action: z.enum(["created", "updated", "archived", "reactivated"]),
    origin: z.enum(["checked_editor", "database"]),
    before: historyValue.nullable(),
    after: historyValue,
    changeNote: text(500),
    recordedAt: timestamp,
  })
  .strict();
export const ingredientDetailSchema = z
  .object({
    tenantId: z.uuid(),
    locationId: z.uuid(),
    ingredientId: z.uuid(),
    revision,
    snapshot,
    ingredient: canonical,
    source: ingredientSourceSchema,
    unitLocked: z.boolean(),
    affectedRecipes: z
      .array(
        z
          .object({
            recipeId: z.uuid(),
            itemId: z.uuid(),
            itemName: text(140).min(1),
            version: z.number().int().min(1),
            productActive: z.boolean(),
            foodReviewState: z.enum(["unreviewed", "reviewed", "needs_review"]),
          })
          .strict(),
      )
      .max(100),
    affectedRecipeCount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    affectedRecipeLimit: z.literal(100),
    affectedRecipeTruncated: z.boolean(),
    history: z.array(historyEntry).max(20),
    historyCount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    historyLimit: z.literal(20),
    historyTruncated: z.boolean(),
  })
  .strict()
  .refine(
    (value) =>
      value.historyCount === value.revision &&
      value.history.length === Math.min(value.historyCount, value.historyLimit) &&
      value.historyTruncated === value.historyCount > value.historyLimit &&
      value.history.every((entry, index) => entry.revision === value.revision - index) &&
      (value.history.length === 0 ||
        (JSON.stringify(value.history[0]!.after.ingredient) === JSON.stringify(value.ingredient) &&
          JSON.stringify(value.history[0]!.after.source) === JSON.stringify(value.source))) &&
      value.affectedRecipes.length ===
        Math.min(value.affectedRecipeCount, value.affectedRecipeLimit) &&
      value.affectedRecipeTruncated === value.affectedRecipeCount > value.affectedRecipeLimit &&
      new Set(value.affectedRecipes.map((entry) => entry.recipeId)).size ===
        value.affectedRecipes.length &&
      new Set(value.affectedRecipes.map((entry) => entry.itemId)).size ===
        value.affectedRecipes.length,
  );
export type IngredientDetail = z.infer<typeof ingredientDetailSchema>;
export type IngredientScope = { tenantId: string; locationId: string };
export type IngredientActorScope = IngredientScope & { actorId: string };
export type IngredientRequest = typeof opsRpc;

export function ingredientDocumentFromDetail(detail: IngredientDetail): IngredientDocument {
  const { updatedAt: _updatedAt, ...ingredient } = detail.ingredient;
  return { ...ingredient, source: detail.source };
}
export function parseIngredientDetail(
  value: unknown,
  scope: IngredientScope,
  ingredientId?: string | null,
): IngredientDetail {
  const result = ingredientDetailSchema.safeParse(value);
  if (
    !result.success ||
    result.data.tenantId !== scope.tenantId ||
    result.data.locationId !== scope.locationId ||
    (ingredientId && result.data.ingredientId !== ingredientId)
  )
    throw new Error("The ingredient record could not be verified. Reload before changing it.");
  return result.data;
}
export async function readIngredientDetail(
  scope: IngredientScope,
  ingredientId: string,
  request: IngredientRequest = opsRpc,
) {
  return parseIngredientDetail(
    await request<unknown>("mealdeck_ops_ingredient_detail", {
      p_tenant: scope.tenantId,
      p_location: scope.locationId,
      p_ingredient: ingredientId,
    }),
    scope,
    ingredientId,
  );
}

const attemptSchema = z
  .object({
    requestId: z.uuid(),
    ingredientId: z.uuid().nullable(),
    expectedRevision: revision,
    expectedSnapshot: snapshot.nullable(),
    document: ingredientDocumentSchema,
    changeNote: text(500).trim().min(5),
    acknowledgeImpacts: z.boolean(),
  })
  .strict()
  .refine((value) =>
    value.ingredientId === null
      ? value.expectedRevision === 0 && value.expectedSnapshot === null
      : value.expectedSnapshot !== null,
  );
export type IngredientWriteAttempt = z.infer<typeof attemptSchema>;
export function makeIngredientAttempt(
  previous: IngredientDetail | null,
  document: IngredientDocument,
  changeNote: string,
  acknowledgeImpacts: boolean,
  requestId = crypto.randomUUID(),
): IngredientWriteAttempt {
  const result = attemptSchema.safeParse({
    requestId,
    ingredientId: previous?.ingredientId ?? null,
    expectedRevision: previous?.revision ?? 0,
    expectedSnapshot: previous?.snapshot ?? null,
    document,
    changeNote,
    acknowledgeImpacts,
  });
  if (!result.success)
    throw new Error(
      "Check the ingredient name, exact allergen terms, quantities, source references and change note.",
    );
  if (previous?.unitLocked && previous.ingredient.baseUnit !== result.data.document.baseUnit)
    throw new Error(
      "This unit is already used by recipes, stock or costs. Create a separate ingredient for a different unit.",
    );
  if (
    previous?.ingredient.active &&
    !result.data.document.active &&
    previous.affectedRecipeCount > 0 &&
    !acknowledgeImpacts
  )
    throw new Error("Review and acknowledge the linked recipe impacts before archiving.");
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const day = ["year", "month", "day"]
    .map((part) => today.find((entry) => entry.type === part)!.value)
    .join("-");
  if (result.data.document.source.checkedOn && result.data.document.source.checkedOn > day)
    throw new Error("The supplier check date cannot be in the future.");
  return result.data;
}
function verifyReceipt(value: unknown, scope: IngredientScope, attempt: IngredientWriteAttempt) {
  const detail = parseIngredientDetail(value, scope, attempt.ingredientId);
  if (
    detail.revision !== attempt.expectedRevision + 1 ||
    JSON.stringify(ingredientDocumentFromDetail(detail)) !== JSON.stringify(attempt.document) ||
    detail.history[0]?.origin !== "checked_editor" ||
    detail.history[0]?.changeNote !== attempt.changeNote
  )
    throw new Error(
      "The ingredient save response could not be verified. Check the saved request before retrying.",
    );
  return detail;
}
export async function saveIngredientAttempt(
  scope: IngredientScope,
  attempt: IngredientWriteAttempt,
  request: IngredientRequest = opsRpc,
) {
  const parsed = attemptSchema.parse(attempt);
  return verifyReceipt(
    await request<unknown>("mealdeck_ops_save_ingredient_provenance", {
      p_tenant: scope.tenantId,
      p_location: scope.locationId,
      p_request: parsed.requestId,
      p_ingredient: parsed.ingredientId,
      p_expected_revision: parsed.expectedRevision,
      p_expected_snapshot: parsed.expectedSnapshot,
      p_document: parsed.document,
      p_change_note: parsed.changeNote,
      p_acknowledge_impacts: parsed.acknowledgeImpacts,
    }),
    scope,
    parsed,
  );
}

export const ingredientRecoverySchema = z
  .object({
    actorId: z.uuid(),
    tenantId: z.uuid(),
    locationId: z.uuid(),
    requestId: z.uuid(),
    ingredientId: z.uuid().nullable(),
  })
  .strict();
export type IngredientRecoveryMarker = z.infer<typeof ingredientRecoverySchema>;
export type IngredientRecoveryStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const recoveryKey = (scope: IngredientActorScope) =>
  `mealdeck:ingredient-request:v1:${scope.actorId}:${scope.tenantId}:${scope.locationId}`;
export function readIngredientRecovery(
  scope: IngredientActorScope,
  storage: IngredientRecoveryStore,
): IngredientRecoveryMarker | null {
  const raw = storage.getItem(recoveryKey(scope));
  if (raw === null) return null;
  const parsed = ingredientRecoverySchema.safeParse(JSON.parse(raw));
  if (
    !parsed.success ||
    parsed.data.actorId !== scope.actorId ||
    parsed.data.tenantId !== scope.tenantId ||
    parsed.data.locationId !== scope.locationId
  )
    throw new Error(
      "The ingredient recovery marker could not be verified. Keep this tab open and resolve it before another save.",
    );
  return parsed.data;
}
export function retainIngredientRecovery(
  marker: IngredientRecoveryMarker,
  storage: IngredientRecoveryStore,
) {
  const safe = ingredientRecoverySchema.parse(marker);
  const previous = readIngredientRecovery(safe, storage);
  if (previous && JSON.stringify(previous) !== JSON.stringify(safe))
    throw new Error("Resolve the previous ingredient save before starting another.");
  storage.setItem(recoveryKey(safe), JSON.stringify(safe));
  if (JSON.stringify(readIngredientRecovery(safe, storage)) !== JSON.stringify(safe))
    throw new Error("The ingredient recovery marker could not be retained. No save was sent.");
}
export function clearIngredientRecovery(
  marker: IngredientRecoveryMarker,
  storage: IngredientRecoveryStore,
) {
  const safe = ingredientRecoverySchema.parse(marker);
  const previous = readIngredientRecovery(safe, storage);
  if (previous && JSON.stringify(previous) !== JSON.stringify(safe))
    throw new Error("A different ingredient request still needs recovery.");
  storage.removeItem(recoveryKey(safe));
  if (storage.getItem(recoveryKey(safe)) !== null)
    throw new Error(
      "The ingredient recovery marker could not be cleared. Check its saved outcome again.",
    );
}
export type IngredientRequestState =
  | { state: "open" | "closed"; requestId: string }
  | { state: "recorded"; requestId: string; record: IngredientDetail };
export async function checkIngredientRequest(
  scope: IngredientScope,
  marker: IngredientRecoveryMarker,
  close: boolean,
  attempt?: IngredientWriteAttempt | null,
  request: IngredientRequest = opsRpc,
): Promise<IngredientRequestState> {
  const raw = await request<unknown>("mealdeck_ops_ingredient_request", {
    p_tenant: scope.tenantId,
    p_location: scope.locationId,
    p_request: marker.requestId,
    p_close: close,
  });
  const parsed = z
    .discriminatedUnion("state", [
      z.object({ state: z.enum(["open", "closed"]), requestId: z.uuid() }).strict(),
      z.object({ state: z.literal("recorded"), requestId: z.uuid(), record: z.unknown() }).strict(),
    ])
    .safeParse(raw);
  if (!parsed.success || parsed.data.requestId !== marker.requestId)
    throw new Error("The ingredient request outcome could not be verified.");
  if (parsed.data.state === "recorded")
    return {
      state: "recorded",
      requestId: marker.requestId,
      record: attempt
        ? verifyReceipt(parsed.data.record, scope, attempt)
        : parseIngredientDetail(parsed.data.record, scope, marker.ingredientId),
    };
  return parsed.data;
}
