const included = "Your choice of burger, stir-fry donner, mac & cheese, 2 wings or 2 tenders, ";
export const munchBoxContents = {
  "Munch Box 1": included + "fries and a drink.",
  "Munch Box 2": included + "lamb chops, fries and a drink.",
} as const;

/** KDS receives the purchased brand and dish labels on both current and completed tickets. */
export function purchasedMunchBoxContents(brand: string, dish: string): string | null {
  if (!/^load['’]?d(?: by mealdeck)?$/i.test(brand.trim())) return null;
  const name = dish.trim();
  return name === "Munch Box 1" || name === "Munch Box 2" ? munchBoxContents[name] : null;
}
