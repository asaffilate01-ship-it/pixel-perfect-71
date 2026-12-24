import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { createDatabase, asActor } from "./harness.mjs";
import { setupStaffCashOrdersFixture } from "./staff-cash-orders-fixture.mjs";
import { buildStaffCashOrdersSql } from "../../deploy/mealdeck/staff-cash-orders.mjs";
import { guestTokenHash } from "./guest-checkout-fixture.mjs";

const db = await createDatabase(false, { uuid_ossp });
try {
  const f = await setupStaffCashOrdersFixture(db);
  await db.exec(buildStaffCashOrdersSql());
  for (const name of ["0016_counter_sessions", "0019_counter_payments"]) {
    await db.exec(
      readFileSync(new URL("../../drizzle/migrations/" + name + ".sql", import.meta.url), "utf8"),
    );
  }
  const { tenantId: t, locationId: l, owner, customer, scalar, next } = f;
  const transfer = (data, actor = null, key = null) =>
    f.service(() =>
      scalar("select public.md_counter_transfer($1,$2,$3,$4,$5)", [t, l, actor, key, data]),
    );
  const payment = (data, staff = null, member = null, guest = null, loc = l) =>
    f.service(() =>
      scalar("select public.md_counter_payment($1,$2,$3,$4,$5,$6)", [
        t,
        loc,
        staff,
        member,
        guest,
        data,
      ]),
    );
  const key = next();
  await db.query(
    "insert into mealdeck_private.counter_devices(tenant,location,label,actor,key_hash) values($1,$2,'Fixture',$3,sha256(convert_to($4,'UTF8')))",
    [t, l, owner, key],
  );
  const issue = (draftId, destination = "phone", staff = false) =>
    transfer(
      { action: "issue", basket: '{"picks":[]}', draftId, destination },
      staff ? owner : null,
      staff ? null : key,
    );
  const claim = (token, claimKey, cash = false) =>
    transfer(
      { action: "claim", token, claimKey, destination: cash ? "cash" : "phone" },
      cash ? owner : null,
    );
  for (const role of ["anon", "authenticated"]) {
    await assert.rejects(
      () =>
        asActor(
          db,
          owner,
          () => db.query("select public.md_counter_payment(null,null,null,null,null,null)"),
          role,
        ),
      /permission denied/,
    );
  }
  await assert.rejects(
    () => f.service(() => db.query("select public.md_counter_link(null,null,null,null,null)")),
    /permission denied/,
  );
  const draft = next(),
    phone = next();
  const first = await issue(draft, "cash"),
    second = await issue(draft);
  await assert.rejects(() => claim(first.token, next(), true));
  await assert.rejects(() => claim(second.token, next(), true));
  assert.deepEqual(await claim(second.token, phone), await claim(second.token, phone));
  await assert.rejects(() => claim(second.token, next()));
  await assert.rejects(() => issue(draft, "cash"), /counter_in_progress/);
  console.log(
    "PASS issue retry invalidates prior QR, one recipient recovers, wrong channel and browser roles denied",
  );
  const attach = (quote, claimKey) => ({ action: "attach", claimKey, quoteId: quote.quoteId });
  const lines = [{ ...f.line, quantity: 3 }];
  const packing = {
    version: 1,
    separateBags: true,
    cutleryRequested: true,
    bags: [1, 2].map((number) => ({
      number,
      allocations: [{ lineId: f.line.lineId, quantity: number }],
    })),
  };
  const old = await f.quote({ lines, packing }),
    q = await f.quote();
  const a = await payment(attach(old, phone), null, customer);
  await assert.rejects(() => payment(attach(q, phone), null, f.otherCustomer));
  await assert.rejects(() => payment(attach(q, phone), null, customer, null, next()));
  await assert.rejects(() => f.group({ quote: old, lines, packing }), /counter_wrong_tender/);
  const attempt = await payment(attach(q, phone), null, customer);
  assert.equal(
    (
      await payment(
        { action: "recover", claimKey: phone, quoteId: old.quoteId, ...a },
        null,
        customer,
      )
    ).state,
    "review",
  );
  const recover = () =>
    payment({ action: "recover", claimKey: phone, quoteId: q.quoteId, ...attempt }, null, customer);
  assert.equal((await recover()).state, "retry");
  await assert.rejects(() => f.prepare(old.quoteId, a), /counter_in_progress/);
  await assert.rejects(
    () => f.prepare(q.quoteId, { attemptId: next() }),
    /counter_attempt_conflict/,
  );
  assert.equal(await scalar("select count(*)::int from public.orders"), 0);
  const prepared = await f.prepare(q.quoteId, attempt);
  assert.equal((await f.prepare(q.quoteId, attempt)).orderId, prepared.orderId);
  assert.deepEqual(await recover(), { state: "retry", orderId: prepared.orderId });
  const other = await f.quote();
  await assert.rejects(() => payment(attach(other, phone), null, customer), /counter_in_progress/);
  const counts = () =>
    scalar(`select jsonb_build_array(
  (select count(*) from public.orders),(select count(*) from mealdeck_private.cash_orders),
  (select count(*) from mealdeck_private.order_numbers),(select count(*) from public.kds_tickets),
  (select count(*) from mealdeck_private.receipt_jobs),(select count(*) from public.mealdeck_ops_audit_log where action='cash.received'))`);
  assert.deepEqual(await counts(), [1, 0, 0, 0, 0, 0]);
  await f.bind(prepared.orderId);
  assert.deepEqual(await counts(), [1, 0, 0, 0, 0, 0]);
  await f.reconcile(prepared);
  await f.reconcile(prepared);
  await f.reconcile(prepared, { event: "evt_second" });
  await assert.rejects(() => f.reconcile(prepared, { hash: "c".repeat(64) }));
  assert.deepEqual(await counts(), [1, 0, 1, 1, 0, 0]);
  assert.deepEqual(await recover(), { state: "receipt", orderId: prepared.orderId });
  await f.accept(prepared.orderId);
  await f.accept(prepared.orderId);
  await f.reconcile(prepared);
  assert.deepEqual(await counts(), [1, 0, 1, 1, 1, 0]);
  console.log(
    "PASS stale quotes roll back, interrupted preparation recovers, duplicated and conflicting callbacks, single KDS ticket and acceptance receipt",
  );
  await f.ageQuotes();
  const sms = next(),
    token = await issue(sms, "phone", true),
    guest = guestTokenHash(next()),
    gkey = next();
  await claim(token.token, gkey);
  const cash = await f.cashQuote();
  await assert.rejects(() =>
    payment({ action: "attach", quoteId: cash.quoteId, draftId: sms }, owner),
  );
  await f.guest.session(guest);
  const g = await f.guest.quote(guest);
  const ga = await payment(attach(g, gkey), null, null, guest);
  const gp = await f.guest.prepare(guest, g.quoteId, ga);
  const grecovery = { action: "recover", claimKey: gkey, quoteId: g.quoteId, ...ga };
  await assert.rejects(() => payment(grecovery, null, null, guestTokenHash(next())));
  await db.query(
    "update mealdeck_private.stripe_orders set expires_at=now()-interval '1 second' where order_id=$1",
    [gp.orderId],
  );
  assert.equal((await payment(grecovery, null, null, guest)).state, "receipt");
  const replacement = await f.guest.quote(guest);
  await assert.rejects(() => payment(attach(replacement, gkey), null, null, guest));
  console.log(
    "PASS guest ownership, claimed SMS excludes cashier, expired provider attempt stays locked",
  );
  const cashDraft = next(),
    cashKey = next();
  const cashCode = (await issue(cashDraft, "cash")).token;
  await claim(cashCode, cashKey, true);
  const inspect = (actor = owner) => transfer({ action: "inspect", token: cashCode }, actor);
  await assert.rejects(() => inspect(customer));
  assert.deepEqual(await inspect(), { check: "claimed" });
  const ca = await payment(attach(cash, cashKey), owner);
  const reserve = (quote, attempt) =>
    payment({ action: "reserve", quoteId: quote.quoteId, ...attempt }, owner);
  await assert.rejects(() => f.cashConfirm(cash, ca.attemptId), /counter_cash_unreserved/);
  assert.deepEqual(await reserve(cash, ca), { reserved: true });
  assert.deepEqual(await inspect(), { check: "reserved" });
  await assert.rejects(() => reserve(cash, ca), /counter_in_progress/);
  await assert.rejects(() => f.cashConfirm(cash, next()), /counter_attempt_conflict/);
  await assert.rejects(
    () => f.cashConfirm(cash, ca.attemptId, { received: false }),
    /attestation_required/,
  );
  const c2 = await f.cashQuote();
  await assert.rejects(() => payment(attach(c2, cashKey), owner), /counter_in_progress/);
  const recorded = await f.cashConfirm(cash, ca.attemptId);
  assert.deepEqual(await inspect(), { check: "order" });
  for (const fn of [f.cashStatus, f.cashConfirm, f.cashCancel])
    assert.equal((await fn(cash, ca.attemptId)).order.orderId, recorded.order.orderId);
  assert.deepEqual(await counts(), [3, 1, 2, 2, 1, 1]);
  await f.accept(recorded.order.orderId);
  await f.accept(recorded.order.orderId);
  assert.deepEqual(await counts(), [3, 1, 2, 2, 2, 1]);
  console.log(
    "PASS one cash reservation, exact attestation, lost response, status/confirm/cancel replay, one tender, audit and original",
  );
  const till = next(),
    unclaimed = await issue(till, "phone", true);
  const tillAttempt = await payment(
    { action: "attach", quoteId: c2.quoteId, draftId: till },
    owner,
  );
  await assert.rejects(() => claim(unclaimed.token, next()));
  await reserve(c2, tillAttempt);
  assert.equal((await f.cashCancel(c2, tillAttempt.attemptId)).cancelled, true);
  await assert.rejects(() => f.cashConfirm(c2, tillAttempt.attemptId));
  const c3 = await f.cashQuote();
  const fresh = await payment({ action: "attach", quoteId: c3.quoteId, draftId: till }, owner);
  await reserve(c3, fresh);
  assert.deepEqual(await counts(), [3, 1, 2, 2, 2, 1]);
  console.log(
    "PASS unclaimed SMS invalidated, explicit unused close allows review, delayed confirmation blocked",
  );
  await f.ageQuotes();
  const late = await issue(next()),
    lateKey = next();
  await claim(late.token, lateKey);
  const lateQuote = await f.quote();
  const lateAttempt = await payment(attach(lateQuote, lateKey), null, customer);
  await db.exec("update mealdeck_private.counter_devices set revoked=now()");
  await assert.rejects(() => f.prepare(lateQuote.quoteId, lateAttempt), /counter_wrong_tender/);
  assert.equal((await recover()).state, "receipt");
  assert.deepEqual(await counts(), [3, 1, 2, 2, 2, 1]);
  console.log("PASS revocation denies new payment while previous receipts remain recoverable");
} catch (error) {
  console.error(error.message, error.where, error.stack?.split("\n").slice(-5));
  process.exitCode = 1;
} finally {
  await db.close();
}
