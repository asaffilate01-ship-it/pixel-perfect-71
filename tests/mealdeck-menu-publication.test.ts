import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  MENU_PUBLICATION_BLOCKERS,
  menuPublicationContextSchema,
  menuPublicationPreviewSchema,
  menuPublicationHistorySchema,
  menuCreateRequestSchema,
  menuCreateDocumentSchema,
  readMenuPublicationContext,
  readMenuPublicationTargets,
  readMenuPublicationHistory,
  publishMenuProduct,
  withdrawMenuProduct,
  retryMenuPublication,
  closeMenuPublicationAttempt,
  menuPublicationCloseResultSchema,
  createMenuProduct,
  readMenuCreateRequest,
  prepareMenuPublication,
  setMenuVisibilityChecked,
  setMenuRouteChecked,
  type MenuPublicationContext,
  type MenuPublicationRequest,
} from "../src/lib/mealdeck-menu-publication";
import { SIMPLE_PRODUCT_SECTIONS } from "../src/lib/mealdeck-simple-products";

const id = (value: number) => `10000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const scope = { tenantId: id(1), locationId: id(2) };
const date = "2026-11-30T12:00:00Z";
const sku = "md-simple-" + id(7);
const context: MenuPublicationContext = {
  version: 1,
  ...scope,
  item: {
    item_id: id(3),
    brand_id: id(4),
    brand_name: "Load’d",
    category_name: "Sides",
    item_name: "Synthetic reviewed dish",
    description: "Synthetic description",
    price_pence: 450,
    active: true,
    visible: true,
    location_price_pence: 499,
    allergens: [],
  },
  classification: "internal",
  basis: "a".repeat(32),
  publication: {
    sku: null,
    revision: 0,
    member: false,
    eligible: false,
    brandId: "loadd",
    sectionId: "sides",
  },
  food: { status: "reviewed", revision: 1, basis: "b".repeat(32) },
  stations: [{ stationId: id(6), name: "Synthetic kitchen", active: true, routed: true }],
  blockers: [],
  preview: {
    sku,
    categoryName: "Sides",
    name: "Synthetic reviewed dish",
    description: "Synthetic description",
    pricePence: 499,
    options: {},
    replacementPricePence: null,
    foodInformation: {
      status: "reviewed",
      serving: "Synthetic portion",
      ingredients: "Synthetic ingredients",
      contains: [],
      mayContain: [],
      crossContact: "Synthetic preparation",
      reviewedAt: date,
    },
    publication: { version: 1, kind: "simple", brandId: "loadd", sectionId: "sides", revision: 1 },
  },
  activePublicationCount: 0,
  publicationLimit: 100,
};
const document = {
  brandId: id(4),
  categoryId: id(5),
  name: context.item.item_name,
  description: context.item.description,
  pricePence: context.item.price_pence,
};
const created = {
  version: 1,
  ...scope,
  actorId: id(9),
  requestId: id(10),
  status: "recorded",
  receipt: { itemId: id(3), document, recordedAt: date },
};
const receipt = {
  version: 1,
  ...scope,
  itemId: id(3),
  action: "publish",
  revision: 1,
  sku,
  expectedBasis: context.basis,
  recordedAt: date,
};
const entry = {
  revision: 1,
  action: "publish",
  sku,
  recordedAt: date,
  actorId: id(9),
  expectedBasis: context.basis,
  preview: context.preview,
};
const page = {
  version: 1,
  ...scope,
  itemId: id(3),
  entries: [entry],
  historyCount: 1,
  historyLimit: 20,
  historyTruncated: false,
  nextBeforeRevision: null,
};
const reply = (value: unknown): MenuPublicationRequest =>
  (async () => value) as MenuPublicationRequest;

describe("simple menu publication boundary", () => {
  test("explicit closure verifies the exact original tuple and committed receipt wins", async () => {
    const attempt = { itemId: context.item.item_id, basis: context.basis, revision: 0 };
    const closed = {
      version: 1,
      ...scope,
      itemId: context.item.item_id,
      actorId: id(9),
      action: "publish",
      expectedRevision: 0,
      expectedBasis: context.basis,
      status: "closed",
      receipt: null,
      closedAt: date,
    };
    expect(await closeMenuPublicationAttempt(scope, attempt, "publish", reply(closed))).toEqual(
      closed,
    );
    const recorded = { ...closed, status: "recorded", receipt, closedAt: null };
    expect(await closeMenuPublicationAttempt(scope, attempt, "publish", reply(recorded))).toEqual(
      recorded,
    );
    for (const value of [
      { ...closed, closedAt: null },
      { ...closed, receipt },
      { ...recorded, receipt: null },
      { ...recorded, receipt: { ...receipt, itemId: id(99) } },
    ])
      expect(menuPublicationCloseResultSchema.safeParse(value).success).toBe(false);
    for (const value of [
      { ...closed, expectedBasis: "c".repeat(32) },
      { ...closed, expectedRevision: 2 },
      { ...closed, action: "withdraw" },
      { ...closed, itemId: id(99) },
    ])
      await expect(
        closeMenuPublicationAttempt(scope, attempt, "publish", reply(value)),
      ).rejects.toThrow();
  });
  test("accepts an authoritative preview with a separate random identity and current reviewed food", () => {
    expect(menuPublicationContextSchema.parse(context)).toEqual(context);
    expect(context.preview?.sku).not.toBe("md-simple-" + context.item.item_id);
    expect(
      menuPublicationPreviewSchema.safeParse({
        ...context.preview,
        foodInformation: { status: "unreviewed" },
      }).success,
    ).toBe(false);
    expect(
      menuPublicationPreviewSchema.safeParse({
        ...context.preview,
        foodInformation: { ...context.preview!.foodInformation, evidence: "private" },
      }).success,
    ).toBe(false);
  });
  test("rejects contradictory eligibility, altered effective prices and injected public privileges", () => {
    for (const value of [
      { ...context, publication: { ...context.publication, eligible: true } },
      { ...context, preview: { ...context.preview, pricePence: 1 } },
      {
        ...context,
        preview: {
          ...context.preview,
          publication: { ...context.preview!.publication, revision: 2 },
        },
      },
      { ...context, preview: { ...context.preview, options: { premium: { pricePence: 1 } } } },
      { ...context, preview: { ...context.preview, replacementPricePence: 100 } },
      {
        ...context,
        preview: {
          ...context.preview,
          publication: { ...context.preview!.publication, sectionId: "unapproved" },
        },
      },
      { ...context, preview: null },
      { ...context, blockers: ["hidden", "hidden"] },
      { ...context, stations: [...context.stations, ...context.stations] },
      { ...context, activePublicationCount: 101 },
    ])
      expect(menuPublicationContextSchema.safeParse(value).success).toBe(false);
  });
  test("context reads bind tenant, kitchen and direct product identity without using list pagination", async () => {
    let called = "";
    const request = (async (name: string, args: unknown) => {
      called = name;
      expect(args).toEqual({
        p_tenant: scope.tenantId,
        p_location: scope.locationId,
        p_item: id(3),
      });
      return context;
    }) as MenuPublicationRequest;
    expect(await readMenuPublicationContext(scope, id(3), request)).toEqual(context);
    expect(called).toBe("mealdeck_ops_menu_publication_context");
    for (const value of [
      { ...context, tenantId: id(90) },
      { ...context, locationId: id(90) },
      { ...context, item: { ...context.item, item_id: id(90) } },
    ])
      await expect(readMenuPublicationContext(scope, id(3), reply(value))).rejects.toThrow();
  });
  test("only approved category targets are offered and SQL allowlist matches the shared reviewed section set", async () => {
    const target = {
      brandId: id(4),
      brandSlug: "loadd",
      brandName: "Load’d",
      categoryId: id(5),
      sectionId: "sides",
      categoryName: "Sides",
    };
    expect(
      (await readMenuPublicationTargets(scope, reply({ version: 1, ...scope, targets: [target] })))
        .targets,
    ).toEqual([target]);
    await expect(
      readMenuPublicationTargets(
        scope,
        reply({ version: 1, ...scope, targets: [{ ...target, sectionId: "secret" }] }),
      ),
    ).rejects.toThrow();
    const sql = readFileSync(
      new URL(
        "../deploy/mealdeck/operations/20261130_simple_menu_publication.sql",
        import.meta.url,
      ),
      "utf8",
    );
    const matched = new Map(
      [...sql.matchAll(/when '([^']+)' then p_section=any\(array\[([^\]]+)\]\)/g)].map((match) => [
        match[1],
        [...match[2]!.matchAll(/'([^']+)'/g)].map((section) => section[1]),
      ]),
    );
    expect(Object.fromEntries(matched)).toEqual(SIMPLE_PRODUCT_SECTIONS);
    for (const blocker of MENU_PUBLICATION_BLOCKERS) expect(sql).toContain(`'${blocker}'`);
  });
  test("publish and explicit exact retry verify original preview, action and next revision", async () => {
    expect(await publishMenuProduct(scope, context, reply(receipt))).toEqual(receipt);
    expect(
      await retryMenuPublication(
        scope,
        { itemId: id(3), basis: context.basis, revision: 0 },
        "publish",
        reply(receipt),
      ),
    ).toEqual(receipt);
    for (const value of [
      { ...receipt, revision: 2 },
      { ...receipt, expectedBasis: "c".repeat(32) },
      { ...receipt, action: "withdraw" },
      { ...receipt, itemId: id(90) },
      true,
    ])
      await expect(publishMenuProduct(scope, context, reply(value))).rejects.toThrow();
    await expect(withdrawMenuProduct(scope, context, reply(receipt))).rejects.toThrow();
  });
  test("creation verifies original exact document and durable request; unknown results cannot confirm a draft", async () => {
    expect(await createMenuProduct(scope, id(10), document, reply(created))).toEqual(created);
    for (const value of [
      { ...created, requestId: id(11) },
      { ...created, receipt: { ...created.receipt, document: { ...document, pricePence: 1 } } },
      { ...created, status: "closed", receipt: null },
      true,
    ])
      await expect(createMenuProduct(scope, id(10), document, reply(value))).rejects.toThrow();
    expect(menuCreateRequestSchema.safeParse({ ...created, status: "unrecorded" }).success).toBe(
      false,
    );
    for (const value of [
      { ...document, name: " bad " },
      { ...document, pricePence: 1.5 },
      { ...document, sku },
      { ...document, categoryId: "wrong" },
    ])
      expect(menuCreateDocumentSchema.safeParse(value).success).toBe(false);
  });
  test("status and closure never send a draft or make a new create request", async () => {
    const requests: string[] = [];
    const request = (async (name: string, args: Record<string, unknown>) => {
      requests.push(name);
      expect(Object.keys(args).sort()).toEqual(["p_close", "p_location", "p_request", "p_tenant"]);
      return { ...created, status: args.p_close ? "closed" : "unrecorded", receipt: null };
    }) as MenuPublicationRequest;
    expect((await readMenuCreateRequest(scope, id(10), false, request)).status).toBe("unrecorded");
    expect((await readMenuCreateRequest(scope, id(10), true, request)).status).toBe("closed");
    expect(requests).toEqual([
      "mealdeck_ops_menu_create_request",
      "mealdeck_ops_menu_create_request",
    ]);
    await expect(
      readMenuCreateRequest(
        scope,
        id(10),
        true,
        reply({ ...created, status: "unrecorded", receipt: null }),
      ),
    ).rejects.toThrow();
  });
  test("history binds scope, cursor, order, total and immutable public preview revision", async () => {
    expect(await readMenuPublicationHistory(scope, id(3), {}, reply(page))).toEqual(page);
    for (const value of [
      { ...page, entries: [entry, entry] },
      { ...page, historyCount: 0 },
      { ...page, historyTruncated: true },
      { ...page, nextBeforeRevision: 1 },
      { ...page, entries: [{ ...entry, preview: null }] },
      { ...page, entries: [{ ...entry, revision: 2 }] },
    ])
      expect(menuPublicationHistorySchema.safeParse(value).success).toBe(false);
    await expect(
      readMenuPublicationHistory(scope, id(3), { beforeRevision: 1 }, reply(page)),
    ).rejects.toThrow();
    await expect(
      readMenuPublicationHistory(scope, id(3), {}, reply({ ...page, historyCount: 2 })),
    ).rejects.toThrow();
    await expect(
      readMenuPublicationHistory(scope, id(3), { limit: 51 }, reply(page)),
    ).rejects.toThrow();
  });
  test("checked route, visibility and preparation responses must verify the requested current effect", async () => {
    expect(await setMenuVisibilityChecked(scope, context, true, reply(context))).toEqual(context);
    await expect(setMenuVisibilityChecked(scope, context, false, reply(context))).rejects.toThrow();
    expect(await setMenuRouteChecked(scope, context, id(6), true, reply(context))).toEqual(context);
    await expect(
      setMenuRouteChecked(scope, context, id(6), false, reply(context)),
    ).rejects.toThrow();
    const pending = { ...context, preview: null, blockers: ["identity_not_prepared" as const] };
    expect(await prepareMenuPublication(scope, pending, reply(context))).toEqual(context);
    await expect(prepareMenuPublication(scope, pending, reply(pending))).rejects.toThrow();
  });
});
