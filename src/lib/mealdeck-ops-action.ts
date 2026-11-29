import type { z } from "zod";
import { getMealDeckOpsClient } from "./mealdeck-ops-browser";

/** Staff actions keep the verified account and backend binding across the request.
 * Database permissions and enrolled MFA are independently checked by the server. */
export async function requestOpsAction<T>(
  path: string,
  body: Record<string, unknown>,
  schema: z.ZodType<T>,
  signal: AbortSignal,
): Promise<T> {
  const client = getMealDeckOpsClient();
  const verified = await client.auth.getUser();
  const session = await client.auth.getSession();
  const token = session.data.session?.access_token;
  if (!verified.data.user || !token || session.data.session?.user.id !== verified.data.user.id)
    throw new Error("Sign in again before updating this order.");
  const response = await fetch(path, {
    method: "POST",
    cache: "no-store",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
  });
  const raw: unknown = await response.json();
  if (signal.aborted) throw new DOMException("Request cancelled", "AbortError");
  if (
    client !== getMealDeckOpsClient() ||
    (await client.auth.getUser()).data.user?.id !== verified.data.user.id
  )
    throw new Error("Your staff session changed. Sign in and refresh the order.");
  if (!response.ok) {
    const message =
      raw && typeof raw === "object" && "message" in raw && typeof raw.message === "string"
        ? raw.message
        : null;
    throw new Error(
      message && message.length <= 300
        ? message
        : "The result could not be confirmed. Refresh this order before trying again.",
    );
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success)
    throw new Error("The result could not be verified. Refresh this order before trying again.");
  return parsed.data;
}
