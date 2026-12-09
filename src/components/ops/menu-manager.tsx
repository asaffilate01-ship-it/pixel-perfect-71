import { useEffect, useId, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowDown,
  CheckCircle2,
  ChevronDown,
  Eye,
  EyeOff,
  FilePenLine,
  Plus,
  RefreshCcw,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { OpsRequestError, opsRpc } from "@/lib/mealdeck-ops-browser";
import type { OpsPermission } from "@/lib/mealdeck-ops-access";
import type { OpsMenuItem, OpsTaxonomy } from "@/lib/mealdeck-ops-types";
import { penceToPounds } from "@/lib/mealdeck-ops-math";
import {
  buildMenuMasterUpdateInput,
  verifyMenuMasterUpdateResult,
} from "@/lib/mealdeck-menu-master-update";
import {
  executeMenuAvailabilityChanges,
  filterMenuItems,
  menuBrandChoices,
  menuBulkTargets,
  menuCategoryChoices,
  menuDraftHasChanges,
  menuMasterChanged,
  menuProductDraft,
  menuVisibility,
  menuVisibilityCounts,
  parseOpsMenuItems,
  validateMenuProductDraft,
  UNASSIGNED_MENU_BRAND,
  type MenuBulkAction,
  type MenuFilters,
  type MenuProductDraft,
  type MenuVisibilityFilter,
} from "@/lib/mealdeck-menu-manager";
import { MenuKitchenRoute } from "./menu-kitchen-route";
import { ModifierPricesPanel } from "./modifier-prices-panel";
import { MenuCategoriesPanel } from "./menu-categories-panel";
import { FoodInformationPanel } from "./food-information-panel";
import { MenuProductCreation } from "./menu-product-creation";
import { MenuPublicationPanel } from "./menu-publication-panel";
import {
  readMenuPublicationContext,
  setMenuVisibilityChecked,
  type MenuPublicationContext,
} from "@/lib/mealdeck-menu-publication";
import { readMenuPublicationRecovery } from "@/lib/mealdeck-menu-publication-recovery";
import type { OpsMenuCategory } from "@/lib/mealdeck-ops-menu-structure";
import "./menu-manager.css";

type Props = {
  tenantId: string;
  locationId: string;
  staffUserId: string;
  can: (permission: OpsPermission) => boolean;
  canGlobal: (permission: OpsPermission) => boolean;
  reload: () => Promise<void>;
  notice: (message: string) => void;
  menu: OpsMenuItem[];
  taxonomy: OpsTaxonomy[];
  refreshing?: boolean;
  refreshVersion?: number;
  refreshError?: string;
  onDirtyChange?: (protectedEditor: boolean) => void;
};

const blankDraft = (): MenuProductDraft => ({
  name: "",
  description: "",
  price: "",
  active: false,
});
const blankFilters = (): MenuFilters => ({ query: "", brand: "", category: "", visibility: "all" });
const statusNames = { all: "All products", shown: "In stock", hidden: "Out of stock", inactive: "Inactive" };
const pageSize = 40;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const message = (reason: unknown) =>
  reason instanceof Error ? reason.message : "The change could not be saved. Please retry.";

function initialMenu(menu: unknown) {
  try {
    return { rows: parseOpsMenuItems(menu), error: "" };
  } catch (reason) {
    return { rows: [] as OpsMenuItem[], error: message(reason) };
  }
}

/** Each kitchen gets a fresh editor; late responses cannot update another scope. */
export function OpsMenuPanel(props: Props) {
  return (
    <MenuManager
      key={props.tenantId + ":" + props.locationId + ":" + props.staffUserId}
      {...props}
    />
  );
}

function MenuManager({
  menu,
  taxonomy: initialTaxonomy,
  tenantId,
  locationId,
  staffUserId,
  can,
  canGlobal,
  notice,
  refreshing = false,
  refreshVersion = 0,
  refreshError = "",
  onDirtyChange,
}: Props) {
  const id = useId();
  const [taxonomy, setTaxonomy] = useState(initialTaxonomy);
  const [initial] = useState(() => initialMenu(menu));
  const [rows, setRows] = useState(initial.rows);
  const [savedLoadError, setLoadError] = useState(initial.error);
  const [actionError, setActionError] = useState("");
  const [success, setSuccess] = useState("");
  const [feedbackArea, setFeedbackArea] = useState<"menu" | "editor" | "create">("menu");
  const [pending, setPending] = useState("");
  const [timedStock, setTimedStock] = useState<Record<string, string> | null>(null);
  const [routingBusy, setRoutingBusy] = useState(false);
  const [routingDirty, setRoutingDirty] = useState(false);
  const [publicationBusy, setPublicationBusy] = useState(false);
  const [publicationDirty, setPublicationDirty] = useState(false);
  const [creationBusy, setCreationBusy] = useState(false);
  const [creationDirty, setCreationDirty] = useState(false);
  const [visibilityUnconfirmed, setVisibilityUnconfirmed] = useState(false);
  const loadError = visibilityUnconfirmed
    ? "The kitchen availability result is unconfirmed. Refresh menu to read its saved setting before another change; this check will not repeat the write."
    : savedLoadError;
  const [publicationContext, setPublicationContext] = useState<MenuPublicationContext | null>(null);
  const [publicationVerified, setPublicationVerified] = useState(false);
  const [publicationRefresh, setPublicationRefresh] = useState(0);
  const [directItems, setDirectItems] = useState<Map<string, OpsMenuItem>>(() => new Map());
  const directItemsRef = useRef(directItems);
  directItemsRef.current = directItems;
  const [structureBusy, setStructureBusy] = useState(false);
  const [foodBusy, setFoodBusy] = useState(false);
  const [foodDirty, setFoodDirty] = useState(false);
  const [categoryDirty, setCategoryDirty] = useState(false);
  const [modifierDirty, setModifierDirty] = useState(false);
  const [foodReset, setFoodReset] = useState(0);
  const [filters, setFilters] = useState<MenuFilters>(blankFilters);
  const [limit, setLimit] = useState(pageSize);
  const [selected, setSelected] = useState<OpsMenuItem | null>(null);
  const [draft, setDraft] = useState<MenuProductDraft>(blankDraft);
  const [requestedItem, setRequestedItem] = useState<string | null>(null);
  const [focusEditor, setFocusEditor] = useState(0);
  const [createOpenVersion, setCreateOpenVersion] = useState(0);
  const [productReference, setProductReference] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [reviewedBatch, setReviewedBatch] = useState<{ action: MenuBulkAction; ids: Set<string> } | null>(null);
  const bulkAction = reviewedBatch?.action;
  const [batchReport, setBatchReport] = useState<{ id: string; name: string; brand: string; outcome: string }[]>([]);
  const [bulkProgress, setBulkProgress] = useState({ done: 0, total: 0 });
  const [confirmDeactivation, setConfirmDeactivation] = useState(false);
  const editorHeading = useRef<HTMLHeadingElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const resultHeading = useRef<HTMLParagraphElement>(null);
  const bulkReview = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  const actionLock = useRef(false);
  const dirtyHandler = useRef(onDirtyChange);
  dirtyHandler.current = onDirtyChange;
  const globalWrite = canGlobal("menu.write");
  const localWrite = can("menu.write");
  const busy =
    !!pending ||
    routingBusy ||
    structureBusy ||
    foodBusy ||
    publicationBusy ||
    creationBusy ||
    refreshing;
  const availableRows = [
    ...rows,
    ...[...directItems.values()].filter(
      (item) => !rows.some((row) => row.item_id === item.item_id),
    ),
  ];
  const listedCurrent = rows.find((item) => item.item_id === selected?.item_id);
  const directCurrent = selected ? directItems.get(selected.item_id) : null;
  const missingCurrent = !!selected && !listedCurrent && !directCurrent;
  const directUnverified = !!selected && !listedCurrent && !!directCurrent && !publicationVerified;
  const writable = !busy && !loadError && !refreshError && !missingCurrent && !directUnverified;
  // A failed refresh blocks writes, not the local draft. Keep the form usable
  // while staff recover their connection; save still requires a verified menu.
  const draftEditable = globalWrite && !busy;
  // Keep the selected editor mounted if a refreshed bounded list omits it.
  // Its retained text is a local draft; writes require a current authorised row.
  const current = listedCurrent ?? directCurrent ?? selected;
  const productDirty = !!selected && menuDraftHasChanges(draft, selected);
  const dirty = productDirty || foodDirty || publicationDirty || routingDirty;
  const changedElsewhere = !!current && !!selected && menuMasterChanged(selected, current);
  const protectedEditor =
    dirty || creationDirty || categoryDirty || modifierDirty || visibilityUnconfirmed || busy;
  const brands = menuBrandChoices(availableRows);
  const categories = menuCategoryChoices(availableRows, filters.brand);
  const matchingScope = filterMenuItems(availableRows, { ...filters, visibility: "all" });
  const counts = menuVisibilityCounts(matchingScope);
  const filtered = filters.visibility === "all"
    ? matchingScope
    : matchingScope.filter(item => menuVisibility(item) === filters.visibility);
  const soldOutProducts = availableRows.filter(item => menuVisibility(item) === "hidden");
  const soldOutBrands = menuBrandChoices(soldOutProducts);
  const shown = filtered.slice(0, limit);
  const selectedRows = availableRows.filter((item) => selectedIds.has(item.item_id));
  const bulkTargets = reviewedBatch ? menuBulkTargets(availableRows, reviewedBatch.ids, reviewedBatch.action) : [];
  const selectedCounts = menuVisibilityCounts(selectedRows);
  const shownIds = new Set(shown.map(item => item.item_id));
  const selectedInView = shown.filter(item => selectedIds.has(item.item_id)).length;
  const selectedOutsideView = selectedRows.length - selectedInView;
  const allShownSelected = shown.length > 0 && shown.every((item) => selectedIds.has(item.item_id));
  const hasFilters = !!(
    filters.query ||
    filters.brand ||
    filters.category ||
    filters.visibility !== "all"
  );

  useEffect(() => {
    let current = true;
    if (localWrite) {
      opsRpc<Record<string, string>>("mealdeck_ops_timed_stock", { p_tenant: tenantId, p_location: locationId })
        .then(holds => { if (current) setTimedStock(holds); })
        .catch(() => { if (current) setTimedStock(null); });
    }
    return () => { current = false; };
  }, [localWrite, tenantId, locationId, rows, refreshVersion]);

  useEffect(
    () => () => {
      generation.current++;
      dirtyHandler.current?.(false);
    },
    [],
  );
  useEffect(() => {
    onDirtyChange?.(protectedEditor);
  }, [onDirtyChange, protectedEditor]);
  useEffect(() => {
    const next = initialMenu(menu);
    if (next.error) setLoadError(next.error);
    else {
      setRows(next.rows);
      setLoadError("");
      setTaxonomy(initialTaxonomy);
    }
  }, [menu, initialTaxonomy]);
  useEffect(() => {
    try {
      const retained = readMenuPublicationRecovery(sessionStorage, {
        tenantId,
        locationId,
        actorId: staffUserId,
      });
      if (retained)
        void openProductById(retained.itemId).catch((reason) => setActionError(message(reason)));
    } catch (reason) {
      setActionError(message(reason));
    }
    // The manager is keyed by the authenticated staff member and kitchen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!focusEditor || !editorHeading.current) return;
    editorHeading.current.focus({ preventScroll: true });
    // On a single-column screen, "nearest" leaves only the heading at the
    // bottom edge, with every editable field still below the viewport.
    editorHeading.current.scrollIntoView({ block: "start", behavior: "auto" });
  }, [focusEditor]);
  useEffect(() => {
    if (bulkAction) bulkReview.current?.focus({ preventScroll: true });
  }, [bulkAction]);
  useEffect(() => {
    if (!protectedEditor) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [protectedEditor]);

  function setFilter<K extends keyof MenuFilters>(key: K, value: MenuFilters[K]) {
    setFilters((previous) => ({
      ...previous,
      [key]: value,
      ...(key === "brand" ? { category: "" } : {}),
    }));
    setLimit(pageSize);
  }

  function reviewSoldOut(brand: string) {
    setFilters({ ...blankFilters(), brand, visibility: "hidden" });
    setLimit(pageSize);
    setReviewedBatch(null);
    resultHeading.current?.focus({ preventScroll: true });
    resultHeading.current?.scrollIntoView({ block: "center", behavior: "auto" });
  }

  function selectProduct(item: OpsMenuItem) {
    setFoodReset((value) => value + 1);
    setFoodDirty(false);
    setPublicationDirty(false);
    setRoutingDirty(false);
    setPublicationContext(null);
    setPublicationVerified(false);
    setSelected(item);
    setDraft(menuProductDraft(item));
    setRequestedItem(null);
    setConfirmDeactivation(false);
    setActionError("");
    setFocusEditor((value) => value + 1);
  }

  function choose(item: OpsMenuItem) {
    if (busy) return;
    setFeedbackArea("editor");
    if (selected?.item_id === item.item_id) {
      setFocusEditor((value) => value + 1);
      return;
    }
    if (dirty) {
      setRequestedItem(item.item_id);
      setFocusEditor((value) => value + 1);
    } else selectProduct(item);
  }

  async function readMenu() {
    const next = parseOpsMenuItems(
      await opsRpc<unknown>("mealdeck_ops_menu_list", {
        p_tenant: tenantId,
        p_location: locationId,
      }),
    );
    const missing = [...directItemsRef.current.keys()].filter(
      (itemId) => !next.some((item) => item.item_id === itemId),
    );
    const details = await Promise.all(
      missing.map((itemId) => readMenuPublicationContext({ tenantId, locationId }, itemId)),
    );
    return [...next, ...details.map((detail) => detail.item)];
  }

  function publicationContextRead(next: MenuPublicationContext) {
    setDirectItems((previous) => new Map(previous).set(next.item.item_id, next.item));
    setRows((previous) =>
      previous.map((item) => (item.item_id === next.item.item_id ? next.item : item)),
    );
    if (selected?.item_id === next.item.item_id) {
      setPublicationContext(next);
      setPublicationVerified(true);
    }
  }

  async function openProductById(itemId: string) {
    if (!uuid.test(itemId)) throw new Error("Enter a valid saved product reference.");
    if (actionLock.current)
      throw new Error("Wait for the current menu request before opening another product.");
    actionLock.current = true;
    setPending("direct");
    const cycle = generation.current;
    try {
      const next = await readMenuPublicationContext({ tenantId, locationId }, itemId);
      if (cycle !== generation.current) return;
      setDirectItems((previous) => new Map(previous).set(itemId, next.item));
      setProductReference(itemId);
      setFilters({
        query: "",
        brand: next.item.brand_id ?? UNASSIGNED_MENU_BRAND,
        category: "",
        visibility: "all",
      });
      setLimit(pageSize);
      setFeedbackArea("editor");
      if (dirty) {
        if (selected?.item_id !== itemId) setRequestedItem(itemId);
        else {
          setPublicationContext(next);
          setPublicationVerified(true);
        }
        setFocusEditor((value) => value + 1);
      } else {
        selectProduct(next.item);
        setPublicationContext(next);
        setPublicationVerified(true);
      }
    } finally {
      if (cycle === generation.current) {
        actionLock.current = false;
        setPending("");
      }
    }
  }

  async function categorySaved(saved: OpsMenuCategory) {
    const previous = taxonomy.find((category) => category.category_id === saved.category_id);
    setTaxonomy((categories) =>
      [
        ...categories.filter((category) => category.category_id !== saved.category_id),
        ...(saved.active
          ? [
              {
                category_id: saved.category_id,
                category_name: saved.category_name,
                brand_id: saved.brand_id,
                brand_name: saved.brand_name,
              },
            ]
          : []),
      ].sort((a, b) =>
        `${a.brand_name} ${a.category_name}`.localeCompare(
          `${b.brand_name} ${b.category_name}`,
          "en-GB",
        ),
      ),
    );
    if (previous && previous.category_name !== saved.category_name)
      setFilters((currentFilters) =>
        currentFilters.category === previous.category_name
          ? { ...currentFilters, category: saved.category_name }
          : currentFilters,
      );
    const cycle = generation.current;
    try {
      const next = await readMenu();
      if (cycle === generation.current) {
        setRows(next);
        setLoadError("");
      }
    } catch {
      if (cycle === generation.current)
        setLoadError(
          "The category was saved, but the product list could not be refreshed. Reload the menu to continue.",
        );
    }
  }

  async function refresh(area: "menu" | "editor" | "create" = "menu") {
    if (actionLock.current || routingBusy) return;
    setFeedbackArea(area);
    actionLock.current = true;
    const cycle = generation.current;
    setPending("refresh");
    setActionError("");
    try {
      const next = await readMenu();
      if (cycle !== generation.current) return;
      setRows(next);
      setLoadError("");
      setVisibilityUnconfirmed(false);
    } catch (reason) {
      if (cycle === generation.current) setLoadError(message(reason));
    } finally {
      if (cycle === generation.current) {
        actionLock.current = false;
        setPending("");
      }
    }
  }

  // Refresh locally after a mutation so filters, position and unsaved edits survive.
  // A confirmed write followed by a failed read is never presented as a failed write.
  async function commit(
    action: string,
    work: () => Promise<string | void>,
    savedMessage: string,
    onConfirmed?: () => void,
  ) {
    if (actionLock.current || routingBusy || loadError) return;
    actionLock.current = true;
    const cycle = generation.current;
    let confirmed = false;
    setFeedbackArea(action === "save" ? "editor" : action === "create" ? "create" : "menu");
    setPending(action);
    setActionError("");
    setSuccess("");
    try {
      const newItemId = await work();
      if (cycle !== generation.current) return;
      confirmed = true;
      onConfirmed?.();
      setSuccess(savedMessage);
      const next = await readMenu();
      if (cycle !== generation.current) return;
      setRows(next);
      setLoadError("");
      if (newItemId && !dirty) {
        const added = next.find((item) => item.item_id === newItemId);
        if (added) {
          setFeedbackArea("editor");
          setFilters({
            query: "",
            brand: added.brand_id ?? UNASSIGNED_MENU_BRAND,
            category: "",
            visibility: "inactive",
          });
          setLimit(pageSize);
          selectProduct(added);
        }
      }
      notice(savedMessage);
    } catch (reason) {
      if (cycle !== generation.current) return;
      if (confirmed) {
        setLoadError(
          "Your change was saved, but the updated menu could not be loaded. Reload the menu to continue.",
        );
        notice(savedMessage);
      } else if (action === "create") {
        setLoadError(
          "The new product could not be confirmed. Reload the menu and check whether it was added before trying again.",
        );
        setActionError(message(reason));
      } else {
        if (
          action.startsWith("visibility:") &&
          !(
            reason instanceof OpsRequestError &&
            [
              "conflict",
              "invalid_transition",
              "unconfigured",
              "forbidden",
              "unauthenticated",
            ].includes(reason.code)
          )
        ) {
          setVisibilityUnconfirmed(true);
          setLoadError(
            "The kitchen availability result is unconfirmed. Refresh menu to read its saved setting before another change; this check will not repeat the write.",
          );
        }
        setActionError(message(reason));
      }
    } finally {
      if (cycle === generation.current) {
        actionLock.current = false;
        setPending("");
      }
    }
  }

  async function saveKitchenVisibility(itemId: string, visible: boolean) {
    const scope = { tenantId, locationId };
    let reviewed: MenuPublicationContext;
    try {
      reviewed = await readMenuPublicationContext(scope, itemId);
    } catch (error) {
      // Older installations have a kitchen-scoped, audited stock setter. Only
      // use it when the initial read reports that the publication RPC is absent.
      if (!(error instanceof OpsRequestError) ||
          error.missingFunction !== "mealdeck_ops_menu_publication_context") throw error;
      const params = { p_tenant: tenantId, p_location: locationId };
      const readItem = async () => parseOpsMenuItems(
        await opsRpc<unknown>("mealdeck_ops_menu_list", params),
      ).find(row => row.item_id === itemId);
      const before = await readItem();
      if (!before?.active || before.visible === visible)
        throw new OpsRequestError("conflict", "The kitchen menu setting changed. Refresh the menu before choosing another change.");
      const confirmed = await opsRpc<unknown>("mealdeck_ops_set_menu_visibility", {
        ...params, p_item: itemId, p_visible: visible,
      });
      if (confirmed !== true || (await readItem())?.visible !== visible)
        throw new Error("The saved stock setting could not be verified. Refresh the menu.");
      return true;
    }
    if (!reviewed.item.active || reviewed.item.visible === visible)
      throw new OpsRequestError("conflict", "The kitchen menu setting changed. Refresh the menu before choosing another change.");
    publicationContextRead(await setMenuVisibilityChecked(scope, reviewed, visible));
    return true;
  }

  async function holdStockToday(item: OpsMenuItem) {
    if (!localWrite || !writable || !item.active || !item.visible || !timedStock) return;
    await commit(`visibility:${item.item_id}`, async () => {
      let basis: string | null = null;
      try {
        const context = await readMenuPublicationContext({ tenantId, locationId }, item.item_id);
        if (!context.item.active || !context.item.visible)
          throw new OpsRequestError("conflict", "Stock changed. Refresh this menu before trying again.");
        basis = context.basis;
      } catch (error) {
        if (!(error instanceof OpsRequestError) ||
            error.missingFunction !== "mealdeck_ops_menu_publication_context") throw error;
      }
      const deadline = await opsRpc<string>("mealdeck_ops_hold_stock_today", {
        p_tenant: tenantId, p_location: locationId, p_item: item.item_id, p_basis: basis,
      });
      if (!Number.isFinite(Date.parse(deadline))) throw new Error("Refresh to confirm the stock hold.");
    }, `${item.item_name} is sold out until midnight UK time.`);
  }

  async function keepSoldOut(item: OpsMenuItem) {
    const until = timedStock?.[item.item_id];
    if (!localWrite || !writable || item.visible || !until) return;
    await commit(`visibility:${item.item_id}`, async () => {
      const confirmed = await opsRpc<boolean>("mealdeck_ops_keep_sold_out", {
        p_tenant: tenantId, p_location: locationId, p_item: item.item_id, p_expected_until: until,
      });
      if (confirmed !== true) throw new Error("Refresh to confirm the stock hold.");
    }, `${item.item_name} will stay sold out until staff put it back in stock.`);
  }

  async function toggleVisibility(item: OpsMenuItem) {
    if (!localWrite || !writable || !item.active) return;
    await commit(
      `visibility:${item.item_id}`,
      async () => { await saveKitchenVisibility(item.item_id, !item.visible); },
      item.visible
        ? `${item.item_name} is hidden from this kitchen's MealDeck menu.`
        : `${item.item_name} is shown in this kitchen's MealDeck menu settings.`,
    );
  }

  async function saveProduct(deactivationConfirmed = false) {
    if (!globalWrite || !selected || !current || !writable || changedElsewhere || !productDirty)
      return;
    setFeedbackArea("editor");
    const checked = validateMenuProductDraft(draft);
    if (!checked.valid) {
      setActionError(checked.message);
      return;
    }
    if (current.active && !checked.active && !deactivationConfirmed) {
      setConfirmDeactivation(true);
      return;
    }
    const baseline = selected;
    const cycle = generation.current;
    await commit(
      "save",
      async () => {
        const next = await readMenu();
        if (generation.current !== cycle)
          throw new Error("The selected kitchen changed. Reload its menu.");
        const latest = next.find((item) => item.item_id === baseline.item_id);
        if (!latest) {
          setRows(next);
          throw new Error("This product is no longer available to edit.");
        }
        if (menuMasterChanged(baseline, latest)) {
          setRows(next);
          throw new Error(
            "This product changed on another screen. Review its latest saved values before editing again.",
          );
        }
        const request = buildMenuMasterUpdateInput(tenantId, latest, {
          name: checked.name,
          description: checked.description,
          pricePence: checked.pricePence,
          active: checked.active,
        });
        const saved = await opsRpc<unknown>("mealdeck_ops_update_menu_item_checked", request);
        verifyMenuMasterUpdateResult(request, saved);
      },
      `${checked.name} saved.`,
      () => {
        const saved = {
          ...baseline,
          item_name: checked.name,
          description: checked.description,
          price_pence: checked.pricePence,
          active: checked.active,
        };
        setSelected(saved);
        setDraft(menuProductDraft(saved));
        setConfirmDeactivation(false);
      },
    );
  }

  function reviewBatch(action: MenuBulkAction) {
    const targets = menuBulkTargets(selectedRows, selectedIds, action);
    setReviewedBatch({ action, ids: new Set(targets.map(item => item.item_id)) });
  }

  function toggleSelected(itemId: string) {
    if (busy) return;
    setReviewedBatch(null);
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  }

  async function applyBulk() {
    if (!bulkAction || !writable || actionLock.current) return;
    if (bulkAction === "deactivate" ? !globalWrite : !localWrite) return;
    setFeedbackArea("menu");
    const action = bulkAction;
    // A fresh read may shrink the reviewed set, but must never add a product.
    const requested = new Set(bulkTargets.map(item => item.item_id));
    const cycle = generation.current;
    actionLock.current = true;
    setPending("bulk");
    setBatchReport([]);
    setActionError("");
    setSuccess("");
    setBulkProgress({ done: 0, total: bulkTargets.length });
    const { completed, skipped, failure, stoppedAt, cancelled } = await executeMenuAvailabilityChanges({
      action,
      selectedIds: requested,
      isCurrent: () => cycle === generation.current,
      onProgress: (done, total) => setBulkProgress({ done, total }),
      transport: {
        read: readMenu,
        setVisibility: saveKitchenVisibility,
        updateProduct: async (item, expected) => {
          const request = buildMenuMasterUpdateInput(tenantId, expected, {
            name: item.item_name,
            description: item.description,
            pricePence: item.price_pence,
            active: false,
          });
          const saved = await opsRpc<unknown>("mealdeck_ops_update_menu_item_checked", request);
          return verifyMenuMasterUpdateResult(request, saved);
        },
      },
    });
    if (cancelled) return;
    if (cycle !== generation.current) return;
    try {
      const next = await readMenu();
      if (cycle !== generation.current) return;
      setRows(next);
      setLoadError("");
    } catch {
      if (cycle !== generation.current) return;
      setLoadError(
        "The updated menu could not be loaded. Reload it to verify these changes before continuing.",
      );
    } finally {
      if (cycle === generation.current) {
        actionLock.current = false;
        setPending("");
        setReviewedBatch(null);
        setSelectedIds(
          (previous) =>
            new Set(
              [...previous].filter((itemId) => !completed.has(itemId) && !skipped.has(itemId)),
            ),
        );
        const savedMessage = completed.size
          ? `${completed.size} ${completed.size === 1 ? "product" : "products"} ${action === "deactivate" ? "deactivated across MealDeck menus" : action === "hide" ? "hidden from this kitchen" : "restored to this kitchen's menu settings"}.`
          : failure
            ? ""
            : "No changes were needed for the selected products.";
        if (savedMessage) {
          setSuccess(savedMessage);
          notice(savedMessage);
        }
        if (failure) {
          setBatchReport(bulkTargets.map(item => {
            let outcome = "Not started";
            if (completed.has(item.item_id)) outcome = "Confirmed";
            else if (skipped.has(item.item_id)) outcome = "Skipped after recheck";
            else if (item.item_id === stoppedAt) outcome = "Needs review";
            return { id: item.item_id, name: item.item_name, brand: item.brand_name ?? "Unassigned brand", outcome };
          }));
          setActionError(`Bulk update stopped. ${failure}`);
        }
      }
    }
  }

  function openCreate() {
    setCreateOpenVersion((value) => value + 1);
  }

  const feedback = (
    <>
      {success && (
        <p role="status" className="md-menu-success">
          <CheckCircle2 className="size-5 shrink-0" aria-hidden="true" />
          {success}
        </p>
      )}
      {loadError && (
        <div role="alert" className="md-menu-error">
          <AlertCircle className="size-5 shrink-0" aria-hidden="true" />
          <div>
            <p>{loadError}</p>
            {feedbackArea === "editor" && current && globalWrite && (
              <p className="mt-2">
                You can keep editing your draft. Reload the saved menu before saving changes.
              </p>
            )}
            <button
              type="button"
              className="md-ops-button md-ops-secondary mt-3"
              disabled={busy}
              onClick={() => void refresh(feedbackArea)}
            >
              {pending === "refresh" ? "Reloading…" : "Reload saved menu"}
            </button>
          </div>
        </div>
      )}
      {actionError && (
        <p role="alert" className="md-menu-error">
          <AlertCircle className="size-5 shrink-0" aria-hidden="true" />
          {actionError}
        </p>
      )}
    </>
  );

  return (
    <div className="md-menu-manager">
      <section className="md-ops-card md-menu-heading" aria-labelledby={id + "-heading"}>
        <div>
          <p className="md-menu-eyebrow">Kitchen menu</p>
          <h2 id={id + "-heading"}>Brand menus</h2>
          <p className="md-ops-muted">
            Manage products, categories and add-ons. Keep names, prices and availability current.
          </p>
        </div>
        <div className="md-menu-heading-actions">
          <a href={"#" + id + "-categories"} className="md-ops-button md-ops-secondary">
            Categories
          </a>
          <a href={"#" + id + "-modifiers"} className="md-ops-button md-ops-secondary">
            Add-ons
          </a>
          <button
            type="button"
            className="md-ops-button md-ops-secondary"
            disabled={busy}
            onClick={() => void refresh()}
          >
            <RefreshCcw
              className={pending === "refresh" ? "size-4 motion-safe:animate-spin" : "size-4"}
              aria-hidden="true"
            />
            {pending === "refresh" ? "Refreshing…" : "Refresh menu"}
          </button>
          {globalWrite && (
            <button
              type="button"
              className="md-ops-button md-ops-primary"
              disabled={busy}
              onClick={openCreate}
            >
              <Plus className="size-4" aria-hidden="true" /> Add product
            </button>
          )}
        </div>
      </section>

      {!(feedbackArea === "editor" && current) && feedback}
      {soldOutProducts.length > 0 && !loadError && !refreshError && (
        <section className="md-menu-stock-review md-ops-card" aria-labelledby={id + "-sold-out"}>
          <div className="md-menu-stock-review-head">
            <div>
              <h3 id={id + "-sold-out"}>{soldOutProducts.length} {soldOutProducts.length === 1 ? "product" : "products"} out of stock</h3>
              <p>Across the menus loaded for this kitchen.</p>
            </div>
            <button type="button" className="md-ops-button md-ops-secondary"
              disabled={busy} onClick={() => reviewSoldOut("")}>
              Review all sold-out products
            </button>
          </div>
          {soldOutBrands.length > 1 && (
            <div className="md-menu-stock-brands" role="group" aria-label="Review sold-out products by brand">
              {soldOutBrands.map(brand => (
                <button key={brand.id} type="button" className="md-menu-status-filter"
                  disabled={busy} onClick={() => reviewSoldOut(brand.id)}
                  aria-label={`Review ${brand.count} sold out from ${brand.name}`}>
                  {brand.name} <span>{brand.count}</span>
                </button>
              ))}
            </div>
          )}
        </section>
      )}
      {batchReport.length > 0 && (
        <section className="md-ops-card md-menu-batch-report" aria-labelledby={id + "-batch-report"}>
          <h3 id={id + "-batch-report"}>Interrupted stock update</h3>
          <p>{batchReport.filter(row => row.outcome === "Confirmed").length} of {batchReport.length} reviewed changes confirmed.</p>
          <details>
            <summary>Review results by product</summary>
            <ul>
              {batchReport.map(row => (
                <li key={row.id}>
                  <div><strong>{row.name}</strong><small>{row.brand}</small></div>
                  <span>{row.outcome}</span>
                </li>
              ))}
            </ul>
          </details>
          <button type="button" className="md-menu-reset" onClick={() => setBatchReport([])}>Dismiss results</button>
        </section>
      )}
      <details className="md-ops-card p-4">
        <summary className="min-h-11 cursor-pointer font-semibold">
          Open a saved product reference
        </summary>
        <p className="mt-2 text-sm md-ops-muted">
          Use the reference from a confirmed creation to open a product directly, including one
          outside the loaded product list.
        </p>
        <form
          className="mt-3 space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy) return;
            void openProductById(productReference.trim()).catch((reason) =>
              setActionError(message(reason)),
            );
          }}
        >
          <label className="block text-sm font-semibold" htmlFor={id + "-reference"}>
            Saved product reference
          </label>
          <input
            id={id + "-reference"}
            className="md-ops-field"
            value={productReference}
            maxLength={36}
            disabled={busy}
            onChange={(event) => setProductReference(event.target.value)}
          />
          <button
            type="submit"
            className="md-ops-button md-ops-secondary"
            disabled={busy || !uuid.test(productReference.trim())}
          >
            Open product by reference
          </button>
        </form>
      </details>

      <div className="md-menu-layout">
        <section
          className="md-ops-card md-menu-browser"
          aria-label="Find menu products"
          aria-busy={pending === "refresh"}
        >
          <div className="md-menu-search">
            <label htmlFor={id + "-search"}>Search products</label>
            <div>
              <Search className="size-4" aria-hidden="true" />
              <input
                ref={searchInput}
                id={id + "-search"}
                type="search"
                value={filters.query}
                onChange={(event) => setFilter("query", event.target.value)}
                className="md-ops-field"
                placeholder="Dish, brand or ingredient in the description…"
              />
            </div>
          </div>
          <div className="md-menu-selects">
            <label htmlFor={id + "-brand"}>
              Brand
              <select
                id={id + "-brand"}
                className="md-ops-field"
                value={filters.brand}
                onChange={(event) => setFilter("brand", event.target.value)}
              >
                <option value="">All brands ({availableRows.length})</option>
                {brands.map((brand) => (
                  <option key={brand.id} value={brand.id}>
                    {brand.name} ({brand.count})
                  </option>
                ))}
              </select>
            </label>
            <label htmlFor={id + "-category"}>
              Category
              <select
                id={id + "-category"}
                className="md-ops-field"
                value={filters.category}
                onChange={(event) => setFilter("category", event.target.value)}
              >
                <option value="">All categories</option>
                {categories.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="md-menu-filter-row" role="group" aria-label="Filter by saved menu status">
            {(Object.keys(statusNames) as MenuVisibilityFilter[]).map((status) => (
              <button
                key={status}
                type="button"
                className="md-menu-status-filter"
                aria-pressed={filters.visibility === status}
                onClick={() => setFilter("visibility", status)}
              >
                {statusNames[status]} <span>{counts[status]}</span>
              </button>
            ))}
          </div>
          <div className="md-menu-result-line">
            <p ref={resultHeading} tabIndex={-1} role="status">
              {filtered.length} {filtered.length === 1 ? "product" : "products"}
              {hasFilters ? ` of ${availableRows.length}` : ""}
            </p>
            {hasFilters && (
              <button
                type="button"
                className="md-menu-reset"
                onClick={() => {
                  setFilters(blankFilters());
                  setLimit(pageSize);
                  searchInput.current?.focus();
                }}
              >
                <X className="size-4" aria-hidden="true" /> Clear filters
              </button>
            )}
          </div>
          {(localWrite || globalWrite) && shown.length > 0 && (
            <label className="md-menu-select-page">
              <input
                type="checkbox"
                checked={allShownSelected}
                disabled={busy}
                onChange={() => {
                  setReviewedBatch(null);
                  setSelectedIds((previous) => {
                    const next = new Set(previous);
                    for (const item of shown) {
                      if (allShownSelected) next.delete(item.item_id);
                      else next.add(item.item_id);
                    }
                    return next;
                  });
                }}
              />{" "}
              Select these {shown.length} products
            </label>
          )}
          {selectedRows.length > 0 && (
            <div className="md-menu-bulk">
              <div className="md-menu-bulk-top">
                <strong>{selectedRows.length} selected{selectedOutsideView > 0 && ` · ${selectedOutsideView} outside this view`}</strong>
                <button
                  type="button"
                  className="md-menu-reset"
                  disabled={busy}
                  onClick={() => {
                    setSelectedIds(new Set());
                    setReviewedBatch(null);
                  }}
                >
                  Clear selection
                </button>
              </div>
              <details className="md-menu-selection">
                <summary>Review selected products</summary>
                <ul aria-label="Selected products">
                  {selectedRows.map(item => (
                    <li key={item.item_id}>
                      <div>
                        <strong>{item.item_name}</strong>
                        <small>{item.brand_name ?? "Unassigned brand"} · {statusNames[menuVisibility(item)]}
                          {!shownIds.has(item.item_id) && " · Outside this view"}
                        </small>
                      </div>
                      <button type="button" className="md-menu-reset" disabled={busy}
                        aria-label={`Remove ${item.item_name} from ${item.brand_name ?? "the menu"} from selection`}
                        onClick={() => toggleSelected(item.item_id)}>Remove</button>
                    </li>
                  ))}
                </ul>
                {selectedOutsideView > 0 && selectedInView > 0 && (
                  <button type="button" className="md-menu-reset" disabled={busy}
                    onClick={() => {
                      setReviewedBatch(null);
                      setSelectedIds(new Set(shown.filter(item => selectedIds.has(item.item_id)).map(item => item.item_id)));
                    }}>Keep only the {selectedInView} in this view</button>
                )}
              </details>
              <div className="md-menu-button-row">
                {localWrite && (
                  <>
                    <button
                      type="button"
                      className="md-ops-button md-ops-secondary"
                      disabled={!writable || selectedCounts.shown === 0}
                      onClick={() => reviewBatch("hide")}
                    >
                      Mark out of stock
                    </button>
                    <button
                      type="button"
                      className="md-ops-button md-ops-secondary"
                      disabled={!writable || selectedCounts.hidden === 0}
                      onClick={() => reviewBatch("restore")}
                    >
                      Mark back in stock
                    </button>
                  </>
                )}
                {globalWrite && (
                  <button
                    type="button"
                    className="md-ops-button md-ops-secondary"
                    disabled={!writable || selectedCounts.hidden + selectedCounts.shown === 0}
                    onClick={() => reviewBatch("deactivate")}
                  >
                    Deactivate across all menus
                  </button>
                )}
              </div>
              {bulkAction && (
                <div
                  ref={bulkReview}
                  tabIndex={-1}
                  className="md-menu-review"
                  role="region"
                  aria-label="Confirm menu availability changes"
                >
                  <h3>
                    {bulkAction === "deactivate"
                      ? "Deactivate across every MealDeck kitchen?"
                      : bulkAction === "hide"
                        ? "Mark these products out of stock?"
                        : "Mark these products back in stock?"}
                  </h3>
                  <p>
                    {bulkTargets.length}{" "}
                    {bulkTargets.length === 1 ? "product needs" : "products need"} this change.{" "}
                    {bulkAction === "deactivate"
                      ? "They will be inactive across MealDeck menus until reviewed and reactivated."
                      : "This changes the current kitchen’s MealDeck visibility only. Inactive products stay inactive."}
                  </p>
                  {bulkTargets.length > 0 && (
                    <details>
                      <summary>Review the {bulkTargets.length} products</summary>
                      <ul>
                        {bulkTargets.map((item) => (
                          <li key={item.item_id}>
                            {item.brand_name ?? "Unassigned brand"} · {item.item_name}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  <div className="md-menu-button-row">
                    <button
                      type="button"
                      className="md-ops-button md-ops-secondary"
                      disabled={busy}
                      onClick={() => setReviewedBatch(null)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="md-ops-button md-ops-primary"
                      disabled={!writable || bulkTargets.length === 0}
                      onClick={() => void applyBulk()}
                    >
                      {bulkAction === "deactivate"
                        ? "Confirm deactivation"
                        : bulkAction === "hide"
                          ? "Confirm out of stock"
                          : "Confirm back in stock"}
                    </button>
                  </div>
                </div>
              )}
              {pending === "bulk" && (
                <p role="status" className="md-menu-bulk-progress">
                  Saving availability · {bulkProgress.done} of {bulkProgress.total} changes
                  confirmed…
                </p>
              )}
            </div>
          )}
          <ul className="md-menu-product-list" aria-label="Products in this kitchen">
            {shown.map((item) => {
              const status = menuVisibility(item);
              const scheduledReturn = timedStock?.[item.item_id];
              return (
                <li
                  key={item.item_id}
                  className={
                    selected?.item_id === item.item_id
                      ? "md-menu-product is-selected"
                      : "md-menu-product"
                  }
                >
                  {(localWrite || globalWrite) && (
                    <label className="md-menu-product-select">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(item.item_id)}
                        disabled={busy}
                        aria-label={`Select ${item.item_name} from ${item.brand_name ?? "the menu"}`}
                        onChange={() => toggleSelected(item.item_id)}
                      />
                    </label>
                  )}
                  <div className="md-menu-product-body">
                    <p className="md-menu-product-brand">
                      {item.brand_name ?? "Unassigned brand"} <span>· {item.category_name}</span>
                    </p>
                    <h3>{item.item_name}</h3>
                    <div className="md-menu-product-meta">
                      <span className="md-menu-price">
                        {penceToPounds(item.location_price_pence)}
                      </span>
                      <span className={`md-menu-badge md-menu-badge-${status}`}>
                        {status === "shown" ? (
                          <Eye aria-hidden="true" />
                        ) : status === "hidden" ? (
                          <EyeOff aria-hidden="true" />
                        ) : (
                          <FilePenLine aria-hidden="true" />
                        )}
                        {statusNames[status]}
                      </span>
                    </div>
                    {!item.visible && scheduledReturn && (
                      <p className="md-menu-override">Scheduled return · {new Intl.DateTimeFormat("en-GB", {
                        timeZone: "Europe/London", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
                      }).format(new Date(scheduledReturn))} UK</p>
                    )}
                    {item.location_price_pence !== item.price_pence && (
                      <p className="md-menu-override">
                        Kitchen price override · base {penceToPounds(item.price_pence)}
                      </p>
                    )}
                  </div>
                  <div className="md-menu-product-actions">
                    <button
                      type="button"
                      className="md-ops-button md-ops-secondary"
                      disabled={busy}
                      onClick={() => choose(item)}
                      aria-label={`${globalWrite ? "Edit" : "View"} ${item.item_name} from ${item.brand_name ?? "the menu"}`}
                      aria-controls={id + "-editor"}
                      aria-current={selected?.item_id === item.item_id ? "true" : undefined}
                    >
                      {globalWrite ? "Edit" : "View"}
                    </button>
                    {localWrite && item.active && (
                      <button
                        type="button"
                        className="md-ops-button md-ops-secondary md-menu-availability-action"
                        disabled={!writable}
                        onClick={() => void toggleVisibility(item)}
                        aria-label={`${item.visible ? "Mark out of stock" : "Mark back in stock"}: ${item.item_name} in this kitchen`}
                      >
                        {pending === `visibility:${item.item_id}`
                          ? "Saving…"
                          : item.visible
                            ? (timedStock ? "Sold out indefinitely" : "Out of stock")
                            : "Back in stock"}
                      </button>
                    )}
                    {localWrite && item.active && !item.visible && timedStock?.[item.item_id] && (
                      <button type="button" className="md-ops-button md-ops-secondary"
                        disabled={!writable} onClick={() => void keepSoldOut(item)}
                        aria-label={`Keep ${item.item_name} sold out indefinitely`}>
                        Keep sold out
                      </button>
                    )}
                    {localWrite && item.active && item.visible && timedStock && (
                      <button type="button" className="md-ops-button md-ops-secondary"
                        disabled={!writable} onClick={() => void holdStockToday(item)}
                        aria-label={`Mark ${item.item_name} sold out until midnight UK time`}>
                        Sold out today
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {filtered.length === 0 && (
            <div className="md-menu-empty">
              <SlidersHorizontal className="size-6" aria-hidden="true" />
              <h3>
                {availableRows.length ? "No products match these filters" : "No saved products yet"}
              </h3>
              <p>
                {availableRows.length
                  ? "Try another brand, category or search term."
                  : globalWrite
                    ? "Add a product to an approved brand and category to start its kitchen setup."
                    : "Ask a menu manager to add products to this kitchen."}
              </p>
            </div>
          )}
          {shown.length < filtered.length && (
            <button
              type="button"
              className="md-ops-button md-ops-secondary md-menu-more"
              onClick={() => setLimit((value) => value + pageSize)}
            >
              <ChevronDown className="size-4" aria-hidden="true" /> Show{" "}
              {Math.min(pageSize, filtered.length - shown.length)} more · {shown.length} of{" "}
              {filtered.length}
            </button>
          )}
          <p className="md-menu-setting-note">
            These stock settings apply to this kitchen. An in-stock dish also needs an active category
            and an open kitchen before customers can order it.
          </p>
        </section>

        <div className="md-menu-editor-column">
          <section
            className="md-ops-card md-menu-editor"
            id={id + "-editor"}
            aria-labelledby={id + "-editor-heading"}
          >
            <div className="md-menu-editor-top">
              <p className="md-menu-eyebrow">Product details</p>
              {dirty && <span className="md-menu-unsaved">Unsaved changes</span>}
              {current && (
                <button
                  type="button"
                  className="md-ops-button md-ops-secondary md-menu-editor-back"
                  onClick={() => {
                    setFeedbackArea("menu");
                    resultHeading.current?.focus({ preventScroll: true });
                    resultHeading.current?.scrollIntoView({ block: "start", behavior: "auto" });
                  }}
                >
                  <ArrowLeft className="size-4" aria-hidden="true" /> Back to products
                </button>
              )}
            </div>
            <h2 ref={editorHeading} tabIndex={-1} id={id + "-editor-heading"}>
              {current
                ? current.item_name
                : selected
                  ? "Product no longer available"
                  : "Choose a product"}
            </h2>
            {!current ? (
              <p className="md-ops-muted mt-3">
                {selected
                  ? "Refresh the menu or choose another product. Your draft has not been saved."
                  : "Select Edit beside a dish to review its price, description, allergens and kitchen preparation."}
              </p>
            ) : (
              <>
                <p className="md-menu-product-brand mt-2">
                  {current.brand_name ?? "Unassigned brand"} · {current.category_name}
                </p>
                {(missingCurrent || directUnverified) && (
                  <p role="alert" className="md-menu-review">
                    This product needs a current direct detail check. Your last loaded details and
                    draft are retained. Reload its publication details to verify access before
                    saving.
                  </p>
                )}
                {requestedItem && (
                  <div className="md-menu-review" role="alert">
                    <p>Keep or discard your changes before opening another product.</p>
                    <div className="md-menu-button-row">
                      <button
                        type="button"
                        className="md-ops-button md-ops-secondary"
                        disabled={busy}
                        onClick={() => setRequestedItem(null)}
                      >
                        Keep editing
                      </button>
                      <button
                        type="button"
                        className="md-ops-button md-ops-secondary"
                        disabled={busy}
                        onClick={() => {
                          if (busy || actionLock.current) return;
                          const next = availableRows.find((item) => item.item_id === requestedItem);
                          if (next) selectProduct(next);
                          else setRequestedItem(null);
                        }}
                      >
                        Discard and open product
                      </button>
                    </div>
                  </div>
                )}
                {changedElsewhere && (
                  <div className="md-menu-review" role="alert">
                    <p>
                      This product changed on another screen. Its saved base price is now{" "}
                      {penceToPounds(current.price_pence)}.
                    </p>
                    <button
                      type="button"
                      className="md-ops-button md-ops-secondary mt-3"
                      disabled={busy}
                      onClick={() => selectProduct(current)}
                    >
                      Discard edits and load latest values
                    </button>
                  </div>
                )}
                <div className="md-menu-saved-prices">
                  <div>
                    <span>Saved base price</span>
                    <strong>{penceToPounds(current.price_pence)}</strong>
                  </div>
                  <div>
                    <span>This kitchen</span>
                    <strong>{penceToPounds(current.location_price_pence)}</strong>
                  </div>
                </div>
                <p className="md-menu-scope-note">
                  Names, descriptions, base prices and active status are shared across MealDeck
                  kitchens.
                  {!globalWrite ? " Your role can view these details but cannot edit them." : ""}
                </p>
                {current.location_price_pence !== current.price_pence && (
                  <p className="md-menu-review">
                    This kitchen has its own price override. Changing the base price keeps that
                    override.
                  </p>
                )}
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void saveProduct();
                  }}
                  className="md-menu-product-form"
                >
                  <fieldset disabled={!draftEditable}>
                    <label htmlFor={id + "-name"}>
                      Product name
                      <input
                        id={id + "-name"}
                        className="md-ops-field"
                        value={draft.name}
                        maxLength={140}
                        required
                        onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                      />
                    </label>
                    <label htmlFor={id + "-description"}>
                      Description
                      <textarea
                        id={id + "-description"}
                        className="md-ops-field"
                        value={draft.description}
                        maxLength={2000}
                        rows={3}
                        onChange={(event) =>
                          setDraft({ ...draft, description: event.target.value })
                        }
                      />
                    </label>
                    <label htmlFor={id + "-price"}>
                      Base price (£)
                      <input
                        id={id + "-price"}
                        className="md-ops-field"
                        inputMode="decimal"
                        value={draft.price}
                        required
                        onChange={(event) => setDraft({ ...draft, price: event.target.value })}
                      />
                    </label>
                    <label className="md-menu-active-check">
                      <input
                        type="checkbox"
                        checked={draft.active}
                        onChange={(event) => setDraft({ ...draft, active: event.target.checked })}
                      />
                      <span>
                        Active product
                        <small>
                          Inactive products cannot be ordered. Kitchen visibility is managed
                          separately.
                        </small>
                      </span>
                    </label>
                  </fieldset>
                  <div className="md-menu-allergens">
                    <h3>Recorded allergens</h3>
                    <p>
                      {current.allergens.length
                        ? current.allergens.join(", ")
                        : "No allergens recorded. Check the recipe and supplier information before activation."}
                    </p>
                  </div>
                  {globalWrite && (
                    <div className="md-menu-save-row">
                      <button
                        type="submit"
                        className="md-ops-button md-ops-primary"
                        disabled={!writable || !productDirty || changedElsewhere}
                      >
                        {pending === "save" ? "Saving…" : "Save product"}
                      </button>
                      {dirty && (
                        <button
                          type="button"
                          className="md-ops-button md-ops-secondary"
                          disabled={busy}
                          onClick={() => selectProduct(current)}
                        >
                          Discard changes
                        </button>
                      )}
                    </div>
                  )}
                  {feedbackArea === "editor" && (success || loadError || actionError) && (
                    <div className="md-menu-editor-feedback">{feedback}</div>
                  )}
                  {confirmDeactivation && !draft.active && current.active && (
                    <div className="md-menu-review" role="alert">
                      <h3>Deactivate {current.item_name} across all MealDeck menus?</h3>
                      <p>
                        This product will be inactive at every MealDeck kitchen. Your other edits in
                        this form will also be saved.
                      </p>
                      <div className="md-menu-button-row">
                        <button
                          type="button"
                          className="md-ops-button md-ops-secondary"
                          disabled={busy}
                          onClick={() => setConfirmDeactivation(false)}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="md-ops-button md-ops-primary"
                          disabled={!writable || changedElsewhere}
                          onClick={() => void saveProduct(true)}
                        >
                          Deactivate and save
                        </button>
                      </div>
                    </div>
                  )}
                </form>
                <div className="mt-5">
                  <MenuKitchenRoute
                    key={current.item_id + ":" + foodReset}
                    tenantId={tenantId}
                    locationId={locationId}
                    itemId={current.item_id}
                    context={
                      publicationContext?.item.item_id === current.item_id
                        ? publicationContext
                        : null
                    }
                    disabled={
                      !!pending ||
                      foodBusy ||
                      publicationBusy ||
                      creationBusy ||
                      structureBusy ||
                      !!loadError ||
                      refreshing ||
                      !!refreshError ||
                      missingCurrent ||
                      foodDirty ||
                      publicationDirty
                    }
                    canWrite={localWrite}
                    canActivate={globalWrite}
                    onContext={(next) => {
                      publicationContextRead(next);
                      setPublicationRefresh((value) => value + 1);
                    }}
                    onBusyChange={setRoutingBusy}
                    onDirtyChange={setRoutingDirty}
                  />
                </div>
                <FoodInformationPanel
                  key={"food:" + current.item_id + ":" + foodReset}
                  tenantId={tenantId}
                  locationId={locationId}
                  itemId={current.item_id}
                  sourceVersion={JSON.stringify([
                    current.item_name,
                    current.description,
                    current.allergens,
                  ])}
                  refreshVersion={refreshVersion}
                  canEdit={globalWrite}
                  disabled={
                    !!pending ||
                    routingBusy ||
                    publicationBusy ||
                    creationBusy ||
                    structureBusy ||
                    !!loadError ||
                    refreshing ||
                    !!refreshError ||
                    missingCurrent ||
                    publicationDirty
                  }
                  onSaved={() => setPublicationRefresh((value) => value + 1)}
                  onBusyChange={setFoodBusy}
                  onDirtyChange={setFoodDirty}
                />
                <MenuPublicationPanel
                  key={"publication:" + current.item_id + ":" + foodReset}
                  tenantId={tenantId}
                  locationId={locationId}
                  staffUserId={staffUserId}
                  itemId={current.item_id}
                  canPublish={globalWrite}
                  disabled={
                    !!pending ||
                    routingBusy ||
                    foodBusy ||
                    creationBusy ||
                    structureBusy ||
                    !!loadError ||
                    refreshing ||
                    !!refreshError ||
                    missingCurrent ||
                    productDirty ||
                    foodDirty ||
                    routingDirty
                  }
                  sourceVersion={JSON.stringify([
                    current.item_name,
                    current.description,
                    current.price_pence,
                    current.location_price_pence,
                    current.active,
                    current.visible,
                    current.allergens,
                  ])}
                  refreshVersion={JSON.stringify([refreshVersion, publicationRefresh])}
                  onContext={publicationContextRead}
                  onVerifiedChange={setPublicationVerified}
                  onSaved={(saved) =>
                    notice(
                      `Product ${saved.action === "publish" ? "publication" : "withdrawal"} confirmed at revision ${saved.revision}.`,
                    )
                  }
                  onOpenPending={openProductById}
                  onBusyChange={setPublicationBusy}
                  onDirtyChange={setPublicationDirty}
                />
                <a href={"#" + id + "-modifiers"} className="md-menu-modifier-link">
                  <ArrowDown className="size-4" aria-hidden="true" /> Manage add-ons and upgrades
                </a>
              </>
            )}
          </section>

          <MenuProductCreation
            tenantId={tenantId}
            locationId={locationId}
            staffUserId={staffUserId}
            canWrite={globalWrite}
            disabled={
              !!pending ||
              routingBusy ||
              structureBusy ||
              foodBusy ||
              publicationBusy ||
              publicationDirty ||
              !!loadError ||
              refreshing ||
              !!refreshError
            }
            openVersion={createOpenVersion}
            refreshVersion={refreshVersion}
            onCreated={openProductById}
            onDirtyChange={setCreationDirty}
            onBusyChange={setCreationBusy}
          />
        </div>
      </div>
      <div id={id + "-categories"} className="md-menu-modifiers">
        <MenuCategoriesPanel
          key={tenantId}
          tenantId={tenantId}
          canRead={canGlobal("menu.read")}
          canWrite={globalWrite}
          disabled={busy || !!refreshError}
          onBusyChange={setStructureBusy}
          onDirtyChange={setCategoryDirty}
          onSaved={categorySaved}
        />
      </div>
      <div id={id + "-modifiers"} className="md-menu-modifiers">
        <ModifierPricesPanel
          key={tenantId}
          tenantId={tenantId}
          canRead={canGlobal("menu.read")}
          canWrite={globalWrite}
          disabled={busy || !!refreshError}
          onBusyChange={setStructureBusy}
          onDirtyChange={setModifierDirty}
        />
      </div>
    </div>
  );
}
