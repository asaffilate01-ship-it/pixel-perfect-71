import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { asActor, createDatabase, id } from "./harness.mjs";
import { setupStripeCheckoutFixture } from "./stripe-checkout-fixture.mjs";
import { buildPublicMenuSql } from "../../deploy/mealdeck/public-menu.mjs";
import { buildPublicMenuReadSql } from "../../deploy/mealdeck/public-menu-read.mjs";

const db = await createDatabase(process.argv.includes("--native"), { uuid_ossp });
const scalar = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
let checks = 0,
  serial = 31000;
const next = () => id(serial++);
const check = async (label, action) => {
  await action();
  console.log(`PASS ingredient provenance ${++checks}: ${label}`);
};
try {
  await db.exec('create schema extensions; create extension "uuid-ossp" with schema extensions');
  const f = await setupStripeCheckoutFixture(db);
  await db.exec(
    "create table auth.mfa_factors(id uuid primary key default gen_random_uuid(),user_id uuid not null,status text not null)",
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
  const oldSignature = "public.mealdeck_ops_upsert_ingredient(uuid,uuid,text,text,text[],numeric)";
  const oldDefinition = await scalar("select pg_get_functiondef($1::regprocedure)", [oldSignature]);
  const baseline = await asActor(db, f.owner, () =>
    scalar(
      "select public.mealdeck_ops_upsert_ingredient($1,null,'Legacy synthetic wheat','g',array['wheat'],0)",
      [f.tenantId],
    ),
  );
  const item = await scalar("select id from public.menu_items where tenant_id=$1 and sku=$2", [
    f.tenantId,
    f.ace.id,
  ]);
  const sql = await readFile(
    new URL("../../deploy/mealdeck/operations/20261129_ingredient_provenance.sql", import.meta.url),
    "utf8",
  );
  const api = (name, args, user = f.owner, client = db) =>
    asActor(
      client,
      user,
      async () =>
        Object.values(
          (
            await client.query(
              `select public.${name}(${args.map((_, i) => "$" + (i + 1)).join(",")})`,
              args,
            )
          ).rows[0],
        )[0],
    );
  const detail = (ingredient, user = f.owner) =>
    api("mealdeck_ops_ingredient_detail", [f.tenantId, f.locationId, ingredient], user);
  const document = {
    name: "Synthetic ingredient",
    baseUnit: "g",
    allergens: ["wheat"],
    reorderThreshold: 10,
    active: true,
    source: {
      supplier: "Synthetic supplier",
      productCode: "FIXTURE-1",
      specification: "Synthetic specification rev A",
      evidence: "PRIVATE synthetic supplier label reference",
      checkedOn: "2026-01-01",
    },
  };
  const args = (
    previous,
    doc = document,
    request = next(),
    ack = false,
    note = "Synthetic source review",
  ) => [
    f.tenantId,
    f.locationId,
    request,
    previous?.ingredientId ?? null,
    previous?.revision ?? 0,
    previous?.snapshot ?? null,
    JSON.stringify(doc),
    note,
    ack,
  ];
  const save = (previous, doc = document, request = next(), ack = false, user = f.owner) =>
    api("mealdeck_ops_save_ingredient_provenance", args(previous, doc, request, ack), user);
  const status = (request, close = false, user = f.owner, client = db) =>
    api(
      "mealdeck_ops_ingredient_request",
      [f.tenantId, f.locationId, request, close],
      user,
      client,
    );
  let created;
  await check(
    "guarded additive install preserves the old definition/data and revokes blind API writes",
    async () => {
      await db.exec("create schema dishbee_private");
      await assert.rejects(() => db.exec(sql), /wrong_installation/);
      await db.exec("rollback; drop schema dishbee_private");
      await db.exec(sql);
      await db.exec(sql);
      assert.equal(
        await scalar("select pg_get_functiondef($1::regprocedure)", [oldSignature]),
        oldDefinition,
      );
      assert.equal((await detail(baseline)).revision, 0);
      assert.equal((await detail(baseline)).historyCount, 0);
      assert.equal(
        await scalar(
          "select provolatile from pg_proc where oid='mealdeck_private.ingredient_assert_scope(uuid,uuid,uuid,boolean)'::regprocedure",
        ),
        "v",
      );
      for (const role of ["anon", "authenticated", "service_role"]) {
        assert.equal(
          await scalar("select has_function_privilege($1,$2,'EXECUTE')", [role, oldSignature]),
          false,
        );
        assert.equal(
          await scalar(
            "select has_function_privilege($1,'public.mealdeck_ops_ingredient_detail(uuid,uuid,uuid)','EXECUTE')",
            [role],
          ),
          role === "authenticated",
        );
        for (const table of [
          "ingredient_provenance",
          "ingredient_source_history",
          "ingredient_write_context",
          "ingredient_write_requests",
        ]) {
          assert.equal(
            await scalar("select has_table_privilege($1,$2,'SELECT')", [
              role,
              "mealdeck_private." + table,
            ]),
            false,
          );
          assert.equal(
            await scalar("select relrowsecurity from pg_class where oid=$1::regclass", [
              "mealdeck_private." + table,
            ]),
            true,
          );
        }
      }
      await assert.rejects(
        () =>
          asActor(db, f.owner, () =>
            scalar(
              "select public.mealdeck_ops_upsert_ingredient($1,null,'Blocked','g',array[]::text[],0)",
              [f.tenantId],
            ),
          ),
        /permission denied/,
      );
    },
  );
  await check(
    "create has one immutable revision, safe request replay and a complete audit",
    async () => {
      const request = next();
      created = await save(null, document, request);
      assert.equal(created.revision, 1);
      assert.equal(created.history[0].before, null);
      assert.equal(created.history[0].origin, "checked_editor");
      assert.deepEqual(created.source, document.source);
      assert.equal(created.historyCount, 1);
      assert.equal(created.historyTruncated, false);
      assert.deepEqual(await save(null, document, request), created);
      assert.equal((await status(request)).record.ingredientId, created.ingredientId);
      await assert.rejects(
        () => save(null, { ...document, name: "Different payload" }, request),
        /request_conflict/,
      );
      assert.equal(
        await scalar(
          "select count(*)::int from public.mealdeck_ops_audit_log where entity_id=$1 and action='ingredient.source.created'",
          [created.ingredientId],
        ),
        1,
      );
      assert.equal(
        await scalar("select count(*)::int from mealdeck_private.ingredient_write_context"),
        0,
      );
    },
  );
  await check(
    "closed attempts cannot arrive late; another actor cannot inspect the original request",
    async () => {
      const request = next();
      assert.equal((await status(request)).state, "open");
      assert.equal((await status(request, true)).state, "closed");
      await assert.rejects(
        () => save(null, { ...document, name: "Closed fixture" }, request),
        /request_closed/,
      );
      await db.query(
        "insert into public.mealdeck_ops_staff_access(user_id,tenant_id,role) values($1,$2,'owner')",
        [f.otherCustomer, f.tenantId],
      );
      assert.equal((await status(request, false, f.otherCustomer)).state, "open");
      await db.query("delete from public.mealdeck_ops_staff_access where user_id=$1", [
        f.otherCustomer,
      ]);
    },
  );
  await check(
    "stale editors and direct canonical changes cannot silently replace source history",
    async () => {
      const previous = created;
      const updated = await save(previous, { ...document, name: "Updated synthetic ingredient" });
      assert.equal(updated.revision, 2);
      assert.equal(updated.history[0].before.ingredient.name, document.name);
      await assert.rejects(() => save(previous, document), /ingredient_conflict/);
      await db.query(
        "update public.mealdeck_ops_ingredients set name='Owner database rename' where id=$1",
        [created.ingredientId],
      );
      const legacy = await detail(created.ingredientId);
      assert.equal(legacy.revision, 3);
      assert.equal(legacy.history[0].origin, "database");
      assert.deepEqual(legacy.source, document.source);
      await assert.rejects(() => save(updated, document), /ingredient_conflict/);
      await assert.rejects(
        () =>
          db.query(
            "update mealdeck_private.ingredient_source_history set change_note='rewritten' where ingredient_id=$1",
            [created.ingredientId],
          ),
        /history_immutable/,
      );
      await assert.rejects(
        () =>
          db.query(
            "delete from mealdeck_private.ingredient_source_history where ingredient_id=$1",
            [created.ingredientId],
          ),
        /history_immutable/,
      );
      assert.notEqual(legacy.ingredient.updatedAt, updated.ingredient.updatedAt);
    },
  );
  await check(
    "validation rejects malformed evidence, terms, precision and future check dates without writes",
    async () => {
      for (const change of [
        { name: "x" },
        { baseUnit: "kg" },
        { reorderThreshold: 0.0001 },
        { allergens: ["milk", "MILK"] },
        { allergens: ["x".repeat(81)] },
        { source: { ...document.source, evidence: "hidden\u202e value" } },
        { source: { ...document.source, checkedOn: "2026-02-30" } },
        { source: { ...document.source, checkedOn: "2099-01-01" } },
        { source: { ...document.source, unsupported: true } },
      ])
        await assert.rejects(() => save(null, { ...document, ...change }), /ingredient_invalid/);
      assert.equal(
        await scalar("select count(*)::int from mealdeck_private.ingredient_write_context"),
        0,
      );
    },
  );
  await check(
    "supplier-only edits invalidate reviewed food information, including change then revert",
    async () => {
      await asActor(db, f.owner, () =>
        scalar("select public.mealdeck_ops_save_recipe($1,$2,1,10,'Synthetic method',$3::jsonb)", [
          f.tenantId,
          item,
          JSON.stringify([{ ingredientId: created.ingredientId, quantity: 20, wastePercent: 0 }]),
        ]),
      );
      const food = await api("mealdeck_ops_food_information", [f.tenantId, f.locationId, item]);
      const foodDoc = {
        serving: "Synthetic portion",
        ingredients: "Synthetic declared wheat fixture",
        contains: ["gluten_cereals"],
        mayContain: [],
        crossContact: "Synthetic preparation assessment",
        evidence: "PRIVATE food reference fixture",
      };
      await api("mealdeck_ops_save_food_information", [
        f.tenantId,
        f.locationId,
        item,
        food.revision,
        food.basis,
        JSON.stringify(foodDoc),
        true,
        true,
      ]);
      const current = await detail(created.ingredientId);
      assert.equal(current.affectedRecipes[0].foodReviewState, "reviewed");
      const doc = {
        ...document,
        name: current.ingredient.name,
        source: { ...document.source, specification: "Synthetic specification rev B" },
      };
      await save(current, doc);
      assert.equal(
        (await detail(created.ingredientId)).affectedRecipes[0].foodReviewState,
        "needs_review",
      );
      await save(await detail(created.ingredientId), { ...doc, source: document.source });
      assert.equal(
        (await detail(created.ingredientId)).affectedRecipes[0].foodReviewState,
        "needs_review",
      );
      const publicMenu = await asActor(
        db,
        null,
        () => scalar("select public.mealdeck_public_menu_with_food_information()"),
        "anon",
      );
      assert.equal(JSON.stringify(publicMenu).includes("PRIVATE"), false);
    },
  );
  await check(
    "archive requires linked-recipe impact acknowledgement and does not disable catalogue products",
    async () => {
      const previous = await detail(created.ingredientId);
      const doc = { ...document, name: previous.ingredient.name, active: false };
      await assert.rejects(() => save(previous, doc), /impacts_required/);
      const archived = await save(previous, doc, next(), true);
      assert.equal(archived.history[0].action, "archived");
      assert.equal(archived.ingredient.active, false);
      assert.equal(await scalar("select active from public.menu_items where id=$1", [item]), true);
      const restored = await save(archived, { ...doc, active: true });
      assert.equal(restored.history[0].action, "reactivated");
    },
  );
  await check("recipe, stock and cost references each lock the original unit", async () => {
    const current = await detail(created.ingredientId);
    assert.equal(current.unitLocked, true);
    await assert.rejects(
      () => save(current, { ...document, name: current.ingredient.name, baseUnit: "ml" }),
      /unit_in_use/,
    );
    for (const kind of ["stock", "cost"]) {
      const entry = await save(null, { ...document, name: `Synthetic ${kind} unit fixture` });
      if (kind === "stock")
        await db.query(
          "insert into public.mealdeck_ops_stock_movements(tenant_id,location_id,ingredient_id,delta_qty,reason) values($1,$2,$3,1,'opening')",
          [f.tenantId, f.locationId, entry.ingredientId],
        );
      else
        await db.query(
          "insert into public.mealdeck_ops_ingredient_costs(tenant_id,location_id,ingredient_id,effective_on,cost_per_unit_pence) values($1,$2,$3,'2026-01-01',1)",
          [f.tenantId, f.locationId, entry.ingredientId],
        );
      assert.equal((await detail(entry.ingredientId)).unitLocked, true);
      await assert.rejects(
        () =>
          db.query("update public.mealdeck_ops_ingredients set base_unit='ml' where id=$1", [
            entry.ingredientId,
          ]),
        /unit_in_use/,
      );
    }
  });
  await check(
    "current Auth, scoped reads, global writes, tenant identity and enrolled MFA are enforced",
    async () => {
      await assert.rejects(() => detail(created.ingredientId, f.customer), /forbidden/);
      await assert.rejects(() => detail(created.ingredientId, f.unverified), /forbidden/);
      await db.query(
        "insert into public.mealdeck_ops_staff_access(user_id,tenant_id,location_id,role) values($1,$2,$3,'menu')",
        [f.otherCustomer, f.tenantId, f.locationId],
      );
      assert.equal(
        (await detail(created.ingredientId, f.otherCustomer)).ingredientId,
        created.ingredientId,
      );
      await assert.rejects(() => detail(baseline, f.otherCustomer), /forbidden/);
      await assert.rejects(
        async () =>
          save(await detail(created.ingredientId), document, next(), false, f.otherCustomer),
        /forbidden/,
      );
      await assert.rejects(
        () =>
          api("mealdeck_ops_ingredient_detail", [id(99999), f.locationId, created.ingredientId]),
        /forbidden/,
      );
      await db.query("insert into auth.mfa_factors(user_id,status) values($1,'verified')", [
        f.owner,
      ]);
      await assert.rejects(() => detail(created.ingredientId), /mfa_required/);
      await db.exec('set request.jwt.claims=\'{"aal":"aal2"}\'');
      assert.ok(await detail(created.ingredientId));
      await db.query("update auth.users set banned_until=now()+interval '1 day' where id=$1", [
        f.owner,
      ]);
      await assert.rejects(() => detail(created.ingredientId), /forbidden/);
      await db.query("update auth.users set banned_until=null where id=$1", [f.owner]);
      await db.query("delete from auth.mfa_factors where user_id=$1", [f.owner]);
      await db.exec("set request.jwt.claims='{}'");
    },
  );
  await check(
    "affected recipe names and counts remain kitchen-scoped for local readers",
    async () => {
      const otherItem = await scalar(
        "select id from public.menu_items where tenant_id=$1 and id<>$2 order by id limit 1",
        [f.tenantId, item],
      );
      await db.query(
        "delete from public.menu_item_station_routes where tenant_id=$1 and location_id=$2 and item_id=$3",
        [f.tenantId, f.locationId, otherItem],
      );
      await asActor(db, f.owner, () =>
        scalar(
          "select public.mealdeck_ops_save_recipe($1,$2,1,10,'Synthetic other-kitchen method',$3::jsonb)",
          [
            f.tenantId,
            otherItem,
            JSON.stringify([{ ingredientId: created.ingredientId, quantity: 10, wastePercent: 0 }]),
          ],
        ),
      );
      const global = await detail(created.ingredientId);
      const local = await detail(created.ingredientId, f.otherCustomer);
      assert.equal(global.affectedRecipeCount, 2);
      assert.equal(local.affectedRecipeCount, 1);
      assert.equal(local.affectedRecipes[0].itemId, item);
      assert.equal(
        local.affectedRecipes.some((recipe) => recipe.itemId === otherItem),
        false,
      );
    },
  );
  await check(
    "history is bounded with explicit totals, while all immutable revisions remain stored",
    async () => {
      for (let index = 0; index < 22; index++)
        await save(await detail(baseline), {
          ...document,
          name: "Legacy synthetic wheat",
          source: { ...document.source, specification: `Synthetic reference ${index}` },
        });
      const current = await detail(baseline);
      assert.equal(current.historyCount, 22);
      assert.equal(current.history.length, 20);
      assert.equal(current.historyLimit, 20);
      assert.equal(current.historyTruncated, true);
      assert.equal(current.history[0].revision, 22);
      assert.equal(current.history[19].revision, 3);
    },
  );
  const waitBlocked = async (client) => {
    const pid = (await client.query("select pg_backend_pid() pid")).rows[0].pid;
    return async () => {
      for (let i = 0; i < 100; i++) {
        if (
          (
            await db.query(
              "select wait_event_type='Lock' blocked from pg_stat_activity where pid=$1",
              [pid],
            )
          ).rows[0]?.blocked
        )
          return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error("Native writer did not wait on the expected lock");
    };
  };
  if (db.native)
    await check(
      "native identical requests and close/save races have exactly one outcome",
      async () => {
        const clients = [new pg.Client(db.config), new pg.Client(db.config)];
        await Promise.all(clients.map((client) => client.connect()));
        const adapt = (client) => ({
          query: (...args) => client.query(...args),
          exec: (sql) => client.query(sql),
        });
        try {
          const request = next(),
            parameters = args(null, { ...document, name: "Concurrent create fixture" }, request);
          const result = await Promise.all(
            clients.map((client) =>
              api("mealdeck_ops_save_ingredient_provenance", parameters, f.owner, adapt(client)),
            ),
          );
          assert.equal(result[0].ingredientId, result[1].ingredientId);
          assert.equal(result[0].revision, 1);
          const edited = await Promise.allSettled(
            clients.map((client, index) =>
              api(
                "mealdeck_ops_save_ingredient_provenance",
                args(result[0], { ...document, name: `Concurrent ingredient edit ${index}` }),
                f.owner,
                adapt(client),
              ),
            ),
          );
          assert.equal(edited.filter((outcome) => outcome.status === "fulfilled").length, 1);
          assert.match(
            edited.find((outcome) => outcome.status === "rejected").reason.message,
            /ingredient_conflict/,
          );
          assert.equal((await detail(result[0].ingredientId)).revision, 2);
          const race = next();
          const raced = await Promise.allSettled([
            api(
              "mealdeck_ops_save_ingredient_provenance",
              args(null, { ...document, name: "Close save fixture" }, race),
              f.owner,
              adapt(clients[0]),
            ),
            status(race, true, f.owner, adapt(clients[1])),
          ]);
          const outcome = await status(race);
          assert.ok(["recorded", "closed"].includes(outcome.state));
          assert.equal(raced[1].status, "fulfilled");
          assert.equal(raced[0].status, outcome.state === "recorded" ? "fulfilled" : "rejected");
        } finally {
          await Promise.all(clients.map((client) => client.end()));
        }
      },
    );
  if (db.native)
    await check(
      "native revoke-while-waiting blocks mutation after canonical row lock",
      async () => {
        const blocker = new pg.Client(db.config),
          writer = new pg.Client(db.config);
        await Promise.all([blocker.connect(), writer.connect()]);
        const prior = await detail(baseline),
          request = next();
        try {
          await blocker.query("begin");
          await blocker.query(
            "select 1 from public.mealdeck_ops_ingredients where id=$1 for update",
            [baseline],
          );
          const wait = await waitBlocked(writer);
          const waiting = api(
            "mealdeck_ops_save_ingredient_provenance",
            args(prior, { ...document, name: prior.ingredient.name }, request),
            f.owner,
            { query: (...args) => writer.query(...args), exec: (sql) => writer.query(sql) },
          ).then(
            (value) => ({ value }),
            (error) => ({ error }),
          );
          await wait();
          await db.query(
            "update public.mealdeck_ops_staff_access set enabled=false where user_id=$1",
            [f.owner],
          );
          await blocker.query("commit");
          assert.match((await waiting).error?.message ?? "", /forbidden/);
          assert.equal(
            await scalar(
              "select revision::integer from mealdeck_private.ingredient_provenance where ingredient_id=$1",
              [baseline],
            ),
            prior.revision,
          );
          assert.equal(
            await scalar(
              "select count(*)::int from mealdeck_private.ingredient_write_requests where request_id=$1",
              [request],
            ),
            0,
          );
        } finally {
          await blocker.query("rollback").catch(() => {});
          await db.query(
            "update public.mealdeck_ops_staff_access set enabled=true where user_id=$1",
            [f.owner],
          );
          await Promise.all([blocker.end(), writer.end()]);
        }
      },
    );
  if (db.native)
    await check(
      "native reference insertion wins a unit race even through the historical owner-run function",
      async () => {
        const entry = await save(null, { ...document, name: "Unit race fixture" });
        const blocker = new pg.Client(db.config),
          writer = new pg.Client(db.config);
        await Promise.all([blocker.connect(), writer.connect()]);
        try {
          await blocker.query("begin");
          await blocker.query(
            "insert into public.mealdeck_ops_stock_movements(tenant_id,location_id,ingredient_id,delta_qty,reason) values($1,$2,$3,1,'opening')",
            [f.tenantId, f.locationId, entry.ingredientId],
          );
          await writer.query("select set_config('request.jwt.claim.sub',$1,false)", [f.owner]);
          const wait = await waitBlocked(writer);
          const waiting = writer
            .query(
              "select public.mealdeck_ops_upsert_ingredient($1,$2,'Unit race fixture','ml',array['wheat'],0)",
              [f.tenantId, entry.ingredientId],
            )
            .then(
              (value) => ({ value }),
              (error) => ({ error }),
            );
          await wait();
          await blocker.query("commit");
          assert.match((await waiting).error?.message ?? "", /unit_in_use/);
          assert.equal((await detail(entry.ingredientId)).ingredient.baseUnit, "g");
        } finally {
          await blocker.query("rollback").catch(() => {});
          await Promise.all([blocker.end(), writer.end()]);
        }
      },
    );
  console.log(
    `PASS ${checks} ingredient provenance groups (${db.native ? "native PostgreSQL" : "PGlite"})`,
  );
} catch (error) {
  console.error(error.message, error.detail ?? "", error.where ?? "", error.position ?? "");
  process.exitCode = 1;
} finally {
  await db.close();
}
