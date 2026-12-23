import { mealDeckLutonHoursOn } from "./mealdeck-launch-schedule";

/**
 * Scheduled fulfilment policy for MealDeck Luton, evaluated with the timestamp
 * verified by Stripe. A browser-selected slot is only a request, never payment
 * authority or a kitchen release. UK daylight-saving transitions are handled
 * using Europe/London civil time, not the customer's device clock.
 */
export const MEALDECK_SCHEDULE_TIME_ZONE = "Europe/London" as const;
export const MEALDECK_SCHEDULE_OPEN_MINUTE = 13 * 60;
export const MEALDECK_SCHEDULE_STEP_MINUTES = 15;
export type ScheduledFulfilment = "pickup" | "curbside" | "delivery";
export type MealDeckScheduledSlot = {
  fulfilmentAt: string;
  prepStartAt: string;
};

const scheduleRules = {
  pickup: { leadMinutes: 45, prepMinutes: 30, lastMinute: 22 * 60 + 45 },
  curbside: { leadMinutes: 45, prepMinutes: 30, lastMinute: 22 * 60 + 45 },
  delivery: { leadMinutes: 75, prepMinutes: 60, lastMinute: 22 * 60 + 15 },
} as const;

type LondonTime = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};
const londonClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: MEALDECK_SCHEDULE_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function partsAt(instant: number): LondonTime | null {
  if (!Number.isFinite(instant)) return null;
  const parts = londonClock.formatToParts(new Date(instant));
  const get = (name: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === name)?.value);
  const time = {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
    second: get("second"),
  };
  return Object.values(time).every(Number.isInteger) ? time : null;
}

function millisAtLondonMinute(day: LondonTime, minuteOfDay: number): number | null {
  // All MealDeck service slots occur after the DST switch (which is overnight).
  // Compute the local UTC offset using midday of the same UK calendar date.
  const noonUtc = Date.UTC(day.year, day.month - 1, day.day, 12);
  const noon = partsAt(noonUtc);
  if (!noon || noon.year !== day.year || noon.month !== day.month || noon.day !== day.day)
    return null;
  const offset = noon.hour * 60 + noon.minute - 12 * 60;
  const timestamp = Date.UTC(day.year, day.month - 1, day.day, 0, minuteOfDay - offset);
  const check = partsAt(timestamp);
  if (
    !check || check.year !== day.year || check.month !== day.month ||
    check.day !== day.day || check.hour * 60 + check.minute !== minuteOfDay
  ) return null;
  return timestamp;
}

/**
 * Pre-order opens at 13:00, but physical fulfilment cannot precede actual
 * kitchen hours. Null on a day Luton does not open (a regular Monday).
 */
function lutonKitchenOpeningMinute(day: LondonTime): number | null {
  const pad = (value: number) => String(value).padStart(2, "0");
  const hours = mealDeckLutonHoursOn(`${day.year}-${pad(day.month)}-${pad(day.day)}`);
  if (!hours?.open) return null;
  return Number(hours.open.opens.slice(0, 2)) * 60 + Number(hours.open.opens.slice(3, 5));
}

function asInstant(value: Date | string | number): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  if (typeof value === "string" && /(?:Z|[+-]\d\d:\d\d)$/i.test(value))
    return Date.parse(value);
  return NaN;
}

/** Only offer same-day slots after 13:00 UK local time, never in the past. */
export function mealDeckScheduledSlots(
  verifiedPaymentAt: Date | string | number,
  fulfilment: ScheduledFulfilment,
): MealDeckScheduledSlot[] {
  const paidAt = asInstant(verifiedPaymentAt);
  const day = partsAt(paidAt);
  const rule = scheduleRules[fulfilment];
  if (!day || !rule || day.hour * 60 + day.minute < MEALDECK_SCHEDULE_OPEN_MINUTE)
    return [];
  const result: MealDeckScheduledSlot[] = [];
  // Meals cannot be prepared or handed out before Luton opens: Tuesday–Thursday
  // 17:00, Friday–Sunday 16:00, plus the dated special Mondays at 17:00. A
  // closed day has no slots. Scheduling orders can still be PLACED from 13:00.
  const opening = lutonKitchenOpeningMinute(day);
  if (opening === null) return [];
  const firstMinute = Math.max(
    MEALDECK_SCHEDULE_OPEN_MINUTE + rule.leadMinutes,
    opening + rule.leadMinutes,
  );
  for (let minute = firstMinute; minute <= rule.lastMinute; minute += MEALDECK_SCHEDULE_STEP_MINUTES) {
    const fulfilmentAt = millisAtLondonMinute(day, minute);
    const prepStartAt = millisAtLondonMinute(day, minute - rule.prepMinutes);
    if (fulfilmentAt == null || prepStartAt == null ||
        fulfilmentAt < paidAt + rule.leadMinutes * 60_000) continue;
    result.push({
      fulfilmentAt: new Date(fulfilmentAt).toISOString(),
      prepStartAt: new Date(prepStartAt).toISOString(),
    });
  }
  return result;
}

