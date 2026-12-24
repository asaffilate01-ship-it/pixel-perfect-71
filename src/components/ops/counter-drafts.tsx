import { useState } from "react";
import { encodeLaunchPicks, type LaunchMenuPick } from "@/lib/launch-menu-picks";
import { normaliseOrderNotes } from "@/lib/mealdeck-order-notes";
import { normalizeCustomerPhone } from "@/lib/mealdeck-customer";
import { kioskCode } from "@/lib/kiosk-code";
import { rebuildKioskBasket } from "@/lib/kiosk-basket";
import type { LaunchMenuBrand } from "@/lib/launch-menu-catalogue";

export type Parked = { table: string; raw: string; until: number };
type Props = {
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
  const [issue, warn] = useState("");
  const raw = encodeLaunchPicks(picks);
  function sms() {
    try {
      const to = normalizeCustomerPhone(phone);
      if (!to || !/^(?:\+44|0)7\d{9}$/.test(to)) throw new Error();
      if (normaliseOrderNotes(notes) || !rebuildKioskBasket(raw, catalogue)) throw new Error();
      const code = kioskCode("phone", raw, Date.now());
      const body =
        "MealDeck Luton · Review your collection basket and pay within 5 minutes. No order placed yet. " +
        location.origin +
        "/kiosk#" +
        code;
      if (body.length > 1300) throw new Error();
      window.location.href = "sms:" + to + "?body=" + encodeURIComponent(body);
      warn(
        "Check the recipient and link in your messaging app. If sent, clear this draft and check order history before collecting any cash.",
      );
    } catch {
      warn("Check the UK mobile, basket size and availability. Notes cannot be transferred.");
    }
  }
  return (
    <details className="md-counter">
      <summary>Phone orders &amp; parked baskets ({tabs.length})</summary>
      <p>
        Pickup only. Enter the caller’s mobile above and confirm they want a checkout link. Review
        in your SMS app before sending. A link can span multiple texts.
      </p>
      <button type="button" disabled={!picks.length || !!notes.trim()} onClick={sms}>
        Open SMS draft
      </button>
      <p>
        Park food choices only for 15 minutes. Leaving the cash panel clears parked baskets. No
        table service or payment is recorded.
      </p>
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
      <button
        type="button"
        disabled={!picks.length || !!notes.trim() || !/^[1-9]\d{0,2}$/.test(table)}
        onClick={() => {
          const active = tabs.filter((t) => t.until > Date.now());
          if (active.length >= 12 || active.some((t) => t.table === table)) {
            warn("Use another number or reopen an existing basket.");
            return;
          }
          set([...active, { table, raw, until: Date.now() + 900000 }]);
          number("");
          clear();
          warn("");
        }}
      >
        Park &amp; clear customer details
      </button>
      {tabs.map((t) => (
        <button
          key={t.table}
          type="button"
          disabled={!!picks.length}
          onClick={() => {
            const rows = t.until > Date.now() ? rebuildKioskBasket(t.raw, catalogue) : null;
            if (rows) {
              restore(rows);
              warn("Reconfirm customer details and prices.");
            } else warn("Expired or unavailable basket. Please re-enter the order.");
            set(tabs.filter((x) => x !== t));
          }}
        >
          Recall #{t.table}
        </button>
      ))}
      {picks.length > 0 && (
        <button
          type="button"
          onClick={() => {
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
