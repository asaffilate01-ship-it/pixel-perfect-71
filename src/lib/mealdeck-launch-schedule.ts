/** Owner-confirmed launch hours. Server/database time decides checkout eligibility. */
export const MEALDECK_LAUNCH_TIME_ZONE = "Europe/London" as const;

export const MEALDECK_LAUNCH_DAYS = Object.freeze([
  Object.freeze({
    date: "2026-11-06",
    label: "Friday 6 November",
    shortLabel: "Fri 6 Nov",
    opensAt: "2026-11-06T15:00:00Z",
    closesAt: "2026-11-07T00:00:00Z",
    hoursLabel: "3pm–midnight",
  }),
  Object.freeze({
    date: "2026-11-07",
    label: "Saturday 7 November",
    shortLabel: "Sat 7 Nov",
    opensAt: "2026-11-07T15:00:00Z",
    closesAt: "2026-11-08T00:00:00Z",
    hoursLabel: "3pm–midnight",
  }),
  Object.freeze({
    date: "2026-11-08",
    label: "Sunday 8 November",
    shortLabel: "Sun 8 Nov",
    opensAt: "2026-11-08T15:00:00Z",
    closesAt: "2026-11-08T23:00:00Z",
    hoursLabel: "3pm–11pm",
  }),
] as const);

export type MealDeckLaunchDay = (typeof MEALDECK_LAUNCH_DAYS)[number];

export const MEALDECK_LAUNCH_HOURS_LABEL =
  MEALDECK_LAUNCH_DAYS.map((day) => `${day.shortLabel} ${day.hoursLabel}`).join(" · ") +
  " · 2026 · UK time";

export const MEALDECK_LAUNCH_HOURS_PROSE =
  MEALDECK_LAUNCH_DAYS.map((day) => `${day.label}, ${day.hoursLabel}`).join("; ") +
  ". All times are UK local time.";

/**
 * Owner-confirmed regular Luton hours (Europe/London), corrected 21 December
 * 2026: regular Mondays are closed. The weekly rows are the open days only.
 */
export const MEALDECK_LUTON_WEEKLY_HOURS = Object.freeze([
  Object.freeze({
    days: "Tuesday to Thursday",
    shortDays: "Tue–Thu",
    isoWeekdays: Object.freeze([2, 3, 4]),
    schemaDays: Object.freeze(["Tuesday", "Wednesday", "Thursday"]),
    opens: "17:00",
    closes: "23:00",
    hoursLabel: "5pm–11pm",
  }),
  Object.freeze({
    days: "Friday to Sunday",
    shortDays: "Fri–Sun",
    isoWeekdays: Object.freeze([5, 6, 7]),
    schemaDays: Object.freeze(["Friday", "Saturday", "Sunday"]),
    opens: "16:00",
    closes: "23:00",
    hoursLabel: "4pm–11pm",
  }),
] as const);

/**
 * The only Mondays Luton opens. A fixed dated list: nothing here repeats, so
 * a Monday after the last date is closed without anyone removing an entry.
 */
export const MEALDECK_LUTON_SPECIAL_OPENINGS = Object.freeze([
  Object.freeze({ date: "2026-12-21", label: "Monday 21 December", shortLabel: "21 Dec", opens: "17:00", closes: "23:00", hoursLabel: "5pm–11pm" }),
  Object.freeze({ date: "2026-12-28", label: "Monday 28 December", shortLabel: "28 Dec", opens: "17:00", closes: "23:00", hoursLabel: "5pm–11pm" }),
  Object.freeze({ date: "2027-01-04", label: "Monday 4 January", shortLabel: "4 Jan", opens: "17:00", closes: "23:00", hoursLabel: "5pm–11pm" }),
] as const);

/** Every weekday in order, closed days included, for hours lists. */
export const MEALDECK_LUTON_HOURS_ROWS: readonly { days: string; shortDays: string; hoursLabel: string }[] =
  Object.freeze([
    Object.freeze({ days: "Monday", shortDays: "Mon", hoursLabel: "Closed" }),
    ...MEALDECK_LUTON_WEEKLY_HOURS.map((row) =>
      Object.freeze({ days: row.days, shortDays: row.shortDays, hoursLabel: row.hoursLabel }),
    ),
  ]);

