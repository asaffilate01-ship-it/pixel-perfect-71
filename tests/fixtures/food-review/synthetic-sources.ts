/** Synthetic server responses for browser QA, never production food evidence. */
import type { OpsFoodInformation } from "../../../src/lib/mealdeck-food-information";
import type {
  FoodReviewContext,
  FoodReviewHistoryEntry,
  FoodReviewHistoryPage,
  FoodReviewSource,
} from "../../../src/lib/mealdeck-food-review-history";

type Scope = { tenantId: string; locationId: string; itemId: string };

export function syntheticSource(record: OpsFoodInformation, productVersion = 0): FoodReviewSource {
  return {
    version: 1,
    product: {
      itemId: record.itemId,
      name: record.itemName,
      description: "Disposable food-review browser fixture",
      allergens: [],
      dietary: [],
      productVersion,
    },
    recipe: null,
    ingredients: [],
  };
}

export function syntheticCapture(
  record: OpsFoodInformation,
  source: FoodReviewSource | null,
): FoodReviewHistoryEntry {
  return {
    revision: record.revision,
    origin: source ? "captured" : "legacy_baseline",
    basis: record.basis,
    document: structuredClone(record.document),
    reviewed: record.reviewedAt !== null,
    attested: source ? record.reviewedAt !== null : null,
    reviewedAt: record.reviewedAt,
    recordedAt: record.updatedAt || "2026-01-02T12:00:00Z",
    source: structuredClone(source),
  };
}

export function syntheticReviewContext(
  scope: Scope,
  record: OpsFoodInformation,
  currentSource: FoodReviewSource,
  history: FoodReviewHistoryEntry[],
): FoodReviewContext {
  const reviewed = [...history].reverse().find((entry) => entry.reviewed);
  const coverage = !reviewed ? "none" : reviewed.source ? "captured" : "legacy";
  const changed = !!reviewed && reviewed.basis !== record.basis;
  const reasons: FoodReviewContext["comparison"]["reasons"] = [];
  const ingredientIds: string[] = [];
  if (changed && !reviewed?.source) reasons.push("legacy_source_unknown");
  else if (changed && reviewed?.source) {
    if (JSON.stringify(reviewed.source.product) !== JSON.stringify(currentSource.product))
      reasons.push("product_details");
    if (JSON.stringify(reviewed.source.recipe) !== JSON.stringify(currentSource.recipe))
      reasons.push("recipe_details");
    for (const source of currentSource.ingredients) {
      const before = reviewed.source.ingredients.find(
        (entry) => entry.ingredientId === source.ingredientId,
      );
      if (JSON.stringify(before) !== JSON.stringify(source)) {
        ingredientIds.push(source.ingredientId);
        const reason =
          before?.provenanceRevision !== source.provenanceRevision
            ? "ingredient_source"
            : "ingredient_details";
        if (!reasons.includes(reason)) reasons.push(reason);
      }
    }
    if (reasons.length === 0) reasons.push("recipe_details");
  }
  return structuredClone({
    version: 1,
    tenantId: scope.tenantId,
    locationId: scope.locationId,
    record,
    currentSource,
    reviewedSource: {
      revision: reviewed?.revision ?? null,
      coverage,
      source: reviewed?.source ?? null,
    },
    comparison: { coverage, changed, reasons, changedIngredientIds: ingredientIds.sort() },
  });
}

export function syntheticHistoryPage(
  scope: Scope,
  history: FoodReviewHistoryEntry[],
  beforeRevision: number | null,
  limit: number,
): FoodReviewHistoryPage {
  const remaining = [...history]
    .reverse()
    .filter((entry) => beforeRevision === null || entry.revision < beforeRevision);
  const entries = remaining.slice(0, limit);
  const more = remaining.length > entries.length;
  return structuredClone({
    version: 1,
    tenantId: scope.tenantId,
    locationId: scope.locationId,
    itemId: scope.itemId,
    entries,
    historyCount: history.length,
    historyLimit: limit,
    historyTruncated: more,
    nextBeforeRevision: more ? entries.at(-1)!.revision : null,
  });
}
