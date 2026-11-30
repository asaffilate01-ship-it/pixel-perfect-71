import { z } from "zod";
import { opsRpc } from "./mealdeck-ops-browser";
import { publicFoodInformationSchema } from "./mealdeck-food-information";
import {
  SIMPLE_PRODUCT_PUBLICATION_LIMIT,
  SIMPLE_PRODUCT_SKU_PATTERN,
  isApprovedSimpleProductSection,
} from "./mealdeck-simple-products";

const uuid = z.uuid();
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const basis = z.string().regex(/^[a-f0-9]{32}$/);
const pence = z.number().int().min(0).max(1_000_000);
const date = z
  .string()
  .max(64)
  .refine((value) => /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value)));
const sku = z.string().regex(SIMPLE_PRODUCT_SKU_PATTERN);
const brand = z.enum(["tavo-chicken", "moktl", "loadd", "skorch-burgers", "souvano"]);
const scopeSchema = z.strictObject({ tenantId: uuid, locationId: uuid });
const publicationMetadata = z
  .strictObject({
    version: z.literal(1),
    kind: z.literal("simple"),
    brandId: brand,
    sectionId: z.string().min(1).max(80),
    revision: revision.refine((value) => value > 0),
  })
  .refine((value) => isApprovedSimpleProductSection(value.brandId, value.sectionId));
export const MENU_PUBLICATION_BLOCKERS = [
  "source_catalogue",
  "identity_not_prepared",
  "unsupported_identity",
  "unsupported_section",
  "structural_change",
  "modifier_links",
  "inactive_product",
  "inactive_brand",
  "inactive_category",
  "hidden",
  "no_active_route",
  "food_unreviewed",
  "food_stale",
  "publication_limit",
] as const;

export const menuPublicationPreviewSchema = z.strictObject({
  sku,
  categoryName: z.string().min(1).max(200),
  name: z.string().min(1).max(140),
  description: z.string().max(2000).nullable(),
  pricePence: pence,
  options: z.strictObject({}),
  replacementPricePence: z.null(),
  foodInformation: publicFoodInformationSchema.options[1].strict(),
  publication: publicationMetadata,
});
const itemSchema = z.strictObject({
  item_id: uuid,
  brand_id: uuid.nullable(),
  brand_name: z.string().max(200).nullable(),
  category_name: z.string().max(200),
  item_name: z.string().min(1).max(140),
  description: z.string().max(2000).nullable(),
  price_pence: pence,
  active: z.boolean(),
  visible: z.boolean(),
  location_price_pence: pence,
  allergens: z.array(z.string().max(200)).max(200),
});
export const menuPublicationContextSchema = z
  .strictObject({
    version: z.literal(1),
    ...scopeSchema.shape,
    item: itemSchema,
    classification: z.enum(["legacy", "simple", "internal"]),
    basis,
    publication: z.strictObject({
      sku: sku.nullable(),
      revision,
      member: z.boolean(),
      eligible: z.boolean(),
      brandId: brand.nullable(),
      sectionId: z.string().max(80).nullable(),
    }),
    food: z.strictObject({
      status: z.enum(["unreviewed", "reviewed", "needs_review"]),
      revision,
      basis,
    }),
    stations: z
      .array(
        z.strictObject({
          stationId: uuid,
          name: z.string().min(1).max(200),
          active: z.boolean(),
          routed: z.boolean(),
        }),
      )
      .max(200),
    blockers: z.array(z.enum(MENU_PUBLICATION_BLOCKERS)).max(MENU_PUBLICATION_BLOCKERS.length),
    preview: menuPublicationPreviewSchema.nullable(),
    activePublicationCount: z.number().int().min(0).max(SIMPLE_PRODUCT_PUBLICATION_LIMIT),
    publicationLimit: z.literal(SIMPLE_PRODUCT_PUBLICATION_LIMIT),
  })
  .superRefine((value, ctx) => {
    const fail = () =>
      ctx.addIssue({ code: "custom", message: "Inconsistent publication context" });
    if (
      new Set(value.blockers).size !== value.blockers.length ||
      new Set(value.stations.map((row) => row.stationId)).size !== value.stations.length
    )
      fail();
    if (value.publication.eligible !== (value.publication.member && value.blockers.length === 0))
      fail();
    if (
      value.classification === "simple"
        ? value.publication.sku === null
        : value.publication.sku !== null ||
          value.publication.member ||
          value.publication.revision !== 0
    )
      fail();
    if (
      value.publication.brandId !== null &&
      !isApprovedSimpleProductSection(value.publication.brandId, value.publication.sectionId)
    )
      fail();
    if (
      value.preview &&
      (value.preview.publication.brandId !== value.publication.brandId ||
        value.preview.publication.sectionId !== value.publication.sectionId ||
        value.preview.name !== value.item.item_name ||
        value.preview.description !== value.item.description ||
        value.preview.categoryName !== value.item.category_name ||
        value.preview.pricePence !== value.item.location_price_pence ||
        value.preview.publication.revision !==
          value.publication.revision + (value.publication.member ? 0 : 1) ||
        (value.publication.sku !== null && value.preview.sku !== value.publication.sku) ||
        value.food.status !== "reviewed")
    )
      fail();
    if (value.blockers.length === 0 && value.preview === null) fail();
  });
