import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Truck, RefreshCw, ShieldCheck, UserPlus } from "lucide-react";
import { opsRpc } from "@/lib/mealdeck-ops-browser";
import { z } from "zod";
import { SmartDeliveryReviewPanel } from "./smart-delivery-review";
import { OpsCourierBookingsPanel } from "./courier-bookings-panel";
import { ManualCourierPanel } from "./manual-courier-panel";
import { MANUAL_COURIER_NAMES, type ManualCourierClaim } from "@/lib/mealdeck-manual-courier";
import {
  COURIER_BOOKING_STATE_LABELS,
  retainCourierBookingVersions,
  type CourierBookingSummary,
} from "@/lib/mealdeck-courier-booking";
import { COURIER_PROVIDER_LABELS } from "@/lib/mealdeck-courier-orchestration";
import {
  DRIVER_DISPATCH_PHASE_LABELS,
  driverDispatchAvailableDrivers,
  driverDispatchBoardSchema,
  driverDispatchCanCompare,
  driverDispatchCanOffer,
  driverDispatchFresh,
  driverDispatchPhase,
  driverDispatchScopeMatches,
  driverOfferResponseSchema,
  retainDriverDispatchAssignments,
  type DriverDispatchBoard,
  type DriverDispatchOrder,
} from "@/lib/mealdeck-driver-dispatch";

const driverId = z.uuid();
const dispatchTime = (value: string) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));

export function DriverDispatchOrderSummary({
  order,
  board,
  showStatus = true,
}: {
  order: DriverDispatchOrder;
  board: DriverDispatchBoard;
  showStatus?: boolean;
}) {
  const phase = driverDispatchPhase(order, board);
  return (
    <>
      <strong className="md-ops-ink">
        {order.orderNumber
          ? "Order " + order.orderNumber
          : "Job …" + order.jobId.slice(-6).toUpperCase()}
        {" · "}
        {order.postcode}
      </strong>
      {showStatus && (
        <p className="text-sm font-semibold md-ops-ink">{DRIVER_DISPATCH_PHASE_LABELS[phase]}</p>
      )}
      {order.offeredUntil && order.assignment === "offered" && (
        <p className="text-xs md-ops-muted">
          Offer deadline {dispatchTime(order.offeredUntil)} UK. Expiry is checked by the kitchen
          server.
        </p>
      )}
      {board.version === 1 && order.assignment !== null && (
        <p className="text-xs md-ops-muted">
          This kitchen needs the dispatch recovery update to review expired or declined offers here.
        </p>
      )}
      {order.history.length > 0 && (
        <details className="rounded-lg border p-2 text-xs">
          <summary className="min-h-11 cursor-pointer content-center font-semibold md-ops-ink">
            Offer history ({order.history.length}
            {order.historyTruncated ? " most recent" : ""})
          </summary>
          <ol className="space-y-2 pt-2 md-ops-text">
            {order.history.map((event) => (
              <li key={event.eventId}>
                {event.action === "offered" ? "Offer sent" : "Driver declined"}
                {event.version === null ? "" : " · revision " + event.version}
                {" · "}
                {dispatchTime(event.occurredAt)} UK
              </li>
            ))}
          </ol>
          {order.historyTruncated && (
            <p className="mt-2 md-ops-muted">Earlier events remain in the staff audit.</p>
          )}
        </details>
      )}
    </>
  );
}

/** Presentation only: the parent validates the current board and the existing
 * authenticated RPC remains the sole offer authority. Also used by offline QA. */
