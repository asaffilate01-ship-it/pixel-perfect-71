type RecordItem = { game: string; completedAt: number; result: string; score?: number };
export function circuit<T extends string>(
  games: readonly T[],
  day: string,
  rounds: readonly RecordItem[],
) {
  const midnight = Date.parse(day + "T00:00:00Z");
  if (!games.length || !Number.isFinite(midnight)) return [];
  const start = Math.floor(midnight / 86400000);
  return [0, 8, 16]
    .map((offset) => games[(start + offset) % games.length]!)
    .filter((game, i, all) => all.indexOf(game) === i)
    .map((game) => ({
      game,
      done: rounds.some(
        (r) => r.game === game && r.completedAt >= midnight && r.completedAt < midnight + 86400000,
      ),
    }));
}
export function roundStats(game: string, rounds: readonly RecordItem[]) {
  const past = rounds.filter((r) => r.game === game);
  const scores = past.flatMap((r) =>
    typeof r.score === "number" && Number.isFinite(r.score) ? [r.score] : [],
  );
  return {
    rounds: past.length,
    wins: past.filter((r) => r.result === "win").length,
    best: scores.length ? Math.max(...scores) : null,
  };
}

export function pairScore(players: number[], matches: number, turn: number) {
  const next = players.slice();
  next[turn] = (next[turn] ?? 0) + matches;
  return { points: next, turn: matches ? turn : 1 - turn };
}

export type Match = { wins: [number, number]; rounds: number; champion: 0 | 1 | null };
export function newMatch(): Match {
  return { wins: [0, 0], rounds: 0, champion: null };
}
export function finishPairGame(match: Match, points: readonly number[]): Match {
  if (
    match.champion !== null ||
    points.length !== 2 ||
    points.some((x) => !Number.isInteger(x) || x < 0) ||
    points[0]! + points[1]! !== 4
  )
    return match;
  const wins: [number, number] = [...match.wins];
  const winner = points[0]! > points[1]! ? 0 : 1;
  if (points[0] !== points[1]) wins[winner]++;
  return { wins, rounds: match.rounds + 1, champion: wins[winner] >= 2 ? winner : null };
}
