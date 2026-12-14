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

// Refuses remote/nonempty native databases. All identities and payment evidence
// are local fixtures; no provider, webhook, live payment or production connection.
const db = await createDatabase(process.argv.includes("--native"), { uuid_ossp });
const scalar = async (sql, values = [], client = db) =>
  Object.values((await client.query(sql, values)).rows[0])[0];
const operation = (name) =>
  readFile(new URL("../../deploy/mealdeck/" + name, import.meta.url), "utf8");
let passed = 0;
let sequence = 1_280_000;
const next = () => id(sequence++);
async function check(name, action) {
  await action();
  console.log(`PASS external courier ${++passed}: ${name}`);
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
  ])
    await db.exec(await operation(file));
  // The updated offer entry guard uses real Auth-owned MFA state in production.
  await db.exec("create table auth.mfa_factors(id uuid primary key,user_id uuid not null references auth.users(id),status text not null)");
  await db.exec(await operation("operations/20261129_driver_dispatch_recovery.sql"));
  const canonicalDefinitions = () =>
    db.query(`
    select p.oid::text,pg_get_functiondef(p.oid) definition,p.proacl::text acl
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in (
      'mealdeck_reconcile_stripe_event','mealdeck_ops_kds_transition_local_driver',
      'mealdeck_ops_driver_offer','mealdeck_driver_action','mealdeck_ops_kds_accept_order')
    order by p.oid
  `);
  const before = (await canonicalDefinitions()).rows;
  const sql = await operation("operations/20261129_external_courier_bookings.sql");
  await db.exec(sql);
  await check(
    "install is additive, repeatable and keeps financial and staff handover functions intact",
    async () => {
      assert.deepEqual((await canonicalDefinitions()).rows, before);
      await db.exec(sql);
      assert.deepEqual((await canonicalDefinitions()).rows, before);
      assert.equal(
        await scalar("select count(*)::integer from mealdeck_private.courier_booking_intents"),
        0,
      );
      for (const provider of ["uber_direct", "just_eat_go"])
        assert.equal(
          await scalar("select mealdeck_private.courier_provider_enabled($1,$2,$3)", [
            f.tenantId,
            f.locationId,
            provider,
          ]),
          false,
        );
    },
  );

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

  await check(
    "private ledger and service RPCs require verified current scoped authority",
    async () => {
      for (const role of ["anon", "authenticated", "service_role"])
        for (const operation of ["SELECT", "INSERT", "UPDATE", "DELETE"])
          assert.equal(
            await scalar(
              "select has_table_privilege($1,'mealdeck_private.courier_booking_intents',$2)",
              [role, operation],
            ),
            false,
          );
      assert.equal(
        await scalar(
          "select relrowsecurity from pg_class where oid='mealdeck_private.courier_booking_intents'::regclass",
        ),
        true,
      );
      const missing = { orderId: next() };
      assert.equal(await get(missing), null);
      await assert.rejects(() => get(missing, f.customer), /forbidden/);
      await assert.rejects(() => get(missing, f.unverified), /forbidden/);
      await assert.rejects(() => board(f.customer), /forbidden/);
      await assert.rejects(
        () =>
          asActor(db, f.owner, () =>
            scalar("select public.mealdeck_courier_booking_get($1,$2,$3,$4)", [
              f.owner,
              f.tenantId,
              f.locationId,
              missing.orderId,
            ]),
          ),
        /permission denied/,
      );
      await assert.rejects(
        () =>
          f.service(() =>
            scalar("select public.mealdeck_courier_booking_get($1,$2,$3,$4)", [
              f.owner,
              f.tenantId,
              next(),
              missing.orderId,
            ]),
          ),
        /forbidden/,
      );
      assert.equal((await board()).bookings.length, 0);
      const functions = (
        await db.query(`
        select p.oid::regprocedure::text signature,n.nspname
        from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where (n.nspname='public' and p.proname like 'mealdeck_courier_booking_%')
          or (n.nspname='mealdeck_private' and p.proname like 'courier_booking_%')
      `)
      ).rows;
      for (const fn of functions) {
        for (const role of ["anon", "authenticated", "service_role"])
          assert.equal(
            await scalar("select has_function_privilege($1,$2,'EXECUTE')", [role, fn.signature]),
            role === "service_role" && fn.nspname === "public",
          );
      }
    },
  );

  const order = await readyOrder();
  const p = await proposed(order);
  const initialFacts = await facts(order);
  await check(
    "new intent requires enabled provider, unchanged canonical snapshot and valid all-in quote",
    async () => {
      await assert.rejects(() => prepare(p), /booking_disabled/);
      await switchProvider("uber_direct", true);
      await switchProvider("just_eat_go", true);
      const pending = await prepareOrder();
      const pendingProposal = { ...p, order: pending, attempt: next() };
      await assert.rejects(() => prepare(pendingProposal), /order_not_ready/);
      await readyOrder(pending, false);
      await assert.rejects(() => prepare(pendingProposal), /order_not_ready/);
      assert.equal(await get(pending), null);
      for (const key of [
        "address",
        "distanceMetres",
        "requiredBagCapacity",
        "customerName",
        "customerPhone",
        "customerEmail",
        "deadlineAt",
      ])
        await assert.rejects(
          () =>
            prepare({
              ...p,
              context: {
                ...p.context,
                [key]:
                  key === "deadlineAt"
                    ? "2026-01-01T00:00:00Z"
                    : key === "customerEmail"
                      ? "changed@example.invalid"
                      : null,
              },
            }),
          /context_changed/,
        );
      for (const quote of [
        { ...p.quote, amountPence: -1 },
        { ...p.quote, amountPence: 100001 },
        { ...p.quote, amountPence: 450.5 },
        { ...p.quote, priceBasis: "unverified" },
        { ...p.quote, expiresAt: new Date(Date.now() - 1000).toISOString() },
        { ...p.quote, quotedAt: new Date(Date.now() - 360_000).toISOString() },
        { ...p.quote, currency: "EUR" },
        { ...p.quote, estimatedMinutes: 70 },
      ])
        await assert.rejects(
          () => prepare({ ...p, quote }),
          /booking_(?:invalid|quote_invalid|context_changed)/,
        );
      const result = await prepare(p);
      assert.equal(result.created, true);
      assert.equal(result.booking.state, "prepared");
      assert.equal(result.booking.orderNumber, await f.number(order.orderId));
      assert.equal(result.booking.reference, "md_" + p.attempt.replaceAll("-", ""));
      assert.deepEqual(result.request, p.request);
      assert.equal(
        await scalar(
          "select request_sha256 from mealdeck_private.courier_booking_intents where attempt_id=$1",
          [p.attempt],
        ),
        await scalar("select encode(sha256(convert_to($1::jsonb::text,'UTF8')),'hex')", [
          JSON.stringify(p.request),
        ]),
      );
      assert.deepEqual(await facts(order), initialFacts);
    },
  );

  await db.query("update auth.users set email_confirmed_at=now() where id=$1", [f.customer]);
  await f.staff("mealdeck_ops_driver_enrol", [
    f.tenantId,
    f.locationId,
    f.customer,
    "Fixture Driver",
  ]);
  await asActor(db, f.customer, () => scalar("select public.mealdeck_driver_shift(true)"));
  await check(
    "one immutable attempt owns the order across replay and competing providers",
    async () => {
      assert.equal((await prepare(p)).created, false);
      await assert.rejects(
        () => prepare({ ...p, request: { ...p.request, external_id: "different" } }),
        /booking_conflict/,
      );
      await assert.rejects(
        () => prepare({ ...p, account: "different-account" }),
        /booking_conflict/,
      );
      const competing = await prepare({ ...p, attempt: next(), provider: "just_eat_go" });
      assert.equal(competing.created, false);
      assert.equal(competing.booking.attemptId, p.attempt);
      await assert.rejects(() => context(order), /booking_exists/);
      await assert.rejects(
        () =>
          f.staff("mealdeck_ops_driver_offer", [
            f.tenantId,
            f.locationId,
            order.orderId,
            f.customer,
          ]),
        /booking_exists/,
      );
      await assert.rejects(
        () =>
          db.query(
            "update mealdeck_private.courier_booking_intents set account='changed' where attempt_id=$1",
            [p.attempt],
          ),
        /booking_immutable/,
      );
      await assert.rejects(
        () =>
          db.query("delete from mealdeck_private.courier_booking_intents where attempt_id=$1", [
            p.attempt,
          ]),
        /booking_immutable/,
      );
      assert.equal(
        await scalar(
          "select count(*)::integer from mealdeck_private.driver_assignments where order_id=$1",
          [order.orderId],
        ),
        0,
      );
    },
  );

  await check(
    "claim rechecks provider and actual order context and grants submission once",
    async () => {
      await switchProvider("uber_direct", false);
      await assert.rejects(() => claim(p), /booking_disabled/);
      assert.equal((await get(order)).booking.state, "prepared");
      await switchProvider("uber_direct", true);
      await db.query("update public.orders set customer_phone='+447700900986' where id=$1", [
        order.orderId,
      ]);
      await assert.rejects(() => claim(p), /context_changed/);
      assert.equal((await get(order)).booking.state, "prepared");
      await db.query("update public.orders set customer_phone=$2 where id=$1", [
        order.orderId,
        p.context.customerPhone,
      ]);
      const claimed = await claim(p);
      assert.equal(claimed.submit, true);
      assert.equal(claimed.booking.version, 2);
      assert.equal(claimed.booking.state, "submitting");
      assert.equal((await claim(p)).submit, false);
      await assert.rejects(() => claim({ ...p, attempt: next() }), /booking_conflict/);
      await assert.rejects(() => handover(order, "with_driver"), /handover_unverified/);
      assert.deepEqual(await facts(order), initialFacts);
    },
  );

  await check(
    "uncertainty is durable, cannot re-submit, and recovery ignores new-booking switches",
    async () => {
      const unknown = providerResult(p, {
        source: "create",
        outcome: "uncertain",
        providerBookingId: null,
        providerStatus: "unknown",
        reason: "timeout",
      });
      await assert.rejects(() => record(p, { ...unknown, reference: "wrong" }), /result_invalid/);
      await assert.rejects(() => record(p, { ...unknown, quoteId: "different" }), /result_invalid/);
      await assert.rejects(
        () => record(p, unknown, { account: "other-account" }),
        /booking_conflict/,
      );
      await assert.rejects(() => record(p, unknown, { live: false }), /booking_conflict/);
      await assert.rejects(() => record(p, unknown, { version: 1 }), /booking_conflict/);
      await assert.rejects(
        () => record(p, { ...unknown, observedAt: "2020-01-01T00:00:00Z" }),
        /result_stale/,
      );
      assert.equal((await record(p, unknown)).booking.state, "uncertain");
      await switchProvider("uber_direct", false);
      assert.equal((await get(order)).booking.state, "uncertain");
      assert.equal((await claim(p)).submit, false);
      const found = await record(p, providerResult(p, { providerStatus: "created" }));
      assert.equal(found.booking.state, "booked");
      assert.equal(found.providerBookingId, "del_" + p.attempt);
      await assert.rejects(() => handover(order, "with_driver"), /handover_unverified/);
      await assert.rejects(
        () => record(p, providerResult(p, { providerBookingId: "del_different" })),
        /result_invalid/,
      );
      await assert.rejects(
        () => record(p, providerResult(p, { source: "create" })),
        /result_invalid/,
      );
      await record(p, providerResult(p));
      // Disposable owner-only age fixture; scoped roles cannot modify the ledger.
      await db.query(
        "update mealdeck_private.courier_booking_intents set last_verified_at=now()-interval '6 minutes' where attempt_id=$1",
        [p.attempt],
      );
      await assert.rejects(() => handover(order, "with_driver"), /handover_unverified/);
      await record(p, providerResult(p));
      assert.deepEqual(await facts(order), initialFacts);
    },
  );

  await check(
    "provider delivery and physical staff handover are separate required proofs",
    async () => {
      await handover(order, "with_driver");
      assert.equal((await facts(order)).driver, "with_driver");
      await assert.rejects(() => handover(order, "delivered"), /delivery_unverified/);
      await record(p, providerResult(p, { providerStatus: "delivered" }));
      assert.equal((await facts(order)).driver, "with_driver");
      assert.equal((await facts(order)).status, "ready");
      await assert.rejects(() => record(p, providerResult(p)), /booking_terminal/);
      await handover(order, "delivered");
      const completed = await facts(order);
      assert.equal(completed.status, "fulfilled");
      assert.equal(completed.driver, "delivered");
      assert.equal(completed.payment, "paid");
      assert.equal(completed.receiptCount, 1);
      assert.deepEqual(completed.receipt, initialFacts.receipt);
    },
  );

  await switchProvider("uber_direct", true);
  await check(
    "an own-driver offer, including expired recovery, excludes external booking",
    async () => {
      const ownOrder = await readyOrder();
      const own = await proposed(ownOrder);
      await f.staff("mealdeck_ops_driver_offer", [
        f.tenantId,
        f.locationId,
        ownOrder.orderId,
        f.customer,
      ]);
      await assert.rejects(() => prepare(own), /booking_exists/);
      await db.query(
        "update mealdeck_private.driver_assignments set offered_until=now()-interval '1 second' where order_id=$1",
        [ownOrder.orderId],
      );
      await assert.rejects(() => prepare(own), /booking_exists/);
      assert.equal(await get(ownOrder), null);
    },
  );

  await check(
    "a quote that ages before claim stays saved and cannot unlock another delivery",
    async () => {
      const expiring = await proposed(await readyOrder());
      expiring.quote.expiresAt = new Date(Date.now() + 11_000).toISOString();
      await prepare(expiring);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await assert.rejects(() => claim(expiring), /quote_expired/);
      assert.equal((await get(expiring.order)).booking.state, "prepared");
      await assert.rejects(() => context(expiring.order), /booking_exists/);
    },
  );

  let held;
  await check(
    "a verified original identity survives cost uncertainty without authorizing handover",
    async () => {
      held = await proposed(await readyOrder());
      await prepare(held);
      await claim(held);
      const saved = await record(
        held,
        providerResult(held, {
          source: "create",
          outcome: "uncertain",
          providerStatus: "unknown",
          reason: "cost_changed",
        }),
      );
      assert.equal(saved.booking.state, "uncertain");
      assert.equal(saved.providerBookingId, "del_" + held.attempt);
      assert.equal(saved.booking.lastVerifiedAt, null);
      await assert.rejects(() => handover(held.order, "with_driver"), /handover_unverified/);
      assert.equal((await claim(held)).submit, false);
    },
  );

  await check(
    "JET uses the frozen estimate request ID for uncertain recovery and waits for confirmed pickup",
    async () => {
      const jet = await proposed(await readyOrder(), "just_eat_go");
      await prepare(jet);
      await claim(jet);
      await assert.rejects(
        () => record(jet, providerResult(jet, { source: "create" })),
        /result_invalid/,
      );
      await record(
        jet,
        providerResult(jet, {
          source: "create",
          outcome: "uncertain",
          providerStatus: "unknown",
          providerBookingId: null,
        }),
      );
      const waiting = await get(jet.order);
      assert.equal(waiting.quote.quoteId, jet.quote.quoteId);
      assert.equal(waiting.providerBookingId, null);
      await switchProvider("just_eat_go", false);
      await record(jet, providerResult(jet, { providerStatus: "created" }));
      await assert.rejects(() => handover(jet.order, "with_driver"), /handover_unverified/);
      await record(jet, providerResult(jet));
      await handover(jet.order, "with_driver");
      await record(jet, providerResult(jet, { providerStatus: "returning" }));
      await assert.rejects(() => handover(jet.order, "delivered"), /delivery_unverified/);
      assert.equal((await get(jet.order)).booking.state, "returning");
      assert.equal((await claim(jet)).submit, false);
    },
  );

  await check(
    "early terminal evidence and cancellations never fabricate handover or release ownership",
    async () => {
      for (const status of ["delivered", "cancelled", "returned", "failed"]) {
        const terminal = await proposed(await readyOrder());
        await prepare(terminal);
        await claim(terminal);
        await record(terminal, providerResult(terminal, { providerStatus: status }));
        await assert.rejects(() => handover(terminal.order, "with_driver"), /handover_unverified/);
        await assert.rejects(() => handover(terminal.order, "delivered"), /invalid_transition/);
        await assert.rejects(
          () =>
            f.staff("mealdeck_ops_driver_offer", [
              f.tenantId,
              f.locationId,
              terminal.order.orderId,
              f.customer,
            ]),
          /booking_exists/,
        );
        assert.equal((await claim(terminal)).submit, false);
        assert.equal((await facts(terminal.order)).status, "ready");
      }
    },
  );

  await check(
    "staff board reveals only safe references and keeps unresolved work ahead of closed history",
    async () => {
      // Make closed history newer: unresolved work must still be listed first.
      await db.query(
        "update mealdeck_private.courier_booking_intents set updated_at=now()+interval '1 minute' where attempt_id=$1",
        [p.attempt],
      );
      const result = await board();
      assert.equal(result.version, 1);
      assert.equal(result.tenantId, f.tenantId);
      assert.equal(result.locationId, f.locationId);
      assert.equal(result.limit, 100);
      assert.equal(result.hasMore, false);
      assert.equal(result.bookings.at(-1).attemptId, p.attempt);
      assert.ok(result.bookings.some((row) => row.attemptId === held.attempt));
      const output = JSON.stringify(result);
      for (const secret of [
        "Private Fixture Road",
        "+447700900987",
        "fixture-customer",
        "addressFingerprint",
        "request_sha256",
        "private_contact",
      ])
        assert.equal(output.includes(secret), false);
      for (const row of result.bookings)
        assert.deepEqual(
          Object.keys(row).sort(),
          [
            "attemptId",
            "orderId",
            "provider",
            "state",
            "providerStatus",
            "version",
            "amountPence",
            "currency",
            "createdAt",
            "updatedAt",
            "lastVerifiedAt",
            "reference",
            "providerBookingId",
            "orderNumber",
          ].sort(),
        );
    },
  );

  if (db.native) {
    const clients = [new pg.Client(db.config), new pg.Client(db.config)];
    try {
      await Promise.all(clients.map((client) => client.connect()));
      for (const client of clients) client.exec = (sql) => client.query(sql);
      const waitForOrderLock = async (client) => {
        for (let tries = 0; tries < 100; tries++) {
          const waiting = await scalar(
            "select exists(select 1 from pg_stat_activity where pid=$1 and wait_event_type='Lock')",
            [client.processID],
          );
          if (waiting) return;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.fail("The competing native transaction must wait on the ownership lock");
      };
      await check(
        "native order locks exclude own/external races in both directions and one claim wins",
        async () => {
          const externalFirst = await proposed(await readyOrder());
          await clients[0].query("begin");
          await prepare(externalFirst, f.owner, clients[0]);
          const ownAttempt = asActor(clients[1], f.owner, () =>
            scalar(
              "select public.mealdeck_ops_driver_offer($1,$2,$3,$4)",
              [f.tenantId, f.locationId, externalFirst.order.orderId, f.customer],
              clients[1],
            ),
          );
          const blockedOwn = assert.rejects(ownAttempt, /booking_exists/);
          await waitForOrderLock(clients[1]);
          await clients[0].query("commit");
          await blockedOwn;
          const claims = await Promise.all(
            clients.map((client) => claim(externalFirst, f.owner, client)),
          );
          assert.equal(claims.filter((value) => value.submit).length, 1);

          const ownFirst = await proposed(await readyOrder());
          await clients[0].query("begin");
          await asActor(clients[0], f.owner, () =>
            scalar(
              "select public.mealdeck_ops_driver_offer($1,$2,$3,$4)",
              [f.tenantId, f.locationId, ownFirst.order.orderId, f.customer],
              clients[0],
            ),
          );
          const blockedExternal = assert.rejects(
            prepare(ownFirst, f.owner, clients[1]),
            /booking_exists/,
          );
          await waitForOrderLock(clients[1]);
          await clients[0].query("commit");
          await blockedExternal;
          assert.equal(await get(ownFirst.order), null);
        },
      );
    } finally {
      await Promise.all(clients.map((client) => client.end()));
    }
  }

  // Manual courier operation is loaded ONLY in this isolated fixture.
  await db.exec(await operation("operations/20261213_manual_courier_claim_candidate.sql"));
  const manualActor = async (client, actor, run, aal = "aal2") => {
    await client.query("select set_config('request.jwt.claim.aal',$1,false)", [aal]);
    try { return await asActor(client,actor,run); }
    finally { await client.query("select set_config('request.jwt.claim.aal','',false)"); }
  };
  const manualRpc = (method,trailing,options={}) => {
    const {client=db,actor=f.owner,aal="aal2",location=f.locationId}=options;
    const args=[f.tenantId,location,...trailing];
    return manualActor(client,actor,()=>scalar(
      "select public.mealdeck_ops_manual_courier_"+method+"("+args.map((_,i)=>"$"+(i+1)).join(",")+")",args,client),aal);
  };
  const claimManual=(order,claim,provider="stuart",account="fixture-account",options)=>manualRpc("claim",[order.orderId,claim,provider,account],options);
  const readManual=(order,options)=>manualRpc("read",[order.orderId],options);
  const recordManual=(order,claim,version,action,ref=null,fee=null,options)=>manualRpc("record",[order.orderId,claim,version,action,ref,fee,true],options);
  const approveManual=(provider,cap=500)=>db.query(
    "insert into mealdeck_private.manual_courier_approvals(tenant_id,location_id,provider,account_ref,permission_reference,approved_until,max_fee_pence) values($1,$2,$3,'fixture-account','disposable approval',now()+interval '1 hour',$4) on conflict(tenant_id,location_id,provider,account_ref) do update set max_fee_pence=excluded.max_fee_pence,approved_until=excluded.approved_until",
    [f.tenantId,f.locationId,provider,cap]);
  const driverFixture=next();
  await db.query("insert into auth.users(id,email) values($1,'manual-fixture-driver@example.test')",[driverFixture]);
  await db.query("insert into mealdeck_private.driver_roster(user_id,tenant_id,location_id,display_name,on_shift) values($1,$2,$3,'Manual fixture driver',true)",[driverFixture,f.tenantId,f.locationId]);
  const offerManual=(order,client=db)=>manualActor(client,f.owner,()=>scalar(
    "select public.mealdeck_ops_driver_offer($1,$2,$3,$4)",[f.tenantId,f.locationId,order.orderId,driverFixture],client));
  await check("manual claims require independent approval, MFA, ready direct order and no public table access",async()=>{
    assert.deepEqual((await canonicalDefinitions()).rows,before);
    for(const role of ["anon","authenticated","service_role"])
      for(const table of ["manual_courier_claims","manual_courier_approvals","manual_courier_events"])
        for(const permission of ["SELECT","INSERT","UPDATE","DELETE"])
          assert.equal(await scalar("select has_table_privilege($1,$2,$3)",[role,"mealdeck_private."+table,permission]),false);
    const order=await readyOrder();
    await db.query("insert into auth.mfa_factors values($1,$2,'verified') on conflict(id) do nothing",[next(),f.owner]);
    await assert.rejects(()=>claimManual(order,next(),"stuart","fixture-account",{aal:"aal1"}),/mfa_required/);
    await assert.rejects(()=>claimManual(order,next(),"stuart","fixture-account",{actor:f.customer}),/forbidden/);
    await assert.rejects(()=>claimManual(order,next(),"stuart","fixture-account",{location:next()}),/forbidden/);
    await assert.rejects(()=>claimManual(order,next()),/disabled/);
    for(const provider of ["uber_direct","just_eat_go","deliveroo_express","stuart","third_party"]) await approveManual(provider);
    const report=await manualRpc("board",[]);
    assert.equal(report.tenantId,f.tenantId); assert.equal(report.locationId,f.locationId);
    assert.equal(report.accounts.length,5); assert.deepEqual(report.claims,[]);
    await assert.rejects(()=>manualRpc("board",[],{actor:f.customer}),/forbidden/);
    await assert.rejects(()=>manualRpc("board",[],{aal:"aal1"}),/mfa_required/);
    const unsealed=await readyOrder(null,false);
    await assert.rejects(()=>claimManual(unsealed,next()),/not_ready/);
    assert.equal(await readManual(order),null);
  });
  await check("each manual provider preserves original ownership and staff evidence, with explicit atomic handover",async()=>{
    for(const provider of ["uber_direct","just_eat_go","deliveroo_express","stuart","third_party"]){
      const order=await readyOrder(), external=await proposed(order), claim=next();
      const created=await claimManual(order,claim,provider);
      assert.equal(created.created,true);
      assert.equal(created.provider,provider);
      assert.equal((await claimManual(order,next(),"stuart")).created,false);
      assert.equal((await readManual(order)).claimId,claim);
      const boardClaim=(await manualRpc("board",[])).claims.find(row=>row.orderId===order.orderId);
      assert.equal(boardClaim.claimId,claim); assert.equal(boardClaim.created,false);
      await assert.rejects(()=>prepare(external),/booking_exists/);
      await assert.rejects(()=>offerManual(order),/booking_exists/);
      const transition=async()=>{
        // The fixture card read uses its own asActor session. Finish it first;
        // nesting it inside manualActor would clear auth.uid() before mutation.
        const version=(await f.card(order.orderId)).driverVersion;
        return manualActor(db,f.owner,()=>scalar(
          "select public.mealdeck_ops_kds_transition_local_driver($1,$2,$3,$4,$5)",
          [f.tenantId,f.locationId,order.orderId,version,"with_driver"]));
      };
      await assert.rejects(transition,/handover_unverified/);
      const unknown=await recordManual(order,claim,1,"uncertain");
      assert.equal(unknown.version,2);
      assert.equal((await recordManual(order,claim,1,"uncertain")).version,2);
      const bookingRef=(provider==="uber_direct"?"del_":"booking_")+next().replaceAll("-","");
      const booked=await recordManual(order,claim,2,"confirm_booking",bookingRef,450);
      assert.equal(booked.state,"staff_recorded");
      await assert.rejects(transition,/handover_unverified/);
      await assert.rejects(()=>recordManual(order,claim,booked.version,"delivered","proof-first"),/transition_invalid/);
      const handed=await recordManual(order,claim,booked.version,"handover","pickup-check");
      assert.equal(handed.state,"handover_recorded");
      assert.equal((await facts(order)).driver,"with_driver");
      assert.equal((await recordManual(order,claim,booked.version,"handover","pickup-check")).version,handed.version);
      const done=await recordManual(order,claim,handed.version,"delivered","delivery-proof");
      assert.equal(done.state,"delivered_recorded");
      assert.equal((await facts(order)).driver,"delivered");
      assert.equal((await facts(order)).payment,"paid");
      assert.equal(await get(order),null);
    }
  });
  await check("manager fee exception needs current reviewed cap and preserves original customer payment",async()=>{
    const order=await readyOrder(),claim=next();
    await claimManual(order,claim);
    const booked=await recordManual(order,claim,1,"confirm_booking","expensive-fixture",600);
    assert.equal(booked.feeReviewRequired,true);
    await assert.rejects(()=>recordManual(order,claim,booked.version,"handover","pickup-proof"),/fee_review_required/);
    await assert.rejects(()=>recordManual(order,claim,booked.version,"approve_fee","review-ref"),/fee_review_required/);
    await approveManual("stuart",650);
    const reviewed=await recordManual(order,claim,booked.version,"approve_fee","review-ref");
    assert.equal(reviewed.feeReviewRequired,false);
    const handed=await recordManual(order,claim,reviewed.version,"handover","pickup-proof");
    assert.equal(handed.state,"handover_recorded");
    assert.equal((await facts(order)).payment,"paid");
  });
  if(db.native){
    const clients=[new pg.Client(db.config),new pg.Client(db.config)];
    try{
      await Promise.all(clients.map(c=>c.connect()));
      for(const client of clients) client.exec=sql=>client.query(sql);
      const [first,second]=clients;
      const race=async(winner,loser,expectLoser)=>{
        await first.query("begin");
        try{
          await winner(first);
          const outcome=expectLoser(loser(second));
          for(let tries=0;tries<100;tries++){
            if(await scalar("select exists(select 1 from pg_stat_activity where pid=$1 and wait_event_type='Lock')",[second.processID])){
              await first.query("commit");await outcome;return;
            }
            await new Promise(resolve=>setTimeout(resolve,20));
          }
          assert.fail("expected contender to wait on shared order lock");
        } finally {await first.query("rollback");}
      };
      await check("native manual, API and own-driver claims serialize on one order",async()=>{
        for(const lane of ["api","own","manual"]){
          const order=await readyOrder(),external=await proposed(order),claim=next();
          const manual=client=>claimManual(order,claim,"stuart","fixture-account",{client});
          const other=client=>lane==="api"?prepare(external,f.owner,client):lane==="own"?offerManual(order,client):claimManual(order,next(),"deliveroo_express","fixture-account",{client});
          await race(manual,other,p=>lane==="manual"?p.then(x=>{assert.equal(x.created,false);assert.equal(x.claimId,claim);}):assert.rejects(p,/booking_exists/));
          assert.equal((await readManual(order)).claimId,claim);
        }
      });
    }finally{await Promise.all(clients.map(c=>c.end()));}
  }

  console.log(
    `Verified ${passed} external courier behavior groups${db.native ? " including native races" : " with PGlite"}.`,
  );
} finally {
  await db.close();
}
