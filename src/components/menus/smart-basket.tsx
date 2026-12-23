import { useEffect, useRef, useState } from "react";
import type { LaunchMenuBrand } from "../../lib/launch-menu-catalogue";
import type { LaunchMenuPick } from "../../lib/launch-menu-picks";
import { suggestions, baseline, type Insights } from "../../lib/smart-basket";
import { OWN_DRIVER_MINIMUM_PENCE as minimum } from "../../lib/mealdeck-own-driver-delivery";
import { dishTitle } from "../../lib/deck-discovery";
import { FoodInformation } from "./food-information";
import "./smart-basket.css";
const money = (p: number) => "£" + (p / 100).toFixed(2);
type Props = {
  catalogue: LaunchMenuBrand[];
  picks: LaunchMenuPick[];
  total: number | null;
  delivery: boolean;
  checkout?: boolean;
  memberToken?: (() => Promise<string | null>) | undefined;
  onAdd: (rows: ReturnType<typeof suggestions>) => boolean;
};
export function SmartBasket({
  catalogue,
  picks,
  total,
  delivery,
  checkout = false,
  memberToken,
  onAdd,
}: Props) {
  const [insights, set] = useState<Insights | null>(null);
  const [history, remember] = useState<string[]>([]);
  const [previous, personalise] = useState<string[] | null>(null);
  const [loading, pending] = useState(false);
  const [notice, say] = useState("");
  const [closed, close] = useState(false);
  const status = useRef<HTMLParagraphElement>(null);
  const active = picks.length > 0;
  useEffect(() => {
    if (!active) return;
    const ctl = new AbortController();
    const load = async () => {
      try {
        const r = await fetch("/api/checkout?basket=1", {
          credentials: "omit",
          cache: "no-store",
          signal: ctl.signal,
        });
        if (r.ok && !ctl.signal.aborted) {
          const data = await r.json();
          set(data.insights ?? baseline);
        }
      } catch {
        /* Unavailable recommendations must never block checkout. */
      }
    };
    void load();
    let expiry: number | undefined;
    try {
      const saved = JSON.parse(sessionStorage.getItem("md-repeat") ?? "null");
      if (
        saved?.until > Date.now() &&
        saved.until <= Date.now() + 1200000 &&
        Array.isArray(saved.names)
      ) {
        remember(saved.names);
        expiry = window.setTimeout(
          () => remember([]),
          saved.until - Date.now(),
        );
      }
    } catch {
      /* Storage is optional. */
    }
    return () => {
      ctl.abort();
      window.clearTimeout(expiry);
    };
  }, [active]);

  const gap = delivery && total !== null ? Math.max(0, minimum - total) : 0;
  const rows = insights
    ? suggestions(
        catalogue,
        picks,
        gap,
        insights,
        history,
        checkout,
        previous ?? [],
      )
    : [];
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!panel.current || closed || typeof IntersectionObserver === "undefined")
      return;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      try {
        const old = JSON.parse(
          sessionStorage.getItem("md-suggested") ?? "null",
        );
        if (!(old?.until > Date.now()))
          sessionStorage.setItem(
            "md-suggested",
            JSON.stringify({ until: Date.now() + 1200000, ids: [] }),
          );
      } catch {
        /* Optional */
      }
      observer.disconnect();
    });
    observer.observe(panel.current);
    return () => observer.disconnect();
  }, [closed, rows.length]);
  function add(entries: typeof rows) {
    const ok = onAdd(entries);
    if (ok) {
      try {
        const old = JSON.parse(
          sessionStorage.getItem("md-suggested") ?? "null",
        );
        const ids =
          old?.until > Date.now() && Array.isArray(old.ids) ? old.ids : [];
        sessionStorage.setItem(
          "md-suggested",
          JSON.stringify({
            until: Date.now() + 1200000,
            ids: [...new Set([...ids, ...entries.map((e) => e.item.id)])].slice(
              -20,
            ),
          }),
        );
      } catch {
        /* Optional analytics */
      }
    }
    say(
      ok
        ? "Added " + entries.map((e) => dishTitle(e.item)).join(" and ") + "."
        : "Basket changed. Please review your items.",
    );
    requestAnimationFrame(() => status.current?.focus({ preventScroll: true }));
  }
  if (!active || total === null) return null;
  const pair = rows.slice(0, 2);
  return (
    <section className="md-pair" aria-label="Smart basket">
      {delivery ? (
        <div className="md-progress">
          <strong>
            {gap
              ? "At least " + money(gap) + " to go"
              : "£30 reached before final checks"}
          </strong>
          <progress
            aria-label="Food subtotal towards free delivery"
            value={Math.min(minimum, total)}
            max={minimum}
          />
          <small>
            Free delivery within 3 miles on £30 after discounts. Final total and
            postcode checked at checkout.
          </small>
        </div>
      ) : (
        <small>No minimum for Click &amp; Collect or kerbside.</small>
      )}
      {memberToken && insights?.rules.enabled && insights.rules.checkout && (
        <button
          type="button"
          className="md-history"
          disabled={loading}
          onClick={async () => {
            if (previous) {
              personalise(null);
              say("");
              return;
            }
            pending(true);
            try {
              const token = await memberToken();
              if (!token) throw Error();
              const response = await fetch("/api/checkout?basket=history", {
                headers: { Authorization: "Bearer " + token },
                cache: "no-store",
                credentials: "omit",
                redirect: "error",
              });
              if (!response.ok) throw Error();
              const { ids } = await response.json();
              if (
                !Array.isArray(ids) ||
                !ids.every((id) => typeof id === "string")
              )
                throw Error();
              personalise(ids);
              say(
                ids.length
                  ? "Using your last 90 days of completed orders."
                  : "No recent purchases to match.",
              );
            } catch {
              say("Purchase history unavailable. You can still check out.");
            } finally {
              pending(false);
            }
          }}
        >
          {loading
            ? "Checking your orders…"
            : previous
              ? "Stop using purchase history"
              : "Use my past orders for suggestions"}
        </button>
      )}
      <p tabIndex={-1} role="status" ref={status}>
        {notice}
      </p>
      {!!rows.length && (
        <>
          <button
            type="button"
            className="md-pair-toggle"
            aria-expanded={!closed}
            onClick={() => close(!closed)}
          >
            Complete your meal <span>{closed ? "Show" : "Hide"}</span>
          </button>
          {!closed && (
            <>
              <div ref={panel} className="md-pair-grid">
                {rows.map((row) => (
                  <article key={row.item.id}>
                    <div>
                      <small>
                        {row.brand.name} · {row.why}
                      </small>
                      <strong>{dishTitle(row.item)}</strong>
                      <details>
                        <summary>Food information</summary>
                        <FoodInformation
                          information={row.item.foodInformation}
                        />
                      </details>
                    </div>
                    <button
                      type="button"
                      aria-label={
                        "Add " +
                        dishTitle(row.item) +
                        " from " +
                        row.brand.name +
                        " for " +
                        money(row.price)
                      }
                      onClick={() => add([row])}
                    >
                      + {money(row.price)}
                    </button>
                  </article>
                ))}
              </div>
              {!checkout && pair.length === 2 && (
                <button
                  type="button"
                  className="md-pair-both"
                  onClick={() => add(pair)}
                >
                  Add first two ·{" "}
                  {money(pair.reduce((sum, r) => sum + r.price, 0))}
                </button>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
