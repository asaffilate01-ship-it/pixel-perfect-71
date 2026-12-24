import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const db = new PGlite();
const a = crypto.randomUUID(),
  t = crypto.randomUUID(),
  l = crypto.randomUUID(),
  other = crypto.randomUUID();
try {
  await db.exec(`begin;
create role anon;create role authenticated;create role service_role;
create schema auth;create schema mealdeck_private;create schema mealdeck_ops_private;
create function auth.uid() returns uuid language sql as $$select '${a}'::uuid$$;
create function auth.jwt() returns jsonb language sql as $$select jsonb_build_object('aal',current_setting('test.aal'))$$;
create function mealdeck_ops_private.can(uuid,uuid,text) returns boolean language sql as $$select $1='${t}' and $2='${l}' and $3<>current_setting('test.deny')$$;
set test.aal='aal2';set test.deny='none';
create table public.tenant_locations(id uuid,tenant_id uuid,active boolean);
insert into public.tenant_locations values('${l}','${t}',true),('${other}','${t}',true);
create table public.orders(id int,tenant_id uuid,location_id uuid,status text,payment_status text,paid_at timestamptz,accepted_at timestamptz);
insert into public.orders select i,'${t}',case when i=16 then '${other}'::uuid else '${l}'::uuid end,'fulfilled',case when i=15 then 'refunded' else 'paid' end,now()-interval '25 minutes',now()-interval '20 minutes' from generate_series(1,16)i;
create table public.mealdeck_pass_orders as select id order_id,tenant_id,location_id,accepted_at+make_interval(mins=>case when id<=12 then 12 else 100 end) ready_to_pack_at from public.orders;
create table public.menu_items as select i id,'${t}'::uuid tenant_id,'dish'||i as name,true active,500 price_pence from generate_series(1,2)i;
create table public.order_items as select o.tenant_id,o.id order_id,i menu_item_id,1 quantity,null::int parent_checkout_line_id from public.orders o cross join generate_series(1,2)i;
create function public.mealdeck_ops_recipe_costs(uuid,uuid) returns table(menu_item_id int,missing_ingredient_costs int,estimated_cost_pence int) language sql as $$select 1,0,200$$;
create table mealdeck_private.receipt_jobs as select id order_id,tenant_id,location_id,'queued'::text status,null::timestamptz archived_at from public.orders where id in (1,16);
create table mealdeck_private.counter_devices(tenant uuid,location uuid,revoked timestamptz,key_hash bytea,last_seen timestamptz);
create table mealdeck_private.counter_shifts(tenant uuid,location uuid,closed timestamptz);
create table mealdeck_private.payment_orders as select id order_id,tenant_id,location_id,id room_id,null::timestamptz verified_at,paid_at created_at,500 total_pence from public.orders where id in (1,2,16);
create table mealdeck_private.payment_collections as select order_id,now() verified_at,case when order_id=2 then 500 else 100 end captured_pence,0 refunded_pence from mealdeck_private.payment_orders;`);
  await db.exec(
    readFileSync(
      new URL("../../drizzle/migrations/0017_service_brief.sql", import.meta.url),
      "utf8",
    ),
  );
  const read = async (place = l) =>
    (await db.query("select public.md_service_brief($1,$2) report", [t, place])).rows[0].report;
  async function deny(fn) {
    await db.exec("savepoint bad");
    await assert.rejects(fn);
    await db.exec("rollback to savepoint bad");
  }
  await db.exec("set role anon");
  await deny(read);
  await db.exec("set role authenticated;set test.aal='aal1'");
  await deny(read);
  await db.exec("set test.aal='aal2';set test.deny='costs.read'");
  await deny(read);
  await db.exec("set test.deny='none'");
  await deny(() => read(other));
  const s = await read();
  assert.deepEqual(
    [s.sample, s.orders, s.typical, s.delay, s.pending, s.past, s.missing],
    [12, 14, 12, 12, 1, 1, 1],
  );
  assert.deepEqual(s.review, ["dish2"]);
  assert.deepEqual(s.picks, [{ name: "dish1", orders: 14, pence: 300 }]);
  await db.exec("reset role; delete from public.orders where id=1; set role authenticated");
  assert.equal((await read()).delay, null);
  await db.exec("reset role;rollback");
  console.log(
    "Service brief rollback passed: permissions, location, cost gaps, paid sales, prep samples, partial payments and old receipts.",
  );
} finally {
  await db.close();
}
