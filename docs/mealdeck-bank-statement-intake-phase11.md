# MealDeck Phase 11 — bank statement CSV intake boundary

## Delivered scope

This phase adds a strict parser for a documented GBP statement CSV shape in
`src/lib/mealdeck-bank-statement-csv.ts`. It is an **untrusted file-intake
boundary**, not a bank feed, bank-account connection, supplier identity
resolver, payment reconciliation workflow or accounting ledger.

The parser:

- Accepts only the exact eight-column header:
  `transaction_id,booked_on,amount,currency,direction,payee,reference,reversed`.
- Handles quoted commas and escaped quotes in individual fields.
- Caps input at 5 MiB, 10,000 rows and 500 characters per field.
- Validates calendar dates, GBP-only currency, positive decimal amounts with
  at most two decimal places, debit/credit direction and explicit reversal flag.
- Converts money to safe integer pence; it never uses floating-point pounds.
- Rejects all otherwise-valid rows sharing a duplicate transaction ID, even
  when another row with that ID fails a later field validation.
- Blocks all otherwise valid rows if a structurally malformed row could conceal a duplicate identity.
- Returns row-numbered rejection reasons and keeps credits and reversals
  explicit rather than treating them as supplier payments.

## Security and accounting boundaries

Every parsed row has `supplierId: null`. A payee name or free-text reference
from a CSV is not a verified MealDeck supplier identity. The result explicitly
returns `sourceIdentityVerified: false` and `requiresFinanceReview: true`.

The parser does not persist the uploaded file, compute a trusted source hash,
authenticate the originating bank, create a transaction record, match an
invoice, mark an invoice paid, record a partial payment, post a journal, claim
recoverable VAT or initiate a supplier disbursement. It must only be called
from a future authenticated server workflow after the actual file has been
uploaded through private, tenant-scoped storage.

Do not pass these parsed values directly to the existing payment matching
helper as verified `BankDebit` records. A later server import must establish
bank account and provider identity independently, assign a trusted internal
supplier ID only after reviewed mapping, enforce transaction uniqueness in
tenant/location scope, retain an immutable source payload hash and audit trail,
and apply the same authority/MFA rechecks used by current MealDeck operations.

## Verification

`tests/mealdeck-bank-statement-csv.test.ts` covers integer-pence conversion,
quoted fields, strict dates and amounts, unsupported currencies, invalid
directions/reversal flags, malformed CSV, duplicate transaction IDs, empty and
oversized input, and the explicit unverified-source state.

This is a source-only foundation. No live bank, Supabase database, supplier,
payment provider or accounting system is contacted or changed by parsing a
fixture. Production import and reconciliation remain disabled until private
storage, authenticated source identity, tenant/location RLS, transaction
deduplication, finance-only review, partial-payment/reversal resolution,
two-person exception approval and native PostgreSQL concurrency acceptance are
implemented separately.
