import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createDatabase } from "./harness.mjs";
import { setupStripeCheckoutFixture } from "./stripe-checkout-fixture.mjs";
import {
  installSimpleMenuPublicationDependencies,
  uuid_ossp,
} from "./simple-menu-publication-fixture.mjs";

const db = await createDatabase(false, { uuid_ossp });
try {
  await db.exec('create schema extensions; create extension "uuid-ossp" with schema extensions');
  const f = await setupStripeCheckoutFixture(db);
  await installSimpleMenuPublicationDependencies(db);
  const sql = await readFile(
    new URL("../../drizzle/migrations/0001_publish_loadd_munch_boxes.sql", import.meta.url),
    "utf8",
  );
  await db.exec(sql);
  await db.exec(sql);
  const menu = (await db.query("select public.mealdeck_public_menu_with_publications() as menu"))
    .rows[0].menu;
  for (const [num, price] of [
    [1, 2000],
    [2, 2500],
  ]) {
    const sku = "loadd-munch-boxes-munch-box-" + num;
    const box = menu.items.find((x) => x.sku === sku);
    assert.equal(box.pricePence, price);
    assert.match(box.description, /3 wings or 3 tenders, 2 chilli bites/);
    assert.equal(box.description.includes("lamb chops"), num === 2);
    assert.deepEqual(
      Object.keys(box.options)
        .filter((key) => key.startsWith("loadd-munch-fries-"))
        .sort(),
      ["loadd-munch-fries-beef-loadd-fries", "loadd-munch-fries-chicken-loadd-fries"],
    );
    for (const fries of ["beef-loadd-fries", "chicken-loadd-fries"]) {
      for (const chicken of ["3-wings", "3-tenders"]) {
        const modifiers = Object.entries({
          burger: "the-ace",
          donner: "plain",
          chicken,
          flavour: "plain-flavour",
          fries,
          drink: "pepsi-max",
        }).map(([key, value]) =>
          f.mkOption("loadd-munch-" + key, "loadd-munch-" + key + "-" + value),
        );
        const line = { ...f.line, sku, modifiers };
        const result = await db.query(
          "select mealdeck_private.price_checkout_lines($1,$2,$3::jsonb) priced",
          [f.tenantId, f.locationId, JSON.stringify([line])],
        );
        assert.ok(
          JSON.stringify(result.rows).includes('"unit_pence":' + price),
          JSON.stringify(result.rows),
        );
        await assert.rejects(() =>
          db.query("select mealdeck_private.price_checkout_lines($1,$2,$3::jsonb)", [
            f.tenantId,
            f.locationId,
            JSON.stringify([{ ...line, modifiers: modifiers.slice(1) }]),
          ]),
        );
      }
    }
  }
  console.log(
    "Both boxes project on the live-menu RPC. All eight box, chicken and included-fries price combinations and required-choice checks passed.",
  );
} catch (e) {
  console.error(e.message, e.where);
  process.exitCode = 1;
} finally {
  await db.close();
}
