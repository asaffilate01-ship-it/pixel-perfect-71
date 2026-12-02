import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { FEAST_SAVE_KEY, parseFeastSave, SHUFFLE_SAVE_KEY, parseShuffleSave } from "@/lib/arcade-games";
import { parseSnackTrailSave, SNACK_TRAIL_SAVE_KEY } from "@/lib/snack-trail";
import { parseStacksSave, STACKS_SAVE_KEY } from "@/lib/mealdeck-collection-games";
import { ARCADE_GAMES, type ArcadeGameId } from "@/lib/mealdeck-arcade-library";
import { gameFoodArtwork } from "@/lib/game-food-artwork";

const saveKeys = [FEAST_SAVE_KEY, SHUFFLE_SAVE_KEY, SNACK_TRAIL_SAVE_KEY, STACKS_SAVE_KEY];

function readSlots(): Map<ArcadeGameId, string> {
  const slots = new Map<ArcadeGameId, string>();
  const feast = parseFeastSave(localStorage.getItem(FEAST_SAVE_KEY));
  const shuffle = parseShuffleSave(localStorage.getItem(SHUFFLE_SAVE_KEY));
  const trail = parseSnackTrailSave(localStorage.getItem(SNACK_TRAIL_SAVE_KEY));
  const stacks = parseStacksSave(localStorage.getItem(STACKS_SAVE_KEY));
  if (feast) slots.set("feast-2048", `${feast.state.score} points · ${feast.state.moves} moves`);
  if (shuffle) slots.set("kitchen-shuffle", `${shuffle.size} × ${shuffle.size} · ${shuffle.moves} moves`);
  if (trail) slots.set("snack-trail", `${trail.round.score} points · ${trail.round.steps} steps`);
  if (stacks) slots.set("solitaire", `${16 - stacks.cards.length} of 16 cards placed`);
  return slots;
}

export function SavedGameShelf() {
  const [slots, setSlots] = useState(() => new Map<ArcadeGameId, string>());
  useEffect(() => {
    const refresh = () => {
      try { setSlots(readSlots()); } catch { setSlots(new Map()); }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || saveKeys.includes(event.key)) refresh();
    };
    refresh();
    window.addEventListener("storage", onStorage);
    window.addEventListener("pageshow", refresh);
    window.addEventListener("mealdeck:arcade-save-change", refresh);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("pageshow", refresh);
      window.removeEventListener("mealdeck:arcade-save-change", refresh);
    };
  }, []);
  if (!slots.size) return null;
  return (
    <section className="md-play-recommendations" aria-label="Saved games">
      <div className="md-play-recommendations-heading">
        <div><h2>Your saved games</h2><p>Open a game and load your saved round on this device.</p></div>
      </div>
      <div className="md-play-recommendations-grid">
        {ARCADE_GAMES.filter(game => slots.has(game.id)).map(game => (
          <Link key={game.id} to="/play/$gameId" params={{ gameId: game.id }} search={{}}
            className="md-play-recommendation">
            <img src={gameFoodArtwork[game.art]} width={64} height={64} alt="" />
            <span><strong>{game.name}</strong><small>{slots.get(game.id)}</small></span>
            <ArrowRight size={18} aria-hidden="true" />
          </Link>
        ))}
      </div>
    </section>
  );
}
