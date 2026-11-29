/** Disposable browser-only RPC ledger. No credentials or production connection. */
import {
  emptyFoodDocument,
  type OpsFoodInformation,
} from "../../../src/lib/mealdeck-food-information";
import type {
  FoodReviewHistoryEntry,
  FoodReviewSource,
} from "../../../src/lib/mealdeck-food-review-history";
import type {
  FoodReviewQueueFilters,
  FoodReviewQueuePage,
  FoodReviewQueueRow,
} from "../../../src/lib/mealdeck-food-review-queue";
import {
  syntheticCapture,
  syntheticHistoryPage,
  syntheticReviewContext,
  syntheticSource,
} from "./synthetic-sources";

export const fixtureId = (n: number) => "25000000-0000-4000-8000-" + String(n).padStart(12, "0");
export const scope = {
  tenantId: fixtureId(1),
  locationId: fixtureId(2),
  actorId: fixtureId(3),
  itemId: fixtureId(100),
};
type Product = {
  food: OpsFoodInformation;
  source: FoodReviewSource;
  history: FoodReviewHistoryEntry[];
  active: boolean;
  visible: boolean;
};
type Ledger = {
  products: Product[];
  foodWrites: number;
  menuWrites: number;
  contextReads: number;
  sourceRevision: number;
};
const key = "mealdeck-synthetic-food-review-ledger-v1";
const stamp = () => new Date().toISOString();
function initial(): Ledger {
  const products = Array.from({ length: 30 }, (_, index): Product => {
    const food: OpsFoodInformation = {
      itemId: fixtureId(100 + index),
      itemName:
        index === 0
          ? "Synthetic review bowl"
          : "Synthetic dish " + String(index + 1).padStart(2, "0"),
      revision: 0,
      basis: "a".repeat(32),
      status: "unreviewed",
      document: emptyFoodDocument(),
      reviewedAt: null,
      updatedAt: null,
    };
    const source = syntheticSource(food);
    const history: FoodReviewHistoryEntry[] = [];
    if (index === 0 || index === 1 || index === 2) {
      food.revision = 1;
      food.updatedAt = "2026-01-02T12:00:00Z";
      food.document = {
        serving: "One synthetic portion",
        ingredients: "Synthetic rice, milk and seasoning for browser checks",
        contains: ["milk"],
        mayContain: [],
        crossContact: "Synthetic shared preparation assessment",
        evidence: "PRIVATE-SYNTHETIC-FOOD-REFERENCE",
      };
      if (index < 2) {
        food.status = "reviewed";
        food.reviewedAt = food.updatedAt;
      }
      history.push(syntheticCapture(food, index === 1 ? null : source));
    }
    if (index === 0) {
      source.recipe = {
        recipeId: fixtureId(40),
        version: 1,
        updatedAt: "2026-01-02T12:00:00Z",
        yieldUnits: "2",
        prepMinutes: 10,
        instructions: "Synthetic recipe instructions for review",
      };
      source.ingredients = [
        {
          ingredientId: fixtureId(41),
          name: "Synthetic milk",
          unit: "ml",
          allergens: ["milk"],
          active: true,
          updatedAt: "2026-01-02T12:00:00Z",
          quantity: "25",
          wastePercent: "0",
          provenanceRevision: 1,
        },
      ];
      history[0] = syntheticCapture(food, null);
      food.revision = 2;
      history.push(syntheticCapture(food, source));
      food.status = "needs_review";
      food.basis = "b".repeat(32);
      source.ingredients[0]!.provenanceRevision = 2;
      source.ingredients[0]!.updatedAt = "2026-01-03T12:00:00Z";
    }
    return { food, source, history, active: index !== 29, visible: index !== 28 };
  });
  return { products, foodWrites: 0, menuWrites: 0, contextReads: 0, sourceRevision: 2 };
}
const ledger: Ledger = JSON.parse(sessionStorage.getItem(key) ?? "null") ?? initial();
const listeners = new Set<() => void>();
let revision = 0,
  lostReply = false,
  contextFailure = false,
  queueFailure = false,
  workspaceFailure = false,
  categoryFailure = false,
  modifierFailure = false,
  menuDetailsHidden = false,
  wrongQueueScope = false,
  holdNext = false;
