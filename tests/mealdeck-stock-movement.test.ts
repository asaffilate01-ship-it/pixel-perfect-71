import { describe, expect, test } from "bun:test";
import {
  formatStockQuantity,
  parseStockMovementList,
  parseStockQuantity,
  sameStockMovement,
  stockMovementDetailsSchema,
  stockReasonAcceptsQuantity,
  stockRecordArguments,
  type StockMovementList,
} from "../src/lib/mealdeck-stock-movement";
import {
  clearStockMovementDraft,
  parseStockMovementResult,
  readStockMovementDraft,
  saveStockMovementDraft,
  stockRecoveryKey,
  type StockMovementDraft,
} from "../src/lib/mealdeck-stock-movement-recovery";

const id = (n: number) => `15000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const time = "2026-11-29T20:00:00.123456+00:00";
const now = Date.parse(time);
const scope = { tenantId: id(1), locationId: id(2), actorId: id(3) };
const draft = (): StockMovementDraft => ({
  version: 1,
  ...scope,
  requestId: id(4),
  ingredientId: id(5),
  source: { name: "Synthetic rice", unit: "g", updatedAt: time },
  deltaThousandths: 125,
  reason: "purchase",
  note: "Synthetic stock reference",
});
const movement = () => ({
  movementId: id(6),
  ingredientId: id(5),
  snapshot: draft().source,
  deltaThousandths: 125,
  reason: "purchase" as const,
  note: draft().note,
  recordedAt: time,
});
const result = () => ({
  version: 1,
  ...scope,
  requestId: id(4),
  state: "recorded",
  movement: movement(),
});
const list = (): StockMovementList => ({
  version: 1,
  tenantId: scope.tenantId,
  locationId: scope.locationId,
  generatedAt: time,
  locationActive: true,
  ingredient: { ingredientId: id(5), ...draft().source, active: true },
  count: 1,
  limit: 100,
  truncated: false,
  rows: [movement()],
});
const listScope = { tenantId: scope.tenantId, locationId: scope.locationId, ingredientId: id(5) };
function storage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

describe("exact stock quantities", () => {
  test("parses decimal strings exactly at thousandth and maximum boundaries", () => {
    for (const [input, expected] of [
      ["0.001", 1],
      ["-0.001", -1],
      ["+0.125", 125],
      ["1.010", 1010],
      [" 2.5 ", 2500],
      ["999999.999", 999999999],
      ["1000000", 1000000000],
      ["-1000000.000", -1000000000],
    ] as const)
      expect(parseStockQuantity(input)).toBe(expected);
    expect(formatStockQuantity(125, true)).toBe("+0.125");
    expect(formatStockQuantity(-1010)).toBe("-1.01");
    expect(formatStockQuantity(99_999_999_999_999)).toBe("99999999999.999");
  });
  test("refuses silent rounding, exponent/coercion formats, zero and excess magnitude", () => {
    for (const value of [
      "",
      " ",
      "0",
      "-0.000",
      "0.0001",
      "1.0000",
      "1000000.001",
      "-1000000.001",
      "99999999999999999999",
      "1e3",
      "NaN",
      "Infinity",
      "0x10",
      "1,000",
      ".5",
      "1.",
      "01",
      "++1",
      "1 2",
      "1\n2",
    ])
      expect(() => parseStockQuantity(value)).toThrow();
    for (const value of [0.1, NaN, Infinity, 100_000_000_000_000])
      expect(() => formatStockQuantity(value)).toThrow();
  });
  test("enforces movement direction without inventing a signed quantity", () => {
    for (const reason of ["opening", "purchase", "transfer_in"] as const) {
      expect(stockReasonAcceptsQuantity(reason, 1)).toBe(true);
      expect(stockReasonAcceptsQuantity(reason, -1)).toBe(false);
    }
    for (const reason of ["production", "waste", "transfer_out"] as const) {
      expect(stockReasonAcceptsQuantity(reason, -1)).toBe(true);
      expect(stockReasonAcceptsQuantity(reason, 1)).toBe(false);
    }
    expect(stockReasonAcceptsQuantity("adjustment", -1)).toBe(true);
    expect(stockReasonAcceptsQuantity("adjustment", 1)).toBe(true);
    expect(stockReasonAcceptsQuantity("adjustment", 0)).toBe(false);
  });
  test("sends canonical integer text and the exact source timestamp from a persisted draft", () => {
    const d = draft();
    expect(stockRecordArguments(d, d)).toEqual({
      p_tenant: scope.tenantId,
      p_location: scope.locationId,
      p_request: d.requestId,
      p_ingredient: d.ingredientId,
      p_delta_thousandths: "125",
      p_reason: "purchase",
      p_note: d.note,
      p_expected: d.source,
    });
    expect(() => stockRecordArguments(d, { ...d, deltaThousandths: 0.125 })).toThrow();
    expect(() => stockRecordArguments(d, { ...d, reason: "waste" })).toThrow();
    for (const note of ["line\nbreak", "bidirectional\u202etext", "x".repeat(301)])
      expect(
        stockMovementDetailsSchema.safeParse({
          ingredientId: d.ingredientId,
          source: d.source,
          deltaThousandths: 1,
          reason: "purchase",
          note,
        }).success,
      ).toBe(false);
  });
});

describe("scoped bounded stock history", () => {
  test("preserves legacy unknown snapshots and exact historical precision without inferring a balance", () => {
    const r = list();
    r.rows[0]!.snapshot = null;
    r.rows[0]!.deltaThousandths = 99_999_999_999_999;
    r.rows[0]!.note = "Legacy\nreference";
    const parsed = parseStockMovementList(r, listScope, now);
    expect(parsed.rows[0]!.snapshot).toBeNull();
    expect(formatStockQuantity(parsed.rows[0]!.deltaThousandths)).toBe("99999999999.999");
    expect(parsed).not.toHaveProperty("balance");
  });
  test("rejects wrong scope, stale reports, malformed quantities and private extra fields", () => {
    const r = list();
    for (const value of [
      { ...r, tenantId: id(99) },
      { ...r, locationId: id(99) },
      { ...r, ingredient: { ...r.ingredient, ingredientId: id(99) } },
      { ...r, generatedAt: new Date(now - 300001).toISOString() },
      { ...r, rows: [{ ...movement(), deltaThousandths: "125" }] },
      { ...r, rows: [{ ...movement(), deltaThousandths: 1.25 }] },
      { ...r, rows: [{ ...movement(), ingredientId: id(99) }] },
      { ...r, supplierEvidence: "private" },
    ])
      expect(() => parseStockMovementList(value, listScope, now)).toThrow();
  });
  test("checks declared coverage, duplicate rows and newest-first ordering", () => {
    const r = list();
    for (const value of [
      { ...r, count: 101 },
      { ...r, truncated: true },
      { ...r, count: 2, rows: [movement(), movement()] },
      {
        ...r,
        count: 2,
        rows: [
          { ...movement(), recordedAt: "2026-11-28T10:00:00Z" },
          { ...movement(), movementId: id(7) },
        ],
      },
    ])
      expect(() => parseStockMovementList(value, listScope, now)).toThrow();
    r.count = 101;
    r.truncated = true;
    r.rows = Array.from({ length: 100 }, (_, index) => ({
      ...movement(),
      movementId: id(index + 100),
    }));
    expect(parseStockMovementList(r, listScope, now).rows).toHaveLength(100);
  });
});

describe("stock request recovery", () => {
  test("retains exact actor/kitchen/source ownership across lost response and refresh", () => {
    const s = storage(),
      d = draft();
    saveStockMovementDraft(s, d);
    expect(readStockMovementDraft(s, scope)).toEqual(d);
    saveStockMovementDraft(s, d);
    expect(s.values.size).toBe(1);
    expect(readStockMovementDraft(s, { ...scope, actorId: id(8) })).toBeNull();
    for (const changed of [
      { ...d, requestId: id(8) },
      { ...d, deltaThousandths: 126 },
      { ...d, source: { ...d.source, unit: "ml" as const } },
      { ...d, source: { ...d.source, name: "Changed ingredient" } },
    ])
      expect(() => saveStockMovementDraft(s, changed)).toThrow();
    expect(readStockMovementDraft(s, scope)).toEqual(d);
    expect(
      sameStockMovement(d, {
        ...d,
        source: { ...d.source, updatedAt: "2026-11-29T20:00:00.123457+00:00" },
      }),
    ).toBe(false);
  });
  test("requires original result identity, exact signed quantity and immutable saved source", () => {
    const d = draft(),
      r = result();
    expect(parseStockMovementResult(r, d).state).toBe("recorded");
    for (const value of [
      { ...r, actorId: id(99) },
      { ...r, tenantId: id(99) },
      { ...r, locationId: id(99) },
      { ...r, requestId: id(99) },
      { ...r, movement: null },
      { ...r, state: "closed" },
      { ...r, movement: { ...movement(), deltaThousandths: -125 } },
      { ...r, movement: { ...movement(), snapshot: null } },
      { ...r, movement: { ...movement(), snapshot: { ...d.source, name: "Renamed now" } } },
    ])
      expect(() => parseStockMovementResult(value, d)).toThrow();
    expect(parseStockMovementResult({ ...r, state: "not_recorded", movement: null }, d).state).toBe(
      "not_recorded",
    );
    expect(parseStockMovementResult({ ...r, state: "closed", movement: null }, d).state).toBe(
      "closed",
    );
  });
  test("preserves corrupt or different requests and clears only confirmed original ownership", () => {
    const s = storage(),
      d = draft();
    s.setItem(stockRecoveryKey(scope), "corrupt");
    expect(() => readStockMovementDraft(s, scope)).toThrow();
    expect(() => saveStockMovementDraft(s, d)).toThrow();
    expect(s.getItem(stockRecoveryKey(scope))).toBe("corrupt");
    s.removeItem(stockRecoveryKey(scope));
    saveStockMovementDraft(s, d);
    expect(() => clearStockMovementDraft(s, { ...d, requestId: id(99) })).toThrow();
    clearStockMovementDraft(s, d);
    expect(readStockMovementDraft(s, scope)).toBeNull();
  });
  test("storage that refuses persistence or removal cannot permit untracked submission or clearance", () => {
    const s = storage(),
      d = draft();
    expect(() => saveStockMovementDraft({ ...s, setItem: () => {} }, d)).toThrow();
    saveStockMovementDraft(s, d);
    expect(() => clearStockMovementDraft({ ...s, removeItem: () => {} }, d)).toThrow();
    expect(readStockMovementDraft(s, scope)).toEqual(d);
  });
});
