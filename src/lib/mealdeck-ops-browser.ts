import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getMealDeckPublicBackend } from "./mealdeck-backend.functions";
import {
  createMealDeckBackendClientCache,
  MealDeckBackendSetupError,
} from "./mealdeck-backend-client-cache";

/**
 * Browser-only authenticated staff client for MealDeck's independent database.
 * Its validated public connection comes from the same server configuration used
 * by public catalogue/tracking clients. NEVER use a service-role key here.
 */
const clients = createMealDeckBackendClientCache<SupabaseClient>({
  read: () => getMealDeckPublicBackend(),
  create: ({ url, publishableKey }) =>
    createClient(url, publishableKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storageKey: `mealdeck-ops-${new URL(url).hostname}-auth-token`,
      },
      global: { headers: { "X-Client-Info": "mealdeck-ops-web" } },
    }),
  retire: (client) => {
    void client.auth.stopAutoRefresh().catch(() => {});
  },
});

export async function initializeMealDeckOpsClient(refresh = false): Promise<SupabaseClient> {
  if (typeof window === "undefined") throw new Error("mealdeck_ops_browser_only");
  try {
    return await clients.initialise(refresh);
  } catch (reason) {
    throw new OpsRequestError(
      "unconfigured",
      reason instanceof MealDeckBackendSetupError
        ? reason.message
        : "MealDeck’s staff connection could not be loaded. Please retry or ask your administrator to check the dedicated database settings.",
    );
  }
}

export function resetMealDeckOpsClient() {
  clients.reset();
}

export function getMealDeckOpsClient(): SupabaseClient {
  if (typeof window === "undefined") throw new Error("mealdeck_ops_browser_only");
  const client = clients.get();
  if (!client)
    throw new OpsRequestError(
      "unconfigured",
      "MealDeck’s staff connection is not ready. Please sign in again.",
    );
  return client;
}

export type OpsAccess = {
  access_id: string;
  tenant_id: string;
  tenant_name: string;
  location_id: string | null;
  role: OpsRole;
  grant_permissions: string[];
  deny_permissions: string[];
};
export type OpsRole =
  "owner" | "admin" | "operations" | "kitchen" | "menu" | "finance" | "analyst" | "viewer";

export type OpsRequestErrorCode =
  | "forbidden"
  | "unauthenticated"
  | "unconfigured"
  | "conflict"
  | "invalid_transition"
  | "unavailable";

/** Reviewed operational failures only; never expose raw SQL or private identifiers. */
export class OpsRequestError extends Error {
  constructor(
    public readonly code: OpsRequestErrorCode,
    message: string,
    public readonly missingFunction?: string,
  ) {
    super(message);
    this.name = "OpsRequestError";
  }
}