let release: (() => void) | null = null;
const readOnly = new URL(window.location.href).searchParams.get("readonly") === "1";
function changed() {
  sessionStorage.setItem(key, JSON.stringify(ledger));
  revision++;
  for (const listener of listeners) listener();
}
export const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const snapshot = () => revision;
export const totals = () => ({
  writes: ledger.foodWrites,
  menuWrites: ledger.menuWrites,
  reads: ledger.contextReads,
  held: release !== null,
});
export const loseFoodReply = () => {
  lostReply = true;
};
export const failContextRead = () => {
  contextFailure = true;
};
export const failQueueRead = () => {
  queueFailure = true;
};
export const failWorkspaceRead = () => {
  workspaceFailure = true;
};
export const failCategoryRead = () => {
  categoryFailure = true;
};
export const failModifierRead = () => {
  modifierFailure = true;
};
export const hideMenuDetails = () => {
  menuDetailsHidden = true;
};
export const restoreMenuDetails = () => {
  menuDetailsHidden = false;
};
export const returnWrongQueueScope = () => {
  wrongQueueScope = true;
};
export const holdFoodSave = () => {
  holdNext = true;
};
export const releaseFoodSave = () => {
  const next = release;
  release = null;
  next?.();
  changed();
};
export function changeIngredientSource() {
  const product = ledger.products[0]!;
  ledger.sourceRevision++;
  product.food.basis = ledger.sourceRevision.toString(16).padStart(32, "0");
  product.food.status = product.food.reviewedAt ? "needs_review" : "unreviewed";
  product.source.ingredients[0]!.provenanceRevision++;
  product.source.ingredients[0]!.updatedAt = stamp();
  changed();
}
export function changeFoodElsewhere() {
  const product = ledger.products[0]!;
  product.food.revision++;
  product.food.updatedAt = stamp();
  product.food.status = "unreviewed";
  product.food.reviewedAt = null;
  product.food.document = {
    ...product.food.document,
    serving: "Another staff member's synthetic draft",
  };
  product.history.push(syntheticCapture(product.food, product.source));
  changed();
}
export class OpsRequestError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "OpsRequestError";
  }
}
const user = { id: scope.actorId, email: "review-fixture@example.invalid" };
const client = {
  auth: {
    getUser: async () => ({ data: { user }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    signOut: async () => ({ error: null }),
  },
};
export async function initializeMealDeckOpsClient() {
  return client;
}
export function getMealDeckOpsClient() {
  return client;
}
export function resetMealDeckOpsClient() {
  /* No real connection. */
}
export const opsRows = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

function queueRow(product: Product): FoodReviewQueueRow {
  const context = syntheticReviewContext(
    { ...scope, itemId: product.food.itemId },
    product.food,
    product.source,
    product.history,
  );
  const state =
    product.food.revision === 0
      ? "empty"
      : product.food.status === "reviewed"
        ? "reviewed"
        : product.food.status === "needs_review"
          ? "stale"
          : "draft";
  return {
    itemId: product.food.itemId,
    itemName: product.food.itemName,
    brandId: fixtureId(10),
    brandName: "Synthetic brand",
    categoryName: "Synthetic dishes",
    state,
    revision: product.food.revision,
    basis: product.food.basis,
    reviewedAt: product.food.reviewedAt,
    updatedAt: product.food.updatedAt,
    productActive: product.active,
    kitchenVisible: product.visible,
    hasKitchenRoute: true,
    comparison: {
      coverage: context.comparison.coverage,
      changed: context.comparison.changed,
      reasons: context.comparison.reasons,
    },
  };
}

export async function opsRpc<T>(name: string, p: Record<string, unknown> = {}): Promise<T> {
  await new Promise((resolve) => setTimeout(resolve, 35));
  if (name !== "mealdeck_ops_my_access" && p.p_tenant !== scope.tenantId)
    throw new OpsRequestError("forbidden", "Synthetic business mismatch");
  if (
    p.p_location !== undefined &&
    ![scope.locationId, fixtureId(9)].includes(String(p.p_location))
  )
    throw new OpsRequestError("forbidden", "Synthetic kitchen mismatch");
  let result: unknown;
  if (name === "mealdeck_ops_my_access")
    result = [
      {
        access_id: fixtureId(8),
        tenant_id: scope.tenantId,
        tenant_name: "Synthetic MealDeck business",
        location_id: null,
        role: "viewer",
        grant_permissions: readOnly ? [] : ["menu.write", "recipes.read"],
        deny_permissions: [],
      },
    ];
  else if (name === "mealdeck_ops_locations")
    result = [
      { location_id: scope.locationId, location_name: "Fixture kitchen" },
      { location_id: fixtureId(9), location_name: "Other fixture kitchen" },
    ];
  else if (name === "mealdeck_ops_menu_taxonomy")
    result = [
      {
        category_id: fixtureId(11),
        category_name: "Synthetic dishes",
        brand_id: fixtureId(10),
        brand_name: "Synthetic brand",
      },
    ];
  else if (name === "mealdeck_ops_menu_list") {
    if (workspaceFailure) {
      workspaceFailure = false;
      throw new OpsRequestError("unavailable", "Synthetic workspace refresh failed.");
    }
    // Deliberately omit later records: the review queue must use its own server pages.
    result = ledger.products.slice(0, 3).map((product) => ({
      item_id: product.food.itemId,
      brand_id: fixtureId(10),
      brand_name: "Synthetic brand",
      category_name: "Synthetic dishes",
      item_name: product.food.itemName,
      description: product.source.product.description,
      price_pence: 500,
      location_price_pence: 500,
      active: product.active,
      visible: product.visible,
      allergens: [],
    }));
  } else if (name === "mealdeck_ops_menu_categories") {
    if (categoryFailure) {
      categoryFailure = false;
      throw new OpsRequestError("unavailable", "Synthetic category read failed.");
    }
    result = menuDetailsHidden
      ? []
      : [
          {
            category_id: fixtureId(11),
            brand_id: fixtureId(10),
            brand_name: "Synthetic brand",
            category_name: "Synthetic dishes",
            active: true,
            affected_item_count: 30,
          },
        ];
  } else if (name === "mealdeck_ops_modifier_prices") {
    if (modifierFailure) {
      modifierFailure = false;
      throw new OpsRequestError("unavailable", "Synthetic add-on read failed.");
    }
    result = menuDetailsHidden
      ? []
      : [
          {
            option_id: fixtureId(12),
            group_id: fixtureId(13),
            group_name: "Synthetic extras",
            option_name: "Synthetic seasoning",
            price_delta_pence: 50,
            active: true,
            affected_item_count: 3,
          },
        ];
  } else if (name === "mealdeck_ops_recipe_list" || name === "mealdeck_ops_ingredient_list")
    result = [];
  else if (name === "mealdeck_ops_food_review_queue") {
    if (queueFailure) {
      queueFailure = false;
      throw new OpsRequestError("unavailable", "Synthetic queue read failed.");
    }
    const filters: FoodReviewQueueFilters = {
      state: p.p_state as FoodReviewQueueFilters["state"],
      search: String(p.p_search),
      brandId: p.p_brand as string | null,
    };
    const all = ledger.products.map(queueRow);
    const counts = { total: all.length, empty: 0, draft: 0, stale: 0, reviewed: 0 };
    for (const row of all) counts[row.state]++;
    const matches = all.filter(
      (row) =>
        (filters.state === "all" || row.state === filters.state) &&
        (!filters.brandId || row.brandId === filters.brandId) &&
        (row.itemName + " " + row.brandName + " " + row.categoryName)
          .toLowerCase()
          .includes(filters.search.toLowerCase()),
    );
    const cursor = p.p_cursor as FoodReviewQueuePage["cursor"];
    const limit = Number(p.p_limit),
      queryKey = "c".repeat(32);
    const remaining = matches.filter((row) => !cursor || row.itemId > cursor.afterId);
    const rows = remaining.slice(0, limit);
    result = {
      version: 1,
      tenantId: scope.tenantId,
      locationId: String(p.p_location),
      actorId: wrongQueueScope ? fixtureId(99) : scope.actorId,
      checkedAt: stamp(),
      filters,
      cursor,
      limit,
      queryKey,
      counts,
      matchingCount: matches.length,
      rows,
      nextCursor:
        remaining.length > rows.length ? { afterId: rows.at(-1)!.itemId, queryKey } : null,
      brandOptions: [{ brandId: fixtureId(10), brandName: "Synthetic brand" }],
      brandCount: 1,
      brandsTruncated: false,
    } satisfies FoodReviewQueuePage;
    wrongQueueScope = false;
  } else if (
    [
      "mealdeck_ops_food_review_context",
      "mealdeck_ops_food_information",
      "mealdeck_ops_food_review_history",
      "mealdeck_ops_save_food_information_checked",
    ].includes(name)
  ) {
    const product = ledger.products.find((entry) => entry.food.itemId === p.p_item);
    if (!product) throw new OpsRequestError("forbidden", "Synthetic product mismatch");
    const selectedScope = {
      ...scope,
      locationId: String(p.p_location),
      itemId: product.food.itemId,
    };
    if (name === "mealdeck_ops_food_review_context") {
      ledger.contextReads++;
      changed();
      if (contextFailure) {
        contextFailure = false;
        throw new OpsRequestError("unavailable", "Synthetic current sources could not be loaded.");
      }
      result = syntheticReviewContext(selectedScope, product.food, product.source, product.history);
    } else if (name === "mealdeck_ops_food_information") result = product.food;
    else if (name === "mealdeck_ops_food_review_history")
      result = syntheticHistoryPage(
        selectedScope,
        product.history,
        p.p_before_revision as number | null,
        Number(p.p_limit),
      );
    else {
      if (readOnly)
        throw new OpsRequestError("forbidden", "The synthetic role cannot save reviews.");
      ledger.foodWrites++;
      if (holdNext) {
        holdNext = false;
        await new Promise<void>((resolve) => {
          release = resolve;
          changed();
        });
      }
      if (
        p.p_expected_revision !== product.food.revision ||
        p.p_expected_basis !== product.food.basis
      )
        throw new OpsRequestError(
          "conflict",
          "The food information or its source changed. Reload the saved record and compare your draft.",
        );
      const reviewed = p.p_reviewed === true;
      if (reviewed && p.p_attested !== true)
        throw new OpsRequestError("invalid_transition", "A human review is required.");
      product.food = {
        ...product.food,
        revision: product.food.revision + 1,
        document: structuredClone(p.p_document) as OpsFoodInformation["document"],
        status: reviewed ? "reviewed" : "unreviewed",
        reviewedAt: reviewed ? stamp() : null,
        updatedAt: stamp(),
      };
      product.history.push(syntheticCapture(product.food, product.source));
      result = product.food;
      changed();
      if (lostReply) {
        lostReply = false;
        throw new OpsRequestError(
          "unavailable",
          "Synthetic reply lost after the food review was saved.",
        );
      }
    }
  } else if (name === "mealdeck_ops_update_menu_item_checked") {
    ledger.menuWrites++;
    changed();
    throw new OpsRequestError(
      "unavailable",
      "This fixture verifies draft protection without saving menu products.",
    );
  } else throw new Error("Unexpected synthetic RPC: " + name);
  return structuredClone(result) as T;
}
