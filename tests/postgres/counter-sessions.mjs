import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const db = new PGlite();
const a = crypto.randomUUID(),
  t = crypto.randomUUID(),
  l = crypto.randomUUID(),
  rogue = crypto.randomUUID();
try {
  await db.exec(`begin;
 create role anon;create role authenticated;create role service_role;create schema auth;create schema mealdeck_private;
 create function auth.uid() returns uuid language sql as $$select '${a}'::uuid$$;
 create function auth.jwt() returns jsonb language sql as $$select jsonb_build_object('aal',current_setting('test.auth'))$$;
 set test.auth='aal2';
 create function public.mealdeck_ops_my_access() returns setof jsonb language sql as $$ select jsonb_build_object('tenant_id','${t}','location_id','${l}','role','owner','deny_permissions',case when current_setting('test.deny',true)='true' then '["finance.manage"]'::jsonb else '[]'::jsonb end) $$;
 create function public.md_trade(uuid,uuid,jsonb) returns void language plpgsql as $$begin if $1<>'${t}' or $2<>'${l}' then raise exception 'scope';end if;end$$;
 create function mealdeck_private.cash_authorize_locked(uuid,uuid,uuid) returns void language plpgsql as $$begin if $1<>'${a}' then raise exception 'actor';end if;end$$;
 create table mealdeck_private.cash_orders(order_id uuid default gen_random_uuid(),tenant_id uuid default '${t}',location_id uuid default '${l}',amount_pence int);
 insert into mealdeck_private.cash_orders(amount_pence) values(2500);`);
  await db.exec(
    readFileSync(
      new URL("../../drizzle/migrations/0016_counter_sessions.sql", import.meta.url),
      "utf8",
    ),
  );
  const read = async (sql, args) => (await db.query(sql, args)).rows[0].value;
  const manage = (obj, loc = l) =>
    read("select public.md_counter_manage($1,$2,$3) as value", [t, loc, obj]);
  const link = (obj, key = null, actor = null, loc = l) =>
    read("select public.md_counter_link($1,$2,$3,$4,$5) as value", [t, loc, actor, key, obj]);
  async function deny(fn) {
    await db.exec("savepoint bad");
    await assert.rejects(fn);
    await db.exec("rollback to savepoint bad");
  }
  await db.exec("set role anon");
  await deny(() => manage({ action: "read" }));
  await deny(() => link({ action: "pair" }));
  await db.exec("set role authenticated");
  await deny(() => link({ action: "pair" }));
  await deny(() => manage({ action: "read" }, rogue));
  await db.exec("set test.auth='aal1'");
  await deny(() => manage({ action: "read" }));
  await db.exec("set test.auth='aal2'");
  await db.exec("set test.deny='true'");
  await deny(() => manage({ action: "read" }));
  await db.exec("set test.deny='false'");
  const { invitation } = await manage({ action: "enrol", label: "Luton test" });
  const device = (await manage({ action: "read" })).devices[0];
  assert.ok(device.id && !device.invitation);
  await db.exec("reset role;set role service_role");
  const { key } = await link({ action: "pair", token: invitation });
  await deny(() => link({ action: "pair", token: invitation }));
  await deny(() => link({ action: "heartbeat" }, key, null, rogue));
  assert.ok((await link({ action: "heartbeat" }, key)).ok);
  const basket = '{"version":1,"picks":[]}';
  const issue = { action: "issue", basket, destination: "phone" };
  const { token } = await link(issue, key);
  const claim = { action: "claim", token, destination: "phone" };
  await deny(() => link(claim, null, null, rogue));
  await deny(() => link({ ...claim, destination: "cash" }, null, a));
  assert.equal((await link(claim)).basket, basket);
  await deny(() => link(claim));
  const cash = await link({ ...issue, destination: "cash" }, key);
  const pickup = { ...claim, destination: "cash", token: cash.token };
  await deny(() => link(pickup));
  await deny(() => link(pickup, null, rogue));
  assert.equal((await link(pickup, null, a)).basket, basket);
  const exp = await link(issue, null, a);
  await db.exec(
    "reset role; update mealdeck_private.counter_links set expires=now()-interval '1 second';set role service_role",
  );
  await deny(() => link({ ...claim, token: exp.token }));
  const last = await link(issue, key);
  await db.exec("reset role;set role authenticated");
  await manage({ action: "revoke", id: device.id });
  await db.exec("reset role;set role service_role");
  await deny(() => link(issue, key));
  await deny(() => link({ ...claim, token: last.token }));
  await db.exec("reset role;set role authenticated");
  const open = { action: "open", amount: 1000 };
  const first = await manage(open);
  assert.equal(first.current.expected, 1000);
  await deny(() => manage(open));
  await db.exec(
    "reset role;insert into mealdeck_private.cash_orders(amount_pence) values(800);set role authenticated",
  );
  const move = {
    action: "move",
    shift: first.current.id,
    id: crypto.randomUUID(),
    kind: "out",
    amount: 100,
    reason: "Float bag",
  };
  assert.equal((await manage(move)).current.expected, 1700);
  await deny(() => manage(move));
  const close = {
    action: "close",
    shift: first.current.id,
    expected: 1700,
    sales: 1,
    amount: 1690,
  };
  await deny(() => manage({ ...close, expected: 1300 }));
  const done = await manage(close);
  assert.equal(done.current, null);
  assert.equal(done.history[0].variance, -10);
  await deny(() => manage(close));
  assert.equal((await manage(open)).current.sales, 0);
  await db.exec("reset role;rollback");
  console.log(
    "Counter rollback passed: roles, MFA, location, expiry, replay, revocation, movement, stale counts and Z close.",
  );
} finally {
  await db.close();
}