export type MenuPublicationScope = z.infer<typeof scopeSchema>;
export type MenuPublicationContext = z.infer<typeof menuPublicationContextSchema>;
export type MenuPublicationPreview = z.infer<typeof menuPublicationPreviewSchema>;
export type MenuPublicationRequest = typeof opsRpc;

const targetSchema = z
  .strictObject({
    brandId: uuid,
    brandSlug: brand,
    brandName: z.string().min(1).max(200),
    categoryId: uuid,
    sectionId: z.string().min(1).max(80),
    categoryName: z.string().min(1).max(200),
  })
  .refine((value) => isApprovedSimpleProductSection(value.brandSlug, value.sectionId));
export const menuPublicationTargetsSchema = z
  .strictObject({
    version: z.literal(1),
    ...scopeSchema.shape,
    targets: z.array(targetSchema).max(100),
  })
  .refine(
    (value) => new Set(value.targets.map((row) => row.categoryId)).size === value.targets.length,
  );
export type MenuPublicationTargets = z.infer<typeof menuPublicationTargetsSchema>;

export const menuCreateDocumentSchema = z.strictObject({
  brandId: uuid,
  categoryId: uuid,
  name: z
    .string()
    .min(1)
    .max(140)
    .refine((value) => value === value.trim()),
  description: z.string().max(2000).nullable(),
  pricePence: pence,
});
export type MenuCreateDocument = z.infer<typeof menuCreateDocumentSchema>;
const createReceiptSchema = z.strictObject({
  itemId: uuid,
  document: menuCreateDocumentSchema,
  recordedAt: date,
});
export const menuCreateRequestSchema = z
  .strictObject({
    version: z.literal(1),
    ...scopeSchema.shape,
    actorId: uuid,
    requestId: uuid,
    status: z.enum(["unrecorded", "closed", "recorded"]),
    receipt: createReceiptSchema.nullable(),
  })
  .refine((value) => (value.status === "recorded") === (value.receipt !== null));
export type MenuCreateRequest = z.infer<typeof menuCreateRequestSchema>;

export const menuPublicationReceiptSchema = z.strictObject({
  version: z.literal(1),
  ...scopeSchema.shape,
  itemId: uuid,
  action: z.enum(["publish", "withdraw"]),
  revision: revision.refine((value) => value > 0),
  sku,
  expectedBasis: basis,
  recordedAt: date,
});
export type MenuPublicationReceipt = z.infer<typeof menuPublicationReceiptSchema>;
export const menuPublicationCloseResultSchema = z
  .strictObject({
    version: z.literal(1),
    ...scopeSchema.shape,
    itemId: uuid,
    actorId: uuid,
    action: z.enum(["publish", "withdraw"]),
    expectedRevision: revision,
    expectedBasis: basis,
    status: z.enum(["recorded", "closed"]),
    receipt: menuPublicationReceiptSchema.nullable(),
    closedAt: date.nullable(),
  })
  .refine((value) =>
    value.status === "closed"
      ? value.receipt === null && value.closedAt !== null
      : value.receipt !== null &&
        value.closedAt === null &&
        value.receipt.tenantId === value.tenantId &&
        value.receipt.locationId === value.locationId &&
        value.receipt.itemId === value.itemId &&
        value.receipt.action === value.action &&
        value.receipt.expectedBasis === value.expectedBasis &&
        value.receipt.revision === value.expectedRevision + 1,
  );
