# Marketplace food preparation and Deliveroo ready signal

This phase adds saved food checks and explicit whole-order packing to the marketplace KDS. Each check means the entire original line is prepared, including its quantity, modifiers and instructions. Packing follows every line being ready. Deliveroo can then receive one explicit staff-requested `ready_for_collection` signal through its documented restaurant API.

This is a source release with disabled configuration defaults. Merging it does not install the database operation, commission provider access, enable a production connector or prove that a live order reached a marketplace. Existing direct MealDeck payments, order stages, printing and physical handover keep their own authority.

## Staff workflow

1. Open the current kitchen's marketplace ticket. The verified source must already allow kitchen preparation. A new, cancelled, unpaid, held or not-yet-due order cannot be released by a checkbox.
2. Prepare all units and modifiers on an original food line, then mark that line prepared. The server saves the change against both the source-order revision and the independent preparation revision.
3. After every line is prepared, explicitly confirm that the whole order is packed. Before a ready signal is claimed, staff can reopen packing or clear a food check. Clearing a food check also clears the saved packing confirmation.
4. For a separately commissioned Deliveroo platform-delivery order, use the explicit ready action. A unique command is saved before the outbound request. The food checks and packing are frozen once that command exists.
5. Read the saved outcome. An acknowledgement means Deliveroo returned the documented successful transport response. It does not establish collection, customer delivery or a new source order state. An uncertain or rejected attempt remains visible for merchant-app review; a refresh cannot resend it.

The board retains saved preparation and command history after a cancellation, connector withdrawal or station deactivation, while removing action capabilities. Stale boards and lower preparation revisions cannot erase saved progress. Staff action results establish independent per-order history floors before the next full board refresh; they are never presented as a complete newly fetched board.

## Supported channels

| Channel | Saved kitchen preparation | Outbound ready action in this release |
| --- | --- | --- |
| Deliveroo restaurant tabletless | Current verified prepaid source orders that are eligible for preparation. Scheduled accepted orders still need provider confirmation. | Only a separately commissioned, packed platform-delivery order whose source is accepted or preparing. |
| Uber Eats standard release | Current verified prepaid source orders that are eligible for preparation. | Continue through the merchant app. An estimated ready time or `FINISHED` source state does not provide the missing restaurant-ready API contract. |
| Just Eat JET Connect | Only orders that independently satisfy the existing kitchen-admission rules. | Continue through the merchant app/approved partner workflow. POS injection and courier-status callbacks do not prove merchant acceptance. New JET orders remain in review. |

Local preparation never changes the provider's source state or its revision. This phase does not infer physical handover from preparation, a transport acknowledgement or courier arrival. Uber Direct, Just Eat Go and own-driver assignment retain their existing independent delivery flow.

## Additive database operation

The independently verified MealDeck database owner applies the reviewed operations in this order:

1. `20261128_marketplace_ledger_foundation.sql`.
2. `20261129_marketplace_observe_board.sql`.
3. `20261129_marketplace_native_actions.sql`.
4. `20261129_just_eat_courier_evidence.sql`.
5. `20261129_marketplace_kitchen_preparation.sql`.

The new operation refuses another application database or an incomplete prerequisite chain. It adds private `marketplace_preparation_settings`, `marketplace_preparation_state` and `marketplace_ready_commands` tables. RLS is enabled and API roles have no direct table privileges. The board wrapper preserves native acceptance, Deliveroo scheduling and the optional Just Eat courier projection.

Per-connector preparation settings default off. A reviewed row must have `preparation_enabled`, a current finite `commissioned_at`, and nonblank commissioning and permission references. `ready_enabled` is a separate approval and requires preparation to be enabled. New ready commands additionally require the exact current Deliveroo tabletless native-action registration and its `refresh_enabled` approval.

The operation checks the independent installation, active shared kitchen and exact station, current confirmed/unbanned staff identity, both `orders.read` and `orders.status`, current native source profile/approval, prepaid source evidence, unchanged original food and scheduling constraints. A source snapshot hold cannot be closed by local preparation.

The original `marketplace_order_items.ready_at` values store local whole-line readiness. The new preparation row stores its own revision and packing evidence. No local preparation action writes the source order's platform state, revision, commercial snapshot or historical stage timestamps. The server verifies each original line, quantity, modifier and note before admitting work.

The existing acceptance gate is also hardened by this additive operation: future/infinite commissioning no longer permits new acceptance, and acceptance locks its registration settings while admitting a command. Connector-first locking is consistent with source cancellation, preparation and ready-result recording. A withdrawal or cancellation committed before a waiting claim prevents that claim.

## Server configuration

Keep the existing exact native-intake mappings and approval. After the database and kitchen acceptance are complete, local preparation additionally requires these server-only settings:

```text
MEALDECK_MARKETPLACE_PREPARATION_ENABLED=true
MEALDECK_MARKETPLACE_PREPARATION_APPROVAL=signed-off
```

