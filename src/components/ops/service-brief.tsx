import { useRef, useState } from "react";
import { z } from "zod";
import { opsRpc, getMealDeckOpsClient } from "@/lib/mealdeck-ops-browser";
import { serviceAdvice } from "@/lib/service-signals";
import "./counter-tools.css";

const count = z.number().int().nonnegative();
const report = z.object({
  location: z.uuid(),
  at: z.iso.datetime({ offset: true }),
  sample: count,
  matched: z.boolean(),
  typical: count.nullable(),
  delay: count.nullable(),
  orders: count,
  pending: count,
  past: count,
  held: count,
  offline: count,
  open: z.boolean(),
  missing: count,
  review: z.array(z.string()).max(5),
  picks: z.array(z.object({ name: z.string(), orders: count, pence: count })).max(5),
});
type Site = { location_id: string; location_name: string };
export function ServiceBrief({
  tenant,
  site,
  sites,
}: {
  tenant: string;
  site: string;
  sites: readonly Site[];
}) {
  const [rows, show] = useState<{ site: Site; data: z.infer<typeof report> | null }[]>([]);
  const [busy, wait] = useState(false);
  const [reader, say] = useState("");
  const lock = useRef(false);
  async function refresh(all: boolean) {
    if (lock.current) return;
    lock.current = true;
    wait(true);
    show([]);
    try {
      const results = [];
      for (const branch of sites.filter((s) => all || s.location_id === site)) {
        let data = null;
        try {
          const parsed = report.parse(
            await opsRpc<unknown>("md_service_brief", {
              p_tenant: tenant,
              p_location: branch.location_id,
            }),
          );
          if (parsed.location === branch.location_id) data = parsed;
        } catch {
          /* Each branch verifies the current session independently. */
        }
        results.push({ site: branch, data });
      }
      show(results);
    } finally {
      wait(false);
      lock.current = false;
    }
  }
  async function terminal() {
    say("Checking the staff payment service…");
    try {
      const { data } = await getMealDeckOpsClient().auth.getSession();
      if (!data.session) throw Error();
      const r = await fetch("/api/terminal", {
        method: "POST",
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        headers: {
          Authorization: "Bearer " + data.session.access_token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "config" }),
        signal: AbortSignal.timeout(10000),
      });
      if (!r.ok) throw Error();
      const value = z
        .object({
          ready: z.boolean(),
          mode: z.enum(["live", "test"]),
          kitchen: z.object({ id: z.string() }),
          simulationAllowed: z.boolean(),
          reason: z.string().nullable(),
        })
        .parse(await r.json());
      if (site !== value.kitchen.id) throw Error();
      say(
        (value.ready
          ? "Staff phone service available"
          : value.reason === "kitchen_closed"
            ? "Kitchen closed"
            : value.reason === "terminal_unconfigured"
              ? "Staff payment setup incomplete"
              : "Provider unavailable") +
          " · " +
          value.mode +
          (value.simulationAllowed ? " · simulation available" : "") +
          ". Physical reader and unattended use still require separate checks.",
      );
    } catch {
      say(
        "Cannot confirm staff payment readiness at this location. Check permissions and connection.",
      );
    }
  }
  return (
    <details className="md-counter md-service">
      <summary>Kitchen performance &amp; service checks</summary>
      <p>
        Compare authorised kitchens and prioritise work for this shift. Reports are snapshots in UK
        time.
      </p>
      <button type="button" disabled={busy} onClick={() => refresh(false)}>
        Check this kitchen
      </button>
      {sites.length > 1 && (
        <button type="button" disabled={busy} onClick={() => refresh(true)}>
          Compare kitchens
        </button>
      )}
      <button type="button" disabled={busy} onClick={terminal}>
        Check staff card service
      </button>
      <p role="status">{busy ? "Loading branch reports…" : reader}</p>
      {rows.map(({ site: place, data: s }) => (
        <article key={place.location_id}>
          <h3>{place.location_name}</h3>
          {!s ? (
            <p role="alert">
              Report unavailable. Check two-step sign-in, location permissions and database setup.
            </p>
          ) : (
            <>
              <small>
                Checked {new Date(s.at).toLocaleString("en-GB", { timeZone: "Europe/London" })} ·{" "}
                {s.orders} paid and fulfilled orders over 60 days
              </small>
              <dl>
                {[
                  ["Typical prep", s.typical === null ? "—" : s.typical + " min"],
                  ["80th percentile", s.delay === null ? "—" : s.delay + " min"],
                  ["Part-paid groups", s.pending],
                  ["Offline kiosks", s.offline],
                  ["Old receipts", s.past],
                  ["Paper checks", s.held],
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
              <p>
                {s.sample} samples{" "}
                {s.matched ? "within one clock hour of now" : "across trading hours"}. Acceptance to
                ready for packing, 30 seconds to 90 minutes. Estimates require 12 samples. Use for
                planning only.
              </p>
              <h4>Shift priorities</h4>
              {serviceAdvice(s).length ? (
                <ul>
                  {serviceAdvice(s).map((action) => (
                    <li key={action}>{action}</li>
                  ))}
                </ul>
              ) : (
                <p>No exceptions in these checks.</p>
              )}
              <p>
                Part-paid groups cover the last seven days. Verify remaining shares in the original
                room before taking further payments.
              </p>
              <h4>Suggested kitchen picks</h4>
              {s.picks.length ? (
                <ol>
                  {s.picks.map((p, i) => (
                    <li key={i}>
                      {p.name} · £{(p.pence / 100).toFixed(2)} per unit · {p.orders} orders
                    </li>
                  ))}
                </ol>
              ) : (
                <p>No costed dishes with five qualifying orders.</p>
              )}
              <small>
                Ranked by units sold × current list price less recipe cost per unit, before
                discounts, labour and fees. Review before changing customer suggestions.
              </small>
              {!!s.review.length && <p>Cost these products first · {s.review.join(" · ")}</p>}
            </>
          )}
        </article>
      ))}
    </details>
  );
}
