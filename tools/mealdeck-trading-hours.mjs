import { mealDeckLutonHoursOn } from "../src/lib/mealdeck-launch-schedule.ts";
const days = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];
export function rollingHours(now) {
  const date = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const start = Date.parse(date + "T12:00:00Z");
  const result = {};
  for (let offset = 0; offset < 7; offset++) {
    const day = mealDeckLutonHoursOn(
      new Date(start + offset * 86400000).toISOString().slice(0, 10),
    );
    if (!day) throw Error("Invalid London date");
    result[day.weekday.toLowerCase()] = day.open
      ? [{ from: day.open.opens, to: day.open.closes }]
      : [];
  }
  return result;
}
function canonical(hours) {
  if (!hours || Object.keys(hours).some((d) => !days.includes(d)))
    throw Error("Unknown hours");
  return JSON.stringify(
    days.map((d) => (hours[d] ?? []).map(({ from, to }) => [from, to])),
  );
}
// An explicit first-use baseline prevents replacing unreviewed provider changes.
export async function reconcileHours(cfg, now, approved, fetcher = fetch) {
  if (cfg?.site !== "175yq-0" || !cfg.token || cfg.sources?.size !== 3)
    throw Error("Check all Luton connections");
  const send = async (body) => {
    const r = await fetcher("https://api.hubrise.com/v1/locations/175yq-0", {
      method: body ? "PATCH" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      headers: {
        "X-Access-Token": cfg.token,
        "Content-Type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!r.ok) throw Error("HubRise hours request failed");
    if (body) return;
    const loc = await r.json();
    if (loc.id !== cfg.site || loc.cutoff_time !== "06:00")
      throw Error("Verify Luton location and cutoff");
    return loc.opening_hours;
  };
  const desired = rollingHours(now);
  const existing = await send();
  if (canonical(existing) === canonical(desired)) return "aligned";
  const allowed = [
    rollingHours(now - 86400000),
    rollingHours(Date.parse("2027-01-11T12:00Z")),
  ];
  if (!approved || !allowed.some((h) => canonical(existing) === canonical(h)))
    return "review";
  await send({ opening_hours: desired });
  if (canonical(await send()) !== canonical(desired))
    throw Error("Hours readback mismatch");
  return "updated";
}
