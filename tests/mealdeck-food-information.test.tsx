import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FoodInformation } from "../src/components/menus/food-information";
import {
  emptyFoodDocument,
  FOOD_ALLERGENS,
  parsePublicFoodInformation,
  validateFoodInformationDraft,
  type OpsFoodInformation,
  type FoodInformationDocument,
} from "../src/lib/mealdeck-food-information";
import {
  readFoodInformation,
  saveFoodInformation,
  type FoodInformationRequest,
} from "../src/lib/mealdeck-ops-food-information";
import {
  handlePublicMenuRequest,
  sanitizePublicMenuSnapshot,
} from "../src/lib/mealdeck-public-menu.server";
import {
  hydrateMealDeckPublicMenu,
  parseMealDeckPublicMenu,
} from "../src/lib/mealdeck-public-menu";
import { launchMenuBrands } from "../src/lib/launch-menu-catalogue";

const id = (value: number) => "10000000-0000-4000-8000-" + String(value).padStart(12, "0");
const scope = { tenantId: id(1), locationId: id(2), itemId: id(3) };
const date = "2026-11-29T12:00:00Z";
const document: FoodInformationDocument = {
  serving: "Synthetic fixture portion",
  ingredients: "Synthetic ingredients with wheat and milk.",
  contains: ["gluten_cereals", "milk"],
  mayContain: ["sesame"],
  crossContact: "Synthetic shared-preparation assessment.",
  evidence: "PRIVATE supplier fixture reference",
};
const previous: OpsFoodInformation = {
  itemId: scope.itemId,
  itemName: "Fixture product",
  revision: 0,
  basis: "a".repeat(32),
  status: "unreviewed",
  document: emptyFoodDocument(),
  reviewedAt: null,
  updatedAt: null,
};
const published = { status: "reviewed" as const, ...document, reviewedAt: date };
const rpc = (work: (name: string, params: Record<string, unknown>) => unknown) =>
  (async (name: string, params: Record<string, unknown> = {}) =>
    work(name, params)) as FoodInformationRequest;

