import { PGlite } from "@electric-sql/pglite";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { prepareRoadDelivery } from "../../deploy/mealdeck/prepare-road-delivery.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
// Only synthetic records and a disposable in-memory database. The reviewed
// routine bodies are installed to exercise the real migration drift guards.
const dir = mkdtempSync(join(tmpdir(), "road-delivery-"));
const db = new PGlite();
const sql = (path) => db.exec(readFileSync(path, "utf8"));
const t = randomUUID(),
  l = randomUUID(),
  c = randomUUID(),
  hash = "a".repeat(64);
try {
  await db.exec(`
create role anon;create role authenticated;create role service_role;
create schema mealdeck_private;
create schema mealdeck_ops_private;
create schema auth;
create table auth.users(id uuid primary key,email_confirmed_at timestamptz,is_anonymous boolean, deleted_at timestamptz,banned_until timestamptz);
insert into auth.users values('${c}',now(),false,null,null);
create function auth.uid() returns uuid language sql as 'select ''${c}''::uuid';
create table public.tenant_locations(tenant_id uuid,id uuid,slug text,active boolean);
insert into public.tenant_locations values ('${t}','${l}','shared-kitchen',true);
create table public.mealdeck_ops_audit_log(entity_id uuid,action text,next_value jsonb,created_at timestamptz);
create table mealdeck_private.driver_assignments(order_id uuid);
create table public.mealdeck_pass_orders(order_id uuid);
create function mealdeck_ops_private.can_actor(uuid,uuid,uuid,text) returns boolean language sql as 'select true';
create function mealdeck_ops_private.kds_assert_scope(uuid,uuid,text) returns boolean language sql as 'select true';
create function public.mealdeck_ops_kds_transition_local_driver(uuid,uuid,uuid,text,text) returns boolean language sql as 'select true';
create function mealdeck_private.paid_order_number(uuid) returns integer language sql as 'select 1';
create table mealdeck_private.installation(singleton boolean,profile text,business_id uuid);
insert into mealdeck_private.installation values(true,'mealdeck-independent-v1','${t}');
create table public.orders(id uuid,tenant_id uuid,location_id uuid,delivery_pence integer,status text,paid_at timestamptz,source text,fulfilment text);
create table mealdeck_private.checkout_quotes(id uuid primary key,tenant_id uuid,location_id uuid,customer_id uuid,guest_id uuid,staff_id uuid,expires_at timestamptz,vehicle jsonb,fulfilment text,request_hash text,gross_pence integer,discount_pence integer,total_pence integer,constraint checkout_quotes_check check(total_pence=gross_pence-discount_pence));
create table mealdeck_private.local_driver_quotes(quote_id uuid primary key,tenant_id uuid,location_id uuid,address jsonb,distance_metres integer check(distance_metres between 0 and 4000),request_hash text);
create table mealdeck_private.local_driver_orders(order_id uuid primary key,quote_id uuid,driver_status text);
create table mealdeck_private.stripe_orders(quote_id uuid);
create table mealdeck_private.payment_orders(quote_id uuid);
create table mealdeck_private.staff_vouchers(id uuid);
create table mealdeck_private.staff_voucher_quotes(id uuid);
create function public.mealdeck_local_delivery_ready(uuid,uuid) returns boolean language sql as 'select true';
create function mealdeck_private.courier_provider_enabled(uuid,uuid,text) returns boolean language sql as 'select true';
create function mealdeck_private.checkout_identity(uuid,uuid,uuid,uuid) returns boolean language sql as 'select true';
create function mealdeck_private.assert_payment_open(uuid,uuid,boolean) returns boolean language sql as 'select true';
`);
  await sql(new URL("./road-delivery-baseline.sql", import.meta.url));
  const options = prepareRoadDelivery(join(dir, "bundle"));
  assert.equal(
    options.sha256,
    "26885273d622941ae7eafbc5397e18bbfcca8379506dea6a068d1e9bc9cbba68",
  );
  const orm = drizzle(db);
  // Deliberately drift one procedure. The first three operations must roll
  // back when the fourth operation detects it.
  await db.exec(
    "create or replace function mealdeck_private.checkout_receipt_for_identity(p_order uuid,p_customer uuid,p_guest uuid) returns jsonb language sql as 'select null::jsonb'",
  );
  await assert.rejects(migrate(orm, options), (e) =>
    /checkout_receipt_for_identity drift/.test(e.cause?.message ?? e.message),
  );
  assert.equal(
    (
      await db.query(
        "select to_regclass('mealdeck_private.courier_booking_intents') as bookings",
      )
    ).rows[0].bookings,
    null,
  );
  assert.equal(
    (
      await db.query(
        "select count(*)::int as n from drizzle.__mealdeck_road_delivery",
      )
    ).rows[0].n,
    0,
  );
  await sql(new URL("./road-delivery-baseline.sql", import.meta.url));
  await migrate(orm, options);
  await migrate(orm, options);
  assert.deepEqual(
    (await db.query("select hash from drizzle.__mealdeck_road_delivery")).rows,
    [{ hash: options.sha256 }],
  );
  assert.equal(
    (
      await db.query(
        "select to_regclass('drizzle.__drizzle_migrations') as general",
      )
    ).rows[0].general,
    null,
  );
  assert.equal(
    (
      await db.query(
        "select count(*)::int as n from mealdeck_private.courier_recovery_settings",
      )
    ).rows[0].n,
    0,
  );
  assert.equal(
    (
      await db.query(
        "select has_function_privilege('anon','public.mealdeck_bind_road_delivery_quote(uuid,uuid,uuid,uuid,text,text,jsonb,integer,jsonb,timestamptz)','EXECUTE') as ok",
      )
    ).rows[0].ok,
    false,
  );
  for (const [metres, food, cost, fee] of [
    [1609, 1500, 576, 449],
    [1610, 4999, 642, 549],
    [3218, 5000, 708, 0],
    [4023, 3000, 774, 699],
    [4828, 6000, 840, 0],
  ]) {
    const id = randomUUID(),
      oid = randomUUID();
    await db.query(
      "insert into mealdeck_private.checkout_quotes(id,tenant_id,location_id,customer_id,expires_at,fulfilment,request_hash,gross_pence,discount_pence,total_pence) values($1,$2,$3,$4,now()+interval '10 min','pickup',$5,$6::int+100,100,$6)",
      [id, t, l, c, hash, food],
    );
    const snap = {
      foodPence: food,
      payablePence: food + fee,
      customerDeliveryPence: fee,
      merchantCourierPence: cost - fee,
      policyVersion: "v1",
      estimateMinutes: 65,
      quote: {
        tenantId: t,
        locationId: l,
        checkoutQuoteId: id,
        requestHash: hash,
        currency: "GBP",
        provider: "uber_direct",
        priceBasis: "all_in",
        serviceable: true,
        amountPence: cost,
        quoteId: "dqt_test",
        expiresAt: new Date(Date.now() + 300000),
      },
    };
    const bind = (m = metres, actor = c, s = snap) =>
      db.query(
        "select public.mealdeck_bind_road_delivery_quote($1,$2,$3,$4,null,$5,$6,$7,$8,now()+interval '1 min') as result",
        [
          t,
          l,
          id,
          actor,
          hash,
          { postcode: "LU1 1AA", doorNumber: "2", roadName: "Fixture Lane" },
          m,
          s,
        ],
      );
    await assert.rejects(bind(4829), /delivery_address_invalid/);
    await assert.rejects(bind(metres, randomUUID()), /delivery_quote_invalid/);
    await assert.rejects(
      bind(metres, c, { ...snap, payablePence: 1 }),
      /delivery_quote_invalid/,
    );
    assert.equal((await bind()).rows[0].result.totalPence, food + fee);
    await assert.rejects(bind(), /delivery_quote_invalid/);
    await db.query(
      "insert into public.orders values($1,$2,$3,$4,'fulfilled',now(),'mealdeck','delivery')",
      [oid, t, l, fee],
    );
    await db.query(
      "insert into mealdeck_private.local_driver_orders values($1,$2,'delivered')",
      [oid, id],
    );
    await db.query(
      `insert into mealdeck_private.courier_booking_intents
  (tenant_id,location_id,order_id,quote,state,provider,account,live,attempt_id,reference,context,request,request_sha256,created_by,claimed_at,provider_booking_id,last_verified_at)
  values($1,$2,$3,$4,'delivered','uber_direct','fixture',true,$5,'md_'||replace($5::uuid::text,'-',''),'{}','{}',$6,$7,now(),$8,now())`,
      [t, l, oid, { ...snap.quote, quoteId: id }, id, hash, c, oid],
    );
  }
  const report = async (location) =>
    (
      await db.query(
        "select public.mealdeck_ops_courier_booking_board($1,$2) as report",
        [t, location],
      )
    ).rows[0].report.roadSummary;
  assert.deepEqual(await report(l), {
    orders: 5,
    free: 2,
    fees: 1697,
    cost: 3540,
  });
  await assert.rejects(report(randomUUID()), /courier_booking_forbidden/);
  console.log(
    "PASS migration, bounds, actor mismatch, fee tamper, replay, dashboard and location isolation",
  );
} catch (e) {
  console.error(
    e.cause?.message ?? e.message.slice(0, 260),
    e.cause?.where?.slice(-300) ?? e.where,
    e.detail,
  );
  process.exitCode = 1;
} finally {
  await db.close();
  rmSync(dir, { recursive: true, force: true });
}
