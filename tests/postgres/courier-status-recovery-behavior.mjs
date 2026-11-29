import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import pg from "pg";
import { asActor, createDatabase, id } from "./harness.mjs";
import { setupStaffCashOrdersFixture } from "./staff-cash-orders-fixture.mjs";
import { guestTokenHash, setGuestFixtureClock } from "./guest-checkout-fixture.mjs";
import { buildStaffCashOrdersSql } from "../../deploy/mealdeck/staff-cash-orders.mjs";
import { buildMealComponentsSql } from "../../deploy/mealdeck/meal-components.mjs";
import { buildLocalDriverDeliverySql } from "../../deploy/mealdeck/local-driver-delivery.mjs";

// Disposable local fixture only. No live courier calls or credentials.
const db = await createDatabase(process.argv.includes("--native"), { uuid_ossp });
const scalar = async (sql, values = [], client = db) =>
  Object.values((await client.query(sql, values)).rows[0])[0];
const operation = (name) =>
  readFile(new URL("../../deploy/mealdeck/" + name, import.meta.url), "utf8");
let sequence = 1_450_000;
const next = () => id(sequence++);
let passed = 0;
async function check(name, action) {
  await action();
  console.log(`PASS courier recovery ${++passed}: ${name}`);
}

try {
  const f = await setupStaffCashOrdersFixture(db);
  await db.exec(buildStaffCashOrdersSql());
  await db.exec(buildMealComponentsSql());
  await db.exec(buildLocalDriverDeliverySql());
  for (const file of [
    "post-install-migrations/20261108154500_mealdeck_driver_pwa_dispatch.sql",
    "post-install-migrations/20261109235500_mealdeck_courier_switchboard.sql",
    "operations/20261129_smart_delivery_context.sql",
    "operations/20261129_external_courier_bookings.sql",
  ])
    await db.exec(await operation(file));
  const canonicalDefinitions = () =>
    db.query(`select p.oid::text,pg_get_functiondef(p.oid) definition,p.proacl::text acl
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in
    ('mealdeck_reconcile_stripe_event','mealdeck_ops_kds_transition_local_driver','mealdeck_ops_driver_offer',
     'mealdeck_driver_action','mealdeck_ops_kds_accept_order') order by p.oid`);
  const before = (await canonicalDefinitions()).rows;
  const sql = await operation("operations/20261129_courier_status_recovery.sql");
  await db.exec(sql);
  await setGuestFixtureClock(db, "2026-11-06T16:00:00Z");
  const token = guestTokenHash("external-courier-canonical-guest");
  await f.guest.session(token, { name: "Courier Fixture", phone: "+447700900987" });
  const address = {
    postcode: "LU4 8NU",
    doorNumber: "18",
    roadName: "Private Fixture Road",
    addressLine2: "Flat 3",
  };
  const rpc = (name, args, actor = f.owner, client = db) =>
    asActor(
      client,
      null,
      () =>
        scalar(
          `select public.${name}(${args.map((_, i) => "$" + (i + 1)).join(",")})`,
          [actor, f.tenantId, f.locationId, ...args.slice(3)],
          client,
        ),
      "service_role",
    );
  const service = (name, trailing, actor = f.owner, client = db) =>
    rpc(name, [actor, f.tenantId, f.locationId, ...trailing], actor, client);
  const get = (order, actor = f.owner) =>
    service("mealdeck_courier_booking_get", [order.orderId], actor);
  const context = (order) => service("mealdeck_smart_delivery_context", [order.orderId]);
  const board = (actor = f.owner) =>
    asActor(db, actor, () =>
      scalar("select public.mealdeck_ops_courier_booking_board($1,$2)", [f.tenantId, f.locationId]),
    );
  const switchProvider = (provider, enabled) =>
    f.staff("mealdeck_ops_courier_set_enabled", [f.tenantId, f.locationId, provider, enabled]);
  const prepareOrder = async () => {
    await f.ageQuotes();
    const quote = await f.guest.quote(token, { lines: [{ ...f.line, quantity: 6 }] });
    await f.service(() =>
      scalar("select public.mealdeck_bind_local_delivery_quote($1,$2,$3,$4,$5,$6,$7::jsonb,$8)", [
        f.tenantId,
        f.locationId,
        quote.quoteId,
        null,
        token,
        "c".repeat(64),
        JSON.stringify(address),
        1500,
      ]),
    );
    return f.guest.prepare(token, quote.quoteId, { attemptId: next() });
  };
  const readyOrder = async (existingOrder = null, seal = true) => {
    const order = existingOrder ?? (await prepareOrder());
    const suffix = next().replaceAll("-", "");
    await f.bind(order.orderId, "cs_test_courier" + suffix);
    await f.reconcile(order, {
      session: "cs_test_courier" + suffix,
      intent: "pi_courier" + suffix,
      event: "evt_courier" + suffix,
    });
    await f.accept(order.orderId);
    if (!seal) return order;
    const card = () => f.card(order.orderId);
    await f.staff("mealdeck_ops_kds_transition_order", [
      f.tenantId,
      f.locationId,
      order.orderId,
      (await card()).version,
      "preparing",
    ]);
    for (const item of (await card()).items)
      await f.staff("mealdeck_ops_kds_set_item_ready", [
        f.tenantId,
        f.locationId,
        order.orderId,
        item.order_item_id,
        (await card()).version,
        true,
      ]);
    for (const status of ["packing", "sealed"])
      await f.staff("mealdeck_ops_kds_transition_pass", [
        f.tenantId,
        f.locationId,
        order.orderId,
        (await card()).pass.version,
        status,
      ]);
    return order;
  };
  const snapshot = (c) =>
    Object.fromEntries(
      [
        "address",
        "distanceMetres",
        "requiredBagCapacity",
        "customerName",
        "customerPhone",
        "customerEmail",
        "deadlineAt",
      ].map((key) => [key, c[key]]),
    );
  const proposed = async (order, provider = "uber_direct", overrides = {}) => {
    const c = await context(order);
    const attempt = next();
    const reference = "md_" + attempt.replaceAll("-", "");
    return {
      order,
      attempt,
      provider,
      account: provider === "uber_direct" ? "fixture-customer" : "fixture-collect-point",
      live: true,
      context: snapshot(c),
      quote: {
        quoteId: provider === "uber_direct" ? "dqt_" + attempt : attempt,
        quotedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 240_000).toISOString(),
        amountPence: 450,
        currency: "GBP",
        priceBasis: "all_in",
        pickupMinutes: 5,
        estimatedMinutes: 20,
        addressFingerprint: "d".repeat(64),
      },
      request: {
        external_id: reference,
        quote_id: "dqt_" + attempt,
        private_contact: "+447700900987",
      },
      ...overrides,
    };
  };
  const prepareArgs = (p) => [
    p.order.orderId,
    p.attempt,
    p.provider,
    p.account,
    p.live,
    JSON.stringify(p.context),
    JSON.stringify(p.quote),
    JSON.stringify(p.request),
  ];
  const prepare = (p, actor = f.owner, client = db) =>
    service("mealdeck_courier_booking_prepare", prepareArgs(p), actor, client);
  const claim = (p, actor = f.owner, client = db) =>
    service("mealdeck_courier_booking_claim", [p.order.orderId, p.attempt], actor, client);
  const providerResult = (p, overrides = {}) => ({
    source: "status",
    outcome: "verified",
    providerBookingId: p.provider === "uber_direct" ? "del_" + p.attempt : "jet_" + p.attempt,
    providerStatus: "pickup",
    observedAt: new Date().toISOString(),
    reference: "md_" + p.attempt.replaceAll("-", ""),
    quoteId: p.quote.quoteId,
    ...overrides,
  });
  const record = async (p, result, options = {}) => {
    const current = await get(p.order);
    return service(
      "mealdeck_courier_booking_record",
      [
        p.order.orderId,
        p.attempt,
        options.version ?? current.booking.version,
        options.account ?? p.account,
        options.live ?? p.live,
        JSON.stringify(result),
      ],
      options.actor ?? f.owner,
    );
  };
  const handover = async (order, status) =>
    f.staff("mealdeck_ops_kds_transition_local_driver", [
      f.tenantId,
      f.locationId,
      order.orderId,
      (await f.card(order.orderId)).driverVersion,
      status,
    ]);
  const facts = (order) =>
    scalar(
      `select jsonb_build_object(
    'payment',o.payment_status,'status',o.status,'driver',d.driver_status,
    'receiptCount',(select count(*) from mealdeck_private.receipt_jobs where order_id=o.id),
    'receipt',(select receipt from mealdeck_private.receipt_jobs where order_id=o.id))
    from public.orders o join mealdeck_private.local_driver_orders d on d.order_id=o.id where o.id=$1`,
      [order.orderId],
    );

  const recoveryService = (name, args, client = db) =>
    asActor(
      client,
      null,
      () =>
        scalar(
          `select public.${name}(${args.map((_, i) => "$" + (i + 1)).join(",")})`,
          args,
          client,
        ),
      "service_role",
    );
  const scope = (p) => [f.tenantId, f.locationId, p.provider, p.account, p.live];
  const enableRecovery = (provider = "uber_direct", enabled = true) =>
    db.query(
      `
    insert into mealdeck_private.courier_recovery_settings
      (tenant_id,location_id,provider,account,live,enabled,commissioned_at,permission_reference)
    values($1,$2,$3,$4,true,$5,now(),'disposable-fixture-provider-approval')
    on conflict(tenant_id,location_id,provider,account,live) do update set enabled=excluded.enabled`,
      [
        f.tenantId,
        f.locationId,
        provider,
        provider === "uber_direct" ? "fixture-customer" : "fixture-collect-point",
        enabled,
      ],
    );
  const eventArgs = (p, overrides = {}) => {
    const event = {
      eventId: "evt_" + next(),
      digest: "a".repeat(64),
      at: new Date().toISOString(),
      kind: p.provider === "uber_direct" ? "event.delivery_status" : "COURIERJOBSTATUS",
      reference: p.provider === "uber_direct" ? "md_" + p.attempt.replaceAll("-", "") : null,
      quoteId: p.quote.quoteId,
      providerBookingId: p.provider === "uber_direct" ? "del_" + p.attempt : null,
      ...overrides,
    };
    return [
      ...scope(p),
      event.eventId,
      event.digest,
      event.at,
      event.kind,
      event.reference,
      event.quoteId,
      event.providerBookingId,
    ];
  };
  const receive = (p, overrides = {}, client = db) =>
    recoveryService("mealdeck_courier_event_receive", eventArgs(p, overrides), client);
  const acquire = (p, client = db) =>
    recoveryService("mealdeck_courier_recovery_claim", [...scope(p), 1], client);
  const finish = (p, lease, result = null, problem = null, client = db) =>
    recoveryService(
      "mealdeck_courier_recovery_finish",
      [
        f.tenantId,
        f.locationId,
        p.attempt,
        lease.leaseId,
        lease.expectedVersion,
        p.provider,
        p.account,
        p.live,
        result === null ? null : JSON.stringify(result),
        problem,
      ],
      client,
    );
  const due = (p) =>
    db.query(
      "update mealdeck_private.courier_recovery_jobs set next_check_at=now()-interval '1 second' where attempt_id=$1",
      [p.attempt],
    );
  const job = (p) =>
    scalar(
      "select (select to_jsonb(j) from mealdeck_private.courier_recovery_jobs j where attempt_id=$1)",
      [p.attempt],
    );
  const start = async (provider = "uber_direct") => {
    const p = await proposed(await readyOrder(), provider);
    await prepare(p);
    await claim(p);
    return p;
  };
  const scopedClaim = async (p, client = db) => {
    // Keep earlier scenarios out of the single-claim due queue. This changes
    // only fixture scheduling; original attempts and evidence stay untouched.
    await db.query(
      "update mealdeck_private.courier_recovery_jobs set next_check_at=now()+interval '1 hour' where attempt_id<>$1 and lease_id is null",
      [p.attempt],
    );
    await due(p);
    const envelope = await acquire(p, client);
    assert.equal(envelope.tenantId, f.tenantId);
    assert.equal(envelope.locationId, f.locationId);
    assert.equal(envelope.provider, p.provider);
    assert.equal(envelope.account, p.account);
    assert.equal(envelope.live, true);
    assert.equal(envelope.claims.length, 1);
    assert.equal(envelope.claims[0].record.attemptId, p.attempt);
    return envelope.claims[0];
  };

  await check(
    "operation is additive, repeatable and disabled until exact account commissioning",
    async () => {
      assert.deepEqual((await canonicalDefinitions()).rows, before);
      await db.exec(sql);
      assert.deepEqual((await canonicalDefinitions()).rows, before);
      assert.equal(
        await scalar("select count(*)::integer from mealdeck_private.courier_recovery_settings"),
        0,
      );
      const p = { provider: "uber_direct", account: "fixture-customer", live: true };
      await assert.rejects(() => acquire(p), /recovery_forbidden/);
      for (const table of [
        "courier_recovery_settings",
        "courier_recovery_jobs",
        "courier_event_receipts",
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
      const functions = (
        await db.query(`select p.oid::regprocedure::text signature,n.nspname from pg_proc p
      join pg_namespace n on n.oid=p.pronamespace where (n.nspname='public' and p.proname in
       ('mealdeck_courier_event_receive','mealdeck_courier_recovery_claim','mealdeck_courier_recovery_finish'))
      or (n.nspname='mealdeck_private' and (p.proname like 'courier_recovery_%' or p.proname='courier_booking_record_result'))`)
      ).rows;
      for (const fn of functions)
        for (const role of ["anon", "authenticated", "service_role"])
          assert.equal(
            await scalar("select has_function_privilege($1,$2,'EXECUTE')", [role, fn.signature]),
            role === "service_role" && fn.nspname === "public",
          );
      await enableRecovery();
      await enableRecovery("just_eat_go");
      for (const args of [
        [next(), f.locationId, "uber_direct", "fixture-customer", true, 1],
        [f.tenantId, next(), "uber_direct", "fixture-customer", true, 1],
        [f.tenantId, f.locationId, "uber_direct", "different-account", true, 1],
        [f.tenantId, f.locationId, "uber_direct", "fixture-customer", false, 1],
      ])
        await assert.rejects(
          () => recoveryService("mealdeck_courier_recovery_claim", args),
          /recovery_forbidden/,
        );
      await assert.rejects(
        () => recoveryService("mealdeck_courier_recovery_claim", [...scope(p), 2]),
        /recovery_limit/,
      );
      // Even a forged JWT role string cannot turn an authenticated role into the service role.
      await db.exec(
        "grant execute on function public.mealdeck_courier_recovery_claim(uuid,uuid,text,text,boolean,integer) to authenticated",
      );
      await assert.rejects(
        () =>
          asActor(db, f.owner, async () => {
            await db.query("select set_config('request.jwt.claim.role','service_role',false)");
            return scalar("select public.mealdeck_courier_recovery_claim($1,$2,$3,$4,$5,$6)", [
              ...scope(p),
              1,
            ]);
          }),
        /recovery_forbidden/,
      );
      await db.exec(
        "revoke execute on function public.mealdeck_courier_recovery_claim(uuid,uuid,text,text,boolean,integer) from authenticated",
      );
    },
  );
  await switchProvider("uber_direct", true);
  await switchProvider("just_eat_go", true);

  const uber = await start();
  const initialFacts = await facts(uber.order);
  await check(
    "authenticated events store only correlated identity metadata and deduplicate exact bytes",
    async () => {
      const unknown = { ...uber, quote: { ...uber.quote, quoteId: "dqt_unknown" } };
      assert.deepEqual(await receive(unknown), { received: true, duplicate: false });
      assert.equal(
        await scalar("select count(*)::integer from mealdeck_private.courier_event_receipts"),
        0,
      );
      const args = eventArgs(uber);
      assert.deepEqual(await recoveryService("mealdeck_courier_event_receive", args), {
        received: true,
        duplicate: false,
      });
      const beforeJob = await job(uber);
      assert.deepEqual(await recoveryService("mealdeck_courier_event_receive", args), {
        received: true,
        duplicate: true,
      });
      assert.deepEqual(await job(uber), beforeJob);
      const changed = [...args];
      changed[6] = "b".repeat(64);
      await assert.rejects(
        () => recoveryService("mealdeck_courier_event_receive", changed),
        /event_conflict/,
      );
      for (const delta of [
        { at: new Date(Date.now() - 25 * 3600_000).toISOString() },
        { at: new Date(Date.now() + 6 * 60_000).toISOString() },
        { reference: null },
        { providerBookingId: "ret_not_original" },
        { digest: "plain text" },
      ])
        await assert.rejects(() => receive(uber, delta), /event_invalid/);
      assert.equal((await get(uber.order)).booking.state, "submitting");
      assert.equal((await get(uber.order)).providerBookingId, null);
      assert.deepEqual(await facts(uber.order), initialFacts);
      const stored = await scalar(
        "select to_jsonb(e) from mealdeck_private.courier_event_receipts e limit 1",
      );
      assert.deepEqual(
        Object.keys(stored).sort(),
        [
          "provider",
          "account",
          "live",
          "event_id",
          "body_sha256",
          "attempt_id",
          "occurred_at",
          "received_at",
          "kind",
          "reference",
          "quote_id",
          "provider_booking_id",
        ].sort(),
      );
      assert.equal(JSON.stringify(stored).includes("Private Fixture Road"), false);
    },
  );

  await check(
    "one fenced worker lease recovers a lost Uber reference without customer data or a create claim",
    async () => {
      const lease = await scopedClaim(uber);
      assert.equal(lease.providerBookingIdHint, "del_" + uber.attempt);
      assert.deepEqual(
        Object.keys(lease.record).sort(),
        [
          "attemptId",
          "orderId",
          "provider",
          "account",
          "live",
          "reference",
          "quoteId",
          "amountPence",
          "providerBookingId",
          "version",
        ].sort(),
      );
      assert.ok(Date.parse(lease.leaseUntil) > Date.now() + 110_000);
      assert.ok(Date.parse(lease.leaseUntil) < Date.now() + 125_000);
      assert.equal((await acquire(uber)).claims.length, 0);
      await assert.rejects(
        () => finish(uber, lease, providerResult(uber, { source: "create" })),
        /result_invalid/,
      );
      await assert.rejects(
        () => finish(uber, lease, providerResult(uber, { quoteId: "dqt_other" })),
        /result_invalid/,
      );
      await assert.rejects(
        () => finish(uber, lease, providerResult(uber, { reference: "md_" + "0".repeat(32) })),
        /result_invalid/,
      );
      assert.deepEqual(await finish(uber, lease, providerResult(uber)), {
        saved: true,
        conflict: false,
        verified: true,
      });
      assert.deepEqual(await finish(uber, lease, providerResult(uber)), {
        saved: false,
        conflict: true,
        verified: false,
      });
      const current = await get(uber.order);
      assert.equal(current.booking.state, "booked");
      assert.equal(current.providerBookingId, "del_" + uber.attempt);
      assert.equal(current.booking.recovery.status, "current");
      assert.ok(current.booking.recovery.lastSuccessAt);
      assert.equal(current.booking.recovery.failures, 0);
      assert.equal((await claim(uber)).submit, false);
      assert.deepEqual(await facts(uber.order), initialFacts);
      await assert.rejects(() => handover(uber.order, "delivered"), /invalid_transition/);
      const workerActors = await scalar(
        "select count(*)::integer from public.mealdeck_ops_audit_log where entity_id=$1 and action like 'courier.recovery.%' and actor_id is not null",
        [uber.order.orderId],
      );
      assert.equal(workerActors, 0);
    },
  );

  await check(
    "an event arriving during a lease remains due after its earlier GET completes",
    async () => {
      const lease = await scopedClaim(uber);
      const before = await job(uber);
      await receive(uber);
      const queued = await job(uber);
      assert.ok(queued.generation > before.generation);
      await finish(uber, lease, providerResult(uber));
      const after = await job(uber);
      assert.ok(new Date(after.next_check_at).getTime() <= Date.now() + 1000);
      assert.ok(after.revision > queued.revision);
      assert.equal((await get(uber.order)).booking.recovery.status, "waiting");
      const again = await scopedClaim(uber);
      await finish(uber, again, providerResult(uber));
    },
  );

  await check(
    "expired leases and a simultaneous staff read cannot overwrite newer observations",
    async () => {
      const old = await scopedClaim(uber);
      await db.query(
        "update mealdeck_private.courier_recovery_jobs set lease_until=now()-interval '1 second' where attempt_id=$1",
        [uber.attempt],
      );
      const replacement = await scopedClaim(uber);
      assert.notEqual(old.leaseId, replacement.leaseId);
      assert.deepEqual(await finish(uber, old, providerResult(uber)), {
        saved: false,
        conflict: true,
        verified: false,
      });
      assert.equal((await job(uber)).lease_id, replacement.leaseId);
      await record(uber, providerResult(uber, { providerStatus: "dropoff" }));
      assert.deepEqual(await finish(uber, replacement, providerResult(uber)), {
        saved: false,
        conflict: true,
        verified: false,
      });
      assert.equal((await get(uber.order)).booking.providerStatus, "dropoff");
      assert.equal((await job(uber)).problem, "recovery_conflict");
    },
  );

  await check(
    "transport failures keep old evidence, bounded backoff and a visible attention state",
    async () => {
      const before = await get(uber.order);
      let previousDelay = 0;
      for (let i = 0; i < 6; i++) {
        const lease = await scopedClaim(uber);
        assert.deepEqual(await finish(uber, lease, null, "provider_unavailable"), {
          saved: true,
          conflict: false,
          verified: false,
        });
        const j = await job(uber);
        const delay = new Date(j.next_check_at).getTime() - Date.now();
        assert.ok(delay >= previousDelay - 100);
        assert.ok(delay <= 600_000 + 1000);
        previousDelay = delay;
        const current = await get(uber.order);
        assert.equal(current.booking.version, before.booking.version);
        assert.equal(current.booking.providerStatus, before.booking.providerStatus);
        assert.equal(current.booking.lastVerifiedAt, before.booking.lastVerifiedAt);
        assert.equal(current.booking.recovery.lastSuccessAt, before.booking.recovery.lastSuccessAt);
      }
      assert.equal((await get(uber.order)).booking.recovery.status, "needs_attention");
    },
  );

  await check(
    "identity or cost uncertainty holds handover immediately while retaining original delivery evidence",
    async () => {
      const before = await get(uber.order);
      const lease = await scopedClaim(uber);
      await finish(
        uber,
        lease,
        providerResult(uber, {
          outcome: "uncertain",
          providerStatus: "unknown",
          reason: "price_changed",
        }),
      );
      const held = await get(uber.order);
      assert.equal(held.booking.state, "uncertain");
      assert.equal(held.providerBookingId, before.providerBookingId);
      assert.equal(held.booking.lastVerifiedAt, before.booking.lastVerifiedAt);
      assert.equal(held.booking.recovery.lastSuccessAt, before.booking.recovery.lastSuccessAt);
      await assert.rejects(() => handover(uber.order, "with_driver"), /handover_unverified/);
      const nextLease = await scopedClaim(uber);
      await finish(uber, nextLease, null, "identity_mismatch");
      assert.equal((await get(uber.order)).booking.recovery.problem, "identity_mismatch");
      const recovered = await scopedClaim(uber);
      await finish(uber, recovered, providerResult(uber, { providerStatus: "dropoff" }));
      await handover(uber.order, "with_driver");
      const final = await scopedClaim(uber);
      await finish(uber, final, providerResult(uber, { providerStatus: "delivered" }));
      assert.equal((await facts(uber.order)).driver, "with_driver");
      await handover(uber.order, "delivered");
      assert.equal((await facts(uber.order)).driver, "delivered");
      assert.equal((await job(uber)).next_check_at, null);
    },
  );

  const jet = await start("just_eat_go");
  await check(
    "periodic JET recovery works without a webhook and original quote/order binding is mandatory",
    async () => {
      assert.equal(await job(jet), null);
      const lease = await scopedClaim(jet);
      assert.equal(lease.providerBookingIdHint, null);
      assert.equal(lease.record.quoteId, jet.quote.quoteId);
      assert.equal((await acquire(jet)).claims.length, 0);
      await finish(jet, lease, providerResult(jet, { providerStatus: "pickup" }));
      const wrong = await receive(jet, { providerBookingId: "jet_another_order" });
      assert.deepEqual(wrong, { received: true, duplicate: false });
      assert.equal(
        await scalar(
          "select count(*)::integer from mealdeck_private.courier_event_receipts where attempt_id=$1",
          [jet.attempt],
        ),
        0,
      );
      await receive(jet, { providerBookingId: "jet_" + jet.attempt });
      const candidate = await scopedClaim(jet);
      await assert.rejects(
        () =>
          finish(jet, candidate, providerResult(jet, { providerBookingId: "jet_another_order" })),
        /result_invalid/,
      );
      await finish(jet, candidate, providerResult(jet, { providerStatus: "returning" }));
      assert.ok(
        await scalar(
          "select return_started_at from mealdeck_private.courier_booking_intents where attempt_id=$1",
          [jet.attempt],
        ),
      );
    },
  );

  await check(
    "known return history survives uncertainty and cannot become customer-delivered",
    async () => {
      const returning = await get(jet.order);
      const returnAt = String(
        await scalar(
          "select return_started_at from mealdeck_private.courier_booking_intents where attempt_id=$1",
          [jet.attempt],
        ),
      );
      let lease = await scopedClaim(jet);
      await finish(
        jet,
        lease,
        providerResult(jet, {
          outcome: "uncertain",
          providerStatus: "unknown",
          reason: "awaiting_confirmation",
        }),
      );
      assert.equal((await get(jet.order)).booking.state, "uncertain");
      lease = await scopedClaim(jet);
      assert.deepEqual(
        await finish(jet, lease, providerResult(jet, { providerStatus: "delivered" })),
        { saved: true, conflict: false, verified: false },
      );
      const held = await get(jet.order);
      assert.equal(held.booking.state, "uncertain");
      assert.equal(held.booking.recovery.lastSuccessAt, returning.booking.recovery.lastSuccessAt);
      assert.equal(
        String(
          await scalar(
            "select return_started_at from mealdeck_private.courier_booking_intents where attempt_id=$1",
            [jet.attempt],
          ),
        ),
        returnAt,
      );
      await assert.rejects(() => handover(jet.order, "with_driver"), /handover_unverified/);
      await assert.rejects(
        () =>
          db.query(
            "update mealdeck_private.courier_booking_intents set return_started_at=null where attempt_id=$1",
            [jet.attempt],
          ),
        /return_immutable/,
      );
      lease = await scopedClaim(jet);
      await finish(jet, lease, providerResult(jet, { providerStatus: "cancelled" }));
      assert.equal((await get(jet.order)).booking.state, "cancelled");
      await assert.rejects(
        () => record(jet, providerResult(jet, { providerStatus: "delivered" })),
        /booking_terminal/,
      );
    },
  );

  await check(
    "an explicit return job as the first GET establishes a sticky hold and terminal contradictions are deferred",
    async () => {
      const p = await start("just_eat_go");
      let lease = await scopedClaim(p);
      assert.deepEqual(
        await finish(
          p,
          lease,
          providerResult(p, {
            outcome: "uncertain",
            providerStatus: "unknown",
            reason: "return_job_observed",
          }),
        ),
        { saved: true, conflict: false, verified: false },
      );
      assert.ok(
        await scalar(
          "select return_started_at from mealdeck_private.courier_booking_intents where attempt_id=$1",
          [p.attempt],
        ),
      );
      assert.equal((await get(p.order)).booking.recovery.lastSuccessAt, null);
      lease = await scopedClaim(p);
      assert.deepEqual(await finish(p, lease, providerResult(p, { providerStatus: "delivered" })), {
        saved: true,
        conflict: false,
        verified: false,
      });
      assert.equal((await get(p.order)).booking.state, "uncertain");
      lease = await scopedClaim(p);
      await finish(p, lease, providerResult(p, { providerStatus: "cancelled" }));
      const before = await get(p.order);
      lease = await scopedClaim(p);
      assert.deepEqual(await finish(p, lease, providerResult(p, { providerStatus: "delivered" })), {
        saved: true,
        conflict: false,
        verified: false,
      });
      assert.equal((await get(p.order)).booking.state, "cancelled");
      assert.equal(
        (await get(p.order)).booking.recovery.lastSuccessAt,
        before.booking.recovery.lastSuccessAt,
      );
      assert.equal((await job(p)).lease_id, null);
      assert.equal((await job(p)).problem, "response_uncertain");
      assert.ok((await job(p)).next_check_at);
      lease = await scopedClaim(p);
      await assert.rejects(
        () =>
          finish(
            p,
            lease,
            providerResult(p, {
              outcome: "uncertain",
              providerStatus: "unknown",
              privateAddress: "not allowed",
            }),
          ),
        /result_invalid/,
      );
      await finish(p, lease, null, "provider_unavailable");
    },
  );

  const cancelled = await start();
  await check(
    "only the original Uber delivery can progress from cancelled to returned without releasing ownership",
    async () => {
      await record(cancelled, providerResult(cancelled, { providerStatus: "cancelled" }));
      let lease = await scopedClaim(cancelled);
      await assert.rejects(
        () =>
          finish(
            cancelled,
            lease,
            providerResult(cancelled, {
              providerBookingId: "ret_other",
              providerStatus: "returned",
            }),
          ),
        /result_invalid/,
      );
      await finish(cancelled, lease, providerResult(cancelled, { providerStatus: "returned" }));
      assert.equal((await get(cancelled.order)).booking.state, "returned");
      assert.equal((await claim(cancelled)).submit, false);
      assert.equal((await job(cancelled)).next_check_at, null);
      assert.equal((await facts(cancelled.order)).driver, "awaiting_driver");
      await assert.rejects(
        () => record(cancelled, providerResult(cancelled, { providerStatus: "delivered" })),
        /booking_terminal/,
      );
    },
  );

  const disabled = await start();
  await check(
    "withdrawing commissioning revokes leases and versions the disabled safe metadata",
    async () => {
      const lease = await scopedClaim(disabled);
      const before = await get(disabled.order);
      await enableRecovery("uber_direct", false);
      const after = await get(disabled.order);
      assert.equal(after.booking.recovery.status, "disabled");
      assert.ok(after.booking.recovery.revision > before.booking.recovery.revision);
      assert.equal(after.booking.recovery.nextCheckAt, null);
      assert.equal((await job(disabled)).lease_id, null);
      await assert.rejects(
        () => finish(disabled, lease, providerResult(disabled)),
        /recovery_forbidden/,
      );
      await assert.rejects(() => acquire(disabled), /recovery_forbidden/);
      await assert.rejects(() => receive(disabled), /recovery_forbidden/);
      await enableRecovery("uber_direct", true);
      assert.deepEqual(await finish(disabled, lease, providerResult(disabled)), {
        saved: false,
        conflict: true,
        verified: false,
      });
      const nextLease = await scopedClaim(disabled);
      await finish(disabled, nextLease, null, "original_reference_required");
      assert.equal((await get(disabled.order)).booking.recovery.status, "needs_attention");
      assert.equal(
        (await get(disabled.order)).booking.recovery.problem,
        "original_reference_required",
      );
    },
  );

  await check(
    "prepared attempts and attempts older than 48 hours never receive automatic provider work",
    async () => {
      const prepared = await proposed(await readyOrder());
      await prepare(prepared);
      const historic = await proposed(await readyOrder());
      await prepare(historic);
      // Fixture-only historical claim: no outbound request is made. First setting
      // of claimed_at is immutable thereafter, as for a saved pre-existing job.
      await db.query(
        `update mealdeck_private.courier_booking_intents set state='submitting',
      claimed_at=now()-interval '49 hours',version=version+1 where attempt_id=$1`,
        [historic.attempt],
      );
      await db.query(
        "insert into mealdeck_private.courier_recovery_jobs(attempt_id,next_check_at) values($1,now())",
        [historic.attempt],
      );
      await db.query(
        "update mealdeck_private.courier_recovery_jobs set next_check_at=now()+interval '1 hour' where attempt_id<>$1",
        [historic.attempt],
      );
      assert.equal((await acquire(historic)).claims.length, 0);
      assert.equal(await job(prepared), null);
      const safe = await get(historic.order);
      assert.equal(safe.booking.recovery.status, "needs_attention");
      assert.equal(safe.booking.recovery.nextCheckAt, null);
      assert.equal(safe.booking.state, "submitting");
      assert.equal((await claim(historic)).submit, false);
      assert.equal((await get(prepared.order)).booking.state, "prepared");
    },
  );

  await check(
    "event kinds and receipt retention are bounded while GET recovery stays available",
    async () => {
      const p = await start();
      await receive(p);
      await assert.rejects(() => receive(p, { kind: "event.courier_update" }), /event_invalid/);
      await db.query(
        `insert into mealdeck_private.courier_event_receipts
      (provider,account,live,event_id,body_sha256,attempt_id,occurred_at,received_at,kind,reference,quote_id,provider_booking_id)
      select $1,$2,true,'evt_capacity_'||g::text,repeat('a',64),$3,now(),now(),
        'event.delivery_status',$4,$5,$6 from generate_series(1,511) g`,
        [
          p.provider,
          p.account,
          p.attempt,
          "md_" + p.attempt.replaceAll("-", ""),
          p.quote.quoteId,
          "del_" + p.attempt,
        ],
      );
      await assert.rejects(() => receive(p), /event_limit/);
      assert.equal(
        await scalar(
          "select count(*)::integer from mealdeck_private.courier_event_receipts where attempt_id=$1",
          [p.attempt],
        ),
        512,
      );
      const lease = await scopedClaim(p);
      await finish(p, lease, providerResult(p));
      assert.equal((await get(p.order)).booking.state, "booked");
      await db.query(
        `update mealdeck_private.courier_event_receipts set received_at=now()-interval '31 days'
      where attempt_id=$1 and event_id='evt_capacity_1'`,
        [p.attempt],
      );
      await receive(p);
      assert.equal(
        await scalar(
          "select count(*)::integer from mealdeck_private.courier_event_receipts where attempt_id=$1",
          [p.attempt],
        ),
        512,
      );
      assert.equal(
        await scalar(
          "select count(*)::integer from mealdeck_private.courier_event_receipts where attempt_id=$1 and event_id='evt_capacity_1'",
          [p.attempt],
        ),
        0,
      );
    },
  );

  await check(
    "booking board exposes only safe recovery fields and private receipts stay private",
    async () => {
      const response = await board();
      assert.ok(response.bookings.length > 0);
      const item = response.bookings.find((x) => x.attemptId === disabled.attempt);
      assert.deepEqual(
        Object.keys(item.recovery).sort(),
        [
          "revision",
          "status",
          "lastAttemptAt",
          "lastSuccessAt",
          "nextCheckAt",
          "failures",
          "problem",
        ].sort(),
      );
      assert.equal(JSON.stringify(response).includes("Private Fixture Road"), false);
      assert.equal(JSON.stringify(response).includes("fixture-customer"), false);
      assert.equal(JSON.stringify(response).includes("body_sha256"), false);
      await assert.rejects(
        () =>
          asActor(db, f.customer, () =>
            scalar("select public.mealdeck_ops_courier_booking_board($1,$2)", [
              f.tenantId,
              f.locationId,
            ]),
          ),
        /forbidden/,
      );
    },
  );

  if (db.native) {
    await check("native concurrent workers cannot claim the same intent", async () => {
      const p = await start();
      await receive(p);
      await db.query(
        "update mealdeck_private.courier_recovery_jobs set next_check_at=now()+interval '1 hour' where attempt_id<>$1",
        [p.attempt],
      );
      const other = new pg.Client(db.config);
      await other.connect();
      other.exec = (sql) => other.query(sql);
      try {
        const a = await scopedClaim(p);
        const [left, right] = await Promise.all([
          finish(p, a, providerResult(p)),
          acquire(p, other),
        ]);
        assert.equal(left.saved, true);
        assert.equal(right.claims.length, 0);
        await due(p);
        const [one, two] = await Promise.all([acquire(p), acquire(p, other)]);
        assert.equal(one.claims.length + two.claims.length, 1);
        const granted = one.claims[0] ?? two.claims[0];
        await finish(p, granted, providerResult(p));
      } finally {
        await other.end();
      }
    });
    await check(
      "native commissioning withdrawal fences the first claim before a job exists",
      async () => {
        const p = await start();
        assert.equal(await job(p), null);
        const other = new pg.Client(db.config);
        await other.connect();
        other.exec = (sql) => other.query(sql);
        try {
          await db.exec("begin");
          await db.query(
            `select 1 from mealdeck_private.courier_recovery_settings where tenant_id=$1
          and location_id=$2 and provider=$3 and account=$4 and live=$5 for update`,
            scope(p),
          );
          const blocked = assert.rejects(() => acquire(p, other), /recovery_forbidden/);
          let waiting = false;
          for (let i = 0; i < 100; i++) {
            waiting = await scalar(
              "select exists(select 1 from pg_stat_activity where pid=$1 and wait_event_type='Lock')",
              [other.processID],
            );
            if (waiting) break;
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          assert.equal(waiting, true, "the first claim must wait on the current commissioning row");
          await enableRecovery("uber_direct", false);
          await db.exec("commit");
          await blocked;
          assert.equal(await job(p), null);
          await enableRecovery("uber_direct", true);
          const lease = await scopedClaim(p);
          await finish(p, lease, null, "original_reference_required");
        } finally {
          await db.exec("rollback");
          await other.end();
        }
      },
    );
    await check(
      "native event during held worker transaction survives for another GET",
      async () => {
        const p = await start();
        await receive(p);
        const lease = await scopedClaim(p);
        const other = new pg.Client(db.config);
        await other.connect();
        other.exec = (sql) => other.query(sql);
        try {
          await db.exec("begin");
          await db.query("select 1 from public.orders where id=$1 for update", [p.order.orderId]);
          const incoming = receive(p, {}, other);
          const completed = await finish(p, lease, providerResult(p));
          assert.equal(completed.verified, true);
          await db.exec("commit");
          await incoming;
          assert.ok(new Date((await job(p)).next_check_at).getTime() <= Date.now() + 1000);
          const again = await scopedClaim(p);
          await finish(p, again, providerResult(p));
        } finally {
          await db.exec("rollback");
          await other.end();
        }
      },
    );
  } else console.log("Native two-session races run in the PostgreSQL 17 CI job.");
  console.log(`Courier status recovery: ${passed} behavior groups passed.`);
} catch (error) {
  console.error(error.message);
  if (error.where) console.error(error.where);
  if (error.internalQuery) console.error(error.internalQuery);
  if (error.name === "AssertionError") console.error(error.stack);
  process.exitCode = 1;
} finally {
  await db.close();
}
