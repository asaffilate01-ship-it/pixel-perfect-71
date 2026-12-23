import { describe, expect, test } from "bun:test";
import {
  mealDeckScheduledSlots,
  verifiedScheduledSlot,
  scheduledKdsHeadline,
  scheduledTimeLabel,
  planScheduledCapacity,
  scheduledPrepCue,
} from "../src/lib/mealdeck-scheduled-orders";

describe("MealDeck scheduled order release policy", () => {
  test("a closed Monday has no slots; special Mondays and the days either side keep theirs", () => {
    const first = (at: string) =>
      mealDeckScheduledSlots(at, "pickup").map((slot) => scheduledTimeLabel(slot.fulfilmentAt))[0];
    // Regular Mondays, winter and summer, for every fulfilment and at any time of day.
    for (const at of ["2027-01-04T18:00:00Z", "2027-01-11T13:00:00Z", "2027-01-11T18:00:00Z", "2026-12-14T14:00:00Z", "2027-06-21T12:00:00Z"])
      for (const kind of ["pickup", "curbside", "delivery"] as const) {
        expect(mealDeckScheduledSlots(at, kind)).toEqual([]);
        expect(planScheduledCapacity(at, kind, 10, 1, [])).toEqual([]);
      }
    // A slot on a closed Monday cannot be claimed from the Sunday before or by a forged time.
    expect(verifiedScheduledSlot("2027-01-10T14:00:00Z", "pickup", "2027-01-11T18:00:00Z")).toBeNull();
    expect(verifiedScheduledSlot("2027-01-11T14:00:00Z", "pickup", "2027-01-11T18:00:00Z")).toBeNull();
    // The two special Mondays open at 5pm, so the first collection slot is 17:45.
    for (const date of ["2026-12-21", "2026-12-28"])
      expect(first(`${date}T13:00:00Z`)).toBe("17:45");
    // Sunday before (4pm opening) and Tuesday after (5pm opening) are unchanged.
    expect(first("2027-01-10T13:00:00Z")).toBe("16:45");
    expect(first("2027-01-12T13:00:00Z")).toBe("17:45");
    expect(mealDeckScheduledSlots("2027-01-12T13:00:00Z", "delivery").at(-1)!.fulfilmentAt).toBe("2027-01-12T22:15:00.000Z");
  });

  test("opens at 1pm UK with correct 45/75 minute lead and 15 minute slots", () => {
    for (const season of ["2026-11-10T13:00:00Z", "2027-07-09T12:00:00Z"]) {
      const collection = mealDeckScheduledSlots(season, "pickup");
      const curbside = mealDeckScheduledSlots(season, "curbside");
      const delivery = mealDeckScheduledSlots(season, "delivery");
      const monday = season.startsWith("2026-11-10");
      expect(scheduledTimeLabel(collection[0]!.fulfilmentAt)).toBe(monday ? "17:45" : "16:45");
      expect(scheduledTimeLabel(delivery[0]!.fulfilmentAt)).toBe(monday ? "18:15" : "17:15");
      expect(scheduledTimeLabel(collection.at(-1)!.fulfilmentAt)).toBe("22:45");
      expect(scheduledTimeLabel(delivery.at(-1)!.fulfilmentAt)).toBe("22:15");
      expect(curbside).toEqual(collection);
      expect(collection).toHaveLength(monday ? 21 : 25);
      expect(delivery).toHaveLength(monday ? 17 : 21);
      for (const slot of [...collection, ...delivery]) {
        expect(Number.isFinite(Date.parse(slot.fulfilmentAt))).toBe(true);
        expect(new Date(slot.fulfilmentAt).toISOString()).toBe(slot.fulfilmentAt);
      }
    }
  });

  test("payment time, not initial quote or room invitation, controls the lead time", () => {
    expect(mealDeckScheduledSlots("2026-11-10T12:59:59Z", "pickup")).toEqual([]);
    expect(scheduledTimeLabel(mealDeckScheduledSlots("2026-11-10T13:00:01Z", "pickup")[0]!.fulfilmentAt)).toBe("17:45");
    expect(scheduledTimeLabel(mealDeckScheduledSlots("2026-11-10T13:01:00Z", "delivery")[0]!.fulfilmentAt)).toBe("18:15");
    expect(mealDeckScheduledSlots("2026-11-10T22:00:00Z", "delivery")).toEqual([]);
    expect(mealDeckScheduledSlots("2026-11-10T22:00:01Z", "pickup")).toEqual([]);
    expect(mealDeckScheduledSlots("2026-11-10T22:00:00Z", "pickup").map(
      (slot) => scheduledTimeLabel(slot.fulfilmentAt),
    )).toEqual(["22:45"]);
    expect(mealDeckScheduledSlots("2026-11-10T21:59:59Z", "pickup").map(
      (slot) => scheduledTimeLabel(slot.fulfilmentAt),
    )).toEqual(["22:45"]);
    expect(mealDeckScheduledSlots("2026-11-10T21:45:00Z", "pickup").map(
      (slot) => scheduledTimeLabel(slot.fulfilmentAt),
    )).toEqual(["22:30", "22:45"]);
  });

  test("rejects late paid, invalid or off-grid checkout claims", () => {
    const date = "2026-11-10T13:00:00Z";
    const choice = mealDeckScheduledSlots(date, "pickup")[0]!;
    expect(verifiedScheduledSlot(date, "pickup", choice.fulfilmentAt)).toEqual(choice);
    expect(verifiedScheduledSlot("2026-11-10T17:00:01Z", "pickup", choice.fulfilmentAt)).toBeNull();
    expect(verifiedScheduledSlot(date, "pickup", "2026-11-10T13:52:00Z")).toBeNull();
    expect(verifiedScheduledSlot(date, "pickup", "2026-11-10T12:45:00Z")).toBeNull();
    expect(verifiedScheduledSlot(date, "pickup", "2026-11-11T13:45:00Z")).toBeNull();
    expect(verifiedScheduledSlot(date, "pickup", "2026-11-10T13:45:00")).toBeNull();
    expect(mealDeckScheduledSlots(Number.NaN, "pickup")).toEqual([]);
    // A payment before 13:00 never opens advance scheduling, despite kitchen hours.
    expect(mealDeckScheduledSlots("2026-11-10T12:59:59Z", "delivery")).toEqual([]);
  });

  test("kitchen header is explicit and derives preparation deadline from 30/60 minutes", () => {
    const collection = mealDeckScheduledSlots("2026-11-10T13:00:00Z", "pickup")[0]!;
    const delivery = mealDeckScheduledSlots("2026-11-10T13:00:00Z", "delivery")[0]!;
    expect(scheduledKdsHeadline("pickup", collection.fulfilmentAt, collection.prepStartAt))
      .toBe("SCHEDULED COLLECTION 17:45 · PREP FROM 17:15 (30 MIN)");
    expect(scheduledKdsHeadline("delivery", delivery.fulfilmentAt, delivery.prepStartAt))
      .toBe("SCHEDULED DELIVERY 18:15 · PREP FROM 17:15 (60 MIN)");
    expect(scheduledKdsHeadline("delivery", collection.fulfilmentAt, collection.prepStartAt)).toBeNull();
    expect(scheduledKdsHeadline("curbside", null, null)).toBeNull();
  });
});

