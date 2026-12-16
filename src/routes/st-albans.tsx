import { createFileRoute } from "@tanstack/react-router";
import { StAlbansStore } from "@/components/st-albans-entry";
import { ldScript, seo, stAlbansPageJsonLd } from "@/lib/seo";

export const Route = createFileRoute("/st-albans")({
  head: () => ({
    ...seo({
      title: "MealDeck St Albans — Coming soon · Delivery and pickup",
      description:
        "MealDeck St Albans plans to open Monday 4 January 2027 for weekday delivery and pickup, 9am to 4pm. Closed on bank holidays.",
      path: "/st-albans",
      keywords: "MealDeck St Albans, multi-brand menu, pickup and delivery",
    }),
    scripts: [ldScript({ "@context": "https://schema.org", ...stAlbansPageJsonLd })],
  }),
  component: StAlbansStore,
});
