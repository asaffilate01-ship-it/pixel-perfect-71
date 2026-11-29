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
  loseFoodReply,
  failContextRead,
  failQueueRead,
  failWorkspaceRead,
  failCategoryRead,
  failModifierRead,
  hideMenuDetails,
  restoreMenuDetails,
  returnWrongQueueScope,
  holdFoodSave,
  releaseFoodSave,
  changeIngredientSource,
  changeFoodElsewhere,
} from "./synthetic-backend";
import "../../../src/styles.css";
import "../../../src/styles.mealdeck-rebuild.css";
import "../../../src/styles.launch-menus.css";
import "../../../src/styles.launch-customiser.css";

export function Fixture() {
  useSyncExternalStore(subscribe, snapshot);
  const count = totals();
  const controls = [
    ["Simulate lost food reply", loseFoodReply],
    ["Simulate failed source read", failContextRead],
    ["Simulate failed queue read", failQueueRead],
    ["Simulate failed workspace refresh", failWorkspaceRead],
    ["Simulate failed category read", failCategoryRead],
    ["Simulate failed add-on read", failModifierRead],
    ["Simulate missing menu details", hideMenuDetails],
    ["Restore menu details", restoreMenuDetails],
    ["Simulate wrong queue scope", returnWrongQueueScope],
    ["Hold next food save", holdFoodSave],
    ["Release held food save", releaseFoodSave],
    ["Simulate ingredient source change", changeIngredientSource],
    ["Simulate another food editor", changeFoodElsewhere],
  ] as const;
  return (
    <div className="md-ops min-h-screen">
      <section className="md-ops-card m-3 space-y-3 p-4" aria-label="Synthetic test controls">
        <h2 className="text-lg font-black">Food-review workspace checks</h2>
        <p className="text-sm md-ops-muted">
          Disposable fixtures with the actual operations workspace. No real food claims or external
          requests.
        </p>
        <div className="flex flex-wrap gap-2">
          {controls.map(([label, action]) => (
            <button className="md-ops-button md-ops-secondary" key={label} onClick={action}>
              {label}
            </button>
          ))}
        </div>
        <p>
          Food saves: <output aria-label="Synthetic food save calls">{count.writes}</output> ·
          Source reads: <output aria-label="Synthetic source reads">{count.reads}</output> · Save
          held: <output aria-label="Synthetic save held">{count.held ? "yes" : "no"}</output>
        </p>
      </section>
      <MealDeckOperations />
    </div>
  );
}
const rootRoute = createRootRoute({ component: () => <Outlet /> });
const operationsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/ops",
  component: Fixture,
});
const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: () => <h1>Fixture public route</h1>,
});
const router = createRouter({
  routeTree: rootRoute.addChildren([operationsRoute, homeRoute]),
  history: createMemoryHistory({ initialEntries: ["/ops"] }),
});
createRoot(document.getElementById("root")!).render(<RouterProvider router={router} />);
