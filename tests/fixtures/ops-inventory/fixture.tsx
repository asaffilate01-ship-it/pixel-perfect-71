import { useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { MealDeckOperations } from "../../../src/components/ops/operations-workspace";
import {
  subscribe,
  snapshot,
  totals,
  loseStockReply,
  failStockSave,
  loseIngredientReply,
  loseRecipeReply,
  changeIngredientSource,
  changeRecipeElsewhere,
} from "./synthetic-backend";
import "../../../src/styles.css";
import "../../../src/styles.mealdeck-rebuild.css";
import "../../../src/styles.launch-menus.css";
import "../../../src/styles.launch-customiser.css";
import "../../../src/components/ops/menu-manager.css";

export function Fixture() {
  useSyncExternalStore(subscribe, snapshot);
  const count = totals();
  return (
    <div className="md-ops min-h-screen">
      <section className="md-ops-card m-3 space-y-3 p-4" aria-label="Synthetic test controls">
        <h2 className="text-lg font-black">Ingredient, stock and recipe checks</h2>
        <p className="text-sm md-ops-muted">
          Disposable fixtures with the real operations workspace. No real food claims, credentials
          or external requests.
        </p>
        <div className="flex flex-wrap gap-2">
          <button className="md-ops-button md-ops-secondary" onClick={loseStockReply}>
            Simulate lost stock reply
          </button>
          <button className="md-ops-button md-ops-secondary" onClick={failStockSave}>
            Simulate unavailable stock save
          </button>
          <button className="md-ops-button md-ops-secondary" onClick={loseIngredientReply}>
            Simulate lost ingredient reply
          </button>
          <button className="md-ops-button md-ops-secondary" onClick={changeIngredientSource}>
            Simulate ingredient source change
          </button>
          <button className="md-ops-button md-ops-secondary" onClick={changeRecipeElsewhere}>
            Simulate another recipe editor
          </button>
          <button className="md-ops-button md-ops-secondary" onClick={loseRecipeReply}>
            Simulate lost recipe reply
          </button>
        </div>
        <p className="text-sm">
          Stock records: <output aria-label="Synthetic stock records">{count.stock}</output> · Stock
          writes: <output aria-label="Synthetic stock writes">{count.stockWrites}</output> · Stock
          checks: <output aria-label="Synthetic stock checks">{count.stockChecks}</output>
        </p>
        <p className="text-sm">
          Ingredient writes:{" "}
          <output aria-label="Synthetic ingredient writes">{count.ingredientWrites}</output> ·
          Ingredient checks:{" "}
          <output aria-label="Synthetic ingredient checks">{count.ingredientChecks}</output> ·
          Recipe writes: <output aria-label="Synthetic recipe writes">{count.recipeWrites}</output>
        </p>
      </section>
      <Outlet />
    </div>
  );
}
const root = createRootRoute({ component: Fixture });
const operations = createRoute({
  getParentRoute: () => root,
  path: "/ops",
  component: MealDeckOperations,
});
const home = createRoute({
  getParentRoute: () => root,
  path: "/",
  component: () => (
    <main>
      <h1>Synthetic home</h1>
    </main>
  ),
});
const router = createRouter({
  routeTree: root.addChildren([operations, home]),
  history: createMemoryHistory({ initialEntries: ["/ops"] }),
});
createRoot(document.getElementById("root")!).render(<RouterProvider router={router} />);
