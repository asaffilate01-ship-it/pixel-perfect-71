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
  const entries = () =>
    f.scalar("select public.mealdeck_ops_cinema_entries($1,$2)", [f.tenantId, f.locationId]);
  const draw = () =>
    f.scalar("select public.mealdeck_ops_draw_cinema($1,$2)", [f.tenantId, f.locationId]);
  assert.equal((await asActor(db, f.owner, entries)).entries.length, 2);
  await assert.rejects(() => asActor(db, f.customer, entries));
  await assert.rejects(() => asActor(db, f.owner, draw));
  const read = () => f.scalar("select public.mealdeck_my_cinema_entry($1)", [a.orderId]);
  assert.ok(await asActor(db, f.customer, read));
  assert.equal(await asActor(db, f.otherCustomer, read), null);
  // Reuse the same campaign, registered orders and raffle reference across the rule change.
  const originalReference = await asActor(db, f.customer, read);
  await db.exec("update mealdeck_private.order_promos set opens_at='2026-12-03',closes_at='2026-12-07',draws_at='2026-12-07 19:00Z'");
  await db.exec(await readFile(new URL("../../drizzle/migrations/0008_december_cinema_spend.sql", import.meta.url), "utf8"));
  await db.exec("update auth.users set email_confirmed_at='2026-12-01'; update mealdeck_private.customer_profiles set created_at='2026-12-01'");
  await db.exec("update public.orders set paid_at='2026-12-11 23:59:59Z' where paid_at is not null");
  // Use different product identities from the previous eligible items.
  await db.exec("update mealdeck_private.order_promos set (item_a,item_b)=(select ids[1],ids[2] from (select array_agg(id) ids from public.menu_items where id not in(select menu_item_id from public.order_items)) other)");
  for (const [id, pence] of [[a.orderId,1000],[b.orderId,999],[guest.orderId,1500]]) {
    await db.query("update public.orders set subtotal_pence=$2,total_pence=$2 where id=$1", [id,pence]);
    await db.query("update mealdeck_private.stripe_orders set captured_pence=$2 where order_id=$1", [id,pence]);
  }
  assert.equal((await asActor(db,f.owner,entries)).entries.length,1);
  assert.equal(await asActor(db,f.customer,read),originalReference);
  await db.query("update public.orders set paid_at='2026-12-12 00:00Z' where id=$1",[a.orderId]);
  assert.equal(await asActor(db,f.customer,read),null);
  await db.query("update public.orders set paid_at='2026-12-03 00:00Z' where id=$1",[a.orderId]);
  assert.equal(await asActor(db,f.customer,read),originalReference);
  const campaign = await f.scalar("select public.mealdeck_cinema_public()");
  assert.equal(campaign.minimumPaidPence,1000);
  assert.equal(Date.parse(campaign.drawsAt),Date.parse("2026-12-12T19:00:00Z"));
  await db.exec(
    "update mealdeck_private.order_promos set opens_at=least(now()-interval '2 days',timestamptz '2026-12-02'),closes_at=now(),draws_at=now()",
  );
  await db.query("update public.orders set paid_at=now()-interval '1 minute' where id=$1",[a.orderId]);
  await db.exec("update mealdeck_private.customer_profiles set created_at=least(created_at,now()-interval '1 day'); update auth.users set email_confirmed_at=least(email_confirmed_at,now()-interval '1 day')");
  const winner = await asActor(db, f.owner, draw);
  assert.equal(await asActor(db, f.owner, draw), winner);
  assert.equal((await f.scalar("select public.mealdeck_cinema_public()")).winner, winner);
  console.log(
    "PASS per-order eligibility, guest exclusion, receipt ownership, Ops permissions, early draw refusal and stable public winner",
  );
} finally {
  await db.close();
}
