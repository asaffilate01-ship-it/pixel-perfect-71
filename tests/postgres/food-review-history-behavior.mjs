import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { asActor, createDatabase, id } from "./harness.mjs";
import { setupStripeCheckoutFixture } from "./stripe-checkout-fixture.mjs";
import { buildPublicMenuSql } from "../../deploy/mealdeck/public-menu.mjs";
import { buildPublicMenuReadSql } from "../../deploy/mealdeck/public-menu-read.mjs";
import { foodReviewHistoryConcurrency } from "./food-review-history-concurrency.mjs";

const db = await createDatabase(process.argv.includes("--native"), { uuid_ossp });
const scalar = async (sql, values = []) => Object.values((await db.query(sql, values)).rows[0])[0];
let checks = 0;
const check = async (label, action) => {
  try {
    await action();
    console.log(`PASS food review history ${++checks}: ${label}`);
  } catch (error) {
    console.error(`FAIL food review history: ${label}`, error.where ?? "");
    throw error;
  }
};
const operation = await readFile(
  new URL("../../deploy/mealdeck/operations/20261129_food_review_history.sql", import.meta.url),
  "utf8",
);
const legacySignature =
  "public.mealdeck_ops_save_food_information(uuid,uuid,uuid,bigint,text,jsonb,boolean,boolean)";
const saveSignature =
  "public.mealdeck_ops_save_food_information_checked(uuid,uuid,uuid,bigint,text,jsonb,boolean,boolean)";
const writeSql =
  "select public.mealdeck_ops_save_food_information_checked($1,$2,$3,$4,$5,$6::jsonb,$7,$8)";
const document = {
  serving: "Synthetic portion",
  ingredients: "Synthetic milk fixture",
  contains: ["milk"],
  mayContain: [],
  crossContact: "Synthetic assessed preparation",
  evidence: "PRIVATE declaration evidence fixture",
};

