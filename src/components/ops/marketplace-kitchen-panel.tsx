import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { RefreshCw, Search, Store, AlertCircle } from "lucide-react";
import {
  fetchMarketplaceBoard,
  reconcileMarketplaceBoardSnapshot,
  retainMarketplaceActionFloor,
  retainMarketplaceBoardHistoryFloors,
  type MarketplaceBoard,
  type MarketplaceBoardActionFloor,
  type MarketplaceBoardActionResult,
  type MarketplaceBoardOrder,
} from "@/lib/mealdeck-marketplace-board";
import { MARKETPLACE_LABELS, MARKETPLACE_STATE_LABELS } from "@/lib/mealdeck-marketplace";
import { OpsRequestError } from "@/lib/mealdeck-ops-browser";
import {
  requestMarketplaceAction,
  type MarketplaceActionResult,
} from "@/lib/mealdeck-marketplace-actions";
import { requestMarketplacePreparation } from "@/lib/mealdeck-marketplace-preparation";
import { MarketplaceHistoryPanel } from "./marketplace-history-panel";
import { UberEatsAssistedPanel } from "./uber-eats-assisted-panel";

type Source = "all" | keyof typeof MARKETPLACE_LABELS;
type View = "active" | "review" | "completed" | "all";
const money = (pence: number) =>
  new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(pence / 100);
