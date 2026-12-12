import { expect, test } from "bun:test";
import { readLiveCinemaPromoStatus } from "../src/lib/mealdeck-cinema-promotion.server";
import { cinemaPromoRefreshDelay, cinemaPromoPresentation, cinemaPromoConfigMatches } from "../src/lib/mealdeck-cinema-promotion";
const env = {
  MEALDECK_SUPABASE_URL: "https://menufixture.supabase.co",
  MEALDECK_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_menu_fixture_public",
};
const status = (at: string, data: unknown) =>
  readLiveCinemaPromoStatus(env, () => Date.parse(at), (async () =>
    Response.json(data)) as typeof fetch);
const campaign = { minimumPaidPence: 1000, closesAt: "2026-12-12T00:00Z", drawsAt: "2026-12-12T19:00Z", winner: null };
test("only the configured spend offer opens the offer, at UK campaign boundaries", async () => {
  expect((await status("2026-12-02T19:59:59Z", campaign)).phase).toBe("hidden");
  expect((await status("2026-12-02T20:00Z", campaign)).phase).toBe("teaser");
  expect((await status("2026-12-03T00:00Z", { products: ["Box A"] })).phase).toBe("hidden");
  expect((await status("2026-12-02T23:59:59Z", campaign)).phase).toBe("teaser");
  expect((await status("2026-12-03T00:00Z", campaign)).phase).toBe("active");
  const last = await status("2026-12-11T23:59:59Z", campaign);
  expect(last.phase).toBe("active");
  expect(cinemaPromoRefreshDelay(last)).toBe(1000);
  expect((await status("2026-12-12T00:00Z", campaign)).phase).toBe("ended");
});
test("only a published raffle reference reaches the winner notice", async () => {
  const now = "2026-12-12T19:05Z";
  expect((await status(now, { ...campaign, winner: "0712-0053" })).winner).toBe("0712-0053");
  expect((await status(now, { ...campaign, winner: "customer@example.com" })).winner).toBeNull();
  expect((await status("2026-12-16T19:20Z", campaign)).phase).toBe("hidden");
});

test("expired cinema advertising is hidden everywhere; a published result is Offers-only", async () => {
  const active = await status("2026-12-11T23:59:59Z", campaign);
  expect(cinemaPromoPresentation(active)).toBe("advertising");
  expect(cinemaPromoPresentation(active, true)).toBe("advertising");
  const ended = await status("2026-12-12T00:00Z", campaign);
  expect(cinemaPromoPresentation(ended)).toBe("hidden");
  expect(cinemaPromoPresentation(ended, true)).toBe("hidden");
  expect(cinemaPromoPresentation({ ...active, serverNow: ended.serverNow })).toBe("hidden");
  const published = await status("2026-12-12T19:05Z", { ...campaign, winner: "0712-0053" });
  expect(cinemaPromoPresentation(published)).toBe("hidden");
  expect(cinemaPromoPresentation(published, true)).toBe("result");
  expect(cinemaPromoPresentation({ ...published, winner: "customer@example.com" }, true)).toBe("hidden");
  expect(cinemaPromoPresentation({ ...published, serverNow: ended.serverNow }, true)).toBe("hidden");
  expect(cinemaPromoPresentation(await status("2026-12-16T19:20Z", campaign), true)).toBe("hidden");
  expect(cinemaPromoPresentation(null, true)).toBe("hidden");
});

test("draw preflight rejects missing or mismatched closing time, minimum and draw time", async () => {
  expect(cinemaPromoConfigMatches(campaign)).toBe(true);
  for (const config of [null, {}, { ...campaign, minimumPaidPence: "1000" },
    { ...campaign, closesAt: "2026-12-07T00:00Z" },
    { ...campaign, closesAt: undefined }, { ...campaign, drawsAt: "2026-12-07T19:00Z" }]) {
    expect(cinemaPromoConfigMatches(config)).toBe(false);
    expect((await status("2026-12-12T19:05Z", config)).approved).toBe(false);
  }
});
