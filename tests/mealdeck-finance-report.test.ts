import { describe, expect, test } from "bun:test";
import {
  loadFinanceView,
  londonBusinessDate,
  newExpenseDateBounds,
  parseNewExpenseDetails,
  parseFinanceReport,
  type FinanceReport,
} from "../src/lib/mealdeck-finance-report";
import {
  clearExpenseDraft,
  expenseRecoveryKey,
  parseExpenseResult,
  readExpenseDraft,
  saveExpenseDraft,
  type ExpenseDraft,
} from "../src/lib/mealdeck-expense-recovery";

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const expected = {
  tenantId: id(1),
  locationId: id(2),
  periodFrom: "2026-07-01",
  periodTo: "2026-07-02",
};
const now = Date.parse("2026-11-29T20:00:00Z");
function fixture(): FinanceReport {
  return {
    version: 1,
    ...expected,
    timeZone: "Europe/London",
    currency: "GBP",
    generatedAt: new Date(now).toISOString(),
    paid: { orders: 2, grossPence: 1500 },
    daily: [{ date: "2026-07-01", orders: 2, grossPence: 1500 }],
    paidReviewOrders: 1,
    pending: {
      orders: 3,
      valuePence: 600,
      unresolvedOrders: 1,
      unresolvedValuePence: 100,
      deadlinePassedOrders: 1,
      deadlinePassedValuePence: 200,
      reviewOrders: 1,
      reviewValuePence: 300,
    },
    recordedRefundsPence: 250,
    expenses: {
      count: 1,
      totalPence: 1200,
      rows: [
        {
          expenseId: id(5),
          date: "2026-07-02",
          category: "supplies",
          amountPence: 1200,
          note: "Packaging",
        },
      ],
      categories: [{ category: "supplies", amountPence: 1200, entries: 1 }],
      limit: 500,
      truncated: false,
    },
    evidence: {
      bankSettlementVerified: false,
      vatCalculated: false,
      actualCogsCalculated: false,
      reconciled: false,
    },
  };
}
describe("scoped finance report", () => {
  test("accepts internally reconciled recorded figures while keeping settlement evidence false", () => {
    expect(parseFinanceReport(fixture(), expected, now).paid.grossPence).toBe(1500);
  });
  test("preserves historical multiline and Unicode notes as text", () => {
    const r = fixture();
    r.expenses.rows[0]!.note = "Supplier\nreference";
    expect(parseFinanceReport(r, expected, now).expenses.rows[0]!.note).toContain("\n");
    r.expenses.rows[0]!.note = "🧾".repeat(300);
    expect(parseFinanceReport(r, expected, now).expenses.rows[0]!.note).toBe(
      r.expenses.rows[0]!.note,
    );
  });
  test("rejects wrong kitchen/period, malformed amounts, evidence claims and stale replies", () => {
    const r = fixture();
    for (const value of [
      { ...r, tenantId: id(9) },
      { ...r, locationId: id(9) },
      { ...r, periodFrom: "2026-06-30" },
      { ...r, paid: { ...r.paid, grossPence: "1500" } },
      { ...r, recordedRefundsPence: Number.MAX_SAFE_INTEGER + 1 },
      { ...r, evidence: { ...r.evidence, reconciled: true } },
      { ...r, customer: { name: "private" } },
      { ...r, generatedAt: new Date(now - 300_001).toISOString() },
      { ...r, generatedAt: new Date(now + 30_001).toISOString() },
    ]) {
      expect(() => parseFinanceReport(value, expected, now)).toThrow();
    }
  });
  test("rejects incomplete daily and pending totals and silent expense truncation", () => {
    for (const edit of [
      (v: FinanceReport) => {
        v.pending.deadlinePassedOrders = 0;
      },
      (v: FinanceReport) => {
        v.pending.reviewValuePence = 301;
      },
      (v: FinanceReport) => {
        v.daily = [];
      },
      (v: FinanceReport) => {
        v.daily[0]!.date = "2026-06-30";
      },
      (v: FinanceReport) => {
        v.expenses.count = 501;
      },
      (v: FinanceReport) => {
        v.expenses.truncated = true;
      },
      (v: FinanceReport) => {
        v.expenses.rows[0]!.amountPence = 1201;
      },
      (v: FinanceReport) => {
        v.expenses.categories[0]!.entries = 2;
      },
    ]) {
      const v = fixture();
      edit(v);
      expect(() => parseFinanceReport(v, expected, now)).toThrow();
    }
  });
  test("accepts explicit 500-row coverage and verifies aggregate categories include omitted records", () => {
    const r = fixture();
    r.expenses = {
      count: 501,
      totalPence: 50100,
      limit: 500,
      truncated: true,
      rows: Array.from({ length: 500 }, (_, i) => ({
        expenseId: id(100 + i),
        date: "2026-07-02",
        category: "rent" as const,
        amountPence: 100,
        note: "",
      })),
      categories: [{ category: "rent", amountPence: 50100, entries: 501 }],
    };
    expect(parseFinanceReport(r, expected, now).expenses.truncated).toBe(true);
  });
  test("uses UK dates around summer midnight and daylight saving changes", () => {
    expect(londonBusinessDate(new Date("2026-07-01T23:30:00Z"))).toBe("2026-07-02");
    expect(londonBusinessDate(new Date("2026-01-01T23:30:00Z"))).toBe("2026-01-01");
    expect(londonBusinessDate(new Date("2026-03-29T23:30:00Z"))).toBe("2026-03-30");
    expect(londonBusinessDate(new Date("2026-10-25T23:30:00Z"))).toBe("2026-10-25");
  });
  test("validates the new-entry date window before saving a recovery request", () => {
    const at = new Date("2026-07-01T23:30:00Z");
    expect(newExpenseDateBounds(at)).toEqual({ min: "2000-01-01", max: "2026-08-02" });
    const details = { date: "2026-08-02", category: "rent", amountPence: 100, note: "" };
    expect(parseNewExpenseDetails(details, at).date).toBe("2026-08-02");
    expect(() => parseNewExpenseDetails({ ...details, date: "2026-08-03" }, at)).toThrow();
    expect(() => parseNewExpenseDetails({ ...details, date: "1999-12-31" }, at)).toThrow();
    expect(() => parseNewExpenseDetails({ ...details, date: "2026-02-30" }, at)).toThrow();
  });
  test("only missing setup permits validated legacy fallback", async () => {
    const names: string[] = [];
    const view = await loadFinanceView(async (name) => {
      names.push(name);
      if (name === "mealdeck_ops_finance_report") throw { code: "unconfigured" };
      if (name === "mealdeck_ops_expense_list") return [];
      return {
        periodFrom: expected.periodFrom,
        periodTo: expected.periodTo,
        recordedPaidGrossPence: 100,
        recordedPaidOrders: 1,
        pendingOrderCount: 0,
        pendingOrderValuePence: 0,
        settledHiveRefundsPence: 0,
        recordedManualExpensesPence: 0,
        unreconciled: true,
        vatCalculated: false,
        actualCogsCalculated: false,
        bankSettlementVerified: false,
      };
    }, expected);
    expect(view.kind).toBe("legacy");
    expect(names).toHaveLength(3);
    for (const failure of [
      { code: "forbidden" },
      { code: "unavailable" },
      { code: "unauthenticated" },
    ]) {
      let calls = 0;
      await expect(
        loadFinanceView(async () => {
          calls++;
          throw failure;
        }, expected),
      ).rejects.toBe(failure);
      expect(calls).toBe(1);
    }
    let calls = 0;
    await expect(
      loadFinanceView(async () => {
        calls++;
        return { ...fixture(), locationId: id(99) };
      }, expected),
    ).rejects.toThrow();
    expect(calls).toBe(1);
  });
});

