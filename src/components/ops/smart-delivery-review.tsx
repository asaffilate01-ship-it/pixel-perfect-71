import { useEffect, useRef, useState } from "react";
import { Truck, RefreshCw } from "lucide-react";
import { getMealDeckOpsClient } from "@/lib/mealdeck-ops-browser";
import { COURIER_PROVIDER_LABELS } from "@/lib/mealdeck-courier-orchestration";
import { SMART_DELIVERY_REASONS } from "@/lib/mealdeck-smart-delivery";
import {
  smartDeliveryReviewSchema,
  type SmartDeliveryReview,
} from "@/lib/mealdeck-smart-delivery-review";
import { requestOpsAction } from "@/lib/mealdeck-ops-action";
import {
  courierBookingResponseSchema,
  type CourierBookingSummary,
} from "@/lib/mealdeck-courier-booking";

const money = (amount: number) =>
  new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(amount / 100);
export function SmartDeliveryReviewPanel({
  tenantId,
  locationId,
  orderId,
  onChooseDriver,
  onBookingSaved,
}: {
  tenantId: string;
  locationId: string;
  orderId: string;
  onChooseDriver: (driverId: string) => void;
  onBookingSaved: (booking: CourierBookingSummary) => void;
}) {
  const [review, setReview] = useState<SmartDeliveryReview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now);
  const [bookingAttempted, setBookingAttempted] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
    },
    [],
  );
  useEffect(() => {
    if (!review) return;
    const timer = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(timer);
  }, [review]);
  const current =
    review !== null &&
    Date.parse(review.checkedAt) <= now + 5000 &&
    now - Date.parse(review.checkedAt) < 45_000 &&
    (!review.selected || Date.parse(review.selected.expiresAt) > now + 5_000);
  async function compare() {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    setReview(null);
    setBookingAttempted(false);
    try {
      const client = getMealDeckOpsClient();
      const verified = await client.auth.getUser();
      const session = await client.auth.getSession();
      const token = session.data.session?.access_token;
      if (!verified.data.user || !token || session.data.session?.user.id !== verified.data.user.id)
        throw new Error("Sign in again to compare couriers.");
      const response = await fetch("/api/ops/delivery/compare", {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({ tenantId, locationId, orderId }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
      });
      const raw: unknown = await response.json();
      if (controller.signal.aborted || pending.current !== controller) return;
      if (
        client !== getMealDeckOpsClient() ||
        (await client.auth.getUser()).data.user?.id !== verified.data.user.id
      )
        throw new Error("Your staff session changed. Sign in and compare again.");
      if (!response.ok) {
        const message =
          raw && typeof raw === "object" && "message" in raw && typeof raw.message === "string"
            ? raw.message
            : null;
        throw new Error(
          message && message.length <= 300
            ? message
            : "Courier comparison is unavailable. Refresh dispatch and try again.",
        );
      }
      const parsed = smartDeliveryReviewSchema.safeParse(raw);
      if (
        !parsed.success ||
        parsed.data.tenantId !== tenantId ||
        parsed.data.locationId !== locationId ||
        parsed.data.orderId !== orderId
      )
        throw new Error(
          "Courier comparison could not be verified. Refresh dispatch before trying again.",
        );
      setReview(parsed.data);
      setNow(Date.now());
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(reason instanceof Error ? reason.message : "Courier comparison is unavailable.");
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }
  async function book() {
    const selected = review?.selected;
    if (
      pending.current ||
      !current ||
      !selected ||
      bookingAttempted ||
      (selected.provider !== "uber_direct" && selected.provider !== "just_eat_go") ||
      !review.bookingProviders.includes(selected.provider)
    )
      return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    setBookingAttempted(true);
    try {
      const result = await requestOpsAction(
        "/api/ops/delivery/book",
        {
          tenantId,
          locationId,
          orderId,
          provider: selected.provider,
          maxAmountPence: selected.amountPence,
        },
        courierBookingResponseSchema,
        controller.signal,
      );
      if (pending.current !== controller || controller.signal.aborted) return;
      if (
        result.tenantId !== tenantId ||
        result.locationId !== locationId ||
        result.booking.orderId !== orderId
      )
        throw new Error(
          "The booking result did not match this order. Check delivery bookings before continuing.",
        );
      onBookingSaved(result.booking);
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(
          reason instanceof Error
            ? reason.message
            : "The booking needs recovery. Check delivery bookings before requesting another courier.",
        );
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }
  const external =
    review?.selected &&
    (review.selected.provider === "uber_direct" || review.selected.provider === "just_eat_go")
      ? review.selected.provider
      : null;
  return (
    <section className="space-y-3 rounded-xl border p-3" aria-label="Smart delivery comparison">
      <button
        type="button"
        className="md-ops-button md-ops-secondary"
        disabled={busy}
        onClick={() => void compare()}
      >
        {review ? <RefreshCw size={16} /> : <Truck size={16} />}{" "}
        {busy
          ? bookingAttempted
            ? "Checking booking…"
            : "Comparing available couriers…"
          : review
            ? "Refresh courier quotes"
            : "Compare delivery options"}
      </button>
      {error && (
        <p role="alert" className="text-sm font-semibold text-red-800">
          {error}
        </p>
      )}
      {review && (
        <div className="space-y-3">
          <p role="status" className="text-sm font-bold md-ops-ink">
            {!current
              ? "Comparison expired — refresh for current options."
              : review.selected
                ? "Lowest eligible cost: " +
                  COURIER_PROVIDER_LABELS[review.selected.provider] +
                  " · " +
                  money(review.selected.amountPence)
                : review.reason in SMART_DELIVERY_REASONS
                  ? SMART_DELIVERY_REASONS[review.reason as keyof typeof SMART_DELIVERY_REASONS]
                  : "No provider currently meets the delivery limits."}
          </p>
          <ul className="space-y-2 text-sm">
            {review.providers
              .filter(
                (p) =>
                  ["own_fleet", "uber_direct", "just_eat_go"].includes(p.provider) || p.eligible,
              )
              .map((provider) => (
                <li key={provider.provider} className="rounded-lg border p-3">
                  <strong className="md-ops-ink">
                    {COURIER_PROVIDER_LABELS[provider.provider]}
                  </strong>
                  {provider.quote ? (
                    <p className="mt-1 md-ops-text">
                      {money(provider.quote.amountPence)} · pickup {provider.quote.pickupMinutes}{" "}
                      min · delivery {provider.quote.estimatedMinutes} min
                      {provider.provider === "own_fleet" ? " (configured driver estimate)" : ""}
                    </p>
                  ) : (
                    <p className="mt-1 md-ops-muted">
                      {provider.reasons.map((reason) => SMART_DELIVERY_REASONS[reason]).join(" ")}
                    </p>
                  )}
                </li>
              ))}
          </ul>
          {review.selectedDriverId && (
            <button
              type="button"
              className="md-ops-button md-ops-secondary"
              disabled={!current || busy}
              onClick={() => {
                if (current && review.selectedDriverId) onChooseDriver(review.selectedDriverId);
              }}
            >
              Choose suggested own driver
            </button>
          )}
          <p className="text-xs md-ops-muted">
            The quoted cost is MealDeck’s cost and does not change the customer’s paid total.
            Own-driver offers still require driver acceptance and sealed-bag handover.
          </p>
          {external && review.bookingProviders.includes(external) && (
            <div className="space-y-2 rounded-xl border p-3">
              <button
                type="button"
                className="md-ops-button md-ops-primary"
                disabled={!current || busy || bookingAttempted}
                onClick={() => void book()}
              >
                <Truck size={16} />
                {busy && bookingAttempted
                  ? "Saving and checking booking…"
                  : "Book " +
                    COURIER_PROVIDER_LABELS[external] +
                    " · up to " +
                    money(review.selected!.amountPence)}
              </button>
              <p className="text-xs md-ops-muted">
                Booking checks the current lowest eligible quote again. A different provider or
                higher price requires a fresh review. One delivery covers every sealed bag.
              </p>
              {bookingAttempted && !busy && (
                <p role="status" className="text-sm font-semibold text-amber-950">
                  Check Courier bookings and recovery before attempting another dispatch.
                </p>
              )}
            </div>
          )}
          {external && !review.bookingProviders.includes(external) && (
            <p className="text-xs md-ops-muted">
              Booking for this provider needs setup. Use the provider’s approved dispatch workflow
              and check any uncertain booking before trying another courier.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
