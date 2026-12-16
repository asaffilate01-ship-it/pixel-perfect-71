import { useCallback, useEffect, useId, useRef, useState } from "react";
import { RefreshCw, Truck } from "lucide-react";
import { opsRpc } from "@/lib/mealdeck-ops-browser";
import { requestOpsAction } from "@/lib/mealdeck-ops-action";
import { COURIER_PROVIDER_LABELS } from "@/lib/mealdeck-courier-orchestration";
import {
  courierBookingBoardSchema,
  courierBookingResponseSchema,
  COURIER_BOOKING_STATE_LABELS,
  COURIER_PROVIDER_STATUS_LABELS,
  COURIER_BOOKING_QUEUES,
  COURIER_BOOKING_QUEUE_LABELS,
  filterCourierBookingRegister,
  retainCourierBookingVersions,
  type CourierBookingBoard,
  type CourierBookingFilters,
  type CourierBookingSummary,
} from "@/lib/mealdeck-courier-booking";

const money = (pence: number) =>
  new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(pence / 100);
const when = (time: string) =>
  new Date(time).toLocaleString("en-GB", {
    timeZone: "Europe/London",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

const RECOVERY_STATUS_LABELS = {
  waiting: "Provider check queued",
  checking: "Checking the original provider booking",
  retrying: "Provider check will retry",
  needs_attention: "Provider check needs attention",
  current: "Last provider check completed",
  disabled: "Automatic provider checks disabled",
} as const;
const RECOVERY_PROBLEM_LABELS = {
  provider_unavailable: "The provider could not be reached. The original booking stays reserved.",
  identity_mismatch:
    "The provider response did not match the original booking. Review it with the provider.",
  original_reference_required: "Find the original Uber delivery ID to verify this booking.",
  configuration_changed: "The original provider account needs its approved configuration restored.",
  response_uncertain:
    "The provider response could not confirm progress. Keep the original booking.",
  recovery_conflict: "Another booking update took precedence. Check the latest verified progress.",
} as const;

export function CourierBookingCard({
  booking,
  busy,
  fresh,
  canManage,
  currentTime = Date.now(),
  onCheck,
  onResume,
}: {
  booking: CourierBookingSummary;
  busy: boolean;
  fresh: boolean;
  canManage: boolean;
  currentTime?: number;
  onCheck: (providerBookingId?: string) => void;
  onResume: () => void;
}) {
  const [providerId, setProviderId] = useState("");
  const providerIdHelp = useId();
  const missingUberId =
    booking.provider === "uber_direct" &&
    !booking.providerBookingId &&
    ["submitting", "uncertain"].includes(booking.state);
  const needsReview = [
    "prepared",
    "submitting",
    "uncertain",
    "rejected",
    "cancelled",
    "returning",
    "returned",
    "failed",
  ].includes(booking.state);
  const verifiedAt = booking.lastVerifiedAt ? Date.parse(booking.lastVerifiedAt) : Number.NaN;
  const verifiedRecently =
    fresh &&
    Number.isFinite(verifiedAt) &&
    verifiedAt <= currentTime + 5_000 &&
    currentTime - verifiedAt <= 5 * 60_000;
  return (
    <article
      className="rounded-xl border p-4 space-y-3"
      aria-label={
        COURIER_PROVIDER_LABELS[booking.provider] +
        " booking for " +
        (booking.orderNumber ?? booking.reference)
      }
    >
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h5 className="font-bold md-ops-ink">
            {booking.orderNumber
              ? "Order " + booking.orderNumber
              : "Job …" + booking.orderId.slice(-6).toUpperCase()}{" "}
            · {COURIER_PROVIDER_LABELS[booking.provider]}
          </h5>
          <p className="mt-1 text-sm md-ops-muted">
            Reviewed courier cost {money(booking.amountPence)}
          </p>
        </div>
        <span
          className={
            "rounded-lg border px-2 py-1 text-xs font-bold " +
            (needsReview
              ? "border-amber-300 bg-amber-50 text-amber-950"
              : "border-emerald-300 bg-emerald-50 text-emerald-950")
          }
        >
          {COURIER_BOOKING_STATE_LABELS[booking.state]}
        </span>
      </header>
      <dl className="space-y-2 text-xs">
        <div>
          <dt className="md-ops-muted">Original booking reference</dt>
          <dd className="break-all font-mono md-ops-ink">{booking.reference}</dd>
        </div>
        {booking.providerBookingId && (
          <div>
            <dt className="md-ops-muted">Provider delivery reference</dt>
            <dd className="break-all font-mono md-ops-ink">{booking.providerBookingId}</dd>
          </div>
        )}
        <div>
          <dt className="md-ops-muted">Last verified progress</dt>
          <dd className="font-semibold md-ops-ink">
            {COURIER_PROVIDER_STATUS_LABELS[booking.providerStatus]} ·{" "}
            {booking.lastVerifiedAt
              ? when(booking.lastVerifiedAt) + " UK"
              : "No confirmed readback"}
          </dd>
        </div>
      </dl>
      {booking.recovery && (
        <div
          className="rounded-lg border bg-white/50 p-3 text-xs space-y-1"
          aria-label="Automatic provider checks"
        >
          <p className="font-semibold md-ops-ink">
            {RECOVERY_STATUS_LABELS[booking.recovery.status]}
          </p>
          {booking.recovery.lastAttemptAt && (
            <p className="md-ops-muted">Last attempt {when(booking.recovery.lastAttemptAt)} UK</p>
          )}
          {booking.recovery.lastSuccessAt && (
            <p className="md-ops-muted">
              Last automatic verification {when(booking.recovery.lastSuccessAt)} UK
            </p>
          )}
          {booking.recovery.nextCheckAt && booking.recovery.status !== "disabled" && (
            <p className="md-ops-muted">
              {Date.parse(booking.recovery.nextCheckAt) <= currentTime
                ? "A provider check is due."
                : "Next check queued for " + when(booking.recovery.nextCheckAt) + " UK"}
            </p>
          )}
          {booking.recovery.problem && (
            <p className="font-semibold text-amber-950">
              {RECOVERY_PROBLEM_LABELS[booking.recovery.problem]}
            </p>
          )}
          <p className="md-ops-muted">
            {booking.recovery.status === "disabled"
              ? "Staff can still check the original provider booking manually."
              : "A queued check or incoming event does not confirm delivery progress."}
          </p>
        </div>
      )}
      {booking.recovery === null && (
        <p className="text-xs md-ops-muted">
          Automatic provider checks are not enabled for this booking.
        </p>
      )}
      {booking.state === "booked" && (
        <p className="text-sm md-ops-muted">
          {booking.providerStatus === "created"
            ? "The delivery exists. Wait for the courier’s collection progress before handover."
            : verifiedRecently
              ? "Check the courier’s identity and every sealed bag, then record handover in KDS."
              : "Check provider status again before handing over the sealed bags in KDS."}
        </p>
      )}
      {booking.state === "delivered" && (
        <p className="text-sm md-ops-muted">
          The provider reports delivery. Staff must still confirm completion in KDS after the
          recorded bag handover.
        </p>
      )}
      {needsReview && (
        <p className="text-sm font-semibold text-amber-950">
          Keep this order with its original booking. Check the provider before arranging any
          replacement or own-driver offer.
        </p>
      )}
      {missingUberId && (
        <label className="block text-sm font-semibold md-ops-ink">
          Original Uber delivery ID
          <input
            className="md-ops-field mt-1 w-full font-mono"
            autoComplete="off"
            value={providerId}
            disabled={busy || !canManage}
            aria-describedby={providerIdHelp}
            maxLength={104}
            onChange={(event) => setProviderId(event.target.value.trim())}
            placeholder="del_…"
          />
          <span id={providerIdHelp} className="mt-1 block text-xs font-normal md-ops-muted">
            Copy it from the original booking in Uber. MealDeck verifies its order reference and
            quote before attaching it.
          </span>
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        {booking.state === "prepared" ? (
          <button
            type="button"
            className="md-ops-button md-ops-primary"
            disabled={busy || !fresh || !canManage}
            onClick={onResume}
          >
            Finish saved booking · up to {money(booking.amountPence)}
          </button>
        ) : (
          booking.state !== "rejected" && (
            <button
              type="button"
              className="md-ops-button md-ops-secondary"
              disabled={
                busy ||
                !fresh ||
                !canManage ||
                (missingUberId && !/^del_[A-Za-z0-9_-]{1,100}$/.test(providerId))
              }
              onClick={() => onCheck(missingUberId ? providerId : undefined)}
            >
              <RefreshCw size={16} />
              Check provider status
            </button>
          )
        )}
      </div>
      {!canManage && (
        <p className="text-xs md-ops-muted">
          Your role can view this booking. Courier actions require kitchen access.
        </p>
      )}
    </article>
  );
}

export function OpsCourierBookingsPanel({
  tenantId,
  locationId,
  refreshKey,
  canManage,
  onBookingsChanged,
}: {
  tenantId: string;
  locationId: string;
  refreshKey: number;
  canManage: boolean;
  onBookingsChanged: (bookings: CourierBookingSummary[]) => void;
}) {
  const [board, setBoard] = useState<CourierBookingBoard | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [now, setNow] = useState(Date.now);
  const [queuedRefreshTick, setQueuedRefreshTick] = useState(0);
  const [filters, setFilters] = useState<CourierBookingFilters>({
    provider: "all",
    queue: "all",
    search: "",
  });
  const queuedRefresh = useRef(false);
  const mutationVersions = useRef(new Map<string, CourierBookingSummary>());
  const sequence = useRef(0),
    fetching = useRef(false),
    pending = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    if (fetching.current) {
      queuedRefresh.current = true;
      return;
    }
    fetching.current = true;
    const current = ++sequence.current;
    setLoading(true);
    try {
      const raw = await opsRpc<unknown>("mealdeck_ops_courier_booking_board", {
        p_tenant: tenantId,
        p_location: locationId,
      });
      const parsed = courierBookingBoardSchema.safeParse(raw);
      if (
        !parsed.success ||
        parsed.data.tenantId !== tenantId ||
        parsed.data.locationId !== locationId
      )
        throw new Error(
          "Delivery bookings could not be verified. Check the original provider before arranging a courier.",
        );
      if (current !== sequence.current) return;
      const bookings = retainCourierBookingVersions(
        [...mutationVersions.current.values()],
        parsed.data.bookings,
      );
      setBoard({
        ...parsed.data,
        hasMore: parsed.data.hasMore || bookings.length > 100,
        bookings: bookings.slice(0, 100),
      });
      setNow(Date.now());
      setError("");
      onBookingsChanged(bookings);
    } catch (reason) {
      if (current !== sequence.current) return;
      // Keep the last register so an interrupted read cannot make a booked job look unassigned.
      setError(
        reason instanceof Error ? reason.message : "Delivery bookings could not be checked.",
      );
    } finally {
      if (current === sequence.current) {
        fetching.current = false;
        setLoading(false);
        if (queuedRefresh.current) {
          queuedRefresh.current = false;
          setQueuedRefreshTick((value) => value + 1);
        }
      }
    }
  }, [tenantId, locationId, onBookingsChanged]);
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      setNow(Date.now());
      if (document.visibilityState === "visible") void refresh();
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [refresh, refreshKey, queuedRefreshTick]);
  useEffect(
    () => () => {
      sequence.current++;
      fetching.current = false;
      pending.current?.abort();
      pending.current = null;
    },
    [],
  );

  async function update(
    booking: CourierBookingSummary,
    resume: boolean,
    providerBookingId?: string,
  ) {
    if (pending.current || !canManage || !fresh) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusyId(booking.attemptId);
    setError("");
    setNotice("");
    try {
      const result = await requestOpsAction(
        resume ? "/api/ops/delivery/book" : "/api/ops/delivery/reconcile",
        {
          tenantId,
          locationId,
          orderId: booking.orderId,
          ...(resume
            ? {
                provider: booking.provider,
                maxAmountPence: booking.amountPence,
                attemptId: booking.attemptId,
              }
            : providerBookingId
              ? { providerBookingId }
              : {}),
        },
        courierBookingResponseSchema,
        controller.signal,
      );
      if (pending.current !== controller || controller.signal.aborted) return;
      if (
        result.tenantId !== tenantId ||
        result.locationId !== locationId ||
        result.booking.orderId !== booking.orderId ||
        result.booking.attemptId !== booking.attemptId
      )
        throw new Error("The booking result did not match this order. Refresh the register.");
      mutationVersions.current.set(result.booking.orderId, result.booking);
      setBoard((current) =>
        current
          ? {
              ...current,
              bookings: retainCourierBookingVersions([result.booking], current.bookings).slice(
                0,
                100,
              ),
            }
          : current,
      );
      onBookingsChanged([result.booking]);
      setNotice(COURIER_BOOKING_STATE_LABELS[result.booking.state] + ".");
      await refresh();
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(reason instanceof Error ? reason.message : "The original booking needs recovery.");
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusyId(null);
      }
    }
  }
  const currentTime = Math.max(now, Date.now());
  const fresh =
    !!board &&
    !error &&
    currentTime - Date.parse(board.serverTime) < 60_000 &&
    Date.parse(board.serverTime) <= currentTime + 5_000;
  const filtered = filterCourierBookingRegister(board?.bookings ?? [], filters);
  const filtersActive =
    filters.provider !== "all" || filters.queue !== "all" || filters.search.trim() !== "";
  return (
    <section className="space-y-3 border-t pt-4" aria-label="External courier bookings">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="flex items-center gap-2 font-bold md-ops-ink">
            <Truck size={18} />
            Courier bookings and recovery
          </h4>
          <p className="mt-1 text-xs md-ops-muted">
            Uber Direct and Just Eat Go · one original booking per order
          </p>
        </div>
        <button
          type="button"
          className="md-ops-button md-ops-secondary"
          disabled={loading || busyId !== null}
          onClick={() => void refresh()}
        >
          <RefreshCw size={16} />
          {loading ? "Checking…" : "Refresh bookings"}
        </button>
      </div>
      {error && (
        <p
          role="alert"
          className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"
        >
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm font-semibold md-ops-ink">
          {notice}
        </p>
      )}
      {board && !fresh && !error && (
        <p role="status" className="text-sm font-semibold text-amber-950">
          Refresh this register before acting on a booking.
        </p>
      )}
      {board?.roadSummary && (
        <section className="rounded-xl border p-3 text-sm" aria-label="Delivery funding">
          <h3 className="font-semibold">Uber Direct · delivered orders paid in the last 7 days</h3>
          <p>{board.roadSummary.orders} routed orders · {board.roadSummary.free} with free delivery</p>
          <p>Customer delivery fees {money(board.roadSummary.fees)} · Courier quotes {money(board.roadSummary.cost)}</p>
          <strong>Estimated MealDeck contribution {money(board.roadSummary.cost - board.roadSummary.fees)}</strong>
          <p className="md-ops-muted">Based on booking quotes before refunds and invoice adjustments.</p>
        </section>
      )}
      {board?.hasMore && (
        <p role="status" className="text-xs md-ops-muted">
          This register shows up to 100 bookings, prioritising unresolved work. Filters and counts
          cover only the loaded bookings. Check the original provider for older bookings.
        </p>
      )}
      {board && board.bookings.length > 0 && (
        <div className="space-y-3 rounded-xl border p-3">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <label className="block min-w-0 text-xs font-semibold md-ops-ink">
              Courier provider
              <select
                className="md-ops-field mt-1 min-h-11 w-full"
                value={filters.provider}
                onChange={(event) =>
                  setFilters((current) => ({
                    ...current,
                    provider: event.target.value as CourierBookingFilters["provider"],
                  }))
                }
              >
                <option value="all">All providers</option>
                <option value="uber_direct">Uber Direct</option>
                <option value="just_eat_go">Just Eat Go</option>
              </select>
            </label>
            <label className="block min-w-0 text-xs font-semibold md-ops-ink">
              Search order or booking reference
              <input
                type="search"
                className="md-ops-field mt-1 min-h-11 w-full"
                value={filters.search}
                maxLength={128}
                autoComplete="off"
                placeholder="Order number or provider reference"
                onChange={(event) =>
                  setFilters((current) => ({ ...current, search: event.target.value }))
                }
              />
            </label>
          </div>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Booking work queues">
            {COURIER_BOOKING_QUEUES.map((queue) => (
              <button
                key={queue}
                type="button"
                className={
                  "md-ops-button min-h-11 " +
                  (filters.queue === queue ? "md-ops-primary" : "md-ops-secondary")
                }
                aria-pressed={filters.queue === queue}
                onClick={() => setFilters((current) => ({ ...current, queue }))}
              >
                {COURIER_BOOKING_QUEUE_LABELS[queue]} · {filtered.counts[queue]}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs md-ops-muted" role="status">
              Showing {filtered.bookings.length} of {board.bookings.length} loaded bookings.
              Provider delivery still needs staff completion in KDS.
            </p>
            {filtersActive && (
              <button
                type="button"
                className="md-ops-button md-ops-secondary min-h-11"
                onClick={() => setFilters({ provider: "all", queue: "all", search: "" })}
              >
                Clear filters
              </button>
            )}
          </div>
        </div>
      )}
      {board?.bookings.length === 0 && (
        <p className="text-sm md-ops-muted">
          No external courier booking has been saved for this kitchen.
        </p>
      )}
      {board && board.bookings.length > 0 && filtered.bookings.length === 0 && (
        <p className="rounded-xl border p-4 text-sm md-ops-muted" role="status">
          No loaded bookings match these filters. Try another work queue, provider or reference.
        </p>
      )}
      <div className="grid gap-3 lg:grid-cols-2">
        {filtered.bookings.map((booking) => (
          <CourierBookingCard
            key={booking.attemptId}
            booking={booking}
            busy={busyId !== null}
            fresh={fresh}
            canManage={canManage}
            currentTime={currentTime}
            onCheck={(providerId) => void update(booking, false, providerId)}
            onResume={() => void update(booking, true)}
          />
        ))}
      </div>
    </section>
  );
}