const draft = (): ExpenseDraft => ({
  version: 1,
  tenantId: id(1),
  locationId: id(2),
  actorId: id(3),
  requestId: id(4),
  date: "2026-07-02",
  category: "supplies",
  amountPence: 1200,
  note: "Packaging",
});
function storage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}
describe("manual expense recovery", () => {
  test("retains exactly one actor/kitchen-bound immutable draft across reload and lost response", () => {
    const s = storage(),
      d = draft();
    saveExpenseDraft(s, d);
    saveExpenseDraft(s, d);
    expect(readExpenseDraft(s, d)).toEqual(d);
    expect(readExpenseDraft(s, { ...d, actorId: id(9) })).toBeNull();
    expect(readExpenseDraft(s, { ...d, locationId: id(9) })).toBeNull();
    expect(() => saveExpenseDraft(s, { ...d, requestId: id(9) })).toThrow();
    expect(() => saveExpenseDraft(s, { ...d, amountPence: 1201 })).toThrow();
    expect(() => clearExpenseDraft(s, { ...d, requestId: id(9) })).toThrow();
  });
  test("requires confirmed matching result and preserves unresolved and corrupt requests", () => {
    const d = draft();
    const result = {
      version: 1,
      tenantId: d.tenantId,
      locationId: d.locationId,
      requestId: d.requestId,
      state: "recorded",
      expense: {
        expenseId: id(8),
        date: d.date,
        category: d.category,
        amountPence: d.amountPence,
        note: d.note,
      },
    };
    expect(parseExpenseResult(result, d).expense?.expenseId).toBe(id(8));
    for (const r of [
      { ...result, requestId: id(9) },
      { ...result, state: "closed" },
      { ...result, expense: null },
      { ...result, expense: { ...result.expense, amountPence: 1201 } },
    ])
      expect(() => parseExpenseResult(r, d)).toThrow();
    expect(parseExpenseResult({ ...result, state: "not_recorded", expense: null }, d).state).toBe(
      "not_recorded",
    );
    const s = storage();
    s.setItem(expenseRecoveryKey(d), "invalid-json");
    expect(() => readExpenseDraft(s, d)).toThrow();
    expect(s.getItem(expenseRecoveryKey(d))).toBe("invalid-json");
  });
  test("storage failures prevent a new send and confirmed clearance checks ownership", () => {
    const d = draft(),
      s = storage();
    expect(() => saveExpenseDraft({ ...s, setItem: () => {} }, d)).toThrow();
    saveExpenseDraft(s, d);
    expect(() => clearExpenseDraft({ ...s, removeItem: () => {} }, d)).toThrow();
    clearExpenseDraft(s, d);
    expect(readExpenseDraft(s, d)).toBeNull();
  });
});
