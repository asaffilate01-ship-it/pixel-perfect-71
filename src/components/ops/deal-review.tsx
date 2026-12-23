import { useState } from "react";
export const proposals = [
  ["Solo Deck", "Burger, fries and drink", 699],
  ["Chicken Deck", "3 tenders, fries and drink", 799],
  ["Loaded Deck", "Loaded fries and drink", 699],
  ["Double Deck", "2 burgers, 2 fries and 2 drinks", 1499],
  ["Date Night", "2 mains, 2 sides and 2 drinks", 1899],
  ["Family Deck", "4 mains, sharing sides and drinks", 2999],
  ["Mega Deck", "6 mains, sharing sides and drinks", 4499],
] as const;
export function DealReview() {
  const [costs, setCosts] = useState<Record<string, string>>({});
  return (
    <details>
      <summary className="cursor-pointer py-3 font-semibold">
        Direct deals · seven costing drafts
      </summary>
      <p>
        Staff only. Enter total costs per bundle including packaging, fees, tax
        and delivery contribution. Estimates stay on this screen. No checkout
        prices change.
      </p>
      {proposals.map(([name, items, pence]) => (
        <div key={name} className="grid gap-2 py-3 border-b sm:grid-cols-2">
          <div>
            <strong>
              {name} · £{(pence / 100).toFixed(2)}
            </strong>
            <p>{items}</p>
          </div>
          <label>
            Cost £{" "}
            <input
              type="number"
              step=".01"
              min="0"
              className="rounded border bg-white text-black w-24 p-2"
              value={costs[name] ?? ""}
              onChange={(e) => setCosts({ ...costs, [name]: e.target.value })}
            />
            {costs[name] && Number(costs[name]) >= 0 && (
              <span className="block">
                Remaining £{(pence / 100 - Number(costs[name])).toFixed(2)}
              </span>
            )}
          </label>
        </div>
      ))}
    </details>
  );
}
