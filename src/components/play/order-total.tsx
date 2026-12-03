import { useState } from "react";
import { useArcadeProgress } from "./arcade-progress";
import tableCss from "./food-table.css?url";

const foods = ["🍔 Burger", "🥗 Salad", "🍟 Fries", "🍕 Slice", "🥤 Drink", "🌮 Taco"];
function menu() {
  const prices = foods.map(() => 50 * (1 + Math.floor(Math.random() * 12)));
  const remaining = prices.slice();
  const target = Array.from(
    { length: 3 },
    () => remaining.splice(Math.floor(Math.random() * remaining.length), 1)[0]!,
  ).reduce((a, b) => a + b);
  return { prices, target };
}
const money = (pence: number) => "£" + (pence / 100).toFixed(2);
export function OrderTotal() {
  const [puzzle, setPuzzle] = useState<ReturnType<typeof menu> | null>(null);
  const [selected, setSelected] = useState<number[]>([]),
    [round, setRound] = useState(1),
    [won, setWon] = useState(false);
  const { recordCompletion } = useArcadeProgress();
  const sum = selected.reduce((total, i) => total + (puzzle?.prices[i] ?? 0), 0);
  function next() {
    setSelected([]);
    setPuzzle(menu());
  }
  function choose(i: number) {
    if (!puzzle || won) return;
    const picks = selected.includes(i) ? selected.filter((n) => n !== i) : [...selected, i];
    setSelected(picks);
    if (
      picks.length === 3 &&
      picks.reduce((n, index) => n + puzzle.prices[index]!, 0) === puzzle.target
    ) {
      if (round === 5) {
        setWon(true);
        recordCompletion({ id: crypto.randomUUID(), game: "order-total", result: "completed" });
      } else {
        setRound(round + 1);
        next();
      }
    }
  }
  return (
    <section className="food-table" aria-label="Order Total">
      <link rel="stylesheet" href={tableCss} precedence="game" />
      <h2>
        {won
          ? "Five orders served!"
          : puzzle
            ? "Build a " + money(puzzle.target) + " tray"
            : "Order Total"}
      </h2>
      <p>
        Pick three menu items that add up to the ticket. Tap an item again to take it off your tray.
      </p>
      {puzzle && !won ? (
        <>
          <p role="status">
            Ticket {round} of 5 · {money(sum)} of {money(puzzle.target)} · {selected.length} of 3
            items
          </p>
          <div className="food-piece-list">
            {foods.map((name, i) => (
              <button
                key={name}
                aria-pressed={selected.includes(i)}
                disabled={selected.length === 3 && !selected.includes(i)}
                onClick={() => choose(i)}
              >
                {selected.includes(i) ? "✓ " : ""}
                {name} · {money(puzzle.prices[i]!)}
              </button>
            ))}
          </div>
          {selected.length === 3 && <p>Adjust your tray to match the ticket.</p>}
        </>
      ) : (
        <button
          onClick={() => {
            setRound(1);
            setWon(false);
            next();
          }}
        >
          {won ? "Play again" : "Start serving"}
        </button>
      )}
    </section>
  );
}
