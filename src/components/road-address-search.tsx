import { useEffect, useRef, useState } from "react";
import { normaliseUkPostcode } from "@/lib/mealdeck-own-driver-delivery";

type Component = { types: string[]; longText: string };
type Selection = Event & { placePrediction: { toPlace(): {
  fetchFields(options: { fields: string[] }): Promise<unknown>;
  addressComponents: Component[];
} } };
type PlacesWindow = Window & { google?: { maps?: {
  importLibrary(name: string): Promise<{
    PlaceAutocompleteElement: new (options: { includedRegionCodes: string[] }) => HTMLElement;
  }>;
} } };
const maps = () => (window as PlacesWindow).google?.maps;
let script: Promise<void> | undefined;
async function loadPlaces(key: string) {
  if (!maps()) {
    script ??= new Promise<void>((resolve, reject) => {
      const tag = document.createElement("script");
      tag.src = "https://maps.googleapis.com/maps/api/js?v=weekly&libraries=places&key=" + encodeURIComponent(key);
      tag.onload = () => resolve();
      tag.onerror = () => reject(new Error("Places unavailable"));
      document.head.appendChild(tag);
    });
    await script;
  }
  return maps()?.importLibrary("places");
}

export function RoadAddressSearch({ browserKey, onPick }: {
  browserKey: string;
  onPick: (address: { postcode: string; doorNumber: string; roadName: string; addressLine2: string }) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [enabled, setEnabled] = useState(false);
  const [issue, setIssue] = useState(false);
  const callback = useRef(onPick);
  useEffect(() => { callback.current = onPick; }, [onPick]);
  useEffect(() => {
    const root = host.current;
    if (!enabled || !root) return;
    let active = true, generation = 0;
    async function choose(event: Event) {
      const current = ++generation;
      try {
        const place = (event as Selection).placePrediction.toPlace();
        await place.fetchFields({ fields: ["addressComponents"] });
        if (!active || generation !== current) return;
        const get = (name: string) => place.addressComponents.find(c => c.types.includes(name))?.longText ?? "";
        const postcode = normaliseUkPostcode(get("postal_code"));
        if (!postcode || !get("route")) throw new Error("Incomplete address");
        setIssue(false);
        callback.current({ postcode, roadName: get("route"), doorNumber: get("street_number"),
          addressLine2: get("subpremise") });
      } catch { if (active && current === generation) setIssue(true); }
    }
    void loadPlaces(browserKey).then(lib => {
      if (!active) return;
      if (!lib) throw new Error("Places unavailable");
      const widget = new lib.PlaceAutocompleteElement({ includedRegionCodes: ["gb"] });
      widget.addEventListener("gmp-select", choose);
      widget.addEventListener("gmp-error", () => { if (active) setIssue(true); });
      root.replaceChildren(widget);
    }).catch(() => { if (active) setIssue(true); });
    return () => { active = false; root.replaceChildren(); };
  }, [browserKey, enabled]);
  return <>
    {!enabled && <button type="button" className="md-checkout-refresh" onClick={() => setEnabled(true)}>Find address with Google</button>}
    <div ref={host} />
    {issue && <p role="status">Please enter your address manually below.</p>}
  </>;
}
