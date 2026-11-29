import { z } from "zod";

/** Web editor contract only. Shared native catalogue types do not import it. */
export type RecipeScope = { tenantId: string; locationId: string; itemId: string };
export type RecipeRequest = (name: string, parameters: Record<string, unknown>) => Promise<unknown>;
const timestamp = z.iso.datetime({ offset: true });
const version = z.number().int().min(1).max(2_147_483_647);

export function recipeDecimal(
  value: string,
  places: number,
  max: number,
  positive: boolean,
): string {
  const clean = value.trim();
  if (clean.length > 20 || !new RegExp(`^\\d+(?:\\.\\d{1,${places}})?$`).test(clean))
    throw new Error(`Use a plain decimal with no more than ${places} decimal places.`);
  const [whole = "", fraction = ""] = clean.split(".");
  const scale = 10 ** places;
  const units = Number(whole) * scale + Number(fraction.padEnd(places, "0"));
  if (!Number.isSafeInteger(units) || units > max * scale || units < (positive ? 1 : 0))
    throw new Error(
      `Enter ${positive ? "a positive value" : "zero or a positive value"} up to ${max}.`,
    );
  const remainder = units % scale;
  return (
    String(Math.floor(units / scale)) +
    (remainder ? "." + String(remainder).padStart(places, "0").replace(/0+$/, "") : "")
  );
}

const decimal = (places: number, max: number, positive: boolean) =>
  z.string().refine((value) => {
    try {
      recipeDecimal(value, places, max, positive);
      return true;
    } catch {
      return false;
    }
  }, "Invalid exact recipe amount");
const yieldValue = decimal(3, 100_000, true);
const quantity = decimal(3, 1_000_000, true);
const waste = decimal(2, 100, false);
export const recipeIngredientSourceSchema = z.strictObject({
  ingredientId: z.uuid(),
  name: z.string().min(1).max(140),
  unit: z.enum(["g", "ml", "each"]),
  allergens: z.array(z.string().max(200)).max(30),
  active: z.boolean(),
  updatedAt: timestamp,
});
const lineSchema = recipeIngredientSourceSchema.extend({ quantity, wastePercent: waste });
const currentSchema = z.strictObject({
  recipeId: z.uuid(),
  recipeVersion: version,
  yieldUnits: yieldValue,
  prepMinutes: z.number().int().min(0).max(1440),
  instructions: z.string().max(12_000),
  updatedAt: timestamp,
  ingredients: z.array(lineSchema).max(60),
});
export const recipeDetailSchema = z.strictObject({
  version: z.literal(1),
  tenantId: z.uuid(),
  locationId: z.uuid(),
  item: z.strictObject({
    itemId: z.uuid(),
    name: z.string().min(1).max(200),
    brandName: z.string().max(200).nullable(),
  }),
  recipe: currentSchema.nullable(),
  snapshotCaptured: z.boolean(),
  sources: z.array(recipeIngredientSourceSchema).max(1060),
  sourceLimit: z.literal(1000),
  sourcesTruncated: z.boolean(),
});
export type RecipeIngredientSource = z.infer<typeof recipeIngredientSourceSchema>;
export type RecipeSourceChange = {
  ingredientId: string;
  before: RecipeIngredientSource | null;
  after: RecipeIngredientSource | null;
  quantityNeedsReview: boolean;
};
export type RecipeDetail = z.infer<typeof recipeDetailSchema>;
export type RecipeDraft = {
  yieldUnits: string;
  prepMinutes: string;
  instructions: string;
  ingredients: { ingredientId: string; quantity: string; wastePercent: string }[];
};
export type RecipeSaveInput = {
  p_tenant: string;
  p_location: string;
  p_item: string;
  p_expected_version: number;
  p_expected_basis: {
    itemName: string;
    recipeUpdatedAt: string | null;
    ingredients: RecipeIngredientSource[];
  };
  p_yield: string;
  p_prep: number;
  p_instructions: string;
  p_ingredients: RecipeDraft["ingredients"];
};
const invalidReply = () =>
  new Error(
    "The saved recipe could not be verified. Reload its saved record before making another change.",
  );