export async function opsRpc<T>(
  name: string,
  parameters: Record<string, unknown> = {},
): Promise<T> {
  const db = getMealDeckOpsClient();
  // Every private RPC checks the signed-in user via auth.uid() and verifies
  // explicit per-tenant/location permissions. UI visibility is not authority.
  if (name === "mealdeck_ops_set_menu_visibility") {
    const { data, error } = await db.auth.mfa.getAuthenticatorAssuranceLevel();
    if (error || !data?.currentLevel || clients.get() !== db)
      throw new OpsRequestError("unauthenticated", "Sign in again to update kitchen stock.");
    if (data.nextLevel === "aal2" && data.currentLevel !== "aal2")
      throw new OpsRequestError("forbidden", "Complete staff two-step verification before updating kitchen stock.");
  }
  const { data, error } = await db.rpc(name, parameters);
  if (clients.get() !== db) {
    throw new OpsRequestError(
      "unauthenticated",
      "Your staff connection has changed. Sign in again to continue.",
    );
  }
  if (error) {
    if (
      error.code === "PGRST301" ||
      error.code === "PGRST302" ||
      /jwt.*expired|not_authenticated|unauthenticated/i.test(error.message)
    ) {
      throw new OpsRequestError(
        "unauthenticated",
        "Your staff session has expired. Sign in again to continue.",
      );
    }
    if (/mealdeck_food_(information|review|queue)_mfa_required/.test(error.message))
      throw new OpsRequestError("forbidden", "Complete your enrolled two-step verification before reviewing food information.");
    if (/mealdeck_ops_menu_master_mfa_required/.test(error.message))
      throw new OpsRequestError("forbidden", "Complete your enrolled two-step verification before saving this menu product.");
    if (/mealdeck_(stock|ingredient|recipe_edit)_mfa_required/.test(error.message))
      throw new OpsRequestError("forbidden", "Complete your enrolled two-step verification before using ingredient, stock or recipe records.");
    if (/mealdeck_finance_mfa_required/.test(error.message)) {
      throw new OpsRequestError(
        "forbidden",
        "Complete staff two-step verification before accessing Financials.",
      );
    }
    if (error.message.includes("mealdeck_stock_hold_changed") ||
        (name === "mealdeck_ops_hold_stock_today" && error.message.includes("mealdeck_publication_conflict")))
      throw new OpsRequestError("conflict", "This stock setting changed. Refresh the menu to see its current availability.");
    if (/mealdeck_food_queue_scope_changed/.test(error.message))
      throw new OpsRequestError(
        "forbidden",
        "Product access changed while the queue was loading. Refresh from the first page.",
      );
    if (error.code === "42501" || /forbidden|permission/i.test(error.message)) {
      throw new OpsRequestError(
        "forbidden",
        "Your staff role is not permitted to access this area.",
      );
    }
    if (/^mealdeck_ops_menu_(publication_(context|targets|history|change|close)|prepare_publication|create_checked|create_request|visibility_checked|route_checked)$/.test(name)) {
      if (error.code === "PGRST202")
        throw new OpsRequestError("unconfigured", "Reviewed product publication and safe draft creation need database setup for this kitchen. Your pending action is retained.", name);
      if (/mealdeck_publication_request_closed/.test(error.message))
        throw new OpsRequestError("invalid_transition", "This publication request is permanently closed. Check its saved outcome, then review the current product before starting another action.");
      if (/mealdeck_publication_(conflict|create_conflict|create_closed)/.test(error.message))
        throw new OpsRequestError("conflict", "This product or retained request changed. Check the original action, then reload the current product before reviewing another change.");
      if (/mealdeck_publication_(not_ready|not_member|capacity_invalid)/.test(error.message))
        throw new OpsRequestError("invalid_transition", "The product is not ready for this publication action. Reload its preview and resolve the displayed requirements.");
      if (/mealdeck_publication_(invalid_|identity_|not_found|targets_invalid|history_invalid)/.test(error.message))
        throw new OpsRequestError("invalid_transition", "Check the selected product, approved brand and category, price and publication details. Reload before making another change.");
    }
    if (["mealdeck_ops_stock_movement_list", "mealdeck_ops_record_stock_v2", "mealdeck_ops_stock_request_status"].includes(name)) {
      if (error.code === "PGRST202")
        throw new OpsRequestError("unconfigured", "Stock history and safe movement recovery need database setup for this kitchen. No stock change was confirmed.");
      if (/mealdeck_stock_ingredient_changed/.test(error.message))
        throw new OpsRequestError("conflict", "The ingredient changed. Keep this request, check whether it recorded, and close it if unused before reviewing the current ingredient details.");
      if (/mealdeck_stock_ingredient_unavailable/.test(error.message))
        throw new OpsRequestError("unavailable", "The ingredient or kitchen is unavailable for a new movement. An already recorded request can still be checked.");
      if (/mealdeck_stock_request_conflict/.test(error.message))
        throw new OpsRequestError("conflict", "This stock request is closed or has different details. Check the saved request before creating another movement.");
      if (/mealdeck_stock_invalid_movement/.test(error.message))
        throw new OpsRequestError("unavailable", "Check the movement type, quantity sign and reference. Use a non-zero quantity up to 1,000,000 units with no more than three decimal places.");
    }
    if (["mealdeck_ops_ingredient_detail", "mealdeck_ops_save_ingredient_provenance", "mealdeck_ops_ingredient_request"].includes(name)) {
      if (error.code === "PGRST202")
        throw new OpsRequestError("unconfigured", "Ingredient records and history need database setup. Your draft is retained; no ingredient change was confirmed.");
      if (/mealdeck_ingredient_(conflict|request_conflict|request_closed)/.test(error.message))
        throw new OpsRequestError("conflict", "This ingredient or saved request changed. Check the request result and reload the current ingredient before making another change.");
      if (/mealdeck_ingredient_unit_in_use/.test(error.message))
        throw new OpsRequestError("conflict", "This base unit is already used by a purchase line, recipe, cost or stock record. Create a separate ingredient for a different unit.");
      if (/mealdeck_ingredient_impacts_required/.test(error.message))
        throw new OpsRequestError("unavailable", "Review and acknowledge the affected recipes before archiving this ingredient.");
      if (/mealdeck_ingredient_invalid/.test(error.message))
        throw new OpsRequestError("unavailable", "Check the ingredient name, unit, reorder quantity, allergen entries, source details and change note.");
      if (error.code === "23505")
        throw new OpsRequestError("conflict", "An ingredient already uses this name and unit. Check its current record before adding another.");
    }
    if (["mealdeck_ops_recipe_detail", "mealdeck_ops_save_recipe_checked", "mealdeck_ops_recipe_history_checked"].includes(name)) {
      if (error.code === "PGRST202")
        throw new OpsRequestError("unconfigured", "Protected recipe editing and history need database setup. Your draft is retained; no recipe change was confirmed.");
      if (/mealdeck_recipe_edit_conflict/.test(error.message))
        throw new OpsRequestError("conflict", "The product, recipe or ingredient source changed. Reload the saved record and compare it with your retained draft before saving again.");
      if (/mealdeck_recipe_edit_ingredient_unavailable/.test(error.message))
        throw new OpsRequestError("unavailable", "A recipe ingredient is unavailable or archived. Reload its current details and choose an active ingredient before saving.");
      if (/mealdeck_recipe_edit_duplicate_ingredient/.test(error.message))
        throw new OpsRequestError("unavailable", "Use one recipe line per ingredient and combine its quantities before saving.");
      if (/mealdeck_recipe_edit_invalid/.test(error.message))
        throw new OpsRequestError("unavailable", "Check the recipe yield, preparation time, method, ingredient quantities and waste percentages.");
    }
    if (["mealdeck_ops_finance_report", "mealdeck_ops_record_expense_v2", "mealdeck_ops_expense_request_status"].includes(name)) {
      if (error.code === "PGRST202")
        throw new OpsRequestError(
          "unconfigured",
          "Financial reporting and safe expense recovery need setup for this kitchen. Existing records are unchanged.",
        );
      if (/mealdeck_finance_expense_conflict/.test(error.message))
        throw new OpsRequestError(
          "conflict",
          "This saved expense request has different details. Recover the original request before creating another expense.",
        );
      if (/mealdeck_finance_invalid_expense/.test(error.message))
        throw new OpsRequestError(
          "unavailable",
          "Check the expense date, category, positive amount and note (maximum 300 characters).",
        );
      if (/mealdeck_finance_invalid_period/.test(error.message))
        throw new OpsRequestError(
          "unavailable",
          "Choose a valid reporting period of no more than 94 days.",
        );
    }
    if (
      [
        "mealdeck_ops_food_information",
        "mealdeck_ops_save_food_information",
        "mealdeck_ops_save_food_information_checked",
        "mealdeck_ops_food_review_context",
        "mealdeck_ops_food_review_history",
        "mealdeck_ops_food_review_queue",
      ].includes(name)
    ) {
      if (error.code === "PGRST202")
        throw new OpsRequestError(
          "unconfigured",
          "The food-review centre and protected review history need database setup for this kitchen. Your draft is retained; no food-information change was confirmed.",
        );
      if (/mealdeck_food_information_conflict/.test(error.message))
        throw new OpsRequestError(
          "conflict",
          "The product, recipe, ingredients or food-information record changed. Reload the saved record and review your draft again.",
        );
      if (
        /mealdeck_food_review_(cursor|filter|request|history|context).*invalid|mealdeck_food_review_invalid/.test(
          error.message,
        )
      )
        throw new OpsRequestError(
          "unavailable",
          "This food-review page could not be verified. Reload the queue or saved review before continuing.",
        );
      if (/mealdeck_food_queue_cursor_mismatch/.test(error.message))
        throw new OpsRequestError(
          "conflict",
          "The food-review filters or staff scope changed. Refresh the queue from its first page.",
        );
      if (/mealdeck_food_queue_invalid/.test(error.message))
        throw new OpsRequestError(
          "unavailable",
          "Check the food-review filters and page size, then refresh the queue.",
        );
      if (/mealdeck_food_information_invalid/.test(error.message))
        throw new OpsRequestError(
          "unavailable",
          "Check the ingredient text, allergen selections, preparation assessment and evidence reference. Publishing also needs your explicit review confirmation.",
        );
    }
    if (name === "mealdeck_ops_update_menu_item_checked") {
      if (error.code === "PGRST202")
        throw new OpsRequestError("unconfigured", "Protected menu editing needs database setup. Your draft is retained; no product change was confirmed.");
      if (/mealdeck_ops_menu_item_conflict/.test(error.message))
        throw new OpsRequestError("conflict", "This product changed on another screen. Reload its current name, description, price and availability before saving.");
      if (/mealdeck_ops_menu_item_expected_invalid/.test(error.message))
        throw new OpsRequestError("unavailable", "The reviewed product values could not be verified. Reload the menu before saving.");
      if (/mealdeck_ops_menu_item_not_found/.test(error.message))
        throw new OpsRequestError("unavailable", "This product is no longer available to edit in this business. Reload the menu.");
    }
    if (/mealdeck_courier_booking_(exists|handover_unverified|delivery_unverified)/.test(error.message))
      throw new OpsRequestError("conflict", "This order has an external courier booking. Check its latest provider status in Delivery dispatch before handover, completion or another driver offer.");
    if (name === "mealdeck_ops_courier_booking_board" && error.code === "PGRST202")
      throw new OpsRequestError("unconfigured", "The courier booking register needs setup for this kitchen. Continue using the existing approved dispatch workflow.");
    if (name === "mealdeck_ops_driver_find_verified_email") {
      if (error.code === "PGRST202")
        throw new OpsRequestError(
          "unconfigured",
          "The manager's verified-driver email lookup is not installed. The MealDeck driver approval migration must be deployed first.",
        );
      if (/mealdeck_driver_email_invalid/.test(error.message))
        throw new OpsRequestError(
          "unavailable",
          "Enter a complete email address for the driver.",
        );
    }
    if (name === "mealdeck_ops_driver_enrol" && /mealdeck_driver_enrol_invalid/.test(error.message))
      throw new OpsRequestError(
        "unavailable",
        "That verified account cannot be approved. Check the email lookup and driver name, then retry.",
      );
    if (name === "mealdeck_ops_driver_set_enabled") {
      if (error.code === "PGRST202")
        throw new OpsRequestError(
          "unconfigured",
          "Driver access management is not installed for this kitchen.",
        );
      if (/mealdeck_driver_active_job/.test(error.message))
        throw new OpsRequestError(
          "conflict",
          "This driver has an unfinished accepted delivery. Kitchen staff must resolve it before access can be disabled.",
        );
    }
    if (name === "mealdeck_ops_menu_categories" || name === "mealdeck_ops_update_menu_category") {
      if (error.code === "PGRST202")
        throw new OpsRequestError(
          "unconfigured",
          "Category editing is not installed yet. Ask your administrator to finish the menu setup.",
        );
      if (/mealdeck_ops_category_conflict/.test(error.message))
        throw new OpsRequestError(
          "conflict",
          "This category changed on another screen. Reload its latest name and availability before saving.",
        );
      if (/mealdeck_ops_category_invalid/.test(error.message))
        throw new OpsRequestError(
          "unavailable",
          "Use a category name of 2–140 characters and choose its availability.",
        );
      if (/mealdeck_ops_category_not_found/.test(error.message))
        throw new OpsRequestError(
          "unavailable",
          "This category is no longer available for this brand. Reload categories and try again.",
        );
    }
    if (name.startsWith("mealdeck_ops_modifier_")) {
      if (error.code === "PGRST202") {
        throw new OpsRequestError(
          "unconfigured",
          "Shared option editing is not installed yet. Ask your administrator to finish the menu setup.",
        );
      }
      if (/mealdeck_ops_modifier_option_conflict/.test(error.message))
        throw new OpsRequestError(
          "conflict",
          "This option changed on another screen. Reload its latest name, price and availability before saving.",
        );
      if (/mealdeck_ops_modifier_option_invalid/.test(error.message))
        throw new OpsRequestError(
          "unavailable",
          "Use an option name of 1–140 characters and a price from £0.00 to £10,000.00.",
        );
      if (/mealdeck_ops_modifier_price_conflict/.test(error.message)) {
        throw new OpsRequestError(
          "conflict",
          "This option price changed on another screen. Review the latest saved price before trying again.",
        );
      }
      if (/mealdeck_ops_modifier_invalid_price/.test(error.message)) {
        throw new OpsRequestError(
          "unavailable",
          "Enter a price from £0.00 to £10,000.00 with no more than two decimals.",
        );
      }
      if (/mealdeck_ops_modifier_not_found/.test(error.message)) {
        throw new OpsRequestError(
          "unavailable",
          "This option is no longer available. Reload the option prices and choose another option.",
        );
      }
    }
    if (name.startsWith("mealdeck_ops_kds_")) {
      if (/mealdeck_kds_handoff_code_required/.test(error.message))
        throw new OpsRequestError(
          "invalid_transition",
          "Check the four-digit order number with the customer.",
        );
      if (
        /mealdeck_kds_(all_items_required|accept_required|start_required|packing_locked)/.test(
          error.message,
        )
      )
        throw new OpsRequestError(
          "invalid_transition",
          "Accept and start this order, then tick every item before packing. Packed orders cannot be changed.",
        );
      if (/mealdeck_kds_instructions_unavailable/i.test(error.message)) {
        throw new OpsRequestError(
          "unavailable",
          "An order has food instructions that need an operations review. Kitchen changes are paused until those instructions can be checked in full.",
        );
      }
      if (
        error.code === "PGRST202" ||
        /mealdeck_kds_(setup_required|authority_unavailable|not_configured)/i.test(error.message)
      ) {
        throw new OpsRequestError(
          "unconfigured",
          "The kitchen connection needs setup. Ask your administrator to connect and verify the approved order feed.",
        );
      }
      if (/mealdeck_kds_(conflict|stale|version_mismatch)/i.test(error.message)) {
        throw new OpsRequestError(
          "conflict",
          "This ticket changed on another screen. The latest kitchen state is being refreshed.",
        );
      }
      if (
        /mealdeck_kds_(invalid_transition|not_ready|routing_incomplete|payment_required|release_required|order_unavailable|not_eligible)/i.test(
          error.message,
        )
      ) {
        throw new OpsRequestError(
          "invalid_transition",
          "This order cannot move to that stage. Refresh the kitchen screen and check its current status.",
        );
      }
    }
    // Narrow, reviewed operational errors are translated without returning
    // raw SQL, database schema details, user IDs or provider credentials.
    if (name === "mealdeck_ops_kitchen_stations" && error.code === "PGRST202") {
      throw new OpsRequestError(
        "unconfigured",
        "Kitchen preparation setup is not installed yet. Ask your administrator to finish the MealDeck database setup.",
      );
    }
    const menuFailures: readonly [string, string][] = [
      [
        "mealdeck_ops_route_has_active_orders",
        "This product is used by an order still in the kitchen. Finish those orders before changing its preparation route.",
      ],
      [
        "mealdeck_ops_station_route_required_before_activation",
        "Assign the draft product to a preparation station in this kitchen before activating it.",
      ],
      [
        "mealdeck_ops_location_or_item_mismatch",
        "The product or preparation station is no longer available for this kitchen. Reload the menu and try again.",
      ],
    ];
    const menuFailure = menuFailures.find(([code]) => error.message.includes(code));
    if (menuFailure) throw new OpsRequestError("invalid_transition", menuFailure[1]);
    const invoiceFailures: readonly [string, string][] = [
      [
        "mealdeck_ops_invoice_totals_mismatch",
        "Invoice lines must total exactly to the supplier's stated net and VAT.",
      ],
      [
        "mealdeck_ops_invoice_unreceived_goods",
        "Record and approve the physical delivery receipt before matching this quantity.",
      ],
      [
        "mealdeck_ops_invoice_goods_already_claimed",
        "These received goods are already claimed by another matched or approved invoice.",
      ],
      [
        "mealdeck_ops_invoice_price_variance",
        "Supplier net price differs from the approved purchase order beyond rounding tolerance.",
      ],
      [
        "mealdeck_ops_invoice_tax_category_missing",
        "Review the tax category on every invoice line before confirming the tax document.",
      ],
      [
        "mealdeck_ops_invoice_second_approver_required",
        "A different, tenant-wide finance manager must approve this reviewed invoice.",
      ],
      [
        "mealdeck_ops_invoice_tax_not_reviewable",
        "Tax evidence can only be reviewed after a successful goods/PO match.",
      ],
      [
        "mealdeck_ops_invoice_not_matchable",
        "This invoice cannot be matched until it is submitted and the purchase order is approved.",
      ],
      [
        "mealdeck_ops_credit_exceeds_invoice",
        "Approved credit notes cannot exceed the original invoice net or VAT.",
      ],
      [
        "mealdeck_ops_credit_second_approver_required",
        "A separate tenant-wide finance manager must approve this credit.",
      ],
      [
        "mealdeck_ops_credit_requires_approved_invoice",
        "Only an approved supplier invoice can receive a supplier credit note.",
      ],
      [
        "mealdeck_ops_invoice_not_editable",
        "This supplier invoice can no longer be edited. Use a reviewed credit or void an unapproved invoice.",
      ],
    ];
    const known = invoiceFailures.find(([code]) => error.message.includes(code));
    if (known) throw new Error(known[1]);
    if (error.code === "23505" && /mealdeck_ops_supplier_(invoices|credits)/i.test(error.message)) {
      throw new Error(
        "This supplier invoice or credit note number already exists. Verify the original record instead of submitting it twice.",
      );
    }
    throw new OpsRequestError(
      "unavailable",
      "The operations request failed. Verify your access and try again.",
    );
  }
  return data as T;
}
export function opsRows<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : value == null ? [] : [value as T];
}
