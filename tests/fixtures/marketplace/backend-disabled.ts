/** Synthetic ticket callbacks never have an authenticated backend connection. */
export async function getMealDeckPublicBackend(): Promise<never> {
  throw new Error("The marketplace fixture has no backend connection.");
}