const sameSource = (a: RecipeIngredientSource, b: RecipeIngredientSource) =>
  a.ingredientId === b.ingredientId &&
  a.name === b.name &&
  a.unit === b.unit &&
  a.active === b.active &&
  a.updatedAt === b.updatedAt &&
  JSON.stringify(a.allergens) === JSON.stringify(b.allergens);

/** A reload must not relabel an unsent number with a different ingredient unit. */
export function recipeDraftSourceChanges(
  draft: RecipeDraft,
  reviewed: readonly RecipeIngredientSource[],
  current: readonly RecipeIngredientSource[],
): RecipeSourceChange[] {
  const previous = new Map(reviewed.map((source) => [source.ingredientId, source]));
  const latest = new Map(current.map((source) => [source.ingredientId, source]));
  return [...new Set(draft.ingredients.map((line) => line.ingredientId).filter(Boolean))]
    .sort()
    .flatMap((ingredientId) => {
      const before = previous.get(ingredientId) ?? null,
        after = latest.get(ingredientId) ?? null;
      if ((!before && !after) || (before && after && sameSource(before, after))) return [];
      return [
        {
          ingredientId,
          before,
          after,
          quantityNeedsReview: !before || !after || before.unit !== after.unit,
        },
      ];
    });
}

/** Call only after the operator explicitly accepts the displayed source changes. */
export function acceptRecipeSourceReview(
  draft: RecipeDraft,
  reviewed: readonly RecipeIngredientSource[],
  current: readonly RecipeIngredientSource[],
): RecipeDraft {
  const reset = new Set(
    recipeDraftSourceChanges(draft, reviewed, current)
      .filter((change) => change.quantityNeedsReview)
      .map((change) => change.ingredientId),
  );
  return {
    ...draft,
    ingredients: draft.ingredients.map((line) => ({
      ...line,
      quantity: reset.has(line.ingredientId) ? "" : line.quantity,
    })),
  };
}

export function parseRecipeDetail(value: unknown, scope: RecipeScope): RecipeDetail {
  const parsed = recipeDetailSchema.safeParse(value);
  if (!parsed.success) throw invalidReply();
  const result = parsed.data;
  if (
    result.tenantId !== scope.tenantId ||
    result.locationId !== scope.locationId ||
    result.item.itemId !== scope.itemId
  )
    throw invalidReply();
  const sources = new Map(result.sources.map((source) => [source.ingredientId, source]));
  if (sources.size !== result.sources.length || (!result.recipe && result.snapshotCaptured))
    throw invalidReply();
  const seen = new Set<string>();
  for (const line of result.recipe?.ingredients ?? []) {
    const source = sources.get(line.ingredientId);
    if (!source || seen.has(line.ingredientId) || !sameSource(line, source)) throw invalidReply();
    seen.add(line.ingredientId);
  }
  return result;
}

export function recipeDraftFrom(detail: RecipeDetail): RecipeDraft {
  return {
    yieldUnits: detail.recipe?.yieldUnits ?? "1",
    prepMinutes: String(detail.recipe?.prepMinutes ?? 10),
    instructions: detail.recipe?.instructions ?? "",
    ingredients: (detail.recipe?.ingredients ?? []).map((line) => ({
      ingredientId: line.ingredientId,
      quantity: line.quantity,
      wastePercent: line.wastePercent,
    })),
  };
}

export function recipeDraftChanged(draft: RecipeDraft, detail: RecipeDetail): boolean {
  // PostgreSQL returns fixed-scale decimals. A retained "2.5" draft is the
  // same amount as a confirmed "2.500" record, including after a lost reply.
  const canonical = (value: RecipeDraft) => ({
    yieldUnits: recipeDecimal(value.yieldUnits, 3, 100_000, true),
    prepMinutes: /^\d{1,4}$/.test(value.prepMinutes.trim())
      ? Number(value.prepMinutes)
      : value.prepMinutes,
    instructions: value.instructions,
    ingredients: value.ingredients
      .map((line) => ({
        ingredientId: line.ingredientId,
        quantity: recipeDecimal(line.quantity, 3, 1_000_000, true),
        wastePercent: recipeDecimal(line.wastePercent, 2, 100, false),
      }))
      .sort((a, b) => a.ingredientId.localeCompare(b.ingredientId)),
  });
  try {
    return JSON.stringify(canonical(draft)) !== JSON.stringify(canonical(recipeDraftFrom(detail)));
  } catch {
    return true;
  }
}

