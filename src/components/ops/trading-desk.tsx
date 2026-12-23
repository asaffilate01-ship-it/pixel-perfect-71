import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  channels,
  report,
  type Channel,
  type Reading,
} from "@/lib/trading-clock";
import { opsRpc, getMealDeckOpsClient } from "@/lib/mealdeck-ops-browser";
import {
  readMenuPublicationContext,
  setMenuVisibilityChecked,
} from "@/lib/mealdeck-menu-publication";
import type { OpsMenuItem } from "@/lib/mealdeck-ops-types";
import { CheckoutLaunchSettings } from "./checkout-launch-settings";
import { DealReview } from "./deal-review";
type Scope = { tenantId: string; locationId: string };
type Snapshot = {
  capacity: number | null;
  active: number;
  now: string;
  holds: Partial<Record<Channel, string>>;
  history: Reading[];
  rates: Partial<Record<Channel, number>> | null;
  events:
    | {
        id: number;
        actor: string;
        at: string;
        channel: string;
        action: string;
        reason: string;
        actual: boolean | null;
        expires: string | null;
      }[]
    | null;
};
const time = (v: string) =>
  new Date(v).toLocaleTimeString("en-GB", {
    timeZone: "Europe/London",
    hour: "2-digit",
    minute: "2-digit",
  });
