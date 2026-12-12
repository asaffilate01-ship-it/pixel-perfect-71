import { useEffect, useRef, useState } from "react";
import { ludoAction, type LudoSnapshot } from "@/lib/food-ludo.functions";
import { pieceCell, safeTiles, track } from "@/lib/food-ludo-board";
import { useArcadeProgress } from "./arcade-progress";
import { ludoRules } from "@/lib/food-ludo-rules";
import tableCss from "./food-table.css?url";

const teams = ["Burger", "Pizza", "Fries", "Taco"];
const teamColours = ["Red", "Green", "Yellow", "Blue"];
const pieceNames = [
  ["Burger", "Bun", "Patty", "Lettuce"],
  ["Pizza", "Cheese", "Chicken", "Dip"],
  ["Fries", "Drink", "Cake", "Curry"],
  ["Wrap", "Salsa", "Paratha", "Tacos"],
];
function pieceLabel(seat: number, piece: number) {
  return `#${piece + 1} ${pieceNames[seat]?.[piece]}`;
}
const icons = ["🍔", "🍕", "🍟", "🌮"];
const roomPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function boardCell(r: number, c: number) {
  return r * 15 + c;
}
const path = new Map(track.map(([r, c], index) => [boardCell(r!, c!), index]));
type TableState = Pick<LudoSnapshot, "pieces" | "capacity" | "settings"> &
  Partial<Pick<LudoSnapshot, "turn" | "seat" | "options">>;
