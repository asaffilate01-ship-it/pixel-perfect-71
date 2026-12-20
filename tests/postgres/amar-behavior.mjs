import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { asActor, createDatabase } from "./harness.mjs";
import { setupPaidOrderNumbersFixture } from "./paid-order-numbers-fixture.mjs";
import { buildPaidOrderNumbersSql } from "../../deploy/mealdeck/paid-order-numbers.mjs";

const db = await createDatabase(false);
try {
  const f = await setupPaidOrderNumbersFixture(db);
  await db.exec(buildPaidOrderNumbersSql());
  await db.exec("create table if not exists auth.mfa_factors(user_id uuid,status text)");
  await db.exec(
    await readFile(
      new URL("../../deploy/mealdeck/operations/20261202_order_promos.sql", import.meta.url),
      "utf8",
    ),
  );
  const a = await f.ordinary(),
    b = await f.ordinary(),
    guest = await f.ordinary({ guest: true });
  // Promote only these disposable payment fixtures to live-mode evidence.
  await db.query(
    "update mealdeck_private.stripe_orders set livemode=true where order_id=any($1::uuid[])",
    [[a.orderId, b.orderId, guest.orderId]],
  );
  await db.exec(
    "update auth.users set email_confirmed_at=now()-interval '2 days'; update mealdeck_private.customer_profiles set created_at=now()-interval '2 days'",
  );
  const item = await f.scalar(
    "select menu_item_id from public.order_items where order_id=$1 limit 1",
    [a.orderId],
  );
  await db.query(
    `insert into mealdeck_private.order_promos(slug,tenant_id,location_id,item_a,item_b,opens_at,closes_at,draws_at)
  select 'munchbox-cinema-20261203',$1,$2,$3,id,now()-interval '1 day',now()+interval '1 day',now()+interval '2 days' from public.menu_items where tenant_id=$1 and id<>$3 limit 1`,
    [f.tenantId, f.locationId, item],
  );
  await db.exec(
    await readFile(
      new URL("../../drizzle/migrations/0012_amar_festive.sql", import.meta.url),
      "utf8",
    ),
  );
  await db.exec(
    "update auth.users set email_confirmed_at='2026-12-01'; update mealdeck_private.customer_profiles set created_at='2026-12-01'; update public.orders set paid_at='2026-12-21 00:00Z' where paid_at is not null",
  );
  const spend = async (id, amount, delivery = 0) => {
    await db.query(
      "update public.orders set subtotal_pence=$2,delivery_pence=$3,total_pence=$2::int+$3::int where id=$1",
      [id, amount, delivery],
    );
    await db.query(
      "update mealdeck_private.stripe_orders set captured_pence=$2 where order_id=$1",
      [id, amount + delivery],
    );
  };
  await spend(a.orderId, 1000);
  await spend(b.orderId, 999, 250);
  await spend(guest.orderId, 1500);
  const scope = [f.tenantId, f.locationId];
  const entries = () => f.scalar("select public.mealdeck_ops_amar_entries($1,$2)", scope);
  const action = (ref = null, mode = "draw") =>
    asActor(db, f.owner, () =>
      f.scalar("select public.mealdeck_ops_draw_amar($1,$2,$3,$4)", [...scope, ref, mode]),
    );
  const read = () => f.scalar("select public.mealdeck_my_amar_entry($1)", [a.orderId]);
  assert.equal((await asActor(db, f.owner, entries)).entries.length, 1);
  await assert.rejects(() => asActor(db, f.customer, entries));
  assert.equal(await asActor(db, f.otherCustomer, read), null);
  const ref = await asActor(db, f.customer, read);
  assert.match(ref, /^AA-/);
  for (const [date, expected] of [
    ["2026-12-20 23:59:59Z", null],
    ["2027-01-04 00:00Z", null],
    ["2027-01-03 23:59:59.999Z", ref],
  ]) {
    await db.query("update public.orders set paid_at=$2 where id=$1", [a.orderId, date]);
    assert.equal(await asActor(db, f.customer, read), expected);
  }
  await db.query("update mealdeck_private.stripe_orders set refunded_pence=100 where order_id=$1", [
    a.orderId,
  ]);
  assert.equal(await asActor(db, f.customer, read), null);
  await db.query("update mealdeck_private.stripe_orders set refunded_pence=0 where order_id=$1", [
    a.orderId,
  ]);
  await db.exec("update mealdeck_private.amar_campaign set draws_at=now()+interval '1 day'");
  await assert.rejects(() => action());
  await db.exec("update mealdeck_private.amar_campaign set draws_at=now()");
  assert.equal(await action(), ref);
  await assert.rejects(() => action());
  await assert.rejects(() => action(ref));
  await spend(b.orderId, 1000, 250);
  assert.equal((await asActor(db, f.owner, entries)).entries.length, 2);
  await db.exec("update mealdeck_private.amar_draws set drawn_at=now()-interval '48 hours'");
  const next = await action(ref);
  assert.notEqual(next, ref);
  assert.equal(await action(next, "claim"), next);
  await db.exec("update mealdeck_private.amar_draws set drawn_at=now()-interval '49 hours'");
  await assert.rejects(() => action(next));
  console.log("Festive draw checks passed");
} finally {
  await db.close();
}
