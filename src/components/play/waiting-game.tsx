import { gameFoodArtwork } from "@/lib/game-food-artwork";
import { useEffect, useState } from "react";
import { dealPairs, flip, type Round } from "@/lib/counter-service";
import "./waiting.css";

const icons: Record<string, string> = {
  Burger: gameFoodArtwork.burger,
  Fries: gameFoodArtwork.fries,
  Shake: gameFoodArtwork.drink,
  Wrap: gameFoodArtwork["french-taco"],
};
function newRound(): Round {
  return { cards: dealPairs(), open: [], matched: [], moves: 0 };
}
export function WaitingGame() {
  const [round, setRound] = useState<Round | null>(null);
  const [hidden, dismiss] = useState(false);
  useEffect(() => {
    if (round?.open.length !== 2) return;
    const timer = setTimeout(
      () => setRound((current) => (current === round ? { ...round, open: [] } : current)),
      1100,
    );
    return () => clearTimeout(timer);
  }, [round]);
  if (hidden) return null;
  const won = round?.matched.length === 8;
  return (
    <section className="md-wait" aria-label="Play while you wait">
      <div>
        <small>MEALDECK PLAY</small>
        <button type="button" onClick={() => dismiss(true)}>
          Dismiss
        </button>
      </div>
      <h2>Thanks for your order!</h2>
      <p>While you wait, play a game. Your order updates stay here.</p>
      {round && (
        <>
          <p role="status">
            {won
              ? "All four pairs in " + round.moves + " turns!"
              : "Find the matching dishes · " +
                round.matched.length / 2 +
                "/4 pairs · " +
                round.moves +
                " turns"}
          </p>
          <div className="md-wait-grid">
            {round.cards.map((dish, i) => {
              const matched = round.matched.includes(i);
              const up = matched || round.open.includes(i);
              return (
                <button
                  type="button"
                  key={i}
                  data-up={up}
                  disabled={matched}
                  aria-label={
                    "Card " + (i + 1) + (up ? " · " + dish : "") + (matched ? " matched" : "")
                  }
                  onClick={() => setRound((r) => r && flip(r, i))}
                >
                  {up ? (
                    <>
                      <img src={icons[dish]} alt="" width="36" height="36" />
                      {dish}
                    </>
                  ) : (
                    "?"
                  )}
                </button>
              );
            })}
          </div>
        </>
      )}
      <div className="md-wait-links">
        <button type="button" onClick={() => setRound(round && !won ? null : newRound())}>
          {won ? "Play again" : round ? "End game" : "Play Food Pairs"}
        </button>
        <a href="/play" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
          All games ↗
        </a>
      </div>
    </section>
  );
}