export function DriverDispatchOrderCard({
  order,
  board,
  fresh,
  busy,
  canManage,
  selectedDriverId,
  externalBooking,
  manualClaim,
  comparison,
  onChooseDriver,
  onOffer,
}: {
  order: DriverDispatchOrder;
  board: DriverDispatchBoard;
  fresh: boolean;
  busy: boolean;
  canManage: boolean;
  selectedDriverId: string;
  externalBooking?: CourierBookingSummary | undefined;
  manualClaim?: ManualCourierClaim | undefined;
  comparison?: ReactNode;
  onChooseDriver: (driver: string) => void;
  onOffer: () => void;
}) {
  const available = driverDispatchAvailableDrivers(board);
  const selectedAvailable = available.some((driver) => driver.driverId === selectedDriverId);
  const canOffer = driverDispatchCanOffer(order, board);
  return (
    <article
      aria-label={
        order.orderNumber
          ? "Delivery dispatch for order " + order.orderNumber
          : "Own-driver delivery dispatch"
      }
      className="min-w-0 rounded-xl border p-4 space-y-2"
    >
      <DriverDispatchOrderSummary order={order} board={board} showStatus={!externalBooking && !manualClaim} />
      <p className="text-xs md-ops-muted">
        {manualClaim ? MANUAL_COURIER_NAMES[manualClaim.provider] + ": manual reservation" : externalBooking
          ? COURIER_PROVIDER_LABELS[externalBooking.provider] +
            ": " +
            COURIER_BOOKING_STATE_LABELS[externalBooking.state]
          : "Own-driver dispatch"}
        {" · "}Kitchen handover: {order.driverStatus}
      </p>
      {manualClaim && <p className="text-sm font-semibold md-ops-ink">Use the original reservation in the manual courier register below. Do not offer or book another driver.</p>}
      {externalBooking && (
        <p className="text-sm font-semibold md-ops-ink">
          Use the original booking in Courier bookings and recovery below.
        </p>
      )}
      {driverDispatchCanCompare(order) &&
        !externalBooking && !manualClaim &&
        fresh &&
        !busy &&
        canManage &&
        comparison}
      {canOffer && !externalBooking && !manualClaim && canManage && (
        <div className="flex flex-wrap gap-2">
          <label className="min-w-0 flex-1 text-sm font-bold md-ops-text">
            Driver
            <select
              className="md-ops-field mt-1 w-full"
              disabled={busy || !fresh || available.length === 0}
              value={selectedAvailable ? selectedDriverId : ""}
              onChange={(event) => onChooseDriver(event.target.value)}
            >
              <option value="">Choose a driver</option>
              {available.map((driver) => (
                <option key={driver.driverId} value={driver.driverId}>
                  {driver.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="md-ops-button md-ops-primary self-end"
            disabled={busy || !fresh || !selectedAvailable}
            onClick={onOffer}
          >
            {order.assignment === null ? "Offer job" : "Offer again"}
          </button>
        </div>
      )}
      {!fresh && (
        <p role="status" className="text-sm font-semibold text-amber-950">
          Refresh dispatch before choosing or offering a driver.
        </p>
      )}
      {canOffer && order.assignment !== null && !externalBooking && !manualClaim && (
        <p className="text-xs md-ops-muted">
          Offering again is a new explicit staff action for this same order. Previous offers and
          declines remain in the audit; courier comparison stays unavailable.
        </p>
      )}
    </article>
  );
}

type DriverDispatchPanelProps = {
  tenantId: string;
  locationId: string;
  canEnrol: boolean;
  canManage: boolean;
};

export function OpsDriverDispatchPanel(props: DriverDispatchPanelProps) {
  // A fresh session owns every callback when the kitchen changes. Returning to
  // the original kitchen cannot revive promises from its unmounted instance.
  return <DriverDispatchSession key={props.tenantId + ":" + props.locationId} {...props} />;
}

function DriverDispatchSession({
  tenantId,
  locationId,
  canEnrol,
  canManage,
}: DriverDispatchPanelProps) {
  const scopeKey = tenantId + ":" + locationId;
  const [expanded, setExpanded] = useState(false);
  const [storedBoard, setBoard] = useState<DriverDispatchBoard | null>(null);
  const [boardScope, setBoardScope] = useState(scopeKey);
  const board = boardScope === scopeKey ? storedBoard : null;
  const boardRef = useRef<DriverDispatchBoard | null>(null);
  const assignmentFloor = useRef<DriverDispatchOrder[]>([]);
  const requestSequence = useRef(0);
  const refreshInFlight = useRef<Promise<void> | null>(null);
  const offering = useRef(false);
  const [receivedAt, setReceivedAt] = useState(0);
  const [now, setNow] = useState(Date.now);
  const activeScope = useRef(scopeKey);
  activeScope.current = scopeKey;
  const mounted = useRef(true);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [newDriverEmail, setNewDriverEmail] = useState("");
  const [verifiedDriverId, setVerifiedDriverId] = useState<string | null>(null);
  const [newDriverName, setNewDriverName] = useState("");
  // Revocation/restoration requires a second, named manager confirmation.
  const [pendingAccess, setPendingAccess] = useState<{
    driverId: string;
    name: string;
    nextEnabled: boolean;
  } | null>(null);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [courierBookings, setCourierBookings] = useState<Record<string, CourierBookingSummary>>({});
  const [bookingRefresh, setBookingRefresh] = useState(0);
  const [manualClaims,setManualClaims]=useState<Record<string,ManualCourierClaim>>({});
  const updateManualClaims=useCallback((claims:ManualCourierClaim[])=>{
    if(!mounted.current)return;
    setManualClaims(current=>{const next={...current};for(const c of claims){const previous=next[c.orderId];if(!previous||(previous.claimId===c.claimId&&c.version>=previous.version))next[c.orderId]=c;}return next;});
  },[]);
  const updateBookings = useCallback(
    (bookings: CourierBookingSummary[]) => {
      if (!mounted.current || activeScope.current !== scopeKey) return;
      setCourierBookings((current) =>
        Object.fromEntries(
          retainCourierBookingVersions(Object.values(current), bookings).map((booking) => [
            booking.orderId,
            booking,
          ]),
        ),
      );
    },
    [scopeKey],
  );
  function bookingSaved(booking: CourierBookingSummary) {
    if (!mounted.current || activeScope.current !== scopeKey) return;
    updateBookings([booking]);
    setBookingRefresh((value) => value + 1);
    void refresh();
  }
  const refresh = useCallback((): Promise<void> => {
    if (refreshInFlight.current) return refreshInFlight.current;
    const sequence = ++requestSequence.current;
    const scope = tenantId + ":" + locationId;
    setLoading(true);
    setError("");
    const task = (async () => {
      try {
        const raw = await opsRpc<unknown>("mealdeck_ops_driver_dispatch_board", {
          p_tenant: tenantId,
          p_location: locationId,
        });
        if (
          !mounted.current ||
          sequence !== requestSequence.current ||
          activeScope.current !== scope
        )
          return;
        const parsed = driverDispatchBoardSchema.safeParse(raw);
        const received = Date.now();
        if (
          !parsed.success ||
          !driverDispatchScopeMatches(parsed.data, tenantId, locationId) ||
          !driverDispatchFresh(parsed.data, received, received)
        )
          throw new Error(
            "Driver dispatch returned an unverified or stale response. Refresh before offering a job.",
          );
        const previousTime = boardRef.current?.serverTime;
        if (
          previousTime &&
          (!parsed.data.serverTime || Date.parse(parsed.data.serverTime) < Date.parse(previousTime))
        )
          throw new Error(
            "Driver dispatch returned an older snapshot. Refresh before offering a job.",
          );
        assignmentFloor.current = retainDriverDispatchAssignments(
          assignmentFloor.current,
          parsed.data.orders,
        );
        const retained = new Map(assignmentFloor.current.map((order) => [order.jobId, order]));
        const next: DriverDispatchBoard = {
          ...parsed.data,
          orders: parsed.data.orders.map((order) => retained.get(order.jobId) ?? order),
        };
        boardRef.current = next;
        setBoardScope(scope);
        setBoard(next);
        setReceivedAt(received);
        setNow(received);
      } catch (reason) {
        if (
          !mounted.current ||
          sequence !== requestSequence.current ||
          activeScope.current !== scope
        )
          return;
        setBoard(null);
        setReceivedAt(0);
        setError(reason instanceof Error ? reason.message : "Driver dispatch is not ready.");
      } finally {
        if (
          mounted.current &&
          sequence === requestSequence.current &&
          activeScope.current === scope
        ) {
          refreshInFlight.current = null;
          setLoading(false);
        }
      }
    })();
    refreshInFlight.current = task;
    return task;
  }, [tenantId, locationId]);

  useEffect(() => {
    mounted.current = true;
    offering.current = false;
    boardRef.current = null;
    assignmentFloor.current = [];
    setBoard(null);
    setBoardScope(scopeKey);
    setChoices({});
    setCourierBookings({});
    setReceivedAt(0);
    setBusy(false);
    setLoading(false);
    return () => {
      mounted.current = false;
      // This counter must invalidate the latest request, not the generation at effect setup.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      requestSequence.current++;
      refreshInFlight.current = null;
    };
  }, [scopeKey]);

  useEffect(() => {
    if (!expanded) return;
    void refresh();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && !busyRef.current) void refresh();
    }, 20_000);
    const freshness = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => {
      window.clearInterval(timer);
      window.clearInterval(freshness);
    };
  }, [expanded, refresh]);

  async function findDriverAccount() {
    if (!canEnrol || busy || !/^\S+@\S+\.\S+$/.test(newDriverEmail.trim())) return;
    setBusy(true);
    setError("");
    setNotice("");
    setVerifiedDriverId(null);
    try {
      const data = await opsRpc<unknown>("mealdeck_ops_driver_find_verified_email", {
        p_tenant: tenantId,
        p_location: locationId,
        p_email: newDriverEmail.trim().toLowerCase(),
      });
      const parsed = z
        .strictObject({ found: z.boolean(), userId: driverId.nullable() })
        .safeParse(data);
      if (!parsed.success)
        throw new Error("Driver account lookup returned an unexpected response.");
      if (!parsed.data.found || !parsed.data.userId) {
        setError(
          "No verified MealDeck account was found for that email. Ask the driver to register and verify their email under /account, then search again.",
        );
      } else {
        setVerifiedDriverId(parsed.data.userId);
        setNotice(
          "Verified account found. Check the driver's name and email before granting driver access.",
        );
      }
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "The verified account lookup is unavailable. Ask the owner to install the driver lookup migration.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function enrol() {
    if (!canEnrol || busy || !verifiedDriverId || newDriverName.trim().length < 2) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await opsRpc("mealdeck_ops_driver_enrol", {
        p_tenant: tenantId,
        p_location: locationId,
        p_user: verifiedDriverId,
        p_name: newDriverName.trim(),
      });
      setNotice(
        "Driver approved. They can now sign in at /driver using their email code and start a shift.",
      );
      setVerifiedDriverId(null);
      setNewDriverEmail("");
      setNewDriverName("");
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not approve the driver.");
    } finally {
      setBusy(false);
    }
  }
  async function confirmDriverAccess() {
    if (!canEnrol || busy || !pendingAccess || !driverId.safeParse(pendingAccess.driverId).success)
      return;
    const currentlyListed = board?.drivers.find((d) => d.driverId === pendingAccess.driverId);
    if (!currentlyListed || currentlyListed.enabled === pendingAccess.nextEnabled) {
      setPendingAccess(null);
      setError("Driver access has changed. Refresh and review the latest roster.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await opsRpc<unknown>("mealdeck_ops_driver_set_enabled", {
        p_tenant: tenantId,
        p_location: locationId,
        p_user: pendingAccess.driverId,
        p_enabled: pendingAccess.nextEnabled,
      });
      const confirmed = z
        .strictObject({ ok: z.literal(true), enabled: z.boolean() })
        .safeParse(result);
      if (!confirmed.success || confirmed.data.enabled !== pendingAccess.nextEnabled)
        throw new Error("Driver access could not be verified. Refresh before retrying.");
      const changedName = pendingAccess.name;
      const nowEnabled = pendingAccess.nextEnabled;
      setPendingAccess(null);
      await refresh();
      setNotice(
        nowEnabled
          ? changedName + " can now sign in and start a shift. No job is assigned automatically."
          : changedName + " can no longer access driver jobs. Their shift was ended.",
      );
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Driver access could not be changed. Refresh and check the roster.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function offer(orderId: string) {
    const driver = choices[orderId];
    const snapshot = boardRef.current;
    const order = snapshot?.orders.find((row) => row.jobId === orderId);
    if (!canManage || !driver || !driverId.safeParse(driver).success || busy || offering.current)
      return;
    if (
      !snapshot ||
      !order ||
      courierBookings[orderId] || manualClaims[orderId] ||
      !driverDispatchFresh(snapshot, receivedAt, Date.now()) ||
      !driverDispatchCanOffer(order, snapshot) ||
      !driverDispatchAvailableDrivers(snapshot).some((row) => row.driverId === driver)
    ) {
      setError(
        "Refresh dispatch and choose a currently available driver before offering this job.",
      );
      return;
    }
    offering.current = true;
    const scope = activeScope.current;
    // A board request begun before the offer cannot undo its saved assignment.
    requestSequence.current++;
    refreshInFlight.current = null;
    setReceivedAt(0);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const raw = await opsRpc("mealdeck_ops_driver_offer", {
        p_tenant: tenantId,
        p_location: locationId,
        p_order: orderId,
        p_driver: driver,
      });
      if (!mounted.current || activeScope.current !== scope) return;
      const result = driverOfferResponseSchema.safeParse(raw);
      if (
        !result.success ||
        result.data.jobId !== orderId ||
        (order.assignmentVersion !== null && result.data.version <= order.assignmentVersion)
      )
        throw new Error(
          "The offer response could not be verified. Refresh to check the original job before trying again.",
        );
      assignmentFloor.current = retainDriverDispatchAssignments(assignmentFloor.current, [
        {
          ...order,
          assignment: "offered",
          assignedDriver: driver,
          assignmentVersion: snapshot.version === 2 ? result.data.version : null,
          offeredUntil: null,
        },
      ]);
      setChoices((current) => ({ ...current, [orderId]: "" }));
      setNotice("Offer sent. The driver must accept it in their app before it expires.");
      await refresh();
    } catch (reason) {
      if (!mounted.current || activeScope.current !== scope) return;
      setError(
        reason instanceof Error
          ? reason.message
          : "Offer could not be confirmed. Refresh before retrying.",
      );
    } finally {
      if (mounted.current && activeScope.current === scope) {
        offering.current = false;
        setBusy(false);
      }
    }
  }
  const fresh = board !== null && driverDispatchFresh(board, receivedAt, now);
  return (
    <section aria-label="Delivery dispatch" className="md-ops-card rounded-2xl border p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Truck size={22} aria-hidden="true" />
          <div>
            <h3 className="font-display text-lg font-black md-ops-ink">Delivery dispatch</h3>
            <p className="text-xs md-ops-muted">Luton · staff-controlled handover remains in KDS</p>
          </div>
        </div>
        <button
          type="button"
          className="md-ops-button md-ops-secondary"
          onClick={() => setExpanded(!expanded)}
          aria-expanded={expanded}
          aria-controls="mealdeck-dispatch-details"
        >
          {expanded ? "Hide dispatch" : "Show dispatch"}
        </button>
      </div>
      {expanded && (
        <div id="mealdeck-dispatch-details" className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm md-ops-muted">
              Assign only paid, fully packed delivery orders. Drivers receive the address after
              accepting.
            </p>
            <button
              type="button"
              disabled={loading || busy}
              onClick={() => void refresh()}
              className="md-ops-button md-ops-secondary"
            >
              <RefreshCw size={16} /> {loading ? "Checking…" : "Refresh"}
            </button>
          </div>
          {error && (
            <p
              className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-900"
              role="alert"
            >
              {error}
            </p>
          )}
          {notice && (
            <p
              className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900"
              role="status"
            >
              {notice}
            </p>
          )}
          {!board && !error && <p role="status">Checking authorised driver dispatch…</p>}
          {board && (
            <>
              <p className="text-sm font-bold md-ops-ink">
                {board.drivers.filter((d) => d.enabled && d.onShift).length} driver(s) on shift ·{" "}
                {board.orders.length} ready delivery job(s)
              </p>
              {!fresh && (
                <p role="status" className="text-sm font-semibold text-amber-950">
                  Refresh dispatch before choosing or offering a driver.
                </p>
              )}
              {board.ownFleetEnabled === false && (
                <p role="status" className="text-sm font-semibold text-amber-950">
                  Own-driver offers are switched off. Existing assignments remain available for
                  kitchen handover.
                </p>
              )}
              {board.ordersTruncated && (
                <p role="status" className="text-sm md-ops-muted">
                  Showing the oldest 25 ready delivery jobs. More jobs are waiting; the full order
                  list remains in KDS.
                </p>
              )}
              {board.version === 2 &&
                board.drivers.some((driver) => driver.enabled && driver.onShift) &&
                driverDispatchAvailableDrivers(board).length === 0 && (
                  <p role="status" className="text-sm font-semibold text-amber-950">
                    Every approved driver on shift has an active job. Wait for current deliveries to
                    finish.
                  </p>
                )}
              {board.drivers.filter((d) => d.enabled && d.onShift).length === 0 && (
                <p
                  className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"
                  role="status"
                >
                  No approved driver is on shift. Ask an approved driver to sign in at{" "}
                  <Link
                    to="/driver"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline font-bold"
                  >
                    /driver
                  </Link>{" "}
                  and start a shift. Do not offer jobs until an available driver is listed; KDS
                  staff still verify sealed-bag handover.
                </p>
              )}
              {board.orders.length === 0 && (
                <p className="text-sm md-ops-muted">
                  No fully packed, paid delivery jobs awaiting assignment.
                </p>
              )}
              <div className="grid gap-3 lg:grid-cols-2">
                {board.orders.map((order) => (
                  <DriverDispatchOrderCard
                    key={order.jobId}
                    order={order}
                    board={board}
                    fresh={fresh}
                    busy={busy}
                    canManage={canManage}
                    selectedDriverId={choices[order.jobId] ?? ""}
                    externalBooking={courierBookings[order.jobId]}
                    manualClaim={manualClaims[order.jobId]}
                    onChooseDriver={(driver) =>
                      setChoices((current) => ({ ...current, [order.jobId]: driver }))
                    }
                    onOffer={() => void offer(order.jobId)}
                    comparison={
                      <SmartDeliveryReviewPanel
                        key={scopeKey + ":" + order.jobId}
                        tenantId={tenantId}
                        locationId={locationId}
                        orderId={order.jobId}
                        onChooseDriver={(driver) => {
                          if (
                            driverDispatchAvailableDrivers(board).some(
                              (candidate) => candidate.driverId === driver,
                            )
                          )
                            setChoices((current) => ({ ...current, [order.jobId]: driver }));
                        }}
                        onBookingSaved={bookingSaved}
                      />
                    }
                  />
                ))}
              </div>
              <div className="border-t pt-4 space-y-3">
                <h4 className="font-bold md-ops-ink">Approved drivers</h4>
                {board.drivers.length === 0 && (
                  <div
                    className="rounded-xl border bg-amber-50 p-3 text-sm text-amber-950"
                    role="status"
                  >
                    No approved drivers. To enable dispatch: verify the driver's email in MealDeck
                    /account, find that exact email below, approve their account, then ask them to
                    sign in at /driver and start a shift. Approving access does not assign a job or
                    enable delivery payments.
                  </div>
                )}
                <ul className="space-y-2 text-sm">
                  {board.drivers.map((d) => (
                    <li key={d.driverId} className="flex flex-col gap-2 rounded-xl border p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold md-ops-ink">{d.name}</span>
                        <span className="text-xs md-ops-muted">
                          {!d.enabled ? "Access disabled" : d.onShift ? "On shift" : "Off shift"}
                        </span>
                        {canEnrol && (
                          <button
                            type="button"
                            className="md-ops-button md-ops-secondary"
                            disabled={busy || loading}
                            aria-label={
                              (d.enabled ? "Disable" : "Enable") + " driver access for " + d.name
                            }
                            onClick={() => {
                              setError("");
                              setNotice("");
                              setPendingAccess({
                                driverId: d.driverId,
                                name: d.name,
                                nextEnabled: !d.enabled,
                              });
                            }}
                          >
                            {d.enabled ? "Disable driver" : "Enable driver"}
                          </button>
                        )}
                      </div>
                      {canEnrol && pendingAccess?.driverId === d.driverId && (
                        <div className="rounded-lg border border-amber-400 bg-amber-50 p-3 space-y-2">
                          <p className="text-sm font-semibold text-amber-950" role="status">
                            Confirm {pendingAccess.nextEnabled ? "restoring" : "revoking"} driver
                            access for {d.name}?
                          </p>
                          <p className="text-xs text-amber-900">
                            {pendingAccess.nextEnabled
                              ? "Access can be restored, but the driver must start a shift themselves."
                              : "Active deliveries cannot be revoked until the kitchen finishes or resolves the job. This does not cancel any paid customer order."}
                          </p>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              className="md-ops-button md-ops-primary"
                              disabled={busy}
                              onClick={() => void confirmDriverAccess()}
                            >
                              {busy
                                ? "Checking…"
                                : pendingAccess.nextEnabled
                                  ? "Confirm enable"
                                  : "Confirm disable"}
                            </button>
                            <button
                              type="button"
                              className="md-ops-button md-ops-secondary"
                              disabled={busy}
                              onClick={() => setPendingAccess(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
                {canEnrol && (
                  <div className="grid gap-3 rounded-xl border p-3 sm:grid-cols-2">
                    <div className="sm:col-span-2">
                      <h5 className="font-bold md-ops-ink">Approve a driver in two steps</h5>
                      <p className="text-sm md-ops-muted">
                        First, the driver must create and verify an account at{" "}
                        <Link to="/account" target="_blank" className="underline">
                          MealDeck /account
                        </Link>
                        . Then find that exact email below. Only the manager can approve driver
                        access.
                      </p>
                    </div>
                    <label className="text-sm font-bold">
                      Driver's verified email address
                      <input
                        type="email"
                        autoComplete="off"
                        className="md-ops-field mt-1 w-full"
                        value={newDriverEmail}
                        disabled={busy}
                        onChange={(e) => {
                          setNewDriverEmail(e.target.value);
                          setVerifiedDriverId(null);
                        }}
                        placeholder="driver@example.com"
                      />
                    </label>
                    <button
                      type="button"
                      className="md-ops-button md-ops-secondary self-end"
                      disabled={busy || !/^\S+@\S+\.\S+$/.test(newDriverEmail.trim())}
                      onClick={() => void findDriverAccount()}
                    >
                      <UserPlus size={17} /> Find verified account
                    </button>
                    {verifiedDriverId && (
                      <>
                        <p className="sm:col-span-2 text-sm md-ops-muted" role="status">
                          Verified email found. Approve this person only after confirming they are
                          your driver.
                        </p>
                        <label className="text-sm font-bold">
                          Driver display name
                          <input
                            className="md-ops-field mt-1 w-full"
                            value={newDriverName}
                            onChange={(e) => setNewDriverName(e.target.value)}
                            disabled={busy}
                            maxLength={100}
                            placeholder="Driver name"
                          />
                        </label>
                        <button
                          type="button"
                          className="md-ops-button md-ops-primary self-end"
                          disabled={busy || newDriverName.trim().length < 2}
                          onClick={() => void enrol()}
                        >
                          <UserPlus size={17} /> Approve driver access
                        </button>
                      </>
                    )}
                  </div>
                )}
                <p className="flex gap-2 items-center text-xs md-ops-muted">
                  <ShieldCheck size={16} /> Driver app is a separate protected login. Customer
                  payment and final delivery remain staff-authorised.
                </p>
                <Link
                  to="/driver"
                  className="inline-flex items-center gap-2 underline font-bold"
                  target="_blank"
                >
                  Open driver app
                </Link>
              </div>
            </>
          )}
          <ManualCourierPanel tenantId={tenantId} locationId={locationId} canManage={canManage} manager={canEnrol}
            dispatchFresh={fresh && board?.version===2 && !busy}
            candidates={(board?.orders??[]).filter(order=>driverDispatchCanCompare(order)&&order.driverStatus==="awaiting_driver"&&!courierBookings[order.jobId]&&!manualClaims[order.jobId]).map(order=>({id:order.jobId,label:order.orderNumber?"Order "+order.orderNumber:"Job …"+order.jobId.slice(-6)}))}
            onClaimsChanged={updateManualClaims}/>
          <OpsCourierBookingsPanel
            key={scopeKey}
            canManage={canManage}
            tenantId={tenantId}
            locationId={locationId}
            refreshKey={bookingRefresh}
            onBookingsChanged={updateBookings}
          />
        </div>
      )}
    </section>
  );
}
