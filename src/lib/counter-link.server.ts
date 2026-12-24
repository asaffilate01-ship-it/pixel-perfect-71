import { z } from "zod";
import {
  createPaymentClients,
  readPaymentInput,
  requirePaymentOrigin,
  verifiedPaymentUser,
  PAYMENT_NO_STORE,
  paymentErrorResponse,
} from "./mealdeck-payment-server-core";
import type { MealDeckRuntimeEnv } from "./mealdeck-runtime-config";
import { readOnlineCheckoutStatus } from "./mealdeck-online-checkout.server";
import { readPublicMenuSnapshot } from "./mealdeck-public-menu.server";
import { hydrateMealDeckPublicMenu } from "./mealdeck-public-menu";
import { rebuildKioskBasket } from "./kiosk-basket";
import { pickupOpen } from "./kiosk-code";
import { scheduled } from "./trading-clock";

const cookie = "__Host-md-counter";
const destination = z.enum(["cash", "phone"]);
const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("inspect"), token: z.uuid() }).strict(),
  z.object({ action: z.literal("pair"), token: z.uuid() }).strict(),
  z.object({ action: z.literal("heartbeat"), status: z.enum(["online", "closed"]) }).strict(),
  z
    .object({
      action: z.literal("issue"),
      draftId: z.uuid(),
      destination,
      basket: z.string().max(32000),
    })
    .strict(),
  z
    .object({ action: z.literal("claim"), claimKey: z.uuid(), destination, token: z.uuid() })
    .strict(),
]);
export async function handleCounter(
  request: Request,
  env: MealDeckRuntimeEnv,
  fetcher: typeof fetch = fetch,
) {
  const no = () =>
    Response.json({ error: "unavailable" }, { status: 409, headers: PAYMENT_NO_STORE });
  try {
    requirePaymentOrigin(request);
    const data = body.safeParse(await readPaymentInput(request, 40000));
    if (
      !data.success ||
      (data.data.action !== "inspect" && env["MEALDECK_COUNTER_ENABLED"] !== "true")
    )
      return no();
    const input = data.data;
    const clients = createPaymentClients(env, fetcher);
    if (!clients) return no();
    const staff = request.headers.has("Authorization");
    if (input.action === "inspect" && !staff) return no();
    if (
      staff &&
      input.action !== "inspect" &&
      !(
        (input.action === "issue" && input.destination === "phone") ||
        (input.action === "claim" && input.destination === "cash")
      )
    )
      return no();
    const actor = staff ? await verifiedPaymentUser(request, clients.publicClient, true) : null;
    const key = request.headers
      .get("cookie")
      ?.split(";")
      .map((s) => s.trim())
      .find((s) => s.startsWith(cookie + "="))
      ?.slice(cookie.length + 1);
    if (
      !actor &&
      (input.action === "heartbeat" || input.action === "issue") &&
      !z.uuid().safeParse(key).success
    )
      return no();
    if (input.action === "issue" || input.action === "claim") {
      if (input.action === "claim" && (input.destination === "cash") !== staff) return no();
      const gate = await readOnlineCheckoutStatus(env, fetcher);
      const now = Date.parse(gate.openingOffer.serverNow);
      if (!pickupOpen(gate) || !Number.isFinite(now) || !scheduled("collection", now)) return no();
      if (
        input.action === "issue" &&
        !rebuildKioskBasket(
          input.basket,
          hydrateMealDeckPublicMenu(await readPublicMenuSnapshot(env, fetcher)),
        )
      )
        return no();
    }
    const { data: out, error } = await clients.service.rpc("md_counter_transfer", {
      p_tenant: clients.config.tenantId,
      p_location: clients.config.locationId,
      p_actor: actor,
      p_key: staff ? null : (key ?? null),
      p_data: input,
    });
    if (error || !out) return no();
    if (input.action === "pair") {
      const secret = z.object({ key: z.uuid() }).parse(out);
      return Response.json(
        { ok: true },
        {
          headers: {
            ...PAYMENT_NO_STORE,
            "Set-Cookie":
              cookie +
              "=" +
              secret.key +
              "; HttpOnly; Path=/; SameSite=Strict; Secure; Max-Age=2592000",
          },
        },
      );
    }
    const response =
      input.action === "inspect"
        ? z.object({ check: z.enum(["order", "reserved", "claimed"]) })
        : input.action === "claim"
          ? z.object({ bound: z.literal(true), basket: z.string().max(32000) })
          : input.action === "issue"
            ? z.object({ token: z.uuid() })
            : z.object({ ok: z.literal(true) });
    return Response.json(response.parse(out), { headers: PAYMENT_NO_STORE });
  } catch (e) {
    return paymentErrorResponse(e);
  }
}
