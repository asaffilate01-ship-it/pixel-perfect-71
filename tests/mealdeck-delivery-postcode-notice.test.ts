import { describe, expect, test } from "bun:test";
import { deliveryAreaRejectionMessage, parseDeliveryAreaReadback } from "../src/lib/mealdeck-delivery-postcode-notice";

describe("customer-facing delivery postcode rejection", () => {
  test("unverified postcode is not incorrectly labelled outside the radius", () => {
    const text = deliveryAreaRejectionMessage(null);
    expect(text).toContain("couldn't verify");
    expect(text).toContain("no longer be in use");
    expect(text).not.toContain("outside MealDeck");
  });

  test("verified postcode beyond the strict 3-mile radius gets an out-of-area message", () => {
    const text = deliveryAreaRejectionMessage(4831);
    expect(text).toContain("outside MealDeck's 3-mile delivery area");
    expect(text).not.toContain("couldn't verify");
  });
});

test("readback must match the exact postcode and contain a finite canonical distance", () => {
  const expected = "LU4 8NU";
  const area = { postcode: expected, eligible: true, distanceMetres: 4828 };
  expect(parseDeliveryAreaReadback(area, expected)).toEqual(area);
  for (const bad of [null, [], { ...area, postcode: "LU1 1AA" }, { ...area, eligible: "true" }, ...[NaN, Infinity, -1, 2.5, 4829, null, "4828"].map(distanceMetres => ({ ...area, distanceMetres }))]) expect(parseDeliveryAreaReadback(bad, expected)).toBeNull();
  expect(parseDeliveryAreaReadback({ ...area, eligible: false, distanceMetres: null }, expected)?.eligible).toBe(false);
  expect(parseDeliveryAreaReadback({ ...area, eligible: false, distanceMetres: 4829 }, expected)?.distanceMetres).toBe(4829);
  expect(deliveryAreaRejectionMessage(3000)).not.toContain("outside MealDeck");
});
