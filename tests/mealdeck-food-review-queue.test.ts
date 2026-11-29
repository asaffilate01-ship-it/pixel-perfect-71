import { describe, expect, test } from "bun:test";
import {
  foodReviewQueueRowSchema,
  parseFoodReviewQueuePage,
  readFoodReviewQueue,
  type FoodReviewQueueCursor,
  type FoodReviewQueueFilters,
  type FoodReviewQueuePage,
  type FoodReviewQueueRow,
} from "../src/lib/mealdeck-food-review-queue";
import type { opsRpc } from "../src/lib/mealdeck-ops-browser";

const id = (n: number) => `28000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const now = Date.parse("2026-11-29T22:00:00Z");
const time = new Date(now).toISOString();
const scope = { tenantId: id(1), locationId: id(2), actorId: id(3) };
const filters: FoodReviewQueueFilters = { state: "all", search: "", brandId: null };
const queryKey = "c".repeat(32);
const row = (n = 5): FoodReviewQueueRow => ({
  itemId: id(n),
  itemName: "Synthetic dish",
  brandId: id(4),
  brandName: "Synthetic brand",
  categoryName: "Synthetic category",
  state: "stale",
  revision: 2,
  basis: "a".repeat(32),
  reviewedAt: time,
  updatedAt: time,
  productActive: true,
  kitchenVisible: false,
  hasKitchenRoute: true,
  comparison: { coverage: "captured", changed: true, reasons: ["ingredient_source"] },
});
const page = (): FoodReviewQueuePage => ({
  version: 1,
  ...scope,
  checkedAt: time,
  filters,
  cursor: null,
  limit: 25,
  queryKey,
  counts: { total: 1, empty: 0, draft: 0, stale: 1, reviewed: 0 },
  matchingCount: 1,
  rows: [row()],
  nextCursor: null,
  brandOptions: [{ brandId: id(4), brandName: "Synthetic brand" }],
  brandCount: 1,
  brandsTruncated: false,
});
const parse = (
  value: unknown,
  expected = filters,
  cursor: FoodReviewQueueCursor | null = null,
  limit = 25,
) => parseFoodReviewQueuePage(value, scope, expected, cursor, limit, now);
const rpc =
  (callback: (name: string, params: Record<string, unknown>) => unknown): typeof opsRpc =>
  async <T>(name: string, params: Record<string, unknown> = {}) =>
    callback(name, params) as T;

describe("current scoped food-review queue", () => {
  test("accepts exact current counts, private-free reasons and separate kitchen settings", () => {
    const result = parse(page());
    expect(result.rows[0]!.state).toBe("stale");
    expect(result.rows[0]!.comparison.reasons).toEqual(["ingredient_source"]);
    expect(result.rows[0]!.kitchenVisible).toBe(false);
    expect(result.counts.total).toBe(1);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).not.toHaveProperty("document");
    expect(result.rows[0]).not.toHaveProperty("evidence");
    expect(result.rows[0]).not.toHaveProperty("published");
  });

  test("keeps never recorded, private draft, stale legacy and current reviewed states distinct", () => {
    const source = row();
    for (const value of [
      {
        ...source,
        state: "empty",
        revision: 0,
        reviewedAt: null,
        updatedAt: null,
        comparison: { coverage: "none", changed: false, reasons: [] },
      },
      { ...source, state: "draft", reviewedAt: null },
      {
        ...source,
        state: "stale",
        comparison: { coverage: "legacy", changed: true, reasons: ["legacy_source_unknown"] },
      },
      {
        ...source,
        state: "reviewed",
        comparison: { coverage: "captured", changed: false, reasons: [] },
      },
      {
        ...source,
        state: "reviewed",
        comparison: { coverage: "legacy", changed: false, reasons: [] },
      },
    ])
      expect(foodReviewQueueRowSchema.safeParse(value).success).toBe(true);
    for (const value of [
      { ...source, state: "empty" },
      { ...source, state: "draft" },
      { ...source, state: "reviewed" },
      { ...source, state: "stale", reviewedAt: null },
      {
        ...source,
        state: "stale",
        comparison: { coverage: "captured", changed: false, reasons: [] },
      },
      {
        ...source,
        comparison: { coverage: "captured", changed: true, reasons: ["legacy_source_unknown"] },
      },
      { ...source, comparison: { coverage: "none", changed: true, reasons: ["recipe_details"] } },
      {
        ...source,
        comparison: {
          coverage: "captured",
          changed: true,
          reasons: ["recipe_details", "recipe_details"],
        },
      },
      {
        ...source,
        comparison: { coverage: "captured", changed: true, reasons: ["guessed_allergy"] },
      },
    ])
      expect(foodReviewQueueRowSchema.safeParse(value).success).toBe(false);
  });

  test("rejects wrong scope/filter/limit and stale or malformed reads", () => {
    const value = page();
    for (const invalid of [
      { ...value, tenantId: id(91) },
      { ...value, locationId: id(91) },
      { ...value, actorId: id(91) },
      { ...value, filters: { ...filters, state: "stale" } },
      { ...value, filters: { ...filters, search: "changed" } },
      { ...value, filters: { ...filters, brandId: id(91) } },
      { ...value, limit: 24 },
      { ...value, checkedAt: "yesterday" },
      { ...value, checkedAt: new Date(now - 300001).toISOString() },
      { ...value, checkedAt: new Date(now + 30001).toISOString() },
      { ...value, unexpected: "private" },
      { ...value, rows: [{ ...row(), document: { evidence: "PRIVATE supplier" } }] },
      {
        ...value,
        rows: [{ ...row(), comparison: { ...row().comparison, changedIngredientIds: [id(90)] } }],
      },
    ])
      expect(() => parse(invalid)).toThrow("could not be verified");
  });

  test("refuses malformed counts, brand coverage, duplicate rows and backwards cursor pages", () => {
    const value = page();
    for (const invalid of [
      { ...value, counts: { ...value.counts, total: 3 } },
      { ...value, counts: { ...value.counts, reviewed: -1 } },
      { ...value, matchingCount: 5 },
      { ...value, matchingCount: 0 },
      { ...value, rows: [row(), row()] },
      { ...value, rows: [row(9), row(5)] },
      { ...value, brandCount: 0 },
      { ...value, brandsTruncated: true },
      { ...value, brandOptions: [...value.brandOptions, ...value.brandOptions], brandCount: 2 },
      { ...value, nextCursor: { afterId: row().itemId, queryKey } },
      { ...value, cursor: { afterId: id(5), queryKey } },
    ])
      expect(() => parse(invalid)).toThrow();
    const selected: FoodReviewQueueFilters = { ...filters, state: "reviewed" };
    expect(() => parse({ ...value, filters: selected }, selected)).toThrow();
    const branded: FoodReviewQueueFilters = { ...filters, brandId: id(90) };
    expect(() => parse({ ...value, filters: branded }, branded)).toThrow();
  });

  test("accepts live count changes between ordered pages without promising a snapshot", () => {
    const first = {
      ...page(),
      counts: { total: 4, empty: 1, draft: 1, stale: 1, reviewed: 1 },
      matchingCount: 4,
      limit: 1,
      nextCursor: { afterId: id(5), queryKey },
    };
    expect(parse(first, filters, null, 1).nextCursor).toEqual(first.nextCursor);
    const second = {
      ...page(),
      limit: 1,
      cursor: first.nextCursor,
      rows: [row(6)],
      counts: { total: 5, empty: 2, draft: 1, stale: 1, reviewed: 1 },
      matchingCount: 5,
    };
    expect(parse(second, filters, first.nextCursor, 1).counts.total).toBe(5);
    expect(() => parse({ ...second, rows: [row(4)] }, filters, first.nextCursor, 1)).toThrow();
    expect(() =>
      parse({ ...second, queryKey: "d".repeat(32) }, filters, first.nextCursor, 1),
    ).toThrow();
    expect(() =>
      parse({ ...second, nextCursor: { afterId: id(8), queryKey } }, filters, first.nextCursor, 1),
    ).toThrow();
    expect(
      parse({ ...second, rows: [], nextCursor: null }, filters, first.nextCursor, 1).rows,
    ).toEqual([]);
  });

  test("dispatches exact filters/cursor and never widens after unavailable or rejected RPCs", async () => {
    const selected: FoodReviewQueueFilters = { state: "stale", search: "100%_", brandId: id(4) };
    const cursor = { afterId: id(4), queryKey };
    let calls = 0;
    const result = await readFoodReviewQueue(
      scope,
      selected,
      cursor,
      1,
      rpc((name, params) => {
        calls++;
        expect(name).toBe("mealdeck_ops_food_review_queue");
        expect(params).toEqual({
          p_tenant: scope.tenantId,
          p_location: scope.locationId,
          p_state: "stale",
          p_search: "100%_",
          p_brand: id(4),
          p_cursor: cursor,
          p_limit: 1,
        });
        return {
          ...page(),
          checkedAt: new Date().toISOString(),
          filters: selected,
          cursor,
          limit: 1,
        };
      }),
    );
    expect(result.filters.search).toBe("100%_");
    expect(calls).toBe(1);
    for (const bad of [
      { ...filters, state: "unknown" },
      { ...filters, search: "\u202ehidden" },
      { ...filters, search: "x".repeat(101) },
    ])
      await expect(
        readFoodReviewQueue(
          scope,
          bad as FoodReviewQueueFilters,
          null,
          25,
          rpc(() => {
            throw new Error("must not call");
          }),
        ),
      ).rejects.toThrow("filters");
    for (const error of ["PGRST202", "forbidden", "network unavailable"])
      await expect(
        readFoodReviewQueue(
          scope,
          filters,
          null,
          25,
          rpc(() => {
            calls++;
            throw new Error(error);
          }),
        ),
      ).rejects.toThrow(error);
    expect(calls).toBe(4);
  });
});
