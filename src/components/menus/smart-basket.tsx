import { Dialog, DialogContent } from "@/components/ui/dialog";
import {
  LaunchItemCustomiser,
  type LaunchItemDraft,
} from "./launch-item-customiser";
import { approvedBrandLogos } from "@/lib/brand-logos";
import burger from "@/assets/hero-burger.png";
import fries from "@/assets/hero-fries.png";
import chicken from "@/assets/hero-chicken.png";
import {
  addLaunchPick,
  updateLaunchPick,
  findLaunchMenuItem,
  launchItemGroups,
} from "../../lib/launch-menu-picks";
import { useEffect, useRef, useState } from "react";
import type { LaunchMenuBrand } from "../../lib/launch-menu-catalogue";
import type { LaunchMenuPick } from "../../lib/launch-menu-picks";
import {
  suggestions,
  mealSaving,
  baseline,
  type Insights,
} from "../../lib/smart-basket";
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
  scheduledFor?: string;
  memberToken?: (() => Promise<string | null>) | undefined;
  onAdd: (
    rows: ReturnType<typeof suggestions>,
    configured?: LaunchMenuPick[],
  ) => boolean;
};
type Feedback = { skipped: string[]; accepted: string[] };
const empty: Feedback = { skipped: [], accepted: [] };
const feedbackKey = "md-pair-feedback-v1";
function readFeedback(anchor: string | undefined): Feedback {
  try {
    const saved = JSON.parse(sessionStorage.getItem(feedbackKey) ?? "null");
    if (
      anchor &&
      saved?.anchor === anchor &&
      saved.until > Date.now() &&
      [saved.skipped, saved.accepted].every(
        (list) =>
          Array.isArray(list) && list.every((x) => typeof x === "string"),
      )
    )
      return { skipped: saved.skipped, accepted: saved.accepted };
  } catch {
    /* Optional tab storage */
  }
  return empty;
}
export function SmartBasket({
  catalogue,
  picks,
  total,
  delivery,
  checkout = false,
  scheduledFor,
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
  const anchor = picks[0]?.itemId;
  const [feedback, respond] = useState<Feedback>(empty);
  const [hourAt, setTime] = useState<number>();
  useEffect(() => {
    respond(readFeedback(anchor));
    setTime(Date.now());
    if (!anchor) {
      try {
        sessionStorage.removeItem(feedbackKey);
      } catch {
        /* Optional */
      }
    }
  }, [anchor]);
  useEffect(() => {
    if (!active || scheduledFor) return;
    const timer = window.setInterval(() => setTime(Date.now()), 60000);
    return () => window.clearInterval(timer);
  }, [active, scheduledFor]);
  function saveFeedback(next: Feedback) {
    respond(next);
    try {
      sessionStorage.setItem(
        feedbackKey,
        JSON.stringify({ ...next, anchor, until: Date.now() + 1200000 }),
      );
    } catch {
      /* Memory only */
    }
  }
  const taste = {
    ...feedback,
    at: scheduledFor ? Date.parse(scheduledFor) : (hourAt ?? 0),
  };
  function skip(name: string, index: number) {
    saveFeedback({ ...feedback, skipped: [...feedback.skipped, name] });
    say(name + " skipped.");
    requestAnimationFrame(() => {
      const buttons =
        panel.current?.querySelectorAll<HTMLButtonElement>(".md-another");
      const target = buttons?.[index] ?? buttons?.[0];
      (target ?? status.current)?.focus({ preventScroll: true });
      target?.scrollIntoView({ inline: "nearest", block: "nearest" });
    });
  }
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
        "visual",
        taste,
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
  const [editing, edit] = useState<{
    draft: LaunchItemDraft;
    original: LaunchMenuPick[];
    row?: (typeof rows)[number];
  } | null>(null);
  const [error, fail] = useState("");
  function add(entries: typeof rows, configured?: LaunchMenuPick[]) {
    const ok = onAdd(entries, configured);
    if (ok) {
      if (entries.length)
        saveFeedback({
          ...feedback,
          accepted: [
            ...new Set([
              ...feedback.accepted,
              ...entries.map((e) => e.brand.id),
            ]),
          ],
        });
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
    if (configured && !ok) {
      fail("Your basket changed. Close and check your choices.");
      return;
    }
    edit(null);
    say(
      ok
        ? !entries.length
          ? "Meal updated."
          : "Added " + entries.map((e) => dishTitle(e.item)).join(" and ") + "."
        : "Basket changed. Please review your items.",
    );
    requestAnimationFrame(() => status.current?.focus({ preventScroll: true }));
  }
  if (!active || total === null) return null;
  const topup =
    gap && insights
      ? suggestions(
          catalogue,
          picks,
          gap,
          insights,
          history,
          checkout,
          previous ?? [],
          "topup",
          taste,
        )
      : [];
  const pair = rows.filter((r) => !r.custom).slice(0, 2);
  const upgrade =
    insights?.rules.enabled &&
    (!checkout || insights.rules.checkout) &&
    picks.flatMap((existing) => {
      const entry = findLaunchMenuItem(
        existing.brandId,
        existing.itemId,
        catalogue,
      );
      if (
        !entry?.item.available ||
        insights.rules.hidden.includes(existing.itemId)
      )
        return [];
      const group = launchItemGroups(entry.brand, entry.item).find((g) =>
        g.id.endsWith("make-it-a-meal"),
      );
      const option = group?.options.find(
        (o) =>
          o.available !== false &&
          o.pricePence !== null &&
          (!entry.item.availableOptionIds ||
            entry.item.availableOptionIds.includes(o.id)),
      );
      return group && option && !existing.selections[group.id]?.length
        ? [
            {
              ...entry,
              existing: {
                ...existing,
                selections: { ...existing.selections, [group.id]: [option.id] },
              },
              option,
              comparison: existing.crossSelections?.length
                ? null
                : mealSaving(
                    entry.brand,
                    entry.item.id,
                    option.pricePence!,
                    insights.rules.hidden,
                  ),
            },
          ]
        : [];
    })[0];
  const imageFor = (name: string) =>
    /\bfries\b/i.test(name)
      ? fries
      : /\bburger\b/i.test(name)
        ? burger
        : /\bfried chicken\b/i.test(name)
          ? chicken
          : null;
  const start = (draft: LaunchItemDraft, row?: (typeof rows)[number]) => {
    fail("");
    edit({ draft, original: picks, ...(row ? { row } : {}) });
  };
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
      {editing && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) edit(null);
          }}
        >
          <DialogContent
            className="lm-dialog lm-customise-dialog"
            overlayClassName="lm-dialog-overlay"
            data-menu-brand={editing.draft.brand.id}
            style={
              {
                "--lm-accent": editing.draft.brand.accent,
              } as React.CSSProperties
            }
          >
            <LaunchItemCustomiser
              draft={editing.draft}
              basketPicks={picks}
              error={error}
              onBack={() => edit(null)}
              onSave={(choices, count, extras) => {
                const { draft, original, row } = editing;
                const live = findLaunchMenuItem(
                  draft.brand.id,
                  draft.item.id,
                  catalogue,
                );
                if (
                  original !== picks ||
                  !live?.item.available ||
                  live.item.pricePence !== draft.item.pricePence ||
                  (row &&
                    !rows.some(
                      (r) => r.item.id === row.item.id && r.price === row.price,
                    ))
                ) {
                  fail(
                    "The menu or basket changed. Close and check your selection.",
                  );
                  return;
                }
                const next = draft.existing
                  ? updateLaunchPick(
                      picks,
                      draft.existing.key,
                      choices,
                      count,
                      extras,
                      catalogue,
                    )
                  : addLaunchPick(
                      picks,
                      draft.brand.id,
                      draft.item.id,
                      choices,
                      count,
                      extras,
                      catalogue,
                    );
                if (next === picks) {
                  fail("Please check your choices and quantity.");
                  return;
                }
                add(row ? [row] : [], next);
              }}
            />
          </DialogContent>
        </Dialog>
      )}
      {(!!rows.length ||
        upgrade ||
        !!topup.length ||
        (feedback.skipped.length > 0 &&
          insights?.rules.enabled &&
          (!checkout || insights.rules.checkout))) && (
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
              {feedback.skipped.length > 0 && (
                <button
                  className="md-history"
                  type="button"
                  onClick={() => {
                    saveFeedback({ ...feedback, skipped: [] });
                    say("Suggestions restored.");
                  }}
                >
                  Restore skipped suggestions ({feedback.skipped.length})
                </button>
              )}
              {upgrade && (
                <button
                  type="button"
                  className="md-pair-both"
                  onClick={() => start(upgrade)}
                >
                  Make it a meal · {dishTitle(upgrade.item)} · choose extras
                  from {money(upgrade.option.pricePence!)} each
                  {upgrade.comparison && (
                    <span className="md-saving">
                      Save {money(upgrade.comparison.saving)} per meal with
                      fries and {upgrade.comparison.drink} compared with adding
                      both separately, before discounts.
                    </span>
                  )}
                </button>
              )}
              {!!topup.length && (
                <div className="md-gap-choice">
                  <small>
                    Closest fit ·{" "}
                    {money(total + topup.reduce((n, r) => n + r.price, 0))}{" "}
                    basket before discounts · check your final total
                  </small>
                  <button
                    className="md-pair-both"
                    type="button"
                    onClick={() => add(topup)}
                  >
                    Add{" "}
                    {topup
                      .map((r) => dishTitle(r.item) + " (" + r.brand.name + ")")
                      .join(" + ")}{" "}
                    · {money(topup.reduce((n, r) => n + r.price, 0))}
                  </button>
                  {topup.map((r) => (
                    <details key={r.item.id}>
                      <summary>{dishTitle(r.item)} food information</summary>
                      <FoodInformation information={r.item.foodInformation} />
                    </details>
                  ))}
                </div>
              )}
              <div
                ref={panel}
                className="md-pair-grid"
                aria-live="polite"
                role="group"
                aria-label="Meal suggestions"
              >
                {rows.map((row, index) => (
                  <article
                    key={row.item.id}
                    aria-label={
                      dishTitle(row.item) +
                      " · " +
                      (index + 1) +
                      " of " +
                      rows.length
                    }
                  >
                    <div>
                      <div className="md-rec-media">
                        <img
                          loading="lazy"
                          alt=""
                          width={48}
                          height={44}
                          src={
                            approvedBrandLogos[
                              row.brand.id === "skorch-burgers"
                                ? "skorch"
                                : row.brand.id
                            ]
                          }
                        />
                        {imageFor(dishTitle(row.item)) && (
                          <figure>
                            <img
                              loading="lazy"
                              width={84}
                              height={58}
                              alt=""
                              src={imageFor(dishTitle(row.item))!}
                            />
                            <figcaption>Serving idea</figcaption>
                          </figure>
                        )}
                      </div>
                      <small>
                        {row.brand.name} · {row.why}
                      </small>
                      <strong>{dishTitle(row.item)}</strong>
                      {row.local && (
                        <small>
                          Popular in Luton · paid, fulfilled orders in the last
                          30 days
                        </small>
                      )}
                      <details>
                        <summary>Food information</summary>
                        <FoodInformation
                          information={row.item.foodInformation}
                        />
                      </details>
                    </div>
                    <div className="md-rec-actions">
                      <button
                        type="button"
                        className="md-another"
                        aria-label={
                          "Show another instead of " + dishTitle(row.item)
                        }
                        onClick={() => skip(row.item.name, index)}
                      >
                        Show another
                      </button>
                      <button
                        type="button"
                        aria-label={
                          (row.custom ? "Customise " : "Add ") +
                          dishTitle(row.item) +
                          " from " +
                          row.brand.name +
                          (row.custom ? " from " : " for ") +
                          money(row.price)
                        }
                        onClick={() =>
                          row.custom ? start(row, row) : add([row])
                        }
                      >
                        {row.custom ? "Choose · from " : "+ "}
                        {money(row.price)}
                      </button>
                    </div>
                  </article>
                ))}
              </div>
              {!checkout && pair.length === 2 && !topup.length && (
                <button
                  type="button"
                  className="md-pair-both"
                  onClick={() => add(pair)}
                >
                  Add {pair.map((r) => dishTitle(r.item)).join(" + ")} ·{" "}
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
