import { customerEntryPolicy } from "../../../src/lib/mealdeck-customer-entry";

/** Disposable browser fixture: no Start server function or external Auth/provider access. */
export async function getMealDeckCustomerEntryPolicy() {
  return customerEntryPolicy();
}
export async function getMealDeckCustomerPushConfig() {
  return { publicKey: null };
}
