import test from "node:test";
import assert from "node:assert/strict";
import {
  scheduled,
  permitted,
  report,
  minute,
} from "../src/lib/trading-clock.ts";
import { launchMenuBrands } from "../src/lib/launch-menu-catalogue.ts";
import {
  discoveries,
  repeatMatches,
  dishTitle,
} from "../src/lib/deck-discovery.ts";
import { samples } from "../tools/mealdeck-trading-monitor.mjs";
const t = Date.parse("2026-12-28T17:00:00Z");
test("Dated Mondays, GMT, BST and weekend hours", () => {
  for (const date of ["2026-12-21", "2026-12-28"])
    assert.equal(scheduled("Just Eat", Date.parse(date + "T17:00Z")), true);
  assert.equal(scheduled("Uber Eats", Date.parse("2027-01-04T19:00Z")), false);
  assert.equal(scheduled("Uber Eats", Date.parse("2027-01-11T19:00Z")), false);
  assert.equal(scheduled("Deliveroo", Date.parse("2027-06-11T15:00Z")), true);
  assert.equal(scheduled("Deliveroo", Date.parse("2027-06-11T22:00Z")), false);
});
test("Direct methods remain independent and stop at last order", () => {
  assert.deepEqual(permitted(t, true, false, true), ["pickup", "curbside"]);
  assert.deepEqual(permitted(t, false, true, true), ["delivery"]);
  assert.deepEqual(permitted(t, false, true, false), []);
  assert.deepEqual(permitted(t + 315 * minute, true, true, true), [
    "pickup",
    "curbside",
  ]);
  for (const closing of [
    t + 360 * minute, // Special Monday
    Date.parse("2026-12-23T23:00:00Z"), // GMT
    Date.parse("2027-06-11T22:00:00Z"), // BST
  ]) {
    for (const at of [closing - 15 * minute, closing - 1]) {
      assert.deepEqual(permitted(at, true, true, true), ["pickup", "curbside"]);
      assert.deepEqual(permitted(at, false, true, true), []);
    }
    assert.deepEqual(permitted(closing, true, true, true), []);
    assert.deepEqual(permitted(closing + minute, true, true, true), []);
  }
  assert.deepEqual(permitted(Date.parse("2027-01-04T22:55Z"),true,true,true), []);
  assert.deepEqual(permitted(t - 1, true, true, true), []);
});
test("No overlapping or stale downtime. Unknown interrupts observation.", () => {
  const r = (m, actual) => ({
    at: new Date(t + m * minute).toISOString(),
    channel: "delivery",
    source: "monitor",
    actual,
  });
  const h = [r(-1, false), r(0, false), r(1, false), r(2, null), r(10, false)];
  assert.equal(report("delivery", h, t + 11 * minute).mismatch, true);
  const x = report("delivery", h, t + 20 * minute);
  assert.equal(x.lost, 4);
  assert.equal(x.current, null);
  assert.equal(x.mismatch, false);
});
test("Provider reading requires matching location and timestamp. No inference from website.", () => {
  const feed = {
    channel: "Just Eat",
    at: new Date(t).toISOString(),
    location: "175yq-0",
    actual: false,
  };
  assert.equal(samples(null, [feed], t).length, 3);
  assert.equal(samples(null, [feed], t + 61000).length, 2);
  assert.equal(samples(null, [{ ...feed, location: "wrong" }], t).length, 2);
  assert.deepEqual(
    samples(
      { kitchen: {}, available: true, fulfilments: ["pickup"] },
      [],
      t,
    ).map((x) => x.actual),
    [true, false],
  );
});
const b = structuredClone(launchMenuBrands);
for (const brand of b)
  for (const section of brand.sections)
    for (const item of section.items) item.available = true;
test("Titles preserve IDs and distinguish the two Royal Flush dishes", () => {
  const all = discoveries(b, [], 5);
  assert.equal(all.filter((e) => dishTitle(e.item) !== e.item.name).length, 5);
  assert.deepEqual(
    all
      .filter((e) => e.item.name === "Royal Flush")
      .map((e) => dishTitle(e.item)),
    ["Royal Flush", "Fried Chicken Loaded Fries & Mac Box"],
  );
  assert.equal(repeatMatches(["Royal Flush"], b)[0], null);
});
test("No duplicates in suggestions, no unavailable items, no invented bestsellers", () => {
  assert.equal(discoveries(b, [], 1).length, 0);
  const ace = repeatMatches(["The Ace"], b)[0].item;
  assert.ok(
    discoveries(b, [{ brandId: "skorch-burgers", itemId: ace.id }], 5).every(
      (e) => e.item.id !== ace.id,
    ),
  );
  assert.ok(discoveries(b, [], 2).every((e) => e.item.pricePence < 1000));
  ace.available = false;
  assert.equal(repeatMatches(["The Ace"], b)[0], null);
});
import {
  reconcileHours,
  rollingHours,
} from "../tools/mealdeck-trading-hours.mjs";
test("HubRise changes only weekly hours and verifies readback after the last festive opening", async () => {
  const now = Date.parse("2026-12-29T01:00Z");
  const cfg = {
    site: "175yq-0",
    token: "test",
    sources: new Set(["justeat", "deliveroo", "uber"]),
  };
  let hours = rollingHours(now - 86400000),
    writes = 0;
  const send = async (url, opt) => {
    if (opt.method === "PATCH") {
      const body = JSON.parse(opt.body);
      assert.deepEqual(Object.keys(body), ["opening_hours"]);
      hours = body.opening_hours;
      writes++;
    }
    return Response.json({
      id: cfg.site,
      cutoff_time: "06:00",
      opening_hours: hours,
    });
  };
  assert.equal(hours.monday[0].from, "17:00");
  assert.equal(await reconcileHours(cfg, now, false, send), "review");
  assert.equal(await reconcileHours(cfg, now, true, send), "updated");
  assert.deepEqual(hours.monday, []);
  assert.equal(await reconcileHours(cfg, now, true, send), "aligned");
  hours.friday = [];
  assert.equal(await reconcileHours(cfg, now, true, send), "review");
  assert.equal(writes, 1);
  await assert.rejects(
    reconcileHours({ ...cfg, site: "wrong" }, now, true, send),
  );
});
test("Mix and match prioritises another brand and complements a main", () => {
  const menu = structuredClone(b);
  const mains = discoveries(menu, [], 4);
  const main = mains[0];
  const drinks = discoveries(menu, [], 7).filter(
    (e) => e.brand.id !== main.brand.id,
  );
  const suggested = discoveries(
    menu,
    [{ brandId: main.brand.id, itemId: main.item.id }],
    5,
    [drinks[0].item.id],
  );
  assert.equal(suggested[0].item.id, drinks[0].item.id);
  assert.ok(suggested.every((e) => e.item.id !== main.item.id));
  const recent = mains.find(
    (e) =>
      e.brand.id !== main.brand.id && repeatMatches([e.item.name], menu)[0],
  );
  assert.equal(
    discoveries(menu, [], 5, [], [recent.item.name])[0].brand.id,
    recent.brand.id,
  );
});
