const included = "Choose The Ace, The Cruncher or Big Flame as your burger. Includes stir-fry donner, mac & cheese, 3 wings or 3 tenders, 2 chilli bites, ";
export const munchBoxContents = {
  "Munch Box 1": included + "beef or chicken Load’d fries and a drink.",
  "Munch Box 2": included + "lamb chops, beef or chicken Load’d fries and a drink.",
} as const;

/** KDS receives the purchased brand and dish labels on both current and completed tickets. */
export function purchasedMunchBoxContents(brand: string, dish: string): string | null {
  if (!/^load['’]?d(?: by mealdeck)?$/i.test(brand.trim())) return null;
  const name = dish.trim();
  return name === "Munch Box 1" || name === "Munch Box 2" ? munchBoxContents[name] : null;
}
