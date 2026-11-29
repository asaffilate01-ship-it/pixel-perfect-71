import { describe, expect, test } from "bun:test";
import {
  checkIngredientRequest,
  clearIngredientRecovery,
  ingredientDocumentFromDetail,
  makeIngredientAttempt,
  parseIngredientDetail,
  readIngredientDetail,
  readIngredientRecovery,
  retainIngredientRecovery,
  saveIngredientAttempt,
  type IngredientDetail,
  type IngredientDocument,
  type IngredientRecoveryMarker,
  type IngredientRecoveryStore,
  type IngredientRequest,
} from "../src/lib/mealdeck-ingredient-provenance";

const id = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const scope = { tenantId: id(1), locationId: id(2), actorId: id(3) };
const document: IngredientDocument = {
  name: "Synthetic flour",
  baseUnit: "g",
  allergens: ["wheat"],
  reorderThreshold: 10,
  active: true,
  source: {
    supplier: "Synthetic supplier",
    productCode: "FIXTURE-1",
    specification: "Synthetic label revision A",
    evidence: "PRIVATE fixture supplier notes",
    checkedOn: "2026-01-01",
  },
};
const canonical = {
  name: document.name,
  baseUnit: document.baseUnit,
  allergens: document.allergens,
  reorderThreshold: 10,
  active: true,
  updatedAt: "2026-11-29T12:00:00Z",
};
const detail: IngredientDetail = {
  tenantId: scope.tenantId,
  locationId: scope.locationId,
  ingredientId: id(4),
  revision: 1,
  snapshot: "a".repeat(32),
  ingredient: canonical,
  source: document.source,
  unitLocked: false,
  affectedRecipes: [],
  affectedRecipeCount: 0,
  affectedRecipeLimit: 100,
  affectedRecipeTruncated: false,
  history: [
    {
      revision: 1,
      action: "created",
      origin: "checked_editor",
      before: null,
      after: { ingredient: canonical, source: document.source },
      changeNote: "Synthetic source review",
      recordedAt: canonical.updatedAt,
    },
  ],
  historyCount: 1,
  historyLimit: 20,
  historyTruncated: false,
};
const request = (work: (name: string, parameters: Record<string, unknown>) => unknown) =>
  (async (name: string, parameters: Record<string, unknown> = {}) =>
    work(name, parameters)) as IngredientRequest;
const marker: IngredientRecoveryMarker = { ...scope, requestId: id(5), ingredientId: null };
const memory = () => {
  const values = new Map<string, string>();
  const store: IngredientRecoveryStore = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
  return { store, values };
};

