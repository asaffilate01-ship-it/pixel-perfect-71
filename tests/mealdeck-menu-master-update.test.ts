import { describe, expect, test } from "bun:test";
import {
  buildMenuMasterUpdateInput,
  menuMasterExpected,
  verifyMenuMasterUpdateResult,
} from "../src/lib/mealdeck-menu-master-update";

const tenant = "11000000-0000-4000-8000-000000000001";
const item = {
  item_id: "11000000-0000-4000-8000-000000000002",
  item_name: "Original dish",
  description: null,
  price_pence: 699,
  active: true,
};
const proposed = {
  name: "Changed dish",
  description: "Reviewed description",
  pricePence: 749,
  active: true,
};

describe("atomic menu master update boundary", () => {
  test("freezes the exact prior values independently of the new values", () => {
    const before = { ...item };
    const input = buildMenuMasterUpdateInput(tenant, before, proposed);
    before.item_name = "Later mutation";
    before.price_pence = 999;
    expect(input.p_expected).toEqual({
      name: "Original dish",
      description: null,
      price_pence: 699,
      active: true,
    });
    expect(input.p_name).toBe("Changed dish");
    expect(input.p_price_pence).toBe(749);
    expect(input.p_description).toBe("Reviewed description");
  });

  test("deactivation compares against the still-active baseline", () => {
    const input = buildMenuMasterUpdateInput(tenant, item, {
      name: item.item_name,
      description: item.description,
      pricePence: item.price_pence,
      active: false,
    });
    expect(input.p_active).toBe(false);
    expect(input.p_expected.active).toBe(true);
    expect(input.p_expected.description).toBeNull();
    expect(menuMasterExpected({ ...item, description: "" }).description).toBe("");
  });

  test("uses canonical price and ignores unrelated location/food metadata", () => {
    const original = { ...item, location_price_pence: 299, visible: false, allergens: ["milk"] };
    expect(menuMasterExpected(original)).toEqual({
      name: item.item_name,
      description: null,
      price_pence: 699,
      active: true,
    });
    expect(
      buildMenuMasterUpdateInput(tenant, original, { ...proposed, name: "  Changed dish  " })
        .p_name,
    ).toBe("Changed dish");
  });

  test("rejects invalid scope, incomplete baselines and invalid proposed amounts", () => {
    expect(() => buildMenuMasterUpdateInput("not-a-tenant", item, proposed)).toThrow();
    expect(() =>
      buildMenuMasterUpdateInput(tenant, { ...item, item_id: "not-an-item" }, proposed),
    ).toThrow();
    for (const price of [-1, 1.5, 1_000_001, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() =>
        buildMenuMasterUpdateInput(tenant, item, { ...proposed, pricePence: price }),
      ).toThrow();
    expect(() => menuMasterExpected({ ...item, description: undefined as never })).toThrow();
    expect(() => buildMenuMasterUpdateInput(tenant, item, { ...proposed, name: " " })).toThrow();
  });

  test("accepts only the exact confirmed scoped saved values", () => {
    const input = buildMenuMasterUpdateInput(tenant, item, proposed);
    const result = {
      version: 1,
      tenantId: tenant,
      itemId: item.item_id,
      saved: {
        name: proposed.name,
        description: proposed.description,
        price_pence: proposed.pricePence,
        active: proposed.active,
      },
    };
    expect(verifyMenuMasterUpdateResult(input, result)).toBe(true);
    for (const reply of [
      true,
      null,
      {},
      { ...result, version: 2 },
      { ...result, extra: true },
      { ...result, tenantId: item.item_id },
      { ...result, itemId: tenant },
      { ...result, saved: { ...result.saved, name: "Different" } },
      { ...result, saved: { ...result.saved, description: null } },
      { ...result, saved: { ...result.saved, price_pence: 699 } },
      { ...result, saved: { ...result.saved, active: false } },
      { ...result, saved: { ...result.saved, internal: "not-public" } },
    ])
      expect(() => verifyMenuMasterUpdateResult(input, reply)).toThrow(/could not be verified/);
  });

  test("does not turn an empty-description result into confirmation of null", () => {
    const input = buildMenuMasterUpdateInput(tenant, item, { ...proposed, description: null });
    const result = {
      version: 1,
      tenantId: tenant,
      itemId: item.item_id,
      saved: {
        name: proposed.name,
        description: "",
        price_pence: proposed.pricePence,
        active: true,
      },
    };
    expect(() => verifyMenuMasterUpdateResult(input, result)).toThrow(/could not be verified/);
    expect(
      verifyMenuMasterUpdateResult(input, {
        ...result,
        saved: { ...result.saved, description: null },
      }),
    ).toBe(true);
  });
});