export type MenuPublicationCloseResult = z.infer<typeof menuPublicationCloseResultSchema>;
const attemptSchema = z.strictObject({ itemId: uuid, basis, revision });
export type MenuPublicationAttempt = z.infer<typeof attemptSchema>;
const historyEntrySchema = z
  .strictObject({
    revision: revision.refine((value) => value > 0),
    action: z.enum(["publish", "withdraw"]),
    sku,
    recordedAt: date,
    actorId: uuid,
    expectedBasis: basis,
    preview: menuPublicationPreviewSchema.nullable(),
  })
  .refine(
    (value) =>
      (value.action !== "publish" || value.preview !== null) &&
      (value.preview === null ||
        (value.preview.sku === value.sku &&
          value.preview.publication.revision ===
            value.revision - (value.action === "withdraw" ? 1 : 0))),
  );
export const menuPublicationHistorySchema = z
  .strictObject({
    version: z.literal(1),
    ...scopeSchema.shape,
    itemId: uuid,
    entries: z.array(historyEntrySchema).max(50),
    historyCount: revision,
    historyLimit: z.number().int().min(1).max(50),
    historyTruncated: z.boolean(),
    nextBeforeRevision: revision.refine((value) => value > 0).nullable(),
  })
  .superRefine((value, ctx) => {
    if (
      value.entries.length > value.historyLimit ||
      value.entries.length > value.historyCount ||
      value.entries.some(
        (row, index) => index > 0 && row.revision >= value.entries[index - 1]!.revision,
      ) ||
      (value.historyTruncated
        ? value.entries.length !== value.historyLimit ||
          value.nextBeforeRevision !== value.entries.at(-1)?.revision
        : value.nextBeforeRevision !== null)
    )
      ctx.addIssue({ code: "custom", message: "Inconsistent publication history" });
  });
export type MenuPublicationHistory = z.infer<typeof menuPublicationHistorySchema>;

