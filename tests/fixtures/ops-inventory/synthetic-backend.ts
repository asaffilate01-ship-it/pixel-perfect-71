import type {
  IngredientDetail,
  IngredientDocument,
} from "../../../src/lib/mealdeck-ingredient-provenance";
import type {
  RecipeDetail,
  RecipeHistory,
  RecipeSaveInput,
} from "../../../src/lib/mealdeck-recipe-edit";
import type { StockMovementRow } from "../../../src/lib/mealdeck-stock-movement";

// Disposable browser state only. This fixture has no database connection,
// credentials, customer data, provider routes or real ingredient declarations.
export const fixtureId = (n: number) => "24000000-0000-4000-8000-" + String(n).padStart(12, "0");
export const scope = {
  tenantId: fixtureId(1),
  locationId: fixtureId(2),
  actorId: fixtureId(3),
  itemId: fixtureId(4),
  ingredientId: fixtureId(5),
};
const key = "mealdeck-synthetic-ops-inventory-ledger";
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const stamp = () => new Date().toISOString();
type Ledger = {
  ingredient: IngredientDetail;
  stock: StockMovementRow[];
  stockRequests: Record<string, StockMovementRow>;
  stockClosed: string[];
  stockWrites: number;
  stockChecks: number;
  ingredientReceipts: Record<string, IngredientDetail>;
  ingredientClosed: string[];
  ingredientWrites: number;
  ingredientChecks: number;
  recipe: RecipeDetail["recipe"];
  captures: RecipeHistory["entries"];
  recipeWrites: number;
};
const initial = (): Ledger => {
  const value: Ledger = {
    ingredient: {
      tenantId: scope.tenantId,
      locationId: scope.locationId,
      ingredientId: scope.ingredientId,
      revision: 0,
      snapshot: "a".repeat(32),
      ingredient: {
        name: "Synthetic flour",
        baseUnit: "g",
        allergens: ["wheat"],
        reorderThreshold: 250,
        active: true,
        updatedAt: stamp(),
      },
      source: {
        supplier: "Synthetic supplier",
        productCode: "FIXTURE-01",
        specification: "Disposable fixture specification",
        evidence: "Synthetic private evidence reference",
        checkedOn: "2026-01-02",
      },
      unitLocked: true,
      affectedRecipes: [
        {
          recipeId: fixtureId(6),
          itemId: scope.itemId,
          itemName: "Synthetic kitchen dish",
          version: 2,
          productActive: true,
          foodReviewState: "reviewed",
        },
      ],
      affectedRecipeCount: 1,
      affectedRecipeLimit: 100,
      affectedRecipeTruncated: false,
      history: [],
      historyCount: 0,
      historyLimit: 20,
      historyTruncated: false,
    },
    stock: [
      {
        movementId: fixtureId(7),
        ingredientId: scope.ingredientId,
        deltaThousandths: 200_000,
        reason: "opening",
        note: "Synthetic legacy record",
        recordedAt: "2026-01-02T12:00:00Z",
        snapshot: null,
      },
    ],
    stockRequests: {},
    stockClosed: [],
    stockWrites: 0,
    stockChecks: 0,
    ingredientReceipts: {},
    ingredientClosed: [],
    ingredientWrites: 0,
    ingredientChecks: 0,
    recipe: null,
    captures: [],
    recipeWrites: 0,
  };
  const ingredient = value.ingredient.ingredient;
  value.recipe = {
    recipeId: fixtureId(6),
    recipeVersion: 1,
    yieldUnits: "1",
    prepMinutes: 10,
    instructions: "Legacy synthetic method",
    updatedAt: stamp(),
    ingredients: [
      {
        ingredientId: scope.ingredientId,
        name: ingredient.name,
        unit: ingredient.baseUnit,
        allergens: ingredient.allergens,
        active: true,
        updatedAt: ingredient.updatedAt,
        quantity: "25",
        wastePercent: "0",
      },
    ],
  };
  return value;
};
const ledger: Ledger = JSON.parse(sessionStorage.getItem(key) ?? "null") ?? initial();
let cycle = 0,
  lostStock = false,
  unavailableStock = false,
  lostIngredient = false,
  lostRecipe = false;
