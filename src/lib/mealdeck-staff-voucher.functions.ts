import { createServerFn } from "@tanstack/react-start";

/** Ops uses the same switch as website checkout before offering to issue a code. */
export const staffVoucherCheckoutEnabled = createServerFn({ method: "GET" }).handler(
  () => process.env["MEALDECK_STAFF_VOUCHERS_ENABLED"] === "true",
);