function scoped<T extends MenuPublicationScope>(scope: MenuPublicationScope, value: T): T {
  if (value.tenantId !== scope.tenantId || value.locationId !== scope.locationId)
    throw new Error("The publication response has another kitchen. Reload before continuing.");
  return value;
}
function args(scope: MenuPublicationScope) {
  const parsed = scopeSchema.parse(scope);
  return { p_tenant: parsed.tenantId, p_location: parsed.locationId };
}
function contextResult(scope: MenuPublicationScope, itemId: string, value: unknown) {
  const context = scoped(scope, menuPublicationContextSchema.parse(value));
  if (context.item.item_id !== itemId)
    throw new Error("The publication response has another product. Reload before continuing.");
  return context;
}
export async function readMenuPublicationContext(
  scope: MenuPublicationScope,
  itemId: string,
  request: MenuPublicationRequest = opsRpc,
) {
  return contextResult(
    scope,
    itemId,
    await request<unknown>("mealdeck_ops_menu_publication_context", {
      ...args(scope),
      p_item: uuid.parse(itemId),
    }),
  );
}
export async function readMenuPublicationTargets(
  scope: MenuPublicationScope,
  request: MenuPublicationRequest = opsRpc,
) {
  return scoped(
    scope,
    menuPublicationTargetsSchema.parse(
      await request<unknown>("mealdeck_ops_menu_publication_targets", args(scope)),
    ),
  );
}
export async function readMenuPublicationHistory(
  scope: MenuPublicationScope,
  itemId: string,
  options: { beforeRevision?: number | null; limit?: number } = {},
  request: MenuPublicationRequest = opsRpc,
) {
  const before =
    options.beforeRevision == null
      ? null
      : revision.refine((value) => value > 0).parse(options.beforeRevision);
  const limit = z
    .number()
    .int()
    .min(1)
    .max(50)
    .parse(options.limit ?? 20);
  const page = scoped(
    scope,
    menuPublicationHistorySchema.parse(
      await request<unknown>("mealdeck_ops_menu_publication_history", {
        ...args(scope),
        p_item: uuid.parse(itemId),
        p_before_revision: before,
        p_limit: limit,
      }),
    ),
  );
  if (
    page.itemId !== itemId ||
    page.historyLimit !== limit ||
    page.entries.some((row) => before !== null && row.revision >= before) ||
    (before === null && page.entries.length !== Math.min(page.historyCount, limit))
  )
    throw new Error("The publication history could not be verified.");
  return page;
}
async function changePublication(
  scope: MenuPublicationScope,
  context: MenuPublicationContext,
  action: "publish" | "withdraw",
  request: MenuPublicationRequest,
) {
  const before = contextResult(scope, context.item.item_id, context);
  const receipt = await retryMenuPublication(
    scope,
    { itemId: before.item.item_id, basis: before.basis, revision: before.publication.revision },
    action,
    request,
  );
  if (before.publication.sku !== null && receipt.sku !== before.publication.sku)
    throw new Error(
      "The publication identity could not be verified. Reload before another action.",
    );
  return receipt;
}
/** Explicitly retry only the retained original action. Never substitute a newer preview. */
export async function retryMenuPublication(
  scope: MenuPublicationScope,
  attempt: MenuPublicationAttempt,
  action: "publish" | "withdraw",
  request: MenuPublicationRequest = opsRpc,
) {
  const before = attemptSchema.parse(attempt);
  const parsedAction = z.enum(["publish", "withdraw"]).parse(action);
  const receipt = scoped(
    scope,
    menuPublicationReceiptSchema.parse(
      await request<unknown>("mealdeck_ops_menu_publication_change", {
        ...args(scope),
        p_item: before.itemId,
        p_expected_revision: before.revision,
        p_expected_basis: before.basis,
        p_action: parsedAction,
      }),
    ),
  );
  if (
    receipt.itemId !== before.itemId ||
    receipt.action !== parsedAction ||
    receipt.revision !== before.revision + 1 ||
    receipt.expectedBasis !== before.basis
  )
    throw new Error(
      "The publication change could not be verified. Reload its history before another action.",
    );
  return receipt;
}
/** Closing is an explicit durable action; a committed original receipt wins. */
export async function closeMenuPublicationAttempt(
  scope: MenuPublicationScope,
  attempt: MenuPublicationAttempt,
  action: "publish" | "withdraw",
  request: MenuPublicationRequest = opsRpc,
) {
  const before = attemptSchema.parse(attempt);
  const parsedAction = z.enum(["publish", "withdraw"]).parse(action);
  const result = scoped(
    scope,
    menuPublicationCloseResultSchema.parse(
      await request<unknown>("mealdeck_ops_menu_publication_close", {
        ...args(scope),
        p_item: before.itemId,
        p_expected_revision: before.revision,
        p_expected_basis: before.basis,
        p_action: parsedAction,
      }),
    ),
  );
  if (
    result.itemId !== before.itemId ||
    result.action !== parsedAction ||
    result.expectedRevision !== before.revision ||
    result.expectedBasis !== before.basis
  )
    throw new Error(
      "The publication closure could not be verified. Keep and check the original action.",
    );
  return result;
}
export const publishMenuProduct = (
  scope: MenuPublicationScope,
  context: MenuPublicationContext,
  request: MenuPublicationRequest = opsRpc,
) => changePublication(scope, context, "publish", request);
export const withdrawMenuProduct = (
  scope: MenuPublicationScope,
  context: MenuPublicationContext,
  request: MenuPublicationRequest = opsRpc,
) => changePublication(scope, context, "withdraw", request);

