import { useEffect, useState } from "react";
import {
  mealDeckLutonSpecialOpeningsNote,
  mealDeckLutonTodayAt,
  type MealDeckLutonToday,
} from "@/lib/mealdeck-launch-schedule";
import {
  lutonTradingStatus,
  parseLutonTradingAnswer,
  type LutonTradingAnswer,
  type LutonTradingStatus,
} from "@/lib/mealdeck-luton-trading";

/** An answer older than this is treated as unknown rather than repeated. */
export const LUTON_TRADING_MAX_AGE_MS = 3 * 60_000;

type Reading = { answer: LutonTradingAnswer; receivedAt: number };

// Several labels on one page share a single read.
let inFlight: Promise<unknown> | null = null;
function readAvailability(): Promise<unknown> {
  inFlight ??= fetch("/api/checkout", { cache: "no-store", credentials: "omit" })
    .then(async (response) => (response.ok ? ((await response.json()) as unknown) : null))
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/**
 * Today's regular hours plus the server's own word on new orders. Read-only:
 * one public GET a minute while the screen is visible. It never reads or
 * changes order boards, and a failed read leaves the status unknown.
 */
export function useLutonTrading(): {
  today: MealDeckLutonToday | null;
  status: LutonTradingStatus;
  /** The first read has not finished: show the hours without any state. */
  pending: boolean;
} | null {
  const [reading, setReading] = useState<Reading | null>(null);
  const [now, setNow] = useState<number | null>(null);
  const [pending, setPending] = useState(true);
  useEffect(() => {
    let stopped = false;
    let busy = false;
    const refresh = () => {
      setNow(Date.now());
      if (busy || document.visibilityState === "hidden") return;
      busy = true;
      readAvailability()
        .then((value) => {
          if (stopped) return;
          const answer = parseLutonTradingAnswer(value);
          setReading(answer ? { answer, receivedAt: Date.now() } : null);
          setNow(Date.now());
        })
        .catch(() => {
          if (!stopped) setReading(null);
        })
        .finally(() => {
          busy = false;
          if (!stopped) setPending(false);
        });
    };
    refresh();
    const poll = window.setInterval(refresh, 60_000);
    const tick = window.setInterval(() => setNow(Date.now()), 20_000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    window.addEventListener("pageshow", refresh);
    return () => {
      stopped = true;
      window.clearInterval(poll);
      window.clearInterval(tick);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
      window.removeEventListener("pageshow", refresh);
    };
  }, []);
  if (now === null) return null;
  const fresh = reading && now - reading.receivedAt <= LUTON_TRADING_MAX_AGE_MS ? reading : null;
  // The server's clock decides the day and the hour once it has answered.
  const clock = fresh ? fresh.answer.serverNow + (now - fresh.receivedAt) : now;
  const today = mealDeckLutonTodayAt(clock);
  return { today, status: lutonTradingStatus(today, fresh?.answer ?? null), pending: pending && !fresh };
}

export function LutonTodayBadge({
  today,
  status,
  variant,
  pending = false,
}: {
  today: MealDeckLutonToday | null;
  status: LutonTradingStatus;
  variant: "hero" | "footer" | "staff";
  pending?: boolean;
}) {
  if (!today) return null;
  // A closed day needs no live answer: the label already says Closed.
  const closed = today.phase === "closed";
  const body = (
    <>
      <i className={`md-today-dot is-${closed ? "stopped" : pending ? "unknown" : status.tone}`} aria-hidden="true" />
      <span>
        Today: <b>{today.label}</b>
        {!pending && !closed && <> · <span className="md-today-state">{status.text}</span></>}
      </span>
    </>
  );
  if (variant === "staff")
    return (
      <div className="md-ops-card md-today md-today-staff px-3 py-2 text-sm" role="status" aria-label="Luton hours today">
        <p className="md-today-line font-bold">{body}</p>
        {today.special && (
          <p className="md-ops-muted mt-1 text-xs">Special Monday opening. Regular Mondays are closed.</p>
        )}
        {(closed || !pending) && status.staffNote && <p className="md-ops-muted mt-1 text-xs">{status.staffNote}</p>}
      </div>
    );
  return variant === "hero" ? (
    <span className="md-today md-today-line" role="status">{body}</span>
  ) : (
    <p className="md-today md-today-line" role="status">{body}</p>
  );
}

/** Renders nothing on the server or before the first clock read, so no stale day is ever shown. */
export function LutonTodayHours({ variant }: { variant: "hero" | "footer" | "staff" }) {
  const trading = useLutonTrading();
  if (!trading) return null;
  return <LutonTodayBadge today={trading.today} status={trading.status} variant={variant} pending={trading.pending} />;
}

/**
 * The dated special Monday openings still ahead. Read from the device clock
 * after the page loads, so a stored or cached page never shows a past date,
 * and nothing is shown once the last one has ended.
 */
export function LutonSpecialOpenings({ as: Tag, className }: { as: "p" | "span"; className?: string }) {
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    const read = () => {
      const now = Date.now();
      const christmas = now >= Date.parse("2026-12-23T00:00:00Z") && now < Date.parse("2026-12-26T00:00:00Z");
      setNote([
        christmas ? "Closed Christmas Day, Friday 25 December. Reopening Saturday 26 December at 4pm." : null,
        mealDeckLutonSpecialOpeningsNote(now),
      ].filter(Boolean).join(" "));
    };
    read();
    const timer = window.setInterval(read, 60_000);
    return () => window.clearInterval(timer);
  }, []);
  if (!note) return null;
  return <Tag className={className ? `md-special-openings ${className}` : "md-special-openings"}>{note}</Tag>;
}
