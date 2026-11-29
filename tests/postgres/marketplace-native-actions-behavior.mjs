import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { asActor, createDatabase } from "./harness.mjs";
import { setupPaidOrderNumbersFixture } from "./paid-order-numbers-fixture.mjs";
import { buildPaidOrderNumbersSql } from "../../deploy/mealdeck/paid-order-numbers.mjs";

const db = await createDatabase(process.argv.includes("--native"), { uuid_ossp });
const operation = (name) =>
  readFile(new URL("../../deploy/mealdeck/operations/" + name, import.meta.url), "utf8");
const scalar = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
try {
  const f = await setupPaidOrderNumbersFixture(db);
  await db.exec(buildPaidOrderNumbersSql());
  for (const file of [
    "20261128_marketplace_ledger_foundation.sql",
    "20261129_marketplace_observe_board.sql",
  ])
    await db.exec(await operation(file));
  const directDefinitions = () =>
    db.query(
      "select p.proname,pg_get_functiondef(p.oid) definition,p.proacl::text acl from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f' and p.proname not like '%marketplace%' order by p.proname",
    );
  const before = (await directDefinitions()).rows;
  await db.exec(await operation("20261129_marketplace_native_actions.sql"));
  assert.deepEqual(
    (await directDefinitions()).rows,
    before,
    "direct payment/order/KDS/receipt functions and ACLs stay untouched",
  );
  const counts = () =>
    db.query(
      "select (select count(*)::integer from public.orders) orders,(select count(*)::integer from public.kds_tickets) tickets",
    );
  const beforeCounts = (await counts()).rows;
  const caps = { accept: false, preparing: false, ready: false, handover: false };
  const createConnector = async (platform, profile, version) =>
    scalar(
      "insert into mealdeck_private.marketplace_connectors(tenant_id,location_id,platform,external_store_id,label,station_id,token_hash,profile_id,profile_version,capabilities,ingestion_mode,observe_enabled,commissioned_at,commissioning_reference,permission_reference) values($1,$2,$3,$4,$3,$5,$6,$7,$8,$9::jsonb,'native_api',true,now(),'fixture observation','fixture permission') returning id",
      [
        f.tenantId,
        f.locationId,
        platform,
        platform + "-store",
        f.stationId,
        "a".repeat(64),
        profile,
        version,
        JSON.stringify(caps),
      ],
    );
  const roo = await createConnector("deliveroo", "deliveroo-order-events", "1");
  const uber = await createConnector("uber_eats", "uber-eats-order-api", "2");
  const jet = await createConnector("just_eat", "jet-connect-dispatch", "0.0.1");
  const now = () => new Date().toISOString();
  const placed = new Date(Date.now() - 30_000).toISOString();
  let sequence = 0;
  const event = (platform, order, state = "new", extra = {}) => ({
    platform,
    externalStoreId: platform + "-store",
    externalOrderId: order,
    eventId: "fixture-" + ++sequence,
    bodySha256: "b".repeat(64),
    occurredAt: now(),
    kind: "order",
    paymentEvidence: { responsibility: "platform", cashDuePence: 0 },
    notBefore: null,
    holdReason: null,
    observation: {
      platform,
      externalStoreId: platform + "-store",
      externalOrderId: order,
      displayReference: "00AB-7",
      state,
      fulfilment: "platform_delivery",
      paymentResponsibility: "platform",
      currency: "GBP",
      totalPence: 1599,
      placedAt: placed,
      observedAt: now(),
      evidence:
        platform === "deliveroo"
          ? { profileId: "deliveroo-order-events", profileVersion: "1" }
          : platform === "uber_eats"
            ? { profileId: "uber-eats-order-api", profileVersion: "2" }
            : { profileId: "jet-connect-dispatch", profileVersion: "0.0.1" },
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
  });
  const native = (connector, e) =>
    asActor(
      db,
      null,
      () =>
        scalar("select public.mealdeck_marketplace_ingest_native_event($1,$2,$3,$4::jsonb)", [
          f.tenantId,
          f.locationId,
          connector,
          JSON.stringify(e),
        ]),
      "service_role",
    );
  const board = () =>
    asActor(db, f.owner, () =>
      scalar("select public.mealdeck_ops_marketplace_board($1,$2)", [f.tenantId, f.locationId]),
    );
  const card = async (orderId) =>
    (await board()).orders.find((order) => order.order_id === orderId);
  const begin = (
    orderId,
    action = "inspect",
    revision = 1,
    actor = f.owner,
    role = "service_role",
    tenant = f.tenantId,
  ) =>
    asActor(
      db,
      null,
      () =>
        scalar("select public.mealdeck_marketplace_native_action_begin($1,$2,$3,$4,$5,$6)", [
          actor,
          tenant,
          f.locationId,
          orderId,
          action,
          revision,
        ]),
      role,
    );
  const result = (claim, outcome = "acknowledged") =>
    asActor(
      db,
      null,
      () =>
        scalar("select public.mealdeck_marketplace_native_action_result($1,$2,$3,$4,$5,$6)", [
          f.tenantId,
          f.locationId,
          claim.orderId,
          claim.nativeActions.acceptance.command_id,
          claim.dispatchToken,
          outcome,
        ]),
      "service_role",
    );
  const order = await native(
    roo,
    event("deliveroo", "fixture-asap", "new", { preparationRequiresConfirmation: false }),
  );
  assert.equal(
    (await card(order.orderId)).native_actions.can_accept,
    false,
    "operation installation is off by default",
  );
  await assert.rejects(() => begin(order.orderId, "accept"), /accept_unavailable/);
  for (const [connector, registration] of [
    [roo, "deliveroo_tabletless"],
    [uber, "uber_order_manager_standard"],
  ]) {
    await db.query(
      "insert into mealdeck_private.marketplace_native_action_settings(connector_id,registration) values($1,$2)",
      [connector, registration],
    );
    await assert.rejects(
      () =>
        db.query(
          "update mealdeck_private.marketplace_native_action_settings set accept_enabled=true,refresh_enabled=true where connector_id=$1",
          [connector],
        ),
      /check constraint/,
    );
    await db.query(
      "update mealdeck_private.marketplace_native_action_settings set accept_enabled=true,refresh_enabled=true,commissioned_at=now(),commissioning_reference='fixture registration',permission_reference='fixture approved provider mode' where connector_id=$1",
      [connector],
    );
  }
  assert.equal((await card(order.orderId)).native_actions.can_accept, true);
  await assert.rejects(() => begin(order.orderId, "accept", 99), /order_changed/);
  for (const role of ["anon", "authenticated"])
    await assert.rejects(
      () => begin(order.orderId, "accept", 1, f.owner, role),
      /permission denied/,
    );
  await assert.rejects(() => begin(order.orderId, "accept", 1, f.customer), /forbidden/);
  await assert.rejects(
    () => begin(order.orderId, "accept", 1, f.owner, "service_role", f.next()),
    /forbidden/,
  );
  const claim = await begin(order.orderId, "accept");
  assert.equal(claim.execute, true);
  assert.ok(claim.dispatchToken);
  const repeated = await begin(order.orderId, "accept", 99);
  assert.equal(repeated.execute, false);
  assert.equal(repeated.dispatchToken, null);
  assert.equal(
    repeated.nativeActions.acceptance.command_id,
    claim.nativeActions.acceptance.command_id,
  );
  assert.equal(
    await scalar("select count(*)::integer from mealdeck_private.marketplace_native_commands"),
    1,
  );
  await assert.rejects(
    () =>
      db.query(
        "update mealdeck_private.marketplace_orders set external_order_id='different-source-order' where id=$1",
        [order.orderId],
      ),
    /order_identity_immutable/,
  );
  await assert.rejects(
    () =>
      db.query(
        "update mealdeck_private.marketplace_connectors set external_store_id='different-source-store' where id=$1",
        [roo],
      ),
    /connector_identity_immutable/,
  );
  await result(claim);
  await result(claim);
  await assert.rejects(() => result(claim, "uncertain"), /result_conflict/);
  let row = await card(order.orderId);
  assert.equal(
    row.marketplace.platform_state,
    "new",
    "HTTP acknowledgment is not source acceptance",
  );
  assert.equal(row.kitchen_eligible, false);
  assert.equal(row.native_actions.acceptance.status, "sending");
  await native(
    roo,
    event("deliveroo", "fixture-asap", "accepted", { preparationRequiresConfirmation: false }),
  );
  row = await card(order.orderId);
  assert.equal(row.native_actions.acceptance.status, "confirmed");
  assert.equal(row.kitchen_eligible, true);
  assert.equal(
    (await begin(order.orderId, "accept", 1)).execute,
    false,
    "confirmed commands cannot dispatch twice",
  );

  const scheduled = await native(
    roo,
    event("deliveroo", "fixture-scheduled", "new", { preparationRequiresConfirmation: true }),
  );
  const scheduledClaim = await begin(scheduled.orderId, "accept");
  await result(scheduledClaim);
  await native(
    roo,
    event("deliveroo", "fixture-scheduled", "accepted", { preparationRequiresConfirmation: true }),
  );
  row = await card(scheduled.orderId);
  assert.equal(row.native_actions.acceptance.status, "confirmed");
  assert.equal(row.preparation_requires_confirmation, true);
  assert.equal(
    row.kitchen_eligible,
    false,
    "schedule timing alone cannot release accepted Deliveroo food",
  );
  await native(
    roo,
    event("deliveroo", "fixture-scheduled", "preparing", { preparationRequiresConfirmation: true }),
  );
  assert.equal((await card(scheduled.orderId)).kitchen_eligible, true);
  await assert.rejects(
    () =>
      native(
        roo,
        event("deliveroo", "fixture-scheduled", "preparing", {
          preparationRequiresConfirmation: false,
        }),
      ),
    /preparation_evidence_changed/,
  );
  const legacy = await native(roo, event("deliveroo", "fixture-legacy", "accepted"));
  assert.equal(
    (await card(legacy.orderId)).kitchen_eligible,
    false,
    "unknown older schedule evidence stays held",
  );

  const ue = await native(uber, event("uber_eats", "fixture-uber"));
  let refresh = await begin(ue.orderId, "refresh");
  assert.ok(refresh.readbackToken);
  const duplicateRefresh = await begin(ue.orderId, "refresh");
  assert.equal(duplicateRefresh.readbackToken, null);
  await assert.rejects(
    () => native(uber, { ...event("uber_eats", "fixture-uber"), eventId: "readback:" + f.next() }),
    /readback_claim_unverified/,
  );
  await native(uber, {
    ...event("uber_eats", "fixture-uber"),
    eventId: "readback:" + refresh.readbackToken,
  });
  const ueCard = await card(ue.orderId);
  const ueClaim = await begin(ue.orderId, "accept", ueCard.revision);
  await result(ueClaim, "uncertain");
  assert.equal((await card(ue.orderId)).native_actions.acceptance.status, "needs_checking");
  assert.equal(
    (await begin(ue.orderId, "accept")).execute,
    false,
    "a timeout permanently consumes the sole mutation claim",
  );
  await native(uber, {
    ...event("uber_eats", "fixture-uber", "accepted"),
    eventId: "readback:" + ueClaim.readbackToken,
  });
  assert.equal(
    (await card(ue.orderId)).native_actions.acceptance.status,
    "confirmed",
    "a verified GET resolves an uncertain accept",
  );
  await db.query("update auth.users set banned_until=now()+interval '1 hour' where id=$1", [
    f.owner,
  ]);
  await assert.rejects(() => begin(ue.orderId, "refresh"), /forbidden/);
  await db.query("update auth.users set banned_until=null where id=$1", [f.owner]);

  const conflict = await native(uber, event("uber_eats", "fixture-changed"));
  const changed = event("uber_eats", "fixture-changed");
  changed.observation.items[0].name = "Different purchased food";
  await native(uber, changed);
  assert.equal((await card(conflict.orderId)).native_actions.can_accept, false);
  assert.equal((await card(conflict.orderId)).native_actions.can_refresh, true);
  await assert.rejects(
    async () => begin(conflict.orderId, "accept", (await card(conflict.orderId)).revision),
    /accept_unavailable/,
  );
  const cancelled = await native(
    roo,
    event("deliveroo", "fixture-cancelled", "new", { preparationRequiresConfirmation: false }),
  );
  await native(roo, {
    ...event("deliveroo", "fixture-cancelled"),
    kind: "cancelled",
    observation: null,
    paymentEvidence: { responsibility: "unknown", cashDuePence: null },
  });
  await assert.rejects(
    async () => begin(cancelled.orderId, "accept", (await card(cancelled.orderId)).revision),
    /accept_unavailable/,
  );
  const je = await native(jet, event("just_eat", "fixture-jet"));
  row = await card(je.orderId);
  assert.equal(row.native_actions.can_accept, false);
  assert.equal(row.native_actions.can_refresh, false);

  assert.equal(
    await scalar("select bool_and(not enabled) from mealdeck_private.marketplace_connectors"),
    true,
  );
  await assert.rejects(
    () =>
      db.query("update mealdeck_private.marketplace_connectors set enabled=true where id=$1", [
        roo,
      ]),
    /marketplace_foundation_disabled/,
  );
  assert.equal(
    await scalar("select count(*)::integer from mealdeck_private.marketplace_commands"),
    0,
    "legacy command ledger remains untouched",
  );
  for (const table of ["marketplace_native_commands", "marketplace_native_action_settings"]) {
    for (const role of ["anon", "authenticated", "service_role"])
      assert.equal(
        await scalar("select has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE')", [
          role,
          "mealdeck_private." + table,
        ]),
        false,
      );
  }
  assert.deepEqual(
    (await counts()).rows,
    beforeCounts,
    "marketplace commands create no direct orders or kitchen tickets",
  );

  if (db.native) {
    const race = await native(uber, event("uber_eats", "fixture-double-click"));
    const clients = [new pg.Client(db.config), new pg.Client(db.config)];
    try {
      await Promise.all(
        clients.map(async (c) => {
          await c.connect();
          await c.query("set role service_role");
        }),
      );
      const replies = await Promise.all(
        clients.map((c) =>
          c.query(
            "select public.mealdeck_marketplace_native_action_begin($1,$2,$3,$4,'accept',1) result",
            [f.owner, f.tenantId, f.locationId, race.orderId],
          ),
        ),
      );
      assert.equal(
        replies.filter((r) => r.rows[0].result.execute).length,
        1,
        "two concurrent staff requests get exactly one mutation token",
      );
      const cancellationRace = await native(uber, event("uber_eats", "fixture-cancellation-race"));
      await clients[0].query("begin");
      const cancellation = {
        ...event("uber_eats", "fixture-cancellation-race"),
        kind: "cancelled",
        observation: null,
        paymentEvidence: { responsibility: "unknown", cashDuePence: null },
      };
      await clients[0].query(
        "select public.mealdeck_marketplace_ingest_native_event($1,$2,$3,$4::jsonb)",
        [f.tenantId, f.locationId, uber, JSON.stringify(cancellation)],
      );
      const pending = clients[1]
        .query("select public.mealdeck_marketplace_native_action_begin($1,$2,$3,$4,'accept',1)", [
          f.owner,
          f.tenantId,
          f.locationId,
          cancellationRace.orderId,
        ])
        .then(
          (value) => ({ value }),
          (error) => ({ error }),
        );
      await clients[0].query("commit");
      assert.match(
        (await pending).error?.message ?? "",
        /order_changed|accept_unavailable/,
        "a committed cancellation blocks the waiting acceptance",
      );
    } finally {
      await Promise.all(clients.map((c) => c.end()));
    }
  }
  console.log(
    "Marketplace native actions: permissions, one-claim acceptance, source confirmation, timeout recovery, scheduled preparation, private ACLs and direct-order isolation passed" +
      (db.native ? "; native concurrency passed" : ""),
  );
} finally {
  await db.close();
}