type LudoMove = LudoSnapshot["options"][number];
function Table({ board, preview }: { board: TableState; preview?: LudoMove | undefined }) {
  const landing =
    preview && board.seat !== undefined
      ? pieceCell(board.seat, preview.piece, preview.dest, board.capacity)
      : undefined;
  const movable = new Set(
    board.turn === board.seat ? board.options?.map((option) => option.piece) : [],
  );
  const cells = new Map<number, number[]>();
  board.pieces.forEach((pos, i) => {
    const seat = Math.floor(i / 4),
      [r, c] = pieceCell(seat, i % 4, pos, board.capacity),
      key = boardCell(r!, c!);
    cells.set(key, [...(cells.get(key) ?? []), i]);
  });
  return (
    <div className="food-ludo-board" role="group" aria-label="Food Ludo board">
      {teams.slice(0, board.capacity).map((team, seat) => (
        <div
          key={team}
          className="ludo-kitchen"
          data-seat={seat}
          data-corner={seat * (board.capacity === 2 ? 2 : 1)}
        >
          <strong>{team} · {teamColours[seat]}</strong>
        </div>
      ))}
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
                  ? board.capacity === 2
                    ? "pizza"
                    : "fries"
                  : board.capacity >= 3 && ((r < 6 && c > 8) || (c === 7 && r < 7))
                    ? "pizza"
                    : board.capacity === 4 && ((r > 8 && c < 6) || (c === 7 && r > 7))
                      ? "taco"
                      : "neutral";
        const kitchen = (r < 6 || r > 8) && (c < 6 || c > 8);
        const playable = tokens?.find(
          (id) => Math.floor(id / 4) === board.seat && movable.has(id % 4),
        );
        const top = playable ?? tokens?.[0];
        return (
          <span
            key={i}
            className={kitchen ? "yard" : style}
            data-movable={playable !== undefined}
            data-landing={landing?.[0] === r && landing?.[1] === c}
            title={tokens
              ?.map((id) => teams[Math.floor(id / 4)] + " · " + pieceLabel(Math.floor(id / 4), id % 4))
              .join(", ")}
          >
            {tokens && top !== undefined ? (
              <>
                <b className="ludo-counter" data-seat={Math.floor(top / 4)} data-piece={top % 4}>
                  <i aria-hidden="true" />
                  <em>{(top % 4) + 1}</em>
                  {tokens.length > 1 && <sup>×{tokens.length}</sup>}
                </b>
                {playable !== undefined && (
                  <button
                    className="ludo-select-counter"
                    type="button"
                    aria-label={
                      "Choose a move for " +
                      teams[Math.floor(playable / 4)] +
                      " " +
                      pieceLabel(Math.floor(playable / 4), playable % 4)
                    }
                    onClick={() => document.getElementById("ludo-move-" + (playable % 4))?.focus()}
                  />
                )}
              </>
            ) : tile !== undefined && board.settings["safe"] === "stars" && safeTiles.has(tile) ? (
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
const lastTableKey = "mealdeck-food-ludo:last-table";
function lastTable(): string | null {
  try {
    const room = localStorage.getItem(lastTableKey);
    return room && roomPattern.test(room) && localStorage.getItem("mealdeck-food-ludo:" + room)
      ? room
      : null;
  } catch {
    return null;
  }
}
function forgetTable(room: string) {
  try {
    if (localStorage.getItem(lastTableKey) === room) localStorage.removeItem(lastTableKey);
  } catch {
    /* The shortcut is optional. */
  }
}
function readRoom(room: string, existingOnly = false): Session {
  const name = "mealdeck-food-ludo:" + room;
  // The invite contains only the table ID. This browser keeps its own seat credential.
  const saved = localStorage.getItem(name) ?? sessionStorage.getItem(name);
  if (saved && roomPattern.test(saved)) {
    localStorage.setItem(name, saved);
    return { room, key: saved };
  }
  if (existingOnly) throw new Error("This browser no longer has a saved seat for this table.");
  const key = crypto.randomUUID();
  localStorage.setItem(name, key);
  return { room, key };
}
export function FoodLudo() {
  const [session, setSession] = useState<Session | null>(null),
    [board, setBoard] = useState<LudoSnapshot | null>(null);
  const [selection, setSelection] = useState<{
    room: string;
    revision: number;
    piece: number;
    choice: number;
  } | null>(null);
  const previewPanel = useRef<HTMLDivElement>(null);
  const previewSource = useRef<HTMLButtonElement>(null);
  const [recent, setRecent] = useState<string | null>(null);
  const [invite, setInvite] = useState(""),
    [error, setError] = useState(""),
    [pending, setPending] = useState(false);
  const [size, setSize] = useState<2 | 3 | 4>(4);
  const [syncState, setSyncState] = useState<"ready" | "offline" | "checking">("ready");
  const [syncError, setSyncError] = useState("");
  const roomVersion = useRef(0);
  const refreshRoom = useRef<(() => void) | null>(null);
  const [rolling, setRolling] = useState(false);
  const [canShare, setCanShare] = useState(false);
  useEffect(() => setCanShare(typeof navigator.share === "function"), []);
  const [copied, setCopied] = useState(false);
  const createId = useRef<string | null>(null);
  const lock = useRef(false),
    active = useRef<Session | null>(null);
  const { recordCompletion } = useArcadeProgress();
  function accept(next: LudoSnapshot) {
    setBoard((old) => (old && old.revision > next.revision ? old : next));
  }
  async function enter(room: string, action: "create" | "join" | "read") {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setError("");
    try {
      const identity = readRoom(room, action === "read");
      const result = await ludoAction({ data: { ...identity, action, size } });
      if (!result.board) {
        if (
          action === "read" &&
          (result.error === "Room expired or unavailable." ||
            result.error === "This room has no available seat.")
        ) {
          forgetTable(room);
          setRecent(lastTable());
        }
        throw new Error(result.error);
      }
      if (result.board.winner === null) {
        try {
          localStorage.setItem(lastTableKey, room);
        } catch {
          /* Joining still succeeds without a shortcut. */
        }
        setRecent(lastTable());
      }
      active.current = identity;
      setSyncState("ready");
      setSyncError("");
      setSession(identity);
      setBoard(result.board);
      history.replaceState(history.state, "", "#room=" + room);
    } catch (e) {
      setError(
        e instanceof Error && e.name === "SecurityError"
          ? "Enable browser storage to keep your seat in this room."
          : e instanceof Error
            ? e.message
            : "Could not open the room.",
      );
    } finally {
      lock.current = false;
      setPending(false);
    }
  }
  useEffect(() => {
    const sync = () => setRecent(lastTable());
    sync();
    window.addEventListener("storage", sync);
    const room = location.hash.slice(6);
    if (location.hash.startsWith("#room=") && roomPattern.test(room)) void enter(room, "join");
    return () => {
      window.removeEventListener("storage", sync);
      active.current = null;
    };
  }, []);
  useEffect(() => {
    if (!session || board?.winner != null) return;
    let stopped = false;
    let request: AbortController | null = null;
    function pause() {
      roomVersion.current++;
      request?.abort();
      request = null;
      setSyncState(navigator.onLine ? "checking" : "offline");
    }
    async function refresh() {
      if (stopped || request || document.hidden || !navigator.onLine || lock.current) return;
      const version = roomVersion.current;
      const controller = new AbortController();
      request = controller;
      const timeout = window.setTimeout(() => controller.abort(), 12_000);
      try {
        const res = await ludoAction({ data: { ...session!, action: "read" }, signal: controller.signal });
        if (stopped || version !== roomVersion.current) return;
        if (res.board) {
          accept(res.board);
          setSyncError("");
          setSyncState("ready");
        } else {
          setSyncState("checking");
          setSyncError(res.error);
        }
      } catch {
        if (!stopped && version === roomVersion.current) setSyncState("checking");
      } finally {
        window.clearTimeout(timeout);
        if (request === controller) request = null;
      }
    }
    refreshRoom.current = () => void refresh();
    function resume() {
      pause();
      void refresh();
    }
    if (document.hidden || !navigator.onLine) pause();
    const timer = window.setInterval(refresh, 3000);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    window.addEventListener("offline", pause);
    return () => {
      stopped = true;
      refreshRoom.current = null;
      request?.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", pause);
    };
  }, [session, board?.winner]);
  useEffect(() => {
    if (session && board && board.winner !== null) {
      forgetTable(session.room);
      setRecent(lastTable());
      recordCompletion({
        id: "ludo-" + session.room,
        game: "food-ludo",
        result: board.seat === board.winner ? "win" : "loss",
      });
    }
  }, [session, board?.winner, recordCompletion]);
  async function play(
    action: "roll" | "move" | "configure" | "agree",
    args: { piece?: number; choice?: number; setting?: string; selection?: string } = {},
  ) {
    if (!board || !session || lock.current || !navigator.onLine || syncState !== "ready") return;
    roomVersion.current++;
    setRolling(action === "roll");
    lock.current = true;
    setPending(true);
    setError("");
    try {
      const res = await ludoAction({
        data: { ...session, action, ...args, revision: board.revision },
      });
      if (active.current !== session) return;
      if (res.board) accept(res.board);
      else {
        setError(res.error);
        setSyncState("checking");
      }
    } catch {
      setSyncState(navigator.onLine ? "checking" : "offline");
    } finally {
      setRolling(false);
      lock.current = false;
      setPending(false);
    }
  }
  const turnBlocked = pending || syncState !== "ready";
  function join() {
    const room = invite.trim().split("#room=").pop() ?? "";
    if (roomPattern.test(room)) void enter(room, "join");
    else setError("Paste the room link or full room ID.");
  }
  const url = session ? location.origin + "/play/food-ludo#room=" + session.room : "";
  const mine = board?.ready && board.turn === board.seat && board.winner === null;
  const preview =
    mine && selection?.room === session?.room && selection?.revision === board?.revision
      ? board?.options.find((m) => m.piece === selection?.piece && m.mask === selection?.choice)
      : undefined;
  useEffect(() => {
    if (preview) previewPanel.current?.focus();
  }, [selection]); // Polls can refresh the same move without moving keyboard focus.
  return (
    <section className="food-table" aria-label="Food Ludo table">
      <link rel="stylesheet" href={tableCss} precedence="game" />
      {!board ? (
        <>
          <header className="ludo-welcome">
            <div>
              <h2>Meet at the Ludo table</h2>
              <p>Race four pieces from your kitchen to the serving plate.</p>
            </div>
            <div className="ludo-dice" aria-hidden="true">
              ⚄
            </div>
          </header>
          <div className="ludo-setup">
            <Table
              board={{
                pieces: Array(size * 4).fill(-1),
                capacity: size,
                settings: { safe: "stars" },
              }}
            />
            <div className="ludo-lobby">
              <div>
                {recent && (
                  <div className="ludo-resume">
                    <h3>Your last table</h3>
                    <p>Return to the seat saved on this device.</p>
                    <button disabled={pending} onClick={() => enter(recent, "read")}>
                      Resume my table
                    </button>
                    <button
                      disabled={pending}
                      className="secondary"
                      onClick={() => {
                        forgetTable(recent);
                        setRecent(lastTable());
                      }}
                    >
                      Dismiss
                    </button>
                  </div>
                )}
                <p>
                  Choose your table size and send the same invite to everyone. Each player joins
                  from their own device.
                </p>
                <fieldset>
                  <legend>Players at the table</legend>
                  <div className="ludo-size-options">
                    {([2, 3, 4] as const).map((count) => (
                      <button
                        key={count}
                        disabled={pending}
                        aria-pressed={size === count}
                        onClick={() => setSize(count)}
                      >
                        {count} players
                      </button>
                    ))}
                  </div>
                </fieldset>
                <button
                  disabled={pending}
                  onClick={() => enter((createId.current ??= crypto.randomUUID()), "create")}
                >
                  Create online room
                </button>
              </div>
              <div className="ludo-join">
                <h3>Have an invite?</h3>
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
              </div>
            </div>
          </div>
        </>
      ) : (
        <div className="food-ludo-layout">
          <div className="ludo-tabletop">
            <Table board={board} preview={preview} />
            {preview && (
              <div
                className="ludo-move-preview"
                data-seat={board.seat}
                tabIndex={-1}
                ref={previewPanel}
                aria-label="Move preview"
                role="group"
              >
                <strong>
                  {pieceLabel(board.seat, preview.piece)} → {position(preview.dest)}
                </strong>
                <small>
                  {preview.mask === 3 ? "Both dice" : "Die " + preview.mask} ·{" "}
                  {preview.mask === 3
                    ? board.dice.reduce((total, die) => total + die, 0)
                    : board.dice[preview.mask - 1]}
                </small>
                <div>
                  <button
                    disabled={turnBlocked}
                    onClick={() => play("move", { piece: preview.piece, choice: preview.mask })}
                  >
                    Confirm move
                  </button>
                  <button
                    disabled={pending}
                    className="secondary"
                    onClick={() => {
                      setSelection(null);
                      previewSource.current?.focus();
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
            <ul className="ludo-scoreboard" aria-label="Kitchen scores">
              {teams.slice(0, board.capacity).map((team, i) => (
                <li
                  key={team}
                  data-seat={i}
                  data-active={board.ready && board.turn === i && board.winner === null}
                >
                  <strong>
                    {icons[i]} {team} · {teamColours[i]}
                  </strong>
                  <span>
                    {i >= board.occupied
                      ? "Open seat"
                      : !board.ready
                        ? board.agreed.includes(i)
                          ? "Rules agreed"
                          : "Reviewing rules"
                        : board.pieces.slice(i * 4, i * 4 + 4).filter((pos) => pos === 56).length +
                          " / 4 served"}
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h2>
              {icons[board.seat]} Your kitchen · {teams[board.seat]} · {teamColours[board.seat]}
            </h2>
            <div className="ludo-turn" aria-live="polite">
              <strong>
                {board.winner !== null
                  ? teams[board.winner] + " wins!"
                  : !board.ready
                    ? board.occupied < board.capacity
                      ? board.occupied + " of " + board.capacity + " kitchens joined"
                      : "Agree on the house rules"
                    : mine
                      ? "Your turn"
                      : teams[board.turn] + "’s turn"}
              </strong>
              <p>{board.notice}</p>
              {board.winner === null && syncState !== "ready" && (
                <p>{syncState === "offline"
                  ? "You’re offline. Your seat is saved on this device."
                   : syncError || "Checking the latest turn before you play…"}</p>
              )}
            </div>
            {board.winner === null && syncState === "checking" && (
              <button
                type="button"
                className="secondary"
                disabled={pending}
                onClick={() => refreshRoom.current?.()}
              >
                Check connection again
              </button>
            )}
            {board.occupied < board.capacity && (
              <>
                <label>
                  Room invite link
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
                {canShare && (
                  <button type="button" className="secondary" onClick={async () => {
                    try {
                      await navigator.share({ title: "Join my MealDeck Food Ludo table", url });
                    } catch (error) {
                      if (!(error instanceof Error && error.name === "AbortError"))
                        setError("Use Copy room invite to send this table to another player.");
                    }
                  }}>Share invite</button>
                )}
              </>
            )}
            {board.ready && (
              <div
                className="ludo-dice-pair"
                data-rolling={rolling}
                role="img"
                aria-label={
                  rolling
                    ? "Rolling both dice"
                    : board.dice.length
                      ? "Last roll: " + board.dice.join(" and ")
                      : "Ready for the first roll"
                }
              >
                {[0, 1].map((i) => (
                  <span key={i} data-available={!!(board.remaining & (1 << i))} aria-hidden="true">
                    {Array.from({ length: 9 }, (_, dot) => (
                      <i
                        key={dot}
                        data-pip={[
                          [],
                          [4],
                          [0, 8],
                          [0, 4, 8],
                          [0, 2, 6, 8],
                          [0, 2, 4, 6, 8],
                          [0, 2, 3, 5, 6, 8],
                        ][board.dice[i] ?? 0]?.includes(dot)}
                      />
                    ))}
                  </span>
                ))}
              </div>
            )}
            {board.ready && board.winner === null && (
              <button
                disabled={!mine || turnBlocked || board.remaining !== 0}
                onClick={() => play("roll")}
              >
                {rolling ? "Rolling…" : "Roll both dice"}
              </button>
            )}
            {mine && board.options.length > 0 && (
              <div className="food-piece-list ludo-pieces" data-seat={board.seat}>
                {board.options.map((move, index) => {
                  const amount =
                    move.mask === 3
                      ? board.dice.reduce((a, b) => a + b, 0)
                      : board.dice[move.mask - 1];
                  const die = move.mask === 3 ? "Both dice" : "Die " + move.mask;
                  return (
                    <button
                      id={
                        board.options.findIndex((option) => option.piece === move.piece) === index
                          ? "ludo-move-" + move.piece
                          : undefined
                      }
                      key={move.piece + "-" + move.mask}
                      disabled={turnBlocked}
                      aria-label={
                        "Preview piece " +
                        pieceLabel(board.seat, move.piece) +
                        " to " +
                        position(move.dest) +
                        " using " +
                        die
                      }
                      onClick={(e) => {
                        if (!session) return;
                        previewSource.current = e.currentTarget;
                        setSelection({
                          room: session.room,
                          revision: board.revision,
                          piece: move.piece,
                          choice: move.mask,
                        });
                      }}
                    >
                      {pieceLabel(board.seat, move.piece)} ·{" "}
                      {move.dest === 0 ? "Release" : move.dest === 56 ? "Serve" : "Move " + amount}
                      <small>
                        {die} → {position(move.dest)}
                      </small>
                    </button>
                  );
                })}
              </div>
            )}
            <details
              className="ludo-rules"
              key={board.ready ? "locked" : "lobby"}
              open={!board.ready}
            >
              <summary>{board.ready ? "Agreed house rules" : "House rules"}</summary>
              {!board.ready && (
                <p>Anyone can propose a change. Every player must agree before the first roll.</p>
              )}
              <div className="ludo-rule-grid">
                {ludoRules.map((rule) => (
                  <label key={rule.key}>
                    {rule.name}
                    {board.ready ? (
                      <strong>
                        {rule.options.find(([v]) => v === board.settings[rule.key])?.[1]}
                      </strong>
                    ) : (
                      <select
                        disabled={turnBlocked}
                        value={board.settings[rule.key]}
                        onChange={(e) =>
                          play("configure", { setting: rule.key, selection: e.target.value })
                        }
                      >
                        {rule.options.map(([v, label]) => (
                          <option key={v} value={v}>
                            {label}
                          </option>
                        ))}
                      </select>
                    )}
                  </label>
                ))}
              </div>
              {!board.ready && (
                <>
                  <p aria-live="polite">
                    {board.agreed.length} of {board.capacity} agreed
                    {board.agreed.length
                      ? " · " + board.agreed.map((seat) => teams[seat]).join(", ")
                      : ""}
                  </p>
                  <button
                    disabled={turnBlocked || board.agreed.includes(board.seat)}
                    onClick={() => play("agree")}
                  >
                    {board.agreed.includes(board.seat) ? "You agreed" : "Agree to these rules"}
                  </button>
                </>
              )}
            </details>
            <small>
              Your four pieces ·{" "}
              {board.pieces
                .slice(board.seat * 4, board.seat * 4 + 4)
                .map(position)
                .join(" / ")}
            </small>
            {teams.slice(0, board.capacity).map(
              (name, seat) =>
                seat !== board.seat && (
                  <small key={name}>
                    {icons[seat]} {name} ·{" "}
                    {seat >= board.occupied
                      ? "Open seat"
                      : board.pieces
                          .slice(seat * 4, seat * 4 + 4)
                          .map(position)
                          .join(" / ")}
                  </small>
                ),
            )}
            <button
              className="secondary"
              disabled={pending}
              onClick={() => {
                active.current = null;
                createId.current = null;
                history.replaceState(history.state, "", location.pathname);
                setSelection(null);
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
          Each kitchen has four pieces in one team colour. All four shapes follow the same rules. Agree the release, movement and finishing rules together. In
          split mode, spend each available die on the same piece or different pieces. Releasing a
          piece uses the matching die or pair. In total mode, one move or release spends the roll. A
          single die may also finish a piece exactly in total mode. Unusable dice are skipped. First
          to serve all four pieces wins. Reopen the invite in the same browser within 24 hours to
          reclaim your seat.
        </p>
      </details>
    </section>
  );
}
