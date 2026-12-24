import { CheckoutGuide } from "./checkout-guide";
import { goToCheckoutSection } from "@/lib/checkout-guide";
import {
  readCounterAttempt,
  saveCounterAttempt,
  forgetCounterAttempt,
  type CounterAttempt,
} from "@/lib/counter-recovery";
import { WaitingGame } from "@/components/play/waiting-game";
import { canPlayWhileWaiting } from "@/lib/counter-service";
import { nextKitchenOpening } from "@/lib/trading-clock";
import { SmartBasket } from "./menus/smart-basket";
import { ORDER_CONTEXT_KEY, encodeOrderContext } from "@/lib/mealdeck-order-session";
import { addSuggestions, suggestedIds } from "@/lib/smart-basket";
import { decodeTimedLaunchBasket, encodeTimedLaunchBasket, updateTimedLaunchBasket } from "@/lib/launch-basket-expiration";
import {scheduledTimeLabel,scheduledDateLabel} from "@/lib/mealdeck-scheduled-orders";
import { MEALDECK_LUTON_HOURS_PROSE } from "@/lib/mealdeck-launch-schedule";
import { FestiveCheckout } from "@/components/marketing/festive-checkout";
import { Partner, useFestive } from "@/components/marketing/festive";
import { festiveDate } from "@/lib/amar";
import { includedVat } from "@/lib/luton-vat.mjs";
import { deliveryHoldNotice, useDeliveryHold } from "@/lib/mealdeck-delivery-hold";
import { CinemaEntry } from "@/components/marketing/cinema-entry";
import "@/styles.mealdeck-staff-vouchers.css";
import { usePublicMenu } from "@/components/menus/use-public-menu";
import { MilkcakeOfferTerms } from "@/components/menus/milkcake-offer-terms";
import {
  isMealDeckMilkcakePromotion,
  appliedMilkcakePromotion,
  milkcakeQuoteDisplayTotals,
  type AppliedMealDeckMilkcakePromotion,
} from "@/lib/mealdeck-milkcake-promotion";
import { useCustomerEntryPolicy } from "@/components/use-customer-entry-policy";
import { KERBSIDE_PARKING_INSTRUCTION } from "@/lib/mealdeck-customer-entry";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  ArrowLeft,
  CarFront,
  Check,
  CheckCircle2,
  Clock3,
  CreditCard,
  Loader2,
  MailCheck,
  MapPin,
  PackageCheck,
  RefreshCw,
  ShieldCheck,
  ShoppingBag,
  Truck,
} from "lucide-react";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { MealDeckLogo } from "./mealdeck-logo";
import { GroupPaymentChoice } from "./group-payments/payment-choice";
import { OrderNotificationsCard } from "./order-notifications-card";
import { CustomerOrderComms } from "./customer-order-comms";
import {
  sharedPaymentRoomPath,
  type SharedPaymentCapabilities,
  type SharedPaymentChoice,
} from "@/lib/mealdeck-shared-payments";
import {
  readSharedPaymentCapabilities,
  rememberSharedPaymentRoom,
  requestSharedPayment,
} from "@/lib/mealdeck-shared-payments-browser";
import {
  encodeLaunchPicks,
  findLaunchMenuItem,
  LAUNCH_PICKS_STORAGE_KEY,
  launchSelectionLabels,
  type LaunchMenuPick,
} from "@/lib/launch-menu-picks";
import {
  CHECKOUT_BASKET_HANDOFF_KEY,
  clearLaunchCheckoutTransfer,
  prepareLaunchCheckout,
  readLaunchCheckoutTransfer,
  readLaunchCheckoutPicks,
  type LaunchCheckoutGroup,
} from "@/lib/launch-basket-transfer";
import { LAUNCH_BASKET_EXPIRY_NOTICE } from "@/lib/launch-basket-expiration";
import type { MealDeckPackingPlan } from "@/lib/mealdeck-checkout-selection";
import { formatPackingBagName } from "@/lib/mealdeck-packing-name";
import {
  formatLaunchMenuPrice,
  formatLaunchPromotionalPrice,
  launchMenuOfferBasketDisplayPrice,
} from "@/lib/launch-menu-display-prices";
import { launchCrossSelectionSummaries } from "@/lib/launch-menu-upsells";
import {
  getMealDeckCustomerAccessToken,
  initializeMealDeckCustomerClient,
  readMealDeckCustomerAccount,
  subscribeMealDeckCustomerAuth,
  type CustomerAccountState,
} from "@/lib/mealdeck-customer-browser";
import { parseKerbsideVehicle, type MealDeckOpeningOffer } from "@/lib/mealdeck-opening-offer";
import { customerOrderElapsedMinutes } from "@/lib/mealdeck-customer-order-timing";
import { normaliseUkPostcode, ownDriverShortfallPence, parseOwnDriverAddress } from "@/lib/mealdeck-own-driver-delivery";
import { mealDeckDeliveryPolicy } from "@/lib/mealdeck-delivery-pricing-policy";
import { deliveryAreaRejectionMessage, parseDeliveryAreaReadback } from "@/lib/mealdeck-delivery-postcode-notice";
import { orderDisplayNumber } from "@/lib/mealdeck-order-number";
import {
  isExpiredUnpaidReceipt,
  EXPIRED_CHECKOUT_LABEL,
} from "@/lib/mealdeck-expired-checkout";
import {
  customerConfirmationInstruction,
  visibleCustomerConfirmationCode,
} from "@/lib/mealdeck-customer-confirmation";
import {
  MAX_ORDER_NOTES_LENGTH,
  ORDER_NOTES_ERROR_MESSAGE,
  normaliseOrderNotes,
  orderNotesMatch,
} from "@/lib/mealdeck-order-notes";
import { safeMealDeckCheckoutRedirect } from "@/lib/mealdeck-checkout-url";
import {
  CHECKOUT_MODE_KEY,
  checkoutModeForEntry,
  requestMealDeckAvailability,
  requestMealDeckCheckout,
  type MealDeckCheckoutMode,
} from "@/lib/mealdeck-checkout-browser";
import { notificationReceiptMode } from "@/lib/mealdeck-order-notifications-browser";
import {
  GUEST_PRIVACY_VERSION,
  normaliseGuestInput,
  parseGuestCheckoutState,
  type GuestCheckoutState,
} from "@/lib/mealdeck-guest";
import {
  kitchenAcceptsNewOrders,
  parseKitchenAvailability,
  type KitchenAvailability,
} from "@/lib/mealdeck-kitchen-availability";
import {
  requestWhatsAppCheckout,
  matchingWhatsAppReceiptContext,
  readWhatsAppPaymentAttempt,
  rememberWhatsAppPaymentAttempt,
  whatsAppCheckoutStorageKey,
  whatsAppDraftBagQuantities,
  whatsAppGuestContactMatches,
  whatsAppPaymentRecovery,
  whatsAppQuoteInput,
  type WhatsAppCheckoutContext,
  type WhatsAppPaymentAttempt,
} from "@/lib/mealdeck-whatsapp-checkout-browser";

const FULFILMENT_KEY = "mealdeck-checkout-fulfilment-v1";
const ATTEMPT_KEY = "mealdeck-checkout-attempt-v2";
type Fulfilment = "pickup" | "curbside" | "delivery";
type DeliveryAddressDraft = {
  postcode: string;
  doorNumber: string;
  roadName: string;
  addressLine2: string;
};
type DeliveryArea = { postcode: string; eligible: boolean; distanceMetres: number | null };
type PricedLine = {
  lineId: string;
  parentLineId: string | null;
  name: string;
  quantity: number;
  base_unit_pence: number;
  unit_pence: number;
  line_pence: number;
  promotion?: AppliedMealDeckMilkcakePromotion;
  modifiers: {
    group_name: string;
    name: string;
    quantity_per_parent?: number;
    price_delta_pence: number;
    kind: string;
    target_brand_name: string | null;
    target_description: string | null;
  }[];
  attachment: string | null;
};
type Quote = {
  quoteId: string;
  expiresAt: string;
  grossPence: number;
  discountPence: number;
  staffVoucherApplied?: boolean;
  totalPence: number;
  collectionEstimateMinutes: number;
  deliveryEstimateMinutes?: number;
  deliveryFeePence?: number;
  lines: PricedLine[];
  openingOffer: MealDeckOpeningOffer;
  packingPlan: MealDeckPackingPlan;
  notes?: string | null;
};
type Receipt = {
  scheduled?: {due:string;review:boolean};
  courierTracking?: string;
  orderId: string;
  quoteId: string;
  status: string;
  paymentStatus: string;
  verifiedPaid: boolean;
  orderNumber?: string | null;
  handoffCode: string | null;
  fulfilment: Fulfilment;
  createdAt: string;
  paidAt: string | null;
  acceptedAt: string | null;
  preparingAt: string | null;
  readyForCollectionAt: string | null;
  completedAt: string | null;
  driverHandoverAt?: string | null;
  deliveredAt?: string | null;
  estimatedReadyAt: string | null;
  serverNow: string;
  collectionEstimateMinutes: number;
  grossPence: number;
  discountPence: number;
  staffVoucherApplied?: boolean;
  totalPence: number;
  lines: PricedLine[];
  passStatus: string | null;
  held: boolean;
  paymentSessionExpired: boolean;
  packingPlan: MealDeckPackingPlan;
  notes?: string | null;
};
type CheckoutStatus = {
  advanceOnly?:boolean;
  scheduleEnabled?:boolean;
  scheduleTimes?:Partial<Record<Fulfilment,string[]>>;
  available: boolean;
  fulfilments?: Fulfilment[];
  prelaunchVerification?: boolean;
  staffVoucherEligible?: boolean;
  closedToday?: boolean;
  openingOffer: MealDeckOpeningOffer;
  guestCheckout: GuestCheckoutState;
  kitchen: KitchenAvailability | null;
};
type ApiResult = {
  attemptId?: string;
  state?: "review" | "receipt" | "retry";
  quote?: Quote;
  receipt?: Receipt;
  checkoutUrl?: string;
  orderId?: string;
  message?: string;
  error?: string;
  guestCheckout?: GuestCheckoutState;
  postcode?: string;
  eligible?: boolean;
  distanceMetres?: number | null;
};

function clock(value: string | null) {
  return value && Number.isFinite(Date.parse(value))
    ? new Intl.DateTimeFormat("en-GB", {
        timeZone: "Europe/London",
        hour: "2-digit",
        minute: "2-digit",
      }).format(new Date(value))
    : "";
}
async function checkoutRequest(
  mode: MealDeckCheckoutMode,
  input: Record<string, unknown>,
  signal?: AbortSignal,
  whatsApp = false,
): Promise<ApiResult> {
  return requestMealDeckCheckout<ApiResult>(
    mode,
    input,
    getMealDeckCustomerAccessToken,
    signal,
    fetch,
    whatsApp ? { source: "whatsapp" } : undefined,
  );
}

function KitchenAvailabilityNotice({
  status,
  current,
  available,
}: {
  status: CheckoutStatus | null;
  current: boolean;
  available: boolean;
}) {
  if(current && available && status?.advanceOnly) return <section role="status" className="md-checkout-kitchen-notice">
    <Clock3 size={23} aria-hidden="true"/><div><h2>Pre-order for {scheduledDateLabel(status.scheduleTimes?.pickup?.[0]??"")}</h2>
    <p>Closed for immediate orders. Choose a collection or kerbside time. You’ll pay now for your selected time.</p></div></section>;
  if (!status || (current && available && status.kitchen?.state !== "busy")) return null;
  const kitchen = status.kitchen;
  let tone = "unavailable";
  let heading = "Ordering is currently unavailable";
  let message = "You can still browse the menus and prepare your basket.";
  if (!current) {
    heading = "We can't confirm ordering availability";
    message = "Check your connection to see the latest availability.";
  } else if (!available && nextKitchenOpening(status.openingOffer?.serverNow)) {
    tone = "closed";
    heading = "The Luton kitchen is closed";
    message = nextKitchenOpening(status.openingOffer?.serverNow) + " Check back then for available times.";
  } else if (status.closedToday === true) {
    tone = "closed";
    heading = "MealDeck Luton is closed today";
    message = `${MEALDECK_LUTON_HOURS_PROSE} You can still browse and keep your basket for when we next open.`;
  } else if (kitchen?.state === "paused") {
    tone = "paused";
    heading = "Ordering is temporarily paused";
    message =
      "We're not accepting new orders right now. You can still browse and keep your basket for later.";
  } else if (kitchen?.state === "closed") {
    tone = "closed";
    heading = "The Luton kitchen is closed";
    message =
      "We're not accepting new orders right now. You can still browse and keep your basket for later.";
  } else if (available && kitchen?.state === "busy") {
    tone = "busy";
    heading = "We're busy";
    message =
      kitchen.collectionEstimateMinutes === null
        ? "Your pickup estimate will be confirmed before payment."
        : `Current ASAP pickup estimate: about ${kitchen.collectionEstimateMinutes} minutes after payment.`;
  }
  return (
    <section
      className={`md-checkout-kitchen-notice is-${tone}`}
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      <Clock3 size={23} aria-hidden="true" />
      <div>
        <p className="md-checkout-kitchen-label">Luton · New orders</p>
        <h2>{heading}</h2>
        <p>{message}</p>
      </div>
    </section>
  );
}

