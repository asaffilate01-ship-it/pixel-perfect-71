# Luton kiosk pilot

Use /kiosk in a dedicated, signed-out browser profile with OS single-app mode. Staff sign-in, autofill, password storage and general web navigation must stay off on the customer device. The route itself does not lock down the OS. Use a separate authorised device for Operations. No customer phone numbers or payment details are entered on the shared screen.

## Acceptance before deployment

1. In staging, verify closed, paused, held and advance-only service never offers immediate checkout. With collection open, choose two brands, change portions and options, remove a line and add an extra. Check the server quote against the displayed estimate.
2. Scan the phone QR with a personal device. Verify the basket and pickup context, then use test-mode checkout. Check exactly one paid order, kitchen acceptance, numbered ticket and original receipt. Exercise cancellation and duplicate submission. No card reader is driven by this route.
3. For cash, photograph the QR. In Luton Operations → Cashier, start with an empty basket and focus the kiosk scan input. Scan with a keyboard-mode 2D scanner using the matching keyboard locale. Select Review unpaid basket. Check recent orders for prior payment. Collect the required customer details, review the server quote, receive cash and confirm once. Never record a card sale as cash.
4. Try an expired code, wrong type, a sold-out item, a disconnected device and a large basket. Verify no partial import. Confirm the 75-second warning, 90-second reset and immediate Done reset. QR codes expire after five minutes and can be copied during that time. Clearing the display does not revoke photographs. Codes are shopping lists and cannot prove payment or reserve stock.
5. Keep the pilot supervised. Before unattended operation, add server-issued one-use handoffs, certify unattended payment hardware and receipt recovery, confirm accessibility and test device lockdown and network recovery. No migration or live reader activation is included.

Run `node --test tests/kiosk-code.test.mjs tests/kiosk-integration.mjs` on Node 24.
