/** Disposable browser-only ledger. This module never connects to a real service. */
import {
  emptyFoodDocument,
  type OpsFoodInformation,
} from "../../../src/lib/mealdeck-food-information";
import type {
  FoodReviewHistoryEntry,
  FoodReviewSource,
} from "../../../src/lib/mealdeck-food-review-history";
import type { OpsMenuItem } from "../../../src/lib/mealdeck-ops-types";
import type { MealDeckPublicMenuSnapshot } from "../../../src/lib/mealdeck-public-menu";
import type {
  MenuCreateDocument,
  MenuCreateRequest,
  MenuPublicationContext,
  MenuPublicationHistory,
  MenuPublicationPreview,
  MenuPublicationReceipt,
} from "../../../src/lib/mealdeck-menu-publication";
import {
  syntheticCapture,
  syntheticHistoryPage,
  syntheticReviewContext,
  syntheticSource,
} from "../food-review/synthetic-sources";

export const fixtureId = (n: number) => "26000000-0000-4000-8000-" + String(n).padStart(12, "0");
export const scope = { tenantId: fixtureId(1), locationId: fixtureId(2), actorId: fixtureId(3) };
const stamp = () => new Date().toISOString();
const key = "mealdeck-synthetic-menu-publication-ledger-v1";
type Product = {
  item: OpsMenuItem;
  legacy: boolean;
  reservedSku: string | null;
  sku: string | null;
  publicationRevision: number;
  member: boolean;
  routes: string[];
  food: OpsFoodInformation;
  source: FoodReviewSource;
  foodHistory: FoodReviewHistoryEntry[];
  publicationHistory: MenuPublicationHistory["entries"];
};
type Ledger = {
  products: Product[];
  creates: Record<string, MenuCreateRequest>;
  closedPublication: Record<string, string>;
  generation: number;
  counts: {
    createCalls: number;
    created: number;
    statusReads: number;
    publicationCalls: number;
    publicationWrites: number;
    routeWrites: number;
    foodWrites: number;
  };
};
const stockOnly = new URL(location.href).searchParams.get("stockOnly") === "1";
const readOnly = new URL(location.href).searchParams.get("readonly") === "1";
function product(itemId: string, name: string, legacy = false): Product {
  const item: OpsMenuItem = {
    item_id: itemId,
    brand_id: fixtureId(10),
    brand_name: "Moktl",
    category_name: "Mocktail Lounge",
    item_name: name,
    description: "Disposable standalone menu product",
    price_pence: 525,
    location_price_pence: 525,
    active: legacy,
    visible: legacy,
    allergens: [],
  };
  const food: OpsFoodInformation = {
    itemId,
    itemName: name,
    revision: 0,
    basis: "a".repeat(32),
    status: "unreviewed",
    document: emptyFoodDocument(),
    reviewedAt: null,
    updatedAt: null,
  };
  const source = syntheticSource(food);
  source.product.description = item.description;
  return {
    item,
    legacy,
    reservedSku: null,
    sku: null,
    publicationRevision: 0,
    member: false,
    routes: legacy ? [fixtureId(20)] : [],
    food,
    source,
    foodHistory: [],
    publicationHistory: [],
  };
}
function initial(): Ledger {
  return {
    products: [
      product(fixtureId(100), "Existing catalogue fixture", true),
      product(fixtureId(101), "Existing internal draft"),
    ],
    creates: {},
    closedPublication: {},
    generation: 1,
    counts: {
      createCalls: 0,
      created: 0,
      statusReads: 0,
      publicationCalls: 0,
      publicationWrites: 0,
      routeWrites: 0,
      foodWrites: 0,
    },
  };
}
let ledger: Ledger = JSON.parse(sessionStorage.getItem(key) ?? "null") ?? initial();
ledger.closedPublication ??= {};
let lostCreate = false,
  failedCreateDetail = false,
  lostPublication = false,
  missingPublication = false,
  failAfterPublication = false,
  failedDetail = 0,
  lostRoute = false,
  lostVisibility = false;
