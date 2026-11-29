import { z } from "zod";
import type { OpsExpense, OpsFinance } from "./mealdeck-ops-types";

const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const time = new Date(value + "T00:00:00Z");
    return Number.isFinite(time.getTime()) && time.toISOString().slice(0, 10) === value;
  });
const timestamp = z.string().datetime({ offset: true });
export const EXPENSE_CATEGORIES = [
  "labour",
  "rent",
  "utilities",
  "marketing",
  "packaging",
  "supplies",
  "software",
  "repair",
  "transport",
  "other",
] as const;
export const expenseDetailsSchema = z
  .object({
    date,
    category: z.enum(EXPENSE_CATEGORIES),
    amountPence: z.number().int().min(1).max(1_000_000_000),
    note: z
      .string()
      .max(300)
      // Reject control characters in new single-line notes, matching the writer.
      // eslint-disable-next-line no-control-regex
      .refine((value) => !/[\u0000-\u001f\u007f-\u009f]/u.test(value)),
  })
  .strict();
// Historical expense notes may contain line breaks or up to 300 Unicode code
// points. Preserve their escaped display text without applying new-entry rules.
const savedNote = z
  .string()
  .max(600)
  .refine((value) => [...value].length <= 300);
export const expenseSchema = expenseDetailsSchema
  .extend({ expenseId: z.uuid(), note: savedNote })
  .strict();
export type FinanceExpense = z.infer<typeof expenseSchema>;
export type ExpenseDetails = z.infer<typeof expenseDetailsSchema>;
export type FinanceScope = { tenantId: string; locationId: string };
export type FinancePeriod = FinanceScope & { periodFrom: string; periodTo: string };
const paid = z.object({ orders: count, grossPence: count }).strict();
const reportSchema = z
  .object({
    version: z.literal(1),
    tenantId: z.uuid(),
    locationId: z.uuid(),
    periodFrom: date,
    periodTo: date,
    timeZone: z.literal("Europe/London"),
    currency: z.literal("GBP"),
    generatedAt: timestamp,
    paid,
    daily: z.array(paid.extend({ date }).strict()).max(94),
    paidReviewOrders: count,
    pending: z
      .object({
        orders: count,
        valuePence: count,
        unresolvedOrders: count,
        unresolvedValuePence: count,
        deadlinePassedOrders: count,
        deadlinePassedValuePence: count,
        reviewOrders: count,
        reviewValuePence: count,
      })
      .strict(),
    recordedRefundsPence: count,
    expenses: z
      .object({
        count,
        totalPence: count,
        limit: z.literal(500),
        truncated: z.boolean(),
        rows: z.array(expenseSchema).max(500),
        categories: z
          .array(
            z
              .object({ category: z.enum(EXPENSE_CATEGORIES), amountPence: count, entries: count })
              .strict(),
          )
          .max(10),
      })
      .strict(),
    evidence: z
      .object({
        bankSettlementVerified: z.literal(false),
        vatCalculated: z.literal(false),
        actualCogsCalculated: z.literal(false),
        reconciled: z.literal(false),
      })
      .strict(),
  })
  .strict();
export type FinanceReport = z.infer<typeof reportSchema>;
export type FinanceView =
  | { kind: "current"; report: FinanceReport }
  | {
      kind: "legacy";
      summary: OpsFinance;
      expenses: OpsExpense[];
    };
const invalid = () =>
  new Error(
    "The financial report could not be verified for this kitchen and period. Refresh to try again.",
  );
const sum = (values: number[]) => {
  const result = values.reduce((a, b) => a + b, 0);
  return Number.isSafeInteger(result) ? result : Number.NaN;
};
const samePeriod = (actual: { periodFrom: string; periodTo: string }, expected: FinancePeriod) =>
  actual.periodFrom === expected.periodFrom && actual.periodTo === expected.periodTo;

export function londonBusinessDate(at = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);
  const read = (type: string) => parts.find((part) => part.type === type)!.value;
  return read("year") + "-" + read("month") + "-" + read("day");
}

export function newExpenseDateBounds(at = new Date()) {
  const latest = new Date(londonBusinessDate(at) + "T12:00:00Z");
  latest.setUTCDate(latest.getUTCDate() + 31);
  return { min: "2000-01-01", max: latest.toISOString().slice(0, 10) };
}

/** Validate a new entry before persisting recovery. Saved requests use their
 * original details and remain recoverable after this entry window changes. */
export function parseNewExpenseDetails(value: unknown, at = new Date()): ExpenseDetails {
  const result = expenseDetailsSchema.safeParse(value);
  const bounds = newExpenseDateBounds(at);
  if (!result.success)
    throw new Error("Enter a valid date, positive amount and note of up to 300 characters.");
  if (result.data.date < bounds.min || result.data.date > bounds.max)
    throw new Error(`Choose an expense date from ${bounds.min} to ${bounds.max}, using UK dates.`);
  return result.data;
}

