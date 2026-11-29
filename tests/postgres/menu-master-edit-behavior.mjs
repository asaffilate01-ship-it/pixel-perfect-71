import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { asActor, createDatabase, id } from "./harness.mjs";
import { setupStripeCheckoutFixture } from "./stripe-checkout-fixture.mjs";
import { menuMasterEditConcurrency } from "./menu-master-edit-concurrency.mjs";

const db = await createDatabase(process.argv.includes("--native"));
let checks = 0;
const operation = await readFile(
  new URL("../../deploy/mealdeck/operations/20261129_menu_master_edit_guard.sql", import.meta.url),
  "utf8",
);
const signature =
  "public.mealdeck_ops_update_menu_item_checked(uuid,uuid,text,text,integer,boolean,jsonb)";
async function check(label, action) {
  try {
    await action();
    console.log(`PASS menu master edit ${++checks}: ${label}`);
  } catch (error) {
    console.error(`FAIL menu master edit: ${label}: ${error.message}`, error.where ?? "");
    throw error;
  }
}
try {
  const f = await setupStripeCheckoutFixture(db);
  await db.exec(
    "create table auth.mfa_factors(id uuid primary key,user_id uuid not null references auth.users(id),status text not null); revoke all on auth.mfa_factors from public,anon,authenticated,service_role;",
  );
  const scalar = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
  const itemId = await scalar("select id from public.menu_items where tenant_id=$1 and sku=$2", [
    f.tenantId,
    f.line.sku,
  ]);
  const current = async (selected = itemId) =>
    scalar(
      "select jsonb_build_object('name',name,'description',description,'price_pence',price_pence,'active',active) from public.menu_items where id=$1",
      [selected],
    );
  const auditCount = async () =>
    Number(
      await scalar(
        "select count(*) from public.mealdeck_ops_audit_log where entity_id=$1 and action='menu.update'",
        [itemId],
      ),
    );
  const call = (
    before,
    next = before,
    { actor = f.owner, tenant = f.tenantId, selected = itemId, role = "authenticated" } = {},
  ) =>
    asActor(
      db,
      actor,
      () =>
        scalar("select public.mealdeck_ops_update_menu_item_checked($1,$2,$3,$4,$5,$6,$7::jsonb)", [
          tenant,
          selected,
          next.name,
          next.description,
          next.price_pence,
          next.active,
          JSON.stringify(before),
        ]),
      role,
    );
  const legacyBefore = await scalar(
    "select pg_get_functiondef('public.mealdeck_ops_update_menu_item(uuid,uuid,text,text,integer,boolean)'::regprocedure)",
  );

  await check(
    "repeatable additive installation, exact grants and preserved legacy function",
    async () => {
      await db.exec(operation);
      await db.exec(operation);
      assert.equal(
        await scalar(
          "select pg_get_functiondef('public.mealdeck_ops_update_menu_item(uuid,uuid,text,text,integer,boolean)'::regprocedure)",
        ),
        legacyBefore,
      );
      for (const role of ["anon", "authenticated", "service_role"]) {
        assert.equal(
          await scalar("select has_function_privilege($1,$2,'EXECUTE')", [role, signature]),
          role === "authenticated",
        );
        assert.equal(
          await scalar(
            "select has_function_privilege($1,'mealdeck_private.menu_master_assert_write(uuid)','EXECUTE')",
            [role],
          ),
          false,
        );
        assert.equal(
          await scalar("select has_table_privilege($1,'public.menu_items','UPDATE')", [role]),
          false,
        );
      }
    },
  );

  await check("installation and runtime refuse a Dishbee database", async () => {
    await db.exec("create schema dishbee_private");
    try {
      await assert.rejects(() => db.exec(operation), /wrong_installation/);
      await db.exec("rollback");
      const before = await current();
      await assert.rejects(() => call(before), /forbidden/);
    } finally {
      await db.exec("rollback; drop schema dishbee_private");
    }
  });

  await check(
    "edits persist the exact intended values through the original validator and audit",
    async () => {
      const before = await current();
      const audit = await auditCount();
      const unrelated = await scalar(
        "select jsonb_build_object('sku',sku,'allergens',allergens,'brand_id',brand_id,'category_id',category_id) from public.menu_items where id=$1",
        [itemId],
      );
      const next = {
        ...before,
        name: "Reviewed fixture dish",
        description: "Exact revised details",
        price_pence: before.price_pence + 25,
      };
      const result = await call(before, { ...next, name: "  Reviewed fixture dish  " });
      assert.deepEqual(result, { version: 1, tenantId: f.tenantId, itemId, saved: next });
      assert.deepEqual(await current(), next);
      assert.equal(await auditCount(), audit + 1);
      assert.deepEqual(
        await scalar(
          "select jsonb_build_object('sku',sku,'allergens',allergens,'brand_id',brand_id,'category_id',category_id) from public.menu_items where id=$1",
          [itemId],
        ),
        unrelated,
      );
    },
  );

  await check(
    "every reviewed field conflicts atomically without changing the row or audit",
    async () => {
      const before = await current(),
        audit = await auditCount();
      for (const wrong of [
        { ...before, name: "Older name" },
        { ...before, description: "Older details" },
        { ...before, price_pence: before.price_pence + 1 },
        { ...before, active: !before.active },
      ])
        await assert.rejects(() => call(wrong, { ...before, active: false }), /menu_item_conflict/);
      assert.deepEqual(await current(), before);
      assert.equal(await auditCount(), audit);
      // The independent schema requires a nonnull description. An expected null
      // must still not silently match an actual empty description.
      await db.query("update public.menu_items set description='' where id=$1", [itemId]);
      const emptyBefore = await current();
      await assert.rejects(() => call({ ...emptyBefore, description: null }), /menu_item_conflict/);
      assert.equal((await call(emptyBefore)).saved.description, "");
    },
  );

  await check("missing/extra/incorrect expected fields cannot authorize a write", async () => {
    const before = await current(),
      audit = await auditCount();
    for (const invalid of [
      null,
      false,
      0,
      "unexpected",
      [],
      {},
      { ...before, extra: true },
      { ...before, name: null },
      { ...before, description: 1 },
      { ...before, price_pence: "100" },
      { ...before, price_pence: "not a number" },
      { ...before, price_pence: -1 },
      { ...before, price_pence: 1.5 },
      { ...before, price_pence: 1_000_001 },
      { ...before, active: null },
      { name: before.name, price_pence: before.price_pence, active: before.active },
    ])
      await assert.rejects(() => call(invalid, before), /expected_invalid/);
    assert.deepEqual(await current(), before);
    assert.equal(await auditCount(), audit);
  });

  const localEditor = id(71001),
    denied = id(71002),
    disabled = id(71003),
    editor = id(71004);
  for (const actor of [localEditor, denied, disabled, editor])
    await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [
      actor,
      `menu-master-${actor}@example.invalid`,
    ]);
  for (const [actor, location, enabled, denials] of [
    [localEditor, f.locationId, true, []],
    [denied, null, true, ["menu.write"]],
    [disabled, null, false, []],
    [editor, null, true, []],
  ])
    await db.query(
      "insert into public.mealdeck_ops_staff_access(tenant_id,location_id,user_id,role,enabled,deny_permissions) values($1,$2,$3,'menu',$4,$5)",
      [f.tenantId, location, actor, enabled, denials],
    );
  await check(
    "global permission and current authenticated identity are checked on each call",
    async () => {
      const before = await current();
      for (const actor of [null, f.customer, f.unverified, localEditor, denied, disabled])
        await assert.rejects(() => call(before, before, { actor }), /forbidden/);
      for (const role of ["anon", "service_role"])
        await assert.rejects(() => call(before, before, { role }), /permission denied/);
      for (const column of ["deleted_at", "banned_until"]) {
        await db.query(`update auth.users set ${column}=now()+interval '1 hour' where id=$1`, [
          editor,
        ]);
        await assert.rejects(() => call(before, before, { actor: editor }), /forbidden/);
        await db.query(`update auth.users set ${column}=null where id=$1`, [editor]);
      }
      await db.query("update auth.users set is_anonymous=true where id=$1", [editor]);
      await assert.rejects(() => call(before, before, { actor: editor }), /forbidden/);
      await db.query("update auth.users set is_anonymous=false where id=$1", [editor]);
      assert.equal(
        (await call(before, { ...before, name: "Global menu editor saved" }, { actor: editor }))
          .saved.name,
        "Global menu editor saved",
      );
      await assert.rejects(() => call(before, before, { tenant: id(79999) }), /forbidden/);
      await assert.rejects(() => call(before, before, { selected: id(79998) }), /not_found/);
    },
  );

  await check(
    "enrolled MFA uses Auth-owned factors and signed AAL, never user metadata",
    async () => {
      const before = await current();
      await db.query("insert into auth.mfa_factors(id,user_id,status) values($1,$2,'verified')", [
        id(72001),
        f.owner,
      ]);
      await db.query('update auth.users set raw_user_meta_data=\'{"aal":"aal2"}\' where id=$1', [
        f.owner,
      ]);
      await assert.rejects(() => call(before), /mfa_required/);
      await db.query("select set_config('request.jwt.claims','{\"aal\":\"aal2\"}',false)");
      assert.equal((await call(before)).saved.name, before.name);
      await db.query("select set_config('request.jwt.claims','{}',false)");
      await db.query("delete from auth.mfa_factors where user_id=$1", [f.owner]);
    },
  );

  await check(
    "legacy value and station-activation validators still reject invalid writes",
    async () => {
      const before = await current(),
        audit = await auditCount();
      for (const next of [
        { ...before, name: " " },
        { ...before, price_pence: -1 },
        { ...before, price_pence: 1000001 },
        { ...before, description: "x".repeat(2001) },
        { ...before, active: null },
      ])
        await assert.rejects(() => call(before, next), /invalid_menu_item/);
      assert.deepEqual(await current(), before);
      assert.equal(await auditCount(), audit);
      const category = (
        await db.query("select brand_id,category_id from public.menu_items where id=$1", [itemId])
      ).rows[0];
      const draft = await asActor(db, f.owner, () =>
        scalar(
          "select public.mealdeck_ops_create_menu_item($1,$2,$3,'Unrouted fixture draft','',100)",
          [f.tenantId, category.brand_id, category.category_id],
        ),
      );
      const baseline = await current(draft);
      await assert.rejects(
        () => call(baseline, { ...baseline, active: true }, { selected: draft }),
        /station_route_required/,
      );
      assert.equal((await current(draft)).active, false);
      assert.equal(
        await scalar("select sku is null from public.menu_items where id=$1", [draft]),
        true,
      );
    },
  );

  await check("audit failure rolls the product write back with its transaction", async () => {
    const before = await current(),
      audit = await auditCount();
    await db.exec(
      "create function mealdeck_private.menu_master_test_fail_audit() returns trigger language plpgsql as $$ begin raise exception 'fixture_audit_failure'; end $$; create trigger menu_master_test_audit_failure before insert on public.mealdeck_ops_audit_log for each row when(new.action='menu.update') execute function mealdeck_private.menu_master_test_fail_audit();",
    );
    await assert.rejects(
      () => call(before, { ...before, name: "Must roll back" }),
      /fixture_audit_failure/,
    );
    await db.exec(
      "drop trigger menu_master_test_audit_failure on public.mealdeck_ops_audit_log; drop function mealdeck_private.menu_master_test_fail_audit();",
    );
    assert.deepEqual(await current(), before);
    assert.equal(await auditCount(), audit);
  });

  if (db.native) await menuMasterEditConcurrency(db, { ...f, itemId, current, auditCount }, check);
  console.log(
    `PASS ${checks} menu master edit behavior groups${db.native ? " with native concurrency" : "; native concurrency runs in CI"}`,
  );
} finally {
  await db.close();
}