export function buildRecipeSaveInput(
  scope: RecipeScope,
  value: RecipeDetail,
  draft: RecipeDraft,
  reviewedSources?: readonly RecipeIngredientSource[],
): RecipeSaveInput {
  const detail = parseRecipeDetail(value, scope);
  if (reviewedSources && recipeDraftSourceChanges(draft, reviewedSources, detail.sources).length)
    throw new Error(
      "Review and accept the changed ingredient sources before saving. Changed units require new quantities.",
    );
  const p_yield = recipeDecimal(draft.yieldUnits, 3, 100_000, true);
  if (!/^\d{1,4}$/.test(draft.prepMinutes.trim()) || Number(draft.prepMinutes) > 1440)
    throw new Error("Enter a whole preparation time from 0 to 1,440 minutes.");
  if (draft.instructions.length > 12_000)
    throw new Error("Keep kitchen instructions to 12,000 characters or fewer.");
  if (draft.ingredients.length > 60)
    throw new Error("A recipe can contain up to 60 distinct ingredients.");
  const sources = new Map(detail.sources.map((source) => [source.ingredientId, source]));
  const ids = new Set<string>();
  const p_ingredients = draft.ingredients.map((line) => {
    const source = sources.get(line.ingredientId);
    if (!source || !source.active)
      throw new Error(
        "Choose a current active ingredient for every line. Reload to check changed ingredient records.",
      );
    if (ids.has(line.ingredientId))
      throw new Error("Use one line per ingredient; combine its quantities before saving.");
    ids.add(line.ingredientId);
    return {
      ingredientId: line.ingredientId,
      quantity: recipeDecimal(line.quantity, 3, 1_000_000, true),
      wastePercent: recipeDecimal(line.wastePercent, 2, 100, false),
    };
  });
  for (const line of detail.recipe?.ingredients ?? []) ids.add(line.ingredientId);
  const expectedSources = [...ids]
    .sort()
    .map((id) => recipeIngredientSourceSchema.parse(sources.get(id)));
  return {
    p_tenant: scope.tenantId,
    p_location: scope.locationId,
    p_item: scope.itemId,
    p_expected_version: detail.recipe?.recipeVersion ?? 0,
    p_expected_basis: {
      itemName: detail.item.name,
      recipeUpdatedAt: detail.recipe?.updatedAt ?? null,
      ingredients: expectedSources,
    },
    p_yield,
    p_prep: Number(draft.prepMinutes),
    p_instructions: draft.instructions,
    p_ingredients,
  };
}

export function verifyRecipeSave(
  input: RecipeSaveInput,
  value: unknown,
  previousRecipeId: string | null,
): RecipeDetail {
  const detail = parseRecipeDetail(value, {
    tenantId: input.p_tenant,
    locationId: input.p_location,
    itemId: input.p_item,
  });
  const saved = detail.recipe;
  if (
    !saved ||
    !detail.snapshotCaptured ||
    saved.recipeVersion !== input.p_expected_version + 1 ||
    (previousRecipeId !== null && saved.recipeId !== previousRecipeId) ||
    detail.item.name !== input.p_expected_basis.itemName ||
    recipeDecimal(saved.yieldUnits, 3, 100_000, true) !== input.p_yield ||
    saved.prepMinutes !== input.p_prep ||
    saved.instructions !== input.p_instructions ||
    saved.ingredients.length !== input.p_ingredients.length
  )
    throw invalidReply();
  for (const requested of input.p_ingredients) {
    const line = saved.ingredients.find((entry) => entry.ingredientId === requested.ingredientId);
    const source = input.p_expected_basis.ingredients.find(
      (entry) => entry.ingredientId === requested.ingredientId,
    );
    if (
      !line ||
      !source ||
      !sameSource(line, source) ||
      recipeDecimal(line.quantity, 3, 1_000_000, true) !== requested.quantity ||
      recipeDecimal(line.wastePercent, 2, 100, false) !== requested.wastePercent
    )
      throw invalidReply();
  }
  return detail;
}

