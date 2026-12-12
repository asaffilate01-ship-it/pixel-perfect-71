/** Fixed owner-confirmed GMT schedule. Presentation only; never authorises a prize entry. */
export const MUNCHBOX_CINEMA_SCHEDULE = {
  campaign: "munchbox-cinema-20261203",
  advertiseAt: "2026-12-02T20:00:00.000Z",
  startsAt: "2026-12-03T00:00:00.000Z",
  endsAt: "2026-12-12T00:00:00.000Z",
  drawsAt: "2026-12-12T19:00:00.000Z",
  minimumPaidPence: 1000,
  screeningAt: "2026-12-16T19:20:00.000Z",
  timezone: "Europe/London",
} as const;

export type CinemaPromoPhase = "hidden" | "teaser" | "active" | "ended";
export type CinemaPromoSnapshot = {
  phase: CinemaPromoPhase;
  serverNow: string;
  nextTransitionAt: string | null;
  approved: boolean;
  claimBy: string | null;
  winner: string | null;

};

export function cinemaPromoPhase(now: number, approved: boolean): CinemaPromoPhase {
  if (!approved || !Number.isFinite(now)) return "hidden";
  if (now < Date.parse(MUNCHBOX_CINEMA_SCHEDULE.advertiseAt)) return "hidden";
  if (now < Date.parse(MUNCHBOX_CINEMA_SCHEDULE.startsAt)) return "teaser";
  if (now < Date.parse(MUNCHBOX_CINEMA_SCHEDULE.endsAt)) return "active";
  return "ended";
}

export function cinemaPromoNextTransition(now: number, approved: boolean): string | null {
  if (!approved || !Number.isFinite(now)) return null;
  return [MUNCHBOX_CINEMA_SCHEDULE.advertiseAt, MUNCHBOX_CINEMA_SCHEDULE.startsAt,
    MUNCHBOX_CINEMA_SCHEDULE.endsAt, MUNCHBOX_CINEMA_SCHEDULE.screeningAt].find(at => Date.parse(at) > now) ?? null;
}

/** Schedule polling from the server clock; clients never promote themselves to a new phase. */
export function cinemaPromoRefreshDelay(snapshot: CinemaPromoSnapshot, elapsedMs = 0): number {
  const transition = snapshot.nextTransitionAt === null ? Infinity :
    Date.parse(snapshot.nextTransitionAt) - Date.parse(snapshot.serverNow) - Math.max(0, elapsedMs);
  return Math.max(250, Math.min(60_000, Number.isFinite(transition) ? transition : 60_000));
}

/** Expired campaigns never advertise. Only the dedicated Offers page may show a published result. */
export function cinemaPromoPresentation(
  snapshot: CinemaPromoSnapshot | null,
  allowResult = false,
): "hidden" | "advertising" | "result" {
  if (!snapshot?.approved || snapshot.phase === "hidden") return "hidden";
  const now = Date.parse(snapshot.serverNow);
  if (!Number.isFinite(now)) return "hidden";
  if (snapshot.phase === "ended") {
    return allowResult && snapshot.winner && /^\d{4,}-\d{4}$/.test(snapshot.winner) &&
      now >= Date.parse(MUNCHBOX_CINEMA_SCHEDULE.drawsAt) &&
      now < Date.parse(MUNCHBOX_CINEMA_SCHEDULE.screeningAt)
      ? "result" : "hidden";
  }
  return now < Date.parse(MUNCHBOX_CINEMA_SCHEDULE.endsAt) ? "advertising" : "hidden";
}

/** Match the exact approved campaign configuration before displaying entries or allowing a draw. */
export function cinemaPromoConfigMatches(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const config = value as { minimumPaidPence?: unknown; closesAt?: unknown; drawsAt?: unknown };
  return config.minimumPaidPence === MUNCHBOX_CINEMA_SCHEDULE.minimumPaidPence &&
    typeof config.closesAt === "string" &&
    Date.parse(config.closesAt) === Date.parse(MUNCHBOX_CINEMA_SCHEDULE.endsAt) &&
    typeof config.drawsAt === "string" &&
    Date.parse(config.drawsAt) === Date.parse(MUNCHBOX_CINEMA_SCHEDULE.drawsAt);
}
