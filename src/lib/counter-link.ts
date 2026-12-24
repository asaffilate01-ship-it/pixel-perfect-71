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
      token: z.uuid().optional(),
      basket: z.string().max(32000).optional(),
    })
    .parse(await res.json());
}
export async function claimBasket(token: string, cash = false) {
  const result = await counterRequest(
    { action: "claim", token: z.uuid().parse(token), destination: cash ? "cash" : "phone" },
    cash,
  );
  return result.basket ?? null;
}
