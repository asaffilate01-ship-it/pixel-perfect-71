import { describe, expect, test } from "bun:test";
import {
  foodReviewContextSchema,
  foodReviewHistoryPageSchema,
  readFoodReviewContext,
  readFoodReviewHistory,
  type FoodReviewContext,
  type FoodReviewHistoryEntry,
  type FoodReviewSource,
} from "../src/lib/mealdeck-food-review-history";
import type { FoodInformationRequest } from "../src/lib/mealdeck-ops-food-information";

const id = (value: number) => "10000000-0000-4000-8000-" + String(value).padStart(12, "0");
const scope = { tenantId: id(1), locationId: id(2), itemId: id(3) };
const date = "2026-11-29T12:00:00Z";
const document = {
  serving: "Synthetic portion",
  ingredients: "Synthetic ingredients",
  contains: [],
  mayContain: [],
  crossContact: "Synthetic assessed preparation",
  evidence: "PRIVATE declaration evidence fixture",
};
const source: FoodReviewSource = {
  version: 1,
  product: {
    itemId: scope.itemId,
    name: "Synthetic dish",
    description: null,
    allergens: [],
    dietary: {},
    productVersion: 0,
  },
  recipe: {
    recipeId: id(4),
    version: 1,
    updatedAt: date,
    yieldUnits: "1.000",
    prepMinutes: 10,
    instructions: "Synthetic recipe method",
  },
  ingredients: [
    {
      ingredientId: id(5),
      name: "Synthetic source",
      unit: "g",
      allergens: ["synthetic wheat label"],
      active: true,
      updatedAt: date,
      quantity: "100.000",
      wastePercent: "0.00",
      provenanceRevision: 1,
    },
  ],
};
const context: FoodReviewContext = {
  version: 1,
  tenantId: scope.tenantId,
  locationId: scope.locationId,
  record: {
    itemId: scope.itemId,
    itemName: source.product.name,
    revision: 3,
    basis: "a".repeat(32),
    status: "reviewed",
    document,
    reviewedAt: date,
    updatedAt: date,
  },
  currentSource: source,
  reviewedSource: { revision: 3, coverage: "captured", source },
  comparison: { coverage: "captured", changed: false, reasons: [], changedIngredientIds: [] },
};
const entry: FoodReviewHistoryEntry = {
  revision: 3,
  origin: "captured",
  basis: "a".repeat(32),
  document,
  reviewed: true,
  attested: true,
  reviewedAt: date,
  recordedAt: date,
  source,
};
const page = {
  version: 1,
  tenantId: scope.tenantId,
  locationId: scope.locationId,
  itemId: scope.itemId,
  entries: [entry, { ...entry, revision: 2 }],
  historyCount: 3,
  historyLimit: 2,
  historyTruncated: true,
  nextBeforeRevision: 2,
};
const rpc = (work: (name: string, params: Record<string, unknown>) => unknown) =>
  (async (name: string, params: Record<string, unknown> = {}) =>
    work(name, params)) as FoodInformationRequest;

