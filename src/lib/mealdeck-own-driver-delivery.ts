import { z } from "zod";
import { mealDeckDeliveryPolicy } from "./mealdeck-delivery-pricing-policy";

/** Luton own-driver launch rules. Distances use postcode centroids, not road routes. */
export const OWN_DRIVER_BASE_POSTCODE = "LU4 8NU";
export const OWN_DRIVER_RADIUS_METRES = 4_828.032; // Three international miles, before rounding.
/** Ongoing free own-driver minimum after discounts; never reduced by a calendar date. */
export const OWN_DRIVER_MINIMUM_PENCE = 3_000;
export const OWN_DRIVER_MAX_MINUTES = 60;

const postcodePattern = /^(?:[A-Z]{1,2}[0-9][A-Z0-9]?)\s*[0-9][A-Z]{2}$/;

export function normaliseUkPostcode(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 20) return null;
  const compact = value.replace(/\s+/g, "").toUpperCase();
  if (!postcodePattern.test(compact)) return null;
  return compact.slice(0, -3) + " " + compact.slice(-3);
}

const addressInput = z
  .object({
    postcode: z.string().max(20),
    doorNumber: z.string().trim().min(1).max(40),
    roadName: z.string().trim().min(2).max(120),
    addressLine2: z.string().trim().max(120).optional(),
  })
  .strict();

export type OwnDriverAddress = {
  postcode: string;
  doorNumber: string;
  roadName: string;
  addressLine2: string;
};

// eslint-disable-next-line no-control-regex -- Reject control characters in customer addresses.
const unsafeAddressChars = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069<>]/u;

export function parseOwnDriverAddress(value: unknown): OwnDriverAddress | null {
  const parsed = addressInput.safeParse(value);
  if (!parsed.success) return null;
  const postcode = normaliseUkPostcode(parsed.data.postcode);
  const { doorNumber, roadName } = parsed.data;
  const addressLine2 = parsed.data.addressLine2 ?? "";
  if (
    !postcode ||
    [doorNumber, roadName, addressLine2].some((part) => unsafeAddressChars.test(part))
  )
    return null;
  return { postcode, doorNumber, roadName, addressLine2 };
}

/** Server-calculated food amount AFTER all promotions, never including courier fees. */
export function ownDriverShortfallPence(
  payablePence: number,
  fulfilmentAtIso = new Date().toISOString(),
): number | null {
  const policy = mealDeckDeliveryPolicy(fulfilmentAtIso);
  if (!policy || !Number.isSafeInteger(payablePence) || payablePence < 0) return null;
  return Math.max(0, policy.minimumFoodPence - payablePence);
}

type Coordinates = { latitude: number; longitude: number };
export type OwnDriverArea = {
  eligible: boolean;
  postcode: string;
  /** Null only when the postcode is outside the complete local store and no exact lookup was possible. */
  distanceMetres: number | null;
  source: "local_store" | "remote_lookup" | "outside_local_store";
};

function validCoordinates(lat: unknown, lon: unknown): Coordinates | null {
  if (
    typeof lat !== "number" ||
    typeof lon !== "number" ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    Math.abs(lat) > 90 ||
    Math.abs(lon) > 180
  )
    return null;
  return { latitude: lat, longitude: lon };
}

/** Haversine in metres: 3-mile straight-line radius from LU4 8NU. */
export function postcodeDistanceMetres(a: Coordinates, b: Coordinates): number {
  const rad = Math.PI / 180;
  const deltaLat = (b.latitude - a.latitude) * rad;
  const deltaLon = (b.longitude - a.longitude) * rad;
  const h =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(deltaLon / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(Math.max(0, h))));
}

export class OwnDriverPostcodeUnavailable extends Error {
  constructor() {
    super("We couldn't check delivery coverage just now. Try again, or choose collection.");
  }
}
export class OwnDriverInvalidPostcode extends Error {
  constructor() {
    super("Enter a valid UK postcode to check delivery.");
  }
}

/** LU4 8NU WGS84 centroid (ONS), used only for the remote-lookup fallback. */
const BASE_CENTROID: Coordinates = Object.freeze({ latitude: 51.89736, longitude: -0.446114 });

type GridOffset = readonly [number, number];
let localStorePromise: Promise<ReadonlyMap<string, GridOffset>> | null = null;

/**
 * Server-side OS Code-Point Open store (see mealdeck-luton-postcode-store.ts).
 * Loaded lazily so the browser bundle never includes it. Exact unit postcodes
 * only — never a district or prefix approval.
 */
