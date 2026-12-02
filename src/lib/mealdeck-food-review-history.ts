import { z } from "zod";
import {
  foodDocumentSchema,
  opsFoodInformationSchema,
  validateFoodInformationDraft,
} from "./mealdeck-food-information";
import { opsRpc } from "./mealdeck-ops-browser";
import type { FoodInformationRequest, FoodInformationScope } from "./mealdeck-ops-food-information";

const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const date = z
  .string()
  .max(64)
  .refine((value) => /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value)));
const numeric = z
  .string()
  .max(32)
  .regex(/^\d+(?:\.\d+)?$/);
const labels = z.array(z.string().max(256)).max(100);
const uniqueIds = (values: readonly { ingredientId: string }[]) =>
  values.every(
    (value, index) => index === 0 || values[index - 1]!.ingredientId < value.ingredientId,
  );

/**
 * JSON metadata typed as a plain recursive alias. `z.json()`'s own inferred record
 * internals make inference of schemas that embed it infinitely circular under the
 * stricter checker, so the runtime validator is kept and only its type is narrowed.
 */
type JsonValue =
  | string
  | number
  | boolean
  | null
  | { [key: string]: JsonValue }
  | JsonValue[];

const jsonMetadata = z.json() as unknown as z.ZodType<JsonValue>;

/** Canonical operational inputs, never a public allergen declaration. */
export const foodReviewSourceSchema = z
  .object({
    version: z.literal(1),
    product: z
      .object({
        itemId: z.uuid(),
        name: z.string().min(1).max(140),
        description: z.string().max(2000).nullable(),
        allergens: labels,
        dietary: jsonMetadata.refine((value) => JSON.stringify(value).length <= 16000),
        productVersion: revision,
      })
      .strict(),
    recipe: z
      .object({
        recipeId: z.uuid(),
        version: revision.refine((value) => value > 0),
        updatedAt: date,
        yieldUnits: numeric.refine((value) => Number(value) > 0),
        prepMinutes: z.number().int().min(0).max(1440),
        instructions: z.string().max(12000),
      })
      .strict()
      .nullable(),
    ingredients: z
      .array(
        z
          .object({
            ingredientId: z.uuid(),
            name: z.string().min(2).max(140),
            unit: z.enum(["g", "ml", "each"]),
            allergens: labels,
            active: z.boolean(),
            updatedAt: date,
            quantity: numeric.refine((value) => Number(value) > 0 && Number(value) <= 1000000),
            wastePercent: numeric.refine((value) => Number(value) <= 100),
            provenanceRevision: revision,
          })
          .strict(),
      )
      .max(200)
      .refine(uniqueIds),
  })
  .strict()
  .refine((value) => value.recipe !== null || value.ingredients.length === 0);
export type FoodReviewSource = z.infer<typeof foodReviewSourceSchema>;

export const FOOD_REVIEW_CHANGE_REASONS = [
  "product_details",
  "recipe_added",
  "recipe_removed",
  "recipe_details",
  "ingredient_added",
  "ingredient_removed",
  "ingredient_details",
  "ingredient_source",
  "legacy_source_unknown",
] as const;
export type FoodReviewChangeReason = (typeof FOOD_REVIEW_CHANGE_REASONS)[number];
export const foodReviewComparisonSchema = z
  .object({
    coverage: z.enum(["captured", "legacy", "none"]),
    changed: z.boolean(),
    reasons: z
      .array(z.enum(FOOD_REVIEW_CHANGE_REASONS))
      .max(FOOD_REVIEW_CHANGE_REASONS.length)
      .refine((values) => new Set(values).size === values.length),
    changedIngredientIds: z
      .array(z.uuid())
      .max(400)
      .refine((values) =>
        values.every((value, index) => index === 0 || values[index - 1]! < value),
      ),
  })
  .strict()
  .refine((value) => {
    if (value.coverage === "none")
      return (
        !value.changed && value.reasons.length === 0 && value.changedIngredientIds.length === 0
      );
    if (!value.changed)
      return value.reasons.length === 0 && value.changedIngredientIds.length === 0;
    if (value.coverage === "legacy")
      return (
        value.reasons.length === 1 &&
        value.reasons[0] === "legacy_source_unknown" &&
        value.changedIngredientIds.length === 0
      );
    return value.reasons.length > 0 && !value.reasons.includes("legacy_source_unknown");
  });
export type FoodReviewComparison = z.infer<typeof foodReviewComparisonSchema>;

const foodReviewContextBase = z
  .object({
    version: z.literal(1),
    tenantId: z.uuid(),
    locationId: z.uuid(),
    record: opsFoodInformationSchema,
    currentSource: foodReviewSourceSchema,
    reviewedSource: z
      .object({
        revision: revision.refine((value) => value > 0).nullable(),
        coverage: z.enum(["captured", "legacy", "none"]),
        source: foodReviewSourceSchema.nullable(),
      })
      .strict(),
    comparison: foodReviewComparisonSchema,
  })
  .strict();

export type FoodReviewContext = z.infer<typeof foodReviewContextBase>;

