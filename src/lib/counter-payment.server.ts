import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { CheckoutProblem } from "./mealdeck-checkout-selection";

type Actor = { staff: string } | { customer: string } | { guestHash: string };

export const counterSource = z.union([
  z.strictObject({ claimKey: z.uuid() }),
  z.strictObject({ draftId: z.uuid() }),
]);

export function counterConflict() {
  return new CheckoutProblem(
    "counter_in_progress",
    "Check the original counter payment with the team. Do not pay or take cash again.",
    409,
  );
}

export async function counterPayment(
  service: SupabaseClient,
  config: { tenantId: string; locationId: string },
  actor: Actor,
  command:
    | ({ action: "attach"; quoteId: string } & z.infer<typeof counterSource>)
    | { action: "reserve"; quoteId: string; attemptId: string }
    | { action: "recover"; quoteId: string; attemptId: string; claimKey: string },
  directCashOnly = false,
) {
  const rpc = directCashOnly ? "md_counter_direct_cash" : "md_counter_payment";
  const { data, error } = await service.rpc(rpc, {
    p_tenant: config.tenantId,
    p_location: config.locationId,
    p_actor: "staff" in actor ? actor.staff : null,
    p_customer: "customer" in actor ? actor.customer : null,
    p_guest_hash: "guestHash" in actor ? actor.guestHash : null,
    p_data: command,
  });
  if (error || !data) throw counterConflict();
  if (command.action === "attach") return z.strictObject({ attemptId: z.uuid() }).parse(data);
  if (command.action === "reserve")
    return z.strictObject({ reserved: z.literal(true) }).parse(data);
  return z
    .union([
      z.strictObject({ state: z.literal("review") }),
      z.strictObject({ state: z.literal("receipt"), orderId: z.uuid() }),
      z.strictObject({ state: z.literal("retry"), orderId: z.uuid().optional() }),
    ])
    .parse(data);
}