describe("ingredient source boundaries and checked transport", () => {
  test("detail read binds exact tenant, kitchen and ingredient and rejects partial/truncated metadata", async () => {
    expect(parseIngredientDetail(detail, scope, id(4))).toEqual(detail);
    for (const bad of [
      { ...detail, tenantId: id(9) },
      { ...detail, locationId: id(9) },
      { ...detail, ingredientId: id(9) },
      { ...detail, historyCount: 2 },
      { ...detail, historyTruncated: true },
      { ...detail, affectedRecipeCount: 1 },
      { ...detail, actorId: id(3) },
      {
        ...detail,
        history: [
          {
            ...detail.history[0],
            after: {
              ...detail.history[0]!.after,
              source: { ...document.source, evidence: "Other source" },
            },
          },
        ],
      },
    ])
      expect(() => parseIngredientDetail(bad, scope, id(4))).toThrow("verified");
    expect(
      await readIngredientDetail(
        scope,
        id(4),
        request((name, parameters) => {
          expect(name).toBe("mealdeck_ops_ingredient_detail");
          expect(parameters).toEqual({ p_tenant: id(1), p_location: id(2), p_ingredient: id(4) });
          return detail;
        }),
      ),
    ).toEqual(detail);
  });
  test("new and existing attempts retain precise source state without publishing allergen assurances", () => {
    const created = makeIngredientAttempt(null, document, "Synthetic source review", false, id(5));
    expect(created.ingredientId).toBeNull();
    expect(created.expectedRevision).toBe(0);
    expect(created.expectedSnapshot).toBeNull();
    const edited = makeIngredientAttempt(
      detail,
      { ...document, source: { ...document.source, specification: "Synthetic revision B" } },
      "Supplier label changed",
      false,
      id(6),
    );
    expect(edited.expectedRevision).toBe(1);
    expect(edited.expectedSnapshot).toBe(detail.snapshot);
    expect(edited.ingredientId).toBe(id(4));
    expect(ingredientDocumentFromDetail(detail)).toEqual(document);
    expect(edited.document.source.evidence).toBe(document.source.evidence);
    expect(
      makeIngredientAttempt(
        null,
        { ...document, allergens: [] },
        "Unknown source terms",
        false,
        id(7),
      ).document.allergens,
    ).toEqual([]);
  });
  test("unit dependencies, archive impacts, hidden controls, date and precision errors fail before dispatch", () => {
    expect(() =>
      makeIngredientAttempt(
        { ...detail, unitLocked: true },
        { ...document, baseUnit: "ml" },
        "Changing base unit",
        false,
        id(5),
      ),
    ).toThrow("unit");
    expect(() =>
      makeIngredientAttempt(
        { ...detail, affectedRecipeCount: 1 },
        { ...document, active: false },
        "Archive source record",
        false,
        id(5),
      ),
    ).toThrow("impacts");
    expect(
      makeIngredientAttempt(
        { ...detail, affectedRecipeCount: 1 },
        { ...document, active: false },
        "Archive source record",
        true,
        id(5),
      ).acknowledgeImpacts,
    ).toBe(true);
    for (const bad of [
      { ...document, name: "x" },
      { ...document, allergens: ["milk", "MILK"] },
      { ...document, reorderThreshold: 0.0001 },
      { ...document, allergens: ["x".repeat(81)] },
      { ...document, source: { ...document.source, evidence: "foo\u202eSECRET" } },
      { ...document, source: { ...document.source, checkedOn: "2026-02-30" } },
      { ...document, source: { ...document.source, checkedOn: "2099-01-01" } },
    ])
      expect(() =>
        makeIngredientAttempt(null, bad, "Synthetic source review", false, id(5)),
      ).toThrow();
    expect(
      makeIngredientAttempt(
        null,
        { ...document, source: { ...document.source, evidence: "Synthetic\tlabel\r\nreference" } },
        "Synthetic source review",
        false,
        id(5),
      ),
    ).toBeDefined();
  });
  test("save uses the exact request ID/baseline and validates its immutable source receipt", async () => {
    const attempt = makeIngredientAttempt(null, document, "Synthetic source review", false, id(5));
    expect(
      await saveIngredientAttempt(
        scope,
        attempt,
        request((name, parameters) => {
          expect(name).toBe("mealdeck_ops_save_ingredient_provenance");
          expect(parameters.p_request).toBe(id(5));
          expect(parameters.p_document).toEqual(document);
          expect(parameters.p_ingredient).toBeNull();
          expect(parameters.p_expected_revision).toBe(0);
          expect(parameters.p_expected_snapshot).toBeNull();
          return detail;
        }),
      ),
    ).toEqual(detail);
    for (const bad of [
      { ...detail, revision: 2 },
      { ...detail, source: { ...document.source, evidence: "Other reference" } },
      { ...detail, history: [{ ...detail.history[0], origin: "database" }] },
      { ...detail, history: [{ ...detail.history[0], changeNote: "Other note" }] },
    ])
      await expect(
        saveIngredientAttempt(
          scope,
          attempt,
          request(() => bad),
        ),
      ).rejects.toThrow();
  });
  test("status recovery accepts only the exact scoped request and never synthesizes a retry", async () => {
    const attempt = makeIngredientAttempt(null, document, "Synthetic source review", false, id(5));
    let calls = 0;
    const recorded = await checkIngredientRequest(
      scope,
      marker,
      false,
      attempt,
      request((name, parameters) => {
        calls++;
        expect(name).toBe("mealdeck_ops_ingredient_request");
        expect(parameters.p_close).toBe(false);
        return { state: "recorded", requestId: id(5), record: detail };
      }),
    );
    expect(recorded.state).toBe("recorded");
    expect(calls).toBe(1);
    expect(
      (
        await checkIngredientRequest(
          scope,
          marker,
          true,
          null,
          request(() => ({ state: "closed", requestId: id(5) })),
        )
      ).state,
    ).toBe("closed");
    expect(
      (
        await checkIngredientRequest(
          scope,
          marker,
          false,
          null,
          request(() => ({ state: "recorded", requestId: id(5), record: detail })),
        )
      ).state,
    ).toBe("recorded");
    for (const bad of [
      { state: "open", requestId: id(9) },
      { state: "closed", requestId: id(5), record: detail },
      { state: "recorded", requestId: id(5), record: { ...detail, tenantId: id(9) } },
    ])
      await expect(
        checkIngredientRequest(
          scope,
          marker,
          false,
          null,
          request(() => bad),
        ),
      ).rejects.toThrow();
  });
});

describe("minimal ingredient recovery markers", () => {
  test("stores only actor/scope/request/ingredient IDs, never supplier evidence or draft text", () => {
    const { store, values } = memory();
    expect(readIngredientRecovery(scope, store)).toBeNull();
    retainIngredientRecovery(marker, store);
    expect(readIngredientRecovery(scope, store)).toEqual(marker);
    const stored = [...values.values()][0]!;
    expect(JSON.parse(stored)).toEqual(marker);
    expect(stored).not.toContain("PRIVATE");
    expect(stored).not.toContain("source");
    expect(readIngredientRecovery({ ...scope, actorId: id(9) }, store)).toBeNull();
    expect(readIngredientRecovery({ ...scope, locationId: id(9) }, store)).toBeNull();
    clearIngredientRecovery(marker, store);
    expect(values.size).toBe(0);
  });
  test("a different unresolved marker cannot be overwritten or cleared", () => {
    const { store } = memory();
    retainIngredientRecovery(marker, store);
    expect(() => retainIngredientRecovery({ ...marker, requestId: id(8) }, store)).toThrow(
      "previous",
    );
    expect(() => clearIngredientRecovery({ ...marker, requestId: id(8) }, store)).toThrow(
      "different",
    );
    expect(readIngredientRecovery(scope, store)).toEqual(marker);
  });
  test("corrupt, cross-actor or unavailable recovery storage fails closed", () => {
    const { store, values } = memory();
    retainIngredientRecovery(marker, store);
    const key = [...values.keys()][0]!;
    values.set(key, JSON.stringify({ ...marker, actorId: id(9) }));
    expect(() => readIngredientRecovery(scope, store)).toThrow();
    values.set(key, "invalid json");
    expect(() => readIngredientRecovery(scope, store)).toThrow();
    expect(() =>
      retainIngredientRecovery(marker, {
        ...store,
        getItem: () => null,
        setItem: () => {
          throw new Error("blocked");
        },
      }),
    ).toThrow("blocked");
    expect(() =>
      retainIngredientRecovery(marker, { ...store, getItem: () => null, setItem: () => {} }),
    ).toThrow("retained");
  });
});
