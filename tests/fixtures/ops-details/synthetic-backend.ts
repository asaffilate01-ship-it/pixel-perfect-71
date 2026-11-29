import {
  emptyFoodDocument,
  type OpsFoodInformation,
} from "../../../src/lib/mealdeck-food-information";
import { londonBusinessDate, type FinanceReport } from "../../../src/lib/mealdeck-finance-report";
import type { FoodReviewHistoryEntry } from "../../../src/lib/mealdeck-food-review-history";
import {
  syntheticCapture,
  syntheticHistoryPage,
  syntheticReviewContext,
  syntheticSource,
} from "../food-review/synthetic-sources";

export const fixtureId = (n: number) => "23000000-0000-4000-8000-" + String(n).padStart(12, "0");
export const scope = {
  tenantId: fixtureId(1),
  locationId: fixtureId(2),
  actorId: fixtureId(3),
  itemId: fixtureId(4),
};
const key = "mealdeck-synthetic-ops-details-ledger";
type Expense = FinanceReport["expenses"]["rows"][number];
type Ledger = {
  food: OpsFoodInformation;
  expenses: Record<string, Expense>;
  closed: string[];
  recordCalls: number;
  statusCalls: number;
  sourceVersion: number;
  foodHistory: FoodReviewHistoryEntry[];
};
const initial = (): Ledger => ({
  food: {
    itemId: scope.itemId,
    itemName: "Synthetic kitchen dish",
    revision: 0,
    basis: "a".repeat(32),
    status: "unreviewed",
    document: emptyFoodDocument(),
    reviewedAt: null,
    updatedAt: null,
  },
  expenses: {},
  closed: [],
  recordCalls: 0,
  statusCalls: 0,
  sourceVersion: 0,
  foodHistory: [],
});
const ledger: Ledger = JSON.parse(sessionStorage.getItem(key) ?? "null") ?? initial();
ledger.foodHistory ??= [];
let revision = 0;
let loseExpenseReply = false;
let failExpenseBeforeSave = false;
const listeners = new Set<() => void>();
const changed = () => {
  sessionStorage.setItem(key, JSON.stringify(ledger));
  revision++;
  for (const listener of listeners) listener();
};
export const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const snapshot = () => revision;
export const foodRecord = () => ledger.food;
export const recordedExpenses = () => Object.keys(ledger.expenses).length;
export const recordCalls = () => ledger.recordCalls;
export const statusCalls = () => ledger.statusCalls;
export const productSourceVersion = () => String(ledger.sourceVersion);
export function simulateLostExpenseReply() {
  loseExpenseReply = true;
}
export function simulateFailedExpenseSave() {
  failExpenseBeforeSave = true;
}
export function simulateConcurrentFoodChange() {
  ledger.food = {
    ...ledger.food,
    revision: ledger.food.revision + 1,
    status: ledger.food.reviewedAt ? "reviewed" : "unreviewed",
    updatedAt: new Date().toISOString(),
  };
  ledger.foodHistory.push(
    syntheticCapture(ledger.food, syntheticSource(ledger.food, ledger.sourceVersion)),
  );
  changed();
}
export function simulateProductSourceChange() {
  ledger.sourceVersion++;
  ledger.food = {
    ...ledger.food,
    basis: (ledger.sourceVersion % 16).toString(16).repeat(32),
    status: ledger.food.reviewedAt ? "needs_review" : "unreviewed",
  };
  changed();
}
export class OpsRequestError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
export async function opsRpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  if (args.p_tenant !== scope.tenantId || args.p_location !== scope.locationId)
    throw new OpsRequestError("forbidden", "The synthetic kitchen does not match.");
  if (name === "mealdeck_ops_food_information") return structuredClone(ledger.food) as T;
  if (name === "mealdeck_ops_food_review_context")
    return syntheticReviewContext(
      scope,
      ledger.food,
      syntheticSource(ledger.food, ledger.sourceVersion),
      ledger.foodHistory,
    ) as T;
  if (name === "mealdeck_ops_food_review_history")
    return syntheticHistoryPage(
      scope,
      ledger.foodHistory,
      args.p_before_revision as number | null,
      Number(args.p_limit),
    ) as T;
  if (name === "mealdeck_ops_save_food_information_checked") {
    if (
      args.p_expected_revision !== ledger.food.revision ||
      args.p_expected_basis !== ledger.food.basis
    )
      throw new OpsRequestError("conflict", "This food information changed on another screen.");
    const reviewed = args.p_reviewed === true;
    ledger.food = {
      ...ledger.food,
      document: structuredClone(args.p_document) as OpsFoodInformation["document"],
      revision: ledger.food.revision + 1,
      status: reviewed ? "reviewed" : "unreviewed",
      reviewedAt: reviewed ? new Date().toISOString() : null,
      updatedAt: new Date().toISOString(),
    };
    ledger.foodHistory.push(
      syntheticCapture(ledger.food, syntheticSource(ledger.food, ledger.sourceVersion)),
    );
    changed();
    return structuredClone(ledger.food) as T;
  }
  const requestId = String(args.p_request);
  if (name === "mealdeck_ops_record_expense_v2") {
    ledger.recordCalls++;
    if (failExpenseBeforeSave) {
      failExpenseBeforeSave = false;
      changed();
      throw new OpsRequestError(
        "unavailable",
        "Synthetic connection stopped before the expense was recorded.",
      );
    }
    if (ledger.closed.includes(requestId))
      throw new OpsRequestError("conflict", "The unused request was closed.");
    ledger.expenses[requestId] ??= {
      expenseId: fixtureId(100 + recordedExpenses()),
      date: String(args.p_date),
      category: args.p_category as Expense["category"],
      amountPence: Number(args.p_amount_pence),
      note: String(args.p_note),
    };
    changed();
    if (loseExpenseReply) {
      loseExpenseReply = false;
      throw new OpsRequestError(
        "unavailable",
        "Synthetic connection lost after the expense was recorded. Check the saved request.",
      );
    }
  } else if (name === "mealdeck_ops_expense_request_status") {
    ledger.statusCalls++;
    if (args.p_close && !ledger.expenses[requestId] && !ledger.closed.includes(requestId)) {
      ledger.closed.push(requestId);
    }
    changed();
  } else throw new Error("Unexpected synthetic RPC: " + name);
  return {
    version: 1,
    tenantId: scope.tenantId,
    locationId: scope.locationId,
    requestId,
    state: ledger.expenses[requestId]
      ? "recorded"
      : ledger.closed.includes(requestId)
        ? "closed"
        : "not_recorded",
    expense: ledger.expenses[requestId] ?? null,
  } as T;
}