export function DetailedOrderLines({
  lines,
  packingPlan,
}: {
  lines: PricedLine[];
  packingPlan: MealDeckPackingPlan;
}) {
  const promotion = appliedMilkcakePromotion(lines);
  const offerBagNumber = promotion
    ? Math.min(
        ...packingPlan.bags
          .filter((bag) =>
            bag.allocations.some(
              (allocation) => allocation.lineId === promotion.lineId && allocation.quantity > 0,
            ),
          )
          .map((bag) => bag.number),
      )
    : null;
  return (
    <div className="md-checkout-itemised">
      <p className="md-checkout-packing-label">
        <PackageCheck size={16} />
        {packingPlan.separateBags ? "Separate numbered bags" : "Pack together"} ·{" "}
        {packingPlan.cutleryRequested ? "Cutlery requested" : "No cutlery requested"}
      </p>
      {packingPlan.bags.map((bag) => (
        <section
          className="md-checkout-bag"
          key={bag.number}
          aria-label={formatPackingBagName(bag)}
        >
          <h3>{formatPackingBagName(bag)}</h3>
          <ul>
            {bag.allocations.map((allocation) => {
              const line = lines.find((item) => item.lineId === allocation.lineId);
              if (!line) return null;
              const parent = line.parentLineId
                ? lines.find((item) => item.lineId === line.parentLineId)
                : null;
              const offerQuantity =
                promotion?.lineId === line.lineId && offerBagNumber === bag.number ? 1 : 0;
              const displayLinePence =
                line.unit_pence * allocation.quantity - (offerQuantity ? 300 : 0);
              return (
                <li key={allocation.lineId} className={parent ? "md-checkout-linked-extra" : ""}>
                  <div className="md-checkout-line-detail">
                    <div className="md-checkout-line-heading">
                      <strong>
                        {allocation.quantity} × {line.name}
                      </strong>
                      <span>
                        {formatLaunchPromotionalPrice(
                          displayLinePence,
                          offerQuantity ? line.promotion : undefined,
                        )}
                      </span>
                    </div>
                    {parent && <small>Extra with {parent.name}</small>}
                    {offerQuantity === 1 && (
                      <p className="md-checkout-offer">
                        <MilkcakeOfferTerms explained />
                      </p>
                    )}
                    <dl className="md-checkout-choice-list">
                      {offerQuantity === 1 ? (
                        <>
                          <div>
                            <dt>
                              1 milkcake · offer included
                              {line.modifiers.length ? ", with choices" : ""}
                            </dt>
                            <dd>
                              {formatLaunchPromotionalPrice(line.unit_pence - 300, line.promotion)}
                            </dd>
                          </div>
                          {allocation.quantity > 1 && (
                            <div>
                              <dt>
                                {allocation.quantity - 1} additional milkcake
                                {allocation.quantity > 2 ? "s" : ""} · before 30% off
                              </dt>
                              <dd>
                                {formatLaunchMenuPrice(line.unit_pence * (allocation.quantity - 1))}
                              </dd>
                            </div>
                          )}
                        </>
                      ) : (
                        <div>
                          <dt>{line.modifiers.length ? "Each, including choices" : "Each"}</dt>
                          <dd>{formatLaunchMenuPrice(line.unit_pence)}</dd>
                        </div>
                      )}
                      {line.modifiers.map((modifier, index) => (
                        <div key={index}>
                          <dt>
                            <span>{modifier.group_name}</span>
                            {allocation.quantity * (modifier.quantity_per_parent ?? 1)} ×{" "}
                            {modifier.target_brand_name ? modifier.target_brand_name + " · " : ""}
                            {modifier.name}
                            {modifier.target_description && (
                              <small>{modifier.target_description}</small>
                            )}
                          </dt>
                          <dd>Included</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

function ReceiptProgress({ receipt }: { receipt: Receipt }) {
  const [elapsed, setElapsed] = useState<number | null>(null);
  useEffect(() => {
    const observed = performance.now();
    const tick = () =>
      setElapsed(
        customerOrderElapsedMinutes(
          receipt.paidAt,
          receipt.serverNow,
          performance.now() - observed,
        ),
      );
    tick();
    const timer = setInterval(tick, 30_000);
    return () => clearInterval(timer);
  }, [receipt.paidAt, receipt.serverNow]);
  const stages =
    receipt.fulfilment === "delivery"
      ? [
          { label: "Placed", at: receipt.paidAt },
          { label: "Accepted", at: receipt.acceptedAt },
          { label: "Preparing", at: receipt.preparingAt },
          { label: "Ready", at: receipt.readyForCollectionAt },
          { label: "Handed to driver", at: receipt.driverHandoverAt ?? null },
          { label: "Delivered", at: receipt.deliveredAt ?? null },
        ]
      : [
          { label: "Placed", at: receipt.paidAt },
          { label: "Accepted", at: receipt.acceptedAt },
          { label: "Preparing", at: receipt.preparingAt },
          { label: "Ready", at: receipt.readyForCollectionAt },
          { label: "Completed", at: receipt.completedAt },
        ];
  const count = stages.filter((stage) => stage.at).length;
  return (
    <section className="md-checkout-progress" aria-label="Order progress">
      <div className="md-checkout-progress-heading">
        <h2>Your order, live</h2>
        <span>
          {receipt.completedAt
            ? "Completed"
            : elapsed === null
              ? "Updating order time"
              : elapsed === 0
                ? "Just placed"
                : elapsed + " min since ordering"}
        </span>
      </div>
      <div
        className="md-checkout-progress-bar"
        role="progressbar"
        aria-label="Order progress"
        aria-valuemin={0}
        aria-valuemax={stages.length}
        aria-valuenow={count}
        aria-valuetext={stages[Math.max(0, count - 1)]?.label}
      >
        <span style={{ width: `${(count / stages.length) * 100}%` }} />
      </div>
      <ol>
        {stages.map((stage) => (
          <li key={stage.label} className={stage.at ? "is-complete" : ""}>
            <span aria-hidden="true">
              {stage.at ? <Check size={15} /> : <span className="md-checkout-dot" />}
            </span>
            <strong>{stage.label}</strong>
            <small>{stage.at ? clock(stage.at) : "Waiting"}</small>
          </li>
        ))}
      </ol>
      <p>
        {receipt.completedAt
          ? "Thanks for ordering with MealDeck. Enjoy your food."
          : receipt.fulfilment === "delivery" && receipt.driverHandoverAt
            ? "Your order is with the driver. We will update this page when delivery is confirmed."
            : receipt.fulfilment === "delivery" && receipt.readyForCollectionAt
              ? "Your order is packed and ready for the driver."
              : receipt.readyForCollectionAt
                ? "Your complete order is packed and ready. Give your collection code to the team at handover."
                : receipt.preparingAt
                  ? receipt.fulfilment === "delivery"
                    ? "The kitchen is preparing your brands for delivery."
                    : "The kitchen is preparing your brands together for one collection."
                  : receipt.acceptedAt
                    ? "The kitchen has accepted your order. We'll update this page as it progresses."
                    : "Payment confirmed. Your order is with the kitchen, awaiting acceptance."}
      </p>
    </section>
  );
}

export function CheckoutPriceSummary({
  total,
  fulfilment,
}: {
  total: Pick<Quote, "grossPence" | "discountPence" | "totalPence" | "lines" | "staffVoucherApplied">;
  fulfilment?: Fulfilment | null;
}) {
  const display = milkcakeQuoteDisplayTotals(total);
  const hasMilkcakeOffer = !!display.promotion;
  return (
    <dl className="md-checkout-totals">
      <div>
        <dt>Items & upgrades</dt>
        <dd>{formatLaunchPromotionalPrice(display.itemsSubtotalPence, display.promotion)}</dd>
      </div>
      {display.openingDiscountPence > 0 && (
        <div className="md-checkout-discount">
          <dt>{total.staffVoucherApplied === true ? "Staff voucher · 50% off" : hasMilkcakeOffer ? "30% off other items & extras" : total.discountPence === Math.round(total.grossPence * 0.3) ? "Opening weekend · 30% off" : "Order discount"}</dt>
          <dd>−{formatLaunchMenuPrice(display.openingDiscountPence)}</dd>
        </div>
      )}
      {hasMilkcakeOffer && (
        <div>
          <dt>One 99p milkcake</dt>
          <dd>Discount included</dd>
        </div>
      )}
      <div>
        <dt>
          {fulfilment === "delivery" ? "Own-driver delivery" : "Collection / kerbside pickup"}
        </dt>
        <dd>Free</dd>
      </div>
      <div>
        <dt>VAT included (20%)</dt>
        <dd>{formatLaunchMenuPrice(includedVat(total.totalPence).vat)}</dd>
      </div>
      <div className="md-checkout-total">
        <dt>Total</dt>
        <dd>{formatLaunchMenuPrice(total.totalPence)}</dd>
      </div>
    </dl>
  );
}

export function CheckoutActionFeedback({
  issue,
  paymentPending,
}: {
  issue: string | null;
  paymentPending: boolean;
}) {
  const errorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!issue || !errorRef.current) return;
    errorRef.current.focus({ preventScroll: true });
    errorRef.current.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
      block: "nearest",
    });
  }, [issue]);
  if (issue)
    return (
      <p
        ref={errorRef}
        className="md-checkout-notice md-checkout-error md-checkout-action-feedback"
        role="alert"
        tabIndex={-1}
      >
        {issue}
      </p>
    );
  if (paymentPending)
    return (
      <p className="md-checkout-action-feedback md-checkout-muted" role="status">
        Keep this page open while we connect to secure checkout.
      </p>
    );
  return null;
}

export function CheckoutSpecialRequests({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();
  let invalid = false;
  try {
    normaliseOrderNotes(value);
  } catch {
    invalid = true;
  }
  const characters = [...value.replace(/\r\n?/g, "\n").trim()].length;
  return (
    <div className="md-checkout-special-requests">
      <label htmlFor={id}>
        Special requests <span>(optional)</span>
      </label>
      <textarea
        id={id}
        value={value}
        rows={3}
        maxLength={MAX_ORDER_NOTES_LENGTH * 2}
        disabled={disabled}
        placeholder="No onions; sauce separately"
        aria-invalid={invalid}
        aria-describedby={`${id}-help ${id}-count${invalid ? ` ${id}-error` : ""}`}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      <div className="md-checkout-request-help">
        <p id={`${id}-help`}>Choose extra items and paid add-ons from the menu.</p>
        <p id={`${id}-count`} className="md-checkout-request-count">
          {characters} / {MAX_ORDER_NOTES_LENGTH}
          <span className="sr-only"> characters</span>
        </p>
      </div>
      {invalid && (
        <p id={`${id}-error`} className="md-checkout-request-error" role="alert">
          {ORDER_NOTES_ERROR_MESSAGE}
        </p>
      )}
    </div>
  );
}

/** Review only saved server instructions, never an unsaved local draft. */
export function CheckoutSpecialRequestsReview({ notes }: { notes?: string | null }) {
  if (!notes) return null;
  return (
    <section className="md-checkout-saved-requests" aria-label="Special requests">
      <h3>Special requests</h3>
      <p>{notes}</p>
    </section>
  );
}

type LaunchCheckoutProps = {
  orderId?: string;
  notificationMode?: MealDeckCheckoutMode;
  cancelled?: boolean;
  groupExpected?: boolean;
  whatsAppCheckout?: WhatsAppCheckoutContext;
};

/** Stripe keeps its canonical /checkout?order return. Only this exact bound order restores chat context. */
export function LaunchCheckout(props: LaunchCheckoutProps) {
  const [recovered, setRecovered] = useState<{
    orderId: string;
    context: WhatsAppCheckoutContext | null;
  } | null>(null);
  useEffect(() => {
    if (!props.orderId || props.whatsAppCheckout) return;
    const expected = props.orderId;
    let mounted = true;
    let settled = false;
    const controller = new AbortController();
    const complete = (context: WhatsAppCheckoutContext | null) => {
      if (!mounted || settled) return;
      settled = true;
      clearTimeout(timer);
      setRecovered({ orderId: expected, context });
    };
    // An optional channel outage must never block an ordinary order receipt.
    const timer = setTimeout(() => {
      complete(null);
      controller.abort();
    }, 2_000);
    void requestWhatsAppCheckout({ action: "current" }, fetch, { signal: controller.signal })
      .then((context) => complete(matchingWhatsAppReceiptContext(context, expected)))
      .catch(() => complete(null));
    return () => {
      mounted = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [props.orderId, props.whatsAppCheckout]);
  if (props.orderId && !props.whatsAppCheckout && recovered?.orderId !== props.orderId)
    return (
      <div className="md-checkout-shell">
        <SiteHeader />
        <main className="md-checkout" id="main-content">
          <section className="md-checkout-card" role="status">
            <Loader2 className="md-checkout-spin" aria-hidden="true" />
            <h1>Checking private order access</h1>
            <p>Restoring the checkout used for this order…</p>
          </section>
        </main>
        <SiteFooter />
      </div>
    );
  const context =
    props.whatsAppCheckout ?? (recovered?.orderId === props.orderId ? recovered?.context : null);
  return (
    <LaunchCheckoutView
      key={
        (context?.handoffId ?? "website") +
        ":" +
        (props.orderId ?? "new") +
        ":" +
        (props.notificationMode ?? "saved")
      }
      {...props}
      {...(context ? { whatsAppCheckout: context } : {})}
    />
  );
}

function LaunchCheckoutView({
  orderId,
  notificationMode,
  cancelled = false,
  groupExpected = false,
  whatsAppCheckout,
}: LaunchCheckoutProps) {
  // The push link chooses the receipt's existing identity transport only.
  // It never supplies a guest token, grants access or changes checkout eligibility.
  const receiptMode = notificationReceiptMode(orderId, notificationMode);
  const whatsAppDraft = whatsAppCheckout?.draft;
  const [whatsAppBoundMode, setWhatsAppBoundMode] = useState<MealDeckCheckoutMode | null>(
    whatsAppCheckout?.quoteId ? whatsAppCheckout.checkoutMode : null,
  );
  const checkoutHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (whatsAppDraft) checkoutHeading.current?.focus();
  }, [whatsAppDraft]);
  const checkoutModeKey = whatsAppCheckout
    ? whatsAppCheckoutStorageKey(whatsAppCheckout.handoffId, "mode")
    : CHECKOUT_MODE_KEY;
  const [whatsAppPrivacyAcknowledged, setWhatsAppPrivacyAcknowledged] = useState(false);
  const [whatsAppPaymentAttempt, setWhatsAppPaymentAttempt] =
    useState<WhatsAppPaymentAttempt | null>(() => {
      if (!whatsAppCheckout) return null;
      if (whatsAppCheckout.quoteId && whatsAppCheckout.attemptId && whatsAppCheckout.checkoutMode)
        return {
          quoteId: whatsAppCheckout.quoteId,
          attemptId: whatsAppCheckout.attemptId,
          checkoutMode: whatsAppCheckout.checkoutMode,
          ...(whatsAppCheckout.orderId ? { orderId: whatsAppCheckout.orderId } : {}),
        };
      try {
        return readWhatsAppPaymentAttempt(sessionStorage, whatsAppCheckout.handoffId);
      } catch {
        return null;
      }
    });
  const entryPolicy = useCustomerEntryPolicy();
  const modeChosen = useRef(false);
  const [picks, setPicks] = useState<LaunchMenuPick[]>([]);
  const [basketLoaded, setBasketLoaded] = useState(false);
  const hold = useDeliveryHold();
  const [fulfilment, setFulfilment] = useState<Fulfilment | null>(null);
  const [vehicle, setVehicle] = useState({ make: "", registrationLast4: "", colour: "" });
  const [deliveryAddress, setDeliveryAddress] = useState<DeliveryAddressDraft>({
    postcode: "",
    doorNumber: "",
    roadName: "",
    addressLine2: "",
  });
  const [deliveryArea, setDeliveryArea] = useState<DeliveryArea | null>(null);
  const [deliveryAreaIssue, setDeliveryAreaIssue] = useState<string | null>(null);
  const [checkingDeliveryArea, setCheckingDeliveryArea] = useState(false);
  const deliveryLookupGeneration = useRef(0);
  const [account, setAccount] = useState<CustomerAccountState | null>(null);
  const [accountIssue, setAccountIssue] = useState<string | null>(null);
  const [status, setStatus] = useState<CheckoutStatus | null>(null);
  const [statusCurrent, setStatusCurrent] = useState(false);
  const [selectedCheckoutMode, setCheckoutMode] = useState<MealDeckCheckoutMode>(
    whatsAppCheckout?.checkoutMode ??
      whatsAppPaymentAttempt?.checkoutMode ??
      receiptMode ??
      (orderId ? "member" : "guest"),
  );
  const [guestDetails, setGuestDetails] = useState({
    name: whatsAppDraft?.customer.name ?? "",
    email: "",
    phone: whatsAppDraft?.customer.phone ?? "",
  });
  useEffect(() => {
    if (
      !entryPolicy ||
      orderId ||
      whatsAppBoundMode ||
      whatsAppPaymentAttempt ||
      modeChosen.current
    )
      return;
    try {
      const saved = sessionStorage.getItem(checkoutModeKey);
      if (saved === "member" || saved === "guest") {
        setCheckoutMode(saved);
        modeChosen.current = true;
        return;
      }
    } catch {
      /* No stored choice. */
    }
    setCheckoutMode(
      entryPolicy.emailRegistrationDeferred || status?.guestCheckout.eligible ? "guest" : "member",
    );
  }, [
    entryPolicy,
    orderId,
    checkoutModeKey,
    whatsAppPaymentAttempt,
    whatsAppBoundMode,
    status?.guestCheckout.eligible,
  ]);
  const [guestIssue, setGuestIssue] = useState<string | null>(null);
  const [counterClaim, setCounterClaim] = useState<string | null>(null);
  const [counterPending, setCounterPending] = useState<CounterAttempt | null>(null);
  const [counterError, setCounterError] = useState("");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [staffVoucherCode, setStaffVoucherCode] = useState("");
  const [showStaffVoucher, setShowStaffVoucher] = useState(false);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [issue, setIssue] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [paymentPending, setPaymentPending] = useState(false);
  const [cutleryRequested, setCutleryRequested] = useState(false);
  const [specialRequests, setSpecialRequests] = useState("");
  const [separateBags, setSeparateBags] = useState(false);
  const [bagCount, setBagCount] = useState(1);
  const [bagQuantities, setBagQuantities] = useState<Record<string, number[]>>({});
  const [groupCheckout, setGroupCheckout] = useState<LaunchCheckoutGroup | null>(null);
  const [paymentChoice, setPaymentChoice] = useState<SharedPaymentChoice>("host");
  const [sharedCapabilities, setSharedCapabilities] = useState<SharedPaymentCapabilities | null>(
    null,
  );
  const [sharedLoading, setSharedLoading] = useState(false);
  const [sharedRefresh, setSharedRefresh] = useState(0);
  const [basketIssue, setBasketIssue] = useState<string | null>(null);
  const [reviewConfirmed, setReviewConfirmed] = useState(false);
  const [receiptRefreshed, setReceiptRefreshed] = useState(false);
  const attempt = useRef<{ quoteId: string; attemptId: string } | null>(null);
  const roomAttempt = useRef<{ key: string; attemptId: string } | null>(null);
  const alive = useRef(true);
  const receiptRequest = useRef(0);
  const receiptInFlight = useRef(false);
  const checkoutRequestId = useRef(0);
  const statusRequestId = useRef(0);
  const guestStateVersion = useRef(0);
  const festive = useFestive()?.phase === "active";
  const registered = account?.status === "signed_in" && account.profile.registered;
  const checkoutMode = checkoutModeForEntry(selectedCheckoutMode, {
    hasOrder: !!orderId || !!whatsAppPaymentAttempt || !!whatsAppBoundMode,
    registrationDeferred: entryPolicy?.emailRegistrationDeferred,
    registered,
  });
  const memberEntryVisible = entryPolicy?.emailRegistrationDeferred === false || registered;
  useEffect(() => {
    if (orderId || whatsAppPaymentAttempt || whatsAppBoundMode) return;
    if (registered && status?.prelaunchVerification) setCheckoutMode("member");
    else if (!memberEntryVisible) setCheckoutMode("guest");
  }, [
    orderId,
    registered,
    status?.prelaunchVerification,
    memberEntryVisible,
    whatsAppPaymentAttempt,
    whatsAppBoundMode,
  ]);
  const guestSession = status?.guestCheckout.session ?? null;
  const whatsAppGuestMismatch = Boolean(
    whatsAppDraft && guestSession && !whatsAppGuestContactMatches(whatsAppDraft, guestSession),
  );
  const pickupContact =
    checkoutMode === "guest"
      ? guestSession
      : account?.status === "signed_in" && registered
        ? account.profile
        : null;
  useEffect(() => {
    setReviewConfirmed(false);
  }, [pickupContact?.name, pickupContact?.phone]);
  const orderingAvailable =
    status?.available === true &&
    status.kitchen !== null &&
    (status.advanceOnly ? !groupExpected && !groupCheckout && !whatsAppCheckout && paymentChoice==="host" : kitchenAcceptsNewOrders(status.kitchen.state)) &&
    status.kitchen.collectionEstimateMinutes !== null;
  const guestEligible = orderingAvailable && status?.guestCheckout.eligible === true;
  const canViewReceipt = checkoutMode === "guest" ? Boolean(guestSession) : registered;
  // Free own-driver delivery continues while the server advertises it.
  // Postcode eligibility, discounted £30 minimum and payment are rechecked
  // by the independent MealDeck backend; the browser cannot enable a courier.
  const deliveryPricingPolicy = mealDeckDeliveryPolicy(new Date().toISOString());
  const minimumFoodText = formatLaunchMenuPrice(deliveryPricingPolicy?.minimumFoodPence ?? 3_000);
  const deliveryReady =
    fulfilment !== "delivery" ||
    (status?.fulfilments?.includes("delivery") === true &&
      parseOwnDriverAddress(deliveryAddress) !== null &&
      deliveryArea?.eligible === true &&
      deliveryArea.postcode === normaliseUkPostcode(deliveryAddress.postcode));
  const methodDetailsReady = Boolean(fulfilment && status?.fulfilments?.includes(fulfilment)) && deliveryReady &&
    (fulfilment !== "curbside" || Boolean(parseKerbsideVehicle(vehicle)));
  const [requestedSlot,setRequestedSlot] = useState("");
  const scheduling=Boolean(status?.scheduleEnabled && !groupExpected && !groupCheckout && !whatsAppCheckout && paymentChoice==="host");
  const times=scheduling && fulfilment && status ? (status.scheduleTimes?.[fulfilment] ?? []).map(fulfilmentAt=>({fulfilmentAt})) : [];
  const timingAvailable = statusCurrent && orderingAvailable && !!fulfilment &&
    status?.fulfilments?.includes(fulfilment) === true;
  const timingValid=(!requestedSlot && !status?.advanceOnly) || times.some(s=>s.fulfilmentAt===requestedSlot);

  const canCheckout =
    timingValid &&
    methodDetailsReady &&
    !whatsAppCheckout?.paused &&
    deliveryReady &&
    !basketIssue &&
    picks.length > 0 &&
    orderingAvailable &&
    canViewReceipt &&
    (orderId ||
      !whatsAppDraft ||
      checkoutMode !== "guest" ||
      (whatsAppPrivacyAcknowledged && !whatsAppGuestMismatch)) &&
    (checkoutMode === "member" || guestEligible);
  const customerIdentity =
    checkoutMode === "guest"
      ? "guest:" + (guestSession?.id ?? "new")
      : "member:" + (account?.status === "signed_in" ? account.profile.userId : "signed-out");
  const publicMenu = usePublicMenu();
  const { catalogue } = publicMenu;
  const basketPrice = launchMenuOfferBasketDisplayPrice(picks, catalogue);
  const displayTotal = basketPrice.itemsSubtotalPence;
  const deliveryShortfall =
    displayTotal === null ? null : ownDriverShortfallPence(displayTotal);
  const deliveryUnderMinimum =
    fulfilment === "delivery" && deliveryShortfall !== null && deliveryShortfall > 0;
  const expiredUnpaid = receipt !== null && isExpiredUnpaidReceipt(receipt);
  const hasMilkcakeOffer = quote
    ? !!appliedMilkcakePromotion(quote.lines)
    : basketPrice.hasMilkcakeOffer;
  const accountReturnTo = whatsAppCheckout
    ? "/whatsapp/checkout"
    : !orderId && (groupExpected || groupCheckout)
      ? "/checkout?group=1"
      : "/checkout";
  const sharedAvailable =
    fulfilment !== "delivery" &&
    sharedCapabilities?.available === true &&
    (checkoutMode !== "guest" || sharedCapabilities.guestEligible);
  const sharedReady =
    sharedAvailable && !sharedLoading && separateBags && bagCount >= 2 && bagCount <= 10;

  useEffect(() => {
    if (!groupCheckout?.groupId || orderId) return;
    const controller = new AbortController();
    setSharedLoading(true);
    void readSharedPaymentCapabilities(controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setSharedCapabilities(value);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setSharedCapabilities({
            available: false,
            guestEligible: false,
            message:
              "Shared payment setup is unavailable. You can choose one payer when checkout is open.",
          });
      })
      .finally(() => {
        if (!controller.signal.aborted) setSharedLoading(false);
      });
    return () => controller.abort();
  }, [groupCheckout?.groupId, orderId, orderingAvailable, sharedRefresh]);

  useEffect(() => {
    if (whatsAppDraft) {
      setPicks(whatsAppDraft.picks);
      setFulfilment(whatsAppDraft.fulfilment);
      setVehicle(whatsAppDraft.vehicle ?? { make: "", colour: "", registrationLast4: "" });
      setSpecialRequests(whatsAppDraft.notes);
      setCutleryRequested(whatsAppDraft.packingPlan.cutleryRequested);
      setSeparateBags(whatsAppDraft.packingPlan.separateBags);
      setBagCount(whatsAppDraft.packingPlan.bagCount);
      setBagQuantities(whatsAppDraftBagQuantities(whatsAppDraft));
      setBasketLoaded(true);
      return;
    }
    const transfer = readLaunchCheckoutTransfer(groupExpected);
    setCounterClaim(transfer.claimKey ?? null);
    try {
      setCounterPending(
        transfer.claimKey ? readCounterAttempt(sessionStorage, transfer.claimKey) : null,
      );
      setCounterError("");
    } catch {
      setCounterError(
        "Cannot verify the saved counter payment. Ask the team to check before paying again.",
      );
    }
    const savedPicks = transfer.picks;
    const savedGroup = transfer.group;
    setPicks(savedPicks);
    setBasketIssue(transfer.issue);
    setQuote(null);
    setReviewConfirmed(false);
    setSpecialRequests("");
    attempt.current = null;
    setBasketLoaded(true);
    setGroupCheckout(savedGroup);
    setPaymentChoice("host");
    roomAttempt.current = null;
    setSeparateBags(!!savedGroup);
    setBagCount(savedGroup?.packing.bagCount ?? 1);
    setBagQuantities(
      Object.fromEntries(
        savedPicks.map((pick, index) => [
          "line-" + (index + 1),
          savedGroup
            ? Array.from(
                { length: savedGroup.packing.bagCount },
                (_, bag) =>
                  savedGroup.packing.allocations.find(
                    (entry) => entry.lineId === "line-" + (index + 1) && entry.bag === bag + 1,
                  )?.quantity ?? 0,
              )
            : [pick.quantity],
        ]),
      ),
    );
  }, [groupExpected, whatsAppDraft]);

  /** Expire unpaid browser baskets even while checkout remains open.
   * Paid orders and WhatsApp-bound payment attempts are never edited here. */
  useEffect(() => {
    if (orderId || whatsAppDraft || whatsAppPaymentAttempt || groupExpected || !basketLoaded) return;
    const check = () => {
      const transfer = readLaunchCheckoutTransfer(false);
      if (!transfer.issue && encodeLaunchPicks(transfer.picks) === encodeLaunchPicks(picks)) return;
      if (transfer.issue === basketIssue && encodeLaunchPicks(transfer.picks) === encodeLaunchPicks(picks))
        return;
      setPicks(transfer.picks);
      setBasketIssue(transfer.issue || LAUNCH_BASKET_EXPIRY_NOTICE);
      setQuote(null);
      setReviewConfirmed(false);
      attempt.current = null;
      setSeparateBags(false);
      setBagCount(1);
      setBagQuantities(Object.fromEntries(transfer.picks.map((pick, index) =>
        ["line-" + (index + 1), [pick.quantity]],
      )));
    };
    const visible = () => { if (document.visibilityState === "visible") check(); };
    const interval = window.setInterval(check, 1000);
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("focus", check);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("focus", check);
    };
  }, [orderId, whatsAppDraft, whatsAppPaymentAttempt, groupExpected, basketLoaded, picks, basketIssue]);

  useEffect(() => {
    try {
      if (!whatsAppDraft) {
        const saved = sessionStorage.getItem(FULFILMENT_KEY);
        if (saved === "pickup" || saved === "curbside" || saved === "delivery")
          setFulfilment(saved);
        const time = sessionStorage.getItem("mealdeck-slot-v1");
        if (time && !orderId && !groupExpected && !whatsAppCheckout && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/.test(time) && Number.isFinite(Date.parse(time))) setRequestedSlot(time);
        // A menu-stage postcode is a draft only, never proof of delivery eligibility.
        const postcodeDraft = sessionStorage.getItem("mealdeck-checkout-postcode-draft-v1");
        sessionStorage.removeItem("mealdeck-checkout-postcode-draft-v1");
        if (saved === "delivery" && postcodeDraft && !orderId && !groupExpected) {
          const normalized = normaliseUkPostcode(postcodeDraft);
          if (normalized) setDeliveryAddress(current => current.postcode ? current : { ...current, postcode: normalized });
        }
      }
      if (
        !receiptMode &&
        !whatsAppCheckout?.checkoutMode &&
        !whatsAppPaymentAttempt &&
        sessionStorage.getItem(checkoutModeKey) === "guest"
      )
        setCheckoutMode("guest");
    } catch {
      /* Optional restoration. */
    }
  }, [
    checkoutModeKey,
    receiptMode,
    orderId,
    groupExpected,
    whatsAppCheckout,
    whatsAppDraft,
    whatsAppPaymentAttempt,
  ]);

  useEffect(() => {
    alive.current = true;
    let unsubscribe: (() => void) | undefined;
    const refreshAccount = async () => {
      try {
        await initializeMealDeckCustomerClient();
        const result = await readMealDeckCustomerAccount();
        if (alive.current) {
          setAccount(result);
          setAccountIssue(null);
        }
      } catch (error) {
        if (alive.current)
          setAccountIssue(
            error instanceof Error ? error.message : "Please reconnect to your account.",
          );
      }
    };
    void refreshAccount().then(() => {
      if (!alive.current) return;
      try {
        unsubscribe = subscribeMealDeckCustomerAuth(() => {
          statusRequestId.current += 1;
          setStatusCurrent(false);
          void refreshAccount().then(refreshStatus);
        });
      } catch {
        /* Unconfigured accounts display a retry. */
      }
    });
    const controller = new AbortController();
    const refreshStatus = () => {
      if (document.visibilityState === "hidden") return;
      const requestId = ++statusRequestId.current;
      const guestVersion = guestStateVersion.current;
      void requestMealDeckAvailability(
        "/api/checkout",
        getMealDeckCustomerAccessToken,
        controller.signal,
        (url,init)=>fetch(url,{...init,headers:{...init?.headers,"X-Mealdeck-Advance":"1"}}),
      )
        .then(async (response) => {
          if (!response.ok) throw new Error("Checkout status unavailable.");
          return (await response.json()) as CheckoutStatus;
        })
        .then((data) => {
          if (
            alive.current &&
            !controller.signal.aborted &&
            requestId === statusRequestId.current &&
            guestVersion === guestStateVersion.current
          ) {
            setStatus({
              ...data,
              available: data.available === true,
              kitchen: parseKitchenAvailability(data.kitchen),
              guestCheckout: parseGuestCheckoutState(data.guestCheckout) ?? {
                eligible: false,
                session: null,
              },
            });
            setStatusCurrent(true);
          }
        })
        .catch(() => {
          if (
            alive.current &&
            !controller.signal.aborted &&
            requestId === statusRequestId.current &&
            guestVersion === guestStateVersion.current
          ) {
            setStatus((current) => ({
              available: false,
              kitchen: current?.kitchen ?? null,
              guestCheckout: { eligible: false, session: current?.guestCheckout.session ?? null },
              openingOffer: current?.openingOffer ?? {
                status: "unscheduled",
                startsAt: null,
                endsAt: null,
                timezone: "Europe/London",
                serverNow: new Date().toISOString(),
              },
            }));
            setStatusCurrent(false);
          }
        });
    };
    refreshStatus();
    const statusTimer = setInterval(refreshStatus, 30_000);
    document.addEventListener("visibilitychange", refreshStatus);
    window.addEventListener("online", refreshStatus);
    return () => {
      alive.current = false;
      checkoutRequestId.current += 1;
      unsubscribe?.();
      controller.abort();
      clearInterval(statusTimer);
      document.removeEventListener("visibilitychange", refreshStatus);
      window.removeEventListener("online", refreshStatus);
    };
  }, []);

  useEffect(() => {
    // A second customer using this device must never see the previous account's
    // receipt, final quote or pending request response.
    receiptRequest.current += 1;
    receiptInFlight.current = false;
    checkoutRequestId.current += 1;
    setBusy(false);
    setPaymentPending(false);
    setReceipt(null);
    setReceiptRefreshed(false);
    setQuote(null);
    setReviewConfirmed(false);
    setSpecialRequests(whatsAppDraft?.notes ?? "");
    setStaffVoucherCode("");
    setShowStaffVoucher(false);
    setIssue(null);
    attempt.current = null;
  }, [customerIdentity, orderId, whatsAppDraft]);

  const refreshReceipt = useCallback(
    async (signal?: AbortSignal) => {
      if (!orderId || receiptInFlight.current) return;
      receiptInFlight.current = true;
      const requestId = ++receiptRequest.current;
      try {
        const result = await checkoutRequest(checkoutMode, { action: "receipt", orderId }, signal);
        if (
          alive.current &&
          requestId === receiptRequest.current &&
          !signal?.aborted &&
          result.receipt
        ) {
          setReceipt(result.receipt);
          setReceiptRefreshed(true);
          setIssue(null);
        }
      } catch (error) {
        if (alive.current && requestId === receiptRequest.current && !signal?.aborted) {
          setIssue(error instanceof Error ? error.message : "We couldn't refresh your order.");
          setReceiptRefreshed(true);
        }
      } finally {
        if (requestId === receiptRequest.current) receiptInFlight.current = false;
      }
    },
    [orderId, checkoutMode],
  );

  useEffect(() => {
    if (
      !orderId ||
      !canViewReceipt ||
      receipt?.completedAt ||
      receipt?.paymentStatus === "refunded"
    )
      return;
    const controller = new AbortController();
    const refresh = () => {
      if (document.visibilityState !== "hidden" && navigator.onLine)
        void refreshReceipt(controller.signal);
    };
    refresh();
    const timer = setInterval(refresh, 20_000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [
    orderId,
    canViewReceipt,
    customerIdentity,
    receipt?.completedAt,
    receipt?.paymentStatus,
    refreshReceipt,
  ]);

  useEffect(() => {
    if (!receipt?.verifiedPaid) return;
    if (whatsAppCheckout) {
      try {
        const saved = readWhatsAppPaymentAttempt(sessionStorage, whatsAppCheckout.handoffId);
        if (saved?.orderId === receipt.orderId)
          sessionStorage.removeItem(whatsAppCheckoutStorageKey(whatsAppCheckout.handoffId));
      } catch {
        /* The verified receipt remains available. */
      }
      return;
    }
    try {
      const saved = JSON.parse(sessionStorage.getItem(ATTEMPT_KEY) ?? "null") as {
        orderId?: string;
        basket?: string;
        preserveSavedBasket?: boolean;
      } | null;
      if (counterClaim && counterPending?.quoteId === receipt.quoteId) {
        forgetCounterAttempt(sessionStorage, counterClaim, counterPending);
        setCounterPending(null);
        if (readLaunchCheckoutTransfer().claimKey === counterClaim) clearLaunchCheckoutTransfer();
      }
      if (saved?.orderId === receipt.orderId && saved.basket) {
        // An older paid order must not remove a newer basket prepared on this
        // device while payment was in progress.
        const clearTransfer = encodeLaunchPicks(readLaunchCheckoutPicks()) === saved.basket;
        try {
          if (
            !saved.preserveSavedBasket &&
            localStorage.getItem(LAUNCH_PICKS_STORAGE_KEY) === saved.basket
          )
            localStorage.removeItem(LAUNCH_PICKS_STORAGE_KEY);
        } catch {
          /* Session transfer can still be cleared if persistent storage is blocked. */
        }
        if (sessionStorage.getItem(CHECKOUT_BASKET_HANDOFF_KEY) === saved.basket)
          sessionStorage.removeItem(CHECKOUT_BASKET_HANDOFF_KEY);
        sessionStorage.removeItem(ATTEMPT_KEY);
        sessionStorage.removeItem(FULFILMENT_KEY);
        sessionStorage.removeItem("mealdeck-slot-v1");
        if (clearTransfer) {
          if (!saved.preserveSavedBasket) {
            sessionStorage.removeItem(ORDER_CONTEXT_KEY);
            sessionStorage.removeItem("mealdeck-order-asap-v1");
            sessionStorage.removeItem("mealdeck-checkout-postcode-draft-v1");
          }
          clearLaunchCheckoutTransfer();
        }
      }
    } catch {
      /* Never lose the confirmed receipt because local storage is unavailable. */
    }
  }, [receipt, whatsAppCheckout, counterClaim, counterPending]);

  function chooseCheckoutMode(next: MealDeckCheckoutMode) {
    if (whatsAppBoundMode && next !== whatsAppBoundMode) return;
    if (whatsAppPaymentAttempt && next !== whatsAppPaymentAttempt.checkoutMode) return;
    modeChosen.current = true;
    if (next === checkoutMode) return;
    checkoutRequestId.current += 1;
    receiptRequest.current += 1;
    receiptInFlight.current = false;
    setCheckoutMode(next);
    setBusy(false);
    setQuote(null);
    setReceipt(null);
    setReceiptRefreshed(false);
    setReviewConfirmed(false);
    setSpecialRequests(whatsAppDraft?.notes ?? "");
    setStaffVoucherCode("");
    setShowStaffVoucher(false);
    setWhatsAppPrivacyAcknowledged(false);
    attempt.current = null;
    setIssue(null);
    setGuestIssue(null);
    try {
      sessionStorage.setItem(checkoutModeKey, next);
    } catch {
      /* The selection still applies to this screen. */
    }
  }
  const festiveReminder = festive && !orderId && (
    <FestiveCheckout
      registered={!!registered}
      member={checkoutMode === "member"}
      locked={!!whatsAppBoundMode || !!whatsAppPaymentAttempt}
      busy={busy}
      returnTo={accountReturnTo}
      selectMember={() => chooseCheckoutMode("member")}
      quote={quote}
    />
  );
  async function saveGuestDetails() {
    if (busy || !guestEligible) return;
    if (whatsAppDraft && !whatsAppPrivacyAcknowledged) {
      setGuestIssue("Please acknowledge the Privacy Notice before saving your guest details.");
      return;
    }
    setGuestIssue(null);
    let contact: ReturnType<typeof normaliseGuestInput>;
    try {
      contact = normaliseGuestInput({
        action: "guest",
        ...guestDetails,
        ...(whatsAppDraft ? whatsAppDraft.customer : {}),
        privacyVersion: GUEST_PRIVACY_VERSION,
      });
    } catch (error) {
      setGuestIssue(error instanceof Error ? error.message : "Please check your contact details.");
      return;
    }
    const requestId = ++checkoutRequestId.current;
    guestStateVersion.current += 1;
    setBusy(true);
    try {
      const result = await checkoutRequest("guest", {
        action: "guest",
        ...contact,
        privacyVersion: GUEST_PRIVACY_VERSION,
      });
      const next = parseGuestCheckoutState(result.guestCheckout);
      if (!next?.session) throw new Error("We couldn't save your guest details. Please try again.");
      if (alive.current && requestId === checkoutRequestId.current) {
        setGuestDetails({ ...contact, email: contact.email ?? "" });
        setStatus((current) => (current ? { ...current, guestCheckout: next } : current));
      }
    } catch (error) {
      if (alive.current && requestId === checkoutRequestId.current)
        setGuestIssue(
          error instanceof Error ? error.message : "We couldn't save your guest details.",
        );
    } finally {
      guestStateVersion.current += 1;
      if (alive.current && requestId === checkoutRequestId.current) setBusy(false);
    }
  }
  async function endGuestSession() {
    if (busy) return;
    const requestId = ++checkoutRequestId.current;
    guestStateVersion.current += 1;
    setBusy(true);
    setGuestIssue(null);
    try {
      await checkoutRequest("guest", { action: "end_guest" });
      if (alive.current && requestId === checkoutRequestId.current) {
        setStatus((current) =>
          current
            ? { ...current, guestCheckout: { ...current.guestCheckout, session: null } }
            : current,
        );
        setGuestDetails({
          name: whatsAppDraft?.customer.name ?? "",
          email: "",
          phone: whatsAppDraft?.customer.phone ?? "",
        });
        setWhatsAppPrivacyAcknowledged(false);
      }
    } catch (error) {
      if (alive.current && requestId === checkoutRequestId.current)
        setGuestIssue(
          error instanceof Error ? error.message : "We couldn't end your guest session.",
        );
    } finally {
      guestStateVersion.current += 1;
      if (alive.current && requestId === checkoutRequestId.current) setBusy(false);
    }
  }
  useEffect(() => {
    if (!hold || orderId || whatsAppDraft || fulfilment !== "delivery") return;
    deliveryLookupGeneration.current += 1;
    setCheckingDeliveryArea(false);
    setDeliveryArea(null);
    setDeliveryAreaIssue(null);
    setFulfilment(null);
    setRequestedSlot("");
    setQuote(null);
    setReviewConfirmed(false);
    try { sessionStorage.removeItem(FULFILMENT_KEY); sessionStorage.removeItem("mealdeck-slot-v1"); } catch { /* Optional storage. */ }
  }, [hold, orderId, whatsAppDraft, fulfilment]);

  function chooseFulfilment(next: Fulfilment) {
    if (whatsAppDraft || next === fulfilment) return;
    deliveryLookupGeneration.current += 1;
    setCheckingDeliveryArea(false);
    setDeliveryArea(null);
    setDeliveryAreaIssue(null);
    setFulfilment(next);
    setRequestedSlot("");
    try { sessionStorage.removeItem("mealdeck-slot-v1"); } catch { /* optional */ }
    setQuote(null);
    setReviewConfirmed(false);
    setIssue(null);
    try {
      sessionStorage.setItem(FULFILMENT_KEY, next);
      sessionStorage.setItem(ORDER_CONTEXT_KEY, encodeOrderContext(next,true));
    } catch {
      /* Current-screen selection still works. */
    }
  }
  async function checkDeliveryArea() {
    if (fulfilment !== "delivery" || hold) return;
    const generation = ++deliveryLookupGeneration.current;
    setCheckingDeliveryArea(false);
    const postcode = normaliseUkPostcode(deliveryAddress.postcode);
    setDeliveryArea(null);
    setDeliveryAreaIssue(null);
    if (!postcode) {
      setDeliveryAreaIssue("Enter a valid postcode, for example LU4 8NU.");
      return;
    }
    setCheckingDeliveryArea(true);
    try {
      const result = await checkoutRequest("guest", { action: "delivery_area", postcode });
      if (!alive.current || generation !== deliveryLookupGeneration.current) return;
      const area = parseDeliveryAreaReadback(result, postcode);
      if (!area) throw new Error("Please check your postcode again.");
      setDeliveryArea(area);
      if (!area.eligible) setDeliveryAreaIssue(deliveryAreaRejectionMessage(area.distanceMetres));
    } catch (error) {
      if (generation === deliveryLookupGeneration.current)
        setDeliveryAreaIssue(
          error instanceof Error ? error.message : "We couldn't check this postcode right now.",
        );
    } finally {
      if (generation === deliveryLookupGeneration.current) setCheckingDeliveryArea(false);
    }
  }
  function changeDeliveryAddress(key: keyof DeliveryAddressDraft, value: string) {
    setDeliveryAddress((current) => ({ ...current, [key]: value }));
    if (key === "postcode") {
      deliveryLookupGeneration.current += 1;
      setDeliveryArea(null);
      setCheckingDeliveryArea(false);
    }
    setDeliveryAreaIssue(null);
    setQuote(null);
    setReviewConfirmed(false);
    attempt.current = null;
  }
  function updateBagCount(count: number) {
    if (whatsAppDraft) return;
    setBagCount(count);
    setQuote(null);
    setReviewConfirmed(false);
    setBagQuantities((current) =>
      Object.fromEntries(
        picks.map((pick, index) => {
          const lineId = "line-" + (index + 1);
          const existing = current[lineId] ?? [pick.quantity];
          const next = Array.from({ length: count }, (_, bag) => existing[bag] ?? 0);
          next[0] =
            (next[0] ?? 0) + existing.slice(count).reduce((sum, quantity) => sum + quantity, 0);
          return [lineId, next];
        }),
      ),
    );
  }
  function updateSpecialRequests(value: string) {
    if (whatsAppDraft) return;
    setSpecialRequests(value);
    setQuote(null);
    setReviewConfirmed(false);
    setIssue(null);
    attempt.current = null;
    roomAttempt.current = null;
  }
  function browserBasketStillValid() {
    if (orderId || whatsAppDraft || whatsAppPaymentAttempt || groupExpected) return true;
    const transfer = readLaunchCheckoutTransfer(false);
    if (!transfer.issue && encodeLaunchPicks(transfer.picks) === encodeLaunchPicks(picks)) return true;
    setPicks(transfer.picks);
    setBasketIssue(transfer.issue || LAUNCH_BASKET_EXPIRY_NOTICE);
    setQuote(null);
    setReviewConfirmed(false);
    attempt.current = null;
    setIssue(LAUNCH_BASKET_EXPIRY_NOTICE);
    return false;
  }

  async function reviewTotal(voucherCode?: string) {
    if (
      counterPending ||
      counterError ||
      !fulfilment ||
      busy ||
      !canCheckout ||
      !browserBasketStillValid()
    )
      return;
    if (voucherCode && (!quote || quote.staffVoucherApplied === true || !statusCurrent || checkoutMode !== "member" || status?.staffVoucherEligible !== true || groupCheckout || whatsAppCheckout || paymentChoice !== "host")) {
      setStaffVoucherCode("");
      setIssue("Staff vouchers are available only for verified staff direct website orders.");
      return;
    }
    if (voucherCode) {
      // Keep the previously reviewed, undiscounted server quote available if
      // this request is rejected. Never reuse its acknowledgement for payment.
      // The new attempt ID is installed only after a valid new quote arrives.
      setStaffVoucherCode("");
      setReviewConfirmed(false);
    }
    if (whatsAppPaymentAttempt) {
      setIssue(
        "Payment has already been started for this WhatsApp order. Use Resume secure payment to continue the original checkout.",
      );
      return;
    }
    if (fulfilment === "delivery" && deliveryUnderMinimum) {
      setIssue(
        "Delivery requires at least " + minimumFoodText + " of food after discounts. " +
          "Add more items and review your final total.",
      );
      return;
    }
    if (fulfilment === "delivery" && !deliveryReady) {
      setIssue("Check your delivery postcode and full address before reviewing your total.");
      return;
    }
    if (fulfilment === "curbside" && !parseKerbsideVehicle(vehicle)) {
      setIssue("Enter the car make, colour and last 4 registration characters.");
      return;
    }
    let notes: string | null;
    try {
      notes = normaliseOrderNotes(specialRequests);
    } catch {
      setIssue(ORDER_NOTES_ERROR_MESSAGE);
      return;
    }
    const requestId = ++checkoutRequestId.current;
    setBusy(true);
    setIssue(null);
    try {
      const result = await checkoutRequest(
        checkoutMode,
        whatsAppDraft
          ? whatsAppQuoteInput(whatsAppDraft)
          : {
              action: voucherCode ? "staff_voucher_quote" : "quote",
              ...(counterClaim ? { counterClaim } : {}),
              ...(status?.advanceOnly ? { scheduledFor: requestedSlot } : {}),
              ...(voucherCode ? { staffVoucherCode: voucherCode } : {}),
              ...(!groupExpected && !groupCheckout ? suggestedIds(picks) : {}),
              fulfilment,
              picks: picks.map(({ brandId, itemId, quantity, selections, crossSelections }) => ({
                brandId,
                itemId,
                quantity,
                selections,
                ...(crossSelections?.length ? { crossSelections } : {}),
              })),
              ...(fulfilment === "curbside" ? { vehicle } : {}),
              ...(fulfilment === "delivery"
                ? { deliveryAddress: parseOwnDriverAddress(deliveryAddress) }
                : {}),
              ...(notes ? { notes } : {}),
              packing: {
                cutleryRequested,
                separateBags,
                bagCount: separateBags ? bagCount : 1,
                allocations: separateBags
                  ? Object.entries(bagQuantities).flatMap(([lineId, quantities]) =>
                      quantities.flatMap((quantity, bag) =>
                        quantity > 0 ? [{ lineId, bag: bag + 1, quantity }] : [],
                      ),
                    )
                  : [],
              },
            },
        undefined,
        !!whatsAppCheckout,
      );
      if (alive.current && requestId === checkoutRequestId.current) {
        if (!result.quote) throw new Error("We couldn’t confirm your total. Please try again.");
        if (!orderNotesMatch(notes, result.quote.notes))
          throw new Error(
            "Your special requests could not be confirmed. Review them and try the final total again.",
          );
        if (voucherCode && result.quote.staffVoucherApplied !== true) throw new Error("The voucher could not be applied. Review your total again.");
        if (counterClaim && !result.attemptId)
          throw new Error("The counter payment could not be reserved.");
        setQuote(result.quote);
        if (!groupCheckout && !whatsAppCheckout && window.matchMedia("(max-width: 800px)").matches) {
          requestAnimationFrame(() => {
            if (alive.current && requestId === checkoutRequestId.current) goToCheckoutSection("basket");
          });
        }
        if (whatsAppCheckout) setWhatsAppBoundMode(checkoutMode);
        setReviewConfirmed(false);
        attempt.current = {
          quoteId: result.quote.quoteId,
          attemptId: result.attemptId ?? crypto.randomUUID(),
        };
      }
    } catch (error) {
      if (alive.current && requestId === checkoutRequestId.current)
        setIssue(error instanceof Error ? error.message : "We couldn't review your total.");
    } finally {
      if (alive.current && requestId === checkoutRequestId.current) setBusy(false);
    }
  }
  async function recoverCounter(resume: boolean) {
    if (busy || !counterClaim || !counterPending) return;
    const requestId = ++checkoutRequestId.current;
    const current = () => alive.current && requestId === checkoutRequestId.current;
    const { mode, quoteId, attemptId, scheduledFor } = counterPending;
    setIssue(null);
    setBusy(true);
    setCounterError("");
    try {
      const check = await checkoutRequest(mode, {
        action: "counter_recover",
        claimKey: counterClaim,
        quoteId,
        attemptId,
      });
      if (!current()) return;
      if (check.state === "review" && !check.orderId) {
        forgetCounterAttempt(sessionStorage, counterClaim, counterPending);
        setCounterPending(null);
        setQuote(null);
        setReviewConfirmed(false);
        setIssue("No order was prepared. Review the current total again.");
        return;
      }
      if (check.state !== "retry" && check.state !== "receipt") throw new Error();
      sessionStorage.setItem(checkoutModeKey, mode);
      if (check.orderId && (!resume || check.state === "receipt")) {
        window.location.assign("/checkout?order=" + encodeURIComponent(check.orderId));
        return;
      }
      if (!resume || check.state !== "retry") {
        setCounterError("No order was found yet. Resume only this payment or check again.");
        return;
      }
      // Same canonical quote, original schedule and actor. Normal trading,
      // stock, expiry and provider checks still run on the server.
      const result = await checkoutRequest(mode, {
        action: "pay",
        quoteId,
        attemptId,
        reviewConfirmed: true,
        ...(scheduledFor ? { scheduledFor } : {}),
      });
      if (!current()) return;
      const url = result.checkoutUrl && safeMealDeckCheckoutRedirect(result.checkoutUrl);
      if (!url || !result.orderId || (check.orderId && result.orderId !== check.orderId))
        throw new Error();
      window.location.assign(url);
    } catch {
      if (!current()) return;
      setCounterError(
        "Payment remains unconfirmed. Check the original order in this browser or ask staff. Do not pay again.",
      );
    } finally {
      if (current()) setBusy(false);
    }
  }

  async function pay(quoteId: string) {
    if (counterPending && counterPending.quoteId === quoteId) return recoverCounter(true);
    if (
      !orderId &&
      counterClaim &&
      (counterError || counterPending || attempt.current?.quoteId !== quoteId)
    )
      return;
    if (busy || !canCheckout || !browserBasketStillValid()) return;
    const requestId = ++checkoutRequestId.current;
    setBusy(true);
    setPaymentPending(true);
    setIssue(null);
    try {
      let saved: WhatsAppPaymentAttempt | null = whatsAppPaymentAttempt;
      if (whatsAppCheckout) {
        try {
          saved = readWhatsAppPaymentAttempt(sessionStorage, whatsAppCheckout.handoffId) ?? saved;
        } catch {
          /* Server recovery below remains available. */
        }
        const recovered = whatsAppPaymentRecovery(whatsAppCheckout, saved, quoteId, checkoutMode);
        if ((whatsAppCheckout.orderId || saved || whatsAppCheckout.attemptId) && !recovered)
          throw new Error(
            "This order already has a payment attempt. Reopen your WhatsApp checkout link in the original browser to continue it.",
          );
        if (recovered)
          attempt.current = { quoteId: recovered.quoteId, attemptId: recovered.attemptId };
      }
      if (attempt.current?.quoteId !== quoteId)
        attempt.current = { quoteId, attemptId: crypto.randomUUID() };
      const selected = attempt.current!;
      if (!orderId && counterClaim) {
        const saved: CounterAttempt = {
          ...selected,
          mode: checkoutMode,
          ...(requestedSlot ? { scheduledFor: requestedSlot } : {}),
        };
        saveCounterAttempt(sessionStorage, counterClaim, saved);
        setCounterPending(saved);
        sessionStorage.setItem(checkoutModeKey, checkoutMode);
      }
      if (whatsAppCheckout) {
        const recoverable = {
          ...selected,
          checkoutMode,
          ...(whatsAppCheckout.orderId ? { orderId: whatsAppCheckout.orderId } : {}),
        };
        let remembered = false;
        try {
          remembered = rememberWhatsAppPaymentAttempt(
            sessionStorage,
            whatsAppCheckout.handoffId,
            recoverable,
          );
        } catch {
          /* Storage can be unavailable. */
        }
        if (!remembered && whatsAppCheckout.attemptId !== selected.attemptId)
          throw new Error(
            "Allow browser storage before starting secure payment so this checkout can be resumed safely. You can also return to your WhatsApp conversation for help.",
          );
        setWhatsAppPaymentAttempt(recoverable);
      }
      const result = await checkoutRequest(
        checkoutMode,
        {
          action: "pay",
          ...(requestedSlot?{scheduledFor:requestedSlot}:{}),
          ...selected,
          reviewConfirmed: true,
        },
        undefined,
        !!whatsAppCheckout,
      );
      if (!alive.current || requestId !== checkoutRequestId.current) return;
      if (!result.checkoutUrl || !result.orderId)
        throw new Error("We couldn't open secure payment. Please try again.");
      if (whatsAppCheckout?.orderId && result.orderId !== whatsAppCheckout.orderId)
        throw new Error(
          "The existing payment could not be verified. Return to your WhatsApp conversation for help.",
        );
      const url = safeMealDeckCheckoutRedirect(result.checkoutUrl);
      if (!url) throw new Error("The payment link could not be verified.");
      try {
        sessionStorage.setItem(checkoutModeKey, checkoutMode);
        if (whatsAppCheckout) {
          rememberWhatsAppPaymentAttempt(sessionStorage, whatsAppCheckout.handoffId, {
            ...selected,
            checkoutMode,
            orderId: result.orderId,
          });
        } else {
          sessionStorage.setItem(
            ATTEMPT_KEY,
            JSON.stringify({
              ...selected,
              orderId: result.orderId,
              basket: encodeLaunchPicks(picks),
              preserveSavedBasket: !!groupCheckout,
            }),
          );
        }
      } catch {
        /* Server still enforces idempotency. */
      }
      window.location.assign(url);
    } catch (error) {
      if (alive.current && requestId === checkoutRequestId.current) {
        setIssue(error instanceof Error ? error.message : "We couldn't open secure payment.");
        setBusy(false);
        setPaymentPending(false);
      }
    }
  }

  async function createPaymentRoom(quoteId: string) {
    if (!browserBasketStillValid()) return;
    if (
      busy ||
      !canCheckout ||
      !groupCheckout ||
      paymentChoice === "host" ||
      !sharedReady ||
      !reviewConfirmed
    )
      return;
    const key = [quoteId, paymentChoice, bagCount, customerIdentity].join(":");
    if (roomAttempt.current?.key !== key)
      roomAttempt.current = { key, attemptId: crypto.randomUUID() };
    const requestId = ++checkoutRequestId.current;
    setBusy(true);
    setIssue(null);
    try {
      const result = await requestSharedPayment(
        checkoutMode,
        {
          action: "create",
          quoteId,
          attemptId: roomAttempt.current.attemptId,
          bagCount,
          splitMode: paymentChoice,
          reviewConfirmed: true,
        },
        getMealDeckCustomerAccessToken,
      );
      if (!alive.current || requestId !== checkoutRequestId.current) return;
      if (result.room.viewer.role !== "organiser" || result.room.splitMode !== paymentChoice)
        throw new Error(
          "The shared payment setup did not match your review. Please refresh and try again.",
        );
      rememberSharedPaymentRoom(result.room.roomId);
      try {
        sessionStorage.setItem(CHECKOUT_MODE_KEY, checkoutMode);
      } catch {
        /* The room link remains usable. */
      }
      window.location.assign(sharedPaymentRoomPath(result.room.roomId));
    } catch (error) {
      if (alive.current && requestId === checkoutRequestId.current) {
        setIssue(error instanceof Error ? error.message : "The payment room could not be opened.");
        setBusy(false);
      }
    }
  }

  const recoveringCounter = !orderId && !!(counterPending || counterError);
  useEffect(() => {
    if (recoveringCounter) goToCheckoutSection("recovery");
  }, [recoveringCounter]);

  const showGuide = !orderId && !whatsAppCheckout && !groupExpected && !groupCheckout &&
    !counterPending && !counterError && !basketIssue && !busy && basketLoaded && picks.length > 0 &&
    statusCurrent && orderingAvailable && publicMenu.ready;

  return (
    <div className="md-checkout-shell">
      <SiteHeader />
      <main className="md-checkout" id="main-content">
        {!recoveringCounter && <Link to="/menus" className="md-checkout-back">
          <ArrowLeft size={18} />
          Back to menus
        </Link>}
        <header className="md-checkout-heading">
          <div>
            <p className="md-checkout-eyebrow">ONE ORDER. EVERY CRAVING.</p>
            <h1 ref={checkoutHeading} tabIndex={whatsAppDraft ? -1 : undefined}>
              {orderId
                ? "Your MealDeck order"
                : recoveringCounter ? "Payment check"
                : whatsAppDraft
                  ? "Your WhatsApp checkout."
                  : "Let's make it yours."}
            </h1>
            <p>
              {orderId
                ? receipt?.fulfilment === "delivery"
                  ? "Your food is prepared and delivered by the MealDeck team."
                  : "One kitchen. All your favourites. One collection."
                : recoveringCounter ? "Keep this tab open while you check your order."
                : whatsAppDraft
                  ? "Confirm your checkout details, review the total and pay securely."
                  : hold ? deliveryHoldNotice : "Choose delivery, collection or kerbside and pay securely without registering."}
            </p>
          </div>
          <MealDeckLogo className="md-checkout-logo" />
        </header>
        {whatsAppCheckout?.paused && (
          <section className="md-checkout-notice" role="status">
            <h2>Staff need to review this order</h2>
            <p>
              Payment already in progress is not cancelled. Return to your MealDeck WhatsApp
              conversation for help. You can still check an existing order here.
            </p>
            <Link to="/luton">Luton kitchen & contact</Link>
            {" · "}
            <a href="/whatsapp/checkout">Check review status</a>
          </section>
        )}
        {!orderId && whatsAppDraft && (
          <section className="md-checkout-notice" aria-label="WhatsApp order review">
            <h2>Your confirmed WhatsApp choices</h2>
            <p>
              Your food, collection details and packing are saved for this checkout. Your website
              basket and group order stay separate.
            </p>
            <p>
              To change these choices, return to your MealDeck conversation in WhatsApp and ask for
              a new checkout link.
            </p>
            <a href="/whatsapp/checkout">Review the WhatsApp order</a>
          </section>
        )}
        {!orderId && whatsAppPaymentAttempt && (
          <section className="md-checkout-notice" aria-label="Payment recovery">
            <h2>Continue your existing payment</h2>
            <p>
              Payment has already been started for this order. Confirm your checkout details below,
              then return to the same secure payment.
            </p>
            <button
              type="button"
              className="md-checkout-primary"
              disabled={busy || !canCheckout}
              onClick={() => {
                void pay(whatsAppPaymentAttempt.quoteId);
              }}
            >
              {paymentPending ? "Opening secure payment…" : "Resume secure payment"}
            </button>
          </section>
        )}
        {recoveringCounter && (
          <section id="checkout-recovery" tabIndex={-1} className="md-checkout-notice" aria-label="Counter payment recovery">
            <h2>Check your original payment</h2>
            <p>Do not pay at the till or start a new order while this payment is unresolved.</p>
            {busy && <p role="status">{paymentPending ? "Opening secure payment…" : "Checking your payment…"}</p>}
            {!busy && (counterError || issue) && <p role="alert">{counterError || issue}</p>}
            {counterPending && <>
              <button type="button" className="md-checkout-primary" disabled={busy}
                onClick={()=>void recoverCounter(false)}>Check original order</button>
              <button type="button" className="md-checkout-refresh" disabled={busy}
                onClick={()=>void recoverCounter(true)}>Resume same payment</button>
            </>}
          </section>
        )}
        {!orderId && basketIssue && !counterPending && (
          <section className="md-checkout-notice md-checkout-error" role="alert">
            <h2>{groupExpected ? "Review the complete group again" : "Review your basket"}</h2>
            <p>{basketIssue}</p>
            {groupExpected && <Link to="/group-order">Return to your group draft</Link>}
          </section>
        )}
        {!orderId && groupCheckout && (
          <section className="md-checkout-notice" aria-label="Group order review">
            <h2>One group order. Choose how to pay.</h2>
            <p>
              Each person’s choices start in a separate numbered bag. Your personal menu basket is
              still saved. Review one payment or the available shared payment options below.
            </p>
            <p>
              {groupCheckout.bags.map((bag) => "Bag " + bag.number + ": " + bag.label).join(" · ")}
            </p>
            <p>
              Names are a reminder on this device; the kitchen receives bag numbers. If you change
              the packing below, check the new bag contents before paying.
            </p>
            <Link to="/group-order">Back to your group draft</Link>
          </section>
        )}
        <KitchenAvailabilityNotice
          status={status}
          current={statusCurrent}
          available={orderingAvailable}
        />
        {status?.prelaunchVerification && (
          <p className="md-checkout-notice" role="status">
            <strong>Private live order check.</strong> This checkout takes a real card payment. The
            kitchen receives the order only after Stripe confirms payment.
          </p>
        )}
        {orderId && (guestSession || checkoutMode === "guest") && (
          <div className="md-checkout-notice md-checkout-identity-note">
            <span>
              {checkoutMode === "guest"
                ? !status
                  ? "Checking this browser's guest session."
                  : guestSession
                    ? "Viewing your private guest order."
                    : "No guest session is available in this browser."
                : "Ordered as a guest on this browser?"}
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() => chooseCheckoutMode(checkoutMode === "guest" ? "member" : "guest")}
            >
              {checkoutMode === "guest" ? "Use member account" : "View guest order"}
            </button>
          </div>
        )}
        {orderId && !canViewReceipt ? (
          <section className="md-checkout-card">
            <h2>
              {!status
                ? "Checking private order access"
                : checkoutMode === "guest"
                  ? "Use the browser you ordered from"
                  : "Sign in to see your order"}
            </h2>
            <p>
              {checkoutMode === "guest"
                ? "Guest orders are private to the browser used at checkout. If its guest session has expired or cookies were cleared, contact MealDeck with your order reference."
                : "Your order details are private. For a member order, sign in with the same verified email, then reopen this order link."}
            </p>
            {checkoutMode === "member" && accountIssue && <p role="status">{accountIssue}</p>}
            <Link
              to="/account"
              onClick={() => chooseCheckoutMode("member")}
              search={{ returnTo: accountReturnTo, signin: 1 }}
              className="md-checkout-primary"
            >
              Sign in securely
            </Link>
          </section>
        ) : orderId && canViewReceipt ? (
          <>
            {issue && (
              <div className="md-checkout-notice" role="status">
                {issue}
                <button
                  type="button"
                  onClick={() => {
                    void refreshReceipt();
                  }}
                >
                  <RefreshCw size={16} />
                  Refresh order
                </button>
              </div>
            )}
            {!receipt && (
              <section className="md-checkout-card">
                <Loader2 className="md-checkout-spin" />
                <h2>
                  {receiptRefreshed ? "Your order could not be loaded" : "Checking your order"}
                </h2>
                <p>We'll show confirmation once the payment has been verified.</p>
              </section>
            )}
            {receipt && (
              <div className="md-checkout-columns">
                <div>
                  <section className="md-checkout-card md-checkout-confirmation">
                    {receipt.verifiedPaid ? <CheckCircle2 size={36} /> : <Clock3 size={36} />}
                    <p className="md-checkout-eyebrow">
                      {receipt.verifiedPaid
                        ? "PAYMENT CONFIRMED"
                        : receipt.held
                          ? "ORDER NEEDS ATTENTION"
                          : expiredUnpaid
                            ? "PAYMENT NOT COMPLETED"
                            : "PAYMENT NOT YET CONFIRMED"}
                    </p>
                    <h2>
                      {receipt.verifiedPaid
                        ? "Thanks — you're on the deck."
                        : expiredUnpaid
                          ? EXPIRED_CHECKOUT_LABEL
                          : cancelled
                            ? "Your basket is waiting for you."
                            : "We're checking your payment."}
                    </h2>
                    {visibleCustomerConfirmationCode(receipt) && (
                      <div
                        className="md-checkout-confirmation-code"
                        role="group"
                        aria-label="Your confirmation code"
                      >
                        <span>Your confirmation code</span>
                        <strong>{visibleCustomerConfirmationCode(receipt)}</strong>
                        <small>
                          {customerConfirmationInstruction(receipt.fulfilment)} Keep this private
                          order page open or take a screenshot so you have the code on your phone.
                          This is the same code shown on our kitchen screen and receipt.
                        </small>
                      </div>
                    )}
                    {checkoutMode === "member" && receipt.verifiedPaid && !receipt.held && receipt.handoffCode && <CinemaEntry key={receipt.orderId} orderId={receipt.orderId} festive={!!receipt.paidAt && festiveDate(Date.parse(receipt.paidAt))} />}
                    {festive && receipt.verifiedPaid && !receipt.held && !receipt.completedAt && (
                      <p className="aa-check">While you wait for your food, <Partner>explore Amar Attire</Partner></p>
                    )}
                    {receipt.verifiedPaid && orderDisplayNumber(receipt.orderNumber, "") && (
                      <div className="md-checkout-order-code">
                        <span>Your order number</span>
                        <strong>{orderDisplayNumber(receipt.orderNumber, "")}</strong>
                        <small>Use this separate order number when speaking to our team.</small>
                      </div>
                    )}
                    {receipt.verifiedPaid && !receipt.completedAt && !receipt.scheduled && (
                      <p className="md-checkout-estimate">
                        <Clock3 size={18} />
                        {receipt.fulfilment === "delivery"
                          ? "Delivery within 60 minutes of payment (estimated)"
                          : "Approx. pickup " + clock(receipt.estimatedReadyAt)}
                        <small>
                          {receipt.fulfilment === "delivery"
                            ? "Follow delivery updates on your order confirmation page."
                            : `About ${receipt.collectionEstimateMinutes} minutes from payment. Follow the live ready status before collecting.`}
                        </small>
                      </p>
                    )}
                    {receipt.verifiedPaid && receipt.fulfilment === "curbside" && (
                      <p>
                        {KERBSIDE_PARKING_INSTRUCTION} For kerbside pickup, we’ll use your car
                        details and confirm your collection code at handoff.
                      </p>
                    )}
                    {!receipt.verifiedPaid && !receipt.held && !receipt.paymentSessionExpired && (
                      <>
                        <p>
                          If payment is still open, you can return to the same secure checkout. This
                          does not create another order.
                        </p>
                        <button
                          className="md-checkout-primary"
                          disabled={busy || !canCheckout}
                          type="button"
                          onClick={() => {
                            void pay(receipt.quoteId);
                          }}
                        >
                          {busy ? (
                            <Loader2 size={18} className="md-checkout-spin" />
                          ) : (
                            <CreditCard size={18} />
                          )}
                          {paymentPending ? "Opening secure payment…" : "Continue payment"}
                        </button>
                        {!canCheckout && (
                          <p className="md-checkout-notice">
                            Payment is currently unavailable. Your order details remain accessible
                            here.
                          </p>
                        )}
                      </>
                    )}
                    {expiredUnpaid && (
                      <div className="md-checkout-notice" role="status">
                        <p>
                          This secure payment session expired without a confirmed payment.
                          No unpaid order is released to the kitchen display.
                        </p>
                        <p>
                          {counterPending?.quoteId===receipt.quoteId ? "Contact the team to reconcile this counter payment before placing another order." : whatsAppCheckout
                            ? "Return to your MealDeck WhatsApp conversation for help with this order."
                            : "The original payment link cannot be reused. Start a fresh basket and review current prices before paying."}
                        </p>
                        {!whatsAppCheckout && counterPending?.quoteId!==receipt.quoteId && (
                          <Link to="/menus" className="md-checkout-primary">
                            <ShoppingBag size={18} aria-hidden="true" /> Start a new order
                          </Link>
                        )}
                        <p>
                          If your bank shows a charge, contact MealDeck with the order
                          reference below before attempting another payment.
                        </p>
                      </div>
                    )}
                    {receipt.held && (
                      <p>
                        Your order has a payment adjustment and needs a team review. Please contact
                        MealDeck with your order reference.
                      </p>
                    )}
                    <p className="md-checkout-reference">Reference: {receipt.orderId}</p>
                    {checkoutMode === "guest" && (
                      <div className="md-checkout-guest-receipt">
                        <h3>Your guest order</h3>
                        <p>
                          Keep this order link and use this browser to check its progress. Clearing
                          cookies or ending your guest session removes access.
                        </p>
                        <p>
                          This guest order earns no loyalty points. Registration is optional for
                          future member offers and does not move this order into an account.
                        </p>
                        <Link
                          to="/account"
                          search={{ returnTo: accountReturnTo, signin: 1 }}
                          className="md-checkout-refresh"
                          onClick={() => chooseCheckoutMode("member")}
                        >
                          Register for future orders
                        </Link>
                      </div>
                    )}
                  </section>
                  {receipt.verifiedPaid &&
                    !receipt.completedAt &&
                    !receipt.held &&
                    receipt.paymentStatus !== "refunded" && (
                      <OrderNotificationsCard
                        key={checkoutMode + ":" + receipt.orderId}
                        orderId={receipt.orderId}
                        mode={checkoutMode}
                      />
                    )}
                  {receipt.verifiedPaid && <ReceiptProgress receipt={receipt} />}
                  {receipt.verifiedPaid && receipt.fulfilment === "delivery" &&
                    !receipt.held && !receipt.completedAt && !receipt.deliveredAt &&
                    receipt.paymentStatus === "paid" && receipt.courierTracking?.startsWith("https://") && (
                      <a className="inline-flex min-h-12 items-center rounded-xl bg-black px-5 font-bold text-white"
                         target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
                         href={receipt.courierTracking}>Track your courier ↗</a>
                    )}
                  {receipt.verifiedPaid && !receipt.completedAt && !receipt.held &&
                    receipt.paymentStatus !== "refunded" &&
                    (receipt.fulfilment === "pickup" || receipt.fulfilment === "curbside") && (
                      <CustomerOrderComms
                        key={receipt.orderId + ":" + checkoutMode}
                        orderId={receipt.orderId}
                        fulfilment={receipt.fulfilment}
                        mode={checkoutMode}
                      />
                    )}
                  {canPlayWhileWaiting(receipt) && <WaitingGame key={receipt.orderId} />}
                </div>
                <aside className="md-checkout-card md-checkout-summary">
                  <h2>Your order</h2>
                  <p className="md-checkout-location">
                    <MapPin size={16} />
                    Luton ·{" "}
                    {receipt.fulfilment === "delivery"
                      ? "Free delivery"
                      : receipt.fulfilment === "curbside"
                        ? "Kerbside pickup"
                        : "Collection"}
                  </p>
                  {receipt.scheduled && <p className="font-bold">{receipt.scheduled.review?"Time needs kitchen confirmation":"Scheduled"} · {scheduledDateLabel(receipt.scheduled.due)} · {scheduledTimeLabel(receipt.scheduled.due)} UK time</p>}
                  <DetailedOrderLines lines={receipt.lines} packingPlan={receipt.packingPlan} />
                  {receipt.verifiedPaid && !receipt.held && !groupExpected && !groupCheckout && <button type="button" className="my-3 rounded-xl border p-3 font-semibold" onClick={()=>{
                    try {
                      const names=[...new Set(receipt.lines.filter(line=>!line.parentLineId).map(line=>line.name))];
                      sessionStorage.setItem("md-repeat", JSON.stringify({names,until:Date.now()+20*60_000}));
                      window.location.assign("/order");
                    } catch { window.alert("Your browser could not save the dish list. Please choose from the current menu."); }
                  }}>Order again · review dishes and choose options afresh</button>}
                  <CheckoutSpecialRequestsReview notes={receipt.notes ?? null} />
                  <CheckoutPriceSummary total={receipt} fulfilment={receipt.fulfilment} />
                </aside>
              </div>
            )}
          </>
        ) : recoveringCounter ? null : (
          <div className="md-checkout-columns">
            <div className="md-checkout-steps">
              {whatsAppDraft ? (
                <section className="md-checkout-card">
                  <h2>
                    <span className="md-checkout-step">1</span>
                    {whatsAppDraft.fulfilment === "curbside"
                      ? "Kerbside pickup"
                      : "Counter collection"}
                  </h2>
                  <p className="md-checkout-location">
                    <MapPin size={16} />
                    Luton kitchen · Confirmed in WhatsApp
                  </p>
                  {whatsAppDraft.vehicle && (
                    <>
                      <p>{KERBSIDE_PARKING_INSTRUCTION}</p>
                      <section
                        className="md-checkout-pickup-review"
                        aria-label="Confirmed car details"
                      >
                        <dl>
                          <div>
                            <dt>Car make</dt>
                            <dd>{whatsAppDraft.vehicle.make}</dd>
                          </div>
                          <div>
                            <dt>Colour</dt>
                            <dd>{whatsAppDraft.vehicle.colour}</dd>
                          </div>
                          <div>
                            <dt>Registration (last 4)</dt>
                            <dd>{whatsAppDraft.vehicle.registrationLast4}</dd>
                          </div>
                        </dl>
                      </section>
                    </>
                  )}
                </section>
              ) : (
                <section id="checkout-method" tabIndex={-1} className="md-checkout-card">
                  <h2>
                    <span className="md-checkout-step">1</span>How would you like your order?
                  </h2>
                  <p className="md-checkout-location">
                    <MapPin size={16} />
                    Luton kitchen
                  </p>
                  <div
                    className="md-checkout-methods"
                    role="group"
                    aria-label="Order fulfilment method"
                  >
                    <button
                      type="button"
                      disabled={busy || !orderingAvailable || !status?.fulfilments?.includes("pickup")}
                      aria-pressed={fulfilment === "pickup"}
                      onClick={() => chooseFulfilment("pickup")}
                    >
                      <ShoppingBag size={25} />
                      <strong>Collection</strong>
                      <span>Pick up at the counter</span>
                      {fulfilment === "pickup" && <Check size={17} />}
                    </button>
                    <button
                      type="button"
                      disabled={busy || !orderingAvailable || !status?.fulfilments?.includes("curbside")}
                      aria-pressed={fulfilment === "curbside"}
                      onClick={() => chooseFulfilment("curbside")}
                    >
                      <CarFront size={25} />
                      <strong>Kerbside</strong>
                      <span>Collect by your car</span>
                      {fulfilment === "curbside" && <Check size={17} />}
                    </button>
                  </div>
                  {!hold && orderingAvailable && status?.fulfilments?.includes("delivery") && (
                    <button
                      className="md-checkout-delivery"
                      type="button"
                      disabled={busy}
                      aria-pressed={fulfilment === "delivery"}
                      onClick={() => chooseFulfilment("delivery")}
                    >
                      <Truck size={19} />
                      <span>
                        Free delivery
                        <small>
                          Within 3 miles of LU4 8NU · £30 minimum after discounts · ASAP up to 60 minutes
                        </small>
                      </span>
                      {fulfilment === "delivery" && <Check size={17} />}
                    </button>
                  )}
                  {deliveryUnderMinimum && (
                    <p className="md-checkout-notice md-checkout-error" role="alert" aria-live="polite">
                      Your basket is below the <strong>{minimumFoodText} food minimum after discounts</strong>.
                      Add at least <strong>{formatLaunchMenuPrice(deliveryShortfall ?? 0)}</strong> in items
                      or choose collection or kerbside. Final discounted totals are checked before payment.
                    </p>
                  )}
                  {fulfilment && publicMenu.ready && !busy && !orderId && !quote && !receipt &&
                    !counterClaim && !counterPending && !whatsAppCheckout && !whatsAppPaymentAttempt && !groupExpected && !groupCheckout &&
                    !basketIssue && !separateBags && paymentChoice === "host" && (
                    <SmartBasket key={customerIdentity} checkout scheduledFor={timingValid ? requestedSlot : ""}
                      memberToken={registered && checkoutMode === "member" ? getMealDeckCustomerAccessToken : undefined}
                      picks={picks} catalogue={catalogue} total={displayTotal}
                      delivery={fulfilment === "delivery"} onAdd={(rows, configured) => {
                        if (!browserBasketStillValid()) return false;
                        try {
                          const live = decodeTimedLaunchBasket(localStorage.getItem(LAUNCH_PICKS_STORAGE_KEY));
                          if (encodeLaunchPicks(live.picks) !== encodeLaunchPicks(picks)) return false;
                          const next = configured ?? addSuggestions(catalogue, picks, rows);
                          if (next === picks) return false;
                          const timed = updateTimedLaunchBasket(live, next);
                          localStorage.setItem(LAUNCH_PICKS_STORAGE_KEY, encodeTimedLaunchBasket(timed));
                          prepareLaunchCheckout(next, timed, counterClaim ?? undefined);
                          setPicks(next);
                          setBagCount(1);
                          setBagQuantities(Object.fromEntries(next.map((pick,index) =>
                            ["line-" + (index + 1), [pick.quantity]])));
                          setReviewConfirmed(false);
                          setIssue(null);
                          attempt.current = null;
                          roomAttempt.current = null;
                          return true;
                        } catch { return false; }
                      }} />
                  )}
                  {fulfilment && !timingAvailable && orderingAvailable && (
                    <p role="status" className="md-checkout-muted">This order method is unavailable. Choose an available method to see times.</p>
                  )}
                  {timingAvailable && <div id="checkout-time" tabIndex={-1} className="md-checkout-timing" aria-label="When would you like your order?">
                    <h3>When would you like your order?</h3>
                    {(scheduling && times.length>0) || requestedSlot ? <label>Schedule for later · {status?.advanceOnly ? scheduledDateLabel(times[0]?.fulfilmentAt??"") : "Today"} · UK time
                      <select className="block min-h-11 w-full rounded-lg border p-2" value={requestedSlot} disabled={busy}
                        onChange={e=>{setRequestedSlot(e.target.value);setReviewConfirmed(false);setQuote(null);
                        try {sessionStorage.setItem("mealdeck-slot-v1",e.target.value)} catch { /* optional */ }}}>
                        <option value="" disabled={!!status?.advanceOnly}>{status?.advanceOnly?"Choose a pre-order time":"As soon as possible"}</option>
                        {requestedSlot&&!timingValid&&<option value={requestedSlot} disabled>Time unavailable · choose again</option>}
                        {times.map(t=><option key={t.fulfilmentAt} value={t.fulfilmentAt}>{scheduledTimeLabel(t.fulfilmentAt)}</option>)}
                      </select>
                      <small>We check capacity before payment. Complete payment at least {fulfilment==="delivery"?75:45} minutes before your time. Late payments require kitchen confirmation.</small>
                    </label> : <><div className="md-checkout-methods" role="group" aria-label="Order timing">
                      <button type="button" disabled={busy} aria-pressed="true">
                        <Clock3 size={21} />
                        <strong>As soon as possible</strong>
                        <span>Based on current kitchen availability</span>
                      </button>
                      <button type="button" disabled aria-describedby="mealdeck-schedule-not-ready">
                        <Clock3 size={21} />
                        <strong>Schedule for later</strong>
                        <span>No slots for this order</span>
                      </button>
                    </div>
                    <p className="md-checkout-muted" id="mealdeck-schedule-not-ready">
                      Same-day times depend on kitchen capacity and the order method. You cannot reserve a time for group or WhatsApp orders.
                    </p></>}
                  </div>}
                </section>
              )}
              {fulfilment && (
                <section id="checkout-details" tabIndex={-1} className="md-checkout-card">
                  <h2>
                    <span className="md-checkout-step">2</span>Your details
                  </h2>
                  {fulfilment === "delivery" && (
                    <p className="md-checkout-muted">
                      For delivery we need your name and WhatsApp number. No account registration is
                      required.
                    </p>
                  )}
                  {fulfilment === "curbside" && (
                    <p className="md-checkout-muted">
                      For kerbside pickup, we need your name, WhatsApp number, car make, colour and
                      last 4 registration characters.
                    </p>
                  )}
                  {!quote && festiveReminder}
                  {memberEntryVisible &&
                    (guestEligible || guestSession || checkoutMode === "guest") && (
                      <div
                        className="md-checkout-identity-options"
                        role="group"
                        aria-label="Checkout account choice"
                      >
                        <button
                          type="button"
                          disabled={busy || !!whatsAppBoundMode}
                          aria-pressed={checkoutMode === "member"}
                          onClick={() => chooseCheckoutMode("member")}
                        >
                          Member checkout
                        </button>
                        <button
                          type="button"
                          disabled={
                            busy || !!whatsAppBoundMode || (!guestEligible && !guestSession)
                          }
                          aria-pressed={checkoutMode === "guest"}
                          onClick={() => chooseCheckoutMode("guest")}
                        >
                          Continue without registering
                        </button>
                      </div>
                    )}
                  {checkoutMode === "guest" ? (
                    <div className="md-checkout-guest">
                      <p>
                        Enter your name and WhatsApp number. No email registration or verification
                        is needed. Guest orders earn no loyalty points. Member-only offers require
                        registration; marketing is always optional.
                      </p>
                      {whatsAppDraft && (
                        <>
                          <p className="md-checkout-muted">
                            Your name and WhatsApp number are prefilled from the chat. They do not
                            create an account or sign you up for marketing.
                          </p>
                          <label className="md-checkout-check">
                            <input
                              type="checkbox"
                              checked={whatsAppPrivacyAcknowledged}
                              disabled={busy}
                              onChange={(event) =>
                                setWhatsAppPrivacyAcknowledged(event.target.checked)
                              }
                            />
                            <span>
                              <strong>
                                I acknowledge the <Link to="/privacy">Privacy Notice</Link>
                              </strong>
                              <small>
                                MealDeck will use my contact details to process this order and
                                arrange collection.
                              </small>
                            </span>
                          </label>
                        </>
                      )}
                      {whatsAppGuestMismatch && (
                        <p className="md-checkout-notice" role="alert">
                          This browser has different guest contact details from your WhatsApp order.
                          To use the contact details from your chat, end the current guest session
                          first. This removes this browser’s access to earlier guest receipts.
                        </p>
                      )}
                      {!guestEligible && (
                        <p className="md-checkout-notice" role="status">
                          Guest checkout is available while the Luton kitchen is accepting orders.
                          Existing guest orders remain accessible in this browser.
                        </p>
                      )}
                      {guestSession ? (
                        <>
                          <div className="md-checkout-member">
                            <ShoppingBag size={25} />
                            <div>
                              <strong>{guestSession.name}</strong>
                              {guestSession.email && <span>{guestSession.email}</span>}
                              <span>WhatsApp: {guestSession.phone}</span>
                              <small>Guest contact details</small>
                            </div>
                          </div>
                          <p className="md-checkout-muted">
                            To use different contact details, end this guest session first. This
                            removes access to earlier guest receipts in this browser.
                          </p>
                          <button
                            type="button"
                            className="md-checkout-refresh"
                            disabled={busy}
                            onClick={() => {
                              void endGuestSession();
                            }}
                          >
                            End guest session
                          </button>
                        </>
                      ) : (
                        <form
                          className="md-checkout-guest-form"
                          onSubmit={(event) => {
                            event.preventDefault();
                            void saveGuestDetails();
                          }}
                        >
                          <fieldset disabled={busy || !guestEligible}>
                            <legend className="sr-only">Guest contact details</legend>
                            <label>
                              Your name
                              <input
                                required
                                autoComplete="name"
                                maxLength={120}
                                readOnly={!!whatsAppDraft}
                                value={guestDetails.name}
                                onChange={(event) =>
                                  setGuestDetails({ ...guestDetails, name: event.target.value })
                                }
                              />
                            </label>
                            <label>
                              WhatsApp number
                              <input
                                required
                                type="tel"
                                autoComplete="tel"
                                maxLength={40}
                                readOnly={!!whatsAppDraft}
                                placeholder="e.g. 07700 900123"
                                value={guestDetails.phone}
                                onChange={(event) =>
                                  setGuestDetails({ ...guestDetails, phone: event.target.value })
                                }
                              />
                            </label>
                            <p className="md-checkout-muted">
                              We use these details to process your order and contact you about
                              collection. Continuing acknowledges our{" "}
                              <Link to="/privacy">Privacy Notice</Link>. This does not sign you up
                              for marketing.
                            </p>
                            <button
                              type="submit"
                              className="md-checkout-primary"
                              disabled={!!whatsAppDraft && !whatsAppPrivacyAcknowledged}
                            >
                              {busy ? (
                                <Loader2 size={18} className="md-checkout-spin" />
                              ) : (
                                <Check size={18} />
                              )}
                              Save guest details
                            </button>
                          </fieldset>
                        </form>
                      )}
                      {guestIssue && (
                        <p className="md-checkout-notice" role="alert">
                          {guestIssue}
                        </p>
                      )}
                    </div>
                  ) : registered && account?.status === "signed_in" ? (
                    <div className="md-checkout-member">
                      <MailCheck size={25} />
                      <div>
                        <strong>{account.profile.name}</strong>
                        <span>{account.profile.email}</span>
                        <span>
                          {fulfilment === "curbside" ? "WhatsApp: " : ""}
                          {account.profile.phone}
                        </span>
                        <small>Email verified</small>
                      </div>
                      <Link to="/account" search={{ returnTo: accountReturnTo, signin: 1 }}>
                        Edit
                      </Link>
                    </div>
                  ) : (
                    <>
                      <p>
                        {entryPolicy?.emailRegistrationDeferred !== false
                          ? "For quick checkout, choose Continue as guest and enter your name and WhatsApp number. Existing members can still sign in."
                          : "Register with your name, email and mobile number. We’ll verify your email before member checkout."}
                      </p>
                      <div className="md-checkout-benefit">
                        <ShieldCheck size={21} />
                        <p>
                          Guest checkout remains available when offered by the kitchen. Register for
                          member benefits when registration is available; marketing is optional.
                        </p>
                      </div>
                      {accountIssue && (
                        <p className="md-checkout-muted" role="status">
                          {accountIssue}
                        </p>
                      )}
                      <Link
                        to="/account"
                        search={{ returnTo: accountReturnTo, ...(festive ? {} : { signin: 1 as const }) }}
                        className="md-checkout-primary"
                      >
                        {entryPolicy?.emailRegistrationDeferred !== false
                          ? "Existing member sign-in"
                          : account?.status === "signed_in"
                            ? "Finish registration"
                            : "Register or sign in"}
                      </Link>
                    </>
                  )}
                  <p className="md-checkout-muted">
                    {fulfilment === "delivery"
                      ? "Your delivery address is collected in the next step."
                      : "No address is needed for collection or kerbside pickup."}
                  </p>
                </section>
              )}
              {fulfilment === "delivery" && canViewReceipt && !whatsAppDraft && (
                <section id="checkout-destination" tabIndex={-1} className="md-checkout-card" aria-label="Delivery address">
                  <h2>
                    <span className="md-checkout-step">3</span>Delivery address
                  </h2>
                  <p className="md-checkout-muted">
                    FREE own-driver delivery within 3 miles of LU4 8NU for eligible food orders of
                    £30 or more after discounts. For ASAP orders, estimated delivery is up to 60 minutes from
                    verified payment, subject to kitchen and driver availability.
                  </p>
                  <div className="md-checkout-vehicle">
                    <label>
                      Postcode
                      <input
                        required
                        autoComplete="postal-code"
                        maxLength={20}
                        disabled={busy}
                        value={deliveryAddress.postcode}
                        placeholder="e.g. LU4 8NU"
                        onChange={(event) => changeDeliveryAddress("postcode", event.target.value)}
                      />
                    </label>
                    <button
                      type="button"
                      className="md-checkout-refresh"
                      disabled={busy || checkingDeliveryArea}
                      onClick={() => {
                        void checkDeliveryArea();
                      }}
                    >
                      {checkingDeliveryArea ? "Checking postcode…" : "Check delivery postcode"}
                    </button>
                    {deliveryArea?.eligible && (
                      <p role="status">
                        Your postcode is in our delivery area. Please enter your full address.
                      </p>
                    )}
                    {deliveryAreaIssue && (
                      <p role="alert" className="md-checkout-notice md-checkout-error">
                        {deliveryAreaIssue}{" "}
                        {deliveryArea?.eligible === false && deliveryArea.distanceMetres === null && (
                          <a href="https://www.royalmail.com/find-a-postcode" target="_blank" rel="noopener noreferrer">
                            Find your current postcode
                          </a>
                        )}{" "}
                        <button type="button" onClick={() => chooseFulfilment("pickup")}>
                          Switch to collection
                        </button>
                      </p>
                    )}
                    {deliveryArea?.eligible === true && deliveryArea.postcode === normaliseUkPostcode(deliveryAddress.postcode) && <>
                    <label>
                      Door / house number
                      <input
                        required
                        autoComplete="address-line1"
                        maxLength={40}
                        disabled={busy}
                        value={deliveryAddress.doorNumber}
                        placeholder="e.g. 14"
                        onChange={(event) =>
                          changeDeliveryAddress("doorNumber", event.target.value)
                        }
                      />
                    </label>
                    <label>
                      Road name
                      <input
                        required
                        maxLength={120}
                        disabled={busy}
                        value={deliveryAddress.roadName}
                        placeholder="e.g. High Street"
                        onChange={(event) => changeDeliveryAddress("roadName", event.target.value)}
                      />
                    </label>
                    <label>
                      Flat / building (optional)
                      <input
                        autoComplete="address-line2"
                        maxLength={120}
                        disabled={busy}
                        value={deliveryAddress.addressLine2}
                        placeholder="e.g. Flat 3"
                        onChange={(event) =>
                          changeDeliveryAddress("addressLine2", event.target.value)
                        }
                      />
                    </label>
                    </>}
                  </div>
                  <p className="md-checkout-muted">
                    Delivery food minimum: {minimumFoodText} after discounts. Delivery is free
                    (£0) when available. Collection and kerbside have no delivery minimum.
                  </p>
                </section>
              )}
              {fulfilment === "curbside" && canViewReceipt && !whatsAppDraft && (
                <section id="checkout-destination" tabIndex={-1} className="md-checkout-card">
                  <h2>
                    <span className="md-checkout-step">3</span>Your car details
                  </h2>
                  <p className="md-checkout-muted">{KERBSIDE_PARKING_INSTRUCTION}</p>
                  <p className="md-checkout-muted">All three car details are required.</p>
                  <div className="md-checkout-vehicle">
                    <label>
                      Car make
                      <input
                        required
                        disabled={busy}
                        value={vehicle.make}
                        minLength={2}
                        maxLength={60}
                        autoComplete="off"
                        placeholder="e.g. Volkswagen"
                        onChange={(event) => {
                          setVehicle({ ...vehicle, make: event.target.value });
                          setQuote(null);
                          setReviewConfirmed(false);
                        }}
                      />
                    </label>
                    <label>
                      Colour
                      <input
                        required
                        disabled={busy}
                        value={vehicle.colour}
                        minLength={2}
                        maxLength={40}
                        autoComplete="off"
                        placeholder="e.g. Blue"
                        onChange={(event) => {
                          setVehicle({ ...vehicle, colour: event.target.value });
                          setQuote(null);
                          setReviewConfirmed(false);
                        }}
                      />
                    </label>
                    <label>
                      Last 4 registration characters
                      <input
                        required
                        disabled={busy}
                        value={vehicle.registrationLast4}
                        minLength={4}
                        maxLength={4}
                        pattern="[A-Za-z0-9]{4}"
                        autoCapitalize="characters"
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="e.g. 4ABC"
                        onChange={(event) => {
                          setVehicle({
                            ...vehicle,
                            registrationLast4: event.target.value
                              .toUpperCase()
                              .replace(/[^A-Z0-9]/g, ""),
                          });
                          setQuote(null);
                          setReviewConfirmed(false);
                        }}
                      />
                      <small>Letters and numbers only. We don't need your full registration.</small>
                    </label>
                  </div>
                </section>
              )}
              {canViewReceipt && whatsAppDraft && (
                <section className="md-checkout-card">
                  <h2>
                    <span className="md-checkout-step">3</span>Packing & final check
                  </h2>
                  <p>
                    {whatsAppDraft.packingPlan.separateBags
                      ? "Your order is assigned to " +
                        whatsAppDraft.packingPlan.bagCount +
                        " numbered bags."
                      : "Your order will be packed together."}{" "}
                    {whatsAppDraft.packingPlan.cutleryRequested
                      ? "Cutlery is requested."
                      : "Cutlery is not requested."}
                  </p>
                  <CheckoutSpecialRequestsReview notes={whatsAppDraft.notes || null} />
                  <p>
                    Review every item, choice and bag in the kitchen’s final total before confirming
                    payment.
                  </p>
                </section>
              )}
              {canViewReceipt && methodDetailsReady && picks.length > 0 && !whatsAppDraft && (
                <section id="checkout-packing" tabIndex={-1} className="md-checkout-card md-checkout-packing">
                  <h2>
                    <span className="md-checkout-step">
                      {fulfilment === "curbside" || fulfilment === "delivery" ? "4" : "3"}
                    </span>
                    Packing & final check
                  </h2>
                  <label className="md-checkout-check">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={cutleryRequested}
                      onChange={(event) => {
                        setCutleryRequested(event.target.checked);
                        setQuote(null);
                        setReviewConfirmed(false);
                      }}
                    />
                    <span>
                      <strong>Include cutlery, please</strong>
                      <small>Optional. There is no extra charge.</small>
                    </span>
                  </label>
                  <fieldset disabled={busy}>
                    <legend>How should we pack your order?</legend>
                    <label className="md-checkout-check">
                      <input
                        type="radio"
                        name="packing"
                        checked={!separateBags}
                        onChange={() => {
                          setSeparateBags(false);
                          setQuote(null);
                          setReviewConfirmed(false);
                        }}
                      />
                      <span>Pack together</span>
                    </label>
                    <label className="md-checkout-check">
                      <input
                        type="radio"
                        name="packing"
                        checked={separateBags}
                        onChange={() => {
                          setSeparateBags(true);
                          updateBagCount(
                            Math.min(
                              2,
                              picks.reduce((sum, pick) => sum + pick.quantity, 0),
                            ),
                          );
                        }}
                      />
                      <span>
                        Separate numbered bags
                        <small>Keep each person's meal together as Bag 1, Bag 2 and so on.</small>
                      </span>
                    </label>
                  </fieldset>
                  {separateBags && (
                    <div className="md-checkout-bag-editor">
                      <label className="md-checkout-bag-count">
                        Number of bags
                        <select
                          disabled={busy}
                          value={bagCount}
                          onChange={(event) => updateBagCount(Number(event.target.value))}
                        >
                          {Array.from(
                            {
                              length: Math.min(
                                10,
                                picks.reduce((sum, pick) => sum + pick.quantity, 0),
                              ),
                            },
                            (_, index) => (
                              <option key={index} value={index + 1}>
                                {index + 1}
                              </option>
                            ),
                          )}
                        </select>
                      </label>
                      <p className="md-checkout-muted">
                        Set the quantity of each item in each bag. Meal upgrades and linked extras
                        stay with their main.
                      </p>
                      {picks.map((pick, index) => {
                        const lineId = "line-" + (index + 1);
                        const quantities = bagQuantities[lineId] ?? [pick.quantity];
                        const assigned = quantities.reduce((sum, quantity) => sum + quantity, 0);
                        const found = findLaunchMenuItem(pick.brandId, pick.itemId, catalogue);
                        return (
                          <fieldset className="md-checkout-bag-item" key={pick.key} disabled={busy}>
                            <legend>
                              {pick.quantity} × {found?.item.name ?? "Saved item unavailable"}
                            </legend>
                            <p className="md-checkout-muted">
                              {found
                                ? launchSelectionLabels(
                                    found.brand,
                                    found.item,
                                    pick.selections,
                                    pick.crossSelections,
                                  ).join(" · ")
                                : ""}
                            </p>
                            <div className="md-checkout-bag-quantities">
                              {Array.from({ length: bagCount }, (_, bag) => (
                                <label key={bag}>
                                  Bag {bag + 1}
                                  <input
                                    type="number"
                                    inputMode="numeric"
                                    min={0}
                                    max={pick.quantity}
                                    value={quantities[bag] ?? 0}
                                    onChange={(event) => {
                                      const quantity = Math.max(
                                        0,
                                        Math.min(
                                          pick.quantity,
                                          Number.parseInt(event.target.value, 10) || 0,
                                        ),
                                      );
                                      setBagQuantities((current) => ({
                                        ...current,
                                        [lineId]: Array.from({ length: bagCount }, (_, offset) =>
                                          offset === bag
                                            ? quantity
                                            : (current[lineId]?.[offset] ?? 0),
                                        ),
                                      }));
                                      setQuote(null);
                                      setReviewConfirmed(false);
                                    }}
                                    aria-label={found?.item.name + ", quantity in Bag " + (bag + 1)}
                                  />
                                </label>
                              ))}
                            </div>
                            <p
                              className={
                                assigned === pick.quantity
                                  ? "md-checkout-muted"
                                  : "md-checkout-allocation-error"
                              }
                            >
                              {assigned} of {pick.quantity} assigned
                              {assigned !== pick.quantity ? " — check your quantities" : ""}
                            </p>
                          </fieldset>
                        );
                      })}
                    </div>
                  )}
                  <CheckoutSpecialRequests
                    value={specialRequests}
                    disabled={busy}
                    onChange={updateSpecialRequests}
                  />
                  <p className="md-checkout-review-prompt">
                    Please check your order before confirming and paying.
                  </p>
                  <p className="md-checkout-muted">
                    Check every item, quantity, flavour, extra and bag. We'll show the current
                    kitchen total before payment.
                  </p>
                </section>
              )}
            </div>
            <aside id="checkout-basket" tabIndex={-1} className="md-checkout-card md-checkout-summary">
              <h2>Your basket</h2>
              {showGuide && methodDetailsReady && canViewReceipt && (
                <button type="button" className="md-checkout-edit-packing"
                  onClick={() => goToCheckoutSection("packing")}>
                  Edit packing, cutlery &amp; notes
                </button>
              )}
              {!basketLoaded ? (
                <p>Loading your basket…</p>
              ) : picks.length === 0 ? (
                <div className="md-checkout-empty">
                  <ShoppingBag size={34} />
                  <p>Your basket is empty.</p>
                  <Link to="/menus" className="md-checkout-primary">
                    Explore the menus
                  </Link>
                </div>
              ) : (
                <>
                  {quote ? (
                    <>
                      <p className="md-checkout-verified-total">
                        <ShieldCheck size={17} />
                        Current kitchen prices confirmed
                      </p>
                      <DetailedOrderLines lines={quote.lines} packingPlan={quote.packingPlan} />
                      <CheckoutSpecialRequestsReview notes={quote.notes ?? null} />
                      {fulfilment === "delivery" && deliveryArea?.eligible && (
                        <section
                          className="md-checkout-pickup-review"
                          aria-label="Delivery details"
                        >
                          <h3>Free delivery</h3>
                          <p>
                            {[
                              deliveryAddress.doorNumber,
                              deliveryAddress.roadName,
                              deliveryAddress.addressLine2,
                              deliveryAddress.postcode,
                            ]
                              .filter(Boolean)
                              .join(", ")}
                          </p>
                          <p>{requestedSlot ? "Scheduled delivery · " + scheduledTimeLabel(requestedSlot) + " UK time" : "Estimated within 60 minutes after payment"}</p>
                        </section>
                      )}
                      {fulfilment === "curbside" && pickupContact && (
                        <section
                          className="md-checkout-pickup-review"
                          aria-label="Kerbside pickup details"
                        >
                          <h3>Kerbside pickup details</h3>
                          <dl>
                            <div>
                              <dt>Name</dt>
                              <dd>{pickupContact.name}</dd>
                            </div>
                            <div>
                              <dt>WhatsApp number</dt>
                              <dd>{pickupContact.phone}</dd>
                            </div>
                            <div>
                              <dt>Car make</dt>
                              <dd>{vehicle.make.trim()}</dd>
                            </div>
                            <div>
                              <dt>Colour</dt>
                              <dd>{vehicle.colour.trim()}</dd>
                            </div>
                            <div>
                              <dt>Registration (last 4)</dt>
                              <dd>{vehicle.registrationLast4}</dd>
                            </div>
                          </dl>
                        </section>
                      )}
                    </>
                  ) : (
                    <ul>
                      {picks.map((pick, index) => {
                        const found = findLaunchMenuItem(pick.brandId, pick.itemId, catalogue);
                        return (
                          <li key={pick.key}>
                            <div>
                              <strong>
                                    {pick.quantity} × {found?.item.name ?? "Saved item unavailable"}
                              </strong>
                              <small>
                                {found?.brand.name}
                                {found
                                  ? " · " +
                                    [
                                      ...launchSelectionLabels(
                                        found.brand,
                                        found.item,
                                        pick.selections,
                                        pick.crossSelections,
                                      ),
                                      ...launchCrossSelectionSummaries(
                                        found.brand,
                                        found.item,
                                        pick.selections,
                                        pick.crossSelections,
                                        catalogue,
                                      ).map((choice) => choice.label),
                                    ].join(" · ")
                                  : ""}
                              </small>
                              {!found && (
                                whatsAppDraft ? <small>Return to WhatsApp to change this unavailable item.</small> :
                                  <Link to="/menus" className="md-checkout-edit">Remove or replace this item in your basket</Link>
                              )}
                              {isMealDeckMilkcakePromotion(found?.item.promotion) && (
                                <small>
                                  <MilkcakeOfferTerms explained />
                                </small>
                              )}
                            </div>
                            <span>
                              {formatLaunchPromotionalPrice(
                                basketPrice.lines[index]!.displayedItemsSubtotalPence,
                                basketPrice.lines[index]!.promotionQuantity
                                  ? found?.item.promotion
                                  : undefined,
                              )}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  {whatsAppDraft ? (
                    <p className="md-checkout-muted">
                      To change this order, return to the MealDeck conversation in WhatsApp.
                    </p>
                  ) : (
                    <Link to="/menus" className="md-checkout-edit">
                      Edit basket
                    </Link>
                  )}
                  {groupCheckout && fulfilment !== "delivery" && (
                    <GroupPaymentChoice
                      value={paymentChoice}
                      onChange={(next) => {
                        setPaymentChoice(next);
                        setQuote(null);
                        setReviewConfirmed(false);
                        attempt.current = null;
                        roomAttempt.current = null;
                      }}
                      available={sharedAvailable}
                      loading={sharedLoading}
                      message={
                        sharedCapabilities?.available &&
                        checkoutMode === "guest" &&
                        !sharedCapabilities.guestEligible
                          ? "Shared guest payment is unavailable right now. Choose member checkout to check member options."
                          : (sharedCapabilities?.message ?? "")
                      }
                      bagCount={separateBags ? bagCount : 0}
                      disabled={busy}
                      onRefresh={() => setSharedRefresh((value) => value + 1)}
                    />
                  )}
                  {quote ? (
                    <CheckoutPriceSummary total={quote} fulfilment={fulfilment} />
                  ) : (
                    <dl className="md-checkout-totals">
                      <div className="md-checkout-total">
                        <dt>Menu subtotal</dt>
                        <dd>{formatLaunchMenuPrice(displayTotal)}</dd>
                      </div>
                    </dl>
                  )}
                  {quote?.discountPence ? (
                    <p className="md-checkout-offer">
                      {quote.staffVoucherApplied === true ? "Your single-use staff voucher gives 50% off the eligible order subtotal. The code is consumed when your payment attempt is created." : hasMilkcakeOffer
                        ? "One milkcake is 99p with the discount included. Additional milkcakes are £3.99 each before the usual 30% discount, applied above with the other eligible items and extras."
                        : "Your order discount is included above."}{" "}
                      {fulfilment === "delivery"
                        ? "Free delivery when £30+ after discount within the eligible 3-mile area."
                        : "No minimum order."}
                    </p>
                  ) : !quote && status?.openingOffer.status === "active" ? (
                    <p className="md-checkout-offer">
                      {hasMilkcakeOffer
                        ? "One milkcake per order is 99p with the discount included. Additional milkcakes are £3.99 each before the usual 30% discount, confirmed with your final total."
                        : "Your 30% opening discount will be applied to the verified checkout total."}
                    </p>
                  ) : null}
                  {registered && checkoutMode === "member" && statusCurrent && status?.staffVoucherEligible === true &&
                    !groupCheckout && !whatsAppCheckout && paymentChoice === "host" && !orderId && quote && (
                    <section className="md-staff-voucher" aria-label="Staff voucher">
                      {quote.staffVoucherApplied === true ? (
                        <div className="md-staff-voucher__applied"><CheckCircle2 size={18} aria-hidden="true" /><span><strong>Staff voucher applied</strong><small>50% off. Confirm the revised total before payment.</small></span>
                          <button type="button" disabled={busy} onClick={() => { setQuote(null); setReviewConfirmed(false); attempt.current = null; void reviewTotal(); }}>Remove</button></div>
                      ) : <>
                        <button type="button" className="md-staff-voucher__toggle" aria-expanded={showStaffVoucher} disabled={busy} onClick={() => { setShowStaffVoucher(value => !value); setStaffVoucherCode(""); }}><ShieldCheck size={17} aria-hidden="true" /> Have a staff voucher?</button>
                        {showStaffVoucher && <div className="md-staff-voucher__form">
                          <label>Single-use staff code<input type="password" autoComplete="off" spellCheck={false} autoCapitalize="characters" maxLength={40} value={staffVoucherCode} disabled={busy} onChange={event => setStaffVoucherCode(event.target.value)} placeholder="MD-…" /></label>
                          <button type="button" className="md-checkout-primary" disabled={busy || !staffVoucherCode.trim()} onClick={() => void reviewTotal(staffVoucherCode)}>Apply 50% voucher</button>
                          <small>Assigned staff account only. Cannot be combined with another offer. One payment attempt per code. If rejected, your previous total stays unchanged; enter another code or review that total again before paying.</small>
                        </div>}
                      </>}
                    </section>
                  )}
                  <CheckoutActionFeedback issue={issue} paymentPending={paymentPending} />
                  {canCheckout &&
                    fulfilment &&
                    (quote ? (
                      <>
                        <p className="md-checkout-muted">
                          <Clock3 size={16} />
                          {requestedSlot ? "Scheduled for " + scheduledDateLabel(requestedSlot) + " at " + scheduledTimeLabel(requestedSlot) + " (UK time)" : <>
                          {fulfilment === "delivery"
                            ? "Delivery within 60 minutes"
                            : `Approx. ${quote.collectionEstimateMinutes} minutes`}{" "}
                          after{" "}
                          {paymentChoice === "host"
                            ? "payment"
                            : "all required payments are confirmed"}. </>}
                        </p>
                        {festiveReminder}
                        <label className="md-checkout-check md-checkout-review-ack">
                          <input
                            type="checkbox"
                            disabled={busy}
                            checked={reviewConfirmed}
                            onChange={(event) => setReviewConfirmed(event.target.checked)}
                          />
                          <span>
                            <strong>I've checked my order</strong>
                            <small>
                              Items, quantities, flavours, extras, numbered bags, cutlery and
                              special requests are correct.
                              {fulfilment === "curbside" &&
                                " My name, WhatsApp number and car details are also correct."}
                              {fulfilment === "delivery" &&
                                " My name, phone number and full delivery address are also correct."}
                            </small>
                          </span>
                        </label>
                        <button
                          type="button"
                          className="md-checkout-primary"
                          disabled={
                            busy || !!counterPending || !!counterError || !timingValid || !reviewConfirmed || (paymentChoice !== "host" && !sharedReady)
                          }
                          onClick={() => {
                            if (reviewConfirmed) {
                              if (paymentChoice === "host") void pay(quote.quoteId);
                              else void createPaymentRoom(quote.quoteId);
                            }
                          }}
                        >
                          {busy ? (
                            <Loader2 size={18} className="md-checkout-spin" />
                          ) : (
                            <CreditCard size={18} />
                          )}
                          {paymentPending
                            ? "Opening secure payment…"
                            : paymentChoice === "host"
                              ? "Confirm & pay " + formatLaunchMenuPrice(quote.totalPence)
                              : "Confirm & open payment room"}
                        </button>
                        <button
                          type="button"
                          className="md-checkout-refresh"
                          disabled={busy || !!counterPending || !!counterError || !!whatsAppPaymentAttempt}
                          onClick={() => {
                            void reviewTotal();
                          }}
                        >
                          Refresh total
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="md-checkout-primary"
                        disabled={
                          busy ||
                          !!counterPending || !!counterError ||
                          !!whatsAppPaymentAttempt ||
                          !publicMenu.ready ||
                          displayTotal === null
                        }
                        onClick={() => {
                          void reviewTotal();
                        }}
                      >
                        {busy ? (
                          <Loader2 size={18} className="md-checkout-spin" />
                        ) : (
                          <PackageCheck size={18} />
                        )}
                        Review final total
                      </button>
                    ))}
                  <div className="md-checkout-payments">
                    <ShieldCheck size={17} />
                    <span>
                      Secure payment with Stripe
                      <br />
                      <small>
                        Cards · Apple Pay · Google Pay where available. Your bank may ask you to
                        authenticate.
                      </small>
                    </span>
                  </div>
                  <p className="md-checkout-muted">
                    Payment is confirmed securely before the kitchen receives your order.
                  </p>
                </>
              )}
            </aside>
          </div>
        )}
        {showGuide && (
          <CheckoutGuide
            count={picks.reduce((count, pick) => count + pick.quantity, 0)}
            amount={quote?.totalPence ?? displayTotal}
            quoted={!!quote}
            method={fulfilment}
            available={timingAvailable}
            validTime={timingValid}
            belowMinimum={deliveryUnderMinimum}
            identified={!!canViewReceipt && (checkoutMode !== "guest" || guestEligible)}
            detailsReady={methodDetailsReady}
          />
        )}
        <p className="md-checkout-legal">
          MealDeck is a trading name of 313 Brands Ltd.{" "}
          <Link to="/privacy">Privacy & your choices</Link>
        </p>
      </main>
      <SiteFooter />
    </div>
  );
}
