import { createFileRoute } from "@tanstack/react-router";
import { LocationPage } from "@/components/location-page";
import { ldScript, seo, stAlbansPageJsonLd } from "@/lib/seo";

export const Route = createFileRoute("/st-albans")({
  head: () => ({
    ...seo({
      title: "MealDeck St Albans — Food Delivery Coming Soon",
      description:
        "MealDeck St Albans plans to open Monday 4 January 2027 for weekday delivery and pickup, 9am to 4pm. Closed on bank holidays.",
      path: "/st-albans",
      keywords: "MealDeck St Albans coming soon, MealDeck future locations",
    }),
    scripts: [
      ldScript({ "@context": "https://schema.org", ...stAlbansPageJsonLd }),
    ],
  }),
  component: () => (
    <LocationPage
      town="St Albans"
      intro="From Monday 4 January 2027, mix breakfast, lunch, drinks and desserts in one St Albans basket. Ordering opens once the kitchen is ready."
      hours="Monday to Friday, 9am–4pm · Closed on bank holidays"
      fulfilment="Delivery and pickup planned · Not taking orders yet"
      areas={[
        "Selected areas in and around St Albans",
        "St Albans city centre",
        "Fleetville",
        "Marshalswick",
        "Verulam",
        "Clarence Park",
        "and nearby neighbourhoods",
      ]}
      includeCafe1
      faqs={[
        {
          q: "When can I order?",
          a: "We plan to open at 9am on Monday 4 January 2027. Our weekday service ends at 4pm. We close on bank holidays.",
        },
        {
          q: "Can I order from different brands?",
          a: "The plan is one basket and one handover for participating St Albans menus. Check availability before ordering.",
        },
        {
          q: "Where do I order to eat in?",
          a: "Use Café 1 for dine-in, jury vouchers and judges’ tabs. MealDeck is for delivery and pickup.",
        },
      ]}
    />
  ),
});
