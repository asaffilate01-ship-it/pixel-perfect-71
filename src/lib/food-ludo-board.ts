// Clockwise path from the burger kitchen. Opposite seats start 26 cells apart.
const quadrant = [
  [6, 1],
  [6, 2],
  [6, 3],
  [6, 4],
  [6, 5],
  [5, 6],
  [4, 6],
  [3, 6],
  [2, 6],
  [1, 6],
  [0, 6],
  [0, 7],
  [0, 8],
];
export const track: number[][] = [];
let segment = quadrant;
for (let side = 0; side < 4; side++) {
  track.push(...segment);
  segment = segment.map(([r, c]) => [c!, 14 - r!]);
}
export const safeTiles = new Set([0, 8, 13, 21, 26, 34, 39, 47]);
export function pieceCell(seat: number, piece: number, pos: number, capacity: number): number[] {
  const corner = seat * (capacity === 2 ? 2 : 1);
  if (pos >= 0 && pos <= 50) return track[(pos + corner * 13) % 52]!;
  let row = pos < 0 ? 2 + 2 * Math.floor(piece / 2) : 7;
  let col = pos < 0 ? 2 + 2 * (piece % 2) : pos - 50;
  for (let i = 0; i < corner; i++) [row, col] = [col, 14 - row];
  return [row, col];
}
