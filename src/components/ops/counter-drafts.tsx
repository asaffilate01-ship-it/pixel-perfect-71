import { splitChoices } from "@/lib/counter-service";
import { findLaunchMenuItem, launchSelectionLabels } from "@/lib/launch-menu-picks";
import { useState, useEffect } from "react";
import { encodeLaunchPicks, type LaunchMenuPick } from "@/lib/launch-menu-picks";
import { normaliseOrderNotes } from "@/lib/mealdeck-order-notes";
import { normalizeCustomerPhone } from "@/lib/mealdeck-customer";
import { counterRequest } from "@/lib/counter-link";
import { rebuildKioskBasket } from "@/lib/kiosk-basket";
import type { LaunchMenuBrand } from "@/lib/launch-menu-catalogue";

export type Parked = { table: string; raw: string; until: number };
type Props = {
  beginPhone: () => string;
  linked: boolean;
  tabs: Parked[];
  set: (tabs: Parked[]) => void;
  picks: LaunchMenuPick[];
  phone: string;
  notes: string;
  catalogue: LaunchMenuBrand[];
  clear: () => void;
  restore: (rows: LaunchMenuPick[]) => void;
};
export function CounterDrafts({
  beginPhone,
  linked,
  tabs,
  set,
  picks,
  phone,
  notes,
  catalogue,
  clear,
  restore,
}: Props) {
  const [table, number] = useState("");
  const raw = encodeLaunchPicks(picks);
  const [clock, tick] = useState(Date.now);
  const [confirmed, consent] = useState("");
  const mobile = normalizeCustomerPhone(phone);
  const eligible = !!mobile && /^(?:\+44|0)7\d{9}$/.test(mobile);
  useEffect(() => {
    consent("");
    prepare(null);
  }, [phone, raw, notes]);
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 10000);
    return () => clearInterval(timer);
  }, []);
  const live = tabs.filter((t) => t.until > clock);
  const [issue, warn] = useState("");
  const [counts, assign] = useState(new Map<string, number>());

  const split = splitChoices(picks, counts);
  const canPark = !linked && picks.length > 0 && !notes.trim() && /^[1-9]\d{0,2}$/.test(table);
  function park(separate: boolean) {
    const active = tabs.filter((t) => t.until > Date.now());
    if (!canPark || (separate && !split)) return;
    if (active.length >= 12 || active.some((t) => t.table === table)) {
      warn("Use another number or reopen an existing basket.");
      return;
    }
    const saved = separate && split ? encodeLaunchPicks(split.park) : raw;
    if (!rebuildKioskBasket(saved, catalogue)) {
      warn("Recheck the selected items.");
      return;
    }
    set([...active, { table, raw: saved, until: Date.now() + 900000 }]);
    if (separate && split) restore(split.keep);
    else clear();
    number("");
    assign(new Map());
    warn(
      separate
        ? "Remainder ready. Reconfirm contact details and collect each ticket separately."
        : "",
    );
  }
  const [smsLink, prepare] = useState<{
    to: string;
    raw: string;
    href: string;
    expires: number;
  } | null>(null);
  const [busy, wait] = useState(false);
  async function sms() {
    wait(true);
    prepare(null);
    try {
      const to = normalizeCustomerPhone(phone);
      if (!to || confirmed !== to || !/^(?:\+44|0)7\d{9}$/.test(to)) throw new Error();
      if (normaliseOrderNotes(notes) || !rebuildKioskBasket(raw, catalogue)) throw new Error();
      const { token: code } = await counterRequest(
        { action: "issue", draftId: beginPhone(), destination: "phone", basket: raw },
        true,
      );
      if (!code) throw new Error();
      const body =
        "MealDeck Luton · Open your collection basket within 5 minutes to review and pay. No order placed yet. " +
        location.origin +
        "/kiosk#" +
        code;
      if (body.length > 1300) throw new Error();
      prepare({
        raw,
        to,
        href: "sms:" + to + "?body=" + encodeURIComponent(body),
        expires: Date.now() + 285000,
      });
      warn(
        "Check the recipient and link in your messaging app. If sent, clear this draft and check order history before collecting any cash.",
      );
    } catch {
      warn("Check the UK mobile, basket size and availability. Notes cannot be transferred.");
    } finally {
      wait(false);
    }
  }
  return (
    <details className="md-counter">
      <summary>Phone orders &amp; parked baskets ({live.length}/12)</summary>
      <p>
        Pickup only. Enter the caller’s mobile above and confirm they want a checkout link. Review
        in your SMS app before sending. A link can span multiple texts.
      </p>
      <label>
        <input
          type="checkbox"
          disabled={!eligible || busy}
          checked={!!confirmed && confirmed === mobile}
          onChange={(e) => {
            consent(e.target.checked && mobile ? mobile : "");
            prepare(null);
          }}
        />{" "}
        Caller confirmed {eligible ? "mobile ending " + mobile!.slice(-4) : "a UK mobile"} and
        requested a link
      </label>
      <button
        type="button"
        disabled={
          !eligible ||
          confirmed !== mobile ||
          busy ||
          !picks.length ||
          !!notes.trim() ||
          (!!smsLink && clock < smsLink.expires && raw === smsLink.raw)
        }
        onClick={sms}
      >
        Prepare checkout link
      </button>
      {smsLink &&
        clock < smsLink.expires &&
        confirmed === mobile &&
        smsLink.raw === raw &&
        !notes.trim() &&
        smsLink.to === normalizeCustomerPhone(phone) && (
          <button
            type="button"
            onClick={() => {
              if (Date.now() >= smsLink.expires) warn("Prepare a new link.");
              else {
                const href = smsLink.href;
                clear();
                prepare(null);
                assign(new Map());
                warn(
                  "Moved to phone checkout. Confirm order history before taking any other payment.",
                );
                window.location.href = href;
              }
            }}
          >
            Open SMS draft &amp; clear till basket
          </button>
        )}
      {linked && (
        <p role="status">
          Reviewing cash withdraws any unclaimed phone link. If already claimed, do not collect
          cash.
        </p>
      )}
      <p>
        Park food choices only for 15 minutes. Leaving the cash panel clears parked baskets. No
        table service or payment is recorded.
      </p>
      <div
        role="group"
        aria-label="Choose a free table or queue number"
        className="md-counter-numbers"
      >
        {Array.from({ length: 12 }, (_, i) => String(i + 1)).map((id) => {
          const used = live.some((t) => t.table === id);
          return (
            <button
              key={id}
              type="button"
              disabled={used}
              aria-pressed={table === id}
              onClick={() => number(id)}
              className="min-h-12 rounded-xl border"
            >
              #{id}
              {used ? " · held" : ""}
            </button>
          );
        })}
      </div>
      <label>
        Table or queue number{" "}
        <input
          value={table}
          inputMode="numeric"
          maxLength={3}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.preventDefault();
          }}
          onChange={(e) => number(e.target.value)}
        />
      </label>
      {!canPark && !linked && (
        <p role="status">
          {!picks.length
            ? "Add food to the basket before parking it."
            : notes.trim()
              ? "Notes cannot be saved in a parked basket. Keep this sale open to retain them."
              : "Choose a free number from 1 to 999 to park this basket."}
        </p>
      )}
      <button type="button" disabled={!canPark} onClick={() => park(false)}>
        Park whole basket &amp; clear contacts
      </button>
      {picks.reduce((n, p) => n + p.quantity, 0) > 1 && (
        <details>
          <summary>Split into two unpaid orders</summary>
          <p>
            Choose quantities to park. The rest stays here. Each order gets its own price, offers,
            receipt and collection number. Confirm both totals with customers.
          </p>
          {picks.map((p, i) => {
            const entry = findLaunchMenuItem(p.brandId, p.itemId, catalogue);
            return (
              <label key={p.key}>
                Line {i + 1} · {entry?.item.name}{" "}
                {entry &&
                  launchSelectionLabels(
                    entry.brand,
                    entry.item,
                    p.selections,
                    p.crossSelections ?? [],
                  ).join(", ")}
                <select
                  value={counts.get(p.key) ?? 0}
                  onChange={(e) => assign(new Map(counts).set(p.key, Number(e.target.value)))}
                >
                  {Array.from({ length: p.quantity + 1 }, (_, n) => (
                    <option value={n} key={n}>
                      {n} of {p.quantity}
                    </option>
                  ))}
                </select>
              </label>
            );
          })}
          <button type="button" disabled={!canPark || !split} onClick={() => park(true)}>
            Park selected items &amp; clear contacts
          </button>
        </details>
      )}
      {live.map((t) => (
        <button
          key={t.table}
          type="button"
          disabled={linked || !!picks.length}
          onClick={() => {
            const rows = t.until > Date.now() ? rebuildKioskBasket(t.raw, catalogue) : null;
            if (rows) {
              assign(new Map());
              restore(rows);
              warn("Reconfirm customer details and prices.");
            } else warn("Expired or unavailable basket. Please re-enter the order.");
            set(tabs.filter((x) => x !== t));
          }}
        >
          Recall #{t.table} · {Math.ceil((t.until - clock) / 60000)} min left
        </button>
      ))}
      {picks.length > 0 && (
        <button
          type="button"
          onClick={() => {
            assign(new Map());
            clear();
            warn("");
          }}
        >
          Clear unpaid draft
        </button>
      )}
      <p role="status">{issue}</p>
    </details>
  );
}
