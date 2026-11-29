import { useEffect, useId, useState } from "react";
import { reviewStockLevels, type StockReviewState } from "@/lib/mealdeck-ops-alerts";
import type { OpsPermission } from "@/lib/mealdeck-ops-access";
import type { OpsIngredient, OpsStock } from "@/lib/mealdeck-ops-types";
import { IngredientDetailsPanel } from "./ingredient-details-panel";
import { StockMovementPanel } from "./stock-movement-panel";

type Props = {
  tenantId: string;
  locationId: string;
  staffUserId: string;
  ingredients: OpsIngredient[];
  stock: OpsStock[];
  can: (permission: OpsPermission) => boolean;
  canGlobal: (permission: OpsPermission) => boolean;
  reload: () => Promise<void>;
  notice: (message: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
};

const stockLabels: Record<StockReviewState, string> = {
  negative: "Negative balance",
  empty: "No recorded balance",
  reorder: "At / below reorder level",
  recorded: "Above reorder level",
  invalid: "Check data",
};

export function OpsIngredientPanel(props: Props) {
  return (
    <InventoryWorkspace
      key={`${props.tenantId}:${props.locationId}:${props.staffUserId}`}
      {...props}
    />
  );
}

function InventoryWorkspace({
  ingredients,
  stock,
  tenantId,
  locationId,
  staffUserId,
  can,
  canGlobal,
  reload,
  notice,
  onDirtyChange,
}: Props) {
  const id = useId();
  const [view, setView] = useState<"stock" | "records">("stock");
  const [query, setQuery] = useState("");
  const [attentionOnly, setAttentionOnly] = useState(false);
  const [stockDirty, setStockDirty] = useState(false);
  const [ingredientDirty, setIngredientDirty] = useState(false);
  const review = reviewStockLevels(stock, query, attentionOnly);
  useEffect(() => {
    onDirtyChange?.(stockDirty || ingredientDirty);
  }, [stockDirty, ingredientDirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  return (
    <div className="min-w-0 space-y-5">
      <section className="md-ops-card min-w-0 p-5">
        <h2 className="text-xl font-black">Stock and ingredients</h2>
        <p className="mt-1 text-sm md-ops-muted">
          Review recorded stock, movement history and the ingredient specifications used by recipes.
        </p>
        <div className="mt-4 flex flex-wrap gap-2" aria-label="Ingredient workspace views">
          <button
            type="button"
            className={`md-ops-button ${view === "stock" ? "md-ops-primary" : "md-ops-secondary"}`}
            aria-pressed={view === "stock"}
            aria-controls={`${id}-stock`}
            onClick={() => setView("stock")}
          >
            Stock and movements{stockDirty ? " · draft" : ""}
          </button>
          <button
            type="button"
            className={`md-ops-button ${view === "records" ? "md-ops-primary" : "md-ops-secondary"}`}
            aria-pressed={view === "records"}
            aria-controls={`${id}-records`}
            onClick={() => setView("records")}
          >
            Ingredient records{ingredientDirty ? " · draft" : ""}
          </button>
        </div>
        {(stockDirty || ingredientDirty) && (
          <p role="status" className="mt-3 text-sm md-ops-muted">
            Your draft stays open when switching these views. Finish or discard it before changing
            workspace or kitchen.
          </p>
        )}
      </section>
      <div id={`${id}-stock`} hidden={view !== "stock"}>
        <div className="grid min-w-0 gap-5 xl:grid-cols-[1.2fr_1fr]">
          <section
            className="md-ops-card min-w-0 self-start p-5"
            aria-label="Recorded ingredient balances"
          >
            <h2 className="text-lg font-black">Recorded stock</h2>
            <p className="mt-1 text-sm md-ops-muted">
              Balances come from recorded movements. Check physical stock before relying on
              availability.
            </p>
            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
              {(["negative", "empty", "reorder"] as const).map((state) => (
                <div className="min-w-0 rounded-xl border md-ops-border p-3" key={state}>
                  <p className="text-xs md-ops-muted">{stockLabels[state]}</p>
                  <p className="mt-1 text-xl font-black">{review.counts[state]}</p>
                </div>
              ))}
            </div>
            {review.counts.invalid > 0 && (
              <p role="alert" className="mt-3 text-sm font-semibold">
                Some stock records cannot be interpreted. Review the ledger before replenishing.
              </p>
            )}
            <div className="mt-4 flex flex-wrap items-end gap-3">
              <label className="min-w-0 flex-1 text-sm font-semibold">
                Search recorded stock
                <input
                  className="md-ops-field mt-1 w-full"
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
              <button
                type="button"
                aria-pressed={attentionOnly}
                className="md-ops-button md-ops-secondary"
                onClick={() => setAttentionOnly(!attentionOnly)}
              >
                {attentionOnly ? "Show all loaded stock" : "Show stock needing review"}
              </button>
            </div>
            <p className="mt-2 text-xs md-ops-muted" role="status">
              {review.visible.length} of {stock.length} loaded ingredient balances. This view loads
              up to 1,000 active ingredients; it may omit other records. A zero balance does not
              confirm physical availability.
            </p>
            <div
              className="mt-5 overflow-x-auto rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
              role="region"
              aria-label="Recorded stock balances"
              tabIndex={0}
            >
              <table className="min-w-full text-sm">
                <thead className="text-left text-xs uppercase md-ops-muted">
                  <tr>
                    {["Ingredient", "Recorded quantity", "Reorder", "State"].map((label) => (
                      <th scope="col" key={label} className="px-3 py-3">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {review.visible.map(({ row, state }) => (
                    <tr key={row.ingredient_id} className="border-t md-ops-divider">
                      <th scope="row" className="px-3 py-3 text-left font-bold">
                        {row.name}
                      </th>
                      <td className="px-3 py-3">
                        {state === "invalid" ? "—" : row.quantity + " " + row.base_unit}
                      </td>
                      <td className="px-3 py-3">
                        {state === "invalid" ? "—" : row.reorder_threshold + " " + row.base_unit}
                      </td>
                      <td className="px-3 py-3">
                        <span
                          className={
                            state === "recorded" ? "md-ops-muted" : "font-bold md-ops-accent"
                          }
                        >
                          {stockLabels[state]}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!stock.length && (
              <p className="md-ops-empty mt-4 px-5 py-8 text-center text-sm">
                No active ingredient balances were returned for this kitchen.
              </p>
            )}
            {stock.length > 0 && !review.visible.length && (
              <p className="md-ops-empty mt-4 px-5 py-8 text-center text-sm">
                No loaded ingredients match your filters.
              </p>
            )}
          </section>
          <StockMovementPanel
            tenantId={tenantId}
            locationId={locationId}
            staffUserId={staffUserId}
            ingredients={ingredients}
            canManage={can("inventory.write")}
            reload={reload}
            notice={notice}
            onDirtyChange={setStockDirty}
          />
        </div>
      </div>
      <div id={`${id}-records`} hidden={view !== "records"}>
        <IngredientDetailsPanel
          tenantId={tenantId}
          locationId={locationId}
          staffUserId={staffUserId}
          ingredients={ingredients}
          canEdit={canGlobal("recipes.write")}
          reload={reload}
          notice={notice}
          onDirtyChange={setIngredientDirty}
        />
      </div>
    </div>
  );
}