describe("Scheduled capacity planning (no reservations or payment authority)", () => {
  const now = "2026-11-10T13:00:00Z";
  test("shared kitchen workload rejects overlapping commitments across fulfilments", () => {
    const slot = mealDeckScheduledSlots(now, "pickup")[0]!;
    const existing = {id:"order-a", prepStartAt:slot.prepStartAt, fulfilmentAt:slot.fulfilmentAt, units:3};
    expect(planScheduledCapacity(now, "pickup", 4, 2, [existing]).some(s => s.fulfilmentAt === slot.fulfilmentAt)).toBe(false);
    expect(planScheduledCapacity(now, "pickup", 5, 2, [existing]).some(s => s.fulfilmentAt === slot.fulfilmentAt)).toBe(true);
    expect(planScheduledCapacity(now, "delivery", 4, 2, [existing])[0]!.fulfilmentAt).not.toBe(mealDeckScheduledSlots(now, "delivery")[0]!.fulfilmentAt);
  });
  test("counts concurrent peak rather than unrelated sequential work", () => {
    const slot = mealDeckScheduledSlots(now, "pickup")[0]!;
    const split = "2026-11-10T17:30:00Z";
    const rows = [
      {id:"a", prepStartAt:slot.prepStartAt, fulfilmentAt:split, units:2},
      {id:"b", prepStartAt:split, fulfilmentAt:slot.fulfilmentAt, units:2},
    ];
    expect(planScheduledCapacity(now,"pickup",3,1,rows)[0]).toEqual(slot);
    expect(planScheduledCapacity(now,"pickup",3,2,rows).some(s => s.fulfilmentAt === slot.fulfilmentAt)).toBe(false);
    expect(planScheduledCapacity(now,"pickup",3,1,[rows[0]!,rows[0]!])).toEqual([]);
    expect(planScheduledCapacity(now,"pickup",3,1,[{...rows[0]!,units:0}])).toEqual([]);
    expect(planScheduledCapacity(now,"pickup",0,1,[])).toEqual([]);
  });
  test("KDS cues distinguish future, preparation and handover without marking orders ready", () => {
    const s = mealDeckScheduledSlots(now,"pickup")[0]!;
    const cue = (at: string, prepared = false) => scheduledPrepCue("pickup", s.fulfilmentAt, s.prepStartAt, Date.parse(at), prepared);
    expect(cue("2026-11-10T17:00:00Z")).toBe("Preparation due in 15 min");
    expect(cue("2026-11-10T17:15:00Z")).toBe("Scheduled preparation window");
    expect(cue("2026-11-10T17:45:00Z")).toBe("Scheduled handover time reached");
    expect(cue("2026-11-10T17:45:00Z",true)).toBeNull();
    expect(scheduledPrepCue("pickup",null,null,Date.parse(now),false)).toBeNull();
  });
});
