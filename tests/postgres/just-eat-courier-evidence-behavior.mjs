import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { asActor, createDatabase } from "./harness.mjs";
import { setupPaidOrderNumbersFixture } from "./paid-order-numbers-fixture.mjs";
import { buildPaidOrderNumbersSql } from "../../deploy/mealdeck/paid-order-numbers.mjs";

// Disposable local fixtures only. Never contacts JET or a live database.
const db = await createDatabase(process.argv.includes("--native"), { uuid_ossp });
const scalar = async (sql, args = [], client = db) =>
  Object.values((await client.query(sql, args)).rows[0])[0];
const operation = (name) =>
  readFile(new URL("../../deploy/mealdeck/operations/" + name, import.meta.url), "utf8");
let passed = 0;
async function check(name, action) {
  await action();
  console.log(`PASS JET courier evidence ${++passed}: ${name}`);
}
try {
  const f = await setupPaidOrderNumbersFixture(db);
  await db.exec(buildPaidOrderNumbersSql());
  for (const file of [
    "20261128_marketplace_ledger_foundation.sql",
    "20261129_marketplace_observe_board.sql",
    "20261129_marketplace_native_actions.sql",
  ])
    await db.exec(await operation(file));
  const untouched = () =>
    db.query(`select p.proname,pg_get_functiondef(p.oid) definition,p.proacl::text acl
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f'
      and p.proname<>'mealdeck_ops_marketplace_board' and p.proname<>'mealdeck_marketplace_receive_courier_status' order by p.proname`);
  const before = (await untouched()).rows;
  const sql = await operation("20261129_just_eat_courier_evidence.sql");
  await db.exec(sql);
  const caps = { accept: false, preparing: false, ready: false, handover: false };
  const profiles = {
    just_eat: ["jet-connect-dispatch", "0.0.1"],
    uber_eats: ["uber-eats-order-api", "2"],
    deliveroo: ["deliveroo-order-events", "1"],
  };
  let sequence = 0;
  const next = () => `jet-fixture-${++sequence}`;
  const now = () => new Date().toISOString();
  const base = Date.now() - 120_000;
  const at = (ms) => new Date(base + ms).toISOString();
  const createConnector = async (platform = "just_eat") => {
    const store = next();
    const profile = profiles[platform];
    const id = await scalar(
      `insert into mealdeck_private.marketplace_connectors
      (tenant_id,location_id,platform,external_store_id,label,station_id,token_hash,profile_id,profile_version,capabilities,
       ingestion_mode,observe_enabled,commissioned_at,commissioning_reference,permission_reference)
      values($1,$2,$3,$4,$3,$5,$6,$7,$8,$9::jsonb,'native_api',true,now(),'fixture source approval','fixture source permission') returning id`,
      [
        f.tenantId,
        f.locationId,
        platform,
        store,
        f.stationId,
        "a".repeat(64),
        ...profile,
        JSON.stringify(caps),
      ],
    );
    return { id, store, platform, profile };
  };
  const jet = await createConnector();
  const otherJet = await createConnector();
  const uber = await createConnector("uber_eats");
  const roo = await createConnector("deliveroo");
  const commission = (connector, enabled = true) =>
    db.query(
      `insert into mealdeck_private.marketplace_courier_settings
    (connector_id,enabled,commissioned_at,permission_reference,mapping_evidence_reference)
    values($1,$2,now(),'fixture driver callback permission','fixture exact dispatch-id mapping')
    on conflict(connector_id) do update set enabled=excluded.enabled`,
      [connector.id, enabled],
    );
  const service = (connector, event, client = db, tenant = f.tenantId, location = f.locationId) =>
    asActor(
      client,
      null,
      () =>
        scalar(
          "select public.mealdeck_marketplace_receive_courier_status($1,$2,$3,$4::jsonb)",
          [tenant, location, connector.id, JSON.stringify(event)],
          client,
        ),
      "service_role",
    );
  const callback = (
    connector,
    order,
    status = "driverArrivingAtRestaurant",
    time = at(0),
    extra = {},
  ) => ({
    externalStoreId: connector.store,
    externalOrderId: order,
    status,
    happenedAt: time,
    bodySha256: "b".repeat(64),
    ...extra,
  });
  const receive = (connector, order, status, time, extra = {}, client = db) =>
    service(connector, callback(connector, order, status, time, extra), client);
  const nativeEvent = (connector, order, extra = {}) => {
    const observed = now();
    return {
      platform: connector.platform,
      externalStoreId: connector.store,
      externalOrderId: order,
      eventId: next(),
      bodySha256: "c".repeat(64),
      occurredAt: observed,
      kind: "order",
      paymentEvidence: { responsibility: "platform", cashDuePence: 0 },
      notBefore: null,
      holdReason: null,
      observation: {
        platform: connector.platform,
        externalStoreId: connector.store,
        externalOrderId: order,
        displayReference: "DISPLAY-" + order,
        state: "new",
        fulfilment: "platform_delivery",
        paymentResponsibility: "platform",
        currency: "GBP",
        totalPence: 1599,
        placedAt: at(-30_000),
        observedAt: observed,
        evidence: { profileId: connector.profile[0], profileVersion: connector.profile[1] },
        items: [
          {
            externalLineId: "line-1",
            name: "Fixture burger",
            quantity: 2,
            unitPricePence: null,
            modifiers: [{ name: "Cheese", quantity: 1 }],
            notes: "No sesame",
          },
        ],
        notes: "Separate cold drinks",
        ...extra,
      },
    };
  };
  const native = (connector, event, client = db) =>
    asActor(
      client,
      null,
      () =>
        scalar(
          "select public.mealdeck_marketplace_ingest_native_event($1,$2,$3,$4::jsonb)",
          [f.tenantId, f.locationId, connector.id, JSON.stringify(event)],
          client,
        ),
      "service_role",
    );
  const createOrder = (connector, order, extra = {}) =>
    native(connector, nativeEvent(connector, order, extra));
  const board = (actor = f.owner) =>
    asActor(db, actor, () =>
      scalar("select public.mealdeck_ops_marketplace_board($1,$2)", [f.tenantId, f.locationId]),
    );
  const card = async (orderId) => (await board()).orders.find((o) => o.order_id === orderId);
  const evidence = (connector, order) =>
    scalar(
      `select (select to_jsonb(e) from mealdeck_private.marketplace_courier_evidence e
    where connector_id=$1 and external_order_id=$2)`,
      [connector.id, order],
    );
  const orderFacts = (orderId) =>
    scalar("select to_jsonb(o) from mealdeck_private.marketplace_orders o where id=$1", [orderId]);
  const receiptCount = (connector, order) =>
    scalar(
      "select count(*)::integer from mealdeck_private.marketplace_courier_receipts where connector_id=$1 and external_order_id=$2",
      [connector.id, order],
    );
  const assertReceipt = (r, duplicate) => {
    assert.deepEqual(Object.keys(r).sort(), ["received", "duplicate", "checkedAt"].sort());
    assert.equal(r.received, true);
    assert.equal(r.duplicate, duplicate);
    assert.ok(Math.abs(Date.parse(r.checkedAt) - Date.now()) < 10_000);
  };
  const counts = () =>
    scalar(`select jsonb_build_object('orders',(select count(*) from public.orders),
    'tickets',(select count(*) from public.kds_tickets),'receipts',(select count(*) from mealdeck_private.receipt_jobs))`);
  const directBefore = await counts();

  await check(
    "additive repeatable installation keeps all source intake and direct-order authorities unchanged",
    async () => {
      assert.deepEqual((await untouched()).rows, before);
      await db.exec(sql);
      assert.deepEqual((await untouched()).rows, before);
      assert.equal(
        await scalar("select count(*)::integer from mealdeck_private.marketplace_courier_settings"),
        0,
      );
      await assert.rejects(() => receive(jet, next()), /courier_forbidden/);
      for (const table of [
        "marketplace_courier_settings",
        "marketplace_courier_receipts",
        "marketplace_courier_evidence",
      ]) {
        assert.equal(
          await scalar("select relrowsecurity from pg_class where oid=$1::regclass", [
            "mealdeck_private." + table,
          ]),
          true,
        );
        for (const role of ["anon", "authenticated", "service_role"])
          for (const permission of ["SELECT", "INSERT", "UPDATE", "DELETE"])
            assert.equal(
              await scalar("select has_table_privilege($1,$2,$3)", [
                role,
                "mealdeck_private." + table,
                permission,
              ]),
              false,
            );
      }
      for (const role of ["anon", "authenticated", "service_role"]) {
        assert.equal(
          await scalar(
            "select has_function_privilege($1,'public.mealdeck_marketplace_receive_courier_status(uuid,uuid,uuid,jsonb)','EXECUTE')",
            [role],
          ),
          role === "service_role",
        );
        assert.equal(
          await scalar(
            "select has_function_privilege($1,'mealdeck_private.marketplace_courier_safe(uuid)','EXECUTE')",
            [role],
          ),
          false,
        );
      }
      await commission(jet);
      await commission(otherJet);
      await commission(uber);
      await commission(roo);
    },
  );

  await check(
    "actual service role, current source profile, station, account and separate mapping evidence are required",
    async () => {
      await assert.rejects(() => receive(uber, next()), /courier_forbidden/);
      await assert.rejects(() => receive(roo, next()), /courier_forbidden/);
      await assert.rejects(
        () => service(jet, callback(jet, next()), db, f.next()),
        /courier_forbidden/,
      );
      await assert.rejects(
        () => service(jet, callback(jet, next()), db, f.tenantId, f.next()),
        /courier_forbidden/,
      );
      await assert.rejects(() => service(jet, callback(otherJet, next())), /courier_forbidden/);
      for (const [field, value, restore] of [
        ["profile_version", "future", "0.0.1"],
        ["profile_id", "other-profile", "jet-connect-dispatch"],
        ["ingestion_mode", "bridge", "native_api"],
        ["observe_enabled", false, true],
      ]) {
        await db.query(
          `update mealdeck_private.marketplace_connectors set ${field}=$1 where id=$2`,
          [value, jet.id],
        );
        await assert.rejects(() => receive(jet, next()), /courier_forbidden/);
        await db.query(
          `update mealdeck_private.marketplace_connectors set ${field}=$1 where id=$2`,
          [restore, jet.id],
        );
      }
      await db.query("update public.kitchen_stations set active=false where id=$1", [f.stationId]);
      await assert.rejects(() => receive(jet, next()), /courier_forbidden/);
      await db.query("update public.kitchen_stations set active=true where id=$1", [f.stationId]);
      await db.query(
        "update mealdeck_private.marketplace_courier_settings set commissioned_at=now()+interval '1 hour' where connector_id=$1",
        [jet.id],
      );
      await assert.rejects(() => receive(jet, next()), /courier_forbidden/);
      await db.query(
        "update mealdeck_private.marketplace_courier_settings set commissioned_at=now() where connector_id=$1",
        [jet.id],
      );
      await assert.rejects(
        () =>
          db.query(
            "update mealdeck_private.marketplace_courier_settings set mapping_evidence_reference=null where connector_id=$1",
            [jet.id],
          ),
        /check constraint/,
      );
      await db.exec(
        "grant execute on function public.mealdeck_marketplace_receive_courier_status(uuid,uuid,uuid,jsonb) to authenticated",
      );
      await assert.rejects(
        () =>
          asActor(db, f.owner, async () => {
            await db.query("select set_config('request.jwt.claim.role','service_role',false)");
            return scalar(
              "select public.mealdeck_marketplace_receive_courier_status($1,$2,$3,$4::jsonb)",
              [f.tenantId, f.locationId, jet.id, JSON.stringify(callback(jet, next()))],
            );
          }),
        /courier_invalid/,
      );
      await db.exec(
        "revoke execute on function public.mealdeck_marketplace_receive_courier_status(uuid,uuid,uuid,jsonb) from authenticated",
      );
    },
  );

  await check(
    "reduced input and UTC timestamps are independently validated without retaining arbitrary data",
    async () => {
      for (const extra of [
        { status: "ready" },
        { bodySha256: "plain text" },
        { externalOrderId: "  wrong " },
        { externalOrderId: "bad\nline" },
        { customerPhone: "+447700900123" },
        { happenedAt: "yesterday" },
        { happenedAt: "2026-02-31T12:00:00Z" },
        { happenedAt: at(0).slice(0, 19) + "." + "1".repeat(44) + "Z" },
        { happenedAt: new Date(Date.now() - 86400_000).toISOString().slice(0, 10) + "T24:00:00Z" },
        { happenedAt: at(0).replace(/:\d{2}\./, ":60.") },
        { happenedAt: at(0).replace(/T(\d{2}):\d{2}:/, "T$1:60:") },
        { happenedAt: new Date(Date.now() - 31 * 86400_000).toISOString() },
        { happenedAt: new Date(Date.now() + 6 * 60_000).toISOString() },
        { happenedAt: at(0).replace("Z", "+01:00") },
      ])
        await assert.rejects(
          () => service(jet, callback(jet, next(), "driverAtRestaurant", at(0), extra)),
          /courier_invalid/,
        );
      assert.equal(
        await scalar("select count(*)::integer from mealdeck_private.marketplace_courier_receipts"),
        0,
      );
    },
  );

  const originalId = next();
  const source = await createOrder(jet, originalId);
  const sourceBefore = await orderFacts(source.orderId);
  await check(
    "four courier reports remain separate from acceptance, source revision, payment and handover",
    async () => {
      const statuses = [
        "driverArrivingAtRestaurant",
        "driverAtRestaurant",
        "onItsWay",
        "delivered",
      ];
      for (let i = 0; i < statuses.length; i++) {
        assertReceipt(await receive(jet, originalId, statuses[i], at(i * 1000)), false);
        const row = await card(source.orderId);
        assert.equal(row.courier_evidence.status, statuses[i]);
        assert.equal(row.courier_evidence.revision, i + 1);
        assert.equal(row.courier_evidence.verification, "reported");
        assert.equal(row.courier_evidence.problem, null);
        assert.equal(row.marketplace.platform_state, "new");
        assert.equal(row.kitchen_eligible, false);
        assert.equal(row.native_actions.can_accept, false);
        assert.deepEqual(await orderFacts(source.orderId), sourceBefore);
      }
      assert.deepEqual(await counts(), directBefore);
      const saved = await scalar(
        "select to_jsonb(r) from mealdeck_private.marketplace_courier_receipts r where connector_id=$1 and external_order_id=$2 limit 1",
        [jet.id, originalId],
      );
      assert.deepEqual(
        Object.keys(saved).sort(),
        [
          "connector_id",
          "external_order_id",
          "status",
          "happened_at",
          "body_sha256",
          "received_at",
          "order_id_at_receipt",
          "disposition",
        ].sort(),
      );
      assert.equal(JSON.stringify(saved).includes("+447700"), false);
      assert.equal(JSON.stringify(saved).includes("Fixture burger"), false);
    },
  );

  await check(
    "semantic replay tolerates raw JSON differences and preserves microseconds without a new revision",
    async () => {
      const id = next();
      const source = await createOrder(jet, id);
      const micro = at(5000).replace(/\.\d{3}Z$/, ".123456Z");
      assertReceipt(await receive(jet, id, "driverAtRestaurant", micro), false);
      const before = await evidence(jet, id);
      const again = await receive(jet, id, "driverAtRestaurant", micro.replace("Z", "+00:00"), {
        bodySha256: "d".repeat(64),
      });
      assertReceipt(again, true);
      assert.deepEqual(await evidence(jet, id), before);
      assert.equal(await receiptCount(jet, id), 1);
      assert.equal(
        await scalar(
          "select to_char(happened_at,'US') from mealdeck_private.marketplace_courier_receipts where connector_id=$1 and external_order_id=$2",
          [jet.id, id],
        ),
        "123456",
      );
      assert.equal((await card(source.orderId)).courier_evidence.revision, 1);
    },
  );

  await check(
    "out-of-order callbacks cannot regress progress or clear a newer conflict",
    async () => {
      const id = next();
      const source = await createOrder(jet, id);
      await receive(jet, id, "onItsWay", at(10_000));
      const first = await evidence(jet, id);
      await receive(jet, id, "driverAtRestaurant", at(9000));
      assert.deepEqual(await evidence(jet, id), first);
      await receive(jet, id, "driverAtRestaurant", at(11_000));
      let safe = (await card(source.orderId)).courier_evidence;
      assert.equal(safe.status, "onItsWay");
      assert.equal(safe.problem, "status_regressed");
      assert.equal(safe.verification, "needs_checking");
      const held = await evidence(jet, id);
      await receive(jet, id, "delivered", at(10_500));
      assert.deepEqual(await evidence(jet, id), held);
      assertReceipt(await receive(jet, id, "onItsWay", at(10_000)), true);
      assert.deepEqual(await evidence(jet, id), held);
      await receive(jet, id, "onItsWay", at(12_000));
      safe = (await card(source.orderId)).courier_evidence;
      assert.equal(safe.problem, null);
      assert.equal(safe.verification, "reported");
      await receive(jet, id, "delivered", at(12_000));
      safe = (await card(source.orderId)).courier_evidence;
      assert.equal(safe.status, "onItsWay");
      assert.equal(safe.problem, "same_time_conflict");
      await receive(jet, id, "delivered", at(13_000));
      safe = (await card(source.orderId)).courier_evidence;
      assert.equal(safe.status, "delivered");
      assert.equal(safe.problem, null);
      await receive(jet, id, "driverArrivingAtRestaurant", at(14_000));
      safe = (await card(source.orderId)).courier_evidence;
      assert.equal(safe.status, "delivered");
      assert.equal(safe.problem, "status_regressed");
    },
  );

  await check(
    "callbacks arriving first are durable and appear only after an exact native source-order match",
    async () => {
      const pendingConnector = await createConnector();
      await commission(pendingConnector);
      await receive(pendingConnector, next(), "driverAtRestaurant", at(19_000));
      await assert.rejects(
        () =>
          db.query(
            "update mealdeck_private.marketplace_connectors set external_store_id=$1 where id=$2",
            ["reassigned-store", pendingConnector.id],
          ),
        /courier_identity_immutable/,
      );
      const id = next();
      const beforeCount = await scalar(
        "select count(*)::integer from mealdeck_private.marketplace_orders",
      );
      await receive(jet, id, "onItsWay", at(20_000));
      assert.equal(
        await scalar("select count(*)::integer from mealdeck_private.marketplace_orders"),
        beforeCount,
      );
      assert.equal(
        await scalar(
          "select order_id_at_receipt from mealdeck_private.marketplace_courier_receipts where connector_id=$1 and external_order_id=$2",
          [jet.id, id],
        ),
        null,
      );
      await assert.rejects(
        () =>
          db.query(
            "update mealdeck_private.marketplace_connectors set external_store_id=$1 where id=$2",
            ["different-store", jet.id],
          ),
        /identity_immutable/,
      );
      const other = await createOrder(otherJet, id);
      assert.equal((await card(other.orderId)).courier_evidence, null);
      const wrong = await createOrder(jet, next(), { displayReference: id });
      assert.equal((await card(wrong.orderId)).courier_evidence, null);
      const exact = await createOrder(jet, id);
      const facts = await orderFacts(exact.orderId);
      assert.equal((await card(exact.orderId)).courier_evidence.status, "onItsWay");
      assert.deepEqual(await orderFacts(exact.orderId), facts);
      assert.equal((await card(exact.orderId)).revision, 1);
      assertReceipt(await receive(jet, id, "onItsWay", at(20_000)), true);
      assert.equal((await card(exact.orderId)).courier_evidence.revision, 1);
      const tooOld = next();
      await receive(jet, tooOld, "delivered", at(-600_000));
      const recent = await createOrder(jet, tooOld, { placedAt: at(0) });
      assert.equal((await card(recent.orderId)).courier_evidence, null);
    },
  );

  await check(
    "collection, merchant delivery and unverified orders never gain platform courier evidence",
    async () => {
      for (const fulfilment of ["collection", "merchant_delivery"]) {
        const id = next();
        await receive(jet, id, "delivered", at(25_000));
        const source = await createOrder(jet, id, { fulfilment });
        assert.equal((await card(source.orderId)).courier_evidence, null);
      }
      const id = next();
      await receive(jet, id, "delivered", at(26_000));
      const source = await createOrder(jet, id);
      await db.query(
        "update mealdeck_private.marketplace_orders set native_verified=false,payment_status='unverified' where id=$1",
        [source.orderId],
      );
      assert.equal((await card(source.orderId)).courier_evidence, null);
      await db.query(
        "update mealdeck_private.marketplace_orders set native_verified=true,payment_status='cash_due' where id=$1",
        [source.orderId],
      );
      const row = await card(source.orderId);
      assert.equal(row.courier_evidence.status, "delivered");
      assert.equal(row.payment_status, "cash_due");
      assert.equal(row.kitchen_eligible, false);
      assert.equal(row.marketplace.platform_state, "new");
    },
  );

  const cancel = (connector, id, client = db) => {
    const payload = nativeEvent(connector, id);
    payload.kind = "cancelled";
    payload.observation = null;
    return native(connector, payload, client);
  };
  await check(
    "source cancellation dominates courier history before or after order injection",
    async () => {
      const id = next();
      const source = await createOrder(jet, id);
      await receive(jet, id, "onItsWay", at(30_000));
      await cancel(jet, id);
      const cancelledBefore = await orderFacts(source.orderId);
      assert.equal((await card(source.orderId)).courier_evidence, null);
      await receive(jet, id, "delivered", at(31_000));
      assert.deepEqual(await orderFacts(source.orderId), cancelledBefore);
      assert.equal((await card(source.orderId)).courier_evidence, null);
      const pending = next();
      await receive(jet, pending, "delivered", at(32_000));
      await cancel(jet, pending);
      const injected = await createOrder(jet, pending);
      const row = await card(injected.orderId);
      assert.equal(row.marketplace.platform_state, "cancelled");
      assert.equal(row.courier_evidence, null);
    },
  );

  await check(
    "withdrawing identity approval or source observation immediately hides evidence and blocks receipts",
    async () => {
      assert.ok((await card(source.orderId)).courier_evidence);
      await commission(jet, false);
      assert.equal((await card(source.orderId)).courier_evidence, null);
      await assert.rejects(() => receive(jet, next()), /courier_forbidden/);
      await commission(jet, true);
      assert.ok((await card(source.orderId)).courier_evidence);
      await db.query(
        "update mealdeck_private.marketplace_connectors set observe_enabled=false where id=$1",
        [jet.id],
      );
      assert.equal((await card(source.orderId)).courier_evidence, null);
      await assert.rejects(() => receive(jet, next()), /courier_forbidden/);
      await db.query(
        "update mealdeck_private.marketplace_connectors set observe_enabled=true where id=$1",
        [jet.id],
      );
      await assert.rejects(
        () =>
          db.query(
            "update mealdeck_private.marketplace_courier_settings set connector_id=$1 where connector_id=$2",
            [otherJet.id, jet.id],
          ),
        /identity_immutable/,
      );
    },
  );

  await check(
    "bounded receipts and orphan retention prevent unbounded unmatched callbacks",
    async () => {
      const limited = await createConnector();
      await commission(limited);
      const id = next();
      await db.query(
        `insert into mealdeck_private.marketplace_courier_receipts
      (connector_id,external_order_id,status,happened_at,body_sha256,disposition)
      select $1,$2,'driverAtRestaurant',now()-interval '1 day'+g*interval '1 second',repeat('a',64),'reported'
      from generate_series(1,128) g`,
        [limited.id, id],
      );
      await assert.rejects(() => receive(limited, id), /receipt_limit/);
      await db.query(
        `insert into mealdeck_private.marketplace_courier_receipts
      (connector_id,external_order_id,status,happened_at,body_sha256,disposition)
      select $1,'unmatched-'||g::text,'driverAtRestaurant',now(),repeat('a',64),'reported'
      from generate_series(1,872) g`,
        [limited.id],
      );
      await assert.rejects(() => receive(limited, next()), /receipt_limit/);
      const knownId = next();
      await createOrder(limited, knownId);
      assertReceipt(await receive(limited, knownId), false);
      const totalLimited = await createConnector();
      await commission(totalLimited);
      const target = next();
      await createOrder(totalLimited, target);
      // Quota-only historical receipt fixture. The incoming target is known,
      // isolating the total cap from the unmatched and per-order caps.
      await db.query(
        `insert into mealdeck_private.marketplace_courier_receipts
        (connector_id,external_order_id,status,happened_at,body_sha256,disposition)
        select $1,'total-'||g::text,'driverAtRestaurant',now(),repeat('a',64),'reported'
        from generate_series(1,10000) g`,
        [totalLimited.id],
      );
      await assert.rejects(() => receive(totalLimited, target), /receipt_limit/);
      await db.query(
        "update mealdeck_private.marketplace_courier_receipts set received_at=now()-interval '31 days' where connector_id=$1",
        [totalLimited.id],
      );
      assertReceipt(await receive(totalLimited, target), false);
      assert.equal(
        await scalar(
          "select count(*)::integer from mealdeck_private.marketplace_courier_receipts where connector_id=$1",
          [totalLimited.id],
        ),
        9501,
        "each incoming receipt prunes no more than 500 old receipts",
      );
      const oldPending = next();
      const other = await createConnector();
      await commission(other);
      await receive(other, oldPending);
      await db.query(
        "update mealdeck_private.marketplace_courier_receipts set received_at=now()-interval '31 days' where connector_id=$1",
        [other.id],
      );
      await db.query(
        "update mealdeck_private.marketplace_courier_evidence set latest_received_at=now()-interval '31 days' where connector_id=$1",
        [other.id],
      );
      await receive(other, next());
      assert.equal(await evidence(other, oldPending), null);
      assert.equal(await receiptCount(other, oldPending), 0);
      assert.equal(await receiptCount(limited, id), 128, "retention is connector-scoped");
    },
  );

  await check(
    "safe board exposes only the reviewed read-only evidence to current scoped staff",
    async () => {
      const row = await card(source.orderId);
      assert.deepEqual(
        Object.keys(row.courier_evidence).sort(),
        [
          "source",
          "status",
          "reported_at",
          "received_at",
          "revision",
          "verification",
          "problem",
        ].sort(),
      );
      const response = await board();
      assert.equal(JSON.stringify(response).includes("mapping_evidence_reference"), false);
      assert.equal(JSON.stringify(response).includes("body_sha256"), false);
      await assert.rejects(() => board(f.next()), /forbidden/);
      assert.deepEqual(await counts(), directBefore);
      assert.deepEqual((await untouched()).rows, before);
    },
  );

  if (db.native) {
    const other = new pg.Client(db.config);
    await other.connect();
    other.exec = (text) => other.query(text);
    const waitForLock = async () => {
      for (let i = 0; i < 100; i++) {
        if (
          await scalar(
            "select exists(select 1 from pg_stat_activity where pid=$1 and wait_event_type='Lock')",
            [other.processID],
          )
        )
          return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.fail("competing native callback must wait on its commissioning or connector lock");
    };
    try {
      await check(
        "native duplicate callbacks serialize to one receipt and one evidence revision",
        async () => {
          const id = next();
          await createOrder(jet, id);
          const body = callback(jet, id, "driverAtRestaurant", at(40_000));
          const receipts = await Promise.all([
            service(jet, body),
            service(jet, { ...body, bodySha256: "d".repeat(64) }, other),
          ]);
          assert.equal(receipts.filter((x) => x.duplicate).length, 1);
          assert.equal(await receiptCount(jet, id), 1);
          assert.equal((await evidence(jet, id)).revision, 1);
        },
      );
      await check(
        "native settings withdrawal prevents first receipt even when no evidence exists",
        async () => {
          const id = next();
          await db.exec("begin");
          await db.query(
            "select 1 from mealdeck_private.marketplace_courier_settings where connector_id=$1 for update",
            [jet.id],
          );
          const blocked = assert.rejects(
            () => receive(jet, id, "driverAtRestaurant", at(41_000), {}, other),
            /courier_forbidden/,
          );
          await waitForLock();
          await commission(jet, false);
          await db.exec("commit");
          await blocked;
          assert.equal(await evidence(jet, id), null);
          assert.equal(await receiptCount(jet, id), 0);
          await commission(jet, true);
        },
      );
      await check(
        "native cancellation racing a courier report cannot resurrect source eligibility",
        async () => {
          const id = next();
          const source = await createOrder(jet, id);
          await db.exec("begin");
          await cancel(jet, id);
          const waiting = receive(jet, id, "delivered", at(42_000), {}, other);
          await waitForLock();
          await db.exec("commit");
          await waiting;
          const row = await card(source.orderId);
          assert.equal(row.marketplace.platform_state, "cancelled");
          assert.equal(row.kitchen_eligible, false);
          assert.equal(row.courier_evidence, null);
        },
      );
      await check(
        "native injection racing an earlier callback retains an exact pending projection",
        async () => {
          const id = next();
          await db.exec("begin");
          await receive(jet, id, "onItsWay", at(43_000));
          const waiting = native(jet, nativeEvent(jet, id), other);
          await waitForLock();
          await db.exec("commit");
          const injected = await waiting;
          const row = await card(injected.orderId);
          assert.equal(row.courier_evidence.status, "onItsWay");
        },
      );
    } finally {
      await db.exec("rollback");
      await other.end();
    }
  } else console.log("Native callback/withdrawal/cancellation races run in PostgreSQL 17 CI.");
  console.log(`JET courier evidence: ${passed} behavior groups passed.`);
} catch (error) {
  console.error(error.message);
  if (error.where) console.error(error.where);
  if (error.internalQuery) console.error(error.internalQuery);
  if (error.name === "AssertionError") console.error(error.stack);
  process.exitCode = 1;
} finally {
  await db.close();
}
