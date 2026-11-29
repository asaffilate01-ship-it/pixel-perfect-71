import { describe, expect, test } from "bun:test";
import {
  acceptRecipeSourceReview,
  buildRecipeSaveInput,
  parseRecipeDetail,
  parseRecipeHistory,
  readRecipeDetail,
  readRecipeHistory,
  recipeDecimal,
  recipeDraftChanged,
  recipeDraftFrom,
  recipeDraftSourceChanges,
  saveRecipeDraft,
  verifyRecipeSave,
  type RecipeDetail,
  type RecipeDraft,
  type RecipeHistory,
  type RecipeIngredientSource,
} from "../src/lib/mealdeck-recipe-edit";

const id = (n: number) => `24000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope = { tenantId: id(1), locationId: id(2), itemId: id(3) };
const at = "2026-11-29T12:00:00.123456+00:00";
const later = "2026-11-29T12:05:00.123456+00:00";
const source = (n: number): RecipeIngredientSource => ({
  ingredientId: id(n),
  name: n === 5 ? "Rice" : "Milk",
  unit: n === 5 ? "g" : "ml",
  allergens: n === 5 ? [] : ["milk"],
  active: true,
  updatedAt: at,
});
const fresh = (): RecipeDetail => ({
  version: 1,
  ...{ tenantId: scope.tenantId, locationId: scope.locationId },
  item: { itemId: scope.itemId, name: "Synthetic dish", brandName: "Synthetic brand" },
  recipe: null,
  snapshotCaptured: false,
  sources: [source(5), source(6)],
  sourceLimit: 1000,
  sourcesTruncated: false,
});
const existing = (): RecipeDetail => ({
  ...fresh(),
  recipe: {
    recipeId: id(4),
    recipeVersion: 2,
    yieldUnits: "2.000",
    prepMinutes: 10,
    instructions: "Saved method",
    updatedAt: at,
    ingredients: [{ ...source(5), quantity: "100.000", wastePercent: "2.00" }],
  },
  snapshotCaptured: true,
});
const proposed = (): RecipeDraft => ({
  yieldUnits: "2.5",
  prepMinutes: "15",
  instructions: "Reviewed method",
  ingredients: [{ ingredientId: id(6), quantity: "25.125", wastePercent: "1.25" }],
});
const successful = (before = existing(), draft = proposed()): RecipeDetail => ({
  ...before,
  snapshotCaptured: true,
  recipe: {
    recipeId: before.recipe?.recipeId ?? id(4),
    recipeVersion: (before.recipe?.recipeVersion ?? 0) + 1,
    yieldUnits: draft.yieldUnits === "2.5" ? "2.500" : draft.yieldUnits,
    prepMinutes: Number(draft.prepMinutes),
    instructions: draft.instructions,
    updatedAt: later,
    ingredients: draft.ingredients.map((line) => ({
      ...before.sources.find((row) => row.ingredientId === line.ingredientId)!,
      ...line,
    })),
  },
});

describe("protected recipe contracts", () => {
  test("reload holds the reviewed source and explicit acceptance clears only changed-unit quantities", () => {
    const before = fresh();
    const draft = {
      ...proposed(),
      ingredients: [
        { ingredientId: id(5), quantity: "100", wastePercent: "2" },
        ...proposed().ingredients,
      ],
    };
    const current = before.sources.map((entry) =>
      entry.ingredientId === id(6)
        ? { ...entry, unit: "g" as const, name: "Changed source", updatedAt: later }
        : entry,
    );
    const changes = recipeDraftSourceChanges(draft, before.sources, current);
    expect(changes).toHaveLength(1);
    expect(changes[0]!.before!.unit).toBe("ml");
    expect(changes[0]!.after!.unit).toBe("g");
    expect(changes[0]!.quantityNeedsReview).toBe(true);
    expect(draft.ingredients[1]!.quantity).toBe("25.125");
    expect(() =>
      buildRecipeSaveInput(scope, { ...before, sources: current }, draft, before.sources),
    ).toThrow(/changed ingredient sources/);
    const reviewed = acceptRecipeSourceReview(draft, before.sources, current);
    expect(reviewed.instructions).toBe(draft.instructions);
    expect(reviewed.yieldUnits).toBe(draft.yieldUnits);
    expect(reviewed.ingredients[0]).toEqual(draft.ingredients[0]);
    expect(reviewed.ingredients[1]).toEqual({ ...draft.ingredients[1]!, quantity: "" });
    expect(draft.ingredients[1]!.quantity).toBe("25.125");
    expect(() =>
      buildRecipeSaveInput(scope, { ...before, sources: current }, reviewed, current),
    ).toThrow();
    reviewed.ingredients[1]!.quantity = "12.5";
    expect(
      buildRecipeSaveInput(scope, { ...before, sources: current }, reviewed, current)
        .p_expected_basis.ingredients[1]!.unit,
    ).toBe("g");
  });

  test("metadata changes need review without converting amounts, and missing sources clear quantities", async () => {
    const before = fresh(),
      draft = proposed();
    const renamed = before.sources.map((entry) =>
      entry.ingredientId === id(6)
        ? { ...entry, name: "New label", allergens: ["milk", "soya"], updatedAt: later }
        : entry,
    );
    expect(recipeDraftSourceChanges(draft, before.sources, renamed)[0]!.quantityNeedsReview).toBe(
      false,
    );
    expect(acceptRecipeSourceReview(draft, before.sources, renamed).ingredients).toEqual(
      draft.ingredients,
    );
    expect(
      acceptRecipeSourceReview(draft, before.sources, [source(5)]).ingredients[0]!.quantity,
    ).toBe("");
    expect(
      recipeDraftSourceChanges(draft, before.sources, [
        { ...source(5), updatedAt: later },
        source(6),
      ]),
    ).toEqual([]);
    let calls = 0;
    await expect(
      saveRecipeDraft(
        scope,
        { ...before, sources: renamed },
        draft,
        async () => {
          calls++;
          return successful();
        },
        before.sources,
      ),
    ).rejects.toThrow(/changed ingredient sources/);
    expect(calls).toBe(0);
  });
  test("decimal amounts keep exact scale and reject exponent, rounding, invalid ranges and empty strings", () => {
    expect(recipeDecimal(" 002.500 ", 3, 100_000, true)).toBe("2.5");
    expect(recipeDecimal("0.001", 3, 1_000_000, true)).toBe("0.001");
    expect(recipeDecimal("1000000.000", 3, 1_000_000, true)).toBe("1000000");
    expect(recipeDecimal("0.00", 2, 100, false)).toBe("0");
    for (const value of [
      "",
      " ",
      "1e3",
      "NaN",
      "Infinity",
      "-1",
      "+1",
      "1.0001",
      "1000000.001",
      "0",
    ])
      expect(() => recipeDecimal(value, 3, 1_000_000, true)).toThrow();
    expect(() => recipeDecimal("100.01", 2, 100, false)).toThrow();
  });

  test("detail scope, source identity and current line metadata must agree", () => {
    expect(parseRecipeDetail(existing(), scope).recipe?.recipeVersion).toBe(2);
    for (const value of [
      true,
      null,
      {},
      { ...existing(), tenantId: id(99) },
      { ...existing(), locationId: id(99) },
      { ...existing(), item: { ...existing().item, itemId: id(99) } },
      { ...fresh(), snapshotCaptured: true },
      { ...existing(), sources: [source(5), source(5)] },
      { ...existing(), sources: [source(6)] },
      { ...existing(), sources: [{ ...source(5), name: "Different source" }, source(6)] },
      { ...existing(), extra: true },
    ])
      expect(() => parseRecipeDetail(value, scope)).toThrow(/could not be verified/);
  });

  test("new creation expects version zero and captures only reviewed proposed sources", () => {
    const before = fresh(),
      request = buildRecipeSaveInput(scope, before, proposed());
    expect(request.p_expected_version).toBe(0);
    expect(request.p_expected_basis.recipeUpdatedAt).toBeNull();
    expect(request.p_expected_basis.ingredients).toEqual([source(6)]);
    expect(request.p_yield).toBe("2.5");
    before.sources[1]!.name = "Later mutation";
    expect(request.p_expected_basis.ingredients[0]!.name).toBe("Milk");
    expect(verifyRecipeSave(request, successful(fresh()), null).recipe?.recipeVersion).toBe(1);
  });

  test("replacement compares the union of removed and newly chosen source metadata", () => {
    const request = buildRecipeSaveInput(scope, existing(), proposed());
    expect(request.p_expected_version).toBe(2);
    expect(request.p_expected_basis.recipeUpdatedAt).toBe(at);
    expect(request.p_expected_basis.ingredients).toEqual([source(5), source(6)]);
    expect(request.p_ingredients).toEqual([
      { ingredientId: id(6), quantity: "25.125", wastePercent: "1.25" },
    ]);
  });

  test("an archived current source can be removed but cannot enter the new version", () => {
    const before = existing();
    before.sources[0]!.active = false;
    before.recipe!.ingredients[0]!.active = false;
    const request = buildRecipeSaveInput(scope, before, proposed());
    expect(request.p_expected_basis.ingredients[0]!.active).toBe(false);
    expect(() => buildRecipeSaveInput(scope, before, recipeDraftFrom(before))).toThrow(
      /active ingredient/,
    );
  });

  test("duplicate or unreviewed ingredient lines and invalid draft values are rejected before RPC", () => {
    for (const draft of [
      { ...proposed(), prepMinutes: "2.5" },
      { ...proposed(), prepMinutes: "1441" },
      { ...proposed(), instructions: "x".repeat(12001) },
      { ...proposed(), ingredients: [{ ingredientId: id(99), quantity: "1", wastePercent: "0" }] },
      { ...proposed(), ingredients: [proposed().ingredients[0]!, proposed().ingredients[0]!] },
      { ...proposed(), ingredients: Array.from({ length: 61 }, () => proposed().ingredients[0]!) },
    ])
      expect(() => buildRecipeSaveInput(scope, existing(), draft)).toThrow();
  });

  test("draft creation is independent and differences are visible without changing the baseline", () => {
    const before = existing(),
      draft = recipeDraftFrom(before);
    expect(recipeDraftChanged(draft, before)).toBe(false);
    draft.yieldUnits = "2";
    draft.ingredients[0]!.quantity = "100";
    draft.ingredients[0]!.wastePercent = "2";
    expect(recipeDraftChanged(draft, before)).toBe(false);
    draft.ingredients[0]!.quantity = "200";
    draft.instructions = "Retained local draft";
    expect(recipeDraftChanged(draft, before)).toBe(true);
    expect(before.recipe!.ingredients[0]!.quantity).toBe("100.000");
    expect(before.recipe!.instructions).toBe("Saved method");
  });

  test("only exact scoped version and captured ingredient values confirm a save", () => {
    const before = existing(),
      request = buildRecipeSaveInput(scope, before, proposed()),
      good = successful();
    expect(verifyRecipeSave(request, good, id(4)).recipe?.recipeVersion).toBe(3);
    for (const value of [
      true,
      null,
      { ...good, snapshotCaptured: false },
      { ...good, tenantId: id(99) },
      { ...good, recipe: { ...good.recipe, recipeId: id(99) } },
      { ...good, recipe: { ...good.recipe, recipeVersion: 2 } },
      { ...good, recipe: { ...good.recipe, instructions: "Wrong method" } },
      { ...good, recipe: { ...good.recipe, yieldUnits: "9.000" } },
      { ...good, recipe: { ...good.recipe, ingredients: [] } },
      {
        ...good,
        recipe: {
          ...good.recipe,
          ingredients: [{ ...good.recipe!.ingredients[0], quantity: "40.000" }],
        },
      },
    ])
      expect(() => verifyRecipeSave(request, value, id(4))).toThrow();
    const changedSource = structuredClone(good);
    changedSource.sources[1]!.name = "Changed supplier ingredient";
    changedSource.recipe!.ingredients[0]!.name = "Changed supplier ingredient";
    expect(() => verifyRecipeSave(request, changedSource, id(4))).toThrow();
  });

  test("history distinguishes captured sources from incomplete legacy archives and verifies paging", () => {
    const current = successful().recipe!;
    const page: RecipeHistory = {
      version: 1,
      tenantId: scope.tenantId,
      locationId: scope.locationId,
      itemId: scope.itemId,
      recipeId: id(4),
      entries: [
        {
          kind: "captured",
          recipeVersion: 3,
          recordedAt: later,
          snapshot: {
            ...current,
            schemaVersion: 1,
            itemId: scope.itemId,
            itemName: "Name when saved",
          },
        },
        {
          kind: "legacy_incomplete",
          recipeVersion: 1,
          recordedAt: at,
          snapshot: {
            yieldUnits: "2",
            prepMinutes: 5,
            instructions: "Legacy",
            ingredients: [{ ingredientId: id(5), quantity: "100", wastePercent: "2" }],
          },
        },
      ],
      nextBeforeVersion: 1,
    };
    expect(parseRecipeHistory(page, scope, id(4)).entries[1]!.kind).toBe("legacy_incomplete");
    for (const value of [
      { ...page, nextBeforeVersion: 2 },
      { ...page, entries: [...page.entries].reverse() },
      { ...page, entries: [page.entries[0], page.entries[0]] },
      { ...page, recipeId: id(99) },
      {
        ...page,
        entries: [
          {
            ...page.entries[0],
            snapshot: { ...current, schemaVersion: 1, itemId: id(99), itemName: "Wrong item" },
          },
        ],
      },
      {
        ...page,
        entries: [
          {
            kind: "legacy_incomplete",
            recipeVersion: 1,
            recordedAt: at,
            snapshot: {
              yieldUnits: "2",
              prepMinutes: 5,
              instructions: "Legacy",
              ingredients: [
                {
                  ingredientId: id(5),
                  quantity: "100",
                  wastePercent: "2",
                  name: "Invented historical name",
                },
              ],
            },
          },
        ],
      },
    ])
      expect(() => parseRecipeHistory(value, scope, id(4))).toThrow();
  });

  test("read/save/history transports are scoped and never fall back to the legacy writer", async () => {
    const calls: string[] = [];
    const request = async (name: string, params: Record<string, unknown>) => {
      calls.push(name);
      expect(params.p_tenant).toBe(scope.tenantId);
      expect(params.p_location).toBe(scope.locationId);
      expect(params.p_item).toBe(scope.itemId);
      if (name === "mealdeck_ops_recipe_detail") return existing();
      if (name === "mealdeck_ops_save_recipe_checked") return successful();
      return { version: 1, ...scope, recipeId: id(4), entries: [], nextBeforeVersion: null };
    };
    await readRecipeDetail(scope, request);
    await saveRecipeDraft(scope, existing(), proposed(), request);
    await readRecipeHistory(scope, id(4), null, request);
    expect(calls).toEqual([
      "mealdeck_ops_recipe_detail",
      "mealdeck_ops_save_recipe_checked",
      "mealdeck_ops_recipe_history_checked",
    ]);
    const failed: string[] = [];
    await expect(
      saveRecipeDraft(scope, existing(), proposed(), async (name) => {
        failed.push(name);
        throw new Error("Database setup required");
      }),
    ).rejects.toThrow(/setup required/);
    expect(failed).toEqual(["mealdeck_ops_save_recipe_checked"]);
  });

  test("history responses must stay below the requested version cursor", async () => {
    const current = successful().recipe!;
    const response = {
      version: 1,
      ...scope,
      recipeId: id(4),
      entries: [
        {
          kind: "captured",
          recipeVersion: 3,
          recordedAt: later,
          snapshot: {
            ...current,
            schemaVersion: 1,
            itemId: scope.itemId,
            itemName: "Name when saved",
          },
        },
      ],
      nextBeforeVersion: null,
    };
    await expect(readRecipeHistory(scope, id(4), 3, async () => response)).rejects.toThrow(
      /could not be verified/,
    );
    expect(
      (await readRecipeHistory(scope, id(4), 4, async () => response)).entries[0]!.recipeVersion,
    ).toBe(3);
  });
});