export function parseFinanceReport(
  value: unknown,
  expected: FinancePeriod,
  now = Date.now(),
): FinanceReport {
  const parsed = reportSchema.safeParse(value);
  if (!parsed.success) throw invalid();
  const r = parsed.data;
  const generated = Date.parse(r.generatedAt);
  const length = (Date.parse(r.periodTo) - Date.parse(r.periodFrom)) / 86_400_000;
  const p = r.pending,
    e = r.expenses;
  if (
    r.tenantId !== expected.tenantId ||
    r.locationId !== expected.locationId ||
    !samePeriod(r, expected) ||
    length < 0 ||
    length > 93 ||
    !Number.isFinite(now) ||
    generated > now + 30_000 ||
    generated < now - 300_000 ||
    r.paidReviewOrders > r.paid.orders ||
    p.orders !== p.unresolvedOrders + p.deadlinePassedOrders + p.reviewOrders ||
    p.valuePence !== p.unresolvedValuePence + p.deadlinePassedValuePence + p.reviewValuePence ||
    sum(r.daily.map((row) => row.orders)) !== r.paid.orders ||
    sum(r.daily.map((row) => row.grossPence)) !== r.paid.grossPence ||
    r.daily.some(
      (row, i) =>
        row.date < r.periodFrom ||
        row.date > r.periodTo ||
        (i > 0 && row.date <= r.daily[i - 1]!.date),
    ) ||
    e.truncated !== e.count > e.limit ||
    e.rows.length !== Math.min(e.count, e.limit) ||
    new Set(e.rows.map((row) => row.expenseId)).size !== e.rows.length ||
    e.rows.some((row) => row.date < r.periodFrom || row.date > r.periodTo) ||
    new Set(e.categories.map((row) => row.category)).size !== e.categories.length ||
    sum(e.categories.map((row) => row.entries)) !== e.count ||
    sum(e.categories.map((row) => row.amountPence)) !== e.totalPence ||
    (e.truncated
      ? sum(e.rows.map((row) => row.amountPence)) > e.totalPence
      : sum(e.rows.map((row) => row.amountPence)) !== e.totalPence)
  )
    throw invalid();
  return r;
}

const legacySummary = z
  .object({
    periodFrom: date,
    periodTo: date,
    recordedPaidGrossPence: count,
    recordedPaidOrders: count,
    pendingOrderCount: count,
    pendingOrderValuePence: count,
    settledHiveRefundsPence: count,
    recordedManualExpensesPence: count,
    unreconciled: z.boolean(),
    vatCalculated: z.boolean(),
    actualCogsCalculated: z.boolean(),
    bankSettlementVerified: z.boolean(),
  })
  .strict();
const legacyExpenses = z
  .array(
    z
      .object({
        expense_id: z.uuid(),
        occurred_on: date,
        category: z.enum(EXPENSE_CATEGORIES),
        amount_pence: z.number().int().min(1).max(1_000_000_000),
        note: savedNote,
      })
      .strict(),
  )
  .max(500);
export type FinanceRpc = (name: string, args: Record<string, unknown>) => Promise<unknown>;

/** Only missing setup permits the visibly labelled legacy read. Malformed,
 * wrong-scope, expired-session and permission errors never downgrade authority. */
export async function loadFinanceView(
  rpc: FinanceRpc,
  expected: FinancePeriod,
): Promise<FinanceView> {
  const args = {
    p_tenant: expected.tenantId,
    p_location: expected.locationId,
    p_from: expected.periodFrom,
    p_to: expected.periodTo,
  };
  let raw: unknown;
  try {
    raw = await rpc("mealdeck_ops_finance_report", args);
  } catch (error) {
    if (!error || typeof error !== "object" || !("code" in error) || error.code !== "unconfigured")
      throw error;
    const [summaryRaw, expensesRaw] = await Promise.all([
      rpc("mealdeck_ops_finance_summary", args),
      rpc("mealdeck_ops_expense_list", args),
    ]);
    const summary = legacySummary.safeParse(summaryRaw),
      expenses = legacyExpenses.safeParse(expensesRaw);
    if (
      !summary.success ||
      !expenses.success ||
      !samePeriod(summary.data, expected) ||
      expenses.data.some(
        (row) => row.occurred_on < expected.periodFrom || row.occurred_on > expected.periodTo,
      )
    )
      throw invalid();
    return { kind: "legacy", summary: summary.data, expenses: expenses.data };
  }
  return { kind: "current", report: parseFinanceReport(raw, expected) };
}