const button = "md-ops-button md-ops-secondary";
const field = "rounded-lg border bg-white text-black p-2 min-h-11 max-w-full";
const money = (v: number) => "£" + (v / 100).toFixed(2);
export function TradingDesk({
  tenantId,
  locationId,
  stock,
}: Scope & { stock: boolean }) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, message] = useState("");
  const [channel, select] = useState<Channel>("collection");
  const [reason, explain] = useState("");
  const [minutes, duration] = useState(15);
  const [maximum, limit] = useState("");
  const [rate, setRate] = useState("");
  const [menu, setMenu] = useState("Unknown");
  const [connection, setConnection] = useState("Unknown");
  const [selected, check] = useState<string[]>([]);
  const params = { p_tenant: tenantId, p_location: locationId };
  const key = ["trading", tenantId, locationId];
  const data = useQuery({
    queryKey: key,
    queryFn: () => opsRpc<Snapshot>("md_trade", params),
    refetchInterval: 30000,
    retry: false,
    gcTime: 0,
  });
  const site = useQuery({
    queryKey: [...key, "checkout"],
    queryFn: async ({ signal }) => {
      const response = await fetch("/api/checkout", {
        cache: "no-store",
        credentials: "omit",
        signal,
      });
      if (!response.ok) throw Error();
      const value = await response.json();
      if (
        !value.kitchen ||
        typeof value.available !== "boolean" ||
        !Array.isArray(value.fulfilments)
      )
        throw Error();
      return {
        active: value.tradingControls === true,
        methods: value.available ? (value.fulfilments as string[]) : [],
        available: value.available,
      };
    },
    refetchInterval: 30000,
    retry: false,
    gcTime: 0,
  });
  const hub = useQuery({
    queryKey: [...key, "hub"],
    enabled: open,
    queryFn: async ({ signal }) => {
      const session = (await getMealDeckOpsClient().auth.getSession()).data
        .session;
      if (!session) throw Error();
      const r = await fetch("/api/ops/hubrise", {
        method: "POST",
        cache: "no-store",
        signal,
        headers: {
          Authorization: "Bearer " + session.access_token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ tenantId, locationId, action: "market_status" }),
      });
      if (!r.ok) throw Error();
      const x = await r.json();
      return x.connection === "verified"
        ? "HubRise verified · notifications " + String(x.notifications)
        : "HubRise unverified";
    },
    refetchInterval: 90000,
    retry: false,
    gcTime: 0,
  });
  const products = useQuery({
    queryKey: [...key, "menu"],
    enabled: open && stock,
    queryFn: () => opsRpc<OpsMenuItem[]>("mealdeck_ops_menu_list", params),
    retry: false,
    gcTime: 0,
  });
  const snap = data.isError ? undefined : data.data;
  const web = site.isError ? undefined : site.data;
  const rows = channels.map((c) => {
    const direct = c === "collection" || c === "delivery";
    const stats = report(
      c,
      snap?.history ?? [],
      snap ? Date.parse(snap.now) : Date.now(),
    );
    const actual = direct
      ? web
        ? web.methods.includes(c === "collection" ? "pickup" : "delivery")
        : null
      : stats.current?.actual;
    const hourly = snap?.rates?.[c];
    return { c, stats, actual, direct, hourly };
  });
  const alerts = rows.filter(
    (r) =>
      (r.actual != null && r.actual !== r.stats.expected) ||
      r.stats.current?.menu === "Mismatch" ||
      r.stats.current?.connection === "Disconnected",
  );
  const missing = rows.filter((r) => r.actual == null && r.stats.expected);
  const direct = channel === "collection" || channel === "delivery";
  const expires = snap?.holds[channel];
  async function save(input: Record<string, unknown>) {
    if (!snap || saving || reason.trim().length < 3) return;
    setSaving(true);
    message("");
    try {
      await opsRpc("md_trade", {
        ...params,
        p_input: {
          channel,
          previous: expires,
          reason: reason.trim(),
          ...input,
        },
      });
      explain("");
      message("Recorded. Check the refreshed status below.");
    } catch {
      message(
        "Change unconfirmed. Check two-step verification, permissions and current state before retrying.",
      );
    } finally {
      await Promise.all([data.refetch(), site.refetch()]);
      setSaving(false);
    }
  }
  const list = (
    Array.isArray(products.data) && !products.isError ? products.data : []
  ).filter((p) => p.active);
  async function sync(visible: boolean) {
    const items = list.filter(
      (p) => selected.includes(p.item_id) && p.visible !== visible,
    );
    if (
      !items.length ||
      !window.confirm(
        (visible ? "Restore " : "Mark sold out: ") +
          items.map((p) => p.brand_name + " / " + p.item_name).join(", ") +
          "?",
      )
    )
      return;
    setSaving(true);
    let done = 0;
    try {
      const scope = { tenantId, locationId };
      const contexts = await Promise.all(
        items.map(async (p) => {
          const ctx = await readMenuPublicationContext(scope, p.item_id);
          if (
            !ctx.item.active ||
            ctx.item.visible !== p.visible ||
            ctx.item.item_name !== p.item_name ||
            ctx.item.brand_id !== p.brand_id
          )
            throw Error();
          return ctx;
        }),
      );
      for (const ctx of contexts) {
        await setMenuVisibilityChecked(scope, ctx, visible);
        done++;
      }
      message(
        "Confirmed " +
          done +
          " website stock updates. Verify marketplace publication separately.",
      );
    } catch {
      message(
        done +
          " of " +
          items.length +
          " confirmed. Stopped. Refresh and check remaining items.",
      );
    } finally {
      check([]);
      await products.refetch();
      setSaving(false);
    }
  }
  return (
    <section className="md-ops-card space-y-3 p-4" aria-label="Luton trading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-bold text-lg">Trading · Luton</h2>
        <button
          type="button"
          className={button}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "Hide controls" : "Trading dashboard"}
        </button>
      </div>
      {!!alerts.length && (
        <p role="alert" className="rounded-lg bg-amber-100 text-amber-950 p-3">
          Check hours, menu or connection · {alerts.map((r) => r.c).join(", ")}
        </p>
      )}
      {!!missing.length && (
        <p role="status">
          Check availability · {missing.map((r) => r.c).join(", ")}
        </p>
      )}
      {data.isError && (
        <p role="alert">
          Trading history unavailable. Check database setup and staff access.
        </p>
      )}
      {open && (
        <>
          <p className="text-sm">
            UK time · {snap ? time(snap.now) : "Awaiting clock"} ·{" "}
            {hub.isError ? "Bridge unknown" : (hub.data ?? "Checking bridge…")}.
            Bridge health alone cannot confirm a storefront is open.
          </p>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {rows.map(({ c, stats, actual, direct, hourly }) => (
              <button
                key={c}
                type="button"
                aria-pressed={channel === c}
                className={
                  "rounded-xl border p-4 text-left " +
                  (channel === c ? "ring-2 ring-orange-500" : "")
                }
                onClick={() => {
                  select(c);
                  setRate("");
                  explain("");
                  setConnection("Unknown");
                  setMenu("Unknown");
                }}
              >
                <strong className="block">
                  {direct ? "Website · " : ""}
                  {c}
                </strong>
                <span className="block text-sm">
                  Scheduled {stats.expected ? "open" : "closed"} ·{" "}
                  {actual == null
                    ? "Unknown"
                    : actual
                      ? c === "Uber Direct"
                        ? "Available"
                        : "Open"
                      : c === "Uber Direct"
                        ? "Unavailable"
                        : "Closed"}
                </span>
                <span className="block text-sm">
                  Menu ·{" "}
                  {c === "Uber Direct"
                    ? "—"
                    : direct
                      ? products.isSuccess
                        ? "Read from EPOS"
                        : "Unchecked"
                      : (stats.current?.menu ?? "Unknown")}
                </span>
                <span className="block text-sm">
                  Connection ·{" "}
                  {direct
                    ? web
                      ? "Checkout reached"
                      : "Unknown"
                    : (stats.current?.connection ?? "Unknown")}
                </span>
                {!direct && stats.current && (
                  <small>
                    {stats.current.source} · {time(stats.current.at)}
                  </small>
                )}
                {snap?.holds[c] && (
                  <strong className="block">
                    Paused until {time(snap.holds[c]!)}
                  </strong>
                )}
                <span className="mt-2 block font-semibold">
                  {stats.covered
                    ? stats.lost.toFixed(1) +
                      " min lost / " +
                      stats.covered.toFixed(0) +
                      " monitored"
                    : "No coverage yet"}{" "}
                  {c !== "Uber Direct" &&
                    stats.covered > 0 &&
                    (hourly != null
                      ? " · est. " + money((hourly * stats.lost) / 60)
                      : " · no rate")}
                </span>
              </button>
            ))}
          </div>
          <p className="text-sm">
            Today only. Missed sales use each channel’s hourly sales rate.
            Unobserved time is excluded. Courier downtime is separate from
            sales.
          </p>
          <fieldset disabled={saving || !snap} className="space-y-3 min-w-0">
            <legend className="font-bold">{channel} · manager controls</legend>
            <input
              className={field + " w-full"}
              aria-label="Reason or evidence"
              placeholder="Reason or evidence for the log"
              maxLength={180}
              value={reason}
              onChange={(e) => explain(e.target.value)}
            />
            <div className="flex flex-wrap gap-2">
              {direct ? (
                <>
                  {!web?.active && (
                    <p>
                      Automatic cut-offs and timed holds require the checkout
                      integration.
                    </p>
                  )}
                  <select
                    className={field}
                    aria-label="Pause duration"
                    value={minutes}
                    onChange={(e) => duration(+e.target.value)}
                  >
                    {[5, 10, 15, 30, 60, 120].map((n) => (
                      <option key={n} value={n}>
                        {n} minutes
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className={button}
                    disabled={!web?.active || reason.trim().length < 3}
                    onClick={() => save({ action: "pause", minutes })}
                  >
                    Emergency pause
                  </button>
                  {expires && (
                    <button
                      type="button"
                      className={button}
                      disabled={reason.trim().length < 3}
                      onClick={() => save({ action: "release" })}
                    >
                      Release hold
                    </button>
                  )}
                </>
              ) : (
                <>
                  <p className="w-full">
                    Record an external check. Change hours or pause in the
                    provider console. Staff checks expire in five minutes.
                  </p>
                  {channel !== "Uber Direct" && (
                    <select
                      className={field}
                      aria-label="Menu check"
                      value={menu}
                      onChange={(e) => setMenu(e.target.value)}
                    >
                      {["Unknown", "Synced", "Mismatch"].map((v) => (
                        <option key={v} value={v}>
                          Menu · {v}
                        </option>
                      ))}
                    </select>
                  )}
                  <select
                    className={field}
                    aria-label="Provider connection"
                    value={connection}
                    onChange={(e) => setConnection(e.target.value)}
                  >
                    {["Unknown", "Healthy", "Disconnected"].map((v) => (
                      <option value={v} key={v}>
                        Link · {v}
                      </option>
                    ))}
                  </select>
                  {[true, false].map((v) => (
                    <button
                      type="button"
                      key={String(v)}
                      className={button}
                      disabled={reason.trim().length < 3}
                      onClick={() =>
                        save({ action: "observe", actual: v, menu, connection })
                      }
                    >
                      Record {v ? "available" : "unavailable"}
                    </button>
                  ))}
                </>
              )}
            </div>
            {channel === "collection" && (
              <div className="space-y-2">
                <p>
                  Kitchen load · {snap?.active ?? "—"} paid orders in progress ·{" "}
                  {snap?.capacity || "no"} soft limit. Reaching the limit pauses
                  new direct orders for both methods until load drops.
                </p>
                <input
                  type="number"
                  className={field}
                  value={maximum}
                  onChange={(e) => limit(e.target.value)}
                  min={0}
                  max={200}
                  aria-label="Active order limit"
                  placeholder="0 removes limit"
                />
                <button
                  type="button"
                  className={button}
                  disabled={
                    !web?.active || !maximum || reason.trim().length < 3
                  }
                  onClick={() =>
                    save({ action: "capacity", maximum: Number(maximum) })
                  }
                >
                  Set kitchen limit
                </button>
              </div>
            )}
            {channel !== "Uber Direct" && (
              <div className="flex flex-wrap gap-2">
                <input
                  className={field}
                  type="number"
                  min="0"
                  step=".01"
                  placeholder="Typical sales £/hour"
                  aria-label="Typical hourly sales in pounds"
                  value={rate}
                  onChange={(e) => setRate(e.target.value)}
                />
                <button
                  type="button"
                  disabled={!rate || +rate < 0 || reason.trim().length < 3}
                  className={button}
                  onClick={() =>
                    save({ action: "rate", pence: Math.round(+rate * 100) })
                  }
                >
                  Save hourly rate
                </button>
              </div>
            )}
          </fieldset>
          <p role="status">{notice}</p>
          <details>
            <summary className="cursor-pointer py-3 font-semibold">
              Kitchen capacity · busy mode and prep time
            </summary>
            <CheckoutLaunchSettings
              tenantId={tenantId}
              locationId={locationId}
            />
          </details>
          {stock && (
            <details>
              <summary className="cursor-pointer py-3 font-semibold">
                Shared stock · select exact products across brands
              </summary>
              <fieldset disabled={saving || products.isError}>
                <div className="max-h-60 overflow-y-auto">
                  {list.map((p) => (
                    <label key={p.item_id} className="block py-2">
                      <input
                        type="checkbox"
                        checked={selected.includes(p.item_id)}
                        onChange={(e) =>
                          check(
                            e.target.checked
                              ? [...selected, p.item_id]
                              : selected.filter((id) => id !== p.item_id),
                          )
                        }
                      />{" "}
                      {p.brand_name} · {p.category_name} · {p.item_name} ·{" "}
                      {p.visible ? "On sale" : "Off sale"}
                    </label>
                  ))}
                </div>
                {[false, true].map((v) => (
                  <button
                    type="button"
                    disabled={
                      !list.some(
                        (p) => selected.includes(p.item_id) && p.visible !== v,
                      )
                    }
                    key={String(v)}
                    className={button}
                    onClick={() => sync(v)}
                  >
                    {v ? "Restore selected" : "Sold out"}
                  </button>
                ))}
              </fieldset>
            </details>
          )}
          <DealReview />
          <details>
            <summary className="cursor-pointer py-3 font-semibold">
              Change history · latest 40
            </summary>
            {snap?.events?.map((e) => (
              <p key={e.id} className="break-words border-t py-2">
                {new Date(e.at).toLocaleString("en-GB", {
                  timeZone: "Europe/London",
                })}{" "}
                · {e.channel} · {e.action}{" "}
                {e.actual == null ? "" : e.actual ? "open" : "closed"}{" "}
                {e.expires ? "until " + time(e.expires) : ""} · {e.reason} ·{" "}
                {e.actor}
              </p>
            ))}
          </details>
        </>
      )}
    </section>
  );
}
