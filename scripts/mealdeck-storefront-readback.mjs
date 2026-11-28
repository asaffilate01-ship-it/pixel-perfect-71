import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ORIGIN = "https://mealdeck.co.uk";
const LIMIT = 2_500_000;
const PATHS = [
  "/",
  "/offers",
  "/meta-ad",
  "/menus",
  "/order",
  "/opening-offer",
  "/sitemap.xml",
  "/privacy",
  "/luton",
  "/st-albans",
  "/bedford",
  "/blog",
  "/menus/skorch-burgers",
  "/menus/tavo-chicken",
  "/menus/souvano",
  "/menus/loadd",
  "/menus/moktl",
  "/blog/cash-in-your-chips-loyalty-points",
  "/blog/house-rules-every-offer-explained",
  "/blog/deal-everyone-in-group-food-order-luton",
  "/blog/french-tacos-luton-ace-of-the-deck",
  "/blog/office-lunch-delivery-st-albans",
  "/blog/order-direct-pay-less-than-aggregators"
];
const MENU_PATHS = new Set(["/menus","/order","/menus/skorch-burgers","/menus/tavo-chicken","/menus/souvano","/menus/loadd","/menus/moktl"]);
const BLOG_PATHS = new Set(["/blog/cash-in-your-chips-loyalty-points","/blog/house-rules-every-offer-explained","/blog/deal-everyone-in-group-food-order-luton","/blog/french-tacos-luton-ace-of-the-deck","/blog/office-lunch-delivery-st-albans","/blog/order-direct-pay-less-than-aggregators"]);
const EXPIRED = /opening[-\s]+weekend|opening[-\s]+offer|6[–—-]8 November|30%\s*(?:off|·\s*off)|99p\s*(?:milk\s*cake|·\s*milk\s*cake)|milk\s*cake[^.]{0,50}99p|double[-\s]+(?:loyalty\s+)?points|three November offers|Luton launches\s+first|first launch kitchen|Luton launch deck|Luton’s launch menus|Delivery is unavailable for this launch/i;

function publicMarkup(html) {
  return html.replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
}

function visibleText(html) {
  return publicMarkup(html).replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&ndash;|&#8211;/gi, "–")
    .replace(/\s+/g, " ").trim();
}