describe("food-review context and private source boundary", () => {
  test("read binds the exact tenant, kitchen and product with compatible saved record", async () => {
    expect(
      await readFoodReviewContext(
        scope,
        rpc((name, params) => {
          expect(name).toBe("mealdeck_ops_food_review_context");
          expect(params).toEqual({
            p_tenant: scope.tenantId,
            p_location: scope.locationId,
            p_item: scope.itemId,
          });
          return context;
        }),
      ),
    ).toEqual(context);
    for (const bad of [
      { ...context, tenantId: id(91) },
      { ...context, locationId: id(92) },
      { ...context, record: { ...context.record, itemId: id(93) } },
      { ...context, currentSource: { ...source, product: { ...source.product, itemId: id(94) } } },
    ])
      await expect(
        readFoodReviewContext(
          scope,
          rpc(() => bad),
        ),
      ).rejects.toThrow("verified");
  });

  test("unrecorded, legacy unknown and captured sources never silently substitute for one another", () => {
    const empty = {
      ...context,
      record: {
        ...context.record,
        revision: 0,
        status: "unreviewed",
        reviewedAt: null,
        updatedAt: null,
      },
      currentSource: { ...source, recipe: null, ingredients: [] },
      reviewedSource: { revision: null, coverage: "none", source: null },
      comparison: { coverage: "none", changed: false, reasons: [], changedIngredientIds: [] },
    };
    expect(foodReviewContextSchema.safeParse(empty).success).toBe(true);
    const legacy = {
      ...context,
      reviewedSource: { revision: 3, coverage: "legacy", source: null },
      comparison: { coverage: "legacy", changed: false, reasons: [], changedIngredientIds: [] },
    };
    expect(foodReviewContextSchema.safeParse(legacy).success).toBe(true);
    expect(
      foodReviewContextSchema.safeParse({
        ...legacy,
        reviewedSource: { ...legacy.reviewedSource, source },
      }).success,
    ).toBe(false);
    expect(
      foodReviewContextSchema.safeParse({
        ...empty,
        comparison: { ...empty.comparison, changed: true, reasons: ["ingredient_details"] },
      }).success,
    ).toBe(false);
    expect(
      foodReviewContextSchema.safeParse({
        ...context,
        reviewedSource: { revision: 4, coverage: "captured", source },
      }).success,
    ).toBe(false);
  });

  test("a later draft retains the historical review and exact future comparison categories", () => {
    const draft = {
      ...context,
      record: { ...context.record, revision: 4, status: "unreviewed", reviewedAt: null },
      comparison: {
        coverage: "captured",
        changed: true,
        reasons: ["ingredient_source"],
        changedIngredientIds: [id(5)],
      },
    };
    expect(foodReviewContextSchema.safeParse(draft).success).toBe(true);
    const stale = {
      ...draft,
      record: { ...draft.record, status: "needs_review", reviewedAt: date },
    };
    expect(foodReviewContextSchema.safeParse(stale).success).toBe(true);
    expect(
      foodReviewContextSchema.safeParse({ ...context, comparison: draft.comparison }).success,
    ).toBe(false);
    expect(
      foodReviewContextSchema.safeParse({
        ...draft,
        comparison: { ...draft.comparison, reasons: ["supplier_declared_safe"] },
      }).success,
    ).toBe(false);
    expect(
      foodReviewContextSchema.safeParse({
        ...draft,
        comparison: { ...draft.comparison, reasons: ["ingredient_source", "ingredient_source"] },
      }).success,
    ).toBe(false);
    expect(
      foodReviewContextSchema.safeParse({
        ...draft,
        comparison: { ...draft.comparison, changedIngredientIds: [id(5), id(5)] },
      }).success,
    ).toBe(false);
  });

  test("source schemas exclude supplier/evidence/cost metadata and reject broken or duplicate ingredients", () => {
    for (const key of ["supplier", "productCode", "specification", "evidence", "costPence"])
      expect(
        foodReviewContextSchema.safeParse({
          ...context,
          currentSource: {
            ...source,
            ingredients: [{ ...source.ingredients[0], [key]: "PRIVATE" }],
          },
        }).success,
      ).toBe(false);
    for (const currentSource of [
      { ...source, ingredients: [...source.ingredients, ...source.ingredients] },
      { ...source, recipe: null },
      { ...source, ingredients: [{ ...source.ingredients[0], quantity: "-1" }] },
      {
        ...source,
        ingredients: [
          { ...source.ingredients[0], provenanceRevision: Number.MAX_SAFE_INTEGER + 1 },
        ],
      },
      { ...source, ingredients: [null] },
    ])
      expect(foodReviewContextSchema.safeParse({ ...context, currentSource }).success).toBe(false);
    expect(foodReviewContextSchema.parse(context).record.document.evidence).toBe(document.evidence);
  });

  test("changed ingredient IDs must identify a captured/current source and approved snapshots remain complete", () => {
    expect(
      foodReviewContextSchema.safeParse({
        ...context,
        record: { ...context.record, status: "needs_review" },
        comparison: {
          coverage: "captured",
          changed: true,
          reasons: ["ingredient_details"],
          changedIngredientIds: [id(99)],
        },
      }).success,
    ).toBe(false);
    for (const field of ["ingredients", "crossContact", "evidence"])
      expect(
        foodReviewContextSchema.safeParse({
          ...context,
          record: { ...context.record, document: { ...document, [field]: "" } },
        }).success,
      ).toBe(false);
    expect(
      foodReviewHistoryPageSchema.safeParse({
        ...page,
        entries: [{ ...entry, document: { ...document, ingredients: "" } }, page.entries[1]],
      }).success,
    ).toBe(false);
  });

  test("legacy changed causes stay unknown; unchanged unknown is not called captured", () => {
    const legacy = {
      ...context,
      record: { ...context.record, status: "needs_review" },
      reviewedSource: { revision: 3, coverage: "legacy", source: null },
      comparison: {
        coverage: "legacy",
        changed: true,
        reasons: ["legacy_source_unknown"],
        changedIngredientIds: [],
      },
    };
    expect(foodReviewContextSchema.safeParse(legacy).success).toBe(true);
    expect(
      foodReviewContextSchema.safeParse({
        ...legacy,
        comparison: { ...legacy.comparison, reasons: ["ingredient_details"] },
      }).success,
    ).toBe(false);
    expect(
      foodReviewContextSchema.safeParse({
        ...legacy,
        comparison: { ...legacy.comparison, changedIngredientIds: [id(5)] },
      }).success,
    ).toBe(false);
  });
});

