import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  FoodReviewHistoryEntryView,
  FoodReviewSourceComparison,
} from "../src/components/ops/food-information-panel";
import type {
  FoodReviewContext,
  FoodReviewHistoryEntry,
  FoodReviewSource,
} from "../src/lib/mealdeck-food-review-history";

const id = (value: number) => `c0000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const recordedAt = "2026-06-14T12:00:00.000Z";
const source = (name: string): FoodReviewSource => ({
  version: 1,
  product: {
    itemId: id(3),
    name,
    description: "Synthetic test product",
    allergens: ["Recorded milk term"],
    dietary: {},
    productVersion: 1,
  },
  recipe: {
    recipeId: id(4),
    version: 2,
    updatedAt: recordedAt,
    yieldUnits: "2.000",
    prepMinutes: 10,
    instructions: "Synthetic recipe method",
  },
  ingredients: [
    {
      ingredientId: id(5),
      name: "Synthetic ingredient",
      unit: "g",
      allergens: ["Milk"],
      active: false,
      updatedAt: recordedAt,
      quantity: "100.000",
      wastePercent: "2.50",
      provenanceRevision: 3,
    },
  ],
});
const document = {
  serving: "One synthetic portion",
  ingredients: "Synthetic rice and milk",
  contains: ["milk" as const],
  mayContain: ["sesame" as const],
  crossContact: "Synthetic preparation assessment",
  evidence: "PRIVATE-REVIEW-EVIDENCE",
};
const context = (): FoodReviewContext => ({
  version: 1,
  tenantId: id(1),
  locationId: id(2),
  record: {
    itemId: id(3),
    itemName: "Current product",
    revision: 4,
    basis: "a".repeat(32),
    status: "needs_review",
    document,
    reviewedAt: recordedAt,
    updatedAt: recordedAt,
  },
  currentSource: source("Current product"),
  reviewedSource: {
    revision: 4,
    coverage: "captured",
    source: source("Previously reviewed product"),
  },
  comparison: {
    coverage: "captured",
    changed: true,
    reasons: ["product_details", "ingredient_source"],
    changedIngredientIds: [id(5)],
  },
});
const entry = (): FoodReviewHistoryEntry => ({
  revision: 4,
  origin: "captured",
  basis: "a".repeat(32),
  document,
  reviewed: true,
  attested: true,
  reviewedAt: recordedAt,
  recordedAt,
  source: source("Historically reviewed product"),
});

describe("food review source and history presentation", () => {
  test("current, approved and retained draft sources remain separately identifiable", () => {
    const before = source("Original draft product");
    const html = renderToStaticMarkup(
      <FoodReviewSourceComparison context={context()} draftSource={before} stale={false} />,
    );
    expect(html).toContain("Current product, recipe and ingredients");
    expect(html).toContain("Current product");
    expect(html).toContain("Sources at reviewed revision 4");
    expect(html).toContain("Previously reviewed product");
    expect(html).toContain("Sources retained with this draft");
    expect(html).toContain("Original draft product");
    expect(html).toContain("An ingredient source record changed");
    expect(html).toContain("draft text has not been replaced or inferred");
    expect(html).not.toContain("PRIVATE-REVIEW-EVIDENCE");
    expect(before.product.name).toBe("Original draft product");
  });

  test("legacy approval has no reconstructed historical source snapshot", () => {
    const record = context();
    record.reviewedSource = { revision: 4, coverage: "legacy", source: null };
    record.comparison = {
      coverage: "legacy",
      changed: true,
      reasons: ["legacy_source_unknown"],
      changedIngredientIds: [],
    };
    const html = renderToStaticMarkup(
      <FoodReviewSourceComparison
        context={record}
        draftSource={record.currentSource}
        stale={false}
      />,
    );
    expect(html).toContain("historical sources are unknown");
    expect(html).toContain("Current product");
    expect(html).not.toContain("Sources at reviewed revision");
    expect(html).not.toContain("Previously reviewed product");
    expect(html).not.toContain("Sources retained with this draft");
  });

  test("unreviewed and stale reads do not claim source approval", () => {
    const record = context();
    record.record.status = "unreviewed";
    record.record.reviewedAt = null;
    record.reviewedSource = { revision: null, coverage: "none", source: null };
    record.comparison = { coverage: "none", changed: false, reasons: [], changedIngredientIds: [] };
    const html = renderToStaticMarkup(
      <FoodReviewSourceComparison context={record} draftSource={null} stale />,
    );
    expect(html).toContain("No earlier reviewed source snapshot");
    expect(html).toContain("source view needs refreshing before approval");
    expect(html).not.toContain("Current sources match reviewed revision");
  });

  test("no recipe and a recipe with no ingredient lines are distinct observations", () => {
    const record = context();
    record.currentSource = { ...record.currentSource, recipe: null, ingredients: [] };
    const missing = renderToStaticMarkup(
      <FoodReviewSourceComparison context={record} draftSource={null} stale={false} />,
    );
    expect(missing).toContain("No recipe is linked to this product");
    record.currentSource = { ...source("Empty recipe product"), ingredients: [] };
    const empty = renderToStaticMarkup(
      <FoodReviewSourceComparison context={record} draftSource={null} stale={false} />,
    );
    expect(empty).toContain("This recipe has no recorded ingredient lines");
    expect(empty).not.toContain("No recipe is linked to this product");
  });

  test("source amounts, archived status and UK business time remain explicit references", () => {
    const record = context();
    const html = renderToStaticMarkup(
      <FoodReviewSourceComparison context={record} draftSource={null} stale={false} />,
    );
    expect(html).toContain("100.000 g");
    expect(html).toContain("2.50% · Archived ingredient");
    expect(html).toContain("Source revision 3");
    expect(html).toContain("13:00:00");
    expect(html).toContain('dateTime="2026-06-14T12:00:00.000Z"');
    expect(html).toContain(
      "do not supply a customer allergen declaration or establish dietary suitability",
    );
  });

  test("captured history shows its saved declaration and original source without current-state claims", () => {
    const historical = entry();
    const html = renderToStaticMarkup(<FoodReviewHistoryEntryView entry={historical} />);
    expect(html).toContain("Revision 4 · Published review");
    expect(html).toContain("Source snapshot captured with this saved revision");
    expect(html).toContain("Historically reviewed product");
    expect(html).toContain("PRIVATE-REVIEW-EVIDENCE");
    expect(html).toContain("Contains");
    expect(html).toContain("Milk");
    expect(html).toContain("Sesame");
    expect(html).not.toContain("Currently approved");
  });

  test("legacy history and saved drafts do not invent captured sources or publication", () => {
    const historical: FoodReviewHistoryEntry = {
      ...entry(),
      origin: "legacy_baseline",
      source: null,
      attested: null,
      reviewed: false,
      reviewedAt: null,
    };
    const html = renderToStaticMarkup(<FoodReviewHistoryEntryView entry={historical} />);
    expect(html).toContain("Revision 4 · Saved draft");
    expect(html).toContain("Historical recipe and ingredient source details were not captured");
    expect(html).not.toContain("Source records saved with this revision");
    expect(html).not.toContain("Published review");
  });

  test("staff evidence and source text are escaped as text", () => {
    const historical = entry();
    historical.document = { ...historical.document, evidence: "<script>secret()</script>" };
    historical.source = source("<img src=x onerror=alert(1)>");
    const html = renderToStaticMarkup(<FoodReviewHistoryEntryView entry={historical} />);
    expect(html).toContain("&lt;script&gt;secret()&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img src=x");
  });
});
