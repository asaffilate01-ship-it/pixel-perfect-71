import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { asActor, createDatabase } from "./harness.mjs";
import { setupPaidOrderNumbersFixture } from "./paid-order-numbers-fixture.mjs";
import { buildPaidOrderNumbersSql } from "../../deploy/mealdeck/paid-order-numbers.mjs";

const db = await createDatabase(process.argv.includes("--native"), { uuid_ossp });
const operation = (name) => readFile(new URL("../../deploy/mealdeck/operations/" + name, import.meta.url), "utf8");
const scalar = async (sql, values = []) => Object.values((await db.query(sql, values)).rows[0])[0];
try {
  const f = await setupPaidOrderNumbersFixture(db);
  await db.exec(buildPaidOrderNumbersSql());
  await db.exec(await operation("20261128_marketplace_ledger_foundation.sql"));
  await db.exec(await operation("20261129_marketplace_observe_board.sql"));
  // Disposable Supabase MFA shim. The production operation must never create it.
  await db.exec("create table if not exists auth.mfa_factors(user_id uuid not null,status text not null)");
  await db.query("insert into auth.mfa_factors(user_id,status) values($1,'verified')", [f.owner]);
  await db.exec(await operation("20261209_uber_eats_assisted_kds_candidate.sql"));
  await db.exec(await operation("20261213_marketplace_assisted_multi_source_candidate.sql"));
  const counts = () => db.query("select (select count(*) from public.orders) orders,(select count(*) from public.kds_tickets) tickets,(select count(*) from mealdeck_private.marketplace_orders) native_orders");
  const before = (await counts()).rows;
  const connector = await scalar(
    "insert into mealdeck_private.marketplace_connectors(tenant_id,location_id,platform,external_store_id,label,station_id,token_hash,profile_id,profile_version,capabilities,ingestion_mode) values($1,$2,'uber_eats','uk-store-001','Fixture Uber UK',$3,$4,'staff-review','1',$5::jsonb,'bridge') returning id",
    [f.tenantId,f.locationId,f.stationId,"b".repeat(64),JSON.stringify({accept:false,preparing:false,ready:false,handover:false})]
  );
  const role = async (actor, aal, fn) => {
    await db.query("select set_config('request.jwt.claim.aal',$1,false)", [aal]);
    try { return await asActor(db,actor,fn); }
    finally { await db.query("select set_config('request.jwt.claim.aal','',false)"); }
  };
  const board = (actor = f.owner) => role(actor,"aal2",() =>
    scalar("select public.mealdeck_ops_uber_assisted_board($1,$2)",[f.tenantId,f.locationId]));
  const call = (action, expected, opts = {}) => role(opts.actor ?? f.owner,opts.aal ?? "aal2",() => scalar(
    "select public.mealdeck_ops_uber_assisted_write($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10)",
    [f.tenantId,f.locationId,opts.connector ?? connector,opts.external ?? "full-uber-order-001",action,expected,
      opts.snapshot ? JSON.stringify(opts.snapshot) : null,opts.position ?? null,opts.value ?? null,
      opts.confirmed ?? !["item","pack"].includes(action)]));
  const snapshot = {
    displayReference:"001A",fulfilment:"platform_delivery",placedAt:new Date(Date.now()-30000).toISOString(),notBefore:null,notes:"Separate cold food",
    items:[{name:"Burger",quantity:2,modifiers:"No onions",instructions:"Check allergen instructions"},
      {name:"Drink",quantity:1,modifiers:"No ice",instructions:""}]
  };
  assert.equal((await board()).connections[0].available,false);
  await assert.rejects(()=>call("capture",0,{snapshot}),/unavailable/);
  await db.query("insert into mealdeck_private.uber_assisted_approvals(connector_id,enabled,approved_until,permission_reference) values($1,true,now()+interval '1 day','disposable fixture only')",[connector]);
  assert.equal((await board()).connections[0].available,true);
  await assert.rejects(()=>call("capture",0,{snapshot,aal:"aal1"}),/mfa_required/);
  await assert.rejects(()=>call("capture",0,{snapshot,confirmed:false}),/invalid/);
  await assert.rejects(()=>call("capture",0,{snapshot:{...snapshot,paymentStatus:"provider_prepaid"}}),/invalid/);
  await assert.rejects(()=>call("capture",0,{snapshot:{...snapshot,items:[{...snapshot.items[0],quantity:0}]}}),/invalid/);
  const first = await call("capture",0,{snapshot});
  assert.equal(first.state,"review");
  assert.equal((await call("capture",0,{snapshot})).id,first.id);
  await assert.rejects(()=>call("capture",0,{snapshot:{...snapshot,notes:"Changed"}}),/conflict/);
  await assert.rejects(()=>call("item",1,{position:1,value:true}),/recheck_required/);
  await assert.rejects(()=>call("verify",1,{confirmed:false}),/invalid/);
  let order=await call("verify",1);
  assert.equal(order.state,"preparing");
  await assert.rejects(()=>call("pack",order.version),/all_items_required/);
  order=await call("item",order.version,{position:1,value:true});
  await assert.rejects(()=>call("item",order.version-1,{position:2,value:true}),/conflict/);
  order=await call("item",order.version,{position:2,value:true});
  order=await call("pack",order.version);
  assert.equal(order.state,"packed");
  await assert.rejects(()=>call("handover",order.version),/not_ready/);
  order=await call("ready",order.version);
  order=await call("handover",order.version);
  assert.equal(order.state,"handover_recorded");
  await assert.rejects(()=>call("cancel",order.version),/conflict/);
  const scheduled={...snapshot,notBefore:new Date(Date.now()+3600000).toISOString()};
  const future=await call("capture",0,{snapshot:scheduled,external:"future-002"});
  await assert.rejects(()=>call("verify",future.version,{external:"future-002"}),/not_ready/);
  await assert.rejects(()=>db.query("update mealdeck_private.marketplace_connectors set ingestion_mode='native_api' where id=$1",[connector]),/cutover_required/);
  await db.query("update mealdeck_private.uber_assisted_approvals set enabled=false where connector_id=$1",[connector]);
  await assert.rejects(()=>db.query("update mealdeck_private.marketplace_connectors set ingestion_mode='native_api' where id=$1",[connector]),/cutover_required/);
  await assert.rejects(()=>call("verify",future.version,{external:"future-002"}),/unavailable/);
  const cancelled=await call("cancel",future.version,{external:"future-002"});
  assert.equal(cancelled.state,"cancelled");
  assert.equal((await board()).orders.length,2);
  assert.deepEqual((await counts()).rows,before,"assisted workflow creates no native, paid or direct KDS records");
  assert.equal(await scalar("select count(*)::integer from mealdeck_private.uber_assisted_events where order_id=$1",[first.id]),order.version);
  await assert.rejects(()=>asActor(db,f.owner,()=>db.query("select * from mealdeck_private.uber_assisted_orders")),/permission denied/);
  await assert.rejects(()=>asActor(db,null,()=>scalar("select public.mealdeck_ops_uber_assisted_board($1,$2)",[f.tenantId,f.locationId]),"anon"),/permission denied/);
  await db.query("update mealdeck_private.marketplace_connectors set ingestion_mode='native_api' where id=$1",[connector]);
  await assert.rejects(()=>db.query("update mealdeck_private.uber_assisted_approvals set enabled=true where connector_id=$1",[connector]),/cutover_required/);

  for (const [platform, store] of [["just_eat","jet-store-1"],["deliveroo","roo-store-1"]]) {
    const id = await scalar("insert into mealdeck_private.marketplace_connectors(tenant_id,location_id,platform,external_store_id,label,station_id,token_hash,profile_id,profile_version,capabilities,ingestion_mode) values($1,$2,$3,$4,$4,$5,$6,'staff-review','1',$7::jsonb,'bridge') returning id",
      [f.tenantId,f.locationId,platform,store,f.stationId,"c".repeat(64),JSON.stringify({accept:false,preparing:false,ready:false,handover:false})]);
    assert.equal((await board()).connections.find(c=>c.id===id).platform,platform);
    assert.equal((await board()).connections.find(c=>c.id===id).available,false);
    await assert.rejects(()=>call("capture",0,{snapshot,connector:id}),/unavailable/);
    await db.query("insert into mealdeck_private.uber_assisted_approvals(connector_id,enabled,approved_until,permission_reference) values($1,true,now()+interval '1 day','disposable fixture only')",[id]);
    await assert.rejects(()=>call("capture",0,{snapshot,connector:id,aal:"aal1"}),/mfa_required/);
    const saved = await call("capture",0,{snapshot,connector:id});
    assert.notEqual(saved.id,first.id,"same source order ID from different stores is not a duplicate");
    assert.equal((await call("capture",0,{snapshot,connector:id})).id,saved.id);
    await assert.rejects(()=>db.query("update mealdeck_private.marketplace_connectors set ingestion_mode='native_api' where id=$1",[id]),/cutover_required/);
    await db.query("update mealdeck_private.uber_assisted_approvals set enabled=false where connector_id=$1",[id]);
    await call("cancel",saved.version,{connector:id});
    await db.query("update mealdeck_private.marketplace_connectors set ingestion_mode='native_api' where id=$1",[id]);
    await assert.rejects(()=>db.query("update mealdeck_private.marketplace_connectors set external_store_id=$2 where id=$1",[id,store+"-replacement"]),/identity_immutable/);
    await assert.rejects(()=>db.query("insert into mealdeck_private.marketplace_orders(connector_id,tenant_id,location_id,external_order_id) values($1,$2,$3,$4)",[id,f.tenantId,f.locationId,saved.externalOrderId]),/duplicate_requires_reconciliation/);
  }
  assert.deepEqual((await counts()).rows,before,"no direct or native orders created by assisted capture");
  console.log("PASS: three marketplace sources, scoped approval, MFA, replay/conflict, packing, handover and cutover");

} finally { await db.close(); }
