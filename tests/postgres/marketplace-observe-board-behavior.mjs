import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { asActor, createDatabase } from "./harness.mjs";
import { setupPaidOrderNumbersFixture } from "./paid-order-numbers-fixture.mjs";
import { buildPaidOrderNumbersSql } from "../../deploy/mealdeck/paid-order-numbers.mjs";

const db = await createDatabase(process.argv.includes("--native"), { uuid_ossp });
const readOperation = name => readFile(new URL("../../deploy/mealdeck/operations/" + name, import.meta.url), "utf8");
const scalar = async (sql, params = []) => Object.values((await db.query(sql, params)).rows[0])[0];
const definitions = async () => (await db.query("select p.oid::text,pg_get_functiondef(p.oid) as definition,p.proacl::text as acl from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f' order by p.oid")).rows;
try {
  const f = await setupPaidOrderNumbersFixture(db);
  await db.exec(buildPaidOrderNumbersSql());
  await db.exec(await readOperation("20261128_marketplace_ledger_foundation.sql"));
  const before = await definitions();
  await db.exec(await readOperation("20261129_marketplace_observe_board.sql"));
  const after = await definitions();
  assert.deepEqual(after.filter(row => before.some(old => old.oid === row.oid)), before,
    "direct order/payment/KDS/receipt functions and ACLs are unchanged");
  const directCounts = (await db.query("select (select count(*)::integer from public.orders) orders,(select count(*)::integer from public.kds_tickets) tickets")).rows;
  const caps = { accept: false, preparing: false, ready: false, handover: false };
  const evidence = { profileId: "official-fixture", profileVersion: "1" };
  const createConnector = async (platform, mode = "bridge") => scalar(
    "insert into mealdeck_private.marketplace_connectors(tenant_id,location_id,platform,external_store_id,label,station_id,token_hash,profile_id,profile_version,capabilities,ingestion_mode) values($1,$2,$3,$4,$3,$5,$6,$7,$8,$9::jsonb,$10) returning id",
    [f.tenantId,f.locationId,platform,platform+"-store",f.stationId,"a".repeat(64),evidence.profileId,evidence.profileVersion,JSON.stringify(caps),mode]);
  const enable = id => db.query("update mealdeck_private.marketplace_connectors set observe_enabled=true,commissioned_at=now()-interval '1 minute',commissioning_reference='fixture acceptance',permission_reference='fixture permission' where id=$1", [id]);
  const bridge = (connectorId, op, payload, token = "a".repeat(64), location = f.locationId) =>
    asActor(db,null,() => scalar("select public.mealdeck_marketplace_observe_bridge($1,$2,$3,$4::jsonb)",
      [f.tenantId,location,token,JSON.stringify({ connectorId,op,payload })]),"service_role");
  const native = (connectorId,event) => asActor(db,null,() => scalar(
    "select public.mealdeck_marketplace_ingest_native_event($1,$2,$3,$4::jsonb)",
    [f.tenantId,f.locationId,connectorId,JSON.stringify(event)]),"service_role");
  const board = (actor = f.owner) => asActor(db,actor,() => scalar(
    "select public.mealdeck_ops_marketplace_board($1,$2)",[f.tenantId,f.locationId]));
  const start = Date.now()-25_000;
  const at = n => new Date(start+n*100).toISOString();
  const observation = (platform = "deliveroo", order = "fixture-order", state = "accepted", time = 1) => ({
    platform,externalStoreId:platform+"-store",externalOrderId:order,displayReference:"00Ab-19",
    state,fulfilment:"platform_delivery",paymentResponsibility:"platform",currency:"GBP",totalPence:1599,
    placedAt:at(0),observedAt:at(time),evidence,
    items:[{externalLineId:"line-01",name:"Fixture burger",quantity:2,unitPricePence:null,
      modifiers:[{name:"Extra cheese",quantity:1}],notes:"No onions\nPack separately"}],notes:"Separate cold drinks",
  });
  const nativeEvent = (platform, order, state = "accepted", time = 1, id = "event-1") => ({
    platform,externalStoreId:platform+"-store",externalOrderId:order,eventId:id,bodySha256:"b".repeat(64),
    occurredAt:at(time),kind:"order",observation:observation(platform,order,state,time),
    paymentEvidence:{responsibility:"platform",cashDuePence:0},notBefore:null,holdReason:null,
  });
  const deliveroo = await createConnector("deliveroo");
  const uber = await createConnector("uber_eats","native_api");
  const jet = await createConnector("just_eat","native_api");
  await assert.rejects(() => bridge(deliveroo,"observe",observation()),/forbidden/);
  await assert.rejects(() => db.query("update mealdeck_private.marketplace_connectors set observe_enabled=true where id=$1",[deliveroo]),/marketplace_observe_commissioned/);
  await assert.rejects(() => db.query("update mealdeck_private.marketplace_connectors set observe_enabled=true,commissioned_at=now() where id=$1",[deliveroo]),/marketplace_observe_commissioned/);
  for (const id of [deliveroo,uber,jet]) await enable(id);
  assert.equal(await scalar("select enabled from mealdeck_private.marketplace_connectors where id=$1",[deliveroo]),false);
  await assert.rejects(() => db.query("update mealdeck_private.marketplace_connectors set enabled=true where id=$1",[deliveroo]),/marketplace_foundation_disabled/);

  const first = await bridge(deliveroo,"observe",{...observation(),paymentStatus:"provider_prepaid",cashDuePence:0});
  const replay = await bridge(deliveroo,"observe",observation());
  assert.equal(replay.orderId,first.orderId);
  assert.equal(replay.replayed,true);
  assert.equal(await scalar("select count(*)::integer from mealdeck_private.marketplace_order_items where order_id=$1",[first.orderId]),1);
  let card = (await board()).orders.find(order=>order.order_id===first.orderId);
  assert.equal(card.marketplace.platform,"deliveroo");
  assert.equal(card.marketplace.display_reference,"00Ab-19");
  assert.equal(card.payment_status,"unverified","a bridge cannot assert paid evidence");
  assert.equal(card.kitchen_eligible,false);
  assert.deepEqual(card.items,observation().items);
  assert.deepEqual(card.marketplace.capabilities,caps);
  await assert.rejects(() => bridge(deliveroo,"observe",{...observation(),externalStoreId:"other-store"}),/invalid_observation/);
  await assert.rejects(() => bridge(deliveroo,"observe",observation(),"c".repeat(64)),/forbidden/);
  await assert.rejects(() => bridge(deliveroo,"observe",{...observation(),evidence:{...evidence,profileVersion:"wrong"}}),/profile_mismatch/);
  await assert.rejects(() => bridge(deliveroo,"observe",{...observation(),observedAt:"2020-01-01T00:00:00Z"}),/stale/);
  await assert.rejects(() => bridge(uber,"observe",observation("uber_eats")),/forbidden/);
  assert.deepEqual(await bridge(deliveroo,"claim",{evidence}),{command:null});
  await assert.rejects(() => bridge(deliveroo,"result",{evidence}),/commands_not_commissioned/);
  await bridge(deliveroo,"heartbeat",{evidence,status:"healthy",capabilities:caps,observedAt:at(1)});

  const changed = observation("deliveroo","fixture-order","preparing",2);
  changed.items[0].name="Unexpected changed food";
  const held = await bridge(deliveroo,"observe",changed);
  assert.equal(held.held,true);
  card=(await board()).orders.find(order=>order.order_id===first.orderId);
  assert.equal(card.hold_reason,"snapshot_changed");
  assert.equal(card.items[0].name,"Fixture burger");
  await bridge(deliveroo,"observe",observation("deliveroo","fixture-order","cancelled",3));
  assert.equal((await board()).orders.find(order=>order.order_id===first.orderId).marketplace.platform_state,"cancelled");

  const event = nativeEvent("uber_eats","native-order");
  const paid = await native(uber,event);
  assert.equal(paid.held,false);
  assert.equal((await native(uber,event)).replayed,true);
  assert.equal((await native(uber,{...event,kind:"cancelled",observation:null,
    paymentEvidence:{responsibility:"unknown",cashDuePence:null}})).replayed,true);
  await assert.rejects(() => native(uber,{...event,bodySha256:"c".repeat(64)}),/native_event_conflict/);
  await assert.rejects(() => native(deliveroo,nativeEvent("deliveroo","native-order")),/forbidden/);
  card=(await board()).orders.find(order=>order.order_id===paid.orderId);
  assert.equal(card.payment_status,"provider_prepaid");
  assert.equal(card.kitchen_eligible,true);
  const stale=nativeEvent("uber_eats","late-first-intake","accepted",1,"late-first-intake");
  stale.occurredAt=new Date(Date.now()-16*60_000).toISOString();
  stale.observation.placedAt=new Date(Date.now()-20*60_000).toISOString();
  stale.observation.observedAt=new Date().toISOString();
  const staleReceipt=await native(uber,stale);
  assert.equal(staleReceipt.held,true);
  card=(await board()).orders.find(order=>order.order_id===staleReceipt.orderId);
  assert.equal(card.hold_reason,"stale_intake");
  assert.equal(card.kitchen_eligible,false);
  const staleAgain={...stale,eventId:"late-first-intake-again",occurredAt:new Date(Date.now()-15.5*60_000).toISOString()};
  await native(uber,staleAgain);
  assert.equal((await board()).orders.find(order=>order.order_id===staleReceipt.orderId).hold_reason,"stale_intake");
  const recovered={...stale,eventId:"fresh-after-stale",occurredAt:new Date(Date.now()-12*60_000).toISOString()};
  await native(uber,recovered);
  card=(await board()).orders.find(order=>order.order_id===staleReceipt.orderId);
  assert.equal(card.hold_reason,null);
  assert.equal(card.kitchen_eligible,true);
  await db.query("update mealdeck_private.marketplace_orders set source_event_at=now()-interval '1 hour' where id=$1",[staleReceipt.orderId]);
  assert.equal((await board()).orders.find(order=>order.order_id===staleReceipt.orderId).kitchen_eligible,true,
    "the first-intake age rule must not expire tracked accepted work");
  const delayed=nativeEvent("uber_eats","delayed-order","accepted",1,"delayed-order");
  delayed.observation.observedAt=new Date().toISOString();
  const delayedSaved=await native(uber,delayed);
  assert.equal(delayedSaved.held,false,
    "provider event time and server verification time are independent");
  const ready = nativeEvent("uber_eats","native-order","ready",4,"event-ready");
  await native(uber,ready);
  await native(uber,nativeEvent("uber_eats","native-order","new",2,"event-late"));
  assert.equal((await board()).orders.find(order=>order.order_id===paid.orderId).marketplace.platform_state,"ready");
  await native(uber,nativeEvent("uber_eats","native-order","new",5,"event-regressed"));
  card=(await board()).orders.find(order=>order.order_id===paid.orderId);
  assert.equal(card.hold_reason,"state_regressed");
  assert.equal(card.kitchen_eligible,false);

  const cancelled = {...nativeEvent("uber_eats","cancel-before-new","cancelled",6,"cancel-tombstone"),
    kind:"cancelled",observation:null,paymentEvidence:{responsibility:"unknown",cashDuePence:null}};
  const cancellationReceipt=await native(uber,cancelled);
  assert.equal(cancellationReceipt.orderId,null);
  assert.equal(cancellationReceipt.platformState,"cancelled");
  assert.equal((await native(uber,cancelled)).platformState,"cancelled");
  const afterCancel=await native(uber,nativeEvent("uber_eats","cancel-before-new","accepted",7,"late-initial"));
  card=(await board()).orders.find(order=>order.order_id===afterCancel.orderId);
  assert.equal(card.marketplace.platform_state,"cancelled");
  assert.equal(card.kitchen_eligible,false);
  const scheduled={...nativeEvent("uber_eats","scheduled","accepted",8,"scheduled"),notBefore:new Date(Date.now()+3600000).toISOString()};
  const future=await native(uber,scheduled);
  assert.equal(future.held,true);
  assert.equal((await board()).orders.find(order=>order.order_id===future.orderId).kitchen_eligible,false);
  const waiting=await native(jet,nativeEvent("just_eat","jet-new","new",9,"jet-injected"));
  assert.equal((await board()).orders.find(order=>order.order_id===waiting.orderId).kitchen_eligible,false,
    "JET POS injection alone is not merchant acceptance");
  const cash={...nativeEvent("just_eat","cash-review","new",10,"cash-review"),kind:"held",observation:null,
    paymentEvidence:{responsibility:"cash_due",cashDuePence:1599},holdReason:"cash_due"};
  assert.equal((await native(jet,cash)).held,true);
  assert.equal((await board()).held_events[0].external_order_id,"cash-review");
  const holdAfter={...nativeEvent("uber_eats","delayed-order","new",15,"delayed-hold"),kind:"held",observation:null,
    paymentEvidence:{responsibility:"unknown",cashDuePence:null},holdReason:"incomplete"};
  await native(uber,holdAfter);
  const oldSuccess=nativeEvent("uber_eats","delayed-order","accepted",12,"old-after-hold");
  oldSuccess.observation.observedAt=new Date().toISOString();
  await native(uber,oldSuccess);
  card=(await board()).orders.find(order=>order.order_id===delayedSaved.orderId);
  assert.equal(card.payment_status,"unverified","an older paid event cannot clear a newer unresolved provider hold");
  assert.equal(card.kitchen_eligible,false);

  for(const role of ["anon","authenticated"]){
    await assert.rejects(()=>asActor(db,f.owner,()=>scalar("select public.mealdeck_marketplace_ingest_native_event($1,$2,$3,$4::jsonb)",
      [f.tenantId,f.locationId,uber,JSON.stringify(event)]),role),/permission denied/);
    await assert.rejects(()=>asActor(db,f.owner,()=>scalar("select public.mealdeck_marketplace_observe_bridge($1,$2,$3,$4::jsonb)",
      [f.tenantId,f.locationId,"a".repeat(64),JSON.stringify({connectorId:deliveroo,op:"observe",payload:observation()})]),role),/permission denied/);
  }
  await assert.rejects(()=>board(null),/forbidden|unauthenticated/);
  await assert.rejects(()=>board(f.customer),/forbidden/);
  for(const role of ["anon","authenticated","service_role"]){
    assert.equal(await scalar("select has_table_privilege($1,'mealdeck_private.marketplace_native_events','SELECT')",[role]),false);
    assert.equal(await scalar("select has_table_privilege($1,'mealdeck_private.marketplace_orders','UPDATE')",[role]),false);
  }
  const visible=await board();
  assert.equal(JSON.stringify(visible).includes("a".repeat(64)),false);
  assert.equal(JSON.stringify(visible).includes("token_hash"),false);
  assert.equal(visible.has_more,false);
  assert.deepEqual((await db.query("select (select count(*)::integer from public.orders) orders,(select count(*)::integer from public.kds_tickets) tickets")).rows,directCounts);
  await db.query("insert into mealdeck_private.marketplace_orders(connector_id,tenant_id,location_id,external_order_id,display_reference,snapshot,fulfilment,currency,total_pence,placed_at,platform_state,observed_at) select $1,$2,$3,'bounded-'||n,'bounded-'||n,$4::jsonb,'collection','GBP',1599,now(),'new',now() from generate_series(1,201) n",[deliveroo,f.tenantId,f.locationId,JSON.stringify(observation())]);
  assert.equal((await board()).orders.length,200);
  assert.equal((await board()).has_more,true);
  console.log("PASS marketplace ingestion: explicit commissioning, exact store/profile scope, immutable snapshots, replay/cancellation tombstones, native-only prepaid eligibility, scheduled/cash review, bounded private staff board, untouched direct order/payment/KDS authority");
} finally { await db.close(); }
