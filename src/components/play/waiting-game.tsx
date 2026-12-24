import { pairScore, newMatch, finishPairGame } from "@/lib/arcade-circuit";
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
  const [duel, setDuel] = useState<ReturnType<typeof pairScore> | null>(null);
  const [match, setMatch] = useState(newMatch);
  function start(two: boolean) {
    setMatch(newMatch());
    setDuel(two ? { turn: 0, points: [0, 0] } : null);
    setRound(newRound());
  }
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
      {duel && round && (
        <div role="status" className="md-duel">
          <strong>
            {won
              ? duel.points[0] === duel.points[1]
                ? "Draw!"
                : "Player " + (duel.points[0]! > duel.points[1]! ? 1 : 2) + " wins!"
              : "Player " + (duel.turn + 1) + " to play"}
          </strong>
          <span>
            {duel.points[0]} – {duel.points[1]}
          </span>
        </div>
      )}
      {duel && round && (
        <div className="md-match">
          <strong>
            {match.champion !== null
              ? "Player " + (match.champion + 1) + " takes the series!"
              : "First to two wins"}
          </strong>
          <span>
            Games · {match.wins[0]} – {match.wins[1]}
          </span>
          <progress aria-label="Pairs found" max={4} value={round.matched.length / 2} />
        </div>
      )}
      {duel && !won && round && <p>Match a pair to go again. Miss and pass the screen.</p>}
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
                  onClick={() => {
                    const next = flip(round, i);
                    if (duel && next.moves !== round.moves) {
                      const score = pairScore(
                        duel.points,
                        (next.matched.length - round.matched.length) / 2,
                        duel.turn,
                      );
                      setDuel(score);
                      if (next.matched.length === 8) setMatch(finishPairGame(match, score.points));
                    }
                    setRound(next);
                  }}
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
        <button
          type="button"
          onClick={() => {
            if (round && !won) {
              setRound(null);
              return;
            }
            if (round && duel && match.champion === null) {
              setDuel({ points: [0, 0], turn: match.rounds % 2 });
              setRound(newRound());
              return;
            }
            start(!!round && !!duel);
          }}
        >
          {won
            ? duel
              ? match.champion === null
                ? "Next game"
                : "New series"
              : "Play again"
            : round
              ? "End game"
              : "Play Food Pairs"}
        </button>
        {(!round || won) && (
          <button type="button" onClick={() => start(!round || !duel)}>
            {round && duel ? "Play solo" : "Two players"}
          </button>
        )}
        <a href="/play" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
          All games ↗
        </a>
      </div>
    </section>
  );
}