const listeners = new Set<() => void>();
const changed = () => {
  sessionStorage.setItem(key, JSON.stringify(ledger));
  cycle++;
  for (const listener of listeners) listener();
};
export const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const snapshot = () => cycle;
export const totals = () => ({
  stock: Object.keys(ledger.stockRequests).length,
  stockWrites: ledger.stockWrites,
  stockChecks: ledger.stockChecks,
  ingredientWrites: ledger.ingredientWrites,
  ingredientChecks: ledger.ingredientChecks,
  recipeWrites: ledger.recipeWrites,
});
export const loseStockReply = () => {
  lostStock = true;
};
export const failStockSave = () => {
  unavailableStock = true;
};
export const loseIngredientReply = () => {
  lostIngredient = true;
};
export const loseRecipeReply = () => {
  lostRecipe = true;
};
function ingredientSource() {
  const i = ledger.ingredient.ingredient;
  return {
    ingredientId: scope.ingredientId,
    name: i.name,
    unit: i.baseUnit,
    allergens: i.allergens,
    active: i.active,
    updatedAt: i.updatedAt,
  };
}
function writeIngredient(
  document: IngredientDocument,
  note: string,
  origin: "checked_editor" | "database",
) {
  const record = ledger.ingredient;
  const before = { ingredient: copy(record.ingredient), source: copy(record.source) };
  const { source, ...ingredient } = document;
  record.revision++;
  record.snapshot = record.revision.toString(16).padStart(32, "0");
  record.ingredient = { ...ingredient, updatedAt: stamp() };
  record.source = copy(source);
  record.affectedRecipes = record.affectedRecipes.map((value) => ({
    ...value,
    foodReviewState: "needs_review",
  }));
  const action =
    before.ingredient.active !== ingredient.active
      ? ingredient.active
        ? "reactivated"
        : "archived"
      : "updated";
  record.history.unshift({
    revision: record.revision,
    action,
    origin,
    before,
    after: { ingredient: copy(record.ingredient), source: copy(record.source) },
    changeNote: note,
    recordedAt: stamp(),
  });
  record.historyCount++;
  record.history = record.history.slice(0, 20);
  record.historyTruncated = record.historyCount > 20;
  changed();
}
export function changeIngredientSource() {
  const { updatedAt: _updatedAt, ...ingredient } = ledger.ingredient.ingredient;
  writeIngredient(
    { ...ingredient, name: "Synthetic flour updated", source: ledger.ingredient.source },
    "Synthetic concurrent supplier change",
    "database",
  );
}
function recipeDetail(locationId = scope.locationId): RecipeDetail {
  const source = ingredientSource();
  const recipe = ledger.recipe
    ? {
        ...copy(ledger.recipe),
        ingredients: ledger.recipe.ingredients.map((line) => ({ ...line, ...source })),
      }
    : null;
  return {
    version: 1,
    tenantId: scope.tenantId,
    locationId,
    item: { itemId: scope.itemId, name: "Synthetic kitchen dish", brandName: "MealDeck fixture" },
    recipe,
    snapshotCaptured:
      !!recipe &&
      ledger.captures.some(
        (entry) => entry.kind === "captured" && entry.recipeVersion === recipe.recipeVersion,
      ),
    sources: [source],
    sourceLimit: 1000,
    sourcesTruncated: false,
  };
}
function saveRecipe(input: RecipeSaveInput) {
  if (
    ledger.recipe &&
    !ledger.captures.some((entry) => entry.recipeVersion === ledger.recipe!.recipeVersion)
  ) {
    const previous = ledger.recipe;
    ledger.captures.push({
      kind: "legacy_incomplete",
      recipeVersion: previous.recipeVersion,
      recordedAt: stamp(),
      snapshot: {
        yieldUnits: previous.yieldUnits,
        prepMinutes: previous.prepMinutes,
        instructions: previous.instructions,
        ingredients: previous.ingredients.map(({ ingredientId, quantity, wastePercent }) => ({
          ingredientId,
          quantity,
          wastePercent,
        })),
      },
    });
  }
  const source = ingredientSource();
  ledger.recipe = {
    recipeId: fixtureId(6),
    recipeVersion: input.p_expected_version + 1,
    yieldUnits: input.p_yield,
    prepMinutes: input.p_prep,
    instructions: input.p_instructions,
    updatedAt: stamp(),
    ingredients: input.p_ingredients.map((line) => ({ ...source, ...line })),
  };
  ledger.captures.unshift({
    kind: "captured",
    recipeVersion: ledger.recipe.recipeVersion,
    recordedAt: ledger.recipe.updatedAt,
    snapshot: {
      ...copy(ledger.recipe),
      schemaVersion: 1,
      itemId: scope.itemId,
      itemName: "Synthetic kitchen dish",
    },
  });
  changed();
}
export function changeRecipeElsewhere() {
  saveRecipe({
    p_tenant: scope.tenantId,
    p_location: scope.locationId,
    p_item: scope.itemId,
    p_expected_version: ledger.recipe?.recipeVersion ?? 0,
    p_expected_basis: {
      itemName: "Synthetic kitchen dish",
      recipeUpdatedAt: ledger.recipe?.updatedAt ?? null,
      ingredients: [ingredientSource()],
    },
    p_yield: "2",
    p_prep: 12,
    p_instructions: "Another editor saved this synthetic method.",
    p_ingredients: [{ ingredientId: scope.ingredientId, quantity: "25", wastePercent: "0" }],
  });
}
function stockResult(requestId: string) {
  const movement = ledger.stockRequests[requestId] ?? null;
  return {
    version: 1,
    tenantId: scope.tenantId,
    locationId: scope.locationId,
    actorId: scope.actorId,
    requestId,
    state: movement
      ? "recorded"
      : ledger.stockClosed.includes(requestId)
        ? "closed"
        : "not_recorded",
    movement,
  };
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
const user = { id: scope.actorId, email: "fixture-staff@example.invalid" };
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
  /* Synthetic auth has no connection. */
}
export const opsRows = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

