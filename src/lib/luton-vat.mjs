// Gross is the authoritative discounted amount in pence. Never add VAT to it.
export function includedVat(gross) {
  if (!Number.isSafeInteger(gross) || gross < 0) throw new RangeError("Invalid gross pence");
  const vat = Math.round(gross / 6);
  return { gross, net: gross - vat, vat };
}
export function developerTotals(total) {
  const match = typeof total === "string" && /^(\d{1,8})\.(\d{2}) GBP$/.exec(total);
  if (!match) return [];
  const {gross, net, vat} = includedVat(Number(match[1]) * 100 + Number(match[2]));
  const gbp = p => "£" + (p / 100).toFixed(2);
  return ["Net " + gbp(net), "VAT included (20%) " + gbp(vat), "Total " + gbp(gross)];
}
