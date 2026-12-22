import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const footer = readFileSync(new URL("../src/components/site-footer.tsx", import.meta.url), "utf8");
const styles = readFileSync(new URL("../src/styles.mealdeck-rebuild.css", import.meta.url), "utf8");

const hero = readFileSync(new URL("../src/components/marketing/marketplace-presence.tsx", import.meta.url), "utf8");
import { MEALDECK_LUTON_MARKETPLACE_LISTINGS as listings } from "../src/lib/mealdeck-marketplace-listings";

describe("MealDeck Luton marketplace links", () => {
  test("ordering links point to the specific Luton stores", () => {
    expect(listings.find((item) => item.id === "uber_eats")?.orderUrl).toBe(
      "https://www.ubereats.com/gb/store/meal-deck-luton/IWmoPuRPWUW1kbGPDpKswg?diningMode=DELIVERY",
    );
    expect(listings.find((item) => item.id === "just_eat")?.orderUrl).toBe(
      "https://www.just-eat.co.uk/restaurants-mealdeck-luton/menu",
    );
    expect(listings.find((item) => item.id === "deliveroo")?.orderUrl).toBe(
      "https://deliveroo.co.uk/menu/London/luton/meal-deck?geohash=gcpxnkuyvjbm",
    );
  });

  test("both surfaces use accessible direct links from the shared list", () => {
    for (const source of [footer, hero]) {
      expect(source).toContain("MEALDECK_LUTON_MARKETPLACE_LISTINGS.map");
      expect(source).toContain("href={orderUrl}");
      expect(source).toContain("Order MealDeck Luton on ${name}");
      expect(source).not.toContain("Just Eat platform website — coming soon");
    }
    const hrefIndex = footer.indexOf("href={orderUrl}");
    const anchor = footer.slice(footer.lastIndexOf("<a", hrefIndex), footer.indexOf(">", hrefIndex));
    expect(anchor).toContain('className="md-app-logo"');
    expect(anchor).toContain('rel="noopener noreferrer"');
    expect(anchor).not.toContain('target="_blank"');
    expect(anchor).not.toContain("onClick=");
    expect(footer).not.toContain("referenceType");
    expect(footer).not.toContain("Six Car Hire");
  });

  test("linked platform logos have visible keyboard focus", () => {
    expect(styles).toContain(".md-app-logo[href]:focus-visible");
  });
});
