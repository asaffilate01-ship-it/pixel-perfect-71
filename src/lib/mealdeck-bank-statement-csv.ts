/**
 * Strict CSV intake for a finance-reviewed GBP bank statement.
 *
 * This parser treats every CSV field as untrusted. It does not establish the
 * identity of the bank account, supplier, transaction, or source institution.
 * Accepted rows are candidates for a separately authenticated server import;
 * they are never payment confirmations or ledger postings.
 */
export type StatementDirection = "debit" | "credit";

export type ParsedStatementRow = {
  rowNumber: number;
  transactionId: string;
  bookedOn: string;
  amountPence: number;
  currency: "GBP";
  direction: StatementDirection;
  payee: string;
  reference: string;
  reversed: boolean;
  supplierId: null;
};

export type StatementRowRejection = {
  rowNumber: number;
  reason: string;
};

export type StatementCsvResult = {
  accepted: ParsedStatementRow[];
  rejected: StatementRowRejection[];
  duplicateTransactionIds: string[];
  requiresFinanceReview: true;
  sourceIdentityVerified: false;
};

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 10_000;
const MAX_FIELD_LENGTH = 500;
const HEADERS = [
  "transaction_id",
  "booked_on",
  "amount",
  "currency",
  "direction",
  "payee",
  "reference",
  "reversed",
] as const;

function parseCsvLine(line: string): string[] | null {
  const cells: string[] = [];
  let value = "";
  let quoted = false;
  let closedQuote = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line.charAt(index);
    if (quoted) {
      if (char === '"') {
        if (line[index + 1] === '"') {
          value += '"';
          index += 1;
        } else {
          quoted = false;
          closedQuote = true;
        }
      } else {
        value += char;
      }
    } else if (char === ",") {
      cells.push(value);
      value = "";
      closedQuote = false;
    } else if (closedQuote) {
      return null;
    } else if (char === '"' && value.length === 0) {
      quoted = true;
    } else if (char === '"') {
      return null;
    } else {
      value += char;
    }
  }

  if (quoted) return null;
  cells.push(value);
  return cells;
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day;
}

function parsePence(value: string): number | null {
  if (!/^(?:0|[1-9]\d{0,8})(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const pence = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(pence) && pence > 0 ? pence : null;
}

/**
 * Parse the explicitly documented MealDeck statement CSV format.
 * Duplicate transaction IDs are rejected as a group to avoid choosing a row.
 */
export function parseUntrustedBankStatementCsv(input: string): StatementCsvResult {
  const empty = (): StatementCsvResult => ({
    accepted: [],
    rejected: [],
    duplicateTransactionIds: [],
    requiresFinanceReview: true,
    sourceIdentityVerified: false,
  });

  if (typeof input !== "string" || input.length === 0 || input.length > MAX_BYTES ||
      new TextEncoder().encode(input).byteLength > MAX_BYTES) {
    const result = empty();
    result.rejected.push({ rowNumber: 0, reason: "file_empty_or_exceeds_5mb" });
    return result;
  }

  const lines = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  const header = lines.length ? parseCsvLine(lines[0] ?? "") : null;
  if (!header || header.length !== HEADERS.length ||
      header.some((cell, index) => cell.trim().toLowerCase() !== HEADERS[index])) {
    const result = empty();
    result.rejected.push({ rowNumber: 1, reason: "unsupported_header" });
    return result;
  }

  if (lines.length - 1 > MAX_ROWS) {
    const result = empty();
    result.rejected.push({ rowNumber: 0, reason: "row_limit_exceeded" });
    return result;
  }

  const result = empty();
  const parsed: ParsedStatementRow[] = [];
  const ids = new Map<string, number[]>();

  for (let index = 1; index < lines.length; index += 1) {
    const rowNumber = index + 1;
    const cells = parseCsvLine(lines[index] ?? "");
    if (!cells || cells.length !== HEADERS.length) {
      result.rejected.push({ rowNumber, reason: "malformed_csv_row" });
      continue;
    }

    const [transactionId = "", bookedOn = "", amount = "", currency = "", direction = "", payee = "", reference = "", reversedText = ""] =
      cells.map((cell) => cell.trim());

    if (!/^[A-Za-z0-9._:-]{1,160}$/.test(transactionId)) {
      result.rejected.push({ rowNumber, reason: "invalid_transaction_id" });
      continue;
    }
    // Track identity before validating the rest of the row. A malformed
    // duplicate must not leave another copy importable.
    ids.set(transactionId, [...(ids.get(transactionId) ?? []), rowNumber]);
    if (cells.some((cell) => cell.length > MAX_FIELD_LENGTH)) {
      result.rejected.push({ rowNumber, reason: "field_too_long" });
      continue;
    }
    if (!validDate(bookedOn)) {
      result.rejected.push({ rowNumber, reason: "invalid_booking_date" });
      continue;
    }
    const amountPence = parsePence(amount);
    if (amountPence === null) {
      result.rejected.push({ rowNumber, reason: "invalid_positive_gbp_amount" });
      continue;
    }
    if (currency !== "GBP") {
      result.rejected.push({ rowNumber, reason: "unsupported_currency" });
      continue;
    }
    if (direction !== "debit" && direction !== "credit") {
      result.rejected.push({ rowNumber, reason: "invalid_direction" });
      continue;
    }
    if (reversedText !== "true" && reversedText !== "false") {
      result.rejected.push({ rowNumber, reason: "invalid_reversal_flag" });
      continue;
    }

    const row: ParsedStatementRow = {
      rowNumber,
      transactionId,
      bookedOn,
      amountPence,
      currency: "GBP",
      direction,
      payee,
      reference,
      reversed: reversedText === "true",
      // A CSV payee or reference is never a verified MealDeck supplier ID.
      supplierId: null,
    };
    parsed.push(row);
  }

  // Malformed row structure may hide a duplicate ID; never release a partial file.
  if (result.rejected.some(row => row.reason === "malformed_csv_row")) {
    for (const row of parsed) result.rejected.push({ rowNumber: row.rowNumber, reason: "file_has_malformed_rows" });
    result.rejected.sort((a, b) => a.rowNumber - b.rowNumber);
    return result;
  }

  const duplicates = new Set(
    [...ids.entries()].filter(([, rowNumbers]) => rowNumbers.length > 1).map(([id]) => id),
  );
  result.duplicateTransactionIds = [...duplicates].sort();
  for (const row of parsed) {
    if (duplicates.has(row.transactionId)) {
      result.rejected.push({ rowNumber: row.rowNumber, reason: "duplicate_transaction_id" });
    } else {
      result.accepted.push(row);
    }
  }
  result.rejected.sort((a, b) => a.rowNumber - b.rowNumber);
  return result;
}
