import { describe, expect, test } from "bun:test";
import {
  isMealDeckGuestCheckoutWindow,
  mealDeckLaunchWindowAt,
  isMealDeckSundayDeliveryPreopen,
  isMealDeckSundayDeliveryService,
  MEALDECK_LAUNCH_DAYS,
  MEALDECK_LAUNCH_TIME_ZONE,
  isMealDeckLutonRegularHoursAt,
  isMealDeckLutonClosedDayAt,
  mealDeckLutonHoursOn,
  mealDeckLutonSpecialOpeningsNote,
  mealDeckLutonUpcomingSpecialOpenings,
  MEALDECK_LUTON_HOURS_LABEL,
  MEALDECK_LUTON_HOURS_PROSE,
  MEALDECK_LUTON_HOURS_ROWS,
  MEALDECK_LUTON_SPECIAL_OPENINGS,
} from "../src/lib/mealdeck-launch-schedule";

describe("MealDeck's confirmed Luton launch hours", () => {
  test("announces Sunday delivery only before 3pm without opening checkout", () => {
    expect(isMealDeckSundayDeliveryPreopen(Date.parse("2026-11-07T23:59:59Z"))).toBe(false);
    expect(isMealDeckSundayDeliveryPreopen(Date.parse("2026-11-08T00:00:00Z"))).toBe(true);
    expect(isMealDeckSundayDeliveryPreopen(Date.parse("2026-11-08T14:59:59Z"))).toBe(true);
    expect(isMealDeckSundayDeliveryPreopen(Date.parse("2026-11-08T15:00:00Z"))).toBe(false);
    expect(isMealDeckSundayDeliveryPreopen(Date.parse("2026-11-09T00:00:00Z"))).toBe(false);
    expect(isMealDeckSundayDeliveryPreopen(Number.NaN)).toBe(false);
    expect(isMealDeckGuestCheckoutWindow("2026-11-08T14:59:59Z")).toBe(false);
  });

  test("Sunday delivery marketing uses exact 3pm–11pm window without granting checkout", () => {
    expect(isMealDeckSundayDeliveryService(Date.parse("2026-11-08T14:59:59Z"))).toBe(false);
    expect(isMealDeckSundayDeliveryService(Date.parse("2026-11-08T15:00:00Z"))).toBe(true);
    expect(isMealDeckSundayDeliveryService(Date.parse("2026-11-08T22:59:59Z"))).toBe(true);
    expect(isMealDeckSundayDeliveryService(Date.parse("2026-11-08T23:00:00Z"))).toBe(false);
    expect(isMealDeckSundayDeliveryService(Date.parse("2026-11-09T15:00:00Z"))).toBe(false);
    expect(isMealDeckSundayDeliveryService(Number.NaN)).toBe(false);
  });

  test("opens at 3pm each day and closes at midnight Friday/Saturday and 11pm Sunday", () => {
    expect(MEALDECK_LAUNCH_DAYS.map((day) => [day.date, day.opensAt, day.closesAt])).toEqual([
      ["2026-11-06", "2026-11-06T15:00:00Z", "2026-11-07T00:00:00Z"],
      ["2026-11-07", "2026-11-07T15:00:00Z", "2026-11-08T00:00:00Z"],
      ["2026-11-08", "2026-11-08T15:00:00Z", "2026-11-08T23:00:00Z"],
    ]);
    for (const day of MEALDECK_LAUNCH_DAYS) {
      const opening = Date.parse(day.opensAt);
      const closing = Date.parse(day.closesAt);
      expect(mealDeckLaunchWindowAt(opening - 1)).toBeNull();
      expect(mealDeckLaunchWindowAt(opening)).toEqual(day);
      expect(mealDeckLaunchWindowAt(closing - 1)).toEqual(day);
      expect(mealDeckLaunchWindowAt(closing)).toBeNull();
    }
  });

  test("keeps the kitchen closed before 3pm and between opening days", () => {
    expect(isMealDeckGuestCheckoutWindow("2026-11-06T13:00:00Z")).toBe(false);
    expect(isMealDeckGuestCheckoutWindow("2026-11-06T14:59:59.999Z")).toBe(false);
    expect(isMealDeckGuestCheckoutWindow("2026-11-06T15:00:00Z")).toBe(true);
    expect(isMealDeckGuestCheckoutWindow("2026-11-06T23:00:00Z")).toBe(true);
    expect(isMealDeckGuestCheckoutWindow("2026-11-06T23:59:59.999Z")).toBe(true);
    expect(isMealDeckGuestCheckoutWindow("2026-11-07T00:00:00Z")).toBe(false);
    expect(isMealDeckGuestCheckoutWindow("2026-11-07T12:59:59.999Z")).toBe(false);
    expect(isMealDeckGuestCheckoutWindow("2026-11-07T13:00:00Z")).toBe(false);
    expect(isMealDeckGuestCheckoutWindow("2026-11-07T14:59:59.999Z")).toBe(false);
    expect(isMealDeckGuestCheckoutWindow("2026-11-07T15:00:00Z")).toBe(true);
    expect(isMealDeckGuestCheckoutWindow("2026-11-07T23:00:00Z")).toBe(true);
    expect(isMealDeckGuestCheckoutWindow("2026-11-07T23:59:59.999Z")).toBe(true);
    expect(isMealDeckGuestCheckoutWindow("2026-11-08T00:00:00Z")).toBe(false);
    expect(isMealDeckGuestCheckoutWindow("2026-11-08T13:00:00Z")).toBe(false);
    expect(isMealDeckGuestCheckoutWindow("2026-11-08T14:59:59.999Z")).toBe(false);
    expect(isMealDeckGuestCheckoutWindow("2026-11-08T15:00:00Z")).toBe(true);
    expect(isMealDeckGuestCheckoutWindow("2026-11-08T22:59:59.999Z")).toBe(true);
    expect(isMealDeckGuestCheckoutWindow("2026-11-08T23:00:00Z")).toBe(false);
    expect(isMealDeckGuestCheckoutWindow("2026-11-09T13:00:00Z")).toBe(false);
  });

  test("is independent of visitor timezone and never creates a personal rolling window", () => {
    expect(MEALDECK_LAUNCH_TIME_ZONE).toBe("Europe/London");
    expect(mealDeckLaunchWindowAt("2026-11-06T16:00:00+01:00")?.date).toBe("2026-11-06");
    expect(mealDeckLaunchWindowAt("2026-11-06T10:00:00-05:00")?.date).toBe("2026-11-06");
    expect(mealDeckLaunchWindowAt(new Date("2026-11-07T15:00:00Z"))?.date).toBe("2026-11-07");
    for (const date of ["2026-11-05T15:00:00Z", "2026-11-09T15:00:00Z", "2027-11-06T15:00:00Z"])
      expect(isMealDeckGuestCheckoutWindow(date)).toBe(false);
  });

  test("rejects missing timezone, invalid dates and non-finite timestamps", () => {
    for (const invalid of [
      "",
      "2026-11-06",
      "2026-11-06T15:00:00",
      "invalidZ",
      Number.NaN,
      Infinity,
      new Date(Number.NaN),
    ])
      expect(isMealDeckGuestCheckoutWindow(invalid)).toBe(false);
  });
});


