import { useState } from "react";
import { useParams } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { LaunchMenuBrowser } from "../../../src/components/menus/launch-menu-browser";
import { GroupRoomMenu } from "../../../src/components/group-room-menu";
import { PwaContext } from "../../../src/lib/mealdeck-pwa-context";
import { type LaunchMenuPick, launchPickCount } from "../../../src/lib/launch-menu-picks";
import { publicSnapshot } from "./synthetic-backend";
import "../../../src/styles.pwa.css";
import "../../../src/styles.launch-basket.css";
import "../../../src/styles.mealdeck-group-room.css";
import "../../../src/styles.mealdeck-group-payments.css";

const inertPwa = {
  installed: true,
  canInstall: false,
  offline: false,
  updateReady: false,
  install: async () => "unavailable" as const,
  update: () => {},
};

/** Actual consumer components, with a disposable public transport and independent group draft. */
export function CustomerFixture() {
  const query = useQueryClient();
  const params = useParams({ strict: false }) as { brandId?: string };
  const [initialBrand] = useState(
    () =>
      publicSnapshot().items.find((item) => item.publication)?.publication?.brandId ??
      "tavo-chicken",
  );
  const [surface, setSurface] = useState<"menu" | "group">("menu");
  const [groupPicks, setGroupPicks] = useState<LaunchMenuPick[]>([]);
  const [groupUnsaved, setGroupUnsaved] = useState(false);
  return (
    <PwaContext.Provider value={inertPwa}>
      <section
        className="md-ops md-ops-card m-3 space-y-3 p-4"
        aria-label="Synthetic customer controls"
      >
        <h2 className="text-lg font-black">Published-product consumer checks</h2>
        <p>
          The actual menu components read a disposable public snapshot. Group choices stay in this
          fixture; checkout and provider calls are disabled.
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="md-ops-button md-ops-secondary"
            onClick={() => setSurface("menu")}
          >
            Show customer menu fixture
          </button>
          <button
            type="button"
            className="md-ops-button md-ops-secondary"
            onClick={() => setSurface("group")}
          >
            Show group menu fixture
          </button>
          <button
            type="button"
            className="md-ops-button md-ops-secondary"
            onClick={() =>
              void query.refetchQueries({ queryKey: ["mealdeck-public-menu", "luton"] })
            }
          >
            Refresh customer menu fixture
          </button>
        </div>
        {surface === "group" && (
          <p>
            Fixture group quantity:{" "}
            <output aria-label="Synthetic group quantity">{launchPickCount(groupPicks)}</output> ·{" "}
            <output aria-label="Synthetic group saved">{groupUnsaved ? "unsaved" : "saved"}</output>
          </p>
        )}
      </section>
      {surface === "menu" ? (
        <LaunchMenuBrowser requestedBrandId={params.brandId ?? initialBrand} />
      ) : (
        <main
          className="md-room-shell md-room-main md-shared-main"
          aria-label="Synthetic group menu"
        >
          <h1>Group menu consumer</h1>
          <GroupRoomMenu
            picks={groupPicks}
            disabled={false}
            unsaved={groupUnsaved}
            now={Date.now()}
            onChange={(picks) => {
              setGroupPicks(picks);
              setGroupUnsaved(true);
            }}
            onReviewSave={() => setGroupUnsaved(false)}
          />
        </main>
      )}
    </PwaContext.Provider>
  );
}
