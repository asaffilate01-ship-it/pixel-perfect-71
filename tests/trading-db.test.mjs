import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import test from "node:test";
test("Luton trading gate, permissions, audits, stale releases and auto expiry", async () => {
  const db = new PGlite();
  try {
    const tenant = "11111111-1111-4111-a111-111111111111",
      location = "a0ba64ac-e268-44d3-8345-fce8d24999b6";
    await db.exec(`
 create schema mealdeck_private;create schema mealdeck_ops_private;
 create function mealdeck_ops_private.can(uuid,uuid,text) returns boolean language sql as $$select true$$;
 create table mealdeck_private.installation(singleton boolean,profile text);
 insert into mealdeck_private.installation values(true,'mealdeck-independent-v1');
 create table orders(id uuid primary key,tenant_id uuid,location_id uuid,fulfilment text,payment_status text,status text,paid_at timestamptz,unique(tenant_id,location_id,id));
 create table order_items(tenant_id uuid,order_id uuid,quantity int,menu_item_id uuid);
 create table menu_items(tenant_id uuid,id uuid,sku text,active boolean);
 create role anon;create role authenticated;create role service_role;create schema auth;
 create function auth.role() returns text language sql as $$ select current_setting('test.role') $$;
 create function auth.uid() returns uuid language sql as $$ select case when auth.role()='authenticated' then '${tenant}'::uuid end $$;
 create function auth.jwt() returns jsonb language sql as $$ select jsonb_build_object('aal',current_setting('test.aal')) $$;
 create function public.mealdeck_ops_my_access() returns table(tenant_id uuid,location_id uuid,role text,deny_permissions text[]) language sql as $$select '${tenant}'::uuid,'${location}'::uuid,'owner',array[]::text[]$$;
 create function public.mealdeck_ops_checkout_settings(uuid,uuid) returns jsonb language sql as $$ select '{}'::jsonb $$;
 set test.role='authenticated';set test.aal='aal1';`);
    await db.exec(
      await readFile("deploy/mealdeck/operations/20261223_trading.sql", "utf8"),
    );
    const run = async (input = {}, id = tenant) =>
      (
        await db.query("select public.md_trade($1,$2,$3) as x", [
          id,
          location,
          JSON.stringify(input),
        ])
      ).rows[0].x;
    const action = {
      action: "pause",
      channel: "delivery",
      minutes: 15,
      reason: "Capacity",
    };
    await db.exec("set role authenticated");
    await assert.rejects(db.query("select * from public.md_trade_log"));
    await assert.rejects(run(action), /MFA/);
    await db.exec("set test.aal='aal2'");
    await assert.rejects(run(action, location), /forbidden/);
    await assert.rejects(run({ ...action, minutes: 999 }));
    await assert.rejects(run({ ...action, channel: "Uber Eats" }));
    const x = await run(action);
    assert.equal(x.events[0].actor, tenant);
    assert.ok(x.holds.delivery);
    assert.equal(x.holds.collection, undefined);
    await assert.rejects(run({ ...action, action: "release" }), /stale/);
    assert.deepEqual(
      (await run({ ...action, action: "release", previous: x.holds.delivery }))
        .holds,
      {},
    );
    assert.equal(
      (
        await run({
          action: "capacity",
          maximum: 8,
          channel: "collection",
          reason: "Two cooks",
        })
      ).capacity,
      8,
    );
    await run(action);
    await db.exec(
      "reset role;update md_trade_log set expires=now()-interval '1 minute';set role authenticated",
    );
    assert.deepEqual((await run()).holds, {});
    await db.exec(
      "reset role;set role service_role;set test.role='service_role'",
    );
    await assert.rejects(run(action));
    await run({ action: "observe", channel: "delivery", actual: false });
    await db.exec(
      "reset role;set role authenticated;set test.role='authenticated'",
    );
    assert.equal((await run()).history[0].actual, false);
    await db.exec("reset role");
    // Exercise the exact reservation function against a fixed London dinner shift.
    const source = await readFile(
      "deploy/mealdeck/operations/20261223_trading.sql",
      "utf8",
    );
    const reserve = source
      .slice(
        source.indexOf("create function public.md_reserve"),
        source.indexOf("revoke all on function public.md_reserve"),
      )
      .replace("create function", "create or replace function")
      .replaceAll("clock_timestamp()", "timestamptz '2026-12-23 17:00Z'")
      .replaceAll("now()", "timestamptz '2026-12-23 17:00Z'");
    await db.exec(reserve);
    await db.exec(`insert into orders values ('${tenant}','${tenant}','${location}','delivery','pending','payment_pending',null), ('${location}','${tenant}','${location}','pickup','pending','payment_pending',null);
    set role service_role;set test.role='service_role'`);
    const book = (id, due) =>
      db.query("select md_reserve($1,$2,$3,$4,1)", [tenant, location, id, due]);
    await book(tenant, "2026-12-23T19:00Z");
    await book(tenant, "2026-12-23T19:00Z");
    await assert.rejects(book(tenant, null), /slot conflict/);
    await assert.rejects(book(location, "2026-12-23T18:45Z"), /slot full/);
    await assert.rejects(book(location, "2026-12-23T21:07Z"), /invalid slot/);
    await book(location, "2026-12-23T19:30Z");
    await db.exec(
      "reset role;update orders set payment_status='paid',paid_at='2026-12-23T17:50Z';set role authenticated;set test.role='authenticated'",
    );
    const slots = (
      await db.query("select md_slots($1,$2) as s", [tenant, location])
    ).rows[0].s;
    assert.equal(slots[tenant].review, true);
    assert.equal(slots[location].review, false);
  } finally {
    await db.close();
  }
});
