import { useState, useEffect } from "react";
import { ArrowRight } from "lucide-react";
import { serviceWindow } from "@/lib/st-albans";
import { openStAlbans } from "@/lib/st-albans-entry.functions";
export function StAlbansEntry() {
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    const update = () =>
      setOpen(
        import.meta.env.VITE_ST_ALBANS_ENTRY === "enabled" &&
          serviceWindow(new Date()),
      );
    update();
    const id = setInterval(update, 15000);
    return () => clearInterval(id);
  }, []);
  if (!open)
    return (
      <a href="#local-menus" className="md-btn md-btn-yellow">
        Explore St Albans menus <ArrowRight />
      </a>
    );
  return (
    <div>
      <button
        type="button"
        className="md-btn md-btn-yellow"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            const url = await openStAlbans();
            if (url) {
              window.location.assign(url);
              return;
            }
          } catch {
            /* Keep other kitchens out of this checkout. */
          }
          setFailed(true);
          setBusy(false);
        }}
      >
        {busy ? "Opening menu…" : "Order with Café 1 in St Albans"}
        <ArrowRight />
      </button>
      {failed && (
        <p role="alert">
          St Albans ordering is unavailable. Please try again later.
        </p>
      )}
    </div>
  );
}
