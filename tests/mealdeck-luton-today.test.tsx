import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { mealDeckLutonTodayAt } from "../src/lib/mealdeck-launch-schedule";
import {
  lutonTradingStatus,
  parseLutonTradingAnswer,
  type LutonTradingAnswer,
} from "../src/lib/mealdeck-luton-trading";
import { LutonTodayBadge, LutonTodayHours } from "../src/components/luton-today-hours";

const at = (iso: string) => mealDeckLutonTodayAt(Date.parse(iso));
const answer = (
  state: "online" | "busy" | "paused" | "closed",
  available = state === "online" || state === "busy",
): LutonTradingAnswer => ({
  available,
  kitchen: { state, collectionEstimateMinutes: 30 },
  serverNow: 0,
});

describe("Luton Monday hours", () => {
  test("Monday is open 5pm–11pm UK time: before, during and after", () => {
    // Monday 21 December 2026, GMT.
    expect(at("2026-12-21T16:59:59Z")).toMatchObject({ label: "Monday · 5pm–11pm", phase: "before" });
    expect(at("2026-12-21T17:00:00Z")).toMatchObject({ label: "Monday · 5pm–11pm", phase: "open" });
    expect(at("2026-12-21T22:59:59Z")?.phase).toBe("open");
    expect(at("2026-12-21T23:00:00Z")).toMatchObject({ weekday: "Monday", phase: "after" });
    expect(at("2026-12-21T00:00:00Z")).toMatchObject({ weekday: "Monday", phase: "before" });
  });

  test("UK summer time moves the Monday window by an hour in UTC", () => {
    // Monday 22 June 2026, BST: 5pm local is 16:00Z, 11pm local is 22:00Z.
    expect(at("2026-06-22T15:59:59Z")).toMatchObject({ label: "Monday · 5pm–11pm", phase: "before" });
    expect(at("2026-06-22T16:00:00Z")?.phase).toBe("open");
    expect(at("2026-06-22T21:59:59Z")?.phase).toBe("open");
    expect(at("2026-06-22T22:00:00Z")?.phase).toBe("after");
    // 23:30Z on Sunday is already Monday in the UK during summer time.
    expect(at("2026-06-21T23:30:00Z")).toMatchObject({ weekday: "Monday", phase: "before" });
  });

  test("other days keep their own hours and a bad clock gives nothing", () => {
    expect(at("2026-12-25T16:00:00Z")?.label).toBe("Friday · 4pm–11pm");
    expect(mealDeckLutonTodayAt(Number.NaN)).toBeNull();
  });
});

describe("Open now", () => {
  const before = at("2026-12-21T16:00:00Z");
  const during = at("2026-12-21T18:00:00Z");
  const after = at("2026-12-21T23:30:00Z");

  test("needs regular hours and the server accepting new orders", () => {
    expect(lutonTradingStatus(during, answer("online"))).toMatchObject({ text: "Open now", openNow: true });
    expect(lutonTradingStatus(during, answer("busy"))).toMatchObject({ text: "Open now · Busy", openNow: true });
    expect(lutonTradingStatus(during, answer("online", false))).toMatchObject({
      text: "Ordering unavailable right now",
      openNow: false,
    });
  });

  test("a staff pause or closure wins during Monday hours", () => {
    expect(lutonTradingStatus(during, answer("paused"))).toMatchObject({ text: "New orders paused", openNow: false });
    expect(lutonTradingStatus(during, answer("closed"))).toMatchObject({ text: "Closed to new orders", openNow: false });
    expect(lutonTradingStatus(during, answer("paused")).staffNote).toContain("paused");
  });

  test("before and after hours never say open, even while the website takes orders", () => {
    expect(lutonTradingStatus(before, answer("online"))).toMatchObject({ text: "Opens 5pm", openNow: false });
    expect(lutonTradingStatus(after, answer("online"))).toMatchObject({
      text: "Regular hours have ended today",
      openNow: false,
    });
    expect(lutonTradingStatus(after, answer("online")).staffNote).toContain("after regular hours");
    expect(lutonTradingStatus(before, answer("closed")).text).toBe("Closed to new orders");
  });

  test("no answer, an unreadable answer or a missing kitchen state is unknown, never open", () => {
    for (const none of [null, { available: true, kitchen: null, serverNow: 0 }])
      expect(lutonTradingStatus(during, none)).toMatchObject({
        tone: "unknown",
        text: "Live status not confirmed",
        openNow: false,
      });
    expect(parseLutonTradingAnswer(null)).toBeNull();
    expect(parseLutonTradingAnswer({ available: true, kitchen: { state: "online" } })).toBeNull();
    expect(parseLutonTradingAnswer({ available: "yes", openingOffer: { serverNow: "2026-12-21T18:00:00Z" } })).toBeNull();
    expect(
      parseLutonTradingAnswer({
        available: true,
        kitchen: { state: "online", collectionEstimateMinutes: 30 },
        openingOffer: { serverNow: "2026-12-21T18:00:00Z" },
      }),
    ).toMatchObject({ available: true, serverNow: Date.parse("2026-12-21T18:00:00Z") });
  });
});

describe("where the label appears", () => {
  test("shows the compact Monday label with the state, and staff notes only on staff screens", () => {
    const today = at("2026-12-21T18:00:00Z");
    const open = renderToStaticMarkup(
      <LutonTodayBadge today={today} status={lutonTradingStatus(today, answer("online"))} variant="hero" />,
    );
    expect(open).toContain("Monday · 5pm–11pm");
    expect(open).toContain("Open now");
    const paused = lutonTradingStatus(today, answer("paused"));
    expect(renderToStaticMarkup(<LutonTodayBadge today={today} status={paused} variant="footer" />)).not.toContain(
      "Regular hours are running",
    );
    const staff = renderToStaticMarkup(<LutonTodayBadge today={today} status={paused} variant="staff" />);
    expect(staff).toContain("New orders paused");
    expect(staff).toContain("Regular hours are running");
    expect(staff).not.toContain("Open now");
  });

  test("while the first read is pending the hours show without any state", () => {
    const today = at("2026-12-21T18:00:00Z");
    const html = renderToStaticMarkup(
      <LutonTodayBadge today={today} status={lutonTradingStatus(today, null)} variant="staff" pending />,
    );
    expect(html).toContain("Monday · 5pm–11pm");
    expect(html).not.toMatch(/Open now|not confirmed|could not be read/);
  });

  test("nothing is rendered before the clock and server are read", () => {
    expect(renderToStaticMarkup(<LutonTodayHours variant="hero" />)).toBe("");
  });

  test("the kitchen screen shows it for Luton only and never from board connectivity", () => {
    const source = readFileSync("src/components/ops/kitchen-source-workspace.tsx", "utf8");
    expect(source).toContain('{luton && <LutonTodayHours variant="staff" />}');
    const hook = readFileSync("src/components/luton-today-hours.tsx", "utf8");
    expect(hook).not.toMatch(/api\/ops|market|hubrise/i);
    const settings = readFileSync("src/components/ops/checkout-launch-settings.tsx", "utf8");
    expect(settings).not.toContain("until regular opening hours are");
    expect(settings).toContain("MEALDECK_LUTON_WEEKLY_HOURS");
  });
});
