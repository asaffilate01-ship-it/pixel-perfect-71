import { z } from "zod";
import { opsRpc } from "./mealdeck-ops-browser";
import { FOOD_REVIEW_CHANGE_REASONS } from "./mealdeck-food-review-history";

export const FOOD_REVIEW_QUEUE_STATES = ["empty", "draft", "stale", "reviewed"] as const;
export const FOOD_REVIEW_REASONS = FOOD_REVIEW_CHANGE_REASONS;
export type FoodReviewQueueState = (typeof FOOD_REVIEW_QUEUE_STATES)[number];
export type FoodReviewReason = (typeof FOOD_REVIEW_REASONS)[number];
const uuid = z.uuid().refine((value) => value === value.toLowerCase());
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const token = z.string().regex(/^[a-f0-9]{32}$/);
const timestamp = z.string().datetime({ offset: true });
const plainText = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value));
const scopeSchema = z.object({ tenantId: uuid, locationId: uuid, actorId: uuid }).strict();
export type FoodReviewQueueScope = z.infer<typeof scopeSchema>;
export const foodReviewQueueFiltersSchema = z
  .object({
    state: z.enum(["all", ...FOOD_REVIEW_QUEUE_STATES]),
    search: plainText(100),
    brandId: uuid.nullable(),
  })
  .strict();
export type FoodReviewQueueFilters = z.infer<typeof foodReviewQueueFiltersSchema>;
export const foodReviewQueueCursorSchema = z.object({ afterId: uuid, queryKey: token }).strict();
export type FoodReviewQueueCursor = z.infer<typeof foodReviewQueueCursorSchema>;
export const foodReviewQueueComparisonSchema = z
  .object({
    coverage: z.enum(["captured", "legacy", "none"]),
    changed: z.boolean(),
    reasons: z.array(z.enum(FOOD_REVIEW_REASONS)).max(FOOD_REVIEW_REASONS.length),
  })
  .strict()
  .refine((value) => new Set(value.reasons).size === value.reasons.length)
  .refine((value) => value.changed === value.reasons.length > 0)
  .refine((value) => value.coverage !== "none" || !value.changed)
  .refine(
    (value) => !value.reasons.includes("legacy_source_unknown") || value.coverage === "legacy",
  )
  .refine(
    (value) =>
      value.coverage !== "legacy" ||
      !value.changed ||
      (value.reasons.length === 1 && value.reasons[0] === "legacy_source_unknown"),
  );
export const foodReviewQueueRowSchema = z
  .object({
    itemId: uuid,
    itemName: plainText(280).min(1),
    brandId: uuid.nullable(),
    brandName: plainText(500).nullable(),
    categoryName: plainText(500).nullable(),
    state: z.enum(FOOD_REVIEW_QUEUE_STATES),
    revision: count,
    basis: token,
    reviewedAt: timestamp.nullable(),
    updatedAt: timestamp.nullable(),
    productActive: z.boolean(),
    kitchenVisible: z.boolean(),
    hasKitchenRoute: z.boolean(),
    comparison: foodReviewQueueComparisonSchema,
  })
  .strict()
  .superRefine((value, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: "custom", message });
    if (value.state === "empty") {
      if (
        value.revision !== 0 ||
        value.reviewedAt !== null ||
        value.updatedAt !== null ||
        value.comparison.coverage !== "none"
      )
        fail("An empty review cannot claim a saved revision or source capture.");
    } else if (value.revision === 0 || value.updatedAt === null)
      fail("Saved reviews require their revision and update time.");
    if ((value.state === "reviewed" || value.state === "stale") !== (value.reviewedAt !== null))
      fail("A reviewed or stale declaration requires its actual review time.");
    if (value.state === "reviewed" && value.comparison.changed)
      fail("Changed sources cannot be currently reviewed.");
    if (value.state === "stale" && !value.comparison.changed)
      fail("A stale declaration requires a source change.");
  });
