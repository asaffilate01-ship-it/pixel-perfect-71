import { useState, useRef, useEffect } from "react";
import { z } from "zod";
import { opsRpc } from "@/lib/mealdeck-ops-browser";
import { fromPounds } from "@/lib/counter-service";
import "./counter-tools.css";

const snapshot = z.object({
  devices: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      status: z.string(),
      lastSeen: z.string().nullable(),
    }),
  ),
  current: z
    .object({
      id: z.uuid(),
      float: z.number(),
      expected: z.number(),
      sales: z.number(),
      gross: z.number(),
      adjustments: z.number(),
    })
    .nullable(),
  history: z.array(
    z.object({
      number: z.number(),
      closed: z.string(),
      opening: z.number(),
      sales: z.number(),
      sale_count: z.number(),
      expected: z.number(),
      counted: z.number(),
      variance: z.number(),
    }),
  ),
});
const pounds = (n: number) =>
  (n / 100).toLocaleString("en-GB", { style: "currency", currency: "GBP" });
const london = (stamp: string) =>
  new Date(stamp).toLocaleString("en-GB", { timeZone: "Europe/London" });
export function CounterManager({ tenant, location }: { tenant: string; location: string }) {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);
  const [state, set] = useState<z.infer<typeof snapshot> | null>(null);
  const [invite, code] = useState("");
  const [label, name] = useState("");
  const [cash, input] = useState("");
  const [reason, note] = useState("");
  const [issue, warn] = useState("");
  const [busy, wait] = useState(false);
  const pending = useRef(false);
  const [confirm, ask] = useState("");
  const shift = state?.current;
  const value = fromPounds(cash);
  async function run(action: string, extra: Record<string, unknown> = {}) {
    if (pending.current) return;
    pending.current = true;
    wait(true);
    warn("");
    ask("");
    code("");
    const call = (action: string, data: Record<string, unknown>) =>
      opsRpc<unknown>("md_counter_manage", {
        p_tenant: tenant,
        p_location: location,
        p_data: { action, ...data },
      });
    try {
      const result = await call(action, extra);
      if (action === "enrol") {
        code(z.object({ invitation: z.uuid() }).parse(result).invitation);
        name("");
        set(snapshot.parse(await call("read", {})));
      } else set(snapshot.parse(result));
      input("");
      note("");
    } catch {
      set(null);
      warn(
        "Cannot verify this action. Refresh and check the records before retrying. A manager with two-step verification and the counter migration is required.",
      );
    } finally {
      pending.current = false;
      wait(false);
    }
  }
  return (
    <details className="md-counter">
      <summary>Location cash ledger &amp; kiosk fleet</summary>
      <button type="button" disabled={busy} onClick={() => run("read")}>
        {busy ? "Checking…" : "Refresh ledger & devices"}
      </button>
      <p role="status">{issue}</p>
      {state && (
        <fieldset disabled={busy}>
          <h3 className="text-xl font-bold">All cashiers at this location</h3>
          <p>
            Use the shared ledger for closing. Tab counts are separate working notes. The first
            opening excludes earlier sales. Later shifts include cash recorded between closes.
          </p>
          {shift && (
            <p>
              Opening {pounds(shift.float)} · {shift.sales} cash sales {pounds(shift.gross)} ·
              adjustments {pounds(shift.adjustments)} · expected{" "}
              <strong>{pounds(shift.expected)}</strong>
            </p>
          )}
          <label>
            {shift ? "Movement or final count" : "Opening float"} (£)
            <input
              inputMode="decimal"
              value={cash}
              onChange={(e) => {
                ask("");
                input(e.target.value);
              }}
            />
          </label>
          {!shift ? (
            <button
              disabled={value === null}
              type="button"
              onClick={() => run("open", { amount: value })}
            >
              Start shared shift
            </button>
          ) : (
            <>
              <label>
                Reason for movement
                <input value={reason} maxLength={80} onChange={(e) => note(e.target.value)} />
              </label>
              {(["in", "out", "refund"] as const).map((kind) => (
                <button
                  type="button"
                  key={kind}
                  disabled={!value || reason.trim().length < 2}
                  onClick={() =>
                    run("move", {
                      shift: shift.id,
                      amount: value,
                      reason,
                      kind,
                      id: crypto.randomUUID(),
                    })
                  }
                >
                  {kind === "refund" ? "Record existing cash refund" : "Paid " + kind}
                </button>
              ))}
              <p>Recording a movement never issues a refund or opens the physical drawer.</p>
              {value !== null &&
                (confirm === "close" ? (
                  <div>
                    <p>
                      Final count {pounds(value)} · variance {pounds(value - shift.expected)}.
                      Closing locks this shift permanently.
                    </p>
                    <button
                      type="button"
                      onClick={() =>
                        run("close", {
                          shift: shift.id,
                          amount: value,
                          expected: shift.expected,
                          sales: shift.sales,
                        })
                      }
                    >
                      Confirm Z close
                    </button>
                    <button type="button" onClick={() => ask("")}>
                      Keep open
                    </button>
                  </div>
                ) : (
                  <button type="button" onClick={() => ask("close")}>
                    Review Z close
                  </button>
                ))}
            </>
          )}
          <h3 className="text-lg font-bold">Last 30 cash closes</h3>
          {state.history.length > 0 && (
            <button
              type="button"
              onClick={() => {
                const csv = [
                  "Location,Close number,UTC,Opening pence,Sales count,Sales pence,Net movements pence,Expected pence,Counted pence,Variance pence",
                  ...state.history.map((r) =>
                    [
                      location,
                      r.number,
                      new Date(r.closed).toISOString(),
                      r.opening,
                      r.sale_count,
                      r.sales,
                      r.expected - r.opening - r.sales,
                      r.expected,
                      r.counted,
                      r.variance,
                    ].join(","),
                  ),
                ].join("\r\n");
                const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
                const a = document.createElement("a");
                a.download = "mealdeck-z-" + location + ".csv";
                a.href = url;
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 3000);
              }}
            >
              Export recent Z closes ({state.history.length})
            </button>
          )}
          {state.history.map((row) => (
            <details key={row.number}>
              <summary>
                Z{row.number} · {london(row.closed)} · variance {pounds(row.variance)}
              </summary>
              <p>
                Opening {pounds(row.opening)} · {row.sale_count} sales {pounds(row.sales)} ·
                expected {pounds(row.expected)} · counted {pounds(row.counted)}
              </p>
            </details>
          ))}
          <h3 className="text-xl font-bold">Kiosks</h3>
          <p>
            Refresh for current status. Revoking a device also invalidates its unclaimed baskets.
          </p>
          {state.devices.map((d) => (
            <div key={d.id}>
              <strong>{d.name}</strong> ·{" "}
              {d.status !== "offline" && d.lastSeen && now - Date.parse(d.lastSeen) > 75000
                ? "Refresh to check connection"
                : d.status}{" "}
              · {d.lastSeen ? london(d.lastSeen) : "No contact"}
              <button
                type="button"
                onClick={() => (confirm === d.id ? run("revoke", { id: d.id }) : ask(d.id))}
              >
                {confirm === d.id ? "Confirm revocation" : "Revoke"}
              </button>
              {confirm === d.id && (
                <button type="button" onClick={() => ask("")}>
                  Cancel
                </button>
              )}
            </div>
          ))}
          <label>
            Kiosk name
            <input maxLength={45} value={label} onChange={(e) => name(e.target.value)} />
          </label>
          <button type="button" disabled={!label.trim()} onClick={() => run("enrol", { label })}>
            Create pairing code
          </button>
          <p>The pairing code appears here. No email is sent.</p>
          {invite && (
            <p>
              Enter once on /kiosk within five minutes. <code>{invite}</code>{" "}
              <button type="button" onClick={() => code("")}>
                Hide
              </button>
            </p>
          )}
        </fieldset>
      )}
    </details>
  );
}
