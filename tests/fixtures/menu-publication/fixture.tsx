import { useEffect, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useLocation,
  useNavigate,
} from "@tanstack/react-router";
import { MealDeckOperations } from "../../../src/components/ops/operations-workspace";
import { CustomerFixture } from "./customer-fixture";
import {
  subscribe,
  snapshot,
  totals,
  fixtureControls,
  publicSnapshot,
  loseCreateReply,
  failCreatedDetail,
  losePublicationReply,
  missPublicationCommit,
  failPublicationRefresh,
  failDetailRead,
  loseRouteReply,
  loseVisibilityReply,
  changePrice,
  staleFood,
} from "./synthetic-backend";
import "../../../src/styles.css";
import "../../../src/styles.mealdeck-rebuild.css";
import "../../../src/styles.launch-menus.css";
import "../../../src/styles.launch-customiser.css";

declare global {
  interface Window {
    __menuPublicationFixture: typeof fixtureControls;
  }
}
window.__menuPublicationFixture = fixtureControls;
const originalFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = new URL(
    typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    location.origin,
  );
  const method = init?.method ?? (input instanceof Request ? input.method : "GET");
  if (url.pathname === "/api/public/menu" && method === "GET")
    return Response.json(publicSnapshot());
  if (url.pathname === "/api/checkout" && method === "GET")
    return Response.json({ available: false, fulfilments: [] });
  if (url.pathname === "/api/whatsapp/channel" && method === "GET")
    return Response.json({ available: false });
  if (url.pathname.startsWith("/api/") || url.origin !== location.origin)
    throw new Error("External/provider requests are disabled in this fixture.");
  return originalFetch(input, init);
};
const routeKey = "mealdeck-synthetic-publication-route-v1";
function FixtureShell() {
  useSyncExternalStore(subscribe, snapshot);
  const path = useLocation({ select: (value) => value.pathname });
  const navigate = useNavigate();
  useEffect(() => {
    sessionStorage.setItem(routeKey, path);
  }, [path]);
  const count = totals();
  const controls = [
    ["Simulate lost creation reply", loseCreateReply],
    ["Simulate failed created detail", failCreatedDetail],
    ["Simulate lost publication reply", losePublicationReply],
    ["Simulate missing publication commit", missPublicationCommit],
    ["Simulate failed publication refresh", failPublicationRefresh],
    ["Simulate failed current detail", failDetailRead],
    ["Simulate lost route reply", loseRouteReply],
    ["Simulate lost visibility reply", loseVisibilityReply],
    ["Simulate changed kitchen price", changePrice],
    ["Simulate stale food review", staleFood],
  ] as const;
  return (
    <div className="md-ops min-h-screen">
      <section
        className="md-ops-card m-3 space-y-3 p-4"
        aria-label="Synthetic publication controls"
      >
        <h2 className="text-lg font-black">Standalone publication workspace checks</h2>
        <p>
          Actual staff and customer components with a disposable ledger. No real claims, orders,
          payments or provider calls.
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="md-ops-button md-ops-secondary"
            onClick={() => void navigate({ to: "/menus" })}
          >
            Open customer menu
          </button>
          <button
            type="button"
            className="md-ops-button md-ops-secondary"
            onClick={() => void navigate({ to: "/ops" })}
          >
            Open Operations
          </button>
          {controls.map(([label, action]) => (
            <button
              type="button"
              className="md-ops-button md-ops-secondary"
              key={label}
              onClick={action}
            >
              {label}
            </button>
          ))}
        </div>
        <p>
          Created: <output aria-label="Synthetic products created">{count.created}</output> ·
          Creation calls: <output aria-label="Synthetic create calls">{count.createCalls}</output> ·
          Publication writes:{" "}
          <output aria-label="Synthetic publication writes">{count.publicationWrites}</output> ·
          Publication calls:{" "}
          <output aria-label="Synthetic publication calls">{count.publicationCalls}</output>
        </p>
      </section>
      <Outlet />
    </div>
  );
}
const rootRoute = createRootRoute({ component: FixtureShell });
const opsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/ops",
  component: MealDeckOperations,
});
const menuRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/menus",
  component: CustomerFixture,
});
const brandRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/menus/$brandId",
  component: CustomerFixture,
});
const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: () => <h1>Fixture public route</h1>,
});
const retainedPath = sessionStorage.getItem(routeKey);
const router = createRouter({
  routeTree: rootRoute.addChildren([opsRoute, menuRoute, brandRoute, homeRoute]),
  history: createMemoryHistory({
    initialEntries: [
      retainedPath && /^\/(ops|menus(?:\/[a-z-]+)?)$/.test(retainedPath) ? retainedPath : "/ops",
    ],
  }),
});
const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={query}>
    <RouterProvider router={router} />
  </QueryClientProvider>,
);
