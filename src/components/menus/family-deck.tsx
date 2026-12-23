import { useState, useEffect } from "react";
import { Link } from "@tanstack/react-router";
import {
  discoveries,
  dishTitle,
  shelves,
  repeatMatches,
} from "@/lib/deck-discovery";
import type { LaunchMenuBrand } from "@/lib/launch-menu-catalogue";
import type { LaunchMenuPick } from "@/lib/launch-menu-picks";
import type { LaunchMenuEntry } from "./launch-item-customiser";
import { formatLaunchMenuItemPrice } from "@/lib/launch-menu-display-prices";
const card =
  "min-h-11 rounded-xl border border-orange-200 px-3 py-2 text-left font-semibold focus-visible:outline-2";
export function FamilyDeck({
  catalogue,
  picks,
  onChoose,
  ready,
}: {
  catalogue: LaunchMenuBrand[];
  picks: LaunchMenuPick[];
  onChoose: (e: LaunchMenuEntry) => void;
  ready: boolean;
}) {
  const [shelf, view] = useState(-1);
  const [limit, more] = useState(6);
  const [whatsapp, link] = useState("");
  const [popular, rank] = useState<string[]>([]);
  const [repeat, setRepeat] = useState<string[]>([]);
  useEffect(() => {
    const ctl = new AbortController();
    const read = async (path: string) => {
      const r = await fetch(path, {
        credentials: "omit",
        cache: "no-store",
        signal: ctl.signal,
      });
      return r.ok ? r.json() : null;
    };
    void read("/api/whatsapp/channel")
      .then((x) => {
        if (
          x?.available === true &&
          typeof x.url === "string" &&
          /^https:\/\/wa\.me\/\d+\?text=Hello%20Mealdeck$/.test(x.url)
        )
          link(x.url);
      })
      .catch(() => {});
    void read("/api/checkout?popular=1")
      .then((x) => {
        if (Array.isArray(x?.popularIds)) rank(x.popularIds);
      })
      .catch(() => {});
    try {
      const raw = JSON.parse(sessionStorage.getItem("md-repeat") ?? "null");
      if (
        raw &&
        raw.until > Date.now() &&
        Array.isArray(raw.names) &&
        raw.names.every((n: unknown) => typeof n === "string")
      ) {
        setRepeat([...new Set<string>(raw.names.slice(0, 60))]);
        const expiry = window.setTimeout(
          () => {
            setRepeat([]);
            try {
              sessionStorage.removeItem("md-repeat");
            } catch {}
          },
          Math.min(1200000, raw.until - Date.now()),
        );
        return () => {
          ctl.abort();
          window.clearTimeout(expiry);
        };
      }
    } catch {
      /* optional */
    }
    return () => ctl.abort();
  }, []);
  const entries = ready
    ? discoveries(catalogue, picks, shelf, popular, repeat)
    : [];
  const target = shelf === 3 ? 2 : shelf === 4 ? 4 : 0;
  const mains = discoveries(catalogue, [], 4);
  const count = picks.reduce(
    (n, p) => n + (mains.some((e) => e.item.id === p.itemId) ? p.quantity : 0),
    0,
  );
  const choose = (e: LaunchMenuEntry) => (
    <button
      type="button"
      className={card + " bg-white"}
      onClick={() => onChoose(e)}
      key={e.item.id}
    >
      <small className="block text-red-800">
        {e.brand.name} · {e.section.title}
      </small>
      {dishTitle(e.item)}{" "}
      <span className="block text-sm">
        {e.item.optionGroupIds.length ? "From " : ""}
        {formatLaunchMenuItemPrice(e.item)} ·{" "}
        {e.item.optionGroupIds.length ? "Choose options" : "Add"}
      </span>
    </button>
  );
  return (
    <section
      id="family-deck"
      tabIndex={-1}
      className="my-4 rounded-2xl border border-orange-200 bg-orange-50 p-4 text-stone-950"
      aria-label="Build a family meal"
    >
      <div className="flex flex-wrap gap-4 text-sm font-bold underline">
        <Link to="/group-order">Family & group orders · payment options</Link>
        <Link to="/account">Points across brands · verified members</Link>
        {whatsapp && (
          <a href={whatsapp} rel="noreferrer">
            Order on WhatsApp
          </a>
        )}
      </div>
      {repeat.length > 0 && ready && (
        <div className="py-3">
          <strong>Order again · review current choices and allergens</strong>
          <div className="grid gap-2 sm:grid-cols-2">
            {repeatMatches(repeat, catalogue).map((e, i) =>
              e ? (
                choose(e)
              ) : (
                <span key={i}>{repeat[i]} · check the brand menu</span>
              ),
            )}
          </div>
          <button
            type="button"
            className="underline py-2"
            onClick={() => {
              setRepeat([]);
              try {
                sessionStorage.removeItem("md-repeat");
              } catch {}
            }}
          >
            Clear previous dishes
          </button>
        </div>
      )}
      <div className="grid grid-cols-2 gap-2 my-3 md:grid-cols-4">
        {shelves.map((s, i) => (
          <button
            type="button"
            className={
              card + (shelf === i ? " bg-red-800 text-white" : " bg-white")
            }
            key={s}
            aria-pressed={i === shelf}
            onClick={() => {
              view(i === shelf ? -1 : i);
              more(6);
              if (i === 6)
                document.getElementById("launch-brand-selector")?.focus();
            }}
          >
            {s}
          </button>
        ))}
      </div>
      {shelf >= 0 && shelf !== 6 && (
        <div aria-live="polite">
          {target > 0 && (
            <p className="mb-2">
              Build your own for {target} · {count} main dishes in your basket.
              Choose across brands, then add sides and drinks. Individual prices
              apply.
            </p>
          )}
          {shelf === 5 && (
            <p>
              {picks.length || repeat.length
                ? "Picked for you using your basket, recent picks in this tab and popular dishes. Other brands appear first."
                : "Choose a dish to see suggestions from other brands."}
            </p>
          )}
          {shelf === 0 && (
            <p>Choose meal upgrades inside each dish. Extras may cost more.</p>
          )}
          {shelf === 2 && <p>Starting prices before extras and delivery.</p>}
          {!entries.length && (
            <p>
              {!ready
                ? "Checking live menu…"
                : shelf === 1
                  ? "No confirmed bestsellers yet. Try Mix & match."
                  : "No matching dishes available right now."}
            </p>
          )}
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 mt-2">
            {entries.slice(0, limit).map(choose)}
          </div>
          {limit < entries.length && (
            <button
              type="button"
              className={card + " mt-2"}
              onClick={() => more(limit + 9)}
            >
              Show more
            </button>
          )}
        </div>
      )}
    </section>
  );
}