export function financeReport(): FinanceReport {
  const day = londonBusinessDate();
  const rows = [
    {
      expenseId: fixtureId(90),
      date: day,
      category: "rent" as const,
      amountPence: 10000,
      note: "Synthetic kitchen rent reference",
    },
    {
      expenseId: fixtureId(91),
      date: day,
      category: "supplies" as const,
      amountPence: 1250,
      note: "Synthetic packaging and preparation supplies",
    },
    ...Object.values(ledger.expenses),
  ];
  const categories = [...new Set(rows.map((row) => row.category))].map((category) => ({
    category,
    amountPence: rows
      .filter((row) => row.category === category)
      .reduce((sum, row) => sum + row.amountPence, 0),
    entries: rows.filter((row) => row.category === category).length,
  }));
  return {
    version: 1,
    tenantId: scope.tenantId,
    locationId: scope.locationId,
    periodFrom: day,
    periodTo: day,
    generatedAt: new Date().toISOString(),
    timeZone: "Europe/London",
    currency: "GBP",
    paid: { orders: 3, grossPence: 4899 },
    daily: [{ date: day, orders: 3, grossPence: 4899 }],
    paidReviewOrders: 1,
    recordedRefundsPence: 499,
    pending: {
      orders: 3,
      valuePence: 3000,
      unresolvedOrders: 1,
      unresolvedValuePence: 1000,
      deadlinePassedOrders: 1,
      deadlinePassedValuePence: 1000,
      reviewOrders: 1,
      reviewValuePence: 1000,
    },
    expenses: {
      rows,
      count: rows.length,
      totalPence: rows.reduce((sum, row) => sum + row.amountPence, 0),
      limit: 500,
      truncated: false,
      categories,
    },
    evidence: {
      bankSettlementVerified: false,
      vatCalculated: false,
      actualCogsCalculated: false,
      reconciled: false,
    },
  };
}
