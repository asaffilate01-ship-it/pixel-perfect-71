import { describe, expect, test } from "bun:test";
import { parseUntrustedBankStatementCsv } from "../src/lib/mealdeck-bank-statement-csv";

const header = "transaction_id,booked_on,amount,currency,direction,payee,reference,reversed";
const row = (overrides: Partial<Record<string, string>> = {}) => {
  const values = {
    transaction_id: "bank-001",
    booked_on: "2026-11-30",
    amount: "125.40",
    currency: "GBP",
    direction: "debit",
    payee: "Fresh Foods Ltd",
    reference: "INV-1042",
    reversed: "false",
    ...overrides,
  };
  return [
    values.transaction_id, values.booked_on, values.amount, values.currency,
    values.direction, `"${values.payee.replaceAll('"', '""')}"`, `"${values.reference.replaceAll('"', '""')}"`, values.reversed,
  ].join(",");
};

describe("untrusted bank statement CSV intake", () => {
  test("parses GBP rows into integer pence and never trusts supplier identity", () => {
    const result = parseUntrustedBankStatementCsv(`${header}\n${row()}\n`);
    expect(result.accepted).toHaveLength(1);
    expect(result.accepted[0]).toMatchObject({
      transactionId: "bank-001",
      amountPence: 12540,
      currency: "GBP",
      direction: "debit",
      supplierId: null,
    });
    expect(result.sourceIdentityVerified).toBe(false);
    expect(result.requiresFinanceReview).toBe(true);
  });

  test("supports quoted commas and escaped quotes in payee and reference", () => {
    const csv = `${header}\n${row({ payee: 'Fresh, "Local" Foods', reference: "INV, 1042" })}`;
    const result = parseUntrustedBankStatementCsv(csv);
    expect(result.accepted[0]?.payee).toBe('Fresh, "Local" Foods');
    expect(result.accepted[0]?.reference).toBe("INV, 1042");
  });

  test("rejects malformed dates, amounts, currencies, directions and reversal flags", () => {
    const csv = [
      header,
      row({ booked_on: "2026-02-30" }),
      row({ transaction_id: "bank-002", amount: "1.239" }),
      row({ transaction_id: "bank-003", currency: "USD" }),
      row({ transaction_id: "bank-004", direction: "transfer" }),
      row({ transaction_id: "bank-005", reversed: "yes" }),
    ].join("\n");
    const result = parseUntrustedBankStatementCsv(csv);
    expect(result.accepted).toHaveLength(0);
    expect(result.rejected.map((item) => item.reason)).toEqual([
      "invalid_booking_date",
      "invalid_positive_gbp_amount",
      "unsupported_currency",
      "invalid_direction",
      "invalid_reversal_flag",
    ]);
  });

  test("rejects all accepted rows sharing a duplicate transaction identity", () => {
    const result = parseUntrustedBankStatementCsv([
      header,
      row(),
      row({ amount: "999.00", reference: "different" }),
    ].join("\n"));
    expect(result.accepted).toHaveLength(0);
    expect(result.duplicateTransactionIds).toEqual(["bank-001"]);
    expect(result.rejected.filter((item) => item.reason === "duplicate_transaction_id")).toHaveLength(2);
  });

  test("a malformed duplicate ID also blocks the otherwise valid row", () => {
    const result = parseUntrustedBankStatementCsv([
      header,
      row(),
      row({ amount: "1.239", reference: "bad duplicate" }),
    ].join("\n"));
    expect(result.accepted).toHaveLength(0);
    expect(result.duplicateTransactionIds).toEqual(["bank-001"]);
    expect(result.rejected.filter((item) => item.reason === "duplicate_transaction_id")).toHaveLength(1);
  });

  test("rejects unsupported headers and malformed CSV quoting", () => {
    expect(parseUntrustedBankStatementCsv("id,date,amount").rejected[0]?.reason)
      .toBe("unsupported_header");
    const malformed = parseUntrustedBankStatementCsv(`${header}\n"bank-1,2026-11-30,1.00,GBP,debit,payee,ref,false`);
    expect(malformed.rejected[0]?.reason).toBe("malformed_csv_row");
    const trailing = parseUntrustedBankStatementCsv(
      `${header}\n"bank-2"x,2026-11-30,1.00,GBP,debit,payee,ref,false`,
    );
    expect(trailing.rejected[0]?.reason).toBe("malformed_csv_row");
  });

  test("rejects empty and oversized input without partial acceptance", () => {
    expect(parseUntrustedBankStatementCsv("").rejected[0]?.reason).toBe("file_empty_or_exceeds_5mb");
    expect(parseUntrustedBankStatementCsv("x".repeat(5 * 1024 * 1024 + 1)).accepted).toHaveLength(0);
  });

  test("keeps credit and reversal rows as explicit records, not payment matches", () => {
    const result = parseUntrustedBankStatementCsv([
      header,
      row({ direction: "credit", transaction_id: "bank-credit" }),
      row({ reversed: "true", transaction_id: "bank-reversed" }),
    ].join("\n"));
    expect(result.accepted.map((item) => [item.direction, item.reversed])).toEqual([
      ["credit", false],
      ["debit", true],
    ]);
  });
});

test("a structurally malformed row blocks partial acceptance of the file", () => {
  const result = parseUntrustedBankStatementCsv([header, row(), 'bank-001,2026-11-30,"unclosed'].join("\n"));
  expect(result.accepted).toHaveLength(0);
  expect(result.rejected.map(item => item.reason)).toEqual(["file_has_malformed_rows", "malformed_csv_row"]);
});
