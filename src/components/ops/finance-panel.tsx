import { useEffect, useRef, useState } from "react";
import { AlertCircle, ReceiptText, RefreshCcw, ShieldCheck } from "lucide-react";
import { opsRpc } from "@/lib/mealdeck-ops-browser";
import { penceToPounds, poundsToPence, recordedAverageOrderPence } from "@/lib/mealdeck-ops-math";
import {
  EXPENSE_CATEGORIES,
  londonBusinessDate,
  newExpenseDateBounds,
  parseNewExpenseDetails,
  type FinanceView,
  type FinanceExpense,
} from "@/lib/mealdeck-finance-report";
import {
  clearExpenseDraft,
  parseExpenseResult,
  readExpenseDraft,
  saveExpenseDraft,
  type ExpenseDraft,
} from "@/lib/mealdeck-expense-recovery";
import type { OpsPermission } from "@/lib/mealdeck-ops-access";

const card = "md-ops-card p-5";
const input = "md-ops-field";
type Props = {
  tenantId: string;
  locationId: string;
  staffUserId: string;
  finance: FinanceView | null;
  can: (permission: OpsPermission) => boolean;
  reload: () => Promise<void>;
  notice: (value: string) => void;
};

export function OpsFinancePanel(props: Props) {
  const { finance, can } = props;
  const r = finance?.kind === "current" ? finance.report : null;
  const legacy = finance?.kind === "legacy" ? finance.summary : null;
  const paidOrders = r?.paid.orders ?? legacy?.recordedPaidOrders;
  const paidGross = r?.paid.grossPence ?? legacy?.recordedPaidGrossPence;
  const expenses: FinanceExpense[] =
    r?.expenses.rows ??
    (finance?.kind === "legacy"
      ? finance.expenses.map((e) => ({
          expenseId: e.expense_id,
          date: e.occurred_on,
          category: e.category as FinanceExpense["category"],
          amountPence: e.amount_pence,
          note: e.note,
        }))
      : []);
  const metrics = [
    ["Recorded paid orders", paidOrders === undefined ? "—" : String(paidOrders)],
    ["Recorded gross paid", penceToPounds(paidGross)],
    [
      "Recorded average order",
      penceToPounds(
        paidOrders === undefined || paidGross === undefined
          ? null
          : recordedAverageOrderPence(paidGross, paidOrders),
      ),
    ],
    ["Recorded refunds", penceToPounds(r?.recordedRefundsPence ?? legacy?.settledHiveRefundsPence)],
    ["Pending order value", penceToPounds(r?.pending.valuePence ?? legacy?.pendingOrderValuePence)],
    [
      "Recorded operating expenses",
      penceToPounds(r?.expenses.totalPence ?? legacy?.recordedManualExpensesPence),
    ],
  ];
  return (
    <div className="space-y-5">
      <section className={card}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-xl font-black">Financials</h2>
            <p className="mt-1 text-sm md-ops-muted">
              Recorded sales, refund activity and operating expenses for this kitchen.
            </p>
          </div>
          {r && (
            <p className="rounded-xl md-ops-soft px-3 py-2 text-sm font-semibold">
              {r.periodFrom} to {r.periodTo} · UK dates
            </p>
          )}
        </div>
        {legacy && (
          <p
            role="status"
            className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"
          >
            The updated finance report needs database setup. These are the existing recorded
            figures; their reporting timezone and expense-list completeness are not verified. Safe
            expense entry is available after setup.
          </p>
        )}
        <p className="mt-3 text-sm md-ops-muted">
          {r
            ? "Dates use Europe/London, including daylight saving. Gross is the original value of orders with a recorded paid timestamp. Refunds are counted on the date their refund record was received, which may be a different period. Marketplace payouts remain outside this direct-order report."
            : "Select a reporting period to review the available records."}
        </p>
      </section>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {metrics.map(([label, value]) => (
          <section key={label} className={card}>
            <p className="text-sm font-semibold md-ops-muted">{label}</p>
            <p className="mt-3 text-2xl font-black">{value}</p>
          </section>
        ))}
      </div>
      {r && (
        <section className={card}>
          <h3 className="text-lg font-black">Payments to review</h3>
          <p className="mt-1 text-sm md-ops-muted">
            Unpaid orders created in this period. These values are not sales or money owed by the
            customer.
          </p>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            {[
              ["Unresolved", r.pending.unresolvedOrders, r.pending.unresolvedValuePence],
              [
                "Checkout deadline passed",
                r.pending.deadlinePassedOrders,
                r.pending.deadlinePassedValuePence,
              ],
              ["On hold", r.pending.reviewOrders, r.pending.reviewValuePence],
            ].map(([name, orders, pence]) => (
              <div key={name} className="rounded-xl border md-ops-border p-4">
                <p className="font-semibold">{name}</p>
                <p className="mt-2 text-xl font-black">{penceToPounds(Number(pence))}</p>
                <p className="mt-1 text-sm md-ops-muted">{orders} orders</p>
              </div>
            ))}
          </div>
          <p className="mt-3 text-sm md-ops-muted">
            A checkout deadline does not prove provider cancellation. Original payment checks and
            recovery remain available.{" "}
            {r.paidReviewOrders > 0 &&
              `${r.paidReviewOrders} recorded paid orders also have a saved hold or refund flag; their original gross remains in the paid total.`}
          </p>
        </section>
      )}
      <section
        className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950"
        aria-label="Financial evidence status"
      >
        <div className="flex items-start gap-2">
          <ShieldCheck className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
          <div>
            <h3 className="font-bold">Recorded figures awaiting reconciliation</h3>
            <p className="mt-1">
              Bank settlement, VAT, actual ingredient consumption, provider fees and payroll
              accruals are not verified here. Manual expenses may be incomplete. These figures do
              not establish profit or a tax return.
            </p>
          </div>
        </div>
      </section>
      <div className="grid gap-5 xl:grid-cols-[1.4fr_1fr]">
        <section className={card}>
          <h3 className="text-lg font-black">Recorded operating expenses</h3>
          {r && (
            <p className="mt-1 text-sm md-ops-muted">
              {r.expenses.count} records · {penceToPounds(r.expenses.totalPence)} across the full
              period.
            </p>
          )}
          {(r?.expenses.truncated || legacy) && (
            <p role="status" className="mt-3 rounded-xl md-ops-wash p-3 text-sm">
              {r
                ? `Showing the latest ${r.expenses.rows.length} of ${r.expenses.count} expense records. The total and category breakdown include all ${r.expenses.count}. Narrow the date range to inspect older records.`
                : "The existing expense list returns at most 500 records. Its total may include additional records that are not shown."}
            </p>
          )}
          {r && r.expenses.categories.length > 0 && (
            <dl className="mt-4 grid grid-cols-2 gap-2">
              {r.expenses.categories.map((row) => (
                <div key={row.category} className="rounded-lg md-ops-wash p-3">
                  <dt className="text-sm capitalize">
                    {row.category} · {row.entries}
                  </dt>
                  <dd className="mt-1 font-bold">{penceToPounds(row.amountPence)}</dd>
                </div>
              ))}
            </dl>
          )}
          <div
            className="mt-4 overflow-x-auto rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700"
            role="region"
            aria-label="Recorded expense rows"
            tabIndex={0}
          >
            <table className="min-w-full text-sm">
              <caption className="sr-only">
                Recorded expenses for the selected reporting period
              </caption>
              <thead className="text-left md-ops-muted">
                <tr>
                  {["Date", "Category", "Amount", "Note"].map((label) => (
                    <th key={label} scope="col" className="px-3 py-3">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {expenses.map((row) => (
                  <tr key={row.expenseId} className="border-t md-ops-divider">
                    <td className="whitespace-nowrap px-3 py-3">{row.date}</td>
                    <td className="px-3 py-3 capitalize">{row.category}</td>
                    <td className="whitespace-nowrap px-3 py-3 font-semibold">
                      {penceToPounds(row.amountPence)}
                    </td>
                    <td className="min-w-40 break-words px-3 py-3">{row.note || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {expenses.length === 0 && (
            <p className="md-ops-empty mt-4 p-5 text-sm">
              {finance
                ? "No manual expenses recorded for this period."
                : "Expense records are not available yet."}
            </p>
          )}
        </section>
        {can("finance.manage") && (
          <ExpenseCapture
            key={props.tenantId + ":" + props.locationId + ":" + props.staffUserId}
            {...props}
            enabled={r !== null}
          />
        )}
      </div>
    </div>
  );
}

function ExpenseCapture({
  tenantId,
  locationId,
  staffUserId,
  enabled,
  reload,
  notice,
}: Props & { enabled: boolean }) {
  const scope = { tenantId, locationId, actorId: staffUserId };
  const dateBounds = newExpenseDateBounds();
  const [date, setDate] = useState(londonBusinessDate());
  const [category, setCategory] = useState<(typeof EXPENSE_CATEGORIES)[number]>("supplies");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [pending, setPending] = useState<ExpenseDraft | null>(null);
  const [booted, setBooted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [storageBlocked, setStorageBlocked] = useState(false);
  const active = useRef(false),
    submitting = useRef(false);

  async function run(draft: ExpenseDraft, action: "record" | "status" | "close") {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      if (action === "record") {
        saveExpenseDraft(window.sessionStorage, draft);
        setPending(draft);
      }
      const raw =
        action === "record"
          ? await opsRpc("mealdeck_ops_record_expense_v2", {
              p_tenant: tenantId,
              p_location: locationId,
              p_request: draft.requestId,
              p_date: draft.date,
              p_category: draft.category,
              p_amount_pence: draft.amountPence,
              p_note: draft.note,
            })
          : await opsRpc("mealdeck_ops_expense_request_status", {
              p_tenant: tenantId,
              p_location: locationId,
              p_request: draft.requestId,
              p_close: action === "close",
            });
      const result = parseExpenseResult(raw, draft);
      if (!active.current) return;
      if (result.state === "not_recorded") {
        setMessage(
          "No expense is recorded for this request yet. Retry this same request, or close it before editing the details.",
        );
      } else {
        clearExpenseDraft(window.sessionStorage, draft);
        setPending(null);
        setAmount("");
        setNote("");
        const text =
          result.state === "recorded"
            ? "Expense recorded once. It remains an unreconciled operating record."
            : "The unused request is closed. No expense was created for it.";
        setMessage(text);
        notice(text);
        if (result.state === "recorded") {
          try {
            await reload();
          } catch {
            setMessage(text + " Refresh the report to see the updated figures.");
          }
        }
      }
    } catch (reason) {
      if (active.current) {
        setError(
          reason instanceof Error
            ? reason.message
            : "The expense result is unknown. Keep this saved request and check it again.",
        );
        try {
          setPending(readExpenseDraft(window.sessionStorage, scope));
        } catch {
          setStorageBlocked(true);
        }
      }
    } finally {
      submitting.current = false;
      if (active.current) setBusy(false);
    }
  }
  useEffect(() => {
    active.current = true;
    try {
      const saved = readExpenseDraft(window.sessionStorage, scope);
      setPending(saved);
      setBooted(true);
      if (saved) void run(saved, "status");
    } catch (reason) {
      setStorageBlocked(true);
      setError(
        reason instanceof Error
          ? reason.message
          : "Expense recovery is unavailable on this device.",
      );
    }
    return () => {
      active.current = false;
    };
    // This child is remounted for every actor/kitchen change. Mount only checks
    // the saved attempt; it never resubmits the expense automatically.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <section className={card} aria-busy={busy}>
      <h3 className="flex items-center gap-2 text-lg font-black">
        <ReceiptText className="size-5" aria-hidden="true" />
        Record an expense
      </h3>
      <p className="mt-1 text-sm md-ops-muted">
        An internal operating record. Recording an expense does not send a payment or post to a bank
        or tax account.
      </p>
      {pending ? (
        <div className="mt-4 space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950">
          <h4 className="font-bold">Saved expense awaiting confirmation</h4>
          <p className="text-sm">
            {pending.date} · {pending.category} · <b>{penceToPounds(pending.amountPence)}</b>
          </p>
          {pending.note && <p className="break-words text-sm">{pending.note}</p>}
          <p className="text-sm">
            Keep this tab open until resolved. Every retry uses the original request, so it cannot
            record the same request twice.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="md-ops-button md-ops-secondary"
              disabled={busy || storageBlocked}
              onClick={() => void run(pending, "status")}
            >
              <RefreshCcw className="size-4" aria-hidden="true" />
              Check saved request
            </button>
            <button
              type="button"
              className="md-ops-button md-ops-primary"
              disabled={busy || storageBlocked || !enabled}
              onClick={() => void run(pending, "record")}
            >
              Retry same expense
            </button>
            <button
              type="button"
              className="md-ops-button md-ops-secondary"
              disabled={busy || storageBlocked}
              onClick={() => void run(pending, "close")}
            >
              Close unused request
            </button>
          </div>
        </div>
      ) : (
        <form
          className="mt-4 space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy || submitting.current || !enabled || !booted || storageBlocked) return;
            try {
              const details = parseNewExpenseDetails({
                date,
                category,
                amountPence: poundsToPence(amount),
                note: note.trim(),
              });
              void run(
                { ...details, ...scope, version: 1, requestId: crypto.randomUUID() },
                "record",
              );
            } catch (reason) {
              setError(reason instanceof Error ? reason.message : "Check the expense details.");
            }
          }}
        >
          {!enabled && (
            <p className="rounded-xl md-ops-wash p-3 text-sm">
              Safe expense entry needs the updated finance database setup.
            </p>
          )}
          <label className="block text-sm font-semibold">
            Date
            <input
              type="date"
              className={input + " mt-2"}
              value={date}
              min={dateBounds.min}
              max={dateBounds.max}
              required
              onChange={(event) => setDate(event.target.value)}
            />
          </label>
          <label className="block text-sm font-semibold">
            Category
            <select
              className={input + " mt-2"}
              value={category}
              onChange={(event) => setCategory(event.target.value as typeof category)}
            >
              {EXPENSE_CATEGORIES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm font-semibold">
            Amount (£)
            <input
              inputMode="decimal"
              className={input + " mt-2"}
              value={amount}
              required
              onChange={(event) => setAmount(event.target.value)}
            />
          </label>
          <label className="block text-sm font-semibold">
            Reference / note
            <input
              className={input + " mt-2"}
              value={note}
              maxLength={300}
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
          <button
            type="submit"
            className="md-ops-button md-ops-primary"
            disabled={busy || !booted || !enabled || storageBlocked}
          >
            Save expense
          </button>
        </form>
      )}
      {message && (
        <p role="status" className="mt-3 text-sm">
          {message}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="mt-3 flex items-start gap-2 rounded-xl bg-red-50 p-3 text-sm text-red-800"
        >
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {error}
        </p>
      )}
    </section>
  );
}
