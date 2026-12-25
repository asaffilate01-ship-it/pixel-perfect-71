// This carries an untrusted shopping list only. No payment or order authority.
export type Destination = "phone" | "cash";
export const KIOSK_TTL = 5 * 60_000;
export const IDLE_MS = 90_000;
export function kioskCode(destination: Destination, basket: string, issued: number) {
  const payload = btoa(Array.from(new TextEncoder().encode(basket), byte => String.fromCharCode(byte)).join(""))
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  const code = ["MDL1", destination, issued, payload].join(".");
  if (code.length > 1850) throw new Error("Basket too large for QR. Please ask staff for help.");
  return code;
}

export function readKioskCode(code: string, destination: Destination, now: number) {
  if (!Number.isSafeInteger(now) || code.length > 1850) return null;
  const match = /^MDL1\.(phone|cash)\.(\d{13})\.([\w-]+)$/.exec(code);
  if (!match || match[1] !== destination || !match[3]) return null;
  const issued = Number(match[2]);
  if (issued > now + 30_000 || now >= issued + KIOSK_TTL) return null;
  try {
    const binary = atob(match[3].replaceAll("-", "+").replaceAll("_", "/"));
    const basket = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, ch => ch.charCodeAt(0)));
    return kioskCode(destination, basket, issued) === code ? basket : null;
  } catch { return null; }
}

/** Operations issues UUIDv4 invitations. Only the server can redeem one. */
export function readPairingInvitation(input: string): string | null {
  const token = input.trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(token)
    ? token.toLowerCase()
    : null;
}

export function pickupOpen(value: unknown) {
  if (!value || typeof value !== "object") return false;
  const s = value as Record<string, unknown>;
  const kitchen = s["kitchen"] as {state?: string} | undefined;
  return s["available"] === true && !s["advanceOnly"] && !s["closedToday"] &&
    kitchen?.state !== "closed" && kitchen?.state !== "paused" &&
    Array.isArray(s["fulfilments"]) && s["fulfilments"].includes("pickup");
}

export function idleState(lastActive: number, now: number) {
  const elapsed = now - lastActive;
  const remaining = elapsed < 0 ? 0 : Math.max(0, Math.ceil((IDLE_MS - elapsed) / 1000));
  return { remaining, warning: remaining <= 15, expired: remaining === 0 };
}