const when = (at: string) =>
  new Date(at).toLocaleString("en-GB", {
    timeZone: "Europe/London",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
const historyWhen = (at: string) =>
  new Date(at).toLocaleString("en-GB", {
    timeZone: "Europe/London",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
const completed = (order: MarketplaceBoardOrder) =>
  ["handed_over", "cancelled"].includes(order.marketplace.platform_state);

export type MarketplacePreparationChange =
  | { action: "set_item_ready"; externalLineId: string; ready: boolean }
  | { action: "set_packed"; packed: boolean }
  | { action: "send_ready" };
export type MarketplacePreparationControls = {
  canManage: boolean;
  busy: MarketplacePreparationChange | null;
  needsRefresh: boolean;
  error?: string;
  onChange: (change: MarketplacePreparationChange) => void;
  onRefresh: () => void;
};

function preparationEligible(order: MarketplaceBoardOrder, fresh: boolean) {
  return (
    fresh &&
    order.kitchen_eligible &&
    order.payment_status === "provider_prepaid" &&
    ["accepted", "preparing", "ready"].includes(order.marketplace.platform_state) &&
    !order.hold_reason &&
    (order.marketplace.platform !== "deliveroo" ||
      order.preparation_requires_confirmation === false ||
      ["preparing", "ready"].includes(order.marketplace.platform_state)) &&
    (!order.not_before || Date.parse(order.not_before) <= Date.now())
  );
}

function canEditPreparation(order: MarketplaceBoardOrder, fresh: boolean) {
  const preparation = order.preparation;
  return Boolean(
    preparation &&
    preparation.can_update &&
    !preparation.ready_signal &&
    preparationEligible(order, fresh) &&
    preparation.item_states.length === order.items.length &&
    preparation.item_states.every(
      (item, index) => item.external_line_id === order.items[index]?.externalLineId,
    ),
  );
}

function canSendReadySignal(order: MarketplaceBoardOrder, fresh: boolean) {
  return Boolean(
    canEditPreparation(order, fresh) &&
    order.preparation?.can_send_ready &&
    order.preparation.packed_at &&
    order.preparation.item_states.every((item) => item.ready_at !== null) &&
    order.marketplace.platform === "deliveroo" &&
    order.fulfilment === "platform_delivery" &&
    ["accepted", "preparing"].includes(order.marketplace.platform_state),
  );
}
const JUST_EAT_COURIER_LABELS = {
  driverArrivingAtRestaurant: "Courier approaching the restaurant",
  driverAtRestaurant: "Courier at the restaurant",
  onItsWay: "Order on its way",
  delivered: "Just Eat reports delivery",
} as const;

function MarketplaceCourierEvidence({
  order,
  fresh,
  savedHistory = false,
}: {
  order: MarketplaceBoardOrder;
  fresh: boolean;
  savedHistory?: boolean;
}) {
  const evidence = order.courier_evidence;
  const state = order.marketplace.platform_state;
  if (
    !evidence ||
    order.marketplace.platform !== "just_eat" ||
    order.fulfilment !== "platform_delivery" ||
    state === "cancelled"
  )
    return null;
  const needsChecking = evidence.verification === "needs_checking";
  const preparationConflict =
    order.kitchen_eligible && (evidence.status === "delivered" || needsChecking);
  const restaurantReview =
    state === "new" ||
    state === "unknown" ||
    !!order.hold_reason ||
    (!order.kitchen_eligible && state !== "handed_over");
  const warning =
    needsChecking || (!savedHistory && (!fresh || preparationConflict || restaurantReview));
  const displayWhen = savedHistory ? historyWhen : when;
  return (
    <section
      aria-label={savedHistory ? "Saved Just Eat courier evidence" : "Just Eat courier update"}
      className={
        "space-y-2 rounded-xl border p-3 text-sm " +
        (warning ? "border-amber-300 bg-amber-50 text-amber-950" : "md-ops-text")
      }
    >
      <h4 className="font-bold">
        {savedHistory ? "Saved Just Eat courier evidence" : "Just Eat courier update"}
      </h4>
      <p>
        <span className="text-xs">Last saved report</span>
        <strong className="mt-0.5 block">{JUST_EAT_COURIER_LABELS[evidence.status]}</strong>
      </p>
      <dl className="grid gap-2 text-xs sm:grid-cols-2">
        <div>
          <dt>Reported by Just Eat</dt>
          <dd className="font-semibold">
            <time dateTime={evidence.reported_at}>{displayWhen(evidence.reported_at)} UK</time>
          </dd>
        </div>
        <div>
          <dt>Received by MealDeck</dt>
          <dd className="font-semibold">
            <time dateTime={evidence.received_at}>{displayWhen(evidence.received_at)} UK</time>
          </dd>
        </div>
      </dl>
      {needsChecking && (
        <p className="font-semibold">
          {evidence.problem === "status_regressed"
            ? "A later courier report moved progress backwards. Check the original Just Eat order."
            : "Courier reports conflict at the same reported time. Check the original Just Eat order."}
        </p>
      )}
      {!savedHistory && !fresh && (
        <p className="font-semibold">
          This feed is out of date. Refresh or check the Just Eat merchant app before relying on
          this report.
        </p>
      )}
      <p
        className={
          !savedHistory && (preparationConflict || restaurantReview) ? "font-semibold" : ""
        }
      >
        {savedHistory
          ? "This is saved provider-reported evidence. It does not establish the courier’s current position or physical kitchen handover."
          : restaurantReview
            ? "This order still needs restaurant review. Courier activity does not authorise preparation or handover."
            : preparationConflict
              ? "This courier report conflicts with preparation still shown above. Check the original Just Eat order before further kitchen work."
              : "Confirm physical kitchen handover through the original merchant workflow."}
      </p>
      <p className="text-xs">
        Provider-reported courier progress does not accept an order or complete MealDeck’s KDS.
      </p>
    </section>
  );
}

export function MarketplaceHeldEvents({
  events,
  source,
}: {
  events: MarketplaceBoard["held_events"];
  source: Source;
}) {
  const matching = events.filter((event) => source === "all" || event.platform === source);
  if (matching.length === 0) return null;
  return (
    <section
      className="md-ops-card border-amber-300 bg-amber-50 p-4"
      aria-label="Marketplace orders requiring review"
    >
      <h3 className="font-bold md-ops-ink">Check these orders in the merchant apps</h3>
      <p className="mt-1 text-sm md-ops-muted">
        The source event needs payment, timing or order-detail review before it can become kitchen
        work.
      </p>
      <ul className="mt-3 space-y-2">
        {matching.map((event) => (
          <li
            key={event.connector_id + ":" + event.external_order_id}
            className="break-all text-sm md-ops-ink"
          >
            <strong>{MARKETPLACE_LABELS[event.platform]}</strong> · {event.external_order_id} ·{" "}
            {when(event.received_at)} UK
          </li>
        ))}
      </ul>
    </section>
  );
}

export function MarketplaceOrderCard({
  order,
  fresh,
  actions,
  preparationControls,
  savedHistory = false,
}: {
  order: MarketplaceBoardOrder;
  fresh: boolean;
  actions?: ReactNode;
  preparationControls?: MarketplacePreparationControls;
  savedHistory?: boolean;
}) {
  const source = MARKETPLACE_LABELS[order.marketplace.platform];
  const state = order.marketplace.platform_state;
  const needsPreparationConfirmation =
    order.marketplace.platform === "deliveroo" && order.preparation_requires_confirmation !== false;
  const verified = !savedHistory && preparationEligible(order, fresh);
  const displayWhen = savedHistory ? historyWhen : when;
  const preparation = order.preparation;
  const readySignal = preparation?.ready_signal;
  const readyItems = preparation?.item_states.filter((item) => item.ready_at !== null).length ?? 0;
  const allPrepared = Boolean(preparation && readyItems === order.items.length);
  const preparationBusy = Boolean(preparationControls?.busy);
  const canEdit = Boolean(
    !savedHistory &&
    preparationControls?.canManage &&
    canEditPreparation(order, fresh) &&
    !preparationBusy &&
    !preparationControls.needsRefresh,
  );
  return (
    <article
      className="md-ops-card min-w-0 space-y-4 p-4 sm:p-5"
      aria-label={
        (savedHistory ? "Saved " : "") + source + " order " + order.marketplace.display_reference
      }
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-bold uppercase tracking-wide md-ops-muted">
            {source} · {order.brand_name ?? order.station_name}
          </p>
          <h3 className="mt-1 break-all font-mono text-2xl font-black md-ops-ink">
            {order.marketplace.display_reference}
          </h3>
          <p className="mt-1 text-xs md-ops-muted">
            Placed {displayWhen(order.placed_at)} UK · {order.station_name}
          </p>
        </div>
        <span className="rounded-lg border px-3 py-2 text-sm font-bold md-ops-ink">
          {savedHistory ? "Saved source: " : ""}
          {MARKETPLACE_STATE_LABELS[state]}
        </span>
      </header>
      <div
        className={
          "rounded-xl border p-3 text-sm " +
          (savedHistory
            ? "md-ops-text"
            : verified
              ? "border-emerald-300 bg-emerald-50 text-emerald-950"
              : "border-amber-300 bg-amber-50 text-amber-950")
        }
      >
        <p className="font-bold">
          {savedHistory
            ? "Saved marketplace record"
            : state === "cancelled"
              ? "Cancelled — do not prepare or hand over"
              : state === "handed_over"
                ? "Handed over on the marketplace"
                : verified
                  ? "Confirmed for kitchen preparation"
                  : "Review in " + source}
        </p>
        <p className="mt-1">
          {savedHistory
            ? "This saved record cannot release preparation, change a marketplace order or confirm physical handover."
            : !fresh
              ? "Refresh the feed before relying on this status."
              : order.hold_reason === "stale_intake"
                ? "This order arrived late. Check its current status in the merchant app before preparing."
                : order.hold_reason
                  ? "This order changed or returned conflicting status. Check the original order before preparing it."
                  : needsPreparationConfirmation &&
                      !["preparing", "ready", "handed_over", "cancelled"].includes(state)
                    ? "Awaiting preparation confirmation in Deliveroo. Acceptance and the scheduled time alone do not release kitchen work."
                    : order.not_before && Date.parse(order.not_before) > Date.now()
                      ? "Scheduled preparation starts " + when(order.not_before) + " UK."
                      : order.payment_status !== "provider_prepaid"
                        ? "Payment needs verification in the marketplace. Do not collect a second payment or treat this as a paid MealDeck order."
                        : state === "new"
                          ? "Received by MealDeck. Confirm acceptance with the marketplace before preparing."
                          : "Marketplace prepayment recorded. Its settlement stays with " +
                            source +
                            "."}
        </p>
      </div>
      <dl className="grid grid-cols-2 gap-3 text-sm">
        <div>
          <dt className="md-ops-muted">Collection / delivery</dt>
          <dd className="font-bold md-ops-ink">
            {order.fulfilment === "platform_delivery"
              ? source + " courier"
              : order.fulfilment === "merchant_delivery"
                ? "Merchant delivery"
                : "Customer collection"}
          </dd>
        </div>
        <div>
          <dt className="md-ops-muted">Marketplace total</dt>
          <dd className="font-bold md-ops-ink">{money(order.total_pence)}</dd>
        </div>
      </dl>
      {!savedHistory && order.fulfilment === "platform_delivery" && (
        <p className="text-xs font-semibold md-ops-muted">
          The marketplace arranges the driver. Do not request another courier.
        </p>
      )}
      {!savedHistory && order.fulfilment === "merchant_delivery" && (
        <p className="text-xs font-semibold md-ops-muted">
          Arrange delivery through the original merchant workflow until this store’s dispatch
          connection is verified.
        </p>
      )}
      <MarketplaceCourierEvidence order={order} fresh={fresh} savedHistory={savedHistory} />
      {preparation && (
        <p className="text-xs md-ops-muted">
          Each prepared check covers every unit, modifier and instruction on that food line.
        </p>
      )}
      <ul className="space-y-3 border-y py-3">
        {order.items.map((item) => {
          const readyAt = preparation?.item_states.find(
            (entry) => entry.external_line_id === item.externalLineId,
          )?.ready_at;
          const saving =
            preparationControls?.busy?.action === "set_item_ready" &&
            preparationControls.busy.externalLineId === item.externalLineId;
          return (
            <li key={item.externalLineId} className="min-w-0">
              <p className="font-black md-ops-ink [overflow-wrap:anywhere]">
                <span className="mr-2 tabular-nums">{item.quantity}×</span>
                {item.name}
              </p>
              {item.modifiers.length > 0 && (
                <ul className="ml-5 mt-1 list-disc space-y-1 text-sm md-ops-text">
                  {item.modifiers.map((modifier, index) => (
                    <li key={index} className="[overflow-wrap:anywhere]">
                      {modifier.quantity}× {modifier.name}
                    </li>
                  ))}
                </ul>
              )}
              {item.notes && (
                <p className="mt-2 whitespace-pre-wrap rounded-lg border p-2 text-sm md-ops-text [overflow-wrap:anywhere]">
                  Item note: {item.notes}
                </p>
              )}
              {preparation && (
                <div className="mt-2 space-y-1">
                  {!savedHistory && preparationControls?.canManage && !readySignal ? (
                    <button
                      type="button"
                      className="md-ops-button md-ops-secondary whitespace-normal text-left"
                      aria-pressed={Boolean(readyAt)}
                      aria-label={
                        (readyAt ? "Unmark" : "Mark") +
                        " all " +
                        item.quantity +
                        " × " +
                        item.name +
                        " prepared"
                      }
                      disabled={!canEdit}
                      onClick={() =>
                        preparationControls.onChange({
                          action: "set_item_ready",
                          externalLineId: item.externalLineId,
                          ready: !readyAt,
                        })
                      }
                    >
                      {saving
                        ? "Saving prepared check…"
                        : readyAt
                          ? "Prepared · all " + item.quantity + "×"
                          : "Mark all " + item.quantity + "× prepared"}
                    </button>
                  ) : (
                    <p className="text-sm font-semibold md-ops-text">
                      {readyAt
                        ? (savedHistory ? "Saved prepared check · all " : "Prepared · all ") +
                          item.quantity +
                          "×"
                        : savedHistory
                          ? "Prepared check not recorded"
                          : "Preparation not yet checked"}
                    </p>
                  )}
                  {readyAt && (
                    <p className="text-xs md-ops-muted">
                      Saved <time dateTime={readyAt}>{displayWhen(readyAt)} UK</time>
                    </p>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {order.notes && (
        <div className="rounded-xl border p-3 text-sm md-ops-text">
          <strong>Order notes</strong>
          <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{order.notes}</p>
        </div>
      )}
      {preparation && (
        <section
          aria-label={
            savedHistory ? "Saved marketplace preparation" : "Marketplace kitchen preparation"
          }
          className="space-y-3 rounded-xl border p-3 text-sm md-ops-text"
        >
          <h4 className="font-bold md-ops-ink">
            {savedHistory ? "Saved kitchen preparation" : "Kitchen preparation"}
          </h4>
          <p>
            {readyItems} of {order.items.length} food lines prepared.
          </p>
          {preparation.packed_at ? (
            <p className="font-semibold">
              {savedHistory ? "Packing recorded" : "All food packed"} ·{" "}
              <time dateTime={preparation.packed_at}>{displayWhen(preparation.packed_at)} UK</time>
            </p>
          ) : (
            <p>
              {savedHistory
                ? "Packing confirmation not recorded."
                : "Check every food line, then confirm all food, choices and notes are packed together."}
            </p>
          )}
          {!savedHistory && preparationControls?.canManage && !readySignal && (
            <button
              type="button"
              className="md-ops-button md-ops-secondary whitespace-normal"
              disabled={!canEdit || !allPrepared}
              onClick={() =>
                preparationControls.onChange({
                  action: "set_packed",
                  packed: !preparation.packed_at,
                })
              }
            >
              {preparationControls.busy?.action === "set_packed"
                ? "Saving packing check…"
                : preparation.packed_at
                  ? "Reopen packing"
                  : "Confirm all food packed"}
            </button>
          )}
          {readySignal ? (
            <div
              role="group"
              className="space-y-2 rounded-lg border p-3"
              aria-label="Deliveroo ready signal"
            >
              <p role="status" className="font-bold">
                {readySignal.status === "acknowledged"
                  ? savedHistory
                    ? "Saved Deliveroo ready acknowledgement"
                    : "Ready signal acknowledged by Deliveroo"
                  : readySignal.status === "sending"
                    ? savedHistory
                      ? "Ready request saved — acknowledgement not recorded"
                      : "Sending ready signal to Deliveroo"
                    : "Ready signal needs checking in Deliveroo"}
              </p>
              <p className="text-xs">
                Requested{" "}
                <time dateTime={readySignal.requested_at}>
                  {displayWhen(readySignal.requested_at)} UK
                </time>
                {readySignal.acknowledged_at && (
                  <>
                    {" "}
                    · Acknowledged{" "}
                    <time dateTime={readySignal.acknowledged_at}>
                      {displayWhen(readySignal.acknowledged_at)} UK
                    </time>
                  </>
                )}
              </p>
              {(readySignal.status === "needs_checking" ||
                (readySignal.status === "sending" &&
                  Date.now() - Date.parse(readySignal.requested_at) > 30_000)) && (
                <p className="font-semibold text-amber-950">
                  {readySignal.problem === "provider_rejected"
                    ? "Deliveroo rejected this signal. Check the original merchant order."
                    : "A saved response is still needed. Check the original Deliveroo order; do not resend this signal."}
                </p>
              )}
              <p className="text-xs">
                This signal does not confirm a source status change or physical handover. The saved
                checklist and packing are locked.
              </p>
            </div>
          ) : !savedHistory &&
            preparationControls?.canManage &&
            preparation.can_send_ready &&
            order.marketplace.platform === "deliveroo" &&
            order.fulfilment === "platform_delivery" ? (
            <button
              type="button"
              className="md-ops-button md-ops-primary whitespace-normal text-left"
              disabled={!canEdit || !canSendReadySignal(order, fresh)}
              onClick={() => preparationControls.onChange({ action: "send_ready" })}
            >
              {preparationControls.busy?.action === "send_ready"
                ? "Sending ready signal…"
                : "Food cooked and packed — send ready signal"}
            </button>
          ) : (
            <p className="text-xs md-ops-muted">
              {savedHistory ? (
                "No ready-signal request is saved for this order."
              ) : (
                <>
                  Update readiness in the {source} merchant app when a ready signal is unavailable
                  here.
                </>
              )}
            </p>
          )}
          {savedHistory ? null : !fresh ? (
            <p className="font-semibold text-amber-950">
              Refresh the feed before changing preparation.
            </p>
          ) : !preparationEligible(order, fresh) ? (
            <p className="font-semibold text-amber-950">
              Saved checks do not authorise preparation or handover while this source order needs
              review.
            </p>
          ) : !preparation.can_update && !readySignal ? (
            <p className="text-xs md-ops-muted">
              Preparation changes are unavailable for this order. Continue in the original merchant
              app.
            </p>
          ) : !preparationControls?.canManage ? (
            <p className="text-xs md-ops-muted">Your role can view the saved preparation checks.</p>
          ) : null}
          {!savedHistory && preparationControls?.error && (
            <p role="alert" className="font-semibold text-red-800">
              {preparationControls.error}
            </p>
          )}
          {!savedHistory && preparationControls?.needsRefresh && !preparationBusy && (
            <p className="font-semibold text-amber-950">
              Refresh to check the saved preparation before another change.
            </p>
          )}
          {!savedHistory &&
            preparationControls &&
            (readySignal || preparationControls.needsRefresh) && (
              <button
                type="button"
                className="md-ops-button md-ops-secondary"
                disabled={preparationBusy}
                onClick={preparationControls.onRefresh}
              >
                <RefreshCw size={16} /> Refresh preparation
              </button>
            )}
          <p className="text-xs md-ops-muted">
            These are staff preparation checks. Marketplace acceptance, payment and physical
            handover stay separate.
          </p>
        </section>
      )}
      <footer className="space-y-1 text-xs md-ops-muted">
        {savedHistory ? (
          <p>
            Read-only saved history. Current order decisions remain in the authorised kitchen and
            merchant workflows.
          </p>
        ) : (
          (actions ?? <p>Accept, reject and update this order in the {source} merchant app.</p>)
        )}
        <p>
          {savedHistory ? "Saved source update: " : "Last source update: "}
          {order.marketplace.confirmed_at
            ? displayWhen(order.marketplace.confirmed_at) + " UK"
            : "Not verified"}
          . Handover does not confirm customer delivery.
        </p>
      </footer>
    </article>
  );
}

export function MarketplaceOrderActions({
  tenantId,
  locationId,
  order,
  fresh,
  canManage,
  onChanged,
}: {
  tenantId: string;
  locationId: string;
  order: MarketplaceBoardOrder;
  fresh: boolean;
  canManage: boolean;
  onChanged: (result: MarketplaceActionResult) => Promise<void>;
}) {
  const [busy, setBusy] = useState<"accept" | "refresh" | null>(null);
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
    },
    [],
  );
  const source = MARKETPLACE_LABELS[order.marketplace.platform];
  const capabilities = order.native_actions;
  const acceptance = capabilities?.acceptance;
  async function act(action: "accept" | "refresh") {
    if (pending.current || !fresh || !canManage || !capabilities) return;
    if (action === "accept" && (!capabilities.can_accept || attempted)) return;
    if (action === "refresh" && !capabilities.can_refresh) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(action);
    setError("");
    setNotice("");
    if (action === "accept") setAttempted(true);
    try {
      const result = await requestMarketplaceAction(
        { tenantId, locationId, orderId: order.order_id, action, expectedRevision: order.revision },
        controller.signal,
      );
      if (controller.signal.aborted || pending.current !== controller) return;
      if (result.revision < order.revision)
        throw new Error(
          "The marketplace result is older than this order. Refresh before continuing.",
        );
      setNotice(
        result.platformState === "cancelled"
          ? source + " confirmed cancellation. Do not prepare this order."
          : result.nativeActions.acceptance?.problem === "order_held"
            ? "This order needs review. Check the original merchant order before preparing."
            : result.nativeActions.acceptance?.status === "confirmed"
              ? source +
                " confirmed acceptance. Check the ticket’s kitchen eligibility before preparing."
              : result.nativeActions.acceptance
                ? "Acceptance is awaiting source confirmation. Check the original order before preparing."
                : "Source status checked. Review the order’s kitchen eligibility below.",
      );
      await onChanged(result);
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(
          reason instanceof Error
            ? reason.message
            : "This action needs source verification. Refresh the order and check its merchant app.",
        );
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(null);
      }
    }
  }
  return (
    <section className="space-y-2 py-2" aria-label={source + " order actions"}>
      {acceptance && (
        <p
          role="status"
          className={
            "font-semibold " +
            (acceptance.status === "confirmed" &&
            order.marketplace.platform_state !== "cancelled" &&
            !order.hold_reason
              ? "text-emerald-900"
              : "text-amber-950")
          }
        >
          {order.marketplace.platform_state === "cancelled"
            ? "Cancelled by " + source + ". Any earlier acceptance no longer releases this order."
            : order.hold_reason
              ? "This order is held for review. Earlier acceptance does not release preparation."
              : acceptance.status === "confirmed"
                ? "Acceptance confirmed by " + source
                : acceptance.status === "sending"
                  ? "Acceptance request saved — awaiting source confirmation"
                  : "Acceptance needs checking in " + source}
        </p>
      )}
      {notice && (
        <p role="status" className="font-semibold md-ops-ink">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm font-semibold text-red-800">
          {error}
        </p>
      )}
      {canManage && capabilities && (
        <div className="flex flex-wrap gap-2">
          {capabilities.can_accept && !acceptance && (
            <button
              type="button"
              className="md-ops-button md-ops-primary"
              disabled={
                !fresh ||
                busy !== null ||
                attempted ||
                order.payment_status !== "provider_prepaid" ||
                !!order.hold_reason
              }
              onClick={() => void act("accept")}
            >
              {busy === "accept" ? "Requesting acceptance…" : "Accept on " + source}
            </button>
          )}
          {capabilities.can_refresh && (
            <button
              type="button"
              className="md-ops-button md-ops-secondary"
              disabled={!fresh || busy !== null}
              onClick={() => void act("refresh")}
            >
              <RefreshCw size={16} />
              {busy === "refresh"
                ? "Checking source…"
                : capabilities.refresh_mode === "signed_events"
                  ? "Check provider updates"
                  : "Refresh from " + source}
            </button>
          )}
        </div>
      )}
      {attempted && !acceptance && (
        <p className="font-semibold text-amber-950">
          Check the saved acceptance status before another action. A delayed response does not mean
          the order was rejected.
        </p>
      )}
      <p>
        {order.preparation
          ? (capabilities?.can_accept || acceptance
              ? "Rejection and physical handover continue in the "
              : "Accept, reject and confirm physical handover in the ") +
            source +
            " merchant app."
          : capabilities?.can_accept || acceptance
            ? "Preparation updates, rejection and handover continue in the " +
              source +
              " merchant app."
            : "Accept, reject and update this order in the " + source + " merchant app."}
      </p>
    </section>
  );
}

function MarketplaceKitchenTicket({
  tenantId,
  locationId,
  order,
  fresh,
  canManage,
  onChanged,
  onRefresh,
}: {
  tenantId: string;
  locationId: string;
  order: MarketplaceBoardOrder;
  fresh: boolean;
  canManage: boolean;
  onChanged: (result: MarketplaceBoardActionResult) => Promise<void>;
  onRefresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState<MarketplacePreparationChange | null>(null);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
    },
    [],
  );
  async function changePreparation(change: MarketplacePreparationChange) {
    const preparation = order.preparation;
    if (
      pending.current ||
      needsRefresh ||
      !canManage ||
      !preparation ||
      !canEditPreparation(order, fresh)
    )
      return;
    if (
      change.action === "set_item_ready" &&
      !order.items.some((item) => item.externalLineId === change.externalLineId)
    )
      return;
    if (
      change.action === "set_packed" &&
      change.packed &&
      !preparation.item_states.every((item) => item.ready_at !== null)
    )
      return;
    if (change.action === "send_ready" && !canSendReadySignal(order, fresh)) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(change);
    setNeedsRefresh(true);
    setError("");
    try {
      const result = await requestMarketplacePreparation(
        {
          tenantId,
          locationId,
          orderId: order.order_id,
          expectedRevision: order.revision,
          expectedPreparationRevision: preparation.revision,
          ...change,
        },
        controller.signal,
      );
      if (controller.signal.aborted || pending.current !== controller) return;
      await onChanged(result);
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(
          reason instanceof Error
            ? reason.message
            : "Refresh to check saved preparation before another change.",
        );
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(null);
      }
    }
  }
  return (
    <MarketplaceOrderCard
      order={order}
      fresh={fresh}
      preparationControls={{
        canManage,
        busy,
        needsRefresh,
        error,
        onChange: (change) => void changePreparation(change),
        onRefresh: () => {
          if (!pending.current) void onRefresh();
        },
      }}
      actions={
        <MarketplaceOrderActions
          tenantId={tenantId}
          locationId={locationId}
          order={order}
          fresh={fresh}
          canManage={canManage}
          onChanged={onChanged}
        />
      }
    />
  );
}

type MarketplacePanelProps = {
  tenantId: string;
  locationId: string;
  active?: boolean;
  canManage?: boolean;
};

export function OpsMarketplaceKitchenPanel(props: MarketplacePanelProps) {
  return (
    <MarketplaceKitchenViews
      key={props.tenantId + ":" + props.locationId + ":" + (props.active !== false)}
      {...props}
    />
  );
}

function MarketplaceKitchenViews(props: MarketplacePanelProps) {
  const [view, setView] = useState<"active" | "history" | "uber_assisted">("active");
  return (
    <div className="space-y-4">
      <div role="group" aria-label="Marketplace workspace" className="flex flex-wrap gap-2">
        <button
          type="button"
          className={"md-ops-button " + (view === "active" ? "md-ops-primary" : "md-ops-secondary")}
          aria-pressed={view === "active"}
          disabled={props.active === false}
          onClick={() => setView("active")}
        >
          Active orders
        </button>
        <button
          type="button"
          className={
            "md-ops-button " + (view === "history" ? "md-ops-primary" : "md-ops-secondary")
          }
          aria-pressed={view === "history"}
          disabled={props.active === false}
          onClick={() => setView("history")}
        >
          Saved history
        </button>
        <button
          type="button"
          className={"md-ops-button " + (view === "uber_assisted" ? "md-ops-primary" : "md-ops-secondary")}
          aria-pressed={view === "uber_assisted"}
          disabled={props.active === false}
          onClick={() => setView("uber_assisted")}
        >
          Staff-assisted orders
        </button>
      </div>
      {view === "uber_assisted" && props.active !== false ? (
        <UberEatsAssistedPanel tenantId={props.tenantId} locationId={props.locationId} canManage={props.canManage === true} />
      ) : view === "history" && props.active !== false ? (
        <MarketplaceHistoryPanel tenantId={props.tenantId} locationId={props.locationId} />
      ) : (
        <MarketplaceActiveKitchenPanel {...props} />
      )}
    </div>
  );
}

function MarketplaceActiveKitchenPanel({
  tenantId,
  locationId,
  active = true,
  canManage = false,
}: MarketplacePanelProps) {
  const [savedBoard, setBoard] = useState<MarketplaceBoard | null>(null);
  const board =
    active && savedBoard?.tenant_id === tenantId && savedBoard.location_id === locationId
      ? savedBoard
      : null;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [source, setSource] = useState<Source>("all");
  const [view, setView] = useState<View>("active");
  const [query, setQuery] = useState("");
  const [now, setNow] = useState(Date.now);
  const sequence = useRef(0);
  const fetching = useRef(false);
  const acceptedSnapshot = useRef<MarketplaceBoard | null>(null);
  const actionFloors = useRef<Record<string, MarketplaceBoardActionFloor>>({});
  const scope = useMemo(
    () => ({ tenantId, locationId, active, live: false }),
    [tenantId, locationId, active],
  );
  const refresh = useCallback(
    async (afterAction = false) => {
      if (!scope.live || (fetching.current && !afterAction)) return;
      // Invalidate an older poll after a mutation. Its snapshot cannot restore
      // preparation or acceptance controls while the current result is loading.
      if (afterAction || acceptedSnapshot.current === null) setBoard(null);
      fetching.current = true;
      const current = ++sequence.current;
      setLoading(true);
      setError("");
      try {
        const result = await fetchMarketplaceBoard(scope.tenantId, scope.locationId);
        if (current !== sequence.current) return;
        const accepted = reconcileMarketplaceBoardSnapshot(
          acceptedSnapshot.current,
          result,
          Object.values(actionFloors.current),
        );
        actionFloors.current = retainMarketplaceBoardHistoryFloors(actionFloors.current, accepted);
        acceptedSnapshot.current = accepted;
        setBoard(accepted);
        setNow(Date.now());
      } catch (reason) {
        if (current !== sequence.current) return;
        setBoard(null);
        setError(
          reason instanceof OpsRequestError && reason.code === "unconfigured"
            ? "The marketplace feed needs setup for this kitchen. Continue using the merchant apps."
            : "This marketplace connector feed could not be read. Continue using the merchant apps." +
                (reason instanceof Error ? " (" + reason.message + ")" : ""),
        );
      } finally {
        if (current === sequence.current) {
          fetching.current = false;
          setLoading(false);
        }
      }
    },
    [scope],
  );
  const actionChanged = useCallback(
    async (result: MarketplaceBoardActionResult) => {
      if (!scope.live) return;
      if (result.tenantId !== scope.tenantId || result.locationId !== scope.locationId)
        throw new OpsRequestError(
          "unavailable",
          "The marketplace result belongs to a different kitchen. Refresh before continuing.",
        );
      actionFloors.current[result.orderId] = retainMarketplaceActionFloor(
        actionFloors.current[result.orderId],
        result,
      );
      await refresh(true);
    },
    [scope, refresh],
  );
  useEffect(() => {
    const requests = sequence,
      pending = fetching,
      baseline = acceptedSnapshot,
      floors = actionFloors;
    scope.live = scope.active;
    if (!scope.active) {
      setBoard(null);
      setLoading(false);
    } else void refresh();
    const timer = scope.active
      ? window.setInterval(() => {
          setNow(Date.now());
          if (document.visibilityState === "visible") void refresh();
        }, 20_000)
      : null;
    return () => {
      if (timer !== null) window.clearInterval(timer);
      // An action's retained callback must not restart a previous scope after
      // its effect has been cleaned up, even if no request was pending then.
      scope.live = false;
      requests.current++;
      pending.current = false;
      baseline.current = null;
      floors.current = {};
    };
  }, [scope, refresh]);
  const renderTime = Math.max(now, Date.now());
  const fresh =
    !!board &&
    renderTime - Date.parse(board.server_time) <= 60_000 &&
    Date.parse(board.server_time) <= renderTime + 5_000;
  const orders = useMemo(() => {
    const term = query.trim().toLocaleLowerCase("en-GB");
    return (board?.orders ?? []).filter(
      (order) =>
        (source === "all" || order.marketplace.platform === source) &&
        (view === "all" ||
          (view === "completed"
            ? completed(order)
            : view === "review"
              ? !completed(order) && !order.kitchen_eligible
              : !completed(order))) &&
        (!term ||
          [
            order.marketplace.display_reference,
            order.brand_name ?? "",
            order.station_name,
            order.notes ?? "",
            ...order.items.flatMap((i) => [
              i.name,
              i.notes ?? "",
              ...i.modifiers.map((m) => m.name),
            ]),
          ]
            .join(" ")
            .toLocaleLowerCase("en-GB")
            .includes(term)),
    );
  }, [board, source, view, query]);
  return (
    <section aria-label="Marketplace kitchen orders" className="space-y-4">
      <div className="md-ops-card space-y-4 p-4 sm:p-5">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-xl font-black md-ops-ink">
              <Store size={22} />
              Marketplace orders
            </h2>
            <p className="mt-1 text-sm md-ops-muted">
              Deliveroo, Uber Eats and Just Eat · complete food and source status in one view
            </p>
          </div>
          <button
            type="button"
            className="md-ops-button md-ops-secondary"
            disabled={loading || !active}
            onClick={() => void refresh()}
          >
            <RefreshCw size={17} />
            {loading ? "Refreshing…" : "Refresh orders"}
          </button>
        </header>
        <div role="group" aria-label="Marketplace source" className="flex flex-wrap gap-2">
          {(["all", ...Object.keys(MARKETPLACE_LABELS)] as Source[]).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={source === value}
              onClick={() => setSource(value)}
              className={
                "md-ops-button " + (source === value ? "md-ops-primary" : "md-ops-secondary")
              }
            >
              {value === "all" ? "All marketplaces" : MARKETPLACE_LABELS[value]}
            </button>
          ))}
        </div>
        <div className="grid gap-3 sm:grid-cols-[1fr_220px]">
          <label className="text-sm font-semibold md-ops-ink">
            <span className="flex items-center gap-2">
              <Search size={15} />
              Find an order or dish
            </span>
            <input
              className="md-ops-field mt-1 w-full"
              value={query}
              maxLength={200}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Reference, dish, brand or note"
            />
          </label>
          <label className="text-sm font-semibold md-ops-ink">
            Show
            <select
              className="md-ops-field mt-1 w-full"
              value={view}
              onChange={(event) => setView(event.target.value as View)}
            >
              <option value="active">Active orders</option>
              <option value="review">Needs review</option>
              <option value="completed">Handed over / cancelled</option>
              <option value="all">All loaded orders</option>
            </select>
          </label>
        </div>
        {board && (
          <p className="text-xs md-ops-muted">
            {orders.length} matching orders ·{" "}
            {board.connections.filter((c) => c.observe_enabled && c.commissioned_at).length}{" "}
            configured store feeds · checked {when(board.server_time)} UK
          </p>
        )}
        {error && (
          <p role="alert" className="md-ops-status md-ops-status-error">
            <AlertCircle size={18} />
            {error}
          </p>
        )}
        {board && !fresh && (
          <p role="alert" className="md-ops-status md-ops-status-error">
            This feed is out of date. Refresh or check the original merchant apps.
          </p>
        )}
        {board && (board.has_more || board.connections_limited || board.held_events_limited) && (
          <p role="status" className="text-sm font-semibold md-ops-muted">
            This view has reached its display limit. Check the merchant apps for older or additional
            orders.
          </p>
        )}
        {board && board.connections.length === 0 && (
          <p role="status" className="text-sm md-ops-muted">
            No marketplace store feeds have been commissioned for this kitchen. Your existing
            merchant apps remain the order source.
          </p>
        )}
      </div>
      <MarketplaceHeldEvents events={board?.held_events ?? []} source={source} />
      {loading && !board && !error && (
        <p role="status" className="p-4 md-ops-muted">
          Checking the authorised marketplace feed…
        </p>
      )}
      {board && orders.length === 0 && (
        <p role="status" className="md-ops-card p-5 text-sm md-ops-muted">
          No orders match this view. Try another source or clear the search.
        </p>
      )}
      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-2">
        {orders.map((order) => (
          <MarketplaceKitchenTicket
            key={order.order_id}
            tenantId={tenantId}
            locationId={locationId}
            order={order}
            fresh={fresh}
            canManage={canManage}
            onChanged={actionChanged}
            onRefresh={() => refresh(true)}
          />
        ))}
      </div>
    </section>
  );
}
