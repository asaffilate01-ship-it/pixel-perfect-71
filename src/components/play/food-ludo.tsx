import { useEffect, useRef, useState } from "react";
import { ludoAction, type LudoSnapshot } from "@/lib/food-ludo.functions";
import { canMove, pieceCell, safeTiles, track } from "@/lib/food-ludo-board";
import { useArcadeProgress } from "./arcade-progress";
import "./food-table.css";

const teams = ["Burger", "Pizza"];
const icons = ["🍔", "🍕"];
const roomPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function boardCell(r: number, c: number) {
  return r * 15 + c;
}
const path = new Map(track.map(([r, c], index) => [boardCell(r!, c!), index]));
function Table({ board }: { board: LudoSnapshot }) {
  const cells = new Map<number, string[]>();
  board.pieces.forEach((pos, i) => {
    const seat = Math.floor(i / 4),
      [r, c] = pieceCell(seat, i % 4, pos),
      key = boardCell(r!, c!);
    cells.set(key, [...(cells.get(key) ?? []), icons[seat] + String((i % 4) + 1)]);
  });
  return (
    <div
      className="food-ludo-board"
      role="img"
      aria-label="Food Ludo board. Piece positions are listed beside the board."
    >
      {Array.from({ length: 225 }, (_, i) => {
        const r = Math.floor(i / 15),
          c = i % 15,
          tile = path.get(i),
          tokens = cells.get(i);
        const style =
          tile !== undefined
            ? "track"
            : r === 7 && c === 7
              ? "centre"
              : (r < 6 && c < 6) || (r === 7 && c < 7)
                ? "burger"
                : (r > 8 && c > 8) || (r === 7 && c > 7)
                  ? "pizza"
                  : "neutral";
        return (
          <span key={i} className={style} title={tokens?.join(", ")}>
            {tokens ? (
              <b>
                {tokens[0]}
                {tokens.length > 1 && <sup>×{tokens.length}</sup>}
              </b>
            ) : tile !== undefined && safeTiles.has(tile) ? (
              "★"
            ) : style === "centre" ? (
              "◆"
            ) : (
              ""
            )}
          </span>
        );
      })}
    </div>
  );
}
function position(pos: number) {
  return pos < 0
    ? "Kitchen"
    : pos === 56
      ? "Served"
      : pos > 50
        ? "Home " + (pos - 50)
        : "Track " + (pos + 1);
}
type Session = { room: string; key: string };
function readRoom(room: string): Session {
  const name = "mealdeck-food-ludo:" + room;
  const saved = sessionStorage.getItem(name);
  if (saved && roomPattern.test(saved)) return { room, key: saved };
  const key = crypto.randomUUID();
  sessionStorage.setItem(name, key);
  return { room, key };
}
export function FoodLudo() {
  const [session, setSession] = useState<Session | null>(null),
    [board, setBoard] = useState<LudoSnapshot | null>(null);
  const [invite, setInvite] = useState(""),
    [error, setError] = useState(""),
    [pending, setPending] = useState(false);
  const [copied, setCopied] = useState(false);
  const lock = useRef(false),
    active = useRef<Session | null>(null);
  const { recordCompletion } = useArcadeProgress();
  function accept(next: LudoSnapshot) {
    setBoard((old) => (old && old.revision > next.revision ? old : next));
  }
  async function enter(room: string, action: "create" | "join") {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setError("");
    try {
      const identity = readRoom(room);
      const result = await ludoAction({ data: { ...identity, action } });
      if (!result.board) throw new Error(result.error);
      active.current = identity;
      setSession(identity);
      setBoard(result.board);
      history.replaceState(history.state, "", "#room=" + room);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not open the room.");
    } finally {
      lock.current = false;
      setPending(false);
    }
  }
  useEffect(() => {
    const room = location.hash.slice(6);
    if (location.hash.startsWith("#room=") && roomPattern.test(room)) void enter(room, "join");
    return () => {
      active.current = null;
    };
  }, []);
  useEffect(() => {
    if (!session || board?.winner != null) return;
    let stopped = false,
      reading = false;
    async function refresh() {
      if (stopped || reading || document.hidden || lock.current) return;
      reading = true;
      try {
        const res = await ludoAction({ data: { ...session!, action: "read" } });
        if (stopped) return;
        if (res.board) {
          accept(res.board);
          setError("");
        } else setError(res.error);
      } catch {
        if (!stopped) setError("Connection interrupted. Reconnecting…");
      } finally {
        reading = false;
      }
    }
    const timer = window.setInterval(refresh, 3000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [session, board?.winner]);
  useEffect(() => {
    if (session && board && board.winner !== null)
      recordCompletion({
        id: "ludo-" + session.room,
        game: "food-ludo",
        result: board.seat === board.winner ? "win" : "loss",
      });
  }, [session, board?.winner, recordCompletion]);
  async function play(action: "roll" | "move", piece?: number) {
    if (!board || !session || lock.current) return;
    lock.current = true;
    setPending(true);
    setError("");
    try {
      const res = await ludoAction({
        data: { ...session, action, piece, revision: board.revision },
      });
      if (active.current !== session) return;
      if (res.board) accept(res.board);
      else setError(res.error);
    } catch {
      setError("Connection interrupted. The board will refresh.");
    } finally {
      lock.current = false;
      setPending(false);
    }
  }
  function join() {
    const room = invite.trim().split("#room=").pop() ?? "";
    if (roomPattern.test(room)) void enter(room, "join");
    else setError("Paste the room link or full room ID.");
  }
  const url = session ? location.origin + "/play/food-ludo#room=" + session.room : "";
  const mine = board?.ready && board.turn === board.seat && board.winner === null;
  return (
    <section className="food-table" aria-label="Food Ludo table">
      {!board ? (
        <>
          <h2>Meet at the Ludo table</h2>
          <p>Create a table and send the invite to someone on another phone.</p>
          <button disabled={pending} onClick={() => enter(crypto.randomUUID(), "create")}>
            Create online room
          </button>
          <label>
            Room link or ID
            <input
              value={invite}
              onChange={(e) => setInvite(e.target.value)}
              placeholder="Paste your invite"
            />
          </label>
          <button disabled={pending || !invite.trim()} onClick={join}>
            Join room
          </button>
        </>
      ) : (
        <div className="food-ludo-layout">
          <Table board={board} />
          <div>
            <h2>
              {icons[board.seat]} Your kitchen · {teams[board.seat]}
            </h2>
            <div aria-live="polite">
              <strong>
                {board.winner !== null
                  ? teams[board.winner] + " wins!"
                  : !board.ready
                    ? "Waiting for player two"
                    : mine
                      ? "Your turn"
                      : teams[board.turn] + "’s turn"}
              </strong>
              <p>{board.notice}</p>
            </div>
            {!board.ready && (
              <>
                <label>
                  Send this link to player two
                  <input readOnly value={url} onFocus={(e) => e.target.select()} />
                </label>
                <button
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(url);
                      setCopied(true);
                    } catch {
                      setError("Select the room link and copy it.");
                    }
                  }}
                >
                  {copied ? "Link copied" : "Copy room invite"}
                </button>
              </>
            )}
            {board.ready && board.winner === null && (
              <button disabled={!mine || pending || !!board.die} onClick={() => play("roll")}>
                {board.die ? "Rolled " + board.die : "Roll dice"}
              </button>
            )}
            {board.die > 0 && mine && <p>Choose a piece to move {board.die}.</p>}
            <div className="food-piece-list">
              {board.pieces.slice(board.seat * 4, board.seat * 4 + 4).map((pos, i) => (
                <button
                  key={i}
                  disabled={!mine || pending || !canMove(pos, board.die)}
                  onClick={() => play("move", i)}
                >
                  #{i + 1} · {position(pos)}
                </button>
              ))}
            </div>
            <small>
              {teams[1 - board.seat]} ·{" "}
              {board.pieces
                .slice((1 - board.seat) * 4, (1 - board.seat) * 4 + 4)
                .map(position)
                .join(" / ")}
            </small>
            <button
              className="secondary"
              disabled={pending}
              onClick={() => {
                active.current = null;
                history.replaceState(history.state, "", location.pathname);
                setSession(null);
                setBoard(null);
                setCopied(false);
                setError("");
              }}
            >
              Leave table
            </button>
          </div>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <details>
        <summary>How to play</summary>
        <p>
          Roll a six to bring a piece out of the kitchen and earn another roll. Move clockwise. Land
          on a rival to send them back, except on starred safe spaces. An exact roll serves a piece.
          Serve all four first to win. Reopen the invite in the same browser tab to resume within 24
          hours.
        </p>
      </details>
    </section>
  );
}
