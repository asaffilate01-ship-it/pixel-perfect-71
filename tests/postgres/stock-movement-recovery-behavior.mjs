import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { asActor, createDatabase, id } from "./harness.mjs";
import { setupStripeCheckoutFixture } from "./stripe-checkout-fixture.mjs";
import { stockMovementConcurrency } from "./stock-movement-recovery-concurrency.mjs";
import { buildPublicMenuSql } from "../../deploy/mealdeck/public-menu.mjs";
import { buildPublicMenuReadSql } from "../../deploy/mealdeck/public-menu-read.mjs";

// Real independent schema in a disposable database. Native mode retains the
// explicit empty-localhost harness guard. No live project/provider is accessed.
const db = await createDatabase(process.argv.includes("--native"), { uuid_ossp });
const scalar = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
let sequence = 12000,
  checks = 0;
const next = () => id(++sequence);
async function check(label, action) {
  await action();
  console.log(`PASS stock movement ${++checks}: ${label}`);
}
try {
  await db.exec('create schema extensions; create extension "uuid-ossp" with schema extensions');
  const f = await setupStripeCheckoutFixture(db);
  await db.exec(
    "create table auth.mfa_factors(id uuid primary key,user_id uuid not null references auth.users(id),status text not null); revoke all on auth.mfa_factors from public,anon,authenticated,service_role; set timezone='UTC'",
  );
  const ingredient = async (name = "Synthetic stock ingredient", unit = "g") =>
    scalar(
      "insert into public.mealdeck_ops_ingredients(tenant_id,name,base_unit) values($1,$2,$3) returning id",
      [f.tenantId, name, unit],
    );
  const ingredientId = await ingredient();
  const source = (selected = ingredientId) =>
    scalar(
      "select jsonb_build_object('name',name,'unit',base_unit,'updatedAt',updated_at) from public.mealdeck_ops_ingredients where id=$1",
      [selected],
    );
  const api = (client, actor, name, args, role = "authenticated") =>
    asActor(
      client,
      actor,
      async () =>
        Object.values(
          (
            await client.query(
              `select public.${name}(${args.map((_, index) => "$" + (index + 1)).join(",")})`,
              args,
            )
          ).rows[0],
        )[0],
      role,
    );
  const record = async (requestId, changes = {}, actor = f.owner, client = db) =>
    api(client, actor, "mealdeck_ops_record_stock_v2", [
      changes.tenant ?? f.tenantId,
      changes.location ?? f.locationId,
      requestId,
      changes.ingredient ?? ingredientId,
      Object.hasOwn(changes, "delta") ? changes.delta : "125",
      changes.reason ?? "purchase",
      changes.note ?? "Synthetic movement reference",
      JSON.stringify(
        Object.hasOwn(changes, "source")
          ? changes.source
          : await source(changes.ingredient ?? ingredientId),
      ),
    ]);
  const status = (request, close = false, actor = f.owner, client = db, location = f.locationId) =>
    api(client, actor, "mealdeck_ops_stock_request_status", [f.tenantId, location, request, close]);
  const list = (selected = ingredientId, actor = f.owner, location = f.locationId) =>
    api(db, actor, "mealdeck_ops_stock_movement_list", [f.tenantId, location, selected]);
  const countMovements = () =>
    scalar("select count(*)::int from public.mealdeck_ops_stock_movements");
  const countRequests = () =>
    scalar("select count(*)::int from mealdeck_private.stock_movement_requests");
  const auditCount = (entity) =>
    scalar(
      "select count(*)::int from public.mealdeck_ops_audit_log where entity_id=$1 and action like 'inventory.stock_%'",
      [entity],
    );
  const oldSignature = "public.mealdeck_ops_record_stock(uuid,uuid,uuid,numeric,text,text)";
  const oldDefinition = await scalar("select pg_get_functiondef($1::regprocedure)", [oldSignature]);
  const legacyMovement = await api(db, f.owner, "mealdeck_ops_record_stock", [
    f.tenantId,
    f.locationId,
    ingredientId,
    "1.234",
    "purchase",
    "Legacy\nreference",
  ]);
  const originalMovement = await scalar(
    "select to_jsonb(m) from public.mealdeck_ops_stock_movements m where id=$1",
    [legacyMovement],
  );
  const operation = await readFile(
    new URL(
      "../../deploy/mealdeck/operations/20261129_stock_movement_recovery.sql",
      import.meta.url,
    ),
    "utf8",
  );

  await check(
    "independent guard, repeatable installation, unchanged history and revoked blind legacy execution",
    async () => {
      await db.exec("create schema dishbee_private");
      await assert.rejects(() => db.exec(operation), /wrong_installation/);
      await db.exec("rollback; drop schema dishbee_private");
      await assert.rejects(() => db.exec(operation), /ingredient_guard_required/);
      await db.exec("rollback");
      await db.exec(buildPublicMenuSql());
      await db.exec(buildPublicMenuReadSql());
      for (const name of [
        "20261129_product_food_information.sql",
        "20261129_ingredient_provenance.sql",
      ])
        await db.exec(
          await readFile(
            new URL("../../deploy/mealdeck/operations/" + name, import.meta.url),
            "utf8",
          ),
        );
      await db.exec(operation);
      await db.exec(operation);
      assert.equal(
        await scalar("select pg_get_functiondef($1::regprocedure)", [oldSignature]),
        oldDefinition,
      );
      assert.deepEqual(
        await scalar("select to_jsonb(m) from public.mealdeck_ops_stock_movements m where id=$1", [
          legacyMovement,
        ]),
        originalMovement,
      );
      assert.equal(
        await scalar(
          "select relrowsecurity from pg_class where oid='mealdeck_private.stock_movement_requests'::regclass",
        ),
        true,
      );
      assert.equal(
        await scalar(
          "select provolatile from pg_proc where oid='mealdeck_private.stock_movement_assert_scope(uuid,uuid,boolean)'::regprocedure",
        ),
        "v",
      );
      for (const role of ["anon", "authenticated", "service_role"]) {
        for (const signature of [
          "public.mealdeck_ops_stock_movement_list(uuid,uuid,uuid)",
          "public.mealdeck_ops_record_stock_v2(uuid,uuid,uuid,uuid,text,text,text,jsonb)",
          "public.mealdeck_ops_stock_request_status(uuid,uuid,uuid,boolean)",
        ])
          assert.equal(
            await scalar("select has_function_privilege($1,$2,'EXECUTE')", [role, signature]),
            role === "authenticated",
          );
        for (const signature of [
          oldSignature,
          "mealdeck_private.stock_movement_assert_scope(uuid,uuid,boolean)",
          "mealdeck_private.stock_movement_request_result(uuid,uuid,uuid,uuid)",
        ])
          assert.equal(
            await scalar("select has_function_privilege($1,$2,'EXECUTE')", [role, signature]),
            false,
          );
        for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE"])
          assert.equal(
            await scalar(
              "select has_table_privilege($1,'mealdeck_private.stock_movement_requests',$2)",
              [role, privilege],
            ),
            false,
          );
      }
      await assert.rejects(
        () =>
          api(db, f.owner, "mealdeck_ops_record_stock", [
            f.tenantId,
            f.locationId,
            ingredientId,
            1,
            "purchase",
            "blocked old client",
          ]),
        /permission denied/,
      );
    },
  );

  await check(
    "integer text records exact thousandths and preserves all movement signs",
    async () => {
      for (const [delta, reason] of [
        ["1", "purchase"],
        ["1000000000", "opening"],
        ["-1000000000", "production"],
        ["-1", "waste"],
        ["1", "transfer_in"],
        ["-1", "transfer_out"],
        ["-1", "adjustment"],
        ["1", "adjustment"],
      ]) {
        const result = await record(next(), { delta, reason });
        assert.equal(result.movement.deltaThousandths, Number(delta));
        assert.deepEqual(result.movement.snapshot, await source());
        assert.equal(
          await scalar(
            "select (delta_qty*1000)::bigint::text from public.mealdeck_ops_stock_movements where id=$1",
            [result.movement.movementId],
          ),
          delta,
        );
      }
    },
  );

  await check(
    "malformed, rounded, out-of-range and wrong-direction inputs never create a request or movement",
    async () => {
      const before = [await countMovements(), await countRequests()];
      for (const delta of [
        null,
        "",
        "0",
        "-0",
        "01",
        "+1",
        "1.0",
        "0.001",
        "1e3",
        "NaN",
        "Infinity",
        "1,000",
        "1000000001",
        "-1000000001",
        "9999999999999999999999",
      ])
        await assert.rejects(() => record(next(), { delta }), /invalid_movement/);
      for (const [reason, delta] of [
        ["purchase", "-1"],
        ["opening", "-1"],
        ["transfer_in", "-1"],
        ["production", "1"],
        ["waste", "1"],
        ["transfer_out", "1"],
        ["fake", "1"],
      ])
        await assert.rejects(() => record(next(), { reason, delta }), /invalid_movement/);
      for (const note of ["x".repeat(301), "line\nbreak", "hidden\u202etext"])
        await assert.rejects(() => record(next(), { note }), /invalid_movement/);
      for (const expected of [
        null,
        {},
        { ...(await source()), extra: true },
        { ...(await source()), unit: "kg" },
      ])
        await assert.rejects(() => record(next(), { source: expected }), /invalid_movement/);
      assert.deepEqual([await countMovements(), await countRequests()], before);
    },
  );

  let original, originalRequest, originalSource;
  await check(
    "lost reply retry returns one movement and audit and rejects changed details",
    async () => {
      originalRequest = next();
      originalSource = await source();
      original = await record(originalRequest, { source: originalSource });
      assert.deepEqual(await record(originalRequest, { source: originalSource }), original);
      assert.equal(await auditCount(original.movement.movementId), 1);
      assert.equal(
        (await status(originalRequest, true)).movement.movementId,
        original.movement.movementId,
      );
      for (const changes of [
        { delta: "126" },
        { note: "changed reference" },
        { source: { ...originalSource, unit: "ml" } },
        { source: { ...originalSource, name: "Changed source" } },
      ])
        await assert.rejects(
          () => record(originalRequest, { source: originalSource, ...changes }),
          /request_conflict/,
        );
      assert.equal(await auditCount(original.movement.movementId), 1);
    },
  );

  await check(
    "archival and rename never reinterpret recorded snapshots or allow stale new entry",
    async () => {
      await db.query(
        "update public.mealdeck_ops_ingredients set active=false,name='Archived synthetic stock',updated_at=clock_timestamp() where id=$1",
        [ingredientId],
      );
      assert.deepEqual(await record(originalRequest, { source: originalSource }), original);
      assert.deepEqual(await status(originalRequest), original);
      const history = await list();
      assert.equal(history.ingredient.active, false);
      assert.deepEqual(
        history.rows.find((row) => row.movementId === original.movement.movementId).snapshot,
        originalSource,
      );
      await assert.rejects(
        () => record(next(), { source: originalSource }),
        /ingredient_unavailable/,
      );
      await db.query(
        "update public.mealdeck_ops_ingredients set active=true,updated_at=clock_timestamp() where id=$1",
        [ingredientId],
      );
      await assert.rejects(() => record(next(), { source: originalSource }), /ingredient_changed/);
      const fresh = await record(next());
      assert.equal(fresh.movement.snapshot.name, "Archived synthetic stock");
      assert.equal(original.movement.snapshot.name, "Synthetic stock ingredient");
    },
  );

  await check(
    "status is read-only and closure retains one tombstone against delayed saves",
    async () => {
      const request = next(),
        before = await countMovements();
      assert.equal((await status(request)).state, "not_recorded");
      assert.equal(
        await scalar(
          "select count(*)::int from mealdeck_private.stock_movement_requests where request_id=$1",
          [request],
        ),
        0,
      );
      assert.equal((await status(request, true)).state, "closed");
      assert.equal((await status(request, true)).state, "closed");
      await assert.rejects(() => record(request), /request_conflict/);
      assert.equal(await auditCount(request), 1);
      assert.equal(await countMovements(), before);
    },
  );

  await check(
    "history gives explicit full count/latest100 and preserves unknown legacy name/unit",
    async () => {
      const legacy = (await list()).rows.find((row) => row.movementId === legacyMovement);
      assert.equal(legacy.snapshot, null);
      assert.equal(legacy.note, "Legacy\nreference");
      const many = await ingredient("Synthetic history ingredient", "ml");
      await db.query(
        "insert into public.mealdeck_ops_stock_movements(tenant_id,location_id,ingredient_id,delta_qty,reason,note) select $1,$2,$3,0.001,'purchase','Historical '||n from generate_series(1,101) n",
        [f.tenantId, f.locationId, many],
      );
      const history = await list(many);
      assert.equal(history.count, 101);
      assert.equal(history.limit, 100);
      assert.equal(history.truncated, true);
      assert.equal(history.rows.length, 100);
      assert.ok(history.rows.every((row) => row.snapshot === null && row.deltaThousandths === 1));
      assert.equal(Object.hasOwn(history, "balance"), false);
      const otherLocation = await scalar(
        "insert into public.tenant_locations(tenant_id,name,slug) values($1,'Other stock kitchen','other-stock-kitchen') returning id",
        [f.tenantId],
      );
      assert.equal((await list(many, f.owner, otherLocation)).count, 0);
    },
  );

  await check(
    "current scoped read/write, verified Auth and enrolled MFA protect every RPC",
    async () => {
      const reader = next();
      await db.query(
        "insert into auth.users(id,email,email_confirmed_at) values($1,'stock-reader@example.invalid',now())",
        [reader],
      );
      await db.query(
        "insert into public.mealdeck_ops_staff_access(tenant_id,location_id,user_id,role,grant_permissions) values($1,$2,$3,'viewer',array['inventory.read'])",
        [f.tenantId, f.locationId, reader],
      );
      assert.equal((await list(ingredientId, reader)).tenantId, f.tenantId);
      const unlisted = await ingredient("Synthetic unlisted ingredient");
      assert.equal((await list(unlisted)).ingredient.ingredientId, unlisted);
      await assert.rejects(() => list(unlisted, reader), /forbidden/);
      await assert.rejects(() => record(next(), {}, reader), /forbidden/);
      await assert.rejects(() => status(originalRequest, false, reader), /forbidden/);
      await db.query(
        "update public.mealdeck_ops_staff_access set grant_permissions=array['inventory.read','inventory.write'] where user_id=$1",
        [reader],
      );
      await assert.rejects(
        async () =>
          record(next(), { ingredient: unlisted, source: await source(unlisted) }, reader),
        /forbidden/,
      );
      const localRequest = next(),
        localSource = await source();
      const localMovement = await record(localRequest, { source: localSource }, reader);
      await db.query("update public.mealdeck_ops_ingredients set active=false where id=$1", [
        ingredientId,
      ]);
      assert.deepEqual(await status(localRequest, false, reader), localMovement);
      assert.deepEqual(await record(localRequest, { source: localSource }, reader), localMovement);
      await assert.rejects(
        () => record(next(), { source: localSource }, reader),
        /ingredient_unavailable/,
      );
      await db.query("update public.mealdeck_ops_ingredients set active=true where id=$1", [
        ingredientId,
      ]);
      await db.query(
        "insert into public.mealdeck_ops_staff_access(tenant_id,user_id,role) values($1,$2,'owner')",
        [f.tenantId, f.otherCustomer],
      );
      const unrelatedActor = await status(originalRequest, false, f.otherCustomer);
      assert.equal(unrelatedActor.state, "not_recorded");
      assert.equal(unrelatedActor.actorId, f.otherCustomer);
      assert.equal(unrelatedActor.movement, null);
      assert.equal((await status(originalRequest, true, f.otherCustomer)).state, "closed");
      assert.equal((await status(originalRequest)).state, "recorded");
      await db.query("delete from public.mealdeck_ops_staff_access where user_id=$1", [
        f.otherCustomer,
      ]);
      await assert.rejects(() => list(ingredientId, f.customer), /forbidden/);
      await assert.rejects(() => list(ingredientId, reader, next()), /forbidden/);
      await assert.rejects(() => record(next(), { tenant: next() }), /forbidden/);
      await assert.rejects(
        () => record(next(), { ingredient: next(), source: originalSource }),
        /ingredient_unavailable/,
      );
      for (const patch of [
        "email_confirmed_at=null",
        "is_anonymous=true",
        "deleted_at=now()",
        "banned_until=now()+interval '1 hour'",
      ]) {
        await db.query(`update auth.users set ${patch} where id=$1`, [f.owner]);
        await assert.rejects(() => list(), /forbidden/);
        await assert.rejects(() => status(originalRequest), /forbidden/);
        await db.query(
          "update auth.users set email_confirmed_at=now(),is_anonymous=false,deleted_at=null,banned_until=null where id=$1",
          [f.owner],
        );
      }
      await db.query("insert into auth.mfa_factors(id,user_id,status) values($1,$2,'verified')", [
        next(),
        f.owner,
      ]);
      await assert.rejects(() => list(), /mfa_required/);
      await assert.rejects(() => status(originalRequest), /mfa_required/);
      await db.exec('set request.jwt.claims=\'{"aal":"aal2"}\'');
      assert.equal((await status(originalRequest)).state, "recorded");
      await db.exec("set request.jwt.claims='{}'");
      await db.query("delete from auth.mfa_factors where user_id=$1", [f.owner]);
      await db.query("update public.mealdeck_ops_staff_access set enabled=false where user_id=$1", [
        f.owner,
      ]);
      await assert.rejects(() => record(originalRequest, { source: originalSource }), /forbidden/);
      await assert.rejects(() => status(originalRequest), /forbidden/);
      await db.query("update public.mealdeck_ops_staff_access set enabled=true where user_id=$1", [
        f.owner,
      ]);
    },
  );

  await check(
    "inactive kitchen blocks new movements but preserves currently authorised recovery",
    async () => {
      await db.query("update public.tenant_locations set active=false where id=$1", [f.locationId]);
      assert.equal((await list()).locationActive, false);
      await assert.rejects(() => record(next()), /ingredient_unavailable/);
      assert.deepEqual(await record(originalRequest, { source: originalSource }), original);
      assert.deepEqual(await status(originalRequest), original);
      await db.query("update public.tenant_locations set active=true where id=$1", [f.locationId]);
    },
  );

  await check(
    "audit failure atomically rolls back movement/request and closure tombstone",
    async () => {
      const request = next(),
        closed = next(),
        before = [await countMovements(), await countRequests()];
      await db.exec(
        "create function mealdeck_private.stock_test_fail_audit() returns trigger language plpgsql as $$ begin raise exception 'stock_fixture_audit_failure'; end $$; create trigger stock_test_audit_failure before insert on public.mealdeck_ops_audit_log for each row when(new.action like 'inventory.stock_%') execute function mealdeck_private.stock_test_fail_audit()",
      );
      await assert.rejects(() => record(request), /stock_fixture_audit_failure/);
      await assert.rejects(() => status(closed, true), /stock_fixture_audit_failure/);
      assert.deepEqual([await countMovements(), await countRequests()], before);
      await db.exec(
        "drop trigger stock_test_audit_failure on public.mealdeck_ops_audit_log; drop function mealdeck_private.stock_test_fail_audit()",
      );
    },
  );

  if (db.native)
    await stockMovementConcurrency(
      db,
      { ...f, ingredientId, next, source, ingredient, record, status, scalar, auditCount },
      check,
    );
  console.log(
    `Stock movement recovery: ${checks} groups passed (${db.native ? "native PostgreSQL" : "PGlite; concurrency requires --native"}).`,
  );
} catch (error) {
  console.error("Stock movement verification failed:", error.message, error.where ?? "");
  process.exitCode = 1;
} finally {
  await db.close();
}
