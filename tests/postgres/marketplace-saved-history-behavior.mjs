import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { asActor, createDatabase } from "./harness.mjs";
import { setupPaidOrderNumbersFixture } from "./paid-order-numbers-fixture.mjs";
import { buildPaidOrderNumbersSql } from "../../deploy/mealdeck/paid-order-numbers.mjs";

// Synthetic, disposable fixtures only. --native uses the harness's explicit
// empty localhost database guard; this suite never calls a provider or live DB.
const db = await createDatabase(process.argv.includes("--native"), { uuid_ossp });
const scalar = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
const operation = (name) => readFile(new URL("../../deploy/mealdeck/operations/" + name, import.meta.url), "utf8");
const signature = "public.mealdeck_marketplace_history(uuid,uuid,uuid,text,text,text,text,jsonb,uuid)";
const examples = [];
let passed = 0;
async function check(name, action) {
  await action();
  console.log(`PASS marketplace saved history ${++passed}: ${name}`);
}

try {
  const f = await setupPaidOrderNumbersFixture(db);
  await db.exec(buildPaidOrderNumbersSql());
  for (const file of [
    "20261128_marketplace_ledger_foundation.sql",
    "20261129_marketplace_observe_board.sql",
    "20261129_marketplace_native_actions.sql",
    "20261129_just_eat_courier_evidence.sql",
    "20261129_marketplace_kitchen_preparation.sql",
  ]) await db.exec(await operation(file));
  const definitions = async () => (await db.query(`select p.oid::text,p.proname,
    pg_get_functiondef(p.oid) definition,p.proacl::text acl
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','mealdeck_private','mealdeck_ops_private') and p.prokind='f'
      and p.proname<>'mealdeck_marketplace_history' order by p.oid`)).rows;
  const directCounts = () => scalar(`select jsonb_build_object(
    'orders',(select count(*) from public.orders),'tickets',(select count(*) from public.kds_tickets),
    'items',(select count(*) from public.kds_ticket_items),'pass',(select count(*) from public.mealdeck_pass_orders))`);
  const beforeDefinitions = await definitions();
  const beforeDirect = await directCounts();
  const sql = await operation("20261129_marketplace_saved_history.sql");

  await check("independent installation guard, additive definitions, stable scope and exact ACLs", async () => {
    await db.exec("create schema dishbee_private");
    await assert.rejects(() => db.exec(sql), /history_wrong_installation/);
    await db.exec("rollback");
    await db.exec("drop schema dishbee_private");
    await db.exec(sql);
    await db.exec(sql);
    assert.deepEqual(await definitions(), beforeDefinitions);
    assert.deepEqual(await directCounts(), beforeDirect);
    const fn = (await db.query("select provolatile,prosecdef,proconfig from pg_proc where oid=$1::regprocedure", [signature])).rows[0];
    assert.equal(fn.provolatile, "s");
    assert.equal(fn.prosecdef, true);
    assert.ok(fn.proconfig.includes('search_path=""'));
    assert.ok(fn.proconfig.includes("TimeZone=UTC"));
    for (const role of ["anon", "authenticated", "service_role"])
      assert.equal(await scalar("select has_function_privilege($1,$2,'EXECUTE')", [role, signature]), role === "service_role");
    assert.equal(await scalar(`select count(*)::integer from pg_index i join pg_class c on c.oid=i.indexrelid
      where c.relname in ('marketplace_orders_saved_history','marketplace_orders_saved_reference') and i.indpred is null`), 2);
    for (const role of ["anon", "authenticated", "service_role"])
      for (const table of ["marketplace_orders", "marketplace_native_commands", "marketplace_ready_commands"])
        assert.equal(await scalar("select has_table_privilege($1,$2,'SELECT')", [role, "mealdeck_private." + table]), false);
  });

  const profiles = {
    deliveroo: ["deliveroo-order-events", "1"],
    uber_eats: ["uber-eats-order-api", "2"],
    just_eat: ["jet-connect-dispatch", "0.0.1"],
  };
  const capabilities = { accept: false, preparing: false, ready: false, handover: false };
  const createConnector = async (platform, location = f.locationId, station = f.stationId) => {
    const store = "fixture-store-" + f.next();
    const id = await scalar(`insert into mealdeck_private.marketplace_connectors
      (tenant_id,location_id,platform,external_store_id,label,station_id,token_hash,profile_id,profile_version,
       capabilities,ingestion_mode,observe_enabled,commissioned_at,commissioning_reference,permission_reference)
      values($1,$2,$3,$4,$3,$5,$6,$7,$8,$9::jsonb,'native_api',true,now()-interval '1 minute','fixture commissioning','fixture permission') returning id`,
    [f.tenantId, location, platform, store, station, "a".repeat(64), ...profiles[platform], JSON.stringify(capabilities)]);
    return { id, platform, store, location, station };
  };
  const roo = await createConnector("deliveroo");
  const uber = await createConnector("uber_eats");
  const jet = await createConnector("just_eat");
  const base = await scalar("select to_jsonb(date_trunc('second',now())-interval '3 days')");
  const lines = [
    { externalLineId: "frozen-main", name: "Frozen main · original name", quantity: 2, unitPricePence: 500,
      modifiers: [{ name: "No sesame", quantity: 1 }, { name: "Included rice", quantity: 1 }], notes: "Keep both portions separate\nNo onions" },
    { externalLineId: "frozen-drink", name: "Frozen cold drink", quantity: 1, unitPricePence: 200,
      modifiers: [{ name: "No ice", quantity: 1 }], notes: null },
  ];
  const secrets = ["fixture raw payload must stay private", "a".repeat(64)];
  let sequence = 0;
  const seedOrder = async (connector = roo, options = {}) => {
    const id = f.next();
    const externalId = (connector.platform === "deliveroo" ? "gb:" : "external-") + id;
    const items = options.items ?? lines;
    const snapshot = { items, privateFixturePayload: secrets[0] };
    const reference = options.reference ?? `Saved-${++sequence}`;
    await db.query(`insert into mealdeck_private.marketplace_orders
      (id,connector_id,tenant_id,location_id,external_order_id,display_reference,snapshot,fulfilment,currency,
       total_pence,placed_at,received_at,platform_state,observed_at,hold_reason,payment_status,native_verified,
       preparation_requires_confirmation,notes,native_readback_token)
      values($1,$2,$3,$4,$5,$6,$7::jsonb,'platform_delivery','GBP',1200,$8::timestamptz-interval '1 hour',
        $8::timestamptz+$9::integer*interval '1 microsecond',$10,
        case when $11 then now() else $8::timestamptz end,$12,$13,true,false,'Original packing note',$14)`,
    [id, connector.id, f.tenantId, connector.location, externalId, reference, JSON.stringify(snapshot), base,
      options.microseconds ?? sequence, options.state ?? "accepted", options.fresh ?? false,
      options.hold ?? null, options.payment ?? "provider_prepaid", f.next()]);
    await db.query(`insert into mealdeck_private.marketplace_order_items
      (order_id,connector_id,external_line_id,position,name,quantity,unit_price_pence,modifiers,notes)
      select $1,$2,e.value->>'externalLineId',e.position::integer,e.value->>'name',
        (e.value->>'quantity')::integer,(e.value->>'unitPricePence')::integer,e.value->'modifiers',e.value->>'notes'
      from jsonb_array_elements($3::jsonb) with ordinality e(value,position)`, [id, connector.id, JSON.stringify(items)]);
    secrets.push(externalId, connector.store);
    return { id, connector, reference, items };
  };
  const acceptance = async (order, status = "needs_checking", old = true) => {
    const token = f.next();
    secrets.push(token);
    await db.query(`insert into mealdeck_private.marketplace_native_commands
      (connector_id,order_id,actor_id,requested_revision,created_at,status,dispatch_token,dispatch_claimed_at,confirmed_at,problem)
      values($1,$2,$3,1,now()-interval '2 days',$4,$5,
        case when $6 then now()-interval '1 minute' else now() end,
        case when $4='confirmed' then now()-interval '1 day' end,
        case when $4='confirmed' then null else 'dispatch_uncertain' end)`,
    [order.connector.id, order.id, f.owner, status, token, old]);
  };
  const preparation = async (order, status = null) => {
    await db.query("update mealdeck_private.marketplace_order_items set ready_at=now()-interval '2 hours' where order_id=$1", [order.id]);
    await db.query(`insert into mealdeck_private.marketplace_preparation_state
      (order_id,connector_id,snapshot_sha256,revision,packed_at,packed_by,updated_by)
      select id,connector_id,encode(sha256(convert_to(snapshot::text,'UTF8')),'hex'),7,
        now()-interval '1 hour',$2,$2 from mealdeck_private.marketplace_orders where id=$1`, [order.id, f.owner]);
    if (status) {
      const token = f.next();
      secrets.push(token);
      await db.query(`insert into mealdeck_private.marketplace_ready_commands
        (connector_id,order_id,actor_id,source_revision,preparation_revision,snapshot_sha256,
         created_at,dispatch_token,status,transport_outcome,transport_recorded_at)
        select connector_id,order_id,$2,1,revision,snapshot_sha256,now()-interval '30 minutes',$3,$4,
          case when $4='sending' then null when $4='acknowledged' then 'acknowledged' else 'uncertain' end,
          case when $4='sending' then null else now()-interval '20 minutes' end
        from mealdeck_private.marketplace_preparation_state where order_id=$1`, [order.id, f.owner, token, status]);
    }
  };
  const call = (input, { actor = f.owner, role = "service_role", tenant = f.tenantId, location = f.locationId } = {}) =>
    asActor(db, null, () => scalar(`select public.mealdeck_marketplace_history($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)`, [
      actor, tenant, location, input.action, input.platform ?? null, input.view ?? null,
      input.reference ?? null, input.cursor === undefined || input.cursor === null ? null : JSON.stringify(input.cursor), input.orderId ?? null,
    ]), role);
  const listInput = (extra = {}) => ({ action: "list", platform: "all", view: "all", reference: null, cursor: null, ...extra });
  const list = (extra = {}, authority) => call(listInput(extra), authority);
  const detail = (order, authority) => call({ action: "detail", orderId: order.id }, authority);
  const board = () => asActor(db, f.owner, () => scalar("select public.mealdeck_ops_marketplace_board($1,$2)", [f.tenantId, f.locationId]));
  const example = (input, result) => examples.push({ input: { tenantId: f.tenantId, locationId: f.locationId, ...input }, result });
  const assertReadOnly = (result) => {
    assert.equal(result.readOnly, true);
    const order = result.order;
    assert.equal(order.kitchen_eligible, false);
    assert.deepEqual(order.marketplace.capabilities, capabilities);
    assert.equal(order.marketplace.pending_action, null);
    assert.equal(order.native_actions.can_accept, false);
    assert.equal(order.native_actions.can_refresh, false);
    assert.equal(order.native_actions.refresh_mode, "unsupported");
    assert.equal(order.preparation.can_update, false);
    assert.equal(order.preparation.can_send_ready, false);
  };
  const allPages = async (extra = {}) => {
    const rows = [];
    let cursor = null;
    do {
      const page = await list({ ...extra, cursor });
      assert.ok(page.rows.length <= 25);
      assert.equal(page.hasMore, page.nextCursor !== null);
      if (page.hasMore) {
        assert.equal(page.rows.length, 25);
        assert.deepEqual(page.nextCursor, { receivedAt: page.rows.at(-1).receivedAt, orderId: page.rows.at(-1).orderId });
      }
      rows.push(...page.rows);
      cursor = page.nextCursor;
      assert.ok(rows.length < 1000, "pagination must terminate");
    } while (cursor);
    assert.equal(new Set(rows.map((row) => row.orderId)).size, rows.length);
    return rows;
  };

  const oldCancelled = await seedOrder(roo, { state: "cancelled", reference: "Old-cancelled" });
  await acceptance(oldCancelled, "sending");
  const oldHanded = await seedOrder(roo, { state: "handed_over", reference: "Old-handed-over" });
  await preparation(oldHanded, "sending");
  const combined = await seedOrder(roo, { state: "cancelled", hold: "snapshot_changed", reference: "All-review-reasons" });
  await acceptance(combined);
  await preparation(combined, "needs_checking");
  const confirmed = await seedOrder(roo, { state: "handed_over", reference: "Source-completed" });
  await acceptance(confirmed, "confirmed");
  await preparation(confirmed, "acknowledged");
  const unpaid = await seedOrder(uber, { payment: "unverified", reference: "Unpaid-alone" });

  await check("all-age review includes old terminal commands and exactly three ordered reasons", async () => {
    const rows = await allPages({ view: "needs_checking" });
    assert.deepEqual(new Set(rows.map((row) => row.orderId)), new Set([oldCancelled.id, oldHanded.id, combined.id]));
    assert.deepEqual(rows.find((row) => row.orderId === combined.id).reviewReasons,
      ["source_held", "acceptance_unconfirmed", "ready_unconfirmed"]);
    assert.equal(rows.find((row) => row.orderId === oldCancelled.id).acceptanceStatus, "needs_checking");
    assert.equal(rows.find((row) => row.orderId === oldHanded.id).readySignalStatus, "sending");
    const completed = await allPages({ view: "completed" });
    assert.deepEqual(new Set(completed.map((row) => row.orderId)), new Set([oldCancelled.id, oldHanded.id, combined.id, confirmed.id]));
    assert.equal(completed.find((row) => row.orderId === confirmed.id).reviewReasons.length, 0);
    const active = await board();
    assert.equal(active.orders.some((row) => row.order_id === oldCancelled.id || row.order_id === oldHanded.id), false);
    assert.equal(active.orders.some((row) => row.order_id === combined.id), true);
    assert.equal((await detail(unpaid)).reviewReasons.length, 0, "payment status alone does not expand this history filter");
  });

  await check("more than 200 records page with microsecond and tied UUID boundaries without duplicates", async () => {
    for (let n = 0; n < 231; n++) await seedOrder(n % 2 ? roo : uber, {
      reference: `Bulk-${n}`, microseconds: 1000 + Math.floor(n / 3),
    });
    const expected = (await db.query(`select id from mealdeck_private.marketplace_orders
      where tenant_id=$1 and location_id=$2 order by received_at desc,id desc`, [f.tenantId, f.locationId])).rows.map((row) => row.id);
    assert.deepEqual((await allPages()).map((row) => row.orderId), expected);
    const page = await list();
    assert.equal(page.rows.length, 25);
    assert.equal(page.hasMore, true);
    assert.match(page.nextCursor.receivedAt, /\.\d{6}(?:Z|[+-]\d{2}:\d{2})$/);
    example(listInput(), page);
    const next = await list({ cursor: page.nextCursor });
    example(listInput({ cursor: page.nextCursor }), next);
    assert.deepEqual(next.rows.map((row) => row.orderId), expected.slice(25, 50));
    const active = await board();
    assert.equal(active.orders.length, 200);
    assert.equal(active.has_more, true);
    assert.equal(active.orders.some((row) => row.order_id === oldCancelled.id || row.order_id === oldHanded.id), false);
    const olderCursor = { receivedAt: "2000-01-01T00:00:00Z", orderId: f.next() };
    assert.deepEqual((await list({ cursor: olderCursor })).rows, []);
  });

  await check("exact case-sensitive references treat wildcard and quote characters literally", async () => {
    const first = await seedOrder(roo, { reference: "Exact_%'A" });
    const second = await seedOrder(jet, { reference: "Exact_%'A" });
    await seedOrder(roo, { reference: "Exact_otherA" });
    await seedOrder(roo, { reference: "exact_%'a" });
    assert.deepEqual(new Set((await list({ reference: "Exact_%'A" })).rows.map((row) => row.orderId)), new Set([first.id, second.id]));
    assert.deepEqual((await list({ platform: "just_eat", reference: "Exact_%'A" })).rows.map((row) => row.orderId), [second.id]);
    assert.equal((await list({ reference: "Exact_%" })).rows.length, 0);
    assert.equal((await list({ reference: " Exact_%'A " })).reference, "Exact_%'A");
    for (const platform of ["deliveroo", "uber_eats", "just_eat"])
      assert.ok((await allPages({ platform })).every((row) => row.platform === platform));
  });

  await check("strict actions, literal reference bounds and exact finite nonfuture cursor validation", async () => {
    const invalid = [
      { action: "refresh" }, { action: null }, listInput({ platform: "unknown" }), listInput({ platform: null }),
      listInput({ view: "ready" }), listInput({ view: null }), listInput({ orderId: oldCancelled.id }),
      { action: "detail", orderId: oldCancelled.id, platform: "all" },
      { action: "detail", orderId: oldCancelled.id, reference: "x" }, { action: "detail" },
      ...["", " ", "x".repeat(81), "bad\nreference", "bad\u200dreference", "bad\u2028reference", "bad\u{E0001}reference"].map((reference) => listInput({ reference })),
    ];
    const validCursor = { receivedAt: base, orderId: oldCancelled.id };
    for (const cursor of [
      {}, [], "cursor", 1, { ...validCursor, extra: true }, { receivedAt: base }, { orderId: oldCancelled.id },
      { ...validCursor, orderId: "not-a-uuid" }, { ...validCursor, orderId: 1 },
      { ...validCursor, receivedAt: null }, { ...validCursor, receivedAt: "infinity" },
      { ...validCursor, receivedAt: "2026-02-30T00:00:00Z" },
      { ...validCursor, receivedAt: "2026-01-01T00:00:00.1234567Z" },
      { ...validCursor, receivedAt: new Date(Date.now() + 86_400_000).toISOString() },
    ]) invalid.push(listInput({ cursor }));
    for (const input of invalid) await assert.rejects(() => call(input), /history_invalid_request/);
  });

  const viewer = f.next();
  await db.query("insert into auth.users(id,email,email_confirmed_at,is_anonymous) values($1,'saved-viewer@example.invalid',now(),false)", [viewer]);
  await db.query(`insert into public.mealdeck_ops_staff_access(tenant_id,location_id,user_id,role,grant_permissions,deny_permissions)
    values($1,$2,$3,'viewer',array['orders.read'],array['orders.status'])`, [f.tenantId, f.locationId, viewer]);
  await check("current read-only staff succeeds, roles and stale/foreign identity cannot bypass scope", async () => {
    assert.equal((await list({}, { actor: viewer })).rows.length, 25);
    for (const actor of [null, f.customer, f.next()])
      await assert.rejects(() => list({}, { actor }), /history_forbidden/);
    for (const role of ["anon", "authenticated"])
      await assert.rejects(() => list({}, { role }), /permission denied/);
    await assert.rejects(() => scalar(`select public.mealdeck_marketplace_history($1,$2,$3,'list','all','all',null,null,null)`, [f.owner, f.tenantId, f.locationId]), /history_forbidden/);
    await db.exec(`grant execute on function ${signature} to authenticated`);
    await assert.rejects(() => asActor(db, f.owner, async () => {
      await db.query("select set_config('request.jwt.claim.role','service_role',false)");
      return scalar(`select public.mealdeck_marketplace_history($1,$2,$3,'list','all','all',null,null,null)`, [f.owner, f.tenantId, f.locationId]);
    }), /history_forbidden/);
    await db.exec(`revoke execute on function ${signature} from authenticated`);
    await assert.rejects(() => list({}, { tenant: f.next() }), /history_forbidden/);
    await assert.rejects(() => list({}, { location: f.next() }), /history_forbidden/);
    for (const [column, value] of [["banned_until", "now()+interval '1 day'"], ["deleted_at", "now()"], ["email_confirmed_at", "null"], ["is_anonymous", "true"]]) {
      const old = await scalar(`select to_jsonb(${column}) from auth.users where id=$1`, [viewer]);
      await db.query(`update auth.users set ${column}=${value} where id=$1`, [viewer]);
      await assert.rejects(() => list({}, { actor: viewer }), /history_forbidden/);
      await db.query(`update auth.users set ${column}=$2 where id=$1`, [viewer, old]);
    }
    await db.query("update public.mealdeck_ops_staff_access set enabled=false where user_id=$1", [viewer]);
    await assert.rejects(() => detail(oldCancelled, { actor: viewer }), /history_forbidden/);
    await db.query("update public.mealdeck_ops_staff_access set enabled=true,grant_permissions='{}',deny_permissions=array['orders.read'] where user_id=$1", [viewer]);
    await assert.rejects(() => list({}, { actor: viewer }), /history_forbidden/);
    await db.query("update public.mealdeck_ops_staff_access set grant_permissions=array['orders.read'],deny_permissions=array['orders.status'] where user_id=$1", [viewer]);
    await db.query("update public.tenant_locations set active=false where id=$1", [f.locationId]);
    await assert.rejects(() => list(), /history_forbidden/);
    await db.query("update public.tenant_locations set active=true where id=$1", [f.locationId]);
  });

  await check("detail selection is independently scoped and missing or other-kitchen IDs are indistinguishable", async () => {
    const otherLocation = f.next(), otherStation = f.next();
    await db.query("insert into public.tenant_locations(id,tenant_id,name,slug) values($1,$2,'Other fixture kitchen','history-other-kitchen')", [otherLocation, f.tenantId]);
    await db.query("insert into public.kitchen_stations(id,tenant_id,location_id,name,code) values($1,$2,$3,'Other fixture station','history-other')", [otherStation, f.tenantId, otherLocation]);
    const foreign = await seedOrder(await createConnector("deliveroo", otherLocation, otherStation));
    const failure = async (order) => { try { await detail(order); assert.fail("detail unexpectedly exposed an order"); } catch (error) { return { code: error.code, message: error.message }; } };
    assert.deepEqual(await failure(foreign), await failure({ id: f.next() }));
    assert.match((await failure(foreign)).message, /history_order_unavailable/);
    assert.equal((await allPages()).some((row) => row.orderId === foreign.id), false);
  });

  await check("fully commissioned live capabilities are all forced off in saved detail", async () => {
    await db.query(`insert into mealdeck_private.marketplace_native_action_settings
      (connector_id,accept_enabled,refresh_enabled,registration,commissioned_at,commissioning_reference,permission_reference)
      values($1,true,true,'deliveroo_tabletless',now()-interval '1 minute','fixture accepted actions','fixture permission')`, [roo.id]);
    await db.query(`insert into mealdeck_private.marketplace_preparation_settings
      (connector_id,preparation_enabled,ready_enabled,commissioned_at,commissioning_reference,permission_reference)
      values($1,true,true,now()-interval '1 minute','fixture preparation','fixture permission')`, [roo.id]);
    const accepting = await seedOrder(roo, { state: "new", fresh: true });
    assert.equal((await scalar("select mealdeck_private.marketplace_native_action_metadata($1,$2)", [f.owner, accepting.id])).can_accept, true);
    assertReadOnly(await detail(accepting));
    const packed = await seedOrder(roo, { fresh: true });
    await preparation(packed);
    const live = await scalar("select mealdeck_private.marketplace_preparation_metadata($1,$2)", [f.owner, packed.id]);
    assert.equal(live.can_update, true);
    assert.equal(live.can_send_ready, true);
    const saved = await detail(packed);
    assertReadOnly(saved);
    assert.equal(saved.order.preparation.packed_at, live.packed_at);
    assert.deepEqual(saved.order.preparation.item_states, live.item_states);
    example({ action: "detail", orderId: packed.id }, saved);
  });

  await check("complete original food and saved acceptance/preparation survive withdrawal and inactive station", async () => {
    const many = Array.from({ length: 200 }, (_, index) => ({ ...lines[0], externalLineId: `full-line-${index}`, name: `Frozen dish ${index}`, notes: `Original note ${index}` }));
    const full = await seedOrder(roo, { items: many });
    assert.deepEqual((await detail(full)).order.items, many);
    await db.query("update mealdeck_private.marketplace_connectors set observe_enabled=false where id=$1", [roo.id]);
    await db.query("update mealdeck_private.marketplace_native_action_settings set accept_enabled=false,refresh_enabled=false where connector_id=$1", [roo.id]);
    await db.query("update mealdeck_private.marketplace_preparation_settings set preparation_enabled=false,ready_enabled=false where connector_id=$1", [roo.id]);
    await db.query("update public.kitchen_stations set active=false where id=$1", [f.stationId]);
    const saved = await detail(combined, { actor: viewer });
    assertReadOnly(saved);
    assert.equal(saved.order.marketplace.platform_state, "cancelled");
    assert.equal(saved.order.marketplace.sync_state, "needs_checking");
    assert.deepEqual(saved.order.items, lines);
    assert.equal(saved.order.notes, "Original packing note");
    assert.equal(saved.order.preparation.revision, 7);
    assert.ok(saved.order.preparation.packed_at);
    assert.equal(saved.order.preparation.ready_signal.status, "needs_checking");
    assert.equal(saved.order.native_actions.acceptance.status, "needs_checking");
    assert.deepEqual(saved.reviewReasons, ["source_held", "acceptance_unconfirmed", "ready_unconfirmed"]);
    assert.ok((await allPages({ view: "needs_checking" })).some((row) => row.orderId === combined.id));
    example({ action: "detail", orderId: combined.id }, saved);
    assert.deepEqual((await detail(full)).order.items, many);
    await db.query("update public.kitchen_stations set active=true where id=$1", [f.stationId]);
  });

  await check("existing Just Eat courier suppression stays intact and never expands review reasons", async () => {
    const order = await seedOrder(jet);
    await db.query(`insert into mealdeck_private.marketplace_courier_settings
      (connector_id,enabled,commissioned_at,permission_reference,mapping_evidence_reference)
      values($1,true,now()-interval '1 minute','fixture callback permission','fixture mapping')`, [jet.id]);
    const externalId = await scalar("select external_order_id from mealdeck_private.marketplace_orders where id=$1", [order.id]);
    await db.query(`insert into mealdeck_private.marketplace_courier_evidence
      (connector_id,external_order_id,status,reported_at,received_at,latest_event_at,latest_received_at,problem)
      values($1,$2,'driverAtRestaurant',now(),now(),now(),now(),'same_time_conflict')`, [jet.id, externalId]);
    let saved = await detail(order);
    assert.equal(saved.order.courier_evidence.verification, "needs_checking");
    assert.deepEqual(saved.reviewReasons, []);
    assertReadOnly(saved);
    example({ action: "detail", orderId: order.id }, saved);
    await db.query("update mealdeck_private.marketplace_courier_settings set enabled=false where connector_id=$1", [jet.id]);
    assert.equal((await detail(order)).order.courier_evidence, null);
    await db.query("update mealdeck_private.marketplace_courier_settings set enabled=true where connector_id=$1", [jet.id]);
    await db.query("update mealdeck_private.marketplace_orders set platform_state='cancelled' where id=$1", [order.id]);
    assert.equal((await detail(order)).order.courier_evidence, null);
  });

  await check("read-only transactions leave every saved record, claim and direct function untouched", async () => {
    const tableState = async () => {
      const tables = (await db.query(`select n.nspname,c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
        where c.relkind='r' and n.nspname in ('public','mealdeck_private') order by n.nspname,c.relname`)).rows;
      const result = [];
      for (const table of tables) {
        const identifier = [table.nspname, table.relname].map((part) => '"' + part.replaceAll('"', '""') + '"').join(".");
        result.push([identifier, await scalar(`select md5(coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]')::text) from ${identifier} t`)]);
      }
      return result;
    };
    const before = await tableState();
    await db.exec("begin read only");
    try {
      const page = await list();
      const saved = await detail(combined);
      assertReadOnly(saved);
      const encoded = JSON.stringify([page, saved]);
      for (const secret of secrets) assert.equal(encoded.includes(secret), false, "private source/dispatch data must not escape");
      for (const key of ["actor_id", "dispatch_token", "native_readback_token", "token_hash", "external_store_id", "external_order_id", "snapshot_sha256", "privateFixturePayload"])
        assert.equal(encoded.includes('"' + key + '"'), false, key);
      await db.exec("commit");
    } catch (error) { await db.exec("rollback"); throw error; }
    assert.deepEqual(await tableState(), before);
    assert.deepEqual(await definitions(), beforeDefinitions);
    assert.deepEqual(await directCounts(), beforeDirect);
  });

  if (process.argv.includes("--write-examples")) {
    await writeFile("/tmp/mealdeck-history-sql-examples.json", JSON.stringify(examples, null, 2));
    console.log("Synthetic contract examples: /tmp/mealdeck-history-sql-examples.json");
  }
  console.log(`PASS marketplace saved history: ${passed} behavior groups (${db.native ? "native PostgreSQL" : "PGlite"}); no provider/live database calls`);
} finally { await db.close(); }