export const MEALDECK_LUTON_HOURS_LABEL =
  "Mon closed · " +
  MEALDECK_LUTON_WEEKLY_HOURS.map((row) => `${row.shortDays} ${row.hoursLabel}`).join(" · ") +
  " · UK time";

export const MEALDECK_LUTON_HOURS_PROSE =
  "Closed on Mondays. " +
  MEALDECK_LUTON_WEEKLY_HOURS.map((row) => `${row.days}, ${row.hoursLabel}`).join("; ") +
  ". All times are UK local time.";

const londonParts = new Intl.DateTimeFormat("en-GB", {
  timeZone: MEALDECK_LAUNCH_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;
const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

function londonMoment(now: Date | number): { date: string; minutes: number } | null {
  const timestamp = now instanceof Date ? now.getTime() : now;
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return null;
  const parts = Object.fromEntries(
    londonParts.formatToParts(new Date(timestamp)).map((part) => [part.type, part.value]),
  );
  const date = `${parts["year"]}-${parts["month"]}-${parts["day"]}`;
  const minutes = Number(parts["hour"]) * 60 + Number(parts["minute"]);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(minutes) ? { date, minutes } : null;
}

export type MealDeckLutonDayHours = {
  weekday: (typeof WEEKDAY_NAMES)[number];
  /** Null on a closed day. */
  open: { opens: string; closes: string; hoursLabel: string } | null;
  /** A dated one-off opening on a day that is otherwise closed. */
  special: boolean;
};

/**
 * The one rule for a UK calendar date (YYYY-MM-DD): a dated special opening
 * first, then the weekly hours, otherwise closed. Used by every label, the
 * scheduled-slot rules and the server's new-order check.
 */
export function mealDeckLutonHoursOn(date: string): MealDeckLutonDayHours | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  const utc = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (Number.isNaN(utc.getTime()) || utc.toISOString().slice(0, 10) !== date) return null;
  const iso = utc.getUTCDay() === 0 ? 7 : utc.getUTCDay();
  const weekday = WEEKDAY_NAMES[iso - 1];
  if (!weekday) return null;
  const row = MEALDECK_LUTON_WEEKLY_HOURS.find((item) =>
    (item.isoWeekdays as readonly number[]).includes(iso),
  );
  if (row)
    return { weekday, open: { opens: row.opens, closes: row.closes, hoursLabel: row.hoursLabel }, special: false };
  const special = MEALDECK_LUTON_SPECIAL_OPENINGS.find((item) => item.date === date);
  return special
    ? { weekday, open: { opens: special.opens, closes: special.closes, hoursLabel: special.hoursLabel }, special: true }
    : { weekday, open: null, special: false };
}

export type MealDeckLutonToday = {
  weekday: (typeof WEEKDAY_NAMES)[number];
  /** "5pm–11pm", or "Closed" on a closed day. */
  hoursLabel: string;
  /** For example "Tuesday · 5pm–11pm" or "Monday · Closed". */
  label: string;
  /** "5pm"; empty on a closed day. */
  opensLabel: string;
  /** Position of this instant against today's hours, in UK local time. */
  phase: "before" | "open" | "after" | "closed";
  /** Today is one of the dated special Monday openings. */
  special: boolean;
};

/**
 * Today's Luton hours for this instant, in UK local time (GMT or BST).
 * Display only: it never says whether the kitchen is taking orders.
 */
export function mealDeckLutonTodayAt(now: Date | number): MealDeckLutonToday | null {
  const moment = londonMoment(now);
  const day = moment && mealDeckLutonHoursOn(moment.date);
  if (!moment || !day) return null;
  if (!day.open)
    return {
      weekday: day.weekday,
      hoursLabel: "Closed",
      label: `${day.weekday} · Closed`,
      opensLabel: "",
      phase: "closed",
      special: false,
    };
  return {
    weekday: day.weekday,
    hoursLabel: day.open.hoursLabel,
    label: `${day.weekday} · ${day.open.hoursLabel}`,
    opensLabel: day.open.hoursLabel.split("–")[0] ?? day.open.hoursLabel,
    phase:
      moment.minutes < toMinutes(day.open.opens)
        ? "before"
        : moment.minutes < toMinutes(day.open.closes)
          ? "open"
          : "after",
    special: day.special,
  };
}

/** Whether Luton's hours cover this instant, in UK local time. */
export function isMealDeckLutonRegularHoursAt(now: Date | number): boolean {
  return mealDeckLutonTodayAt(now)?.phase === "open";
}

/**
 * True only when this instant falls on a UK calendar day Luton does not open
 * at all (a regular Monday). An unreadable clock is not a closed day: callers
 * that need certainty must reject a bad clock themselves.
 */
export function isMealDeckLutonClosedDayAt(now: Date | number): boolean {
  return mealDeckLutonTodayAt(now)?.phase === "closed";
}

/** Special openings that have not finished yet, so past dates drop out by themselves. */
export function mealDeckLutonUpcomingSpecialOpenings(now: Date | number) {
  const moment = londonMoment(now);
  if (!moment) return [];
  return MEALDECK_LUTON_SPECIAL_OPENINGS.filter(
    (item) =>
      item.date > moment.date || (item.date === moment.date && moment.minutes < toMinutes(item.closes)),
  );
}

/** "Special Monday openings: 28 Dec and 4 Jan, 5pm–11pm." or null once none remain. */
export function mealDeckLutonSpecialOpeningsNote(now: Date | number): string | null {
  const dates = mealDeckLutonUpcomingSpecialOpenings(now).map((item) => item.shortLabel);
  const first = MEALDECK_LUTON_SPECIAL_OPENINGS[0];
  if (dates.length === 0) return null;
  const list = dates.length === 1 ? dates[0] : `${dates.slice(0, -1).join(", ")} and ${dates[dates.length - 1]}`;
  return `Special Monday opening${dates.length === 1 ? "" : "s"}: ${list}, ${first.hoursLabel}.`;
}

/** Marketing-only Sunday pre-opening notice. It never grants checkout or delivery access. */
export function isMealDeckSundayDeliveryPreopen(now: number): boolean {
  const sunday = MEALDECK_LAUNCH_DAYS[2];
  return (
    Number.isFinite(now) &&
    now >= Date.parse(`${sunday.date}T00:00:00Z`) &&
    now < Date.parse(sunday.opensAt)
  );
}

/** Sunday service copy must disappear outside the actual Sunday opening window. */
export function isMealDeckSundayDeliveryService(now: number): boolean {
  const sunday = MEALDECK_LAUNCH_DAYS[2];
  return (
    Number.isFinite(now) &&
    now >= Date.parse(sunday.opensAt) &&
    now < Date.parse(sunday.closesAt)
  );
}

/** Exact launch windows, including the nightly closure. No browser-local dates. */
export function mealDeckLaunchWindowAt(now: Date | string | number): MealDeckLaunchDay | null {
  const timestamp =
    now instanceof Date
      ? now.getTime()
      : typeof now === "number"
        ? now
        : typeof now === "string" && /(?:Z|[+-]\d{2}:\d{2})$/i.test(now)
          ? Date.parse(now)
          : Number.NaN;
  if (!Number.isFinite(timestamp)) return null;
  return (
    MEALDECK_LAUNCH_DAYS.find(
      (day) => timestamp >= Date.parse(day.opensAt) && timestamp < Date.parse(day.closesAt),
    ) ?? null
  );
}

/** A time-window check, not a replacement for payment, kitchen or session authority. */
export function isMealDeckGuestCheckoutWindow(now: Date | string | number): boolean {
  return mealDeckLaunchWindowAt(now) !== null;
}
