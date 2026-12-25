import { z } from "zod";
export async function counterRequest(input: Record<string, string>, staff = false) {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (staff) {
    const { getMealDeckOpsClient } = await import("./mealdeck-ops-browser");
    const { data } = await getMealDeckOpsClient().auth.getSession();
    if (!data.session) throw new Error("Sign in again.");
    headers.set("Authorization", "Bearer " + data.session.access_token);
  }
  const res = await fetch("/api/counter", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers,
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error("Unable to verify this request.");
  return z
    .object({
      ok: z.literal(true).optional(),
      bound: z.literal(true).optional(),
      check: z.enum(["order", "reserved", "claimed"]).optional(),
      token: z.uuid().optional(),
      basket: z.string().max(32000).optional(),
    })
    .parse(await res.json());
}
export async function claimBasket(token: string, cash = false) {
  // Reopen a lost response only from this tab. Never store the QR bearer.
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(z.uuid().parse(token)),
  );
  const key = "md-counter-claim:" + Array.from(new Uint8Array(digest)).join("-");
  const claimKey = z.uuid().parse(sessionStorage.getItem(key) ?? crypto.randomUUID());
  sessionStorage.setItem(key, claimKey);
  if (sessionStorage.getItem(key) !== claimKey) throw new Error("Recovery unavailable");
  const result = await counterRequest(
    {
      action: "claim",
      claimKey,
      token: z.uuid().parse(token),
      destination: cash ? "cash" : "phone",
    },
    cash,
  );
  if (!result.bound || !result.basket) throw new Error("Unverified transfer");
  return { basket: result.basket, claimKey };
}

export async function inspectCounterCode(token: string) {
  const { check } = await counterRequest({ action: "inspect", token: z.uuid().parse(token) }, true);
  if (check === "order")
    return "An order already exists. Check payment in order history. Do not collect again.";
  if (check === "reserved")
    return "Cash is reserved at the original till. Reconcile there before taking any cash.";
  if (check === "claimed")
    return "Already claimed. Check the original checkout before taking any money.";
  throw new Error("Check unavailable.");
}