describe("food information safety and customer projection", () => {
  test("missing, legacy, malformed and stale records stay unknown", () => {
    for (const value of [
      undefined,
      null,
      [],
      {},
      { allergens: [] },
      { status: "needs_review", ...document },
      { ...published, contains: ["invented"] },
      { ...published, mayContain: ["milk"] },
      { ...published, reviewedAt: "yesterday" },
      { ...published, ingredients: "" },
    ])
      expect(parsePublicFoodInformation(value)).toEqual({ status: "unreviewed" });
    expect(FOOD_ALLERGENS).toHaveLength(14);
  });

  test("private evidence, staff identities, and draft fields never survive the public parser", () => {
    const safe = parsePublicFoodInformation({ ...published, reviewerId: id(7), unitCost: 3 });
    expect(JSON.stringify(safe)).not.toContain("PRIVATE");
    expect(safe).not.toHaveProperty("reviewerId");
    expect(safe).not.toHaveProperty("unitCost");
    expect(
      parsePublicFoodInformation({
        status: "unreviewed",
        ingredients: "DRAFT SECRET",
        evidence: "PRIVATE",
      }),
    ).toEqual({ status: "unreviewed" });
  });

  test("human review needs evidence and cross-contact information; drafts do not imply completion", () => {
    expect(validateFoodInformationDraft(emptyFoodDocument(), false)).toBeNull();
    expect(validateFoodInformationDraft(emptyFoodDocument(), true)).toContain("evidence");
    expect(validateFoodInformationDraft(document, true)).toBeNull();
    expect(
      validateFoodInformationDraft({ ...document, contains: ["milk"], mayContain: ["milk"] }, true),
    ).not.toBeNull();
    expect(
      validateFoodInformationDraft({ ...document, evidence: "foo\u202eSECRET" }, false),
    ).not.toBeNull();
    for (const character of [
      "\u0000",
      "\u000b",
      "\u001f",
      "\u007f",
      "\u009f",
      "\u200b",
      "\u2028",
      "\u2029",
    ])
      expect(
        validateFoodInformationDraft(
          { ...document, ingredients: `Synthetic${character}ingredient` },
          false,
        ),
      ).not.toBeNull();
    expect(
      validateFoodInformationDraft(
        { ...document, ingredients: "Synthetic\tingredient\r\nwith a second line" },
        false,
      ),
    ).toBeNull();
    expect(
      validateFoodInformationDraft({ ...document, ingredients: "x".repeat(3001) }, false),
    ).not.toBeNull();
  });

  test("reviewed empty lists have explicit limits and customisations cannot inherit an allergy guarantee", () => {
    const html = renderToStaticMarkup(
      <FoodInformation information={{ ...published, contains: [], mayContain: [] }} customised />,
    );
    expect(html).toContain("No listed allergen groups declared in this reviewed record");
    expect(html).toContain("do not establish that the food is allergen-free");
    expect(html).toContain("selected options, extras and substitutions");
    expect(html).not.toContain("PRIVATE");
    const unknown = renderToStaticMarkup(<FoodInformation />);
    expect(unknown).toContain("have not been confirmed");
    expect(unknown).not.toContain("when we launch");
  });

  test("safe live metadata survives the actual public sanitizer, browser parser and catalogue hydration", () => {
    const brand = launchMenuBrands[0]!;
    const item = brand.sections[0]!.items[0]!;
    const base = {
      available: true,
      checkedAt: date,
      items: [
        {
          sku: item.id,
          name: item.name,
          description: null,
          pricePence: 100,
          options: {},
          replacementPricePence: null,
          foodInformation: published,
        },
      ],
    };
    const safe = sanitizePublicMenuSnapshot(base);
    expect(JSON.stringify(safe)).not.toContain("PRIVATE");
    const parsed = parseMealDeckPublicMenu(safe)!;
    const hydrated = hydrateMealDeckPublicMenu(parsed).find((row) => row.id === brand.id)!
      .sections[0]!.items[0]!;
    expect(hydrated.foodInformation).toEqual(parsePublicFoodInformation(published));
    const missing = hydrateMealDeckPublicMenu({ ...safe, items: [] }).find(
      (row) => row.id === brand.id,
    )!.sections[0]!.items[0]!;
    expect(missing.foodInformation).toEqual({ status: "unreviewed" });
  });

  test("only an absent extension permits old-menu fallback, and no backend errors or evidence leak", async () => {
    const env = {
      MEALDECK_SUPABASE_URL: "https://foodfixture.supabase.co",
      MEALDECK_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_food_fixture_public",
    };
    const calls: string[] = [];
    const response = await handlePublicMenuRequest(
      new Request("https://mealdeck.co.uk/api/public/menu"),
      env,
      (async (input: RequestInfo | URL) => {
        calls.push(String(input));
        if (calls.length <= 2)
          return Response.json({ code: "PGRST202", message: "missing" }, { status: 404 });
        return Response.json({ available: true, checkedAt: date, items: [] });
      }) as typeof fetch,
    );
    expect(response.status).toBe(200);
    expect(calls[0]).toEndWith("/mealdeck_public_menu_with_publications");
    expect(calls[1]).toEndWith("/mealdeck_public_menu_with_food_information");
    expect(calls[2]).toEndWith("/mealdeck_public_menu");
    for (const code of ["42501", "XX000"]) {
      let count = 0;
      const failure = await handlePublicMenuRequest(
        new Request("https://mealdeck.co.uk/api/public/menu"),
        env,
        (async () => {
          count++;
          return Response.json({ code, message: "PRIVATE ERROR" }, { status: 403 });
        }) as typeof fetch,
      );
      expect(failure.status).toBe(503);
      expect(count).toBe(1);
      expect(await failure.text()).not.toContain("PRIVATE");
    }
  });
});

describe("food information authenticated transport", () => {
  test("read binds the exact requested product", async () => {
    await expect(
      readFoodInformation(
        scope,
        rpc(() => ({ ...previous, itemId: id(99) })),
      ),
    ).rejects.toThrow("verified");
    expect(
      await readFoodInformation(
        scope,
        rpc((name, params) => {
          expect(name).toBe("mealdeck_ops_food_information");
          expect(params.p_item).toBe(scope.itemId);
          return previous;
        }),
      ),
    ).toEqual(previous);
  });
  test("save carries the read revision/basis and explicit attestation and verifies the exact saved result", async () => {
    const result = {
      ...previous,
      revision: 1,
      document,
      status: "reviewed",
      reviewedAt: date,
      updatedAt: date,
    };
    await expect(
      saveFoodInformation(
        scope,
        previous,
        document,
        true,
        false,
        rpc(() => {
          throw new Error("must not call");
        }),
      ),
    ).rejects.toThrow("Confirm");
    const saved = await saveFoodInformation(
      scope,
      previous,
      document,
      true,
      true,
      rpc((name, params) => {
        expect(name).toBe("mealdeck_ops_save_food_information_checked");
        expect(params.p_expected_revision).toBe(0);
        expect(params.p_expected_basis).toBe(previous.basis);
        expect(params.p_attested).toBe(true);
        return result;
      }),
    );
    expect(saved.document).toEqual(document);
    for (const bad of [
      { ...result, revision: 0 },
      { ...result, itemId: id(90) },
      { ...result, document: { ...document, contains: ["fish"] } },
    ])
      await expect(
        saveFoodInformation(
          scope,
          previous,
          document,
          true,
          true,
          rpc(() => bad),
        ),
      ).rejects.toThrow();
  });
});
