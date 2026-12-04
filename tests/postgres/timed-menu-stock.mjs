import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs";
import assert from "node:assert/strict";
const db = new PGlite();
const t = "00000000-0000-4000-8000-000000000001";
const l = "00000000-0000-4000-8000-000000000002";
const i = "00000000-0000-4000-8000-000000000003";
await db.exec(`create schema mealdeck_private; create schema mealdeck_ops_private; create schema auth; create schema cron;
create role anon;create role authenticated;create role service_role;
create table mealdeck_private.installation(singleton boolean,profile text);insert into mealdeck_private.installation values(true,'mealdeck-independent-v1');
create table cron.job(jobname text,active boolean,database text);
create function cron.schedule(text,text,text) returns void language sql as $$insert into cron.job values($1,true,current_database())$$;
create function mealdeck_ops_private.can(uuid,uuid,text) returns boolean language sql as $$select true$$;
create function auth.uid() returns uuid language sql as $$select null::uuid$$;
create function auth.jwt() returns jsonb language sql as $$select '{}'::jsonb$$;
create table auth.mfa_factors(user_id uuid,status text);
create table menu_items(id uuid,tenant_id uuid,active boolean);
insert into menu_items values('${i}','${t}',true);
create table menu_item_channel_rules(tenant_id uuid,location_id uuid,channel_key text,menu_item_id uuid,visible boolean,updated_at timestamptz,primary key(tenant_id,location_id,channel_key,menu_item_id));
create table mealdeck_ops_audit_log(tenant_id uuid,location_id uuid,actor_id uuid,action text,entity_type text,entity_id uuid,previous_value jsonb,next_value jsonb);
create function mealdeck_ops_set_menu_visibility(uuid,uuid,uuid,boolean) returns void language sql as $$update public.menu_item_channel_rules set visible=$4 where menu_item_id=$3$$;`);
await db.exec(fs.readFileSync("deploy/mealdeck/operations/20261204_timed_menu_stock.sql", "utf8"));
const hold = () => db.query("select mealdeck_ops_hold_stock_today($1,$2,$3,null)", [t, l, i]);
const row = async () => (await db.query("select * from menu_item_channel_rules")).rows[0];
await hold();
assert.equal((await row()).visible, false);
assert.ok((await row()).mealdeck_restock_at);
await assert.rejects(hold(), /conflict/);
await db.exec("select mealdeck_private.expire_menu_stock()");
assert.equal((await row()).visible, false);
await db.exec(
  "update menu_item_channel_rules set mealdeck_restock_at=now()-interval '1 minute';select mealdeck_private.expire_menu_stock()",
);
assert.equal((await row()).visible, true);
assert.equal((await row()).mealdeck_restock_at, null);
await hold();
await db.exec(
  "update menu_item_channel_rules set visible=false;select mealdeck_private.expire_menu_stock()",
);
assert.equal((await row()).visible, false);
assert.equal((await row()).mealdeck_restock_at, null);
await db.exec("update menu_item_channel_rules set visible=true");
await hold();
await assert.rejects(
  db.query("select mealdeck_ops_keep_sold_out($1,$2,$3,now())", [t, l, i]),
  /hold_changed/,
);
await db.query("select mealdeck_ops_keep_sold_out($1,$2,$3,$4)", [
  t,
  l,
  i,
  (await row()).mealdeck_restock_at,
]);
assert.equal((await row()).visible, false);
assert.equal((await row()).mealdeck_restock_at, null);
console.log(
  "PASS hold, conflict, pre-expiry, expiry, manual override, stale cancellation and indefinite hold",
);
await db.close();
