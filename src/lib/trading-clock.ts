import { mealDeckLutonTodayAt } from "./mealdeck-launch-schedule.ts";
export const channels = [
  "collection",
  "delivery",
  "Just Eat",
  "Deliveroo",
  "Uber Eats",
  "Uber Direct",
] as const;
export type Channel = (typeof channels)[number];
export type Reading = {
  channel: Channel;
  at: string;
  actual: boolean | null;
  menu: string;
  connection: string;
  source: string;
};
export const minute = 60000;
const clock = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "Europe/London",
});
export function scheduled(channel: Channel, at: number) {
  if (mealDeckLutonTodayAt(at)?.phase !== "open") return false;
  const time = clock.format(at);
  // Immediate pickup and kerbside follow the kitchen closing boundary.
  // Advance bookings have separate preparation and handover deadlines.
  if (channel === "delivery" || channel === "Uber Direct")
    return time < "22:15";
  return true;
}
export function permitted(
  now: number,
  collection: boolean,
  delivery: boolean,
  driver: boolean,
) {
  const methods: ("pickup" | "curbside" | "delivery")[] = [];
  if (collection && scheduled("collection", now))
    methods.push("pickup", "curbside");
  if (delivery && driver && scheduled("delivery", now))
    methods.push("delivery");
  return methods;
}
export function report(channel: Channel, history: Reading[], now: number) {
  const series = history
    .filter((r) => r.channel === channel && Date.parse(r.at) <= now)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  let lost = 0,
    covered = 0;
  // One non-overlapping interval per reading. Never extrapolate through a data gap.
  for (const [i, r] of series.entries()) {
    const start = Date.parse(r.at);
    const end = Math.min(
      now,
      start + (r.source === "staff" ? 5 : 2) * minute,
      Date.parse(series[i + 1]?.at ?? "") || now,
    );
    if (r.actual === null) continue;
    for (let t = start; t < end;) {
      const next = Math.min(end, (Math.floor(t / minute) + 1) * minute);
      if (scheduled(channel, t)) {
        covered += next - t;
        if (!r.actual) lost += next - t;
      }
      t = next;
    }
  }
  const last = series.at(-1);
  const current =
    last &&
    now - Date.parse(last.at) < (last.source === "staff" ? 5 : 2) * minute
      ? last
      : null;
  const expected = scheduled(channel, now);
  return {
    expected,
    current,
    mismatch: current?.actual != null && current.actual !== expected,
    lost: lost / minute,
    covered: covered / minute,
  };
}

/** Explain scheduled closures only. A clock reading never enables delivery. */
export function deliveryClosureLabel(serverNow: unknown) {
  const at = typeof serverNow === "string" ? Date.parse(serverNow) : NaN;
  if (!Number.isFinite(at)) return "";
  const today = mealDeckLutonTodayAt(at);
  if (!today) return "";
  if (today.phase === "closed") return "Closed today";
  if (today.phase === "before") return "Kitchen opens at " + today.opensLabel;
  return scheduled("delivery", at) ? "" : "Delivery closed at 10:15 pm";
}

// Calendar information only. An opening is never a reservation or a promise of capacity.
export function nextKitchenOpening(serverNow: unknown) {
  const now = typeof serverNow === "string" ? Date.parse(serverNow) : NaN;
  if (!Number.isFinite(now)) return "";
  const today = mealDeckLutonTodayAt(now);
  if (!today || today.phase === "open") return "";
  if (today.phase === "before") return "Kitchen opens today at " + today.opensLabel + " UK time.";
  const date = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London", year: "numeric", month: "numeric", day: "numeric",
  }).formatToParts(now);
  const part = (key: string) => Number(date.find(p => p.type === key)?.value);
  for (let offset = 1; offset <= 7; offset++) {
    // Noon stays on the same UK civil date through both clock changes.
    const day = mealDeckLutonTodayAt(Date.UTC(part("year"),part("month")-1,part("day")+offset,12));
    if (day?.opensLabel) return "Kitchen opens " + (offset === 1 ? "tomorrow ("+day.weekday+")" : "on "+day.weekday) + " at " + day.opensLabel + " UK time.";
  }
  return "";
}
