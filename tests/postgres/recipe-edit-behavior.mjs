import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { asActor, createDatabase, id } from "./harness.mjs";
import { setupStripeCheckoutFixture } from "./stripe-checkout-fixture.mjs";
import { recipeEditConcurrency } from "./recipe-edit-concurrency.mjs";
import { buildPublicMenuSql } from "../../deploy/mealdeck/public-menu.mjs";
import { buildPublicMenuReadSql } from "../../deploy/mealdeck/public-menu-read.mjs";

const db = await createDatabase(process.argv.includes("--native"), { uuid_ossp });
const operation = await readFile(
  new URL("../../deploy/mealdeck/operations/20261129_recipe_edit_guard.sql", import.meta.url),
  "utf8",
);
const legacySignature = "public.mealdeck_ops_save_recipe(uuid,uuid,numeric,integer,text,jsonb)";
const saveSignature =
  "public.mealdeck_ops_save_recipe_checked(uuid,uuid,uuid,integer,jsonb,numeric,integer,text,jsonb)";
let checks = 0;
async function check(label, action) {
  try {
    await action();
    console.log(`PASS recipe edit ${++checks}: ${label}`);
  } catch (error) {
    console.error(`FAIL recipe edit: ${label}: ${error.message}`, error.where ?? "");
    throw error;
  }
}

