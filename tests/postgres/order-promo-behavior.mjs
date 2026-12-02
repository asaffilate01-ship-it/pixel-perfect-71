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
  await db.exec(
    "update mealdeck_private.order_promos set opens_at=now()-interval '2 days',closes_at=now(),draws_at=now()",
  );
  const winner = await asActor(db, f.owner, draw);
  assert.equal(await asActor(db, f.owner, draw), winner);
  assert.equal((await f.scalar("select public.mealdeck_cinema_public()")).winner, winner);
  console.log(
    "PASS per-order eligibility, guest exclusion, receipt ownership, Ops permissions, early draw refusal and stable public winner",
  );
} finally {
  await db.close();
}