/**
 * Recalculate the chosen slot when a completed payment is verified. If the slot
 * is no longer valid at that moment, hold it for explicit customer/staff
 * rescheduling or refund; never silently mark an invalid scheduled order ready.
 */
export function verifiedScheduledSlot(
  verifiedPaymentAt: Date | string | number,
  fulfilment: ScheduledFulfilment,
  requestedFulfilmentAt: string,
): MealDeckScheduledSlot | null {
  if (!/(?:Z|[+-]\d\d:\d\d)$/i.test(requestedFulfilmentAt)) return null;
  const instant = Date.parse(requestedFulfilmentAt);
  if (!Number.isFinite(instant)) return null;
  return mealDeckScheduledSlots(verifiedPaymentAt, fulfilment).find(
    (slot) => Date.parse(slot.fulfilmentAt) === instant,
  ) ?? null;
}

export function scheduledDateLabel(instant:string) {
  const at=Date.parse(instant);
  return Number.isFinite(at)? new Intl.DateTimeFormat("en-GB",{timeZone:MEALDECK_SCHEDULE_TIME_ZONE,weekday:"long",day:"numeric",month:"short"}).format(at):"";
}

export function scheduledTimeLabel(instant: string): string {
  const at = Date.parse(instant);
  if (!Number.isFinite(at)) throw new Error("Invalid scheduled time");
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: MEALDECK_SCHEDULE_TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(at));
}

/** Purely presentational; feed only from an authorised canonical kitchen card. */
export function scheduledKdsHeadline(
  fulfilment: ScheduledFulfilment,
  fulfilmentAt: string | null | undefined,
  prepStartAt: string | null | undefined,
): string | null {
  if (!fulfilmentAt || !prepStartAt) return null;
  const duration = scheduleRules[fulfilment]?.prepMinutes;
  if (
    !duration ||
    Date.parse(fulfilmentAt) - Date.parse(prepStartAt) !== duration * 60_000
  ) return null;
  const kind = fulfilment === "delivery" ? "DELIVERY" : fulfilment === "curbside" ? "KERBSIDE" : "COLLECTION";
  return "SCHEDULED " + kind + " " + scheduledTimeLabel(fulfilmentAt) +
    " · PREP FROM " + scheduledTimeLabel(prepStartAt) + " (" + duration + " MIN)";
}

/** Capacity planning only. Use a complete, authorised snapshot for one kitchen.
 * The actual booking transaction must lock and recheck capacity atomically.
 * Each unit represents a configured kitchen workload unit, not money.
 */
export type ScheduledCommitment = {
  id: string;
  prepStartAt: string;
  fulfilmentAt: string;
  units: number;
};
export function planScheduledCapacity(
  at: Date | string | number,
  fulfilment: ScheduledFulfilment,
  capacity: number,
  requestedUnits: number,
  commitments: readonly ScheduledCommitment[],
): MealDeckScheduledSlot[] {
  if (!Number.isSafeInteger(capacity) || capacity <= 0 ||
      !Number.isSafeInteger(requestedUnits) || requestedUnits <= 0 ||
      requestedUnits > capacity || !Array.isArray(commitments)) return [];
  const ids = new Set<string>();
  const intervals: {start: number; end: number; units: number}[] = [];
  for (const row of commitments) {
    if (!row || typeof row.id !== "string" || !row.id.trim() || ids.has(row.id) ||
        !Number.isSafeInteger(row.units) || row.units <= 0) return [];
    const start = asInstant(row.prepStartAt);
    const end = asInstant(row.fulfilmentAt);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) return [];
    ids.add(row.id);
    intervals.push({start, end, units: row.units});
  }
  return mealDeckScheduledSlots(at, fulfilment).filter(slot => {
    const start = Date.parse(slot.prepStartAt);
    const end = Date.parse(slot.fulfilmentAt);
    // Check peak simultaneous work, not the sum of every intersecting order.
    const overlapping = intervals.filter(row => row.start < end && row.end > start);
    const checkpoints = [start, ...overlapping.map(row => Math.max(start, row.start))];
    return checkpoints.every(point => {
      let used = requestedUnits;
      for (const row of overlapping) {
        if (row.start <= point && point < row.end) {
          used += row.units;
          if (!Number.isSafeInteger(used) || used > capacity) return false;
        }
      }
      return used <= capacity;
    });
  });
}

/** Advisory display only. Never changes KDS state or permits early preparation. */
export function scheduledPrepCue(
  fulfilment: ScheduledFulfilment,
  fulfilmentAt: string | null | undefined,
  prepStartAt: string | null | undefined,
  now: number,
  prepared: boolean,
): string | null {
  if (!Number.isFinite(now) || !scheduledKdsHeadline(fulfilment, fulfilmentAt, prepStartAt)) return null;
  if (prepared) return null;
  const start = Date.parse(prepStartAt!);
  const end = Date.parse(fulfilmentAt!);
  if (now >= end) return "Scheduled handover time reached";
  if (now >= start) return "Scheduled preparation window";
  return "Preparation due in " + Math.ceil((start - now) / 60_000) + " min";
}
