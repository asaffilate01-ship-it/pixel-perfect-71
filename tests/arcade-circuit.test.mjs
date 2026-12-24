import { test } from "node:test";
import assert from "node:assert/strict";
import { circuit, pairScore, roundStats } from "../src/lib/arcade-circuit.ts";
import { handoffBrief } from "../src/lib/handoff-brief.ts";
test("daily trio counts a game once within UTC boundaries", () => {
  const games = Array.from({ length: 21 }, (_, i) => String(i)),
    date = "2026-12-24",
    t = Date.parse(date);
  const [a, b, c] = circuit(games, date, []);
  const rounds = [a, a, b, c].map(({ game }, i) => ({
    game,
    completedAt: [t, t + 1, t - 1, t + 86400000][i],
    score: i,
    result: "win",
  }));
  assert.deepEqual(
    circuit(games, date, rounds).map((x) => x.done),
    [true, false, false],
  );
  assert.deepEqual(roundStats(a.game, rounds), { rounds: 2, wins: 2, best: 1 });
});
test("miss passes screen, match retains turn", () => {
  const miss = pairScore([0, 0], 0, 0);
  assert.deepEqual(miss, { points: [0, 0], turn: 1 });
  assert.deepEqual(pairScore(miss.points, 1, miss.turn), { points: [0, 1], turn: 1 });
  assert.deepEqual(miss.points, [0, 0]);
});
test("exclude delivery and stale samples from handoff median", () => {
  const t = Date.parse("2026-12-24T20:00Z");
  const rows = [1, 5, 6, 7, 9, 18, 150, 0, 19].map((n, i) => ({
    accepted_at: new Date(t - n * 60000).toISOString(),
    completed_at: new Date(t).toISOString(),
    fulfilment: i === 8 ? "delivery" : "collection",
  }));
  assert.equal(handoffBrief(rows.slice(2), t), null);
  assert.deepEqual(handoffBrief(rows, t), { minutes: 7, count: 6 });
});
