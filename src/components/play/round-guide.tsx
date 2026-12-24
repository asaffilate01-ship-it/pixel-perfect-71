import { useState } from "react";
import { ARCADE_GAMES, type ArcadeGameId } from "@/lib/mealdeck-arcade-library";
import "./round-guide.css";

export const guide: Record<ArcadeGameId, [string, string]> = {
  "food-ludo": [
    "Get two pieces moving before racing ahead.",
    "Bring all four pieces home with friends.",
  ],
  "order-total": [
    "Subtract the most expensive item first. Look for a pair that makes the remainder.",
    "Match all five totals.",
  ],
  "snack-trail": [
    "Use step mode to plan an escape before taking a bite.",
    "Collect five bites without crossing your tail.",
  ],
  "skewer-sort": [
    "Save a spare skewer for moving buried bites.",
    "Leave one spare until the final colour.",
  ],
  "pantry-sweep": [
    "A clue with enough flagged neighbours can reveal the next safe shelf.",
    "Clear a board using clues alone.",
  ],
  "bento-sudoku": [
    "Find the row with the fewest empty spaces. Check its missing symbols against the columns.",
    "Complete a small tray before trying six.",
  ],
  "tray-lines": ["Avoid drawing the third edge of an open box.", "Close two boxes on one turn."],
  "sauce-switch": [
    "Start at the top and fix each row with switches below it.",
    "Clear the smallest tray before moving up.",
  ],
  "menu-quest": [
    "Look for the least common letter first, then trace back to the start.",
    "Find three words without a false start.",
  ],
  "tray-tactics": [
    "Protect corners. A big flip can give your opponent an edge.",
    "Hold two corners at the finish.",
  ],
  "feast-2048": [
    "Keep your largest tile in one corner and build along the edge.",
    "Create a 128 tile.",
  ],
  "four-to-feast": [
    "Start near the centre and watch for diagonal threats.",
    "Build two winning moves at the same time.",
  ],
  "order-echo": [
    "Group the order into pairs and rehearse them silently.",
    "Repeat five steps in sequence.",
  ],
  "kitchen-shuffle": [
    "Finish the top row first and move the gap around it.",
    "Solve the smaller board without restarting.",
  ],
  pairs: [
    "Start in one corner and remember each dish by its position.",
    "Find two pairs in consecutive turns.",
  ],
  recipe: [
    "Read the whole recipe before selecting ingredients.",
    "Complete two dishes on your first try.",
  ],
  "kitchen-chaos": [
    "Keep a flexible play in reserve for a difficult hand.",
    "Finish a round against the chef.",
  ],
  snap: ["Watch the logo shape as well as the colours.", "Make three correct calls in a row."],
  "go-dish": ["Remember which ranks your opponent asks for.", "Complete two sets in a round."],
  "full-house": [
    "Look for a group of three, then search for a different pair.",
    "Complete a hand without changing your triple.",
  ],
  solitaire: [
    "Reveal hidden cards before using up empty spaces.",
    "Open a column and use it to uncover another card.",
  ],
};

export function RoundGuide({
  game,
  choose,
}: {
  game: ArcadeGameId;
  choose: (id: ArcadeGameId) => void;
}) {
  const [expanded, toggle] = useState(false);
  const [tip, goal] = guide[game];
  const next =
    ARCADE_GAMES[(ARCADE_GAMES.findIndex((x) => x.id === game) + 1) % ARCADE_GAMES.length]!;
  return (
    <aside className="md-round-guide" aria-label="Game guide">
      <button type="button" aria-expanded={expanded} onClick={() => toggle(!expanded)}>
        <span>Playing tip &amp; challenge</span>
        <span aria-hidden="true">{expanded ? "−" : "+"}</span>
      </button>
      {expanded && (
        <div>
          <p>{tip}</p>
          <p>
            <strong>Try this round</strong> · {goal}
          </p>
          <a href="#arcade-active-game">Back to game ↓</a>
          <button type="button" onClick={() => choose(next.id)}>
            Switch to {next.name} →
          </button>
        </div>
      )}
    </aside>
  );
}

const lists = {
  "Quick break": ["pairs", "order-total", "snap", "order-echo", "snack-trail"],
  "Think it through": [
    "bento-sudoku",
    "pantry-sweep",
    "kitchen-shuffle",
    "skewer-sort",
    "sauce-switch",
    "menu-quest",
    "recipe",
    "feast-2048",
  ],
  "With friends": ["food-ludo", "four-to-feast", "tray-lines", "tray-tactics"],
  "Card table": ["go-dish", "solitaire", "full-house", "kitchen-chaos"],
} satisfies Record<string, ArcadeGameId[]>;
export function RoundPicker({ choose }: { choose: (id: ArcadeGameId) => void }) {
  const [list, set] = useState<keyof typeof lists>("Quick break");
  return (
    <section className="md-round-picker" aria-label="Choose a game by mood">
      <h2>What are you in the mood for?</h2>
      <div>
        {(Object.keys(lists) as (keyof typeof lists)[]).map((key) => (
          <button type="button" key={key} aria-pressed={list === key} onClick={() => set(key)}>
            {key}
          </button>
        ))}
      </div>
      <div aria-live="polite">
        {lists[list].map((id) => (
          <button key={id} type="button" onClick={() => choose(id)}>
            {ARCADE_GAMES.find((g) => g.id === id)?.name} ↗
          </button>
        ))}
      </div>
    </section>
  );
}
