/**
 * Public Luton listings. Just Eat menu supplied by the owner on 16 December 2026;
 * Deliveroo menu supplied by the owner on 22 December 2026.
 * Listing presence is independent of the staff order-feed configuration.
 * Keep an unknown restaurant URL unset rather than inventing a store slug or
 * sending an order action to a platform homepage or another kitchen tenant.
 */
export const MEALDECK_LUTON_MARKETPLACE_LISTINGS = [
  {
    id: "uber_eats",
    name: "Uber Eats",
    orderUrl:
      "https://www.ubereats.com/gb/store/meal-deck-luton/IWmoPuRPWUW1kbGPDpKswg?diningMode=DELIVERY",
  },
  {
    id: "deliveroo",
    name: "Deliveroo",
    orderUrl: "https://deliveroo.co.uk/menu/London/luton/meal-deck?geohash=gcpxnkuyvjbm",
  },
  {
    id: "just_eat",
    name: "Just Eat",
    orderUrl: "https://www.just-eat.co.uk/restaurants-mealdeck-luton/menu",
  },
] as const;