function createResult(scope: MenuPublicationScope, requestId: string, value: unknown) {
  const result = scoped(scope, menuCreateRequestSchema.parse(value));
  if (result.requestId !== requestId)
    throw new Error(
      "The draft creation response has another request. Check the original request before continuing.",
    );
  return result;
}
export async function createMenuProduct(
  scope: MenuPublicationScope,
  requestId: string,
  document: MenuCreateDocument,
  request: MenuPublicationRequest = opsRpc,
) {
  const draft = menuCreateDocumentSchema.parse(document);
  const result = createResult(
    scope,
    requestId,
    await request<unknown>("mealdeck_ops_menu_create_checked", {
      ...args(scope),
      p_request: uuid.parse(requestId),
      p_document: draft,
    }),
  );
  if (
    result.status !== "recorded" ||
    !result.receipt ||
    Object.keys(draft).some(
      (key) =>
        draft[key as keyof MenuCreateDocument] !==
        result.receipt!.document[key as keyof MenuCreateDocument],
    )
  )
    throw new Error(
      "The created draft could not be verified. Check this same creation request before creating another.",
    );
  return result;
}
export async function readMenuCreateRequest(
  scope: MenuPublicationScope,
  requestId: string,
  close = false,
  request: MenuPublicationRequest = opsRpc,
) {
  const result = createResult(
    scope,
    requestId,
    await request<unknown>("mealdeck_ops_menu_create_request", {
      ...args(scope),
      p_request: uuid.parse(requestId),
      p_close: z.boolean().parse(close),
    }),
  );
  if (close && result.status === "unrecorded")
    throw new Error(
      "The unused creation request was not confirmed closed. Check the same request again.",
    );
  return result;
}
export async function setMenuVisibilityChecked(
  scope: MenuPublicationScope,
  context: MenuPublicationContext,
  visible: boolean,
  request: MenuPublicationRequest = opsRpc,
) {
  const before = contextResult(scope, context.item.item_id, context);
  const after = contextResult(
    scope,
    before.item.item_id,
    await request<unknown>("mealdeck_ops_menu_visibility_checked", {
      ...args(scope),
      p_item: before.item.item_id,
      p_expected_basis: before.basis,
      p_visible: z.boolean().parse(visible),
    }),
  );
  if (after.item.visible !== visible)
    throw new Error("The saved visibility could not be verified. Reload before another action.");
  return after;
}
export async function setMenuRouteChecked(
  scope: MenuPublicationScope,
  context: MenuPublicationContext,
  stationId: string,
  enabled: boolean,
  request: MenuPublicationRequest = opsRpc,
) {
  const before = contextResult(scope, context.item.item_id, context);
  const after = contextResult(
    scope,
    before.item.item_id,
    await request<unknown>("mealdeck_ops_menu_route_checked", {
      ...args(scope),
      p_item: before.item.item_id,
      p_expected_basis: before.basis,
      p_station: uuid.parse(stationId),
      p_enabled: z.boolean().parse(enabled),
    }),
  );
  if (
    !after.stations.some((station) => station.stationId === stationId && station.routed === enabled)
  )
    throw new Error("The saved kitchen route could not be verified. Reload before another action.");
  return after;
}
export async function prepareMenuPublication(
  scope: MenuPublicationScope,
  context: MenuPublicationContext,
  request: MenuPublicationRequest = opsRpc,
) {
  const before = contextResult(scope, context.item.item_id, context);
  const after = contextResult(
    scope,
    before.item.item_id,
    await request<unknown>("mealdeck_ops_menu_prepare_publication", {
      ...args(scope),
      p_item: before.item.item_id,
      p_expected_basis: before.basis,
    }),
  );
  if (
    after.classification !== "internal" ||
    after.blockers.includes("identity_not_prepared") ||
    after.publication.member ||
    after.publication.revision !== 0
  )
    throw new Error(
      "The reserved product identity could not be verified. Reload before continuing.",
    );
  return after;
}