export async function opsRpc<T>(name: string, p: Record<string, unknown> = {}): Promise<T> {
  // Allow React to render its actual refresh/loading states before responding.
  await new Promise((resolve) => setTimeout(resolve, 35));
  let result: unknown;
  if (name === "mealdeck_ops_my_access")
    result = [
      {
        access_id: fixtureId(9),
        tenant_id: scope.tenantId,
        tenant_name: "Synthetic MealDeck business",
        location_id: null,
        role: "viewer",
        grant_permissions: ["recipes.read", "recipes.write", "inventory.read", "inventory.write"],
        deny_permissions: ["menu.read"],
      },
    ];
  else if (name === "mealdeck_ops_locations")
    result = [
      { location_id: scope.locationId, location_name: "Fixture kitchen" },
      { location_id: fixtureId(8), location_name: "Other fixture kitchen" },
    ];
  else if (name === "mealdeck_ops_menu_list")
    result = [
      {
        item_id: scope.itemId,
        brand_id: fixtureId(10),
        brand_name: "MealDeck fixture",
        category_name: "Synthetic",
        item_name: "Synthetic kitchen dish",
        description: "Synthetic dish for browser checks",
        price_pence: 500,
        active: true,
        visible: true,
        location_price_pence: 500,
        allergens: [],
      },
    ];
  else if (name === "mealdeck_ops_recipe_list")
    result = ledger.recipe
      ? [
          {
            recipe_id: fixtureId(6),
            menu_item_id: scope.itemId,
            item_name: "Synthetic kitchen dish",
            brand_name: "MealDeck fixture",
            version: ledger.recipe.recipeVersion,
            yield_units: Number(ledger.recipe.yieldUnits),
            prep_minutes: ledger.recipe.prepMinutes,
            instructions: ledger.recipe.instructions,
            ingredients: ledger.recipe.ingredients.map((line) => ({
              ...line,
              quantity: Number(line.quantity),
              wastePercent: Number(line.wastePercent),
            })),
            updated_at: ledger.recipe.updatedAt,
          },
        ]
      : [];
  else if (name === "mealdeck_ops_ingredient_list")
    result = [
      {
        ingredient_id: scope.ingredientId,
        name: ledger.ingredient.ingredient.name,
        base_unit: ledger.ingredient.ingredient.baseUnit,
        allergens: ledger.ingredient.ingredient.allergens,
        reorder_threshold: ledger.ingredient.ingredient.reorderThreshold,
        active: ledger.ingredient.ingredient.active,
      },
    ];
  else if (name === "mealdeck_ops_stock_levels")
    result = [
      {
        ingredient_id: scope.ingredientId,
        name: ledger.ingredient.ingredient.name,
        base_unit: ledger.ingredient.ingredient.baseUnit,
        quantity: ledger.stock.reduce((sum, row) => sum + row.deltaThousandths, 0) / 1000,
        reorder_threshold: ledger.ingredient.ingredient.reorderThreshold,
      },
    ];
  else if (name === "mealdeck_ops_stock_movement_list") {
    const source = ingredientSource();
    const { allergens: _allergens, ...ingredient } = source;
    result = {
      version: 1,
      tenantId: scope.tenantId,
      locationId: p["p_location"],
      generatedAt: stamp(),
      locationActive: true,
      ingredient,
      count: ledger.stock.length,
      limit: 100,
      truncated: ledger.stock.length > 100,
      rows: ledger.stock.slice(0, 100),
    };
  } else if (name === "mealdeck_ops_record_stock_v2") {
    ledger.stockWrites++;
    changed();
    if (unavailableStock) {
      unavailableStock = false;
      throw new Error("Synthetic connection failed before stock was saved.");
    }
    const requestId = String(p["p_request"]);
    if (!ledger.stockRequests[requestId]) {
      if (ledger.stockClosed.includes(requestId))
        throw new OpsRequestError("conflict", "This synthetic request is closed.");
      const i = ledger.ingredient.ingredient,
        expected = p["p_expected"] as { name: string; unit: string; updatedAt: string };
      if (
        expected.name !== i.name ||
        expected.unit !== i.baseUnit ||
        expected.updatedAt !== i.updatedAt
      )
        throw new OpsRequestError(
          "conflict",
          "The ingredient source changed. Check or close the saved request.",
        );
      const movement: StockMovementRow = {
        movementId: crypto.randomUUID(),
        ingredientId: scope.ingredientId,
        deltaThousandths: Number(p["p_delta_thousandths"]),
        reason: p["p_reason"] as StockMovementRow["reason"],
        note: String(p["p_note"]),
        recordedAt: stamp(),
        snapshot: { name: i.name, unit: i.baseUnit, updatedAt: i.updatedAt },
      };
      ledger.stockRequests[requestId] = movement;
      ledger.stock.unshift(movement);
      changed();
    }
    if (lostStock) {
      lostStock = false;
      throw new Error("Synthetic reply lost after stock was saved. Check the saved request.");
    }
    result = stockResult(requestId);
  } else if (name === "mealdeck_ops_stock_request_status") {
    ledger.stockChecks++;
    const requestId = String(p["p_request"]);
    if (p["p_close"] && !ledger.stockRequests[requestId]) ledger.stockClosed.push(requestId);
    changed();
    result = stockResult(requestId);
  } else if (name === "mealdeck_ops_ingredient_detail")
    result = { ...copy(ledger.ingredient), locationId: p["p_location"] };
  else if (name === "mealdeck_ops_save_ingredient_provenance") {
    ledger.ingredientWrites++;
    changed();
    const requestId = String(p["p_request"]);
    if (!ledger.ingredientReceipts[requestId]) {
      if (
        ledger.ingredientClosed.includes(requestId) ||
        p["p_expected_revision"] !== ledger.ingredient.revision ||
        p["p_expected_snapshot"] !== ledger.ingredient.snapshot
      )
        throw new OpsRequestError(
          "conflict",
          "This ingredient changed. Check the request and reload the saved record.",
        );
      writeIngredient(
        p["p_document"] as IngredientDocument,
        String(p["p_change_note"]),
        "checked_editor",
      );
      ledger.ingredientReceipts[requestId] = copy(ledger.ingredient);
      changed();
    }
    if (lostIngredient) {
      lostIngredient = false;
      throw new Error("Synthetic ingredient reply lost. Check the saved request.");
    }
    result = ledger.ingredientReceipts[requestId];
  } else if (name === "mealdeck_ops_ingredient_request") {
    ledger.ingredientChecks++;
    const requestId = String(p["p_request"]);
    if (p["p_close"] && !ledger.ingredientReceipts[requestId])
      ledger.ingredientClosed.push(requestId);
    changed();
    result = ledger.ingredientReceipts[requestId]
      ? { state: "recorded", requestId, record: ledger.ingredientReceipts[requestId] }
      : { state: ledger.ingredientClosed.includes(requestId) ? "closed" : "open", requestId };
  } else if (name === "mealdeck_ops_recipe_detail") result = recipeDetail(String(p["p_location"]));
  else if (name === "mealdeck_ops_save_recipe_checked") {
    ledger.recipeWrites++;
    changed();
    const input = p as RecipeSaveInput;
    const basis = input.p_expected_basis;
    if (
      input.p_expected_version !== (ledger.recipe?.recipeVersion ?? 0) ||
      basis.recipeUpdatedAt !== (ledger.recipe?.updatedAt ?? null) ||
      basis.ingredients.some(
        (source) => JSON.stringify(source) !== JSON.stringify(ingredientSource()),
      )
    )
      throw new OpsRequestError(
        "conflict",
        "The recipe or ingredient source changed on another screen.",
      );
    saveRecipe(input);
    if (lostRecipe) {
      lostRecipe = false;
      throw new Error("Synthetic recipe reply lost. Reload the saved recipe.");
    }
    result = recipeDetail(String(p["p_location"]));
  } else if (name === "mealdeck_ops_recipe_history_checked")
    result = {
      version: 1,
      tenantId: scope.tenantId,
      locationId: p["p_location"],
      itemId: scope.itemId,
      recipeId: ledger.recipe?.recipeId ?? null,
      entries: ledger.captures,
      nextBeforeVersion: null,
    };
  else throw new Error("Synthetic fixture has no implementation for " + name);
  return copy(result) as T;
}