const legacySnapshot = z.strictObject({
  yieldUnits: yieldValue,
  prepMinutes: z.number().int().min(0).max(1440),
  instructions: z.string().max(12_000),
  ingredients: z
    .array(z.strictObject({ ingredientId: z.uuid(), quantity, wastePercent: waste }))
    .max(60),
});
const capturedSnapshot = currentSchema.extend({
  schemaVersion: z.literal(1),
  itemId: z.uuid(),
  itemName: z.string().min(1).max(200),
});
const historyEntry = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("captured"),
    recipeVersion: version,
    recordedAt: timestamp,
    snapshot: capturedSnapshot,
  }),
  z.strictObject({
    kind: z.literal("legacy_incomplete"),
    recipeVersion: version,
    recordedAt: timestamp,
    snapshot: legacySnapshot,
  }),
]);
export const recipeHistorySchema = z.strictObject({
  version: z.literal(1),
  tenantId: z.uuid(),
  locationId: z.uuid(),
  itemId: z.uuid(),
  recipeId: z.uuid().nullable(),
  entries: z.array(historyEntry).max(50),
  nextBeforeVersion: version.nullable(),
});
export type RecipeHistory = z.infer<typeof recipeHistorySchema>;
export type RecipeHistoryEntry = RecipeHistory["entries"][number];

export function parseRecipeHistory(
  value: unknown,
  scope: RecipeScope,
  expectedRecipeId: string | null,
): RecipeHistory {
  const parsed = recipeHistorySchema.safeParse(value);
  if (!parsed.success) throw invalidReply();
  const result = parsed.data;
  if (
    result.tenantId !== scope.tenantId ||
    result.locationId !== scope.locationId ||
    result.itemId !== scope.itemId ||
    result.recipeId !== expectedRecipeId ||
    (!result.recipeId && result.entries.length)
  )
    throw invalidReply();
  let last = Number.POSITIVE_INFINITY;
  for (const entry of result.entries) {
    if (entry.recipeVersion >= last) throw invalidReply();
    last = entry.recipeVersion;
    if (
      new Set(entry.snapshot.ingredients.map((line) => line.ingredientId)).size !==
      entry.snapshot.ingredients.length
    )
      throw invalidReply();
    if (
      entry.kind === "captured" &&
      (entry.snapshot.itemId !== scope.itemId ||
        entry.snapshot.recipeId !== expectedRecipeId ||
        entry.snapshot.recipeVersion !== entry.recipeVersion ||
        entry.snapshot.updatedAt !== entry.recordedAt)
    )
      throw invalidReply();
  }
  if (
    result.nextBeforeVersion !== null &&
    (result.entries.length === 0 || result.nextBeforeVersion !== last)
  )
    throw invalidReply();
  return result;
}

export async function readRecipeDetail(
  scope: RecipeScope,
  request: RecipeRequest,
): Promise<RecipeDetail> {
  return parseRecipeDetail(
    await request("mealdeck_ops_recipe_detail", {
      p_tenant: scope.tenantId,
      p_location: scope.locationId,
      p_item: scope.itemId,
    }),
    scope,
  );
}

export async function saveRecipeDraft(
  scope: RecipeScope,
  previous: RecipeDetail,
  draft: RecipeDraft,
  request: RecipeRequest,
  reviewedSources?: readonly RecipeIngredientSource[],
): Promise<RecipeDetail> {
  const input = buildRecipeSaveInput(scope, previous, draft, reviewedSources);
  return verifyRecipeSave(
    input,
    await request("mealdeck_ops_save_recipe_checked", input),
    previous.recipe?.recipeId ?? null,
  );
}

export async function readRecipeHistory(
  scope: RecipeScope,
  recipeId: string | null,
  before: number | null,
  request: RecipeRequest,
): Promise<RecipeHistory> {
  const page = parseRecipeHistory(
    await request("mealdeck_ops_recipe_history_checked", {
      p_tenant: scope.tenantId,
      p_location: scope.locationId,
      p_item: scope.itemId,
      p_before_version: before,
      p_limit: 20,
    }),
    scope,
    recipeId,
  );
  if (before !== null && page.entries.some((entry) => entry.recipeVersion >= before))
    throw invalidReply();
  return page;
}
