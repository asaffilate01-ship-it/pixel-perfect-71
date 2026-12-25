import { deliveryClosureLabel, nextKitchenOpening } from "@/lib/trading-clock";
import { scheduledDateLabel, scheduledTimeLabel } from "@/lib/mealdeck-scheduled-orders";
import { BrowseMenu } from "./browse-menu";
import {FamilyDeck} from "./family-deck";
import {dishTitle} from "@/lib/deck-discovery";
import { deliveryHoldNotice, useDeliveryHold } from "@/lib/mealdeck-delivery-hold";
import { usePublicMenu } from "./use-public-menu";
import { launchMenuItemDescriptor } from "@/lib/launch-menu-item-descriptor";
import { PublicMenuStatus } from "./public-menu-status";
import { MenuFavouriteButton, MenuFavourites } from "./menu-favourites";
import { useMenuFavourites } from "./use-menu-favourites";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { ArrowRight, Bike, CarFront, ChevronRight, Layers3, Search, ShoppingBag, X } from "lucide-react";
import { ORDER_CONTEXT_KEY, encodeOrderContext, readOrderContext, type OrderMethod } from "@/lib/mealdeck-order-session";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { MealDeckLogo } from "@/components/mealdeck-logo";
import { useOwnDriverAvailability } from "@/components/own-driver-offer-banner";
import { MenuInstallPrompt } from "@/components/menus/menu-install-prompt";
import {
  LaunchBasket,
  LaunchBasketDock,
  type LaunchBasketStorageStatus,
} from "@/components/menus/launch-basket";
import {
  LaunchBasketFeedback,
  type LaunchBasketUpdate,
} from "@/components/menus/launch-basket-feedback";
import { LaunchMenuMobileNav } from "@/components/menus/launch-menu-mobile-nav";
import { LaunchMenuAppNav } from "@/components/menus/launch-menu-app-nav";
import {
  LaunchItemCustomiser,
  type LaunchItemDraft,
  type LaunchMenuEntry,
} from "@/components/menus/launch-item-customiser";
import type { LaunchCrossSelection } from "@/lib/launch-menu-upsells";
import { SmartBasket } from "./smart-basket";
import { addSuggestions, restorableSlot } from "@/lib/smart-basket";
import { approvedBrandLogos, type ApprovedBrandId } from "@/lib/brand-logos";
import { marketingBrands } from "@/lib/marketing-brands";
import { getMealDeckMenuPage } from "@/lib/mealdeck-menu-seo";
import { getLaunchMenuScrollTarget } from "@/lib/launch-menu-navigation";
import { findOtherBrandMenuMatches, matchesLaunchMenuSearch, OTHER_BRAND_SEARCH_LIMIT } from "@/lib/launch-menu-search";
import type { MealDeckPublicMenuSnapshot } from "@/lib/mealdeck-public-menu";
import {
  getLaunchMenuBrand,
  isLaunchBrandPriceApproved,
  type LaunchMenuUpsell,
} from "@/lib/launch-menu-catalogue";
import {
  formatLaunchMenuPrice,
  formatLaunchMenuItemPrice,
  launchMenuOfferBasketDisplayPrice,
} from "@/lib/launch-menu-display-prices";
import "@/styles.launch-prices.css";
import { normaliseUkPostcode } from "@/lib/mealdeck-own-driver-delivery";
import { deliveryAreaRejectionMessage, parseDeliveryAreaReadback } from "@/lib/mealdeck-delivery-postcode-notice";
import { requestMealDeckCheckout } from "@/lib/mealdeck-checkout-browser";
import { prepareLaunchCheckout } from "@/lib/launch-basket-transfer";
import {
  LAUNCH_BASKET_EXPIRY_NOTICE,
  decodeTimedLaunchBasket,
  emptyTimedLaunchBasket,
  encodeTimedLaunchBasket,
  expireTimedLaunchBasket,
  updateTimedLaunchBasket,
  type TimedLaunchBasket,
} from "@/lib/launch-basket-expiration";
import {
  LAUNCH_PICKS_STORAGE_KEY,
  addLaunchPick,
  canQuickAddLaunchItem,
  findLaunchMenuItem,
  launchItemGroups,
  launchPickCount,
  setLaunchPickQuantity,
  updateLaunchPick,
  type LaunchMenuPick,
  type LaunchMenuSelections,
} from "@/lib/launch-menu-picks";

const brandOrder = ["skorch-burgers", "tavo-chicken", "souvano", "loadd", "moktl"];
function logoFor(id: string) {
  return approvedBrandLogos[(id === "skorch-burgers" ? "skorch" : id) as ApprovedBrandId];
}

function isVisibleFocusTarget(element: HTMLElement | null | undefined): element is HTMLElement {
  return (
    !!element?.isConnected &&
    element.getClientRects().length > 0 &&
    window.getComputedStyle(element).visibility !== "hidden"
  );
}

function visibleBasketTrigger(): HTMLElement | undefined {
  // The fixed mobile bar replaces the dock only on phones. Never restore focus
  // to a dock/button hidden by the responsive layout or on-screen keyboard.
  return (
    [
      document.querySelector<HTMLButtonElement>('[data-launch-basket-trigger="mobile"]'),
      document.querySelector<HTMLButtonElement>(".lmb-dock-button"),
    ].find(isVisibleFocusTarget) ?? undefined
  );
}