export type FoodReviewQueueRow = z.infer<typeof foodReviewQueueRowSchema>;
export const foodReviewQueuePageSchema = z
  .object({
    version: z.literal(1),
    tenantId: uuid,
    locationId: uuid,
    actorId: uuid,
    checkedAt: timestamp,
    filters: foodReviewQueueFiltersSchema,
    cursor: foodReviewQueueCursorSchema.nullable(),
    limit: z.number().int().min(1).max(50),
    queryKey: token,
    counts: z
      .object({ total: count, empty: count, draft: count, stale: count, reviewed: count })
      .strict(),
    matchingCount: count,
    rows: z.array(foodReviewQueueRowSchema).max(50),
    nextCursor: foodReviewQueueCursorSchema.nullable(),
    brandOptions: z.array(z.object({ brandId: uuid, brandName: plainText(500) }).strict()).max(100),
    brandCount: count,
    brandsTruncated: z.boolean(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: "custom", message });
    if (
      FOOD_REVIEW_QUEUE_STATES.reduce((sum, state) => sum + value.counts[state], 0) !==
      value.counts.total
    )
      fail("Review counts must cover the current scope exactly.");
    if (
      value.matchingCount > value.counts.total ||
      value.rows.length > value.limit ||
      value.rows.length > value.matchingCount
    )
      fail("The page exceeds its current count or requested limit.");
    if (
      FOOD_REVIEW_QUEUE_STATES.some(
        (state) => value.rows.filter((row) => row.state === state).length > value.counts[state],
      ) ||
      (value.filters.state !== "all" && value.matchingCount > value.counts[value.filters.state])
    )
      fail("The page exceeds the current count for a review state.");
    if (
      !value.filters.search &&
      value.filters.brandId === null &&
      value.matchingCount !==
        (value.filters.state === "all" ? value.counts.total : value.counts[value.filters.state])
    )
      fail("Unfiltered totals must agree with the matching count.");
    if (
      value.cursor === null &&
      (value.rows.length !== Math.min(value.matchingCount, value.limit) ||
        (value.nextCursor !== null) !== value.matchingCount > value.limit)
    )
      fail("The first page must disclose all matches or its next page.");
    if (
      value.filters.state !== "all" &&
      value.rows.some((row) => row.state !== value.filters.state)
    )
      fail("The page includes a different review state.");
    if (value.filters.brandId && value.rows.some((row) => row.brandId !== value.filters.brandId))
      fail("The page includes a different brand.");
    if (
      new Set(value.rows.map((row) => row.itemId)).size !== value.rows.length ||
      value.rows.some((row, index) => index > 0 && row.itemId <= value.rows[index - 1]!.itemId)
    )
      fail("Review pages must use unique ascending product IDs.");
    if (
      value.cursor &&
      (value.cursor.queryKey !== value.queryKey ||
        value.rows.some((row) => row.itemId <= value.cursor!.afterId))
    )
      fail("The page does not follow its scoped cursor.");
    if (
      value.nextCursor &&
      (value.nextCursor.queryKey !== value.queryKey ||
        value.matchingCount <= value.rows.length ||
        value.rows.length !== value.limit ||
        value.nextCursor.afterId !== value.rows.at(-1)?.itemId)
    )
      fail("The next cursor must follow the last complete page row.");
    if (
      value.brandOptions.length !== Math.min(value.brandCount, 100) ||
      value.brandsTruncated !== value.brandCount > 100 ||
      new Set(value.brandOptions.map((brand) => brand.brandId)).size !== value.brandOptions.length
    )
      fail("The brand options must disclose their bounded coverage.");
  });
export type FoodReviewQueuePage = z.infer<typeof foodReviewQueuePageSchema>;

const unavailable = () =>
  new Error("The food-review queue could not be verified. Reload this kitchen before continuing.");
export function parseFoodReviewQueuePage(
  value: unknown,
  scope: FoodReviewQueueScope,
  filters: FoodReviewQueueFilters,
  cursor: FoodReviewQueueCursor | null = null,
  limit = 25,
  now = Date.now(),
): FoodReviewQueuePage {
  const expectedScope = scopeSchema.safeParse(scope);
  const expectedFilters = foodReviewQueueFiltersSchema.safeParse(filters);
  const expectedCursor = foodReviewQueueCursorSchema.nullable().safeParse(cursor);
  const parsed = foodReviewQueuePageSchema.safeParse(value);
  if (
    !expectedScope.success ||
    !expectedFilters.success ||
    !expectedCursor.success ||
    !parsed.success ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50 ||
    !Number.isFinite(now)
  )
    throw unavailable();
  const page = parsed.data;
  if (
    page.tenantId !== scope.tenantId ||
    page.locationId !== scope.locationId ||
    page.actorId !== scope.actorId ||
    page.filters.state !== filters.state ||
    page.filters.search !== filters.search ||
    page.filters.brandId !== filters.brandId ||
    page.limit !== limit ||
    page.cursor?.afterId !== cursor?.afterId ||
    page.cursor?.queryKey !== cursor?.queryKey ||
    (page.cursor === null) !== (cursor === null)
  )
    throw unavailable();
  const checked = Date.parse(page.checkedAt);
  if (checked < now - 5 * 60_000 || checked > now + 30_000) throw unavailable();
  return page;
}

/** This is a current read, not a frozen queue snapshot. Later UUID pages can
 * reflect intervening saves or visibility changes; refresh starts at the top. */
export async function readFoodReviewQueue(
  scope: FoodReviewQueueScope,
  filters: FoodReviewQueueFilters,
  cursor: FoodReviewQueueCursor | null = null,
  limit = 25,
  request: typeof opsRpc = opsRpc,
): Promise<FoodReviewQueuePage> {
  if (
    !scopeSchema.safeParse(scope).success ||
    !foodReviewQueueFiltersSchema.safeParse(filters).success ||
    !foodReviewQueueCursorSchema.nullable().safeParse(cursor).success ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50
  )
    throw new Error("Check the food-review filters and page size before loading.");
  return parseFoodReviewQueuePage(
    await request<unknown>("mealdeck_ops_food_review_queue", {
      p_tenant: scope.tenantId,
      p_location: scope.locationId,
      p_state: filters.state,
      p_search: filters.search,
      p_brand: filters.brandId,
      p_cursor: cursor,
      p_limit: limit,
    }),
    scope,
    filters,
    cursor,
    limit,
  );
}
