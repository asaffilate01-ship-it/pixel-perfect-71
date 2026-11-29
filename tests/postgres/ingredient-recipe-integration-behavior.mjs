import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { asActor, createDatabase, id } from "./harness.mjs";
import { setupStripeCheckoutFixture } from "./stripe-checkout-fixture.mjs";
import { buildPublicMenuSql } from "../../deploy/mealdeck/public-menu.mjs";
import { buildPublicMenuReadSql } from "../../deploy/mealdeck/public-menu-read.mjs";

// Install the complete phase together against the independent schema. These
// synthetic fixtures never connect to a provider or nonlocal native database.
const db = await createDatabase(process.argv.includes("--native"), { uuid_ossp });
let checks = 0;
const check = async (label, action) => {
  await action();
  console.log(`PASS ingredient/recipe integration ${++checks}: ${label}`);
};
const scalar = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
try {
  await db.exec('create schema extensions; create extension "uuid-ossp" with schema extensions');
  const f = await setupStripeCheckoutFixture(db);
  await db.exec(
    "create table auth.mfa_factors(id uuid primary key default gen_random_uuid(),user_id uuid not null,status text not null)",
  );
  await db.exec(buildPublicMenuSql());
  await db.exec(buildPublicMenuReadSql());
  for (const name of [
    "product_food_information",
    "ingredient_provenance",
    "stock_movement_recovery",
    "recipe_edit_guard",
  ]) {
    await db.exec(
      await readFile(
        new URL(`../../deploy/mealdeck/operations/20261129_${name}.sql`, import.meta.url),
        "utf8",
      ),
    );
  }
  const api = (name, args) =>
    asActor(db, f.owner, () =>
      scalar(`select public.${name}(${args.map((_, i) => "$" + (i + 1)).join(",")})`, args),
    );
  const itemId = await scalar("select id from public.menu_items where tenant_id=$1 and sku=$2", [
    f.tenantId,
    f.ace.id,
  ]);
  const orderCount = await scalar("select count(*)::int from public.orders");
  const ingredientDocument = {
    name: "Synthetic reviewed flour",
    baseUnit: "g",
    allergens: ["wheat"],
    reorderThreshold: 100,
    active: true,
    source: {
      supplier: "Synthetic supplier",
      productCode: "SYN-001",
      specification: "Synthetic label A",
      evidence: "PRIVATE synthetic evidence A",
      checkedOn: "2026-01-01",
    },
  };
  const foodDocument = {
    serving: "Synthetic fixture portion",
    ingredients: "Synthetic flour fixture",
    contains: ["gluten_cereals"],
    mayContain: [],
    crossContact: "Synthetic preparation assessment supplied for disposable verification.",
    evidence: "PRIVATE synthetic product assessment",
  };
  const saveIngredient = (prior, document, request, acknowledge = false) =>
    api("mealdeck_ops_save_ingredient_provenance", [
      f.tenantId,
      f.locationId,
      request,
      prior?.ingredientId ?? null,
      prior?.revision ?? 0,
      prior?.snapshot ?? null,
      JSON.stringify(document),
      "Synthetic integration review",
      acknowledge,
    ]);
  const readRecipe = () => api("mealdeck_ops_recipe_detail", [f.tenantId, f.locationId, itemId]);
  const readFood = () => api("mealdeck_ops_food_information", [f.tenantId, f.locationId, itemId]);
  const recipeArguments = (record, lines) => {
    const ids = new Set([
      ...(record.recipe?.ingredients ?? []).map((line) => line.ingredientId),
      ...lines.map((line) => line.ingredientId),
    ]);
    return [
      f.tenantId,
      f.locationId,
      itemId,
      record.recipe?.recipeVersion ?? 0,
      JSON.stringify({
        itemName: record.item.name,
        recipeUpdatedAt: record.recipe?.updatedAt ?? null,
        ingredients: record.sources
          .filter((source) => ids.has(source.ingredientId))
          .sort((a, b) => a.ingredientId.localeCompare(b.ingredientId)),
      }),
      "1",
      10,
      "Synthetic integrated production method",
      JSON.stringify(lines),
    ];
  };
  const sourceFor = (record) => ({
    name: record.ingredient.name,
    unit: record.ingredient.baseUnit,
    updatedAt: record.ingredient.updatedAt,
  });
  const stockArguments = (record, request) => [
    f.tenantId,
    f.locationId,
    request,
    record.ingredientId,
    "125",
    "purchase",
    "Synthetic reference",
    JSON.stringify(sourceFor(record)),
  ];
  let ingredient, recipe, captured, recordedStock;

  await check(
    "checked ingredient creation and recipe capture use the same authoritative source",
    async () => {
      ingredient = await saveIngredient(null, ingredientDocument, id(85001));
      assert.equal(ingredient.revision, 1);
      recipe = await api(
        "mealdeck_ops_save_recipe_checked",
        recipeArguments(await readRecipe(), [
          { ingredientId: ingredient.ingredientId, quantity: "100.125", wastePercent: "2.25" },
        ]),
      );
      assert.equal(recipe.recipe.recipeVersion, 1);
      assert.equal(recipe.recipe.ingredients[0].updatedAt, ingredient.ingredient.updatedAt);
      captured = await scalar(
        "select snapshot from mealdeck_private.recipe_version_snapshots where recipe_id=$1 and recipe_version=1",
        [recipe.recipe.recipeId],
      );
      assert.equal(captured.ingredients[0].name, ingredientDocument.name);
    },
  );

  await check(
    "supplier-evidence changes invalidate reviewed food and stale recipe/stock writes",
    async () => {
      const before = await readFood();
      const reviewed = await api("mealdeck_ops_save_food_information", [
        f.tenantId,
        f.locationId,
        itemId,
        before.revision,
        before.basis,
        JSON.stringify(foodDocument),
        true,
        true,
      ]);
      assert.equal(reviewed.status, "reviewed");
      ingredient = await api("mealdeck_ops_ingredient_detail", [
        f.tenantId,
        f.locationId,
        ingredient.ingredientId,
      ]);
      const oldIngredient = ingredient;
      ingredient = await saveIngredient(
        ingredient,
        {
          ...ingredientDocument,
          source: { ...ingredientDocument.source, evidence: "PRIVATE synthetic evidence B" },
        },
        id(85002),
      );
      assert.equal(ingredient.revision, 2);
      assert.equal(ingredient.affectedRecipes[0].foodReviewState, "needs_review");
      assert.equal((await readFood()).status, "needs_review");
      assert.notEqual(ingredient.ingredient.updatedAt, oldIngredient.ingredient.updatedAt);
      await assert.rejects(
        () => api("mealdeck_ops_record_stock_v2", stockArguments(oldIngredient, id(85003))),
        /ingredient_changed/,
      );
      await assert.rejects(
        () =>
          api(
            "mealdeck_ops_save_recipe_checked",
            recipeArguments(recipe, [
              { ingredientId: ingredient.ingredientId, quantity: "101", wastePercent: "0" },
            ]),
          ),
        /recipe_edit_conflict/,
      );
      const publicMenu = await asActor(
        db,
        null,
        () => scalar("select public.mealdeck_public_menu_with_food_information()"),
        "anon",
      );
      assert.equal(JSON.stringify(publicMenu).includes("PRIVATE"), false);
      assert.equal(
        publicMenu.items.find((item) => item.sku === f.ace.id).foodInformation.status,
        "unreviewed",
      );
    },
  );

  await check(
    "new stock and recipe versions capture fresh sources without rewriting history",
    async () => {
      recordedStock = await api(
        "mealdeck_ops_record_stock_v2",
        stockArguments(ingredient, id(85004)),
      );
      assert.equal(recordedStock.state, "recorded");
      assert.equal(recordedStock.movement.deltaThousandths, 125);
      recipe = await api(
        "mealdeck_ops_save_recipe_checked",
        recipeArguments(await readRecipe(), [
          { ingredientId: ingredient.ingredientId, quantity: "101.125", wastePercent: "0" },
        ]),
      );
      assert.equal(recipe.recipe.recipeVersion, 2);
      assert.equal(recipe.recipe.ingredients[0].updatedAt, ingredient.ingredient.updatedAt);
      assert.deepEqual(
        await scalar(
          "select snapshot from mealdeck_private.recipe_version_snapshots where recipe_id=$1 and recipe_version=1",
          [recipe.recipe.recipeId],
        ),
        captured,
      );
      assert.deepEqual(
        await api("mealdeck_ops_record_stock_v2", stockArguments(ingredient, id(85004))),
        recordedStock,
      );
    },
  );

  await check(
    "archive needs impact review and preserves recovery, products and old captures",
    async () => {
      ingredient = await api("mealdeck_ops_ingredient_detail", [
        f.tenantId,
        f.locationId,
        ingredient.ingredientId,
      ]);
      const archiveDocument = { ...ingredientDocument, source: ingredient.source, active: false };
      await assert.rejects(
        () => saveIngredient(ingredient, archiveDocument, id(85005)),
        /impacts_required/,
      );
      const sourceBeforeArchive = ingredient;
      ingredient = await saveIngredient(ingredient, archiveDocument, id(85006), true);
      assert.equal(ingredient.ingredient.active, false);
      assert.equal(
        await scalar("select active from public.menu_items where id=$1", [itemId]),
        true,
      );
      assert.deepEqual(
        await api("mealdeck_ops_stock_request_status", [
          f.tenantId,
          f.locationId,
          id(85004),
          false,
        ]),
        recordedStock,
      );
      assert.deepEqual(
        await api("mealdeck_ops_record_stock_v2", stockArguments(sourceBeforeArchive, id(85004))),
        recordedStock,
      );
      await assert.rejects(
        () => api("mealdeck_ops_record_stock_v2", stockArguments(ingredient, id(85007))),
        /ingredient_unavailable/,
      );
      await assert.rejects(
        () =>
          api(
            "mealdeck_ops_save_recipe_checked",
            recipeArguments(recipe, [
              { ingredientId: ingredient.ingredientId, quantity: "5", wastePercent: "0" },
            ]),
          ),
        /recipe_edit_conflict|ingredient_unavailable/,
      );
      const history = await api("mealdeck_ops_recipe_history_checked", [
        f.tenantId,
        f.locationId,
        itemId,
        null,
        20,
      ]);
      assert.deepEqual(
        history.entries.map((entry) => entry.recipeVersion),
        [2, 1],
      );
      assert.equal(history.entries[0].snapshot.ingredients[0].active, true);
    },
  );

  await check(
    "reactivation retains unit protection and leaves orders and financial entries untouched",
    async () => {
      ingredient = await saveIngredient(
        ingredient,
        { ...ingredientDocument, source: ingredient.source, active: true },
        id(85008),
      );
      assert.equal(ingredient.history[0].action, "reactivated");
      await assert.rejects(
        () =>
          saveIngredient(
            ingredient,
            { ...ingredientDocument, source: ingredient.source, baseUnit: "ml" },
            id(85009),
          ),
        /unit_in_use/,
      );
      assert.equal(
        await scalar(
          "select count(*)::int from public.mealdeck_ops_stock_movements where ingredient_id=$1",
          [ingredient.ingredientId],
        ),
        1,
      );
      assert.equal(await scalar("select count(*)::int from public.orders"), orderCount);
      assert.equal(await scalar("select count(*)::int from public.mealdeck_ops_expenses"), 0);
      const requests = await scalar(
        "select count(*)::int from mealdeck_private.ingredient_write_requests where state='recorded'",
      );
      assert.equal(requests, 4);
    },
  );
  console.log(`PASS all ${checks} cross-feature checks`);
} finally {
  await db.close();
}