function loadLocalStore(): Promise<ReadonlyMap<string, GridOffset>> {
  localStorePromise ??= import("./mealdeck-luton-postcode-store").then((store) => {
    const map = new Map<string, GridOffset>();
    for (const entry of store.LUTON_POSTCODE_STORE_DATA.split(";")) {
      if (!entry) continue;
      const match = /^([A-Z0-9]{5,7})([+-][0-9]{1,5})([+-][0-9]{1,5})$/.exec(entry);
      const postcode = match ? normaliseUkPostcode(match[1]) : null;
      if (!match || !postcode || map.has(postcode)) throw new Error("Postcode store is corrupt.");
      map.set(postcode, [Number(match[2]), Number(match[3])]);
    }
    if (map.size !== store.LUTON_POSTCODE_STORE_COUNT || !map.has(OWN_DRIVER_BASE_POSTCODE))
      throw new Error("Postcode store is incomplete.");
    const base = map.get(OWN_DRIVER_BASE_POSTCODE)!;
    if (base[0] !== 0 || base[1] !== 0) throw new Error("Postcode store base mismatch.");
    return map;
  });
  localStorePromise.catch(() => {
    localStorePromise = null;
  });
  return localStorePromise;
}

/**
 * Remote exact lookup, used ONLY for postcodes outside the complete local
 * store (i.e. not a live postcode within 5 km in the current OS release).
 * Two independent ONS-based services are tried in order.
 */
async function lookupPostcode(
  postcode: string,
  fetcher: typeof fetch,
): Promise<Coordinates | null> {
  const compact = encodeURIComponent(postcode.replace(/\s/g, ""));
  const endpoints = [
    "https://api.postcodes.io/postcodes/" + compact,
    "https://api.getthedata.com/postcode/" + compact,
  ];
  let confirmedNotFoundCount = 0;
  for (let provider = 0; provider < endpoints.length; provider++) {
    let response: Response;
    try {
      // Worker-compatible options: "manual" (not "error") redirects, no cache mode.
      response = await fetcher(endpoints[provider]!, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(5_000),
        headers: { Accept: "application/json" },
      });
    } catch {
      continue; // Retry the independent provider; never claim delivery coverage.
    }
    if (response.status === 404) {
      confirmedNotFoundCount += 1;
      continue;
    }
    if (!response.ok) continue;
    let json: unknown;
    try {
      json = await response.json();
    } catch {
      continue;
    }
    if (!json || typeof json !== "object" || Array.isArray(json)) continue;
    const envelope = json as Record<string, unknown>;
    const record = provider === 0 ? envelope["result"] : envelope["data"];
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      if (provider === 1 && envelope["status"] === "no_match") confirmedNotFoundCount += 1;
      continue;
    }
    if (provider === 1 && envelope["status"] !== "match") continue;
    const data = record as Record<string, unknown>;
    if (normaliseUkPostcode(data["postcode"]) !== postcode) continue;
    if (provider === 1 && data["status"] !== "live") continue;
    const latitude =
      provider === 1 && typeof data["latitude"] === "string" && data["latitude"].trim() !== ""
        ? Number(data["latitude"])
        : data["latitude"];
    const longitude =
      provider === 1 && typeof data["longitude"] === "string" && data["longitude"].trim() !== ""
        ? Number(data["longitude"])
        : data["longitude"];
    const coordinates = validCoordinates(latitude, longitude);
    if (coordinates) return coordinates;
  }
  if (confirmedNotFoundCount === endpoints.length) return null;
  throw new OwnDriverPostcodeUnavailable();
}

/** Never trust a browser-provided radius result or coordinates. Checked again at quote and payment time. */
export async function checkOwnDriverArea(
  raw: unknown,
  fetcher: typeof fetch = fetch,
): Promise<OwnDriverArea> {
  const postcode = normaliseUkPostcode(raw);
  if (!postcode) throw new OwnDriverInvalidPostcode();
  let store: ReadonlyMap<string, GridOffset>;
  try {
    store = await loadLocalStore();
  } catch {
    throw new OwnDriverPostcodeUnavailable();
  }
  const local = store.get(postcode);
  if (local) {
    // Straight-line British National Grid distance from LU4 8NU.
    const distance = Math.hypot(local[0], local[1]);
    return {
      eligible: distance <= OWN_DRIVER_RADIUS_METRES,
      postcode,
      distanceMetres: distance <= OWN_DRIVER_RADIUS_METRES ? Math.round(distance) : Math.ceil(distance),
      source: "local_store",
    };
  }
  // Not a live postcode within 5 km in the current OS release, so it cannot be
  // inside the 3-mile circle unless it is newer than that release.
  let destination: Coordinates | null;
  try {
    destination = await lookupPostcode(postcode, fetcher);
  } catch (error) {
    if (!(error instanceof OwnDriverPostcodeUnavailable)) throw error;
    return { eligible: false, postcode, distanceMetres: null, source: "outside_local_store" };
  }
  if (!destination) throw new OwnDriverInvalidPostcode();
  const distance = postcodeDistanceMetres(BASE_CENTROID, destination);
  return {
    eligible: distance <= OWN_DRIVER_RADIUS_METRES,
    postcode,
    distanceMetres: distance <= OWN_DRIVER_RADIUS_METRES ? Math.round(distance) : Math.ceil(distance),
    source: "remote_lookup",
  };
}
