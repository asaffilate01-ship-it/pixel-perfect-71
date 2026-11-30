import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
export { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { asActor } from "./harness.mjs";
import { buildPublicMenuSql } from "../../deploy/mealdeck/public-menu.mjs";
import { buildPublicMenuReadSql } from "../../deploy/mealdeck/public-menu-read.mjs";
import { buildIncludedDrinkStockSql } from "../../deploy/mealdeck/included-drink-stock.mjs";

export const simplePublicationOperation = new URL(
  "../../deploy/mealdeck/operations/20261130_simple_menu_publication.sql",
  import.meta.url,
);
export const simplePublicationFoodDocument = {
  serving: "Synthetic fixture portion",
  ingredients: "Synthetic assessed fixture ingredient",
  contains: [],
  mayContain: [],
  crossContact: "Synthetic assessed preparation",
  evidence: "PRIVATE synthetic evidence, never public",
};
export async function installSimpleMenuPublicationDependencies(db) {
  const exists = async (signature) =>
    (await db.query("select to_regprocedure($1) is not null present", [signature])).rows[0].present;
  await db.exec(
    "create table if not exists auth.mfa_factors(id uuid primary key default gen_random_uuid(),user_id uuid not null,status text not null)",
  );
  if (!(await exists("public.mealdeck_public_menu()"))) {
    await db.exec(buildPublicMenuSql());
    await db.exec(buildPublicMenuReadSql());
  }
  if (
    !(await exists("mealdeck_private.price_checkout_lines_before_included_stock(uuid,uuid,jsonb)"))
  )
    await db.exec(buildIncludedDrinkStockSql());
  const stockHash = (
    await db.query(
      "select md5(prosrc) hash from pg_proc where oid='mealdeck_private.included_drink_stock_bindings(uuid)'::regprocedure",
    )
  ).rows[0].hash;
  if (stockHash === "c0609f8515dcba6c8dde23e2f6e697cd")
    await db.exec(
      await readFile(
        new URL(
          "../../deploy/mealdeck/operations/20261107_coke_public_manifest.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
  for (const [name, signature] of [
    ["product_food_information", "public.mealdeck_ops_food_information(uuid,uuid,uuid)"],
    ["ingredient_provenance", "mealdeck_private.ingredient_canonical_guard()"],
    [
      "recipe_edit_guard",
      "public.mealdeck_ops_save_recipe_checked(uuid,uuid,uuid,integer,jsonb,numeric,integer,text,jsonb)",
    ],
    ["food_review_history", "public.mealdeck_ops_food_review_context(uuid,uuid,uuid)"],
    ["menu_master_edit_guard", "mealdeck_private.menu_master_assert_write(uuid)"],
  ])
    if (!(await exists(signature)))
      await db.exec(
        await readFile(
          new URL(`../../deploy/mealdeck/operations/20261129_${name}.sql`, import.meta.url),
          "utf8",
        ),
      );
  await db.exec(await readFile(simplePublicationOperation, "utf8"));
}

/** The caller supplies a disposable canonical checkout fixture; no production service is used. */
export async function createPublishedSimpleProduct(db, fixture, options = {}) {
  const scope = { tenantId: fixture.tenantId, locationId: fixture.locationId };
  const scalar = async (sql, values = []) =>
    Object.values((await db.query(sql, values)).rows[0])[0];
  const call = (sql, values = []) => asActor(db, fixture.owner, () => scalar(sql, values));
  const targets = await call("select public.mealdeck_ops_menu_publication_targets($1,$2)", [
    scope.tenantId,
    scope.locationId,
  ]);
  const target = targets.targets.find(
    (entry) =>
      entry.brandSlug === (options.brandSlug ?? "loadd") &&
      entry.sectionId === (options.sectionId ?? "sides"),
  );
  if (!target) throw new Error("Synthetic publication target is missing");
  const document = {
    brandId: target.brandId,
    categoryId: target.categoryId,
    name: options.name ?? "Synthetic reviewed simple dish",
    description: "Synthetic test description",
    pricePence: options.pricePence ?? 450,
  };
  const requestId = options.requestId ?? randomUUID();
  const created = await call("select public.mealdeck_ops_menu_create_checked($1,$2,$3,$4::jsonb)", [
    scope.tenantId,
    scope.locationId,
    requestId,
    JSON.stringify(document),
  ]);
  const itemId = created.receipt.itemId;
  const context = () =>
    call("select public.mealdeck_ops_menu_publication_context($1,$2,$3)", [
      scope.tenantId,
      scope.locationId,
      itemId,
    ]);
  let current = await context();
  const station = current.stations.find((row) => row.active);
  if (!station) throw new Error("Synthetic kitchen has no active station");
  await call("select public.mealdeck_ops_menu_route_checked($1,$2,$3,$4,$5,true)", [
    scope.tenantId,
    scope.locationId,
    itemId,
    current.basis,
    station.stationId,
  ]);
  current = await context();
  await call("select public.mealdeck_ops_menu_visibility_checked($1,$2,$3,$4,true)", [
    scope.tenantId,
    scope.locationId,
    itemId,
    current.basis,
  ]);
  current = await context();
  await call("select public.mealdeck_ops_update_menu_item_checked($1,$2,$3,$4,$5,true,$6::jsonb)", [
    scope.tenantId,
    itemId,
    document.name,
    document.description,
    document.pricePence,
    JSON.stringify({
      name: current.item.item_name,
      description: current.item.description,
      price_pence: current.item.price_pence,
      active: current.item.active,
    }),
  ]);
  const review = async () => {
    const before = await call("select public.mealdeck_ops_food_information($1,$2,$3)", [
      scope.tenantId,
      scope.locationId,
      itemId,
    ]);
    return call(
      "select public.mealdeck_ops_save_food_information_checked($1,$2,$3,$4,$5,$6::jsonb,true,true)",
      [
        scope.tenantId,
        scope.locationId,
        itemId,
        before.revision,
        before.basis,
        JSON.stringify(simplePublicationFoodDocument),
      ],
    );
  };
  await review();
  current = await context();
  const change = (before, action = "publish") =>
    call("select public.mealdeck_ops_menu_publication_change($1,$2,$3,$4,$5,$6)", [
      scope.tenantId,
      scope.locationId,
      itemId,
      before.publication.revision,
      before.basis,
      action,
    ]);
  const receipt = await change(current);
  const line = {
    ...fixture.line,
    sku: receipt.sku,
    modifiers: [],
    parentLineId: null,
    attachment: null,
  };
  return {
    ...scope,
    itemId,
    sku: receipt.sku,
    line,
    created,
    document,
    requestId,
    receipt,
    context,
    change,
    review,
    call,
    scalar,
  };
}
