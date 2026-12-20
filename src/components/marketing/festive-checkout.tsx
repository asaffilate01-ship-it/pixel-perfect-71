import { Link } from "@tanstack/react-router";
import type { CustomerReturnTarget } from "@/lib/mealdeck-customer-return";
import "./festive.css";

export function FestiveCheckout({
  registered,
  member,
  locked,
  busy,
  returnTo,
  selectMember,
  quote,
}: {
  registered: boolean;
  member: boolean;
  locked: boolean;
  busy: boolean;
  returnTo: CustomerReturnTarget;
  selectMember: () => void;
  quote: { totalPence: number; deliveryFeePence?: number } | null;
}) {
  const remaining = quote ? 1000 - quote.totalPence + (quote.deliveryFeePence ?? 0) : null;
  return (
    <aside className="aa-check">
      <strong>Have you registered? · Ibraq festive draw</strong>
      <label>
        <input
          type="checkbox"
          checked={member && registered}
          disabled={busy || locked || member}
          onChange={selectMember}
        />
        <span>
          {member && registered
            ? "Signed in · Member checkout selected"
            : member
              ? "Sign in to confirm your registration"
              : locked
                ? "Guest checkout selected"
                : "Switch to member checkout"}
        </span>
      </label>
      {!member && <p>Guest checkout won’t enter the draw, even if you have an account.</p>}
      {!registered && !locked && !busy && (
        <Link to="/account" search={{ returnTo }} onClick={selectMember}>
          Register or sign in before paying
        </Link>
      )}
      <p>
        {remaining === null
          ? "Spend £10 or more after discounts for one entry per paid member order."
          : remaining > 0
            ? "Add £" + (remaining / 100).toFixed(2) + " more after discounts to reach £10."
            : "You’ve reached £10. Pay as a signed-in member before the deadline for one entry."}{" "}
        Delivery fees don’t count.
      </p>
    </aside>
  );
}