describe("immutable food-review history transport", () => {
  test("history binds scopes and exact requested cursor/limit without replacing saved documents", async () => {
    const result = await readFoodReviewHistory(
      scope,
      { beforeRevision: 4, limit: 2 },
      rpc((name, params) => {
        expect(name).toBe("mealdeck_ops_food_review_history");
        expect(params).toEqual({
          p_tenant: scope.tenantId,
          p_location: scope.locationId,
          p_item: scope.itemId,
          p_before_revision: 4,
          p_limit: 2,
        });
        return page;
      }),
    );
    expect(result.entries[0].document.evidence).toBe(document.evidence);
    for (const bad of [
      { ...page, tenantId: id(90) },
      { ...page, locationId: id(90) },
      { ...page, itemId: id(90) },
      { ...page, entries: [{ ...entry, revision: 4 }, page.entries[1]] },
      { ...page, historyLimit: 20 },
    ])
      await expect(
        readFoodReviewHistory(
          scope,
          { beforeRevision: 4, limit: 2 },
          rpc(() => bad),
        ),
      ).rejects.toThrow("verified");
    await expect(
      readFoodReviewHistory(
        scope,
        { limit: 2 },
        rpc(() => ({ ...page, entries: [], historyTruncated: false, nextBeforeRevision: null })),
      ),
    ).rejects.toThrow("verified");
  });

  test("invalid pages and fabricated historical attestations fail closed", () => {
    for (const bad of [
      { ...page, entries: [entry, entry] },
      { ...page, entries: [page.entries[1], entry] },
      { ...page, nextBeforeRevision: 3 },
      { ...page, historyCount: 1 },
      { ...page, historyTruncated: false },
      {
        ...page,
        entries: [
          { ...entry, source: { ...source, product: { ...source.product, itemId: id(99) } } },
          page.entries[1],
        ],
      },
      { ...page, entries: [{ ...entry, origin: "legacy_baseline" }, page.entries[1]] },
      { ...page, entries: [{ ...entry, attested: false }, page.entries[1]] },
    ])
      expect(foodReviewHistoryPageSchema.safeParse(bad).success).toBe(false);
    const legacy = {
      ...page,
      entries: [{ ...entry, origin: "legacy_baseline", attested: null, source: null }],
      historyLimit: 20,
      historyTruncated: false,
      nextBeforeRevision: null,
    };
    expect(foodReviewHistoryPageSchema.safeParse(legacy).success).toBe(true);
  });

  test("malformed cursor/limit/scope rejects before issuing an RPC; failures are never a verified empty history", async () => {
    let calls = 0;
    const request = rpc(() => {
      calls++;
      return page;
    });
    for (const options of [
      { beforeRevision: 0 },
      { beforeRevision: -1 },
      { beforeRevision: Number.MAX_SAFE_INTEGER + 1 },
      { limit: 0 },
      { limit: 51 },
      { limit: 1.2 },
    ])
      await expect(readFoodReviewHistory(scope, options, request)).rejects.toThrow();
    await expect(
      readFoodReviewContext({ ...scope, itemId: "not-a-uuid" }, request),
    ).rejects.toThrow();
    expect(calls).toBe(0);
    await expect(
      readFoodReviewHistory(
        scope,
        {},
        rpc(() => {
          throw new Error("network outcome unavailable");
        }),
      ),
    ).rejects.toThrow("unavailable");
    await expect(
      readFoodReviewHistory(
        scope,
        {},
        rpc(() => null),
      ),
    ).rejects.toThrow("verified");
  });
});
