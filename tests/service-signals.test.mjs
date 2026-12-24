import { test } from "node:test";
import assert from "node:assert/strict";
import { automaticReceipt, receiptWarnings, serviceAdvice } from "../src/lib/service-signals.ts";
import { newMatch, finishPairGame } from "../src/lib/arcade-circuit.ts";
test("only new queued receipts inside the server window auto-print", () => {
  const t = Date.parse("2026-12-24T19:00:00Z"),
    job = (ms, status = "queued") => ({ status, createdAt: new Date(t + ms).toISOString() });
  assert.equal(automaticReceipt(job(1), t, t + 1000), true);
  for (const j of [
    job(-1),
    job(0),
    job(1001),
    job(1, "held"),
    job(1, "claimed"),
    job(5, "printed"),
    { status: "queued", createdAt: "" },
  ])
    assert.equal(automaticReceipt(j, t, t + 1000), false);
  assert.equal(automaticReceipt(job(1), t, t + 900001), false);
  assert.equal(receiptWarnings([job(1), job(-1), job(0, "printed")], t, t + 1000), 1);
});
test("staff exceptions flag each area without acting on payments", () => {
  assert.equal(
    serviceAdvice({ held: 1, past: 43, pending: 1, open: false, missing: 3, delay: 26, offline: 1 })
      .length,
    7,
  );
  assert.deepEqual(
    serviceAdvice({
      held: 0,
      past: 0,
      pending: 0,
      open: true,
      missing: 0,
      delay: null,
      offline: 0,
    }),
    [],
  );
});
test("first to two handles draws, alternate winners and final lock", () => {
  let score = newMatch();
  assert.equal(finishPairGame(score, [0, 1]), score);
  for (const points of [
    [3, 1],
    [2, 2],
    [0, 4],
    [1, 3],
  ])
    score = finishPairGame(score, points);
  assert.deepEqual(score, { wins: [1, 2], rounds: 4, champion: 1 });
  assert.equal(finishPairGame(score, [4, 0]), score);
});