function hasUpdatedMainNavigation(html) {
  const main = [...publicMarkup(html).matchAll(/<nav\b([^>]*)>([\s\S]*?)<\/nav\s*>/gi)]
    .filter(([, attrs]) => /(?:^|\s)aria-label\s*=\s*(["'])Main navigation\1(?=\s|$)/i.test(attrs));
  if (main.length !== 1) return false;
  const links = [...main[0][2].matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)].map(([, attrs, body]) => ({
    href: attrs.match(/(?:^|\s)href\s*=\s*(["'])([^"']*)\1/i)?.[2],
    label: visibleText(body),
  }));
  return links.filter(link => link.href === "/account" && link.label === "My account").length === 1 &&
    links.filter(link => link.href === "/play" && link.label === "Play games").length === 1 &&
    !links.some(link => link.href === "/play" && /rewards/i.test(link.label));
}

/** Verify the server-rendered entry gate, not hydration strings or live browser behaviour. */
export function hasProgressiveOrderEntry(html) {
  const markup = publicMarkup(html);
  const gate = markup.match(/<section\b[^>]*\bdata-order-flow=["']progressive-v1["'][^>]*>([\s\S]*?)<\/section\s*>/i);
  const menu = markup.match(/<div\b[^>]*\bdata-order-menu=["']progressive-v1["'][^>]*>/i);
  if (!gate || !menu || gate.index >= menu.index) return false;
  const options = [...gate[1].matchAll(/<button\b[^>]*>([\s\S]*?)<\/button\s*>/gi)].map(match => visibleText(match[1]));
  return ["Delivery", "Pickup", "Kerbside"].every(label => options.some(option => option === label || option.startsWith(label + " "))) &&
    /\s(?:hidden)(?:\s|=|>)/i.test(menu[0]) &&
    /\s(?:inert)(?:\s|=|>)/i.test(menu[0]);
}

async function boundedText(response) {
  if (!response.body || Number(response.headers.get("content-length") || 0) > LIMIT)
    throw new Error("Invalid body size");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > LIMIT) throw new Error("Response too large");
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function sameOffersRedirect(response) {
  if (![301, 308].includes(response.status)) return false;
  try {
    const location = response.headers.get("location");
    if (!location) return false;
    const destination = new URL(location, ORIGIN);
    return destination.origin === ORIGIN && destination.pathname === "/offers" &&
      !destination.username && !destination.password && !destination.search && !destination.hash;
  } catch {
    return false;
  }
}

/** Public GET-only readback. Fixed origin and paths; no payment or customer APIs. */
export async function probeStorefrontRelease(fetcher = fetch) {
  const checks = {};
  const httpStatus = {};
  for (let start = 0; start < PATHS.length; start += 4) {
    await Promise.all(PATHS.slice(start, start + 4).map(async (path) => {
    checks[path] = false;
    httpStatus[path] = null;
    try {
      const response = await fetcher(new URL(path, ORIGIN).href, {
        method: "GET", credentials: "omit", cache: "no-store", redirect: "manual",
        headers: { Accept: path === "/sitemap.xml" ? "application/xml,text/xml" : "text/html",
          "Cache-Control": "no-cache" },
        signal: AbortSignal.timeout(15_000),
      });
      httpStatus[path] = response.status;
      if (path === "/opening-offer") {
        checks[path] = sameOffersRedirect(response);
        await response.body?.cancel().catch(() => {});
        return;
      }
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => {});
        return;
      }
      const type = response.headers.get("content-type") || "";
      const xml = path === "/sitemap.xml";
      if (xml ? !/(?:application|text)\/xml/i.test(type) : !/text\/html/i.test(type)) {
        await response.body?.cancel().catch(() => {});
        return;
      }
      const body = await boundedText(response);
      if (xml) {
        checks[path] = /<urlset\b/i.test(body) &&
          /<loc>\s*https:\/\/mealdeck\.co\.uk\/offers\s*<\/loc>/i.test(body) &&
          !/<loc>[^<]*\/opening-offer(?:[/?#][^<]*)?\s*<\/loc>/i.test(body);
        return;
      }
      const markup = publicMarkup(body);
      const text = visibleText(body);
      const metadata = (markup.match(/<meta\b[^>]*>/gi) ?? []).join(" ");
      if (!/<main\b/i.test(markup) || EXPIRED.test(text) || EXPIRED.test(metadata) ||
          /href\s*=\s*["'](?:https:\/\/mealdeck\.co\.uk)?\/opening-offer(?:[?#][^"']*)?["']/i.test(markup)) return;
      checks[path] = path === "/" ? /Five menus\. One basket\./i.test(text) && hasUpdatedMainNavigation(markup) :
        path === "/offers" ? /£1 paid = 1 loyalty point/i.test(text) :
        path === "/meta-ad" ? /Opening hours · UK time/i.test(text) && /Choose how you want to receive your order/i.test(text) && /name and WhatsApp number/i.test(text) :
        path === "/privacy" ? /20 minutes after each quantity is added/i.test(text) && /save menu favourites/i.test(text) :
        path === "/luton" ? /Local takeaway kitchen/i.test(text) && /Five brands. One kitchen/i.test(text) :
        path === "/st-albans" || path === "/bedford" ? /coming soon/i.test(text) :
        path === "/blog" ? /MealDeck Loyalty: Earn Points on Eligible Orders/i.test(text) && /House Rules: MealDeck Offers and Member Benefits/i.test(text) :
        BLOG_PATHS.has(path) ? /Updated 26 November 2026/i.test(text) :
        MENU_PATHS.has(path) && hasProgressiveOrderEntry(markup) && (path === "/order" || (/Search all MealDeck menus/i.test(text) && /Your favourites/i.test(text)));
    } catch {
      // Fixed boolean and status only. Never emit raw response bodies, URLs
      // containing user data, response headers, cookies or provider errors.
    }
    }));
  }
  return {
    checks, httpStatus,
    storefrontContentVerified: Object.values(checks).every(Boolean),
    orderingEntryMarkupVerified: [...MENU_PATHS].every(path => checks[path] === true),
    exactDeployedCommitVerified: false,
    checkoutPaymentAndDeviceAcceptanceVerified: false,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv.includes("--live")) {
    console.log("Read-only storefront verification: pass --live for fixed public GET requests.");
  } else {
    const result = await probeStorefrontRelease();
    console.log(JSON.stringify(result, null, 2));
    if (!result.storefrontContentVerified) process.exitCode = 2;
  }
}