describe("regular Luton hours (Mondays closed, owner correction 21 Dec 2026)", () => {
  const open = (iso: string) => isMealDeckLutonRegularHoursAt(Date.parse(iso));
  test("Tuesday to Thursday opens 5pm and closes 11pm UK time", () => {
    // Tue 10 Nov 2026 (GMT)
    expect(open("2026-11-10T16:59:59Z")).toBe(false);
    expect(open("2026-11-10T17:00:00Z")).toBe(true);
    expect(open("2026-11-12T22:59:59Z")).toBe(true);
    expect(open("2026-11-12T23:00:00Z")).toBe(false);
    expect(open("2026-11-12T16:30:00Z")).toBe(false);
  });
  test("Friday to Sunday opens 4pm and closes 11pm UK time", () => {
    expect(open("2026-11-13T15:59:59Z")).toBe(false);
    expect(open("2026-11-13T16:00:00Z")).toBe(true);
    expect(open("2026-11-15T16:30:00Z")).toBe(true);
    expect(open("2026-11-15T23:00:00Z")).toBe(false);
  });
  test("uses UK summer time", () => {
    // Fri 5 Jun 2026, BST: 4pm local = 15:00Z
    expect(open("2026-06-05T15:00:00Z")).toBe(true);
    expect(open("2026-06-05T14:59:59Z")).toBe(false);
  });
  test("a regular Monday is closed all day, winter and summer", () => {
    for (const iso of [
      "2026-11-09T18:00:00Z",
      "2026-12-14T18:00:00Z",
      "2027-01-04T18:00:00Z",
      "2027-01-11T00:00:00Z",
      "2027-01-11T17:00:00Z",
      "2027-01-11T22:59:59Z",
      "2027-01-18T18:00:00Z",
      "2027-06-21T17:00:00Z", // 6pm BST
      "2027-12-20T18:00:00Z", // a year after the first special Monday
      "2027-12-27T18:00:00Z",
    ]) {
      expect(open(iso)).toBe(false);
      expect(isMealDeckLutonClosedDayAt(Date.parse(iso))).toBe(true);
    }
  });
  test("only 21 Dec and 28 Dec open on a Monday, 5pm–11pm", () => {
    expect(MEALDECK_LUTON_SPECIAL_OPENINGS.map((day) => day.date)).toEqual([
      "2026-12-21",
      "2026-12-28",
    ]);
    for (const date of ["2026-12-21", "2026-12-28"]) {
      expect(open(`${date}T16:59:59Z`)).toBe(false);
      expect(open(`${date}T17:00:00Z`)).toBe(true);
      expect(open(`${date}T22:59:59Z`)).toBe(true);
      expect(open(`${date}T23:00:00Z`)).toBe(false);
      // Not a closed day at any hour, so the server check leaves it alone.
      expect(isMealDeckLutonClosedDayAt(Date.parse(`${date}T09:00:00Z`))).toBe(false);
      expect(mealDeckLutonHoursOn(date)).toMatchObject({ weekday: "Monday", special: true });
    }
    expect(mealDeckLutonHoursOn("2027-01-11")).toEqual({ weekday: "Monday", open: null, special: false });
    expect(mealDeckLutonHoursOn("2027-02-30")).toBeNull();
  });
  test("the closed day follows the UK date across midnight and summer time", () => {
    // Sunday 10 Jan 2027: open until 11pm, then Monday 11 Jan starts at midnight.
    expect(open("2027-01-10T22:59:59Z")).toBe(true);
    expect(isMealDeckLutonClosedDayAt(Date.parse("2027-01-10T23:59:59Z"))).toBe(false);
    expect(isMealDeckLutonClosedDayAt(Date.parse("2027-01-11T00:00:00Z"))).toBe(true);
    expect(isMealDeckLutonClosedDayAt(Date.parse("2027-01-11T23:59:59Z"))).toBe(true);
    // Tuesday 12 Jan is a normal day again.
    expect(isMealDeckLutonClosedDayAt(Date.parse("2027-01-12T00:00:00Z"))).toBe(false);
    expect(open("2027-01-12T17:00:00Z")).toBe(true);
    // Summer: 23:00Z on Sunday 20 Jun 2027 is already Monday in the UK.
    expect(isMealDeckLutonClosedDayAt(Date.parse("2027-06-20T22:59:59Z"))).toBe(false);
    expect(isMealDeckLutonClosedDayAt(Date.parse("2027-06-20T23:00:00Z"))).toBe(true);
    expect(isMealDeckLutonClosedDayAt(Date.parse("2027-06-21T22:59:59Z"))).toBe(true);
    expect(isMealDeckLutonClosedDayAt(Date.parse("2027-06-21T23:00:00Z"))).toBe(false);
    // A bad clock is never reported as a closed day (callers reject it themselves).
    expect(isMealDeckLutonClosedDayAt(Number.NaN)).toBe(false);
  });
  test("special dates leave the public note by themselves and nothing is promoted after 28 Dec", () => {
    const note = (iso: string) => mealDeckLutonSpecialOpeningsNote(Date.parse(iso));
    expect(note("2026-12-21T18:00:00Z")).toBe("Special Monday openings: 21 Dec and 28 Dec, 5pm–11pm.");
    expect(note("2026-12-21T23:00:00Z")).toBe("Special Monday opening: 28 Dec, 5pm–11pm.");
    expect(note("2026-12-28T22:59:00Z")).toBe("Special Monday opening: 28 Dec, 5pm–11pm.");
    expect(note("2026-12-28T23:00:00Z")).toBeNull();
    expect(note("2027-01-11T18:00:00Z")).toBeNull();
    expect(note("2027-12-21T18:00:00Z")).toBeNull();
    expect(mealDeckLutonUpcomingSpecialOpenings(Number.NaN)).toEqual([]);
  });
  test("shows the confirmed label and wording", () => {
    expect(MEALDECK_LUTON_HOURS_LABEL).toBe("Mon closed · Tue–Thu 5pm–11pm · Fri–Sun 4pm–11pm · UK time");
    expect(MEALDECK_LUTON_HOURS_PROSE).toBe(
      "Closed on Mondays. Tuesday to Thursday, 5pm–11pm; Friday to Sunday, 4pm–11pm. All times are UK local time.",
    );
    expect(MEALDECK_LUTON_HOURS_ROWS.map((row) => `${row.shortDays} ${row.hoursLabel}`)).toEqual([
      "Mon Closed",
      "Tue–Thu 5pm–11pm",
      "Fri–Sun 4pm–11pm",
    ]);
  });
});

import { mealDeckScheduledSlots } from "../src/lib/mealdeck-scheduled-orders";
import { nextKitchenOpening, permitted } from "../src/lib/trading-clock";

test("Christmas Day 2026 closes every Luton method and skips to Boxing Day", () => {
  const christmas = "2026-12-25T18:00:00Z";
  expect(isMealDeckLutonClosedDayAt(Date.parse(christmas))).toBe(true);
  expect(permitted(Date.parse(christmas), true, true, true)).toEqual([]);
  for (const method of ["pickup", "curbside", "delivery"] as const)
    expect(mealDeckScheduledSlots(christmas, method)).toEqual([]);
  expect(nextKitchenOpening("2026-12-24T23:00:00Z")).toBe("Kitchen opens on Saturday at 4pm UK time.");
  expect(nextKitchenOpening(christmas)).toContain("tomorrow (Saturday) at 4pm");
  expect(mealDeckScheduledSlots("2026-12-26T13:00:00Z", "pickup")[0]?.fulfilmentAt)
    .toBe("2026-12-26T16:45:00.000Z");
  expect(isMealDeckLutonRegularHoursAt(Date.parse("2027-01-01T16:00:00Z"))).toBe(true);
});
