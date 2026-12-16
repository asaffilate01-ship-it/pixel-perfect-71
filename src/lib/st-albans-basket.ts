import type { Menu } from "./st-albans-contract";
import { validateModifierSelection } from "./st-albans-options";
export type Dish = Menu["items"][number];
export type Line = { dish: Dish; choices: string[]; qty: number; key: string };
export function pricedLine(dish: Dish, choices: string[]) {
  if (
    new Set(choices).size !== choices.length ||
    choices.some((id) => !dish.options.some((m) => m.id === id))
  )
    throw Error("Check your extras");
  const error = validateModifierSelection(dish.options, choices)[0];
  if (error) throw Error(error);
  return (
    dish.price +
    dish.options
      .filter((m) => choices.includes(m.id))
      .reduce((sum, m) => sum + m.price_cents, 0)
  );
}
export function totals(lines: Line[], menu: Menu, delivery: boolean) {
  const subtotal = lines.reduce(
    (n, l) => n + pricedLine(l.dish, l.choices) * l.qty,
    0,
  );
  const fee =
    delivery && subtotal > 0 && (!menu.free || subtotal < menu.free)
      ? menu.delivery
      : 0;
  return { subtotal, fee, total: subtotal + fee };
}
