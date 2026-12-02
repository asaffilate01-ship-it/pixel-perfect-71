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
    new URL("../../deploy/mealdeck/operations/20261202_loadd_munch_boxes.sql", import.meta.url),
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
    for (const [fries, extra] of [
      ["standard-fries", 0],
      ["loaded-chicken-fries", 299],
      ["loaded-smash-fries", 299],
    ]) {
      const modifiers = Object.entries({
        burger: "the-ace",
        donner: "plain",
        chicken: "2-wings",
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
        JSON.stringify(result.rows).includes('"unit_pence":' + (price + extra)),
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
  console.log(
    "Both boxes project on the live-menu RPC. All six base/upgrade prices and required-choice checks passed.",
  );
} catch (e) {
  console.error(e.message, e.where);
  process.exitCode = 1;
} finally {
  await db.close();
}
