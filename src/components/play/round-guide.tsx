import { circuit, roundStats } from "@/lib/arcade-circuit";
import { gameFoodArtwork } from "@/lib/game-food-artwork";
import type { ArcadeRoundRecord } from "@/lib/mealdeck-play-progress";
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
  rounds = [],
}: {
  game: ArcadeGameId;
  rounds?: ArcadeRoundRecord[];
  choose: (id: ArcadeGameId) => void;
}) {
  const [expanded, toggle] = useState(false);
  const [tip, goal] = guide[game];
  const stats = roundStats(game, rounds);
  const active = ARCADE_GAMES.find((x) => x.id === game)!;
  const next =
    ARCADE_GAMES.find(
      (x) =>
        x.id !== game && x.category === active.category && !rounds.some((r) => r.game === x.id),
    ) ?? ARCADE_GAMES[(ARCADE_GAMES.findIndex((x) => x.id === game) + 1) % ARCADE_GAMES.length]!;
  return (
    <aside className="md-round-guide" aria-label="Game guide">
      <button type="button" aria-expanded={expanded} onClick={() => toggle(!expanded)}>
        <span>Playing tip &amp; challenge</span>
        <span aria-hidden="true">{expanded ? "−" : "+"}</span>
      </button>
      {expanded && (
        <div>
          <p>{active.description}</p>
          <p>{tip}</p>
          <p>
            {stats.rounds
              ? stats.rounds +
                " finished here" +
                (stats.wins ? " · " + stats.wins + " wins" : "") +
                (stats.best !== null ? " · Best score " + stats.best : "")
              : "Your first round on this device"}
          </p>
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
export function RoundPicker({
  choose,
  rounds = [],
  today = "",
}: {
  choose: (id: ArcadeGameId) => void;
  rounds?: ArcadeRoundRecord[];
  today?: string;
}) {
  const [list, set] = useState<keyof typeof lists>("Quick break");
  const challenges = circuit(
    ARCADE_GAMES.map((g) => g.id),
    today,
    rounds,
  );
  const done = challenges.filter((g) => g.done).length;
  return (
    <section className="md-round-picker" aria-label="Choose a game by mood">
      {challenges.length > 0 && (
        <section className="md-daily-trio" aria-label="Today's three games">
          <div>
            <div>
              <small>TODAY’S THREE · UTC</small>
              <h2>{done === 3 ? "Three rounds complete!" : "Finish a round in each"}</h2>
            </div>
            <strong aria-live="polite">{done} / 3</strong>
          </div>
          <div>
            {challenges.map((x) => {
              const game = ARCADE_GAMES.find((g) => g.id === x.game)!;
              return (
                <button type="button" key={game.id} onClick={() => choose(game.id)}>
                  <img alt="" src={gameFoodArtwork[game.art]} width="44" height="44" />
                  <span>
                    {game.name}
                    <small>{x.done ? "✓ Completed" : "Play →"}</small>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}
      <h2>What are you in the mood for?</h2>
      <div>
        {(Object.keys(lists) as (keyof typeof lists)[]).map((key) => (
          <button type="button" key={key} aria-pressed={list === key} onClick={() => set(key)}>
            {key}
          </button>
        ))}
      </div>
      <div className="md-round-tiles" aria-live="polite">
        {lists[list].map((id) => {
          const game = ARCADE_GAMES.find((g) => g.id === id)!;
          const stats = roundStats(id, rounds);
          return (
            <button key={id} type="button" onClick={() => choose(id)}>
              <img src={gameFoodArtwork[game.art]} alt="" width="48" height="48" />
              <span>
                <strong>{game.name}</strong>
                <small>
                  {game.players} · {stats.rounds ? stats.rounds + " finished" : "New to you"}
                </small>
                <span>{game.description}</span>
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
