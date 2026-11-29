import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { asActor, createDatabase } from "./harness.mjs";
import { setupPaidOrderNumbersFixture } from "./paid-order-numbers-fixture.mjs";
import { buildPaidOrderNumbersSql } from "../../deploy/mealdeck/paid-order-numbers.mjs";

// Disposable fixtures only. No provider request or live database is involved.
const db = await createDatabase(process.argv.includes("--native"), { uuid_ossp });
const scalar = async (sql, args = [], client = db) =>
  Object.values((await client.query(sql, args)).rows[0])[0];
const operation = (name) =>
  readFile(new URL("../../deploy/mealdeck/operations/" + name, import.meta.url), "utf8");
let passed = 0;
async function check(name, action) {
  await action();
  console.log(`PASS marketplace preparation ${++passed}: ${name}`);
}

try {
  const f = await setupPaidOrderNumbersFixture(db);
  await db.exec(buildPaidOrderNumbersSql());
  for (const file of [
    "20261128_marketplace_ledger_foundation.sql",
    "20261129_marketplace_observe_board.sql",
    "20261129_marketplace_native_actions.sql",
    "20261129_just_eat_courier_evidence.sql",
  ])
    await db.exec(await operation(file));
  const untouched = () =>
    db.query(`select p.proname,pg_get_functiondef(p.oid) definition,p.proacl::text acl
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f'
      and p.proname not in ('mealdeck_ops_marketplace_board','mealdeck_marketplace_native_action_begin',
        'mealdeck_marketplace_preparation_begin','mealdeck_marketplace_ready_result') order by p.proname`);
  const beforeDefinitions = (await untouched()).rows;
  const directCounts = () =>
    scalar(`select jsonb_build_object(
    'orders',(select count(*) from public.orders),'tickets',(select count(*) from public.kds_tickets),
    'ticketItems',(select count(*) from public.kds_ticket_items),'pass',(select count(*) from public.mealdeck_pass_orders))`);
  const beforeCounts = await directCounts();
  const sql = await operation("20261129_marketplace_kitchen_preparation.sql");
  await db.exec(sql);
  const profiles = {
    deliveroo: ["deliveroo-order-events", "1"],
    uber_eats: ["uber-eats-order-api", "2"],
    just_eat: ["jet-connect-dispatch", "0.0.1"],
  };
  const caps = { accept: false, preparing: false, ready: false, handover: false };
  let sequence = 0;
  const start = Date.now() - 120_000;
  const now = () => new Date().toISOString();
  const createConnector = async (platform) => {
    const store = f.next();
    const id = await scalar(
      `insert into mealdeck_private.marketplace_connectors
      (tenant_id,location_id,platform,external_store_id,label,station_id,token_hash,profile_id,profile_version,
       capabilities,ingestion_mode,observe_enabled,commissioned_at,commissioning_reference,permission_reference)
      values($1,$2,$3,$4,$3,$5,$6,$7,$8,$9::jsonb,'native_api',true,now(),'fixture observation','fixture permission') returning id`,
      [
        f.tenantId,
        f.locationId,
        platform,
        store,
        f.stationId,
        "a".repeat(64),
        ...profiles[platform],
        JSON.stringify(caps),
      ],
    );
    return { id, platform, store };
  };
  const roo = await createConnector("deliveroo");
  const uber = await createConnector("uber_eats");
  const jet = await createConnector("just_eat");
  const lines = [
    {
      externalLineId: "line-main",
      name: "Frozen main",
      quantity: 2,
      unitPricePence: 500,
      modifiers: [
        { name: "No sesame", quantity: 1 },
        { name: "Included rice", quantity: 1 },
      ],
      notes: "Keep both portions separate",
    },
    {
      externalLineId: "line-drink",
      name: "Frozen cold drink",
      quantity: 1,
      unitPricePence: 200,
      modifiers: [{ name: "No ice", quantity: 1 }],
      notes: null,
    },
  ];
  const event = (connector, id, state = "accepted", extra = {}) => ({
    platform: connector.platform,
    externalStoreId: connector.store,
    externalOrderId: id,
    eventId: "preparation-fixture-" + ++sequence,
    bodySha256: "b".repeat(64),
    occurredAt: new Date(start + sequence * 100).toISOString(),
    kind: "order",
    paymentEvidence: { responsibility: "platform", cashDuePence: 0 },
    notBefore: null,
    holdReason: null,
    observation: {
      platform: connector.platform,
      externalStoreId: connector.store,
      externalOrderId: id,
      displayReference: "00A-7",
      state,
      fulfilment: "platform_delivery",
      paymentResponsibility: "platform",
      paymentStatus: "provider_prepaid",
      cashDuePence: 0,
      currency: "GBP",
      totalPence: 1200,
      placedAt: new Date(start - 60_000).toISOString(),
      observedAt: now(),
      evidence: {
        profileId: profiles[connector.platform][0],
        profileVersion: profiles[connector.platform][1],
      },
      items: lines,
      notes: "Original packing note",
      ...(connector.platform === "deliveroo" ? { preparationRequiresConfirmation: false } : {}),
      ...extra,
    },
  });
  const native = (connector, value, client = db) =>
    asActor(
      client,
      null,
      () =>
        scalar(
          "select public.mealdeck_marketplace_ingest_native_event($1,$2,$3,$4::jsonb)",
          [f.tenantId, f.locationId, connector.id, JSON.stringify(value)],
          client,
        ),
      "service_role",
    );
  const createOrder = async (connector = roo, state = "accepted", extra = {}) => {
    const externalId = (connector.platform === "deliveroo" ? "gb:" : "") + f.next();
    const received = await native(connector, event(connector, externalId, state, extra));
    return { id: received.orderId, externalId, connector };
  };
  const cancel = (order, client = db) =>
    native(
      order.connector,
      {
        ...event(order.connector, order.externalId),
        kind: "cancelled",
        observation: null,
      },
      client,
    );
  const commission = (connector, preparation = true, ready = true) =>
    db.query(
      `insert into mealdeck_private.marketplace_preparation_settings
      (connector_id,preparation_enabled,ready_enabled,commissioned_at,commissioning_reference,permission_reference)
    values($1,$2,$3,now(),'fixture kitchen commissioning','fixture preparation and ready permission')
    on conflict(connector_id) do update set preparation_enabled=excluded.preparation_enabled,
      ready_enabled=excluded.ready_enabled,commissioned_at=excluded.commissioned_at,
      commissioning_reference=excluded.commissioning_reference,permission_reference=excluded.permission_reference`,
      [connector.id, preparation, ready],
    );
  const actionCommission = (connector, enabled = true) =>
    db.query(
      `insert into mealdeck_private.marketplace_native_action_settings
      (connector_id,accept_enabled,refresh_enabled,registration,commissioned_at,commissioning_reference,permission_reference)
    values($1,$2,$2,$3,now(),'fixture action commissioning','fixture provider permission')
    on conflict(connector_id) do update set accept_enabled=excluded.accept_enabled,refresh_enabled=excluded.refresh_enabled,
      commissioned_at=excluded.commissioned_at`,
      [
        connector.id,
        enabled,
        connector.platform === "deliveroo" ? "deliveroo_tabletless" : "uber_order_manager_standard",
      ],
    );
  const board = (actor = f.owner) =>
    asActor(db, actor, () =>
      scalar("select public.mealdeck_ops_marketplace_board($1,$2)", [f.tenantId, f.locationId]),
    );
  const card = async (order) => (await board()).orders.find((value) => value.order_id === order.id);
  const sourceRow = (order) =>
    scalar("select to_jsonb(o) from mealdeck_private.marketplace_orders o where id=$1", [order.id]);
  const begin = (
    order,
    action = "inspect",
    sourceRevision = 1,
    preparationRevision = 0,
    line = null,
    value = null,
    client = db,
    actor = f.owner,
    role = "service_role",
    tenant = f.tenantId,
    location = f.locationId,
  ) =>
    asActor(
      client,
      null,
      () =>
        scalar(
          "select public.mealdeck_marketplace_preparation_begin($1,$2,$3,$4,$5,$6,$7,$8,$9)",
          [
            actor,
            tenant,
            location,
            order.id,
            action,
            sourceRevision,
            preparationRevision,
            line,
            value,
          ],
          client,
        ),
      role,
    );
  const change = async (order, action, line = null, value = null) => {
    const context = await begin(order);
    return begin(order, action, context.revision, context.preparation.revision, line, value);
  };
  const packedOrder = async (connector = roo, state = "accepted", extra = {}) => {
    const order = await createOrder(connector, state, extra);
    for (const line of lines) await change(order, "set_item_ready", line.externalLineId, true);
    await change(order, "set_packed", null, true);
    return order;
  };
  const claim = (order) => change(order, "claim_ready");
  const record = (
    order,
    context,
    outcome = "acknowledged",
    client = db,
    token = context.dispatchToken,
    command = context.preparation.ready_signal.command_id,
    tenant = f.tenantId,
    location = f.locationId,
    role = "service_role",
  ) =>
    asActor(
      client,
      null,
      () =>
        scalar(
          "select public.mealdeck_marketplace_ready_result($1,$2,$3,$4,$5,$6)",
          [tenant, location, order.id, command, token, outcome],
          client,
        ),
      role,
    );
  const accept = (order, client = db) =>
    asActor(
      client,
      null,
      () =>
        scalar(
          "select public.mealdeck_marketplace_native_action_begin($1,$2,$3,$4,'accept',1)",
          [f.owner, f.tenantId, f.locationId, order.id],
          client,
        ),
      "service_role",
    );
  const stateCount = (order) =>
    scalar(
      "select count(*)::integer from mealdeck_private.marketplace_preparation_state where order_id=$1",
      [order.id],
    );
  const commandCount = (order) =>
    scalar(
      "select count(*)::integer from mealdeck_private.marketplace_ready_commands where order_id=$1",
      [order.id],
    );
  const assertContext = (value) => {
    assert.deepEqual(
      Object.keys(value).sort(),
      [
        "version",
        "tenantId",
        "locationId",
        "orderId",
        "connectorId",
        "platform",
        "externalStoreId",
        "externalOrderId",
        "serverTime",
        "revision",
        "platformState",
        "preparation",
        "execute",
        "dispatchToken",
        "occurredAt",
      ].sort(),
    );
    assert.equal(value.tenantId, f.tenantId);
    assert.equal(value.locationId, f.locationId);
    assert.ok(Math.abs(Date.now() - Date.parse(value.serverTime)) < 60_000);
    assert.equal(value.execute, value.dispatchToken !== null);
    assert.equal(value.execute, value.occurredAt !== null);
    assert.deepEqual(
      Object.keys(value.preparation).sort(),
      [
        "revision",
        "item_states",
        "packed_at",
        "can_update",
        "can_send_ready",
        "ready_signal",
      ].sort(),
    );
    assert.deepEqual(
      value.preparation.item_states.map((item) => item.external_line_id),
      lines.map((line) => line.externalLineId),
    );
  };

  await check(
    "repeatable additive installation preserves existing authority and keeps tables private",
    async () => {
      await db.exec(sql);
      assert.deepEqual((await untouched()).rows, beforeDefinitions);
      for (const table of [
        "marketplace_preparation_settings",
        "marketplace_preparation_state",
        "marketplace_ready_commands",
      ]) {
        assert.equal(
          await scalar("select relrowsecurity from pg_class where oid=$1::regclass", [
            "mealdeck_private." + table,
          ]),
          true,
        );
        for (const role of ["anon", "authenticated", "service_role"])
          assert.equal(
            await scalar("select has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE')", [
              role,
              "mealdeck_private." + table,
            ]),
            false,
          );
      }
      const order = await createOrder();
      const context = await begin(order);
      assertContext(context);
      assert.equal(context.preparation.revision, 0);
      assert.equal(context.preparation.can_update, false);
      assert.equal(context.preparation.can_send_ready, false);
      assert.equal(context.preparation.ready_signal, null);
      await assert.rejects(
        () => begin(order, "set_item_ready", 1, 0, "line-main", true),
        /preparation_unavailable/,
      );
      await db.query(
        "insert into mealdeck_private.marketplace_preparation_settings(connector_id) values($1)",
        [roo.id],
      );
      await assert.rejects(
        () =>
          db.query(
            "update mealdeck_private.marketplace_preparation_settings set ready_enabled=true where connector_id=$1",
            [roo.id],
          ),
        /check constraint/,
      );
      await assert.rejects(
        () =>
          db.query(
            "update mealdeck_private.marketplace_preparation_settings set preparation_enabled=true where connector_id=$1",
            [roo.id],
          ),
        /check constraint/,
      );
      for (const connector of [roo, uber, jet]) await commission(connector);
      await actionCommission(roo);
      await actionCommission(uber);
    },
  );

  await check(
    "actual service role, current actor, tenant/kitchen and strict inputs guard every invocation",
    async () => {
      const order = await createOrder();
      for (const role of ["anon", "authenticated"])
        await assert.rejects(
          () => begin(order, "inspect", 1, 0, null, null, db, f.owner, role),
          /permission denied/,
        );
      await assert.rejects(
        () => begin(order, "inspect", 1, 0, null, null, db, f.customer),
        /preparation_forbidden/,
      );
      await assert.rejects(
        () => begin(order, "inspect", 1, 0, null, null, db, f.owner, "service_role", f.next()),
        /preparation_forbidden/,
      );
      await assert.rejects(
        () =>
          begin(
            order,
            "inspect",
            1,
            0,
            null,
            null,
            db,
            f.owner,
            "service_role",
            f.tenantId,
            f.next(),
          ),
        /preparation_forbidden/,
      );
      await db.query("update auth.users set banned_until=now()+interval '1 day' where id=$1", [
        f.owner,
      ]);
      await assert.rejects(() => begin(order), /preparation_forbidden/);
      await db.query("update auth.users set banned_until=null where id=$1", [f.owner]);
      for (const args of [
        ["inspect", 0, 0, null, null],
        ["inspect", 1, -1, null, null],
        ["inspect", 1, 0, "line-main", null],
        ["claim_ready", 1, 0, null, true],
        ["set_item_ready", 1, 0, null, true],
        ["set_item_ready", 1, 0, "line-main", null],
        ["set_item_ready", 1, 0, " line-main", true],
        ["set_packed", 1, 0, "line-main", true],
        ["set_packed", 1, 0, null, null],
        ["accept", 1, 0, null, null],
      ])
        await assert.rejects(() => begin(order, ...args), /preparation_invalid/);
      await assert.rejects(
        () => begin(order, "set_item_ready", 1, 0, "missing-line", true),
        /preparation_invalid/,
      );
      await db.exec(
        "grant execute on function public.mealdeck_marketplace_preparation_begin(uuid,uuid,uuid,uuid,text,bigint,bigint,text,boolean) to authenticated",
      );
      await assert.rejects(
        () =>
          asActor(db, f.owner, async () => {
            await db.query("select set_config('request.jwt.claim.role','service_role',false)");
            return scalar(
              "select public.mealdeck_marketplace_preparation_begin($1,$2,$3,$4,'inspect',1,0,null,null)",
              [f.owner, f.tenantId, f.locationId, order.id],
            );
          }),
        /preparation_forbidden/,
      );
      await db.exec(
        "revoke execute on function public.mealdeck_marketplace_preparation_begin(uuid,uuid,uuid,uuid,text,bigint,bigint,text,boolean) from authenticated",
      );
      assert.equal(await stateCount(order), 0);
    },
  );

  await check(
    "only complete, prepaid, due native source orders can acquire local readiness",
    async () => {
      const order = await createOrder();
      for (const [column, bad, restore] of [
        ["platform_state", "new", "accepted"],
        ["platform_state", "cancelled", "accepted"],
        ["platform_state", "handed_over", "accepted"],
        ["payment_status", "cash_due", "provider_prepaid"],
        ["hold_reason", "snapshot_changed", null],
        ["preparation_requires_confirmation", true, false],
      ]) {
        await db.query(`update mealdeck_private.marketplace_orders set ${column}=$1 where id=$2`, [
          bad,
          order.id,
        ]);
        assert.equal((await begin(order)).preparation.can_update, false, column);
        await assert.rejects(
          () => begin(order, "set_item_ready", 1, 0, "line-main", true),
          /preparation_unavailable/,
        );
        await db.query(`update mealdeck_private.marketplace_orders set ${column}=$1 where id=$2`, [
          restore,
          order.id,
        ]);
      }
      await db.query(
        "update mealdeck_private.marketplace_orders set payment_status='unverified',native_verified=false where id=$1",
        [order.id],
      );
      assert.equal((await begin(order)).preparation.can_update, false);
      await db.query(
        "update mealdeck_private.marketplace_orders set native_verified=true,payment_status='provider_prepaid',not_before=now()+interval '1 hour' where id=$1",
        [order.id],
      );
      assert.equal((await begin(order)).preparation.can_update, false);
      await db.query("update mealdeck_private.marketplace_orders set not_before=null where id=$1", [
        order.id,
      ]);
      for (const [column, bad, restore] of [
        ["profile_version", "future", "1"],
        ["ingestion_mode", "bridge", "native_api"],
        ["observe_enabled", false, true],
      ]) {
        await db.query(
          `update mealdeck_private.marketplace_connectors set ${column}=$1 where id=$2`,
          [bad, roo.id],
        );
        assert.equal((await begin(order)).preparation.can_update, false, column);
        await db.query(
          `update mealdeck_private.marketplace_connectors set ${column}=$1 where id=$2`,
          [restore, roo.id],
        );
      }
      await db.query("update public.kitchen_stations set active=false where id=$1", [f.stationId]);
      assert.equal((await begin(order)).preparation.can_update, false);
      await db.query("update public.kitchen_stations set active=true where id=$1", [f.stationId]);
      for (const table of ["marketplace_connectors", "marketplace_preparation_settings"]) {
        const key = table === "marketplace_connectors" ? "id" : "connector_id";
        await db.query(
          `update mealdeck_private.${table} set commissioned_at=now()+interval '1 day' where ${key}=$1`,
          [roo.id],
        );
        assert.equal((await begin(order)).preparation.can_update, false, "future " + table);
        await db.query(
          `update mealdeck_private.${table} set commissioned_at=now() where ${key}=$1`,
          [roo.id],
        );
      }
      await db.query(
        "update mealdeck_private.marketplace_order_items set quantity=3 where order_id=$1 and external_line_id='line-main'",
        [order.id],
      );
      assert.equal(
        (await begin(order)).preparation.can_update,
        false,
        "line quantities must match the frozen snapshot",
      );
      await db.query(
        "update mealdeck_private.marketplace_order_items set quantity=2 where order_id=$1 and external_line_id='line-main'",
        [order.id],
      );
      assert.equal((await begin(order)).preparation.can_update, true);
      const justEatNew = await createOrder(jet, "new");
      assert.equal(
        (await begin(justEatNew)).preparation.can_update,
        false,
        "JET injection is not merchant acceptance",
      );
    },
  );

  await check(
    "whole-line readiness preserves all units, modifiers, commercial and direct-order facts",
    async () => {
      const order = await createOrder();
      const before = await sourceRow(order);
      let value = await change(order, "set_item_ready", "line-main", true);
      assertContext(value);
      assert.equal(value.preparation.revision, 1);
      assert.ok(value.preparation.item_states[0].ready_at);
      assert.equal(value.preparation.item_states[1].ready_at, null);
      const firstAt = value.preparation.item_states[0].ready_at;
      value = await change(order, "set_item_ready", "line-main", true);
      assert.equal(value.preparation.revision, 1);
      assert.equal(value.preparation.item_states[0].ready_at, firstAt);
      await assert.rejects(
        () => begin(order, "set_item_ready", 1, 0, "line-drink", true),
        /preparation_changed/,
      );
      await assert.rejects(
        () => begin(order, "set_item_ready", 2, 1, "line-drink", true),
        /preparation_changed/,
      );
      await assert.rejects(() => change(order, "set_packed", null, true), /all_items_required/);
      value = await change(order, "set_item_ready", "line-drink", true);
      assert.equal(value.preparation.revision, 2);
      assert.equal(value.preparation.packed_at, null);
      value = await change(order, "set_packed", null, true);
      assert.equal(value.preparation.revision, 3);
      assert.ok(value.preparation.packed_at);
      assert.equal(value.preparation.can_send_ready, true);
      const packedAt = value.preparation.packed_at;
      value = await change(order, "set_packed", null, true);
      assert.equal(value.preparation.revision, 3);
      assert.equal(value.preparation.packed_at, packedAt);
      assert.deepEqual(await sourceRow(order), before);
      assert.deepEqual((await card(order)).items, lines);
      assert.deepEqual(await directCounts(), beforeCounts);
    },
  );

  await check(
    "unready invalidates packing atomically and explicit unpack does not erase food readiness",
    async () => {
      const order = await packedOrder();
      let value = await change(order, "set_item_ready", "line-main", false);
      assert.equal(value.preparation.revision, 4);
      assert.equal(value.preparation.packed_at, null);
      assert.equal(value.preparation.can_send_ready, false);
      assert.equal(value.preparation.item_states[0].ready_at, null);
      assert.ok(value.preparation.item_states[1].ready_at);
      await change(order, "set_item_ready", "line-main", true);
      await change(order, "set_packed", null, true);
      value = await change(order, "set_packed", null, false);
      assert.equal(value.preparation.revision, 7);
      assert.equal(value.preparation.packed_at, null);
      assert.ok(value.preparation.item_states.every((line) => line.ready_at));
      value = await change(order, "set_packed", null, false);
      assert.equal(value.preparation.revision, 7);
    },
  );

  await check(
    "ready signaling is separately commissioned and restricted to original Deliveroo platform delivery",
    async () => {
      const order = await packedOrder();
      await commission(roo, true, false);
      assert.equal((await begin(order)).preparation.can_update, true);
      await assert.rejects(() => claim(order), /ready_unavailable/);
      await commission(roo);
      await actionCommission(roo, false);
      await assert.rejects(() => claim(order), /ready_unavailable/);
      await actionCommission(roo);
      for (const timestamp of ["infinity", "-infinity"]) {
        await db.query(
          "update mealdeck_private.marketplace_native_action_settings set commissioned_at=$1::timestamptz where connector_id=$2",
          [timestamp, roo.id],
        );
        assert.equal((await begin(order)).preparation.can_send_ready, false);
      }
      await actionCommission(roo);
      await db.query(
        "update mealdeck_private.marketplace_native_action_settings set accept_enabled=false where connector_id=$1",
        [roo.id],
      );
      assert.equal(
        (await begin(order)).preparation.can_send_ready,
        true,
        "new acceptance switch does not replace ready approval",
      );
      await actionCommission(roo);
      for (const connector of [uber, jet]) {
        const other = await packedOrder(connector);
        assert.equal((await begin(other)).preparation.can_update, true);
        await assert.rejects(() => claim(other), /ready_unavailable/);
        assert.equal(await commandCount(other), 0);
      }
      for (const fulfilment of ["collection", "merchant_delivery"]) {
        const other = await packedOrder(roo, "accepted", { fulfilment });
        await assert.rejects(() => claim(other), /ready_unavailable/);
      }
      const alreadyReady = await packedOrder(roo, "ready");
      await assert.rejects(() => claim(alreadyReady), /ready_unavailable/);
      assert.equal((await begin(alreadyReady)).preparation.ready_signal, null);
    },
  );

  await check(
    "the one durable ready claim freezes local work and never reissues its private token",
    async () => {
      const order = await packedOrder();
      const before = await sourceRow(order);
      await db.exec("set timezone='Asia/Kolkata'");
      let context;
      try {
        context = await claim(order);
        assert.match(context.occurredAt, /(?:Z|\+00:00)$/);
        assert.equal((await card(order)).preparation.ready_signal.requested_at, context.occurredAt);
      } finally {
        await db.exec("set timezone='UTC'");
      }
      assertContext(context);
      assert.equal(context.execute, true);
      assert.equal(context.preparation.revision, 4);
      assert.equal(context.preparation.ready_signal.status, "sending");
      assert.equal(context.preparation.ready_signal.problem, "awaiting_acknowledgement");
      assert.equal(context.preparation.ready_signal.acknowledged_at, null);
      assert.equal(context.occurredAt, context.preparation.ready_signal.requested_at);
      assert.equal(context.preparation.can_update, false);
      assert.equal(context.preparation.can_send_ready, false);
      const replay = await begin(order, "claim_ready", 999, 999);
      assert.equal(replay.execute, false);
      assert.equal(replay.dispatchToken, null);
      assert.equal(replay.occurredAt, null);
      assert.deepEqual(replay.preparation, context.preparation);
      await assert.rejects(
        () => change(order, "set_item_ready", "line-main", false),
        /preparation_unavailable/,
      );
      await assert.rejects(
        () => change(order, "set_packed", null, false),
        /preparation_unavailable/,
      );
      assert.equal(await commandCount(order), 1);
      const safe = JSON.stringify((await card(order)).preparation);
      assert.ok(!safe.includes(context.dispatchToken));
      assert.ok(!safe.includes("snapshot_sha256"));
      assert.deepEqual(await sourceRow(order), before);
      // Stored status does not become an invented failure or provider confirmation on a timer.
      // Age the complete local fixture together, preserving its chronological proof.
      await db.query(
        "update mealdeck_private.marketplace_order_items set ready_at=ready_at-interval '1 minute' where order_id=$1",
        [order.id],
      );
      await db.query(
        "update mealdeck_private.marketplace_preparation_state set packed_at=packed_at-interval '1 minute',created_at=created_at-interval '1 minute',updated_at=updated_at-interval '1 minute' where order_id=$1",
        [order.id],
      );
      await db.query(
        "update mealdeck_private.marketplace_ready_commands set created_at=created_at-interval '1 minute' where order_id=$1",
        [order.id],
      );
      const aged = (await begin(order)).preparation;
      assert.equal(aged.ready_signal.status, "sending");
      assert.ok(Date.parse(aged.ready_signal.requested_at) >= Date.parse(aged.packed_at));
    },
  );

  await check(
    "immutable transport receipts acknowledge only the signal and advance an independent revision once",
    async () => {
      for (const outcome of ["acknowledged", "uncertain", "rejected"]) {
        const order = await packedOrder();
        const context = await claim(order);
        const before = await sourceRow(order);
        await assert.rejects(
          () => record(order, context, outcome, db, f.next()),
          /result_unavailable/,
        );
        await assert.rejects(
          () => record(order, context, outcome, db, context.dispatchToken, f.next()),
          /result_unavailable/,
        );
        await assert.rejects(
          () =>
            record(
              order,
              context,
              outcome,
              db,
              context.dispatchToken,
              context.preparation.ready_signal.command_id,
              f.next(),
            ),
          /preparation_forbidden/,
        );
        await assert.rejects(() => record(order, context, "confirmed"), /preparation_invalid/);
        const saved = await record(order, context, outcome);
        assert.deepEqual(
          Object.keys(saved).sort(),
          ["recorded", "commandId", "checkedAt", "preparationRevision"].sort(),
        );
        assert.equal(saved.recorded, true);
        assert.equal(saved.preparationRevision, 5);
        assert.equal(saved.commandId, context.preparation.ready_signal.command_id);
        assert.ok(Math.abs(Date.now() - Date.parse(saved.checkedAt)) < 60_000);
        const again = await record(order, context, outcome);
        assert.equal(again.preparationRevision, 5);
        await assert.rejects(
          () => record(order, context, outcome === "acknowledged" ? "uncertain" : "acknowledged"),
          /result_conflict/,
        );
        const view = (await begin(order)).preparation;
        assert.equal(view.revision, 5);
        assert.equal(
          view.ready_signal.status,
          outcome === "acknowledged" ? "acknowledged" : "needs_checking",
        );
        assert.equal(
          view.ready_signal.problem,
          outcome === "acknowledged"
            ? null
            : outcome === "rejected"
              ? "provider_rejected"
              : "dispatch_uncertain",
        );
        assert.equal(view.ready_signal.acknowledged_at !== null, outcome === "acknowledged");
        assert.deepEqual(await sourceRow(order), before);
        assert.equal((await begin(order, "claim_ready", 1, 0)).execute, false);
        // An ordinary later acceptance/preparation event cannot confirm the signal.
        await native(roo, event(roo, order.externalId, "preparing"));
        assert.equal(
          (await begin(order)).preparation.ready_signal.status,
          view.ready_signal.status,
        );
      }
    },
  );

  await check(
    "cancellation and approval withdrawal retain history and permit recording the original transport fact",
    async () => {
      const order = await packedOrder();
      const context = await claim(order);
      await commission(roo, false, false);
      await actionCommission(roo, false);
      await cancel(order);
      const before = await sourceRow(order);
      const result = await record(order, context, "acknowledged");
      assert.equal(result.preparationRevision, 5);
      const current = await begin(order);
      assert.equal(current.platformState, "cancelled");
      assert.ok(current.preparation.packed_at);
      assert.equal(current.preparation.ready_signal.status, "acknowledged");
      assert.equal(current.preparation.can_update, false);
      assert.equal(current.preparation.can_send_ready, false);
      assert.equal((await begin(order, "claim_ready", 1, 0)).execute, false);
      assert.deepEqual(await sourceRow(order), before);
      await db.query("update public.kitchen_stations set active=false where id=$1", [f.stationId]);
      const inactive = (await card(order)).preparation;
      assert.equal(inactive.ready_signal.command_id, context.preparation.ready_signal.command_id);
      assert.equal(inactive.can_update, false);
      await db.query("update public.kitchen_stations set active=true where id=$1", [f.stationId]);
      await commission(roo);
      await actionCommission(roo);
      const local = await packedOrder();
      await commission(roo, false, false);
      assert.equal((await begin(local)).preparation.revision, 3);
      assert.ok((await begin(local)).preparation.packed_at);
      await assert.rejects(
        () => change(local, "set_packed", null, false),
        /preparation_unavailable/,
      );
      await commission(roo);
    },
  );

  await check(
    "changed source food blocks work without replacing purchased content or readiness history",
    async () => {
      const order = await createOrder();
      await change(order, "set_item_ready", "line-main", true);
      const before = await sourceRow(order);
      await native(
        roo,
        event(roo, order.externalId, "accepted", {
          items: [{ ...lines[0], quantity: 3 }, lines[1]],
        }),
      );
      const current = await begin(order);
      assert.equal(current.preparation.revision, 1);
      assert.equal(current.preparation.can_update, false);
      assert.ok(current.preparation.item_states[0].ready_at);
      assert.equal((await sourceRow(order)).hold_reason, "snapshot_changed");
      assert.deepEqual((await sourceRow(order)).snapshot, before.snapshot);
      await assert.rejects(
        () => change(order, "set_item_ready", "line-drink", true),
        /preparation_unavailable/,
      );
      assert.deepEqual((await card(order)).items, lines);
    },
  );

  await check("audit failure rolls back the complete local mutation", async () => {
    const order = await createOrder();
    await db.exec(`create function mealdeck_private.fixture_preparation_audit_failure() returns trigger language plpgsql as $$
      begin if new.action='marketplace.preparation.set_item_ready' then raise exception 'fixture_preparation_audit_failure'; end if; return new; end $$;
      create trigger fixture_preparation_audit_failure before insert on public.mealdeck_ops_audit_log for each row execute function mealdeck_private.fixture_preparation_audit_failure()`);
    await assert.rejects(
      () => change(order, "set_item_ready", "line-main", true),
      /fixture_preparation_audit_failure/,
    );
    assert.equal(await stateCount(order), 0);
    assert.equal(
      await scalar(
        "select count(*)::integer from mealdeck_private.marketplace_order_items where order_id=$1 and ready_at is not null",
        [order.id],
      ),
      0,
    );
    await db.exec(
      "drop trigger fixture_preparation_audit_failure on public.mealdeck_ops_audit_log; drop function mealdeck_private.fixture_preparation_audit_failure()",
    );
  });

  await check(
    "future or infinite acceptance commissioning no longer grants a first acceptance",
    async () => {
      for (const time of ["future", "infinity", "-infinity"]) {
        const order = await createOrder(roo, "new");
        await db.query(
          "update mealdeck_private.marketplace_native_action_settings set commissioned_at=case when $1='future' then now()+interval '1 day' else $1::timestamptz end where connector_id=$2",
          [time, roo.id],
        );
        assert.equal((await card(order)).native_actions.can_accept, false);
        await assert.rejects(() => accept(order), /accept_unavailable/);
        assert.equal(
          await scalar(
            "select count(*)::integer from mealdeck_private.marketplace_native_commands where order_id=$1",
            [order.id],
          ),
          0,
        );
      }
      await actionCommission(roo);
      const order = await createOrder(roo, "new");
      const claimed = await accept(order);
      assert.equal(claimed.execute, true);
      await native(roo, event(roo, order.externalId, "accepted"));
      assert.equal((await card(order)).native_actions.acceptance.status, "confirmed");
      await actionCommission(roo, false);
      assert.equal((await card(order)).native_actions.acceptance.status, "confirmed");
      await actionCommission(roo);
    },
  );

  await check(
    "Just Eat courier evidence and all unrelated direct/order/printing definitions remain intact",
    async () => {
      const order = await createOrder(jet, "new");
      await db.query(
        `insert into mealdeck_private.marketplace_courier_settings
      (connector_id,enabled,commissioned_at,permission_reference,mapping_evidence_reference)
      values($1,true,now(),'fixture callback permission','fixture exact dispatch mapping')`,
        [jet.id],
      );
      await asActor(
        db,
        null,
        () =>
          scalar("select public.mealdeck_marketplace_receive_courier_status($1,$2,$3,$4::jsonb)", [
            f.tenantId,
            f.locationId,
            jet.id,
            JSON.stringify({
              externalStoreId: jet.store,
              externalOrderId: order.externalId,
              status: "driverAtRestaurant",
              happenedAt: now(),
              bodySha256: "c".repeat(64),
            }),
          ]),
        "service_role",
      );
      const row = await card(order);
      assert.equal(row.courier_evidence.status, "driverAtRestaurant");
      assert.equal(row.preparation.can_update, false);
      assert.equal(row.kitchen_eligible, false);
      assert.equal(row.native_actions.acceptance, null);
      assert.deepEqual((await untouched()).rows, beforeDefinitions);
      assert.deepEqual(await directCounts(), beforeCounts);
    },
  );

  if (db.native) {
    const other = new pg.Client(db.config);
    await other.connect();
    other.exec = (text) => other.query(text);
    const waitForLock = async () => {
      for (let n = 0; n < 100; n++) {
        if (
          await scalar(
            "select exists(select 1 from pg_stat_activity where pid=$1 and wait_event_type='Lock')",
            [other.processID],
          )
        )
          return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.fail(
        "competing preparation operation must wait on its connector or commissioning lock",
      );
    };
    try {
      await check(
        "native concurrent line changes accept one revision and reject the stale writer",
        async () => {
          const order = await createOrder();
          const results = await Promise.allSettled([
            begin(order, "set_item_ready", 1, 0, "line-main", true),
            begin(order, "set_item_ready", 1, 0, "line-drink", true, other),
          ]);
          assert.equal(results.filter((value) => value.status === "fulfilled").length, 1);
          assert.match(
            results.find((value) => value.status === "rejected").reason.message,
            /preparation_changed/,
          );
          const current = await begin(order);
          assert.equal(current.preparation.revision, 1);
          assert.equal(current.preparation.item_states.filter((line) => line.ready_at).length, 1);
        },
      );
      await check(
        "native simultaneous ready requests issue exactly one mutation capability",
        async () => {
          const order = await packedOrder();
          const results = await Promise.all([
            begin(order, "claim_ready", 1, 3),
            begin(order, "claim_ready", 1, 3, null, null, other),
          ]);
          assert.equal(results.filter((value) => value.execute).length, 1);
          assert.equal(await commandCount(order), 1);
          assert.equal((await begin(order)).preparation.revision, 4);
        },
      );
      await check(
        "native unready committed first invalidates a waiting ready request",
        async () => {
          const order = await packedOrder();
          await db.exec("begin");
          await begin(order, "set_item_ready", 1, 3, "line-main", false);
          const blocked = assert.rejects(
            () => begin(order, "claim_ready", 1, 3, null, null, other),
            /preparation_changed/,
          );
          await waitForLock();
          await db.exec("commit");
          await blocked;
          assert.equal(await commandCount(order), 0);
          assert.equal((await begin(order)).preparation.packed_at, null);
        },
      );
      await check(
        "native source cancellation committed first blocks a waiting ready request",
        async () => {
          const order = await packedOrder();
          await db.exec("begin");
          await cancel(order);
          const blocked = assert.rejects(
            () => begin(order, "claim_ready", 1, 3, null, null, other),
            /preparation_changed/,
          );
          await waitForLock();
          await db.exec("commit");
          await blocked;
          assert.equal(await commandCount(order), 0);
          assert.equal((await begin(order)).platformState, "cancelled");
        },
      );
      await check(
        "native preparation withdrawal fences the first local write before a state row exists",
        async () => {
          const order = await createOrder();
          await db.exec("begin");
          await db.query(
            "select 1 from mealdeck_private.marketplace_preparation_settings where connector_id=$1 for update",
            [roo.id],
          );
          const blocked = assert.rejects(
            () => begin(order, "set_item_ready", 1, 0, "line-main", true, other),
            /preparation_unavailable/,
          );
          await waitForLock();
          await commission(roo, false, false);
          await db.exec("commit");
          await blocked;
          assert.equal(await stateCount(order), 0);
          await commission(roo);
        },
      );
      await check("native provider registration withdrawal fences a new ready claim", async () => {
        const order = await packedOrder();
        await db.exec("begin");
        await db.query(
          "select 1 from mealdeck_private.marketplace_native_action_settings where connector_id=$1 for update",
          [roo.id],
        );
        const blocked = assert.rejects(
          () => begin(order, "claim_ready", 1, 3, null, null, other),
          /ready_unavailable/,
        );
        await waitForLock();
        await actionCommission(roo, false);
        await db.exec("commit");
        await blocked;
        assert.equal(await commandCount(order), 0);
        await actionCommission(roo);
      });
      await check(
        "native acceptance settings withdrawal fences a first acceptance command",
        async () => {
          const order = await createOrder(roo, "new");
          await db.exec("begin");
          await db.query(
            "select 1 from mealdeck_private.marketplace_native_action_settings where connector_id=$1 for update",
            [roo.id],
          );
          const blocked = assert.rejects(() => accept(order, other), /accept_unavailable/);
          await waitForLock();
          await actionCommission(roo, false);
          await db.exec("commit");
          await blocked;
          assert.equal(
            await scalar(
              "select count(*)::integer from mealdeck_private.marketplace_native_commands where order_id=$1",
              [order.id],
            ),
            0,
          );
          await actionCommission(roo);
        },
      );
      await check(
        "native duplicate transport results advance the preparation revision once",
        async () => {
          const order = await packedOrder();
          const context = await claim(order);
          const results = await Promise.all([
            record(order, context),
            record(order, context, "acknowledged", other),
          ]);
          assert.ok(results.every((value) => value.preparationRevision === 5));
          assert.equal((await begin(order)).preparation.revision, 5);
        },
      );
    } finally {
      await db.exec("rollback");
      await other.end();
    }
  } else console.log("Native preparation/ready/withdrawal races run in PostgreSQL 17 CI.");
  console.log(`Marketplace preparation: ${passed} behavior groups passed.`);
} catch (error) {
  console.error(error.message);
  if (error.where) console.error(error.where);
  if (error.internalQuery) console.error(error.internalQuery);
  if (error.name === "AssertionError") console.error(error.stack);
  process.exitCode = 1;
} finally {
  await db.close();
}
