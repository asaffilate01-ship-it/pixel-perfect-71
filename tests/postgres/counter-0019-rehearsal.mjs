import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createDatabase, asActor } from "./harness.mjs";
import { setupStaffCashOrdersFixture } from "./staff-cash-orders-fixture.mjs";
import { buildStaffCashOrdersSql } from "../../deploy/mealdeck/staff-cash-orders.mjs";
import { buildReceiptArchiveSql } from "../../deploy/mealdeck/receipt-archive.mjs";
import pg from "pg";
const db = await createDatabase(true);
const read = (path) => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const journal = JSON.parse(read("drizzle/migrations/meta/_journal.json")).entries;
const names = [
  "0016_counter_sessions",
  "0017_service_brief",
  "0018_verify_counter_and_service_brief",
  "0019_counter_payments",
  "0020_counter_direct_cash",
];
const sql = names.map((name, i) => {
  const row = journal.filter((x) => x.idx === 16 + i);
  assert.equal(row.length, 1);
  assert.equal(row[0].tag, name);
  assert.ok(row[0].when > journal[15 + i].when);
  const source = read("drizzle/migrations/" + name + ".sql");
  console.log(name, createHash("sha256").update(source).digest("hex"));
  return source;
});
const [sessions, brief, verify, migration, fix] = sql;
let n = 0;
function pass(desc) {
  console.log("PASS", ++n, desc);
}
async function atomic(...statements) {
  await db.exec("begin;set local lock_timeout='3s'");
  try {
    for (const s of statements) await db.exec(s);
    await db.exec("commit");
  } catch (e) {
    await db.exec("rollback");
    throw e;
  }
}
try {
  console.log((await db.query("select version()")).rows[0].version);
  const f = await setupStaffCashOrdersFixture(db);
  const { tenantId: t, locationId: l, owner, customer, scalar, next } = f;
  await db.exec(buildReceiptArchiveSql());
  await db.exec(buildStaffCashOrdersSql());
  await db.exec(`create function auth.jwt() returns jsonb language sql as $$select jsonb_build_object('aal',current_setting('test.aal'))$$;
 create function auth.role() returns text language sql as $$select current_setting('request.jwt.claim.role',true)$$;
 set test.aal='aal2';`);
  await db.exec(
    read("deploy/mealdeck/operations/20261223_trading.sql").replaceAll(
      "a0ba64ac-e268-44d3-8345-fce8d24999b6",
      l,
    ),
  );
  const historical = await f.ordinary();
  await f.accept(historical.orderId);
  const snapshot = () =>
    scalar(
      `select jsonb_build_array(
 (select to_jsonb(o) from public.orders o where id=$1),
 (select to_jsonb(p) from mealdeck_private.stripe_orders p where order_id=$1),
 (select to_jsonb(j) from mealdeck_private.receipt_jobs j where order_id=$1),
 (select to_jsonb(n) from mealdeck_private.order_numbers n where order_id=$1))`,
      [historical.orderId],
    );
  const before = await snapshot();
  assert.ok(before.every(Boolean));
  await assert.rejects(atomic(migration), /counter_devices/);
  await assert.rejects(atomic(sessions, verify), /missing function/);
  await assert.rejects(
    atomic(
      sessions,
      brief,
      verify,
      "alter table mealdeck_private.payment_orders rename to absent_shared",
      migration,
    ),
    /payment_orders/,
  );
  assert.equal(await scalar("select to_regclass('mealdeck_private.counter_devices')"), null);
  pass("missing 0016, omitted 0017 with 0018, missing shared tender table each abort transaction");
  await atomic(sessions, brief, verify);
  const preflight = read("tests/postgres/counter-0019-preflight.sql");
  await db.exec(preflight);
  await assert.rejects(
    atomic(
      "alter function mealdeck_private.cash_authorize_locked(uuid,uuid,uuid) rename to missing_cash",
      preflight,
    ),
    /dependency function/,
  );
  await assert.rejects(
    atomic(
      "insert into mealdeck_private.counter_links values(sha256('synthetic'::bytea),gen_random_uuid(),gen_random_uuid(),null,gen_random_uuid(),'phone','synthetic-basket',now()+interval '1 minute')",
      preflight,
    ),
    /drain legacy links/,
  );
  const prior = () =>
    scalar(
      "select has_function_privilege('service_role','public.md_counter_link(uuid,uuid,uuid,text,jsonb)','execute')",
    );
  assert.equal(await prior(), true);
  const chunks = migration.split("--> statement-breakpoint");
  assert.equal(chunks.length, 4);
  for (let i = 1; i <= chunks.length; i++) {
    await assert.rejects(atomic(...chunks.slice(0, i), "select 1/0"), /division by zero/);
    assert.equal(
      await scalar(`select to_regclass('mealdeck_private.counter_sales') is null and to_regclass('mealdeck_private.counter_quotes') is null
    and to_regprocedure('public.md_counter_transfer(uuid,uuid,uuid,text,jsonb)') is null
    and to_regprocedure('public.md_counter_payment(uuid,uuid,uuid,uuid,text,jsonb)') is null
    and not exists(select from pg_trigger where tgname in ('counter_cash','counter_close','counter_stripe','counter_shared'))`),
      true,
    );
    assert.equal(await prior(), true);
    assert.deepEqual(await snapshot(), before);
  }
  pass(
    "0016 to 0018 committed. Four injected interruptions including after last trigger restored ACL and historical evidence",
  );
  // The release applies both pending migrations together. Abort after all
  // verifiers to prove the entire pair rolls back, including the legacy ACL.
  await assert.rejects(
    atomic(preflight, ...chunks, fix, read("tests/postgres/counter-0019-check.sql"), "select 1/0"),
    /division by zero/,
  );
  assert.equal(await prior(), true);
  assert.equal(
    await scalar(`select to_regclass('mealdeck_private.counter_sales') is null
      and to_regclass('mealdeck_private.counter_quotes') is null
      and to_regprocedure('public.md_counter_direct_cash(uuid,uuid,uuid,uuid,text,jsonb)') is null`),
    true,
  );
  assert.deepEqual(await snapshot(), before);
  pass("combined 0019 and 0020 fail atomically after final verification");
  await atomic(preflight, ...chunks, read("tests/postgres/counter-0019-check.sql"));
  assert.equal(await prior(), false);
  await assert.rejects(atomic(migration), /already exists/);
  assert.deepEqual(await snapshot(), before);
  assert.equal(await scalar("select count(*)::int from mealdeck_private.counter_quotes"), 0);
  pass(
    "0019 commits once. Blind rerun errors. No backfill and historical order, payment, receipt and number unchanged",
  );
  const check = () => db.exec(read("tests/postgres/counter-0019-check.sql"));
  await check();
  await assert.rejects(
    atomic(
      "alter table mealdeck_private.cash_orders disable trigger counter_cash",
      read("tests/postgres/counter-0019-check.sql"),
    ),
    /trigger/,
  );
  await assert.rejects(
    atomic(
      "grant execute on function public.md_counter_link(uuid,uuid,uuid,text,jsonb) to service_role",
      read("tests/postgres/counter-0019-check.sql"),
    ),
    /permission/,
  );
  await check();
  pass(
    "owner, row security, function paths, service-only RPCs and four live trigger targets. Drift detected in rollback-only checks",
  );
  const manager = (data) =>
    asActor(db, owner, () => scalar("select public.md_counter_manage($1,$2,$3)", [t, l, data]));
  const briefRead = () =>
    asActor(db, owner, () => scalar("select public.md_service_brief($1,$2)", [t, l]));
  const report = await briefRead();
  assert.equal(report.location, l);
  const shift = (await manager({ action: "open", amount: 1000 })).current;
  assert.equal(shift.expected, 1000);
  pass("service brief and shift open via MFA fixture and scope-mapped trading controls");
  const transfer = (data, actor = null) =>
    f.service(() =>
      scalar("select public.md_counter_transfer($1,$2,$3,null,$4)", [t, l, actor, data]),
    );
  const rpc = (data, staff = null, member = null, direct = false) =>
    f.service(() =>
      scalar(
        "select public." +
          (direct ? "md_counter_direct_cash" : "md_counter_payment") +
          "($1,$2,$3,$4,null,$5)",
        [t, l, staff, member, data],
      ),
    );
  const draftId = next(),
    claimKey = next();
  const issue = { action: "issue", destination: "phone", basket: '{"picks":[]}', draftId };
  const { token } = await transfer(issue, owner);
  await transfer({ action: "claim", token, claimKey, destination: "phone" });
  const q = await f.quote(),
    quoteId = q.quoteId;
  const attempt = await rpc({ action: "attach", claimKey, quoteId }, null, customer);
  const recover = () => rpc({ action: "recover", claimKey, quoteId, ...attempt }, null, customer);
  const order = await f.prepare(quoteId, attempt);
  assert.deepEqual(await recover(), { state: "retry", orderId: order.orderId });
  assert.equal((await f.prepare(quoteId, attempt)).orderId, order.orderId);
  await f.bind(order.orderId);
  assert.equal(
    await scalar("select count(*)::int from public.kds_tickets where order_id=$1", [order.orderId]),
    0,
  );
  await db.exec(
    "update mealdeck_private.counter_sales set claimed=now()-interval '2 hours',reserved=now()-interval '1 hour' where destination='phone'",
  );
  await assert.rejects(transfer(issue, owner), /counter_in_progress/);
  await f.reconcile(order);
  await f.reconcile(order);
  assert.deepEqual(await recover(), { state: "receipt", orderId: order.orderId });
  const count = async (id) =>
    scalar(
      `select jsonb_build_array((select count(*) from mealdeck_private.order_numbers where order_id=$1),
 (select count(*) from public.kds_tickets where order_id=$1),(select count(*) from mealdeck_private.receipt_jobs where order_id=$1))`,
      [id],
    );
  assert.deepEqual(await count(order.orderId), [1, 1, 0]);
  await f.accept(order.orderId);
  await f.accept(order.orderId);
  assert.deepEqual(await count(order.orderId), [1, 1, 1]);
  pass(
    "lost phone preparation, aged reservation, repeated reconciliation, one paid number and ticket, only explicit acceptance creates original",
  );
  const cash = await f.cashQuote(),
    till = next();
  const attach = { action: "attach", quoteId: cash.quoteId, draftId: till };
  const ca = await rpc(attach, owner);
  const reserve = { action: "reserve", quoteId: cash.quoteId, ...ca };
  await rpc(reserve, owner);
  await assert.rejects(rpc(reserve, owner), /counter_in_progress/);
  assert.equal((await f.cashStatus(cash, ca.attemptId)).order, null);
  const sale = await f.cashConfirm(cash, ca.attemptId);
  const co = sale.order.orderId;
  const paid = await scalar(
    "select amount_pence from mealdeck_private.cash_orders where order_id=$1",
    [co],
  );
  assert.equal(Number(paid), cash.totalPence);
  for (const fn of [f.cashStatus, f.cashConfirm, f.cashCancel])
    assert.equal((await fn(cash, ca.attemptId)).order.orderId, co);
  assert.equal(
    await scalar(
      "select count(*)::int from public.mealdeck_ops_audit_log where action='cash.received' and entity_id=$1",
      [co],
    ),
    1,
  );
  const move = {
    action: "move",
    shift: shift.id,
    id: next(),
    kind: "out",
    amount: 100,
    reason: "Synthetic float bag",
  };
  const now = (await manager(move)).current;
  assert.deepEqual([now.sales, now.expected], [1, 900 + Number(paid)]);
  const close = {
    action: "close",
    shift: shift.id,
    sales: 1,
    expected: now.expected,
    amount: now.expected - 10,
  };
  await assert.rejects(manager({ ...close, expected: 1000 }), /Totals changed/);
  assert.equal((await manager(close)).history[0].variance, -10);
  await assert.rejects(manager(close), /Shift changed/);
  assert.equal((await manager({ action: "open", amount: 1000 })).current.sales, 0);
  pass(
    "one attested tender " +
      paid +
      "p, one audit. Opening 1000p less 100p movement. Expected " +
      now.expected +
      "p, counted " +
      close.amount +
      "p, variance -10p. Stale close denied, no carry-over",
  );
  await f.accept(co);
  const job = await scalar("select id from mealdeck_private.receipt_jobs where order_id=$1", [co]);
  const print = (op, ...args) => f.staff("mealdeck_printer_" + op, [t, l, job, ...args]);
  const printAttempt = next();
  const claim = await print("claim_job", printAttempt);
  assert.equal((await print("claim_job", printAttempt)).claimToken, claim.claimToken);
  await print("begin_send", claim.claimToken);
  await print("send_result", claim.claimToken, "held");
  await assert.rejects(print("claim_job", next()), /job_claimed/);
  await assert.rejects(print("reprint", "Inspection pending", next()), /inspection_required/);
  const ledger = () =>
    scalar(`select jsonb_build_array(
   (select jsonb_agg(to_jsonb(s)-'direct_cash' order by id) from mealdeck_private.counter_sales s),
   (select jsonb_agg(to_jsonb(q) order by quote_id) from mealdeck_private.counter_quotes q),
   (select jsonb_agg(to_jsonb(c) order by order_id) from mealdeck_private.cash_orders c),
   (select jsonb_agg(to_jsonb(j) order by id) from mealdeck_private.receipt_jobs j))`);
  const previous = await ledger();
  await assert.rejects(atomic(fix, "select 1/0"), /division by zero/);
  assert.deepEqual(await ledger(), previous);
  await atomic(fix, read("tests/postgres/counter-0019-check.sql"));
  assert.deepEqual(await ledger(), previous);
  assert.equal((await f.cashStatus(cash, ca.attemptId)).order.orderId, co);
  assert.deepEqual(await recover(), { state: "receipt", orderId: order.orderId });
  await assert.rejects(transfer(issue, owner), /counter_in_progress/);
  const sig = "public.md_counter_direct_cash(uuid,uuid,uuid,uuid,text,jsonb)";
  for (const role of ["service_role", "anon", "authenticated"]) {
    assert.equal(
      await scalar("select has_function_privilege($1,$2,'execute')", [role, sig]),
      role === "service_role",
    );
  }
  pass(
    "failed then successful forward correction preserved existing bindings, cash facts, held job and both recovery paths",
  );
  await assert.rejects(print("claim_job", next()), /job_claimed/);
  await print("confirm_paper", "not_printed", "Synthetic inspection found no receipt");
  const copyKey = next();
  const copy = await print("reprint", "Explicit replacement after inspection", copyKey);
  assert.equal(copy.copyNumber, 2);
  assert.equal(copy.receipt.reprintOf, job);
  assert.equal(
    (await print("reprint", "Explicit replacement after inspection", copyKey)).jobId,
    copy.jobId,
  );
  assert.deepEqual(await count(co), [1, 1, 2]);
  pass(
    "held send survived correction. Automatic claim and premature copy denied. Explicit inspected copy 2 was idempotent",
  );
  await f.ageQuotes();
  const other = await f.cashQuote(),
    otherAttach = { ...attach, quoteId: other.quoteId };
  await assert.rejects(rpc(otherAttach, owner, null, true), /counter_in_progress/);
  await assert.rejects(rpc({ ...otherAttach, draftId }, owner, null, true), /counter_in_progress/);
  await assert.rejects(rpc(otherAttach, customer, null, true), /forbidden/);
  const openDraft = next();
  const direct = { ...otherAttach, draftId: openDraft };
  const d = await rpc(direct, owner, null, true);
  const lock = { action: "reserve", quoteId: other.quoteId, ...d };
  const one = new pg.Client(db.config),
    two = new pg.Client(db.config);
  await one.connect();
  await two.connect();
  try {
    await one.query("begin;set local role service_role");
    await two.query("set role service_role");
    const run = (c, fn) =>
      c.query("select public." + fn + "($1,$2,$3,null,null,$4) as value", [t, l, owner, lock]);
    assert.equal((await run(one, "md_counter_direct_cash")).rows[0].value.reserved, true);
    const loser = assert.rejects(run(two, "md_counter_payment"), /counter_in_progress/);
    let waiting = false;
    for (let i = 0; i < 100 && !waiting; i++) {
      waiting = await scalar("select $1=any(pg_blocking_pids($2))", [one.processID, two.processID]);
      if (!waiting) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(waiting, true);
    await one.query("commit");
    await loser;
  } finally {
    await one.end();
    await two.end();
  }
  assert.equal((await f.cashStatus(other, d.attemptId)).order, null);
  await assert.rejects(rpc(direct, owner, null, true), /counter_in_progress/);
  await assert.rejects(rpc(direct, owner), /counter_in_progress/);
  assert.equal((await f.cashCancel(other, d.attemptId)).cancelled, true);
  await assert.rejects(f.cashConfirm(other, d.attemptId), /attempt_closed/);
  assert.equal(
    await scalar("select count(*)::int from mealdeck_private.counter_quotes where quote_id=$1", [
      other.quoteId,
    ]),
    1,
  );
  pass(
    "existing phone and cash drafts rejected in direct mode, live cross-mode database lock wait, one winner, unused close retains binding and blocks late cash",
  );
  const fresh = await f.cashQuote();
  const newAttempt = await rpc({ ...direct, quoteId: fresh.quoteId }, owner, null, true);
  await rpc({ action: "reserve", quoteId: fresh.quoteId, ...newAttempt }, owner, null, true);
  const legit = await f.cashConfirm(fresh, newAttempt.attemptId);
  assert.equal(
    (await f.cashConfirm(fresh, newAttempt.attemptId)).order.orderId,
    legit.order.orderId,
  );
  assert.equal(await scalar("select count(*)::int from mealdeck_private.cash_orders"), 2);
  pass("reviewed fresh total after explicit unused close allows exactly one direct walk-in tender");
  const member = await f.ordinary(),
    guest = await f.ordinary({ guest: true, fulfilment: "curbside" });
  for (const sale of [member, guest]) {
    await f.reconcileOrdinary(sale);
    await f.accept(sale.orderId);
    assert.deepEqual(await count(sale.orderId), [1, 1, 1]);
    assert.equal(
      await scalar("select count(*)::int from mealdeck_private.counter_sales where order_id=$1", [
        sale.orderId,
      ]),
      0,
    );
  }
  await f.ageQuotes();
  const group = await f.group();
  assert.ok(group.room.roomId);
  await check();
  assert.deepEqual(await snapshot(), before);
  assert.equal(await scalar("select count(*)::int from mealdeck_private.counter_quotes"), 4);
  assert.equal(
    await scalar(
      "select count(*)::int from mealdeck_private.counter_sales where order_id is not null",
    ),
    3,
  );
  pass(
    "ordinary member pickup, guest kerbside, separate group creation and immutable historical receipt after 0019 and repair",
  );
  // Rollback-only admission exercise. Use the repository function bodies at a
  // fixed London instant and synthetic scope, independent of hosted fingerprints.
  await db.exec("begin");
  try {
    const scope = (s) =>
      s
        .replaceAll("a0ba64ac-e268-44d3-8345-fce8d24999b6", l)
        .replaceAll("94f97f02-70ec-445a-87a4-b51c0956d193", t);
    const timed = (s) =>
      scope(s)
        .replaceAll("clock_timestamp()", "timestamptz '2026-12-23 23:10Z'")
        .replaceAll("now()", "timestamptz '2026-12-23 23:10Z'");
    const schedule = read("deploy/mealdeck/operations/20261223_scheduled_release.sql");
    await db.exec(
      scope(schedule.slice(schedule.lastIndexOf("do $patch$"), schedule.lastIndexOf("commit;"))),
    );
    const night = read("drizzle/migrations/0014_overnight_collection.sql");
    const christmas = read("drizzle/migrations/0015_christmas_day_reservation_safeguard.sql");
    await db.exec(christmas.slice(christmas.indexOf("CREATE OR REPLACE FUNCTION")));
    assert.equal(
      await scalar("select mealdeck_private.collection_day('2026-12-24 23:01Z')::text"),
      "2026-12-26",
    );
    await db.exec(
      night.slice(
        night.indexOf("do $patch$"),
        night.indexOf("create function public.md_overnight"),
      ),
    );
    await db.exec(timed(night.slice(night.indexOf("create function public.md_overnight"))));
    await db.exec(
      timed(
        await scalar(
          "select pg_get_functiondef('public.md_reserve(uuid,uuid,uuid,timestamptz,int)'::regprocedure)",
        ),
      ),
    );
    const state = (s) =>
      asActor(db, owner, () =>
        scalar("select public.mealdeck_ops_update_checkout_availability($1,$2,$3,null)", [t, l, s]),
      );
    const nightCall = (action, input = {}, due = null) =>
      f.service(() => scalar("select public.md_overnight($1,$2,$3)", [action, input, due]));
    await state("paused");
    assert.equal((await nightCall("status")).available, false);
    await state("closed");
    assert.equal((await nightCall("status")).available, true);
    const trade = (obj) =>
      asActor(db, owner, () => scalar("select public.md_trade($1,$2,$3)", [t, l, obj]));
    const control = { channel: "collection", reason: "Synthetic hold", minutes: 10 };
    const hold = await trade({ ...control, action: "pause" });
    assert.equal((await nightCall("status")).available, false);
    await trade({ ...control, action: "release", previous: hold.holds.collection });
    const input = {
      p_customer: customer,
      p_fulfilment: "pickup",
      p_selection: [f.line],
      p_packing: f.pack([f.line]),
      p_request_hash: "d".repeat(64),
    };
    const due = "2026-12-24T17:45:00Z";
    assert.equal((await nightCall("status")).available, true);
    // Each denied call gets its own savepoint inside the rollback fixture.
    async function denied(action, pattern) {
      await db.exec("savepoint rejected");
      await assert.rejects(action, pattern);
      await db.exec("rollback to savepoint rejected");
    }
    const raw = (obj, due) => scalar("select public.md_overnight('quote',$1,$2)", [obj, due]);
    await asActor(
      db,
      null,
      async () => {
        await denied(() => raw(input, null), /invalid advance booking/);
        await denied(() => raw({ ...input, p_fulfilment: "delivery" }, due), /invalid method/);
      },
      "service_role",
    );
    await f.ageQuotes();
    const nq = await nightCall("quote", input, due);
    const pay = {
      p_customer: customer,
      p_quote: nq.quoteId,
      p_attempt: next(),
      p_stripe_account: "acct_Fixture",
      p_livemode: false,
    };
    const reserved = await nightCall("pay", pay, due);
    assert.equal((await nightCall("pay", pay, due)).orderId, reserved.orderId);
    assert.equal(
      await scalar("select count(*)::int from public.md_trade_slots where order_id=$1 and due=$2", [
        reserved.orderId,
        due,
      ]),
      1,
    );
    assert.deepEqual(await count(reserved.orderId), [0, 0, 0]);
    pass(
      "fixed-clock overnight SQL. Pause and collection hold denied, Closed allowed next-day pickup only in this case, ASAP and delivery denied. Repeated preparation produced one slot and no kitchen release. Christmas skipped",
    );
  } finally {
    await db.exec("rollback");
  }
  console.log(
    "PASS native rehearsal completed. Retained 4 quote bindings for 3 sales including a closed quote.",
  );
} finally {
  await db.close();
}