let renderingRevision = 0;
const listeners = new Set<() => void>();
function changed() {
  sessionStorage.setItem(key, JSON.stringify(ledger));
  renderingRevision++;
  for (const listener of listeners) listener();
}
function mutate() {
  ledger.generation++;
  changed();
}
export const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const snapshot = () => renderingRevision;
export const totals = () => ({ ...ledger.counts });
export const loseCreateReply = () => {
  lostCreate = true;
};
export const failCreatedDetail = () => {
  failedCreateDetail = true;
};
export const losePublicationReply = () => {
  lostPublication = true;
};
export const missPublicationCommit = () => {
  missingPublication = true;
};
export const failPublicationRefresh = () => {
  failAfterPublication = true;
};
export const failDetailRead = () => {
  failedDetail++;
};
export const loseRouteReply = () => {
  lostRoute = true;
};
export const loseVisibilityReply = () => {
  lostVisibility = true;
};
export class OpsRequestError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly missingFunction?: string,
  ) {
    super(message);
    this.name = "OpsRequestError";
  }
}
const user = { id: scope.actorId, email: "publication-fixture@example.invalid" };
const client = {
  auth: {
    getUser: async () => ({ data: { user }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    signOut: async () => ({ error: null }),
  },
};
export async function initializeMealDeckOpsClient() {
  return client;
}
export function getMealDeckOpsClient() {
  return client;
}
export function resetMealDeckOpsClient() {
  /* No real connection. */
}
export const opsRows = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

function selected(itemId: unknown) {
  const found = ledger.products.find((entry) => entry.item.item_id === itemId);
  if (!found) throw new OpsRequestError("forbidden", "Synthetic product is outside this scope.");
  return found;
}
function currentProduct() {
  return ledger.products.findLast((entry) => entry.reservedSku !== null) ?? ledger.products[1]!;
}
function publicationContext(value: Product): MenuPublicationContext {
  const blockers: MenuPublicationContext["blockers"] = [];
  if (value.legacy) blockers.push("source_catalogue");
  if (!value.legacy && !value.reservedSku) blockers.push("identity_not_prepared");
  if (!value.item.active) blockers.push("inactive_product");
  if (!value.item.visible) blockers.push("hidden");
  if (!value.routes.length) blockers.push("no_active_route");
  if (value.food.status !== "reviewed")
    blockers.push(value.food.status === "needs_review" ? "food_stale" : "food_unreviewed");
  let preview: MenuPublicationPreview | null = null;
  if (!value.legacy && value.reservedSku && value.food.status === "reviewed") {
    const { evidence: _evidence, ...document } = value.food.document;
    preview = {
      sku: value.reservedSku,
      categoryName: value.item.category_name,
      name: value.item.item_name,
      description: value.item.description,
      pricePence: value.item.location_price_pence,
      options: {},
      replacementPricePence: null,
      foodInformation: { status: "reviewed", ...document, reviewedAt: value.food.reviewedAt! },
      publication: {
        version: 1,
        kind: "simple",
        brandId: "moktl",
        sectionId: "mocktail-lounge",
        revision: value.publicationRevision + (value.member ? 0 : 1),
      },
    };
  }
  return structuredClone({
    version: 1,
    tenantId: scope.tenantId,
    locationId: scope.locationId,
    item: value.item,
    classification: value.legacy ? "legacy" : value.sku ? "simple" : "internal",
    basis: ledger.generation.toString(16).padStart(32, "0"),
    publication: {
      sku: value.sku,
      revision: value.publicationRevision,
      member: value.member,
      eligible: value.member && !blockers.length,
      brandId: value.legacy ? null : "moktl",
      sectionId: value.legacy ? null : "mocktail-lounge",
    },
    food: { status: value.food.status, revision: value.food.revision, basis: value.food.basis },
    stations: [
      {
        stationId: fixtureId(20),
        name: "Drinks counter",
        active: true,
        routed: value.routes.includes(fixtureId(20)),
      },
      {
        stationId: fixtureId(21),
        name: "Second preparation counter",
        active: true,
        routed: value.routes.includes(fixtureId(21)),
      },
    ],
    blockers,
    preview,
    activePublicationCount: ledger.products.filter((entry) => entry.member).length,
    publicationLimit: 100,
  });
}
function applyPublication(
  value: Product,
  action: "publish" | "withdraw",
  expectedBasis: string,
  actorId = scope.actorId,
): MenuPublicationReceipt {
  const before = publicationContext(value);
  value.publicationRevision++;
  value.member = action === "publish";
  value.sku = value.reservedSku!;
  const preview = before.preview;
  if (preview && action === "publish") preview.publication.revision = value.publicationRevision;
  const recordedAt = stamp();
  value.publicationHistory.push({
    revision: value.publicationRevision,
    action,
    sku: value.sku,
    recordedAt,
    actorId,
    expectedBasis,
    preview,
  });
  ledger.counts.publicationWrites++;
  mutate();
  return {
    version: 1,
    tenantId: scope.tenantId,
    locationId: scope.locationId,
    itemId: value.item.item_id,
    action,
    revision: value.publicationRevision,
    sku: value.sku,
    expectedBasis,
    recordedAt,
  };
}
export function publicSnapshot(): MealDeckPublicMenuSnapshot {
  const items: MealDeckPublicMenuSnapshot["items"] = [
    {
      sku: "tavo-chicken-desserts-biscoff-milkcake",
      name: "Biscoff Milkcake",
      description: null,
      pricePence: 399,
      options: {},
      replacementPricePence: null,
    },
  ];
  for (const product of ledger.products) {
    const context = publicationContext(product);
    if (context.publication.eligible && context.preview) items.push(context.preview);
  }
  return { available: true, checkedAt: stamp(), items };
}
export function withdrawProduct() {
  const value = currentProduct();
  if (value.member)
    applyPublication(value, "withdraw", publicationContext(value).basis, fixtureId(9));
}
export function reopenProduct() {
  const value = currentProduct();
  value.item.active = true;
  value.item.visible = true;
  value.routes = [fixtureId(20)];
  value.food.status = "reviewed";
  value.food.reviewedAt ??= stamp();
  if (!value.member)
    applyPublication(value, "publish", publicationContext(value).basis, fixtureId(9));
  else mutate();
}
export function staleFood() {
  const value = currentProduct();
  value.food.status = "needs_review";
  value.food.basis = (++ledger.generation).toString(16).padStart(32, "0");
  value.source.product.productVersion++;
  mutate();
}
export function changePrice() {
  currentProduct().item.location_price_pence += 25;
  mutate();
}
export const exportState = () => structuredClone(ledger);
export const restoreState = (state: Ledger) => {
  ledger = structuredClone(state);
  changed();
};
export const fixtureControls = {
  publicSnapshot,
  withdrawProduct,
  staleFood,
  reopenProduct,
  exportState,
  restoreState,
  totals,
  retryPublicationAttempt: async (attempt: {
    itemId: string;
    expectedBasis: string;
    expectedRevision: number;
    action: "publish" | "withdraw";
  }) => {
    try {
      await opsRpc("mealdeck_ops_menu_publication_change", {
        p_tenant: scope.tenantId,
        p_location: scope.locationId,
        p_item: attempt.itemId,
        p_expected_basis: attempt.expectedBasis,
        p_expected_revision: attempt.expectedRevision,
        p_action: attempt.action,
      });
      return "recorded";
    } catch (error) {
      return error instanceof OpsRequestError ? error.code : "error";
    }
  },
};

export async function opsRpc<T>(name: string, p: Record<string, unknown> = {}): Promise<T> {
  await new Promise((resolve) => setTimeout(resolve, 25));
  if (name !== "mealdeck_ops_my_access" && p.p_tenant !== scope.tenantId)
    throw new OpsRequestError("forbidden", "Synthetic business mismatch.");
  if (p.p_location !== undefined && p.p_location !== scope.locationId)
    throw new OpsRequestError("forbidden", "Synthetic kitchen mismatch.");
  let result: unknown;
  if (name === "mealdeck_ops_my_access")
    result = [
      {
        access_id: fixtureId(8),
        tenant_id: scope.tenantId,
        tenant_name: "Synthetic MealDeck business",
        location_id: null,
        role: "viewer",
        grant_permissions: readOnly ? [] : ["menu.write", "recipes.read"],
        deny_permissions: [],
      },
    ];
  else if (name === "mealdeck_ops_locations")
    result = [{ location_id: scope.locationId, location_name: "Fixture kitchen" }];
  else if (name === "mealdeck_ops_menu_list")
    result = ledger.products.slice(0, 2).map((entry) => entry.item); // New products deliberately exceed this bounded list.
  else if (name === "mealdeck_ops_menu_taxonomy")
    result = [
      {
        category_id: fixtureId(11),
        category_name: "Mocktail Lounge",
        brand_id: fixtureId(10),
        brand_name: "Moktl",
      },
    ];
  else if (name === "mealdeck_ops_menu_categories")
    result = [
      {
        category_id: fixtureId(11),
        category_name: "Mocktail Lounge",
        brand_id: fixtureId(10),
        brand_name: "Moktl",
        active: true,
        affected_item_count: ledger.products.length,
      },
    ];
  else if (
    [
      "mealdeck_ops_modifier_prices",
      "mealdeck_ops_recipe_list",
      "mealdeck_ops_ingredient_list",
    ].includes(name)
  )
    result = [];
  else if (name === "mealdeck_ops_menu_publication_targets")
    result = {
      version: 1,
      tenantId: scope.tenantId,
      locationId: scope.locationId,
      targets: [
        {
          brandId: fixtureId(10),
          brandSlug: "moktl",
          brandName: "Moktl",
          categoryId: fixtureId(11),
          sectionId: "mocktail-lounge",
          categoryName: "Mocktail Lounge",
        },
      ],
    };
  else if (
    name === "mealdeck_ops_menu_create_request" ||
    name === "mealdeck_ops_menu_create_checked"
  ) {
    const requestId = String(p.p_request);
    const prior = ledger.creates[requestId];
    if (name === "mealdeck_ops_menu_create_request") {
      ledger.counts.statusReads++;
      result = prior ?? {
        version: 1,
        ...scope,
        requestId,
        status: p.p_close ? "closed" : "unrecorded",
        receipt: null,
      };
      if (p.p_close && !prior) ledger.creates[requestId] = result as MenuCreateRequest;
      changed();
    } else {
      if (readOnly) throw new OpsRequestError("forbidden", "Read-only fixture role.");
      ledger.counts.createCalls++;
      const document = p.p_document as MenuCreateDocument;
      if (prior) {
        if (
          prior.status !== "recorded" ||
          JSON.stringify(prior.receipt?.document) !== JSON.stringify(document)
        )
          throw new OpsRequestError(
            "conflict",
            "Creation request is closed or has different details.",
          );
        result = prior;
      } else {
        if (document.brandId !== fixtureId(10) || document.categoryId !== fixtureId(11))
          throw new OpsRequestError("invalid_transition", "Choose an approved section.");
        const next = product(crypto.randomUUID(), document.name);
        next.item.description = document.description;
        next.item.price_pence = document.pricePence;
        next.item.location_price_pence = document.pricePence;
        next.source.product.description = document.description;
        next.reservedSku = "md-simple-" + crypto.randomUUID();
        ledger.products.push(next);
        ledger.counts.created++;
        result = {
          version: 1,
          ...scope,
          requestId,
          status: "recorded",
          receipt: { itemId: next.item.item_id, document, recordedAt: stamp() },
        } satisfies MenuCreateRequest;
        ledger.creates[requestId] = result as MenuCreateRequest;
        mutate();
      }
      if (failedCreateDetail) {
        failedCreateDetail = false;
        failedDetail++;
      }
      if (lostCreate) {
        lostCreate = false;
        throw new OpsRequestError("unavailable", "Synthetic reply lost after product creation.");
      }
    }
  } else {
    const value = selected(p.p_item);
    const selectedScope = {
      tenantId: scope.tenantId,
      locationId: scope.locationId,
      itemId: value.item.item_id,
    };
    if (name === "mealdeck_ops_set_menu_visibility") {
      if (!stockOnly || readOnly) throw new OpsRequestError("forbidden", "Stock writes are unavailable.");
      value.item.visible = p.p_visible === true;
      mutate();
      result = true;
    } else if (name === "mealdeck_ops_menu_publication_context") {
      if (stockOnly) throw new OpsRequestError("unconfigured", "Publication is not installed.", name);
      if (failedDetail) {
        failedDetail--;
        throw new OpsRequestError("unavailable", "Synthetic current product detail failed.");
      }
      result = publicationContext(value);
    } else if (name === "mealdeck_ops_menu_publication_history") {
      const before = p.p_before_revision as number | null;
      if (before !== null && !value.publicationHistory.some((entry) => entry.revision === before))
        throw new OpsRequestError("invalid_transition", "The history cursor does not exist.");
      const limit = Number(p.p_limit);
      const remaining = [...value.publicationHistory]
        .reverse()
        .filter((entry) => before === null || entry.revision < before);
      const entries = remaining.slice(0, limit);
      const more = remaining.length > entries.length;
      result = {
        version: 1,
        ...selectedScope,
        entries,
        historyCount: value.publicationHistory.length,
        historyLimit: limit,
        historyTruncated: more,
        nextBeforeRevision: more ? entries.at(-1)!.revision : null,
      };
    } else if (name === "mealdeck_ops_food_review_context")
      result = syntheticReviewContext(selectedScope, value.food, value.source, value.foodHistory);
    else if (name === "mealdeck_ops_food_review_history")
      result = syntheticHistoryPage(
        selectedScope,
        value.foodHistory,
        p.p_before_revision as number | null,
        Number(p.p_limit),
      );
    else if (name === "mealdeck_ops_food_information") result = value.food;
    else {
      if (readOnly) throw new OpsRequestError("forbidden", "Read-only fixture role.");
      if (name === "mealdeck_ops_save_food_information_checked") {
        if (
          p.p_expected_revision !== value.food.revision ||
          p.p_expected_basis !== value.food.basis
        )
          throw new OpsRequestError("conflict", "The food review changed. Reload current sources.");
        if (p.p_reviewed && p.p_attested !== true)
          throw new OpsRequestError("invalid_transition", "Human attestation is required.");
        value.food = {
          ...value.food,
          revision: value.food.revision + 1,
          document: structuredClone(p.p_document) as OpsFoodInformation["document"],
          status: p.p_reviewed ? "reviewed" : "unreviewed",
          reviewedAt: p.p_reviewed ? stamp() : null,
          updatedAt: stamp(),
        };
        value.foodHistory.push(syntheticCapture(value.food, value.source));
        ledger.counts.foodWrites++;
        mutate();
        result = value.food;
      } else if (name === "mealdeck_ops_update_menu_item_checked") {
        const before = {
          name: value.item.item_name,
          description: value.item.description,
          price_pence: value.item.price_pence,
          active: value.item.active,
        };
        if (JSON.stringify(before) !== JSON.stringify(p.p_expected))
          throw new OpsRequestError("conflict", "The product master changed.");
        if (p.p_active && !value.routes.length)
          throw new OpsRequestError(
            "invalid_transition",
            "Assign a current kitchen route before activation.",
          );
        const sourceChanged =
          p.p_name !== value.item.item_name || p.p_description !== value.item.description;
        value.item = {
          ...value.item,
          item_name: String(p.p_name),
          description: p.p_description as string | null,
          price_pence: Number(p.p_price_pence),
          location_price_pence: Number(p.p_price_pence),
          active: p.p_active === true,
        };
        if (sourceChanged) {
          value.food.itemName = value.item.item_name;
          value.food.basis = (++ledger.generation).toString(16).padStart(32, "0");
          value.food.status = value.food.reviewedAt ? "needs_review" : "unreviewed";
          value.source.product = {
            ...value.source.product,
            name: value.item.item_name,
            description: value.item.description,
            productVersion: value.source.product.productVersion + 1,
          };
        }
        mutate();
        result = {
          version: 1,
          tenantId: scope.tenantId,
          itemId: value.item.item_id,
          saved: {
            name: value.item.item_name,
            description: value.item.description,
            price_pence: value.item.price_pence,
            active: value.item.active,
          },
        };
      } else if (
        name === "mealdeck_ops_menu_publication_change" ||
        name === "mealdeck_ops_menu_publication_close"
      ) {
        const closing = name === "mealdeck_ops_menu_publication_close";
        if (!closing) ledger.counts.publicationCalls++;
        const action = p.p_action as "publish" | "withdraw";
        const tuple = [
          value.item.item_id,
          scope.actorId,
          action,
          p.p_expected_revision,
          p.p_expected_basis,
        ].join(":");
        const prior = value.publicationHistory.find(
          (entry) =>
            entry.revision === Number(p.p_expected_revision) + 1 &&
            entry.actorId === scope.actorId &&
            entry.action === action &&
            entry.expectedBasis === p.p_expected_basis,
        );
        if (prior)
          result = {
            version: 1,
            ...selectedScope,
            action,
            revision: prior.revision,
            sku: prior.sku,
            expectedBasis: prior.expectedBasis,
            recordedAt: prior.recordedAt,
          };
        if (closing) {
          if (!prior && !ledger.closedPublication[tuple]) {
            ledger.closedPublication[tuple] = stamp();
            mutate();
          }
          result = {
            version: 1,
            ...selectedScope,
            actorId: scope.actorId,
            action,
            expectedRevision: p.p_expected_revision,
            expectedBasis: p.p_expected_basis,
            status: prior ? "recorded" : "closed",
            receipt: prior ? result : null,
            closedAt: prior ? null : ledger.closedPublication[tuple],
          };
        } else if (!prior) {
          if (ledger.closedPublication[tuple])
            throw new OpsRequestError(
              "conflict",
              "The original publication action is permanently closed.",
            );
          if (missingPublication) {
            missingPublication = false;
            throw new OpsRequestError(
              "unavailable",
              "Synthetic connection lost before publication committed.",
            );
          }
          const context = publicationContext(value);
          if (
            context.basis !== p.p_expected_basis ||
            value.publicationRevision !== p.p_expected_revision
          )
            throw new OpsRequestError(
              "conflict",
              "Publication sources changed. Reload the current preview.",
            );
          if (action === "publish" ? context.blockers.length > 0 || value.member : !value.member)
            throw new OpsRequestError(
              "invalid_transition",
              "Current publication requirements are not met.",
            );
          result = applyPublication(value, action, context.basis);
        }
        if (!closing && failAfterPublication) {
          failAfterPublication = false;
          failedDetail++;
        }
        if (!closing && lostPublication) {
          lostPublication = false;
          throw new OpsRequestError(
            "unavailable",
            "Synthetic reply lost after publication was recorded.",
          );
        }
      } else {
        const context = publicationContext(value);
        if (context.basis !== p.p_expected_basis)
          throw new OpsRequestError(
            "conflict",
            "The checked product changed. Reload its current details.",
          );
        if (name === "mealdeck_ops_menu_prepare_publication") {
          if (value.legacy)
            throw new OpsRequestError(
              "invalid_transition",
              "Existing identities cannot be converted.",
            );
          value.reservedSku ??= "md-simple-" + crypto.randomUUID();
          mutate();
        } else if (name === "mealdeck_ops_menu_route_checked") {
          const station = String(p.p_station);
          if (![fixtureId(20), fixtureId(21)].includes(station))
            throw new Error("Unknown synthetic station.");
          if (!p.p_enabled && value.item.active && value.routes.length === 1)
            throw new OpsRequestError(
              "invalid_transition",
              "Keep an active route for this active product.",
            );
          value.routes = [
            ...value.routes.filter((id) => id !== station),
            ...(p.p_enabled ? [station] : []),
          ];
          ledger.counts.routeWrites++;
          mutate();
          if (lostRoute) {
            lostRoute = false;
            throw new OpsRequestError("unavailable", "Synthetic route reply lost after save.");
          }
        } else if (name === "mealdeck_ops_menu_visibility_checked") {
          value.item.visible = p.p_visible === true;
          mutate();
          if (lostVisibility) {
            lostVisibility = false;
            throw new OpsRequestError("unavailable", "Synthetic visibility reply lost after save.");
          }
        } else throw new Error("Unexpected synthetic RPC: " + name);
        result = publicationContext(value);
      }
    }
  }
  return structuredClone(result) as T;
}
