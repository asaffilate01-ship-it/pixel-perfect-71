export async function getAmar(): Promise<never> {
  throw new Error("The publication fixture cannot request live campaign data.");
}
export { getAmar as getMealDeckCinemaPromotion };
