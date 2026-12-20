export const opens = "2026-12-21T00:00:00Z";
export const closes = "2027-01-04T00:00:00Z";
export const draws = "2027-01-07T00:00:00Z";
export function festiveDate(now: number) {
  return now >= Date.parse(opens) && now < Date.parse(closes);
}
export function amarMatches(value: unknown) {
  const v = value as {
    minimumPaidPence?: number;
    opensAt?: string;
    closesAt?: string;
    drawsAt?: string;
  } | null;
  return (
    v?.minimumPaidPence === 1000 &&
    [
      [v.opensAt, opens],
      [v.closesAt, closes],
      [v.drawsAt, draws],
    ].every(([actual, expected]) => Date.parse(String(actual)) === Date.parse(String(expected)))
  );
}
