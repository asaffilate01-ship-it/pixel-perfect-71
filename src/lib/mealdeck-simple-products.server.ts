import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  CheckoutProblem,
  checkoutQuoteInput,
  normaliseCheckoutSelection,
  type TrustedSimpleCheckoutProduct,
} from "./mealdeck-checkout-selection";
import { isApprovedSimpleProductSection, isSimpleProductSku } from "./mealdeck-simple-products";
import { createPaymentClients } from "./mealdeck-payment-server-core";
import { readMealDeckRuntimeConfig, type MealDeckRuntimeEnv } from "./mealdeck-runtime-config";

type Scope = { tenantId: string; locationId: string };
type RegistryClient = Pick<SupabaseClient, "rpc">;
const registry = z.strictObject({
  version: z.literal(1),
  tenantId: z.uuid(),
  locationId: z.uuid(),
  products: z
    .array(
      z
        .strictObject({
          sku: z.string().refine(isSimpleProductSku),
          brandId: z.enum(["tavo-chicken", "moktl", "loadd", "skorch-burgers", "souvano"]),
          sectionId: z.string().min(1).max(100),
          revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
        })
        .refine((product) => isApprovedSimpleProductSection(product.brandId, product.sectionId)),
    )
    .max(60),
});

function unavailable() {
  return new CheckoutProblem(
    "menu_unavailable",
    "The current menu could not be verified. Refresh your menu before continuing.",
    503,
  );
}

function itemUnavailable() {
  return new CheckoutProblem(
    "item_unavailable",
    "An item in your basket is no longer available. Review your menu choices.",
    409,
  );
}

/** The service-only registry is admission evidence; canonical SQL still locks and prices each item. */
export async function readSimpleCheckoutProducts(
  picks: readonly { itemId: string }[],
  scope: Scope,
  client: RegistryClient,
): Promise<TrustedSimpleCheckoutProduct[]> {
  const requested = [
    ...new Set(picks.map((pick) => pick.itemId).filter(isSimpleProductSku)),
  ].sort();
  if (!requested.length) return [];
  if (
    requested.length > 60 ||
    !z.uuid().safeParse(scope.tenantId).success ||
    !z.uuid().safeParse(scope.locationId).success
  )
    throw unavailable();
  let raw: unknown;
  try {
    const { data, error } = await client
      .rpc("mealdeck_checkout_simple_products", {
        p_tenant: scope.tenantId,
        p_location: scope.locationId,
        p_skus: requested,
      })
      .abortSignal(AbortSignal.timeout(8000));
    if (error?.message === "mealdeck_checkout_item_unavailable") throw itemUnavailable();
    if (error) throw unavailable();
    raw = data;
  } catch (error) {
    if (error instanceof CheckoutProblem && error.code === "item_unavailable") throw error;
    throw unavailable();
  }
  const parsed = registry.safeParse(raw);
  if (
    !parsed.success ||
    parsed.data.tenantId !== scope.tenantId ||
    parsed.data.locationId !== scope.locationId
  )
    throw unavailable();
  const products = parsed.data.products;
  if (
    new Set(products.map((product) => product.sku)).size !== products.length ||
    products.some((product) => !requested.includes(product.sku))
  )
    throw unavailable();
  if (products.length !== requested.length) throw itemUnavailable();
  return products;
}

export async function normalisePublishedCheckoutSelection(
  input: unknown,
  scope: Scope,
  client: RegistryClient,
) {
  const parsed = checkoutQuoteInput.safeParse(input);
  if (!parsed.success)
    throw new CheckoutProblem(
      "invalid_selection",
      "Please review your basket and collection details.",
    );
  const products = await readSimpleCheckoutProducts(parsed.data.picks, scope, client);
  return normaliseCheckoutSelection(input, scope.tenantId, products);
}

/** WhatsApp has its own durable store; open a service registry client only for a new simple selection. */
export async function normalisePublishedCheckoutSelectionFromEnv(
  input: unknown,
  env: MealDeckRuntimeEnv,
  fetcher: typeof fetch = fetch,
) {
  const parsed = checkoutQuoteInput.safeParse(input);
  const scope = readMealDeckRuntimeConfig(env, "luton");
  if (!parsed.success)
    throw new CheckoutProblem(
      "invalid_selection",
      "Please review your basket and collection details.",
    );
  if (!scope) throw unavailable();
  if (!parsed.data.picks.some((pick) => isSimpleProductSku(pick.itemId)))
    return normaliseCheckoutSelection(input, scope.tenantId);
  const clients = createPaymentClients(env, fetcher);
  if (!clients) throw unavailable();
  return normalisePublishedCheckoutSelection(input, clients.config, clients.service);
}
