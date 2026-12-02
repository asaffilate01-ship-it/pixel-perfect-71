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
export function pieceCell(seat: number, piece: number, pos: number): number[] {
  if (pos < 0)
    return [
      seat === 0 ? 2 + 2 * Math.floor(piece / 2) : 10 + 2 * Math.floor(piece / 2),
      seat === 0 ? 2 + 2 * (piece % 2) : 10 + 2 * (piece % 2),
    ];
  if (pos > 50) return [7, seat === 0 ? pos - 50 : 64 - pos];
  return track[(pos + 26 * seat) % 52]!;
}
export function canMove(pos: number, die: number) {
  return die > 0 && (pos === -1 ? die === 6 : pos + die <= 56);
}