try {
  await db.exec('create schema extensions; create extension "uuid-ossp" with schema extensions');
  const f = await setupStripeCheckoutFixture(db);
  await db.exec(
    "create table auth.mfa_factors(id uuid primary key default gen_random_uuid(),user_id uuid not null,status text not null)",
  );
  await db.exec(buildPublicMenuSql());
  await db.exec(buildPublicMenuReadSql());
  for (const name of ["product_food_information", "ingredient_provenance", "recipe_edit_guard"])
    await db.exec(
      await readFile(
        new URL(`../../deploy/mealdeck/operations/20261129_${name}.sql`, import.meta.url),
        "utf8",
      ),
    );
  const itemId = await scalar("select id from public.menu_items where tenant_id=$1 and sku=$2", [
    f.tenantId,
    f.ace.id,
  ]);
  const newItem = await scalar(
    "select id from public.menu_items where tenant_id=$1 and id<>$2 order by id limit 1",
    [f.tenantId, itemId],
  );
  const ingredient = id(94101),
    extraIngredient = id(94102);
  for (const [ingredientId, name] of [
    [ingredient, "Synthetic milk source"],
    [extraIngredient, "Synthetic flour source"],
  ])
    await db.query(
      "insert into public.mealdeck_ops_ingredients(id,tenant_id,name,base_unit,allergens) values($1,$2,$3,'g',array['fixture'])",
      [ingredientId, f.tenantId, name],
    );
  const recipe = await scalar(
    "insert into public.mealdeck_ops_recipes(tenant_id,menu_item_id,yield_units,prep_minutes,instructions,updated_by) values($1,$2,2,10,'Synthetic recipe fixture',$3) returning id",
    [f.tenantId, itemId, f.owner],
  );
  await db.query(
    "insert into public.mealdeck_ops_recipe_lines(tenant_id,recipe_id,ingredient_id,quantity,waste_pct) values($1,$2,$3,100,2)",
    [f.tenantId, recipe, ingredient],
  );
  const call = (actor, sql, args = [], role = "authenticated") =>
    asActor(db, actor, () => scalar(sql, args), role);
  const prior = await call(f.owner, "select public.mealdeck_ops_food_information($1,$2,$3)", [
    f.tenantId,
    f.locationId,
    itemId,
  ]);
  await call(
    f.owner,
    "select public.mealdeck_ops_save_food_information($1,$2,$3,$4,$5,$6::jsonb,true,true)",
    [f.tenantId, f.locationId, itemId, prior.revision, prior.basis, JSON.stringify(document)],
  );
  const legacyDefinition = await scalar("select pg_get_functiondef($1::regprocedure)", [
    legacySignature,
  ]);
  const basisDefinition = await scalar(
    "select pg_get_functiondef('mealdeck_private.food_information_basis(uuid,uuid)'::regprocedure)",
  );
  const menuDefinition = await scalar(
    "select pg_get_functiondef('public.mealdeck_public_menu_with_food_information()'::regprocedure)",
  );
  const originalOrders = await scalar(
    "select coalesce(jsonb_agg(to_jsonb(o) order by id),'[]'::jsonb) from public.orders o",
  );
  const context = (item = itemId, actor = f.owner, location = f.locationId) =>
    call(actor, "select public.mealdeck_ops_food_review_context($1,$2,$3)", [
      f.tenantId,
      location,
      item,
    ]);
  const history = (item = itemId, before = null, limit = 20, actor = f.owner) =>
    call(actor, "select public.mealdeck_ops_food_review_history($1,$2,$3,$4,$5)", [
      f.tenantId,
      f.locationId,
      item,
      before,
      limit,
    ]);
  const input = (record, changes = {}, reviewed = true) => [
    f.tenantId,
    f.locationId,
    record.itemId,
    record.revision,
    record.basis,
    JSON.stringify({ ...document, ...changes }),
    reviewed,
    reviewed,
  ];
  const save = (record, changes = {}, reviewed = true, actor = f.owner) =>
    call(actor, writeSql, input(record, changes, reviewed));
  const counts = async () =>
    (
      await db.query(
        "select (select count(*)::int from mealdeck_private.food_review_revisions) history,(select count(*)::int from public.mealdeck_ops_audit_log where action='menu.food_information.save') audit",
      )
    ).rows[0];
  const publicInfo = async () =>
    (
      await call(null, "select public.mealdeck_public_menu_with_food_information()", [], "anon")
    ).items.find((item) => item.sku === f.ace.id)?.foodInformation;

  await check(
    "independent install checks live source guards, retains definitions, revokes the blind API and enables RLS",
    async () => {
      await db.exec("create schema dishbee_private");
      await assert.rejects(() => db.exec(operation), /wrong_installation/);
      await db.exec("rollback; drop schema dishbee_private");
      await db.exec(
        "alter table public.mealdeck_ops_recipe_lines disable trigger mealdeck_ingredient_reference_guard",
      );
      await assert.rejects(() => db.exec(operation), /source_guards_required/);
      await db.exec(
        "rollback; alter table public.mealdeck_ops_recipe_lines enable trigger mealdeck_ingredient_reference_guard",
      );
      await db.exec(
        "grant execute on function public.mealdeck_ops_save_recipe(uuid,uuid,numeric,integer,text,jsonb) to authenticated",
      );
      await assert.rejects(() => db.exec(operation), /source_guards_required/);
      await db.exec(
        "rollback; revoke all on function public.mealdeck_ops_save_recipe(uuid,uuid,numeric,integer,text,jsonb) from authenticated",
      );
      await db.exec(operation);
      await db.exec(operation);
      assert.equal(
        await scalar("select pg_get_functiondef($1::regprocedure)", [legacySignature]),
        legacyDefinition,
      );
      assert.equal(
        await scalar(
          "select pg_get_functiondef('mealdeck_private.food_information_basis(uuid,uuid)'::regprocedure)",
        ),
        basisDefinition,
      );
      assert.equal(
        await scalar(
          "select pg_get_functiondef('public.mealdeck_public_menu_with_food_information()'::regprocedure)",
        ),
        menuDefinition,
      );
      assert.equal(
        await scalar(
          "select relrowsecurity from pg_class where oid='mealdeck_private.food_review_revisions'::regclass",
        ),
        true,
      );
      for (const role of ["anon", "authenticated", "service_role"]) {
        assert.equal(
          await scalar("select has_function_privilege($1,$2,'EXECUTE')", [role, legacySignature]),
          false,
        );
        assert.equal(
          await scalar("select has_function_privilege($1,$2,'EXECUTE')", [role, saveSignature]),
          role === "authenticated",
        );
        assert.equal(
          await scalar(
            "select has_table_privilege($1,'mealdeck_private.food_review_revisions','SELECT')",
            [role],
          ),
          false,
        );
        assert.equal(
          await scalar(
            "select has_function_privilege($1,'mealdeck_private.food_review_source(uuid,uuid)','EXECUTE')",
            [role],
          ),
          false,
        );
      }
      await assert.rejects(
        () =>
          call(
            f.owner,
            "select public.mealdeck_ops_save_food_information($1,$2,$3,$4,$5,$6::jsonb,true,true)",
            [f.tenantId, f.locationId, itemId, 1, prior.basis, JSON.stringify(document)],
          ),
        /permission denied/,
      );
    },
  );

  await check(
    "no-record and legacy baseline are distinct, with no reconstructed source or attestation",
    async () => {
      const empty = await context(newItem);
      assert.equal(empty.record.revision, 0);
      assert.equal(empty.currentSource.recipe, null);
      assert.deepEqual(empty.currentSource.ingredients, []);
      assert.deepEqual(empty.reviewedSource, { revision: null, coverage: "none", source: null });
      assert.equal((await history(newItem)).historyCount, 0);
      const legacy = await context();
      assert.equal(legacy.record.status, "reviewed");
      assert.equal(legacy.reviewedSource.coverage, "legacy");
      assert.equal(legacy.reviewedSource.source, null);
      assert.equal(legacy.comparison.changed, false);
      const rows = await history();
      assert.equal(rows.historyCount, 1);
      assert.equal(rows.entries[0].origin, "legacy_baseline");
      assert.equal(rows.entries[0].attested, null);
      assert.equal(rows.entries[0].source, null);
      assert.equal(rows.entries[0].document.evidence, document.evidence);
      await db.query(
        "update public.mealdeck_ops_ingredients set name='Synthetic legacy source changed' where id=$1",
        [ingredient],
      );
      const changed = await context();
      assert.equal(changed.record.status, "needs_review");
      assert.deepEqual(changed.comparison.reasons, ["legacy_source_unknown"]);
      assert.deepEqual(changed.comparison.changedIngredientIds, []);
    },
  );

  await check(
    "checked save captures exact inputs and first reviews atomically with the original audit",
    async () => {
      const before = await context();
      const priorCounts = await counts();
      const saved = await save(before.record);
      assert.equal(saved.revision, 2);
      const current = await context();
      assert.equal(current.record.status, "reviewed");
      assert.deepEqual(current.reviewedSource.source, before.currentSource);
      assert.equal(current.reviewedSource.revision, saved.revision);
      assert.deepEqual(current.comparison, {
        coverage: "captured",
        changed: false,
        reasons: [],
        changedIngredientIds: [],
      });
      const entry = (await history()).entries[0];
      assert.deepEqual(entry.source, before.currentSource);
      assert.equal(entry.attested, true);
      assert.equal(entry.document.evidence, document.evidence);
      assert.deepEqual(await counts(), {
        history: priorCounts.history + 1,
        audit: priorCounts.audit + 1,
      });
      const fresh = await save((await context(newItem)).record);
      assert.equal(fresh.revision, 1);
      assert.equal((await history(newItem)).entries[0].source.recipe, null);
      const safe = await publicInfo();
      assert.equal(safe.status, "reviewed");
      assert.ok(!JSON.stringify(safe).includes("PRIVATE"));
      assert.ok(!JSON.stringify(safe).includes("provenanceRevision"));
    },
  );

  await check(
    "later draft withdrawal preserves the last reviewed source and stale editors cannot overwrite it",
    async () => {
      const before = await context();
      await save(before.record, { serving: "Synthetic draft withdrawal" }, false);
      const draft = await context();
      assert.equal(draft.record.status, "unreviewed");
      assert.equal(draft.record.reviewedAt, null);
      assert.equal(draft.reviewedSource.revision, before.record.revision);
      assert.deepEqual(draft.reviewedSource.source, before.currentSource);
      assert.equal((await history()).entries[0].reviewed, false);
      assert.deepEqual(await publicInfo(), { status: "unreviewed" });
      await assert.rejects(() => save(before.record), /food_information_conflict/);
      await save(draft.record);
    },
  );

  await check(
    "source details, token-only changes and change-then-restore retain precise future reasons",
    async () => {
      const before = await context();
      const oldName = before.currentSource.ingredients[0].name;
      const record = before.record;
      await db.query(
        "update public.mealdeck_ops_ingredients set name='Synthetic revised source' where id=$1",
        [ingredient],
      );
      let current = await context();
      assert.deepEqual(current.comparison.reasons, ["ingredient_details", "ingredient_source"]);
      assert.deepEqual(current.comparison.changedIngredientIds, [ingredient]);
      await db.query("update public.mealdeck_ops_ingredients set name=$2 where id=$1", [
        ingredient,
        oldName,
      ]);
      current = await context();
      assert.equal(current.record.status, "needs_review");
      assert.deepEqual(current.comparison.reasons, ["ingredient_source"]);
      assert.deepEqual(current.reviewedSource.source, before.currentSource);
      await assert.rejects(() => save(record), /food_information_conflict/);
      await db.query(
        "update mealdeck_private.ingredient_provenance set source=jsonb_build_object('supplier','PRIVATE supplier','productCode','PRIVATE code','specification','PRIVATE specification','evidence','PRIVATE supplier evidence','checkedOn',null) where ingredient_id=$1",
        [ingredient],
      );
      await db.query("update public.mealdeck_ops_ingredients set name=name where id=$1", [
        ingredient,
      ]);
      current = await context();
      assert.ok(
        current.currentSource.ingredients[0].provenanceRevision >
          before.currentSource.ingredients[0].provenanceRevision,
      );
      assert.ok(!JSON.stringify(current.currentSource).includes("PRIVATE"));
      assert.ok(!JSON.stringify(current.reviewedSource.source).includes("PRIVATE"));
      await save(current.record);
      const name = current.currentSource.product.name;
      await db.query("update public.menu_items set name='Synthetic changed dish' where id=$1", [
        itemId,
      ]);
      await db.query("update public.menu_items set name=$2 where id=$1", [itemId, name]);
      assert.deepEqual((await context()).comparison.reasons, ["product_details"]);
      await save((await context()).record);
    },
  );

  await check("recipe absent, empty, added, removed and line changes stay explicit", async () => {
    const added = await scalar(
      "insert into public.mealdeck_ops_recipes(tenant_id,menu_item_id,updated_by) values($1,$2,$3) returning id",
      [f.tenantId, newItem, f.owner],
    );
    let current = await context(newItem);
    assert.equal(current.currentSource.recipe.recipeId, added);
    assert.deepEqual(current.currentSource.ingredients, []);
    assert.deepEqual(current.comparison.reasons, ["recipe_added"]);
    await save(current.record);
    await db.query("delete from public.mealdeck_ops_recipes where id=$1", [added]);
    assert.deepEqual((await context(newItem)).comparison.reasons, ["recipe_removed"]);
    await db.query(
      "insert into public.mealdeck_ops_recipe_lines(tenant_id,recipe_id,ingredient_id,quantity) values($1,$2,$3,50)",
      [f.tenantId, recipe, extraIngredient],
    );
    assert.deepEqual((await context()).comparison.reasons, ["ingredient_added"]);
    await save((await context()).record);
    await db.query(
      "delete from public.mealdeck_ops_recipe_lines where recipe_id=$1 and ingredient_id=$2",
      [recipe, extraIngredient],
    );
    assert.deepEqual((await context()).comparison.reasons, ["ingredient_removed"]);
    await save((await context()).record);
    await db.query(
      "update public.mealdeck_ops_recipes set version=version+1,updated_at=clock_timestamp(),instructions='Synthetic method revision' where id=$1",
      [recipe],
    );
    assert.deepEqual((await context()).comparison.reasons, ["recipe_details"]);
    await save((await context()).record);
  });

  await check(
    "immutable history has bounded keyset pages and counts all retained revisions",
    async () => {
      const first = await history(itemId, null, 2);
      assert.equal(first.entries.length, 2);
      assert.equal(first.historyLimit, 2);
      assert.equal(first.historyTruncated, true);
      assert.equal(first.nextBeforeRevision, first.entries[1].revision);
      const second = await history(itemId, first.nextBeforeRevision, 2);
      assert.equal(second.historyCount, first.historyCount);
      assert.ok(second.entries.every((entry) => entry.revision < first.nextBeforeRevision));
      assert.equal((await history(itemId, 1)).entries.length, 0);
      for (const [before, limit] of [
        [0, 20],
        [-1, 20],
        [null, 0],
        [null, 51],
        [null, null],
      ])
        await assert.rejects(() => history(itemId, before, limit), /food_review_invalid/);
      for (const sql of [
        "update mealdeck_private.food_review_revisions set reviewed=false",
        "delete from mealdeck_private.food_review_revisions",
        "truncate mealdeck_private.food_review_revisions",
      ])
        await assert.rejects(() => db.exec(sql), /history_immutable/);
      assert.equal((await history()).historyCount, first.historyCount);
    },
  );

  await check(
    "current verified scope and enrolled MFA govern context, history and checked saves",
    async () => {
      await assert.rejects(() => context(itemId, f.customer), /forbidden/);
      await assert.rejects(() => history(itemId, null, 20, f.customer), /forbidden/);
      await assert.rejects(() => context(itemId, f.owner, id(94999)), /forbidden/);
      await db.query(
        "insert into public.mealdeck_ops_staff_access(user_id,tenant_id,location_id,role) values($1,$2,$3,'menu')",
        [f.otherCustomer, f.tenantId, f.locationId],
      );
      assert.equal((await context(itemId, f.otherCustomer)).record.itemId, itemId);
      await assert.rejects(
        async () => save((await context()).record, {}, true, f.otherCustomer),
        /forbidden/,
      );
      await db.query("delete from public.menu_item_channel_rules where menu_item_id=$1", [newItem]);
      await db.query("delete from public.menu_item_station_routes where item_id=$1", [newItem]);
      await assert.rejects(() => context(newItem, f.otherCustomer), /forbidden/);
      await db.query("insert into auth.mfa_factors(user_id,status) values($1,'verified')", [
        f.owner,
      ]);
      await assert.rejects(() => context(), /mfa_required/);
      await assert.rejects(() => history(), /mfa_required/);
      await db.exec('set request.jwt.claims=\'{"aal":"aal2"}\'');
      assert.ok(await context());
      await db.query("update auth.users set banned_until=now()+interval '1 day' where id=$1", [
        f.owner,
      ]);
      await assert.rejects(() => context(), /forbidden/);
      await db.query("update auth.users set banned_until=null where id=$1", [f.owner]);
      await db.exec("set request.jwt.claims='{}'");
      await db.query("delete from auth.mfa_factors where user_id=$1", [f.owner]);
    },
  );

  await check(
    "history append failure rolls back the declaration and audit; corrupt references refuse review",
    async () => {
      const before = await context(),
        priorCounts = await counts();
      await db.exec(
        "create function mealdeck_private.food_review_test_reject() returns trigger language plpgsql as $$ begin raise exception 'fixture_append_failure'; end $$; create trigger fixture_append_failure before insert on mealdeck_private.food_review_revisions for each row execute function mealdeck_private.food_review_test_reject()",
      );
      await assert.rejects(() => save(before.record), /fixture_append_failure/);
      await db.exec(
        "drop trigger fixture_append_failure on mealdeck_private.food_review_revisions; drop function mealdeck_private.food_review_test_reject()",
      );
      assert.deepEqual((await context()).record, before.record);
      assert.deepEqual(await counts(), priorCounts);
      await db.exec("alter table public.mealdeck_ops_recipe_lines disable trigger all");
      await db.query(
        "insert into public.mealdeck_ops_recipe_lines(tenant_id,recipe_id,ingredient_id,quantity) values($1,$2,$3,1)",
        [f.tenantId, recipe, id(94998)],
      );
      await assert.rejects(() => context(), /source_unavailable/);
      await assert.rejects(() => save(before.record), /source_unavailable/);
      assert.ok((await history()).entries.length > 0);
      await db.query("delete from public.mealdeck_ops_recipe_lines where ingredient_id=$1", [
        id(94998),
      ]);
      await db.exec("alter table public.mealdeck_ops_recipe_lines enable trigger all");
      assert.deepEqual(await counts(), priorCounts);
      assert.deepEqual(
        await scalar(
          "select coalesce(jsonb_agg(to_jsonb(o) order by id),'[]'::jsonb) from public.orders o",
        ),
        originalOrders,
      );
      const summary = await scalar("select mealdeck_private.food_review_summary($1,$2)", [
        f.tenantId,
        itemId,
      ]);
      assert.equal(summary.basis, (await context()).record.basis);
      assert.ok(!JSON.stringify(summary).includes("PRIVATE"));
      assert.equal(summary.status, "reviewed");
    },
  );

  if (db.native)
    await foodReviewHistoryConcurrency(
      db,
      { ...f, itemId, ingredient, recipe, context, history, counts, input, writeSql },
      check,
    );
  console.log(
    `Food review history: ${checks} groups passed (${db.native ? "native PostgreSQL" : "PGlite"}).`,
  );
} finally {
  await db.close();
}
