import { createRoot } from "react-dom/client";
import { LutonMarket } from "../../../src/components/ops/hubrise-developer";
import "../../../src/styles.css";
import "../../../src/styles.mealdeck-rebuild.css";
import "../../../src/components/ops/ops-theme.css";

const uid = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const owner = new URLSearchParams(window.location.search).has("owner");
createRoot(document.getElementById("root")!).render(
  <main className="md-ops p-3">
    <LutonMarket tenantId={uid(1)} locationId={uid(2)} owner={owner} />
  </main>,
);
