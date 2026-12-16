// Keep the sites independent. Calendar is for England and Wales, updated annually.
const closed = new Set(
  "01-01 03-26 03-29 05-03 05-31 08-30 12-27 12-28".split(" "),
);
export function serviceWindow(at: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const part = (key: string) => parts.find((p) => p.type === key)?.value ?? "";
  const day = part("month") + "-" + part("day");
  return (
    part("year") === "2027" &&
    day >= "01-04" &&
    !closed.has(day) &&
    !["Sat", "Sun"].includes(part("weekday")) &&
    +part("hour") >= 9 &&
    +part("hour") < 16
  );
}
