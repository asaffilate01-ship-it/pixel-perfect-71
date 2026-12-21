import {
  parseKitchenAvailability,
  type KitchenAvailability,
} from "./mealdeck-kitchen-availability";
import type { MealDeckLutonToday } from "./mealdeck-launch-schedule";

/**
 * What the server last said about new Luton orders. `null` means it has not
 * answered, or the answer is too old to rely on.
 */
export type LutonTradingAnswer = {
  available: boolean;
  kitchen: KitchenAvailability | null;
  /** Server clock when it answered, in milliseconds. */
  serverNow: number;
};

/** Read only the fields this label needs from the public availability answer. */
export function parseLutonTradingAnswer(value: unknown): LutonTradingAnswer | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const offer = input["openingOffer"];
  const stamp =
    offer && typeof offer === "object" && !Array.isArray(offer)
      ? (offer as Record<string, unknown>)["serverNow"]
      : null;
  const serverNow = typeof stamp === "string" ? Date.parse(stamp) : NaN;
  if (typeof input["available"] !== "boolean" || !Number.isFinite(serverNow)) return null;
  return {
    available: input["available"],
    kitchen: parseKitchenAvailability(input["kitchen"]),
    serverNow,
  };
}

export type LutonTradingStatus = {
  tone: "open" | "busy" | "waiting" | "stopped" | "unknown";
  /** Short customer-safe wording. */
  text: string;
  /** True only inside regular hours with the server accepting new orders. */
  openNow: boolean;
  /** Extra line for staff screens when hours and the saved state disagree. */
  staffNote: string | null;
};

/**
 * "Open now" needs both: today's regular hours cover the server's clock, and
 * the server says new orders are accepted. A staff Pause or Closed always wins.
 * A board that can be reached says nothing here, and neither does a missing answer.
 */
export function lutonTradingStatus(
  today: MealDeckLutonToday | null,
  answer: LutonTradingAnswer | null,
): LutonTradingStatus {
  if (today?.phase === "closed" && (!answer || !answer.kitchen))
    return {
      tone: "stopped",
      text: "Closed today",
      openNow: false,
      staffNote: "Luton is closed today, so the website takes no new orders. Tickets on this screen are unaffected.",
    };
  if (!today || !answer || !answer.kitchen)
    return {
      tone: "unknown",
      text: "Live status not confirmed",
      openNow: false,
      staffNote: "The website's ordering state could not be read. Tickets on this screen are unaffected.",
    };
  if (today.phase === "closed")
    return {
      tone: "stopped",
      text: "Closed today",
      openNow: false,
      staffNote: answer.available
        ? "Luton is closed today, but the website answered that it is taking orders. Choose Closed."
        : "Luton is closed today, so the website takes no new orders. Tickets on this screen are unaffected.",
    };
  const state = answer.kitchen.state;
  const inHours = today.phase === "open";
  if (state === "paused")
    return {
      tone: "stopped",
      text: "New orders paused",
      openNow: false,
      staffNote: inHours ? "Regular hours are running, but new website orders are paused." : null,
    };
  if (state === "closed")
    return {
      tone: "stopped",
      text: "Closed to new orders",
      openNow: false,
      staffNote: inHours ? "Regular hours are running, but the kitchen is set to Closed." : null,
    };
  if (today.phase === "before")
    return {
      tone: "waiting",
      text: `Opens ${today.opensLabel}`,
      openNow: false,
      staffNote: answer.available
        ? "The website is taking orders before regular hours start."
        : null,
    };
  if (today.phase === "after")
    return {
      tone: "waiting",
      text: "Regular hours have ended today",
      openNow: false,
      staffNote: answer.available
        ? "The website is still taking orders after regular hours. Choose Closed when service ends."
        : null,
    };
  if (!answer.available)
    return {
      tone: "stopped",
      text: "Ordering unavailable right now",
      openNow: false,
      staffNote: "Regular hours are running, but the website cannot take new orders right now.",
    };
  return state === "busy"
    ? { tone: "busy", text: "Open now · Busy", openNow: true, staffNote: null }
    : { tone: "open", text: "Open now", openNow: true, staffNote: null };
}