export function LaunchMenuBrowser({
  requestedBrandId,
  requestedSectionId,
  initialMenu,
}: {
  requestedBrandId?: string | undefined;
  requestedSectionId?: string | undefined;
  initialMenu?: MealDeckPublicMenuSnapshot | null | undefined;
}) {
  const navigate = useNavigate();
  const hold = useDeliveryHold();
  const available = useOwnDriverAvailability();
  const [advanceDay,setAdvanceDay]=useState("");
  const deliveryLive = available && !hold && !advanceDay;
  const publicMenu = usePublicMenu(initialMenu);
  const favourites = useMenuFavourites();
  const { catalogue } = publicMenu;
  const brand = getLaunchMenuBrand(requestedBrandId ?? "skorch-burgers", catalogue);
  const hasSimpleProducts = brand?.sections.some((section) => section.items.some((item) => item.publication)) ?? false;
  const hasAnySimpleProducts = catalogue.some((entry) => entry.sections.some((section) => section.items.some((item) => item.publication)));
  const menuPage = getMealDeckMenuPage(brand?.id);
  const pendingBrand = marketingBrands.find((entry) => entry.id === requestedBrandId);
  const [search, setSearchValue] = useState("");
  const [matchLimit, setMatchLimit] = useState(OTHER_BRAND_SEARCH_LIMIT);
  const [matchBrand, setMatchBrand] = useState("");
  const matchesHeading = useRef<HTMLHeadingElement>(null);
  function jumpToMatches() {
    matchesHeading.current?.focus({ preventScroll: true });
    matchesHeading.current?.scrollIntoView({ block: "start" });
  }
  function setSearch(value: string) {
    setMatchBrand("");
    setSearchValue(value);
    setMatchLimit(OTHER_BRAND_SEARCH_LIMIT);
  }
  const [editingMethod, setEditingMethod] = useState(false);
  const [editingTiming, setEditingTiming] = useState(false);
  const [editingPostcode, setEditingPostcode] = useState(false);
  const [deliveryPostcode, setDeliveryPostcode] = useState("");
  const [verifiedPostcode, setVerifiedPostcode] = useState<string | null>(null);
  const [postcodeIssue, setPostcodeIssue] = useState("");
  const [checkingPostcode, setCheckingPostcode] = useState(false);
  const postcodeGeneration = useRef(0);
  const focusMenusAfterTiming = useRef(false);
  const focusNextStep = useRef(false);
  const brandSelectorRef = useRef<HTMLElement>(null);
  useEffect(() => () => { postcodeGeneration.current += 1; }, []);
  const [orderMethod, setOrderMethod] = useState<OrderMethod | null>(null);
  const restoreTime = useRef(false);
  const [orderContextReady, setOrderContextReady] = useState(false);
  useEffect(() => {
    try {
      const saved = readOrderContext(sessionStorage.getItem(ORDER_CONTEXT_KEY));
      if (saved) {
        setOrderMethod(saved.method);
        const storedTime=sessionStorage.getItem("mealdeck-slot-v1");
        setTimingConfirmed(saved.asap && !storedTime);
        if (storedTime && Number.isFinite(Date.parse(storedTime)) &&
            sessionStorage.getItem("mealdeck-checkout-fulfilment-v1")===saved.method) {
          restoreTime.current = true;
          setLater(storedTime);
        }
      } else {
        sessionStorage.removeItem(ORDER_CONTEXT_KEY);
      }
    } catch {
      /* Session storage is optional. */
    } finally {
      // Enable SSR controls only after handlers and restored preferences are ready.
      setOrderContextReady(true);
    }
  }, []);
  const [timingConfirmed, setTimingConfirmed] = useState(false);
  const [options,setOptions]=useState<Partial<Record<OrderMethod,string[]>>>({});
  const [later,setLater]=useState("");
  const slots=orderMethod ? options[orderMethod] ?? [] : [];
  const [deliveryReason, setDeliveryReason] = useState("");
  const [timingChecked,setTimingChecked]=useState(false);
  const [nextOpening,setNextOpening]=useState("");
  const [collectionPaused, setCollectionPaused] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    async function check() {
      try {
        const res = await fetch("/api/checkout", {signal:controller.signal,credentials:"omit",cache:"no-store",headers:{"X-Mealdeck-Advance":"1"}});
        if (!res.ok) { setTimingChecked(false); setDeliveryReason(""); setOptions({}); return; }
        const s = await res.json();
        if(controller.signal.aborted)return;
        const first=s.scheduleTimes?.pickup?.[0];
        setAdvanceDay(s.advanceOnly===true && first ? scheduledDateLabel(first) : "");
        setTimingChecked(s.advanceOnly!==true || !!first);
        setDeliveryReason(deliveryClosureLabel(s.openingOffer?.serverNow));
        setOptions(s.available && s.scheduleEnabled ? s.scheduleTimes ?? {} : {});
        const closed = s.available === false ? nextKitchenOpening(s.openingOffer?.serverNow) : "";
        setNextOpening(closed);
        setCollectionPaused(!!closed || (s.tradingControls === true && (s.available !== true || !Array.isArray(s.fulfilments) || !s.fulfilments.includes("pickup"))));
      } catch { if(!controller.signal.aborted) { setTimingChecked(false); setDeliveryReason(""); setOptions({}); } }
    }
    void check();
    const timer = setInterval(check, 30000);
    return () => { controller.abort(); clearInterval(timer); };
  }, []);
  useEffect(()=>{if (collectionPaused && orderMethod && orderMethod!=="delivery") setEditingMethod(true)},[collectionPaused,orderMethod]);
  const methodReady = timingChecked && orderMethod !== null && (!collectionPaused || orderMethod==="delivery") && (orderMethod !== "delivery" || (deliveryLive && verifiedPostcode !== null && verifiedPostcode === normaliseUkPostcode(deliveryPostcode)));
  useEffect(() => {
    if (restoreTime.current && methodReady && orderMethod && restorableSlot(later, options[orderMethod] ?? [])) {
      restoreTime.current=false;
      setTimingConfirmed(true);
    }
  }, [methodReady, orderMethod, later, options]);
  const confirmedTime = timingConfirmed && (!advanceDay || (!!later && slots.includes(later)));
  const menuReady = methodReady && confirmedTime && !editingMethod && !editingTiming && !editingPostcode;
  useEffect(() => {
    if (menuReady && focusMenusAfterTiming.current) {
      focusMenusAfterTiming.current = false;
      const target = brandSelectorRef.current;
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "start", behavior: "instant" });
    }
  }, [menuReady]);
  // Move only on explicit choices. Background stock and kitchen checks
  // must not move a customer who is reading or entering a postcode.
  useEffect(() => {
    if (!focusNextStep.current || !orderMethod || editingMethod) return;
    const target = menuReady ? brandSelectorRef.current : document.getElementById(
      orderMethod === "delivery" && !methodReady ? "order-postcode" : "order-timing",
    );
    if (!target) return;
    focusNextStep.current = false;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "start", behavior: "instant" });
  }, [orderMethod, methodReady, menuReady, editingMethod]);
  useEffect(() => {
    if (!deliveryLive && orderMethod === "delivery") {
      postcodeGeneration.current += 1;
      setCheckingPostcode(false);
      setVerifiedPostcode(null);
      setTimingConfirmed(false);
    }
  }, [deliveryLive, orderMethod]);
  function rememberOrderContext(method: OrderMethod, asap: boolean) {
    try { sessionStorage.setItem(ORDER_CONTEXT_KEY, encodeOrderContext(method, asap)); }
    catch { /* Navigation remains usable without browser storage. */ }
  }
  function confirmTiming(time = "") {
    if (advanceDay && !slots.includes(time)) return;
    restoreTime.current=false;
    setLater(time);
    try { sessionStorage.setItem("mealdeck-slot-v1",time); } catch { /* checked before navigation */ }
    if (!methodReady || !orderMethod) return;
    focusMenusAfterTiming.current = true;
    setTimingConfirmed(true);
    setEditingTiming(false);
    rememberOrderContext(orderMethod, true);
  }
  async function validateDeliveryPostcode() {
    if (!deliveryLive || orderMethod !== "delivery") return;
    setTimingConfirmed(false);
    rememberOrderContext("delivery", false);
    setCheckingPostcode(false);
    const generation = ++postcodeGeneration.current;
    const postcode = normaliseUkPostcode(deliveryPostcode);
    setVerifiedPostcode(null);
    setPostcodeIssue("");
    if (!postcode) { setPostcodeIssue("Enter a valid UK postcode."); return; }
    setCheckingPostcode(true);
    try {
      const result = await requestMealDeckCheckout<unknown>("guest", { action: "delivery_area", postcode }, async () => null);
      if (generation !== postcodeGeneration.current) return;
      const area = parseDeliveryAreaReadback(result, postcode);
      if (!area) throw new Error("Invalid delivery coverage response.");
      if (area.eligible) { focusNextStep.current = true; setVerifiedPostcode(postcode); setEditingPostcode(false); }
      else setPostcodeIssue(deliveryAreaRejectionMessage(area.distanceMetres));
    } catch { if (generation === postcodeGeneration.current) setPostcodeIssue("Unable to check your postcode. Please try again."); }
    finally { if (generation === postcodeGeneration.current) setCheckingPostcode(false); }
  }
  function chooseOrderMethod(method: OrderMethod) {
    if (method === "delivery" && !deliveryLive) return;
    postcodeGeneration.current += 1;
    setCheckingPostcode(false);
    focusNextStep.current = true;
    if (method !== orderMethod) {
      restoreTime.current=false;
      setLater("");
      setTimingConfirmed(false);
      setVerifiedPostcode(null);
      setEditingPostcode(false);
      setEditingTiming(false);
      setPostcodeIssue("");
      try { sessionStorage.removeItem("mealdeck-order-asap-v1"); sessionStorage.removeItem("mealdeck-slot-v1"); } catch { /* Optional storage. */ }
    }
    setEditingMethod(false);
    setOrderMethod(method);
    rememberOrderContext(method, method === orderMethod && timingConfirmed);
    try { sessionStorage.setItem("mealdeck-checkout-fulfilment-v1", method); } catch { /* Keep current selection. */ }
  }
  function restartOrderPreferences() {
    postcodeGeneration.current += 1;
    focusMenusAfterTiming.current = false;
    focusNextStep.current = false;
    setCheckingPostcode(false);
    restoreTime.current=false;
    setLater("");
    setOrderMethod(null);
    setTimingConfirmed(false);
    setVerifiedPostcode(null);
    setDeliveryPostcode("");
    setPostcodeIssue("");
    setEditingMethod(false);
    setEditingTiming(false);
    setEditingPostcode(false);
    setDraft(null);
    setPicksOpen(false);
    try {
      sessionStorage.removeItem(ORDER_CONTEXT_KEY);
      sessionStorage.removeItem("mealdeck-checkout-fulfilment-v1");
      sessionStorage.removeItem("mealdeck-order-asap-v1"); sessionStorage.removeItem("mealdeck-slot-v1");
      sessionStorage.removeItem("mealdeck-checkout-postcode-draft-v1");
    } catch { /* Current screen still resets. */ }
  }
  useEffect(() => {
    if (hold && orderMethod === "delivery") restartOrderPreferences();
  }, [hold, orderMethod]);
  const [basket, setBasket] = useState<TimedLaunchBasket>(emptyTimedLaunchBasket);
  const basketRef = useRef<TimedLaunchBasket>(emptyTimedLaunchBasket());
  const picks = basket.picks;
  const [clearedPicks, setClearedPicks] = useState<TimedLaunchBasket | null>(null);
  const [undoLine, setUndoLine] = useState<{before:TimedLaunchBasket;after:TimedLaunchBasket;label:string}|null>(null);
  const [draft, setDraft] = useState<LaunchItemDraft | null>(null);
  const [picksOpen, setPicksOpen] = useState(false);
  const [notice, setNotice] = useState<LaunchBasketUpdate | null>(null);
  const [storageStatus, setStorageStatus] = useState<LaunchBasketStorageStatus>("checking");
  const [saveError, setSaveError] = useState("");
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const basketHeadingRef = useRef<HTMLHeadingElement>(null);
  const desktopBasketHeadingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    try {
      // Old v1 baskets lack item age, so they are not silently kept indefinitely.
      const restored = decodeTimedLaunchBasket(window.localStorage.getItem(LAUNCH_PICKS_STORAGE_KEY));
      basketRef.current = restored;
      setBasket(restored);
      window.localStorage.setItem(LAUNCH_PICKS_STORAGE_KEY, encodeTimedLaunchBasket(restored));
      setStorageStatus("saved");
    } catch {
      /* Browsing still works with ephemeral, twenty-minute timed picks. */
      setStorageStatus("session");
    }
  }, []);
  useEffect(() => {
    const prune = () => {
      const before = basketRef.current;
      const next = expireTimedLaunchBasket(before);
      if (next === before) return;
      basketRef.current = next;
      setBasket(next);
      setClearedPicks(null);
      persistPicks(next);
      setNotice({ message: LAUNCH_BASKET_EXPIRY_NOTICE, tone: "info" });
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== LAUNCH_PICKS_STORAGE_KEY) return;
      const restored = decodeTimedLaunchBasket(event.newValue);
      basketRef.current = restored;
      setBasket(restored);
      setClearedPicks(null);
    };
    const visible = () => { if (document.visibilityState === "visible") prune(); };
    const timer = window.setInterval(prune, 1000);
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("focus", prune);
    window.addEventListener("storage", onStorage);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("focus", prune);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  useEffect(() => {
    setSearch("");
  }, [brand?.id]);
  useEffect(() => {
    if (picksOpen) basketHeadingRef.current?.focus();
  }, [picksOpen]);

  function persistPicks(next: TimedLaunchBasket) {
    try {
      window.localStorage.setItem(LAUNCH_PICKS_STORAGE_KEY, encodeTimedLaunchBasket(next));
      setStorageStatus("saved");
      return true;
    } catch {
      /* Keep this session's picks and expiry timestamps. */
      setStorageStatus("session");
      return false;
    }
  }

  function acceptBasket(next: TimedLaunchBasket) {
    basketRef.current = next;
    setBasket(next);
    persistPicks(next);
  }

  function updatePicks(next: LaunchMenuPick[], label?:string) {
    const before=expireTimedLaunchBasket(basketRef.current);
    acceptBasket(updateTimedLaunchBasket(basketRef.current, next));
    setUndoLine(label && before.picks.length && next!==before.picks ? {before,after:basketRef.current,label}:null);
    if (next.length && menuReady && orderMethod) rememberOrderContext(orderMethod, true);
    setClearedPicks(null);
  }

  function retrySave() {
    // Retry only this visit's surviving basket and original expiry timestamps.
    const current = expireTimedLaunchBasket(basketRef.current);
    basketRef.current = current;
    setBasket(current);
    const saved = persistPicks(current);
    setNotice({
      message: saved ? "Basket saved on this device." : "Your basket is still here for this visit.",
      tone: saved ? "success" : "info",
    });
    return saved;
  }

  function emptyBasket() {
    const previous = expireTimedLaunchBasket(basketRef.current);
    if (!previous.picks.length) return;
    updatePicks([]);
    setClearedPicks(previous);
    setNotice({ message: "Basket emptied." });
  }

  function undoEmptyBasket() {
    if (!clearedPicks || basketRef.current.picks.length) return;
    const restored = expireTimedLaunchBasket(clearedPicks);
    acceptBasket(restored);
    setClearedPicks(null);
    setNotice({
      message: restored.picks.length ? "Your remaining basket items have been restored." : LAUNCH_BASKET_EXPIRY_NOTICE,
      tone: restored.picks.length ? "success" : "info",
    });
  }

  function browse(brandId: string, sectionId?: string, target: "brand" | "items" = "brand") {
    setSearch("");
    const scrollTarget = getLaunchMenuScrollTarget(sectionId, target);
    const page = getMealDeckMenuPage(brandId);
    const navigation = page
      ? navigate({
          to: "/menus/$brandId",
          params: { brandId: page.brandId },
          search: sectionId ? { section: sectionId } : {},
          resetScroll: scrollTarget === "top",
        })
      : navigate({
          to: "/menus",
          search: { brand: brandId, ...(sectionId ? { section: sectionId } : {}) },
          resetScroll: scrollTarget === "top",
        });
    void navigation.then(() => {
      requestAnimationFrame(() => {
        if (scrollTarget === "top") {
          // Switching brands must show the beginning of its page, on mobile and desktop.
          window.scrollTo({ top: 0, behavior: "instant" });
          return;
        }
        // Section shortcuts and Order Now still take the customer to the food.
        document.getElementById("launch-menu-items")?.scrollIntoView({ block: "start" });
      });
    });
  }

  function openItem(entry: LaunchMenuEntry, existing?: LaunchMenuPick) {
    if (!menuReady || !publicMenu.ready || entry.item.available === false) return;
    // Simple dishes with no selectable modifiers can be added in one tap.
    // Products with choices retain their complete customisation and validation.
    if (!existing && canQuickAddLaunchItem(entry.item)) {
      const livePicks = expireTimedLaunchBasket(basketRef.current).picks;
      const next = addLaunchPick(livePicks, entry.brand.id, entry.item.id, {}, 1, [], catalogue);
      if (next !== livePicks) {
        updatePicks(next);
        setNotice({ message: dishTitle(entry.item) + " added to your basket." });
      } else {
        setNotice({ message: "Your basket is full. Review your choices to continue.", tone: "info" });
      }
      return;
    }
    if (!picksOpen)
      returnFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSaveError("");
    setNotice(null);
    setDraft({ ...entry, ...(existing ? { existing } : {}) });
    setPicksOpen(false);
  }

  function savePick(
    selections: LaunchMenuSelections,
    quantity: number,
    crossSelections: LaunchCrossSelection[],
  ) {
    if (
      !menuReady ||
      !draft ||
      !publicMenu.ready ||
      findLaunchMenuItem(draft.brand.id, draft.item.id, catalogue)?.item.available !== true
    )
      return;
    const livePicks = expireTimedLaunchBasket(basketRef.current).picks;
    const next = draft.existing
      ? updateLaunchPick(livePicks, draft.existing.key, selections, quantity, crossSelections, catalogue)
      : addLaunchPick(livePicks, draft.brand.id, draft.item.id, selections, quantity, crossSelections, catalogue);
    if (next === livePicks) {
      setSaveError(
        "Your basket can hold up to 20 of a dish and 60 selections in total. Check your choices or reduce a quantity to continue.",
      );
      return;
    }
    updatePicks(next,draft.existing?"Edit":undefined);
    setNotice({
      message:
        draft.item.name + (draft.existing ? " updated in your basket." : " added to your basket."),
    });
    setDraft(null);
    if (draft.existing) setPicksOpen(true);
  }

  function openBasket() {
    if (!menuReady || !basketRef.current.picks.length) return;
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDraft(null);
    setNotice(null);
    setPicksOpen(true);
  }

  function chooseUpsell(upsell: LaunchMenuUpsell) {
    if (!brand) return;
    if (upsell.targetBrandId) {
      // A featured named drink opens that exact product, not an unrelated first item.
      const featured = brand.sections
        .flatMap((section) => section.items.map((item) => ({ brand, section, item })))
        .find((entry) => entry.item.name === upsell.label);
      if (featured) openItem(featured);
      else browse(upsell.targetBrandId, upsell.targetSectionId);
      return;
    }
    const section = brand.sections.find((entry) =>
      entry.items.some((item) => item.optionGroupIds.includes(upsell.optionGroupId ?? "")),
    );
    if (section) {
      browse(brand.id, section.id);
      setNotice({
        message:
          "Choose a " +
          (section.title.toLowerCase().includes("burger") || section.id === "beef-smash-deck"
            ? "burger"
            : "main") +
          " to explore " +
          upsell.label.toLowerCase() +
          ".",
        tone: "info",
      });
    }
  }

  function editBasketOptions(timing = false) {
    const target = document.getElementById(timing ? "order-timing" : "order-options");
    returnFocusRef.current = target;
    setPicksOpen(false);
    if (timing) setEditingTiming(true);
    requestAnimationFrame(() => {
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "start" });
    });
  }

  function proceedToCheckout(event: MouseEvent<HTMLAnchorElement>) {
    if (!menuReady) { event.preventDefault(); return; }
    if ((advanceDay || later) && !slots.includes(later)) {
      event.preventDefault();
      editBasketOptions(true);
      return;
    }
    try {
      sessionStorage.setItem("mealdeck-checkout-fulfilment-v1", orderMethod!);
      sessionStorage.setItem("mealdeck-slot-v1", later);
    } catch {
      if (later) { event.preventDefault(); editBasketOptions(true); setNotice({message:"Enable browser storage to carry your time to checkout.",tone:"info"}); return; }
    }
    const live = expireTimedLaunchBasket(basketRef.current);
    if (!publicMenu.ready || basketPrice.itemsSubtotalPence === null || !live.picks.length
      || live.picks.length !== picks.length
      || live.picks.some((pick, index) => pick.key !== picks[index]?.key || pick.quantity !== picks[index]?.quantity)) {
      event.preventDefault();
      acceptBasket(live);
      setNotice({ message: LAUNCH_BASKET_EXPIRY_NOTICE, tone: "info" });
      return;
    }
    try {
      prepareLaunchCheckout(live.picks, live);
      try {
        if (orderMethod === "delivery" && verifiedPostcode) sessionStorage.setItem("mealdeck-checkout-postcode-draft-v1", verifiedPostcode);
        else sessionStorage.removeItem("mealdeck-checkout-postcode-draft-v1");
      } catch { /* Checkout can collect the postcode again. */ }
      setPicksOpen(false);
    } catch {
      event.preventDefault();
      acceptBasket(expireTimedLaunchBasket(basketRef.current));
      setNotice({ message: LAUNCH_BASKET_EXPIRY_NOTICE, tone: "info" });
    }
  }

  const quantity = launchPickCount(picks);
  const basketPrice = launchMenuOfferBasketDisplayPrice(picks, catalogue);
  const suggestionsPanel = menuReady && publicMenu.ready && (
    <SmartBasket scheduledFor={slots.includes(later) ? later : ""} picks={picks} catalogue={catalogue} total={basketPrice.itemsSubtotalPence}
      delivery={orderMethod === "delivery"} onAdd={(rows, configured) => {
        const live = expireTimedLaunchBasket(basketRef.current).picks;
        if (live !== picks) return false;
        const next = configured ?? addSuggestions(catalogue, live, rows);
        if (next === live) return false;
        updatePicks(next,"Basket update");
        return true;
      }} />
  );
  const activeSection = brand?.sections.some((section) => section.id === requestedSectionId)
    ? requestedSectionId
    : undefined;
  const menuSections = (brand?.sections ?? []).filter((section) =>
    section.id === activeSection || section.items.some((item) => item.available !== false),
  );
  const query = search.trim();
  const sections = (brand?.sections ?? [])
    .filter((section) => !!query || !activeSection || section.id === activeSection)
    .map((section) => ({
      ...section,
      items: section.items
        .filter((item) => item.available !== false)
        .filter(
          (item) =>
            !query ||
            matchesLaunchMenuSearch(query, [
              brand?.name,
              item.name, dishTitle(item),
              item.description,
              section.title,
              item.publication ? undefined : section.description,
              ...(brand
                ? launchItemGroups(brand, item).flatMap((group) =>
                    group.options
                      .filter((option) =>
                        option.available !== false &&
                        (!publicMenu.ready || item.availableOptionIds?.includes(option.id) === true),
                      )
                      .map((option) => option.label),
                  )
                : []),
            ]),
        ),
    }))
    .filter((section) => section.items.length > 0);
  const boxesFirst = brand?.id === "loadd" && sections[0]?.id === "munch-boxes";
  const favouritesPanel = <MenuFavourites favourites={favourites} catalogue={catalogue} liveReady={publicMenu.ready} onChoose={openItem} />;
  const visibleCount = sections.reduce((total, section) => total + section.items.length, 0);
  const currentBrandId = brand?.id;
  const otherMatches = useMemo(
    () => publicMenu.ready && currentBrandId
      ? findOtherBrandMenuMatches(query, catalogue, currentBrandId, Infinity)
      : [],
    [query, catalogue, currentBrandId, publicMenu.ready],
  );
  const pairingSections: Record<string, string> = {
    "skorch-burgers": "beef-smash-deck",
    "tavo-chicken": "burgers",
    souvano: "heatwave",
    loadd: "loaded-fries",
    moktl: "mocktail-lounge",
  };
  const pairingOrder = ["loadd", "moktl", "skorch-burgers", "tavo-chicken", "souvano"];
  const pairings: LaunchMenuEntry[] = pairingOrder
    .filter((id) => id !== brand?.id && isLaunchBrandPriceApproved(id))
    .flatMap((id) => {
      const pairing = getLaunchMenuBrand(id, catalogue);
      const section = pairing?.sections.find((entry) => entry.id === pairingSections[id]);
      const item = section?.items.find((item) => item.available !== false);
      return pairing && section && item ? [{ brand: pairing, section, item }] : [];
    });
  const matchingBrands = catalogue.filter(entry => otherMatches.some(match => match.brand.id === entry.id));
  const activeMatchBrand = matchingBrands.some(entry => entry.id === matchBrand) ? matchBrand : "";
  const filteredMatches = activeMatchBrand ? otherMatches.filter(match => match.brand.id === activeMatchBrand) : otherMatches;
  const discoveryEntries = query ? filteredMatches.slice(0, matchLimit) : pairings;
  const pickProps = {
    undoLabel: undoLine?.after === basket ? undoLine.label : "",
    onUndoLine: () => {
      if(!undoLine || basketRef.current!==undoLine.after) return;
      const restored=expireTimedLaunchBasket(undoLine.before);
      acceptBasket(restored);
      setUndoLine(null);
      setNotice({message:restored===undoLine.before?"Basket restored.":LAUNCH_BASKET_EXPIRY_NOTICE});
    },
    onSwap: (pick:LaunchMenuPick,id:string)=>{
      const live=expireTimedLaunchBasket(basketRef.current).picks;
      if(live!==picks || !publicMenu.ready || !live.includes(pick))return;
      const original=findLaunchMenuItem(pick.brandId,pick.itemId,catalogue);
      const other=original?.section.items.find(i=>i.id===id && i.available===true && canQuickAddLaunchItem(i));
      if(!other || other.id===pick.itemId)return;
      const remaining=live.filter(row=>row!==pick);
      const next=addLaunchPick(remaining,pick.brandId,id,{},pick.quantity,[],catalogue);
      if(next===remaining){setNotice({message:"Unable to swap. Check availability and quantity.",tone:"info"});return;}
      updatePicks(next,"Swap");
      setNotice({message:"Swapped for "+other.name+"."});
    },
    picks,
    onClear: emptyBasket,
    onUndoClear: undoEmptyBasket,
    canUndoClear: !!clearedPicks && picks.length === 0,
    storageStatus,
    onRetrySave: retrySave,
    onQuantity: (key: string, value: number) =>
      updatePicks(setLaunchPickQuantity(expireTimedLaunchBasket(basketRef.current).picks, key, value),"Quantity change"),
    onEdit: (pick: LaunchMenuPick) => {
      const entry = findLaunchMenuItem(pick.brandId, pick.itemId, catalogue);
      if (entry) openItem(entry, pick);
    },
    onRemove: (pick: LaunchMenuPick) => {
      const entry = findLaunchMenuItem(pick.brandId, pick.itemId, catalogue);
      updatePicks(setLaunchPickQuantity(expireTimedLaunchBasket(basketRef.current).picks, pick.key, 0),"Removal");
      setNotice({ message: (entry?.item.name ?? "Item") + " removed from your basket." });
    },
  };
  // A preview link must never silently select the first launch brand.
  const menuPreview = (
    <section className="lm-pending-menu">
      {pendingBrand && (
        <img src={pendingBrand.logo} alt={pendingBrand.name} width="250" height="180" />
      )}
      <span className="lm-eyebrow">Coming in the next deck</span>
      <h1>
        {pendingBrand
          ? pendingBrand.name + " is in the next deck."
          : "Choose a menu to explore."}
      </h1>
      <p>
        Explore Skorch, Tavo Chicken, Souvano, Load’d and Moktl while we prepare the rest.
      </p>
      <Link className="lm-primary" to="/menus" search={{}}>
        Explore the menus
        <ArrowRight size={18} />
      </Link>
    </section>
  );
  const menuStyle = { "--lm-accent": brand?.accent ?? "#951018" } as CSSProperties;

  return (
    <div
      className="md-marketing-shell lm-shell"
      data-menu-brand={brand?.id ?? "pending"}
      style={menuStyle}
    >
      <SiteHeader />
      <PublicMenuStatus />
      <main className="lm-main">
        {menuPage && (
          <nav className="lm-breadcrumbs" aria-label="Breadcrumb">
            <Link to="/">MealDeck</Link>
            <span aria-hidden="true">/</span>
            <Link to="/menus">Luton menus</Link>
            <span aria-hidden="true">/</span>
            <span aria-current="page">{menuPage.brandName}</span>
          </nav>
        )}
        <div className="lm-page-heading">
          <span className="lm-eyebrow">MealDeck Luton</span>
          <p>Five menus. Every craving.</p>
          <span className="lm-launch-label">
            <span>
              Luton ·{" "}
              {deliveryLive ? "Free delivery, collection & kerbside" : "Collection & kerbside"}
            </span>
            {!hasAnySimpleProducts && <img
              className="lm-halal-mark"
              src="/halal-mark.svg"
              alt="All food is halal"
              width="40"
              height="40"
            />}
          </span>
        </div>
        {brand && (
          <ol className="lm-journey" aria-label="Order progress">
            {["Order type", "Time", "Menu", "Checkout"].map((label, index) => {
              const step = !methodReady || editingMethod || editingPostcode ? 0 : menuReady ? 2 : 1;
              return (
                <li key={label} aria-current={step === index ? "step" : undefined} data-done={index < step}>
                  <span aria-hidden="true">{index < step ? "✓" : index + 1}</span>{label}
                </li>
              );
            })}
          </ol>
        )}
        {!brand && !menuReady ? menuPreview : <>
        <section
          id="order-options" tabIndex={-1} data-chosen={!!orderMethod && !editingMethod}
          className="lm-order-gate scroll-mt-28"
          aria-label="Choose how to receive your order"
          aria-busy={!orderContextReady}
          data-order-flow="progressive-v1"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="text-xl font-bold">{orderMethod && !editingMethod ? "Order type" : "How would you like your order?"}</h1>
            {!menuReady && <a href="#browse-menu" className="lm-order-edit inline-flex min-h-11 items-center">Browse menus ↓</a>}
            {orderMethod && <button type="button" className="lm-order-edit" onClick={restartOrderPreferences}>Choose again</button>}
          </div>
          {orderMethod && !editingMethod ? <div className="mt-3 flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-medium">{orderMethod === "delivery" ? "Delivery" : orderMethod === "pickup" ? "Pickup · Luton kitchen" : "Kerbside · Luton kitchen"}</p><button type="button" className="lm-order-edit" onClick={() => setEditingMethod(true)}>Edit order type</button></div> : <>
          <p className="mt-1 text-sm">{hold ? deliveryHoldNotice : "Choose a type and time to start adding dishes."}</p>
          <p className="mt-1 text-sm font-semibold">No minimum for Click &amp; Collect or kerbside.</p>
          <p className="mt-1 text-sm">Last orders on opening days · Delivery 10:15 pm · Click &amp; Collect and kerbside 11 pm (UK time)</p>
          {timingChecked && advanceDay && <p role="status" className="mt-3 rounded-xl bg-amber-50 p-3 text-sm font-semibold text-amber-950">Closed for immediate orders. Pre-order for {advanceDay} · Click &amp; Collect or kerbside. Choose your time before paying.</p>}
          {!timingChecked && <p role="status" className="mt-2 text-sm">Checking kitchen availability…</p>}
          {timingChecked && collectionPaused && <p role="status" className="mt-2 text-sm font-semibold">{nextOpening ? "Closed now. " + nextOpening + " Check back then for available times." : "Collection and kerbside are paused or closed."}</p>}
          <div className="lm-order-method-grid" role="group" aria-label="Order type">
            {([{id: "delivery", label: "Delivery", detail: "Within 3 miles · £30 minimum"}, {id: "pickup", label: "Pickup", detail: "Collect at the counter"}, {id: "curbside", label: "Kerbside", detail: "Collect by your car"}] as const).filter(method => method.id !== "delivery" || !hold).map(method => (
              <button
                key={method.id}
                type="button"
                disabled={!orderContextReady || !timingChecked || (method.id!=="delivery" && collectionPaused) || (method.id === "delivery" && !deliveryLive)}
                aria-pressed={orderMethod === method.id}
                onClick={() => chooseOrderMethod(method.id)}
                className="lm-order-method"
              >
                <span className="lm-order-method-icon" aria-hidden="true">{method.id === "delivery" ? <Bike /> : method.id === "pickup" ? <ShoppingBag /> : <CarFront />}</span>
                <strong>{method.label}</strong><small>{method.id === "delivery" && !deliveryLive ? (deliveryReason || "Currently unavailable") : method.id !== "delivery" && collectionPaused ? "Currently unavailable" : method.detail}</small>
              </button>
            ))}
          </div>
          </>}
        </section>
        {!hold && !editingMethod && orderMethod === "delivery" && <section id="order-postcode" tabIndex={-1} className="lm-order-gate lm-order-step scroll-mt-28" aria-label="Check delivery postcode">
          <h2 className="text-xl font-bold">Where are we delivering?</h2>

          {!collectionPaused && !deliveryLive && <p role="status" className="mt-2 text-sm">{deliveryReason || "Delivery is not currently confirmed available."} Choose pickup or kerbside, or check back later.</p>}
          {methodReady && !editingPostcode ? <div className="mt-3 flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-medium">{verifiedPostcode} · Delivery area confirmed</p><button type="button" className="lm-order-edit" onClick={() => setEditingPostcode(true)}>Edit postcode</button></div> : <>
          <label className="mt-3 block text-sm font-medium" htmlFor="order-delivery-postcode">Postcode</label>
          <div className="mt-2 flex flex-wrap gap-2">
            <input id="order-delivery-postcode" autoComplete="postal-code" maxLength={20} value={deliveryPostcode} onChange={event => { postcodeGeneration.current += 1; setCheckingPostcode(false); setVerifiedPostcode(null); setTimingConfirmed(false); setPostcodeIssue(""); setDeliveryPostcode(event.target.value); }} className="lm-order-input" placeholder="e.g. LU4 8NU" />
            <button type="button" className="lm-order-submit" disabled={checkingPostcode || !deliveryLive} onClick={() => void validateDeliveryPostcode()}>{checkingPostcode ? "Checking…" : "Check postcode"}</button>
          </div>
          {postcodeIssue && <p role="alert" className="lm-order-error mt-2 text-sm">{postcodeIssue}</p>}
          {methodReady && <button type="button" className="lm-order-edit mt-2" onClick={() => setEditingPostcode(false)}>Keep confirmed postcode</button>}
          </>}
          {methodReady && <p role="status" className="mt-2 text-sm">Final eligibility and minimum order are checked at checkout.</p>}
        </section>}
        {!editingMethod && !editingPostcode && methodReady && <section id="order-timing" tabIndex={-1} data-chosen={confirmedTime && !editingTiming} className="lm-order-gate lm-order-step scroll-mt-28" aria-label="Choose order timing">
          <h2 className="text-xl font-bold">{confirmedTime && !editingTiming ? "Order time" : "When would you like your order?"}</h2>
          {(!confirmedTime || editingTiming) && <p className="mt-1 text-sm">Luton kitchen · subject to current availability.</p>}
          {confirmedTime && !editingTiming ? <div className="mt-3 flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-medium">{later ? scheduledDateLabel(later)+" at " + scheduledTimeLabel(later) + " UK time" : "As soon as possible"}</p><button type="button" className="lm-order-edit" onClick={() => setEditingTiming(true)}>Edit timing</button></div> : <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {!advanceDay && <button type="button" aria-pressed={timingConfirmed && !later} className="lm-order-method lm-order-timing" onClick={()=>confirmTiming()}><strong className="block">As soon as possible</strong><small>Continue to the menus</small></button>}
            {slots.length>0 && <label className="lm-order-method lm-order-timing">
              <strong className="block">Schedule for later</strong>
              <select className="lm-order-input mt-2 w-full" aria-label={advanceDay ? "Pre-order for "+advanceDay+", UK time" : "Schedule for later today, UK time"} value="" onChange={e=>{if(e.target.value)confirmTiming(e.target.value)}}>
                <option value="">{advanceDay ? "Choose a time · "+advanceDay+" (UK)" : "Choose a time today (UK)"}</option>
                {slots.map(time=><option key={time} value={time}>{scheduledTimeLabel(time)}</option>)}
              </select>
              <small>Individual orders only. We check the time again at checkout.</small>
            </label>}
            {later && !slots.includes(later) && <p role="alert">That time is no longer available. Choose another available time.</p>}
          </div>}
        </section>}
        {!menuReady && (publicMenu.ready || initialMenu || publicMenu.updatedAt > 0 ? <>
          <BrowseMenu key={(brand?.id ?? "") + "/" + (activeSection ?? "")}
            initialBrand={brand?.id ?? "skorch-burgers"} initialSection={activeSection}
            availabilityConfirmed={publicMenu.ready}
            brands={catalogue} logo={logoFor}
            onBrand={id => { void navigate({ to: "/menus/$brandId", params: {brandId:id}, search:{}, resetScroll:false }); }} canChoose={timingChecked && (!collectionPaused || deliveryLive)} />
        </> : <div id="browse-menu" tabIndex={-1}>{publicMenu.message}</div>)}
        </>}
        <div id={menuReady ? "browse-menu" : undefined} className="scroll-mt-28" data-order-menu="progressive-v1" hidden={!menuReady} inert={!menuReady}>
        <div className="lm-group-entry" hidden={!!advanceDay}>
          <p>
            <strong>Ordering together?</strong>{" "}
            Choose a private room and check whether group ordering is accepting new orders.
          </p>
          <Link to="/group-order">
            Explore group ordering{" "}
            <ArrowRight size={18} aria-hidden="true" />
          </Link>
        </div>
        <FamilyDeck catalogue={catalogue} ready={publicMenu.ready} picks={picks} onChoose={openItem}/>
        <MenuInstallPrompt />
        <nav
          id="launch-brand-selector"
          ref={brandSelectorRef}
          tabIndex={-1}
          className="lm-brand-selector"
          aria-label="Choose a brand menu"
        >
          {brandOrder.map((id) => {
            const entry = getLaunchMenuBrand(id, catalogue);
            return entry ? (
              <Link
                key={id}
                to="/menus/$brandId"
                params={{ brandId: id }}
                search={{}}
                aria-current={brand?.id === id ? "page" : undefined}
                onClick={(event) => {
                  if (
                    event.button !== 0 ||
                    event.metaKey ||
                    event.ctrlKey ||
                    event.shiftKey ||
                    event.altKey
                  )
                    return;
                  event.preventDefault();
                  browse(id);
                }}
                className={brand?.id === id ? "is-active" : ""}
              >
                <img src={logoFor(id)} alt="" width="165" height="110" />
                <span>{entry.name}</span>
                <small>
                  {!isLaunchBrandPriceApproved(id)
                    ? "Prices coming soon"
                    : brand?.id === id
                      ? "On the menu"
                      : "View menu"}
                </small>
              </Link>
            ) : null;
          })}
        </nav>

        {brand ? (
          <>
            <header className="lm-brand-heading">
              <div>
                <span className="lm-eyebrow">{brand.name} by MealDeck / Luton menu</span>
                <h2 className="lm-brand-title">{menuPage?.heading ?? brand.name}</h2>
                <p>{hasSimpleProducts
                  ? "Read each product’s description and food information for what is included, then combine your choices in one MealDeck basket."
                  : menuPage?.intro ?? brand.description}</p>
              </div>
              <div className="lm-heading-note">
                <Layers3 aria-hidden="true" />
                <strong>Build your own hand.</strong>
                <p>
                  {hasSimpleProducts
                    ? "Choose the products you’d like."
                    : brand.id === "moktl"
                    ? "Find your favourite flavour."
                    : brand.id === "loadd"
                      ? "Fries, mac or the Full House."
                      : "Pick a main. Make it a meal."}
                  <br />
                  Mix it up across the deck.
                </p>
              </div>
            </header>

            {!isLaunchBrandPriceApproved(brand.id) && (
              <p className="lm-price-pending">
                <strong>Souvano’s next hand is on its way.</strong> Browse the menu while we prepare
                the updated prices. These dishes cannot be ordered yet.
              </p>
            )}

            <LaunchMenuMobileNav
              brandId={brand.id}
              brandName={brand.name}
              brands={brandOrder.flatMap((id) => {
                const entry = getLaunchMenuBrand(id, catalogue);
                return entry ? [{ id: entry.id, name: entry.name }] : [];
              })}
              sections={menuSections.map((entry) => ({ id: entry.id, name: entry.title }))}
              activeSection={activeSection}
              search={search}
              count={visibleCount}
              otherCount={otherMatches.length}
              onBrand={(id) => browse(id)}
              onSection={(id) => browse(brand.id, id, "items")}
              onShowMatches={jumpToMatches}
              onSearch={setSearch}
            />
            <div className="lm-menu-toolbar">
              <label className="lm-search">
                <Search size={19} aria-hidden="true" />
                <span className="sr-only">Search all MealDeck menus</span>
                <input
                  type="search"
                  placeholder="Search dishes, flavours or brands…"
                  maxLength={120}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
                {search && (
                  <button
                    type="button"
                    aria-label="Clear menu search"
                    onClick={() => setSearch("")}
                  >
                    <X size={18} />
                  </button>
                )}
              </label>
              <span className="lm-result-count" role="status">
                {visibleCount} {visibleCount === 1 ? "item" : "items"} in {brand.name}
                {query && otherMatches.length > 0 && (
                  <button type="button" className="lm-match-jump" onClick={jumpToMatches}>
                    View {otherMatches.length} across other menus
                  </button>
                )}
              </span>
            </div>
            <nav className="lm-category-nav" aria-label={brand.name + " menu sections"}>
              <button
                type="button"
                className={!activeSection ? "is-active" : ""}
                aria-pressed={!activeSection}
                onClick={() => browse(brand.id, undefined, "items")}
              >
                All items
              </button>
              {menuSections.map((section) => (
                <button
                  key={section.id}
                  type="button"
                  className={activeSection === section.id ? "is-active" : ""}
                  aria-pressed={activeSection === section.id}
                  onClick={() => browse(brand.id, section.id)}
                >
                  {section.title}
                </button>
              ))}
            </nav>

            <div className="lm-layout">
              <div id="launch-menu-items" className="lm-menu-content">
                {!boxesFirst && favouritesPanel}
                {sections.length ? (
                  <div className="lm-section-grid">
                    {sections.map((section) => (
                      <section
                        key={section.id}
                        className={
                          "lm-menu-section " +
                          (section.id === "cans-drinks" ? "lm-drinks-section" : "")
                        }
                        data-section={section.id}
                        aria-labelledby={"section-" + section.id}
                      >
                        <h2 id={"section-" + section.id}>
                          <span>{section.title}</span>
                        </h2>
                        {section.description && (
                          <p className="lm-section-description">{section.items.some((item) => item.publication) && "Original menu dishes: "}{section.description}</p>
                        )}
                        <ul>
                          {section.items.map((item) => (
                            <li key={item.id} className="lm-dish-row">
                              <button
                                type="button"
                                className="lm-dish"
                                disabled={!publicMenu.ready || item.available === false}
                                onClick={() => openItem({ brand, section, item })}
                                aria-label={
                                  "Add " +
                                  dishTitle(item) +
                                  " from " +
                                  section.title +
                                  " · choose options"
                                }
                                aria-describedby={"launch-price-" + item.id}
                              >
                                <span>
                                  <span className="lm-dish-title-line">
                                    <strong>{dishTitle(item)}</strong>{dishTitle(item)!==item.name && !dishTitle(item).startsWith(item.name) && <small>{item.name}</small>}
                                    {launchMenuItemDescriptor(brand, section, item) && (
                                      <span className="lm-dish-kind">
                                        {launchMenuItemDescriptor(brand, section, item)}
                                      </span>
                                    )}
                                  </span>
                                  {item.description && <small>{item.description}</small>}
                                  {item.optionGroupIds.some((id) => id.endsWith("-portion")) && (
                                    <small className="lm-choice-label">
                                      3, 5 or 8 pieces · Choose your flavour
                                    </small>
                                  )}
                                  {item.optionGroupIds.includes("souvano-donner-flavour") && (
                                    <small className="lm-choice-label">Choose your flavour</small>
                                  )}
                                </span>
                                <span className="lm-dish-action">
                                  <span className="lm-item-price" id={"launch-price-" + item.id}>
                                    {item.priceVariants?.length ? "From " : ""}
                                    {formatLaunchMenuItemPrice(item)}
                                    <span className="sr-only"> per item</span>
                                  </span>
                                  <span className="lm-add-label" aria-hidden="true">
                                    Add
                                  </span>
                                </span>
                              </button>
                              <MenuFavouriteButton favourites={favourites} entry={{ brand, section, item }} />
                            </li>
                          ))}
                        </ul>
                        {section.items.some((item) =>
                          item.optionGroupIds.some((id) => id.endsWith("make-it-a-meal")),
                        ) && (
                          <div className="lm-meal-callout">
                            <strong>
                              Make it a <em>meal</em>
                            </strong>
                            <span>
                              {brand.id === "souvano"
                                ? "Fries, rice or naan & a drink"
                                : "Add fries & a drink"}
                            </span>
                            <small>Choose your main to customise</small>
                          </div>
                        )}
                      </section>
                    ))}
                  </div>
                ) : (
                  <div className="lm-no-results">
                    <Search size={34} aria-hidden="true" />
                    <h2>{query ? "No matching dishes in " + brand.name :
                      publicMenu.ready && activeSection === "desserts"
                        ? "Desserts are currently unavailable on this menu."
                        : "No dishes found"}</h2>
                    <p>{otherMatches.length > 0
                      ? "Matching dishes from other brands are shown below."
                      : "Try another dish or flavour, or view the full menu."}</p>
                    <button
                      type="button"
                      className="lm-primary"
                      onClick={() => {
                        setSearch("");
                        browse(brand.id);
                      }}
                    >
                      View all items
                    </button>
                  </div>
                )}

                {boxesFirst && favouritesPanel}

                {discoveryEntries.length > 0 && (
                <section className="lm-pairings" aria-labelledby="pairing-title">
                  <div>
                    <span className="lm-eyebrow">Across the deck</span>
                    <h2 id="pairing-title" ref={matchesHeading} tabIndex={-1}>{query ? "Matches from other brands" : "Something on the side?"}</h2>
                    <p>{query
                      ? `Showing ${discoveryEntries.length} of ${filteredMatches.length} matching ${filteredMatches.length === 1 ? "dish" : "dishes"}.`
                      : "Add another brand to your basket. Each dish is a separate extra; meal upgrades stay with your main."}</p>
                  </div>
                  {query && matchingBrands.length > 1 && (
                    <label className="lm-match-filter">
                      Filter matches by brand
                      <select value={activeMatchBrand} onChange={event => {
                        setMatchBrand(event.target.value);
                        setMatchLimit(OTHER_BRAND_SEARCH_LIMIT);
                      }}>
                        <option value="">All matching brands</option>
                        {matchingBrands.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
                      </select>
                    </label>
                  )}
                  <div className="lm-pairing-grid">
                    {discoveryEntries.map((entry) => (
                      <button
                        type="button"
                        key={entry.brand.id + ":" + entry.item.id}
                        disabled={!publicMenu.ready || entry.item.available === false}
                        onClick={() => openItem(entry)}
                        aria-label={"Add " + dishTitle(entry.item) + " from " + entry.brand.name}
                        aria-describedby={"pairing-price-" + entry.brand.id + "-" + entry.item.id}
                      >
                        <img src={logoFor(entry.brand.id)} alt="" width="90" height="65" />
                        <span>
                          <strong>{dishTitle(entry.item)}</strong>
                          <small>
                            {entry.brand.name} · {entry.section.title}
                          </small>
                          <span className="lm-pairing-price" id={"pairing-price-" + entry.brand.id + "-" + entry.item.id}>
                            {entry.item.priceVariants?.length ? "From " : ""}
                            {formatLaunchMenuItemPrice(entry.item)}
                            <span className="sr-only"> per item</span>
                          </span>
                        </span>
                        <span className="lm-pairing-add" aria-hidden="true">
                          Add
                        </span>
                      </button>
                    ))}
                  </div>
                  {query && discoveryEntries.length < filteredMatches.length && (
                    <button type="button" className="lm-primary lm-show-matches"
                      onClick={() => setMatchLimit(limit => limit + OTHER_BRAND_SEARCH_LIMIT)}>
                      Show more matching dishes
                    </button>
                  )}
                </section>
                )}
              </div>

              <aside className="lm-sidebar" aria-label="Your basket and meal upgrades">
                <section className="lm-picks-panel" hidden={quantity === 0}>
                  <div className="lm-picks-title">
                    <h2
                      className="lm-basket-title-brand"
                      ref={desktopBasketHeadingRef}
                      tabIndex={-1}
                    >
                      <MealDeckLogo className="lm-basket-logo" decorative loading="lazy" />
                      <ShoppingBag size={20} aria-hidden="true" />
                      Your basket
                    </h2>
                    <span>{quantity}</span>
                  </div>
                  <LaunchBasket {...pickProps} />
                  {suggestionsPanel}
                  {quantity > 0 && (
                    <div className="lm-checkout-entry">
                      <Link
                        to="/checkout"
                        className="lm-primary"
                        onClick={proceedToCheckout}
                      >
                        Review &amp; checkout <ArrowRight size={18} aria-hidden="true" />
                      </Link>
                      <p>
                        Basket items expire after 20 minutes.{" "}
                        {deliveryLive
                          ? "Collection and kerbside have no minimum; free delivery requires £30 after discounts within 3 miles of LU4 8NU."
                          : "No minimum order for collection or kerbside."}{" "}
                        Guests and members welcome. Verified members earn points on eligible paid orders.{" "}
                        <Link to="/account">Member benefits</Link>
                      </p>
                    </div>
                  )}
                </section>
                <section className="lm-upsells">
                  <span className="lm-eyebrow">{brand.name} extras</span>
                  <h2>{brand.id === "moktl" ? "In the spotlight." : "Take it further."}</h2>
                  <p>
                    {brand.id === "moktl"
                      ? "Another flavour for your next hand."
                      : "Explore this brand’s meals, upgrades and extras."}
                  </p>
                  {brand.upsells.map((upsell) => (
                    <button key={upsell.id} type="button" onClick={() => chooseUpsell(upsell)}>
                      <span>
                        <strong>{upsell.label}</strong>
                        {upsell.description && <small>{upsell.description}</small>}
                      </span>
                      <ChevronRight size={19} />
                    </button>
                  ))}
                </section>
              </aside>
            </div>
          </>
        ) : (
          menuReady ? menuPreview : null
        )}

        {menuPage && (
          <section className="lm-local-guide" aria-labelledby="menu-local-guide-title">
            <span className="lm-eyebrow">{menuPage.brandName} at MealDeck Luton</span>
            <h2 id="menu-local-guide-title">Useful before you order</h2>
            <p>
              {deliveryLive
                ? "Free delivery within 3 miles on orders £30+ after discounts, or collect from 314–318 Selbourne Road, Luton, LU4 8NU."
                : "Collection and kerbside pickup from 314–318 Selbourne Road, Luton, LU4 8NU."}{" "}
              <Link to="/luton">See the Luton kitchen and opening hours</Link>.
            </p>
            <div className="lm-local-faqs">
              {hasSimpleProducts && <p>These menu notes describe the original dishes. Check each product’s own description and food information for its ingredients and what is included.</p>}
              {menuPage.faqs.map((faq) => (
                <details key={faq.q}>
                  <summary>{faq.q}</summary>
                  <p>{faq.a}</p>
                </details>
              ))}
            </div>
          </section>
        )}
        <section className="lm-next-deck" aria-labelledby="menu-next-deck-title">
          <span className="lm-eyebrow">More cravings on the way</span>
          <h2 id="menu-next-deck-title">Coming in the next deck.</h2>
          <p>The next MealDeck brands are getting their menus ready.</p>
          <div>
            {marketingBrands
              .filter((entry) => !getLaunchMenuBrand(entry.id))
              .map((entry) => (
                <Link to="/menus" search={{ brand: entry.id }} key={entry.id}>
                  {entry.name}
                  <ChevronRight size={14} />
                </Link>
              ))}
          </div>
        </section>
        <footer className="lm-menu-footer">
          <strong>
            One order. <em>Every craving.</em>
          </strong>
          <p>
            Five Luton menus · Item and upgrade prices shown.{" "}
            {deliveryLive
              ? "Free own-driver delivery within 3 miles, £30 minimum after discounts; collection and kerbside also available."
              : "Collection and kerbside pickup; check local delivery availability at checkout."}
          </p>
        </footer>
        </div>
      </main>
      <SiteFooter />
      {menuReady && quantity > 0 && <LaunchBasketDock
        count={quantity}
        dialogOpen={!!draft || picksOpen}
        feedbackMessage={
          notice?.tone !== "info" && !(clearedPicks && picks.length === 0)
            ? (notice?.message ?? null)
            : null
        }
        onOpen={openBasket}
      />}
      {menuReady && <LaunchMenuAppNav
        brands={brandOrder.flatMap((id) => {
          const entry = getLaunchMenuBrand(id, catalogue);
          return entry ? [{ id: entry.id, name: entry.name, logo: logoFor(id) }] : [];
        })}
        brandId={brand?.id}
        count={quantity}
        basketOpen={picksOpen}
        dialogOpen={!!draft || picksOpen}
        onMenus={() => {
          const target =
            document.getElementById("launch-menu-items") ??
            document.getElementById("launch-brand-selector");
          target?.scrollIntoView({
            block: "start",
            behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
              ? "auto"
              : "smooth",
          });
        }}
        onBrand={(id) => browse(id)}
        onBasket={openBasket}
        onCheckout={proceedToCheckout}
      />}
      <LaunchBasketFeedback
        update={notice}
        dialogOpen={!!draft || picksOpen}
        canUndo={!!clearedPicks && picks.length === 0}
        onUndo={() => {
          undoEmptyBasket();
          requestAnimationFrame(() => visibleBasketTrigger()?.focus({ preventScroll: true }));
        }}
        onExpire={(expired) => setNotice((current) => (current === expired ? null : current))}
        onDismiss={() => {
          setNotice(null);
          requestAnimationFrame(() => visibleBasketTrigger()?.focus({ preventScroll: true }));
        }}
      />

      <Dialog
        open={menuReady && (!!draft || picksOpen)}
        onOpenChange={(open) => {
          if (!open) {
            setDraft(null);
            setPicksOpen(false);
            setNotice(null);
          }
        }}
      >
        <DialogContent
          id="launch-menu-dialog"
          className={"lm-dialog " + (draft ? "lm-customise-dialog" : "lm-basket-dialog")}
          overlayClassName="lm-dialog-overlay"
          data-menu-brand={draft?.brand.id ?? brand?.id}
          style={
            { "--lm-accent": draft?.brand.accent ?? brand?.accent ?? "#951018" } as CSSProperties
          }
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const target = isVisibleFocusTarget(returnFocusRef.current)
              ? returnFocusRef.current
              : visibleBasketTrigger();
            target?.focus({ preventScroll: true });
          }}
        >
          {draft ? (
            <LaunchItemCustomiser
              key={draft.item.id + (draft.existing?.key ?? "new")}
              draft={draft}
              basketPicks={picks}
              onSave={savePick}
              onBack={() => {
                setDraft(null);
                setPicksOpen(!!draft.existing);
              }}
              error={saveError}
            />
          ) : (
            <div className="lm-basket-sheet-content">
              <div className="lm-dialog-heading">
                <MealDeckLogo
                  className="lm-basket-logo lm-basket-logo-dialog"
                  decorative
                  loading="lazy"
                />
                <span className="lm-eyebrow">Your MealDeck line-up</span>
                <DialogTitle className="lm-dialog-title" ref={basketHeadingRef} tabIndex={-1}>
                  Your basket <span>({quantity})</span>
                </DialogTitle>
                <DialogDescription className="lm-dialog-description">
                  {storageStatus === "session"
                    ? "Keep this page open: this browser couldn’t save your current basket."
                    : storageStatus === "checking"
                      ? "Checking your saved choices."
                      : "Your basket is saved for a maximum of 20 minutes per item."}{" "}
                  Confirm current prices and{" "}
                  fulfilment availability at checkout.
                </DialogDescription>
              </div>
              <div className="lm-basket-scroll">
                {orderMethod && quantity > 0 && (
                  <button type="button" className="lm-basket-plan" onClick={() => editBasketOptions()}>
                    <span>
                      <strong>{orderMethod === "pickup" ? "Collection" : orderMethod === "delivery" ? "Delivery" : "Kerbside"}</strong>
                      {later ? slots.includes(later)
                        ? scheduledDateLabel(later) + " · " + scheduledTimeLabel(later) + " UK time"
                        : "Time unavailable · choose again"
                        : advanceDay ? "Choose a time" : "As soon as possible"}
                    </span>
                    <u>Change</u>
                  </button>
                )}
                <LaunchBasket {...pickProps} />
                {suggestionsPanel}
              </div>
              <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
                {notice?.message ?? ""}
              </p>
              <div className="lm-dialog-bottom lm-basket-footer">
                {quantity > 0 && (
                  <div className="lm-basket-footer-total">
                    <span>Items subtotal</span>
                    <strong>{formatLaunchMenuPrice(basketPrice.itemsSubtotalPence)}</strong>
                  </div>
                )}
                {quantity > 0 && (
                  <Link
                    to="/checkout"
                    className="lm-primary"
                    onClick={proceedToCheckout}
                  >
                    Review &amp; checkout <ArrowRight size={18} aria-hidden="true" />
                  </Link>
                )}
                <button
                  type="button"
                  className={quantity > 0 ? "lm-basket-continue" : "lm-primary"}
                  onClick={() => {
                    setPicksOpen(false);
                    setNotice(null);
                  }}
                >
                  Keep exploring
                  <ArrowRight size={18} aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