export const foodReviewContextSchema = foodReviewContextBase.refine(
  (value: FoodReviewContext) => {
    const reviewed = value.reviewedSource;
    const knownIngredients = new Set([
      ...value.currentSource.ingredients.map((entry) => entry.ingredientId),
      ...(reviewed.source?.ingredients.map((entry) => entry.ingredientId) ?? []),
    ]);
    return (
      value.record.itemId === value.currentSource.product.itemId &&
      value.record.itemName === value.currentSource.product.name &&
      reviewed.coverage === value.comparison.coverage &&
      value.comparison.changedIngredientIds.every((id) => knownIngredients.has(id)) &&
      (value.record.status === "unreviewed" ||
        validateFoodInformationDraft(value.record.document, true) === null) &&
      (reviewed.coverage === "none"
        ? reviewed.revision === null && reviewed.source === null
        : reviewed.revision !== null &&
          reviewed.revision <= value.record.revision &&
          (reviewed.coverage === "captured"
            ? reviewed.source?.product.itemId === value.record.itemId
            : reviewed.source === null)) &&
      (value.record.status !== "reviewed" ||
        (!value.comparison.changed && reviewed.revision === value.record.revision))
    );
  },
);

export const foodReviewHistoryEntrySchema = z
  .object({
    revision: revision.refine((value) => value > 0),
    origin: z.enum(["captured", "legacy_baseline"]),
    basis: z.string().regex(/^[a-f0-9]{32}$/),
    document: foodDocumentSchema,
    reviewed: z.boolean(),
    attested: z.boolean().nullable(),
    reviewedAt: date.nullable(),
    recordedAt: date,
    source: foodReviewSourceSchema.nullable(),
  })
  .strict()
  .refine(
    (value) =>
      value.reviewed === (value.reviewedAt !== null) &&
      (!value.reviewed || validateFoodInformationDraft(value.document, true) === null) &&
      (value.origin === "captured"
        ? value.source !== null && value.attested !== null && (!value.reviewed || value.attested)
        : value.source === null && value.attested === null),
  );
export type FoodReviewHistoryEntry = z.infer<typeof foodReviewHistoryEntrySchema>;
export const foodReviewHistoryPageSchema = z
  .object({
    version: z.literal(1),
    tenantId: z.uuid(),
    locationId: z.uuid(),
    itemId: z.uuid(),
    entries: z.array(foodReviewHistoryEntrySchema).max(50),
    historyCount: revision,
    historyLimit: z.number().int().min(1).max(50),
    historyTruncated: z.boolean(),
    nextBeforeRevision: revision.refine((value) => value > 0).nullable(),
  })
  .strict()
  .refine(
    (value) =>
      value.entries.length <= value.historyLimit &&
      value.historyCount >= value.entries.length &&
      value.entries.every(
        (entry, index) =>
          (entry.source === null || entry.source.product.itemId === value.itemId) &&
          (index === 0 || value.entries[index - 1]!.revision > entry.revision),
      ) &&
      (value.historyTruncated
        ? value.entries.length === value.historyLimit &&
          value.nextBeforeRevision === value.entries[value.entries.length - 1]?.revision &&
          value.historyCount > value.entries.length
        : value.nextBeforeRevision === null),
  );
export type FoodReviewHistoryPage = z.infer<typeof foodReviewHistoryPageSchema>;

const scopeSchema = z
  .object({ tenantId: z.uuid(), locationId: z.uuid(), itemId: z.uuid() })
  .strict();
const unverified = () =>
  new Error(
    "The food-review sources or history could not be verified. Reload before reviewing this product.",
  );

export async function readFoodReviewContext(
  scope: FoodInformationScope,
  request: FoodInformationRequest = opsRpc,
): Promise<FoodReviewContext> {
  const checked = scopeSchema.parse(scope);
  const result = foodReviewContextSchema.safeParse(
    await request<unknown>("mealdeck_ops_food_review_context", {
      p_tenant: checked.tenantId,
      p_location: checked.locationId,
      p_item: checked.itemId,
    }),
  );
  if (
    !result.success ||
    result.data.tenantId !== checked.tenantId ||
    result.data.locationId !== checked.locationId ||
    result.data.record.itemId !== checked.itemId
  )
    throw unverified();
  return result.data;
}

export async function readFoodReviewHistory(
  scope: FoodInformationScope,
  options: { beforeRevision?: number | null; limit?: number } = {},
  request: FoodInformationRequest = opsRpc,
): Promise<FoodReviewHistoryPage> {
  const checked = scopeSchema.parse(scope);
  const page = z
    .object({
      beforeRevision: revision.refine((value) => value > 0).nullable(),
      limit: z.number().int().min(1).max(50),
    })
    .strict()
    .parse({ beforeRevision: options.beforeRevision ?? null, limit: options.limit ?? 20 });
  const result = foodReviewHistoryPageSchema.safeParse(
    await request<unknown>("mealdeck_ops_food_review_history", {
      p_tenant: checked.tenantId,
      p_location: checked.locationId,
      p_item: checked.itemId,
      p_before_revision: page.beforeRevision,
      p_limit: page.limit,
    }),
  );
  if (
    !result.success ||
    result.data.tenantId !== checked.tenantId ||
    result.data.locationId !== checked.locationId ||
    result.data.itemId !== checked.itemId ||
    result.data.historyLimit !== page.limit ||
    (page.beforeRevision === null &&
      (result.data.entries.length !== Math.min(result.data.historyCount, page.limit) ||
        result.data.historyTruncated !== result.data.historyCount > page.limit)) ||
    result.data.entries.some(
      (entry) => page.beforeRevision !== null && entry.revision >= page.beforeRevision,
    )
  )
    throw unverified();
  return result.data;
}
