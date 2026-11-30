import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { createDatabase } from "./harness.mjs";
import { setupStripeCheckoutFixture } from "./stripe-checkout-fixture.mjs";
import { buildPublicMenuSql } from "../../deploy/mealdeck/public-menu.mjs";
import { buildPublicMenuReadSql } from "../../deploy/mealdeck/public-menu-read.mjs";

const db = await createDatabase(process.argv.includes("--native"), { uuid_ossp });
const scalar = async (sql, args = [], client = db) =>
  Object.values((await client.query(sql, args)).rows[0])[0];
let checks = 0;
const check = async (label, action) => {
  await action();
  console.log(`PASS purchase ingredient units ${++checks}: ${label}`);
};
try {
  await db.exec('create schema extensions; create extension "uuid-ossp" with schema extensions');
  const f = await setupStripeCheckoutFixture(db);
  await db.exec(
    "create table auth.mfa_factors(id uuid primary key default gen_random_uuid(),user_id uuid not null,status text not null)",
  );
  await db.exec(buildPublicMenuSql());
  await db.exec(buildPublicMenuReadSql());
  for (const name of ["20261129_product_food_information", "20261129_ingredient_provenance"])
    await db.exec(
      await readFile(
        new URL(`../../deploy/mealdeck/operations/${name}.sql`, import.meta.url),
        "utf8",
      ),
    );
  const original = await scalar(
    "select pg_get_functiondef('mealdeck_private.ingredient_canonical_guard()'::regprocedure)",
  );
  const sql = await readFile(
    new URL(
      "../../deploy/mealdeck/operations/20261130_purchase_ingredient_unit_guard.sql",
      import.meta.url,
    ),
    "utf8",
  );
  await check(
    "guarded repeat installation preserves the established ingredient audit/guard",
    async () => {
      await db.exec("create schema dishbee_private");
      await assert.rejects(() => db.exec(sql), /wrong_installation/);
      await db.exec("rollback; drop schema dishbee_private");
      await db.exec(sql);
      await db.exec(sql);
      assert.equal(
        await scalar(
          "select pg_get_functiondef('mealdeck_private.ingredient_canonical_guard()'::regprocedure)",
        ),
        original,
      );
      for (const role of ["anon", "authenticated", "service_role"])
        assert.equal(
          await scalar(
            "select has_function_privilege($1,'mealdeck_private.ingredient_purchase_unit_guard()','EXECUTE')",
            [role],
          ),
          false,
        );
    },
  );
  const supplier = await scalar(
    "insert into public.mealdeck_ops_suppliers(tenant_id,name) values($1,'Synthetic purchase unit supplier') returning id",
    [f.tenantId],
  );
  const order = await scalar(
    "insert into public.mealdeck_ops_purchase_orders(tenant_id,location_id,supplier_id,created_by) values($1,$2,$3,$4) returning id",
    [f.tenantId, f.locationId, supplier, f.owner],
  );
  let serial = 0;
  const ingredient = () =>
    scalar(
      "insert into public.mealdeck_ops_ingredients(tenant_id,name,base_unit) values($1,$2,'g') returning id",
      [f.tenantId, `Synthetic purchase ingredient ${++serial}`],
    );
  const lineSql =
    "insert into public.mealdeck_ops_purchase_lines(tenant_id,location_id,purchase_order_id,ingredient_id,pack_count,base_units_per_pack,price_per_pack_pence) values($1,$2,$3,$4,2,500,375) returning id";
  const lineArgs = (item) => [f.tenantId, f.locationId, order, item];
  const referenced = await ingredient();
  await db.query(lineSql, lineArgs(referenced));
  await check(
    "an unreceived draft purchase alone prevents quantity unit reinterpretation",
    async () => {
      await assert.rejects(
        () =>
          db.query("update public.mealdeck_ops_ingredients set base_unit='ml' where id=$1", [
            referenced,
          ]),
        /ingredient_unit_in_use/,
      );
      assert.equal(
        await scalar("select base_unit from public.mealdeck_ops_ingredients where id=$1", [
          referenced,
        ]),
        "g",
      );
      assert.equal(
        await scalar(
          "select received_base_units::text from public.mealdeck_ops_purchase_lines where ingredient_id=$1",
          [referenced],
        ),
        "0.000",
      );
      await db.query(
        "update public.mealdeck_ops_ingredients set name='Synthetic renamed ingredient',base_unit='g' where id=$1",
        [referenced],
      );
      assert.equal(
        await scalar("select name from public.mealdeck_ops_ingredients where id=$1", [referenced]),
        "Synthetic renamed ingredient",
      );
    },
  );
  await check("cancelled purchase evidence still retains the original unit meaning", async () => {
    await db.query(
      "update public.mealdeck_ops_purchase_orders set status='cancelled' where id=$1",
      [order],
    );
    await assert.rejects(
      () =>
        db.query("update public.mealdeck_ops_ingredients set base_unit='ml' where id=$1", [
          referenced,
        ]),
      /ingredient_unit_in_use/,
    );
    await db.query("update public.mealdeck_ops_purchase_orders set status='draft' where id=$1", [
      order,
    ]);
  });
  await check(
    "unreferenced ingredient units remain editable without rewriting purchase data",
    async () => {
      const item = await ingredient();
      await db.query("update public.mealdeck_ops_ingredients set base_unit='ml' where id=$1", [
        item,
      ]);
      assert.equal(
        await scalar("select base_unit from public.mealdeck_ops_ingredients where id=$1", [item]),
        "ml",
      );
    },
  );
  await check("rebinding an existing draft line establishes the same unit guard", async () => {
    const prior = await ingredient(),
      next = await ingredient();
    const line = await scalar(lineSql, lineArgs(prior));
    await db.query("update public.mealdeck_ops_purchase_lines set ingredient_id=$1 where id=$2", [
      next,
      line,
    ]);
    await assert.rejects(
      () =>
        db.query("update public.mealdeck_ops_ingredients set base_unit='ml' where id=$1", [next]),
      /ingredient_unit_in_use/,
    );
    await db.query("update public.mealdeck_ops_ingredients set base_unit='ml' where id=$1", [
      prior,
    ]);
  });
  if (db.native) {
    await check(
      "native: committed purchase reference wins against a waiting unit change",
      async () => {
        const item = await ingredient();
        const first = new pg.Client(db.config),
          second = new pg.Client(db.config);
        await Promise.all([first.connect(), second.connect()]);
        let waiting;
        try {
          const firstPid = await scalar("select pg_backend_pid()", [], first);
          const secondPid = await scalar("select pg_backend_pid()", [], second);
          await first.query("begin");
          await first.query(lineSql, lineArgs(item));
          waiting = second
            .query("update public.mealdeck_ops_ingredients set base_unit='ml' where id=$1", [item])
            .then(
              () => ({ ok: true }),
              (error) => ({ ok: false, error }),
            );
          let blocked = false;
          const deadline = Date.now() + 2500;
          while (Date.now() < deadline) {
            blocked = await scalar("select $2::int=any(pg_blocking_pids($1))", [
              secondPid,
              firstPid,
            ]);
            if (blocked) break;
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          assert.equal(
            blocked,
            true,
            "Unit editor must wait on the purchase writer's shared ingredient lock",
          );
          await first.query("commit");
          const result = await waiting;
          assert.equal(result.ok, false);
          assert.match(result.error.message, /ingredient_unit_in_use/);
          assert.equal(
            await scalar("select base_unit from public.mealdeck_ops_ingredients where id=$1", [
              item,
            ]),
            "g",
          );
        } finally {
          await Promise.allSettled([first.query("rollback"), second.query("rollback")]);
          if (waiting) await waiting;
          await Promise.allSettled([first.end(), second.end()]);
        }
      },
    );
  }
  console.log(
    `Purchase ingredient units: ${checks} groups passed (${db.native ? "native PostgreSQL" : "PGlite"}).`,
  );
} finally {
  await db.close();
}
