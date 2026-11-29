# Atomic menu master edits

The menu master editor and bulk deactivation must submit the four values the
operator reviewed along with the proposed replacement. A client reread alone
cannot protect the interval between that read and the database update. The new
RPC locks the item, compares its current values with the expected snapshot, and
performs the existing validated update while holding the lock.

## Additive operation

`deploy/mealdeck/operations/20261129_menu_master_edit_guard.sql` is a separately
applied operation for the independent MealDeck database. It requires the
bootstrapped `mealdeck-independent-v1` installation, the existing operations
update function, and Supabase Auth's `mfa_factors` table. A database owner must
apply it; it refuses a database containing `dishbee_private`. It can be applied
again without changing the original update function or historical migrations.
The transaction notifies PostgREST to reload its schema cache after the new RPC
and execute grant commit.

The operation does not change existing catalogue rows. Deployment must apply it
before deploying callers of the checked RPC. A missing operation must leave the
UI unable to save; callers must not fall back to the old unchecked RPC.

## RPC contract

```text
mealdeck_ops_update_menu_item_checked(
  p_tenant uuid,
  p_item uuid,
  p_name text,
  p_description text,
  p_price_pence integer,
  p_active boolean,
  p_expected jsonb
) -> jsonb
```

`p_expected` has exactly four properties:

```json
{
  "name": "The name that was reviewed",
  "description": "The description that was reviewed",
  "price_pence": 699,
  "active": true
}
```

The expected values describe the canonical item, before any proposed change.
They exclude local visibility, local price overrides, routing and food
information. Null and empty descriptions are different expected values. The
independent schema currently requires a nonnull stored description; the legacy
writer preserves the provided description and does not normalize null to an
empty string.

The successful response is scoped to both the tenant and the item, and contains
the actual stored values:

```json
{
  "version": 1,
  "tenantId": "11000000-0000-4000-8000-000000000001",
  "itemId": "11000000-0000-4000-8000-000000000002",
  "saved": {
    "name": "The replacement name",
    "description": "The replacement description",
    "price_pence": 749,
    "active": false
  }
}
```

`src/lib/mealdeck-menu-master-update.ts` builds the input from the reviewed item
and proposed values and verifies that the returned saved values exactly match
the request. A generic `true`, missing response, unrelated row or different
stored value is an unverified save. Reload the saved menu before another edit.

## Authorization and transactional behavior

Only `authenticated` receives execute permission. Each call verifies the current
confirmed, nonanonymous, undeleted, unbanned Auth user; global `menu.write`; the
installation business; and AAL2 when Auth has a verified MFA factor. User-editable
metadata does not establish MFA. The check runs again after acquiring the row
lock, so permission revoked while waiting can reject the queued write.

A stale expected snapshot raises `mealdeck_ops_menu_item_conflict` (SQLSTATE
`40001`) before the write and audit. It requires a reload and a new review rather
than an automatic overwrite retry. Invalid snapshot structure raises
`mealdeck_ops_menu_item_expected_invalid`. Lock waits are bounded to three seconds.

The wrapper invokes the original menu update while holding the row lock. Its
input validation, required station route before activation, and `menu.update`
audit remain in effect. An audit failure rolls back the update. The original RPC
remains unchanged for compatibility; callers that continue using it do not gain
the new expected-snapshot protection.

## Verification

```sh
bun test tests/mealdeck-menu-master-update.test.ts
node tests/postgres/menu-master-edit-behavior.mjs
node tests/postgres/menu-master-edit-behavior.mjs --native
```

The SQL suite installs the actual independent foundation and reviewed catalogue
in a disposable database. Its Auth shim includes an Auth-owned MFA factor table.
It checks installer refusal, exact grants, field conflicts, authorization, MFA,
legacy value and routing checks, unchanged unrelated fields, and rollback when
auditing fails.

The native runner requires an empty localhost `mealdeck_kds_test*` database via
`MEALDECK_KDS_TEST_DATABASE_URL`. It additionally uses two connections and actual
row-lock waits to verify simultaneous checked edits, an overlapping legacy edit,
and authority revoked while waiting. Add `menu-master-edit` to the existing
`launch-extension-postgres17` matrix to run these concurrency cases in CI.

This change does not add new products to the reviewed public menu manifest,
redesign ingredient/recipe audit history, or add stock-movement idempotency.
