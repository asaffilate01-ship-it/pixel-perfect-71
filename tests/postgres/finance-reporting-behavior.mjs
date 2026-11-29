import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { asActor, createDatabase } from "./harness.mjs";
import { setupSharedPaymentsFixture } from "./shared-terminal-payments-fixture.mjs";

// Synthetic disposable fixtures; --native retains the harness's EMPTY,
// localhost-only database guard. No provider or live project is contacted.
const db = await createDatabase(process.argv.includes("--native"), { uuid_ossp });
const scalar = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
let passed = 0;
const check = async (name, action) => {
  await action();
  console.log(`PASS finance ${++passed}: ${name}`);
};
try {
  const f = await setupSharedPaymentsFixture(db);
  await db.exec(
    "create table auth.mfa_factors(id uuid primary key,user_id uuid not null references auth.users(id),status text not null)",
  );
  const sql = await readFile(
    new URL(
      "../../deploy/mealdeck/operations/20261129_finance_reporting_and_expense_recovery.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const legacyDefinitions = () =>
    db.query(`select proname,pg_get_functiondef(oid) definition,proacl::text acl from pg_proc
    where proname in ('mealdeck_ops_finance_summary','mealdeck_ops_add_expense','mealdeck_reconcile_stripe_event','mealdeck_reconcile_order_payment') order by proname`);
  const legacyBefore = (await legacyDefinitions()).rows;
  const api = (name, args, user = f.owner, client = db) =>
    asActor(
      client,
      user,
      async () =>
        Object.values(
          (
            await client.query(
              `select public.${name}(${args.map((_, i) => "$" + (i + 1)).join(",")})`,
              args,
            )
          ).rows[0],
        )[0],
    );
  const report = (from, to = from, user = f.owner, location = f.locationId) =>
    api("mealdeck_ops_finance_report", [f.tenantId, location, from, to], user);
  const expense = (request, changes = {}, user = f.owner, client = db) =>
    api(
      "mealdeck_ops_record_expense_v2",
      [
        f.tenantId,
        f.locationId,
        request,
        changes.date ?? "2026-07-02",
        changes.category ?? "supplies",
        changes.amount ?? 1250,
        changes.note ?? "Synthetic expense",
      ],
      user,
      client,
    );
  const status = (request, close = false, user = f.owner, client = db) =>
    api(
      "mealdeck_ops_expense_request_status",
      [f.tenantId, f.locationId, request, close],
      user,
      client,
    );
  const order = (
    paidAt,
    amount = 1000,
    createdAt = paidAt ?? "2026-07-02T12:00:00Z",
    location = f.locationId,
  ) =>
    scalar(
      `insert into public.orders
    (tenant_id,location_id,fulfilment,status,subtotal_pence,total_pence,payment_status,paid_at,created_at)
    values($1,$2,'pickup',$3,$4,$4,$5,$6,$7) returning id`,
      [
        f.tenantId,
        location,
        paidAt ? "fulfilled" : "payment_pending",
        amount,
        paidAt ? "paid" : "pending",
        paidAt,
        createdAt,
      ],
    );
  await check(
    "guards the independent installation, reruns additively and restricts privileges",
    async () => {
      await db.exec("create schema dishbee_private");
      await assert.rejects(() => db.exec(sql), /wrong_installation/);
      await db.exec("rollback");
      await db.exec("drop schema dishbee_private");
      await db.exec(sql);
      await db.exec(sql);
      assert.deepEqual((await legacyDefinitions()).rows, legacyBefore);
      for (const role of ["anon", "authenticated", "service_role"]) {
        assert.equal(
          await scalar(
            "select has_function_privilege($1,'public.mealdeck_ops_finance_report(uuid,uuid,date,date)','EXECUTE')",
            [role],
          ),
          role === "authenticated",
        );
        assert.equal(
          await scalar(
            "select has_function_privilege($1,'public.mealdeck_ops_record_expense_v2(uuid,uuid,uuid,date,text,bigint,text)','EXECUTE')",
            [role],
          ),
          role === "authenticated",
        );
        assert.equal(
          await scalar(
            "select has_table_privilege($1,'mealdeck_private.finance_expense_requests','SELECT')",
            [role],
          ),
          false,
        );
        assert.equal(
          await scalar(
            "select has_function_privilege($1,'mealdeck_private.expense_request_result(uuid,uuid,uuid,uuid)','EXECUTE')",
            [role],
          ),
          false,
        );
      }
      assert.equal(
        await scalar(
          "select relrowsecurity from pg_class where oid='mealdeck_private.finance_expense_requests'::regclass",
        ),
        true,
      );
      assert.equal(
        await scalar(
          "select provolatile from pg_proc where oid='mealdeck_private.finance_assert_scope(uuid,uuid,boolean)'::regprocedure",
        ),
        "v",
      );
    },
  );
  await check("uses London midnight in GMT/BST and ignores database session timezone", async () => {
    await order("2026-07-01T22:59:59Z", 100);
    await order("2026-07-01T23:00:00Z", 200);
    await order("2026-07-02T22:59:59Z", 300);
    await order("2026-07-02T23:00:00Z", 400);
    assert.equal((await report("2026-07-02")).paid.grossPence, 500);
    await db.exec("set timezone='Asia/Tokyo'");
    const summer = await report("2026-07-02");
    assert.equal(summer.paid.grossPence, 500);
    assert.deepEqual(summer.daily, [{ date: "2026-07-02", orders: 2, grossPence: 500 }]);
    assert.equal(summer.currency, "GBP");
    assert.equal(summer.timeZone, "Europe/London");
    await db.exec("set timezone='UTC'");
    await order("2026-01-01T23:59:59Z", 100);
    await order("2026-01-02T00:00:00Z", 200);
    assert.equal((await report("2026-01-02")).paid.grossPence, 200);
    await order("2026-03-28T23:59:59Z", 10);
    await order("2026-03-29T00:00:00Z", 20);
    await order("2026-03-29T22:59:59Z", 30);
    await order("2026-03-29T23:00:00Z", 40);
    assert.equal((await report("2026-03-29")).paid.grossPence, 50);
    await order("2026-10-24T22:59:59Z", 10);
    await order("2026-10-24T23:00:00Z", 20);
    await order("2026-10-25T23:59:59Z", 30);
    await order("2026-10-26T00:00:00Z", 40);
    assert.equal((await report("2026-10-25")).paid.grossPence, 50);
  });
  await check(
    "reports refund activity independently of purchase cohort and refuses foreign currency",
    async () => {
      const original = await order("2026-06-01T12:00:00Z", 2500);
      await db.query(
        `insert into public.mealdeck_refund_allocations(tenant_id,location_id,order_id,amount_pence,status,provider_event_ref,created_at)
      values($1,$2,$3,500,'settled','fixture_refund_finance','2026-07-01T23:30:00Z')`,
        [f.tenantId, f.locationId, original],
      );
      assert.equal((await report("2026-07-02")).recordedRefundsPence, 500);
      assert.equal((await report("2026-06-01")).recordedRefundsPence, 0);
      assert.equal((await report("2026-06-01")).paid.grossPence, 2500);
      await db.query("update public.orders set currency='EUR' where id=$1", [original]);
      await assert.rejects(() => report("2026-06-01"), /currency_mismatch/);
      await db.query("update public.orders set currency='GBP' where id=$1", [original]);
    },
  );
  await check(
    "partitions unresolved, checkout-deadline and held pending orders without mutation",
    async () => {
      const raw = await order(null, 100);
      const addStripe = async (amount, held) => {
        const oid = await order(null, amount);
        const quote = await scalar(
          `insert into mealdeck_private.checkout_quotes(tenant_id,location_id,customer_id,fulfilment,packing_plan,request_hash,selection,priced_lines,gross_pence,discount_pence,total_pence,collection_estimate_minutes)
        values($1,$2,$3,'pickup','{}',repeat('a',64),'[]','[]',$4,0,$4,(select collection_estimate_minutes from mealdeck_private.checkout_settings where tenant_id=$1 and location_id=$2)) returning id`,
          [f.tenantId, f.locationId, f.customer, amount],
        );
        await db.query(
          `insert into mealdeck_private.stripe_orders(order_id,quote_id,customer_id,attempt_id,stripe_account,livemode,session_id,expires_at,void_reason)
        values($1,$2,$3,$4,'acct_Fixture',false,$5,now()-interval '1 hour',$6)`,
          [oid, quote, f.customer, f.next(), "cs_test_" + f.next().replaceAll("-", ""), held],
        );
        return oid;
      };
      const expired = await addStripe(200, null),
        held = await addStripe(300, "review");
      const r = await report("2026-07-02");
      assert.deepEqual(r.pending, {
        orders: 3,
        valuePence: 600,
        unresolvedOrders: 1,
        unresolvedValuePence: 100,
        deadlinePassedOrders: 1,
        deadlinePassedValuePence: 200,
        reviewOrders: 1,
        reviewValuePence: 300,
      });
      assert.equal(
        await scalar(
          "select count(*)::int from public.orders where id=any($1::uuid[]) and status='payment_pending' and paid_at is null",
          [[raw, expired, held]],
        ),
        3,
      );
    },
  );
  const req = f.next();
  await check(
    "lost response replay creates one expense and one audit; conflicting content is rejected",
    async () => {
      const saved = await expense(req);
      const replay = await expense(req);
      assert.equal(saved.state, "recorded");
      assert.deepEqual(replay, saved);
      assert.deepEqual(await status(req), saved);
      for (const changes of [
        { amount: 1251 },
        { date: "2026-07-01" },
        { category: "rent" },
        { note: "changed" },
      ])
        await assert.rejects(() => expense(req, changes), /expense_conflict/);
      assert.equal(
        await scalar("select count(*)::int from public.mealdeck_ops_expenses where id=$1", [
          saved.expense.expenseId,
        ]),
        1,
      );
      assert.equal(
        await scalar(
          "select count(*)::int from public.mealdeck_ops_audit_log where action='finance.expense_recorded' and entity_id=$1",
          [saved.expense.expenseId],
        ),
        1,
      );
      assert.equal((await status(req, true)).state, "recorded");
    },
  );
  await check(
    "closure tombstone blocks a delayed save; status never inserts an expense",
    async () => {
      const unused = f.next();
      assert.equal((await status(unused)).state, "not_recorded");
      assert.equal((await status(unused, true)).state, "closed");
      assert.equal((await status(unused, true)).state, "closed");
      await assert.rejects(() => expense(unused), /expense_conflict/);
      assert.equal(
        await scalar(
          "select count(*)::int from public.mealdeck_ops_audit_log where action='finance.expense_request_closed' and entity_id=$1",
          [unused],
        ),
        1,
      );
    },
  );
  await check(
    "expense totals and categories cover more than 500 visible records explicitly",
    async () => {
      await db.query(
        `insert into public.mealdeck_ops_expenses(tenant_id,location_id,occurred_on,category,amount_pence,note,recorded_by)
      select $1,$2,'2026-08-01','rent',100,'Fixture '||n,$3 from generate_series(1,501) n`,
        [f.tenantId, f.locationId, f.owner],
      );
      const r = await report("2026-08-01");
      assert.equal(r.expenses.count, 501);
      assert.equal(r.expenses.totalPence, 50100);
      assert.equal(r.expenses.rows.length, 500);
      assert.equal(r.expenses.truncated, true);
      assert.deepEqual(r.expenses.categories, [
        { category: "rent", amountPence: 50100, entries: 501 },
      ]);
      assert.deepEqual(r.evidence, {
        bankSettlementVerified: false,
        vatCalculated: false,
        actualCogsCalculated: false,
        reconciled: false,
      });
    },
  );
  await check(
    "enforces current identity, scoped permissions and enrolled MFA on report and recovery",
    async () => {
      await assert.rejects(() => report("2026-07-02", undefined, f.customer), /forbidden/);
      const reader = f.next();
      await db.query(
        "insert into auth.users(id,email,email_confirmed_at) values($1,'finance-reader@example.invalid',now())",
        [reader],
      );
      await db.query(
        "insert into public.mealdeck_ops_staff_access(tenant_id,user_id,location_id,role,grant_permissions) values($1,$2,$3,'viewer',array['finance.read'])",
        [f.tenantId, reader, f.locationId],
      );
      assert.equal((await report("2026-07-02", undefined, reader)).tenantId, f.tenantId);
      await assert.rejects(() => expense(f.next(), {}, reader), /forbidden/);
      await assert.rejects(() => status(req, false, reader), /forbidden/);
      const other = await scalar(
        "insert into public.tenant_locations(tenant_id,name,slug) values($1,'Other kitchen','other-kitchen') returning id",
        [f.tenantId],
      );
      await assert.rejects(() => report("2026-07-02", undefined, reader, other), /forbidden/);
      await db.query("update auth.users set banned_until=now()+interval '1 hour' where id=$1", [
        f.owner,
      ]);
      await assert.rejects(() => report("2026-07-02"), /forbidden/);
      await assert.rejects(() => status(req), /forbidden/);
      await db.query("update auth.users set banned_until=null where id=$1", [f.owner]);
      await db.query("insert into auth.mfa_factors(id,user_id,status) values($1,$2,'verified')", [
        f.next(),
        f.owner,
      ]);
      await assert.rejects(() => report("2026-07-02"), /mfa_required/);
      await assert.rejects(() => status(req), /mfa_required/);
      await db.exec(`select set_config('request.jwt.claims','{"aal":"aal2"}',false)`);
      assert.equal((await report("2026-07-02")).tenantId, f.tenantId);
      assert.equal((await status(req)).state, "recorded");
      await db.query("delete from auth.mfa_factors where user_id=$1", [f.owner]);
      await db.exec("select set_config('request.jwt.claims','',false)");
      await db.query("update public.mealdeck_ops_staff_access set enabled=false where user_id=$1", [
        f.owner,
      ]);
      await assert.rejects(() => expense(req), /forbidden/);
      await assert.rejects(() => status(req), /forbidden/);
      await db.query("update public.mealdeck_ops_staff_access set enabled=true where user_id=$1", [
        f.owner,
      ]);
    },
  );
  await check("rejects invalid periods and amounts without recording", async () => {
    for (const [from, to] of [
      ["2026-07-02", "2026-07-01"],
      ["2026-01-01", "2026-12-31"],
    ])
      await assert.rejects(() => report(from, to), /invalid_period/);
    for (const changes of [
      { amount: 0 },
      { amount: -1 },
      { amount: 1000000001 },
      { category: "unknown" },
      { note: "x".repeat(301) },
      { note: "line\nbreak" },
      { date: "2100-01-01" },
    ])
      await assert.rejects(() => expense(f.next(), changes), /invalid_expense/);
  });
  if (db.native)
    await check(
      "independent concurrent save/retry and close/save races retain one outcome",
      async () => {
        const clients = [new pg.Client(db.config), new pg.Client(db.config)];
        try {
          await Promise.all(clients.map((c) => c.connect()));
          const request = f.next();
          const [a, b] = await Promise.all(
            clients.map((c) =>
              expense(request, {}, f.owner, {
                ...c,
                exec: (sql) => c.query(sql),
                query: (sql, args) => c.query(sql, args),
              }),
            ),
          );
          assert.equal(a.expense.expenseId, b.expense.expenseId);
          const race = f.next();
          const adapted = clients.map((c) => ({
            exec: (sql) => c.query(sql),
            query: (sql, args) => c.query(sql, args),
          }));
          const results = await Promise.allSettled([
            expense(race, {}, f.owner, adapted[0]),
            status(race, true, f.owner, adapted[1]),
          ]);
          const final = await status(race);
          assert.ok(["recorded", "closed"].includes(final.state));
          assert.equal(results[1].status, "fulfilled");
          if (final.state === "closed") assert.equal(results[0].status, "rejected");
          else assert.equal(results[0].status, "fulfilled");

          // Hold the exact request lock, let the writer pass its first scope
          // check, then revoke authority before it acquires that lock.
          const waitingRequest = f.next();
          await clients[0].query("begin");
          await clients[0].query("select pg_advisory_xact_lock(hashtextextended($1,0))", [
            `mealdeck-expense:${f.tenantId}:${f.locationId}:${f.owner}:${waitingRequest}`,
          ]);
          const pid = (await clients[1].query("select pg_backend_pid() pid")).rows[0].pid;
          const waiting = expense(waitingRequest, {}, f.owner, adapted[1]).then(
            (value) => ({ value }),
            (error) => ({ error }),
          );
          let blocked = false;
          for (let tries = 0; tries < 100; tries++) {
            blocked =
              (
                await db.query(
                  "select wait_event_type='Lock' as blocked from pg_stat_activity where pid=$1",
                  [pid],
                )
              ).rows[0]?.blocked === true;
            if (blocked) break;
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          assert.equal(blocked, true, "writer must wait on the original request lock");
          await db.query(
            "update public.mealdeck_ops_staff_access set enabled=false where user_id=$1",
            [f.owner],
          );
          await clients[0].query("commit");
          const outcome = await waiting;
          assert.match(outcome.error?.message ?? "", /forbidden/);
          assert.equal(
            await scalar(
              "select count(*)::int from mealdeck_private.finance_expense_requests where request_id=$1",
              [waitingRequest],
            ),
            0,
          );
          await db.query(
            "update public.mealdeck_ops_staff_access set enabled=true where user_id=$1",
            [f.owner],
          );
        } finally {
          await clients[0].query("rollback").catch(() => {});
          await Promise.all(clients.map((c) => c.end()));
        }
      },
    );
  console.log(
    `Finance report and expense recovery: ${passed} groups passed; ${db.native ? "native concurrency checked" : "embedded run; native concurrency requires --native"}.`,
  );
} catch (error) {
  console.error("Finance verification failed:", error.message, error.where ?? "");
  process.exitCode = 1;
} finally {
  await db.close();
}
