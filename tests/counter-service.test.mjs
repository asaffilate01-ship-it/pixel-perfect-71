import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  canPlayWhileWaiting,
  dealPairs,
  flip,
  publicQueue,
  cashEvent,
  reconcile,
  fromPounds,
} from "../src/lib/counter-service.ts";
const now = Date.parse("2026-12-24T20:00Z");
const paid = {
  verifiedPaid: true,
  paymentStatus: "paid",
  held: false,
  status: "accepted",
  serverNow: new Date(now).toISOString(),
};
test("only a paid, waiting customer gets the invitation", () => {
  assert.ok(canPlayWhileWaiting(paid));
  for (const data of [
    { verifiedPaid: false },
    { held: true },
    { paymentStatus: "refunded" },
    { status: "cancelled" },
    { passStatus: "sealed" },
    { completedAt: "now" },
    { driverHandoverAt: "now" },
    { readyForCollectionAt: "now" },
    { deliveredAt: "now" },
    { scheduled: { due: "2026-12-26T17:00Z", review: false } },
    { scheduled: { due: "2026-12-24T20:10Z", review: true } },
  ])
    assert.equal(canPlayWhileWaiting({ ...paid, ...data }), false);
});
test("all 21 live titles have a challenge and one mood group", () => {
  const read = (p) => readFileSync(new URL("../src/" + p, import.meta.url), "utf8");
  const ids = Array.from(
    read("lib/dishbee-play.ts")
      .split("GAME_CATALOGUE =")[1]
      .split("] as const")[0]
      .matchAll(/id: "([^"]+)", name:/g),
    (m) => m[1],
  );
  const [tips, groups] = read("components/play/round-guide.tsx").split("const lists =");
  assert.equal(ids.length, 21);
  for (const id of ids) {
    assert.ok(tips.includes('"' + id + '": [') || tips.includes("  " + id + ": ["), id);
    assert.equal(groups.split('"' + id + '"').length, 2, id);
  }
});
test("pairs block repeated cards and input during reveal; exact win", () => {
  const cards = dealPairs(() => 0.3);
  let round = { cards, open: [], matched: [], moves: 0 };
  assert.equal(new Set(cards).size, 4);
  const first = flip(round, 0);
  assert.equal(flip(first, 0), first);
  const pair = flip(
    first,
    cards.findIndex((x) => x !== cards[0]),
  );
  assert.equal(flip(pair, 7), pair);
  for (const name of new Set(cards))
    round = flip(flip(round, cards.indexOf(name)), cards.lastIndexOf(name));
  assert.equal(round.moves, 4);
  assert.equal(round.matched.length, 8);
  assert.equal(flip(round, 0), round);
});
const order = {
  fulfilment: "pickup",
  order_number: "0007",
  routing_complete: true,
  blocked_reason: null,
  accepted_at: "yes",
  display_code: "SECRET",
  pickupContact: { phone: "private" },
  pass: { status: "packing" },
};
test("display strips all personal data and never calls a packing order ready", () => {
  assert.deepEqual(publicQueue([order], now), { ready: [], packing: ["0007"] });
  for (const status of ["sealed", "ready_for_handoff"])
    assert.deepEqual(publicQueue([{ ...order, pass: { status } }], now), {
      ready: ["0007"],
      packing: [],
    });
});
test("no code fallback, duplicate numbers or unreleased work", () => {
  assert.equal(publicQueue([order, order], now), null);
  for (const data of [
    { order_number: null },
    { order_number: "0000" },
    { routing_complete: false },
    { accepted_at: null },
    { fulfilment: "delivery" },
    { fulfilment: "curbside" },
    { prepStartAt: "2026-12-26T17:00Z" },
  ])
    assert.deepEqual(publicQueue([{ ...order, ...data }], now), { ready: [], packing: [] });
});
test("till excludes card, unverified, old and duplicate tenders", () => {
  const start = {
    opened: now,
    float: 2000,
    movements: [
      { type: "out", amount: 100 },
      { type: "in", amount: 200 },
      { type: "refund", amount: 350 },
    ],
    sales: {},
  };
  const sale = {
    ...paid,
    orderId: "one",
    paymentMethod: "cash",
    cashReceived: true,
    totalPence: 899,
    receivedAt: new Date(now).toISOString(),
  };
  for (const data of [
    { verifiedPaid: false },
    { paymentStatus: "refunded" },
    { paymentMethod: "terminal" },
    { cashReceived: false },
    { receivedAt: new Date(now - 1).toISOString() },
  ])
    assert.equal(cashEvent(start, { ...sale, ...data }), start);
  const shift = cashEvent(start, sale);
  assert.equal(cashEvent(shift, sale), shift);
  const result = reconcile(shift, 2640);
  assert.equal(result.expected, 2649);
  assert.equal(result.variance, -9);
});
test("pounds convert without fractional pence", () => {
  assert.equal(fromPounds("22.3"), 2230);
  assert.equal(fromPounds("0.01"), 1);
  for (const input of ["", "-1", "0.001", "1e3", "Infinity"]) assert.equal(fromPounds(input), null);
});

test("splitting before payment preserves items, choices and quantities", async () => {
  const { splitChoices } = await import("../src/lib/counter-service.ts");
  const a = { key: "one", quantity: 3, choices: ["fries"] },
    b = { key: "two", quantity: 1, choices: ["large"] };
  assert.deepEqual(splitChoices([a, b], new Map([["one", 2]])), {
    park: [{ ...a, quantity: 2 }],
    keep: [{ ...a, quantity: 1 }, b],
  });
  for (const n of [-1, 4, 1.5, 0]) assert.equal(splitChoices([a, b], new Map([["one", n]])), null);
  assert.equal(splitChoices([a], new Map([["one", 3]])), null);
});
