export const roadBands = [
  { miles: 1, fee: 449 },
  { miles: 1.5, fee: 549 },
  { miles: 2, fee: 649 },
  { miles: 2.5, fee: 699 },
  { miles: 3, fee: 749 },
] as const;

// Compare integer millimetres. Rounding displayed miles before pricing can
// move a customer across a boundary, particularly at the service limit.
export function roadBand(metres: number) {
  if (!Number.isSafeInteger(metres) || metres <= 0) return null;
  return roadBands.find(b => metres * 1000 <= b.miles * 1609344) ?? null;
}
