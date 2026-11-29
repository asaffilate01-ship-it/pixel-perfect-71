import { opsRpc } from "./mealdeck-ops-browser";
import {
  opsFoodInformationSchema,
  validateFoodInformationDraft,
  type FoodInformationDocument,
  type OpsFoodInformation,
} from "./mealdeck-food-information";

export type FoodInformationScope = { tenantId: string; locationId: string; itemId: string };
export type FoodInformationRequest = typeof opsRpc;

function verified(value: unknown, itemId: string): OpsFoodInformation {
  const result = opsFoodInformationSchema.safeParse(value);
  if (!result.success || result.data.itemId !== itemId)
    throw new Error("The saved food information could not be verified. Reload before changing it.");
  return result.data;
}

export async function readFoodInformation(
  scope: FoodInformationScope,
  request: FoodInformationRequest = opsRpc,
) {
  return verified(
    await request<unknown>("mealdeck_ops_food_information", {
      p_tenant: scope.tenantId,
      p_location: scope.locationId,
      p_item: scope.itemId,
    }),
    scope.itemId,
  );
}

export async function saveFoodInformation(
  scope: FoodInformationScope,
  previous: OpsFoodInformation,
  document: FoodInformationDocument,
  reviewed: boolean,
  attested: boolean,
  request: FoodInformationRequest = opsRpc,
) {
  const baseline = verified(previous, scope.itemId);
  const problem = validateFoodInformationDraft(document, reviewed);
  if (problem) throw new Error(problem);
  if (reviewed && !attested)
    throw new Error(
      "Confirm the ingredient, supplier and preparation information before publishing.",
    );
  const saved = verified(
    await request<unknown>("mealdeck_ops_save_food_information_checked", {
      p_tenant: scope.tenantId,
      p_location: scope.locationId,
      p_item: scope.itemId,
      p_expected_revision: baseline.revision,
      p_expected_basis: baseline.basis,
      p_document: document,
      p_reviewed: reviewed,
      p_attested: attested,
    }),
    scope.itemId,
  );
  if (
    saved.revision !== baseline.revision + 1 ||
    saved.status !== (reviewed ? "reviewed" : "unreviewed")
  )
    throw new Error(
      "The save response could not be verified. Reload the saved record before trying again.",
    );
  for (const key of ["serving", "ingredients", "crossContact", "evidence"] as const)
    if (saved.document[key] !== document[key])
      throw new Error(
        "The saved food information differs from your draft. Reload before continuing.",
      );
  for (const key of ["contains", "mayContain"] as const)
    if (
      JSON.stringify([...saved.document[key]].sort()) !== JSON.stringify([...document[key]].sort())
    )
      throw new Error(
        "The saved allergen selections differ from your draft. Reload before continuing.",
      );
  return saved;
}
