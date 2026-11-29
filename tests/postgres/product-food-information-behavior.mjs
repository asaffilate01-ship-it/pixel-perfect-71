import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { asActor, createDatabase, id } from "./harness.mjs";
import { setupStripeCheckoutFixture } from "./stripe-checkout-fixture.mjs";
import { buildPublicMenuSql } from "../../deploy/mealdeck/public-menu.mjs";
import { buildPublicMenuReadSql } from "../../deploy/mealdeck/public-menu-read.mjs";

// Disposable data only. The native harness refuses nonempty or nonlocal DBs.
const db = await createDatabase(process.argv.includes("--native"), { uuid_ossp });
const scalar = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
let checks = 0;
async function check(label, action) {
  await action();
  console.log(`PASS product food information ${++checks}: ${label}`);
}

try {
  await db.exec('create schema extensions; create extension "uuid-ossp" with schema extensions');
  const f = await setupStripeCheckoutFixture(db);
  await db.exec(
    "create table auth.mfa_factors(id uuid primary key default gen_random_uuid(),user_id uuid not null,status text not null)",
  );
  await db.exec(buildPublicMenuSql());
  await db.exec(buildPublicMenuReadSql());
  const itemId = await scalar("select id from public.menu_items where tenant_id=$1 and sku=$2", [
    f.tenantId,
    f.ace.id,
  ]);
  const originalMenu = await scalar(
    "select pg_get_functiondef('public.mealdeck_public_menu()'::regprocedure)",
  );
  const originalItems = await scalar(
    "select jsonb_agg(to_jsonb(i) order by id) from public.menu_items i",
  );
  const sql = await readFile(
    new URL(
      "../../deploy/mealdeck/operations/20261129_product_food_information.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const signatures = {
    read: "public.mealdeck_ops_food_information(uuid,uuid,uuid)",
    save: "public.mealdeck_ops_save_food_information(uuid,uuid,uuid,bigint,text,jsonb,boolean,boolean)",
    public: "public.mealdeck_public_menu_with_food_information()",
  };
  const read = (user = f.owner, tenant = f.tenantId, location = f.locationId, item = itemId) =>
    asActor(db, user, () =>
      scalar("select public.mealdeck_ops_food_information($1,$2,$3)", [tenant, location, item]),
    );
  const save = (prior, document, reviewed = false, attested = false, user = f.owner) =>
    asActor(db, user, () =>
      scalar("select public.mealdeck_ops_save_food_information($1,$2,$3,$4,$5,$6::jsonb,$7,$8)", [
        f.tenantId,
        f.locationId,
        itemId,
        prior.revision,
        prior.basis,
        JSON.stringify(document),
        reviewed,
        attested,
      ]),
    );
  const publicMenu = () =>
    asActor(
      db,
      null,
      () => scalar("select public.mealdeck_public_menu_with_food_information()"),
      "anon",
    );
  const information = async () =>
    (await publicMenu()).items.find((row) => row.sku === f.ace.id)?.foodInformation;
  const document = {
    serving: "Synthetic portion",
    ingredients: "Synthetic wheat and milk ingredient fixture",
    contains: ["gluten_cereals", "milk"],
    mayContain: ["sesame"],
    crossContact: "Synthetic shared preparation assessment",
    evidence: "PRIVATE fixture supplier specification 123",
  };

  await check(
    "independent guard, repeatable additive install, unchanged original menu and explicit ACL/RLS",
    async () => {
      await db.exec("create schema dishbee_private");
      await assert.rejects(() => db.exec(sql), /wrong_installation/);
      await db.exec("rollback; drop schema dishbee_private");
      await db.exec(sql);
      await db.exec(sql);
      assert.equal(
        await scalar("select pg_get_functiondef('public.mealdeck_public_menu()'::regprocedure)"),
        originalMenu,
      );
      assert.deepEqual(
        await scalar("select jsonb_agg(to_jsonb(i) order by id) from public.menu_items i"),
        originalItems,
      );
      assert.equal(
        await scalar(
          "select relrowsecurity from pg_class where oid='mealdeck_private.product_food_information'::regclass",
        ),
        true,
      );
      assert.equal(
        await scalar(
          "select provolatile from pg_proc where oid='mealdeck_private.food_information_assert_scope(uuid,uuid,uuid,boolean)'::regprocedure",
        ),
        "v",
      );
      for (const role of ["anon", "authenticated", "service_role"]) {
        assert.equal(
          await scalar(
            "select has_table_privilege($1,'mealdeck_private.product_food_information','SELECT')",
            [role],
          ),
          false,
        );
        for (const [kind, signature] of Object.entries(signatures))
          assert.equal(
            await scalar("select has_function_privilege($1,$2,'EXECUTE')", [role, signature]),
            kind === "public" ? role !== "service_role" : role === "authenticated",
          );
      }
    },
  );

  await check(
    "unrecorded and draft data stay unknown publicly; draft save is audited",
    async () => {
      const prior = await read();
      assert.equal(prior.revision, 0);
      assert.equal(prior.status, "unreviewed");
      assert.deepEqual(await information(), { status: "unreviewed" });
      const draft = await save(prior, document);
      assert.equal(draft.revision, 1);
      assert.equal(draft.reviewedAt, null);
      assert.deepEqual(await information(), { status: "unreviewed" });
      const log = await scalar(
        "select next_value from public.mealdeck_ops_audit_log where action='menu.food_information.save' and entity_id=$1 order by id desc limit 1",
        [itemId],
      );
      assert.equal(log.document.evidence, document.evidence);
      assert.equal(log.reviewed, false);
    },
  );

  await check(
    "review requires human attestation, complete assessment and exact allergen groups",
    async () => {
      const prior = await read();
      await assert.rejects(() => save(prior, document, true, false), /food_information_invalid/);
      for (const bad of [
        { ...document, evidence: "" },
        { ...document, crossContact: "" },
        { ...document, ingredients: "" },
        { ...document, contains: ["made_up"] },
        { ...document, contains: ["milk", "milk"] },
        { ...document, mayContain: ["milk"] },
        { ...document, evidence: "bad\u202e hidden" },
        { ...document, evidence: null },
        { ...document, ingredients: "x".repeat(3001) },
        { ...document, unsupported: true },
      ])
        await assert.rejects(() => save(prior, bad, true, true), /food_information_invalid/);
      assert.equal((await read()).revision, prior.revision);
      const reviewed = await save(prior, document, true, true);
      assert.equal(reviewed.status, "reviewed");
      assert.ok(reviewed.reviewedAt);
    },
  );

  await check(
    "public projection exposes only current reviewed base fields, no private evidence or identity",
    async () => {
      const safe = await information();
      assert.equal(safe.status, "reviewed");
      assert.equal(safe.ingredients, document.ingredients);
      assert.deepEqual(safe.contains, document.contains);
      const output = JSON.stringify(await publicMenu());
      assert.ok(!output.includes("PRIVATE"));
      assert.ok(!output.includes(f.owner));
      assert.ok(!output.includes("basis"));
      assert.deepEqual(Object.keys(safe).sort(), [
        "contains",
        "crossContact",
        "ingredients",
        "mayContain",
        "reviewedAt",
        "serving",
        "status",
      ]);
    },
  );

  await check(
    "stale writers cannot overwrite a later review, while explicit draft withdraws approval",
    async () => {
      const prior = await read();
      const saved = await save(
        prior,
        { ...document, serving: "Reviewed fixture update" },
        true,
        true,
      );
      await assert.rejects(() => save(prior, document, true, true), /food_information_conflict/);
      assert.equal((await read()).revision, saved.revision);
      await save(saved, document, false, false);
      assert.deepEqual(await information(), { status: "unreviewed" });
    },
  );

  await check(
    "reviewed empty lists are deliberate records and retain assessed cross-contact information",
    async () => {
      const empty = { ...document, contains: [], mayContain: [] };
      await save(await read(), empty, true, true);
      assert.deepEqual((await information()).contains, []);
      assert.equal((await information()).status, "reviewed");
      assert.ok(!JSON.stringify(await information()).includes("allergen-free"));
    },
  );

  await check(
    "dish changes invalidate approval permanently through change then revert; price-only edits do not",
    async () => {
      const prior = await read();
      const name = await scalar("select name from public.menu_items where id=$1", [itemId]);
      await db.query("update public.menu_items set price_pence=price_pence+1 where id=$1", [
        itemId,
      ]);
      assert.equal((await read()).status, "reviewed");
      await db.query("update public.menu_items set name='Temporary fixture rename' where id=$1", [
        itemId,
      ]);
      assert.equal((await read()).status, "needs_review");
      await db.query("update public.menu_items set name=$2 where id=$1", [itemId, name]);
      assert.equal((await read()).status, "needs_review");
      assert.deepEqual(await information(), { status: "unreviewed" });
      await assert.rejects(() => save(prior, document, true, true), /food_information_conflict/);
    },
  );

  await check(
    "recipe and ingredient updates, including change then restore, require another explicit review",
    async () => {
      const ingredient = await asActor(db, f.owner, () =>
        scalar(
          "select public.mealdeck_ops_upsert_ingredient($1,null,'Synthetic ingredient','g',array['milk'],0)",
          [f.tenantId],
        ),
      );
      const lines = JSON.stringify([{ ingredientId: ingredient, quantity: 100, wastePercent: 0 }]);
      await asActor(db, f.owner, () =>
        scalar("select public.mealdeck_ops_save_recipe($1,$2,1,10,'Synthetic method',$3::jsonb)", [
          f.tenantId,
          itemId,
          lines,
        ]),
      );
      await save(await read(), document, true, true);
      await asActor(db, f.owner, () =>
        scalar(
          "select public.mealdeck_ops_upsert_ingredient($1,$2,'Synthetic ingredient','g',array['milk','sesame'],0)",
          [f.tenantId, ingredient],
        ),
      );
      assert.equal((await read()).status, "needs_review");
      await asActor(db, f.owner, () =>
        scalar(
          "select public.mealdeck_ops_upsert_ingredient($1,$2,'Synthetic ingredient','g',array['milk'],0)",
          [f.tenantId, ingredient],
        ),
      );
      assert.equal((await read()).status, "needs_review");
      assert.deepEqual(await information(), { status: "unreviewed" });
      await save(await read(), document, true, true);
      await asActor(db, f.owner, () =>
        scalar("select public.mealdeck_ops_save_recipe($1,$2,2,10,'Synthetic method',$3::jsonb)", [
          f.tenantId,
          itemId,
          lines,
        ]),
      );
      assert.equal((await read()).status, "needs_review");
    },
  );

  await check(
    "scope, active Auth, global write and enrolled MFA are independently enforced",
    async () => {
      await assert.rejects(() => read(f.customer), /food_information_forbidden/);
      await assert.rejects(() => read(f.owner, id(9999)), /food_information_forbidden/);
      await assert.rejects(() => read(f.owner, f.tenantId, id(9998)), /food_information_forbidden/);
      await db.query(
        "insert into public.mealdeck_ops_staff_access(user_id,tenant_id,location_id,role) values($1,$2,$3,'menu')",
        [f.otherCustomer, f.tenantId, f.locationId],
      );
      assert.ok(await read(f.otherCustomer));
      const baseline = await read();
      await assert.rejects(
        () => save(baseline, document, false, false, f.otherCustomer),
        /food_information_forbidden/,
      );
      await db.query("insert into auth.mfa_factors(user_id,status) values($1,'verified')", [
        f.owner,
      ]);
      await assert.rejects(() => read(), /mfa_required/);
      await db.exec('set request.jwt.claims=\'{"aal":"aal2"}\'');
      assert.ok(await read());
      await db.query("update auth.users set banned_until=now()+interval '1 day' where id=$1", [
        f.owner,
      ]);
      await assert.rejects(() => read(), /food_information_forbidden/);
      await db.query("update auth.users set banned_until=null where id=$1", [f.owner]);
      await db.exec("set request.jwt.claims='{}'");
      await db.query("delete from auth.mfa_factors where user_id=$1", [f.owner]);
    },
  );

  await check(
    "unpublished or out-of-stock products cannot leak food information through the public projection",
    async () => {
      await save(await read(), document, true, true);
      await db.query(
        "update public.menu_item_channel_rules set visible=false where menu_item_id=$1 and location_id=$2",
        [itemId, f.locationId],
      );
      assert.equal(await information(), undefined);
      await db.query(
        "update public.menu_item_channel_rules set visible=true where menu_item_id=$1 and location_id=$2",
        [itemId, f.locationId],
      );
      assert.equal((await information()).status, "reviewed");
    },
  );

  if (db.native)
    await check(
      "two concurrent saves with one revision produce one saved record and one conflict",
      async () => {
        const prior = await read();
        const clients = await Promise.all(
          [1, 2].map(async () => {
            const client = new pg.Client(db.config);
            await client.connect();
            return client;
          }),
        );
        try {
          for (const client of clients) {
            await client.query("set role authenticated");
            await client.query("select set_config('request.jwt.claim.sub',$1,false)", [f.owner]);
          }
          const results = await Promise.allSettled(
            clients.map((client, index) =>
              client.query(
                "select public.mealdeck_ops_save_food_information($1,$2,$3,$4,$5,$6::jsonb,true,true)",
                [
                  f.tenantId,
                  f.locationId,
                  itemId,
                  prior.revision,
                  prior.basis,
                  JSON.stringify({ ...document, serving: `Concurrent ${index}` }),
                ],
              ),
            ),
          );
          assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
          const rejected = results.find((result) => result.status === "rejected");
          assert.match(rejected.reason.message, /food_information_conflict/);
          assert.equal((await read()).revision, prior.revision + 1);
        } finally {
          await Promise.all(clients.map((client) => client.end()));
        }
      },
    );
  if (db.native)
    await check(
      "authority revoked while a save waits on the product row prevents writes and audit",
      async () => {
        const prior = await read();
        const before = await scalar(
          "select to_jsonb(f) from mealdeck_private.product_food_information f where item_id=$1",
          [itemId],
        );
        const auditCount = await scalar(
          "select count(*)::int from public.mealdeck_ops_audit_log where action='menu.food_information.save' and entity_id=$1",
          [itemId],
        );
        const blocker = new pg.Client(db.config),
          writer = new pg.Client(db.config);
        try {
          await Promise.all([blocker.connect(), writer.connect()]);
          await blocker.query("begin");
          await blocker.query("select 1 from public.menu_items where id=$1 for update", [itemId]);
          await writer.query("set role authenticated");
          await writer.query("select set_config('request.jwt.claim.sub',$1,false)", [f.owner]);
          const pid = (await writer.query("select pg_backend_pid() pid")).rows[0].pid;
          const waiting = writer
            .query(
              "select public.mealdeck_ops_save_food_information($1,$2,$3,$4,$5,$6::jsonb,true,true)",
              [
                f.tenantId,
                f.locationId,
                itemId,
                prior.revision,
                prior.basis,
                JSON.stringify({ ...document, serving: "Revoked waiting save" }),
              ],
            )
            .then(
              (value) => ({ value }),
              (error) => ({ error }),
            );
          let blocked = false;
          for (let attempt = 0; attempt < 100; attempt++) {
            blocked =
              (
                await db.query(
                  "select wait_event_type='Lock' as blocked from pg_stat_activity where pid=$1",
                  [pid],
                )
              ).rows[0]?.blocked === true;
            if (blocked) break;
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          assert.equal(
            blocked,
            true,
            "writer must pass its first scope check and wait on the product lock",
          );
          await db.query(
            "update public.mealdeck_ops_staff_access set enabled=false where user_id=$1",
            [f.owner],
          );
          await blocker.query("commit");
          const outcome = await waiting;
          assert.match(outcome.error?.message ?? "", /food_information_forbidden/);
          assert.equal(outcome.error?.code, "42501");
          assert.deepEqual(
            await scalar(
              "select to_jsonb(f) from mealdeck_private.product_food_information f where item_id=$1",
              [itemId],
            ),
            before,
          );
          assert.equal(
            await scalar(
              "select count(*)::int from public.mealdeck_ops_audit_log where action='menu.food_information.save' and entity_id=$1",
              [itemId],
            ),
            auditCount,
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
  console.log(
    `PASS ${checks} product food information behavior groups (${db.native ? "native PostgreSQL" : "PGlite"})`,
  );
} catch (error) {
  console.error(error.message, error.detail ?? "", error.where ?? "", error.position ?? "");
  process.exitCode = 1;
} finally {
  await db.close();
}
