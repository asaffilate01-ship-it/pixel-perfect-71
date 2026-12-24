import type { FinanceReport } from "@/lib/mealdeck-finance-report";
import "./counter-tools.css";

export function ClosingReport({ report, today }: { report: FinanceReport; today: () => void }) {
  const day = report.periodFrom === report.periodTo;
  const issues =
    report.paidReviewOrders > 0 || report.pending.orders > 0 || report.expenses.truncated;
  const currency = (v: number) =>
    (v / 100).toLocaleString("en-GB", { style: "currency", currency: "GBP" });
  function download() {
    const lines = [
      ["MealDeck management snapshot", "GBP pence"],
      ["Kitchen", report.locationId],
      ["Generated", report.generatedAt],
      ["Time zone", report.timeZone],
      ["From", report.periodFrom],
      ["Through", report.periodTo],
      ["Paid orders", report.paid.orders],
      ["Gross", report.paid.grossPence],
      ["Paid for review", report.paidReviewOrders],
      ["Recorded refunds", report.recordedRefundsPence],
      ["Pending orders", report.pending.orders],
      ["Pending value", report.pending.valuePence],
      ["Expenses", report.expenses.totalPence],
      ["Expense list truncated", String(report.expenses.truncated)],
      ["Reconciled", "No"],
      ["Date", "Paid orders", "Gross pence"],
      ...report.daily.map((d) => [d.date, d.orders, d.grossPence]),
    ];
    const url = URL.createObjectURL(
      new Blob([lines.map((row) => row.join(",")).join("\r\n")], { type: "text/csv" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "mealdeck-" + report.periodFrom + "-" + report.periodTo + ".csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  return (
    <details className="md-counter">
      <summary>
        {day ? "Daily close review" : "Trading period review"} · {report.paid.orders} paid ·{" "}
        {currency(report.paid.grossPence)}
      </summary>
      <p>
        {report.periodFrom} – {report.periodTo} · London time. Recorded refunds{" "}
        {currency(report.recordedRefundsPence)} · expenses {currency(report.expenses.totalPence)}.
      </p>
      {issues && (
        <p role="status">
          Check {report.paidReviewOrders} paid orders for review and {report.pending.orders} pending
          orders. {report.expenses.truncated && "Expense details are truncated."}
        </p>
      )}
      <p>
        Compare against the drawer and card settlements. This snapshot does not close the books or
        calculate VAT.
      </p>
      <button type="button" onClick={today}>
        Select today
      </button>
      <button type="button" onClick={download}>
        Download summary CSV
      </button>
    </details>
  );
}
