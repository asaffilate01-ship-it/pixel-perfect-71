import { useEffect, useId, useRef, useState, type ComponentProps } from "react";
import { OpsMenuPanel } from "./menu-manager";
import { FoodReviewCentre } from "./food-review-centre";

type Props = ComponentProps<typeof OpsMenuPanel> & {
  staffUserId: string;
  refreshVersion: number;
  refreshing: boolean;
  refreshError: string;
  onDirtyChange: (protectedEditor: boolean) => void;
};

/** One scoped menu workspace. Changing views never silently drops an open edit. */
export function MenuWorkspace({
  staffUserId,
  refreshVersion,
  refreshing,
  refreshError,
  onDirtyChange,
  ...menuProps
}: Props) {
  const id = useId();
  const [view, setView] = useState<"products" | "reviews">("products");
  const [protectedEditor, setProtectedEditor] = useState(false);
  const [navigationError, setNavigationError] = useState("");
  const changeHandler = useRef(onDirtyChange);
  changeHandler.current = onDirtyChange;
  useEffect(() => {
    onDirtyChange(protectedEditor);
    if (!protectedEditor) setNavigationError("");
  }, [protectedEditor, onDirtyChange]);
  useEffect(() => () => changeHandler.current(false), []);

  function choose(next: typeof view) {
    if (next === view) return;
    if (protectedEditor) {
      setNavigationError(
        "Finish or discard the open draft, and check any uncertain save, before changing menu view.",
      );
      return;
    }
    setNavigationError("");
    setView(next);
  }

  return (
    <div className="space-y-5">
      <section className="md-ops-card p-5" aria-labelledby={id + "-heading"}>
        <h2 id={id + "-heading"} className="text-xl font-black">
          Menu workspace
        </h2>
        <p className="mt-1 text-sm md-ops-muted">
          Manage products and work through food information that needs a staff review.
        </p>
        <div className="mt-4 flex flex-wrap gap-2" aria-label="Menu views">
          <button
            type="button"
            className={
              "md-ops-button " + (view === "products" ? "md-ops-primary" : "md-ops-secondary")
            }
            aria-pressed={view === "products"}
            onClick={() => choose("products")}
          >
            Products & choices
          </button>
          <button
            type="button"
            className={
              "md-ops-button " + (view === "reviews" ? "md-ops-primary" : "md-ops-secondary")
            }
            aria-pressed={view === "reviews"}
            onClick={() => choose("reviews")}
          >
            Food reviews
          </button>
        </div>
        {navigationError && (
          <p role="alert" className="md-menu-error mt-3">
            {navigationError}
          </p>
        )}
        {refreshError && (
          <div role="alert" className="md-menu-error mt-3">
            <div>
              <p>The workspace could not refresh its saved records. Your open draft is retained.</p>
              <button
                type="button"
                className="md-ops-button md-ops-secondary mt-3"
                disabled={refreshing}
                onClick={() => void menuProps.reload()}
              >
                Recheck workspace
              </button>
            </div>
          </div>
        )}
      </section>
      {view === "products" ? (
        <OpsMenuPanel
          {...menuProps}
          staffUserId={staffUserId}
          refreshing={refreshing}
          refreshVersion={refreshVersion}
          refreshError={refreshError}
          onDirtyChange={setProtectedEditor}
        />
      ) : (
        <FoodReviewCentre
          tenantId={menuProps.tenantId}
          locationId={menuProps.locationId}
          staffUserId={staffUserId}
          canEdit={menuProps.canGlobal("menu.write")}
          disabled={refreshing || !!refreshError}
          refreshVersion={refreshVersion}
          onDirtyChange={setProtectedEditor}
        />
      )}
    </div>
  );
}
