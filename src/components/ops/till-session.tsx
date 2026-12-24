import { useEffect, useState } from "react";
import { z } from "zod";
import { cashEvent, fromPounds, reconcile, type Shift } from "@/lib/counter-service";
import type { CashOrder } from "@/lib/mealdeck-cash-orders";
import "./counter-tools.css";
const penny = z.number().int().min(0).max(100000000);
const schema = z.object({
  opened: z.number().int().positive(),
  float: penny,
  sales: z.record(z.uuid(), penny),
  movements: z.array(z.object({ type: z.enum(["in", "out", "refund"]), amount: penny })).max(500),
});
const money = (n: number) =>
  new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(n / 100);
export function TillSession({
  scope,
  result,
  blocked,
}: {
  scope: string;
  result: CashOrder | null;
  blocked: boolean;
}) {
  const key = "md-till-v1:" + scope;
  const [shift, set] = useState<Shift | null>(null);
  const [amount, input] = useState("");
  const [count, counted] = useState("");
  const [issue, warn] = useState("");
  const [loaded, ready] = useState(false);
  const [review, show] = useState(false);
  useEffect(() => {
    try {
      const data = sessionStorage.getItem(key);
      set(data ? schema.parse(JSON.parse(data)) : null);
      ready(true);
    } catch {
      warn("Cannot read this shift. Check against the cash ledger before continuing.");
    }
  }, [key]);
  useEffect(() => {
    if (loaded && result) set((s) => (s ? cashEvent(s, result) : null));
  }, [loaded, result]);
  useEffect(() => {
    if (!loaded) return;
    try {
      if (shift) sessionStorage.setItem(key, JSON.stringify(shift));
      else sessionStorage.removeItem(key);
      warn("");
    } catch {
      warn("Storage unavailable. Do not use this count for closing.");
    }
  }, [key, loaded, shift]);
  const value = fromPounds(amount);
  const actual = fromPounds(count);
  const report = shift && actual !== null ? reconcile(shift, actual) : null;
  function exportCount() {
    if (!shift || !report) return;
    const rows = [
      "MealDeck local till count,GBP pence",
      "Opened UTC," + new Date(shift.opened).toISOString(),
      "Counted UTC," + new Date().toISOString(),
      "Sales count," + Object.keys(shift.sales).length,
      ...Object.entries(report).map(([k, v]) => k + "," + v),
    ];
    const url = URL.createObjectURL(new Blob([rows.join("\r\n")], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "till-count-" + shift.opened + ".csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  return (
    <details className="md-counter">
      <summary>
        {shift
          ? "Till open · " + Object.keys(shift.sales).length + " cash sales"
          : "Open till count"}
      </summary>
      <p>
        For this staff tab only. Check the official ledger for other sales and refunds. Export
        before closing the tab.
      </p>
      {issue && <p role="alert">{issue}</p>}
      <label>
        {shift ? "Cash movement (£)" : "Opening float (£)"}{" "}
        <input inputMode="decimal" value={amount} onChange={(e) => input(e.target.value)} />
      </label>
      {!shift ? (
        <button
          type="button"
          disabled={blocked || !loaded || value === null || !!issue}
          onClick={() => {
            if (value === null) return;
            set({ opened: Date.now(), float: value, movements: [], sales: {} });
            input("");
          }}
        >
          Start count
        </button>
      ) : (
        <>
          {(["in", "out", "refund"] as const).map((type) => (
            <button
              key={type}
              type="button"
              disabled={blocked || !value || shift.movements.length >= 500}
              onClick={() => {
                if (!value) return;
                set({ ...shift, movements: [...shift.movements, { type, amount: value }] });
                input("");
                show(false);
              }}
            >
              {type === "refund" ? "Log existing refund" : "Paid " + type}
            </button>
          ))}
          {!!shift.movements.length && (
            <ol>
              {shift.movements.slice(-5).map((m, i) => (
                <li key={i}>
                  {m.type} · {money(m.amount)}
                </li>
              ))}
            </ol>
          )}
          <label>
            Cash counted (£){" "}
            <input
              inputMode="decimal"
              value={count}
              onChange={(e) => {
                counted(e.target.value);
                show(false);
              }}
            />
          </label>
          {report && (
            <>
              <dl>
                {Object.entries(report).map(([name, v]) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>{money(v)}</dd>
                  </div>
                ))}
              </dl>
              <button type="button" onClick={exportCount}>
                Export count CSV
              </button>
              <button type="button" disabled={blocked || !!issue} onClick={() => show(!review)}>
                {review ? "Keep open" : "Review close"}
              </button>
              {review && (
                <button
                  type="button"
                  disabled={blocked || !!issue}
                  onClick={() => {
                    set(null);
                    show(false);
                    counted("");
                    input("");
                  }}
                >
                  Clear local count · variance {money(report.variance)}
                </button>
              )}
            </>
          )}
        </>
      )}
    </details>
  );
}