Deliveroo ready dispatch additionally requires:

```text
MEALDECK_MARKETPLACE_READY_ENABLED=true
MEALDECK_MARKETPLACE_READY_APPROVAL=signed-off
```

The ready path reuses the exact approved `MEALDECK_MARKETPLACE_ACTION_CONNECTIONS` Deliveroo registration, its credential prefix and the current native intake binding. It requires `MEALDECK_MARKETPLACE_ACTIONS_APPROVAL=signed-off`. The new-acceptance enable switch is independent: disabling acceptance alone need not disable separately commissioned readiness. The ready SQL and runtime gates still apply independently.

Credentials remain server-only. Do not place them in `VITE_*`, a browser request, documentation or the repository. The sender uses the fixed documented Deliveroo production OAuth and order API hosts. It accepts no provider URL or externally supplied order identity from a staff request.

An existing saved ready command is recoverable after disabling new-ready runtime gates, without accessing Deliveroo. Current staff authentication and exact tenant/kitchen authority still apply. Withdrawal prevents new mutations; it does not erase the original command or its transport result.

## HTTP and durable dispatch contract

`POST /api/ops/marketplace/preparation` uses the existing same-origin, verified staff and enrolled-MFA protections. All three strict action shapes include `tenantId`, `locationId`, `orderId`, `expectedRevision` and `expectedPreparationRevision`:

| Action | Additional input |
| --- | --- |
| `set_item_ready` | Original `externalLineId` and boolean `ready`. |
| `set_packed` | Boolean `packed`. |
| `send_ready` | None. |

The server inspects the current scoped order, freezes runtime configuration and pins its connector/platform/store/order identity across asynchronous work. For a new ready signal, OAuth is resolved before the database claim. The first claim returns a private dispatch token and the database-issued UTC command timestamp exactly once. Duplicate claims return the original safe history without another execution token.

The sender makes at most one `POST /order/v1/orders/{gb:uuid}/prep_stage` with only:

```json
{
  "stage": "ready_for_collection",
  "occurred_at": "the original database-issued UTC timestamp"
}
```

Only HTTP 200 is acknowledged. The documented 400, 401 and 404 responses are recorded as rejected. Timeout, redirection, transport failure, other response codes and server errors remain uncertain. Neither a rejected nor uncertain command is automatically retried. Provider response bodies are not returned to staff or stored as customer-visible error text.

The result RPC requires the original order, command and dispatch token. Its first outcome is immutable; an identical replay is harmless and a conflicting replay fails. The handler verifies the exact fresh receipt and advances its preparation floor, then performs a fresh authorized inspection before returning success. A lost result write or unverifiable final read cannot be presented as confirmed success.

Acceptance and ready signals use different command ledgers. A later accepted/preparing source event can confirm acceptance under the existing rules; it cannot accidentally acknowledge the ready signal.

## Verification and rollout evidence

The automated tests use synthetic orders and mocked provider transports. They cover strict input/output scope, current authentication/MFA, disabled or withdrawn commissioning, independent revisions, all-items packing, original food preservation, duplicate claims, cancelled/scheduled/held orders, response ambiguity and retention of saved history. The SQL suite runs in a disposable database, with native PostgreSQL adding real concurrent claims, local edits, withdrawal and cancellation races.

The marketplace fixture renders the actual ticket and its preparation controls with synthetic local callbacks. The dedicated GitHub browser workflow checks Chromium and WebKit at 320, 390, 768 and 1440 pixels, including complete food instructions, keyboard/touch actions, disabled states, packing and single ready dispatch. It uses no production authentication, provider network or customer data. Screenshot and test reports are build artifacts; they are not evidence of live provider commissioning.

For live acceptance, record the exact independent database/connector, provider registration and granted permission, one complete source order with modifiers, staff food/packing checks, the explicit ready request and observed provider receipt, plus uncertain-response and withdrawal recovery. Confirm the kitchen's merchant-app fallback. Database installation, hosted publication, provider response and physical collection are separate observations.

## Primary provider contracts

- [Deliveroo restaurant prep-stage API](https://api-docs.deliveroo.com/reference/create-prep-stage-1): production path, `ready_for_collection`, UTC occurrence time and documented response codes.
- [Deliveroo preparation workflow](https://api-docs.deliveroo.com/v1.0/docs/prep-stages-endpoint): an explicit staff signal once food is cooked and packed. The implementation makes no promise about rider timing.
- [Provider contract review](mealdeck-marketplace-provider-contracts-20261129.md): distinction from Deliveroo Signature and limits of the reviewed Uber Eats/Just Eat evidence.
- [Native acceptance and recovery](mealdeck-marketplace-native-actions.md): existing registration, acceptance, scheduling and readback contract.
- [Just Eat courier evidence](mealdeck-just-eat-courier-evidence.md): separate read-only courier reports and exact dispatch identity.