try {
  await db.exec('create schema extensions; create extension "uuid-ossp" with schema extensions');
  const f = await setupStripeCheckoutFixture(db);
  await db.exec(
    "create table auth.mfa_factors(id uuid primary key,user_id uuid not null references auth.users(id),status text not null); revoke all on auth.mfa_factors from public,anon,authenticated,service_role;",
  );
  await db.exec(buildPublicMenuSql());
  await db.exec(buildPublicMenuReadSql());
  await db.exec(
    await readFile(
      new URL(
        "../../deploy/mealdeck/operations/20261129_product_food_information.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await assert.rejects(() => db.exec(operation), /wrong_installation/);
  await db.exec("rollback");
  await db.exec(
    await readFile(
      new URL(
        "../../deploy/mealdeck/operations/20261129_ingredient_provenance.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const scalar = async (sql, values = []) =>
    Object.values((await db.query(sql, values)).rows[0])[0];
  const itemId = await scalar("select id from public.menu_items where tenant_id=$1 and sku=$2", [
    f.tenantId,
    f.line.sku,
  ]);
  const anotherItem = await scalar(
    "select id from public.menu_items where tenant_id=$1 and id<>$2 order by id limit 1",
    [f.tenantId, itemId],
  );
  const newItem = await scalar(
    "select id from public.menu_items where tenant_id=$1 and id<>all($2::uuid[]) order by id limit 1",
    [f.tenantId, [itemId, anotherItem]],
  );
  const rice = id(73101),
    milk = id(73102),
    archived = id(73103);
  for (const [ingredient, name, unit, allergens, active] of [
    [rice, "Fixture rice", "g", [], true],
    [milk, "Fixture milk", "ml", ["milk"], true],
    [archived, "Fixture archived spice", "g", [], false],
  ])
    await db.query(
      "insert into public.mealdeck_ops_ingredients(id,tenant_id,name,base_unit,allergens,active) values($1,$2,$3,$4,$5,$6)",
      [ingredient, f.tenantId, name, unit, allergens, active],
    );
  const oldRecipe = await scalar(
    "insert into public.mealdeck_ops_recipes(tenant_id,menu_item_id,yield_units,prep_minutes,instructions,updated_by) values($1,$2,2,5,'Legacy method without captured source metadata',$3) returning id",
    [f.tenantId, itemId, f.owner],
  );
  await db.query(
    "insert into public.mealdeck_ops_recipe_lines(tenant_id,recipe_id,ingredient_id,quantity,waste_pct) values($1,$2,$3,100,2)",
    [f.tenantId, oldRecipe, rice],
  );
  const legacyDefinition = await scalar("select pg_get_functiondef($1::regprocedure)", [
    legacySignature,
  ]);
  const actorCall = (actor, sql, values = [], role = "authenticated") =>
    asActor(db, actor, () => scalar(sql, values), role);
  const detail = (selected = itemId, actor = f.owner, location = f.locationId) =>
    actorCall(actor, "select public.mealdeck_ops_recipe_detail($1,$2,$3)", [
      f.tenantId,
      location,
      selected,
    ]);
  const history = (selected = itemId, before = null, limit = 20) =>
    actorCall(f.owner, "select public.mealdeck_ops_recipe_history_checked($1,$2,$3,$4,$5)", [
      f.tenantId,
      f.locationId,
      selected,
      before,
      limit,
    ]);
  const input = (record, changes = {}) => {
    const recipe = record.recipe;
    const values = {
      yieldUnits: recipe?.yieldUnits ?? "1",
      prepMinutes: recipe?.prepMinutes ?? 10,
      instructions: recipe?.instructions ?? "New fixture method",
      ingredients: (recipe?.ingredients ?? []).map(({ ingredientId, quantity, wastePercent }) => ({
        ingredientId,
        quantity,
        wastePercent,
      })),
      ...changes,
    };
    const ids = new Set([
      ...(recipe?.ingredients ?? []).map((line) => line.ingredientId),
      ...values.ingredients.map((line) => line.ingredientId),
    ]);
    return [
      f.tenantId,
      f.locationId,
      record.item.itemId,
      recipe?.recipeVersion ?? 0,
      JSON.stringify({
        itemName: record.item.name,
        recipeUpdatedAt: recipe?.updatedAt ?? null,
        ingredients: record.sources
          .filter((source) => ids.has(source.ingredientId))
          .sort((a, b) => a.ingredientId.localeCompare(b.ingredientId)),
      }),
      values.yieldUnits,
      values.prepMinutes,
      values.instructions,
      JSON.stringify(values.ingredients),
    ];
  };
  const writeSql =
    "select public.mealdeck_ops_save_recipe_checked($1,$2,$3,$4,$5::jsonb,$6::numeric,$7,$8,$9::jsonb)";
  const save = (record, changes = {}, actor = f.owner) =>
    actorCall(actor, writeSql, input(record, changes));
  const counts = async () =>
    (
      await db.query(
        "select (select count(*)::int from mealdeck_private.recipe_version_snapshots) snapshots,(select count(*)::int from public.mealdeck_ops_recipe_history) history,(select count(*)::int from public.mealdeck_ops_audit_log where action='recipe.save_checked') audit",
      )
    ).rows[0];

  await check(
    "repeatable independent install retains legacy definition and restricts every writer",
    async () => {
      await db.exec(
        "alter table public.mealdeck_ops_recipe_lines disable trigger mealdeck_ingredient_reference_guard",
      );
      await assert.rejects(() => db.exec(operation), /ingredient_guards_required/);
      await db.exec("rollback");
      await db.exec(
        "alter table public.mealdeck_ops_recipe_lines enable trigger mealdeck_ingredient_reference_guard",
      );
      await db.exec(operation);
      await db.exec(operation);
      assert.equal(
        await scalar("select pg_get_functiondef($1::regprocedure)", [legacySignature]),
        legacyDefinition,
      );
      for (const role of ["anon", "authenticated", "service_role"]) {
        assert.equal(
          await scalar("select has_function_privilege($1,$2,'EXECUTE')", [role, saveSignature]),
          role === "authenticated",
        );
        assert.equal(
          await scalar("select has_function_privilege($1,$2,'EXECUTE')", [role, legacySignature]),
          false,
        );
        assert.equal(
          await scalar(
            "select has_table_privilege($1,'mealdeck_private.recipe_version_snapshots','SELECT')",
            [role],
          ),
          false,
        );
        assert.equal(
          await scalar(
            "select has_function_privilege($1,'mealdeck_private.recipe_edit_basis(uuid,uuid,uuid[])','EXECUTE')",
            [role],
          ),
          false,
        );
      }
      await assert.rejects(
        () =>
          actorCall(f.owner, "select public.mealdeck_ops_save_recipe($1,$2,1,0,'[]','[]'::jsonb)", [
            f.tenantId,
            itemId,
          ]),
        /permission denied/,
      );
      assert.deepEqual(await counts(), { snapshots: 0, history: 0, audit: 0 });
    },
  );

  let versionTwo;
  await check(
    "new saves capture actual sources while older versions remain explicitly incomplete",
    async () => {
      const before = await detail();
      assert.equal(before.snapshotCaptured, false);
      const result = await save(before, {
        yieldUnits: "2.5",
        prepMinutes: 17,
        instructions: "Reviewed production method",
        ingredients: [
          { ingredientId: rice, quantity: "250.125", wastePercent: "2.25" },
          { ingredientId: milk, quantity: "40", wastePercent: "0" },
        ],
      });
      assert.equal(result.recipe.recipeVersion, 2);
      assert.equal(result.snapshotCaptured, true);
      assert.equal(result.recipe.yieldUnits, "2.500");
      assert.equal(result.recipe.ingredients[0].quantity, "250.125");
      const savedHistory = await history();
      assert.deepEqual(
        savedHistory.entries.map((row) => [row.recipeVersion, row.kind]),
        [
          [2, "captured"],
          [1, "legacy_incomplete"],
        ],
      );
      assert.equal(savedHistory.entries[0].snapshot.ingredients[0].name, "Fixture rice");
      assert.equal(savedHistory.entries[1].snapshot.ingredients[0].name, undefined);
      assert.equal(savedHistory.entries[1].snapshot.ingredients[0].unit, undefined);
      assert.deepEqual(await counts(), { snapshots: 1, history: 1, audit: 1 });
      versionTwo = result;
    },
  );

  await check(
    "changed linked or newly chosen sources conflict, preserving recipe and archives",
    async () => {
      const beforeCounts = await counts();
      await db.query(
        "update public.mealdeck_ops_ingredients set name='Renamed fixture rice',allergens=array['milk'],updated_at=clock_timestamp() where id=$1",
        [rice],
      );
      await assert.rejects(
        () => save(versionTwo, { instructions: "Do not overwrite stale sources" }),
        /recipe_edit_conflict/,
      );
      const savedHistory = await history();
      assert.equal(savedHistory.entries[0].snapshot.ingredients[0].name, "Fixture rice");
      assert.deepEqual(savedHistory.entries[0].snapshot.ingredients[0].allergens, []);
      assert.equal((await detail()).recipe.ingredients[0].name, "Renamed fixture rice");
      const empty = await detail(anotherItem);
      await db.query(
        "update public.mealdeck_ops_ingredients set name='Newly renamed milk',updated_at=clock_timestamp() where id=$1",
        [milk],
      );
      await assert.rejects(
        () =>
          save(empty, { ingredients: [{ ingredientId: milk, quantity: "1", wastePercent: "0" }] }),
        /recipe_edit_conflict/,
      );
      assert.deepEqual(await counts(), beforeCounts);
    },
  );

  await check(
    "exact version conflicts and uncertain-reply retries never produce another version",
    async () => {
      const before = await detail();
      const saved = await save(before, { instructions: "The confirmed winner" });
      const afterCounts = await counts();
      await assert.rejects(
        () => save(before, { instructions: "The confirmed winner" }),
        /recipe_edit_conflict/,
      );
      await assert.rejects(
        () => save(before, { instructions: "Stale overwrite" }),
        /recipe_edit_conflict/,
      );
      assert.equal((await detail()).recipe.recipeVersion, saved.recipe.recipeVersion);
      assert.equal((await detail()).recipe.instructions, "The confirmed winner");
      assert.deepEqual(await counts(), afterCounts);
    },
  );

  await check(
    "invalid, duplicate, missing and archived ingredient inputs cannot partially save",
    async () => {
      const before = await detail(),
        beforeCounts = await counts();
      for (const change of [
        { yieldUnits: "0" },
        { yieldUnits: "1.0001" },
        { prepMinutes: 1441 },
        { instructions: "x".repeat(12001) },
        { ingredients: [{ ingredientId: rice, quantity: "1.0001", wastePercent: "0" }] },
        { ingredients: [{ ingredientId: rice, quantity: "1", wastePercent: "100.01" }] },
        {
          ingredients: [
            { ingredientId: rice, quantity: "1", wastePercent: "0" },
            { ingredientId: rice, quantity: "2", wastePercent: "0" },
          ],
        },
        { ingredients: [{ ingredientId: archived, quantity: "1", wastePercent: "0" }] },
        { ingredients: [{ ingredientId: id(73999), quantity: "1", wastePercent: "0" }] },
      ])
        await assert.rejects(
          () => save(before, change),
          /recipe_edit_(invalid|duplicate_ingredient|ingredient_unavailable|conflict)/,
        );
      const malformed = input(before);
      malformed[4] = "{}";
      await assert.rejects(() => actorCall(f.owner, writeSql, malformed), /recipe_edit_invalid/);
      assert.deepEqual((await detail()).recipe, before.recipe);
      assert.deepEqual(await counts(), beforeCounts);
    },
  );

  const localReader = id(73201),
    globalEditor = id(73202),
    disabled = id(73203),
    denied = id(73204);
  for (const actor of [localReader, globalEditor, disabled, denied])
    await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [
      actor,
      `recipe-${actor}@example.invalid`,
    ]);
  for (const [actor, location, role, enabled, deny] of [
    [localReader, f.locationId, "kitchen", true, []],
    [globalEditor, null, "menu", true, []],
    [disabled, null, "menu", false, []],
    [denied, null, "menu", true, ["recipes.write"]],
  ])
    await db.query(
      "insert into public.mealdeck_ops_staff_access(tenant_id,location_id,user_id,role,enabled,deny_permissions) values($1,$2,$3,$4,$5,$6)",
      [f.tenantId, location, actor, role, enabled, deny],
    );
  await check(
    "current identity, kitchen read scope, global writes and enrolled MFA are authoritative",
    async () => {
      const before = await detail();
      assert.equal(
        (await detail(itemId, localReader)).recipe.recipeVersion,
        before.recipe.recipeVersion,
      );
      for (const actor of [null, f.customer, f.unverified, disabled])
        await assert.rejects(() => detail(itemId, actor), /forbidden/);
      for (const actor of [localReader, denied])
        await assert.rejects(() => save(before, {}, actor), /forbidden/);
      for (const role of ["anon", "service_role"])
        await assert.rejects(
          () => actorCall(f.owner, writeSql, input(before), role),
          /permission denied/,
        );
      await assert.rejects(() => detail(itemId, f.owner, id(73998)), /forbidden/);
      for (const column of ["deleted_at", "banned_until"]) {
        await db.query(`update auth.users set ${column}=now()+interval '1 hour' where id=$1`, [
          globalEditor,
        ]);
        await assert.rejects(() => detail(itemId, globalEditor), /forbidden/);
        await db.query(`update auth.users set ${column}=null where id=$1`, [globalEditor]);
      }
      await db.query("update auth.users set is_anonymous=true where id=$1", [globalEditor]);
      await assert.rejects(() => save(before, {}, globalEditor), /forbidden/);
      await db.query(
        'update auth.users set is_anonymous=false,raw_user_meta_data=\'{"aal":"aal2"}\' where id=$1',
        [globalEditor],
      );
      await db.query("insert into auth.mfa_factors(id,user_id,status) values($1,$2,'verified')", [
        id(73301),
        globalEditor,
      ]);
      await assert.rejects(() => detail(itemId, globalEditor), /mfa_required/);
      await db.query("select set_config('request.jwt.claims','{\"aal\":\"aal2\"}',false)");
      assert.equal(
        (await save(before, { instructions: "Verified global editor" }, globalEditor)).recipe
          .recipeVersion,
        before.recipe.recipeVersion + 1,
      );
      await db.query("select set_config('request.jwt.claims','{}',false)");
    },
  );

  await check(
    "first recipe creation, archive removal and history pagination remain explicit",
    async () => {
      const empty = await detail(anotherItem);
      assert.equal(empty.recipe, null);
      assert.equal(
        (
          await save(empty, {
            ingredients: [{ ingredientId: milk, quantity: "10", wastePercent: "0" }],
          })
        ).recipe.recipeVersion,
        1,
      );
      const beforeCounts = await counts();
      await assert.rejects(() => save(empty), /recipe_edit_conflict/);
      assert.deepEqual(await counts(), beforeCounts);
      await db.query(
        "update public.mealdeck_ops_ingredients set active=false,updated_at=clock_timestamp() where id=$1",
        [rice],
      );
      const withArchived = await detail();
      const saved = await save(withArchived, {
        ingredients: [{ ingredientId: milk, quantity: "45", wastePercent: "0" }],
      });
      assert.equal(saved.recipe.ingredients.length, 1);
      const first = await history(itemId, null, 1);
      assert.equal(first.entries.length, 1);
      assert.equal(first.nextBeforeVersion, first.entries[0].recipeVersion);
      const second = await history(itemId, first.nextBeforeVersion, 1);
      assert.ok(second.entries[0].recipeVersion < first.entries[0].recipeVersion);
      assert.equal(second.entries[0].kind, "captured");
      const all = await history();
      assert.equal(all.entries.filter((entry) => entry.recipeVersion === 2).length, 1);
    },
  );

  await check(
    "future ingredient captures resist update/delete/truncate and audit failures roll back all writes",
    async () => {
      const before = await detail(),
        beforeCounts = await counts();
      for (const statement of [
        "update mealdeck_private.recipe_version_snapshots set snapshot='{}'",
        "delete from mealdeck_private.recipe_version_snapshots",
        "truncate mealdeck_private.recipe_version_snapshots",
      ])
        await assert.rejects(() => db.exec(statement), /recipe_snapshot_immutable/);
      await db.exec(
        "create function mealdeck_private.recipe_edit_test_fail_audit() returns trigger language plpgsql as $$ begin raise exception 'fixture_audit_failure'; end $$; create trigger recipe_edit_test_audit_failure before insert on public.mealdeck_ops_audit_log for each row when(new.action='recipe.save_checked') execute function mealdeck_private.recipe_edit_test_fail_audit();",
      );
      await assert.rejects(
        () => save(before, { instructions: "Must not survive rollback" }),
        /fixture_audit_failure/,
      );
      await db.exec(
        "drop trigger recipe_edit_test_audit_failure on public.mealdeck_ops_audit_log; drop function mealdeck_private.recipe_edit_test_fail_audit();",
      );
      assert.deepEqual((await detail()).recipe, before.recipe);
      assert.deepEqual(await counts(), beforeCounts);
    },
  );

  await check(
    "recipe versions invalidate prior food review without inventing a replacement declaration",
    async () => {
      const food = await actorCall(
        f.owner,
        "select public.mealdeck_ops_food_information($1,$2,$3)",
        [f.tenantId, f.locationId, itemId],
      );
      const document = {
        serving: "Synthetic serving",
        ingredients: "Synthetic reviewed ingredients",
        contains: ["milk"],
        mayContain: [],
        crossContact: "Synthetic assessed preparation risks",
        evidence: "Synthetic supplier evidence reference",
      };
      await actorCall(
        f.owner,
        "select public.mealdeck_ops_save_food_information($1,$2,$3,$4,$5,$6::jsonb,true,true)",
        [f.tenantId, f.locationId, itemId, food.revision, food.basis, JSON.stringify(document)],
      );
      await save(await detail(), { instructions: "Changed method requires separate food review" });
      const after = await actorCall(
        f.owner,
        "select public.mealdeck_ops_food_information($1,$2,$3)",
        [f.tenantId, f.locationId, itemId],
      );
      assert.equal(after.status, "needs_review");
      assert.deepEqual(after.document, document);
    },
  );

  await check("installation and runtime reject Dishbee presence", async () => {
    await db.exec("create schema dishbee_private");
    try {
      await assert.rejects(() => db.exec(operation), /wrong_installation/);
      await db.exec("rollback");
      await assert.rejects(() => detail(), /forbidden/);
    } finally {
      await db.exec("rollback; drop schema dishbee_private");
    }
  });

  if (db.native)
    await recipeEditConcurrency(
      db,
      { ...f, itemId, anotherItem, newItem, milk, detail, input, counts, writeSql, history },
      check,
    );
  console.log(
    `PASS ${checks} recipe editing behavior groups${db.native ? " with native concurrency" : "; native concurrency runs in CI"}`,
  );
} finally {
  await db.close();
}
